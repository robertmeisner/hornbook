// DH-1261: the read-only Board view of hb ui. Every task of the selected project is a compact card in a column for its
// stage, after a first "Needs you" column, all in one horizontally scrolling row. It reads the task list through the
// page's pinned, read-only task read, and every card's creation date in one bounded `git grep` of the same pinned ledger
// revision, never one process per task. A date read that fails leaves the cards without ages and names why.
import { spawnGit } from '../components/backlog/lib/ledger.mjs';

const STAGES = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];
const DONE_SHOWN = 10;
const DAY = 86400000;

// The Board's own class names, so the Backlog's `.board`, `.stage` and `.card` rules stay as they are.
export const BOARD_STYLE = `
.stage-board{display:flex;flex-wrap:nowrap;gap:12px;align-items:flex-start;overflow-x:auto;padding-bottom:8px}
.stage-col{flex:0 0 250px;width:250px;margin:0;padding:10px;background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius)}
.stage-col h2{display:flex;align-items:center;gap:6px;margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.stage-col h2 .badge{margin-left:auto;background:var(--panel);color:var(--muted);border:1px solid var(--line)}
.stage-col[data-stage=needs-you] h2{color:var(--warn)}
.stage-cards{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.stage-card{display:flex;flex-direction:column;gap:2px;padding:7px 9px;background:var(--panel);border:1px solid var(--line);border-radius:8px;font-size:13px;line-height:1.35}
.stage-card-head{display:flex;align-items:center;gap:6px}
.stage-card-head .task-link{font-weight:650;text-decoration:none}
.stage-card .age{margin-left:auto;color:var(--muted);font-size:12px}
.stage-card .card-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden}
.stage-card .card-tag{align-self:flex-start;padding:0 7px;border-radius:999px;background:var(--panel-2);font-size:11px;color:var(--muted);overflow-wrap:anywhere}
.stage-col[data-stage=needs-you] .stage-card{border-left:3px solid var(--warn)}
.stage-more{padding:4px 2px;color:var(--muted);font-size:12px}
`;

// Every task's created_date at the pinned revision, by task id, from one git grep over the ledger's task files. The
// first `id:` and `created_date:` line of each file count; a missing value leaves that task without an age.
export function readCreated(project) {
  const res = spawnGit(['grep', '-z', '-I', '--no-color', '-E', '^(id|created_date):', project.ledger, '--', 'tasks/'],
    { cwd: project.dir, encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  // git grep exits 1 when nothing matches.
  if (res.status !== 0 && res.status !== 1) throw new Error(`git grep: ${String(res.stderr ?? '').trim().split('\n').at(-1) || `exit ${res.status}`}`);
  const files = new Map();
  // -z ends the `<rev>:<path>` name with NUL, so a path holding a colon still splits right.
  for (const line of String(res.stdout).split('\n')) {
    const cut = line.indexOf('\0');
    if (cut < 0) continue;
    const m = /^(id|created_date):\s*["']?([^"'\r]*?)["']?\s*$/.exec(line.slice(cut + 1));
    if (!m) continue;
    const file = files.get(line.slice(0, cut)) ?? {};
    file[m[1]] ??= m[2];
    files.set(line.slice(0, cut), file);
  }
  return new Map([...files.values()].filter((f) => f.id && f.created_date).map((f) => [f.id, f.created_date]));
}

// `YYYY-MM-DD` or the ledger's UTC `YYYY-MM-DD HH:MM` as an age: days, else hours, else minutes; null when unreadable.
export function age(created, now) {
  const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d))?/.exec(String(created ?? ''));
  const ms = m ? now - Date.parse(`${m[1]}T${m[2] ?? '00:00'}:00Z`) : NaN;
  if (!(ms >= 0)) return null;
  return ms >= DAY ? `${Math.floor(ms / DAY)}d` : ms >= 3600000 ? `${Math.floor(ms / 3600000)}h` : `${Math.floor(ms / 60000)}m`;
}

// The newest-created first (the highest ordinal), a task with no ordinal last.
const byOrdinalDesc = (a, b) => (b.ordinal ?? -Infinity) - (a.ordinal ?? -Infinity);

// project: { key, name, ledger, needsYou }; read: the pinned task read; esc: the page's escape; now: ms;
// dates: () => Map of id -> created_date, read once per page.
export function boardView(project, { read, esc, now, dates }) {
  const key = encodeURIComponent(project.key);
  const link = (id) => `<a class="task-link" href="/p/${key}/task/${encodeURIComponent(id)}">${esc(id)}</a>`;
  const tasks = read(['list', '--ref', project.ledger, '--no-fetch']).tasks ?? [];
  let created = new Map();
  let problem = '';
  try { created = dates(); } catch (e) { problem = String(e?.message ?? e).split('\n').filter(Boolean).at(-1) ?? 'unreadable'; }
  const card = (t) => {
    const when = age(created.get(t.id), now);
    const tag = t.claimant ? `claimed by ${t.claimant}` : t.condition;
    return `<li class="stage-card"><div class="stage-card-head">${link(t.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(t.title ?? '')}</span>${tag ? `<span class="card-tag">${esc(tag)}</span>` : ''}</li>`;
  };
  const column = (stage, label, count, items, more = '') => `<section class="stage-col" data-stage="${esc(stage)}"><h2>${esc(label)} <span class="badge">${count}</span></h2><ul class="stage-cards">${items}${more}</ul></section>`;
  const groups = new Map(STAGES.map((s) => [s, []]));
  for (const t of tasks) {
    if (!groups.has(t.stage)) groups.set(t.stage, []);
    groups.get(t.stage).push(t);
  }
  const needs = project.needsYou ?? [];
  const needsCards = needs.map((n) => `<li class="stage-card">${link(n.id)}<span class="card-title"><strong>${esc(n.outcome ?? '')}</strong> ${esc(n.result ?? '')}</span></li>`).join('');
  const columns = [column('needs-you', 'Needs you', needs.length, needsCards)];
  for (const [stage, list] of groups) {
    const shown = stage === 'DONE' ? [...list].sort(byOrdinalDesc).slice(0, DONE_SHOWN) : list;
    const rest = list.length - shown.length;
    columns.push(column(stage, stage, list.length, shown.map(card).join(''), rest > 0 ? `<li class="stage-more">${rest} more</li>` : ''));
  }
  return `<h1>Board</h1>
<p class="lead">Every task of ${esc(project.name)} in a column for its stage, at ledger ${esc(String(project.ledger).slice(0, 12))}, read when this page started. Done shows the 10 newest-created tasks; decisions happen in chat.</p>
${problem ? `<ul class="source-problems" role="alert"><li class="source-problem"><strong>Ages not shown:</strong> the creation dates cannot be read: ${esc(problem)}</li></ul>` : ''}
<div class="stage-board">${columns.join('')}</div>`;
}
