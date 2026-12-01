// The hb page's read-only Decisions view (DH-1228): the selected project's recorded decisions and its recorded PO and
// owner decisions and interpreted answers, all read from the page's pinned ledger revision. Nothing here writes: the
// decision itself stays in the chat. Every value is escaped by the caller's `esc`.
import { spawnGit } from '../components/backlog/lib/ledger.mjs';
import { validateReceipt } from '../components/backlog/lib/state.mjs';

const KINDS = ['po-decision', 'owner-decision', 'interpretation'];
const LABELS = { approve: 'PO approval', decline: 'PO decline', accept: 'Owner acceptance', reject: 'Owner rejection' };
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

// The selected project's decisions and receipt rows, read once at the project's pinned revision (it never moves while the
// page runs). `taskJson(project, args)` is the page's verified read of the project's task script. A part that cannot be
// read is named in `unavailable` and the rest still shows.
export function readDecisionData(project, taskJson) {
  if (project.decisionData) return project.decisionData;
  const pin = ['--ref', project.ledger, '--no-fetch'];
  const data = { decisions: [], rows: [], unreadable: [], unavailable: [], taskIds: new Set() };
  let tasks = [];
  try { tasks = taskJson(project, ['list', ...pin]).tasks ?? []; } catch (e) { data.unavailable.push(`the task list cannot be read (${e.message})`); }
  data.taskIds = new Set(tasks.map((t) => t.id));
  try {
    for (const d of taskJson(project, ['decision', 'list', ...pin]).decisions ?? []) {
      try {
        const shown = taskJson(project, ['decision', 'show', d.id, ...pin]);
        data.decisions.push({ id: shown.id ?? d.id, fields: shown.fields ?? {}, sections: shown.sections ?? {} });
      } catch (e) { data.unavailable.push(`${d.id} cannot be read (${e.message})`); }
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
  project.decisionData = data;
  return data;
}

const pageBase = (project) => `/p/${encodeURIComponent(project.key)}`;
const taskLink = (project, data, id, esc) => (id && data.taskIds.has(id)
  ? `<a class="task-link" href="${pageBase(project)}/task/${encodeURIComponent(id)}">${esc(id)}</a>` : esc(id ?? ''));
const decisionLink = (project, data, id, esc) => (data.decisions.some((d) => d.id === id)
  ? `<a class="decision-link" href="${pageBase(project)}/decision/${encodeURIComponent(id)}">${esc(id)}</a>` : esc(id));

// The decisions a decision names or is named by: [label, id] pairs in the order they read best.
const relations = (fields) => [['Supersedes', fields.supersedes], ['Partly supersedes', fields.partly_supersedes], ['Superseded by', fields.superseded_by], ['Partly superseded by', fields.partly_superseded_by]]
  .filter(([, id]) => id).map(([label, id]) => [label, text(id)]);

function decisionCard(project, data, d, esc) {
  const f = d.fields;
  const links = relations(f).map(([label, id]) => `<span class="relation">${esc(label)} ${decisionLink(project, data, id, esc)}</span>`).join('');
  return `<li class="card decision-card"><a class="task-link" href="${pageBase(project)}/decision/${encodeURIComponent(d.id)}">${esc(d.id)}</a><span class="stage-tag">${esc(text(f.status))}</span>${f.task ? `<span class="claimant">${taskLink(project, data, text(f.task), esc)}</span>` : ''}<span class="task-title">${esc(text(f.title))}</span>${links}</li>`;
}

function rowItem(project, data, row, esc) {
  const task = taskLink(project, data, row.task, esc);
  const at = `<span class="who">${esc(text(row.at))}</span>`;
  const by = `<span class="who">recorded by ${esc(row.actor)}</span>`;
  if (row.kind === 'interpretation') {
    const given = row.done !== undefined ? `<p><strong>Done:</strong> ${esc(text(row.done))}</p>` : `<p><strong>Criterion ${esc(text(row.criterion))}:</strong> ${esc(text(row.answer))}</p>`;
    return `<li class="record answer"><span class="type">Answer</span>${task} ${by} ${at}<p><strong>Question:</strong> ${esc(text(row.question))}</p>${given}<p class="who">answered task version ${esc(text(row.taskVersion).slice(0, 12))}</p></li>`;
  }
  const label = row.kind === 'po-decision' ? (LABELS[row.outcome] ?? 'PO decision') : (LABELS[row.outcome] ?? 'Owner decision');
  const decided = row.said
    ? `<p class="said"><strong>${esc(text(row.said.person))}</strong> said: <q>${esc(text(row.said.words))}</q></p><p class="who">source: ${esc(text(row.said.source))}</p>`
    : `<p class="said">Channel: ${esc(text(row.channel))}</p>`;
  const version = row.taskVersion ? `<p class="who">task version ${esc(text(row.taskVersion).slice(0, 12))}</p>` : '';
  return `<li class="record decision-row"><span class="type">${esc(label)}</span>${task} ${by} ${at}${decided}${version}</li>`;
}

export function decisionsView(project, data, esc) {
  const cards = data.decisions.length ? `<ul class="card-list">${data.decisions.map((d) => decisionCard(project, data, d, esc)).join('')}</ul>` : '<p class="empty">No decisions are recorded.</p>';
  const rows = data.rows.length ? `<ul class="records">${data.rows.map((r) => rowItem(project, data, r, esc)).join('')}</ul>` : '<p class="empty">No approvals, acceptances, rejections or answers are recorded.</p>';
  const notes = [...data.unavailable.map((u) => `<li>${esc(u)}</li>`), ...data.unreadable.map((u) => `<li><code>${esc(u.unreadable)}</code>: ${esc(u.reason)}</li>`)];
  return `<h1>Decisions <span class="badge">${esc(project.name)}</span></h1>
<p class="lead">Recorded at ledger ${esc(String(project.ledger).slice(0, 12))}, read when this page started. Decisions are made in chat, not on this page.</p>
<div class="detail">
<section><h2>Project decisions</h2>${cards}</section>
<section><h2>Approvals, acceptances, rejections and answers</h2>${rows}</section>
${notes.length ? `<section class="unreadable"><h2>Not shown</h2><p>These could not be read, so nothing is shown for them:</p><ul class="findings">${notes.join('')}</ul></section>` : ''}
</div>`;
}

// One decision in full, or null when the ledger holds no such decision.
export function decisionView(project, data, id, esc) {
  const d = data.decisions.find((x) => x.id === id);
  if (!d) return null;
  const f = d.fields;
  const key = pageBase(project);
  const body = ['context', 'decision', 'consequences'].filter((s) => d.sections[s]).map((s) => `<section><h2>${esc(s[0].toUpperCase() + s.slice(1))}</h2><p>${esc(d.sections[s])}</p></section>`).join('');
  const facts = [
    ['Status', esc(text(f.status))],
    ...(f.date ? [['Recorded', esc(text(f.date))]] : []),
    ...(f.task ? [['Task', taskLink(project, data, text(f.task), esc)]] : []),
    ...relations(f).map(([label, other]) => [label, decisionLink(project, data, other, esc)]),
    ...(f.replaces ? [['Replaces', esc(text(f.replaces))]] : []),
  ].map(([label, value]) => `<li><span class="type">${esc(label)}</span>${value}</li>`).join('');
  return `<p class="crumb"><a href="${key}/decisions">Decisions</a> / ${esc(d.id)}</p>
<h1>${esc(text(f.title))}</h1>
<p class="lead">${esc(d.id)}</p>
<p class="stable">Stable link: <a class="stable-link" href="${key}/decision/${encodeURIComponent(d.id)}">${key}/decision/${esc(encodeURIComponent(d.id))}</a></p>
<div class="detail">
<section><h2>Record</h2><ul class="history">${facts}</ul></section>
${body}
</div>`;
}
