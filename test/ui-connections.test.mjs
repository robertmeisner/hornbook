// DH-1234: the links diagram of hb ui, the Tasks page's Links layout since DH-1442. Node state, link kinds, the Done
// choice and a failing run source are asserted on the Tasks view's tasksBoard with a fake pinned task read and stub run
// states; the Workflows run read is checked against a stub Archon console on loopback; the route, the node links, the task
// detail's link back and the chosen task are checked on one fixture project served over loopback.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { closeServer } from './ui-server-cleanup.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { Worker } from 'node:worker_threads';
import { git, link, setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi } from './ui-page-helpers.mjs';
import { STAGES } from '../src/ui-components.mjs';
import { shell } from '../src/ui-shell.mjs';
import { LINKS_STYLE, connections } from '../src/ui-connections.mjs';
import { TASKS_VIEW, tasksBoard, tasksHref } from '../src/ui-tasks.mjs';
import { taskRunStates } from '../src/ui-workflows.mjs';

const NINE = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE', 'CLOSED'];
const project = { key: 'shop', name: 'shop', ledger: 'abc123def4567890' };
const LIVE = (states = {}) => ({ states: new Map(Object.entries(states)), unavailable: [] });

// The Tasks page's Links layout over `tasks`, with the reads it made; `allDone` is `?done=all` and `selected` the chosen
// task, whose pane reads find nothing.
function render(tasks, { runs = LIVE(), allDone = false, selected = null, key = project.key, needsYou = [], now = 0 } = {}) {
  const reads = [];
  const read = (args) => { reads.push(args); return args[0] === 'list' ? { tasks } : args[0] === 'show' ? { id: args[1], meta: { title: 'Shown' } } : {}; };
  const href = (over) => tasksHref(key, { task: selected, allDone, ...over });
  const body = tasksBoard({ ...project, key, needsYou }, { read, runs, allDone, selected, href, ctx: { now } });
  return { body, reads };
}
// The diagram's style, which the Tasks page carries.
const STYLE = LINKS_STYLE;

