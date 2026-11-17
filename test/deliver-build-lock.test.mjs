// hb deliver holds the project-wide delivery lock only for the steps that cannot run side by side (DH-693): while one
// task's build runs, another task's delivery can integrate, and the building task itself cannot be delivered twice.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { deliver } from '../src/deliver.mjs';

const ACTOR = 'codex:worker';
const VERIFY = 'receipts/verify/01.json';

// The injected parts of one task's delivery: its stage, moved on by the launches the test passes in.
function parts(id, stage, launch, status = {}) {
  const at = { stage };
  return {
    at,
    admission: 'the coordinator confirmed the instruction and the capacity', recordAdmission: () => {}, sayAdmission: () => {}, now: () => '2026-01-01T00:00:00.000Z',
    task: (_project, args) => {
      if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { coordinator: ACTOR, po: 'human:po', owner: 'human:owner' }, sections: { acceptance: 'criteria' } };
      if (args[0] === 'history') return { ledger: 'l', history: args[args.indexOf('--task') + 1] === '*' ? [] : [{ task: id, type: 'verify', receipt: VERIFY }] };
      return { ledger: 'l', version: 'v', stage: at.stage, fastLane: null, claim: { actor: { id: ACTOR } }, open: { task: [], code: [] }, children: [], ...status };
    },
    runs: () => ({ runs: [], total: 0 }), readJournals: () => [], deliveryRuns: () => [],
    readReceipt: () => ({ task: id, type: 'verify', node: 'host', integration: 'main', integrated: 'i'.repeat(40), reviewedHead: 'r'.repeat(40), range: { base: 'b'.repeat(40), head: 'i'.repeat(40) }, checks: [{ name: 'test', exitCode: 0 }] }),
    launch: (_project, workflow) => launch(workflow, at),
  };
}

test('while a build runs, another task integrates through hb deliver and the building task is not delivered twice', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const locks = () => fs.readdirSync(path.join(project, '.git/hb')).sort();
  const during = {};
  const building = parts('DH-1', 'IMPLEMENTING', async (workflow, at) => {
    assert.equal(workflow, 'harness-task');
    // Inside the build of DH-1: only the task's own lock is held.
    during.locks = locks();
    during.again = await deliver(project, 'DH-1', ACTOR, parts('DH-1', 'IMPLEMENTING', () => assert.fail('a task that is being delivered is not launched again')));
    const other = parts('DH-2', 'VERIFY', async (w, state) => {
      assert.equal(w, 'harness-integrate');
      // The integration of DH-2 is a step that cannot run side by side: it holds the project-wide lock.
      during.integrating = locks();
      state.stage = 'ACCEPTANCE';
      return { verdict: 'passed', recorded: { status: 'ACCEPTANCE', candidate: 'i'.repeat(40), checks: ['test 0'] } };
    });
    during.other = await deliver(project, 'DH-2', ACTOR, other);
    at.stage = 'VERIFY';
    return { verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } };
  });
  const result = await deliver(project, 'DH-1', ACTOR, building);
  assert.deepEqual(during.locks, ['delivery-DH-1.lock']);
  assert.equal(during.again.outcome, 'blocked');
  assert.match(during.again.reason, new RegExp(`^delivery lock held by process ${process.pid} on \\S+ for task DH-1;`));
  assert.deepEqual(during.integrating, ['delivery-DH-1.lock', 'delivery-DH-2.lock', 'delivery.lock']);
  assert.equal(during.other.outcome, 'acceptance-required', JSON.stringify(during.other));
  // The build's own delivery goes on as before: the next step is the integration, under a new admission.
  assert.equal(result.outcome, 'admission-required', JSON.stringify(result));
  assert.deepEqual(locks(), []);
});

test('when taking the project-wide lock throws, the task\'s own lock is given back', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  // A stale project-wide lock whose takeover fails with an error.
  fs.mkdirSync(path.join(project, '.git/hb'), { recursive: true });
  fs.writeFileSync(path.join(project, '.git/hb/delivery.lock'), JSON.stringify({ host: os.hostname(), pid: DEAD_PID, started: '2026-01-01T00:00:00.000Z', task: 'DH-9' }));
  const deps = { ...parts('DH-1', 'IMPLEMENTING', () => assert.fail('nothing is launched')), beforeTakeover: () => { throw new Error('the takeover failed'); } };
  await assert.rejects(deliver(project, 'DH-1', ACTOR, deps), /the takeover failed/);
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), ['delivery.lock']);
});

