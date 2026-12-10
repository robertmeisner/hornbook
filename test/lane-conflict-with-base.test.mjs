// DH-1849: a task the lane leaves out only because it conflicts with what origin's integration branch already holds is
// marked withIntegration, and its hand-off and prep line say the repair can start now, without waiting for the landing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import * as lane from '../src/lane.mjs';
import { fixture } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

test('conflict with origin itself: DH-2 is marked withIntegration and told the repair can start now, while DH-3 joins', () => {
  const p = fixture({ file: 'app.mjs', third: true });
  // DH-1's change of the long line is on origin's main already; DH-3 only adds a file of its own.
  git(p.remote, 'update-ref', 'refs/heads/main', 'refs/heads/hb/task/DH-1');
  const prep = lane.lanePrep(p.project, ['DH-3', 'DH-2']);
  assert.deepEqual([prep.added, prep.conflicts.map((c) => c.task)], [['DH-3'], ['DH-2']], prep.lines.join('\n'));
  const [c] = prep.conflicts;
  assert.equal(c.withIntegration, true);
  const line = prep.lines.find((l) => l.startsWith('DH-2: left out: app.mjs conflicts with the lane'));
  assert.match(line, /can start now/);
  assert.doesNotMatch(line, /After this lane lands/);
  const text = fs.readFileSync(c.record, 'utf8');
  assert.match(text, /can start now/);
  assert.doesNotMatch(text, /once the lane has landed/);
  assert.deepEqual(lane.openLaneConflicts?.(p.project), [{ task: 'DH-2', at: c.at, withIntegration: true }]);
  assert.equal(lane.laneDrop(p.project).ok, true);
});

test('conflict with a lane task: DH-2 is not marked and keeps "once the lane has landed"', () => {
  const p = fixture({ file: 'app.mjs' });
  const prep = lane.lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.deepEqual([prep.added, prep.conflicts.map((c) => c.task)], [['DH-1'], ['DH-2']], prep.lines.join('\n'));
  const [c] = prep.conflicts;
  assert.equal(c.withIntegration, undefined);
  assert.match(fs.readFileSync(c.record, 'utf8'), /once the lane has landed/);
  assert.doesNotMatch(prep.lines.join('\n'), /can start now/);
  assert.deepEqual(lane.openLaneConflicts?.(p.project), [{ task: 'DH-2', at: c.at, withIntegration: false }]);
  assert.equal(lane.laneDrop(p.project).ok, true);
});
