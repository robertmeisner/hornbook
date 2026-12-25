// DH-1230: the read-only run detail of hb ui, under a run's page in the Workflows view (/p/<key>/workflows/run/<id>), and
// its artifact viewer (/p/<key>/workflows/run/<id>/artifact/<path>). It reads only the selected run's recorded sources: the
// artifacts folder the project's own run journal names (inside the page's Archon home or the Archon home that journal
// records for the run, and, where the workspace links its source, of this checkout), the run's Archon log beside it and
// the Claude sessions its run record names. Each path is checked against the run id, the run record and the session list
// before it is opened. Nothing is written, copied or sent, and every recorded value is rendered as escaped text.
import fs from 'node:fs';
import path from 'node:path';
import { archonBase } from './archon-home.mjs';
import { isInsideDir, sharedTranscriptReads } from './evidence.mjs';
import { readRunPool } from './metrics-pool.mjs';
import { claudeHookOutcome, claudeLoads, claudeSources, collectRunToolEvidence, normalizeArchonStep, readArchonLog, readClaudeStep, resolveStepBinding } from './metrics-tools.mjs';
import { checkoutOf } from './report.mjs';
import { ago, chip, dash, escapeHtml as esc, howLink, panel, table } from './ui-components.mjs';
import { duration } from './ui-numbers.mjs';
import { wasCut } from './ui-run-reason.mjs';
import { bareFileName } from './util.mjs';

export const DETAIL_LIMITS = { entries: 2000, text: 20000, files: 2000, fileBytes: 4 << 20, depth: 64 };
const object = (x) => x && typeof x === 'object' && !Array.isArray(x);
const label = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
const stampOf = (v) => { const ms = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(ms) ? ms : null; };

// ---- the run's recorded sources ----

const real = (p) => fs.realpathSync.native(p);

// The selected run's sources, or `refused` naming why none is read. `row` is the run's verdict row in the project's journal.
export function runSources(project, id, row, readRecord, env = process.env) {
  if (!row || typeof row.artifacts !== 'string') return { refused: 'the run journal names no artifacts folder for this run yet', absent: true };
  const recorded = path.resolve(project.dir, row.artifacts);
  let dir;
  try { dir = real(recorded); } catch (e) { return { refused: `its artifacts folder is ${e.code === 'ENOENT' ? 'missing' : 'unreadable'}`, absent: e.code === 'ENOENT' }; }
  if (path.basename(dir) !== id || path.basename(path.dirname(dir)) !== 'runs' || path.basename(path.dirname(path.dirname(dir))) !== 'artifacts') {
    return { refused: 'its artifacts folder is not this run\'s' };
  }
  // DH-2358: also the Archon home the run journal records for this run; only an absolute one, never the page's working folder.
  const home = typeof row.archonHome === 'string' && path.isAbsolute(row.archonHome) ? row.archonHome : null;
  const inside = [env, ...(home ? [{ ARCHON_HOME: home }] : [])].some((e) => {
    try { return isInsideDir(dir, real(archonBase(e))); } catch { return false; } // no such Archon home
  });
  if (!inside) return { refused: `its artifacts folder is outside this page's Archon home${home ? ' and the Archon home the run journal records for it' : ''}` };
  const source = path.join(path.dirname(path.dirname(path.dirname(dir))), 'source');
  let linked = null;
  try { linked = real(source); } catch { /* a workspace without a source link is proved by the journal alone */ }
  if (linked) {
    let checkout = null;
    try { checkout = real(checkoutOf(project.dir)); } catch { /* compared as unreadable */ }
    if (linked !== checkout) return { refused: 'its Archon workspace belongs to another checkout' };
  }
  const found = readRecord(row.artifacts);
  const record = object(found.record) ? found.record : null;
  if (record && typeof record.run === 'string' && record.run !== id) return { refused: 'its run record names another run' };
  return { dir, recorded, record, recordStatus: found.status, claudeConfig: object(row.claudeConfig) ? row.claudeConfig : null };
}

// ---- DH-1739: why a run stopped and what to do next, from its own records ----

const texts = (xs) => xs.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
// DH-2932: a long list scrolls in its own box, which says so while more of it is below (DETAIL_STYLE).
export const whyBox = (lines) => `<div class="why-scroll"><ul class="why-list">${lines}</ul></div>`;
const whyList = (xs, html = esc) => (xs.length ? whyBox(xs.map((x) => `<li>${html(x)}</li>`).join('')) : null);
// DH-2932: a run's words as HTML in which the picture of a silent check (stoodStillSeen) is a link, when it is a file of the
// run's own folder that the page can show; elsewhere its path stays text. `href`: a file of that folder to its address;
// `full`: the whole message, by which a sentence that keeps only the file's name finds its path.
const PICTURE = /(\bpicture )(\S.*?\.quiet\.txt)/;
export function pictureLinks(sources, href, full = '') {
  let files;
  const relOf = (file) => [sources?.dir, sources?.recorded].filter((dir) => dir && path.isAbsolute(file)).map((dir) => path.relative(dir, file).split(path.sep))
    .filter((parts) => parts.every(bareFileName)).map((parts) => parts.join('/')).find((rel) => {
      const listed = (files ??= listArtifacts(sources.dir).files).get(rel);
      return listed && !listed.problem;
    });
  const paths = full.split(PICTURE).filter((_, i) => i % 3 === 2);
  return (text) => text.split(PICTURE).map((part, i) => {
    const rel = i % 3 === 2 && relOf(paths.find((file) => path.basename(file) === part) ?? part);
    return rel ? `<a href="${esc(href(rel))}">${esc(part)}</a>` : esc(part);
  }).join('');
}
// Each hb command in a sentence as code: its words up to a comma, a semicolon or a joining word.
const COMMAND = /(\bhb [a-z][\w-]*(?: (?!(?:for|to|then|and|or|with|before|after|if|once)\b)[^\s,;]*[^\s,;.])*)/;
const commandText = (s) => s.split(COMMAND).map((part, i) => (i % 2 ? `<code>${esc(part)}</code>` : esc(part))).join('');

function readDiagnostic(dir) {
  const file = path.join(dir, 'implement-diagnostic.json');
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > DETAIL_LIMITS.fileBytes) return null;
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return object(v) ? v : null;
  } catch { return null; }
}

// The diagnostic's message is its rule, then its `run:`, `coordinator:` and `verify:` items, joined by `; `.
function diagnosticParts(d) {
  const clauses = (typeof d.message === 'string' ? d.message : '').split(/;\s+/);
  const at = clauses.findIndex((c) => /^(run|coordinator|verify):/i.test(c));
  return { head: at < 0 ? clauses : clauses.slice(0, at), items: at < 0 ? [] : clauses.slice(at) };
}

