// The runs that ended without success in the last 24 hours, as rows (DH-1695): the Workflows choices Failed or cancelled
// and Still open (DH-2959) draw them.
import { journalNotes } from './journal-damage.mjs';
import { MONTHS, dash, escapeHtml as esc, problems, sign, taskLink } from './ui-components.mjs';
import { mediaKinds } from './ui-media.mjs';
import { mediaIcons } from './ui-media-icons.mjs';
import { failedAttempts, running, settle, tasksOf } from './ui-work-facts.mjs';
import { FOLD_AT, idTitle, runHref, runList, workflowLink as runLink } from './ui-run-row.mjs';
import { saysMore } from './ui-run-reason.mjs';

const two = (n) => String(n).padStart(2, '0');
// DH-1694: a time in the machine's time zone, as `8 Dec 21:53`; hovering shows the full date, time and zone. DH-2876: its
// column's `name` stands before it on a phone, which draws no headers.
function timeCell(name, ms, why) {
  if (!Number.isFinite(ms)) return `<td>${dash(why)}</td>`;
  const d = new Date(ms);
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`, time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const zone = new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value ?? '';
  return `<td><span class="ov-label">${name} </span><time datetime="${d.toISOString()}" title="${esc(`${day} ${d.getFullYear()}, ${time}:${two(d.getSeconds())} ${zone}`.trim())}">${day} ${time}</time></td>`;
}
// DH-1837: Task and Title are a run list's lead cells, its first line on a phone; the workflow reads its short name.
const titleCell = (titles, id, kinds) => `<td class="ov-title run-lead">${esc(id ? titles.get(id) ?? '' : '')}${mediaIcons(kinds)}</td>`;
const workflowLink = (p, run, workflow) => runLink(runHref(p, run), workflow, idTitle(run));

// DH-2878: the sentence the run's own page opens with; the whole message opens on a click when it says more.
const reasonCell = ({ sentence, full }) => `<td class="ov-reason">${saysMore(full, sentence)
  ? `<details><summary>${esc(sentence)}</summary><div class="ov-reason-full">${esc(full)}</div></details>` : esc(sentence)}</td>`;

function attemptState(p, a) {
  if (a.later?.cancelled) return esc(a.later.cancelled.by ?? 'no name recorded');
  const settled = a.later?.elsewhere ? 'Being built on another computer' : a.later?.closed ? 'Task closed' : a.later?.done ? 'Task done' : null;
  if (settled) return `<a href="/p/${encodeURIComponent(p.key)}/task/${encodeURIComponent(a.task)}">${settled}</a>`;
  if (a.later) return `<a href="${runHref(p, a.later.run)}">${a.later.label}</a>`;
  return `<strong>Open</strong>${a.waitsOn ? ` · ${esc(a.waitsOn)}` : ''}`;
}

const failedRows = (p, attempts, titles, media) => attempts.map((a, i) => `<tr class="ov-failed"${a.later ? ' data-settled' : ''} data-key="${esc(`failed:${p.key}:${a.run}`)}"><td class="run-lead">${a.task ? taskLink(p.key, a.task) : 'none recorded'}</td>${titleCell(titles, a.task, i < FOLD_AT && media.run(a.run))}<td class="ov-outcome"><span class="ov-nowrap">${workflowLink(p, a.run, a.workflow)} ${a.later?.cancelled ? sign('stopped', 'Cancelled') : sign(a.verdict)}</span> · ${attemptState(p, a)}</td><td>${a.step ? esc(a.step) : dash('the run record names no failed step')}</td>${timeCell('Started', a.started, 'the run record holds no start')}${reasonCell(a.reason)}</tr>`);
const FAILED_COLUMNS = ['Task', 'Title', 'Workflow', 'Step', 'Started', 'Reason'];
const failedTable = (rows) => runList('ov-table ov-failed-table', FAILED_COLUMNS, rows, { box: 'ov-scroll', key: 'fold:failed' });

// DH-2876: the heading's counts: the failed attempts, those still open first and in red, or
// quiet once all are settled (DH-2898), and apart from them the cancelled runs. The open ones are part of the failed ones.
function endedBadges(failed, open, stopped) {
  const title = failed === 1 ? 'The failed attempt is still open' : `${open} of the ${failed} failed attempts are still open`;
  return [failed && (open ? `<span class="badge ov-failed-badge" title="${title}">${open} open · ${failed} failed</span>` : `<span class="badge ov-settled-badge">${failed} failed, all settled</span>`), stopped && `<span class="badge ov-stopped-badge">${stopped} cancelled</span>`].filter(Boolean).join('<span class="sr-only"> ·</span> ');
}

// The Workflows choices beside its filters: what each shows, and its one line when there is nothing.
export const ENDED = {
  failed: { name: 'Failed or cancelled', none: 'No run failed or was cancelled in the last 24 hours.' },
  open: { name: 'Still open', none: 'No failed run of the last 24 hours is still open.' },
};
// The rows of one choice under their counts; `open` leaves out what passed later, runs again, here or on
// another computer, is done, closed or cancelled.
export async function endedList(p, ctx, choice, read) {
  const now = await running(p, ctx), all = failedAttempts(p, now, ctx.now), list = await tasksOf(p, read, all);
  settle(all, list.tasks, ctx.takenElsewhere?.(p) ?? []);
  const open = all.filter((a) => !a.later), stopped = all.filter((a) => a.later?.cancelled).length;
  const shown = choice === 'open' ? open : all, titles = new Map(list.tasks.map((t) => [t.id, t.title]));
  const unread = [...now.notes, now.journal.error && `The run journal cannot be read: ${now.journal.error}`, ...journalNotes(p.dir, now.journal).map((n) => n.text),
    list.error && `${p.name}: its tasks cannot be read, so a run can stand here as open although its task is done (${list.error})`].filter(Boolean);
  return `${problems(unread)}<h2>${ENDED[choice].name}, last 24 hours ${endedBadges(all.length - stopped, open.length, stopped)}</h2>
${shown.length ? failedTable(failedRows(p, shown, titles, mediaKinds(p, now.journal))) : `<p class="empty">${ENDED[choice].none}</p>`}`;
}

export const FAILED_STYLE = `
@media (min-width:1280px){table.ov-failed-table td.ov-title{min-width:18em}table.ov-table.ov-failed-table td.ov-reason{min-width:12em}}
.badge.ov-failed-badge{background:var(--trouble-bg);color:var(--trouble-text)}
.badge:is(.ov-settled-badge,.ov-stopped-badge){background:var(--glass-2);color:var(--muted)}
table.ov-table tr.ov-failed>td:first-child{box-shadow:inset 3px 0 0 var(--trouble)}
@media (max-width:760px){table.ov-table tr.ov-failed{box-shadow:inset 3px 0 0 var(--trouble)}table.ov-table tr.ov-failed>td:first-child{box-shadow:none}}
table.ov-table tr.ov-failed[data-settled],table.ov-table tr.ov-failed[data-settled]>td:first-child{box-shadow:none;color:var(--muted)}
.ov-failed[data-settled] .sign{background:none;color:var(--muted)}
table.ov-table tr.ov-failed td.ov-outcome{white-space:normal;overflow-wrap:anywhere}
table.ov-table td.ov-reason{min-width:14em;overflow-wrap:anywhere}
.ov-reason summary{cursor:pointer}
.ov-reason-full{margin-top:4px;white-space:pre-wrap;color:var(--muted)}
`;
