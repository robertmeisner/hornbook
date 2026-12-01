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
import { openUi } from '../src/ui.mjs';
import {
  EventEmitter, MIN, T0, box, definition, eventsFor, get, install, iso, optionsFor, output, page, pageUrl, runObject, stubArchon, writeJournal,
} from './ui-workflow-helpers.mjs';


process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-wf-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' }); return p; });
const NOW = T0 + 12 * MIN;
const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A project, its stub console and a started page. `pin` and `version` choose the engine and what /api/health answers.
async function start(t, { pin = '0.17.1', version = '0.17.1', stub: spec = {}, extra = {}, up = true } = {}) {
  const b = box('x');
  const dir = install(shop(), { pin });
  const checkout = fs.realpathSync(dir);
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: checkout }], version, ...spec });
  t.after(() => stub.close());
  const cb = stub.codebases[0];
  const out = output();
  const signals = new EventEmitter();
  const promise = openUi([dir], { ...optionsFor(b, out, { signals, port: stub.port, version: up ? version : null, extra: { now: () => new Date(NOW), ...extra } }) });
  promise.catch(() => {});
  t.after(() => signals.emit('SIGTERM'));
  const url = await pageUrl(out);
  return { b, dir, checkout, stub, cb, url, out, signals, promise, add: (run, events = [], defs) => { stub.runs.set(run.id, { run, events }); if (defs) stub.definitions.push(defs); } };
}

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
  assert.match(body, /Active runs/);
  assert.match(body, /hornbook-task[\s\S]*Archon: running/);
  assert.match(body, /elapsed 12m 00s/, 'elapsed time is read from the start and the page clock');
  assert.match(body, /round 2/);
  assert.match(body, /current step review-r2/);
  assert.match(body, /href="\/p\/shop\/task\/DH-1">DH-1<\/a>/, 'the run links to its task');
  assert.match(body, /class="step st-running"[^>]*data-node="review-r2"/);
  assert.match(body, /Workflows<\/a>/, 'the sidebar links the view');
  assert.ok(s.stub.requests.every((r) => r.method === 'GET'), 'only GETs reach the console');
  assert.match(s.stub.requests.find((r) => r.path === '/api/dashboard/runs').query, /codebaseId=cb1&limit=100/, 'the list is project-scoped and bounded');
  const reload = await page(s.url, '/p/shop/workflows');
  assert.match(reload, /elapsed 12m 00s/);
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
  assert.match(row(ID(1)), /passed/);
  assert.match(row(ID(1)), /25m 00s/);
  assert.match(row(ID(1)), /\$2\.50/);
  assert.match(row(ID(1)), /completed/, "Archon's lifecycle status is its own column");
  assert.match(row(ID(2)), /blocked/);
  assert.match(row(ID(2)), /1m 00s/);
  assert.match(row(ID(2)), /cost not reported/, 'a recorded zero is not a measured cost');
  assert.match(row(ID(3)), /paused/);
  assert.match(row(ID(3)), /no run record \(missing\)/, 'a missing record is named, not filled in');
  assert.match(row(ID(3)), /cost not reported/);
  assert.match(row(ID(4)), /hornbook-groom/);
  assert.match(row(ID(1)), /href="\/p\/shop\/task\/DH-1"/);
  const task = await page(s.url, '/p/shop/task/DH-1');
  assert.match(task, /Workflow runs/);
  for (const id of [ID(1), ID(2), ID(3)]) assert.ok(task.includes(`/p/shop/workflows/run/${id}`), 'the task links back to its run');
  assert.ok(!task.includes(`/p/shop/workflows/run/${ID(4)}`), 'another task\'s run is not listed');
});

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

