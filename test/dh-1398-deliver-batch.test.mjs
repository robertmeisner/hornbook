// DH-1409: hb deliver --batch builds each task to VERIFY one after another, then lands the built ones through one lane,
// so the whole suite runs once for the batch. The batch cases drive deliverBatch with a fake deliverOne and a fake lane;
// one case runs the real deliver on the integration fixture to show the build-only option stops at VERIFY.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { TEST_TMP } from './temp-root.mjs';
import { COORD, fixture, ROOT, untilSupervisorsEnd, useArchon } from './integrate-helpers.mjs';
import { builderIdentity } from '../src/build.mjs';
// A namespace import: before deliverBatch exists each case fails on its own, not the whole file at load.
import * as delivery from '../src/deliver.mjs';
import { importHost } from '../src/host.mjs';

const AS = 'claude:coord';

// A fake lane that records every call; `over` replaces one of its answers.
function fakeLane(over = {}) {
  const calls = [];
  let lane = null;
  const lane$ = {
    calls,
    status: () => { calls.push(['status']); return lane ? { lane, next: 'hb lane split [<task>...]' } : { lane: null }; },
    prep: (_p, tasks) => {
      calls.push(['prep', tasks]);
      lane = 'lane-1';
      return over.prep?.(tasks) ?? { ok: true, lane, added: tasks, missing: [], steps: tasks.map((task) => ({ task, samePatch: true })), lines: [] };
    },
    check: () => { calls.push(['check']); return over.check?.() ?? { ok: true, lines: ['the checks passed'] }; },
    land: (_p, { actor }) => { calls.push(['land', actor]); return { ok: true, lane, tasks: calls.find((c) => c[0] === 'prep')[1], lines: ['landed'] }; },
  };
  return lane$;
}

// A fake deliverOne: built unless `results` names another answer for the task.
function fakeDeliver(results = {}) {
  const calls = [];
  const deliverOne = async (_p, id, actor, opts) => {
    calls.push({ id, actor, buildOnly: opts.buildOnly });
    return results[id] ?? { outcome: 'built', task: id };
  };
  return { calls, deliverOne };
}

const named = (calls, name) => calls.filter((c) => c[0] === name);

test('lands two built tasks', async () => {
  const lane = fakeLane();
  const one = fakeDeliver();
  const result = await delivery.deliverBatch(TEST_TMP, ['a', 'b'], AS, { deliverOne: one.deliverOne, lane });
  assert.deepEqual(one.calls, [{ id: 'a', actor: AS, buildOnly: true }, { id: 'b', actor: AS, buildOnly: true }]);
  assert.deepEqual(named(lane.calls, 'prep'), [['prep', ['a', 'b']]]);
  assert.equal(named(lane.calls, 'check').length, 1);
  assert.deepEqual(named(lane.calls, 'land'), [['land', AS]]);
  assert.equal(result.outcome, 'landed', JSON.stringify(result));
  assert.deepEqual([result.landed, result.left], [['a', 'b'], []]);
});

test('a failed build is left out', async () => {
  const lane = fakeLane();
  const blocked = { outcome: 'blocked', task: 'b', reason: 'source run did not produce a reviewed task ready for integration', nextAction: 'run hb task status b --json' };
  const one = fakeDeliver({ b: blocked });
  const result = await delivery.deliverBatch(TEST_TMP, ['a', 'b'], AS, { deliverOne: one.deliverOne, lane });
  assert.deepEqual(named(lane.calls, 'prep'), [['prep', ['a']]]);
  assert.equal(named(lane.calls, 'check').length, 1);
  assert.equal(named(lane.calls, 'land').length, 1);
  assert.equal(result.outcome, 'landed');
  assert.deepEqual(result.landed, ['a']);
  assert.deepEqual(result.left, [{ task: 'b', outcome: 'blocked', reason: blocked.reason, nextAction: blocked.nextAction }]);
});

