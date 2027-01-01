// DH-1233: the read-only Metrics view of hb ui. The `hb metrics --json` reader is injected with fixture reports, so no run
// journal, ledger walk or provider is read; the page itself is a real one over a real harness project, and the console is
// a fake child process. No network, no browser and no real Archon. DH-1258: the default report is read at page start, a
// pending read answers a notice that fills in place (DH-1748), and each measure table shows five rows with a link to the whole table.
// DH-1264: the page opens with a dashboard of one cohort, whose model comparison has a read of its own. DH-1474: a request
// answers from the kept reads of the default report, the comparison and the three trend reports. DH-1571: the page start
// reads nothing; the first request that needs a report reads it (test/ui-metrics-demand.test.mjs covers the queue).
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi } from './ui-page-helpers.mjs';
import { flowCatalogue } from '../src/metrics-flow.mjs';
import { statePath } from '../src/names.mjs';
import { METRICS_VIEW, overviewHeadline, overviewTrend, readMetrics } from '../src/ui-metrics.mjs';

const fixture = () => snapshot('ui-metrics', () => setup(1));

const OPUS = 'hornbook-task.review=claude/claude-opus-5-5 high';
const SONNET = 'hornbook-task.review=claude/claude-sonnet-5-5 medium';
const CATALOGUE = {
  'quality.first_pass_builds': { name: 'First-pass build rate', definition: 'Builds that passed review first time', unit: 'rate', source: 'runs.jsonl and referenced run-record.json files', observed: 'run' },
  'timing.suite.ms': { name: 'Check execution time', definition: 'Time the checks ran', unit: 'ms', source: 'timing.jsonl and checks.json', observed: 'run' },
  'step.tokens': { name: 'Step tokens', unit: 'tokens', source: 'run-record.json', definition: 'Tokens per step' },
  'step.usd': { name: 'USD by workflow step', definition: 'Cost of a step', unit: 'USD', source: 'run-record.json tokens.nodes', observed: 'step' },
  'flow.throughput': { name: 'Throughput', definition: 'Tasks finished', unit: 'tasks', source: 'pinned local ledger history', observed: 'task' },
  'flow.stage_time': { name: 'Time by stage', definition: 'Time in a stage', unit: 'ms', source: 'pinned local ledger history', observed: 'task' },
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
  wallMs: { value: 120000, sampleSize: 5 },
});
const viewOf = (view, columns, extra = {}) => ({ schemaVersion: 2, crossCohort: true, view, step: 'hornbook-task.review', ...extra,
  projects: [{ project: '/p', coverage: {}, since: WINDOW.current[0], until: WINDOW.current[1], columns, excluded: { unknownRuns: 1, outsideRuns: 2, unknownTasks: 0, mixedTasks: 3 } }] });

// A reader that records its calls and answers from a function of the arguments.
function fakeReader(answer) {
  const calls = [];
  const read = async (project, args) => { calls.push(args); return answer(args); };
  return { calls, read };
}

async function withPage(t, reader, body, extra = {}) {
  const box = boxFor('metrics');
  const dir = install(fixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const done = startUi(t, [dir], optionsFor(box, out, { signals, extra: { metrics: reader.read, ...extra } }));
  const url = await pageUrl(out);
  try { await body({ at: (rest) => new URL(rest, url).toString(), signals, done }); } finally { signals.emit('SIGINT'); await done; }
}

const fetchPage = async (url) => { const res = await fetch(url); return { status: res.status, body: await res.text() }; };
const NOTICE = 'The report is being computed';
// The read of the dashboard's model comparison: the provider view of the build's implement step in the frontier class.
const COMPARE = ['--view', 'provider', '--step', 'hornbook-task.implement', '--class', 'frontier'];
// DH-1431: the dashboard's three trend reads. With `now` on 2026-12-01, tomorrow's UTC date T is 2026-12-02 and the reads
// are T-7..T, T-21..T-14 and T-35..T-28.
const FIXED = { now: () => new Date('2026-12-01T15:00:00Z') };
const TREND = [['--since', '2026-11-25', '--until', '2026-12-02'], ['--since', '2026-11-11', '--until', '2026-11-18'], ['--since', '2026-10-28', '--until', '2026-11-04']];
// Requests the address again until its read has settled and the page no longer answers the notice.
async function ready(url) {
  for (let i = 0; i < 200; i++) {
    const page = await fetchPage(url);
    if (!page.body.includes(NOTICE) && !page.body.includes('The report waits its turn')) return page;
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
    current: [row('quality.first_pass_builds', OPUS, 0.5), row('quality.first_pass_builds', SONNET, 0.25), row('step.usd', OPUS, 1.25, { dimensions: { workflow: 'hornbook-task', node: 'review' } }), row('timing.suite.ms', 'none', 61000), row('tools.calls', OPUS, 99), row('step.tokens', OPUS, 1000)],
    previous: [row('quality.first_pass_builds', OPUS, 0.75), row('quality.first_pass_builds', SONNET, 0.4)],
  }));
  await withPage(t, reader, async ({ at }) => {
    const { status, body } = await ready(at('/p/shop/metrics'));
    assert.equal(status, 200);
    assert.match(body, /<h1>Metrics<\/h1>/);
    // DH-1390: the fold holds one cohort at a time, so each cohort is read at its own address.
    const opus = section(body, OPUS);
    const sonnet = section((await fetchPage(at(`/p/shop/metrics?cohort=${encodeURIComponent(SONNET)}`))).body, SONNET);
    assert.match(opus, /claude\/claude-opus-5-5/);
    assert.match(opus, /effort high/);
    assert.match(opus, />frontier</);
    assert.match(sonnet, /claude\/claude-sonnet-5-5/);
    assert.match(sonnet, />mid</);
    assert.match(rowOf(opus, 'First-pass build rate'), /<strong title="0\.5 rate">50%<\/strong>/);
    assert.match(rowOf(sonnet, 'First-pass build rate'), /<strong title="0\.25 rate">25%<\/strong>/);
    assert.ok(!rowOf(sonnet, 'First-pass build rate').includes('title="0.5 rate"'), 'a cohort row never carries another cohort value');
    assert.ok(!body.includes('title="0.375 rate"'), 'no value pooled across the two cohorts is shown');
    const noneBody = (await fetchPage(at('/p/shop/metrics?cohort=none'))).body;
    const none = section(noneBody, 'none');
    assert.match(none, /No model cohort/);
    assert.match(none, /not a total of the cohorts/);
    assert.match(rowOf(none, 'Check execution time'), /<strong title="61000 ms">1 min 01 s<\/strong> <span class="meta">/);
    assert.ok(!/<h2>(Total|All cohorts|Pooled)/i.test(body), 'no heading presents a total as a cohort');
    assert.match(rowOf(opus, 'USD by workflow step'), /<strong title="1\.25 USD">\$1\.25<\/strong>/);
    assert.match(rowOf(opus, 'Step tokens'), /<strong title="1000 tokens">1\.0k<\/strong>/);
    assert.match(rowOf(opus, 'USD by workflow step'), /workflow hornbook-task, node review/);
    assert.ok(!body.includes('Tool calls'), 'tool-call measures stay in hb metrics');
    assert.match(body, /runs\.jsonl and referenced run-record\.json files/, 'each measure names its source');
    assert.match(body, /<h3>Quality<\/h3>[\s\S]*<h3>Cost<\/h3>/);
    assert.match(none, /<h3>Test time<\/h3>/);
  }, FIXED);
  assert.deepEqual(reader.calls, [[], COMPARE, ...TREND], 'the default read asks the command for its default period, once; the first request also read the comparison and the trend');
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
    assert.match(first, /<td data-label="Current">.*<td data-label="Previous">/);
    assert.match(body, /@media \(max-width:760px\)\{\s*\.cohort table\.metrics\{display:block;min-width:0\}[^@]*?\.cohort table\.metrics tbody tr\{display:grid;grid-template-columns:minmax\(0,1fr\)/);
    assert.match(body, /\.cohort table\.metrics td\[data-label\]::before\{content:attr\(data-label\)/);
    const cells = [...first.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    assert.match(cells[1], /<strong title="0\.5 rate">50%<\/strong>/, 'the current window value matches the fixture');
    assert.match(cells[2], /<strong title="0\.75 rate">75%<\/strong>/, 'the previous window value matches the fixture');
    assert.match(body, /<th>Current<\/th><th>Previous<\/th>/);
    const bad = await fetchPage(at('/p/shop/metrics?since=yesterday'));
    assert.match(bad.body, /<strong>Not shown:<\/strong> since must be a UTC date/);
    const period = ['--since', '2026-11-24', '--until', '2026-12-01'];
    assert.deepEqual(reader.calls, [period, [...COMPARE, ...period], ...TREND],
      'the period is read first, then its comparison and the trend; a malformed period never reaches the command');
  }, FIXED);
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
    const main = await ready(at('/p/shop/metrics'));
    for (const tail of ['/p/shop/metrics/effort-ladder', '/p/shop/metrics/class-ladder', '/p/shop/metrics/provider']) assert.ok(main.body.includes(`href="${tail}"`), `the Metrics view links ${tail}`);
    assert.ok(!main.body.includes('Cross-cohort comparison'), 'the default view carries no cross-cohort comparison');
    for (const [tail, label, call] of [
      ['effort-ladder', 'Effort ladder', ['--view', 'effort-ladder', '--step', 'hornbook-task.review', '--model', 'claude/claude-opus-5-5']],
      ['class-ladder', 'Class ladder', ['--view', 'class-ladder', '--step', 'hornbook-task.review']],
      ['provider', 'Provider within a class', ['--view', 'provider', '--step', 'hornbook-task.review', '--class', 'frontier']],
    ]) {
      const { status, body } = await ready(at(`/p/shop/metrics/${tail}`));
      assert.equal(status, 200);
      assert.match(body, new RegExp(`<h1>Metrics: ${label}</h1>`));
      assert.match(body, /<strong>Cross-cohort comparison\.<\/strong>/, 'the view is labelled as a deliberate cross-cohort comparison');
      assert.match(body, /different model setups, set side by side on purpose/);
      assert.deepEqual(reader.calls.at(-1), call, `${tail} reads its own view with the default selection`);
      assert.match(body, /<th colspan="4">Quality<\/th><th colspan="4">Cost<\/th><th>Time<\/th>/, 'quality sits beside cost and time');
      for (const head of ['First-pass build rate', 'Median review rounds', 'Blocker findings', 'Rework', 'Step USD', 'Run USD', 'Step tokens', 'Run tokens', 'Median run wall time']) assert.ok(body.includes(`<th>${head}</th>`), `${tail} shows ${head}`);
      assert.match(body, /<strong>50%<\/strong> <span class="meta">/);
      assert.match(body, /<strong>\$1\.75<\/strong> <span class="meta">/, 'step USD reads as dollars with cents (DH-1808)');
      assert.match(body, /input <strong><span title="1,000 tokens">1\.0k<\/span><\/strong> <span class="meta">sample 5<\/span>/);
      assert.match(body, /<strong>2 min 00 s<\/strong> <span class="meta">/);
      assert.match(body, /<span class="gap">missing<\/span> <span class="meta">sample 2<\/span>/, 'a value the report leaves null is named missing');
      assert.match(body, /1 unknown run, 0 unknown tasks, 3 mixed tasks and 2 runs outside the selection/);
      assert.match(body, /from runs\.jsonl, each run-record\.json and the pinned ledger/);
    }
    const chosen = await ready(at('/p/shop/metrics/provider?step=hornbook-task.review&class=frontier'));
    assert.match(chosen.body, /in class frontier/);
  });
});

