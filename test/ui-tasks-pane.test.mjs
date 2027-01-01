// DH-1479: the Tasks view's detail pane. Its header carries the id and title as an h2, a stage chip and a condition
// chip, one facts row and the Copy link and Links actions; its long text folds into details elements and its empty
// sections shrink to one muted line. The pane is rendered in-process from a fake pinned `show` read.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import http from 'node:http';
import { withPage } from '../src/ui-inspect.mjs';
import { shell } from '../src/ui-shell.mjs';
import { criterionLine } from '../src/ui-components.mjs';
import { PANE_SCRIPT, TASKS_VIEW, tasksBoard, tasksHref, tasksView } from '../src/ui-tasks.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { closeServer } from './ui-server-cleanup.mjs';

const WAITING = { id: 'DH-5', outcome: 'PO approval', result: 'Pane title', waitsOn: 'human:robert' };
const project = { key: 'shop', name: 'shop', ledger: 'abc123def4567890', needsYou: [WAITING], agentQueue: [] };

// A `show` read of DH-5 with every fact set; `over` replaces sections or derived values.
const showOf = ({ sections = {}, derived = {}, meta = {}, ...rest } = {}) => ({
  id: 'DH-5', owner: 'claude:owner',
  meta: { title: 'Pane title', priority: 'high', dependencies: ['DH-7', 'DH-8'], ...meta },
  sections: { description: 'Short description.', acceptance: [], questions: '', notes: '', ...sections },
  derived: { stage: 'IMPLEMENTING', condition: 'blocked', claim: { actor: { id: 'codex:w1' } }, parent: 'DH-2',
    children: [{ id: 'DH-10', stage: 'READY' }, { id: 'DH-11', stage: 'IDEA' }], advice: [], open: {}, ...derived },
  ...rest,
});

// The list layout's pane for `show`, with `code` the code-subject findings read.
function pane(show, code = { advice: [] }) {
  const read = (args) => (args[0] === 'list' ? { tasks: [] } : args[0] === 'show' ? show : args[0] === 'findings' ? code : { history: [] });
  const href = (over) => tasksHref('shop', { task: 'DH-5', layout: 'list', ...over });
  const body = tasksView(project, { read, selected: 'DH-5', ctx: { now: 0 }, href });
  const found = /<article class="task-pane">([\s\S]*)<\/article>/.exec(body);
  assert.ok(found, 'the page has a detail pane');
  return found[1];
}

// The HTML outside every details element: what shows before anything is opened.
function outsideDetails(html) {
  let depth = 0;
  return html.split(/(<details\b[^>]*>|<\/details>)/).filter((part) => {
    if (part.startsWith('<details')) { depth += 1; return false; }
    if (part === '</details>') { depth -= 1; return false; }
    return depth === 0;
  }).join('');
}
// The pane's section headings, in order.
const headings = (html) => [...html.matchAll(/<section[^>]*><h2>([^<]+)<\/h2>/g)].map((m) => m[1]);

test('header: the id and title as an h2, stage and condition chips, one facts row with links, and Copy link and Links actions', () => {
  const html = pane(showOf());
  assert.match(html, /^<header class="pane-head"><h2 class="pane-title" title="DH-5 Pane title">DH-5 Pane title<\/h2>/, 'the pane opens with the id and title as an h2');
  assert.ok(!html.includes('<h1>'), 'no h1 in the pane');
  assert.ok(html.includes('<span class="stage-chip" data-stage="IMPLEMENTING"><span class="stage-name" title="IMPLEMENTING">Build<span class="sr-only"> (IMPLEMENTING)</span></span></span>'), 'a stage chip');
  assert.ok(html.includes('<span class="cond-chip">blocked</span>'), 'a condition chip');
  const facts = html.match(/<ul class="pane-facts">[\s\S]*?<\/ul>/g) ?? [];
  assert.equal(facts.length, 1, 'one facts row');
  const row = facts[0];
  for (const value of ['high', 'claude:owner', 'codex:w1', '2 children', 'human:robert']) assert.ok(row.includes(value), `the facts row names ${value}: ${row}`);
  // DH-1841: the waiting line leaves out the item's text when it is the task's title.
  assert.ok(row.includes('waits on human:robert for PO approval') && !row.includes('Pane title'), `the facts row says what the task waits on, without the title: ${row}`);
  for (const id of ['DH-2', 'DH-7', 'DH-8']) assert.ok(row.includes(`<a href="/p/shop/tasks?task=${id}&amp;layout=list">${id}</a>`), `${id} is a link that keeps the layout`);
  assert.match(html, /<a class="stable-link" href="\/p\/shop\/task\/DH-5" title="\/p\/shop\/task\/DH-5">Copy link<\/a>/, 'Copy link is the stable address');
  assert.match(html, /<a class="connections-link" href="\/p\/shop\/tasks\?task=DH-5#links-diagram">Links<\/a>/, 'Links opens the page at the diagram');
  assert.ok(!html.includes('Stable link:') && !html.includes('Connections of'), 'neither old paragraph remains');
});

test('header: a fact without a value is left out', () => {
  const html = pane(showOf({ owner: null, meta: { priority: null, dependencies: [] }, derived: { condition: null, claim: null, parent: null, children: [] } }));
  const row = /<ul class="pane-facts">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
  for (const label of ['Priority', 'Owner', 'Claimed by', 'Parent', 'children', 'Depends on']) assert.ok(!row.includes(label), `no ${label} fact: ${row}`);
  assert.ok(!html.includes('cond-chip'), 'no condition chip');
});

test('folds: the description past its first paragraph, answered questions and the notes fold into details', () => {
  const para = (tag, n) => `${tag} ${'word '.repeat(n)}`.trim();
  const first = para('First-Para-Marker', 260);
  const second = para('Second-Para-Marker', 260);
  const third = `Third-Para-Marker ${'x'.repeat(4000 - first.length - second.length - 4 - 'Third-Para-Marker '.length)}`;
  const description = [first, second, third].join('\n\n');
  assert.equal(description.length, 4000);
  const questions = ['- [x] Answered-One-First-Line?', '  Answer: Answered-One-Answer-Marker.', '- [x] Answered-Two-First-Line?', '  Answer: Answered-Two-Answer-Marker.', '- [ ] Unanswered-Start which layout should we pick? Unanswered-End'].join('\n');
  const notes = [1, 2, 3, 4, 5].map((n) => `Note-${n}-Marker`).join('\n\n');
  const html = pane(showOf({ sections: { description, questions, notes } }));
  const shown = outsideDetails(html);
  assert.ok(shown.includes('First-Para-Marker'), 'the first paragraph shows');
  assert.ok(!shown.includes('Second-Para-Marker') && !shown.includes('Third-Para-Marker'), 'the rest is folded');
  assert.match(html, /<details class="more"><summary>Show full description<\/summary>[\s\S]*Second-Para-Marker[\s\S]*Third-Para-Marker[\s\S]*?<\/details>/, 'the rest is behind Show full description');
  for (const n of ['One', 'Two']) {
    assert.match(html, new RegExp(`<details class="question answered"><summary>[^]*?Answered-${n}-First-Line\\?[^]*?<span class="answered-mark">answered</span></summary>[^]*?Answered-${n}-Answer-Marker`), `answered question ${n} folds to its first line with an answered mark`);
    assert.ok(!shown.includes(`Answered-${n}-Answer-Marker`), `answered question ${n}'s answer is folded`);
  }
  assert.match(shown, /Unanswered-Start which layout should we pick\? Unanswered-End/, 'the unanswered question shows in full');
  const notesSection = /<section><h2>Implementation notes<\/h2>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  assert.match(notesSection, /^<details class="more"><summary>[^<]*\b5\b[^<]*<\/summary>/, 'the notes fold with their paragraph count');
  for (const n of [1, 2, 3, 4, 5]) assert.ok(!shown.includes(`Note-${n}-Marker`) && html.includes(`Note-${n}-Marker`), `note ${n} is folded`);
});

