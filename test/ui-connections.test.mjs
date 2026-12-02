// DH-1234: the read-only Connections view of hb ui. Node state, link kinds, filters and a failing run source are asserted
// on the pure connectionsView with a fake pinned task read and stub run states; the Workflows run read is checked against
// a stub Archon console on loopback; the route, the node links, the task detail's link back and the focused view are
// checked on one fixture project served over loopback.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { git, link, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi } from './ui-page-helpers.mjs';
import { runObject, stubArchon } from './ui-workflow-helpers.mjs';
import { STAGES } from '../src/ui-components.mjs';
import { CONNECTIONS_VIEW, connectionsView } from '../src/ui-connections.mjs';
import { taskRunStates } from '../src/ui-workflows.mjs';

const NINE = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE', 'CLOSED'];
const project = { key: 'shop', name: 'shop', ledger: 'abc123def4567890' };
const LIVE = (states = {}) => ({ states: new Map(Object.entries(states)), unavailable: [] });

// The view over `tasks`, with the reads it made.
function render(tasks, { runs = LIVE(), show = null, focus = null } = {}) {
  const reads = [];
  const body = connectionsView(project, { read: (args) => { reads.push(args); return { tasks }; }, runs, show, focus });
  return { body, reads };
}

const text = (inner, cls) => { const m = new RegExp(`<text class="${cls}"[^>]*>([^<]*)</text>`).exec(inner); return m ? m[1] : null; };
const nodes = (body) => [...body.matchAll(/<a class="node" href="([^"]+)" data-id="([^"]+)" data-stage="([^"]+)" aria-label="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
  .map(([, href, id, stage, name, inner]) => ({ href, id, stage, name, title: text(inner, 'node-title'), label: text(inner, 'node-stage'), shownId: text(inner, 'node-id'), condition: text(inner, 'node-condition'), run: text(inner, 'node-run') }));
const byId = (body) => Object.fromEntries(nodes(body).map((n) => [n.id, n]));
const edges = (body) => [...body.matchAll(/<g class="edge edge-(\w+)" data-from="([^"]+)" data-to="([^"]+)">([\s\S]*?)<\/g>/g)]
  .map(([, kind, from, to, inner]) => ({ kind, from, to, ends: [...inner.matchAll(/<text class="edge-end"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]) }));
const columns = (body) => [...body.matchAll(/<g class="stage-column" data-stage="([^"]+)">/g)].map((m) => m[1]);
const notDrawn = (body) => [...body.matchAll(/<li class="source-problem"><strong>Not drawn:<\/strong> ([^<]*)<\/li>/g)].map((m) => m[1]);

test('each node shows its id, cut title, stage label and colour hook, condition and run state, one column per stage', () => {
  const long = `Make <b>the</b> page ${'a little faster '.repeat(5)}end`;
  const tasks = NINE.map((stage, i) => ({ id: `DH-${i + 1}`, title: i === 0 ? long : `Task ${i + 1}`, stage, condition: null, claimant: null }));
  Object.assign(tasks[1], { condition: 'PAUSED' });
  Object.assign(tasks[2], { claimant: 'codex:w1' });
  Object.assign(tasks[3], { condition: 'PAUSED', claimant: 'claude:<w2>' });
  const { body, reads } = render(tasks, { runs: LIVE({ 'DH-4': 'running', 'DH-5': 'waiting' }), show: 'all' });
  assert.deepEqual(reads, [['list', '--all', '--ref', project.ledger, '--no-fetch']], 'one pinned list read of every task');
  assert.deepEqual(columns(body), NINE, 'one stage column per stage, CLOSED included');
  const at = byId(body);
  for (const [i, stage] of NINE.entries()) {
    const n = at[`DH-${i + 1}`];
    assert.equal(n.stage, stage, `${n.id}: the node carries its stage, which the shared stage colours key on`);
    assert.equal(n.label, stage, `${n.id}: the stage label`);
    assert.equal(n.shownId, n.id, `${n.id}: the id`);
    assert.equal(n.href, `/p/shop/task/${n.id}`, `${n.id}: the node links its stable task detail`);
  }
  assert.equal(at['DH-2'].condition, 'paused');
  assert.equal(at['DH-3'].condition, 'claimed by codex:w1');
  assert.equal(at['DH-4'].condition, 'paused · claimed by claude:&lt;w2&gt;', 'both shown together, escaped');
  assert.equal(at['DH-1'].condition, null, 'neither: no condition line');
  assert.equal(at['DH-4'].run, 'run in progress');
  assert.equal(at['DH-5'].run, 'waits on a decision');
  assert.equal(at['DH-1'].run, null, 'no live run: no run line');
  // The title is cut to one bounded line; the full title, escaped, is the node's accessible name.
  assert.equal(at['DH-1'].title, 'Make &lt;b&gt;the&lt;/b&gt; page a little fas…', 'cut to 34 characters, escaped');
  assert.equal(at['DH-1'].name, `DH-1: ${long.replace(/</g, '&lt;').replace(/>/g, '&gt;')}`);
  assert.ok(!body.includes('<b>the</b>'), 'no ledger markup reaches the page');
  assert.match(CONNECTIONS_VIEW.style, /\.node-mark,\.node-stage\{fill:var\(--dot\)\}/, 'the stage colour fills the node mark and label');
});