test('the step selector offers the steps and models of the report, and a chosen step is read', async (t) => {
  const cohorts = reportOf({ current: [], previous: [] });
  cohorts.projects[0].cohorts.push({ key: 'x', workflow: 'hornbook-groom', steps: [{ step: 'draft', provider: 'codex', model: 'gpt-6.2-sol', class: 'frontier', effort: 'low' }] });
  const reader = fakeReader((args) => (args.includes('--view') ? viewOf('effort-ladder', [column('effort low', 0.5)]) : cohorts));
  await withPage(t, reader, async ({ at }) => {
    const { body } = await ready(at('/p/shop/metrics/effort-ladder?step=hornbook-groom.draft'));
    assert.deepEqual(reader.calls.at(-1), ['--view', 'effort-ladder', '--step', 'hornbook-groom.draft', '--model', 'codex/gpt-6.2-sol']);
    for (const step of ['hornbook-groom.draft', 'hornbook-task.review']) assert.ok(body.includes(`>${step}</a>`), `the selector offers ${step}`);
    assert.match(body, /href="\/p\/shop\/metrics\/effort-ladder\?step=hornbook-groom\.draft&amp;model=codex%2Fgpt-6\.2-sol" class="on"/);
  });
});

test('missing case: a measure absent or null in one window is named missing with its coverage, never zero', async (t) => {
  const reader = fakeReader(() => reportOf({
    current: [row('quality.first_pass_builds', OPUS, null, { sourceCoverage: 'partial', eligibleCount: 6 }), row('reliability.incidents', OPUS, 0),
      row('flow.stage_time', OPUS, 60000, { dimensions: { stage: 'VERIFY', release: '<b>1</b>' } })],
    previous: [row('quality.first_pass_builds', OPUS, 0.75), row('flow.throughput', OPUS, 3)],
  }));
  await withPage(t, reader, async ({ at }) => {
    const { body } = await ready(at('/p/shop/metrics'));
    const opus = section(body, OPUS);
    const cells = (name) => [...rowOf(opus, name).matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    // DH-3182: a stage by its plain name, and its own name on pointing and for a screen reader.
    assert.equal(cells('Time by stage')[0], 'stage <span class="stage-name" title="VERIFY">Waiting to land<span class="sr-only"> (VERIFY)</span></span>, release &lt;b&gt;1&lt;/b&gt;');
    const [, nullNow, thereBefore] = cells('First-pass build rate');
    assert.match(nullNow, /<span class="gap">missing<\/span> <span class="meta">coverage partial, sample 0 of 6<\/span>/, 'a null value is named missing with its coverage and sample');
    assert.ok(!/<strong\b/.test(nullNow), 'a missing value is not shown as a number');
    assert.match(thereBefore, /<strong title="0\.75 rate">75%<\/strong>/);
    const [, absentNow, throughputBefore] = cells('Throughput');
    assert.match(absentNow, /<span class="gap">missing<\/span> <span class="meta">this window reports no row for it<\/span>/, 'a row absent from one window is named missing');
    assert.match(throughputBefore, /<strong>3<\/strong> <span class="unit">tasks<\/span>/);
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
    const first = await ready(at('/p/shop/metrics'));
    assert.equal(first.status, 200);
    assert.match(first.body, /<strong>Not shown:<\/strong> hb metrics could not be read: hb metrics exploded/);
    assert.match(first.body, /<a class="tab" href="\/p\/shop\/metrics" aria-current="page">/, 'the tab row marks the cohort view');
    const retry = await fetchPage(at('/p/shop/metrics'));
    assert.ok(retry.body.includes(NOTICE) && !retry.body.includes('could not be read'), 'a failure is named once; the next request reads again');
    const second = await ready(at('/p/shop/metrics'));
    assert.ok(!second.body.includes('<b>evil</b>') && !second.body.includes('<i>p</i>'), 'report text is escaped');
    assert.match(second.body, /&lt;b&gt;evil&lt;\/b&gt;/);
    await fetchPage(at('/p/shop/metrics'));
    assert.deepEqual(reader.calls, [[], COMPARE, ...TREND, []], 'the failed first read is retried once and the good one is kept; the comparison and trend reads are made once');
    assert.equal((await fetchPage(at('/p/shop/metrics/nonsense'))).status, 404);
    assert.equal((await fetch(at('/p/shop/metrics'), { method: 'POST' })).status, 405, 'the page offers no action');
  }, FIXED);
});

// DH-1319: the stable link and the notes on the period sit in a details toggle. DH-1846: the one-line purpose moved into
// the manual, so the title has no lead.
test('the Metrics title has no lead and keeps the stable link and the period notes inside a details toggle', async (t) => {
  const reader = fakeReader(() => reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] }));
  await withPage(t, reader, async ({ at }) => {
    const main = (await ready(at('/p/shop/metrics'))).body.match(/<main class="main">([\s\S]*)<\/main>/)[1];
    const shown = main.replace(/<details[\s\S]*?<\/details>/g, '');
    assert.ok(!shown.includes('Stable link:') && !shown.includes('read when this page started'), `the page shows neither: ${shown.slice(0, 600)}`);
    assert.ok(!shown.includes('<p class="lead">'), 'no lead; the manual states the purpose');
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
    assert.match(rows[0], /<td data-label="Scope">whole cohort<\/td><td data-label="Current"><strong title="77\.5 USD">\$77\.50<\/strong>/, 'the whole-cohort row comes first');
    assert.match(rows[1], /node node-0000/, 'the rest follow in report order');
    assert.match(opus, /showing 5 of 2000/);
    assert.match(opus, /<a href="\/p\/shop\/metrics\?cohort=[^"]+&amp;group=Cost">/);
  });
});

test('no explanation of a flow measure, shown on pointing at its name, holds a command\'s word for a stage', () => {
  const held = Object.entries(flowCatalogue).filter(([, m]) => /\b(?:READY|VERIFY|ACCEPTANCE|REFINING|IMPLEMENTING|DONE)\b/.test(m.definition)).map(([id]) => id);
  assert.deepEqual(held, []);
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
    assert.deepEqual(reader.calls, [['--since', '2026-11-24', '--until', '2026-12-01'], [...COMPARE, '--since', '2026-11-24', '--until', '2026-12-01'], ...TREND],
      'the whole table reuses the period read and starts no comparison or trend read');
  }, FIXED);
});

test('starting the page reads nothing; the first request reads the default report once and later requests share it', async (t) => {
  const reader = fakeReader(() => reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] }));
  await withPage(t, reader, async ({ at }) => {
    assert.deepEqual(reader.calls, [], 'the page started no Metrics read');
    const { body } = await ready(at('/p/shop/metrics'));
    assert.match(rowOf(section(body, OPUS), 'First-pass build rate'), /<strong title="0\.5 rate">50%<\/strong>/);
    await fetchPage(at('/p/shop/metrics'));
    assert.deepEqual(reader.calls, [[], COMPARE, ...TREND], 'the first request read the default address, the comparison and the trend, once');
  }, FIXED);
});

test('a request while the read is pending answers at once with a notice that fills in place, then the report', async (t) => {
  const reader = heldReader(() => reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] }));
  await withPage(t, reader, async ({ at }) => {
    const waiting = await fetchPage(at('/p/shop/metrics'));
    assert.equal(waiting.status, 200);
    assert.match(waiting.body, new RegExp(NOTICE));
    // DH-1748: no reload tag; the page script fills the marked part in.
    assert.ok(!waiting.body.includes('http-equiv="refresh"'), 'the page does not reload itself');
    assert.match(waiting.body, /<div id="metrics-report" data-pending>[\s\S]*<script id="metrics-live">/);
    assert.ok(!waiting.body.includes('data-cohort='), 'no report is shown yet');
    reader.release();
    const { body } = await ready(at('/p/shop/metrics'));
    assert.match(rowOf(section(body, OPUS), 'First-pass build rate'), /<strong title="0\.5 rate">50%<\/strong>/);
    assert.deepEqual(reader.calls.map((c) => c.args), [[], COMPARE, ...TREND], 'one default read, the comparison read and the trend reads, all from the first request');
  }, FIXED);
});

// DH-1686: the waiting place shows the sliding bar, a clock from the read's start and a countdown to the next look.
test('a report read started 130 seconds ago shows the sliding bar, 2 min 10 s so far and the countdown to the next look', async (t) => {
  const reader = heldReader(() => reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] }));
  const clock = { at: Date.parse('2026-12-01T15:00:00Z') };
  await withPage(t, reader, async ({ at }) => {
    await fetchPage(at('/p/shop/metrics'));
    clock.at += 130_000;
    const { body } = await fetchPage(at('/p/shop/metrics'));
    const place = /<div class="waiting" role="status">[\s\S]*?<\/div>/.exec(body)?.[0] ?? assert.fail(`no waiting place: ${body}`);
    assert.match(place, /<span class="waiting-bar" aria-hidden="true"><\/span>/, 'the sliding bar');
    assert.match(place, /The report is being computed: <time class="ticking" datetime="2026-12-01T15:00:00\.000Z">2 min 10 s<\/time> so far/, 'the clock counts from the read\'s start');
    assert.match(place, /this page looks again in <time class="countdown" datetime="PT5S">5 s<\/time>/, 'the countdown to the next look');
    assert.ok(!body.includes('http-equiv="refresh"'), 'DH-1748: the page no longer reloads; its script looks again every 5 seconds');
    assert.match(body, /<script id="live-clocks">/, 'the page carries the script that moves the clock and the countdown');
    reader.release();
    assert.ok(!(await ready(at('/p/shop/metrics'))).body.includes('class="waiting"'), 'the settled report shows no waiting place');
  }, { now: () => new Date(clock.at) });
});

test('a reader that fails on its first read leaves the page serving, and the page aborts its reads when it stops', async (t) => {
  let n = 0;
  const handed = [];
  const read = (project, args, signal) => {
    handed.push(signal);
    if (n++ === 0) throw new Error('hb metrics refused at first');
    return reportOf({ current: [row('quality.first_pass_builds', OPUS, 0.5)], previous: [] });
  };
  await withPage(t, { read }, async ({ at, signals, done }) => {
    assert.equal((await fetchPage(at('/p/shop/backlog'))).status, 200, 'the page started and serves');
    assert.match((await ready(at('/p/shop/metrics'))).body, /could not be read: hb metrics refused at first/);
    await ready(at('/p/shop/metrics'));
    assert.equal(handed.length, 6, 'the first read, the comparison read, the three trend reads and the retried default read');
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

// DH-2885: the reader stops a silent program and not a slow one. The clock is a mock, moved only when the program speaks.
const program = (name, code) => { const file = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'ui-metrics-program-')), `${name}.mjs`); fs.writeFileSync(file, code); return { file, dir: path.dirname(file) }; };
test('a program that says nothing for the silence limit is stopped, and the page says so in plain words', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { file, dir } = program('silent', "console.error('hb metrics: read 1 of 9 runs'); setInterval(() => {}, 1000);");
  const progress = () => t.mock.timers.tick(5 * 60000);
  const said = await readMetrics({ dir }, [], undefined, { silenceMs: 5 * 60000, program: file, progress }).then(() => 'a report', (e) => e.message);
  assert.match(said, /made no progress for 5 min/);
  assert.match(said, /next look goes on from what was read/);
  assert.doesNotMatch(said, /SIG[A-Z]+|read 1 of 9/);
});

