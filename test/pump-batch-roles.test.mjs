import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const actor = 'claude:coord';
const ids = Array.from({ length: 10 }, (_, i) => `DH-${i + 1}`);

async function cycle(held = [], ready = []) {
  const reads = [], starts = [], lines = [];
  const roles = (id) => ({ coordinator: id === 'DH-2' ? 'claude:other' : actor });
  const io = {
    runs: () => [], recorded: () => new Map(), running: () => [], launches: () => ({}),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    refining: () => ids.map((id) => ({ id, groomHold: held.includes(id) ? { reason: 'waiting' } : null })),
    propose: () => ({ ids: ready, free: 2 }),
    claim: (id) => `receipt-${id}`,
    roles(id) { reads.push([id]); return roles(id); },
    rolesBatch(batch) { reads.push(batch); return batch.map(roles); },
    status: () => ({ stage: 'REFINING' }),
    start(workflow, id) { starts.push([workflow, id]); return { run: `run-${id}` }; },
  };
  await pumpCycle({ actor, builds: ready.length ? 2 : 0, grooms: 3, io, now: 1,
    memo: { said: new Set(), tried: new Set() }, say: (line) => lines.push(line) });
  return { reads, starts, lines };
}

test('one roles read covers ten waiting tasks and the first three eligible grooms start', async () => {
  const { reads, starts, lines } = await cycle();
  assert.deepEqual(starts, ['DH-1', 'DH-3', 'DH-4'].map((id) => ['hornbook-groom', id]));
  assert.ok(lines.some((line) => line.includes('DH-2 has coordinator claude:other')));
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0], ids);
});

test('ten groom holds are named without reading roles', async () => {
  const { reads, starts, lines } = await cycle(ids);
  assert.deepEqual(starts, []);
  for (const id of ids) assert.ok(lines.some((line) => line.includes(`${id} is held from grooming`)));
  assert.equal(reads.length, 0);
});

test('READY and unheld REFINING tasks share a batch', async () => {
  const { reads, starts } = await cycle(['DH-1'], ['DH-11']);
  assert.deepEqual(starts[0], ['hornbook-task', 'DH-11']);
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0].toSorted(), [...ids.slice(1), 'DH-11'].sort());
});