// The failing check and tests a node:test report in the message names, else the coordinator items, else the cause that
// kept the checks from starting, else the message's own items or rule.
function diagnosticWhy(d, html) {
  const message = typeof d.message === 'string' ? d.message : '';
  const tests = [...message.matchAll(/^test at (.+?):(\d+):\d+\r?\n✖ (.+?)(?: \([\d.]+m?s\))?\r?$/gm)];
  if (tests.length) {
    const check = /^FAIL (.+)$/m.exec(message)?.[1];
    return `<p>${check ? `Check <code>${esc(check)}</code> failed` : 'A check failed'}: ${tests.length} failing test${tests.length === 1 ? '' : 's'}</p>
${whyBox(tests.map((m) => `<li><code>${esc(`${m[1]}:${m[2]}`)}</code> ${esc(m[3])}</li>`).join(''))}`;
  }
  const items = Array.isArray(d.coordinatorItems) ? texts(d.coordinatorItems) : [];
  if (items.length) return whyList(items, html);
  if (label(d.cannotStart)) return whyList([`the checks could not start: ${d.cannotStart}`], html);
  const { head, items: rest } = diagnosticParts(d);
  return whyList(texts(rest.length ? rest : head), html);
}

// A stopped or paused run's `why` (HTML, or null when nothing names it): the whole of what its records say, folded below the
// page's one sentence (DH-2878), and `next` (the first clause of its records that names an hb command, as HTML, or null).
// DH-2897: advice at the end of an error hb cut ends after its last whole part. `nodeReason` is the failed or stopped step's own line, read from the step graph; `messages` those of runReason
// (src/ui-run-reason.mjs); `html` turns a line into HTML (pictureLinks).
export function runStop(sources, nodeReason = null, messages = [], html = esc) {
  const record = object(sources?.record) ? sources.record : {};
  const found = sources?.dir ? readDiagnostic(sources.dir) : null;
  const diagnostic = found && found.ok !== true ? found : null;
  const problems = Array.isArray(record.problems) ? texts(record.problems) : [];
  const outside = label(record.stopped) || label(record.cause);
  const why = (!outside && diagnostic && diagnosticWhy(diagnostic, html))
    || whyList([!outside && nodeReason, ...messages.filter((m) => outside || !nodeReason?.includes(m))].filter(Boolean), html);
  const clauses = texts([record.nextAction, ...(diagnostic ? diagnosticParts(diagnostic).head : []), nodeReason, ...problems.map((p) => p.split('\n')[0])])
    .flatMap((t) => t.split(/;\s+|\n/)).map((c) => c.trim());
  // The step graph keeps 1,000 characters of a reason, after the step's state and name.
  const errors = [...Object.values(object(record.nodeErrors) ? record.nodeErrors : {}).filter(wasCut), ...(nodeReason?.length > 1000 ? [nodeReason] : [])];
  const isCut = (c) => errors.some((e) => e.trimEnd().endsWith(c));
  const next = clauses.find((c) => COMMAND.test(c) && !isCut(c))
    ?? clauses.filter(isCut).map((c) => c.slice(0, Math.max(0, c.lastIndexOf(',')))).find((c) => COMMAND.test(c));
  return { why, next: next ? commandText(/^hb /.test(next) ? next : next.charAt(0).toUpperCase() + next.slice(1)) : null };
}

// ---- the log: Archon log rows and each Claude step's own transcript, as entries in time order ----

const blocksOf = (row) => (Array.isArray(row?.message?.content) ? row.message.content : []);
const clip = (s) => { const t = String(s ?? ''); return t.length > DETAIL_LIMITS.text ? `${t.slice(0, DETAIL_LIMITS.text)}\n… cut at ${DETAIL_LIMITS.text} characters` : t; };
const json = (v) => { try { return JSON.stringify(v, null, 2) ?? ''; } catch { return ''; } };
const resultText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (typeof b?.text === 'string' ? b.text : `[${b?.type ?? 'block'}]`)).join('\n') : json(c));
const settle = (entry, at, failed, output) => {
  entry.terminal = true;
  entry.failed = failed;
  if (output !== undefined) entry.output = clip(output);
  if (entry.at !== null && at !== null && at >= entry.at) entry.durationMs = at - entry.at;
};

// Archon log rows. A Claude step whose transcript is read is shown from it, so its provider events here are left out.
export function archonEntries(rows, record, fromTranscript = new Set()) {
  const out = [];
  const open = new Map();
  const chunk = new Map();
  for (const r of rows) {
    const step = object(r) ? normalizeArchonStep(r.step, record) : null;
    if (!step) continue;
    const at = stampOf(r.ts ?? r.observedAt);
    if (['node_start', 'node_complete', 'node_error'].includes(r.type)) {
      chunk.delete(step);
      out.push({ at, step, source: 'archon', kind: r.type.slice(5), text: r.type === 'node_error' ? clip(r.error ?? '') : '' });
      continue;
    }
    if (r.type === 'exec_output') {
      out.push({ at, step, source: 'archon', kind: 'output', text: Number.isInteger(r.exit_code) ? `exit ${r.exit_code}` : 'no exit code', output: clip(r.stdout_tail ?? ''), failed: Number.isInteger(r.exit_code) && r.exit_code !== 0 });
      continue;
    }
    if (r.type !== 'provider_event' || !object(r.event) || fromTranscript.has(step)) continue;
    const ev = r.event;
    if (ev.type === 'agent_message_chunk' || ev.type === 'agent_thought_chunk') {
      const kind = ev.type === 'agent_message_chunk' ? 'message' : 'thought';
      const last = chunk.get(step);
      if (last?.kind === kind) last.text += String(ev.text ?? '');
      else { const e = { at, step, source: 'archon', kind, text: String(ev.text ?? '') }; out.push(e); chunk.set(step, e); }
      continue;
    }
    const key = (x) => `${step}\0${r.attemptId ?? ''}\0${x}`;
    if (ev.type === 'subtask' && label(ev.taskId)) {
      const command = ev.taskType === 'command_execution' || ev.taskType === 'local_bash';
      const known = open.get(key(ev.taskId));
      if (!known) {
        chunk.delete(step);
        const e = command ? { at, step, source: 'archon', kind: 'tool', tool: 'command', command: String(ev.description ?? '') } : { at, step, source: 'archon', kind: 'subtask', text: String(ev.description ?? '') };
        out.push(e);
        open.set(key(ev.taskId), e);
      } else if (known.kind === 'tool' && !known.terminal && (ev.status === 'completed' || ev.status === 'failed')) settle(known, at, ev.status === 'failed', ev.summary ?? ev.output);
      continue;
    }
    if (ev.type === 'tool_call' && label(ev.toolCallId) && !open.has(key(ev.toolCallId))) {
      chunk.delete(step);
      const name = String(ev.name ?? 'tool');
      const e = { at, step, source: 'archon', kind: 'tool', tool: name, command: name === 'Bash' ? String(ev.rawInput?.command ?? '') : null, input: clip(json(ev.rawInput)) };
      out.push(e);
      open.set(key(ev.toolCallId), e);
      continue;
    }
    if (ev.type === 'tool_call_update' && label(ev.toolCallId)) {
      const e = open.get(key(ev.toolCallId));
      if (e && !e.terminal && (ev.status === 'completed' || ev.status === 'failed')) settle(e, at, ev.status === 'failed', ev.output ?? '');
      continue;
    }
    if (ev.type === 'hook' && label(ev.hookId)) {
      let e = open.get(key(`hook:${ev.hookId}`));
      if (!e) {
        chunk.delete(step);
        e = { at, step, source: 'archon', kind: 'hook', component: String(ev.hookName ?? ev.command ?? 'hook'), hookEvent: label(ev.hookEvent), outcome: 'started' };
        out.push(e);
        open.set(key(`hook:${ev.hookId}`), e);
      }
      if (ev.status === 'succeeded' || ev.status === 'failed') e.outcome = `${ev.status}${Number.isInteger(ev.exitCode) ? `, exit ${ev.exitCode}` : ''}`;
    }
  }
  return out;
}

