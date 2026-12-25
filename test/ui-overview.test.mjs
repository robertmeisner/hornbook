import { runningCount } from '../src/ui-own-runs.mjs';
import { shell } from '../src/ui-shell.mjs';
// DH-1284: the Overview view of hb ui, the page's landing view. Fixtures are real harness projects whose task script
// (components/backlog/task.mjs) is read in this process, or by the page's own processes in the DH-2611 cases. The console
// is the stub Archon of test/ui-workflow-helpers.mjs on loopback. The page clock is injected, so elapsed times and the
// report's 24-hour window are fixed. No network, browser or real Archon.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';
import { advance, makeReady, setup, sharedSnapshot, task, taskPath } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { EventEmitter, MIN, T0, box, definition, eventsFor, install, iso, openConsole, optionsFor, output, pageUrl, runObject, stubArchon, until, writeJournal } from './ui-workflow-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { runScript, spawnScript } from '../src/ui-reads.mjs';
import { noMetrics, noRuns, startUi } from './ui-page-helpers.mjs';
import { RUN_LIST_STYLE } from '../src/ui-run-row.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
// DH-1694: Started is drawn in the machine's time zone; a fixed one that is not UTC makes the rendered times known.
process.env.TZ = 'Europe/Warsaw';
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

// DH-2611: the page's reads of the task script, made in this process by default, so a page starts no Node process.
const readHere = async (project, args) => task(project.dir, [...args, '--json']);
const READS_HERE = { taskRead: readHere, reportRead: readHere };
// The page's real reader and report processes, which end by themselves when it stops: the report once it has answered,
// the reader once it has answered every read it holds and its channel closes (closed earlier, it fails on its answer).
// The page waits for both, and a process that is not killed takes back its leak record.
const forkEnding = (file, args, options) => {
  const child = fork(file, args, { ...options, windowsHide: true });
  const { send } = child;
  let held = 0, ending = false;
  const end = () => { if (ending && !held && child.connected) child.disconnect(); };
  child.send = (message, done) => { held += 1; return send.call(child, message, done); };
  child.on('message', () => { held -= 1; end(); });
  child.kill = () => { ending = true; end(); return true; };
  return child;
};
const READS_IN_PROCESSES = {
  taskRead: (project, args, opts) => runScript(project, args, { ...opts, fork: forkEnding }),
  reportRead: (project, args) => spawnScript(project, args),
};

// A page over `projects` ([{ dir, name }]) with a stub console registering each checkout; `up: false` leaves the
// console silent. `runs` are added to the stub before the page starts.
async function start(t, projects, { now = T0, up = true, runs = [], definitions = [], metrics = noMetrics, list = noRuns, extra = {} } = {}) {
  const b = box('overview');
  const dirs = projects.map(({ dir, name }) => install(dir, { name }));
  const stub = await stubArchon({ codebases: dirs.map((d, i) => ({ id: `cb${i + 1}`, name: `o/p${i + 1}`, default_cwd: fs.realpathSync(d) })), definitions });
  t.after(() => stub.close());
  for (const r of runs) stub.runs.set(r.run.id, r);
  const out = output();
  const signals = new EventEmitter();
  const promise = startUi(t, dirs, optionsFor(b, out, { signals, port: stub.port, version: up ? '0.17.1' : null, extra: { now: () => new Date(now), metrics, runList: list, ...READS_HERE, ...extra } }));
  const stop = () => { signals.emit('SIGTERM'); return promise.catch(() => {}); };
  const url = await pageUrl(out);
  // DH-1335: the page reads a console only after its sidebar link has opened one.
  if (up) await openConsole(url, projects[0].name);
  return { url, dirs, stub, stop };
}

