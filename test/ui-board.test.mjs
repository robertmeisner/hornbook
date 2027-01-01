// DH-1261: the stage board of hb ui, the Tasks view's default layout since DH-1440. One fixture project is served over
// loopback for the route, the column order,
// the real time in the stage, the Needs you column, the nav, Help and the style; card content, escaping, the Done cap and
// the bounded reads are asserted on the pure boardView with a fake task read and a fixed clock.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import test from 'node:test';
import { makeReady, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { bigLedger, boxFor, install, optionsFor, output, outsideDetails, pageUrl, readAt, readyUrl, startUi } from './ui-page-helpers.mjs';
import { age } from '../src/ui-backlog.mjs';
import { BOARD_STYLE, boardView, runsByTask } from '../src/ui-board.mjs';
import { escapeHtml } from '../src/ui-components.mjs';
import { CREDITS } from '../src/ui-photos.mjs';
import { splitWaiting } from '../src/ui-project.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';
import { TEST_TMP } from './temp-root.mjs';

// DH-1314: the brand logo and page icon are the only embedded image; the asset checks read the page without them.
const withoutBrand = (html) => html.replace(/<img class="brand-mark" src="data:image\/png;base64,[A-Za-z0-9+/]+=*" alt=""[^>]*>|<link rel="icon" type="image\/png" href="data:image\/png;base64,[A-Za-z0-9+/]+=*">/g, '');

const DAY = 86400000;
const ORDER = ['needs-you', 'with-agents', 'IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];

// Sets one material open question on a task and saves it, so the task waits for a person.
function ask(project, id, text) {
  const file = taskPath(project, id);
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  fs.writeFileSync(file, `${raw.trimEnd()}\n\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] ${text}\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
  task(project, ['save', id, '--json'], { as: 'claude:coord' });
}

// DH-1 and DH-3 REFINING (DH-3 waiting on a decision), DH-2 READY, DH-4 an IDEA.
const boardFixture = () => snapshot('ui-board', () => {
  const p = setup(3);
  makeReady(p.project, 'DH-2');
  ask(p.project, 'DH-3', 'material: owner: Pick <b>one</b>?');
  task(p.project, ['new', 'Idea task'], { as: 'claude:coord' });
  return p;
});

// Each column of a Board body: its data-stage, heading, count badge, the inner HTML of its card list and whether it is
// the column a narrow window shows (DH-1480).
const columns = (body) => [...body.matchAll(/<section class="stage-col( shown)?" data-stage="([^"]+)" id="stage-\2"[^>]*><h2>(?:<span class="stage-name" title="\2">)?([^<]*)(?:<span class="sr-only"> \(\2\)<\/span><\/span>)? <span class="badge">(\d+)(?: tasks?)?<\/span><\/h2><ul class="stage-cards">([\s\S]*?)<\/ul><\/section>/g)]
  .map(([, shown, stage, label, count, cards]) => ({ stage, label, count: Number(count), cards, shown: Boolean(shown), ids: [...cards.matchAll(/class="task-link" href="[^"]*">([^<]+)<\/a>/g)].map((m) => m[1]) }));

test('GET /p/<key>/tasks shows the stage columns in order, each task in its stage, Needs you first, each age the time in its stage', async (t) => {
  const box = boxFor('board');
  const p = boardFixture();
  const dir = install(p, { name: 'shop' });
  const approved = task(p.project, ['history', 'DH-2', '--json']).history.findLast((r) => r.type === 'po-decision').at;
  // Three days and half an hour after DH-2 was approved, so its card in READY reads 3d.
  const now = Date.parse(approved) + 3 * DAY + 1800000;
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, extra: { now: () => new Date(now) } }));
  // DH-1578: Needs you comes from the start report, which Tasks does not wait for.
  const url = await readyUrl(out);
  const body = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  const cols = columns(body);
  assert.deepEqual(cols.map((c) => c.stage), ORDER, 'one column per stage, Needs you first');
  assert.deepEqual(cols.map((c) => c.label), ['Needs you', 'With agents', 'Idea', 'Refinement', 'Ready', 'Build', 'Review', 'Waiting to land', 'To accept', 'Done']);
  const at = Object.fromEntries(cols.map((c) => [c.stage, c]));
  assert.deepEqual(at.IDEA.ids, ['DH-4']);
  assert.deepEqual(at.REFINING.ids, ['DH-1', 'DH-3']);
  assert.deepEqual(at.READY.ids, ['DH-2']);
  for (const c of cols) assert.equal(c.count, ['needs-you', 'with-agents'].includes(c.stage) ? c.cards.split('<li').length - 1 : c.ids.length, `the ${c.stage} count`);
  assert.deepEqual(at['needs-you'].ids, ['DH-3'], 'the waiting task is in Needs you');
  assert.ok(at['needs-you'].cards.includes('href="/p/shop/tasks?task=DH-3&amp;layout=board"'), 'with its id link, which selects it (DH-1441)');
  assert.match(at['needs-you'].cards, /<a class="card-title" href="[^"]*" tabindex="-1">Task 3<\/a><span class="card-wait">waits on human:robert for a decision: Pick &lt;b&gt;one&lt;\/b&gt;\?<\/span>/, 'its title, then one sentence naming whom it waits on, escaped (DH-1840)');
  assert.deepEqual(at['with-agents'].ids, [], 'nothing waits on an agent');
  for (const agentText of ['backlog/tasks/', 'hb task save']) assert.ok(!body.includes(agentText), `the Board has no "${agentText}"`);
  assert.match(at.READY.cards, /href="\/p\/shop\/tasks\?task=DH-2&amp;layout=board">DH-2<\/a><span class="age">3d<\/span>/, 'the age counts from the approval that opened READY (DH-2879)');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('the nav links Tasks and no Board or Backlog, Help describes the board, and the page style lays the board out compactly', async (t) => {
  const box = boxFor('board-shell');
  const dir = install(boardFixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const first = await fetch(url, { redirect: 'manual' });
  assert.equal(first.headers.get('location'), '/p/shop/live', 'the page opens on Live (DH-3004)');
  const board = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  const nav = /<nav class="sections"[^>]*>([\s\S]*?)<\/nav>/.exec(board)[1];
  assert.match(nav, /<a class="section-link on" href="\/p\/shop\/tasks"><svg[\s\S]*?<\/svg> Tasks<\/a>/, 'the nav links Tasks, current');
  assert.ok(!/<\/svg> (?:Board|Backlog)<\/a>/.test(nav), 'the nav has no Board or Backlog entry');
  const help = await readAt(new URL('/p/shop/help', url).toString());
  assert.match(help, /<strong>Tasks<\/strong> opens on Links[^]*?the switch above it opens the stage board[^]*?The board shows every task as a compact card in a column for its stage/, 'Help describes the board');
  // One self-contained document: every address is local, and nothing is loaded from outside. DH-1858: Help's Photos part
  // links each photo's page, its photographer and the licence, which are links a person follows, not loads. DH-1859: the
  // view's photo is one of the files credits.json names, served by hb ui itself.
  // DH-2381: besides the photo credits, the one outside address is Hornbook's GitHub home, the package's repository field.
  const { repository } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const credits = new Set([CREDITS.licenceUrl, ...CREDITS.files.flatMap((f) => [f.photo, f.profile]), repository]);
  for (const page of [board, help].map(withoutBrand)) {
    assert.equal((page.match(/<html/g) ?? []).length, 1);
    assert.ok(!/<link\b|<script\b[^>]*\ssrc=|@import|url\(/i.test(page), 'no outside asset');
    for (const [, src] of page.matchAll(/<img\b[^>]*\ssrc="([^"]*)"/g)) assert.ok(CREDITS.files.some((f) => `/hb-ui/photo/${f.file}` === src), `a photo credits.json names: ${src}`);
    for (const [, attr, href] of page.matchAll(/(href|src)="([^"]*)"/g)) if (!(attr === 'href' && credits.has(href))) assert.match(href, /^(?:\/|#stage-|http:\/\/127\.0\.0\.1:\d+\/$)/, href);
  }
  const css = board.slice(board.indexOf('<style>'), board.indexOf('</style>'));
  assert.match(css, /\.stage-board\{display:flex;flex-wrap:nowrap;/, 'the columns sit in one row');
  assert.match(css, /\.stage-scroll\{[^}]*min-width:0;[^}]*overflow-x:auto/, 'which scrolls sideways in its own box (DH-1480)');
  assert.match(css, /\.stage-col\{flex:0 0 250px;width:250px;/, 'each column is 250 pixels wide');
  assert.match(css, /\.stage-card \.card-title\{[^}]*-webkit-line-clamp:2;line-clamp:2;overflow:hidden\}/, 'a card title shows at most two lines');
  assert.ok(!/\.(?:board|stage|card)\{/.test(BOARD_STYLE), 'the board style does not restyle the shared card classes');
  const cards = columns(board).flatMap((c) => c.cards.split('</li>')).join('');
  assert.ok(!cards.includes('Do DH-1.'), 'a card carries no description text');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// A fake pinned task read that counts its calls, and a fixed clock.
const NOW = Date.parse('2026-12-01T12:00:00Z');
function fake(tasks, needsYou = [], ledger = 'abc123', agentQueue = []) {
  const calls = { read: [] };
  const deps = {
    esc: escapeHtml, now: NOW,
    read: (args) => { calls.read.push(args); return { tasks }; },
  };
  const project = { key: 'shop', name: 'shop', ledger, needsYou, agentQueue };
  return { calls, body: (opts = {}) => boardView(project, { ...deps, ...opts }) };
}

// DH-1318: a report's waiting items: one flagless (an older task script), one waiting on a person, two on an agent.
const WAITING = [{ id: 'DH-1', outcome: 'Acceptance', result: 'One' },
  { id: 'DH-2', outcome: 'PO approval', result: 'Two', waitsOn: 'human:robert', person: true, since: '2026-12-01T09:30:00Z' },
  { id: 'DH-3', outcome: 'Decision', result: 'Pick one — write the decision on the question\'s line', waitsOn: 'claude:coord', person: false, since: '2026-11-28T08:00:00Z' },
  { id: 'DH-4', outcome: 'PO approval', result: 'Four', waitsOn: 'claude:coord', person: false, since: '2026-12-01T11:55:00Z' }];

test('Needs you holds the person items and a With agents column the agent items, each naming whom it waits on', () => {
  // DH-2879: a waiting card's age is its task's time in the stage, as in every column, not how long the item has waited.
  const since = [undefined, '2026-12-01T10:00:00Z', '2026-11-28T08:00:00Z', '2026-12-01T11:55:00Z'];
  const tasks = WAITING.map((w, i) => ({ id: w.id, title: w.result, stage: 'REFINING', stageSince: since[i], ordinal: i + 1 }));
  const { needsYou, agentQueue } = splitWaiting(WAITING.map((w) => ({ ...w, since: '2026-11-01T00:00:00Z' })));
  const cols = columns(fake(tasks, needsYou, 'abc123', agentQueue).body());
  assert.deepEqual(cols.slice(0, 2).map((c) => [c.stage, c.label, c.count, c.ids]), [['needs-you', 'Needs you', 2, ['DH-1', 'DH-2']], ['with-agents', 'With agents', 2, ['DH-3', 'DH-4']]]);
  assert.ok(cols[0].cards.includes('<span class="age">2h</span></div><a class="card-title" href="/p/shop/task/DH-2" tabindex="-1">Two</a><span class="card-wait">waits on human:robert for PO approval</span>'), 'a person card names whom it waits on, with its age');
  assert.ok(cols[1].cards.includes('<span class="age">3d</span></div><a class="card-title" href="/p/shop/task/DH-3" tabindex="-1">Pick one — write the decision on the question&#39;s line</a><span class="card-wait">waits on claude:coord for a decision: Pick one</span>'), 'an agent card names the agent');
  assert.ok(cols[1].cards.includes('<span class="age">5m</span>'));
  assert.equal(cols[0].cards.split('class="age"').length, 2, 'a task whose stage has no recorded start shows no age');
  assert.deepEqual(cols.find((c) => c.stage === 'REFINING').ids, ['DH-1', 'DH-2', 'DH-3', 'DH-4'], 'every task stays in its stage column');
});

test('a card shows the id link, its age, the escaped title as a link and what comes next, and no cost', () => {
  const tasks = [{ id: 'DH-7', title: 'Fix <script>alert(1)</script> & co', stage: 'IMPLEMENTING', claimant: 'codex:<w1>', stageSince: '2026-11-28T09:00:00.000Z', ordinal: 7 }];
  const { body } = fake(tasks);
  const card = columns(body()).find((c) => c.stage === 'IMPLEMENTING').cards;
  assert.equal(card, '<li class="stage-card" data-key="IMPLEMENTING:DH-7"><div class="stage-card-head"><a class="task-link" href="/p/shop/task/DH-7">DH-7</a><span class="age">3d</span></div><a class="card-title" href="/p/shop/task/DH-7" tabindex="-1">Fix &lt;script&gt;alert(1)&lt;/script&gt; &amp; co</a><span class="card-wait">being built by codex:&lt;w1&gt;</span></li>');
  assert.ok(!/cost|\$\d|USD/i.test(body()), 'no cost element');
});

test('an age reads days, hours or minutes from the ledger date forms, and none for a missing or later date', () => {
  assert.equal(age('2026-11-28', NOW), '3d', 'a date-only value counts from UTC midnight');
  assert.equal(age('2026-12-01 09:30', NOW), '2h');
  assert.equal(age('2026-12-01 11:55', NOW), '5m');
  for (const v of [undefined, '', 'soon', '2026-12-02 00:00']) assert.equal(age(v, NOW), null, String(v));
});

test('Needs you comes first with one card per waiting item, its id link and reason, and the task stays in its stage', () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'ACCEPTANCE', ordinal: 1 }, { id: 'DH-2', title: 'Two', stage: 'REFINING', ordinal: 2 }];
  const needs = [{ id: 'DH-2', outcome: 'Decision', result: "Pick <i>a</i> — write the decision on the question's line in the task file under backlog/tasks/ in the backlog checkout, tick it and run hb task save DH-2 --as the owner or PO; no new version is made" }, { id: 'DH-1', outcome: 'Acceptance', result: 'One' }];
  const cols = columns(fake(tasks, needs).body());
  assert.equal(cols[0].stage, 'needs-you');
  assert.equal(cols[0].count, 2);
  assert.equal(cols[1].stage, 'with-agents', 'With agents follows, empty');
  assert.equal(cols[1].count, 0);
  assert.deepEqual(cols[0].ids, ['DH-2', 'DH-1']);
  assert.ok(cols[0].cards.includes('>Two</a><span class="card-wait">waits for a decision from the owner or PO: Pick &lt;i&gt;a&lt;/i&gt;</span>'), 'a decision card is its title and one sentence');
  assert.ok(cols[0].cards.includes('>One</a><span class="card-wait">waits for acceptance by the owner</span>'), 'an acceptance card does not repeat its title');
  for (const agentText of ['backlog/tasks/', 'hb task save']) assert.ok(!cols[0].cards.includes(agentText), `no "${agentText}"`);
  assert.deepEqual(cols.find((c) => c.stage === 'ACCEPTANCE').ids, ['DH-1'], 'a waiting task stays in its stage column');
});

test('Done shows its newest 8 cards and links the rest with ?done=all; an open-work column folds after 8 cards', () => {
  const done = Array.from({ length: 13 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Done ${i + 1}`, stage: 'DONE', ordinal: i + 1 }));
  done.push({ id: 'DH-99', title: 'No ordinal', stage: 'DONE', ordinal: null });
  const ready = Array.from({ length: 30 }, (_, i) => ({ id: `DH-${i + 101}`, title: `Ready ${i}`, stage: 'READY', ordinal: i + 101 }));
  const shown = (c) => [...outsideDetails(c.cards).matchAll(/class="task-link" href="[^"]*">([^<]+)<\/a>/g)].map((m) => m[1]);
  const cols = columns(fake([...done, ...ready]).body());
  const col = cols.find((c) => c.stage === 'DONE');
  assert.deepEqual(col.ids, ['DH-13', 'DH-12', 'DH-11', 'DH-10', 'DH-9', 'DH-8', 'DH-7', 'DH-6'], 'only the newest 8 DONE cards are in the page');
  assert.equal(col.count, 14, 'the badge counts every DONE task');
  assert.ok(!col.cards.includes('<details'), 'no folded DONE cards in the HTML');
  assert.match(col.cards, /<a class="stage-all" href="\/p\/shop\/tasks\?done=all">Show all 14 done tasks \(6 not shown\)<\/a>/, 'a link opens the full Done list and names the 6 not shown');
  const all = columns(fake([...done, ...ready]).body({ allDone: true })).find((c) => c.stage === 'DONE');
  assert.deepEqual(shown(all), ['DH-13', 'DH-12', 'DH-11', 'DH-10', 'DH-9', 'DH-8', 'DH-7', 'DH-6']);
  assert.deepEqual(all.ids, ['DH-13', 'DH-12', 'DH-11', 'DH-10', 'DH-9', 'DH-8', 'DH-7', 'DH-6', 'DH-5', 'DH-4', 'DH-3', 'DH-2', 'DH-1', 'DH-99'], 'with ?done=all every DONE card, newest first');
  assert.match(all.cards, /<details[^>]*><summary>Show 6 more<\/summary>/, 'folded after 8 as before');
  assert.ok(!all.cards.includes('done=all'), 'no link once all are shown');
  const open = cols.find((c) => c.stage === 'READY');
  assert.equal(shown(open).length, 8, 'an open-work column folds after 8 cards');
  assert.equal(open.ids.length, 30);
  assert.match(open.cards, /<summary>Show 22 more<\/summary>/);
  assert.ok(!open.cards.includes('done=all'));
});

