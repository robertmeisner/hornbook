// DH-383: a retained claim is ownership, not a run in progress. Whether a task has a run in progress is read from
// hb's own run records, never from a run's message or the environment; a claim with no run keeps its build place
// until six quiet hours have passed since the claimant's last receipt, the last heartbeat of the task's latest launch
// and the end of its last recorded run, and keeps its branch and paths throughout.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { fixtures, run, task } from './backlog-helpers.mjs';
import { IDLE_CLAIM_MS, runningTasks } from '../components/backlog/lib/groom.mjs';
import { statusOf } from '../src/report.mjs';

const TOKEN = 'a'.repeat(24);
const HOST = os.hostname();
// A project folder with run records: rows for .harness/runs.jsonl, and a supervisor log whose last heartbeat has the given age.
function records(rows, { heartbeatAgeMs = 0, dir = fs.mkdtempSync(path.join(TEST_TMP, 'dh383-')) } = {}) {
  fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
  const log = path.join(dir, '.harness', 'last-run-1-2-abcd.log');
  fs.writeFileSync(log, `supervisor-pid 1\nheartbeat ${TOKEN} 2026-01-01T00:00:00.000Z\nheartbeat ${TOKEN} ${new Date(Date.now() - heartbeatAgeMs).toISOString()}\n`);
  fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), rows.map((r) => JSON.stringify(typeof r === 'function' ? r(log) : r)).join('\n') + '\n');
  return dir;
}
const launch = (runId, extra = {}) => (log) => ({ launch: 'l', run: runId, workflow: 'hornbook-task', host: HOST, token: TOKEN, log, ...extra });

