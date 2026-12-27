// hb lane end to end (src/lane.mjs): a real backlog with two tasks at VERIFY, a local bare origin and a release whose one
// check is a trivial command. Fixture evidence only. This file holds the landing and receipt cases.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { git, stageOf } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { laneCheck, laneDrop, laneLand, lanePrep, laneSplit, laneStatus } from '../src/lane.mjs';

import { COORD, fixture, originMain, checksRun, receipts, message, reusedLane } from './lane-fixture.mjs';

const { prepared, pushedWithoutRecord } = reusedLane(); // one lane for the file, put back for each case (DH-3005)

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

test('a missing lane worktree is recreated for check and land without repeating checks', () => {
  const p = fixture();
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  const { worktree } = laneStatus(p.project);
  fs.rmSync(worktree, { recursive: true });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.equal(git(worktree, 'rev-parse', 'HEAD'), prep.head);
  fs.rmSync(worktree, { recursive: true });
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(originMain(p), prep.head);
  assert.equal(checksRun(p), 1);
  for (const result of [checked, landed]) {
    assert.equal(result.lines.filter((line) => line.includes('recreated') && line.includes(worktree)).length, 1);
  }
});

test('a missing lane worktree and missing head require dropping the lane before any push', () => {
  const p = fixture();
  const prep = prepared(p);
  fs.rmSync(laneStatus(p.project).worktree, { recursive: true });
  fs.rmSync(path.join(p.project, '.git/objects', prep.head.slice(0, 2), prep.head.slice(2)));
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /hb lane drop/);
  assert.equal(originMain(p), prep.steps[0].base);
});

test('a land whose process died between the push and its record continues from origin; a land after the recording only cleans up', () => {
  const p = fixture();
  const prep = prepared(p);
  pushedWithoutRecord(p);
  assert.equal(originMain(p), prep.head);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify')), [[], []]);
  // A drop would lose the receipts the pushed head is owed.
  assert.match(message(() => laneDrop(p.project)), /origin's main holds the merge of DH-1 DH-2 without a verify receipt of this lane/);
  assert.match(message(() => lanePrep(p.project, [])), /origin's main holds lane commits; .*nothing is added/);
  // The PO of both tasks is not on integration.allow: it records nothing, also once the head is pushed.
  assert.match(message(() => laneLand(p.project, { actor: 'human:robert' })), /integration\.allow does not name human:robert for main; nothing is recorded/);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify')), [[], []]);
  process.env.HB_TEST_LANE_FAIL = 'cleanup';
  let first;
  try { first = laneLand(p.project, { actor: COORD }); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  assert.deepEqual([first.ok, first.cleaned, first.integrated], [true, false, prep.head]);
  assert.equal(first.lines.some((l) => l.startsWith('pushed')), false);
  const again = laneLand(p.project, { actor: COORD });
  assert.deepEqual([again.ok, again.cleaned], [true, true]);
  assert.match(again.lines.join('\n'), /was landed and recorded before; only its cleanup was left/);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
  assert.equal(laneStatus(p.project).lane, null);
  assert.equal(originMain(p), prep.head);
  // DH-1254: the temporary folder is the test's own, and a checked and landed lane leaves no worktree or check folder in it.
  assert.ok(os.tmpdir().startsWith(TEST_TMP + path.sep), os.tmpdir());
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('hb-lane')), []);
});

test('after its own push the lane records on the pass the push stood on, even once a retained log is gone; without proof of its push it asks for the checks again', () => {
  const p = fixture();
  const prep = prepared(p);
  process.env.HB_TEST_LANE_FAIL = 'before-record';
  try { assert.match(message(() => laneLand(p.project, { actor: COORD })), /stopped by HB_TEST_LANE_FAIL/); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  assert.equal(laneStatus(p.project).pushed, prep.head);
  assert.match(message(() => laneSplit(p.project, [])), /origin's main holds commits of the lane; nothing is split/);
  const state = path.join(p.project, '.harness/integration/lane/current.json');
  const lane = JSON.parse(fs.readFileSync(state, 'utf8'));
  fs.rmSync(path.join(p.project, lane.result.records[0].output));
  // A failed run of the checks on the pushed head is never the pass that stays the evidence.
  process.env.FAKE_CHECK_FAIL = '1';
  try { assert.equal(laneCheck(p.project).ok, false); } finally { delete process.env.FAKE_CHECK_FAIL; }
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the checks did not pass on the lane head/);
  // The same lane without its proof of the push, or with a proof naming another head or another lane, is refused:
  // nothing says the pass came before this push.
  for (const pushProof of [null, { ...lane.pushProof, to: prep.steps[0].merge }, { ...lane.pushProof, run: 'lane-other' }]) {
    fs.writeFileSync(state, JSON.stringify({ ...lane, pushProof }));
    assert.match(message(() => laneLand(p.project, { actor: COORD })), /retained log no longer matches its record; run hb lane check/);
  }
  fs.writeFileSync(state, JSON.stringify(lane));
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true);
  assert.match(landed.lines.join('\n'), /the checks are not run again/);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
  assert.equal(checksRun(p), 2);
});

test('a land about to push applies every check again: after origin was reset, the pass of the earlier push no longer counts', () => {
  const p = fixture();
  const prep = prepared(p);
  process.env.HB_TEST_LANE_FAIL = 'before-record';
  try { assert.match(message(() => laneLand(p.project, { actor: COORD })), /stopped by HB_TEST_LANE_FAIL/); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  // Someone undoes the batch on origin; then a retained log of the pass goes missing, or a new release is activated.
  git(p.project, 'push', '-q', '-f', 'origin', `${prep.steps[0].base}:refs/heads/main`);
  const state = path.join(p.project, '.harness/integration/lane/current.json');
  const saved = fs.readFileSync(state, 'utf8');
  const log = path.join(p.project, JSON.parse(saved).result.records[0].output);
  const kept = fs.readFileSync(log);
  fs.rmSync(log);
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /retained log no longer matches its record; run hb lane check/);
  // Seeing origin without the head, land clears the saved push record, so no later push can reuse the old pass.
  assert.deepEqual([laneStatus(p.project).pushed, JSON.parse(fs.readFileSync(state, 'utf8')).pushProof], [null, null]);
  fs.writeFileSync(log, kept);
  fs.writeFileSync(state, saved);
  fs.cpSync(path.join(p.project, '.harness/releases/test'), path.join(p.project, '.harness/releases/test2'), { recursive: true });
  fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'test2' }));
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the active release changed to test2 since the checks ran on test/);
  assert.equal(laneStatus(p.project).pushed, null);
  assert.equal(originMain(p), prep.steps[0].base);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify')), [[], []]);
});

