import { launch } from './ui-model-fixture.mjs';
// DH-1766: one run row on the Workflows list and a task page's Workflow runs, with one time form. In-process over a bare project folder holding a run journal and one run record; Archon's run list is a stub
// function and the page clock is injected. No network, console, browser or real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setEnv } from './archon-homes-fixture.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { RUN_HEADERS, RUN_TABLE_STYLE, runCells, settledRow, taskRunsTable } from '../src/ui-run-row.mjs';
import { duration } from '../src/ui-flow.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { runsCard } from '../src/ui-tasks.mjs';

const MIN = 60000;
const AT = Date.parse('2026-12-09T04:10:00.000Z');
const NOW = AT + 9 * MIN + 35000;
const ACTIVE = '11111111-2222-4333-8444-555566667777';
const SETTLED = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeffff0000';
const EXACT = '9 Dec 2026, 04:10 UTC';

// A project whose journal launched ACTIVE for DH-7 (Archon lists it as running, started at AT) and settled SETTLED for
// DH-7 at AT after 9 min 35 s.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-run-row-'));
  t.after(() => removeFolder(dir));
  fs.mkdirSync(path.join(dir, '.hornbook'));
  const artifacts = path.join(dir, 'artifacts', SETTLED);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: SETTLED, workflow: 'hornbook-groom', verdict: 'passed', startedAt: new Date(AT - 575000).toISOString(), completedAt: new Date(AT).toISOString() }));
  fs.writeFileSync(path.join(dir, '.hornbook', 'runs.jsonl'), [
    { launch: 'l-1', run: ACTIVE, workflow: 'hornbook-task', task: 'DH-7' },
    { launch: 'l-2', run: SETTLED, workflow: 'hornbook-groom', task: 'DH-7' },
    { run: SETTLED, workflow: 'hornbook-groom', verdict: 'passed', at: new Date(AT).toISOString(), artifacts, usd: 0, tokens: 0 },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const project = { key: 'shop', name: 'shop', dir };
  const running = { id: ACTIVE, status: 'running', workflow_name: 'hornbook-task', started_at: new Date(AT).toISOString(), current_step_name: 'implement' };
  const ctx = { now: NOW, ownRuns: async () => ({ runs: [running] }) };
  return { project, ctx };
}

const pages = async ({ project, ctx }) => ({
  workflows: await WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows'], query: new URLSearchParams(), ctx }),
  task: runsCard(project, 'DH-7', [], ctx),
});
// The <td> cells of the first table row that links the run's page.
const cellsOf = (html, id) => {
  const at = html.indexOf(`/workflows/run/${id}"`);
  assert.ok(at > 0, `the page lists run ${id}`);
  const row = html.slice(html.lastIndexOf('<tr', at), html.indexOf('</tr>', at));
  return [...row.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0]);
};
const text = (html) => html.replace(/<[^>]+>/g, '');

test('the shared row draws a run as six cells, its run id in the workflow link\'s title', () => {
  const project = { key: 'shop' };
  const row = { run: ACTIVE, attempt: 2, task: 'DH-7', workflow: 'hornbook-task', verdict: 'running', status: 'running', active: true, started: AT, at: new Date(AT).toISOString(), step: 'implement' };
  const cells = runCells(project, row, NOW);
  assert.deepEqual(RUN_HEADERS, ['Task', 'Workflow', 'State', 'Step', 'When', 'Elapsed']);
  assert.equal(cells.length, 6);
  assert.match(cells[0], /href="\/p\/shop\/task\/DH-7">DH-7<\/a>/, 'Task links the task');
  // DH-1837: the workflow reads without `hornbook-`, its full name first on hover.
  assert.ok(cells[1].includes(`href="/p/shop/workflows/run/${ACTIVE}" title="hornbook-task · Run ${ACTIVE} attempt 2 · Archon status: running">task</a>`), 'Workflow links the run page, the run id and attempt on hover');
  assert.match(cells[2], /<span class="sign sign-running">.*Running<\/span>/, 'State is the shared sign');
  assert.match(cells[3], /<span class="live-dot" aria-hidden="true"><\/span>implement<\/td>$/, 'Step names the current step');
  assert.match(cells[4], /^<td class="when"><time [^>]*>9\u00a0min ago<\/time><\/td>$/, 'When is relative');
  assert.ok(cells[5].includes(`<time class="ticking" datetime="${new Date(AT).toISOString()}">9\u00a0min 35\u00a0s</time>`), 'Elapsed counts from the start');
});

