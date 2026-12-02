// DH-1232: the read-only Improvements view of hb ui; DH-1265 lays it out as the owner's mockup: the active optimisation log
// entries as one card each in plain words (DH-1313), then two cards, the suggestions recent runs left and the newest lesson on each open improvement and
// intake task, all as escaped data. It reads the project's verified task script at the page's pinned ledger revision
// (`optimise list`, `list --all` and at most 8 `show` reads, kept per revision), and from the project's runs.jsonl only the
// latest 50 rows and, inside a run's recorded artifacts folder, only suggestions/<node-id>.json, retrospective.json and
// provenance.json. It writes nothing, sends nothing and runs nothing a suggestion, lesson or retrospective names.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';
import { errorView } from './ui-backlog.mjs';
import { badge, chip, escapeHtml as esc, problems, stableLink, taskLink } from './ui-components.mjs';
import { fromMemory } from './ui-reads.mjs';

const MAX_ROWS = 50;
const MAX_FILE = 1 << 20;
const MAX_ITEMS = 8;
const LABELS = ['improvement', 'intake'];
const ENDED = new Set(['DONE', 'CLOSED']);
const TASK_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NODE_FILE = /^[\w-]+\.json$/;

// shortcut: local stand-ins for DH-1312 child 1's shared dash and fold helpers; switch to those once they land.
const dash = (reason) => `<span class="none" title="${esc(reason)}">—</span>`;
const fold = (items, wrap) => (items.length <= MAX_ITEMS ? wrap(items.join(''))
  : `${wrap(items.slice(0, MAX_ITEMS).join(''))}<details class="fold"><summary>Show ${items.length - MAX_ITEMS} more</summary>${wrap(items.slice(MAX_ITEMS).join(''))}</details>`);

const oneLine = (e) => String(e?.message ?? e).split('\n').filter(Boolean).at(-1) ?? 'unreadable';

// One source read: { value } or { problem }, never a throw and never an empty stand-in for a failure.
function attempt(what, read) {
  try { return { value: read() }; } catch (e) { return { problem: `${what}: ${oneLine(e)}` }; }
}

// A regular file inside a recorded artifacts folder, read once as JSON; a symlink, a large file or bad JSON is named.
function readRecorded(file, what) {
  return attempt(what, () => {
    const st = fs.lstatSync(file);
    if (!st.isFile()) throw new Error('not a regular file');
    if (st.size > MAX_FILE) throw new Error('larger than 1 MiB');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  });
}

// The latest 50 journal rows, grouped by run: its workflow, newest verdict and recorded artifacts folder.
function journal(project) {
  const file = statePath(project.dir, 'runs.jsonl');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { problem: `the run journal ${path.basename(file)} cannot be read: ${e.code === 'ENOENT' ? 'it does not exist' : oneLine(e)}` }; }
  const lines = text.split('\n').filter((l) => l.trim()).slice(-MAX_ROWS);
  const runs = new Map();
  let unreadable = 0;
  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { unreadable += 1; continue; }
    if (!row || typeof row !== 'object' || typeof row.run !== 'string') continue;
    const run = runs.get(row.run) ?? { id: row.run, workflow: null, verdict: null, artifacts: null, order: runs.size };
    if (typeof row.workflow === 'string') run.workflow = row.workflow;
    if (typeof row.verdict === 'string') run.verdict = row.verdict;
    if (typeof row.artifacts === 'string') run.artifacts = row.artifacts;
    runs.set(row.run, run);
  }
  return { runs: [...runs.values()].reverse(), unreadable };
}

