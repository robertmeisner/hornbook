import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const SIBLING = '../sibling/schema.sql';
// One READY task per entry, in one migrate write, with the sibling folder beside the project so its path resolves (DH-1723).
function readyTasks(paths) {
  const { project } = setup(0);
  fs.mkdirSync(path.join(project, '..', 'sibling'), { recursive: true });
  fs.writeFileSync(path.join(project, '..', 'sibling', 'schema.sql'), 'create table t (id int);\n');
  const tasks = Object.entries(paths).map(([id, list], i) => ({
    meta: {
      id, title: id, labels: [], dependencies: [], ordinal: i + 1,
      po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents',
      baseline: 'main', integration: 'main', environment: 'local', paths: list, permissions: 'none',
    },
    sections: {
      description: `Do ${id}.`, scope: 'The change.', excluded: 'Everything else.',
      acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: 'Build it',
    },
    legacyStage: 'READY', history: `migrated test fixture ${id}`,
  }));
  task(project, ['migrate', '--manifest', writeJsonFile(tmp(), 'ready.json', { schema: 1, tasks }), '--json'], { as: 'claude:coord' });
  return project;
}
const REASON = /DH-1 changes only paths outside this repository \(\.\.\/sibling\/schema\.sql\): external: deliver it by hand/;

describe('a task whose paths all lie outside the repository', () => {
  test('claim refuses it with the reason and creates no task branch', () => {
    const project = readyTasks({ 'DH-1': [SIBLING] });
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), REASON);
    assert.equal(git(project, 'ls-remote', 'origin', 'refs/heads/hb/task/DH-1'), '');
  });

  test('next --parallel proposes only the in-repository task and skips the external one with the same reason', () => {
    const project = readyTasks({ 'DH-1': [SIBLING], 'DH-2': ['src/b.mjs'] });
    const set = task(project, ['next', '--parallel', '2', '--json'], { as: 'codex:w1' });
    assert.deepEqual(set.tasks.map((t) => t.id), ['DH-2']);
    assert.match(set.skipped.find((s) => s.id === 'DH-1')?.reason ?? '', REASON);
  });

  test('a task with one path inside the repository is still claimed and gets its task branch', () => {
    const project = readyTasks({ 'DH-1': ['src/a.mjs', SIBLING] });
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.ok(git(project, 'ls-remote', 'origin', 'refs/heads/hb/task/DH-1'));
  });
});
