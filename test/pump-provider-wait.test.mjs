// DH-2166: while the active release lacks a registered provider, as every build launch refuses (DH-2156), the pump
// claims no READY task, says once which provider is missing, and claims again once it is registered. Fake reads only;
// no ledger, provider or Archon.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const ACTOR = 'claude:coordinator';
const GAP = 'providers: the Archon home /tmp/a holds no 0.3.0 provider for codex, which this release runs on; register them with: hb tools';
const WAIT = 'NEEDS COORDINATOR: builds wait for provider registration:';

function fake() {
  const calls = [], lines = [], runs = [], ready = ['DH-1'];
  let gap = GAP;
  const io = {
    journal: () => {},
    providers: () => gap,
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(),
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
    refining: () => [],
    status: () => ({ stage: 'READY', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = () => pumpCycle({ actor: ACTOR, builds: 1, grooms: 0, io, memo, now: NOW, say: (line) => lines.push(line) });
  return { calls, lines, cycle, register: () => { gap = null; } };
}

test('claims nothing while a provider is missing, then claims once registered', async () => {
  const p = fake();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.calls, []);
  const waits = p.lines.filter((l) => l.startsWith(WAIT));
  assert.equal(waits.length, 1, p.lines.join('\n'));
  assert.ok(waits[0].includes(GAP), waits[0]);
  p.register();
  await p.cycle();
  assert.deepEqual(p.calls, ['claim DH-1', 'start hornbook-task DH-1']);
});