const read = async (url, rel) => { const res = await fetch(new URL(rel, url)); assert.equal(res.status, 200, rel); return res.text(); };
const section = (body, cls) => { const m = new RegExp(`<section class="panel ${cls}"[^>]*>([\\s\\S]*?)</section>`).exec(body); assert.ok(m, `the ${cls} section`); return m[1]; };
const cards = (body) => [...section(body, 'ov-needs').matchAll(/<li class="ov-card attention"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
// The rate and cost cells come without the name that only a phone shows beside each figure (DH-2965).
const rows = (html) => [...html.matchAll(/<tr(?: data-key="[^"]*")?>((?:<td[^>]*>[\s\S]*?<\/td>)+)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].replace(/<span class="ov-label"> (?:first-pass|per task), 7 days<\/span>/g, '')));
const text = (html) => html.replace(/<[^>]+>/g, '');
const unescape = (html) => html.replace(/&(lt|gt|quot|#39|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[e]);
const head = (html) => [...html.matchAll(/<th>([\s\S]*?)<\/th>/g)].map((m) => text(m[1]));
// DH-2876: Done leads with the time of the acceptance.
const COLUMNS = ['Finished', 'Task', 'Title', 'Workflow', 'Step', 'Started', 'Elapsed'];
// DH-1766: Running now draws the shared run row (src/ui-run-row.mjs), the task's title beside Task.
const RUNNING = ['Task', 'Title', 'Workflow', 'State', 'Step', 'When', 'Elapsed'];
// DH-1760, DH-2876: the Flow row's sentence.
const FLOW = /^<p>Last 3 days: \d+ tasks? started and \d+ landed per day\./;
// A cell's <time> element: its datetime, hover title and text, after the label a phone shows (DH-2876).
const timeOf = (cell) => { const m = /^(?:<span class="ov-label">(?:Finished|Started) <\/span>)?<time datetime="([^"]+)" title="([^"]+)">([^<]+)<\/time>$/.exec(cell); assert.ok(m, `a <time> element: ${cell}`); return { datetime: m[1], title: m[2], text: m[3] }; };

test('/ and /p/<key> land on the Overview: one project on /p/<key>/overview, several on /overview', async (t) => {
  const one = await start(t, [{ dir: fixture(), name: 'shop' }]);
  for (const rel of ['/', '/p/shop']) {
    const res = await fetch(new URL(rel, one.url), { redirect: 'manual' });
    assert.equal(res.status, 302, rel);
    assert.equal(res.headers.get('location'), '/p/shop/overview', `${rel} lands on the project's Overview`);
  }
  const page = await read(one.url, '/p/shop/overview');
  assert.match(page, /<h1>Overview<\/h1>/);
  // DH-1760: the Flow row's pinned history read is one the real task script answers.
  assert.match(section(page, 'ov-flow'), FLOW);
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

// DH-2611: a process that is killed leaves its record with the leak guard (test/process-leaks.mjs), which off Linux then
// has to tell it from the next program given that pid. The page's processes get a registry of their own here.
// The first case starts the page as every other case here does, on start()'s defaults; the others keep its real processes.
for (const [when, reach, options] of [
  ['after its reads in this process', async (s, records) => {
    assert.match(section(await read(s.url, '/p/shop/overview'), 'ov-flow'), FLOW);
    assert.deepEqual(records(), [], 'a page on the defaults of start() runs no process');
  }, {}],
  ['after its reads', async (s, records) => {
    assert.match(section(await read(s.url, '/p/shop/overview'), 'ov-flow'), FLOW);
    assert.ok(records().length > 0, 'its reader still runs, registered');
  }],
  ['while its processes still work', (s, records) => until(() => records().length > 0, 'a process of the page')],
  ['when its start fails', null, { up: false, extra: { ...READS_IN_PROCESSES, say: () => { throw new Error('start-failure-marker'); } } }],
]) {
  test(`a page stopped ${when} has ended its own processes, so none leaves a record for the leak guard`, async (t) => {
    const registry = fs.mkdtempSync(path.join(TEST_TMP, 'ui-overview-registry-'));
    const records = () => fs.readdirSync(registry);
    const guard = `--import=${pathToFileURL(path.resolve(import.meta.dirname, 'process-leaks.mjs')).href}`;
    const set = { HB_TEST_PROCESS_REGISTRY: registry, HB_TEST_PROCESS_OWNER: import.meta.filename, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} ${guard}`.trim() };
    const before = Object.keys(set).map((k) => [k, process.env[k]]);
    t.after(() => { for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
    const dir = fixture();
    Object.assign(process.env, set);
    const started = start(t, [{ dir, name: 'shop' }], options ?? { up: false, extra: READS_IN_PROCESSES });
    if (reach) {
      const s = await started;
      await reach(s, records);
      await s.stop();
    } else await assert.rejects(started, /start-failure-marker/);
    assert.deepEqual(records(), [], 'every process of the page ended by itself');
  });
}

test('Needs you holds one compact card per waiting item: project tag, task link, title and one action line, no question text', async (t) => {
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
  // DH-1683: every card waiting for a person carries the shared attention highlight (DH-1682).
  assert.equal((section(body, 'ov-needs').match(/<li class="[^"]*"/g) ?? []).filter((c) => c !== '<li class="ov-card attention"').length, 0, 'every card has the attention class');
  // DH-1603: a card names its task's title, and nothing else of the task.
  assert.ok(found.find((c) => c.includes('/task/DH-2"')).includes('<span class="ov-title">Task 2</span>'), 'the title is shown');
  const two = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }]);
  const all = cards(await read(two.url, '/overview'));
  assert.equal(all.length, 6);
  for (const key of ['shop', 'lab']) {
    const mine = all.filter((c) => c.includes(`<span class="ov-tag">${key}</span>`));
    assert.equal(mine.length, 3, `${key} has its three cards`);
    assert.ok(mine.every((c) => c.includes(`href="/p/${key}/task/`)), `${key}'s cards link its own tasks`);
  }
});

test('Running now lists the active runs of this checkout with task, title, workflow, step and elapsed time; with no console and an empty run list it is one line', async (t) => {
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
  // DH-1679: a Title column after Task holds each running task's title.
  assert.deepEqual(head(running), RUNNING, 'the header row');
  assert.deepEqual(rows(running).map((r) => r.map(text)), [
    ['DH-3', 'Task 3', 'groom', '◌Running', 'grill-risk', '10\u00a0min ago', '10\u00a0min 00\u00a0s'],
    ['DH-4', 'Task 4', 'task', '◌Running', 'implement', '12\u00a0min ago', '12\u00a0min 00\u00a0s'],
  ], 'the two runs of this checkout, newest start first, with the fixed clock');
  // DH-1766: When is relative; hovering it says Started and gives the exact UTC time; datetime is the ISO start.
  assert.deepEqual(timeOf(rows(running)[1][5]), { datetime: '2026-12-01T10:00:00.000Z', title: 'Started 1 Dec 2026, 10:00 UTC', text: '12\u00a0min ago' });
  assert.ok(running.includes('href="/p/shop/task/DH-4"'), 'the task links its page');
  assert.ok(!body.includes('elsewhere-flow') && !body.includes('DH-9'), 'the run of another checkout is not listed');
  // DH-1469: with no console started and an empty run list, the counter reads 0 and Running now is one line, not a warning.
  const silent = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }], { up: false });
  const quiet = await read(silent.url, '/p/shop/overview');
  assert.ok(quiet.includes('<span class="counter running">0 runs</span>'), 'an empty run list counts 0');
  assert.equal(section(quiet, 'ov-running'), '<div class="ov-line"><h2>Running now</h2><a class="how-link" href="/p/shop/manual/overview#running-now" aria-label="How this works: running now" title="How this works: running now">?</a><span class="ov-none">Nothing running.</span></div>');
  assert.equal(section(await read(silent.url, '/overview'), 'ov-running'), '<div class="ov-line"><h2>Running now</h2><a class="how-link" href="/p/shop/manual/overview#running-now" aria-label="How this works: running now" title="How this works: running now">?</a><span class="ov-none">Nothing running.</span></div>', 'one line serves All projects');
  assert.ok(!quiet.includes('No console is running'), 'no console notice');
  assert.equal(cards(quiet).length, 3, 'Needs you still serves');
  section(quiet, 'ov-done');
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
  assert.ok(body.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 runs</span>'), 'the counter counts the two runs in progress of this checkout');
  const running = section(body, 'ov-running');
  assert.deepEqual(rows(running).map((r) => r.map(text)), [
    ['DH-3', 'Task 3', 'groom', '◌Running', 'grill-risk', '10\u00a0min ago', '10\u00a0min 00\u00a0s'],
    ['DH-4', 'Task 4', 'task', '◌Running', 'implement', '12\u00a0min ago', '12\u00a0min 00\u00a0s'],
  ], 'the two runs, newest start first, with the fixed clock');
  for (const n of [1, 2]) assert.ok(running.includes(`href="/p/shop/workflows/run/${ID(n)}"`), `the workflow links run ${n}'s page`);
  assert.ok(!running.includes('No console is running') && !body.includes('elsewhere-flow') && !body.includes('DH-9'), 'no console notice; another checkout is left out');
  assert.match(await read(s.url, `/p/shop/workflows/run/${ID(2)}`), /hornbook-groom/, 'the run page answers for a run only the list holds');
  // A paused run is still in progress: the top bar counts it apart (DH-1604), Running now lists it marked paused.
  const paused = listed('approve', { id: ID(5), workflow: 'hornbook-task', status: 'paused', startedAt: 4 * MIN, message: 'Backlog task DH-2 (version x): Task 2' });
  const p2 = await start(t, [{ dir, name: 'shop' }], { now: T0 + 12 * MIN, up: false, list: async () => ({ runs: [...runs, paused] }) });
  const withPaused = await read(p2.url, '/p/shop/overview');
  assert.ok(withPaused.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 runs</span></a><a class="counter-link" href="/p/shop/overview#running-now"><span class="counter paused">1 paused</span>'), 'the paused run is counted apart');
  const first = rows(section(withPaused, 'ov-running'))[0];
  assert.deepEqual(first.map(text), ['DH-2', 'Task 2', 'task', '⏸Paused', 'approve', '8\u00a0min ago', '8\u00a0min 00\u00a0s']);
  assert.ok(first[3].includes('<span class="sign sign-paused"><span class="sign-icon" aria-hidden="true">⏸</span>Paused</span>'), 'the paused run carries the paused sign (DH-1765)');
});

// DH-1683: a running build shows a pulsing dot before its step, a counting clock and a thin bar of its time against its
// workflow's usual time: the median of its passed runs, as the Workflows page's Available workflows table reads it.
test('Running now: a pulsing dot, a counting clock and a bar against the usual time, amber and by how much past it, none without a usual time', async (t) => {
  const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ui-overview-usual-'));
  const b = box('usual');
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(b.root, { recursive: true, force: true }); });
  // Three passed hornbook-task runs of 60 minutes each, the day before: hornbook-task usually takes 1 h 00 min.
  writeJournal(dir, b, [7, 8, 9].map((n) => ({ run: ID(n), verdict: 'passed', startedAt: iso(-DAY - n * 2 * 60 * MIN), completedAt: iso(-DAY - n * 2 * 60 * MIN + 60 * MIN), at: iso(-DAY) })));
  const listed = (step, o) => ({ ...runObject({ codebase: { id: 'cb1' }, ...o }), current_step_name: step });
  const runs = [
    listed('implement', { id: ID(1), workflow: 'hornbook-task', status: 'running', startedAt: 0, message: 'Backlog task DH-1 (version x): Task 1' }),
    listed('review', { id: ID(2), workflow: 'hornbook-task', status: 'running', startedAt: -60 * MIN, message: 'Backlog task DH-2 (version x): Task 2' }),
    listed('grill-risk', { id: ID(3), workflow: 'hornbook-groom', status: 'running', startedAt: 0, message: 'Backlog task DH-3 (version x): Task 3' }),
    listed('approve', { id: ID(4), workflow: 'hornbook-task', status: 'paused', startedAt: 10 * MIN, message: 'Backlog task DH-4 (version x): Task 4' }),
  ];
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const ctx = { now: T0 + 30 * MIN, ownRuns: async () => ({ runs }) };
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx, projects: [project], read: async () => ({ tasks: [] }), metrics: noMetrics });
  const byTask = Object.fromEntries(rows(section(body, 'ov-running')).map((r) => [text(r[0]), r]));
  const dot = '<span class="live-dot" aria-hidden="true"></span>';
  const clock = (start, shown) => `<time class="ticking" datetime="${iso(start)}">${shown}</time>`;
  // Started 30 minutes ago, usually 60: the dot, the clock and a half-full bar naming the usual time.
  assert.equal(byTask['DH-1'][4], `${dot}implement`, 'a pulsing dot before the step');
  assert.equal(byTask['DH-1'][6], `${clock(0, '30\u00a0min 00\u00a0s')}<span class="ov-usual" title="usual 1 h 00 min"><span class="ov-bar" role="img" aria-label="usual 1 h 00 min"><span style="width:50.0%"></span></span></span>`, 'a counting clock and a half-full bar');
  // Started 90 minutes ago: a full amber bar that says by how much.
  assert.equal(byTask['DH-2'][6], `${clock(-60 * MIN, '1\u00a0h 30\u00a0min')}<span class="ov-usual over" title="usual 1 h 00 min, over usual by 30 min 00 s"><span class="ov-bar" role="img" aria-label="usual 1 h 00 min"><span style="width:100.0%"></span></span><span class="ov-over">over usual by 30\u00a0min 00\u00a0s</span></span>`, 'a full bar, over usual by 30 min');
  assert.match(text(byTask['DH-2'][6]), /over usual by 30\u00a0min 00\u00a0s/);
  assert.match(OVERVIEW_VIEW.style, /^\.ov-usual\.over \.ov-bar>span\{(?:[^}]*;)?background:var\(--warn\)[;}]/m, 'past the usual time the bar is amber');
  // DH-1945: the note's rule is scoped by the bar it follows, so it still reaches the note in every run list.
  assert.match(OVERVIEW_VIEW.style, /^\.ov-bar\+\.ov-over\{(?:[^}]*;)?color:var\(--warn\)[;}]/m, 'the note after the bar is amber');
  // A workflow with no usual time: the dot and the clock, no bar.
  assert.equal(byTask['DH-3'][4], `${dot}grill-risk`);
  assert.equal(byTask['DH-3'][6], clock(0, '30\u00a0min 00\u00a0s'), 'no bar without a usual time');
  // A paused build is not moving: no dot, its clock and bar stay.
  assert.equal(byTask['DH-4'][4], 'approve', 'no dot on a paused build');
  assert.match(byTask['DH-4'][6], /^<time class="ticking"[^>]*>20\u00a0min 00\u00a0s<\/time><span class="ov-usual" [^>]*>.*width:33\.3%/);
});

test('Done, last 24 hours lists the tasks accepted in the report window in the Running now columns, with a count badge', async (t) => {
  const dir = fixture();
  const first = acceptedAt(dir, 'DH-4'), second = acceptedAt(dir, 'DH-5');
  assert.ok(first < second, 'DH-4 was accepted before DH-5');
  // DH-1679: DH-5's first recorded build run started 42 minutes before its acceptance; a groom run that started earlier
  // is no build and does not count. DH-2876: that first build gives Started, so Elapsed is Started to Finished.
  const iso = (ms) => new Date(ms).toISOString();
  const runId = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const FIRST = runId(4), BUILD = runId(5), GROOM = runId(6);
  writeJournal(dir, box('journal'), [
    { run: GROOM, task: 'DH-5', workflow: 'hornbook-groom', verdict: 'passed', startedAt: iso(second - 90 * MIN), completedAt: iso(second - 80 * MIN), at: iso(second - 80 * MIN) },
    { run: FIRST, task: 'DH-5', verdict: 'failed', startedAt: iso(second - 42 * MIN), completedAt: iso(second - 30 * MIN), at: iso(second - 30 * MIN) },
    { run: BUILD, task: 'DH-5', verdict: 'passed', startedAt: iso(second - 20 * MIN), completedAt: iso(second - 10 * MIN), at: iso(second - 10 * MIN) },
  ]);
  // A time in this file's time zone (Europe/Warsaw), as Finished and Started show it.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const two = (n) => String(n).padStart(2, '0');
  const shown = (ms) => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`; };
  // The window opens exactly at DH-5's acceptance, so DH-4 falls outside it.
  const s = await start(t, [{ dir, name: 'shop' }], { now: second + DAY, up: false });
  const landed = section(await read(s.url, '/p/shop/overview'), 'ov-done');
  assert.match(landed, /<h2>Done, last 24 hours <span class="badge">1<\/span><\/h2>/, 'the badge counts the accepted tasks');
  assert.deepEqual(head(landed), COLUMNS, 'Done keeps its own columns');
  assert.deepEqual(rows(landed).map((r) => r.map(text)), [[`Finished ${shown(second)}`, 'DH-5', 'Task 5', 'task', 'accepted', `Started ${shown(second - 42 * MIN)}`, '42 min 00 s']], 'the acceptance, the last build run and how it ended, the first build start and the time between the two');
  assert.equal(timeOf(rows(landed)[0][0]).datetime, iso(second), 'Finished is the acceptance');
  assert.equal(timeOf(rows(landed)[0][5]).datetime, iso(second - 42 * MIN), 'Started is the first build start');
  assert.ok(landed.includes('href="/p/shop/task/DH-5"'));
  assert.ok(rows(landed)[0][3].includes(`href="/p/shop/workflows/run/${BUILD}"`), 'the Workflow cell links the build run');
  const later = await start(t, [{ dir: fixture(), name: 'shop' }], { now: second + 3 * DAY });
  const none = section(await read(later.url, '/p/shop/overview'), 'ov-done');
  assert.match(none, /Nothing done in the last 24 hours/);
  assert.deepEqual(rows(none), []);
});

// DH-2876: Done answers when work was finished: newest first, across projects, with a start that fits the duration.
test('Done lists every project\'s tasks by the time they were finished, newest first, and Started plus Elapsed is Finished', async () => {
  const runId = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const project = (key, done, runs) => {
    const dir = box(`finished-${key}`).root;
    writeJournal(dir, box(`finished-journal-${key}`), runs);
    return { key, name: key, ledger: 'abc', needsYou: [], done: done.map(([id, ago]) => ({ id, outcome: 'accepted', at: iso(-ago * MIN) })), dir };
  };
  const build = (n, task, verdict, from, to) => ({ run: runId(n), task, verdict, startedAt: iso(-from * MIN), completedAt: iso(-to * MIN), at: iso(-to * MIN) });
  const projects = [
    project('shop', [['DH-1', 50], ['DH-2', 10]], [build(1, 'DH-1', 'passed', 90, 60), build(2, 'DH-2', 'failed', 200, 190), build(3, 'DH-2', 'passed', 40, 20)]),
    project('lab', [['DH-1', 30]], [build(4, 'DH-1', 'passed', 45, 35)]),
  ];
  const page = (all) => OVERVIEW_VIEW.route({ project: projects[0], parts: all ? ['overview'] : ['p', 'shop', 'overview'], ctx: { now: T0, ownRuns: noRuns }, projects, read: async () => ({ tasks: [] }), metrics: noMetrics });
  const finished = (html) => section(html, 'ov-done').split('id="failed-attempts"')[0];
  const landed = finished(await page(true));
  assert.deepEqual(head(landed), COLUMNS);
  assert.deepEqual([...landed.matchAll(/<tr data-key="done:([^"]*)"/g)].map((m) => m[1]), ['shop:DH-2', 'lab:DH-1', 'shop:DH-1'], 'newest on top, across projects');
  for (const [i, [ended, started, spent]] of [[-10, -200, '3 h 10 min'], [-30, -45, '15 min 00 s'], [-50, -90, '40 min 00 s']].entries()) {
    const cells = rows(landed)[i];
    assert.deepEqual([timeOf(cells[0]).datetime, timeOf(cells[5]).datetime, text(cells[6])], [iso(ended * MIN), iso(started * MIN), spent], `row ${i + 1}: Started is the first build's start, and Elapsed runs from it to Finished`);
    assert.match(cells[0], /^<span class="ov-label">Finished <\/span><time/, 'a phone, which has no header row, names the date');
    assert.match(cells[5], /^<span class="ov-label">Started <\/span><time/);
  }
  const own = finished(await page(false));
  assert.deepEqual(rows(own).map((r) => text(r[1])), ['DH-2', 'DH-1'], 'a project\'s own page is ordered the same way');
  assert.match(OVERVIEW_VIEW.style, /^\.ov-label\{display:none\}$/m, 'a wide window has the header row and shows no label');
  assert.match(OVERVIEW_VIEW.style, /^@media \(max-width:760px\)\{[^@]*\.ov-label\{display:inline\}/m, 'a phone shows it');
});

// DH-2876: a run a person or agent stopped is no failure; every recorded cancel counts, one without a name too (DH-2908).
test('a run stopped on purpose is counted apart from the failed ones, in grey, and one without a name says so', async () => {
  const dir = box('stopped-apart').root;
  const runId = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const heading = (panel) => /<h2>([\s\S]*?)<\/h2>/.exec(panel)[1];
  const panelOf = async (...stops) => {
    writeJournal(dir, box('stopped-apart-journal'), stops.map((by, i) => ({ run: runId(i + 1), task: `DH-${i + 1}`, verdict: 'blocked', at: iso(-(i + 1) * MIN),
      recordExtra: { problems: ['checks failed'], ...(by !== null && { status: 'cancelled' }) }, ...(by && { rowExtra: { cancelledBy: by } }) })));
    const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
    return section(await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0, ownRuns: noRuns }, projects: [project], read: async () => ({ tasks: [] }), metrics: noMetrics }), 'ov-done');
  };
  const row = (panel, n) => new RegExp(`<tr[^>]*data-key="failed:shop:${runId(n)}"[^>]*>[\\s\\S]*?</tr>`).exec(panel)[0];
  for (const [by, said] of [['human:pat', 'human:pat'], ['name not supplied', 'no name recorded'], ['', 'no name recorded']]) {
    const panel = await panelOf(null, by);
    assert.equal(text(heading(panel)), 'Done, last 24 hours 0 1 open · 1 failed · 1 cancelled', 'what still needs work comes first');
    assert.match(heading(panel), /<span class="badge ov-failed-badge"[^>]*>1 open · 1 failed<\/span>/, 'the red part counts the failed run alone');
    assert.match(row(panel, 1), /sign-failed[\s\S]*Blocked[\s\S]*<strong>Open<\/strong>/);
    assert.match(row(panel, 2), new RegExp(`data-settled[\\s\\S]*<span class="sign sign-stopped">[\\s\\S]*?Cancelled</span></span> · ${said}</td>`));
    assert.doesNotMatch(row(panel, 2), /sign-failed|Blocked/, 'no red sign');
    const only = await panelOf(by);
    assert.equal(text(heading(only)), 'Done, last 24 hours 0 1 cancelled');
    assert.doesNotMatch(heading(only), /ov-failed-badge/, 'nothing in the heading is red');
  }
});

