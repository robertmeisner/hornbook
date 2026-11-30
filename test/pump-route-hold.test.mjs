// The pump's provider-route holds: one line per held route per cycle, no run that would use a held route, and the other
// routes going on as before.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const ACTOR = 'claude:coordinator';
const NOW = Date.parse('2026-11-29T12:00:00Z');
const ROUTE = 'claude/claude-sonnet-5-5';
const HOLD = { route: ROUTE, credits: false, until: '2026-12-01T00:00:00.000Z', error: 'provider usage limit' };

// The facts and actions of one project, as plain values; every action taken is kept in `calls`. `holds` is optional, as
// the real hook is: without it the pump behaves as it did before route holds.
function fake({ holds } = {}) {
  const calls = [], lines = [], held = [];
  let n = 0;
  const io = {
    runs: () => [],
    recorded: () => new Map(),
    check: () => assert.fail('nothing ended, so nothing is checked'),
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      return { run: `new-run-${++n}` };
    },
    propose: (ask) => ({ ids: ['DH-1', 'DH-2'].slice(0, ask), free: 2 }),
    claim(id) { calls.push(`claim ${id}`); return 'receipt'; },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [{ id: 'DH-GROOM', condition: null }],
    status: () => ({ stage: 'REFINING', condition: null, gates: [] }),
    brief: () => ({ claims: [], decisions: [], next: [], settings: {} }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    max: () => 3,
    ...(holds && { holds(workflow) { held.push(workflow); return holds(workflow); } }),
  };
  const cycle = (memo = { said: new Set(), tried: new Set() }) => pumpCycle({
    actor: ACTOR, builds: 2, grooms: 2, io, memo, now: NOW, say: (line) => lines.push(line),
  });
  return { calls, lines, held, cycle };
}

test('a held build route prints one line, claims and starts no build, and a groom on a free route still starts', async () => {
  const p = fake({ holds: (workflow) => (workflow === 'hornbook-task' ? [HOLD] : []) });
  const places = await p.cycle();
  assert.deepEqual(places, { builds: 0, grooms: 1 });
  const holdLines = p.lines.filter((line) => line.startsWith('holding '));
  assert.equal(holdLines.length, 1);
  assert.match(holdLines[0], new RegExp(ROUTE.replace('/', '\\/')));
  assert.match(holdLines[0], /2026-12-01T00:00:00\.000Z/);
  assert.equal(p.calls.some((call) => call.startsWith('claim')), false);
  assert.equal(p.calls.some((call) => call.startsWith('start hornbook-task')), false);
  assert.deepEqual(p.calls.filter((call) => call.startsWith('start ')), ['start hornbook-groom DH-GROOM']);
  // The holds are read once per workflow per cycle, and one route is said once.
  assert.equal(p.held.filter((w) => w === 'hornbook-task').length, 1);
  assert.equal(p.held.filter((w) => w === 'hornbook-groom').length, 1);
  // A second cycle says the hold once again, never twice for one route.
  p.lines.length = 0;
  await p.cycle();
  assert.equal(p.lines.filter((line) => line.startsWith('holding ')).length, 1);
});

test('without the holds hook the pump starts the READY builds as before', async () => {
  const p = fake();
  const places = await p.cycle();
  assert.deepEqual(places, { builds: 2, grooms: 1 });
  assert.deepEqual(p.calls.filter((call) => call.startsWith('start ')), [
    'start hornbook-task DH-1', 'start hornbook-task DH-2', 'start hornbook-groom DH-GROOM',
  ]);
});

test('a held groom route starts no groom while a build on a free route still starts', async () => {
  const p = fake({ holds: (workflow) => (workflow === 'hornbook-groom' ? [HOLD] : []) });
  const places = await p.cycle();
  assert.deepEqual(places, { builds: 2, grooms: 0 });
  assert.equal(p.calls.some((call) => call.startsWith('start hornbook-groom')), false);
  assert.equal(p.lines.filter((line) => line.startsWith('holding ')).length, 1);
});
