// DH-1393: the Backlog view's detail pane. Each card's title links `?task=<id>` on the Backlog address, which shows the
// same board with the task's stage, condition, claimant, description, scope and criteria beside it, with no script. One
// fixture project is served once over loopback: DH-1 claimed with a Markdown description holding raw HTML and two open
// criteria, DH-2 READY and DH-3 REFINING. The ledger checks a criterion only at acceptance, so the checked mark is
// asserted on the route in-process over a fake pinned read.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import test from 'node:test';
import { makeReady, refine, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi } from './ui-page-helpers.mjs';
import { BACKLOG_VIEW } from '../src/ui-backlog.mjs';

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

const boardOf = (body) => { const m = /<div class="board">([\s\S]*?<\/section>)<\/div>/.exec(body); assert.ok(m, 'the page holds the board'); return m[1]; };
const stagesOf = (board) => [...board.matchAll(/<section class="stage" data-stage="([^"]+)">/g)].map((m) => m[1]);
const cardsOf = (board) => [...board.matchAll(/<li class="card[^"]*">([\s\S]*?)<\/li>/g)].map(([whole, inner]) => ({
  whole, id: /class="task-link" href="[^"]*">([^<]+)<\/a>/.exec(inner)?.[1], idHref: /class="task-link" href="([^"]*)"/.exec(inner)?.[1],
  titleHref: /<span class="task-title"><a [^>]*href="([^"]*)"/.exec(inner)?.[1],
}));
const paneOf = (body) => /<aside class="backlog-pane"[^>]*>([\s\S]*?)<\/aside>/.exec(body)?.[1] ?? null;

test('the Backlog detail pane', async (t) => {
  const box = boxFor('backlog-detail');
  const dir = install(fixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const at = (route) => readAt(new URL(route, url).toString());
  const plain = await at('/p/shop/backlog');
  const selected = await at('/p/shop/backlog?task=DH-1');

  await t.test('cards link their detail', () => {
    const cards = cardsOf(boardOf(plain));
    assert.deepEqual(cards.map((c) => c.id).sort(), ['DH-1', 'DH-2', 'DH-3'], 'every task has its card');
    for (const c of cards) {
      assert.equal(c.idHref, `/p/shop/task/${c.id}`, `${c.id}: the id links the task page`);
      assert.equal(c.titleHref, `/p/shop/backlog?task=${c.id}`, `${c.id}: the title links its detail beside the board`);
    }
    assert.equal(paneOf(plain), null, 'no task is selected, so no pane');
    assert.ok(!plain.includes('aria-current="true"'), 'no card is marked current');
  });

  await t.test('selected task', () => {
    const board = boardOf(selected);
    assert.deepEqual(stagesOf(board), stagesOf(boardOf(plain)), 'the board keeps every stage group');
    assert.deepEqual(cardsOf(board).map((c) => c.id), cardsOf(boardOf(plain)).map((c) => c.id), 'and every card');
    const current = cardsOf(board).filter((c) => c.whole.includes('aria-current="true"'));
    assert.deepEqual(current.map((c) => c.id), ['DH-1'], 'the DH-1 card alone is marked current');
    const pane = paneOf(selected);
    assert.ok(pane, 'the page holds a pane');
    assert.ok(pane.includes('IMPLEMENTING'), 'the pane names the stage');
    assert.ok(pane.includes('claimed by codex:w1'), 'and the claimant');
    assert.ok(pane.includes('Pane-Description-Marker') && pane.includes('<code>pane-code-marker</code>'), 'the description renders its Markdown');
    assert.ok(pane.includes('The change.'), 'the pane shows the scope');
    assert.match(pane, /<ul class="criteria"><li class="">&#9744; First-Criterion-Marker<\/li><li class="">&#9744; Open-Criterion-Marker<\/li><\/ul>/, 'each criterion shows its open mark');
    assert.match(pane, /<a [^>]*href="\/p\/shop\/task\/DH-1"/, 'the pane links the full task page');
  });

  await t.test('unreadable selection', async () => {
    const cards = cardsOf(boardOf(plain)).map((c) => c.id);
    for (const q of ['nope', 'DH-999', '..%2Fx']) {
      const body = await at(`/p/shop/backlog?task=${q}`); // readAt asserts status 200
      assert.deepEqual(cardsOf(boardOf(body)).map((c) => c.id), cards, `?task=${q}: the whole board stays`);
      const pane = paneOf(body);
      assert.ok(pane, `?task=${q}: the page holds a pane`);
      assert.match(pane, /^<p class="empty">[^<]* cannot be shown\.<\/p>$/, `?task=${q}: one line says the task cannot be shown`);
    }
    const pane = paneOf(selected);
    assert.ok(pane.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'a description holding <script> shows as escaped text');
  });

  await t.test('no scripting', () => {
    assert.deepEqual(selected.match(/<script\b[^>]*>/gi), ['<script id="theme-switch">', '<script id="release-reload">'], 'the shell theme switch and release reload are the only script tags');
    assert.ok(!/<script/i.test(selected.replace(/<script id="theme-switch">[\s\S]*?<\/script>/, '').replace(/<script id="release-reload">[\s\S]*?<\/script>/, '')), 'the pane and the board add no script');
    const links = [...selected.matchAll(/<(\w+)\b[^>]*\bhref="\/p\/shop\/backlog\?task=[^"]*"/g)];
    for (const [, tag] of links) assert.equal(tag, 'a', 'each title link is an <a href>, so it is keyboard reachable');
  });

  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('selected task: a checked criterion shows its checked mark beside an open one', async () => {
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [] };
  const show = { id: 'DH-1', sections: { description: 'D', scope: 'S', acceptance: [{ checked: true, text: 'Done-Marker' }, { checked: false, text: 'Open-Marker' }] } };
  const read = async (_, args) => (args[0] === 'list' ? { tasks: [{ id: 'DH-1', title: 'Task 1', stage: 'DONE' }] } : show);
  const body = await BACKLOG_VIEW.route({ project, parts: ['p', 'shop', 'backlog'], query: new URLSearchParams('task=DH-1'), ctx: { now: 0 }, read });
  assert.match(paneOf(body), /<ul class="criteria"><li class="done">&#9745; Done-Marker<\/li><li class="">&#9744; Open-Marker<\/li><\/ul>/);
});
