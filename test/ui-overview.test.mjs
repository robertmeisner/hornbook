// DH-1284: the Overview view of hb ui, the page's landing view. Fixtures are real harness projects read through their
// installed task script, and the console is the stub Archon of test/ui-workflow-helpers.mjs on loopback. The page clock
// is injected, so elapsed times and the report's 24-hour window are fixed. No network, browser or real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { advance, makeReady, setup, sharedSnapshot, task, taskPath } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { EventEmitter, MIN, T0, box, definition, eventsFor, install, openConsole, optionsFor, output, pageUrl, runObject, stubArchon, writeJournal } from './ui-workflow-helpers.mjs';
import { openUi } from '../src/ui.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { noMetrics, noRuns, outsideDetails } from './ui-page-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const DAY = 86400000;
const QUESTION = 'material: owner: Question-Text-Marker';

// DH-1 waits on a material question, DH-2 is at ACCEPTANCE, DH-3 waits only for PO approval, and DH-4 then DH-5 were
// accepted, in that order.
const built = () => sharedSnapshot('ui-overview', () => {
  const p = setup(5);
  const file = taskPath(p.project, 'DH-1');
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  fs.writeFileSync(file, `${raw.trimEnd()}\n\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] ${QUESTION}\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
  task(p.project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ui-overview-'));
  fs.writeFileSync(path.join(dir, 'g.json'), JSON.stringify({ findings: [] }));
  task(p.project, ['record', 'DH-3', 'grill', '--file', path.join(dir, 'g.json')], { as: 'claude:reviewer' });
  for (const [id, to] of [['DH-4', 'DONE'], ['DH-5', 'DONE'], ['DH-2', 'ACCEPTANCE']]) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, to);
  }
  return p;
});
const fixture = () => built().project;

// When the owner accepted a task, from its ledger history.
const acceptedAt = (dir, id) => Date.parse(task(dir, ['history', '--task', id, '--json']).history.findLast((r) => r.type === 'owner-decision').at);

// A page over `projects` ([{ dir, name }]) with a stub console registering each checkout; `up: false` leaves the
// console silent. `runs` are added to the stub before the page starts.
async function start(t, projects, { now = T0, up = true, runs = [], definitions = [], metrics = noMetrics, list = noRuns } = {}) {
  const b = box('overview');
  const dirs = projects.map(({ dir, name }) => install(dir, { name }));
  const stub = await stubArchon({ codebases: dirs.map((d, i) => ({ id: `cb${i + 1}`, name: `o/p${i + 1}`, default_cwd: fs.realpathSync(d) })), definitions });
  t.after(() => stub.close());
  for (const r of runs) stub.runs.set(r.run.id, r);
  const out = output();
  const signals = new EventEmitter();
  const promise = openUi(dirs, optionsFor(b, out, { signals, port: stub.port, version: up ? '0.17.1' : null, extra: { now: () => new Date(now), metrics, runList: list } }));
  promise.catch(() => {});
  // The page ends its task-script reader before it settles, so the test waits for it (DH-1324).
  t.after(() => { signals.emit('SIGTERM'); return promise.catch(() => {}); });
  const url = await pageUrl(out);
  // DH-1335: the page reads a console only after its sidebar link has opened one.
  if (up) await openConsole(url, projects[0].name);
  return { url, dirs, stub };
}

const read = async (url, rel) => { const res = await fetch(new URL(rel, url)); assert.equal(res.status, 200, rel); return res.text(); };
const section = (body, cls) => { const m = new RegExp(`<section class="ov-panel ${cls}">([\\s\\S]*?)</section>`).exec(body); assert.ok(m, `the ${cls} section`); return m[1]; };
const cards = (body) => [...section(body, 'ov-needs').matchAll(/<li class="ov-card">([\s\S]*?)<\/li>/g)].map((m) => m[1]);
const rows = (html) => [...html.matchAll(/<tr>((?:<td>[\s\S]*?<\/td>)+)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map((c) => c[1]));
const text = (html) => html.replace(/<[^>]+>/g, '');

test('/ and /p/<key> land on the Overview: one project on /p/<key>/overview, several on /overview', async (t) => {
  const one = await start(t, [{ dir: fixture(), name: 'shop' }]);
  for (const rel of ['/', '/p/shop']) {
    const res = await fetch(new URL(rel, one.url), { redirect: 'manual' });
    assert.equal(res.status, 302, rel);
    assert.equal(res.headers.get('location'), '/p/shop/overview', `${rel} lands on the project's Overview`);
  }
  assert.match(await read(one.url, '/p/shop/overview'), /<h1>Overview<\/h1>/);
  const two = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }]);
  const res = await fetch(new URL('/', two.url), { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/overview', 'several projects land on All projects');
  const all = await read(two.url, '/overview');
  assert.match(all, /<h1>Overview<\/h1>/);
  assert.match(all, /<option value="\/overview" selected>All projects<\/option>/, 'the switcher shows All projects, as a link');
  assert.match(all, /<a class="section-link on" href="\/overview">/, 'the nav marks the Overview current');
  assert.match(await read(two.url, '/p/lab/tasks'), /<h1>Tasks<\/h1>/, 'Tasks keeps its route');
});

