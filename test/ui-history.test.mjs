// DH-1389: the task page's History card reads as a timeline of stage groups, decisions and folded workflow runs, with the
// raw receipts behind a closed "All receipts" disclosure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyCard } from '../src/ui-history.mjs';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const RUN1 = '383bdb18-2b1e-4762-8679-05687019154b';
const RUN2 = '48c34919-312c-43d0-ac27-569f710c8281';
let minute = 0;
// One history row as `hb task history --json` gives it, each one minute after the one before.
const row = (type, id, outcome = null) => ({
  type, at: new Date(NOW - (100 - minute++) * 60000).toISOString(), outcome, role: 'r', receipt: `receipts/DH-1/${minute}-${type}.json`,
  actor: { kind: id.startsWith('archon:') ? 'workflow-node' : id.startsWith('human:') ? 'human' : 'agent', id },
});
const node = (run, step) => `archon:${run}:${step}`;
const HISTORY = [
  row('draft', 'claude:dh-coordinator'),
  row('draft', node(RUN1, 'draft-r1')),
  row('grill', node(RUN1, 'grill-structure-r1')),
  row('grill', node(RUN1, 'grill-scope-r1')),
  row('recheck', node(RUN2, 'recheck-r2')),
  row('po-decision', 'claude:dh-coordinator', 'approve'),
  row('claim', 'claude:builder'),
  row('run', 'claude:builder', 'passed'),
  row('checkpoint', 'human:robert'),
  row('review', node(RUN2, 'review-code-r1')),
  row('verify', 'claude:dh-coordinator', 'passed'),
  row('owner-decision', 'human:robert', 'reject'),
  row('claim', 'claude:builder'),
  row('owner-decision', 'human:robert', 'accept'),
];
const html = historyCard(HISTORY, NOW);
const [timeline, raw = ''] = html.split('<details');
const entries = [...timeline.matchAll(/<li class="tl-entry[^"]*">([\s\S]*?)<\/li>/g)].map((m) => m[0]);

test('criterion 1: stage groups follow the receipts in order, a rejection leading back to IMPLEMENTING', () => {
  const headings = [...timeline.matchAll(/<h3 class="tl-heading">([A-Z]+)<\/h3>/g)].map((m) => m[1]);
  assert.deepEqual(headings, ['REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'IMPLEMENTING', 'DONE']);
});

test('criterion 2: decisions and a pause are marked entries naming their outcome', () => {
  const marked = entries.filter((e) => e.startsWith('<li class="tl-entry mark">'));
  for (const word of ['approve', 'accept', 'reject', 'pause']) {
    assert.ok(marked.some((e) => new RegExp(`\\b${word}\\b`).test(e)), `a marked entry names ${word}`);
  }
  assert.equal(marked.length, 4, 'the po-decision, both owner-decisions and the checkpoint, nothing else');
});

test('criterion 3: one run and round fold into one plain-words entry; agents and people stay one entry each', () => {
  assert.equal(entries.filter((e) => e.includes('Groom run 383bdb18, round 1: a draft and 2 grills')).length, 1);
  assert.equal(entries.filter((e) => e.includes('Groom run 48c34919, round 2: a recheck')).length, 1, 'a second run is its own entry');
  assert.equal(entries.filter((e) => e.includes('Review run 48c34919, round 1: a review')).length, 1, 'a review step is named Review');
  assert.equal(entries.filter((e) => e.includes('claude:builder')).length, 3, 'two claims and a run, one entry each');
  assert.equal(entries.length, 12, 'fourteen receipts, three of them folded into one entry');
});

test('criterion 4: no full workflow-node id outside the raw list, relative times, and the closed raw list', () => {
  assert.doesNotMatch(timeline, /archon:[0-9a-f-]{36}:/, 'no full workflow-node id in the timeline');
  for (const e of entries) {
    const time = e.match(/<time datetime="([^"]+)" title="([^"]+)">([^<]+)<\/time>/);
    assert.ok(time, `the entry has a time: ${e}`);
    assert.equal(time[1], time[2]);
    assert.match(time[2], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'the title is the full ISO time');
    assert.match(time[3], /^(just now|\d+ (min|h|d) ago)$/, 'the text is relative');
  }
  const last = HISTORY.at(-1).at;
  assert.ok(entries.at(-1).includes(`title="${last}">1 h ago</time>`), 'the latest entry carries its own time');
  assert.ok(entries.find((e) => e.includes('383bdb18')).includes(`title="${HISTORY[3].at}"`), "a folded entry shows its latest receipt's time");
  assert.ok(raw.startsWith(' class="all-receipts"><summary>All receipts (14)</summary>'), 'a closed disclosure titled with the count');
  assert.doesNotMatch(raw.slice(0, raw.indexOf('>')), /\bopen\b/, 'the disclosure is closed');
  assert.equal([...raw.matchAll(/<li class="history-row">/g)].length, 14, 'every receipt is a raw row');
  for (const r of HISTORY) assert.ok(raw.includes(`<span class="who">${r.actor.id}</span>`), `the raw list keeps ${r.actor.id}`);
  assert.match(historyCard([], NOW), /No receipts\./, 'an empty history says so');
  assert.doesNotMatch(historyCard([], NOW), /<details/, 'and has no disclosure');
});

test('a relative time reads "5 min ago" against the fixed now', () => {
  const at = new Date(NOW - 5 * 60000).toISOString();
  assert.match(historyCard([{ type: 'claim', at, actor: { kind: 'agent', id: 'claude:x' }, outcome: null }], NOW), new RegExp(`<time datetime="${at}" title="${at}">5 min ago</time>`));
});
