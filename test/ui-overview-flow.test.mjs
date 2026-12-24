// DH-1760: a project's Overview shows hb brief's flow facts (DH-1757) in one Flow row below its tasks-per-stage row,
// DH-2876: in a sentence of its own that names the stages it counts and repeats no number of the stage tiles. The
// view is called in-process over fake task-list, history and run-list reads, with DH-1757's in-memory fixture and its
// injected time. No server, network, browser or real Archon.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { runObject } from './ui-workflow-helpers.mjs';
import { NOW, OPEN, busy, even, rows, stages } from './flow-fixtures.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';

const RUN = { ...runObject({ id: 'run-1', workflow: 'hornbook-task', status: 'running', codebase: { id: 'cb1' }, message: 'Backlog task DH-1 (version x): Task 1' }), current_step_name: 'implement' };

// The shop project's page, over `history` (receipt rows, or an Error its read fails with) and DH-1757's open tasks.
function render(history, open = OPEN) {
  const p = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [{ id: 'DH-1', outcome: 'Acceptance' }], done: [], dir: path.join(TEST_TMP, 'ui-overview-flow-none') };
  const reads = [];
  const read = async (_, args) => {
    reads.push(args);
    if (args[0] === 'list') return { tasks: [...open, { id: 'DH-1', stage: 'ACCEPTANCE', title: 'Task 1' }] };
    if (args[0] === 'history') { if (history instanceof Error) throw history; return { history }; }
    throw new Error(`unexpected read ${args.join(' ')}`);
  };
  const ctx = { now: Date.parse(NOW), ownRuns: async () => ({ runs: [RUN] }) };
  const body = OVERVIEW_VIEW.route({ project: p, parts: ['p', 'shop', 'overview'], query: new URLSearchParams(), ctx, projects: [p], read, metrics: async () => { throw new Error('no metrics read expected'); } });
  return Promise.resolve(body).then((html) => ({ html, reads }));
}

const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const flowRow = (html) => {
  const m = html.match(/<section class="panel ov-flow"[^>]*>([\s\S]*?)<\/section>/g) ?? [];
  assert.equal(m.length, 1, 'one Flow row');
  return [...m[0].matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((x) => text(x[1]));
};
const order = (html, marks) => {
  const at = marks.map((s) => html.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `every part is drawn: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, `in the order ${marks.join(', ')}`);
};

test('Flow row explains a one-day shortfall even when landings lead over three days', async () => {
  const { html } = await render(rows([100, 91, 91], [90, 133, 134]));
  const lines = flowRow(html);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith('Last 3 days: 94 tasks started and 119 landed per day. Last 24 hours: 100 started and 90 landed, so landing is behind.'), lines[0]);
});

test('Flow row: below the stage row, started and landed per day, the last 24 hours and the estimate for the tasks from READY to VERIFY', async () => {
  const { html, reads } = await render(busy());
  const lines = flowRow(html);
  assert.equal(lines[0], 'Last 3 days: 50 tasks started and 20 landed per day. Last 24 hours: 50 started and 20 landed, so landing is behind. At 20 a day, the tasks from READY to VERIFY take about 5 days.');
  order(html, ['<section class="panel ov-needs"', '<section class="panel ov-stages"', '<section class="panel ov-flow"', '<section class="panel ov-running"']);
  // One history read pinned to the page's ledger revision, and the page's kept task list; nothing replays the ledger.
  assert.deepEqual(reads.filter((r) => r[0] === 'history'), [['history', '--ref', 'abc', '--no-fetch']]);
  assert.equal(reads.filter((r) => r[0] === 'list').length, 1, 'the kept task list is read once');
});

test('Bottleneck: the bottleneck fixture adds the bottleneck line with its advice, and a fixture that keeps up shows none', async () => {
  const lines = flowRow((await render(busy())).html);
  assert.equal(lines.length, 2);
  assert.equal(lines[1], 'Bottleneck: landing. Fewer tasks landed than started 2 days running. Land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds).');
  const kept = flowRow((await render(even())).html);
  assert.equal(kept.length, 1);
  assert.doesNotMatch(kept.join('\n'), /bottleneck|last 24 hours|landing is behind/i);
});

test('Unreadable: a failing history read shows one Flow unavailable line, and Needs you and Running now still render', async () => {
  const { html } = await render(new Error('history unreadable\nmore detail'));
  assert.deepEqual(flowRow(html), ['Flow: unavailable (history unreadable)']);
  order(html, ['<section class="panel ov-needs"', '<section class="panel ov-flow"', '<section class="panel ov-running"']);
  assert.match(html, /<li class="ov-card attention"[^>]*>[\s\S]*?href="\/p\/shop\/task\/DH-1"/, 'the Needs you card');
  assert.match(html, /<tr data-key="run:shop:run-1">/, 'the Running now row');
});

// DH-2876: tasks in every stage, each tile a count no other tile and no rate has.
test('The flow sentence says it counts tasks from READY to VERIFY and repeats no number of the stage tiles', async () => {
  const all = stages({ IDEA: 31, REFINING: 32, READY: 33, IMPLEMENTING: 34, REVIEW: 35, VERIFY: 36, ACCEPTANCE: 37, DONE: 38 });
  for (const history of [busy(), even()]) {
    const { html } = await render(history, all);
    const tiles = [...html.matchAll(/<span class="strip-count">(\d+)<\/span>/g)].map((m) => m[1]);
    assert.deepEqual(tiles, ['31', '32', '33', '34', '35', '36', '38'], 'the tiles, ACCEPTANCE with the page\'s own task');
    const said = flowRow(html).join(' ');
    assert.match(said, /the tasks from READY to VERIFY take about 7 days/);
    const numbers = said.match(/\d+/g);
    assert.deepEqual(numbers.filter((n) => tiles.includes(n)), [], `no tile's number again: ${said}`);
    assert.ok(!numbers.includes('138'), 'nor their sum, which matches nothing on the page');
  }
});