// Reads one run's three recorded files. The folder counts only when the row's path ends with artifacts/runs/<run id>.
function readRun(project, run) {
  const out = { ...run, problems: [], suggestions: [], retrospective: null, task: null, left: false };
  const normal = String(run.artifacts ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
  if (!run.artifacts) { out.problems.push('the journal row records no artifacts folder'); return out; }
  if (!RUN_ID.test(run.id) || !normal.endsWith(`artifacts/runs/${run.id}`)) { out.problems.push(`the recorded artifacts folder does not end with artifacts/runs/${run.id}, so no file in it is read`); return out; }
  const dir = path.resolve(project.dir, run.artifacts);
  if (!fs.existsSync(dir)) { out.problems.push('the recorded artifacts folder does not exist'); return out; }
  const retro = path.join(dir, 'retrospective.json');
  if (fs.existsSync(retro)) {
    out.left = true;
    const read = readRecorded(retro, 'retrospective.json');
    if (read.problem) out.problems.push(read.problem);
    else if (!read.value || typeof read.value !== 'object' || Array.isArray(read.value) || (read.value.findings !== undefined && !Array.isArray(read.value.findings))) out.problems.push('retrospective.json: not a retrospective record (an object with a findings list)');
    else out.retrospective = read.value;
  }
  const folder = path.join(dir, 'suggestions');
  let files = null;
  try { files = fs.readdirSync(folder).filter((f) => NODE_FILE.test(f)).sort(); } catch { files = null; }
  if (files === null) { if (out.left) out.problems.push('suggestions: the folder is absent'); } else {
    for (const f of files) {
      out.left = true;
      const read = readRecorded(path.join(folder, f), `suggestions/${f}`);
      if (read.problem) { out.problems.push(read.problem); continue; }
      if (!Array.isArray(read.value)) { out.problems.push(`suggestions/${f}: not a list of suggestions`); continue; }
      read.value.forEach((item, i) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) out.problems.push(`suggestions/${f}: item ${i + 1} is not an object`);
        else out.suggestions.push({ step: f.slice(0, -5), kind: item.kind, change: item.change, evidence: item.evidence });
      });
    }
  }
  if (out.left) {
    const prov = readRecorded(path.join(dir, 'provenance.json'), 'provenance.json');
    if (prov.problem) out.problems.push(prov.problem);
    else out.task = String(prov.value?.task ?? '').match(/^Backlog task (\S+)/)?.[1] ?? null;
  }
  return out;
}

// The view's two pinned ledger reads, one argument list each so the page reads them once.
const pinned = (project) => ['--ref', project.ledger, '--no-fetch'];
const logArgs = (project) => ['optimise', 'list', ...pinned(project)];
const allArgs = (project) => ['list', '--all', ...pinned(project)];

// The shared context: the project's pinned ledger reads and its stable addresses.
function context(project, { read }) {
  const key = encodeURIComponent(project.key);
  const text = (v) => (v === undefined || v === null ? '' : esc(typeof v === 'string' ? v : JSON.stringify(v)));
  const cell = (v, reason) => (v === undefined || v === null || v === '' ? dash(reason) : text(v));
  const taskHref = (id) => `/p/${key}/task/${encodeURIComponent(id)}`;
  const link = (id) => (TASK_ID.test(String(id)) ? taskLink(project.key, id) : text(id));
  return { read, key, text, cell, taskHref, link, ref: pinned(project) };
}

function linkIds(ctx, text, known) {
  return ctx.text(text).replace(/\b[A-Za-z][A-Za-z0-9]*-\d+\b/g, (id) => (known.has(id) ? `<a class="task-link" href="${ctx.taskHref(id)}">${id}</a>` : id));
}

function evidenceLine(ctx, e, known) {
  return `<li><span class="when">${ctx.text(e?.date)}</span> <span class="who">${ctx.text(e?.actor)}</span> ${linkIds(ctx, e?.text, known)}</li>`;
}

