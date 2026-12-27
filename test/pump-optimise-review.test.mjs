// hb pump runs the optimisation review (DH-1743): once per UTC day and once after each landing that landed tasks, only
// while no landing is in flight, with one summary line per review and one NEEDS COORDINATOR line per failure message.
// The facts, the lane and the review are fakes, and the clock is the cycle's `now`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pump, pumpCycle } from '../src/pump.mjs';

const PO = 'claude:po';
const DAY1 = Date.parse('2026-12-01T08:00:00Z');
const at = (iso) => Date.parse(iso);
const COUNTS = { measured: 2, kept: 1, dropped: 1, stillMeasuring: 0, notMeasured: 3, improvementsFiled: 1, draftsWritten: 0 };
const SUMMARY = 'optimisation review: 2 measured, 1 kept, 1 dropped, 0 still measuring, 3 not measured, 1 improvements filed, 0 hb drafts';

// `review` answers each optimiseReview call (an Error is thrown); `verify` is what the lane lands once; with `release`
// the landing waits in its release step until `settle()`, so a test sees the landing in flight after it landed.
// `kept` is what the pump's status file holds: a second project with the same one is a restarted pump. `asked` holds the ids
// each review was told to leave out.
function project({ review = () => ({ entries: [], needsCoordinator: [], counts: COUNTS }), verify = [], release = false, kept = {} } = {}) {
  const lines = [], asked = [];
  let reviews = 0, waiting = [], entered;
  const inRelease = new Promise((resolve) => { entered = resolve; });
  const io = {
    runs: () => [],
    recorded: () => new Map(),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    refining: () => [],
    propose: () => ({ ids: [], free: 0 }),
    launches: () => ({ tasks: [], unnamed: [] }),
    claim() { throw new Error('nothing is claimed here'); },
    start() { throw new Error('nothing starts here'); },
    roles: () => ({ coordinator: PO, po: PO, version: 'a'.repeat(64), material: 0 }),
    status: (id) => ({ stage: 'VERIFY', condition: null, reviewedHead: `${id}-head`, gates: [], open: { task: [], code: [], owed: [] }, fastLane: null }),
    verifying: () => verify.map((id) => ({ id, condition: null })),
    lane(sub, tasks = []) {
      if (sub === 'status') return { lane: null, steps: [] };
      if (sub === 'prep') return { ok: true, steps: tasks.map((task) => ({ task, reviewedHead: `${task}-head` })), missing: [], lines: [] };
      if (sub === 'check') return { ok: true, lines: [] };
      if (sub === 'land') { const ids = verify.splice(0); return { ok: true, tasks: ids, integration: 'main', integrated: 'f'.repeat(40), lines: [] }; }
      throw new Error(`unknown lane command ${sub}`);
    },
    ...(release && {
      releaseOn: () => true,
      release() { entered(); return new Promise((resolve) => waiting.push(() => resolve([{ step: 'upgrade', status: 'ok', detail: 'hornbook-0.0.2 is active' }]))); },
    }),
    unmeasured: () => kept.unmeasured ?? null,
    foundUnmeasured: (list) => { kept.unmeasured = list; },
    optimiseReview(_signal, { skip, found } = {}) {
      reviews++;
      asked.push(skip);
      const answer = review(reviews, found);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const memo = { said: new Set(), tried: new Set() };
  // `start` only runs the cycle; `cycle` also waits for the review it started, so its lines are said (DH-1869).
  const start = (now, land = false) => pumpCycle({ actor: PO, builds: 0, grooms: 0, io, memo, now, land, say: (l) => lines.push(l) });
  const cycle = async (now, land) => { const out = await start(now, land); await memo.review; return out; };
  return { io, memo, lines, asked, start, cycle, inRelease, reviews: () => reviews, settle: () => { for (const s of waiting.splice(0)) s(); },
    summaries: () => lines.filter((l) => l.startsWith('optimisation review: ')), needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')) };
}

test('daily: the first cycle of a UTC day reviews, a second cycle that day does not, and the next day\'s first cycle does', async () => {
  const p = project();
  await p.cycle(DAY1);
  assert.equal(p.reviews(), 1);
  await p.cycle(at('2026-12-01T23:59:00Z'));
  assert.equal(p.reviews(), 1, 'a second cycle the same UTC day reviews again');
  await p.cycle(at('2026-12-02T00:01:00Z'));
  assert.equal(p.reviews(), 2);
  await p.cycle(at('2026-12-02T12:00:00Z'));
  assert.equal(p.reviews(), 2);
});

test('daily: a restarted pump leaves out what was found not measured that UTC day, and the next day looks again', async () => {
  const kept = {};
  // The first review names two entries and is then cut off: what it found counts.
  const first = project({ kept, review: (_n, found) => { found('O1'); found('O4'); return new Error('stopped'); } });
  await first.cycle(DAY1);
  assert.deepEqual(first.asked, [[]]);
  const second = project({ kept, review: (_n, found) => { found('O5'); return { entries: [], needsCoordinator: [], counts: COUNTS }; } });
  await second.cycle(at('2026-12-01T09:00:00Z'));
  assert.deepEqual(second.asked, [['O1', 'O4']]);
  assert.deepEqual(kept.unmeasured, { day: '2026-12-01', ids: ['O1', 'O4', 'O5'] });
  await second.cycle(at('2026-12-02T00:01:00Z'));
  assert.deepEqual(second.asked[1], [], 'the next UTC day left an entry out');
  assert.deepEqual(kept.unmeasured, { day: '2026-12-02', ids: ['O5'] });
});

test('after a landing: no review while the landing and its release are in flight, one on the first cycle after it settles', async () => {
  const p = project({ verify: ['DH-1'], release: true, review: (n, found) => { if (n === 1) found('O1'); return { entries: [], needsCoordinator: [], counts: COUNTS }; } });
  const first = await p.cycle(DAY1, true);
  assert.equal(p.reviews(), 1, 'the first cycle of the day reviews before the lane starts');
  await p.inRelease;
  assert.ok(p.lines.some((l) => l.startsWith('landed DH-1 ')), p.lines.join('\n'));
  assert.ok(p.memo.landing, 'the landing is in flight in its release step');
  await p.cycle(at('2026-12-01T09:00:00Z'), true);
  assert.equal(p.reviews(), 1, 'a cycle reviewed while the landing was in flight');
  p.settle();
  await first.landing;
  assert.equal(p.memo.landing, null);
  await p.cycle(at('2026-12-01T10:00:00Z'), true);
  assert.equal(p.reviews(), 2, 'the first cycle after the landing settled did not review');
  assert.deepEqual(p.asked, [[], ['O1']], 'the review after the landing looks again at an entry found not measured that day');
  await p.cycle(at('2026-12-01T11:00:00Z'), true);
  assert.equal(p.reviews(), 2, 'a landing is reviewed once');
});

test('output: each review prints the summary line once and then its NEEDS COORDINATOR lines', async () => {
  const draft = 'NEEDS COORDINATOR: review the hb draft upstream/optimisation-O3.md for O3 (hornbook-task); it is not published';
  const p = project({ review: () => ({ entries: [], needsCoordinator: [draft], counts: COUNTS }) });
  await p.cycle(DAY1);
  assert.deepEqual(p.summaries(), [SUMMARY]);
  assert.deepEqual(p.lines.slice(p.lines.indexOf(SUMMARY)), [SUMMARY, draft]);
  await p.cycle(at('2026-12-02T08:00:00Z'));
  assert.deepEqual(p.summaries(), [SUMMARY, SUMMARY]);
});

test('a review that throws prints one NEEDS COORDINATOR line per message and the cycle still returns', async () => {
  const p = project({ review: () => new Error('the ledger is locked') });
  const out = await p.cycle(DAY1);
  assert.deepEqual(out, { builds: 0, grooms: 0 });
  await p.cycle(at('2026-12-02T08:00:00Z'));
  assert.equal(p.reviews(), 2);
  assert.deepEqual(p.summaries(), []);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.match(p.needs()[0], /optimisation review failed: the ledger is locked/);
});

// A review that answers only when the test lets it: the pump's real review is a child process that runs for minutes.
function pending() {
  let settle;
  const answer = new Promise((resolve) => { settle = () => resolve({ entries: [], needsCoordinator: [], counts: COUNTS }); });
  return { answer, settle };
}

test('the cycle returns before the review ends', async () => {
  const r = pending();
  const p = project({ review: () => r.answer });
  const out = await p.start(DAY1);
  assert.deepEqual(out, { builds: 0, grooms: 0 });
  assert.equal(p.reviews(), 1);
  assert.deepEqual(p.needs(), [], 'the cycle read the pending review as a failure');
  assert.deepEqual(p.summaries(), [], 'the summary was said before the review ended');
  r.settle();
  await p.memo.review;
  assert.deepEqual(p.summaries(), [SUMMARY]);
  assert.deepEqual(p.needs(), []);
});

test('no second review while one runs', async () => {
  const first = pending();
  const p = project({ review: (n) => (n === 1 ? first.answer : { entries: [], needsCoordinator: [], counts: COUNTS }) });
  await p.start(DAY1);
  assert.equal(p.reviews(), 1);
  await p.start(at('2026-12-02T00:01:00Z'));
  assert.equal(p.reviews(), 1, 'a second review started while the first ran');
  first.settle();
  await p.memo.review;
  await p.cycle(at('2026-12-02T00:02:00Z'));
  assert.equal(p.reviews(), 2, 'the next due cycle after the review ended did not review');
  assert.deepEqual(p.summaries(), [SUMMARY, SUMMARY]);
});

test('handover stops an unanswered review before restarting in the same cycle', async () => {
  const p = project();
  let release = 'r1';
  const events = [];
  p.io.optimiseReview = (signal) => new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => {
      events.push('stop');
      reject(signal.reason);
    });
  });
  const running = pump('.', PO, {
    io: p.io, env: {}, builds: 0, grooms: 0, cycles: 3, lock: () => () => {},
    now: () => DAY1, say: (line) => p.lines.push(line),
    drift: () => ({ release, fingerprint: release }),
    sleep: () => { release = 'r2'; },
    reexec: ({ cycles }) => events.push(`restart with ${cycles} left`),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ['stop', 'restart with 2 left']);
  await running;
  assert.deepEqual(p.needs(), []);
  assert.deepEqual(p.summaries(), []);
});