test('parent-child, dependency and related edges are drawn and told apart, and a missing target is named, not drawn', () => {
  const tasks = [
    { id: 'DH-1', title: 'Parent', stage: 'REFINING' },
    { id: 'DH-2', title: 'Child one', stage: 'READY', parent_task_id: 'DH-1' },
    { id: 'DH-3', title: 'Child two', stage: 'READY', parent_task_id: 'DH-1' },
    { id: 'DH-4', title: 'Dependent', stage: 'IDEA', dependencies: ['DH-2'] },
    { id: 'DH-5', title: 'Referrer', stage: 'IDEA', references: ['DH-3'] },
    { id: 'DH-6', title: 'Dangling', stage: 'IDEA', parent_task_id: 'DH-406', dependencies: ['DH-405'], references: ['DH-<404>'] },
  ];
  const { body } = render(tasks);
  assert.deepEqual(edges(body), [
    { kind: 'parent', from: 'DH-2', to: 'DH-1', ends: [] },
    { kind: 'parent', from: 'DH-3', to: 'DH-1', ends: [] },
    { kind: 'dependency', from: 'DH-4', to: 'DH-2', ends: ['depends on', 'blocks'] },
    { kind: 'related', from: 'DH-5', to: 'DH-3', ends: [] },
  ], 'one parent edge per child, one dependency edge reading depends on and blocks, one related edge per reference');
  assert.match(body, /<g class="edge edge-dependency" data-from="DH-4" data-to="DH-2"><title>DH-4 depends on DH-2; DH-2 blocks DH-4<\/title>/);
  const legend = /<ul class="conn-legend"[^>]*>([\s\S]*?)<\/ul>/.exec(body)[1];
  assert.deepEqual([...legend.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1]), ['parent', 'dependency', 'related'], 'a legend for the three kinds');
  for (const kind of ['parent', 'dependency', 'related']) assert.match(CONNECTIONS_VIEW.style, new RegExp(`\\.edge-${kind} path,line\\.edge-${kind}\\{stroke:`), `${kind} has its own stroke`);
  assert.deepEqual(notDrawn(body), ['DH-6 names parent DH-406, which is not on the ledger', 'DH-6 depends on DH-405, which is not on the ledger', 'DH-6 references DH-&lt;404&gt;, which is not on the ledger']);
  assert.ok(!/data-to="DH-40/.test(body) && !body.includes('DH-<404>'), 'a missing target is not drawn, and its name is escaped');
});

// The focus fixture: DH-3 links DH-1, DH-2, DH-4 and DH-5; DH-5>DH-4 joins two of its neighbours; DH-6 hangs off DH-5.
const FOCUS_TASKS = [
  { id: 'DH-1', title: 'Shipped', stage: 'DONE' },
  { id: 'DH-2', title: 'Dropped', stage: 'CLOSED', references: ['DH-3'] },
  { id: 'DH-3', title: 'Focus', stage: 'READY', dependencies: ['DH-1'] },
  { id: 'DH-4', title: 'Child', stage: 'IDEA', parent_task_id: 'DH-3' },
  { id: 'DH-5', title: 'Peer', stage: 'REFINING', references: ['DH-3'], dependencies: ['DH-4'] },
  { id: 'DH-6', title: 'Far', stage: 'IDEA', parent_task_id: 'DH-5' },
  { id: 'DH-7', title: 'Alone', stage: 'IDEA' },
];