// DH-2898: a count of failed attempts is a call for help only while one is open.
test('the count of failed attempts is red only while one is open, otherwise quiet, and a title under Failed attempts has room on a wide window', async () => {
  const heading = (panel) => /<h2>([\s\S]*?)<\/h2>/.exec(panel)[1];
  const open = heading(await failedPanel('checks failed'));
  assert.match(open, /<span class="badge ov-failed-badge"[^>]*>1 open · 1 failed<\/span>/);
  const settled = heading(await failedPanel('checks failed', 'manual'));
  assert.equal(text(settled), 'Done, last 24 hours 0 1 failed, all settled');
  assert.doesNotMatch(settled, /ov-failed-badge/, 'nothing in the heading is red');
  assert.doesNotMatch(OVERVIEW_VIEW.style, /ov-settled-badge[^{]*\{[^}]*trouble/, 'nor is its own colour');
  assert.match(OVERVIEW_VIEW.style, /^@media \(min-width:1280px\)\{table\.ov-failed-table td\.ov-title\{min-width:18em\}/m);
});

// DH-1388: on a phone each Overview table scrolls sideways in its own box, so a long title never cuts an id.
test('Running now and Done, last 24 hours each put their table in its own sideways-scrolling box', async (t) => {
  const ID = `${'1'.padStart(8, '0')}-0000-4000-8000-${'1'.padStart(12, '0')}`;
  const dir = fixture();
  const now = acceptedAt(dir, 'DH-5') + DAY;
  const runs = [{ run: runObject({ id: ID, workflow: 'hornbook-task', status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, nodeIds: ['implement'] }), events: eventsFor({ implement: { state: 'running' } }) }];
  writeJournal(dir, box('journal'), [{ run: ID, task: 'DH-4' }]);
  const s = await start(t, [{ dir, name: 'shop' }], { now, runs, definitions: [definition('hornbook-task', [['implement']])] });
  const body = await read(s.url, '/p/shop/overview');
  for (const cls of ['ov-running', 'ov-done']) {
    const panel = section(body, cls);
    assert.equal(rows(panel).length, 1, `${cls} has one row`);
    const tables = panel.match(/<table class="ov-table run-list">/g) ?? [];
    const boxed = panel.match(/<div class="ov-scroll"><table class="ov-table run-list">[\s\S]*?<\/table><\/div>/g) ?? [];
    assert.ok(tables.length > 0 && boxed.length === tables.length, `every ${cls} table sits in a div.ov-scroll`);
  }
  assert.match(OVERVIEW_VIEW.style, /^\.ov-scroll\{(?:[^}]*;)?overflow-x:auto[;}]/m, 'the box scrolls sideways');
});

// DH-1837: the other 4 sit hidden in the same table, behind a toggle after it.
test('Done, last 24 hours shows its first 8 rows and folds the other 4 behind a closed "Show 4 more", with a badge of 12', async () => {
  // In-process over a fake report and task read; with no console the Running now panel only notes it.
  const done = Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 1}`, outcome: 'accepted', at: new Date(T0 - i * MIN).toISOString() }));
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done, dir: path.join(TEST_TMP, 'ui-overview-none') };
  const read = async () => ({ tasks: done.map((d) => ({ id: d.id, title: `Title ${d.id}` })) });
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0 }, projects: [project], read, metrics: noMetrics });
  assert.doesNotMatch(body, /href="#failed-attempts"/);
  const landed = section(body, 'ov-done');
  assert.match(landed, /<h2>Done, last 24 hours <span class="badge">12<\/span><\/h2>/, 'the badge counts all 12');
  const [shownRows, hiddenRows] = landed.split('<tbody class="run-rest">');
  assert.deepEqual(rows(shownRows).map((r) => text(r[1])), ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7', 'DH-8'], 'the first 8 rows show');
  assert.match(landed, /<\/table><\/div><details class="fold run-more" data-key="fold:done"><summary>Show 4 more<\/summary><\/details>/, 'a closed Show 4 more toggle');
  assert.deepEqual(rows(hiddenRows).map((r) => text(r[1])), ['DH-9', 'DH-10', 'DH-11', 'DH-12'], 'it hides the other 4');
  assert.ok(!landed.includes('ov-split'), 'no two-column split');
  // DH-1679 (replacing DH-1470's one-line title): a long title wraps in its cell and is never cut off.
  for (const r of rows(landed)) assert.match(r[2], /^Title DH-\d+$/);
  assert.equal((landed.match(/<td class="ov-title run-lead">Title DH-\d+<\/td>/g) ?? []).length, 12, 'every title sits in a wrapping cell');
  assert.match(OVERVIEW_VIEW.style, /^\.ov-title\{(?:[^}]*;)?overflow-wrap:anywhere[;}]/m, 'the cell wraps');
  // DH-1837: short columns keep to one line on a wide window (src/ui-run-row.mjs), never the title; nothing is cut.
  // DH-1836: only the Elapsed cell keeps its duration on one line in the Overview's own style; a title still wraps.
  assert.doesNotMatch(OVERVIEW_VIEW.style, /^\.ov-title\{[^}]*white-space:nowrap|text-overflow/m, 'no cell is cut to one line');
  // DH-1881 (DH-1836-R1): every one-line rule in the Overview's own style is the Elapsed cell's .ov-nowrap.
  assert.deepEqual([...OVERVIEW_VIEW.style.matchAll(/([^{}]+)\{[^{}]*white-space:nowrap/g)].map((m) => m[1].trim()), ['.ov-nowrap'], 'only .ov-nowrap keeps text on one line');
  assert.doesNotMatch(RUN_LIST_STYLE, /text-overflow/, 'no run list cuts text');
  // DH-1679, DH-1694: with no recorded run of the task, Workflow, Started and Elapsed are a dash.
  assert.deepEqual(head(landed), COLUMNS, 'the Started column follows Step');
  for (const r of rows(landed)) assert.deepEqual([r[3], r[4], r[5], r[6]].map(text), ['—', 'accepted', '—', '—']);
  assert.match(rows(landed)[0][5], /title="the run journal records no build run of this task"/, 'the Started dash says why');
});

// DH-1836: a duration is one fact, so Done's Elapsed cell never leaves 's' or 'min' alone on a second line.
test('Done, last 24 hours keeps an Elapsed duration on one line', async () => {
  const dir = box('ov-nowrap').root;
  const ID = `${'7'.padStart(8, '0')}-0000-4000-8000-${'7'.padStart(12, '0')}`;
  writeJournal(dir, box('journal'), [{ run: ID, task: 'DH-1', verdict: 'passed', startedAt: iso(0), completedAt: iso(49 * MIN), at: iso(49 * MIN) }]);
  const done = [{ id: 'DH-1', outcome: 'accepted', at: iso(49 * MIN + 26_000) }];
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done, dir };
  const read = async () => ({ tasks: [{ id: 'DH-1', title: 'Title DH-1' }] });
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0 + 50 * MIN }, projects: [project], read, metrics: noMetrics });
  assert.match(section(body, 'ov-done'), /<td class="ov-nowrap">49 min 26 s<\/td><\/tr>/, 'the Elapsed cell carries the no-wrap class');
  assert.match(OVERVIEW_VIEW.style, /^\.ov-nowrap\{(?:[^}]*;)?white-space:nowrap[;}]/m, 'the class keeps its text on one line');
});

const retryId = '22222222-0000-4000-8000-000000000002';
async function failedPanel(reason, retry, extra = {}, done = [], tasks = []) {
  const dir = box('attempt').root;
  writeJournal(dir, box('attempt-journal'), [
    { run: '11111111-0000-4000-8000-000000000001', task: 'DH-1', verdict: 'failed', at: iso(-2 * MIN), recordExtra: { problems: [reason] }, ...extra },
    ...(retry ? [{ run: retryId, verdict: 'passed', at: iso(-MIN), recordExtra: retry === 'manual' ? { provenance: { task: 'DH-1' } } : {} }] : []),
  ]);
  if (retry === 'adopted') {
    const file = statePath(dir, 'runs.jsonl');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    lines.find(row => row.launch && row.run === retryId).deliveryLaunch = { task: 'DH-1' };
    fs.writeFileSync(file, lines.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done, dir };
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0, ownRuns: noRuns },
    projects: [project], read: async (_, args) => ({ tasks: args[0] === 'list'
      ? tasks.filter(t => t.stage !== 'CLOSED' || args.includes('--all')) : [] }), metrics: noMetrics });
  return section(body, 'ov-done');
}

test('an interrupted refinement stays open until the parent finishes through its parts', async () => {
  const panelFor = stage => failedPanel('interrupted', null, { workflow: 'hornbook-groom', verdict: 'interrupted' }, [], [
    { id: 'DH-1', title: 'Split report', stage, children: ['DH-2', 'DH-3'] },
  ]);
  const open = await panelFor('IMPLEMENTING');
  assert.match(open, /1 open · 1 failed/);
  assert.match(open, /<strong>Open<\/strong>/);

  const done = await panelFor('DONE');
  assert.match(done, /<span class="badge ov-settled-badge"[^>]*>1 failed, all settled<\/span>/);
  assert.match(done, /data-settled[^]*href="\/p\/shop\/task\/DH-1">Task done<\/a>/);
});

test('a closed task settles its blocked build and keeps its title and link', async () => {
  const panel = await failedPanel('blocked', null, { verdict: 'blocked' }, [], [
    { id: 'DH-1', title: 'Retire the old report', stage: 'CLOSED' },
  ]);
  assert.match(panel, /<span class="badge ov-settled-badge"[^>]*>1 failed, all settled<\/span>/);
  assert.match(panel, /data-settled[^]*Retire the old report[^]*href="\/p\/shop\/task\/DH-1">Task closed<\/a>/);
});

test('a failed outcome wraps separately from the workflow and verdict', async () => {
  const panel = await failedPanel('cancelled', null, { verdict: 'blocked', rowExtra: { cancelledBy: 'human:pat' } });
  assert.match(panel, /<td class="ov-outcome"><span class="ov-nowrap"><a [^>]+>task<\/a> <span class="sign sign-stopped">[^]*?Cancelled<\/span><\/span> · human:pat<\/td>/);
  assert.match(OVERVIEW_VIEW.style, /table\.ov-table tr\.ov-failed td\.ov-outcome\{white-space:normal[;}]/);
});

test('only acceptance after a blocked conflict repair settles it without a retry', async () => {
  for (const offset of [null, -3, -2, -1]) {
    const done = offset === null ? [] : [{ id: 'DH-1', at: iso(offset * MIN), outcome: 'accepted' }];
    const panel = await failedPanel('conflict', null, { workflow: 'hornbook-conflict', verdict: 'blocked' }, done);
    if (offset === -1) {
      assert.match(panel, /<span class="badge ov-settled-badge"[^>]*>1 failed, all settled<\/span>/);
      assert.match(panel, /data-settled[^]*href="\/p\/shop\/task\/DH-1">Task done<\/a>/);
    } else {
      assert.match(panel, /1 open · 1 failed/);
      assert.match(panel, /<strong>Open<\/strong>/);
    }
  }
});

test('a short I/O error stays visible, unfolded', async () => {
  const panel = await failedPanel('I/O error');
  assert.ok(panel.includes('<td class="ov-reason">I/O error.</td>'));
});

const folder = '/home/' + 'long-folder/'.repeat(12);
const goneTree = `worktree ${folder}build is gone; surfaces not verified`;
const testName = 'raw HTML is escaped and no external address becomes a fetched resource or a link';
const failedCheck = `check test failed (log: ${folder}test.log): failing test: ${testName}`;
const problem = 'review not started: fast lane check failed; run: checks gate';
const passed = '.183805ms) ✔ notPlain catches each kind (2ms)\n✔ another test (1ms)';
const truncated = 'ession, divided, with the option (0.170837ms) ✔ the scan passes (1ms) ✔ another test';
const scaleTitle = 'a chain too tall for the box at 11/12 is drawn at 11/12 with the selected task centred';
const review = 'review 1: changes, 1 finding(s) GATE FAILED: fast lane stopped by review';
for (const [name, recordExtra, visible, full, files] of [
  ['cancellation', { status: 'cancelled', problems: [goneTree] }, /^Cancelled; who did it was not recorded\.$/, goneTree],
  ['failed test', { failedChecks: [failedCheck] }, new RegExp(testName), failedCheck],
  ['problem after passed checks', { problems: ['gate verify is failed', problem], nodes: { implement: 'failed' },
    nodeErrors: { implement: passed } }, /^A check of the fast lane failed, so the review did not start\.$/, problem],
  ['problem after a truncated test name', { problems: ['gate verify is failed', problem], nodes: { implement: 'failed' },
    nodeErrors: { implement: truncated } }, /^A check of the fast lane failed, so the review did not start\.$/, truncated],
  ['scale in a test title', { failedChecks: [failedCheck.replace(testName, scaleTitle)] }, new RegExp(scaleTitle), scaleTitle],
  ['review defect', { problems: [review] }, /^The review of round 2 found a blocker: Missing validation\.$/, review, {
    'reviews/01.json': { findings: [{ severity: 'blocker', text: 'Old defect' }] },
    'reviews/02.json': { findings: [{ severity: 'should', text: 'Advice' }, { severity: 'blocker', text: 'Missing validation' }] },
  }],
  ['shortened path', { problems: [`could not read ${folder}report.json`] }, /^Could not read report\.json\.$/, folder],
]) {
  test(`failed attempt shows ${name} and keeps the original detail`, async () => {
    const panel = await failedPanel(null, null, { recordExtra, files });
    const fold = panel.match(/<td class="ov-reason"><details><summary>([^<]*)<\/summary><div class="ov-reason-full">([^<]*)<\/div>/);
    assert.ok(fold, panel.match(/<td class="ov-reason">[^]*?<\/td>/)[0]);
    assert.match(fold[1], visible);
    assert.ok(fold[2].includes(full));
  });
}

for (const retry of ['adopted', 'manual']) {
  test(`a later ${retry} pass clears the open attempt`, async () => {
    const panel = await failedPanel('checks failed', retry);
    assert.match(panel, /<span class="badge ov-settled-badge"[^>]*>1 failed, all settled<\/span>/);
    assert.ok(panel.includes(`href="/p/shop/workflows/run/${retryId}">Passed later</a>`));
  });
}

test('the collapsed gate warning identifies the failed check', async () => {
  const panel = await failedPanel('GATE FAILED: run: checks gate: checks key 66eb check limit 9000 s FAIL test (npm run test:quick)');
  const visible = panel.match(/<td class="ov-reason">(?:<details><summary>)?([^<]*)/)[1];
  assert.match(visible, /The check test failed/);
});

test('a passing check before the failure stays in the full gate log without hiding the failed check', async () => {
  const reason = 'GATE FAILED: run: checks gate: checks key 66eb1234567890123456789012345678 check limit 9000 s pass lint (npm run lint) FAIL test (npm run test:quick)';
  const panel = await failedPanel(reason);
  assert.match(panel.match(/<summary>([^<]*)<\/summary>/)[1], /The check test failed/);
  assert.ok(panel.includes(`<div class="ov-reason-full">${reason}</div>`));
});

for (const verdict of ['interrupted', 'blocked']) test(`a supervisor cancellation settles the ${verdict} attempt and names the caller`, async () => {
  const dir = box('cancelled-' + verdict).root;
  writeJournal(dir, box('cancelled-journal-' + verdict), [{ run: 'abcdef01-2345-4789-abcd-ef0123456789', verdict,
    recordExtra: { status: verdict === 'blocked' ? 'cancelled' : 'failed' },
    at: iso(-MIN), rowExtra: { signal: verdict === 'interrupted' ? 'SIGTERM' : undefined, by: 'claude:test', cancelledBy: 'human:pat' } }]);
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0 },
    projects: [project], read: async () => ({ tasks: [] }), metrics: noMetrics });
  const panel = section(body, 'ov-done');
  assert.match(panel, /<h2>Done, last 24 hours <span class="badge">0<\/span> <span class="badge ov-stopped-badge">1 cancelled<\/span><\/h2>/, 'no failed count, nothing red');
  assert.match(panel, /<h3>Cancelled<\/h3>/, 'no list of failed attempts is announced');
  assert.match(panel, /data-settled[^]*<span class="sign sign-stopped">[^]*?Cancelled<\/span><\/span> · human:pat/);
});

// DH-1695: the attempts that ended failed, blocked or interrupted in the last 24 hours, under the finished tasks.
test('Done, last 24 hours lists the failed attempts under the finished tasks: task, title, workflow, step, start and one-line reason, counted apart', async () => {
  const runId = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const LONG = `implement did not finish: ${'the suite kept failing on a shared lock '.repeat(5)}\nsecond line of the reason`;
  const noisy = 'review not started: fast lane check failed; use hb task fast-lane DH-4 --full run:' + ' check passed'.repeat(190);
  const dir = box('failed').root;
  const b = box('failed-journal');
  const iso = (offset) => new Date(T0 + offset).toISOString();
  const run = (n, task, verdict, ago, extra = {}) => ({ run: runId(n), task, verdict, startedAt: iso(-ago - 10 * MIN), completedAt: iso(-ago), at: iso(-ago), ...extra });
  writeJournal(dir, b, [
    run(1, 'DH-1', 'blocked', 60 * MIN, { recordExtra: { problems: ['gate verdict-gate is failed', 'checks failed'], nodes: { implement: 'completed', 'verdict-gate': 'failed' } } }),
    run(2, 'DH-1', 'passed', 30 * MIN),
    run(3, 'DH-2', 'failed', 2 * 60 * MIN, { workflow: 'hornbook-groom', recordExtra: { problems: [LONG], nodes: { draft: 'failed' } } }),
    run(4, 'DH-3', 'interrupted', 3 * 60 * MIN, { recordExtra: { problems: [] }, files: { 'implement-stop.json': { coordinatorItems: ['coordinator: approve the new path'] } } }),
    run(5, 'DH-3', 'blocked', 4 * 60 * MIN, { recordExtra: { problems: [] } }),
    run(7, 'DH-2', 'passed', 10 * MIN),
    run(8, 'DH-4', 'blocked', 5 * 60 * MIN, { recordExtra: { problems: [noisy] } }),
    { run: runId(9), task: 'DH-4' },
    run(6, 'DH-1', 'blocked', DAY + MIN, { recordExtra: { problems: ['too old'] } }),
  ]);
  const done = [{ id: 'DH-1', outcome: 'accepted', at: iso(-10 * MIN) }];
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [{ id: 'DH-2', waitsOn: 'human:po' }],
    agentQueue: [{ id: 'DH-3', waitsOn: 'claude:coord' }], done, dir };
  const ownRuns = async () => ({ runs: [{ id: runId(9), workflow_name: 'hornbook-task', status: 'running', started_at: iso(-MIN) }] });
  const read = async () => ({ tasks: ['DH-1', 'DH-2', 'DH-3'].map((id) => ({ id, title: `Title ${id}` })) });
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0, ownRuns }, projects: [project], read, metrics: noMetrics });
  const all = await OVERVIEW_VIEW.route({ parts: ['overview'], ctx: { now: T0, ownRuns }, projects: [project], read, metrics: noMetrics });
  for (const page of [body, all]) {
    assert.match(page.split('<ul class="ov-cards">')[0], /href="#failed-attempts"[^>]*>3 open failed attempts/);
    assert.equal(cards(page).length, 1);
    assert.equal(page.match(/<strong>Open<\/strong>/g)?.length, 3);
    assert.ok(section(page, 'ov-running').includes(runId(9)));
  }
  const landed = section(body, 'ov-done');
  assert.match(landed, /<h2>Done, last 24 hours <span class="badge">1<\/span> <span class="badge ov-failed-badge" title="3 of the 5 failed attempts are still open">3 open · 5 failed<\/span><\/h2>/, 'the heading counts finished tasks and failed attempts apart');
  assert.deepEqual(rows(landed).map((r) => text(r[1])), ['DH-1'], 'the finished task keeps its own row');
  const at = landed.indexOf('<h3>Failed attempts</h3>');
  assert.ok(at > landed.search(/<tr data-key="done:[^"]*"><td class="run-lead ov-finished">/), 'the failed attempts come under the finished tasks');
  const failed = [...landed.matchAll(/<tr class="ov-failed"[^>]*>((?:<td[^>]*>[\s\S]*?<\/td>)+)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]));
  assert.equal(failed.length, 5, 'every failed row carries the ov-failed class; the passed run and the run older than 24 hours are left out');
  assert.deepEqual(head(landed.slice(at)), ['Task', 'Title', 'Workflow', 'Step', 'Started', 'Reason']);
  const [blocked, groom, stopped, bare, retry] = failed;
  assert.ok(blocked[2].includes(`href="/p/shop/workflows/run/${runId(2)}">Passed later</a>`));
  assert.match(text(groom[2]), /Open · human:po/, 'a different workflow cannot settle the groom');
  assert.match(text(bare[2]), /Open · claude:coord/);
  assert.ok(bare[2].includes(`href="/p/shop/workflows/run/${runId(5)}"`));
  assert.ok(retry[2].includes(`href="/p/shop/workflows/run/${runId(9)}">Running now</a>`));
  assert.match(retry[5], /<summary>A check of the fast lane failed, so the review did not start\.<\/summary>/);
  assert.ok(retry[5].includes(noisy));
  assert.deepEqual([blocked[0], blocked[1], blocked[3], blocked[5]].map(text), ['DH-1', 'Title DH-1', 'verdict-gate', 'The step verdict-gate failed: checks failed.'], 'a blocked build: task, title, the step where it stopped and its first problem that is not a gate summary (DH-1935)');
  assert.ok(blocked[2].includes(`href="/p/shop/workflows/run/${runId(1)}"`) && blocked[2].includes('<span class="sign sign-failed"><span class="sign-icon" aria-hidden="true">✕</span>Blocked</span>'), 'the workflow links the run and names how it ended');
  assert.equal(timeOf(blocked[4]).datetime, iso(-70 * MIN), 'Started is the run start');
  assert.equal(text(groom[2]).startsWith('groom'), true, 'the workflow reads without hornbook- (DH-1837)');
  const fold = /^<details><summary>([^<]*)<\/summary><div class="ov-reason-full">([\s\S]*)<\/div><\/details>$/.exec(groom[5]);
  assert.ok(fold, 'a long reason folds behind its first line');
  assert.ok(fold[1].startsWith('The step implement did not finish: the suite kept failing'));
  assert.ok(fold[1].length <= 260 && / (?:the|suite|kept|failing|on|a|shared|lock)…$/.test(fold[1]) && !fold[1].includes('second line'), 'the summary is one short line that ends after a whole word');
  assert.equal(fold[2], LONG, 'opening it shows the reason in full');
  assert.match(text(stopped[5]), /^The run waits for an answer: approve the new path\./, 'with no problem recorded, the pending coordinator item is the reason');
  assert.equal(text(stopped[3]), '—', 'a record with no failed step shows a dash');
  assert.equal(text(bare[5]), 'No reason was recorded.');
  assert.match(OVERVIEW_VIEW.style, /tr\.ov-failed>td:first-child\{[^}]*var\(--trouble\)/, 'a failed row is marked in the trouble colour of the light and dark palettes');
});

// DH-1935: the reason is the cause the run recorded, not the final gate's summary: the failed step's error, the failed
// check or the outside stop. DH-2878: as one sentence, the one the run's own page opens with.
test('a failed attempt names the failed step, the failed check or the outside stop', async () => {
  const runId = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const dir = box('reasons').root;
  const run = (n, task, verdict, extra = {}) => ({ run: runId(n), task, verdict, startedAt: iso(-n * MIN - 10 * MIN), completedAt: iso(-n * MIN), at: iso(-n * MIN), ...extra });
  const REVIEW = 'review 1: changes, 1 finding(s) GATE FAILED: fast lane stopped by review, check failure or changed revision; use hb task fast-lane DH-1853 --full --as <coordinator-or-po>';
  const gone = 'worktree /tmp/wt is gone; surfaces not verified';
  writeJournal(dir, box('reasons-journal'), [
    // Copies of groom run 9ceeca8a and build run f52d10ef: cancelled, led by the final gate's summary, the step's error in nodeErrors.
    run(1, 'DH-1864', 'blocked', { workflow: 'hornbook-groom', recordExtra: { status: 'cancelled', stopped: null, failedChecks: [],
      problems: ['gate final-gate is failed', gone, 'limit outcome: the run is cancelled, not failed'],
      nodes: { 'refine-cycle-check-r3': 'completed', 'refine-cycle': 'failed', integrity: 'completed', 'final-gate': 'failed' },
      nodeErrors: { 'refine-cycle': "Bash node 'refine-cycle' failed [exit 1] running 'bash': refine-cycle reached its limit of 3 rounds without settling", 'final-gate': "Bash node 'final-gate' failed [exit 1]: no diagnostic output" } } }),
    run(2, 'DH-1853', 'blocked', { recordExtra: { status: 'cancelled', stopped: null, failedChecks: [], problems: ['gate final-gate is failed', gone],
      nodes: { 'review-r1': 'completed', 'save-review-r1': 'failed', 'review-cycle': 'failed', 'final-gate': 'failed' },
      nodeErrors: { 'save-review-r1': `Bash node 'save-review-r1' failed [exit 1]: ${REVIEW}`, 'review-cycle': "Bash node 'review-cycle' failed [exit 1]: [stderr] other text", 'final-gate': "Bash node 'final-gate' failed [exit 1]: [stderr] other text" } } }),
    run(3, 'DH-3', 'blocked', { recordExtra: { problems: ['gate verify is failed', 'checks failed'], nodes: { implement: 'completed', verify: 'failed' },
      nodeErrors: { verify: "Bash node 'verify' failed [exit 1] running 'bash': verify stopped" }, failedChecks: ['check test failed (log: test.log): failing test: x'] } }),
    run(4, 'DH-4', 'interrupted', { recordExtra: { cause: 'archon process exited', signal: 'SIGTERM' }, rowExtra: { by: 'claude:dh-coordinator' } }),
    run(5, 'DH-5', 'blocked', { recordExtra: { problems: ['gate final-gate is failed', 'worktree left'], nodes: { 'final-gate': 'failed' },
      nodeErrors: { 'final-gate': "Bash node 'final-gate' failed [exit 1] running 'bash': no diagnostic output" } } }),
  ]);
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const read = async () => ({ tasks: [] });
  const body = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0 }, projects: [project], read, metrics: noMetrics });
  const failed = [...section(body, 'ov-done').matchAll(/<tr class="ov-failed"[^>]*>((?:<td[^>]*>[\s\S]*?<\/td>)+)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]));
  assert.equal(failed.length, 5);
  const [groom, build, checked, stopped, silent] = failed;
  assert.equal(text(groom[3]), 'refine-cycle', 'the Step column is unchanged');
  assert.equal(text(groom[5]), 'The step refine-cycle failed: refine-cycle reached its limit of 3 rounds without settling.', 'the failed step\'s error, without Archon\'s prefix');
  assert.equal(text(build[3]), 'save-review-r1');
  const fold = /<div class="ov-reason-full">([\s\S]*)<\/div>/.exec(build[5]);
  assert.ok(fold, 'the long review error folds');
  assert.equal(unescape(fold[1]), REVIEW, 'the failed step\'s error in full');
  assert.match(checked[5], /<summary>The check test failed; first failing test: x\.<\/summary>/, 'the failed check comes before the step error');
  assert.match(stopped[5], /<summary>The run was stopped from outside \(SIGTERM\): archon process exited\.<\/summary>/);
  assert.match(stopped[5], /stopped from outside \(SIGTERM\): archon process exited, recorded by claude:dh-coordinator/);
  assert.equal(text(silent[5]), 'The step final-gate failed: worktree left.', 'a step that left no output is no reason, so the next problem is');
});

// ---- DH-1438: the trend, in the Quality and cost section opened by ?quality=1 (DH-1603), from an injected metrics reader---------------------------------------------------

// With the page clock T0 on 2026-12-01, the three weekly reads are those of the Metrics view (TREND in test/ui-metrics.test.mjs).
const WEEKLY = [['--since', '2026-11-25', '--until', '2026-12-02'], ['--since', '2026-11-11', '--until', '2026-11-18'], ['--since', '2026-10-28', '--until', '2026-11-04']];
const COHORT = 'hornbook-task.review=claude/claude-opus-5-5 high';
const TITLE = 'Builds · claude-opus-5-5 high';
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
// DH-1470: a read in progress shows a placeholder element (class `ov-wait`) with loading text.
const waiting = (html) => /class="[^"]*\bov-wait\b/.test(html);
// Requests the address until `done(body)` holds.
async function settle(url, rel, done = (b) => !waiting(b)) {
  for (let i = 0; i < 300; i++) {
    const body = await read(url, rel);
    if (done(body)) return body;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${rel} never settled`);
}
const blocks = (body) => Object.fromEntries(section(body, 'ov-quality').split('<div class="ov-trend"><h4>').slice(1).map((b) => [b.slice(0, b.indexOf('</h4>')), b]));
const figure = (block, label) => {
  const at = block.indexOf(`<span class="label">${label}</span>`);
  assert.ok(at >= 0, `the ${label} figure`);
  const html = block.slice(at, block.indexOf('</figure>', at));
  return { points: [...html.matchAll(/<circle class="trend-point" data-week="(\d)" data-value="([^"]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]), finding: /<figcaption class="trend-finding">([\s\S]*?)<\/figcaption>/.exec(html)?.[1] ?? '' };
};

