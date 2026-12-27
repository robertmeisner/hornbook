// DH-1365: the conflicts a pump reads back after a restart, from the lane.json of each closed lane.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { closedLaneConflicts, laneCheck, laneLand, lanePrep, laneSplit, laneStatus, openLaneConflicts } from '../src/lane.mjs';
import { git, run } from './backlog-helpers.mjs';
import { COORD, fixture } from './lane-fixture.mjs';
import { statePath } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const conflict = (task, minutesAgo) => ({ task, files: ['app.mjs'], record: `/lanes/conflict-${task}.md`, at: at(minutesAgo) });

// DH-1856: a landed lane's conflict carries that lane's landing time (its closed time); a dropped lane's carries none.
// DH-1897: each carries the files its lane recorded, and none when the lane recorded none.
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
  write('lane-c', { id: 'lane-c', outcome: 'dropped', closed: at(35), steps: [], conflicts: [{ ...conflict('DH-7', 40), files: undefined }] });
  // A lane dropped after its checks failed never reached origin; a landing in part and an old conflict count as nothing.
  write('lane-d', { id: 'lane-d', outcome: 'dropped', steps: [step], conflicts: [conflict('DH-8', 10)] });
  write('lane-e', { id: 'lane-e', outcome: 'landed in part', steps: [step], conflicts: [conflict('DH-9', 10)] });
  write('lane-f', { id: 'lane-f', outcome: 'landed', steps: [step], conflicts: [conflict('DH-10', 25 * 60)] });
  write('lane-g', '{ not json');
  fs.writeFileSync(path.join(lanes, 'current.json'), JSON.stringify({ id: 'open', steps: [], conflicts: [conflict('DH-11', 1)] }));

  const found = closedLaneConflicts(project, { now: NOW }).sort((a, b) => a.task.localeCompare(b.task));
  assert.deepEqual(found, [
    { task: 'DH-5', at: at(20), landed: at(15), files: ['app.mjs'] },
    { task: 'DH-6', at: at(30), landed: at(25), files: ['app.mjs'] },
    { task: 'DH-7', at: at(40) },
  ]);
});

test('closed lanes: a project with no lane folder has no conflicts', () => {
  const project = path.join(TEST_TMP, 'empty');
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  assert.deepEqual(closedLaneConflicts(project, { now: NOW }), []);
});

// DH-1891: hb lane split carries the conflicts of tasks the first prep left out into the rebuilt lane, so the pump repairs
// them once it lands. A real lane: DH-1 and DH-2 change the same line of app.mjs, DH-3 adds a file of its own.
process.env.HB_HEAVY_CHECKS = '0';
const lanes = (p) => statePath(p.project, 'integration/lane');
const closedAt = (p, id) => JSON.parse(fs.readFileSync(path.join(lanes(p), id, 'lane.json'), 'utf8')).closed;
const land = (p) => {
  process.env.FAKE_CHECK_PASS = '1';
  try { assert.equal(laneCheck(p.project).ok, true); } finally { delete process.env.FAKE_CHECK_PASS; }
  return laneLand(p.project, { actor: COORD });
};
const splitOff = (p) => {
  const prep = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']);
  assert.deepEqual([prep.steps.map((s) => s.task), prep.conflicts.map((c) => c.task)], [['DH-1', 'DH-3'], ['DH-2']]);
  return prep;
};

test('split: a task the first prep left out on a conflict is returned once the rebuilt lane lands, with its own time', () => {
  const p = fixture({ file: 'app.mjs', third: true });
  const prep = splitOff(p);
  const split = laneSplit(p.project, ['DH-3']);
  assert.deepEqual(split.steps.map((s) => s.task), ['DH-1']);
  const carried = laneStatus(p.project).conflicts;
  assert.deepEqual(land(p).tasks, ['DH-1']);
  assert.deepEqual(closedLaneConflicts(p.project), [{ task: 'DH-2', at: prep.conflicts[0].at, landed: closedAt(p, split.lane), files: ['app.mjs'] }]);
  // The rebuilt lane holds the conflict as the first prep recorded it: files, hand-off, time and withIntegration alike.
  assert.deepEqual(carried, prep.conflicts);
});

test('split: a conflict of the task the split names is not carried', () => {
  const p = fixture({ file: 'app.mjs', third: true });
  const prep = splitOff(p);
  const state = path.join(lanes(p), 'current.json');
  const lane = JSON.parse(fs.readFileSync(state, 'utf8'));
  lane.conflicts.push({ ...prep.conflicts[0], task: 'DH-3' });
  fs.writeFileSync(state, JSON.stringify(lane));
  const split = laneSplit(p.project, ['DH-3']);
  land(p);
  assert.deepEqual(closedLaneConflicts(p.project), [{ task: 'DH-2', at: prep.conflicts[0].at, landed: closedAt(p, split.lane), files: ['app.mjs'] }]);
});

test('split: a task the rebuilt lane\'s prep records again appears once, with the newer time', () => {
  const p = fixture({ file: 'app.mjs', third: true });
  const first = splitOff(p).conflicts[0];
  const split = laneSplit(p.project, ['DH-3']);
  const again = lanePrep(p.project, ['DH-2']).conflicts;
  assert.deepEqual(again.map((c) => c.task), ['DH-2']);
  assert.ok(Date.parse(again[0].at) >= Date.parse(first.at));
  assert.deepEqual(laneStatus(p.project).conflicts, again);
  land(p);
  assert.deepEqual(closedLaneConflicts(p.project), [{ task: 'DH-2', at: again[0].at, landed: closedAt(p, split.lane), files: ['app.mjs'] }]);
});

// DH-3013: a landing prepared before the yes also names the reviewed commit that conflicted, so the pump sees a later review.
test('a conflict of a landing prepared before the yes names the commit that conflicted, in the open lane and once landed', () => {
  const p = fixture({ file: 'app.mjs' });
  const reviewed = git(p.remote, 'rev-parse', 'refs/heads/hb/task/DH-2');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2'], { byPump: true, beforeYes: true });
  const { at: time } = prep.conflicts[0];
  assert.deepEqual(openLaneConflicts(p.project), [{ task: 'DH-2', at: time, withIntegration: false, reviewedHead: reviewed }]);
  assert.equal(run(p.project, ['land-yes', `DH-1@${git(p.remote, 'rev-parse', 'refs/heads/hb/task/DH-1')}`], { as: COORD }).status, 0);
  land(p);
  assert.deepEqual(closedLaneConflicts(p.project), [{ task: 'DH-2', at: time, landed: closedAt(p, prep.lane), files: ['app.mjs'], reviewedHead: reviewed }]);
});
