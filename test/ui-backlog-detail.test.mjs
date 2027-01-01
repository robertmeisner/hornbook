// DH-1393, DH-1440, DH-1441: a selected task's detail pane beside the Tasks board. `?task=<id>` or the stable address
// `/p/<project>/task/<id>` shows the same board with the task's stage-column card marked current and its detail pane
// beside it, in one on-board tasks view. One fixture project is served once over loopback: DH-1 claimed with a Markdown description holding raw HTML
// and two open criteria, DH-2 READY and DH-3 REFINING. The ledger checks a criterion only at acceptance, so the checked
// mark is asserted on the route in-process over a fake pinned read.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { makeReady, refine, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, readAt, readyUrl, startUi } from './ui-page-helpers.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';
import { shell } from '../src/ui-shell.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const DESCRIPTION = 'Pane-Description-Marker uses `pane-code-marker` and <script>alert(1)</script> here.';

const fixture = () => snapshot('ui-backlog-detail', () => {
  const p = setup(3);
  refine(p.project, 'DH-1', 'claude:coord', { description: DESCRIPTION });
  const file = taskPath(p.project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ] #1 It works', '- [ ] #1 First-Criterion-Marker\n- [ ] #2 Open-Criterion-Marker'));
  task(p.project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  makeReady(p.project, 'DH-1');
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  makeReady(p.project, 'DH-2');
  return p;
});

const cols = (body) => [...body.matchAll(/<section class="stage-col(?: shown)?" data-stage="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)].map(([, stage, html]) => ({ stage, html }));
const cardsOf = (body) => cols(body).filter((c) => !['needs-you', 'with-agents'].includes(c.stage)).flatMap((c) => [...c.html.matchAll(/<li class="stage-card[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map(([whole, inner]) => ({
  stage: c.stage, whole, id: /class="task-link" href="[^"]*">([^<]+)<\/a>/.exec(inner)?.[1], idHref: /class="task-link" href="([^"]*)"/.exec(inner)?.[1],
})));
const paneOf = (body) => /<article class="task-pane">([\s\S]*?)<\/article>/.exec(body)?.[1] ?? null;

test('the Tasks detail pane beside the board', async (t) => {
  const box = boxFor('backlog-detail');
  const dir = install(fixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  // DH-1578: Tasks answers before the start report, so the board is read once that report has answered.
  const url = await readyUrl(out);
  const at = (route) => readAt(new URL(route, url).toString());
  const plain = await at('/p/shop/tasks?layout=board');
  const selected = await at('/p/shop/tasks?task=DH-1&layout=board');
  const addressed = await at('/p/shop/task/DH-1?layout=board');

  await t.test('cards link their detail', () => {
    const cards = cardsOf(plain);
    assert.deepEqual(cards.map((c) => c.id).sort(), ['DH-1', 'DH-2', 'DH-3'], 'every task has its card');
    for (const c of cards) assert.equal(c.idHref, `/p/shop/tasks?task=${c.id}&amp;layout=board`, `${c.id}: the id selects the task on the Tasks address`);
    assert.equal(paneOf(plain), null, 'no task is selected, so no pane');
    assert.ok(!cards.some((c) => c.whole.includes('aria-current')), 'no card is marked current');
  });

  await t.test('selected task', () => {
    for (const [name, body] of [['?task=DH-1', selected], ['/task/DH-1', addressed]]) {
      assert.deepEqual(cols(body).map((c) => c.stage), cols(plain).map((c) => c.stage), `${name}: the board keeps every column`);
      assert.deepEqual(cardsOf(body).map((c) => c.id), cardsOf(plain).map((c) => c.id), `${name}: and every card`);
      const current = cardsOf(body).filter((c) => c.whole.includes('aria-current="page"'));
      assert.deepEqual(current.map((c) => [c.stage, c.id]), [['IMPLEMENTING', 'DH-1']], `${name}: the DH-1 stage-column card alone is marked current`);
      assert.ok(current[0].whole.includes('being built by codex:w1'), `${name}: the card names the claimant`);
      const pane = paneOf(body);
      assert.ok(pane, `${name}: the page holds a pane`);
      assert.match(body, /<div class="tasks-view on-board"><div class="board-col">[\s\S]*?<div class="stage-board[^"]*">[\s\S]*?<\/div><\/div>\n<article class="task-pane">/, `${name}: beside the board, in one on-board tasks view`);
      assert.match(pane, /<span class="stage-chip" data-stage="IMPLEMENTING"><span class="stage-name" title="IMPLEMENTING">Build<span class="sr-only"> \(IMPLEMENTING\)<\/span><\/span><\/span>/, `${name}: the pane names the stage in a chip`);
      assert.ok(pane.includes('Pane-Description-Marker') && pane.includes('<code>pane-code-marker</code>'), `${name}: the description renders its Markdown`);
      assert.match(pane, /<ul class="criteria"><li class="">&#9744; First-Criterion-Marker<\/li><li class="">&#9744; Open-Criterion-Marker<\/li><\/ul>/, `${name}: each criterion shows its open mark`);
      assert.ok(pane.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !pane.includes('<script>alert'), `${name}: a description holding <script> shows as escaped text`);
      assert.match(pane, /<a class="stable-link" href="\/p\/shop\/task\/DH-1"[ >]/, `${name}: the pane links the task's stable address`);
    }
  });

  await t.test('unreadable selection', async () => {
    const cards = cardsOf(plain).map((c) => c.id);
    for (const q of ['..%2Fx', '-x']) {
      const body = await at(`/p/shop/tasks?task=${q}&layout=board`); // readAt asserts status 200
      assert.deepEqual(cardsOf(body).map((c) => c.id), cards, `?task=${q}: the whole board stays`);
      assert.equal(paneOf(body), null, `?task=${q}: a value that is not a plain id selects nothing`);
    }
    for (const route of ['/p/shop/tasks?task=DH-999', '/p/shop/task/DH-999']) {
      assert.equal((await fetch(new URL(route, url))).status, 404, `${route}: a task the ledger lacks is not found`);
    }
  });

  await t.test('met criteria carry no strike-through (DH-1735)', () => {
    assert.match(selected, /\.criteria li/, 'the page carries the criteria style');
    assert.doesNotMatch(selected, /\.criteria [^{]*\{[^}]*line-through/, 'no criteria rule strikes text through');
  });

  // DH-1698: besides the shell's, the scripts are the Tasks pane's, which opens a clicked task in place, and (DH-1886) the
  // board's stage pick, which opens the column a `#stage-<STAGE>` address names at phone width.
  await t.test('no scripting', () => {
    assert.deepEqual(selected.match(/<script\b[^>]*>/gi), ['<script id="theme-switch">', '<script id="page-rest">', '<script id="stop-page">', '<script id="tasks-pane">', '<script id="pane-esc">', '<script id="stage-pick">', '<script id="live-clocks">', '<script id="live-update">', '<script id="release-reload">', '<script id="release-restart">'], 'the shell theme switch, rest script (DH-1941), Turn off button, the pane script, the pane Esc (DH-2345), the stage pick, the clocks and live update (DH-1687), release reload and restart (DH-1988) are the only script tags');
    assert.ok(!/<script/i.test(selected.replace(/<script id="theme-switch">[\s\S]*?<\/script>/, '').replace(/<script id="page-rest">[\s\S]*?<\/script>/, '').replace(/<script id="stop-page">[\s\S]*?<\/script>/, '').replace(/<script id="tasks-pane">[\s\S]*?<\/script>/, '').replace(/<script id="pane-esc">[\s\S]*?<\/script>/, '').replace(/<script id="stage-pick">[\s\S]*?<\/script>/, '').replace(/<script id="live-clocks">[\s\S]*?<\/script>/, '').replace(/<script id="live-update">[\s\S]*?<\/script>/, '').replace(/<script id="release-(?:reload|restart)">[\s\S]*?<\/script>/g, '')), 'the pane and the board add no other script');
  });

  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('selected task: a checked criterion shows its checked mark beside an open one', async () => {
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], dir: '' };
  const show = { id: 'DH-1', sections: { description: 'D', acceptance: [{ checked: true, text: 'Done-Marker' }, { checked: false, text: 'Open-Marker' }] } };
  const read = async (_, args) => (args[0] === 'list' ? { tasks: [{ id: 'DH-1', title: 'Task 1', stage: 'DONE' }] } : args[0] === 'show' ? show : {});
  const body = await TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams('task=DH-1'), ctx: { now: 0 }, read });
  assert.match(paneOf(body), /<ul class="criteria"><li class="done">&#9745; Done-Marker<\/li><li class="">&#9744; Open-Marker<\/li><\/ul>/);
});

// DH-1735: the page states the runs, children and met criteria plainly. Rendered in-process over a fake pinned read; a
// project with no journal lists only the runs its History receipts name.
const RUN = '5f0c2a71-9d3e-4b8a-a1c2-0d9e8f7a6b5c';
const AT = '2026-12-09T04:10:00.000Z';
async function paneFor(show, history = [], dir = '/nonexistent-hb-dh-1735') {
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], dir };
  const read = async (_, args) => (args[0] === 'list' ? { tasks: [{ id: show.id, title: 'T', stage: show.derived?.stage ?? 'DONE' }] }
    : args[0] === 'show' ? show : args[0] === 'history' ? { history } : {});
  return paneOf(await TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(`task=${show.id}`), ctx: { now: Date.parse(AT) }, read }));
}
const section = (pane, heading) => new RegExp(`<section[^>]*><h2>${heading}</h2>([\\s\\S]*?)</section>`).exec(pane)?.[1] ?? '';

test('Workflow runs case: a passed run in the History is listed once, beside the journal\'s runs, newest first', async (t) => {
  // The journal records RUN (also named by the History) and an older run; the History alone names a newer one.
  const OLDER = '0a1b2c3d-1111-4222-8333-444455556666', NEWER = '9f8e7d6c-aaaa-4bbb-8ccc-ddddeeeeffff';
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-dh1735-'));
  t.after(() => removeFolder(dir));
  fs.mkdirSync(path.join(dir, '.hornbook'));
  fs.writeFileSync(path.join(dir, '.hornbook', 'runs.jsonl'), [
    { run: OLDER, launch: true, task: 'DH-1' }, { run: OLDER, workflow: 'hornbook-task', verdict: 'failed', at: '2026-12-08T10:00:00.000Z' },
    { run: RUN, launch: true, task: 'DH-1' }, { run: RUN, workflow: 'hornbook-task', verdict: 'passed', at: AT },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const history = [
    { type: 'claim', at: AT, outcome: null, actor: { kind: 'agent', id: 'claude:builder' } },
    { type: 'run', at: AT, outcome: 'passed', actor: { kind: 'agent', id: 'claude:builder', session: RUN } },
    { type: 'review', at: AT, outcome: 'pass', actor: { kind: 'workflow-node', id: `archon:${RUN}:review-r1` } },
    { type: 'review', at: '2026-12-10T08:00:00.000Z', outcome: 'pass', actor: { kind: 'workflow-node', id: `archon:${NEWER}:review-r1` } },
  ];
  const runs = section(await paneFor({ id: 'DH-1', meta: { title: 'T' }, sections: { description: 'D' }, derived: { stage: 'VERIFY' } }, history, dir), 'Workflow runs');
  assert.ok(runs.includes(`href="/p/shop/workflows/run/${RUN}"`), `the run links its page: ${runs}`);
  assert.match(runs, /<span class="sign sign-done"><span class="sign-icon" aria-hidden="true">✓<\/span>Passed<\/span>/, 'with its verdict');
  assert.ok(!runs.includes('No recorded runs'), 'and the card does not say there are none');
  assert.equal(runs.split(`/workflows/run/${RUN}"`).length - 1, 1, 'the run in the journal, its run receipt and its review receipt are one entry');
  assert.deepEqual([...runs.matchAll(/\/workflows\/run\/([^"]+)"/g)].map((m) => m[1]), [NEWER, RUN, OLDER], 'newest first, across the journal and the History');
});

test('children case: a parent lists its children as links with their stages and says its stage follows them', async () => {
  const children = [{ id: 'DH-1701', stage: 'REVIEW', name: 'Review' }, { id: 'DH-1702', stage: 'VERIFY', name: 'Waiting to land' }];
  const pane = await paneFor({ id: 'DH-1640', meta: { title: 'Parent' }, sections: { description: 'D' }, derived: { stage: 'REVIEW', children } });
  for (const c of children) {
    assert.ok(pane.includes(`<a href="/p/shop/tasks?task=${c.id}">${c.id}</a> <span class="stage-chip" data-stage="${c.stage}"><span class="stage-name" title="${c.stage}">${c.name}<span class="sr-only"> (${c.stage})</span></span></span>`), `${c.id} is a link with its stage`);
  }
  assert.equal(pane.match(/stage follows its children/g)?.length, 1, 'one line says the parent\'s stage follows its children');
});

test('dates case: a run\'s date in Workflow runs and in All receipts reads plainly, never raw', async () => {
  const history = [{ type: 'run', at: AT, outcome: 'passed', actor: { kind: 'agent', id: 'claude:builder', session: RUN } }];
  const pane = await paneFor({ id: 'DH-1612', meta: { title: 'T' }, sections: { description: 'D' }, derived: { stage: 'DONE' } }, history);
  // DH-1766: the shared run row: When is relative, the exact time plainly on hover.
  assert.ok(section(pane, 'Workflow runs').includes(`<td class="when"><time datetime="${AT}" title="Ended 9 Dec 2026, 04:10 UTC">just now</time></td>`), 'the run shows its date plainly on hover');
  assert.ok(/All receipts[\s\S]*>9 Dec 2026, 04:10</.test(section(pane, 'History')), 'the receipt shows its date plainly');
  assert.ok(!pane.includes(`>${AT}<`), 'no date shows raw');
});

test('title case: a 140-character title shows in full in the heading, never clamped', async () => {
  const title = 'A'.repeat(140);
  const pane = await paneFor({ id: 'DH-1612', meta: { title }, sections: { description: 'D' }, derived: { stage: 'DONE' } });
  assert.match(pane, new RegExp(`<h2 class="pane-title"[^>]*>DH-1612 ${title}</h2>`), 'the heading holds the whole title');
  assert.doesNotMatch(TASKS_VIEW.style, /\.pane-title\{[^}]*line-clamp/, 'and does not clamp it');
});

test('criteria case: a DONE task\'s met criteria keep their tick, and six criteria fold one behind Show 1 more criterion', async () => {
  const acceptance = Array.from({ length: 6 }, (_, i) => ({ checked: true, text: `Met-${i}` }));
  const pane = await paneFor({ id: 'DH-1612', meta: { title: 'T' }, sections: { description: 'D', acceptance }, derived: { stage: 'DONE' } });
  assert.ok(pane.includes('<li class="done">&#9745; Met-0</li>'), 'a met criterion keeps its tick');
  assert.ok(pane.includes('Show 1 more criterion<'), 'one more criterion is singular');
  assert.ok(pane.includes('<li class="done">&#9745; Met-5</li>'), 'the sixth is folded, not lost');
  assert.doesNotMatch(shell([], { key: 'shop', name: 'shop' }, 'tasks', '', { views: [] }), /\.criteria [^{]*\{[^}]*line-through/, 'no criteria rule in the shell strikes text through');
});