test('a lane once pushed whose head origin no longer holds can be split and dropped; its saved push record is cleared', () => {
  const p = fixture();
  const prep = prepared(p);
  process.env.HB_TEST_LANE_FAIL = 'before-record';
  try { message(() => laneLand(p.project, { actor: COORD })); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  // Origin is reset to the base and another integration lands there, without the lane head.
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', 'other', prep.steps[0].base);
  fs.writeFileSync(path.join(p.project, 'other.txt'), 'other\n');
  git(p.project, 'add', 'other.txt');
  git(p.project, 'commit', '-qm', 'another integration');
  git(p.project, 'push', '-q', '-f', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'checkout', '-q', 'main');
  const split = laneSplit(p.project, ['DH-2']);
  assert.match(split.lines.join('\n'), /does not hold the lane head [0-9a-f]{12}; the lane's saved push record is cleared/);
  assert.deepEqual([split.steps.map((s) => s.task), laneStatus(p.project).pushed], [['DH-1'], null]);
  assert.equal(laneDrop(p.project).ok, true);
  assert.equal(laneStatus(p.project).lane, null);
});

test('a pushed head whose process died before the proof, under a new release and without its worktree, is checked again and recorded', () => {
  const p = fixture();
  const prep = prepared(p);
  pushedWithoutRecord(p);
  fs.cpSync(path.join(p.project, '.harness/releases/test'), path.join(p.project, '.harness/releases/test2'), { recursive: true });
  fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'test2' }));
  const { worktree } = laneStatus(p.project);
  fs.rmSync(worktree, { recursive: true, force: true });
  git(p.project, 'worktree', 'prune');
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the active release changed to test2.*run hb lane check again/);
  assert.deepEqual([laneCheck(p.project).ok, checksRun(p)], [true, 2]);
  assert.deepEqual(laneLand(p.project, { actor: COORD }).stages, { 'DH-1': 'ACCEPTANCE', 'DH-2': 'ACCEPTANCE' });
  assert.equal(originMain(p), prep.head);
});

test('a land after one task\'s receipt was given up records the other, counts both, and points the given-up task at its own verify record', () => {
  const p = fixture();
  prepared(p);
  pushedWithoutRecord(p);
  laneDrop(p.project, { giveUp: 'DH-1', actor: COORD });
  const landed = laneLand(p.project, { actor: COORD });
  const text = landed.lines.join('\n');
  assert.equal(landed.ok, true, text);
  assert.match(text, /^1 verify receipt recorded \(DH-2\); given up: DH-1; the lane accepts no task/m);
  assert.match(text, /^next: DH-1: its receipt was given up; record its verify with hb task record DH-1 verify --file <verify\.json> --as <coordinator>$/m);
  // None of the lane's own steps, which would all refuse DH-1 now.
  assert.doesNotMatch(text, /hb lane (prep|check|land)|hb deliver DH-1/);
  assert.deepEqual([receipts(p, 'DH-1', 'verify').length, receipts(p, 'DH-2', 'verify').length], [0, 1]);
});

