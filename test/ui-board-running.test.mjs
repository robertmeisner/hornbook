import { launch } from './ui-model-fixture.mjs';
// DH-1982: the Tasks page leads with what is being worked on right now: a Running now column on the board, after Needs
// you and before With agents, with one card per task with a run in progress or in the open landing, and the same group
// at the top of the list layout; a waiting card's question shows at most three lines. Pure renders with a fake task read
// and a fixed clock, and one route read of a lane state file in the test folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { BOARD_STYLE, boardView } from '../src/ui-board.mjs';
import { escapeHtml } from '../src/ui-components.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { statePath } from '../src/names.mjs';
import { shell } from '../src/ui-shell.mjs';
import { TASKS_VIEW, tasksView } from '../src/ui-tasks.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { closeServer } from './ui-server-cleanup.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const STARTED = new Date(NOW - 185000).toISOString();
const LANDING = new Date(NOW - 300000).toISOString();
const run = (id, workflow, step, extra = {}) => ({ id, status: 'running', workflow_name: workflow, current_step_name: step, started_at: STARTED, ...extra });

const TASKS = [{ id: 'DH-1', title: 'Build one', stage: 'IMPLEMENTING', ordinal: 1 }, { id: 'DH-2', title: 'Refine two', stage: 'REFINING', ordinal: 2 },
  { id: 'DH-3', title: 'Land three', stage: 'VERIFY', ordinal: 3 }, { id: 'DH-4', title: 'Land four', stage: 'VERIFY', ordinal: 4 },
  { id: 'DH-5', title: 'Idle five', stage: 'READY', ordinal: 5 }];
const LIVE = new Map([['DH-1', run('build-run-1', 'hornbook-task', 'implement')], ['DH-2', run('groom-run-2', 'hornbook-groom', 'draft')]]);
const LANE = { lane: 'lane-1', stage: 'checking', since: LANDING, steps: [{ task: 'DH-3', merge: 'a1' }, { task: 'DH-4', merge: 'b2' }] };
const QUESTION = { id: 'DH-5', outcome: 'Decision', result: `Pick one: ${'a long question that keeps going '.repeat(12)}end`, waitsOn: 'human:robert', person: true };

const project = (over = {}) => ({ key: 'shop', name: 'shop', ledger: 'abc123', needsYou: [], agentQueue: [], ...over });
const board = (over = {}, opts = {}) => boardView(project(over), { esc: escapeHtml, now: NOW, read: () => ({ tasks: TASKS }), dates: () => new Map(), ...opts });
const list = (over = {}, opts = {}) => tasksView(project(over), { read: () => ({ tasks: TASKS }), selected: null, ctx: { now: NOW }, ...opts });

const columns = (body) => [...body.matchAll(/<section class="stage-col( shown)?" data-stage="([^"]+)" id="stage-\2"[^>]*><h2>(?:<span class="stage-name" title="\2">)?([^<]*)(?:<span class="sr-only"> \(\2\)<\/span><\/span>)? <span class="badge">(\d+)(?: tasks?)?<\/span><\/h2><ul class="stage-cards">([\s\S]*?)<\/ul><\/section>/g)]
  .map(([, shown, stage, label, count, cards]) => ({ stage, label, count: Number(count), shown: Boolean(shown), cards: cards.split('</li>').filter(Boolean) }));
