// DH-2382: a paused run of a task puts off every new start of that task, so the pump starts no groom of a REFINING task
// with a paused run of its own in Archon's list and says once which run to cancel; a paused run of another task holds
// no groom back. Fake reads for the pump, as test/pump-groom-late-check.test.mjs builds them; no Archon or network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-18T09:00:00Z');
const ACTOR = 'claude:coordinator';

function fake(pausedTask, { retired = false } = {}) {
  const calls = [], lines = [];
  const runs = [{ id: 'run-paused-1', workflow: 'hornbook-task', task: pausedTask, status: 'paused', stale: false, live: false, started: NOW - 3600000, ended: null }];
  const io = {
    journal: () => {},
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(retired ? [['run-paused-1', 'retired']] : []),
    start(workflow, id) {
      calls.push(`start ${workflow} ${id}`);
      runs.push({ id: `run-${calls.length}`, workflow, task: id, status: 'running', stale: false, live: true, started: NOW, ended: NOW });
      return { run: `run-${calls.length}` };
    },
    propose: (count) => ({ ids: [], free: count }),
    claim() { throw new Error('nothing to claim'); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [{ id: 'DH-1', condition: null }],
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = () => pumpCycle({ actor: ACTOR, builds: 0, grooms: 1, io, memo, now: NOW, say: (line) => lines.push(line) });
  return { calls, lines, cycle };
}

test('a REFINING task with a paused run of its own gets no groom start and one line naming the cancel', async () => {
  const p = fake('DH-1');
  for (let i = 0; i < 2; i++) await p.cycle();
  assert.deepEqual(p.calls.filter((c) => c.endsWith(' DH-1')), []);
  const cancel = p.lines.filter((l) => l.includes('hb run --cancel run-paused-1'));
  assert.equal(cancel.length, 1, p.lines.join('\n'));
  assert.match(cancel[0], /^NEEDS COORDINATOR: .*run-paused-1.*DH-1.*hb run --cancel run-paused-1 --as claude:coordinator/);
});

test('a paused run of another task holds no groom back', async () => {
  const p = fake('DH-2');
  await p.cycle();
  assert.deepEqual(p.calls, ['start hornbook-groom DH-1']);
  assert.ok(!p.lines.some((l) => l.includes('hb run --cancel')), p.lines.join('\n'));
});

test('a paused run hb retired holds no groom back', async () => {
  const p = fake('DH-1', { retired: true });
  await p.cycle();
  assert.deepEqual(p.calls, ['start hornbook-groom DH-1']);
});