// DH-2897: a run names its task from the task list the panel keeps, where it is there.
test('the title of the task stands under its number in a run row, and a row without one is as before', () => {
  const project = { key: 'shop' }, row = { run: SETTLED, task: 'DH-7', workflow: 'hornbook-groom', verdict: 'passed', at: new Date(AT).toISOString() };
  const link = '<a class="task-link" href="/p/shop/task/DH-7">DH-7</a>';
  assert.equal(runCells(project, { ...row, title: 'Seven <b>& more' }, NOW)[0], `<td class="run-lead">${link} <span class="run-title">Seven &lt;b&gt;&amp; more</span></td>`);
  for (const title of [undefined, null, '']) assert.equal(runCells(project, { ...row, title }, NOW)[0], `<td class="run-lead">${link}</td>`);
});

test('the Workflows list and the page of a run name the task once its list is there, and wait for none', async (t) => {
  const { project, ctx } = fixture(t);
  project.ledger = 'f'.repeat(40);
  const draw = async (read, ...rest) => WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows', ...rest], query: new URLSearchParams(), ctx, read });
  const asked = [];
  const list = async (_, args) => { asked.push(args.join(' ')); return { tasks: [{ id: 'DH-7', title: 'Seven' }] }; };
  const title = '<span class="run-title">Seven</span>';
  assert.equal((await draw(list)).split(title).length - 1, 2, 'both rows');
  assert.ok((await draw(list, 'run', SETTLED)).match(/<p class="run-summary">[\s\S]*?<\/p>/)[0].includes(`DH-7</a> ${title}`), 'the page of a run');
  assert.deepEqual([...new Set(asked)], [`list --all --ref ${project.ledger} --no-fetch`], 'the list with every task, which the panel keeps');
  for (const [name, read] of [['not there yet', () => new Promise(() => {})], ['not readable', async () => { throw new Error('no ledger'); }]]) {
    for (const rest of [[], ['run', SETTLED]]) {
      const html = await draw(read, ...rest);
      assert.ok(html.includes('>DH-7</a>') && !html.includes('class="run-title"'), `a list that is ${name}`);
    }
  }
});

test('the Workflows list and a task page draw the same run with the same six cells', async (t) => {
  const got = await pages(fixture(t));
  const shared = (id) => {
    const cells = cellsOf(got.workflows, id);
    const control = `<button type="button" class="run-pick" aria-expanded="false" aria-label="Steps of run ${id}">Steps</button>`;
    assert.ok(cells.pop().includes(control));
    return cells;
  };
  const settled = shared(SETTLED);
  assert.deepEqual(cellsOf(got.task, SETTLED).slice(0, 6), settled.slice(0, 6), 'the task page and the Workflows list draw the settled run alike');
  assert.equal(settled.length, 8, 'the Workflows list adds Tokens and Cost after the six cells');
  assert.match(got.task, /<table class="runs task-runs run-list"><thead><tr><th>Task<\/th><th>Workflow<\/th><th>State<\/th><th>Step<\/th><th>When<\/th><th>Elapsed<\/th><\/tr>/, 'the task page lists its runs as a table');
  // The same run through the task page's own path: the History's runs as settled rows.
  const project = { key: 'shop' };
  assert.deepEqual(taskRunsTable(project, [settledRow({ run: SETTLED, workflow: 'hornbook-groom', verdict: 'passed', at: new Date(AT).toISOString() })], NOW).match(/<td class="when">[\s\S]*?<\/td>/)[0], settled[4], 'a History run has the same When');
});

