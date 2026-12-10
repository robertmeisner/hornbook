// DH-1749: the Tasks page's Find matches a task by its id or the words of its title (src/ui-find.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import { findTasks } from '../src/ui-find.mjs';

const ids = (tasks) => tasks.map((t) => t.id);

test('an exact id, in any case, returns that task alone, not a task whose title names it', () => {
  const tasks = [{ id: 'DH-1700', title: 'Follow-ups to DH-1691' }, { id: 'DH-1691', title: "A run's page draws its steps as one connected flow" }];
  assert.deepEqual(ids(findTasks(tasks, 'dh-1691')), ['DH-1691']);
  assert.deepEqual(ids(findTasks(tasks, '  DH-1691 ')), ['DH-1691'], 'surrounding spaces do not matter');
});

test('every word must be in the id or the title, in any case', () => {
  const tasks = [{ id: 'DH-1702', title: 'Flow chart notes' }, { id: 'DH-1691', title: "A run's page draws its steps as one connected flow" }];
  assert.deepEqual(ids(findTasks(tasks, 'connected flow')), ['DH-1691']);
  assert.deepEqual(ids(findTasks(tasks, 'FLOW')), ['DH-1702', 'DH-1691'], 'one word matches both titles, in input order');
  assert.deepEqual(ids(findTasks(tasks, 'zzzz')), [], 'no match');
  assert.deepEqual(ids(findTasks(tasks, '   ')), [], 'no words, no match');
});

test('a task whose id holds the text comes first, then title matches in input order', () => {
  const tasks = [{ id: 'DH-5', title: 'Notes about 17' }, { id: 'DH-170', title: 'Other' }, { id: 'DH-9', title: 'More on 17' }, { id: 'DH-17', title: 'Seventeen' }];
  assert.deepEqual(ids(findTasks(tasks, '17')), ['DH-170', 'DH-17', 'DH-5', 'DH-9']);
  assert.deepEqual(ids(findTasks(tasks, 'dh-1')), ['DH-170', 'DH-17'], 'a partial id is not an exact one');
});
