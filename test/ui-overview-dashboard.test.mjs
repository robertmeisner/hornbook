// DH-1603: the Overview leads with titled Needs you cards and one aligned project summary table, and reads Quality and
// cost only on `?quality=1`. The view is called in-process over fake report, task-list, run-list and metrics reads; the
// page clock is fixed. No server, network, browser or real Archon.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { T0, box, iso, runObject, writeJournal } from './ui-workflow-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';

const run = (id, status) => ({ ...runObject({ id, workflow: 'hornbook-task', status, codebase: { id: 'cb1' }, message: `Backlog task DH-1 (version x): Task 1` }), current_step_name: 'implement' });

// A project over a fake report; its kept task list titles every task `Title <id>`.
const project = (key, { needsYou = [], done = [] } = {}) => ({ key, name: key, ledger: 'abc', needsYou, done, dir: path.join(TEST_TMP, 'ui-overview-dashboard-none') });
const titled = (projects) => async (p) => ({ tasks: [...p.needsYou, ...p.done].map((t) => ({ id: t.id, title: `Title ${t.id} of ${p.key}` })) });

// Renders `/overview` over `projects` (or one project's page with `one`); `runs` maps a project key to its run list.
function render(projects, { runs = {}, metrics = async () => { throw new Error('no metrics read expected'); }, query = '', one = false, read = titled(projects) } = {}) {
  const ctx = { now: T0, ownRuns: async (p) => ({ runs: runs[p.key] ?? [] }) };
  const p = projects[0];
  return OVERVIEW_VIEW.route({ project: p, parts: one ? ['p', p.key, 'overview'] : ['overview'], query: new URLSearchParams(query), ctx, projects, read, metrics });
}

