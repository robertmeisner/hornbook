// The hb page's read-only Decisions view (DH-1228): the selected project's recorded decisions, read from the page's
// ledger revision. PO approvals and owner acceptances are read on each task's page and History, not here (DH-1395).
// Nothing here writes: the decision itself stays in the chat. Every value is escaped.
import { errorView, ledgerToggle, listArgs } from './ui-backlog.mjs';
import { badge, card, chip, escapeHtml as esc, howLink, stableLink, taskLink } from './ui-components.mjs';
import { firstSentence } from './ui-documents.mjs';

const FOLD_AT = 8;
// shortcut: local stand-in for DH-1312 child 1's shared fold helper; switch to it once it lands.
const fold = (items, wrap) => (items.length <= FOLD_AT ? wrap(items.join(''))
  : `${wrap(items.slice(0, FOLD_AT).join(''))}<details class="fold"><summary>Show ${items.length - FOLD_AT} more</summary>${wrap(items.slice(FOLD_AT).join(''))}</details>`);
const text = (value) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value));

// The selected project's decisions at the page's ledger revision (a newer one read in the background drops them, DH-1399), with its task
// ids so a decision links only a known task, through the page's reads of the project's task script. A part that cannot
// be read is named in `unavailable` and the rest still shows.
async function collectDecisionData(project, read) {
  const pin = ['--ref', project.ledger, '--no-fetch'];
  const data = { decisions: [], unavailable: [], taskIds: new Set() };
  let tasks = [];
  try { tasks = (await read(project, listArgs(project))).tasks ?? []; } catch (e) { data.unavailable.push(`the task list cannot be read (${e.message})`); }
  data.taskIds = new Set(tasks.map((t) => t.id));
  try {
    const listed = (await read(project, ['decision', 'list', ...pin])).decisions ?? [];
    const shown = await Promise.all(listed.map((d) => read(project, ['decision', 'show', d.id, ...pin]).then((one) => ({ d, one }), (e) => ({ d, e }))));
    for (const { d, one, e } of shown) {
      if (e) data.unavailable.push(`${d.id} cannot be read (${e.message})`);
      else data.decisions.push({ id: one.id ?? d.id, fields: one.fields ?? {}, sections: one.sections ?? {} });
    }
  } catch (e) { data.unavailable.push(`the decision list cannot be read (${e.message})`); }
  return data;
}

// The data is kept on the project until the page stops or reads a newer ledger revision; data with a part that could not be read is not kept, so the
// next request reads that part again.
function readDecisionData(project, read) {
  if (!project.decisionData) {
    const data = collectDecisionData(project, read);
    const drop = () => { if (project.decisionData === data) project.decisionData = null; };
    project.decisionData = data;
    data.then((d) => { if (d.unavailable.length) drop(); }, drop);
  }
  return project.decisionData;
}

const pageBase = (project) => `/p/${encodeURIComponent(project.key)}`;
const knownTask = (project, data, id) => (id && data.taskIds.has(id) ? taskLink(project.key, id) : esc(id));
const decisionLink = (project, data, id) => (data.decisions.some((d) => d.id === id)
  ? `<a class="decision-link" href="${pageBase(project)}/decision/${encodeURIComponent(id)}">${esc(id)}</a>` : esc(id));

// The decisions a decision names or is named by: [label, id] pairs in the order they read best.
const relations = (fields) => [['Supersedes', fields.supersedes], ['Partly supersedes', fields.partly_supersedes], ['Superseded by', fields.superseded_by], ['Partly superseded by', fields.partly_superseded_by]]
  .filter(([, id]) => id).map(([label, id]) => [label, text(id)]);

// DH-1477: a card reads date, status, the title as the decision's link and the first sentence of what was decided; the
// id is small muted text. A missing date or decision text leaves that part out.
function decisionCard(project, data, d) {
  const f = d.fields;
  const date = text(f.date);
  const summary = firstSentence(text(d.sections.decision));
  const links = relations(f).map(([label, id]) => `<span class="relation">${esc(label)} ${decisionLink(project, data, id)}</span>`).join('');
  return card({
    cls: 'card decision-card',
    titleHtml: `<a class="decision-title" href="${pageBase(project)}/decision/${encodeURIComponent(d.id)}">${esc(text(f.title))}</a>`,
    head: `${date ? `<time class="decision-date" datetime="${esc(date)}">${esc(date.slice(0, 10))}</time>` : ''}${chip(text(f.status))}${f.task ? `<span class="claimant">${knownTask(project, data, text(f.task))}</span>` : ''}`,
    tail: `${summary ? `<p class="decision-summary">${esc(summary)}</p>` : ''}<span class="decision-id">${esc(d.id)}</span>${links}`,
  });
}