// Before → after as recorded text: for each pair, the newest evidence line that states it; nothing is computed.
const PAIRS = [
  ['Pass rate', /pass rate (\d+(?:\.\d+)?)\s*%\s*(?:->|→)\s*(\d+(?:\.\d+)?)\s*%/i, '%', 'pass rate a% -> b%'],
  ['Median wall time', /median wall time (\d+(?:\.\d+)?)\s*min\s*(?:->|→)\s*(\d+(?:\.\d+)?)\s*min/i, ' min', 'median wall time a min -> b min'],
];
function beforeAfter(evidence) {
  const found = PAIRS.map(([name, re, unit, form]) => [name, evidence.map((x) => String(x?.text ?? '').match(re)).filter(Boolean).at(-1), unit, form]);
  if (!found.some(([, m]) => m)) return '<span class="none">No before/after numbers recorded yet</span>';
  return `<ul class="ba">${found.map(([name, m, unit, form]) => `<li>${name} ${m ? esc(`${m[1]}${unit} → ${m[2]}${unit}`) : dash(`No evidence line states ${form}`)}</li>`).join('')}</ul>`;
}

const DECISIONS = { works: 'keep', fails: 'drop', unclear: 'still measuring' };
const DAY_MS = 86_400_000;
const NO_DATE = 'No date: the optimisation log gives no half-life.';

// The day an entry falls below weight 0.25 and is flagged for a re-test: its last confirmed day plus two half-lives.
function dueDay(lastConfirmed, halfLifeDays) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(lastConfirmed))) return null;
  const due = new Date(Date.parse(`${lastConfirmed}T00:00:00Z`) + 2 * halfLifeDays * DAY_MS);
  return Number.isNaN(due.getTime()) ? null : due.toISOString().slice(0, 10);
}

function nextCheck(ctx, e, halfLifeDays) {
  const usable = typeof halfLifeDays === 'number' && Number.isFinite(halfLifeDays) && halfLifeDays > 0;
  const due = usable ? dueDay(e.lastConfirmed, halfLifeDays) : null;
  const when = !usable ? NO_DATE : !due ? 'No date: the entry records no last confirmed day.' : null;
  const after = `${2 * halfLifeDays} days after it was last confirmed on ${ctx.text(e.lastConfirmed)}.`;
  if (!e.flagged) return when ? dash(when) : `${due}, ${after}`;
  return `${chip('re-test or archive', 'stage-tag flag')} Overdue${when ? ` ${dash(when)}` : `: it was due on ${due}, ${after}`}`;
}

function logSection(ctx, log, known) {
  if (log.problem) return `<section class="entries"><h2>Optimisation log</h2>${problems([log.problem])}</section>`;
  const cards = log.value.entries.map((e) => {
    const evidence = Array.isArray(e.evidence) ? e.evidence : [];
    const status = Object.hasOwn(DECISIONS, e.status) ? e.status : '';
    return `<article class="opt-entry" id="${esc(`entry-${e.id}`)}"><header><h3 class="opt-title">${ctx.text(e.option)}</h3> <small class="opt-id">${ctx.text(e.id)}</small></header>
<dl class="opt-facts"><dt>What we changed</dt><dd>${ctx.cell(e.option, 'No option recorded')}</dd><dt>Why</dt><dd>${ctx.cell(e.effect, 'No effect recorded')}</dd><dt>Measured</dt><dd>${beforeAfter(evidence)}</dd><dt>Decision</dt><dd>${chip(status ? DECISIONS[status] : e.status, `opt-status${status ? ` ${status}` : ''}`)}</dd><dt>Next check</dt><dd>${nextCheck(ctx, e, log.value.halfLifeDays)}</dd></dl>
${evidence.length ? `<details class="opt-evidence"><summary>Evidence</summary><ul class="evidence">${evidence.map((x) => evidenceLine(ctx, x, known)).join('')}</ul></details>` : `<p class="opt-evidence">Evidence ${dash('No evidence recorded')}</p>`}</article>`;
  });
  return `<section class="entries"><h2>Optimisation log</h2>${cards.length ? fold(cards, (html) => `<div class="opt-cards">${html}</div>`) : '<p class="empty">No active entries.</p>'}</section>`;
}

// One item of a card: a bold one-line title, a short explanation and its links on the right.
const item = (titleHtml, whyHtml, refHtml) => `<li class="imp-item"><div><strong class="imp-title">${titleHtml}</strong><p class="imp-why">${whyHtml}</p></div><span class="imp-ref">${refHtml}</span></li>`;
const runHref = (ctx, id) => `/p/${ctx.key}/improvements/run/${encodeURIComponent(id)}`;

