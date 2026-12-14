// DH-2166, DH-2172: while the active release lacks a registered provider, as every launch refuses (DH-2156), the pump
// claims no READY task and starts no run of any workflow, says once which provider is missing, and claims and starts
// again once it is registered. Fake reads only; no ledger, provider or Archon.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const ACTOR = 'claude:coordinator';
const GAP = 'providers: the Archon home /tmp/a holds no 0.3.0 provider for codex, which this release runs on; register them with: hb tools';
const WAIT = 'NEEDS COORDINATOR: launches wait for provider registration:';

function fake({ ready = ['DH-1'], refining = [], runs = [], recorded = new Map() } = {}) {
  const calls = [], lines = [];
  let gap = GAP;
  const io = {
    journal: () => {},
    providers: () => gap,
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => recorded,
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      const id = `run-${runs.length + 1}`;
      runs.push({ id, workflow, task, status: 'running', stale: false, live: true, started: NOW, ended: NOW });
      return { run: id };
    },
    propose: (count) => ({ ids: ready.slice(0, count), free: count }),
    claim(id) { calls.push(`claim ${id}`); ready.splice(ready.indexOf(id), 1); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => refining.map((id) => ({ id, condition: null })),
    status: (id) => ({ stage: refining.includes(id) ? 'REFINING' : 'READY', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = (builds = 1, grooms = 0) => pumpCycle({ actor: ACTOR, builds, grooms, io, memo, now: NOW, say: (line) => lines.push(line) });
  return { calls, lines, cycle, register: () => { gap = null; } };
}

const waitsIn = (lines) => {
  assert.ok(!lines.some((l) => l.includes('grooms go on')), lines.join('\n'));
  return lines.filter((l) => l.startsWith(WAIT));
};

test('claims nothing while a provider is missing, then claims once registered', async () => {
  const p = fake();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.calls, []);
  const waits = waitsIn(p.lines);
  assert.equal(waits.length, 1, p.lines.join('\n'));
  assert.ok(waits[0].includes(GAP), waits[0]);
  assert.ok(waits[0].endsWith('this pump claims and starts no new run until the providers are registered'), waits[0]);
  p.register();
  await p.cycle();
  assert.deepEqual(p.calls, ['claim DH-1', 'start hornbook-task DH-1']);
});

test('starts no groom or adjudication while a provider is missing, then grooms once registered', async () => {
  // DH-5 is due for its groom; DH-6's groom passed and is due for its adjudication.
  const groom = { id: 'groom-6', workflow: 'hornbook-groom', task: 'DH-6', status: 'completed', stale: false, live: false, started: NOW - 2000, ended: NOW - 1000 };
  const p = fake({ ready: [], refining: ['DH-5', 'DH-6'], runs: [groom], recorded: new Map([['groom-6', 'passed']]) });
  await p.cycle(0, 1);
  await p.cycle(0, 1);
  assert.deepEqual(p.calls, []);
  assert.equal(waitsIn(p.lines).length, 1, p.lines.join('\n'));
  p.register();
  await p.cycle(0, 1);
  assert.ok(p.calls.includes('start hornbook-groom DH-5'), p.calls.join('\n'));
});
