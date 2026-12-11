// DH-1893: a recheck or conflict repair someone started by hand is in hb's run records at once but in Archon's list only
// once Archon names it, so the pump holds a task with a fresh launch (LAUNCH_HOLD_MS) before it starts the code recheck
// of a repaired head or a conflict repair, as it does before a build; a launch Archon has not named yet holds neither.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-11T04:20:00Z');
const MIN = 60000;
const at = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
const ACTOR = 'claude:coordinator';

// One project's facts as plain values. `launched` maps a task to the time of its hand launch in hb's run records,
// `unnamed` lists the launches Archon has not named yet, and `stage` is every task's stage.
function pumpFake({ runs = [], verify = [], closed = () => [], stage = 'VERIFY', launched = {}, unnamed = [] }) {
  const calls = [], lines = [];
  let n = 0;
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(runs.filter((r) => !r.live).map((r) => [r.id, 'passed'])),
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      const id = `run-${++n}`;
      runs.push({ id, workflow, task, status: 'running', live: true, stale: false, started: NOW, ended: NOW });
      return { run: id };
    },
    propose: () => ({ ids: [], free: 0 }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [],
    status: () => ({ stage, condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: (since) => ({ tasks: Object.keys(launched).filter((t) => launched[t] >= since), unnamed }),
    max: () => 3,
    verifying: () => verify.map((id) => ({ id, condition: null })),
    conflicts: () => closed(),
    lane(sub) {
      if (sub === 'status') return { lane: null };
      throw new Error(`unexpected lane command ${sub}`);
    },
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = async (now = NOW) => {
    const result = await pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, io, memo, now, say: (line) => lines.push(line) });
    await result.landing;
  };
  const starts = (workflow, task) => calls.filter((c) => c === `start ${workflow} ${task}`).length;
  const launching = (task) => lines.filter((l) => l.startsWith(`${task} is being launched`)).length;
  return { lines, cycle, starts, launching };
}

// DH-11's lane conflict at 30 minutes ago was repaired by a hornbook-conflict run that ended 20 minutes ago; the task is
// at REVIEW and its repaired head has no code recheck yet.
const repaired = (extra) => pumpFake({
  stage: 'REVIEW',
  closed: () => [{ task: 'DH-11', at: at(30) }],
  runs: [{ id: 'repair-1', workflow: 'hornbook-conflict', task: 'DH-11', status: 'completed', live: false, stale: false, started: NOW - 25 * MIN, ended: NOW - 20 * MIN }],
  ...extra,
});

test('a repaired head whose recheck was launched by hand a minute ago gets no second recheck, and the hold is said once', async () => {
  const p = repaired({ launched: { 'DH-11': NOW - MIN } });
  await p.cycle();
  await p.cycle(NOW + MIN);
  assert.equal(p.starts('hornbook-recheck', 'DH-11'), 0, p.lines.join('\n'));
  assert.equal(p.launching('DH-11'), 1, p.lines.join('\n'));
});

test('a repaired head with no hand launch, or one Archon has not named yet, gets its recheck as before', async () => {
  for (const extra of [{}, { unnamed: [{ name: 'launch-x.log', pid: 4242 }] }]) {
    const p = repaired(extra);
    await p.cycle();
    assert.equal(p.starts('hornbook-recheck', 'DH-11'), 1, p.lines.join('\n'));
    assert.equal(p.launching('DH-11'), 0, p.lines.join('\n'));
  }
});

test('a hand launch of the recheck older than the hold no longer holds it: a later cycle starts the recheck once', async () => {
  const p = repaired({ launched: { 'DH-11': NOW - MIN } });
  await p.cycle();
  assert.equal(p.starts('hornbook-recheck', 'DH-11'), 0, p.lines.join('\n'));
  await p.cycle(NOW + 5 * MIN);
  await p.cycle(NOW + 6 * MIN);
  assert.equal(p.starts('hornbook-recheck', 'DH-11'), 1, p.lines.join('\n'));
});

test('a task waiting for its conflict repair, launched by hand a minute ago, gets no repair until a cycle after the hold', async () => {
  const p = pumpFake({ verify: ['DH-12'], closed: () => [{ task: 'DH-12', at: at(20) }], launched: { 'DH-12': NOW - MIN } });
  await p.cycle();
  await p.cycle(NOW + 2 * MIN);
  assert.equal(p.starts('hornbook-conflict', 'DH-12'), 0, p.lines.join('\n'));
  assert.equal(p.launching('DH-12'), 1, p.lines.join('\n'));
  await p.cycle(NOW + 5 * MIN);
  await p.cycle(NOW + 6 * MIN);
  assert.equal(p.starts('hornbook-conflict', 'DH-12'), 1, p.lines.join('\n'));
});

test('a task waiting for its conflict repair is not held by a launch Archon has not named yet', async () => {
  const p = pumpFake({ verify: ['DH-12'], closed: () => [{ task: 'DH-12', at: at(20) }], unnamed: [{ name: 'launch-x.log', pid: 4242 }] });
  await p.cycle();
  assert.equal(p.starts('hornbook-conflict', 'DH-12'), 1, p.lines.join('\n'));
});