function suggestionsCard(ctx, j, runs) {
  if (j.problem) return `<section class="imp-card"><h2>Suggestions from runs</h2>${problems([j.problem])}</section>`;
  const notes = [];
  if (j.unreadable) notes.push(`${j.unreadable} of the latest ${MAX_ROWS} journal rows cannot be read`);
  for (const r of runs.filter((x) => x.problems.length)) notes.push(`run ${r.id}: ${r.problems.join('; ')}`);
  const shown = runs.flatMap((r) => r.suggestions.map((s) => ({ s, r }))).slice(0, MAX_ITEMS);
  const items = shown.map(({ s, r }) => {
    const run = `<a class="${r.task ? 'run-ref' : 'task-link'}" href="${runHref(ctx, r.id)}">${ctx.text(r.id)}</a>`;
    return item(ctx.text(s.change), ctx.text(s.evidence), r.task ? `${ctx.link(r.task)}${run}` : run);
  }).join('');
  // Every other run that left something keeps a link to its page, retrospective-only runs included.
  const linked = new Set(shown.map((x) => x.r.id));
  const others = runs.filter((r) => r.left && !linked.has(r.id)).map((r) => `<a href="${runHref(ctx, r.id)}">${ctx.text(r.id)}</a>`);
  return `<section class="imp-card"><h2>Suggestions from runs</h2>${problems(notes)}${items ? `<ul class="imp-items">${items}</ul>` : `<p class="empty">No suggestions in the latest ${MAX_ROWS} journal rows.</p>`}${others.length ? `<p class="muted">Other runs: ${others.join(', ')}</p>` : ''}</section>`;
}

// The newest dated line of a task's Implementation Notes that is a lesson, not a goal-fit or PO-answer record.
const DATED = /^- (\d{4}-\d{2}-\d{2}): (.+)$/;
const RECORD = /^(?:Goal fit \(coordinator\):|PO answer to\b)/i;
function newestLesson(notes) {
  let best = null;
  for (const line of String(notes ?? '').split('\n')) {
    const m = line.trim().match(DATED);
    if (m && !RECORD.test(m[2]) && (!best || m[1] >= best[1])) best = m;
  }
  return best ? `${best[1]}: ${best[2]}` : null;
}

// A task's lesson read with `show` at the pinned ledger, kept per project and revision so a reload spawns no new reads.
const LESSONS = new Map();
function lessonOf(project, ctx, id) {
  const key = `${project.dir}\0${project.ledger}\0${id}`;
  if (!LESSONS.has(key)) {
    const lesson = newestLesson(ctx.read(['show', id, ...ctx.ref])?.sections?.notes);
    if (LESSONS.size >= 500) LESSONS.clear();
    LESSONS.set(key, lesson);
  }
  return LESSONS.get(key);
}

// The open improvement and intake tasks whose newest lesson the card shows.
const openImprovements = (tasks) => tasks.filter((t) => !ENDED.has(t.stage) && (t.labels ?? []).some((l) => LABELS.includes(l)));

function lessonsCard(project, ctx, list) {
  if (list.problem) return `<section class="imp-card"><h2>Lessons on tasks</h2>${problems([list.problem])}</section>`;
  const open = openImprovements(list.value);
  const items = open.slice(0, MAX_ITEMS).map((t) => {
    const read = attempt('the lesson cannot be read', () => lessonOf(project, ctx, t.id));
    const why = read.problem ? `<span class="source-problem"><strong>Not shown:</strong> ${esc(read.problem)}</span>` : ctx.text(read.value ?? 'No lesson recorded yet');
    return item(ctx.text(t.title), why, ctx.link(t.id));
  }).join('');
  const more = open.length - MAX_ITEMS;
  return `<section class="imp-card"><h2>Lessons on tasks</h2>${items ? `<ul class="imp-items">${items}</ul>` : '<p class="empty">No open improvement or intake tasks.</p>'}${more > 0 ? `<p class="muted">${more} more open improvement or intake tasks.</p>` : ''}</section>`;
}