test('a program that keeps reporting longer than the silence limit is not stopped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { file, dir } = program('slow', "for (let i = 1; i <= 4; i++) console.error(`hb metrics: read ${i} of 4 runs`); console.log('{\"ok\":true}');");
  const seen = [];
  const progress = (...args) => { seen.push(args); t.mock.timers.tick(4 * 60000); };
  const got = await readMetrics({ dir }, [], undefined, { silenceMs: 5 * 60000, program: file, progress }).catch((e) => e.message);
  assert.deepEqual(got, { ok: true });
  assert.deepEqual(seen, [1, 2, 3, 4].map((n) => [n, 4, 'runs']), 'sixteen minutes, never five without a word');
});

// ---- the dashboard (DH-1264) ----------------------------------------------------------------------------------------

const HOUR = 3600000;
const days = (first, values) => values.map((value, i) => ({ day: new Date(Date.parse(first) + i * 86400000).toISOString().slice(0, 10), value, sampleSize: value === null ? 0 : 2 }));
const stepRow = (cohort, value, dimensions) => row('timing.step.ms', cohort, value, { dimensions });
// Opus ran most, so it is the default cohort; Sonnet's first-pass row is null. Seven releases fall in the current window
// and one in the previous one.
function dashReport() {
  const report = reportOf({
    current: [
      row('runs.count', OPUS, 5), row('runs.count', SONNET, 3), row('runs.count', 'none', 9),
      row('quality.first_pass_builds', OPUS, 0.64), row('quality.first_pass_builds', OPUS, 0.1, { dimensions: { release: 'r' } }), row('quality.first_pass_builds', SONNET, null),
      row('quality.review_rounds', OPUS, 1.1), row('quality.review_rounds', OPUS, 3, { dimensions: { release: 'r' } }),
      row('task.usd', OPUS, 35.5), row('task.usd', OPUS, 30, { dimensions: { node: 'implement' } }),
      row('timing.suite.ms', OPUS, 999000, { dimensions: { tier: 'full', check: 'test' } }), row('timing.suite.ms', 'none', 450000, { dimensions: { tier: 'full', check: 'test' } }),
      stepRow(OPUS, 120000, { workflow: 'hornbook-task', node: 'review' }), stepRow(OPUS, 600000, { workflow: 'hornbook-task', node: 'implement' }),
      stepRow(OPUS, 30000, { workflow: 'hornbook-task', node: 'fix' }), stepRow(OPUS, 9e6, { workflow: 'hornbook-groom', node: 'draft' }),
      stepRow(OPUS, 8e6, { workflow: 'hornbook-task', node: 'implement', release: 'r' }), stepRow(SONNET, 7e6, { workflow: 'hornbook-task', node: 'verify' }),
    ],
    previous: [],
  });
  const p = report.projects[0];
  p.current.headline = {
    [OPUS]: { leadTime: { value: 2.5 * HOUR, sampleSize: 4 }, usdPerTask: { value: 7.1, sampleSize: 4 }, buildDays: days('2026-11-24', [300000, null, 420000, 360000, null, 900000, 480000]) },
    [SONNET]: { leadTime: { value: null, sampleSize: 0 }, usdPerTask: { value: 3, sampleSize: 1 }, buildDays: days('2026-11-24', [null, null, null, null, null, null, null]) },
  };
  p.previous.headline = { [OPUS]: { leadTime: { value: HOUR, sampleSize: 2 }, usdPerTask: { value: 5, sampleSize: 2 }, buildDays: days('2026-11-17', [240000, 250000, null, 260000, 270000, 280000, 290000]) } };
  p.releases = [{ release: 'hornbook-0.12.299', at: '2026-11-20T10:00:00.000Z' },
    ...Array.from({ length: 7 }, (_, i) => ({ release: `hornbook-0.12.30${i + 1}`, at: `2026-11-${24 + i}T10:00:00.000Z` }))];
  return report;
}
const provider = (model, effort, firstPass, extra = {}) => ({ ...column(`claude/${model} ${effort}`, firstPass), provider: 'claude', model, effort, ...extra });
const providerReport = () => viewOf('provider', [
  provider('claude-opus-5-5', 'high', 0.64, { tokens: { step: { input: { value: 1800000, sampleSize: 5 }, cacheRead: { value: 1, sampleSize: 5 }, output: { value: 60000, sampleSize: 5 } }, run: {} } }),
  provider('claude-opus-4-9', 'high', 0.5),
], { class: 'frontier' });
const dashReader = (compare = providerReport) => fakeReader((args) => (args.includes('--view') ? compare(args) : dashReport()));
const dash = (body) => body.slice(0, body.indexOf('<h2 class="all-measures">'));
// DH-1852: a tile from its opening tag, so its hover `title` is part of it. DH-2884: two labels also say whose they are.
const tile = (body, label) => {
  const at = [label, `${label} of this cohort`].map((name) => body.indexOf(`<span class="label">${name}</span>`)).find((i) => i >= 0) ?? -1;
  assert.ok(at >= 0, `the dashboard has the ${label} tile`);
  return body.slice(body.lastIndexOf('<div class="tile"', at), body.indexOf('</div>', at));
};
// A tile's hover text as its lines, and its visible change line.
const hover = (html) => (html.match(/^<div class="tile" title="([^"]*)"/)?.[1] ?? '').split('\n');
const change = (html) => html.match(/<span class="tile-change">((?:<span[^>]*>[^<]*<\/span>|[^<])*)<\/span>/)?.[1] ?? null;
// Requests the address until neither the report nor the comparison is being computed.
async function settled(url) {
  for (let i = 0; i < 200; i++) {
    const page = await fetchPage(url);
    if (!page.body.includes('being computed') && !page.body.includes('waits its turn')) return page;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${url} is still being computed`);
}

test('dashboard tiles: six labelled tiles of the busiest cohort, each its report row in the stated format, a null as missing', async (t) => {
  await withPage(t, dashReader(), async ({ at }) => {
    const { body } = await settled(at('/p/shop/metrics'));
    const top = dash(body);
    assert.match(top, /<div class="picker dash-cohort"><span class="label">Cohort<\/span><a class="how-link" href="\/p\/shop\/manual\/metrics#the-model-cohort" aria-label="How this works: the model cohort" title="How this works: the model cohort">\?<\/a><a [^>]*class="on" aria-current="true"[^>]*>Builds · claude-opus-5-5 high<\/a>/, 'the cohort with the most runs is named');
    const labels = [...top.matchAll(/<div class="tile"[^>]*><span class="label">([^<]+)<\/span>/g)].map((m) => m[1]);
    // DH-1747: the Spend tile joins the five, before Suite time.
    assert.deepEqual(labels, ['Median lead time', 'First-pass build rate', 'Median review rounds', 'Cost per task of this cohort', 'Spend of this cohort', 'Suite time']);
    const value = (label) => tile(top, label).match(/<span class="tile-value">(.*?)<\/span>(?:<span class="tile-change">|<figure|$)/)[1];
    assert.equal(value('Median lead time'), '2\u00a0h 30\u00a0min');
    assert.equal(value('First-pass build rate'), '64%', 'the whole-cohort row, not the release row');
    assert.equal(value('Median review rounds'), '1.1');
    assert.equal(value('Cost per task'), '$7.10');
    assert.equal(value('Spend'), '$35.50', "the cohort's whole task.usd row, not a node row");
    assert.equal(value('Suite time'), '7\u00a0min 30\u00a0s', "the project's full-suite row, not the cohort's build-side one");
    assert.match(tile(top, 'Suite time'), /the project&#39;s full-suite time/);

    const other = dash((await settled(at(`/p/shop/metrics?cohort=${encodeURIComponent(SONNET)}`))).body);
    assert.match(other, /class="on" aria-current="true"[^>]*>Builds · claude-sonnet-5-5 medium<\/a>/, '?cohort= names the cohort shown');
    assert.match(tile(other, 'First-pass build rate'), /<span class="tile-value"><span class="gap">missing<\/span><\/span>/, 'a null row reads missing');
    assert.match(tile(other, 'Median lead time'), /<span class="gap">missing<\/span>/);
    assert.ok(!/tile-value">0/.test(other), 'no missing value is shown as zero');
  });
});

test('dashboard charts: a line chart with both periods and a marker on every release day, and a bar per build step, longest first', async (t) => {
  await withPage(t, dashReader(), async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    assert.equal(top.match(/class="line-chart"/g)?.length, 1, 'one line chart');
    const line = top.slice(top.indexOf('<svg class="line-chart"'), top.indexOf('</svg>', top.indexOf('<svg class="line-chart"')));
    assert.match(line, /<path class="series current" d="M[^"]+ L[^"]+"\/>/, 'the current period is a solid line');
    assert.match(line, /<path class="series previous" d="M[^"]+" stroke-dasharray="6 4"\/>/, 'the previous period is dashed');
    assert.match(top, /Median build time per day[\s\S]*Last 7 days[\s\S]*Previous 7 days/);
    assert.ok(top.includes('Last 7 days, Nov 24 to Nov 30'), 'the current period is named by its UTC dates');
    assert.ok(top.includes('Previous 7 days, Nov 17 to Nov 23'), 'the previous period is named by its UTC dates');
    assert.match(lineOf(top), /<span class="axis x[^"]*"[^>]*>Nov 24<\/span>/, 'the first day is an axis label');
    assert.ok(!line.includes('release-label'), 'no release text inside the chart');
    assert.equal(line.match(/<line class="release"/g)?.length, 7, 'one marker line per release day, every day of the period');
    assert.deepEqual(countsOf(top), ['1', '1', '1', '1', '1', '1', '1'], 'each marker says how many releases its day had');
    assert.equal(foldOf(top).summary, '7 releases on 7 days');
    assert.ok(!lineOf(top).includes('more in this period'), 'no release is only counted');
    assert.ok(!lineOf(top).includes('0.12.299'), 'a release of the previous window is not marked on the build-time chart');

    const bars = panelOf(top, 'bar-chart');
    assert.match(top, /Median wall time per workflow step/);
    assert.equal(bars.match(/<span class="bar" /g)?.length, 3, 'one bar per hornbook-task step row of the cohort');
    const labels = [...bars.matchAll(/<li><span class="axis">([^<]+)<\/span><span class="bar-row">/g)].map((m) => m[1]);
    assert.deepEqual(labels, ['implement', 'review', 'fix'], 'longest first, each name on its own line above its bar');
    assert.deepEqual([...bars.matchAll(/<span class="value">([^<]+)<\/span>/g)].map((m) => m[1]), ['10 min 00 s', '2 min 00 s', '30 s']);
  });
});

// DH-1483: text inside a viewBox scales with the chart's box (about 22 px wide, 5 px on a phone), so every chart label is HTML.
test('chart text size: no <text> element sits inside an <svg> that has a viewBox', async (t) => {
  await withPage(t, dashReader(), async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const scaled = [...top.matchAll(/<svg\b[^>]*\bviewBox="[^"]*"[^>]*>([\s\S]*?)<\/svg>/g)];
    assert.ok(scaled.length >= 1, 'the dashboard draws at least one viewBox svg');
    for (const cls of ['line-chart', 'bar-chart', 'cohort-chart']) assert.ok(top.includes(`class="${cls}`), `the ${cls} is drawn`);
    assert.deepEqual(scaled.filter((m) => m[1].includes('<text')).map((m) => m[0].slice(0, 60)), [], 'no svg with a viewBox holds <text>');
  });
});

