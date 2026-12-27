// The rate, the cost and the six-week trend of several projects side by side (DH-1438, DH-1603, DH-2959), drawn in process
// by src/ui-metrics-projects.mjs from a fake reader on a fixed clock. No server, no `hb metrics` process and no network.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';
import { SIDE_STYLE, sideBySide } from '../src/ui-metrics-projects.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-01T15:00:00Z'), HOUR = 3600000;
// The three weekly reads of the trend for NOW, newest first: each answers its week and the week before it.
const WEEKLY = [['--since', '2026-11-25', '--until', '2026-12-02'], ['--since', '2026-11-11', '--until', '2026-11-18'], ['--since', '2026-10-28', '--until', '2026-11-04']];
const COHORT = 'hornbook-task.review=claude/claude-opus-5-5 high';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const row = (measureId, value) => ({ measureId, dimensions: {}, value, sampleSize: 1, cohort: COHORT });
// One week as { lead, pass, usd }; null is a week in which the cohort has no row.
const win = (w) => (w ? { rows: [row('runs.count', 1), ...(w.pass === undefined ? [] : [row('quality.first_pass_builds', w.pass)])], headline: { [COHORT]: { leadTime: { value: w.lead ?? null, sampleSize: 1 }, ...(w.usd !== undefined && { usdPerTask: { value: w.usd, sampleSize: 3 } }) } } } : { rows: [], headline: {} });
const report = (current, previous = null) => ({ schemaVersion: 2, measures: {}, projects: [{ cohorts: [{ key: COHORT, workflow: 'hornbook-task', steps: [{ step: 'review', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }], current: win(current), previous: win(previous) }] });
const hours = (list) => list.map((h) => (h === null ? {} : { lead: h * HOUR, pass: 0.5 }));

// Two projects or one, their reader and what it was asked. `weeks[key]` holds six weeks, oldest first; `now[key]` the last
// seven days; `hold(key, k)` (k -1 for the seven days, else the weekly read) may return a promise to wait on, or throw.
function panel(keys, { weeks = {}, now = {}, hold = () => null } = {}) {
  const calls = [], signal = new AbortController().signal;
  const projects = keys.map((key) => ({ key, name: key, ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-metrics-projects-none') }));
  const read = async (project, args) => {
    const k = WEEKLY.findIndex((a) => same(a, args));
    calls.push([project.key, args]);
    await hold(project.key, k);
    if (k >= 0) return report(weeks[project.key]?.[5 - 2 * k] ?? null, weeks[project.key]?.[4 - 2 * k] ?? null);
    if (args.length) return report(null);
    const answer = project.key in now ? now[project.key] : { lead: HOUR };
    return answer?.schemaVersion ? answer : report(answer);
  };
  const draw = () => sideBySide(projects, read, NOW, signal);
  // Draws until `done` holds; the fake reads settle within a few turns of the event loop.
  const until = async (done = (html) => !waits(html)) => {
    for (let i = 0; i < 200; i++) { const html = draw(); if (done(html)) return html; await new Promise((r) => { setImmediate(r); }); }
    return assert.fail('the comparison never settled');
  };
  return { calls, draw, until, read, projects, signal };
}
const waits = (html) => /class="[^"]*\bov-wait\b/.test(html);
const text = (html) => html.replace(/<[^>]+>/g, '');
const blocks = (html) => Object.fromEntries(html.split('<div class="ov-trend"><h4>').slice(1).map((b) => [b.slice(0, b.indexOf('</h4>')), b]));
// The rate and the cost of each project as { key: [[where it leads, what it says], ...] }.
const figures = (html) => Object.fromEntries([...html.split('</table>')[0].matchAll(/<tr><td[^>]*>([^<]*)<\/td>([\s\S]*?)<\/tr>/g)].map(([, key, cells]) => [key, [...cells.matchAll(/<td class="ov-num">([\s\S]*?)<span class="ov-label">/g)].map(([, c]) => [/href="([^"]*)"/.exec(c)?.[1] ?? null, text(c)])]));
function line(block, name) {
  const at = block.indexOf(`<span class="label">${name}</span>`), html = block.slice(at, block.indexOf('</figure>', at));
  assert.ok(at >= 0, `the line ${name}`);
  return { points: [...html.matchAll(/<circle class="trend-point" data-week="(\d)" data-value="([^"]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]), says: /<figcaption class="trend-finding">([\s\S]*?)<\/figcaption>/.exec(html)?.[1] ?? '' };
}

test('the trend names the model group, draws one point for each week with a value and says where the six weeks went', async () => {
  const own = [1, 2, null, 4, 5, 6].map((h, i) => (h === null ? {} : { lead: h * HOUR, pass: 0.9 - i / 10 }));
  const html = await panel(['shop', 'lab'], { weeks: { shop: own, lab: hours([3, 3, 3, 3, 3, 2]) } }).until();
  const { shop, lab } = blocks(html);
  assert.match(html, /<h3>Trend, last six weeks<\/h3>/);
  assert.ok(shop.includes('<p class="ov-trend-cohort">Builds · claude-opus-5-5 high</p>'));
  const time = line(shop, 'Median lead time'), rate = line(shop, 'First-pass build rate');
  assert.deepEqual(time.points, [[0, HOUR], [1, 2 * HOUR], [3, 4 * HOUR], [4, 5 * HOUR], [5, 6 * HOUR]], 'the week with no row is a gap');
  assert.match(time.says, /^Six weeks: higher \(\+500%\)/);
  assert.equal(rate.points.length, 5);
  assert.match(rate.says, /^Six weeks: lower /);
  assert.deepEqual(line(lab, 'Median lead time').points.map(([, v]) => v / HOUR), [3, 3, 3, 3, 3, 2], 'the other project has its own values');
});

test('each report of a project is read once, for this comparison and the page of Metrics together', async () => {
  const p = panel(['shop', 'lab'], { weeks: { shop: hours([1, 1, 1, 1, 1, 1]), lab: hours([3, 3, 3, 3, 3, 2]) } });
  const reads = () => ['shop', 'lab'].map((key) => [[], ...WEEKLY].map((args) => p.calls.filter(([k, a]) => k === key && same(a, args)).length));
  await p.until();
  assert.deepEqual(reads(), [[1, 1, 1, 1], [1, 1, 1, 1]]);
  await p.until();
  for (const project of p.projects) await METRICS_VIEW.route({ project, projects: p.projects, parts: ['p', project.key, 'metrics'], query: new URLSearchParams(), ctx: { now: NOW, ownRuns: async () => ({ runs: [] }) }, metrics: p.read, signal: p.signal });
  assert.deepEqual(reads(), [[1, 1, 1, 1], [1, 1, 1, 1]]);
});

test('a weekly report still being made keeps the place of the lines, a failed one is a gap with its reason, and the other project is drawn', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const hold = (key, k) => { if (key !== 'shop') return null; if (k === 1) throw new Error('ledger-unreadable-marker'); return k === 2 ? held : null; };
  const p = panel(['lab', 'shop'], { weeks: { shop: hours([1, 2, 3, 4, 5, 6]), lab: hours([2, 2, 2, 2, 2, 2]) }, hold });
  const { shop, lab } = blocks(await p.until((html) => html.includes('ledger-unreadable-marker') && !waits(blocks(html).lab)));
  assert.ok(waits(shop) && !shop.includes('<figure'));
  assert.match(shop, /<span class="gap">missing<\/span> The trend for the weeks Nov 4 to Nov 17: hb metrics could not be read: ledger-unreadable-marker/);
  assert.equal(line(lab, 'Median lead time').points.length, 6);
  release();
  const drawn = blocks(await p.until((html) => blocks(html).shop.includes('trend-line'))).shop;
  assert.deepEqual(line(drawn, 'Median lead time').points, [[0, HOUR], [1, 2 * HOUR], [4, 5 * HOUR], [5, 6 * HOUR]], 'no point for the two failed weeks, never a zero');
});

test('a project where no model group ran has one line and no weekly report of its own', async () => {
  const p = panel(['shop', 'lab'], { now: { shop: null, lab: null }, hold: (key) => (key === 'lab' ? new Promise(() => {}) : null) });
  const { shop, lab } = blocks(await p.until((html) => blocks(html).shop.includes('No model cohort ran')));
  for (const block of [shop, lab]) assert.doesNotMatch(block, /<figure|ov-trend-cohort/);
  assert.equal(shop.match(/<p class="trend-note"><span class="gap">missing<\/span> No model cohort ran in the last 7 days/g)?.length, 1);
  assert.deepEqual([waits(shop), waits(lab)], [false, true]);
  await new Promise((r) => { setImmediate(r); });
  p.draw();
  assert.deepEqual(p.calls, [['shop', []], ['lab', []]]);
});

test('rate and cost wait in place, lead to the Metrics of their project once read, and a measured zero is no failed report', async () => {
  let days, weeks;
  const first = new Promise((r) => { days = r; }), then = new Promise((r) => { weeks = r; });
  const p = panel(['shop'], { now: { shop: { lead: HOUR, pass: 0.75, usd: 4.2 } }, weeks: { shop: hours([1, 1, 1, 1, 1, 1]) }, hold: (_, k) => (k < 0 ? first : then) });
  const before = p.draw();
  assert.equal(before.match(/<td class="ov-num"><span class="ov-value ov-wait" aria-busy="true">Loading…<\/span>/g)?.length, 2);
  assert.match(before, /<div class="ov-trend-wait ov-wait" aria-busy="true">Loading…<\/div>/);
  days();
  const measured = await p.until((html) => figures(html).shop[0][0]);
  assert.deepEqual(figures(measured), { shop: [['/p/shop/metrics', '75%'], ['/p/shop/metrics', '$4.20']] }, 'the figures do not wait for the weeks');
  assert.ok(waits(measured) && !measured.includes('trend-line'));
  weeks();
  assert.match(await p.until(), /<svg class="trend-line"/);
  // Loading, measured and failed keep one line height, and the trend the height of its chart, so nothing on the page jumps.
  assert.match(/^table\.ov-quality-table td\.ov-num>:is\(a,span\)\{([^}]*)\}/m.exec(SIDE_STYLE)?.[1] ?? '', /font-size:var\(--text-lg\);.*line-height:inherit/);
  assert.match(SIDE_STYLE, /^\.ov-trend-wait\{(?:[^}]*;)?height:\d+px[;}]/m);
  const two = await panel(['zero', 'lost'], { now: { zero: { lead: HOUR, pass: 0, usd: 0 } }, hold: (key) => { if (key === 'lost') throw new Error('read failed'); } }).until();
  assert.deepEqual(figures(two), { zero: [['/p/zero/metrics', '0%'], ['/p/zero/metrics', '$0.00']], lost: [[null, 'Cannot read'], [null, 'Cannot read']] });
  assert.match(two, /aria-label="[^"]*First-pass build rate[^"]*0%">0%<\/a>[\s\S]*aria-label="[^"]*Cost per task[^"]*\$0.00">\$0.00<\/a>/);
});

test('a week without builds says so, and one whose runs cannot be told says that it cannot be read', async () => {
  for (const [what, value, workflow, cohort, says] of [
    ['only earlier builds left task rows', 0, null, 'none', 'No builds'],
    ['only grooming ran', 1, 'hornbook-groom', 'hornbook-groom.draft=claude/claude-opus-5-5 high', 'No builds'],
    ['a build ran with an unknown model', 1, 'hornbook-task', 'unknown', 'Cannot read'],
    ['the runs cannot be counted', null, null, 'none', 'Cannot read'],
  ]) {
    const data = report(null, { pass: 1 }), [p] = data.projects;
    const count = { ...row('runs.count', value), cohort, sampleSize: value ?? 0, sourceCoverage: value === null ? 'unavailable' : 'complete' };
    p.current.rows.push(count);
    if (workflow) p.current.rows.push({ ...count, dimensions: { workflow } });
    if (workflow === 'hornbook-groom') {
      p.cohorts.push({ key: cohort, workflow, steps: [] });
      p.current.headline[cohort] = { usdPerTask: { value: 2, sampleSize: 1 } };
    }
    if (value === 0) p.current.rows.push({ ...row('flow.lead_time', null), size: 'S' });
    assert.deepEqual(figures(await panel(['shop'], { now: { shop: data } }).until()).shop, [[null, says], [null, says]], what);
  }
});
