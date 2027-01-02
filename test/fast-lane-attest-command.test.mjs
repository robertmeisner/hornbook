import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, task, tmp, writeJsonFile, commitOnTaskBranch, git } from './backlog-helpers.mjs';
import { lanePrep } from '../src/lane.mjs';

// DH-1717: a fast-lane task left out for its diff attestation names the command that attests it.
const ATTEST = 'hb task fast-lane-diff DH-1';

// A fast-lane task DH-1, claimed, whose branch changes `files`; with `review` its run and review are recorded, so it is at VERIFY.
function fastLaneTask(files, review = true) {
  const p = fixtures.tasks(1);
  const { project } = p;
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  let head;
  for (const file of files) head = commitOnTaskBranch(project, 'DH-1', file);
  if (!review) return p;
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  return p;
}
const fastLane = (project) => task(project, ['show', 'DH-1', '--json']).derived.fastLane;

test('a reviewed fast-lane task at VERIFY without a diff attestation names the attest command in show --json', () => {
  const { project } = fastLaneTask(['docs/change.md']);
  const d = task(project, ['show', 'DH-1', '--json']).derived;
  assert.equal(d.stage, 'VERIFY');
  assert.equal(d.fastLane.next, ATTEST);
  assert.equal(task(project, ['status', 'DH-1', '--json']).fastLane.next, ATTEST);
});

test('lane prep leaves out a reviewed fast-lane task without a diff attestation naming the attest command', () => {
  const { project } = fastLaneTask(['docs/change.md']);
  git(project, 'checkout', '-q', 'main');
  const prep = lanePrep(project, ['DH-1']);
  assert.deepEqual(prep.lines.filter((l) => l.startsWith('DH-1: ')), [`DH-1: left out: diff attestation missing or stale; inspect the diff and attest it with ${ATTEST}`]);
});

test('task status text of a reviewed fast-lane task without a diff attestation names the attest command', () => {
  const { project } = fastLaneTask(['docs/change.md']);
  assert.ok(task(project, ['status', 'DH-1']).split('\n').includes(`  fast lane: diff attestation missing or stale; inspect the diff and attest it with ${ATTEST}`));
});

test('an attested fast-lane task names no attest command', () => {
  const { project } = fastLaneTask(['docs/change.md']);
  const { digest } = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest], { as: 'claude:coord' });
  const lane = fastLane(project);
  assert.deepEqual([lane.eligible, lane.next], [true, undefined]);
  assert.doesNotMatch(task(project, ['status', 'DH-1']), /fast-lane-diff/);
});

test('a fast-lane task claimed and not yet reviewed names no attest command', () => {
  const { project } = fastLaneTask(['docs/change.md'], false);
  const d = task(project, ['show', 'DH-1', '--json']).derived;
  assert.notEqual(d.stage, 'VERIFY');
  assert.equal(d.fastLane.next, undefined);
  assert.doesNotMatch(task(project, ['status', 'DH-1']), /fast-lane-diff/);
});

test('a reviewed fast-lane task over the source cap names no attest command', () => {
  const { project } = fastLaneTask(['src/a.txt', 'src/b.txt', 'src/c.txt', 'src/d.txt']);
  const lane = fastLane(project);
  assert.match(lane.reason, /source cap/);
  assert.equal(lane.next, undefined);
  assert.doesNotMatch(task(project, ['status', 'DH-1']), /fast-lane-diff/);
});

// DH-1812: the brief's next list (and so hb task next and the pump) names the attestation a reviewed fast-lane task waits for.
const briefAction = (project) => task(project, ['brief', '--json']).next.find((n) => n.id === 'DH-1')?.action;

test('the brief names the diff attestation a reviewed fast-lane task at VERIFY waits for', () => {
  const { project } = fastLaneTask(['docs/change.md']);
  assert.equal(briefAction(project), `attest: inspect the diff and attest it with ${ATTEST}`);
  const as = 'claude:coord', head = task(project, ['status', 'DH-1', '--json']).reviewedHead;
  task(project, ['land-yes', `DH-1@${head}`], { as });
  task(project, ['land-yes', 'DH-1', '--take-back', '--reason', 'a doubt'], { as });
  assert.match(briefAction(project), /a doubt.*hb task land-yes DH-1@/);
});

test('the brief shows the usual verify line once the diff is attested', () => {
  const { project } = fastLaneTask(['docs/change.md']);
  const { digest } = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest], { as: 'claude:coord' });
  assert.equal(briefAction(project), 'verify: integrate into main and record verify');
});