test('empty sections: no findings or advice is one muted line; one finding shows its section alone', () => {
  const empty = pane(showOf());
  for (const title of ['Open findings', 'Review advice', 'Code-review advice']) assert.ok(!headings(empty).includes(title), `no empty ${title} section`);
  assert.ok(!/<li class="empty">/.test(empty.split('<section id="task-history"><h2>History')[0]), 'no empty card');
  const muted = empty.match(/<p class="muted empty-sections">[^<]*<\/p>/g) ?? [];
  assert.equal(muted.length, 1, 'one muted line');
  for (const name of ['open findings', 'review advice', 'code-review advice']) assert.ok(muted[0].includes(name), `the line names ${name}: ${muted[0]}`);

  const one = pane(showOf({ derived: { open: { task: [{ severity: 'blocker', receipt: 'r.json', finding: 'F1', text: 'Finding-Marker' }] } } }));
  const sections = headings(one).filter((h) => ['Open findings', 'Review advice', 'Code-review advice'].includes(h));
  assert.deepEqual(sections, ['Open findings'], 'the Open findings section alone');
  assert.match(one, /<section><h2>Open findings<\/h2><a class="how-link" href="\/p\/shop\/manual\/tasks#open-findings" aria-label="How this works: open findings" title="How this works: open findings">\?<\/a><ul class="findings"><li class="finding">[^]*?Finding-Marker/);
  assert.ok(!/<p class="muted empty-sections">[^<]*open findings/.test(one), 'the muted line no longer names open findings');
});

// DH-1497: the body of the `@media (max-width:1100px)` block, where the Tasks view stacks into one column.
function singleColumn(css) {
  const at = css.indexOf('@media (max-width:1100px){');
  assert.ok(at >= 0, 'the style has a max-width:1100px rule');
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}' && (depth -= 1) === 0) return css.slice(css.indexOf('{', at) + 1, i);
  }
  return '';
}
// The `order` a flat block gives a direct child with `child` class of a container with `classes`; 0 when no rule does.
function orderOf(block, classes, child) {
  let order = 0;
  for (const [, sels, body] of block.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const value = /(?:^|;)order:(-?\d+)/.exec(body)?.[1];
    if (value === undefined) continue;
    const hits = sels.split(',').map((s) => /^((?:\.[\w-]+)+)>\.([\w-]+)$/.exec(s.trim())).filter(Boolean)
      .some(([, parent, kid]) => kid === child && parent.split('.').filter(Boolean).every((c) => classes.split(/\s+/).includes(c)));
    if (hits) order = Number(value);
  }
  return order;
}

test('narrow pane first', () => {
  const tasks = [{ id: 'DH-5', title: 'Pane title', stage: 'IMPLEMENTING' }, { id: 'DH-6', title: 'Other', stage: 'READY' }];
  const read = (args) => (args[0] === 'list' ? { tasks } : args[0] === 'show' ? showOf() : args[0] === 'findings' ? { advice: [] } : { history: [] });
  const ctx = { now: 0 };
  const layouts = {
    Board: tasksBoard(project, { read, selected: 'DH-5', ctx, href: (over) => tasksHref('shop', { task: 'DH-5', layout: 'board', ...over }) }),
    List: tasksView(project, { read, selected: 'DH-5', ctx, href: (over) => tasksHref('shop', { task: 'DH-5', layout: 'list', ...over }) }),
    Links: tasksBoard(project, { read, selected: 'DH-5', ctx, runs: { states: new Map(), unavailable: [] }, href: (over) => tasksHref('shop', { task: 'DH-5', layout: 'links', ...over }) }),
  };
  const narrow = singleColumn(TASKS_VIEW.style);
  for (const [name, body] of Object.entries(layouts)) {
    // The view's first child: the board column or the list, which the pane follows in the markup.
    const view = /<div class="(tasks-view[^"]*)">\s*<(?:div|nav) class="([\w-]+)"/.exec(body);
    assert.ok(view, `${name}: a tasks view with the pane's sibling`);
    const [, classes, sibling] = view;
    assert.match(body, /<article class="task-pane">/, `${name}: the selected task's pane`);
    assert.ok(orderOf(narrow, classes, 'task-pane') < orderOf(narrow, classes, sibling),
      `${name}: at 1100px or less the pane (.task-pane) comes before .${sibling}`);
  }
});

// DH-1507: the criteria card shows its first 5 criteria and folds the rest behind a closed `Show N more criteria`.
test('criteria: past 5 the rest fold behind Show N more criteria; 5 show with no fold', () => {
  const acceptance = (n) => Array.from({ length: n }, (_, i) => ({ checked: false, text: `Criterion-${i + 1}-Marker` }));
  const section = (html) => /<section><h2>Acceptance criteria<\/h2>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  const items = (html) => html.match(/<li\b[^>]*>[^]*?<\/li>/g) ?? [];

  const seven = section(pane(showOf({ sections: { acceptance: acceptance(7) } })));
  const shown = outsideDetails(seven);
  assert.deepEqual(items(shown).map((li) => /Criterion-\d+-Marker/.exec(li)?.[0]), [1, 2, 3, 4, 5].map((n) => `Criterion-${n}-Marker`), 'the first 5 show');
  const folds = seven.match(/<details\b[^>]*>[^]*?<\/details>/g) ?? [];
  assert.equal(folds.length, 1, `one fold: ${seven}`);
  assert.match(folds[0], /^<details class="more"><summary>Show 2 more criteria<\/summary>/, 'a closed fold reads Show 2 more criteria');
  assert.deepEqual(items(folds[0]).map((li) => /Criterion-\d+-Marker/.exec(li)?.[0]), ['Criterion-6-Marker', 'Criterion-7-Marker'], 'the fold holds the other 2');

  const five = section(pane(showOf({ sections: { acceptance: acceptance(5) } })));
  assert.ok(!five.includes('<details'), `no fold for 5 criteria: ${five}`);
  assert.equal(items(five).length, 5, 'all 5 show');
});

// DH-1512: the findings and advice lists show their first 3 items and fold the rest behind a closed `Show N more ...`.
const sectionOf = (html, title) => new RegExp(`<section[^>]*><h2>${title}</h2>([\\s\\S]*?)</section>`).exec(html)?.[1] ?? '';
const listItems = (html, cls) => html.match(new RegExp(`<li class="${cls}">[^]*?</li>`, 'g')) ?? [];
const markers = (lis) => lis.map((li) => /\w+-\d+-Marker/.exec(li)?.[0]);

test('advice: past 3 the review advice folds behind Show N more advice items; 2 code-review advice items show with no fold', () => {
  const advice = Array.from({ length: 5 }, (_, i) => ({ receipt: 'g.json', id: `A${i + 1}`, text: `Advice-${i + 1}-Marker` }));
  const codeAdvice = Array.from({ length: 2 }, (_, i) => ({ receipt: 'c.json', id: `C${i + 1}`, text: `Code-${i + 1}-Marker` }));
  const html = pane(showOf({ derived: { advice } }), { advice: codeAdvice });

  const review = sectionOf(html, 'Review advice');
  assert.deepEqual(markers(listItems(outsideDetails(review), 'advice-item')), [1, 2, 3].map((n) => `Advice-${n}-Marker`), 'the first 3 show');
  const folds = review.match(/<details\b[^>]*>[^]*?<\/details>/g) ?? [];
  assert.equal(folds.length, 1, `one fold: ${review}`);
  assert.match(folds[0], /^<details class="more"><summary>Show 2 more advice items<\/summary>/, 'a closed fold reads Show 2 more advice items');
  assert.deepEqual(markers(listItems(folds[0], 'advice-item')), ['Advice-4-Marker', 'Advice-5-Marker'], 'the fold holds the other 2');

  const code = sectionOf(html, 'Code-review advice');
  assert.ok(!code.includes('<details'), `no fold for 2 code-review advice items: ${code}`);
  assert.deepEqual(markers(listItems(code, 'advice-item')), ['Code-1-Marker', 'Code-2-Marker'], 'both show');
});

test('findings: 4 open findings show 3 and fold 1 behind Show 1 more finding', () => {
  const task = Array.from({ length: 4 }, (_, i) => ({ severity: 'blocker', receipt: 'r.json', finding: `F${i + 1}`, text: `Finding-${i + 1}-Marker` }));
  const section = sectionOf(pane(showOf({ derived: { open: { task } } })), 'Open findings');
  assert.deepEqual(markers(listItems(outsideDetails(section), 'finding')), [1, 2, 3].map((n) => `Finding-${n}-Marker`), 'the first 3 show');
  const folds = section.match(/<details\b[^>]*>[^]*?<\/details>/g) ?? [];
  assert.equal(folds.length, 1, `one fold: ${section}`);
  assert.match(folds[0], /^<details class="more"><summary>Show 1 more finding<\/summary>/, 'a closed fold reads Show 1 more finding');
  assert.deepEqual(markers(listItems(folds[0], 'finding')), ['Finding-4-Marker'], 'the fold holds the 4th');
});