test('a failed check lands nothing', async () => {
  const lane = fakeLane({ check: () => ({ ok: false, lines: ['test failed'] }) });
  const result = await delivery.deliverBatch(TEST_TMP, ['a', 'b'], AS, { ...fakeDeliver(), lane });
  assert.equal(named(lane.calls, 'check').length, 1);
  assert.equal(named(lane.calls, 'land').length, 0);
  assert.equal(result.outcome, 'blocked');
  assert.equal(result.lane, 'lane-1');
  assert.match(result.reason, /lane lane-1/);
  assert.equal(result.nextAction, 'hb lane split [<task>...]');
});

test('a merge owing a recheck, a task prep left out, a thrown lane error or an existing lane stops before the next lane step', async () => {
  const recheck = fakeLane({ prep: (tasks) => ({ ok: true, lane: 'lane-1', missing: [], steps: tasks.map((task) => ({ task, samePatch: task !== 'b' })), lines: [] }) });
  const owed = await delivery.deliverBatch(TEST_TMP, ['a', 'b'], AS, { ...fakeDeliver(), lane: recheck });
  assert.deepEqual([named(recheck.calls, 'check').length, named(recheck.calls, 'land').length], [0, 0]);
  assert.equal(owed.outcome, 'blocked');
  assert.match(owed.reason, /b/);
  assert.match(owed.nextAction, new RegExp(`^hb lane recheck --as ${AS}`));

  const missing = fakeLane({ prep: () => ({ ok: false, lane: 'lane-1', missing: ['b'], steps: [{ task: 'a', samePatch: true }], lines: ['b: left out, src/x conflict'] }) });
  const left = await delivery.deliverBatch(TEST_TMP, ['a', 'b'], AS, { ...fakeDeliver(), lane: missing });
  assert.deepEqual([named(missing.calls, 'check').length, named(missing.calls, 'land').length], [0, 0]);
  assert.equal(left.outcome, 'blocked');
  assert.match(left.reason, /b: left out, src\/x conflict/);
  assert.match(left.nextAction, /^hb lane status/);

  // No task joined, so there is nothing to check or land: the next step is the one hb lane status gives an empty lane.
  const empty = fakeLane({ prep: (tasks) => ({ ok: false, lane: 'lane-1', missing: tasks, steps: [], createdEmpty: true, lines: tasks.map((t) => `${t}: left out, it is at REVIEW`) }) });
  const { status } = empty;
  empty.status = () => ({ ...status(), next: 'hb lane prep <task>... (or hb lane drop)' });
  const none = await delivery.deliverBatch(TEST_TMP, ['a', 'b'], AS, { ...fakeDeliver(), lane: empty });
  assert.deepEqual([named(empty.calls, 'check').length, named(empty.calls, 'land').length, none.outcome], [0, 0, 'blocked']);
  assert.match(none.reason, /a: left out, it is at REVIEW/);
  assert.match(none.nextAction, /hb lane drop/);
  assert.doesNotMatch(none.nextAction, /hb lane (check|land)/);

  const thrown = fakeLane({ check: () => { throw new Error('release test configures no checks'); } });
  const refused = await delivery.deliverBatch(TEST_TMP, ['a', 'b'], AS, { ...fakeDeliver(), lane: thrown });
  assert.equal(named(thrown.calls, 'land').length, 0);
  assert.equal(refused.outcome, 'blocked');
  assert.match(refused.reason, /configures no checks/);

  const existing = fakeLane();
  existing.status = () => ({ lane: 'lane-0', steps: [{ task: 'z' }] });
  const one = fakeDeliver();
  const stopped = await delivery.deliverBatch(TEST_TMP, ['a', 'b'], AS, { deliverOne: one.deliverOne, lane: existing });
  assert.deepEqual([one.calls, existing.calls], [[], []]);
  assert.equal(stopped.outcome, 'blocked');
  assert.equal(stopped.nextAction, 'hb lane status');
});

