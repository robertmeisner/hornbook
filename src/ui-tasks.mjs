import { mediaIcons } from './ui-media-icons.mjs';
// DH-1262: the read-only Tasks view of hb ui. It opens on the Links layout (DH-2344, below); `?layout=board` draws the
// stage board (src/ui-board.mjs, DH-1440), with a selected
// task's detail pane floating over its right edge on a wide window (DH-2345) and above it at 1100 px and below (DH-1441, DH-1497); `?layout=list` shows the
// tasks as a compact list grouped by stage, each row with its id link, title, condition chip and why it waits, beside one
// task's detail pane: the selected task, else the first waiting item's task (defaultTask, DH-1840). A task is selected by its stable
// address `/p/<project>/task/<id>` or by `?task=<id>`; every link on the page goes to `/p/<project>/tasks` and keeps the
// chosen task, the layout and the Done choice. The list is one `list` read; the pane reads the task with `show`, its code-subject findings and its history of receipts,
// all at the page's ledger revision. A task newer than that revision answers a notice that reloads itself while the page
// reads the newer one (DH-1399). DH-1442: the Links layout draws the tasks with their links (src/ui-connections.mjs) in
// place of the board, from the kept `list --all` read and the Workflows run states; it is the page's default (DH-2344),
// and `?links=1` still draws it.
import { featured, taskMedia, PREVIEW_SCRIPT } from './ui-media.mjs';
import { BOARD_STYLE, LOADING_WAITING, PICK_SCRIPT, allDoneLink, boardView, byOrdinalDesc, liveLine, runningNow, stageCount, runsByTask } from './ui-board.mjs';
import { FOLD_AT, errorView, fold, ledgerToggle, listArgs } from './ui-backlog.mjs';
import { MONTHS, badge, byStage, chip, criterionLine, details, escapeHtml as esc, howLink, markdown, stageChip, stageLabel, tabs, unwrap } from './ui-components.mjs';
import { LINKS_STYLE, linksDiagram } from './ui-connections.mjs';
import { findTasks } from './ui-find.mjs';
import { historyCard, historyRuns, settledLine } from './ui-history.mjs';
import { laneState } from './lane.mjs';
import { LONG_TEXT_STYLE, itemText } from './ui-long-text.mjs';
import { cut, nextStep, nextSteps, showRow, waitText, waitingItems } from './ui-next.mjs';
import { fromMemory } from './ui-reads.mjs';
import { waitingFor } from './ui-shell.mjs';
import { runRecordReader } from './runs.mjs';
import { FOCUS_SCRIPT, LINKS_FOCUS_SCRIPT } from './ui-task-focus.mjs';
import { settledRow, taskRunsTable } from './ui-run-row.mjs';
import { cancellation } from './ui-run-reason.mjs';
import { agentItems, pumpQueue } from './pump-requests.mjs';
import { LIMITS, noRun, readActive, readJournal, recordedRow, taskRunStates } from './ui-workflows.mjs';

// DH-1749: the Find results the page lists, and the longest Find text it reads.
const FIND_SHOWN = 20;
const FIND_MAX = 200;

