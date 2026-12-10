// DH-1365: the conflicts a pump reads back after a restart, from the lane.json of each closed lane.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { closedLaneConflicts } from '../src/lane.mjs';
import { statePath } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const conflict = (task, minutesAgo) => ({ task, files: ['app.mjs'], record: `/lanes/conflict-${task}.md`, at: at(minutesAgo) });

// DH-1856: a landed lane's conflict carries that lane's landing time (its closed time); a dropped lane's carries none.
test('closed lanes: the newest conflict per task from landed lanes and dropped lanes with no steps, nothing from the rest', () => {
  const project = path.join(TEST_TMP, 'project');
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  const lanes = statePath(project, 'integration/lane');
  const write = (id, content) => {
    fs.mkdirSync(path.join(lanes, id), { recursive: true });
    fs.writeFileSync(path.join(lanes, id, 'lane.json'), typeof content === 'string' ? content : JSON.stringify(content));
  };
  const step = { task: 'DH-1', merge: 'm1' };
  write('lane-a', { id: 'lane-a', outcome: 'landed', closed: at(25), steps: [step], conflicts: [conflict('DH-5', 90), conflict('DH-6', 30)] });
  write('lane-b', { id: 'lane-b', outcome: 'landed', closed: at(15), steps: [step], conflicts: [conflict('DH-5', 20)] });
  write('lane-c', { id: 'lane-c', outcome: 'dropped', closed: at(35), steps: [], conflicts: [conflict('DH-7', 40)] });
  // A lane dropped after its checks failed never reached origin; a landing in part and an old conflict count as nothing.
  write('lane-d', { id: 'lane-d', outcome: 'dropped', steps: [step], conflicts: [conflict('DH-8', 10)] });
  write('lane-e', { id: 'lane-e', outcome: 'landed in part', steps: [step], conflicts: [conflict('DH-9', 10)] });
  write('lane-f', { id: 'lane-f', outcome: 'landed', steps: [step], conflicts: [conflict('DH-10', 25 * 60)] });
  write('lane-g', '{ not json');
  fs.writeFileSync(path.join(lanes, 'current.json'), JSON.stringify({ id: 'open', steps: [], conflicts: [conflict('DH-11', 1)] }));

  const found = closedLaneConflicts(project, { now: NOW }).sort((a, b) => a.task.localeCompare(b.task));
  assert.deepEqual(found, [{ task: 'DH-5', at: at(20), landed: at(15) }, { task: 'DH-6', at: at(30), landed: at(25) }, { task: 'DH-7', at: at(40) }]);
});

test('closed lanes: a project with no lane folder has no conflicts', () => {
  const project = path.join(TEST_TMP, 'empty');
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  assert.deepEqual(closedLaneConflicts(project, { now: NOW }), []);
});
