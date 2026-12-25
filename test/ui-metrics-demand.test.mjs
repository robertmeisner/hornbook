// DH-1571: the hb ui Metrics reads run only when a request asks for them, at most two at a time per page (keyed by the page's
// abort signal) and never two of one project (DH-2885). The views are called in-process: the reader is a counting or held fake, the clock is the request's
// `ctx.now` and timers are node:test mock timers. No hb metrics process, server, network or wall-clock wait.
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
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

// A reader whose answers wait until `release()`, counting the reads outstanding at once, in all and per project; `answer`
// may throw.
function heldReader(answer = (args) => report(args)) {
  const calls = [], busy = {};
  let release, outstanding = 0, max = 0, maxOfOne = 0;
  const gate = new Promise((r) => { release = r; });
  const read = async (project, args) => {
    calls.push([project.key, args]);
    max = Math.max(max, ++outstanding);
    maxOfOne = Math.max(maxOfOne, busy[project.key] = (busy[project.key] ?? 0) + 1);
    try { await gate; return answer(args); } finally { outstanding -= 1; busy[project.key] -= 1; }
  };
  return { calls, read, release: () => release(), max: () => max, maxOfOne: () => maxOfOne };
}

const project = (key) => ({ key, name: key, ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-metrics-demand-none') });
const ctxAt = (now) => ({ now, ownRuns: async () => ({ runs: [] }) });
const metricsAt = (p, read, signal, now = NOW, tail = []) => METRICS_VIEW.route({ project: p, parts: ['p', p.key, 'metrics', ...tail], query: new URLSearchParams(), ctx: ctxAt(now), metrics: read, signal });
// DH-1603: the Overview reads Metrics only for its open Quality and cost section.
const overviewAt = (p, read, signal, ctx = ctxAt(NOW)) => OVERVIEW_VIEW.route({ project: p, parts: ['p', p.key, 'overview'], query: new URLSearchParams('quality=1'), ctx, projects: [p], read: async () => ({ tasks: [] }), metrics: read, signal });
// Lets every settled fake read and the queue's next start run; the fakes settle within a few turns of the event loop.
const drain = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
const tileValue = (body, label) => {
  const at = body.indexOf(`<span class="label">${label}</span>`);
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

test('requests queue their reads: two at a time and never two of one project, each project and arguments read once, default first', async () => {
  const reader = heldReader();
  const signal = new AbortController().signal;
  const [a, b] = [project('a'), project('b')];
  await metricsAt(a, reader.read, signal);
  await metricsAt(b, reader.read, signal);
  await metricsAt(a, reader.read, signal);
  await overviewAt(a, reader.read, signal);
  await drain();
  assert.deepEqual(reader.calls, [['a', []], ['b', []]], 'the default report of each project runs, and the others wait');
  reader.release();
  await drain();
  assert.equal(reader.max(), 2, 'never more than two reads outstanding');
  assert.equal(reader.maxOfOne(), 1, 'and never two of one project');
  for (const key of ['a', 'b']) assert.deepEqual(reader.calls.filter(([k]) => k === key).map(([, args]) => args), FIVE, `${key}: each report read once, in demand order, the default report first`);
  await metricsAt(a, reader.read, signal);
  await overviewAt(a, reader.read, signal);
  await drain();
  assert.equal(reader.calls.length, 10, 'later requests answer from the kept reads');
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

test('while a read is held, the Metrics, ladder and Overview pages of the other project answer with their pending form before release, then the report', async () => {
  const reader = heldReader();
  const signal = new AbortController().signal;
  const [a, b] = [project('a'), project('b')];
  async function whileHeld(name, answer) {
    let timer;
    const blocked = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${name} did not answer while metrics were held`)), 5000);
    });
    try {
      return await Promise.race([answer, blocked]);
    } finally {
      clearTimeout(timer);
    }
  }
  await whileHeld('initial Metrics', metricsAt(a, reader.read, signal));
  const page = await whileHeld('Metrics', metricsAt(b, reader.read, signal));
  const ladder = await whileHeld('ladder', metricsAt(b, reader.read, signal, NOW, ['class-ladder']));
  // Let the unrelated run list finish after the old one-turn deadline.
  let runsRead = false;
  const ownRuns = async () => {
    await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
    runsRead = true;
    return { runs: [] };
  };
  const overview = await whileHeld('Overview', overviewAt(b, reader.read, signal, { now: NOW, ownRuns }));
  for (const [name, body] of [['Metrics', page], ['ladder', ladder], ['Overview', overview]]) assert.equal(typeof body, 'string', `the ${name} route answers HTML while the read is held`);
  for (const [name, body] of [['Metrics', page], ['ladder', ladder]]) {
    assert.ok(body.includes(NOTICE), `the ${name} answer holds the pending notice`);
    // DH-1748: the Metrics pages fill the part in place; only the Overview keeps the refresh tag.
    assert.ok(!body.includes(REFRESH) && body.includes('<div id="metrics-report" data-pending>'), `the ${name} answer marks its pending part and does not reload`);
  }
  assert.ok(runsRead, 'Overview waited for the run list');
  assert.match(overview, /<section class="panel ov-quality"[\s\S]*class="ov-value ov-wait"/, 'the Overview answer holds the Quality and cost placeholder');
  assert.ok(overview.includes(REFRESH), 'and the refresh tag');
  assert.deepEqual(reader.calls, [['a', []], ['b', []]], 'one read of each project ran');
  reader.release();
  await drain();
  const after = await metricsAt(b, reader.read, signal);
  assert.ok(!after.includes(NOTICE), 'the report is read');
  assert.equal(tileValue(after, 'First-pass build rate'), '50%', 'the Metrics answer shows the report values');
  // The ladder's `--view` read is demanded once its default report is read, so the next request queues it.
  assert.ok((await metricsAt(b, reader.read, signal, NOW, ['class-ladder'])).includes(NOTICE), 'the ladder waits for its --view read');
  await drain();
  assert.ok((await metricsAt(b, reader.read, signal, NOW, ['class-ladder'])).includes('<strong>50%</strong>'), 'the ladder shows its column');
  assert.equal(reader.maxOfOne(), 1);
});

test('a kept good read 11 minutes old is answered unchanged and renewed once through the queue; a failed renewal keeps it and says so', async () => {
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
  assert.equal(tileValue(await metricsAt(a, read, signal), 'First-pass build rate'), '50%');
  assert.equal(calls.length, 5, 'the first request read the five reads');
  pass = 0.75;
  const later = NOW + 11 * MIN;
  const stale = await metricsAt(a, read, signal, later);
  assert.ok(!stale.includes(NOTICE), 'the old report is answered at once, with no notice');
  assert.equal(tileValue(stale, 'First-pass build rate'), '50%', 'unchanged');
  await metricsAt(a, read, signal, later);
  await drain();
  assert.equal(defaults(), 2, 'the default report was renewed once');
  assert.equal(calls.length, 10, 'each of the five kept reads was renewed once');
  assert.equal(max, 1, 'through the queue, one at a time');
  assert.equal(tileValue(await metricsAt(a, read, signal, later), 'First-pass build rate'), '75%', 'the renewed report replaces it');
  fail = true;
  const failing = NOW + 22 * MIN + 1000;
  await metricsAt(a, read, signal, failing);
  await drain();
  assert.equal(defaults(), 3, 'the renewal was tried');
  const kept = await metricsAt(a, read, signal, failing);
  assert.equal(tileValue(kept, 'First-pass build rate'), '75%', 'a failed renewal keeps the old value');
  assert.match(kept, /<p id="metrics-age"[^>]*>Read <time [^>]*>11 min ago<\/time> · the last try for a new report failed: [^<]*renewal refused/, 'with its age, and that the last try failed');
});

// DH-1748: a pending part fills in where it stands. A reader whose reads each wait for their own `release()`, oldest first.
function oneByOne(answer = (args) => report(args)) {
  const calls = [], gates = [];
  const read = (p, args) => new Promise((resolve) => { calls.push(args); gates.push(() => resolve(answer(args))); });
  return { calls, read, release: () => gates.shift()?.() };
}
const LADDERS = ['effort-ladder', 'class-ladder', 'provider'];
const iso = (ms) => new Date(ms).toISOString();
// The ids of the parts the page script replaces, in page order, and the markup of one of them up to the next part.
const marked = (body) => [...body.matchAll(/<div id="([a-z-]+)" data-pending>/g)].map((m) => m[1]);
const partOf = (body, id) => {
  const at = body.indexOf(`<div id="${id}" data-pending>`);
  assert.ok(at >= 0, `the pending part ${id}`);
  const next = body.indexOf(' data-pending>', at + id.length + 20);
  return body.slice(at, next < 0 ? undefined : next);
};
const clockOf = (part) => /<time class="ticking" datetime="([^"]+)">/.exec(part)?.[1];
// No reload tag, the page script, and each named part pending with its clock from `since`.
function fillsInPlace(body, name, parts) {
  assert.ok(!body.includes('http-equiv="refresh"'), `${name} carries no reload tag`);
  assert.deepEqual(marked(body), Object.keys(parts), `${name} marks each pending part`);
  assert.match(body, /<script id="metrics-live">/, `${name} carries the script that fills the parts in`);
  for (const [id, since] of Object.entries(parts)) assert.equal(clockOf(partOf(body, id)), iso(since), `${name}: ${id} counts from its read's start`);
}

test('pending Metrics and ladder pages fill in place: no reload tag, a marker and a clock from its read\'s start on each pending part', async () => {
  const reader = oneByOne();
  const signal = new AbortController().signal;
  const a = project('a');
  fillsInPlace(await metricsAt(a, reader.read, signal), 'the Metrics page', { 'metrics-report': NOW });
  for (const view of LADDERS) fillsInPlace(await metricsAt(a, reader.read, signal, NOW + MIN, [view]), `the ${view} view`, { 'metrics-report': NOW });
  reader.release();
  await drain();
  // The report is read; the comparison and the trend reads, demanded by the first request, are still held.
  fillsInPlace(await metricsAt(a, reader.read, signal, NOW + 2 * MIN), 'the dashboard', { 'metrics-trend': NOW, 'metrics-compare': NOW });
  for (const view of LADDERS) fillsInPlace(await metricsAt(a, reader.read, signal, NOW + 3 * MIN, [view]), `the ${view} view read`, { 'metrics-view': NOW + 3 * MIN });
  for (let i = 0; i < 7; i++) { reader.release(); await drain(); }
  const done = await metricsAt(a, reader.read, signal, NOW + 4 * MIN);
  assert.deepEqual(marked(done), [], 'nothing is pending once every read is in');
  assert.ok(!done.includes('metrics-live'), 'and the page carries no script');
  assert.equal(tileValue(done, 'First-pass build rate'), '50%');
});

test('a pending part says how long the project\'s newest good read took: nothing before one finished, usually about 2 min after one of 130 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const reader = oneByOne();
  const signal = new AbortController().signal;
  const a = project('a');
  const first = await metricsAt(a, reader.read, signal);
  assert.ok(first.includes(NOTICE));
  assert.ok(!first.includes('usually'), 'no read has finished, so no usual time');
  t.mock.timers.tick(130_000);
  reader.release();
  await drain();
  const next = await metricsAt(a, reader.read, signal, NOW + 130_000);
  assert.match(partOf(next, 'metrics-compare'), /The comparison is being computed \(usually about 2 min\): <time class="ticking"/, 'the comparison says the usual time');
  assert.ok(!(await metricsAt(project('b'), reader.read, signal, NOW + 130_000)).includes('usually'), 'another project has no finished read, so no usual time');
});

// The page script in a stub document: `pages` are the answers of its fetches, each a map of part id to pending.
function runLive(src, start, pages) {
  const doc = new Map();
  const timers = [], fetched = [];
  const el = (id, pending) => ({ id, pending, getAttribute: () => null, hasAttribute: () => false, querySelectorAll: () => [], replaceWith(n) { doc.set(id, n); } });
  for (const [id, pending] of Object.entries(start)) doc.set(id, el(id, pending));
  const pendingParts = () => [...doc.values()].filter((e) => e.pending);
  const sandbox = {
    Date, Math,
    location: { href: '/p/a/metrics?days=14' },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); },
    fetch: async (url) => { fetched.push(url); const page = pages.shift(); return { ok: true, text: async () => page }; },
    DOMParser: class { parseFromString(page) { return { getElementById: (id) => (id in page ? el(id, page[id]) : null), querySelector: () => Object.values(page).some(Boolean) || null }; } },
    document: { getElementById: (id) => doc.get(id) ?? null, querySelectorAll: (sel) => (sel === '[data-pending]' ? pendingParts() : []), querySelector: (sel) => (sel === '[data-pending]' ? pendingParts()[0] ?? null : null), importNode: (n) => n },
  };
  vm.runInNewContext(src, sandbox);
  return { doc, timers, fetched };
}

test('the page script looks again every 5 seconds, replaces only the pending parts and stops once none is pending', async () => {
  const reader = oneByOne();
  const signal = new AbortController().signal;
  const a = project('a');
  await metricsAt(a, reader.read, signal);
  reader.release();
  await drain();
  const body = await metricsAt(a, reader.read, signal, NOW + MIN);
  const src = /<script id="metrics-live">([\s\S]*?)<\/script>/.exec(body)?.[1] ?? assert.fail('no page script');
  const live = runLive(src, { 'metrics-trend': true, 'metrics-compare': true, about: false }, [{ 'metrics-trend': true, 'metrics-compare': false, about: false }, { 'metrics-trend': false }]);
  const about = live.doc.get('about');
  assert.deepEqual(live.timers.map((x) => x.ms), [5000], 'the first look is 5 seconds after the page loads');
  live.timers.shift().fn();
  await drain();
  assert.deepEqual(live.fetched, ['/p/a/metrics?days=14'], 'it fetches the same address');
  assert.equal(live.doc.get('metrics-compare').pending, false, 'the comparison filled in');
  assert.equal(live.doc.get('metrics-trend').pending, true, 'the trend is still pending');
  assert.equal(live.doc.get('about'), about, 'a part that was not pending is left as it is');
  assert.deepEqual(live.timers.map((x) => x.ms), [5000], 'it looks again in 5 seconds');
  live.timers.shift().fn();
  await drain();
  assert.equal(live.doc.get('metrics-trend').pending, false, 'the trend filled in');
  assert.equal(live.fetched.length, 2);
  assert.deepEqual(live.timers, [], 'no part is pending, so it stops');
});

// DH-2885: a big project's report no longer holds a small one's, and a waiting place says what it waits for.
test('a small project shows its tile while the big project is still read', async () => {
  const signal = new AbortController().signal;
  const [big, small] = [project('big'), project('small')];
  const held = heldReader();
  const read = (p, args) => (p === big ? held.read(p, args) : Promise.resolve(report(args)));
  await metricsAt(big, read, signal);
  await metricsAt(small, read, signal);
  await drain();
  const body = await metricsAt(small, read, signal);
  assert.ok(!body.includes(NOTICE), 'the small project waits for nothing');
  assert.equal(tileValue(body, 'First-pass build rate'), '50%');
  assert.ok((await metricsAt(big, read, signal)).includes(NOTICE), 'the big one is still being read');
});

test('of four projects asked at once two are read at a time and the others say they wait their turn', async () => {
  const reader = heldReader();
  const signal = new AbortController().signal;
  const four = ['a', 'b', 'c', 'd'].map(project);
  for (const p of four) await metricsAt(p, reader.read, signal);
  await drain();
  assert.deepEqual(reader.calls, [['a', []], ['b', []]]);
  const says = [];
  for (const p of four) { const body = await metricsAt(p, reader.read, signal); says.push([body.includes(NOTICE), body.includes('The report waits its turn')]); }
  assert.deepEqual(says, [[true, false], [true, false], [false, true], [false, true]]);
  reader.release();
  await drain();
  assert.equal(reader.calls.length, 20);
  assert.equal(reader.max(), 2);
  assert.equal(reader.maxOfOne(), 1);
});

test('a running report says how much is read of all', async () => {
  const signal = new AbortController().signal;
  const a = project('a');
  let say;
  const read = (p, args, _signal, { progress } = {}) => { say = progress; return new Promise(() => {}); };
  await metricsAt(a, read, signal);
  await drain();
  say?.(1200, 27000, 'ledger changes');
  assert.match(await metricsAt(a, read, signal), /The report is being computed, 1200 of 27000 ledger changes read/);
  say?.(300, 645, 'runs');
  assert.match(await metricsAt(a, read, signal), /The report is being computed, 300 of 645 runs read/);
});

test('DH-2959: the comparison of all projects starts no reading before it is opened, and then has a row of each project', async () => {
  const reader = heldReader(), signal = new AbortController().signal, projects = [project('a'), project('b'), project('c')];
  const at = (query) => METRICS_VIEW.route({ project: projects[0], projects, parts: ['p', 'a', 'metrics'], query: new URLSearchParams(query), ctx: ctxAt(NOW), metrics: reader.read, signal });
  const closed = await at('');
  assert.match(closed, /<a [^>]*href="\/p\/a\/metrics\?projects=1[^"]*"[^>]*>(?:(?!<\/a>)[\s\S])*All projects side by side/, 'one press opens it');
  reader.release();
  await drain();
  assert.deepEqual([...new Set(reader.calls.map(([key]) => key))], ['a'], 'closed it reads no other project');
  await at('projects=1');
  await drain();
  assert.deepEqual([...new Set(reader.calls.map(([key]) => key))].sort(), ['a', 'b', 'c']);
  assert.deepEqual([reader.max() <= 2, reader.maxOfOne()], [true, 1], 'within the same bounds');
  const table = /<table[^>]*>(?:(?!<\/table>)[\s\S])*First-pass, 7 days[\s\S]*?<\/table>/.exec(await at('projects=1'))[0];
  const rows = [...table.slice(table.indexOf('</thead>')).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  assert.equal(rows.length, 3);
  for (const [i, key] of ['a', 'b', 'c'].entries()) assert.match(rows[i], new RegExp(`^${key}\\b.*50%.*\\$3`), key);
});

test('DH-2965: the comparison of all projects is a table that a phone shows whole, each figure with its name beside it', async () => {
  const signal = new AbortController().signal, projects = [project('a'), { ...project('b'), name: 'a-project-with-a-very-long-name-that-nobody-can-shorten' }];
  const read = async (p, args) => { if (p.key === 'b') throw new Error('unreadable in this test'); return report(args); };
  const drawn = () => METRICS_VIEW.route({ project: projects[0], projects, parts: ['p', 'a', 'metrics'], query: new URLSearchParams('projects=1'), ctx: ctxAt(NOW), metrics: read, signal });
  await drawn();
  await drain();
  const [, classes, body] = /<table class="([^"]*\bov-quality-table\b[^"]*)">[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/.exec(await drawn());
  assert.ok(classes.split(' ').includes('run-list'), `the style of the lists that need no push aside on a phone: ${classes}`);
  // That style hides the header row on a phone, so each figure says there what it is.
  const cells = [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, tr]) => [...tr.matchAll(/<td class="([^"]*)">([\s\S]*?)<\/td>/g)].map(([, cls, html]) => [cls.split(' ').includes('run-lead'), html.replace(/<[^>]*>/g, ''), /<span class="ov-label">([^<]*)<\/span>$/.exec(html)?.[1]]));
  assert.deepEqual(cells, [
    [[true, 'a', undefined], [false, '50% first-pass, 7 days', ' first-pass, 7 days'], [false, '$3.00 per task, 7 days', ' per task, 7 days']],
    [[true, projects[1].name, undefined], [false, 'Cannot read first-pass, 7 days', ' first-pass, 7 days'], [false, 'Cannot read per task, 7 days', ' per task, 7 days']],
  ]);
});
