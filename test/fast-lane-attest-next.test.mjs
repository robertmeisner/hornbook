import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, task, tmp, writeJsonFile, commitOnTaskBranch } from './backlog-helpers.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { statePath } from '../components/backlog/lib/names.mjs';
import { pumpLanding } from '../components/backlog/lib/pump-landing.mjs';
import { hourAgo, playLaterProgram } from './later-program.mjs';

// DH-2360: the attest's closing line names the step that really comes next: the landing pump, hb deliver, or both.
const DELIVER = 'Diff attested for DH-1; continue with hb deliver DH-1 --as <coordinator>.\n';

// A fast-lane task DH-1, claimed, changed, run and reviewed, so it is at VERIFY and waits for its diff attestation.
function reviewedFastLaneTask() {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const head = commitOnTaskBranch(project, 'DH-1', 'docs/change.md');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  return project;
}

// Writes the pump status file where hb pump writes it (the monitor folder, ignored by git); text is written as given.
function pumpStatus(project, status) {
  const dir = statePath(project, 'monitor');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
  fs.writeFileSync(path.join(dir, 'pump-status.json'), typeof status === 'string' ? status : JSON.stringify(status));
}

// Attests the reviewed diff with its digest twice, as text and with --json (an attestation may be recorded again);
// returns both outputs.
function attest(project) {
  const { digest } = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  const args = ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest];
  return [task(project, args, { as: 'claude:coord' }), task(project, [...args, '--json'], { as: 'claude:coord' })];
}

const live = { schema: 1, pid: process.pid, land: true, endedReason: null };

test('with a landing pump running the attest says the pump lands the task, names no hb deliver step, and --json has next "pump"', () => {
  const project = reviewedFastLaneTask();
  pumpStatus(project, live);
  const [text, json] = attest(project);
  assert.match(text, /^Diff attested for DH-1; the pump lands it in its next lane/);
  assert.doesNotMatch(text, /continue with hb deliver/);
  assert.match(text, /hb brief shows the landing/);
  assert.equal(json.next, 'pump');
});

for (const [name, status] of [
  ['no status file', null],
  ['a status with land false', { ...live, land: false }],
  ['a status whose process has ended', { ...live, pid: DEAD_PID }],
]) {
  test(`with ${name} the attest says continue with hb deliver, and --json has next "deliver"`, () => {
    const project = reviewedFastLaneTask();
    if (status) pumpStatus(project, status);
    const [text, json] = attest(project);
    assert.equal(text, DELIVER);
    assert.equal(json.next, 'deliver');
  });
}

test('with a status file that is not JSON the attest names both steps, each with its condition, and --json has next "unknown"', () => {
  const project = reviewedFastLaneTask();
  pumpStatus(project, '{"land": tr');
  const [text, json] = attest(project);
  assert.match(text, /if a landing pump runs, the pump lands it in its next lane/);
  assert.match(text, /if none runs, continue with hb deliver DH-1 --as <coordinator>/);
  assert.equal(json.next, 'unknown');
});

test('the pump status reading answers pump, deliver or unknown for each kind of status', () => {
  const { project } = fixtures.tasks(1);
  assert.equal(pumpLanding(project), 'deliver');
  for (const [status, want] of [
    [live, 'pump'],
    [{ ...live, endedReason: 'limit' }, 'deliver'],
    [{ ...live, land: 'yes' }, 'deliver'],
    [{ ...live, pid: undefined }, 'unknown'],
    [{ ...live, pid: 0 }, 'unknown'],
    [[], 'unknown'],
    ['null', 'unknown'],
  ]) {
    pumpStatus(project, status);
    assert.equal(pumpLanding(project), want, JSON.stringify(status));
  }
});

// DH-3205
test('a status whose number a later program has on Windows names no running pump', (t) => {
  const { project } = fixtures.tasks(1);
  playLaterProgram(t);
  for (const [startedAt, want] of [[hourAgo(), 'deliver'], [new Date(), 'pump'], [undefined, 'pump']]) {
    pumpStatus(project, { ...live, startedAt });
    assert.equal(pumpLanding(project), want, String(startedAt));
  }
});

test('a project whose primary checkout cannot be identified answers unknown, not an error', () => {
  assert.equal(pumpLanding(tmp()), 'unknown');
});