// DH-1518: a long advice item, finding or criterion shows its first sentence or first 200 characters and folds the rest
// behind a closed `Show all` on that item; a short one shows as before.
const visibleText = (html) => outsideDetails(html).replace(/<[^>]+>/g, '').replace(/&#?\w+;/g, '_').replace(/\s+/g, ' ').trim();
const itemFolds = (li) => li.match(/<details\b[^>]*>[^]*?<\/details>/g) ?? [];
const longText = (start, end) => {
  const text = `${start} ${'lorem ipsum dolor '.repeat(60)}`.slice(0, 900 - end.length - 1);
  return `${text} ${end}`;
};

test('long advice: a 900-character advice item shows about 200 characters and its receipt and folds the rest behind Show all; a 60-character one shows whole', () => {
  const long = longText('Long-Advice-Start opens the item. Then', 'Long-Advice-End');
  const short = 'Short-Advice-Marker reads in one line on any phone screen.'.padEnd(60, '.');
  assert.equal(long.length, 900);
  assert.equal(short.length, 60);
  const review = sectionOf(pane(showOf({ derived: { advice: [{ receipt: 'g.json', id: 'A1', text: long }, { receipt: 'g.json', id: 'A2', text: short }] } })), 'Review advice');
  const [longLi, shortLi] = listItems(review, 'advice-item');
  const shown = visibleText(longLi);
  assert.ok(shown.startsWith('Long-Advice-Start') && shown.endsWith('g.json A1'), `the start shows first, the source after: ${shown}`);
  assert.ok(shown.length <= ' g.json A1'.length + 205, `at most about 200 characters show: ${shown.length}`);
  assert.ok(!shown.includes('Long-Advice-End'), 'the end is folded');
  const folds = itemFolds(longLi);
  assert.equal(folds.length, 1, `one fold on the item: ${longLi}`);
  assert.match(folds[0], /^<details class="[^"]*"><summary><span class="when-closed">Show all<\/span><span class="when-open">Show less<\/span><\/summary>[^]*Long-Advice-End/, 'a closed Show all holds the rest');
  assert.ok(!shortLi.includes('<details'), `no fold on the short item: ${shortLi}`);
  assert.equal(visibleText(shortLi), `${short} g.json A2`, 'the short item shows whole, then its source');
});

test('long criterion: a 900-character criterion shows about 200 characters and folds the rest behind Show all; a short one is unchanged', () => {
  const long = { checked: false, text: longText('Long-Criterion-Start `node --test` renders', 'Long-Criterion-End') };
  const short = { checked: true, text: 'Short-Criterion-Marker `code` stays as it was.' };
  assert.equal(long.text.length, 900);
  const section = /<section><h2>Acceptance criteria<\/h2>([\s\S]*?)<\/section>/.exec(pane(showOf({ sections: { acceptance: [long, short] } })))?.[1] ?? '';
  const [longLi, shortLi] = section.match(/<li\b[^>]*>[^]*?<\/li>/g) ?? [];
  const shown = visibleText(longLi);
  assert.ok(shown.includes('Long-Criterion-Start'), `the start shows: ${shown}`);
  assert.ok(shown.length <= 2 + 205, `the checkbox and at most about 200 characters show: ${shown.length}`);
  assert.ok(!shown.includes('Long-Criterion-End'), 'the end is folded');
  const folds = itemFolds(longLi);
  assert.equal(folds.length, 1, `one fold on the item: ${longLi}`);
  assert.match(folds[0], /^<details class="[^"]*"><summary><span class="when-closed">Show all<\/span><span class="when-open">Show less<\/span><\/summary>[^]*Long-Criterion-End/, 'a closed Show all holds the rest');
  assert.equal(shortLi, criterionLine('shop', short), 'the short criterion is unchanged');
});

// DH-1518 rejection: five folded criteria fit one 844 px phone screen, so a criterion's lead is about 120 characters,
// and a lead never ends inside an inline code span (no stray backtick shows).
test('long criterion: the lead is about 120 characters and never cuts inside an inline code span', () => {
  const start = `Crit-Lead-Start ${'word '.repeat(18)}then run \`hb run --resume --save-everything-now\` and`;
  assert.ok(start.indexOf('`') < 119 && start.lastIndexOf('`') > 119, 'the 120-character cut falls inside the code span');
  const long = { checked: false, text: longText(start, 'Crit-Lead-End') };
  const section = /<section><h2>Acceptance criteria<\/h2>([\s\S]*?)<\/section>/.exec(pane(showOf({ sections: { acceptance: [long] } })))?.[1] ?? '';
  const [li] = section.match(/<li\b[^>]*>[^]*?<\/li>/g) ?? [];
  const shown = visibleText(li);
  assert.ok(shown.includes('Crit-Lead-Start'), `the start shows: ${shown}`);
  assert.ok(shown.length <= 2 + 125, `the checkbox and at most about 120 characters show: ${shown.length} ${shown}`);
  assert.ok(!shown.includes('`'), `no stray backtick from a cut code span: ${shown}`);
  assert.equal(itemFolds(li).length, 1, 'the rest folds behind Show all');
});

// DH-1698: the Tasks page's inline script (PANE_SCRIPT), run under node:vm against a stub document parsed from the
// rendered body, with a stub fetch over rendered pages, a stub history and a stub location. The stub answers a class, or a list of tags with
// or without an attribute, as the script uses; `fire` bubbles a click from its target to the document.
// An attribute's value as a browser reads it.
const unescape = (v) => v.replace(/&(amp|quot|lt|gt|#39);/g, (_, n) => ({ amp: '&', quot: '"', lt: '<', gt: '>', '#39': "'" })[n]);
const VOID = new Set(['meta', 'br', 'hr', 'img', 'input', 'link', 'wbr']);
const rootOf = (x) => { while (x.parent) x = x.parent; return x; };
// A browser resets an element's scroll position when it is taken out of the page, as here, and its focus is lost.
const inside = (x, box) => { for (; x; x = x.parent) if (x === box) return true; return false; };
const detach = (x) => { const top = rootOf(x); if (top.activeElement && inside(top.activeElement, x)) top.activeElement = null; if (x.parent) { x.parent.children.splice(x.parent.children.indexOf(x), 1); x.parent = null; x.scrollLeft = 0; x.scrollTop = 0; } };
function parse(html, paneTop) {
  const element = (tag, attrs, parent) => {
    const classes = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    const listeners = {};
    const matcher = (sel) => {
      const any = sel.split(',').map((one) => /^(?:\.([\w-]+)|([a-z]+)(?:\[([\w-]+)\])?)$/.exec(one) ?? assert.fail(`the stub answers a class or a tag, not ${sel}`));
      return (x) => any.some(([, cls, name, attr]) => (cls ? x.classList.contains(cls) : x.tag === name && (!attr || attr in x.attrs)));
    };
    const e = {
      tag, attrs, parent, children: [], listeners, scrollLeft: 0, scrollTop: 0, scrolled: 0,
      classList: { contains: (c) => classes.has(c), toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); return on; } },
      getAttribute: (n) => (n in attrs ? attrs[n] : null),
      setAttribute: (n, v) => { attrs[n] = String(v); },
      removeAttribute: (n) => { delete attrs[n]; },
      addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
      closest: (sel) => { const hit = matcher(sel); for (let x = e; x; x = x.parent) if (hit(x)) return x; return null; },
      querySelectorAll: (sel) => { const hit = matcher(sel), out = []; const walk = (x) => { for (const k of x.children) { if (hit(k)) out.push(k); walk(k); } }; walk(e); return out; },
      get isConnected() { return rootOf(e).tag === '#document'; },
      // Only a link, a field, a summary or an element with a tabindex takes the focus.
      focus: () => { if (/^(a|button|input|summary)$/.test(tag) || 'tabindex' in attrs) rootOf(e).activeElement = e; },
      querySelector: (sel) => e.querySelectorAll(sel)[0] ?? null,
      get parentNode() { return e.parent; },
      // A node put elsewhere leaves its old parent first, as in a browser.
      replaceWith: (...nodes) => { const box = e.parent; nodes.forEach(detach); box.children.splice(box.children.indexOf(e), 1, ...nodes); nodes.forEach((x) => { x.parent = box; }); e.parent = null; },
      insertBefore: (node, ref) => { detach(node); e.children.splice(e.children.indexOf(ref), 0, node); node.parent = e; return node; },
      replaceChildren: (...nodes) => { nodes.forEach(detach); for (const x of e.children) x.parent = null; e.children = nodes; nodes.forEach((x) => { x.parent = e; }); },
      importNode: (node) => node,
      getBoundingClientRect: () => ({ top: paneTop }),
      scrollIntoView: () => { e.scrolled += 1; },
    };
    parent?.children.push(e);
    return e;
  };
  const root = element('#document', {}, null);
  root.activeElement = null;
  root.getElementById = (id) => (html.includes(` id="${id}"`) ? {} : null);
  const stack = [root];
  for (const [, close, tag, rest] of html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g)) {
    if (close) { const i = stack.map((x) => x.tag).lastIndexOf(tag); if (i > 0) stack.length = i; continue; }
    const attrs = Object.fromEntries([...rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], unescape(m[2] ?? '')]));
    const e = element(tag, attrs, stack.at(-1));
    if (!VOID.has(tag) && !rest.endsWith('/')) stack.push(e);
  }
  return root;
}