function decisionsView(project, data) {
  const cards = data.decisions.length ? fold(data.decisions.map((d) => decisionCard(project, data, d)), (html) => `<ul class="card-list">${html}</ul>`) : '<p class="empty">No decisions are recorded.</p>';
  const notes = data.unavailable.map((u) => `<li>${esc(u)}</li>`);
  return `<h1>Decisions ${badge(project.name)}</h1>${howLink(project.key, 'decisions', 'decisions')}
<p class="lead">The project's recorded decisions; approvals and acceptances are on each task's page, and decisions are made in chat, not on this page.</p>
${ledgerToggle(project)}
<div class="detail full">
<section><h2>Project decisions</h2>${howLink(project.key, 'decisions', 'project-decisions')}${cards}</section>
${notes.length ? `<section class="unreadable"><h2>Not shown</h2><p>These could not be read, so nothing is shown for them:</p><ul class="findings">${notes.join('')}</ul></section>` : ''}
</div>`;
}

// One decision in full, or null when the ledger holds no such decision.
function decisionView(project, data, id) {
  const d = data.decisions.find((x) => x.id === id);
  if (!d) return null;
  const f = d.fields;
  const key = pageBase(project);
  const body = ['context', 'decision', 'consequences'].filter((s) => d.sections[s]).map((s) => `<section><h2>${esc(s[0].toUpperCase() + s.slice(1))}</h2><p>${esc(d.sections[s])}</p></section>`).join('');
  const facts = [
    ['Status', esc(text(f.status))],
    ...(f.date ? [['Recorded', esc(text(f.date))]] : []),
    ...(f.task ? [['Task', knownTask(project, data, text(f.task))]] : []),
    ...relations(f).map(([label, other]) => [label, decisionLink(project, data, other)]),
    ...(f.replaces ? [['Replaces', esc(text(f.replaces))]] : []),
  ].map(([label, value]) => `<li><span class="type">${esc(label)}</span>${value}</li>`).join('');
  return `<p class="crumb"><a href="${key}/decisions">Decisions</a> / ${esc(d.id)}</p>
<h1>${esc(text(f.title))}</h1>${howLink(project.key, 'decisions', 'a-decision')}
<p class="lead">${esc(d.id)}</p>
${stableLink(`${key}/decision/${encodeURIComponent(d.id)}`)}
<div class="detail">
<section><h2>Record</h2><ul class="history">${facts}</ul></section>
${body}
</div>`;
}

const DECISIONS_STYLE = `
.decision-card .decision-date{order:1;font-size:13px;font-weight:650;color:var(--text)}
.card.decision-card .stage-tag{order:1}
.decision-card .decision-title{color:var(--text);font-weight:600;text-decoration:none}
.decision-card .decision-title:hover{color:var(--accent)}
.decision-card .decision-summary{order:4;flex:1 1 100%;min-width:0;margin:0;color:var(--muted);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.decision-card .decision-id{order:5;font-size:12px;color:var(--muted)}
.decision-card .relation{order:5;color:var(--muted);font-size:12px}
.ledger-more{margin:-6px 0 14px;color:var(--muted);font-size:12px}.ledger-more summary,.fold>summary{cursor:pointer;color:var(--muted)}
.fold>summary{margin:8px 0;font-size:13px}
.detail.full{max-width:none}
`;

// DH-1228's Decisions view (DH-1256): it reads decisions through the page's verified task script. A missing decision
// throws `no decision <id>`, which the request handler answers with 404.
export const DECISIONS_VIEW = {
  id: 'decisions', label: 'Decisions', manual: 'decisions', on: ['decisions', 'decision'], keepOnSwitch: true, style: DECISIONS_STYLE,
  icon: '<svg class="icon decisions" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.75" y="1.75" width="10.5" height="12.5" rx="2.2"/><path d="m5.5 7.6 1.7 1.7 3.3-3.4M5.5 11.5h5"/></svg>',
  help: "<strong>Decisions</strong> reads the project's recorded decisions; approvals and acceptances are on each task's page.",
  route: async ({ project, parts, read }) => {
    const list = parts[2] === 'decisions' && parts.length === 3;
    const one = parts[2] === 'decision' && parts.length === 4 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(parts[3]);
    if (!list && !one) return null;
    if (project.error) return errorView(project, project.error);
    const data = await readDecisionData(project, read);
    if (list) return decisionsView(project, data);
    const found = decisionView(project, data, parts[3]);
    if (!found) throw new Error(`no decision ${parts[3]}`);
    return found;
  },
};