// The dashboard with its report changed by `edit` before it is served.
const editedReader = (edit) => fakeReader((args) => (args.includes('--view') ? providerReport(args) : edit(dashReport())));
const svgOf = (body, cls) => body.slice(body.indexOf(`<svg class="${cls}"`), body.indexOf('</svg>', body.indexOf(`<svg class="${cls}"`)));

test('dashboard charts: two releases on one day draw one marker line at that day with the count 2, and the fold names both', async (t) => {
  const reader = editedReader((report) => {
    report.projects[0].releases = [{ release: 'hornbook-0.12.310', at: '2026-11-25T08:00:00.000Z' }, { release: 'hornbook-0.12.311', at: '2026-11-25T18:00:00.000Z' }];
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const marks = [...svgOf(top, 'line-chart').matchAll(/<line class="release" x1="([^"]+)"/g)].map((m) => m[1]);
    // Nov 25 is the second of seven days: 64 + (560 - 64 - 28) / 6.
    assert.deepEqual(marks, ['142.0'], 'one line at the shared day');
    assert.deepEqual(countsOf(top), ['2'], 'its count');
    assert.match(svgOf(top, 'line-chart'), /<line class="release"[^>]*><title>Nov 25 · 2 releases: 0\.12\.310, 0\.12\.311<\/title><\/line>/);
    const fold = foldOf(top);
    assert.equal(fold.summary, '2 releases on 1 day');
    assert.deepEqual(fold.lines, ['Nov 25 · 0.12.310, 0.12.311']);
    assert.ok(!top.includes('earlier releases'), 'two releases need no earlier line');
  });
});

// DH-1939: the release counts over the line chart in day order, and its release fold's summary, lines and open state.
const countsOf = (body) => [...lineOf(body).matchAll(/<span class="axis count[^"]*"[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
const foldOf = (body) => {
  const m = lineOf(body).match(/<details([^>]*)><summary>([^<]*)<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(m, 'the line chart panel holds a release fold');
  return { open: /\bopen\b/.test(m[1]), summary: m[2], lines: [...m[3].matchAll(/<li>([^<]+)<\/li>/g)].map((l) => l[1]) };
};

// DH-1401: every day with a value is a dot, the previous period stays visible or says it has no builds, and the chart
// says on how many days the shown cohort built.
const lineOf = (body) => body.slice(body.indexOf('<section class="panel line">'), body.indexOf('</section>', body.indexOf('<section class="panel line">')));

test('dashboard charts: one dot per day with a value, previous dots large enough to see alone, and the days with builds counted', async (t) => {
  await withPage(t, dashReader(), async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const line = svgOf(top, 'line-chart');
    assert.equal(line.match(/<circle class="current"/g)?.length, 5, 'one current dot per day with a value');
    const previous = [...line.matchAll(/<circle class="previous"[^>]* r="([0-9.]+)"/g)].map((m) => Number(m[1]));
    assert.equal(previous.length, 6, 'one previous dot per previous day with a value');
    assert.ok(previous.every((r) => r >= 4), `each previous dot has r of at least 4 (${previous})`);
    assert.ok(lineOf(top).includes('Builds on 5 of 7 days'), 'the current period counts its days with builds');
  });
});

test('dashboard charts: a previous period with no builds of the cohort draws no previous line and says so in its legend', async (t) => {
  const reader = editedReader((report) => {
    report.projects[0].previous.headline[OPUS].buildDays = days('2026-11-17', [null, null, null, null, null, null, null]);
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const line = svgOf(top, 'line-chart');
    assert.ok(!/<path class="series previous" d="[^"]/.test(line), 'no previous path with data');
    assert.ok(!line.includes('<circle class="previous"'), 'no previous dot');
    assert.ok(lineOf(top).includes('Previous 7 days, Nov 17 to Nov 23: no builds of this cohort'));
    assert.match(line, /<path class="series current" d="M[^"]+ L[^"]+"\/>/, 'the current line is still drawn');
  });
});

test('dashboard charts: builds on Dec 1 and Dec 2 only are counted as 2 of 7 days', async (t) => {
  const reader = editedReader((report) => {
    const p = report.projects[0];
    [p.current.since, p.current.until, p.previous.since, p.previous.until] = ['2026-11-26T00:00:00.000Z', '2026-12-03T00:00:00.000Z', '2026-11-19T00:00:00.000Z', '2026-11-26T00:00:00.000Z'];
    p.current.headline[OPUS].buildDays = days('2026-11-26', [null, null, null, null, null, 600000, 540000]);
    p.previous.headline[OPUS].buildDays = days('2026-11-19', [null, null, null, null, null, null, null]);
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const panel = lineOf(top);
    assert.ok(panel.includes('Builds on 2 of 7 days'), 'two of seven days have builds of the cohort');
    assert.ok(panel.includes('Last 7 days, Nov 26 to Dec 2'));
    assert.equal(svgOf(top, 'line-chart').match(/<circle class="current"/g)?.length, 2, 'a dot on each of the two days');
  });
});

test('dashboard charts: a long step name is drawn whole, on its own line above its bar', async (t) => {
  const name = 'implement-continue-check-and-decision-wait';
  const reader = editedReader((report) => {
    report.projects[0].current.rows.push(stepRow(OPUS, 300000, { workflow: 'hornbook-task', node: name }));
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const bars = panelOf(dash((await settled(at('/p/shop/metrics'))).body), 'bar-chart');
    assert.equal(bars.split(name).length - 1, 1, 'the name appears once, whole');
    assert.ok(bars.includes(`<li><span class="axis">${name}</span><span class="bar-row"><span class="bar" `), 'the name is on its own line, followed by its bar');
    assert.equal(bars.match(/<li>/g)?.length, 4, 'every row is drawn');
  });
});

test('dashboard comparison: the provider view by effort, a pending read leaves the rest rendered, a failed one reads missing', async (t) => {
  await withPage(t, dashReader(), async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const block = top.slice(top.indexOf('<section class="panel compare">'));
    assert.match(block, /<h2>Model comparison<\/h2><p class="subtitle">Frontier class · High effort<\/p>/);
    assert.match(block, /<th>Model<\/th><th>Pass rate<\/th><th>Review rounds<\/th><th>Time<\/th><th>Tokens<\/th>/);
    assert.match(block, /<th scope="row">claude\/claude-opus-5-5<\/th><td>64%<\/td><td>2<\/td><td>2 min 00 s<\/td><td><span title="1,860,000 tokens">1\.9M<\/span><\/td>/);
    assert.match(block, /claude\/claude-opus-4-9<\/th><td>50%<\/td>/);
  });
  let release;
  const gate = new Promise((r) => { release = r; });
  await withPage(t, dashReader(() => gate.then(providerReport)), async ({ at }) => {
    const { body } = await ready(at('/p/shop/metrics'));
    // DH-1748: the pending comparison is a marked part with no reload tag; the finished report gives it a usual time.
    assert.match(body, /<div id="metrics-compare" data-pending><section class="panel compare"><h2>Model comparison<\/h2><div class="waiting" role="status"><span class="waiting-bar" aria-hidden="true"><\/span><p class="empty">The comparison is being computed \(usually about \d+ min\): <time class="ticking" [^>]*>[^<]*<\/time> so far; this page looks again in <time class="countdown" datetime="PT5S">5 s<\/time>/);
    assert.match(tile(body, 'Cost per task'), /\$7\.10/, 'the tiles render while the comparison is pending');
    assert.match(body, /class="line-chart"/);
    assert.match(body, /class="bar-chart"/);
    release();
  });
  await withPage(t, dashReader(() => { throw new Error('hb metrics: provider view refused'); }), async ({ at }) => {
    const { body } = await settled(at('/p/shop/metrics'));
    assert.match(body, /Model comparison<\/h2><p class="empty"><span class="gap">missing<\/span> hb metrics could not be read: hb metrics: provider view refused/);
    assert.match(tile(body, 'Median lead time'), /2 h 30 min/, 'the rest of the dashboard stays');
  });
});

test('period selector: 14 and 30 days read from the UTC date that many days before tomorrow, 7 is the default read, each read once', async (t) => {
  const reader = dashReader();
  await withPage(t, reader, async ({ at }) => {
    const { body } = await settled(at('/p/shop/metrics?days=14'));
    const period = ['--since', '2026-11-18', '--until', '2026-12-02'];
    assert.deepEqual(reader.calls, [period, [...COMPARE, ...period], ...TREND], 'the report and comparison reads of 14 days both get the period, and the trend is read once');
    assert.match(body, /<span class="label">Period<\/span><a href="\/p\/shop\/metrics\?days=7">Last 7 days<\/a><a href="\/p\/shop\/metrics\?days=14" class="on"/);
    assert.match(body, /href="\/p\/shop\/metrics\/provider\?days=14"/, 'the tabs keep the period');
    await settled(at('/p/shop/metrics?days=14'));
    await settled(at('/p/shop/metrics?days=7'));
    assert.deepEqual(reader.calls, [period, [...COMPARE, ...period], ...TREND, [], COMPARE], '7 days sends no period and keeps the trend read; a second request makes no second read');
    const bad = await settled(at('/p/shop/metrics?days=9&since=2026-11-24'));
    assert.match(bad.body, /<strong>Not shown:<\/strong> days must be 7, 14 or 30, not &quot;9&quot;/);
    assert.match(bad.body, /<span class="on custom">Custom<\/span>/, 'since still works and the selector reads custom');
    assert.deepEqual(reader.calls.at(-2), ['--since', '2026-11-24']);
  }, { now: () => new Date('2026-12-01T15:00:00Z') });
});

// DH-2884: a report whose groups are `counts` ([cohort, runs]), each other row given in `rows`.
const groupsReport = (counts, rows = [], previous = []) => {
  const report = reportOf({ current: [...counts.map(([cohort, runs]) => row('runs.count', cohort, runs)), ...rows], previous });
  report.projects[0].cohorts = counts.map(([key]) => ({ key, steps: [] }));
  return report;
};
const groupsReader = (...of) => fakeReader((args) => (args.includes('--view') ? providerReport() : groupsReport(...of)));

test('dashboard: runs of an unknown setup show their numbers, their share of all runs and every group in the panel', async (t) => {
  await withPage(t, groupsReader([['none', 43], ['unknown', 30]], [row('quality.first_pass_builds', 'unknown', 0.4), row('task.usd', 'mixed', 7)]), async ({ at }) => {
    const { body } = await settled(at('/p/shop/metrics'));
    const top = dash(body);
    assert.equal(top.match(/<div class="tile"/g)?.length, 6, 'six tiles');
    assert.match(tile(top, 'First-pass build rate'), /<span class="tile-value">40%<\/span>/);
    assert.match(cohortPicker(top), /class="on" aria-current="true"[^>]*>Model setup unknown<\/a>/, 'the group is named');
    assert.equal(top.split('30 of 73 runs').length - 1, 1, 'its share of all runs, once');
    const panel = panelOf(top, 'cohort-chart');
    assert.deepEqual([...panel.matchAll(/<span class="cohort-model">([^<]+)<\/span>[\s\S]*?<span class="value">([^<]+)<\/span>/g)].map((m) => [m[1], m[2]]), [['No model cohort', '43'], ['Model setup unknown', '30']], 'the bars add up to the same number');
    assert.deepEqual(sections(body), ['unknown'], 'the measure tables are those of the same group');
    const none = (await settled(at('/p/shop/metrics?cohort=none'))).body;
    assert.ok(none.includes('43 of 73 runs'), 'another group shows its own share');
    const mixed = (await settled(at('/p/shop/metrics?cohort=mixed'))).body;
    assert.deepEqual(sections(mixed), ['mixed'], 'a group without runs keeps its tables');
    assert.ok(mixed.includes('30 of 73 runs'), 'and the tiles stay with the group the page opens on');
  });
});

