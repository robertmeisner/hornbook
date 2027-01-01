// DH-1469: the hb ui reader of a project's runs in progress from Archon's run list (the list `hb report` reads), so the
// page shows them with no console running. The list is injected and the clock is fixed: no Archon, network or timers
// beyond one lowered bound. DH-1693's cases at the end run a stand-in Archon with two fixture homes instead.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { T0, box, runObject, writeJournal } from './ui-workflow-helpers.mjs';
import * as own from '../src/ui-own-runs.mjs';
import { ownRunsReader } from '../src/ui-own-runs.mjs';
import { shell } from '../src/ui-shell.mjs';
import * as runCancel from '../src/run-cancel.mjs';
import * as runListings from '../src/run-listings.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { writeJson } from '../src/util.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { readJournal, runHref } from '../src/ui-workflows.mjs';
import { homeRuns, homesShim, setEnv } from './archon-homes-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { whenReady } from '../components/backlog/lib/process-tree.mjs';
import { sealRelease } from './release-fixture.mjs';

const archon = { ...runCancel, ...runListings };

const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const cb = { id: 'cb1' };

// A plain folder is its own checkout (no .git); `launched` writes its run journal's launch rows.
function project(launched = []) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'own-runs-'));
  if (launched.length) writeJournal(dir, box('own-runs-journal'), launched.map((run) => ({ run, task: 'DH-1' })));
  return { dir, key: 'shop', name: 'shop' };
}
// One more line in the project's run journal, as hb writes when a run starts, stops or ends.
const journalLine = (p, row = { run: ID(9) }) => { fs.mkdirSync(path.dirname(statePath(p.dir, 'runs.jsonl')), { recursive: true }); fs.appendFileSync(statePath(p.dir, 'runs.jsonl'), `${JSON.stringify(row)}\n`); };
const at = (dir, id, status, startedAt = 0, extra = {}) => runObject({ id, status, origin: dir, codebase: cb, startedAt, ...extra });

test('the reader keeps the runs in progress of this checkout, paused ones included, newest start first', async () => {
  const p = project([ID(6)]);
  const temp = path.join(TEST_TMP, 'hb-workflow-source-abc');
  const runs = [
    at(p.dir, ID(1), 'running', 0),
    at(p.dir, ID(2), 'queued', 2),
    at(p.dir, ID(3), 'paused', 4),
    at(p.dir, ID(4), 'completed', 6),
    at(p.dir, ID(5), 'failed', 8),
    at(path.join(TEST_TMP, 'another-checkout'), ID(7), 'running', 10),
    at(temp, ID(6), 'pending', 12),
    at(temp, ID(8), 'running', 14),
    at(undefined, ID(9), 'running', 16),
  ];
  const read = ownRunsReader({ list: async () => ({ runs }), now: () => T0 });
  const got = await read(p);
  assert.equal(got.error, undefined);
  assert.deepEqual(got.runs.map((x) => [x.id, x.status]), [[ID(6), 'pending'], [ID(3), 'paused'], [ID(2), 'queued'], [ID(1), 'running']],
    'settled runs, another checkout, an unlaunched temporary source and a run with no origin are left out');
});

test('a list that cannot be read is an error, not a count, and is asked again on the next load', async () => {
  const p = project();
  let calls = 0;
  const answers = [() => { throw new Error('archon exited 1'); }, () => ({ total: 0 }), () => ({ runs: [at(p.dir, ID(1), 'running')] })];
  const read = ownRunsReader({ list: async () => answers[calls++](), now: () => T0 });
  assert.deepEqual(await read(p), { error: 'archon exited 1' });
  assert.deepEqual(await read(p), { error: "Archon's run list is unreadable" });
  assert.deepEqual((await read(p)).runs.map((x) => x.id), [ID(1)]);
  assert.equal(calls, 3, 'a failed read is never reused');
});

