import { test } from 'node:test';
import { fork, spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { deliveryLines, writeDeliveryLine } from '../src/verdict-recording.mjs';
import * as archonCalls from '../src/archon.mjs';
import * as runPrepare from '../src/run-prepare.mjs';
import * as runResume from '../src/run-resume.mjs';
import { deliver } from '../src/deliver.mjs';
import { lockProcess } from '../src/task-launch.mjs';
import { processStart } from '../src/retrospect.mjs';
import { ON_BRANCH } from '../src/limits.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { hashFile, storeDir, treeHash, writeFile, writeJson } from '../src/util.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { releasePath } from '../src/project.mjs';
import { sharedWorkflowFile, statePath } from '../src/names.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { clearRefs, fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { git as importedGit, importCommits, refine, run as runTask, setup, task as ledgerTask } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { aiPrograms } from './ai-programs.mjs';
import { project as profileProject } from './profile-run-fixture.mjs';
import { restoreEnv } from './restore-env.mjs';

const sourceApi = { ...archonCalls, ...runPrepare, ...runResume };
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const ROOT = path.resolve(import.meta.dirname, '..');

const LEDGER = 'l';
const INTEGRATED = 'i'.repeat(40);
const VERIFY = 'receipts/DH-1/verify/01.json';
const DELEGATION = 'receipts/_global/delegation/01.json';
const baseReceipts = () => ({
  [VERIFY]: { task: 'DH-1', type: 'verify', node: 'host', run: 'source-1', role: 'coordinator', integration: 'main', integrated: INTEGRATED,
    reviewedHead: 'r'.repeat(40), range: { base: 'b'.repeat(40), head: INTEGRATED }, checks: [{ name: 'test', command: 'node test', exitCode: 0 }], launch: 'l1' },
  [DELEGATION]: { task: '*', type: 'delegation', role: 'owner', delegate: 'codex:worker', scope: '*', actor: { kind: 'human', id: 'human:owner' } },
});

function fixture({
  stage = 'IMPLEMENTING', claim = 'codex:worker', coordinator = 'codex:worker', owner = 'human:owner',
  journals = [], active = [], sourceOutcome = 'pushed', sourceVerdict = 'passed', finalStage = 'ACCEPTANCE',
  history, delegated = true, receipts = {}, deliveryRuns = [], fastLane = null, resume: resumeResult, recover: recoverResult, admission = 'coordinator confirmed the project instruction and capacity',
  status: derived = {}, weighing = {}, leftOpen = { task: [], code: [] },
} = {}) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-'));
  fs.mkdirSync(path.join(project, '.git'));
  let current = stage;
  const calls = [];
  const resumed = [];
  const recovered = [];
  const rows = history ?? [{ task: 'DH-1', type: 'verify', receipt: VERIFY }];
  const globalRows = delegated ? [{ task: '*', type: 'delegation', receipt: DELEGATION }] : [];
  const values = { ...baseReceipts(), ...receipts };
  // The weighing runs this fixture started (by run id) and the confirmations made of them; a confirmation settles the findings.
  const weighed = new Map();
  const confirmations = [];
  let adjudicated = false;
  const deps = {
    admission, recordAdmission: () => {}, sayAdmission: () => {}, now: () => '2026-01-01T00:00:00.000Z', refreshRefs: () => ({ ok: true }),
    task: (_project, args) => {
      if (args[0] === 'show') return { ledger: LEDGER, version: 'v', meta: { coordinator, po: 'human:po', owner }, sections: { acceptance: 'criteria' } };
      if (args[0] === 'history') return { ledger: LEDGER, history: args[args.indexOf('--task') + 1] === '*' ? globalRows : rows };
      if (args[0] === 'findings') return { id: 'DH-1', ledger: LEDGER, taskVersion: 'v', subject: args[args.indexOf('--subject') + 1], findings: [finding()] };
      const status = { ledger: LEDGER, version: 'v', stage: current, fastLane, claim: claim && { actor: { id: claim } }, open: { task: [], code: [] }, children: [], ...derived };
      return adjudicated ? { ...status, open: leftOpen } : status;
    },
    confirm: async (_project, runId, actor, { digest }) => {
      confirmations.push({ runId, actor, digest });
      if (digest !== weighed.get(runId)?.proposal?.digest) throw new Error(`the proposal of run ${runId} no longer has sha256 ${digest}; inspect it again; nothing recorded`);
      adjudicated = true;
      return { run: runId, recorded: { task: 'DH-1', subject: 'code', receipt: 'receipts/DH-1/adjudication/01.json' } };
    },
    runs: () => ({ runs: active, total: active.length }),
    readJournals: () => journals,
    readReceipt: (_project, _ledger, file) => {
      if (!values[file]) throw new Error(`no receipt ${file}`);
      return values[file];
    },
    deliveryRuns: () => deliveryRuns,
    resume: async (_project, runId) => {
      resumed.push(runId);
      if (weighed.has(runId)) return weighed.get(runId);
      if (!resumeResult) throw new Error('no resumable run in this fixture');
      const result = typeof resumeResult === 'function' ? resumeResult(runId) : resumeResult;
      if (result?.verdict === 'passed') {
        if (result.recorded?.status === 'ACCEPTANCE') current = 'ACCEPTANCE';
        else if (result.recorded?.delivery) current = 'VERIFY';
      }
      return result;
    },
    recover: (_project, launch) => {
      recovered.push(launch);
      if (!recoverResult) throw new Error('no run matches the launch message');
      return typeof recoverResult === 'function' ? recoverResult(launch) : recoverResult;
    },
    launch: async (_project, workflow, _message, opts) => {
      calls.push(workflow);
      if (workflow === 'hornbook-adjudicate') {
        const run = `weigh-${weighed.size + 1}`;
        const result = { run, status: 'completed', verdict: 'passed', problems: [], recorded: null, proposal: proposalOf(run, opts.subject), ...weighing };
        weighed.set(run, result);
        active.push({ id: run, workflow_name: workflow, status: 'completed', started_at: new Date(1_700_000_000_000 + weighed.size * 1000).toISOString(), user_message: `DH-1 ${opts.subject}` });
        return result;
      }
      if (workflow === 'hornbook-task') {
        current = 'VERIFY';
        return { verdict: sourceVerdict, recorded: { delivery: sourceOutcome && { outcome: sourceOutcome } } };
      }
      current = finalStage;
      return { verdict: 'passed', recorded: { status: 'ACCEPTANCE', candidate: 'abc', checks: ['test 0'] } };
    },
  };
  return { deps, calls, resumed, recovered, project, weighed, confirmations };
}

function finding(over = {}) {
  return { receipt: 'receipts/DH-1/review/01.json', finding: 'A1', severity: 'should', hash: null, text: null, head: null, ...over };
}

// The proposal a passing weighing run leaves: the exact bytes, and the sha256 a confirmation must name.
function proposalOf(run, subject, over = {}) {
  const bytes = Buffer.from(`${JSON.stringify({ run, task: 'DH-1', subject, taskVersion: 'v', ledger: LEDGER,
    findings: [{ ...finding(), disposition: 'accepted', reason: 'the defect is real', evidence: ['e'] }], ...over }, null, 2)}\n`);
  return { bytes, digest: createHash('sha256').update(bytes).digest('hex') };
}

async function completeDelivery(f, project = f.project) {
  const handoff = await deliver(project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(handoff.outcome, 'admission-required');
  assert.equal(handoff.status.stage, 'VERIFY');
  f.deps.admission = 'freshly assessed instruction and capacity for integration';
  return deliver(project, 'DH-1', 'codex:worker', f.deps);
}

test('delivery exposes dropped coverage from launched and resumed source runs', async () => {
  const droppedCoverage = [{ receipt: 'one', finding: 'A' }, { receipt: 'two', finding: 'B' }];
  const launched = fixture();
  const launch = launched.deps.launch;
  launched.deps.launch = async (...args) => {
    const result = await launch(...args);
    if (args[1] === 'hornbook-task') result.recorded.droppedCoverage = droppedCoverage;
    return result;
  };
  assert.deepEqual((await deliver(launched.project, 'DH-1', 'codex:worker', launched.deps)).source.recorded.droppedCoverage, droppedCoverage);
  const resumed = fixture({ deliveryRuns: [{ run: 'lost', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: { run: 'lost', verdict: 'passed', recorded: { delivery: { outcome: 'pushed' }, droppedCoverage } } });
  assert.deepEqual((await deliver(resumed.project, 'DH-1', 'codex:worker', resumed.deps)).source.recorded.droppedCoverage, droppedCoverage);
});

test('requires the claimant and coordinator authority', async () => {
  for (const config of [{ claim: 'codex:other' }, { coordinator: 'codex:other' }]) {
    const f = fixture(config);
    assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
    assert.deepEqual(f.calls, []);
  }
});

test('delivery continues an answered coordinator stop through the same run before integration admission', async () => {
  const f = fixture({ stage: 'REVIEW', deliveryRuns: [{ run: 'stopped', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'run-branch' } }],
    resume: { run: 'stopped', verdict: 'passed', recorded: { delivery: { outcome: 'unchanged' } } } });
  const continued = [];
  f.deps.continuation = () => ({ action: 'resume', run: 'stopped', reason: 'all exact items answered' });
  f.deps.continueRun = async (_project, opts) => { continued.push(opts); return { started: { run: opts.runId } }; };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'admission-required');
  assert.equal(result.status.stage, 'VERIFY');
  assert.deepEqual(continued, [{ mode: 'resume', runId: 'stopped', actor: 'codex:worker' }]);
  assert.deepEqual(f.resumed, ['stopped']);
  assert.deepEqual(f.calls, [], 'no fresh implementation or integration run starts');
});

// DH-1173: an answered stop whose source ended on a verified usage-limit stop and is held in hb custody is continued by a
// handoff on the next allowed profile instead of the same run. The call's one typed admission covers that one launch.
test('quota launch hold: delivery asks for one handoff with its own admission, never continues the held source, and never reuses a consumed admission', async () => {
  const held = () => {
    const f = fixture({ stage: 'REVIEW', deliveryRuns: [{ run: 'stopped', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'run-branch' } }],
      resume: { run: 'stopped', verdict: 'passed', recorded: { delivery: { outcome: 'unchanged' } } } });
    const handoffs = [], continued = [], admissions = [];
    f.deps.continuation = () => ({ action: 'resume', run: 'stopped', reason: 'all exact items answered' });
    f.deps.continueRun = async (_project, opts) => { continued.push(opts); return { started: { run: opts.runId } }; };
    f.deps.quotaHeld = (_project, run) => (run === 'stopped' ? 'run stopped is held in hb custody after its quota stop' : null);
    f.deps.handoff = async (_project, run, opts) => { handoffs.push([run, opts.actor]); return { state: 'started', successor: 'successor-run' }; };
    f.deps.recordAdmission = (_project, entry) => admissions.push(entry);
    f.deps.sayAdmission = () => {};
    f.deps.admission = '';
    return { f, handoffs, continued, admissions };
  };
  // Without an admission the call starts nothing: no handoff, no continuation of the held source, no admission record.
  const none = held();
  const refused = await deliver(none.f.project, 'DH-1', 'codex:worker', none.f.deps);
  assert.equal(refused.outcome, 'blocked');
  assert.match(refused.reason, /needs --admission/);
  assert.deepEqual([none.handoffs, none.continued, none.admissions, none.f.calls], [[], [], [], []]);
  // With its own admission the call requests exactly one handoff, records that one admission and continues nothing else.
  const one = held();
  const out = await deliver(one.f.project, 'DH-1', 'codex:worker', { ...one.f.deps, admission: 'the owner allows one more build' });
  assert.deepEqual(one.handoffs, [['stopped', 'codex:worker']]);
  assert.deepEqual(one.continued, []);
  assert.equal(one.admissions.length, 1);
  assert.match(out.reason, /continues as run successor-run/);
  // The consumed admission does not authorize a second call: the next call with none starts nothing.
  const again = await deliver(one.f.project, 'DH-1', 'codex:worker', one.f.deps);
  assert.equal(again.outcome, 'blocked');
  assert.equal(one.handoffs.length, 1);
  assert.equal(one.admissions.length, 1);
  // A held handoff reports its reason and nothing was started.
  const stuck = held();
  stuck.f.deps.handoff = async () => ({ state: 'held', reason: 'no later allowed profile can continue hornbook-task' });
  const reported = await deliver(stuck.f.project, 'DH-1', 'codex:worker', { ...stuck.f.deps, admission: 'one more' });
  assert.match(reported.reason, /was not continued: no later allowed profile.*nothing was started/);
  assert.deepEqual(stuck.continued, []);
});

test('recorded non-passing resumed reviews hand open findings to delivery, not a new build', async () => {
  for (const continuation of [false, true]) {
    for (const [verdict, automatic] of [['blocked', false], ['failed', false], ['failed', true], ['passed', false], ['running', false], ['unavailable', false]]) {
      let recorded = false;
      const f = fixture({ stage: 'REVIEW', status: { ...reviewStatus(), ...(automatic && { admission: 'auto', parallelMax: 2 }) },
        deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
        resume: (run) => { recorded = true; return { run, status: verdict === 'running' ? 'running' : verdict === 'blocked' ? 'failed' : 'completed', verdict,
          recorded: ['blocked', 'failed', 'passed'].includes(verdict) ? { task: 'DH-1', receipts: 2, delivery: { outcome: 'unchanged' } } : null }; } });
      const task = f.deps.task;
      f.deps.task = (project, args, opts) => {
        const result = task(project, args, opts);
        if (recorded && args[0] === 'status') result.open = { task: [], code: [finding({ severity: 'blocker' })], owed: [] };
        return result;
      };
      if (continuation) {
        f.deps.continuation = () => ({ action: 'resume', run: 'run-8' });
        f.deps.continueRun = async () => ({});
      }
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      if (['blocked', 'failed', 'passed'].includes(verdict)) {
        if (automatic) {
          assert.equal(result.nextAction, 'hb deliver DH-1 --as codex:worker');
          assert.match(result.reason, /admission auto applies its capacity check/);
        } else assert.match(result.nextAction, /^hb deliver DH-1 --as codex:worker --admission/);
        assert.match(result.reason, /findings need coordinator adjudication/);
      } else assert.doesNotMatch(result.nextAction, /--admission/);
      assert.deepEqual(f.calls, []);
    }
  }
});

test('resumed findings do not bypass recording or coordinator authority', async () => {
  for (const mode of ['unrecorded', 'refused', 'po']) {
    let done = false;
    const f = fixture({ stage: 'REVIEW', status: reviewStatus(), ...(mode === 'po' && { coordinator: 'codex:other' }),
      deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
      resume: (run) => { done = true; return { run, status: 'failed', verdict: 'failed', recorded: mode === 'unrecorded' ? null
        : { task: 'DH-1', receipts: 2, delivery: { outcome: mode === 'refused' ? 'refused' : 'unchanged' } } }; } });
    const task = f.deps.task;
    f.deps.task = (project, args, opts) => {
      const result = task(project, args, opts);
      if (args[0] === 'show' && mode === 'po') result.meta.po = 'codex:worker';
      if (done && args[0] === 'status') result.open = { task: [], code: [finding()], owed: [] };
      return result;
    };
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    if (mode === 'po') assert.equal(result.nextAction, 'hb run hornbook-adjudicate --task DH-1 --subject code --as codex:other');
    else assert.doesNotMatch(result.nextAction, /--admission/);
    assert.deepEqual(f.calls, []);
  }
});

test('an unavailable continuation never turns into a misleading fresh build command', async () => {
  for (const action of ['blocked', 'resume']) {
    const f = fixture();
    f.deps.continuation = () => ({ action, run: 'stopped', reason: 'unanswered item', nextAction: 'hb task show DH-1' });
    f.deps.continueRun = async () => { throw new Error('the release changed while acquiring the run lock'); };
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.doesNotMatch(result.nextAction, /hornbook-task|--resume/);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.resumed, []);
  }
});

test('a continuation that needs a sign-in names it and the same delivery command, as a new start does', async () => {
  const f = fixture({ deliveryRuns: [{ run: 'stopped', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'stopped-branch' } }],
    resume: { run: 'stopped', verdict: 'passed', recorded: { delivery: { outcome: 'unchanged' } } } });
  let signedIn = false;
  f.deps.continuation = () => ({ action: 'resume', run: 'stopped' });
  f.deps.continueRun = async (_project, opts) => {
    if (signedIn) return { started: { run: opts.runId } };
    throw Object.assign(new Error('Sign in first: Claude Code is signed out; run claude auth login, then run this again. Nothing launched.'), { signIn: 'claude auth login' });
  };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /^Sign in first: /);
  assert.equal(result.nextAction, 'run claude auth login, then run hb deliver DH-1 --as codex:worker again');
  assert.deepEqual(f.resumed, []);
  signedIn = true;
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'admission-required');
  assert.equal(f.resumed.length, 1);
});

test('an answered coordinator stop cannot resume beside a different unsettled source attempt', async () => {
  const f = fixture({ deliveryRuns: [{ run: 'older-B', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'older-branch' } }],
    resume: { run: 'answered-A', verdict: 'passed', recorded: { delivery: { outcome: 'unchanged' } } } });
  const continued = [];
  f.deps.continuation = () => ({ action: 'resume', run: 'answered-A' });
  f.deps.continueRun = async (_project, opts) => { continued.push(opts); return { started: { run: opts.runId } }; };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /older-B.*answered-A|answered-A.*older-B/);
  assert.ok(result.nextAction.includes('hb run --check older-B --as codex:worker'));
  assert.ok(result.nextAction.includes('hb run --check answered-A --as codex:worker'));
  assert.deepEqual(continued, []);
  assert.deepEqual(f.resumed, []);
  assert.deepEqual(f.calls, []);
});

test('an answered coordinator stop whose published receipt settles its source still continues', async () => {
  const f = fixture({ deliveryRuns: [{ run: 'answered-A', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'answered-branch' } }],
    history: [{ type: 'run', receipt: 'source-A.json' }], receipts: { 'source-A.json': { run: 'answered-A', delivery: { outcome: 'pushed' } } },
    resume: { run: 'answered-A', verdict: 'passed', recorded: { delivery: { outcome: 'unchanged' } } } });
  const continued = [];
  f.deps.continuation = () => ({ action: 'resume', run: 'answered-A' });
  f.deps.continueRun = async (_project, opts) => { continued.push(opts.runId); return { started: { run: opts.runId } }; };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'admission-required');
  assert.deepEqual(continued, ['answered-A']);
  assert.deepEqual(f.calls, []);
});

test('an accepted DONE delivery is a repeatable no-op after the entry guards', async () => {
  const journal = { j: { task: 'DH-1', phase: 'done', run: 'integration-1' } };
  const history = [{ type: 'verify', receipt: VERIFY }, { type: 'verify', receipt: 'later-verify' }, { type: 'accept', receipt: 'owner-accept' }];
  const f = fixture({ stage: 'DONE', admission: null, journals: [journal], history });
  const before = JSON.stringify({ journal, history });
  for (const key of ['runs', 'readJournals', 'readReceipt', 'deliveryRuns', 'recordAdmission']) f.deps[key] = () => { throw new Error(`unexpected ${key}`); };
  for (let i = 0; i < 2; i++) {
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'complete');
    assert.equal(result.task, 'DH-1');
    assert.match(result.reason, /already complete/i);
  }
  assert.equal(JSON.stringify({ journal, history }), before);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
  assert.deepEqual(f.recovered, []);
});

test('DONE still respects pause, parent, claim, role and finding guards', async () => {
  for (const config of [
    { status: { condition: 'PAUSED' } }, { status: { children: ['DH-2'] } },
    { claim: 'codex:other' }, { coordinator: 'codex:other' },
    { status: { open: { task: ['finding'], code: [] } } },
    { status: { open: { task: [], code: ['finding'] } } },
  ]) {
    const f = fixture({ stage: 'DONE', ...config });
    assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
    assert.deepEqual(f.calls, []);
  }
});

test('does not mistake a passed source run for delivered code', async () => {
  for (const sourceOutcome of ['refused', null]) {
    const f = fixture({ sourceOutcome });
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.deepEqual(f.calls, ['hornbook-task']);
  }
});

test('a failed source stops before integration', async () => {
  const f = fixture({ sourceVerdict: 'blocked' });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, ['hornbook-task']);
});

// How a build ends in its run record: the steps by state in their order, and what Archon says each failed one died of.
const ended = (nodes, nodeErrors) => ({ run: 'run-1', status: 'failed', verdict: 'blocked', problems: ['gate final-gate is failed'], recorded: { task: 'DH-1', receipts: 2, delivery: { outcome: 'pushed' } },
  nodes: { provenance: 'completed', implement: 'completed', 'implement-continue': 'skipped', 'implement-continue-check': 'skipped', 'implement-result': 'completed', verify: 'completed', ...nodes, 'review-cycle': nodes['review-cycle'] ?? 'failed', 'final-gate': 'failed' }, nodeErrors });
const REVIEWED = { 'review-head-r1': 'completed', 'review-r1': 'completed', 'save-review-r1': 'completed' };
const REPAIRED = { ...REVIEWED, 'fix-r1': 'completed', 'fix-check-r1': 'completed' };
const REVIEW_NOT_RUN = ended({ 'review-head-r1': 'completed', 'review-r1': 'failed' }, {
  'review-r1': "Node 'review-r1' failed: the provider's configuration must be fixed before it can run; retrying will not help: Claude plugin not installed: hb-read-guard@skills-dir.",
  'review-cycle': "Bash node 'review-cycle' failed [exit 1]: round 1 failed: review-r1 failed" });
const REPAIR_NOT_REVIEWED = ended({ ...REPAIRED, 'review-head-r2': 'completed', 'review-r2': 'failed' }, { 'review-r2': "Node 'review-r2' failed: provider reported unknown: not logged in" });
const NOT_BUILT = ended({ implement: 'failed', 'implement-result': 'failed', verify: 'failed' }, { implement: "Loop node 'implement' failed: provider reported unknown: not logged in" });
const secondReview = (error) => ended({ ...REPAIRED, 'review-head-r2': 'completed', 'review-r2': 'completed', 'save-review-r2': 'failed' }, { 'save-review-r2': `Bash node 'save-review-r2' failed [exit 1]: ${error}` });
const lastGate = (error) => ended({ ...REVIEWED, 'review-cycle': 'completed' }, { 'final-gate': `Bash node 'final-gate' failed [exit 1]: ${error}` });
// The setup of the checks as the gate leaves it in the run's artifacts: a fix's in post-fix/<n>, the last gate's at the top.
const withSetup = (source, dir, exitCode) => {
  const artifacts = fs.mkdtempSync(path.join(TEST_TMP, 'setup-'));
  fs.mkdirSync(path.join(artifacts, dir), { recursive: true });
  fs.writeFileSync(path.join(artifacts, dir, 'check-setup.json'), JSON.stringify({ command: ['npm', 'ci'], exitCode, timedOut: false }));
  return { ...source, artifacts };
};
// Archon keeps the last 2,000 characters of a failed step and the record the first 300 of those: a long setup loses its FAIL line.
const LONG_SETUP = `review 2: approve, 0 finding(s)\nFAIL setup (npm ci)\n${'npm warn deprecated glob@7.2.3 '.repeat(100).slice(-2000)}`.slice(-2000).slice(0, 250);
const red = (source) => ({ ...source, failedChecks: ['check test failed (log: check-test.log): failing test: adds'] });
const RED_LAST_GATE = red(lastGate('no diagnostic output'));
const OUT_OF_TRIES = "Loop node 'implement' exceeded max iterations (5) without a passing 'until_bash' check";
// The record keeps 300 characters of an error: a long one can show passing tests alone.
const CUT = '.183805ms) ✔ notPlain catches each kind (2ms) ✔ another test (1ms)';

