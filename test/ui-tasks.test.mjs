// DH-1262: the read-only Tasks view of hb ui: the project's tasks as a list grouped by stage, each row with its stable
// id link, title, stage chip and a waiting reason cut to 100 characters, beside the chosen task's detail pane. Two
// fixture projects are served once over loopback: shop (a detail task with a long material question, a claimed task, a
// READY task and one waiting for PO approval) and calm (nothing waits for a person).
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { makeReady, refine, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { bigLedger, boxFor, install, optionsFor, output, outsideDetails, pageUrl, readAt, startUi } from './ui-page-helpers.mjs';
import { splitWaiting } from '../src/ui-project.mjs';
import { TASKS_VIEW, tasksView } from '../src/ui-tasks.mjs';

const QUESTION = `Long-Question-Start ${'which of the two layouts should the owner pick for the list and the pane '.repeat(3)}Long-Question-End`;

// Markdown in the detail task's text: a code span, a checked list line and raw HTML (DH-1288, DH-1378).
const DESCRIPTION = 'Detail-Description-Marker uses `code-span-marker` here.\n\n- [x] Checked-Item-Marker\n\n<img src=x onerror=1>\n\n<iframe src=x onload=1>';

// Sets one material open question on a task and saves it, so the task waits for a person.
function ask(project, id, text) {
  const file = taskPath(project, id);
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  fs.writeFileSync(file, `${raw.trimEnd()}\n\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] ${text}\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
  task(project, ['save', id, '--json'], { as: 'claude:coord' });
}

// DH-1 REFINING with a description, an open finding, receipts and the long material question; DH-2 claimed by
// codex:w2; DH-3 READY; DH-4 REFINING, waiting for PO approval.
const shopFixture = () => snapshot('ui-tasks-shop', () => {
  const p = setup(4);
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ui-tasks-receipts-'));
  refine(p.project, 'DH-1', 'claude:coord', { description: DESCRIPTION });
  task(p.project, ['lesson', 'Notes-Link-Marker see [label](docs/x.md)', '--task', 'DH-1'], { as: 'claude:coord' });
  const grill = path.join(dir, 'g.json');
  fs.writeFileSync(grill, JSON.stringify({ findings: [{ id: 'F1', severity: 'blocker', text: 'Open-Finding-Marker' }] }));
  task(p.project, ['record', 'DH-1', 'grill', '--file', grill], { as: 'claude:reviewer' });
  ask(p.project, 'DH-1', `material: owner: ${QUESTION}`);
  makeReady(p.project, 'DH-2');
  task(p.project, ['claim', 'DH-2'], { as: 'codex:w2' });
  makeReady(p.project, 'DH-3');
  const clean = path.join(dir, 'g4.json');
  fs.writeFileSync(clean, JSON.stringify({ findings: [] }));
  task(p.project, ['record', 'DH-4', 'grill', '--file', clean], { as: 'claude:reviewer' });
  return p;
});

// One READY task: nothing waits for a person.
const calmFixture = () => snapshot('ui-tasks-calm', () => {
  const p = setup(1);
  makeReady(p.project, 'DH-1');
  return p;
});

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const part = (body, re, what) => { const found = re.exec(body); assert.ok(found, `the page has ${what}`); return found[1]; };
const listOf = (body) => part(body, /<nav class="task-list"[^>]*>([\s\S]*?)<\/nav>/, 'a task list');
const paneOf = (body) => part(body, /<article class="task-pane">([\s\S]*?)<\/article>/, 'a detail pane');
const groups = (list) => [...list.matchAll(/<details class="stage-group" data-stage="([^"]+)"[^>]*><summary>([^<]*) <span class="badge">(\d+)<\/span><\/summary><ul class="task-rows">([\s\S]*?)<\/ul><\/details>/g)]
  .map(([, stage, label, count, rows]) => ({ stage, label, count: Number(count), rows }));
const rows = (list) => [...list.matchAll(/<li class="task-row( selected)?"[^>]*><a class="task-link" href="([^"]+)">([^<]+)<\/a><span class="row-title">([^<]*)<\/span><span class="stage-chip" data-stage="([^"]+)">([^<]+)<\/span>(?:<span class="row-reason">([^<]*)<\/span>)?<\/li>/g)]
  .map(([, selected, href, id, title, chipStage, chip, reason]) => ({ selected: Boolean(selected), href, id, title, chipStage, chip, reason: reason === undefined ? null : decode(reason) }));
const navEntry = (body, label) => part(body, new RegExp(`(<(?:a|span) class="section-link[^"]*"[^>]*>(?:(?!<\\/?(?:a|span) class="section-link)[\\s\\S])*?${label}<\\/(?:a|span)>)`), `a ${label} nav entry`);

test('the Tasks view lists tasks by stage with links, chips and cut waiting reasons, and pairs each task with its detail pane', async (t) => {
  const box = boxFor('tasks');
  const shop = install(shopFixture(), { name: 'shop' });
  const calm = install(calmFixture(), { name: 'calm' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [shop, calm], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const at = (route) => readAt(new URL(route, url).toString());

  // Criterion 1: /p/shop/tasks lists every task in its stage group.
  const tasks = await at('/p/shop/tasks');
  const list = listOf(tasks);
  const stages = groups(list);
  assert.deepEqual(stages.map((g) => [g.stage, g.label, g.count]), [['REFINING', 'REFINING', 2], ['READY', 'READY', 1], ['IMPLEMENTING', 'IMPLEMENTING', 1]], 'tasks sit in stage groups, in stage order');
  const all = rows(list);
  assert.deepEqual(all.map((r) => r.id).sort(), ['DH-1', 'DH-2', 'DH-3', 'DH-4'], 'every task has one row');
  for (const g of stages) for (const r of rows(g.rows)) {
    assert.equal(r.href, `/p/shop/task/${r.id}`, `${r.id}: the id links its stable address`);
    assert.equal(r.chipStage, g.stage, `${r.id}: the stage chip names its group`);
    assert.equal(r.chip, g.stage);
    assert.match(r.title, /^Task \d$/, `${r.id}: the row shows the title`);
  }
  const byId = Object.fromEntries(all.map((r) => [r.id, r]));
  const reason = byId['DH-1'].reason;
  assert.ok(reason, 'the task waiting on a material question shows a reason');
  assert.ok(reason.length <= 100, `the reason is at most 100 characters (${reason.length})`);
  assert.ok(reason.endsWith('…'), 'the cut reason ends in an ellipsis');
  assert.match(reason, /^waits on human:robert for a decision: Long-Question-Start/, 'the reason is the Needs you item as one sentence naming whom it waits on');
  assert.ok(!list.includes('Long-Question-End'), "the question's full text is absent from the list");
  assert.equal(byId['DH-2'].reason, 'claimed by codex:w2', 'a task with no Needs you item names its claimant');
  assert.equal(byId['DH-3'].reason, null, 'a READY task that waits for nobody shows no reason');
  assert.equal(byId['DH-4'].reason, 'waits on human:robert for PO approval: Task 4');
  // The default pane is the first task that needs a person, marked selected; a project with none shows a note.
  assert.deepEqual(all.filter((r) => r.selected).map((r) => r.id), ['DH-1'], 'the first Needs you task is selected');
  assert.match(paneOf(tasks), /<h1>DH-1 Task 1<\/h1>/, 'its pane opens beside the list');
  const quiet = await at('/p/calm/tasks');
  assert.equal(rows(listOf(quiet)).filter((r) => r.selected).length, 0, 'nothing is selected when nobody is needed');
  assert.match(paneOf(quiet), /No task needs a person/, 'the empty pane says so');

  // Criterion 2: /p/shop/task/DH-1 holds the list and the detail pane together.
  const detail = await at('/p/shop/task/DH-1');
  const detailRows = rows(listOf(detail));
  assert.equal(detailRows.length, 4, 'the task page holds the whole list');
  assert.deepEqual(detailRows.filter((r) => r.selected).map((r) => r.id), ['DH-1'], "DH-1's row is selected");
  assert.match(detail, /<li class="task-row selected" aria-current="page"><a class="task-link" href="\/p\/shop\/task\/DH-1">/);
  const pane = paneOf(detail);
  assert.ok(pane.includes('Detail-Description-Marker'), 'the pane shows the description');
  // DH-1288: the text cards render Markdown; links stay inert text and raw HTML is escaped.
  assert.ok(pane.includes('<code>code-span-marker</code>'), 'a code span is rendered as code');
  assert.ok(pane.includes('☑ Checked-Item-Marker'), 'a checked list line shows its checkbox mark');
  assert.ok(!pane.includes('`') && !pane.includes('- [x]'), 'no Markdown source is printed');
  assert.ok(pane.includes('Notes-Link-Marker see label'), 'the notes card shows the link label');
  assert.ok(!/<a [^>]*>label<\/a>/.test(pane) && !pane.includes('href="docs/x.md"'), 'a link in task text is not an anchor');
  // DH-1378: a line-leading presentational tag such as img is left out; any other raw HTML stays escaped text.
  assert.ok(pane.includes('&lt;iframe src=x onload=1&gt;') && !pane.includes('<iframe'), 'raw HTML in the description is escaped');
  assert.ok(!pane.includes('<img') && !pane.includes('onerror'), 'a line-leading img tag is left out and never an element');
  assert.ok(pane.includes('It works'), 'the pane shows the criteria');
  assert.ok(pane.includes('Open-Finding-Marker'), 'the pane shows the open finding');
  // DH-1389: History is a timeline of stage groups, with the raw receipts in a closed "All receipts" disclosure.
  assert.match(pane, /<section><h2>History<\/h2><ol class="timeline"><li class="tl-stage" data-stage="[A-Z]+"><h3 class="tl-heading">[^]*?<details class="all-receipts"><summary>All receipts \(\d+\)<\/summary><ul class="history"><li class="history-row">/, 'the pane shows the history timeline and its raw receipts');
  assert.ok(pane.includes('grill'));
  assert.ok(pane.includes(QUESTION), 'the pane shows the full long question');
  assert.match(pane, /<a class="stable-link" href="\/p\/shop\/task\/DH-1">\/p\/shop\/task\/DH-1<\/a>/, 'the stable link and its text stay');
  // DH-1320: the instruction meant for agents is on neither Tasks page.
  for (const page of [tasks, detail]) for (const agentText of ['backlog/tasks/', 'hb task save']) assert.ok(!page.includes(agentText), `no "${agentText}"`);
  const other = await at('/p/shop/task/DH-3');
  assert.deepEqual(rows(listOf(other)).filter((r) => r.selected).map((r) => r.id), ['DH-3'], 'the addressed task is the one selected');
  assert.ok(!paneOf(other).includes('Long-Question-End'), "another task's pane shows its own data");

  // Criterion 3: the sidebar's Tasks entry is a link marked on for both addresses; Board is not on the task page.
  for (const body of [tasks, detail]) {
    assert.match(navEntry(body, 'Tasks'), /^<a class="section-link on" href="\/p\/shop\/tasks">/, 'Tasks is a link marked on');
    assert.match(navEntry(body, 'Board'), /^<a class="section-link" href=/, 'Board is not marked on');
  }
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('a stage group of the Tasks list shows its first 8 rows and folds the rest behind "Show N more"', () => {
  const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Task ${i + 1}`, stage: 'READY' }));
  const list = listOf(tasksView({ key: 'shop', name: 'shop', ledger: 'abc', needsYou: [] }, { read: () => ({ tasks }), selected: null, ctx: {} }));
  assert.equal(rows(list).length, 12, 'every task keeps its row');
  assert.equal(rows(outsideDetails(list.replace(/^<details class="stage-group"[^>]*>|<\/details>$/g, ''))).length, 8, 'eight rows before the toggle');
  assert.match(list, /<details class="fold"><summary>Show 4 more<\/summary>/, 'the toggle is closed and names the rest');
});

test('with only agent items no task is selected, the pane says no task needs a person, and a row names the agent', () => {
  const tasks = [{ id: 'DH-1', title: 'Task 1', stage: 'REFINING' }, { id: 'DH-2', title: 'Task 2', stage: 'REFINING' }];
  const waiting = [{ id: 'DH-1', outcome: 'PO approval', result: 'Task 1', waitsOn: 'claude:coord', person: false, since: '2026-12-01T09:00:00Z' },
    { id: 'DH-2', outcome: 'Decision', result: 'Which one?', waitsOn: 'claude:coord', person: false, since: '2026-12-01T10:00:00Z' }];
  const body = tasksView({ key: 'shop', name: 'shop', ledger: 'abc', ...splitWaiting(waiting) }, { read: () => ({ tasks }), selected: null, ctx: {} });
  const all = rows(listOf(body));
  assert.deepEqual(all.filter((r) => r.selected), [], 'no agent item is selected');
  assert.match(paneOf(body), /No task needs a person/, 'the empty pane says so');
  assert.deepEqual(all.map((r) => r.reason), ['waits on claude:coord for PO approval: Task 1', 'waits on claude:coord for a decision: Which one?'], 'each row names the agent it waits on');
});

// DH-1342: the Tasks route in-process over a fake pinned read; the pane reads find nothing, so it stays small.
const SHOP = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], dir: TEST_TMP };
const route = (tasks, parts, q = '') => TASKS_VIEW.route({ project: SHOP, parts: ['p', 'shop', ...parts], query: new URLSearchParams(q), ctx: {}, read: async (_, args) => (args[0] === 'list' ? { tasks } : {}) });
const doneGroup = (body) => groups(listOf(body)).find((g) => g.stage === 'DONE');
const doneTwelve = () => Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Task ${i + 1}`, stage: 'DONE', ordinal: i + 1 }));

