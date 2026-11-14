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
function parts(id, stage, launch) {
  const at = { stage };
  return {
    at,
    admission: 'the coordinator confirmed the instruction and the capacity', recordAdmission: () => {}, sayAdmission: () => {}, now: () => '2026-01-01T00:00:00.000Z',
    task: (_project, args) => {
      if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { coordinator: ACTOR, po: 'human:po', owner: 'human:owner' }, sections: { acceptance: 'criteria' } };
      if (args[0] === 'history') return { ledger: 'l', history: args[args.indexOf('--task') + 1] === '*' ? [] : [{ task: id, type: 'verify', receipt: VERIFY }] };
      return { ledger: 'l', version: 'v', stage: at.stage, fastLane: null, claim: { actor: { id: ACTOR } }, open: { task: [], code: [] }, children: [] };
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