test('Trend, last six weeks: one project shows its cohort and the Median lead time and First-pass build rate lines with their direction', async (t) => {
  const weeks = [1, 2, null, 4, 5, 6].map((h, i) => (h === null ? {} : { lead: h * HOUR, pass: 0.9 - i / 10 }));
  const reader = stubReader({ shop: weeks });
  const s = await start(t, [{ dir: fixture(), name: 'shop' }], { metrics: reader.read });
  const body = await settle(s.url, '/p/shop/overview?quality=1');
  assert.ok(body.indexOf('<section class="panel ov-done"') < body.indexOf('<section class="panel ov-quality"'), 'Quality and cost follows Done, last 24 hours');
  assert.match(section(body, 'ov-quality'), /<h2>Quality and cost<\/h2>[\s\S]*<h3>Trend, last six weeks<\/h3>/);
  const shop = blocks(body).shop;
  assert.ok(shop, 'a block names the project');
  assert.ok(shop.includes(`<p class="ov-trend-cohort">${TITLE}</p>`), 'the block names the cohort the Metrics dashboard opens on');
  const time = figure(shop, 'Median lead time'), rate = figure(shop, 'First-pass build rate');
  assert.deepEqual(time.points, [[0, HOUR], [1, 2 * HOUR], [3, 4 * HOUR], [4, 5 * HOUR], [5, 6 * HOUR]], 'one point per week with a value; the week with no row is a gap');
  assert.match(time.finding, /^Six weeks: higher \(\+500%\)/, 'lead time went up from first to last');
  assert.equal(rate.points.length, 5);
  assert.match(rate.finding, /^Six weeks: lower /, 'the pass rate went down');
  assert.ok(!body.includes('http-equiv="refresh"'), 'nothing is pending');
});

