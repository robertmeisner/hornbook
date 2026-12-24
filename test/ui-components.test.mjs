// DH-1278: the markup helpers every hb ui view shares. Each one escapes the plain text it is given, and each keeps the
// exact markup the views wrote by hand before, so the pages stay as they were.
import assert from 'node:assert/strict';
import test from 'node:test';
import { STAGES, ago, badge, bar, byStage, card, chip, criterionLine, dash, details, escapeHtml, fold, howLink, markdown, problems, stableLink, table, taskLink, unwrap } from '../src/ui-components.mjs';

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

// DH-1319: the readability helpers the views share: relative times, a dash for an absent value and folded long lists.
test('ago gives a relative time with the full ISO time in its title', () => {
  const now = Date.parse('2026-12-01T12:00:00.000Z');
  const at = (ms) => new Date(now - ms).toISOString();
  for (const [ms, text] of [[5 * 60_000, '5 min ago'], [3 * 3_600_000, '3 h ago'], [2 * 86_400_000, '2 d ago']]) {
    const iso = at(ms);
    const html = ago(iso, now);
    assert.match(html, new RegExp(`>${text}<`), `${ms} ms before now reads ${text}: ${html}`);
    assert.ok(html.includes(`title="${iso}"`), `the title holds the full time: ${html}`);
  }
  assert.match(ago('not a time', now), /class="dash"/, 'an unreadable time is a dash');
  escaped(ago(HOSTILE, now), 'ago');
});

test('dash holds its reason in the title, details is closed and fold shows 8 rows and the rest behind Show N more', () => {
  assert.equal(dash('not recorded yet'), '<span class="dash" title="not recorded yet">—</span>');
  escaped(dash(HOSTILE), 'dash');
  assert.equal(details('More', '<p>x</p>'), '<details class="more"><summary>More</summary><p>x</p></details>');
  escaped(details(HOSTILE, ''), 'details summary');
  const items = Array.from({ length: 30 }, (_, n) => n);
  const html = fold(items, (n) => `<li>row ${n}</li>`);
  const open = html.slice(0, html.indexOf('<details'));
  assert.equal(open.match(/<li>/g).length, 8, 'eight rows show');
  assert.equal(html.match(/<details/g).length, 1, 'one details element');
  const rest = html.slice(html.indexOf('<details'));
  assert.ok(rest.includes('<summary>Show 22 more</summary>'), rest);
  assert.equal(rest.match(/<li>/g).length, 22, 'the other 22 rows are inside it');
  assert.equal(fold([1, 2], (n) => `<li>${n}</li>`), '<li>1</li><li>2</li>', 'a short list is not folded');
});

// DH-1440: the task-text helpers the Tasks pane uses live here once.
test('criterionLine renders criterion Markdown inline with its mark and escapes a script; markdown keeps links inert', () => {
  assert.equal(criterionLine('shop', { checked: false, text: 'Uses `code` and <script>alert(1)</script>' }),
    '<li class="">&#9744; Uses <code>code</code> and &lt;script&gt;alert(1)&lt;/script&gt;</li>');
  assert.equal(criterionLine('shop', { checked: true, text: 'Done' }), '<li class="done">&#9745; Done</li>');
  assert.ok(!markdown('shop', 'see [label](docs/x.md)').includes('<a '), 'a link in task text is not an anchor');
  assert.equal(unwrap('<p>one</p>\n'), 'one');
  assert.equal(unwrap('<p>one</p>\n<p>two</p>\n'), '<p>one</p>\n<p>two</p>\n', 'two paragraphs keep their wrappers');
});

// DH-2877: a list of a page's links tells its question marks apart.
test('each question mark says which section it explains, with the section\'s apostrophe back in its place', () => {
  const name = (anchor) => { const m = /aria-label="([^"]*)" title="([^"]*)">\?<\/a>$/.exec(howLink('shop', 'workflows', anchor)); assert.equal(m[1], m[2], 'the hover says the same'); return m[1]; };
  assert.equal(name('the-run-list'), 'How this works: the run list');
  assert.equal(name('a-runs-page'), "How this works: a run&#39;s page");
  assert.equal(name('reading-any-workflows-graph-and-describing-your-steps'), "How this works: reading any workflow&#39;s graph and describing your steps");
  assert.equal(name(undefined), 'How this works', 'a mark with no section keeps the plain name');
});