test('a delivery that integrates holds the project-wide lock, so a second integration waits its turn', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  let second;
  const first = await deliver(project, 'DH-1', ACTOR, parts('DH-1', 'VERIFY', async (_workflow, at) => {
    second = await deliver(project, 'DH-2', ACTOR, parts('DH-2', 'VERIFY', () => assert.fail('two integrations never run side by side')));
    at.stage = 'ACCEPTANCE';
    return { verdict: 'passed', recorded: { status: 'ACCEPTANCE', candidate: 'i'.repeat(40), checks: ['test 0'] } };
  }));
  assert.equal(first.outcome, 'acceptance-required', JSON.stringify(first));
  assert.equal(second.outcome, 'blocked');
  assert.match(second.reason, new RegExp(`^delivery lock held by process ${process.pid} on \\S+ for task DH-1;`));
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), []);
});

// DH-892: under the ledger setting admission auto the call goes on from the build into the integration, taking the
// project-wide lock again for it. Nothing here passes --admission.
const AUTO = { admission: 'auto', parallelMax: 3 };
const autoParts = (id, stage, launch) => ({ ...parts(id, stage, launch, AUTO), admission: undefined });
const PASSED = { verdict: 'passed', recorded: { status: 'ACCEPTANCE', candidate: 'i'.repeat(40), checks: ['test 0'] } };

test('under admission auto, the integration after a build holds the project-wide lock, so a second delivery is refused', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const locks = () => fs.readdirSync(path.join(project, '.git/hb')).sort();
  const during = {};
  const result = await deliver(project, 'DH-1', ACTOR, autoParts('DH-1', 'IMPLEMENTING', async (workflow, at) => {
    if (workflow === 'harness-task') {
      during.build = locks();
      at.stage = 'VERIFY';
      return { verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } };
    }
    during.integrating = locks();
    during.second = await deliver(project, 'DH-2', ACTOR, autoParts('DH-2', 'VERIFY', () => assert.fail('two integrations never run side by side')));
    at.stage = 'ACCEPTANCE';
    return PASSED;
  }));
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.deepEqual(during.build, ['delivery-DH-1.lock'], 'the build still runs without the project-wide lock');
  assert.deepEqual(during.integrating, ['delivery-DH-1.lock', 'delivery.lock']);
  assert.equal(during.second.outcome, 'blocked');
  assert.match(during.second.reason, new RegExp(`^delivery lock held by process ${process.pid} on \\S+ for task DH-1;`));
  assert.deepEqual(locks(), []);
});

test('under admission auto, a lock another delivery holds at the continuation launches nothing, and the rerun resumes at VERIFY', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const launched = [], entries = [], during = {};
  let finish, integrating = false;
  const holding = new Promise((resolve) => { finish = resolve; });
  const build = autoParts('DH-1', 'IMPLEMENTING', async (workflow, at) => {
    launched.push(workflow);
    // While DH-1 builds, DH-2 integrates and keeps the project-wide lock until the test lets it go.
    during.other = deliver(project, 'DH-2', ACTOR, parts('DH-2', 'VERIFY', async (_workflow, state) => {
      integrating = true;
      await holding;
      state.stage = 'ACCEPTANCE';
      return PASSED;
    }));
    while (!integrating) await new Promise((resolve) => setImmediate(resolve));
    at.stage = 'VERIFY';
    return { verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } };
  });
  build.recordAdmission = (_project, entry) => entries.push(entry.admission.workflow);
  const blocked = await deliver(project, 'DH-1', ACTOR, build);
  assert.equal(blocked.outcome, 'blocked', JSON.stringify(blocked));
  assert.match(blocked.reason, new RegExp(`^delivery lock held by process ${process.pid} on \\S+ for task DH-2;`));
  assert.equal(blocked.source.verdict, 'passed');
  assert.deepEqual([launched, entries], [['harness-task'], ['harness-task']], 'no integration admission and no launch');
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')).sort(), ['delivery-DH-2.lock', 'delivery.lock']);
  finish();
  assert.equal((await during.other).outcome, 'acceptance-required');

  // The rerun finds the task at VERIFY: it admits and integrates, with no second build.
  const rerun = autoParts('DH-1', 'VERIFY', async (workflow, at) => { launched.push(workflow); at.stage = 'ACCEPTANCE'; return PASSED; });
  rerun.recordAdmission = build.recordAdmission;
  assert.equal((await deliver(project, 'DH-1', ACTOR, rerun)).outcome, 'acceptance-required');
  assert.deepEqual([launched, entries], [['harness-task', 'harness-integrate'], ['harness-task', 'harness-integrate']]);
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), []);
});
