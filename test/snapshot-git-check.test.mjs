// DH-1709: snapshotGit keeps a snapshot only when its checked-out files match the commit. A post-checkout hook that
// deletes a tracked file and exits 0 stands in for Git on Windows silently skipping a path that is too long.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { snapshotDir, snapshotGit } from '../src/resolve.mjs';
import { withConfigEntry } from '../src/git-longpaths.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const MISSING = 'sub/b.txt';

const repo = path.join(TEST_TMP, 'snapshot-src');
fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
fs.writeFileSync(path.join(repo, MISSING), 'b\n');
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'add', '-A');
git(repo, 'commit', '-q', '-m', 'fixture');
const commit = git(repo, 'rev-parse', 'HEAD').trim();

const hooks = path.join(TEST_TMP, 'snapshot-hooks');
fs.mkdirSync(hooks);
fs.writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\nrm -f ${MISSING}\nexit 0\n`, { mode: 0o755 });

// Runs fn with core.hooksPath set for this process only; every variable it sets is restored, also when fn throws.
function withHooks(fn) {
  const added = withConfigEntry(process.env, 'core.hooksPath', hooks);
  const saved = Object.fromEntries(Object.keys(added).filter((k) => added[k] !== process.env[k]).map((k) => [k, process.env[k]]));
  Object.assign(process.env, added);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => !e.isDirectory())
  .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
  .sort();

test('a checkout that exits 0 with a file missing is refused', () => {
  const marker = path.join(snapshotDir(commit), '.hb-complete');
  assert.throws(() => withHooks(() => snapshotGit({ url: repo }, commit)), (err) => {
    assert.match(err.message, new RegExp(commit));
    assert.ok(err.message.includes(MISSING), err.message);
    return true;
  });
  assert.equal(fs.existsSync(marker), false);
  assert.equal(Object.values(process.env).includes(hooks), false, 'the hook setting is restored');
});

test('a refused snapshot is fetched again', () => {
  const dir = snapshotGit({ url: repo }, commit);
  const expected = git(repo, 'ls-tree', '-r', '--name-only', commit).split('\n').filter(Boolean).sort();
  assert.deepEqual(filesIn(dir).filter((f) => f !== '.hb-complete'), expected);
  assert.ok(fs.existsSync(path.join(dir, '.hb-complete')));
});

// DH-2718: the history of a shared harness was replaced, for example published again as one fresh commit.
test('a commit the repository no longer holds is refused with the way out', () => {
  const url = path.join(TEST_TMP, 'replaced-src');
  const publish = (text) => {
    fs.rmSync(path.join(url, '.git'), { recursive: true, force: true });
    fs.mkdirSync(url, { recursive: true });
    fs.writeFileSync(path.join(url, 'a.txt'), text);
    git(url, 'init', '-q', '-b', 'main');
    git(url, 'add', '-A');
    git(url, 'commit', '-q', '-m', 'publish');
    git(url, 'tag', 'v1.0.0');
    return git(url, 'rev-parse', 'HEAD').trim();
  };
  const lost = publish('old\n');
  publish('new\n');
  const refusal = (source) => {
    let message;
    assert.throws(() => snapshotGit({ url, ...source }, lost), (err) => { message = err.message; return true; });
    assert.ok(message.includes(url) && message.includes(lost), message);
    assert.match(message, /history may have been replaced/);
    assert.match(message, /ask .*why/);
    const store = path.dirname(snapshotDir(lost));
    assert.deepEqual(fs.readdirSync(store).filter((f) => f.startsWith(lost)), [], 'a folder for the lost commit stayed in the store');
    return message;
  };
  for (const source of [{}, { constraint: '1.0' }]) {
    const message = refusal(source);
    assert.match(message, /hb update/);
    assert.match(message, /hb upgrade --locked/);
  }
  const pinned = refusal({ commit: lost });
  assert.match(pinned, /source\.commit in the manifest/);
  assert.doesNotMatch(pinned, /takes the newest version/);
});