// DH-1683: a thin bar of the time so far against the workflow's usual time.
test('a run in progress has a bar against its usual time, amber and by how much past it, none without a usual time, and a paused one no pulsing dot', () => {
  const HOUR = 60 * MIN, row = (more) => { const cells = runCells({ key: 'shop' }, { run: ACTIVE, task: 'DH-7', workflow: 'hornbook-task', verdict: 'running', active: true, started: AT, at: new Date(AT).toISOString(), step: 'implement', usualMs: HOUR, ...more }, AT + 30 * MIN); return { step: cells[3], elapsed: cells[5] }; };
  const counts = (start, shown) => `<time class="ticking" datetime="${new Date(start).toISOString()}">${shown}</time>`, bar = (width) => `<span class="ov-bar" role="img" aria-label="usual 1 h 00 min"><span style="width:${width}%"></span></span>`;
  assert.equal(row({}).elapsed, `<td class="run-elapsed">${counts(AT, '30\u00a0min 00\u00a0s')}<span class="ov-usual" title="usual 1 h 00 min">${bar('50.0')}</span></td>`, 'half of the usual time');
  const late = row({ started: AT - HOUR }).elapsed;
  assert.ok(late.includes(`<span class="ov-usual over" title="usual 1 h 00 min, over usual by 30 min 00 s">${bar('100.0')}`), late);
  assert.match(text(late), /over usual by 30\u00a0min 00\u00a0s/);
  assert.match(RUN_TABLE_STYLE, /^\.ov-usual\.over \.ov-bar>span\{(?:[^}]*;)?background:var\(--warn\)[;}]/m, 'past the usual time the bar is amber');
  assert.match(RUN_TABLE_STYLE, /^\.ov-bar\+\.ov-over\{(?:[^}]*;)?color:var\(--warn\)[;}]/m, 'and so is the note after it');
  assert.equal(row({ usualMs: null }).elapsed, `<td class="run-elapsed">${counts(AT, '30\u00a0min 00\u00a0s')}</td>`, 'no bar without a usual time');
  const paused = row({ verdict: 'paused', step: 'approve', started: AT + 10 * MIN });
  assert.equal(paused.step, '<td class="run-step">approve</td>', 'a paused run is not moving');
  assert.match(paused.elapsed, /class="ticking".*width:33\.3%/, 'its clock and bar stay');
});

test('the duration helper reads 45 s, 9 min 35 s and 1 h 05 min', () => {
  assert.equal(duration(45000), '45 s');
  assert.equal(duration(575000), '9 min 35 s');
  assert.equal(duration(3900000), '1 h 05 min');
});

test('on an injected clock When reads 9 min ago with the exact UTC time on hover, and no row shows a raw date or a short id', async (t) => {
  const got = await pages(fixture(t));
  for (const [page, id, word] of [['workflows', ACTIVE, 'Started'], ['workflows', SETTLED, 'Ended'], ['task', SETTLED, 'Ended']]) {
    const cells = cellsOf(got[page], id);
    assert.equal(cells[4], `<td class="when"><time datetime="${new Date(AT).toISOString()}" title="${word} ${EXACT}">9\u00a0min ago</time></td>`, `${page}: When of ${id}`);
    const shown = text(cells.join(''));
    assert.ok(!/\d{4}-\d\d-\d\dT\d\d:\d\d/.test(shown), `${page}: no raw ISO date shows: ${shown}`);
    assert.ok(!shown.includes(id.slice(0, 8)), `${page}: no 8-character run id shows: ${shown}`);
    assert.ok(cells[5].includes('9\u00a0min 35\u00a0s'), `${page}: Elapsed reads 9 min 35 s`);
  }
});

