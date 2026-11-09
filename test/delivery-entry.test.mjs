import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliver } from '../src/deliver.mjs';

function fixture({ stage = 'IMPLEMENTING', claim = 'codex:worker', coordinator = 'codex:worker', journals = [], active = [], sourceOutcome = 'pushed', sourceVerdict = 'passed', finalStage = 'ACCEPTANCE' } = {}) {
  let current = stage;
  const calls = [];
  const deps = {
    task: (_project, args) => args[0] === 'show'
      ? { ledger: 'l', version: 'v', meta: { coordinator, po: 'human:po', owner: 'human:owner' }, sections: { acceptance: 'criteria' } }
      : { ledger: 'l', version: 'v', stage: current, claim: claim && { actor: { id: claim } }, open: { task: [], code: [] }, children: [] },
    runs: () => ({ runs: active }),
    readJournals: () => journals,
    launch: async (_project, workflow) => {
      calls.push(workflow);
      if (workflow === 'harness-task') {
        current = 'VERIFY';
        return { verdict: sourceVerdict, recorded: { delivery: sourceOutcome && { outcome: sourceOutcome } } };
      }
      current = finalStage;
      return { verdict: 'passed', recorded: { status: 'ACCEPTANCE', candidate: 'abc', checks: ['test 0'] } };
    },
  };
  return { deps, calls };
}

test('requires the claimant and coordinator authority', async () => {
  for (const config of [{ claim: 'codex:other' }, { coordinator: 'codex:other' }]) {
    const f = fixture(config);
    assert.equal((await deliver('.', 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
    assert.deepEqual(f.calls, []);
  }
});

test('does not mistake a passed source run for delivered code', async () => {
  for (const sourceOutcome of ['refused', null]) {
    const f = fixture({ sourceOutcome });
    const result = await deliver('.', 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.deepEqual(f.calls, ['harness-task']);
  }
});

test('a failed source stops before integration', async () => {
  const f = fixture({ sourceVerdict: 'blocked' });
  assert.equal((await deliver('.', 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, ['harness-task']);
});

test('waits for host integration and returns evidence for actual owner assessment', async () => {
  const f = fixture();
  const result = await deliver('.', 'DH-1', 'codex:worker', f.deps);
  assert.deepEqual(f.calls, ['harness-task', 'harness-integrate']);
  assert.equal(result.outcome, 'acceptance-required');
  assert.equal(result.integration.recorded.candidate, 'abc');
  assert.equal(result.status.stage, 'ACCEPTANCE');
  assert.match(result.nextAction, /owner/);
});

test('a host result without an acceptance stage is blocked', async () => {
  const f = fixture({ finalStage: 'VERIFY' });
  assert.equal((await deliver('.', 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
});

test('an ambiguous integration or active source run stops before launching', async () => {
  for (const config of [
    { journals: [{ j: { task: 'DH-1', phase: 'launching', launch: 'unknown' } }] },
    { active: [{ id: 'run1', status: 'running', workflow_name: 'harness-task', user_message: 'Backlog task DH-1 (version v): task' }] },
  ]) {
    const f = fixture(config);
    assert.equal((await deliver('.', 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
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
  assert.equal((await deliver('.', 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, []);
});