function fire(target, type, props = {}) {
  let prevented = false;
  const ev = { type, target, button: 0, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, ...props, get defaultPrevented() { return prevented; }, preventDefault() { prevented = true; } };
  for (let x = target; x; x = x.parent) for (const fn of x.listeners[type] ?? []) fn(ev);
  return prevented;
}

const PAGE_TASKS = [{ id: 'DH-5', title: 'Pane title', stage: 'IMPLEMENTING' }, { id: 'DH-6', title: 'Other', stage: 'READY' }, { id: 'DH-7', title: 'Third', stage: 'READY' }];
const pageRead = (args) => (args[0] === 'list' ? { tasks: PAGE_TASKS } : args[0] === 'show' ? showOf({ id: args[1], meta: { title: `Title of ${args[1]}` } }) : args[0] === 'findings' ? { advice: [] } : { history: [] });
// The board page with `id` open, as the route renders it, its script last.
const boardPage = (id) => `${tasksBoard(project, { read: pageRead, selected: id, ctx: { now: 0 }, href: (over) => tasksHref('shop', { task: id, layout: 'board', ...over }) })}<script id="tasks-pane">${PANE_SCRIPT}</script>`;
// The list page with `id` open, from the route itself.
const listPage = (id, query = `task=${id}&layout=list`) => TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(query), ctx: { now: 0, limits: { paneWaitMs: 0 } }, read: async (_, args) => pageRead(args) });

// The page at `address` with its script run; `pages` answers fetch by address and `fail` makes fetch reject. `script`: the
// inline script's id; `store`: the tab's session storage, which one page leaves to the next.
function live(body, address, pages, { paneTop = 10, fail = false, status = 200, navigator, script = 'tasks-pane', store } = {}) {
  const scripts = [...body.matchAll(new RegExp(`<script id="${script}">([\\s\\S]*?)</script>`, 'g'))];
  assert.equal(scripts.length, 1, 'one inline script');
  const doc = parse(body, paneTop);
  const [pathname, search = ''] = address.split('?');
  const calls = { fetched: [], pushed: [], assigned: [] };
  const win = {
    document: doc, listeners: {},
    location: { origin: 'http://127.0.0.1:4317', pathname, search: search && `?${search}`, assign: (url) => calls.assigned.push(url) },
    ...(navigator ? { navigator } : {}),
    ...(store ? { sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } } } : {}),
    history: { pushState: (state, title, url) => { calls.pushed.push(url); [win.location.pathname, win.location.search] = [url.split('?')[0], url.includes('?') ? `?${url.split('?')[1]}` : '']; } },
    DOMParser: class { parseFromString(html) { return parse(html, paneTop); } },
    fetch: async (url) => { calls.fetched.push(url); if (fail) throw new TypeError('fetch failed'); return { ok: status < 400, status, text: async () => pages[url] }; },
    addEventListener: (type, fn) => { win.listeners[type] = fn; },
  };
  win.globalThis = win;
  vm.runInNewContext(scripts[0][1], win);
  // A task's link on the board's cards or the list's rows.
  const cardLink = (id) => (doc.querySelector('.stage-board') ?? doc.querySelector('.task-list')).querySelectorAll('.task-link').find((a) => a.getAttribute('href').includes(`task=${id}`));
  const paneTitle = () => doc.querySelector('.pane-title').getAttribute('title');
  const marked = () => [...doc.querySelectorAll('.stage-card'), ...doc.querySelectorAll('.task-row')].filter((li) => li.classList.contains('selected')).map((li) => li.querySelector('.task-link').getAttribute('href'));
  return { doc, win, calls, cardLink, paneTitle, marked };
}
// Lets the script's fetch and its awaits settle.
const settle = () => new Promise(setImmediate);

test('DH-1698 click: a plain click on a board card swaps only the pane and pushes its address; the board and its scroll stay', async () => {
  const to = tasksHref('shop', { task: 'DH-6', layout: 'board' });
  const page = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), { [to]: boardPage('DH-6') });
  const { doc, calls } = page;
  const board = doc.querySelector('.stage-board'), scroll = doc.querySelector('.stage-scroll'), pane = doc.querySelector('.task-pane');
  scroll.scrollLeft = 140;
  assert.equal(page.paneTitle(), 'DH-5 Title of DH-5');
  assert.equal(fire(page.cardLink('DH-6'), 'click'), true, 'the click is taken over, not followed');
  await settle();
  assert.deepEqual(calls.fetched, [to], 'the task address is fetched');
  assert.notEqual(doc.querySelector('.task-pane'), pane, 'the pane element is replaced');
  assert.equal(page.paneTitle(), 'DH-6 Title of DH-6', 'by the fetched task pane');
  assert.deepEqual(calls.pushed, [to], 'pushState with the task address');
  assert.equal(doc.querySelector('.stage-board'), board, 'the board element is the same');
  assert.equal(doc.querySelector('.stage-scroll'), scroll, 'its scroll box is the same');
  assert.equal(scroll.scrollLeft, 140, 'and keeps its scroll position');
  assert.deepEqual(page.marked(), [to], 'the fetched task card is the one marked current');
  assert.deepEqual(calls.assigned, [], 'no navigation');
  assert.equal(doc.querySelector('.task-pane').scrolled, 0, 'a pane in view is not scrolled to');
});

test('DH-1698 back: popstate restores the pane of the previous address; Forward the next', async () => {
  const at5 = tasksHref('shop', { task: 'DH-5', layout: 'board' }), at6 = tasksHref('shop', { task: 'DH-6', layout: 'board' });
  const page = live(boardPage('DH-5'), at5, { [at5]: boardPage('DH-5'), [at6]: boardPage('DH-6') });
  const { win, calls, doc } = page;
  const board = doc.querySelector('.stage-board');
  fire(page.cardLink('DH-6'), 'click');
  await settle();
  [win.location.pathname, win.location.search] = at5.split(/(?=\?)/);
  win.listeners.popstate({});
  await settle();
  assert.equal(page.paneTitle(), 'DH-5 Title of DH-5', 'Back restores DH-5');
  assert.deepEqual(page.marked(), [at5], 'and its card mark');
  [win.location.pathname, win.location.search] = at6.split(/(?=\?)/);
  win.listeners.popstate({});
  await settle();
  assert.equal(page.paneTitle(), 'DH-6 Title of DH-6', 'Forward restores DH-6');
  assert.deepEqual(calls.fetched, [at6, at5, at6]);
  assert.deepEqual(calls.pushed, [at6], 'popstate pushes nothing');
  assert.equal(doc.querySelector('.stage-board'), board, 'the board stays');
  win.listeners.popstate({});
  await settle();
  assert.equal(calls.fetched.length, 3, 'a popstate for the shown address (a hash change) fetches nothing');
});

