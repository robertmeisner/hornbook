// DH-2959: nothing that Overview tells is told by Overview alone. The Overview is drawn from project folders, for all
// projects and for one; every heading, every column and every figure with a name is taken from what was drawn, and each must
// have a place in PLACES, the view a person finds the same in, where its value stands. A new part of Overview without a place
// fails here. No Archon, no model and no network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { dayOf, take } from '../src/ui-assets/fun/days.mjs';
import { drawDone } from '../src/ui-assets/fun/done.mjs';
import { ID, clock, connect, partOf, project, row, said, serve, thingIn } from './ui-fun-fixture.mjs';

// Fourteen days on record, so each measure has a value: a read of the last seven days and of the weeks of the trend.
const COHORT = 'hornbook-task.review=claude/claude-opus-5-5 high';
const figure = (measureId, value) => ({ measureId, dimensions: {}, value, sampleSize: 4, eligibleCount: 4, sourceCoverage: 'complete', cohort: COHORT });
const metrics = async () => ({ schemaVersion: 2, measures: {}, projects: [{ cohorts: [{ key: COHORT, workflow: 'hornbook-task', steps: [{ step: 'review', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }], previous: null,
  current: { since: '2026-12-13T00:00:00.000Z', until: '2026-12-20T00:00:00.000Z', rows: [figure('runs.count', 2), figure('quality.first_pass_builds', 0.5)], headline: { [COHORT]: { usdPerTask: { value: 3, sampleSize: 2 } } } } }] });

function folders(time) {
  const shop = project('shop', time, {
    tasks: [row('DH-1', 'Shorter checkout', 'IMPLEMENTING'), row('DH-2', 'Clear prices', 'ACCEPTANCE'), row('DH-3', 'Faster search', 'IMPLEMENTING'), row('DH-4', 'Night colours', 'REFINING'), row('DH-5', 'Kept carts', 'DONE'),
      row('DH-6', 'One basket', 'REFINING'), row('DH-7', 'Late parcels', 'IMPLEMENTING'), row('DH-8', 'Old labels', 'CLOSED'), row('DH-9', 'Clear returns', 'VERIFY'), ...[11, 12, 13, 14].map((n) => row(`DH-${n}`, `Waiting work ${n}`, 'READY'))],
    needsYou: [{ id: 'DH-2', outcome: 'Acceptance', waitsOn: 'human:robert' }, { id: 'DH-4', outcome: 'Decision', waitsOn: 'human:robert' }, { id: 'DH-6', outcome: 'PO approval', waitsOn: 'human:po' }, { id: 'DH-3', outcome: 'Merge conflict', waitsOn: 'human:robert' }],
    done: [{ id: 'DH-5', at: time.iso(30), outcome: 'accepted' }],
    history: [{ task: 'DH-1', type: 'claim', at: time.iso(60) }, { task: 'DH-5', type: 'claim', at: time.iso(30 * 60) }, { task: 'DH-3', type: 'claim', at: time.iso(26 * 60) }, { task: 'DH-5', type: 'verify', at: time.iso(50 * 60) }],
  });
  for (const n of [21, 22, 23]) shop.ran(n, 'DH-5', { from: 80 + n, ago: 60 + n });
  shop.picture(23, 'DH-5');
  shop.ran(24, 'DH-2', { from: 300, ago: 280 });
  shop.picture(24, 'DH-2');
  shop.work(1, 'DH-1', { minutes: 50 });
  shop.work(2, 'DH-7', { minutes: 5 });
  Object.assign(shop.runs[1], { status: 'paused' });
  shop.ran(30, 'DH-3', { verdict: 'failed', why: 'The price check broke. It compared the wrong list.', from: 90, ago: 70 });
  shop.ran(31, 'DH-4', { verdict: 'cancelled', by: 'human:robert', from: 200, ago: 190 });
  shop.landing('lane-1', ['DH-2']);
  shop.estimate(2, { successful: { count: 3, bytes: 4096 }, failed: { count: 1, bytes: 2048 } });
  return [shop, project('shelf', time, { tasks: [row('DH-1', 'Two shelves', 'IDEA')] })];
}

// ---- what the drawn Overview holds ----

const cells = (html, tag) => [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);
// Every table under the last heading before it: { name, columns, rows } with each row as { column: its HTML }.
function tables(html) {
  return [...html.matchAll(/<table\b[\s\S]*?<\/table>/g)].map((m) => {
    const heading = [...html.slice(0, m.index).matchAll(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/g)].at(-1)?.[1] ?? '';
    const columns = cells(/<thead>[\s\S]*?<\/thead>/.exec(m[0])[0], 'th').map(said), body = m[0].slice(m[0].indexOf('</thead>'));
    return { name: m[0].includes('ov-summary') ? 'Projects' : headingOf(heading), columns, rows: cells(body, 'tr').map((r) => cells(r.replace(/ <span class="ov-tag">[^<]*<\/span>/, ''), 'td')).filter((r) => r.length === columns.length).map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))) };
  });
}
const headingOf = (html) => said(html.replace(/<span class="badge[\s\S]*$/, ''));
// The names of all that is drawn: headings, columns, the tiles of the stages, the figures of the trend and the lines that
// stand alone. The name of a project over its own row is no part of the Overview.
function namesIn(html) {
  const headings = [...html.matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/g)].map((m) => headingOf(m[1])).filter((x) => !['shop', 'shelf'].includes(x));
  const stages = [...html.matchAll(/<span class="strip-name">([^<]*)<\/span>/g)].map((m) => `stage ${m[1]}`), badges = [...html.matchAll(/<span class="badge ov-(\w+)-badge"/g)].map((m) => `badge ${m[1]}`);
  const lines = { 'open attempts': 'class="ov-attempts"', pump: 'class="ov-pump"', flow: 'class="panel ov-flow"', bottleneck: 'class="ov-bottleneck"', 'pile-up mark': 'class="strip-note"', 'usual time': 'class="ov-over"', 'steps of a run': 'class="ov-track', 'open landing': 'data-key="lane:',
    'report of another system': 'class="ov-fresh', 'waiting work': 'class="ov-action"', pictures: 'class="media-kind"', 'project not listed': 'data-key="source:' };
  const measures = [...html.matchAll(/class="ov-trend-figure">\s*<span class="label">([\s\S]*?)<\/span>/g)].map((m) => `trend ${said(m[1])}`);
  return [...new Set([...headings, ...tables(html).flatMap(({ name, columns }) => columns.map((c) => `${name} / ${c}`)), ...stages, ...badges, ...measures, ...Object.keys(lines).filter((name) => html.includes(lines[name]))])];
}

// ---- where a person finds each of them ----

const has = (where, value, what) => assert.ok(value && where.includes(value), `${what}: "${value}" is not in: ${where.slice(0, 900)}`);
const clockIn = (html) => /\d\d:\d\d(?=<\/time>)/.exec(html)[0];

// Each place: the view it names, and a check that the value of the drawn Overview (`o`) stands there (`v`, the other views).
function places(o, v) {
  const table = (name) => o.tables.find((x) => x.name === name)?.rows ?? [], projects = table('Projects').filter((r) => /ov-project/.test(r.Project)), key = (r) => said(r.Project);
  const inRow = (name) => () => { for (const r of projects) has(partOf(v.live, 'projects'), `data-key="project:${key(r)}:${name}"`, 'the row of a project'); };
  const figures = (name, column) => ['Live, all projects', () => { inRow(name)(); for (const r of projects) assert.equal(thingIn(v.live, `project:${key(r)}:${name}`).says?.match(/\d+/)?.[0], said(r[column]).match(/\d+/)[0], `${column} of ${key(r)}`); }];
  // Each cell of a table stands in the row or the part `where` gives for its run or task, `as` a person reads it there.
  const each = (name, column, view, where, as = said) => [view, () => { const rows = table(name).filter((r) => said(r[column]) && said(r[column]) !== '–'); assert.ok(rows.length, `${name} has a value of ${column}`); for (const r of rows) has(said(where(r)), as(r[column]), `${name} / ${column}`); }];
  const listOf = (html) => new Map(cells(html, 'tr').map((r) => [/workflows\/run\/([\w-]+)/.exec(r)?.[1], r]).filter(([id]) => id));
  const runOf = (r) => /workflows\/run\/([\w-]+)/.exec(r.Workflow)[1], work = listOf(v.workflows), ended = listOf(v.failed);
  const running = (column) => each('Running now', column, 'Workflows', (r) => work.get(runOf(r)));
  const failed = (column) => each('Failed attempts', column, 'Workflows, what failed', (r) => ended.get(runOf(r)));
  const done = (column, as) => each('Done, last 24 hours', column, 'Live, a day of Finished opened', () => v.day, as);
  const stage = (name) => ['Live, all projects', () => { for (const p of ['shop', 'shelf']) assert.equal(thingIn(v.live, `project:${p}:stage:${name}`).says?.match(/\d+/)?.[0], o.stages[p][name], `${name} of ${p}`); }];
  const rates = (column) => ['Metrics, all projects', () => { const rows = tables(v.metrics).find((x) => x.columns.includes(column))?.rows ?? []; assert.deepEqual(rows.map((r) => said(r[column])), table('Quality and cost').map((r) => said(r[column]))); }];
  const live = said(v.live), one = said(v.one);
  return {
    Overview: ['Live, the headline', () => assert.match(v.live, /<h1 class="fun-now"/)],
    'Needs you': ['Live, Look here first', () => { for (const id of ['DH-2', 'DH-3', 'DH-4', 'DH-6']) has(said(partOf(v.live, 'first')), `${id} waits for a person`, 'waiting work'); }],
    'waiting work': ['Live, Look here first', () => { for (const [, action] of o.html.matchAll(/<span class="ov-action">([^<]*)<\/span>/g)) has(said(partOf(v.live, 'first')), action, 'the action'); }],
    pictures: ['Live, Look here first and a day of Finished', () => { assert.match(partOf(v.live, 'first'), /Recorded image/); assert.match(v.day, /Recorded image/); }],
    'Projects / Project': ['Live, all projects', () => { for (const r of projects) assert.equal(thingIn(v.live, `project:${key(r)}`).says, key(r)); }],
    'Projects / Waiting on you': figures('waiting', 'Waiting on you'),
    'Projects / Running': ['Live, all projects', () => { figures('running', 'Running')[1](); has(thingIn(v.live, 'project:shop:running').says, '1 landing', 'the open landing'); }],
    'Projects / Paused': figures('paused', 'Paused'),
    'Projects / Done, last 24 h': figures('done', 'Done, last 24 h'),
    'Running now': ['Live, Agents at work', () => has(said(partOf(v.live, 'agents')), 'Agents at work', 'the heading')],
    'Running now / Task': running('Task'), 'Running now / Title': running('Title'), 'Running now / Workflow': running('Workflow'), 'Running now / State': running('State'), 'Running now / Step': running('Step'),
    'Running now / When': running('When'), 'Running now / Elapsed': running('Elapsed'),
    'usual time': ['Live, Agents at work', () => { const over = /over usual by (\d+) min/.exec(said(o.html)); has(said(partOf(v.live, 'agents')), `over usual by ${over[1]} min`, 'the late agent'); }],
    'steps of a run': ['Workflows', () => assert.match(v.workflows, /data-key="track:|class="[^"]*\bov-track|wf-(?:strip|graph)/)],
    'open landing': ['Live, Landing', () => has(said(partOf(v.live, 'landing')), 'DH-2', 'the landing')],
    'Tasks per stage': ['Live, all projects', inRow('stage:READY')],
    ...Object.fromEntries(['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'].map((s) => [`stage ${s}`, stage(s)])),
    'pile-up mark': ['Live, all projects and The way of a task', () => { const why = said(/<span class="strip-why">([\s\S]*?)<\/span>/.exec(o.html)[1]); for (const part of [partOf(v.live, 'projects'), partOf(v.one, 'way')]) { has(said(part), 'piles up here', 'the mark'); has(said(part), why, 'the reason'); } }],
    flow: ['Live of one project, The way of a task', () => { for (const line of cells(/<section class="panel ov-flow"[\s\S]*?<\/section>/.exec(o.html)[0], 'p')) has(said(partOf(v.one, 'way')), said(line), 'the pace'); }],
    bottleneck: ['Live of one project, The way of a task', () => has(one, 'Bottleneck: landing.', 'the bottleneck')],
    pump: ['Live of one project', () => has(one, said(/<p class="ov-pump">([\s\S]*?)<\/p>/.exec(o.html)[1]), 'the pump')],
    'report of another system': ['Live, all projects and of one project', () => { const line = /1 on \w+ \d+ s ago/.exec(said(o.html))[0]; has(said(partOf(v.live, 'projects')), line, 'the other system'); has(one, line, 'the other system'); }],
    'project not listed': ['Live, all projects', () => { has(said(partOf(v.live, 'projects')), 'mill', 'the project'); has(live, '2 runs 12 s ago', 'its runs'); }],
    'Done, last 24 hours': ['Live, Finished, day by day', () => has(live, 'Finished, day by day', 'the heading')],
    'Done, last 24 hours / Finished': done('Finished', clockIn), 'Done, last 24 hours / Task': done('Task', (x) => said(x).split(' ')[0]), 'Done, last 24 hours / Title': done('Title'), 'Done, last 24 hours / Workflow': done('Workflow'),
    'Done, last 24 hours / Step': done('Step'), 'Done, last 24 hours / Started': done('Started', clockIn), 'Done, last 24 hours / Elapsed': done('Elapsed', (x) => said(x).replace(/ \d\d s$/, '')),
    'Failed attempts': ['Workflows, what failed', () => assert.equal(ended.size, 2)],
    'Failed attempts / Task': failed('Task'), 'Failed attempts / Title': failed('Title'), 'Failed attempts / Workflow': failed('Workflow'), 'Failed attempts / Step': failed('Step'), 'Failed attempts / Started': failed('Started'), 'Failed attempts / Reason': failed('Reason'),
    'open attempts': ['Live, Look here first', () => { has(live, '1 open failed attempt in the last 24 hours', 'the number'); assert.equal(thingIn(v.live, 'open:shop').href, '/p/shop/workflows?ended=open'); }],
    'badge failed': ['Workflows, what failed', () => has(said(v.failed), '1 open · 1 failed', 'the numbers')],
    'badge stopped': ['Workflows, what failed', () => has(said(v.failed), '1 cancelled', 'the number')],
    'Worktree space': ['Setup', () => { const section = /<section class="panel ov-clean">([\s\S]*?)<\/section>/.exec(o.html)[1]; for (const line of cells(section, 'p')) has(said(v.setup), said(line), 'the space'); }],
    'Quality and cost': ['Metrics, all projects', () => has(said(v.metrics), 'All projects side by side', 'the heading')],
    'Quality and cost / Project': rates('Project'), 'Quality and cost / First-pass, 7 days': rates('First-pass, 7 days'), 'Quality and cost / Per task, 7 days': rates('Per task, 7 days'),
    'Trend, last six weeks': ['Metrics, all projects', () => has(said(v.metrics), 'Trend, last six weeks', 'the heading')],
    ...Object.fromEntries(o.names.filter((n) => n.startsWith('trend ')).map((n) => [n, ['Metrics, all projects', () => has(v.metrics, 'class="ov-trend-figure"', n)]])),
  };
}

test('every heading, column and figure of the Overview has its place in another view, with the same value', async (t) => {
  const time = clock();
  connect(t, time, { shop: 1, mill: 2 });
  const page = await serve(t, time, folders(time), { pump: async () => 'Pump: running, up to 2 builds and 1 groom', metrics });
  const body = async (rel) => { const got = await page.get(rel); assert.equal(got.status, 200, rel); return got.body; };
  const wait = async (rel, holds) => { for (let i = 0; i < 400; i += 1) { const html = await body(rel); if (holds(html)) return html; await new Promise((r) => { setImmediate(r); }); } return body(rel); };
  // The history, the pump and the measures are read in the background, so each view is asked until it holds them.
  const [all, own] = [await wait('/overview?quality=1', (h) => h.includes('strip-note') && !h.includes('aria-busy')), await wait('/p/shop/overview?quality=1', (h) => h.includes('ov-pump') && !h.includes('aria-busy'))].map((html) => html.slice(html.indexOf('<div data-live="overview">'), html.indexOf('</main>')));
  const o = { html: all + own, tables: [...tables(all), ...tables(own)], names: [...new Set([...namesIn(all), ...namesIn(own)])],
    stages: Object.fromEntries(['shop', 'shelf'].map((p) => [p, Object.fromEntries([...all.matchAll(new RegExp(`data-key="stage:${p}:(\\w+)"[\\s\\S]*?<span class="strip-count">(\\d+)<`, 'g'))].map((m) => [m[1], m[2]]))])) };
  assert.ok(o.names.length > 45, `the Overview is drawn whole: ${o.names.join(', ')}`);
  const details = await page.get('/hb-ui/fun/day.json?project=shop&tasks=DH-5');
  const mine = details.status === 200 ? JSON.parse(details.body).projects[0].tasks : [];
  const at = time.iso(30), kept = take(null, { at: time.iso(), since: 'a', whole: true, projects: [{ key: 'shop', name: 'shop', problem: null, tasks: [{ id: 'DH-5', title: 'Kept carts', at }] }] });
  const v = {
    live: await body('/live'), one: await wait('/p/shop/live', (h) => h.includes('Pump:')), workflows: await body('/p/shop/workflows'), failed: await body('/p/shop/workflows?ended=failed'), setup: await body('/p/shop/setup'),
    metrics: await wait('/p/shop/metrics?projects=1', (h) => !h.includes('aria-busy')),
    day: drawDone({ kept, open: [], several: false, day: dayOf(at), opened: true, text: '', about: new Map(mine.map((d) => [`shop:${d.id}`, d])) }),
  };
  const where = places(o, v);
  assert.deepEqual(o.names.filter((name) => !where[name]), [], 'each part of the Overview has a named place');
  const lost = [];
  for (const name of o.names) { try { where[name][1](); } catch (e) { lost.push(`${name} (${where[name][0]}): ${e.message.split('\n')[0].slice(0, 700)}`); } }
  assert.deepEqual(lost, [], 'what the Overview tells is found in its place');
  assert.ok(v.workflows.includes(ID(1)), 'the runs of the case are there');
});