test('one read serves 15 seconds; a list slower than the bound is an error now and its late answer serves the next load', async () => {
  const p = project();
  let clock = T0, calls = 0, answer;
  const list = () => { calls++; return new Promise((resolve) => { answer = resolve; }); };
  const read = ownRunsReader({ list, now: () => clock, timeoutMs: 20 });
  const first = await read(p);
  assert.match(first.error, /Archon's run list gave no answer within/);
  answer({ runs: [at(p.dir, ID(1), 'running')] });
  assert.deepEqual((await read(p)).runs.map((x) => x.id), [ID(1)], 'the late answer is kept');
  clock += 14999;
  await read(p);
  assert.equal(calls, 1, 'reused within 15 seconds of its answer');
  clock += 1;
  journalLine(p);
  assert.deepEqual((await read(p)).runs.map((x) => x.id), [ID(1)], 'the last list answers while the new one is read');
  answer({ runs: [] });
  await new Promise(setImmediate);
  assert.deepEqual(await read(p), { runs: [] });
  assert.equal(calls, 2, 'read again after 15 seconds');
});

test('the counter is a dash whose title names the reason when the list cannot be read', () => {
  const p = { key: 'shop', name: 'shop' };
  const html = shell([p], p, 'live', '', { views: [], pagePort: 1, running: { error: 'archon exited 1' } });
  assert.match(html, /<span class="counter running unread"><span class="dash" title="Active runs are not counted: Archon&#39;s run list cannot be read \(archon exited 1\)\. The next page load asks again">—<\/span> runs<\/span>/);
  assert.match(shell([p], p, 'live', '', { views: [], pagePort: 1, running: 0 }), /<span class="counter running">0 runs<\/span>/);
});

// DH-1579: one unreadable project no longer hides the count of the others; the mark's hover names it and why.
test('the counter counts the projects that answered and its mark names each unread project and why', async () => {
  const a = { ...project(), key: 'alpha', name: 'alpha' }, b = { ...project(), key: 'beta', name: 'beta' };
  const partial = { count: 1, unread: [{ name: 'beta', error: 'archon exited 1' }] };
  const html = shell([a, b], a, 'live', '', { views: [], pagePort: 1, running: partial });
  assert.match(html, /<span class="counter running"><span class="live-dot" aria-hidden="true"><\/span>1 run <span class="dash" title="Not counted: beta, whose Archon run list cannot be read \(archon exited 1\)\. The next page load asks again">partial<\/span><\/span>/);
  const ownRuns = async (p) => (p === a ? { runs: [at(a.dir, ID(1), 'running')] } : { error: 'archon exited 1' });
  assert.deepEqual(await own.runningCount([a, b], ownRuns), { ...partial, paused: 0 });
  assert.deepEqual(await own.runningCount([a, b], async () => ({ error: 'archon exited 1' })), { error: 'archon exited 1' }, 'all unread keeps the dash');
  assert.deepEqual(await own.runningCount([a, b], async () => ({ runs: [{}] })), { count: 2, paused: 0 });
});

test('a read still in flight a bound after it started answers { error } at once and asks the list no second time', async () => {
  const p = project();
  let clock = T0, calls = 0;
  const read = ownRunsReader({ list: () => { calls++; return new Promise(() => {}); }, now: () => clock, timeoutMs: 20 });
  const first = read(p);
  clock += 20;
  assert.match((await first).error, /no answer within/);
  const order = [];
  const second = read(p).then((value) => { order.push('read'); return value; });
  await new Promise((resolve) => { setImmediate(() => { order.push('immediate'); resolve(); }); });
  assert.deepEqual(order, ['read', 'immediate'], 'the second read does not wait the bound again');
  assert.match((await second).error, /no answer within/);
  assert.equal(calls, 1);
});

// The default list reads in a child hb; these stand-ins take its place and get its one JSON argument.
const standIn = (name, body) => { const file = path.join(TEST_TMP, name); fs.writeFileSync(file, body); return file; };
const ANSWERS = standIn('answers.cjs', `const fs = require('fs'), path = require('path');
const { dir, out } = JSON.parse(process.argv[2]);
fs.appendFileSync(path.join(dir, 'starts'), 'x');
fs.writeFileSync(out, fs.readFileSync(path.join(dir, 'answer.json')));
`);
const HANGS = standIn('hangs.cjs', `const fs = require('fs'), path = require('path');
fs.writeFileSync(path.join(JSON.parse(process.argv[2]).dir, 'pid'), String(process.pid));
setInterval(() => {}, 1000);
`);

test("the default list reads in one child process and returns that child's answer", async () => {
  const p = project();
  fs.writeFileSync(path.join(p.dir, 'answer.json'), JSON.stringify({ listed: { runs: [at(p.dir, ID(1), 'running')] } }));
  const got = await ownRunsReader({ childScript: ANSWERS, timeoutMs: 20000 })(p);
  assert.deepEqual(got.runs?.map((x) => x.id), [ID(1)], JSON.stringify(got));
  assert.equal(fs.readFileSync(path.join(p.dir, 'starts'), 'utf8'), 'x', 'one read starts the child once');
});

test('a child alive past its bound is ended and its read gives an error', async () => {
  const p = project();
  const file = path.join(p.dir, 'pid');
  // The bound starts once the stand-in has recorded its pid, so a slow start on a busy machine cannot end it first.
  const got = await ownRunsReader({ childScript: HANGS, childMs: 50, childReady: file, timeoutMs: 20000 })(p);
  assert.ok(got.error, JSON.stringify(got));
  assert.ok(fs.existsSync(file), 'the stand-in recorded its pid');
  assert.throws(() => process.kill(Number(fs.readFileSync(file, 'utf8')), 0), 'the stand-in is no longer alive');
});

// DH-1693: a project whose runs ran under an Archon home of its own. Each launch records its home in the run journal, and
// the reader lists every home the journal names beside the default one, so nothing has to be set up. Two fixture homes
// answer through the stand-in Archon of archon-homes-fixture.mjs; the list runs the default way, in its child hb.
const RUN = '2c4d7e1a-5b8f-4a3e-9d2c-1f0e6b7a8c95';
const STAND_IN = path.join(TEST_TMP, 'homes-stand-in');
const HB_HOME = path.join(TEST_TMP, 'hb-home');
const TOOL = { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } };
placeStandIn(path.join(HB_HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath)));
const homesEnv = (t) => { setEnv(t, 'HB_HOME', HB_HOME); setEnv(t, 'NODE_OPTIONS', homesShim(STAND_IN, { run: RUN })); };
// The default home of the pinned engine, under the test's own ARCHON_HOME (temp-root.mjs).
const defaultHome = () => path.join(process.env.ARCHON_HOME, 'hornbook-engines', 'test');