test('DH-1698 ordinary link: Ctrl, Shift, Meta and middle clicks and a failed or refused fetch navigate as a link does', async () => {
  const to = tasksHref('shop', { task: 'DH-6', layout: 'board' });
  const page = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), { [to]: boardPage('DH-6') });
  for (const props of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { button: 1 }]) {
    assert.equal(fire(page.cardLink('DH-6'), 'click', props), false, `${JSON.stringify(props)}: the browser follows the link`);
  }
  await settle();
  assert.deepEqual(page.calls.fetched, [], 'no modified click fetches');
  for (const opts of [{ fail: true }, { status: 500 }]) {
    const broken = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), { [to]: boardPage('DH-6') }, opts);
    fire(broken.cardLink('DH-6'), 'click');
    await settle();
    assert.deepEqual(broken.calls.assigned, [to], `${JSON.stringify(opts)}: the address is opened as a link`);
    assert.deepEqual(broken.calls.pushed, [], `${JSON.stringify(opts)}: nothing pushed`);
    assert.equal(broken.paneTitle(), 'DH-5 Title of DH-5', `${JSON.stringify(opts)}: the pane is unchanged`);
  }
  // A fetched page that is neither a pane nor the board (an error page) is opened as a link too.
  const odd = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), { [to]: '<h1>Not found</h1>' });
  fire(odd.cardLink('DH-6'), 'click');
  await settle();
  assert.deepEqual(odd.calls.assigned, [to], 'nothing to swap: an ordinary navigation');
  assert.equal(odd.paneTitle(), 'DH-5 Title of DH-5', 'the pane is unchanged');
});

test('DH-1698 bare board: the first click on a board with no task open wraps the board in place beside the pane; Back to the board removes the pane', async () => {
  const bare = tasksHref('shop', { layout: 'board' }), to = tasksHref('shop', { task: 'DH-6', layout: 'board' });
  const page = live(boardPage(null), bare, { [to]: boardPage('DH-6'), [bare]: boardPage(null) });
  const { doc, win, calls } = page;
  assert.equal(doc.querySelector('.task-pane'), null, 'the board opens with no pane');
  const board = doc.querySelector('.stage-board'), scroll = doc.querySelector('.stage-scroll'), box = scroll.parentNode;
  const nodes = [...box.children];
  scroll.scrollLeft = 140;
  scroll.scrollTop = 90;
  assert.equal(fire(page.cardLink('DH-6'), 'click'), true, 'the click is taken over, not followed');
  await settle();
  assert.deepEqual(calls.fetched, [to]);
  assert.deepEqual(calls.assigned, [], 'no navigation');
  assert.deepEqual(calls.pushed, [to], 'pushState with the task address');
  assert.equal(page.paneTitle(), 'DH-6 Title of DH-6', 'the fetched pane is shown');
  const view = doc.querySelector('.tasks-view');
  assert.ok(view.classList.contains('on-board') && view.parentNode === box, 'the board sits in the tasks view where it was');
  assert.equal(doc.querySelector('.task-pane').parentNode, view, 'with the pane beside it');
  assert.equal(doc.querySelector('.stage-board'), board, 'the board element is the same');
  assert.equal(doc.querySelector('.stage-scroll'), scroll, 'its scroll box is the same');
  assert.equal(scroll.parentNode, view.querySelector('.board-col'), 'inside the board column');
  assert.equal(doc.querySelectorAll('.stage-scroll').length, 1, 'and the fetched board is not added');
  assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [140, 90], 'its scroll position is kept, sideways and down (DH-1750: the box scrolls both ways)');
  assert.deepEqual(page.marked(), [to], 'the opened task card is marked current');
  [win.location.pathname, win.location.search] = [bare, ''];
  win.listeners.popstate({});
  await settle();
  assert.equal(doc.querySelector('.task-pane'), null, 'Back to the board removes the pane');
  assert.equal(doc.querySelector('.tasks-view'), null, 'and the tasks view');
  assert.deepEqual([...box.children], nodes, 'the board nodes are back where they were');
  assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [140, 90], 'with the scroll position kept');
  assert.deepEqual(page.marked(), [], 'and no card marked');
  assert.deepEqual(calls.assigned, [], 'without navigation');
});

// DH-1749: the route's bare board under the switch and Find bar, with the results of `?find=title` above the board.
test('DH-1749 bare board: the first click wraps the board below the Find results, and the Find bar stays above them', async () => {
  const to = tasksHref('shop', { task: 'DH-6', layout: 'board', find: 'title' });
  const body = await TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams('layout=board&find=title'), ctx: { now: 0, limits: { paneWaitMs: 0 } }, read: async (_, args) => pageRead(args) });
  const page = live(body, '/p/shop/tasks?layout=board&find=title', { [to]: boardPage('DH-6') });
  const bar = page.doc.querySelector('.tasks-bar'), results = page.doc.querySelector('.find-results'), box = bar.parentNode;
  assert.ok(results, 'the page lists the Find results');
  fire(page.cardLink('DH-6'), 'click');
  await settle();
  assert.deepEqual(page.calls.assigned, [], 'no navigation');
  assert.equal(page.paneTitle(), 'DH-6 Title of DH-6');
  const view = page.doc.querySelector('.tasks-view');
  assert.equal(bar.parentNode, box, 'the bar stays where it was');
  assert.equal(box.children.indexOf(results), box.children.indexOf(bar) + 1, 'the results follow it');
  assert.equal(box.children.indexOf(view), box.children.indexOf(results) + 1, 'the results stay above both board and pane');
  assert.ok(bar.querySelector('.task-find'), 'the Find form stays in the bar');
});

test('DH-1698 list: the route carries the script; a row click swaps the pane and the layout switch, and a pane above the window is scrolled to', async () => {
  const to = tasksHref('shop', { task: 'DH-6', layout: 'list' });
  const page = live(await listPage('DH-5'), to.replace('DH-6', 'DH-5'), { [to]: await listPage('DH-6') }, { paneTop: -300 });
  const switchHrefs = () => page.doc.querySelector('.tabs').children.map((a) => a.getAttribute('href'));
  assert.ok(switchHrefs().every((h) => h.includes('task=DH-5')), 'the switch keeps DH-5 first');
  const list = page.doc.querySelector('.task-list');
  fire(page.cardLink('DH-6'), 'click');
  await settle();
  assert.equal(page.paneTitle(), 'DH-6 Title of DH-6');
  assert.deepEqual(page.calls.pushed, [to]);
  assert.ok(switchHrefs().every((h) => h.includes('task=DH-6')), 'the switch now keeps DH-6');
  assert.equal(page.doc.querySelector('.task-list'), list, 'the list stays');
  assert.equal(page.doc.querySelector('.task-pane').scrolled, 1, 'the pane above the window is brought into view');
});

// DH-1686: a pane whose history read still runs shows the sliding bar, a clock from the read's start and a countdown,
// and still reloads after 5 seconds; once the read answers, the signs and the reload go.
test('loading pane: the history read shows the sliding bar, a clock from its start and the countdown, and reloads after 5 seconds', () => {
  const own = { ...project };
  let history;
  const read = (args) => (args[0] === 'list' ? { tasks: [] } : args[0] === 'show' ? showOf() : args[0] === 'findings' ? { advice: [] } : history);
  const at = Date.parse('2026-12-10T10:00:00Z');
  const render = (now) => tasksView(own, { read, selected: 'DH-5', ctx: { now }, href: (over) => tasksHref('shop', { task: 'DH-5', layout: 'list', ...over }) });
  render(at);
  const body = render(at + 7000);
  const section = /<section id="task-history"><h2>History<\/h2>([\s\S]*?)<\/section>/.exec(body)?.[1] ?? assert.fail(`no history section: ${body}`);
  assert.match(section, /<div class="waiting" role="status"><span class="waiting-bar" aria-hidden="true"><\/span>/, 'the sliding bar');
  assert.match(section, /Loading the history: <time class="ticking" datetime="2026-12-10T10:00:00\.000Z">7 s<\/time> so far/, 'the clock counts from the first request that found the read running');
  assert.match(section, /this page looks again in <time class="countdown" datetime="PT5S">5 s<\/time>/, 'the countdown');
  assert.match(body, /<meta http-equiv="refresh" content="5">/, 'the pane still reloads after 5 seconds');
  history = { history: [] };
  const done = render(at + 9000);
  assert.ok(!done.includes('class="waiting"') && !done.includes('http-equiv="refresh"'), 'a pane whose reads answered shows no signs and does not reload');
});

// DH-1841: the pane's header shows the run in progress with the card's words, clock and run link, on the board and the
// list; Close removes the board's pane in place; Copy link copies the full stable address; advice reads words first.
const header = (body) => /<header class="pane-head">([\s\S]*?)<\/header>/.exec(body)?.[1] ?? assert.fail(`no pane header: ${body}`);

