// DH-1917: a paused task's status says why it is paused, and history rows carry the reason their receipt records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, task } from './backlog-helpers.mjs';

const history = (project) => task(project, ['history', 'DH-1', '--json', '--no-fetch']).history;

test('status prints a paused task\'s reason, and history rows carry the pause and rejection reasons', () => {
  const { project } = fixtures.ready();
  task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'human:robert' });
  assert.match(task(project, ['status', 'DH-1', '--no-fetch']), /^paused: hold$/m);
  assert.equal(history(project).filter((r) => r.type === 'checkpoint').at(-1).reason, 'hold');

  task(project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'wrong', '--channel', 'chat: no'], { as: 'human:robert' });
  const rejection = history(project).filter((r) => r.type === 'owner-decision').at(-1);
  assert.equal(rejection.reason, 'wrong');
  assert.equal(rejection.returnTo, 'IMPLEMENTING');
});
