// DH-1852: a Metrics tile shows its label, its figure, on the four comparing tiles one `was … · better|worse|same` line,
// and its six-week line; the question, sample note, now-and-before finding and six-week caption sit in its hover title.
// The view's route is called in-process with fixture reports (no hb metrics child, no server, no network).
import assert from 'node:assert/strict';
import test from 'node:test';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';

const DAY = 86400000;
const HOUR = 3600000;
const NOW = Date.parse('2026-12-09T15:00:00Z');
const KEY = 'hornbook-task.implement=claude/claude-opus-5-5 high';
const MEASURES = {
  'quality.first_pass_builds': { name: 'First-pass build rate', definition: 'd', unit: 'rate', source: 's' },
  'quality.review_rounds': { name: 'Review rounds', definition: 'd', unit: 'rounds', source: 's' },
  'task.usd': { name: 'USD per task', definition: 'd', unit: 'USD', source: 's' },
  'runs.count': { name: 'Runs', definition: 'd', unit: 'runs', source: 's' },
  'timing.suite.ms': { name: 'Suite time', definition: 'd', unit: 'ms', source: 's' },
};
const row = (measureId, value, cohort = KEY, dimensions = {}) => ({ measureId, cohort, dimensions, value, sampleSize: 4, eligibleCount: 4, sourceCoverage: 'complete' });

