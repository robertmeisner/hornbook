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
import { takeTaskLaunchLock } from '../src/task-launch.mjs';

const ACTOR = 'codex:worker';
const VERIFY = 'receipts/verify/01.json';

// The injected parts of one task's delivery: its stage, moved on by the launches the test passes in. A new build's launch
// names its run first (DH-925), which is when delivery lets the project-wide lock go; the build body runs after that.
// With named, an integration's launch names its run too (DH-1289); the existing tests keep a launch still being named.
function parts(id, stage, launch, status = {}, named = false) {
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
    launch: (_project, workflow, _message, options) => {
      if (workflow === 'hornbook-task') { assert.equal(typeof options?.onNamed, 'function'); options.onNamed(`run-${id}`); }
      else if (named) options?.onNamed?.(`run-${id}`);
      return launch(workflow, at);
    },
  };
}

test('while a build runs, another task integrates through hb deliver and the building task is not delivered twice', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const locks = () => fs.readdirSync(path.join(project, '.git/hb')).sort();
  const during = {};
  const building = parts('DH-1', 'IMPLEMENTING', async (workflow, at) => {
    assert.equal(workflow, 'hornbook-task');
    // Inside the build of DH-1: only the task's own lock is held.
    during.locks = locks();
    during.again = await deliver(project, 'DH-1', ACTOR, parts('DH-1', 'IMPLEMENTING', () => assert.fail('a task that is being delivered is not launched again')));
    const other = parts('DH-2', 'VERIFY', async (w, state) => {
      assert.equal(w, 'hornbook-integrate');
      // The integration of DH-2 holds the landing lock, and the project-wide lock until Archon names its run.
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
  assert.deepEqual(during.integrating, ['delivery-DH-1.lock', 'delivery-DH-2.lock', 'delivery-landing.lock', 'delivery.lock']);
  assert.equal(during.other.outcome, 'acceptance-required', JSON.stringify(during.other));
  // The build's own delivery goes on as before: the next step is the integration, under a new admission.
  assert.equal(result.outcome, 'admission-required', JSON.stringify(result));
  assert.deepEqual(locks(), []);
});

test('a new build is launched with the five-minute bound on the wait for Archon to name its run (DH-938)', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const seen = [];
  const deps = parts('DH-1', 'IMPLEMENTING', async (workflow, at) => { at.stage = 'VERIFY'; return { verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } }; });
  const launch = deps.launch;
  deps.launch = (_project, workflow, message, options) => { seen.push([workflow, options.namingMs]); return launch(_project, workflow, message, options); };
  await deliver(project, 'DH-1', ACTOR, deps);
  assert.deepEqual(seen, [['hornbook-task', 300000]]);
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
const autoParts = (id, stage, launch, status = AUTO) => ({ ...parts(id, stage, launch, status), admission: undefined });
const PASSED = { verdict: 'passed', recorded: { status: 'ACCEPTANCE', candidate: 'i'.repeat(40), checks: ['test 0'] } };

test('under admission auto, the integration after a build holds the project-wide lock, so a second delivery is refused', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const locks = () => fs.readdirSync(path.join(project, '.git/hb')).sort();
  const during = {};
  const result = await deliver(project, 'DH-1', ACTOR, autoParts('DH-1', 'IMPLEMENTING', async (workflow, at) => {
    if (workflow === 'hornbook-task') {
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
  assert.deepEqual(during.integrating, ['delivery-DH-1.lock', 'delivery-landing.lock', 'delivery.lock']);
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
  assert.deepEqual([launched, entries], [['hornbook-task'], ['hornbook-task']], 'no integration admission and no launch');
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')).sort(), ['delivery-DH-2.lock', 'delivery-landing.lock', 'delivery.lock']);
  finish();
  assert.equal((await during.other).outcome, 'acceptance-required');

  // The rerun finds the task at VERIFY: it admits and integrates, with no second build.
  const rerun = autoParts('DH-1', 'VERIFY', async (workflow, at) => { launched.push(workflow); at.stage = 'ACCEPTANCE'; return PASSED; });
  rerun.recordAdmission = build.recordAdmission;
  assert.equal((await deliver(project, 'DH-1', ACTOR, rerun)).outcome, 'acceptance-required');
  assert.deepEqual([launched, entries], [['hornbook-task', 'hornbook-integrate'], ['hornbook-task', 'hornbook-integrate']]);
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), []);
});

// DH-925: the project-wide lock is kept from a new build's admission until Archon names its run, so the run is in the
// inventory before any other delivery counts. Two auto deliveries at parallel.max 1 must not both pass.
test('under admission auto at parallel.max 1, a delivery started before the build names its run is refused, and one started after it stops at the limit', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const inventory = [], launched = [], entries = [], during = {};
  const other = (id) => ({ ...autoParts(id, 'IMPLEMENTING', () => assert.fail('nothing is launched'), { admission: 'auto', parallelMax: 1 }),
    runs: () => ({ runs: inventory, total: inventory.length }), recordAdmission: (_project, entry) => entries.push(entry.admission) });
  const first = { ...other('DH-1'), launch: async (_project, workflow, _message, options) => {
    launched.push(workflow);
    // The launch window: Archon has not named the run, so the inventory is still empty, but the lock is still held.
    during.early = await deliver(project, 'DH-2', ACTOR, other('DH-2'));
    during.held = fs.readdirSync(path.join(project, '.git/hb')).sort();
    // Archon names the run: it is listed as active, and only now may another delivery count.
    inventory.push({ id: 'run-1', status: 'running', workflow_name: 'hornbook-task' });
    options.onNamed('run-1');
    during.late = await deliver(project, 'DH-3', ACTOR, other('DH-3'));
    return { verdict: 'failed' };
  } };
  const result = await deliver(project, 'DH-1', ACTOR, first);
  assert.equal(result.outcome, 'blocked', JSON.stringify(result));
  assert.equal(during.early.outcome, 'blocked', JSON.stringify(during.early));
  assert.match(during.early.reason, new RegExp(`^delivery lock held by process ${process.pid} on \\S+ for task DH-1;`));
  assert.deepEqual(during.held, ['delivery-DH-1.lock', 'delivery.lock']);
  assert.equal(during.late.outcome, 'blocked', JSON.stringify(during.late));
  assert.match(during.late.reason, /1 builds are active and parallel\.max is 1/);
  assert.deepEqual(launched, ['hornbook-task'], 'only the first build launches');
  assert.deepEqual(entries.map((e) => [e.task, e.activeRuns.length]), [['DH-1', 0]], 'only the first build is admitted, at no active runs');
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), []);
});

// DH-1289: a landing keeps the project-wide lock only until Archon names its integration run; from then a separate landing
// lock keeps a second landing out, while builds and grooms launch beside it.
test('once the integration is named, a task launch takes the project-wide lock while the landing goes on', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const locks = () => fs.readdirSync(path.join(project, '.git/hb')).sort();
  const during = {};
  const result = await deliver(project, 'DH-1', ACTOR, parts('DH-1', 'VERIFY', async (_workflow, at) => {
    during.named = locks();
    try { takeTaskLaunchLock(project, 'DH-9', ACTOR)(); during.taken = true; } catch (e) { during.taken = e.message; }
    at.stage = 'ACCEPTANCE';
    return PASSED;
  }, {}, true));
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.equal(during.taken, true);
  assert.deepEqual(during.named, ['delivery-DH-1.lock', 'delivery-landing.lock']);
  assert.deepEqual(locks(), []);
});