// The ways hb deliver meets a build that ended: the call that launched it, a later call, and the call after an answered stop.
// `left` are the findings its reviews leave open once it is recorded.
function meetings(source, { fastLane = { selected: true, eligible: false }, left = [] } = {}) {
  const meet = (over) => {
    const open = { task: [], code: [] };
    const record = () => { open.code = left; return source; };
    const f = fixture({ fastLane, resume: record, ...over, status: { ...over.status, open } });
    f.deps.launch = async (_project, workflow) => { f.calls.push(workflow); return record(); };
    return f;
  };
  const deliveryRuns = [{ run: 'run-1', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1' } }];
  const answered = meet({ stage: 'REVIEW', deliveryRuns });
  answered.deps.continuation = () => ({ action: 'resume', run: 'run-1', reason: 'all exact items answered' });
  answered.deps.continueRun = async () => ({ started: { run: 'run-1' } });
  return { launched: meet({}), 'a later call': meet({ deliveryRuns }), 'a later call at REVIEW': meet({ stage: 'REVIEW', status: reviewStatus(), deliveryRuns }), 'an answered stop': answered };
}

test('a finished build that nothing could judge goes on in the same run, on every path', async () => {
  const cases = [[withSetup(secondReview(LONG_SETUP), 'post-fix/1', 1), [finding({ severity: 'blocker' })],
      /the setup of its checks failed \(log: .*post-fix.1.check-setup\.log\): save-review-r2 failed: .*npm warn deprecated .*\. Fix that, then run hb run --resume run-1 --as codex:worker:/],
    [REVIEW_NOT_RUN, [], /review-r1 failed: the provider's configuration must be fixed .*: hb-read-guard@skills-dir\. Fix that, then run hb run --resume run-1 --as codex:worker:/],
    [REPAIR_NOT_REVIEWED, [finding({ severity: 'blocker' })], /review-r2 failed: provider reported unknown: not logged in\. Fix that, then run hb run --resume run-1 --as codex:worker:/],
    [withSetup(secondReview('review 2: approve, 0 finding(s) checks key 0f1e check limit 600 s FAIL setup (npm ci) npm error network ECONNRESET'), 'post-fix/1', 1), [finding({ severity: 'blocker' })],
      /the setup of its checks failed \(log: .*post-fix.1.check-setup\.log\): save-review-r2 failed: review 2: approve, .* network ECONNRESET\. Fix that, then run hb run --resume run-1 --as codex:worker:/],
    [withSetup(lastGate(LONG_SETUP), '.', null), [], /the setup of its checks failed \(log: .*check-setup\.log\): final-gate failed: .*\. Fix that, then run hb run --resume run-1 --as codex:worker:/]];
  for (const [source, left, reason] of cases) for (const fastLane of [{ selected: true, eligible: false }, null]) {
    for (const [name, f] of Object.entries(meetings(source, { fastLane, left }))) {
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(result.outcome, 'blocked', name);
      assert.match(result.reason, reason, name);
      assert.equal(result.nextAction, 'hb run --resume run-1 --as codex:worker', name);
      assert.doesNotMatch(result.reason, /--full|hb deliver|hb run hornbook-task/, name);
    }
  }
});

test('a build held for another account after a usage limit names the handoff, on every path', async () => {
  const held = 'run run-1 is held in hb custody after its quota stop';
  for (const stopped of [REVIEW_NOT_RUN, NOT_BUILT]) {
    const source = { ...stopped, recorded: { held, custody: true, delivery: { outcome: 'pending', reason: held } } };
    for (const [name, f] of Object.entries(meetings(source))) {
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.deepEqual([result.outcome, result.reason, result.nextAction], ['blocked', held, 'hb run --handoff run-1 --as codex:worker'], name);
    }
  }
});

test('a fast lane that is over names the full-route recovery', async () => {
  const sources = {
    'open findings after the second review': secondReview('review 2: changes, 1 finding(s) GATE FAILED: fast lane stopped by review, check failure or changed revision; use hb task fast-lane DH-1 --full'),
    'a check red after the repair': withSetup(secondReview(CUT), 'post-fix/1', 0),
    'a check red in the last gate': RED_LAST_GATE,
    'a check the change did not break': { ...ended({ 'implement-result': 'failed', verify: 'failed' }, { 'implement-result': `Bash node 'implement-result' failed [exit 1]: ${CUT}` }),
      problems: ['gate final-gate is failed', 'review not started: fast lane check failed; use hb task fast-lane DH-1 --full'] },
    'a check that still fails after the last try': ended({ implement: 'failed', 'implement-result': 'failed', verify: 'failed' }, { implement: OUT_OF_TRIES, 'implement-result': `Bash node 'implement-result' failed [exit 1]: ${CUT}` }),
    'a check that still fails after an answered question': ended({ 'implement-continue': 'completed', 'implement-continue-check': 'failed', 'implement-result': 'failed', verify: 'failed' }, { 'implement-continue-check': `Bash node 'implement-continue-check' failed [exit 1]: ${CUT}` }),
  };
  // The check the change did not break left its log, as Node prints a missing script.
  const artifacts = fs.mkdtempSync(path.join(TEST_TMP, 'red-check-'));
  const log = path.join(artifacts, 'check-test.log');
  fs.writeFileSync(log, "node:internal/modules/cjs/loader:1228\r\n  throw err;\r\n  ^\r\n\r\nError: Cannot find module '/app/check.mjs'\r\n    at node:internal/main\r\n}\r\n\r\nNode.js v22.0.0\r\n");
  fs.writeFileSync(path.join(artifacts, 'checks.json'), JSON.stringify([{ name: 'lint', exitCode: 0, log: 'check-lint.log' }, { name: 'test', exitCode: 1, log }]));
  sources['a check the change did not break'].artifacts = artifacts;
  const recovery = '; use hb task fast-lane DH-1 --full --as <coordinator-or-po>, then hb deliver DH-1 --as codex:worker for repair, independent re-review and fresh checks';
  for (const [end, source] of Object.entries(sources)) {
    // Only the check the change did not break names what the check said and a step for each other cause (DH-2739, DH-2875):
    // a resume helps only against a fault of the computer, since it checks the same commit.
    const red = end === 'a check the change did not break';
    const said = red ? `; test says: Error: Cannot find module '/app/check.mjs'; full output: ${log}` : '';
    const repeat = red ? '; when this computer caused it, fix that and run hb run --resume run-1 --as codex:worker instead: it runs the checks again and does not build again'
      + '; when the project had the fault before this change, repair it on main, then run hb task refresh DH-1 --drift --as codex:worker and hb run hornbook-task --task DH-1 --as codex:worker instead: that builds anew on the repaired main' : '';
    const { launched, 'a later call': later } = meetings(source);
    const built = await deliver(launched.project, 'DH-1', 'codex:worker', launched.deps);
    assert.deepEqual([built.outcome, built.reason], ['blocked', `source run did not produce a reviewed task ready for integration${said}${recovery}${repeat}`], end);
    const again = await deliver(later.project, 'DH-1', 'codex:worker', later.deps);
    assert.deepEqual([again.outcome, again.reason], ['blocked', `resumed source run run-1 did not produce a reviewed task ready for integration${red ? said : '; read its evidence, fix the cause, then run hb deliver DH-1 again'}${recovery}${repeat}`], end);
    assert.deepEqual([launched.calls, later.calls], [['hornbook-task'], []], end);
  }
});

// DH-2739: a run whose review step could not run has its result on record, so no source attempt is left open. The later
// call reads the real run files and goes on with that run while the task branch ends at the run's last commit.
test('a later call at REVIEW goes on with a recorded run that nothing could judge, and builds anew once the task branch moved', async () => {
  for (const source of [REVIEW_NOT_RUN, withSetup(secondReview(LONG_SETUP), 'post-fix/1', 1)]) {
    for (const moved of [false, true]) {
      const receipt = 'receipts/DH-1/run/run-1.json';
      const status = reviewStatus();
      const f = fixture({ stage: 'REVIEW', status, history: [{ task: 'DH-1', type: 'run', receipt }],
        receipts: { [receipt]: { task: 'DH-1', type: 'run', run: 'run-1', verdict: 'blocked', release: 'r2', delivery: { outcome: 'pushed' } } },
        resume: { run: 'run-1', status: 'completed', verdict: 'passed', recorded: { delivery: { outcome: 'unchanged' } } } });
      const git = (...args) => importedGit(f.project, ...args);
      git('init', '-q');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'the build');
      const head = git('rev-parse', 'HEAD'), worktree = path.join(f.project, 'run-worktree');
      git('worktree', 'add', '-q', '-b', 'hb/run-1', worktree, head);
      status.claim = { actor: { id: 'codex:worker' }, receipt: 'claim.json', baseline: head };
      status.inputs = { taskBranch: moved ? 'c'.repeat(40) : head };
      const artifacts = source.artifacts ?? fs.mkdtempSync(path.join(TEST_TMP, 'review-not-run-'));
      const proof = { task: 'DH-1', version: 'v', actor: 'codex:worker', claimReceipt: 'claim.json', claimBaseline: head, baseline: head, release: 'r2', branch: 'hb/run-1' };
      const provenance = { ...proof, run: 'run-1', workflow: 'hornbook-task', criteriaSnapshot: { id: 'DH-1', version: 'v' } };
      const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };
      write(path.join(artifacts, 'provenance.json'), provenance);
      write(path.join(artifacts, 'implement-diagnostic.json'), { ok: true, blocked: false, checks: 'passed', message: 'complete' });
      write(path.join(artifacts, 'run-record.json'), { ...source, artifacts, provenance, workingPath: worktree, completedAt: '2026-01-01T00:00:00Z' });
      write(path.join(f.project, '.harness/active.json'), { release: 'r2' });
      writeDeliveryLine(f.project, { run: 'run-1', workflow: 'hornbook-task', deliveryLaunch: proof });
      writeDeliveryLine(f.project, { run: 'run-1', workflow: 'hornbook-task', artifacts, verdict: 'blocked' });
      f.deps.deliveryRuns = deliveryLines;
      const continued = [];
      f.deps.continueRun = async (_project, opts) => { continued.push(opts); return { started: { run: opts.runId } }; };
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(result.outcome, 'admission-required', result.reason);
      assert.deepEqual([f.calls, continued, f.resumed], moved ? [['hornbook-task'], [], []]
        : [[], [{ mode: 'resume', runId: 'run-1', actor: 'codex:worker' }], ['run-1']], result.reason);
    }
  }
});

test('any other end names the failed step with its error, and neither the full route nor a resume that cannot help', async () => {
  const refusal = 'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.';
  const provider = (detail) => `Loop iteration 1 failed: provider reported auth: ${detail}`;
  const quoted = `GATE FAILED: implement failed: ${provider(refusal)}`;
  const truncated = provider('proxy CONNECT 403').padEnd(300, '.');
  const sources = {
    'the build did not finish': [NOT_BUILT, 'implement failed: provider reported unknown: not logged in'],
    ...Object.fromEntries(['proxy CONNECT 403', 'not logged in', 'exceeded your current quota', 'refresh token storage: permission denied'].map((error) =>
      [error, [{ ...NOT_BUILT, bindings: { implement: { provider: 'codex' } }, nodeErrors: { implement: provider(error) } }, `implement failed: ${provider(error)}`]])),
    'a different provider': [{ ...NOT_BUILT, bindings: { implement: { provider: 'claude' } }, nodeErrors: { implement: provider('refresh_token_expired') } }, `implement failed: ${provider('refresh_token_expired')}`],
    'an unbound step on a Claude-only profile': [{ ...NOT_BUILT, profile: { id: 'claude-only', accounts: [{ provider: 'claude' }] },
      nodeErrors: { implement: provider('refresh token expired') } }, `implement failed: ${provider('refresh token expired')}`],
    'an unrelated preview': [{ ...NOT_BUILT, bindings: { implement: { provider: 'codex' } }, nodeErrors: { implement: truncated },
      outputs: { implement: provider(refusal) } }, `implement failed: ${provider('proxy CONNECT 403')}`],
    'a shell quotation': [ended({ 'implement-result': 'failed' }, { 'implement-result': `Bash node 'implement-result' failed [exit 1]: ${quoted}` }), `implement-result failed: ${quoted.slice(0, -1)}`],
    'a check quoting only the provider line': [ended({ verify: 'failed' }, { verify: provider('refresh_token_reused') }), `verify failed: ${provider('refresh_token_reused')}`],
    'a check red before the review': [red(ended({ verify: 'failed' }, { verify: "Bash node 'verify' failed [exit 1]: no diagnostic output" })), 'verify failed: check test failed (log: check-test.log): failing test: adds'],
    'checks that cannot start': [ended({ 'implement-result': 'failed', verify: 'failed' }, { 'implement-result': "Bash node 'implement-result' failed [exit 1] running 'bash': GATE FAILED: checks cannot start (test): the database is down" }), 'implement-result failed: GATE FAILED: checks cannot start (test): the database is down'],
    'the repair did not finish': [red(ended({ ...REVIEWED, 'fix-r1': 'failed' }, { 'fix-r1': "Node 'fix-r1' failed: provider reported unknown: not logged in" })), 'fix-r1 failed: provider reported unknown: not logged in'],
    'the repair may not be reviewed': [ended({ ...REPAIRED, 'review-head-r2': 'failed' }, { 'review-head-r2': "Bash node 'review-head-r2' failed [exit 1]: GATE FAILED: this branch holds a merge" }), 'review-head-r2 failed: GATE FAILED: this branch holds a merge'],
    'an approved build failed its last gate': [lastGate('connection reset'), 'final-gate failed: connection reset'],
    'a check red in the last gate, on the full route': [RED_LAST_GATE, 'final-gate failed: check test failed (log: check-test.log): failing test: adds', null],
    'a review the provider refused': [{ ...REVIEW_NOT_RUN, nodeErrors: { 'review-r1': "Node 'review-r1' failed: API Error: 400 Content Exists Risk" }, providerRefusal: { step: 'review-r1' } }, 'review-r1 failed: API Error: 400 Content Exists Risk'],
    'a spend stop at the review': [{ ...REVIEW_NOT_RUN, stopped: 'review-r1 reached its cap' }, 'review-r1 failed: the provider'],
    'a run cancelled at the review': [{ ...REVIEW_NOT_RUN, status: 'cancelled' }, 'review-r1 failed: the provider'],
    'a run stopped from outside, whose record has no steps': [{ ...ended({}, {}), nodes: undefined, nodeErrors: undefined }, ''],
  };
  for (const [end, [source, cause, fastLane]] of Object.entries(sources)) {
    const { launched, 'a later call': later } = meetings(source, { fastLane });
    for (const f of [launched, later]) {
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(result.outcome, 'blocked', end);
      assert.ok(result.reason.includes(`did not produce a reviewed task ready for integration${cause && `: ${cause}`}`), `${end}: ${result.reason}`);
      assert.doesNotMatch(`${result.reason} ${result.nextAction}`, /--full|--resume/, end);
      assert.match(result.nextAction, /hb deliver DH-1 --as codex:worker again/, end);
    }
  }
});

test('a rejected Codex session blocks launch and later delivery on the same claim without exposing the provider reply', async () => {
  const claim = { actor: { id: 'codex:worker' }, receipt: 'claim.json', baseline: 'b'.repeat(40), branch: 'hb/task/DH-1' };
  const f = fixture({ status: { claim } });
  const before = structuredClone(claim);
  const { task } = f.deps;
  f.deps.task = (project, args) => {
    assert.ok(['show', 'status', 'history'].includes(args[0]), args[0]);
    return task(project, args);
  };
  const run = 'run-1', workflow = 'hornbook-task', artifacts = path.join(f.project, 'artifacts');
  const proof = { task: 'DH-1', version: 'v', actor: claim.actor.id, claimReceipt: claim.receipt, claimBaseline: claim.baseline, baseline: claim.baseline, release: 'r2', branch: 'hb/run-1' };
  const profile = { id: 'codex-builds' };
  const provenance = { ...proof, run, workflow, profile, criteriaSnapshot: { id: 'DH-1', version: 'v' } };
  const error = 'Loop iteration 1 failed: provider reported auth: Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again. dummy-account dummy-token raw-payload';
  const echo = `GATE FAILED: implement failed: ${error.slice(0, 300)}`;
  const source = { ...NOT_BUILT, profile, provenance, artifacts, bindings: { implement: { provider: 'codex' } },
    nodeErrors: { implement: error, 'implement-result': `Bash node 'implement-result' failed [exit 1]: ${echo}` },
    outputs: { implement: error, 'implement-result': echo.slice(-36) } };
  f.deps.launch = async (_project, name) => { f.calls.push(name); return source; };
  const call = () => deliver(f.project, 'DH-1', claim.actor.id, f.deps);
  const launched = await call();
  // Return through the real journal reader, with neither an implementation report nor a resumable fixture.
  fs.mkdirSync(statePath(f.project));
  writeDeliveryLine(f.project, { run, workflow, deliveryLaunch: proof });
  writeDeliveryLine(f.project, { run, workflow, artifacts, verdict: 'blocked' });
  f.deps.deliveryRuns = deliveryLines;
  writeJson(path.join(artifacts, 'provenance.json'), provenance);
  const file = path.join(artifacts, 'run-record.json');
  writeJson(file, { ...source, ...launched.source });
  const saved = fs.readFileSync(file);
  const later = await call();
  assert.deepEqual(fs.readFileSync(file), saved);
  assert.deepEqual([f.calls, f.resumed, f.recovered], [[workflow], [], []]);
  assert.equal(launched.source.run, run);
  assert.deepEqual(later.runs, [run]);
  for (const result of [launched, later]) {
    assert.equal(result.outcome, 'blocked');
    assert.deepEqual(result.status.claim, before);
  }
  const exposed = (result) => /dummy-account|dummy-token|raw-payload|Your access token/.test(JSON.stringify(result));
  const summary = ({ reason, nextAction }) => [reason.split(': Loop iteration')[0], nextAction];
  assert.deepEqual([launched, later].map(exposed), [false, false], JSON.stringify([launched, later].map(summary)));
  assert.match(launched.reason, /^Codex rejected the session refresh/);
  assert.match(launched.nextAction, /codex login.*codex-builds/);
  assert.equal((launched.reason + launched.nextAction).match(/codex login/g).length, 1);
  assert.equal(later.reason, launched.reason);
  assert.equal(later.nextAction, launched.nextAction);
  // An older host cut the one-line error at 300 or 1,000 characters, but kept the original preview.
  const long = `Loop iteration 1 failed: provider reported auth: dummy-account\n dummy-token ${'raw-payload '.repeat(90)}{"code":"refresh_token_invalidated"}`;
  const legacy = (limit) => ({ ...source, nodeErrors: { implement: long.replace(/\s+/g, ' ').slice(0, limit) }, outputs: { implement: long } });
  const variants = [
    { ...source, nodeErrors: { implement: error } },
    { ...source, nodeErrors: { implement: error, 'implement-result': echo.slice(-36) } },
    legacy(300), legacy(1000),
  ];
  const results = [];
  for (const variant of variants) {
    const { launched: attempt } = meetings(variant);
    const result = await deliver(attempt.project, 'DH-1', claim.actor.id, attempt.deps);
    results.push({ leaked: exposed(result), signIn: result.nextAction === launched.nextAction });
  }
  assert.deepEqual(results, variants.map(() => ({ leaked: false, signIn: true })));
  writeJson(file, legacy(1000));
  assert.equal((await call()).nextAction, launched.nextAction);
  for (const code of ['refresh_token_expired', 'refresh_token_reused', 'refresh_token_invalidated']) {
    writeJson(file, { ...source, nodeErrors: { implement: `Loop iteration 1 failed: provider reported auth: {"code":"${code}"}` } });
    assert.equal((await call()).nextAction, launched.nextAction, code);
  }
});

test('a call that takes a build further at REVIEW names the failed step with its error and keeps its next step', async () => {
  const failed = 'implement failed: provider reported unknown: not logged in';
  const { 'a later call at REVIEW': unchanged, 'an answered stop': answered } = meetings(NOT_BUILT);
  const status = reviewStatus();
  const moved = fixture({ stage: 'REVIEW', status, resume: () => { status.stage = 'IMPLEMENTING'; return NOT_BUILT; },
    deliveryRuns: [{ run: 'run-1', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1' } }] });
  for (const [f, reason, nextAction] of [
    [unchanged, `resumed source run run-1 changed nothing: ${failed}; delivery does not`, /^hb run hornbook-task --task DH-1 --as codex:worker$/],
    [answered, `continued source run run-1 did not reach VERIFY: ${failed}; inspect`, /^hb run --check run-1 --as codex:worker$/],
    [moved, `resumed source run run-1 did not produce a reviewed task ready for integration: ${failed}; read its evidence`, /hb deliver DH-1 --as codex:worker again/],
  ]) {
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.ok(result.reason.includes(reason), result.reason);
    assert.match(result.nextAction, nextAction);
  }
});

test('waits for host integration and returns the packet the acting delegate assesses', async () => {
  const f = fixture();
  const result = await completeDelivery(f);
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-integrate']);
  assert.equal(result.outcome, 'acceptance-required');
  assert.equal(result.integration.recorded.candidate, 'abc');
  assert.equal(result.status.stage, 'ACCEPTANCE');
  assert.equal(result.packet.task.version, 'v');
  assert.equal(result.packet.verify.receipt, VERIFY);
  assert.equal(result.packet.verify.checks[0].name, 'test');
  assert.equal(result.packet.integration.integrated, INTEGRATED);
  assert.equal(result.packet.reviewedHead, 'r'.repeat(40));
  assert.equal(result.packet.criteria, 'criteria');
  assert.equal(result.packet.authority.canDecide, true);
  assert.equal(result.packet.authority.delegate, DELEGATION);
  assert.equal(result.packet.command, `hb task accept DH-1 --expect-version v --expect-verify ${VERIFY} --expect-integrated ${INTEGRATED} --channel "<your decision>" --as codex:worker`);
  assert.match(result.nextAction, /hb task accept DH-1/);
});

// DH-1348: the packet names the criteria's test files and one command each, so acceptance runs only those files.
function criteriaFixture(acceptance, singleTest, dod, opts) {
  const f = fixture(opts);
  const task = f.deps.task;
  f.deps.task = (...args) => {
    const result = task(...args);
    return args[1][0] === 'show' ? { ...result, sections: { acceptance, ...(dod !== undefined && { dod }) } } : result;
  };
  if (singleTest !== undefined) {
    writeJson(statePath(f.project, 'active.json'), { release: 'r1' });
    writeJson(sharedWorkflowFile(releasePath(f.project, 'r1'), 'check-tiers.json'), { quick: { q: 'npm run test:quick' }, full: { f: 'npm test' }, ...(singleTest && { singleTest }) });
  }
  return f;
}
const NAMED = [{ checked: false, text: 'Run `node --test test/a.test.mjs`: red before.' }, { checked: false, text: 'test/b.test.mjs covers it; test/a.test.mjs still passes.' }];

test('the acceptance packet lists each test file the criteria name, once and in order', async () => {
  const result = await completeDelivery(criteriaFixture(NAMED));
  assert.deepEqual(result.packet.acceptanceChecks.files, ['test/a.test.mjs', 'test/b.test.mjs']);
});

test('the acceptance packet builds one command per file from the release singleTest, and none without it', async () => {
  const withSingle = await completeDelivery(criteriaFixture(NAMED, ['npm', 'test', '--', '{test}']));
  assert.deepEqual(withSingle.packet.acceptanceChecks.commands, ['npm test -- test/a.test.mjs', 'npm test -- test/b.test.mjs']);
  const without = await completeDelivery(criteriaFixture(NAMED, null));
  assert.deepEqual(without.packet.acceptanceChecks.commands, []);
  assert.deepEqual(without.packet.acceptanceChecks.files, ['test/a.test.mjs', 'test/b.test.mjs']);
});

test('criteria naming no test file give no files and a note that the lane ran the whole suite', async () => {
  const result = await completeDelivery(criteriaFixture('The guide names the new option.', ['npm', 'test', '--', '{test}']));
  assert.deepEqual(result.packet.acceptanceChecks.files, []);
  assert.deepEqual(result.packet.acceptanceChecks.commands, []);
  assert.match(result.packet.acceptanceChecks.note, /lane ran the whole suite/);
  assert.match(result.packet.acceptanceChecks.note, /quick and changed tiers/);
  assert.match(result.nextAction, /acceptanceChecks/);
});

// DH-2864: the packet and hb acceptance show the same list (src/acceptance-checks.mjs, reviewAnswers).
test('the packet shows what the review answered per criterion, the open ones first', async () => {
  const REVIEW = 'receipts/DH-1/review/01.json', HEAD = 'r'.repeat(40);
  const review = { type: 'review', run: 'source-1', head: HEAD, findings: [], criteria: [{ criterion: 1, answer: 'met', place: 'docs/a.md:1' }, { criterion: 2, answer: 'not met', place: 'docs/b.md:2' }] };
  const f = criteriaFixture([{ checked: false, text: 'The guide names the option.' }, { checked: false, text: 'The page is short.' }], undefined, undefined, {
    receipts: { [REVIEW]: review }, history: [{ task: 'DH-1', type: 'review', receipt: REVIEW }, { task: 'DH-1', type: 'verify', receipt: VERIFY }] });
  assert.deepEqual((await completeDelivery(f)).packet.reviewAnswers, [
    { criterion: 2, answer: 'not met', place: 'docs/b.md:2', commit: HEAD },
    { criterion: 1, answer: 'met', place: 'docs/a.md:1', commit: HEAD },
  ]);
});

// DH-1406: a criterion or Definition of Done line starting with after-landing: is listed as an open check, not a blocker.
test('the acceptance packet lists a Definition of Done after-landing: line as an open check', async () => {
  const walk = 'after-landing: a person walks the settings screen on staging.';
  const dod = [{ checked: false, text: 'The named test files pass.' }, { checked: false, text: walk }];
  const result = await completeDelivery(criteriaFixture(NAMED, undefined, dod));
  assert.equal(result.outcome, 'acceptance-required');
  assert.deepEqual(result.packet.openChecks, [walk]);
});

// DH-2984: the marker also counts right behind the line's own `Check:`; a line that only speaks of it is no check.
test('the acceptance packet lists a line marked behind its Check:, and no line that mentions the marker', async () => {
  const walk = 'The export opens. Check: after-landing: walk it on staging';
  const dod = [walk, 'The guide says that a line with after-landing: waits.'].map((text) => ({ checked: false, text }));
  assert.deepEqual((await completeDelivery(criteriaFixture(NAMED, undefined, dod))).packet.openChecks, [walk]);
});

test('a task with no after-landing: line gives an empty openChecks list', async () => {
  const result = await completeDelivery(criteriaFixture(NAMED, undefined, [{ checked: false, text: 'The named test files pass.' }]));
  assert.deepEqual(result.packet.openChecks, []);
});

test('the packet names the verify the ledger counts, not a receipt it ignored', async () => {
  const ignoredVerify = 'receipts/DH-1/verify/02.json';
  const f = fixture({
    history: [{ task: 'DH-1', type: 'verify', receipt: VERIFY }, { task: 'DH-1', type: 'verify', receipt: ignoredVerify }],
    receipts: { [ignoredVerify]: { task: 'DH-1', type: 'verify', node: 'host', run: 'source-1', integration: 'main', integrated: INTEGRATED,
      reviewedHead: 'r'.repeat(40), range: { base: 'b'.repeat(40), head: INTEGRATED }, checks: [{ name: 'later', exitCode: 1 }] } },
  });
  const task = f.deps.task;
  f.deps.task = (...args) => {
    const result = task(...args);
    if (args[1][0] === 'status') result.ignored = [{ receipt: ignoredVerify, reason: 'recorded while paused' }];
    return result;
  };
  const result = await completeDelivery(f);
  assert.equal(result.outcome, 'acceptance-required');
  assert.equal(result.packet.verify.receipt, VERIFY);
  assert.ok(result.packet.command.includes(`--expect-verify ${VERIFY}`));
});

test('a coordinator without a current owner delegation gets a packet that stays for the owner', async () => {
  const f = fixture({ delegated: false });
  const result = await completeDelivery(f);
  assert.equal(result.outcome, 'acceptance-required');
  assert.equal(result.packet.authority.canDecide, false);
  assert.equal(result.packet.authority.delegate, null);
  assert.equal(result.packet.command, null);
  assert.match(result.nextAction, /human:owner/);
  assert.ok(result.packet.limitations.some((line) => line.includes('stays with the owner')));
});

test('an unbound intent blocks replay when inventory omitted the run', async () => {
  const f = fixture({ deliveryRuns: [{ workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }] });
  const pauses = [];
  Object.assign(f.deps, { bindingMs: 5, bindingPollMs: 2, pause: async (ms) => { pauses.push(ms); } });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(pauses, [2, 2, 1]);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('a refused receipt does not resolve an unproved run', async () => {
  const file = 'receipts/DH-1/run/refused.json';
  const f = fixture({ active: [{ id: 'lost', status: 'completed', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 x' }],
    history: [{ type: 'run', receipt: file }], receipts: { [file]: { run: 'lost', delivery: { outcome: 'refused' } } } });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, []);
});

test('an unproved live completion cannot authorize replay', async () => {
  const f = fixture({ active: [{ id: 'lost', status: 'running', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 x' }],
    resume: { run: 'lost', verdict: 'passed', recorded: { delivery: { outcome: 'refused' } } } });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('a capped inventory is retried and an omitted legacy run blocks replay', async () => {
  const f = fixture();
  const filler = Array.from({ length: 1000 }, (_, i) => ({ id: 'other-' + i, workflow_name: 'other', status: 'completed' }));
  f.deps.runs = (_project, args) => ({ total: 1001, runs: Number(args.at(-1)) === 1000 ? filler : [...filler, { id: 'lost', status: 'completed', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 x' }] });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, []);
});

test('a source run that completed before its recording is resumed once, not launched again', async () => {
  const f = fixture({
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: (runId) => ({ run: runId, verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } }),
  });
  const result = await completeDelivery(f);
  assert.equal(result.outcome, 'acceptance-required');
  assert.deepEqual(f.resumed, ['run-8']);
  assert.deepEqual(f.calls, ['hornbook-integrate']);
});

test('a completed source run without a host launch record blocks a duplicate launch', async () => {
  const f = fixture({
    active: [{ id: 'lost-run-8', status: 'completed', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' }],
    history: [], deliveryRuns: [],
  });
  f.deps.launch = async (_project, workflow) => {
    f.calls.push(workflow);
    return { verdict: 'blocked' };
  };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.deepEqual(f.calls, []);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /lost-run-8/);
  assert.match(result.reason, /inspect|recover/i);
  assert.deepEqual(f.resumed, []);
});

test('an unknown completed source run blocks even when another source run is live', async () => {
  const f = fixture({
    active: [
      { id: 'live-run', status: 'running', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' },
      { id: 'lost-run', status: 'completed', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' },
    ],
    history: [], deliveryRuns: [],
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /lost-run/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('a recorded source run is neither resumed nor its old launch line repeated', async () => {
  const f = fixture({
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    history: [{ task: 'DH-1', type: 'run', receipt: 'receipts/DH-1/run/01.json' }, { task: 'DH-1', type: 'verify', receipt: VERIFY }],
    receipts: { 'receipts/DH-1/run/01.json': { task: 'DH-1', type: 'run', run: 'run-8', delivery: { outcome: 'unchanged' } } },
  });
  const result = await completeDelivery(f);
  assert.equal(result.outcome, 'acceptance-required');
  assert.deepEqual(f.resumed, []);
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-integrate']);
});

test('two unrecorded source attempts stop with both run ids and launch nothing', async () => {
  const f = fixture({
    deliveryRuns: [
      { run: 'run-7', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-7' } },
      { run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } },
    ],
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /run-7, run-8/);
  assert.match(result.reason, /hb run --check/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('a completed source run with matching host proof is resumed once', async () => {
  const f = fixture({
    active: [{ id: 'run-8', status: 'completed', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' }],
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: (runId) => ({ run: runId, verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } }),
  });
  const result = await completeDelivery(f);
  assert.equal(result.outcome, 'acceptance-required');
  assert.deepEqual(f.resumed, ['run-8']);
  assert.deepEqual(f.calls, ['hornbook-integrate']);
});

test('a live source and a different proven unrecorded source are ambiguous', async () => {
  const f = fixture({
    active: [{ id: 'run-7', status: 'running', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' }],
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /run-7, run-8/);
  assert.deepEqual(f.resumed, []);
  assert.deepEqual(f.calls, []);
});

test('a completed source already in the ledger does not block a new authorized attempt', async () => {
  const runReceipt = 'receipts/DH-1/run/01.json';
  const f = fixture({
    active: [{ id: 'run-8', status: 'completed', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' }],
    history: [{ task: 'DH-1', type: 'run', receipt: runReceipt }, { task: 'DH-1', type: 'verify', receipt: VERIFY }],
    receipts: { [runReceipt]: { task: 'DH-1', type: 'run', run: 'run-8', delivery: { outcome: 'unchanged' } } },
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
  });
  const result = await completeDelivery(f);
  assert.equal(result.outcome, 'acceptance-required');
  assert.deepEqual(f.resumed, []);
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-integrate']);
});

test('a resumed source run that still fails names its recovery and launches no integration', async () => {
  const f = fixture({
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: (runId) => ({ run: runId, verdict: 'blocked', message: 'review found a blocker' }),
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /resumed source run run-8/);
  assert.match(result.reason, /hb deliver DH-1 again/);
  assert.deepEqual(f.calls, []);
});

test('an integration past its update intent is resumed, not launched or pushed again', async () => {
  const f = fixture({
    stage: 'VERIFY', admission: null,
    journals: [{ j: { task: 'DH-1', phase: 'pushed', run: 'int-1', launch: 'l1', integration: 'main' } }],
    resume: (runId) => ({ run: runId, verdict: 'passed', recorded: { status: 'ACCEPTANCE', candidate: INTEGRATED, checks: ['test 0'] } }),
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'acceptance-required');
  assert.deepEqual(f.resumed, ['int-1']);
  assert.deepEqual(f.calls, []);
});

test('an unbound launch intent is bound once and then resumed', async () => {
  const f = fixture({
    stage: 'VERIFY',
    journals: [{ j: { task: 'DH-1', phase: 'launching', launch: 'l1', integration: 'main' } }],
    recover: () => ({ run: 'int-2' }),
    resume: (runId) => ({ run: runId, verdict: 'passed', recorded: { status: 'ACCEPTANCE', candidate: INTEGRATED } }),
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'acceptance-required');
  assert.deepEqual(f.recovered, ['l1']);
  assert.deepEqual(f.resumed, ['int-2']);
  assert.deepEqual(f.calls, []);
});

test('an ambiguous launch intent stops with the exact recovery command', async () => {
  const f = fixture({ stage: 'VERIFY', journals: [{ j: { task: 'DH-1', phase: 'launching', launch: 'l1', actor: 'claude:starter', integration: 'main' } }] });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /hb run --recover-launch l1 --as claude:starter/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('two unfinished integrations stop with both identities and launch nothing', async () => {
  const f = fixture({
    stage: 'VERIFY',
    journals: [
      { j: { task: 'DH-1', phase: 'checked', run: 'int-1', integration: 'main' } },
      { j: { task: 'DH-1', phase: 'intent', run: 'int-2', integration: 'main' } },
    ],
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /int-1, int-2/);
  assert.deepEqual(f.calls, []);
});

test('a refused retryable integration is resumed once, and its refusal names the journal recovery', async () => {
  const f = fixture({
    stage: 'VERIFY',
    journals: [{ j: { task: 'DH-1', phase: 'refused', run: 'int-3', launch: 'l3', integration: 'main', refusal: { code: 'check-failed', kind: 'retry', from: 'checked' } } }],
    resume: () => { throw new Error('integrate refused [check-failed]: check test exited 1; journal .harness/integration/int-3.json'); },
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /check-failed/);
  assert.match(result.reason, /journal/);
  assert.deepEqual(f.resumed, ['int-3']);
  assert.deepEqual(f.calls, []);
});

// DH-2875: the repair of the main branch moved the target of the refused landing.
test('a landing whose target moved is started again in the same call', async () => {
  const moved = () => { throw Object.assign(new Error('integrate refused [target-moved]: origin\'s main is at b, not the pinned a; journal int-3.json'), { code: 'target-moved' }); };
  const refused = (extra) => {
    const f = fixture({ stage: 'VERIFY', resume: moved, ...extra,
      journals: [{ j: { task: 'DH-1', phase: 'refused', run: 'int-3', launch: 'l3', integration: 'main', refusal: { code: 'check-failed', kind: 'retry', from: 'checked' } } }] });
    f.said = [];
    f.deps.saySource = (line) => f.said.push(line);
    return f;
  };
  // One call lands under a typed admission as under the automatic one.
  for (const extra of [{}, { admission: null, status: { admission: 'auto', parallelMax: 2 } }]) {
    const f = refused(extra);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'acceptance-required', result.reason);
    assert.deepEqual([f.resumed, f.calls], [['int-3'], ['hornbook-integrate']]);
    assert.deepEqual(f.said, ['hb: main moved since landing int-3 started, so that landing is over; starting a fresh landing of DH-1']);
  }
  // A declared admission that is missing ends the call with the request for one, as for any new landing.
  const asks = refused({ admission: null });
  const asked = await deliver(asks.project, 'DH-1', 'codex:worker', asks.deps);
  assert.equal(asked.outcome, 'blocked');
  assert.match(asked.reason, /new hornbook-integrate launch needs --admission/);
  assert.deepEqual(asks.calls, []);
  // A target that moves again ends the call: one fresh landing, not a loop.
  const twice = refused();
  let launches = 0;
  twice.deps.launch = async () => { launches++; return moved(); };
  await assert.rejects(deliver(twice.project, 'DH-1', 'codex:worker', twice.deps), { code: 'target-moved' });
  assert.deepEqual([launches, twice.resumed], [1, ['int-3']]);
  // Every other refusal still stops: a landing that started on an older release starts nothing here.
  const older = refused({ resume: () => { throw Object.assign(new Error('integrate refused [release-changed]: r2, not r1; journal int-3.json'), { code: 'release-changed' }); } });
  const stopped = await deliver(older.project, 'DH-1', 'codex:worker', older.deps);
  assert.equal(stopped.outcome, 'blocked');
  assert.match(stopped.reason, /release-changed/);
  assert.deepEqual(older.calls, []);
});

test('a finally refused integration does not block the next launch', async () => {
  const f = fixture({
    stage: 'VERIFY',
    journals: [{ j: { task: 'DH-1', phase: 'refused', run: 'int-0', launch: 'l0', integration: 'main', refusal: { code: 'target-moved', kind: 'final' } } }],
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'acceptance-required');
  assert.deepEqual(f.calls, ['hornbook-integrate']);
});

test('a host result without an acceptance stage is blocked', async () => {
  const f = fixture({ finalStage: 'VERIFY' });
  assert.equal((await completeDelivery(f)).outcome, 'blocked');
});

test('an ambiguous integration or active source run stops before launching', async () => {
  for (const config of [
    { journals: [{ j: { task: 'DH-1', phase: 'launching', launch: 'unknown' } }] },
    { active: [{ id: 'run1', status: 'running', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' }] },
  ]) {
    const f = fixture(config);
    assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
    assert.deepEqual(f.calls, []);
  }
});

test('a paused task stops', async () => {
  const f = fixture();
  const task = f.deps.task;
  f.deps.task = (...args) => {
    const result = task(...args);
    if (args[1][0] === 'status') result.condition = 'PAUSED';
    return result;
  };
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, []);
});

test('concurrent delivery attempts launch once and release the lock', async () => {
  const f = fixture();
  const launch = f.deps.launch;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let proceed;
  const barrier = new Promise((resolve) => { proceed = resolve; });
  f.deps.launch = async (...args) => {
    if (args[1] === 'hornbook-task') { entered(); await barrier; }
    return launch(...args);
  };
  const first = deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  await started;
  const second = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(second.outcome, 'blocked');
  assert.match(second.reason, new RegExp(`held by process ${process.pid} on .* for task DH-1; inspect it with hb task status DH-1 --json`));
  assert.deepEqual(f.calls, []);
  proceed();
  assert.equal((await first).outcome, 'admission-required');
  assert.deepEqual(f.calls, ['hornbook-task']);
  f.deps.admission = 'fresh integration decision';
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'acceptance-required');
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-integrate']);
  const next = fixture();
  assert.equal((await completeDelivery(next, f.project)).outcome, 'acceptance-required');
});

test('delivery releases its lock when a launch throws', async () => {
  const f = fixture();
  f.deps.launch = async () => { throw new Error('launch failed'); };
  await assert.rejects(deliver(f.project, 'DH-1', 'codex:worker', f.deps), /launch failed/);
  const retry = fixture();
  assert.equal((await completeDelivery(retry, f.project)).outcome, 'acceptance-required');
});

// The locks live in the Git common directory, so linked worktrees share them. A build holds only its task's lock (DH-693)
// once Archon has named its run; until then it holds the project-wide lock too, also under a typed admission (DH-925).
test('from a linked worktree, a task being built is not delivered twice, and another task builds beside it', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'process-deliver-'));
  const git = (...args) => {
    const result = spawnSync('git', ['-C', project, ...args], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'initial');
  const linked = path.join(TEST_TMP, 'delivery-linked');
  git('worktree', 'add', '--detach', linked, 'HEAD');
  const worker = path.join(project, 'worker.mjs');
  const moduleUrl = new URL('../src/deliver.mjs', import.meta.url).href;
  fs.writeFileSync(worker, `
    import { deliver } from ${JSON.stringify(moduleUrl)};
    const task = (_p, args) => args[0] === 'show'
      ? { ledger: 'l', version: 'v', meta: { coordinator: 'codex:worker' } }
      : args[0] === 'history'
        ? { ledger: 'l', history: [] }
        : { ledger: 'l', version: 'v', stage: 'IMPLEMENTING', claim: { actor: { id: 'codex:worker' } }, open: {}, children: [] };
    // Each wait is registered before the event that answers it is sent, so no message arrives unheard.
    const next = () => new Promise((resolve) => process.once('message', resolve));
    const launch = async (_project, _workflow, _message, options) => {
      const name = next();
      process.send({ event: 'launch' });
      await name;
      const proceed = next();
      options.onNamed('run');
      process.send({ event: 'named' });
      await proceed;
      return { verdict: 'blocked' };
    };
    const result = await deliver(process.argv[2], process.argv[3], 'codex:worker', {
      task, launch, runs: () => ({ runs: [], total: 0 }), readJournals: () => [],
      admission: 'coordinator admission', recordAdmission: () => {}, sayAdmission: () => {}
    });
    process.send({ event: 'result', result }, () => process.disconnect());
  `);
  const children = [];
  const start = (root, id) => {
    const child = fork(worker, [root, id], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
    const exited = new Promise((resolve) => {
      child.once('exit', resolve);
      child.once('error', resolve);
    });
    children.push({ child, exited });
    return child;
  };
  const receive = (child) => new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`worker exited before message: ${code}`)));
  });
  const first = start(project, 'DH-1');
  let second;
  try {
    assert.equal((await receive(first)).event, 'launch');
    const sameResult = await receive(start(linked, 'DH-1'));
    assert.equal(sameResult.event, 'result');
    assert.equal(sameResult.result.outcome, 'blocked');
    assert.match(sameResult.result.reason, /held by process \d+ on .* for task DH-1; inspect it with hb task status DH-1 --json/);
    // Another task started before the first build names its run is refused with the lock-held outcome, and launches nothing.
    const early = await receive(start(linked, 'DH-2'));
    assert.equal(early.event, 'result');
    assert.equal(early.result.outcome, 'blocked');
    assert.match(early.result.reason, /held by process \d+ on .* for task DH-1; inspect it with hb task status DH-1 --json/);
    const named = receive(first);
    first.send('name');
    assert.equal((await named).event, 'named');
    // The same delivery started after the run is named launches its own build beside the first.
    second = start(linked, 'DH-2');
    assert.equal((await receive(second)).event, 'launch');
    const secondNamed = receive(second);
    second.send('name');
    assert.equal((await secondNamed).event, 'named');
    for (const child of [second, first]) {
      const ended = receive(child);
      child.send('continue');
      assert.equal((await ended).result.outcome, 'blocked');
    }
    await Promise.all(children.map(({ exited }) => exited));
  } finally {
    await Promise.all(children.map(async ({ child, exited }) => {
      if (child.exitCode === null && child.signalCode === null) await endTree(child, { graceMs: 0 });
      await exited;
    }));
  }
});

test('different projects can deliver concurrently', async () => {
  const firstProject = fixture();
  const secondProject = fixture();
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  const launch = firstProject.deps.launch;
  firstProject.deps.launch = async (...args) => {
    if (args[1] === 'hornbook-task') { entered(); await barrier; }
    return launch(...args);
  };
  const first = deliver(firstProject.project, 'DH-1', 'codex:worker', firstProject.deps);
  try {
    await started;
    const second = await deliver(secondProject.project, 'DH-2', 'codex:worker', secondProject.deps);
    assert.equal(second.outcome, 'admission-required');
  } finally {
    release();
    await first;
  }
});

// The lock file and the metadata a test gives it; each lock case runs against a fresh fixture.
const lockAt = (f, body, kind = 'project') => {
  const dir = path.join(f.project, '.git', 'hb');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, kind === 'task' ? 'delivery-DH-1.lock' : 'delivery.lock');
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  fs.writeFileSync(file, text);
  return { file, text };
};
const holder = (overrides = {}) => ({ host: os.hostname(), pid: DEAD_PID, started: '2026-01-01T00:00:00.000Z', task: 'DH-9', ...overrides });

const BOOT = '11111111-1111-1111-1111-111111111111';
const NS = 'pid:[4026531836]';
const TIME_NS = 'time:[4026531834]';
const ownProof = (over = {}) => ({ platform: 'linux', state: 'live', identity: `linux:${BOOT}:200`, pidNamespace: NS, timeNamespace: TIME_NS, ...over });
const provenHolder = (over = {}) => holder({ identityVersion: 2, identity: `linux:${BOOT}:100`, pidNamespace: NS, timeNamespace: TIME_NS, ...over });
// This process's real namespace labels, as the real reader records them; a kernel without time namespaces has no link.
const realLink = (name) => { try { return fs.readlinkSync(`/proc/self/ns/${name}`); } catch { return name === 'time' ? 'none' : null; } };
const safeAdvice = (result) => {
  assert.match(result.nextAction, /inspect .*hb task status .*preserve .*coordinator.*retry/);
  assert.doesNotMatch(`${result.reason} ${result.nextAction}`, /end it yourself|remove .*by hand|\brm\s|\bkill\s/i);
};
// A matching live identity is a delivery that is really running: wait for it or inspect it, never escalate.
const waitAdvice = (result, task = 'DH-9', as = 'codex:worker') => {
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, new RegExp(`inspect it with hb task status ${task} --json$`));
  assert.equal(result.nextAction, `wait for that delivery to finish, or inspect it with hb task status ${task} --json; then run hb deliver DH-1 --as ${as} again`);
  assert.doesNotMatch(`${result.reason} ${result.nextAction}`, /coordinator|escalat|end it yourself|remove .*by hand|\brm\s|\bkill\s/i);
};

for (const kind of ['project', 'task']) {
  test(`${kind} lock recovers a proven occupied PID replacement without signalling it`, async () => {
    const f = fixture();
    const { file } = lockAt(f, provenHolder({ pid: process.pid }), kind);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, readLockProcess: () => ownProof() });
    assert.equal(result.outcome, 'admission-required');
    assert.deepEqual(f.calls, ['hornbook-task']);
    assert.equal(fs.existsSync(file), false);
  });
  // Another user's or a not dumpable process hides its own namespace link; the reader's /proc identity still proves it.
  test(`${kind} lock recovers a replaced PID whose own namespace link cannot be read`, async () => {
    for (const hidden of [null, undefined]) {
      const f = fixture();
      const { file } = lockAt(f, provenHolder(), kind);
      const result = await deliver(f.project, 'DH-1', 'codex:worker', {
        ...f.deps, readLockProcess: (pid) => pid === process.pid ? ownProof() : ownProof({ pidNamespace: hidden }),
      });
      assert.equal(result.outcome, 'admission-required');
      assert.equal(fs.existsSync(file), false);
      assert.deepEqual(f.calls, ['hornbook-task']);
    }
  });
  test(`${kind} lock recovers a replaced PID of a real process through the real reader even when its namespace link is denied`, { skip: process.platform !== 'linux' }, async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true }); // owned, bounded, never signalled by delivery
    const real = fs.readlinkSync;
    try {
      const f = fixture();
      const [, boot] = processStart(process.pid).split(':');
      const { file } = lockAt(f, provenHolder({ pid: child.pid, identity: `linux:${boot}:1`, pidNamespace: real('/proc/self/ns/pid'), timeNamespace: realLink('time') }), kind);
      fs.readlinkSync = (target, ...rest) => {
        if (String(target) === `/proc/${child.pid}/ns/pid`) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return real.call(fs, target, ...rest);
      };
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(result.outcome, 'admission-required');
      assert.equal(fs.existsSync(file), false);
      assert.deepEqual(f.calls, ['hornbook-task']);
      assert.equal(child.exitCode, null, 'the replacement process was not signalled');
      assert.doesNotThrow(() => process.kill(child.pid, 0));
    } finally {
      fs.readlinkSync = real;
      // The exit event only arrives when the event loop turns; wait for it so the process-leak guard sees the child gone.
      const exited = new Promise((resolve) => child.once('exit', resolve));
      if (child.kill()) await exited;
    }
  });
  test(`${kind} lock names the running delivery and advises waiting when the identity matches`, async () => {
    const f = fixture();
    const { file, text } = lockAt(f, provenHolder({ pid: process.pid, identity: ownProof().identity }), kind);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, readLockProcess: () => ownProof() });
    waitAdvice(result);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(f.calls, []);
  });
  test(`${kind} lock recovers validated new and legacy ESRCH holders`, async () => {
    for (const prior of [provenHolder(), holder()]) {
      const f = fixture();
      const { file } = lockAt(f, prior, kind);
      const result = await deliver(f.project, 'DH-1', 'codex:worker', {
        ...f.deps, readLockProcess: (pid) => pid === process.pid ? ownProof() : { platform: 'linux', state: 'dead', identity: null, pidNamespace: null },
      });
      assert.equal(result.outcome, 'admission-required');
      assert.equal(fs.existsSync(file), false);
      assert.deepEqual(f.calls, ['hornbook-task']);
    }
  });
  // The kernel has no time namespaces on both sides: there is no boot-time offset, so the rest of the proof decides.
  test(`${kind} lock recovers when neither side has a time namespace`, async () => {
    for (const live of [ownProof({ timeNamespace: 'none', state: 'dead' }), ownProof({ timeNamespace: 'none' })]) {
      const f = fixture();
      const { file } = lockAt(f, provenHolder({ timeNamespace: 'none' }), kind);
      const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, readLockProcess: (pid) => pid === process.pid ? ownProof({ timeNamespace: 'none' }) : live });
      assert.equal(result.outcome, 'admission-required');
      assert.equal(fs.existsSync(file), false);
      assert.deepEqual(f.calls, ['hornbook-task']);
    }
  });
  test(`${kind} lock keeps a live legacy holder, which cannot be told from a reused PID`, async () => {
    const f = fixture();
    const { file, text } = lockAt(f, holder({ pid: process.pid }), kind);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.match(result.reason, new RegExp(`held by process ${process.pid} on .* for task DH-9; inspect it with hb task status DH-9 --json`));
    safeAdvice(result);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(f.calls, []);
  });
  test(`${kind} lock preserves matching, partial, foreign and inconclusive proof`, async () => {
    const cases = [
      [provenHolder({ identity: null }), ownProof({ state: 'dead' })],
      [provenHolder({ identity: `linux:${BOOT}:0100` }), ownProof({ state: 'dead' })],
      [provenHolder({ pidNamespace: null }), ownProof({ state: 'dead' })],
      // Only version 2 is proof: version 1 (0.12.162 and 0.12.163 wrote it) and any other value stay blocked, dead holder or not.
      [provenHolder({ identityVersion: 1 }), ownProof({ state: 'dead' })],
      [provenHolder({ identityVersion: 3 }), ownProof({ state: 'dead' })],
      [provenHolder({ identityVersion: '2' }), ownProof({ state: 'dead' })],
      [provenHolder({ identityVersion: undefined }), ownProof({ state: 'dead' })],
      [provenHolder({ pidNamespace: 'pid:[999]' }), ownProof({ state: 'dead' })],
      // The time namespace is part of the proof: missing, malformed or different never recovers, dead or alive.
      [provenHolder({ timeNamespace: undefined }), ownProof({ state: 'dead' })],
      [provenHolder({ timeNamespace: null }), ownProof({ state: 'dead' })],
      [provenHolder({ timeNamespace: 'time:[0]' }), ownProof({ state: 'dead' })],
      [provenHolder({ timeNamespace: 'time:[4026532374]' }), ownProof({ state: 'dead' })],
      [provenHolder({ timeNamespace: 'none' }), ownProof({ state: 'dead' })],
      [provenHolder({ timeNamespace: 'time:[4026532374]' }), ownProof()],
      [provenHolder({ timeNamespace: undefined }), ownProof()],
      [provenHolder({ identity: 'linux:22222222-2222-2222-2222-222222222222:100' }), ownProof({ state: 'dead' })],
      [provenHolder({ host: 'another-host' }), ownProof({ state: 'dead' })],
      [provenHolder(), ownProof({ state: 'unknown' })],
      [provenHolder(), ownProof({ identity: null })],
      [provenHolder(), ownProof({ identity: 'not-kernel-proof' })],
      [provenHolder(), ownProof({ platform: 'win32' })],
      [provenHolder(), ownProof({ identity: 'linux:22222222-2222-2222-2222-222222222222:200' })],
    ];
    for (const [held, live] of cases) {
      const f = fixture();
      const { file, text } = lockAt(f, held, kind);
      const result = await deliver(f.project, 'DH-1', 'codex:worker', {
        ...f.deps, readLockProcess: (pid) => pid === process.pid ? ownProof() : live,
      });
      assert.equal(result.outcome, 'blocked', JSON.stringify(held));
      safeAdvice(result);
      assert.equal(fs.readFileSync(file, 'utf8'), text);
      assert.deepEqual(f.calls, []);
    }
  });
  test(`${kind} new-format lock never downgrades to non-Linux legacy ESRCH recovery`, async () => {
    const f = fixture();
    const { file, text } = lockAt(f, provenHolder(), kind);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', {
      ...f.deps, readLockProcess: (pid) => pid === process.pid ? { platform: 'win32', state: 'live', identity: '2026-12-07T12:34:56.1234567Z' } : { platform: 'win32', state: 'dead' },
    });
    assert.equal(result.outcome, 'blocked');
    safeAdvice(result);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(f.calls, []);
  });
test(`${kind} lock preserves an existing takeover marker and names inspection`, async () => {
    const f = fixture();
    const { file, text } = lockAt(f, provenHolder(), kind);
    const claim = `${file}.${DEAD_PID}.takeover`;
    const marker = JSON.stringify({ pid: DEAD_PID, task: 'DH-8' });
    fs.writeFileSync(claim, marker);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', {
      ...f.deps, readLockProcess: (pid) => ownProof({ state: pid === process.pid ? 'live' : 'dead' }),
    });
    assert.equal(result.outcome, 'blocked');
    safeAdvice(result);
    assert.ok(result.nextAction.includes(claim));
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.equal(fs.readFileSync(claim, 'utf8'), marker);
    assert.deepEqual(f.calls, []);
  });
  test(`${kind} takeover rechecks the inspected bytes and preserves a successor`, async () => {
    const f = fixture();
    const { file } = lockAt(f, provenHolder(), kind);
    const next = JSON.stringify(holder({ pid: process.pid, task: 'DH-8' }));
    const result = await deliver(f.project, 'DH-1', 'codex:worker', {
      ...f.deps,
      readLockProcess: (pid) => {
        if (pid !== process.pid) { fs.writeFileSync(file, next); return ownProof({ state: 'dead' }); }
        return ownProof();
      },
    });
    assert.equal(result.outcome, 'blocked');
    assert.equal(fs.readFileSync(file, 'utf8'), next);
    assert.deepEqual(f.calls, []);
  });
}
test('new delivery records keep kernel proof separate from the informational timestamp', async () => {
  const f = fixture();
  const original = f.deps.task;
  let records;
  f.deps.task = (...args) => {
    records ??= ['delivery.lock', 'delivery-DH-1.lock'].map((file) => JSON.parse(fs.readFileSync(path.join(f.project, '.git/hb', file), 'utf8')));
    return original(...args);
  };
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'admission-required');
  const macIdentity = process.platform === 'darwin' && lockProcess(process.pid).identity;
  for (const record of records) {
    assert.equal(record.pid, process.pid);
    assert.equal(typeof record.started, 'string');
    if (process.platform === 'linux') {
      assert.equal(record.identityVersion, 2);
      assert.equal(record.identity, processStart(process.pid));
      assert.equal(record.pidNamespace, fs.readlinkSync('/proc/self/ns/pid'));
      assert.equal(record.timeNamespace, realLink('time'));
      assert.notEqual(record.started, record.identity);
    } else if (process.platform === 'darwin') {
      assert.equal(record.identityVersion, 2);
      assert.match(record.identity, /^darwin:[1-9]\d*$/);
      assert.equal(record.identity, macIdentity);
      assert.notEqual(record.started, record.identity);
    } else if (process.platform === 'win32') {
      assert.equal(record.identityVersion, 2);
      assert.equal(record.platform, 'win32');
      assert.equal(record.identity, processStart(process.pid));
    } else assert.equal(record.identityVersion, undefined);
  }
});
test('unreadable own Linux proof refuses before publishing either lock', async () => {
  for (const proof of [ownProof({ identity: null }), ownProof({ pidNamespace: null }), ownProof({ identity: 'not-kernel-proof' }), ownProof({ pidNamespace: 'pid:[0]' }), ownProof({ timeNamespace: null }), ownProof({ timeNamespace: undefined }), ownProof({ timeNamespace: 'time:[0]' }), ownProof({ state: 'unknown' })]) {
    const f = fixture();
    const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, readLockProcess: () => proof });
    assert.equal(result.outcome, 'blocked');
    safeAdvice(result);
    assert.equal(fs.existsSync(path.join(f.project, '.git/hb/delivery.lock')), false);
    assert.equal(fs.existsSync(path.join(f.project, '.git/hb/delivery-DH-1.lock')), false);
    assert.deepEqual(f.calls, []);
  }
});
// Another PID namespace's /proc numbers processes differently from this process's kill(): a PID read there could name a
// process that is not the holder, so a reader whose /proc is not its own namespace's view proves nothing.
test('a reader whose /proc is not its own PID namespace view refuses before publishing either lock', { skip: process.platform !== 'linux' }, async () => {
  const real = fs.readFileSync;
  try {
    for (const status of [`NStgid:\t${process.pid}\t${process.pid}\n`, `NStgid:\t4242\t${process.pid}\n`, `NStgid:\t${process.pid + 1}\n`, 'NStgid:\n', 'Name:\tnode\n']) {
      fs.readFileSync = (target, ...rest) => String(target) === '/proc/self/status' ? status : real.call(fs, target, ...rest);
      const f = fixture();
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(result.outcome, 'blocked', status);
      assert.match(result.reason, /cannot establish its own process identity and namespaces/);
      safeAdvice(result);
      assert.equal(fs.existsSync(path.join(f.project, '.git/hb/delivery.lock')), false);
      assert.equal(fs.existsSync(path.join(f.project, '.git/hb/delivery-DH-1.lock')), false);
      assert.deepEqual(f.calls, []);
    }
  } finally { fs.readFileSync = real; }
});

// A holder in its own time namespace counts start ticks with a boot-time offset, so from outside its identity reads
// differently and a delivery that is still running looks like a replaced process (reproduced with unshare -T --boottime).
const timeNamespaces = process.platform === 'linux' && spawnSync('unshare', ['-Urf', '-T', 'true'], { stdio: 'ignore', timeout: 10_000, windowsHide: true }).status === 0;
test('both locks keep a live delivery that runs in another time namespace', { skip: !timeNamespaces }, async () => {
  const script = `import fs from 'node:fs';
import { processStart } from ${JSON.stringify(new URL('../src/retrospect.mjs', import.meta.url).href)};
console.log(JSON.stringify({ pid: process.pid, identity: processStart(process.pid), time: fs.readlinkSync('/proc/self/ns/time') }));
process.stdin.resume().on('end', () => process.exit());
setTimeout(() => process.exit(), 30000);`; // owned and bounded: ends when its stdin closes or after 30 seconds
  const child = spawn('unshare', ['-Urf', '-T', '--boottime', '1000000', process.execPath, '--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    const held = JSON.parse(await new Promise((resolve) => child.stdout.once('data', resolve)));
    assert.notEqual(held.time, realLink('time'));
    assert.notEqual(processStart(held.pid), held.identity, 'from outside the same process reads another identity');
    for (const kind of ['project', 'task']) {
      const f = fixture();
      const { file, text } = lockAt(f, provenHolder({ pid: held.pid, identity: held.identity, pidNamespace: realLink('pid'), timeNamespace: held.time }), kind);
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(result.outcome, 'blocked');
      assert.match(result.reason, /another boot, PID namespace or time namespace/);
      safeAdvice(result);
      assert.equal(fs.readFileSync(file, 'utf8'), text);
      assert.deepEqual(f.calls, []);
    }
    assert.doesNotThrow(() => process.kill(held.pid, 0), 'the delivery was not signalled');
  } finally {
    child.stdin.end();
    await exited;
  }
});

test('an unreadable project lock refuses with safe inspection advice and remains untouched', async () => {
  const f = fixture();
  const { file, text } = lockAt(f, 'prior owner');
  const result = await deliver(f.project, 'DH-2', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /is unreadable/);
  assert.match(result.nextAction, /preserve .*takeover marker.*coordinator.*retry/);
  assert.doesNotMatch(`${result.reason} ${result.nextAction}`, /hb task status|end it yourself|remove .*by hand|\brm\s|\bkill\s/i);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(f.calls, []);
});

test('an older lock without a host name is never taken over', async () => {
  const f = fixture();
  const { file, text } = lockAt(f, `pid ${process.pid}\n`);
  const result = await deliver(f.project, 'DH-2', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /records no host name \(the older format\)/);
  safeAdvice(result);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(f.calls, []);
});

test('a lock without a readable pid refuses with safe inspection advice', async () => {
  for (const held of [{ host: os.hostname(), task: 'DH-9' }, { host: os.hostname(), pid: '123', task: 'DH-9' }]) {
    const f = fixture();
    const { file, text } = lockAt(f, held);
    const result = await deliver(f.project, 'DH-2', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.match(result.reason, /records no readable process id/);
    safeAdvice(result);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(f.calls, []);
  }
});

test('a lock from another host refuses with safe inspection advice and is kept', async () => {
  const f = fixture();
  const { file, text } = lockAt(f, holder({ host: 'another-host', pid: process.pid }));
  const result = await deliver(f.project, 'DH-2', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /belongs to host another-host/);
  safeAdvice(result);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(f.calls, []);
});

test('a live local holder refuses with its pid, task and inspection command', async () => {
  const f = fixture();
  const { file, text } = lockAt(f, holder({ pid: process.pid }));
  const result = await deliver(f.project, 'DH-2', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, new RegExp(`held by process ${process.pid} on .* for task DH-9; inspect it with hb task status DH-9 --json`));
  safeAdvice(result);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(f.calls, []);
});

test('an indeterminate holder is refused rather than taken over', async () => {
  const f = fixture();
  const pid = 42424242;
  const { file, text } = lockAt(f, holder({ pid }));
  const real = process.kill;
  process.kill = (target, signal) => {
    if (target === pid) throw Object.assign(new Error('kill EINVAL'), { code: 'EINVAL' });
    return real.call(process, target, signal);
  };
  try {
    const result = await deliver(f.project, 'DH-2', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.match(result.reason, new RegExp(`cannot determine whether delivery process ${pid} on .* still exists`));
    safeAdvice(result);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(f.calls, []);
  } finally { process.kill = real; }
});

test('a lock left by a dead local process is taken over once with one line naming it', async () => {
  const f = fixture();
  const prior = holder();
  const { file } = lockAt(f, prior);
  const lines = [];
  const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, sayLock: (line) => lines.push(line) });
  assert.equal(result.outcome, 'admission-required');
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith(`hb: took over the delivery lock from process ${DEAD_PID} on host ${os.hostname()} for task DH-9 (started 2026-01-01T00:00:00.000Z); continuing delivery`), lines[0]);
  assert.ok(!lines[0].includes('\n'), 'the notice is one line');
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(`${file}.${process.pid}.stale`), false);
  assert.equal(fs.existsSync(`${file}.${DEAD_PID}.takeover`), false);
  assert.deepEqual(f.calls, ['hornbook-task']);
});

// The task's lock is taken first, so its notice carries no "continuing delivery" claim: the project lock may still refuse.
test('a stale lock of the delivery\'s own task is taken over once with one line naming it', async () => {
  const f = fixture();
  const { file } = lockAt(f, holder(), 'task');
  const lines = [];
  const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, sayLock: (line) => lines.push(line) });
  assert.equal(result.outcome, 'admission-required');
  assert.deepEqual(lines, [`hb: took over the delivery lock of task DH-1 from process ${DEAD_PID} on host ${os.hostname()} for task DH-9 (started 2026-01-01T00:00:00.000Z)`]);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(f.calls, ['hornbook-task']);
});

test('the task lock takeover is named once even when the project lock then refuses', async () => {
  const f = fixture();
  lockAt(f, holder(), 'task');
  const { file, text } = lockAt(f, holder({ pid: process.pid }));
  const lines = [];
  const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, sayLock: (line) => lines.push(line) });
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, new RegExp(`held by process ${process.pid} on .* for task DH-9`));
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /continuing delivery/);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.equal(fs.existsSync(path.join(f.project, '.git/hb/delivery-DH-1.lock')), false);
  assert.deepEqual(f.calls, []);
});

test('a takeover completed between reading a dead lock and renaming is never stolen', async () => {
  const f = fixture();
  const { file } = lockAt(f, holder());
  const fresh = holder({ pid: process.pid, task: 'DH-B', started: '2026-01-01T00:00:01.000Z' });
  const lines = [];
  const result = await deliver(f.project, 'DH-1', 'codex:worker', {
    ...f.deps,
    sayLock: (line) => lines.push(line),
    // Another delivery finishes its own takeover inside this process's read-to-rename window.
    beforeTakeover: () => {
      fs.rmSync(file);
      fs.writeFileSync(file, JSON.stringify(fresh));
    },
  });
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, new RegExp(`held by process ${process.pid} on .* for task DH-B`));
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(fresh), 'the live lock the other delivery installed is kept');
  assert.deepEqual(lines, [], 'no takeover is announced');
  assert.deepEqual(f.calls, []);
});

test('a dead lock claimed by another takeover refuses without stealing it', async () => {
  const f = fixture();
  const { file, text } = lockAt(f, holder());
  const claim = `${file}.${DEAD_PID}.takeover`;
  fs.writeFileSync(claim, JSON.stringify({ pid: process.pid, task: 'DH-8' }));
  const result = await deliver(f.project, 'DH-2', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, new RegExp(`another delivery \\(process ${process.pid}\\) is taking over the stale delivery lock .* for task DH-9`));
  assert.ok(result.nextAction.includes(claim), result.nextAction);
  safeAdvice(result);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the dead lock is not renamed');
  assert.deepEqual(f.calls, []);
});

test('a delivery releases only the lock it wrote', async () => {
  const f = fixture();
  const file = path.join(f.project, '.git', 'hb', 'delivery.lock');
  const foreign = JSON.stringify(holder({ pid: process.pid, task: 'DH-B', started: '2026-01-01T00:00:01.000Z' }));
  const task = f.deps.task;
  f.deps.task = (...args) => {
    const result = task(...args);
    fs.writeFileSync(file, foreign);
    return result;
  };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'admission-required');
  assert.equal(fs.readFileSync(file, 'utf8'), foreign, 'a lock this process did not write is kept');
});

test('two deliveries racing for a dead lock take over once', async () => {
  const f = fixture();
  lockAt(f, holder());
  const launch = f.deps.launch;
  let entered;
  const startedRun = new Promise((resolve) => { entered = resolve; });
  let proceed;
  const barrier = new Promise((resolve) => { proceed = resolve; });
  f.deps.launch = async (...args) => {
    if (args[1] === 'hornbook-task') { entered(); await barrier; }
    return launch(...args);
  };
  const lines = [];
  const deps = { ...f.deps, sayLock: (line) => lines.push(line) };
  const first = deliver(f.project, 'DH-1', 'codex:worker', deps);
  await startedRun;
  const second = await deliver(f.project, 'DH-1', 'codex:worker', deps);
  assert.equal(second.outcome, 'blocked');
  assert.match(second.reason, new RegExp(`held by process ${process.pid} on .* for task DH-1`));
  if (process.platform === 'linux') waitAdvice(second, 'DH-1'); // the winner's new record matches its own live identity
  assert.equal(lines.length, 1, 'only the winning process names the takeover');
  proceed();
  assert.equal((await first).outcome, 'admission-required');
});

test('missing Git identity refuses before a launch', async () => {
  const f = fixture();
  const missing = fs.mkdtempSync(path.join(TEST_TMP, 'no-git-'));
  await assert.rejects(deliver(missing, 'DH-1', 'codex:worker', f.deps), /Git common directory/);
  assert.deepEqual(f.calls, []);
});

test('delivery launch lines keep only the named task, in journal order, past a partial line', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'delivery-lines-'));
  fs.mkdirSync(path.join(project, '.harness'));
  const lines = [
    { run: 'old', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1' } },
    { run: 'other', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-2', branch: 'hb/hornbook-task-2' } },
    { run: 'groom', workflow: 'hornbook-groom' },
    { run: 'manual', workflow: 'hornbook-task' },
    { run: 'old', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1' } },
    { run: 'new', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-3' } },
  ];
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n{partial`);
  assert.deepEqual(deliveryLines(project, 'DH-1').map((r) => r.run), ['old', 'new']);
  assert.deepEqual(deliveryLines(project, 'DH-3'), []);
});

test('the journal retains intent through a crash and binds only its correlated run', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'delivery-intent-'));
  fs.mkdirSync(path.join(project, '.harness'));
  const intent = { workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-123' } };
  writeDeliveryLine(project, intent);
  assert.deepEqual(deliveryLines(project, 'DH-1'), [intent]);
  // A crash after spawn and before the ID is bound leaves the same unresolved intent.
  assert.equal(deliveryLines(project, 'DH-1')[0].run, undefined);
  writeDeliveryLine(project, { ...intent, run: 'run-1' });
  assert.deepEqual(deliveryLines(project, 'DH-1').map((r) => r.run), ['run-1']);
});

test('a complete inventory above one thousand allows a fresh task', async () => {
  const f = fixture();
  const filler = Array.from({ length: 1001 }, (_, i) => ({ id: 'other-' + i, workflow_name: 'other', status: 'completed' }));
  f.deps.runs = (_project, args) => ({ total: filler.length, runs: filler.slice(0, Number(args.at(-1))) });
  assert.equal((await completeDelivery(f)).outcome, 'acceptance-required');
});

test('an incomplete or fallback inventory never authorizes launch', async () => {
  for (const inventory of [{ runs: [], total: 2 }, { runs: [], total: 0, scopeFallback: true }, { runs: [] }]) {
    const f = fixture();
    f.deps.runs = () => inventory;
    await assert.rejects(deliver(f.project, 'DH-1', 'codex:worker', f.deps), /inventory/);
    assert.deepEqual(f.calls, []);
  }
});

test('a fallback inventory names the run that registers the project', async () => {
  const f = fixture();
  f.deps.runs = () => ({ runs: [], total: 0, scopeFallback: true });
  await assert.rejects(deliver(f.project, 'DH-1', 'codex:worker', f.deps), (e) => {
    assert.match(e.message, /inventory/);
    assert.match(e.message, /hb run hornbook-selftest --as <you>/);
    return true;
  });
  assert.deepEqual(f.calls, []);
});

test('a refused receipt remains unresolved even with a bound proof', async () => {
  const file = 'receipts/DH-1/run/refused.json';
  const f = fixture({
    deliveryRuns: [{ run: 'run-1', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1' } }],
    history: [{ type: 'run', receipt: file }], receipts: { [file]: { run: 'run-1', delivery: { outcome: 'refused' } } },
  });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, []);
});

test('a later resolved receipt allows a safe retry', async () => {
  const old = 'receipts/DH-1/run/old.json', current = 'receipts/DH-1/run/current.json';
  const f = fixture({
    deliveryRuns: [{ run: 'run-1', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1' } }],
    history: [{ type: 'run', receipt: old }, { type: 'run', receipt: current }, { type: 'verify', receipt: VERIFY }],
    receipts: { [old]: { run: 'run-1', delivery: { outcome: 'refused' } }, [current]: { run: 'run-1', verdict: 'failed', delivery: { outcome: 'unchanged' } } },
  });
  assert.equal((await completeDelivery(f)).outcome, 'acceptance-required');
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-integrate']);
});

test('checking an interrupted bound source recovers only from fully corroborated intent', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'recover-source-'));
  const art = path.join(project, 'artifacts');
  fs.mkdirSync(path.join(project, '.harness')); fs.mkdirSync(art);
  const task = 'DH-1', actor = 'codex:worker', version = 'a'.repeat(64), baseline = 'b'.repeat(40);
  const branch = 'hb/hornbook-task-987', message = 'Backlog task DH-1 (version ' + version.slice(0, 12) + '): work';
  const intent = { task, branch, actor, version, baseline, claimBaseline: baseline, release: 'rel-1', messageHash: createHash('sha256').update(message).digest('hex') };
  writeDeliveryLine(project, { workflow: 'hornbook-task', deliveryLaunch: intent });
  fs.writeFileSync(path.join(art, 'task-context.json'), JSON.stringify({ id: task, version, derived: { version } }));
  const record = { run: 'run-1', workflow: 'hornbook-task', artifacts: art, baseline,
    provenance: { run: 'run-1', workflow: 'hornbook-task', task: message, branch, baseline, claimBaseline: baseline, release: 'rel-1', criteriaSnapshot: { id: task, version: version.slice(0, 12) } } };
  const status = { version, claim: { actor: { id: actor }, baseline } };
  const listing = () => ({ total: 1, runs: [{ id: 'run-1', workflow_name: 'hornbook-task', user_message: message }] });
  assert.equal(sourceApi.recoverSourceIntent(project, record, actor, message, status, listing), true);
  assert.deepEqual(deliveryLines(project, task).map((r) => r.run), ['run-1']);
});

test('source recovery refuses ambiguous or mismatched evidence without writing proof', () => {
  for (const mismatch of ['actor', 'message', 'baseline', 'release', 'version', 'context', 'multiple', 'partial']) {
    const project = fs.mkdtempSync(path.join(TEST_TMP, 'recover-source-'));
    const art = path.join(project, 'artifacts');
    fs.mkdirSync(path.join(project, '.harness')); fs.mkdirSync(art);
    const task = 'DH-1', actor = 'codex:worker', version = 'a'.repeat(64), baseline = 'b'.repeat(40);
    const branch = 'hb/hornbook-task-987', message = 'Backlog task DH-1 (version ' + version.slice(0, 12) + '): work';
    const intent = { task, branch, actor, version, baseline, claimBaseline: baseline, release: 'rel-1', messageHash: createHash('sha256').update(message).digest('hex') };
    writeDeliveryLine(project, { workflow: 'hornbook-task', deliveryLaunch: intent });
    fs.writeFileSync(path.join(art, 'task-context.json'), JSON.stringify({ id: task, version: mismatch === 'context' ? 'bad' : version, derived: { version } }));
    const record = { run: 'run-1', workflow: 'hornbook-task', artifacts: art, baseline: mismatch === 'baseline' ? 'c'.repeat(40) : baseline,
      provenance: { run: 'run-1', workflow: 'hornbook-task', task: message, branch, baseline, claimBaseline: baseline, release: mismatch === 'release' ? 'other' : 'rel-1', criteriaSnapshot: { id: task, version: version.slice(0, 12) } } };
    const status = { version: mismatch === 'version' ? 'bad' : version, claim: { actor: { id: actor }, baseline } };
    const rows = [{ id: 'run-1', workflow_name: 'hornbook-task', user_message: mismatch === 'message' ? 'other' : message }];
    if (mismatch === 'multiple') rows.push({ ...rows[0], id: 'run-2' });
    const listing = () => ({ total: rows.length + (mismatch === 'partial' ? 1 : 0), runs: rows });
    assert.equal(sourceApi.recoverSourceIntent(project, record, mismatch === 'actor' ? 'codex:other' : actor, message, status, listing), false, mismatch);
    assert.equal(deliveryLines(project, task)[0].run, undefined, mismatch);
  }
});

test('restart at acceptance rebuilds the counted packet without another run', async () => {
  const ignored = 'receipts/DH-1/verify/ignored.json';
  const f = fixture({ stage: 'ACCEPTANCE', admission: undefined,
    history: [{ type: 'verify', receipt: VERIFY }, { type: 'verify', receipt: ignored }],
    receipts: { [ignored]: { task: 'DH-1', type: 'verify', integrated: 'wrong', checks: [] } },
  });
  const base = f.deps.task;
  f.deps.task = (...args) => { const value = base(...args); if (args[1][0] === 'status') value.ignored = [{ receipt: ignored }]; return value; };
  const first = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  const second = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(first.outcome, 'acceptance-required');
  assert.equal(first.packet.verify.receipt, VERIFY);
  assert.deepEqual(first.packet, second.packet);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('new source launch refuses unknown admission and reports another active route', async () => {
  const f = fixture({ admission: null, active: [{ id: 'other-run', status: 'running', workflow_name: 'other-workflow' }] });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /admission/i);
  assert.equal(result.activeRuns[0].id, 'other-run');
  assert.deepEqual(f.calls, []);
});

test('a known source attempt resumes without a new admission', async () => {
  const f = fixture({ admission: null, deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: { run: 'run-8', verdict: 'running', status: 'running' } });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.deepEqual(f.resumed, ['run-8']);
  assert.deepEqual(f.calls, []);
});

test('an accepted finding owed repair evidence stops delivery at VERIFY before any admission or integration (DH-883)', async () => {
  const owed = ['F1', 'F2'].map((finding) => ({ receipt: 'receipts/DH-1/20261117T000000000Z-recheck-abcd1234.json', finding, accepted: true }));
  const command = 'hb run hornbook-task --task DH-1 --as codex:worker';
  const f = fixture({ stage: 'VERIFY', status: { open: { task: [], code: [], owed } } });
  const admissions = [];
  f.deps.recordAdmission = (_project, entry) => admissions.push(entry);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  for (const e of owed) assert.ok(result.reason.includes(`${e.receipt}#${e.finding}`), result.reason);
  assert.ok(result.reason.includes(command));
  assert.ok(result.reason.includes('hb run hornbook-adjudicate --task DH-1 --subject code --as codex:worker'));
  assert.equal(result.nextAction, command);
  assert.deepEqual([f.calls, admissions], [[], []]);
  // The same task with nothing owed is admitted and integrated, so the stop above is the finding's doing.
  const clear = fixture({ stage: 'VERIFY', status: { open: { task: [], code: [], owed: [] } } });
  assert.equal((await deliver(clear.project, 'DH-1', 'codex:worker', clear.deps)).outcome, 'acceptance-required');
  assert.deepEqual(clear.calls, ['hornbook-integrate']);
});

test('a new integration also requires admission', async () => {
  const f = fixture({ stage: 'VERIFY', admission: null });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /admission/i);
  assert.deepEqual(f.calls, []);
});

test('changed inventory requires a fresh decision before integration', async () => {
  const f = fixture({ active: [{ id: 'manual-run', status: 'running', workflow_name: 'other' }] });
  const decisions = [];
  f.deps.recordAdmission = (_project, entry) => decisions.push(entry.admission);
  f.deps.runs = () => {
    const id = f.calls.includes('hornbook-task') ? 'new-manual-run' : 'manual-run';
    return { total: 1, runs: [{ id, status: 'running', workflow_name: 'other' }] };
  };
  const first = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(first.outcome, 'admission-required');
  assert.equal(first.activeRuns[0].id, 'new-manual-run');
  assert.deepEqual(f.calls, ['hornbook-task']);
  assert.deepEqual(decisions.map((d) => d.workflow), ['hornbook-task']);
  f.deps.admission = null;
  const missing = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(missing.outcome, 'blocked');
  assert.deepEqual(f.calls, ['hornbook-task']);
  f.deps.admission = 'new-manual-run reviewed; integration allowed by instruction';
  const final = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(final.outcome, 'acceptance-required');
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-integrate']);
  assert.equal(decisions[1].activeRuns[0].id, 'new-manual-run');
  assert.match(decisions[1].basis, /integration allowed/);
});

// A project the real CLI accepts before delivery runs: an installed release, its ledger and the retained host the
// command verifies. The stub task script answers show, status and history; STUB_PAUSED makes the task paused.
const TASK_STUB = `const kind = process.argv[2];
if (kind === 'show') console.log(JSON.stringify({ ledger: 'HEAD', version: 'v', meta: { coordinator: 'codex:worker', po: 'human:po', owner: 'human:owner' }, sections: { acceptance: 'criteria' } }));
else if (kind === 'history') console.log(JSON.stringify({ ledger: 'HEAD', history: process.argv.includes('*') ? [] : [{ type: 'verify', receipt: 'receipts/DH-1/verify/01.json' }] }));
else if (process.env.STUB_PAUSED) console.log(JSON.stringify({ ledger: 'HEAD', version: 'v', stage: 'IMPLEMENTING', condition: 'PAUSED', claim: { actor: { id: 'codex:worker' } }, open: { task: [], code: [] }, children: [] }));
else console.log(JSON.stringify({ ledger: 'HEAD', version: 'v', stage: process.env.STUB_DONE ? 'DONE' : 'ACCEPTANCE', claim: { actor: { id: 'codex:worker' } }, open: { task: [], code: [] }, children: [] }));
`;

function cliDeliveryProject() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-cli-'));
  const home = path.join(project, 'home');
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(path.join(rel, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(rel, 'bin/task.mjs'), TASK_STUB);
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.copyFileSync(path.join(rel, 'bin/task.mjs'), path.join(project, '.harness/bin/task.mjs'));
  const content = treeHash(rel);
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint: 'lock', skills: {}, gates: {} }));
  const receipt = 'receipts/DH-1/verify/01.json';
  fs.mkdirSync(path.join(project, path.dirname(receipt)), { recursive: true });
  fs.writeFileSync(path.join(project, receipt), JSON.stringify({ task: 'DH-1', type: 'verify', run: 'source-1', integration: 'main', integrated: 'i'.repeat(40),
    reviewedHead: 'r'.repeat(40), range: { base: 'b'.repeat(40), head: 'i'.repeat(40) }, checks: [{ name: 'test', command: 'node test', exitCode: 0 }], launch: 'l1' }));
  const builder = builderIdentity();
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint: 'lock', builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test',
    files: { '.harness/bin/task.mjs': hashFile(path.join(project, '.harness/bin/task.mjs')) }, preexisting: {}, reused: {} }));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', project, ...args], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  git('add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin/task.mjs', receipt);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'installed release');
  importHost(ROOT, builder, { HB_HOME: home });
  return { project, home };
}

const runCli = (f, args, extraEnv = {}) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', f.project],
  { encoding: 'utf8', env: { ...process.env, HB_HOME: f.home, ...extraEnv }, windowsHide: true });
