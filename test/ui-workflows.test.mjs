// DH-1229: the Workflows view of hb ui. Fixtures are real harness projects with a journal and run records on disk and a stub
// Archon console on loopback that serves the pinned 0.17.1 contract (see test/ui-workflow-helpers.mjs). No model call, no
// real Archon, no browser and not the person's Archon home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { runsCard } from '../src/ui-tasks.mjs';
import { LIMITS, WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { duration } from '../src/ui-flow.mjs';
import { hashFile, sha256 } from '../src/util.mjs';
import { rewriteEffort } from '../src/run-effort.mjs';
import { startRunsListing } from '../src/run-listings.mjs';
import { toolPath } from '../src/tools.mjs';
import { homeRuns, homesShim, setEnv } from './archon-homes-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { clock, project as folder, row as taskRow, said, serve, thingIn } from './ui-fun-fixture.mjs';
import { startUi } from './ui-page-helpers.mjs';
import {
  EventEmitter, MIN, PLATFORM, T0, box, definition, eventsFor, get, install, iso, openConsole, optionsFor, output, page, pageUrl, runObject, stubArchon, until, writeJournal,
} from './ui-workflow-helpers.mjs';


process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-wf-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' }); return p; });
const NOW = T0 + 12 * MIN;
const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
// DH-1765: a run's status as the shared sign; a running one's icon pulses (DH-1684).
const ICONS = { done: '✓', running: '◌', paused: '⏸', failed: '✕', stopped: '■', skipped: '⊘', 'not-yet': '○' };
const SIGN = (key, word) => `<span class="sign sign-${key}"><span class="sign-icon" aria-hidden="true">${ICONS[key]}</span>${word}</span>`;
const RUNNING = SIGN('running', 'Running');

// A project, its stub console and a started page. `pin` and `version` choose the engine and what /api/health answers.
async function start(t, { binary, pin = '0.17.1', version = '0.17.1', stub: spec = {}, extra = {}, up = true } = {}) {
  const b = box('x');
  const dir = install(shop(), { pin, binary });
  const checkout = fs.realpathSync(dir);
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: checkout }], version, ...spec });
  t.after(() => stub.close());
  const cb = stub.codebases[0];
  const out = output();
  const signals = new EventEmitter();
  const promise = startUi(t, [dir], { ...optionsFor(b, out, { signals, port: stub.port, version: up ? version : null, extra: { now: () => new Date(NOW), ...extra } }) });
  const url = await pageUrl(out);
  // DH-1335: the page starts no console; a console that answers is opened as the sidebar link would. With no pin none can start.
  if (up && pin !== null) await openConsole(url);
  return { b, dir, checkout, stub, cb, url, out, signals, promise, add: (run, events = [], defs) => { stub.runs.set(run.id, { run, events }); if (defs) stub.definitions.push(defs); } };
}

// DH-2897: no page waits for the task lists its titles come from, so a case about titles waits for them itself.
const listsRead = (s) => until(() => s.out.said.some((l) => l.startsWith('hb: ui start reads done')), 'the start reads', 60000);

const buildDef = definition('hornbook-task', [
  ['provenance', [], { kind: 'exec' }],
  ['implement', ['provenance'], { kind: 'loop', provider: 'claude', model: 'sonnet', loop: { max_iterations: 15 } }],
  ['verify', ['implement'], { kind: 'exec', trigger_rule: 'all_done' }],
  ...[1, 2, 3].flatMap((r) => [
    [`review-r${r}`, [r === 1 ? 'verify' : `fix-r${r - 1}`], { kind: 'agent', provider: 'claude', model: 'opus' }],
    [`fix-r${r}`, [`review-r${r}`], { kind: 'agent', when: `$review-r${r}.output == 'fix'` }],
  ]),
  ['final-gate', ['fix-r3'], { kind: 'exec', trigger_rule: 'all_done' }],
]);
const NODE_IDS = buildDef.nodes.map((n) => n.id);
// DH-2917: the list draws a run's graph only in its opened row, so a case that reads the graph there opens the run.
const opened = (run) => `/p/shop/workflows?inspect=${encodeURIComponent(`run:${run}:0`)}`;
const claude = { provider: 'claude', model: 'sonnet', effort: 'high', tokens: { input: 1200, output: 340, cacheRead: 900 }, cost: 0.4321 };

test('active: a running run shows its status, round, step and elapsed time on reload', async (t) => {
  const s = await start(t);
  const run = runObject({ id: ID(1), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 0, nodeIds: NODE_IDS });
  s.add(run, eventsFor({
    provenance: { state: 'completed', ms: 1000 }, implement: { state: 'completed', ms: 4 * MIN, passes: 2, ...claude }, verify: { state: 'completed', ms: 1000 },
    'review-r1': { state: 'completed', ms: MIN, ...claude }, 'fix-r1': { state: 'completed', ms: MIN, ...claude },
    'review-r2': { state: 'running', ms: 0, provider: 'claude', model: 'opus', effort: 'high' },
  }), buildDef);
  writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1' }]);
  const body = await page(s.url, '/p/shop/workflows');
  const row = (id) => body.slice(body.indexOf(`data-run="${id}"`)).split('</tr>')[0];
  assert.match(row(ID(1)), /hornbook-task[\s\S]*<td class="when"><time datetime="2026-12-01T10:00:00\.000Z" title="Started 1 Dec 2026, 10:00 UTC">12\u00a0min ago<\/time><\/td>/);
  assert.ok(row(ID(1)).includes(`<td class="run-elapsed"><time class="ticking" datetime="${iso(0)}">12\u00a0min 00\u00a0s</time></td>`), 'elapsed time is read from the start and the page clock, and counts on');
  assert.match(row(ID(1)), /<td class="run-step"><span class="live-dot" aria-hidden="true"><\/span>Round 2 · review-r2 · opus-resolved, requested opus, assigned high<\/td>/, 'the row names its round and current step');
  assert.ok(row(ID(1)).includes(RUNNING));
  assert.match(row(ID(1)), /href="\/p\/shop\/task\/DH-1">DH-1<\/a>/, 'the run links to its task');
  assert.match(row(ID(1)), new RegExp(`href="/p/shop/workflows/run/${ID(1)}" title="hornbook-task · Run ${ID(1)} · Archon status: running">task<`), 'the Workflow cell links the run page, its full name, id and status on hover');
  assert.match(await page(s.url, opened(ID(1))), /class="flow-bar pos w kind-ai sign-running[^"]*"[^>]*data-node="review-r2"/, 'the chart of the opened run draws the running step');
  assert.match(body, /Workflows<\/a>/, 'the sidebar links the view');
  assert.ok(s.stub.requests.every((r) => r.method === 'GET'), 'only GETs reach the console');
  assert.match(s.stub.requests.find((r) => r.path === '/api/dashboard/runs').query, /codebaseId=cb1&limit=100/, 'the list is project-scoped and bounded');
  const reload = await page(s.url, '/p/shop/workflows');
  assert.ok(reload.includes('>12\u00a0min 00\u00a0s</time></td>'));
});

test('settled: recorded rows match the journal and records, name unknown cost, and link to the task and back', async (t) => {
  const s = await start(t);
  const rows = [
    { run: ID(1), task: 'DH-1', verdict: 'passed', at: iso(30 * MIN), startedAt: iso(0), completedAt: iso(25 * MIN), cost: 2.5, usd: 2.5 },
    { run: ID(2), task: 'DH-1', verdict: 'blocked', at: iso(60 * MIN), startedAt: iso(30 * MIN), completedAt: iso(31 * MIN), cost: 0, usd: 0 },
    { run: ID(3), task: 'DH-1', verdict: 'paused', at: iso(90 * MIN), record: false, usd: 0 },
    { run: ID(4), task: 'DH-9', workflow: 'hornbook-groom', verdict: 'passed', at: iso(15 * MIN), startedAt: iso(10 * MIN), completedAt: iso(15 * MIN), usd: 0.8, cost: 0.8 },
  ];
  writeJournal(s.dir, s.b, rows);
  s.add(runObject({ id: ID(1), status: 'completed', origin: s.checkout, codebase: s.cb }));
  const body = await page(s.url, '/p/shop/workflows');
  const order = [ID(3), ID(2), ID(1), ID(4)].map((id) => body.indexOf(`data-run="${id}"`));
  assert.ok(order.every((n) => n > 0) && order.every((n, i) => i === 0 || n > order[i - 1]), 'rows run newest first');
  const row = (id) => body.slice(body.indexOf(`data-run="${id}"`)).split('</tr>')[0];
  assert.match(row(ID(1)), /Passed/);
  assert.match(row(ID(1)), /25\u00a0min 00\u00a0s/);
  assert.match(row(ID(1)), /\$2\.50/);
  assert.match(row(ID(1)), /<td class="when"><time datetime="2026-12-01T10:30:00\.000Z" title="Ended 1 Dec 2026, 10:30 UTC">just now<\/time><\/td>/, 'the When cell keeps the settled time, relative, with the full time on hover');
  assert.match(row(ID(1)), /class="run-link" href="[^"]*" title="hornbook-task · Run 00000001-0000-4000-8000-000000000001 · Archon status: completed">/, "Archon's status sits with the run id in the workflow link's tooltip");
  assert.match(row(ID(2)), /Blocked/);
  assert.match(row(ID(2)), /1\u00a0min 00\u00a0s/);
  assert.match(row(ID(2)), /<td class="num"><span class="dash" title="no cost was recorded">—<\/span><\/td>\s*<td><button [^>]+>Steps<\/button><\/td>$/, 'a recorded zero is not a measured cost');
  assert.match(row(ID(3)), /Paused/);
  assert.match(row(ID(3)), /<td class="run-elapsed"><span class="dash" title="no run record \(missing\)">—<\/span><\/td>/, 'a missing record is named in the Elapsed cell, not filled in');
  assert.match(row(ID(3)), /<td class="num"><span class="dash" title="no cost was recorded">—<\/span><\/td>\s*<td><button [^>]+>Steps<\/button><\/td>$/);
  assert.match(row(ID(4)), /hornbook-groom/);
  assert.match(row(ID(1)), /href="\/p\/shop\/task\/DH-1"/);
  const task = await page(s.url, '/p/shop/task/DH-1');
  assert.match(task, /Workflow runs/);
  for (const id of [ID(1), ID(2), ID(3)]) assert.ok(task.includes(`/p/shop/workflows/run/${id}`), 'the task links back to its run');
  assert.ok(!task.includes(`/p/shop/workflows/run/${ID(4)}`), 'another task\'s run is not listed');
});