test('DH-1841 live run: a task with a run in progress shows its live line in the pane header on the board and the list', async () => {
  const run = { id: 'run-dh5-review', status: 'running', workflow_name: 'hornbook-task', current_step_name: 'review-r1', started_at: '2026-12-10T10:00:00.000Z', user_message: 'Backlog task DH-5 (version 1): Pane title' };
  const ctx = { now: Date.parse('2026-12-10T10:10:32Z'), limits: { paneWaitMs: 0 }, ownRuns: async () => ({ runs: [run] }) };
  const route = (q) => TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(q), ctx, read: async (_, args) => pageRead(args) });
  for (const [name, q] of [['board', 'task=DH-5&layout=board'], ['list', 'task=DH-5&layout=list']]) {
    const head = header(await route(q));
    assert.match(head, /<a class="card-live" href="\/p\/shop\/workflows\/run\/run-dh5-review" title="Run run-dh5-review"><span class="live-dot" aria-hidden="true"><\/span>building · review-r1 <time class="ticking" datetime="2026-12-10T10:00:00.000Z">10 min 32 s<\/time><\/a>/, `${name}: the live line in the header: ${head}`);
    assert.ok(head.indexOf('card-live') > head.indexOf('pane-chips'), `${name}: under the chips`);
  }
  run.nodes = [{ nodeId: 'review-r1', state: 'running', execution: { binding: { provider: 'codex', model: { requested: 'astra' }, effort: 'high' } } }];
  for (const q of ['task=DH-5&layout=board', 'task=DH-5&layout=list']) {
    assert.match(header(await route(q)), /data-live="pane-run".*building · review-r1 · requested astra, assigned high <time/);
  }
  assert.ok(!header(pane(showOf())).includes('card-live'), 'no run in progress: no live line');
});

test('DH-1841 close: a plain click on the board pane\'s Close removes the pane in place and pushes the board address without task', async () => {
  const bare = tasksHref('shop', { layout: 'board' });
  const page = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), { [bare]: boardPage(null) });
  const { doc, calls } = page;
  const board = doc.querySelector('.stage-board');
  const close = doc.querySelector('.task-pane').querySelector('.pane-close');
  assert.ok(close, 'the board pane has a Close');
  assert.equal(close.getAttribute('href'), bare);
  assert.equal(fire(close, 'click'), true, 'the click is taken over');
  await settle();
  assert.equal(doc.querySelector('.task-pane'), null, 'the pane is gone');
  assert.equal(doc.querySelector('.stage-board'), board, 'the board element stays');
  assert.deepEqual(calls.pushed, [bare], 'the board address is pushed');
  assert.deepEqual(calls.assigned, [], 'no navigation');
  const list = await listPage('DH-5');
  const links = tasksBoard(project, { read: pageRead, selected: 'DH-5', ctx: { now: 0 }, runs: { states: new Map(), unavailable: [] }, href: (over) => tasksHref('shop', { task: 'DH-5', layout: 'links', ...over }) });
  // DH-2345: Links has a Close too, a plain link to the Links address without the task.
  assert.ok(!list.includes('class="pane-close"'), 'no Close on the list without a search');
  assert.ok(links.includes('<a class="pane-close" href="/p/shop/tasks">Close</a>'), 'Close on Links goes to Links without the task');
});

test('DH-1841 copy: a plain click on Copy link copies the full stable address and reads Copied; a refused copy reads Copy failed; no clipboard is a link', async () => {
  const written = [];
  const copyLink = (page) => page.doc.querySelector('.task-pane').querySelector('.stable-link');
  const page = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), {}, { navigator: { clipboard: { writeText: async (t) => { written.push(t); } } } });
  assert.equal(fire(copyLink(page), 'click'), true, 'the click is taken over');
  await settle();
  assert.deepEqual(written, ['http://127.0.0.1:4317/p/shop/task/DH-5'], 'the clipboard holds the origin and the stable address');
  assert.equal(copyLink(page).textContent, 'Copied');
  assert.deepEqual([page.calls.assigned, page.calls.fetched, page.calls.pushed], [[], [], []], 'the page stays');
  const refused = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), {}, { navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } } });
  fire(copyLink(refused), 'click');
  await settle();
  assert.equal(copyLink(refused).textContent, 'Copy failed');
  assert.deepEqual(refused.calls.assigned, [], 'the page stays');
  const plain = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), {}, { navigator: {} });
  assert.equal(fire(copyLink(plain), 'click'), false, 'with no clipboard the browser follows the link');
});

test('DH-1841 words first: an advice item shows its text, then a muted kind, id and day from its receipt name', () => {
  const receipt = 'receipts/DH-1157/20261128T220348081Z-grill-434d9bf5.json';
  const html = pane(showOf({ derived: { advice: [{ receipt, id: 'S1', text: 'Advice-Words-Marker' }, { receipt: 'odd/g.json', id: 'A1', text: 'Odd-Marker' }] } }), { advice: [{ receipt: 'receipts/DH-5/20260102T030405000Z-code-review-abcd1234.json', id: 'C1', text: 'Code-Words-Marker' }] });
  const [grill, odd] = listItems(sectionOf(html, 'Review advice'), 'advice-item');
  assert.equal(visibleText(grill), 'Advice-Words-Marker grill S1 · 28 Nov', grill);
  assert.ok(grill.includes(`<span class="muted advice-source" title="${receipt}#S1">grill S1 · 28 Nov</span>`), `a muted source with the receipt path as its title: ${grill}`);
  assert.equal(visibleText(odd), 'Odd-Marker g.json A1', 'another receipt name shows its base name and id');
  const [code] = listItems(sectionOf(html, 'Code-review advice'), 'advice-item');
  assert.equal(visibleText(code), 'Code-Words-Marker code-review C1 · 2 Jan', code);
});

test('DH-1841 waiting line: a decision keeps its question; only the task title is left out', () => {
  const decision = { id: 'DH-5', outcome: 'Decision', result: 'Which layout should we pick?', waitsOn: 'human:robert' };
  const read = (args) => (args[0] === 'list' ? { tasks: [] } : args[0] === 'show' ? showOf() : args[0] === 'findings' ? { advice: [] } : { history: [] });
  const body = tasksView({ ...project, needsYou: [decision] }, { read, selected: 'DH-5', ctx: { now: 0 }, href: (over) => tasksHref('shop', { task: 'DH-5', layout: 'list', ...over }) });
  const row = /<ul class="pane-facts">([\s\S]*?)<\/ul>/.exec(body)?.[1] ?? '';
  assert.ok(row.includes('waits on human:robert for a decision: Which layout should we pick?'), row);
});

test('Find leaves the pane and results clear of the sticky bar at 390 px', async () => {
  const body = await TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams('task=DH-5&layout=board&find=title'),
    ctx: { now: 0, limits: { paneWaitMs: 0 } }, read: async (_, args) => pageRead(args) });
  const html = shell([project], project, 'tasks', body, { views: [TASKS_VIEW], pagePort: 4000, running: 0 });
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)[1];
  const [, breakpoint, bar] = /@media \(max-width:(\d+)px\)\{\.app\{--bar:(\d+)px/.exec(css);
  assert.ok(390 <= Number(breakpoint));
  const padding = Number(/html\{[^}]*scroll-padding-top:(\d+)px/.exec(css)?.[1] ?? 0);
  for (const target of ['task-pane', 'find-results']) {
    assert.ok(body.includes('class="' + target + '"'));
    const margin = Number(new RegExp('\\.' + target + '\\{[^}]*scroll-margin-top:(\\d+)px').exec(css)?.[1] ?? 0);
    assert.ok(padding + margin >= Number(bar), target + ' needs clearance below the ' + bar + ' px bar');
  }
});