test('a second delivery that reaches its integration while a landing runs is refused and launches nothing', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const locks = () => fs.readdirSync(path.join(project, '.git/hb')).sort();
  const during = {};
  const first = await deliver(project, 'DH-1', ACTOR, parts('DH-1', 'VERIFY', async (_workflow, at) => {
    during.second = await deliver(project, 'DH-2', ACTOR, parts('DH-2', 'VERIFY', () => assert.fail('two landings never run side by side')));
    during.locks = locks();
    at.stage = 'ACCEPTANCE';
    return PASSED;
  }, {}, true));
  assert.equal(first.outcome, 'acceptance-required', JSON.stringify(first));
  assert.equal(during.second.outcome, 'blocked', JSON.stringify(during.second));
  assert.match(during.second.reason, new RegExp(`^delivery lock held by process ${process.pid} on \\S+ for task DH-1;`));
  assert.deepEqual(during.locks, ['delivery-DH-1.lock', 'delivery-landing.lock']);
  assert.deepEqual(locks(), []);
});

test('a delivery that resumes an open integration holds only the landing lock, so another task\'s build launches meanwhile', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const locks = () => fs.readdirSync(path.join(project, '.git/hb')).sort();
  const during = {}, launched = [];
  const deps = autoParts('DH-1', 'VERIFY', () => assert.fail('an open integration is resumed, not launched again'));
  deps.readJournals = () => [{ j: { task: 'DH-1', phase: 'running', run: 'run-int', launch: 'launch-int' } }];
  deps.resume = async (_project, run) => {
    during.resumed = run;
    during.locks = locks();
    during.build = await deliver(project, 'DH-2', ACTOR, parts('DH-2', 'IMPLEMENTING', async (workflow, at) => {
      launched.push(workflow);
      at.stage = 'VERIFY';
      return { verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } };
    }));
    deps.at.stage = 'ACCEPTANCE';
    return { run, ...PASSED };
  };
  const result = await deliver(project, 'DH-1', ACTOR, deps);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.equal(during.resumed, 'run-int');
  assert.deepEqual(during.locks, ['delivery-DH-1.lock', 'delivery-landing.lock']);
  assert.deepEqual(launched, ['hornbook-task']);
  assert.equal(during.build.outcome, 'admission-required', JSON.stringify(during.build));
  assert.deepEqual(locks(), []);
});

