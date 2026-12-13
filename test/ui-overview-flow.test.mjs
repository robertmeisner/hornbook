// DH-1760: a project's Overview shows hb brief's flow facts (DH-1757) in one Flow row below its tasks-per-stage row. The
// view is called in-process over fake task-list, history and run-list reads, with DH-1757's in-memory fixture and its
// injected time. No server, network, browser or real Archon.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { runObject } from './ui-workflow-helpers.mjs';
import { NOW, OPEN, busy, even, rows } from './flow-fixtures.mjs';
import { flowFacts, flowLines } from '../src/flow-pace.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';

const RUN = { ...runObject({ id: 'run-1', workflow: 'hornbook-task', status: 'running', codebase: { id: 'cb1' }, message: 'Backlog task DH-1 (version x): Task 1' }), current_step_name: 'implement' };

// The shop project's page, over `history` (receipt rows, or an Error its read fails with) and DH-1757's open tasks.
function render(history) {
  const p = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [{ id: 'DH-1', outcome: 'Acceptance' }], done: [], dir: path.join(TEST_TMP, 'ui-overview-flow-none') };
  const reads = [];
  const read = async (_, args) => {
    reads.push(args);
    if (args[0] === 'list') return { tasks: [...OPEN, { id: 'DH-1', stage: 'ACCEPTANCE', title: 'Task 1' }] };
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
  assert.ok(lines[0].includes('started 94/day, landed 119/day; VERIFY 70; last 24 hours: 90 landed, 100 started, landing is behind'));
});

test('Flow row: below the stage row, started and landed per day, VERIFY with the last 24 hours and the estimate, as flowLines says', async () => {
  const { html, reads } = await render(busy());
  const lines = flowRow(html);
  assert.deepEqual(lines, flowLines(flowFacts(busy(), OPEN, NOW)));
  assert.match(lines[0], /started 50\/day/);
  assert.match(lines[0], /landed 20\/day/);
  assert.match(lines[0], /VERIFY 70; last 24 hours: 20 landed, 50 started, landing is behind/);
  assert.match(lines[0], /estimate: about 5 days for 100 open tasks at 20\/day/);
  order(html, ['<section class="panel ov-needs"', '<section class="panel ov-stages"', '<section class="panel ov-flow"', '<section class="panel ov-running"']);
  // One history read pinned to the page's ledger revision, and the page's kept task list; nothing replays the ledger.
  assert.deepEqual(reads.filter((r) => r[0] === 'history'), [['history', '--ref', 'abc', '--no-fetch']]);
  assert.equal(reads.filter((r) => r[0] === 'list').length, 1, 'the kept task list is read once');
});

test('Bottleneck: the bottleneck fixture adds DH-1757\'s bottleneck line, and a fixture that keeps up shows none', async () => {
  const lines = flowRow((await render(busy())).html);
  assert.equal(lines.length, 2);
  assert.equal(lines[1], flowLines(flowFacts(busy(), OPEN, NOW))[1]);
  assert.match(lines[1], /^bottleneck: landing \(fewer landed than started 2 days running, VERIFY 70\)/);
  const kept = flowRow((await render(even())).html);
  assert.deepEqual(kept, flowLines(flowFacts(even(), OPEN, NOW)));
  assert.equal(kept.length, 1);
  assert.doesNotMatch(kept.join('\n'), /bottleneck|last 24 hours|landing is behind|landing behind starts/);
});

test('Unreadable: a failing history read shows one Flow unavailable line, and Needs you and Running now still render', async () => {
  const { html } = await render(new Error('history unreadable\nmore detail'));
  assert.deepEqual(flowRow(html), ['Flow: unavailable (history unreadable)']);
  order(html, ['<section class="panel ov-needs"', '<section class="panel ov-flow"', '<section class="panel ov-running"']);
  assert.match(html, /<li class="ov-card attention"[^>]*>[\s\S]*?href="\/p\/shop\/task\/DH-1"/, 'the Needs you card');
  assert.match(html, /<tr data-key="run:shop:run-1">/, 'the Running now row');
});

test('All projects has no Flow row and reads no history', async () => {
  const p = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-overview-flow-none') };
  const reads = [];
  const read = async (_, args) => { reads.push(args); return { tasks: [], history: [] }; };
  const html = await OVERVIEW_VIEW.route({ project: p, parts: ['overview'], query: new URLSearchParams(), ctx: { now: Date.parse(NOW), ownRuns: async () => ({ runs: [] }) }, projects: [p], read, metrics: async () => ({}) });
  assert.ok(!html.includes('ov-flow'));
  assert.ok(!reads.some((r) => r[0] === 'history'));
});
