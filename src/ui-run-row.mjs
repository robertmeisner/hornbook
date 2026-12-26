// DH-1766: one run row for every page that lists runs (the Workflows list and a task page's Workflow runs): six cells,
// Task, Workflow, State, Step, When and Elapsed, drawn the same way wherever the run appears. A page may add cells after
// them (the Workflows list adds Tokens and Cost) or beside the task.
// When is relative ('9 min ago'): an active run's start, a settled run's end, the exact UTC time on hover; durations use
// the shared form ('9 min 35 s', src/ui-flow.mjs).
// DH-1837: every run list is a `run-list` table whose lead cells (Task, and Title where it has one) are `run-lead`; on a
// phone each run reads as two lines (RUN_LIST_STYLE), and rows past the first 8 sit hidden in the same table.
import { ago, dash, escapeHtml as esc, label, sign, taskLink } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { unitsJoined } from './ui-numbers.mjs';

export const RUN_HEADERS = ['Task', 'Workflow', 'State', 'Step', 'When', 'Elapsed'];
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const runHref = (project, id) => `/p/${encodeURIComponent(project.key)}/workflows/run/${encodeURIComponent(id)}`;
// DH-1472: the run id, its attempt and, where Archon lists the run, its own status are the workflow link's tooltip.
export const idTitle = (id, attempt, status) => `Run ${id}${attempt ? ` attempt ${attempt}` : ''}${status ? ` · Archon status: ${status}` : ''}`;
// DH-1837: a workflow as a run list names it, without the shared `hornbook-` prefix (hornbook-task reads `task`).
export const workflowName = (name) => (typeof name === 'string' && name.startsWith('hornbook-') && name.length > 9 ? name.slice(9) : name);
// A run's workflow link: the short name, the full name first in its hover text, then `more` (the run id, DH-1472).
// DH-2881: without `href` the same words as plain text, for a run no project of this page holds.
export const workflowLink = (href, workflow, more = '') => `<${href ? `a class="run-link" href="${href}"` : 'span'} title="${esc([workflow, more].filter(Boolean).join(' · '))}">${esc(workflowName(workflow) ?? 'unnamed workflow')}</${href ? 'a' : 'span'}>`;
// DH-2897: a task's title beside or under its number, or nothing where the page holds none.
export const taskTitle = (title) => (title ? ` <span class="run-title">${esc(title)}</span>` : '');
// A run's task as its row's lead cell, linked on project `key`; plain text without one (DH-2881).
// DH-2932: `beside` is markup that stands right after the number, above the title.
export const taskCell = (key, task, title, beside = '') => `<td class="run-lead">${typeof task !== 'string' || !TASK.test(task) ? dash('no task recorded') + beside : `${key ? taskLink(key, task) : esc(task)}${beside}${taskTitle(title)}`}</td>`;
// A run in progress whose time counts: Archon has a start for it and it is not paused.
export const counts = (r) => Boolean(r?.active) && Number.isFinite(r.started) && r.verdict !== 'paused';
// DH-1682: a running run's step follows the shared pulsing dot.
const LIVE = '<span class="live-dot" aria-hidden="true"></span>';

// DH-2942: a time of a run row, which may break between its parts and never between a number and its unit.
const joined = (text) => unitsJoined(esc(text));

// DH-1683: a thin bar of the time so far against the workflow's usual time, amber past it with by how much; none without
// a usual time. Its accessible text and tooltip name the usual time. The landing page shows it for a running check too.
export function usualBar(spent, usualMs) {
  if (!(usualMs > 0) || !Number.isFinite(spent)) return '';
  const label = `usual ${duration(usualMs)}`;
  const over = spent > usualMs ? `over usual by ${duration(spent - usualMs)}` : '';
  const fill = Math.min(100, Math.max(0, (spent / usualMs) * 100)).toFixed(1);
  return `<span class="ov-usual${over ? ' over' : ''}" title="${esc(over ? `${label}, ${over}` : label)}"><span class="ov-bar" role="img" aria-label="${esc(label)}"><span style="width:${fill}%"></span></span>${over ? `<span class="ov-over">${joined(over)}</span>` : ''}</span>`;
}