const lastTwo = (text) => text.trimEnd().split(/\r?\n/).slice(-2);

test('a CLI lock refusal exits nonzero and its last line names the stop and the next command', () => {
  const f = cliDeliveryProject();
  lockAt(f, holder({ host: 'another-host', pid: process.pid }));
  const result = runCli(f, ['deliver', 'DH-1', '--as', 'codex:worker']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).outcome, 'blocked');
  const [stop, next] = lastTwo(result.stderr);
  assert.match(stop, /^hb: blocked: the delivery lock .* belongs to host another-host /);
  assert.match(next, /^next: inspect .* and hb task status DH-1 --json$/);
  assert.doesNotMatch(`${stop} ${next}`, /end it yourself|remove .*by hand|\brm\s|\bkill\s/i);
});

test('a CLI refusal for a running delivery exits nonzero and its last line says to wait or inspect', { skip: process.platform !== 'linux' }, () => {
  const f = cliDeliveryProject();
  // This test process is the live, owned holder whose recorded identity the CLI child reads back from /proc.
  lockAt(f, provenHolder({ pid: process.pid, identity: processStart(process.pid), pidNamespace: fs.readlinkSync('/proc/self/ns/pid'), timeNamespace: realLink('time') }));
  const result = runCli(f, ['deliver', 'DH-1', '--as', 'codex:worker']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).outcome, 'blocked');
  assert.deepEqual(lastTwo(result.stderr), [`hb: blocked: delivery lock held by process ${process.pid} on ${os.hostname()} for task DH-9; inspect it with hb task status DH-9 --json`,
    'next: wait for that delivery to finish, or inspect it with hb task status DH-9 --json']);
});

