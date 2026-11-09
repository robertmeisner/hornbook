import { test } from 'node:test';
import { fork, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { deliver } from '../src/deliver.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';

function fixture({ stage = 'IMPLEMENTING', claim = 'codex:worker', coordinator = 'codex:worker', journals = [], active = [], sourceOutcome = 'pushed', sourceVerdict = 'passed', finalStage = 'ACCEPTANCE' } = {}) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-'));
  fs.mkdirSync(path.join(project, '.git'));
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
  return { deps, calls, project };
}

test('requires the claimant and coordinator authority', async () => {
  for (const config of [{ claim: 'codex:other' }, { coordinator: 'codex:other' }]) {
    const f = fixture(config);
    assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
    assert.deepEqual(f.calls, []);
  }
});

test('does not mistake a passed source run for delivered code', async () => {
  for (const sourceOutcome of ['refused', null]) {
    const f = fixture({ sourceOutcome });
    const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
    assert.equal(result.outcome, 'blocked');
    assert.deepEqual(f.calls, ['harness-task']);
  }
});

test('a failed source stops before integration', async () => {
  const f = fixture({ sourceVerdict: 'blocked' });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
  assert.deepEqual(f.calls, ['harness-task']);
});

test('waits for host integration and returns evidence for actual owner assessment', async () => {
  const f = fixture();
  const result = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.deepEqual(f.calls, ['harness-task', 'harness-integrate']);
  assert.equal(result.outcome, 'acceptance-required');
  assert.equal(result.integration.recorded.candidate, 'abc');
  assert.equal(result.status.stage, 'ACCEPTANCE');
  assert.match(result.nextAction, /owner/);
});

test('a host result without an acceptance stage is blocked', async () => {
  const f = fixture({ finalStage: 'VERIFY' });
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', f.deps)).outcome, 'blocked');
});

test('an ambiguous integration or active source run stops before launching', async () => {
  for (const config of [
    { journals: [{ j: { task: 'DH-1', phase: 'launching', launch: 'unknown' } }] },
    { active: [{ id: 'run1', status: 'running', workflow_name: 'harness-task', user_message: 'Backlog task DH-1 (version v): task' }] },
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
    if (args[1] === 'harness-task') { entered(); await barrier; }
    return launch(...args);
  };
  const first = deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  await started;
  const second = await deliver(f.project, 'DH-1', 'codex:worker', f.deps);
  assert.equal(second.outcome, 'blocked');
  assert.match(second.reason, /already running/);
  assert.deepEqual(f.calls, []);
  proceed();
  assert.equal((await first).outcome, 'acceptance-required');
  assert.deepEqual(f.calls, ['harness-task', 'harness-integrate']);
  const next = fixture();
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', next.deps)).outcome, 'acceptance-required');
});

test('delivery releases its lock when a launch throws', async () => {
  const f = fixture();
  f.deps.launch = async () => { throw new Error('launch failed'); };
  await assert.rejects(deliver(f.project, 'DH-1', 'codex:worker', f.deps), /launch failed/);
  const retry = fixture();
  assert.equal((await deliver(f.project, 'DH-1', 'codex:worker', retry.deps)).outcome, 'acceptance-required');
});

test('separate task deliveries in linked worktrees cannot run concurrently', async () => {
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
      : { ledger: 'l', version: 'v', stage: 'IMPLEMENTING', claim: { actor: { id: 'codex:worker' } }, open: {}, children: [] };
    const launch = async () => {
      process.send({ event: 'launch' });
      await new Promise((resolve) => process.once('message', resolve));
      return { verdict: 'blocked' };
    };
    const result = await deliver(process.argv[2], process.argv[3], 'codex:worker', {
      task, launch, runs: () => ({ runs: [] }), readJournals: () => []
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
    second = start(linked, 'DH-2');
    const secondResult = await receive(second);
    assert.equal(secondResult.event, 'result');
    assert.equal(secondResult.result.outcome, 'blocked');
    assert.match(secondResult.result.reason, /already running/);
    const ended = receive(first);
    first.send('continue');
    assert.equal((await ended).result.outcome, 'blocked');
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
    if (args[1] === 'harness-task') { entered(); await barrier; }
    return launch(...args);
  };
  const first = deliver(firstProject.project, 'DH-1', 'codex:worker', firstProject.deps);
  try {
    await started;
    const second = await deliver(secondProject.project, 'DH-2', 'codex:worker', secondProject.deps);
    assert.equal(second.outcome, 'acceptance-required');
  } finally {
    release();
    await first;
  }
});

test('a stale project lock refuses visibly and remains untouched', async () => {
  const f = fixture();
  const dir = path.join(f.project, '.git', 'hb');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'delivery.lock');
  fs.writeFileSync(file, 'prior owner');
  const result = await deliver(f.project, 'DH-2', 'codex:worker', f.deps);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /lock needs inspection/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'prior owner');
  assert.deepEqual(f.calls, []);
});

test('missing Git identity refuses before a launch', async () => {
  const f = fixture();
  const missing = fs.mkdtempSync(path.join(TEST_TMP, 'no-git-'));
  await assert.rejects(deliver(missing, 'DH-1', 'codex:worker', f.deps), /Git common directory/);
  assert.deepEqual(f.calls, []);
});
