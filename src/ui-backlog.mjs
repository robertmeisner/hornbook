// The hb ui Backlog view (DH-1226): the selected project's tasks in native stage groups, with a Needs you section at the
// top, read through the project's verified task script at the page's pinned ledger revision. It also holds the error
// view every ledger-reading view shows for a project that cannot be read, and the task list read the Backlog, Board,
// Tasks and Decisions views share.
import { badge, byStage, card, chip, escapeHtml as escape, taskLink } from './ui-components.mjs';

// The pinned task list, one argument list for every view so the page reads it once.
export const listArgs = (project) => ['list', '--ref', project.ledger, '--no-fetch'];

// DH-1320: the cards a list shows before the rest fold away.
export const FOLD_AT = 8;

// shortcut: local stand-in for DH-1312 child 1's shared fold and details helpers; switch to those once they land.
// The first FOLD_AT items, then the rest behind a closed "Show N more" toggle (open when `open`); `wrap` makes a list.
export const fold = (items, wrap, open = false) => (items.length <= FOLD_AT ? wrap(items.join(''))
  : `${wrap(items.slice(0, FOLD_AT).join(''))}<details class="fold"${open ? ' open' : ''}><summary>Show ${items.length - FOLD_AT} more</summary>${wrap(items.slice(FOLD_AT).join(''))}</details>`);

// The ledger revision a page read, inside a toggle, so the lead stays one plain line.
export const ledgerToggle = (project) => `<details class="ledger-more"><summary>Ledger</summary>Read at ledger revision ${escape(String(project.ledger).slice(0, 12))}, pinned until the page restarts.</details>`;

// A Needs you item as one plain sentence after its task id: what is asked and of whom. The report's instruction for
// agents (" — write the decision ... hb task save ...") is cut off; the report itself is unchanged.
const ASKED = { Decision: 'a decision from the owner or PO', 'PO approval': 'PO approval', Acceptance: 'acceptance by the owner' };
export function needsText({ outcome, result }) {
  const what = String(result ?? '').split(' — write the decision')[0];
  return ASKED[outcome] ? `waits for ${ASKED[outcome]}: ${what}` : `${outcome ?? ''}: ${what}`;
}

const BACKLOG_STYLE = `
.ledger-more{margin:-14px 0 18px;color:var(--muted);font-size:12px}
.ledger-more>summary,.fold>summary{cursor:pointer;color:var(--muted)}
.fold>summary{margin:8px 0;font-size:13px}
`;

export function errorView(project, message) {
  return `<h1>${escape(project.name)}</h1>
<p class="lead">This project cannot be read right now.</p>
<div class="needs-you"><h2>Unreadable project</h2><p>${escape(project.name)} cannot be read: ${escape(message)}</p><p class="chat-note">Healthy projects stay served; switch to one in the sidebar.</p></div>`;
}

function needsYouView(project) {
  const items = project.needsYou ?? [];
  if (!items.length) return `<section class="needs-you"><h2>Needs you</h2><p class="empty">Nothing needs a decision.</p></section>`;
  const lines = items.map((item) => `<li><a class="needs-task" href="/p/${encodeURIComponent(project.key)}/task/${encodeURIComponent(item.id)}">${escape(item.id)}</a> <span class="needs-text">${escape(needsText(item))}</span></li>`).join('');
  return `<section class="needs-you"><h2>Needs you</h2><ul class="needs-list">${lines}</ul>
<p class="chat-note">Each item waits for a person. Decisions are made in chat, not on this page.</p></section>`;
}

const taskCard = (project, task) => card({
  head: taskLink(project.key, task.id), title: task.title,
  tail: `${task.condition ? chip(task.condition) : ''}${task.claimant ? `<span class="claimant">claimed by ${escape(task.claimant)}</span>` : ''}`,
});

function stageGroups(project, tasks) {
  return [...byStage(tasks)].filter(([, list]) => list.length).map(([stage, list]) =>
    `<section class="stage" data-stage="${escape(stage)}"><h2>${escape(stage)} ${badge(list.length)}</h2>${fold(list.map((t) => taskCard(project, t)), (html) => `<ul class="card-list">${html}</ul>`)}</section>`).join('');
}

async function backlogView(project, read) {
  if (project.error) return errorView(project, project.error);
  const list = await read(project, listArgs(project));
  const groups = stageGroups(project, list.tasks ?? []);
  return `<h1>${escape(project.name)} ${badge(project.release)}</h1>
<p class="lead">What waits on you, then every task by stage.</p>
${ledgerToggle(project)}
${needsYouView(project)}
${groups ? `<div class="board">${groups}</div>` : '<p class="empty">No tasks on the ledger.</p>'}`;
}

export const BACKLOG_VIEW = {
  id: 'backlog', label: 'Backlog', style: BACKLOG_STYLE,
  icon: '<svg class="icon backlog" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="M5.9 2.75v10.5M10.1 2.75v10.5"/></svg>',
  help: "<strong>Backlog</strong> lists the selected project's tasks in native stage groups, with a <strong>Needs you</strong> section at the top.",
  route: ({ project, parts, read }) => (parts[2] === 'backlog' && parts.length === 3 ? backlogView(project, read) : null),
};
