// DH-1933: while a running pump does not land, a finished task waiting 2 hours or more at VERIFY makes landing the
// brief's first move. The flow fact and the ranking run on in-memory rows with an injected time; only the wiring test
// builds a small real ledger, as brief-moves-pump does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowFacts } from '../src/flow-pace.mjs';
import { rankMoves } from '../src/brief-moves.mjs';
import { brief, elapsed } from '../src/brief.mjs';
import { fixtures, task } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const NOW = '2026-12-11T12:00:00.000Z';
const HOUR = 3600 * 1000;
const at = (hoursAgo) => new Date(Date.parse(NOW) - hoursAgo * HOUR).toISOString();
const age = (since) => elapsed(since, NOW);

// Tasks at VERIFY in ledger order: DH-1 medium, DH-2 and DH-3 high.
const VERIFYING = [
  { id: 'DH-1', stage: 'VERIFY', priority: 'medium', ordinal: '1', condition: null, children: [] },
  { id: 'DH-2', stage: 'VERIFY', priority: 'high', ordinal: '2', condition: null, children: [] },
  { id: 'DH-3', stage: 'VERIFY', priority: 'high', ordinal: '3', condition: null, children: [] },
];
// DH-2's wait began 3 hours ago, the others' later.
const WAITS = [
  { task: 'DH-1', type: 'review', at: at(1) },
  { task: 'DH-2', type: 'review', at: at(3) },
  { task: 'DH-3', type: 'recheck', at: at(2.5) },
];
// briefMonitor's answer, cut to the parts the move reads.
const read = (state, land = false) => ({ pump: { state, reason: 'test' }, settings: { builds: 2, grooms: 1, land } });
const parts = (extra) => ({ flow: flowFacts(WAITS, VERIFYING, NOW), tasks: VERIFYING, laneSetting: 2, lane: { lane: null, refused: [] }, ...extra });
const landing = (moves) => moves.filter((m) => /^land /.test(m.action));

test('flow facts: oldestVerify names the task whose newest review, recheck or adjudication is earliest', () => {
  const rows = [
    { task: 'DH-2', type: 'review', at: at(9) }, { task: 'DH-2', type: 'review', at: at(5) },
    { task: 'DH-1', type: 'adjudication', at: at(3) }, { task: 'DH-1', type: 'claim', at: at(20) },
  ];
  const tasks = VERIFYING.slice(0, 2);
  assert.deepEqual(flowFacts(rows, tasks, NOW).oldestVerify, { task: 'DH-2', since: at(5) });
  // Skipped: a paused task, a parent and a task without such a receipt, each alone and together.
  const skipped = [
    { id: 'DH-5', stage: 'VERIFY', condition: 'PAUSED', children: [] },
    { id: 'DH-6', stage: 'VERIFY', condition: null, children: ['DH-6.1'] },
    { id: 'DH-7', stage: 'VERIFY', condition: null, children: [] },
  ];
  const skippedRows = [{ task: 'DH-5', type: 'review', at: at(8) }, { task: 'DH-6', type: 'review', at: at(8) }, { task: 'DH-7', type: 'claim', at: at(8) }];
  for (const t of skipped) assert.equal(flowFacts(skippedRows, [t], NOW).oldestVerify, null, t.id);
  assert.equal(flowFacts(skippedRows, skipped, NOW).oldestVerify, null);
  // A task's review that left it before VERIFY does not count once it is elsewhere.
  assert.equal(flowFacts(rows, [{ id: 'DH-2', stage: 'REVIEW', condition: null, children: [] }], NOW).oldestVerify, null);
});

test('move: on a private workflow route landing is by hand, so hb pump --land is not suggested (DH-2616)', () => {
  const [first] = rankMoves(parts({ pump: read('idle'), privateRoute: true }), { age });
  assert.equal(first.command, 'hb lane prep DH-2 DH-3');
  assert.doesNotMatch(first.reason, /hb pump --land/);
});

test('move: a working or idle pump that does not land and a 3-hour wait put landing first', () => {
  for (const state of ['idle', 'working']) {
    const moves = rankMoves(parts({ pump: read(state) }), { age });
    const [first] = moves;
    assert.equal(first.action, 'land 2 tasks at VERIFY in one lane', state);
    assert.equal(first.command, 'hb lane prep DH-2 DH-3', state);
    assert.match(first.reason, /DH-2/);
    assert.match(first.reason, /3h 00m/);
    assert.match(first.reason, new RegExp(`pump is ${state} without landing`));
    assert.match(first.reason, /hb pump --land/);
    assert.equal(landing(moves).length, 1, state);
  }
});

test('guards: no wait move for a landing or stopped pump, an open lane or a wait under 2 hours; one move at a bottleneck', () => {
  const cases = {
    'land true': parts({ pump: read('idle', true) }),
    stopped: parts({ pump: read('stopped') }),
    'lane open': parts({ pump: read('idle'), lane: { lane: 'lane-1', refused: [] } }),
    'no pump': parts({}),
    'settings unknown': parts({ pump: { pump: { state: 'idle', reason: 'test' }, settings: null } }),
    'read unavailable': parts({ pump: { unavailable: 'no status' } }),
    '1h 59m': parts({ pump: read('idle'), flow: flowFacts([{ task: 'DH-2', type: 'review', at: at(119 / 60) }], VERIFYING, NOW) }),
  };
  for (const [name, p] of Object.entries(cases)) assert.deepEqual(landing(rankMoves(p, { age })), [], name);
  // Landing as the bottleneck: the bottleneck move alone.
  const bottleneck = { ...flowFacts(WAITS, VERIFYING, NOW), bottleneck: true, started: { perDay: 50 }, landed: { perDay: 20 } };
  const moves = landing(rankMoves(parts({ pump: read('idle'), flow: bottleneck }), { age }));
  assert.equal(moves.length, 1);
  assert.match(moves[0].reason, /^landing is the bottleneck/);
});

test('wiring: hb brief offers the move from its own reads while the pump does not land', () => {
  const { project } = fixtures.at('VERIFY');
  const review = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1);
  const now = new Date(Date.parse(review.at) + 3 * HOUR).toISOString();
  const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
  const run = (land) => brief(project, { fetch: false, now, archon, as: 'claude:coord', monitor: read('idle', land) }).nextMoves;
  const moves = run(false);
  assert.ok(Array.isArray(moves), JSON.stringify(moves));
  assert.equal(moves[0]?.action, 'land 1 task at VERIFY in one lane', JSON.stringify(moves));
  assert.equal(moves[0].command, 'hb lane prep DH-1');
  assert.match(moves[0].reason, /DH-1 has waited 3h 00m/);
  assert.deepEqual(landing(run(true)), []);
});
