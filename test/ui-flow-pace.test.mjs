// What Live tells of the pace of a project's work, without a page: its sentences (DH-1760, DH-2876), the stage where work
// piles up (DH-2196), that mark kept for the same receipts and tasks (DH-2898), and the history read beside the pages.
import assert from 'node:assert/strict';
import test from 'node:test';
import { NOW, OPEN, at, busy, even, rows, stages } from './flow-fixtures.mjs';
import { flowFacts, ledgerHistory, pileUp } from '../src/flow-pace.mjs';
import { historyReader } from '../src/ui-backlog-history.mjs';
import { flowSentences } from '../src/ui-flow-words.mjs';
import { keptPile } from '../src/ui-work-facts.mjs';

const said = (history, tasks = OPEN) => flowSentences(flowFacts(history, tasks, NOW));

test('the pace names what started and landed, a landing that is behind, the estimate or why there is none, and the bottleneck', () => {
  assert.deepEqual(said(busy()), [
    'Last 3 days: 50 tasks started and 20 landed per day. Last 24 hours: 50 started and 20 landed, so landing is behind. At 20 a day, the tasks from “Ready” to “Waiting to land” take about 5 days.',
    'Bottleneck: landing. Fewer tasks landed than started 2 days running. Land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds).',
  ]);
  const kept = said(even());
  assert.equal(kept.length, 1, 'work that keeps up has no bottleneck');
  assert.doesNotMatch(kept[0], /last 24 hours|landing is behind/i);
  assert.match(said(rows([100, 91, 91], [90, 133, 134]))[0], /^Last 3 days: 94 tasks started and 119 landed per day\. Last 24 hours: 100 started and 90 landed, so landing is behind\./, 'one bad day is told, also when three days lead');
  assert.match(said(busy(), [])[0], /per day\. .*No task is between “Ready” and “Waiting to land”\.$/);
  assert.match(said(rows([1, 1, 1], [0, 0, 0]))[0], /^Last 3 days: 1 task started and 0 landed per day\. .* No estimate for the tasks from “Ready” to “Waiting to land”: nothing landed in 3 days\.$/);
});

test('the pace repeats no number that a station shows, nor their sum', () => {
  const counts = { IDEA: 31, REFINING: 32, READY: 33, IMPLEMENTING: 34, REVIEW: 35, VERIFY: 36, ACCEPTANCE: 38, DONE: 39 };
  for (const history of [busy(), even()]) {
    const words = said(history, stages(counts)).join(' ');
    assert.match(words, /the tasks from “Ready” to “Waiting to land” take about 7 days/);
    assert.deepEqual(words.match(/\d+/g).filter((n) => [...Object.values(counts), 138].includes(Number(n))), [], words);
  }
});

const moved = (k, type, extra = {}) => Array.from({ length: k }, (_, i) => ({ task: `${type}-${i}`, type, at: at(1 + (i % 60)), ...extra }));
// Claimed and not landed two days running, with VERIFY over a day's landings: landing is the bottleneck.
const claims = [1, 30].flatMap((hours) => [0, 1, 2].map((i) => ({ task: `C-${hours}-${i}`, type: 'claim', at: at(hours) })));
for (const [what, tasks, history, pile] of [
  ['work that waits longer than a day at its pace', stages({ VERIFY: 8 }), moved(2, 'verify'), { stage: 'VERIFY', note: '8 waiting, about 12 days at this pace' }],
  ['a busy stage that keeps moving', stages({ REFINING: 12, VERIFY: 12 }), [...moved(40, 'po-decision', { outcome: 'approve' }), ...moved(40, 'verify')], null],
  ['two stages where work waits alike: the later one', stages({ IDEA: 9, READY: 3, IMPLEMENTING: 3, DONE: 9 }), [], { stage: 'IMPLEMENTING', note: '3 waiting, none moved on in 3 days' }],
  ['fewer than three tasks, beside paused ones and a parent', [...stages({ VERIFY: 2 }), { id: 'P-1', stage: 'VERIFY', condition: 'PAUSED' }, { id: 'P-2', stage: 'VERIFY', condition: 'PAUSED' }, { id: 'T-1', stage: 'VERIFY', children: ['C-1'] }], [], null],
  ['the stage the bottleneck names, before a larger one', stages({ REFINING: 9, VERIFY: 4 }), claims, { stage: 'VERIFY', note: '4 waiting, none moved on in 3 days' }],
]) test(`piles up: ${what}`, () => { assert.deepEqual(pileUp(history, tasks, NOW), pile); });

test('the pile is worked out once for the same receipts and tasks, and again for new ones or after ten minutes', () => {
  let looks = 0;
  const receipts = () => [{ get type() { looks += 1; return 'claim'; }, task: 'S-1', at: NOW }];
  let history = receipts(), tasks = stages({ VERIFY: 3 }), now = Date.parse(NOW);
  const look = () => { const before = looks, pile = keptPile(history, tasks, now); return [looks > before, pile.note]; };
  const note = '3 waiting, none moved on in 3 days';
  assert.deepEqual(look(), [true, note]);
  now += 15_000;
  assert.deepEqual(look(), [false, note], 'the same receipts and tasks');
  history = receipts();
  assert.deepEqual(look(), [true, note], 'new receipts');
  tasks = stages({ VERIFY: 4 });
  assert.deepEqual(look(), [true, note.replace('3', '4')], 'new tasks');
  now += 600_000;
  assert.equal(look()[0], false, 'ten minutes on it still stands');
  now += 1;
  assert.equal(look()[0], true, 'then it is worked out again');
});

test('the history is read beside the pages: one project at a time, each revision once, and a failed read claims nothing', async () => {
  const calls = [], shop = { key: 'shop', ledger: 'abc' }, lab = { key: 'lab', ledger: 'def' };
  const history = historyReader({ read: (p, args) => new Promise((resolve, reject) => { calls.push({ key: p.key, args, resolve, reject }); }) });
  const look = () => [history(shop), history(lab)], settled = () => new Promise((r) => { setImmediate(r); });
  assert.deepEqual(look(), [null, null], 'nothing waits for it');
  look();
  assert.deepEqual(calls.map((c) => [c.key, c.args]), [['shop', ledgerHistory(shop)]], 'one history at a time, at the revision of the page');
  calls[0].resolve({ history: ['a'] });
  await settled();
  assert.deepEqual(look(), [['a'], null]);
  assert.deepEqual(calls.map((c) => c.key), ['shop', 'lab'], 'then the next project');
  calls[1].reject(new Error('history unreadable'));
  await settled();
  assert.deepEqual(look(), [['a'], null], 'a history that cannot be read says nothing');
  assert.equal(calls.length, 2, 'and is not read again at once');
  shop.ledger = 'abd';
  assert.deepEqual(look(), [['a'], null], 'the older rows stand until the newer ones are there');
  assert.equal(calls.length, 3);
});
