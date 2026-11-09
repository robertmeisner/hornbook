import assert from 'node:assert/strict';
import test from 'node:test';
import { git, makeReady, refine, run, setup, task } from './backlog-helpers.mjs';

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
  git(project, 'remote', 'set-url', 'origin', '/nonexistent/hb-path-ownership');
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--json'], { env: { HB_FETCH_WINDOW: '9999' } }).status, 0);
});