test('a CLI task-state refusal exits nonzero and its last line names the stop and the next command', () => {
  const f = cliDeliveryProject();
  const result = runCli(f, ['deliver', 'DH-1', '--as', 'codex:worker'], { STUB_PAUSED: '1' });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).outcome, 'blocked');
  assert.deepEqual(lastTwo(result.stderr), ['hb: blocked: task is paused', 'next: run hb task status DH-1 --json']);
  // The whole next action stays in the document.
  assert.equal(JSON.parse(result.stdout).nextAction, 'run hb task status DH-1 --json, fix what it reports, then run hb deliver DH-1 --as codex:worker again');
});

// DH-3065: the login is asked before the claim, so a person signs in and repeats the command with nothing to undo.
test('hb deliver stops at a signed-out program before it claims a READY task or starts a build', async (t) => {
  const { p, root } = profileProject({ workflow: 'hornbook-task' });
  fs.mkdirSync(path.join(p, '.git'));
  writeJson(path.join(p, '.harness/releases/test/release.json'), { id: 'test', archon: { provider: 'claude' } });
  const actor = 'codex:worker';
  const calls = [];
  const run = async (login, stage) => {
    const ai = aiPrograms(root, { login, nodeOptions: process.env.NODE_OPTIONS });
    const back = restoreEnv(...Object.keys(ai));
    Object.assign(process.env, ai);
    calls.length = 0;
    try {
      return await deliver(p, 'DH-1', actor, {
        admission: 'confirmed capacity', recordAdmission() {}, sayAdmission() {}, refreshRefs: () => ({ ok: true }),
        runs: () => ({ runs: [], total: 0 }), readJournals: () => [], deliveryRuns: () => [],
        task: (_, [cmd]) => {
          if (cmd === 'claim') calls.push(cmd);
          const base = { ledger: 'l', version: 'v' };
          if (cmd === 'history') return { ...base, history: [] };
          if (cmd === 'show') return { ...base, meta: { coordinator: actor }, sections: {} };
          const held = stage !== 'READY' || calls.length;
          return { ...base, stage: held ? 'IMPLEMENTING' : 'READY', claim: held ? { actor: { id: actor } } : null, open: { task: [], code: [] }, children: [] };
        },
        launch: (_, workflow) => { calls.push(workflow); return { verdict: 'blocked' }; },
      });
    } finally { back(); }
  };
  for (const stage of ['READY', 'IMPLEMENTING']) {
    const stopped = await run('claude=out', stage);
    assert.deepEqual(calls, [], `${stage}: nothing claimed or started`);
    assert.equal(stopped.outcome, 'blocked');
    assert.match(stopped.reason, /signed out/);
    assert.match(stopped.nextAction, /claude auth login/);
    await run('claude=in', stage);
    assert.deepEqual(calls, stage === 'READY' ? ['claim', 'hornbook-task'] : ['hornbook-task']);
  }
});

test('the CLI keeps exit zero for a delivery that hands off with acceptance-required', () => {
  const f = cliDeliveryProject();
  const result = runCli(f, ['deliver', 'DH-1', '--as', 'codex:worker']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).outcome, 'acceptance-required');
  assert.doesNotMatch(result.stderr, /hb: blocked:/);
  // DH-3065: codex:worker does not decide this task, so the last line names who must act and offers no command of its own.
  assert.match(lastTwo(result.stderr)[0], /^hb: DH-1 .*acceptance/);
  assert.match(lastTwo(result.stderr)[1], /^next: .*human:owner/);
});

test('the CLI reports an already complete task successfully without admission', () => {
  const f = cliDeliveryProject();
  for (let i = 0; i < 2; i++) {
    const result = runCli(f, ['deliver', 'DH-1', '--as', 'codex:worker'], { STUB_DONE: '1' });
    assert.equal(result.status, 0, result.stderr);
    const answer = JSON.parse(result.stdout);
    assert.equal(answer.outcome, 'complete');
    assert.equal(answer.task, 'DH-1');
    assert.match(answer.reason, /already complete/i);
    assert.deepEqual(lastTwo(result.stderr), ['hb: task DH-1 is already complete', 'next: nothing is left to do']);
  }
});

test('the CLI hands --digest to hb deliver, which confirms nothing when no finding is open', () => {
  const f = cliDeliveryProject();
  const result = runCli(f, ['deliver', 'DH-1', '--as', 'codex:worker', '--digest', 'a'.repeat(64)]);
  assert.equal(result.status, 1, result.stderr);
  const answer = JSON.parse(result.stdout);
  assert.equal(answer.outcome, 'blocked');
  assert.match(answer.reason, /--digest confirms the weighing of open findings, and DH-1 has none open/);
});

test('a malformed active inventory refuses even an attested launch', async () => {
  const f = fixture({ active: [{ id: 'other-run', workflow_name: 'other' }] });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /inventory/);
  assert.deepEqual(f.calls, []);
});

test('new launch declarations are durable in the existing run journal', async () => {
  const f = fixture({ active: [{ id: 'manual', status: 'running', workflow_name: 'other' }] });
  fs.mkdirSync(path.join(f.project, '.harness'));
  delete f.deps.recordAdmission;
  assert.equal((await completeDelivery(f)).outcome, 'acceptance-required');
  const entries = fs.readFileSync(path.join(f.project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(entries.map((e) => e.admission.workflow), ['hornbook-task', 'hornbook-integrate']);
  assert.equal(entries[0].admission.actor, 'codex:worker');
  assert.equal(entries[0].admission.activeRuns[0].id, 'manual');
});

test('a completed source resume hands off before any integration admission', async () => {
  const f = fixture({ admission: null,
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: { run: 'run-8', verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } },
  });
  const handoff = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(handoff.outcome, 'admission-required');
  assert.deepEqual(f.resumed, ['run-8']);
  assert.deepEqual(f.calls, []);
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, []);
});


test('a reviewed fast lane hands off to diff inspection before integration', async () => {
  const f = fixture({ fastLane: { selected: true, eligible: false, reason: 'diff attestation missing or stale' } });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'attestation-required');
  assert.match(result.nextAction, /hb task fast-lane-diff DH-1/);
  assert.match(result.nextAction, /hb task fast-lane DH-1 --full/);
  assert.deepEqual(f.calls, ['hornbook-task']);
});

// DH-1534: a support-cap overage within the source cap is attested with a reason, not sent to the full route.
test('a reviewed fast lane over the support cap hands off to an attestation with a reason', async () => {
  const reason = 'diff exceeds the fast lane support cap of 6 files and 600 lines';
  const f = fixture({ fastLane: { selected: true, eligible: false, attestable: true, reason } });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'attestation-required');
  assert.match(result.reason, /support cap/);
  assert.match(result.nextAction, /hb task fast-lane-diff DH-1/);
  assert.match(result.nextAction, /--reason/);
  assert.deepEqual(f.calls, ['hornbook-task']);
});

test('a passing fast lane review with advice directs the coordinator to adjudication', async () => {
  const f = fixture({ fastLane: { selected: true } });
  let reviewed = false;
  const originalTask = f.deps.task;
  f.deps.task = (project, args) => {
    const result = originalTask(project, args);
    if (reviewed && args[0] === 'status') return { ...result, stage: 'REVIEW', open: { task: [], code: [{ finding: 'A1' }] } };
    return result;
  };
  const launch = f.deps.launch;
  f.deps.launch = async (...args) => { const result = await launch(...args); reviewed = true; return result; };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /hb deliver DH-1 --as codex:worker/);
  assert.doesNotMatch(result.reason, /hb run hornbook-adjudicate/);
  assert.match(result.nextAction, /^hb deliver DH-1 --as codex:worker --admission /);
  assert.deepEqual(f.calls, ['hornbook-task']);
  // The weighing starts at the next call's entry: one proposal, and a third call shows it again without another launch.
  const again = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(again.outcome, 'confirmation-required');
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-adjudicate']);
  const third = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.deepEqual(third, again);
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-adjudicate']);
});

// DH-893: the weighing of open findings, started and confirmed by hb deliver.
const OPEN_CODE = { open: { task: [], code: [{ finding: 'A1' }] } };
const weighingFixture = (config = {}) => {
  const f = fixture({ status: OPEN_CODE, ...config });
  const writes = [];
  const task = f.deps.task;
  f.deps.task = (project, args, opts) => { if (!['show', 'status', 'history', 'findings'].includes(args[0])) writes.push(args[0]); return task(project, args, opts); };
  return Object.assign(f, { writes });
};

