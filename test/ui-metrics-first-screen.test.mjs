// DH-1747: the Metrics first screen. The view's route is called in-process with fixture reports (no hb metrics child, no
// server, no network): a Spend tile, a better or worse word on each comparison, a build-time chart whose count, legend and
// axis agree, ladder links that carry the choice they name, and the tiles before the Period picker, after the line of their cohort (DH-2884).
import assert from 'node:assert/strict';
import test from 'node:test';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';

const DAY = 86400000;
const HOUR = 3600000;
const NOW = Date.parse('2026-12-09T15:00:00Z');
const KEY = 'hornbook-task.implement=claude/claude-opus-5-5 high';
const MEASURES = {
  'quality.first_pass_builds': { name: 'First-pass build rate', definition: 'd', unit: 'rate', source: 's' },
  'task.usd': { name: 'USD per task', definition: 'd', unit: 'USD', source: 's' },
  'runs.count': { name: 'Runs', definition: 'd', unit: 'runs', source: 's' },
};
const row = (measureId, value, dimensions = {}) => ({ measureId, cohort: KEY, dimensions, value, sampleSize: 4, eligibleCount: 4, sourceCoverage: 'complete' });
const implement = (provider, model, cls, effort) => ({ step: 'implement', provider, model, class: cls, effort });

// One window of the shown cohort: `usd` is its whole task.usd row, `pass` its whole first-pass row, `lead` and `cost` its
// headline values, `days` its build days.
function windowOf(since, until, { usd, pass, lead, cost, days = [] } = {}) {
  const rows = [row('runs.count', 5)];
  if (usd !== undefined) rows.push(row('task.usd', usd), row('task.usd', 99, { node: 'implement' }));
  if (pass !== undefined) rows.push(row('quality.first_pass_builds', pass));
  return { since, until, rows, headline: { [KEY]: { leadTime: { value: lead ?? null, sampleSize: 4 }, usdPerTask: { value: cost ?? null, sampleSize: 4 }, buildDays: days } } };
}
function reportOf(now = {}, before = {}, extra = {}) {
  return {
    schemaVersion: 2, measures: MEASURES,
    projects: [{
      project: '/p', coverage: {}, cohortChange: { onlyCurrent: [], onlyPrevious: [] },
      cohorts: [{ key: KEY, workflow: 'hornbook-task', steps: [implement('claude', 'claude-opus-5-5', 'frontier', 'high')] }],
      current: windowOf('2026-12-02T00:00:00.000Z', '2026-12-09T00:00:00.000Z', now),
      previous: windowOf('2026-11-25T00:00:00.000Z', '2026-12-02T00:00:00.000Z', before),
      ...extra,
    }],
  };
}
// A trend read (`--since`, `--until`): cost per task rises by one a week.
function trendOf(args) {
  const since = Date.parse(`${args[1]}T00:00:00Z`);
  const cost = (since - Date.parse('2026-10-01T00:00:00Z')) / DAY;
  const iso = (ms) => new Date(ms).toISOString();
  const report = reportOf();
  const p = report.projects[0];
  p.previous = windowOf(iso(since), iso(since + 7 * DAY), { cost });
  p.current = windowOf(iso(since + 7 * DAY), iso(since + 14 * DAY), { cost: cost + 7 });
  return report;
}
const readerOf = (report) => async (project, args) => {
  if (args.includes('--view')) return { schemaVersion: 2, projects: [{ project: '/p', coverage: {}, since: '2026-12-02T00:00:00.000Z', until: '2026-12-09T00:00:00.000Z', columns: [] }] };
  return args.length ? trendOf(args) : report;
};

// Renders an address of a new project until no read is pending.
async function render(read, tail = '', search = '') {
  const project = { key: 'shop', dir: '/nowhere' };
  const parts = ['p', 'shop', 'metrics', ...(tail ? [tail] : [])];
  for (let i = 0; i < 100; i++) {
    const html = await METRICS_VIEW.route({ project, parts, query: new URLSearchParams(search), ctx: { now: NOW }, metrics: read });
    if (!html.includes(' data-pending>')) return html;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`/p/shop/metrics/${tail} still has a read pending`);
}
const tile = (html, label) => {
  // DH-2884: two labels also say whose they are.
  const at = html.search(new RegExp(`<span class="label">${label}(?: of this cohort)?</span>`));
  assert.ok(at >= 0, `the dashboard has the ${label} tile`);
  return html.slice(html.lastIndexOf('<div class="tile"', at), html.indexOf('</div>', at));
};
// DH-1852: the tile's hover text, one line per detail; the finding is its line with `now,`, the six-week caption the
// line that starts `Six weeks:`, and the change line the visible `was … · better|worse|same`.
const hover = (html, label) => (tile(html, label).match(/^<div class="tile" title="([^"]*)"/)?.[1] ?? '').split('\n');
const findingOf = (html, label) => hover(html, label).find((l) => l.includes(' now, ')) ?? '';
const changeOf = (html, label) => tile(html, label).match(/<span class="tile-change">((?:<span[^>]*>[^<]*<\/span>|[^<])*)<\/span>/)?.[1] ?? '';