const text = (html) => html.replace(/<[^>]+>/g, '').trim();
const summary = (body) => {
  const tables = body.match(/<table class="[^"]*\bov-summary\b[^"]*">[\s\S]*?<\/table>/g) ?? [];
  assert.equal(tables.length, 1, 'one summary table');
  const head = [...tables[0].matchAll(/<th>([\s\S]*?)<\/th>/g)].map((m) => text(m[1]));
  const rows = [...tables[0].matchAll(/<tr(?: data-key="[^"]*")?>((?:<td[^>]*>[\s\S]*?<\/td>)+)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]));
  return { head, rows };
};

const shop = () => project('shop', { needsYou: [{ id: 'DH-1', outcome: 'Acceptance' }, { id: 'DH-2', outcome: 'PO approval' }], done: [{ id: 'DH-3' }] });
const laboratory = () => project('laboratory-of-long-names', { needsYou: [{ id: 'DH-7', outcome: 'Decision' }] });

test('/overview orders Needs you, the project summary, Running now, then Done, last 24 hours', async () => {
  const body = await render([shop(), laboratory()]);
  const at = ['<section class="panel ov-needs"', 'ov-summary', '<section class="panel ov-running"', '<h2>Done, last 24 hours'].map((s) => body.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `every section is drawn: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in this order');
  assert.ok(body.indexOf('<section class="panel ov-needs"') < body.indexOf('<table'), 'Needs you comes before any table');
});

test('each Needs you card holds its task title beside the id link and the action line', async () => {
  const body = await render([shop(), laboratory()]);
  const cards = [...body.matchAll(/<li class="ov-card attention"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.equal(cards.length, 3);
  for (const [key, id, action] of [['shop', 'DH-1', 'Accept result'], ['shop', 'DH-2', 'Approve READY'], ['laboratory-of-long-names', 'DH-7', 'Answer groom question']]) {
    const card = cards.find((c) => c.includes(`href="/p/${key}/task/${id}"`));
    assert.ok(card, `${key} ${id} has a card`);
    assert.ok(card.includes(`Title ${id} of ${key}`), `${key} ${id}: the title is shown`);
    assert.ok(card.includes(action), `${key} ${id}: the action line`);
    const [link, title, act] = [card.indexOf(`/task/${id}"`), card.indexOf(`Title ${id}`), card.indexOf(action)];
    assert.ok(link < title && title < act, `${key} ${id}: id link, title, action line`);
  }
});

test('one aligned summary table: a row per project with Waiting on you, Running, Paused and Done, last 24 h, each linking its view; no figures rows', async () => {
  const body = await render([shop(), laboratory()]);
  const { head, rows } = summary(body);
  assert.deepEqual(head, ['Project', 'Waiting on you', 'Running', 'Paused', 'Done, last 24 h']);
  assert.deepEqual(rows.map((r) => r.map(text)), [['shop', '2', '0 runs', '0', '1'], ['laboratory-of-long-names', '1', '0 runs', '0', '0']]);
  // DH-2876: each Done number leads to that project's own list, never to the shared one on this page.
  for (const [i, key] of ['shop', 'laboratory-of-long-names'].entries()) {
    const [waiting, running, paused, done] = rows[i].slice(1).map((c) => /href="([^"]*)"/.exec(c)?.[1]);
    assert.deepEqual([waiting, running, paused, done], [`/p/${key}/tasks`, `/p/${key}/workflows`, `/p/${key}/workflows`, `/p/${key}/overview#done`]);
    const own = await render([key === 'shop' ? shop() : laboratory()], { one: true });
    assert.match(own, /<section class="panel ov-done" id="done">/, `${key}: #done names the list on that page`);
  }
  assert.ok(!body.includes('ov-figures'), 'no figures row');
});

test('a paused run is counted apart: Running 1 and Paused 1, and Running now still lists it marked Paused', async () => {
  const body = await render([shop()], { runs: { shop: [run('run-1', 'running'), run('run-2', 'paused')] } });
  const [row] = summary(body).rows;
  assert.deepEqual(row.map(text).slice(1, 4), ['2', '1 run', '1'], 'Running 1 and Paused 1');
  assert.ok(body.includes('<span class="sign sign-paused"><span class="sign-icon" aria-hidden="true">⏸</span>Paused</span>'), 'the paused row keeps its paused sign');
});

// DH-2643: two projects can use the same task id, and a run can have no task, so each row names its project.
test('on All projects every row of Running now, Done and Failed attempts names its project beside the task; a project page names none', async () => {
  const names = { shop: 'Shop & Co', lab: 'Laboratory' };
  const runs = {};
  const projects = Object.keys(names).map((key) => {
    const { root } = box('overview-names');
    writeJournal(root, { root }, [
      { run: `${key}-failed`, task: 'DH-1', verdict: 'failed', at: iso(-1000), record: false },
      { run: `${key}-failed-no-task`, workflow: 'hornbook-groom', verdict: 'failed', at: iso(-2000), record: false },
    ]);
    runs[key] = [run(`${key}-run`, 'running'), { ...run(`${key}-run-no-task`, 'running'), user_message: 'Weekly check' }];
    return { ...project(key, { done: [{ id: 'DH-1', at: iso(-3000) }] }), name: names[key], dir: root };
  });
  // Each list row as [its data-key, the project labels in the row, those in its Task cell].
  const listed = (body) => [...body.matchAll(/<tr[^>]* data-key="((?:run|done|failed):[^"]*)"[^>]*>([\s\S]*?)<\/tr>/g)].map(([, key, row]) => {
    const labels = (html) => [...html.matchAll(/<span class="ov-tag">([^<]*)<\/span>/g)].map((m) => m[1]);
    return [key, labels(row), labels(/<td class="run-lead">([\s\S]*?)<\/td>/.exec(row)[1])];
  });
  const keys = (key) => [`run:${key}:${key}-run`, `run:${key}:${key}-run-no-task`, `done:${key}:DH-1`, `failed:${key}:${key}-failed`, `failed:${key}:${key}-failed-no-task`];
  const byKey = (rows) => rows.sort(([a], [b]) => (a < b ? -1 : 1));
  const expected = (key, label) => keys(key).map((k) => [k, label, label]);
  assert.deepEqual(byKey(listed(await render(projects, { runs }))), byKey([...expected('shop', ['Shop &amp; Co']), ...expected('lab', ['Laboratory'])]));
  assert.deepEqual(byKey(listed(await render(projects, { runs, one: true }))), byKey(expected('shop', [])), 'the page of one project shows no label');
});