test('groom: three rounds are grouped, grills sit side by side, skipped and gate steps are marked, the failing and waiting steps are highlighted', async (t) => {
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
  assert.equal((body.match(/<details class="round"/g) ?? []).length, 3, 'three rounds are grouped');
  assert.equal((body.match(/<summary>Round \d/g) ?? []).length, 3, 'each round can be collapsed');
  const lane = body.split('<ul class="lane">').find((l) => l.includes('data-node="grill-structure-r1"'));
  assert.ok(lane.split('</ul>')[0].includes('data-node="grill-risk-r1"'), 'the two grills of a round share one lane');
  const card = (node) => body.slice(body.indexOf(`data-node="${node}"`)).split('</li>')[0];
  assert.match(card('synthesis-r1'), /st-skipped|data-state="skipped"/);
  assert.match(card('synthesis-r1'), /class="tag skipped"/);
  assert.match(card('synthesis-r1'), /its condition was false: \$grill-risk-r1\.output != &#39;clean&#39;/);
  assert.match(card('provenance'), /class="tag gate"/, 'a step the record lists as a gate is marked');
  assert.ok(!/class="tag gate"/.test(card('load')), 'a plain step is not marked as a gate');
  assert.match(body.slice(body.indexOf('data-node="synthesis-r3"') - 80, body.indexOf('data-node="synthesis-r3"')), /step st-failed hot/, 'the failing step is highlighted');
  assert.match(card('synthesis-r3'), /GATE FAILED: the proposal named no acceptance criteria/, 'with its reason');
  const grill = card('grill-structure-r2');
  for (const want of ['<dd>1m 00s</dd>', '<dd>codex</dd>', '<dd>gpt-6.2-sol-resolved</dd>', '<dd>xhigh</dd>', '<dd>in 50, out 7</dd>', '<dd>$0.1200</dd>']) assert.ok(grill.includes(want), `a step shows ${want}`);
  assert.ok(grill.includes(`href="${s.stub.url}console/r/${ID(5)}?node=grill-structure-r2"`), 'a step links its transcript in Archon');
  assert.match(card('load'), /<dt>tokens<\/dt><dd>not reported<\/dd>/);
  assert.match(card('load'), /<dt>cost<\/dt><dd>not reported<\/dd>/);
  const wait = await page(s.url, `/p/shop/workflows/run/${ID(6)}`);
  assert.match(wait.slice(wait.indexOf('data-node="synthesis-r3"') - 80), /step st-waiting hot/);
  assert.match(wait, /waiting for an answer/);
});

test('build: the implement loop shows its pass count and the review rounds; a new step and an extra round need no page change', async (t) => {
  const s = await start(t);
  const run = runObject({ id: ID(7), status: 'completed', origin: s.checkout, codebase: s.cb, endedAt: 20 * MIN, nodeIds: NODE_IDS });
  s.add(run, eventsFor({
    provenance: { state: 'completed' }, implement: { state: 'completed', ms: 5 * MIN, passes: 3, ...claude, kind: 'loop' }, verify: { state: 'completed' },
    'review-r1': { state: 'completed', ...claude }, 'fix-r1': { state: 'completed', ...claude }, 'review-r2': { state: 'completed', ...claude },
    'fix-r2': { state: 'skipped', expr: "$review-r2.output == 'fix'" }, 'review-r3': { state: 'skipped' }, 'fix-r3': { state: 'skipped' }, 'final-gate': { state: 'completed' },
  }), buildDef);
  writeJournal(s.dir, s.b, [{ run: ID(7), verdict: 'passed', at: iso(20 * MIN), startedAt: iso(0), completedAt: iso(20 * MIN), cost: 1, usd: 1, gates: { verify: 'completed', 'final-gate': 'completed' } }]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(7)}`);
  assert.match(body.slice(body.indexOf('data-node="implement"')).split('</li>')[0], /loop pass 3 of 15/);
  assert.equal((body.match(/<details class="round"/g) ?? []).length, 3, 'review rounds are grouped');
  const card = (node) => body.slice(body.indexOf(`data-node="${node}"`)).split('</li>')[0];
  assert.match(card('verify'), /trigger all_done/);
  assert.match(card('verify'), /class="tag gate"/);
  assert.match(card('fix-r2'), /when \$review-r2\.output == &#39;fix&#39;/);
  // A workflow the page has never seen: a new step, an extra round, one parallel pair.
  const odd = definition('fixture-flow', [['alpha'], ['beta', ['alpha']], ['gamma', ['alpha']], ...[1, 2, 3, 4].map((r) => [`sweep-r${r}`, [r === 1 ? 'beta' : `sweep-r${r - 1}`]]), ['omega-stage', ['sweep-r4']]]);
  const oddRun = runObject({ id: ID(8), workflow: 'fixture-flow', status: 'completed', origin: s.checkout, codebase: s.cb, nodeIds: odd.nodes.map((n) => n.id) });
  s.add(oddRun, eventsFor(Object.fromEntries(odd.nodes.map((n) => [n.id, { state: 'completed', ms: 1000 }]))), odd);
  writeJournal(s.dir, s.b, [{ run: ID(8), workflow: 'fixture-flow', verdict: 'passed', at: iso(30 * MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 0.5, usd: 0.5 }]);
  const generic = await page(s.url, `/p/shop/workflows/run/${ID(8)}`);
  assert.equal((generic.match(/<details class="round"/g) ?? []).length, 4, 'the extra round is a group of its own');
  assert.ok(generic.includes('data-node="omega-stage"'), 'a new step is drawn');
  const pair = generic.split('<ul class="lane">').find((l) => l.includes('data-node="beta"'));
  assert.ok(pair.split('</ul>')[0].includes('data-node="gamma"'), 'parallel steps sit side by side');
  const source = fs.readFileSync(new URL('../src/ui-workflows.mjs', import.meta.url), 'utf8');
  for (const name of ['review', 'grill', 'implement', 'synthesis', 'final-gate', 'draft']) assert.ok(!source.includes(name), `the page code names no workflow step (${name})`);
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

test('many active runs: only five are drawn, each with its own detail read, and the rest are named', async (t) => {
  const s = await start(t);
  for (let n = 20; n < 28; n++) s.add(runObject({ id: ID(n), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: n }), eventsFor({ a: { state: 'running' } }), definition('hornbook-task', [['a']]));
  const body = await page(s.url, '/p/shop/workflows');
  assert.equal((body.match(/class="run active"/g) ?? []).length, 5);
  assert.match(body, /3 more active runs are not drawn/);
  assert.equal(s.stub.requests.filter((r) => /^\/api\/workflows\/runs\//.test(r.path)).length, 5);
  assert.equal(s.stub.requests.filter((r) => r.path === '/api/workflows').length, 1, 'the definition is read once for the page');
});

test('console down: the recorded history stays and the failing source is named', async (t) => {
  const s = await start(t, { up: false });
  writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1', verdict: 'passed', at: iso(MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }]);
  const body = await page(s.url, '/p/shop/workflows');
  assert.match(body, /Archon console is unavailable: it did not answer when the page started/);
  assert.ok(body.includes(`data-run="${ID(1)}"`));
  assert.equal(s.stub.requests.length, 0, 'an unreachable console is not read');
  const run = await page(s.url, `/p/shop/workflows/run/${ID(1)}`);
  assert.match(run, /passed/);
  assert.match(run, /step graph is unavailable/);
});

for (const [name, opts, reads] of [
  ['a 0.14.0 pin', { pin: '0.14.0', version: '0.14.0' }, 0],
  ['no pin', { pin: null, version: '0.14.0' }, 0],
  ['--legacy-console', { pin: '0.17.1', version: '0.14.0', extra: { legacyConsole: true } }, 0],
  ['a console that answers 0.14.0 under a newer pin', { pin: '0.17.1', version: '0.14.0' }, 1],
]) {
  test(`legacy console (${name}): live data is named unavailable and the recorded rows stay`, async (t) => {
    const { pin = '0.17.1' } = opts;
    const s = await start(t, opts);
    s.add(runObject({ id: ID(30), status: 'running', origin: s.checkout, codebase: s.cb }), eventsFor({ a: { state: 'running' } }));
    writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1', verdict: 'passed', at: iso(MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }]);
    // DH-1259: the header's running counter reads health once and reuses it; take it first so only the view's reads count.
    await page(s.url, '/p/shop/backlog');
    assert.deepEqual(s.stub.requests.filter((r) => r.path !== '/api/health'), [], 'the counter reads no live list, codebase or detail');
    s.stub.requests.length = 0;
    const body = await page(s.url, '/p/shop/workflows');
    assert.match(body, /Live runs and step graphs are unavailable: the console is a 0\.14\.0 console/);
    if (pin !== null) assert.ok(body.includes(`href="${s.stub.url}">Open Archon</a>`), 'the page links to Archon');
    else assert.match(body, /Archon console unavailable/, 'with no pin there is no console to link');
    assert.ok(body.includes(`data-run="${ID(1)}"`), 'the recorded recent list stays');
    assert.ok(!body.includes(ID(30)), 'no live run is read');
    assert.deepEqual(s.stub.requests.filter((r) => r.path !== '/api/health'), [], 'no live list, codebase or detail is read');
    assert.ok(s.stub.requests.length <= reads, `health is read ${reads} times at most`);
  });
}

test('later reads: a failing list or detail read keeps the recorded rows and names the source', async (t) => {
  const s = await start(t);
  s.add(runObject({ id: ID(40), status: 'running', origin: s.checkout, codebase: s.cb, nodeIds: ['a', 'b'] }), eventsFor({ a: { state: 'completed' }, b: { state: 'running' } }), definition('hornbook-task', [['a'], ['b', ['a']]]));
  writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1', verdict: 'passed', at: iso(MIN), startedAt: iso(0), completedAt: iso(MIN), cost: 1, usd: 1 }]);
  const ok = await page(s.url, '/p/shop/workflows');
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
  s.stub.failing = {};
  s.stub.definitions.length = 0;
  const noDef = await page(s.url, '/p/shop/workflows');
  assert.match(noDef, /Archon workflow definition is unavailable/);
  assert.ok(noDef.includes('data-node="a"') && noDef.includes('data-node="b"'), 'the graph is drawn from the events alone');
});