test('a coordinator at IMPLEMENTING, REVIEW or VERIFY with open findings gets the weighing run and its proposal, with nothing recorded', async () => {
  for (const stage of ['IMPLEMENTING', 'REVIEW', 'VERIFY']) {
    const f = weighingFixture({ stage });
    const entries = entriesOf(f);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    const { digest } = f.weighed.get('weigh-1').proposal;
    assert.equal(result.outcome, 'confirmation-required', stage);
    assert.deepEqual(f.calls, ['hornbook-adjudicate']);
    assert.equal(result.run, 'weigh-1');
    assert.equal(result.proposal.digest, digest);
    assert.deepEqual(result.proposal.findings, [{ receipt: 'receipts/DH-1/review/01.json', finding: 'A1', severity: 'should', disposition: 'accepted', reason: 'the defect is real' }]);
    assert.equal(result.command, `hb deliver DH-1 --as codex:worker --digest ${digest}`);
    assert.match(result.nextAction, new RegExp(result.command));
    assert.deepEqual(entries.map((e) => e.workflow), ['hornbook-adjudicate']);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.confirmations, []);
  }
});

test('the weighing is launched for the subject the stop names: task findings when no code finding is open', async () => {
  const f = weighingFixture({ status: { open: { task: [{ finding: 'T1' }], code: [] } } });
  let subject;
  const launch = f.deps.launch;
  f.deps.launch = (project, workflow, message, opts) => { subject = opts.subject; return launch(project, workflow, message, opts); };
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'confirmation-required');
  assert.equal(subject, 'task');
});

test('the weighing launch carries the five-minute bound on the wait for Archon to name its run (DH-938)', async () => {
  const f = weighingFixture();
  const seen = [];
  const launch = f.deps.launch;
  f.deps.launch = (project, workflow, message, opts) => { seen.push([workflow, opts.namingMs]); return launch(project, workflow, message, opts); };
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'confirmation-required');
  assert.deepEqual(seen, [['hornbook-adjudicate', 300000]]);
});

test('a repeat call shows the proposal of the weighing that passed and launches no second one, until the task version moves', async () => {
  const f = weighingFixture();
  const first = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  f.deps.admission = '';
  const entries = entriesOf(f);
  const again = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.deepEqual(again, first);
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
  assert.deepEqual(entries, []);
  // The proposal weighed an older version: it is not shown, and a new weighing needs an admission again.
  const task = f.deps.task;
  f.deps.task = (project, args, opts) => ({ ...task(project, args, opts), ...(args[0] === 'findings' ? { taskVersion: 'v2' } : { version: 'v2' }) });
  const moved = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(moved.outcome, 'blocked');
  assert.match(moved.reason, /needs --admission/);
  f.deps.admission = 'coordinator confirmed the project instruction and capacity';
  const weighedAgain = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(weighedAgain.outcome, 'blocked');
  assert.match(weighedAgain.reason, /weighed an older version of DH-1/);
  assert.deepEqual(f.calls, ['hornbook-adjudicate', 'hornbook-adjudicate']);
});

test('proposal reuse follows the whole current selection, including owed code findings', async () => {
  for (const subject of ['task', 'code']) {
    for (const mutation of ['add', 'remove', 'receipt', 'finding', 'hash', 'severity', 'text', 'head']) {
      const a = finding(), b = finding({ finding: 'B', text: 'owed' });
      let selected = [a, b];
      const open = subject === 'code' ? { task: [], code: [a], owed: [b] } : { task: [a, b], code: [], owed: [] };
      const f = weighingFixture({ status: { open } });
      const task = f.deps.task;
      f.deps.task = (project, args, opts) => args[0] === 'findings'
        ? { id: 'DH-1', ledger: LEDGER, taskVersion: 'v', subject, findings: selected }
        : task(project, args, opts);
      const launch = f.deps.launch;
      f.deps.launch = async (...args) => {
        const result = await launch(...args);
        result.proposal = proposalOf(result.run, subject, { findings: selected.map((entry) => ({ ...entry, disposition: 'accepted', reason: 'real', evidence: ['e'] })) });
        return result;
      };
      const first = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(first.outcome, 'confirmation-required', `${subject} ${mutation}`);
      assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).run, first.run);
      if (mutation === 'add') selected = [...selected, finding({ finding: 'C' })];
      else if (mutation === 'remove') selected = [a];
      else selected = [a, { ...b, [mutation]: `changed ${mutation}` }];
      f.deps.admission = '';
      assert.match((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).reason, /needs --admission/);
      f.deps.admission = 'capacity';
      const replacement = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(replacement.outcome, 'confirmation-required', `${subject} ${mutation}`);
      assert.notEqual(replacement.run, first.run);
      assert.equal(f.calls.length, 2);
    }
  }
});

test('a change during a wait or launch never offers a stale proposal', async () => {
  for (const waiting of [false, true]) {
    const f = weighingFixture();
    let changed = false;
    const task = f.deps.task;
    f.deps.task = (project, args, opts) => args[0] === 'findings'
      ? { id: 'DH-1', ledger: LEDGER, taskVersion: 'v', subject: 'code', findings: changed ? [finding(), finding({ finding: 'B' })] : [finding()] }
      : task(project, args, opts);
    if (waiting) {
      const run = { id: 'live', workflow_name: 'hornbook-adjudicate', status: 'running', user_message: 'DH-1 code' };
      f.deps.runs = () => ({ runs: [run], total: 1 });
      f.deps.resume = async () => { changed = true; return { run: 'live', verdict: 'passed', proposal: proposalOf('live', 'code') }; };
    } else {
      const launch = f.deps.launch;
      f.deps.launch = async (...args) => { const result = await launch(...args); changed = true; return result; };
    }
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.match(result.reason, /selection.*changed/);
    assert.equal(f.confirmations.length, 0);
  }
  // The ledger remains authoritative if the selection changes after a fresh proposal is shown.
  const f = weighingFixture();
  const first = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  f.deps.confirm = async () => { throw new Error('selection changed; nothing recorded'); };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, digest: first.proposal.digest });
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /selection changed; nothing recorded/);
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
});

test('a ref-only integration change refreshes the selection before reuse or confirmation', async () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'ref-selection-'));
  const remote = path.join(root, 'origin.git'), seed = path.join(root, 'seed');
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(root, 'init', '--bare', '--initial-branch=main', remote);
  git(root, 'clone', remote, seed);
  const commit = () => git(seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'integration');
  commit();
  git(seed, 'push', 'origin', 'main');
  for (const waiting of [false, true]) {
    const project = path.join(root, waiting ? 'wait' : 'repeat');
    git(root, 'clone', remote, project);
    const base = git(project, 'rev-parse', 'refs/remotes/origin/main');
    const a = finding(), b = finding({ finding: 'B', text: 'owed' });
    const active = [];
    const f = weighingFixture({ active, status: { open: { task: [], code: [a], owed: [b] } } });
    delete f.deps.refreshRefs;
    const selection = () => git(project, 'rev-parse', 'refs/remotes/origin/main') === base ? [a, b] : [a];
    const task = f.deps.task;
    f.deps.task = (p, args, opts) => args[0] === 'findings'
      ? { id: 'DH-1', ledger: LEDGER, taskVersion: 'v', subject: 'code', findings: selection() } : task(p, args, opts);
    const launch = f.deps.launch;
    f.deps.launch = async (...args) => {
      const result = await launch(...args);
      result.proposal = proposalOf(result.run, 'code', { findings: selection().map((entry) => ({ ...entry, disposition: 'accepted', reason: 'real', evidence: ['e'] })) });
      return result;
    };
    const first = await deliver(project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(first.outcome, 'confirmation-required');
    if (waiting) active[0].status = 'running';
    const resume = f.deps.resume;
    f.deps.resume = async (...args) => {
      const result = await resume(...args);
      commit();
      git(seed, 'push', 'origin', 'main');
      assert.equal(git(project, 'rev-parse', 'refs/remotes/origin/main'), base, 'only origin moved');
      return result;
    };
    const next = await deliver(project, 'DH-1', 'codex:worker', f.deps);
    assert.notEqual(git(project, 'rev-parse', 'refs/remotes/origin/main'), base);
    if (waiting) {
      assert.equal(next.outcome, 'blocked');
      assert.match(next.reason, /selection.*changed/);
      assert.deepEqual(f.calls, ['hornbook-adjudicate']);
    } else {
      assert.equal(next.outcome, 'confirmation-required');
      assert.equal(next.run, 'weigh-2');
      assert.deepEqual(next.proposal.findings.map((entry) => entry.finding), ['A1']);
      assert.deepEqual(f.calls, ['hornbook-adjudicate', 'hornbook-adjudicate']);
    }
    assert.deepEqual(f.confirmations, []);
  }
  const project = path.join(root, 'offline');
  git(root, 'clone', remote, project);
  git(project, 'remote', 'set-url', 'origin', path.join(root, 'missing'));
  const offline = weighingFixture();
  delete offline.deps.refreshRefs;
  const stopped = await deliver(project, 'DH-1', 'codex:worker', offline.deps);
  assert.equal(stopped.outcome, 'blocked');
  assert.match(stopped.reason, /cannot refresh the adjudication selection/);
  assert.deepEqual(offline.confirmations, []);
});

test('a ledger rewrite during proposal inspection remains visible to the audit-aware fetch', async () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'ledger-rewrite-'));
  const remote = path.join(root, 'origin.git'), seed = path.join(root, 'seed'), project = path.join(root, 'project');
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(root, 'init', '--bare', '--initial-branch=main', remote);
  git(root, 'clone', remote, seed);
  git(seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
  git(seed, 'push', 'origin', 'main');
  const old = git(seed, 'rev-parse', 'HEAD');
  git(root, `--git-dir=${remote}`, 'update-ref', 'refs/heads/hb/backlog', old);
  git(root, 'clone', remote, project);
  const f = weighingFixture();
  delete f.deps.refreshRefs;
  const task = f.deps.task, before = [];
  f.deps.task = (p, args, opts) => {
    if (opts && args[0] === 'show') {
      before.push(git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog'));
      clearRefs();
      fetchLedger(p);
    }
    return task(p, args, opts);
  };
  assert.equal((await deliver(project, 'DH-1', 'codex:worker', f.deps)).outcome, 'confirmation-required');
  const tree = git(seed, 'rev-parse', 'HEAD^{tree}');
  const rewritten = git(seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', tree, '-m', 'replacement');
  git(seed, 'push', 'origin', `${rewritten}:refs/heads/fixture-rewrite`);
  const resume = f.deps.resume;
  let updateError;
  f.deps.resume = async (...args) => {
    const result = await resume(...args);
    try { git(root, `--git-dir=${remote}`, 'update-ref', 'refs/heads/hb/backlog', rewritten, old); } catch (e) { updateError = e; throw e; }
    return result;
  };
  const repeated = await deliver(project, 'DH-1', 'codex:worker', f.deps);
  assert.ifError(updateError);
  assert.equal(repeated.outcome, 'confirmation-required');
  assert.equal(repeated.run, 'weigh-1');
  assert.deepEqual(f.resumed, ['weigh-1']);
  assert.deepEqual(before, [old, old, rewritten]);
  assert.equal(git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog'), rewritten);
  assert.match(fs.readFileSync(path.join(project, '.git', 'hb', 'ledger-rewrites'), 'utf8'), new RegExp(`${old} replaced by ${rewritten}`));
});

test('a proposal confirmed during inspection is not reused even if its finding stays open', async () => {
  const rows = [], receipt = 'receipts/DH-1/adjudication/01.json';
  const f = weighingFixture({ history: rows, receipts: { [receipt]: { run: 'weigh-1' } } });
  const first = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  const resume = f.deps.resume;
  f.deps.resume = async (...args) => {
    const result = await resume(...args);
    rows.push({ type: 'adjudication', receipt });
    return result;
  };
  const second = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(first.run, 'weigh-1');
  assert.equal(second.run, 'weigh-2');
  assert.deepEqual(f.calls, ['hornbook-adjudicate', 'hornbook-adjudicate']);
});

test('refresh refuses unreadable selections and no longer eligible subjects without a new weighing', async () => {
  for (const mode of ['unreadable', 'empty', 'owed-only', 'different-subject']) {
    const f = weighingFixture();
    const task = f.deps.task;
    let changed = false;
    f.deps.task = (project, args, opts) => {
      if (opts) assert.equal(opts.env.HB_FETCH_WINDOW, '0');
      if (changed && args[0] === 'findings' && mode === 'unreadable') throw new Error('offline');
      const result = task(project, args, opts);
      if (changed && args[0] === 'findings' && mode === 'empty') result.findings = [];
      if (changed && args[0] === 'status' && ['owed-only', 'different-subject'].includes(mode)) result.open = mode === 'owed-only'
        ? { task: [], code: [], owed: [finding()] } : { task: [finding()], code: [], owed: [finding()] };
      return result;
    };
    const launch = f.deps.launch;
    f.deps.launch = async (...args) => { const result = await launch(...args); changed = true; return result; };
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.match(result.reason, ['unreadable', 'empty'].includes(mode) ? /cannot refresh/ : /subject or eligibility changed/);
    assert.deepEqual(f.calls, ['hornbook-adjudicate']);
    assert.deepEqual(f.confirmations, []);
  }
});

// DH-1287: another write to the shared ledger moves its commit between two reads of one delivery call. `moveAt` names the
// read the write lands before (a refresh read carries opts); that read and every later one see the next commit `l2`.
const movingLedger = (f, moveAt) => {
  const task = f.deps.task;
  let moved = false;
  f.deps.task = (project, args, opts) => {
    const result = task(project, args, opts);
    if (!moved && moveAt(args, opts)) moved = true;
    return moved ? { ...result, ledger: 'l2' } : result;
  };
};

test('a ledger write between the show and status reads costs one re-read, not a refusal or a second weighing (DH-1287)', async () => {
  for (const point of ['refresh', 'entry']) {
    const f = weighingFixture();
    movingLedger(f, (args, opts) => args[0] === 'status' && (point === 'entry' || !!opts));
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'confirmation-required', `${point}: ${result.reason}`);
    assert.deepEqual(f.calls, ['hornbook-adjudicate']);
    assert.deepEqual(f.confirmations, []);
  }
});

test('a ledger write between the refresh reads of the selection and history costs one refresh, not a second weighing (DH-1287)', async () => {
  const f = weighingFixture();
  movingLedger(f, (args, opts) => args[0] === 'history' && !!opts);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'confirmation-required', result.reason);
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
  assert.deepEqual(f.confirmations, []);
});

test('a moved task version, or a ledger still moving on the re-read, is refused without a confirmation or a new weighing (DH-1287)', async () => {
  for (const mode of ['version', 'status-keeps-moving', 'history-keeps-moving', 'version-on-refresh']) {
    const f = weighingFixture();
    const task = f.deps.task;
    let n = 0, moved = false;
    f.deps.task = (project, args, opts) => {
      const result = task(project, args, opts);
      if (!opts) return result;
      if (mode === 'version' && args[0] === 'status') return { ...result, ledger: 'l2', version: 'v2' };
      if (mode === 'status-keeps-moving' && args[0] === 'status') return { ...result, ledger: `l${++n}` };
      if (mode === 'history-keeps-moving' && args[0] === 'history') return { ...result, ledger: `l${++n}` };
      if (mode !== 'version-on-refresh') return result;
      // The ledger moves before the first history read and the task's own version with it on the next refresh.
      if (args[0] === 'history') moved = true;
      if (!moved) return result;
      return args[0] === 'findings' ? { ...result, ledger: 'l2', taskVersion: 'v2' } : { ...result, ledger: 'l2', ...(args[0] === 'history' ? {} : { version: 'v2' }) };
    };
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked', mode);
    assert.match(result.reason, {
      version: /cannot refresh the adjudication selection: DH-1 changed while reading it/,
      'status-keeps-moving': /cannot refresh the adjudication selection: DH-1 changed while reading it/,
      'history-keeps-moving': /cannot refresh the adjudication selection: the ledger changed while reading adjudications/,
      'version-on-refresh': /the ledger changed while reading adjudications|weighed an older version of DH-1/,
    }[mode], mode);
    assert.deepEqual(f.calls, ['hornbook-adjudicate'], mode);
    assert.deepEqual(f.confirmations, [], mode);
  }
});

test('a lesson written on the task during the weighing moves only the ledger and still shows the proposal (DH-1287)', async () => {
  const f = weighingFixture();
  const task = f.deps.task;
  const notes = [];
  let ledger = LEDGER, lessonDue = false;
  // The weighing run writes its suggestion as a lesson: one notes line, no receipt, the same version. It lands while
  // delivery reads its refresh, after the status read and before the selection read.
  f.deps.task = (project, args, opts) => {
    if (lessonDue && args[0] === 'findings') { notes.push('- 2026-12-01: suggestion from the weighing'); ledger = 'l2'; lessonDue = false; }
    const result = task(project, args, opts);
    return args[0] === 'show' ? { ...result, ledger, sections: { ...result.sections, notes: notes.join('\n') } } : { ...result, ledger };
  };
  const launch = f.deps.launch;
  f.deps.launch = async (...args) => { const result = await launch(...args); lessonDue = true; return result; };
  const pick = (status) => ({ version: status.version, stage: status.stage, claim: status.claim, condition: status.condition, open: status.open });
  const before = f.deps.task(f.project, ['status', 'DH-1', '--json']);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'confirmation-required', result.reason);
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
  assert.deepEqual(notes, ['- 2026-12-01: suggestion from the weighing']);
  assert.equal(result.status.ledger, 'l2');
  assert.deepEqual(pick(result.status), pick(before));
  assert.deepEqual(f.confirmations, []);
});

test('a weighing that is still running is waited for, never launched beside', async () => {
  const f = weighingFixture();
  const run = { id: 'weigh-live', workflow_name: 'hornbook-adjudicate', status: 'running', user_message: 'DH-1 code', started_at: '2026-01-01T00:00:00.000Z' };
  f.deps.runs = () => ({ runs: [run], total: 1 });
  f.deps.resume = async (_project, runId) => { f.resumed.push(runId); return { run: runId, status: 'completed', verdict: 'passed', problems: [], recorded: null, proposal: proposalOf(runId, 'code') }; };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'confirmation-required');
  assert.deepEqual(f.resumed, ['weigh-live']);
  assert.deepEqual(f.calls, []);
});

test('hb deliver with the digest confirms that proposal through the confirmation and continues from the new state in the same call', async () => {
  const f = weighingFixture();
  const shown = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  f.deps.admission = 'the instruction and capacity for the build';
  const entries = entriesOf(f);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, digest: shown.proposal.digest });
  assert.deepEqual(f.confirmations, [{ runId: 'weigh-1', actor: 'codex:worker', digest: shown.proposal.digest }]);
  // The findings are settled, so the same call goes on to the build, one admission for that one launch.
  assert.deepEqual(f.calls, ['hornbook-adjudicate', 'hornbook-task']);
  assert.deepEqual(entries.map((e) => e.workflow), ['hornbook-task']);
  assert.equal(result.outcome, 'admission-required');
  assert.equal(result.status.stage, 'VERIFY');
});

test('a confirmation that leaves a finding open (deferred) stops the call without another weighing or launch', async () => {
  const f = weighingFixture({ leftOpen: { task: [], code: [{ finding: 'A1' }] } });
  const shown = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, digest: shown.proposal.digest });
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /leaves findings open/);
  assert.match(result.nextAction, /^hb deliver DH-1 --as codex:worker --admission /);
  assert.equal(f.confirmations.length, 1);
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
  // The run was confirmed (it has an adjudication receipt now), so the next call weighs the open finding anew.
  f.deps.readReceipt = (_project, _ledger, file) => (file === 'receipts/DH-1/adjudication/01.json' ? { type: 'adjudication', run: 'weigh-1' } : baseReceipts()[file]);
  const history = f.deps.task;
  f.deps.task = (project, args) => (args[0] === 'history' && args[args.indexOf('--task') + 1] === 'DH-1'
    ? { ledger: LEDGER, history: [{ task: 'DH-1', type: 'adjudication', receipt: 'receipts/DH-1/adjudication/01.json' }] } : history(project, args));
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'confirmation-required');
  assert.deepEqual(f.calls, ['hornbook-adjudicate', 'hornbook-adjudicate']);
});

test('a digest that no longer matches ends blocked with the ledger refusal, recording and launching nothing', async () => {
  const f = weighingFixture();
  await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  const stale = 'f'.repeat(64);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, digest: stale });
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, new RegExp(`the proposal of run weigh-1 no longer has sha256 ${stale}.*nothing recorded`));
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
  assert.deepEqual(f.writes, []);
  // The ledger's own refusal of a task version that moved is passed on as it is.
  f.deps.confirm = async () => { throw new Error('stale or invalid proposal, nothing recorded: the proposal names taskVersion v, expected v2'); };
  const moved = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, digest: stale });
  assert.equal(moved.outcome, 'blocked');
  assert.match(moved.reason, /stale or invalid proposal, nothing recorded: the proposal names taskVersion v, expected v2/);
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
});

test('a digest with no ended weighing run, or with no open findings, confirms nothing', async () => {
  const none = weighingFixture();
  const result = await deliver(none.project, 'DH-1', 'codex:worker', { ...none.deps, digest: 'a'.repeat(64) });
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /no weighing run of DH-1 \(code\) has ended/);
  assert.deepEqual(none.calls, []);
  const settled = fixture();
  const idle = await deliver(settled.project, 'DH-1', 'codex:worker', { ...settled.deps, digest: 'a'.repeat(64) });
  assert.equal(idle.outcome, 'blocked');
  assert.match(idle.reason, /has none open; nothing confirmed/);
  assert.deepEqual(settled.calls, []);
  assert.deepEqual(settled.confirmations, []);
});

// DH-2180: a run started on a provider profile carries a `Provider profile: <id> <variant>` line after `<id> <subject>`.
const PROFILE_LINE = `Provider profile: claude-subscription ${'9'.repeat(64)}`;
const profiled = (f, first) => { for (const r of f.deps.runs().runs) r.user_message = `${first}\n${PROFILE_LINE}`; };

test('a weighing run started on a provider profile is confirmed with the printed digest', async () => {
  const f = weighingFixture();
  const shown = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  profiled(f, 'DH-1 code');
  const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, digest: shown.proposal.digest });
  assert.doesNotMatch(String(result.reason), /no weighing run/);
  assert.deepEqual(f.confirmations, [{ runId: 'weigh-1', actor: 'codex:worker', digest: shown.proposal.digest }]);
});

test('an unconfirmed weighing run started on a provider profile is reused, not launched again', async () => {
  const f = weighingFixture();
  await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  profiled(f, 'DH-1 code');
  const again = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(again.run, 'weigh-1');
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
});

test('a profile run of another task or subject is not taken for the weighing', async () => {
  for (const first of ['DH-1 task', 'DH-2 code']) {
    const f = weighingFixture();
    const shown = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    profiled(f, first);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, digest: shown.proposal.digest });
    assert.equal(result.outcome, 'blocked', first);
    assert.match(result.reason, /no weighing run of DH-1 \(code\) has ended/, first);
    assert.deepEqual(f.confirmations, [], first);
  }
});

test('a weighing run that failed or left no readable proposal ends blocked naming the run, recording and launching nothing more', async () => {
  for (const weighing of [
    { verdict: 'failed', problems: ['node propose failed'], proposal: null },
    { proposal: null },
    { proposal: { bytes: Buffer.from('not json'), digest: 'd'.repeat(64) } },
  ]) {
    const f = weighingFixture({ weighing });
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.match(result.reason, /weighing run weigh-1 /);
    assert.equal(result.nextAction, 'hb run --check weigh-1 --as codex:worker');
    assert.deepEqual(f.calls, ['hornbook-adjudicate']);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.confirmations, []);
  }
});

test('DONE, ACCEPTANCE and an actor that is not the coordinator weigh and confirm nothing and keep the manual stop text', async () => {
  const plain = /hb run hornbook-adjudicate --task DH-1 --subject code --as /;
  for (const config of [{ stage: 'DONE' }, { stage: 'ACCEPTANCE' }, { claim: 'human:po' }]) {
    const f = weighingFixture(config);
    const actor = config.claim ?? 'codex:worker';
    for (const extra of [{}, { digest: 'a'.repeat(64) }]) {
      const result = await deliver(f.project, 'DH-1', actor, { ...f.deps, ...extra });
      assert.equal(result.outcome, 'blocked', JSON.stringify(config));
      assert.match(result.reason, plain);
      assert.deepEqual(f.calls, []);
      assert.deepEqual(f.confirmations, []);
      assert.deepEqual(f.writes, []);
    }
  }
});

test('a source run that ends a call with open code findings launches nothing more and names hb deliver with its admission', async () => {
  const f = fixture();
  const task = f.deps.task;
  let built = false;
  const launch = f.deps.launch;
  f.deps.launch = async (...args) => { const r = await launch(...args); built = true; return r; };
  f.deps.task = (project, args) => (built && args[0] === 'status' ? { ...task(project, args), ...OPEN_CODE } : task(project, args));
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.deepEqual(f.calls, ['hornbook-task']);
  assert.match(result.reason, /hb deliver DH-1 --as codex:worker --admission/);
  assert.equal(result.nextAction, 'hb deliver DH-1 --as codex:worker --admission "<instruction and current capacity decision>"');
});

const batchBaseline = 'b'.repeat(40);
const reviewStatus = (reason = `no review covering the batch from ${batchBaseline}`) => ({
  batchBaseline, reviewedHead: null, gates: [{ into: 'VERIFY', ok: false, reasons: [reason] }],
});

// DH-1547: delivery itself starts the build that reviews the committed batch, under the call's admission.
test('a REVIEW task whose batch has no independent review starts one hornbook-task build', async () => {
  const f = fixture({ stage: 'REVIEW', status: reviewStatus() });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'admission-required');
  assert.equal(result.status.stage, 'VERIFY');
  assert.deepEqual(f.calls, ['hornbook-task']);
  assert.deepEqual(f.resumed, []);
});

