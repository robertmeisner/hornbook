// DH-2151: a recent launch row stops holding its task once the run list shows its own run ended.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { launchingTasks, pumpCycle } from '../src/pump.mjs';
import { poolWaiting } from '../src/pump-economy.mjs';
import { statePath } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const ACTOR = 'claude:coordinator';
const ACTIONS = /^(start|claim|handoff) /;
const at = (ms) => new Date(NOW - ms).toISOString();

const project = fs.mkdtempSync(path.join(TEST_TMP, 'launch-settled-'));
fs.mkdirSync(statePath(project), { recursive: true });
const pool = fs.mkdtempSync(path.join(TEST_TMP, 'launch-settled-pool-'));
const journal = (...rows) => fs.writeFileSync(statePath(project, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
const launchRow = (run, task, ms, workflow = 'hornbook-groom') => ({ launch: `l-${run}`, run, workflow, task, at: at(ms) });

// P's groom r1, launched a minute ago, as the run list shows it: cancelled 30 seconds ago, or still running.
const r1 = (status) => ({ id: 'r1', workflow: 'hornbook-groom', task: 'P', subject: null, status, stale: false, live: status === 'running',
  started: NOW - 55000, ended: status === 'running' ? NOW - 55000 : NOW - 30000 });

// The facts and actions of one project; launches(since, ended) reads the journal as projectIo does.
function fake({ runs = [], ready = [], refining = [] } = {}) {
  const calls = [], lines = [];
  const io = {
    runs: () => [...runs],
    recorded: () => new Map(runs.filter((r) => !r.live).map((r) => [r.id, 'retired'])),
    decision: () => ({ decision: false }),
    check(id) { calls.push(`check ${id}`); return { verdict: 'passed' }; },
    start(workflow, task) { calls.push(`start ${workflow} ${task}`); return { run: `new-${task}` }; },
    propose: (n) => ({ ids: ready.filter((id) => !calls.includes(`claim ${id}`)).slice(0, n), free: n }),
    claim(id) { calls.push(`claim ${id}`); return `receipt-${id}`; },
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => refining.map((id) => ({ id, condition: null })),
    status: () => ({ stage: 'REFINING', condition: null, fastLane: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: (since, ended) => { const workflows = new Map(); return { tasks: launchingTasks(project, since, workflows, ended), unnamed: [], workflows }; },
    poolWaiting: () => poolWaiting(pool),
    max: () => 3,
  };
  const cycle = (economy) => pumpCycle({ actor: ACTOR, builds: 3, grooms: 2, economy, io, memo: { said: new Set(), tried: new Set() }, now: NOW, say: (l) => lines.push(l) });
  return { cycle, lines, actions: () => calls.filter((c) => ACTIONS.test(c)) };
}
const ECONOMY = { total: 5, roles: { build: 2, refine: 1 } };
const economyRefine = (runs) => fake({ runs, refining: ['G'] });
const sameTask = (runs) => fake({ runs, ready: ['P'] });

test('launch reader: a launch whose run ended holds nothing, while a later launch of the same task holds', () => {
  journal(launchRow('r1', 'P', 60000));
  let workflows = new Map();
  assert.deepEqual(launchingTasks(project, NOW - 5 * 60000, workflows, (id) => id === 'r1'), []);
  assert.equal(workflows.has('P'), false);
  journal(launchRow('r1', 'P', 60000), launchRow('r2', 'P', 30000, 'hornbook-task'));
  workflows = new Map();
  assert.deepEqual(launchingTasks(project, NOW - 5 * 60000, workflows, (id) => id === 'r1'), ['P']);
  assert.equal(workflows.get('P'), 'hornbook-task');
  // Without the predicate it answers as before.
  assert.deepEqual(launchingTasks(project, NOW - 5 * 60000), ['P']);
});

test('economy refine place: a groom of another task starts once a quickly cancelled groom has ended', async () => {
  journal(launchRow('r1', 'P', 60000));
  const p = economyRefine([r1('cancelled')]);
  await p.cycle(ECONOMY);
  assert.deepEqual(p.actions(), ['start hornbook-groom G'], p.lines.join('\n'));
});

test('same task: the next run of a task starts once its quickly ended run has stopped', async () => {
  journal(launchRow('r1', 'P', 60000));
  const p = sameTask([r1('cancelled')]);
  await p.cycle();
  assert.deepEqual(p.actions(), ['claim P', 'start hornbook-task P'], p.lines.join('\n'));
});

test('still holds: a launch whose run is running, not listed yet, or a resume after the run ended', async () => {
  // A resume reuses the run id: its launch row, newer than the listed end, still holds (PO guidance R1).
  const resumed = () => journal(launchRow('r1', 'P', 60000), launchRow('r1', 'P', 10000));
  const cases = [['running', () => journal(launchRow('r1', 'P', 60000)), [r1('running')]],
    ['not listed', () => journal(launchRow('r1', 'P', 60000)), []],
    ['resumed', resumed, [r1('cancelled')]]];
  for (const [name, write, runs] of cases) {
    write();
    const economy = economyRefine(runs);
    await economy.cycle(ECONOMY);
    assert.deepEqual(economy.actions(), [], `${name}: ${economy.lines.join('\n')}`);
    const holder = name === 'running' ? 'run r1' : 'launching P';
    assert.ok(economy.lines.some((l) => l.startsWith(`no refine place is free in the agent pool (refine 1, held by ${holder})`)), `${name}: ${economy.lines.join('\n')}`);
    const same = sameTask(runs);
    await same.cycle();
    assert.deepEqual(same.actions(), [], `${name}: ${same.lines.join('\n')}`);
    if (name !== 'running') assert.ok(same.lines.some((l) => l.startsWith('P is being launched')), `${name}: ${same.lines.join('\n')}`);
  }
});
