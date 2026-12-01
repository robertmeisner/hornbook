// DH-1232: the read-only Improvements view of hb ui. It shows the active optimisation log entries, the open improvement
// and intake tasks, and the suggestions and retrospective each recent run left, all as escaped data. It reads the
// project's verified task script at the page's pinned ledger revision, and from the project's runs.jsonl only the latest
// 50 rows and, inside a run's recorded artifacts folder, only suggestions/<node-id>.json, retrospective.json and
// provenance.json. It writes nothing, sends nothing and runs nothing a suggestion or retrospective names.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';
import { errorView } from './ui-backlog.mjs';
import { badge, card, chip, escapeHtml as esc, problems, stableLink, taskLink } from './ui-components.mjs';
import { fromMemory } from './ui-reads.mjs';

const MAX_ROWS = 50;
const MAX_FILE = 1 << 20;
const LABELS = ['improvement', 'intake'];
const ENDED = new Set(['DONE', 'CLOSED']);
const TASK_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NODE_FILE = /^[\w-]+\.json$/;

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
  const taskHref = (id) => `/p/${key}/task/${encodeURIComponent(id)}`;
  const link = (id) => (TASK_ID.test(String(id)) ? taskLink(project.key, id) : text(id));
  return { read, key, text, taskHref, link };
}

function evidenceLine(ctx, e, known) {
  const body = ctx.text(e?.text).replace(/\b[A-Za-z][A-Za-z0-9]*-\d+\b/g, (id) => (known.has(id) ? `<a class="task-link" href="${ctx.taskHref(id)}">${id}</a>` : id));
  return `<li><span class="when">${ctx.text(e?.date)}</span> <span class="who">${ctx.text(e?.actor)}</span> ${body}</li>`;
}

function logSection(ctx, log, known) {
  if (log.problem) return `<section class="entries"><h2>Optimisation log</h2>${problems([log.problem])}</section>`;
  const entries = log.value;
  const cards = entries.map((e) => `<li class="entry" id="${esc(`entry-${e.id}`)}"><div class="entry-head"><strong>${ctx.text(e.id)}</strong> ${chip(e.status)} ${chip(`weight ${typeof e.weight === 'number' ? e.weight.toFixed(3) : e.weight ?? ''}`)}${e.flagged ? ` ${chip('re-test or archive', 'stage-tag flag')}` : ''}</div>
<p class="entry-option">${ctx.text(e.option)}</p>
<dl class="facts"><dt>Effect</dt><dd>${ctx.text(e.effect)}</dd><dt>First seen</dt><dd>${ctx.text(e.firstSeen)}</dd><dt>Last confirmed</dt><dd>${ctx.text(e.lastConfirmed)}</dd><dt>Re-test flag</dt><dd>${e.flagged ? 'yes: re-test or archive' : 'no'}</dd></dl>
<ul class="evidence">${(Array.isArray(e.evidence) ? e.evidence : []).map((x) => evidenceLine(ctx, x, known)).join('')}</ul></li>`).join('');
  return `<section class="entries"><h2>Optimisation log ${badge(entries.length)}</h2>${cards ? `<ul class="card-list">${cards}</ul>` : '<p class="empty">No active entries.</p>'}</section>`;
}

function tasksSection(ctx, list) {
  if (list.problem) return `<section class="entries"><h2>Improvement and intake tasks</h2>${problems([list.problem])}</section>`;
  const open = list.value.filter((t) => !ENDED.has(t.stage) && (t.labels ?? []).some((l) => LABELS.includes(l)));
  const cards = open.map((t) => card({ head: ctx.link(t.id), titleHtml: ctx.text(t.title), tail: `${chip(t.stage)}${(t.labels ?? []).filter((l) => LABELS.includes(l)).map((l) => chip(l)).join('')}` })).join('');
  return `<section class="entries"><h2>Improvement and intake tasks ${badge(open.length)}</h2>${cards ? `<ul class="card-list">${cards}</ul>` : '<p class="empty">No open improvement or intake tasks.</p>'}
<p class="chat-note">A lesson is a dated line in a task's Implementation Notes; open the task to read it.</p></section>`;
}

function runsSection(ctx, j, runs) {
  if (j.problem) return `<section class="entries"><h2>Runs with suggestions or a retrospective</h2>${problems([j.problem])}</section>`;
  const listed = runs.filter((r) => r.left);
  const notes = [];
  if (j.unreadable) notes.push(`${j.unreadable} of the latest ${MAX_ROWS} journal rows cannot be read`);
  for (const r of runs.filter((x) => x.problems.length)) notes.push(`run ${r.id}: ${r.problems.join('; ')}`);
  const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
  const rows = listed.map((r) => card({
    head: `<a class="task-link" href="/p/${ctx.key}/improvements/run/${encodeURIComponent(r.id)}">${ctx.text(r.id)}</a>`,
    titleHtml: `${ctx.text(r.workflow ?? 'unknown workflow')} · ${ctx.text(r.verdict ?? 'no verdict')}${r.task ? ` · ${ctx.link(r.task)}` : ''}`,
    tail: `${r.problems.length ? chip(`${r.problems.length} unreadable`, 'stage-tag flag') : ''}${chip(plural(r.suggestions.length, 'suggestion'))}${r.retrospective ? chip(plural((r.retrospective.findings ?? []).length, 'finding')) : ''}`,
  })).join('');
  return `<section class="entries"><h2>Runs with suggestions or a retrospective ${badge(listed.length)}</h2>${problems(notes)}${rows ? `<ul class="card-list">${rows}</ul>` : '<p class="empty">None of the latest 50 journal rows names a run that left suggestions or a retrospective.</p>'}</section>`;
}

// One read of everything the view and the run detail share.
function load(project, ctx) {
  const log = attempt('the optimisation log cannot be read', () => {
    const out = ctx.read(logArgs(project));
    if (!Array.isArray(out?.entries)) throw new Error('it answered no entries list');
    return out.entries;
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

function improvementsView(project, deps) {
  const ctx = context(project, deps);
  const { log, list, j, runs, known } = load(project, ctx);
  return `<h1>Improvements</h1>
<p class="lead">What the harness tried, measured and suggested. Everything here is recorded text shown as data; this view changes nothing and runs nothing.</p>
${stableLink(`/p/${ctx.key}/improvements`)}
<div class="detail wide">${logSection(ctx, log, known)}${tasksSection(ctx, list)}${runsSection(ctx, j, runs)}</div>`;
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
  id: 'improvements', label: 'Improvements', keepOnSwitch: true,
  icon: '<svg class="icon improvements" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12.5 6 8.5l2.4 2.4 5.1-6"/><path d="M10 4.9h3.5v3.5"/></svg>',
  help: '<strong>Improvements</strong> shows the optimisation log, open improvement tasks and run suggestions, read-only.',
  route: async ({ project, parts, read }) => {
    if (parts[2] !== 'improvements') return null;
    const run = parts.length === 5 && parts[3] === 'run' && RUN_ID.test(parts[4]);
    if (parts.length !== 3 && !run) return null;
    if (project.error) return errorView(project, project.error);
    // A run's detail reads no ledger.
    if (run) return runView(project, parts[4], { read: await fromMemory(project, read, []) });
    return improvementsView(project, { read: await fromMemory(project, read, [logArgs(project), allArgs(project)]) });
  },
};