test('Spend: the shown cohort\'s whole task.usd row now and before, with a trend line', async () => {
  const html = await render(readerOf(reportOf({ usd: 12.5 }, { usd: 8 })));
  const spend = tile(html, 'Spend');
  assert.match(spend, /<span class="tile-value">\$12\.50<\/span>/, 'the whole row, not the node row');
  const finding = findingOf(html, 'Spend');
  assert.match(finding, /\$8\.00 before/);
  assert.match(finding, /\bhigher\b/);
  assert.match(finding, /\bhigher, worse$/, 'more spend is worse');
  assert.equal(changeOf(html, 'Spend'), 'was $8.00 · <span class="worse">worse</span>', 'the visible line says so');
  assert.match(spend, /<svg class="trend-line"/, 'the tile has a trend line');
});

test('Better or worse: each comparison and six-week caption names its direction and whether that is good', async () => {
  const html = await render(readerOf(reportOf({ lead: 2 * HOUR, pass: 0.8, cost: 9 }, { lead: 3 * HOUR, pass: 0.5, cost: 6 })));
  for (const [label, word, verdict] of [['Median lead time', 'lower', 'better'], ['First-pass build rate', 'higher', 'better'], ['Cost per task', 'higher', 'worse']]) {
    const finding = findingOf(html, label);
    assert.match(finding, new RegExp(`\\b${word}\\b`), `${label} keeps its direction word: ${finding}`);
    assert.match(finding, new RegExp(`\\b${word}, ${verdict}$`), `${label} is ${verdict}: ${finding}`);
    assert.match(changeOf(html, label), new RegExp(`^was [^<]+ · <span class="${verdict}">${verdict}</span>$`), `${label}: the visible line says ${verdict}`);
  }
  const caption = hover(html, 'Cost per task').find((l) => l.startsWith('Six weeks:')) ?? '';
  assert.match(caption, /\bhigher\b/, `the cost rose over six weeks: ${caption}`);
  assert.match(caption, /\bhigher \([^)]*\), worse,/, 'a rising cost is worse');
});

test('Chart agrees: a 7-day window touching 8 UTC days counts, names and labels the 8 drawn days', async () => {
  const days = Array.from({ length: 8 }, (_, i) => ({ day: new Date(Date.parse('2026-12-02T00:00:00Z') + i * DAY).toISOString().slice(0, 10), value: 60000 * (i + 1) }));
  const report = reportOf({ days }, {});
  Object.assign(report.projects[0].current, { since: '2026-12-02T10:00:00.000Z', until: '2026-12-09T10:00:00.000Z' });
  Object.assign(report.projects[0].previous, { since: '2026-11-25T10:00:00.000Z', until: '2026-12-02T10:00:00.000Z' });
  const html = await render(readerOf(report));
  const panel = html.slice(html.indexOf('<section class="panel line"'), html.indexOf('</section>', html.indexOf('<section class="panel line"')));
  assert.ok(panel.includes('Builds on 8 of 8 days'), 'the count is over the drawn days');
  const legend = panel.match(/<span class="solid">[^<]*?(\w{3} \d+) to (\w{3} \d+)<\/span>/);
  assert.ok(legend, `the legend names its dates: ${panel.slice(0, 400)}`);
  const axis = [...panel.matchAll(/<span class="axis x[^"]*"[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual([legend[1], legend[2]], [axis[0], axis.at(-1)], 'the legend\'s first and last dates are the axis ends');
});

test('Every choice works: each Step, Model and Class link carries the value its label names', async () => {
  const report = reportOf();
  report.projects[0].cohorts = [
    { key: 'a', workflow: 'hornbook-task', steps: [implement('claude', 'claude-opus-5-5', 'frontier', 'high'), { ...implement('claude', 'claude-opus-5-5', 'frontier', 'high'), step: 'review' }] },
    { key: 'b', workflow: 'hornbook-task', steps: [implement('codex', 'gpt-6.2-sol', 'frontier', 'high'), { ...implement('claude', 'claude-sonnet-5-5', 'mid', 'medium'), step: 'review' }] },
  ];
  const read = readerOf(report);
  const seen = { Step: 0, Model: 0, Class: 0 };
  for (const view of ['effort-ladder', 'class-ladder', 'provider']) {
    for (const search of ['', 'step=hornbook-task.review']) {
      const html = await render(read, view, search);
      for (const [, name, links] of html.matchAll(/<div class="picker"><span class="label">(\w+)<\/span>([\s\S]*?)<\/div>/g)) {
        for (const [, href, label] of links.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)) {
          const query = new URL(href.replaceAll('&amp;', '&'), 'http://x').searchParams;
          assert.equal(query.get(name.toLowerCase()), label, `${view}?${search}: the ${name} link "${label}" carries it: ${href}`);
          if (name !== 'Step') assert.equal(query.get('step'), search ? 'hornbook-task.review' : 'hornbook-task.implement', `a ${name} link keeps the chosen step`);
          seen[name] += 1;
        }
      }
    }
  }
  assert.ok(seen.Step >= 12 && seen.Model >= 4 && seen.Class >= 2, `each kind of link was checked: ${JSON.stringify(seen)}`);
});

test('Tiles first: the first tile comes before the Period picker and after the line that names its cohort', async () => {
  const html = await render(readerOf(reportOf({ usd: 1, pass: 0.5, lead: HOUR, cost: 1 }, {})));
  const first = html.indexOf('class="tile"');
  const periodAt = html.indexOf('<span class="label">Period</span>');
  const cohortAt = html.indexOf('<span class="label">Cohort</span>');
  assert.ok(first >= 0 && periodAt >= 0 && cohortAt >= 0, 'the page has tiles and both pickers');
  assert.ok(first < periodAt, 'the tiles come before the Period picker');
  assert.ok(cohortAt < first, 'the line that says whose numbers they are comes before the tiles');
});
