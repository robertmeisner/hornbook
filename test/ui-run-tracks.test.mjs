// The track of steps under a run in progress (DH-1779, src/ui-run-tracks.mjs), its bubbles and their script (DH-1937), and
// the background reading that says which steps ended (DH-2876, src/ui-run-state.mjs). Every case calls the functions in
// process on small definitions and a set clock: no page, server, console or Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { WORKFLOWS_VIEW, readActive, readJournal } from '../src/ui-workflows.mjs';
import { runLogs, stepStatesReader } from '../src/ui-run-state.mjs';
import { TRACK_SCRIPT, trackRow } from '../src/ui-run-tracks.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { T0, box, runObject } from './ui-workflow-helpers.mjs';

const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const UNREAD = "State not shown here; the run's page shows it";
const ABOUTS = { prepare: 'Gets the work ready.', implement: 'Builds the change the task asks for.' };
const definition = (ids) => ({ nodes: ids.map((id) => ({ id, about: ABOUTS[id] ?? null, kind: 'script' })) });
const SHORT = definition(['prepare', 'implement', 'review']);
const FLOW = definition(['prepare', 'plan', 'implement', 'check', 'audit', 'review', 'finish']);
const listed = (step, status = 'running') => ({ ...runObject({ id: ID(1), workflow: 'hornbook-task', status, codebase: { id: 'cb1' }, startedAt: 0 }), current_step_name: step });
const track = (run, def, states = null, drawn = null) => trackRow('shop', run, drawn, def, 8, states);
const text = (html) => html.replace(/<[^>]+>/g, '').replaceAll('&#39;', "'");
// Each step of a track as [name, sign, ...the lines of its bubble]; the sign must be the summary of its own bubble.
const steps = (row) => [...row.matchAll(/<li class="ov-step[^>]*><details class="ov-tip"><summary><span class="sign-icon sign-([a-z-]+)"([^>]*)>[\s\S]*?<\/summary><div class="ov-tip-box">([\s\S]*?)<\/div><\/details>/g)].map(([, sign, attrs, box_]) => {
  assert.doesNotMatch(attrs, /title=/, "no step carries the browser's own hover title beside its bubble (DH-1983)");
  return [/aria-label="([^"]*)"/.exec(attrs)?.[1], sign, ...box_.split(/<\/strong>|<\/span>(?=<span class="ov-tip-state">)/).map(text)];
});
const signs = (row) => steps(row).map(([, sign]) => sign);
const shortOf = (row) => /<span class="ov-steps-short">([^<]*)<\/span>/.exec(row)?.[1] ?? null;

test('a run whose step graph the page drew shows its steps in graph order, each with its sign and a bubble that says what it does', () => {
  const drawn = { summary: { unread: false, graph: { nodes: [{ id: 'prepare', state: 'completed' }, { id: 'implement', state: 'running', about: 'About of the graph.' }, { id: 'review', state: 'pending' }] } } };
  const row = track(listed('review'), SHORT, null, drawn);
  assert.match(row, new RegExp(`^<tr class="ov-track" data-key="track:shop:${ID(1)}"><td colspan="8">`), 'one row over the whole table');
  assert.deepEqual(steps(row), [['prepare', 'done', 'prepare', ABOUTS.prepare, 'State: done'], ['implement', 'running', 'implement', 'About of the graph.', 'State: running now'], ['review', 'not-yet', 'review', 'no description', 'State: not yet']]);
  assert.match(row, /class="ov-step[^"]*ov-flowing[^"]*"[^>]*><details class="ov-tip"><summary><span class="sign-icon sign-running"/, 'the line into the running step flows');
  assert.equal(row.match(/ov-flowing/g).length, 1);
  assert.match(row, /<span class="ov-step-id">implement<\/span>/, 'the running step names itself');
  assert.equal(shortOf(row), '1 of 3 steps done', 'the count of its short line is the count of its signs');
});