test('a landing whose launch throws leaves no delivery lock behind', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  await assert.rejects(deliver(project, 'DH-1', ACTOR, parts('DH-1', 'VERIFY', () => { throw new Error('the launch failed'); }, {}, true)), /the launch failed/);
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), []);
});

// DH-1346: a groom and a weighing launched by hb deliver give the project-wide lock back once Archon names their run, so
// another task's launch takes it while they go on.
for (const [workflow, status] of [['hornbook-groom', {}], ['hornbook-adjudicate', { open: { task: [{ finding: 'F1' }], code: [] } }]]) {
  test(`once the ${workflow} run hb deliver launched is named, another task takes the project launch lock while it goes on`, async () => {
    const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
    fs.mkdirSync(path.join(project, '.git'));
    const locks = () => fs.readdirSync(path.join(project, '.git/hb')).sort();
    const during = {};
    const result = await deliver(project, 'DH-1', ACTOR, parts('DH-1', 'IDEA', async (launched) => {
      during.workflow = launched;
      during.named = locks();
      try { takeTaskLaunchLock(project, 'DH-9', ACTOR)(); during.taken = true; } catch (e) { during.taken = e.message; }
      return { verdict: 'failed' };
    }, { claim: null, ...status }, true));
    assert.equal(result.outcome, 'blocked', JSON.stringify(result));
    assert.equal(during.workflow, workflow);
    assert.deepEqual(during.named, ['delivery-DH-1.lock']);
    assert.equal(during.taken, true);
    assert.deepEqual(locks(), []);
  });
}

// DH-1419 (issue 114): a launch of another task holds the project lock only until Archon names its run, so hb deliver waits
// for it, bounded by the naming window, instead of calling it a delivery and refusing at once.
test('hb deliver waits for another task\'s launch to give the project lock back, then goes on', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const release = takeTaskLaunchLock(project, 'DH-2', ACTOR, 'launch');
  const polls = [];
  const deps = parts('DH-1', 'VERIFY', async (_workflow, at) => { at.stage = 'ACCEPTANCE'; return PASSED; });
  deps.pause = async (ms) => { polls.push(ms); release(); };
  const result = await deliver(project, 'DH-1', ACTOR, deps);
  assert.doesNotMatch(String(result.reason), /^delivery lock held by process/);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.deepEqual(polls, [2000]);
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), []);
});

