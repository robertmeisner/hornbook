// The hb ui Backlog view (DH-1226): the selected project's tasks in native stage groups, with a Needs you section at the
// top, read through the project's verified task script at the page's ledger revision. It also holds the error
// view every ledger-reading view shows for a project that cannot be read, and the task list read the Backlog, Board,
// Tasks and Decisions views share.
import { badge, byStage, card, chip, escapeHtml as escape, taskLink } from './ui-components.mjs';
import { renderMarkdown } from './ui-documents.mjs';

// The task list at the page's ledger revision, one argument list for every view so the page reads it once.
export const listArgs = (project) => ['list', '--ref', project.ledger, '--no-fetch'];

// DH-1320: the cards a list shows before the rest fold away.
export const FOLD_AT = 8;

// shortcut: local stand-in for DH-1312 child 1's shared fold and details helpers; switch to those once they land.
// The first FOLD_AT items, then the rest behind a closed "Show N more" toggle (open when `open`); `wrap` makes a list.
export const fold = (items, wrap, open = false) => (items.length <= FOLD_AT ? wrap(items.join(''))
  : `${wrap(items.slice(0, FOLD_AT).join(''))}<details class="fold"${open ? ' open' : ''}><summary>Show ${items.length - FOLD_AT} more</summary>${wrap(items.slice(FOLD_AT).join(''))}</details>`);

// The ledger revision a page read, inside a toggle, so the lead stays one plain line; the page follows the tip (DH-1399).
export const ledgerToggle = (project) => `<details class="ledger-more"><summary>Ledger</summary>Read at ledger revision ${escape(String(project.ledger).slice(0, 12))}. The page checks the ledger every minute and reads a newer revision in the background.</details>`;

// A waiting item as one plain sentence after its task id: whom it waits on and for what. The report's instruction
// for agents (" — write the decision ... hb task save ...") is cut off; the report itself is unchanged. An item from
// an older task script names no `waitsOn` and reads by role.
const ASKED = { Decision: 'a decision from the owner or PO', 'PO approval': 'PO approval', Acceptance: 'acceptance by the owner' };
const FOR = { Decision: 'a decision', 'PO approval': 'PO approval', Acceptance: 'acceptance' };
export function needsText({ outcome, result, waitsOn }) {
  const what = String(result ?? '').split(' — write the decision')[0];
  if (waitsOn) return `waits on ${waitsOn} for ${FOR[outcome] ?? outcome ?? 'something'}: ${what}`;
  return ASKED[outcome] ? `waits for ${ASKED[outcome]}: ${what}` : `${outcome ?? ''}: ${what}`;
}

const DAY = 86400000;

// `YYYY-MM-DD`, the ledger's UTC `YYYY-MM-DD HH:MM` or an ISO time as an age: days, else hours, else minutes; null when
// unreadable or later than now.
export function age(created, now) {
  const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d))?/.exec(String(created ?? ''));
  const ms = m ? now - Date.parse(`${m[1]}T${m[2] ?? '00:00'}:00Z`) : NaN;
  if (!(ms >= 0)) return null;
  return ms >= DAY ? `${Math.floor(ms / DAY)}d` : ms >= 3600000 ? `${Math.floor(ms / 3600000)}h` : `${Math.floor(ms / 60000)}m`;
}

// The agent item that has waited longest, with its age, or null when no item names a readable wait start.
export function oldestWait(items, now) {
  const first = items.filter((i) => Number.isFinite(Date.parse(i.since))).sort((a, b) => Date.parse(a.since) - Date.parse(b.since))[0];
  const when = first && age(first.since, now);
  return when ? { id: first.id, age: when } : null;
}

