// DH-1840 criterion 2: each row of `hb task list --json` names the task's coordinator, the holder of the coordinator
// role the task's derived roles name, so the Tasks board can tell the coordinator's own claim from another actor's.
import assert from 'node:assert/strict';
import test from 'node:test';
import { refine, setup, task } from './backlog-helpers.mjs';

test('each task list row names its own coordinator', () => {
  const { project } = setup(2);
  refine(project, 'DH-2', 'claude:coord', { coordinator: 'codex:lead' });
  const rows = Object.fromEntries(task(project, ['list', '--json']).tasks.map((r) => [r.id, r]));
  assert.equal(rows['DH-1'].coordinator, 'claude:coord', 'the coordinator the task names');
  assert.equal(rows['DH-2'].coordinator, 'codex:lead', 'each task its own, not a project-wide name');
});