test('Needs you holds one compact card per waiting item: project tag, task link and one action line, no question text', async (t) => {
  const ACTIONS = ['Accept result', 'Approve READY', 'Answer groom question'];
  const one = await start(t, [{ dir: fixture(), name: 'shop' }]);
  const body = await read(one.url, '/p/shop/overview');
  const found = cards(body);
  assert.equal(found.length, 3, 'one card per Needs you item');
  const action = {};
  for (const c of found) {
    assert.match(c, /<span class="ov-tag">shop<\/span>/, 'each card names its project');
    const id = /href="\/p\/shop\/task\/(DH-\d+)"/.exec(c)?.[1];
    assert.ok(id, `each card links its task: ${c}`);
    const named = ACTIONS.filter((a) => c.includes(a));
    assert.equal(named.length, 1, `exactly one action line: ${c}`);
    action[id] = named[0];
  }
  assert.deepEqual(action, { 'DH-1': 'Answer groom question', 'DH-2': 'Accept result', 'DH-3': 'Approve READY' });
  assert.ok(!body.includes('Question-Text-Marker'), 'the question text is not shown');
  assert.ok(!section(body, 'ov-needs').includes('Task 2'), 'the result text is not shown');
  const two = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }]);
  const all = cards(await read(two.url, '/overview'));
  assert.equal(all.length, 6);
  for (const key of ['shop', 'lab']) {
    const mine = all.filter((c) => c.includes(`<span class="ov-tag">${key}</span>`));
    assert.equal(mine.length, 3, `${key} has its three cards`);
    assert.ok(mine.every((c) => c.includes(`href="/p/${key}/task/`)), `${key}'s cards link its own tasks`);
  }
});

