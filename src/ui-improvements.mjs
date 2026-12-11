// DH-1232: the read-only Improvements view of hb ui; DH-1265 lays it out as the owner's mockup: the active optimisation log
// entries as one compact row each, grouped by decision with each group's 5 newest shown and the rest folded (DH-1476, DH-1504), opening to its card in plain words (DH-1313, DH-1392), under a summary row of the page's counts; then two cards, the suggestions recent runs left (run-read failures as one muted folded line) and the newest lesson on each open improvement and
// intake task, all as escaped data. It reads the project's verified task script at the page's pinned ledger revision
// (`optimise list`, `list --all` and at most 4 `show` reads, kept per revision), and from the project's runs.jsonl only the
// latest 50 rows and, inside a run's recorded artifacts folder, only suggestions/<node-id>.json, retrospective.json and
// provenance.json. It writes nothing, sends nothing and runs nothing a suggestion, lesson or retrospective names.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';
import { errorView } from './ui-backlog.mjs';
import { badge, chip, escapeHtml as esc, howLink, problems, stableLink, taskLink } from './ui-components.mjs';
import { fromMemory } from './ui-reads.mjs';
import { retroReads, retroSection } from './ui-retro.mjs';

const MAX_ROWS = 50;
const MAX_FILE = 1 << 20;
const MAX_ITEMS = 8;
// DH-1504: the log's rows per group and the lessons read and shown keep the page under 2,500 px at 1440.
const LOG_SHOWN = 5;
const LESSONS_SHOWN = 4;
const LESSON_AT = 160;
const LABELS = ['improvement', 'intake'];
const ENDED = new Set(['DONE', 'CLOSED']);
const TASK_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NODE_FILE = /^[\w-]+\.json$/;

// shortcut: local stand-in for DH-1312 child 1's shared dash helper; switch to it once it lands.
const dash = (reason) => `<span class="none" title="${esc(reason)}">—</span>`;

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
  const how = (anchor) => howLink(project.key, 'improvements', anchor);
  return { read, key, text, cell, taskHref, link, how, ref: pinned(project) };
}

function linkIds(ctx, text, known) {
  return ctx.text(text).replace(/\b[A-Za-z][A-Za-z0-9]*-\d+\b/g, (id) => (known.has(id) ? `<a class="task-link" href="${ctx.taskHref(id)}">${id}</a>` : id));
}

