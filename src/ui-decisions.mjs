// The hb page's read-only Decisions view (DH-1228): the selected project's recorded decisions, read from the page's
// ledger revision. PO approvals and owner acceptances are read on each task's page and History, not here (DH-1395).
// Nothing here writes: the decision itself stays in the chat. Every value is escaped.
import { errorView, listArgs } from './ui-backlog.mjs';
import { chip, details, escapeHtml as esc, howLink, markdown, stableLink, taskLink } from './ui-components.mjs';
import { firstSentence } from './ui-documents.mjs';

const FOLD_AT = 8;
// The shared Show N more fold, with each half in its own list, since a fold cannot sit inside the list.
const fold = (items, wrap) => wrap(items.slice(0, FOLD_AT).join('')) + (items.length > FOLD_AT ? details(`Show ${items.length - FOLD_AT} more`, wrap(items.slice(FOLD_AT).join(''))) : '');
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

// The full record, Decision first, then Consequences and the related decisions, with Context in a closed fold. `h` is
// the heading level: 2 on the decision's own page, 3 inside a row. DH-1830: each text is rendered as the shared markdown,
// which escapes markup.
function record(project, data, d, h) {
  const md = (name) => markdown(project.key, text(d.sections[name]));
  const part = (name, cls) => (d.sections[name] ? `<div class="${cls}"><h${h}>${esc(name[0].toUpperCase() + name.slice(1))}</h${h}>${md(name)}</div>` : '');
  const links = relations(d.fields).map(([label, id]) => `<li><span class="type">${esc(label)}</span> ${decisionLink(project, data, id)}</li>`).join('');
  return `${part('decision', 'record-part')}${part('consequences', 'record-part')}${links ? `<ul class="decision-relations">${links}</ul>` : ''}${d.sections.context ? `<details class="more record-context"><summary>Context</summary>${md('context')}</details>` : ''}`;
}

// DH-1728: one compact row a click unfolds: date, title and task; an earlier decision names the decision that replaced
// it. DH-1830: the title already says what was decided, so the Decision text shows only in the unfolded record, and a
// status chip shows only when it is not accepted. No id shows on the row; the unfolded record links the decision's page.
function decisionRow(project, data, d) {
  const f = d.fields;
  const status = text(f.status);
  const replaced = superseded(d) && f.superseded_by ? `<span class="replaced">Replaced by ${decisionLink(project, data, text(f.superseded_by))}</span>` : '';
  const summary = `${dateTag(text(f.date))}<span class="decision-title">${esc(text(f.title))}</span>${status === 'accepted' ? '' : chip(status)}${f.task ? `<span class="decision-task">${knownTask(project, data, text(f.task))}</span>` : ''}${replaced}`;
  return `<li class="decision-row"><details><summary>${summary}</summary><div class="record">${record(project, data, d, 3)}<p class="decision-page"><a href="${pageHref(project, d.id)}">Open this decision's page</a></p></div></details></li>`;
}

// DH-1728: each task with an open question for a decider (the report's Decision items, on people and agents), one line
// per task: its first question's first sentence, who decides and the task link. DH-1830: with none, or while it loads,
// the part is one line with no heading.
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
  const one = loading ? 'Loading what waits for a decision; reload the page in a moment.' : lines.length ? '' : 'Nothing waits for a decision.';
  return `<section class="waiting-for">${one ? `<p class="empty">${one}</p>` : `<h2>Waiting for a decision</h2><ul class="decision-rows">${lines.join('')}</ul>`}</section>`;
}

// DH-2880: newest first; a decision without a readable date stands last, and of one time the later recorded leads.
const dated = (d) => (Number.isNaN(Date.parse(text(d.fields.date))) ? -Infinity : Date.parse(text(d.fields.date)));
const newestFirst = (decisions) => decisions.toReversed().sort((a, b) => (dated(a) === dated(b) ? 0 : dated(b) - dated(a)));
// The record names no decider, only who wrote it down, so the view says so once instead of guessing.
const NO_DECIDER = 'hb does not record who decided.';