test('Running now lists the active runs of this checkout with task, workflow, step and elapsed time; with no console and an empty run list it is one line', async (t) => {
  const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const dir = fixture();
  const checkout = fs.realpathSync(dir);
  const cb = { id: 'cb1' };
  const runs = [
    { run: runObject({ id: ID(1), workflow: 'hornbook-task', status: 'running', origin: checkout, codebase: cb, startedAt: 0, nodeIds: ['implement'] }), events: eventsFor({ implement: { state: 'running' } }) },
    { run: runObject({ id: ID(2), workflow: 'hornbook-groom', status: 'running', origin: checkout, codebase: cb, startedAt: 2 * MIN, nodeIds: ['grill-risk'] }), events: eventsFor({ 'grill-risk': { state: 'running' } }) },
    { run: runObject({ id: ID(3), workflow: 'elsewhere-flow', status: 'running', origin: path.join(TEST_TMP, 'elsewhere-checkout'), codebase: cb, message: 'Backlog task DH-9 (version x): Other' }), events: eventsFor({ far: { state: 'running' } }) },
  ];
  writeJournal(dir, box('journal'), [{ run: ID(1), task: 'DH-4' }, { run: ID(2), task: 'DH-3' }]);
  const definitions = [definition('hornbook-task', [['implement']]), definition('hornbook-groom', [['grill-risk']])];
  const s = await start(t, [{ dir, name: 'shop' }], { now: T0 + 12 * MIN, runs, definitions });
  const body = await read(s.url, '/p/shop/overview');
  const running = section(body, 'ov-running');
  assert.deepEqual(rows(running).map((r) => r.map(text)), [
    ['DH-3', 'hornbook-groom', 'grill-risk', '10m 00s'],
    ['DH-4', 'hornbook-task', 'implement', '12m 00s'],
  ], 'the two runs of this checkout, newest start first, with the fixed clock');
  assert.ok(running.includes('href="/p/shop/task/DH-4"'), 'the task links its page');
  assert.ok(!body.includes('elsewhere-flow') && !body.includes('DH-9'), 'the run of another checkout is not listed');
  // DH-1469: with no console started and an empty run list, the counter reads 0 and Running now is one line, not a warning.
  const silent = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }], { up: false });
  const quiet = await read(silent.url, '/p/shop/overview');
  assert.ok(quiet.includes('<span class="counter running">0 running</span>'), 'an empty run list counts 0');
  assert.equal(section(quiet, 'ov-running'), '<h2>Running now</h2><a class="how-link" href="/p/shop/manual/overview#running-now">How this works</a><p class="empty">Nothing running.</p>');
  assert.equal(section(await read(silent.url, '/overview'), 'ov-running'), '<h2>Running now</h2><a class="how-link" href="/p/shop/manual/overview#running-now">How this works</a><p class="empty">Nothing running.</p>', 'one line serves All projects');
  assert.ok(!quiet.includes('No console is running'), 'no console notice');
  assert.equal(cards(quiet).length, 3, 'Needs you still serves');
  section(quiet, 'ov-landed');
});

// DH-1469: Running now and the header counter read Archon's run list (as hb report does), so they need no console.
test('with no console, the counter and Running now list the runs in progress from the run list: task, workflow link, step and elapsed time, newest first', async (t) => {
  const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const dir = fixture();
  const checkout = fs.realpathSync(dir);
  const cb = { id: 'cb1' };
  const listed = (step, o) => ({ ...runObject({ codebase: cb, origin: checkout, ...o }), current_step_name: step });
  const runs = [
    listed('implement', { id: ID(1), workflow: 'hornbook-task', status: 'running', startedAt: 0, message: 'Backlog task DH-4 (version x): Task 4' }),
    listed('grill-risk', { id: ID(2), workflow: 'hornbook-groom', status: 'running', startedAt: 2 * MIN, message: 'Backlog task DH-3 (version x): Task 3' }),
    listed('verify', { id: ID(3), workflow: 'hornbook-task', status: 'completed', startedAt: 3 * MIN, message: 'Backlog task DH-5 (version x): Task 5' }),
    listed('far', { id: ID(4), workflow: 'elsewhere-flow', status: 'running', startedAt: 4 * MIN, origin: path.join(TEST_TMP, 'elsewhere-checkout'), message: 'Backlog task DH-9 (version x): Other' }),
  ];
  const s = await start(t, [{ dir, name: 'shop' }], { now: T0 + 12 * MIN, up: false, list: async () => ({ runs }) });
  const body = await read(s.url, '/p/shop/overview');
  assert.ok(body.includes('<span class="counter running">2 running</span>'), 'the counter counts the two runs in progress of this checkout');
  const running = section(body, 'ov-running');
  assert.deepEqual(rows(running).map((r) => r.map(text)), [
    ['DH-3', 'hornbook-groom', 'grill-risk', '10m 00s'],
    ['DH-4', 'hornbook-task', 'implement', '12m 00s'],
  ], 'the two runs, newest start first, with the fixed clock');
  for (const n of [1, 2]) assert.ok(running.includes(`href="/p/shop/workflows/run/${ID(n)}"`), `the workflow links run ${n}'s page`);
  assert.ok(!running.includes('No console is running') && !body.includes('elsewhere-flow') && !body.includes('DH-9'), 'no console notice; another checkout is left out');
  assert.match(await read(s.url, `/p/shop/workflows/run/${ID(2)}`), /hornbook-groom/, 'the run page answers for a run only the list holds');
  // A paused run is still in progress: it is counted and marked paused.
  const paused = listed('approve', { id: ID(5), workflow: 'hornbook-task', status: 'paused', startedAt: 4 * MIN, message: 'Backlog task DH-2 (version x): Task 2' });
  const p2 = await start(t, [{ dir, name: 'shop' }], { now: T0 + 12 * MIN, up: false, list: async () => ({ runs: [...runs, paused] }) });
  const withPaused = await read(p2.url, '/p/shop/overview');
  assert.ok(withPaused.includes('<span class="counter running">3 running</span>'), 'the paused run is counted');
  const first = rows(section(withPaused, 'ov-running'))[0];
  assert.deepEqual(first.map(text), ['DH-2', 'hornbook-task Paused', 'approve', '8m 00s']);
  assert.match(first[1], /<span class="chip v-paused">Paused<\/span>/, 'the paused run is marked paused');
});

