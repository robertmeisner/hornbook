// DH-1718 (issue #183): a hornbook-task run stopped from outside before its implement step wrote anything leaves
// nothing to continue, so delivery starts a new build in its place; every other missing stop evidence still refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { nextStep } from '../components/backlog/lib/next-step.mjs';
import { deliver } from '../src/deliver.mjs';
import { TEST_TMP } from './temp-root.mjs';

const version = 'a'.repeat(64), run = 'interrupted-run';
const claim = { actor: { id: 'codex:worker' }, receipt: 'claim-2.json', baseline: 'b'.repeat(40) };

// After fixture() in test/continuation.test.mjs: the run record and journal of a run interrupted 55 s after its start,
// launched under an earlier claim, with the artifacts the issue lists and no implement-diagnostic.json or implement-stop.json.
function fixture() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'interrupted-')), artifacts = path.join(project, 'artifacts');
  fs.mkdirSync(path.join(project, '.git'));
  fs.mkdirSync(path.join(project, '.harness'));
  fs.mkdirSync(artifacts);
  const write = (file, value) => fs.writeFileSync(path.join(project, file), JSON.stringify(value));
  const proof = { task: 'DH-1', version, actor: claim.actor.id, claimReceipt: 'claim-1.json', claimBaseline: claim.baseline, baseline: claim.baseline, release: 'test', branch: 'task-run' };
  const provenance = { ...proof, run, workflow: 'hornbook-task', task: `Backlog task DH-1 (version ${version.slice(0, 12)}): task`, criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) } };
  const record = { run, workflow: 'hornbook-task', status: 'failed', verdict: 'interrupted', cause: 'SIGTERM', provenance };
  const rows = [{ run, workflow: 'hornbook-task', artifacts, deliveryLaunch: proof }, { run, workflow: 'hornbook-task', artifacts },
    { run, workflow: 'hornbook-task', verdict: 'interrupted', release: 'test', cause: 'SIGTERM', by: 'codex:worker', artifacts }];
  const journal = () => fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  journal();
  write('.harness/active.json', { release: 'test' });
  write('artifacts/run-record.json', record);
  write('artifacts/provenance.json', provenance);
  for (const file of ['implement-status.json', 'message.md', 'progress.md', 'run-input.json', 'task-context.json']) write(`artifacts/${file}`, {});
  const select = () => stoppedContinuation(project, { id: 'DH-1', version, claim, decisions: [] });
  return { project, artifacts, proof, record, rows, journal, write, select };
}

test('interrupted source with no implement output', () => {
  assert.equal(fixture().select(), null);
  // The journal line alone also marks the run interrupted: recordInterrupted keeps an earlier record verdict.
  const f = fixture();
  f.record.verdict = 'failed';
  f.write('artifacts/run-record.json', f.record);
  assert.equal(f.select(), null);
});

test('other missing evidence still refuses', () => {
  const refuses = (f, why) => {
    const continuation = f.select();
    assert.equal(continuation?.action, 'blocked', why);
    assert.equal(continuation.run, run, why);
    assert.doesNotMatch(continuation.nextAction, /hornbook-task|--resume/, why);
  };
  const notInterrupted = fixture();
  notInterrupted.record.verdict = 'blocked';
  notInterrupted.write('artifacts/run-record.json', notInterrupted.record);
  notInterrupted.rows.pop();
  notInterrupted.journal();
  refuses(notInterrupted, 'verdict not interrupted');
  assert.equal(notInterrupted.select().reason, 'the source stop evidence is unavailable');
  const stopped = fixture();
  stopped.write('artifacts/implement-stop.json', { remaining: ['coordinator: decide'], coordinatorItems: ['coordinator: decide'] });
  refuses(stopped, 'implement-stop.json present without implement-diagnostic.json');
});

// deliver() with injected dependencies, after fixture() in test/delivery-entry.test.mjs: a claimed IMPLEMENTING task
// claimed again after its only source run, the run of the cases above. Archon lists the given run details.
function delivery(f, details = []) {
  const calls = [], resumed = [];
  let stage = 'IMPLEMENTING';
  const deps = {
    admission: 'coordinator confirmed the project instruction and capacity', recordAdmission: () => {}, sayAdmission: () => {},
    now: () => '2026-01-01T00:00:00.000Z', refreshRefs: () => ({ ok: true }), active: () => ({ release: 'test' }),
    task: (_project, args) => {
      if (args[0] === 'show') return { ledger: 'l', version, meta: { coordinator: 'codex:worker', po: 'human:po', owner: 'human:owner' }, sections: { acceptance: 'criteria' } };
      if (args[0] === 'history') return { ledger: 'l', history: [] };
      return { ledger: 'l', version, stage, fastLane: null, claim, open: { task: [], code: [] }, children: [] };
    },
    runs: (_project, [, command, id]) => {
      if (command === 'runs') return { runs: details, total: details.length };
      const detail = details.find((d) => d.id === id);
      if (command !== 'get' || !detail) throw new Error(`no answer for ${command} ${id}`);
      return detail;
    },
    readJournals: () => [],
    readReceipt: () => { throw new Error('no receipt'); },
    resume: async (_project, id) => { resumed.push(id); throw new Error('the interrupted run is not resumed'); },
    recover: () => { throw new Error('no run matches the launch message'); },
    launch: async (_project, workflow) => {
      calls.push(workflow);
      stage = 'VERIFY';
      return { verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } };
    },
  };
  return { calls, resumed, deliver: () => deliver(f.project, 'DH-1', 'codex:worker', deps) };
}

