import { mediaIcons } from './ui-media-icons.mjs';
// DH-1261: the stage board of hb ui, which the Tasks view shows as its default layout (DH-1440). Every task of the
// selected project is a compact card in a column for its stage, after a first "Needs you" column (one muted line when it
// is empty, DH-1840), a "Running now" column (one muted line when nothing runs, DH-1982) and a "With agents" column (DH-1318), all in one row that scrolls sideways in its own bordered box
// (DH-1480; below 760 px one stage at a time, DH-1371).
// It reads the task list through the page's pinned, read-only task read, and every card's creation date in one bounded
// `git grep` of the same pinned ledger revision, never one process per task. A date read that fails leaves the cards
// without ages and names why.
import { runStep } from './run-step.mjs';
import { spawnGit } from '../components/backlog/lib/ledger.mjs';
import { currentWorkflow } from './names.mjs';
import { FOLD_AT, age, ledgerToggle, listArgs, needsText } from './ui-backlog.mjs';
import { badge, byStage, dateText, escapeHtml as esc, howLink, problems, taskLink } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { landingHref } from './ui-landing.mjs';
import { laneConflicts } from './lane.mjs';
import { refusedMerges } from './ui-merge-refusal.mjs';
import { runRecordReader } from './runs.mjs';
import { recordedRow, runHref } from './ui-workflows.mjs';

// DH-1371: below 760 px one stage at a time: a stage chip marks itself current and its column `shown`, with no jump.
// DH-1480: the board, marked `picked`, opens with its start stage so marked (boardView). DH-1750: on a wider window a
// chip is a plain link to its column's id, so the browser brings that column into view. DH-1886: at phone width an
// address `#stage-<STAGE>` naming a column picks it once when the page opens, and a tapped chip puts its own in the
// address without a reload, so a stage strip link opens its column and a reload keeps the tapped one. The Tasks page runs
// it after the board, outside the nodes its pane script moves (src/ui-tasks.mjs).
export const PICK_SCRIPT = `(function(){var n=document.querySelector('.stage-tabs');if(!n)return;
var phone=function(){return matchMedia('(max-width:760px)').matches};
var pick=function(a){for(var t of n.querySelectorAll('a'))if(t===a)t.setAttribute('aria-current','true');else t.removeAttribute('aria-current');
var b=document.querySelector('.stage-board');if(b)for(var c of b.children)c.classList.toggle('shown',c.getAttribute('data-stage')===a.getAttribute('data-stage'))};
n.addEventListener('click',function(e){var a=e.target.closest('.stage-tabs a');if(!a||!phone())return;e.preventDefault();pick(a);history.replaceState(null,'',a.getAttribute('href'))});
var m=/^#stage-([\\w-]+)$/.exec(location.hash),a=m&&n.querySelector('a[data-stage="'+m[1]+'"]');if(a&&phone())pick(a)})()`;

