// DH-2276: a reviewed task's card in the Tasks board's VERIFY column says whether it can land: "ready to land", or "in
// conflict" with the files and how long ago the landing left it out, from the open lane's conflicts and those of lanes
// closed in the last 24 hours. Pure renders of boardView on a fixture project folder under TEST_TMP holding lane state
// files, with a stubbed task read and a fixed clock. No server, network, git, task script or Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { laneState } from '../src/lane.mjs';
import { boardView } from '../src/ui-board.mjs';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const ago = (hours) => new Date(NOW - hours * 3600_000).toISOString();
const sha = (c) => c.repeat(40);
let n = 0;

// A project folder of its own with `lane` as the open lane's state and `closed` as closed lanes' records.
function fixture({ lane = null, closed = [] } = {}) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const write = (rel, value) => { const f = statePath(dir, 'integration', 'lane', ...rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(value)); };
  if (lane) write(['current.json'], lane);
  closed.forEach((l, i) => write([`closed-${i}`, 'lane.json'], l));
  return dir;
}

const openLane = (steps, conflicts) => ({
  v: 1, id: 'lane-1', integration: 'main', remote: 'origin', base: sha('b'), worktree: path.join(TEST_TMP, 'lane-worktree'), at: ago(3), pushed: null,
  steps: steps.map((task, i) => ({ task, base: sha('b'), reviewedHead: sha('c'), merge: sha(String(i + 1)), how: 'merged', samePatch: true })),
  conflicts, result: null,
});
const task = (id, stage = 'VERIFY', extra = {}) => ({ id, title: `Title ${id}`, stage, ...extra });

// The board as the Tasks page draws it: the open lane from laneState, as the page reads it.
function board(dir, tasks) {
  let lane = null;
  try { lane = laneState(dir); } catch { /* no open lane */ }
  return boardView({ key: 'shop', name: 'shop', ledger: 'abc', dir, needsYou: [], agentQueue: [] },
    { read: () => ({ tasks }), now: NOW, dates: () => new Map(), lane });
}
const column = (body, stage) => /<section class="stage-col[^"]*" data-stage="([^"]+)"[\s\S]*?<\/section>/g[Symbol.match](body).find((s) => s.includes(`data-stage="${stage}"`)) ?? '';
const card = (body, id, stage = 'VERIFY') => column(body, stage).split('</li><li').find((c) => c.includes(`>${id}</a>`)) ?? assert.fail(`a ${stage} card for ${id}`);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('a VERIFY card without a conflict is ready to land', () => {
  const body = board(fixture(), [task('DH-1'), task('DH-2', 'REVIEW')]);
  assert.match(text(card(body, 'DH-1')), /ready to land/);
  assert.doesNotMatch(card(body, 'DH-1'), /in conflict/);
  assert.doesNotMatch(card(body, 'DH-2', 'REVIEW'), /ready to land|in conflict/, 'only VERIFY cards carry the mark');
});

test("an open lane's conflict marks its card", () => {
  const dir = fixture({ lane: openLane(['DH-1'], [{ task: 'DH-3', files: ['src/a.mjs', 'docs/b.md'], record: 'hand-off.md', at: ago(2) }]) });
  const body = board(dir, [task('DH-1'), task('DH-3'), task('DH-4')]);
  const mark = card(body, 'DH-3');
  assert.match(text(mark), /in conflict on src\/a\.mjs docs\/b\.md · left out 2h ago/);
  assert.match(mark, /<time datetime="2026-12-10T10:00:00.000Z" title="10 Dec 2026, 10:00 UTC">2h ago<\/time>/, 'the exact UTC time on hover');
  assert.doesNotMatch(mark, /ready to land/);
  assert.match(text(card(body, 'DH-4')), /ready to land/, 'a task the lane did not leave out is ready');
});

test("a recent closed lane's conflict marks its card", () => {
  const files = Array.from({ length: 6 }, (_, i) => `src/file-${i + 1}.mjs`);
  const closed = [{ id: 'old', outcome: 'dropped', steps: [{ task: 'DH-9' }], closed: ago(1), conflicts: [
    { task: 'DH-11', files, at: ago(5) }, { task: 'DH-12', files: ['w.mjs'], at: ago(25) }] }];
  const body = board(fixture({ closed }), [task('DH-11'), task('DH-12')]);
  const mark = card(body, 'DH-11');
  assert.match(text(mark), /in conflict on .* · left out 5h ago/);
  // A long file list folds, never cut off: every file is in the card.
  for (const f of files) assert.ok(mark.includes(`<code>${f}</code>`), `${f} is listed`);
  assert.match(mark, /<details class="fold"><summary>[^<]*more[^<]*<\/summary>/, 'the files past the first few fold');
  assert.match(text(card(body, 'DH-12')), /ready to land/, 'a conflict older than 24 hours no longer holds its task');
});

test('lane steps and parents carry no mark', () => {
  const dir = fixture({ lane: openLane(['DH-1', 'DH-2'], [{ task: 'DH-2', files: ['a.mjs'], at: ago(1) }]) });
  const body = board(dir, [task('DH-1'), task('DH-2'), task('DH-5', 'VERIFY', { children: ['DH-6'] }), task('DH-6')]);
  for (const id of ['DH-1', 'DH-2', 'DH-5']) assert.doesNotMatch(card(body, id), /ready to land|in conflict/, `${id} shows neither mark`);
  assert.match(text(card(body, 'DH-6')), /ready to land/);
});