// A project with an active release that pins the stand-in Archon and whose one gate is `done` (archon-projects.test.mjs).
let worlds = 0;
function world() {
  const root = path.join(TEST_TMP, `homes-world-${++worlds}`);
  const dir = path.join(root, 'project');
  writeJson(path.join(dir, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(dir, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeJson(path.join(dir, '.harness/releases/test/release.json'), { id: 'test', components: {}, plugins: [], skills: {}, gates: { 'hornbook-selftest': ['done'] }, tools: { archon: TOOL } });
  sealRelease(path.join(dir, '.harness/releases/test'));
  fs.mkdirSync(path.join(root, 'wt'), { recursive: true });
  return { root, dir, key: 'harbor', name: 'harbor' };
}

test('a new launch records the Archon home it runs under in its launch row', async (t) => {
  homesEnv(t);
  const w = world();
  fs.mkdirSync(path.join(w.root, 'artifacts', 'runs', RUN), { recursive: true });
  writeJson(path.join(STAND_IN, 'detail.json'), { id: RUN, workflow_name: 'hornbook-selftest', status: 'completed', started_at: '2026-11-06T10:00:00.000Z', completed_at: '2026-11-06T10:05:00.000Z',
    working_path: path.join(w.root, 'wt'), transcript_path: path.join(w.root, 'logs', `${RUN}.jsonl`), user_message: 'probe', nodes: [{ nodeId: 'done', state: 'completed' }] });
  const r = await runWorkflow(w.dir, 'hornbook-selftest', 'probe', { noWorktree: true, pollMs: 600000 });
  assert.equal(r.run, RUN);
  const rows = fs.readFileSync(path.join(w.dir, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const launch = rows.find((row) => row.run === RUN && !row.verdict);
  assert.equal(launch?.archonHome, defaultHome(), JSON.stringify(rows));
  assert.deepEqual([...readJournal(w.dir).homes], [defaultHome()], 'the journal names the home');
});

test("runs under another Archon home the journal names stand among the runs in progress and in the page's running count", async (t) => {
  homesEnv(t);
  const w = world();
  const other = path.join(w.root, 'own-base', 'hornbook-engines', 'test');
  homeRuns(defaultHome(), [at(w.dir, ID(1), 'running', 0)]);
  homeRuns(other, [at(w.dir, ID(2), 'running', 2), at(w.dir, ID(3), 'completed', 1), at(path.join(TEST_TMP, 'another'), ID(4), 'running', 3)]);
  writeJournal(w.dir, box('homes-journal'), [{ run: ID(2), task: 'DH-2', archonHome: other }]);
  const ownRuns = ownRunsReader({ timeoutMs: 60000, now: () => T0 });
  assert.deepEqual(await own.runningCount([w], ownRuns), { count: 2, paused: 0 }, 'the default home run and the other home run');
  const body = await WORKFLOWS_VIEW.route({ project: w, parts: ['p', w.key, 'workflows'], query: new URLSearchParams('verdict=running'), ctx: { now: T0, ownRuns } });
  for (const id of [ID(1), ID(2)]) assert.ok(body.includes(runHref(w, id)), `the list of runs in progress names ${id}`);
  for (const id of [ID(3), ID(4)]) assert.ok(!body.includes(id), `and leaves out ${id}`);
});

test('the running counter separates one open landing and ignores unreadable lane state', async () => {
  const p = project();
  const file = statePath(p.dir, 'integration/lane', 'current.json');
  const count = async (runs) => own.runningCount([p], async () => ({ runs }));
  const runs = [at(p.dir, ID(1), 'running'), at(p.dir, ID(2), 'running')];
  assert.deepEqual(await count([]), { count: 0, paused: 0 });
  writeJson(file, { id: 'lane-1', steps: [{ task: 'DH-1', merge: 'a1' }] });
  assert.deepEqual(await count(runs), { count: 2, paused: 0, landings: 1 });
  assert.deepEqual(await count([]), { count: 0, paused: 0, landings: 1 });
  fs.writeFileSync(file, '{');
  assert.deepEqual(await count(runs), { count: 2, paused: 0 });
});

// DH-2877: `soon` is what `read` gives without any timer or list answer. The mocked clock stands still meanwhile, so `ms`
// of real time only leaves a busy computer room for its file reads.
const soon = async (read, ms = 50) => {
  let given = 'still waiting';
  read.then((value) => { given = value; });
  for (const end = performance.now() + ms; performance.now() < end && given === 'still waiting';) await new Promise(setImmediate);
  return given;
};

for (const seconds of [20, 180]) {
  test(`Workflows and its counter during a ten-second refresh of a ${seconds}-second-old list`, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: T0 });
    const p = project();
    const listed = (n) => ({ runs: [at(p.dir, ID(n), 'running')] });
    let calls = 0;
    const ownRuns = ownRunsReader({ list: () => ++calls === 1 ? listed(1) : new Promise((resolve) => setTimeout(resolve, 10000, listed(2))) });
    const load = async () => {
      const [body, running] = await Promise.all([
        WORKFLOWS_VIEW.route({ project: p, parts: ['p', p.key, 'workflows'], query: new URLSearchParams(), ctx: { now: Date.now(), ownRuns } }),
        own.runningCount([p], ownRuns),
      ]);
      return shell([p], p, 'live', body, { views: [], pagePort: 1, running });
    };
    assert.ok((await load()).includes(runHref(p, ID(1))));
    t.mock.timers.tick(seconds * 1000);
    journalLine(p);
    const pending = load();
    if (seconds === 20) {
      const first = await soon(pending, 10000);
      assert.ok(first.includes(runHref(p, ID(1))), 'the page answers with the previous row and waits for nothing');
      assert.doesNotMatch(first, /Run list read/, 'the age of the list is never a line of its own');
    }
    t.mock.timers.tick(3000);
    const page = seconds === 20 ? await load() : await pending;
    if (seconds === 20) {
      assert.ok(page.includes(runHref(p, ID(1))), 'the list keeps the previous row');
      assert.doesNotMatch(page, /Run list read/, 'the age of the list is never a line of its own');
      assert.match(page, />1 run<\/span>/);
    } else {
      assert.ok(!page.includes(runHref(p, ID(1))));
      assert.match(page, /run list is unavailable: [^<]+\. Recorded history is shown/);
      assert.match(page.replace(/<[^>]+>/g, ''), /1 run, list 3 min old/, 'the counter keeps the last known count with its age');
    }
    t.mock.timers.tick(7000);
    await new Promise(setImmediate);
    const refreshed = await load();
    assert.ok(refreshed.includes(runHref(p, ID(2))));
    assert.doesNotMatch(refreshed, /Run list read/);
    assert.doesNotMatch(refreshed, /run stale|list \d/);
    assert.equal(calls, 2);
  });
}

test('a page answers at once with a last list of two minutes or less while the new one takes ten seconds, and the next look shows the new one', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: T0 });
  const p = project();
  const listed = (n) => ({ runs: [at(p.dir, ID(n), 'running')] });
  const slow = () => { let calls = 0; return () => ++calls === 1 ? listed(1) : new Promise((resolve) => setTimeout(resolve, 10000, listed(2))); };
  const page = ownRunsReader({ list: slow() });
  const checker = ownRunsReader({ list: slow(), fallback: false, timeoutMs: 30000 });
  const ids = (answer) => answer.runs?.map((x) => x.id) ?? answer;
  assert.deepEqual([ids(await page(p)), ids(await checker(p))], [[ID(1)], [ID(1)]]);
  t.mock.timers.tick(119000);
  journalLine(p);
  assert.deepEqual(ids(await soon(page(p))), [ID(1)], 'the page needs no timer');
  const waits = checker(p);
  assert.equal(await soon(waits), 'still waiting', 'the update checker takes no earlier list');
  t.mock.timers.tick(10000);
  assert.deepEqual(ids(await waits), [ID(2)], 'and gets the new one');
  assert.deepEqual(await soon(page(p)), listed(2), 'the next look shows the new list');
});