test('Without a pace the flow sentence says why it holds no estimate', async () => {
  const last = async (...args) => flowRow((await render(...args)).html)[0];
  assert.match(await last(busy(), []), /per day\. .*No task is between READY and VERIFY\.$/);
  assert.match(await last(rows([1, 1, 1], [0, 0, 0])), /^Last 3 days: 1 task started and 0 landed per day\. .* No estimate for the tasks from READY to VERIFY: nothing landed in 3 days\.$/);
});

// DH-2876: the pile-up mark (test/ui-overview-all-stages.test.mjs) reads the history beside the page's own reads.
test('All projects has no Flow row and asks the page\'s own reader for no history', async () => {
  const p = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-overview-flow-none') };
  const reads = [];
  const read = async (_, args) => { reads.push(args); return { tasks: [], history: [] }; };
  const html = await OVERVIEW_VIEW.route({ project: p, parts: ['overview'], query: new URLSearchParams(), ctx: { now: Date.parse(NOW), ownRuns: async () => ({ runs: [] }) }, projects: [p], read, metrics: async () => ({}) });
  assert.ok(!html.includes('ov-flow'));
  assert.ok(!reads.some((r) => r[0] === 'history'));
});

// DH-2898: the stage strip's pile-up mark is worked out from the whole history, so an unchanged page does not repeat it.
test('the pile is worked out once for two drawings of the same data, and again for new data or after ten minutes', async () => {
  const p = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-overview-flow-none') };
  let looks = 0;
  const receipts = () => [{ get type() { looks++; return 'claim'; }, task: 'S-1', at: NOW }];
  let history = receipts(), list = { tasks: stages({ VERIFY: 3 }) }, now = Date.parse(NOW);
  const draw = async () => {
    const before = looks;
    const html = await OVERVIEW_VIEW.route({ project: p, parts: ['overview'], query: new URLSearchParams(), ctx: { now, ownRuns: async () => ({ runs: [] }), history: () => history }, projects: [p], read: async () => list, metrics: async () => ({}) });
    return { counted: looks > before, mark: /class="strip-note" title="([^"]*)"/.exec(html)?.[1] };
  };
  const mark = '3 waiting, none moved on in 3 days';
  assert.deepEqual(await draw(), { counted: true, mark });
  now += 15_000;
  assert.deepEqual(await draw(), { counted: false, mark }, 'the same receipts and tasks');
  history = receipts();
  assert.deepEqual(await draw(), { counted: true, mark }, 'new receipts');
  list = { tasks: stages({ VERIFY: 4 }) };
  assert.deepEqual(await draw(), { counted: true, mark: mark.replace('3', '4') }, 'new tasks');
  now += 600_000;
  assert.deepEqual(await draw(), { counted: false, mark: mark.replace('3', '4') }, 'ten minutes on it still stands');
  now += 1;
  assert.equal((await draw()).counted, true, 'then it is worked out again');
});

test('the Overview says nothing about the age of the run list', async () => {
  const p = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-overview-flow-none') };
  for (const runs of [[RUN], []]) {
    const html = await OVERVIEW_VIEW.route({ project: p, parts: ['overview'], query: new URLSearchParams(), ctx: { now: Date.parse(NOW), ownRuns: async () => ({ runs, ageMs: 23_000 }) }, projects: [p], read: async () => ({ tasks: [] }), metrics: async () => ({}) });
    assert.ok(html.includes('id="running-now"'));
    assert.doesNotMatch(html, /Run list read|23 s/);
  }
});
