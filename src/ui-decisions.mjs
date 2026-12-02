// The hb page's read-only Decisions view (DH-1228): the selected project's recorded decisions and its recorded PO and
// owner decisions and interpreted answers, all read from the page's pinned ledger revision. Nothing here writes: the
// decision itself stays in the chat. Every value is escaped.
import { spawnGit } from '../components/backlog/lib/ledger.mjs';
import { validateReceipt } from '../components/backlog/lib/state.mjs';
import { errorView, listArgs } from './ui-backlog.mjs';
import { ago, badge, card, chip, escapeHtml as esc, stableLink, taskLink } from './ui-components.mjs';

const PAGE_ROWS = 100;
const KINDS = ['po-decision', 'owner-decision', 'interpretation'];
const LABELS = { approve: 'PO approval', decline: 'PO decline', accept: 'Owner acceptance', reject: 'Owner rejection' };
const FOLD_AT = 8;
// shortcut: local stand-in for DH-1312 child 1's shared fold helper; switch to it once it lands.
const fold = (items, wrap) => (items.length <= FOLD_AT ? wrap(items.join(''))
  : `${wrap(items.slice(0, FOLD_AT).join(''))}<details class="fold"><summary>Show ${items.length - FOLD_AT} more</summary>${wrap(items.slice(FOLD_AT).join(''))}</details>`);
const text = (value) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value));

