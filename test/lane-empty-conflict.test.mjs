// DH-1619 (issue #149): a lane whose only task conflicts holds nothing to land, so its prep lines, the hand-off and
// hb lane status give the empty-lane route (hb lane drop, then the conflict run) in place of "after this lane lands".
// A new lane that every task was left out of says how to inspect and drop it (issue #460).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { git, task } from './backlog-helpers.mjs';
import { laneDrop, lanePrep, laneStatus } from '../src/lane.mjs';
import { COORD, fixture } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

test('only task conflicts: prep, the hand-off and status say nothing lands and give hb lane drop, then the conflict run', () => {
  const p = fixture({ file: 'app.mjs' });
  // DH-1's change of the long line is on origin's main already, so DH-2 conflicts with the branch itself.
  git(p.remote, 'update-ref', 'refs/heads/main', 'refs/heads/hb/task/DH-1');
  const prep = lanePrep(p.project, ['DH-2']);
  assert.deepEqual([prep.ok, prep.steps, prep.conflicts.map((c) => c.task)], [false, [], ['DH-2']]);
  const { record } = prep.conflicts[0];
  const out = prep.lines.join('\n');
  const line = prep.lines.find((l) => l.startsWith('DH-2: left out: app.mjs conflicts with the lane'));
  assert.ok(line, out);
  assert.match(line, /nothing lands/i);
  assert.ok(line.includes('hb lane drop') && line.includes(record), line);
  assert.doesNotMatch(out, /After this lane lands/);
  assert.equal(prep.createdEmpty, undefined, 'the conflict route already names hb lane drop');

  const text = fs.readFileSync(record, 'utf8');
  assert.ok(text.includes('hb lane drop') && text.includes('hb run hornbook-conflict --task DH-2'), text);
  assert.doesNotMatch(text, /once the lane has landed|holds the lane commits/);

  const { next } = laneStatus(p.project);
  assert.ok(next.includes('hb lane drop') && next.includes('hb run hornbook-conflict --task DH-2') && next.includes(record), next);
  assert.notEqual(next, 'hb lane prep <task>...');

  assert.equal(laneDrop(p.project).ok, true);
  assert.equal(fs.existsSync(record), true);
});

test('a task survives: the conflict keeps the "after this lane lands" wording', () => {
  const p = fixture({ file: 'app.mjs' });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.deepEqual([prep.added, prep.conflicts.map((c) => c.task)], [['DH-1'], ['DH-2']]);
  const line = prep.lines.find((l) => l.startsWith('DH-2: left out: app.mjs conflicts with the lane'));
  assert.match(line, /After this lane lands/);
  assert.match(fs.readFileSync(prep.conflicts[0].record, 'utf8'), /once the lane has landed/);
  assert.equal(laneDrop(p.project).ok, true);
});

test('a new lane that every task was left out of names its inspection, its drop and the next step of the task at another stage', () => {
  const p = fixture();
  task(p.project, ['new', 'Task 3'], { as: COORD });
  const prep = lanePrep(p.project, ['DH-3']);
  assert.deepEqual([prep.ok, prep.steps, prep.missing, prep.createdEmpty], [false, [], ['DH-3'], true]);
  const advice = prep.lines.at(-1);
  for (const part of ['hb lane status', 'hb lane drop', 'hb task next-step DH-3']) assert.ok(advice.includes(part), advice);
  assert.equal(laneStatus(p.project).lane, prep.lane, 'the lane stays open');

  // The lane exists now, so this call did not create it; then a task joins it and it holds something to land.
  const again = lanePrep(p.project, ['DH-3']);
  assert.deepEqual([again.createdEmpty, again.lines.some((l) => l.includes('hb lane drop'))], [undefined, false]);
  assert.equal(laneDrop(p.project).ok, true);
  const mixed = lanePrep(p.project, ['DH-1', 'DH-3']);
  assert.deepEqual([mixed.added, mixed.missing, mixed.createdEmpty, mixed.lines.some((l) => l.includes('hb lane drop'))], [['DH-1'], ['DH-3'], undefined, false]);
  assert.equal(laneDrop(p.project).ok, true);
});