test('Trend, last six weeks over All projects: each project its own block, and the reads are shared with the Metrics view', async (t) => {
  const reader = stubReader({ shop: lead([1, 1, 1, 1, 1, 1]), lab: lead([3, 3, 3, 3, 3, 2]) });
  const s = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }], { metrics: reader.read });
  const four = (key) => [[], ...WEEKLY].map((args) => reader.calls.filter((c) => c.key === key && same(c.args, args)));
  // DH-1571: the page start reads nothing; the Overview's requests read the default and weekly reports.
  for (const key of ['shop', 'lab']) assert.deepEqual(four(key).map((c) => c.length), [0, 0, 0, 0], `${key}: the page start made no read`);
  const body = await settle(s.url, '/overview?quality=1');
  const found = blocks(body);
  assert.deepEqual(Object.keys(found).sort(), ['lab', 'shop'], 'two blocks');
  assert.match(figure(found.shop, 'Median lead time').finding, /^Six weeks: same/);
  assert.deepEqual(figure(found.shop, 'Median lead time').points.map(([, v]) => v), Array(6).fill(HOUR), "shop's own values");
  assert.match(figure(found.lab, 'Median lead time').finding, /^Six weeks: lower/);
  assert.deepEqual(figure(found.lab, 'Median lead time').points.map(([, v]) => v), [3, 3, 3, 3, 3, 2].map((h) => h * HOUR), "lab's own values");
  for (const key of ['shop', 'lab']) assert.deepEqual(four(key).map((c) => c.length), [1, 1, 1, 1], `${key}: the Overview made each read once`);
  await settle(s.url, '/overview?quality=1');
  await read(s.url, '/p/shop/metrics');
  await read(s.url, '/p/lab/metrics');
  for (const key of ['shop', 'lab']) assert.deepEqual(four(key).map((c) => c.length), [1, 1, 1, 1], `${key}: a second Overview and the Metrics view add no read`);
});