// DH-1837: a run list folds its rows past eight into the same table; the toggle carries its own key so the live
// update keeps it open, opens itself when asked, and a list drawn without a limit has no toggle at all.
test('runList folds rows past eight into one table behind a keyed toggle that can start open', async () => {
  const { runList } = await import('../src/ui-run-row.mjs');
  const rows = Array.from({ length: 11 }, (_, i) => `<tr><td class="run-lead">T${i}</td></tr>`);
  const closed = runList('runs', ['Task'], rows, { box: 'runs-scroll', key: 'fold:runs' });
  assert.equal((closed.match(/<table\b/g) || []).length, 1, 'one table holds every row');
  assert.equal((closed.split('<tbody class="run-rest">')[0].match(/<tr><td/g) || []).length, 8, 'eight rows before the folded part');
  assert.match(closed, /<details class="fold run-more" data-key="fold:runs"><summary>Show 3 more<\/summary><\/details>/, 'the toggle is closed, keyed and names the rest');
  assert.match(runList('runs', ['Task'], rows, { box: 'runs-scroll', key: 'fold:runs', open: true }), /<details class="fold run-more" data-key="fold:runs" open>/, 'the toggle opens when the selected run is folded');
  const whole = runList('runs', ['Task'], rows, { box: 'runs-scroll', key: 'fold:running', limit: Infinity });
  assert.ok(!whole.includes('<details') && !whole.includes('run-rest'), 'a list without a limit draws no toggle');
});

// DH-1899: on a phone line two breaks between facts, never inside a time, a date or a duration.
test('on a phone a run list keeps each time, date and duration on one line and still breaks between facts', async () => {
  const { RUN_LIST_STYLE } = await import('../src/ui-run-row.mjs');
  const phone = RUN_LIST_STYLE.split('@media (max-width:760px){')[1];
  const rules = [...phone.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, decl], at) => ({ sels: sel.trim().split(','), decl, at }));
  // [classes and pseudo-classes, types and pseudo-elements] of one selector; no ids in these rules.
  const rank = (s) => [(s.match(/[.:](?!:)[\w-]+/g) || []).length - (s.match(/::[\w-]+/g) || []).length, (s.match(/(^|[\s>+~(])[a-z]+/g) || []).length + (s.match(/::[\w-]+/g) || []).length];
  const outranks = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1]);
  const wrap = rules.find((r) => r.sels.includes('table.run-list td') && /white-space:normal/.test(r.decl));
  assert.ok(wrap, 'every run-list cell wraps on a phone');
  // A settled run's Elapsed is plain text (no <time>), so its cell keeps it whole: the cell itself, or since DH-1945 the
  // cell without the usual-time note.
  const settled = ['table.run-list td.run-elapsed', 'table.run-list td.run-elapsed:not(:has(.ov-usual))'];
  for (const targets of [['table.run-list time'], settled, ['table.run-list td.ov-nowrap']]) {
    const keep = rules.find((r) => /white-space:nowrap/.test(r.decl) && r.sels.some((s) => targets.includes(s)));
    assert.ok(keep, `${targets.join(' or ')} stays on one line`);
    const target = keep.sels.find((s) => targets.includes(s));
    assert.ok(keep.at > wrap.at && outranks(rank(target), rank('table.run-list td')), `${target} outranks the rule that wraps every cell`);
  }
  const sep = rules.find((r) => /content:" · "/.test(r.decl));
  assert.match(sep.decl, /white-space:normal/, 'the " · " between facts is still a place to break');
});

// DH-1945: on a phone an Elapsed cell holding the usual-time bar and "over usual by 48 min 42 s" note wraps, so they drop
// under the time instead of running off the row; the time and the note's own duration stay whole, and wider every rule
// outside the phone block holds.
test('on a phone the Elapsed cell lets its usual-time note wrap under the time, and wider it stays on one line', async () => {
  const { RUN_LIST_STYLE } = await import('../src/ui-run-row.mjs');
  const [wide, phone] = RUN_LIST_STYLE.split('@media (max-width:760px){');
  const nowrap = [...phone.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , decl]) => /white-space:nowrap/.test(decl)).flatMap(([, sel]) => sel.trim().split(','));
  assert.ok(nowrap.includes('table.run-list time'), 'the time itself stays in one piece');
  const usualCell = nowrap.filter((s) => /run-elapsed|\.ov-usual/.test(s) && !s.includes(':not(:has(.ov-usual))'));
  assert.deepEqual(usualCell, [], 'no phone nowrap rule holds an Elapsed cell with its usual-time note on one line');
  assert.ok(nowrap.includes('table.run-list .ov-over') || nowrap.includes('.ov-over'), `the note's own duration stays in one piece: ${nowrap.join(', ')}`);
  assert.equal(wide.trim(), [
    '.run-fold:has(>details.run-more:not([open])) tbody.run-rest{display:none}',
    'details.run-more>summary{margin:8px 0 0}',
    'table.run-list td.run-step{white-space:normal;overflow-wrap:break-word}',
    '@media (min-width:761px){table.run-list td:where(:not(.ov-title):not(.ov-reason):not(.run-step)){white-space:nowrap}}',
  ].join('\n'), 'the rules outside the phone block are unchanged, the Elapsed cell kept on one line on a wide window');
});