const text = (inner, cls) => { const m = new RegExp(`<text class="${cls}"[^>]*>([^<]*)</text>`).exec(inner); return m ? m[1] : null; };
const nodes = (body) => [...body.matchAll(/<a class="node" href="([^"]+)" data-id="([^"]+)" data-stage="([^"]+)" aria-label="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
  .map(([, href, id, stage, name, inner]) => ({ href, id, stage, name, title: text(inner, 'node-title'), label: text(inner, 'node-stage'), shownId: text(inner, 'node-id'), condition: text(inner, 'node-condition'), next: /<g class="node-next"><title>([^<]*)<\/title>/.exec(inner)?.[1] ?? null, run: text(inner, 'node-run'),
    titles: [...inner.matchAll(/<text class="node-title"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]), at: (cls) => /<text class="([^"]+)" x="(\d+)" y="(\d+)"/.exec(inner.slice(inner.indexOf(`<text class="${cls}"`)))?.slice(2).map(Number) ?? null }));
const byId = (body) => Object.fromEntries(nodes(body).map((n) => [n.id, n]));
const edges = (body) => [...body.matchAll(/<g class="edge edge-(\w+)" data-from="([^"]+)" data-to="([^"]+)">([\s\S]*?)<\/g>/g)]
  .map(([, kind, from, to, inner]) => ({ kind, from, to, ends: [...inner.matchAll(/<text class="edge-end"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]) }));
const columns = (body) => [...body.matchAll(/<g class="stage-column" data-stage="([^"]+)">/g)].map((m) => m[1]);
const notDrawn = (body) => [...body.matchAll(/<li class="source-problem"><strong>Not drawn:<\/strong> ([^<]*)<\/li>/g)].map((m) => m[1]);

test('each node shows its id, two-line title, colour hook, next step and run state but no stage word, one column per stage', () => {
  const long = `Make <b>the</b> page ${'a little faster '.repeat(5)}end`;
  const tasks = NINE.map((stage, i) => ({ id: `DH-${i + 1}`, title: i === 0 ? long : `Task ${i + 1}`, stage, condition: null, claimant: null }));
  Object.assign(tasks[1], { condition: 'PAUSED' });
  Object.assign(tasks[2], { claimant: 'codex:w1' });
  Object.assign(tasks[4], { claimant: 'claude:<w2>' });
  const { body, reads } = render(tasks, { runs: LIVE({ 'DH-4': 'running', 'DH-5': 'waiting' }), allDone: true });
  assert.deepEqual(reads, [['list', '--all', '--ref', project.ledger, '--no-fetch']], 'one pinned list read of every task');
  assert.deepEqual(columns(body), NINE, 'one stage column per stage, CLOSED included');
  const at = byId(body);
  for (const [i, stage] of NINE.entries()) {
    const n = at[`DH-${i + 1}`];
    assert.equal(n.stage, stage, `${n.id}: the node carries its stage, which the shared stage colours key on`);
    assert.equal(n.label, null, `${n.id}: DH-1842: no stage word, the column names it`);
    assert.equal(n.shownId, n.id, `${n.id}: the id`);
    assert.equal(n.href, `/p/shop/tasks?task=${n.id}&amp;done=all`, `${n.id}: the node links its task on the Links layout, keeping the Done choice`);
  }
  assert.equal(at['DH-2'].condition, 'paused');
  assert.equal(at['DH-5'].condition, 'waits on claude:&lt;w2&gt; for its', 'DH-2879: what comes next and who does it, escaped');
  assert.equal(at['DH-5'].next, 'waits on claude:&lt;w2&gt; for its review', 'and whole for a pointer or a screen reader');
  assert.equal(at['DH-1'].condition, 'waits for its refinement');
  assert.equal(at['DH-8'].condition, null, 'a finished task: no such line');
  assert.equal(at['DH-4'].run, 'run in progress');
  assert.equal(at['DH-5'].run, 'waits on a decision');
  assert.equal(at['DH-1'].run, null, 'no live run: no run line');
  assert.deepEqual(at['DH-4'].at('node-run'), [218, 21], 'DH-1842: the run state sits at the right end of the id line');
  assert.deepEqual(at['DH-4'].at('node-id'), [14, 21]);
  // DH-1842: the title wraps at a word into two bounded lines; the full title, escaped, is the node's accessible name.
  assert.deepEqual(at['DH-1'].titles, ['Make &lt;b&gt;the&lt;/b&gt; page a little', 'faster a little faster a little…'], 'two lines of at most 34 characters, escaped');
  assert.equal(at['DH-1'].name, `DH-1: ${long.replace(/</g, '&lt;').replace(/>/g, '&gt;')}`);
  assert.ok(!body.includes('<b>the</b>'), 'no ledger markup reaches the page');
  assert.match(STYLE, /\.node-mark\{fill:var\(--dot\)\}/, 'the stage colour fills the node mark');
});

// DH-1842 criterion 1: a long title reads on two lines broken at a word, not one cut line.
test('DH-1842: a long title wraps at a word into two lines of at most 34 characters, a long word is cut and leftover text ends with …', () => {
  const titles = {
    'DH-1': 'Show the run state of every task beside its id on the Links layout now',
    'DH-2': 'Short title',
    'DH-3': `${'x'.repeat(40)} tail`,
    'DH-4': 'Make the Links layout calm and readable for people who open it on a phone every morning',
  };
  assert.equal(titles['DH-1'].length, 70);
  const at = byId(render(Object.entries(titles).map(([id, title]) => ({ id, title, stage: 'READY' }))).body);
  const [first, second] = at['DH-1'].titles;
  assert.equal(at['DH-1'].titles.length, 2, 'two title lines');
  assert.ok(first.length <= 34 && second.length <= 34, `both within 34 characters: ${first} / ${second}`);
  assert.equal(titles['DH-1'][first.length], ' ', 'the first line ends at a word');
  assert.ok(titles['DH-1'].startsWith(`${first} ${second.slice(0, -1)}`) && second.endsWith('…'), 'the second line goes on from the first, and 70 characters cannot fit two lines, so it ends with …');
  assert.deepEqual(at['DH-2'].titles, ['Short title'], 'a short title takes one line');
  assert.deepEqual(at['DH-3'].titles, ['x'.repeat(34), 'xxxxxx tail'], 'a word longer than a line is cut');
  assert.deepEqual(at['DH-4'].titles, ['Make the Links layout calm and', 'readable for people who open it…'], 'text left after the second line ends it with …');
  assert.deepEqual(at['DH-1'].at('node-title'), [14, 43]);
  assert.match(at['DH-4'].name, /every morning$/, 'the accessible name keeps the full title');
});

// DH-1842 criteria 3 and 4: no waiting colour on conditions or dependency links, and a halo under the link labels.
test('DH-1842: conditions are muted, dependency links and their labels take the ink colour with a surface halo, and no --warn is used', () => {
  const rule = (selector) => new RegExp(`(?:^|[},\n])${selector.replace(/[.()[\]]/g, '\\$&')}\{([^}]*)\}`).exec(STYLE)?.[1] ?? '';
  assert.match(rule('.conn-graph .node-condition'), /fill:var\(--muted\)/, 'the condition is muted');
  assert.match(rule('.edge-dependency path,line.edge-dependency'), /stroke:var\(--text\)/, 'the dependency line and its legend sample are ink');
  assert.match(rule('.edge-dependency path,line.edge-dependency'), /stroke-dasharray/, 'still dashed');
  assert.match(STYLE, /\.arrow-dependency\{fill:var\(--text\)\}/, 'the dependency arrow is ink');
  const end = rule('.conn-graph .edge-end');
  assert.match(end, /fill:var\(--text\)/, 'the labels are ink');
  assert.doesNotMatch(STYLE, /--warn/, 'the waiting colour is used nowhere');
  assert.match(end, /paint-order:stroke/, 'the label draws its stroke first');
  assert.match(end, /stroke:var\(--panel\)/, 'in the card surface colour');
  assert.ok(Number(/stroke-width:([\d.]+)/.exec(end)?.[1]) >= 3, 'at least 3 units wide');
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
  for (const kind of ['parent', 'dependency', 'related']) assert.match(STYLE, new RegExp(`\\.edge-${kind} path,line\\.edge-${kind}\\{stroke:`), `${kind} has its own stroke`);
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

test('the default shows open work without DONE and CLOSED and their edges, ?done=all adds them; connections() still focuses one task and its neighbours', () => {
  const tasks = FOCUS_TASKS;
  const ids = (body) => nodes(body).map((n) => n.id).sort();
  const pairs = (body) => edges(body).map((e) => `${e.from}>${e.to}`).sort();
  const open = render(tasks).body;
  assert.deepEqual(ids(open), ['DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7'], 'no query: DONE and CLOSED nodes are hidden');
  assert.ok(!/data-stage="(?:DONE|CLOSED)"/.test(open), 'no DONE or CLOSED node or column');
  assert.deepEqual(pairs(open), ['DH-4>DH-3', 'DH-5>DH-3', 'DH-5>DH-4', 'DH-6>DH-5'], 'and their edges');
  assert.deepEqual(columns(open), ['IDEA', 'REFINING', 'READY']);
  assert.match(open, /or <a href="\/p\/shop\/tasks\?done=all">show all tasks<\/a>/, 'the page offers ?done=all on the Links layout');
  const all = render(tasks, { allDone: true }).body;
  assert.deepEqual(ids(all), ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7'], '?done=all renders DONE and CLOSED');
  assert.deepEqual(pairs(all), ['DH-2>DH-3', 'DH-3>DH-1', 'DH-4>DH-3', 'DH-5>DH-3', 'DH-5>DH-4', 'DH-6>DH-5']);
  assert.deepEqual(columns(all), ['IDEA', 'REFINING', 'READY', 'DONE', 'CLOSED'], 'DONE and CLOSED get their columns');
  const pairsOf = (graph) => graph.edges.map((e) => `${e.from}>${e.to}`).sort();
  const focused = connections(tasks, { focus: 'DH-3' });
  assert.deepEqual(focused.nodes.map((n) => n.id).sort(), ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5'], 'the task, its dependency, child and references either way');
  assert.deepEqual(pairsOf(focused), ['DH-2>DH-3', 'DH-3>DH-1', 'DH-4>DH-3', 'DH-5>DH-3', 'DH-5>DH-4'], 'the edges among them, none to DH-6');
  const unknown = connections(tasks, { focus: 'DH-99' });
  assert.deepEqual(unknown.problem, ['DH-99 is not on the ledger, so every task is shown']);
  assert.equal(unknown.nodes.length, 7);
});

test('DH-1481: the Links layout has no lead, and the ledger revision sits only inside its toggle under the diagram', () => {
  const { body } = render([{ id: 'DH-1', title: 'A', stage: 'READY' }]);
  let depth = 0;
  const outside = body.split(/(<details\b[^>]*>|<\/details>)/).filter((part) => {
    if (part.startsWith('<details')) { depth += 1; return false; }
    if (part === '</details>') { depth -= 1; return false; }
    return depth === 0;
  }).join('');
  assert.ok(!body.includes('<p class="lead">'), 'no lead paragraph');
  assert.ok(!body.includes('read when this page started'));
  assert.ok(body.indexOf('<details class="ledger-more">') > body.indexOf('<div class="conn-scroll">'), 'the Ledger toggle is under the diagram');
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

// DH-2371 changed DH-1387: the run states come from hb's own run list, so no run in progress is no note, not a console line.
test('DH-1387: with no run in progress, no note shows and no card carries run text', () => {
  const tasks = [{ id: 'DH-1', title: 'A', stage: 'READY' }, { id: 'DH-2', title: 'B', stage: 'IDEA', dependencies: ['DH-1'] }];
  const { body } = render(tasks, { runs: LIVE() });
  assert.ok(!body.includes('Run states not shown'), 'no warning box');
  assert.ok(!body.includes('conn-note') && !body.includes('No console is running'), 'no quiet line');
  assert.deepEqual(nodes(body).map((n) => [n.id, n.run ?? '']), [['DH-2', ''], ['DH-1', '']], 'no run text on any card');
  assert.equal(edges(body).length, 1, 'the edge stays');
});

// DH-2371: the read is hb's own run list (the ctx.ownRuns answer), not the console's; a failing list is named.
test('the run read gives each task its newest active run, waiting when paused, and names a run list that fails', async () => {
  const runs = [['run-0001-a', 'DH-1', 'running', 0], ['run-0002-b', 'DH-2', 'running', 1000], ['run-0003-b', 'DH-2', 'paused', 2000], ['run-0004-c', 'DH-3', 'completed', 3000]]
    .map(([id, task, status, at]) => ({ id, status, started_at: new Date(at).toISOString(), user_message: `Backlog task ${task} (version abc): T` }));
  const read = await taskRunStates({ dir: '' }, Promise.resolve({ runs }));
  assert.deepEqual(read.unavailable, []);
  assert.deepEqual([...read.states].sort(), [['DH-1', 'running'], ['DH-2', 'waiting']], 'the newest active run counts; a settled run gives none');
  const failed = await taskRunStates({ dir: '' }, Promise.resolve({ error: 'list failed' }));
  assert.deepEqual(failed.unavailable, [{ source: "Archon's run list", reason: 'list failed' }]);
  assert.equal(failed.states.size, 0);
  const loading = await taskRunStates({ dir: '' }, null);
  assert.deepEqual([loading.states.size, loading.unavailable], [0, []], 'no list read yet: no state and no problem');
});

// DH-1 the parent of DH-2; DH-3 unlinked.
const pageFixture = () => snapshot('ui-connections', () => {
  const p = setup(3);
  link(p.project, 'DH-2', 'DH-1');
  return p;
});

test('every node links its task on the Links layout, the detail links the diagram with the task chosen, and the page writes nothing', async (t) => {
  const box = boxFor('connections');
  const dir = install(pageFixture(), { name: 'shop' });
  const ledger = () => git(dir, 'rev-parse', 'origin/hb/backlog');
  const before = ledger();
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const at = (route) => readAt(new URL(route, url).toString());
  const all = await at('/p/shop/tasks?links=1');
  assert.deepEqual(nodes(all).map((n) => [n.id, n.href]).sort(), [['DH-1', '/p/shop/tasks?task=DH-1'], ['DH-2', '/p/shop/tasks?task=DH-2'], ['DH-3', '/p/shop/tasks?task=DH-3']]);
  assert.deepEqual(edges(all).map((e) => [e.kind, e.from, e.to]), [['parent', 'DH-2', 'DH-1']], 'the recorded parent link from the real list read');
  assert.match(all, /<a class="section-link on" href="\/p\/shop\/tasks"><svg[\s\S]*?<\/svg> Tasks<\/a>/, 'the nav marks Tasks current');
  assert.ok(!/<\/svg> Connections</.test(all), 'and has no Connections entry');
  // DH-2371: the run states come from hb's own run list (empty here), so the fixture's 0.14.0 console changes nothing.
  assert.ok(!all.includes('the run source is unavailable') && !all.includes('No console is running'));
  assert.ok(nodes(all).every((n) => n.run === null));
  const css = all.slice(all.indexOf('<style>'), all.indexOf('</style>'));
  for (const stage of [...STAGES, 'CLOSED']) assert.match(css, new RegExp(`\\[data-stage=${stage}\\]\\{--dot:var\\(--stage-${stage.toLowerCase()}\\)\\}`), `the shell carries a colour for ${stage}, from its stage token (DH-1845)`);
  const detail = await at('/p/shop/task/DH-2');
  const back = /<a class="connections-link" href="([^"]+)">/.exec(detail);
  assert.ok(back, 'the task detail links the diagram');
  assert.equal(back[1], '/p/shop/tasks?task=DH-2#links-diagram');
  const chosen = await at('/p/shop/tasks?task=DH-2&links=1');
  assert.deepEqual(nodes(chosen).map((n) => n.id).sort(), ['DH-1', 'DH-2', 'DH-3'], 'the link returns the whole diagram');
  assert.ok(chosen.indexOf('id="links-diagram"') > chosen.indexOf('</h1>') && chosen.indexOf('id="links-diagram"') < chosen.indexOf('class="conn-graph"'), 'and ends at it');
  assert.match(chosen, /<svg class="conn-graph"[^>]* data-selected="DH-2"/, 'with DH-2 chosen');
  assert.match(chosen, /<article class="task-pane"><header class="pane-head"><h2 class="pane-title" title="DH-2 /, 'beside its pane');
  const help = await at('/p/shop/help');
  assert.match(help, /<strong>Tasks<\/strong> opens on Links[^]*?and Links draws each task in its stage column/, 'Help names the Links layout in the Tasks sentence');
  assert.ok(!help.includes('<strong>Connections</strong>'), 'and no Connections view');
  assert.equal(ledger(), before, 'no ledger commit is written');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1310: the page's one inline script, run under node:vm against a stubbed document parsed from the rendered body.
// The stub knows only single-class selectors, so the script stays within what it can answer; `fire` bubbles an event
// from its target and returns whether the default was prevented. RECT is the scroll box on screen; the diagram's SVG
// keeps its own pixel size (its width and height) inside the box's 16-pixel padding, as the page's style leaves it.
const RECT = { left: 10, top: 20, width: 500, height: 400 };

function parse(html, rect = RECT) {
  const element = (tag, attrs, parent) => {
    const classes = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    const listeners = {};
    const only = (sel) => { assert.match(sel, /^\.[\w-]+$/, `the stub answers single-class selectors, not ${sel}`); return sel.slice(1); };
    const e = {
      tag, attrs, parent, children: [], listeners, hidden: 'hidden' in attrs, textContent: '', style: {},
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on = !classes.has(c)) => { if (on) classes.add(c); else classes.delete(c); return on; } },
      getAttribute: (n) => (n in attrs ? attrs[n] : null),
      setAttribute: (n, v) => { attrs[n] = String(v); },
      addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
      closest: (sel) => { const c = only(sel); for (let x = e; x; x = x.parent) if (x.classList.contains(c)) return x; return null; },
      querySelectorAll: (sel) => { const c = only(sel), out = []; const walk = (x) => { for (const k of x.children) { if (k.classList.contains(c)) out.push(k); walk(k); } }; walk(e); return out; },
      querySelector: (sel) => e.querySelectorAll(sel)[0] ?? null,
      getBoundingClientRect: () => (tag === 'svg' && 'width' in attrs ? { left: rect.left + 16, top: rect.top + 16, width: Number(attrs.width), height: Number(attrs.height) } : { ...rect }),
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
// every task (?done=all), DONE and CLOSED included, as the pan, zoom and highlight cases count them, unless `query` says
// otherwise; `rect` is the scroll box on screen, `store` the tab's sessionStorage, a new empty one by default, and `width`
// the window's width, a 390-pixel phone by default (DH-2352).
function live(tasks = FOCUS_TASKS, query = { allDone: true }, rect = RECT, store = session(), width = 390) {
  const { body } = render(tasks, query);
  const scripts = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'one inline script');
  const doc = parse(body.replace(scripts[0][0], ''), rect);
  const win = { document: doc, innerWidth: width, innerHeight: 900, scrollY: 0, sessionStorage: store, listeners: {}, addEventListener: (type, fn) => { win.listeners[type] = fn; } };
  vm.runInNewContext(scripts[0][1], win);
  const q = (sel) => doc.querySelector(sel);
  const svg = q('.conn-graph');
  const node = (id) => svg.querySelectorAll('.node').find((n) => n.getAttribute('data-id') === id);
  const edge = (pair) => svg.querySelectorAll('.edge').find((g) => `${g.getAttribute('data-from')}>${g.getAttribute('data-to')}` === pair);
  const button = (name) => q('.conn-bar').querySelectorAll('.conn-zoom').find((b) => b.getAttribute('data-zoom') === name);
  const box = () => svg.getAttribute('viewBox').split(' ').map(Number);
  return { body, doc, win, scroll: q('.conn-scroll'), svg, bar: q('.conn-bar'), said: q('.conn-chosen'), node, edge, button, box, first: svg.getAttribute('viewBox') };
}

// A browser tab's sessionStorage: strings by key.
function session() {
  const items = new Map();
  return { items, getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, String(v)); } };
}

// The diagram point under a client point, as an SVG viewBox with the default xMidYMid meet maps it into the SVG's rect r.
function at(box, x, y, r) {
  const s = Math.max(box[2] / r.width, box[3] / r.height);
  return [box[0] + box[2] / 2 + (x - r.left - r.width / 2) * s, box[1] + box[3] / 2 + (y - r.top - r.height / 2) * s];
}
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${what}: ${actual} is not ${expected}`);
const nearAll = (actual, expected, what) => expected.forEach((v, i) => near(actual[i], v, `${what}[${i}]`));

test('the Connections body carries one inline script, keyboard buttons for Zoom in, Zoom out, Fit and Read, and no selection line but a hidden live region', () => {
  const { body } = render(FOCUS_TASKS);
  assert.deepEqual(body.match(/<script\b[^>]*>/g), ['<script>'], 'exactly one script, with no src');
  for (const name of ['Zoom in', 'Zoom out', 'Fit', 'Read']) assert.match(body, new RegExp(`<button type="button"[^>]*>${name}</button>`), `${name} is a button the keyboard reaches`);
  assert.ok(!body.includes('conn-selection') && !body.includes('conn-open'), 'DH-2369: no selection line above the diagram');
  assert.match(body, /<p class="conn-chosen sr-only" aria-live="polite"><\/p>/, 'a visually hidden polite live region, empty until a task is chosen');
  assert.ok(!body.includes('conn-name'), 'no separate name span');
  assert.match(body, /<div class="conn-bar" hidden>/, 'the bar is hidden until the script runs, so a page without scripting is unchanged');
  assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(body), 'no outside address');
  assert.equal(render([]).body.includes('<script'), false, 'no diagram, no script');
  const page = live();
  assert.equal(page.bar.hidden, false, 'the script shows the bar');
  assert.ok(page.scroll.classList.contains('pannable'), 'and makes the scroll box pannable');
  assert.match(STYLE, /\.conn-scroll\.pannable\{[^}]*overflow:hidden;[^}]*touch-action:none;[^}]*cursor:grab/);
});

// DH-2369 (replaces DH-2362's wrapping selection line): only the chosen card's id is drawn as a link, in the accent
// colour and underlined as the page's links are; other cards' ids keep the card text.
test('DH-2369: the chosen card\'s id is styled as a link, and no other card\'s id is', () => {
  const rule = STYLE.match(/(?:^|[},\n])\.conn-graph \.node\.selected \.node-id\{([^}]*)\}/);
  assert.ok(rule, 'the chosen card\'s id has its own rule');
  assert.match(rule[1], /fill:var\(--accent\)/, 'in the accent colour');
  assert.match(rule[1], /text-decoration:underline/, 'and underlined');
  assert.deepEqual(STYLE.match(/[^}\n]*\.node-id\{[^}]*(?:accent|underline)[^}]*\}/g), [rule[0].replace(/^[},\n]/, '')], 'no other rule draws an id as a link');
});

test('a drag of more than 4 pixels pans the viewBox by the distance in diagram units; a press without it does not', () => {
  const { scroll, svg, node, box, first } = live();
  const b0 = box();
  const r = svg.getBoundingClientRect(), s = Math.max(b0[2] / r.width, b0[3] / r.height);
  // DH-1481: five columns are 1580 units wide, wider than the 466-pixel inner box, so the first view is at the 11/12 floor.
  assert.ok(s <= 12 / 11 + 1e-9, `the first view draws at least 11/12 of a pixel per diagram unit, not ${1 / s}`);
  fire(scroll, 'pointerdown', { clientX: 100, clientY: 100 });
  fire(scroll, 'pointermove', { clientX: 102, clientY: 103 });
  fire(scroll, 'pointerup', { clientX: 102, clientY: 103 });
  assert.equal(svg.getAttribute('viewBox'), first, 'a 3.6-pixel wobble does not pan');
  fire(node('DH-3'), 'pointerdown', { clientX: 100, clientY: 100 });
  fire(node('DH-3'), 'pointermove', { clientX: 130, clientY: 90 });
  fire(node('DH-3'), 'pointerup', { clientX: 130, clientY: 90 });
  nearAll(box(), [b0[0] - 30 * s, b0[1] + 10 * s, b0[2], b0[3]], 'the content follows the pointer');
});

test('wheel, Zoom in, Zoom out and a pinch zoom about their anchor, between 0.25 and 4 times, and Fit shows the whole width', () => {
  const page = live();
  const { scroll, button, box, first, svg } = page;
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
  assert.deepEqual(fitted, [String(Math.ceil(base[2] * 11 / 12)), String(Math.ceil(base[3] * 11 / 12))], 'the first view of five columns is at the 11/12 floor');
  fire(button('fit'), 'click');
  assert.notEqual(svg.getAttribute('viewBox'), first, 'DH-1751: Fit no longer restores the first view, which is cut at the box');
  wholeWidth(page, 'Fit');
  assert.deepEqual([svg.getAttribute('width'), svg.getAttribute('height')], fitted, 'and keeps the fitted pixel size: the viewBox widens instead');
});

test('a large project starts at full size and zooms to 4 times it: the SVG keeps its pixel size and the box clips it', () => {
  const tasks = Array.from({ length: 800 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Shipped ${i + 1}`, stage: 'DONE' }));
  const { svg, button, box, first } = live(tasks);
  const [, , w, h] = first.split(' ').map(Number);
  assert.ok(h > 80000, `a column of 800 tasks is ${h} units tall`);
  assert.deepEqual([svg.getAttribute('width'), svg.getAttribute('height')], [String(w), String(h)], 'the SVG keeps its own size, one unit per pixel');
  assert.doesNotMatch(STYLE, /\.conn-graph\{[^}]*(?:width|height):/, 'no style stretches or shrinks the SVG to the box');
  assert.match(STYLE, /\.conn-scroll\.pannable\{[^}]*overflow:hidden/, 'the box clips it');
  assert.doesNotMatch(STYLE, /70vh/, 'the box is not a fixed 70% of the window high');
  const pixelsPerUnit = () => svg.getBoundingClientRect().width / box()[2];
  assert.equal(pixelsPerUnit(), 1, 'the first view draws every node at full size');
  for (let i = 0; i < 20; i++) fire(button('in'), 'click');
  near(pixelsPerUnit(), 4, 'the largest zoom draws a node at 4 times full size');
});

// DH-1481: the first view and Fit fit the SVG's width to the box's inner width (the 500-pixel RECT less 34 of padding
// and border), never below 11/12 of natural size, so a card's 12-unit text is at least 11 pixels high, and a note says
// the diagram continues when it is wider than the box.
const inColumns = (n) => NINE.slice(0, n).map((stage, i) => ({ id: `DH-${i + 1}`, title: `In ${stage}`, stage }));
const size = (svg) => [Number(svg.getAttribute('width')), Number(svg.getAttribute('height'))];
// Pixels per diagram unit as the default xMidYMid meet draws the viewBox into the SVG's rect.
const rendered = (svg, box) => { const r = svg.getBoundingClientRect(); return Math.min(r.width / box[2], r.height / box[3]); };
// DH-1751: the whole diagram width is drawn inside the 466-pixel inner box, from its left edge, and the note is hidden.
function wholeWidth({ svg, box, doc, first }, what) {
  const w = Number(first.split(' ')[2]), r = svg.getBoundingClientRect(), b = box();
  const drawn = rendered(svg, b) * w;
  assert.ok(drawn <= RECT.width - 34 + 1e-9, `${what}: the diagram is drawn ${drawn} pixels wide, wider than the 466-pixel inner box`);
  assert.ok(drawn >= RECT.width - 34 - 1, `${what}: the diagram is drawn ${drawn} pixels wide, not filling the inner box`);
  near(onScreen(b, 0, 0, r)[0], r.left, `${what}: the diagram's left edge is the box's inner left edge`);
  assert.equal(doc.querySelector('.conn-more').hidden, true, `${what}: no note says the diagram continues`);
  return rendered(svg, b);
}

test('DH-1481: a diagram wider than the box starts at 11/12 of natural size or more, and the note says it continues; Fit shows its whole width', () => {
  for (const n of [2, 7]) {
    const page = live(inColumns(n));
    const { svg, first, doc, button, box, body } = page;
    const [, , w, h] = first.split(' ').map(Number);
    assert.ok(w > 466, `${n} columns are ${w} units wide, wider than the inner box`);
    const check = (what) => {
      assert.ok(rendered(svg, box()) >= 11 / 12, `${n} columns, ${what}: card text is drawn at ${12 * rendered(svg, box())} px, under 11`);
      assert.deepEqual(size(svg), [Math.ceil(w * 11 / 12), Math.ceil(h * 11 / 12)], `${n} columns, ${what}: the floor, its aspect kept`);
      assert.equal(doc.querySelector('.conn-more')?.hidden, false, `${n} columns, ${what}: the note says the diagram continues`);
    };
    check('first view');
    for (let i = 0; i < 3; i++) fire(button('out'), 'click');
    fire(button('fit'), 'click');
    wholeWidth(page, `${n} columns, after Fit`);
    assert.match(body, /<p class="conn-more" hidden>The diagram continues past the box: drag to pan\.<\/p>/, 'hidden without scripting');
  }
  assert.match(STYLE, /\.conn-more\[hidden\]\{display:none\}/);
});

// DH-1751: with nothing selected, Fit shrinks seven stage columns below the 11/12 floor until their whole width is drawn
// inside the 466-pixel inner box, and the zoom buttons still work from there: in enlarges, out goes no further.
test('DH-1751: Fit with nothing selected draws every stage column inside the box, and Zoom in then enlarges it', () => {
  const page = live(inColumns(7));
  const { svg, button, box, first } = page;
  assert.ok(rendered(svg, box()) >= 11 / 12, 'the first view keeps the floor');
  fire(button('out'), 'click');
  fire(button('fit'), 'click');
  const fitted = wholeWidth(page, 'seven columns after Zoom out and Fit');
  assert.ok(fitted < 11 / 12, `below the floor: ${fitted} pixels per unit`);
  assert.deepEqual(size(svg), first.split(' ').slice(2).map((v) => Math.ceil(Number(v) * 11 / 12)), 'the SVG keeps its size: the viewBox widens');
  fire(button('out'), 'click');
  near(rendered(svg, box()), fitted, 'Zoom out from Fit goes no further out');
  fire(button('in'), 'click');
  near(rendered(svg, box()), fitted * 1.2, 'one Zoom in after Fit draws the diagram 1.2 times larger');
});

// DH-2352: on a desktop window, wider than the page's 760-pixel phone breakpoint, with no kept view and nothing chosen,
// the first view is Fit's whole-width view; it is not kept for the tab, so the next visit fits the columns open then.
const DESK = 1440;
const natural = ({ body }) => /<svg class="conn-graph"[^>]*? viewBox="([^"]+)"/.exec(body)[1];
test('DH-2352: on a desktop window seven stage columns open at the whole width, without the note, and the view is not kept', () => {
  const store = session(), page = live(inColumns(7), { allDone: true }, RECT, store, DESK);
  const opened = wholeWidth({ ...page, first: natural(page) }, 'seven columns, first view at 1440 pixels');
  assert.ok(opened < 11 / 12, `below the phone's floor: ${opened} pixels per unit`);
  assert.equal(store.items.size, 0, 'the automatic first view is not kept for the tab');
  const one = live(inColumns(1), { allDone: true }, RECT, session(), DESK);
  assert.equal(one.svg.getAttribute('viewBox'), natural(one), 'one column narrower than the box stays at natural size');
});