test('the default shows open work without DONE and CLOSED and their edges, ?show=all adds them, ?focus keeps one task and its neighbours', () => {
  const tasks = FOCUS_TASKS;
  const ids = (body) => nodes(body).map((n) => n.id).sort();
  const pairs = (body) => edges(body).map((e) => `${e.from}>${e.to}`).sort();
  const open = render(tasks).body;
  assert.deepEqual(ids(open), ['DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7'], 'no query: DONE and CLOSED nodes are hidden');
  assert.ok(!/data-stage="(?:DONE|CLOSED)"/.test(open), 'no DONE or CLOSED node or column');
  assert.deepEqual(pairs(open), ['DH-4>DH-3', 'DH-5>DH-3', 'DH-5>DH-4', 'DH-6>DH-5'], 'and their edges');
  assert.deepEqual(columns(open), ['IDEA', 'REFINING', 'READY']);
  assert.match(open, /<a class="conn-filter on" href="\/p\/shop\/connections" aria-current="page">Open work<\/a><a class="conn-filter" href="\/p\/shop\/connections\?show=all">All tasks<\/a>/, 'the filters are stable links, and the view offers ?show=all');
  const all = render(tasks, { show: 'all' }).body;
  assert.deepEqual(ids(all), ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7'], '?show=all renders DONE and CLOSED');
  assert.deepEqual(pairs(all), ['DH-2>DH-3', 'DH-3>DH-1', 'DH-4>DH-3', 'DH-5>DH-3', 'DH-5>DH-4', 'DH-6>DH-5']);
  assert.match(all, /<a class="conn-filter" href="\/p\/shop\/connections">Open work<\/a><a class="conn-filter on" href="\/p\/shop\/connections\?show=all" aria-current="page">All tasks<\/a>/);
  const focused = render(tasks, { focus: 'DH-3' }).body;
  assert.deepEqual(ids(focused), ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5'], 'the task, its dependency, child and references either way');
  assert.deepEqual(pairs(focused), ['DH-2>DH-3', 'DH-3>DH-1', 'DH-4>DH-3', 'DH-5>DH-3', 'DH-5>DH-4'], 'the edges among them, none to DH-6');
  assert.match(focused, /<span class="conn-filter on">Around DH-3<\/span>/);
  const unknown = render(tasks, { focus: 'DH-99' }).body;
  assert.match(unknown, /<strong>Focus:<\/strong> DH-99 is not on the ledger, so every task is shown/);
  assert.equal(nodes(unknown).length, 7);
});

test('the lead is one plain line with no read-when-started text, and the ledger revision only inside a details element', () => {
  const { body } = render([{ id: 'DH-1', title: 'A', stage: 'READY' }]);
  let depth = 0;
  const outside = body.split(/(<details\b[^>]*>|<\/details>)/).filter((part) => {
    if (part.startsWith('<details')) { depth += 1; return false; }
    if (part === '</details>') { depth -= 1; return false; }
    return depth === 0;
  }).join('');
  assert.match(body, /<p class="lead">[^<]*<\/p>/, 'the lead is one plain line');
  assert.ok(!body.includes('read when this page started'));
  assert.ok(!outside.includes('abc123def456'), 'no ledger hash outside a details element');
  assert.ok(body.includes('abc123def456'), 'the ledger revision stays inside the toggle');
});

test('a failing run source leaves every node and edge, names the run state unavailable and the source once', () => {
  const tasks = [{ id: 'DH-1', title: 'A', stage: 'READY' }, { id: 'DH-2', title: 'B', stage: 'IDEA', dependencies: ['DH-1'] }];
  const runs = { states: new Map(), unavailable: [{ source: 'Archon run list', reason: 'answered 500' }] };
  const { body } = render(tasks, { runs });
  assert.deepEqual(nodes(body).map((n) => [n.id, n.run]), [['DH-2', 'run state unavailable'], ['DH-1', 'run state unavailable']], 'no run state is invented');
  assert.equal(edges(body).length, 1, 'the edge stays');
  assert.equal((body.match(/Archon run list/g) ?? []).length, 1, 'the source is named once');
  assert.match(body, /<strong>Run states not shown:<\/strong> the run source is unavailable: Archon run list \(answered 500\)/);
});

test('DH-1387: with no console started, one quiet line links the console and no card carries run text', () => {
  const tasks = [{ id: 'DH-1', title: 'A', stage: 'READY' }, { id: 'DH-2', title: 'B', stage: 'IDEA', dependencies: ['DH-1'] }];
  const runs = { states: new Map(), unavailable: [{ source: 'Archon console', reason: 'no console is running', idle: true }] };
  const { body } = render(tasks, { runs });
  assert.ok(!body.includes('Run states not shown'), 'no warning box');
  const quiet = body.match(/<p class="muted idle">[\s\S]*?<\/p>/g) ?? [];
  assert.equal(quiet.length, 1, 'one quiet line');
  assert.match(quiet[0], /href="\/p\/shop\/open\/console"/);
  assert.deepEqual(nodes(body).map((n) => [n.id, n.run ?? '']), [['DH-2', ''], ['DH-1', '']], 'no run text on any card');
  assert.equal(edges(body).length, 1, 'the edge stays');
});

test('the run read gives each task its newest active run, waiting when paused, and names a console that fails', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TEST_TMP, 'ui-conn-runs-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: dir }] });
  t.after(() => stub.close());
  const [cb] = stub.codebases;
  for (const [id, task, status, startedAt] of [['run-0001-a', 'DH-1', 'running', 0], ['run-0002-b', 'DH-2', 'running', 1000], ['run-0003-b', 'DH-2', 'paused', 2000], ['run-0004-c', 'DH-3', 'completed', 3000]]) {
    stub.runs.set(id, { run: runObject({ id, status, origin: dir, codebase: cb, startedAt, message: `Backlog task ${task} (version abc): T` }), events: [] });
  }
  const read = await taskRunStates({ dir }, { consoleUrl: stub.url, legacy: false });
  assert.deepEqual(read.unavailable, []);
  assert.deepEqual([...read.states].sort(), [['DH-1', 'running'], ['DH-2', 'waiting']], 'the newest active run counts; a settled run gives none');
  assert.ok(stub.requests.every((r) => r.method === 'GET'), 'only GETs');
  stub.failing = { '/api/dashboard/runs': 500 };
  const failed = await taskRunStates({ dir }, { consoleUrl: stub.url, legacy: false });
  assert.deepEqual(failed.unavailable, [{ source: 'Archon run list', reason: 'answered 500' }]);
  assert.equal(failed.states.size, 0);
  const down = await taskRunStates({ dir }, { consoleUrl: null, legacy: false });
  assert.deepEqual(down.unavailable.map((u) => [u.source, u.idle]), [['Archon console', true]], 'no console started reads as idle');
});

// DH-1 the parent of DH-2; DH-3 unlinked.
const pageFixture = () => snapshot('ui-connections', () => {
  const p = setup(3);
  link(p.project, 'DH-2', 'DH-1');
  return p;
});

test('every node links its task detail, the detail links the focused diagram, and the page writes nothing', async (t) => {
  const box = boxFor('connections');
  const dir = install(pageFixture(), { name: 'shop' });
  const ledger = () => git(dir, 'rev-parse', 'origin/hb/backlog');
  const before = ledger();
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const at = (route) => readAt(new URL(route, url).toString());
  const all = await at('/p/shop/connections');
  assert.deepEqual(nodes(all).map((n) => [n.id, n.href]).sort(), [['DH-1', '/p/shop/task/DH-1'], ['DH-2', '/p/shop/task/DH-2'], ['DH-3', '/p/shop/task/DH-3']]);
  assert.deepEqual(edges(all).map((e) => [e.kind, e.from, e.to]), [['parent', 'DH-2', 'DH-1']], 'the recorded parent link from the real list read');
  assert.match(all, /<a class="section-link on" href="\/p\/shop\/connections"><svg[\s\S]*?<\/svg> Connections<\/a>/, 'the nav links Connections, current');
  // The fixture's console is a 0.14.0 console, which the run read does not read: named once, nothing invented.
  assert.equal((all.match(/the run source is unavailable/g) ?? []).length, 1);
  assert.ok(nodes(all).every((n) => n.run === 'run state unavailable'));
  const css = all.slice(all.indexOf('<style>'), all.indexOf('</style>'));
  for (const stage of [...STAGES, 'CLOSED']) assert.match(css, new RegExp(`\\[data-stage=${stage}\\]\\{--dot:#[0-9a-f]{6}\\}`), `the shell carries a colour for ${stage}`);
  const detail = await at('/p/shop/task/DH-2');
  const back = /<a class="connections-link" href="([^"]+)">/.exec(detail);
  assert.ok(back, 'the task detail links the diagram');
  assert.equal(back[1], '/p/shop/connections?focus=DH-2');
  const focused = await at(back[1]);
  assert.deepEqual(nodes(focused).map((n) => n.id).sort(), ['DH-1', 'DH-2'], 'the link returns the focused view, without DH-3');
  const help = await at('/p/shop/help');
  assert.match(help, /<strong>Connections<\/strong> draws each task in its stage column/, 'Help names the view');
  assert.equal(ledger(), before, 'no ledger commit is written');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1310: the page's one inline script, run under node:vm against a stubbed document parsed from the rendered body.
// The stub knows only single-class selectors, so the script stays within what it can answer; `fire` bubbles an event
// from its target and returns whether the default was prevented. RECT is the scroll box on screen; the diagram's SVG
// keeps its own pixel size (its width and height) inside the box's 16-pixel padding, as the page's style leaves it.
const RECT = { left: 10, top: 20, width: 500, height: 400 };

function parse(html) {
  const element = (tag, attrs, parent) => {
    const classes = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    const listeners = {};
    const only = (sel) => { assert.match(sel, /^\.[\w-]+$/, `the stub answers single-class selectors, not ${sel}`); return sel.slice(1); };
    const e = {
      tag, attrs, parent, children: [], listeners, hidden: 'hidden' in attrs, textContent: '',
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on = !classes.has(c)) => { if (on) classes.add(c); else classes.delete(c); return on; } },
      getAttribute: (n) => (n in attrs ? attrs[n] : null),
      setAttribute: (n, v) => { attrs[n] = String(v); },
      addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
      closest: (sel) => { const c = only(sel); for (let x = e; x; x = x.parent) if (x.classList.contains(c)) return x; return null; },
      querySelectorAll: (sel) => { const c = only(sel), out = []; const walk = (x) => { for (const k of x.children) { if (k.classList.contains(c)) out.push(k); walk(k); } }; walk(e); return out; },
      querySelector: (sel) => e.querySelectorAll(sel)[0] ?? null,
      getBoundingClientRect: () => (tag === 'svg' && 'width' in attrs ? { left: RECT.left + 16, top: RECT.top + 16, width: Number(attrs.width), height: Number(attrs.height) } : { ...RECT }),
      setPointerCapture: () => {},
    };
    parent?.children.push(e);
    return e;
  };
  const root = element('#document', {}, null);
  const stack = [root];
  for (const [, close, tag, rest] of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g)) {
    if (close) { const i = stack.map((x) => x.tag).lastIndexOf(tag); if (i > 0) stack.length = i; continue; }
    const attrs = Object.fromEntries([...rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], m[2] ?? '']));
    const e = element(tag, attrs, stack.at(-1));
    if (!rest.endsWith('/')) stack.push(e);
  }
  return root;
}