test('dashboard: the page opens on runs without model work only when nothing else ran, and a known setup comes before both', async (t) => {
  for (const [counts, share] of [[[['none', 2]], '2 of 2 runs'], [[['none', 9], ['unknown', 5], [OPUS, 1]], '1 of 15 runs']]) {
    await withPage(t, groupsReader(counts), async ({ at }) => assert.ok(dash((await settled(at('/p/shop/metrics'))).body).includes(share), share));
  }
});

test('dashboard: a period without any run says once that nothing ran', async (t) => {
  await withPage(t, groupsReader([['none', 0]], [row('task.usd', OPUS, 3)], [row('runs.count', OPUS, 8)]), async ({ at }) => {
    const { body } = await settled(at('/p/shop/metrics'));
    assert.match(body, /<p class="empty">Nothing ran in this period<\/p>/);
    assert.equal(body.match(/\bran in\b/g)?.length, 1, 'once');
    assert.ok(!body.includes('cannot be read on this computer'), 'counts of 0 are no unreadable records');
    for (const part of ['class="tile"', 'class="line-chart"', 'dash-cohort"', '<section class="cohort"']) assert.ok(!body.includes(part), `no ${part}`);
  });
});

// DH-2897: the count is null for every group as soon as any run record or journal row has a gap, whenever that was, so only
// the journal tells whether a run of the shown period is recorded. The reports are the real reader's.
test('dashboard: a period whose runs have no readable record is named as such, and a gap at another time leaves an idle period idle', async () => {
  const [since, until] = WINDOW.current;
  const drawnFrom = async (name, rows, record) => {
    const dir = install(fixture(), { name: 'shop' });
    fs.writeFileSync(statePath(dir, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    if (record) {
      fs.mkdirSync(path.join(dir, 'artifacts'));
      fs.writeFileSync(path.join(dir, 'artifacts', 'run-record.json'), JSON.stringify(record));
    }
    const report = await readMetrics({ dir }, ['--since', since.slice(0, 10), '--until', until.slice(0, 10)]);
    const counts = report.projects[0].current.rows.filter((r) => r.measureId === 'runs.count').map((r) => r.value);
    assert.ok(counts.length && counts.every((v) => v === null), `${name}: every count is null, not ${counts}`);
    const metrics = async (_, args) => (args.includes('--view') ? providerReport() : report);
    for (let i = 0; i < 1000; i++) {
      const html = await METRICS_VIEW.route({ project: { key: 'shop', dir }, parts: ['p', 'shop', 'metrics'], query: new URLSearchParams(), ctx: { now: Date.parse(until) }, metrics });
      if (!html.includes('being computed') && !html.includes('waits its turn')) return html;
      await new Promise((r) => setImmediate(r));
    }
    throw new Error(`${name}: the page is still being computed`);
  };
  const run = (at, more) => ({ run: 'r-1', workflow: 'hornbook-task', verdict: 'passed', at, artifacts: 'artifacts', ...more });
  const launch = (at) => ({ run: 'r-1', workflow: 'hornbook-task', launch: true, at });
  const damaged = { run: 5 };
  for (const [name, rows, record] of [
    ['a run of the period', [run('2026-11-27T10:00:00.000Z')]],
    ['a run started in the period and ended after it', [launch('2026-11-30T23:00:00.000Z'), run('2026-12-01T01:00:00.000Z')]],
  ]) {
    const body = await drawnFrom(name, rows, record);
    assert.match(body, /<p class="empty">Runs of this period are recorded, but their records cannot be read on this computer\. <a href="\/p\/shop\/workflows">See them on Workflows<\/a><\/p>/, name);
    for (const part of ['Nothing ran in this period', 'id="metrics-compare"', 'Model comparison', 'class="tile"']) assert.ok(!body.includes(part), `${name}: no ${part}`);
  }
  for (const [name, rows, record] of [
    ['a run of the previous period only', [run('2026-11-20T10:00:00.000Z')]],
    ['an old run and a damaged row', [run('2026-10-20T10:00:00.000Z'), damaged]],
    ['a readable run started before the period and a damaged row', [run('2026-11-24T01:00:00.000Z'), damaged],
      { run: 'r-1', workflow: 'hornbook-task', verdict: 'passed', startedAt: '2026-11-23T23:00:00.000Z', completedAt: '2026-11-24T01:00:00.000Z' }],
  ]) {
    const body = await drawnFrom(name, rows, record);
    assert.match(body, /<p class="empty">Nothing ran in this period<\/p>/, name);
    assert.ok(!body.includes('cannot be read on this computer'), name);
  }
});

// DH-2897: a project without a run journal has null counts too, and there nothing is recorded that could be unreadable.
test('dashboard: a project that has never run anything says that no run is recorded, not that its records cannot be read', async (t) => {
  const made = groupsReport([['unknown', null]]);
  made.projects[0].coverage.journal.status = 'missing';
  const real = await readMetrics({ dir: install(fixture(), { name: 'shop' }) }, []);
  assert.equal(real.projects[0].coverage.journal.status, 'missing', 'the real reader finds no journal');
  for (const [name, report] of [['a made-up report', made], ['the report of the real reader', real]]) {
    const reader = fakeReader((args) => (args.includes('--view') ? providerReport() : report));
    await withPage(t, reader, async ({ at }) => {
      const { body } = await settled(at('/p/shop/metrics'));
      assert.match(body, /<p class="empty">No run is recorded on this computer yet\.<\/p>/, name);
      for (const part of ['cannot be read on this computer', 'See them on Workflows', 'Nothing ran in this period', 'id="metrics-compare"', 'Model comparison', 'class="tile"']) assert.ok(!body.includes(part), `${name}: no ${part}`);
    });
  }
});

// DH-1339: the dashboard names only the shown cohort; the other real cohorts and the cohort key wait behind a closed toggle.
const GPT = 'hornbook-task.review=codex/gpt-6.2-sol high';
const withCohorts = (keys) => () => {
  const report = dashReport();
  const extra = [{ key: GPT, workflow: 'hornbook-task', steps: [{ ...step('gpt-6.2-sol', 'high', 'frontier'), provider: 'codex' }] }, { key: 'none', workflow: 'hornbook-integrate', steps: [] }];
  report.projects[0].cohorts = [...report.projects[0].cohorts, ...extra].filter((c) => keys.includes(c.key));
  // DH-1390: a cohort is offered only when it ran.
  report.projects[0].current.rows.push(row('runs.count', GPT, 1));
  report.projects[0].current.rows = report.projects[0].current.rows.filter((r) => r.measureId !== 'runs.count' || keys.includes(r.cohort));
  return report;
};
// The cohort toggles only: the page's About this page toggle (DH-1319) is not the picker's.
const cohortPicker = (html) => html.slice(html.indexOf('<div class="picker dash-cohort">'), html.indexOf('<div class="dash-tiles">'));
const toggles = (html) => [...cohortPicker(html).matchAll(/<details([^>]*)>([\s\S]*?)<\/details>/g)].filter(([, attrs]) => attrs.includes('class="more"')).map(([, attrs, inner]) => ({ attrs, inner }));
const picked = (key) => `${new URLSearchParams([['cohort', key]])}"`;

test('cohort picker: the shown cohort is named, the other groups that ran and the key sit in one closed Other cohorts (3) toggle', async (t) => {
  const reader = fakeReader((args) => (args.includes('--view') ? providerReport() : withCohorts([OPUS, SONNET, GPT, 'none'])()));
  await withPage(t, reader, async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const outside = top.replace(/<details[^>]*>[\s\S]*?<\/details>/g, '');
    assert.match(outside, /class="on" aria-current="true"[^>]*>Builds · claude-opus-5-5 high<\/a>/, 'the shown cohort is named outside any toggle');
    for (const key of [SONNET, GPT]) assert.ok(!outside.includes(picked(key)), `${key} is not linked outside the toggle`);
    assert.ok(!outside.includes('class="cohort-key"'), 'the key line is not shown outside the toggle');
    const [more, ...rest] = toggles(top);
    assert.ok(more, 'the dashboard has a toggle');
    assert.equal(rest.length, 0, 'one toggle');
    assert.ok(!/\bopen\b/.test(more.attrs), 'the toggle is closed');
    assert.match(more.inner, /^<summary>Other cohorts \(3\)<\/summary>/);
    for (const key of [SONNET, GPT]) assert.ok(more.inner.includes(picked(key)), `${key} is linked inside the toggle`);
    assert.ok(more.inner.includes(picked('none')), 'the runs without model work are offered too (DH-2884)');
    assert.ok(more.inner.includes(`<p class="cohort-key"><code>${OPUS}</code></p>`), 'the key line is inside the toggle');
  });
});

test('cohort picker: with one real cohort there is no Other cohorts toggle, and the key line sits in a closed toggle', async (t) => {
  const reader = fakeReader((args) => (args.includes('--view') ? providerReport() : withCohorts([OPUS])()));
  await withPage(t, reader, async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    assert.ok(!top.includes('Other cohorts'), 'no Other cohorts toggle');
    assert.match(top.replace(/<details[^>]*>[\s\S]*?<\/details>/g, ''), /class="on" aria-current="true"[^>]*>Builds · claude-opus-5-5 high<\/a>/);
    const [key, ...rest] = toggles(top);
    assert.ok(key, 'the key line has a toggle');
    assert.equal(rest.length, 0, 'one toggle');
    assert.ok(!/\bopen\b/.test(key.attrs), 'the toggle is closed');
    assert.ok(key.inner.includes(`<p class="cohort-key"><code>${OPUS}</code></p>`), 'the key line is inside the toggle');
    assert.ok(!top.replace(/<details[^>]*>[\s\S]*?<\/details>/g, '').includes('class="cohort-key"'), 'and nowhere outside it');
  });
});

// ---- DH-1390: the dashboard answers five questions; the measure tables fold, one cohort at a time ----------------------

// Opus ran 5, Sonnet 3 and GPT 0 times; GPT still has a row of its own.
const threeCohorts = () => {
  const report = dashReport();
  const p = report.projects[0];
  p.cohorts.push({ key: GPT, workflow: 'hornbook-task', steps: [{ ...step('gpt-6.2-sol', 'high', 'frontier'), provider: 'codex' }] });
  p.current.rows.push(row('runs.count', GPT, 0), row('quality.first_pass_builds', GPT, 0.9));
  return report;
};
const threeReader = () => fakeReader((args) => (args.includes('--view') ? providerReport() : threeCohorts()));
// The closed fold right under the Measures heading.
const measuresFold = (body) => {
  const got = body.slice(body.indexOf('<h2 class="all-measures">')).match(/^<h2 class="all-measures">Measures<\/h2><a class="how-link" href="\/p\/shop\/manual\/metrics#the-measure-tables" aria-label="How this works: the measure tables" title="How this works: the measure tables">\?<\/a>\s*<details([^>]*)>([\s\S]*?)<\/details>/);
  assert.ok(got, 'a fold follows the Measures heading');
  return { attrs: got[1], inner: got[2] };
};
const sections = (body) => [...body.matchAll(/<section class="cohort" data-cohort="([^"]*)"/g)].map((m) => m[1]);
const panelOf = (body, cls) => {
  const at = body.indexOf(`class="${cls}"`);
  assert.ok(at >= 0, `the page has a ${cls}`);
  return body.slice(body.lastIndexOf('<section', at), body.indexOf('</section>', at));
};