test('Landed today lists the tasks accepted in the report window as id and title, with a count badge', async (t) => {
  const dir = fixture();
  const first = acceptedAt(dir, 'DH-4'), second = acceptedAt(dir, 'DH-5');
  assert.ok(first < second, 'DH-4 was accepted before DH-5');
  // The window opens exactly at DH-5's acceptance, so DH-4 falls outside it.
  const s = await start(t, [{ dir, name: 'shop' }], { now: second + DAY });
  const landed = section(await read(s.url, '/p/shop/overview'), 'ov-landed');
  assert.match(landed, /<h2>Landed today <span class="badge">1<\/span><\/h2>/, 'the badge counts the landed tasks');
  assert.deepEqual(rows(landed).map((r) => r.map(text)), [['DH-5', 'Task 5']], 'one two-column row of id and title');
  assert.ok(landed.includes('href="/p/shop/task/DH-5"'));
  const later = await start(t, [{ dir: fixture(), name: 'shop' }], { now: second + 3 * DAY });
  const none = section(await read(later.url, '/p/shop/overview'), 'ov-landed');
  assert.match(none, /Nothing landed today/);
  assert.deepEqual(rows(none), []);
});

// DH-1388: on a phone each Overview table scrolls sideways in its own box, so a long title never cuts an id.
test('Running now and Landed today each put their table in its own sideways-scrolling box', async (t) => {
  const ID = `${'1'.padStart(8, '0')}-0000-4000-8000-${'1'.padStart(12, '0')}`;
  const dir = fixture();
  const now = acceptedAt(dir, 'DH-5') + DAY;
  const runs = [{ run: runObject({ id: ID, workflow: 'hornbook-task', status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, nodeIds: ['implement'] }), events: eventsFor({ implement: { state: 'running' } }) }];
  writeJournal(dir, box('journal'), [{ run: ID, task: 'DH-4' }]);
  const s = await start(t, [{ dir, name: 'shop' }], { now, runs, definitions: [definition('hornbook-task', [['implement']])] });
  const body = await read(s.url, '/p/shop/overview');
  for (const cls of ['ov-running', 'ov-landed']) {
    const panel = section(body, cls);
    assert.equal(rows(panel).length, 1, `${cls} has one row`);
    const tables = panel.match(/<table class="ov-table">/g) ?? [];
    const boxed = panel.match(/<div class="ov-scroll"><table class="ov-table">[\s\S]*?<\/table><\/div>/g) ?? [];
    assert.ok(tables.length > 0 && boxed.length === tables.length, `every ${cls} table sits in a div.ov-scroll`);
  }
  assert.match(OVERVIEW_VIEW.style, /^\.ov-scroll\{(?:[^}]*;)?overflow-x:auto[;}]/m, 'the box scrolls sideways');
});

