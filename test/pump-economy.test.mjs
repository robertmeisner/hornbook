// hb pump --economy (DH-2144): the pump starts builds, small fixes and grooms by the agent pool's role places.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchingTasks, projectIo, pumpCycle, pumpStartEnv, reexecPump } from '../src/pump.mjs';
import { reexecContinuous } from '../src/pump-continuous.mjs';
import { economyOptions, poolWaiting } from '../src/pump-economy.mjs';
import { statePath } from '../src/names.mjs';
import { makeReady, refine, setup, task } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const ACTOR = 'claude:coord';
const ACTIONS = /^(start|claim|handoff) /;
const POOL = { total: 5, roles: { build: 2, 'small-fix': 1, refine: 1 } };

const run = (id, workflow, task) => ({ id, workflow: `hornbook-${workflow}`, task, status: 'running', stale: false, live: true, started: NOW - 600000, ended: NOW - 600000 });

// A fresh pool folder under the test folder, with one live waiting record per role given (this process is alive).
const pools = fs.mkdtempSync(path.join(TEST_TMP, 'economy-pools-'));
test.after(() => removeFolder(pools));
let folders = 0;
function pool(...roles) {
  const dir = path.join(pools, `pool-${++folders}`);
  fs.mkdirSync(dir, { recursive: true });
  roles.forEach((role, i) => fs.writeFileSync(path.join(dir, `wait-${String(NOW + i).padStart(15, '0')}-${String(process.pid).padStart(10, '0')}.json`),
    JSON.stringify({ version: 1, pid: process.pid, run: `waiting-${i}`, node: 'implement', role, provider: 'claude' })));
  return dir;
}