function fire(target, type, props = {}) {
  let prevented = false;
  const ev = { type, target, button: 0, ctrlKey: false, shiftKey: false, metaKey: false, pointerId: 1, clientX: 0, clientY: 0, deltaY: 0, ...props, preventDefault() { prevented = true; } };
  for (let x = target; x; x = x.parent) for (const fn of x.listeners[type] ?? []) fn(ev);
  return prevented;
}

// The rendered page with its script run: the document, the parts a test drives, and the viewBox as numbers. It draws
// every task (?show=all), DONE and CLOSED included, as the pan, zoom and highlight cases count them.
function live(tasks = FOCUS_TASKS) {
  const { body } = render(tasks, { show: 'all' });
  const scripts = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'one inline script');
  const doc = parse(body.replace(scripts[0][0], ''));
  vm.runInNewContext(scripts[0][1], { document: doc });
  const q = (sel) => doc.querySelector(sel);
  const svg = q('.conn-graph');
  const node = (id) => svg.querySelectorAll('.node').find((n) => n.getAttribute('data-id') === id);
  const edge = (pair) => svg.querySelectorAll('.edge').find((g) => `${g.getAttribute('data-from')}>${g.getAttribute('data-to')}` === pair);
  const button = (name) => q('.conn-bar').querySelectorAll('.conn-zoom').find((b) => b.getAttribute('data-zoom') === name);
  const box = () => svg.getAttribute('viewBox').split(' ').map(Number);
  return { body, doc, scroll: q('.conn-scroll'), svg, bar: q('.conn-bar'), selection: q('.conn-selection'), open: q('.conn-open'), node, edge, button, box, first: svg.getAttribute('viewBox') };
}