test('Landed today shows its first 8 rows and folds the other 4 behind a closed "Show 4 more", with a badge of 12', async () => {
  // In-process over a fake report and task read; with no console the Running now panel only notes it.
  const done = Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 1}` }));
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done, dir: path.join(TEST_TMP, 'ui-overview-none') };
  const read = async () => ({ tasks: done.map((d) => ({ ...d, title: `Title ${d.id}` })) });
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0 }, projects: [project], read, metrics: noMetrics });
  const landed = section(body, 'ov-landed');
  assert.match(landed, /<h2>Landed today <span class="badge">12<\/span><\/h2>/, 'the badge counts all 12');
  assert.deepEqual(rows(outsideDetails(landed)).map((r) => text(r[0])), ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7', 'DH-8'], 'the first 8 rows show');
  const folded = /<details class="fold"><summary>Show 4 more<\/summary>([\s\S]*?)<\/details>/.exec(landed);
  assert.ok(folded, 'a closed Show 4 more toggle');
  assert.deepEqual(rows(folded[1]).map((r) => text(r[0])), ['DH-9', 'DH-10', 'DH-11', 'DH-12'], 'it holds the other 4');
  assert.ok(!landed.includes('ov-split'), 'no two-column split');
});

// ---- DH-1438: the trend panel, from an injected metrics reader -------------------------------------------------------

// With the page clock T0 on 2026-12-01, the three weekly reads are those of the Metrics view (TREND in test/ui-metrics.test.mjs).
const WEEKLY = [['--since', '2026-11-25', '--until', '2026-12-02'], ['--since', '2026-11-11', '--until', '2026-11-18'], ['--since', '2026-10-28', '--until', '2026-11-04']];
const COHORT = 'hornbook-task.review=claude/claude-opus-5-5 high';
const TITLE = 'claude/claude-opus-5-5 · effort high';
const HOUR = 3600000;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// A report with one window per week ({ lead, pass }; null: the cohort has no row that week).
const metricRow = (measureId, value) => ({ measureId, dimensions: {}, value, sampleSize: 1, cohort: COHORT });
const win = (w) => (w ? { rows: [metricRow('runs.count', 1), ...(w.pass === undefined ? [] : [metricRow('quality.first_pass_builds', w.pass)])], headline: { [COHORT]: { leadTime: { value: w.lead ?? null, sampleSize: 1 } } } } : { rows: [], headline: {} });
const report = (current, previous = null) => ({ schemaVersion: 2, measures: {}, projects: [{ cohorts: [{ key: COHORT, workflow: 'hornbook-task', steps: [{ step: 'review', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }], current: win(current), previous: win(previous) }] });
// A reader answering each project's six weeks (`weeks[key]`, oldest first); `hold(key, k)` (k -1 for the default read)
// may return a promise the read waits on, or throw.
function stubReader(weeks, { hold = () => null, cohort = () => true } = {}) {
  const calls = [];
  const read = async (project, args) => {
    const k = WEEKLY.findIndex((a) => same(a, args));
    calls.push({ key: project.key, args });
    await hold(project.key, k);
    if (k >= 0) return report(weeks[project.key][5 - 2 * k], weeks[project.key][4 - 2 * k]);
    if (args.length) return report(null);
    return cohort(project.key) ? report({ lead: HOUR }) : report(null);
  };
  return { calls, read };
}
const lead = (hours) => hours.map((h) => (h === null ? {} : { lead: h * HOUR, pass: 0.5 }));
// Requests the address until `done(body)` holds.
async function settle(url, rel, done = (b) => !b.includes('is being read')) {
  for (let i = 0; i < 300; i++) {
    const body = await read(url, rel);
    if (done(body)) return body;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${rel} never settled`);
}
const blocks = (body) => Object.fromEntries(section(body, 'ov-trends').split('<div class="ov-trend"><h3>').slice(1).map((b) => [b.slice(0, b.indexOf('</h3>')), b]));
const figure = (block, label) => {
  const at = block.indexOf(`<span class="ov-trend-label">${label}</span>`);
  assert.ok(at >= 0, `the ${label} figure`);
  const html = block.slice(at, block.indexOf('</figure>', at));
  return { points: [...html.matchAll(/<circle class="trend-point" data-week="(\d)" data-value="([^"]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]), finding: /<figcaption class="trend-finding">([\s\S]*?)<\/figcaption>/.exec(html)?.[1] ?? '' };
};