test('a launch of another task that keeps the project lock past the wait is refused as a launch, not a delivery', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const release = takeTaskLaunchLock(project, 'DH-2', ACTOR, 'launch');
  const polls = [];
  const deps = { ...parts('DH-1', 'VERIFY', () => assert.fail('nothing is launched')), launchWaitMs: 6000, pause: async (ms) => { polls.push(ms); } };
  const result = await deliver(project, 'DH-1', ACTOR, deps);
  assert.equal(result.outcome, 'blocked', JSON.stringify(result));
  assert.match(result.reason, new RegExp(`^delivery lock held by process ${process.pid} on ${os.hostname()} for task DH-2;`));
  assert.match(result.nextAction, /launch/);
  assert.doesNotMatch(result.nextAction, /wait for that delivery to finish/);
  assert.deepEqual(polls, [2000, 2000, 2000]);
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), ['start-DH-2.lock'], 'the task\'s own lock is given back');
  release();
});

// DH-1453 (issue 114): the refusal reason names a launch holder as a launch, after the prefix the pump and hb run read.
async function refusedBy(kind) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const release = takeTaskLaunchLock(project, 'DH-2', ACTOR, kind);
  const deps = { ...parts('DH-1', 'VERIFY', () => assert.fail('nothing is launched')), launchWaitMs: 2000, pause: async () => {} };
  try { return await deliver(project, 'DH-1', ACTOR, deps); } finally { release(); }
}

test('a refusal by another task\'s launch says the holder is a launch', async () => {
  const result = await refusedBy('launch');
  assert.equal(result.outcome, 'blocked', JSON.stringify(result));
  assert.match(result.reason, new RegExp(`^delivery lock held by process ${process.pid} on ${os.hostname()} for task DH-2; the holder is a launch`));
});

test('a refusal by a holder with no kind keeps the delivery wording', async () => {
  const result = await refusedBy(null);
  assert.equal(result.outcome, 'blocked', JSON.stringify(result));
  assert.match(result.reason, new RegExp(`^delivery lock held by process ${process.pid} on \\S+ for task DH-2;`));
  assert.doesNotMatch(result.reason, /a launch/);
});

test('a launch of the same task still refuses its hb deliver at once', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const release = takeTaskLaunchLock(project, 'DH-1', ACTOR, 'launch');
  const deps = { ...parts('DH-1', 'VERIFY', () => assert.fail('nothing is launched')), pause: () => assert.fail('no wait for a launch of the same task') };
  const result = await deliver(project, 'DH-1', ACTOR, deps);
  assert.equal(result.outcome, 'blocked', JSON.stringify(result));
  assert.match(result.reason, new RegExp(`^delivery lock held by process ${process.pid} on \\S+ for task DH-1;`));
  assert.match(result.nextAction, /wait for that delivery to finish/);
  release();
});

test('under admission auto, the relock after a build waits for another task\'s launch and goes on into the integration', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-lock-'));
  fs.mkdirSync(path.join(project, '.git'));
  const launched = [];
  let release = null;
  const deps = autoParts('DH-1', 'IMPLEMENTING', async (workflow, at) => {
    launched.push(workflow);
    if (workflow === 'hornbook-task') {
      // The build named its run and let the project lock go; another task's launch takes it.
      release = takeTaskLaunchLock(project, 'DH-2', ACTOR, 'launch');
      at.stage = 'VERIFY';
      return { verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } };
    }
    at.stage = 'ACCEPTANCE';
    return PASSED;
  });
  deps.pause = async () => release();
  const result = await deliver(project, 'DH-1', ACTOR, deps);
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.deepEqual(launched, ['hornbook-task', 'hornbook-integrate']);
  assert.deepEqual(fs.readdirSync(path.join(project, '.git/hb')), []);
});
