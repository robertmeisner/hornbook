// DH-1233: the read-only Metrics view of hb ui. The `hb metrics --json` reader is injected with fixture reports, so no run
// journal, ledger walk or provider is read; the page itself is a real one over a real harness project, and the console is
// a fake child process. No network, no browser and no real Archon. DH-1258: the default report is read at page start, a
// pending read answers a self-refreshing notice, and each measure table shows five rows with a link to the whole table.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi } from './ui-page-helpers.mjs';
import { readMetrics } from '../src/ui-metrics.mjs';

const fixture = () => snapshot('ui-metrics', () => setup(1));

const OPUS = 'hornbook-task.review=claude/claude-opus-5-5 high';
const SONNET = 'hornbook-task.review=claude/claude-sonnet-5-5 medium';
const CATALOGUE = {
  'quality.first_pass_builds': { name: 'First-pass build rate', definition: 'Builds that passed review first time', unit: 'rate', source: 'runs.jsonl and referenced run-record.json files', observed: 'run' },
  'timing.suite.ms': { name: 'Check execution time', definition: 'Time the checks ran', unit: 'ms', source: 'timing.jsonl and checks.json', observed: 'run' },
  'step.usd': { name: 'USD by workflow step', definition: 'Cost of a step', unit: 'USD', source: 'run-record.json tokens.nodes', observed: 'step' },
  'flow.throughput': { name: 'Throughput', definition: 'Tasks finished', unit: 'tasks', source: 'pinned local ledger history', observed: 'task' },
  'reliability.incidents': { name: 'Run interruptions', definition: 'Interrupted runs', unit: 'incidents', source: 'runs.jsonl', observed: 'run' },
  'tools.calls': { name: 'Tool calls', definition: 'Tool calls', unit: 'calls', source: 'Archon event logs', observed: 'run' },
};
const row = (measureId, cohort, value, extra = {}) => ({ measureId, dimensions: {}, value, sampleSize: value === null ? 0 : 4, eligibleCount: 4, sourceCoverage: value === null ? 'unavailable' : 'complete', cohort, ...extra });
const step = (model, effort, cls) => ({ step: 'review', provider: 'claude', model, class: cls, effort });
const WINDOW = { current: ['2026-11-24T00:00:00.000Z', '2026-12-01T00:00:00.000Z'], previous: ['2026-11-17T00:00:00.000Z', '2026-11-24T00:00:00.000Z'] };

function reportOf({ current, previous }) {
  const win = (name, rows) => ({ since: WINDOW[name][0], until: WINDOW[name][1], rows });
  return {
    schemaVersion: 2, measures: CATALOGUE,
    projects: [{
      project: '/p', coverage: { journal: { status: 'readable', invalid: 0 }, ledger: { status: 'readable', commits: 9 } },
      cohorts: [
        { key: OPUS, workflow: 'hornbook-task', steps: [step('claude-opus-5-5', 'high', 'frontier')] },
        { key: SONNET, workflow: 'hornbook-task', steps: [step('claude-sonnet-5-5', 'medium', 'mid')] },
      ],
      cohortChange: { onlyCurrent: [], onlyPrevious: [] },
      current: win('current', current), previous: win('previous', previous),
    }],
  };
}

const column = (name, base) => ({
  column: name, cohorts: [name], runs: 5, tasks: ['DH-1', 'DH-2'],
  firstPass: { value: base, sampleSize: 5 }, reviewRounds: { value: 2, sampleSize: 5 }, blockerFindings: { value: 3, sampleSize: 2 }, rework: { value: null, sampleSize: 2 },
  usd: { step: { value: 1.25 + base, sampleSize: 5 }, run: { value: 9.5, sampleSize: 5 } },
  tokens: { step: { input: { value: 1000, sampleSize: 5 }, cacheRead: { value: 400, sampleSize: 5 }, output: { value: 80, sampleSize: 5 } }, run: { input: { value: 5000, sampleSize: 5 }, cacheRead: { value: 2000, sampleSize: 5 }, output: { value: 600, sampleSize: 5 } } },
  wallMs: { value: 120000 + base * 1000, sampleSize: 5 },
});
const viewOf = (view, columns, extra = {}) => ({ schemaVersion: 2, crossCohort: true, view, step: 'hornbook-task.review', ...extra,
  projects: [{ project: '/p', coverage: {}, since: WINDOW.current[0], until: WINDOW.current[1], columns, excluded: { unknownRuns: 1, outsideRuns: 2, unknownTasks: 0, mixedTasks: 3 } }] });

