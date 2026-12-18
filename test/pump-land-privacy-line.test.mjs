// DH-2388: hb pump --land says the landing's privacy check line right after its landed line, so the detached pump's
// log keeps it. The facts and the lane commands are fakes, so only what the pump says is under test.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const PO = 'claude:po';
const PASS = 'privacy check: 3 commit(s) and 5 changed file(s) checked; no unlisted address or private material';

// One task at VERIFY whose lane preps, checks and lands; the land answers with the privacy check's pass line.
function io() {
  let lane = null;
  return {
    runs: () => [],
    recorded: () => new Map(),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    refining: () => [],
    propose: () => ({ ids: [], free: 0 }),
    launches: () => ({ tasks: [], unnamed: [] }),
    claim() { throw new Error('nothing is claimed here'); },
    start() { throw new Error('nothing starts here'); },
    roles: () => ({ coordinator: PO, po: PO, version: 'a'.repeat(64), material: 0 }),
    status: () => ({ stage: 'VERIFY', condition: null, reviewedHead: 'DH-1-head', gates: [], open: { task: [], code: [], owed: [] }, fastLane: null }),
    splitDrafts: () => null,
    ready() { throw new Error('nothing is made READY here'); },
    verifying: () => [{ id: 'DH-1', condition: null }],
    lane(sub, tasks = []) {
      if (sub === 'status') return { lane: lane?.id ?? null, steps: lane?.steps ?? [] };
      if (sub === 'prep') { lane = { id: 'lane-1', steps: tasks.map((task) => ({ task, reviewedHead: `${task}-head` })) }; return { ok: true, steps: lane.steps, missing: [], lines: [] }; }
      if (sub === 'check') return { ok: true, lines: [] };
      if (sub === 'land') { lane = null; return { ok: true, tasks: ['DH-1'], integration: 'main', integrated: 'f'.repeat(40), lines: ['pushed fffffffffff to main', PASS, 'landed DH-1 at f on main'] }; }
      throw new Error(`unknown lane command ${sub}`);
    },
  };
}

test('the pump says the landing\'s privacy check line right after its landed line', async () => {
  const lines = [];
  const result = await pumpCycle({ actor: PO, builds: 0, grooms: 0, land: true, io: io(), memo: { said: new Set(), tried: new Set() }, now: Date.parse('2026-12-01T12:00:00Z'), say: (l) => lines.push(l) });
  await result.landing;
  const at = lines.findIndex((l) => l.startsWith('landed DH-1 on main'));
  assert.ok(at >= 0, lines.join('\n'));
  assert.equal(lines[at + 1], PASS, lines.join('\n'));
  assert.equal(lines.filter((l) => l.startsWith('privacy check')).length, 1, lines.join('\n'));
});
