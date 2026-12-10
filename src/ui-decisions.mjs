// The hb page's read-only Decisions view (DH-1228): the selected project's recorded decisions, read from the page's
// ledger revision. PO approvals and owner acceptances are read on each task's page and History, not here (DH-1395).
// Nothing here writes: the decision itself stays in the chat. Every value is escaped.
import { errorView, listArgs } from './ui-backlog.mjs';
import { chip, escapeHtml as esc, howLink, stableLink, taskLink } from './ui-components.mjs';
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
const pageHref = (project, id) => `${pageBase(project)}/decision/${encodeURIComponent(id)}`;
const knownTask = (project, data, id) => (id && data.taskIds.has(id) ? taskLink(project.key, id) : esc(id));
// Another decision by its title, linked when it is recorded; its id stands in for an unrecorded one.
const decisionLink = (project, data, id) => {
  const other = data.decisions.find((d) => d.id === id);
  return other ? `<a class="decision-link" href="${pageHref(project, id)}">${esc(text(other.fields.title) || id)}</a>` : esc(id);
};

// The decisions a decision names or is named by: [label, id] pairs in the order they read best.
const relations = (fields) => [['Replaces', fields.supersedes], ['Partly replaces', fields.partly_supersedes], ['Replaced by', fields.superseded_by], ['Partly replaced by', fields.partly_superseded_by]]
  .filter(([, id]) => id).map(([label, id]) => [label, text(id)]);

// DH-1728: a whole superseding decision moves the earlier one under Earlier decisions; a partly superseded one stays current.
const superseded = (d) => d.fields.status === 'superseded' || Boolean(d.fields.superseded_by);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// An ISO date or time as '13 Nov 2026' (UTC); an unreadable value shows as it is stored.
function readableDate(value) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(value);
  return m && MONTHS[m[2] - 1] ? `${Number(m[3])} ${MONTHS[m[2] - 1]} ${m[1]}` : value;
}
const dateTag = (date) => (date ? `<time class="decision-date" datetime="${esc(date)}">${esc(readableDate(date))}</time>` : '');

