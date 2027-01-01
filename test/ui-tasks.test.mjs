// DH-1262: the read-only Tasks view of hb ui. It opens as the stage board with a selected task's detail pane beside it
// (DH-1440, DH-1441); every link on the page keeps the chosen task, the layout and the Done choice; `?layout=list` shows the project's tasks as a list grouped by stage, each row with its stable id link,
// title, a condition chip when it has one (no stage chip, its group names the stage, DH-1480) and a waiting reason cut to 100 characters, beside the chosen task's detail pane. Two
// fixture projects are served once over loopback: shop (a detail task with a long material question, a claimed task, a
// READY task and one waiting for PO approval) and calm (nothing waits for a person).
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { makeReady, refine, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { bigLedger, boxFor, install, optionsFor, output, outsideDetails, readAt, readyUrl, startUi } from './ui-page-helpers.mjs';
import { splitWaiting } from '../src/ui-project.mjs';
import { TASKS_VIEW, tasksView } from '../src/ui-tasks.mjs';
import { LIMITS } from '../src/ui-workflows.mjs';
import { HELP_VIEW } from '../src/ui-help.mjs';
import { draw } from '../src/ui-assets/fun/draw.mjs';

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
// DH-1687: the list's rows sit in its live part.
const listOf = (body) => part(body, /<nav class="task-list"[^>]*><div data-live="rows">([\s\S]*?)<\/div><\/nav>/, 'a task list');
const paneOf = (body) => part(body, /<article class="task-pane[^"]*">([\s\S]*?)<\/article>/, 'a detail pane');
const groups = (list) => [...list.matchAll(/<details class="stage-group" data-stage="([^"]+)"[^>]*><summary>(?:<span class="stage-name" title="\1">)?([^<]*)(?:<span class="sr-only"> \(\1\)<\/span><\/span>)? <span class="badge">(\d+)<\/span><\/summary><ul class="task-rows">([\s\S]*?)<\/ul><\/details>/g)]
  .map(([, stage, label, count, rows]) => ({ stage, label, count: Number(count), rows }));
const rows = (list) => [...list.matchAll(/<li class="task-row( selected)?"[^>]*><a class="task-link" href="([^"]+)">([^<]+)<\/a><span class="row-title">([^<]*)<\/span>(?:<span class="cond-chip">([^<]+)<\/span>)?(?:<span class="row-reason">([^<]*)<\/span>)?<\/li>/g)]
  .map(([, selected, href, id, title, condition, reason]) => ({ selected: Boolean(selected), href, id, title, condition: condition ?? null, reason: reason === undefined ? null : decode(reason) }));
// DH-1440: the board layout's stage columns as { stage, html }, and the cards marked current in them as [stage, id].
const stageCols = (body) => [...body.matchAll(/<section class="stage-col(?: shown)?" data-stage="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)].map(([, stage, html]) => ({ stage, html }));
const cardIds = (html) => [...html.matchAll(/class="task-link" href="[^"]*">([^<]+)<\/a>/g)].map((m) => m[1]);
const marked = (body) => stageCols(body).flatMap((c) => [...c.html.matchAll(/<li class="stage-card selected" aria-current="page"[^>]*><div class="stage-card-head"><a class="task-link" href="[^"]*">([^<]+)<\/a>/g)].map((m) => [c.stage, m[1]]));
const boardOf = (body) => part(body, /<div class="stage-board[^"]*">([\s\S]*?)<\/div><\/div>(?:<\/div>)?\n?(?:<article|<\/main>|$)/, 'a stage board');
// DH-1441: a link's address as the browser reads it, and the Board and List switch as { label: [href, current] }.
const hrefs = (html) => [...html.matchAll(/class="task-link" href="([^"]*)">([^<]+)<\/a>/g)].map(([, href, id]) => [id, decode(href)]);
const switchOf = (body) => Object.fromEntries([...part(body, /<nav class="tabs" aria-label="Layout">([\s\S]*?)<\/nav>/, 'a Board, List and Links switch')
  .matchAll(/<a class="tab" href="([^"]*)"( aria-current="page")?>([^<]+)<\/a>/g)].map(([, href, on, label]) => [label, [decode(href), Boolean(on)]]));
// DH-1750: the List's waiting groups, ahead of its stage groups.
const WAITS = ['needs-you', 'with-agents'];
const BOARD_ORDER = ['needs-you', 'with-agents', 'IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];
// DH-1749: the Find form, and the Find results as [id, address].
const findOf = (body) => part(body, /<form class="task-find"[^>]*>([\s\S]*?)<\/form>/, 'a Find field');
const findLinks = (body) => [...body.matchAll(/<a class="task-link find-link" href="([^"]*)">([^<]+)<\/a>/g)].map(([, href, id]) => [id, decode(href)]);
const navEntry = (body, label) => part(body, new RegExp(`(<(?:a|span) class="section-link[^"]*"[^>]*>(?:(?!<\\/?(?:a|span) class="section-link)[\\s\\S])*?${label}(?:<span class="nav-cue[\\s\\S]*?<\\/span><\\/span>)?<\\/(?:a|span)>)`), `a ${label} nav entry`);

test('the Tasks list layout lists tasks by stage with links and cut waiting reasons, and pairs each task with its detail pane', async (t) => {
  const box = boxFor('tasks');
  const shop = install(shopFixture(), { name: 'shop' });
  const calm = install(calmFixture(), { name: 'calm' });
  const out = output();
  const signals = new EventEmitter();
  // DH-1567: the pane waits for its history read without a bound here, so a busy machine cannot show a loading line.
  const run = startUi(t, [shop, calm], optionsFor(box, out, { signals, extra: { limits: { ...LIMITS, paneWaitMs: 60000 } } }));
  // DH-1578: Tasks answers before the start report does; the waiting reasons below come from that report.
  const url = await readyUrl(out);
  const at = (route) => readAt(new URL(route, url).toString());

  // ?layout=list lists every task in its stage group.
  const tasks = await at('/p/shop/tasks?layout=list');
  const list = listOf(tasks);
  const stages = groups(list);
  assert.deepEqual(stages.map((g) => [g.stage, g.label, g.count]), [['needs-you', 'Needs you', 2], ['REFINING', 'Refinement', 2], ['READY', 'Ready', 1], ['IMPLEMENTING', 'Build', 1]], 'Needs you leads, then the tasks in stage groups, in stage order (DH-1750)');
  const all = stages.filter((g) => !WAITS.includes(g.stage)).flatMap((g) => rows(g.rows));
  assert.deepEqual(all.map((r) => r.id).sort(), ['DH-1', 'DH-2', 'DH-3', 'DH-4'], 'every task has one row in its stage group');
  for (const g of stages) assert.ok(!g.rows.includes('stage-chip'), `${g.stage}: no row repeats the group's stage chip (DH-1480)`);
  for (const g of stages) for (const r of rows(g.rows)) {
    assert.equal(decode(r.href), `/p/shop/tasks?task=${r.id}&layout=list`, `${r.id}: the id selects the task and keeps the list layout`);
    assert.equal(r.condition, null, `${r.id}: no condition, so no chip`);
    assert.match(r.title, /^Task \d$/, `${r.id}: the row shows the title`);
  }
  const byId = Object.fromEntries(all.map((r) => [r.id, r]));
  const reason = byId['DH-1'].reason;
  assert.ok(reason, 'the task waiting on a material question shows a reason');
  assert.ok(reason.length <= 100, `the reason is at most 100 characters (${reason.length})`);
  assert.ok(reason.endsWith('…'), 'the cut reason ends in an ellipsis');
  assert.match(reason, /^waits on human:robert for a decision: Long-Question-Start/, 'the reason is the Needs you item as one sentence naming whom it waits on');
  assert.ok(!list.includes('Long-Question-End'), "the question's full text is absent from the list");
  assert.equal(byId['DH-2'].reason, 'being built by codex:w2', 'a task with no Needs you item says who builds it');
  assert.equal(byId['DH-3'].reason, 'waits on claude:coord to start it', 'a READY task names who starts it (DH-2879)');
  assert.equal(byId['DH-4'].reason, 'waits on human:robert for PO approval', 'the reason leaves out the title (DH-1890)');
  // The default pane is the first task that needs a person, marked selected; a project with none shows a note.
  assert.deepEqual(all.filter((r) => r.selected).map((r) => r.id), ['DH-1'], 'the first Needs you task is selected');
  assert.match(paneOf(tasks), /<h2 class="pane-title" title="DH-1 Task 1">DH-1 Task 1<\/h2>/, 'its pane opens beside the list');
  // DH-1840 criterion 5: the page title sits once, before the task list, as on the board, and never in the pane.
  for (const body of [tasks, await at('/p/shop/task/DH-2?layout=list')]) {
    assert.equal(body.split('<h1>Tasks</h1>').length, 2, 'one Tasks heading');
    assert.ok(body.indexOf('<h1>Tasks</h1>') < body.indexOf('<nav class="task-list"'), 'before the task list');
    assert.ok(!paneOf(body).includes('<h1>'), 'the pane holds no page title');
  }
  // DH-1441: the Needs you default selection is not added to any address.
  assert.deepEqual(switchOf(tasks), { Board: ['/p/shop/tasks?layout=board', false], List: ['/p/shop/tasks?layout=list', true], Links: ['/p/shop/tasks', false] }, 'the switch names no task when none was chosen');
  const quiet = await at('/p/calm/tasks?layout=list');
  assert.equal(rows(listOf(quiet)).filter((r) => r.selected).length, 0, 'nothing is selected when nobody is needed');
  assert.equal(paneOf(quiet), '<p class="empty">Nothing waits on anyone. Choose a task in the list to see its detail.</p>', 'the empty pane is one line');
  assert.equal(quiet.split('<h1>Tasks</h1>').length, 2, 'the page title stays, once, with nothing chosen');
  assert.ok(quiet.indexOf('<h1>Tasks</h1>') < quiet.indexOf('<nav class="task-list"'), 'before the task list');

  // /p/shop/task/DH-1?layout=list holds the list and the detail pane together.
  const detail = await at('/p/shop/task/DH-1?layout=list');
  const detailRows = groups(listOf(detail)).filter((g) => !WAITS.includes(g.stage)).flatMap((g) => rows(g.rows));
  assert.equal(detailRows.length, 4, 'the task page holds the whole list, each task in its stage group');
  assert.deepEqual(detailRows.filter((r) => r.selected).map((r) => r.id), ['DH-1'], "DH-1's row is selected");
  assert.match(detail, /<li class="task-row selected" aria-current="page"[^>]*><a class="task-link" href="\/p\/shop\/tasks\?task=DH-1&amp;layout=list">/);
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
  assert.match(pane, /<section id="task-history"><h2>History<\/h2><a class="how-link" href="\/p\/shop\/manual\/tasks#history" aria-label="How this works: history" title="How this works: history">\?<\/a><ol class="timeline"><li class="tl-stage" data-stage="[A-Z]+"><h3 class="tl-heading">[^]*?<details class="all-receipts"><summary>All receipts \(\d+\)<\/summary><ul class="history"><li class="history-row">/, 'the pane shows the history timeline and its raw receipts');
  assert.ok(pane.includes('grill'));
  assert.ok(pane.includes(QUESTION), 'the pane shows the full long question');
  assert.match(pane, /<a class="stable-link" href="\/p\/shop\/task\/DH-1" title="\/p\/shop\/task\/DH-1">Copy link<\/a>/, 'the stable link stays as the Copy link action (DH-1479)');
  // DH-1320: the instruction meant for agents is on neither Tasks page.
  for (const page of [tasks, detail]) for (const agentText of ['backlog/tasks/', 'hb task save']) assert.ok(!page.includes(agentText), `no "${agentText}"`);
  const other = await at('/p/shop/task/DH-3?layout=list');
  assert.deepEqual(rows(listOf(other)).filter((r) => r.selected).map((r) => r.id), ['DH-3'], 'the addressed task is the one selected');
  assert.ok(!paneOf(other).includes('Long-Question-End'), "another task's pane shows its own data");

  // The sidebar's Tasks entry is a link marked on for both addresses; Board and Backlog have no entry (DH-1440).
  for (const body of [tasks, detail]) {
    assert.match(navEntry(body, 'Tasks'), /^<a class="section-link on" href="\/p\/shop\/tasks">/, 'Tasks is a link marked on');
    const nav = part(body, /<nav class="sections"[^>]*>([\s\S]*?)<\/nav>/, 'the nav');
    assert.ok(!/<\/svg> (?:Board|Backlog)</.test(nav), 'no Board or Backlog entry');
  }
  // DH-1440 criterion 1: `?layout=board` (DH-2344) opens as the stage board: Needs you and With agents
  // first, one column per stage, the stage tabs, a Tasks heading followed by the ledger toggle (DH-1846: no lead).
  for (const address of ['/p/shop/tasks?layout=board']) {
    const body = await at(address);
    assert.deepEqual(stageCols(body).map((c) => c.stage), BOARD_ORDER, `${address}: Needs you and With agents first, then one column per stage`);
    assert.match(body, /<nav class="stage-tabs" aria-label="Stages"[^>]*><a href="#stage-needs-you" data-stage="needs-you" aria-current="true">/, `${address}: the stage chips`);
    assert.ok(!body.includes('class="task-list"') && !body.includes('class="stage-group"'), `${address}: no grouped list`);
    assert.match(body, /<h1>Tasks<\/h1><a class="how-link" href="\/p\/shop\/manual\/tasks#stage-columns" aria-label="How this works: stage columns" title="How this works: stage columns">\?<\/a>\n<details class="ledger-more">/, `${address}: the Tasks heading, then the ledger toggle`);
    assert.ok(body.includes('<details class="ledger-more"><summary>Ledger</summary>'), `${address}: the ledger toggle`);
    const cols = Object.fromEntries(stageCols(body).map((c) => [c.stage, cardIds(c.html)]));
    assert.deepEqual(cols['needs-you'], ['DH-1', 'DH-4'], 'the tasks waiting on a person are in Needs you');
    assert.deepEqual(cols.REFINING, ['DH-1', 'DH-4'], 'and in their stage column');
    // DH-1440 criterion 2: nothing selected, so no pane and no card marked current.
    assert.ok(!body.includes('class="task-pane"'), `${address}: no pane without a selection`);
    assert.deepEqual(marked(body), [], `${address}: no card is marked current`);
  }
  // DH-1440 criterion 2: ?task=<id> and /task/<id> show the pane and mark only the stage-column card. DH-1441 criterion 1:
  // one on-board tasks-view holds the board column, then the pane with its History timeline, as siblings.
  for (const address of ['/p/shop/tasks?task=DH-4&layout=board', '/p/shop/task/DH-4?layout=board']) {
    const body = await at(address);
    assert.deepEqual(stageCols(body).map((c) => c.stage), BOARD_ORDER, `${address}: the whole board`);
    assert.deepEqual(marked(body), [['REFINING', 'DH-4']], `${address}: DH-4's stage-column card alone is current, not its Needs you copy`);
    assert.equal((boardOf(body).match(/aria-current=/g) ?? []).length, 1, `${address}: one current mark on the board`);
    const view = part(body, /<div class="tasks-view on-board">([\s\S]*?<\/article>)\n<\/div>/, 'one on-board tasks view');
    assert.equal(body.split('<div class="tasks-view').length, 2, `${address}: one tasks-view container`);
    assert.match(view, /^<div class="board-col">[\s\S]*<div class="stage-scroll"[^>]*>[\s\S]*<div class="stage-board picked">[\s\S]*<\/div><\/div><\/div>\n<article class="task-pane">[\s\S]*<\/article>$/, `${address}: the board column, its stages in their scroll box, then the pane`);
    const pane = paneOf(body);
    assert.match(pane, /<h2 class="pane-title" title="DH-4 Task 4">DH-4 Task 4<\/h2>/, `${address}: the pane is DH-4's`);
    assert.ok(pane.includes('Do DH-4.') && pane.includes('It works'), `${address}: the pane shows the description and criteria`);
    assert.match(pane, /<section id="task-history"><h2>History<\/h2><a class="how-link" href="\/p\/shop\/manual\/tasks#history" aria-label="How this works: history" title="How this works: history">\?<\/a><ol class="timeline"><li class="tl-stage" data-stage="[A-Z]+"><h3 class="tl-heading"><span class="stage-name" title="([A-Z]+)">[A-Z][a-z ]+<span class="sr-only"> \(\1\)<\/span><\/span><\/h3><ul class="tl-entries"><li class="tl-entry/, `${address}: the pane shows its History timeline with events`);
    assert.ok(!/<script\b/i.test(view), `${address}: the Tasks body holds no script element`);
    assert.deepEqual(switchOf(body), { Board: ['/p/shop/tasks?task=DH-4&layout=board', true], List: ['/p/shop/tasks?task=DH-4&layout=list', false], Links: ['/p/shop/tasks?task=DH-4', false] }, `${address}: the switch keeps the chosen task`);
  }

  // DH-1749 criterion 3: the Find field sits beside the switch, and an exact id in any case opens its task as ?task= does.
  const opened = await at('/p/shop/tasks?layout=board&find=dh-2');
  assert.match(opened, /<div class="tasks-bar"><nav class="tabs" aria-label="Layout">[\s\S]*?<\/nav><form class="task-find"/, 'the Find field sits beside the switch');
  assert.match(findOf(opened), /<input type="search" name="find" value="dh-2"/, 'the field keeps the text');
  assert.equal(paneOf(opened), paneOf(await at('/p/shop/tasks?task=DH-2&layout=board')), "DH-2's pane, as ?task=DH-2 shows it");
  assert.deepEqual(marked(opened), [['IMPLEMENTING', 'DH-2']], "DH-2's card is marked current");
  // DH-1749 criterion 4: words list the tasks holding every word, each a link that selects it; no match is one line.
  const words = await at('/p/shop/tasks?layout=board&find=task%202');
  assert.deepEqual(findLinks(words), [['DH-2', '/p/shop/tasks?task=DH-2&layout=board&find=task+2']], 'DH-2 alone, linked to its task address');
  assert.ok(!words.includes('class="task-pane"'), 'words select no task');
  const none = await at('/p/shop/tasks?layout=board&find=zzzz');
  assert.deepEqual(none.match(/<p class="empty find-none">[^<]*<\/p>/g), ['<p class="empty find-none">No task matches “zzzz”.</p>'], 'one line says no task matches');
  assert.deepEqual(findLinks(none), []);

  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1480 criterion 1: a row carries no stage chip, only a condition chip when its task has one; the group names the stage.
// DH-2879: a pause is said by the row's line, so it has no chip as well.
test('a list row drops the stage chip and shows a condition chip only for a task that has another condition than a pause', () => {
  const tasks = [{ id: 'DH-1', title: 'Stopped one', stage: 'READY', condition: 'blocked' }, { id: 'DH-2', title: 'Running one', stage: 'READY' }, { id: 'DH-3', title: 'Paused one', stage: 'READY', condition: 'PAUSED' }];
  const list = listOf(tasksView({ key: 'shop', name: 'shop', ledger: 'abc', needsYou: [] }, { read: () => ({ tasks }), selected: null, ctx: {} }));
  const items = [...list.matchAll(/<li class="task-row[^"]*"[^>]*>[\s\S]*?<\/li>/g)].map((m) => m[0]);
  assert.equal(items.length, 3, 'one row per task');
  for (const item of items) assert.ok(!item.includes('stage-chip'), `no stage chip in ${item}`);
  assert.deepEqual(rows(list).map((r) => [r.id, r.condition, r.reason]), [['DH-1', 'blocked', 'waits to be started'], ['DH-2', null, 'waits to be started'], ['DH-3', null, 'paused']], 'the chip names a condition, the line a pause');
  assert.deepEqual(groups(list).map((g) => [g.stage, g.label, g.count]), [['READY', 'Ready', 3]], 'the group summary still names the stage');
});

// DH-2879 criterion 1: every open task's row says what comes next and who does it; a paused one since when and why.
test('DH-2879: a list row says what its task waits for and who acts, and a paused one since when and why', () => {
  const reason = `The shop is closed until the new year. ${'We go on later. '.repeat(12)}Reason-End`;
  const tasks = [{ id: 'DH-1', title: 'Ready', stage: 'READY', coordinator: 'claude:coord', dependencies: ['DH-2'] }, { id: 'DH-2', title: 'Built', stage: 'IMPLEMENTING', claimant: 'codex:w2' },
    { id: 'DH-3', title: 'Paused', stage: 'REVIEW', condition: 'PAUSED', claimant: 'codex:w2', paused: { at: '2026-12-24T04:10:00Z', reason } }, { id: 'DH-4', title: 'Finished', stage: 'DONE', claimant: 'codex:w2' }];
  const list = listOf(tasksView({ key: 'shop', name: 'shop', ledger: 'abc', needsYou: [] }, { read: () => ({ tasks }), selected: null, ctx: { now: Date.parse('2026-12-24T07:10:00Z') } }));
  const by = Object.fromEntries(rows(list).map((r) => [r.id, r.reason]));
  assert.deepEqual([by['DH-1'], by['DH-2'], by['DH-4']], ['waits for DH-2 to land', 'being built by codex:w2', null]);
  assert.match(by['DH-3'] ?? '', /^paused 3 h ago: The shop is closed until the new year\. We go on later\..*…$/);
  assert.ok(by['DH-3'].length <= 100, `${by['DH-3'].length} characters`);
});

test('a stage group of the Tasks list shows its first 8 rows and folds the rest behind "Show N more"', () => {
  const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Task ${i + 1}`, stage: 'READY' }));
  const list = listOf(tasksView({ key: 'shop', name: 'shop', ledger: 'abc', needsYou: [] }, { read: () => ({ tasks }), selected: null, ctx: {} }));
  assert.equal(rows(list).length, 12, 'every task keeps its row');
  assert.equal(rows(outsideDetails(list.replace(/^<details class="stage-group"[^>]*>|<\/details>$/g, ''))).length, 8, 'eight rows before the toggle');
  assert.match(list, /<details class="fold"><summary>Show 4 more<\/summary>/, 'the toggle is closed and names the rest');
});

test('with only agent items the pane opens the first agent item’s task, and a row names the agent', () => {
  const tasks = [{ id: 'DH-1', title: 'Task 1', stage: 'REFINING' }, { id: 'DH-2', title: 'Task 2', stage: 'REFINING' }];
  const waiting = [{ id: 'DH-1', outcome: 'PO approval', result: 'Task 1', waitsOn: 'claude:coord', person: false, since: '2026-12-01T09:00:00Z' },
    { id: 'DH-2', outcome: 'Decision', result: 'Which one?', waitsOn: 'claude:coord', person: false, since: '2026-12-01T10:00:00Z' }];
  // DH-1840 criterion 5: with nothing chosen, the first With agents item's task opens.
  const read = (args) => (args[0] === 'show' ? { id: args[1], meta: { title: tasks.find((t) => t.id === args[1]).title } } : { tasks });
  const body = tasksView({ key: 'shop', name: 'shop', ledger: 'abc', ...splitWaiting(waiting) }, { read, selected: null, ctx: {} });
  const all = rows(groups(listOf(body)).find((g) => g.stage === 'REFINING').rows);
  assert.deepEqual(rows(listOf(body)).filter((r) => r.selected).map((r) => r.id), ['DH-1'], 'its stage row is selected');
  assert.match(paneOf(body), /<h2 class="pane-title" title="DH-1 Task 1">DH-1 Task 1<\/h2>/, 'its pane opens');
  assert.equal(body.split('<h1>Tasks</h1>').length, 2, 'one Tasks heading');
  assert.ok(body.indexOf('<h1>Tasks</h1>') < body.indexOf('<nav class="task-list"'), 'before the task list');
  assert.deepEqual(groups(listOf(body)).map((g) => g.stage), ['with-agents', 'REFINING'], 'With agents leads; an empty Needs you shows no group');
  assert.deepEqual(all.map((r) => r.reason), ['waits on claude:coord for PO approval', 'waits on claude:coord for a decision: Which one?'], 'each row names the agent it waits on');
});

// DH-1750 criterion 5: the List leads with Needs you and With agents, a row per waiting item naming whom it waits on,
// and a row title wraps to at most two lines.
test('the List leads with a Needs you group and a With agents group, and a row title clamps to two lines', () => {
  const tasks = [{ id: 'DH-1', title: 'Idea one', stage: 'IDEA' }, { id: 'DH-2', title: 'Refine two', stage: 'REFINING' }, { id: 'DH-3', title: 'Verify three', stage: 'VERIFY' }];
  const waiting = [{ id: 'DH-2', outcome: 'Decision', result: 'Pick one', waitsOn: 'human:robert', person: true },
    { id: 'DH-3', outcome: 'PO approval', result: 'Verify three', waitsOn: 'claude:coord', person: false }];
  const list = listOf(tasksView({ key: 'shop', name: 'shop', ledger: 'abc', ...splitWaiting(waiting) }, { read: () => ({ tasks }), selected: null, ctx: {} }));
  const all = groups(list);
  assert.deepEqual(all.map((g) => [g.stage, g.label, g.count]), [['needs-you', 'Needs you', 1], ['with-agents', 'With agents', 1], ['IDEA', 'Idea', 1], ['REFINING', 'Refinement', 1], ['VERIFY', 'Waiting to land', 1]], 'the waiting groups come first');
  assert.deepEqual(rows(all[0].rows).map((r) => [r.id, r.href, r.title, r.reason]), [['DH-2', '/p/shop/tasks?task=DH-2&amp;layout=list', 'Refine two', 'waits on human:robert for a decision: Pick one']], 'a Needs you row links its task and names whom it waits on');
  assert.deepEqual(rows(all[1].rows).map((r) => [r.id, r.title, r.reason]), [['DH-3', 'Verify three', 'waits on claude:coord for PO approval']], 'a With agents row too');
  assert.deepEqual(rows(list).filter((r) => r.selected).map((r) => r.id), ['DH-2'], 'the selected task is marked in its stage group only');
  const title = /(?:^|\n)\.row-title\{([^}]*)\}/.exec(TASKS_VIEW.style)?.[1] ?? '';
  assert.match(title, /-webkit-line-clamp:2;line-clamp:2;overflow:hidden/, 'a row title shows at most two lines');
  assert.ok(!title.includes('white-space:nowrap'), 'and wraps rather than cutting to one line');
});

test('a long check after the landing is cut in the With agents rows and cards, and the command of a request is not (DH-2984)', () => {
  const tasks = ['DH-1', 'DH-2'].map((id) => ({ id, title: `Task ${id}`, stage: 'ACCEPTANCE' })), long = `${'compare every total '.repeat(12)}and read it`;
  const waiting = [{ id: 'DH-1', outcome: 'Acceptance', result: 'Task DH-1', waitsOn: 'claude:coord', person: false, check: { line: '#2', text: long } },
    { id: 'DH-2', outcome: 'Split', result: long, waitsOn: 'claude:coord', person: false }];
  for (const layout of ['list', 'board']) {
    const body = tasksView({ key: 'shop', name: 'shop', ledger: 'abc', ...splitWaiting(waiting) }, { read: () => ({ tasks }), selected: null, layout, ctx: {} });
    const texts = [...body.matchAll(/<span class="(?:row-reason|card-wait)">([^<]*)</g)].map((m) => m[1]);
    assert.ok(texts.includes(`waits on claude:coord for a split: ${long}`), layout);
    const checks = texts.filter((x) => x.startsWith('waits for its check after landing (#2): compare'));
    assert.ok(checks.length >= 1 && checks.every((x) => x.length <= 100 && x.endsWith('…')), `${layout}: ${checks}`);
  }
});

// DH-1890: whether a compound selector such as `.a.b:not(.c)` matches an element with `classes`.
const compoundMatches = (sel, classes) => [...sel.replace(/:not\([^)]*\)/g, '').matchAll(/\.([\w-]+)/g)].every((m) => classes.includes(m[1]))
  && ![...sel.matchAll(/:not\(\.([\w-]+)\)/g)].some((m) => classes.includes(m[1]));
// Whether the served style's narrow-width rules move the tasks view's pane in `body` before the list: the `order` of
// the last rule under `max-width:1100px` whose `view>pane` selector matches the view's and the pane's classes is -1.
// shortcut: last match wins, which holds while each later pane rule is also more specific.
function paneFirst(body) {
  const narrow = /@media \(max-width:1100px\)\{(.*)\}$/m.exec(TASKS_VIEW.style)?.[1] ?? assert.fail('a narrow-width block');
  const view = part(body, /<div class="(tasks-view[^"]*)">/, 'a tasks view').split(' ');
  const pane = part(body, /<article class="(task-pane[^"]*)">/, 'a task pane').split(' ');
  let order = 0;
  for (const [, sels, decl] of narrow.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const value = /(?:^|;)order:(-?\d+)/.exec(decl)?.[1];
    const hits = value !== undefined && sels.split(',').some((sel) => {
      const [parent, child] = sel.trim().split('>');
      return child !== undefined && compoundMatches(parent, view) && compoundMatches(child, pane);
    });
    if (hits) order = Number(value);
  }
  return order === -1;
}

// DH-1890 criterion 1: on a narrow screen the pane the list opened by itself follows the list; a chosen task's comes first.
// Criterion 2: a waiting row's muted line names whom it waits on and for what, without repeating the title.
test('on a narrow screen the list comes first unless a task is chosen, and a waiting row names its title once', () => {
  const tasks = [{ id: 'DH-1', title: 'Task 1', stage: 'REFINING' }, { id: 'DH-2', title: 'Task 2', stage: 'READY' }];
  const waiting = [{ id: 'DH-1', outcome: 'PO approval', result: 'Task 1', waitsOn: 'claude:coord', person: false }];
  const read = (args) => (args[0] === 'show' ? { id: args[1], meta: { title: tasks.find((t) => t.id === args[1]).title } } : { tasks });
  const view = (selected) => tasksView({ key: 'shop', name: 'shop', ledger: 'abc', ...splitWaiting(waiting) }, { read, selected, ctx: {} });
  const auto = view(null);
  assert.match(paneOf(auto), /<h2 class="pane-title" title="DH-1 Task 1">/, 'with no task chosen the first waiting item opens');
  assert.equal(paneFirst(auto), false, 'with no task chosen the list stays first on a narrow screen');
  const chosen = view('DH-2');
  assert.match(paneOf(chosen), /<h2 class="pane-title" title="DH-2 Task 2">/, "the chosen task's pane");
  assert.equal(paneFirst(chosen), true, "a chosen task's pane still comes first on a narrow screen");
  const wait = groups(listOf(auto)).find((g) => g.stage === 'with-agents');
  assert.deepEqual(rows(wait.rows).map((r) => [r.id, r.title, r.reason]), [['DH-1', 'Task 1', 'waits on claude:coord for PO approval']], 'the muted line leaves out the title');
});

// DH-1342:the Tasks route in-process over a fake pinned read; the pane reads find nothing, so it stays small.
const SHOP = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], dir: TEST_TMP };
const route = (tasks, parts, q = 'layout=list') => TASKS_VIEW.route({ project: SHOP, parts: ['p', 'shop', ...parts], query: new URLSearchParams(q), ctx: {},
  read: async (_, args) => (args[0] === 'list' ? { tasks } : args[0] === 'show' ? { id: args[1], meta: { title: `Shown ${args[1]}` } } : {}) });
const doneGroup = (body) => groups(listOf(body)).find((g) => g.stage === 'DONE');
const doneTwelve = () => Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Task ${i + 1}`, stage: 'DONE', ordinal: i + 1 }));

test('the Done group lists its newest 8 rows, counts all 12 and links ?done=all keeping the task and layout', async () => {
  const plain = doneGroup(await route(doneTwelve(), ['tasks']));
  assert.deepEqual(rows(plain.rows).map((r) => r.id), ['DH-12', 'DH-11', 'DH-10', 'DH-9', 'DH-8', 'DH-7', 'DH-6', 'DH-5'], 'the newest 8 DONE rows, newest first');
  assert.equal(plain.count, 12, 'the badge counts every DONE task');
  assert.ok(!plain.rows.includes('<details'), 'no folded DONE rows in the HTML');
  assert.match(plain.rows, /<a class="stage-all" href="\/p\/shop\/tasks\?layout=list&amp;done=all">Show all 12 done tasks \(4 not shown\)<\/a>/, 'the link keeps the list layout');
  // A selected older DONE task keeps its row, and the link keeps the task.
  const picked = doneGroup(await route(doneTwelve(), ['task', 'DH-2']));
  assert.deepEqual(rows(picked.rows).filter((r) => r.selected).map((r) => r.id), ['DH-2'], 'the selected older task has its row');
  assert.equal(rows(picked.rows).length, 9, 'the newest 8 and the selected one');
  assert.match(picked.rows, /href="\/p\/shop\/tasks\?task=DH-2&amp;layout=list&amp;done=all">Show all 12 done tasks/);
  // ?done=all lists all 12, folded after 8 as before.
  const all = await route(doneTwelve(), ['tasks'], 'layout=list&done=all');
  assert.equal(rows(listOf(all)).length, 12, 'every DONE task has its row');
  assert.match(listOf(all), /<summary>Show 4 more<\/summary>/);
  assert.ok(!listOf(all).includes('class="stage-all"'), 'no link once all are shown');
});

test('the board layout shows the newest 8 Done cards and links ?done=all keeping the task and layout', async () => {
  for (const q of ['layout=board']) {
    const body = await route(doneTwelve(), ['tasks'], q);
    const done = stageCols(body).find((c) => c.stage === 'DONE');
    assert.deepEqual(cardIds(done.html), ['DH-12', 'DH-11', 'DH-10', 'DH-9', 'DH-8', 'DH-7', 'DH-6', 'DH-5'], `?${q}: the newest 8 DONE cards`);
    assert.match(done.html, /<span class="badge">12<\/span>/, `?${q}: the badge counts every DONE task`);
    assert.match(done.html, /<a class="stage-all" href="\/p\/shop\/tasks\?layout=board&amp;done=all">Show all 12 done tasks \(4 not shown\)<\/a>/, `?${q}: the link to all extends the page's path`);
  }
  const every = await route(doneTwelve(), ['tasks'], 'layout=board&done=all');
  assert.equal(cardIds(stageCols(every).find((c) => c.stage === 'DONE').html).length, 12, '?done=all shows every DONE card');
  // DH-1441 criterion 4: a card selects its task on the Tasks address and keeps the Done choice.
  for (const [q, body] of [['', await route(doneTwelve(), ['tasks'], 'layout=board')], ['done=all', every]]) {
    const cards = hrefs(stageCols(body).map((c) => c.html).join(''));
    assert.equal(cards.length, q ? 12 : 8, `?${q}: the cards`);
    for (const [id, href] of cards) assert.equal(href, `/p/shop/tasks?task=${id}&layout=board${q ? '&done=all' : ''}`, `?${q}: ${id}'s card link`);
  }
  assert.match(await route(doneTwelve(), ['task', 'DH-2'], 'layout=board'), /href="\/p\/shop\/tasks\?task=DH-2&amp;layout=board&amp;done=all">Show all 12 done tasks/, 'on a task address the link keeps the task');
});

// DH-1441 criterion 3: every link on the list layout keeps the task, the layout and the Done choice, in that order.
test('the list layout and its Board and List switch keep task, layout and done in every address', async () => {
  const tasks = [{ id: 'DH-2', title: 'Two', stage: 'READY', ordinal: 2 }, { id: 'DH-4', title: 'Four', stage: 'REFINING', ordinal: 4 }];
  const body = await route(tasks, ['tasks'], 'layout=list&task=DH-4&done=all');
  const all = rows(listOf(body));
  assert.deepEqual(all.map((r) => r.id).sort(), ['DH-2', 'DH-4']);
  for (const r of all) assert.equal(decode(r.href), `/p/shop/tasks?task=${r.id}&layout=list&done=all`, `${r.id}: the row link`);
  assert.deepEqual(switchOf(body), { Board: ['/p/shop/tasks?task=DH-4&layout=board&done=all', false], List: ['/p/shop/tasks?task=DH-4&layout=list&done=all', true], Links: ['/p/shop/tasks?task=DH-4&done=all', false] });
  // DH-1698: the one script is the pane's, which opens a clicked task in place; every link still works without it.
  assert.deepEqual(body.match(/<script\b[^>]*>/gi), ['<script id="tasks-pane">'], 'the Tasks body holds only the pane script');
  // DH-2344 criterion 2: on the board every card link keeps `layout=board`; a `links` value is read, never written.
  const linked = await route(tasks, ['tasks'], 'layout=board&task=DH-2&links=on');
  assert.deepEqual(hrefs(stageCols(linked).map((c) => c.html).join('')).map(([, href]) => href).sort(), ['/p/shop/tasks?task=DH-2&layout=board', '/p/shop/tasks?task=DH-4&layout=board']);
  assert.deepEqual(switchOf(linked), { Board: ['/p/shop/tasks?task=DH-2&layout=board', true], List: ['/p/shop/tasks?task=DH-2&layout=list', false], Links: ['/p/shop/tasks?task=DH-2', false] });
  assert.match(paneOf(linked), /<a class="stable-link" href="\/p\/shop\/task\/DH-2"[ >]/, "the pane's stable link stays");
  assert.match(paneOf(linked), /<a class="connections-link" href="\/p\/shop\/tasks\?task=DH-2#links-diagram">Links<\/a><a class="pane-close" href="\/p\/shop\/tasks\?layout=board">Close<\/a>/, "the pane's Links action opens Links, and Close keeps the board");
});

test('the board selects by path over ?task=, and a ?task= value that is not a plain id selects nothing', async () => {
  const tasks = [{ id: 'DH-2', title: 'Two', stage: 'READY', ordinal: 2 }, { id: 'DH-3', title: 'Three', stage: 'IDEA', ordinal: 3 }];
  const both = await route(tasks, ['task', 'DH-2'], 'task=DH-3&layout=board');
  assert.deepEqual(marked(both), [['READY', 'DH-2']], 'the path wins');
  assert.match(paneOf(both), /<h2 class="pane-title" title="DH-2 Shown DH-2">DH-2 Shown DH-2<\/h2>/);
  for (const q of ['task=..%2Fx', 'task=-x', 'task=']) {
    const body = await route(tasks, ['tasks'], `layout=board&${q}`);
    assert.deepEqual(marked(body), [], `${q}: nothing is marked`);
    assert.ok(!body.includes('class="task-pane"'), `${q}: no pane`);
  }
});

// DH-1749: Find in-process: the form keeps the layout and Done choices; words list at most 20 tasks above the
// view, in board order, with how many match; on Links an exact id finds a task of the kept --all read.
test('the Find form keeps layout and done, and words list the first 20 matches above the view in board order', async () => {
  const tasks = Array.from({ length: 25 }, (_, i) => ({ id: `DH-${i + 1}`, title: `Task ${i + 1}`, stage: i % 2 ? 'IDEA' : 'READY', ordinal: i + 1 }));
  const body = await route(tasks, ['tasks'], 'layout=list&done=all&links=on&find=TASK');
  const hidden = [...findOf(body).matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(([, n, v]) => [n, v]);
  assert.deepEqual(hidden, [['layout', 'list'], ['done', 'all']], 'the form keeps the layout and Done choices');
  assert.match(body, /<\/form><\/div>\n<section class="find-results" aria-label="Find results"><p class="find-count">1 to 20 of 25 tasks match “TASK”<\/p>[\s\S]*?<\/section>\n<h1>Tasks<\/h1>\n<div class="tasks-view">/, 'the results sit above the view with their count');
  const idea = tasks.filter((t) => t.stage === 'IDEA').map((t) => t.id), ready = tasks.filter((t) => t.stage === 'READY').map((t) => t.id);
  assert.deepEqual(findLinks(body).map(([id]) => id), [...idea, ...ready].slice(0, 20), 'IDEA before READY, as the board orders them');
  assert.equal(findLinks(body)[0][1], '/p/shop/tasks?task=DH-2&layout=list&done=all&find=TASK', 'a result keeps the choices too');
  const plain = await route(tasks, ['tasks'], '');
  assert.deepEqual([...findOf(plain).matchAll(/type="hidden"/g)], [], 'the plain Links layout keeps no hidden choice');
  assert.deepEqual([...findOf(await route(tasks, ['tasks'], 'layout=board')).matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(([, n, v]) => [n, v]), [['layout', 'board']], 'the board keeps its layout');
  assert.ok(!plain.includes('class="find-results"') && !plain.includes('class="empty find-none"'), 'and lists no results');
  const linked = await route([{ id: 'DH-7', title: 'Closed one', stage: 'CLOSED' }], ['tasks'], 'links=1&find=dh-7');
  assert.match(paneOf(linked), /<h2 class="pane-title" title="DH-7 Shown DH-7">/, 'on Links an exact id opens its task');
  assert.ok(!findOf(linked).includes('type="hidden"'), 'Links writes no layout value');
});

test('a CLOSED group is capped the same way, and an open-work group keeps every row', async () => {
  const tasks = [...doneTwelve().map((t) => ({ ...t, stage: 'CLOSED' })), ...Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 21}`, title: `Task ${i + 21}`, stage: 'READY', ordinal: i + 21 }))];
  const list = listOf(await route(tasks, ['tasks']));
  const closed = groups(list).find((g) => g.stage === 'CLOSED');
  assert.equal(rows(closed.rows).length, 8);
  assert.equal(closed.count, 12);
  assert.match(closed.rows, /Show all 12 done tasks/);
  assert.equal(rows(groups(list).find((g) => g.stage === 'READY').rows).length, 12, 'READY keeps all 12 rows');
});

test('the Tasks page of a 1,300-task ledger with 1,000 DONE stays at or under 300,000 bytes', () => {
  const body = tasksView(SHOP, { read: () => ({ tasks: bigLedger() }), selected: null, ctx: {} });
  const bytes = Buffer.byteLength(body);
  assert.ok(bytes <= 300000, `the Tasks page is ${bytes} bytes`);
});

// DH-1442 criterion 3: a ledger shaped like the real one: 51 open tasks over seven stages, 104 finished (90 DONE, 14
// CLOSED), and 122 links that touch a finished task: each finished task blocks an open one, and 18 finished tasks
// depend on the one before.
const OPEN_STAGES = [['IDEA', 20], ['REFINING', 12], ['READY', 8], ['IMPLEMENTING', 5], ['REVIEW', 3], ['VERIFY', 2], ['ACCEPTANCE', 1]];
function realShaped() {
  const open = OPEN_STAGES.flatMap(([stage, n]) => Array.from({ length: n }, () => stage))
    .map((stage, i) => ({ id: `DH-${i + 1}`, title: `Open ${i + 1}`, stage, dependencies: [] }));
  const finished = Array.from({ length: 104 }, (_, k) => ({ id: `DH-${k + 52}`, title: `Finished ${k + 52}`, stage: k < 90 ? 'DONE' : 'CLOSED',
    dependencies: k >= 1 && k <= 18 ? [`DH-${k + 51}`] : [] }));
  finished.forEach((f, k) => open[(k * 7) % 51].dependencies.push(f.id));
  return [...open, ...finished];
}
// Every card's box, and the vertical gap between the two ends of each finished link, from a rendered diagram.
const placed = (body) => [...body.matchAll(/<a class="node(?: ended)?" [^>]*data-id="([^"]+)"[^>]*transform="translate\(([-\d.]+) ([-\d.]+)\)"[^>]*>[\s\S]*?<rect class="node-box" width="(\d+)" height="(\d+)"/g)]
  .map(([, id, x, y, w, h]) => ({ id, x: Number(x), y: Number(y), w: Number(w), h: Number(h) }));
const endedGaps = (body) => [...body.matchAll(/<g class="edge edge-\w+ ended" [^>]*>[\s\S]*?<path d="M[-\d.]+ ([-\d.]+) C[^"]* ([-\d.]+)"/g)]
  .map(([, y1, y2]) => Math.abs(Number(y1) - Number(y2))).sort((a, b) => a - b);

test('DH-1442: on a real-shaped ledger no two cards overlap and a finished link spans a median of at most 150 units', async () => {
  const body = await route(realShaped(), ['tasks'], 'links=1');
  const cards = placed(body);
  assert.equal(cards.length, 155, 'every task is a card: 51 open and 104 finished');
  for (const [i, a] of cards.entries()) for (const b of cards.slice(i + 1)) {
    assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} and ${b.id} overlap`);
  }
  const gaps = endedGaps(body);
  assert.equal(gaps.length, 122, 'every finished link is drawn');
  const median = (gaps[60] + gaps[61]) / 2;
  assert.ok(median <= 150, `the median vertical gap of a finished link is ${median} units`);
});

// DH-1442 criterion 1: the 4-card fixture: DH-1 the parent of DH-2, DH-3 depends on DH-2 and DH-4 references DH-1.
const FOUR = [
  { id: 'DH-1', title: 'Parent', stage: 'REFINING' },
  { id: 'DH-2', title: 'Child', stage: 'READY', parent_task_id: 'DH-1' },
  { id: 'DH-3', title: 'Dependent', stage: 'IDEA', dependencies: ['DH-2'] },
  { id: 'DH-4', title: 'Referrer', stage: 'IDEA', references: ['DH-1'] },
];
const diagramNodes = (body) => [...body.matchAll(/<a class="node" href="([^"]+)" data-id="([^"]+)" data-stage="([^"]+)"/g)].map(([, href, id, stage]) => ({ href: decode(href), id, stage }));
const diagramEdges = (body) => [...body.matchAll(/<g class="edge edge-(\w+)" data-from="([^"]+)" data-to="([^"]+)">/g)].map(([, kind, from, to]) => `${kind} ${from}>${to}`);
const diagramColumns = (body) => [...body.matchAll(/<g class="stage-column" data-stage="([^"]+)">/g)].map((m) => m[1]);

test('DH-1442: ?links=1 draws the tasks and their links in stage columns in place of the board, beside the detail pane', async () => {
  const body = await route(FOUR, ['tasks'], 'links=1');
  assert.deepEqual(diagramNodes(body).map((n) => [n.id, n.stage, n.href]), [['DH-3', 'IDEA', '/p/shop/tasks?task=DH-3'], ['DH-4', 'IDEA', '/p/shop/tasks?task=DH-4'],
    ['DH-1', 'REFINING', '/p/shop/tasks?task=DH-1'], ['DH-2', 'READY', '/p/shop/tasks?task=DH-2']], 'one node per task, in its stage column, linking its task on the Links layout');
  assert.deepEqual(diagramColumns(body), ['IDEA', 'REFINING', 'READY'], 'one column per stage, in the board order');
  assert.deepEqual(diagramEdges(body), ['parent DH-2>DH-1', 'dependency DH-3>DH-2', 'related DH-4>DH-1'], 'the parent, dependency and related links');
  assert.deepEqual(switchOf(body), { Board: ['/p/shop/tasks?layout=board', false], List: ['/p/shop/tasks?layout=list', false], Links: ['/p/shop/tasks', true] }, 'Links is marked current beside Board and List');
  assert.ok(!body.includes('class="stage-board"') && !body.includes('class="task-list"'), 'the diagram is swapped in for the board, not laid over it');
  assert.match(body, /<h1>Tasks<\/h1>/);
  assert.equal((body.match(/<script>/g) ?? []).length, 1, 'one inline script');
  assert.match(TASKS_VIEW.style, /\.conn-graph \.ended\{display:none\}/, 'the Tasks style carries the diagram style');
  // A chosen task: the diagram column, then the pane, in one on-board tasks view.
  const chosen = await route(FOUR, ['tasks'], 'links=1&task=DH-2');
  const view = part(chosen, /<div class="tasks-view on-board">([\s\S]*?<\/article>)\n<\/div>/, 'one on-board tasks view');
  assert.match(view, /^<div class="board-col">[\s\S]*<svg class="conn-graph"[^>]* data-selected="DH-2"[\s\S]*<\/div>\n<article class="task-pane">/, 'the diagram, then the pane');
  assert.match(paneOf(chosen), /<h2 class="pane-title" title="DH-2 Shown DH-2">DH-2 Shown DH-2<\/h2>/, "the pane is DH-2's");
  assert.deepEqual(switchOf(chosen), { Board: ['/p/shop/tasks?task=DH-2&layout=board', false], List: ['/p/shop/tasks?task=DH-2&layout=list', false], Links: ['/p/shop/tasks?task=DH-2', true] }, 'the switch keeps the task');
  // The list has no links: layout=list with links=1 is the board with links.
  const listed = await route(FOUR, ['tasks'], 'layout=list&links=1');
  assert.equal(diagramNodes(listed).length, 4, 'layout=list&links=1 draws the diagram');
  assert.ok(!listed.includes('class="task-list"'), 'and no list');
  for (const q of ['layout=board', 'layout=list', 'layout=board&links=on']) assert.ok(!(await route(FOUR, ['tasks'], q)).includes('conn-graph'), `?${q}: no diagram`);
});

// DH-2344 criterion 1: the Tasks address with no layout value, or one hb does not know, opens on Links; Board and List are
// one click away in the switch.
test('DH-2344: /p/shop/tasks draws the links diagram with Links current and the Board at ?layout=board', async () => {
  for (const q of ['', 'layout=nonsense']) {
    const body = await route(FOUR, ['tasks'], q);
    assert.equal(diagramNodes(body).length, 4, `?${q}: the links diagram`);
    assert.ok(!body.includes('class="stage-board"') && !body.includes('class="task-list"'), `?${q}: no board and no list`);
    assert.deepEqual(switchOf(body), { Board: ['/p/shop/tasks?layout=board', false], List: ['/p/shop/tasks?layout=list', false], Links: ['/p/shop/tasks', true] }, `?${q}: Links is current`);
  }
});

// DH-2344 criterion 3: a task's stable address, and so the pane's Copy link, opens the task on Links.
test('DH-2344: /p/shop/task/DH-2 draws Links with DH-2 chosen', async () => {
  const body = await route(FOUR, ['task', 'DH-2'], '');
  assert.match(body, /<svg class="conn-graph"[^>]* data-selected="DH-2"/, 'the diagram starts with DH-2 selected');
  assert.ok(!body.includes('class="stage-board"'), 'no board');
  assert.match(paneOf(body), /<h2 class="pane-title" title="DH-2 Shown DH-2">/, "DH-2's pane");
  assert.deepEqual(switchOf(body), { Board: ['/p/shop/tasks?task=DH-2&layout=board', false], List: ['/p/shop/tasks?task=DH-2&layout=list', false], Links: ['/p/shop/tasks?task=DH-2', true] });
});

test('Find reaches every match once and bounds invalid pages', async () => {
  for (const n of [0, 1, 20, 21, 68]) {
    const tasks = Array.from({ length: n }, (_, i) => ({ id: `DH-${i + 1}`, title: 'Needle', stage: 'READY' }));
    const render = (q) => route(tasks, ['tasks'], q);
    const seen = [];
    let q = 'find=Needle';
    for (let start = 0; start < Math.max(n, 1); start += 20) {
      const body = await render(q);
      const links = findLinks(body);
      assert.equal(links.length, Math.min(20, n - start));
      seen.push(...links.map(([id]) => id));
      if (n > 20) assert.ok(body.includes(`${start + 1} to ${start + links.length} of ${n}`), 'range and total');
      const pages = Object.fromEntries([...body.matchAll(/href="([^"]+)">(Previous|Next)<\/a>/g)].map(([, url, label]) => [label, decode(url).split('?')[1]]));
      assert.equal(Boolean(pages.Previous), start > 0);
      assert.equal(Boolean(pages.Next), start + 20 < n);
      if (start) assert.deepEqual(findLinks(await render(pages.Previous)).map(([id]) => id), seen.slice(start - 20, start));
      q = pages.Next;
    }
    assert.deepEqual(seen, tasks.map((t) => t.id));
    if (n === 68) for (const [page, start] of [['bad', 0], ['999', 60]]) {
      assert.deepEqual(findLinks(await render('find=Needle&page=' + page)).map(([id]) => id), seen.slice(start, start + 20));
    }
  }
});

// DH-3182: one project with a task in every stage, and the name each view gives each stage, read off the drawn page: what
// stands for a screen reader only and what shows on pointing is left out of `seen` and looked for in the second test.
const PLAIN = { IDEA: 'Idea', REFINING: 'Refinement', READY: 'Ready', IMPLEMENTING: 'Build', REVIEW: 'Review', VERIFY: 'Waiting to land', ACCEPTANCE: 'To accept', DONE: 'Done', CLOSED: 'Closed' };
const EVERY = Object.keys(PLAIN).map((stage, i) => ({ id: `DH-${i + 1}`, title: `Work ${i + 1}`, stage, ordinal: i + 1 }));
const HISTORY = [['draft', 'REFINING'], ['po-decision', 'READY'], ['claim', 'IMPLEMENTING'], ['run', 'REVIEW'], ['review', 'VERIFY'], ['verify', 'ACCEPTANCE'], ['owner-decision', 'DONE']];
const everyView = (parts, q) => TASKS_VIEW.route({ project: { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: TEST_TMP }, parts: ['p', 'shop', ...parts], query: new URLSearchParams(q), ctx: { now: 0 },
  read: async (_, args) => args[0] === 'list' ? { tasks: EVERY } : args[0] === 'show' ? { id: args[1], meta: {}, sections: {}, derived: { stage: EVERY.find((x) => x.id === args[1]).stage } }
    : args[0] === 'history' ? { history: HISTORY.map(([type], i) => ({ type, at: new Date(i * 60000).toISOString(), outcome: type === 'owner-decision' ? 'accept' : 'approve', receipt: `${i}`, actor: { kind: 'agent', id: 'claude:w' } })) } : { findings: [] } });
const seen = (html) => decode(html.replace(/<title>[\s\S]*?<\/title>/g, '').replace(/<span class="sr-only">[\s\S]*?<\/span>/g, '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().replace(/ (?:· )?\d+$/, '');
const named = (html, re) => Object.fromEntries([...html.matchAll(re)].filter(([, stage]) => stage in PLAIN).map(([, stage, head]) => [stage, seen(head)]));
const HEADS = {
  'board column': [['tasks'], 'layout=board&done=all', /<section class="stage-col[^"]*" data-stage="([^"]+)"[^>]*>(<h2[\s\S]*?<\/h2>)/g],
  'stage button': [['tasks'], 'layout=board&done=all', /(?<=<nav class="stage-tabs"[\s\S]*)<a href="#stage-[^"]+" data-stage="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g],
  'list group': [['tasks'], 'layout=list&done=all', /<details class="stage-group" data-stage="([^"]+)"[^>]*>(<summary[\s\S]*?<\/summary>)/g],
  'links column': [['tasks'], 'done=all', /<g class="stage-column" data-stage="([^"]+)"[^>]*>(<text class="column-head"[\s\S]*?<\/text>)/g],
  'found task': [['tasks'], 'layout=list&find=work', /<li><a class="task-link find-link"[\s\S]*?(?=<span class="stage-chip" data-stage="([^"]+)")(<span class="stage-chip"[\s\S]*?)<\/li>/g],
  history: [['task', 'DH-8'], '', /<li class="tl-stage" data-stage="([^"]+)">(<h3[\s\S]*?<\/h3>)/g],
};
const headsOf = async (view) => { const [parts, q, re] = HEADS[view]; return named(await everyView(parts, q), re); };
const chipOf = async ({ id }) => part(await everyView(['task', id], ''), /<div class="pane-chips">([\s\S]*?)<\/div>/, `a stage chip for ${id}`);

test('DH-3182: Live, the board, its stage buttons, the list, the links picture, Find, Help and a task page call each stage by the same plain name', async () => {
  const wanted = (html, view) => { const found = Object.keys(html); assert.ok(found.length >= 6, `${view} names its stages`); return Object.fromEntries(found.map((stage) => [stage, PLAIN[stage]])); };
  for (const view of Object.keys(HEADS)) { const names = await headsOf(view); assert.deepEqual(names, wanted(names, view), view); }
  const chips = Object.fromEntries(await Promise.all(EVERY.map(async (x) => [x.stage, seen(await chipOf(x))])));
  assert.deepEqual(chips, PLAIN, 'the stage chip of a task page');
  // Live of two projects: the stations of the flow, and the tiles of the part Projects.
  const shop = (key) => ({ key, name: key, release: 'rel-1', waiting: 0, waits: [], tasks: EVERY.filter((x) => !['DONE', 'CLOSED'].includes(x.stage)), stages: Object.fromEntries(Object.keys(PLAIN).slice(0, 7).map((s) => [s, 1])), runs: [], landing: null, lately: [], unknown: [] });
  const live = draw({ at: new Date(0).toISOString(), computer: { cpu: null, places: null }, projects: [shop('shop'), shop('mill')] });
  const tiles = named(live, /<li data-stage="([^"]+)" data-key="stage:[^"]+">[\s\S]*?(<span class="strip-name">[\s\S]*?<\/span>)/g);
  assert.deepEqual(tiles, wanted(tiles, 'Projects'), 'the tiles of Live');
  const stations = [...live.matchAll(/<span class="fun-name">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(stations, ['Idea', 'Refinement', 'Ready', 'Build and review', 'Waiting to land', 'Landing', 'To accept', 'Done'], 'Live joins Build and Review in one place and says so');
  const help = [...HELP_VIEW.route({ project: { key: 'shop', name: 'shop' }, projects: [], named: [], views: [], parts: ['p', 'shop', 'help'], ctx: {} }).matchAll(/<li><strong>([^<]*)<\/strong>(?:<span class="sr-only">[^<]*<\/span>)? (?:\([A-Z]+\) )?—/g)].map((m) => m[1]);
  assert.deepEqual(help, Object.values(PLAIN).slice(0, 8), 'Help explains them under those names');
});

test('DH-3182: each stage heading and chip still gives the stage’s own name on pointing and to a screen reader', async () => {
  const both = (html, stage, where) => { assert.ok(html.includes(`title="${stage}"`), `${where}: ${stage} shows on pointing`); assert.match(html, new RegExp(`<span class="sr-only"> \\(${stage}\\)</span>`), `${where}: ${stage} is read out`); };
  for (const view of ['board column', 'list group']) {
    const [parts, q, re] = HEADS[view], heads = [...(await everyView(parts, q)).matchAll(re)].filter(([, stage]) => stage in PLAIN);
    assert.ok(heads.length >= 8, view);
    for (const [, stage, head] of heads) both(head, stage, view);
  }
  for (const x of EVERY) both(await chipOf(x), x.stage, 'task page');
  const [parts, q, re] = HEADS['links column'];
  for (const [, stage, head] of (await everyView(parts, q)).matchAll(re)) {
    assert.ok(head.includes(`<title>${stage}</title>`), `links column: ${stage} shows on pointing`);
    assert.ok(head.includes(`aria-label="${PLAIN[stage]} (${stage}) · 1"`), `links column: ${stage} is read out`);
  }
});