test('the list follows the verified launch across parallel steps with detail only for the selected run', async t => {
  const f = fixture(t);
  const { dir } = f.project;
  launch(dir, ACTIVE);
  const run = (await f.ctx.ownRuns()).runs[0];
  f.ctx.ownRuns = async () => ({ runs: [run] });
  const reads = [];
  f.ctx.runState = (project, id) => { reads.push(['workflows', project.key, id]); };
  // DH-2876, DH-2942: the list asks a reader of its own, so the run's page never shows an older state because of it.
  f.ctx.stepStates = (project, id) => { reads.push(['strip', project.key, id]); return null; };
  for (const ids of [null, ['review', 'audit']]) {
    run.active_nodes = ids;
    const row = text(cellsOf((await pages(f)).workflows, ACTIVE).join(''));
    if (!ids) assert.match(row, /implement · planned gpt-6.3-astra, assigned low/);
    else assert.match(row, /review · planned gpt-6.3-astra, assigned high.*audit · planned other, assigned low/);
  }
  const of = (page) => reads.filter(([from]) => from === page).map(([, ...read]) => read);
  assert.deepEqual(of('workflows'), [['shop', ACTIVE], ['shop', ACTIVE]], 'one selected run per Workflows render');
  assert.deepEqual(of('strip'), [['shop', ACTIVE], ['shop', ACTIVE]], 'and its steps once per list, from the shared reader');
});

// DH-2878: a build whose second review failed, as hb records one: of the third round only the closing check ran.
test('a stopped build names the round its last review ran in and the step it failed at', async (t) => {
  const { project, ctx } = fixture(t);
  setEnv(t, 'ARCHON_HOME', project.dir);
  const run = 'cccccccc-bbbb-4ccc-8ddd-eeeeffff0000', artifacts = path.join(project.dir, 'artifacts', 'runs', run);
  const nodes = { implement: 'completed', 'review-r1': 'completed', 'fix-r1': 'completed', 'review-cycle-check-r1': 'completed', 'review-r2': 'failed', 'fix-r2': 'skipped', 'review-cycle-check-r2': 'failed',
    'review-r3': 'skipped', 'fix-r3': 'skipped', 'review-cycle-check-r3': 'failed', 'review-cycle': 'failed' };
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run, workflow: 'hornbook-task', status: 'failed', nodes }));
  fs.appendFileSync(path.join(project.dir, '.hornbook', 'runs.jsonl'), [{ launch: 'l-3', run, workflow: 'hornbook-task', task: 'DH-7' }, { run, workflow: 'hornbook-task', verdict: 'blocked', at: new Date(AT).toISOString(), artifacts }].map((r) => `${JSON.stringify(r)}\n`).join(''));
  const got = await pages({ project, ctx });
  for (const page of ['workflows', 'task']) assert.equal(cellsOf(got[page], run)[3], '<td class="run-step">review-r2</td>', `${page}: the failed step stands where a dash was`);
  assert.match(cellsOf(got.workflows, SETTLED)[3], /class="dash"/, 'a passed run is at no step');
  const body = await WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows', 'run', run], query: new URLSearchParams(), ctx });
  const summary = text(body.match(/<p class="run-summary">([\s\S]*?)<\/p>/)[1]);
  assert.match(summary, /^Build of DH-7 · round 2\b/, 'round 3 did not run');
});
