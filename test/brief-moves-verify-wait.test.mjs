// DH-1933, DH-2740: while no pump lands (stopped, or running without --land), landing the finished tasks at VERIFY is the
// brief's first move when two wait, when one waits and nothing is being built, or when one has waited 2 hours. With a
// stopped pump that move is to start one, and its reason names the landing by hand (DH-3132). The flow fact and the ranking
// run on in-memory rows with an injected time; only the wiring test builds a small real ledger, as brief-moves-pump does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
const landing = (moves) => moves.filter((m) => /^(land|start the pump to land) /.test(m.action));
const START = 'hb pump --as <you> --land --continuous --detach';
// The move is to start the pump, and its reason still names the landing by hand of `ids`.
const startsPump = (move, ids, message) => {
  assert.equal(move?.command, START, message);
  assert.ok(move.reason.endsWith(`; for a task that has to land now: hb lane prep ${ids}`), move.reason);
};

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
  // The pump lands nothing there, so a stopped one leaves the landing by hand as the move (DH-3132).
  const [stopped] = rankMoves(parts({ pump: read('stopped'), privateRoute: true }), { age });
  assert.deepEqual(stopped, { action: 'land 2 tasks at VERIFY in one lane', reason: 'DH-2 has waited 3h 00m at VERIFY and no pump runs', command: 'hb lane prep DH-2 DH-3' });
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

// Tasks at the given stages, each `[id, stage]`, and the flow of those at VERIFY, all waiting since `hoursAgo`.
const board = (hoursAgo, ...stages) => {
  const tasks = stages.map(([id, stage, extra], i) => ({ id, stage, priority: 'high', ordinal: String(i + 1), condition: null, children: [], ...extra }));
  const rows = tasks.filter((t) => t.stage === 'VERIFY').map((t) => ({ task: t.id, type: 'review', at: at(hoursAgo) }));
  return { tasks, flow: flowFacts(rows, tasks, NOW) };
};

test('move: with no pump running, two waiting tasks or one that nothing else follows make starting the pump the first move', () => {
  const two = [['DH-1', 'VERIFY'], ['DH-2', 'VERIFY'], ['DH-3', 'REVIEW'], ['DH-4', 'READY']];
  const backlog = { decisions: [], plan: { parallel: ['DH-4'] }, claims: [] };
  const first = (extra) => rankMoves(parts({ pump: read('stopped'), backlog, ...extra }), { age })[0];
  const both = first(board(0.5, ...two));
  assert.match(both.action, /^start the pump to land 2 tasks\b/);
  assert.match(both.reason, /^DH-1 has waited 30m at VERIFY and no pump runs;/);
  startsPump(both, 'DH-1 DH-2');
  assert.equal(first({ ...board(0.5, ...two), as: 'claude:coord' }).command, START.replace('<you>', 'claude:coord'));
  // The lane size cuts the batch, never the count of the tasks that wait.
  const cut = first({ ...board(0.5, ...two), laneSetting: 1 });
  startsPump(cut, 'DH-1');
  assert.match(cut.action, /land 2 tasks/);
  startsPump(first(board(0.5, ['DH-1', 'VERIFY'], ['DH-4', 'READY'])), 'DH-1');
  startsPump(first(board(2, ['DH-1', 'VERIFY'], ['DH-3', 'REVIEW'])), 'DH-1');
  // Without a readable wait the move stands and names no age.
  assert.match(first({ ...board(0.5, ...two), flow: { unavailable: 'no history' } }).reason, /^2 tasks wait at VERIFY and no pump runs;/);
  // Landing as the bottleneck says so and that no pump runs.
  const flow = { ...flowFacts(WAITS, VERIFYING, NOW), bottleneck: true, started: { perDay: 50 }, landed: { perDay: 20 } };
  const [slow] = rankMoves(parts({ pump: read('stopped'), flow }), { age });
  assert.match(slow.reason, /^landing is the bottleneck: .*; no pump runs;/);
  startsPump(slow, 'DH-2 DH-3');
});