test('DH-2352: Zoom out from the desktop first view goes no further out, and Zoom in draws it 1.2 times larger', () => {
  const { svg, button, box } = live(inColumns(7), { allDone: true }, RECT, session(), DESK);
  const opened = rendered(svg, box());
  fire(button('out'), 'click');
  near(rendered(svg, box()), opened, 'one Zoom out on the first view leaves the scale');
  fire(button('in'), 'click');
  near(rendered(svg, box()), opened * 1.2, 'one Zoom in draws the diagram 1.2 times larger');
});

test('DH-2352: on a desktop window a view kept for the tab, or a chosen task, still decides the first view', () => {
  const store = session(), page = live(inColumns(7), { allDone: true }, RECT, store, DESK);
  fire(page.button('in'), 'click');
  const kept = page.svg.getAttribute('viewBox');
  assert.equal(live(inColumns(7), { allDone: true }, RECT, store, DESK).svg.getAttribute('viewBox'), kept, 'the kept view is restored unchanged');
  const chain = NINE.slice(0, 7).map((stage, i) => ({ id: `DH-${i + 1}`, title: `Step ${i + 1}`, stage, dependencies: i ? [`DH-${i}`] : [] }));
  centredOnTask(live(chain, { selected: 'DH-3' }, RECT, session(), DESK), 'DH-3', 'a chosen task at 1440 pixels');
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

// The faded nodes (by id) and links (from>to) of a live page, sorted.
const fadedOf = (svg) => [...svg.querySelectorAll('.node'), ...svg.querySelectorAll('.edge')].filter((x) => x.classList.contains('faded'))
  .map((x) => x.getAttribute('data-id') ?? `${x.getAttribute('data-from')}>${x.getAttribute('data-to')}`).sort();

test('clicking a task highlights its whole path up and down and its own related links, fades the rest; the background clears it', () => {
  const { svg, scroll, node, edge, said } = live();
  const faded = () => fadedOf(svg);
  assert.equal(fire(node('DH-3'), 'click'), true);
  // DH-1 up by a dependency; DH-4 (child), DH-5 (depends on DH-4) and DH-6 (child of DH-5) down; DH-2 by its reference.
  assert.deepEqual(faded(), ['DH-7'], 'only DH-7 fades: every link is on the path or touches DH-3');
  for (const pair of ['DH-2>DH-3', 'DH-3>DH-1', 'DH-4>DH-3', 'DH-5>DH-3', 'DH-5>DH-4', 'DH-6>DH-5']) assert.ok(!edge(pair).classList.contains('faded'), `${pair} stays`);
  assert.ok(svg.classList.contains('has-selection') && node('DH-3').classList.contains('selected'));
  assert.equal(said.textContent, 'DH-3: Focus', 'the live region names the chosen task');
  const opacity = /\.conn-graph\.has-selection \.faded\{opacity:([\d.]+)\}/.exec(STYLE);
  assert.ok(opacity && Number(opacity[1]) <= 0.15, 'a faded part is almost transparent');
  fire(svg, 'click');
  assert.deepEqual(faded(), [], 'a click on the empty ground clears every fade');
  assert.ok(!svg.classList.contains('has-selection') && said.textContent === '', 'and the live region is emptied');
  fire(node('DH-6'), 'click');
  // Up from DH-6: DH-5, DH-4 (DH-5 depends on it), DH-3 (its parent), DH-1; the related DH-5>DH-3 is not followed.
  assert.deepEqual(faded(), ['DH-2', 'DH-2>DH-3', 'DH-5>DH-3', 'DH-7'], 'DH-6 lights DH-5, DH-4, DH-3 and DH-1');
  fire(svg, 'click');
  assert.deepEqual(faded(), [], 'the background clears it');
  fire(node('DH-6'), 'click');
  fire(node('DH-3'), 'click');
  assert.deepEqual(faded(), ['DH-7'], 'another task moves the highlight');
  fire(svg, 'click');
  fire(node('DH-3'), 'pointerdown', { clientX: 50, clientY: 50 });
  fire(node('DH-3'), 'pointermove', { clientX: 90, clientY: 50 });
  fire(node('DH-3'), 'pointerup', { clientX: 90, clientY: 50 });
  assert.equal(fire(scroll, 'click'), true, 'the click ending a drag neither navigates');
  assert.deepEqual(faded(), [], 'nor selects');
  assert.ok(!node('DH-3').classList.contains('selected'));
});

// The client point a diagram point is drawn at, the inverse of `at`; a node's place from its transform.
function onScreen(box, x, y, r) {
  const s = Math.max(box[2] / r.width, box[3] / r.height);
  return [r.left + r.width / 2 + (x - box[0] - box[2] / 2) / s, r.top + r.height / 2 + (y - box[1] - box[3] / 2) / s];
}
const placeOf = (n) => n.getAttribute('transform').match(/-?[\d.]+/g).map(Number);
const [NODE_W, NODE_H, MARGIN] = [230, 108, 40];

// The lit nodes' box with the margin, in diagram units.
function litBox(svg) {
  const at = svg.querySelectorAll('.node').filter((n) => !n.classList.contains('faded')).map(placeOf);
  const x = Math.min(...at.map((p) => p[0])) - MARGIN, y = Math.min(...at.map((p) => p[1])) - MARGIN;
  return [x, y, Math.max(...at.map((p) => p[0])) + NODE_W + MARGIN - x, Math.max(...at.map((p) => p[1])) + NODE_H + MARGIN - y];
}

// DH-1481: a lit path wider or taller than the box at the 11/12 floor is drawn at the floor, centred on the selected
// task, with the note that the diagram continues, at the first view and after Fit.
const centredOnTask = (page, id, what) => {
  const { svg, node, box, doc } = page, r = svg.getBoundingClientRect(), [x, y] = placeOf(node(id));
  near(r.width / box()[2], 11 / 12, `${what}: card text is drawn at 11 px, the floor`);
  nearAll(onScreen(box(), x + NODE_W / 2, y + NODE_H / 2, r), [RECT.left + RECT.width / 2, RECT.top + RECT.height / 2], `${what}: ${id} is centred`);
  assert.equal(doc.querySelector('.conn-more').hidden, false, `${what}: the note says the diagram continues`);
};

// The lit nodes of a live page are all drawn inside the scroll box `rect`, their box centred in it, at `scale` pixels per unit.
function framesLit({ svg, box }, rect, scale, what) {
  const r = svg.getBoundingClientRect();
  for (const n of svg.querySelectorAll('.node').filter((x) => !x.classList.contains('faded'))) {
    const [x, y] = placeOf(n), h = Number(n.querySelector('.node-box').getAttribute('height'));
    for (const [px, py] of [[x, y], [x + NODE_W, y + h]]) {
      const [cx, cy] = onScreen(box(), px, py, r);
      assert.ok(cx >= rect.left && cx <= rect.left + rect.width && cy >= rect.top && cy <= rect.top + rect.height, `${what}: ${n.getAttribute('data-id')} corner ${px},${py} is drawn at ${cx},${cy}, outside the scroll box`);
    }
  }
  const b = litBox(svg);
  nearAll(onScreen(box(), b[0] + b[2] / 2, b[1] + b[3] / 2, r), [rect.left + rect.width / 2, rect.top + rect.height / 2], `${what}: the lit box's centre is the scroll box's centre`);
  near(r.width / box()[2], scale, `${what}: pixels per unit`);
}

// DH-2368: Fit on a chosen task draws its whole lit path inside the scroll box, below the 11/12 floor when it must,
// without the note that the diagram continues, at the largest scale that shows it (within the 1% the SVG's whole-pixel
// size moves it); returns the pixels per unit.
function fitsPath(page, what, rect = RECT) {
  const b = litBox(page.svg), scale = Math.min(1, rect.width / b[2], rect.height / b[3]);
  const got = page.svg.getBoundingClientRect().width / page.box()[2];
  assert.ok(Math.abs(got - scale) <= scale / 100, `${what}: ${got} pixels per unit, not the ${scale} that fits the path`);
  framesLit(page, rect, got, what);
  assert.equal(page.doc.querySelector('.conn-more').hidden, true, `${what}: no note says the diagram continues`);
  return scale;
}

// DH-2368: Zoom out never narrows the viewBox, here three times over.
function outShowsMore(page, what) {
  for (let i = 1; i <= 3; i++) {
    const before = page.box()[2];
    fire(page.button('out'), 'click');
    assert.ok(page.box()[2] >= before - 1e-9, `${what}, Zoom out ${i}: the viewBox is ${page.box()[2]} wide, narrower than ${before}`);
  }
}

test('Fit with a selection centres its lit tasks in the scroll box at the largest scale up to full size, under 11/12 when it must; clearing keeps the view, Fit then shows the whole width', () => {
  const page = live();
  const { svg, node, box, button, first } = page;
  assert.ok(svg.getBoundingClientRect().width > RECT.width, 'the diagram is wider than the scroll box');
  fire(node('DH-6'), 'click');
  fire(button('fit'), 'click');
  const wide = litBox(svg)[2];
  assert.ok(wide > RECT.width * 12 / 11, 'the chain is wider than the box at 11/12');
  assert.ok(fitsPath(page, 'DH-6 in a narrow box') < 11 / 12, 'DH-2368: below the floor');
  // A box a little narrower than the chain: the view zooms out to fit it, between 11/12 and full size.
  const rect = { left: 10, top: 20, width: wide / 1.04, height: 900 }, roomy = live(FOCUS_TASKS, { allDone: true }, rect);
  fire(roomy.node('DH-6'), 'click');
  fire(roomy.button('fit'), 'click');
  framesLit(roomy, rect, 1 / 1.04, 'DH-6 in a box 1/1.04 of its width');
  fire(node('DH-7'), 'click');
  fire(button('fit'), 'click');
  framesLit(page, RECT, 1, 'DH-7 alone');
  const kept = svg.getAttribute('viewBox');
  fire(svg, 'click');
  assert.equal(svg.getAttribute('viewBox'), kept, 'clearing the selection leaves the view');
  fire(button('fit'), 'click');
  assert.notEqual(svg.getAttribute('viewBox'), first, 'DH-1751: Fit no longer restores the first view, which is cut at the box');
  wholeWidth(page, 'Fit after the selection is cleared');
});

test('DH-2368: Fit on a chain too tall for the box at 11/12 draws the whole chain, below the floor, and Zoom out then shows more', () => {
  const tasks = Array.from({ length: 30 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Step ${i + 1}`, stage: 'IDEA', dependencies: i ? [`DH-${i}`] : [] }));
  const page = live(tasks);
  fire(page.node('DH-15'), 'click');
  assert.deepEqual(fadedOf(page.svg), [], 'the whole chain is lit');
  fire(page.button('fit'), 'click');
  assert.ok(fitsPath(page, 'Fit') < 11 / 12, 'below the floor');
  outShowsMore(page, 'after Fit');
});

test('DH-1481: a chosen task whose lit path is wider than the box starts at 11/12, centred on the task; DH-2368: Fit shows the whole path and Zoom out then shows more', () => {
  const tasks = NINE.slice(0, 7).map((stage, i) => ({ id: `DH-${i + 1}`, title: `Step ${i + 1}`, stage, dependencies: i ? [`DH-${i}`] : [] }));
  const page = live(tasks, { selected: 'DH-3' });
  assert.deepEqual(fadedOf(page.svg), [], 'the whole chain is lit');
  assert.ok(litBox(page.svg)[2] > RECT.width * 12 / 11, 'the lit path is wider than the box at the floor');
  centredOnTask(page, 'DH-3', 'first view');
  for (let i = 0; i < 3; i++) fire(page.button('out'), 'click');
  fire(page.button('fit'), 'click');
  assert.ok(fitsPath(page, 'after Fit') < 11 / 12, 'after Fit: below the floor');
  outShowsMore(page, 'after Fit');
});

test('DH-2375: on a wide window Fit draws the chosen task\'s whole path inside the box and left of the detail pane floating over its right third', () => {
  const page = live(FOCUS_TASKS, { allDone: true, selected: 'DH-6' }, RECT, session(), 1440);
  const { svg, doc, box } = page, pane = { left: RECT.left + RECT.width * 2 / 3, top: RECT.top, width: RECT.width / 3, height: RECT.height };
  doc.querySelector('.task-pane').getBoundingClientRect = () => ({ ...pane });
  fire(page.button('fit'), 'click');
  const r = svg.getBoundingClientRect(), lit = svg.querySelectorAll('.node').filter((x) => !x.classList.contains('faded'));
  assert.ok(lit.length > 1, 'a path of several tasks is lit');
  for (const n of lit) {
    const [x, y] = placeOf(n), h = Number(n.querySelector('.node-box').getAttribute('height'));
    for (const [px, py] of [[x, y], [x + NODE_W, y + h]]) {
      const [cx, cy] = onScreen(box(), px, py, r), id = n.getAttribute('data-id');
      assert.ok(cx >= RECT.left && cy >= RECT.top && cy <= RECT.top + RECT.height, `${id} corner ${px},${py} is drawn at ${cx},${cy}, outside the box`);
      assert.ok(cx <= pane.left, `${id} corner ${px},${py} is drawn at ${cx}, under the pane from ${pane.left}`);
    }
  }
});

test('the depends on and blocks labels are hidden without a selection and shown only on lit links with one', () => {
  const style = STYLE;
  assert.match(style, /\.conn-graph \.edge-end\{[^}]*display:none[^}]*\}/, 'hidden by default');
  const shows = [...style.matchAll(/([^}]*)\{[^}]*display:inline[^}]*\}/g)].map((m) => m[1].trim());
  // DH-1394 adds the second rule, which shows a lit finished card or link.
  assert.deepEqual(shows, ['.conn-graph.has-selection .ended:not(.faded)', '.conn-graph.has-selection .edge:not(.faded) .edge-end'], 'one rule shows them: a lit link while a task is selected');
  const { svg, node } = live();
  const shown = () => svg.querySelectorAll('.edge').filter((g) => g.querySelectorAll('.edge-end').length && svg.classList.contains('has-selection') && !g.classList.contains('faded'))
    .map((g) => `${g.getAttribute('data-from')}>${g.getAttribute('data-to')}`).sort();
  assert.deepEqual(shown(), [], 'no selection: no label');
  fire(node('DH-6'), 'click');
  assert.deepEqual(shown(), ['DH-3>DH-1', 'DH-5>DH-4'], 'the lit dependency links show theirs');
  fire(node('DH-2'), 'click');
  assert.deepEqual(shown(), [], 'DH-2 lights only its related link, so both dependency links fade with their labels');
  assert.match(render(FOCUS_TASKS, { allDone: true }).body, /<title>DH-3 depends on DH-1; DH-1 blocks DH-3<\/title>/, 'the title keeps the direction in words');
});

test('the link ends on one side of a card take distinct heights at least 11 units apart, stepping down in drawing order', () => {
  const tasks = [{ id: 'DH-1', title: 'Shared', stage: 'READY' }, ...[2, 3, 4, 5, 6, 7].map((i) => ({ id: `DH-${i}`, title: 'Dependent', stage: 'IDEA', dependencies: ['DH-1'] }))];
  const { body } = render(tasks);
  const top = Number(/data-id="DH-1"[^>]*transform="translate\([\d.]+ ([\d.]+)\)"/.exec(body)[1]);
  const ends = [...body.matchAll(/<g class="edge edge-dependency" data-from="DH-\d" data-to="DH-1">[\s\S]*?<path d="M[^"]* ([-\d.]+) ([-\d.]+)"[\s\S]*?<\/g>/g)]
    .map((m) => ({ x: Number(m[1]), y: Number(m[2]), labels: [...m[0].matchAll(/<text class="edge-end"[^>]*y="([-\d.]+)"[^>]*>blocks</g)].map((l) => Number(l[1])) }));
  assert.equal(ends.length, 6, 'six dependency links meet DH-1');
  assert.equal(new Set(ends.map((e) => e.x)).size, 1, 'all on one side of DH-1');
  for (const [i, e] of ends.entries()) {
    assert.ok(e.y > top && e.y < top + NODE_H, `end ${i} at ${e.y} is on the card's side`);
    if (i) assert.ok(e.y - ends[i - 1].y >= 11, `end ${i} at ${e.y} is at least 11 below end ${i - 1} at ${ends[i - 1].y}`);
    assert.equal(e.labels.length, 1, 'one blocks label at each end');
  }
  assert.equal(new Set(ends.map((e) => e.labels[0])).size, 6, 'so no two blocks labels share a height');
});

// DH-2879: "depends on" and "blocks" were drawn over each other on the short straight line between two neighbouring columns.
test('DH-2879: between neighbouring columns the two words of a link stand on two heights', () => {
  const { body } = render([{ id: 'DH-1', title: 'First', stage: 'REFINING' }, { id: 'DH-2', title: 'Second', stage: 'READY', dependencies: ['DH-1'] }]);
  const [from, to] = [...body.matchAll(/<text class="edge-end"[^>]*y="([-\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(Math.abs(from - to) >= 13, `heights ${from} and ${to} leave a line of small text between them`);
});

// DH-2369, DH-2898: the first plain click on a card chooses it; the next one, anywhere on it, opens the task.
test('a plain click on a card\'s title, box or id chooses it; then a plain click anywhere on it follows its address; a modified or middle click is left alone', () => {
  const { svg, node, said } = live();
  const part = (id, cls) => node(id).querySelector(cls);
  for (const mod of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { button: 1 }]) {
    assert.equal(fire(node('DH-3'), 'click', mod), false, `${JSON.stringify(mod)} reaches the task's detail`);
    assert.ok(!svg.classList.contains('has-selection') && !node('DH-3').classList.contains('selected'), `${JSON.stringify(mod)} selects nothing`);
  }
  assert.equal(fire(part('DH-3', '.node-id'), 'click'), true, 'an id of a card not chosen chooses it instead of following the link');
  assert.ok(node('DH-3').classList.contains('selected'));
  fire(svg, 'click');
  assert.equal(fire(part('DH-3', '.node-title'), 'click'), true, 'a plain click on the title chooses instead of following the link');
  assert.ok(node('DH-3').classList.contains('selected') && svg.classList.contains('has-selection'), 'DH-3 is chosen, its path lit');
  assert.equal(said.textContent, 'DH-3: Focus', 'the live region names the chosen task\'s id and title');
  const id = part('DH-3', '.node-id');
  for (const cls of ['.node-id', '.node-title', '.node-box']) assert.equal(fire(part('DH-3', cls), 'click'), false, `a click on the chosen card's ${cls} is not prevented`);
  assert.equal(id.closest('.node').getAttribute('href'), '/p/shop/tasks?task=DH-3&amp;done=all', 'so it follows the card\'s address, on the Links layout with the Done choice');
  assert.ok(node('DH-3').classList.contains('selected'), 'and leaves the choice as it is');
  assert.equal(fire(part('DH-4', '.node-id'), 'click'), true, 'another card\'s id chooses that card');
  assert.ok(node('DH-4').classList.contains('selected') && !node('DH-3').classList.contains('selected'));
  assert.equal(said.textContent, node('DH-4').getAttribute('aria-label'));
  assert.equal(fire(part('DH-3', '.node-box'), 'click'), true, 'a click on a card\'s box chooses it');
  assert.ok(node('DH-3').classList.contains('selected'));
  for (const mod of [{ ctrlKey: true }, { button: 1 }]) assert.equal(fire(id, 'click', mod), false, `${JSON.stringify(mod)} on the id is left alone`);
});

test('DH-2898: the first click on a card lights its path, the second anywhere on it opens the task, one on the empty ground puts the light out', () => {
  const { svg, node } = live();
  const title = node('DH-3').querySelector('.node-title');
  assert.equal(fire(title, 'click', { detail: 1 }), true, 'the first click stays on the diagram');
  assert.ok(svg.classList.contains('has-selection'), 'and lights the path');
  assert.equal(fire(title, 'click', { detail: 1 }), false, 'the second follows the address of the card');
  assert.ok(svg.classList.contains('has-selection') && node('DH-3').classList.contains('selected'), 'the light stays while the task opens');
  fire(svg, 'click', { detail: 1 });
  assert.ok(!svg.classList.contains('has-selection'), 'the empty ground takes the choice away');
});

// DH-2879 criterion 4: a browser sends the click of a pressed Enter with detail 0, a mouse's or a finger's with 1 or more.
test('DH-2879: Enter on a card opens its task, chosen or not, finished cards too, while a mouse click still lights its path', () => {
  const { svg, node, scroll } = live(HISTORY_8, {});
  assert.equal(fire(node('DH-3'), 'click', { detail: 0 }), false, 'Enter follows the card\'s own address');
  assert.equal(node('DH-3').getAttribute('href'), '/p/shop/tasks?task=DH-3');
  assert.ok(!svg.classList.contains('has-selection'), 'and only that');
  assert.equal(fire(node('DH-3'), 'click', { detail: 1 }), true, 'a mouse click stays on the page');
  assert.ok(node('DH-3').classList.contains('selected') && svg.classList.contains('has-selection'), 'and lights the path');
  for (const id of ['DH-3', 'DH-1']) assert.equal(fire(node(id), 'click', { detail: 0 }), false, `Enter opens ${id} from the lit path`);
  fire(scroll, 'pointerdown', { clientX: 100, clientY: 100 });
  fire(scroll, 'pointermove', { clientX: 160, clientY: 140 });
  fire(scroll, 'pointerup', { clientX: 160, clientY: 140 });
  assert.equal(fire(node('DH-3'), 'click', { detail: 0 }), false, 'also after a drag that ended without a click');
});

// DH-2879 criterion 1: the line on a Links card, cut to its two lines; the whole of it is the card's hover text.
test('DH-2879: an open task\'s card says what comes next and who does it, a paused one since when and why', () => {
  const now = Date.parse('2026-12-24T07:10:00Z'), reason = `The shop is closed until the new year. ${'We go on later. '.repeat(12)}Reason-End`;
  const tasks = [{ id: 'DH-1', title: 'Ready', stage: 'READY', coordinator: 'claude:coord', dependencies: ['DH-2'] },
    { id: 'DH-2', title: 'Built', stage: 'IMPLEMENTING', claimant: 'codex:w2' },
    { id: 'DH-3', title: 'Paused', stage: 'REVIEW', condition: 'PAUSED', claimant: 'codex:w2', paused: { at: '2026-12-24T04:10:00Z', reason } },
    { id: 'DH-4', title: 'Approve me', stage: 'REFINING' }, { id: 'DH-5', title: 'Finished', stage: 'DONE' }];
  const { body } = render(tasks, { allDone: true, now, needsYou: [{ id: 'DH-4', outcome: 'PO approval', result: 'Approve me', waitsOn: 'human:robert' }] });
  const at = byId(body), lines = (id) => [...new RegExp(`data-id="${id}"[^>]*>([\\s\\S]*?)</a>`).exec(body)[1].matchAll(/<text class="node-condition"[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(lines('DH-1'), ['waits for DH-2 to land']);
  assert.deepEqual(lines('DH-2'), ['being built by codex:w2']);
  assert.deepEqual(lines('DH-4'), ['waits on human:robert for PO', 'approval'], 'a longer line goes on below, at a word');
  assert.deepEqual(lines('DH-5'), [], 'nothing comes next for a finished task');
  const paused = lines('DH-3');
  assert.equal(paused.length, 2);
  assert.match(paused.join(' '), /^paused 3 h ago: The shop is .*…$/, 'since when, and as much of the reason as fits');
  assert.match(at['DH-3'].next, /^paused 3 h ago: The shop is closed until the new year\./);
});

// DH-2879: text broken by its letters' number ran over the card's edge when the letters were wide. Drawn, because only
// the browser knows how wide its font is; every line of every card must end inside the card.
test('DH-2879: no line on a Links card runs over its edge, and Enter from the keyboard opens the task', async (t) => {
  const { binary, reason } = findBrowser();
  if (!binary) return t.skip(reason);
  const titles = ['WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW', 'MAKE THE NEW WORKFLOW WINDOW SHOW WHAT WE WANT', 'Show how many www addresses a workflow names now', 'Zeige die Übersicht der Vermögensverwaltung für alle Kunden', '日本語の題名がカードの端からはみ出さないことを確かめる長い題名です', 'iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii'];
  const tasks = titles.map((title, i) => ({ id: `DH-${i + 1}`, title, stage: i % 2 ? 'IDEA' : 'IMPLEMENTING', claimant: `claude:${'WM'.repeat(20)}`, dependencies: ['DH-11'] }));
  tasks.push({ id: 'DH-11', title: titles[0], stage: 'DONE' });
  const page = shell([], project, 'tasks', render(tasks, { selected: 'DH-1' }).body, { views: [TASKS_VIEW] });
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(page); });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => closeServer(server));
  const browser = await openBrowser(binary);
  t.after(() => browser.close());
  await withPage(browser, `http://127.0.0.1:${server.address().port}`, { width: 1440, features: [] }, async ({ evaluate, sessionId }) => {
    const over = await evaluate(`[...document.querySelectorAll('.node')].flatMap((n) => {
      const w = n.querySelector('.node-box').getBBox().width;
      return [...n.querySelectorAll('.node-title,.node-condition')].map((l) => ({ id: n.dataset.id, text: l.textContent, end: Math.round(l.getBBox().x + l.getBBox().width), most: w - 8 })).filter((l) => l.end > l.most);
    })`);
    assert.deepEqual(over, [], 'every line ends at least 8 units before the card does');
    await evaluate(`document.querySelector('.node[data-id="DH-2"]').focus()`);
    for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', text: type === 'keyDown' ? '\r' : undefined, windowsVirtualKeyCode: 13 }, sessionId);
    const at = await evaluate(`new Promise((done) => { const look = (n) => (location.search || !n ? done(location.search) : requestAnimationFrame(() => look(n - 1))); look(120); })`).catch(() => evaluate('location.search'));
    assert.equal(at, '?task=DH-2', 'the browser went to the task');
  });
});

test('Help and the guide describe moving, zooming and highlighting the whole path of the Tasks Links diagram', () => {
  assert.ok(TASKS_VIEW.style.includes(LINKS_STYLE), 'the Tasks page carries the diagram style');
  assert.match(TASKS_VIEW.help, /^<strong>Tasks<\/strong>[^]*?and Links draws each task in its stage column/);
  for (const word of ['Drag', 'pinch', 'Fit', 'highlight', 'whole path', 'finished tasks on its path', 'toolbar', 'fills the window', '11 px', 'frames']) assert.ok(TASKS_VIEW.help.includes(word), `Help names ${word}`);
  for (const file of ['docs/guide/ui-tasks.md', 'docs/guide/features.md']) { // DH-1536: the README's feature list moved to features.md
    const lines = fs.readFileSync(path.join(import.meta.dirname, '..', file), 'utf8').split('\n').filter((l) => l.includes('highlights the whole path'));
    assert.equal(lines.length, 1, `${file} says once that a click highlights the whole path`);
    assert.ok(lines[0].includes('Links'), `${file}: on the Tasks Links line`);
    assert.ok(lines[0].includes('finished tasks on its path'), `${file}: names the finished tasks shown on a selected path`);
  }
});

// DH-1394: open DH-3 depends on DONE DH-1, which depends on DONE DH-2; DONE DH-9 links nothing; open DH-4 is DH-3's child.
const HISTORY = [
  { id: 'DH-1', title: 'Shipped', stage: 'DONE', dependencies: ['DH-2'] },
  { id: 'DH-2', title: 'Shipped first', stage: 'DONE' },
  { id: 'DH-3', title: 'Open', stage: 'READY', dependencies: ['DH-1'] },
  { id: 'DH-4', title: 'Child', stage: 'IDEA', parent_task_id: 'DH-3' },
  { id: 'DH-9', title: 'Unrelated', stage: 'DONE' },
];
// The same with DONE DH-8, a child of DH-1: in the page, but not on DH-3's path.
const HISTORY_8 = [...HISTORY, { id: 'DH-8', title: 'Done child', stage: 'DONE', parent_task_id: 'DH-1' }];
// A card's opening tag, place and box height, finished or open.
function card(body, id) {
  const m = new RegExp(`(<a class="node[^"]*" [^>]*data-id="${id}"[^>]*transform="translate\\(([-\\d.]+) ([-\\d.]+)\\)"[^>]*>)[\\s\\S]*?<rect class="node-box" width="(\\d+)" height="(\\d+)"`).exec(body);
  return m && { tag: m[1], x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) };
}

test('DH-1394: the open-work view carries the finished tasks on open paths as hidden cards and counts every finished task, its size unchanged', () => {
  const page = render(HISTORY).body;
  const openOnly = render(HISTORY.filter((t) => t.stage !== 'DONE')).body;
  assert.match(page, /<p class="muted conn-note">3 finished tasks are hidden: select a task to show those on its path, or <a href="\/p\/shop\/tasks\?done=all">show all tasks<\/a>\.<\/p>/);
  for (const id of ['DH-1', 'DH-2']) {
    const c = card(page, id);
    assert.ok(c, `${id} is a card`);
    assert.match(c.tag, /^<a class="node ended" [^>]*data-ended="DONE"/, `${id} carries data-ended`);
    assert.doesNotMatch(c.tag, /data-stage/, `${id} has no data-stage`);
  }
  assert.deepEqual(nodes(page).map((n) => n.id).sort(), ['DH-3', 'DH-4'], 'no finished card matches <a class="node"');
  assert.ok(!page.includes('DH-9'), 'an unrelated finished task is not in the page');
  const svgTag = (b) => /<svg class="conn-graph"[^>]*>/.exec(b)[0];
  assert.equal(svgTag(page), svgTag(openOnly), 'the viewBox and size are those of the open tasks alone');
  const openEdges = (b) => b.match(/<g class="edge edge-\w+" data-from[\s\S]*?<\/g>/g);
  assert.deepEqual(openEdges(page), openEdges(openOnly), 'the open edges are drawn as before');
  const ended = [...page.matchAll(/<g class="edge edge-(\w+) ended" data-from="([^"]+)" data-to="([^"]+)">/g)].map((m) => `${m[1]} ${m[2]}>${m[3]}`);
  assert.deepEqual(ended, ['dependency DH-1>DH-2', 'dependency DH-3>DH-1'], 'the finished links in list order, marked ended');
  assert.ok(page.lastIndexOf('<g class="edge edge-parent" data-from') < page.indexOf(' ended" data-from'), 'after every other link');
  assert.ok(!openOnly.includes('finished task'), 'no finished task: no line');
  assert.match(render(HISTORY.slice(1, 4)).body, /1 finished task is hidden:/, 'one: singular');
  for (const query of [{ allDone: true }, { allDone: true, selected: 'DH-3' }]) {
    const body = render(HISTORY, query).body.replace(/<script>[\s\S]*?<\/script>/, '');
    assert.ok(!body.includes('ended') && !body.includes('finished task'), `${JSON.stringify(query)}: no finished cards and no line`);
  }
});

// DH-1566: DH-3's path holds DONE DH-1 and, here, CLOSED DH-2; each compact card names its own terminal status.
test('DH-1566: a selected path\'s compact Done and Closed cards show their status by the id and in their accessible name', () => {
  const tasks = HISTORY.map((t) => (t.id === 'DH-2' ? { ...t, stage: 'CLOSED' } : t));
  const page = render(tasks, { selected: 'DH-3' }).body;
  for (const [id, title, stage, label] of [['DH-1', 'Shipped', 'DONE', 'Done'], ['DH-2', 'Shipped first', 'CLOSED', 'Closed']]) {
    const c = card(page, id);
    assert.ok(c, `${id} is a card`);
    assert.match(c.tag, new RegExp(`^<a class="node ended" href="/p/shop/tasks\\?task=${id}" [^>]*data-ended="${stage}" aria-label="${id}, ${label}: ${title}"`), `${id}: link, data-ended and accessible name`);
    assert.doesNotMatch(c.tag, /data-stage/, `${id} has no data-stage`);
    assert.equal(c.h, 48, `${id} stays compact`);
    const inner = new RegExp(`data-id="${id}"[^>]*>([\\s\\S]*?)</a>`).exec(page)[1];
    assert.equal(/<title>([^<]*)<\/title>/.exec(inner)[1], `${id}, ${label}: ${title}`, `${id}: the title says the status too`);
    const head = [...inner.matchAll(/<text class="([^"]+)" x="(\d+)" y="(\d+)"[^>]*>([^<]*)<\/text>/g)].filter((m) => m[3] === '20').map((m) => [m[1], m[4]]);
    assert.deepEqual(head, [['node-id', id], ['node-stage', `${stage === 'DONE' ? '✓' : '✕'} ${label}`]], `${id}: the status sits on the id's line after its mark`);
  }
});

// DH-1481 criterion 1: finished tasks hidden, named on the one notice line (DH-2371 took the console note away).
test('DH-1481: one toolbar holds the legend and the four zoom buttons, under at most one muted notice', () => {
  const { body } = render(HISTORY);
  assert.ok(!body.includes('<p class="lead">'), 'no lead paragraph');
  assert.equal((body.match(/class="conn-toolbar"/g) ?? []).length, 1, 'one toolbar');
  const doc = parse(body.replace(/<script>[\s\S]*?<\/script>/, ''));
  const [toolbar] = doc.querySelectorAll('.conn-toolbar');
  assert.equal(toolbar.querySelectorAll('.conn-legend').length, 1, 'the legend is in the toolbar');
  assert.deepEqual(toolbar.querySelectorAll('.conn-zoom').map((b) => b.getAttribute('data-zoom')), ['in', 'out', 'fit', 'read'], 'Zoom in, Zoom out, Fit and Read are in it');
  assert.equal(doc.querySelectorAll('.conn-selection').length, 0, 'DH-2369: and no selection line');
  for (const cls of ['.conn-legend', '.conn-zoom']) assert.equal(doc.querySelectorAll(cls).length, toolbar.querySelectorAll(cls).length, `no ${cls} outside it`);
  const above = body.slice(0, body.indexOf('<div class="conn-scroll">'));
  const notices = above.match(/<p class="muted[^"]*">[\s\S]*?<\/p>/g) ?? [];
  assert.equal(notices.length, 1, 'one muted notice above the diagram');
  assert.match(notices[0], /3 finished tasks are hidden/, 'naming the hidden finished tasks');
  assert.ok(!notices[0].includes('console'), 'and no console (DH-2371)');
  assert.ok(above.indexOf('conn-note') < above.indexOf('conn-toolbar'), 'the notice is over the toolbar');
  assert.ok(!render(HISTORY.filter((t) => t.stage !== 'DONE')).body.includes('<p class="muted'), 'nothing hidden and a console: no notice');
});

// DH-1481 criterion 3: Fit with a task selected frames its lit path again, not the first view.
test('DH-1481: Fit with a task selected frames that task\'s lit path, not the first view', () => {
  const page = live(), { svg, scroll, node, box, button, first } = page;
  fire(node('DH-6'), 'click');
  fire(button('fit'), 'click');
  const framed = box();
  assert.notEqual(svg.getAttribute('viewBox'), first, 'Fit framed the selection\'s path');
  fitsPath(page, 'Fit');
  fire(button('in'), 'click');
  fire(scroll, 'pointerdown', { clientX: 100, clientY: 100 });
  fire(scroll, 'pointermove', { clientX: 160, clientY: 140 });
  fire(scroll, 'pointerup', { clientX: 160, clientY: 140 });
  fire(scroll, 'click'); // the click a browser sends at the end of a drag
  assert.notDeepEqual(box(), framed, 'zoomed and panned away');
  fire(button('fit'), 'click');
  nearAll(box(), framed, 'Fit frames the lit path of DH-6');
  assert.ok(node('DH-6').classList.contains('selected') && svg.classList.contains('has-selection'), 'and keeps the selection');
  const preset = live(HISTORY_8, { selected: 'DH-3' });
  fire(preset.button('out'), 'click');
  fire(preset.button('fit'), 'click');
  fitsPath(preset, 'DH-2368: a chosen task: Fit frames its whole path');
  fire(svg, 'click');
  fire(button('fit'), 'click');
  wholeWidth(page, 'DH-1751: with nothing highlighted Fit shows the whole diagram width');
});

// DH-1680: the person's zoom and pan.
const zoomAndPan = ({ scroll, button }) => {
  fire(button('in'), 'click');
  fire(scroll, 'pointerdown', { clientX: 100, clientY: 100 });
  fire(scroll, 'pointermove', { clientX: 160, clientY: 140 });
  fire(scroll, 'pointerup', { clientX: 160, clientY: 140 });
  fire(scroll, 'click'); // the click a browser sends at the end of a drag
};

test('DH-1680: after a zoom and pan, clicking a task highlights its path and clicking the empty ground clears it, the view staying put', () => {
  const page = live(), { svg, node, first } = page;
  zoomAndPan(page);
  const view = svg.getAttribute('viewBox');
  assert.notEqual(view, first, 'zoomed and panned');
  fire(node('DH-3'), 'click');
  assert.ok(node('DH-3').classList.contains('selected') && svg.classList.contains('has-selection'), 'the click highlights DH-3');
  assert.deepEqual(fadedOf(svg), ['DH-7'], 'and its path');
  assert.equal(svg.getAttribute('viewBox'), view, 'the click leaves the view');
  fire(svg, 'click');
  assert.ok(!svg.classList.contains('has-selection'), 'the empty ground clears the highlight');
  assert.equal(svg.getAttribute('viewBox'), view, 'and leaves the view');
});

test('DH-1680: the view is kept per project for the tab and restored on return; only a first visit on a chosen task frames its path', () => {
  const store = session(), page = live(FOCUS_TASKS, { allDone: true }, RECT, store);
  zoomAndPan(page);
  const kept = page.svg.getAttribute('viewBox');
  assert.equal(live(FOCUS_TASKS, { allDone: true }, RECT, store).svg.getAttribute('viewBox'), kept, 'coming back starts at the kept view');
  const opened = live(FOCUS_TASKS, { allDone: true, selected: 'DH-4' }, RECT, store);
  assert.equal(opened.svg.getAttribute('viewBox'), kept, 'coming back on a chosen task inside the kept part keeps the view too');
  assert.ok(opened.node('DH-4').classList.contains('selected'), 'with the chosen task highlighted');
  const other = live(FOCUS_TASKS, { allDone: true, key: 'other' }, RECT, store);
  assert.equal(other.svg.getAttribute('viewBox'), other.first, 'another project starts at its own first view');
  const fresh = session(), first = live(FOCUS_TASKS, { allDone: true, selected: 'DH-6' }, RECT, fresh);
  centredOnTask(first, 'DH-6', 'a first visit on a chosen task');
  fire(first.button('out'), 'click');
  const left = first.svg.getAttribute('viewBox');
  assert.equal(live(FOCUS_TASKS, { allDone: true, selected: 'DH-6' }, RECT, fresh).svg.getAttribute('viewBox'), left, 'a return on it keeps the view left');
});

// DH-2879 criterion 3: the kept part belongs to the drawing it was left on.
test('DH-2879: a kept view is dropped on a drawing of another size, and when the chosen card lies outside it', () => {
  const store = session(), smaller = live(HISTORY, {}, RECT, store);
  zoomAndPan(smaller);
  const kept = smaller.svg.getAttribute('viewBox');
  const all = live(HISTORY, { allDone: true }, RECT, store);
  assert.notDeepEqual(size(all.svg), size(smaller.svg), 'showing all tasks draws a larger picture');
  assert.equal(all.svg.getAttribute('viewBox'), all.first, 'which opens at its own first view, not the part kept of the smaller one');
  assert.equal(live(HISTORY, {}, RECT, store).svg.getAttribute('viewBox'), kept, 'opening it moved nothing, so the smaller drawing still has its part');
  // The same drawing, moved to its left columns; DH-1 stands in the fourth column, out of the picture.
  const same = session(), moved = live(FOCUS_TASKS, { allDone: true }, RECT, same);
  zoomAndPan(moved);
  const [x, y] = placeOf(moved.node('DH-1')), drawn = (page) => onScreen(page.box(), x + NODE_W / 2, y + NODE_H / 2, page.svg.getBoundingClientRect());
  assert.ok(drawn(moved)[0] > RECT.left + RECT.width, 'DH-1 is outside the kept part');
  const chosen = live(FOCUS_TASKS, { allDone: true, selected: 'DH-1' }, RECT, same), [cx, cy] = drawn(chosen);
  assert.ok(cx > RECT.left && cx < RECT.left + RECT.width && cy > RECT.top && cy < RECT.top + RECT.height, `opening DH-1 brings its card into the picture, not to ${cx},${cy}`);
  const old = session();
  old.setItem('hb-links-view shop', '0 0 10 10');
  assert.equal(live(FOCUS_TASKS, { allDone: true }, RECT, old).svg.getAttribute('viewBox'), moved.first, 'a part kept by an older release names no drawing and is dropped');
});

// DH-1481: the box fills the window under its top edge, at least 320 pixels, and follows a resize.
test('DH-1481: the diagram box fills the window\'s remaining height, and the page does not scroll sideways', () => {
  const { scroll, win } = live();
  assert.equal(scroll.style.height, `${900 - RECT.top - 16}px`, 'the window height less the box top and a 16-pixel margin');
  win.innerHeight = 200;
  win.listeners.resize();
  assert.equal(scroll.style.height, '320px', 'never under 320 pixels');
  assert.match(STYLE, /\.links-view\{[^}]*min-width:0[^}]*overflow-x:clip/, 'the layout clips sideways, so a wide diagram never widens the page');
  assert.match(TASKS_VIEW.style, /\.board-col\{min-width:0\}/, 'and the column beside a pane lets it shrink');
});

test('DH-1394: selecting a task shows the finished cards and links on its path and leaves the others hidden; the empty ground clears it', () => {
  const { svg, node, edge } = live(HISTORY_8, {});
  for (const id of ['DH-1', 'DH-2', 'DH-8']) assert.ok(node(id), `${id} is in the page`);
  assert.deepEqual(fadedOf(svg), [], 'no selection: nothing faded');
  fire(node('DH-3'), 'click');
  assert.ok(svg.classList.contains('has-selection'));
  for (const id of ['DH-1', 'DH-2']) assert.ok(!node(id).classList.contains('faded'), `${id} is lit`);
  for (const pair of ['DH-3>DH-1', 'DH-1>DH-2']) assert.ok(edge(pair).classList.contains('ended') && !edge(pair).classList.contains('faded'), `${pair} is lit`);
  assert.ok(node('DH-8').classList.contains('ended') && node('DH-8').classList.contains('faded'), 'DH-8 is off the path');
  assert.ok(edge('DH-8>DH-1').classList.contains('faded'));
  fire(svg, 'click');
  assert.ok(!svg.classList.contains('has-selection'));
  assert.deepEqual(fadedOf(svg), [], 'cleared');
  assert.match(STYLE, /\.conn-graph \.ended\{display:none\}/, 'a finished card or link is hidden');
  assert.match(STYLE, /\.conn-graph\.has-selection \.ended:not\(\.faded\)\{display:inline\}/, 'and shown when lit by a selection');
});

test('DH-1394: the finished cards stand right of the last stage column, lower than open cards, apart, each beside the card it links to', () => {
  const { body } = render(HISTORY);
  const last = Math.max(...nodes(body).map((n) => card(body, n.id)).map((c) => c.x + c.w));
  const [d1, d2, d3] = ['DH-1', 'DH-2', 'DH-3'].map((id) => card(body, id));
  assert.ok(d1 && d2, 'DH-1 and DH-2 are cards');
  for (const [id, c] of [['DH-1', d1], ['DH-2', d2]]) {
    assert.ok(c.x > last, `${id} at x ${c.x} is right of the last column, which ends at ${last}`);
    assert.ok(c.h < d3.h, `${id} is ${c.h} high, lower than an open card`);
  }
  assert.ok(d1.y + d1.h <= d2.y || d2.y + d2.h <= d1.y, 'the two do not overlap');
  assert.ok(Math.abs(d1.y - d3.y) <= d3.h, `DH-1 at ${d1.y} is beside DH-3 at ${d3.y}`);
  assert.ok(Math.abs(d2.y - d1.y) <= d3.h, `DH-2 at ${d2.y} is beside DH-1 at ${d1.y}`);
});

// The view the script sets is the viewBox as the SVG draws it into the scroll box, which shows what overflows the SVG.
test('DH-1394: Fit with a task selected fits the view to its lit tasks, finished ones included', () => {
  const rect = { left: 10, top: 20, width: 1400, height: 600 }, page = live(HISTORY, {}, rect);
  for (const id of ['DH-1', 'DH-2']) assert.ok(page.node(id), `${id} is in the page`);
  fire(page.node('DH-3'), 'click');
  fire(page.button('fit'), 'click');
  for (const id of ['DH-1', 'DH-2']) assert.ok(!page.node(id).classList.contains('faded'), `the finished ${id} is lit`);
  const b = litBox(page.svg);
  framesLit(page, rect, Math.min(1, rect.width / b[2], rect.height / b[3]), 'DH-3 with its finished DH-1 and DH-2');
});

// DH-1442 criterion 2: a chosen task (`?links=1&task=<id>` or `/task/<id>?links=1`) starts selected, its whole path lit.
test('DH-1442: the chosen task starts selected with its path lit, finished tasks on it included', () => {
  const { svg, node, edge, said } = live(HISTORY_8, { selected: 'DH-3' });
  assert.ok(svg.classList.contains('has-selection'), 'a selection from the start');
  assert.ok(node('DH-3').classList.contains('selected'), 'DH-3 is the selected card');
  assert.deepEqual(fadedOf(svg), ['DH-8', 'DH-8>DH-1'], 'only DH-8, off the path, and its link fade');
  for (const id of ['DH-1', 'DH-2', 'DH-4']) assert.ok(!node(id).classList.contains('faded'), `${id} is lit`);
  for (const pair of ['DH-3>DH-1', 'DH-1>DH-2']) assert.ok(!edge(pair).classList.contains('faded'), `${pair} is lit`);
  assert.equal(said.textContent, node('DH-3').getAttribute('aria-label'), 'the live region names it');
  const none = live(HISTORY_8, {});
  assert.ok(!none.svg.classList.contains('has-selection') && none.svg.getAttribute('data-selected') === null, 'no chosen task: no selection');
  const gone = render(HISTORY_8, { selected: 'DH-99' }).body;
  assert.ok(!/data-selected=/.test(gone), 'a chosen task the diagram does not draw selects nothing');
});

// DH-2879 criteria 3 and 7: most finished tasks have no link to open work, and their own page showed a picture without them.
test('DH-2879: a chosen finished task that no open task leads to is in the picture, with the finished tasks on its path', () => {
  const tasks = [...HISTORY_8, { id: 'DH-10', title: 'Child of the unrelated', stage: 'CLOSED', parent_task_id: 'DH-9' }];
  const rect = { left: 10, top: 20, width: 1400, height: 600 }, page = live(tasks, { selected: 'DH-9' }, rect), { svg, node, edge } = page;
  assert.ok(node('DH-9')?.classList.contains('selected'), 'its card is drawn and chosen');
  for (const id of ['DH-9', 'DH-10']) assert.ok(!node(id).classList.contains('faded'), `${id} is lit`);
  assert.ok(!edge('DH-10>DH-9').classList.contains('faded'), 'and so is the link between them');
  assert.ok(node('DH-3').classList.contains('faded'), 'open work off its path fades');
  framesLit(page, rect, svg.getBoundingClientRect().width / page.box()[2], 'DH-9 with its child');
  const others = render(tasks, { selected: 'DH-3' }).body;
  for (const id of ['DH-9', 'DH-10']) assert.equal(card(others, id), null, `${id} stays out when another task is chosen`);
  for (const id of ['DH-1', 'DH-2', 'DH-8']) assert.deepEqual(card(render(tasks, { selected: id }).body, id), card(others, id), `${id}, which open work leads to, keeps its place`);
});

// DH-2879 criteria 3 and 7: a project whose work is all done has no stage column to size the picture or start its cards.
test('DH-2879: with every task finished, the chosen one is in the picture with the finished tasks on its path', () => {
  const tasks = HISTORY_8.filter((t) => ['DONE', 'CLOSED'].includes(t.stage));
  const rect = { left: 10, top: 20, width: 1400, height: 600 };
  assert.ok(!/No tasks to show/.test(render(tasks, { selected: 'DH-1' }).body), 'the picture is drawn');
  const page = live(tasks, { selected: 'DH-1' }, rect), { svg, node, edge } = page;
  assert.ok(node('DH-1')?.classList.contains('selected'), 'its card is drawn and chosen');
  assert.ok(size(svg).every((n) => Number(n) > 0 && Number.isFinite(Number(n))), `the picture has a size, not ${size(svg)}`);
  for (const pair of ['DH-1>DH-2', 'DH-8>DH-1']) assert.ok(!edge(pair).classList.contains('faded'), `${pair} is lit`);
  framesLit(page, rect, svg.getBoundingClientRect().width / page.box()[2], 'DH-1 with the finished tasks it links to');
  assert.match(render(tasks).body, /No tasks to show/, 'with none chosen there is still nothing to draw');
});

// DH-1466: the Links diagram of `tasks` drawn in a worker, so a placement that never ends fails at the test's timeout
// instead of blocking the file; the worker ends with the test.
async function linksInWorker(t, tasks) {
  const src = new URL('../src/ui-connections.mjs', import.meta.url).href;
  const worker = new Worker(`const { parentPort, workerData: w } = require('node:worker_threads');
import(w.src).then(({ linksDiagram }) => parentPort.postMessage(linksDiagram({ key: 'shop', name: 'shop' },
  { tasks: w.tasks, runs: { states: new Map(), unavailable: [] }, href: (over) => '/p/shop/tasks?task=' + over.task })));`,
  { eval: true, workerData: { src, tasks } });
  worker.unref();
  t.signal.addEventListener('abort', () => worker.terminate());
  try {
    return await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
  } finally { await worker.terminate(); }
}

// DH-1466: DONE DH-11 links open cards at rows 0, 1 and 3, whose mean height is not whole; DH-12 and DH-13 stack under it.
test('DH-1466: a finished card at the fractional mean height of its open cards is placed, and the cards it reaches stack under it', { timeout: 20_000 }, async (t) => {
  const open = [1, 2, 3, 4].map((n) => ({ id: `DH-${n}`, title: `Open ${n}`, stage: 'READY' }));
  const done = [{ id: 'DH-11', title: 'A', stage: 'DONE', dependencies: ['DH-1', 'DH-2', 'DH-4'] },
    { id: 'DH-12', title: 'B', stage: 'DONE', dependencies: ['DH-11'] }, { id: 'DH-13', title: 'C', stage: 'DONE', dependencies: ['DH-12'] }];
  const body = await linksInWorker(t, [...open, ...done]);
  const [a, b, c] = ['DH-11', 'DH-12', 'DH-13'].map((id) => card(body, id));
  const rows = [0, 1, 3].map((r) => card(body, `DH-${r + 1}`).y);
  assert.ok(Math.abs(a.y - rows.reduce((s, y) => s + y, 0) / 3) < 1, `DH-11 at ${a.y} is at the mean of ${rows}`);
  for (const [p, q] of [[a, b], [b, c], [a, c]]) assert.ok(p.x !== q.x || Math.abs(p.y - q.y) >= p.h, `cards at ${p.x},${p.y} and ${q.x},${q.y} do not overlap`);
});

// DH-1466 criterion 1: 30 open tasks and 1,500 finished ones, each depending on the one before it and every tenth on an
// open task, are drawn: every finished task once, no two cards of a column overlapping.
test('thousands of finished cards', { timeout: 20_000 }, async (t) => {
  const open = Array.from({ length: 30 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Open ${i + 1}`, stage: STAGES[i % 7] }));
  const done = Array.from({ length: 1500 }, (_, i) => ({ id: `DH-${31 + i}`, title: `Done ${i + 1}`, stage: 'DONE',
    dependencies: [...(i ? [`DH-${30 + i}`] : []), ...((i + 1) % 10 ? [] : [`DH-${((i + 1) / 10) % 30 + 1}`])] }));
  const body = await linksInWorker(t, [...open, ...done]);
  const cards = [...body.matchAll(/<a class="node ended" [^>]*data-id="([^"]+)"[^>]*transform="translate\(([-\d.]+) ([-\d.]+)\)"/g)]
    .map(([, id, x, y]) => ({ id, x: Number(x), y: Number(y) }));
  assert.deepEqual(cards.map((c) => c.id).sort(), done.map((d) => d.id).sort(), 'every finished task is one card');
  const columns = Map.groupBy(cards, (c) => c.x);
  for (const [x, list] of columns) {
    const ys = list.map((c) => c.y).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i += 1) assert.ok(ys[i] - ys[i - 1] >= 48, `cards at x ${x} overlap at ${ys[i - 1]} and ${ys[i]}`);
  }
});

// DH-1681: HISTORY_8 with DH-2 CLOSED: DH-3's path holds DONE DH-1 and CLOSED DH-2; DONE DH-8 hangs off DH-1, off the path.
const CLOSED_8 = HISTORY_8.map((t) => (t.id === 'DH-2' ? { ...t, stage: 'CLOSED' } : t));
const endedHeads = (body) => [...body.matchAll(/<text class="column-head ended" data-ended="([^"]+)" x="(\d+)" y="18" role="img" data-name="[^"]*" aria-label="[^"]*"><title>[^<]*<\/title><tspan class="head-words">([^<]*)<\/tspan><\/text>/g)]
  .map(([, stage, x, text]) => ({ stage, x: Number(x), text }));
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('DH-1681: a lit path\'s Done and Closed tasks stand under their own headings right of the stage columns, no two cards overlapping', () => {
  const { body } = render(CLOSED_8, { selected: 'DH-3' });
  const last = Math.max(...nodes(body).map((n) => card(body, n.id)).map((c) => c.x + c.w));
  const heads = endedHeads(body);
  assert.deepEqual(heads.map((h) => [h.stage, h.text]), [['DONE', 'Done · 2'], ['CLOSED', 'Closed · 1']], 'a DONE then a CLOSED heading with its count, like a stage column\'s');
  assert.ok(heads[0].x > last && heads[1].x > heads[0].x, `the headings at ${heads.map((h) => h.x)} stand right of the stage columns, which end at ${last}`);
  for (const [id, head] of [['DH-1', heads[0]], ['DH-8', heads[0]], ['DH-2', heads[1]]]) assert.equal(card(body, id).x, head.x, `${id} stands under the ${head.stage} heading`);
  const all = ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-8'].map((id) => ({ id, ...card(body, id) }));
  for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) assert.ok(!overlap(a, b), `${a.id} and ${b.id} do not overlap`);
  assert.deepEqual(endedHeads(render(HISTORY_8).body).map((h) => h.stage), ['DONE'], 'a status with no finished card has no heading');
  const { svg, node } = live([...CLOSED_8, { id: 'DH-12', title: 'Alone', stage: 'IDEA' }], {});
  const head = (stage) => svg.querySelectorAll('.column-head').find((h) => h.getAttribute('data-ended') === stage);
  fire(node('DH-3'), 'click');
  // DH-3182: the count is written anew on a selection; the plain name and, for pointing and a screen reader, the stage's own stay.
  const said = (h) => [h.querySelector('.head-words')?.textContent, h.textContent, h.children.some((x) => x.tag === 'title'), h.getAttribute('aria-label')];
  for (const [stage, name] of [['DONE', 'Done'], ['CLOSED', 'Closed']]) {
    assert.ok(head(stage).classList.contains('ended') && !head(stage).classList.contains('faded'), `${stage}: the heading shows with the selection`);
    assert.deepEqual(said(head(stage)), [`${name} · 1`, '', true, `${name} (${stage}) · 1`], `${stage}: it counts the lit cards only`);
  }
  fire(node('DH-8'), 'click');
  assert.equal(said(head('DONE'))[0], 'Done · 2', 'DH-8 lights DH-1 and itself');
  fire(node('DH-12'), 'click');
  for (const stage of ['DONE', 'CLOSED']) assert.ok(head(stage).classList.contains('faded'), `${stage}: a column with no lit card shows no heading`);
  assert.match(STYLE, /\.conn-graph \.ended\{display:none\}/, 'the headings hide with the finished cards');
});

// The value of each custom property set by the shell for `theme` (light or dark).
function palette(theme) {
  const page = shell([], { key: 'shop', name: 'shop' }, 'tasks', '', { views: [] });
  const block = new RegExp(`:root\\[data-theme=${theme}\\]\\{color-scheme:${theme};([^}]*)\\}`).exec(page)[1];
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):([^;]+)/g)].map((m) => [m[1], m[2]]));
}

test('DH-1681: a finished card carries a check mark before Done or a cross before Closed, on a muted surface with a muted title in light and dark', () => {
  const { body } = render(CLOSED_8, { selected: 'DH-3' });
  for (const [id, status] of [['DH-1', '✓ Done'], ['DH-2', '✕ Closed']]) {
    const inner = new RegExp(`data-id="${id}"[^>]*>([\\s\\S]*?)</a>`).exec(body)[1];
    assert.equal(text(inner, 'node-stage'), status, `${id}: the mark comes before its status`);
  }
  const fill = (re, what) => { const m = re.exec(STYLE); assert.ok(m, what); return m[1]; };
  const openBox = fill(/\n\.node-box\{fill:var\((--[\w-]+)\)/, 'an open card\'s surface');
  const openTitle = fill(/\.conn-graph text\{fill:var\((--[\w-]+)\)/, 'an open card\'s text');
  const endedBox = fill(/\.node\.ended \.node-box\{fill:var\((--[\w-]+)\)\}/, 'a finished card\'s surface');
  const endedTitle = fill(/\.conn-graph \.node\.ended \.node-title[^{]*\{fill:var\((--[\w-]+)\)\}/, 'a finished card\'s title');
  for (const theme of ['light', 'dark']) {
    const v = palette(theme);
    for (const name of [openBox, openTitle, endedBox, endedTitle]) assert.match(v[name] ?? '', /^#[0-9a-f]{3,6}$/, `${theme}: ${name} is set`);
    assert.notEqual(v[endedBox], v[openBox], `${theme}: the finished surface ${v[endedBox]} differs from the open ${v[openBox]}`);
    assert.notEqual(v[endedTitle], v[openTitle], `${theme}: the finished title ${v[endedTitle]} differs from the open ${v[openTitle]}`);
  }
});

test('DH-1681: with all tasks shown every Done task is in the DONE column and every Closed task in the CLOSED column, the last two', () => {
  const tasks = [...CLOSED_8, { id: 'DH-10', title: 'Gone', stage: 'CLOSED' }, { id: 'DH-11', title: 'Odd', stage: 'PARKED' }];
  const { body } = render(tasks, { allDone: true });
  assert.deepEqual(columns(body), ['IDEA', 'READY', 'PARKED', 'DONE', 'CLOSED'], 'DONE and CLOSED come last, after a stage hb does not know');
  const groups = Object.fromEntries([...body.matchAll(/<g class="stage-column" data-stage="([^"]+)"><text class="column-head" x="\d+" y="18" role="img" data-name="[^"]*" aria-label="[^"]*"><title>[^<]*<\/title><tspan class="head-words">([^<]*)<\/tspan><\/text>([\s\S]*?)<\/g>/g)]
    .map(([, stage, head, inner]) => [stage, { head, ids: [...inner.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1]).sort() }]));
  for (const [stage, name] of [['DONE', 'Done'], ['CLOSED', 'Closed']]) {
    const want = tasks.filter((t) => t.stage === stage).map((t) => t.id).sort();
    assert.deepEqual(groups[stage], { head: `${name} · ${want.length}`, ids: want }, `every ${stage} task under its heading`);
  }
});

test('DH-1681: a crowded status spreads into further columns under its one heading, and CLOSED stands right of them all', () => {
  const done = Array.from({ length: 6 }, (_, i) => ({ id: `DH-${i + 2}`, title: `Done ${i + 2}`, stage: 'DONE' }));
  const tasks = [{ id: 'DH-1', title: 'Open', stage: 'IDEA', dependencies: [...done.map((t) => t.id), 'DH-9'] }, ...done, { id: 'DH-9', title: 'Gone', stage: 'CLOSED' }];
  const { body } = render(tasks, { selected: 'DH-1' });
  const heads = endedHeads(body);
  assert.deepEqual(heads.map((h) => h.stage), ['DONE', 'CLOSED'], 'one heading per status');
  const xs = done.map((t) => card(body, t.id).x);
  assert.ok(new Set(xs).size > 1, `the six Done cards wanting one height spread over columns at ${[...new Set(xs)]}`);
  assert.equal(Math.min(...xs), heads[0].x, 'the Done columns start under the DONE heading');
  assert.ok(heads[1].x > Math.max(...xs) && card(body, 'DH-9').x === heads[1].x, `CLOSED at ${heads[1].x} stands right of every Done column`);
  const all = [...done.map((t) => t.id), 'DH-1', 'DH-9'].map((id) => ({ id, ...card(body, id) }));
  for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) assert.ok(!overlap(a, b), `${a.id} and ${b.id} do not overlap`);
});

test('DH-2462: Read centres a visible card without choosing it and Fit restores the overview', () => {
  assert.doesNotMatch(render([]).body, /data-zoom="read"/);
  const { svg, button, box, node } = live(inColumns(7));
  const read = button('read');
  assert.ok(read, 'Read is available on the diagram');
  fire(read, 'click');
  const [x, y] = placeOf(node('DH-1'));
  const r = svg.getBoundingClientRect();
  nearAll(at(box(), RECT.left + RECT.width / 2, RECT.top + RECT.height / 2, r), [x + NODE_W / 2, y + NODE_H / 2], 'nearest visible card');
  assert.ok(rendered(svg, box()) >= 1);
  assert.equal(svg.classList.contains('has-selection'), false);
  fire(button('fit'), 'click');
  const overview = box();
  fire(read, 'click');
  assert.ok(rendered(svg, box()) >= 1);
  fire(button('fit'), 'click');
  nearAll(box(), overview, 'overview restored');
});

test('DH-2462: keyboard Read keeps the selected path and shows the card clear of the pane', async (t) => {
  const { binary, reason } = findBrowser();
  if (!binary) return t.skip(reason);
  const tasks = Array.from({ length: 23 }, (_, i) => ({
    id: 'DH-' + (i + 1), title: 'Review delivery options', stage: NINE[i % 7], dependencies: i ? ['DH-' + i] : [],
  }));
  const page = shell([], project, 'tasks', render(tasks, { selected: 'DH-21' }).body, { views: [TASKS_VIEW] });
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(page); });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => closeServer(server));
  const browser = await openBrowser(binary);
  t.after(() => browser.close());
  for (const width of [1440, 390]) for (const value of ['light', 'dark']) {
    const features = [{ name: 'prefers-color-scheme', value }];
    await withPage(browser, 'http://127.0.0.1:' + server.address().port, { width, features }, async ({ evaluate, sessionId }) => {
      const before = await evaluate(`(() => {
        const q = s => document.querySelector(s);
        q('[data-zoom=fit]').click();
        const read = q('[data-zoom=read]');
        read?.focus();
        return [read?.innerText, q('.conn-graph').getAttribute('viewBox'), q('.selected.node .node-title').getScreenCTM().a];
      })()`);
      assert.equal(before[0], 'Read');
      assert.ok(before[2] < 1);
      for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, sessionId);
      const result = await evaluate(`(() => {
        const q = s => document.querySelector(s), rect = s => q(s).getBoundingClientRect();
        const card = rect('.node.selected .node-box'), title = q('.node.selected .node-title');
        const view = rect('.conn-scroll'), pane = rect('.task-pane'), read = q('[data-zoom=read]');
        const button = read.getBoundingClientRect();
        const state = {
          id: q('.node.selected').dataset.id, pixels: parseFloat(getComputedStyle(title).fontSize) * title.getScreenCTM().a,
          inside: card.left >= view.left && card.right <= view.right && card.top >= view.top && card.bottom <= view.bottom,
          clear: innerWidth <= 760 || card.right <= pane.left,
          focus: document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2) === read && read.matches(':focus-visible') && getComputedStyle(read).outlineStyle !== 'none',
          fits: rect('.conn-bar').right <= innerWidth && rect('[data-zoom=in]').top === button.top
        };
        q('[data-zoom=fit]').click();
        return {...state, fit: q('.conn-graph').getAttribute('viewBox')};
      })()`);
      assert.ok(result.pixels >= 12, JSON.stringify(result));
      assert.deepEqual(result, { id: 'DH-21', pixels: result.pixels, inside: true, clear: true, focus: true, fits: true, fit: before[1] });
    });
  }
});

test('DH-2462: Read reaches visible cards panned below a short SVG without selecting one', () => {
  const view = { ...RECT, width: 1120, height: 600 };
  const { scroll, svg, node, box, button } = live(inColumns(7), {}, view, session(), 1440);
  fire(scroll, 'pointerdown', { clientY: 100 });
  fire(scroll, 'pointermove', { clientY: 300 });
  fire(scroll, 'pointerup', { clientY: 300 });
  const r = svg.getBoundingClientRect(), [x, y] = placeOf(node('DH-4'));
  const [, top] = onScreen(box(), x, y, r);
  assert.ok(top > r.top + r.height && top + NODE_H < view.top + view.height);
  assert.ok(rendered(svg, box()) < 1);
  fire(button('read'), 'click');
  assert.ok(rendered(svg, box()) >= 1, 'Read enlarges the visible card below the SVG');
  nearAll(at(box(), view.left + view.width / 2, view.top + view.height / 2, r),
    [x + NODE_W / 2, y + NODE_H / 2], 'middle card centred in the scroll viewport');
  assert.equal(svg.classList.contains('has-selection'), false);
});

test('a lone refinement keeps the title, stage and next actor without a link legend', () => {
  const { body } = render([{ id: 'DH-1', title: 'Show the total price before payment', stage: 'REFINING', coordinator: 'codex:builder' }]);
  assert.match(body, /Show the total price before payment/);
  assert.match(body, /data-stage="REFINING"/);
  assert.match(body, /codex:builder/);
  assert.doesNotMatch(body, /class="conn-legend"/);
  assert.match(body, /class="conn-zoom"/);
  const titleAndNext = [...body.matchAll(/<text class="node-(?:title|condition)"[^>]* y="(\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(titleAndNext.length, 4);
  for (let i = 1; i < titleAndNext.length; i++) assert.ok(titleAndNext[i] - titleAndNext[i - 1] >= 18);
  assert.ok(titleAndNext.at(-1) + 5 <= 108);
});