test('a list older than two minutes is still waited for up to three seconds', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: T0 });
  const p = project();
  let calls = 0;
  const read = ownRunsReader({ list: () => ++calls === 1 ? { runs: [] } : new Promise(() => {}) });
  await read(p);
  t.mock.timers.tick(121000);
  const next = read(p);
  assert.equal(await soon(next), 'still waiting');
  t.mock.timers.tick(3000);
  assert.match((await next).error, /no answer within 3 seconds/);
});

test('failed refreshes preserve only this project’s last success through two minutes', async () => {
  const p = project();
  let clock = T0;
  const read = ownRunsReader({ now: () => clock, list: () => {
    if (clock === T0) return { runs: [] };
    throw new Error('offline');
  } });
  await read(p);
  clock += 120000;
  assert.deepEqual(await read(project()), { error: 'offline' });
  assert.deepEqual(await read(p), { runs: [] }, 'the page does not wait to learn that the refresh fails');
  await new Promise(setImmediate);
  assert.deepEqual(await read(p), { runs: [], staleAt: T0, ageMs: 120000 });
  await new Promise(setImmediate);
  clock++;
  assert.deepEqual(await read(p), { error: 'offline', last: { runs: [], ageMs: 120001 } }, 'older than two minutes it is an error, with the last list for the counter');
});