test('Trend, last six weeks: a pending weekly read shows a placeholder, a failed one a gap and a note, and the other panels and projects are untouched', async (t) => {
  let release;
  const held = new Promise((r) => { release = r; });
  const hold = (key, k) => { if (key !== 'shop') return null; if (k === 1) throw new Error('ledger-unreadable-marker'); return k === 2 ? held : null; };
  const reader = stubReader({ shop: lead([1, 2, 3, 4, 5, 6]), lab: lead([2, 2, 2, 2, 2, 2]) }, { hold });
  const dirs = [fixture(), fixture()];
  const s = await start(t, [{ dir: dirs[0], name: 'shop' }, { dir: dirs[1], name: 'lab' }], { metrics: reader.read });
  // DH-1571: the page runs one read at a time, so lab is read first; a held shop read would hold any lab read behind it.
  await settle(s.url, '/p/lab/overview?quality=1');
  const body = await settle(s.url, '/overview?quality=1', (b) => b.includes('ledger-unreadable-marker') && !waiting(blocks(b).lab));
  const { shop, lab } = blocks(body);
  assert.ok(waiting(shop) && !shop.includes('<figure'), 'the pending weeks hold a placeholder in place of the lines');
  assert.match(shop, /<span class="gap">missing<\/span> The trend for the weeks Nov 4 to Nov 17: hb metrics could not be read: ledger-unreadable-marker/, 'a note names the failed read');
  assert.ok(shop.includes('<meta http-equiv="refresh" content="5">') && !body.includes('is being read'), 'the refresh tag, and no sentence');
  assert.equal(figure(lab, 'Median lead time').points.length, 6, "the second project's block is drawn");
  release();
  const drawn = blocks(await settle(s.url, '/overview?quality=1', (b) => blocks(b).shop.includes('ledger-unreadable-marker') && blocks(b).shop.includes('trend-line'))).shop;
  assert.deepEqual(figure(drawn, 'Median lead time').points, [[0, HOUR], [1, 2 * HOUR], [4, 5 * HOUR], [5, 6 * HOUR]], 'no point for the two failed weeks, never a zero');
  const plain = await start(t, [{ dir: dirs[0], name: 'shop' }, { dir: dirs[1], name: 'lab' }]);
  const without = await read(plain.url, '/overview');
  for (const cls of ['ov-needs', 'ov-running', 'ov-done']) assert.equal(section(body, cls), section(without, cls), `${cls} renders as in a page with no trend`);
});

