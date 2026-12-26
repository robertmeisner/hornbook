// DH-1837: the run lists of hb ui (the Overview's Running now, Done and Failed attempts, the Workflows list and a task
// page's Workflow runs) read as two lines per run on a phone, keep short columns on one line on a wide window, name
// workflows without `hornbook-`, fold in the same table and count the rows they show. In-process over a bare project folder
// holding a run journal and run records; Archon's run list is a stub function and the page clock is injected. The page
// style is read from the shell's <style> block. No network, console, browser or real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { runsCard } from '../src/ui-tasks.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const MIN = 60000;
const NOW = Date.parse('2026-12-11T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A project folder: `recorded` settled runs ({ run, task, workflow, verdict, minutesAgo, provenance }) newest first, each
// with a run record, a launch row unless `task` is null; `running` runs Archon lists as running, each with a launch row.
function fixture(t, { recorded = [], running = [], done = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-run-lists-'));
  t.after(() => removeFolder(dir));
  fs.mkdirSync(path.join(dir, '.hornbook'));
  const rows = [];
  for (const r of running) rows.push({ launch: `l-${r.run}`, run: r.run, workflow: r.workflow, task: r.task });
  for (const r of recorded) {
    const artifacts = path.join(dir, 'artifacts', r.run);
    fs.mkdirSync(artifacts, { recursive: true });
    const end = NOW - r.minutesAgo * MIN;
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: r.run, workflow: r.workflow, verdict: r.verdict, startedAt: iso(end - 5 * MIN), completedAt: iso(end), ...(r.provenance ? { provenance: r.provenance } : {}) }));
    if (r.task) rows.push({ launch: `l-${r.run}`, run: r.run, workflow: r.workflow, task: r.task });
    rows.push({ run: r.run, workflow: r.workflow, verdict: r.verdict, at: iso(end), artifacts, usd: 1, tokens: 10 });
  }
  fs.writeFileSync(path.join(dir, '.hornbook', 'runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done, dir };
  const listed = running.map((r) => ({ id: r.run, status: 'running', workflow_name: r.workflow, started_at: iso(NOW - 3 * MIN), current_step_name: 'implement' }));
  return { project, ctx: { now: NOW, ownRuns: async () => ({ runs: listed }) } };
}
const titles = (ids) => async () => ({ tasks: ids.map((id) => ({ id, title: `Title ${id}` })) });
const overview = ({ project, ctx }, read = titles([])) => OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], query: new URLSearchParams(), ctx, projects: [project], read });
const workflows = ({ project, ctx }, q = '') => WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows'], query: new URLSearchParams(q), ctx });
const section = (body, cls) => body.slice(body.indexOf(`<section class="panel ${cls}"`)).split('</section>')[0];
const tablesOf = (html) => html.match(/<table\b[\s\S]*?<\/table>/g) ?? [];
const rowsOf = (html) => html.match(/<tr\b[^>]*>(?:(?!<\/tr>)[\s\S])*?<td[\s\S]*?<\/tr>/g) ?? [];
const text = (html) => html.replace(/<[^>]+>/g, '');

