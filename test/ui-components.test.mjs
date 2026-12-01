// DH-1278: the markup helpers every hb ui view shares. Each one escapes the plain text it is given, and each keeps the
// exact markup the views wrote by hand before, so the pages stay as they were.
import assert from 'node:assert/strict';
import test from 'node:test';
import { STAGES, badge, bar, byStage, card, chip, escapeHtml, problems, stableLink, table, taskLink } from '../src/ui-components.mjs';

const HOSTILE = '<script>"&';
const SAFE = '&lt;script&gt;&quot;&amp;';
const escaped = (html, what) => {
  assert.ok(html.includes(SAFE), `${what} escapes the hostile value: ${html}`);
  assert.ok(!html.includes('<script>'), `${what} leaves no raw script tag`);
};

test('escapeHtml escapes markup, quotes and ampersands, and shows a missing value as empty', () => {
  assert.equal(escapeHtml(`${HOSTILE}'`), `${SAFE}&#39;`);
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(12), '12');
});

test('table, card, chip, badge and bar escape a hostile value', () => {
  escaped(table('runs', [HOSTILE], ''), 'table');
  escaped(table(HOSTILE, ['Task'], ''), 'table class');
  escaped(card({ head: '', title: HOSTILE }), 'card');
  escaped(chip(HOSTILE), 'chip');
  escaped(chip('x', HOSTILE), 'chip class');
  escaped(badge(HOSTILE), 'badge');
  escaped(bar(50, HOSTILE), 'bar');
  escaped(problems([HOSTILE]), 'problems');
  escaped(stableLink(`/p/${HOSTILE}`), 'stable link');
  escaped(taskLink('shop', HOSTILE), 'task link');
});

test('each helper writes the markup the views wrote by hand', () => {
  assert.equal(badge(3), '<span class="badge">3</span>');
  assert.equal(chip('READY'), '<span class="stage-tag">READY</span>');
  assert.equal(chip('running', 'chip v-running'), '<span class="chip v-running">running</span>');
  assert.equal(card({ head: '<a>x</a>', title: 'T', tail: '<i>y</i>' }), '<li class="card"><a>x</a><span class="task-title">T</span><i>y</i></li>');
  assert.equal(card({ title: 'ignored', titleHtml: '<b>T</b>', cls: 'card decision-card' }), '<li class="card decision-card"><span class="task-title"><b>T</b></span></li>');
  assert.equal(table('runs', ['A', 'B'], '<tr><td>1</td></tr>'), '<table class="runs"><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>');
  assert.equal(table('m', ['A'], '', '<colgroup></colgroup>'), '<table class="m"><colgroup></colgroup><thead><tr><th>A</th></tr></thead><tbody></tbody></table>');
  assert.equal(bar(12.345, 'st-completed'), '<span class="bar"><span class="fill st-completed" style="width:12.3%"></span></span>');
  assert.equal(problems([]), '');
  assert.equal(problems(['a', 'b'], 'Ages not shown'), '<ul class="source-problems" role="alert"><li class="source-problem"><strong>Ages not shown:</strong> a</li><li class="source-problem"><strong>Ages not shown:</strong> b</li></ul>');
  assert.equal(stableLink('/p/shop/task/DH-1'), '<p class="stable">Stable link: <a class="stable-link" href="/p/shop/task/DH-1">/p/shop/task/DH-1</a></p>');
  assert.equal(taskLink('my shop', 'DH-1'), '<a class="task-link" href="/p/my%20shop/task/DH-1">DH-1</a>');
});

test('byStage groups tasks in stage order and keeps an unknown stage after the known ones', () => {
  const groups = byStage([{ id: 'a', stage: 'DONE' }, { id: 'b', stage: 'ODD' }, { id: 'c', stage: 'IDEA' }]);
  assert.deepEqual([...groups.keys()], [...STAGES, 'ODD']);
  assert.deepEqual(groups.get('IDEA').map((t) => t.id), ['c']);
  assert.deepEqual(groups.get('READY'), []);
});
