// DH-1261: the read-only Board view of hb ui. Every task of the selected project is a compact card in a column for its
// stage, after a first "Needs you" column and a "With agents" column (DH-1318), all in one horizontally scrolling row.
// It reads the task list through the page's pinned, read-only task read, and every card's creation date in one bounded
// `git grep` of the same pinned ledger revision, never one process per task. A date read that fails leaves the cards
// without ages and names why.
import { spawnGit } from '../components/backlog/lib/ledger.mjs';
import { FOLD_AT, age, errorView, ledgerToggle, needsText } from './ui-backlog.mjs';
import { badge, byStage, escapeHtml as esc, problems, taskLink } from './ui-components.mjs';
import { taskJson, verifyScript } from './ui-project.mjs';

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
.stage-col[data-stage=with-agents] h2{color:var(--muted)}
.stage-col .fold>summary{padding:4px 2px;font-size:12px}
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

// The newest-created first (the highest ordinal), a task with no ordinal last.
const byOrdinalDesc = (a, b) => (b.ordinal ?? -Infinity) - (a.ordinal ?? -Infinity);

// project: { key, name, ledger, needsYou, agentQueue }; read: the pinned task read; now: ms; dates: () => Map of id ->
// created_date, read once per page.
export function boardView(project, { read, now, dates }) {
  const link = (id) => taskLink(project.key, id);
  const tasks = read(['list', '--ref', project.ledger, '--no-fetch']).tasks ?? [];
  let created = new Map();
  let problem = '';
  try { created = dates(); } catch (e) { problem = String(e?.message ?? e).split('\n').filter(Boolean).at(-1) ?? 'unreadable'; }
  const card = (t) => {
    const when = age(created.get(t.id), now);
    const tag = t.claimant ? `claimed by ${t.claimant}` : t.condition;
    return `<li class="stage-card"><div class="stage-card-head">${link(t.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(t.title ?? '')}</span>${tag ? `<span class="card-tag">${esc(tag)}</span>` : ''}</li>`;
  };
  // The first FOLD_AT cards, then the rest in a "Show N more" toggle as the list's last item.
  const column = (stage, label, items) => {
    const more = items.length > FOLD_AT ? `<li class="stage-more"><details class="fold"><summary>Show ${items.length - FOLD_AT} more</summary><ul class="stage-cards">${items.slice(FOLD_AT).join('')}</ul></details></li>` : '';
    return `<section class="stage-col" data-stage="${esc(stage)}"><h2>${esc(label)} ${badge(items.length)}</h2><ul class="stage-cards">${items.slice(0, FOLD_AT).join('')}${more}</ul></section>`;
  };
  const groups = byStage(tasks);
  // DH-1318: a waiting card names whom it waits on and, when the report gives its start, how long it has waited.
  const waiting = (n) => {
    const when = age(n.since, now);
    return `<li class="stage-card"><div class="stage-card-head">${link(n.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(needsText(n))}</span></li>`;
  };
  const columns = [column('needs-you', 'Needs you', (project.needsYou ?? []).map(waiting)), column('with-agents', 'With agents', (project.agentQueue ?? []).map(waiting))];
  for (const [stage, list] of groups) columns.push(column(stage, stage, (stage === 'DONE' ? [...list].sort(byOrdinalDesc) : list).map(card)));
  return `<h1>Board</h1>
<p class="lead">Every task of ${esc(project.name)} in a column for its stage, newest Done first; decisions happen in chat.</p>
${ledgerToggle(project)}
${problem ? problems([`the creation dates cannot be read: ${problem}`], 'Ages not shown') : ''}
<div class="stage-board">${columns.join('')}</div>`;
}

// DH-1261: the stage-column Board; it reads the ledger through the page's verified task script.
export const BOARD_VIEW = {
  id: 'board', label: 'Board', keepOnSwitch: true, style: BOARD_STYLE,
  icon: '<svg class="icon board" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.25" width="3.5" height="11.5" rx="1"/><rect x="6.25" y="2.25" width="3.5" height="7.5" rx="1"/><rect x="10.75" y="2.25" width="3.5" height="9.5" rx="1"/></svg>',
  help: '<strong>Board</strong> shows every task as a compact card in a column for its stage, after <strong>Needs you</strong> for what waits on a person and <strong>With agents</strong>; each column shows 8 cards and folds the rest, Done newest-created first.',
  route: ({ project, parts, ctx }) => {
    if (parts[2] !== 'board' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    verifyScript(project);
    return boardView(project, { read: (args) => taskJson(project, args), now: ctx.now, dates: () => readCreated(project) });
  },
};