test('the tasks with a run in progress come from the run records: the launch task and the lines that end a run, whatever its age', () => {
  assert.equal(runningTasks(fs.mkdtempSync(path.join(TEST_TMP, 'dh383-none-'))), null, 'no records: not known');
  const running = (rows, opts) => runningTasks(records(rows, opts)).running;
  // A supervised run, named by its delivery launch or by the task the launch was given.
  assert.deepEqual(running([launch('r1', { deliveryLaunch: { task: 'DH-7' } })]), ['DH-7']);
  assert.deepEqual(running([launch('r1', { task: 'DH-8' })]), ['DH-8']);
  // Its supervisor went quiet a day ago and nothing recorded its end: it still counts.
  assert.deepEqual(running([launch('r1', { task: 'DH-8' })], { heartbeatAgeMs: 24 * 3600000 }), ['DH-8']);
  // A verdict was recorded, or a spend stop: no run.
  assert.deepEqual(running([launch('r1', { task: 'DH-8' }), { run: 'r1', workflow: 'hornbook-task', verdict: 'blocked' }]), []);
  assert.deepEqual(running([launch('r1', { task: 'DH-8' }), { run: 'r1', workflow: 'hornbook-task', stopped: 'run limit' }]), []);
  // A continuation carries no task of its own and another message: the same run id keeps the launch's task.
  const resumed = [launch('r1', { deliveryLaunch: { task: 'DH-9' } }), { run: 'r1', workflow: 'hornbook-task', verdict: 'blocked' },
    { run: 'r1', workflow: 'hornbook-task', recovery: 'resume', attempt: 1, state: 'starting' }, launch('r1', { recovery: 'resume', attempt: 1 })];
  assert.deepEqual(running(resumed), ['DH-9']);
  assert.deepEqual(running([...resumed, { run: 'r1', workflow: 'hornbook-task', recovery: 'resume', attempt: 1, state: 'failed' }]), []);
  // A paused run waits to be resumed; a foreground run has no heartbeat; a run on another machine cannot be judged: all count.
  assert.deepEqual(running([launch('r1', { task: 'DH-1' }), { run: 'r1', workflow: 'hornbook-task', verdict: 'paused' }]), ['DH-1']);
  assert.deepEqual(running([{ run: 'r2', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-2' } }]), ['DH-2']);
  assert.deepEqual(running([launch('r3', { task: 'DH-3', host: 'another-machine' })]), ['DH-3']);
  // A managed launch counts from the line written before Archon starts, foreground or not, until a line names its run and
  // its verdict ends it. Another run given a task counts from the line that names it.
  const intent = { workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-4', branch: 'hb/hornbook-task-4' } };
  assert.deepEqual(running([intent]), ['DH-4']);
  assert.deepEqual(running([intent, { run: 'r4', ...intent }]), ['DH-4']);
  assert.deepEqual(running([intent, { run: 'r4', ...intent }, { run: 'r4', workflow: 'hornbook-task', verdict: 'passed' }]), []);
  assert.deepEqual(running([{ run: 'r5', workflow: 'hornbook-task', task: 'DH-5' }]), ['DH-5']);
  // A live run whose task was not recorded: not known, so the caller counts every claim.
  assert.equal(runningTasks(records([launch('r4')])), null);
  // A no-task run is set aside only when its supervisor's last heartbeat is over six hours old: 5 hours, or a log that
  // cannot be read, still leave the answer not known; 7 hours leave a known list, with or without a live run for a task.
  assert.equal(runningTasks(records([launch('r4')], { heartbeatAgeMs: 5 * 3600000 })), null);
  assert.equal(runningTasks(records([launch('r4', { log: path.join(TEST_TMP, 'dh383-no-such.log') })], { heartbeatAgeMs: 7 * 3600000 })), null);
  assert.deepEqual(running([launch('r4')], { heartbeatAgeMs: 7 * 3600000 }), []);
  assert.deepEqual(running([launch('r4'), launch('r1', { task: 'DH-8' })], { heartbeatAgeMs: 7 * 3600000 }), ['DH-8']);
});

test('the last time the records show for a task: the end of its last run, or a later heartbeat of its latest launch', () => {
  const ended = Date.now() - 3600000;
  const rows = [launch('r1', { task: 'DH-8' }), { run: 'r1', workflow: 'hornbook-task', verdict: 'blocked', at: new Date(ended).toISOString() }];
  assert.equal(runningTasks(records(rows, { heartbeatAgeMs: 2 * 3600000 })).lastSeen('DH-8'), ended);
  const before = Date.now();
  assert.ok(runningTasks(records(rows)).lastSeen('DH-8') >= before - 1000, 'a heartbeat after the recorded end counts');
  assert.equal(runningTasks(records(rows)).lastSeen('DH-6'), null);
});

test('a claim with no run holds its place and is named until six hours of silence; then the place is free and the claim stays', () => {
  const { project } = fixtures.claimed();
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  const propose = (now, env = {}) => {
    const res = run(project, ['next', '--parallel', '3', '--json', '--now', now], { env });
    assert.equal(res.status, 0, res.stderr);
    return { ...JSON.parse(res.stdout), stderr: res.stderr };
  };
  // No run records: not known, every unexpired claim counts and nothing is said. The environment is not read.
  const unknown = propose(at(7 * 3600000), { HB_RUNNING_TASKS: '' });
  assert.deepEqual(unknown.inFlight, ['DH-1']);
  assert.equal(unknown.noRun, undefined);
  // A run in progress for the task, with nothing recorded for 20 hours (within the 24-hour lease): it holds the place and
  // there is nothing to say.
  records([launch('r1', { deliveryLaunch: { task: 'DH-1' } })], { dir: project });
  const running = propose(at(20 * 3600000));
  assert.deepEqual([running.inFlight, running.noRun], [['DH-1'], undefined]);
  // A run that ended six and a half hours after the claim: the quiet time counts from its end, so the place holds.
  records([launch('r1', { deliveryLaunch: { task: 'DH-1' } }), { run: 'r1', workflow: 'hornbook-task', verdict: 'blocked', at: at(6.5 * 3600000) }], { dir: project });
  const late = propose(at(7 * 3600000));
  assert.deepEqual(late.inFlight, ['DH-1']);
  assert.deepEqual([late.noRun[0].holds, late.noRun[0].quietMinutes], [true, 30]);
  // The run ended. One hour of silence: the claim still holds its place, and one line names it.
  records([launch('r1', { deliveryLaunch: { task: 'DH-1' } }), { run: 'r1', workflow: 'hornbook-task', verdict: 'blocked' }], { dir: project });
  const quiet = propose(at(3600000));
  assert.deepEqual(quiet.inFlight, ['DH-1']);
  assert.equal(quiet.free, unknown.free);
  assert.equal(quiet.noRun.length, 1);
  assert.equal(quiet.noRun[0].holds, true);
  const actor = quiet.noRun[0].actor;
  assert.match(quiet.stderr, new RegExp(`^note: DH-1 claimed by ${actor}, no run, quiet for 6\\d min: heartbeat, resume or release it$`, 'm'));
  // Past six hours: the place is free, the line says so, and the claim, with its paths, is untouched.
  assert.equal(IDLE_CLAIM_MS, 6 * 3600000);
  const idle = propose(at(7 * 3600000));
  assert.deepEqual(idle.inFlight, []);
  assert.equal(idle.free, unknown.free + 1);
  assert.equal(idle.noRun[0].holds, false);
  assert.match(idle.stderr, /^note: DH-1 claimed by \S+, no run, quiet for 4\d\d min \(over 6 hours, so it holds no build place; its claim and paths stay\): heartbeat, resume or release it$/m);
  assert.ok(task(project, ['status', 'DH-1', '--json']).claim, 'the claim itself is untouched');
  // An abandoned launch that never recorded a task (its supervisor's last heartbeat is 8 hours old) does not blind the
  // reader: the same quiet claim is known to have no run, so its place is free. The age is set through the records,
  // because runningTasks reads the real clock, not --now.
  records([launch('r9')], { dir: project, heartbeatAgeMs: 8 * 3600000 });
  const ghost = propose(at(7 * 3600000));
  assert.deepEqual(ghost.inFlight, []);
  assert.equal(ghost.noRun[0].holds, false);
});

test('the status line counts runs, not claims', () => {
  const claim = { id: 'DH-5', outcome: 'claim claude:w5', result: '2h since 10:00' };
  assert.equal(statusOf({ running: [claim], next: [{ id: 'DH-6', outcome: 'Task', result: 'ordinal 6' }] }), '0 running · 0 need you · 1 ready');
  assert.equal(statusOf({ running: [{ id: 'DH-5', outcome: 'task', result: 'implement, 2h' }, claim] }), '1 running · 0 need you · 0 ready');
});
