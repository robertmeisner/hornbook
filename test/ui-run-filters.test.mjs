// DH-2878: the Workflows list finds every run of a task however its number is typed, and a cancelled run is shown as
// cancelled in the list, on its page and under its own filter. In-process over a project folder holding a run journal and
// run records under a test Archon home; Archon's run list is a stand-in. No network, console, browser or real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setEnv } from './archon-homes-fixture.mjs';
import { statePath } from '../src/names.mjs';
import { LIMITS, WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { T0, box, iso, MIN, writeJournal } from './ui-workflow-helpers.mjs';

const run = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The rows as writeJournal takes them, `n` naming the run, its artifacts folder where a page reads it.
function project(t, rows, active = []) {
  const b = box('filters');
  setEnv(t, 'ARCHON_HOME', b.root);
  const dir = path.join(b.root, 'shop');
  fs.mkdirSync(path.join(dir, '.hornbook'), { recursive: true });
  writeJournal(dir, b, rows.map(({ n, record, ...r }) => {
    const artifacts = path.join(b.root, 'artifacts', 'runs', run(n));
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: run(n), workflow: 'hornbook-task', startedAt: iso(-60 * MIN), completedAt: iso(-n * MIN), ...record }));
    return { run: run(n), at: iso(-n * MIN), verdict: 'passed', record: false, ...r, rowExtra: { artifacts, ...r.rowExtra } };
  }));
  const ctx = { now: T0, ownRuns: async () => ({ runs: active.map((n) => ({ id: run(n), status: 'running', workflow_name: 'hornbook-task', started_at: iso(-MIN) })) }) };
  const view = (parts, query, extra) => WORKFLOWS_VIEW.route({ project: { key: 'shop', name: 'shop', dir }, parts: ['p', 'shop', 'workflows', ...parts], query: new URLSearchParams(query), ctx: { ...ctx, ...extra } });
  return { dir, list: (query, extra) => view([], query, extra), page: (n) => view(['run', run(n)], '') };
}
const listed = (html) => [...html.matchAll(/<tr data-run="(\d+)-/g)].map((m) => Number(m[1]));
const text = (html) => html.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const card = (html) => text(html.slice(html.indexOf('id="outcome"'), html.indexOf('<details class="wf-fold">')).replace(/<details class="more">[\s\S]*?<\/details>/g, ''));
const rowOf = (html, n) => html.slice(html.indexOf(`<tr data-run="${run(n)}"`)).split('</tr>')[0];

test('the task filter finds every run of a task, one started again after a stop too, by its number or in any case', async (t) => {
  const p = project(t, [
    { n: 1, launch: false },
    { n: 2, task: 'DH-12', verdict: 'blocked', record: { nodes: { implement: 'failed' } } },
    { n: 3, task: 'DH-112' }, { n: 4, task: 'DH-1' },
    { n: 5, task: 'DH-120' },
  ], [6]);
  // hb starts a stopped build again with the task in its delivery launch only.
  for (const n of [1, 6]) fs.appendFileSync(statePath(p.dir, 'runs.jsonl'), `${JSON.stringify({ launch: `again-${n}`, run: run(n), workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-12' } })}\n`);
  for (const typed of ['DH-12', 'dh-12', '12']) {
    const html = await p.list({ task: typed });
    assert.deepEqual(listed(html), [6, 1, 2], `the runs of DH-12 for ${typed}`);
    assert.ok(html.includes(`name="task" value="${typed}"`), 'the box keeps what was typed');
    assert.ok(rowOf(html, 1).includes('>DH-12</a>'), 'the row names the same task as the filter');
  }
  assert.deepEqual(listed(await p.list({ task: '2' })), [], 'part of a number is no match');
});

const STOPS = [
  // The newer run of DH-1, started after both cancellations.
  { n: 1, task: 'DH-1', record: { nodes: { load: 'completed' } } },
  { n: 2, task: 'DH-1', verdict: 'failed', rowExtra: { cancelledBy: 'human:pat' }, record: { status: 'cancelled', nodes: { load: 'completed', implement: 'failed' },
    nodeErrors: { implement: "Bash node 'implement' failed [exit 1]: The lock file is missing. Run the install first." } } },
  { n: 3, task: 'DH-1', verdict: 'blocked', rowExtra: { cancelledBy: 'name not supplied' }, record: { status: 'cancelled', nodes: { load: 'completed', implement: 'running' }, problems: ['gate final-gate is absent'] } },
  { n: 4, task: 'DH-2', verdict: 'blocked', rowExtra: { stopped: 'daily limit reached: 5 of 5 runs' }, record: { status: 'cancelled', stopped: 'daily limit reached: 5 of 5 runs', nodes: { load: 'completed', implement: 'running' } } },
  { n: 5, task: 'DH-3', verdict: 'blocked', record: { status: 'cancelled', nodes: { load: 'completed', implement: 'failed' }, nodeErrors: { implement: "Bash node 'implement' failed [exit 1]: The lock file is missing." } } },
  { n: 6, task: 'DH-4', verdict: 'interrupted', rowExtra: { signal: 'SIGTERM' }, record: { status: 'cancelled', nodes: { load: 'completed', implement: 'running' } } },
  { n: 7, task: 'DH-5', verdict: 'failed', record: { status: 'failed', nodes: { implement: 'failed' } } },
];
// The journal is written oldest first, so a run launched later stands later in it.
const stops = (t) => project(t, [...STOPS].reverse());

test('the Cancelled filter holds the cancelled runs, and Blocked, Failed and Interrupted hold only their own', async (t) => {
  const p = stops(t);
  const all = await p.list({});
  assert.match(all, /<a class="fchip" href="[^"]*verdict=cancelled"[^>]*>Cancelled<\/a>/, 'the list offers the filter');
  for (const n of [2, 3]) assert.match(rowOf(all, n), /sign-stopped">.*?<\/span>Cancelled<\/span>/, `run ${n} wears the grey sign`);
  const found = {};
  for (const verdict of ['cancelled', 'blocked', 'failed', 'interrupted', 'passed']) found[verdict] = listed(await p.list({ verdict }));
  assert.deepEqual(found, { cancelled: [2, 3], blocked: [4, 5], failed: [7], interrupted: [6], passed: [1] });
  const small = { limits: { ...LIMITS, recent: 1 } };
  assert.deepEqual([listed(await p.list({ verdict: 'cancelled' }, small)), listed(await p.list({ verdict: 'cancelled', page: '2' }, small))], [[2], [3]], 'the filter applies before the pages are cut');
});

test("a cancelled run's page says who cancelled it, or that this was not recorded, and leads to the task's newer run", async (t) => {
  const p = stops(t);
  const named = await p.page(2), unnamed = await p.page(3);
  for (const html of [named, unnamed]) {
    assert.match(html, /<h1>hornbook-task <span class="sign sign-stopped">.*?<\/span>Cancelled<\/span><\/h1>/);
    const outcome = html.slice(html.indexOf('id="outcome"'), html.indexOf('<details class="wf-fold">'));
    assert.ok(outcome.includes(`href="/p/shop/workflows/run/${run(1)}"`), 'the newer run is linked');
  }
  assert.match(card(named), /Cancelled by human:pat after the step implement had failed: The lock file is missing\./);
  assert.match(card(unnamed), /Cancelled; who did it was not recorded\./);
  assert.ok(!text(unnamed).includes('name not supplied'));
});

test('a run a limit stopped, and one that failed before an unnamed cancellation, stay blocked with their own cause', async (t) => {
  const p = stops(t);
  for (const [n, why] of [[4, /hb stopped the run at a limit: daily limit reached: 5 of 5 runs\./], [5, /The step implement failed: The lock file is missing\./]]) {
    const html = await p.page(n);
    assert.match(html, /<h1>hornbook-task <span class="sign sign-failed">/, `run ${n} is blocked`);
    assert.match(card(html), why);
  }
});