const BACKLOG_STYLE = `
.ledger-more{margin:-14px 0 18px;color:var(--muted);font-size:12px}
.ledger-more>summary,.fold>summary{cursor:pointer;color:var(--muted)}
.fold>summary{margin:8px 0;font-size:13px}
.agent-queue{margin:-14px 0 28px;padding:10px 20px;color:var(--muted);font-size:13px}
.agent-queue h2{display:flex;align-items:center;gap:8px;margin:0 0 4px;font-size:14px;color:var(--muted)}
.agent-queue .oldest{margin:0 0 4px}
.agent-list{margin:0;padding-left:18px}
.backlog-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(320px,440px);gap:20px;align-items:start}
.backlog-pane{position:sticky;top:72px;max-height:calc(100vh - 104px);overflow:auto;display:flex;flex-direction:column;gap:12px;padding:16px 20px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.backlog-pane h2{margin:0;font-size:16px}.backlog-pane h3{margin:0 0 6px;font-size:13px;color:var(--muted)}
.backlog-pane .pane-meta{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;margin:0;font-size:12px;color:var(--muted)}
.backlog-pane .stage-tag{padding:1px 8px;border-radius:999px;background:var(--panel-2)}
.backlog-pane .task-text>:first-child{margin-top:0}.backlog-pane .task-text p,.backlog-pane .task-text ul,.backlog-pane .task-text ol,.backlog-pane .task-text pre{margin:6px 0 0}
.backlog-pane ul{padding-left:20px}.backlog-pane .criteria{list-style:none;padding-left:0}.backlog-pane .criteria li+li{margin-top:4px}
.backlog-pane code{background:var(--panel-2);border:1px solid var(--line);border-radius:6px;padding:1px 5px;font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace}
.backlog-pane pre{overflow:auto;padding:8px 10px;background:var(--panel-2);border:1px solid var(--line);border-radius:8px}.backlog-pane pre code{background:none;border:0;padding:0}
.card .title-link{color:inherit;text-decoration:none}.card .title-link:hover{text-decoration:underline}
.card.selected{border-color:var(--accent);box-shadow:inset 3px 0 0 var(--accent)}
@media (max-width:1100px){.backlog-split{grid-template-columns:1fr}.backlog-pane{position:static;max-height:none}}
`;

export function errorView(project, message) {
  return `<h1>${escape(project.name)}</h1>
<p class="lead">This project cannot be read right now.</p>
<div class="needs-you"><h2>Unreadable project</h2><p>${escape(project.name)} cannot be read: ${escape(message)}</p><p class="chat-note">Healthy projects stay served; switch to one in the sidebar.</p></div>`;
}

const needsLine = (project, item, cls) => `<li><a class="${cls}" href="/p/${encodeURIComponent(project.key)}/task/${encodeURIComponent(item.id)}">${escape(item.id)}</a> <span class="needs-text">${escape(needsText(item))}</span></li>`;

function needsYouView(project) {
  const items = project.needsYou ?? [];
  if (!items.length) return `<section class="needs-you"><h2>Needs you</h2><p class="empty">Nothing needs a decision.</p></section>`;
  return `<section class="needs-you"><h2>Needs you</h2><ul class="needs-list">${items.map((i) => needsLine(project, i, 'needs-task')).join('')}</ul>
<p class="chat-note">Each item waits for a person. Decisions are made in chat, not on this page.</p></section>`;
}

// DH-1318: what waits on an agent, apart from Needs you and one line each, under its count and the oldest wait.
function agentQueueView(project, now) {
  const items = project.agentQueue ?? [];
  if (!items.length) return '';
  const oldest = oldestWait(items, now);
  return `<section class="agent-queue"><h2>Waiting on agents ${badge(items.length)}</h2>${oldest ? `<p class="oldest">Oldest wait: ${oldest.age} (${escape(oldest.id)})</p>` : ''}<ul class="agent-list">${items.map((i) => needsLine(project, i, 'task-link')).join('')}</ul></section>`;
}

const claimed = (task) => (task.claimant ? `<span class="claimant">claimed by ${escape(task.claimant)}</span>` : '');

// DH-1393: the title links the task's detail beside the board; the id still links the task page.
const taskCard = (project, task, selected) => {
  const on = task.id === selected;
  return card({
    head: taskLink(project.key, task.id), cls: on ? 'card selected' : 'card',
    titleHtml: `<a class="title-link" href="/p/${encodeURIComponent(project.key)}/backlog?task=${encodeURIComponent(task.id)}"${on ? ' aria-current="true"' : ''}>${escape(task.title)}</a>`,
    tail: `${task.condition ? chip(task.condition) : ''}${claimed(task)}`,
  });
};