test('move: a task with a live run is not offered, not named as waiting and starts no two-hour rule for another', () => {
  const runs = [{ id: 'r1', workflow: 'hornbook-integrate', task: 'DH-2', status: 'running' }];
  const bottleneck = { ...flowFacts(WAITS, VERIFYING, NOW), bottleneck: true, started: { perDay: 50 }, landed: { perDay: 20 } };
  assert.equal(landing(rankMoves(parts({ runs, flow: bottleneck }), { age }))[0].command, 'hb lane prep DH-3 DH-1');
  const [first] = rankMoves(parts({ runs, pump: read('stopped') }), { age });
  startsPump(first, 'DH-3 DH-1');
  assert.match(first.reason, /^DH-3 has waited 2h 30m/);
  // DH-2 waits 3 hours under its live run; DH-1 alone has waited one, beside a task at REVIEW, then two and a half.
  const tasks = [...VERIFYING.slice(0, 2), { id: 'DH-9', stage: 'REVIEW', condition: null, children: [] }];
  const alone = (hours) => landing(rankMoves(parts({ runs, pump: read('stopped'), tasks, flow: flowFacts([{ task: 'DH-1', type: 'review', at: at(hours) }, WAITS[1]], tasks, NOW) }), { age }));
  assert.deepEqual(alone(1), []);
  assert.match(alone(2.5)[0].reason, /^DH-1 has waited 2h 30m/);
});

test('guards: no wait move for a landing or unknown pump, an open lane, paused tasks or one short wait while more is built; one move at a bottleneck', () => {
  const alone = board(119 / 60, ['DH-1', 'VERIFY'], ['DH-2', 'REVIEW']);
  const cases = {
    'land true': parts({ pump: read('idle', true) }),
    'lane open': parts({ pump: read('idle'), lane: { lane: 'lane-1', refused: [] } }),
    'no pump': parts({}),
    'settings unknown': parts({ pump: { pump: { state: 'idle', reason: 'test' }, settings: null } }),
    'read unavailable': parts({ pump: { unavailable: 'no status' } }),
    'stalled pump': parts({ pump: read('stalled') }),
    'stopped, lane open': parts({ pump: read('stopped'), lane: { lane: 'lane-1', refused: [] } }),
    '1h 59m, stopped': parts({ pump: read('stopped'), ...alone }),
    '1h 59m, not landing': parts({ pump: read('idle'), ...alone }),
    paused: parts({ pump: read('stopped'), ...board(3, ['DH-1', 'VERIFY', { condition: 'PAUSED' }], ['DH-2', 'VERIFY', { condition: 'PAUSED' }]) }),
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
  // DH-2740: a stopped pump gets the move too, and none while an integration of the task runs.
  const stopped = (runs) => landing(brief(project, { fetch: false, now, archon: { runs: () => ({ runs }), get: () => ({}) }, as: 'claude:coord', monitor: read('stopped') }).nextMoves);
  assert.equal(stopped([])[0]?.command, START.replace('<you>', 'claude:coord'));
  assert.match(stopped([])[0].reason, /hb lane prep DH-1$/);
  assert.deepEqual(stopped([{ id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', workflow_name: 'hornbook-integrate', status: 'running', user_message: 'Backlog task DH-1 (version 1): x' }]), []);
});

test('a finished task without checks asks for a check', () => {
  // Whatever the pump does: a landing is refused for the pump too.
  for (const pump of [read('stopped'), read('idle', true)]) {
    const moves = rankMoves(parts({ pump, checksNone: true, as: 'claude:coord' }), { age });
    assert.equal(moves[0]?.action, 'add a check', JSON.stringify(moves));
    assert.match(moves[0].reason, /^3 tasks wait at VERIFY; finished work cannot land without a check: .*the finished build is kept$/);
    assert.match(moves[0].command, /^hb (?!lane)/);
    assert.deepEqual(landing(moves), []);
  }
  assert.deepEqual(rankMoves(parts({ tasks: [], checksNone: true, pump: read('stopped') }), { age }), []);
  // hb brief reads it from the active release, also from one whose other files are missing here.
  const { project } = fixtures.at('VERIFY');
  const rel = path.join(project, '.harness/releases/graded-1.0.0');
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
  write(path.join(project, '.harness/active.json'), { release: 'graded-1.0.0' });
  write(path.join(rel, 'release.json'), { id: 'graded-1.0.0', checks: 'none' });
  write(path.join(rel, 'archon/hornbook/.shared/checks-declaration.json'), { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  const got = brief(project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: 'claude:coord', monitor: read('stopped') });
  assert.equal(got.nextMoves[0]?.action, 'add a check', JSON.stringify(got.nextMoves));
  assert.match(got.you.next.lines.join('\n'), /add a check/);
  assert.doesNotMatch(JSON.stringify([got.nextMoves, got.you.next.lines]), /hb lane/);
});