test('the Done group lists its newest 8 rows, counts all 12 and links ?done=all on the current path', async () => {
  const plain = doneGroup(await route(doneTwelve(), ['tasks']));
  assert.deepEqual(rows(plain.rows).map((r) => r.id), ['DH-12', 'DH-11', 'DH-10', 'DH-9', 'DH-8', 'DH-7', 'DH-6', 'DH-5'], 'the newest 8 DONE rows, newest first');
  assert.equal(plain.count, 12, 'the badge counts every DONE task');
  assert.ok(!plain.rows.includes('<details'), 'no folded DONE rows in the HTML');
  assert.match(plain.rows, /<a class="stage-all" href="\/p\/shop\/tasks\?done=all">Show all 12 done tasks \(4 not shown\)<\/a>/);
  // A selected older DONE task keeps its row, and the link stays on the task's own address.
  const picked = doneGroup(await route(doneTwelve(), ['task', 'DH-2']));
  assert.deepEqual(rows(picked.rows).filter((r) => r.selected).map((r) => r.id), ['DH-2'], 'the selected older task has its row');
  assert.equal(rows(picked.rows).length, 9, 'the newest 8 and the selected one');
  assert.match(picked.rows, /href="\/p\/shop\/task\/DH-2\?done=all">Show all 12 done tasks/);
  // ?done=all lists all 12, folded after 8 as before.
  const all = await route(doneTwelve(), ['tasks'], 'done=all');
  assert.equal(rows(listOf(all)).length, 12, 'every DONE task has its row');
  assert.match(listOf(all), /<summary>Show 4 more<\/summary>/);
  assert.ok(!listOf(all).includes('done=all'), 'no link once all are shown');
});

test('a CLOSED group is capped the same way, and an open-work group keeps every row', async () => {
  const tasks = [...doneTwelve().map((t) => ({ ...t, stage: 'CLOSED' })), ...Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 21}`, title: `Task ${i + 21}`, stage: 'READY', ordinal: i + 21 }))];
  const list = listOf(await route(tasks, ['tasks']));
  const closed = groups(list).find((g) => g.stage === 'CLOSED');
  assert.equal(rows(closed.rows).length, 8);
  assert.equal(closed.count, 12);
  assert.match(closed.rows, /Show all 12 done tasks/);
  assert.equal(rows(list).filter((r) => r.chip === 'READY').length, 12, 'READY keeps all 12 rows');
});

test('the Tasks page of a 1,300-task ledger with 1,000 DONE stays at or under 300,000 bytes', () => {
  const body = tasksView(SHOP, { read: () => ({ tasks: bigLedger() }), selected: null, ctx: {} });
  const bytes = Buffer.byteLength(body);
  assert.ok(bytes <= 300000, `the Tasks page is ${bytes} bytes`);
});