test('the Tasks route reads ?done=all from the query for the board: the plain address shows 8 DONE cards, ?done=all all 14', async () => {
  const tasks = Array.from({ length: 14 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Done ${i + 1}`, stage: 'DONE', ordinal: i + 1 }));
  const project = { key: 'shop', name: 'shop', ledger: 'abc123', needsYou: [], dir: TEST_TMP };
  const route = async (q) => TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(q), ctx: { now: NOW }, read: async () => ({ tasks }) });
  assert.equal(columns(await route('layout=board')).find((c) => c.stage === 'DONE').ids.length, 8);
  assert.equal(columns(await route('layout=board&done=all')).find((c) => c.stage === 'DONE').ids.length, 14);
});

test('the Board of a 1,300-task ledger with 1,000 DONE stays at or under 300,000 bytes', () => {
  const tasks = bigLedger().map((x) => ({ ...x, stageSince: '2026-11-30T12:00:00.000Z', coordinator: 'claude:coord' }));
  const body = fake(tasks).body();
  const bytes = Buffer.byteLength(body);
  assert.ok(bytes <= 300000, `the Board is ${bytes} bytes`);
});

test('the Board lead is plain, with the ledger hash only inside a toggle', () => {
  const ledger = '0123456789abcdef0123456789abcdef01234567';
  const body = fake([{ id: 'DH-1', title: 'T', stage: 'IDEA', ordinal: 1 }], [], ledger).body();
  const visible = outsideDetails(body);
  assert.ok(!visible.includes('Backlog at ledger') && !visible.includes('at ledger'), 'the lead does not name the ledger');
  assert.ok(!visible.includes(ledger.slice(0, 12)), 'no 12-character ledger hash outside a toggle');
  assert.ok(body.includes(ledger.slice(0, 12)), 'the hash is inside a toggle');
});

test('the board makes one task read for 3 or 30 tasks, which carries their ages', () => {
  for (const n of [3, 30]) {
    const tasks = Array.from({ length: n }, (_, i) => ({ id: `DH-${i + 1}`, title: `T${i}`, stage: 'READY', stageSince: '2026-11-30T12:00:00.000Z', ordinal: i + 1 }));
    const { calls, body } = fake(tasks);
    assert.equal((body().match(/class="age">1d</g) ?? []).length, n);
    assert.deepEqual(calls.read, [['list', '--ref', 'abc123', '--no-fetch']], `one pinned task read for ${n} tasks`);
  }
});

// DH-2879 criterion 6: the age is the time in the present stage in every column, and none where no receipt shows it.
test('DH-2879: every column shows the same age, the time in the present stage, and none for a parent or an older release', () => {
  const stages = ORDER.slice(2);
  const tasks = stages.map((stage, i) => ({ id: `DH-${i + 1}`, title: `In ${stage}`, stage, created_date: '2026-01-01 00:00', stageSince: '2026-11-29T12:00:00.000Z', ordinal: i + 1 }));
  tasks.push({ id: 'DH-21', title: 'Parent', stage: 'READY', stageSince: null, children: ['DH-1'], ordinal: 21 }, { id: 'DH-22', title: 'Older release', stage: 'READY', ordinal: 22 });
  const waiting = [{ id: 'DH-2', outcome: 'PO approval', result: 'In REFINING', waitsOn: 'human:robert', since: '2026-12-01T11:00:00Z' }];
  const body = fake(tasks, waiting, 'abc123', [{ ...waiting[0], id: 'DH-3', waitsOn: 'claude:coord' }]).body({ live: new Map([['DH-4', run('build-run-4', 'hornbook-task', 'implement')]]) });
  const ages = columns(body).map((c) => [c.stage, [...c.cards.matchAll(/class="age">([^<]*)</g)].map((m) => m[1])]);
  assert.deepEqual(ages, ['needs-you', 'running-now', 'with-agents', ...stages].map((stage) => [stage, ['2d']]), 'one form in every column');
});

// DH-2879 criterion 1: what comes next and who does it, on every open task's card; a paused one says since when and why.
test('DH-2879: an open task\'s card says what comes next and who does it, a paused one since when and why', () => {
  const reason = `The shop is closed. ${'We go on later. '.repeat(12)}Reason-End`;
  const tasks = [{ id: 'DH-1', title: 'Ready', stage: 'READY', coordinator: 'claude:coord', dependencies: ['DH-2'], ordinal: 1 },
    { id: 'DH-2', title: 'Built', stage: 'IMPLEMENTING', claimant: 'codex:w2', coordinator: 'claude:coord', ordinal: 2 },
    { id: 'DH-3', title: 'Paused', stage: 'REVIEW', condition: 'PAUSED', claimant: 'codex:w2', paused: { at: '2026-12-01T09:00:00Z', reason }, ordinal: 3 },
    { id: 'DH-4', title: 'Approve me', stage: 'REFINING', ordinal: 4 }, { id: 'DH-5', title: 'Finished', stage: 'DONE', claimant: 'codex:w2', ordinal: 5 }];
  const body = fake(tasks, [{ id: 'DH-4', outcome: 'PO approval', result: 'Approve me', waitsOn: 'human:robert' }]).body();
  const next = (id) => /<span class="card-wait">([^<]*)<\/span>/.exec(columns(body).slice(2).flatMap((c) => c.cards.split('</li>')).find((c) => c.includes(`>${id}</a>`)))?.[1] ?? null;
  assert.equal(next('DH-1'), 'waits for DH-2 to land');
  assert.equal(next('DH-2'), 'being built by codex:w2');
  assert.match(next('DH-3'), /^paused 3 h ago: The shop is closed\. We go on later\..*…$/, 'the pause, as much of its reason as fits');
  assert.equal(next('DH-4'), 'waits on human:robert for PO approval');
  assert.equal(next('DH-5'), null, 'nothing comes next for a finished task');
  assert.ok(!body.includes('Reason-End') && !body.includes('PAUSED'), 'a card cuts the reason and says once that it is paused');
});

// DH-2879 criterion 6: the title is the card's large target; the keyboard already stops at the id beside it.
test('DH-2879: the whole title of a card opens the task, in a waiting, a running and a stage column', () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'IMPLEMENTING', ordinal: 1 }];
  const body = fake(tasks, [{ id: 'DH-1', outcome: 'Decision', result: 'Pick' }]).body({ live: new Map([['DH-1', run('build-run-1', 'hornbook-task', 'implement')]]), href: (id) => `/p/shop/tasks?task=${id}&layout=board` });
  for (const stage of ['needs-you', 'running-now', 'IMPLEMENTING']) {
    assert.match(columns(body).find((c) => c.stage === stage).cards, /<a class="card-title" href="\/p\/shop\/tasks\?task=DH-1&amp;layout=board" tabindex="-1">One<\/a>/, stage);
  }
});

// DH-2879: a card scrolled past the column heads shows no strip above them: the scroll box has no top padding of its own.
test('DH-2879: the column heads stick at the very top of the stage box, with no strip of cards above them', () => {
  const box = /(?:^|\n)\.stage-scroll\{([^}]*)\}/.exec(WIDE_STYLE)[1];
  assert.match(box, /(?:^|;)padding:0 10px 10px(?:;|$)/, 'no top padding on the box that scrolls');
  assert.match(WIDE_STYLE, /(?:^|\n)\.stage-board\{[^}]*padding-top:10px[;}]/, 'the space moves inside, where it scrolls away');
});

// DH-1480 criterion 2: beside an open pane the stage row sits in one bordered box that scrolls sideways; DH-1846 moved
// its "Scroll sideways for more stages" hint into the manual.
test('with a pane open the stage row sits in one scroll box with no hint, and the style lets the box scroll', async () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'IDEA', ordinal: 1 }, { id: 'DH-2', title: 'Two', stage: 'READY', ordinal: 2 }];
  const project = { key: 'shop', name: 'shop', ledger: 'abc123', needsYou: [], dir: TEST_TMP };
  const body = await TASKS_VIEW.route({ project, parts: ['p', 'shop', 'task', 'DH-2'], query: new URLSearchParams('layout=board'), ctx: { now: NOW },
    read: async (_, args) => (args[0] === 'list' ? { tasks } : args[0] === 'show' ? { id: args[1], meta: { title: 'Two' } } : {}) });
  assert.ok(body.includes('<article class="task-pane">'), 'the pane is open');
  assert.equal(body.split('class="stage-scroll"').length, 2, 'one scroll box');
  const box = /<div class="stage-scroll"[^>]*>([\s\S]*)<\/div>\n<article class="task-pane">/.exec(body)?.[1] ?? '';
  assert.ok(!box.includes('Scroll sideways for more stages') && !box.includes('stage-hint'), 'the box carries no hint; the manual says it');
  assert.match(box, /<div class="stage-board[^"]*">(?:<section class="stage-col[^"]*" data-stage="[^"]+"[^>]*>[\s\S]*?<\/section>){9}<\/div><\/div><\/div>$/, 'and holds the whole stage row, an empty Needs you drawing no column (DH-1840)');
  assert.match(TASKS_VIEW.style, /\.stage-scroll\{[^}]*min-width:0;[^}]*overflow-x:auto/, 'the page style lets the box shrink and scroll sideways');
});

// The board style a window wider than 760 px reads: every `@media (max-width:760px)` block removed.
const WIDE_STYLE = BOARD_STYLE.replace(/@media \(max-width:760px\)\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
// The stage chips as { stage, href, current }, in order.
const chips = (body) => [...(/<nav class="stage-tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(body)?.[1] ?? '').matchAll(/<a href="([^"]*)" data-stage="([^"]+)"( aria-current="true")?>/g)]
  .map(([, href, stage, current]) => ({ stage, href, current: Boolean(current) }));

// DH-1750 criterion 1: every chip links its column's id, one chip per column, in column order.
test('every stage chip links #stage-<stage>, the id of its column, one chip per column', () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'IDEA', ordinal: 1 }, { id: 'DH-2', title: 'Two', stage: 'VERIFY', ordinal: 2 }];
  const body = fake(tasks, [{ id: 'DH-1', outcome: 'Decision', result: 'Pick' }]).body();
  const ids = [...body.matchAll(/<section class="stage-col[^"]*" data-stage="([^"]+)" id="([^"]+)"[^>]*>/g)].map(([, stage, id]) => [stage, id]);
  assert.deepEqual(ids.map(([stage]) => stage), ORDER, 'every column is there');
  assert.deepEqual(ids.map(([stage, id]) => id), ORDER.map((s) => `stage-${s}`), 'each column has the id stage-<stage>');
  assert.deepEqual(chips(body).map((c) => [c.stage, c.href]), ids.map(([stage, id]) => [stage, `#${id}`]), 'one chip per column, linking its id');
  assert.match(body, /<a href="#stage-needs-you" data-stage="needs-you" aria-current="true">Needs you 1<\/a>/, 'a chip names its stage and count');
});

// DH-1750 criterion 2 (the wide window's chips) is in test/ui-responsive.test.mjs; criterion 3: the headers stay in view.
test('on a wide window the stage box has a bounded height and each column header sticks at its top', () => {
  assert.match(WIDE_STYLE, /(?:^|\n)\.stage-scroll\{[^}]*max-height:[^;}]+[;}]/, 'the stage box has a max-height');
  assert.match(WIDE_STYLE, /(?:^|\n)\.stage-scroll\{[^}]*overflow-y:auto[;}]/, 'and scrolls inside itself');
  assert.match(WIDE_STYLE, /(?:^|\n)\.stage-col h2\{[^}]*position:sticky;top:0[;}]/, 'each column header is sticky at the top');
  // The page's sticky top bar shares the headers' z-index; the box's own stacking context keeps the headers under it.
  assert.match(WIDE_STYLE, /(?:^|\n)\.stage-scroll\{[^}]*isolation:isolate[;}]/, 'the stage box stacks its headers under the top bar');
});