test('a run known only from the run list has the steps of its definition, a state for the named one alone, and no track without a definition', () => {
  const row = track(listed('implement'), SHORT);
  assert.deepEqual(steps(row), [['prepare', 'not-yet', 'prepare', ABOUTS.prepare, UNREAD], ['implement', 'running', 'implement', ABOUTS.implement, 'State: running now'], ['review', 'not-yet', 'review', 'no description', UNREAD]]);
  assert.equal(row.match(/ov-unread/g).length, 2, 'the steps nobody read are faded');
  assert.equal(shortOf(row), null, 'the run list alone does not say what is done');
  assert.deepEqual(signs(track(listed('review', 'paused'), SHORT)), ['not-yet', 'not-yet', 'paused'], 'the named step of a paused run waits, and nothing runs');
  for (const none of [null, { nodes: [] }]) assert.equal(track(listed('x'), none), '');
});

test('a run no console draws shows its finished and skipped steps, and a phone counts the steps that are done', () => {
  const row = track(listed('review'), FLOW, { prepare: 'completed', plan: 'completed', implement: 'completed', check: 'completed', audit: 'skipped', review: 'running', finish: 'later-word' });
  assert.deepEqual(steps(row).map((s) => [s[0], s[1], s[4]]).slice(3), [['check', 'done', 'State: done'], ['audit', 'skipped', 'State: skipped'], ['review', 'running', 'State: running now'], ['finish', 'not-yet', UNREAD]], 'a state this page does not know stays faded, never guessed');
  assert.equal(shortOf(row), '4 of 7 steps done', 'a skipped step is not done, as on the page of the run');
  assert.equal(shortOf(track(listed('prepare'), FLOW, { prepare: 'running' })), '0 of 7 steps done');
  assert.match(WORKFLOWS_VIEW.style, /^\.ov-steps-short\{display:none\}$/m, 'a wide window shows the signs alone');
  assert.match(WORKFLOWS_VIEW.style, /^@media \(max-width:760px\)\{\.ov-steps\{display:none\}\.ov-steps-short\{display:inline\}/m, 'a phone the line alone');
});

test('the run list says what runs now: a reading that lags never shows an older step as running', () => {
  const lagging = { prepare: 'completed', plan: 'completed', implement: 'running' };
  assert.deepEqual(signs(track(listed('review'), FLOW, lagging)), ['done', 'done', 'not-yet', 'not-yet', 'not-yet', 'running', 'not-yet'], 'implement ended since: unknown, not running');
  assert.deepEqual(signs(track(listed('implement'), FLOW, { ...lagging, implement: 'completed', check: 'running' })), ['done', 'done', 'done', 'running', 'not-yet', 'not-yet', 'not-yet'], 'the reading is the newer one here');
  assert.deepEqual(signs(track(listed('implement', 'paused'), FLOW, lagging)), ['done', 'done', 'paused', 'not-yet', 'not-yet', 'not-yet', 'not-yet']);
});

test('the flowing line moves only where motion is welcome', () => {
  assert.match(WORKFLOWS_VIEW.style, /@media \(prefers-reduced-motion: reduce\)\{\.ov-step\.ov-flowing::before\{animation:none\}\}/);
  assert.match(WORKFLOWS_VIEW.style, /@media \(prefers-reduced-motion: no-preference\)\{\.ov-step\.ov-flowing::before\{[^}]*animation:/);
});

// The bubble script under node:vm against a stub document of two step bubbles. The stub's elements answer `matches` and
// `contains` as the script uses them; `fire` hands an event to the document's listeners.
function tipsPage() {
  const listeners = {};
  const el = (cls, parent = null, rect = { left: 20, right: 200 }) => ({ cls, parent, open: false, style: {}, matches: (sel) => sel === `.${cls}`, getBoundingClientRect: () => rect,
    contains(t) { for (let x = t; x; x = x.parent) if (x === this) return true; return false; } });
  const page = el('page'), a = el('ov-tip', page), b = el('ov-tip', page), inside = el('ov-tip-box', a, { left: 300, right: 420 });
  a.querySelector = (sel) => (sel === '.ov-tip-box' ? inside : null);
  b.querySelector = () => null;
  const document = { documentElement: { clientWidth: 390 }, querySelectorAll: (sel) => (sel === '.ov-tip' ? [a, b] : []), addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); } };
  vm.runInNewContext(TRACK_SCRIPT, { document });
  const fire = (type, target, extra = {}) => { for (const fn of listeners[type] ?? []) fn({ type, target, ...extra }); };
  const open = (d) => { d.open = true; fire('toggle', d); };
  open(a);
  return { a, b, page, inside, fire, open };
}