test('Find keeps page two through opening, Back, Close and layout changes', async () => {
  const tasks = Array.from({ length: 21 }, (_, i) => ({ id: `DH-${i + 1}`, title: 'A & B', stage: 'READY' }));
  const render = (url) => TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URL(url, 'http://shop').searchParams,
    ctx: { now: 0, limits: { paneWaitMs: 0 } }, read: async (_, args) => args[0] === 'list' ? { tasks } : pageRead(args) });
  for (const layout of ['layout=board&', 'layout=list&']) {
    const query = layout + 'find=A+%26+B&page=2';
    const bare = '/p/shop/tasks?' + query, to = '/p/shop/tasks?task=DH-21&' + query;
    const body = await render(bare);
    const { doc, calls, win } = live(body, bare, { [bare]: body, [to]: await render(to) });
    const results = doc.querySelector('.find-results');
    const open = async () => {
      const link = results.querySelector('.find-link');
      assert.equal(link.getAttribute('href'), to);
      assert.ok(fire(link, 'click'));
      await settle();
      assert.equal(doc.querySelector('.task-pane').scrolled, 1);
      assert.equal(doc.querySelector('.pane-close').getAttribute('href'), bare);
      assert.equal(doc.querySelector('.connections-link').getAttribute('href'), '/p/shop/tasks?task=DH-21&find=A+%26+B&page=2#links-diagram');
      for (const tab of doc.querySelector('.tabs').children) {
        const params = new URL(tab.getAttribute('href'), 'http://shop').searchParams;
        assert.deepEqual(['find', 'page', 'task'].map((key) => params.get(key)), ['A & B', '2', 'DH-21']);
      }
    };
    await open();
    [win.location.pathname, win.location.search] = bare.split(/(?=\?)/);
    win.listeners.popstate({});
    await settle();
    assert.equal(doc.querySelector('.pane-close'), null);
    assert.deepEqual(calls.pushed, [to]);
    assert.equal(results.scrolled, 1, 'Back reveals the range');
    await open();
    assert.ok(fire(doc.querySelector('.pane-close'), 'click'));
    await settle();
    assert.equal(doc.querySelector('.pane-close'), null);
    assert.equal(doc.querySelector('.find-results'), results);
    assert.equal(results.scrolled, 2, 'Close reveals the range again');
    assert.deepEqual(calls.pushed, [to, to, bare]);
    assert.deepEqual(calls.assigned, []);
  }
});

// DH-2879 criterion 1: the page leads its facts with what comes next and who does it; for a paused task since when and
// the whole reason. Nothing it names is said a second time.
test('DH-2879: the page says first what comes next and who does it, and why a paused task is paused', () => {
  const shown = (show, options = {}) => {
    const read = (args) => (args[0] === 'list' ? { tasks: [{ id: 'DH-7', title: 'Seven', stage: 'IDEA' }, { id: 'DH-8', title: 'Eight', stage: 'DONE' }] } : args[0] === 'show' ? show : args[0] === 'findings' ? { advice: [] } : { history: [] });
    return header(tasksView({ ...project, needsYou: [], ...options }, { read, selected: 'DH-5', ctx: { now: Date.parse('2026-12-24T07:10:00Z') } }));
  };
  const first = (head) => /<ul class="pane-facts"><li class="fact-waits">([^<]*)<\/li>/.exec(head)?.[1];
  const none = { condition: null, claim: null, children: [] };
  assert.equal(first(shown(showOf({ derived: { ...none, stage: 'READY' } }))), 'waits for DH-7 to land', 'the task it depends on that has not landed');
  assert.equal(first(shown(showOf({ derived: { ...none, stage: 'REFINING' } }), { needsYou: [WAITING] })), 'waits on human:robert for PO approval');
  const built = shown(showOf({ derived: { ...none, claim: { actor: { id: 'codex:w1' } } } }));
  assert.equal(first(built), 'being built by codex:w1');
  assert.equal(built.split('codex:w1').length, 2, 'the claimant is named once');
  const reason = `The print shop is closed. ${'We go on after the holidays. '.repeat(9)}Reason-End`;
  const paused = shown(showOf({ derived: { ...none, condition: 'PAUSED', paused: { at: '2026-12-24T04:10:00.000Z', reason }, roles: { po: { holder: 'human:robert' } } } }));
  assert.equal(first(paused), `paused since 24 Dec 2026, 04:10 UTC (3 h ago), until human:robert resumes it: ${reason}`);
  assert.ok(!paused.includes('PAUSED'), 'and the pause is said once');
  assert.ok(!shown({ id: 'DH-5', meta: { title: 'Old' }, derived: { stage: 'DONE' } }).includes('fact-waits'), 'a finished task: no such line');
});

test('DH-2879: an opened long text offers to show less, a closed one to show all', () => {
  assert.ok(TASKS_VIEW.style.includes('details:not([open])>summary>.when-open,details[open]>summary>.when-closed{display:none}'), 'the style shows the one label that fits');
});

// DH-2879 criterion 5: where the keyboard is after a task is opened and closed.
const focused = (page) => page.doc.activeElement;
const cardOf = (page) => focused(page)?.closest('.stage-card')?.getAttribute('data-key') ?? focused(page)?.closest('.task-row')?.getAttribute('data-key');
const goTo = async (page, address) => { [page.win.location.pathname, page.win.location.search] = address.split(/(?=\?)/); page.win.listeners.popstate({}); await settle(); };

test('DH-2879 focus, Board: opening a task lands on its heading, closing it on the card it was opened from', async () => {
  const bare = tasksHref('shop', { layout: 'board' }), to = tasksHref('shop', { task: 'DH-6', layout: 'board' });
  const page = live(boardPage(null), bare, { [to]: boardPage('DH-6'), [bare]: boardPage(null) });
  page.cardLink('DH-6').focus();
  fire(page.cardLink('DH-6'), 'click');
  await settle();
  assert.ok(focused(page)?.classList.contains('pane-title'), 'the focus is on the heading');
  assert.equal(focused(page).getAttribute('title'), 'DH-6 Title of DH-6');
  fire(page.doc.querySelector('.pane-close'), 'click');
  await settle();
  assert.equal(focused(page), page.cardLink('DH-6'), 'back on the card');
  // The title opens the task in place too, and Back closes it as Close does.
  const title = page.doc.querySelectorAll('.card-title').find((a) => a.getAttribute('href') === to);
  assert.equal(fire(title ?? page.doc, 'click'), true, 'a click on the title is taken over');
  await settle();
  assert.ok(focused(page)?.classList.contains('pane-title'));
  await goTo(page, bare);
  assert.equal(cardOf(page), 'READY:DH-6', 'back on the card after Back');
  assert.ok(focused(page).classList.contains('task-link'), 'on the one link of the card the keyboard stops at');
  // A task opened by its address has no card it was opened from: its first card on the board takes the focus.
  const direct = live(boardPage('DH-5'), tasksHref('shop', { task: 'DH-5', layout: 'board' }), { [bare]: boardPage(null) });
  assert.equal(focused(direct), null, 'a page that was only loaded moves nothing');
  fire(direct.doc.querySelector('.pane-close'), 'click');
  await settle();
  assert.equal(cardOf(direct), 'IMPLEMENTING:DH-5');
});

test('DH-2879 focus, List: opening a task lands on its heading, going back to the list on its row', async () => {
  const bare = tasksHref('shop', { layout: 'list' }), to = tasksHref('shop', { task: 'DH-6', layout: 'list' });
  const page = live(await listPage(null, 'layout=list'), bare, { [to]: await listPage('DH-6'), [bare]: await listPage(null, 'layout=list') });
  page.cardLink('DH-6').focus();
  fire(page.cardLink('DH-6'), 'click');
  await settle();
  assert.equal(focused(page)?.getAttribute('title'), 'DH-6 Title of DH-6', 'the focus is on the heading');
  await goTo(page, bare);
  assert.equal(page.paneTitle(), 'DH-5 Title of DH-5', 'the list shows the task that waits again');
  assert.equal(cardOf(page), 'row:DH-6', 'and the focus is on the row the person came from');
});

test('DH-2879 focus, Links: the page a card opens starts on the heading, the one Close leads to on the card', () => {
  const store = new Map();
  const links = (id) => `${tasksBoard(project, { read: pageRead, selected: id, ctx: { now: 0 }, runs: { states: new Map(), unavailable: [] }, href: (over) => tasksHref('shop', { task: id, layout: 'links', ...over }) })}`;
  const script = async () => /<script id="pane-esc">[\s\S]*?<\/script>/.exec(await TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(), ctx: { now: 0, limits: { paneWaitMs: 0 } }, read: async (_, args) => pageRead(args) }))[0];
  return script().then((tag) => {
    const load = (id, over = {}) => live(links(id) + tag, tasksHref('shop', { task: id }), {}, { script: 'pane-esc', store, ...over });
    const card = (page, id) => page.doc.querySelectorAll('.node').find((n) => n.getAttribute('data-id') === id);
    const first = load(null);
    assert.equal(focused(first), null, 'opening Links moves nothing');
    fire(card(first, 'DH-6'), 'click', { detail: 0 });
    const opened = load('DH-6');
    assert.equal(focused(opened)?.getAttribute('title'), 'DH-6 Title of DH-6', 'on the heading');
    assert.equal(focused(load('DH-6')), null, 'once: the same address loaded later moves nothing');
    fire(opened.doc.querySelector('.pane-close'), 'click');
    assert.equal(focused(load(null))?.getAttribute('data-id'), 'DH-6', 'back on the card');
    assert.equal(focused(load(null)), null, 'once too');
    // A click the diagram took over, to light a path, opens nothing.
    const lit = load(null), node = card(lit, 'DH-6');
    node.addEventListener('click', (e) => e.preventDefault());
    fire(node, 'click', { detail: 1 });
    assert.equal(focused(load('DH-6')), null, 'a click that only lights the path leaves no mark');
  });
});

