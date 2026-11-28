// DH-1109: on an agent-owned paused task the resume refusal names the human owner an accepted handover names among
// those who may resume it, in the words of docs/guide/tasks.md, so a person reading it knows someone can lift it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, refine, task } from './backlog-helpers.mjs';

test('the resume refusal on an agent-owned pause names the handover owner as one who may resume it', () => {
  const p = fixtures.tasks(1);
  refine(p.project, 'DH-1', 'human:robert', { po: 'claude:coord', owner: 'claude:coord', coordinator: 'claude:coord' });
  task(p.project, ['pause', 'DH-1', '--reason', 'owner hold'], { as: 'claude:coord' });
  const out = task(p.project, ['resume', 'DH-1', '--channel', 'chat: lift the pause'], { as: 'claude:worker', fail: true });
  assert.match(out, /claude:worker may not resume DH-1: a paused task is resumed by its PO, its owner, a person the PO delegated, or, while the task's po and owner are both agents, the human owner its latest accepted handover names or, without one, the project's human owner; nothing recorded and DH-1 stays paused/);
  assert.equal(task(p.project, ['status', 'DH-1', '--json']).condition, 'PAUSED');
});