// A task id is a plain token, never an option or a path.
export const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// DH-1857: Chromatic Motion: the bar, the list and the pane are glass; the pane is one sheet whose sections part on a
// hairline, the history line trails each stage's colour down from its glowing dot, and its stage groups slide into focus.
// DH-1942: the stacked pane (1100 px and below) does not clip its overflow, so its sections' view() reveal follows the page.
// DH-2345: above 1100 px the board or diagram keeps the view's full width and the pane floats over its right edge, its top
// on the board's or diagram's box (an anchor, else the view's top), and the board gets end room to scroll each column clear of it.
const TASKS_STYLE = `${BOARD_STYLE}${LINKS_STYLE}
.tasks-view{display:grid;grid-template-columns:minmax(320px,420px) minmax(0,1fr);gap:20px;align-items:start}
.board-col{min-width:0}
.tasks-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0 0 12px}
.tasks-bar>.tabs{margin:0}
.task-find{display:flex;gap:6px;flex:1 1 220px;max-width:380px}
.task-find input{flex:1;min-width:0;border-radius:var(--radius-pill);padding:5px 14px}
.task-find button{border-radius:var(--radius-pill)}
.find-results{margin:0 0 16px;padding:10px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.find-count{margin:0 0 6px;padding:0 8px;font-size:var(--text-sm);color:var(--muted);overflow-wrap:anywhere}
.find-pages{display:flex;justify-content:center;gap:16px;margin-top:8px}
.find-pages a{padding:6px 10px}
.find-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.find-list li{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center;padding:6px 8px;border-radius:var(--radius);font-size:var(--text-sm);line-height:1.35}
.find-list li:hover{background:var(--glass-2)}
.find-link{text-decoration:none}
.find-title{overflow-wrap:anywhere}
.find-none{margin:0 0 12px;overflow-wrap:anywhere}
.task-list{position:sticky;top:72px;max-height:calc(100vh - 104px);overflow:auto;display:flex;flex-direction:column;gap:10px;padding:10px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.stage-group[data-stage=needs-you]{--dot:var(--warn)}.stage-group[data-stage=with-agents]{--dot:var(--chroma-2)}.stage-group[data-stage=running-now]{--dot:var(--accent)}
.stage-group>summary{display:flex;align-items:center;gap:8px;padding:4px 8px;cursor:pointer;list-style:none;font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--muted)}
.stage-group>summary::-webkit-details-marker{display:none}
.stage-group>summary::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:var(--dot);box-shadow:0 0 8px var(--dot)}
.stage-group:not([open])>summary::before{background:transparent;box-shadow:inset 0 0 0 1.5px var(--dot)}
.stage-group[data-stage=needs-you]>summary{color:var(--warn)}
.stage-group>summary .badge{margin-left:auto;background:var(--glass-2);color:var(--muted);border:1px solid var(--glass-line);font-variant-numeric:tabular-nums}
.stage-group .fold>summary{padding:0 10px}
.task-rows{list-style:none;margin:4px 0 0;padding:0;display:flex;flex-direction:column}
.task-row{position:relative;display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:2px 8px;align-items:center;padding:8px 10px;border-radius:var(--radius);font-size:var(--text-sm);line-height:1.35;transition:background .2s}
.task-row+.task-row::before{content:"";position:absolute;top:0;left:10px;right:10px;border-top:1px solid var(--glass-line)}
.task-row:hover{background:var(--glass-2)}
.task-row.selected{background:var(--chroma-soft);box-shadow:inset 3px 0 0 var(--accent)}
.task-row .task-link::after{content:"";position:absolute;inset:0;border-radius:var(--radius)}
.tasks-view .task-link .media-kind{position:relative;z-index:1;vertical-align:middle;margin-left:2px}
.row-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
.row-reason{grid-column:2/-1;color:var(--muted);font-size:var(--text-xs);overflow-wrap:anywhere}
.task-row .card-live{position:relative;z-index:1}
.stage-chip{display:inline-flex;align-items:center;gap:6px;padding:0 9px;border:1px solid color-mix(in srgb,var(--dot) 30%,transparent);border-radius:var(--radius-pill);background:color-mix(in srgb,var(--dot) 13%,transparent);font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--text);white-space:nowrap}
.stage-chip::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--dot);box-shadow:0 0 6px var(--dot)}
.task-pane{min-width:0;padding:clamp(14px,2.4vw,22px);background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.task-pane .detail{max-width:none}
.task-pane .detail section{padding:16px 0 0;background:none;border:0;border-top:1px solid var(--glass-line);border-radius:0;box-shadow:none}
.task-text>:first-child{margin-top:0}.task-text p,.task-text ul,.task-text ol,.task-text pre,.task-text blockquote{margin:8px 0 0}
.task-text ul,.task-text ol{padding-left:22px}.task-text li+li{margin-top:4px}
.task-pane .detail code{background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius-sm);padding:1px 5px;font:var(--text-sm) var(--font-mono)}
.task-text pre{overflow:auto;padding:10px 12px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius)}.task-text pre code{background:none;border:0;padding:0}
.task-pane .doc-unlinked{color:var(--muted)}
/* The title is part of the line, its end kept free for the question mark, so the mark never stands alone. */
.pane-head{margin:0 0 16px}
.pane-head>:not(.pane-title,.how-link){margin-top:var(--space-2)}
.pane-title{display:inline;margin:0;padding-inline-end:calc(1.6*var(--text-xs) + var(--space-2));font-size:var(--text-xl);line-height:1.3;overflow-wrap:anywhere;text-shadow:-.5px 0 var(--ca-1),.5px 0 var(--ca-2)}
.pane-head>.how-link{margin-left:calc(-1.6*var(--text-xs))}
.parent-note{margin:0;font-size:var(--text-sm)}
.pane-chips{display:flex;flex-wrap:wrap;gap:6px}
.cond-chip{display:inline-flex;align-items:center;padding:0 9px;border:1px solid color-mix(in srgb,var(--accent) 25%,transparent);border-radius:var(--radius-pill);background:var(--accent-soft);font-size:var(--text-xs);font-weight:var(--weight-strong);white-space:nowrap}
.timeline .tl-stage{border-image:linear-gradient(180deg,var(--dot),color-mix(in srgb,var(--dot) 12%,transparent)) 1}
.timeline .tl-stage::before{box-shadow:0 0 0 3px var(--panel),0 0 12px var(--dot)}
.timeline .tl-heading{color:var(--text);letter-spacing:.08em}
.tl-entry.mark{background:var(--chroma-soft),var(--glass-2)}
@keyframes hb-trail{from{opacity:0;transform:translate3d(-14px,0,0);filter:blur(5px)}}
@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){.timeline .tl-stage{animation:hb-trail linear both;animation-timeline:view();animation-range:entry 0% entry min(120px,100%)}}}
.pane-facts{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:4px 14px;font-size:var(--text-sm)}
.fact-label{color:var(--muted)}
.pane-actions{display:flex;gap:14px;margin:0;font-size:var(--text-sm)}
.pane-actions .pane-close{margin-left:auto}
.pane-head .card-live{display:block;width:fit-content;color:var(--accent);font-size:var(--text-sm);text-decoration:none;overflow-wrap:anywhere}
.pane-head .card-live time{color:var(--muted);font-variant-numeric:tabular-nums}
.advice-source{font-size:var(--text-xs);white-space:nowrap}
.empty-sections,.answered-mark{color:var(--muted);font-size:var(--text-sm)}
.questions{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
details.question>summary{cursor:pointer}
${LONG_TEXT_STYLE}
.pane-facts .fact-waits{flex:1 1 100%;overflow-wrap:anywhere}
.tl-reason{flex:1 1 100%;color:var(--muted);font-size:var(--text-sm);overflow-wrap:anywhere}
.tl-entry .who:has(+.tl-reason){margin-left:auto}
@media (min-width:1101px){.tasks-view.at-address>.board-col{position:sticky;top:72px}
.tasks-view.on-board{position:relative;grid-template-columns:minmax(0,1fr)}
.tasks-view.on-board .stage-scroll,.tasks-view.on-board .conn-scroll{anchor-name:--board-box}
.tasks-view.on-board .stage-scroll{padding-inline-end:380px;scroll-padding-inline-end:380px}
.tasks-view.on-board>.task-pane{position:absolute;z-index:1;top:0;top:anchor(--board-box top);right:0;width:min(360px,100%);max-height:max(360px,calc(100vh - 220px));overflow:auto;overscroll-behavior:contain;padding:var(--space-3);box-shadow:var(--elev-3),var(--glass-hi);-webkit-backdrop-filter:blur(var(--blur-glass)) saturate(1.5);backdrop-filter:blur(var(--blur-glass)) saturate(1.5)}
.tasks-view.on-board>.task-pane .detail{gap:var(--space-2)}
.tasks-view.on-board>.task-pane .detail section{padding-top:var(--space-3)}
.tasks-view.on-board>.task-pane .pane-head{margin-bottom:var(--space-3)}
.tasks-view.on-board>.task-pane table.task-runs :is(th,td){padding-inline:6px;white-space:normal}
.tasks-view.on-board>.task-pane table.task-runs :is(th,td):first-child{display:none}}
@media (max-width:1100px){.tasks-view,.tasks-view.on-board{grid-template-columns:1fr}.task-list,.tasks-view.on-board>.task-pane{position:static;max-height:none}.tasks-view.on-board>.task-pane{overflow:visible}.tasks-view>.task-pane{order:-1}.tasks-view>.task-pane.auto-pane{order:0}}
`;

const CRITERION_LEAD = 120; // five folded criteria fit one 844 px phone screen

// The pane's reads of one task: `show`, its code-subject findings and its history of receipts.
const paneArgs = (project, id) => [['show', id], ['findings', id, '--subject', 'code'], ['history', id]]
  .map((args) => [...args, '--ref', project.ledger, '--no-fetch']);

// A pane that waits for a read reloads the whole page in 5 seconds (DH-1399, DH-1567).
const RELOAD = '<meta http-equiv="refresh" content="5">';

// DH-1686: when the page first found each pane read still running, by the page's clock, so its clock counts from the
// read's start (the request that found it running started it); an entry goes once the read has answered.
const started = new WeakMap();
function startOf(project, args, now, running) {
  const mine = started.get(project) ?? started.set(project, new Map()).get(project);
  const key = args.join('\0');
  if (!running) return void mine.delete(key);
  if (!mine.has(key)) mine.set(key, now);
  return mine.get(key);
}

