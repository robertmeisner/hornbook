// DH-2147: a task at REVIEW whose completed conflict repair gets its code recheck from this pump is named in one plain line
// per repair run, not in a NEEDS COORDINATOR line for its uncovered head; a recheck the pump will not start is still asked.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const MIN = 60000;
const at = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
const ACTOR = 'claude:coordinator';
const UNCOVERED = 'review: task branch head h5 is not covered by a review or recheck';
const PLAIN = ['DH-5 is REVIEW after its conflict repair', 'this pump starts its code recheck'];
const ASKED = 'NEEDS COORDINATOR: DH-5 is REVIEW';

// One project's facts as plain values; `state` holds what a test changes between cycles: the stage of DH-5, the tasks at
// VERIFY and the brief's next list.
function pumpFake({ runs = [], state, roles = { coordinator: ACTOR, po: 'human:po' }, total, extra = {} }) {
  const calls = [], lines = [];
  let n = 0;
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(runs.filter((r) => !r.live).map((r) => [r.id, 'passed'])),
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      const id = `run-${++n}`;
      runs.push({ id, workflow, task, status: 'running', live: true, stale: false, started: state.now, ended: state.now });
      return { run: id };
    },
    propose: () => ({ ids: [], free: 0 }),
    roles: () => roles,
    refining: () => [],
    status: () => ({ stage: state.stage, condition: null }),
    brief: () => ({ claims: [], decisions: [], next: state.next ?? [], settings: state.settings }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    max: () => 3,
    verifying: () => (state.verify ?? []).map((id) => ({ id, condition: null })),
    conflicts: () => [{ task: 'DH-5', at: at(30) }],
    lane(sub) {
      if (sub === 'status') return { lane: null };
      throw new Error(`unexpected lane command ${sub}`);
    },
    ...extra,
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = async (now) => {
    state.now = now;
    const result = await pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, total, io, memo, now, say: (line) => lines.push(line) });
    await result.landing;
  };
  const starts = (workflow, task) => calls.filter((c) => c === `start ${workflow} ${task}`).length;
  const plain = () => lines.filter((l) => PLAIN.every((p) => l.includes(p))).length;
  const asked = () => lines.filter((l) => l.startsWith(ASKED)).length;
  return { lines, runs, cycle, starts, plain, asked };
}

const atReview = { stage: 'REVIEW', next: [{ id: 'DH-5', stage: 'REVIEW', action: UNCOVERED }] };
// The repair of the conflict 30 minutes ago, ended 20 minutes ago, as the lanes' records show it to a fresh pump.
const repair = (extra) => ({ id: 'repair-1', workflow: 'hornbook-conflict', task: 'DH-5', status: 'completed', live: false, stale: false, started: NOW - 25 * MIN, ended: NOW - 20 * MIN, ...extra });

test('followed repair: the pump repairs DH-5, then says it starts the code recheck instead of asking for it', async () => {
  const state = { stage: 'VERIFY', verify: ['DH-5'] };
  const p = pumpFake({ state });
  await p.cycle(NOW);
  assert.equal(p.starts('hornbook-conflict', 'DH-5'), 1, p.lines.join('\n'));
  Object.assign(p.runs.find((r) => r.workflow === 'hornbook-conflict'), { status: 'completed', live: false, ended: NOW + MIN });
  Object.assign(state, atReview, { verify: [] });
  await p.cycle(NOW + 2 * MIN);
  await p.cycle(NOW + 3 * MIN);
  assert.equal(p.starts('hornbook-recheck', 'DH-5'), 1, p.lines.join('\n'));
  assert.equal(p.plain(), 1, p.lines.join('\n'));
  assert.equal(p.asked(), 0, p.lines.join('\n'));
});

test('fresh pump: a repair read from the lanes\' records gets the plain line, not the coordinator\'s', async () => {
  const p = pumpFake({ state: { ...atReview }, runs: [repair()] });
  await p.cycle(NOW);
  assert.equal(p.plain(), 1, p.lines.join('\n'));
  assert.equal(p.asked(), 0, p.lines.join('\n'));
  assert.equal(p.starts('hornbook-recheck', 'DH-5'), 1, p.lines.join('\n'));
});

test('deferred start: with no free place the plain line is said once and the recheck starts in a later cycle', async () => {
  const other = { id: 'groom-9', workflow: 'hornbook-groom', task: 'DH-9', status: 'running', live: true, stale: false, started: NOW - MIN, ended: NOW - MIN };
  const p = pumpFake({ state: { ...atReview }, runs: [repair(), other], total: 1 });
  await p.cycle(NOW);
  assert.equal(p.starts('hornbook-recheck', 'DH-5'), 0, p.lines.join('\n'));
  assert.equal(p.plain(), 1, p.lines.join('\n'));
  Object.assign(other, { status: 'completed', live: false, ended: NOW + MIN });
  await p.cycle(NOW + 2 * MIN);
  assert.equal(p.starts('hornbook-recheck', 'DH-5'), 1, p.lines.join('\n'));
  assert.equal(p.plain(), 1, p.lines.join('\n'));
  assert.equal(p.asked(), 0, p.lines.join('\n'));
});

test('not the pump\'s task: a repair another actor started keeps the NEEDS COORDINATOR line and starts no recheck', async () => {
  const p = pumpFake({ state: { ...atReview }, runs: [repair({ actor: 'claude:other' })], roles: { coordinator: 'claude:other', po: 'human:other' } });
  await p.cycle(NOW);
  await p.cycle(NOW + MIN);
  assert.ok(p.lines.includes(`NEEDS COORDINATOR: DH-5 is REVIEW: ${UNCOVERED}`), p.lines.join('\n'));
  assert.equal(p.plain(), 0, p.lines.join('\n'));
  assert.equal(p.starts('hornbook-recheck', 'DH-5'), 0, p.lines.join('\n'));
});

test('confirmed recheck: the cycle in which the pump confirms its own recheck asks the coordinator nothing', async () => {
  const confirmed = [];
  const extra = {
    check: async (run) => ({ verdict: 'passed', proposal: { digest: `digest-${run}`, text: JSON.stringify({ subject: 'code', selected: [], newFindings: [] }) } }),
    confirm: async (run, digest) => { confirmed.push(`${run} ${digest}`); },
  };
  const p = pumpFake({ state: { ...atReview, settings: { pumpConfirm: { value: true } } }, runs: [repair()], extra });
  await p.cycle(NOW);
  const rc = p.runs.find((r) => r.workflow === 'hornbook-recheck');
  Object.assign(rc, { status: 'completed', live: false, ended: NOW + MIN });
  await p.cycle(NOW + 2 * MIN);
  assert.deepEqual(confirmed, [`${rc.id} digest-${rc.id}`], p.lines.join('\n'));
  assert.equal(p.plain(), 1, p.lines.join('\n'));
  assert.equal(p.asked(), 0, p.lines.join('\n'));
});
