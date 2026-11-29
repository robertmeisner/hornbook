// DH-1179: hb pump pacing by each subscription account's remaining quota, and the readings it records each cycle.
// The runs, ledger and quota are fakes, so no provider, Archon or backlog is started.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-11-28T12:00:00Z');
const FUTURE = new Date(NOW + 24 * 60 * 60 * 1000).toISOString();
const PAST = new Date(NOW - 1000).toISOString();
const ACTOR = 'claude:coordinator';

const row = (fields = {}) => ({ account: 'claude', usedPercent: 95, remainingPercent: 5, window: 'seven_day', reset: FUTURE, observedAt: '2026-11-28T09:00:00.000Z', ...fields });
const run = (id, workflow, task, status = 'running') => ({
  id, workflow, task, status, stale: false, live: status === 'running', started: NOW - 60000, ended: NOW - 60000,
});

// The facts and actions of one cycle, as plain values; a start adds a live run as the real pump sees it.
function fake({ runs = [], recorded = {}, refining = [], brief = {}, ready = [], free, roles = {}, quota = null } = {}) {
  const calls = [], lines = [], saved = [];
  let n = 0;
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(Object.entries(recorded)),
    check: () => ({ verdict: 'passed' }),
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      const id = `new-run-${++n}`;
      runs.push(run(id, workflow, task));
      return { run: id };
    },
    propose: (count) => ({ ids: ready.slice(0, Math.min(count, free ?? count)), free: free ?? count }),
    claim(id) {
      calls.push(`claim ${id}`);
      ready.splice(ready.indexOf(id), 1);
    },
    refresh: () => ({ outcome: 'no-op' }),
    roles: (id) => roles[id] ?? { coordinator: ACTOR, po: 'human:po' },
    refining: () => refining.map((t) => (typeof t === 'string' ? { id: t, condition: null } : t)),
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [], ...brief }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    quota: () => quota,
    saveQuota: (rows) => saved.push(rows),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = (builds, grooms) => pumpCycle({ actor: ACTOR, builds, grooms, io, memo, now: NOW, say: (line) => lines.push(line) });
  return { io, calls, lines, saved, cycle, setQuota: (value) => { quota = value; } };
}

const quotaLines = (p) => p.lines.filter((l) => l.startsWith('quota: '));

test('a 95% account starts no build or groom of a workflow that uses it, and its line is printed once across cycles', async () => {
  const p = fake({
    ready: ['DH-1'], refining: ['DH-5'],
    quota: { readings: [row({ usedPercent: 95, remainingPercent: 5 })], workflows: { 'hornbook-task': ['claude'], 'hornbook-groom': ['claude'] } },
  });
  await p.cycle(3, 2);
  await p.cycle(3, 2);
  assert.deepEqual(p.calls, []);
  assert.equal(quotaLines(p).length, 1, p.lines.join('\n'));
  assert.match(quotaLines(p)[0], /claude 95% used/);
  assert.ok(quotaLines(p)[0].includes(FUTURE));
  assert.match(quotaLines(p)[0], /starts no new run/);
});

test('a Claude account at its limit is a stop, its only stop path without a percent', async () => {
  const p = fake({
    ready: ['DH-1'], refining: ['DH-5'], free: 3,
    quota: { readings: [row({ atLimit: true, usedPercent: null, remainingPercent: 0 })], workflows: { 'hornbook-task': ['claude'], 'hornbook-groom': ['claude'] } },
  });
  await p.cycle(3, 2);
  assert.deepEqual(p.calls, []);
  assert.match(quotaLines(p)[0], /claude at limit/);
  assert.match(quotaLines(p)[0], /starts no new run/);
});

test('an 85% account starts at most one live build and one live groom, and its line is printed once', async () => {
  const p = fake({
    ready: ['DH-1', 'DH-2'], refining: ['DH-5', 'DH-6'], free: 3,
    quota: { readings: [row({ usedPercent: 85, remainingPercent: 15 })], workflows: { 'hornbook-task': ['claude'], 'hornbook-groom': ['claude'] } },
  });
  await p.cycle(3, 2);
  await p.cycle(3, 2);
  assert.deepEqual(p.calls, ['claim DH-1', 'start hornbook-task DH-1', 'start hornbook-groom DH-5']);
  assert.equal(quotaLines(p).length, 1, p.lines.join('\n'));
  assert.match(quotaLines(p)[0], /claude 85% used/);
  assert.match(quotaLines(p)[0], /at most one new run/);
});

test('after the reset time passes the pump starts normally', async () => {
  const p = fake({
    ready: ['DH-1', 'DH-2'], refining: ['DH-5'], free: 3,
    quota: { readings: [row({ usedPercent: 99, remainingPercent: 1, reset: PAST })], workflows: { 'hornbook-task': ['claude'], 'hornbook-groom': ['claude'] } },
  });
  await p.cycle(3, 2);
  assert.equal(p.calls.filter((c) => c.startsWith('start hornbook-task')).length, 2);
  assert.equal(p.calls.filter((c) => c.startsWith('start hornbook-groom')).length, 1);
  assert.deepEqual(quotaLines(p), []);
});

test('a limited account holds back only the workflows whose own steps use it', async () => {
  const p = fake({
    ready: ['DH-1'], refining: ['DH-5'], free: 3,
    quota: { readings: [row({ usedPercent: 99, remainingPercent: 1 })], workflows: { 'hornbook-task': ['codex'], 'hornbook-groom': ['claude'] } },
  });
  await p.cycle(3, 2);
  assert.deepEqual(p.calls, ['claim DH-1', 'start hornbook-task DH-1']);
});

test('a build blocked by its own account does not hold back a groom whose account is fine', async () => {
  const p = fake({
    ready: ['DH-1'], refining: ['DH-5'], free: 2,
    quota: { readings: [row({ account: 'codex', usedPercent: 99, remainingPercent: 1 })], workflows: { 'hornbook-task': ['codex'], 'hornbook-groom': ['claude'] } },
  });
  await p.cycle(2, 2);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-5']);
});

test('each cycle records the readings it used, even when it starts nothing', async () => {
  const readings = [row({ usedPercent: 99, remainingPercent: 1 })];
  const p = fake({
    ready: ['DH-1'], quota: { readings, workflows: { 'hornbook-task': ['claude'] } },
  });
  await p.cycle(3, 0);
  await p.cycle(3, 0);
  assert.deepEqual(p.saved, [readings, readings]);
});
