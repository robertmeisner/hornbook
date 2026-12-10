// DH-1261: the stage board of hb ui, which the Tasks view shows as its default layout (DH-1440). Every task of the
// selected project is a compact card in a column for its stage, after a first "Needs you" column and a "With agents"
// column (DH-1318), all in one row that scrolls sideways in its own bordered box (DH-1480; below 760 px one stage at a
// time, DH-1371).
// It reads the task list through the page's pinned, read-only task read, and every card's creation date in one bounded
// `git grep` of the same pinned ledger revision, never one process per task. A date read that fails leaves the cards
// without ages and names why.
import { spawnGit } from '../components/backlog/lib/ledger.mjs';
import { currentWorkflow } from './names.mjs';
import { FOLD_AT, age, ledgerToggle, listArgs, needsText } from './ui-backlog.mjs';
import { badge, byStage, escapeHtml as esc, howLink, problems, taskLink } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { runHref } from './ui-workflows.mjs';

// DH-1371: below 760 px one stage at a time: a stage chip marks itself current and its column `shown`, with no jump.
// DH-1480: the board, marked `picked`, opens with its start stage so marked (boardView). DH-1750: on a wider window a
// chip is a plain link to its column's id, so the browser brings that column into view.
const PICK = "const a=event.target.closest('a');if(!a||!matchMedia('(max-width:760px)').matches)return;event.preventDefault();for(const t of this.querySelectorAll('a'))if(t===a)t.setAttribute('aria-current','true');else t.removeAttribute('aria-current');const s=this.nextElementSibling.querySelector('.stage-board');for(const c of s.children)c.classList.toggle('shown',c.dataset.stage===a.dataset.stage)";

