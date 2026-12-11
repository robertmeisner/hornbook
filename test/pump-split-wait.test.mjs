// DH-1909: a groomed task whose split waits is named to the coordinator once, with the hb task split command; the pump
// never splits it itself and starts nothing for it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const ACTOR = 'claude:coordinator';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const RUN = '75d7c352-5c84-410f-8ee9-a2343a55168e';
const SPLIT = { task: 'DH-1', kind: 'split', run: RUN, count: 2, text: `split into its 2 children with hb task split DH-1 --run ${RUN} --as <coordinator>` };

// One project's facts as plain values: no runs, nothing to build or groom, and a ledger brief holding the split decision.
function fake() {
  const calls = [], lines = [];
  const io = {
    runs: () => [],
    recorded: () => new Map(),
    check: () => assert.fail('nothing ended, so nothing is checked'),
    start(workflow, task) { calls.push(`start ${workflow} ${task}`); return { run: 'new-run' }; },
    propose: () => ({ ids: [], free: 2 }),
    claim(id) { calls.push(`claim ${id}`); return 'receipt'; },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [],
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [SPLIT], next: [], settings: {} }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    max: () => 3,
  };
  const memo = { said: new Set(), tried: new Set() };
  return { calls, lines, cycle: () => pumpCycle({ actor: ACTOR, builds: 2, grooms: 1, io, memo, now: NOW, say: (line) => lines.push(line) }) };
}

test('two cycles name a waiting split once, with its command, and start nothing', async () => {
  const p = fake();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.lines.filter((l) => l.startsWith('NEEDS COORDINATOR')),
    [`NEEDS COORDINATOR: split DH-1 into its 2 children: hb task split DH-1 --run ${RUN} --as <coordinator>`]);
  assert.deepEqual(p.calls, []);
});
