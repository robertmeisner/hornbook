// DH-1779: the Overview's Running now shows all work in motion: each run's steps as a track under its row, a run with no
// task titled by its workflow's about, and the open lane as its own row. The view is called in-process on a fixture
// project folder (installed definitions and lane state files) over a fake run list and, where a step graph is drawn, a
// fake console answering in-process; the page clock is fixed. DH-2876: a run no console draws takes its finished and
// skipped steps from a background reading, here a fake one; one case goes through the page server. No network or Archon.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { TEST_TMP } from './temp-root.mjs';
import { setup, snapshot } from './backlog-helpers.mjs';
import { install, optionsFor, output, readAt, readyUrl, startUi } from './ui-page-helpers.mjs';
import { MIN, T0, box, eventsFor, runObject, writeJournal } from './ui-workflow-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { parseDefinition } from '../src/workflow-definitions.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import * as runState from '../src/ui-run-state.mjs';

// DH-1937: an unread step's state in plain words; the old console wording leaves the page.
const UNREAD = "state not shown here; the run's page shows it";
const OLD_UNREAD = "state not read: the console reads each step's state";
const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const RETRO = fs.readFileSync(new URL('../components/workflows/hornbook-retro/hornbook-retro.yaml', import.meta.url), 'utf8');
let n = 0;

// A workflow file with steps `ids`, each a script step, described by its `# hb:about` line in `abouts` (id → sentence).
const yaml = (name, ids, abouts = {}) => `name: ${name}\nnodes:\n${ids.map((id) => `  - id: ${id}\n${abouts[id] ? `    # hb:about ${abouts[id]}\n` : ''}    bash: |\n      true\n`).join('')}`;
const ABOUTS = { prepare: 'Gets the work ready.', implement: 'Builds the change the task asks for.' };

// DH-2876: a workflow file of `steps` ([id, kind]), kind `bash` (a script), `prompt` (an AI step) or `approval` (a person).
const mixed = (name, steps) => `name: ${name}\nnodes:\n${steps.map(([id, kind]) => `  - id: ${id}\n    ${kind}:${kind === 'approval' ? '\n      message: go on?' : ' |\n      do it'}\n`).join('')}`;

