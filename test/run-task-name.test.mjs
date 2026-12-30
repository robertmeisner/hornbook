// DH-2169: the task a run works on is read from its message; a run with no task reads as none, not its first word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskOf } from '../src/run-cancel.mjs';

test('a run whose message starts with an ordinary word has no task', () => {
  assert.equal(taskOf({ user_message: 'Provider spend view this week' }), null);
  assert.equal(taskOf({ user_message: 'Look at this' }), null);
});

test('a run that names its task keeps that task', () => {
  assert.equal(taskOf({ user_message: 'Backlog task DH-7 - do it' }), 'DH-7');
  assert.equal(taskOf({ user_message: 'DH-12 build it' }), 'DH-12');
  assert.equal(taskOf({ user_message: 'note: Backlog task DH-3 (x)' }), 'DH-3');
});