const IMPROVEMENTS_STYLE = `
.opt-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px;align-items:start}
.opt-entry{padding:16px 18px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.opt-title{display:inline;margin:0;font-size:16px}.opt-id{color:var(--muted);font-size:12px}
.opt-facts{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:12px 0 8px;font-size:14px}.opt-facts dt{color:var(--muted);font-size:13px}.opt-facts dd{margin:0}
.opt-evidence summary{cursor:pointer;color:var(--muted);font-size:13px}.opt-evidence .evidence{font-size:13px}
.legend{color:var(--muted);font-size:13px;max-width:900px}
.opt-status{display:inline-block;white-space:nowrap;padding:2px 10px;border-radius:7px;font-size:12px;font-weight:650;background:var(--panel-2);color:var(--muted)}
.opt-status.works{background:#dcfce7;color:#15803d}.opt-status.unclear{background:var(--warn-bg);color:var(--warn)}.opt-status.fails{background:#fee2e2;color:#b91c1c}
.ba{list-style:none;margin:0;padding:0}.opt-entry .none{color:var(--muted);cursor:help}
.opt-evidence{margin:0;color:var(--muted);font-size:13px}.fold>summary{margin:12px 0;cursor:pointer;color:var(--muted);font-size:13px}
.imp-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.imp-card{padding:16px 18px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.imp-items{list-style:none;margin:0;padding:0}
.imp-item{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--line)}.imp-item:last-child{border-bottom:0}
.imp-title{display:block}.imp-why{margin:2px 0 0;color:var(--muted);font-size:13px}
.imp-ref{display:flex;flex-direction:column;align-items:flex-end;gap:2px;white-space:nowrap}.imp-ref .run-ref,.imp-card .muted{color:var(--muted);font-size:12px}
@media (prefers-color-scheme: dark){.opt-status.works{background:#12301e;color:#86efac}.opt-status.fails{background:#3a1616;color:#fca5a5}}
@media (max-width:900px){.imp-cards{grid-template-columns:1fr}}
`;

// One read of everything the view and the run detail share.
function load(project, ctx) {
  const log = attempt('the optimisation log cannot be read', () => {
    const out = ctx.read(logArgs(project));
    if (!Array.isArray(out?.entries)) throw new Error('it answered no entries list');
    return { entries: out.entries, halfLifeDays: out.halfLifeDays };
  });
  const list = attempt('the task list cannot be read', () => {
    const out = ctx.read(allArgs(project));
    if (!Array.isArray(out?.tasks)) throw new Error('it answered no tasks list');
    return out.tasks;
  });
  const j = journal(project);
  const runs = j.runs ? j.runs.map((r) => readRun(project, r)) : [];
  return { log, list, j, runs, known: new Set((list.value ?? []).map((t) => t.id)) };
}

export function improvementsView(project, deps) {
  const ctx = context(project, deps);
  const { log, list, j, runs, known } = load(project, ctx);
  return `<h1>Improvements</h1>
<p class="lead">What the harness tried, measured and suggested. Everything here is recorded text shown as data; this view changes nothing and runs nothing.</p>
<p class="legend">Each experiment is a change we tried to make delivery faster or cheaper. <strong>Decision</strong>: keep means the measurements show it works; drop means it made things worse; still measuring means the evidence is not clear yet. <strong>Next check</strong> is the day the experiment is due for a re-test: twice the log's half-life after it was last confirmed. After that day it is overdue, to be measured again or archived.</p>
${stableLink(`/p/${ctx.key}/improvements`)}
<div class="detail wide">${logSection(ctx, log, known)}<div class="imp-cards">${suggestionsCard(ctx, j, runs)}${lessonsCard(project, ctx, list)}</div></div>`;
}