// The board's own class names, apart from the shared `.card` rules.
export const BOARD_STYLE = `
.stage-scroll{isolation:isolate;min-width:0;overflow-x:auto;overflow-y:auto;max-height:max(360px,calc(100vh - 220px));padding:0 10px 10px;border:1px solid var(--line);border-radius:var(--radius)}
.stage-hint{position:sticky;left:0;margin:0;padding:8px 0;color:var(--muted);font-size:12px}
.stage-board{display:flex;flex-wrap:nowrap;gap:12px;align-items:flex-start;width:max-content}
.stage-board::after{content:"";position:sticky;right:0;flex:0 0 32px;align-self:stretch;margin-left:-12px;background:linear-gradient(90deg,transparent,var(--bg));pointer-events:none}
.stage-col{flex:0 0 250px;width:250px;margin:0;padding:10px;background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius)}
.stage-col h2{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:6px;margin:-10px -10px 8px;padding:10px;background:var(--panel-2);border-radius:var(--radius) var(--radius) 0 0;font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.stage-col h2 .badge{margin-left:auto;background:var(--panel);color:var(--muted);border:1px solid var(--line)}
.stage-col[data-stage=needs-you] h2{color:var(--warn)}
.stage-cards{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.stage-card{display:flex;flex-direction:column;gap:2px;padding:7px 9px;background:var(--panel);border:1px solid var(--line);border-radius:8px;font-size:13px;line-height:1.35}
.stage-card-head{display:flex;align-items:center;gap:6px}
.stage-card-head .task-link{font-weight:650;text-decoration:none}
.stage-card .age{margin-left:auto;color:var(--muted);font-size:12px}
.stage-card .card-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden}
.stage-card.selected{border-color:var(--accent);box-shadow:inset 3px 0 0 var(--accent)}
.stage-card .card-tag{align-self:flex-start;padding:0 7px;border-radius:999px;background:var(--panel-2);font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.stage-col[data-stage=needs-you] .stage-card{border-left:3px solid var(--warn);animation:hb-attention 1.2s ease-out 1}
@media (prefers-reduced-motion: reduce){.stage-col[data-stage=needs-you] .stage-card{animation:none}}
.stage-card .card-live{display:flex;flex-wrap:wrap;align-items:center;gap:6px;align-self:flex-start;color:var(--accent);font-size:12px;text-decoration:none;overflow-wrap:anywhere}
.stage-card .card-live time{color:var(--muted);font-variant-numeric:tabular-nums}
.stage-col[data-stage=with-agents] h2{color:var(--muted)}
.stage-col .fold>summary{padding:4px 2px;font-size:12px}
.stage-all{display:block;padding:4px 2px;font-size:12px}
.stage-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}
.stage-tabs a{display:inline-flex;align-items:center;min-height:32px;padding:4px 10px;border:1px solid var(--line);border-radius:999px;background:var(--panel);color:var(--muted);font-size:13px;text-decoration:none}
.stage-tabs a:hover{color:var(--text)}
@media (max-width:760px){.stage-tabs [aria-current=true]{border-color:var(--accent);background:var(--accent-soft);color:var(--accent);font-weight:600}.stage-col{display:none;flex:1 1 auto;width:auto}.stage-col.shown{display:block}.stage-col h2{position:static;margin:0 0 8px;padding:0;background:none}.stage-scroll{max-height:none;overflow:visible;padding:0;border:0}.stage-hint,.stage-board::after{display:none}.stage-board{width:auto}}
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

// DH-1685: each task's newest run in progress, from the runs Archon's run list holds for this checkout (ctx.ownRuns,
// newest start first, as the top bar's running counter reads them, DH-1469): the task its journal launch row names, else
// the task its message names.
export function runsByTask(runs, journal) {
  const out = new Map();
  for (const run of runs ?? []) {
    const task = journal.launches.get(run.id)?.task ?? /^Backlog task (\S+)/.exec(run.user_message ?? '')?.[1];
    if (task && !out.has(task)) out.set(task, run);
  }
  return out;
}

const DOING = { 'hornbook-task': 'building', 'hornbook-groom': 'grooming' };

// DH-1685: a card's live line, linked to the run's page: a pulsing dot (none while the run is paused), what is happening
// ('building', 'grooming' or another workflow's name), the step and a clock that counts from the run's start (DH-1682).
export function liveLine(project, run, now) {
  if (!run) return '';
  const paused = run.status === 'paused';
  const what = [DOING[currentWorkflow(run.workflow_name)] ?? run.workflow_name ?? 'a run', paused ? 'paused' : run.current_step_name].filter(Boolean).join(' · ');
  const start = Date.parse(run.started_at);
  const clock = Number.isFinite(start) ? ` <time class="ticking" datetime="${new Date(start).toISOString()}">${duration(Math.max(0, now - start))}</time>` : '';
  return `<a class="card-live" href="${runHref(project, run.id)}" title="Run ${esc(run.id)}">${paused ? '' : '<span class="live-dot" aria-hidden="true"></span>'}${esc(what)}${clock}</a>`;
}

// DH-1578: the line that stands in for what waits on people and agents while the page's start report runs.
export const LOADING_WAITING = 'Loading what waits on people and agents; this page reloads itself.';

// The newest-created first (the highest ordinal), a task with no ordinal last.
export const byOrdinalDesc = (a, b) => (b.ordinal ?? -Infinity) - (a.ordinal ?? -Infinity);

// DH-1342: a link to `href`, the whole list of `total` done tasks, after the FOLD_AT shown, as a list's last item.
export const allDoneLink = (href, total) => `<li class="stage-more"><a class="stage-all" href="${esc(href)}">Show all ${total} done tasks (${total - FOLD_AT} not shown)</a></li>`;

// project: { key, name, ledger, needsYou, agentQueue }; read: the pinned task read; now: ms; dates: () => Map of id ->
// created_date, read once per page; allDone: render every DONE card (`?done=all`), else only the newest FOLD_AT and a link
// to `allHref`; selected: the task whose stage-column card is marked current; href: a card's address for a task id, by
// default its stable address (DH-1441); loading: the page's start report still runs, so one loading line stands in place of
// the Needs you and With agents columns (DH-1578); live: each task's run in progress (runsByTask), shown on its cards.
export function boardView(project, { read, now, dates, allDone = false, selected = null, allHref = `/p/${encodeURIComponent(project.key)}/tasks?done=all`, href = null, loading = false, live = new Map() }) {
  const link = (id) => (href ? `<a class="task-link" href="${esc(href(id))}">${esc(id)}</a>` : taskLink(project.key, id));
  const tasks = read(listArgs(project)).tasks ?? [];
  let created = new Map();
  let problem = '';
  try { created = dates(); } catch (e) { problem = String(e?.message ?? e).split('\n').filter(Boolean).at(-1) ?? 'unreadable'; }
  const card = (t) => {
    const when = age(created.get(t.id), now);
    const tag = t.claimant ? `claimed by ${t.claimant}` : t.condition;
    const on = t.id === selected;
    return `<li class="stage-card${on ? ' selected' : ''}"${on ? ' aria-current="page"' : ''} data-key="${esc(`${t.stage}:${t.id}`)}"><div class="stage-card-head">${link(t.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(t.title ?? '')}</span>${liveLine(project, live.get(t.id), now)}${tag ? `<span class="card-tag">${esc(tag)}</span>` : ''}</li>`;
  };
  // DH-1480, DH-1750: a narrow window starts on the selected task's stage, else on urgent work: Needs you when it holds
  // an item, else With agents when that does, else VERIFY when it holds a task, else the first stage that does.
  const groups = byStage(tasks);
  const start = tasks.find((t) => t.id === selected)?.stage ?? (!loading && project.needsYou?.length ? 'needs-you'
    : !loading && project.agentQueue?.length ? 'with-agents' : groups.get('VERIFY')?.length ? 'VERIFY'
      : [...groups].find(([, list]) => list.length)?.[0] ?? 'needs-you');
  // The first FOLD_AT cards, then the rest in a "Show N more" toggle as the list's last item. A capped column (Done
  // unless `allDone`) gets only the cards it shows and, past FOLD_AT of `total`, a link to the whole list instead.
  const tabs = [];
  const column = (stage, label, items, total = 0) => {
    const on = stage === start;
    tabs.push(`<a href="#stage-${esc(stage)}" data-stage="${esc(stage)}"${on ? ' aria-current="true"' : ''}>${esc(label)} ${total || items.length}</a>`);
    const more = total > FOLD_AT ? allDoneLink(allHref, total)
      : items.length > FOLD_AT ? `<li class="stage-more"><details class="fold"><summary>Show ${items.length - FOLD_AT} more</summary><ul class="stage-cards">${items.slice(FOLD_AT).join('')}</ul></details></li>` : '';
    return `<section class="stage-col${on ? ' shown' : ''}" data-stage="${esc(stage)}" id="stage-${esc(stage)}" data-key="${esc(`col:${stage}`)}"><h2>${esc(label)} ${badge(total || items.length)}</h2><ul class="stage-cards">${items.slice(0, FOLD_AT).join('')}${more}</ul></section>`;
  };
  // DH-1318: a waiting card names whom it waits on and, when the report gives its start, how long it has waited.
  // DH-1687: a card's live key names its column, as a task can wait in both and sit in its stage.
  const waiting = (col) => (n) => {
    const when = age(n.since, now);
    return `<li class="stage-card" data-key="${esc(`${col}:${n.id}:${n.outcome ?? ''}`)}"><div class="stage-card-head">${link(n.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(needsText(n))}</span>${liveLine(project, live.get(n.id), now)}</li>`;
  };
  const columns = loading ? [] : [column('needs-you', 'Needs you', (project.needsYou ?? []).map(waiting('needs-you'))), column('with-agents', 'With agents', (project.agentQueue ?? []).map(waiting('with-agents')))];
  for (const [stage, list] of groups) {
    if (stage !== 'DONE') { columns.push(column(stage, stage, list.map(card))); continue; }
    const done = [...list].sort(byOrdinalDesc);
    columns.push(allDone ? column(stage, stage, done.map(card)) : column(stage, stage, done.slice(0, FOLD_AT).map(card), done.length));
  }
  return `<h1>Tasks</h1>${howLink(project.key, 'tasks', 'stage-columns')}
<p class="lead">Every task of ${esc(project.name)} in a column for its stage, newest Done first; decisions happen in chat.</p>
${ledgerToggle(project)}
${problem ? problems([`the creation dates cannot be read: ${problem}`], 'Ages not shown') : ''}
${loading ? `<p class="muted board-loading">${LOADING_WAITING}</p>` : ''}
<nav class="stage-tabs" aria-label="Stages" onclick="${PICK}">${tabs.join('')}</nav>
<div class="stage-scroll" role="region" aria-label="Stage columns" tabindex="0"><div data-live="board"><p class="stage-hint">Scroll sideways for more stages</p><div class="stage-board picked">${columns.join('')}</div></div></div>`;
}
