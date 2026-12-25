// The runs that ended without success in the last 24 hours, as rows (DH-1695): the Overview's Failed attempts and the
// Workflows choices Failed or cancelled and Still open (DH-2959) draw the same ones.
import { MONTHS, dash, escapeHtml as esc, sign, taskLink } from './ui-components.mjs';
import { mediaIcons } from './ui-media-icons.mjs';
import { FOLD_AT, idTitle, runHref, runList, workflowLink as runLink } from './ui-run-row.mjs';
import { saysMore } from './ui-run-reason.mjs';

const two = (n) => String(n).padStart(2, '0');
// DH-1694: a time in the machine's time zone, as `8 Dec 21:53`; hovering shows the full date, time and zone. DH-2876: its
// column's `name` stands before it on a phone, which draws no headers.
export function timeCell(name, ms, why, cls = '') {
  const td = `<td${cls && ` class="${cls}"`}>`;
  if (!Number.isFinite(ms)) return `${td}${dash(why)}</td>`;
  const d = new Date(ms);
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`, time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const zone = new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value ?? '';
  return `${td}<span class="ov-label">${name} </span><time datetime="${d.toISOString()}" title="${esc(`${day} ${d.getFullYear()}, ${time}:${two(d.getSeconds())} ${zone}`.trim())}">${day} ${time}</time></td>`;
}
// DH-1837: Task and Title are a run list's lead cells, its first line on a phone; the workflow reads its short name.
export const titleCell = (titles, id, kinds) => `<td class="ov-title run-lead">${esc(id ? titles.get(id) ?? '' : '')}${mediaIcons(kinds)}</td>`;
export const workflowLink = (p, run, workflow) => runLink(runHref(p, run), workflow, idTitle(run));

// DH-2878: the sentence the run's own page opens with; the whole message opens on a click when it says more.
const reasonCell = ({ sentence, full }) => `<td class="ov-reason">${saysMore(full, sentence)
  ? `<details><summary>${esc(sentence)}</summary><div class="ov-reason-full">${esc(full)}</div></details>` : esc(sentence)}</td>`;

function attemptState(p, a) {
  if (a.later?.cancelled) return esc(a.later.cancelled.by ?? 'no name recorded');
  if (a.later?.done || a.later?.closed) return `<a href="/p/${encodeURIComponent(p.key)}/task/${encodeURIComponent(a.task)}">Task ${a.later.closed ? 'closed' : 'done'}</a>`;
  if (a.later) return `<a href="${runHref(p, a.later.run)}">${a.later.label}</a>`;
  return `<strong>Open</strong>${a.waitsOn ? ` · ${esc(a.waitsOn)}` : ''}`;
}

export const failedRows = (p, attempts, titles, media, tag) => attempts.map((a, i) => `<tr class="ov-failed"${a.later ? ' data-settled' : ''} data-key="${esc(`failed:${p.key}:${a.run}`)}"><td class="run-lead">${a.task ? taskLink(p.key, a.task) : 'none recorded'}${tag}</td>${titleCell(titles, a.task, i < FOLD_AT && media.run(a.run))}<td class="ov-outcome"><span class="ov-nowrap">${workflowLink(p, a.run, a.workflow)} ${a.later?.cancelled ? sign('stopped', 'Cancelled') : sign(a.verdict)}</span> · ${attemptState(p, a)}</td><td>${a.step ? esc(a.step) : dash('the run record names no failed step')}</td>${timeCell('Started', a.started, 'the run record holds no start')}${reasonCell(a.reason)}</tr>`);
const FAILED_COLUMNS = ['Task', 'Title', 'Workflow', 'Step', 'Started', 'Reason'];
export const failedTable = (rows) => runList('ov-table ov-failed-table', FAILED_COLUMNS, rows, { box: 'ov-scroll', key: 'fold:failed' });

// DH-2876: the heading's counts after the finished tasks: the failed attempts, those still open first and in red, or
// quiet once all are settled (DH-2898), and apart from them the cancelled runs. The open ones are part of the failed ones.
export function endedBadges(failed, open, stopped) {
  const title = failed === 1 ? 'The failed attempt is still open' : `${open} of the ${failed} failed attempts are still open`;
  return [failed && (open ? `<span class="badge ov-failed-badge" title="${title}">${open} open · ${failed} failed</span>` : `<span class="badge ov-settled-badge">${failed} failed, all settled</span>`), stopped && `<span class="badge ov-stopped-badge">${stopped} cancelled</span>`].filter(Boolean).join('<span class="sr-only"> ·</span> ');
}