// The served page style and the bodies of its `@media <query>{...}` blocks.
const STYLE = (() => { const html = shell([{ key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], agentQueue: [] }], { key: 'shop', name: 'shop', ledger: 'abc' }, 'overview', '', { views: REGISTERED, pagePort: 4000, running: 0 }); return html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>')); })();
function media(query) {
  const out = [];
  for (let at = STYLE.indexOf(`@media ${query}{`); at >= 0; at = STYLE.indexOf(`@media ${query}{`, at + 1)) {
    let depth = 0;
    const start = STYLE.indexOf('{', at);
    for (let i = start; i < STYLE.length; i += 1) {
      if (STYLE[i] === '{') depth += 1;
      else if (STYLE[i] === '}' && (depth -= 1) === 0) { out.push(STYLE.slice(start + 1, i)); break; }
    }
  }
  return out.join('\n');
}
// The declarations of the rules whose selector list holds `selector` exactly.
const declarations = (css, selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => sel.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join(';');

const FIVE = async (t) => {
  const f = fixture(t, {
    running: [{ run: ID(1), workflow: 'hornbook-task', task: 'DH-7' }, { run: ID(9), workflow: 'hornbook-land' }],
    recorded: [{ run: ID(2), task: 'DH-7', workflow: 'hornbook-task', verdict: 'passed', minutesAgo: 30 }, { run: ID(3), task: 'DH-8', workflow: 'hornbook-groom', verdict: 'failed', minutesAgo: 40 }],
    done: [{ id: 'DH-7', outcome: 'accepted', at: iso(NOW - 10 * MIN) }],
  });
  const body = await overview(f, titles(['DH-7', 'DH-8']));
  return { 'Running now': section(body, 'ov-running'), Done: section(body, 'ov-done').split('<h3>Failed attempts</h3>')[0], 'Failed attempts': section(body, 'ov-done').split('<h3>Failed attempts</h3>')[1] ?? '', Workflows: await workflows(f), 'task page': runsCard(f.project, 'DH-7', [], f.ctx) };
};

test('every run list is a run-list table whose Task and Title cells lead, and on a phone its rows are two lines with no header', async (t) => {
  const lists = await FIVE(t);
  for (const [name, html] of Object.entries(lists)) {
    const found = tablesOf(html);
    assert.equal(found.length, 1, `${name}: one table`);
    assert.match(found[0], /^<table class="[^"]*\brun-list\b[^"]*">/, `${name}: the table is a run-list`);
    const rows = rowsOf(found[0]);
    assert.ok(rows.length > 0, `${name}: rows`);
    for (const row of rows) {
      assert.equal(row.includes('class="run-pick"'), name === 'Workflows');
      const cells = row.match(/<td\b[^>]*>/g);
      assert.match(cells[0], /\brun-lead\b/, `${name}: the first cell leads`);
      // DH-2876: Done leads with when the task was finished.
      const from = name === 'Done' ? 1 : 0;
      assert.equal(/\bov-finished\b/.test(cells[0]), name === 'Done', `${name}: only Done leads with Finished`);
      assert.match(cells[from], /\brun-lead\b/, `${name}: the Task cell leads`);
      const titled = /\bov-title\b/.test(cells[from + 1]);
      assert.equal(/\brun-lead\b/.test(cells[from + 1]), titled, `${name}: the Title cell, where there is one, leads too`);
      assert.ok(cells.slice(from + (titled ? 2 : 1)).every((c) => !/\brun-lead\b/.test(c)), `${name}: no other cell leads`);
    }
  }
  const phone = media('(max-width:760px)');
  assert.match(declarations(phone, 'table.run-list thead'), /display:none/, 'no header row on a phone');
  for (const sel of ['table.run-list', 'table.run-list tbody', 'table.run-list tr']) assert.match(declarations(phone, sel), /display:block/, `${sel} is a block, so nothing scrolls sideways`);
  assert.match(declarations(phone, 'table.run-list td'), /display:inline/, 'cells flow as lines');
  assert.match(declarations(phone, 'table.run-list td.run-lead:not(:has(+td.run-lead))::after'), /content:"\\A";white-space:pre/, 'the lead cells end line one');
  assert.match(declarations(phone, 'table.run-list td:not(.run-lead)'), /color:var\(--muted\)/, 'line two is muted');
  assert.match(phone, /td:not\(\.run-lead\):not\(:has\(>\.dash:only-child\)\)~td:not\(\.run-lead\):not\(:has\(>\.dash:only-child\)\)::before\{content:" · "[;}]/, 'line two is joined by " · "');
  assert.match(declarations(phone, 'table.run-list td:not(.run-lead):has(>.dash:only-child)'), /display:none/, 'a dash-only cell is left out');
});

test('on a wide window every run-list cell but Title, Step and Reason stays on one line', async (t) => {
  const wide = media('(min-width:761px)');
  assert.match(declarations(wide, 'table.run-list td:where(:not(.ov-title):not(.ov-reason):not(.run-step))'), /white-space:nowrap/);
  const lists = await FIVE(t);
  assert.match(lists['Failed attempts'], /<td class="ov-reason">/, 'the Reason cell is the one Failed attempts wraps');
  assert.match(lists.Done, /<td class="ov-title run-lead">Title DH-7<\/td>/, 'the Title cell is the one Done wraps');
});

test('a workflow reads without "hornbook-" in run rows and filter chips, its full name first on hover', async (t) => {
  const f = fixture(t, { recorded: [{ run: ID(10), task: 'DH-1', workflow: 'hornbook-task', verdict: 'passed', minutesAgo: 5 }, { run: ID(11), task: 'DH-2', workflow: 'deploy', verdict: 'passed', minutesAgo: 6 }] });
  const body = await workflows(f);
  const link = (id) => new RegExp(`<a class="run-link" href="/p/shop/workflows/run/${id}" title="([^"]*)">([^<]*)</a>`).exec(body);
  assert.equal(link(ID(10))[2], 'task');
  assert.match(link(ID(10))[1], /^hornbook-task · Run /, 'the hover text starts with the full name');
  assert.equal(link(ID(11))[2], 'deploy', 'another name is unchanged');
  const chips = body.slice(body.indexOf('aria-label="Workflow"')).split('</div>')[0];
  assert.deepEqual([...chips.matchAll(/<a class="fchip"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]), ['All', 'deploy', 'task']);
  assert.match(chips, /<a class="fchip" href="[^"]*workflow=hornbook-task"[^>]* title="hornbook-task"/, 'the chip names the full workflow on hover');
  const done = await overview(fixture(t, { recorded: [{ run: ID(12), task: 'DH-3', workflow: 'hornbook-task', verdict: 'failed', minutesAgo: 5 }], done: [{ id: 'DH-3', outcome: 'accepted', at: iso(NOW) }] }));
  assert.equal((done.match(/<a class="run-link" href="[^"]*" title="hornbook-task · Run [^"]*">task<\/a>/g) ?? []).length, 2, 'Done and Failed attempts name it alike');
});

test('"Show N more" hides the rows past the first 8 in the same table', async (t) => {
  const f = fixture(t, { recorded: Array.from({ length: 30 }, (_, i) => ({ run: ID(100 + i), task: 'DH-1', workflow: 'hornbook-task', verdict: 'passed', minutesAgo: 10 + i })) });
  const body = await workflows(f);
  const found = tablesOf(body).filter((x) => x.startsWith('<table class="runs'));
  assert.equal(found.length, 1, 'one runs table');
  assert.equal(rowsOf(found[0]).length, 25, 'the page of 25 runs');
  const rest = /<tbody class="run-rest">([\s\S]*?)<\/tbody>/.exec(found[0]);
  assert.equal(rowsOf(rest[1]).length, 17, '17 rows are hidden');
  assert.match(body, /<\/table><\/div><details class="fold run-more" data-key="fold:runs"><summary>Show 17 more<\/summary><\/details><\/div>/, 'a closed toggle after the table, with a stable key');
  assert.match(declarations(STYLE, '.run-fold:has(>details.run-more:not([open])) tbody.run-rest'), /display:none/, 'the hidden rows show when it opens');

  const done = Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i + 1}`, outcome: 'accepted', at: iso(NOW - i * MIN) }));
  const landed = section(await overview(fixture(t, { done }), titles(done.map((d) => d.id))), 'ov-done');
  assert.equal(tablesOf(landed).length, 1, 'one Done table');
  assert.equal(rowsOf(/<tbody class="run-rest">([\s\S]*?)<\/tbody>/.exec(landed)[1]).length, 4, '4 rows are hidden');
  assert.match(landed, /<summary>Show 4 more<\/summary>/);
});

test('the Workflows range line counts runs in progress, and a filter nothing matches shows one line', async (t) => {
  const f = fixture(t, {
    running: [{ run: ID(51), workflow: 'hornbook-task', task: 'DH-1' }],
    recorded: Array.from({ length: 24 }, (_, i) => ({ run: ID(400 + i), task: 'DH-9', workflow: 'hornbook-groom', verdict: 'passed', minutesAgo: 10 + i })),
  });
  const running = await workflows(f, 'verdict=running');
  assert.match(running, /Runs 1–1 of 1, filtered from 25\./);
  assert.ok(!running.includes('No recorded runs match'), 'no line says nothing matches above the run it lists');
  const all = await workflows(f);
  assert.match(all, /Runs 1–25 of 25\./, 'page 1 counts the run in progress among its rows');
  const none = await workflows(f, 'task=DH-77');
  const live = none.slice(none.indexOf('<div data-live="runs">')).split('</div>')[0];
  assert.equal(text(live), 'No runs match these filters. Show all runs', 'only the one line');
});

test('a recorded run that names its task only in its provenance links that task', async (t) => {
  const f = fixture(t, { recorded: [{ run: ID(60), task: null, workflow: 'hornbook-groom', verdict: 'passed', minutesAgo: 5, provenance: { task: 'DH-1766' } }] });
  const body = await workflows(f);
  const row = body.slice(body.indexOf(`data-run="${ID(60)}"`)).split('</tr>')[0];
  assert.match(row, /<td class="run-lead"><a class="task-link" href="\/p\/shop\/task\/DH-1766">DH-1766<\/a><\/td>/);
});