// DH-2896: the page looks at the run journal and at the databases of the Archon homes first, and reads the list again only
// when one of them says that something can have changed. The journal names a home of the test's own, whose database is a
// stand-in file; the clock is the test's, and the list counts its readings.
function quiet({ list, ...options } = {}) {
  const p = project(), home = path.join(p.dir, 'own-home'), db = path.join(home, 'archon.db');
  fs.mkdirSync(home);
  fs.writeFileSync(db, 'rows');
  journalLine(p, { run: ID(1), launch: 'l-1', archonHome: home });
  const w = { p, db, clock: T0, calls: 0, listed: { runs: [at(p.dir, ID(1), 'running')] } };
  const read = ownRunsReader({ now: () => w.clock, list: list ? () => list(w) : async () => { w.calls++; return w.listed; }, ...options });
  w.look = async (ms = 0) => { w.clock += ms; const answer = await read(p); await read.settled(); return answer; };
  // A page looks every two seconds; the answers of `seconds` of it.
  w.open = async (seconds) => { const seen = []; for (let s = 0; s < seconds; s += 2) seen.push(await w.look(2000)); return seen; };
  return w;
}

test('while nothing changes an open page has the list read once, and the list is not called old', async () => {
  const w = quiet();
  await w.look();
  const seen = await w.open(600);
  assert.equal(w.calls, 1, 'ten minutes of looks, one reading');
  assert.deepEqual(seen.at(-1), w.listed, 'known to be unchanged: no age and no error');
  assert.deepEqual(await w.look(3600000), w.listed, 'nor after an hour in which nobody looked');
  assert.equal(w.calls, 1);
});