// The facts and actions of one project. A started run joins the run list the next cycle reads, with no pool record.
function fake({ runs = [], ready = [], refining = [], fastLane = [], launches = () => ({ tasks: [], unnamed: [] }), dir = pool(), more = {} } = {}) {
  const calls = [], lines = [], inventory = [...runs];
  const io = {
    runs: () => [...inventory],
    recorded: () => new Map(),
    decision: () => ({ decision: false }),
    check(id) { calls.push(`check ${id}`); return { verdict: 'passed' }; },
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      inventory.push(run(`new-${task}`, workflow.replace('hornbook-', ''), task));
      return { run: `new-${task}` };
    },
    propose: (n) => ({ ids: ready.filter((id) => !calls.includes(`claim ${id}`)).slice(0, n), free: n }),
    claim(id) { calls.push(`claim ${id}`); return `receipt-${id}`; },
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => refining.map((id) => ({ id, condition: null })),
    status: (id) => ({ stage: 'REFINING', condition: null, fastLane: fastLane.includes(id) ? { selected: true } : null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches,
    poolWaiting: () => poolWaiting(dir),
    max: () => 3,
    ...more,
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = (economy = POOL, opts = {}) => pumpCycle({ actor: ACTOR, builds: 3, grooms: 2, economy, io, memo, now: NOW, say: (l) => lines.push(l), ...opts });
  return { cycle, lines, actions: () => calls.filter((c) => ACTIONS.test(c)) };
}

test('build places: a started build holds its place before it reaches its agent step, and a waiting build step holds back the next', async () => {
  const p = fake({ runs: [run('run-a', 'task', 'A')], ready: ['B', 'C', 'D'] });
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.actions(), ['claim B', 'start hornbook-task B']);
  assert.ok(p.lines.some((l) => l.startsWith('no build place is free in the agent pool (build 2, held by run run-a, ')), p.lines.join('\n'));

  const waiting = fake({ ready: ['B'], dir: pool('build') });
  await waiting.cycle();
  assert.deepEqual(waiting.actions(), []);
  assert.ok(waiting.lines.some((l) => l.includes('a build step waits in the pool')), waiting.lines.join('\n'));
});

test('build places: the build that follows a conflict repair waits for a free build place', async () => {
  // The delivered conflict repair of T still fails a check, so its record asks for one build of T (DH-1789, DH-3149).
  const repaired = { ...run('fix-t', 'conflict', 'T'), status: 'completed', live: false, started: NOW - 60000, ended: NOW - 30000 };
  const more = {
    conflicts: () => [{ task: 'T', at: new Date(NOW - 120000).toISOString() }],
    verifying: () => [],
    brief: () => ({ claims: [{ task: 'T', actor: { id: ACTOR } }], decisions: [], next: [{ id: 'T', stage: 'REVIEW', action: `repair: hb run hornbook-task --task T --as ${ACTOR}` }] }),
    status: () => ({ stage: 'REVIEW', condition: null, claim: { actor: { id: ACTOR } }, repairOwed: { run: 'fix-t', head: 'a'.repeat(40), check: 'changed', tests: [], at: new Date(NOW - 20000).toISOString() } }),
  };
  const full = fake({ runs: [run('run-a', 'task', 'A'), run('run-b', 'task', 'B'), repaired], more });
  await full.cycle();
  assert.deepEqual(full.actions(), [], full.lines.join('\n'));
  const free = fake({ runs: [run('run-a', 'task', 'A'), repaired], more });
  await free.cycle();
  assert.deepEqual(free.actions(), ['start hornbook-task T'], free.lines.join('\n'));
});

test('a held build route stops the claim when the caller passes no build count, as a host supervisor does', async () => {
  const HOLD = { route: 'claude/claude-sonnet-5-5', credits: false, until: '2026-12-15T00:00:00.000Z', error: 'provider usage limit' };
  const held = fake({ ready: ['B'], more: { holds: (wf) => (wf === 'hornbook-task' ? [HOLD] : []) } });
  await held.cycle(POOL, { builds: undefined });
  assert.deepEqual(held.actions(), [], held.lines.join('\n'));
  const free = fake({ ready: ['B'], more: { holds: () => [] } });
  await free.cycle(POOL, { builds: undefined });
  assert.deepEqual(free.actions(), ['claim B', 'start hornbook-task B'], free.lines.join('\n'));
});

test('a small fix starts on the small-fix place while every build place is taken', async () => {
  const p = fake({ runs: [run('run-a', 'task', 'A'), run('run-b', 'task', 'B')], ready: ['F', 'S'], fastLane: ['S'] });
  await p.cycle();
  assert.deepEqual(p.actions(), ['claim S', 'start hornbook-task S']);
});

test('work whose kind is unclear or uncapped never runs past the pool', async (t) => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'economy-'));
  fs.mkdirSync(statePath(project), { recursive: true });
  const journal = (...rows) => fs.writeFileSync(statePath(project, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const fromJournal = (since) => { const workflows = new Map(); return { tasks: launchingTasks(project, since, workflows), unnamed: [], workflows }; };
  const recheck = { launch: 'l1', run: 'r1', workflow: 'hornbook-recheck', task: 'X', at: new Date(NOW - 60000).toISOString() };
  const roles = { total: 5, roles: { build: 2, refine: 1 } };

  await t.test('a groom starts beside a recent named recheck launch', async () => {
    journal(recheck);
    const p = fake({ refining: ['G'], launches: fromJournal });
    await p.cycle(roles);
    assert.deepEqual(p.actions(), ['start hornbook-groom G']);
  });
  await t.test('no groom starts beside an unnamed launch or a build launch proof with no run row', async () => {
    const unnamed = fake({ refining: ['G'], launches: () => ({ tasks: [], unnamed: [{ name: 'last-run-1-999999.log', pid: 999999 }], workflows: new Map() }) });
    await unnamed.cycle(roles);
    assert.deepEqual(unnamed.actions(), []);
    journal(recheck, { workflow: 'hornbook-task', deliveryLaunch: { task: 'P', branch: 'hb/task/P' } });
    const proof = fake({ refining: ['G'], launches: fromJournal });
    await proof.cycle(roles);
    assert.deepEqual(proof.actions(), []);
    assert.ok(proof.lines.some((l) => l.startsWith('no refine place is free in the agent pool (refine 1, held by launching P)')), proof.lines.join('\n'));
  });
  await t.test('with refine uncapped, the three roles together stay within total', async () => {
    const live = [run('run-a', 'task', 'A'), run('run-b', 'task', 'B')];
    const full = fake({ runs: live, refining: ['G'] });
    await full.cycle({ total: 2, roles: { build: 2 } });
    assert.deepEqual(full.actions(), []);
    const room = fake({ runs: live, refining: ['G'] });
    await room.cycle({ total: 3, roles: { build: 2 } });
    assert.deepEqual(room.actions(), ['start hornbook-groom G']);
  });
  removeFolder(project);
});

