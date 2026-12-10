// DH-1766: one run row for every page that lists runs (the Overview's Running now, the Workflows list and a task page's
// Workflow runs): six cells, Task, Workflow, State, Step, When and Elapsed, drawn the same way wherever the run appears. A
// page may add cells after them (the Workflows list adds Tokens and Cost) or beside the task (the Overview's Title).
// When is relative ('9 min ago'): an active run's start, a settled run's end, the exact UTC time on hover; durations use
// the shared form ('9 min 35 s', src/ui-flow.mjs).
import { ago, dash, escapeHtml as esc, sign, table, taskLink } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';

export const RUN_HEADERS = ['Task', 'Workflow', 'State', 'Step', 'When', 'Elapsed'];
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const runHref = (project, id) => `/p/${encodeURIComponent(project.key)}/workflows/run/${encodeURIComponent(id)}`;
// DH-1472: the run id, its attempt and, where Archon lists the run, its own status are the workflow link's tooltip.
export const idTitle = (id, attempt, status) => `Run ${id}${attempt ? ` attempt ${attempt}` : ''}${status ? ` · Archon status: ${status}` : ''}`;
// A run in progress whose time counts: Archon has a start for it and it is not paused.
export const counts = (r) => Boolean(r?.active) && Number.isFinite(r.started) && r.verdict !== 'paused';
// DH-1682: a running run's step follows the shared pulsing dot.
const LIVE = '<span class="live-dot" aria-hidden="true"></span>';

// DH-1683: a thin bar of the time so far against the workflow's usual time, amber past it with by how much; none without
// a usual time. Its accessible text and tooltip name the usual time.
function usualBar(spent, usualMs) {
  if (!(usualMs > 0) || !Number.isFinite(spent)) return '';
  const label = `usual ${duration(usualMs)}`;
  const over = spent > usualMs ? `over usual by ${duration(spent - usualMs)}` : '';
  const fill = Math.min(100, Math.max(0, (spent / usualMs) * 100)).toFixed(1);
  return `<span class="ov-usual${over ? ' over' : ''}" title="${esc(over ? `${label}, ${over}` : label)}"><span class="ov-bar" role="img" aria-label="${esc(label)}"><span style="width:${fill}%"></span></span>${over ? `<span class="ov-over">${esc(over)}</span>` : ''}</span>`;
}

// A recorded (settled) run as a row: a recordedRow of src/ui-workflows.mjs or a run the History names (src/ui-history.mjs);
// `status` is Archon's own status where Archon lists it.
export const settledRow = (r, status) => ({
  run: r.run, attempt: r.attempt ?? null, task: r.task ?? null, workflow: r.workflow ?? null, verdict: r.verdict ?? null, status, active: false, at: r.at ?? null,
  step: 'not read', unread: 'not read: Archon is read for active runs only', tokens: r.tokens ?? null, usd: r.usd ?? null,
  elapsed: duration(r.durationMs ?? NaN), elapsedWhy: r.recordStatus === 'readable' ? 'the run record holds no start or end time'
    : r.recordStatus ? `no run record (${r.recordStatus})` : 'the run journal does not record this run',
});

// The six cells of one run as <td> markup. r: { run, attempt, task, workflow, verdict, status, active, started (ms), at
// (ISO: the start of an active run, the end of a settled one), step, unread, elapsed, elapsedWhy, usualMs }; now: ms.
export function runCells(project, r, now) {
  // DH-1683: a paused run has no dot, but its clock and bar stay.
  const live = counts(r), timed = Boolean(r.active) && Number.isFinite(r.started);
  const step = r.step === null || r.step === undefined ? dash('no step recorded') : r.step === 'not read' ? dash(r.unread ?? 'not read') : `${live ? LIVE : ''}${esc(r.step)}`;
  const elapsed = timed ? `<time class="ticking" datetime="${new Date(r.started).toISOString()}">${esc(duration(Math.max(0, now - r.started)))}</time>${usualBar(now - r.started, r.usualMs)}`
    : r.elapsed ? esc(r.elapsed) : dash(r.elapsedWhy ?? 'no start or end time recorded');
  return [
    `<td>${typeof r.task === 'string' && TASK.test(r.task) ? taskLink(project.key, r.task) : dash('no task recorded')}</td>`,
    `<td><a class="run-link" href="${runHref(project, r.run)}" title="${esc(idTitle(r.run, r.attempt, r.status))}">${esc(r.workflow ?? 'unnamed workflow')}</a></td>`,
    `<td>${r.verdict ? sign(r.verdict) : dash('no verdict recorded yet')}</td>`,
    `<td class="run-step">${step}</td>`,
    `<td class="when">${ago(r.at, now, r.active ? 'Started' : 'Ended')}</td>`,
    `<td class="run-elapsed">${elapsed}</td>`,
  ];
}

// A task page's Workflow runs: the task's settled runs as a table of the six cells, newest first, or one empty line.
export const taskRunsTable = (project, rows, now) => (rows.length
  ? `<div class="runs-scroll">${table('runs task-runs', RUN_HEADERS, rows.map((r) => `<tr data-run="${esc(r.run)}">${runCells(project, r, now).join('')}</tr>`).join(''))}</div>`
  : '<p class="empty">No recorded runs for this task.</p>');
