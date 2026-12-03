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
import { outsideDetails } from './ui-page-helpers.mjs';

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
async function start(t, projects, { now = T0, up = true, runs = [], definitions = [] } = {}) {
  const b = box('overview');
  const dirs = projects.map(({ dir, name }) => install(dir, { name }));
  const stub = await stubArchon({ codebases: dirs.map((d, i) => ({ id: `cb${i + 1}`, name: `o/p${i + 1}`, default_cwd: fs.realpathSync(d) })), definitions });
  t.after(() => stub.close());
  for (const r of runs) stub.runs.set(r.run.id, r);
  const out = output();
  const signals = new EventEmitter();
  const promise = openUi(dirs, optionsFor(b, out, { signals, port: stub.port, version: up ? '0.17.1' : null, extra: { now: () => new Date(now) } }));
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
  assert.match(await read(two.url, '/p/lab/backlog'), /<h1>lab /, 'the Backlog keeps its route');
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

test('Running now lists the active runs of this checkout with task, workflow, step and elapsed time; a silent console leaves a note', async (t) => {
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
  // DH-1373: with no console started, Running now says so in one quiet line with the link that starts it, not a warning.
  const silent = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }], { up: false });
  const quiet = await read(silent.url, '/p/shop/overview');
  const idle = section(quiet, 'ov-running');
  assert.match(idle, /<p class="muted idle">No console is running, so active runs are not shown\. The <a href="\/p\/shop\/open\/console" target="_blank" rel="noopener noreferrer" aria-label="Archon console \(opens in a new tab\)">Archon console<\/a> link in the sidebar starts it\.<\/p>/, idle);
  assert.ok(!idle.includes('source-problem') && !idle.includes('is unavailable'), 'no warning box names the console unavailable');
  const allIdle = section(await read(silent.url, '/overview'), 'ov-running');
  assert.equal((allIdle.match(/No console is running/g) ?? []).length, 1, 'one quiet line serves All projects');
  assert.ok(!allIdle.includes('source-problem'), 'All projects shows no warning box either');
  assert.equal(cards(quiet).length, 3, 'Needs you still serves');
  section(quiet, 'ov-landed');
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
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0 }, projects: [project], read });
  const landed = section(body, 'ov-landed');
  assert.match(landed, /<h2>Landed today <span class="badge">12<\/span><\/h2>/, 'the badge counts all 12');
  assert.deepEqual(rows(outsideDetails(landed)).map((r) => text(r[0])), ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7', 'DH-8'], 'the first 8 rows show');
  const folded = /<details class="fold"><summary>Show 4 more<\/summary>([\s\S]*?)<\/details>/.exec(landed);
  assert.ok(folded, 'a closed Show 4 more toggle');
  assert.deepEqual(rows(folded[1]).map((r) => text(r[0])), ['DH-9', 'DH-10', 'DH-11', 'DH-12'], 'it holds the other 4');
  assert.ok(!landed.includes('ov-split'), 'no two-column split');
});