function evidenceLine(ctx, e, known) {
  return `<li><span class="when">${ctx.text(e?.date)}</span> <span class="who">${ctx.text(e?.actor)}</span> ${linkIds(ctx, shownText(e), known)}</li>`;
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

// The entry's due day, or why it has none.
function checkDay(e, halfLifeDays) {
  const usable = typeof halfLifeDays === 'number' && Number.isFinite(halfLifeDays) && halfLifeDays > 0;
  const due = usable ? dueDay(e.lastConfirmed, halfLifeDays) : null;
  return { due, when: !usable ? NO_DATE : !due ? 'No date: the entry records no last confirmed day.' : null };
}

function nextCheck(ctx, e, halfLifeDays) {
  const { due, when } = checkDay(e, halfLifeDays);
  const after = `${2 * halfLifeDays} days after it was last confirmed on ${ctx.text(e.lastConfirmed)}.`;
  if (!e.flagged) return when ? dash(when) : `${due}, ${after}`;
  return `${chip('re-test or archive', 'stage-tag flag')} Overdue${when ? ` ${dash(when)}` : `: it was due on ${due}, ${after}`}`;
}

// DH-1392: a row's short title: no task id, no leading punctuation, cut at the first ' (', ';' or ':', then at 70 characters on a word,
// marked with '…' (DH-1476).
// An id takes its possessive with it; shortcut: only upper-case prefixes count, so version names such as gpt-6.2 stay.
const OPTION_ID = /(?<![\w.-])[A-Z][A-Z0-9]*-\d+(?:['’]s)?(?![\w-]|\.\d)/g;
const cutAt = (text, n) => (text.length <= n ? text : text.slice(0, text.slice(0, n + 1).lastIndexOf(' ') > 0 ? text.slice(0, n + 1).lastIndexOf(' ') : n)).trimEnd();
const cut70 = (text) => (text.length > 70 ? `${cutAt(text, 70)}…` : text);
function shortTitle(option) {
  const full = String(option);
  const stripped = full.replace(OPTION_ID, '').replace(/^[\s\p{P}]+/u, '');
  const at = [' (', ';', ':'].map((mark) => stripped.indexOf(mark)).filter((i) => i >= 0);
  return cut70(stripped.slice(0, at.length ? Math.min(...at) : undefined).trimEnd()) || cut70(full);
}

// DH-1392: a line's before-after pairs, at most two, as `label a → b`.
// A label is up to four words of letters and hyphens; the first unit may be left out when the second states it.
const PAIR = /(?<![A-Za-z-])(?:([A-Za-z-]+(?: [A-Za-z-]+){0,3}) )?(?<![\w.])(\d+(?:\.\d+)?)\s*(%|min|s|h)?\s*(?:->|→|to)\s*(\d+(?:\.\d+)?)\s*(%|min|s|h)(?![A-Za-z])/g;
const withUnit = (n, unit) => (unit === '%' ? `${n}%` : `${n} ${unit}`);
function linePairs(text) {
  return [...text.matchAll(PAIR)].slice(0, 2).map(([, label, a, unitA, b, unitB]) => {
    const words = (label ?? '').split(' ').filter((w, i, all) => w && !(w.toLowerCase() === 'from' && (i === 0 || i === all.length - 1)));
    return `${words.length ? `${words.join(' ')} ` : ''}${withUnit(a, unitA ?? unitB)} → ${withUnit(b, unitB)}`;
  });
}

// DH-1729: a row's latest evidence: the newest line's day and its pairs, or else its first sentence with ' …' when more
// follows (the opened card holds the full line). shortcut: a sentence ends at . ! or ? before a space, so 'e.g. ' cuts early.
const DAY = /^\d{4}-\d{2}-\d{2}/;
const dayOf = (line) => String(line?.date ?? '').match(DAY)?.[0];
// DH-1832: a line's shown text leaves out a leading day equal to its recorded day ('2026-12-10 ' or '2026-12-10: '), so the
// day shows once; the recorded text is unchanged.
const shownText = (line) => (typeof line?.text === 'string' && dayOf(line) ? line.text.replace(new RegExp(`^${dayOf(line)}:? `), '') : line?.text);
function rowLatest(evidence) {
  const line = evidence.at(-1);
  if (!line) return '<span class="none">No evidence recorded</span>';
  const text = String(shownText(line) ?? '').trim();
  const day = dayOf(line) ? `<span class="opt-when">${dayOf(line)}</span> ` : '';
  const pairs = linePairs(text);
  if (pairs.length) return day + pairs.map((pair) => `<span class="opt-pair">${esc(pair)}</span>`).join(' ');
  const sentence = text.match(/^[\s\S]*?[.!?](?=\s)/)?.[0] ?? text;
  return `${day}<span class="opt-said">${esc(sentence)}${sentence.length < text.length ? ' …' : ''}</span>`;
}

// A row's next check in a few words; the opened card gives the full sentence.
function rowCheck(e, halfLifeDays) {
  const { due, when } = checkDay(e, halfLifeDays);
  if (e.flagged) return due ? `Overdue since ${due}` : `Overdue ${dash(when)}`;
  return due ? `Next check ${due}` : `Next check ${dash(when)}`;
}

const GROUPS = ['Overdue for a re-check', 'Still measuring', 'Keep', 'Drop', 'Other'];
const groupOf = (e) => (e.flagged ? GROUPS[0] : { unclear: GROUPS[1], works: GROUPS[2], fails: GROUPS[3] }[e.status] ?? GROUPS[4]);

// DH-1476: the page's summary row: the log's counts (an overdue entry is also counted under its decision), the suggestions
// the runs left and every open improvement and intake task; a source that cannot be read is a dash naming it.
function summaryRow({ log, list, j, runs }) {
  const n = (value, words, problem) => `<span>${problem ? dash(problem) : `<strong>${value}</strong>`} ${words}</span>`;
  const entries = log.value?.entries ?? [];
  const count = (test) => entries.filter(test).length;
  const parts = [[count((e) => e.status === 'works'), 'kept'], [count((e) => e.status === 'unclear'), 'still measuring'],
    [count((e) => e.status === 'fails'), 'dropped'], [count((e) => e.flagged), 'overdue for a re-check']].map(([v, w]) => n(v, w, log.problem));
  // DH-1729: when the log was last updated: the newest evidence day across all entries.
  const updated = entries.flatMap((e) => (Array.isArray(e.evidence) ? e.evidence.map(dayOf) : [])).filter(Boolean).sort().at(-1);
  parts.push(`<span>log last updated ${log.problem ? dash(log.problem) : updated ? `<strong>${updated}</strong>` : dash('No evidence line is dated')}</span>`);
  parts.push(n(runs.reduce((sum, r) => sum + r.suggestions.length, 0), 'suggestions from runs', j.problem));
  parts.push(n(openImprovements(list.value ?? []).length, 'open improvement and intake tasks', list.problem));
  return `<p class="imp-summary">${parts.join(' · ')}</p>`;
}

// DH-1476: newest last confirmed day first, ties by the later log position.
const newestFirst = (entries) => entries.map((e, i) => [e, i]).sort(([a, i], [b, k]) => String(b.lastConfirmed ?? '').localeCompare(String(a.lastConfirmed ?? '')) || k - i).map(([e]) => e);

// The first LOG_SHOWN rows, then the rest behind a closed "Show N more", as the shared fold of ui-backlog.mjs does at 8.
const logFold = (rows) => rows.slice(0, LOG_SHOWN).join('') + (rows.length > LOG_SHOWN ? `<details class="fold"><summary>Show ${rows.length - LOG_SHOWN} more</summary>${rows.slice(LOG_SHOWN).join('')}</details>` : '');

function logSection(ctx, log, known) {
  if (log.problem) return `<section class="entries"><h2>Optimisation log</h2>${ctx.how('the-optimisation-log')}${problems([log.problem])}</section>`;
  const { entries, halfLifeDays } = log.value;
  const rows = new Map(GROUPS.map((g) => [g, []]));
  for (const e of newestFirst(entries)) {
    const evidence = Array.isArray(e.evidence) ? e.evidence : [];
    const status = Object.hasOwn(DECISIONS, e.status) ? e.status : '';
    const decision = chip(status ? DECISIONS[status] : e.status, `opt-status${status ? ` ${status}` : ''}`);
    const title = e.option === undefined || e.option === null || e.option === '' ? dash('No option recorded') : esc(shortTitle(e.option));
    const card = `<article class="opt-entry" id="${esc(`entry-${e.id}`)}"><header><h3 class="opt-title">${ctx.cell(e.option, 'No option recorded')}</h3> <small class="opt-id">${ctx.text(e.id)}</small></header>
<dl class="opt-facts"><dt>Why</dt><dd>${ctx.cell(e.effect, 'No effect recorded')}</dd><dt>Measured</dt><dd>${beforeAfter(evidence)}</dd><dt>Decision</dt><dd>${decision}</dd><dt>Next check</dt><dd>${nextCheck(ctx, e, halfLifeDays)}</dd></dl>
${evidence.length ? `<details class="opt-evidence"><summary>Evidence</summary><ul class="evidence">${evidence.map((x) => evidenceLine(ctx, x, known)).join('')}</ul></details>` : `<p class="opt-evidence">Evidence ${dash('No evidence recorded')}</p>`}</article>`;
    // DH-1832: the group heading names the decision, so only an Overdue or Other row shows its chip.
    const group = groupOf(e);
    const chipped = group === GROUPS[0] || group === GROUPS[4] ? `${decision} ` : '';
    rows.get(group).push(`<details class="opt-row">${row('summary', `<strong class="opt-short">${title}</strong>`, `${chipped}<span class="opt-next">${rowCheck(e, halfLifeDays)}</span>`, `<span class="imp-why opt-pairs">${rowLatest(evidence)}</span>`)}${card}</details>`);
  }
  const groups = [...rows].filter(([, list]) => list.length).map(([name, list]) => `<h3 class="opt-group">${name}</h3>${logFold(list)}`).join('');
  return `<section class="entries"><h2>Optimisation log</h2>${ctx.how('the-optimisation-log')}${entries.length ? groups : '<p class="empty">No active entries.</p>'}</section>`;
}

// DH-1832: every entry's one row (a log row's summary, a card item, a retrospective proposal in ui-retro.mjs): its title,
// its links or next check on the right, then its muted detail line.
const row = (tag, titleHtml, refHtml, detailHtml) => `<${tag} class="imp-row">${titleHtml}${refHtml ? `<span class="imp-ref">${refHtml}</span>` : ''}${detailHtml}</${tag}>`;
// One item of a card: a bold title, its links on the right and a short explanation.
// A null explanation leaves its line out, for a lesson whose cut text is the summary of its fold.
const item = (titleHtml, whyHtml, refHtml, more = '') => row('li', `<strong class="imp-title">${titleHtml}</strong>`, refHtml, `${whyHtml === null ? '' : `<p class="imp-why">${whyHtml}</p>`}${more}`);
const runHref = (ctx, id) => `/p/${ctx.key}/improvements/run/${encodeURIComponent(id)}`;
// DH-1832: a run's link reads its workflow, with its id as the title; a run whose journal rows name none keeps its id.
const runLink = (ctx, r, cls) => `<a${cls ? ` class="${cls}"` : ''} href="${runHref(ctx, r.id)}" title="${ctx.text(r.id)}">${ctx.text(r.workflow ?? r.id)}</a>`;

function suggestionsCard(ctx, j, runs) {
  if (j.problem) return `<section class="imp-card"><h2>Suggestions from runs</h2>${ctx.how('suggestions-from-runs')}${problems([j.problem])}</section>`;
  const notes = j.unreadable ? [`${j.unreadable} of the latest ${MAX_ROWS} journal rows cannot be read`] : [];
  // DH-1476: a run that could not be read is no suggestion: one muted line with the count, folding each run's reasons.
  const failed = runs.filter((x) => x.problems.length);
  const failures = failed.length ? `<details class="imp-failures muted"><summary>${failed.length} ${failed.length === 1 ? 'run' : 'runs'} could not be read</summary><ul>${failed.map((r) => `<li>${esc(`run ${r.id}: ${r.problems.join('; ')}`)}</li>`).join('')}</ul></details>` : '';
  const shown = runs.flatMap((r) => r.suggestions.map((s) => ({ s, r }))).slice(0, MAX_ITEMS);
  const items = shown.map(({ s, r }) => {
    const run = runLink(ctx, r, r.task ? 'run-ref' : 'task-link');
    return item(ctx.text(s.change), ctx.text(s.evidence), r.task ? `${ctx.link(r.task)}${run}` : run);
  }).join('');
  // Every other run that left something keeps a link to its page, retrospective-only runs included, in one closed counted fold (DH-1492).
  const linked = new Set(shown.map((x) => x.r.id));
  const others = runs.filter((r) => r.left && !linked.has(r.id)).map((r) => runLink(ctx, r));
  return `<section class="imp-card"><h2>Suggestions from runs</h2>${ctx.how('suggestions-from-runs')}${problems(notes)}${failures}${items ? `<ul class="imp-items">${items}</ul>` : `<p class="empty">No suggestions in the latest ${MAX_ROWS} journal rows.</p>`}${others.length ? `<details class="imp-failures muted"><summary>${others.length} other ${others.length === 1 ? 'run' : 'runs'}</summary><p>${others.join(', ')}</p></details>` : ''}</section>`;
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

// A task's lesson read with `show` at the page's ledger revision, kept per project and revision so a reload spawns no new reads.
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

// DH-1399: drops the lessons kept for a ledger revision the project no longer reads.
export function dropLessons(project, ledger) {
  for (const key of LESSONS.keys()) if (key.startsWith(`${project.dir}\0${ledger}\0`)) LESSONS.delete(key);
}

// The open improvement and intake tasks whose newest lesson the card shows.
const openImprovements = (tasks) => tasks.filter((t) => !ENDED.has(t.stage) && (t.labels ?? []).some((l) => LABELS.includes(l)));

function lessonsCard(project, ctx, list) {
  if (list.problem) return `<section class="imp-card"><h2>Lessons on tasks</h2>${ctx.how('lessons-on-tasks')}${problems([list.problem])}</section>`;
  const open = openImprovements(list.value);
  const items = open.slice(0, LESSONS_SHOWN).map((t) => {
    const read = attempt('the lesson cannot be read', () => lessonOf(project, ctx, t.id));
    if (read.problem) return item(ctx.text(t.title), `<span class="source-problem"><strong>Not shown:</strong> ${esc(read.problem)}</span>`, ctx.link(t.id));
    const lesson = read.value ?? 'No lesson recorded yet';
    // DH-1476: about two lines shown; a longer lesson's cut text opens the closed fold of its full text, receipt paths included.
    if (lesson.length <= LESSON_AT) return item(ctx.text(t.title), ctx.text(lesson), ctx.link(t.id));
    return item(ctx.text(t.title), null, ctx.link(t.id), `<details class="imp-lesson imp-why"><summary>${ctx.text(cutAt(lesson, LESSON_AT))}…</summary><p>${ctx.text(lesson)}</p></details>`);
  }).join('');
  // DH-1504: the other open tasks, title and link only with no `show` read, in one closed counted fold.
  const rest = open.slice(LESSONS_SHOWN);
  const more = rest.length ? `<details class="imp-failures muted"><summary>${rest.length} more open improvement or intake tasks</summary><ul>${rest.map((t) => `<li>${ctx.text(t.title)} ${ctx.link(t.id)}</li>`).join('')}</ul></details>` : '';
  return `<section class="imp-card"><h2>Lessons on tasks</h2>${ctx.how('lessons-on-tasks')}${items ? `<ul class="imp-items">${items}</ul>` : '<p class="empty">No open improvement or intake tasks.</p>'}${more}</section>`;
}

// DH-1832: every entry is one .imp-row grid: its title wraps to at most two lines, ending with '…' (DH-1476 cut it to one),
// its links or next check sit on the right and its detail line under it takes the full width; a suggestion's evidence and a
// row's latest evidence keep to one line, cut with '…', the full text on the card or run page. On a phone the right-hand
// part moves under the title and a row's latest evidence is left out when there is none (the card says so).
// DH-1857: Chromatic Motion. The counts sit on a glass strip with a soft chroma edge and large tabular figures; each
// decision group opens with a chroma dash, an opened entry and every card carry a soft chroma edge, and decisions keep
// their status colours. Group headings sweep in and the cards come into focus as they scroll in.
const IMPROVEMENTS_STYLE = `
.imp-summary{margin:0;padding:10px 18px 10px 20px;background:linear-gradient(180deg,transparent,var(--chroma-1) 22%,var(--chroma-2) 50%,var(--chroma-3) 78%,transparent) 0 0/3px 100% no-repeat,var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi);font-size:15px;line-height:1.85;color:var(--muted)}.imp-summary strong{font-family:var(--font-title);font-size:20px;font-weight:700;line-height:1;color:var(--text);font-variant-numeric:tabular-nums}
.imp-failures{margin:4px 0;font-size:13px}.imp-failures>summary{cursor:pointer}.imp-failures ul{margin:4px 0 0;padding-left:18px}
.imp-lesson>summary{cursor:pointer}.imp-lesson p{margin:4px 0 0;font-size:12px;overflow-wrap:anywhere}
.opt-group{display:flex;align-items:center;gap:10px;margin:14px 0 4px;font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.08em}.opt-group::before{content:"";flex:none;width:18px;height:2px;border-radius:2px;background:var(--chroma)}.opt-group::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,var(--glass-line),transparent)}
.opt-row{border-bottom:1px solid var(--glass-line)}.opt-row>.imp-row{margin:0 -10px;padding:5px 10px;border-radius:var(--radius-sm);cursor:pointer;transition:background-color .2s}.opt-row>.imp-row:hover{background:var(--glass-2)}
.opt-short,.imp-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}.opt-pairs{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.opt-next{white-space:nowrap}.opt-pair{font-variant-numeric:tabular-nums}.opt-pair+.opt-pair::before{content:"· ";color:var(--muted)}
.opt-pairs .none,.opt-next,.opt-when{color:var(--muted);font-size:13px}.opt-when{font-variant-numeric:tabular-nums}.opt-row[open]>summary{border-bottom:1px dashed var(--glass-line)}.opt-row>.opt-entry{margin:10px 0 14px}
.opt-entry{padding:16px 18px 16px 20px;background:linear-gradient(180deg,transparent,var(--chroma-1) 22%,var(--chroma-2) 50%,var(--chroma-3) 78%,transparent) 0 0/3px 100% no-repeat,var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--glow)}
.opt-title{display:inline;margin:0;font-size:16px}.opt-id{color:var(--muted);font-size:12px}
.opt-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 14px;margin:12px 0 8px;font-size:14px}.opt-facts dt{color:var(--muted);font-size:13px;white-space:nowrap}.opt-facts dd{margin:0}
.opt-evidence summary{cursor:pointer;color:var(--muted);font-size:13px}.opt-evidence .evidence{font-size:13px}
.opt-status{display:inline-block;white-space:nowrap;padding:2px 10px;border-radius:var(--radius-pill);font-size:12px;font-weight:650;background:var(--panel-2);color:var(--muted)}
.opt-status.works{background:var(--ok-bg);color:var(--ok)}.opt-status.unclear{background:var(--warn-bg);color:var(--warn)}.opt-status.fails{background:var(--bad-bg);color:var(--bad)}
.ba{list-style:none;margin:0;padding:0}.opt-entry .none{color:var(--muted);cursor:help}
.opt-evidence{margin:0;color:var(--muted);font-size:13px}
.imp-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.imp-card{position:relative;padding:16px 20px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}.imp-card::before{content:"";position:absolute;top:-1px;left:24px;right:24px;height:2px;border-radius:2px;background:linear-gradient(90deg,transparent,var(--chroma-1),var(--chroma-2),var(--chroma-3),transparent)}
.imp-items{list-style:none;margin:0;padding:0}
.imp-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 12px;align-items:baseline}.imp-row>.imp-ref{grid-column:2;grid-row:1}.imp-row>:not(.imp-ref):not(:first-child){grid-column:1/-1}
.imp-items>.imp-row{padding:7px 0;border-bottom:1px solid var(--glass-line)}.imp-items>.imp-row:last-child{border-bottom:0}.imp-why{margin:2px 0 0;color:var(--muted);font-size:13px}
.imp-cards>:first-child .imp-why{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.imp-ref{display:flex;align-items:baseline;gap:8px;white-space:nowrap}.imp-ref .run-ref,.imp-card .muted{color:var(--muted);font-size:12px}
@keyframes imp-sweep{from{opacity:0;transform:translate3d(-24px,0,0);filter:blur(3px)}}
@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){
.opt-group{animation:imp-sweep linear both;animation-timeline:view();animation-range:entry 0px entry min(120px,100%)}
.imp-card{animation:hb-reveal linear both;animation-timeline:view();animation-range:entry 0px entry min(160px,100%)}
.imp-cards>.imp-card+.imp-card{animation-range:entry min(50px,25%) entry min(210px,100%)}
}}
@media (max-width:900px){.imp-cards{grid-template-columns:1fr}}
@media (max-width:600px){.opt-row>.imp-row{margin:0 -8px;padding:5px 8px}.opt-pairs:has(>.none){display:none}.imp-row{grid-template-columns:minmax(0,1fr)}.imp-row>.imp-ref{grid-column:1;grid-row:auto}}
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
  const loaded = load(project, ctx);
  const { log, list, j, runs, known } = loaded;
  return `<h1>Improvements</h1>${ctx.how('improvements')}
<p class="lead">What the harness tried, measured and suggested.</p>
${stableLink(`/p/${ctx.key}/improvements`)}
<div class="detail wide">${summaryRow(loaded)}${logSection(ctx, log, known)}<div class="imp-cards">${suggestionsCard(ctx, j, runs)}${lessonsCard(project, ctx, list)}</div>${retroSection(project, deps)}</div>`;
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
  id: 'improvements', label: 'Improvements', manual: 'improvements', keepOnSwitch: true, style: IMPROVEMENTS_STYLE,
  icon: '<svg class="icon improvements" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12.5 6 8.5l2.4 2.4 5.1-6"/><path d="M10 4.9h3.5v3.5"/></svg>',
  // DH-1738: the decision words and the next-check day are explained here, not in a legend on the page.
  help: '<strong>Improvements</strong> shows the optimisation log, run suggestions and lessons on open improvement tasks, read-only. '
    + 'Each experiment is a change tried to make delivery faster or cheaper. '
    + '<strong>Decision</strong>: keep means the measurements show it works, drop means it made things worse, and still measuring means the evidence is not clear yet. '
    + "<strong>Next check</strong> is the day the experiment is due for a re-test: twice the log's half-life after it was last confirmed. "
    + 'After that day it is overdue, to be measured again or archived. '
    + 'Everything here is recorded text shown as data; this view changes nothing and runs nothing.',
  route: async ({ project, parts, read }) => {
    if (parts[2] !== 'improvements') return null;
    const run = parts.length === 5 && parts[3] === 'run' && RUN_ID.test(parts[4]);
    if (parts.length !== 3 && !run) return null;
    if (project.error) return errorView(project, project.error);
    // A run's detail reads no ledger.
    if (run) return runView(project, parts[4], { read: await fromMemory(project, read, []) });
    const lists = [logArgs(project), allArgs(project), ...retroReads(project)];
    const listed = await fromMemory(project, read, lists);
    let shows = [];
    try { shows = openImprovements(listed(allArgs(project))?.tasks ?? []).slice(0, LESSONS_SHOWN).map((t) => ['show', t.id, ...pinned(project)]); } catch { /* the view names the list's problem */ }
    return improvementsView(project, { read: await fromMemory(project, read, [...lists, ...shows]) });
  },
};