// The diagram point under a client point, as an SVG viewBox with the default xMidYMid meet maps it into the SVG's rect r.
function at(box, x, y, r) {
  const s = Math.max(box[2] / r.width, box[3] / r.height);
  return [box[0] + box[2] / 2 + (x - r.left - r.width / 2) * s, box[1] + box[3] / 2 + (y - r.top - r.height / 2) * s];
}
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${what}: ${actual} is not ${expected}`);
const nearAll = (actual, expected, what) => expected.forEach((v, i) => near(actual[i], v, `${what}[${i}]`));

test('the Connections body carries one inline script, keyboard buttons for Zoom in, Zoom out and Fit, and a selection bar', () => {
  const { body } = render(FOCUS_TASKS);
  assert.deepEqual(body.match(/<script\b[^>]*>/g), ['<script>'], 'exactly one script, with no src');
  for (const name of ['Zoom in', 'Zoom out', 'Fit']) assert.match(body, new RegExp(`<button type="button"[^>]*>${name}</button>`), `${name} is a button the keyboard reaches`);
  assert.match(body, /<p class="conn-selection"[^>]*><span class="conn-name"><\/span> <a class="conn-open"><\/a><\/p>/, 'a selection bar with the task name and its Open link');
  assert.match(body, /<div class="conn-bar" hidden>/, 'the bar is hidden until the script runs, so a page without scripting is unchanged');
  assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(body), 'no outside address');
  assert.equal(render([]).body.includes('<script'), false, 'no diagram, no script');
  const page = live();
  assert.equal(page.bar.hidden, false, 'the script shows the bar');
  assert.ok(page.scroll.classList.contains('pannable'), 'and makes the scroll box pannable');
  assert.match(CONNECTIONS_VIEW.style, /\.conn-scroll\.pannable\{[^}]*overflow:hidden;[^}]*touch-action:none;[^}]*cursor:grab/);
});

test('a drag of more than 4 pixels pans the viewBox by the distance in diagram units; a press without it does not', () => {
  const { scroll, svg, node, box, first } = live();
  const b0 = box();
  const r = svg.getBoundingClientRect(), s = Math.max(b0[2] / r.width, b0[3] / r.height);
  // DH-1379: five columns are 1580 units wide; the 466-pixel inner box fits them at the half-size floor, k = 0.5.
  assert.equal(s, 2, 'the first view draws one diagram unit per k = 0.5 pixels');
  fire(scroll, 'pointerdown', { clientX: 100, clientY: 100 });
  fire(scroll, 'pointermove', { clientX: 102, clientY: 103 });
  fire(scroll, 'pointerup', { clientX: 102, clientY: 103 });
  assert.equal(svg.getAttribute('viewBox'), first, 'a 3.6-pixel wobble does not pan');
  fire(node('DH-3'), 'pointerdown', { clientX: 100, clientY: 100 });
  fire(node('DH-3'), 'pointermove', { clientX: 130, clientY: 90 });
  fire(node('DH-3'), 'pointerup', { clientX: 130, clientY: 90 });
  nearAll(box(), [b0[0] - 30 * s, b0[1] + 10 * s, b0[2], b0[3]], 'the content follows the pointer');
});

test('wheel, Zoom in, Zoom out and a pinch zoom about their anchor, between 0.25 and 4 times, and Fit restores the first viewBox', () => {
  const { scroll, button, box, first, svg } = live();
  const base = box();
  const m = () => base[2] / box()[2];
  const zooms = (act, factor, x, y, what) => {
    const before = box(), m0 = m(), point = at(before, x, y, svg.getBoundingClientRect());
    act();
    near(m(), m0 * factor, `${what}: magnification`);
    nearAll(at(box(), x, y, svg.getBoundingClientRect()), point, `${what}: the diagram point under the anchor`);
    near(box()[2] / box()[3], base[2] / base[3], `${what}: the aspect stays`);
  };
  const centre = [RECT.left + RECT.width / 2, RECT.top + RECT.height / 2]; // the visible scroll box's centre
  let prevented = null;
  zooms(() => { prevented = fire(scroll, 'wheel', { deltaY: -100, clientX: 120, clientY: 300 }); }, 1.2, 120, 300, 'wheel up');
  assert.equal(prevented, true, 'the wheel zooms instead of scrolling the page');
  zooms(() => fire(scroll, 'wheel', { deltaY: 100, clientX: 400, clientY: 60 }), 1 / 1.2, 400, 60, 'wheel down');
  zooms(() => fire(button('in'), 'click'), 1.2, ...centre, 'Zoom in');
  zooms(() => fire(button('out'), 'click'), 1 / 1.2, ...centre, 'Zoom out');
  fire(scroll, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 200 });
  fire(scroll, 'pointerdown', { pointerId: 2, clientX: 300, clientY: 200 });
  zooms(() => fire(scroll, 'pointermove', { pointerId: 2, clientX: 400, clientY: 200 }), 1.5, 250, 200, 'pinch apart');
  zooms(() => fire(scroll, 'pointermove', { pointerId: 1, clientX: 250, clientY: 200 }), 0.5, 325, 200, 'pinch together');
  fire(scroll, 'pointerup', { pointerId: 1 });
  fire(scroll, 'pointerup', { pointerId: 2 });
  for (let i = 0; i < 20; i++) fire(button('in'), 'click');
  near(m(), 4, 'zoom in stops at 4');
  for (let i = 0; i < 40; i++) fire(scroll, 'wheel', { deltaY: 50, clientX: 200, clientY: 200 });
  near(m(), 0.25, 'zoom out stops at 0.25');
  const fitted = [svg.getAttribute('width'), svg.getAttribute('height')];
  assert.deepEqual(fitted, [String(base[2] / 2), String(base[3] / 2)], 'the first view of five columns is the fitted half size');
  fire(button('fit'), 'click');
  assert.equal(svg.getAttribute('viewBox'), first, 'Fit restores the first viewBox exactly');
  assert.deepEqual([svg.getAttribute('width'), svg.getAttribute('height')], fitted, 'and the fitted pixel size, never shrunk again');
});

test('a large project starts at full size and zooms to 4 times it: the SVG keeps its pixel size and the box clips it', () => {
  const tasks = Array.from({ length: 800 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Shipped ${i + 1}`, stage: 'DONE' }));
  const { svg, button, box, first } = live(tasks);
  const [, , w, h] = first.split(' ').map(Number);
  assert.ok(h > 80000, `a column of 800 tasks is ${h} units tall`);
  assert.deepEqual([svg.getAttribute('width'), svg.getAttribute('height')], [String(w), String(h)], 'the SVG keeps its own size, one unit per pixel');
  assert.doesNotMatch(CONNECTIONS_VIEW.style, /\.conn-graph\{[^}]*(?:width|height):/, 'no style stretches or shrinks the SVG to the box');
  assert.match(CONNECTIONS_VIEW.style, /\.conn-scroll\.pannable\{[^}]*max-height:70vh/, 'the box clips it');
  const pixelsPerUnit = () => svg.getBoundingClientRect().width / box()[2];
  assert.equal(pixelsPerUnit(), 1, 'the first view draws every node at full size');
  for (let i = 0; i < 20; i++) fire(button('in'), 'click');
  near(pixelsPerUnit(), 4, 'the largest zoom draws a node at 4 times full size');
});

