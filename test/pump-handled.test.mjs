// DH-1920: a request the pump read from the ledger's brief and named to the coordinator is said handled once, when the
// brief no longer lists it, and a request that comes back is named again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const ACTOR = 'claude:coordinator';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const ACCEPT = { task: 'DH-1', kind: 'acceptance', text: 'hb task accept DH-1 --as <owner>' };
const APPROVE = { task: 'DH-1', kind: 'po-approval', text: 'approve READY' };
const VERIFY = { id: 'DH-1', stage: 'VERIFY', action: 'integrate: hb task integrate DH-1 --as <coordinator>' };

// One project's facts as plain values: no runs, nothing to build or groom, and a ledger brief that each cycle takes from
// the given list, so the brief changes between cycles.
function fake(briefs) {
  const lines = [];
  const io = {
    runs: () => [],
    recorded: () => new Map(),
    check: () => assert.fail('nothing ended, so nothing is checked'),
    start: () => assert.fail('nothing is started'),
    propose: () => ({ ids: [], free: 2 }),
    claim: () => assert.fail('nothing is claimed'),
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [],
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], settings: {}, decisions: [], next: [], ...briefs.shift() }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    max: () => 3,
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: ACTOR, builds: 2, grooms: 1, io, memo, now: NOW, say: (line) => lines.push(line) });
  return { run: async () => { while (briefs.length) await cycle(); return lines.filter((l) => /^(NEEDS COORDINATOR|HANDLED):| waits until /.test(l)); } };
}

test('an acceptance the brief drops is said handled once', async () => {
  const lines = await fake([{ decisions: [ACCEPT] }, {}, {}]).run();
  assert.deepEqual(lines, [`NEEDS COORDINATOR: DH-1 waits for acceptance: ${ACCEPT.text}`, 'HANDLED: DH-1 no longer waits for acceptance']);
});

test('a READY approval the brief drops is said handled once', async () => {
  const lines = await fake([{ decisions: [APPROVE] }, {}, {}]).run();
  assert.equal(lines.filter((l) => l.startsWith('NEEDS COORDINATOR: approve READY for DH-1')).length, 1);
  assert.deepEqual(lines.filter((l) => l.startsWith('HANDLED:')), ['HANDLED: DH-1 no longer waits for READY approval']);
});

test('a next-list step the brief drops is said handled once', async () => {
  const lines = await fake([{ next: [VERIFY] }, {}, {}]).run();
  assert.deepEqual(lines, [`NEEDS COORDINATOR: DH-1 is VERIFY: ${VERIFY.action}`, 'HANDLED: DH-1 no longer waits for the coordinator at VERIFY']);
});

test('a request the brief still lists is not said handled', async () => {
  const lines = await fake([{ decisions: [ACCEPT] }, { decisions: [ACCEPT] }, { decisions: [ACCEPT] }]).run();
  assert.deepEqual(lines, [`NEEDS COORDINATOR: DH-1 waits for acceptance: ${ACCEPT.text}`]);
});

test('a request that comes back is printed again', async () => {
  const lines = await fake([{ decisions: [ACCEPT] }, {}, { decisions: [ACCEPT] }]).run();
  const asked = `NEEDS COORDINATOR: DH-1 waits for acceptance: ${ACCEPT.text}`;
  assert.deepEqual(lines, [asked, 'HANDLED: DH-1 no longer waits for acceptance', asked]);
});

// DH-2359: an acceptance the brief holds back for a timed after-landing check is said as that wait, once, not as handled.
test('an acceptance that now waits for its after-landing check is said as a wait', async () => {
  const until = '2026-12-18T12:00:00.000Z';
  const waiting = [{ task: 'DH-1', line: '#5', period: 'seven days', until }];
  const lines = await fake([{ decisions: [ACCEPT] }, { waiting }, { waiting }]).run();
  assert.deepEqual(lines, [`NEEDS COORDINATOR: DH-1 waits for acceptance: ${ACCEPT.text}`, `DH-1 waits until ${until} for its after-landing check`]);
});