// One Claude step's own transcript rows: its messages, tool calls (outputs attached), hooks with their outcome and the
// skills and plugins it loaded.
export function claudeEntries(step, rows) {
  const out = [];
  const calls = new Map();
  for (const row of rows) for (const b of blocksOf(row)) if (b?.type === 'tool_use' && label(b.id) && !calls.has(b.id)) calls.set(b.id, { bashCommand: b.name === 'Bash' ? String(b.input?.command ?? '') : null });
  const tools = new Map();
  const hooks = new Set();
  for (const row of rows) {
    if (!object(row)) continue;
    const at = stampOf(row.timestamp);
    const { skills, plugins } = claudeLoads(row);
    if (skills.length || plugins.length) out.push({ at, step, source: 'claude', kind: 'loaded', skills, plugins });
    const hook = claudeHookOutcome(row, calls);
    if (hook) {
      if (label(row.uuid) && hooks.has(row.uuid)) continue;
      hooks.add(row.uuid);
      const outcome = hook.blocked ? 'blocked' : hook.rewrote ? 'rewrote' : hook.failed ? 'failed' : hook.allowed ? 'allowed' : 'ran';
      out.push({ at, step, source: 'claude', kind: 'hook', component: hook.component, plugin: hook.plugin, hookEvent: hook.hookEvent, hookName: hook.hookName, outcome, reason: hook.reasonText, blockReason: hook.blockReason, rewritten: hook.updatedCommand });
      continue;
    }
    if (row.type === 'user' && typeof row.message?.content === 'string') out.push({ at, step, source: 'claude', kind: 'prompt', text: clip(row.message.content) });
    for (const b of blocksOf(row)) {
      if (row.type === 'assistant' && b?.type === 'text' && label(b.text)) out.push({ at, step, source: 'claude', kind: 'message', text: b.text });
      else if (row.type === 'assistant' && b?.type === 'thinking' && label(b.thinking)) out.push({ at, step, source: 'claude', kind: 'thought', text: b.thinking });
      else if (b?.type === 'tool_use' && label(b.id) && !tools.has(b.id)) {
        const name = String(b.name ?? 'tool');
        const e = { at, step, source: 'claude', kind: 'tool', tool: name, command: name === 'Bash' ? String(b.input?.command ?? '') : null, skill: name === 'Skill' ? label(b.input?.skill) : null, input: clip(json(b.input)) };
        out.push(e);
        tools.set(b.id, e);
      } else if (b?.type === 'tool_result' && tools.has(b.tool_use_id) && !tools.get(b.tool_use_id).terminal) settle(tools.get(b.tool_use_id), at, b.is_error === true, resultText(b.content));
    }
  }
  return out;
}

// ---- reading one run ----

const coverage = (status) => (status === 'complete' ? 'complete' : status === 'partial' ? 'partial' : 'unavailable');

// The run's transcripts are read once for all its readers.
export const readDetail = (sources, id) => sharedTranscriptReads(() => readRunDetail(sources, id));

function readRunDetail(sources, id) {
  const { dir, record } = sources;
  const bindings = object(record?.bindings) ? record.bindings : {};
  const reported = object(record?.steps) ? record.steps : {};
  const log = readArchonLog(dir, id, label(record?.workflow), label(record?.workingPath));
  const claude = claudeSources(record, sources.claudeConfig);
  const steps = [...new Set([...Object.keys(reported), ...Object.keys(bindings)])];
  const reads = [];
  const entries = [];
  for (const step of steps) {
    if (resolveStepBinding(step, record).provider !== 'claude') continue;
    const read = readClaudeStep(step, record, claude);
    if (read.status === 'not-run') continue;
    reads.push({ source: `${step} transcript`, status: read.status, coverage: read.coverage, skipped: read.skippedLines, missing: read.missingSessions });
    if (read.coverage !== 'unavailable') entries.push(...claudeEntries(step, read.rows));
  }
  const fromTranscript = new Set(reads.filter((r) => r.coverage !== 'unavailable').map((r) => r.source.replace(/ transcript$/, '')));
  entries.push(...archonEntries(log.rows, record, fromTranscript));
  // A stable sort keeps each source's own order among rows with the same or no time.
  entries.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const evidence = collectRunToolEvidence({ run: id, workflow: label(record?.workflow), task: null, artifacts: dir, record, claudeConfig: sources.claudeConfig });
  for (const step of entries.map((e) => e.step)) if (!steps.includes(step)) steps.push(step);
  return {
    steps, bindings, reported, entries, evidence: new Map(evidence.steps.filter((s) => s.step).map((s) => [s.step, s])),
    reads: [{ source: 'Archon log', status: log.status, coverage: coverage(log.status), skipped: log.skipped, missing: 0 }, ...reads],
    usage: object(record?.stepUsage) ? record.stepUsage : {},
    // DH-2143: each AI step's pool wait, start and first-request cache figures, numbers only.
    pool: readRunPool({ artifacts: dir, record, claudeConfig: sources.claudeConfig }).steps,
  };
}

// ---- artifacts ----

