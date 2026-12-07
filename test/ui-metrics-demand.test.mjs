// DH-1571: the hb ui Metrics reads run only when a request asks for them, and one at a time per page (keyed by the page's
// abort signal). The views are called in-process: the reader is a counting or held fake, the clock is the request's
// `ctx.now` and timers are node:test mock timers. No hb metrics process, server, network or wall-clock wait.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';

const NOW = Date.parse('2026-12-01T15:00:00Z');
const MIN = 60000;
const COMPARE = ['--view', 'provider', '--step', 'hornbook-task.implement', '--class', 'frontier'];
// The three trend reads for NOW: 7-day windows ending at tomorrow's UTC date, two and four weeks before it.
const TREND = [['--since', '2026-11-25', '--until', '2026-12-02'], ['--since', '2026-11-11', '--until', '2026-11-18'], ['--since', '2026-10-28', '--until', '2026-11-04']];
const FIVE = [[], COMPARE, ...TREND];
const OPUS = 'hornbook-task.review=claude/claude-opus-5-5 high';
const NOTICE = 'The report is being computed';
const REFRESH = '<meta http-equiv="refresh" content="5">';

const row = (measureId, value) => ({ measureId, dimensions: {}, value, sampleSize: 4, eligibleCount: 4, sourceCoverage: 'complete', cohort: OPUS });
// A report whose one cohort ran, with `pass` as its first-pass build rate; a `--view` read answers one ladder column.
function report(args, pass = 0.5) {
  if (args.includes('--view')) {
    const stat = (value) => ({ value, sampleSize: 1 });
    const column = { column: 'class frontier', cohorts: [OPUS], runs: 1, tasks: ['DH-1'], firstPass: stat(pass), reviewRounds: stat(1), blockerFindings: stat(0), rework: stat(0), usd: { step: stat(1), run: stat(2) }, tokens: { step: {}, run: {} }, wallMs: stat(1000) };
    return { projects: [{ since: '2026-11-24T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z', columns: [column], excluded: {} }] };
  }
  const win = { since: '2026-11-24T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z', rows: [row('runs.count', 2), row('quality.first_pass_builds', pass)], headline: { [OPUS]: { usdPerTask: { value: 3, sampleSize: 2 } } } };
  return { schemaVersion: 2, measures: {}, projects: [{ cohorts: [{ key: OPUS, workflow: 'hornbook-task', steps: [{ step: 'review', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }], current: win, previous: { ...win, rows: [] } }] };
}

// A reader whose answers wait until `release()`, counting the reads outstanding at once; `answer` may throw.
function heldReader(answer = (args) => report(args)) {
  const calls = [];
  let release, outstanding = 0, max = 0;
  const gate = new Promise((r) => { release = r; });
  const read = async (project, args) => {
    calls.push([project.key, args]);
    max = Math.max(max, ++outstanding);
    try { await gate; return answer(args); } finally { outstanding -= 1; }
  };
  return { calls, read, release: () => release(), max: () => max };
}

const project = (key) => ({ key, name: key, ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-metrics-demand-none') });
const ctxAt = (now) => ({ now, ownRuns: async () => ({ runs: [] }) });
const metricsAt = (p, read, signal, now = NOW, tail = []) => METRICS_VIEW.route({ project: p, parts: ['p', p.key, 'metrics', ...tail], query: new URLSearchParams(), ctx: ctxAt(now), metrics: read, signal });
// DH-1603: the Overview reads Metrics only for its open Quality and cost section.
const overviewAt = (p, read, signal, now = NOW) => OVERVIEW_VIEW.route({ project: p, parts: ['p', p.key, 'overview'], query: new URLSearchParams('quality=1'), ctx: ctxAt(now), projects: [p], read: async () => ({ tasks: [] }), metrics: read, signal });
// Lets every settled fake read and the queue's next start run; the fakes settle within a few turns of the event loop.
const drain = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
const tileValue = (body, label) => {
  const at = body.indexOf(`<span class="tile-label">${label}</span>`);
  assert.ok(at >= 0, `the ${label} tile`);
  return /<span class="tile-value">([^<]*)<\/span>/.exec(body.slice(at))?.[1];
};

test('starting the page reads nothing and keeps no timer: no read and no interval for two projects, still none an hour later', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'], now: NOW });
  const made = t.mock.method(globalThis, 'setInterval');
  const calls = [];
  const read = async (p, args) => { calls.push(args); return report(args); };
  const signal = new AbortController().signal;
  // Metrics may have no load step at all; ui.mjs calls `view.load?.()` the same way.
  for (const p of [project('a'), project('b')]) METRICS_VIEW.load?.(p, { metrics: read, signal, now: () => new Date(NOW) });
  await drain();
  assert.equal(calls.length, 0, 'loading the page starts no Metrics read');
  assert.equal(made.mock.callCount(), 0, 'and no Metrics timer');
  t.mock.timers.tick(60 * MIN);
  await drain();
  assert.equal(calls.length, 0, 'an idle hour starts no read');
});

test('requests queue their reads: one read outstanding at a time across projects and views, each project and arguments read once, default first', async () => {
  const reader = heldReader();
  const signal = new AbortController().signal;
  const [a, b] = [project('a'), project('b')];
  await metricsAt(a, reader.read, signal);
  await metricsAt(b, reader.read, signal);
  await metricsAt(a, reader.read, signal);
  await overviewAt(a, reader.read, signal);
  await drain();
  assert.equal(reader.max(), 1, 'one read runs while the others wait');
  assert.deepEqual(reader.calls, [['a', []]], 'the default report of the first request runs first');
  reader.release();
  await drain();
  assert.equal(reader.max(), 1, 'never more than one read outstanding');
  const expected = [...FIVE.map((args) => ['a', args]), ...FIVE.map((args) => ['b', args])];
  assert.deepEqual(reader.calls, expected, 'each distinct project and arguments read once, in demand order, the default report first');
  await metricsAt(a, reader.read, signal);
  await overviewAt(a, reader.read, signal);
  await drain();
  assert.deepEqual(reader.calls, expected, 'later requests answer from the kept reads');
});

test('a queued read of a page that stopped is dropped', async () => {
  const reader = heldReader();
  const page = new AbortController();
  await metricsAt(project('a'), reader.read, page.signal);
  page.abort();
  reader.release();
  await drain();
  assert.deepEqual(reader.calls, [['a', []]], 'only the read already running was made');
});

test('while a read is held, the Metrics, ladder and Overview pages of the other project answer at once with their pending form, then the report', async () => {
  const reader = heldReader();
  const signal = new AbortController().signal;
  const [a, b] = [project('a'), project('b')];
  await metricsAt(a, reader.read, signal);
  // A route that waits on the held read loses the race to a promise settled on the next turn of the event loop.
  const LATE = Symbol('still pending');
  const now = (answer) => Promise.race([answer, new Promise((r) => setImmediate(() => r(LATE)))]);
  const page = await now(metricsAt(b, reader.read, signal));
  const ladder = await now(metricsAt(b, reader.read, signal, NOW, ['class-ladder']));
  const overview = await now(overviewAt(b, reader.read, signal));
  for (const [name, body] of [['Metrics', page], ['ladder', ladder], ['Overview', overview]]) assert.equal(typeof body, 'string', `the ${name} route answers HTML while the read is held`);
  for (const [name, body] of [['Metrics', page], ['ladder', ladder]]) {
    assert.ok(body.includes(NOTICE), `the ${name} answer holds the pending notice`);
    assert.ok(body.includes(REFRESH), `the ${name} answer refreshes itself in 5 seconds`);
  }
  assert.match(overview, /<section class="ov-panel ov-quality"[\s\S]*class="ov-value ov-wait"/, 'the Overview answer holds the Quality and cost placeholder');
  assert.ok(overview.includes(REFRESH), 'and the refresh tag');
  assert.deepEqual(reader.calls, [['a', []]], 'nothing ran beside the held read');
  reader.release();
  await drain();
  const after = await metricsAt(b, reader.read, signal);
  assert.ok(!after.includes(NOTICE), 'the report is read');
  assert.equal(tileValue(after, 'First-pass build rate'), '50 %', 'the Metrics answer shows the report values');
  // The ladder's `--view` read is demanded once its default report is read, so the next request queues it.
  assert.ok((await metricsAt(b, reader.read, signal, NOW, ['class-ladder'])).includes(NOTICE), 'the ladder waits for its --view read');
  await drain();
  assert.ok((await metricsAt(b, reader.read, signal, NOW, ['class-ladder'])).includes('<strong>0.5</strong> <span class="unit">rate</span>'), 'the ladder shows its column');
  assert.equal(reader.max(), 1);
});

test('a kept good read 11 minutes old is answered unchanged and renewed once through the queue; a failed renewal keeps it quietly', async () => {
  let pass = 0.5, fail = false, outstanding = 0, max = 0;
  const calls = [];
  const read = async (p, args) => {
    calls.push(args);
    max = Math.max(max, ++outstanding);
    await null;
    outstanding -= 1;
    if (fail && !args.length) throw new Error('hb metrics: renewal refused');
    return report(args, pass);
  };
  const signal = new AbortController().signal;
  const a = project('a');
  const defaults = () => calls.filter((args) => !args.length).length;
  await metricsAt(a, read, signal);
  await drain();
  assert.equal(tileValue(await metricsAt(a, read, signal), 'First-pass build rate'), '50 %');
  assert.equal(calls.length, 5, 'the first request read the five reads');
  pass = 0.75;
  const later = NOW + 11 * MIN;
  const stale = await metricsAt(a, read, signal, later);
  assert.ok(!stale.includes(NOTICE), 'the old report is answered at once, with no notice');
  assert.equal(tileValue(stale, 'First-pass build rate'), '50 %', 'unchanged');
  await metricsAt(a, read, signal, later);
  await drain();
  assert.equal(defaults(), 2, 'the default report was renewed once');
  assert.equal(calls.length, 10, 'each of the five kept reads was renewed once');
  assert.equal(max, 1, 'through the queue, one at a time');
  assert.equal(tileValue(await metricsAt(a, read, signal, later), 'First-pass build rate'), '75 %', 'the renewed report replaces it');
  fail = true;
  const failing = NOW + 22 * MIN;
  await metricsAt(a, read, signal, failing);
  await drain();
  assert.equal(defaults(), 3, 'the renewal was tried');
  const kept = await metricsAt(a, read, signal, failing);
  assert.equal(tileValue(kept, 'First-pass build rate'), '75 %', 'a failed renewal keeps the old value');
  assert.ok(!kept.includes('could not be read') && !kept.includes('renewal refused'), 'and shows no failure');
});