function stageGroups(project, tasks, selected) {
  return [...byStage(tasks)].filter(([, list]) => list.length).map(([stage, list]) =>
    `<section class="stage" data-stage="${escape(stage)}"><h2>${escape(stage)} ${badge(list.length)}</h2>${fold(list.map((t) => taskCard(project, t, selected)), (html) => `<ul class="card-list">${html}</ul>`, list.findIndex((t) => t.id === selected) >= FOLD_AT)}</section>`).join('');
}

// shortcut: copies of src/ui-tasks.mjs's task-text rendering (that file was held by DH-1389); share them when both are free.
// Task text as Markdown against an empty document index, so every link stays inert text and raw HTML is escaped.
const markdown = (key, text) => renderMarkdown(text, { docs: { files: new Map() }, key, file: '' });
const unwrap = (html) => (/^<p>[\s\S]*<\/p>\n$/.test(html) && html.indexOf('<p>', 3) < 0 ? html.slice(3, -5) : html);
const criterionLine = (key, item) => `<li class="${item.checked ? 'done' : ''}">${item.checked ? '&#9745;' : '&#9744;'} ${unwrap(markdown(key, item.text))}</li>`;

// A task id is a plain token, never an option or a path, as the Tasks route takes it.
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// The selected task beside the board: stage, condition and claimant from the list read, description, scope and criteria
// from one pinned `show`. A value that is not a plain id, names no listed task or cannot be read is one line.
async function detailPane(project, id, tasks, read) {
  const task = PLAIN_ID.test(id) ? tasks.find((t) => t.id === id) : null;
  let show = null;
  if (task) try { show = await read(project, ['show', id, '--ref', project.ledger, '--no-fetch']); } catch { show = null; }
  const body = !show ? `<p class="empty">Task ${escape(id)} cannot be shown.</p>` : `<h2>${taskLink(project.key, task.id)} ${escape(task.title)}</h2>
<p class="pane-meta">${chip(task.stage)}${task.condition ? chip(task.condition) : ''}${claimed(task)}</p>
<section><h3>Description</h3><div class="task-text">${markdown(project.key, show.sections?.description || 'No description.')}</div></section>
<section><h3>Scope</h3><div class="task-text">${markdown(project.key, show.sections?.scope || 'No scope.')}</div></section>
<section><h3>Acceptance criteria</h3><ul class="criteria">${(show.sections?.acceptance ?? []).map((item) => criterionLine(project.key, item)).join('') || '<li class="empty">No criteria.</li>'}</ul></section>
<p><a class="pane-full" href="/p/${encodeURIComponent(project.key)}/task/${encodeURIComponent(task.id)}">Open the full task page</a></p>`;
  return `<aside class="backlog-pane" aria-label="Selected task">${body}</aside>`;
}

async function backlogView(project, read, now, query) {
  if (project.error) return errorView(project, project.error);
  const list = await read(project, listArgs(project));
  const tasks = list.tasks ?? [];
  const selected = query?.has('task') ? query.get('task') : null;
  const groups = stageGroups(project, tasks, selected);
  const board = groups ? `<div class="board">${groups}</div>` : '<p class="empty">No tasks on the ledger.</p>';
  return `<h1>${escape(project.name)} ${badge(project.release)}</h1>
<p class="lead">What waits on you, then every task by stage.</p>
${ledgerToggle(project)}
${needsYouView(project)}
${agentQueueView(project, now)}
${selected === null ? board : `<div class="backlog-split">${board}${await detailPane(project, selected, tasks, read)}</div>`}`;
}

export const BACKLOG_VIEW = {
  id: 'backlog', label: 'Backlog', style: BACKLOG_STYLE,
  icon: '<svg class="icon backlog" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="M5.9 2.75v10.5M10.1 2.75v10.5"/></svg>',
  help: "<strong>Backlog</strong> lists the selected project's tasks in native stage groups, with <strong>Needs you</strong> at the top for what waits on a person and <strong>Waiting on agents</strong> under it; a card's title opens the task beside the board (stage, condition, claimant, description, scope and criteria), and its id opens the task page.",
  route: ({ project, parts, query, ctx, read }) => (parts[2] === 'backlog' && parts.length === 3 ? backlogView(project, read, ctx.now, query) : null),
};