test('a REVIEW task with an unsettled source attempt directs recovery and suggests no new run', async () => {
  const runReceipt = 'receipts/DH-1/run/blocked.json';
  const cases = [
    { name: 'active', config: { active: [{ id: 'active-run', status: 'running', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' }] }, run: 'active-run' },
    { name: 'paused', config: { active: [{ id: 'paused-run', status: 'paused', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' }] }, run: 'paused-run' },
    { name: 'unrecorded', config: { active: [{ id: 'lost-run', status: 'completed', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' }] }, run: 'lost-run' },
    { name: 'blocked', config: {
      deliveryRuns: [{ run: 'blocked-run', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1' } }],
      history: [{ task: 'DH-1', type: 'run', receipt: runReceipt }],
      receipts: { [runReceipt]: { task: 'DH-1', type: 'run', run: 'blocked-run', verdict: 'blocked', delivery: { outcome: 'refused', reason: 'review found a blocker' } } },
    }, run: 'blocked-run' },
  ];
  for (const { name, config, run } of cases) {
    const f = fixture({ stage: 'REVIEW', status: reviewStatus(), ...config });
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked', name);
    assert.match(result.reason, new RegExp(`unresolved source attempt .*${run}`), name);
    assert.doesNotMatch(result.reason, /hb run hornbook-task --task DH-1/, name);
    assert.deepEqual(f.calls, [], name);
    assert.deepEqual(f.resumed, [], name);
  }
});

const startOver = 'hb run hornbook-task --task DH-1 --as codex:worker';

function releaseRecoveryFixture({ stage, receiptRelease, stopped, attempt, priorReceipts = [], resume } = {}) {
  const active = [];
  const receipts = [...priorReceipts, ...(receiptRelease ? [{ release: receiptRelease, stopped, attempt }] : [])]
    .map((entry, index) => [`receipts/DH-1/run/${index}.json`, { run: 'old-build', delivery: { outcome: 'refused' }, ...entry }]);
  const f = fixture({ stage, status: stage === 'REVIEW' ? reviewStatus() : {}, active, resume,
    history: receipts.map(([receipt]) => ({ type: 'run', receipt })), receipts: Object.fromEntries(receipts) });
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: f.project, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  const state = path.join(f.project, '.harness');
  fs.mkdirSync(state);
  const write = (dir, name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
  const commits = new Map();
  for (const release of ['r1', 'r2']) {
    write(state, 'ledger.json', { release });
    git('add', '.harness/ledger.json');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', release);
    commits.set(release, git('rev-parse', 'HEAD'));
  }
  f.deps.active = () => ({ release: 'r2' });
  f.deps.deliveryRuns = deliveryLines;
  f.deps.runs = (_project, args) => args[1] === 'get' ? active.find((r) => r.id === args[2]) : { runs: active, total: active.length };
  f.addRun = (run, { release = 'r1', checkoutRelease = release, status = 'failed', workflow = 'hornbook-task', legacy = false,
    journaled = false, bound = false, proofVersion, question, task = 'DH-1' } = {}) => {
    const version = proofVersion ?? 'v';
    const message = `Backlog task ${task} (version ${version}): task`;
    const baseline = commits.get(checkoutRelease);
    const artifacts = path.join(f.project, 'artifacts', 'runs', run);
    fs.mkdirSync(artifacts, { recursive: true });
    active.push({ id: run, status, workflow_name: workflow, user_message: message, checkout_baseline: { commit: baseline },
      transcript_path: path.join(f.project, 'logs', `${run}.jsonl`) });
    const provenance = { run, workflow, task: message, baseline, release, ...(!legacy && { criteriaSnapshot: { id: task, version } }) };
    write(artifacts, 'provenance.json', provenance);
    if (bound) writeDeliveryLine(f.project, { run, workflow, artifacts, deliveryLaunch: { task, branch: `hb/${run}`, version: proofVersion } });
    if (journaled) {
      write(artifacts, 'run-record.json', { run, provenance, status, completedAt: '2026-01-01T00:00:00Z', verdict: status });
      writeDeliveryLine(f.project, { run, workflow, artifacts, ...(status === 'failed' && { verdict: 'failed' }) });
    }
    write(artifacts, 'implement-diagnostic.json', { blocked: !!question, checks: 'failed', ...(question && { coordinatorItems: [question] }) });
    if (question) {
      write(artifacts, 'task-context.json', { id: task, version });
      write(artifacts, 'implement-stop.json', { remaining: [question], coordinatorItems: [question] });
    }
    return artifacts;
  };
  return f;
}

test('only corroborated stale builds at IMPLEMENTING or REVIEW lead to an explicit start-over', async () => {
  for (const stage of ['IMPLEMENTING', 'REVIEW']) {
    const f = releaseRecoveryFixture({ stage });
    f.addRun('legacy-build', { status: 'completed', workflow: 'harness-task', legacy: true });
    f.addRun('old-build', { journaled: true });
    f.addRun('cancelled-build', { status: 'cancelled' });
    f.addRun('different-task', { task: 'DH-10', status: 'completed' });
    const advice = stoppedContinuation(f.project, { id: 'DH-1', version: 'v', claim: { actor: { id: 'codex:worker' } } });
    assert.match(advice.reason, /no managed host launch proof/);
    assert.equal(advice.run, 'old-build');
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.equal(result.nextAction, startOver, result.reason);
    for (const run of ['legacy-build', 'old-build', 'cancelled-build']) assert.match(result.reason, new RegExp(`${run}[^;]*release r1`));
    assert.doesNotMatch(result.reason, /different-task/);
    assert.ok(result.reason.includes(ON_BRANCH));
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.resumed, []);
  }
});

test('a current bound source is waited on while a corroborated old build is shown as stale history', async () => {
  const notices = [];
  const staleHistory = /stale.*old-build[^;]*release r1/i;
  const f = releaseRecoveryFixture({ resume: (run) => {
    assert.match(notices.join('\n'), staleHistory);
    return { run, verdict: 'running', status: 'running' };
  } });
  f.deps.saySource = (notice) => notices.push(notice);
  f.addRun('old-build', { journaled: true });
  f.addRun('current-build', { status: 'running', release: 'r2', bound: true, journaled: true });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /hb run --wait current-build --as codex:worker/);
  assert.match(result.reason, staleHistory);
  assert.deepEqual(f.resumed, ['current-build']);
  assert.deepEqual(f.calls, []);
});

test('REVIEW keeps a proofless run unresolved when the receipt or checkout contradicts provenance', async () => {
  for (const { receiptRelease, release, checkoutRelease } of [
    { receiptRelease: 'r1', release: 'r2', checkoutRelease: 'r2' },
    { receiptRelease: 'r2', release: 'r1', checkoutRelease: 'r1' },
    { release: 'r1', checkoutRelease: 'r2' },
  ]) {
    const f = releaseRecoveryFixture({ stage: 'REVIEW', receiptRelease });
    f.addRun('old-build', { status: 'completed', release, checkoutRelease });
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.match(result.reason, /unresolved source attempt old-build.*hb run --check/);
    assert.notEqual(result.nextAction, startOver);
    assert.deepEqual(f.resumed, []);
    assert.deepEqual(f.calls, []);
  }
});

test('an unanswered coordinator item takes precedence over stale-release recovery', async () => {
  const f = releaseRecoveryFixture();
  f.addRun('old-build', { journaled: true, question: 'coordinator: confirm criterion one' });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /unanswered coordinator items: coordinator: confirm criterion one/);
  assert.match(result.reason, /hb task interpret DH-1 --run old-build/);
  assert.equal(result.nextAction, 'hb task show DH-1');
  assert.deepEqual(f.resumed, []);
  assert.deepEqual(f.calls, []);
});

test('a blocked fast-lane check on an old release is stale history on the full route', async () => {
  const f = releaseRecoveryFixture();
  const artifacts = f.addRun('old-build', { journaled: true });
  fs.writeFileSync(path.join(artifacts, 'implement-diagnostic.json'), JSON.stringify({
    blocked: true, checks: 'failed',
    message: 'fast lane check failed; use hb task fast-lane DH-1 --full --as <coordinator-or-po>; run: checks gate failed',
  }));
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.nextAction, startOver, result.reason);
  assert.match(result.reason, /stale source history: old-build started on release r1/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('an unfinished integration takes precedence over fresh-build advice for a superseded coordinator stop', async () => {
  const f = releaseRecoveryFixture();
  f.addRun('old-build', { journaled: true });
  f.addRun('superseded', { bound: true, proofVersion: 'previous', journaled: true, question: 'coordinator: confirm criterion one' });
  const prior = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(prior.nextAction, startOver, prior.reason);
  f.deps.readJournals = () => [{ j: { task: 'DH-1', phase: 'checked', run: 'integration-1' } }];
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /unfinished integration: integration-1/);
  assert.notEqual(result.nextAction, startOver);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('a launch that becomes pending during the integration-journal read takes precedence', async () => {
  const f = releaseRecoveryFixture();
  f.addRun('old-build', { journaled: true });
  f.deps.readJournals = () => {
    writeDeliveryLine(f.project, { workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'pending' } });
    return [];
  };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /unbound launch pending/);
  assert.notEqual(result.nextAction, startOver);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('a retained legacy build without Archon evidence blocks a duplicate launch', async () => {
  const f = releaseRecoveryFixture();
  f.addRun('old-build', { workflow: 'harness-task', legacy: true, journaled: true });
  f.deps.runs = () => ({ runs: [], total: 0 });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /no managed host launch proof/);
  assert.deepEqual(result.runs, ['old-build']);
  assert.notEqual(result.nextAction, startOver);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('a current interpretation keeps a proofless coordinator stop with missing artifacts unresolved', async () => {
  const f = releaseRecoveryFixture();
  const artifacts = f.addRun('old-build', { journaled: true });
  fs.unlinkSync(path.join(artifacts, 'implement-diagnostic.json'));
  f.addRun('current-build', { release: 'r2', status: 'running', bound: true, journaled: true });
  const task = f.deps.task;
  f.deps.task = (project, args) => args[0] === 'show' ? {
    ...task(project, args),
    interpretations: [{ taskVersion: 'v', run: 'old-build', question: 'coordinator: confirm criterion one', answer: 'Use the recorded criterion' }],
  } : task(project, args);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /old-build has a saved coordinator stop; inspect and restore/);
  assert.notEqual(result.nextAction, startOver);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('stale history leaves unresolved sources, pending launches and integration journals eligible for recovery', async () => {
  for (const recovery of ['missing release ledger', 'pending launch', 'integration']) {
    const f = releaseRecoveryFixture();
    f.addRun('old-build', { journaled: true });
    let reason;
    if (recovery === 'missing release ledger') {
      f.addRun('missing-ledger', { checkoutRelease: 'unknown' });
      reason = /unresolved source attempt missing-ledger.*stale source history: old-build started on release r1/;
    } else if (recovery === 'pending launch') {
      writeDeliveryLine(f.project, { workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'pending' } });
      f.deps.bindingMs = 0;
      reason = /a source launch has no run id/;
    } else {
      f.deps.readJournals = () => [{ j: { task: 'DH-1', phase: 'checked', run: 'integration-1' } }];
      reason = /unfinished integration: integration-1/;
    }
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.match(result.reason, reason);
    assert.notEqual(result.nextAction, startOver);
    assert.deepEqual(f.resumed, []);
    assert.deepEqual(f.calls, []);
  }
});

test('a retained run record that contradicts the task or checkout leaves the source unresolved', async () => {
  for (const conflict of ['task', 'checkout']) {
    const f = releaseRecoveryFixture();
    const artifacts = f.addRun('old-build', { journaled: true });
    const recordFile = path.join(artifacts, 'run-record.json');
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    if (conflict === 'task') {
      record.provenance.task = 'Backlog task DH-2 (version v): another task';
      record.provenance.criteriaSnapshot.id = 'DH-2';
    } else record.baseline = 'f'.repeat(40);
    fs.writeFileSync(recordFile, JSON.stringify(record));
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.match(result.reason, /unresolved source attempt|no managed host launch proof/, conflict);
    assert.notEqual(result.nextAction, startOver, conflict);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.resumed, []);
  }
});

test('a launch that becomes pending during the Archon checkout lookup takes precedence', async () => {
  const f = releaseRecoveryFixture();
  f.addRun('old-build');
  const runs = f.deps.runs;
  f.deps.runs = (project, args) => {
    if (args[1] === 'get') writeDeliveryLine(project, { workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'pending' } });
    return runs(project, args);
  };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /unbound launch pending/);
  assert.notEqual(result.nextAction, startOver);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('an older diagnostic with coordinator items in its message still directs interpretation', async () => {
  const f = releaseRecoveryFixture();
  const question = 'coordinator: confirm criterion one';
  const artifacts = f.addRun('old-build', { journaled: true, question });
  fs.unlinkSync(path.join(artifacts, 'implement-stop.json'));
  fs.writeFileSync(path.join(artifacts, 'implement-diagnostic.json'), JSON.stringify({ blocked: true, message: `coordinator-owned work stops retries; ${question}; verify: focused checks` }));
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /unanswered coordinator items: coordinator: confirm criterion one; the PO records/);
  assert.match(result.reason, /hb task interpret DH-1 --run old-build/);
  assert.equal(result.nextAction, 'hb task show DH-1');
  assert.deepEqual(f.calls, []);
});

test('the continuation refusal for a bound build without a run record names stale Archon history', async () => {
  const f = releaseRecoveryFixture();
  f.addRun('old-build');
  f.addRun('current-build', { status: 'running', release: 'r2', bound: true });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /latest source has no usable run record.*stale source history: old-build started on release r1/);
  assert.deepEqual(result.runs, ['current-build']);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('REVIEW keeps the start-over route for a corroborated current-release spend stop without launch proof', async () => {
  const f = releaseRecoveryFixture({ stage: 'REVIEW', receiptRelease: 'r2', stopped: 'cost limit 5 USD reached' });
  f.addRun('old-build', { release: 'r2' });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /old-build: it was spend-stopped \(cost limit 5 USD reached\)/);
  assert.equal(result.nextAction, startOver);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('REVIEW keeps a proofless spend stop unresolved when its receipt contradicts the retained record', async () => {
  const f = releaseRecoveryFixture({ stage: 'REVIEW', receiptRelease: 'r2', stopped: 'cost limit 5 USD reached' });
  const artifacts = f.addRun('old-build', { release: 'r2' });
  const provenance = JSON.parse(fs.readFileSync(path.join(artifacts, 'provenance.json'), 'utf8'));
  for (const stopped of [null, 'cost limit 10 USD reached', 'cost limit 5 USD reached']) {
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: 'old-build', provenance, status: 'failed', stopped }));
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    if (stopped === 'cost limit 5 USD reached') assert.equal(result.nextAction, startOver);
    else {
      assert.match(result.reason, /unresolved source attempt old-build.*hb run --check/);
      assert.notEqual(result.nextAction, startOver);
    }
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('REVIEW cannot treat a stale build with conflicting spend-stop evidence as history', async () => {
  const f = releaseRecoveryFixture({ stage: 'REVIEW', receiptRelease: 'r1', stopped: 'cost limit 5 USD reached' });
  const artifacts = f.addRun('old-build');
  const provenance = JSON.parse(fs.readFileSync(path.join(artifacts, 'provenance.json'), 'utf8'));
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: 'old-build', provenance, status: 'failed', stopped: null }));
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /unresolved source attempt old-build.*hb run --check/);
  assert.notEqual(result.nextAction, startOver);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

test('REVIEW compares spend-stop evidence within each attempt of a proofless stale build', async () => {
  const run = 'old-build', workflow = 'hornbook-task', stopped = 'cost limit 5 USD reached';
  const f = releaseRecoveryFixture({ stage: 'REVIEW', receiptRelease: 'r1', stopped, attempt: 1,
    priorReceipts: [{ release: 'r1', stopped: null }] });
  const artifacts = f.addRun(run);
  const provenance = JSON.parse(fs.readFileSync(path.join(artifacts, 'provenance.json'), 'utf8'));
  writeDeliveryLine(f.project, { run, workflow, artifacts, verdict: 'blocked', stopped: null });
  writeDeliveryLine(f.project, { run, workflow, recovery: 'resume', attempt: 1, state: 'started' });
  writeDeliveryLine(f.project, { run, workflow, stopped });
  writeDeliveryLine(f.project, { run, workflow, artifacts, verdict: 'blocked', attempt: 1, stopped });
  const record = { run, provenance, status: 'failed', attempt: 1, stopped };
  const recordPath = path.join(artifacts, 'run-record.json');
  fs.writeFileSync(recordPath, JSON.stringify(record));

  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.equal(result.nextAction, startOver, result.reason);
  assert.match(result.reason, /stale source history: old-build started on release r1/);

  fs.writeFileSync(recordPath, JSON.stringify({ ...record, stopped: null }));
  const conflict = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(conflict.reason, /no managed host launch proof/);
  assert.notEqual(conflict.nextAction, startOver);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.resumed, []);
});

const buildRun = (run, receipt, extra = {}) => ({
  deliveryRuns: [{ run, workflow: 'hornbook-task', release: 'r1', deliveryLaunch: { task: 'DH-1', branch: `hb/${run}` } }],
  history: [{ task: 'DH-1', type: 'run', receipt }],
  receipts: { [receipt]: { task: 'DH-1', type: 'run', run, verdict: 'blocked', release: 'r1', ...extra } },
});

test('a REVIEW task never takes a groom run for its source attempt', async () => {
  const groomReceipt = 'receipts/DH-1/run/groom.json';
  const f = fixture({ stage: 'REVIEW', status: reviewStatus(),
    active: [{ id: 'groom-1', status: 'completed', workflow_name: 'hornbook-groom', user_message: 'DH-1' }],
    history: [{ task: 'DH-1', type: 'run', receipt: groomReceipt }],
    receipts: { [groomReceipt]: { task: 'DH-1', type: 'run', run: 'groom-1', verdict: 'passed' } },
    deliveryRuns: [{ run: 'groom-1', workflow: 'hornbook-groom', deliveryLaunch: { task: 'DH-1', branch: 'hb/groom-1' } }],
    journals: [{ j: { task: 'DH-1', phase: 'done', run: 'groom-1', launch: 'lg' } }] });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.doesNotMatch(result.reason ?? '', /groom-1/);
  assert.deepEqual(f.resumed, []);
  assert.deepEqual(f.calls, ['hornbook-task']);
});

test('a REVIEW task whose build run was spend-stopped or started on another release starts over, resuming nothing', async () => {
  const receipt = 'receipts/DH-1/run/stale.json';
  const cases = [
    { name: 'spend stop', config: buildRun('run-s', receipt, { stopped: 'cost limit 5 USD reached' }), match: /spend-stopped \(cost limit 5 USD reached\)/ },
    { name: 'other release', config: buildRun('run-o', receipt), match: /started on release r1, but the active release is r2/ },
  ];
  for (const { name, config, match } of cases) {
    const f = fixture({ stage: 'REVIEW', status: reviewStatus(), ...config });
    // A spend-stopped run is not resumable even on the active release.
    f.deps.active = () => ({ release: name === 'spend stop' ? 'r1' : 'r2' });
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked', name);
    assert.match(result.reason, match, name);
    assert.match(result.reason, /hb run hornbook-task --task DH-1 --as codex:worker/, name);
    // DH-741: it says what the new run does with those commits: implement only what is missing, then check and review them.
    assert.ok(result.reason.includes(ON_BRANCH), name);
    assert.equal(result.nextAction, startOver, name);
    assert.deepEqual(f.resumed, [], name);
    assert.deepEqual(f.calls, [], name);
  }
});

test('a REVIEW task whose resumed source run changes nothing names the start-over command, not hb deliver again', async () => {
  const f = fixture({ stage: 'REVIEW', status: reviewStatus(),
    deliveryRuns: [{ run: 'run-9', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-9' } }],
    resume: (run) => ({ run, verdict: 'unavailable', message: `source run ${run} cannot be resumed: started on an older release` }) });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.deepEqual(f.resumed, ['run-9']);
  assert.equal(result.nextAction, startOver);
  assert.match(result.reason, /hb run hornbook-task --task DH-1 --as codex:worker/);
  assert.doesNotMatch(`${result.reason} ${result.nextAction}`, /hb deliver DH-1/);
});

test('a REVIEW task with an unfinished integration directs its journal recovery, not a new run', async () => {
  const f = fixture({ stage: 'REVIEW', status: reviewStatus(),
    journals: [{ j: { task: 'DH-1', phase: 'checked', run: 'int-1', launch: 'l1', integration: 'main' } }] });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /unfinished integration: int-1/);
  assert.doesNotMatch(result.reason, /hb run hornbook-task --task DH-1/);
  assert.deepEqual(f.calls, []);
});

test('a REVIEW task resumes its one recorded source attempt before naming a new review run', async () => {
  const f = fixture({ stage: 'REVIEW', status: reviewStatus(),
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: (runId) => ({ run: runId, verdict: 'running', status: 'running' }) });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /hb run --wait run-8 --as codex:worker/);
  assert.doesNotMatch(result.reason, /hb run hornbook-task --task DH-1/);
  assert.deepEqual(f.resumed, ['run-8']);
  assert.deepEqual(f.calls, []);
});

test('other REVIEW blocks and separately claimed work keep their refusal', async () => {
  // An uncovered head alone now gets its review build (DH-1706); beside another gap it keeps the refusal.
  const otherReason = fixture({ stage: 'REVIEW', status: { ...reviewStatus(), gates: [{ into: 'VERIFY', ok: false, reasons: ['task branch head abcdef012345 is not covered by a review or recheck', 'receipts/DH-1/recheck.json: recheck by an implementer'] }] } });
  const untouched = await deliver(otherReason.project, 'DH-1', 'codex:worker', otherReason.deps);
  assert.equal(untouched.outcome, 'blocked');
  assert.equal(untouched.reason, 'task needs a different action before delivery');
  // DH-645: every blocked hb deliver names a next command; for this block it is the status route, never a new launch.
  assert.equal(untouched.nextAction, 'run hb task status DH-1 --json, fix what it reports, then run hb deliver DH-1 --as codex:worker again');
  assert.doesNotMatch(untouched.nextAction, /hb run hornbook-task/);
  assert.deepEqual(otherReason.calls, []);

  const claimed = fixture({ stage: 'REVIEW', status: reviewStatus(), claim: 'codex:other' });
  const claimResult = await deliver(claimed.project, 'DH-1', 'codex:worker', claimed.deps);
  assert.match(claimResult.reason, /actor does not hold the task claim/);
  assert.deepEqual(claimed.calls, []);

  const authority = fixture({ stage: 'REVIEW', status: reviewStatus(), coordinator: 'codex:other' });
  const authorityResult = await deliver(authority.project, 'DH-1', 'codex:worker', authority.deps);
  assert.match(authorityResult.reason, /actor is not the task coordinator or PO/);
  assert.deepEqual(authority.calls, []);
});

test('acceptance packet uses the reviewed run interpretations, not a later decision', async () => {
  const review = 'receipts/DH-1/review.json', run = 'receipts/DH-1/run.json', later = 'receipts/DH-1/later.json';
  const pinned = [{ question: 'coordinator: Which?', criterion: 1, answer: 'A' }];
  const f = fixture({
    stage: 'ACCEPTANCE',
    history: [{ type: 'verify', receipt: VERIFY }, { type: 'review', receipt: review }, { type: 'run', receipt: run }, { type: 'interpretation', receipt: later }],
    receipts: {
      [review]: { type: 'review', run: 'source', head: 'r'.repeat(40), findings: [] },
      [run]: { type: 'run', run: 'source', interpretations: pinned },
      [later]: { type: 'interpretation', answer: 'B' },
    },
  });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.deepEqual(result.packet.interpretations, pinned);
});

test('delivery uses real ledger settings and fails closed on damaged settings', async () => {
  const { project, remote } = setup(1);
  const ref = 'refs/heads/hb/backlog';
  for (const [content, automatic] of [[null, true], ['{}', true], ['{"admission":"declared"}', false], ['{"admission":"auto"}', true], ['{', false], ['null', false], ['[]', false], ['{"admission":"bad"}', false], ['{"parallel":{"max":0}}', false]]) {
    importCommits(remote, ref, [{ files: { 'hb.json': content } }]);
    const f = fixture({ admission: null });
    const stub = f.deps.task;
    f.deps.task = (p, args, opts) => {
      const result = stub(p, args, opts);
      if (args[0] === 'status') {
        const status = runTask(project, ['status', 'DH-1', '--json']);
        if (status.status !== 0) throw new Error(status.stderr);
        Object.assign(result, (({ admission, admissionError, parallelMax }) => ({ admission, admissionError, parallelMax }))(JSON.parse(status.stdout)));
      }
      return result;
    };
    let result;
    try { result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps); }
    catch (e) { assert.match(e.message, /hb\.json/); }
    assert.equal(f.calls.includes('hornbook-task'), automatic, `${content}: ${JSON.stringify(result)}`);
  }
  ledgerTask(project, ['set', 'parallel.max', '3'], { as: 'human:robert' });
  ledgerTask(project, ['set', 'admission', 'declared'], { as: 'human:robert' });
  const status = ledgerTask(project, ['status', 'DH-1', '--json']);
  const f = fixture({ admission: null, status: { admission: status.admission, parallelMax: status.parallelMax } });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(result.reason, /needs --admission/);
  assert.deepEqual(f.calls, []);
});

test('an admission error prevents automatic launches, but does not prevent resuming an existing run', async () => {
  const status = { admission: 'auto', admissionError: 'hb.json admission must be declared or auto', parallelMax: 3 };
  const f = fixture({ admission: null, status });
  const blocked = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.match(blocked.reason, /hb\.json admission/);
  assert.deepEqual(f.calls, []);
  const typed = fixture({ admission: 'reviewed instruction and capacity', status: { ...status, admission: null } });
  await deliver(typed.project, 'DH-1', 'codex:worker', typed.deps);
  assert.deepEqual(typed.calls, ['hornbook-task']);

  const resume = fixture({ admission: null, status: { ...status, admission: null },
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: { run: 'run-8', status: 'running', verdict: 'running' } });
  await deliver(resume.project, 'DH-1', 'codex:worker', resume.deps);
  assert.deepEqual(resume.calls, []);
  assert.deepEqual(resume.resumed, ['run-8']);
});

test('automatic delivery follow-up for newly open findings has no typed admission', async () => {
  for (const mode of ['auto', 'declared']) {
    let launched = false;
    const f = fixture({ status: { admission: mode, parallelMax: 3 } });
    const stub = f.deps.task, launch = f.deps.launch;
    f.deps.launch = async (...args) => { const result = await launch(...args); launched = true; return result; };
    f.deps.task = (...args) => {
      const result = stub(...args);
      if (launched && args[1][0] === 'status') result.open = { task: [], code: [finding()], owed: [] };
      return result;
    };
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.nextAction.includes('--admission'), mode === 'declared');
    assert.deepEqual(f.calls, ['hornbook-task']);
  }
});

// DH-892: the ledger setting `admission` auto. status --json carries the setting and the limit parallel.max; the default
// path (absent or declared) is covered by the tests above, whose expectations stay as they were.
const AUTO = { admission: 'auto', parallelMax: 3 };
const entriesOf = (f) => { const entries = []; f.deps.recordAdmission = (_project, entry) => entries.push(entry.admission); return entries; };

test('under admission auto, one call admits the build itself, goes on to the integration and hands over the packet', async () => {
  const f = fixture({ admission: null, status: AUTO, active: [{ id: 'other-run', status: 'running', workflow_name: 'hornbook-task', user_message: 'DH-9' }] });
  const entries = entriesOf(f);
  const said = [];
  f.deps.sayAdmission = (entry) => said.push(entry);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-integrate']);
  assert.deepEqual(entries.map((e) => e.workflow), ['hornbook-task', 'hornbook-integrate']);
  for (const e of entries) {
    assert.match(e.basis, /^automatic/);
    assert.match(e.basis, /active builds 1\b.*parallel\.max 3\b/);
    assert.equal(e.activeRuns[0].id, 'other-run');
  }
  assert.deepEqual(said, entries, 'the line shown is the line recorded');
  assert.equal(result.source.verdict, 'passed');
  assert.equal(result.integration.verdict, 'passed');
});

test('under admission auto, a typed --admission wins for the first new launch only; the integration after a build is admitted automatically', async () => {
  const f = fixture({ admission: 'typed instruction and capacity', status: AUTO, active: [{ id: 'other-run', status: 'running', workflow_name: 'hornbook-task', user_message: 'DH-9' }] });
  const entries = entriesOf(f);
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'acceptance-required');
  assert.deepEqual(entries.map((e) => [e.workflow, e.basis.startsWith('automatic')]), [['hornbook-task', false], ['hornbook-integrate', true]]);
  assert.equal(entries[0].basis, 'typed instruction and capacity');
  assert.match(entries[1].basis, /active builds 1\b.*parallel\.max 3\b/);
});

test('under admission auto, the build\'s typed text is not recorded for the integration, which lands at a reached limit', async () => {
  const f = fixture({ admission: '0 active of 1, room for the build', status: { admission: 'auto', parallelMax: 1 } });
  const entries = entriesOf(f);
  f.deps.runs = () => { const runs = f.calls.length ? [{ id: 'started-meanwhile', status: 'running', workflow_name: 'hornbook-task', user_message: 'DH-9' }] : []; return { runs, total: runs.length }; };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.equal(result.source.verdict, 'passed');
  assert.deepEqual(entries.map((e) => [e.workflow, e.basis.startsWith('automatic')]), [['hornbook-task', false], ['hornbook-integrate', true]]);
  assert.deepEqual(entries[1].activeRuns.map((r) => r.id), ['started-meanwhile']);
});

test('under admission auto, a typed --admission admits the integration when a resumed source used none', async () => {
  const f = fixture({ admission: 'typed for the integration', status: AUTO,
    deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: { run: 'run-8', verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } } });
  const entries = entriesOf(f);
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'acceptance-required');
  assert.deepEqual(entries.map((e) => [e.workflow, e.basis]), [['hornbook-integrate', 'typed for the integration']]);
});

test('under admission auto, a source that was resumed or continued is followed by the integration too', async () => {
  const run = { run: 'run-8', verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } };
  const proof = [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }];
  const resumed = fixture({ admission: null, status: AUTO, deliveryRuns: proof, resume: run });
  assert.equal((await deliver(resumed.project, 'DH-1', 'codex:worker', resumed.deps)).outcome, 'acceptance-required');
  assert.deepEqual([resumed.resumed, resumed.calls], [['run-8'], ['hornbook-integrate']]);

  const continued = fixture({ stage: 'REVIEW', admission: null, status: AUTO, deliveryRuns: proof, resume: run });
  continued.deps.continuation = () => ({ action: 'resume', run: 'run-8', reason: 'all exact items answered' });
  continued.deps.continueRun = async (_project, opts) => ({ started: { run: opts.runId } });
  const result = await deliver(continued.project, 'DH-1', 'codex:worker', continued.deps);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.deepEqual([continued.resumed, continued.calls], [['run-8'], ['hornbook-integrate']]);

  const review = fixture({ stage: 'REVIEW', admission: null, status: { ...reviewStatus(), ...AUTO }, deliveryRuns: proof, resume: run });
  const reviewed = await deliver(review.project, 'DH-1', 'codex:worker', review.deps);
  assert.equal(reviewed.outcome, 'acceptance-required', JSON.stringify(reviewed));
  assert.deepEqual([review.resumed, review.calls], [['run-8'], ['hornbook-integrate']]);
});

test('under admission auto, a source that did not reach VERIFY or is still running is still a stop', async () => {
  const failed = fixture({ admission: null, status: AUTO, sourceVerdict: 'failed' });
  assert.equal((await deliver(failed.project, 'DH-1', 'codex:worker', failed.deps)).outcome, 'blocked');
  assert.deepEqual(failed.calls, ['hornbook-task']);
  const waiting = fixture({ admission: null, status: AUTO, deliveryRuns: [{ run: 'run-8', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
    resume: { run: 'run-8', verdict: 'running', status: 'running' } });
  assert.equal((await deliver(waiting.project, 'DH-1', 'codex:worker', waiting.deps)).outcome, 'blocked');
  assert.deepEqual(waiting.calls, []);
});

test('under admission auto, as many active builds as parallel.max launch nothing and name the runs and the limit', async () => {
  const active = [{ id: 'run-a', status: 'running', workflow_name: 'hornbook-task', user_message: 'DH-9' }, { id: 'run-b', status: 'pending', workflow_name: 'hornbook-task', user_message: 'DH-9' }];
  for (const parallelMax of [2, 1]) {
    const f = fixture({ admission: null, active, status: { admission: 'auto', parallelMax } });
    const entries = entriesOf(f);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked', `parallel.max ${parallelMax}`);
    assert.match(result.reason, /needs --admission/);
    assert.match(result.reason, new RegExp(`2 builds are active and parallel\\.max is ${parallelMax}`));
    assert.deepEqual(result.activeRuns.map((r) => r.id), ['run-a', 'run-b']);
    assert.deepEqual([f.calls, entries], [[], []]);
  }
});

test('under admission auto, a finished task lands while the active builds fill the limit, and the record names them', async () => {
  const active = [{ id: 'run-a', status: 'running', workflow_name: 'hornbook-task', user_message: 'DH-9' }, { id: 'run-b', status: 'pending', workflow_name: 'hornbook-task', user_message: 'DH-9' }];
  const f = fixture({ stage: 'VERIFY', admission: null, active, status: { admission: 'auto', parallelMax: 2 } });
  const entries = entriesOf(f);
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.deepEqual([f.calls, entries.map((e) => e.workflow)], [['hornbook-integrate'], ['hornbook-integrate']]);
  assert.match(entries[0].basis, /^automatic.*landing takes no build place.*active builds 2\b.*parallel\.max 2\b/);
  assert.deepEqual(entries[0].activeRuns.map((r) => r.id), ['run-a', 'run-b']);
});

test('under admission auto, grooms take no build place: only active builds count against parallel.max, as for hb run', async () => {
  const row = (workflow, i, status = 'running') => ({ id: `run-${workflow}-${i}`, status, workflow_name: workflow, user_message: `Backlog task DH-${i + 2} (version v): other` });
  const grooms = [0, 1].map((i) => row('hornbook-groom', i));
  for (const [stage, calls] of [['VERIFY', ['hornbook-integrate']], ['IMPLEMENTING', ['hornbook-task', 'hornbook-integrate']]]) {
    for (const active of [grooms, [...grooms, row('hornbook-task', 2), row('hornbook-task', 3, 'paused')]]) {
      const f = fixture({ stage, admission: null, active, status: { admission: 'auto', parallelMax: 2 } });
      const entries = entriesOf(f);
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(result.outcome, 'acceptance-required', `${stage} ${JSON.stringify(result)}`);
      assert.deepEqual(f.calls, calls);
      for (const e of entries) assert.deepEqual(e.activeRuns.map((r) => r.id), active.map((r) => r.id), 'the record still names every active run');
    }
  }
  const active = [...grooms, row('hornbook-task', 2), row('hornbook-task', 3)], status = { admission: 'auto', parallelMax: 2 };
  const full = fixture({ admission: null, active, status });
  const refused = await deliver(full.project, 'DH-1', 'codex:worker', full.deps);
  assert.equal(refused.outcome, 'blocked');
  assert.match(refused.reason, /2 builds are active and parallel\.max is 2/);
  assert.deepEqual(full.calls, []);
  const landing = fixture({ stage: 'VERIFY', admission: null, active, status });
  assert.equal((await deliver(landing.project, 'DH-1', 'codex:worker', landing.deps)).outcome, 'acceptance-required');
  assert.deepEqual(landing.calls, ['hornbook-integrate']);
});

test('under admission auto, a groom or a weighing counts every active or paused run against parallel.max, not only builds', async () => {
  const row = (workflow, i, status = 'running') => ({ id: `run-${i}`, status, workflow_name: workflow, user_message: `Backlog task DH-${i + 2} (version v): other` });
  const grooms = [0, 1, 2].map((i) => row('hornbook-groom', i));
  const auto = { admission: 'auto', parallelMax: 3 };
  const starts = {
    'hornbook-groom': (active) => unready({ admission: null, runs: active, setting: auto }),
    'hornbook-adjudicate': (active) => weighingFixture({ admission: null, active, status: { ...OPEN_CODE, ...auto } }),
  };
  for (const [workflow, start] of Object.entries(starts)) {
    for (const active of [grooms, [grooms[0], row('hornbook-groom', 1, 'paused'), row('hornbook-task', 2)]]) {
      const f = start([...active]);
      const entries = entriesOf(f);
      const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
      assert.equal(result.outcome, 'blocked', `${workflow} ${JSON.stringify(result)}`);
      assert.match(result.reason, new RegExp(`new ${workflow} launch needs --admission.*3 runs are active and parallel\\.max is 3`));
      assert.deepEqual(result.activeRuns.map((r) => r.id), ['run-0', 'run-1', 'run-2']);
      assert.deepEqual([f.calls, entries], [[], []]);
    }
    const room = start(grooms.slice(0, 2));
    const entries = entriesOf(room);
    await deliver(room.project, 'DH-1', 'codex:worker', room.deps);
    assert.deepEqual(room.calls, [workflow]);
    assert.match(entries[0].basis, /^automatic.*active runs 2\b.*parallel\.max 3\b/);
  }
});

test('under admission auto, one call builds and lands a task also when another build takes the last place meanwhile', async () => {
  const f = fixture({ admission: null, status: { admission: 'auto', parallelMax: 1 } });
  f.deps.runs = () => { const runs = f.calls.length ? [{ id: 'manual', status: 'running', workflow_name: 'hornbook-task', user_message: 'DH-9' }] : []; return { runs, total: runs.length }; };
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.equal(result.source.verdict, 'passed');
  assert.deepEqual(f.calls, ['hornbook-task', 'hornbook-integrate']);
});

test('an absent, declared or unreadable admission setting keeps the second launch behind a typed admission', async () => {
  for (const status of [{}, { admission: 'declared', parallelMax: 3 }, { admission: 'automatic', parallelMax: 3 }]) {
    const f = fixture({ status });
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'admission-required', JSON.stringify(status));
    assert.deepEqual(f.calls, ['hornbook-task']);
  }
});

// DH-894: an unclaimed READY task. The claim command is a seam of `task`: it records the call and either refuses with `refusal` or
// gives the claim to the actor, after which the task reads as IMPLEMENTING under that actor. `order` shows the claim before the launch.
function unclaimed({ refusal, po, ...config } = {}) {
  const f = fixture({ stage: 'READY', claim: null, ...config });
  const claims = [], order = [];
  let holder = null;
  const read = f.deps.task, launch = f.deps.launch;
  f.deps.task = (project, args) => {
    if (args[0] === 'claim') {
      claims.push(args);
      order.push('claim');
      if (refusal) throw new Error(`task claim: ${refusal}`);
      holder = args[args.indexOf('--as') + 1];
      return '';
    }
    const res = read(project, args);
    if (po && args[0] === 'show') res.meta.po = po;
    if (holder && args[0] === 'status') { res.claim = { actor: { id: holder } }; if (res.stage === 'READY') res.stage = 'IMPLEMENTING'; }
    return res;
  };
  f.deps.launch = (project, workflow, ...rest) => { order.push(`launch ${workflow}`); return launch(project, workflow, ...rest); };
  return { ...f, claims, order, entries: entriesOf(f) };
}

test('delivering an unclaimed READY task claims it for its coordinator and builds it in the same call, under one admission', async () => {
  const f = unclaimed();
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'admission-required', JSON.stringify(result));
  assert.deepEqual(f.claims, [['claim', 'DH-1', '--as', 'codex:worker']]);
  assert.deepEqual(f.order, ['claim', 'launch hornbook-task']);
  assert.deepEqual(f.entries.map((e) => [e.workflow, e.basis]), [['hornbook-task', 'coordinator confirmed the project instruction and capacity']]);
  assert.equal(result.status.claim.actor.id, 'codex:worker');
});

test('a PO who is not the coordinator claims an unclaimed READY task and builds it in the same call', async () => {
  const f = unclaimed({ coordinator: 'codex:other', po: 'codex:worker' });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'admission-required');
  assert.deepEqual(f.order, ['claim', 'launch hornbook-task']);
  assert.equal(f.entries.length, 1);
});

test('under admission auto, one call claims, builds and integrates an unclaimed READY task, admitting only the build by its own entry', async () => {
  const f = unclaimed({ admission: null, status: AUTO });
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.deepEqual(f.order, ['claim', 'launch hornbook-task', 'launch hornbook-integrate']);
  assert.deepEqual(f.entries.map((e) => e.workflow), ['hornbook-task', 'hornbook-integrate']);
});

test('a refused claim blocks with the claim\'s own text and launches and admits nothing', async () => {
  for (const refusal of ['DH-1: dependency DH-2 is not DONE', 'DH-1 paths overlap DH-3, codex:other: src/a.mjs (DH-1) and src/a.mjs (DH-3)', 'codex:worker does not match implementer human:someone']) {
    const f = unclaimed({ refusal });
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.ok(result.reason.includes(refusal), result.reason);
    assert.match(result.nextAction, /hb task status DH-1 --json.*hb deliver DH-1 --as codex:worker again/);
    assert.deepEqual(f.order, ['claim']);
    assert.deepEqual(f.entries, []);
  }
});

test('an actor that is neither the coordinator nor the PO claims nothing and gets today\'s refusal', async () => {
  for (const [actor, config] of [['codex:worker', { coordinator: 'codex:other' }], ['pool:agents', { coordinator: 'pool:agents' }]]) {
    const f = unclaimed(config);
    const result = await deliver(f.project, 'DH-1', actor, f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.equal(result.reason, 'actor does not hold the task claim');
    assert.deepEqual(f.order, []);
    assert.deepEqual(f.entries, []);
  }
});

test('a paused or parent task is not claimed by delivery and keeps its refusal', async () => {
  for (const [config, reason] of [
    [{ status: { condition: 'PAUSED' } }, 'task is paused'],
    [{ status: { children: ['DH-2'] } }, 'parent task: deliver its children separately'],
  ]) {
    const f = unclaimed(config);
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.reason, reason);
    assert.deepEqual(f.order, [], reason);
  }
});

test('a claim made by delivery is kept when the admission stops the build, and the rerun builds without claiming again', async () => {
  const f = unclaimed({ admission: null });
  const first = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(first.outcome, 'blocked');
  assert.match(first.reason, /needs --admission/);
  assert.equal(first.status.claim.actor.id, 'codex:worker');
  assert.deepEqual(f.order, ['claim']);
  f.deps.admission = 'typed instruction and capacity';
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'admission-required');
  assert.deepEqual(f.order, ['claim', 'launch hornbook-task']);
});

// DH-895: an unclaimed IDEA or REFINING task. Delivery drafts it with one groom and stops at the PO's approval, which it never records.
// The fixture wraps the task script (what the READY gate says, the groomed sections, the goalFit setting), the run list, the journal of
// recorded runs and the groom launch, whose result `after` applies to the task the way a recorded groom would.
const NEEDS_APPROVAL = ['no PO approval for the current version'];
const MUCH_MISSING = ['no Acceptance Criteria', 'no grill of the current version'];
const SECTIONS = { description: 'the groomed description', scope: 'the groomed scope', excluded: 'the groomed exclusions', acceptance: '- [ ] #1 the groomed criterion' };
const groomArtifacts = ({ version = 'v', drafts = 0 } = {}) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'groom-'));
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({ id: 'DH-1', version }));
  if (drafts) {
    fs.mkdirSync(path.join(dir, 'rounds', '1', 'split'), { recursive: true });
    for (let i = 1; i <= drafts; i++) fs.writeFileSync(path.join(dir, 'rounds', '1', 'split', `${i}.md`), 'a child draft');
  }
  return dir;
};
const groomRun = (id, status, started = '2026-01-01T00:00:00.000Z') => ({ id, workflow_name: 'hornbook-groom', status, started_at: started, user_message: 'DH-1\nRun input: none' });
const recordedRun = (run, verdict, artifacts) => ({ run, workflow: 'hornbook-groom', verdict, at: '2026-01-01T00:10:00.000Z', artifacts });
const draftOf = (run, taskVersion = 'v') => ({ history: [{ task: 'DH-1', type: 'draft', receipt: `receipts/DH-1/draft/${run}.json` }], receipts: { [`receipts/DH-1/draft/${run}.json`]: { type: 'draft', run, taskVersion } } });