test('an open bubble closes on Escape, on a click outside it and when another opens; a click inside keeps it open', () => {
  let t = tipsPage();
  t.fire('keydown', t.page, { key: 'Enter' });
  assert.equal(t.a.open, true, 'another key keeps it open');
  t.fire('keydown', t.page, { key: 'Escape' });
  assert.equal(t.a.open, false, 'Escape closes it');
  t = tipsPage();
  t.fire('click', t.page);
  assert.equal(t.a.open, false, 'a click outside closes it');
  t = tipsPage();
  t.open(t.b);
  assert.deepEqual([t.a.open, t.b.open], [false, true], 'opening another closes the first');
  t = tipsPage();
  t.fire('click', t.inside);
  assert.equal(t.a.open, true, 'a click inside keeps it open');
  assert.equal(t.inside.style.translate, '-38px 0', "a bubble past the window's right edge moves back inside a 390 px window");
});

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => { setImmediate(r); }); };

test('a reading that never answers holds nobody: at most two at once, never a second one for the same run', async () => {
  let clock = 0;
  const stop = new AbortController(), calls = [], at = { dir: '/x' };
  const read = (dir, runId, opts) => new Promise((resolve, reject) => { calls.push({ runId, opts, reject, answer: (nodes) => resolve({ id: runId, nodes }) }); });
  const reader = stepStatesReader({ read, now: () => clock, signal: stop.signal });
  const ask = () => [1, 2, 3].map((n) => reader(at, ID(n)))[0];
  assert.equal(ask(), null, 'answered at once, with nothing known yet');
  clock += 60000;
  ask();
  assert.deepEqual(calls.map((c) => c.runId), [ID(1), ID(2)], 'two readings run, and an open one is never asked again');
  assert.equal(calls[0].opts.signal, stop.signal, "a reading takes the page's stop signal");
  calls[0].answer([{ nodeId: 'prepare', state: 'completed' }]);
  await settle();
  assert.equal(calls[2].runId, ID(3), "the third run's reading starts once one has ended");
  assert.deepEqual(ask(), { prepare: 'completed' });
  assert.equal(calls.length, 3, 'an answer serves for 15 seconds');
  clock += 15000;
  calls[1].reject(new Error('archon exited 1'));
  await settle();
  ask();
  assert.equal(calls[3].runId, ID(1), 'then the run is read again');
  calls[3].reject(new Error('archon exited 1'));
  await settle();
  assert.deepEqual(ask(), { prepare: 'completed' }, 'a failed reading keeps what was known');
  // The page stops: nothing new starts, and the open readings are waited for.
  const before = calls.length;
  stop.abort();
  clock += 60000;
  ask();
  assert.equal(calls.length, before, 'a stopped page starts no reading');
  let ended = false;
  const settled = reader.settled().then(() => { ended = true; });
  await settle();
  assert.equal(ended, false, 'the open reading is still waited for');
  for (const c of calls) c.reject(new Error('the page stopped'));
  await settled;
});

test('an answer that names another run says nothing about this one', async () => {
  const reader = stepStatesReader({ read: async () => ({ id: ID(9), nodes: [{ nodeId: 'plan', state: 'completed' }] }), now: () => 0 });
  reader({ dir: '/x' }, ID(1));
  await reader.settled();
  assert.equal(reader({ dir: '/x' }, ID(1)), null);
});

