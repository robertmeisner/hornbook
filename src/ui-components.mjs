// DH-1278: the markup every hb ui view shares. Each helper escapes the plain text it is given; an argument named `*Html`,
// `head` or `tail` is trusted markup the caller built. Each writes exactly the markup the views wrote by hand before.

import { stageName } from './ui-assets/fun/stage-names.mjs';
import { renderMarkdown } from './ui-documents.mjs';

// Every value the page takes from a ledger, a manifest or a project is HTML-escaped; a missing value shows as empty.
export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const esc = escapeHtml;

// The task stages in board order; a stage outside this list follows them.
export const STAGES = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];

// The tasks grouped by stage as a Map in STAGES order, every known stage present even when empty.
export function byStage(tasks) {
  const groups = new Map(STAGES.map((s) => [s, []]));
  for (const t of tasks) {
    if (!groups.has(t.stage)) groups.set(t.stage, []);
    groups.get(t.stage).push(t);
  }
  return groups;
}

// DH-1653: whether an earlier readable project in `projects` reads the same backlog as `p`; an empty identity matches none.
// DH-3105: one that cannot be read repeats another only where that one can be.
export const repeatsBacklog = (p, projects) => Boolean(p.backlog) && (projects.find((q) => !q.error && q.backlog === p.backlog) ?? p) !== p;
export const badge = (text) => `<span class="badge">${esc(text)}</span>`;
export const chip = (text, cls = 'stage-tag', title = '') => `<span class="${esc(cls)}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
// DH-1765: one sign for every run verdict and step state: seven states, each with its class (`sign-<state>`, coloured by
// the shared base style) and icon; a run's or step's own name picks its state, an unknown name shows as not yet.
export const SIGNS = { done: '✓', running: '◌', paused: '⏸', failed: '✕', stopped: '■', skipped: '⊘', 'not-yet': '○' };
const SIGN_OF = { passed: 'done', completed: 'done', running: 'running', paused: 'paused', waiting: 'paused', failed: 'failed', blocked: 'failed', 'launch-failed': 'failed',
  interrupted: 'stopped', retired: 'stopped', stopped: 'stopped', cancelled: 'stopped', skipped: 'skipped', pending: 'not-yet', queued: 'not-yet' };
export const signOf = (state) => (Object.hasOwn(SIGN_OF, state) ? SIGN_OF[state] : 'not-yet');
// The icon alone, as a step's mark; `title` is its hover word.
export const signIcon = (state, title) => `<span class="sign-icon sign-${signOf(state)}" title="${esc(title)}">${SIGNS[signOf(state)]}</span>`;
// The icon and the run's own word (`blocked` reads `Blocked`); `text` replaces the word.
export const sign = (state, text = String(state).charAt(0).toUpperCase() + String(state).slice(1)) => `<span class="sign sign-${signOf(state)}"><span class="sign-icon" aria-hidden="true">${SIGNS[signOf(state)]}</span>${esc(text)}</span>`;
// DH-1479: a task's stage as a chip; its dot takes the stage colour the shell sets for `data-stage`.
// DH-3182: a stage's plain name as a heading or a chip writes it, with its own name, which commands and receipts use, on
// pointing and for a screen reader. Text in a running sentence takes stageName alone.
export const stageLabel = (stage) => (stageName(stage) === String(stage) ? esc(stage)
  : `<span class="stage-name" title="${esc(stage)}">${esc(stageName(stage))}<span class="sr-only"> (${esc(stage)})</span></span>`);
export const stageChip = (stage) => `<span class="stage-chip" data-stage="${esc(stage)}">${stageLabel(stage)}</span>`;
export const card = ({ head = '', title = '', titleHtml = esc(title), tail = '', cls = 'card' }) => `<li class="${esc(cls)}">${head}<span class="task-title">${titleHtml}</span>${tail}</li>`;
export const table = (cls, headers, rowsHtml, colgroupHtml = '') => `<table class="${esc(cls)}">${colgroupHtml}<thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rowsHtml}</tbody></table>`;
export const bar = (percent, cls) => `<span class="bar"><span class="fill ${esc(cls)}" style="width:${Number(percent).toFixed(1)}%"></span></span>`;
export const problems = (lines, label = 'Not shown') => (lines.length ? `<ul class="source-problems" role="alert">${lines.map((l) => `<li class="source-problem"><strong>${esc(label)}:</strong> ${esc(l)}</li>`).join('')}</ul>` : '');
export const stableLink = (href) => `<p class="stable">Stable link: <a class="stable-link" href="${esc(href)}">${esc(href)}</a></p>`;
// DH-1396: a link into the Archon console opens in a new tab, so the hb page keeps its place; its name says so.
export const newTab = (text) => `target="_blank" rel="noopener noreferrer" aria-label="${esc(text)} (opens in a new tab)"`;
// Task text as Markdown against an empty document index, so every link stays inert text and raw HTML is escaped.
export const markdown = (key, text) => renderMarkdown(text, { docs: { files: new Map() }, key, file: '' });
// A single rendered paragraph without its <p> wrapper, for inline use in a list item.
export const unwrap = (html) => (/^<p>[\s\S]*<\/p>\n$/.test(html) && html.indexOf('<p>', 3) < 0 ? html.slice(3, -5) : html);
// One acceptance criterion as a list item with its checked or open mark; `body` replaces its rendered text.
export const criterionLine = (key, item, body = unwrap(markdown(key, item.text))) => `<li class="${item.checked ? 'done' : ''}">${item.checked ? '&#9745;' : '&#9744;'} ${body}</li>`;
// DH-1259: the sidebar's view order (src/ui-shell.mjs); DH-1846: Help's cards and the Manual's page list follow it.
export const NAV_ORDER = ['live', 'workflows', 'tasks', 'docs', 'decisions', 'metrics', 'setup', 'improvements'];
// DH-2881: the page of the runs on all connected systems (src/ui-run-sources.mjs) and its one name.
export const ALL_RUNS = { href: '/combined-runs', title: 'Runs on all systems' };
// DH-1462: a view's or panel's link to its section of the hb ui manual (src/ui-manual.mjs). DH-1846: it shows a quiet
// "?", and its accessible name and tooltip say How this works. DH-2877: and which section it explains, read from the
// anchor, whose slug has lost the heading's apostrophe.
const sectionName = (anchor) => anchor.replaceAll('-', ' ').replace(/\b(a|any) (\w+)s (page|steps|graph)\b/, "$1 $2's $3");
export const manualHref = (key, page, anchor) => `/p/${encodeURIComponent(key)}/manual/${encodeURIComponent(page)}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`;
export const howLink = (key, page, anchor) => {
  const says = esc(`How this works${anchor ? `: ${sectionName(anchor)}` : ''}`);
  return `<a class="how-link" href="${manualHref(key, page, anchor)}" aria-label="${says}" title="${says}">?</a>`;
};
export const taskLink = (key, id) => `<a class="task-link" href="/p/${encodeURIComponent(key)}/task/${encodeURIComponent(id)}">${esc(id)}</a>`;
// DH-1880: the shared parts the shell styles from tokens alone (docs/designs/ui-design-system.md, Parts). A panel with
// its heading around trusted markup; a short uppercase label; a row of tabs, `items` as [href, text] pairs, the one
// whose href is `current` marked for screen readers, `name` naming the row. DH-1883: `cls` adds a view's own hook class.
// DH-1882: `attrs` adds the section's own attributes (an id, a data- mark), each value escaped.
export const panel = (title, html, cls = '', attrs = {}) => `<section class="panel${cls ? ` ${esc(cls)}` : ''}"${Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')}><h2>${esc(title)}</h2>${html}</section>`;
export const label = (text) => `<span class="label">${esc(text)}</span>`;
export const tabs = (name, items, current) => `<nav class="tabs" aria-label="${esc(name)}">${items.map(([href, text]) => `<a class="tab" href="${esc(href)}"${href === current ? ' aria-current="page"' : ''}>${esc(text)}</a>`).join('')}</nav>`;

// DH-1319: readability helpers. A value never recorded is a dash whose title says why, not words in the cell.
export const dash = (reason) => `<span class="dash" title="${esc(reason)}">—</span>`;
// A closed toggle: the summary is plain text, the body trusted markup.
export const details = (summary, html) => `<details class="more"><summary>${esc(summary)}</summary>${html}</details>`;
// The first `limit` rendered items, the rest behind "Show N more"; the caller supplies the container.
export const fold = (items, render, limit = 8) => items.slice(0, limit).map(render).join('') + (items.length > limit ? details(`Show ${items.length - limit} more`, items.slice(limit).map(render).join('')) : '');
// DH-1735: an ISO time as a person reads it, in UTC: `9 Dec 2026, 04:10`; an unreadable one stays as written.
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dateText(iso) {
  const d = new Date(Date.parse(iso));
  if (!iso || Number.isNaN(d.getTime())) return String(iso ?? '');
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}
// A <time> element showing dateText.
export const dateTime = (iso) => (iso ? `<time datetime="${esc(iso)}">${esc(dateText(iso))}</time>` : '');
// How long before `nowMs` the ISO time was ("5 min ago", "3 h ago", "2 d ago"), the full ISO time in the title. DH-1766: the
// run rows and the run page pass `what` (a word such as `Started`, or '') for the exact time as `9 Dec 2026, 04:10 UTC`.
export function ago(iso, nowMs, what) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return dash(iso ? `unreadable time ${iso}` : 'no time recorded');
  const min = Math.max(0, Math.floor((nowMs - at) / 60000));
  const text = min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 1440 ? `${Math.floor(min / 60)} h ago` : `${Math.floor(min / 1440)} d ago`;
  return `<time datetime="${esc(iso)}" title="${esc(what === undefined ? iso : `${what ? `${what} ` : ''}${dateText(iso)} UTC`)}">${text}</time>`;
}