test('Trend, last six weeks: one project shows its cohort and the Median lead time and First-pass build rate lines with their direction', async (t) => {
  const weeks = [1, 2, null, 4, 5, 6].map((h, i) => (h === null ? {} : { lead: h * HOUR, pass: 0.9 - i / 10 }));
  const reader = stubReader({ shop: weeks });
  const s = await start(t, [{ dir: fixture(), name: 'shop' }], { metrics: reader.read });
  const body = await settle(s.url, '/p/shop/overview');
  assert.ok(body.indexOf('ov-landed') < body.indexOf('ov-trends'), 'the panel follows Landed today');
  assert.match(section(body, 'ov-trends'), /<h2>Trend, last six weeks<\/h2>/);
  const shop = blocks(body).shop;
  assert.ok(shop, 'a block names the project');
  assert.ok(shop.includes(`<p class="ov-trend-cohort">${TITLE}</p>`), 'the block names the cohort the Metrics dashboard opens on');
  const time = figure(shop, 'Median lead time'), rate = figure(shop, 'First-pass build rate');
  assert.deepEqual(time.points, [[0, HOUR], [1, 2 * HOUR], [3, 4 * HOUR], [4, 5 * HOUR], [5, 6 * HOUR]], 'one point per week with a value; the week with no row is a gap');
  assert.match(time.finding, /^Six weeks: higher \(\+500 %\)/, 'lead time went up from first to last');
  assert.equal(rate.points.length, 5);
  assert.match(rate.finding, /^Six weeks: lower /, 'the pass rate went down');
  assert.ok(!body.includes('http-equiv="refresh"'), 'nothing is pending');
});

test('Trend, last six weeks over All projects: each project its own block, and the reads are shared with the Metrics view', async (t) => {
  const reader = stubReader({ shop: lead([1, 1, 1, 1, 1, 1]), lab: lead([3, 3, 3, 3, 3, 2]) });
  const s = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }], { metrics: reader.read });
  const four = (key) => [[], ...WEEKLY].map((args) => reader.calls.filter((c) => c.key === key && same(c.args, args)));
  // DH-1474: the page start makes the default and weekly reads, before any request.
  for (const key of ['shop', 'lab']) assert.deepEqual(four(key).map((c) => c.length), [1, 1, 1, 1], `${key}: the page start made each read once`);
  const body = await settle(s.url, '/overview');
  const found = blocks(body);
  assert.deepEqual(Object.keys(found).sort(), ['lab', 'shop'], 'two blocks');
  assert.match(figure(found.shop, 'Median lead time').finding, /^Six weeks: same/);
  assert.deepEqual(figure(found.shop, 'Median lead time').points.map(([, v]) => v), Array(6).fill(HOUR), "shop's own values");
  assert.match(figure(found.lab, 'Median lead time').finding, /^Six weeks: lower/);
  assert.deepEqual(figure(found.lab, 'Median lead time').points.map(([, v]) => v), [3, 3, 3, 3, 3, 2].map((h) => h * HOUR), "lab's own values");
  for (const key of ['shop', 'lab']) assert.deepEqual(four(key).map((c) => c.length), [1, 1, 1, 1], `${key}: the Overview added no read`);
  await settle(s.url, '/overview');
  await read(s.url, '/p/shop/metrics');
  await read(s.url, '/p/lab/metrics');
  for (const key of ['shop', 'lab']) assert.deepEqual(four(key).map((c) => c.length), [1, 1, 1, 1], `${key}: a second Overview and the Metrics view add no read`);
});