// DH-1379: the first view fits the SVG's width to the box's inner width (the 500-pixel RECT less 34 of padding and
// border), never below half size, and a note says the diagram continues when even half size is wider.
const inColumns = (n) => NINE.slice(0, n).map((stage, i) => ({ id: `DH-${i + 1}`, title: `In ${stage}`, stage }));
const size = (svg) => [Number(svg.getAttribute('width')), Number(svg.getAttribute('height'))];

test('two columns shrink to the 466-pixel inner width of the box, and the continues note stays hidden', () => {
  const { svg, first, doc } = live(inColumns(2));
  const [, , w, h] = first.split(' ').map(Number);
  assert.equal(w, 620, 'two columns are 620 units wide');
  assert.deepEqual(size(svg), [466, Math.round(h * 466 / 620)], 'the SVG fits the inner width, its aspect kept');
  assert.equal(svg.getAttribute('viewBox'), first, 'the viewBox is unchanged');
  assert.equal(doc.querySelector('.conn-more')?.hidden, true);
});

test('seven columns stop at half size, and the note says the diagram continues to the right', () => {
  const { svg, first, doc, body } = live(inColumns(7));
  const [, , w, h] = first.split(' ').map(Number);
  assert.equal(w, 2220, 'seven columns are 2220 units wide');
  assert.deepEqual(size(svg), [1110, Math.round(h / 2)], 'half size is the floor');
  const more = doc.querySelector('.conn-more') ?? {};
  assert.equal(more.hidden, false, 'the note is shown');
  assert.match(body, /<p class="conn-more" hidden>The diagram continues to the right: drag to pan\.<\/p>/, 'hidden without scripting');
  assert.match(CONNECTIONS_VIEW.style, /\.conn-more\[hidden\]\{display:none\}/);
});