function unready({ stage = 'REFINING', reasons = MUCH_MISSING, runs = [], journal = [], after = {}, groom = {}, setting = {}, ...config } = {}) {
  const f = fixture({ stage, claim: null, active: runs, ...config });
  let patch = { gates: [{ into: 'READY', ok: false, reasons }], ...setting };
  const writes = [], launched = [];
  const read = f.deps.task, launch = f.deps.launch, resume = f.deps.resume;
  f.deps.task = (project, args, opts) => {
    if (!['show', 'status', 'history', 'findings'].includes(args[0])) writes.push(args);
    const res = read(project, args, opts);
    if (args[0] === 'show') return { ...res, sections: SECTIONS };
    return args[0] === 'status' ? { ...res, ...patch } : res;
  };
  f.deps.journal = () => journal;
  f.deps.launch = async (project, workflow, message, opts) => {
    if (workflow !== 'hornbook-groom') return launch(project, workflow, message, opts);
    f.calls.push(workflow);
    launched.push(opts);
    patch = { ...patch, ...after };
    runs.push(groomRun('groom-new', 'completed'));
    return { run: 'groom-new', status: 'completed', verdict: 'passed', problems: [], recorded: { proposalApplied: true, status: 'REFINING' }, artifacts: groomArtifacts(), ...groom };
  };
  f.deps.resume = async (project, runId) => {
    if (!runId.startsWith('groom')) return resume(project, runId);
    f.resumed.push(runId);
    patch = { ...patch, ...after };
    return { run: runId, status: 'completed', verdict: 'passed', problems: [], recorded: { proposalApplied: true, status: 'REFINING' }, artifacts: groomArtifacts(), ...groom };
  };
  return { ...f, writes, launched, entries: entriesOf(f), setPatch: (more) => { patch = { ...patch, ...more }; } };
}
const unreadyCall = (f, actor = 'codex:worker', extra = {}) => deliver(f.project, 'DH-1', actor, { ...f.deps, ...extra });

test('an unclaimed IDEA or REFINING task with much missing gets one groom under one admission, waited for and recorded, and the call ends at the PO\'s approval (AC 1, 3)', async () => {
  for (const stage of ['IDEA', 'REFINING']) {
    const f = unready({ stage, after: { gates: [{ into: 'READY', ok: false, reasons: NEEDS_APPROVAL }] } });
    const result = await unreadyCall(f);
    assert.equal(result.outcome, 'approval-required', `${stage} ${JSON.stringify(result)}`);
    assert.deepEqual(f.calls, ['hornbook-groom']);
    assert.deepEqual(f.launched.map((o) => [o.task, o.actor, typeof o.onNamed]), [['DH-1', 'codex:worker', 'function']]);
    assert.deepEqual(f.launched.map((o) => o.namingMs), [300000], 'the groom holds the project lock until named, so it is bounded (DH-938)');
    assert.deepEqual(f.entries.map((e) => [e.workflow, e.basis]), [['hornbook-groom', 'coordinator confirmed the project instruction and capacity']]);
    assert.deepEqual(f.writes, [], 'delivery approves and claims nothing');
  }
});

test('the groom launch needs the typed admission like every launch, and a refused admission launches nothing', async () => {
  const f = unready({ admission: null });
  const result = await unreadyCall(f);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /new hornbook-groom launch needs --admission/);
  assert.deepEqual([f.calls, f.entries, f.writes], [[], [], []]);
});

test('approval-required carries the groomed sections and the exact hb task ready command, on a repeat call with no launch (AC 3)', async () => {
  const f = unready({ reasons: NEEDS_APPROVAL });
  f.deps.admission = '';
  for (let call = 0; call < 2; call++) {
    const result = await unreadyCall(f);
    assert.equal(result.outcome, 'approval-required');
    assert.deepEqual(result.sections, SECTIONS);
    assert.equal(result.version, 'v');
    assert.equal(result.command, 'hb task ready DH-1 --channel "<your decision and where>" --as human:po');
    assert.ok(result.nextAction.endsWith(result.command));
    assert.equal(result.goalFitCommand, undefined);
  }
  assert.deepEqual([f.calls, f.entries, f.writes, f.resumed], [[], [], [], []]);
});

test('with goalFit required and no goal fit recorded, approval-required names the goal-fit command before hb task ready (AC 4)', async () => {
  const goalFit = 'hb task goal-fit DH-1 yes|partly|no "<reason>" --as codex:worker';
  const required = await unreadyCall(unready({ reasons: NEEDS_APPROVAL, setting: { goalFit: 'required', goalFitRecorded: false } }));
  assert.equal(required.outcome, 'approval-required');
  assert.equal(required.goalFitCommand, goalFit);
  assert.ok(required.nextAction.includes(goalFit) && required.nextAction.indexOf(goalFit) < required.nextAction.indexOf(required.command), required.nextAction);
  // Recorded, or only a warning: the one approval command.
  for (const setting of [{ goalFit: 'required', goalFitRecorded: true }, { goalFit: 'warn', goalFitRecorded: false }]) {
    const result = await unreadyCall(unready({ reasons: NEEDS_APPROVAL, setting }));
    assert.deepEqual([result.outcome, result.goalFitCommand], ['approval-required', undefined], JSON.stringify(setting));
  }
});

test('a groom that is running, or finished and not recorded, is waited for and recorded, and no second groom is launched beside it (AC 2)', async () => {
  for (const [run, expected] of [[groomRun('groom-live', 'running'), 'groom-live'], [groomRun('groom-paused', 'paused'), 'groom-paused'], [groomRun('groom-done', 'completed'), 'groom-done'], [groomRun('groom-failed', 'failed'), 'groom-failed']]) {
    const f = unready({ runs: [run], after: { gates: [{ into: 'READY', ok: false, reasons: NEEDS_APPROVAL }] } });
    const result = await unreadyCall(f);
    assert.equal(result.outcome, 'approval-required', `${expected} ${JSON.stringify(result)}`);
    assert.deepEqual([f.resumed, f.calls, f.entries], [[expected], [], []]);
  }
  // A recorded groom, a cancelled one and another task's are none of the three.
  const f = unready({ reasons: NEEDS_APPROVAL, runs: [groomRun('groom-old', 'completed'), groomRun('groom-cancelled', 'cancelled'), { ...groomRun('other', 'running'), user_message: 'DH-2' }], journal: [recordedRun('groom-old', 'passed', null)] });
  assert.equal((await unreadyCall(f)).outcome, 'approval-required');
  assert.deepEqual([f.resumed, f.calls], [[], []]);
});

test('open task findings at the start of a call are weighed, never groomed over; confirming them goes on to the PO\'s approval (AC 5)', async () => {
  const f = unready({ reasons: NEEDS_APPROVAL, status: { open: { task: [{ finding: 'T1' }], code: [] } } });
  const shown = await unreadyCall(f);
  assert.equal(shown.outcome, 'confirmation-required', JSON.stringify(shown));
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
  const confirmed = await unreadyCall(f, 'codex:worker', { digest: shown.proposal.digest });
  assert.deepEqual(f.confirmations.map((c) => c.digest), [shown.proposal.digest]);
  assert.equal(confirmed.outcome, 'approval-required', JSON.stringify(confirmed));
  assert.deepEqual(f.calls, ['hornbook-adjudicate']);
  assert.deepEqual(f.writes, []);
  // A task with much missing is weighed, not groomed, while a finding is open.
  const more = unready({ status: { open: { task: [{ finding: 'T1' }], code: [] } } });
  assert.equal((await unreadyCall(more)).outcome, 'confirmation-required');
  assert.deepEqual(more.calls, ['hornbook-adjudicate']);
});

test('a PO who is not the coordinator gets the adjudication instruction, and nothing is launched (AC 5)', async () => {
  const f = unready({ coordinator: 'codex:other', status: { open: { task: [{ finding: 'T1' }], code: [] } } });
  const result = await unreadyCall(f, 'human:po');
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /findings need coordinator adjudication; run hb run hornbook-adjudicate --task DH-1 --subject task --as human:po/);
  assert.deepEqual([f.calls, f.entries], [[], []]);
});

test('findings the groom just recorded end the call at a stop naming hb deliver, with no weighing or second launch (AC 5)', async () => {
  for (const waiting of [false, true]) {
    const f = unready({ runs: waiting ? [groomRun('groom-live', 'running')] : [], after: { open: { task: [{ finding: 'T1' }], code: [] } } });
    const result = await unreadyCall(f);
    assert.equal(result.outcome, 'blocked', JSON.stringify(result));
    assert.match(result.nextAction, /^hb deliver DH-1 --as codex:worker --admission /);
    assert.deepEqual(f.calls, waiting ? [] : ['hornbook-groom']);
    assert.deepEqual(f.entries.map((e) => e.workflow), waiting ? [] : ['hornbook-groom']);
  }
});

test('a groom that failed, was blocked, left the task unsettled or applied nothing ends blocked naming the run and hb run --check, launching nothing more (AC 6)', async () => {
  const check = 'hb run --check groom-new --as codex:worker';
  // DH-3083: again, whether the reason names the command that refines the text again: not where the run left open findings to
  // weigh, or a draft that waits for something else. A run at its round limit is recorded blocked and leaves both.
  const again = true, drafted = true, open = { task: [{ finding: 'T1' }], code: [] };
  for (const [groom, cause, left = {}] of [
    [{ verdict: 'blocked', problems: ['gate final-gate is failed'] }, /did not pass \(blocked\): gate final-gate is failed/, { again }],
    [{ verdict: 'failed', message: 'node draft failed' }, /did not pass \(failed\): node draft failed/, { again }],
    [{ verdict: 'blocked', problems: ['gate final-gate is failed'] }, /did not pass \(blocked\)/, { open }],
    [{ verdict: 'blocked', problems: ['gate final-gate is failed'] }, /did not pass \(blocked\)/, { drafted }],
    [{ verdict: 'paused' }, /did not pass \(paused\)/],
    [{ status: 'failed', verdict: 'blocked', outcome: 'limit-reached', limit: 3, problems: ['gate final-gate is failed'] }, /left DH-1 unsettled: it reached its round limit of 3 rounds/, { drafted, open }],
    [{ recorded: { refused: 'round 2 evidence is missing' } }, /applied no proposal \(round 2 evidence is missing\)/],
    [{ recorded: { proposalApplied: false } }, /applied no proposal/],
  ]) {
    const draft = draftOf('groom-new'), history = [];
    const f = unready({ groom, history, receipts: draft.receipts, after: { gates: [{ into: 'READY', ok: false, reasons: NEEDS_APPROVAL }], ...(left.open && { open }) } });
    const { launch } = f.deps;
    f.deps.launch = (...args) => { if (left.drafted) history.push(...draft.history); return launch(...args); };
    const result = await unreadyCall(f);
    assert.equal(result.outcome, 'blocked', JSON.stringify(groom));
    assert.match(result.reason, cause);
    assert.equal(result.run, 'groom-new');
    assert.equal(result.nextAction, check);
    assert.equal(result.reason.includes('hb run hornbook-groom --task DH-1 --as codex:worker'), !!left.again, result.reason);
    assert.deepEqual(f.calls, ['hornbook-groom']);
  }
});

test('a groom that split the task ends blocked with the child-drafts handoff, also on a repeat call (AC 6)', async () => {
  const f = unready({ groom: { artifacts: groomArtifacts({ drafts: 2 }) }, after: { gates: [{ into: 'READY', ok: false, reasons: NEEDS_APPROVAL }] } });
  const result = await unreadyCall(f);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /groom run groom-new split DH-1 into child drafts/);
  assert.equal(result.nextAction, 'hb task split DH-1 --run groom-new --as codex:worker');
  assert.deepEqual(f.calls, ['hornbook-groom']);
  // The version came from that recorded groom: a repeat call reads its drafts again and launches nothing.
  const again = unready({ reasons: NEEDS_APPROVAL, ...draftOf('groom-split'), journal: [recordedRun('groom-split', 'passed', groomArtifacts({ drafts: 2 }))], runs: [groomRun('groom-split', 'completed')] });
  const repeat = await unreadyCall(again);
  assert.equal(repeat.outcome, 'blocked');
  assert.equal(repeat.nextAction, 'hb task split DH-1 --run groom-split --as codex:worker');
  assert.deepEqual(again.calls, []);
});

test('a version a recorded groom produced, with a reason other than the PO\'s approval, ends blocked with the gate\'s reasons and launches nothing (AC 6)', async () => {
  const reasons = ['no grill of the current version', 'no PO approval for the current version'];
  const f = unready({ reasons, ...draftOf('groom-old'), runs: [groomRun('groom-old', 'completed')], journal: [recordedRun('groom-old', 'passed', groomArtifacts())] });
  f.deps.admission = '';
  const result = await unreadyCall(f);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /DH-1 is not READY: no grill of the current version; no PO approval for the current version \(its current version came from groom run groom-old\)/);
  assert.match(result.nextAction, /hb task status DH-1 --json/);
  assert.deepEqual([f.calls, f.entries, f.resumed], [[], [], []]);
  // The same after a groom of this call: the READY gate names more than the approval.
  const after = unready({ after: { gates: [{ into: 'READY', ok: false, reasons }] } });
  const ended = await unreadyCall(after);
  assert.equal(ended.outcome, 'blocked');
  assert.match(ended.reason, /DH-1 is not READY after groom run groom-new: no grill of the current version; no PO approval/);
  assert.deepEqual(after.calls, ['hornbook-groom']);
});

test('a recorded groom that failed on this very version stops with its run named, and a changed version may be groomed again', async () => {
  for (const verdict of ['blocked', 'unsettled']) {
    const f = unready({ runs: [groomRun('groom-bad', 'failed')], journal: [recordedRun('groom-bad', verdict, groomArtifacts({ version: 'v' }))] });
    const result = await unreadyCall(f);
    assert.equal(result.outcome, 'blocked', verdict);
    assert.match(result.reason, new RegExp(`groom run groom-bad of this version of DH-1 was recorded ${verdict}; delivery starts no second groom`));
    assert.ok(result.reason.includes('hb run --check groom-bad --as codex:worker'), result.reason);
    assert.equal(result.nextAction, 'hb run hornbook-groom --task DH-1 --as codex:worker');
    assert.deepEqual([f.calls, f.entries], [[], []]);
    // A hold keeps back a refinement by hand too, so it is named instead.
    const held = unready({ runs: [groomRun('groom-bad', 'failed')], journal: [recordedRun('groom-bad', verdict, groomArtifacts({ version: 'v' }))], setting: { groomHold: { reason: 'waits for the diary project' } } });
    const stopped = await unreadyCall(held);
    assert.match(stopped.reason, /held from grooming \(waits for the diary project\); it is refined again once hb task groom-hold DH-1 --clear/);
    assert.ok(!JSON.stringify(stopped).includes('hornbook-groom'), JSON.stringify(stopped));
  }
  // The task was edited after that groom, or the run's evidence cannot be read: it names another version, so one new groom runs.
  for (const artifacts of [groomArtifacts({ version: 'older' }), null]) {
    const f = unready({ runs: [groomRun('groom-bad', 'failed')], journal: [recordedRun('groom-bad', 'blocked', artifacts)], after: { gates: [{ into: 'READY', ok: false, reasons: NEEDS_APPROVAL }] } });
    assert.equal((await unreadyCall(f)).outcome, 'approval-required');
    assert.deepEqual(f.calls, ['hornbook-groom']);
  }
  // A retired run is no failure of the version.
  const retired = unready({ runs: [groomRun('groom-gone', 'failed')], journal: [{ run: 'groom-gone', retired: true, reason: 'no artifacts', by: 'codex:worker', retiredAt: '2026-01-01T00:00:00.000Z' }], after: { gates: [{ into: 'READY', ok: false, reasons: NEEDS_APPROVAL }] } });
  assert.equal((await unreadyCall(retired)).outcome, 'approval-required');
  assert.deepEqual(retired.calls, ['hornbook-groom']);
});

test('--digest confirms only a weighing: with no open findings or an unrecorded groom it confirms nothing and launches nothing', async () => {
  const none = unready({ reasons: NEEDS_APPROVAL });
  const idle = await unreadyCall(none, 'codex:worker', { digest: 'a'.repeat(64) });
  assert.equal(idle.outcome, 'blocked');
  assert.match(idle.reason, /has none open; nothing confirmed/);
  const waiting = unready({ runs: [groomRun('groom-live', 'running')] });
  const held = await unreadyCall(waiting, 'codex:worker', { digest: 'a'.repeat(64) });
  assert.equal(held.outcome, 'blocked');
  assert.match(held.reason, /groom run groom-live of DH-1 is not recorded yet/);
  assert.deepEqual([none.calls, none.confirmations, waiting.calls, waiting.resumed, waiting.confirmations], [[], [], [], [], []]);
});

test('an actor that is neither the coordinator nor the PO, a task claimed by another actor, and pool:agents keep today\'s refusals (DoD 2)', async () => {
  for (const [config, actor, reason] of [
    [{ coordinator: 'codex:other' }, 'codex:worker', 'actor does not hold the task claim'],
    [{ coordinator: 'pool:agents' }, 'pool:agents', 'actor does not hold the task claim'],
    [{ claim: 'codex:other' }, 'codex:worker', 'actor does not hold the task claim'],
    [{ status: { condition: 'PAUSED' } }, 'codex:worker', 'task is paused'],
    [{ status: { children: ['DH-2'] } }, 'codex:worker', 'parent task: deliver its children separately'],
  ]) {
    const f = unready(config);
    const result = await unreadyCall(f, actor);
    assert.equal(result.reason, reason, JSON.stringify(config));
    assert.deepEqual([f.calls, f.entries, f.resumed, f.writes], [[], [], [], []]);
  }
});

// --- DH-1175: a paused decision run accepts an interpretation and is answered in place ---
const RUN_UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const DECISION_ITEM = 'coordinator: use the recorded path';

// The engine versions the answer fixtures pin: the run's own release, and a newer release that becomes active.
const RUN_ENGINE = '0.16.0';
const NEW_ENGINE = '0.17.1';