// DH-1728: a row's sentence is the whole first sentence of what was decided, never quoted text. A sentence with a double
// quotation mark is cut back to the last comma before it and ends in a full stop; with no comma before it no sentence
// shows, and the row's title stands in. Apostrophes are plain text and stay.
function rowSentence(decision) {
  const first = firstSentence(decision, Infinity);
  const quote = first.search(/["“”„«»]/);
  if (quote < 0) return first;
  const comma = first.lastIndexOf(',', quote);
  return comma > 0 ? `${first.slice(0, comma).trimEnd()}.` : '';
}

// The full record, Decision first, then Consequences and the related decisions, with Context in a closed fold. `h` is
// the heading level: 2 on the decision's own page, 3 inside a row.
function record(project, data, d, h) {
  const part = (name, cls) => (d.sections[name] ? `<div class="${cls}"><h${h}>${esc(name[0].toUpperCase() + name.slice(1))}</h${h}><p>${esc(d.sections[name])}</p></div>` : '');
  const links = relations(d.fields).map(([label, id]) => `<li><span class="type">${esc(label)}</span> ${decisionLink(project, data, id)}</li>`).join('');
  return `${part('decision', 'record-part')}${part('consequences', 'record-part')}${links ? `<ul class="decision-relations">${links}</ul>` : ''}${d.sections.context ? `<details class="more record-context"><summary>Context</summary><p>${esc(d.sections.context)}</p></details>` : ''}`;
}

// DH-1728: one compact row a click unfolds: date, title, the row sentence, status and task; an earlier decision names
// the decision that replaced it. No id shows on the row; the unfolded record links the decision's own page.
function decisionRow(project, data, d) {
  const f = d.fields;
  const sentence = rowSentence(text(d.sections.decision));
  const replaced = superseded(d) && f.superseded_by ? `<span class="replaced">Replaced by ${decisionLink(project, data, text(f.superseded_by))}</span>` : '';
  const summary = `${dateTag(text(f.date))}<span class="decision-title">${esc(text(f.title))}</span>${chip(text(f.status))}${f.task ? `<span class="decision-task">${knownTask(project, data, text(f.task))}</span>` : ''}${sentence ? `<span class="decision-summary">${esc(sentence)}</span>` : ''}${replaced}`;
  return `<li class="decision-row"><details><summary>${summary}</summary><div class="record">${record(project, data, d, 3)}<p class="decision-page"><a href="${pageHref(project, d.id)}">Open this decision's page</a></p></div></details></li>`;
}

// DH-1728: each task with an open question for a decider (the report's Decision items, on people and agents), one line
// per task: its first question's first sentence, who decides and the task link.
function waitingSection(project, loading) {
  const byTask = new Map();
  for (const item of [...(project.needsYou ?? []), ...(project.agentQueue ?? [])]) {
    if (item.outcome !== 'Decision' || byTask.has(item.id)) continue;
    byTask.set(item.id, item);
  }
  const lines = [...byTask.values()].map((item) => {
    const question = firstSentence(String(item.result ?? '').split(' — write the decision')[0], Infinity);
    return `<li class="waiting">${taskLink(project.key, item.id)}<span class="question">${esc(question)}</span><span class="who">${esc(item.waitsOn || 'the owner')} decides</span></li>`;
  });
  const body = loading ? '<p class="empty">Loading what waits for a decision; reload the page in a moment.</p>'
    : lines.length ? `<ul class="decision-rows">${lines.join('')}</ul>` : '<p class="empty">Nothing waits for a decision.</p>';
  return `<section class="waiting-for"><h2>Waiting for a decision</h2>${body}</section>`;
}

function decisionsView(project, data, loading) {
  const rows = (list) => list.map((d) => decisionRow(project, data, d));
  const wrap = (html) => `<ul class="decision-rows">${html}</ul>`;
  const current = data.decisions.filter((d) => !superseded(d));
  const earlier = data.decisions.filter(superseded);
  const list = current.length ? fold(rows(current), wrap) : `<p class="empty">${earlier.length ? 'No decision is in force.' : 'No decisions are recorded.'}</p>`;
  const folded = earlier.length ? `<details class="fold earlier"><summary>Earlier decisions (${earlier.length})</summary>${wrap(rows(earlier).join(''))}</details>` : '';
  const notes = data.unavailable.map((u) => `<li>${esc(u)}</li>`);
  return `<h1>Decisions</h1>${howLink(project.key, 'decisions', 'decisions')}
<p class="lead">What waits for a decision, then what the project has decided; decisions are made in chat, not on this page.</p>
<div class="detail full">
${waitingSection(project, loading)}
<section><h2>Project decisions</h2>${list}${folded}</section>
${notes.length ? `<section class="unreadable"><h2>Not shown</h2><p>These could not be read, so nothing is shown for them:</p><ul class="findings">${notes.join('')}</ul></section>` : ''}
</div>`;
}

// One decision in full, or null when the ledger holds no such decision: Decision first, Context folded (DH-1728).
function decisionView(project, data, id) {
  const d = data.decisions.find((x) => x.id === id);
  if (!d) return null;
  const f = d.fields;
  const facts = `${dateTag(text(f.date))}${chip(text(f.status))}${f.task ? `<span class="decision-task">Task ${knownTask(project, data, text(f.task))}</span>` : ''}${f.replaces ? `<span class="replaces">Replaces ${esc(text(f.replaces))}</span>` : ''}`;
  return `<p class="crumb"><a href="${pageBase(project)}/decisions">Decisions</a> / ${esc(d.id)}</p>
<h1>${esc(text(f.title))}</h1>${howLink(project.key, 'decisions', 'a-decision')}
<p class="decision-facts">${facts}</p>
<div class="detail">
${record(project, data, d, 2)}
${stableLink(pageHref(project, d.id))}
</div>`;
}

const DECISIONS_STYLE = `
.decision-rows{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
.decision-rows>li{min-width:0;padding:10px 14px;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow-wrap:anywhere}
.decision-rows .waiting,.decision-row>details>summary,.decision-facts{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;min-width:0;overflow-wrap:anywhere}
.decision-row>details>summary{cursor:pointer;list-style:none}
.decision-row>details>summary::-webkit-details-marker{display:none}
.decision-row>details>summary::before{content:'▸';color:var(--muted)}.decision-row>details[open]>summary::before{content:'▾'}
.decision-rows .decision-date,.decision-facts .decision-date{font-size:13px;font-weight:650;color:var(--text)}
.decision-row .decision-title{font-weight:600;color:var(--text)}
.decision-row .decision-summary,.decision-rows .question{flex:1 1 100%;min-width:0;color:var(--muted);font-size:13px}
.decision-rows .question{order:2;color:var(--text);font-size:14px}
.decision-rows .who,.decision-row .replaced,.decision-task{color:var(--muted);font-size:12px}
.decision-rows .who{order:3}
.decision-rows .stage-tag,.decision-facts .stage-tag{padding:1px 8px;border-radius:999px;background:var(--panel-2);font-size:12px;color:var(--muted)}
.decision-row .record{margin-top:10px}.decision-row .record h3{margin:10px 0 4px;font-size:14px}
.record-part p,.record-context p{margin:0 0 8px;white-space:pre-line}
.decision-relations{list-style:none;margin:0 0 8px;padding:0;font-size:13px}.decision-relations .type{color:var(--muted)}
.fold>summary{cursor:pointer;color:var(--muted);margin:8px 0;font-size:13px}
.detail.full{max-width:none}
`;

// DH-1228's Decisions view (DH-1256): it reads decisions through the page's verified task script. A missing decision
// throws `no decision <id>`, which the request handler answers with 404.
export const DECISIONS_VIEW = {
  id: 'decisions', label: 'Decisions', manual: 'decisions', on: ['decisions', 'decision'], keepOnSwitch: true, style: DECISIONS_STYLE,
  icon: '<svg class="icon decisions" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.75" y="1.75" width="10.5" height="12.5" rx="2.2"/><path d="m5.5 7.6 1.7 1.7 3.3-3.4M5.5 11.5h5"/></svg>',
  help: "<strong>Decisions</strong> shows what waits for a decision, then each decision in force with earlier ones folded; approvals and acceptances are on each task's page. The page reads one ledger revision and checks for a newer one every minute.",
  route: async ({ project, parts, read, ctx }) => {
    const list = parts[2] === 'decisions' && parts.length === 3;
    const one = parts[2] === 'decision' && parts.length === 4 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(parts[3]);
    if (!list && !one) return null;
    if (project.error) return errorView(project, project.error);
    const data = await readDecisionData(project, read);
    if (list) return decisionsView(project, data, Boolean(ctx?.loading));
    const found = decisionView(project, data, parts[3]);
    if (!found) throw new Error(`no decision ${parts[3]}`);
    return found;
  },
};
