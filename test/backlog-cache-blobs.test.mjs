// DH-2307: the ledger cache keeps per commit only its file list, and each file's text once in hb/blobs/, shared by every
// task-script version; whatever the cache holds, a read prints what a read with no cache prints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { casWrite } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, run, task, tmp } from './backlog-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// A text no command prints: it lives only in a note file of the ledger.
const MARKER = 'dh2307-marker-0b5c1e7a-not-printed';
const COMMANDS = [['list'], ['list', '--json'], ['status', 'DH-1'], ['brief', '--now', '2026-11-04T12:00:00.000Z']];
// Every read fetches, so a commit another clone pushed is read at once.
const ENV = { HB_FETCH_WINDOW: '0' };

const hbDir = (project) => path.join(commonDir(project), 'hb');
const caches = (project) => ['cache', 'blobs'].map((d) => path.join(hbDir(project), d));
const clear = (project) => { for (const d of caches(project)) fs.rmSync(d, { recursive: true, force: true }); };
const save = (project) => {
  const kept = tmp();
  for (const d of caches(project)) if (fs.existsSync(d)) fs.cpSync(d, path.join(kept, path.basename(d)), { recursive: true });
  return kept;
};
const restore = (project, kept) => {
  clear(project);
  for (const d of caches(project)) if (fs.existsSync(path.join(kept, path.basename(d)))) fs.cpSync(path.join(kept, path.basename(d)), d, { recursive: true });
};
// The printed results and parsed entries go, so each command reads the ledger through the file lists and the blob store.
const forgetResults = (project) => {
  const root = path.join(hbDir(project), 'cache');
  for (const v of fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()) : []) {
    for (const f of fs.readdirSync(path.join(root, v.name)).filter((f) => f.startsWith('result-') || /^parsed.*\.json$/.test(f))) fs.rmSync(path.join(root, v.name, f));
  }
};
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).isFile()) : []);
const pieces = (project) => files(path.join(hbDir(project), 'blobs')).filter((f) => f.endsWith('.bin'));

function outputs(project, prepare) {
  return COMMANDS.map((args) => {
    prepare();
    const res = run(project, args, { env: ENV });
    assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr}`);
    return res.stdout;
  });
}

test('list, list --json, status and brief print the same with no cache, a cache at an ancestor, and a deleted or damaged blob store', () => {
  const { root, remote, project } = fixtures.tasks(2);
  casWrite(project, () => ({ message: 'marker', changes: new Map([['notes/marker.txt', `${MARKER}\n`]]) }));
  clear(project);
  // The cache filled at the ancestor commit.
  assert.equal(run(project, ['list', '--json'], { env: ENV }).status, 0);
  assert.ok(pieces(project).length > 0, 'the read stored the texts in hb/blobs/');
  const ancestor = save(project);
  // Another clone moves the ledger on: a new task and a changed note.
  const other = clone(root, remote, 'q');
  task(other, ['new', 'DH-3'], { as: 'claude:coord' });
  casWrite(other, () => ({ message: 'note', changes: new Map([['notes/marker.txt', `${MARKER} again\n`], ['notes/other.txt', 'other\n']]) }));

  const want = outputs(project, () => clear(project));
  assert.ok(want[1].includes('"DH-3"'), 'the reads see the moved ledger');
  assert.deepEqual(outputs(project, () => restore(project, ancestor)), want, 'a cache filled at an ancestor commit');
  // The cache filled at the tip, then its blob store deleted.
  clear(project);
  assert.equal(run(project, ['list', '--json'], { env: ENV }).status, 0);
  const full = save(project);
  assert.deepEqual(outputs(project, () => { restore(project, full); forgetResults(project); fs.rmSync(caches(project)[1], { recursive: true, force: true }); }), want, 'the blob store deleted');
  // Damaged: every piece cut short, or one printed text changed inside a piece.
  const cut = () => { restore(project, full); forgetResults(project); for (const f of pieces(project)) fs.truncateSync(f, Math.floor(fs.statSync(f).size / 2)); };
  assert.deepEqual(outputs(project, cut), want, 'the blob store cut short');
  const title = Buffer.from('DH-1');
  const altered = () => {
    restore(project, full);
    forgetResults(project);
    for (const f of pieces(project)) {
      const bytes = fs.readFileSync(f);
      for (let at = bytes.indexOf(title); at >= 0; at = bytes.indexOf(title, at + 1)) bytes[at + 3] = 0x39;
      fs.writeFileSync(f, bytes);
    }
  };
  assert.deepEqual(outputs(project, altered), want, 'a text changed inside the blob store');
});

test('each file\'s text is stored once, in hb/blobs/, after reads at three ledger commits by five script versions', () => {
  const { project } = fixtures.tasks(1);
  clear(project);
  const copy = (n) => {
    const dir = path.join(tmp(), 'backlog');
    fs.cpSync(path.join(HERE, '../components/backlog'), dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'task.mjs'), `// copy ${n}\n`);
    return dir;
  };
  const versions = [1, 2, 3, 4, 5].map(copy);
  const ledgers = new Set();
  const read = (script) => {
    const res = spawnSync(process.execPath, [path.join(script, 'task.mjs'), 'list', '--json', '--no-fetch'], { cwd: project, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '', HB_PROJECT: project }, windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(!res.stdout.includes(MARKER));
    ledgers.add(JSON.parse(res.stdout).ledger);
  };
  for (let n = 1; n <= 3; n++) {
    casWrite(project, () => ({ message: `commit ${n}`, changes: new Map([...(n === 1 ? [['notes/marker.txt', `${MARKER}\n`]] : []), [`notes/n${n}.txt`, `${n}\n`]]) }));
    for (const v of versions) read(v);
  }
  assert.equal(ledgers.size, 3);
  const holding = files(hbDir(project)).filter((f) => fs.readFileSync(f).includes(MARKER)).map((f) => path.relative(hbDir(project), f));
  assert.equal(holding.length, 1, holding.join('\n'));
  assert.ok(holding[0].startsWith('blobs' + path.sep), holding[0]);
});