test('a new line in the run journal has the list read again 15 seconds after the last reading, not before', async () => {
  const w = quiet();
  await w.look();
  await w.look(2000);
  journalLine(w.p);
  await w.look(12999);
  assert.equal(w.calls, 1, 'not before 15 seconds');
  await w.look(1);
  assert.equal(w.calls, 2, 'the first look after them');
  await w.open(60);
  assert.equal(w.calls, 2, 'and once only');
  journalLine(w.p);
  await w.look(2000);
  assert.equal(w.calls, 3, 'a line after a quiet minute is followed at once');
});

test('a line written while a reading is under way leads to one more reading', async () => {
  const w = quiet({ list: async (s) => { if (++s.calls === 1) journalLine(s.p); return s.listed; } });
  await w.look();
  await w.open(120);
  assert.equal(w.calls, 2);
});

// hb writes its line when Archon names the run, seconds before Archon starts it; the start itself is only in the database.
for (const status of ['pending', 'queued']) {
  test(`a run hb has just launched, listed as ${status}, shows as running after 15 seconds without another journal line`, async () => {
    const w = quiet();
    await w.look();
    await w.open(60);
    w.listed = { runs: [at(w.p.dir, ID(1), status, 60000)] };
    journalLine(w.p);
    await w.look(2000);
    assert.equal((await w.look(2000)).runs[0].status, status, 'read before the run began');
    w.listed = { runs: [at(w.p.dir, ID(1), 'running', 60000)] };
    fs.appendFileSync(w.db, 'more');
    await w.look(12999);
    assert.equal(w.calls, 2, 'not before 15 seconds');
    await w.look(1);
    assert.deepEqual([w.calls, (await w.look(2000)).runs[0].status], [3, 'running']);
    fs.appendFileSync(w.db, 'more');
    await w.open(100);
    assert.equal(w.calls, 3, 'once it runs, the database alone is followed after two minutes again');
  });
}

test('a pending run that never started does not have the list read every 15 seconds', async () => {
  const w = quiet();
  w.listed = { runs: [at(w.p.dir, ID(1), 'pending', -archon.NEVER_STARTED_MS - 1000)] };
  await w.look();
  fs.appendFileSync(w.db, 'more');
  await w.open(118);
  assert.equal(w.calls, 1);
});

// Windows tells nothing about a log that holds something, so each case names its platform and holds on every computer.
for (const [what, change, platform] of [
  ['the database', (w) => fs.appendFileSync(w.db, 'more'), 'linux'],
  ['the log beside the database', (w) => fs.appendFileSync(`${w.db}-wal`, 'more'), 'linux'],
  ['marks that prove nothing', (w) => fs.appendFileSync(`${w.db}-wal`, 'more'), 'win32'],
]) {
  const proves = platform !== 'win32';
  test(`a change without a journal line is read after two minutes: ${what}`, async () => {
    const w = quiet({ marks: (homes) => archon.runListMarks(homes, platform) });
    if (!proves) change(w);
    await w.look();
    if (proves) change(w);
    const seen = await w.open(118);
    assert.equal(w.calls, 1, 'not before two minutes');
    assert.ok(seen.every((answer) => !answer.error && answer.ageMs === undefined), 'and the list is not called old meanwhile');
    assert.deepEqual(await w.look(2000), w.listed, 'the page waits for nothing');
    assert.equal(w.calls, 2, 'one reading after them');
    await w.open(118);
    assert.equal(w.calls, 2);
    await w.look(2000);
    assert.equal(w.calls, proves ? 2 : 3, proves ? 'then it is quiet again' : 'what proves nothing is read every two minutes');
  });
}