// A child process double that emits spawn on the next turn.
function child() {
  const c = new EventEmitter();
  c.unref = () => {};
  setImmediate(() => c.emit('spawn'));
  return c;
}

test('the economy options', async () => {
  const refused = (opts, setting, words) => assert.throws(() => economyOptions({ economy: true, ...opts }, setting), (e) => e.exitCode === 2 && words.test(e.message));
  refused({}, undefined, /agentPool/);
  refused({}, { total: 5 }, /agentPool/);
  refused({}, { total: 5, roles: { review: 1 } }, /agentPool/);
  refused({}, { total: 0 }, /agentPool/);
  for (const flag of ['builds', 'grooms', 'total']) refused({ [flag]: '1' }, POOL, new RegExp(`--${flag}`));
  assert.deepEqual(economyOptions({ economy: true, land: true }, { total: 5, roles: { build: 2, 'small-fix': 1, review: 1, refine: 1 } }), POOL);
  assert.equal(economyOptions({ land: true }, POOL), undefined);

  const project = fs.mkdtempSync(path.join(TEST_TMP, 'economy-cli-'));
  const env = { ...process.env };
  delete env.HB_READONLY;
  const cli = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
  const out = spawnSync(process.execPath, [cli, 'pump', '--as', 'x:y', '--economy', '--project', project], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  removeFolder(project);
  assert.equal(out.status, 2, out.stderr);
  assert.match(out.stderr, /--economy needs agentPool in hornbook.json/);

  const argv = [];
  const spawn = (cmd, a) => { argv.push(a); return child(); };
  await reexecPump('/p', { actor: ACTOR, builds: 3, grooms: 2, economy: POOL, cycles: 2, land: true }, spawn);
  await reexecContinuous('/p', { actor: ACTOR, builds: 3, grooms: 2, economy: POOL, land: true }, spawn);
  assert.equal(argv.length, 2);
  for (const a of argv) {
    assert.ok(a.includes('--economy') && a.includes('--land'), a.join(' '));
    assert.ok(!a.includes('--builds') && !a.includes('--grooms'), a.join(' '));
  }
});

test('economy applies only to its own launches and keeps claim and groom markers', () => {
  const env = { PATH: '/bin' };
  assert.deepEqual(pumpStartEnv('hornbook-task', 'r1', env, POOL),
    { PATH: '/bin', HB_PUMP_CLAIM_RECEIPT: 'r1', HB_AGENT_POOL_ECONOMY: '1' });
  assert.deepEqual(pumpStartEnv('hornbook-groom', undefined, env, POOL),
    { PATH: '/bin', HB_PUMP_GROOM: '1', HB_AGENT_POOL_ECONOMY: '1' });
  assert.deepEqual(env, { PATH: '/bin' });
  assert.equal(pumpStartEnv('hornbook-task', undefined, env), undefined);
  assert.deepEqual(pumpStartEnv('hornbook-task', undefined, { ...env, HB_AGENT_POOL_ECONOMY: '1' }), env);
});

const queue = ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6'];
function readyQueue(fixes, prepare, ids = queue) {
  const { project } = setup(ids.length);
  const owner = { as: 'human:robert' };
  task(project, ['set', 'parallel.max', '12'], owner);
  task(project, ['set', 'fastLane', '{"enabled":true}'], owner);
  prepare?.(project);
  for (const id of ids) {
    if (!fixes.includes(id)) makeReady(project, id);
    else {
      task(project, ['fast-lane', id, '--attest', 'observable'], { as: 'claude:coord' });
      task(project, ['ready', id, '--channel', 'approved'], owner);
    }
  }
  return projectIo(project, ACTOR, POOL);
}

for (const fixesFirst of [true, false]) {
  test(`READY passes five ${fixesFirst ? 'occupied fixes' : 'queued builds'} in one proposal`, async (t) => {
    const fixes = fixesFirst ? queue.slice(0, 5) : ['DH-6'];
    const ledger = readyQueue(fixes);
    const ordinary = ledger.propose(5);
    assert.deepEqual(ordinary.ids, queue.slice(0, 5));
    assert.equal(ordinary.free, 12);
    const runs = fixesFirst ? [run('fix', 'task', 'F')] : [];
    for (const full of [true, false]) {
      const requests = [];
      const p = fake({ runs, fastLane: [...fixes, 'F'], dir: full ? pool('build', 'small-fix') : fixesFirst ? pool() : pool('build'),
        more: { propose(n, places) {
          const answer = ledger.propose(n, places);
          requests.push({ n, ids: answer.ids });
          return answer;
        } } });
      await p.cycle();
      t.diagnostic(JSON.stringify({ full, requests, actions: p.actions() }));
      assert.equal(requests.length, 1, p.lines.join('\n'));
      assert.equal(requests[0].n, 5);
      assert.deepEqual(p.actions(), full ? [] : ['claim DH-6', 'start hornbook-task DH-6']);
      if (!full) assert.deepEqual(requests[0].ids, ['DH-6']);
    }
  });
}

test('a waiter arriving during claim leaves the claim for recovery', async () => {
  const claimed = [];
  const p = fake({ ready: ['A'], more: {
    claim(id) { claimed.push(id); return 'receipt'; },
    poolWaiting: () => claimed.length ? ['build'] : [],
  } });
  await p.cycle();
  assert.deepEqual(claimed, ['A']);
  assert.deepEqual(p.actions(), []);
});

test('READY limits selected roles while preserving holds, dependencies, conflicts and quota', async () => {
  const ledger = readyQueue(['DH-1', 'DH-2', 'DH-6'], (project) => {
    refine(project, 'DH-2', 'claude:coord', { path: 'src/dh-3/file' });
    refine(project, 'DH-4', 'claude:coord', { dependencies: '[DH-5]' });
    refine(project, 'DH-5', 'claude:coord', { path: 'src/dh-3/other' });
  });
  task(ledger.project, ['start-hold', 'DH-6', '--reason', 'wait'], { as: 'claude:coord' });
  const p = fake({ fastLane: ['DH-1', 'DH-2', 'DH-6'], more: { propose: ledger.propose } });
  await p.cycle();
  assert.ok(p.lines.some(l => l.includes('DH-6 is READY and held')), p.lines.join('\n'));
  assert.ok(p.lines.some(l => l.includes('DH-4 is READY and waits')), p.lines.join('\n'));
  assert.deepEqual(p.actions(), ['claim DH-5', 'start hornbook-task DH-5', 'claim DH-1', 'start hornbook-task DH-1']);
  const stopped = fake({ more: { propose: ledger.propose, quota: () => ({
    readings: [{ account: 'claude', atLimit: true, remainingPercent: 0, reset: '2026-12-15T00:00:00Z' }],
    workflows: { 'hornbook-task': ['claude'] },
  }) } });
  await stopped.cycle();
  assert.deepEqual(stopped.actions(), []);
  assert.ok(stopped.lines.some(l => l.startsWith('quota: ')));
});

test('a fix outside pump authority leaves the small-fix place for a delegated fix', async () => {
  const fixes = ['DH-1', 'DH-2'];
  const { project } = readyQueue(fixes, undefined, fixes);
  const deputy = 'claude:deputy';
  task(project, ['delegate', 'DH-2', '--role', 'po', '--delegate', deputy, '--channel', 'coordinate this fix'], { as: 'human:robert' });
  const ledger = projectIo(project, deputy, POOL);
  assert.deepEqual(ledger.propose(5).ids, fixes);
  const p = fake({ fastLane: fixes, more: { propose: ledger.propose, rolesBatch: ledger.rolesBatch } });
  await p.cycle(POOL, { actor: deputy });
  assert.ok(p.lines.some(line => line.includes('DH-1 has coordinator claude:coord') && line.includes('leaves its build to them')), p.lines.join('\n'));
  assert.deepEqual(p.actions(), ['claim DH-2', 'start hornbook-task DH-2']);
});
