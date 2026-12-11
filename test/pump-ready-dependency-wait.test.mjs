// The pump's build start names a READY task it leaves unbuilt because of a dependency, once per wait, and asks the
// coordinator to decide when that dependency is held from grooming or paused (DH-1898).
import assert from 'node:assert/strict';
import test from 'node:test';
import { proposalOf, pumpCycle } from '../src/pump.mjs';

const ACTOR = 'claude:coordinator';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const PLAIN = 'DH-50 is READY and waits (dependency DH-49 is REFINING); this pump builds it once each dependency is DONE or overridden with hb task override DH-50 --dependency <dep> --reason <why>';

// One project's facts as plain values; every claim and start is kept in `calls`, every status read in `reads`.
// `waits` and `status` may be swapped between cycles.
function fake({ waits = [{ id: 'DH-50', list: ['dependency DH-49 is REFINING'] }], status = () => ({ stage: 'REFINING', condition: null }) } = {}) {
  const calls = [], lines = [], reads = [];
  let n = 0;
  const p = { calls, lines, reads, waits, status };
  const io = {
    runs: () => [],
    recorded: () => new Map(),
    check: () => assert.fail('nothing ended, so nothing is checked'),
    start(workflow, task) { calls.push(`start ${workflow} ${task}`); return { run: `new-run-${++n}` }; },
    propose: () => ({ ids: ['DH-51'], free: 2, waits: p.waits }),
    claim(id) { calls.push(`claim ${id}`); return 'receipt'; },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [],
    status(id) { reads.push(id); return p.status(id); },
    brief: () => ({ claims: [], decisions: [], next: [], settings: {} }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    max: () => 3,
  };
  const memo = { said: new Set(), tried: new Set() };
  p.cycle = () => pumpCycle({ actor: ACTOR, builds: 2, grooms: 0, io, memo, now: NOW, say: (line) => lines.push(line) });
  return p;
}

const waitLines = (lines) => lines.filter((line) => line.includes('is READY and waits'));

test('a READY task waiting on a dependency is named once with the override command while the next READY task is built', async () => {
  const p = fake();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(waitLines(p.lines), [PLAIN]);
  assert.equal(p.calls.includes('claim DH-50'), false);
  assert.ok(p.calls.includes('claim DH-51'));
  assert.ok(p.calls.includes('start hornbook-task DH-51'));
  // The dependency's status is read once for the wait, not every cycle.
  assert.deepEqual(p.reads, ['DH-49']);
  // A changed list is a new wait and is said once more.
  p.waits = [{ id: 'DH-50', list: ['dependency DH-49 is READY'] }];
  await p.cycle();
  assert.equal(waitLines(p.lines).length, 2);
  assert.equal(waitLines(p.lines)[1], PLAIN.replace('is REFINING', 'is READY'));
});

test('a dependency held from grooming asks the coordinator to decide, once', async () => {
  const p = fake({ status: () => ({ stage: 'REFINING', condition: null, groomHold: { reason: 'until the view tasks land' } }) });
  await p.cycle();
  await p.cycle();
  assert.deepEqual(waitLines(p.lines), [
    'NEEDS COORDINATOR: DH-50 is READY and waits on DH-49, which cannot move: DH-49 is held from grooming (until the view tasks land); decide the order: override the dependency with hb task override DH-50 --dependency DH-49 --reason <why>, or clear the hold or resume DH-49',
  ]);
});

test('a paused dependency asks the coordinator to decide in the paused form', async () => {
  const p = fake({ status: () => ({ stage: 'REFINING', condition: 'PAUSED' }) });
  await p.cycle();
  assert.deepEqual(waitLines(p.lines), [
    'NEEDS COORDINATOR: DH-50 is READY and waits on DH-49, which cannot move: DH-49 is paused; decide the order: override the dependency with hb task override DH-50 --dependency DH-49 --reason <why>, or clear the hold or resume DH-49',
  ]);
});

test('a dependency whose status cannot be read keeps the plain line', async () => {
  const p = fake({ status: () => { throw new Error('no such task'); } });
  await p.cycle();
  assert.deepEqual(waitLines(p.lines), [PLAIN]);
});

test('a mixed list names only the dependency that cannot move', async () => {
  const p = fake({
    waits: [{ id: 'DH-50', list: ['dependency DH-49 is REFINING', 'dependency DH-48 is READY'] }],
    status: (id) => ({ stage: 'REFINING', condition: id === 'DH-49' ? 'PAUSED' : null }),
  });
  await p.cycle();
  const lines = waitLines(p.lines);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^NEEDS COORDINATOR: DH-50 is READY and waits on DH-49, which cannot move: DH-49 is paused;/);
});

test('only the dependency waits of READY tasks are read from the reply of hb task next', () => {
  const reply = {
    tasks: [{ id: 'DH-51' }],
    free: 2,
    skipped: [
      { id: 'DH-50', reason: 'DH-50: dependency DH-49 is REFINING; dependency DH-48 is READY' },
      { id: 'DH-60', reason: 'DH-60 is REFINING, not READY: dependency DH-1 is CLOSED' },
      { id: 'DH-61', reason: 'no free slot' },
      { id: 'DH-62', reason: 'DH-62 paths overlap DH-7, claude:x: src/a.mjs (DH-62) and src/a.mjs (DH-7)' },
    ],
  };
  assert.deepEqual(proposalOf(reply), {
    ids: ['DH-51'], free: 2,
    waits: [{ id: 'DH-50', list: ['dependency DH-49 is REFINING', 'dependency DH-48 is READY'] }],
  });
  assert.deepEqual(proposalOf({ tasks: [{ id: 'DH-51' }], free: 1 }), { ids: ['DH-51'], free: 1, waits: [] });
});
