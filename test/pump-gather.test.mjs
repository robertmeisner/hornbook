// DH-2970: hb pump --land gathers the tasks that are ready to land while another is about to be. The facts and the lane
// commands are fakes and the time is injected, so only the pump's decision to land or to wait is under test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { pumpCycle } from '../src/pump.mjs';
import { classifyPump, monitorStatus } from '../src/pump-monitor.mjs';
import { observePump } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

process.env.HB_FETCH_WINDOW = '0';

const ACTOR = 'claude:coordinator';
const NOW = Date.parse('2026-12-01T12:00:00Z');
const MINUTE = 60000;
const at = (minutes) => new Date(NOW + minutes * MINUTE).toISOString();

const row = (id, over = {}) => ({ id, stage: 'VERIFY', condition: null, priority: 'medium', dependencies: [], children: [], stageSince: at(-5), ...over });
const run = (task, step, over = {}) => ({ id: `run-${task}`, workflow: 'hornbook-task', task, subject: null, status: 'running', stale: false, live: true, step, started: NOW - 3600000, ended: 0, ...over });
// A landing whose own check ran `check` minutes, or one that reused a build's checks and so measured none.
const landed = (id, closed, check) => ({ id, steps: [{ task: `${id}-task` }], landedSteps: 1, outcome: 'landed', closed: at(closed),
  result: { records: [], timing: check ? { runningAt: at(closed - check - 1), finishedAt: at(closed - 1) } : null } });
// The newest landing measured nothing, so the 20 minutes of the one before it are the limit.
const LANDINGS = [landed('lane-old', -90, 20), landed('lane-new', -30, null)];

function board({ ready = [row('DH-1'), row('DH-2', { stageSince: at(-2) })], runs = [run('DH-3', 'review-r1')], open = [row('DH-3', { stage: 'REVIEW' })], landings = LANDINGS, roles = {} } = {}) {
  const b = { ready, runs, open, landings, lines: [], preps: [], waits: [] };
  let current = null;
  b.io = {
    max: () => 1,
    runs: () => b.runs,
    recorded: () => new Map(),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    refining: () => [],
    propose: () => ({ ids: [], free: 0 }),
    launches: () => ({ tasks: [], unnamed: [] }),
    claim() { throw new Error('nothing is claimed here'); },
    start() { throw new Error('nothing starts here'); },
    holds: () => [],
    roles: (id) => ({ coordinator: ACTOR, po: ACTOR, version: 'a'.repeat(64), material: 0, ...roles[id] }),
    status: (id) => ({ stage: 'VERIFY', condition: null, reviewedHead: `${id}-head`, gates: [], open: { task: [], code: [], owed: [] }, fastLane: null }),
    verifying: () => b.ready,
    landingTasks: () => ({ verifying: b.ready, unfinished: [...b.ready, ...b.open] }),
    landings: () => b.landings,
    gathering: (wait) => b.waits.push(wait),
    lane(sub, tasks) {
      if (sub === 'status') return { lane: null, steps: [] };
      if (sub === 'prep') { b.preps.push(tasks); current = tasks; return { ok: true, steps: tasks.map((task) => ({ task, reviewedHead: `${task}-head` })) }; }
      if (sub === 'check') return { ok: true, lines: [] };
      if (sub === 'land') return { ok: true, tasks: current, integration: 'main', integrated: 'f'.repeat(40), lines: [] };
      throw new Error(`unexpected lane command ${sub}`);
    },
  };
  b.pump = () => {
    const memo = { said: new Set(), tried: new Set() };
    return async (minutes = 0, over = {}) => {
      const result = await pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, land: true, io: b.io, memo, now: NOW + minutes * MINUTE, say: (l) => b.lines.push(l), ...over });
      await result.landing;
      return b.preps.length;
    };
  };
  b.waitLines = () => b.lines.filter((l) => /landing waits/.test(l));
  return b;
}

test('two ready tasks wait for one in review as long as the last measured check took, then land; the log says it once', async () => {
  const b = board();
  const cycle = b.pump();
  // The first of the two was approved at -5, after the last landing at -30, and the last measured check took 20 minutes.
  for (const minutes of [0, 7, 14]) assert.equal(await cycle(minutes), 0, `minute ${minutes}`);
  assert.equal(b.waitLines().length, 1, b.lines.join('\n'));
  assert.match(b.waitLines()[0], /landing waits until 2026-12-01 12:15 UTC for DH-3: DH-1 DH-2 are ready/);
  assert.deepEqual(b.waits.at(-1), { tasks: ['DH-1', 'DH-2'], for: ['DH-3'], since: at(-5), until: at(15) });
  assert.equal(await cycle(15), 1);
  assert.deepEqual(b.preps, [['DH-1', 'DH-2']]);
  assert.equal(b.waits.at(-1), null);
});