// The artifacts a paused decision run leaves: provenance, pinned task context, the pending stop and the empty run input.
// The run started on release `release`, whose installed copy verifies against its content hash and pins `engine`.
function pausedDecisionRun(project, {
  items = [DECISION_ITEM], version, run = RUN_UUID, release = 'test', engine = RUN_ENGINE,
  activeRelease = release, activeExtra = {}, workflow, claudeStep = false, claude,
} = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'decision-'));
  const art = path.join(root, 'artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  const relDir = path.join(project, `.harness/releases/${release}`);
  fs.rmSync(relDir, { recursive: true, force: true });
  fs.mkdirSync(relDir, { recursive: true });
  if (workflow) {
    const dir = path.join(relDir, 'archon/hornbook/hornbook-task');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'hornbook-task.yaml'), workflow);
  }
  const content = treeHash(relDir);
  const builder = { fingerprint: 'builder' };
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({
    id: release, lockFingerprint: 'lock', builder, content,
    ...(claudeStep && { archon: { provider: 'claude' } }),
    tools: { archon: { version: engine, bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } },
  }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: activeRelease, history: [], ...activeExtra }));
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run, workflow: 'hornbook-task', release, lockFingerprint: 'lock', builder, criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) } }));
  fs.writeFileSync(path.join(art, 'task-context.json'), JSON.stringify({ id: 'DH-1', version }));
  fs.writeFileSync(path.join(art, 'implement-stop.json'), JSON.stringify({ coordinatorItems: items, remaining: items }));
  fs.writeFileSync(path.join(art, 'run-input.json'), JSON.stringify([]));
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run, workflow: 'hornbook-task', verdict: 'paused', artifacts: art, ...(claude && { claudeConfig: claude }) }) + '\n');
  return { root, art, transcript: path.join(root, 'logs', `${run}.jsonl`) };
}
const interpretArgs = (run, item, extra) => ['interpret', 'DH-1', '--run', run, '--question', item,
  ...(extra ?? ['--criterion', '1', '--answer', 'Keep the recorded path.', '--widen-scope', 'no'])];

test('a paused run records an interpretation from its provenance and stop evidence, and keeps the PO and scope refusals', () => {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const po = show.meta.po ?? 'claude:coord';
  pausedDecisionRun(project, { version: show.version });
  assert.match(ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: 'codex:other', fail: true }), /only the PO or its recorded delegate/);
  assert.match(ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM, ['--criterion', '1', '--answer', 'x', '--widen-scope', 'yes']), { as: po, fail: true }), /widens scope/);
  ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po });
  const recorded = (ledgerTask(project, ['show', 'DH-1', '--no-fetch', '--json']).interpretations ?? []).find((d) => d.run === RUN_UUID && d.question === DECISION_ITEM);
  assert.deepEqual([recorded?.answer, recorded?.taskVersion], ['Keep the recorded path.', show.version]);
  assert.throws(() => ledgerTask(project, interpretArgs(RUN_UUID, 'coordinator: another item'), { as: po }), /does not contain that coordinator item/);
});

test('hb run --answer pins every recorded answer, calls Archon with the wait occurrence, and journals the wait times', async () => {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const po = show.meta.po ?? 'claude:coord';
  const paused = pausedDecisionRun(project, { version: show.version });
  ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po });
  const calls = [];
  let answered = false;
  const read = (_project, args) => {
    if (args.includes('--events')) {
      return { events: [
        { event_type: 'node_started', step_name: 'implement-decision-wait', created_at: '2026-01-01T00:00:00.000Z', data: { attempt: { startedAt: '2026-01-01T00:00:00.000Z' } } },
        { event_type: 'wait_answered', step_name: 'implement-decision-wait', created_at: '2026-01-01T00:01:00.000Z', data: { occurrence: 'occ-1' } },
        { event_type: 'wait_completed', step_name: 'implement-decision-wait', created_at: '2026-01-01T00:01:02.000Z', data: { waited_ms: 62000 } },
      ] };
    }
    return { id: RUN_UUID, workflow_name: 'hornbook-task', status: answered ? 'running' : 'paused', transcript_path: paused.transcript,
      metadata: answered ? {} : { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' } } };
  };
  let childEnv = null;
  const exec = (bin, args, opts) => { calls.push([bin, ...args]); childEnv = opts.env; answered = true; return { once: (event, cb) => { if (event === 'spawn') setImmediate(cb); }, unref: () => {} }; };
  // The harness run this test runs in exports these already; drop them so only the answer route can supply them.
  const saved = {};
  for (const k of ['HB_INTEGRATION_BRANCH', 'HB_READONLY', 'HB_CLI', 'DISABLE_AUTOUPDATER', 'GIT_CONFIG_GLOBAL', 'HB_RUN_GIT_CONFIG_GLOBAL']) { saved[k] = process.env[k]; delete process.env[k]; }
  let result;
  try {
    result = await sourceApi.answerRun(project, RUN_UUID, 'claude:coord', { read, exec, bin: 'fake-archon', sleep: async () => {}, now: () => '2026-01-01T00:01:00.000Z' });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.equal(calls.length, 1);
  const [bin, ...args] = calls[0];
  assert.equal(bin, 'fake-archon');
  assert.deepEqual(args.slice(0, 5), ['workflow', 'answer', RUN_UUID, '--occurrence', 'occ-1']);
  assert.equal(args[5], '--text');
  assert.match(args[6], /use the recorded path/);
  // Archon runs the nodes after the wait in the answering process, so it gets the run's own environment (B1).
  assert.equal(childEnv.HB_INTEGRATION_BRANCH, 'main');
  assert.ok(childEnv.HB_READONLY, 'the continued run gets the readonly origin');
  assert.match(childEnv.HB_CLI, /bin[\\/]hb\.mjs$/);
  assert.equal(childEnv.DISABLE_AUTOUPDATER, '1');
  assert.ok(childEnv.GIT_CONFIG_GLOBAL, 'the continued run gets the harness git config');
  assert.ok(!('HB_RESUME_ATTEMPT' in childEnv), 'an answer is not a resume');
  const input = JSON.parse(fs.readFileSync(path.join(paused.art, 'run-input.json'), 'utf8'));
  assert.deepEqual(input, [`Coordinator answer for run ${RUN_UUID}: ${DECISION_ITEM} -> criterion 1: Keep the recorded path.`]);
  const line = fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).find((r) => r.decisionWait);
  assert.deepEqual(line.decisionWait, { node: 'implement-decision-wait', form: 'message', items: 1, startedAt: '2026-01-01T00:00:00.000Z', answeredAt: '2026-01-01T00:01:00.000Z', durationMs: 62000 });
  assert.equal(result.answers, 1);
});

test('hb run --answer refuses unanswered items and records an unknown duration when the run events cannot be read', async () => {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const po = show.meta.po ?? 'claude:coord';
  const paused = pausedDecisionRun(project, { version: show.version });
  const pausedDetail = { id: RUN_UUID, workflow_name: 'hornbook-task', status: 'paused', transcript_path: paused.transcript,
    metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' } } };
  let calls = 0;
  const exec = () => { calls += 1; return { once: () => {}, unref: () => {} }; };
  await assert.rejects(sourceApi.answerRun(project, RUN_UUID, 'claude:coord', { read: () => pausedDetail, exec, bin: 'fake-archon', sleep: async () => {} }), /still needs an answer: coordinator: use the recorded path/);
  assert.equal(calls, 0, 'no answer is sent while an item is unanswered');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(paused.art, 'run-input.json'), 'utf8')), []);
  ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po });
  let answered = false;
  const read = (_project, args) => {
    if (args.includes('--events')) throw new Error('events unavailable');
    return answered ? { ...pausedDetail, status: 'running', metadata: {} } : pausedDetail;
  };
  const send = () => { answered = true; return { once: (event, cb) => { if (event === 'spawn') setImmediate(cb); }, unref: () => {} }; };
  await sourceApi.answerRun(project, RUN_UUID, 'claude:coord', { read, exec: send, bin: 'fake-archon', sleep: async () => {}, now: () => '2026-01-01T00:02:00.000Z' });
  const line = fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).find((r) => r.decisionWait);
  assert.deepEqual({ durationMs: line.decisionWait.durationMs, startedAt: line.decisionWait.startedAt, answeredAt: line.decisionWait.answeredAt },
    { durationMs: null, startedAt: '2026-01-01T00:00:00.000Z', answeredAt: '2026-01-01T00:02:00.000Z' });
});

// --- DH-1482: a path-only change after the pause keeps the run answerable; any other change still refuses ---
// A paused decision run on DH-1, then the change `edit` makes to DH-1: a path-only change or a normative edit.
function pausedThenChanged(edit) {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const paused = pausedDecisionRun(project, { version: show.version });
  if (edit === 'paths') ledgerTask(project, ['paths', 'DH-1', 'src/moved.mjs'], { as: 'claude:coord' });
  else refine(project, 'DH-1', 'claude:coord', { description: 'Do DH-1 another way.' });
  const now = ledgerTask(project, ['show', 'DH-1', '--no-fetch', '--json']);
  assert.notEqual(now.version, show.version);
  return { project, paused, po: show.meta.po ?? 'claude:coord', pinned: show.version, now };
}
const interpretationsOf = (project) => (ledgerTask(project, ['show', 'DH-1', '--no-fetch', '--json']).interpretations ?? []).filter((d) => d.run === RUN_UUID);

test('a paused run is interpreted on the task version a path-only change reached from its pinned version', () => {
  const { project, po, now } = pausedThenChanged('paths');
  ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po });
  const [recorded] = interpretationsOf(project);
  assert.deepEqual([recorded?.question, recorded?.taskVersion], [DECISION_ITEM, now.version]);
});

test('a paused run whose task had a normative edit is not interpreted, and nothing is written', () => {
  const { project, po } = pausedThenChanged('edit');
  assert.match(ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po, fail: true }), /does not contain that coordinator item on the current task version/);
  assert.deepEqual(interpretationsOf(project), []);
});

test('hb run --answer continues a paused run whose task had only its paths changed', async () => {
  const { project, paused, po } = pausedThenChanged('paths');
  ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po });
  const { calls } = await answerCapturing(project, RUN_UUID, pausedDetailOf(paused));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(1, 6), ['workflow', 'answer', RUN_UUID, '--occurrence', 'occ-1']);
});

test('hb run --answer refuses a paused run whose task had a normative edit, and calls no Archon', async () => {
  const { project, paused, pinned } = pausedThenChanged('edit');
  let calls = 0;
  const exec = () => { calls += 1; return { once: () => {}, unref: () => {} }; };
  await assert.rejects(sourceApi.answerRun(project, RUN_UUID, 'claude:coord', { read: () => pausedDetailOf(paused), exec, bin: 'fake-archon', sleep: async () => {} }),
    new RegExp(`DH-1 moved to another version since run ${RUN_UUID} was pinned to ${pinned.slice(0, 12)}`));
  assert.equal(calls, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(paused.art, 'run-input.json'), 'utf8')), []);
});

const RUN_UUID_2 = 'abcdef01-2345-4789-abcd-ef0123456790';

const pausedDetailOf = (paused, run = RUN_UUID, extra = {}) => ({
  id: run, workflow_name: 'hornbook-task', status: 'paused', transcript_path: paused.transcript,
  metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' } },
  ...extra,
});

// Calls the answer with a read that lifts the pause on the first status read after the answer is sent, capturing the
// started child's argv and environment.
async function answerCapturing(project, run, detail, options = {}) {
  const calls = [];
  let childEnv = null;
  let answered = false;
  const read = (_project, args) => {
    if (args.includes('--events')) return { events: [] };
    return answered ? { ...detail, status: 'running', metadata: {} } : detail;
  };
  const exec = (bin, args, opts) => {
    calls.push([bin, ...args]);
    childEnv = opts.env;
    answered = true;
    return { once: (event, cb) => { if (event === 'spawn') setImmediate(cb); }, unref: () => {} };
  };
  const result = await sourceApi.answerRun(project, run, 'claude:coord', {
    read, exec, bin: 'fake-archon', sleep: async () => {}, now: () => '2026-01-01T00:02:00.000Z', ...options,
  });
  return { calls, childEnv, result };
}

test('hb run --answer continues a paused run on the release and engine home it started on when a newer release is active', async () => {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const po = show.meta.po ?? 'claude:coord';
  // A newer release is active, with lock and builder fingerprints that differ from the run's release.
  const paused = pausedDecisionRun(project, {
    version: show.version, activeRelease: 'newer',
    activeExtra: { lockFingerprint: 'newer-lock', builder: { fingerprint: 'newer-builder' } },
  });
  const newerDir = path.join(project, '.harness/releases/newer');
  fs.mkdirSync(newerDir, { recursive: true });
  fs.writeFileSync(path.join(newerDir, 'release.json'), JSON.stringify({
    id: 'newer', lockFingerprint: 'newer-lock', builder: { fingerprint: 'newer-builder' },
    tools: { archon: { version: NEW_ENGINE, bin: {} } },
  }));
  ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po });
  // The run's own engine home, and a stand-in Archon binary installed for its pinned version
  // (the pattern of test/archon-projects.test.mjs:28-29).
  const base = path.join(TEST_TMP, 'answer-base');
  const home = path.join(base, 'hornbook-engines', RUN_ENGINE);
  fs.mkdirSync(home, { recursive: true });
  const detail = pausedDetailOf(paused);
  const state = path.join(TEST_TMP, 'answer-stand-in.json');
  const shim = path.join(TEST_TMP, 'answer-stand-in.cjs');
  fs.writeFileSync(state, JSON.stringify(detail));
  const marker = `${path.sep}tools${path.sep}archon${path.sep}`;
  fs.writeFileSync(shim, `if (process.execPath.includes(${JSON.stringify(marker)})) { process.stdout.write(require('fs').readFileSync(${JSON.stringify(state)}, 'utf8')); process.exit(0); }\n`);
  const installDir = path.join(storeDir(), 'tools', 'archon', RUN_ENGINE);
  fs.mkdirSync(installDir, { recursive: true });
  const standIn = path.join(installDir, path.basename(process.execPath));
  placeStandIn(standIn);
  const saved = { ARCHON_HOME: process.env.ARCHON_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.ARCHON_HOME = base;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  let seen;
  try {
    seen = await answerCapturing(project, RUN_UUID, detail, { bin: undefined });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.equal(seen.calls.length, 1);
  assert.equal(seen.calls[0][0], standIn, 'the answer starts the run release\'s installed engine');
  assert.deepEqual(seen.calls[0].slice(1, 6), ['workflow', 'answer', RUN_UUID, '--occurrence', 'occ-1']);
  assert.equal(seen.childEnv.ARCHON_HOME, home, 'the continued run keeps the engine home that owns it');
  assert.notEqual(seen.childEnv.ARCHON_HOME, path.join(base, 'hornbook-engines', NEW_ENGINE), 'not the newer release\'s home');
});

test('hb run --answer refuses when the run\'s own release is missing or does not match its content hash', async () => {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const po = show.meta.po ?? 'claude:coord';
  const missing = pausedDecisionRun(project, { version: show.version });
  ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po });
  fs.rmSync(path.join(project, '.harness/releases/test'), { recursive: true, force: true });
  let calls = 0;
  const exec = () => { calls += 1; return { once: () => {}, unref: () => {} }; };
  await assert.rejects(sourceApi.answerRun(project, RUN_UUID, 'claude:coord', { read: () => pausedDetailOf(missing), exec, bin: 'fake-archon', sleep: async () => {} }),
    /started on release test, but that copy is missing; restore the payload from a commit .* or start over with a fresh run/);
  assert.equal(calls, 0, 'Archon is not started for a missing copy');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(missing.art, 'run-input.json'), 'utf8')), []);
  // The same release with an extra file no longer matches its content hash.
  const altered = pausedDecisionRun(project, { version: show.version, run: RUN_UUID_2 });
  ledgerTask(project, interpretArgs(RUN_UUID_2, DECISION_ITEM), { as: po });
  fs.writeFileSync(path.join(project, '.harness/releases/test/extra.txt'), 'changed\n');
  await assert.rejects(sourceApi.answerRun(project, RUN_UUID_2, 'claude:coord', { read: () => pausedDetailOf(altered, RUN_UUID_2), exec, bin: 'fake-archon', sleep: async () => {} }),
    /started on release test, but that copy is changed; restore the payload from a commit .* or start over with a fresh run/);
  assert.equal(calls, 0, 'Archon is not started for an altered copy');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(altered.art, 'run-input.json'), 'utf8')), []);
});

test('hb run --answer restores the run message file the continued gates read', async () => {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const po = show.meta.po ?? 'claude:coord';
  const text = 'Backlog task DH-1 (version v): restore the message\n\nRun input: none\n';
  const bytes = Buffer.from(text, 'utf8');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const paused = pausedDecisionRun(project, { version: show.version, workflow: 'name: hornbook-task\ngates: gate.mjs run-message\n' });
  ledgerTask(project, interpretArgs(RUN_UUID, DECISION_ITEM), { as: po });
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-run-message-'));
  const file = path.join(dir, 'message.md');
  const recorded = `${text.split('\n')[0]}\nRun message: sha256 ${sha} at ${file.split(path.sep).join('/')}`;
  fs.writeFileSync(path.join(paused.art, 'message.md'), bytes);
  const { calls } = await answerCapturing(project, RUN_UUID, pausedDetailOf(paused, RUN_UUID, { user_message: recorded }));
  assert.equal(calls.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the pointer file holds the run\'s message.md bytes again');
  // Without the artifacts copy, the answer refuses before recording or starting anything.
  const paused2 = pausedDecisionRun(project, { version: show.version, run: RUN_UUID_2, workflow: 'name: hornbook-task\ngates: gate.mjs run-message\n' });
  ledgerTask(project, interpretArgs(RUN_UUID_2, DECISION_ITEM), { as: po });
  const dir2 = fs.mkdtempSync(path.join(TEST_TMP, 'hb-run-message-'));
  const file2 = path.join(dir2, 'message.md');
  const recorded2 = `${text.split('\n')[0]}\nRun message: sha256 ${sha} at ${file2.split(path.sep).join('/')}`;
  let heard = 0;
  const exec = () => { heard += 1; return { once: () => {}, unref: () => {} }; };
  await assert.rejects(sourceApi.answerRun(project, RUN_UUID_2, 'claude:coord', { read: () => pausedDetailOf(paused2, RUN_UUID_2, { user_message: recorded2 }), exec, bin: 'fake-archon', sleep: async () => {} }),
    /run message file .* is gone and its artifacts copy .* is missing or changed/);
  assert.equal(heard, 0, 'no answer is sent without the restored message');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(paused2.art, 'run-input.json'), 'utf8')), []);
});

test('hb run --answer continues under the Claude config folder the launch recorded', async () => {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const po = show.meta.po ?? 'claude:coord';
  const shellHb = path.join(TEST_TMP, 'shell-hb');
  const shellAmbient = path.join(TEST_TMP, 'shell-ambient');
  const recordedAmbient = path.join(TEST_TMP, 'recorded-ambient');
  const recordedHb = path.join(TEST_TMP, 'recorded-hb');
  for (const dir of [shellHb, shellAmbient, recordedAmbient, recordedHb]) fs.mkdirSync(dir, { recursive: true });
  const saved = { HB_CLAUDE_CONFIG_DIR: process.env.HB_CLAUDE_CONFIG_DIR, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  process.env.HB_CLAUDE_CONFIG_DIR = shellHb;
  process.env.CLAUDE_CONFIG_DIR = shellAmbient;
  process.env.ANTHROPIC_API_KEY = 'shell-key';
  const cases = [
    { run: RUN_UUID, recorded: { dir: path.join(TEST_TMP, 'recorded-default'), source: 'default' },
      check: (env) => { assert.ok(!('HB_CLAUDE_CONFIG_DIR' in env), 'a default launch carries no hb folder'); assert.ok(!('CLAUDE_CONFIG_DIR' in env), 'a default launch carries no ambient folder'); } },
    { run: RUN_UUID_2, recorded: { dir: recordedAmbient, source: 'CLAUDE_CONFIG_DIR' },
      check: (env) => { assert.equal(env.CLAUDE_CONFIG_DIR, recordedAmbient); assert.ok(!('HB_CLAUDE_CONFIG_DIR' in env)); } },
    { run: 'abcdef01-2345-4789-abcd-ef0123456791', recorded: { dir: recordedHb, source: 'HB_CLAUDE_CONFIG_DIR' },
      check: (env) => { assert.equal(env.CLAUDE_CONFIG_DIR, recordedHb); assert.ok(!('ANTHROPIC_API_KEY' in env), 'the hb folder removes the answering shell\'s key'); } },
  ];
  try {
    for (const { run, recorded, check } of cases) {
      const paused = pausedDecisionRun(project, { version: show.version, run, claudeStep: true, claude: recorded });
      ledgerTask(project, interpretArgs(run, DECISION_ITEM), { as: po });
      const { calls, childEnv } = await answerCapturing(project, run, pausedDetailOf(paused, run));
      assert.equal(calls.length, 1, `the ${recorded.source} launch is answered`);
      check(childEnv);
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

// DH-1171: hb deliver selects a provider profile for the fresh AI runs of one call. The launcher gets the chosen id on a groom,
// a build and an adjudication; a run that already exists is waited for, confirmed or continued by its recorded identity;
// the model-free integration takes no profile; and a profile the release does not allow stops the call before a claim or launch.
const PROFILED_WORKFLOWS = ['hornbook-groom', 'hornbook-adjudicate', 'hornbook-task'];

// A project whose active release carries a two-profile roster that supports runtime selection, with one rendered variant per
// workflow and an API-key account per profile; the keys are synthetic and reach the process environment only inside a check.
function profiledProject(dir, { runtime = 'profile-selection' } = {}) {
  const rel = path.join(dir, '.harness/releases/test');
  const text = (name) => `name: ${name}\nnodes:\n  - id: plan\n    provider: claude\n    model: sonnet\n    prompt: plan\n  - id: final-gate\n    bash: echo ok\n`;
  const model = { provider: 'claude', model: 'sonnet', effort: 'high' };
  const byWorkflow = (value) => Object.fromEntries(PROFILED_WORKFLOWS.map((wf) => [wf, value(wf)]));
  const profiles = ['sub', 'work'].map((id) => {
    const variants = byWorkflow((wf) => { const file = variantFile(rel, id, wf); writeFile(file, text(wf)); return hashFile(file); });
    return { id, modelClass: id, accounts: { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: `${id.toUpperCase()}_PROFILE_KEY` } } } }, providers: ['claude'],
      efforts: byWorkflow(() => ({ plan: 'high' })), models: byWorkflow(() => ({ plan: model })), gates: byWorkflow(() => ['final-gate']), sessions: byWorkflow(() => ({})), stepCaps: {}, variants };
  });
  const roster = { runtime, failover: false, profiles };
  const archon = { provider: 'claude', effort: 'high', models: byWorkflow(() => ({ plan: model })) };
  const platform = `${process.platform}-${process.arch}`;
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  writeJson(path.join(rel, 'release.json'), { id: 'test', gates: byWorkflow(() => ['final-gate']), sessions: byWorkflow(() => ({})), archon, providerProfiles: roster,
    tools: { archon: { version: 'test', bin: { [platform]: 'node' }, assets: { [platform]: { name: 'unused', sha256: 'x' } } } } });
  writeJson(path.join(dir, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(dir, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  for (const wf of PROFILED_WORKFLOWS) writeFile(path.join(dir, `.archon/workflows/hornbook/${wf}/${wf}.yaml`), text(wf));
}

const withKeys = async (fn) => {
  const keys = { SUB_PROFILE_KEY: 'synthetic-sub-key', WORK_PROFILE_KEY: 'synthetic-work-key' };
  const saved = Object.fromEntries(Object.keys(keys).map((k) => [k, process.env[k]]));
  Object.assign(process.env, keys);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};

// The fresh launches of one fixture, with the options each was asked for.
const recordLaunches = (f) => {
  const launches = [];
  const launch = f.deps.launch;
  f.deps.launch = async (project, workflow, message, opts) => { launches.push({ workflow, profile: opts?.profile, hasProfile: Object.hasOwn(opts ?? {}, 'profile') }); return launch(project, workflow, message, opts); };
  return launches;
};

test('delivery profile forwarding: a build, an adjudication and the build after its confirmation carry the chosen profile into the launcher', async () => {
  const build = fixture();
  const builds = recordLaunches(build);
  assert.equal((await deliver(build.project, 'DH-1', 'codex:worker', { ...build.deps, profile: 'work', checkProfile: () => {} })).outcome, 'admission-required');
  assert.deepEqual(builds, [{ workflow: 'hornbook-task', profile: 'work', hasProfile: true }]);

  const f = weighingFixture();
  const launches = recordLaunches(f);
  const options = { ...f.deps, profile: 'work', checkProfile: () => {} };
  const shown = await deliver(f.project, 'DH-1', 'codex:worker', options);
  assert.equal(shown.outcome, 'confirmation-required');
  f.deps.admission = 'the instruction and capacity for the build';
  await deliver(f.project, 'DH-1', 'codex:worker', { ...options, admission: f.deps.admission, digest: shown.proposal.digest });
  // The confirmation names the recorded run and digest and takes no profile; the build after it is a fresh launch and does.
  assert.deepEqual(f.confirmations, [{ runId: 'weigh-1', actor: 'codex:worker', digest: shown.proposal.digest }]);
  assert.deepEqual(launches, [{ workflow: 'hornbook-adjudicate', profile: 'work', hasProfile: true }, { workflow: 'hornbook-task', profile: 'work', hasProfile: true }]);
});

test('delivery profile forwarding: a task adjudication launched by a delivery without a code finding carries the profile too', async () => {
  const f = weighingFixture({ status: { open: { task: [{ finding: 'T1' }], code: [] } } });
  const launches = recordLaunches(f);
  await deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, profile: 'sub', checkProfile: () => {} });
  assert.deepEqual(launches, [{ workflow: 'hornbook-adjudicate', profile: 'sub', hasProfile: true }]);
});

test('delivery profile default: without the option no launch names a profile, so the launcher selects the release default as hb run does', async () => {
  const build = fixture();
  const builds = recordLaunches(build);
  let checks = 0;
  await deliver(build.project, 'DH-1', 'codex:worker', { ...build.deps, checkProfile: () => { checks++; } });
  assert.deepEqual(builds, [{ workflow: 'hornbook-task', profile: undefined, hasProfile: false }]);
  assert.equal(checks, 0);
});

test('delivery profile routing isolation: an existing run and the model-free integration take no profile and trace the same with one', async () => {
  const trace = async (profile) => {
    const f = fixture({ deliveryRuns: [{ run: 'lost', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-8' } }],
      resume: { run: 'lost', verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } } });
    const launches = recordLaunches(f);
    const options = { ...f.deps, ...(profile && { profile, checkProfile: () => {} }) };
    f.deps = options;
    const done = await completeDelivery(f);
    assert.equal(done.outcome, 'acceptance-required', JSON.stringify(done));
    return { resumed: f.resumed, launches };
  };
  const without = await trace(undefined);
  assert.deepEqual(without.resumed, ['lost']);
  assert.deepEqual(without.launches, [{ workflow: 'hornbook-integrate', profile: undefined, hasProfile: false }]);
  assert.deepEqual(await trace('work'), without);
});

test('delivery profile selection refusal: a profile the active release does not allow stops the call before a claim or a launch', async () => {
  for (const [what, stage, claim] of [['a READY task it would claim', 'READY', null], ['a build', 'IMPLEMENTING', 'codex:worker']]) {
    const f = fixture({ stage, claim, coordinator: 'codex:worker', status: { fastLane: null, gates: [] } });
    profiledProject(f.project);
    const launches = recordLaunches(f);
    const writes = [];
    const task = f.deps.task;
    f.deps.task = (project, args, opts) => { if (!['show', 'status', 'history', 'findings'].includes(args[0])) writes.push(args[0]); return task(project, args, opts); };
    const result = await withKeys(() => deliver(f.project, 'DH-1', 'codex:worker', { ...f.deps, profile: 'nope' }));
    assert.equal(result.outcome, 'blocked', what);
    assert.match(result.reason, /provider profile "nope" is not allowed by release test; allowed profiles: sub, work; nothing claimed or launched/, what);
    assert.deepEqual([writes, launches], [[], []], what);
    // An allowed profile passes the same check: the READY task is claimed and the build reaches the launcher with it.
    const allowed = fixture({ stage, claim, coordinator: 'codex:worker' });
    profiledProject(allowed.project);
    const seen = recordLaunches(allowed);
    const claimed = [];
    const read = allowed.deps.task;
    allowed.deps.task = (project, args, opts) => { if (args[0] === 'claim') claimed.push(args[0]); return read(project, args, opts); };
    await withKeys(() => deliver(allowed.project, 'DH-1', 'codex:worker', { ...allowed.deps, profile: 'work' }));
    assert.deepEqual(stage === 'READY' ? claimed : seen.map((l) => l.profile), stage === 'READY' ? ['claim'] : ['work'], what);
  }
});

test('delivery profile selection refusal: a release that cannot select at runtime refuses an explicit profile, and the CLI takes --profile only where it applies', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-roster-only-'));
  fs.mkdirSync(path.join(dir, '.git'));
  profiledProject(dir, { runtime: null });
  await assert.rejects(withKeys(() => sourceApi.checkProfileSelection(dir, PROFILED_WORKFLOWS, 'work')), /roster-only\), so --profile "work" is refused/);
  await withKeys(() => sourceApi.checkProfileSelection(dir, PROFILED_WORKFLOWS, undefined));
  const cli = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
  const other = spawnSync(process.execPath, [cli, 'version', '--profile', 'work'], { encoding: 'utf8', windowsHide: true });
  assert.equal(other.status, 1);
  assert.match(other.stderr, /--profile applies only to hb run, hb deliver and hb pump/);
});