// The lane head H was pushed and its process died before recording; origin is then reset to the merge of DH-1.
const prefixOnOrigin = (p, prep) => {
  pushedWithoutRecord(p);
  git(p.project, 'push', '-q', '-f', 'origin', `${prep.steps[0].merge}:refs/heads/main`);
};

test('origin reset to the first step of a pushed lane: that step is owed its receipt, is recorded after a check on it, and the rest is no longer owed', () => {
  const p = fixture();
  const prep = prepared(p);
  prefixOnOrigin(p, prep);
  assert.match(message(() => laneDrop(p.project)), /origin's main holds the merge of DH-1 without a verify receipt of this lane/);
  assert.match(message(() => lanePrep(p.project, [])), /nothing is added/);
  // The refusal comes first and keeps the line that says DH-2 is no longer owed.
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /^the checks have not run on [0-9a-f]{12}, the last lane commit origin's main holds; run hb lane check\n[^]*DH-2 is not on it and no longer owed by this lane$/);
  // The check passes only on a tree without DH-2's file, so a pass proves it ran on the merge of DH-1.
  process.env.FAKE_CHECK_PASS = 'first';
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.FAKE_CHECK_PASS; }
  assert.deepEqual([checked.ok, checked.head], [true, prep.steps[0].merge]);
  assert.match(checked.lines.join('\n'), /holds the lane only up to the merge of DH-1 .*; DH-2 is not on it and no longer owed by this lane/);
  assert.match(laneStatus(p.project).next, /^hb lane land --as/);
  const landed = laneLand(p.project, { actor: COORD });
  assert.deepEqual([landed.tasks, landed.integrated, landed.stages], [['DH-1'], prep.steps[0].merge, { 'DH-1': 'ACCEPTANCE' }]);
  const [v] = receipts(p, 'DH-1', 'verify');
  assert.deepEqual([v.integrated, v.range, v.batch], [prep.steps[0].merge, { base: prep.steps[0].base, head: prep.steps[0].merge }, ['DH-1']]);
  assert.deepEqual([receipts(p, 'DH-2', 'verify'), stageOf(p.project, 'DH-2'), originMain(p)], [[], 'VERIFY', prep.steps[0].merge]);
  assert.equal(laneStatus(p.project).lane, null);
});

test('origin reset to the first step of a pushed lane, plus a new commit: that step can be given up, and only that step', () => {
  const p = fixture();
  const prep = prepared(p);
  prefixOnOrigin(p, prep);
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', 'later', 'origin/main');
  fs.writeFileSync(path.join(p.project, 'later.txt'), 'later\n');
  git(p.project, 'add', 'later.txt');
  git(p.project, 'commit', '-qm', 'a later integration');
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'checkout', '-q', 'main');
  assert.match(message(() => laneDrop(p.project)), /holds the merge of DH-1 without a verify receipt/);
  assert.match(message(() => laneDrop(p.project, { giveUp: 'DH-2', actor: COORD })), /owes no verify receipt to DH-2; it owes DH-1/);
  const gave = laneDrop(p.project, { giveUp: 'DH-1', actor: COORD }).lines.join('\n');
  assert.ok(gave.includes('hb task record DH-1 verify --file') && gave.includes(`"head":"${prep.steps[0].merge}"`), gave);
  assert.match(gave, /ends landed in part/);
  assert.equal(laneStatus(p.project).lane, null);
});

test('a task after a conflicting one still joins the lane and lands; the conflicting task stays at VERIFY with its hand-off', () => {
  const p = fixture({ file: 'app.mjs', third: true });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']);
  assert.deepEqual([prep.steps.map((s) => s.task), prep.missing, prep.conflicts.map((c) => c.task)], [['DH-1', 'DH-3'], ['DH-2'], ['DH-2']]);
  process.env.FAKE_CHECK_PASS = '1';
  try { assert.equal(laneCheck(p.project).ok, true); } finally { delete process.env.FAKE_CHECK_PASS; }
  const landed = laneLand(p.project, { actor: COORD });
  assert.deepEqual([landed.tasks, landed.stages], [['DH-1', 'DH-3'], { 'DH-1': 'ACCEPTANCE', 'DH-3': 'ACCEPTANCE' }]);
  assert.equal(originMain(p), prep.head);
  assert.deepEqual([receipts(p, 'DH-2', 'verify'), stageOf(p.project, 'DH-2')], [[], 'VERIFY']);
});
