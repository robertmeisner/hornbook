// hb pump --total (issue #166): one count of the project's occupied places that every start, claim and handoff shares.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchingTasks, pumpCycle, reexecPump } from '../src/pump.mjs';
import { reexecContinuous } from '../src/pump-continuous.mjs';
import { statePath } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const ACTOR = 'claude:coordinator';
const ACTIONS = /^(start|claim|handoff|answer|refresh) /;

const run = (id, workflow, task, status = 'running') => ({
  id, workflow: `hornbook-${workflow}`, task, status, stale: false, live: ['running', 'pending', 'queued'].includes(status), started: NOW - 600000, ended: NOW - 600000,
});

// The facts and actions of one project; every action is kept in `calls`. `runs` may be an array (with an `unattributed`
// list) or a function answering the inventory afresh; `launches` likewise, and it may throw.
function fake({ runs = [], recorded = {}, refining = [], ready = [], starts = {}, refreshes = {}, launches = () => ({ tasks: [], unnamed: [] }), handoffs, handoffResults = {} } = {}) {
  const calls = [], lines = [];
  const io = {
    runs: () => (typeof runs === 'function' ? runs() : runs),
    recorded: () => new Map(Object.entries(recorded)),
    decision: () => ({ decision: false }),
    answer(id) { calls.push(`answer ${id}`); return {}; },
    check(id) { calls.push(`check ${id}`); return { verdict: 'passed' }; },
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      const out = starts[`${workflow} ${task}`];
      return (typeof out === 'function' ? out() : out) ?? { run: `new-${task}` };
    },
    propose: (n) => ({ ids: ready.slice(0, n), free: n }),
    claim(id) { calls.push(`claim ${id}`); return `receipt-${id}`; },
    refresh(id) { calls.push(`refresh ${id}`); return refreshes[id] ?? { outcome: 'no-op' }; },
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => refining.map((id) => ({ id, condition: null })),
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: (since) => fake.launches(since),
    max: () => 1,
    ...(handoffs && { handoffs: () => handoffs, handoff(id) { calls.push(`handoff ${id}`); return handoffResults[id]; } }),
  };
  fake.launches = launches;
  const memo = { said: new Set(), tried: new Set() };
  const cycle = ({ total, builds = 1, grooms = 1 }) => pumpCycle({ actor: ACTOR, builds, grooms, total, io, memo, now: NOW, say: (l) => lines.push(l) });
  return { cycle, lines, calls, actions: () => calls.filter((c) => ACTIONS.test(c)) };
}

test('one place across build, groom and adjudication: a launching task with a live run is counted once', async () => {
  const p = fake({
    runs: [run('run-a', 'task', 'A'), run('groom-g', 'groom', 'G', 'completed')],
    recorded: { 'groom-g': 'passed' },
    refining: ['G', 'R'], ready: ['B'],
    // A's launch row is recent, so the launch read names A as well as its live run.
    launches: () => ({ tasks: ['A'], unnamed: [] }),
  });
  await p.cycle({ total: 2, builds: 2, grooms: 1 });
  assert.deepEqual(p.actions(), ['start hornbook-adjudicate G']);
  assert.ok(p.lines.some((l) => l.includes('run run-a') && l.includes(`run new-G`) && !l.includes('launching A')), p.lines.join('\n'));
});

