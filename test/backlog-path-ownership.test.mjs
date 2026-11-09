import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ownershipOverlap } from '../components/backlog/task.mjs';
import test from 'node:test';
import { git, makeReady, refine, run, setup, task } from './backlog-helpers.mjs';

test('ownership comparison folds Windows aliases but keeps Linux case-sensitive', () => {
  assert.equal(ownershipOverlap(['PACKAGE.JSON'], ['package.json'], ['package.json'], 'win32').blocking.length, 1);
  assert.equal(ownershipOverlap(['SRC/FOO.MJS'], ['src/foo.mjs'], [], 'win32').shared.length, 1);
  assert.equal(ownershipOverlap(['SRC/FOO.MJS'], ['src/foo.mjs'], [], 'linux').shared.length, 0);
});

test('current ownership reports clear, shared and blocked paths without changing claims or ledger', () => {
  const { project } = setup(2);
  refine(project, 'DH-1', 'claude:coord', { path: "'src/own.mjs'\n  - 'package.json'" });
  refine(project, 'DH-2', 'claude:coord', { path: "'src/shared.mjs'\n  - 'src/held/'\n  - 'harness.json'" });
  for (const id of ['DH-1', 'DH-2']) makeReady(project, id);
  task(project, ['claim', 'DH-1'], { as: 'codex:a' });
  task(project, ['claim', 'DH-2'], { as: 'codex:b' });
  const before = git(project, 'rev-parse', 'origin/hb/backlog');
  const claims = task(project, ['who', '--json']).claims;
  const res = task(project, ['path-ownership', 'DH-1', 'src/free.mjs', 'src/shared.mjs', 'src/held/inner.mjs', 'package-lock.json', 'package.json', 'harness.json', '--json']);
  assert.equal(res.ledger, before);
  assert.equal(res.advisory, true);
  assert.deepEqual(res.paths.map(({ path, status }) => [path, status]), [
    ['src/free.mjs', 'clear'], ['src/shared.mjs', 'shared'], ['src/held/inner.mjs', 'blocked'], ['package-lock.json', 'blocked'], ['package.json', 'clear'], ['harness.json', 'blocked'],
  ]);
  assert.deepEqual(res.paths[1].holders, [{ task: 'DH-2', status: 'shared' }]);
  assert.deepEqual(res.paths[2].holders, [{ task: 'DH-2', status: 'blocked' }]);
  assert.match(res.paths[3].reason, /exclusive.*not covered/);
  assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), before);
  assert.deepEqual(task(project, ['who', '--json']).claims, claims);
  for (const bad of [['../outside'], ['/absolute'], ['src/*.mjs']]) assert.notEqual(run(project, ['path-ownership', 'DH-1', ...bad, '--json']).status, 0);
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--no-fetch']).status, 0);
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--ref', before]).status, 0);
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.symlinkSync(project, path.join(project, 'src', 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  const alias = run(project, ['path-ownership', 'DH-1', 'src/alias/package.json', '--json']);
  assert.notEqual(alias.status, 0);
  assert.match(alias.stderr, /symlink|junction/i);
  fs.unlinkSync(path.join(project, 'src', 'alias'));
  fs.symlinkSync(path.dirname(project), path.join(project, 'src', 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/outside/file.mjs', '--json']).status, 0);
  fs.unlinkSync(path.join(project, 'src', 'outside'));
  fs.symlinkSync(project, path.join(project, 'src', 'held'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--json']).status, 0, 'a holder alias makes ownership unknown');
  fs.unlinkSync(path.join(project, 'src', 'held'));
  if (process.platform === 'win32') {
    const folded = task(project, ['path-ownership', 'DH-1', 'PACKAGE-LOCK.JSON', 'SRC/SHARED.MJS', '--json']);
    assert.deepEqual(folded.paths.map((p) => p.status), ['blocked', 'shared']);
    assert.notEqual(run(project, ['path-ownership', 'DH-1', 'package.json:stream', '--json']).status, 0);
  }
  git(project, 'remote', 'set-url', 'origin', '/nonexistent/hb-path-ownership');
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--json'], { env: { HB_FETCH_WINDOW: '9999' } }).status, 0);
});