test('deliver starts a new build', async () => {
  const d = delivery(fixture());
  const result = await d.deliver();
  assert.deepEqual(d.calls, ['hornbook-task'], JSON.stringify(result));
  assert.deepEqual(d.resumed, []);
  assert.equal(result.outcome, 'admission-required', result.reason);
});

// DH-2646 (issue #338): Archon ended a run at launch, so no step ran and no run record was written. An unbound one is
// known from Archon's list only.
const unstarted = '00000000-0000-4000-8000-000000002646';
function failedStart(f, { reason = 'launch_failed', bound = true } = {}) {
  const artifacts = path.join(f.project, 'artifacts/runs', unstarted);
  if (bound) f.rows.push({ run: unstarted, workflow: 'hornbook-task', artifacts, deliveryLaunch: { ...f.proof, claimReceipt: claim.receipt } });
  f.journal();
  return { artifacts, detail: { id: unstarted, workflow_name: 'hornbook-task', status: 'failed', user_message: f.record.provenance.task,
    transcript_path: path.join(f.project, 'logs', `${unstarted}.jsonl`), metadata: { stop_reason: { reason } } } };
}
const withoutRuns = () => { const f = fixture(); f.rows.length = 0; return f; };

test('deliver starts a new build after a start that failed before its first step', async () => {
  for (const bound of [true, false]) {
    const f = withoutRuns();
    const d = delivery(f, [failedStart(f, { bound }).detail]);
    const result = await d.deliver();
    assert.deepEqual(d.calls, ['hornbook-task'], JSON.stringify(result));
    assert.equal(result.outcome, 'admission-required', result.reason);
  }
});

test('deliver still stops for a run that worked and lost its record', async () => {
  const lost = withoutRuns(), resumed = withoutRuns();
  const start = failedStart(resumed);
  fs.mkdirSync(start.artifacts, { recursive: true });
  fs.writeFileSync(path.join(start.artifacts, 'provenance.json'), '{}');
  for (const [f, detail] of [[lost, failedStart(lost, { reason: 'step_failed' }).detail], [resumed, start.detail]]) {
    const d = delivery(f, [detail]);
    const result = await d.deliver();
    assert.deepEqual(d.calls, []);
    assert.match(result.reason, /the latest source has no usable run record/);
  }
});

test('deliver still stops for an older open question before a start that failed', async () => {
  const f = fixture(), question = 'coordinator: decide';
  f.record.verdict = 'blocked';
  f.write('artifacts/run-record.json', f.record);
  f.rows.pop();
  f.proof.claimReceipt = claim.receipt;
  f.write('artifacts/implement-diagnostic.json', { blocked: true });
  f.write('artifacts/implement-stop.json', { remaining: [question], coordinatorItems: [question] });
  f.write('.harness/active.json', { release: 'next' });
  const d = delivery(f, [failedStart(f).detail]);
  const result = await d.deliver();
  assert.deepEqual(d.calls, []);
  assert.match(result.reason, /unanswered coordinator items: coordinator: decide/);
  assert.deepEqual(result.runs, [run]);
});

// DH-2765: the next step reads the journal only, so it knows a failed start from the line hb run --check records.
const recordStart = (f) => {
  f.rows.push({ run: unstarted, workflow: 'hornbook-task', verdict: 'launch-failed', cause: 'no workspace', workspace: null, by: 'codex:worker' });
  f.journal();
};
const stepOf = (f) => nextStep({ id: 'DH-1', stage: 'IMPLEMENTING', actor: 'codex:worker', claimant: 'codex:worker', roles: new Set(['claimant', 'implementer']), continuation: f.select() });

test('a recorded start that failed before its first step does not block the next step', () => {
  const f = withoutRuns();
  failedStart(f);
  recordStart(f);
  const { mine, lines } = stepOf(f);
  assert.ok(lines.some((line) => line.includes('hb run hornbook-task --task DH-1')), lines.join('\n'));
  assert.equal(mine, true);
});

test('a run without a result on record names its check', () => {
  const f = withoutRuns();
  failedStart(f);
  const lines = stepOf(f).lines.join('\n');
  assert.ok(lines.includes(`hb run --check ${unstarted} --as codex:worker`), lines);
  assert.doesNotMatch(lines, /inspect /);
});

test('a recorded failed start hides neither a run that began nor an older open question', () => {
  const began = withoutRuns(), { artifacts } = failedStart(began);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), '{}');
  recordStart(began);
  assert.equal(began.select()?.run, unstarted);
  assert.match(began.select().reason, /the latest source has no usable run record/);
  const asked = fixture(), question = 'coordinator: decide';
  asked.write('artifacts/run-record.json', { ...asked.record, verdict: 'blocked' });
  asked.rows.pop();
  asked.proof.claimReceipt = claim.receipt;
  asked.write('artifacts/implement-diagnostic.json', { blocked: true });
  asked.write('artifacts/implement-stop.json', { remaining: [question], coordinatorItems: [question] });
  asked.write('.harness/active.json', { release: 'next' });
  failedStart(asked);
  recordStart(asked);
  assert.equal(asked.select()?.run, run);
  assert.match(asked.select().reason, /unanswered coordinator items: coordinator: decide/);
});