test('a held answer keeps its place', async (t) => {
  await t.test('(a) a build start that answered an error, while the fresh inventory lists a run of it, is neither refreshed nor retried', async () => {
    const inventory = [];
    const p = fake({
      runs: () => [...inventory],
      ready: ['B', 'C'], refining: ['R'],
      // The start answers an error, yet a run of B appears in the inventory read afterwards.
      starts: { 'hornbook-task B': () => { inventory.push(run('late-b', 'task', 'B')); return { error: 'its branch names an older release' }; } },
      refreshes: { B: { outcome: 'pushed', release: { from: '1', to: '2' } } },
    });
    await p.cycle({ total: 1, builds: 2, grooms: 1 });
    assert.deepEqual(p.actions(), ['claim B', 'start hornbook-task B']);
  });
  await t.test('(a, control) with no run or launch of it and a free place, the refresh and retry still run', async () => {
    const p = fake({
      ready: ['B'],
      starts: { 'hornbook-task B': { error: 'its branch names an older release' } },
      refreshes: { B: { outcome: 'pushed', release: { from: '1', to: '2' } } },
    });
    await p.cycle({ total: 1, builds: 1, grooms: 0 });
    assert.deepEqual(p.actions(), ['claim B', 'start hornbook-task B', 'refresh B', 'start hornbook-task B']);
  });
  await t.test('(b) a handoff answering held is followed by no start or claim; (c) a next cycle whose launch read throws starts nothing', async () => {
    const p = fake({
      ready: ['B'], refining: ['R'],
      handoffs: [{ run: 'q1', workflow: 'hornbook-task', task: 'H' }],
      handoffResults: { q1: { state: 'held', reason: 'no later allowed profile can continue it' } },
    });
    await p.cycle({ total: 1, builds: 1, grooms: 1 });
    assert.deepEqual(p.actions(), ['handoff q1']);
    fake.launches = () => { throw new Error('runs.jsonl: EACCES'); };
    await p.cycle({ total: 1, builds: 1, grooms: 1 });
    assert.deepEqual(p.actions(), ['handoff q1']);
    assert.ok(p.lines.some((l) => l.includes('the pending launches could not be read (runs.jsonl: EACCES)')), p.lines.join('\n'));
  });
});

test('a restarted pump waits for an ambiguous launch', async (t) => {
  await t.test('a launch proof with no run in runs.jsonl holds the place and is named', async () => {
    const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-total-'));
    try {
      fs.mkdirSync(statePath(project), { recursive: true });
      fs.writeFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify({ workflow: 'hornbook-task', deliveryLaunch: { task: 'L', branch: 'hb/task/L' } })}\n`);
      const p = fake({ ready: ['B'], refining: ['R'], launches: (since) => ({ tasks: launchingTasks(project, since), unnamed: [] }) });
      await p.cycle({ total: 1, builds: 1, grooms: 1 });
      assert.deepEqual(p.actions(), []);
      assert.ok(p.lines.some((l) => l.includes('--total 1') && l.includes('launching L')), p.lines.join('\n'));
    } finally { fs.rmSync(project, { recursive: true, force: true }); }
  });
  await t.test('an unattributed active run holds the place', async () => {
    const p = fake({ runs: Object.assign([], { unattributed: ['u1'] }), ready: ['B'], refining: ['R'] });
    await p.cycle({ total: 1, builds: 1, grooms: 1 });
    assert.deepEqual(p.actions(), []);
    assert.ok(p.lines.some((l) => l.includes('--total 1') && l.includes('run u1')), p.lines.join('\n'));
  });
});

test('a paused run holds the place, while ended runs are still checked and the pause is named', async () => {
  const p = fake({ runs: [run('p1', 'task', 'P', 'paused'), run('e1', 'task', 'E', 'completed')], ready: ['B'], refining: ['R'] });
  await p.cycle({ total: 1, builds: 1, grooms: 1 });
  assert.deepEqual(p.calls, ['check e1']);
  assert.ok(p.lines.some((l) => l.startsWith('NEEDS COORDINATOR: run p1 of P is paused')), p.lines.join('\n'));
});

// A child process double that emits spawn on the next turn.
function child() {
  const c = new EventEmitter();
  c.unref = () => {};
  setImmediate(() => c.emit('spawn'));
  return c;
}

test('the total option', async () => {
  const cli = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-total-cli-'));
  const env = { ...process.env };
  delete env.HB_READONLY;
  const hb = (...args) => spawnSync(process.execPath, [cli, 'pump', '--as', 'x:y', ...args, '--project', project], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  try {
    const zero = hb('--total', '0');
    assert.notEqual(zero.status, 0);
    assert.match(zero.stderr, /--total needs a whole number of at least 1/);
    const land = hb('--total', '1', '--land');
    assert.notEqual(land.status, 0);
    assert.match(land.stderr, /--total cannot go with --land/);
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
  const argv = [];
  const spawn = (cmd, a) => { argv.push(a); return child(); };
  await reexecPump('/p', { actor: ACTOR, builds: 1, grooms: 1, total: 1, cycles: 2 }, spawn);
  await reexecContinuous('/p', { actor: ACTOR, builds: 1, grooms: 1, total: 1 }, spawn);
  for (const a of argv) assert.deepEqual(a.slice(a.indexOf('--total'), a.indexOf('--total') + 2), ['--total', '1']);
});