// A project folder of its own with installed definitions (name → yaml text), an open lane state (an object, or raw text).
function fixture({ definitions = {}, lane = null } = {}) {
  const dir = path.join(TEST_TMP, `ui-overview-tracks-${process.pid}-${++n}`);
  for (const [name, text] of Object.entries(definitions)) {
    const file = path.join(dir, '.archon', 'workflows', 'hornbook', name, `${name}.yaml`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  if (lane !== null) {
    const file = statePath(dir, 'integration', 'lane', 'current.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof lane === 'string' ? lane : JSON.stringify(lane));
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// A fake Archon console answering the reads the page makes, from `runs` ([{ run, events }]) and `definitions`.
function console_(dir, runs, definitions) {
  const answer = (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/health') return { version: '0.17.1' };
    if (u.pathname === '/api/codebases') return [{ id: 'cb1', name: 'o/p1', default_cwd: dir }];
    if (u.pathname === '/api/dashboard/runs') return { runs: runs.map((r) => r.run) };
    if (u.pathname === '/api/workflows') return { workflows: definitions };
    const found = runs.find((r) => u.pathname === `/api/workflows/runs/${r.run.id}`);
    if (found) return { run: found.run, events: found.events };
    return null;
  };
  return async (url) => { const body = answer(url); return body === null ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(body)); };
}

// Renders `/overview` for the project in `dir`: `list` is Archon's run list, `console` a fake console's fetch.
// `stepStates` stands in for the background reading of a run's step states.
// `runLog` reads the runs' own logs, as the page server's does.
function render(dir, { list = [], fetchImpl = null, stepStates, runLog } = {}) {
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const ctx = { now: T0 + 10 * MIN, ownRuns: async () => ({ runs: list }), ...(stepStates && { stepStates }), ...(runLog && { runLog }), ...(fetchImpl ? { consoleUrl: 'http://console.test', fetchImpl } : {}) };
  const read = async (p, args) => (args?.[0] === 'history' ? { history: [] } : { tasks: [{ id: 'DH-1', title: 'Task 1' }] });
  return OVERVIEW_VIEW.route({ project, parts: ['overview'], query: new URLSearchParams(), ctx, projects: [project], read, metrics: async () => { throw new Error('no metrics read expected'); } });
}

const running = (body) => { const m = /<section class="panel ov-running"[^>]*>([\s\S]*?)<\/section>/.exec(body); assert.ok(m, 'the Running now panel'); return m[1]; };
const rowOf = (html, key) => { const m = new RegExp(`<tr[^>]*data-key="${key}"[^>]*>([\\s\\S]*?)</tr>`).exec(html); return m?.[0] ?? null; };
// Each step of a track: its sign class, hover and accessible name.
const steps = (row) => [...row.matchAll(/<span class="sign-icon sign-([a-z-]+)"([^>]*)>/g)].map(([, sign, attrs]) => ({
  sign, title: /title="([^"]*)"/.exec(attrs)?.[1].replaceAll('&#39;', "'"), name: /aria-label="([^"]*)"/.exec(attrs)?.[1],
}));
// DH-1937: each step of a track as its details element: the summary holding the sign, and the bubble's lines in text.
const unescape = (t) => t.replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const bubbles = (row) => [...row.matchAll(/<details class="ov-tip"><summary>([\s\S]*?)<\/summary><div class="ov-tip-box"[^>]*>([\s\S]*?)<\/div><\/details>/g)].map(([, summary, box]) => ({
  summary, lines: [...box.matchAll(/<(strong|span)[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => unescape(m[2].replace(/<[^>]+>/g, ''))),
}));
const listed = (id, workflow, status, step, extra = {}) => ({ ...runObject({ id, workflow, status, codebase: { id: 'cb1' }, startedAt: 0, message: 'Backlog task DH-1 (version x): Task 1', ...extra }), current_step_name: step });

test('a run whose step graph the page drew shows its steps under its row in graph order: done, running, not yet', async () => {
  const dir = fixture({ definitions: { 'hornbook-task': yaml('hornbook-task', ['prepare', 'implement', 'review'], ABOUTS) } });
  const run = runObject({ id: ID(1), workflow: 'hornbook-task', status: 'running', origin: dir, codebase: { id: 'cb1' }, startedAt: 0 });
  const events = eventsFor({ prepare: { state: 'completed', ms: MIN }, implement: { state: 'running' } });
  const body = running(await render(dir, { fetchImpl: console_(dir, [{ run, events }], []) }));
  const runRow = rowOf(body, `run:shop:${ID(1)}`), track = rowOf(body, `track:shop:${ID(1)}`);
  assert.ok(runRow, 'the run row');
  assert.match(runRow, /<td class="run-step"><span class="live-dot" aria-hidden="true"><\/span>implement<\/td>/, 'the console drew the run: its row names the running step');
  assert.ok(track, 'its track row');
  assert.ok(body.indexOf(runRow) + runRow.length === body.indexOf(track), 'the track sits right under its run row');
  assert.match(track, /^<tr class="ov-track"/, 'the track row has its class');
  assert.match(track, /<td colspan="7">/, 'it spans the table');
  assert.deepEqual(steps(track).map((s) => [s.name, s.sign]), [['prepare', 'done'], ['implement', 'running'], ['review', 'not-yet']]);
  assert.ok(steps(track).every((s) => s.title === undefined), 'DH-1983: no step carries the browser\'s own hover title beside its bubble');
  // DH-1937: a click, tap or Enter on a step opens a bubble with its id, what it does and its state in plain words.
  assert.deepEqual(bubbles(track).map((b) => b.lines), [
    ['prepare', ABOUTS.prepare, 'State: done'], ['implement', ABOUTS.implement, 'State: running now'], ['review', 'no description', 'State: not yet'],
  ], 'each step\'s bubble: id, about or no description, state word');
  assert.match(track, /class="ov-step[^"]*ov-flowing[^"]*"[^>]*><details class="ov-tip"><summary><span class="sign-icon sign-running"/, 'the line into the running step flows');
  assert.match(track, /<span class="ov-step-id">implement<\/span>/, 'the running step names itself');
});

test('each step\'s sign is the summary of its own details element holding its bubble, without a hover title', async () => {
  const dir = fixture({ definitions: { 'hornbook-task': yaml('hornbook-task', ['prepare', 'implement', 'review'], ABOUTS) } });
  const body = running(await render(dir, { list: [listed(ID(1), 'hornbook-task', 'running', 'implement')] }));
  const track = rowOf(body, `track:shop:${ID(1)}`);
  const tips = bubbles(track);
  assert.equal(tips.length, 3, 'one details element per step');
  assert.equal(track.match(/<li class="ov-step/g).length, 3, 'and one step per details element');
  tips.forEach((t, i) => {
    const signs = steps(t.summary);
    assert.equal(signs.length, 1, `step ${i + 1}: its summary holds its sign alone`);
    assert.equal(signs[0].name, ['prepare', 'implement', 'review'][i], 'the sign keeps its accessible name');
    assert.equal(signs[0].title, undefined, 'and no hover title of the browser\'s own (DH-1983)');
  });
});

test('a run read only from the run list shows its definition\'s steps, only the named one with a state; none without a definition', async () => {
  const dir = fixture({ definitions: { 'hornbook-task': yaml('hornbook-task', ['prepare', 'implement', 'review'], ABOUTS) } });
  const list = [listed(ID(1), 'hornbook-task', 'running', 'implement'), listed(ID(2), 'hornbook-task', 'paused', 'review'), listed(ID(3), 'gone-flow', 'running', 'x')];
  const body = running(await render(dir, { list }));
  const live = steps(rowOf(body, `track:shop:${ID(1)}`));
  assert.deepEqual(live.map((s) => s.name), ['prepare', 'implement', 'review'], 'the steps in definition order');
  assert.equal(live[1].sign, 'running', 'the named step runs');
  assert.ok(live.every((s) => s.title === undefined), 'DH-1983: an unread step says so in its bubble, not in a hover title');
  assert.ok(!unescape(body).includes(OLD_UNREAD), 'the old console wording is gone');
  const paused = steps(rowOf(body, `track:shop:${ID(2)}`));
  assert.deepEqual(paused.map((s) => s.sign === 'paused'), [false, false, true], 'a paused run\'s named step waits');
  assert.ok(!paused.some((s) => s.sign === 'running'), 'nothing runs in a paused run');
  const read = `${UNREAD[0].toUpperCase()}${UNREAD.slice(1)}`;
  assert.deepEqual(bubbles(rowOf(body, `track:shop:${ID(1)}`)).map((b) => b.lines), [
    ['prepare', ABOUTS.prepare, read], ['implement', ABOUTS.implement, 'State: running now'], ['review', 'no description', read],
  ], 'a definition-only step\'s bubble: its about, and its state or where to read it');
  assert.ok(rowOf(body, `run:shop:${ID(3)}`), 'the run with no definition keeps its row');
  assert.equal(rowOf(body, `track:shop:${ID(3)}`), null, 'and gets no track');
});

test('a run with no task shows the first sentence of its workflow\'s about in its Title cell', async () => {
  const dir = fixture({ definitions: { 'hornbook-retro': RETRO } });
  const run = { ...runObject({ id: ID(4), workflow: 'hornbook-retro', status: 'running', codebase: { id: 'cb1' }, startedAt: 0, message: 'hb run hornbook-retro' }), current_step_name: 'evidence' };
  const body = running(await render(dir, { list: [run] }));
  const first = parseDefinition(RETRO, 'hornbook-retro').about.match(/^.*?[.!?](?=\s|$)/)[0];
  assert.match(first, /^Looks back over the last seven days/);
  const cells = [...rowOf(body, `run:shop:${ID(4)}`).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
  assert.equal(cells[1], first, 'the Title cell holds the about\'s first sentence');
});

const lane = (extra = {}) => ({
  v: 1, id: 'lane-7', integration: 'main', remote: 'origin', base: 'b'.repeat(40), worktree: path.join(TEST_TMP, 'lane-worktree'), at: new Date(T0 - 5 * MIN).toISOString(), pushed: null,
  steps: [{ task: 'DH-3', base: 'b'.repeat(40), reviewedHead: 'c'.repeat(40), merge: '3'.repeat(40), how: 'merged', samePatch: true },
    { task: 'DH-4', base: '3'.repeat(40), reviewedHead: 'd'.repeat(40), merge: '4'.repeat(40), how: 'merged', samePatch: true }],
  conflicts: [], ...extra,
});

test('the open lane is its own Running now row: tasks in lane order, its step, a counting clock and the landing page link', async () => {
  const body = running(await render(fixture({ lane: lane() })));
  assert.ok(!body.includes('Nothing running.'), 'the lane alone keeps the panel open');
  const row = rowOf(body, 'lane:shop:lane-7');
  assert.ok(row, 'the Landing row');
  assert.match(row, /^<tr class="ov-lane"/);
  assert.match(row, />Landing<\/a>/);
  const a = row.indexOf('href="/p/shop/task/DH-3"'), b = row.indexOf('href="/p/shop/task/DH-4"');
  assert.ok(a >= 0 && a < b, 'both tasks link, in lane order');
  assert.match(row, /<span class="ov-lane-stage">Full check · Waiting for checks<\/span>/, 'the current step');
  assert.ok(row.includes(`<time class="ticking" datetime="${new Date(T0 - 5 * MIN).toISOString()}">15 min 00 s</time>`), 'a clock counting from the lane\'s time');
  assert.match(row, /href="\/p\/shop\/workflows\/landing\/lane-7"/, 'a link to the landing page');
  assert.ok(!row.includes('/pipeline'), 'no Pipeline link');
  assert.match(row, /<span class="ov-tag">shop<\/span>/, 'All projects names the project');
});

test('an unreadable lane state is a note in Running now and draws no lane row; the page still opens', async () => {
  const body = running(await render(fixture({ lane: '{ not json' })));
  assert.match(body, /<li class="source-problem"><strong>Not shown:<\/strong> shop: the open lane&#39;s state cannot be read \(.+\)<\/li>/);
  assert.ok(!body.includes('ov-lane'), 'no lane row');
});

test('the flowing line stops under prefers-reduced-motion', () => {
  const reduce = [...OVERVIEW_VIEW.style.matchAll(/@media \(prefers-reduced-motion: reduce\)\{([^{}]*\{[^{}]*\})*\}/g)].map((m) => m[0]);
  assert.ok(reduce.some((r) => /\.ov-flowing[^{]*\{[^}]*animation:none/.test(r)), 'the flowing line is listed off under reduce');
  const flows = /@media \(prefers-reduced-motion: no-preference\)\{[^@]*\.ov-flowing[^{]*\{[^}]*animation:/.test(OVERVIEW_VIEW.style);
  assert.ok(flows, 'and moves only under no-preference');
});

// DH-1937: the page's bubble script, run under node:vm against a stub document of two step bubbles. The stub's
// elements answer `matches` and `contains` as the script uses them; `fire` hands an event to the document's listeners.
function tipsPage(script) {
  const listeners = {};
  const el = (cls, parent = null, rect = { left: 20, right: 200 }) => ({ cls, parent, open: false, style: {}, matches: (sel) => sel === `.${cls}`, getBoundingClientRect: () => rect,
    contains(t) { for (let x = t; x; x = x.parent) if (x === this) return true; return false; } });
  const page = el('page'), a = el('ov-tip', page), b = el('ov-tip', page), inside = el('ov-tip-box', a, { left: 300, right: 420 });
  a.querySelector = (sel) => (sel === '.ov-tip-box' ? inside : null);
  b.querySelector = () => null;
  const document = { documentElement: { clientWidth: 390 }, querySelectorAll: (sel) => (sel === '.ov-tip' ? [a, b] : []), addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); } };
  vm.runInNewContext(script, { document });
  const fire = (type, target, extra = {}) => { for (const fn of listeners[type] ?? []) fn({ type, target, ...extra }); };
  const open = (d) => { d.open = true; fire('toggle', d); };
  return { a, b, page, inside, fire, open };
}

test('an open bubble closes on Escape, on a click outside it and when another opens; a click inside keeps it open', async () => {
  const dir = fixture({ definitions: { 'hornbook-task': yaml('hornbook-task', ['prepare', 'implement'], ABOUTS) } });
  const page = await render(dir, { list: [listed(ID(1), 'hornbook-task', 'running', 'implement')] });
  const script = /<script id="ov-tips">([\s\S]*?)<\/script>/.exec(page)?.[1];
  assert.ok(script, 'the page carries its bubble script');
  assert.ok(page.lastIndexOf('</div>') < page.indexOf('<script id="ov-tips">'), 'after the live part, so a live update keeps it');
  let t = tipsPage(script);
  t.open(t.a);
  t.fire('keydown', t.page, { key: 'Enter' });
  assert.equal(t.a.open, true, 'another key keeps it open');
  t.fire('keydown', t.page, { key: 'Escape' });
  assert.equal(t.a.open, false, 'Escape closes it');
  t = tipsPage(script);
  t.open(t.a);
  t.fire('click', t.page);
  assert.equal(t.a.open, false, 'a click outside closes it');
  t = tipsPage(script);
  t.open(t.a);
  t.open(t.b);
  assert.deepEqual([t.a.open, t.b.open], [false, true], 'opening another closes the first');
  t = tipsPage(script);
  t.open(t.a);
  t.fire('click', t.inside);
  assert.equal(t.a.open, true, 'a click inside keeps it open');
  assert.equal(t.inside.style.translate, '-38px 0', 'a bubble past the window\'s right edge moves back inside a 390 px window');
});

test('the active model belongs to the row once, leaving the track free of labels', async () => {
  const dir = fixture({ definitions: {} });
  const run = runObject({ id: ID(1), workflow: 'hornbook-task', status: 'running', origin: dir, codebase: { id: 'cb1' }, startedAt: 0 });
  const events = eventsFor({ implement: { state: 'running', provider: 'codex', model: 'astra', effort: 'low' } });
  const body = running(await render(dir, { fetchImpl: console_(dir, [{ run, events }], []) }));
  assert.match(rowOf(body, `run:shop:${ID(1)}`), /implement · astra-resolved, requested astra, assigned low/);
  assert.doesNotMatch(rowOf(body, `track:shop:${ID(1)}`), /astra|assigned/);
});

// DH-2876: from here on, a run no console draws. `shortOf` is the one line a phone shows in place of the signs.
const shortOf = (track) => /<span class="ov-steps-short">([^<]*)<\/span>/.exec(track)?.[1] ?? null;
const FLOW = [['prepare', 'bash'], ['plan', 'prompt'], ['implement', 'prompt'], ['check', 'bash'], ['audit', 'prompt'], ['review', 'prompt'], ['finish', 'prompt']];
const FLOW_DIR = () => fixture({ definitions: { 'hornbook-task': mixed('hornbook-task', FLOW) } });

test('a run no console draws shows its finished steps finished and its skipped steps skipped, and a phone one short line', async () => {
  const dir = FLOW_DIR();
  const asked = [];
  const stepStates = (project, id) => { asked.push([project.key, id]); return { prepare: 'completed', plan: 'completed', implement: 'completed', check: 'completed', audit: 'skipped', review: 'running', finish: 'later-word' }; };
  const track = rowOf(running(await render(dir, { list: [listed(ID(1), 'hornbook-task', 'running', 'review')], stepStates })), `track:shop:${ID(1)}`);
  assert.deepEqual(steps(track).map((s) => [s.name, s.sign]), [['prepare', 'done'], ['plan', 'done'], ['implement', 'done'], ['check', 'done'], ['audit', 'skipped'], ['review', 'running'], ['finish', 'not-yet']]);
  assert.deepEqual(bubbles(track).map((b) => b.lines[2]).slice(3), ['State: done', 'State: skipped', 'State: running now', `${UNREAD[0].toUpperCase()}${UNREAD.slice(1)}`], 'a state this page does not know stays faded, never guessed');
  assert.deepEqual(asked, [['shop', ID(1)]], 'the run is asked for once');
  assert.equal(shortOf(track), '4 of 7 steps done', 'a skipped step is not done');
  assert.match(OVERVIEW_VIEW.style, /^\.ov-steps-short\{display:none\}$/m, 'a wide window shows the signs alone');
  assert.match(OVERVIEW_VIEW.style, /^@media \(max-width:760px\)\{\.ov-steps\{display:none\}\.ov-steps-short\{display:inline\}/m, 'a phone the line alone');
});

test('the run list says what runs now: a reading that lags never shows an older step as running', async () => {
  const at = async (states, step, status = 'running') => steps(rowOf(running(await render(FLOW_DIR(), { list: [listed(ID(1), 'hornbook-task', status, step)], stepStates: () => states })), `track:shop:${ID(1)}`)).map((s) => s.sign);
  const lagging = { prepare: 'completed', plan: 'completed', implement: 'running' };
  assert.deepEqual(await at(lagging, 'review'), ['done', 'done', 'not-yet', 'not-yet', 'not-yet', 'running', 'not-yet'], 'implement ended since: unknown, not running');
  assert.deepEqual(await at({ ...lagging, implement: 'completed', check: 'running' }, 'implement'), ['done', 'done', 'done', 'running', 'not-yet', 'not-yet', 'not-yet'], 'the reading is the newer one here');
  assert.deepEqual(await at(lagging, 'implement', 'paused'), ['done', 'done', 'paused', 'not-yet', 'not-yet', 'not-yet', 'not-yet'], 'a paused run\'s step waits');
});

// DH-2898: the line and the run's own page (`runSummary` in src/ui-workflows.mjs) say one number: the steps that are done
// of all the workflow has, scripts and later rounds included.
test('the short line counts the steps of a run as its own page does, and says nothing before they were read', async () => {
  const rounds = mixed('hornbook-task', [['prepare', 'bash'], ['implement', 'prompt'], ['answer', 'approval'], ['verify', 'bash'], ['review-r1', 'prompt'], ['fix-r1', 'prompt'], ['review-r2', 'prompt'], ['close', 'bash']]);
  const dir = fixture({ definitions: { 'hornbook-task': rounds } });
  const line = async (step, states) => shortOf(rowOf(running(await render(dir, { list: [listed(ID(1), 'hornbook-task', 'running', step)], stepStates: () => states })), `track:shop:${ID(1)}`));
  assert.equal(await line('prepare', { prepare: 'running' }), '0 of 8 steps done');
  assert.equal(await line('implement', { prepare: 'completed', implement: 'running' }), '1 of 8 steps done');
  assert.equal(await line('review-r1', { prepare: 'completed', implement: 'completed', answer: 'skipped', verify: 'completed', 'review-r1': 'running' }), '3 of 8 steps done', 'a skipped step is not done, as on the page of the run');
  assert.equal(await line('review-r1', null), null, 'the run list alone does not say what is done');
});

test('a run a console draws has the same count in its short line as on its own page', async () => {
  const dir = FLOW_DIR();
  const run = runObject({ id: ID(1), workflow: 'hornbook-task', status: 'running', origin: dir, codebase: { id: 'cb1' }, startedAt: 0 });
  const drawn = console_(dir, [{ run, events: eventsFor({ prepare: { state: 'completed', ms: MIN }, plan: { state: 'completed', ms: MIN }, implement: { state: 'running' } }) }], [{ name: 'hornbook-task', nodes: FLOW.map(([id, kind]) => ({ id, [kind]: 'x' })) }]);
  const track = rowOf(running(await render(dir, { fetchImpl: drawn })), `track:shop:${ID(1)}`);
  const signs = steps(track).map((s) => s.sign);
  assert.equal(shortOf(track), `${signs.filter((s) => s === 'done').length} of ${signs.length} steps done`);
  assert.equal(signs.filter((s) => s === 'done').length, 2);
});

test('only the newest five runs of a project are read, and a run a console draws needs no reading', async () => {
  const dir = FLOW_DIR();
  const list = Array.from({ length: 7 }, (_, i) => listed(ID(i + 1), 'hornbook-task', 'running', 'review', { startedAt: -i }));
  const asked = [];
  const stepStates = (_, id) => { asked.push(id); return null; };
  const body = running(await render(dir, { list, stepStates }));
  assert.deepEqual(asked, list.slice(0, 5).map((r) => r.id));
  assert.equal(body.match(/<tr class="ov-track"/g).length, 7, 'the others keep their faded track');
  asked.length = 0;
  const run = runObject({ id: ID(1), workflow: 'hornbook-task', status: 'running', origin: dir, codebase: { id: 'cb1' }, startedAt: 0 });
  await render(dir, { fetchImpl: console_(dir, [{ run, events: eventsFor({ prepare: { state: 'completed', ms: MIN }, plan: { state: 'running' } }) }], []), stepStates });
  assert.deepEqual(asked, [], 'the console drew it');
});

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
// A fake low-level reading: each call waits until the test answers it.
function heldReads() {
  const calls = [];
  const read = (dir, runId, opts) => new Promise((resolve, reject) => { calls.push({ dir, runId, opts, resolve, reject }); });
  return { calls, read, answer: async (i, states) => { calls[i].resolve({ id: calls[i].runId, nodes: Object.entries(states).map(([nodeId, state]) => ({ nodeId, state })) }); await settle(); } };
}

test('a reading that never answers does not hold the page: at most two at once, never a second one for the same run', async () => {
  assert.equal(typeof runState.stepStatesReader, 'function', 'the Overview has a reader of its own');
  const dir = FLOW_DIR();
  let clock = 0;
  const stop = new AbortController(), held = heldReads();
  const stepStates = runState.stepStatesReader({ read: held.read, now: () => clock, signal: stop.signal });
  const list = [1, 2, 3].map((i) => listed(ID(i), 'hornbook-task', 'running', 'review'));
  const signs = async (n) => steps(rowOf(running(await render(dir, { list, stepStates })), `track:shop:${ID(n)}`)).map((s) => s.sign);
  assert.deepEqual(await signs(1), ['not-yet', 'not-yet', 'not-yet', 'not-yet', 'not-yet', 'running', 'not-yet'], 'the page is drawn at once, the unread steps faded');
  clock += 60000;
  await signs(1);
  assert.deepEqual(held.calls.map((c) => [c.dir, c.runId]), [[dir, ID(1)], [dir, ID(2)]], 'two readings run, and an open one is never asked again');
  assert.equal(held.calls[0].opts.signal, stop.signal, 'a reading takes the page\'s stop signal');
  await held.answer(0, { prepare: 'completed', plan: 'completed' });
  assert.equal(held.calls[2].runId, ID(3), 'the third run\'s reading starts once one has ended');
  assert.deepEqual((await signs(1)).slice(0, 3), ['done', 'done', 'not-yet'], 'a later page shows what the reading said');
  assert.equal(held.calls.length, 3, 'an answer serves for 15 seconds');
  clock += 15000;
  held.calls[1].reject(new Error('archon exited 1'));
  await settle();
  await signs(1);
  assert.equal(held.calls[3].runId, ID(1), 'then the run is read again');
  held.calls[3].reject(new Error('archon exited 1'));
  await settle();
  assert.deepEqual((await signs(1)).slice(0, 2), ['done', 'done'], 'a failed reading keeps what was known');
  // The page stops: nothing new starts, and the open reading is waited for.
  const before = held.calls.length;
  stop.abort();
  clock += 60000;
  await signs(1);
  assert.equal(held.calls.length, before, 'a stopped page starts no reading');
  let ended = false;
  const settled = stepStates.settled().then(() => { ended = true; });
  await settle();
  assert.equal(ended, false, 'the open reading is still waited for');
  for (const c of held.calls) c.reject(new Error('the page stopped'));
  await settled;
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
  const dir = FLOW_DIR(), log = runLogFile(ID(1));
  log.add('workflow_start');
  log.add('node_start', 'implement');
  let clock = 0, failing = false;
  const asked = [];
  const stepStates = runState.stepStatesReader({ now: () => clock, read: async (_, id) => { asked.push(id); if (failing) throw new Error('archon exited 1'); return { id, nodes: [] }; } });
  const list = [{ ...listed(ID(1), 'hornbook-task', 'running', 'implement'), ...log.row }, listed(ID(2), 'hornbook-task', 'running', 'implement')];
  const count = async (ms) => { clock += ms; await render(dir, { list, stepStates }); await stepStates.settled(); return [ID(1), ID(2)].map((id) => asked.filter((x) => x === id).length); };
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

test('the Step of a running run follows its log while the run list is older; a paused run keeps the step the list names', async () => {
  const dir = FLOW_DIR(), log = runLogFile(ID(1)), runLog = runState.runLogs?.();
  const step = async (status = 'running') => />([^<>]*)<\/td>/.exec(/<td class="run-step">.*?<\/td>/.exec(rowOf(running(await render(dir, { list: [{ ...listed(ID(1), 'hornbook-task', status, 'implement'), ...log.row }], runLog })), `run:shop:${ID(1)}`))[0])[1].replaceAll(' · model unknown, effort unknown', '');
  assert.equal(await step(), 'implement', 'no log yet: the step the list names');
  log.add('node_start', 'implement');
  log.add('node_complete', 'implement');
  assert.equal(await step(), 'implement', 'between two steps the last one stands');
  log.add('node_start', 'review');
  assert.equal(await step(), 'review');
  log.add('node_start', 'audit');
  assert.equal(await step(), 'review, audit', 'two steps at once');
  assert.equal(await step('paused'), 'implement');
});

test("a run's log is found by its transcript_path too, and a workspace that is no absolute path leads to none", () => {
  const log = runLogFile(ID(1)), read = (fields) => runState.runLogs()({ id: ID(1), ...fields })?.step ?? null;
  log.add('node_start', 'implement');
  assert.equal(read(log.named), 'implement');
  // Read from the folder above it, the bare name would lead to the log. path.relative gives an absolute path between two Windows drives.
  const cwd = process.cwd();
  process.chdir(path.dirname(log.row.output_root));
  try {
    assert.equal(read({ output_root: path.basename(log.row.output_root) }), null);
  } finally {
    process.chdir(cwd);
  }
  assert.equal(read({}), null);
});

test('an answer that names another run says nothing about this one', async () => {
  assert.equal(typeof runState.stepStatesReader, 'function');
  const stepStates = runState.stepStatesReader({ read: async () => ({ id: ID(9), nodes: [{ nodeId: 'plan', state: 'completed' }] }), now: () => 0 });
  assert.equal(stepStates({ dir: '/x' }, ID(1)), null);
  await stepStates.settled();
  assert.equal(stepStates({ dir: '/x' }, ID(1)), null);
});

test('the page server answers the Overview while the reading runs, shows the steps afterwards, and ends the reading when it stops', async (t) => {
  const dir = install(snapshot('ui-overview-tracks', () => setup(1)));
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'hornbook-task', 'hornbook-task.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, mixed('hornbook-task', FLOW));
  const b = box('tracks-page');
  writeJournal(dir, b, [{ run: ID(1), task: 'DH-1' }]);
  const held = heldReads();
  let clock = T0;
  const log = runLogFile(ID(1));
  const run = { ...runObject({ id: ID(1), workflow: 'hornbook-task', status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: 0 }), current_step_name: 'review', ...log.row };
  const signals = new EventEmitter(), out = output();
  const runRead = (d, id, opts) => { opts.signal.addEventListener('abort', () => held.calls.at(-1).reject(new Error('stopped'))); return held.read(d, id, opts); };
  const done = startUi(t, [dir], optionsFor(b, out, { signals, extra: { now: () => new Date(clock), runList: async () => ({ runs: [run] }), runRead } }));
  const url = new URL('/overview', await readyUrl(out)).toString();
  const signs = async () => steps(rowOf(running(await readAt(url)), `track:project:${ID(1)}`) ?? rowOf(running(await readAt(url)), `track:[^:"]*:${ID(1)}`)).map((s) => s.sign);
  assert.equal((await signs())[1], 'not-yet', 'the page came while the reading was open');
  assert.equal(held.calls.length, 1);
  await held.answer(0, { prepare: 'completed', plan: 'completed' });
  assert.equal((await signs())[1], 'done');
  clock += 20000;
  log.add('node_start', 'finish');
  assert.equal((await signs()).at(-1), 'running', 'the step the log names, while the run list still names the one before');
  assert.equal(held.calls.length, 2, 'one more reading is open');
  signals.emit('SIGINT');
  assert.equal(await done, 0, 'the page stops with the reading');
});