const chips = (body) => [.../<nav class="stage-tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(body)[1].matchAll(/data-stage="([^"]+)"( aria-current="true")?>([^<]*)<\/a>/g)].map(([, stage, on, text]) => ({ stage, on: Boolean(on), text }));
const card = (cards, id) => cards.find((c) => c.includes(`>${id}</a>`)) ?? assert.fail(`a card for ${id}`);

test('the board opens with a Running now column of the builds, refinements and landings, each with its words and clock', () => {
  const cols = columns(board({}, { live: LIVE, lane: LANE }));
  assert.deepEqual(cols.slice(0, 2).map((c) => [c.stage, c.label, c.count]), [['running-now', 'Running now', 4], ['with-agents', 'With agents', 0]], 'Running now comes before With agents');
  const running = cols[0].cards;
  assert.equal(running.length, 4, 'four cards');
  assert.match(card(running, 'DH-1'), /<a class="card-title" [^>]*>Build one<\/a><a class="card-live" href="\/p\/shop\/workflows\/run\/build-run-1"[^>]*><span class="live-dot" aria-hidden="true"><\/span>building · implement <time class="ticking" datetime="[^"]+">3 min 05 s<\/time><\/a>/);
  assert.match(card(running, 'DH-2'), /<a class="card-title" [^>]*>Refine two<\/a><a class="card-live"[^>]*><span class="live-dot" aria-hidden="true"><\/span>refining · draft <time class="ticking"[^>]*>3 min 05 s<\/time>/);
  for (const id of ['DH-3', 'DH-4']) assert.match(card(running, id), /<a class="card-live" href="\/p\/shop\/workflows\/landing\/lane-1"[^>]*><span class="live-dot" aria-hidden="true"><\/span>landing · checking <time class="ticking" datetime="[^"]+">5 min 00 s<\/time><\/a>/, `${id} lands`);
  assert.deepEqual(cols.find((c) => c.stage === 'VERIFY').cards.map((c) => />(DH-\d+)<\/a>/.exec(c)[1]), ['DH-3', 'DH-4'], 'the stage columns keep their cards');
  assert.ok(!board({}, { live: LIVE, lane: LANE }).includes('Nothing running now'));
});

test('with nothing running the board shows one muted line and no Running now column', () => {
  for (const body of [board(), board({}, { live: new Map(), lane: { lane: null } })]) {
    assert.ok(!columns(body).some((c) => c.stage === 'running-now'), 'no column');
    assert.equal(body.split('Nothing running now').length - 1, 1, 'one line');
    assert.match(body, /<p class="muted stage-calm">Nothing running now<\/p>/);
    assert.ok(!chips(body).some((c) => c.stage === 'running-now'), 'and no chip');
  }
  assert.ok(!board({}, { loading: true }).includes('Nothing running now'), 'while the start report runs, the loading line stands in');
});

test('Running now follows Needs you, its chip leads with its count, a phone starts on it when nothing needs the person, and a paused run says paused', () => {
  const needs = board({ needsYou: [QUESTION] }, { live: LIVE, lane: LANE });
  assert.deepEqual(columns(needs).slice(0, 3).map((c) => c.stage), ['needs-you', 'running-now', 'with-agents']);
  assert.deepEqual(chips(needs).slice(0, 2).map((c) => [c.stage, c.text, c.on]), [['needs-you', 'Needs you 1', true], ['running-now', 'Running now 4 tasks', false]], 'a phone starts on Needs you while it holds an item');
  const calm = board({}, { live: LIVE, lane: LANE });
  assert.deepEqual(chips(calm)[0], { stage: 'running-now', on: true, text: 'Running now 4 tasks' }, 'with nothing needing the person, the chips lead with Running now and a phone starts on it');
  assert.ok(columns(calm)[0].shown);
  const paused = columns(board({}, { live: new Map([['DH-1', run('build-run-1', 'hornbook-task', 'implement', { status: 'paused' })]]) }))[0];
  assert.match(card(paused.cards, 'DH-1'), /title="Run build-run-1">building · paused <time/, 'paused, with no pulsing dot');
  assert.ok(!columns(board({}, { live: LIVE, lane: { ...LANE, recorded: { at: LANDING } } }))[0].cards.some((c) => c.includes('landing')), 'a landed and recorded lane is no longer landing');
});

test('the list layout opens with the same Running now group, after Needs you', () => {
  const rows = (body) => /<nav class="task-list"[^>]*><div data-live="rows">([\s\S]*?)<\/div><\/nav>/.exec(body)[1];
  const groups = (body) => [...rows(body).matchAll(/<details class="stage-group" data-stage="([^"]+)"[^>]*><summary>([^<]*) <span class="badge">(\d+)(?: tasks?)?<\/span><\/summary>([\s\S]*?)<\/details>/g)]
    .map(([, stage, label, count, html]) => ({ stage, label, count: Number(count), html }));
  const calm = groups(list({}, { live: LIVE, lane: LANE }));
  assert.deepEqual(calm[0] && [calm[0].stage, calm[0].label, calm[0].count], ['running-now', 'Running now', 4], 'the group comes first');
  assert.match(calm[0].html, /href="[^"]*task=DH-1[^"]*">DH-1<\/a><span class="row-title">Build one<\/span><span class="row-reason"><a class="card-live"[^>]*><span class="live-dot" aria-hidden="true"><\/span>building · implement <time/);
  assert.match(calm[0].html, />DH-2<\/a><span class="row-title">Refine two<\/span><span class="row-reason"><a class="card-live"[^>]*>.*?refining · draft/);
  assert.equal(calm[0].html.split('landing · checking').length - 1, 2, 'both landing tasks');
  const needs = groups(list({ needsYou: [QUESTION] }, { live: LIVE, lane: LANE }));
  assert.deepEqual(needs.slice(0, 2).map((g) => g.stage), ['needs-you', 'running-now']);
  assert.ok(!groups(list()).some((g) => g.stage === 'running-now'), 'no group with nothing running');
  assert.match(TASKS_VIEW.style, /\.task-row \.card-live\{[^}]*position:relative;z-index:1/, 'the live link sits above the row link');
});

test('a waiting card holds its long question to three lines and the task pane has the whole text', () => {
  const needs = columns(board({ needsYou: [QUESTION] })).find((c) => c.stage === 'needs-you');
  assert.ok(card(needs.cards, 'DH-5').includes('end</span>'), 'the card keeps the whole text, which the clamp folds');
  const rule = /(?:^|\n)\.stage-card \.card-wait\{([^}]*)\}/.exec(BOARD_STYLE)?.[1] ?? assert.fail('a card-wait rule');
  assert.match(rule, /display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;line-clamp:3;overflow:hidden/, 'at most three lines');
});