// DH-1479: task text split into paragraphs at blank lines.
const paragraphs = (text) => String(text ?? '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

// The open questions as a checklist: unanswered ones in full, answered (`- [x]`) ones folded to their first line with an
// answered mark. Text outside a checklist line, or no checklist at all, renders as written.
function questionsHtml(key, text) {
  const items = [];
  let lead = '';
  for (const line of String(text).split('\n')) {
    const m = /^- \[( |x|X)\] (.*)$/.exec(line);
    if (m) items.push({ answered: m[1] !== ' ', lines: [m[2]] });
    else if (items.length) items.at(-1).lines.push(line.trim());
    else lead += `${line}\n`;
  }
  if (!items.length) return `<div class="task-text">${markdown(key, text)}</div>`;
  const body = (item) => unwrap(markdown(key, item.lines.filter(Boolean).join('\n')));
  const li = (item) => (item.answered
    ? `<li><details class="question answered"><summary>&#9745; ${esc(cut(item.lines[0], 140))} <span class="answered-mark">answered</span></summary>${body(item)}</details></li>`
    : `<li class="question">&#9744; ${body(item)}</li>`);
  return `${lead.trim() ? `<div class="task-text">${markdown(key, lead)}</div>` : ''}<ul class="questions">${items.map(li).join('')}</ul>`;
}

// DH-1841: an advice item's source as a short muted line after its text: `<kind> <id> · <d Mon>` from a receipt named
// `…/<UTC stamp>-<kind>-<hash>.json`, else its base name and id; the full receipt reference is its hover title.
function adviceLine(f) {
  const receipt = String(f.receipt ?? '');
  const base = receipt.split('/').at(-1);
  const m = /^\d{4}(\d\d)(\d\d)T\d+Z-([\w-]+)-[0-9a-f]+\.json$/.exec(base);
  const source = m ? `${m[3]} ${f.id ?? ''} · ${Number(m[2])} ${MONTHS[Number(m[1]) - 1] ?? m[1]}` : `${base} ${f.id ?? ''}`;
  return `<li class="advice-item">${itemText(f.text)} <span class="muted advice-source" title="${esc(`${receipt}#${f.id ?? ''}`)}">${esc(source.trim())}</span></li>`;
}

// The facts row: first what comes next and who does it (DH-2879), then each fact that has a value and that the line does
// not already say. tasks: the page's list rows, for the stages of the tasks it waits for and the open ones that wait for
// it; rows: its history, for what a finished task's line says (DH-2898); href: the page's address with the chosen task
// replaced.
function factsRow(project, show, href, tasks, now, rows) {
  const link = (id) => `<a href="${esc(href({ task: id }))}">${esc(id)}</a>`;
  const deps = show.meta?.dependencies ?? [];
  const children = show.derived?.children ?? [];
  const line = nextStep(showRow(show), { waiting: waitingItems(project), stages: new Map(tasks.map((t) => [t.id, t.stage])), now })?.line ?? '';
  const claimant = show.derived?.claim?.actor?.id;
  const stage = show.derived?.stage;
  const settled = FINISHED.has(stage) ? settledLine(rows, now) : '';
  const blocks = FINISHED.has(stage) || stage === 'ACCEPTANCE' ? [] : tasks.filter((t) => t.dependencies?.includes(show.id) && !FINISHED.has(t.stage));
  const fact = (label, html) => `<li><span class="fact-label">${esc(label)}</span> ${html}</li>`;
  const facts = [
    line && `<li class="fact-waits">${esc(line)}</li>`,
    settled && `<li class="fact-waits">${settled} · <a href="#task-history">History</a></li>`,
    show.meta?.priority && fact('Priority', esc(show.meta.priority)),
    show.owner && fact('Owner', esc(show.owner)),
    claimant && !line.includes(claimant) && fact('Claimed by', esc(claimant)),
    show.derived?.parent && fact('Parent', link(show.derived.parent)),
    children.length && fact(`${children.length} ${children.length === 1 ? 'child' : 'children'}`, children.map((c) => `${link(c.id)} ${stageChip(c.stage)}`).join(', ')),
    deps.length && fact('Depends on', deps.map(link).join(', ')),
    blocks.length && fact('Blocks', blocks.map((t) => link(t.id)).join(', ')),
  ].filter(Boolean);
  // DH-1735: a parent is never worked on itself; its stage is derived from its children's (components/backlog/lib/state.mjs).
  const note = children.length ? `<p class="muted parent-note">This task's stage follows its children: it shows the earliest stage among them.</p>` : '';
  return (facts.length ? `<ul class="pane-facts">${facts.join('')}</ul>` : '') + note;
}

// DH-1735: the Workflow runs card: the runs the journal records for the task (as the Workflows view reads them) and
// every run its History receipts name, so the two never disagree; newest first. history: the history rows, or null
// while they are read.
export function runsCard(project, taskId, history, ctx, journal = readJournal(project.dir)) {
  const readRecord = runRecordReader(project.dir);
  const { recent, taskRuns: scan } = ctx?.limits ?? LIMITS;
  const rows = [];
  for (const v of ctx?.remote && !project.remote ? [] : journal.verdicts.slice(0, scan)) {
    if (rows.length >= recent) break;
    const row = recordedRow(v, journal, readRecord);
    if (row.task === taskId) rows.push(row);
  }
  const known = new Set(rows.map((r) => r.run));
  const all = [...rows, ...historyRuns(history).filter((r) => !known.has(r.run))]
    .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
  // DH-1766: the same six-cell row as the Workflows list (src/ui-run-row.mjs).
  if (ctx?.remote && !all.length) return `<section><h2>Workflow runs</h2><p class="empty">${esc(project.remote ? noRun(project, 'of this task') : ctx.remote)}</p></section>`;
  return `<section><h2>Workflow runs</h2>${taskRunsTable(project, all.map((r) => settledRow(r)), ctx?.now ?? Date.now())}<p class="muted"><a href="/p/${encodeURIComponent(project.key)}/workflows?task=${esc(encodeURIComponent(taskId))}">All workflow runs</a></p></section>`;
}

// DH-2908: whether the build a `run` receipt tells of was cancelled, as the run journal of this computer knows it. A run
// taken up again has a journal row for each try; the one nearest in time is the receipt's.
function cancelledBuild(project, journal) {
  const readRecord = runRecordReader(project.dir);
  return (receipt) => {
    const apart = (v) => Math.abs(Date.parse(v.at) - Date.parse(receipt.at));
    const [row] = journal.verdicts.filter((v) => v.run === receipt.actor.session).sort((a, b) => apart(a) - apart(b));
    return receipt.outcome !== 'passed' && Boolean(row && cancellation(row, readRecord(row.artifacts).record));
  };
}

// A condition's chip; none for a pause, which the line on what comes next says with its time and reason (DH-2879).
const conditionChip = (condition) => (condition && String(condition).toUpperCase() !== 'PAUSED' ? chip(condition, 'cond-chip') : '');

// One task's detail: a header with the id and title, stage and condition chips, a facts row and the Copy link and Links
// actions; then the description folded after its first paragraph and, each only when not empty, the criteria, open
// questions, notes folded with their paragraph count, open findings and review and code-review advice, with one muted
// line naming the empty ones; last what its runs made (DH-2898), the history timeline (src/ui-history.mjs) and workflow runs. href: the page's address
// with values replaced. DH-1567: a code-findings read still running leaves out its advice section and its empty-line
// name, a history read still running shows a loading line, and the pane then reloads itself. DH-1841: live: each task's
// run in progress (runsByTask), shown as the card's live line under the chips; close: the Close action of the board and Links (DH-2345).
function taskPane(project, id, read, ctx, href, { live, journal = readJournal(project.dir), media, tasks = [], close = false } = {}) {
  const args = paneArgs(project, id);
  const [show, code, history] = args.map(read);
  const now = ctx?.now ?? Date.now();
  const [codeSince, historySince] = [[code, args[1]], [history, args[2]]].map(([got, what]) => startOf(project, what, now, !got));
  const loading = !code || !history;
  const footer = `${loading || ctx?.loading ? '' : featured(project, journal, show.id, null, media)}
${history && !code ? waitingFor('Loading the code-review advice', { since: codeSince, now, cls: 'muted pane-loading' }) : ''}
<section id="task-history"><h2>History</h2>${howLink(project.key, 'tasks', 'history')}${history ? historyCard(history.history, now, project.key, cancelledBuild(project, journal)) : waitingFor('Loading the history', { since: historySince, now, cls: 'muted pane-loading' })}</section>
${runsCard(project, show.id, history?.history, ctx, journal)}`;
  return taskDetail(project, show, href, tasks, { live, now, history, code, close, loading, footer });
}

function taskDetail(project, show, href, tasks, { live, now, history, code, close, loading, footer }) {
  const key = project.key;
  const open = [...(show.derived?.open?.task ?? []), ...(show.derived?.open?.code ?? []), ...(show.derived?.open?.owed ?? [])];
  const advice = show.derived?.advice ?? [];
  const condition = conditionChip(show.derived?.condition);
  const text = (value) => `<div class="task-text">${markdown(key, value)}</div>`;
  const title = `${show.id} ${show.meta?.title ?? ''}`;
  const stable = `/p/${encodeURIComponent(key)}/task/${encodeURIComponent(show.id)}`;
  const [first = '', ...rest] = paragraphs(show.sections?.description);
  const notes = paragraphs(show.sections?.notes);
  // DH-1507: the first 5 criteria show; the rest fold so the card stays within a phone screen. DH-1518: a long one folds too.
  const acceptance = show.sections?.acceptance ?? [];
  const criteriaList = (items) => `<ul class="criteria">${items.map((item) => criterionLine(key, item, itemText(item.text, (t) => unwrap(markdown(key, t)), CRITERION_LEAD))).join('')}</ul>`;
  const criteria = acceptance.length && criteriaList(acceptance.slice(0, 5))
    + (acceptance.length > 5 ? details(`Show ${acceptance.length - 5} more ${acceptance.length === 6 ? 'criterion' : 'criteria'}`, criteriaList(acceptance.slice(5))) : '');
  const how = (anchor) => howLink(key, 'tasks', anchor);
  // DH-1512: a findings or advice list shows its first 3 items and folds the rest, so the section fits a phone screen.
  const folded = (items, cls, [one, many], line) => {
    const list = (part) => `<ul class="${cls}">${part.map(line).join('')}</ul>`;
    const more = items.length - 3;
    return items.length && list(items.slice(0, 3)) + (more > 0 ? details(`Show ${more} more ${more === 1 ? one : many}`, list(items.slice(3))) : '');
  };
  // [heading, its name on the empty line, its HTML, its manual section]
  const optional = [
    ['Acceptance criteria', 'acceptance criteria', criteria, 'acceptance-criteria'],
    ['Open questions', 'open questions', show.sections?.questions && questionsHtml(key, show.sections.questions), 'open-questions'],
    ['Implementation notes', 'implementation notes', notes.length && details(`Show ${notes.length} ${notes.length === 1 ? 'paragraph' : 'paragraphs'} of notes`, text(notes.join('\n\n')))],
    ['Open findings', 'open findings', folded(open, 'findings', ['finding', 'findings'], (f) => `<li class="finding"><span class="severity">${esc(f.severity ?? 'finding')}</span>${esc(f.receipt ?? '')}#${esc(f.finding ?? '')} ${itemText(f.text)}</li>`), 'open-findings'],
    ['Review advice', 'review advice', folded(advice, 'advice', ['advice item', 'advice items'], adviceLine), 'review-advice'],
    code && ['Code-review advice', 'code-review advice', folded(code.advice ?? [], 'advice', ['advice item', 'advice items'], adviceLine), 'review-advice'],
  ].filter(Boolean);
  const empty = optional.filter(([, , html]) => !html).map(([, name]) => name);
  const emptyLine = empty.length ? `<p class="muted empty-sections">No ${empty.length > 1 ? `${empty.slice(0, -1).join(', ')} or ${empty.at(-1)}` : empty[0]}.</p>` : '';
  // shortcut: a description whose first block opens an unclosed code fence is not split; it shows whole.
  const whole = (first.match(/```/g) ?? []).length % 2 === 1;
  const description = whole || !rest.length ? text(show.sections?.description ?? '') : `${text(first)}${details('Show full description', text(rest.join('\n\n')))}`;
  const actions = `<a class="stable-link" href="${esc(stable)}" title="${esc(stable)}">Copy link</a><a class="connections-link" href="${esc(href({ task: show.id, layout: 'links' }))}#links-diagram">Links</a>`;
  return `${loading ? RELOAD : ''}<header class="pane-head"><h2 class="pane-title" title="${esc(title)}">${esc(title)}</h2>${how('a-tasks-page')}
<div class="pane-chips">${stageChip(show.derived?.stage ?? '')}${condition}</div>
${live ? `<div data-live="pane-run"><span data-key="pane-run" style="display:contents">${liveLine(project, live.get(show.id), now)}</span></div>` : ''}${factsRow(project, show, href, tasks, now, history?.history)}
<p class="pane-actions">${actions}${close ? `<a class="pane-close" href="${esc(href({ task: null }))}">Close</a>` : ''}</p></header>
<div class="detail">
<section><h2>Description</h2>${how('description')}${description}</section>
${optional.filter(([, , html]) => html).map(([heading, , html, anchor]) => `<section><h2>${heading}</h2>${anchor ? how(anchor) : ''}${html}</section>`).join('\n')}
${emptyLine}
${footer}
</div>`;
}

// DH-1399: the pane of a task the page's ledger revision does not hold yet; it reloads itself until the newer one is read.
const newerPane = (project, id) => `${RELOAD}<h1>${esc(id)}</h1>
<p class="empty">${esc(id)} is newer than the page's ledger revision ${esc(String(project.ledger).slice(0, 12))}. The page is reading the newer revision; this page reloads itself.</p>`;

// The finished stages, whose groups show only their newest FOLD_AT rows unless the page asks for all (DH-1342).
const FINISHED = new Set(['DONE', 'CLOSED']);

// DH-1441: every address on the Tasks page: the chosen task, the layout ('board', 'list' or 'links', DH-2344: Links, the
// default, writes no layout value) and the Done choice, followed by the search and page. A default selection is never a
// chosen task.
export function tasksHref(key, { task = null, layout = 'links', allDone = false, find = null, page = 1 }) {
  const q = new URLSearchParams([['task', task], ['layout', layout === 'links' ? null : layout], ['done', allDone ? 'all' : null], ['find', find], ['page', find && page > 1 ? page : null]].filter(([, v]) => v !== null)).toString();
  return `/p/${encodeURIComponent(key)}/tasks${q ? `?${q}` : ''}`;
}

// A task id linking the address `href` builds for it.
const idLink = (href, id, media) => `<a class="task-link" href="${esc(href({ task: id }))}">${esc(id)}${mediaIcons(media?.get(id)?.kinds)}</a>`;

// The Board, List and Links switch: plain links to this page's address in each layout, the current one marked (DH-1442).
// DH-1881: the shared tab row.
const layoutSwitch = (href, layout) => {
  const items = [['Board', 'board'], ['List', 'list'], ['Links', 'links']];
  return tabs('Layout', items.map(([text, to]) => [href({ layout: to }), text]), href({ layout }));
};

// DH-1749: the Find field beside the switch: a plain GET form that keeps the layout and the Done choice.
const findForm = (key, text, { layout, allDone }) => `<form class="task-find" method="get" action="/p/${encodeURIComponent(key)}/tasks" role="search"><input type="search" name="find" value="${esc(text)}" maxlength="${FIND_MAX}" placeholder="Find id or title" aria-label="Find a task by id or title" class="control">${[['layout', layout === 'links' ? null : layout], ['done', allDone ? 'all' : null]]
  .filter(([, v]) => v !== null).map(([name, v]) => `<input type="hidden" name="${name}" value="${esc(v)}">`).join('')}<button type="submit" class="control">Find</button></form>`;

// DH-1749: the tasks Find matched, at most FIND_SHOWN with how many match, each id a link selecting its task; or one line.
function findResults(text, found, href, page) {
  if (!found.length) return `<p class="empty find-none">No task matches “${esc(text)}”.</p>\n`;
  const n = found.length;
  const start = (page - 1) * FIND_SHOWN;
  const end = Math.min(start + FIND_SHOWN, n);
  const link = (to, label) => `<a href="${esc(href({ task: null, page: to }))}">${label}</a>`;
  const pages = n > FIND_SHOWN ? `<nav class="find-pages" aria-label="Search pages">${start ? link(page - 1, 'Previous') : ''}${end < n ? link(page + 1, 'Next') : ''}</nav>` : '';
  const count = n > FIND_SHOWN ? `${start + 1} to ${end} of ${n} tasks match` : n === 1 ? '1 task matches' : `${n} tasks match`;
  const items = found.slice(start, end).map((t) => `<li><a class="task-link find-link" href="${esc(href({ task: t.id }))}">${esc(t.id)}</a><span class="find-title">${esc(t.title ?? '')}</span>${stageChip(t.stage)}</li>`);
  return `<section class="find-results" aria-label="Find results"><p class="find-count">${count} “${esc(text)}”</p><ul class="find-list">${items.join('')}</ul>${pages}</section>\n`;
}

// The kept read of every task, DONE and CLOSED included, that the Links layout draws; the page warms it (DH-2344).
export const allArgs = (project) => ['list', '--all', '--ref', project.ledger, '--no-fetch'];

// DH-1442: the Links layout: the tasks and their links in place of the board's columns, under the Tasks heading, with
// the Ledger toggle under the diagram (DH-1481). runs: the Workflows run states; href: as for tasksView.
function linksView(project, { read, selected, runs, allDone, href, media, now }) {
  return `<div class="links-view"><h1>Tasks</h1>${howLink(project.key, 'connections', 'the-links-diagram')}
${linksDiagram(project, { tasks: read(allArgs(project)).tasks ?? [], now, media, runs, allDone, selected, href })}
${ledgerToggle(project)}</div>`;
}

// DH-1840: the list's task when none is chosen: the first Needs you item's task, else the first With agents item's; none
// while the page's start report runs (DH-1578), as nothing is known to wait yet. The page handler and tasksView share it.
export const defaultTask = (project, loading, agents) => (loading ? null : project.needsYou?.[0]?.id ?? (agents ?? agentItems(project)).find((r) => !r.stateUnknown)?.id ?? null);

// project: { key, name, ledger, needsYou, agentQueue }; read: the list and pane reads, from memory; selected: a task id or
// null (defaultTask); ctx: the page context the workflow-runs card reads;
// allDone: every finished row (`?done=all`); href: the page's address with some values replaced (tasksHref);
// newer: the selected task is newer than the page's ledger revision, so the pane says so in place of its detail;
// loading: the page's start report still runs, so no task is selected by default (DH-1578); live and lane: as for
// boardView, the Running now group's runs in progress and open landing (DH-1982).
export function tasksView(project, { read, agents, selected, ctx, find, allDone = false, href = (over) => tasksHref(project.key, { layout: 'list', allDone, ...over }), newer = false, loading = false, live, lane = null, journal = readJournal(project.dir), media = taskMedia(project, journal) }) {
  const needs = project.needsYou ?? [];
  const tasks = read(listArgs(project)).tasks ?? [];
  const next = nextSteps(project, tasks, ctx?.now ?? Date.now());
  agents ??= loading ? [] : agentItems(project, read);
  const id = selected ?? defaultTask(project, loading, agents);
  // DH-1750: the list leads with a Needs you and a With agents group, a row per waiting item naming whom it waits on;
  // like the board's Needs you copy, a waiting row is never marked selected.
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  // A With agents row keeps its whole text: the command it asks for stands at its end (DH-2980). A check
  // after the landing holds no command, so it is cut like any other; the task's page has all of it (DH-2984).
  const waitRow = (short) => (n) => `<li class="task-row">${idLink(href, n.id, media)}<span class="row-title">${esc(titles.get(n.id) ?? '')}</span><span class="row-reason">${esc((n.check ? cut : short)(waitText(n, titles.get(n.id))))}</span></li>`;
  // DH-1982: after Needs you, a Running now group, a row per task being built, refined or landed with its live line.
  const runRow = ({ id: task, line }) => `<li class="task-row" data-key="running:${esc(task)}">${idLink(href, task, media)}<span class="row-title">${esc(titles.get(task) ?? '')}</span><span class="row-reason">${line}</span></li>`;
  const running = loading ? [] : runningNow(project, live, lane, ctx?.now);
  const waits = loading ? '' : [['needs-you', 'Needs you', needs.map(waitRow(cut))], ['running-now', 'Running now', running.map(runRow)], ['with-agents', 'With agents', agents.map(waitRow(String))]].filter(([, , items]) => items.length)
    .map(([key, label, items]) => `<details class="stage-group" data-stage="${key}" open><summary>${label} ${badge(stageCount(key, items.length))}</summary>${fold(items, (html) => `<ul class="task-rows">${html}</ul>`)}</details>`).join('');
  const pane = newer ? newerPane(project, id) : id ? taskPane(project, id, read, ctx, href, { live, journal, media, tasks, close: find && selected })
    : loading ? `<p class="empty">${LOADING_WAITING}</p>`
      : agents.length ? '<p class="empty">Choose a task in the list to see its detail.</p>'
      : '<p class="empty">Nothing waits on anyone. Choose a task in the list to see its detail.</p>';
  return taskList(project, { tasks, id, selected, allDone, href, media, next, waits, pane });
}

function taskList(project, { tasks, id, selected, allDone, href, media, next, waits, pane }) {
  const groups = byStage(tasks);
  const row = (t) => {
    const on = t.id === id;
    const reason = next(t)?.short;
    return `<li class="task-row${on ? ' selected' : ''}"${on ? ' aria-current="page"' : ''} data-key="${esc(`row:${t.id}`)}">${idLink(href, t.id, media)}<span class="row-title">${esc(t.title ?? '')}</span>${conditionChip(t.condition)}${reason ? `<span class="row-reason">${esc(reason)}</span>` : ''}</li>`;
  };
  // A finished group shows its newest FOLD_AT rows and the selected one, then a link to all of them, unless `allDone`.
  const rowsOf = (stage, items) => {
    if (allDone || !FINISHED.has(stage) || items.length <= FOLD_AT) return fold(items.map(row), (html) => `<ul class="task-rows">${html}</ul>`, items.findIndex((t) => t.id === id) >= FOLD_AT);
    const shown = items.filter((t, i) => i < FOLD_AT || t.id === id);
    return `<ul class="task-rows">${shown.map(row).join('')}${allDoneLink(href({ allDone: true }), items.length)}</ul>`;
  };
  // Done is folded unless it holds the selected task, so a long history does not push the open work away; inside a
  // group the rows past the first FOLD_AT fold too, open when they hold the selected task.
  const list = waits + [...groups].filter(([, items]) => items.length).map(([stage, all]) => {
    const items = FINISHED.has(stage) ? [...all].sort(byOrdinalDesc) : all;
    return `<details class="stage-group" data-stage="${esc(stage)}" data-key="${esc(`group:${stage}`)}"${stage !== 'DONE' || items.some((t) => t.id === id) ? ' open' : ''}><summary>${stageLabel(stage)} ${badge(items.length)}</summary>${rowsOf(stage, items)}</details>`;
  }).join('');
  // DH-1840: the page title sits before the list, where the board has it, with or without a chosen task. DH-1890: a pane
  // the page opened by itself is an auto-pane, which follows the list on a narrow screen.
  return `<h1>Tasks</h1>
<div class="tasks-view">
<nav class="task-list" aria-label="Tasks of ${esc(project.name)}"><div data-live="rows">${list || '<p class="empty">No tasks on the ledger.</p>'}</div></nav>
<article class="task-pane${selected ? '' : ' auto-pane'}">${pane}</article>
</div>`;
}

// DH-1440: the board layout (`?layout=board`): the stage board with the selected task's stage-column card marked, and the task's detail
// pane floating over it in one tasks view (DH-1441, DH-2345); with nothing selected, the board alone. href: as for
// tasksView; runs: the Workflows run states, which draw the Links layout in place of the board; atAddress: the page is
// the task's own address on Links: its pane has the List's reading width, the diagram the narrower part (DH-2879).
export function tasksBoard(project, { read, agents, selected, ctx, allDone = false, href = (over) => tasksHref(project.key, { layout: runs ? 'links' : 'board', allDone, ...over }), newer = false, runs = null, loading = false, live, lane = null, atAddress = false, journal = readJournal(project.dir), media = taskMedia(project, journal) }) {
  const now = ctx?.now ?? Date.now();
  const board = runs ? linksView(project, { read, selected, runs, allDone, href, media, now })
    : boardView(project, { read, agents, now, allDone, selected, href: (id) => href({ task: id }), allHref: href({ allDone: true }), loading, live, lane, media, journal, remote: ctx?.remote });
  if (!selected) return board;
  const tasks = read(runs ? allArgs(project) : listArgs(project)).tasks ?? [];
  return `<div class="tasks-view ${atAddress ? 'at-address' : 'on-board'}"><div class="board-col">${board}</div>
<article class="task-pane">${newer ? newerPane(project, selected) : taskPane(project, selected, read, ctx, href, { live, journal, media, tasks, close: true })}</article>
</div>`;
}

// DH-1698: the Tasks page's script on the board and list layouts (not Links, DH-1680). A plain click on a card's or row's task link fetches that address and
// swaps in its pane, its layout switch, its Show all done link and its selected mark, then pushes the address, so the
// board keeps its element and scroll; Back and Forward swap the same way. A board with no task open is wrapped in place
// in the fetched tasks view beside the pane, and a board address unwraps it again. A modified or middle click, a click
// another script handled, a failed fetch or a page that is neither a pane nor the board is an ordinary navigation. DH-1841:
// a plain click on the board pane's Close loads the board address the same way, which unwraps the pane, and one on the
// pane's Copy link copies the full stable address and reads Copied (Copy failed when refused). It uses only single-class
// selectors. DH-2879: a card's title is such a link too, and the focus follows the task (src/ui-task-focus.mjs).
export const PANE_SCRIPT = `(() => {
  ${PREVIEW_SCRIPT}${FOCUS_SCRIPT}
  const here = address;
  let shown = here(), asked = 0, opener = null;
  const items = (d) => [...d.querySelectorAll('.stage-card'), ...d.querySelectorAll('.task-row')];
  // The board's nodes, from the one after the switch and Find bar (or the first) to its scroll box, move into the fetched
  // tasks view's board column, in place of the fetched board.
  const wrap = (next) => {
    const scroll = document.querySelector('.stage-scroll'), view = next.querySelector('.tasks-view');
    if (!scroll || !view || !view.querySelector('.board-col')) return false;
    const box = scroll.parentNode, kids = [...box.children];
    const bar = document.querySelector('.find-results') || document.querySelector('.find-none') || document.querySelector('.tasks-bar');
    const board = kids.slice(bar && bar.parentNode === box ? kids.indexOf(bar) + 1 : 0, kids.indexOf(scroll) + 1);
    const fresh = document.importNode(view, true);
    box.insertBefore(fresh, board[0]);
    fresh.querySelector('.board-col').replaceChildren(...board);
    return true;
  };
  const unwrap = () => {
    const view = document.querySelector('.tasks-view'), col = view && view.querySelector('.board-col');
    if (!col) return false;
    view.replaceWith(...col.children);
    return true;
  };
  const swap = (html) => {
    const next = new DOMParser().parseFromString(html, 'text/html');
    const pane = document.querySelector('.task-pane'), fresh = next.querySelector('.task-pane');
    // Moving the board resets its scroll in a browser, so it is put back, sideways and down (DH-1750).
    const scroll = document.querySelector('.stage-scroll'), left = scroll ? scroll.scrollLeft : 0, top = scroll ? scroll.scrollTop : 0;
    const theirs = items(next), at = theirs.findIndex((li) => li.classList.contains('selected'));
    if (pane && fresh) pane.replaceWith(document.importNode(fresh, true));
    else if (!(fresh ? wrap(next) : next.querySelector('.stage-scroll') && unwrap())) return false;
    if (scroll) { scroll.scrollLeft = left; scroll.scrollTop = top; }
    const nav = document.querySelector('.tabs'), freshNav = next.querySelector('.tabs');
    if (nav && freshNav) nav.replaceWith(document.importNode(freshNav, true));
    const all = next.querySelector('.stage-all');
    if (all) for (const a of document.querySelectorAll('.stage-all')) a.setAttribute('href', all.getAttribute('href'));
    const mine = items(document);
    // A list that changed since the page was read keeps its marks rather than mark the wrong card.
    if (mine.length === theirs.length) mine.forEach((li, i) => {
      li.classList.toggle('selected', i === at);
      if (i === at) li.setAttribute('aria-current', 'page'); else li.removeAttribute('aria-current');
    });
    // At 1100 px and below the pane sits above the board: bring it into view when it is above the window.
    const opened = document.querySelector('.task-pane');
    if (opened && opened.getBoundingClientRect().top < 0) opened.scrollIntoView();
    return true;
  };
  // While a task is fetched the page's loading line shows, and a page that waits for its first report does not reload,
  // which would lose the task.
  const busy = (on) => {
    const line = document.getElementById?.('page-loading');
    if (line) line.hidden = !on;
    globalThis.waitingReload?.(!on);
  };
  const load = async (url, push, focus) => {
    const n = ++asked;
    busy(true);
    try {
      const res = await fetch(url, { headers: { accept: 'text/html' } });
      if (!res.ok) throw new Error(String(res.status));
      const html = await res.text();
      if (n !== asked) return;
      if (!swap(html)) throw new Error('no pane');
      busy(false);
      if (push) history.pushState(null, '', url);
      const before = taskOf(shown);
      shown = here();
      if (taskOf(shown)) focusTitle(); else focusCard(before, opener);
      if (!push && !document.querySelector('.pane-close')) focus = '.find-results';
      if (focus) document.querySelector(focus)?.scrollIntoView();
    } catch {
      if (n === asked) location.assign(url);
    }
  };
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) return;
    const a = e.target.closest('.task-link') || e.target.closest('.card-title'), close = e.target.closest('.pane-close');
    const match = a && a.closest('.find-results');
    // The keyboard stops at a card's id, not at its title, so closing the task goes back there.
    if (a) opener = a.closest('.stage-card')?.querySelector('.task-link') ?? a;
    if (close || match || (a && (a.closest('.stage-board') || a.closest('.task-list')))) {
      e.preventDefault();
      return void load((close || a).getAttribute('href'), true, match ? '.task-pane' : close && '.find-results');
    }
    // DH-1841: the pane's Copy link copies the full stable address; with no clipboard it stays an ordinary link.
    const copy = e.target.closest('.stable-link'), clip = globalThis.navigator && navigator.clipboard;
    if (!copy || !copy.closest('.task-pane') || !clip) return;
    e.preventDefault();
    clip.writeText(location.origin + copy.getAttribute('href')).then(() => { copy.textContent = 'Copied'; }, () => { copy.textContent = 'Copy failed'; });
  });
  addEventListener('popstate', () => { if (here() !== shown) load(here(), false); });
})();`;

// DH-2345: on Board and Links, Esc pressed outside a text field clicks the pane's Close, so the pane script closes the
// board's pane in place and Links follows the plain link.
export const ESC_SCRIPT = `document.addEventListener('keydown', (e) => {
  const t = e.target || {};
  if (e.key !== 'Escape' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')) return;
  const close = document.querySelector('.pane-close');
  if (close) { e.preventDefault(); close.click(); }
});`;

// DH-1982: the open landing's recorded state; shortcut: an unreadable state shows no landing cards, as Live
// already names why.
function openLane(project) {
  try { return project.dir ? laneState(project.dir) : null; } catch { return null; }
}

// Whether the project's ledger tip, read now, differs from the page's revision; an unreadable tip counts as not moved.
function movedOn(project, ledgerTip) {
  try { const at = ledgerTip?.(project); return Boolean(at) && at !== project.ledger; } catch { return false; }
}

// DH-1262: Tasks shows every task by stage with one task's detail; `/task/<id>` is that task's stable address.
export const TASKS_VIEW = {
  id: 'tasks', label: 'Tasks', manual: 'tasks', keepOnSwitch: true, style: TASKS_STYLE,
  icon: '<svg class="icon tasks" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="m2 4 1.2 1.2L5.5 3M2 10.5l1.2 1.2 2.3-2.2M7.75 4.25h6.25M7.75 10.75h6.25"/></svg>',
  help: "<strong>Tasks</strong> opens on Links, which draws each task in its stage column with its links (described below); the switch above it opens the stage board, at <code>?layout=board</code>, and the List, at <code>?layout=list</code>. The board shows every task as a compact card in a column for its stage, after <strong>Needs you</strong> for what waits on a person, <strong>Running now</strong> for each task being built, refined or landed, and <strong>With agents</strong>. The Running now heading, stage chip and List group count tasks. A task in both a run and a landing counts once. A Running now card says building, refining or landing, the step or the landing's stage and how long it has run, linked to the run or the landing; with nothing running, one muted line, Nothing running now, stands in for the column. A card shows its task's id, how long the task has been in its present stage, its title and one muted line saying what comes next and who does it; a paused task's card says since when and as much of the reason as fits. A pause or a handover does not set that time back, and a parent has none, as its stage follows its children. With nothing waiting on you, one muted line, Nothing needs you, stands in for the Needs you column. Each column shows 8 cards and folds the rest, and Done shows its newest 8 with a link to all. A task with a run in progress shows one live line on its card, linked to the run: a pulsing dot, building, refining or the workflow's name, the step and a clock counting from the run's start; a paused run shows paused and no dot. Cards in Needs you flash a brief highlight when the page opens. Until the page's first report answers, one loading line stands in for Needs you and With agents, the List selects no task, and the page reloads itself. A chip per stage above the board, with its count, brings that column into view in one click. On a wide window the stages scroll in their own box, which opens at its left edge, and each column's header stays in view while its cards scroll; on a narrow screen it shows one stage at a time, a chip showing its stage, opening on the chosen task's stage, else on Needs you, Running now, With agents or Waiting to land, whichever first holds something. A card's title or id opens the task in a pane in place, keeping the board where it is, with the address bar, Back and Forward following the opened task. The keyboard's focus goes to the opened task's heading, and back to its card when you close it. The pane is headed by its id and title, stage and condition chips, the card's live line when a run is in progress, and one line on what comes next and who does it (for a paused task since when, and the whole reason; for a finished one what the review said, when it landed and when it was accepted). Below them stand a facts row (priority, owner, parent, children, the tasks it depends on and the open ones it blocks, and the claimant when that line does not name it) and the Copy link and Links actions. Copy link copies the task's full address and reads Copied, and on the board without a search Close takes the pane away and keeps the board where it is; on Links Close goes back to the diagram without the task, and on either Esc does the same outside a text field. Under it come the description's first paragraph with the rest folded, the first five criteria with the rest folded, open questions with the answered ones folded, the notes folded with their paragraph count, open findings and review advice, the empty ones named on one muted line. The pictures, sound and video its runs selected come next, to open or play, each with a link to its run. Its history follows as a timeline of stage groups: what each review decided, with a link to its run, each decision, return and pause with its reason, and the landing. Equal entries in a row are one with their number, and the raw receipts sit behind All receipts. A long text shows its start with Show all, which then reads Show less. Each advice item reads its words first, then a muted source such as grill S1 · 28 Nov. A history or code-review advice still being read after a second shows a loading line with a sliding bar, a clock of how long it has been read and a countdown to the page's next look, and the page reloads itself every 5 seconds. On a window wider than 1100 pixels the board or diagram keeps the full width and the pane floats over its right edge, at most 360 pixels wide with its own scroll, and the board scrolls each column clear of it; at the task's own address the task is as wide to read as in the List, beside a narrower diagram; on a narrower one the pane comes above it, so the chosen task opens first. In the Board, List and Links switch, List shows the tasks as a list by stage instead, each with what comes next and who does it, beside the chosen task or, with none chosen, the first waiting task, Needs you before With agents; and Links draws each task in its stage column with what comes next, its run state and parent, dependency and related links, under the chosen task's floating pane. The List leads with a Needs you, a Running now and a With agents group, each row naming whom its item waits on and for what without repeating the title, and shows each title on up to two lines; on a narrower window the list comes before the pane unless the address names a task. One toolbar holds the legend, Zoom in, Zoom out and Fit, under at most one muted line about hidden finished tasks; the diagram fills the window below it, with the Ledger toggle under it. Drag or swipe to pan, wheel or pinch to zoom. On a desktop window the first view shows the whole width, every stage column at once; on a phone it keeps card text at 11 px or more, panning for the rest; Fit shrinks the diagram until every stage column shows, smaller text included, and Zoom in brings the text back, while with a task selected Fit frames its whole path, with smaller cards when needed. Click a task to highlight its whole path, the tasks it depends on and those that depend on it, keeping your view, and use Fit to frame them; with the keyboard, Enter on a card opens its task. Coming back in the same tab shows the part you moved to, as long as the drawing has the same size and the chosen card is in that part; the depends on and blocks labels show on its lit links, and a chosen task starts highlighted; a click anywhere on the chosen card opens the task, and one on the empty ground puts the light out. The finished tasks on its path show as compact cards beside the tasks they link to; without a selection every finished task is hidden, and showing all Done shows them all. <strong>Find</strong>, beside the switch, takes a task id or a few words of a title and answers when you press Enter: an exact id, in any case, opens that task; other text lists tasks in pages of 20 above the view. Previous and Next move between pages. On Board and List, open a match below the results and use Close or browser Back to return to the same range. Find matches tasks whose id or title holds every word, with id matches first. The address keeps the search and page, the chosen task, the layout and the show-all-Done choice, so a copied link opens exactly this view.",
  route: async ({ project, parts, query, ctx, read, ledgerTip, refresh }) => {
    // A task id is one plain path segment, never an option or a path: it is looked up in the ledger only.
    const path = parts[2] === 'tasks' && parts.length === 3 ? null
      : parts[2] === 'task' && parts.length === 4 && PLAIN_ID.test(parts[3]) ? parts[3] : undefined;
    if (path === undefined) return null;
    if (project.error) return errorView(project, project.error);
    // DH-2344: the page opens on Links; `layout=board` and `layout=list` name the others. DH-1442: `links=1` draws the
    // links whatever the layout says; the list has no links, so it gives way.
    const named = query?.get('layout');
    const layout = query?.get('links') !== '1' && (named === 'board' || named === 'list') ? named : 'links';
    const links = layout === 'links';
    const list = layout === 'list';
    // DH-1749: `?find=` matches the tasks this layout reads, in board order; an exact id selects its task.
    const text = (query?.get('find') ?? '').trim().slice(0, FIND_MAX);
    const found = text ? findTasks([...byStage((await read(project, links ? allArgs(project) : listArgs(project)).catch(() => null))?.tasks ?? []).values()].flat(), text) : null;
    const exact = found?.length === 1 && String(found[0].id).toLowerCase() === text.toLowerCase() ? found[0].id : null;
    // The path wins over `?find=` and `?task=`; a query value that is not a plain id selects nothing.
    const asked = query?.get('task');
    const id = path ?? exact ?? (asked && PLAIN_ID.test(asked) ? asked : null);
    // The list with no id opens defaultTask; the board selects nothing. DH-1578: while the page's start report runs,
    // nothing is known to wait, and the page reloads itself.
    const loading = Boolean(ctx?.loading);
    // A settled request must not choose the list pane. Resolve the queue before prefetching that pane.
    let agents;
    if (!links && !loading) {
      const queue = pumpQueue(project.dir, project.ledger);
      const facts = queue.reads.length ? await fromMemory(project, read, queue.reads) : null;
      agents = agentItems(project, facts, queue);
    }
    const shown = list ? id ?? defaultTask(project, loading, agents) : id;
    // DH-1567: the pane needs its `show` read; its code findings and history are waited for at most paneWaitMs.
    const [show, ...optional] = shown ? paneArgs(project, shown) : [];
    const reads = [links ? allArgs(project) : listArgs(project), ...(show ? [show] : [])];
    // DH-1441: every link keeps the chosen task (not the default one), the layout and the Done choice.
    const allDone = query?.get('done') === 'all';
    const requested = Number(query?.get('page'));
    const page = Number.isInteger(requested) && requested > 0 && found?.length ? Math.min(requested, Math.ceil(found.length / FIND_SHOWN)) : 1;
    const find = text && !exact ? text : null;
    const at = { task: id, layout, find, page, allDone };
    const href = (over) => tasksHref(project.key, { ...at, ...over });
    // DH-1685: the board's live lines (DH-1841: and a list's pane) read the runs in progress the top bar counts; a list that cannot be read leaves the
    // cards without them, as the top bar's counter already names it. While the start report runs (the start's warm reads
    // of every project, DH-1285) none is read: the page reloads itself and reads them then.
    // DH-1982: the list reads them too for its Running now group, with or without a pane, and both layouts read the open
    // landing's recorded state, as Live and the landing page do.
    // DH-2371: the Links layout reads its cards' run states from the same list, with no console.
    // DH-3077: in remote mode this computer's runs say nothing of the tasks.
    const own = !loading && !ctx?.remote && ctx?.ownRuns ? ctx.ownRuns(project) : null;
    const journal = readJournal(project.dir);
    let runs = null;
    if (links) try { runs = await taskRunStates(project, own, journal); } catch (e) { runs = { states: new Map(), unavailable: [{ source: 'Workflow runs', reason: e.message }] }; }
    const memory = await fromMemory(project, read, reads, { optional, waitMs: ctx?.limits?.paneWaitMs ?? 1000 });
    let live;
    if (own && !links) {
      const { active } = await readActive(project, { ...ctx, ownRuns: () => own }, journal);
      const labelled = new Map(active.map(run => [run.id, run.liveStep]));
      live = runsByTask((await own).runs?.map(run => ({ ...run, liveStep: labelled.get(run.id) })), journal);
    }
    const options = { agents, journal, media: taskMedia(project, journal), read: memory, selected: id, ctx, find, allDone, href, runs, loading, live, atAddress: links && path !== null, lane: links || loading ? null : openLane(project) };
    const bar = `<div class="tasks-bar">${layoutSwitch(href, layout)}${findForm(project.key, text, at)}</div>\n${found && !exact ? findResults(text, found, href, page) : ''}`;
    const render = (more) => `${loading ? RELOAD : ''}${bar}${(list ? tasksView : tasksBoard)(project, { ...options, ...more })}${links ? '' : `<script id="tasks-pane">${PANE_SCRIPT}</script>`}${list ? '' : `<script id="pane-esc">${links ? `${PREVIEW_SCRIPT}${LINKS_FOCUS_SCRIPT}` : ''}${ESC_SCRIPT}</script>`}${list || links ? '' : `<script id="stage-pick">${PICK_SCRIPT}</script>`}`;
    try {
      return render();
    } catch (e) {
      // DH-1399: a task the pinned revision lacks while the local tip has moved on is newer than the page, not missing.
      if (!id || !/no task/.test(String(e.message)) || !movedOn(project, ledgerTip)) throw e;
      refresh?.(project);
      return render({ newer: true });
    }
  },
};