test('the real deliver stops at VERIFY', async () => {
  const p = fixture({ delivery: true });
  const archon = useArchon(p);
  process.env.ARCHON_HOME = path.join(archon.state, 'archon-home');
  importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
  archon.hold();
  const result = await untilSupervisorsEnd(archon, async () => {
    const delivered = await delivery.deliver(p.project, 'DH-1', COORD, { buildOnly: true, admission: 'isolated test capacity', saySource: () => {}, sayAdmission: () => {} });
    assert.equal(archon.running().length, 1, 'the result arrives while the supervisor of its build still runs');
    return delivered;
  });
  assert.equal(result.outcome, 'built', result.reason);
  assert.equal(result.status.stage, 'VERIFY');
  assert.equal(result.source.verdict, 'passed');
  assert.deepEqual(archon.argv().filter((a) => a[0] === 'run').map((a) => a[1]), ['hornbook-task']);
  assert.deepEqual(archon.running(), [], 'no supervisor outlives the delivery');
});

// A process that records itself as hb's supervisor does, started as Windows starts it: the test's own detached child.
const supervisor = (code) => spawn(process.execPath, ['-e', code, '--', '--supervise'], { detached: true, stdio: 'ignore', windowsHide: true });

test('a failed launch keeps its error and still waits for the supervisor', async () => {
  const archon = useArchon();
  archon.hold();
  let child;
  await assert.rejects(untilSupervisorsEnd(archon, async () => { child = supervisor(''); throw new Error('the launch failed'); }), /^Error: the launch failed$/);
  assert.equal(child.exitCode, 0, 'it ended by itself');
  assert.deepEqual([archon.supervisors().map((s) => s.pid), archon.running()], [[child.pid], []]);
});

test('a supervisor that never ends fails the wait by name and is stopped', async () => {
  const archon = useArchon();
  let child;
  await assert.rejects(untilSupervisorsEnd(archon, async () => { child = supervisor('setInterval(() => {}, 1000)'); }, { limitMs: 1000 }),
    (error) => error.message.includes(`pid ${child.pid} still ran`) && error.message.endsWith('stopped now'));
  assert.notEqual(child.exitCode ?? child.signalCode, null, 'it was stopped');
});

// Windows records no start time and soon gives the number of an ended program to a new one (DH-2787).
test('a supervisor that ended is not taken for the program that got its number', async (t) => {
  const archon = useArchon();
  const pids = () => archon.running().map((s) => s.pid);
  archon.hold();
  let child, sign;
  await untilSupervisorsEnd(archon, async () => {
    child = supervisor('');
    const record = path.join(archon.state, `supervisor-${child.pid}.json`);
    sign = path.join(archon.state, `supervisor-${child.pid}.ended`);
    while (!fs.statSync(record, { throwIfNoEntry: false })?.size) {
      assert.equal(child.exitCode, null, 'the supervisor ended before it recorded itself');
      await delay(20);
    }
    fs.writeFileSync(record, JSON.stringify({ pid: child.pid, startTime: null }));
    assert.deepEqual([pids(), fs.existsSync(sign)], [[child.pid], false], 'a held supervisor counts and has not signed off');
  });
  assert.equal(child.exitCode, 0, 'it ended by itself');
  t.mock.method(process, 'kill', () => true); // Another program has the number now.
  assert.deepEqual(pids(), [child.pid], 'a fresh sign does not end the wait: hb may still be at its exit work');
  const hourAgo = new Date(Date.now() - 3600 * 1000);
  if (fs.existsSync(sign)) fs.utimesSync(sign, hourAgo, hourAgo);
  assert.deepEqual(pids(), [], 'the ended supervisor counts as running');
  fs.rmSync(sign);
  assert.deepEqual(pids(), [child.pid], 'without a sign the number counts');
});

test('the CLI', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'deliver', '--batch', 'DH-1', '--as', 'claude:x'], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /two or more/);
});