test('DH-2879 focus: a page that loads itself again while it waits leaves the focus where it was', () => {
  const address = tasksHref('shop', { task: 'DH-5', layout: 'board' }), store = new Map();
  const waiting = `${boardPage('DH-5')}<script id="waiting-reload"></script>`;
  const again = (body, pick) => {
    const page = live(body, address, {}, { store });
    pick(page)?.focus();
    page.win.listeners.pagehide?.({});
    return live(body, address, {}, { store });
  };
  const copy = again(waiting, (page) => page.doc.querySelector('.stable-link'));
  assert.ok(focused(copy)?.classList.contains('stable-link'), 'the same link has the focus');
  const row = again(waiting, (page) => page.cardLink('DH-7'));
  assert.equal(focused(row), row.cardLink('DH-7'), 'or the same card');
  assert.equal(focused(again(waiting, () => null)), null, 'nothing is focused when nothing was');
  assert.equal(focused(again(boardPage('DH-5'), (page) => page.cardLink('DH-7'))), null, 'a page that does not wait keeps to the browser\'s own way');
});

test('DH-2898: a task names the open tasks that wait for it, each with a link', () => {
  const rows = [{ id: 'DH-6', stage: 'READY', dependencies: ['DH-5'] }, { id: 'DH-9', stage: 'IDEA', dependencies: ['DH-1', 'DH-5'] },
    { id: 'DH-12', stage: 'DONE', dependencies: ['DH-5'] }, { id: 'DH-13', stage: 'CLOSED', dependencies: ['DH-5'] }, { id: 'DH-14', stage: 'READY', dependencies: ['DH-1'] }, { id: 'DH-15', stage: 'READY' }];
  const shown = (stage, tasks = rows) => header(tasksView(project, { read: (args) => (args[0] === 'list' ? { tasks } : args[0] === 'show' ? showOf({ derived: { stage } }) : args[0] === 'findings' ? { advice: [] } : { history: [] }), selected: 'DH-5', ctx: { now: 0 } }));
  const link = (id) => `<a href="/p/shop/tasks?task=${id}&amp;layout=list">${id}</a>`;
  assert.ok(shown('IMPLEMENTING').includes(`<li><span class="fact-label">Blocks</span> ${link('DH-6')}, ${link('DH-9')}</li>`), shown('IMPLEMENTING'));
  assert.ok(!shown('IMPLEMENTING', []).includes('Blocks'), 'nothing waits for it');
  assert.ok(!shown('ACCEPTANCE').includes('Blocks'), 'a landed task holds nobody up');
});

test('DH-2898: a finished task says in its heading what the review said, when it landed and when it was accepted', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  const row = (type, at, outcome = null) => ({ type, at, outcome, actor: { kind: 'agent', id: 'claude:x' } });
  const all = [row('review', '2026-12-24T07:00:00Z', 'approve'), row('verify', '2026-12-24T08:00:00Z'), row('owner-decision', '2026-12-24T10:30:00Z', 'accept')];
  const shown = (history, stage = 'DONE') => tasksView(project, { read: (args) => (args[0] === 'list' ? { tasks: [] } : args[0] === 'show' ? showOf({ derived: { stage, condition: null, claim: null } }) : args[0] === 'findings' ? { advice: [] } : history && { history }), selected: 'DH-5', ctx: { now } });
  const told = (history, stage) => /<li class="fact-waits">([\s\S]*?)<\/li>/.exec(header(shown(history, stage)))?.[1];
  const said = (history) => told(history)?.replace(/<[^>]+>/g, '');
  assert.equal(said(all), 'Review approved · landed 4 h ago · accepted 1 h ago · History');
  const [, target] = /<a href="#([^"]+)">History<\/a>$/.exec(told(all)) ?? assert.fail(told(all));
  assert.match(shown(all), new RegExp(`<section id="${target}"><h2>History</h2>`), 'the link leads to the history of the same page');
  assert.equal(said(all.slice(1)), 'Landed 4 h ago · accepted 1 h ago · History', 'no review is recorded');
  assert.equal(said([row('review', '2026-12-24T06:00:00Z', 'changes'), row('recheck', '2026-12-24T07:00:00Z', 'approve'), row('verify', '2026-12-24T08:00:00Z', 'failed'), row('landing', '2026-12-24T11:00:00Z')]), 'Review approved · History', 'the last word of the review; a failed landing check and a later arrival elsewhere are no landing');
  assert.equal(told([]), undefined, 'nothing is recorded');
  assert.equal(told(null), undefined, 'the history is still being read');
  assert.ok(!(told(all, 'ACCEPTANCE') ?? '').includes('landed'), 'an open task says what comes next instead');
});

test('DH-2898: while a task is fetched the loading line shows and the waiting reload stands still', async () => {
  const to = (id) => tasksHref('shop', { task: id, layout: 'board' });
  const page = live(boardPage('DH-5'), to('DH-5'), { [to('DH-6')]: boardPage('DH-6'), [to('DH-5')]: boardPage('DH-5') });
  const line = { hidden: true }, reload = [];
  page.doc.getElementById = (id) => (id === 'page-loading' ? line : null);
  page.win.waitingReload = (on) => reload.push(on);
  const answers = [];
  const { fetch } = page.win;
  page.win.fetch = async (url) => { await new Promise((resolve) => answers.push(resolve)); return fetch(url); };
  fire(page.cardLink('DH-6'), 'click');
  assert.deepEqual([line.hidden, reload], [false, [false]], 'the line shows from the click on');
  // A second choice before the first answers: the first answer ends nothing.
  fire(page.cardLink('DH-5'), 'click');
  answers[0]();
  await settle();
  assert.deepEqual([line.hidden, reload.includes(true)], [false, false]);
  answers[1]();
  await settle();
  assert.deepEqual([line.hidden, reload.at(-1)], [true, true], 'the task is there: no line, and the page goes on waiting');
  assert.equal(page.paneTitle(), 'DH-5 Title of DH-5');
});

test('DH-2898 drawn: the question mark stands behind the last word of the title at every width', async (t) => {
  const { binary, reason } = findBrowser();
  if (!binary) return void t.skip(reason);
  const titles = ['One', 'Print the price labels in two sizes', 'Print the price labels in two sizes so that customers read them from the door of the shop'];
  const body = titles.map((title) => pane(showOf({ meta: { title } }))).map((html) => `<article class="task-pane">${html}</article>`).join('');
  const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(shell([project], project, 'tasks', body, { views: [TASKS_VIEW], pagePort: 4000, running: 0 })));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await openBrowser(binary);
  try {
    await withPage(browser, `http://127.0.0.1:${server.address().port}/`, { width: 1440, features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, async ({ evaluate }) => {
      // Every width in steps smaller than a letter, so that some line ends at any place near the mark.
      const off = await evaluate(`(() => {
        const wrong = [], panes = [...document.querySelectorAll('.task-pane')];
        for (let width = 240; width <= 460; width += 5) {
          for (const p of panes) p.style.width = width + 'px';
          for (const [i, p] of panes.entries()) {
            const text = p.querySelector('.pane-title').firstChild, range = document.createRange();
            range.setStart(text, text.length - 1); range.setEnd(text, text.length);
            const last = range.getBoundingClientRect(), mark = p.querySelector('.pane-head > .how-link').getBoundingClientRect();
            const middle = (mark.top + mark.bottom) / 2, gap = mark.left - last.right;
            if (middle < last.top || middle > last.bottom || gap < 2 || gap > 16 || mark.right > p.getBoundingClientRect().right) wrong.push([width, i, Math.round(middle - last.top), Math.round(gap)]);
          }
        }
        return wrong;
      })()`);
      assert.deepEqual(off, []);
    });
  } finally { await browser.close(); await closeServer(server); }
});