// A recorded (settled) run as a row: a recordedRow of src/ui-workflows.mjs or a run the History names (src/ui-history.mjs);
// `status` is Archon's own status where Archon lists it. DH-2878: `step` is the step a stopped run failed at.
export const settledRow = (r, status) => ({
  run: r.run, attempt: r.attempt ?? null, task: r.task ?? null, workflow: r.workflow ?? null, verdict: r.verdict ?? null, status, active: false, at: r.at ?? null,
  step: r.step ?? 'not read', unread: r.verdict === 'passed' ? 'a finished run is at no step' : r.recordStatus && r.recordStatus !== 'readable' ? `no run record (${r.recordStatus})` : 'the run record names no failed step', tokens: r.tokens ?? null, usd: r.usd ?? null,
  elapsed: duration(r.durationMs ?? NaN), elapsedWhy: r.recordStatus === 'readable' ? 'the run record holds no start or end time'
    : r.recordStatus ? `no run record (${r.recordStatus})` : 'the run journal does not record this run',
});

// The six cells of one run as <td> markup. r: { run, attempt, task, title, beside, workflow, verdict, status, active, started (ms), at
// (ISO: the start of an active run, the end of a settled one), step, unread, elapsed, elapsedWhy, usualMs }; now: ms.
export function runCells(project, r, now) {
  // DH-1683: a paused run has no dot, but its clock and bar stay.
  const live = counts(r), timed = Boolean(r.active) && Number.isFinite(r.started);
  const step = r.step === null || r.step === undefined ? dash('no step recorded') : r.step === 'not read' ? dash(r.unread ?? 'not read') : `${live ? LIVE : ''}${esc(r.step)}`;
  const elapsed = timed ? `<time class="ticking" datetime="${new Date(r.started).toISOString()}">${joined(duration(Math.max(0, now - r.started)))}</time>${usualBar(now - r.started, r.usualMs)}`
    : r.elapsed ? joined(r.elapsed) : dash(r.elapsedWhy ?? 'no start or end time recorded');
  return [
    taskCell(project.key, r.task, r.title, r.beside),
    `<td>${workflowLink(runHref(project, r.run), r.workflow, idTitle(r.run, r.attempt, r.status))}</td>`,
    `<td>${r.verdict ? sign(r.verdict) : dash('no verdict recorded yet')}</td>`,
    `<td class="run-step">${step}</td>`,
    `<td class="when">${ago(r.at, now, r.active ? 'Started' : 'Ended').replace(/>[^<]+</, unitsJoined)}</td>`,
    `<td class="run-elapsed">${elapsed}</td>`,
  ];
}

// A run list: a `run-list` table in its scroll box (`box`), its rows past the first `limit` in a second body hidden behind
// "Show N more" after the table, so the columns stay aligned. The toggle carries `key` for the live update (src/ui-live.mjs
// keeps a details element's open state by key) and opens when `open`; without :has() every row shows.
export const FOLD_AT = 8;
export function runList(cls, headers, rows, { box, key, open = false, limit = FOLD_AT }) {
  const rest = rows.slice(limit);
  const tbody = (part, c = '') => `<tbody${c}>${part.join('')}</tbody>`;
  const boxed = `<div class="${box}"><table class="${esc(`${cls} run-list`)}"><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>${tbody(rows.slice(0, limit))}${rest.length ? tbody(rest, ' class="run-rest"') : ''}</table></div>`;
  return rest.length ? `<div class="run-fold">${boxed}<details class="fold run-more" data-key="${esc(key)}"${open ? ' open' : ''}><summary>Show ${rest.length} more</summary></details></div>` : boxed;
}

// One group of filter chips over a run list (DH-1472): `All` and a link per value; `href(value)` is its address (null for
// All), `name(value)` its words, `current` the chosen value, `all` the words of the first link. DH-2881: shared by Workflows and Runs on all systems.
export function chipGroup(title, values, current, href, name = (v) => v, all = 'All') {
  const link = (v, text) => `<a class="fchip" href="${href(v)}"${text !== v && v ? ` title="${esc(v)}"` : ''}${(current ?? null) === v ? ' aria-current="true"' : ''}>${esc(text)}</a>`;
  return `<div class="fchips" role="group" aria-label="${title}">${label(title)}${link(null, all)}${values.map((v) => link(v, name(v))).join('')}</div>`;
}

// The line that says which runs a page of a list shows, with its Previous and Next links (null for none).
export const pagerLine = (range, prev, next) => `<nav class="pager"><span class="muted">${esc(range)}.</span>${prev ? ` <a rel="prev" href="${prev}">Previous</a>` : ''}${next ? ` <a rel="next" href="${next}">Next</a>` : ''}</nav>`;