test('the Tasks route reads the open landing for the board and the list, and the runs for a list with no pane', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'route-'));
  const file = statePath(dir, 'integration/lane', 'current.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ id: 'lane-1', integration: 'main', base: 'b0', at: LANDING, steps: [{ task: 'DH-3', merge: 'a1' }, { task: 'DH-4', merge: 'b2' }] }));
  let asked = 0;
  const ownRuns = async () => { asked += 1; return { runs: [run('build-run-1', 'hornbook-task', 'implement', { user_message: 'Backlog task DH-1 (version 1): Build one' })] }; };
  const route = (q) => TASKS_VIEW.route({ project: { ...project(), dir }, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(q), ctx: { now: NOW, ownRuns }, read: async () => ({ tasks: TASKS }) });
  const running = columns(await route('layout=board'))[0];
  assert.deepEqual([running.stage, running.count], ['running-now', 3]);
  assert.equal(running.cards.filter((c) => c.includes('landing · prepared')).length, 2, 'the lane read from its state file');
  asked = 0;
  const body = await route('layout=list');
  assert.equal(asked, 1, 'a list with no pane reads the runs for its Running now group');
  assert.equal(body.split('landing · prepared').length - 1, 2);
});

test('Running now labels five distinct tasks across three runs and four landing steps', () => {
  const live = new Map([...LIVE, ['DH-3', run('build-3', 'hornbook-task', 'implement')]]);
  const lane = { ...LANE, steps: [2, 3, 4, 5].map((n) => ({ task: `DH-${n}`, merge: `a${n}` })) };
  const body = board({}, { live, lane });
  const heading = (html) => /Running now <span class="badge">([^<]+)/.exec(html)[1];
  assert.deepEqual([heading(body), chips(body)[0].text, heading(list({}, { live, lane }))], ['5 tasks', 'Running now 5 tasks', '5 tasks']);
  assert.equal(columns(body)[0].cards.length, 5);
});

test('the board and list follow the launched step without a console', async t => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-live-'));
  t.after(() => removeFolder(dir));
  launch(dir, 'build-run-1');
  for (const [step, effort] of [['implement', 'low'], ['review', 'high']]) {
    const ownRuns = async () => ({ runs: [run('build-run-1', 'hornbook-task', step)] });
    for (const q of ['layout=board', 'layout=list']) {
      const html = await TASKS_VIEW.route({ project: project({ dir }), parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(q),
        ctx: { now: NOW, ownRuns }, read: async () => ({ tasks: TASKS }) });
      assert.ok(html.includes('building · ' + step + ' · planned gpt-6.3-astra, assigned ' + effort + ' <time'));
    }
  }
});

test('DH-2898 drawn: the running dot stands on the first line of its words, on the board and in the list', async (t) => {
  const { binary, reason } = findBrowser();
  if (!binary) return void t.skip(reason);
  const live = new Map([['DH-1', run('build-run-1', 'hornbook-task', 'review-the-change-and-its-tests-round-1')]]);
  const pages = { '/board': board({}, { live }), '/list': list({}, { live }) };
  const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(pages[req.url] ? shell([project()], project(), 'tasks', pages[req.url], { views: [TASKS_VIEW], pagePort: 4000, running: 0 }) : ''));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await openBrowser(binary);
  try {
    for (const address of Object.keys(pages)) for (const width of [1440, 390]) {
      await withPage(browser, `http://127.0.0.1:${server.address().port}${address}`, { width, features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, async ({ evaluate }) => {
        const seen = await evaluate(`(() => {
          const link = [...document.querySelectorAll('.card-live')].find((a) => a.getClientRects().length), text = link.childNodes[1], range = document.createRange();
          range.setStart(text, 0); range.setEnd(text, 1);
          const dot = link.querySelector('.live-dot').getBoundingClientRect(), word = range.getBoundingClientRect(), middle = (dot.top + dot.bottom) / 2;
          return { onLine: middle > word.top && middle < word.bottom, before: dot.right <= word.left && word.left - dot.right < 12 };
        })()`);
        assert.deepEqual(seen, { onLine: true, before: true }, `${address} ${width}`);
      });
    }
  } finally { await browser.close(); await closeServer(server); }
});