test('Trend, last six weeks: a default report with no cohort that ran gives one line, one still pending a placeholder; no figure and no weekly read of its own', async (t) => {
  const hold = (key, k) => (key === 'lab' && k < 0 ? new Promise(() => {}) : null);
  const reader = stubReader({}, { hold, cohort: () => false });
  const s = await start(t, [{ dir: fixture(), name: 'shop' }, { dir: fixture(), name: 'lab' }], { metrics: reader.read });
  assert.equal(reader.calls.length, 0, 'the page start makes no read');
  const body = await settle(s.url, '/overview?quality=1', (b) => blocks(b).shop.includes('No model cohort ran'));
  const { shop, lab } = blocks(body);
  for (const [key, block] of [['shop', shop], ['lab', lab]]) assert.ok(!block.includes('<figure') && !block.includes('ov-trend-cohort'), `${key}: no figure`);
  assert.equal((shop.match(/<p class="trend-note">/g) ?? []).length, 1, 'shop: one explanatory line');
  assert.match(shop, /No model cohort ran in the last 7 days/);
  assert.ok(!shop.includes('http-equiv="refresh"') && !waiting(shop), 'no cohort is final, not pending');
  assert.ok(lab.includes('<meta http-equiv="refresh" content="5">') && waiting(lab), 'the pending default shows a placeholder and carries the refresh tag');
  assert.ok(!lab.includes('trend-note') && !body.includes('is being read'), 'and no sentence');
  await read(s.url, '/overview?quality=1');
  assert.deepEqual(reader.calls.map((c) => [c.key, c.args]), [['shop', []], ['lab', []]], 'each default report is read once, and no weekly read is made without a cohort');
});

// ---- DH-1470, DH-1603: the summary table, Quality and cost, one-line empty panels and the read placeholder, in-process -

// A project over a fake report (`needsYou`, `done`), a kept task list titling the landed tasks and Archon's run list
// answering `runs`; `render(all, others, query)` draws its Overview (`all`: All projects over `others` too).
const RUNS = new WeakMap();
function inProcess(key, { needsYou = [], done = [], runs = [], metrics = noMetrics } = {}) {
  const project = { key, name: key, ledger: 'abc', needsYou, done, dir: path.join(TEST_TMP, 'ui-overview-none') };
  RUNS.set(project, runs);
  const read = async () => ({ tasks: done.map((d) => ({ ...d, title: `Title ${d.id}` })) });
  const ctx = { now: T0, ownRuns: async (p) => ({ runs: RUNS.get(p) ?? [] }) };
  const render = (all = false, others = [], query = '') => OVERVIEW_VIEW.route({ project, parts: all ? ['overview'] : ['p', key, 'overview'], query: new URLSearchParams(query), ctx, projects: [project, ...others], read, metrics });
  return { project, render };
}
// Renders until `done(body)` holds; the fake reads settle within a turn of the event loop.
async function settleView(render, done = (b) => !waiting(b)) {
  for (let i = 0; i < 50; i++) {
    const body = await render();
    if (done(body)) return body;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('the Overview never settled');
}
// A 7-day report whose cohort has `pass` as its first-pass build rate and `usd` as its cost per task.
const headlineReport = (pass, usd) => { const r = report({ lead: HOUR, pass }); r.projects[0].current.headline[COHORT].usdPerTask = { value: usd, sampleSize: 3 }; return r; };
// A metrics reader: the default read answers `headlineReport`, a weekly one a week with a lead time; `hold(k)` as in stubReader.
const headlineReader = (pass, usd, hold = () => null) => async (project, args) => {
  const k = WEEKLY.findIndex((a) => same(a, args));
  await hold(k);
  return k >= 0 ? report({ lead: HOUR, pass }, { lead: HOUR, pass }) : headlineReport(pass, usd);
};
// The value cells of a table's rows as [href, value]; the first cell (the project) as its text.
const valueRows = (html) => rows(html).map((r) => [text(r[0]), ...r.slice(1).map((c) => [/href="([^"]*)"/.exec(c)?.[1], /^<a [^>]*>([\s\S]*?)<\/a>$/.exec(c)?.[1]])]);
const summaryOf = (body) => { const m = /<table class="ov-table ov-summary">([\s\S]*?)<\/table>/.exec(body); assert.ok(m, 'the summary table'); return valueRows(m[1]); };
const qualityOf = (body) => { const m = /<table class="ov-table ov-quality-table run-list">([\s\S]*?)<\/table>/.exec(body); assert.ok(m, 'the rate and cost table'); return valueRows(m[1]); };

test('a summary row per project (waiting, running, paused, done) linking its views, and with ?quality=1 its rate and cost linking Metrics', async () => {
  const run = { ...runObject({ id: 'run-1', workflow: 'hornbook-task', status: 'running', codebase: { id: 'cb1' }, message: 'Backlog task DH-1 (version x): Task 1' }), current_step_name: 'implement' };
  const shop = inProcess('shop', {
    needsYou: [{ id: 'DH-1', outcome: 'Acceptance' }, { id: 'DH-2', outcome: 'PO approval' }],
    done: [{ id: 'DH-3' }, { id: 'DH-4' }, { id: 'DH-5' }], runs: [run], metrics: headlineReader(0.75, 4.2),
  });
  const body = await shop.render(true);
  assert.deepEqual(summaryOf(body), [['shop', ['/p/shop/tasks', '2'], ['/p/shop/workflows', '1 run'], ['/p/shop/workflows', '0'], ['/p/shop/overview#done', '3']]]);
  assert.match(await shop.render(false), /<section class="panel ov-done" id="done">/, "the done figure links the list on the project's own page");
  const open = await settleView(() => shop.render(false, [], 'quality=1'));
  assert.deepEqual(qualityOf(open), [['shop', ['/p/shop/metrics', '75%'], ['/p/shop/metrics', '$4.20']]]);
  // All projects: one row per project, with its own rate and cost.
  const lab = inProcess('lab', { metrics: headlineReader(0.5, 1) });
  await settleView(() => lab.render(false, [], 'quality=1'));
  const all = await settleView(() => shop.render(true, [lab.project], 'quality=1'));
  assert.deepEqual(summaryOf(all).map((r) => r[0]), ['shop', 'lab'], 'one row per project');
  assert.deepEqual(summaryOf(all)[1].slice(1).map((c) => c[1]), ['0', '0 runs', '0', '0'], "lab's own counts");
  assert.equal(summaryOf(all)[1][1][0], '/p/lab/tasks', "lab's values link its own views");
  assert.deepEqual(qualityOf(all)[1], ['lab', ['/p/lab/metrics', '50%'], ['/p/lab/metrics', '$1.00']], "lab's own rate and cost");
});

test('the first screen links only open attempts in this scope and identifies partial counts', async () => {
  const shop = { key: 'shop', name: 'shop', dir: box('shop').root, needsYou: [], done: [] };
  const cafe = { ...shop, key: 'cafe', name: 'cafe', dir: box('cafe').root };
  const journal = box('attempts');
  const fail = n => ({ run: String(n).padStart(8, '0') + '-0000-4000-8000-000000000001', task: 'T-' + n, verdict: 'failed', at: iso(-MIN) });
  writeJournal(shop.dir, journal, [fail(1), fail(2)]);
  writeJournal(cafe.dir, journal, [fail(3)]);
  const page = (all, projects, ownRuns = noRuns) => OVERVIEW_VIEW.route({
    project: shop, projects, parts: all ? ['overview'] : ['p', 'shop', 'overview'], ctx: { now: T0, ownRuns },
    read: async () => ({ tasks: [{ id: 'T-2', stage: 'DONE' }] }), metrics: noMetrics,
  });
  for (const all of [false, true]) {
    const body = await page(all, [shop, cafe]);
    assert.doesNotMatch(body, /available rows only/);
    const n = all ? 2 : 1;
    assert.equal(body.match(/<strong>Open<\/strong>/g)?.length, n);
    assert.ok(body.split('class="stage-strip"')[0].includes('href="#failed-attempts"'));
    assert.ok(body.includes(n + ' open failed attempt' + (all ? 's' : '')));
    assert.match(body, /id="failed-attempts"[^>]*><h3>Failed attempts<\/h3>/);
    const partial = await page(all, [shop, { ...cafe, error: 'offline' }], async () => ({ error: 'missing runs' }));
    assert.match(partial, /1 open failed attempt[^<]*available/);
    assert.match(partial, /missing runs/);
    if (all) assert.match(partial, /cafe cannot be read/);
  }
  const broken = { ...cafe, dir: box('broken-journal').root };
  fs.mkdirSync(statePath(broken.dir, 'runs.jsonl'), { recursive: true });
  assert.match(await page(true, [shop, broken]), /1 open failed attempt[^<]*available rows only/);
  fs.appendFileSync(statePath(shop.dir, 'runs.jsonl'), '{invalid}\n');
  assert.match(await page(false, [shop]), /1 open failed attempt[^<]*available rows only/);
  assert.match(await page(true, [shop, cafe]), /2 open failed attempts[^<]*available rows only/);
  writeJournal(shop.dir, journal, [fail(2)]);
  for (const all of [false, true]) assert.doesNotMatch(await page(all, [shop]), /href="#failed-attempts"/);
});

// DH-1887: a quiet Overview says so in one line in Needs you's place, holding both anchors the top bar's counters link.
test('with nothing waiting and nothing running, one line says so as the first panel and no Running now panel is drawn', async () => {
  const shop = inProcess('shop');
  for (const all of [false, true]) {
    const body = await settleView(() => shop.render(all), () => true);
    assert.doesNotMatch(body, /href="#failed-attempts"/);
    // DH-1846: no lead, so the first section follows the title and its "?".
    const first = /<h1>Overview<\/h1><a class="how-link"[^>]*>\?<\/a>\s*(<section[^>]*>[\s\S]*?<\/section>)/.exec(body)?.[1];
    assert.equal(first, '<section class="panel ov-needs" id="needs-you"><div class="ov-line" id="running-now"><h2>Nothing needs you and nothing is running.</h2><a class="how-link" href="/p/shop/manual/overview#needs-you" aria-label="How this works: needs you" title="How this works: needs you">?</a></div></section>', `${all ? 'All projects' : 'the project page'}: the one line first after the title`);
    assert.ok(!body.includes('ov-running') && body.split('id="running-now"').length === 2, 'no Running now panel, one running-now anchor');
  }
  assert.match(OVERVIEW_VIEW.style, /^\.ov-line\{(?:[^}]*;)?display:flex[;}]/m, 'the heading and its link sit side by side');
});

test('with a run listed and nothing waiting, Needs you is its own one line and Running now keeps its table', async () => {
  const run = { ...runObject({ id: 'run-1', workflow: 'hornbook-task', status: 'running', codebase: { id: 'cb1' }, message: 'Backlog task DH-1 (version x): Task 1' }), current_step_name: 'implement' };
  const body = await settleView(() => inProcess('shop', { runs: [run] }).render(), () => true);
  const needs = section(body, 'ov-needs');
  assert.match(needs, /^<div class="ov-line"><h2>Needs you<\/h2><a class="how-link" [^>]*>\?<\/a><span class="ov-none">Nothing needs you\.<\/span><\/div>$/, 'Needs you: one line');
  const running = section(body, 'ov-running');
  assert.match(running, /^<h2>Running now<\/h2>/, 'Running now keeps its panel');
  assert.deepEqual(head(running), RUNNING, 'with its table');
  assert.ok(running.includes('href="/p/shop/task/DH-1"'), 'listing the run');
  assert.ok(!body.includes('nothing is running'), 'no quiet line');
});

test('Quality and cost keeps the measured line box while loading and on failure', async () => {
  const shop = inProcess('shop', { metrics: headlineReader(0, 0) });
  const render = () => shop.render(false, [], 'quality=1');
  const pending = await render();
  const measured = await settleView(render);
  const lab = inProcess('lab', { metrics: async () => { throw new Error('read failed'); } });
  const failed = await settleView(() => lab.render(false, [], 'quality=1'));

  // Apply the measured font directly to both elements so the shared .gap size cannot win.
  const rule = /^table\.ov-quality-table td\.ov-num>:is\(a,span\)\{([^}]*)\}/m.exec(OVERVIEW_VIEW.style)?.[1] ?? '';
  assert.match(rule, /(?:^|;)font-size:var\(--text-lg\)(?:;|$)/);
  assert.match(rule, /(?:^|;)line-height:inherit(?:;|$)/);
  assert.doesNotMatch(OVERVIEW_VIEW.style, /^\.ov-value\.ov-wait\{[^}]*(?:height|vertical-align):/m);
  for (const [body, element] of [[pending, 'span class="ov-value ov-wait"'], [failed, 'span class="gap"'], [measured, 'a href="/p/shop/metrics"']]) {
    const table = section(body, 'ov-quality').split('</table>')[0];
    assert.ok(table.includes('<table class="ov-table ov-quality-table run-list">'));
    assert.equal(table.split(`<td class="ov-num"><${element}`).length - 1, 2, element);
  }
});

test('with ?quality=1, while the 7-day report or the weekly reads are pending, the trend and the rate and cost show a placeholder, then the chart', async () => {
  let releaseDefault, releaseWeeks;
  const defaultHeld = new Promise((r) => { releaseDefault = r; });
  const weeksHeld = new Promise((r) => { releaseWeeks = r; });
  const shop = inProcess('shop', { metrics: headlineReader(0.75, 4.2, (k) => (k < 0 ? defaultHeld : weeksHeld)) });
  const rate = (body) => rows(section(body, 'ov-quality'))[0].slice(1);
  const wait = '<span class="ov-value ov-wait" aria-busy="true">Loading…</span>';
  const render = () => shop.render(false, [], 'quality=1');
  for (const [name, settled] of [['the 7-day report', () => releaseDefault()], ['the weekly reads', () => releaseWeeks()]]) {
    const body = await render();
    const trend = section(body, 'ov-quality').slice(section(body, 'ov-quality').indexOf('Trend, last six weeks'));
    assert.match(trend, /class="ov-trend-wait ov-wait"[^>]*>Loading…<\/div>/);
    assert.ok(waiting(trend), `${name}: the trend holds a placeholder`);
    assert.ok(!trend.includes('trend-line') && !body.includes('is being read'), `${name}: no chart and no sentence`);
    assert.ok(body.includes('<meta http-equiv="refresh" content="5">'), `${name}: the page refreshes itself`);
    if (name === 'the 7-day report') assert.deepEqual(rate(body), [wait, wait], 'the rate and cost hold a placeholder');
    else assert.deepEqual(qualityOf(body)[0].slice(1).map((f) => f[1]), ['75%', '$4.20'], 'the figures show once the 7-day report is read');
    settled();
    await settleView(render, (b) => (name === 'the 7-day report' ? !rate(b).some((f) => waiting(f)) : !waiting(b)));
  }
  const body = await render();
  assert.ok(!waiting(body), 'no placeholder once read');
  assert.match(section(body, 'ov-quality'), /<svg class="trend-line"/, 'the trend block holds the chart');
  assert.match(OVERVIEW_VIEW.style, /^\.ov-trend-wait\{(?:[^}]*;)?height:\d+px[;}]/m, 'the placeholder has the chart block\'s height');
});