// DH-1737: a project's own Overview counts its tasks per open stage, each count linking Tasks, in place of the summary.
const STAGES = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'];
// DH-1886: the row is the shared stage strip, each tile linking its stage's column.
const stageRow = (body) => [...body.matchAll(/<a class="strip-tile[^"]*" href="([^"]*)"><span class="strip-name">(\w+)<\/span><span class="strip-count">(\d+)<\/span>/g)].map((m) => [m[2], m[3], m[1]]);

test('a project Overview shows a count per open stage, each linking its Tasks board, and no summary table; All projects keeps the summary', async () => {
  const tasks = [{ id: 'DH-10', title: 'Ten', stage: 'READY' }, { id: 'DH-11', title: 'Eleven', stage: 'VERIFY' }, { id: 'DH-12', title: 'Twelve', stage: 'DONE' }];
  const body = await render([shop()], { one: true, read: async () => ({ tasks }) });
  assert.deepEqual(stageRow(body), STAGES.map((s) => [s, s === 'READY' || s === 'VERIFY' ? '1' : '0', `/p/shop/tasks?layout=board#stage-${s}`]), 'the seven open stages in order, READY 1 and VERIFY 1');
  assert.ok(!body.includes('ov-summary'), 'no summary table on a project page');
  const all = await render([shop(), laboratory()]);
  assert.equal(summary(all).rows.length, 2, 'All projects keeps the summary table');
  // DH-2220: All projects draws each project's stage strip; the fake lists carry no stages, so every count is 0.
  assert.deepEqual(stageRow(all), ['shop', 'laboratory-of-long-names'].flatMap((key) => STAGES.map((s) => [s, '0', `/p/${key}/tasks?layout=board#stage-${s}`])), 'and one stage strip per project');
});

test('a project whose task list cannot be read says so in place of the stage row and still draws Needs you and Running now', async () => {
  const body = await render([shop()], { one: true, read: async () => { throw new Error('list-failure-marker'); } });
  assert.deepEqual(stageRow(body), [], 'no counts, never zeros');
  assert.match(body, /<section class="panel ov-stages"[^>]*>[\s\S]*?missing[\s\S]*?list-failure-marker[\s\S]*?<\/section>/, 'the row names the failed read');
  assert.match(body, /<section class="panel ov-needs" id="needs-you">/, 'Needs you is drawn');
  assert.match(body, /<section class="panel ov-running" id="running-now">/, 'Running now is drawn');
});

test('the summary numbers are drawn in the link colour', () => {
  const rule = (selector) => [...OVERVIEW_VIEW.style.matchAll(/^([^{@]+)\{([^}]*)\}$/gm)].filter(([, sel]) => sel.split(',').includes(selector)).map((m) => m[2]);
  // DH-1886: the stage counts' link colour is checked on the strip's style in test/ui-stage-strip.test.mjs.
  for (const selector of ['table.ov-table td.ov-num a']) {
    const decls = rule(selector);
    assert.ok(decls.length, `${selector} has a rule`);
    assert.ok(decls.some((d) => d.includes('color:var(--accent)')), `${selector} takes the link colour: ${decls}`);
    assert.ok(!decls.some((d) => d.includes('color:inherit')), `${selector} does not inherit the text colour: ${decls}`);
  }
});

// DH-1737 repair (stage names never break, tiles never narrower than their name) moved to test/ui-stage-strip.test.mjs.

test('Quality and cost is read only on demand: a default request calls no metrics read and draws no placeholder, ?quality=1 reads', async () => {
  const calls = [];
  const metrics = async (p, args) => { calls.push([p.key, args]); return new Promise(() => {}); };
  const body = await render([shop(), laboratory()], { metrics });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 0, 'no metrics read');
  assert.ok(!body.includes('ov-wait'), 'no placeholder');
  assert.match(body, /<h2>Quality and cost<\/h2>/, 'the closed section is there');
  assert.match(body, /href="\/overview\?quality=1[^"]*"/, 'and links ?quality=1 on its own address, a local link');
  assert.match(await render([shop()], { metrics, one: true }), /href="\/p\/shop\/overview\?quality=1[^"]*"/, 'a project page links its own address');
  const open = await render([shop(), laboratory()], { metrics, query: 'quality=1' });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.ok(calls.length > 0, 'the open section reads metrics');
  assert.ok(open.includes('ov-wait'), 'and keeps the place of the pending read');
});

// Owner look at 390 px (DH-1603 rejection): the fifth column sat off-screen in the scroll box. A phone-width rule makes
// each summary row a four-column grid, the project's name on its own line above its four values, so the panel's about
// 300 px hold all five columns (measured in Chromium at 390 and 360 px; tests run no browser, so the rule is pinned).
test('at phone width the summary holds all five columns: each row is a four-column grid under the project name', () => {
  const blocks = [...OVERVIEW_VIEW.style.matchAll(/@media \(max-width:(\d+)px\)\{((?:[^{}]*\{[^{}]*\})*)\}/g)];
  const narrow = blocks.find(([, , css]) => css.includes('table.ov-summary'));
  assert.ok(narrow, 'a narrow-width rule for the summary');
  assert.ok(Number(narrow[1]) >= 390 && Number(narrow[1]) < 1440, `it applies at 390 px and not at 1440 px: ${narrow[1]}`);
  const css = narrow[2];
  assert.match(css, /table\.ov-summary tr\{display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\)\}/, 'a row is four equal columns that may shrink');
  assert.match(css, /table\.ov-summary tr>:first-child\{grid-column:1\/-1/, 'the project cell and its header take a line of their own');
  assert.match(css, /table\.ov-summary,table\.ov-summary thead,table\.ov-summary tbody\{display:block\}/, 'the table box no longer sizes the columns to their widest words');
});