// null when the run is not among the latest 50 journal rows.
function runView(project, id, deps) {
  const ctx = context(project, deps);
  const j = journal(project);
  if (j.problem) return `<p class="crumb"><a href="/p/${ctx.key}/improvements">Improvements</a> / ${esc(id)}</p><h1>Run ${esc(id)}</h1>${problems([j.problem])}`;
  const found = j.runs.find((r) => r.id === id);
  if (!found) return null;
  const run = readRun(project, found);
  const where = `/p/${ctx.key}/improvements/run/${encodeURIComponent(id)}`;
  const suggestions = run.suggestions.map((s) => `<li class="finding"><span class="severity">${ctx.text(s.kind)}</span>
<dl class="facts"><dt>Change</dt><dd>${ctx.text(s.change)}</dd><dt>Evidence</dt><dd>${ctx.text(s.evidence)}</dd><dt>Step</dt><dd>${ctx.text(s.step)}</dd></dl></li>`).join('');
  const retro = run.retrospective;
  const findings = (retro?.findings ?? []).map((f) => `<li class="finding"><span class="severity">${ctx.text(f?.cause)}</span> <strong>${ctx.text(f?.title)}</strong>
<dl class="facts"><dt>Summary</dt><dd>${ctx.text(f?.summary)}</dd><dt>Detail</dt><dd>${ctx.text(f?.detail)}</dd></dl></li>`).join('');
  const tasks = (label, items) => (Array.isArray(items) && items.length ? `<p><strong>${label}:</strong> ${items.map((x) => `${ctx.link(x?.task)} <span class="who">(${ctx.text(x?.cause)})</span>`).join(', ')}</p>` : '');
  return `<p class="crumb"><a href="/p/${ctx.key}/improvements">Improvements</a> / ${esc(id)}</p>
<h1>Run ${esc(id)}</h1>
<p class="lead">${ctx.text(run.workflow ?? 'unknown workflow')} · ${ctx.text(run.verdict ?? 'no verdict')}${run.task ? ` · ${ctx.link(run.task)}` : ''}</p>
${stableLink(where)}
${problems(run.problems)}
<div class="detail"><section><h2>Suggestions ${badge(run.suggestions.length)}</h2><ul class="findings">${suggestions || '<li class="empty">No readable suggestions.</li>'}</ul></section>
<section><h2>Retrospective</h2>${retro ? `${retro.line ? `<p>${ctx.text(retro.line)}</p>` : ''}<ul class="findings">${findings || '<li class="empty">No findings.</li>'}</ul>${tasks('Filed', retro.filed)}${tasks('Already open', retro.alreadyOpen)}` : '<p class="empty">No readable retrospective.</p>'}</section></div>`;
}

// DH-1232's Improvements view (DH-1256): it reads the ledger through the page's verified task script.
export const IMPROVEMENTS_VIEW = {
  id: 'improvements', label: 'Improvements', keepOnSwitch: true, style: IMPROVEMENTS_STYLE,
  icon: '<svg class="icon improvements" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12.5 6 8.5l2.4 2.4 5.1-6"/><path d="M10 4.9h3.5v3.5"/></svg>',
  help: '<strong>Improvements</strong> shows the optimisation log, run suggestions and lessons on open improvement tasks, read-only.',
  route: async ({ project, parts, read }) => {
    if (parts[2] !== 'improvements') return null;
    const run = parts.length === 5 && parts[3] === 'run' && RUN_ID.test(parts[4]);
    if (parts.length !== 3 && !run) return null;
    if (project.error) return errorView(project, project.error);
    // A run's detail reads no ledger.
    if (run) return runView(project, parts[4], { read: await fromMemory(project, read, []) });
    const lists = [logArgs(project), allArgs(project)];
    const listed = await fromMemory(project, read, lists);
    let shows = [];
    try { shows = openImprovements(listed(allArgs(project))?.tasks ?? []).slice(0, MAX_ITEMS).map((t) => ['show', t.id, ...pinned(project)]); } catch { /* the view names the list's problem */ }
    return improvementsView(project, { read: await fromMemory(project, read, [...lists, ...shows]) });
  },
};
