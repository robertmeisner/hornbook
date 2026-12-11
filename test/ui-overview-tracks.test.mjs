// DH-1779: the Overview's Running now shows all work in motion: each run's steps as a track under its row, a run with no
// task titled by its workflow's about, and the open lane as its own row. The view is called in-process on a fixture
// project folder (installed definitions and lane state files) over a fake run list and, where a step graph is drawn, a
// fake console answering in-process; the page clock is fixed. No server, network, git, task script or Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { MIN, T0, eventsFor, runObject } from './ui-workflow-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { parseDefinition } from '../src/workflow-definitions.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';

const UNREAD = "state not read: the console reads each step's state";
const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const RETRO = fs.readFileSync(new URL('../components/workflows/hornbook-retro/hornbook-retro.yaml', import.meta.url), 'utf8');
let n = 0;

// A workflow file with steps `ids`, each a script step.
const yaml = (name, ids) => `name: ${name}\nnodes:\n${ids.map((id) => `  - id: ${id}\n    bash: |\n      true\n`).join('')}`;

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
function render(dir, { list = [], fetchImpl = null } = {}) {
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const ctx = { now: T0 + 10 * MIN, ownRuns: async () => ({ runs: list }), ...(fetchImpl ? { consoleUrl: 'http://console.test', fetchImpl } : {}) };
  const read = async (p, args) => (args?.[0] === 'history' ? { history: [] } : { tasks: [{ id: 'DH-1', title: 'Task 1' }] });
  return OVERVIEW_VIEW.route({ project, parts: ['overview'], query: new URLSearchParams(), ctx, projects: [project], read, metrics: async () => { throw new Error('no metrics read expected'); } });
}

const running = (body) => { const m = /<section class="ov-panel ov-running"[^>]*>([\s\S]*?)<\/section>/.exec(body); assert.ok(m, 'the Running now panel'); return m[1]; };
const rowOf = (html, key) => { const m = new RegExp(`<tr[^>]*data-key="${key}"[^>]*>([\\s\\S]*?)</tr>`).exec(html); return m?.[0] ?? null; };
// Each step of a track: its sign class, hover and accessible name.
const steps = (row) => [...row.matchAll(/<span class="sign-icon sign-([a-z-]+)"([^>]*)>/g)].map(([, sign, attrs]) => ({
  sign, title: /title="([^"]*)"/.exec(attrs)?.[1].replaceAll('&#39;', "'"), name: /aria-label="([^"]*)"/.exec(attrs)?.[1],
}));
const listed = (id, workflow, status, step, extra = {}) => ({ ...runObject({ id, workflow, status, codebase: { id: 'cb1' }, startedAt: 0, message: 'Backlog task DH-1 (version x): Task 1', ...extra }), current_step_name: step });

test('a run whose step graph the page drew shows its steps under its row in graph order: done, running, not yet', async () => {
  const dir = fixture({ definitions: { 'hornbook-task': yaml('hornbook-task', ['prepare', 'implement', 'review']) } });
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
  assert.ok(steps(track).every((s) => s.title === s.name), 'each step hovers its id');
  assert.match(track, /class="ov-step[^"]*ov-flowing[^"]*"[^>]*><span class="sign-icon sign-running"/, 'the line into the running step flows');
  assert.match(track, /<span class="ov-step-id">implement<\/span>/, 'the running step names itself');
});

test('a run read only from the run list shows its definition\'s steps, only the named one with a state; none without a definition', async () => {
  const dir = fixture({ definitions: { 'hornbook-task': yaml('hornbook-task', ['prepare', 'implement', 'review']) } });
  const list = [listed(ID(1), 'hornbook-task', 'running', 'implement'), listed(ID(2), 'hornbook-task', 'paused', 'review'), listed(ID(3), 'gone-flow', 'running', 'x')];
  const body = running(await render(dir, { list }));
  const live = steps(rowOf(body, `track:shop:${ID(1)}`));
  assert.deepEqual(live.map((s) => s.name), ['prepare', 'implement', 'review'], 'the steps in definition order');
  assert.equal(live[1].sign, 'running', 'the named step runs');
  for (const s of [live[0], live[2]]) assert.equal(s.title, `${s.name}: ${UNREAD}`, `${s.name} is not read`);
  const paused = steps(rowOf(body, `track:shop:${ID(2)}`));
  assert.deepEqual(paused.map((s) => s.sign === 'paused'), [false, false, true], 'a paused run\'s named step waits');
  assert.ok(!paused.some((s) => s.sign === 'running'), 'nothing runs in a paused run');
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

test('the open lane is its own Running now row: tasks in lane order, its stage, a counting clock and the Pipeline link', async () => {
  const body = running(await render(fixture({ lane: lane() })));
  assert.ok(!body.includes('Nothing running.'), 'the lane alone keeps the panel open');
  const row = rowOf(body, 'lane:shop:lane-7');
  assert.ok(row, 'the Open lane row');
  assert.match(row, /^<tr class="ov-lane"/);
  assert.match(row, /Open lane/);
  const a = row.indexOf('href="/p/shop/task/DH-3"'), b = row.indexOf('href="/p/shop/task/DH-4"');
  assert.ok(a >= 0 && a < b, 'both tasks link, in lane order');
  assert.match(row, /<span class="ov-lane-stage">prepared<\/span>/, 'the recorded stage');
  assert.ok(row.includes(`<time class="ticking" datetime="${new Date(T0 - 5 * MIN).toISOString()}">15 min 00 s</time>`), 'a clock counting from the lane\'s time');
  assert.match(row, /href="\/p\/shop\/pipeline"/, 'a link to the Pipeline page');
  assert.match(row, /<span class="ov-tag">shop<\/span>/, 'All projects names the project');
});

test('an unreadable lane state is a note in Running now and draws no lane row; the page still opens', async () => {
  const body = running(await render(fixture({ lane: '{ not json' })));
  assert.match(body, /<li class="source-problem"><strong>Not shown:<\/strong> shop: the open lane&#39;s state cannot be read \([^)]+\)<\/li>/);
  assert.ok(!body.includes('ov-lane'), 'no lane row');
});

test('the flowing line stops under prefers-reduced-motion', () => {
  const reduce = [...OVERVIEW_VIEW.style.matchAll(/@media \(prefers-reduced-motion: reduce\)\{([^{}]*\{[^{}]*\})*\}/g)].map((m) => m[0]);
  assert.ok(reduce.some((r) => /\.ov-flowing[^{]*\{[^}]*animation:none/.test(r)), 'the flowing line is listed off under reduce');
  const flows = /@media \(prefers-reduced-motion: no-preference\)\{[^@]*\.ov-flowing[^{]*\{[^}]*animation:/.test(OVERVIEW_VIEW.style);
  assert.ok(flows, 'and moves only under no-preference');
});