export function listArtifacts(dir) {
  const files = new Map();
  let cut = false;
  const walk = (rel) => {
    let items;
    try { items = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { files.set(rel || '.', { rel: rel || '.', problem: 'unreadable folder' }); return; }
    for (const d of items.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (files.size >= DETAIL_LIMITS.files) { cut = true; return; }
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(r);
      else if (d.isFile()) {
        try { const st = fs.statSync(path.join(dir, r)); files.set(r, { rel: r, size: st.size, mtime: st.mtime.toISOString() }); } catch { files.set(r, { rel: r, problem: 'unreadable' }); }
      } else files.set(r, { rel: r, problem: d.isSymbolicLink() ? 'a link, not opened' : 'not a regular file' });
    }
  };
  walk('');
  return { files, cut };
}

// The artifact paths each step's tool calls (inputs and command lines) or step record name, first step wins.
export function namedArtifacts(detail, sources) {
  // Scan native and JSON-escaped separators without changing the displayed tool input.
  const slashes = (text) => text.replaceAll('\\', '/');
  const prefixes = [...new Set([sources.dir, sources.recorded].map(slashes))].map((p) => `${p}/`).concat(['$ARTIFACTS_DIR/', '${ARTIFACTS_DIR}/']);
  const named = new Map();
  const scan = (step, value, encoded = false) => {
    // Tool input may be clipped mid-JSON, so decode complete escapes individually.
    const decoded = encoded ? value.replace(/\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/g, escape => JSON.parse(`"${escape}"`)) : value;
    const text = slashes(decoded);
    for (const prefix of prefixes) {
      let at = text.indexOf(prefix);
      while (at >= 0) {
        const rel = text.slice(at + prefix.length).match(/^[^\s'"`;|&<>(){}\\,]+/)?.[0]?.replace(/[.:]+$/, '');
        const boundary = !at || /[\s'"`=;|&<>(){},]/.test(text[at - 1]);
        if (boundary && rel && rel.split('/').every(bareFileName) && !named.has(rel)) named.set(rel, step);
        at = text.indexOf(prefix, at + prefix.length);
      }
    }
  };
  for (const e of detail.entries) if (e.kind === 'tool') {
    if (e.command) scan(e.step, e.command);
    if (e.input) scan(e.step, e.input, true);
  }
  for (const [step, s] of Object.entries(detail.reported)) scan(step, json(s), true);
  return named;
}

// ---- rendering ----

const size = (n) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
// DH-1836: the shared duration form, a fast call 'under 1 s'.
const took = (ms) => duration(ms) ?? 'not measured';
// A log row keeps its time of day (rows of one run sit minutes apart), with the full time on hover.
const clock = (at) => (at === null ? 'no time' : `<span title="${new Date(at).toISOString()}">${new Date(at).toISOString().slice(11, 19)}</span>`);
const runBase = (project, id) => `/p/${encodeURIComponent(project.key)}/workflows/run/${encodeURIComponent(id)}`;
export const artifactHref = (project, id, rel) => `${runBase(project, id)}/artifact/${rel.split('/').map(encodeURIComponent).join('/')}`;

// One value per cell: the bound one, or what the step holds when nothing is bound. Both show only when they differ.
function pair(bound, said, extra = '') {
  if (bound && said && bound !== said) return `<span class="pair">bound ${esc(bound)}${extra}</span><span class="pair">reported ${esc(said)}</span> ${chip('differs', 'chip differs')}`;
  const value = bound ?? said;
  return value ? `${esc(value)}${extra}` : dash('the run record holds no value');
}

function modelCell(b, s) {
  const requested = label(b?.requestedModel), resolved = label(b?.resolvedModel);
  const extra = resolved && requested && resolved !== requested ? ` <span class="muted">(${esc(resolved)})</span>` : '';
  return pair(requested ?? resolved, label(s?.model), extra);
}

const sumOf = (xs) => xs.reduce((a, b) => a + b, 0);
function toolCell(ev, usage) {
  if (!ev) return 'no tool evidence';
  if (ev.sourceCoverage === 'unavailable') return `unavailable (${esc(ev.sourceStatus)})`;
  const recorded = Number.isInteger(usage?.toolCalls) ? usage.toolCalls : null;
  const count = ev.calls.length;
  const note = recorded !== null && recorded !== count ? ` <span class="pair">recorded ${recorded}</span> ${chip(`differs by ${Math.abs(recorded - count)}`, 'chip differs')}` : '';
  return `${count}${ev.sourceCoverage === 'partial' ? ' <span class="muted">partial</span>' : ''}${note}`;
}

// DH-2743: a number cell carries its column's name, which stands before the number where the header row is hidden.
const num = (name, html) => `<td class="num" data-label="${esc(name)}">${html}</td>`;

function stepsTable(detail, stepLink) {
  const noTools = dash('this step has no tool evidence that could be read');
  const rows = detail.steps.filter((s) => detail.bindings[s] || detail.reported[s]?.provider || detail.evidence.has(s)).map((s) => {
    const b = detail.bindings[s], r = detail.reported[s], ev = detail.evidence.get(s);
    const ok = ev && ev.sourceCoverage !== 'unavailable';
    return `<tr data-step="${esc(s)}"><td>${stepLink(s)}</td><td>${pair(label(b?.provider), label(r?.provider))}</td><td>${modelCell(b, r)}</td><td>${pair(label(b?.effort), label(r?.effort))}</td><td data-label="Instruction">${label(b?.instruction) ? esc(b.instruction) : dash('the run record does not say which text this step got')}</td>
${num('Tool calls', toolCell(ev, detail.usage[s]))}${num('Failed', ok ? ev.calls.filter((c) => c.failed).length : noTools)}${num('Tool time', ok ? esc(took(sumOf(ev.calls.filter((c) => c.durationMs !== null).map((c) => c.durationMs)))) : noTools)}</tr>`;
  }).join('');
  return rows ? table('detail-steps', ['Step', 'Provider', 'Model', 'Effort', 'Instruction', 'Tool calls', 'Failed', 'Tool time'], rows) : '<p class="muted">The run record names no model step.</p>';
}

function totals(detail) {
  const evs = [...detail.evidence.values()];
  const read = evs.filter((e) => e.sourceCoverage !== 'unavailable');
  const calls = read.flatMap((e) => e.calls);
  const gaps = evs.filter((e) => e.sourceCoverage !== 'complete').map((e) => `${e.step} ${e.sourceCoverage}`);
  const unmeasured = calls.filter((c) => c.durationMs === null).length;
  return `<p class="totals">Run: ${calls.length} tool calls · ${calls.filter((c) => c.failed).length} failed · ${esc(took(sumOf(calls.filter((c) => c.durationMs !== null).map((c) => c.durationMs))))}${unmeasured ? ` · ${unmeasured} not measured` : ''}${gaps.length ? ` · <span class="unavailable-inline">not counted: ${esc(gaps.join(', '))}</span>` : ''}</p>`;
}

function toolRows(ev) {
  if (!ev) return '<p class="muted">hb metrics extracts no tools for this step.</p>';
  if (ev.sourceCoverage === 'unavailable') return `<p class="unavailable">Tools unavailable: the ${ev.sourceKind === 'claude-transcript' ? 'transcript' : 'Archon log'} is ${esc(ev.sourceStatus)}.</p>`;
  const by = new Map();
  for (const c of ev.calls) {
    const t = by.get(c.tool) ?? { calls: 0, failed: 0, ms: 0, unmeasured: 0 };
    t.calls++; if (c.failed) t.failed++;
    if (c.durationMs === null) t.unmeasured++; else t.ms += c.durationMs;
    by.set(c.tool, t);
  }
  const rows = [...by].map(([tool, t]) => `<tr data-tool="${esc(tool)}"><td>${esc(tool)}</td>${num('Calls', t.calls)}${num('Failed', t.failed)}${num('Time', t.calls > t.unmeasured ? esc(took(t.ms)) : dash('no call of this tool was timed'))}${num('Unmeasured', t.unmeasured ? `${t.unmeasured} not measured` : dash('every call of this tool was timed'))}</tr>`).join('');
  return rows ? table('detail-tools', ['Tool', 'Calls', 'Failed', 'Time', 'Unmeasured'], rows) : '<p class="muted">No tool calls.</p>';
}

function componentRows(ev) {
  if (!ev || ev.sourceCoverage === 'unavailable') return '';
  const archon = ev.sourceKind === 'archon-log';
  const rows = ev.components.map((c) => {
    const noHook = dash('only a hook allows, blocks or rewrites');
    const blocked = c.kind !== 'hook' ? noHook : archon ? 'unavailable' : c.blocks ? `${c.blocks} (${esc(c.blockReason ?? 'other')})` : '0';
    const rewrote = c.kind !== 'hook' ? noHook : archon ? 'unavailable' : String(c.rewrites);
    return `<tr data-component="${esc(c.component)}" data-kind="${esc(c.kind)}"><td>${esc(c.component)}</td><td>${esc(c.kind)}</td>${num('Fired / used', c.firings ?? c.uses ?? 0)}${num('Allowed', c.kind === 'hook' ? c.allowances : noHook)}${num('Blocked', blocked)}${num('Rewrote', rewrote)}${num('Failed', c.failures)}</tr>`;
  }).join('');
  const skills = ev.loadedSkills ?? [];
  const plugins = ev.loadedPlugins ?? [];
  const loads = archon ? '<p class="muted">Loaded skills and plugins: unavailable in the Archon log. Block reasons and rewrites: unavailable, the Archon log records only the hook name, event, status and exit code.</p>'
    : `<p class="loaded">Skills loaded: ${skills.length ? skills.map((s) => chip(s, 'chip skill')).join(' ') : (ev.componentLoadCoverage?.skills === 'unavailable' ? dash('the transcript does not record loaded skills') : '<span class="muted">none</span>')}</p><p class="loaded">Plugins loaded: ${plugins.length ? plugins.map((s) => chip(s, 'chip plugin')).join(' ') : (ev.componentLoadCoverage?.plugins === 'unavailable' ? dash('the transcript does not record loaded plugins') : '<span class="muted">none</span>')}</p>`;
  return `${rows ? table('detail-components', ['Component', 'Kind', 'Fired / used', 'Allowed', 'Blocked', 'Rewrote', 'Failed'], rows) : ''}${loads}`;
}

// DH-1739: a tool call is one line, its first, and opens to its full text.
const callText = (e) => e.command ?? (e.skill ? `Skill ${e.skill}` : e.tool);
const callHead = (e) => {
  const [first, ...rest] = callText(e).split('\n');
  return `<code>${esc(first)}</code>${rest.length ? ` <span class="muted">+${rest.length} line${rest.length === 1 ? '' : 's'}</span>` : ''}`;
};
const callState = (e) => `<span class="muted">${e.terminal ? (e.failed ? 'failed' : 'ok') : 'no result'} · ${esc(took(e.durationMs))}</span>`;
// A line never wraps, so a call a narrow screen cuts short still opens to its full text.
const callLine = (e) => `<li data-call="${esc(e.tool)}"${e.failed ? ' class="failed"' : ''}><details><summary>${callHead(e)} ${callState(e)}</summary><pre>${esc(callText(e))}</pre></details></li>`;
// A command longer than a phone line, or over several lines, repeats in full inside its log entry.
const LONG_CALL = 40;

// DH-2143: an AI step's wait for a pool place, whether it started fresh, continued or was carried from another run (DH-2266), and the
// cache read and write of each fresh session's first request.
const figure = (v) => (typeof v === 'number' ? many(v) : esc(v));
function startFacts(p) {
  if (!p) return '';
  const wait = p.waitMs === null ? 'not pooled' : `pool wait ${esc(took(p.waitMs))}${p.places > 1 ? ` over ${p.places} places` : ''}`;
  const start = p.origin === 'fresh' ? 'fresh' : p.origin === 'resumed' ? 'continued' : p.origin === 'carried' ? 'carried from another run' : 'unknown';
  const first = p.sessions.map((x) => `<span data-fact="first-request">first request${p.sessions.length > 1 ? ` <code>${esc(x.id.slice(0, 8))}</code>` : ''}: cache read ${figure(x.read)}, cache write ${figure(x.write)}</span>`);
  return `<p class="step-facts"><span data-fact="wait">${wait}</span> · <span data-fact="start">${start}</span>${first.map((f) => ` · ${f}`).join('')}</p>`;
}

function stepSections(project, id, detail, attached, steps) {
  return detail.steps.map((s) => {
    const ev = detail.evidence.get(s);
    const own = detail.entries.filter((e) => e.step === s);
    const calls = own.filter((e) => e.kind === 'tool');
    const files = attached.filter(([, step]) => step === s);
    const facts = startFacts(detail.pool?.[s]);
    if (!ev && !calls.length && !files.length && !facts) return '';
    steps.add(s);
    const source = ev ? `${ev.sourceKind === 'claude-transcript' ? 'Claude transcript' : 'Archon log'}, ${ev.sourceCoverage}${ev.skippedLines ? `, ${ev.skippedLines} unreadable lines` : ''}${ev.missingSessions ? `, ${ev.missingSessions} sessions missing` : ''}` : 'no tool evidence';
    return `<details class="step-detail" id="step-${esc(s)}" data-step="${esc(s)}"><summary>${esc(s)} <span class="muted">${esc(source)}</span></summary>
${facts}${toolRows(ev)}${calls.length ? `<ol class="calls">${calls.map(callLine).join('')}</ol>` : ''}${componentRows(ev)}
${files.length ? `<p class="attached">Artifacts: ${files.map(([rel]) => `<a href="${esc(artifactHref(project, id, rel))}">${esc(rel)}</a>`).join(' ')}</p>` : ''}</details>`;
  }).join('');
}

const entryText = (e) => [e.text, e.command, e.tool, e.input, e.output, e.component, e.reason, ...(e.skills ?? []), ...(e.plugins ?? [])].filter(Boolean).join('\n');

function entryBody(e) {
  switch (e.kind) {
    case 'message': return `<p class="msg">${esc(clip(e.text))}</p>`;
    case 'thought': return `<p class="thought">${esc(clip(e.text))}</p>`;
    case 'prompt': return `<details><summary>prompt</summary><pre>${esc(e.text)}</pre></details>`;
    case 'tool': return `<details class="tool"><summary>${callHead(e)} ${callState(e)}</summary>${e.input || e.command?.includes('\n') || e.command?.length > LONG_CALL ? `<pre class="input">${esc(e.input ?? e.command)}</pre>` : ''}<pre class="output">${esc(e.output ?? 'no output recorded')}</pre></details>`;
    case 'hook': return e.source === 'claude'
      ? `<p class="hook">hook ${esc(e.component)}${e.hookName ? ` <span class="muted">${esc(e.hookName)}</span>` : ''}: <strong class="o-${esc(e.outcome)}">${esc(e.outcome)}</strong>${e.reason ? ` · ${esc(e.reason)}` : ''}${e.rewritten ? ` · <code>${esc(e.rewritten)}</code>` : ''}</p>`
      : `<p class="hook">hook ${esc(e.component)}: ${esc(e.outcome)} <span class="muted">(block reason and rewrite unavailable in the Archon log)</span></p>`;
    case 'loaded': return `<p class="loaded">loaded ${[...e.skills.map((s) => chip(s, 'chip skill')), ...e.plugins.map((p) => chip(p, 'chip plugin'))].join(' ')}</p>`;
    case 'output': return `<details${e.failed ? ' class="failed"' : ''}><summary>${esc(e.text)}</summary><pre class="output">${esc(e.output || 'no output recorded')}</pre></details>`;
    case 'subtask': return `<p class="msg">subtask: ${esc(clip(e.text))}</p>`;
    default: return `<p class="muted">${esc(e.kind === 'start' ? 'started' : e.kind === 'complete' ? 'completed' : `error ${e.text}`)}</p>`;
  }
}

// DH-1473: the entries sit in a fold that is closed unless a search or the full log was asked for. Folded it holds the
// newest FOLDED entries; the full log the newest DETAIL_LIMITS.entries, and it names the earlier ones it leaves out.
const FOLDED = 200;
const many = (n) => n.toLocaleString('en-US');
// DH-2878: a step's name leaves only the lines of that step (`only`); the search and the full log keep it.
function logSection(detail, q, full, only) {
  const needle = q.toLowerCase(), picked = Boolean(needle || only);
  const hits = detail.entries.filter((e) => (!only || e.step === only) && (!needle || entryText(e).toLowerCase().includes(needle)));
  const shown = hits.slice(-(full ? DETAIL_LIMITS.entries : FOLDED));
  const count = picked ? `${many(hits.length)} of ${many(detail.entries.length)} entries ${only ? `are of ${only}${needle ? ' and match' : ''}` : 'match'}` : `${many(detail.entries.length)} entries`;
  const left = hits.length - shown.length;
  const link = (step, whole = full) => { const query = new URLSearchParams({ ...(needle && { q }), ...(step && { logstep: step }), ...(whole && { log: 'full' }) }).toString(); return esc(`?${query}#log`); };
  const cut = !left ? '' : full ? `<p class="muted">The newest ${many(shown.length)} entries are shown; the earlier ${many(left)} entries are not shown.</p>`
    : `<p class="muted">The newest ${many(shown.length)} entries are shown. <a href="${link(only, true)}">Show the full log</a></p>`;
  const sources = detail.reads.map((r) => `<li class="${r.coverage === 'complete' ? 'ok' : 'unavailable'}">${esc(r.source)}: ${esc(r.status)}${r.skipped ? `, ${r.skipped} unreadable lines` : ''}${r.missing ? `, ${r.missing} sessions missing` : ''}</li>`).join('');
  return panel('Log', `<ul class="sources">${sources}</ul>
<form class="search" method="get" action="#log"><input type="search" name="q" value="${esc(q)}" placeholder="Search the log" aria-label="Search the log">${only ? `<input type="hidden" name="logstep" value="${esc(only)}">` : ''}<button type="submit">Search</button></form>
${only || shown.length ? `<p class="log-links">${only ? `<a href="${link(null)}">All steps</a>` : ''}${shown.length ? '<a href="#log-end">Go to the end</a>' : ''}</p>` : ''}
<details class="log-fold"${picked || full ? ' open' : ''}><summary>${esc(count)}</summary>${cut}<ol class="log">${shown.map((e) => `<li class="e e-${esc(e.kind)}" data-step="${esc(e.step)}" data-kind="${esc(e.kind)}"><time>${clock(e.at)}</time><a class="e-step" href="${link(e.step)}" title="Only the lines of this step">${esc(e.step)}</a><div class="e-body">${entryBody(e)}</div></li>`).join('')}</ol><p class="log-end muted" id="log-end">End of the log</p></details>`, 'run-detail', { id: 'log' });
}

// DH-1473: the files sit in a closed fold. DH-2878: reviews lead, then checks, then transcript and summary files, then the
// rest, and the engine's own `.archon/` files come last, each group in name order.
const RANKS = [/^reviews\//, /^(?:check-|checks\b|quick-checks|test-results)[^/]*$/, /(?:transcript|summary)[^/]*$/i];
const rank = (f) => { const i = f.rel.startsWith('.archon/') ? RANKS.length + 1 : RANKS.findIndex((r) => r.test(f.rel)); return i < 0 ? RANKS.length : i; };
function artifactsSection(project, id, listing, named, now, stepLink) {
  const rows = [...listing.files.values()].sort((a, b) => rank(a) - rank(b)).map((f) => {
    const step = named.get(f.rel);
    return `<tr data-file="${esc(f.rel)}"><td>${f.problem ? esc(f.rel) : `<a href="${esc(artifactHref(project, id, f.rel))}">${esc(f.rel)}</a>`}</td><td class="num">${f.problem ? esc(f.problem) : esc(size(f.size))}</td><td>${f.problem ? '' : ago(f.mtime, now, 'Modified')}</td><td>${step ? stepLink(step) : '<span class="muted">unattached</span>'}</td></tr>`;
  });
  for (const [rel, step] of named) if (!listing.files.has(rel)) rows.push(`<tr data-file="${esc(rel)}" class="missing"><td>${esc(rel)}</td><td class="num">missing</td><td></td><td>${stepLink(step)}</td></tr>`);
  const list = rows.length ? `<details class="artifacts-fold"><summary>${many(rows.length)} file${rows.length === 1 ? '' : 's'}</summary>${table('detail-artifacts', ['File', 'Size', 'Modified', 'Step'], rows.join(''))}</details>` : '<p class="muted">The artifacts folder is empty.</p>';
  return panel('Artifacts', `${list}${listing.cut ? `<p class="unavailable">More than ${DETAIL_LIMITS.files} files: the first ${DETAIL_LIMITS.files} are listed.</p>` : ''}`, 'run-detail', { id: 'artifacts' });
}

// The detail sections under a run's page. `row` is the run's verdict row; `q` the log search; `full` asks for the full log,
// `only` for the lines of one step. `working`: the run is at work, so a folder or a record that is not there yet is no fault.
// `elsewhere`: the page says already that this run's details are not on this computer (DH-2897), so no part says it again.
export function runDetail(project, id, { row, readRecord, q = '', full = false, only = '', working = false, elsewhere = false, now = Date.now() }) {
  const sources = runSources(project, id, row, readRecord);
  if (sources.absent && working) return { reason: 'No artifacts yet',
    html: panel('Log', '<p class="muted">The log can be read once the engine has made this run\'s folder.</p>', 'run-detail', { id: 'log' }) };
  if (sources.absent && elsewhere) return { reason: 'No artifacts here', html: '' };
  if (sources.refused) return {
    reason: typeof row?.artifacts === 'string' ? 'Run artifacts unavailable' : 'No artifacts yet',
    html: panel('Run detail', `<p class="unavailable">Recorded sources are not read: ${esc(sources.refused)}.</p>`, 'run-detail'),
  };
  const detail = readDetail(sources, id);
  const listing = listArtifacts(sources.dir);
  const named = namedArtifacts(detail, sources);
  const attached = [...named].filter(([rel]) => listing.files.has(rel));
  const record = sources.record || working || elsewhere ? '' : `<p class="unavailable">The run record is ${esc(sources.recordStatus)}: it holds no steps, bindings or tool totals.</p>`;
  const steps = new Set();
  const sections = stepSections(project, id, detail, attached, steps);
  const stepLink = (s) => steps.has(s) ? `<a href="#step-${esc(s)}">${esc(s)}</a>` : esc(s);
  const html = `${panel('Steps', `${howLink(project.key, 'workflows', 'a-runs-steps')}${record}${stepsTable(detail, stepLink)}${totals(detail)}${sections}`, 'run-detail', { id: 'steps' })}
${logSection(detail, q, full, only)}${artifactsSection(project, id, listing, named, now, stepLink)}
<script id="step-links">(() => {
  function reveal(hash) {
    if (!hash.startsWith('#step-') && hash !== '#log-end') return;
    let id;
    try { id = decodeURIComponent(hash.slice(1)); } catch { return; }
    const target = document.getElementById(id);
    for (let fold = target; fold; fold = fold.parentElement?.closest('details')) fold.open = true;
  }
  window.addEventListener('click', event => reveal(event.target.closest('a')?.hash || ''));
  window.addEventListener('hashchange', () => reveal(location.hash));
  reveal(location.hash);
})();</script>`;
  return { html, steps };
}

// ---- the artifact viewer ----

export function jsonTree(v, depth = 0) {
  if ((Array.isArray(v) || object(v)) && depth < DETAIL_LIMITS.depth) {
    const items = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
    if (!items.length) return `<span class="j-empty">${Array.isArray(v) ? '[]' : '{}'}</span>`;
    return `<details class="j"${depth < 2 ? ' open' : ''}><summary>${Array.isArray(v) ? `[${items.length}]` : `{${items.length}}`}</summary><ul>${items.map(([k, x]) => `<li><span class="j-key">${esc(k)}</span>: ${jsonTree(x, depth + 1)}</li>`).join('')}</ul></details>`;
  }
  return `<span class="j-${v === null ? 'null' : typeof v}">${esc(JSON.stringify(v))}</span>`;
}

// Markdown as formatted text: headings, lists, quotes, code blocks, inline code and bold. Raw HTML stays text, and a
// link keeps its text only.
export function markdown(src) {
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  const out = [];
  let para = [], list = null, code = null;
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
    para = []; list = null;
  };
  for (const line of src.split('\n')) {
    if (code !== null) {
      if (/^\s*```/.test(line)) { out.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; } else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { flush(); code = []; continue; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const li = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
    if (h) { flush(); out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`); } else if (li) {
      const tag = /\d/.test(li[1]) ? 'ol' : 'ul';
      if (para.length || list?.tag !== tag) flush();
      list ??= { tag, items: [] };
      list.items.push(li[2]);
    } else if (!line.trim()) flush();
    else if (list && /^\s+/.test(line)) list.items[list.items.length - 1] += ` ${line.trim()}`;
    else { if (list) flush(); para.push(line.replace(/^>\s?/, '')); }
  }
  if (code !== null) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
  flush();
  return `<div class="md">${out.join('\n')}</div>`;
}

function textView(text, q) {
  const lines = text.split('\n');
  const needle = q.toLowerCase();
  const shown = lines.map((l, i) => [i + 1, l]).filter(([, l]) => !needle || l.toLowerCase().includes(needle));
  const form = `<form class="search" method="get"><input type="search" name="q" value="${esc(q)}" placeholder="Search this file" aria-label="Search this file"><button type="submit">Search</button></form>`;
  return `${form}<p class="muted">${needle ? `${shown.length} of ${lines.length} lines match` : `${lines.length} lines`}</p><pre class="text">${shown.map(([n, l]) => `<span class="ln">${n}</span>${esc(l)}`).join('\n')}</pre>`;
}

// One artifact of the selected run, read-only. Null (the page answers 404) for a path outside the run's listed files.
export function artifactView(project, id, rel, { row, readRecord, q = '', now = Date.now() }) {
  if (!rel.length || !rel.every(bareFileName)) return null;
  const sources = runSources(project, id, row, readRecord);
  if (sources.refused) return null;
  const name = rel.join('/');
  const listed = listArtifacts(sources.dir).files.get(name);
  if (!listed) return null;
  const head = `<p class="crumb"><a href="/p/${encodeURIComponent(project.key)}/workflows">Workflows</a> / <a href="${esc(runBase(project, id))}#artifacts">${esc(id.slice(0, 8))}</a> / ${esc(name)}</p>
<h1>${esc(rel.at(-1))}</h1>`;
  const body = textFile(sources.dir, rel, listed, { q, now });
  return body && head + body;
}

// The file `rel` (names, folder by folder) of `dir` as `listed` by listArtifacts: its size and age, then its text; null when
// it leads out of `dir`.
export function textFile(dir, rel, listed, { q = '', now = Date.now() }) {
  const name = rel.join('/');
  if (listed.problem) return `<p class="unavailable">${esc(name)} is not shown: ${esc(listed.problem)}.</p>`;
  let text, cut = false;
  try {
    const file = path.join(dir, ...rel);
    if (!isInsideDir(real(file), dir)) return null;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(listed.size, DETAIL_LIMITS.fileBytes));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      text = buf.subarray(0, n).toString('utf8');
      cut = listed.size > n;
    } finally { fs.closeSync(fd); }
  } catch (e) { return `<p class="unavailable">${esc(name)} is unreadable${e.code ? ` (${esc(e.code)})` : ''}.</p>`; }
  const meta = `<p class="muted">${esc(size(listed.size))} · modified ${ago(listed.mtime, now, '')} · read-only${cut ? ` · first ${esc(size(DETAIL_LIMITS.fileBytes))} shown` : ''}</p>`;
  let body;
  if (/\.json$/i.test(name) && !cut) {
    try { body = `<div class="json">${jsonTree(JSON.parse(text))}</div>`; } catch { body = `<p class="unavailable">Not valid JSON; shown as text.</p>${textView(text, q)}`; }
  } else body = /\.md$/i.test(name) && !q ? markdown(text) : textView(text, q);
  return `${meta}<section class="viewer">${body}</section>`;
}

// DH-1857: Chromatic Motion. Each section is a glass panel; the log, tool calls and files sit on a near-opaque surface in
// the mono font, so they stay easy to read over the backdrop. Theme tokens only, no raw colour. DH-2743: at 1000 px or less,
// a tablet held upright included, a table row is a block: its first cell on a line of its own, then the other facts, each
// number after its name, a cell holding nothing or only a dash left out; no table scrolls sideways.
// DH-2932: the "More below" mark sticks to the lower edge while the list goes on below; at its end the plain strip after the
// list covers it. The style text is sent to the browser, so it holds no comment with a task number.
export const DETAIL_STYLE = `
.run-detail{margin:20px 0 0}
table.detail-steps,table.detail-tools,table.detail-components,table.detail-artifacts{width:100%;border-collapse:collapse;font-size:var(--text-sm);margin:0 0 10px}
.run-detail th,.run-detail td{padding:7px 10px;text-align:left;border-bottom:1px solid var(--glass-line);vertical-align:top}.run-detail th{color:var(--muted);font-size:var(--text-xs);font-weight:600;white-space:nowrap}
.run-detail tbody tr{transition:background .2s}.run-detail tbody tr:hover{background:var(--glass-2)}
.run-detail td.num{font-variant-numeric:tabular-nums}
.pair{display:block}.dash{color:var(--muted);cursor:help}.chip.differs{background:var(--warn-bg);color:var(--warn)}.chip.skill,.chip.plugin{background:var(--accent-soft);color:var(--accent)}
.totals{margin:8px 0 12px;font-size:var(--text-sm);font-variant-numeric:tabular-nums}.unavailable-inline{color:var(--warn)}
.step-detail{border-top:1px solid var(--glass-line);padding:8px 0}.step-detail>summary{cursor:pointer;font-weight:600;font-family:var(--font-mono);font-size:var(--text-sm)}
.step-detail[open]>summary{margin-bottom:6px}
.calls{margin:6px 0;padding-left:0;list-style:none;font-size:var(--text-xs)}.calls>li,.calls summary,.e-body details.tool>summary{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.calls>li{padding:2px 0}
.calls pre{margin:4px 0;padding:8px 10px;background:var(--panel-2);border:1px solid var(--glass-line);border-radius:var(--radius-sm);white-space:pre-wrap;overflow-wrap:anywhere;font:var(--text-xs)/1.5 var(--font-mono);max-height:480px;overflow:auto}
.calls summary{cursor:pointer}.why-list li{white-space:pre-wrap;overflow-wrap:anywhere}.calls li.failed code,.o-blocked,.o-failed{color:var(--bad)}.o-rewrote{color:var(--accent)}
.why-scroll{margin:4px 0 0;max-height:320px;overflow:auto;background:var(--panel-2);border:1px solid var(--glass-line);border-radius:var(--radius-sm)}.why-list{margin:0;padding:8px 10px 0 28px}
.why-list::after{content:"More below ↓";display:block;position:sticky;bottom:0;height:24px;margin:0 -10px 0 -28px;background:linear-gradient(transparent,var(--panel-2) 40%);color:var(--muted);font-size:var(--text-xs);font-weight:600;line-height:28px;text-align:center}
.outcome-facts .why-scroll{display:block}
.why-scroll::after{content:"";display:block;position:relative;z-index:1;height:24px;margin-top:-24px;background:var(--panel-2)}
.loaded,.attached,.step-facts{font-size:var(--text-sm);margin:6px 0}.step-facts{font-variant-numeric:tabular-nums}
.sources{list-style:none;margin:0 0 12px;padding:0;display:flex;flex-wrap:wrap;gap:6px;font-size:var(--text-xs)}.sources li{padding:2px 10px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass-2)}.sources li.unavailable{margin:0;border-color:transparent}
.search{display:flex;gap:8px;margin:0 0 10px}.search input{flex:1;min-width:0;max-width:420px;padding:6px 14px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass-2);color:var(--text);font:inherit}
.search button{padding:6px 16px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--chroma-soft),var(--glass-2);color:var(--text);font:inherit;font-weight:600;cursor:pointer;transition:box-shadow .2s,border-color .2s}
.search button:hover{border-color:color-mix(in srgb,var(--accent) 55%,transparent);box-shadow:var(--glow)}
.log{list-style:none;margin:0;padding:4px 12px;font-size:var(--text-sm);background:var(--panel);border:1px solid var(--glass-line);border-radius:var(--radius)}.log .e{display:grid;grid-template-columns:70px 160px minmax(0,1fr);gap:10px;padding:6px 0;border-bottom:1px solid var(--glass-line)}
.log .e:last-child{border-bottom:0}
.log-links{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0 0 10px;font-size:var(--text-sm)}.log-end{margin:8px 0 0}
.log time{color:var(--muted);font-family:var(--font-mono);font-size:var(--text-xs);font-variant-numeric:tabular-nums}.e-step{font-family:var(--font-mono);font-size:var(--text-xs);overflow-wrap:anywhere;color:var(--accent)}
.e-body p{margin:0}.msg{white-space:pre-wrap}.thought{white-space:pre-wrap;color:var(--muted);font-style:italic}
.e-body pre,.viewer pre{margin:6px 0 0;padding:8px 10px;background:var(--panel-2);border:1px solid var(--glass-line);border-radius:var(--radius-sm);white-space:pre-wrap;overflow-wrap:anywhere;font:var(--text-xs)/1.5 var(--font-mono);max-height:480px;overflow:auto}
.e-body summary{cursor:pointer}.e-body details.failed>summary,.e-tool details.tool .muted{color:inherit}
.viewer{padding:18px 20px;background:var(--panel);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.viewer pre.text{max-height:none}.ln{display:inline-block;width:48px;color:var(--muted);user-select:none}
.json ul{list-style:none;margin:0;padding-left:18px;font-family:var(--font-mono);font-size:var(--text-xs)}.j-key{color:var(--accent)}.j-string{color:var(--done)}.j-number,.j-boolean{color:var(--warn)}.j-null{color:var(--muted)}
.md{max-width:860px;line-height:1.55}.md code{padding:1px 5px;border-radius:var(--radius-sm);background:var(--panel-2);font-family:var(--font-mono);font-size:var(--text-xs)}
tr.missing td{color:var(--warn)}
.log-fold>summary,.artifacts-fold>summary{cursor:pointer;font-weight:600;font-size:var(--text-md);margin:0 0 8px}
@media (max-width:760px){.log .e{grid-template-columns:auto minmax(0,1fr)}.log .e-body{grid-column:1/-1}}
@media (max-width:1000px){
.run-detail :is(table,tbody){display:block}.run-detail thead{display:none}
.run-detail tbody tr{display:flex;flex-wrap:wrap;gap:4px 14px;padding:10px 0;border-bottom:1px solid var(--glass-line)}
.run-detail td{min-width:0;padding:0;border-bottom:0;overflow-wrap:anywhere}.run-detail td:first-child{flex:1 0 100%}
.run-detail td:is(:empty,:has(>.dash:only-child)){display:none}
.run-detail td[data-label]{color:var(--muted)}.run-detail td[data-label]::before{content:attr(data-label) ": "}
table.detail-steps td .muted{display:inline-block}
table.detail-steps tbody tr::after{content:"";flex:0 0 100%;order:1}table.detail-steps td[data-label]{order:2}
}
`;
