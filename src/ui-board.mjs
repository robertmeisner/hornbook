// DH-1261: the read-only Board view of hb ui. Every task of the selected project is a compact card in a column for its
// stage, after a first "Needs you" column and a "With agents" column (DH-1318), all in one horizontally scrolling row
// (below 760 px one stage at a time, DH-1371).
// It reads the task list through the page's pinned, read-only task read, and every card's creation date in one bounded
// `git grep` of the same pinned ledger revision, never one process per task. A date read that fails leaves the cards
// without ages and names why.
import { spawnGit } from '../components/backlog/lib/ledger.mjs';
import { FOLD_AT, age, errorView, ledgerToggle, listArgs, needsText } from './ui-backlog.mjs';
import { badge, byStage, escapeHtml as esc, problems, taskLink } from './ui-components.mjs';
import { fromMemory } from './ui-reads.mjs';

// DH-1371: below 760 px one stage at a time: the stage buttons mark the picked column `shown` and the board `picked`;
// before a pick the first column, Needs you, shows.
const PICK = "const b=event.target.closest('button');if(!b)return;for(const t of this.querySelectorAll('button'))t.setAttribute('aria-pressed',t===b);const s=this.nextElementSibling;s.classList.add('picked');for(const c of s.children)c.classList.toggle('shown',c.dataset.stage===b.dataset.stage)";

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
.stage-card .card-tag{align-self:flex-start;padding:0 7px;border-radius:999px;background:var(--panel-2);font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.stage-col[data-stage=needs-you] .stage-card{border-left:3px solid var(--warn)}
.stage-col[data-stage=with-agents] h2{color:var(--muted)}
.stage-col .fold>summary{padding:4px 2px;font-size:12px}
.stage-all{display:block;padding:4px 2px;font-size:12px}
.stage-tabs{display:none}
@media (max-width:760px){.stage-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}.stage-tabs button{min-height:32px;padding:4px 10px;border:1px solid var(--line);border-radius:999px;background:var(--panel);color:var(--muted);font:inherit;font-size:13px;cursor:pointer}.stage-tabs [aria-pressed=true]{border-color:var(--accent);background:var(--accent-soft);color:var(--accent);font-weight:600}.stage-col{display:none;flex:1 1 auto;width:auto}.stage-board:not(.picked)>.stage-col:first-child,.stage-col.shown{display:block}}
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
export const byOrdinalDesc = (a, b) => (b.ordinal ?? -Infinity) - (a.ordinal ?? -Infinity);

// DH-1342: a link to the whole list of `total` done tasks, after the FOLD_AT shown, as a list's last item.
export const allDoneLink = (href, total) => `<li class="stage-more"><a class="stage-all" href="${esc(href)}?done=all">Show all ${total} done tasks (${total - FOLD_AT} not shown)</a></li>`;

// project: { key, name, ledger, needsYou, agentQueue }; read: the pinned task read; now: ms; dates: () => Map of id ->
// created_date, read once per page; allDone: render every DONE card (`?done=all`), else only the newest FOLD_AT and a link.
export function boardView(project, { read, now, dates, allDone = false }) {
  const link = (id) => taskLink(project.key, id);
  const tasks = read(listArgs(project)).tasks ?? [];
  let created = new Map();
  let problem = '';
  try { created = dates(); } catch (e) { problem = String(e?.message ?? e).split('\n').filter(Boolean).at(-1) ?? 'unreadable'; }
  const card = (t) => {
    const when = age(created.get(t.id), now);
    const tag = t.claimant ? `claimed by ${t.claimant}` : t.condition;
    return `<li class="stage-card"><div class="stage-card-head">${link(t.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(t.title ?? '')}</span>${tag ? `<span class="card-tag">${esc(tag)}</span>` : ''}</li>`;
  };
  // The first FOLD_AT cards, then the rest in a "Show N more" toggle as the list's last item. A capped column (Done
  // unless `allDone`) gets only the cards it shows and, past FOLD_AT of `total`, a link to the whole list instead.
  const tabs = [];
  const column = (stage, label, items, total = 0) => {
    tabs.push(`<button type="button" data-stage="${esc(stage)}" aria-pressed="${!tabs.length}">${esc(label)} ${total || items.length}</button>`);
    const more = total > FOLD_AT ? allDoneLink(`/p/${encodeURIComponent(project.key)}/board`, total)
      : items.length > FOLD_AT ? `<li class="stage-more"><details class="fold"><summary>Show ${items.length - FOLD_AT} more</summary><ul class="stage-cards">${items.slice(FOLD_AT).join('')}</ul></details></li>` : '';
    return `<section class="stage-col" data-stage="${esc(stage)}"><h2>${esc(label)} ${badge(total || items.length)}</h2><ul class="stage-cards">${items.slice(0, FOLD_AT).join('')}${more}</ul></section>`;
  };
  const groups = byStage(tasks);
  // DH-1318: a waiting card names whom it waits on and, when the report gives its start, how long it has waited.
  const waiting = (n) => {
    const when = age(n.since, now);
    return `<li class="stage-card"><div class="stage-card-head">${link(n.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(needsText(n))}</span></li>`;
  };
  const columns = [column('needs-you', 'Needs you', (project.needsYou ?? []).map(waiting)), column('with-agents', 'With agents', (project.agentQueue ?? []).map(waiting))];
  for (const [stage, list] of groups) {
    if (stage !== 'DONE') { columns.push(column(stage, stage, list.map(card))); continue; }
    const done = [...list].sort(byOrdinalDesc);
    columns.push(allDone ? column(stage, stage, done.map(card)) : column(stage, stage, done.slice(0, FOLD_AT).map(card), done.length));
  }
  return `<h1>Board</h1>
<p class="lead">Every task of ${esc(project.name)} in a column for its stage, newest Done first; decisions happen in chat.</p>
${ledgerToggle(project)}
${problem ? problems([`the creation dates cannot be read: ${problem}`], 'Ages not shown') : ''}
<nav class="stage-tabs" aria-label="Stages" onclick="${PICK}">${tabs.join('')}</nav>
<div class="stage-board">${columns.join('')}</div>`;
}

// DH-1261: the stage-column Board; it reads the ledger through the page's verified task script.
export const BOARD_VIEW = {
  id: 'board', label: 'Board', keepOnSwitch: true, style: BOARD_STYLE,
  icon: '<svg class="icon board" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.25" width="3.5" height="11.5" rx="1"/><rect x="6.25" y="2.25" width="3.5" height="7.5" rx="1"/><rect x="10.75" y="2.25" width="3.5" height="9.5" rx="1"/></svg>',
  help: '<strong>Board</strong> shows every task as a compact card in a column for its stage, after <strong>Needs you</strong> for what waits on a person and <strong>With agents</strong>; each column shows 8 cards and folds the rest, and Done shows its newest 8 with a link to all. On a narrow screen it shows one stage at a time, with a button per stage to move between them.',
  route: async ({ project, parts, query, ctx, read }) => {
    if (parts[2] !== 'board' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    return boardView(project, { read: await fromMemory(project, read, [listArgs(project)]), now: ctx.now, dates: () => readCreated(project), allDone: query?.get('done') === 'all' });
  },
};