test('Trend, last six weeks: a failed and a pending weekly read leave gaps and notes, and the other panels and projects are untouched', async (t) => {
  const held = new Promise(() => {});
  const hold = (key, k) => { if (key !== 'shop') return null; if (k === 1) throw new Error('ledger-unreadable-marker'); return k === 2 ? held : null; };
  const reader = stubReader({ shop: lead([1, 2, 3, 4, 5, 6]), lab: lead([2, 2, 2, 2, 2, 2]) }, { hold });
  const dirs = [fixture(), fixture()];
  const s = await start(t, [{ dir: dirs[0], name: 'shop' }, { dir: dirs[1], name: 'lab' }], { metrics: reader.read });
  const body = await settle(s.url, '/overview', (b) => b.includes('ledger-unreadable-marker') && !blocks(b).lab.includes('is being read'));
  const { shop, lab } = blocks(body);
  assert.deepEqual(figure(shop, 'Median lead time').points, [[4, 5 * HOUR], [5, 6 * HOUR]], 'no point for the four failed and pending weeks, never a zero');
  assert.match(shop, /<span class="gap">missing<\/span> The trend for the weeks Nov 4 to Nov 17: hb metrics could not be read: ledger-unreadable-marker/, 'a note names the failed read');
  assert.match(shop, /<meta http-equiv="refresh" content="5"><p class="trend-note">The trend is being read for the weeks Oct 21 to Nov 3; this page refreshes itself\.<\/p>/, 'a note names the pending weeks, with the refresh tag');
  assert.equal(figure(lab, 'Median lead time').points.length, 6, "the second project's block is drawn");
  const plain = await start(t, [{ dir: dirs[0], name: 'shop' }, { dir: dirs[1], name: 'lab' }]);
  const without = await read(plain.url, '/overview');
  for (const cls of ['ov-needs', 'ov-running', 'ov-landed']) assert.equal(section(body, cls), section(without, cls), `${cls} renders as in a page with no trend`);
});

test('Trend, last six weeks: a default report with no cohort that ran, or one still pending, gives one line, no figure and no weekly read of its own', async (t) => {
  const hold = (key, k) => (key === 'lab' && k < 0 ? new Promise(() => {}) : null);
  const reader = stubReader({}, { hold, cohort: () => false });
  const s = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }], { metrics: reader.read });
  const atStart = reader.calls.length;
  const body = await settle(s.url, '/overview', (b) => blocks(b).shop.includes('No model cohort ran'));
  const { shop, lab } = blocks(body);
  for (const [key, block] of [['shop', shop], ['lab', lab]]) {
    assert.equal((block.match(/<p class="trend-note">/g) ?? []).length, 1, `${key}: one explanatory line`);
    assert.ok(!block.includes('<figure') && !block.includes('ov-trend-cohort'), `${key}: no figure`);
  }
  assert.match(shop, /No model cohort ran in the last 7 days/);
  assert.ok(!shop.includes('http-equiv="refresh"'), 'no cohort is final, not pending');
  assert.match(lab, /<meta http-equiv="refresh" content="5"><p class="trend-note">The 7-day report is being read; this page refreshes itself\.<\/p>/, 'the pending default carries the refresh tag');
  await read(s.url, '/overview');
  assert.equal(reader.calls.length, atStart, 'the Overview makes no read of its own; the page start made them');
});