// DH-1480 and DH-1750 criterion 4: below 760 px the board opens on the selected task's stage, else Needs you, else With
// agents, else VERIFY, else the first stage holding a task; only that chip is marked current.
test('the narrow board starts on the selected task stage, else Needs you, With agents, VERIFY, then the first stage that holds a task', () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'IDEA', ordinal: 1 }, { id: 'DH-2', title: 'Two', stage: 'READY', ordinal: 2 }];
  const start = (body) => ({
    current: chips(body).filter((c) => c.current).map((c) => c.stage),
    shown: columns(body).filter((c) => c.shown).map((c) => c.stage),
    picked: /<div class="stage-board picked">/.test(body),
  });
  const needs = [{ id: 'DH-1', outcome: 'Decision', result: 'Pick' }];
  const agents = [{ id: 'DH-3', outcome: 'PO approval', result: 'Three', waitsOn: 'claude:coord', person: false }];
  const urgent = [{ id: 'DH-3', title: 'Three', stage: 'IDEA', ordinal: 3 }, { id: 'DH-4', title: 'Four', stage: 'VERIFY', ordinal: 4 }];
  assert.deepEqual(start(fake(tasks, needs).body({ selected: 'DH-2' })), { current: ['READY'], shown: ['READY'], picked: true }, 'the selected READY task, not Needs you');
  assert.deepEqual(start(fake(tasks, needs, 'abc123', agents).body()), { current: ['needs-you'], shown: ['needs-you'], picked: true }, 'Needs you when it holds an item');
  assert.deepEqual(start(fake(urgent, [], 'abc123', agents).body()), { current: ['with-agents'], shown: ['with-agents'], picked: true }, 'no Needs you item: With agents when it holds one');
  assert.deepEqual(start(fake(urgent).body()), { current: ['VERIFY'], shown: ['VERIFY'], picked: true }, 'nothing waits: VERIFY when it holds a task');
  assert.deepEqual(start(fake(tasks.slice(1)).body()), { current: ['READY'], shown: ['READY'], picked: true }, 'else the first stage holding a task');
});