test('measures fold: one closed fold under the Measures heading holds the busiest cohort section only', async (t) => {
  await withPage(t, threeReader(), async ({ at }) => {
    const { body } = await settled(at('/p/shop/metrics'));
    assert.deepEqual(sections(body), [OPUS], 'exactly one cohort section, the busiest');
    const fold = measuresFold(body);
    assert.ok(!/\bopen\b/.test(fold.attrs), 'the fold is closed');
    assert.ok(fold.inner.includes(`<section class="cohort" data-cohort="${OPUS}"`), 'the section sits inside the fold');
  });
});

test('measures fold: ?cohort= shows that cohort only; a cohort with no runs falls back to the busiest and gets no link or bar', async (t) => {
  await withPage(t, threeReader(), async ({ at }) => {
    const other = (await settled(at(`/p/shop/metrics?cohort=${encodeURIComponent(SONNET)}`))).body;
    assert.deepEqual(sections(other), [SONNET]);
    assert.ok(measuresFold(other).inner.includes(`data-cohort="${SONNET}"`));
    const idle = (await settled(at(`/p/shop/metrics?cohort=${encodeURIComponent(GPT)}`))).body;
    assert.deepEqual(sections(idle), [OPUS], 'a cohort with no runs falls back to the busiest');
    assert.ok(!idle.includes(picked(GPT)), 'no picker link for the cohort with no runs');
    assert.ok(!panelOf(idle, 'cohort-chart').includes('gpt-6.2-sol'), 'no bar for the cohort with no runs');
    assert.ok(dash(idle).includes(picked(SONNET)), 'a cohort that ran keeps its link');
  });
});

test('dashboard questions: three tiles keep their question in the hover text and compare now with before in one word', async (t) => {
  const reader = editedReader((report) => {
    const p = report.projects[0];
    p.current.rows.find((r) => r.measureId === 'quality.first_pass_builds' && r.cohort === OPUS && !Object.keys(r.dimensions).length).value = 0.25;
    p.previous.rows.push(row('quality.first_pass_builds', OPUS, 0.5));
    p.previous.headline[OPUS].leadTime = { value: 2.5 * HOUR, sampleSize: 2 };
    p.current.headline[OPUS].usdPerTask = { value: null, sampleSize: 0 };
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    // DH-1852: the question and the full finding are the tile's hover text; the visible line under the figure says what
    // the figure was and whether the change is better or worse.
    for (const [label, question, finding, line] of [
      // DH-1747: a lower pass rate is worse; the same lead time is neither better nor worse.
      ['First-pass build rate', 'Do more pass first time?', /^25% now, 50% before · lower, worse$/, 'was 50% · <span class="worse">worse</span>'],
      ['Median lead time', 'Are tasks done sooner?', /^2 h 30 min now, 2 h 30 min before · same$/, 'was 2\u00a0h 30\u00a0min · same'],
      ['Cost per task', 'Are they cheaper?', /^missing now, \$5\.00 before$/, 'was $5.00'],
    ]) {
      const html = tile(top, label);
      const lines = hover(html);
      assert.equal(lines[0], question, `${label} asks "${question}" in its hover text`);
      assert.match(lines[1], finding, `${label} has its finding in its hover text`);
      assert.ok(!html.slice(html.indexOf('>')).includes(question), `${label}: the question is not visible`);
      assert.equal(change(html), line, `${label}: the visible change line`);
    }
    assert.ok(!/\b(lower|higher|same)\b/.test(change(tile(top, 'Cost per task'))), 'a missing value has no direction word');
    const rounds = tile(top, 'Median review rounds');
    assert.equal(change(rounds), null, 'the other tiles have no change line');
    assert.ok(!hover(rounds).some((l) => / now, /.test(l)), `and no finding in their hover text: ${hover(rounds)}`);
  });
});

test('dashboard questions: the cohort panel bars each cohort by its own runs and names the busiest; the step chart names its longest step', async (t) => {
  await withPage(t, dashReader(), async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const panel = panelOf(top, 'cohort-chart');
    assert.match(panel, /<h2>Which cohort did the work\?<\/h2>/);
    assert.ok(top.indexOf('class="cohort-chart"') > top.indexOf('class="bar-chart"'), 'the panel follows the charts');
    assert.equal(panel.match(/<span class="cohort-bar" /g)?.length, 3, 'one bar per group that ran');
    assert.deepEqual([...panel.matchAll(/<span class="value">([^<]+)<\/span>/g)].map((m) => m[1]), ['9', '5', '3']);
    assert.match(panel, /class="finding">[^<]*most runs[^<]*<span>No model cohort<\/span> \(9\)/i);
    assert.ok(!/\b(?:8|17)\b/.test(panel.replace(/<[^>]*>/g, ' ')), 'no total across cohorts');
    const steps = panelOf(top, 'bar-chart');
    assert.match(steps, /<h2>Median wall time per workflow step<\/h2><a class="how-link" href="\/p\/shop\/manual\/metrics#the-build-time-chart" aria-label="How this works: the build time chart" title="How this works: the build time chart">\?<\/a><p class="question">Where does the time go\?<\/p>/);
    assert.match(steps, /class="finding">[^<]*implement[^<]*10 min/);
  });
});