// One window of the shown cohort; a key left out gives no row or a null headline value.
function windowOf(since, until, { usd, pass, rounds, lead, cost, suite } = {}) {
  const rows = [row('runs.count', 5)];
  if (usd !== undefined) rows.push(row('task.usd', usd));
  if (pass !== undefined) rows.push(row('quality.first_pass_builds', pass));
  if (rounds !== undefined) rows.push(row('quality.review_rounds', rounds));
  if (suite !== undefined) rows.push(row('timing.suite.ms', suite, 'none', { tier: 'full', check: 'test' }));
  return { since, until, rows, headline: { [KEY]: { leadTime: { value: lead ?? null, sampleSize: 4 }, usdPerTask: { value: cost ?? null, sampleSize: 4 }, buildDays: [] } } };
}
function reportOf(now, before) {
  return {
    schemaVersion: 2, measures: MEASURES,
    projects: [{
      project: '/p', coverage: {}, cohortChange: { onlyCurrent: [], onlyPrevious: [] },
      cohorts: [{ key: KEY, workflow: 'hornbook-task', steps: [{ step: 'implement', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }],
      current: windowOf('2026-12-02T00:00:00.000Z', '2026-12-09T00:00:00.000Z', now),
      previous: windowOf('2026-11-25T00:00:00.000Z', '2026-12-02T00:00:00.000Z', before),
    }],
  };
}
// A trend read (`--since`, `--until`): every figure rises week by week, and one release falls in the newest week.
function trendOf(args) {
  const since = Date.parse(`${args[1]}T00:00:00Z`);
  const n = (since - Date.parse('2026-10-01T00:00:00Z')) / DAY / 7;
  const week = (k) => ({ usd: k, pass: k / 20, rounds: 1 + k / 10, lead: k * HOUR, cost: k, suite: k * 60000 });
  const iso = (ms) => new Date(ms).toISOString();
  const report = reportOf();
  const p = report.projects[0];
  p.previous = windowOf(iso(since), iso(since + 7 * DAY), week(n));
  p.current = windowOf(iso(since + 7 * DAY), iso(since + 14 * DAY), week(n + 1));
  p.releases = [{ release: 'hornbook-0.12.400', at: '2026-12-05T10:00:00.000Z' }];
  return report;
}
const readerOf = (report) => async (project, args) => {
  if (args.includes('--view')) return { schemaVersion: 2, projects: [{ project: '/p', coverage: {}, since: '2026-12-02T00:00:00.000Z', until: '2026-12-09T00:00:00.000Z', columns: [] }] };
  return args.length ? trendOf(args) : report;
};
async function render(read) {
  const project = { key: 'shop', dir: '/nowhere' };
  for (let i = 0; i < 100; i++) {
    const html = await METRICS_VIEW.route({ project, parts: ['p', 'shop', 'metrics'], query: new URLSearchParams(), ctx: { now: NOW }, metrics: read });
    if (!html.includes(' data-pending>')) return html;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('/p/shop/metrics still has a read pending');
}

// Each tile as { visible, title, html }: `visible` the text a person sees (no tags, no `title` attribute, no SVG
// `<title>` tooltip), `title` the tile's own hover text decoded.
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function tilesOf(html) {
  return Object.fromEntries([...html.matchAll(/<div class="tile"([^>]*)>([\s\S]*?)<\/div>/g)].map(([, attrs, inner]) => {
    const visible = decode(inner.replace(/<title>[\s\S]*?<\/title>/g, '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    const label = inner.match(/<span class="label">([^<]*)<\/span>/)?.[1];
    return [label, { visible, title: decode(attrs.match(/ title="([^"]*)"/)?.[1] ?? ''), html: inner }];
  }));
}

const NOW_FIGURES = { usd: 12.5, pass: 0.8, rounds: 1.5, lead: 2 * HOUR, cost: 9, suite: 450000 };
const BEFORE = { usd: 8, pass: 0.5, rounds: 2, lead: 2 * HOUR, cost: 6, suite: 400000 };

test('a tile shows only its label, its figure, the change line on the four comparing tiles, and its line', async () => {
  const tiles = tilesOf(await render(readerOf(reportOf(NOW_FIGURES, BEFORE))));
  assert.deepEqual(Object.fromEntries(Object.entries(tiles).map(([label, t]) => [label, t.visible])), {
    'Median lead time': 'Median lead time 2 h 00 min was 2 h 00 min · same',
    'First-pass build rate': 'First-pass build rate 80% was 50% · better',
    'Median review rounds': 'Median review rounds 1.5',
    'Cost per task of this cohort': 'Cost per task of this cohort $9.00 was $6.00 · worse',
    'Spend of this cohort': 'Spend of this cohort $12.50 was $8.00 · worse',
    'Suite time': 'Suite time 7 min 30 s',
  });
  for (const [label, t] of Object.entries(tiles)) {
    assert.match(t.html, /<svg class="trend-line"/, `${label} has its six-week line`);
    assert.ok(t.html.indexOf('class="label"') < t.html.indexOf('class="tile-value"') && (!t.html.includes('tile-change') || t.html.indexOf('class="tile-value"') < t.html.indexOf('class="tile-change"')), `${label}: label, figure, change line in order`);
    assert.ok(t.html.lastIndexOf('<svg class="trend-line"') > t.html.lastIndexOf('</span>'), `${label}: the line comes last`);
  }
});

test('the change line: no previous figure reads no earlier data, muted; a missing current figure reads was and no word', async () => {
  const tiles = tilesOf(await render(readerOf(reportOf({ ...NOW_FIGURES, cost: undefined }, { ...BEFORE, pass: undefined }))));
  assert.equal(tiles['First-pass build rate'].visible, 'First-pass build rate 80% no earlier data');
  assert.match(tiles['First-pass build rate'].html, /<span class="meta">no earlier data<\/span>/, 'muted');
  assert.equal(tiles['Cost per task of this cohort'].visible, 'Cost per task of this cohort missing was $6.00');
  assert.match(tiles['Cost per task of this cohort'].html, /<span class="gap">missing<\/span>/, 'the figure reads missing as before');
});

test('the hover title holds the question, sample, finding and six-week caption as plain text; the non-comparing tiles have no finding', async () => {
  const tiles = tilesOf(await render(readerOf(reportOf(NOW_FIGURES, BEFORE))));
  const rate = tiles['First-pass build rate'].title;
  for (const part of ['Do more pass first time?', 'sample 4', '80% now, 50% before · higher, better', 'Six weeks: higher']) {
    assert.ok(rate.includes(part), `the First-pass build rate title holds "${part}": ${rate}`);
  }
  const rounds = tiles['Median review rounds'].title;
  assert.ok(rounds.includes('sample 4') && rounds.includes('Six weeks: higher'), `the Median review rounds title holds its sample and caption: ${rounds}`);
  assert.ok(!/now|before/.test(rounds), `and no finding: ${rounds}`);
  assert.ok(tiles['Suite time'].title.includes("the project's full-suite time"), 'Suite time holds its suite note');
  assert.ok(!/now|before/.test(tiles['Suite time'].title), 'and no finding');
  for (const [label, t] of Object.entries(tiles)) {
    assert.ok(t.title && !/[<>]/.test(t.title), `${label}: the title is plain text: ${t.title}`);
    for (const hidden of ['?', 'sample', ' now, ', 'Six weeks:']) assert.ok(!t.visible.includes(hidden), `${label}: "${hidden}" is not visible: ${t.visible}`);
  }
});

test('the six-week line fills its width with round points, its release ticks are short marks under the line, each with its hover title', async () => {
  const tiles = tilesOf(await render(readerOf(reportOf(NOW_FIGURES, BEFORE))));
  const { html } = tiles['Cost per task of this cohort'];
  assert.match(html, /<svg class="trend-line" width="100%" height="(\d+)"/, 'the line is as wide as its box, at a fixed height');
  const height = Number(html.match(/<svg class="trend-line" width="100%" height="(\d+)"/)[1]);
  assert.match(html, /<svg viewBox="0 0 100 \d+" preserveAspectRatio="none"[^>]*><path class="trend-series" d="[^"]+" vector-effect="non-scaling-stroke"\/><\/svg>/, 'only the series stretches with the width');
  const points = [...html.matchAll(/<circle class="trend-point" data-week="\d" data-value="[^"]+" cx="([\d.]+)%" cy="([\d.]+)" r="(\d+)"><title>[^<]+<\/title><\/circle>/g)];
  assert.equal(points.length, 6, 'six round points, each with its title');
  const lowest = Math.max(...points.map((m) => Number(m[2]) + Number(m[3])));
  const ticks = [...html.matchAll(/<line class="trend-release" data-week="\d" x1="([\d.]+)%" x2="\1%" y1="([\d.]+)" y2="([\d.]+)"><title>Release [^<]+<\/title><\/line>/g)];
  assert.ok(ticks.length >= 1, 'the release has its tick with its title');
  for (const [, , y1, y2] of ticks) {
    assert.ok(Number(y1) > lowest && Number(y2) === height, `the tick runs from ${y1} to the foot ${y2}, below the lowest point at ${lowest}`);
  }
});

test('a figure keeps each number on the line of its unit: no ordinary space follows a number in the tile value', async () => {
  const tiles = tilesOf(await render(readerOf(reportOf({ ...NOW_FIGURES, lead: (11 * 60 + 14) * 60000, suite: (30 * 60 + 29) * 1000 }, BEFORE))));
  for (const [label, figure] of [['Median lead time', '11\u00a0h 14\u00a0min'], ['Suite time', '30\u00a0min 29\u00a0s']]) {
    const value = tiles[label].html.match(/<span class="tile-value">([^<]*)<\/span>/)?.[1];
    assert.equal(value, figure, `${label}: each number joined to its unit by a no-break space, the parts by an ordinary one`);
    assert.doesNotMatch(value, /\d [^\d\s]/, `${label}: no ordinary space between a number and its unit`);
  }
});

// DH-2884: the numbers cover one group's runs, so the line above them says which and how many of all.
test('one line above the tiles names the group and its share of all runs; a group that ran only in the period before is neither offered nor counted', async () => {
  const report = reportOf(NOW_FIGURES, BEFORE);
  const p = report.projects[0];
  const GONE = 'hornbook-groom.draft=claude/claude-sonnet-5-5 medium';
  p.cohorts.push({ key: GONE, workflow: 'hornbook-groom', steps: [{ step: 'draft', provider: 'claude', model: 'claude-sonnet-5-5', class: 'mid', effort: 'medium' }] }, { key: 'none', steps: [] });
  p.current.rows.find((r) => r.measureId === 'runs.count').value = 312;
  p.current.rows.push(row('runs.count', 333, 'none'), row('task.usd', 4, GONE), row('task.usd', 6, 'mixed'));
  p.previous.rows.push(row('runs.count', 9, GONE));
  const html = await render(readerOf(report));
  assert.equal(html.split('312 of 645 runs').length - 1, 1, 'the share stands once');
  const line = html.slice(html.indexOf('<span class="label">Cohort</span>'), html.indexOf('class="tile"'));
  assert.ok(line.includes('312 of 645 runs'), 'before the first tile');
  assert.match(line, />Builds · claude-opus-5-5 high<\/a>/, 'beside the name of the group');
  assert.match(line, /<summary>Other cohorts \(1\)<\/summary>/, 'one other group ran');
  assert.match(line, /cohort=none"/, 'the runs without model work are offered');
  assert.ok(!html.includes('>Grooms · '), 'the group that did not run in this period is offered nowhere');
});