// DH-2896: the log of run `id` in a workspace of its own, as Archon keeps it: `row` holds the field of the run list's row
// that leads to it (Archon 0.20.2 names the workspace, `output_root`, and no transcript_path), `named` the field a run's
// own detail has instead, and `add` writes one more line of `type` about `step`.
function runLogFile(id) {
  const { root } = box('tracks-log'), file = path.join(root, 'logs', `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { row: { output_root: root }, named: { transcript_path: file }, add: (type, step) => fs.appendFileSync(file, `${JSON.stringify({ type, step, ts: new Date(T0).toISOString() })}\n`) };
}

test("a running run's steps are read again when its log gains a step, else after two minutes, and every 15 seconds without a log", async () => {
  const log = runLogFile(ID(1)), asked = [];
  log.add('workflow_start');
  log.add('node_start', 'implement');
  let clock = 0, failing = false;
  const reader = stepStatesReader({ now: () => clock, read: async (_, id) => { asked.push(id); if (failing) throw new Error('archon exited 1'); return { id, nodes: [] }; } });
  const runs = [{ id: ID(1), ...log.row }, { id: ID(2) }];
  const count = async (ms) => { clock += ms; for (const run of runs) reader({ dir: '/x' }, run.id, run); await reader.settled(); return runs.map(({ id }) => asked.filter((x) => x === id).length); };
  assert.deepEqual(await count(0), [1, 1]);
  for (let n = 2; n <= 8; n++) { log.add('tool', 'implement'); assert.deepEqual(await count(15000), [1, n], `lines of tools only, after ${(n - 1) * 15} seconds`); }
  assert.deepEqual(await count(15000), [2, 9], 'after two minutes it is read all the same');
  log.add('node_complete', 'implement');
  assert.deepEqual(await count(14999), [2, 9], 'a step ended, but 15 seconds are not over');
  assert.deepEqual(await count(1), [3, 10], 'then it is read');
  log.add('node_start', 'check');
  assert.deepEqual(await count(15000), [4, 11], 'and again once the next one began');
  assert.deepEqual(await count(15000), [4, 12]);
  failing = true;
  log.add('node_start', 'review');
  assert.deepEqual(await count(15000), [5, 13]);
  assert.deepEqual(await count(15000), [6, 14], 'a failed reading is tried again after 15 seconds');
});

test('the log of a run names the step it is at, is found by its transcript_path too, and a workspace that is no absolute path leads to none', () => {
  const log = runLogFile(ID(1)), read = (fields) => runLogs()({ id: ID(1), ...fields })?.step ?? null;
  const says = [['node_start', 'implement', 'implement'], ['node_complete', 'implement', 'implement'], ['node_start', 'review', 'review'], ['node_start', 'audit', 'review, audit']];
  for (const [type, step, want] of says) { log.add(type, step); assert.equal(read(log.row), want, `${type} ${step}`); }
  assert.equal(read(log.named), 'review, audit');
  // Read from the folder above it, the bare name would lead to the log. path.relative gives an absolute path between two Windows drives.
  const cwd = process.cwd();
  process.chdir(path.dirname(log.row.output_root));
  try { assert.equal(read({ output_root: path.basename(log.row.output_root) }), null); } finally { process.chdir(cwd); }
  assert.equal(read({}), null);
});

test('the Step of a running run follows its log while the run list is older; a paused run keeps the step the list names', async () => {
  const log = runLogFile(ID(1)), dir = path.join(TEST_TMP, 'no-journal');
  const step = async (status) => (await readActive({ key: 'shop', dir }, { now: T0, runLog: runLogs(), ownRuns: async () => ({ runs: [{ ...listed('implement', status), ...log.row }] }) }, readJournal(dir))).active[0];
  assert.equal((await step('running')).liveStep, 'implement', 'no log yet: the step the list names');
  log.add('node_start', 'review');
  log.add('node_start', 'audit');
  assert.equal((await step('running')).liveStep, 'review, audit');
  const paused = await step('paused');
  assert.deepEqual([paused.current_step_name, paused.active_nodes ?? null], ['implement', null]);
});