test('after ten quiet minutes a failed reading is called old from the last look that found nothing changed, and is tried again', async () => {
  const w = quiet({ list: async (s) => { if (++s.calls > 1 && s.broken) throw new Error('offline'); return s.listed; } });
  w.broken = true;
  await w.look();
  await w.open(600);
  journalLine(w.p);
  await w.look(2000);
  assert.deepEqual(await w.look(2000), { runs: w.listed.runs, staleAt: T0 + 600000, ageMs: 4000 }, 'the reading failed: the list has an age');
  assert.equal(w.calls, 3, 'tried again at the next look, as before');
  assert.deepEqual(await w.look(120000), { error: 'offline', last: { runs: w.listed.runs, ageMs: 124000 } }, 'and is an error after two minutes');
  w.broken = false;
  await w.look(2000);
  assert.deepEqual(await w.look(2000), w.listed, 'read again: no age');
});

test('after ten quiet minutes a reading that is late still has an age', async () => {
  const w = quiet();
  const reader = ownRunsReader({ now: () => w.clock, list: () => (++w.calls === 1 ? w.listed : new Promise(() => {})) });
  const look = (ms) => { w.clock += ms; return reader(w.p); };
  await look(0);
  for (let s = 0; s < 600; s += 2) await look(2000);
  journalLine(w.p);
  assert.deepEqual(await look(2000), w.listed, 'the reading has just begun');
  assert.deepEqual(await look(3000), { runs: w.listed.runs, staleAt: T0 + 600000, ageMs: 5000 });
  assert.equal(w.calls, 2);
});

test('a known landing survives an unavailable run list alone and in a partial total', async () => {
  const p = { ...project(), name: 'shop', key: 'shop' };
  const other = { ...project(), name: 'lab', key: 'lab' };
  writeJson(statePath(p.dir, 'integration/lane', 'current.json'), { id: 'lane-1', steps: [{ task: 'DH-1', merge: 'a1' }] });
  const read = async (item) => item === p ? { error: 'unavailable' } : { runs: [at(other.dir, ID(1), 'running')] };
  const label = async (projects) => {
    const running = await own.runningCount(projects, read);
    const html = shell(projects, p, 'live', '', { views: [], pagePort: 1, all: projects.length > 1, running });
    return [...html.matchAll(/<span class="counter running[^"]*">(.*?)<\/span><\/a>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
  };
  assert.deepEqual([await label([p]), await label([p, other])], [['— runs', '1 landing'], ['1 run partial', '1 landing']]);
});

// DH-2343: a read the page stops (its stop signal) ends its child at once, after the child's close, instead of after the
// child's bound; an already stopped page starts no child.
test('a run-list read the page stops ends its child at once instead of waiting for its bound', async (t) => {
  const p = project();
  const file = path.join(p.dir, 'pid');
  const stop = new AbortController();
  t.after(() => { try { process.kill(Number(fs.readFileSync(file, 'utf8')), 'SIGKILL'); } catch { /* already ended */ } });
  const read = ownRunsReader({ childScript: HANGS, childMs: 20000, childReady: file, timeoutMs: 60000, signal: stop.signal });
  const reading = read(p);
  await new Promise((resolve) => { whenReady(file, resolve); });
  stop.abort();
  const got = await reading;
  assert.match(got.error ?? '', /the page stopped/, JSON.stringify(got));
  assert.throws(() => process.kill(Number(fs.readFileSync(file, 'utf8')), 0), { code: 'ESRCH' }, 'the stand-in is ended and collected');
  fs.rmSync(file);
  assert.match((await read(p)).error ?? '', /the page stopped/, 'a stopped page answers at once');
  assert.ok(!fs.existsSync(file), 'a stopped page starts no child');
});