// DH-1685: a task's run in progress, as Archon's run list gives it (ctx.ownRuns), started 3 min 05 s before NOW.
const STARTED = new Date(NOW - 185000).toISOString();
const run = (id, workflow, step, extra = {}) => ({ id, status: 'running', workflow_name: workflow, current_step_name: step, started_at: STARTED, ...extra });
// DH-1982: a task's stage-column card, past the Running now column that leads with the same task.
const cardOf = (body, id) => columns(body).filter((c) => c.stage !== 'running-now').flatMap((c) => c.cards.split('</li>')).find((c) => c.includes(`>${id}</a>`));

test('a task whose build is running shows building · implement with a pulsing dot and a counting clock, linked to the run', () => {
  const tasks = [{ id: 'DH-7', title: 'Build me', stage: 'IMPLEMENTING', ordinal: 7 }, { id: 'DH-8', title: 'Idle', stage: 'READY', ordinal: 8 }];
  const live = new Map([['DH-7', run('a1b2c3d4-run', 'hornbook-task', 'implement')]]);
  const body = fake(tasks).body({ live });
  assert.ok(cardOf(body, 'DH-7').includes(`<a class="card-live" href="/p/shop/workflows/run/a1b2c3d4-run" title="Run a1b2c3d4-run"><span class="live-dot" aria-hidden="true"></span>building · implement <time class="ticking" datetime="${STARTED}">3 min 05 s</time></a>`), cardOf(body, 'DH-7'));
  assert.ok(!cardOf(body, 'DH-8').includes('card-live'), 'a task with no run shows no live line');
  assert.match(BOARD_STYLE, /\.stage-card \.card-live\{/, 'the board styles the live line');
});

test('a task being refined reads refining, as Running now does, with no grooming on the page; another workflow shows its name, a paused run has no pulsing dot, and a task with no run no live line', () => {
  const tasks = ['DH-1', 'DH-2', 'DH-3', 'DH-4'].map((id, i) => ({ id, title: id, stage: 'REFINING', ordinal: i + 1 }));
  const live = new Map([['DH-1', run('groom-run-1', 'hornbook-groom', 'draft')], ['DH-2', run('integ-run-2', 'hornbook-integrate', 'merge')],
    ['DH-3', run('build-run-3', 'hornbook-task', 'implement', { status: 'paused' })]]);
  const body = fake(tasks).body({ live });
  assert.match(cardOf(body, 'DH-1'), /<span class="live-dot" aria-hidden="true"><\/span>refining · draft <time class="ticking"/);
  assert.ok(!body.includes('grooming'), 'one word names the refinement on the whole page');
  assert.match(cardOf(body, 'DH-2'), /<span class="live-dot" aria-hidden="true"><\/span>hornbook-integrate · merge <time class="ticking"/);
  assert.match(cardOf(body, 'DH-3'), /title="Run build-run-3">building · paused <time class="ticking"/, 'a paused run says so, with no pulsing dot');
  assert.ok(!cardOf(body, 'DH-4').includes('card-live'), 'a task with no run shows no live line');
  assert.ok(!fake(tasks).body().includes('card-live'), 'no runs, no live lines');
});

test('cards waiting for a person carry the attention highlight; agent and stage cards do not', () => {
  const tasks = WAITING.map((w, i) => ({ id: w.id, title: w.result, stage: 'REFINING', ordinal: i + 1 }));
  const { needsYou, agentQueue } = splitWaiting(WAITING);
  const body = fake(tasks, needsYou, 'abc123', agentQueue).body();
  const needs = columns(body).find((c) => c.stage === 'needs-you');
  assert.equal((needs.cards.match(/<li class="stage-card"[^>]*>/g) ?? []).length, 2, 'the Needs you cards');
  // The highlight is the shared one-off flash (DH-1682), drawn only on the cards of the Needs you column.
  const flashed = BOARD_STYLE.split('}').filter((rule) => rule.includes('animation:hb-attention')).map((rule) => rule.split('{').at(-2).trim());
  assert.deepEqual(flashed, ['.stage-col[data-stage=needs-you] .stage-card'], 'every Needs you card, and no other card');
  assert.match(BOARD_STYLE, /@media \(prefers-reduced-motion: reduce\)\{\.stage-col\[data-stage=needs-you\] \.stage-card\{animation:none\}/, 'none with reduced motion');
});

test('the Tasks route reads the runs in progress, finds each run’s task by its journal row or message, and a list reads them with or without a pane', async () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'REFINING', ordinal: 1 }, { id: 'DH-2', title: 'Two', stage: 'IMPLEMENTING', ordinal: 2 }];
  const project = { key: 'shop', name: 'shop', ledger: 'abc123', needsYou: [], dir: TEST_TMP };
  let asked = 0;
  const ownRuns = async () => { asked += 1; return { runs: [run('newest-run-2', 'hornbook-task', 'implement', { user_message: 'Backlog task DH-2 (version 1): Two' }), run('older-run-22', 'hornbook-groom', 'draft', { user_message: 'Backlog task DH-2 (version 0): Two' })] }; };
  const route = (q, runs = ownRuns, loading = false) => TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(q), ctx: { now: NOW, ownRuns: runs, loading }, read: async () => ({ tasks }) });
  const body = await route('layout=board');
  assert.match(cardOf(body, 'DH-2'), /href="\/p\/shop\/workflows\/run\/newest-run-2"[^>]*><span class="live-dot" aria-hidden="true"><\/span>building · implement/, 'the newest run of the task');
  assert.ok(!cardOf(body, 'DH-1').includes('card-live'));
  assert.ok(!(await route('layout=board', async () => ({ error: 'list failed' }))).includes('card-live'), 'an unreadable list leaves the cards plain');
  asked = 0;
  await route('layout=list');
  assert.equal(asked, 1, 'a list with no pane reads them for its Running now group (DH-1982)');
  await route('layout=list&task=DH-2');
  assert.equal(asked, 2, 'a list with a pane reads them for its live line (DH-1841)');
  asked = 0;
  await route('layout=list&links=1');
  assert.equal(asked, 1, 'the Links layout reads them once for its run states (DH-2371)');
  asked = 0;
  await route('layout=board', ownRuns, true);
  assert.equal(asked, 0, 'while the start report runs (the warm reads of every project), the board reads no runs');
  const journal = { launches: new Map([['r-1', { task: 'DH-1' }]]) };
  assert.deepEqual([...runsByTask([{ id: 'r-1', user_message: 'Backlog task DH-2 (x)' }, { id: 'r-2', user_message: 'other' }], journal).keys()], ['DH-1'], 'the journal row wins over the message, and a run with no task is left out');
});