test('one column narrower than the box keeps its natural size, at the first view and after Fit', () => {
  const { svg, first, doc, button } = live(inColumns(1));
  const natural = first.split(' ').slice(2).map(Number);
  assert.deepEqual(size(svg), natural, 'one column is narrower than the box: full size');
  assert.equal(doc.querySelector('.conn-more')?.hidden, true);
  fire(button('in'), 'click');
  fire(button('fit'), 'click');
  assert.deepEqual(size(svg), natural, 'Fit keeps it at full size');
  assert.equal(doc.querySelector('.conn-more')?.hidden, true);
});

test('clicking a task highlights it, its own links and their other ends and fades the rest; again or the background clears it', () => {
  const { svg, scroll, node, edge, selection } = live();
  const faded = () => [...svg.querySelectorAll('.node'), ...svg.querySelectorAll('.edge')].filter((x) => x.classList.contains('faded'))
    .map((x) => x.getAttribute('data-id') ?? `${x.getAttribute('data-from')}>${x.getAttribute('data-to')}`).sort();
  assert.equal(fire(node('DH-3'), 'click'), true);
  assert.deepEqual(faded(), ['DH-5>DH-4', 'DH-6', 'DH-6>DH-5', 'DH-7'], 'only DH-6, DH-7 and the links that do not touch DH-3 fade');
  for (const pair of ['DH-2>DH-3', 'DH-3>DH-1', 'DH-4>DH-3', 'DH-5>DH-3']) assert.ok(!edge(pair).classList.contains('faded'), `${pair} stays`);
  assert.ok(svg.classList.contains('has-selection') && node('DH-3').classList.contains('selected'));
  assert.equal(selection.hidden, false);
  const opacity = /\.conn-graph\.has-selection \.faded\{opacity:([\d.]+)\}/.exec(CONNECTIONS_VIEW.style);
  assert.ok(opacity && Number(opacity[1]) <= 0.15, 'a faded part is almost transparent');
  fire(node('DH-3'), 'click');
  assert.deepEqual(faded(), [], 'clicking it again clears every fade');
  assert.ok(!svg.classList.contains('has-selection') && selection.hidden);
  fire(node('DH-3'), 'click');
  fire(svg, 'click');
  assert.deepEqual(faded(), [], 'the background clears it');
  fire(node('DH-6'), 'click');
  fire(node('DH-3'), 'click');
  assert.deepEqual(faded(), ['DH-5>DH-4', 'DH-6', 'DH-6>DH-5', 'DH-7'], 'another task moves the highlight');
  fire(svg, 'click');
  fire(node('DH-3'), 'pointerdown', { clientX: 50, clientY: 50 });
  fire(node('DH-3'), 'pointermove', { clientX: 90, clientY: 50 });
  fire(node('DH-3'), 'pointerup', { clientX: 90, clientY: 50 });
  assert.equal(fire(scroll, 'click'), true, 'the click ending a drag neither navigates');
  assert.deepEqual(faded(), [], 'nor selects');
  assert.ok(!node('DH-3').classList.contains('selected'));
});

test('a plain click on a task is prevented and names it in the bar with its Open link; a modified or middle click is left alone', () => {
  const { svg, node, open, doc } = live();
  for (const mod of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { button: 1 }]) {
    assert.equal(fire(node('DH-3'), 'click', mod), false, `${JSON.stringify(mod)} reaches the task's detail`);
    assert.ok(!svg.classList.contains('has-selection') && !node('DH-3').classList.contains('selected'), `${JSON.stringify(mod)} selects nothing`);
  }
  assert.equal(fire(node('DH-3'), 'click'), true, 'a plain click selects instead of following the link');
  assert.equal(open.getAttribute('href'), '/p/shop/task/DH-3');
  assert.equal(open.textContent, 'Open DH-3');
  assert.equal(doc.querySelector('.conn-name').textContent, 'DH-3: Focus');
});

test('Help describes moving, zooming and highlighting the Connections diagram', () => {
  assert.match(CONNECTIONS_VIEW.help, /^<strong>Connections<\/strong> draws each task in its stage column/);
  for (const word of ['Drag', 'pinch', 'Fit', 'highlight']) assert.ok(CONNECTIONS_VIEW.help.includes(word), `Help names ${word}`);
});
