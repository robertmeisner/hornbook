import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { archonJson } from '../src/archon.mjs';
import { waitRun } from '../src/run-wait.mjs';
import { checkRun, journalLines, writeDeliveryLine } from '../src/verdict-recording.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { cleanRemove, retireRun } from '../src/clean.mjs';
import { deliver } from '../src/deliver.mjs';
import { git } from './backlog-helpers.mjs';
import { deliverProject } from './deliver-fixture.mjs';

const ID = '01234567-0000-4000-8000-000000000001';
const ADOPTER = '01234567-0000-4000-8000-000000000002';
const ACTOR = 'codex:w1';
const BRANCH = 'hb/hornbook-task-1151';
const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const STOP_AT = '2026-11-28T18:10:00Z';
const CAUSE = `Workflow 'hornbook-task' stopped: the outcome of node 'implement' is unknown. Inspect it, then resume it (archon workflow resume ${ID}) or abandon it (archon workflow abandon ${ID}).`;
const originalEnv = Object.fromEntries(['HB_HOME', 'ARCHON_HOME', 'NODE_OPTIONS', 'HB_READONLY'].map((k) => [k, process.env[k]]));
// Build the delivery fixture once per file and let each case copy it: the build makes repositories and records, and that
// time belongs to the fixture rather than to whichever case runs first (docs/testing.md, "The helpers").
deliverProject();
// These cases check the operator stop, not check admission, so the checks they run take the documented test settings:
// no heavy-check slot and no post-check grace (docs/testing.md, "Time limits on a busy machine").
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' });
afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function fixture({ bind = true, checkout = true, workflow = 'hornbook-task' } = {}) {
  const { root, project, home, lockFingerprint, builder } = deliverProject();
  const wt = checkout ? path.join(root, 'stopped') : project;
  const baseline = git(project, 'rev-parse', 'HEAD');
  if (checkout) {
    git(project, 'worktree', 'add', '-qb', BRANCH, wt, baseline);
    git(project, 'push', '-q', 'origin', BRANCH);
  }
  const branch = checkout ? BRANCH : 'main';
  const archonHome = path.join(root, 'archon');
  const transcript = path.join(archonHome, 'logs', ID + '.jsonl');
  const artifacts = path.join(archonHome, 'artifacts/runs', ID);
  fs.mkdirSync(artifacts, { recursive: true });
  const message = 'Backlog task DH-1 (version v1): Test';
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({
    run: ID, workflow, baseline, branch, task: message, lockFingerprint, builder, release: 'test',
  }));
  if (bind) writeDeliveryLine(project, { run: ID, workflow, release: 'test', deliveryLaunch: { task: 'DH-1', branch, baseline } });
  const row = {
    id: ID, workflow_name: workflow, status: 'failed', codebase_id: 'test-project', transcript_path: transcript,
    checkout_baseline: { commit: baseline }, working_path: wt, user_message: message, completed_at: STOP_AT,
    metadata: { stop_reason: { reason: 'outcome_unknown' }, error: CAUSE },
    terminal_record: { run_id: ID, status: 'failed', first_failed_node: 'implement', error: CAUSE,
      nodes: [{ node_id: 'implement', state: 'failed', failure_kind: 'outcome_unknown' }] },
    nodes: [{ nodeId: 'implement', state: 'failed' }],
    events: [{ id: 1, workflow_run_id: ID, event_type: 'workflow_failed', created_at: STOP_AT,
      data: { exit_reason: 'outcome_unknown', error: CAUSE } }],
  };
  const source = path.join(root, 'archon-status.json');
  const shim = path.join(root, 'archon-shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
    const [script, sub] = process.argv.slice(1);
    const command = require('path').basename(script ?? '');
    const state = JSON.parse(require('fs').readFileSync(${JSON.stringify(source)}, 'utf8'));
    if (command === 'workflow' && sub === 'runs') console.log(JSON.stringify({ runs: state.rows, total: state.rows.length }));
    else if (command === 'workflow' && sub === 'get' && process.argv[3] === state.detail?.id
        && (!process.argv.includes('--events') || state.detail.events)) console.log(JSON.stringify(state.detail));
    else if ((command === 'workflow' && sub === 'abandon' && process.argv[3] === state.detail?.id) || command === 'complete') {
      require('child_process').execFileSync('git', ['worktree', 'remove', ${JSON.stringify(wt)}], { windowsHide: true });
      console.log(JSON.stringify({ ok: true, status: 'cancelled', releasedWorktrees: [{ path: ${JSON.stringify(wt)} }] }));
    }
    else { console.error('fixture refuses this Archon operation'); process.exit(1); }
    process.exit(0);
  }`);
  Object.assign(process.env, { HB_HOME: home, ARCHON_HOME: archonHome, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  delete process.env.HB_READONLY;
  const publish = (detail = row, rows = detail ? [detail] : []) => fs.writeFileSync(source, JSON.stringify({ rows, detail }));
  publish();
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args, '--project', project], { encoding: 'utf8', windowsHide: true });
  const record = () => JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json'), 'utf8'));
  return { project, wt, row, publish, cli, record, baseline, branch };
}

function delivery(f, stage, options = {}) {
  let calls = 0;
  const status = { stage, claim: { actor: { id: ACTOR } }, admission: 'auto', parallelMax: 2, fastLane: { selected: true },
    open: {}, gates: [{ into: 'VERIFY', reasons: ['no review covering the batch'] }] };
  const run = () => deliver(f.project, 'DH-1', ACTOR, {
    task: (_p, [command]) => command === 'history' ? { ledger: 'test', history: [] }
      : { ...status, version: 'v1', ledger: 'test', roles: { coordinator: { holder: ACTOR, actors: [ACTOR] } } },
    readJournals: () => [], bindingMs: 0, countLeftovers: () => null, continuation: () => null, sayAdmission: () => {},
    resume: (p, id, actor) => waitRun(p, id, actor),
    launch: async () => { calls++; return { run: ID, verdict: 'blocked' }; },
    continueRun: async () => { calls++; throw new Error('unexpected continuation'); },
    ...options,
  });
  return { run, calls: () => calls };
}

const assertHold = (result) => {
  assert.equal(result.outcome, 'blocked');
  assert.match(result.nextAction, new RegExp(`inspect.*${ID}`, 'i'));
  assert.doesNotMatch(result.nextAction, /fast-lane|hb run hornbook-task/);
};

test('records the operator stop once across wait, check, refused resume and a new stop after direct resume', async () => {
  const f = fixture({ checkout: false, workflow: 'hornbook-selftest', bind: false });
  const waited = f.cli('run', '--wait', ID, '--as', ACTOR, '--json');
  assert.equal(waited.status, 1, waited.stderr);
  assert.ok(waited.stdout, waited.stderr);
  const out = JSON.parse(waited.stdout);
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.operatorStop.reason, 'outcome_unknown');
  assert.deepEqual(out.operatorStop.steps, ['implement']);
  assert.match(out.operatorStop.cause, /outcome of node 'implement'/);
  assert.match(out.actionable.next_action, new RegExp(ID));
  const checked = f.cli('run', '--check', ID, '--as', ACTOR);
  assert.equal(checked.status, 1, checked.stderr);
  assert.match(checked.stderr, new RegExp(`inspect.*${ID}`, 'i'));
  assert.equal(f.cli('run', '--resume', ID, '--as', ACTOR).status, 1);
  // A refused host recovery can leave an attempt row without an Archon resume.
  writeDeliveryLine(f.project, { run: ID, recovery: 'resume', state: 'failed', attempt: 1 });
  await checkRun(f.project, ID, ACTOR);
  const stops = () => journalLines(f.project).filter((r) => r.operatorStop);
  assert.equal(stops().length, 1);
  const resumed = { id: 2, workflow_run_id: ID, event_type: 'workflow_resumed', created_at: '2026-11-28T18:11:00Z', data: { error: CAUSE } };
  const stoppedAgain = { ...f.row, completed_at: '2026-11-28T18:12:00Z',
    events: [...f.row.events, resumed, { ...f.row.events[0], id: 3, created_at: '2026-11-28T18:12:00Z' }] };
  f.publish(stoppedAgain);
  assert.equal((await checkRun(f.project, ID, ACTOR)).operatorStop.reason, 'outcome_unknown');
  assert.equal(stops().length, 2);
  assert.match(f.record().operatorStop.cause, /outcome of node/);
  const running = { ...f.row, status: 'running', completed_at: null, terminal_record: null, metadata: {} };
  f.publish({ ...running, events: [...f.row.events, resumed] });
  assert.equal((await checkRun(f.project, ID, ACTOR)).operatorStop?.reason, 'outcome_unknown');
  f.publish({ ...running, events: [...stoppedAgain.events, { ...resumed, id: 4, created_at: '2026-11-28T18:12:00Z' }] });
  assert.equal((await checkRun(f.project, ID, ACTOR)).verdict, 'running');
});

test('checks the exact bound source when REVIEW inventory omits its stop reason', async () => {
  const f = fixture();
  f.publish(f.row, [{ ...f.row, metadata: {} }]);
  const review = delivery(f, 'REVIEW', {
    resume: () => assert.fail('the exact stop must be detected before ordinary source recovery'),
  });
  assertHold(await review.run());
  assert.equal(review.calls(), 0);
});

test('holds delivery on the source stop at unchanged REVIEW and IMPLEMENTING', async () => {
  const f = fixture();
  const review = delivery(f, 'REVIEW');
  f.publish(f.row, []);
  assertHold(await review.run());
  assertHold(await delivery(f, 'REVIEW', {
    task: () => ({ stage: 'REVIEW', claim: { actor: { id: ACTOR } }, open: { code: [{}] },
      version: 'v1', ledger: 'test', roles: { coordinator: { holder: ACTOR, actors: [ACTOR] } } }),
    launch: () => assert.fail('a source hold must precede adjudication'),
  }).run());
  f.publish(null);
  assertHold(await review.run());
  const missing = f.cli('run', '--check', ID, '--as', ACTOR, '--json');
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).operatorStop?.reason, 'outcome_unknown');
  assert.equal(review.calls(), 0);
  const fresh = fixture({ bind: false });
  fresh.publish(null);
  let launches = 0;
  const implementing = delivery(fresh, 'IMPLEMENTING', {
    launch: async () => {
      launches++;
      fresh.publish();
      return checkRun(fresh.project, ID, ACTOR);
    },
  });
  assertHold(await implementing.run());
  assertHold(await implementing.run());
  assert.equal(launches, 1);
});

test('keeps the stopped checkout and branch through retirement and bulk clean', async () => {
  const f = fixture();
  await checkRun(f.project, ID, ACTOR);
  assert.match(retireRun(f.project, ID, f.wt).join('\n'), /operator stop/i);
  for (const rows of [[f.row], [{ ...f.row, status: 'cancelled', metadata: {} }], [],
    [{ ...f.row, workflow_name: 'hornbook-selftest', working_path: path.join(f.wt, 'conflict') }]]) {
    f.publish(f.row, rows);
    const result = f.cli('clean', '--yes');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /operator stop/i);
    assert.ok(fs.existsSync(f.wt));
    assert.equal(git(f.project, 'rev-parse', BRANCH), f.baseline);
  }
  f.publish({ ...f.row, status: 'running', metadata: {}, completed_at: null,
    events: [...f.row.events, { workflow_run_id: ID, event_type: 'workflow_resumed', created_at: '2026-11-28T18:11:00Z' }] });
  assert.equal((await checkRun(f.project, ID, ACTOR)).verdict, 'running');
  const laterStop = { ...f.row, completed_at: '2026-11-28T18:12:00Z' };
  f.publish({ ...f.row, metadata: {} });
  const raced = cleanRemove(f.project, { beforeRemove: () => f.publish(laterStop) });
  assert.ok(raced.failed.some((item) => item.path === f.wt && /operator stop/i.test(item.reason)));
  assert.match(retireRun(f.project, ID, f.wt).join('\n'), /operator stop/i);
  assert.ok(fs.existsSync(f.wt));
  assert.equal(git(f.project, 'rev-parse', BRANCH), f.baseline);
});

test('shows the stopped run in the brief even when the inventory omits it', async () => {
  const f = fixture();
  await checkRun(f.project, ID, ACTOR);
  f.publish(null);
  const result = brief(f.project, { fetch: false, as: ACTOR, archon: { runs: () => [] } });
  assert.match(briefText(result), new RegExp(`DH-1.*inspect.*${ID}`, 'i'));
});

test('clears the hold after confirmed resolution and keeps it through cancellation with a retained checkout or adoption', async () => {
  const f = fixture();
  const build = delivery(f, 'REVIEW');
  f.publish({ ...f.row, events: undefined });
  assertHold(await build.run());
  assert.equal(f.record().operatorStop.eventId, undefined);
  const cancelled = { ...f.row, status: 'cancelled', terminal_record: null, metadata: {} };
  f.publish(cancelled);
  assertHold(await build.run());
  const abandoned = { ...cancelled, metadata: f.row.metadata,
    events: [{ ...f.row.events[0], created_at: '2026-11-28 18:10:01' },
      { workflow_run_id: ID, event_type: 'workflow_cancelled', data: { cancel_reason: 'operator' } }] };
  f.publish(abandoned);
  const retained = await build.run();
  assertHold(retained);
  assert.match(retained.nextAction, /release remains unconfirmed/);
  git(f.project, 'worktree', 'remove', f.wt);
  f.publish(cancelled);
  assertHold(await build.run());
  f.publish(abandoned);
  assert.doesNotMatch((await build.run()).nextAction ?? '', /inspect.*step/i);
  assert.match(f.record().operatorStop.cause, /outcome of node/);

  const resumed = fixture();
  resumed.publish({ ...resumed.row, events: undefined });
  await checkRun(resumed.project, ID, ACTOR);
  assert.equal(resumed.record().operatorStop.eventId, undefined);
  const running = { ...resumed.row, status: 'running', completed_at: null, terminal_record: null, metadata: {} };
  // SQLite can cross a second between the failed-row update and the event insert.
  const failure = { ...resumed.row.events[0], created_at: '2026-11-28 18:10:01' };
  const resume = { id: 2, workflow_run_id: ID, event_type: 'workflow_resumed', created_at: failure.created_at, data: { error: CAUSE } };
  resumed.publish({ ...running, events: [{ ...failure, created_at: '2026-11-28 18:09:00' }, { ...resume, created_at: '2026-11-28 18:09:01' }] });
  assert.equal((await checkRun(resumed.project, ID, ACTOR)).operatorStop?.reason, 'outcome_unknown');
  // A resume after the hold's time before any later failure means this history lacks the hold's own failure.
  resumed.publish({ ...running, events: [{ ...failure, created_at: '2026-11-28 18:09:00' }, { ...resume, created_at: '2026-11-28 18:10:02' },
    { ...failure, id: 3, created_at: '2026-11-28 18:10:03' }, { ...resume, id: 4, created_at: '2026-11-28 18:10:04' }] });
  assert.equal((await checkRun(resumed.project, ID, ACTOR)).operatorStop?.reason, 'outcome_unknown');
  resumed.publish({ ...running, events: [failure, resume] });
  assert.equal((await checkRun(resumed.project, ID, ACTOR)).verdict, 'running');
  assert.match(resumed.record().operatorStop.cause, /outcome of node/);

  const adopted = fixture();
  await checkRun(adopted.project, ID, ACTOR);
  writeDeliveryLine(adopted.project, { run: ID, recovery: 'adopt', state: 'started', continuedBy: ADOPTER });
  const held = await delivery(adopted, 'REVIEW').run();
  assertHold(held);
  assert.match(held.nextAction, new RegExp(ADOPTER));
  assert.doesNotMatch(JSON.stringify(held), /workflow abandon/);
  assert.match(adopted.record().operatorStop.cause, /workflow abandon/);
});

test('clears a hold whose first event lookup timed out once the operator resumes or abandons the run', async () => {
  for (const resolution of ['resumed', 'abandoned']) {
    const f = fixture();
    let lookups = 0;
    const runs = (project, args, timeout) => {
      if (args.includes('--events') && !lookups++) throw new Error('archon: spawnSync archon ETIMEDOUT');
      return archonJson(project, args, timeout);
    };
    const build = delivery(f, 'REVIEW', { runs });
    assertHold(await build.run());
    assert.equal(lookups, 1);
    assert.equal(f.record().operatorStop.eventId, undefined);
    // The operator follows the printed guidance before any later check reads the history.
    const [failure] = f.row.events;
    if (resolution === 'resumed') {
      f.publish({ ...f.row, status: 'running', completed_at: null, terminal_record: null, metadata: {},
        events: [failure, { id: 2, workflow_run_id: ID, event_type: 'workflow_resumed', created_at: STOP_AT }] });
      assert.equal((await checkRun(f.project, ID, ACTOR)).verdict, 'running');
    } else {
      git(f.project, 'worktree', 'remove', f.wt);
      f.publish({ ...f.row, status: 'cancelled', terminal_record: null, events: [failure,
        { id: 2, workflow_run_id: ID, event_type: 'workflow_cancelled', created_at: STOP_AT, data: { cancel_reason: 'operator' } }] });
      assert.doesNotMatch((await build.run()).nextAction ?? '', /inspect.*step/i);
    }
    assert.deepEqual(journalLines(f.project).filter((r) => r.operatorStopResolution).map((r) => r.operatorStopResolution), [resolution]);
    assert.equal(f.record().operatorStopResolution, resolution);
    assert.match(f.record().operatorStop.cause, /outcome of node/);
  }
});

test('clears the hold when the run stopped again after a resume, by resume or by abandonment', async () => {
  const later = (id, type, at, data) => ({ id, workflow_run_id: ID, event_type: type, created_at: at, data });
  for (const [saved, resolution] of [[true, 'resumed'], [true, 'abandoned'], [false, 'resumed']]) {
    const f = fixture();
    if (!saved) f.publish({ ...f.row, events: undefined });
    await checkRun(f.project, ID, ACTOR);
    assert.equal(f.record().operatorStop.eventId, saved ? 1 : undefined);
    // The run was resumed, stopped again and resolved before hb read it, so the hold's failure is no longer the last.
    const [failure] = f.row.events;
    const cycle = [{ ...failure, created_at: saved ? STOP_AT : '2026-11-28 18:10:01' }, later(2, 'workflow_resumed', '2026-11-28 18:11:00'),
      later(3, 'workflow_failed', '2026-11-28 18:12:00', failure.data)];
    if (resolution === 'resumed') {
      f.publish({ ...f.row, status: 'running', completed_at: null, terminal_record: null, metadata: {},
        events: [...cycle, later(4, 'workflow_resumed', '2026-11-28 18:13:00')] });
      assert.equal((await checkRun(f.project, ID, ACTOR)).verdict, 'running');
    } else {
      git(f.project, 'worktree', 'remove', f.wt);
      f.publish({ ...f.row, status: 'cancelled', terminal_record: null,
        events: [...cycle, later(4, 'workflow_cancelled', '2026-11-28 18:13:00', { cancel_reason: 'operator' })] });
      assert.doesNotMatch((await delivery(f, 'REVIEW').run()).nextAction ?? '', /inspect.*step/i);
    }
    assert.deepEqual(journalLines(f.project).filter((r) => r.operatorStopResolution).map((r) => r.operatorStopResolution), [resolution]);
    assert.match(f.record().operatorStop.cause, /outcome of node/);
  }
});