// DH-2879 changed DH-1840's claimant pill: the next line names who builds the task, once; a condition other than a pause
// keeps its tag, and a DONE card names no claimant.
test('a card names its claimant once, in the line that says who acts, keeps its condition tag, and names none on a DONE card', () => {
  const tasks = [{ id: 'DH-1', title: 'Own', stage: 'IMPLEMENTING', claimant: 'claude:coord', coordinator: 'claude:coord', condition: 'blocked', ordinal: 1 },
    { id: 'DH-2', title: 'Other', stage: 'IMPLEMENTING', claimant: 'codex:w2', coordinator: 'claude:coord', ordinal: 2 },
    { id: 'DH-3', title: 'Done', stage: 'DONE', claimant: 'codex:w3', coordinator: 'claude:coord', ordinal: 3 }];
  const body = fake(tasks).body();
  assert.ok(!body.includes('claimed by'), 'no claimant pill beside the line');
  assert.ok(cardOf(body, 'DH-1').includes('<span class="card-tag">blocked</span>'), 'a condition keeps its tag');
  assert.equal(cardOf(body, 'DH-2').split('codex:w2').length, 2, 'the claimant is named once');
  assert.ok(!cardOf(body, 'DH-3').includes('codex:w3'), 'a DONE card names no claimant');
});