test('a pump started again goes on with the same wait, and a landing that ended later than the approval begins it', async () => {
  const b = board();
  await b.pump()(0);
  assert.equal(await b.pump()(10), 0);
  assert.equal(b.waits.at(-1).until, at(15));
  // An interrupted check and a dropped lane without one measured nothing and end no landing.
  b.landings = [...LANDINGS, landed('lane-late', -1, null), { id: 'lane-cut', steps: [], outcome: 'dropped', closed: at(5), checking: { timing: { runningAt: at(1) } }, result: null }];
  assert.equal(await b.pump()(18), 0);
  assert.equal(b.waits.at(-1).until, at(19));
  assert.equal(await b.pump()(19), 1);
});

test('hb brief names the wait and its end in its pump line, from the status file of the pump', async () => {
  const dir = path.join(TEST_TMP, 'gather-status');
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  const { project } = fixtures.tasks(1);
  const b = board();
  let line;
  await observePump(dir, ACTOR, {
    io: b.io, builds: 0, grooms: 0, land: true, cycles: 2, env: {}, now: () => NOW, say: (l) => b.lines.push(l),
    drift: () => ({ release: 'hornbook-0.0.1', fingerprint: 'x' }), lock: async () => async () => {},
    sleep: async () => {
      const status = JSON.parse(fs.readFileSync(path.join(dir, '.hornbook/monitor/pump-status.json'), 'utf8'));
      const monitor = await monitorStatus(dir, { now: Date.parse(status.phaseAt), limits: { checkSeconds: 60 },
        io: { readStatus: () => status, probe: async () => ({ pid: status.pid }), readInFlight: () => ({ runs: [{ id: 'r1', state: 'running' }], unavailable: {} }) } });
      const now = at(0);
      line = briefText(brief(project, { fetch: false, now, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, monitor }), now).split('\n').find((l) => l.startsWith('pump:'));
    },
  });
  assert.match(line, /landing waits until 2026-12-01 12:15 UTC for DH-3: DH-1 DH-2 are ready/);
  // The last cycle landed them, so the file holds no wait any more.
  assert.equal(b.preps.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.hornbook/monitor/pump-status.json'), 'utf8')).landingWait ?? null, null);
});

test('a full batch, a task another open task needs, nothing close, no measured check and the last cycle land at once', async () => {
  const needs = (over) => [row('DH-3', { stage: 'REVIEW' }), row('DH-9', { stage: 'READY', dependencies: ['DH-2'], ...over })];
  const cases = {
    'full batch': [{}, { lane: 2 }],
    'needed by an open task': [{ open: needs() }],
    'needed by a task that is ready to land itself': [{ ready: [row('DH-1'), row('DH-2', { dependencies: ['DH-1'] })] }],
    'nothing close': [{ runs: [], open: [] }],
    'no measured check': [{ landings: [landed('lane-new', -30, null)] }],
    'no landing yet': [{ landings: [] }],
    'last cycle': [{}, { last: true }],
  };
  for (const [name, [facts, options]] of Object.entries(cases)) assert.equal(await board(facts).pump()(0, options), 1, name);
});

test('a ready task of high priority that nothing depends on waits like any other', async () => {
  const b = board({ ready: [row('DH-1', { priority: 'high' }), row('DH-2')], open: [row('DH-3', { stage: 'REVIEW' }), row('DH-9', { stage: 'READY', dependencies: ['DH-3'] })] });
  assert.equal(await b.pump()(0), 0);
});

test('only a build past its implementation or a code recheck, of a task this pump may land, is close', async () => {
  const recheck = (subject) => run('DH-3', 'review', { workflow: 'hornbook-recheck', subject });
  const waits = {
    'the checks of a build': run('DH-3', 'verify'), 'its later review round': run('DH-3', 'review-r2'), 'a code recheck': recheck('code'),
  };
  const lands = {
    'an implementing build': run('DH-3', 'implement'), 'a continued one': run('DH-3', 'implement-continue-r2'), 'a fix': run('DH-3', 'fix-r1'), 'an unknown step': run('DH-3', null),
    'a recheck of the task text': recheck('task'), 'a groom': run('DH-3', 'grill', { workflow: 'hornbook-groom' }), 'an ended build': run('DH-3', 'review-r1', { status: 'completed', live: false }), 'a stale one': run('DH-3', 'review-r1', { stale: true, live: false }),
  };
  for (const [name, r] of Object.entries(waits)) assert.equal(await board({ runs: [r] }).pump()(0), 0, name);
  for (const [name, r] of Object.entries(lands)) assert.equal(await board({ runs: [r] }).pump()(0), 1, name);
  assert.equal(await board({ roles: { 'DH-3': { coordinator: 'claude:other', po: 'human:other' } } }).pump()(0), 1, 'a task of another coordinator');
  assert.equal(await board({ open: [row('DH-3', { stage: 'REVIEW', condition: 'PAUSED' })] }).pump()(0), 1, 'a paused task');
});

test('a pump that waits for a yes with no run in flight is working, not idle', () => {
  const status = { schema: 1, pid: 7, phase: 'resting', lastCycleAt: at(0), landingWait: { tasks: ['DH-1'], for: ['DH-2'], since: at(0), until: at(15) } };
  const state = (s) => classifyPump(s, { pid: 7 }, { runs: [] }, {}, NOW + MINUTE).state;
  assert.equal(state(status), 'working');
  assert.equal(state({ ...status, landingWait: null }), 'idle');
});