// DH-1883: the dashboard's panels and the tab row are the shared parts, and the current tab is marked for screen readers.
test('shared parts: every dashboard panel is a shared panel and the tab row the shared tabs with its current tab marked', async (t) => {
  await withPage(t, dashReader(), async ({ at }) => {
    const { body } = await settled(at('/p/shop/metrics'));
    const top = dash(body);
    const panels = [...top.matchAll(/<section class="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(panels.length >= 4, `the dashboard draws its panels: ${panels}`);
    for (const cls of panels) assert.match(cls, /^panel\b/, `each dashboard panel is a shared panel: ${cls}`);
    assert.ok(!body.includes('dash-panel') && !body.includes('metric-tabs'), 'no view-own panel or tab row is left');
    const row = body.match(/<nav class="tabs" aria-label="Metrics views">([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(row, 'the tab row is the shared tabs');
    assert.deepEqual([...row.matchAll(/<a class="tab" [^>]*aria-current="page"[^>]*>([^<]+)<\/a>/g)].map((m) => m[1]), ['By model cohort'], 'only the current tab is marked');
    const provider = (await ready(at('/p/shop/metrics/provider'))).body;
    assert.match(provider, /<nav class="tabs" aria-label="Metrics views">[\s\S]*?<a class="tab" href="\/p\/shop\/metrics\/provider" aria-current="page">Provider within a class<\/a>/);
  });
});

// ---- DH-1431: each dashboard tile carries a trend line of six weekly values ------------------------------------------

const LABELS = ['Median lead time', 'First-pass build rate', 'Median review rounds', 'Cost per task', 'Suite time'];
// One week's window: per cohort { lead, pass, rounds, usd } (a key left out gives no row or headline value for it), and
// `suite`, the project's full-suite row.
function weekWindow(week = {}, since, until) {
  const rows = [], headline = {};
  for (const [cohort, v] of Object.entries(week)) {
    if (cohort === 'suite') { rows.push(row('timing.suite.ms', 'none', v, { dimensions: { tier: 'full', check: 'test' } })); continue; }
    rows.push(row('runs.count', cohort, 1));
    if (v.pass !== undefined) rows.push(row('quality.first_pass_builds', cohort, v.pass));
    if (v.rounds !== undefined) rows.push(row('quality.review_rounds', cohort, v.rounds));
    headline[cohort] = { leadTime: { value: v.lead ?? null, sampleSize: 1 }, usdPerTask: { value: v.usd ?? null, sampleSize: 1 }, buildDays: [] };
  }
  return { since, until, rows, headline };
}
// A dashboard reader whose three trend reads answer `weeks` (six, oldest first) and `releases[k]` for read k (newest
// first); `edit` changes a trend report, and `hold(k)` may return a promise the read k waits on or throw.
function trendReader(weeks, { releases = [], edit = (r) => r, hold = () => null } = {}) {
  return fakeReader(async (args) => {
    if (args.includes('--view')) return providerReport();
    const k = TREND.findIndex((a) => JSON.stringify(a) === JSON.stringify(args));
    if (k < 0) return dashReport();
    await hold(k);
    const end = Date.parse(`${args[3]}T00:00:00Z`);
    const iso = (d) => new Date(end - d * 86400000).toISOString();
    const report = reportOf({ current: [], previous: [] });
    const p = report.projects[0];
    p.previous = weekWindow(weeks[4 - 2 * k], iso(14), iso(7));
    p.current = weekWindow(weeks[5 - 2 * k], iso(7), iso(0));
    p.releases = releases[k] ?? [];
    return edit(report, k);
  });
}
// Requests the address until neither the report, the comparison nor the trend is being read.
async function trended(url) {
  for (let i = 0; i < 200; i++) {
    const page = await fetchPage(url);
    if (!page.body.includes('being computed') && !page.body.includes('trend is being read')) return page;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${url} is still being read`);
}
const trendOf = (html) => {
  const lines = html.match(/<svg class="trend-line"/g) ?? [];
  const points = [...html.matchAll(/<circle class="trend-point" data-week="(\d)" data-value="([^"]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
  // DH-1852: a tile's six-week caption is the last line of its hover text, in plain words.
  const finding = hover(html).find((l) => l.startsWith('Six weeks:')) ?? '';
  const path = html.match(/<path class="trend-series" d="([^"]*)"/)?.[1] ?? '';
  const ticks = [...html.matchAll(/<line class="trend-release" data-week="(\d)"[^>]*><title>Release ([^ <]+)/g)].map((m) => [m[2], Number(m[1])]);
  return { lines: lines.length, points, finding, path, ticks };
};
const HOURS = (h) => h * HOUR;
const full = (i) => ({ [OPUS]: { lead: HOURS(i + 1), pass: (i + 1) / 10, rounds: 1 + i / 2, usd: i + 1 }, [SONNET]: { lead: HOURS(10 + i), pass: 0.9, rounds: 4, usd: 20 + i }, suite: 60000 * (i + 1) });

test('trend reads: the first request makes three 7-day reads ending at tomorrow\'s UTC date, each once', async (t) => {
  const reader = dashReader();
  await withPage(t, reader, async ({ at }) => {
    await trended(at('/p/shop/metrics'));
    assert.deepEqual(reader.calls, [[], COMPARE, ...TREND], 'the first request makes the three trend reads after the comparison read');
    await trended(at('/p/shop/metrics'));
    assert.deepEqual(reader.calls, [[], COMPARE, ...TREND], 'a later request adds no trend read');
    await trended(at('/p/shop/metrics?days=14'));
    assert.equal(reader.calls.filter((c) => TREND.some((a) => JSON.stringify(a) === JSON.stringify(c))).length, 3, 'another period makes no trend read again');
  }, FIXED);
});

test('trend tiles: each tile holds one trend line of the six weekly values of the shown cohort, and a cohort with no row in a read gives no point', async (t) => {
  const weeks = Array.from({ length: 6 }, (_, i) => full(i));
  // Sonnet has no row in the middle read (weeks 2 and 3), though that read's headline still names it.
  const edit = (report, k) => {
    if (k === 1) for (const w of [report.projects[0].current, report.projects[0].previous]) w.rows = w.rows.filter((r) => r.cohort !== SONNET);
    return report;
  };
  await withPage(t, trendReader(weeks, { edit }), async ({ at }) => {
    const top = dash((await trended(at('/p/shop/metrics'))).body);
    const expected = {
      'Median lead time': [1, 2, 3, 4, 5, 6].map(HOURS), 'First-pass build rate': [0.1, 0.2, 0.3, 0.4, 0.5, 0.6], 'Median review rounds': [1, 1.5, 2, 2.5, 3, 3.5],
      'Cost per task': [1, 2, 3, 4, 5, 6], 'Suite time': [60000, 120000, 180000, 240000, 300000, 360000],
    };
    for (const label of LABELS) {
      const trend = trendOf(tile(top, label));
      assert.equal(trend.lines, 1, `${label} has one trend line`);
      assert.deepEqual(trend.points, expected[label].map((v, i) => [i, v]), `${label} draws the six weekly values in week order`);
    }
    const other = dash((await trended(at(`/p/shop/metrics?cohort=${encodeURIComponent(SONNET)}`))).body);
    for (const [label, values] of [['Median lead time', [10, 11, 12, 13, 14, 15].map(HOURS)], ['First-pass build rate', Array(6).fill(0.9)], ['Median review rounds', Array(6).fill(4)], ['Cost per task', [20, 21, 22, 23, 24, 25]]]) {
      assert.deepEqual(trendOf(tile(other, label)).points, [0, 1, 4, 5].map((i) => [i, values[i]]), `${label} of Sonnet has no point in the weeks it has no row`);
    }
  }, FIXED);
});

test('trend gaps: a null or absent week breaks the line and is counted out; fewer than two weeks give no direction', async (t) => {
  const pass = [0.5, null, 0.6, undefined, 0.4, 0.3];
  const weeks = pass.map((v, i) => ({ [OPUS]: { lead: i === 3 ? HOURS(2) : null, pass: v, rounds: 2, usd: 1 } }));
  await withPage(t, trendReader(weeks), async ({ at }) => {
    const top = dash((await trended(at('/p/shop/metrics'))).body);
    const rate = trendOf(tile(top, 'First-pass build rate'));
    assert.deepEqual(rate.points, [[0, 0.5], [2, 0.6], [4, 0.4], [5, 0.3]], 'no point for the null and the absent week');
    assert.ok(!rate.points.some(([, v]) => v === 0), 'a gap is never a zero');
    assert.equal(rate.path.match(/M/g)?.length, 3, `the line breaks at each gap: ${rate.path}`);
    assert.equal(rate.path.match(/L/g)?.length, 1, 'only the two neighbouring weeks are joined');
    assert.match(rate.finding, /4 of 6 weeks/);
    const lead = trendOf(tile(top, 'Median lead time'));
    assert.deepEqual(lead.points, [[3, HOURS(2)]]);
    assert.match(lead.finding, /1 of 6 weeks/);
    assert.match(lead.finding, /fewer than two weeks/i, 'the finding says there are too few weeks');
    assert.ok(!/\b(lower|higher|same)\b/.test(lead.finding), `no direction with one week: ${lead.finding}`);
    const suite = trendOf(tile(top, 'Suite time'));
    assert.deepEqual(suite.points, [], 'no suite run reported, no point');
    assert.match(suite.finding, /0 of 6 weeks/);
  }, FIXED);
});

test('trend direction and releases: the first-to-last change in one word with its percent, and each release once as a tick on its week', async (t) => {
  const lead = [null, 4, 5, 2, 3, null], pass = [0.4, 0.3, 0.6, 0.7, 0.8, 0.5], rounds = [2, 3, 1, 2, 2, 2], usd = [0, 1, 2, 3, 3, 3];
  const weeks = lead.map((h, i) => ({ [OPUS]: { lead: h === null ? null : HOURS(h), pass: pass[i], rounds: rounds[i], usd: usd[i] }, suite: 0 }));
  const rel = (n, at) => ({ release: `hornbook-0.12.${n}`, at });
  const releases = [
    [rel(320, '2026-11-19T10:00:00.000Z'), rel(321, '2026-11-26T10:00:00.000Z'), rel(322, '2026-11-26T18:00:00.000Z')],
    [rel(310, '2026-11-05T10:00:00.000Z'), rel(320, '2026-11-19T10:00:00.000Z')],
    [rel(300, '2026-10-22T10:00:00.000Z')],
  ];
  await withPage(t, trendReader(weeks, { releases }), async ({ at }) => {
    const top = dash((await trended(at('/p/shop/metrics'))).body);
    const finding = (label) => trendOf(tile(top, label)).finding;
    // DH-1747: each caption keeps its direction word and says whether it is better or worse for that tile.
    assert.match(finding('Median lead time'), /\blower \(-25%\), better,/, 'four hours to three is 25 % lower, and better');
    assert.match(finding('Median lead time'), /4 of 6 weeks/);
    assert.match(finding('First-pass build rate'), /\bhigher \(\+25%\), better,/, '0.4 to 0.5 is 25 % higher, and better');
    assert.match(finding('Median review rounds'), /\bsame \(0%\),/);
    assert.ok(!/better|worse/.test(finding('Median review rounds')), 'the same is neither better nor worse');
    assert.match(finding('Cost per task'), /\bhigher \(from zero\), worse,/, 'a first value of zero gives no percent; a higher cost is worse');
    assert.ok(!/%/.test(finding('Cost per task')), `no percent from zero: ${finding('Cost per task')}`);
    assert.match(finding('Suite time'), /\bsame\b/, 'zero to zero is the same');
    assert.ok(!/%/.test(finding('Suite time')), 'and has no percent');
    for (const label of LABELS) {
      assert.deepEqual(trendOf(tile(top, label)).ticks, [['0.12.300', 0], ['0.12.310', 2], ['0.12.320', 4], ['0.12.321', 5], ['0.12.322', 5]], `${label} marks each release once on its week`);
    }
  }, FIXED);
});

// DH-2884: what the marks of activated releases are is said in words, once per place, and only where there are marks.
test('release marks: the word stands once at the six small lines, once in the build-time chart and once in the trend of all projects side by side', async (t) => {
  const WORD = 'Release activated';
  const weeks = Array.from({ length: 6 }, (_, i) => full(i));
  // The text a person sees: no tag, no hover title.
  const seen = (html) => html.replace(/<title>[\s\S]*?<\/title>/g, '').replace(/<[^>]*>/g, ' ');
  const times = (html) => seen(html).split(WORD).length - 1;
  const at7 = Date.parse('2026-12-01T15:00:00Z');
  const trendAnswer = async (reader) => {
    const project = { key: 'shop', dir: '/nowhere' };
    for (let i = 0; i < 100; i++) {
      const answer = overviewTrend(project, reader.read, at7);
      if (!answer.pending) return [answer.title, ...answer.figures.map((f) => f.html), answer.note].join(' ');
      await new Promise((r) => setImmediate(r));
    }
    throw new Error('the trend is still being read');
  };
  const marked = () => trendReader(weeks, { releases: [[{ release: 'hornbook-0.12.320', at: '2026-11-19T10:00:00.000Z' }]] });
  await withPage(t, marked(), async ({ at }) => {
    const top = dash((await trended(at('/p/shop/metrics'))).body);
    const line = panelOf(top, 'line-chart');
    assert.equal(times(line), 1, 'once in the build-time chart');
    assert.equal(times(top.replace(line, '')), 1, 'once at the six small lines');
  }, FIXED);
  assert.equal(times(await trendAnswer(marked())), 1, "once under the trend of all projects");
  const unmarked = () => {
    const { read } = trendReader(weeks);
    return fakeReader(async (args) => { const report = await read(null, args); if (!args.length) report.projects[0].releases = []; return report; });
  };
  await withPage(t, unmarked(), async ({ at }) => {
    assert.doesNotMatch(seen(dash((await trended(at('/p/shop/metrics'))).body).split('<h1>Metrics</h1>')[1]), /release/i, 'no mark, no word');
  }, FIXED);
  assert.ok(!/release/i.test(seen(await trendAnswer(unmarked()))), 'nor under the trend of all projects');
});

test('The rate and cost of all projects side by side: a project whose runs all have an unknown setup gets its rate and its cost', async () => {
  const report = groupsReport([['none', 9], ['unknown', 4]], [row('quality.first_pass_builds', 'unknown', 0.75)]);
  report.projects[0].current.headline = { unknown: { leadTime: { value: null }, usdPerTask: { value: 2.5, sampleSize: 4 }, buildDays: [] } };
  const project = { key: 'shop', dir: '/nowhere' };
  overviewHeadline(project, async () => report, Date.now());
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(overviewHeadline(project, async () => report, Date.now()), { rate: '75%', cost: '$2.50', noBuilds: false });
});

test('trend reads pending or failed: the tiles and charts stay, a pending read is noted, a failed one is named once', async (t) => {
  const weeks = Array.from({ length: 6 }, (_, i) => full(i));
  let release;
  const gate = new Promise((r) => { release = r; });
  await withPage(t, trendReader(weeks, { hold: () => gate }), async ({ at }) => {
    const { body } = await settled(at('/p/shop/metrics'));
    const top = dash(body);
    // DH-1748: the pending trend is a marked part with its clock, and the page does not reload.
    assert.match(top, /<div id="metrics-trend" data-pending>[\s\S]*<p class="trend-note">The trend is being read for the weeks [^<]*: <time class="ticking" datetime="[^"]+">/);
    assert.ok(!top.includes('http-equiv="refresh"'));
    assert.match(tile(top, 'Cost per task'), /\$7\.10/, 'the tiles render while the trend is read');
    assert.match(top, /class="line-chart"/);
    assert.match(top, /class="bar-chart"/);
    assert.ok(!top.includes('<svg class="trend-line"'), 'no trend line before any week is read');
    release();
  }, FIXED);

  // The oldest read is pending (DH-1571: the reads run one at a time, so a held one waits for none behind it): the other
  // weeks are drawn, with a gap for its two, and it is named once.
  let oldest;
  const held = new Promise((r) => { oldest = r; });
  await withPage(t, trendReader(weeks, { hold: (k) => (k === 2 ? held : null) }), async ({ at }) => {
    let top = '';
    for (let i = 0; i < 200 && !top.includes('data-week="2"'); i++) top = dash((await settled(at('/p/shop/metrics'))).body);
    assert.deepEqual(trendOf(tile(top, 'Cost per task')).points, [[2, 3], [3, 4], [4, 5], [5, 6]], 'the settled weeks are drawn');
    assert.equal(top.split('The trend is being read').length - 1, 1, 'the pending read is noted once');
    assert.match(top, /Oct 21 to Nov 3/, 'the note names the weeks being read');
    oldest();
  }, FIXED);

  let failed = false;
  const hold = (k) => { if (k === 2 && !failed) { failed = true; throw new Error('hb: x\nhb metrics: trend refused'); } return null; };
  const reader = trendReader(weeks, { hold });
  await withPage(t, reader, async ({ at }) => {
    let top = '';
    for (let i = 0; i < 200 && !top.includes('trend refused'); i++) top = dash((await settled(at('/p/shop/metrics'))).body);
    assert.equal(top.split('trend refused').length - 1, 1, 'the error is named once');
    assert.match(top, /hb metrics could not be read: hb metrics: trend refused/);
    assert.match(tile(top, 'Median lead time'), /2 h 30 min/, 'the rest of the dashboard stays');
    assert.deepEqual(trendOf(tile(top, 'Cost per task')).points, [[2, 3], [3, 4], [4, 5], [5, 6]], 'the other weeks are drawn');
    const again = dash((await trended(at('/p/shop/metrics'))).body);
    assert.ok(!again.includes('trend refused'), 'the next request reads it again');
    assert.equal(reader.calls.filter((c) => JSON.stringify(c) === JSON.stringify(TREND[2])).length, 2, 'the failed read is retried once');
  }, FIXED);
});

// ---- DH-1474: Metrics answers from kept reads, shows a missing "before" quietly and folds the cohort list ---------------

test('kept reads: the first request reads the default report, the comparison and the three trend reads, and a later request adds no read', async (t) => {
  const reader = dashReader();
  await withPage(t, reader, async ({ at }) => {
    assert.deepEqual(reader.calls, [], 'the page start makes no read');
    await trended(at('/p/shop/metrics'));
    assert.deepEqual(reader.calls, [[], COMPARE, ...TREND], 'the first request makes the five reads');
    const { body } = await trended(at('/p/shop/metrics'));
    assert.deepEqual(reader.calls, [[], COMPARE, ...TREND], 'a later request to /p/shop/metrics adds no call');
    assert.match(body, /<h2>Model comparison<\/h2><p class="subtitle">/, 'the comparison is drawn');
    assert.match(body, /<svg class="trend-line"/, 'the trend is drawn');
  }, FIXED);
});

test('dashboard questions: a "before" value that is null or has no row reads "no earlier data", muted; a missing current value keeps its badge', async (t) => {
  const reader = editedReader((report) => {
    const p = report.projects[0];
    p.previous.headline[OPUS].leadTime = { value: null, sampleSize: 0 };
    p.current.headline[OPUS].usdPerTask = { value: null, sampleSize: 0 };
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    for (const label of ['Median lead time', 'First-pass build rate']) {
      const line = change(tile(top, label));
      assert.equal(line, '<span class="meta">no earlier data</span>', `${label}: a missing "before" reads no earlier data, muted`);
      assert.ok(hover(tile(top, label)).some((l) => l.endsWith(' now, no earlier data')), `${label}: and so does the hover finding`);
    }
    // DH-1852: the change line reads what the figure was, with no word.
    const cost = tile(top, 'Cost per task');
    assert.equal(change(cost), 'was $5.00', 'a missing current value gives no word');
    assert.match(cost, /<span class="tile-value"><span class="gap">missing<\/span><\/span>/, 'a missing current value keeps its gap badge');
    assert.ok(hover(cost).includes('missing now, $5.00 before'), 'the hover finding names both');
  });
});

test('dashboard questions: with 24 ran cohorts the panel draws the 8 largest, each name on one line, and folds the other 16 with their run counts', async (t) => {
  const reader = editedReader((report) => {
    const p = report.projects[0];
    p.cohorts = Array.from({ length: 24 }, (_, i) => ({ key: `hornbook-task.review=claude/model-${i} high`, workflow: 'hornbook-task', steps: [step(`model-${i}`, 'high', 'frontier')] }));
    p.cohorts[23].steps.push({ ...step('model-x', 'medium', 'small'), step: 'fix' });
    p.current.rows = p.cohorts.map((c, i) => row('runs.count', c.key, i + 1));
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const panel = panelOf(dash((await settled(at('/p/shop/metrics'))).body), 'cohort-chart');
    assert.equal(panel.match(/<span class="cohort-bar" /g)?.length, 8, '8 bars');
    const drawn = [...panel.matchAll(/<span class="cohort-model" title="[^"]*">([^<]*)<\/span><span class="bar-row"><span class="cohort-bar" /g)];
    assert.equal(drawn.length, 8, 'every drawn name is one line above its bar');
    assert.ok(!panel.includes('cohort-setup'), 'no second line');
    assert.deepEqual(drawn.map((m) => m[1]), ['Builds · model-23 high + model-x medium', ...[22, 21, 20, 19, 18, 17, 16].map((i) => `Builds · model-${i} high`)], 'the 8 largest, the work then each setup');
    assert.deepEqual([...panel.matchAll(/<span class="value">([^<]+)<\/span>/g)].map((m) => m[1]), ['24', '23', '22', '21', '20', '19', '18', '17']);
    const folds = [...panel.matchAll(/<details([^>]*)>([\s\S]*?)<\/details>/g)];
    assert.equal(folds.length, 1, 'one fold');
    assert.ok(!/\bopen\b/.test(folds[0][1]), 'the fold is closed');
    const entries = [...folds[0][2].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
    assert.equal(entries.length, 16, 'the fold holds the other 16');
    assert.match(entries[0], /^<span title="[^"]*">Builds · model-15 high<\/span> <span class="meta">16 runs<\/span>$/, 'each with its name and run count');
    assert.match(entries.at(-1), /^<span title="[^"]*">Builds · model-0 high<\/span> <span class="meta">1 runs?<\/span>$/);
  });
});

test('dashboard charts: with 99 releases in the period every day is marked with its count and a closed fold lists them by day', async (t) => {
  const reader = editedReader((report) => {
    const start = Date.parse('2026-11-24T00:00:00.000Z');
    report.projects[0].releases = [{ release: 'hornbook-0.12.199', at: '2026-11-20T10:00:00.000Z' },
      ...Array.from({ length: 99 }, (_, i) => ({ release: `hornbook-0.12.${200 + i}`, at: new Date(start + i * 1.5 * HOUR).toISOString() }))];
    return report;
  });
  await withPage(t, reader, async ({ at }) => {
    const top = dash((await settled(at('/p/shop/metrics'))).body);
    const panel = lineOf(top);
    assert.deepEqual(countsOf(top), ['16', '16', '16', '16', '16', '16', '3'], 'each day says how many releases it had');
    assert.ok(!/class="axis count[^"]*wide/.test(panel), 'over 7 days every count fits on a narrow chart');
    assert.match(panel, /<line class="release"[^>]*><title>Nov 30 · 3 releases: 0\.12\.296, 0\.12\.297, 0\.12\.298<\/title><\/line>/);
    const fold = foldOf(top);
    assert.equal(fold.open, false, 'the fold is closed');
    assert.equal(fold.summary, '99 releases on 7 days');
    assert.equal(fold.lines.length, 7, 'one line per release day');
    assert.equal(fold.lines[0], `Nov 24 · ${Array.from({ length: 16 }, (_, i) => `0.12.${200 + i}`).join(', ')}`, 'oldest first, every release named');
    assert.ok(!panel.includes('more in this period'), 'no release is only counted');
    assert.ok(!panel.includes('earlier'), 'never "earlier"');
    assert.ok(!panel.includes('0.12.199'), 'a release outside the period does not appear');
  });
});

// DH-1939: the coordinator's 30-day look at 1440 px (chart 477 px wide) and 390 px (chart 283 px) found counts that ran
// together and one that covered the top axis label. Each shown count, 9 px a digit of 12 px type (two bold digits measure
// 16.7 px), keeps clear of the others and of the top axis label at both widths, with one release day a day.
test('dashboard charts: over 7, 14 and 29 days the shown counts overlap neither each other nor the top axis label at 477 and 283 px', async (t) => {
  for (const n of [7, 14, 29]) {
    const first = Date.parse('2026-11-02T00:00:00.000Z');
    const reader = editedReader((report) => {
      const p = report.projects[0];
      Object.assign(p.current, { since: new Date(first).toISOString(), until: new Date(first + n * 86400000).toISOString() });
      p.current.headline[OPUS].buildDays = days('2026-11-02', Array.from({ length: n }, (_, d) => 300000 + d * 1000));
      let k = 0;
      p.releases = Array.from({ length: n }, (_, d) => Array.from({ length: 10 + (d % 16) }, (_, h) => ({ release: `hornbook-0.13.${k++}`, at: new Date(first + d * 86400000 + h * HOUR).toISOString() }))).flat();
      return report;
    });
    await withPage(t, reader, async ({ at }) => {
      const top = dash((await settled(at('/p/shop/metrics'))).body);
      const panel = lineOf(top);
      assert.equal(svgOf(panel, 'line-chart').match(/<line class="release"/g)?.length, n, `${n} days: every release day keeps its line`);
      assert.equal(foldOf(top).lines.length, n, `${n} days: the fold names every release day`);
      const topY = [...panel.matchAll(/<span class="axis y" style="right:([\d.]+)%;top:([\d.]+)%">/g)].sort((a, b) => a[2] - b[2])[0];
      const counts = [...panel.matchAll(/<span class="(axis count[^"]*)" style="left:([\d.]+)%[^"]*">(\d+)<\/span>/g)].map((m) => ({ cls: m[1].split(' '), left: Number(m[2]), text: m[3] }));
      for (const [px, least] of [[477, Math.min(n, 10)], [283, Math.min(n, 5)]]) {
        // Below 400 px of chart a `wide` count is hidden, as the style's container rule says.
        const shown = counts.filter((c) => px >= 400 || !c.cls.includes('wide')).map((c) => {
          const w = 9 * c.text.length, at = (c.left * px) / 100;
          return c.cls.includes('start') ? [at, at + w] : [at - w / 2, at + w / 2];
        });
        assert.ok(shown.length >= least, `${n} days at ${px} px: ${shown.length} counts shown, at least ${least}`);
        assert.ok(shown[0][0] >= px - (Number(topY[1]) * px) / 100, `${n} days at ${px} px: the first count clears the top axis label`);
        shown.slice(1).forEach(([l], i) => assert.ok(l >= shown[i][1], `${n} days at ${px} px: count ${i + 2} clears count ${i + 1}`));
      }
    });
  }
  assert.match(METRICS_VIEW.style, /@container \(max-width:399px\)\{\.line-plot \.axis\.count\.wide\{display:none\}\}/, 'wide counts hide on a chart under 400 px');
});

// DH-1903: the Metrics style is served on every page, so its chart sizing must not reach the step graph's edge layer,
// which sits in a shared panel on a run's page and a workflow's page.
test('metrics style: the chart sizing reaches only the Metrics chart panels, never every svg in a shared panel', () => {
  const rules = [...METRICS_VIEW.style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(/,(?![^(]*\))/).map((s) => s.trim()), body: m[2] }));
  const bare = rules.flatMap((r) => r.selectors).filter((s) => /(^|\s)\.panel\s+svg\b/.test(s));
  assert.deepEqual(bare, [], 'no rule selects every svg inside any .panel');
  const line = rules.find((r) => r.selectors.some((s) => /\bsvg\b/.test(s) && /\.line(?![\w-])/.test(s)));
  assert.ok(line, 'a rule sizes the svg in the Metrics line chart panel');
  assert.match(line.body, /(^|;)width:100%/, 'the line chart is as wide as its panel');
  assert.match(line.body, /(^|;)height:auto/, 'the line chart keeps its natural height');
});