// DH-1840 criterion 3: a waiting card leads with its task's title; whom it waits on follows on a muted line that does not
// repeat the title, while a decision keeps its question.
test('a waiting card leads with its title, then a muted line naming whom it waits on without repeating the title', () => {
  const tasks = [{ id: 'DH-1', title: 'Approve me', stage: 'REFINING', ordinal: 1 }, { id: 'DH-2', title: 'Decide me', stage: 'REFINING', ordinal: 2 }];
  const needs = [{ id: 'DH-1', outcome: 'PO approval', result: 'Approve me', waitsOn: 'human:robert', person: true },
    { id: 'DH-2', outcome: 'Decision', result: 'Which layout? — write the decision on the question\'s line', waitsOn: 'human:robert', person: true },
    { id: 'DH-9', outcome: 'Decision', result: 'Unlisted?', waitsOn: 'human:robert', person: true }];
  const body = fake(tasks, needs).body();
  const card = (id) => /<li class="stage-card"[^>]*>[\s\S]*?<\/div>([\s\S]*?)<\/li>/.exec(columns(body)[0].cards.split('</li>').find((c) => c.includes(`>${id}</a>`)) + '</li>')[1];
  assert.equal(card('DH-1'), '<a class="card-title" href="/p/shop/task/DH-1" tabindex="-1">Approve me</a><span class="card-wait">waits on human:robert for PO approval</span>', 'the title first, and the PO approval line without it');
  assert.equal(card('DH-2'), '<a class="card-title" href="/p/shop/task/DH-2" tabindex="-1">Decide me</a><span class="card-wait">waits on human:robert for a decision: Which layout?</span>', 'the decision line ends with its question');
  assert.equal(card('DH-9'), '<a class="card-title" href="/p/shop/task/DH-9" tabindex="-1">Unlisted?</a><span class="card-wait">waits on human:robert for a decision</span>', 'a task the list lacks leads with the item text');
  assert.match(BOARD_STYLE, /\.stage-card \.card-wait\{[^}]*color:var\(--muted\)/, 'the waits-on line is muted');
});

