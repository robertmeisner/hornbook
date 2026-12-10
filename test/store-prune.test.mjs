// DH-1649: hb store prune lists every stored object as cited (by a tracked text file at the tip of a scanned ref),
// recent (uncited, modified in the last 7 days) or removable, removes nothing without --yes, and with --yes removes only
// the removable ones. A broken ref stops it with nothing removed. The repository is temporary and offline.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { storePut } from '../src/store.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const START = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const repo = path.join(TEST_TMP, 'repo');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
const hb = (...args) => spawnSync(process.execPath, [HB, 'store', ...args, '--project', repo], { cwd: repo, encoding: 'utf8', windowsHide: true });

execFileSync('git', ['init', '-q', '-b', 'main', repo], { cwd: TEST_TMP, windowsHide: true });
git('config', 'user.email', 'test@example.com');
git('config', 'user.name', 'test');

// One stored object per case, every one 8 days old unless a case changes it.
const names = ['main', 'ledger', 'remote', 'tag', 'workflow', 'uncited', 'recent', 'reput'];
const obj = {};
for (const name of names) {
  const file = path.join(TEST_TMP, `${name}.bin`);
  fs.writeFileSync(file, `attempt ${name}\n`);
  const hex = storePut(repo, file);
  const object = path.join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'hb-store', 'sha256', hex.slice(0, 2), hex);
  const age = new Date(START - (name === 'recent' ? 1 : 8) * DAY);
  fs.utimesSync(object, age, age);
  obj[name] = { hex, object, file, bytes: fs.statSync(object).size };
}

// A commit holding `files` ({ path: content }) on no branch; refs are pointed at it below.
let n = 0;
function commit(files) {
  const env = { ...process.env, GIT_INDEX_FILE: path.join(TEST_TMP, `index-${n++}`) };
  for (const [file, content] of Object.entries(files)) {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, env, input: content, encoding: 'utf8', windowsHide: true }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { cwd: repo, env, windowsHide: true });
  }
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
  return git('commit-tree', tree, '-m', `commit ${n}`);
}
// The uncited object's hash sits in a binary file (a NUL byte), which, as for git grep -I, cites nothing.
git('update-ref', 'refs/heads/main', commit({
  'renders/intro.md': `attempt sha256:${obj.main.hex}\n`,
  'renders/intro.bin': Buffer.concat([Buffer.from(`${obj.uncited.hex}\n`), Buffer.from([0])]),
}));
git('update-ref', 'refs/heads/hb/backlog', commit({ 'receipts/DH-1/attempt.json': `{"output":"sha256:${obj.ledger.hex}"}\n` }));
git('update-ref', 'refs/remotes/origin/feature', commit({ 'notes.md': `${obj.remote.hex.toUpperCase()}\n` }));
git('tag', '-a', '-m', 'release', 'v1', commit({ 'release/assets.txt': `${obj.tag.hex}\n` }));
git('update-ref', 'refs/hb/workflow/k1/hb/backlog', commit({ 'receipts/DH-2/attempt.json': `sha256:${obj.workflow.hex}\n` }));

// Put again through hb: the 8-day-old uncited object becomes recent.
const reput = hb('put', obj.reput.file);
assert.equal(reput.status, 0, reput.stderr);

const cited = {
  main: 'refs/heads/main:renders/intro.md',
  ledger: 'refs/heads/hb/backlog:receipts/DH-1/attempt.json',
  remote: 'refs/remotes/origin/feature:notes.md',
  tag: 'refs/tags/v1:release/assets.txt',
  workflow: 'refs/hb/workflow/k1/hb/backlog:receipts/DH-2/attempt.json',
};
const allStay = () => names.forEach((name) => assert.ok(fs.existsSync(obj[name].object), `${name} object stays`));

test('prune lists remove only for the uncited old object, names a citing ref and path for each cited one, and removes nothing', () => {
  const res = hb('prune');
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split('\n').sort();
  const expected = [
    `remove sha256:${obj.uncited.hex} ${obj.uncited.bytes}`,
    ...Object.entries(cited).map(([name, at]) => `keep sha256:${obj[name].hex} cited by ${at}`),
    `keep sha256:${obj.recent.hex} recent`,
    `keep sha256:${obj.reput.hex} recent`,
  ].sort();
  assert.deepEqual(lines, expected);
  allStay();
});

test('a loose ref naming a missing commit stops the prune, naming the ref, and every object stays', () => {
  const broken = path.join(repo, '.git', 'refs', 'heads', 'broken');
  fs.writeFileSync(broken, `${'1'.repeat(40)}\n`);
  try {
    const res = hb('prune', '--yes');
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /refs\/heads\/broken/);
    allStay();
  } finally { fs.rmSync(broken); }
});

test('prune --yes removes exactly the uncited old object, prints its removal, and verify passes for the rest', () => {
  const res = hb('prune', '--yes');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`^removed sha256:${obj.uncited.hex}$`, 'm'));
  assert.equal(res.stdout.match(/^removed /gm).length, 1);
  assert.equal(fs.existsSync(obj.uncited.object), false);
  for (const name of names.filter((x) => x !== 'uncited')) assert.ok(fs.existsSync(obj[name].object), `${name} object stays`);
  const verify = hb('verify');
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.stdout.trim().split('\n').length, names.length - 1);
});