// The board's own class names, apart from the shared `.card` rules. DH-1857: Chromatic Motion: glass columns in a
// faint tray, each header tinted by its stage colour (--dot) with a glowing dot and a light streak under it; the chips
// are glass pills with their stage dot.
export const BOARD_STYLE = `
.stage-scroll{isolation:isolate;min-width:0;overflow-x:auto;overflow-y:auto;max-height:max(360px,calc(100vh - 220px));padding:10px;background:color-mix(in srgb,var(--glass-2) 40%,transparent);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--glass-hi)}
.stage-board{display:flex;flex-wrap:nowrap;gap:12px;align-items:flex-start;width:max-content}
.stage-calm{position:sticky;left:0;margin:0 0 var(--space-2);padding:var(--space-2) 0 0;font-size:var(--text-sm)}
.stage-col[data-stage=needs-you],.stage-tabs [data-stage=needs-you]{--dot:var(--warn)}
.stage-col[data-stage=with-agents],.stage-tabs [data-stage=with-agents]{--dot:var(--chroma-2)}
.stage-col[data-stage=running-now],.stage-tabs [data-stage=running-now]{--dot:var(--accent)}
.stage-col[data-stage=running-now] h2{color:var(--accent)}
.stage-col{flex:0 0 250px;width:250px;margin:0;padding:10px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.stage-col h2{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:8px;margin:-10px -10px 8px;padding:11px 12px;background:color-mix(in srgb,var(--dot) 9%,var(--panel));border-radius:var(--radius-lg) var(--radius-lg) 0 0;font-size:var(--text-xs);text-transform:uppercase;letter-spacing:.08em}
.stage-col h2::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:var(--dot);box-shadow:0 0 0 3px color-mix(in srgb,var(--dot) 22%,transparent),0 0 12px var(--dot)}
.stage-col h2::after{content:"";position:absolute;left:12px;right:12px;bottom:0;height:2px;border-radius:var(--radius-sm);background:linear-gradient(90deg,var(--dot),color-mix(in srgb,var(--dot) 35%,transparent) 55%,transparent);pointer-events:none}
.stage-col h2 .badge{margin-left:auto;background:var(--glass-2);color:var(--muted);border:1px solid var(--glass-line);font-variant-numeric:tabular-nums}
.stage-col[data-stage=needs-you] h2{color:var(--warn)}
.stage-cards{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.stage-card{display:flex;flex-direction:column;gap:2px;padding:8px 10px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);font-size:var(--text-sm);line-height:1.35;transition:border-color .2s,box-shadow .2s}
.stage-card:hover{border-color:color-mix(in srgb,var(--dot) 55%,transparent);box-shadow:0 6px 18px -8px color-mix(in srgb,var(--dot) 70%,transparent)}
.stage-card-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.stage-card-head .task-link{text-decoration:none}
.stage-card .age{margin-left:auto;color:var(--muted);font-size:var(--text-xs)}
.stage-card .card-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden}
.stage-card .card-wait{color:var(--muted);font-size:var(--text-xs);overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;line-clamp:3;overflow:hidden}
.stage-card.selected{border-color:var(--accent);background:var(--chroma-soft),var(--glass-2);box-shadow:inset 3px 0 0 var(--accent),var(--glow)}
.stage-card .card-tag{align-self:flex-start;padding:0 8px;border-radius:var(--radius-pill);background:color-mix(in srgb,var(--dot) 15%,transparent);font-size:var(--text-xs);color:var(--muted);overflow-wrap:anywhere}
.stage-col[data-stage=needs-you] .stage-card{border-left:3px solid var(--warn);animation:hb-attention 1.2s ease-out 1}
@media (prefers-reduced-motion: reduce){.stage-col[data-stage=needs-you] .stage-card{animation:none}}
.card-live{max-width:100%;overflow-wrap:anywhere}
.stage-card .card-land{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 6px;color:var(--muted);font-size:var(--text-xs);overflow-wrap:anywhere}
.card-land.ready{color:var(--ok)}.card-land .card-held{color:var(--warn);font-weight:600}
.card-land time{font-variant-numeric:tabular-nums}.card-land code{overflow-wrap:anywhere}.card-land details{flex-basis:100%;margin:0}.card-land details code{margin-right:6px}
.task-row .card-live,.stage-card .card-live{display:flex;flex-wrap:wrap;align-items:center;gap:6px;align-self:flex-start;color:var(--accent);font-size:var(--text-xs);text-decoration:none;overflow-wrap:anywhere}
.task-row .card-live time,.stage-card .card-live time{color:var(--muted);font-variant-numeric:tabular-nums}
.stage-col[data-stage=with-agents] h2{color:var(--muted)}
.stage-all{display:block;padding:4px 2px;font-size:var(--text-sm)}
.stage-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}
.stage-tabs[data-live]{display:flex}
.stage-tabs a{display:inline-flex;align-items:center;gap:7px;min-height:32px;padding:4px 12px 4px 10px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass);box-shadow:var(--glass-hi);color:var(--muted);font-size:var(--text-sm);text-decoration:none;transition:color .2s,border-color .2s,box-shadow .2s}
.stage-tabs a::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:var(--dot);box-shadow:0 0 8px var(--dot)}
.stage-tabs a:hover{color:var(--text);border-color:color-mix(in srgb,var(--dot) 50%,transparent);box-shadow:var(--glass-hi),var(--glow)}
@media (max-width:760px){.stage-tabs [aria-current=true]{border-color:color-mix(in srgb,var(--accent) 45%,transparent);background:var(--chroma-soft),var(--glass);color:var(--text);font-weight:600}.stage-col{display:none;flex:1 1 auto;width:auto}.stage-col.shown{display:block}.stage-col h2{position:relative}.stage-scroll{max-height:none;overflow:visible;padding:0;background:none;border:0;box-shadow:none}.stage-board{width:auto}}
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

// DH-1982, DH-1985: every live line says refining for a groom, as the task's stage reads.
const DOING = { 'hornbook-task': 'building', 'hornbook-groom': 'refining' };

// DH-1685: a card's live line, linked to the run's page: a pulsing dot (none while the run is paused), what is happening
// ('building', 'refining' or another workflow's name), the step and a clock that counts from the run's start (DH-1682).
export function liveLine(project, run, now) {
  if (!run) return '';
  const paused = run.status === 'paused';
  const what = [DOING[currentWorkflow(run.workflow_name)] ?? run.workflow_name ?? 'a run', paused ? 'paused' : run.liveStep ?? runStep(run)].filter(Boolean).join(' · ');
  const start = Date.parse(run.started_at);
  const clock = Number.isFinite(start) ? ` <time class="ticking" datetime="${new Date(start).toISOString()}">${duration(Math.max(0, now - start))}</time>` : '';
  return `<a class="card-live" href="${runHref(project, run.id)}" title="Run ${esc(run.id)}">${paused ? '' : '<span class="live-dot" aria-hidden="true"></span>'}${esc(what)}${clock}</a>`;
}

export const stageCount = (stage, n) => stage === 'running-now' ? `${n} ${n === 1 ? 'task' : 'tasks'}` : n;

// DH-1982: what is being worked on now: [{ id, line }], one per task with a run in progress (live, runsByTask), then one
// per other task in the open landing (lane, laneState) unless that lane is landed and recorded, its line linked to the
// landing page (DH-2275) with the lane's stage and a clock from when it reached it.
export function runningNow(project, live, lane, now) {
  const items = [...(live ?? [])].map(([id, run]) => ({ id, line: liveLine(project, run, now) }));
  if (!lane?.lane || lane.recorded) return items;
  const since = Date.parse(lane.since);
  const clock = Number.isFinite(since) ? ` <time class="ticking" datetime="${new Date(since).toISOString()}">${duration(Math.max(0, now - since))}</time>` : '';
  const line = `<a class="card-live" href="${landingHref(project, lane.lane)}" title="The open landing"><span class="live-dot" aria-hidden="true"></span>${esc(['landing', lane.stage].filter(Boolean).join(' · '))}${clock}</a>`;
  const seen = new Set(items.map((i) => i.id));
  return [...items, ...(lane.steps ?? []).filter((s) => s?.task && !seen.has(s.task)).map((s) => ({ id: s.task, line }))];
}

// DH-2276: how many conflicting files a VERIFY card lists before the rest fold.
const FILES_SHOWN = 2;

// DH-2276: a VERIFY card's landing mark, from the newest recorded conflict of its task (laneConflicts) or none: "in
// conflict" with how long ago a landing left the task out (the exact UTC time on hover) and the files, those past
// FILES_SHOWN folded; else, for a merge a check refused (refusedMerges), that it was not merged, linked to the run, with
// the check and how long ago (DH-2743); else "ready to land".
export function landMark(project, conflict, refused, now) {
  const since = (at) => { const ago = age(at, now); return ago ? ` <time datetime="${esc(at)}" title="${esc(dateText(at))} UTC">${ago} ago</time>` : ''; };
  if (!conflict && refused) return `<div class="card-land refused"><span><a class="card-held" href="${runHref(project, refused.run)}">not merged</a> · ${esc(refused.text)}${since(refused.at)}</span></div>`;
  if (!conflict) return '<div class="card-land ready">ready to land</div>';
  const code = (list) => list.map((f) => `<code>${esc(f)}</code>`).join(' ');
  const { files = [], at } = conflict;
  const ago = since(at);
  const when = ago ? ` · left out${ago}` : '';
  const rest = files.length > FILES_SHOWN ? `<details class="fold"><summary>${files.length - FILES_SHOWN} more ${files.length - FILES_SHOWN === 1 ? 'file' : 'files'}</summary>${code(files.slice(FILES_SHOWN))}</details>` : '';
  return `<div class="card-land conflict"><span><span class="card-held">in conflict</span>${when}</span>${files.length ? `<span>on ${code(files.slice(0, FILES_SHOWN))}</span>` : ''}${rest}</div>`;
}

// DH-2276: each task's recorded conflict, from the open lane and lanes closed in the last 24 hours; none without a
// project folder or when the records cannot be read.
function conflictsOf(project, now) {
  try { return new Map((project.dir ? laneConflicts(project.dir, { now }) : []).map((c) => [c.task, c])); } catch { return new Map(); }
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
// the Needs you and With agents columns (DH-1578); live: each task's run in progress (runsByTask), shown on its cards;
// lane: the open landing (laneState), whose tasks join live's in the Running now column (DH-1982) and whose steps carry
// no landing mark on their VERIFY cards (DH-2276); journal: the run journal (readJournal), for the merges hb refused.
export function boardView(project, { read, now, dates, allDone = false, selected = null, allHref = `/p/${encodeURIComponent(project.key)}/tasks?done=all`, href = null, loading = false, live = new Map(), lane = null, media, journal = null }) {
  const link = (id) => (href ? `<a class="task-link" href="${esc(href(id))}">${esc(id)}</a>` : taskLink(project.key, id)) + mediaIcons(media?.get(id)?.kinds);
  const tasks = read(listArgs(project)).tasks ?? [];
  let created = new Map();
  let problem = '';
  try { created = dates(); } catch (e) { problem = String(e?.message ?? e).split('\n').filter(Boolean).at(-1) ?? 'unreadable'; }
  // DH-2276: a VERIFY task outside the open lane's steps and without children waits for a landing;
  // its card says whether it can land. Conflicts are read once, only with such a task.
  const steps = new Set((lane?.steps ?? []).map((s) => s?.task));
  const waits = (t) => t.stage === 'VERIFY' && !steps.has(t.id) && !t.children?.length;
  const conflicts = tasks.some(waits) ? conflictsOf(project, now) : new Map();
  const readRecord = runRecordReader(project.dir);
  const refused = journal && tasks.some(waits) ? refusedMerges(journal, (v) => recordedRow(v, journal, readRecord).task) : new Map();
  const card = (t) => {
    const when = age(created.get(t.id), now);
    // DH-1840: a claimant shows only when it is unusual: not the task's own coordinator, and not on a finished task.
    const tag = t.claimant && t.claimant !== t.coordinator && t.stage !== 'DONE' ? `claimed by ${t.claimant}` : t.condition;
    const on = t.id === selected;
    return `<li class="stage-card${on ? ' selected' : ''}"${on ? ' aria-current="page"' : ''} data-key="${esc(`${t.stage}:${t.id}`)}"><div class="stage-card-head">${link(t.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(t.title ?? '')}</span>${liveLine(project, live.get(t.id), now)}${waits(t) ? landMark(project, conflicts.get(t.id), refused.get(t.id), now) : ''}${tag ? `<span class="card-tag">${esc(tag)}</span>` : ''}</li>`;
  };
  // DH-1480, DH-1750: a narrow window starts on the selected task's stage, else on urgent work: Needs you when it holds
  // an item, else Running now (DH-1982), else With agents when that does, else VERIFY when it holds a task, else the
  // first stage that does.
  const groups = byStage(tasks);
  const running = loading ? [] : runningNow(project, live, lane, now);
  const start = tasks.find((t) => t.id === selected)?.stage ?? (!loading && project.needsYou?.length ? 'needs-you'
    : running.length ? 'running-now' : !loading && project.agentQueue?.length ? 'with-agents' : groups.get('VERIFY')?.length ? 'VERIFY'
      : [...groups].find(([, list]) => list.length)?.[0] ?? 'with-agents');
  // The first FOLD_AT cards, then the rest in a "Show N more" toggle as the list's last item. A capped column (Done
  // unless `allDone`) gets only the cards it shows and, past FOLD_AT of `total`, a link to the whole list instead.
  const tabs = [];
  const column = (stage, label, items, total = 0) => {
    const on = stage === start;
    const count = stageCount(stage, total || items.length);
    tabs.push(`<a href="#stage-${esc(stage)}" data-stage="${esc(stage)}"${on ? ' aria-current="true"' : ''}>${esc(label)} ${count}</a>`);
    const more = total > FOLD_AT ? allDoneLink(allHref, total)
      : items.length > FOLD_AT ? `<li class="stage-more"><details class="fold"><summary>Show ${items.length - FOLD_AT} more</summary><ul class="stage-cards">${items.slice(FOLD_AT).join('')}</ul></details></li>` : '';
    return `<section class="stage-col${on ? ' shown' : ''}" data-stage="${esc(stage)}" id="stage-${esc(stage)}" data-key="${esc(`col:${stage}`)}"><h2>${esc(label)} ${badge(count)}</h2><ul class="stage-cards">${items.slice(0, FOLD_AT).join('')}${more}</ul></section>`;
  };
  // DH-1318: a waiting card names whom it waits on and, when the report gives its start, how long it has waited.
  // DH-1687: a card's live key names its column, as a task can wait in both and sit in its stage. DH-1840: it leads with
  // the task's title (else the item's text), then whom it waits on on a muted line that leaves out a text equal to it.
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const waiting = (col) => (n) => {
    const when = age(n.since, now);
    const what = String(n.result ?? '').split(' — write the decision')[0];
    const title = titles.get(n.id) ?? what;
    const wait = what === title ? needsText({ ...n, result: '' }).replace(/: $/, '') : needsText(n);
    return `<li class="stage-card" data-key="${esc(`${col}:${n.id}:${n.outcome ?? ''}`)}"><div class="stage-card-head">${link(n.id)}${when ? `<span class="age">${when}</span>` : ''}</div><span class="card-title">${esc(title ?? '')}</span><span class="card-wait">${esc(wait)}</span>${liveLine(project, live.get(n.id), now)}</li>`;
  };
  // DH-1982: a Running now card: the task's title and what is happening, never marked selected, like a waiting card.
  const runningCard = ({ id, line }) => `<li class="stage-card" data-key="${esc(`running-now:${id}`)}"><div class="stage-card-head">${link(id)}</div><span class="card-title">${esc(titles.get(id) ?? '')}</span>${line}</li>`;
  // DH-1840: once the start report is read, an empty Needs you is one muted line in the live region, not a column; so is
  // an empty Running now (DH-1982).
  const needs = project.needsYou ?? [];
  const calm = !loading && !needs.length;
  const idle = !loading && !running.length;
  const columns = loading ? [] : [...(calm ? [] : [column('needs-you', 'Needs you', needs.map(waiting('needs-you')))]),
    ...(idle ? [] : [column('running-now', 'Running now', running.map(runningCard))]), column('with-agents', 'With agents', (project.agentQueue ?? []).map(waiting('with-agents')))];
  for (const [stage, list] of groups) {
    if (stage !== 'DONE') { columns.push(column(stage, stage, list.map(card))); continue; }
    const done = [...list].sort(byOrdinalDesc);
    columns.push(allDone ? column(stage, stage, done.map(card)) : column(stage, stage, done.slice(0, FOLD_AT).map(card), done.length));
  }
  return `<h1>Tasks</h1>${howLink(project.key, 'tasks', 'stage-columns')}
${ledgerToggle(project)}
${problem ? problems([`the creation dates cannot be read: ${problem}`], 'Ages not shown') : ''}
${loading ? `<p class="muted board-loading">${LOADING_WAITING}</p>` : ''}
<nav class="stage-tabs" aria-label="Stages" data-live="stages">${tabs.join('')}</nav>
<div class="stage-scroll" role="region" aria-label="Stage columns" tabindex="0"><div data-live="board">${calm ? '<p class="muted stage-calm">Nothing needs you</p>' : ''}${idle ? '<p class="muted stage-calm">Nothing running now</p>' : ''}<div class="stage-board picked">${columns.join('')}</div></div></div>`;
}