function decisionsView(project, data, loading) {
  const rows = (list) => list.map((d) => decisionRow(project, data, d));
  const wrap = (html) => `<ul class="decision-rows">${html}</ul>`;
  const decisions = newestFirst(data.decisions);
  const current = decisions.filter((d) => !superseded(d));
  const earlier = decisions.filter(superseded);
  const list = current.length ? fold(rows(current), wrap) : `<p class="empty">${earlier.length ? 'No decision is in force.' : 'No decisions are recorded.'}</p>`;
  const folded = earlier.length ? details(`Earlier decisions (${earlier.length})`, wrap(rows(earlier).join(''))) : '';
  const notes = data.unavailable.map((u) => `<li>${esc(u)}</li>`);
  return `<h1>Decisions</h1>${howLink(project.key, 'decisions', 'decisions')}
<div class="detail full">
${waitingSection(project, loading)}
<section><h2>Project decisions</h2>${decisions.length ? `<p class="decision-note">Newest first. ${NO_DECIDER}</p>` : ''}${list}${folded}</section>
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
<p class="decision-facts">${facts}<span class="decision-note">${NO_DECIDER}</span></p>
<div class="detail">
${record(project, data, d, 2)}
${stableLink(pageHref(project, d.id))}
</div>`;
}

// DH-1857: Chromatic Motion. Each row is glass with a soft chroma edge (a waiting one the warning edge) and glows while
// it is open; a decision's own page reads on a near-opaque surface. Rows come into focus as they scroll in.
const DECISIONS_STYLE = `
.decision-rows{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
.decision-rows>li{min-width:0;padding:11px 16px 11px 18px;background:linear-gradient(180deg,transparent,var(--chroma-1) 22%,var(--chroma-2) 50%,var(--chroma-3) 78%,transparent) 0 0/3px 100% no-repeat,var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);overflow-wrap:anywhere;transition:border-color .25s,box-shadow .25s}
.decision-rows>li:hover{border-color:color-mix(in srgb,var(--accent) 35%,transparent)}
.decision-rows>li:has(>details[open]){box-shadow:var(--glow)}
.decision-rows>.waiting{margin:0;background:linear-gradient(180deg,transparent,var(--warn) 22%,var(--warn) 78%,transparent) 0 0/3px 100% no-repeat,var(--glass-2)}
.decision-rows .waiting,.decision-row>details>summary,.decision-facts{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;min-width:0;overflow-wrap:anywhere}
.decision-row>details>summary{cursor:pointer;list-style:none}
.decision-row>details>summary::-webkit-details-marker{display:none}
.decision-row>details>summary::before{content:'▸';color:var(--accent)}.decision-row>details[open]>summary::before{content:'▾'}
.decision-rows .decision-date,.decision-facts .decision-date{font-size:var(--text-sm);font-weight:400;color:var(--muted);font-variant-numeric:tabular-nums}
.decision-row .decision-title{font-weight:600;color:var(--text)}
.decision-rows .question{flex:1 1 100%;min-width:0;order:2;color:var(--text);font-size:var(--text-md)}
.decision-rows .who,.decision-row .replaced,.decision-task{color:var(--muted);font-size:var(--text-xs)}
.decision-rows .who{order:3}
.decision-note{color:var(--muted);font-size:var(--text-sm)}p.decision-note{margin:0 0 10px}
.decision-row .record{margin-top:10px;padding-top:2px;border-top:1px solid var(--glass-line)}.decision-row .record h3{margin:10px 0 4px}
.record-part :is(p,ul,ol),.record-context :is(p,ul,ol){margin:0 0 8px}
.decision-relations{list-style:none;margin:0 0 8px;padding:0;font-size:var(--text-sm)}.decision-relations .type{color:var(--muted)}
.detail.full{max-width:none}
.detail:has(>.record-part){padding:20px 24px;background:color-mix(in srgb,var(--panel) 94%,transparent);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){
.decision-rows>li{animation:hb-reveal linear both;animation-timeline:view();animation-range:entry 0px entry min(90px,100%)}
.decision-rows>li:nth-child(even){animation-range:entry min(24px,25%) entry min(114px,100%)}
}}
`;

// DH-1228's Decisions view (DH-1256): it reads decisions through the page's verified task script. A missing decision
// throws `no decision <id>`, which the request handler answers with 404.
export const DECISIONS_VIEW = {
  id: 'decisions', label: 'Decisions', manual: 'decisions', on: ['decisions', 'decision'], keepOnSwitch: true, style: DECISIONS_STYLE,
  icon: '<svg class="icon decisions" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.75" y="1.75" width="10.5" height="12.5" rx="2.2"/><path d="m5.5 7.6 1.7 1.7 3.3-3.4M5.5 11.5h5"/></svg>',
  help: "<strong>Decisions</strong> shows what waits for a decision, then each decision in force, newest first, with earlier ones folded; approvals and acceptances are on each task's page. The page reads one ledger revision and checks for a newer one every minute.",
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