// A reader that records its calls and answers from a function of the arguments.
function fakeReader(answer) {
  const calls = [];
  const read = async (project, args) => { calls.push(args); return answer(args); };
  return { calls, read };
}

async function withPage(t, reader, body) {
  const box = boxFor('metrics');
  const dir = install(fixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const done = startUi(t, [dir], optionsFor(box, out, { signals, extra: { metrics: reader.read } }));
  const url = await pageUrl(out);
  try { await body({ at: (rest) => new URL(rest, url).toString(), signals, done }); } finally { signals.emit('SIGINT'); await done; }
}

const fetchPage = async (url) => { const res = await fetch(url); return { status: res.status, body: await res.text() }; };
const NOTICE = 'The report is being computed';
// Requests the address again until its read has settled and the page no longer answers the notice.
async function ready(url) {
  for (let i = 0; i < 200; i++) {
    const page = await fetchPage(url);
    if (!page.body.includes(NOTICE)) return page;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${url} still answers the notice`);
}
// A reader whose answer waits until the test releases it.
function heldReader(answer) {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const read = async (project, args, signal) => { calls.push({ args, signal }); await gate; return answer(args); };
  return { calls, read, release: () => release() };
}
const section = (body, key) => {
  const at = body.indexOf(`<section class="cohort" data-cohort="${key}"`);
  assert.ok(at >= 0, `the view has a section for cohort ${key}`);
  return body.slice(at, body.indexOf('</section>', at));
};
const rowOf = (html, name) => {
  const at = html.indexOf(name);
  assert.ok(at >= 0, `the table has a row for ${name}`);
  const start = html.lastIndexOf('<tr>', at);
  return html.slice(start, html.indexOf('</tr>', at));
};

test('cohort case: each measure is shown per model cohort and no pooled total is presented as a cohort', async (t) => {
  const reader = fakeReader(() => reportOf({
    current: [row('quality.first_pass_builds', OPUS, 0.5), row('quality.first_pass_builds', SONNET, 0.25), row('step.usd', OPUS, 12.5, { dimensions: { workflow: 'hornbook-task', node: 'review' } }), row('timing.suite.ms', 'none', 61000), row('tools.calls', OPUS, 99)],
    previous: [row('quality.first_pass_builds', OPUS, 0.75), row('quality.first_pass_builds', SONNET, 0.4)],
  }));
  await withPage(t, reader, async ({ at }) => {
    const { status, body } = await fetchPage(at('/p/shop/metrics'));
    assert.equal(status, 200);
    assert.match(body, /<h1>Metrics<\/h1>/);
    const opus = section(body, OPUS);
    const sonnet = section(body, SONNET);
    assert.match(opus, /claude\/claude-opus-5-5/);
    assert.match(opus, /effort high/);
    assert.match(opus, />frontier</);
    assert.match(sonnet, /claude\/claude-sonnet-5-5/);
    assert.match(sonnet, />mid</);
    assert.match(rowOf(opus, 'First-pass build rate'), /<strong>0\.5<\/strong>/);
    assert.match(rowOf(sonnet, 'First-pass build rate'), /<strong>0\.25<\/strong>/);
    assert.ok(!rowOf(sonnet, 'First-pass build rate').includes('<strong>0.5</strong>'), 'a cohort row never carries another cohort value');
    assert.ok(!body.includes('<strong>0.375</strong>'), 'no value pooled across the two cohorts is shown');
    const none = section(body, 'none');
    assert.match(none, /No model cohort/);
    assert.match(none, /not a total of the cohorts/);
    assert.match(rowOf(none, 'Check execution time'), /<strong>61000<\/strong> <span class="unit">ms<\/span>/);
    assert.ok(!/<h2>(Total|All cohorts|Pooled)/i.test(body), 'no heading presents a total as a cohort');
    assert.match(rowOf(opus, 'USD by workflow step'), /workflow hornbook-task, node review/);
    assert.ok(!body.includes('Tool calls'), 'tool-call measures stay in hb metrics');
    assert.match(body, /runs\.jsonl and referenced run-record\.json files/, 'each measure names its source');
    assert.match(body, /<h3>Quality<\/h3>[\s\S]*<h3>Cost<\/h3>/);
    assert.match(body, /<h3>Test time<\/h3>/);
  });
  assert.deepEqual(reader.calls, [[]], 'the default read asks the command for its default period, once');
});

test('period case: the current and previous windows sit side by side, named by their UTC bounds, and the address picks the period', async (t) => {
  const reader = fakeReader(() => reportOf({
    current: [row('quality.first_pass_builds', OPUS, 0.5), row('step.usd', OPUS, 12.5)],
    previous: [row('quality.first_pass_builds', OPUS, 0.75)],
  }));
  await withPage(t, reader, async ({ at }) => {
    const cold = await fetchPage(at('/p/shop/metrics?since=2026-11-24&until=2026-12-01'));
    assert.match(cold.body, new RegExp(NOTICE), 'a period not read yet answers the notice first');
    const { body } = await ready(at('/p/shop/metrics?since=2026-11-24&until=2026-12-01'));
    assert.match(body, /Current period<\/span><span class="period-range">2026-11-24T00:00:00\.000Z to 2026-12-01T00:00:00\.000Z</);
    assert.match(body, /Previous period<\/span><span class="period-range">2026-11-17T00:00:00\.000Z to 2026-11-24T00:00:00\.000Z</);
    const first = rowOf(section(body, OPUS), 'First-pass build rate');
    const cells = [...first.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    assert.match(cells[1], /<strong>0\.5<\/strong>/, 'the current window value matches the fixture');
    assert.match(cells[2], /<strong>0\.75<\/strong>/, 'the previous window value matches the fixture');
    assert.match(body, /<th>Current<\/th><th>Previous<\/th>/);
    assert.deepEqual(reader.calls.at(-1), ['--since', '2026-11-24', '--until', '2026-12-01']);
    const bad = await fetchPage(at('/p/shop/metrics?since=yesterday'));
    assert.match(bad.body, /<strong>Not shown:<\/strong> since must be a UTC date/);
    assert.equal(reader.calls.length, 2, 'the start read and the period read; a malformed period never reaches the command');
  });
});

test('ladder case: the effort, class and provider views are separate and labelled, with quality beside cost and time', async (t) => {
  const reader = fakeReader((args) => {
    if (!args.includes('--view')) return reportOf({ current: [], previous: [] });
    const view = args[1];
    if (view === 'effort-ladder') return viewOf(view, [column('effort high', 0.5), column('effort low', 0.25)], { model: args[args.indexOf('--model') + 1] });
    if (view === 'class-ladder') return viewOf(view, [column('class frontier', 0.5), column('class mid', 0.25)]);
    return viewOf(view, [column('claude/claude-opus-5-5 high', 0.5)], { class: args[args.indexOf('--class') + 1] });
  });
  await withPage(t, reader, async ({ at }) => {
    const main = await fetchPage(at('/p/shop/metrics'));
    for (const tail of ['/p/shop/metrics/effort-ladder', '/p/shop/metrics/class-ladder', '/p/shop/metrics/provider']) assert.ok(main.body.includes(`href="${tail}"`), `the Metrics view links ${tail}`);
    assert.ok(!main.body.includes('Cross-cohort comparison'), 'the default view carries no cross-cohort comparison');
    for (const [tail, label, call] of [
      ['effort-ladder', 'Effort ladder', ['--view', 'effort-ladder', '--step', 'hornbook-task.review', '--model', 'claude/claude-opus-5-5']],
      ['class-ladder', 'Class ladder', ['--view', 'class-ladder', '--step', 'hornbook-task.review']],
      ['provider', 'Provider within a class', ['--view', 'provider', '--step', 'hornbook-task.review', '--class', 'frontier']],
    ]) {
      const { status, body } = await fetchPage(at(`/p/shop/metrics/${tail}`));
      assert.equal(status, 200);
      assert.match(body, new RegExp(`<h1>Metrics: ${label}</h1>`));
      assert.match(body, /<strong>Cross-cohort comparison\.<\/strong>/, 'the view is labelled as a deliberate cross-cohort comparison');
      assert.match(body, /different model setups, set side by side on purpose/);
      assert.deepEqual(reader.calls.at(-1), call, `${tail} reads its own view with the default selection`);
      assert.match(body, /<th colspan="4">Quality<\/th><th colspan="4">Cost<\/th><th>Time<\/th>/, 'quality sits beside cost and time');
      for (const head of ['First-pass build rate', 'Median review rounds', 'Blocker findings', 'Rework', 'Step USD', 'Run USD', 'Step tokens', 'Run tokens', 'Median run wall time']) assert.ok(body.includes(`<th>${head}</th>`), `${tail} shows ${head}`);
      assert.match(body, /<strong>0\.5<\/strong> <span class="unit">rate<\/span>/);
      assert.match(body, /<strong>1\.75<\/strong> <span class="unit">USD<\/span>/, 'step USD is as the report gives it');
      assert.match(body, /input <strong>1000<\/strong> <span class="unit"><\/span> <span class="meta">sample 5<\/span>/);
      assert.match(body, /<strong>120500<\/strong> <span class="unit">ms<\/span>/);
      assert.match(body, /<span class="gap">missing<\/span> <span class="meta">sample 2<\/span>/, 'a value the report leaves null is named missing');
      assert.match(body, /1 unknown runs, 0 unknown tasks, 3 mixed tasks and 2 runs outside the selection/);
      assert.match(body, /from runs\.jsonl, each run-record\.json and the pinned ledger/);
    }
    const chosen = await fetchPage(at('/p/shop/metrics/provider?step=hornbook-task.review&class=frontier'));
    assert.match(chosen.body, /in class frontier/);
  });
});

test('the step selector offers the steps and models of the report, and a chosen step is read', async (t) => {
  const cohorts = reportOf({ current: [], previous: [] });
  cohorts.projects[0].cohorts.push({ key: 'x', workflow: 'hornbook-groom', steps: [{ step: 'draft', provider: 'codex', model: 'gpt-6.2-sol', class: 'frontier', effort: 'low' }] });
  const reader = fakeReader((args) => (args.includes('--view') ? viewOf('effort-ladder', [column('effort low', 0.5)]) : cohorts));
  await withPage(t, reader, async ({ at }) => {
    const { body } = await fetchPage(at('/p/shop/metrics/effort-ladder?step=hornbook-groom.draft'));
    assert.deepEqual(reader.calls.at(-1), ['--view', 'effort-ladder', '--step', 'hornbook-groom.draft', '--model', 'codex/gpt-6.2-sol']);
    for (const step of ['hornbook-groom.draft', 'hornbook-task.review']) assert.ok(body.includes(`>${step}</a>`), `the selector offers ${step}`);
    assert.match(body, /href="\/p\/shop\/metrics\/effort-ladder\?step=hornbook-groom\.draft&amp;model=codex%2Fgpt-6\.2-sol" class="on"/);
  });
});

test('missing case: a measure absent or null in one window is named missing with its coverage, never zero', async (t) => {
  const reader = fakeReader(() => reportOf({
    current: [row('quality.first_pass_builds', OPUS, null, { sourceCoverage: 'partial', eligibleCount: 6 }), row('reliability.incidents', OPUS, 0)],
    previous: [row('quality.first_pass_builds', OPUS, 0.75), row('flow.throughput', OPUS, 3)],
  }));
  await withPage(t, reader, async ({ at }) => {
    const { body } = await fetchPage(at('/p/shop/metrics'));
    const opus = section(body, OPUS);
    const cells = (name) => [...rowOf(opus, name).matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    const [, nullNow, thereBefore] = cells('First-pass build rate');
    assert.match(nullNow, /<span class="gap">missing<\/span> <span class="meta">coverage partial, sample 0 of 6<\/span>/, 'a null value is named missing with its coverage and sample');
    assert.ok(!/<strong>/.test(nullNow), 'a missing value is not shown as a number');
    assert.match(thereBefore, /<strong>0\.75<\/strong>/);
    const [, absentNow, throughputBefore] = cells('Throughput');
    assert.match(absentNow, /<span class="gap">missing<\/span> <span class="meta">this window reports no row for it<\/span>/, 'a row absent from one window is named missing');
    assert.match(throughputBefore, /<strong>3<\/strong>/);
    assert.match(cells('Run interruptions')[1], /<strong>0<\/strong>/, 'a zero the report gives is shown as the zero it is');
    assert.match(cells('Run interruptions')[2], /<span class="gap">missing<\/span>/);
  });
});

test('the Metrics address renders for the selected project, escapes the report, names a failed read once and keeps one read per address', async (t) => {
  let fail = true;
  const evil = '<b>evil</b>';
  const reader = fakeReader(() => {
    if (fail) { fail = false; throw new Error('hb: no journal\nhb metrics exploded'); }
    const report = reportOf({ current: [row('quality.first_pass_builds', evil, 0.5)], previous: [] });
    report.projects[0].cohorts.push({ key: evil, workflow: 'w', steps: [{ step: 's', provider: '<i>p</i>', model: 'm', class: 'mid', effort: null }] });
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const first = await fetchPage(at('/p/shop/metrics'));
    assert.equal(first.status, 200);
    assert.match(first.body, /<strong>Not shown:<\/strong> hb metrics could not be read: hb metrics exploded/);
    assert.match(first.body, /href="\/p\/shop\/metrics" class="on"/, 'the shell navigation marks Metrics');
    const retry = await fetchPage(at('/p/shop/metrics'));
    assert.ok(retry.body.includes(NOTICE) && !retry.body.includes('could not be read'), 'a failure is named once; the next request reads again');
    const second = await ready(at('/p/shop/metrics'));
    assert.ok(!second.body.includes('<b>evil</b>') && !second.body.includes('<i>p</i>'), 'report text is escaped');
    assert.match(second.body, /&lt;b&gt;evil&lt;\/b&gt;/);
    await fetchPage(at('/p/shop/metrics'));
    assert.equal(reader.calls.length, 2, 'the failed start read is retried once and the good one is kept');
    assert.equal((await fetchPage(at('/p/shop/metrics/nonsense'))).status, 404);
    assert.equal((await fetch(at('/p/shop/metrics'), { method: 'POST' })).status, 405, 'the page offers no action');
  });
});

// DH-1319: the Metrics lead is a one-line purpose; the stable link and the notes on the period sit in a details toggle.
test('the Metrics lead keeps the stable link and the period notes inside a details toggle', async (t) => {
  const reader = fakeReader(() => reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] }));
  await withPage(t, reader, async ({ at }) => {
    const main = (await ready(at('/p/shop/metrics'))).body.match(/<main class="main">([\s\S]*)<\/main>/)[1];
    const shown = main.replace(/<details[\s\S]*?<\/details>/g, '');
    assert.ok(!shown.includes('Stable link:') && !shown.includes('read when this page started'), `the lead shows neither: ${shown.slice(0, 600)}`);
    assert.match(shown, /<p class="lead">[^<]*<\/p>/, 'a one-line purpose leads');
    const toggle = main.match(/<details[\s\S]*?<\/details>/)?.[0] ?? '';
    assert.ok(toggle.includes('Stable link: <a class="stable-link" href="/p/shop/metrics">'), `the stable link is in the toggle: ${toggle}`);
    assert.ok(toggle.includes('?since='), 'the period notes are in the toggle');
  });
});

// 1,999 Cost rows split by node and one whole-cohort row, given last, in one cohort; one row in another cohort.
const bigReport = () => reportOf({
  current: [
    ...Array.from({ length: 1999 }, (_, n) => row('step.usd', OPUS, n, { dimensions: { workflow: 'hornbook-task', node: `node-${String(n).padStart(4, '0')}` } })),
    row('step.usd', OPUS, 77.5),
    row('quality.first_pass_builds', SONNET, 0.25),
  ],
  previous: [],
});

test('a long table shows five rows, whole-cohort first, says how many it holds and links the whole table', async (t) => {
  const reader = fakeReader(bigReport);
  await withPage(t, reader, async ({ at }) => {
    const { status, body } = await ready(at('/p/shop/metrics'));
    assert.equal(status, 200);
    assert.ok(Buffer.byteLength(body) <= 300_000, `the page is at most 300 KB, not ${Buffer.byteLength(body)} bytes`);
    const opus = section(body, OPUS);
    const rows = [...opus.matchAll(/<tr><th scope="row">[\s\S]*?<\/tr>/g)].map((m) => m[0]);
    assert.equal(rows.length, 5, 'the table shows five of its rows');
    assert.match(rows[0], /<td>whole cohort<\/td><td><strong>77\.5<\/strong>/, 'the whole-cohort row comes first');
    assert.match(rows[1], /node node-0000/, 'the rest follow in report order');
    assert.match(opus, /showing 5 of 2000/);
    assert.match(opus, /<a href="\/p\/shop\/metrics\?cohort=[^"]+&amp;group=Cost">/);
  });
});

test('the whole-table link keeps the period and shows every row of that one table and no other cohort table', async (t) => {
  const reader = fakeReader(bigReport);
  await withPage(t, reader, async ({ at }) => {
    const { body } = await ready(at('/p/shop/metrics?since=2026-11-24&until=2026-12-01'));
    const href = section(body, OPUS).match(/showing 5 of 2000 · <a href="([^"]+)"/)?.[1].replaceAll('&amp;', '&');
    assert.ok(href, 'the table links its whole table');
    const link = new URL(href, at('/'));
    assert.equal(link.searchParams.get('since'), '2026-11-24');
    assert.equal(link.searchParams.get('until'), '2026-12-01');
    assert.equal(link.searchParams.get('cohort'), OPUS);
    assert.equal(link.searchParams.get('group'), 'Cost');
    const full = await ready(link.toString());
    assert.equal(full.status, 200);
    assert.equal([...full.body.matchAll(/<tr><th scope="row">/g)].length, 2000, 'the whole table shows all 2,000 rows');
    assert.ok(!full.body.includes(`data-cohort="${SONNET}"`), 'no other cohort table is shown');
    assert.ok(!full.body.includes('showing 5 of'), 'the whole table is not cut');
    assert.deepEqual(reader.calls, [[], ['--since', '2026-11-24', '--until', '2026-12-01']], 'the whole table reuses the period read');
  });
});

test('starting the page reads the default report once, and the first request shares that read', async (t) => {
  const reader = fakeReader(() => reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] }));
  await withPage(t, reader, async ({ at }) => {
    assert.deepEqual(reader.calls, [[]], 'the page read the default address when it started');
    const { body } = await ready(at('/p/shop/metrics'));
    assert.match(rowOf(section(body, OPUS), 'First-pass build rate'), /<strong>0\.5<\/strong>/);
    assert.deepEqual(reader.calls, [[]], 'the first request made no second read');
  });
});

test('a request while the read is pending answers at once with a self-refreshing notice, then the report', async (t) => {
  const reader = heldReader(() => reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] }));
  await withPage(t, reader, async ({ at }) => {
    const waiting = await fetchPage(at('/p/shop/metrics'));
    assert.equal(waiting.status, 200);
    assert.match(waiting.body, new RegExp(NOTICE));
    assert.match(waiting.body, /<meta http-equiv="refresh" content="5">/);
    assert.ok(!waiting.body.includes('data-cohort='), 'no report is shown yet');
    reader.release();
    const { body } = await ready(at('/p/shop/metrics'));
    assert.match(rowOf(section(body, OPUS), 'First-pass build rate'), /<strong>0\.5<\/strong>/);
    assert.equal(reader.calls.length, 1);
  });
});

test('a reader that fails at start leaves the page serving, and the page aborts its reads when it stops', async (t) => {
  let n = 0;
  const handed = [];
  const read = (project, args, signal) => {
    handed.push(signal);
    if (n++ === 0) throw new Error('hb metrics refused at start');
    return reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] });
  };
  await withPage(t, { read }, async ({ at, signals, done }) => {
    assert.equal((await fetchPage(at('/p/shop/backlog'))).status, 200, 'the page started and serves');
    assert.match((await fetchPage(at('/p/shop/metrics'))).body, /could not be read: hb metrics refused at start/);
    await ready(at('/p/shop/metrics'));
    assert.equal(handed.length, 2);
    assert.ok(handed.every((s) => s instanceof AbortSignal && !s.aborted), 'each read gets the page signal, live while it serves');
    signals.emit('SIGTERM');
    await done;
    assert.ok(handed.every((s) => s.aborted), 'the page aborts the signal it handed its reads when it stops');
  });
});

test('the default reader runs hb metrics --json for the project checkout and names a refusal', async () => {
  const dir = install(fixture(), { name: 'shop' });
  const report = await readMetrics({ dir }, ['--since', '2026-11-24', '--until', '2026-12-01']);
  assert.equal(report.schemaVersion, 2);
  assert.equal(report.projects[0].current.since, '2026-11-24T00:00:00.000Z');
  assert.ok(report.projects[0].previous.rows.every((r) => r.cohort !== undefined), 'rows come tagged by cohort');
  await assert.rejects(readMetrics({ dir }, ['--since', '2026-02-31']), /--since must be a UTC date/);
  await assert.rejects(readMetrics({ dir }, [], AbortSignal.abort()), { name: 'AbortError' }, 'an aborted signal ends the child');
});
