// DH-1393, DH-1440, DH-1441: a selected task's detail pane beside the Tasks board. `?task=<id>` or the stable address
// `/p/<project>/task/<id>` shows the same board with the task's stage-column card marked current and its detail pane
// beside it, in one on-board tasks view. One fixture project is served once over loopback: DH-1 claimed with a Markdown description holding raw HTML
// and two open criteria, DH-2 READY and DH-3 REFINING. The ledger checks a criterion only at acceptance, so the checked
// mark is asserted on the route in-process over a fake pinned read.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import test from 'node:test';
import { makeReady, refine, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, readAt, readyUrl, startUi } from './ui-page-helpers.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';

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

const cols = (body) => [...body.matchAll(/<section class="stage-col(?: shown)?" data-stage="([^"]+)">([\s\S]*?)<\/section>/g)].map(([, stage, html]) => ({ stage, html }));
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
  const plain = await at('/p/shop/tasks');
  const selected = await at('/p/shop/tasks?task=DH-1');
  const addressed = await at('/p/shop/task/DH-1');

  await t.test('cards link their detail', () => {
    const cards = cardsOf(plain);
    assert.deepEqual(cards.map((c) => c.id).sort(), ['DH-1', 'DH-2', 'DH-3'], 'every task has its card');
    for (const c of cards) assert.equal(c.idHref, `/p/shop/tasks?task=${c.id}`, `${c.id}: the id selects the task on the Tasks address`);
    assert.equal(paneOf(plain), null, 'no task is selected, so no pane');
    assert.ok(!cards.some((c) => c.whole.includes('aria-current')), 'no card is marked current');
  });

  await t.test('selected task', () => {
    for (const [name, body] of [['?task=DH-1', selected], ['/task/DH-1', addressed]]) {
      assert.deepEqual(cols(body).map((c) => c.stage), cols(plain).map((c) => c.stage), `${name}: the board keeps every column`);
      assert.deepEqual(cardsOf(body).map((c) => c.id), cardsOf(plain).map((c) => c.id), `${name}: and every card`);
      const current = cardsOf(body).filter((c) => c.whole.includes('aria-current="page"'));
      assert.deepEqual(current.map((c) => [c.stage, c.id]), [['IMPLEMENTING', 'DH-1']], `${name}: the DH-1 stage-column card alone is marked current`);
      assert.ok(current[0].whole.includes('claimed by codex:w1'), `${name}: the card names the claimant`);
      const pane = paneOf(body);
      assert.ok(pane, `${name}: the page holds a pane`);
      assert.match(body, /<div class="tasks-view on-board"><div class="board-col">[\s\S]*?<div class="stage-board[^"]*">[\s\S]*?<\/div><\/div>\n<article class="task-pane">/, `${name}: beside the board, in one on-board tasks view`);
      assert.match(pane, /<span class="stage-chip" data-stage="IMPLEMENTING">IMPLEMENTING<\/span>/, `${name}: the pane names the stage in a chip`);
      assert.ok(pane.includes('Pane-Description-Marker') && pane.includes('<code>pane-code-marker</code>'), `${name}: the description renders its Markdown`);
      assert.match(pane, /<ul class="criteria"><li class="">&#9744; First-Criterion-Marker<\/li><li class="">&#9744; Open-Criterion-Marker<\/li><\/ul>/, `${name}: each criterion shows its open mark`);
      assert.ok(pane.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !pane.includes('<script>alert'), `${name}: a description holding <script> shows as escaped text`);
      assert.match(pane, /<a class="stable-link" href="\/p\/shop\/task\/DH-1"[ >]/, `${name}: the pane links the task's stable address`);
    }
  });

  await t.test('unreadable selection', async () => {
    const cards = cardsOf(plain).map((c) => c.id);
    for (const q of ['..%2Fx', '-x']) {
      const body = await at(`/p/shop/tasks?task=${q}`); // readAt asserts status 200
      assert.deepEqual(cardsOf(body).map((c) => c.id), cards, `?task=${q}: the whole board stays`);
      assert.equal(paneOf(body), null, `?task=${q}: a value that is not a plain id selects nothing`);
    }
    for (const route of ['/p/shop/tasks?task=DH-999', '/p/shop/task/DH-999']) {
      assert.equal((await fetch(new URL(route, url))).status, 404, `${route}: a task the ledger lacks is not found`);
    }
  });

  // DH-1698: besides the shell's, the one script is the Tasks pane's, which opens a clicked task in place.
  await t.test('no scripting', () => {
    assert.deepEqual(selected.match(/<script\b[^>]*>/gi), ['<script id="theme-switch">', '<script id="tasks-pane">', '<script id="release-reload">'], 'the shell theme switch, the pane script and release reload are the only script tags');
    assert.ok(!/<script/i.test(selected.replace(/<script id="theme-switch">[\s\S]*?<\/script>/, '').replace(/<script id="tasks-pane">[\s\S]*?<\/script>/, '').replace(/<script id="release-reload">[\s\S]*?<\/script>/, '')), 'the pane and the board add no other script');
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