// DH-1840 criterion 4: with the start report read and nothing in Needs you, one muted line in place of the column, and no
// fade at the board's right edge.
test('an empty Needs you is one muted line inside the live board, with no column or chip, and the board has no fade', () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'IDEA', ordinal: 1 }];
  const body = fake(tasks).body();
  assert.ok(!columns(body).some((c) => c.stage === 'needs-you'), 'no Needs you column');
  assert.ok(!chips(body).some((c) => c.stage === 'needs-you'), 'no Needs you chip');
  assert.deepEqual(columns(body).slice(0, 2).map((c) => c.stage), ['with-agents', 'IDEA'], 'an empty With agents keeps its column');
  const region = /<div data-live="board">([\s\S]*?)<div class="stage-board/.exec(body)?.[1] ?? '';
  assert.equal((body.match(/Nothing needs you/g) ?? []).length, 1, 'one line');
  assert.match(region, /<p class="muted stage-calm">Nothing needs you<\/p>/, 'muted, inside the live-updated region');
  const loading = fake(tasks).body({ loading: true });
  assert.ok(!loading.includes('Nothing needs you') && loading.includes('board-loading'), 'while the report loads, the loading line stays');
  assert.ok(!fake(tasks, [{ id: 'DH-1', outcome: 'Decision', result: 'Pick' }]).body().includes('Nothing needs you'), 'no line when something needs you');
  assert.ok(!BOARD_STYLE.includes('.stage-board::after'), 'no right-edge fade');
});
