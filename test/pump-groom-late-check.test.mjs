// DH-2241: a groom the pump starts checks the task again when it is launched, and starts nothing when the task no
// longer waits for a groom (approved READY, paused, held from grooming, or a fast-lane task missing only PO approval).
// A groom started by hand is not checked by that rule. Fixture ledgers for the launch, fake reads for the pump; no
// Archon, provider or network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { preflightRun } from '../src/run-preflight.mjs';
import * as pump from '../src/pump.mjs';
import { fixtures, task } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
const MARK = { HB_PUMP_GROOM: '1' };
const groom = (p, env) => preflightRun(p.project, 'hornbook-groom', '', { task: 'DH-1', actor: COORD, env });
const LAUNCH = /^DH-1\nRun input: /;

test('a pump-started groom of a task approved READY meanwhile starts nothing', () => {
  const pumped = groom(fixtures.ready(), MARK);
  assert.equal(pumped.message, undefined, 'no launch message');
  assert.equal(pumped.noWork?.status, 'no-work');
  assert.match(pumped.noWork.message, /^DH-1 no longer waits for a groom: it is READY; nothing launched$/);
});

test('a groom of the same READY task started by hand launches as it does today', () => {
  assert.match(groom(fixtures.ready(), {}).message, LAUNCH);
});

test('a pump-started groom of a REFINING task with no condition, hold or fast lane launches', () => {
  assert.match(groom(fixtures.tasks(1), MARK).message, LAUNCH);
});

test('a pump-started groom of a paused task starts nothing', () => {
  const p = fixtures.tasks(1);
  task(p.project, ['pause', 'DH-1', '--reason', 'hold'], { as: COORD });
  assert.match(groom(p, MARK).noWork?.message ?? '', /^DH-1 no longer waits for a groom: it is REFINING and PAUSED; nothing launched$/);
});

test('a pump-started groom of a task held from grooming starts nothing', () => {
  const p = fixtures.tasks(1);
  task(p.project, ['groom-hold', 'DH-1', '--reason', 'waits for the diary project'], { as: COORD });
  assert.match(groom(p, MARK).noWork?.message ?? '', /^DH-1 no longer waits for a groom: it is held from grooming \(waits for the diary project\); nothing launched$/);
});

test('a pump-started groom of a fast-lane task waiting only for PO approval starts nothing', () => {
  const p = fixtures.tasks(1);
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(p.project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: COORD });
  assert.match(groom(p, MARK).noWork?.message ?? '', /^DH-1 no longer waits for a groom: it is in the fast lane and waits only for its PO's approval; nothing launched$/);
});

const NOW = Date.parse('2026-12-16T09:00:00Z');
const ACTOR = 'claude:coordinator';

// The pump's fake reads, as test/pump-journal-wait.test.mjs builds them; each groom start takes the next answer.
function fake(answers) {
  const calls = [], lines = [], runs = [];
  const io = {
    journal: () => {},
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(),
    start(workflow, id) {
      calls.push(`start ${workflow} ${id}`);
      const answer = answers.shift();
      if (answer.run) runs.push({ id: answer.run, workflow, task: id, status: 'running', stale: false, live: true, started: NOW, ended: NOW });
      return answer;
    },
    propose: (count) => ({ ids: [], free: count }),
    claim() { throw new Error('nothing to claim'); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [{ id: 'DH-50', condition: null }],
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = () => pumpCycle({ actor: ACTOR, builds: 0, grooms: 1, io, memo, now: NOW, say: (line) => lines.push(line) });
  return { calls, lines, cycle };
}
const { pumpCycle } = pump;

test('the pump reports a groom launch that found no work as one plain line and tries the task afresh in a later cycle', async () => {
  const noWork = 'DH-50 no longer waits for a groom: it is READY; nothing launched';
  const p = fake([{ noWork }, { noWork }, { run: 'run-1' }]);
  for (let i = 0; i < 3; i++) await p.cycle();
  assert.deepEqual(p.calls, ['start hornbook-groom DH-50', 'start hornbook-groom DH-50', 'start hornbook-groom DH-50']);
  assert.deepEqual(p.lines.filter((l) => l.includes(noWork)), [`the groom of DH-50 started nothing: ${noWork}`]);
  assert.deepEqual(p.lines.filter((l) => l.includes('NEEDS COORDINATOR')), []);
  assert.ok(p.lines.includes('groom of DH-50 started: run run-1'), p.lines.join('\n'));
});

test('the pump marks its grooms and not its builds', () => {
  const env = { PATH: '/bin' };
  assert.equal(typeof pump.pumpStartEnv, 'function', 'pumpStartEnv is exported');
  assert.deepEqual(pump.pumpStartEnv('hornbook-groom', undefined, env), { PATH: '/bin', HB_PUMP_GROOM: '1' });
  assert.deepEqual(pump.pumpStartEnv('hornbook-task', 'r1', env), { PATH: '/bin', HB_PUMP_CLAIM_RECEIPT: 'r1' });
  assert.equal(pump.pumpStartEnv('hornbook-task', undefined, env), undefined);
});
