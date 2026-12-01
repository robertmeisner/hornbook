// DH-1234: the read-only Connections view of hb ui. Node state, link kinds, filters and a failing run source are asserted
// on the pure connectionsView with a fake pinned task read and stub run states; the Workflows run read is checked against
// a stub Archon console on loopback; the route, the node links, the task detail's link back and the focused view are
// checked on one fixture project served over loopback.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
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

test('the default shows open work without DONE and CLOSED and their edges, ?show=all adds them, ?focus keeps one task and its neighbours', () => {
  const tasks = [
    { id: 'DH-1', title: 'Shipped', stage: 'DONE' },
    { id: 'DH-2', title: 'Dropped', stage: 'CLOSED', references: ['DH-3'] },
    { id: 'DH-3', title: 'Focus', stage: 'READY', dependencies: ['DH-1'] },
    { id: 'DH-4', title: 'Child', stage: 'IDEA', parent_task_id: 'DH-3' },
    { id: 'DH-5', title: 'Peer', stage: 'REFINING', references: ['DH-3'], dependencies: ['DH-4'] },
    { id: 'DH-6', title: 'Far', stage: 'IDEA', parent_task_id: 'DH-5' },
    { id: 'DH-7', title: 'Alone', stage: 'IDEA' },
  ];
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
  assert.deepEqual(down.unavailable.map((u) => u.source), ['Archon console']);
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