test('runs table: one row per active run and journal row, with the mockup columns, verdict chips, tokens and cost', async (t) => {
  const s = await start(t);
  s.add(runObject({ id: ID(51), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 2 * MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  s.add(runObject({ id: ID(52), status: 'paused', origin: s.checkout, codebase: s.cb, startedAt: MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'waiting' } }));
  writeJournal(s.dir, s.b, [
    { run: ID(51), task: 'DH-1' }, { run: ID(52), task: 'DH-1' },
    { run: ID(53), task: 'DH-1', verdict: 'blocked', at: iso(5 * MIN), startedAt: iso(0), completedAt: iso(4 * MIN), cost: 0.5, usd: 0.5, tokens: { input: 1200, output: 300, cacheRead: 800 } },
    { run: ID(54), task: 'DH-1', verdict: 'passed', at: iso(3 * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 0, usd: 0 },
  ]);
  const body = await page(s.url, '/p/shop/workflows');
  const head = body.slice(body.indexOf('<table class="runs run-list">')).split('</thead>')[0];
  assert.deepEqual([...head.matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1]), ['Task', 'Workflow', 'State', 'Step', 'When', 'Elapsed', 'Tokens', 'Cost', 'Action']);
  const order = [ID(51), ID(52), ID(53), ID(54)].map((id) => body.indexOf(`data-run="${id}"`));
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), 'active rows first by start, then journal rows newest first');
  const row = (id) => body.slice(body.indexOf(`data-run="${id}"`)).split('</tr>')[0];
  const cells = (id) => [...row(id).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
  assert.ok(row(ID(51)).includes(RUNNING));
  assert.ok(row(ID(52)).includes(SIGN('paused', 'Paused')));
  assert.ok(row(ID(53)).includes(SIGN('failed', 'Blocked')));
  assert.deepEqual(cells(ID(53)).slice(6, 8), ['<span title="1,500 tokens">1.5k</span>', '$0.50'], 'a record\'s input plus output and its cost');
  assert.deepEqual(cells(ID(54)).slice(6, 8), ['<span class="dash" title="no token count was recorded">—</span>', '<span class="dash" title="no cost was recorded">—</span>'], 'no tokens and a zero cost are dashes with their reason');
  assert.ok(!/Settled<|Hornbook verdict<|Reported USD|Archon status</.test(head), 'the old columns are gone');
});

// DH-1684: a running run shows it is live; a finished one stays still.
test('live signs: a running run shows a pulsing dot beside Running and a counting clock, a passed run neither', async (t) => {
  const s = await start(t);
  s.add(runObject({ id: ID(51), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 2 * MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  writeJournal(s.dir, s.b, [{ run: ID(51), task: 'DH-1' }, { run: ID(54), task: 'DH-1', verdict: 'passed', at: iso(3 * MIN), startedAt: iso(0), completedAt: iso(MIN), usd: 1 }]);
  const body = await page(s.url, '/p/shop/workflows');
  const row = (id) => body.slice(body.indexOf(`data-run="${id}"`)).split('</tr>')[0];
  assert.ok(row(ID(51)).includes(RUNNING), 'the running status carries the pulsing running sign');
  assert.ok(row(ID(51)).includes(`<time class="ticking" datetime="${iso(2 * MIN)}">10\u00a0min 00\u00a0s</time>`), 'its elapsed time is a clock counting from its start');
  assert.ok(body.includes("querySelectorAll('time.ticking')"), 'the page carries the script that ticks the clock');
  assert.ok(row(ID(54)).includes(SIGN('done', 'Passed')), 'the passed run keeps its plain status');
  assert.ok(!row(ID(54)).includes('sign-running') && !row(ID(54)).includes('ticking'), 'a passed run has no pulsing sign and no counting clock');
});

// DH-1838: the run panel stands beside the Workflows list only; a run's page opens with its header card.
test('run page: no list of other runs and no run panel; the list panel has its facts and proportional step timing bars', async (t) => {
  const s = await start(t);
  const run = runObject({ id: ID(60), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 0, nodeIds: NODE_IDS });
  s.add(run, eventsFor({
    provenance: { state: 'completed', ms: 1000 }, implement: { state: 'completed', ms: 4 * MIN, ...claude }, verify: { state: 'completed', ms: 1000 },
    'review-r1': { state: 'completed', ms: MIN, ...claude }, 'fix-r1': { state: 'completed', ms: 2 * MIN, ...claude },
    'review-r2': { state: 'running', ms: 0, provider: 'claude', model: 'opus', effort: 'high' },
  }), buildDef);
  const rows = Array.from({ length: 26 }, (_, i) => ({ run: ID(70 + i), task: 'DH-1', verdict: 'passed', at: iso((30 - i) * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }));
  writeJournal(s.dir, s.b, [{ run: ID(60), task: 'DH-1' }, ...rows]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(60)}`);
  // DH-1473: the run page holds no runs table and no Runs section; the breadcrumb leads back to the list.
  assert.ok(!body.includes('<tr data-run=') && !body.includes('class="runs-section"'), 'no list of the 26 other runs');
  assert.ok(body.includes('<p class="crumb"><a href="/p/shop/workflows">Workflows</a>'), 'the breadcrumb link to Workflows stays');
  assert.ok(!body.includes('<section class="panel run-panel"'), 'no run panel on the run page');
  const list = await page(s.url, opened(ID(60)));
  // DH-1882: the run's side panel and the Step graph section are the shared panel, on the list and on the run page.
  assert.ok(list.includes(`<section class="panel run-panel" data-panel="${ID(60)}"><h2>`), 'the run panel is the shared panel');
  for (const [where, html] of [['list', list], ['run page', body]]) {
    assert.ok(html.includes('<section class="panel graph-section"><h2>Step graph</h2>'), `the ${where}'s Step graph section is the shared panel`);
  }
  const panel = list.slice(list.indexOf(`<section class="panel run-panel" data-panel="${ID(60)}"`)).split('</section>')[0];
  for (const [k, v] of [['Workflow', 'hornbook-task'], ['Current step', 'review-r2'], ['Elapsed', `<time class="ticking" datetime="${iso(0)}">12 min 00 s</time>`], ['Verdict', RUNNING]]) {
    assert.ok(panel.includes(`<dt>${k}</dt><dd>${v}</dd>`), `the panel names ${k}`);
  }
  const width = (node) => Number(panel.match(new RegExp(`data-step="${node}"[\\s\\S]*?style="width:([\\d.]+)%"`))[1]);
  assert.equal(width('implement'), 100, 'the longest step fills its bar');
  assert.equal(width('fix-r1'), 50, 'a step half as long has half the bar');
  assert.equal(width('review-r1'), 25);
  assert.equal(width('provenance'), 0.4);
  const old = await page(s.url, `/p/shop/workflows/run/${ID(95)}`);
  assert.ok(!old.includes('<tr data-run=') && !old.includes('class="runs-section"'), 'a run outside the newest 25 has no runs table either');
  assert.ok(old.includes(`<h1>hornbook-task ${SIGN('done', 'Passed')}</h1>`), 'its title still names its verdict');
  assert.equal((await get(`${s.url}p/shop/workflows/run/${ID(99)}`)).status, 404, 'an unknown run still answers 404');
});

// DH-1473: the Step timings panel lists the steps that ran; the skipped ones are one fold of plain names.
test('step timings: a 28-step run with 17 skipped steps lists 11 timings and one "17 skipped" fold of names', async (t) => {
  const s = await start(t);
  const ids = Array.from({ length: 28 }, (_, i) => `step-${i + 1}`);
  const def = definition('hornbook-task', ids.map((id, i) => [id, i ? [ids[i - 1]] : [], { kind: 'agent', provider: 'claude', model: 'opus' }]));
  s.add(runObject({ id: ID(61), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 0, nodeIds: ids }),
    eventsFor(Object.fromEntries(ids.map((id, i) => [id, i < 11 ? { state: 'completed', ms: MIN, ...claude } : { state: 'skipped' }]))), def);
  writeJournal(s.dir, s.b, [{ run: ID(61), task: 'DH-1' }]);
  const body = await page(s.url, '/p/shop/workflows');
  const panel = body.slice(body.indexOf(`<section class="panel run-panel" data-panel="${ID(61)}"`)).split('</section>')[0];
  assert.deepEqual([...panel.matchAll(/<li data-step="([^"]+)"/g)].map((m) => m[1]), ids.slice(0, 11), 'one timing per step that ran');
  const fold = panel.match(/<details class="more"><summary>17 skipped<\/summary>([\s\S]*?)<\/details>/g) ?? [];
  assert.equal(fold.length, 1, 'one closed skipped fold');
  assert.deepEqual([...fold[0].matchAll(/<li>([^<]+)<\/li>/g)].map((m) => m[1]), ids.slice(11), 'the 17 names as plain items');
  assert.ok(!fold[0].includes('data-step'));
});

// DH-1424: a step's bar in the lane chart, its hover text (the bar's title attribute), the text it shows and the steps drawn.
const barOf = (html, node) => { const at = html.indexOf(`data-node="${node}"`); return at < 0 ? '' : html.slice(html.lastIndexOf('<', at)).split(/<\/(?:a|div)>/)[0]; };
const hover = (bar) => bar.match(/^<(?:a|div) [^>]*? title="([^"]*)"/)?.[1] ?? null;
const face = (bar) => visible(bar.slice(bar.indexOf('>') + 1));
// DH-1688: a plan page's step cards.
const planIds = (html) => [...html.matchAll(/<div class="pf-card [^"]*" data-node="([^"]+)"/g)].map((m) => m[1]);
const cardOf = (html, node) => html.match(new RegExp(`<div class="pf-card [^"]*" data-node="${node}"[\\s\\S]*?</div>`))?.[0] ?? '';
const drawnIds = (html) => [...html.matchAll(/class="flow-bar [^"]*" data-node="([^"]+)"/g)].map((m) => m[1]);
const levelOf = (html, node) => Number(barOf(html, node).match(/data-level="(\d+)"/)?.[1]);
// Each round that ran, once.
const bandRounds = (html) => [...new Set([...html.matchAll(/<div class="band pos w" data-round="(\d+)"/g)].map((m) => Number(m[1])))];
// DH-1793: a run's bookkeeping steps are small marks in the Flow chart: [id, state] per mark.
const markIds = (html) => [...html.matchAll(/class="flow-bar [^"]*\bmark\b[^"]*" data-node="([^"]+)" data-state="(\w+)"/g)].map((m) => [m[1], m[2]]);

const groomRows = [['provenance'], ['load', ['provenance']]].concat([1, 2, 3].flatMap((r) => [
  [`draft-r${r}`, [r === 1 ? 'load' : `synthesis-r${r - 1}`], { kind: 'agent', provider: 'claude', model: 'opus' }],
  [`grill-structure-r${r}`, [`draft-r${r}`], { kind: 'agent', provider: 'codex', model: 'gpt-6.2-sol' }],
  [`grill-risk-r${r}`, [`draft-r${r}`], { kind: 'agent', provider: 'claude', model: 'opus' }],
  [`synthesis-r${r}`, [`grill-structure-r${r}`, `grill-risk-r${r}`], { kind: 'agent', when: `$grill-risk-r${r}.output != 'clean'` }],
]));
const groomDef = definition('hornbook-groom', groomRows.map(([id, deps, extra]) => [id, deps, extra]));
const groomSteps = (last) => {
  const steps = { provenance: { state: 'completed', ms: 500 }, load: { state: 'completed', ms: 900 } };
  for (const r of [1, 2, 3]) {
    Object.assign(steps, {
      [`draft-r${r}`]: { state: 'completed', ms: 2 * MIN, ...claude },
      [`grill-structure-r${r}`]: { state: 'completed', ms: MIN, provider: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh', tokens: { input: 50, output: 7 }, cost: 0.12 },
      [`grill-risk-r${r}`]: { state: 'completed', ms: MIN, ...claude },
      [`synthesis-r${r}`]: r === 3 ? last : { state: 'completed', ms: 1000, ...claude },
    });
  }
  steps['synthesis-r1'] = { state: 'skipped', expr: "$grill-risk-r1.output != 'clean'" };
  return steps;
};

test('groom: the lane chart draws every step, bookkeeping as marks, grills side by side, skipped and gate steps marked, the failing and waiting steps highlighted', async (t) => {
  const s = await start(t);
  const ids = groomDef.nodes.map((n) => n.id);
  const failing = runObject({ id: ID(5), workflow: 'hornbook-groom', status: 'failed', origin: s.checkout, codebase: s.cb, endedAt: 40 * MIN, nodeIds: ids });
  s.add(failing, eventsFor(groomSteps({ state: 'failed', ms: 3000, ...claude, error: 'GATE FAILED: the proposal named no acceptance criteria' })), groomDef);
  const waiting = runObject({ id: ID(6), workflow: 'hornbook-groom', status: 'paused', origin: s.checkout, codebase: s.cb, nodeIds: ids });
  s.add(waiting, eventsFor(groomSteps({ state: 'waiting', kind: 'wait', ms: 10 })));
  writeJournal(s.dir, s.b, [
    { run: ID(5), workflow: 'hornbook-groom', verdict: 'blocked', at: iso(40 * MIN), startedAt: iso(0), completedAt: iso(40 * MIN), cost: 1, usd: 1, gates: { provenance: 'completed', 'synthesis-r1': 'completed' } },
    { run: ID(6), workflow: 'hornbook-groom' },
  ]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(5)}`);
  const chart = body.slice(body.indexOf('<div class="flow'));
  // DH-1424: every step is a bar in its lane; a round that ran is a band; nothing is hidden behind a toggle.
  assert.ok(!body.includes('<details class="round') && !body.includes('Show all steps') && !body.includes('steps=all'), 'no round groups and no toggle');
  assert.deepEqual(bandRounds(chart), [1, 2, 3], 'each round that ran has its band');
  // DH-1793: every step is drawn, the bookkeeping step `load` as a mark with its state; DH-1839: so is the skipped step.
  assert.deepEqual(drawnIds(chart).sort(), ids.slice().sort(), 'every step is drawn');
  assert.deepEqual(markIds(chart), [['load', 'completed'], ['synthesis-r1', 'skipped']], 'the bookkeeping and the skipped step are marks with their state');
  assert.equal(levelOf(chart, 'grill-structure-r1'), levelOf(chart, 'grill-risk-r1'), 'the two grills of a round, one dependency level, share one Flow column');
  for (const [before, after] of [['provenance', 'draft-r1'], ['draft-r1', 'grill-risk-r1'], ['grill-risk-r1', 'synthesis-r1'], ['synthesis-r1', 'draft-r2']]) {
    assert.ok(levelOf(chart, before) < levelOf(chart, after), `${before}'s column precedes ${after}'s, which depends on it`);
  }
  for (const [node, icon] of [['synthesis-r1', 'skipped'], ['synthesis-r3', 'failed']]) assert.match(barOf(chart, node), new RegExp(`class="sign-icon sign-${icon}"`), `${node} has its status icon`);
  assert.match(barOf(chart, 'synthesis-r1'), /data-state="skipped"/);
  // A bar is one line: duration, cost and the skip cause are on hover (its title), not in its text.
  for (const node of ['synthesis-r1', 'grill-structure-r2']) assert.match(hover(barOf(chart, node)), /^(synthesis-r1, skipped · )?duration [^·]+ · cost [^·]+/, `${node} has its duration and cost on hover`);
  assert.ok(!face(barOf(chart, 'synthesis-r1')).includes('grill-risk-r1.output'), 'the raw skip condition is not in the bar');
  assert.match(hover(barOf(chart, 'synthesis-r1')), /its condition was false: \$grill-risk-r1\.output != &#39;clean&#39;/, 'the skip cause is on hover');
  assert.match(barOf(chart, 'provenance'), /<span class="gate" title="gate"><svg class="shield"/, 'a step the record lists as a gate has the shield icon');
  assert.ok(!/class="shield"/.test(barOf(chart, 'draft-r1')), 'a plain step has no shield');
  assert.match(body, /\.flow-scroll\{overflow-x:auto/, 'the served stylesheet scrolls a wide chart sideways');
  assert.match(barOf(chart, 'synthesis-r3'), /^<(?:a|div) class="flow-bar pos w kind-ai sign-failed hot"/, 'the failing step is highlighted');
  assert.match(hover(barOf(chart, 'synthesis-r3')), /GATE FAILED: the proposal named no acceptance criteria/, 'with its reason');
  const grill = barOf(chart, 'grill-structure-r2');
  assert.equal(hover(grill), 'duration 1 min 00 s · cost $0.12 · AI step, gpt-6.2-sol-resolved');
  assert.match(grill, /<span class="dur">1 min 00 s<\/span>/, 'the bar shows its duration');
  // DH-1425: on the run page a bar opens the step's card, and the card links its transcript in Archon, in a new tab.
  // DH-1794: the card is on the page, so the link names it and loads nothing.
  assert.ok(grill.startsWith('<a ') && grill.includes('href="#card-grill-structure-r2"'), 'a step opens its card');
  const card = (await page(s.url, `/p/shop/workflows/run/${ID(5)}?step=grill-structure-r2`)).split('<aside class="step-card" data-card="grill-structure-r2"')[1]?.split('</aside>')[0] ?? '';
  assert.ok(card.includes(`href="${s.stub.url}console/r/${ID(5)}?node=grill-structure-r2" target="_blank" rel="noopener noreferrer"`), 'the card links its transcript in Archon, in a new tab');
  assert.match(hover(barOf(chart, 'provenance')), /cost not recorded/, 'an unknown cost reads not recorded on hover');
  const wait = await page(s.url, `/p/shop/workflows/run/${ID(6)}`);
  assert.match(barOf(wait, 'synthesis-r3'), /^<(?:a|div) class="flow-bar pos w kind-person sign-paused hot"/);
  assert.match(wait, /waiting for an answer/);
});

// The build fixture run (ID(7)): it passed in round 2, round 3 was skipped; `extra` adds to its journal row.
const buildEvents = () => eventsFor({
  provenance: { state: 'completed' }, implement: { state: 'completed', ms: 5 * MIN, passes: 3, ...claude, kind: 'loop' }, verify: { state: 'completed' },
  'review-r1': { state: 'completed', ...claude }, 'fix-r1': { state: 'completed', ...claude }, 'review-r2': { state: 'completed', ...claude },
  'fix-r2': { state: 'skipped', kind: 'agent', expr: "$review-r2.output == 'fix'" }, 'review-r3': { state: 'skipped', kind: 'agent' }, 'fix-r3': { state: 'skipped', kind: 'agent' },
  'final-gate': { state: 'completed' },
});
const buildRow = (extra = {}) => ({ run: ID(7), verdict: 'passed', at: iso(20 * MIN), startedAt: iso(0), completedAt: iso(20 * MIN), cost: 1, usd: 1, gates: { verify: 'completed', 'final-gate': 'completed' }, ...extra });
// A workflow the page has never seen: a new step, an extra round, one parallel pair.
const oddDef = definition('fixture-flow', [['alpha'], ['beta', ['alpha']], ['gamma', ['alpha']], ...[1, 2, 3, 4].map((r) => [`sweep-r${r}`, [r === 1 ? 'beta' : `sweep-r${r - 1}`]]), ['omega-stage', ['sweep-r4']]]);

test('build: the implement loop reads its pass count, review rounds are bands with one bracket; a new step and an extra round need no page change', async (t) => {
  const s = await start(t);
  const run = runObject({ id: ID(7), status: 'completed', origin: s.checkout, codebase: s.cb, endedAt: 20 * MIN, nodeIds: NODE_IDS });
  s.add(run, buildEvents(), buildDef);
  writeJournal(s.dir, s.b, [buildRow()]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(7)}`);
  const chart = body.slice(body.indexOf('<div class="flow'));
  const loop = barOf(chart, 'implement');
  assert.match(loop, /<span class="pass">pass 3 of 15<\/span>/, 'the loop bar reads its pass count');
  assert.ok(!/Pass \d/.test(body) && !body.includes('pass-row'), 'no per-pass rows');
  assert.ok(!body.includes('<details class="round'), 'no round groups');
  assert.deepEqual(bandRounds(chart), [1, 2], 'review rounds 1 and 2 ran and each has its band');
  assert.match(chart, /<p class="muted round-skip" data-round="3">Round 3 skipped, not needed \(2 steps not drawn\)<\/p>/, 'round 3, all skipped, is one line with no band');
  assert.match(chart, /<div class="cycle pos w" data-cycle="rounds"[^>]*>rounds · limit 3 · settled in round 2<\/div>/, 'one bracket names the cycle, its limit and the round it settled in');
  assert.match(barOf(chart, 'verify'), /class="shield"/, 'a gate has the shield icon');
  assert.equal(hover(barOf(chart, 'review-r1')), 'duration 0 s · cost $0.43 · AI step, sonnet-resolved');
  assert.equal(hover(barOf(chart, 'fix-r2')), 'fix-r2, skipped · duration 0 s · cost not recorded · AI step · its condition was false: $review-r2.output == &#39;fix&#39;');
  assert.ok(!face(barOf(chart, 'fix-r2')).includes('output =='), 'the raw skip condition is not in the bar');
  assert.ok(markIds(chart).some(([id]) => id === 'provenance'), 'a completed script step that is no gate is a mark in the chart (DH-1793)');
  const oddRun = runObject({ id: ID(8), workflow: 'fixture-flow', status: 'completed', origin: s.checkout, codebase: s.cb, nodeIds: oddDef.nodes.map((n) => n.id) });
  s.add(oddRun, eventsFor(Object.fromEntries(oddDef.nodes.map((n) => [n.id, { state: 'completed', ms: 1000, kind: 'agent' }]))), oddDef);
  writeJournal(s.dir, s.b, [{ run: ID(8), workflow: 'fixture-flow', verdict: 'passed', at: iso(30 * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 0.5, usd: 0.5 }]);
  const generic = await page(s.url, `/p/shop/workflows/run/${ID(8)}`);
  assert.deepEqual(bandRounds(generic), [1, 2, 3, 4], 'the extra round has a band of its own');
  assert.ok(generic.includes('data-node="omega-stage"'), 'a new step is drawn');
  assert.equal(levelOf(generic, 'beta'), levelOf(generic, 'gamma'), 'parallel steps share one Flow column');
  for (const file of ['../src/ui-workflows.mjs', '../src/ui-flow.mjs']) {
    const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const name of ['review', 'grill', 'implement', 'synthesis', 'final-gate', 'draft']) assert.ok(!source.includes(name), `${file} names no workflow step (${name})`);
  }
});

// DH-1316: one plain line under the heading says what the run is for; DH-1838: the title's badge says where it stands.
const whyStopped = (body) => (body.match(/<section class="run-outcome-box[^"]*"[\s\S]*?<dt>Why it stopped<\/dt><dd>([\s\S]*?)<\/dd>/)?.[1] ?? '').replace(/<[^>]+>/g, '');
const summaryLine = (body) => {
  const all = [...body.matchAll(/<p class="run-summary">([\s\S]*?)<\/p>/g)];
  assert.equal(all.length, 1, 'the page holds one summary line');
  return { text: all[0][1].replace(/<[^>]+>/g, ''), at: all[0].index };
};

test('run summary: a settled build run opens with its noun, task and round, its verdict in the title; its step bars say what kind of step they are', async (t) => {
  const s = await start(t);
  s.add(runObject({ id: ID(7), status: 'completed', origin: s.checkout, codebase: s.cb, endedAt: 20 * MIN, nodeIds: NODE_IDS }), buildEvents(), buildDef);
  writeJournal(s.dir, s.b, [buildRow({ task: 'DH-1308' })]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(7)}`);
  const line = summaryLine(body);
  assert.equal(line.text, 'Build of DH-1308 · round 2', 'a settled run drops its steps done and its verdict (DH-1838)');
  assert.ok(body.includes(`<h1>hornbook-task ${SIGN('done', 'Passed')}</h1>`), 'the verdict is the title badge');
  assert.ok(line.at < body.indexOf('<section class="panel graph-section">'), 'the summary line comes before the step graph');
  // DH-1424: a bar's title holds the kind sentence the step card's details held, after its duration and cost.
  const about = (node) => hover(barOf(body, node))?.split(' · ').slice(2).join(' · ') ?? null;
  assert.match(about('verify'), /^automatic check\b/, 'a script step says so');
  assert.match(about('verify'), /gate: the run stops if it fails/, 'and a gate says what it does');
  assert.match(about('review-r1'), /^AI step\b/);
  assert.match(about('implement'), /^repeats, up to 15 passes/);
  // DH-1839: a skipped step is a mark, whose hover text starts with its name and state.
  assert.match(hover(barOf(body, 'fix-r2')), /^fix-r2, skipped · duration [^·]+ · cost [^·]+ · AI step\b.*its condition was false/, 'a skipped step gives its reason after its kind');
});

test('run summary: a failed, a waiting, an unknown workflow and a journal-only run', async (t) => {
  const s = await start(t);
  const ids = groomDef.nodes.map((n) => n.id);
  s.add(runObject({ id: ID(5), workflow: 'hornbook-groom', status: 'failed', origin: s.checkout, codebase: s.cb, endedAt: 40 * MIN, nodeIds: ids }),
    eventsFor(groomSteps({ state: 'failed', ms: 3000, ...claude, error: 'GATE FAILED: the proposal named no acceptance criteria' })), groomDef);
  s.add(runObject({ id: ID(6), workflow: 'hornbook-groom', status: 'paused', origin: s.checkout, codebase: s.cb, nodeIds: ids }), eventsFor(groomSteps({ state: 'waiting', kind: 'wait', ms: 10 })));
  s.add(runObject({ id: ID(8), workflow: 'fixture-flow', status: 'completed', origin: s.checkout, codebase: s.cb, nodeIds: oddDef.nodes.map((n) => n.id) }),
    eventsFor(Object.fromEntries(oddDef.nodes.map((n) => [n.id, { state: 'completed', ms: 1000, kind: 'agent' }]))), oddDef);
  writeJournal(s.dir, s.b, [
    { run: ID(5), workflow: 'hornbook-groom', verdict: 'blocked', at: iso(40 * MIN), startedAt: iso(0), completedAt: iso(40 * MIN), cost: 1, usd: 1 },
    { run: ID(6), workflow: 'hornbook-groom' },
    { run: ID(8), workflow: 'fixture-flow', verdict: 'passed', at: iso(30 * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 0.5, usd: 0.5 },
    { run: ID(9), task: 'DH-1', verdict: 'passed', at: iso(35 * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 0.5, usd: 0.5 },
  ]);
  const text = async (id) => summaryLine(await page(s.url, `/p/shop/workflows/run/${id}`)).text;
  // DH-1739: the summary names the failed step; its reason moved to the outcome block's "Why it stopped".
  assert.ok((await text(ID(5))).endsWith('failed at synthesis-r3'), 'a failed run names its failed step');
  assert.match(whyStopped(await page(s.url, `/p/shop/workflows/run/${ID(5)}`)), /failed at synthesis-r3: GATE FAILED: the proposal named no acceptance criteria/, 'the outcome block gives the reason');
  // DH-1838: the step that waits is named on the card's paused line, not in the summary.
  const waiting = await page(s.url, `/p/shop/workflows/run/${ID(6)}`);
  assert.ok(!summaryLine(waiting).text.includes('synthesis-r3'), 'the summary does not name the waiting step');
  assert.match(waiting, /<p class="outcome-paused">[^]*?waiting for an answer at synthesis-r3<\/p>/, 'the paused line names the step that waits');
  assert.ok((await text(ID(8))).startsWith(`fixture-flow of ${ID(8).slice(0, 8)}`), 'an unknown workflow keeps its name, a run with no task its short id');
  await listsRead(s);
  assert.equal(await text(ID(9)), 'Build of DH-1 Task 1', 'a run Archon does not list shows its noun and its task with the title only (its verdict is the title badge)');
});

test('bookkeeping: completed and skipped script steps that are no gate are marks in the chart; a gate, an agent and a failed script step are bars', async (t) => {
  const s = await start(t);
  const exec = { kind: 'exec' };
  const def = definition('hornbook-task', [['prep', [], exec], ['tidy', ['prep'], exec], ['check', ['tidy'], exec], ['work', ['check'], { kind: 'agent', provider: 'claude' }], ['publish', ['work'], exec]]);
  s.add(runObject({ id: ID(70), status: 'failed', origin: s.checkout, codebase: s.cb, endedAt: 5 * MIN, nodeIds: def.nodes.map((n) => n.id) }), eventsFor({
    prep: { state: 'completed', ms: 1000 }, tidy: { state: 'skipped' }, check: { state: 'completed', ms: 2000 }, work: { state: 'completed', ms: MIN, ...claude },
    publish: { state: 'failed', ms: 500, error: 'publish refused' },
  }), def);
  writeJournal(s.dir, s.b, [{ run: ID(70), verdict: 'failed', at: iso(5 * MIN), startedAt: iso(0), completedAt: iso(5 * MIN), cost: 1, usd: 1, gates: { check: 'completed' } }]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(70)}`);
  const chart = body.slice(body.indexOf('<section class="panel graph-section">'));
  // DH-1793: a bookkeeping step is a mark in its own lane at its level (DH-1767), linking its card; no list under the chart.
  assert.deepEqual(drawnIds(chart).sort(), ['check', 'prep', 'publish', 'tidy', 'work'], 'every step is drawn');
  for (const id of ['check', 'work', 'publish']) assert.ok(!/\bmark\b/.test(barOf(chart, id).split('>')[0]), `${id} is a bar`);
  assert.ok(!chart.includes('data-lane="Gates"'), 'no Gates lane: each mark sits in its step\'s lane');
  assert.deepEqual(markIds(chart), [['prep', 'completed'], ['tidy', 'skipped']], 'the completed and skipped script steps that are no gate are marks with their state');
  assert.ok(!chart.includes('flow-folded') && !/bookkeeping steps?</.test(chart), 'no bookkeeping disclosure');
  for (const id of ['prep', 'tidy']) assert.match(chart, new RegExp(`data-node="${id}"[^>]*href="#card-${id}"`), `${id}'s mark opens its card on the page (DH-1794)`);
  assert.ok(!chart.includes('Show all steps') && !chart.includes('bookkeeping steps hidden') && !chart.includes('steps=all'), 'no toggle and no hidden-steps line');
  // DH-2386: the flow-lit script lights lines on pointing or tapping; showing the steps still needs no script.
  assert.ok(!/<script\b/.test(chart.replace(/<script id="(?:release-(?:reload|restart)|flow-lit)">[\s\S]*?<\/script>/g, '')), 'the chart needs no script');
  const old = await page(s.url, `/p/shop/workflows/run/${ID(70)}?steps=all`);
  assert.deepEqual(drawnIds(old).sort(), drawnIds(chart).sort(), 'the old ?steps=all address draws the same chart');
  assert.ok(!old.includes('Hide bookkeeping steps'));
  const chosen = await page(s.url, `/p/shop/workflows/run/${ID(70)}?step=prep`);
  assert.match(chosen, /data-node="prep"[^>]*aria-current="step"/, 'a selected bookkeeping step is marked');
  // The list page draws an opened run's chart the same way, its bars linking that run's transcripts.
  s.add(runObject({ id: ID(71), status: 'running', origin: s.checkout, codebase: s.cb, nodeIds: def.nodes.map((n) => n.id) }), eventsFor({ prep: { state: 'completed' }, tidy: { state: 'running' } }), def);
  const list = await page(s.url, opened(ID(71)));
  const graph = list.slice(list.indexOf('<section class="panel graph-section">'));
  assert.deepEqual(drawnIds(graph).sort(), ['check', 'prep', 'publish', 'tidy', 'work'], 'the list page draws every step');
  assert.deepEqual(markIds(graph), [['prep', 'completed'], ['check', 'pending'], ['publish', 'pending']], 'the quiet script steps as marks');
  assert.match(barOf(graph, 'tidy'), /^<a class="flow-bar pos w kind-script sign-running"/, 'and the running one as a bar');
  assert.ok(barOf(graph, 'tidy').includes(`console/r/${ID(71)}?node=tidy`), 'linked to its transcript');
  assert.ok(!graph.includes('Show all steps'));
});

// DH-1838: the header card leads the page with the run's time and where it went, before the step graph (it replaced
// DH-1425's run header in the graph section); a bar opens its step's card, and the selected bar is marked.
test('run page cards', async (t) => {
  const s = await start(t);
  s.add(runObject({ id: ID(7), status: 'completed', origin: s.checkout, codebase: s.cb, endedAt: 20 * MIN, nodeIds: NODE_IDS }), buildEvents(), buildDef);
  writeJournal(s.dir, s.b, [buildRow()]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(7)}`);
  const [header, section, chart] = ['id="outcome"', '<section class="panel graph-section">', '<div class="flow">'].map((m) => body.indexOf(m));
  assert.ok(header >= 0 && header < section && section < chart, 'the header card comes before the graph section and its chart');
  assert.ok(!body.includes('<div class="run-header">'), 'no run header in the graph section');
  const top = body.slice(header, section);
  assert.match(visible(top).replace(/\s+/g, ' '), /round 2/, 'it names the round');
  assert.match(visible(top).replace(/\s+/g, ' '), /took 20 min 00 s/, 'with the recorded time taken');
  assert.ok(top.includes('Where the time went'), 'the time block is in the header card');
  assert.ok(!body.slice(section, chart).includes('Where the time went'), 'and not in the graph section');
  const href = `/p/shop/workflows/run/${ID(7)}?step=review-r1`;
  // DH-1794: a bar links its card on the page; an old ?step= address still opens that card and marks its bar.
  assert.ok(barOf(body, 'review-r1').includes('href="#card-review-r1"'), 'a step bar links its card');
  assert.ok(!body.includes(' data-open>') && !body.includes('aria-current="step"'), 'no card open and no selected bar without ?step');
  const open = await page(s.url, href);
  const card = open.split('<aside class="step-card" data-card="review-r1"')[1]?.split('</aside>')[0] ?? '';
  assert.match(card, /^ id="card-review-r1" data-open>/, "the step's card is shown");
  assert.ok(!card.includes('href="#step-review-r1"') && !open.includes('id="step-review-r1"'), 'no link without a detail section');
  assert.match(card, /Run artifacts unavailable/);
  assert.match(barOf(open, 'review-r1'), /aria-current="step"/, 'the selected bar is marked');
  assert.equal((open.match(/class="flow-bar [^>]*aria-current="step"/g) ?? []).length, 1, 'one bar is marked');
});

test('run page order: the header card leads, the chart follows at full width, the step cards sit in the pinned panel and no runs table follows (DH-1473, DH-1584, DH-1794, DH-1838); the list page opens a graph inside its table', async (t) => {
  const s = await start(t);
  const run = runObject({ id: ID(61), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 0, nodeIds: NODE_IDS });
  s.add(run, eventsFor({ provenance: { state: 'completed', ms: 1000 }, implement: { state: 'running', ms: 0, ...claude } }), buildDef);
  writeJournal(s.dir, s.b, [{ run: ID(61), task: 'DH-1' }, ...[62, 63, 64].map((n, i) => ({ run: ID(n), task: 'DH-1', verdict: 'passed', at: iso((10 - i) * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }))]);
  const where = (body, ...marks) => marks.map((m) => { const at = body.indexOf(m); assert.ok(at >= 0, `the page has ${m}`); return at; });
  const body = await page(s.url, `/p/shop/workflows/run/${ID(61)}?step=implement`);
  const [header, chart, cards] = where(body, 'id="outcome"', '<div class="flow"', '<div class="step-panel">');
  assert.ok(header < chart, 'the header card comes before the chart');
  assert.ok(!body.includes('<section class="panel run-panel"'), 'the run page has no run panel');
  assert.ok(chart < cards && !body.slice(0, cards).includes('<aside class="step-card"'), 'the step cards follow it, in the pinned panel, not above the chart');
  assert.ok(!body.includes('<table class="runs run-list"') && !body.includes('<tr data-run='), 'the run page lists no other runs');
  const list = await page(s.url, opened(ID(61)));
  const [listTable, listGraph, listEnd, listPanel] = where(list, '<table class="runs run-list"', '<section class="panel graph-section">', '</table>', '<section class="panel run-panel"');
  assert.ok(listTable < listGraph && listGraph < listEnd && listEnd < listPanel, 'the Workflows list page keeps the table first, the opened graph inside it (DH-2917)');
});

test('skipped round: a round whose steps were skipped but for its completed check is one line with no band', async (t) => {
  const s = await start(t);
  const def = definition('hornbook-groom', [['provenance'], ...[1, 2, 3].flatMap((r) => [
    [`draft-r${r}`, [r === 1 ? 'provenance' : `refine-cycle-check-r${r - 1}`], { kind: 'agent', when: `$refine-cycle-check-r${r - 1}.output == 'again'` }],
    [`grill-r${r}`, [`draft-r${r}`], { kind: 'agent' }],
    [`refine-cycle-check-r${r}`, [`grill-r${r}`], { kind: 'exec', trigger_rule: 'all_done' }],
  ])]);
  const steps = { provenance: { state: 'completed' } };
  for (const r of [1, 2]) Object.assign(steps, { [`draft-r${r}`]: { state: 'completed', kind: 'agent' }, [`grill-r${r}`]: { state: 'completed', kind: 'agent' }, [`refine-cycle-check-r${r}`]: { state: 'completed' } });
  Object.assign(steps, { 'draft-r3': { state: 'skipped', kind: 'agent' }, 'grill-r3': { state: 'skipped', kind: 'agent' }, 'refine-cycle-check-r3': { state: 'completed' } });
  const run = runObject({ id: ID(9), workflow: 'hornbook-groom', status: 'completed', origin: s.checkout, codebase: s.cb, endedAt: 10 * MIN, nodeIds: def.nodes.map((n) => n.id) });
  s.add(run, eventsFor(steps), def);
  writeJournal(s.dir, s.b, [{ run: ID(9), workflow: 'hornbook-groom', verdict: 'passed', at: iso(10 * MIN), startedAt: iso(0), completedAt: iso(10 * MIN), cost: 1, usd: 1 }]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(9)}`);
  const skip = [...body.matchAll(/<p class="muted round-skip" data-round="(\d+)">([^<]*)<\/p>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(skip, [['3', 'Round 3 skipped, not needed (3 steps not drawn)']], 'round 3 is one line');
  assert.deepEqual(bandRounds(body), [1, 2], 'with no band; the rounds that ran have theirs');
  assert.ok(!body.includes('<details class="round'), 'no round groups');
  // DH-1457: a not-needed round draws no step, its round check included.
  assert.ok(!body.includes('data-node="draft-r3"') && !body.includes('data-node="refine-cycle-check-r3"'), 'its steps and its check are not drawn');
  assert.match(body, /<div class="cycle pos w" data-cycle="refine-cycle"[^>]*>refine-cycle · limit 3 · settled in round 2<\/div>/, 'one bracket names the cycle, its limit and the round it settled in');
});

// DH-1275, DH-1424: each round's band label carries the round's result chip, read from the run's recorded artifacts folder.
const roundHead = (body, n) => { const at = body.indexOf(`<div class="band pos w" data-round="${n}"`); return at < 0 ? '' : body.slice(at).split('</div>')[0]; };
const roundChip = (body, n) => roundHead(body, n).match(/<span class="sign sign-[a-z-]+"><span class="sign-icon" aria-hidden="true">[^<]*<\/span>([^<]*)</)?.[1] ?? null;
const settledBuild = (s, n) => s.add(runObject({ id: ID(n), status: 'completed', origin: s.checkout, codebase: s.cb, nodeIds: NODE_IDS }), eventsFor({
  provenance: { state: 'completed' }, implement: { state: 'completed' }, verify: { state: 'completed' },
  ...Object.fromEntries([1, 2, 3].flatMap((r) => [[`review-r${r}`, { state: 'completed', kind: 'agent' }], [`fix-r${r}`, { state: 'completed', kind: 'agent' }]])), 'final-gate': { state: 'completed' },
}), buildDef);
const finding = (severity) => ({ id: `F-${severity}`, severity, title: 'Secret-Finding-Text', file: 'src/a.mjs' });
const verdictRow = (n, extra) => ({ run: ID(n), task: 'DH-1', verdict: 'passed', at: iso(20 * MIN), startedAt: iso(0), completedAt: iso(20 * MIN), cost: 1, usd: 1, ...extra });

test('round chips: a build run\'s reviews and a groom run\'s syntheses give 1 blocker, N blockers or approved; a round with no file has none', async (t) => {
  const s = await start(t);
  settledBuild(s, 81);
  s.add(runObject({ id: ID(82), workflow: 'hornbook-groom', status: 'completed', origin: s.checkout, codebase: s.cb, nodeIds: groomDef.nodes.map((n) => n.id) }),
    eventsFor(groomSteps({ state: 'completed' })), groomDef);
  writeJournal(s.dir, s.b, [
    verdictRow(81, { files: { 'reviews/01.json': { n: 1, verdict: 'changes', findings: [finding('blocker'), finding('should')] }, 'reviews/02.json': { n: 2, verdict: 'approve', findings: [] } } }),
    verdictRow(82, { workflow: 'hornbook-groom', files: { 'rounds/1/synthesis.json': { round: 1, findings: [finding('blocker'), finding('blocker'), finding('nit')] }, 'rounds/2/synthesis.json': { round: 2, findings: [] } } }),
  ]);
  const build = await page(s.url, `/p/shop/workflows/run/${ID(81)}`);
  assert.deepEqual([1, 2, 3].map((n) => roundChip(build, n)), ['1 blocker', 'approved', null], 'build rounds: 1 blocker, approved, and no chip without a file');
  assert.ok(!roundHead(build, 3).includes('class="sign '));
  assert.ok(roundHead(build, 1).includes(SIGN('failed', '1 blocker')));
  assert.ok(roundHead(build, 2).includes(SIGN('done', 'approved')));
  assert.ok(!build.includes('Secret-Finding-Text'), 'only counts are shown, never a finding\'s text');
  const groom = await page(s.url, `/p/shop/workflows/run/${ID(82)}`);
  assert.deepEqual([1, 2, 3].map((n) => roundChip(groom, n)), ['2 blockers', 'approved', null], 'groom rounds: 2 blockers, approved, none');
});

test('round chips: an invalid, oversize or linked file is not readable, and a run with no recorded artifacts folder has no chip', async (t) => {
  const s = await start(t);
  settledBuild(s, 83);
  settledBuild(s, 84);
  const big = { n: 2, findings: [{ ...finding('blocker'), pad: 'x'.repeat(1 << 20) }] };
  writeJournal(s.dir, s.b, [
    verdictRow(83, { files: { 'valid.json': { findings: [finding('blocker')] }, 'reviews/01.json': '{"findings": [', 'reviews/02.json': big, 'reviews/03.json': { link: '../valid.json' } } }),
    verdictRow(84, { artifacts: false, files: { 'reviews/01.json': { findings: [finding('blocker')] } } }),
  ]);
  const bad = await page(s.url, `/p/shop/workflows/run/${ID(83)}`);
  assert.deepEqual([1, 2, 3].map((n) => roundChip(bad, n)), ['not readable', 'not readable', 'not readable'], 'bad JSON, a file over 1 MiB and a symlink are each not readable');
  const none = await page(s.url, `/p/shop/workflows/run/${ID(84)}`);
  assert.deepEqual(bandRounds(none), [1, 2, 3], 'its rounds are drawn');
  assert.ok([1, 2, 3].every((n) => roundChip(none, n) === null), 'a run whose journal row names no artifacts folder shows no chip');
});

test('two checkouts: only runs proved to be this checkout\'s are drawn, an ambiguous one is omitted and named', async (t) => {
  const s = await start(t);
  const other = path.join(TEST_TMP, 'elsewhere-checkout');
  const mk = (n, origin, extra = {}) => runObject({ id: ID(n), status: 'running', origin, codebase: s.cb, startedAt: n, ...extra });
  s.add(mk(10, s.checkout), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  s.add(mk(11, other), eventsFor({ a: { state: 'running' } }));
  s.add(mk(12, '/tmp/hb-workflow-source-AAA'), eventsFor({ a: { state: 'running' } }));
  s.add(mk(13, '/tmp/hb-workflow-source-BBB'), eventsFor({ a: { state: 'running' } }));
  s.add(mk(14, undefined), eventsFor({ a: { state: 'running' } }));
  writeJournal(s.dir, s.b, [{ run: ID(10) }, { run: ID(12) }]);
  const body = await page(s.url, '/p/shop/workflows');
  assert.ok(body.includes(`data-run="${ID(10)}"`), 'a run whose origin is this checkout is drawn');
  assert.ok(body.includes(`data-run="${ID(12)}"`), 'a temporary source named by the launch log is drawn');
  for (const n of [11, 13, 14]) assert.ok(!body.includes(`data-run="${ID(n)}"`), `run ${n} is not drawn`);
  assert.match(body, /2 Archon runs could not be proved to belong to this checkout and are omitted: 00000013, 00000014/, 'ambiguous rows are named');
  assert.ok(!body.includes('00000011'), 'a run of another checkout is dropped without being rebound');
  assert.equal((await get(`${s.url}p/shop/workflows/run/${ID(11)}`)).status, 404, 'another checkout\'s run has no page here');
  assert.equal((await get(`${s.url}p/shop/workflows/run/${ID(13)}`)).status, 404);
  assert.ok(!s.stub.requests.some((r) => r.path.endsWith(ID(11))), 'its detail was never requested');
  assert.ok(!s.stub.requests.some((r) => r.path === '/api/codebases' && r.query), 'no unscoped fallback is requested');
});

test('redirects and bounds: a same-origin redirect is followed, a foreign one is not, and every read is capped', async (t) => {
  const foreign = [];
  const far = http.createServer((req, res) => { foreign.push(req.url); res.end('[]'); });
  await new Promise((r) => far.listen(0, '127.0.0.1', r));
  t.after(() => far.close());
  const s = await start(t, { stub: { redirects: { '/api/codebases': `http://127.0.0.1:${far.address().port}/api/codebases` } } });
  writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1', verdict: 'passed', at: iso(MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }]);
  const body = await page(s.url, '/p/shop/workflows');
  assert.deepEqual(foreign, [], 'no request leaves the selected origin');
  assert.match(body, /Archon codebase list is unavailable: a redirect left the console origin/);
  assert.ok(body.includes(`data-run="${ID(1)}"`), 'recorded history stays');
  assert.ok(!s.stub.requests.some((r) => r.path === '/api/dashboard/runs'), 'the run list is not read without a codebase');
  s.stub.redirects = { '/api/dashboard/runs': '/api/dashboard/runs?codebaseId=cb1&limit=100&via=redirect' };
  s.stub.requests.length = 0;
  const redirected = await page(s.url, '/p/shop/workflows');
  assert.ok(s.stub.requests.some((r) => r.query.includes('via=redirect')), 'a redirect on the same origin is followed');
  assert.ok(!/Archon run list is unavailable/.test(redirected));
});

test('bounds: an oversize console answer is refused and the request count stays capped', async (t) => {
  const s = await start(t, { stub: { big: true }, extra: { limits: { recent: 25, drawn: 5, list: 100, requests: 24, redirects: 3, timeoutMs: 4000, bytes: 4096 } } });
  s.add(runObject({ id: ID(1), status: 'running', origin: s.checkout, codebase: s.cb }));
  const body = await page(s.url, '/p/shop/workflows');
  assert.match(body, /Archon run list is unavailable: answered more than 4096 bytes/);
  const capped = await start(t, { extra: { limits: { recent: 25, drawn: 5, list: 100, requests: 3, redirects: 3, timeoutMs: 4000, bytes: 1 << 20 } } });
  capped.add(runObject({ id: ID(2), status: 'running', origin: capped.checkout, codebase: capped.cb }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  // DH-1259: the header's running counter makes its own bounded read and reuses it; take it first so only the view's reads count.
  await page(capped.url, '/p/shop/backlog');
  capped.stub.requests.length = 0;
  const limited = await page(capped.url, '/p/shop/workflows');
  assert.ok(capped.stub.requests.length <= 3, 'no more requests than the cap are made');
  assert.match(limited, /the page request limit was reached/);
});

test('many active runs: every run is a row, five are read, each with its own detail read, and the rest say not read', async (t) => {
  const s = await start(t);
  for (let n = 20; n < 28; n++) s.add(runObject({ id: ID(n), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: n }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  const body = await page(s.url, '/p/shop/workflows');
  assert.equal((body.match(/<tr data-run=/g) ?? []).length, 8, 'every active run is a row');
  const row = (n) => body.slice(body.indexOf(`data-run="${ID(n)}"`)).split('</tr>')[0];
  for (let n = 23; n < 28; n++) assert.match(row(n), /<td class="run-step"><span class="live-dot" aria-hidden="true"><\/span>a<\/td>/, `run ${n} shows its current step`);
  for (let n = 20; n < 23; n++) assert.match(row(n), /<td class="run-step"><span class="dash" title="not read: only the newest 5 active runs are read">—<\/span><\/td>/, `run ${n}, the sixth or later, is a row whose step is a dash saying why`);
  assert.match(body, /the other 3 show a dash/);
  assert.equal(s.stub.requests.filter((r) => /^\/api\/workflows\/runs\//.test(r.path)).length, 5);
  assert.equal(s.stub.requests.filter((r) => r.path === '/api/workflows').length, 1, 'the definition is read once for the page');
  const sixth = s.stub.runs.get(ID(22));
  sixth.run.current_step_name = 'implement';
  sixth.events = eventsFor({ review: { state: 'running' }, audit: { state: 'running' } });
  const inspected = await page(s.url, '/p/shop/workflows?inspect=run:' + ID(22) + ':0');
  const selected = inspected.split('data-run="' + ID(22) + '"')[1].split('</tr>')[0];
  assert.match(selected, /aria-selected="true"/);
  assert.match(selected, /class="run-step">.*review.*audit/);
  assert.doesNotMatch(selected, /implement/);
  assert.equal(s.stub.requests.filter(r => r.path === '/api/workflows/runs/' + ID(22)).length, 1);
});

// DH-1373: no console started is not a fault. DH-1469: the list page then needs no console line, as its runs in progress
// come from Archon's run list. DH-1423: a run page draws its step graph from the definition and the record.
test('no console running: no console line, the recorded history stays, no warning', async (t) => {
  const s = await start(t, { up: false });
  writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1', verdict: 'passed', at: iso(MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }]);
  const body = await page(s.url, '/p/shop/workflows');
  assert.ok(!body.includes('live runs are not shown') && !body.includes('class="muted idle"'), 'no console line');
  assert.ok(!body.includes('class="unavailable"'), 'no warning box');
  assert.ok(!body.includes('Live runs are unavailable'));
  assert.ok(body.includes(`data-run="${ID(1)}"`), 'the journal run row is listed');
  assert.equal(s.stub.requests.length, 0, 'an unstarted console is not read');
  const run = await page(s.url, `/p/shop/workflows/run/${ID(1)}`);
  assert.ok(run.includes(`${SIGN('done', 'Passed')}</h1>`), 'the recorded verdict stays, as the title badge (DH-1838)');
  assert.ok(!run.includes('no step graph is drawn') && !run.includes('class="muted idle"'), 'no console line in place of the graph');
  // The fixture's journal names an artifacts folder that is not this run's, so its record is refused and named, not read.
  // DH-2897: with neither a record nor a console nobody knows its steps, so no graph is drawn.
  assert.ok(!run.includes('panel graph-section'), 'no graph of steps nobody knows');
  assert.ok(!run.includes('class="run-elsewhere"'), 'the record is on this computer, so nothing says it is not');
  assert.match(run, /Recorded sources are not read: its artifacts folder is not this run&#39;s\./);
  assert.ok(!run.includes('step graph is unavailable') && !run.includes('Archon console is unavailable'), 'no console warning on the run page');
  assert.equal(s.stub.requests.length, 0);
});

// DH-1469: the runs in progress come from Archon's run list, so with no console they still head the list, marked running.
test('no console running: the runs in progress from the run list come first with a running mark, newest first', async (t) => {
  let checkout;
  const listed = (step, o) => ({ ...runObject({ codebase: { id: 'cb1' }, origin: checkout, ...o }), current_step_name: step });
  const list = async () => ({ runs: [
    listed('implement', { id: ID(1), workflow: 'hornbook-task', status: 'running', startedAt: 0, message: 'Backlog task DH-4 (version x): Task 4' }),
    listed('grill-risk', { id: ID(2), workflow: 'hornbook-groom', status: 'running', startedAt: 2 * MIN, message: 'Backlog task DH-3 (version x): Task 3' }),
    listed('verify', { id: ID(3), workflow: 'hornbook-task', status: 'completed', startedAt: 3 * MIN }),
  ] });
  const s = await start(t, { up: false, extra: { runList: list } });
  checkout = s.checkout;
  writeJournal(s.dir, s.b, [{ run: ID(9), task: 'DH-1', verdict: 'passed', at: iso(MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }]);
  const body = await page(s.url, '/p/shop/workflows');
  assert.deepEqual([...body.matchAll(/<tr data-run="([^"]+)"/g)].map((m) => m[1]), [ID(2), ID(1), ID(9)], 'the two runs in progress first, newest first, then the recorded run');
  const row = (n) => body.slice(body.indexOf(`data-run="${ID(n)}"`)).split('</tr>')[0];
  for (const [n, step] of [[1, 'implement'], [2, 'grill-risk']]) {
    assert.ok(row(n).includes(RUNNING), `run ${n} has a running mark`);
    assert.match(row(n), new RegExp(`<td class="run-step"><span class="live-dot" aria-hidden="true"></span>${step}</td>`), `run ${n} shows the step the list names`);
  }
  assert.ok(!body.includes('live runs are not shown'), 'no "live runs are not shown" line');
  assert.ok(body.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 runs</span>'));
  assert.equal(s.stub.requests.length, 0, 'no console is read');
});

const homesBinary = (platform) => platform === 'win32' ? 'archon.exe' : 'archon';

test('the two-home fixture selects a Windows executable', () => {
  assert.equal(homesBinary('win32'), 'archon.exe');
  assert.equal(homesBinary('linux'), 'archon');
});

// DH-1693: a project whose runs ran under an Archon home of its own. With two fixture homes, each with its own run list
// (archon-homes-fixture.mjs), and a journal whose launch row names the second, the Workflows page lists the runs in
// progress of both homes like any other runs, and the second home's run keeps its task from the launch row.
test('another Archon home: the runs in progress of a home the journal names are listed like any other', async (t) => {
  const pin = '0.17.1-homes';
  const binary = homesBinary(process.platform);
  const s = await start(t, { pin, binary, up: false, extra: { runList: (dir, homes) => startRunsListing(dir, { homes, timeout: 60000 }).wait() } });
  placeStandIn(toolPath('archon', { version: pin, bin: { [PLATFORM]: binary } }));
  setEnv(t, 'NODE_OPTIONS', homesShim(path.join(s.b.root, 'stand-in')));
  const other = path.join(s.b.root, 'own-base', 'hornbook-engines', pin);
  const listed = (o) => ({ ...runObject({ codebase: { id: 'cb1' }, origin: s.checkout, ...o }), current_step_name: 'implement' });
  homeRuns(path.join(process.env.ARCHON_HOME, 'hornbook-engines', pin), [listed({ id: ID(1), status: 'running', startedAt: 0 })]);
  homeRuns(other, [listed({ id: ID(2), status: 'running', startedAt: MIN, message: 'no task named' }), listed({ id: ID(3), status: 'completed', startedAt: 2 * MIN })]);
  writeJournal(s.dir, s.b, [{ run: ID(2), task: 'DH-1', archonHome: other }]);
  const body = await page(s.url, '/p/shop/workflows');
  assert.deepEqual([...body.matchAll(/<tr data-run="([^"]+)"/g)].map((m) => m[1]), [ID(2), ID(1)], 'both homes\' runs in progress, newest first');
  const row = body.slice(body.indexOf(`data-run="${ID(2)}"`)).split('</tr>')[0];
  assert.ok(row.includes(RUNNING));
  assert.match(row, /DH-1/, 'the task its launch row names');
  assert.ok(body.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 runs</span>'));
});

for (const [name, opts, reads] of [
  ['a 0.14.0 pin', { pin: '0.14.0', version: '0.14.0' }, 0],
  ['no pin', { pin: null, version: '0.14.0' }, 0],
  ['--legacy-console', { pin: '0.17.1', version: '0.14.0', extra: { legacyConsole: true } }, 0],
  // DH-1271: the counter keeps no unread result, so it reads health again beside the view's own read.
  ['a console that answers 0.14.0 under a newer pin', { pin: '0.17.1', version: '0.14.0' }, 2],
]) {
  test(`legacy console (${name}): live data is named unavailable and the recorded rows stay`, async (t) => {
    const { pin = '0.17.1' } = opts;
    const s = await start(t, opts);
    s.add(runObject({ id: ID(30), status: 'running', origin: s.checkout, codebase: s.cb }), eventsFor({ a: { state: 'running' } }));
    writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1', verdict: 'passed', at: iso(MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }]);
    // DH-1259: the header's running counter reads at most health; take it first so its first read is not counted.
    await page(s.url, '/p/shop/backlog');
    assert.deepEqual(s.stub.requests.filter((r) => r.path !== '/api/health'), [], 'the counter reads no live list, codebase or detail');
    s.stub.requests.length = 0;
    const body = await page(s.url, '/p/shop/workflows');
    assert.match(body, /Live runs and step graphs are unavailable: the console is a 0\.14\.0 console/);
    if (pin !== null) assert.ok(body.includes(`href="${s.stub.url}" target="_blank" rel="noopener noreferrer" aria-label="Open Archon (opens in a new tab)">Open Archon</a>`), 'the page links to Archon, in a new tab');
    else assert.ok(!body.includes('Open Archon'), 'with no pin no console runs, so none is linked');
    assert.ok(body.includes(`data-run="${ID(1)}"`), 'the recorded recent list stays');
    assert.ok(!body.includes(ID(30)), 'no live run is read');
    assert.deepEqual(s.stub.requests.filter((r) => r.path !== '/api/health'), [], 'no live list, codebase or detail is read');
    assert.ok(s.stub.requests.length <= reads, `health is read ${reads} times at most`);
  });
}

test('later reads: a failing list or detail read keeps the recorded rows and names the source', async (t) => {
  const s = await start(t);
  installDefinition(s.dir, 'hornbook-task', [['a', [], { kind: 'agent' }], ['b', ['a'], { kind: 'agent' }]]);
  s.add(runObject({ id: ID(40), status: 'running', origin: s.checkout, codebase: s.cb, nodeIds: ['a', 'b'] }), eventsFor({ a: { state: 'completed', kind: 'agent' }, b: { state: 'running' } }), definition('hornbook-task', [['a'], ['b', ['a']]]));
  journalOf(s.dir, recordedRun(s, ID(1), { steps: { a: { state: 'completed', ms: MIN }, b: { state: 'completed', ms: MIN } } }));
  const ok = await page(s.url, opened(ID(40)));
  assert.ok(ok.includes('data-node="b"'));
  s.stub.failing = { '/api/workflows/runs/': 500 };
  const detail = await page(s.url, '/p/shop/workflows');
  assert.match(detail, /Archon run detail 00000040 is unavailable: answered 500/);
  assert.ok(detail.includes(`data-run="${ID(1)}"`), 'recorded rows stay when a detail read fails');
  assert.ok(detail.includes(`data-run="${ID(40)}"`), 'the listed run stays');
  s.stub.failing = { '/api/dashboard/runs': 503 };
  const list = await page(s.url, '/p/shop/workflows');
  assert.match(list, /Archon run list is unavailable: answered 503/);
  assert.ok(list.includes(`data-run="${ID(1)}"`), 'recorded rows stay when the list read fails');
  // DH-1423: a recorded run's page draws its graph from the installed definition while the list read fails.
  const recorded = await page(s.url, `/p/shop/workflows/run/${ID(1)}`);
  assert.ok(recorded.includes('data-node="a"') && recorded.includes('data-node="b"'), 'the recorded run\'s graph is drawn');
  assert.ok(!recorded.includes('step graph is unavailable') && !recorded.includes('no step graph is drawn'));
  s.stub.failing = {};
  s.stub.definitions.length = 0;
  const noDef = await page(s.url, opened(ID(40)));
  assert.ok(!noDef.includes('Archon workflow definition is unavailable'), 'the installed definition is read, so the console\'s is not missed');
  assert.ok(noDef.includes('data-node="a"') && noDef.includes('data-node="b"'), 'the graph is drawn');
  assert.ok(noDef.includes('<g class="edge" data-from="a" data-to="b">'), 'with the dependencies of the installed definition');
});

// ---- DH-1423: a run page draws its steps from the installed definition and the accepted run record ----

// An installed definition written as the build writes one: two-space nodes, four-space keys, the kind from its key.
function installDefinition(dir, name, rows) {
  const body = { loop: ['    loop:', '      max_iterations: 15', '      prompt: |', '        work until done'], agent: ['    prompt: |', '      do the step'], exec: ['    bash: |', '      true'] };
  const lines = [`name: ${name}`, 'nodes:', ...rows.flatMap(([id, deps = [], x = {}]) => [
    `  - id: ${id}`, ...(x.about ? [`    # hb:about ${x.about}`] : []),
    // One block list and the rest inline, as both occur.
    ...(deps.length > 1 ? ['    depends_on:', ...deps.map((d) => `      - ${d}`)] : deps.length ? [`    depends_on: [${deps.join(', ')}]`] : []),
    ...(x.trigger_rule ? [`    trigger_rule: ${x.trigger_rule}`] : []), ...(x.when ? [`    when: "${x.when}"`] : []),
    ...body[x.kind ?? 'exec'],
  ])];
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', name, `${name}.yaml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

// A settled run recorded as hb records one: its artifacts folder in an Archon workspace under the test Archon home, whose
// source links to the checkout, so runSources accepts it. `steps` maps a node to { state, ms, model, effort, tokens, usd }.
function recordedRun(s, id, { workflow = 'hornbook-task', verdict = 'passed', status = 'completed', steps, gates = {}, nodeErrors = {}, files = {}, task = 'DH-1' }) {
  const ws = path.join(process.env.ARCHON_HOME, 'hornbook-engines', '0.17.1', 'workspaces', 'o', path.basename(s.b.root));
  if (!fs.existsSync(path.join(ws, 'source'))) { fs.mkdirSync(ws, { recursive: true }); fs.symlinkSync(s.checkout, path.join(ws, 'source')); }
  const art = path.join(ws, 'artifacts', 'runs', id);
  const model = Object.entries(steps).filter(([, x]) => x.model);
  const record = {
    run: id, workflow, status, verdict, startedAt: iso(0), completedAt: iso(20 * MIN), gates, nodeErrors,
    nodes: Object.fromEntries(Object.entries(steps).map(([n, x]) => [n, x.state])),
    bindings: Object.fromEntries(model.map(([n, x]) => [n, { provider: 'claude', requestedModel: x.model, resolvedModel: `claude-${x.model}-5-5`, effort: x.effort }])),
    steps: Object.fromEntries(model.map(([n, x]) => [n, { provider: 'claude', model: x.model, state: x.state, sessionIds: [], origin: 'fresh', resumeFrom: null }])),
    stepTimings: Object.entries(steps).filter(([, x]) => x.ms).map(([n, x]) => ({ node: n, attempt: null, state: x.state, durationMs: x.ms, startedAt: iso(0) })),
    tokens: { run: { input: 1, output: 1 }, nodes: Object.entries(steps).map(([n, x]) => (x.tokens ? { node: n, state: x.state, use: 'reported', ...x.tokens, costUsd: x.usd, includedIn: null } : { node: n, state: x.state, use: 'none', includedIn: null })) },
  };
  for (const [rel, body] of Object.entries({ 'run-record.json': record, ...files })) {
    fs.mkdirSync(path.dirname(path.join(art, rel)), { recursive: true });
    fs.writeFileSync(path.join(art, rel), JSON.stringify(body));
  }
  return [{ launch: `l-${id.slice(0, 6)}`, run: id, workflow, host: 'h', task }, { run: id, workflow, verdict, release: 'rel-1', artifacts: art, at: iso(20 * MIN), usd: 1, tokens: 0, stopped: null }];
}
const journalOf = (dir, rows) => { fs.mkdirSync(path.dirname(statePath(dir, 'runs.jsonl')), { recursive: true }); fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`); };

const BUILD_ROWS = buildDef.nodes.map((n) => [n.id, n.depends_on, { kind: n.kind, trigger_rule: n.trigger_rule, when: n.when }]);
const opus = { model: 'opus', effort: 'xhigh', tokens: { input: 500, output: 60, cacheRead: 100 }, usd: 0.25 };
const BUILD_STEPS = {
  provenance: { state: 'completed', ms: 1000 },
  implement: { state: 'completed', ms: 4 * MIN, model: 'sonnet', effort: 'high', tokens: { input: 1200, output: 340, cacheRead: 900 }, usd: 0.4321 },
  verify: { state: 'completed', ms: 2000 },
  'review-r1': { state: 'completed', ms: MIN, ...opus }, 'fix-r1': { state: 'completed', ms: 2 * MIN, ...opus },
  'review-r2': { state: 'completed', ms: MIN, ...opus }, 'fix-r2': { state: 'skipped' }, 'review-r3': { state: 'skipped' }, 'fix-r3': { state: 'skipped' },
  'final-gate': { state: 'completed', ms: 3000 },
};
const BUILD_GATES = { verify: 'completed', 'final-gate': 'completed' };
// DH-1424: a fact the bar's title names, as `duration 1 min 00 s · cost $0.25 · ...`.
const fact = (bar, key) => hover(bar)?.split(' · ').find((p) => p.startsWith(`${key} `))?.slice(key.length + 1) ?? null;

test('run bars and cards prefer a recorded resolution to partial engine reports', async (t) => {
  const s = await start(t);
  const rows = [];
  const steps = { implement: { state: 'completed', ms: MIN, model: 'sonnet', provider: 'claude' } };
  const cases = [[213, 'requested only', { requested: 'sonnet' }], [214, 'empty resolution', { resolved: {} }]];
  for (const [n, , model] of cases) {
    const id = ID(n);
    rows.push(...recordedRun(s, id, { steps }));
    const events = eventsFor(steps);
    for (const event of events) if (event.data?.binding) event.data.binding.model = model;
    s.add(runObject({ id, status: 'completed', origin: s.checkout, codebase: s.cb, nodeIds: ['implement'] }), events);
  }
  journalOf(s.dir, rows);
  for (const [n, name] of cases) await t.test(name, async () => {
    const html = await page(s.url, '/p/shop/workflows/run/' + ID(n));
    const bar = html.split('<strong>implement</strong> · ')[1]?.split('</div>')[0] ?? barOf(html, 'implement');
    const card = html.split('data-card="implement"')[1]?.split('</aside>')[0];
    assert.deepEqual([bar.match(/<span class="model">([^<]+)</)?.[1], card?.match(/Runner<\/dt><dd>([^<]+)/)?.[1]],
      ['claude-sonnet-5-5, requested sonnet, effort unknown', 'claude-sonnet-5-5, requested sonnet, effort unknown']);
    assert.doesNotMatch(html, /\[object Object\]/);
  });
});

test('run bars and cards use recorded models, then the launch profile, and never guess a missing profile', async (t) => {
  const s = await start(t);
  const workflow = 'hornbook-task';
  const standard = path.join(s.dir, '.archon', 'workflows', 'hornbook', workflow, workflow + '.yaml');
  const variant = statePath(s.dir, 'releases', 'rel-1', 'provider-profiles', 'codex-builds', workflow + '.yaml');
  for (const [file, model] of [[standard, 'opus'], [variant, 'gpt-6.3-astra']]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `name: hornbook-task
model: ${model}
effort: high
nodes:
  - id: implement
    loop:
      max_iterations: 15
  - id: review-r1
    depends_on: [implement]
    prompt: review
`);
  }
  const digest = hashFile(variant);
  const profileFacts = { variant: digest, source: digest };
  const rows = recordedRun(s, ID(201), { steps: {}, files: { 'run-record.json': {
    run: ID(201), workflow, status: 'completed', verdict: 'passed', nodes: { implement: 'completed' },
    bindings: { implement: { provider: 'codex', resolvedModel: 'gpt-6.3-astra', effort: 'low' } },
  } } });
  rows.push(...recordedRun(s, ID(205), { steps: { 'review-r1': { state: 'completed' } },
    files: { 'provenance.json': { run: ID(205), release: 'rel-1', profile: { id: 'codex-builds', ...profileFacts } } } }));
  for (const [n, profile] of [[202, 'codex-builds'], [203, null], [204, 'missing']]) {
    s.add(runObject({ id: ID(n), status: 'running', origin: s.checkout, codebase: s.cb, nodeIds: ['implement', 'review-r1'] }));
    rows.push({ launch: 'l-' + n, run: ID(n), workflow });
    if (profile) rows.push({ run: ID(n), workflow, profile: { id: profile, ...profileFacts } });
  }
  journalOf(s.dir, rows);
  for (const [n, step, expected] of [[201, 'implement', 'gpt-6.3-astra, assigned low'], [202, 'review-r1', 'planned gpt-6.3-astra, assigned high'],
    [203, 'review-r1', 'model unknown, effort unknown'], [204, 'review-r1', 'model unknown, effort unknown'], [205, 'review-r1', 'planned gpt-6.3-astra, assigned high']]) {
    const html = await page(s.url, '/p/shop/workflows/run/' + ID(n));
    const bar = barOf(html, step);
    assert.ok(bar, step);
    // DH-2897: a finished step's model stands in the list beside the graph, not in its box.
    const named = html.split('<strong>' + step + '</strong> · ')[1]?.split('</div>')[0];
    if (named) assert.doesNotMatch(bar, /class="model"/, 'no model in the box ' + n);
    assert.equal((named ?? bar).match(/<span class="model">([^<]+)</)?.[1] ?? null, expected, 'bar ' + n);
    const card = html.split('data-card="' + step + '"')[1]?.split('</aside>')[0];
    if (expected) assert.ok(card?.includes(expected), 'card ' + n);
    else assert.doesNotMatch(card, /opus|gpt-6/);
  }
});

test('live run bars and cards follow launch evidence and Archon without a console', async (t) => {
  const runs = [];
  const s = await start(t, { up: false, extra: {
    runList: async () => ({ runs }),
    runRead: async (dir, id) => runs.find((r) => r.id === id),
  } });
  const workflow = 'hornbook-task';
  const file = (release) => statePath(s.dir, 'releases', release, 'provider-profiles', 'codex-builds', workflow + '.yaml');
  const text = `name: hornbook-task
model: gpt-6.3-astra
effort: low
nodes:
  - id: implement
    loop:
      max_iterations: 15
  - id: review-r1
    depends_on: [implement]
    effort: high
    prompt: review
`;
  const standard = path.join(s.dir, '.archon', 'workflows', 'hornbook', workflow, workflow + '.yaml');
  for (const [target, model] of [[standard, 'opus'], [file('rel-1'), 'new-model'], [file('rel-0'), 'gpt-6.3-astra']]) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text.replace('gpt-6.3-astra', model));
  }
  const variant = hashFile(file('rel-0'));
  const source = sha256(rewriteEffort(text, { from: 'low', to: 'medium' }));
  // DH-2834: a card at low on a run at high. A run started before that change has its review lowered too.
  const planned = text.replace('effort: low', 'effort: high');
  fs.mkdirSync(path.dirname(file('rel-2')), { recursive: true });
  fs.writeFileSync(file('rel-2'), planned);
  const carded = { 213: planned.replaceAll('effort: high', 'effort: low'), 214: planned.replace('effort: high', 'effort: low') };
  const rows = [];
  const ws = path.join(process.env.ARCHON_HOME, 'workspaces', path.basename(s.b.root));
  fs.mkdirSync(ws, { recursive: true });
  fs.symlinkSync(s.checkout, path.join(ws, 'source'));
  const binding = { provider: 'codex', model: { requested: 'alias', resolved: { value: 'live-model' } }, effort: 'xhigh' };
  const cases = [
    [206, 'override', 'planned gpt-6.3-astra, assigned medium'],
    [207, 'provenance', 'planned gpt-6.3-astra, assigned medium'],
    [208, 'journal', 'planned gpt-6.3-astra, assigned medium'],
    [209, 'binding', 'live-model, requested alias, assigned xhigh'],
    [210, 'binding without file', 'live-model, requested alias, assigned xhigh'],
    [211, 'unknown effort', 'planned gpt-6.3-astra, effort unknown'],
    [212, 'effort alone without file', 'model unknown, assigned xhigh'],
    [213, 'review lowered with the build', 'planned gpt-6.3-astra, assigned low'],
    [214, 'review kept beside the build', 'planned gpt-6.3-astra, assigned low'],
  ];
  for (const [n, name] of cases) {
    const id = ID(n);
    const profile = { id: n === 210 || n === 212 ? 'missing' : 'codex-builds', variant, source: n === 211 ? undefined : source,
      ...(carded[n] && { variant: hashFile(file('rel-2')), source: sha256(carded[n]) }) };
    rows.push({ launch: 'l-' + n, workflow, run: id, profile: n === 207 ? { id: profile.id, source } : profile, release: n === 206 ? 'rel-0' : carded[n] && 'rel-2' });
    const run = runObject({ id, status: 'running', origin: s.checkout, codebase: s.cb });
    runs.push({ ...run, transcript_path: path.join(ws, 'logs', id + '.jsonl'),
      nodes: [{ nodeId: 'implement', state: 'running', execution: n === 212 ? { binding: { effort: 'xhigh' } } : name.startsWith('binding') ? { binding } : {} }] });
    if (n === 207) {
      const dir = path.join(ws, 'artifacts', 'runs', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ run: id, release: 'rel-0', profile: { id: profile.id, variant } }));
    }
  }
  journalOf(s.dir, rows);
  for (const [n, name, expected] of cases) await t.test(name, async () => {
    const html = await page(s.url, '/p/shop/workflows/run/' + ID(n));
    const bar = html.split('<strong>implement</strong> · ')[1]?.split('</div>')[0] ?? barOf(html, 'implement');
    const card = html.split('data-card="implement"')[1]?.split('</aside>')[0];
    assert.deepEqual([bar.match(/<span class="model">([^<]+)</)?.[1], card?.match(/Runner<\/dt><dd>([^<]+)/)?.[1]], [expected, expected]);
    const review = { 206: 'high', 213: 'low', 214: 'high' }[n];
    if (review) assert.ok(barOf(html, 'review-r1').includes(`planned gpt-6.3-astra, assigned ${review}`));
  });
});

test('recorded build, no console', async (t) => {
  for (const consoleUp of [false, true]) {
    // With a console up, the stub lists no run of this checkout, so it says nothing about this one.
    const s = await start(t, { up: consoleUp });
    installDefinition(s.dir, 'hornbook-task', BUILD_ROWS);
    journalOf(s.dir, recordedRun(s, ID(90), { steps: BUILD_STEPS, gates: BUILD_GATES }));
    const body = await page(s.url, `/p/shop/workflows/run/${ID(90)}`);
    // DH-1457: round 3 (review-r3, fix-r3) was not needed, so its steps are folded into one line; DH-1793: the bookkeeping
    // step provenance is a mark in the chart.
    const shown = NODE_IDS.filter((n) => !n.endsWith('-r3'));
    assert.deepEqual(drawnIds(body).sort(), shown.slice().sort(), `every defined step of a round that ran is drawn (console ${consoleUp ? 'up' : 'down'})`);
    assert.deepEqual(markIds(body), [['provenance', 'completed'], ['fix-r2', 'skipped']], 'the bookkeeping and the skipped step are marks in the chart');
    for (const n of shown) {
      const x = BUILD_STEPS[n];
      const bar = barOf(body, n);
      assert.match(bar, new RegExp(`data-state="${x.state}"`), `${n} has its recorded status`);
      if (x.ms) assert.equal(fact(bar, 'duration'), duration(x.ms), `${n} has its recorded duration`);
      if (!x.model) continue;
      assert.equal(fact(bar, 'cost'), `$${x.usd.toFixed(2)}`, `${n} has its cost`);
      if (n !== 'implement') assert.ok(hover(bar).includes(`AI step, claude-${x.model}-5-5`), `${n} names its model`);
    }
    assert.match(barOf(body, 'verify'), /class="shield"/, 'a recorded gate has its shield');
    assert.match(hover(barOf(body, 'fix-r2')), /AI step · skipped$/, 'a skipped recorded step says so on hover');
    assert.ok(!body.includes('no step graph is drawn') && !body.includes('No step timings'), 'no missing-graph line');
    assert.ok(!body.includes('step graph is unavailable'));
    // DH-1838: the run page has no run panel; its header card says where the time went, the bars each step's time.
    assert.ok(!body.includes('<section class="panel run-panel"'), 'no run panel on the run page');
    assert.ok(body.slice(body.indexOf('id="outcome"'), body.indexOf('<section class="panel graph-section">')).includes('Where the time went'), 'the header card has the time block');
    if (!consoleUp) assert.equal(s.stub.requests.length, 0, 'no console is read');
  }
});

test('recorded failure', async (t) => {
  const s = await start(t, { up: false });
  installDefinition(s.dir, 'hornbook-task', BUILD_ROWS);
  const steps = { ...BUILD_STEPS, 'fix-r1': { state: 'skipped' }, 'review-r2': { state: 'skipped' }, 'final-gate': { state: 'failed', ms: 3000 } };
  journalOf(s.dir, recordedRun(s, ID(91), {
    verdict: 'blocked', status: 'failed', steps, gates: { verify: 'completed', 'final-gate': 'failed' },
    nodeErrors: { 'final-gate': 'GATE FAILED: the branch holds a commit outside the task paths' },
    files: { 'reviews/01.json': { n: 1, verdict: 'changes', findings: [finding('blocker'), finding('nit')] } },
  }));
  const body = await page(s.url, `/p/shop/workflows/run/${ID(91)}`);
  const bar = barOf(body, 'final-gate');
  assert.match(bar, /data-state="failed"/);
  assert.match(hover(bar), /GATE FAILED: the branch holds a commit outside the task paths/, 'the failed step gives its reason from nodeErrors on hover');
  assert.equal(roundChip(body, 1), '1 blocker', 'the review round band shows its chip');
  assert.match(summaryLine(body).text, /failed at final-gate$/);
  assert.match(whyStopped(body), /^The step final-gate failed: the branch holds a commit outside the task paths\.$/, 'the outcome block gives the reason (DH-1739)');
});

test('console adds live state', async (t) => {
  const groomIds = groomDef.nodes.map((n) => n.id);
  const groomFile = groomRows.map(([id, deps = [], x = {}]) => [id, deps, { kind: x.kind ?? 'exec', when: x.when }]);
  const live = await start(t);
  installDefinition(live.dir, 'hornbook-groom', groomFile);
  const events = eventsFor({ provenance: { state: 'completed', ms: 500 }, load: { state: 'completed', ms: 900 }, 'draft-r1': { state: 'running', ...claude } });
  // A started step has no duration yet; the page counts its elapsed time from its start.
  for (const e of events.filter((x) => x.step_name === 'draft-r1')) delete e.data.timing.durationMs;
  live.add(runObject({ id: ID(92), workflow: 'hornbook-groom', status: 'running', origin: live.checkout, codebase: live.cb, nodeIds: groomIds }), events);
  writeJournal(live.dir, live.b, [{ run: ID(92), workflow: 'hornbook-groom', task: 'DH-1' }]);
  const body = await page(live.url, `/p/shop/workflows/run/${ID(92)}`);
  const running = barOf(body, 'draft-r1');
  assert.match(running, /data-state="running"/, 'the console marks the running step');
  assert.equal(fact(running, 'duration'), duration(12 * MIN - 1400), 'with its elapsed time');
  const down = await start(t, { up: false });
  installDefinition(down.dir, 'hornbook-groom', groomFile);
  writeJournal(down.dir, down.b, [{ run: ID(92), workflow: 'hornbook-groom', task: 'DH-1' }]);
  const idle = await page(down.url, `/p/shop/workflows/run/${ID(92)}`);
  assert.deepEqual(drawnIds(idle).sort(), groomIds.slice().sort(), 'every defined step is drawn');
  assert.deepEqual(markIds(idle), [['provenance', 'pending'], ['load', 'pending']], 'the bookkeeping ones as marks');
  for (const n of drawnIds(idle)) assert.match(barOf(idle, n), /data-state="pending"/, `${n} is pending`);
  assert.ok(!idle.includes('no step graph is drawn'));
});

test('missing parts', async (t) => {
  const s = await start(t, { up: false });
  installDefinition(s.dir, 'hornbook-task', BUILD_ROWS);
  const { 'final-gate': _, ...rest } = BUILD_STEPS;
  const odd = { alpha: { state: 'completed', ms: 1000, ...opus }, beta: { state: 'failed', ms: 2000, ...opus } };
  journalOf(s.dir, [
    ...recordedRun(s, ID(93), { steps: { ...rest, 'extra-step': { state: 'completed', ms: 5000, ...opus } }, gates: { verify: 'completed', 'final-gate': 'absent' } }),
    ...recordedRun(s, ID(94), { workflow: 'fixture-flow', verdict: 'failed', status: 'failed', steps: odd, nodeErrors: { beta: 'beta broke' } }),
  ]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(93)}`);
  assert.match(barOf(body, 'final-gate'), /data-state="pending"/, 'a defined step the record lacks is pending');
  const extra = barOf(body, 'extra-step');
  assert.match(extra, /data-state="completed"/, 'a recorded step the definition lacks is drawn by its id');
  assert.equal(fact(extra, 'duration'), '5 s');
  assert.match(extra, /<span class="dur">5 s<\/span>/, 'and shows its duration');
  const none = await page(s.url, `/p/shop/workflows/run/${ID(94)}`);
  assert.deepEqual(drawnIds(none).sort(), ['alpha', 'beta'], 'with no definition file the recorded steps are drawn by their ids');
  assert.match(hover(barOf(none, 'beta')), /beta broke/, 'the failed step gives its reason on hover');
  assert.match(none, /Workflow definition is unavailable: \.archon\/workflows\/hornbook\/fixture-flow\/fixture-flow\.yaml is missing\./, 'the page names the missing source');
});

// DH-1322: the list and run pages read at a glance. `visible` is the text a person reads (tags, with their attributes,
// styles and scripts removed); `outsideDetails` drops every details element, innermost first.
const visible = (html) => html.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, ' ');
const outsideDetails = (html) => {
  let prev;
  do { prev = html; html = html.replace(/<details\b[^>]*>(?:(?!<details\b)[\s\S])*?<\/details>/g, ''); } while (html !== prev);
  return html;
};
const ISO_TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d/;

// DH-1766: one relative-time helper (src/ui-components.mjs); the run pages give the exact UTC time on hover.
test('glance: ago gives minutes, hours and days with the full time on hover', async () => {
  const { ago } = await import('../src/ui-components.mjs');
  assert.equal((await import('../src/ui-run-detail.mjs')).ago, undefined, 'the run page keeps no copy of its own');
  for (const [ms, text] of [[5 * MIN, '5 min ago'], [3 * 60 * MIN, '3 h ago'], [2 * 24 * 60 * MIN, '2 d ago'], [10_000, 'just now'], [-MIN, 'just now']]) {
    assert.equal(ago(iso(0), T0 + ms, 'Started'), `<time datetime="${iso(0)}" title="Started 1 Dec 2026, 10:00 UTC">${text}</time>`, text);
  }
  assert.match(ago('not a time', T0), /^<span class="dash" title="[^"]+">—<\/span>$/, 'an unreadable time is a dash with its reason');
});

test('glance: the run list shows started and settled times as "5 min ago", and no ISO time outside a title', async (t) => {
  const s = await start(t);
  s.add(runObject({ id: ID(1), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 7 * MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1' }, { run: ID(2), task: 'DH-1', verdict: 'passed', at: iso(9 * MIN), startedAt: iso(0), completedAt: iso(8 * MIN), cost: 1, usd: 1 }]);
  const body = await page(s.url, '/p/shop/workflows');
  const row = (id) => body.slice(body.indexOf(`data-run="${id}"`)).split('</tr>')[0];
  assert.ok(row(ID(1)).includes(`<td class="when"><time datetime="${iso(7 * MIN)}" title="Started 1 Dec 2026, 10:07 UTC">5\u00a0min ago</time></td>`), 'started 5 min ago, the full time on hover');
  assert.ok(row(ID(2)).includes(`<td class="when"><time datetime="${iso(9 * MIN)}" title="Ended 1 Dec 2026, 10:09 UTC">3\u00a0min ago</time></td>`), 'ended 3 min ago');
  assert.ok(!ISO_TIME.test(visible(body)), 'no ISO time is shown outside a title attribute');
});

test('glance: plain status words, empty token, duration and cost cells as dashes with a reason, and the run id in the workflow link\'s tooltip', async (t) => {
  const s = await start(t);
  s.add(runObject({ id: ID(1), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 2 * MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  s.add(runObject({ id: ID(2), status: 'completed', origin: s.checkout, codebase: s.cb }));
  writeJournal(s.dir, s.b, [
    { run: ID(1), task: 'DH-1' },
    { run: ID(2), task: 'DH-1', verdict: 'passed', at: iso(5 * MIN), startedAt: iso(0), completedAt: iso(4 * MIN), cost: 0, usd: 0 },
    { run: ID(3), task: 'DH-1', verdict: 'blocked', at: iso(6 * MIN), record: false, usd: 0 },
  ]);
  const dash = /^<span class="dash" title="[^"]+">—<\/span>$/;
  for (const [where, body] of [['list', await page(s.url, '/p/shop/workflows')], ['run page', await page(s.url, `/p/shop/workflows/run/${ID(2)}`)]]) {
    const text = visible(body);
    assert.ok(!text.includes('not recorded'), `${where}: no "not recorded" is shown`);
    assert.ok(!/Archon: (running|completed|not listed)/.test(text), `${where}: no "Archon: <status>" line is shown`);
    const shown = visible(outsideDetails(body));
    for (const id of [ID(1), ID(2), ID(3)]) assert.ok(!shown.includes(id.slice(0, 8)), `${where}: run ${id.slice(0, 8)} shows no run id outside a details element`);
    // DH-1473: the run page holds no runs table; its own verdict is a plain word in its heading.
    if (where === 'run page') {
      assert.ok(!body.includes('<tr data-run='), 'run page: no runs table');
      assert.ok(body.includes(`<h1>hornbook-task ${SIGN('done', 'Passed')}</h1>`), 'run page: the status is the shared sign');
      continue;
    }
    const row = (id) => body.slice(body.indexOf(`data-run="${id}"`)).split('</tr>')[0];
    const cells = (id) => [...row(id).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    assert.ok(row(ID(1)).includes(RUNNING), `${where}: the status is a plain word`);
    assert.ok(row(ID(2)).includes(SIGN('done', 'Passed')));
    assert.match(cells(ID(2))[6], dash, `${where}: an empty token cell is a dash with its reason`);
    assert.match(cells(ID(2))[7], dash, `${where}: an empty cost cell is a dash with its reason`);
    assert.match(cells(ID(3))[5], dash, `${where}: an empty duration cell is a dash with its reason`);
    for (const id of [ID(1), ID(2), ID(3)]) assert.ok(row(id).includes(`title="hornbook-task · Run ${id}`), `${where}: the full run id is in its workflow link's tooltip`);
  }
});

test('glance: a list of 30 runs shows 8 rows and folds the rest under "Show N more"', async (t) => {
  const s = await start(t);
  const rows = Array.from({ length: 30 }, (_, i) => ({ run: ID(100 + i), task: 'DH-1', verdict: 'passed', at: iso((40 - i) * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }));
  writeJournal(s.dir, s.b, rows);
  const body = await page(s.url, '/p/shop/workflows');
  assert.equal((body.match(/<tr data-run=/g) ?? []).length, 25, 'the newest 25 recorded runs are listed');
  // DH-1837: the rest sit hidden in the same table, behind one toggle after it.
  assert.equal((body.split('<tbody class="run-rest">')[0].match(/<tr data-run=/g) ?? []).length, 8, 'at most 8 rows show');
  assert.equal((body.split('<tbody class="run-rest">')[1].split('</tbody>')[0].match(/<tr data-run=/g) ?? []).length, 17, 'the other 17 are hidden in the same table');
  assert.match(body, /<details class="fold run-more" data-key="fold:runs"><summary>Show 17 more<\/summary><\/details>/, 'the rest fold under one toggle');
  const late = await page(s.url, `/p/shop/workflows/run/${ID(120)}`);
  assert.ok(!late.includes('<tr data-run=') && !late.includes('Show 17 more'), 'the run page lists no runs (DH-1473)');
});

// DH-1372: on a narrow screen the wide runs table scrolls sideways in its own box, so the page itself never does. DH-1837:
// the fold is in the same table, and on a phone the rows are two lines (test/ui-run-lists.test.mjs).
test('narrow screens: the runs table, the fold included, sits directly in a sideways-scrolling box', async (t) => {
  const s = await start(t);
  writeJournal(s.dir, s.b, Array.from({ length: 10 }, (_, i) => ({ run: ID(200 + i), task: 'DH-1', verdict: 'passed', at: iso((20 - i) * MIN), cost: 1, usd: 1 })));
  const body = await page(s.url, '/p/shop/workflows');
  assert.match(body, /<details class="fold run-more"/, 'nine or more rows show the fold');
  const tables = body.split('<table class="runs run-list">').length - 1;
  assert.equal(tables, 1, 'the first rows and the fold share one runs table');
  assert.equal(body.split('<div class="runs-scroll"><table class="runs run-list">').length - 1, tables, 'the runs table is the direct child of the scroll box');
  const style = [...body.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('');
  assert.match(style, /\.runs-scroll\{[^}]*overflow-x:auto/, 'the scroll box scrolls sideways');
});

// DH-1400: the list pages through every recorded run and filters by the journal's task, workflow and verdict.
const runIds = (body) => [...body.matchAll(/<tr data-run="([^"]+)"/g)].map((m) => m[1]);

test('pages: 60 recorded runs page by 25 newest first, with Previous and Next, and a page past the end links page 1', async (t) => {
  const s = await start(t);
  writeJournal(s.dir, s.b, Array.from({ length: 60 }, (_, i) => ({ run: ID(300 + i), task: 'DH-1', verdict: 'passed', at: iso((100 - i) * MIN), cost: 1, usd: 1 })));
  const one = await page(s.url, '/p/shop/workflows');
  assert.deepEqual(runIds(one), Array.from({ length: 25 }, (_, i) => ID(300 + i)), 'page 1 holds the newest 25');
  assert.match(one, /Runs 1–25 of 60\./);
  assert.match(one, /<a rel="next" href="\/p\/shop\/workflows\?page=2">Next<\/a>/);
  assert.ok(!one.includes('rel="prev"'), 'page 1 has no Previous link');
  const two = await page(s.url, '/p/shop/workflows?page=2');
  assert.deepEqual(runIds(two), Array.from({ length: 25 }, (_, i) => ID(325 + i)));
  assert.match(two, /Runs 26–50 of 60\./);
  const three = await page(s.url, '/p/shop/workflows?page=3');
  assert.deepEqual(runIds(three), Array.from({ length: 10 }, (_, i) => ID(350 + i)), 'the last page holds the oldest 10');
  assert.match(three, /Runs 51–60 of 60\./);
  assert.match(three, /<a rel="prev" href="\/p\/shop\/workflows\?page=2">Previous<\/a>/);
  assert.ok(!three.includes('rel="next"'), 'the last page has no Next link');
  const past = await page(s.url, '/p/shop/workflows?page=9');
  assert.deepEqual(runIds(past), []);
  assert.match(past, /<p class="empty">No runs on page 9: 60 recorded runs match\. <a href="\/p\/shop\/workflows\?page=1">Go to page 1<\/a><\/p>/);
});

test('filters: task, workflow and verdict each alone and together show only matching rows, active runs included on page 1, and the links keep them', async (t) => {
  const s = await start(t, { extra: { limits: { ...LIMITS, recent: 5 } } });
  const spec = Array.from({ length: 24 }, (_, i) => ({
    run: ID(400 + i), task: i % 2 ? 'DH-9' : 'DH-1', workflow: i % 4 < 2 ? 'hornbook-task' : 'hornbook-groom', verdict: i % 3 ? 'passed' : 'blocked', at: iso((100 - i) * MIN), cost: 1, usd: 1,
  }));
  s.add(runObject({ id: ID(51), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 2 * MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  writeJournal(s.dir, s.b, [{ run: ID(51), task: 'DH-1' }, ...spec]);
  for (const [q, keep, active] of [
    ['task=DH-9', (r) => r.task === 'DH-9', false],
    ['workflow=hornbook-groom', (r) => r.workflow === 'hornbook-groom', false],
    ['verdict=blocked', (r) => r.verdict === 'blocked', false],
    ['task=DH-1&verdict=blocked', (r) => r.task === 'DH-1' && r.verdict === 'blocked', false],
    ['task=DH-1&workflow=hornbook-task', (r) => r.task === 'DH-1' && r.workflow === 'hornbook-task', true],
  ]) {
    const all = spec.filter(keep).map((r) => r.run);
    const body = await page(s.url, `/p/shop/workflows?${q}`);
    assert.deepEqual(runIds(body), [...(active ? [ID(51)] : []), ...all.slice(0, 5)], `${q}: only matching rows, the active run when it matches`);
    // DH-1837: the range counts the shown run in progress, and the total counts runs in progress too.
    assert.match(body, new RegExp(`Runs 1–${Math.min(5, all.length) + (active ? 1 : 0)} of ${all.length + (active ? 1 : 0)}, filtered from 25\\.`), `${q}: the filtered total`);
    assert.equal(body.includes('<section class="panel run-panel"'), active, `${q}: the panel follows the shown active run`);
  }
  const running = await page(s.url, '/p/shop/workflows?verdict=running');
  assert.deepEqual(runIds(running), [ID(51)], 'an active run matches on its Archon status');
  assert.match(running, /Runs 1–1 of 1, filtered from 25\./, 'the range counts the run in progress it shows (DH-1837)');
  const first = await page(s.url, '/p/shop/workflows?task=DH-9&verdict=passed');
  assert.match(first, /Runs 1–5 of 8, filtered from 25\./);
  assert.match(first, /<a rel="next" href="\/p\/shop\/workflows\?task=DH-9&amp;verdict=passed&amp;page=2">Next<\/a>/, 'Next keeps both filters');
  const second = await page(s.url, '/p/shop/workflows?task=DH-9&verdict=passed&page=2');
  assert.deepEqual(runIds(second), spec.filter((r) => r.task === 'DH-9' && r.verdict === 'passed').slice(5).map((r) => r.run));
  assert.match(second, /Runs 6–8 of 8, filtered from 25\./);
  assert.match(second, /<a rel="prev" href="\/p\/shop\/workflows\?task=DH-9&amp;verdict=passed&amp;page=1">Previous<\/a>/, 'Previous keeps both filters');
  const later = await page(s.url, '/p/shop/workflows?page=2');
  assert.ok(!later.includes(`data-run="${ID(51)}"`) && !later.includes('<section class="panel run-panel"'), 'active runs and their panel are on page 1 only');
  const none = await page(s.url, '/p/shop/workflows?task=DH-77');
  assert.match(none, /<div data-live="runs"><p class="empty">No runs match these filters\. <a href="\/p\/shop\/workflows">Show all runs<\/a><\/p><\/div>/, 'the one line alone (DH-1837)');
});

test('filter form and bad input: a GET task box carrying the other filters; invalid values give page 1 unfiltered with nothing unescaped', async (t) => {
  const s = await start(t);
  const spec = Array.from({ length: 6 }, (_, i) => ({ run: ID(500 + i), task: i % 2 ? 'DH-9' : 'DH-1', workflow: i < 3 ? 'hornbook-task' : 'hornbook-groom', verdict: i % 3 ? 'passed' : 'blocked', at: iso((20 - i) * MIN), cost: 1, usd: 1 }));
  writeJournal(s.dir, s.b, spec);
  const body = await page(s.url, '/p/shop/workflows?task=DH-1&workflow=hornbook-groom&verdict=blocked');
  const form = body.slice(body.indexOf('<form class="run-filter"')).split('</form>')[0];
  assert.match(form, /^<form class="run-filter" method="get" action="\/p\/shop\/workflows">/);
  assert.match(form, /<input type="text" name="task" value="DH-1"/);
  const hidden = [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => `${m[1]}=${m[2]}`);
  assert.deepEqual(hidden, ['workflow=hornbook-groom', 'verdict=blocked'], 'the chosen workflow and verdict ride along as hidden inputs');
  assert.ok(!form.includes('<select'), 'no drop-down is left');
  assert.match(form, /<a href="\/p\/shop\/workflows">Clear filters<\/a>/);
  // DH-1472: the chips, each keeping the other two filters.
  const chips = (label) => [...body.split(`<div class="fchips" role="group" aria-label="${label}">`)[1].split('</div>')[0].matchAll(/<a class="fchip" href="([^"]*)"(?: title="[^"]*")?( aria-current="true")?>([^<]*)<\/a>/g)]
    .map((m) => ({ query: new URLSearchParams(m[1].replaceAll('&amp;', '&').split('?')[1] ?? ''), current: Boolean(m[2]), text: m[3] }));
  const workflows = chips('Workflow');
  assert.deepEqual(workflows.map((c) => c.text), ['All', 'groom', 'task'], 'All, then the journal\'s workflows without hornbook- (DH-1837)');
  const verdicts = chips('Status');
  assert.deepEqual(verdicts.map((c) => c.text), ['All', 'Passed', 'Blocked', 'Failed', 'Paused', 'Interrupted', 'Cancelled', 'Retired', 'Running', 'Queued', 'Pending']);
  for (const [key, group] of [['workflow', workflows], ['verdict', verdicts]]) {
    for (const c of group) {
      const other = key === 'workflow' ? 'verdict' : 'workflow';
      assert.equal(c.query.get('task'), 'DH-1', `${c.text}: keeps the task`);
      assert.equal(c.query.get(other), key === 'workflow' ? 'blocked' : 'hornbook-groom', `${c.text}: keeps the other group's value`);
      assert.equal(c.query.get(key), c.text === 'All' ? null : key === 'verdict' ? c.text.toLowerCase() : `hornbook-${c.text}`, `${c.text}: sets its own value, All drops it`);
      assert.equal(c.query.get('page'), null, `${c.text}: back to page 1`);
    }
    assert.deepEqual(group.filter((c) => c.current).map((c) => c.text), [key === 'workflow' ? 'groom' : 'Blocked'], `${key}: only the chosen chip is current`);
  }
  const unfiltered = await page(s.url, '/p/shop/workflows');
  assert.match(unfiltered, /<a class="fchip" href="\/p\/shop\/workflows" aria-current="true">All<\/a>/, 'with no filter the All chip is current');
  assert.ok(!unfiltered.includes('Clear filters') && !unfiltered.includes('type="hidden"'), 'nothing to clear and no hidden input with no filter');
  const plain = runIds(await page(s.url, '/p/shop/workflows'));
  assert.deepEqual(plain, spec.map((r) => r.run));
  for (const q of ['page=zqxjv7bad', 'page=0', 'page=-2', 'task=%3Cscript%3Ealert(1)%3C%2Fscript%3E', 'verdict=nonsense', 'workflow=%22%3E%3Cb%3Ex']) {
    const bad = await page(s.url, `/p/shop/workflows?${q}`);
    assert.deepEqual(runIds(bad), plain, `${q}: page 1 unfiltered`);
    assert.match(bad, /Runs 1–6 of 6\./, `${q}: no filter is on`);
    assert.ok(!/alert\(1\)|<b>x|nonsense|zqxjv7bad/.test(bad), `${q}: the invalid value is not echoed`);
    assert.match(bad, /<input type="text" name="task" value=""/);
  }
});

// DH-1733: runs recorded before the workflow rename carry the old name; the filter counts them under the current one.
test('renamed workflows: one chip per workflow under its current name, listing runs of both names, each row keeping its own name', async (t) => {
  const s = await start(t);
  writeJournal(s.dir, s.b, [
    { run: ID(560), task: 'DH-1', workflow: 'hornbook-groom', verdict: 'passed', at: iso(20 * MIN), cost: 1, usd: 1 },
    { run: ID(561), task: 'DH-1', workflow: 'harness-groom', verdict: 'passed', at: iso(10 * MIN), cost: 1, usd: 1 },
  ]);
  const chipTexts = (body) => [...body.split('<div class="fchips" role="group" aria-label="Workflow">')[1].split('</div>')[0].matchAll(/<a class="fchip"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);
  assert.deepEqual(chipTexts(await page(s.url, '/p/shop/workflows')), ['All', 'groom'], 'one chip under the current name, none for the old one');
  const chosen = await page(s.url, '/p/shop/workflows?workflow=hornbook-groom');
  assert.deepEqual(runIds(chosen), [ID(560), ID(561)], 'choosing the chip lists the runs of both names');
  const row = chosen.slice(chosen.indexOf(`<tr data-run="${ID(561)}"`)).split('</tr>')[0];
  assert.match(row, /<a class="run-link"[^>]*>harness-groom<\/a>/, 'the old run still names harness-groom on its row');
});

// ---- DH-1472: one line per run, the Round / step column only with a run in progress, and today's strip ----

const headers = (html) => [...html.matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1]);
const tables = (body) => body.split('<table class="runs run-list">').slice(1).map((t) => t.split('</thead>')[0]);

test('one line: 25 runs give 25 rows, none holding a Run id toggle or a details element, each id in its workflow link\'s title', async (t) => {
  const s = await start(t);
  writeJournal(s.dir, s.b, Array.from({ length: 25 }, (_, i) => ({ run: ID(700 + i), task: 'DH-1', verdict: 'passed', at: iso((30 - i) * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1, ...(i === 3 ? { attempt: 2 } : {}) })));
  const body = await page(s.url, '/p/shop/workflows');
  const rows = body.split('<tr data-run=').slice(1).map((r) => r.split('</tr>')[0]);
  assert.equal(rows.length, 25);
  for (const [i, row] of rows.entries()) {
    const id = ID(700 + i);
    assert.ok(!row.includes('Run id') && !row.includes('<details'), `row ${i}: no Run id toggle and no details element`);
    const title = /<a class="run-link" href="[^"]*" title="([^"]*)">/.exec(row)?.[1];
    assert.ok(title?.includes(id), `row ${i}: the workflow link's title holds the full run id`);
  }
  assert.match(rows[3], /title="hornbook-task · Run [^"]* attempt 2">/, 'the attempt shares the tooltip; a run Archon does not list adds no status');
});

// DH-1766: the shared run row always has its Step cell; a settled row's is a dash saying why.
test('step: both tables keep the six shared columns, with or without a run in progress', async (t) => {
  const s = await start(t);
  writeJournal(s.dir, s.b, [{ run: ID(51), task: 'DH-1' }, ...Array.from({ length: 10 }, (_, i) => ({ run: ID(800 + i), task: 'DH-1', verdict: 'passed', at: iso((10 - i) * MIN), cost: 1, usd: 1 }))]);
  const settled = tables(await page(s.url, '/p/shop/workflows'));
  assert.equal(settled.length, 1, 'one table holds the visible and the folded rows (DH-1837)');
  for (const head of settled) assert.deepEqual(headers(head), ['Task', 'Workflow', 'State', 'Step', 'When', 'Elapsed', 'Tokens', 'Cost', 'Action']);
  s.add(runObject({ id: ID(51), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 2 * MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  const active = tables(await page(s.url, '/p/shop/workflows'));
  assert.equal(active.length, 1);
  for (const head of active) assert.deepEqual(headers(head), ['Task', 'Workflow', 'State', 'Step', 'When', 'Elapsed', 'Tokens', 'Cost', 'Action'], 'the folded rows share its columns, so they line up');
});

test('today: runs settled today, pass rate and medians with their counts; earlier days change nothing; an empty day is one line', async (t) => {
  const s = await start(t);
  const day = -11 * 60 * MIN; // 2026-11-30T23:00Z, the day before the page clock's
  writeJournal(s.dir, s.b, [
    { run: ID(901), task: 'DH-1', verdict: 'passed', at: iso(-MIN), startedAt: iso(-11 * MIN), completedAt: iso(-MIN), cost: 1, usd: 1 },
    { run: ID(902), task: 'DH-1', verdict: 'passed', at: iso(-30 * MIN), startedAt: iso(-50 * MIN), completedAt: iso(-30 * MIN), cost: 2, usd: 2 },
    { run: ID(903), task: 'DH-1', verdict: 'blocked', at: iso(-60 * MIN), startedAt: iso(-100 * MIN), completedAt: iso(-60 * MIN), cost: 4, usd: 4 },
    { run: ID(904), task: 'DH-1', verdict: 'passed', at: iso(-90 * MIN), cost: 3, usd: 3 },
    { run: ID(905), task: 'DH-1', verdict: 'blocked', at: iso(day), startedAt: iso(day - 600 * MIN), completedAt: iso(day), cost: 90, usd: 90 },
    { run: ID(906), task: 'DH-1', verdict: 'blocked', at: iso(day - MIN), startedAt: iso(day - 900 * MIN), completedAt: iso(day - MIN), cost: 80, usd: 80 },
  ]);
  const strip = (body) => visible(body.split('<ul class="today" aria-label="Today">')[1]?.split('</ul>')[0] ?? '').replace(/\s+/g, ' ').trim();
  for (const q of ['', '?verdict=blocked&task=DH-9']) {
    const body = await page(s.url, `/p/shop/workflows${q}`);
    assert.equal(strip(body), `4 delivery runs today UTC 75% passed ${duration(20 * MIN)} median time · 3 runs $2.50 median cost · 4 runs`, `${q || 'no filter'}: the strip`);
    const figures = [...body.split('<ul class="today"')[1].split('</ul>')[0].matchAll(/<b>([^<]*)<\/b>/g)].map((m) => m[1]);
    assert.deepEqual(figures, ['4', '75%', '20\u00a0min 00\u00a0s', '$2.50'], 'a number and its unit share a line (DH-2897)');
  }
  writeJournal(s.dir, s.b, [{ run: ID(907), task: 'DH-1', verdict: 'passed', at: iso(-MIN), record: false, usd: 0 }]);
  const unmeasured = await page(s.url, '/p/shop/workflows');
  assert.match(unmeasured, /<li><b><span class="dash" title="no sampled delivery run recorded its start and end time">—<\/span><\/b> median time<\/li>/, 'a median no run recorded is a dash with its reason');
  assert.match(unmeasured, /<li><b><span class="dash" title="no sampled delivery run recorded a cost">—<\/span><\/b> median cost<\/li>/);
  writeJournal(s.dir, s.b, [{ run: ID(908), task: 'DH-1', verdict: 'passed', at: iso(day), startedAt: iso(day - MIN), completedAt: iso(day), cost: 1, usd: 1 }]);
  const none = await page(s.url, '/p/shop/workflows');
  assert.match(none, /<p class="today-none muted">No delivery runs today UTC\.<\/p>/);
  assert.ok(!none.includes('<ul class="today"'), 'no strip on a day with no run');
});

test('links: page 2 rows link their tasks, and a task\'s "All workflow runs" opens the list filtered to it', async (t) => {
  const s = await start(t);
  writeJournal(s.dir, s.b, Array.from({ length: 30 }, (_, i) => ({ run: ID(600 + i), task: i % 2 ? 'DH-9' : 'DH-1', verdict: 'passed', at: iso((40 - i) * MIN), cost: 1, usd: 1 })));
  await listsRead(s);
  const body = await page(s.url, '/p/shop/workflows?page=2');
  const ids = runIds(body);
  assert.deepEqual(ids, Array.from({ length: 5 }, (_, i) => ID(625 + i)));
  for (const [i, id] of ids.entries()) {
    const row = body.slice(body.indexOf(`data-run="${id}"`)).split('</tr>')[0];
    const task = (25 + i) % 2 ? 'DH-9' : 'DH-1';
    assert.match(row, new RegExp(`<td class="run-lead"><a class="task-link" href="/p/shop/task/${task}">${task}</a>${task === 'DH-1' ? ' <span class="run-title">Task 1</span>' : ''}</td>`), `row ${id.slice(0, 8)} links its task`);
  }
  const task = await page(s.url, '/p/shop/task/DH-1');
  assert.match(task, /<a href="\/p\/shop\/workflows\?task=DH-1">All workflow runs<\/a>/);
});

// ---- DH-1426: the available workflows, each definition's page, descriptions and measured time and cost ----

// A shipped workflow with a workflow default model, a loop, two parallel reviewers, a conditional fix and two rounds of
// a `refine` cycle, and a project's own workflow with no description, as installed files.
const GROOM_ABOUT = 'Turns a rough task into one ready to build.';
const GROOM_YAML = `name: hornbook-groom
# hb:about ${GROOM_ABOUT}
description: Draft and review in rounds.
provider: claude
model: sonnet
effort: high
nodes:
  - id: load
    # hb:about Reads the task.
    # hb:lane Prepare
    bash: |
      true
  - id: implement
    # hb:about Builds until the gate passes.
    depends_on: [load]
    model: opus
    effort: xhigh
    loop:
      max_iterations: 15
      prompt: |
        work
${[1, 2].map((r) => `  - id: review-a-r${r}
    depends_on: [${r === 1 ? 'implement' : 'refine-check-r1'}]
    prompt: |
      review
  - id: review-b-r${r}
    # hb:about The second reviewer.
    depends_on: [${r === 1 ? 'implement' : 'refine-check-r1'}]
    effort: medium
    prompt: |
      review
  - id: fix-r${r}
    # hb:about Repairs what the reviewers found.
    depends_on: [review-a-r${r}, review-b-r${r}]
    when: "$review-a-r${r}.output == 'fix'"
    prompt: |
      fix
  - id: refine-check-r${r}
    # hb:about Decides whether another round is needed.
    depends_on: [fix-r${r}]
    trigger_rule: all_done
    bash: |
      true`).join('\n')}
`;
const TIDY_YAML = 'name: tidy\nnodes:\n  - id: sweep\n    bash: |\n      true\n';
const GROOM_IDS = ['load', 'implement', ...[1, 2].flatMap((r) => [`review-a-r${r}`, `review-b-r${r}`, `fix-r${r}`, `refine-check-r${r}`])];
function catalogueProject(dir) {
  for (const [rel, text] of [['hornbook/hornbook-groom/hornbook-groom.yaml', GROOM_YAML], ['mine/tidy/tidy.yaml', TIDY_YAML]]) {
    const file = path.join(dir, '.archon', 'workflows', rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}
const catalogueRow = (body, name) => {
  const at = body.indexOf(`<tr data-workflow="${name}">`);
  assert.ok(at >= 0, `the catalogue lists ${name}`);
  return [...body.slice(at).split('</tr>')[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
};
const aboutLine = (body) => /<p class="wf-about">([\s\S]*?)<\/p>/.exec(body)?.[1] ?? null;

test('available workflows', async (t) => {
  const s = await start(t, { up: false });
  catalogueProject(s.dir);
  const body = await page(s.url, '/p/shop/workflows');
  const section = /<section class="catalogue">([\s\S]*?)<\/section>/.exec(body)?.[1] ?? '';
  assert.match(section, /<h2>Available workflows<\/h2>/);
  const head = section.slice(section.indexOf('<thead>')).split('</thead>')[0];
  // DH-1847: no Source column; a project's own workflow says so beside its name, a Hornbook one names no source.
  assert.deepEqual([...head.matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1]), ['Workflow', 'Description', 'Steps', 'Usual time and cost']);
  assert.deepEqual(catalogueRow(section, 'hornbook-groom'), ['<a class="wf-link" href="/p/shop/workflows/def/hornbook-groom">hornbook-groom</a>', GROOM_ABOUT, String(GROOM_IDS.length), 'not measured yet']);
  assert.ok(!catalogueRow(section, 'hornbook-groom').join('').includes('Hornbook'), 'a Hornbook workflow names no source');
  assert.deepEqual(catalogueRow(section, 'tidy'), ['<a class="wf-link" href="/p/shop/workflows/def/tidy">tidy</a> <span class="chip">This project</span>', '<span class="muted">no description</span>', '1', 'not measured yet']);
  assert.ok(body.indexOf('<table class="runs run-list"') < 0 || body.indexOf('<table class="runs run-list"') < body.indexOf('<section class="catalogue">'), 'the runs come first');
  assert.equal(s.stub.requests.length, 0, 'no console is read');
});

// DH-1669: a release built before DH-1421 has no # hb:about line, only the workflow's top-level description: key.
test('available workflows: a workflow with no # hb:about line shows its description: value; a marker still wins', async (t) => {
  const s = await start(t, { up: false });
  catalogueProject(s.dir);
  const file = path.join(s.dir, '.archon', 'workflows', 'hornbook', 'hornbook-old', 'hornbook-old.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'name: hornbook-old\ndescription: Builds the task. # a comment\nnodes:\n  - id: sweep\n    description: not the workflow\'s\n    bash: |\n      true\n');
  const body = await page(s.url, '/p/shop/workflows');
  assert.equal(catalogueRow(body, 'hornbook-old')[1], 'Builds the task.', 'the description: value, not no description');
  assert.equal(catalogueRow(body, 'hornbook-groom')[1], GROOM_ABOUT, 'the marker\'s text, not the description: value');
});

// DH-1847: the list shows a description up to the end of its first sentence; the workflow's own page keeps it whole.
test('available workflows: one sentence on the list, the whole text on its own page', async (t) => {
  const s = await start(t, { up: false });
  catalogueProject(s.dir);
  const about = 'Reads v1.2 notes and builds the task. Then it lands the branch.';
  const file = path.join(s.dir, '.archon', 'workflows', 'mine', 'brief', 'brief.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `name: brief\n# hb:about ${about}\nnodes:\n  - id: sweep\n    bash: |\n      true\n`);
  const list = await page(s.url, '/p/shop/workflows');
  assert.equal(catalogueRow(list, 'brief')[1], 'Reads v1.2 notes and builds the task.', 'the first sentence; a dot inside a word ends none');
  assert.equal(catalogueRow(list, 'hornbook-groom')[1], GROOM_ABOUT, 'a one-sentence description stays whole');
  const def = await page(s.url, '/p/shop/workflows/def/brief');
  assert.match(aboutLine(def) ?? '', new RegExp(`^${about.replaceAll('.', '\\.')} · `), 'both sentences on its own page');
});

test('definition page', async (t) => {
  const s = await start(t, { up: false });
  catalogueProject(s.dir);
  const body = await page(s.url, '/p/shop/workflows/def/hornbook-groom');
  assert.match(body, /<h1>hornbook-groom<\/h1><p class="wf-source">Source: Hornbook<\/p>/);
  // DH-1688: one column of step cards, a round step once, the round steps framed under their cycle.
  assert.deepEqual(planIds(body), ['load', 'implement', 'review-a', 'review-b', 'fix', 'refine-check'], 'one card per step, in the order they run');
  assert.ok(!body.includes('class="flow-chart"') && !body.includes('class="flow-mode'), 'no lane chart and no Time view');
  const who = (id) => cardOf(body, id).match(/<span class="pf-who">([^<]*)<\/span>/)?.[1] ?? null;
  assert.equal(who('implement'), 'AI step: opus, effort xhigh · repeats, up to 15 passes', 'a step\'s own model and effort');
  assert.equal(who('review-a'), 'AI step: sonnet, effort high', 'a step with none takes the workflow\'s');
  assert.equal(who('review-b'), 'AI step: sonnet, effort medium');
  assert.equal(who('load'), 'automatic check', 'a script step is an automatic check');
  assert.match(cardOf(body, 'fix'), /<span class="pf-if" title="runs only if: \$review-a-r1\.output == &#39;fix&#39;">only in some cases<\/span>/, 'a conditional step says so, its condition on hover');
  assert.ok(!cardOf(body, 'review-a').includes('pf-if'), 'an unconditional step does not');
  assert.match(body, /<li class="pf-row pf-beside">(?:(?!<\/li>)[\s\S])*data-node="review-a"(?:(?!<\/li>)[\s\S])*data-node="review-b"/, 'the two reviewers sit side by side');
  assert.match(body, /<li class="pf-frame" data-cycle="refine"><span class="label">refine · repeats up to 2 times<\/span>/, 'one frame names the cycle and its round limit');
  for (const name of ['nope', 'bad..name']) {
    const r = await get(new URL(`/p/shop/workflows/def/${name}`, s.url));
    assert.equal(r.status, 404, `${name} is not found`);
    assert.ok(r.body.includes(`hb ui cannot find workflow ${name}.`));
  }
});

test('descriptions on three pages', async (t) => {
  const s = await start(t, { up: false });
  catalogueProject(s.dir);
  journalOf(s.dir, recordedRun(s, ID(700), { workflow: 'hornbook-groom', steps: { 'review-a': { state: 'completed', ms: MIN } } }));
  const list = await page(s.url, '/p/shop/workflows');
  assert.equal(catalogueRow(list, 'hornbook-groom')[1], GROOM_ABOUT, 'on the list');
  const run = await page(s.url, `/p/shop/workflows/run/${ID(700)}`);
  assert.match(aboutLine(run) ?? '', new RegExp(`^${GROOM_ABOUT.replaceAll('.', '\\.')}`), 'at the top of a run page');
  assert.ok(run.indexOf('<p class="wf-about">') < run.indexOf('<section class="panel graph-section">'), 'above the step graph');
  const def = await page(s.url, '/p/shop/workflows/def/hornbook-groom');
  assert.match(aboutLine(def) ?? '', new RegExp(`^${GROOM_ABOUT.replaceAll('.', '\\.')}`), 'on the definition page');
  const stepAbout = (body, id) => cardOf(body, id).match(/<p class="pf-about">([\s\S]*?)<\/p>/)?.[1] ?? '';
  assert.match(stepAbout(def, 'review-b'), /The second reviewer\./, 'a step with a description gives it');
  assert.match(stepAbout(def, 'review-a'), /<span class="muted">no description<\/span>/, 'a step with none says so');
  const tidy = await page(s.url, '/p/shop/workflows/def/tidy');
  assert.match(aboutLine(tidy) ?? '', /^<span class="muted">no description<\/span>/, 'a workflow with none says so');
  assert.match(stepAbout(tidy, 'sweep'), /<span class="muted">no description<\/span>/);
});

// DH-1692: a project's own workflows in every layout Archon runs: in its own folder (here diary-acceptance, described by
// its `description:` key), at the root, in a pack, and from the project's own workflows component inside Hornbook's pack.
const DIARY_YAML = `name: diary-acceptance
description: Independent assessment of one integrated Diary task.
nodes:
  - id: input
    bash: |
      true
  - id: verifier
    depends_on: [input]
    prompt: |
      verify
`;
function ownWorkflowsProject(dir) {
  catalogueProject(dir);
  const root = path.join(dir, '.archon', 'workflows');
  for (const [rel, text] of [['diary-acceptance/diary-acceptance.yaml', DIARY_YAML], ['nightly.yaml', TIDY_YAML.replace('tidy', 'nightly')], ['hornbook/diary-review/diary-review.yaml', TIDY_YAML.replace('tidy', 'diary-review')]]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  // The active release's lock names the project's own workflows component beside the shipped one.
  fs.writeFileSync(statePath(dir, 'releases', 'rel-1', 'harness.lock.json'), JSON.stringify({ components: {
    workflows: { kind: 'workflows', source: { type: 'local', path: 'components/workflows' } },
    'diary-workflows': { kind: 'workflows', source: { type: 'local', path: 'harness/workflows' } },
  } }));
}

test('project workflows', async (t) => {
  const s = await start(t, { up: false });
  ownWorkflowsProject(s.dir);
  const list = await page(s.url, '/p/shop/workflows');
  const row = (name) => catalogueRow(list, name);
  const own = (name) => `<a class="wf-link" href="/p/shop/workflows/def/${name}">${name}</a> <span class="chip">This project</span>`;
  assert.deepEqual(row('diary-acceptance'), [own('diary-acceptance'), 'Independent assessment of one integrated Diary task.', '2', 'not measured yet'], 'a workflow in its own folder, with its description');
  assert.equal(row('nightly')[0], own('nightly'), 'a workflow at the root');
  assert.equal(row('tidy')[0], own('tidy'), 'a workflow in a pack of its own');
  assert.equal(row('diary-review')[0], own('diary-review'), 'a workflow from the project\'s own workflows component');
  assert.ok(!row('hornbook-groom').join('').includes('Hornbook') && !row('hornbook-groom').join('').includes('This project'), 'a workflow Hornbook ships names no source');
  const def = await page(s.url, '/p/shop/workflows/def/diary-acceptance');
  assert.match(def, /<h1>diary-acceptance<\/h1><p class="wf-source">Source: This project<\/p>/);
  assert.match(def, /Read from <code>\.archon\/workflows\/diary-acceptance\/diary-acceptance\.yaml<\/code>/);
  assert.deepEqual(planIds(def), ['input', 'verifier'], 'every step has its card, in the order they run');
});

test('measured', async (t) => {
  const s = await start(t, { up: false });
  catalogueProject(s.dir);
  const run = (n, workflow, minutes, usd, verdict = 'passed') => ({ run: ID(n), workflow, task: 'DH-1', verdict, at: iso(n * MIN), startedAt: iso(0), completedAt: iso(minutes * MIN), cost: usd, usd });
  writeJournal(s.dir, s.b, [
    run(1, 'hornbook-groom', 2, 1), run(2, 'hornbook-groom', 9, 3), run(3, 'hornbook-groom', 4, 2),
    // A blocked run stops early or late, so it is no usual time: it is left out.
    run(4, 'hornbook-groom', 60, 50, 'blocked'),
    run(5, 'tidy', 1, 1), run(6, 'tidy', 3, 1),
  ]);
  const list = await page(s.url, '/p/shop/workflows');
  assert.equal(catalogueRow(list, 'hornbook-groom')[3], 'usual time 4 min 00 s, cost $2.00', 'the medians of the three passed runs');
  assert.equal(catalogueRow(list, 'tidy')[3], 'not measured yet', 'two runs are not enough');
  const def = await page(s.url, '/p/shop/workflows/def/hornbook-groom');
  assert.match(aboutLine(def), /<span class="wf-usual">usual time 4 min 00 s, cost \$2\.00<\/span>/);
  const tidy = await page(s.url, '/p/shop/workflows/def/tidy');
  assert.match(aboutLine(tidy), /<span class="wf-usual">not measured yet<\/span>/);
});

// DH-2873: a project that uses hb has no docs/guide/run-records.md to link, so the note names the command.
test('a damaged journal line names the guide section to read, without a link', async (t) => {
  const s = await start(t);
  journalOf(s.dir, [{ launch: 'l-1', run: ID(1), workflow: 'hornbook-task', host: 'h' }]);
  fs.appendFileSync(statePath(s.dir, 'runs.jsonl'), Buffer.concat([Buffer.alloc(64), Buffer.from('\n')]));
  const note = /<p class="unavailable">Journal line 2 [\s\S]*?<\/p>/.exec(await page(s.url, '/p/shop/workflows'))?.[0];
  assert.ok(note?.endsWith('How to review a gap: hb guide run-records#review-a-gap-without-changing-history</p>'), note);
  assert.ok(!note.includes('<a'), note);
});

// DH-1487: the shell's `.main{overflow-wrap:anywhere}` broke `Shipped` in a squeezed Source cell; the page resets it.
test('source word', () => {
  const rules = [...WORKFLOWS_VIEW.style.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2] }));
  const cells = rules.filter((r) => r.selectors.includes('table.workflows td'));
  assert.ok(cells.some((r) => /(^|;)overflow-wrap:normal(;|$)/.test(r.body)), 'the Available workflows cells break no word');
});

// DH-1506: on a phone each filter chip group keeps one row that scrolls sideways in its own box, so the runs start in the first screen.
test('narrow chips', () => {
  const narrow = [...WORKFLOWS_VIEW.style.matchAll(/@media \(max-width:760px\)\{((?:[^{}]*\{[^}]*\})*)\}/g)].map((m) => m[1]).join('');
  const chips = [...narrow.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').map((s) => s.trim()).includes('.fchips')).map((m) => m[2]).join(';');
  const label = /\.fchips>\.label\{([^}]*)\}/.exec(narrow)[1];
  assert.match(label, /position:sticky/);
  assert.ok(label.includes('background:linear-gradient(var(--glass),var(--glass)),var(--bg)'), 'sticky labels have an opaque glass tint');
  assert.match(label, /box-shadow:[^;]*var\(--glass\)/);
  assert.doesNotMatch(label, /var\(--panel\)/);
  assert.match(chips, /(^|;)flex-wrap:nowrap(;|$)/, 'a chip group stays on one row');
  assert.match(chips, /(^|;)overflow-x:auto(;|$)/, 'the row scrolls sideways in its own box');
  // DH-2897: the chosen filter stands first after its label.
  const order = (css) => Number(/(?:^|;)order:(-?\d+)/.exec(css ?? '')?.[1] ?? 0);
  const chosen = order(/\.fchip\[aria-current\]\{([^}]*)\}/.exec(narrow)?.[1]);
  assert.ok(order(label) < chosen && chosen < 0, `label ${order(label)}, chosen ${chosen}, the other chips 0`);
});

test('DH-2959: what failed or was cancelled in the last 24 hours stands in one list with its reason, its whole message and what became of it, and the number of Live opens exactly the open one', async (t) => {
  const time = clock(), p = folder('shop', time, { tasks: [taskRow('DH-1', 'Shorter checkout', 'READY'), taskRow('DH-2', 'Clear prices', 'VERIFY'), taskRow('DH-3', 'Old labels', 'CLOSED'), taskRow('DH-4', 'Night colours', 'READY')], needsYou: [{ id: 'DH-1', outcome: 'Decision', waitsOn: 'human:po' }] });
  p.ran(1, 'DH-1', { verdict: 'failed', why: 'The price check broke. It compared the wrong list of prices.', from: 90, ago: 70 });
  p.ran(2, 'DH-2', { verdict: 'failed', why: 'The disk was full.', from: 200, ago: 190 });
  p.ran(3, 'DH-2', { from: 180, ago: 150 });
  p.ran(4, 'DH-3', { verdict: 'failed', why: 'The labels are gone.', from: 60, ago: 50 });
  p.ran(5, 'DH-4', { verdict: 'cancelled', by: 'human:robert', from: 40, ago: 30 });
  const { get } = await serve(t, time, [p]);
  const listed = (body) => Object.fromEntries([...body.matchAll(/<tr [^>]*data-key="failed:shop:([^"]+)"[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [m[1], m[2]]));
  const { body } = await get('/p/shop/workflows?ended=failed'), rows = listed(body);
  assert.deepEqual(Object.keys(rows), [5, 4, 1, 2].map(ID), 'the newest first, and no run that passed');
  const outcome = { 1: /DH-1 Shorter checkout .*Failed · Open · human:po checks/, 2: /DH-2 Clear prices .*Failed · Passed later checks/, 4: /DH-3 Old labels .*Failed · Task closed checks/, 5: /DH-4 Night colours .*Cancelled · human:robert/ };
  for (const [n, says] of Object.entries(outcome)) assert.match(said(rows[ID(n)]), says);
  assert.match(rows[ID(2)], new RegExp(`<a href="/p/shop/workflows/run/${ID(3)}">Passed later</a>`), 'it leads to the run that passed');
  const [, sentence, whole] = /<details><summary>([^<]*)<\/summary><div[^>]*>([\s\S]*?)<\/div><\/details>/.exec(rows[ID(1)]);
  assert.deepEqual([sentence, whole], ['The step checks failed: The price check broke.', 'The price check broke. It compared the wrong list of prices.'], 'the reason in one sentence, the whole message on a press');
  assert.match(said(rows[ID(4)]), /The step checks failed: The labels are gone\./);
  assert.match(said(rows[ID(5)]), /Cancelled by human:robert\./);
  assert.match(said(body), /1 open · 3 failed/);
  const { href, says } = thingIn((await get('/p/shop/live')).body, 'open:shop');
  assert.equal(says, '1 open failed attempt in the last 24 hours');
  assert.deepEqual(Object.keys(listed((await get(href)).body)), [ID(1)]);
  assert.match((await get('/p/shop/workflows')).body, /<a [^>]*href="\/p\/shop\/workflows\?ended=failed"/, 'the list has the choice');
});

test('DH-3077: the Workflows page of a project worked on from another computer starts with that line, and one link opens the runs of this computer', async (t) => {
  const time = clock(), shop = folder('shop', time, { tasks: [taskRow('DH-90', 'Old work', 'CLOSED')] }), bare = folder('bare', time);
  shop.elsewhere();
  bare.elsewhere();
  fs.rmSync(statePath(bare.dir, 'runs.jsonl'));
  const { get } = await serve(t, time, [shop, bare], { fetchNewest: async () => { throw new Error('offline'); } });
  const OFF = /^Workflows \? The backlog was read 1 d 0 h ago\. Landings and the steps of a run are switched off in remote mode/, content = (body) => said(/<main[\s\S]*<\/main>/.exec(body)[0]);
  const links = (body) => [...body.matchAll(/<a href="([^"]*)">(\d+ runs? of this computer[^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
  const { body } = await get('/p/shop/workflows');
  assert.match(content(body), OFF);
  assert.match(body, /<a [^>]*href="\/p\/shop\/workflows"[^>]*>(?:(?!<\/a>)[\s\S])*class="nav-cue off"/, 'the menu marks the entry');
  assert.ok(!body.includes(ID(90)), 'no run of this computer by itself');
  assert.equal(links(body).length, 1);
  const [[href, words]] = links(body);
  assert.match(words, /^1 run of this computer, the last on .*7 Dec/);
  const { body: list } = await get(href);
  assert.ok(list.includes(`/p/shop/workflows/run/${ID(90)}`), 'the link opens the list as it was');
  assert.match(said(list), /The list below holds the runs of this computer\./);
  const board = said((await get('/p/shop/tasks?layout=board')).body);
  assert.match(board, /Landings and the steps of a run are switched off in remote mode/, 'the board names no run as if it were the state of the project');
  const card = (ctx) => runsCard({ key: 'shop', dir: shop.dir }, 'DH-90', [], ctx);
  assert.ok(card({}).includes(ID(90)), 'a task page here lists its run');
  assert.match(said(card({ remote: 'Runs are off.' })), /^Workflow runs Runs are off\.$/, 'and in remote mode the reason in its place');
  const without = (await get('/p/bare/workflows')).body;
  assert.match(content(without), OFF);
  assert.deepEqual(links(without), [], 'without a run here there is no link');
});