// A task page's Workflow runs: the task's settled runs as a table of the six cells, newest first, or one empty line.
export const taskRunsTable = (project, rows, now) => (rows.length
  ? runList('runs task-runs', RUN_HEADERS, rows.map((r) => `<tr data-run="${esc(r.run)}">${runCells(project, r, now).join('')}</tr>`), { box: 'runs-scroll', key: 'fold:task-runs', limit: Infinity })
  : '<p class="empty">No recorded runs for this task.</p>');

// The table and the usual-time bar of a run row, before the styles of the pages that list runs (DH-3004).
export const RUN_TABLE_STYLE = `
.ov-label{display:none}
@media (max-width:760px){.ov-label{display:inline}}
.ov-title{overflow-wrap:anywhere}
.ov-title .media-kind{display:inline-flex;vertical-align:middle;margin-left:4px}
.ov-nowrap{white-space:nowrap}
.ov-usual{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;margin-top:4px}
.ov-bar{display:block;flex:1 0 4em;max-width:8em;height:4px;border-radius:var(--radius-pill);background:var(--line);overflow:hidden}
.ov-bar>span{display:block;height:100%;border-radius:inherit;background:var(--chroma)}
.ov-usual.over .ov-bar>span{background:var(--warn)}
.ov-bar+.ov-over{font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--warn)}
.ov-scroll{overflow-x:auto;max-width:100%}
table.ov-table{width:100%;border-collapse:collapse;font-size:var(--text-md)}
table.ov-table th,table.ov-table td{padding:8px 10px;text-align:left;border-bottom:1px solid var(--glass-line)}
table.ov-table th{padding-top:4px;font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--muted)}
table.ov-table tbody tr{transition:background-color .2s}
table.ov-table tbody tr:hover{background:var(--glass-2)}
table.ov-table tbody tr:last-child>td{border-bottom:0}
table.ov-table td.ov-title{min-width:9em}
`;

// DH-1837: the one style of every run list, in the page style once (WORKFLOWS_VIEW). At 760 px or less a row is two lines:
// its lead cells, then the other cells muted and joined by " · ", a cell holding only a dash left out; no header and no
// sideways scroll; line two breaks only between facts, never inside a time or a duration (DH-1899), and an Elapsed cell with
// a usual-time note may put it under the time (DH-1945; the settled-cell rule stands alone, so a browser without :has()
// drops only it). Wider, every cell but Title, Step and Reason stays on one line; :where() gives these exceptions no
// weight, so a page's own rule for a cell still wins, as the failed runs' wrapping outcome does (DH-2760).
// DH-2743: a step wraps between its words: `break-word` keeps the longest word as the column's least width, while
// `anywhere` let the table narrow it to a few letters.
export const RUN_LIST_STYLE = `
.run-fold:has(>details.run-more:not([open])) tbody.run-rest{display:none}
details.run-more>summary{margin:8px 0 0}
table.run-list td.run-step{white-space:normal;overflow-wrap:break-word}
@media (min-width:761px){table.run-list td:where(:not(.ov-title):not(.ov-reason):not(.run-step)){white-space:nowrap}}
@media (max-width:760px){
table.run-list,table.run-list tbody,table.run-list tr{display:block}
table.run-list thead{display:none}
table.run-list tr{padding:10px 14px;border-top:1px solid var(--glass-line)}
table.run-list tbody:first-of-type>tr:first-child{border-top:0}
table.run-list td,table.run-list tr.selected>td:first-child{display:inline;padding:0;border:0;white-space:normal;min-width:0;box-shadow:none}
table.run-list tr.selected{box-shadow:inset 3px 0 0 var(--accent)}
table.run-list td.run-lead+td.run-lead{margin-left:.5em}
table.run-list td.run-lead:not(:has(+td.run-lead))::after{content:"\\A";white-space:pre}
table.run-list td:not(.run-lead){font-size:var(--text-sm);color:var(--muted)}
table.run-list td:not(.run-lead):has(>.dash:only-child){display:none}
table.run-list time,table.run-list .ov-over,table.run-list td.ov-nowrap{white-space:nowrap}
table.run-list td.run-elapsed:not(:has(.ov-usual)){white-space:nowrap}
table.run-list td:not(.run-lead):not(:has(>.dash:only-child))~td:not(.run-lead):not(:has(>.dash:only-child))::before{content:" · ";white-space:normal}
table.run-list .ov-usual{display:inline-flex;margin:0 0 0 6px;vertical-align:middle}
}
`;