test('Quality and cost shows No builds without links for a quiet week', async () => {
  const shop = inProcess('shop', { metrics: stubReader({}, { cohort: () => false }).read });
  const body = await settleView(() => shop.render(false, [], 'quality=1'));
  const cells = rows(section(body, 'ov-quality'))[0].slice(1);
  assert.deepEqual(cells.map(text), ['No builds', 'No builds']);
  assert.doesNotMatch(cells.join(''), /<a\b/);
});

for (const [scenario, value, workflow, cohort, expected] of [
  ['only prior builds left task rows', 0, null, 'none', 'No builds'],
  ['only grooming ran', 1, 'hornbook-groom', 'hornbook-groom.draft=claude/claude-opus-5-5 high', 'No builds'],
  ['a build ran with an unknown model', 1, 'hornbook-task', 'unknown', 'Cannot read'],
  ['run coverage is unavailable', null, null, 'none', 'Cannot read'],
]) {
  test(`Quality and cost when ${scenario}`, async () => {
    const data = report(null, { pass: 1 });
    const p = data.projects[0];
    const count = { ...metricRow('runs.count', value), cohort, sampleSize: value ?? 0, sourceCoverage: value === null ? 'unavailable' : 'complete' };
    p.current.rows.push(count);
    if (workflow) p.current.rows.push({ ...count, dimensions: { workflow } });
    if (workflow === 'hornbook-groom') {
      p.cohorts.push({ key: cohort, workflow, steps: [] });
      p.current.headline[cohort] = { usdPerTask: { value: 2, sampleSize: 1 } };
    }
    if (count.value === 0) p.current.rows.push({ ...metricRow('flow.lead_time', null), size: 'S' });
    const shop = inProcess('shop', { metrics: async (_, args) => args.length ? report(null) : data });
    const body = await settleView(() => shop.render(false, [], 'quality=1'));
    const cells = rows(section(body, 'ov-quality'))[0].slice(1);
    assert.deepEqual(cells.map(text), [expected, expected]);
    assert.doesNotMatch(cells.join(''), /<a\b/);
  });
}

test('Quality and cost reads only on opening and names measured zeros separately from failed reads', async () => {
  let reads = 0;
  const shop = inProcess('shop', { metrics: headlineReader(0, 0, () => { reads++; }) });
  await shop.render();
  assert.equal(reads, 0);
  const open = async (view) => section(await settleView(() => view.render(false, [], 'quality=1')), 'ov-quality');
  const zero = await open(shop);
  assert.deepEqual(valueRows(zero), [['shop', ['/p/shop/metrics', '0%'], ['/p/shop/metrics', '$0.00']]]);
  assert.match(zero, /aria-label="[^"]*First-pass build rate[^"]*0%">0%<\/a>/);
  assert.match(zero, /aria-label="[^"]*Cost per task[^"]*\$0.00">\$0.00<\/a>/);
  const failed = await open(inProcess('lab', { metrics: async () => { throw new Error('read failed'); } }));
  assert.doesNotMatch(rows(failed)[0].slice(1).join(''), /<a\b/);
  assert.deepEqual(rows(failed)[0].slice(1).map(text), ['Cannot read', 'Cannot read']);
});

// DH-1523: an unreadable run list is an unknown count, never `0 running`; a readable empty list is still 0.
test('when Archon\'s run list cannot be read, Running and Paused show the unknown placeholder, not 0', async () => {
  const shop = inProcess('shop');
  const runCells = (body) => summaryOf(body)[0].slice(2, 4);
  assert.deepEqual(runCells(await shop.render(true)), [['/p/shop/workflows', '0 runs'], ['/p/shop/workflows', '0']], 'a readable empty list is 0 runs and 0 paused');
  const ctx = { now: T0, ownRuns: async () => ({ error: 'archon: connection refused' }) };
  const body = await OVERVIEW_VIEW.route({ project: shop.project, parts: ['overview'], ctx, projects: [shop.project], read: async () => ({ tasks: [] }), metrics: noMetrics });
  const missing = '<span class="gap">missing</span>';
  assert.deepEqual(runCells(body), [['/p/shop/workflows', missing + ' runs'], ['/p/shop/workflows', missing]], 'the unknown placeholder the rate and cost use, never 0');
  assert.ok(section(body, 'ov-running').includes('shop: Archon&#39;s run list is unavailable (archon: connection refused)'), 'the reason stays in the Running now note');
});

test('All projects counts an open landing in Running and keeps each count with its word', async () => {
  const shop = inProcess('shop');
  shop.project.dir = fs.mkdtempSync(path.join(TEST_TMP, 'overview-lane-'));
  writeJson(statePath(shop.project.dir, 'integration/lane', 'current.json'), {
    id: 'lane-1', integration: 'main', at: iso(T0), steps: [{ task: 'DH-1', merge: 'a1' }],
  });
  const runningCell = async () => summaryOf(await shop.render(true))[0][2];
  const [href, empty] = await runningCell();
  assert.deepEqual([href, text(empty)], ['/p/shop/workflows', '0 runs · 1 landing']);

  RUNS.set(shop.project, [runObject({ id: 'run-1', workflow: 'hornbook-task', status: 'running', codebase: { id: 'cb1' } })]);
  assert.equal((await runningCell())[1], '<span class="ov-nowrap">1 run</span> · <span class="ov-nowrap">1 landing</span>');
  assert.match(OVERVIEW_VIEW.style, /\.ov-nowrap\{white-space:nowrap\}/);
});

test('All projects separates runs and landings in the header and each Running cell', async () => {
  const run = (n) => runObject({ id: `run-${n}`, workflow: 'hornbook-task', status: 'running', codebase: { id: 'cb1' }, message: `Backlog task DH-${n} (version x): Task ${n}` });
  const shop = inProcess('shop', { runs: [1, 2, 3].map(run) });
  const lab = inProcess('lab', { runs: [run(6)] });
  shop.project.dir = fs.mkdtempSync(path.join(TEST_TMP, 'overview-lane-'));
  const steps = [2, 3, 4, 5].map((n) => ({ task: `DH-${n}`, merge: `a${n}` }));
  writeJson(statePath(shop.project.dir, 'integration/lane', 'current.json'), { id: 'lane-1', steps });
  const projects = [shop.project, lab.project];
  const running = await runningCount(projects, async (p) => ({ runs: RUNS.get(p) }));
  const html = shell(projects, shop.project, 'overview', '', { views: [], pagePort: 1, all: true, running });
  assert.deepEqual([/<span class="counter running">(.*?)<\/span><\/a>/.exec(html)[1].replace(/<[^>]+>/g, ''),
    ...summaryOf(await shop.render(true, [lab.project])).map((r) => text(r[2][1]))], ['4 runs · 1 landing', '3 runs · 1 landing', '1 run']);
});