// Every receipt file under a listed task's receipts/<task>/ folder at the pinned revision: `git ls-tree` names them and
// one `git cat-file --batch` process reads the same blobs `git show <pinned>:<path>` would, so a ledger of thousands of
// receipts costs two git starts, not one per file. A file git cannot read comes back with a null body.
function receiptFiles(dir, ledger, taskIds) {
  const run = (args, input) => {
    const res = spawnGit(args, { cwd: dir, input, encoding: 'buffer', maxBuffer: 1 << 28, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (res.status !== 0) throw new Error(`git ${args[0]}: ${(res.stderr ?? '').toString().trim() || `exit ${res.status}`}`);
    return res.stdout;
  };
  const files = run(['ls-tree', '-r', '-z', '--name-only', ledger, '--', 'receipts/'])
    .toString('utf8').split('\0').filter((p) => {
      const parts = p.split('/');
      return parts.length === 3 && taskIds.has(parts[1]) && !p.includes('\n');
    });
  if (!files.length) return [];
  const out = run(['cat-file', '--batch'], Buffer.from(files.map((p) => `${ledger}:${p}\n`).join('')));
  const result = [];
  let at = 0;
  for (const path of files) {
    const end = out.indexOf(0x0a, at);
    const header = out.subarray(at, end).toString('utf8').split(' ');
    if (header[1] !== 'blob') { result.push({ path, body: null }); at = end + 1; continue; }
    const size = Number(header[2]);
    result.push({ path, body: out.subarray(end + 1, end + 1 + size).toString('utf8') });
    at = end + 1 + size + 1;
  }
  return result;
}

// One receipt file as a row for the view, null when it is another receipt type, or { unreadable } naming why it cannot
// be shown. A file that parses but lacks what the model requires of that receipt type is never shown in part.
function receiptRow({ path, body }) {
  const [, taskId, name] = path.split('/');
  const namedKind = KINDS.find((k) => name.includes(`-${k}-`));
  let r;
  try { r = JSON.parse(body ?? ''); } catch (e) { return { unreadable: path, reason: body === null ? 'git cannot read it' : `it is not valid JSON (${e.message})` }; }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { unreadable: path, reason: 'it is not a receipt object' };
  const kind = r.type ?? namedKind;
  if (!KINDS.includes(kind)) return null;
  const problems = r.type === undefined ? ['missing type'] : validateReceipt(r);
  if (r.task !== taskId) problems.push(`it names task ${text(r.task) || 'none'}, not ${taskId}`);
  if (problems.length) return { unreadable: path, reason: problems.join('; ') };
  return { file: path, kind, task: taskId, at: r.at, actor: r.actor.id, outcome: r.outcome, said: r.said, channel: r.channel,
    taskVersion: r.taskVersion, question: r.question, answer: r.answer, done: r.done, criterion: r.criterion };
}

// The selected project's decisions and receipt rows at the project's pinned revision (it never moves while the page
// runs), through the page's reads of the project's task script. A part that cannot be read is named in `unavailable` and
// the rest still shows.
async function collectDecisionData(project, read) {
  const pin = ['--ref', project.ledger, '--no-fetch'];
  const data = { decisions: [], rows: [], unreadable: [], unavailable: [], taskIds: new Set() };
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
  try {
    for (const file of receiptFiles(project.dir, project.ledger, data.taskIds)) {
      const row = receiptRow(file);
      if (row?.unreadable) data.unreadable.push(row);
      else if (row) data.rows.push(row);
    }
  } catch (e) { data.unavailable.push(`the receipts cannot be read (${e.message})`); }
  data.rows.sort((a, b) => String(b.at).localeCompare(String(a.at)) || a.file.localeCompare(b.file));
  return data;
}

// The data is kept on the project until the page stops; data with a part that could not be read is not kept, so the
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

function decisionCard(project, data, d) {
  const f = d.fields;
  const links = relations(f).map(([label, id]) => `<span class="relation">${esc(label)} ${decisionLink(project, data, id)}</span>`).join('');
  return card({
    cls: 'card decision-card', title: text(f.title), tail: links,
    head: `<a class="task-link" href="${pageBase(project)}/decision/${encodeURIComponent(d.id)}">${esc(d.id)}</a>${chip(text(f.status))}${f.task ? `<span class="claimant">${knownTask(project, data, text(f.task))}</span>` : ''}`,
  });
}

// One receipt as a closed row: the kind, task, recorder and time show; the words, source and version show when opened.
const record = (cls, label, summary, more) => `<li class="record ${cls}"><details class="record-more"><summary><span class="type">${esc(label)}</span>${summary}</summary>${more}</details></li>`;

function rowItem(project, data, row, now) {
  const task = knownTask(project, data, row.task);
  const at = `<span class="who">${ago(row.at, now)}</span>`;
  const by = `<span class="who">recorded by ${esc(row.actor)}</span>`;
  if (row.kind === 'interpretation') {
    const given = row.done !== undefined ? `<p><strong>Done:</strong> ${esc(text(row.done))}</p>` : `<p><strong>Criterion ${esc(text(row.criterion))}:</strong> ${esc(text(row.answer))}</p>`;
    return record('answer', 'Answer', `${task} ${by} ${at}`, `<p><strong>Question:</strong> ${esc(text(row.question))}</p>${given}<p class="who">answered task version ${esc(text(row.taskVersion).slice(0, 12))}</p>`);
  }
  const label = row.kind === 'po-decision' ? (LABELS[row.outcome] ?? 'PO decision') : (LABELS[row.outcome] ?? 'Owner decision');
  const decided = row.said
    ? `<p class="said"><strong>${esc(text(row.said.person))}</strong> said: <q>${esc(text(row.said.words))}</q></p><p class="who">source: ${esc(text(row.said.source))}</p>`
    : `<p class="said">Channel: ${esc(text(row.channel))}</p>`;
  const version = row.taskVersion ? `<p class="who">task version ${esc(text(row.taskVersion).slice(0, 12))}</p>` : '';
  return record('decision-row', label, `${task} ${by} ${at}`, `${decided}${version}`);
}

// `page` counts from 1; each page holds PAGE_ROWS receipt rows, newest first, and links the next one.
function decisionsView(project, data, page, now) {
  const cards = data.decisions.length ? fold(data.decisions.map((d) => decisionCard(project, data, d)), (html) => `<ul class="card-list">${html}</ul>`) : '<p class="empty">No decisions are recorded.</p>';
  const shown = data.rows.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS);
  const next = data.rows.length > page * PAGE_ROWS ? `<p class="pager"><a href="${pageBase(project)}/decisions?page=${page + 1}">Next ${PAGE_ROWS}</a></p>` : '';
  const rows = shown.length ? `${fold(shown.map((r) => rowItem(project, data, r, now)), (html) => `<ul class="records">${html}</ul>`)}${next}`
    : data.rows.length ? '<p class="empty">No rows on this page.</p>' : '<p class="empty">No approvals, acceptances, rejections or answers are recorded.</p>';
  const notes = [...data.unavailable.map((u) => `<li>${esc(u)}</li>`), ...data.unreadable.map((u) => `<li><code>${esc(u.unreadable)}</code>: ${esc(u.reason)}</li>`)];
  return `<h1>Decisions ${badge(project.name)}</h1>
<p class="lead">Recorded decisions and approvals; decisions are made in chat, not on this page.</p>
<details class="ledger-more"><summary>Ledger</summary>Read at ledger revision ${esc(String(project.ledger).slice(0, 12))}, pinned until the page restarts.</details>
<div class="detail full">
<section><h2>Project decisions</h2>${cards}</section>
<section><h2>Approvals, acceptances, rejections and answers</h2>${rows}</section>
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
<h1>${esc(text(f.title))}</h1>
<p class="lead">${esc(d.id)}</p>
${stableLink(`${key}/decision/${encodeURIComponent(d.id)}`)}
<div class="detail">
<section><h2>Record</h2><ul class="history">${facts}</ul></section>
${body}
</div>`;
}

const DECISIONS_STYLE = `
.records{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:var(--radius);overflow:hidden}
.record+.record{border-top:1px solid var(--line)}
.record-more summary{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;padding:8px 12px;cursor:pointer;list-style:none}
.record-more summary::-webkit-details-marker{display:none}
.record-more summary::before{content:"";flex:none;width:6px;height:6px;border-right:1.5px solid var(--muted);border-bottom:1.5px solid var(--muted);transform:rotate(-45deg);transition:transform .15s}
.record-more[open] summary::before{transform:rotate(45deg)}
.record-more summary:hover,.record-more[open]{background:var(--panel-2)}
.record-more summary .who:last-child{margin-left:auto}
.record-more>p{margin:0;padding:0 12px 8px 28px;white-space:pre-line}
.record .type{padding:1px 8px;border-radius:999px;background:var(--accent-soft);color:var(--accent);font-size:12px;font-weight:600}
.record .who,.decision-card .relation{color:var(--muted);font-size:12px}
.decision-card .relation{order:5}
.ledger-more{margin:-6px 0 14px;color:var(--muted);font-size:12px}.ledger-more summary,.fold>summary{cursor:pointer;color:var(--muted)}
.fold>summary{margin:8px 0;font-size:13px}
.detail.full{max-width:none}
`;

// DH-1228's Decisions view (DH-1256): it reads receipts through the page's verified task script. A missing decision
// throws `no decision <id>`, which the request handler answers with 404.
export const DECISIONS_VIEW = {
  id: 'decisions', label: 'Decisions', on: ['decisions', 'decision'], keepOnSwitch: true, style: DECISIONS_STYLE,
  icon: '<svg class="icon decisions" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.75" y="1.75" width="10.5" height="12.5" rx="2.2"/><path d="m5.5 7.6 1.7 1.7 3.3-3.4M5.5 11.5h5"/></svg>',
  help: '<strong>Decisions</strong> reads recorded project decisions and recorded approvals, acceptances, rejections and answers.',
  route: async ({ project, parts, query, ctx, read }) => {
    const list = parts[2] === 'decisions' && parts.length === 3;
    const one = parts[2] === 'decision' && parts.length === 4 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(parts[3]);
    if (!list && !one) return null;
    if (project.error) return errorView(project, project.error);
    const data = await readDecisionData(project, read);
    // Any page that is not a whole number from 1 opens the first; times are relative to the request time, or the clock without a ctx.
    if (list) return decisionsView(project, data, Math.max(1, Number.parseInt(query?.get('page') ?? '', 10) || 1), ctx?.now ?? Date.now());
    const found = decisionView(project, data, parts[3]);
    if (!found) throw new Error(`no decision ${parts[3]}`);
    return found;
  },
};
