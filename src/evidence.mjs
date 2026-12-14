// Evidence for hb doctor: what each Claude step of a run did with its shell calls, counted from the step's own transcript
// records. Only counts, node, tool and skill names leave this module; no prompt, command, output text or session id does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentWorkflow } from './names.mjs';
import { bareFileName, exists, readJson } from './util.mjs';

export const isInsideDir = (target, root) => {
  const rel = path.relative(root, target);
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

// Claude Code names a working path's transcript folder with every character that is not a letter or digit as a hyphen.
// Claude Code keeps its folders under its config folder (a run's claudeConfig, else the OS home's .claude), not under HB_HOME,
// which only moves the harness store.
export const transcriptFolder = (workingPath, claudeDir = path.join(os.homedir(), '.claude')) => path.join(claudeDir, 'projects', workingPath.replace(/[^A-Za-z0-9]/g, '-'));

// Rows of one session's transcript. Enforces bare session IDs and resolved containment inside `folder` before opening.
// A line that does not parse is skipped and counted, never echoed. `onPath` is told the transcript's path before it is looked at.
// DH-2143: inside `fn` each transcript is read once and its result shared, so the tool evidence and the pool reading of
// one run open a transcript once. Within one scope the first read has already told its `onPath`.
let shared = null;
export function sharedTranscriptReads(fn) {
  const outer = shared;
  shared ??= new Map();
  try { return fn(); } finally { shared = outer; }
}

export function readTranscript(folder, sessionId, options = {}) {
  if (!shared) return readTranscriptOnce(folder, sessionId, options);
  const key = JSON.stringify([folder, sessionId, options.validateSession === true]);
  if (!shared.has(key)) shared.set(key, readTranscriptOnce(folder, sessionId, options));
  return shared.get(key);
}

function readTranscriptOnce(folder, sessionId, { validateSession = false, onPath } = {}) {
  if (!folder) return { rows: [], problem: 'missing', skipped: 0 };
  if (!bareFileName(sessionId) || sessionId.includes('\0')) return { rows: [], problem: 'mismatched', skipped: 0 };
  const file = path.join(folder, `${sessionId}.jsonl`);
  onPath?.(file);
  let realFolder;
  try { realFolder = fs.realpathSync.native(folder); }
  catch (e) { return { rows: [], problem: e.code === 'ENOENT' ? 'missing' : 'unreadable', skipped: 0 }; }
  try { fs.lstatSync(file); }
  catch (e) { return { rows: [], problem: e.code === 'ENOENT' ? 'missing' : 'unreadable', skipped: 0 }; }
  let realFile;
  try { realFile = fs.realpathSync.native(file); }
  catch (e) { return { rows: [], problem: e.code === 'ENOENT' ? 'missing' : 'unreadable', skipped: 0 }; }
  if (!isInsideDir(realFile, realFolder)) return { rows: [], problem: 'mismatched', skipped: 0 };
  let text;
  try {
    if (!fs.statSync(realFile).isFile()) return { rows: [], problem: 'unreadable', skipped: 0 };
    text = fs.readFileSync(realFile, 'utf8');
  } catch { return { rows: [], problem: 'unreadable', skipped: 0 }; }
  const rows = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (validateSession && typeof parsed?.sessionId === 'string' && parsed.sessionId !== sessionId) {
        return { rows: [], problem: 'mismatched', skipped: 0 };
      }
      rows.push(parsed);
    } catch { skipped++; }
  }
  return { rows, problem: null, skipped };
}

const blocks = (row) => (Array.isArray(row.message?.content) ? row.message.content : []);
const toolIdsOf = (row) => [...blocks(row).filter((b) => b.type === 'tool_use').map((b) => b.id), row.attachment?.toolUseID].filter(Boolean);

// A resumed session's transcript starts with copies of its source's records, which keep the source's uuid and carry the
// source's tool ids. Copies are removed block by block, so a row that mixes a copied block with the node's own keeps its own.
export function ownRows(rows, source) {
  if (!source) return rows;
  const out = [];
  for (const row of rows) {
    if (row.uuid && source.uuids.has(row.uuid)) continue;
    if (row.attachment) {
      if (!source.toolIds.has(row.attachment.toolUseID)) out.push(row);
      continue;
    }
    const content = blocks(row);
    const kept = content.filter((b) => !((b.type === 'tool_use' && source.toolIds.has(b.id)) || (b.type === 'tool_result' && source.toolIds.has(b.tool_use_id))));
    if (kept.length === content.length) out.push(row);
    else if (kept.length) out.push({ ...row, message: { ...row.message, content: kept } });
  }
  return out;
}

// Read literal input without interpreting quotes, comments or command separators in the body.
function skipDocuments(text, newline, documents) {
  for (const { delimiter, stripTabs } of documents) {
    while (newline < text.length) {
      const start = newline + 1;
      newline = text.indexOf('\n', start);
      if (newline < 0) return text.length;
      const line = text.slice(start, newline);
      if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
    }
  }
  return newline;
}

// Splits text where one of the separators stands outside quotes. A backslash outside single quotes escapes the next character.
export function splitOutside(text, separators, { comments = false, hereDocs = false } = {}) {
  const parts = [];
  const documents = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') { cur += c + (text[++i] ?? ''); continue; }
      if (c === quote) quote = null;
      cur += c;
      continue;
    }
    if (c === '\\') { cur += c + (text[++i] ?? ''); continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (comments && c === '#' && (!cur || /\s$/.test(cur))) {
      const end = text.indexOf('\n', i);
      if (end < 0) break;
      i = end - 1;
      continue;
    }
    if (hereDocs && text.startsWith('<<', i)) {
      if (text.startsWith('<<<', i)) { cur += '<<<'; i += 2; continue; }
      const header = /<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\\\n]*)"|\\?([^ \t\n;|&<>()'"\\]+))(?=[ \t\n;|&<>()]|$)/y;
      header.lastIndex = i;
      const match = header.exec(text);
      if (!match) break; // An uncertain delimiter leaves the rest unsafe to count.
      documents.push({ delimiter: match[2] ?? match[3] ?? match[4], stripTabs: !!match[1] });
      cur += match[0];
      i = header.lastIndex - 1;
      continue;
    }
    if (c === '\n' && documents.length) {
      i = skipDocuments(text, i, documents);
      documents.length = 0;
    }
    const sep = separators.find((s) => text.startsWith(s, i));
    if (sep) { parts.push(cur.trim()); cur = ''; i += sep.length - 1; continue; }
    cur += c;
  }
  parts.push(cur.trim());
  return parts;
}

// Segments split at ; && || outside quotes, each segment's pipeline commands split at single | (a double bar is not a pipe).
export const pipelineShape = (command) => splitOutside(command, ['&&', '||', ';']).map((seg) => splitOutside(seg, ['|']));
export const isPiped = (command) => pipelineShape(command).some((seg) => seg.length > 1);

// raw: no pipeline command changed; fully: all changed; partly: some changed; alignment-unknown: the shapes differ.
// Only commands of pipelines count: a standalone command before or after a pipe is not part of the piped call.
export function pipedKind(original, updated) {
  const a = pipelineShape(original);
  const b = pipelineShape(updated);
  if (a.length !== b.length || a.some((seg, i) => seg.length !== b[i].length)) return 'alignment-unknown';
  const pairs = a.flatMap((seg, i) => (seg.length > 1 ? seg.map((p, j) => [p, b[i][j]]) : []));
  const changed = pairs.filter(([p, q]) => p !== q).length;
  if (!changed) return 'raw';
  return changed === pairs.length ? 'fully' : 'partly';
}

// A plain name or one namespace (plugin:name); a name with more parts, spaces or other text is not shown.
export const SAFE_SKILL = /^[A-Za-z0-9._-]{1,64}(:[A-Za-z0-9._-]{1,64})?$/;

// Counts over one node's own records. Each tool call counts once by its id, however many later records repeat it.
export function countStep(rows) {
  const counts = { toolCalls: 0, shell: 0, explicitRtk: 0, rewritten: 0, piped: 0, rewrittenPart: 0, partly: 0, fully: 0, raw: 0, alignmentUnknown: 0, unmatchedHook: 0, unreadableHook: 0, skills: [], otherSkillCalls: 0 };
  const bash = new Map();
  const owned = new Set();
  const skillCalls = new Map();
  for (const row of rows) {
    for (const b of blocks(row)) {
      if (b.type !== 'tool_use' || !b.id) continue;
      owned.add(b.id);
      if (b.name === 'Bash') bash.set(b.id, String(b.input?.command ?? ''));
      if (b.name === 'Skill') skillCalls.set(b.id, String(b.input?.skill ?? ''));
    }
  }
  // Only RTK's own rewrites count; other PreToolUse hooks on a shell call are matched and ignored.
  const rewrite = new Map();
  for (const row of rows) {
    const a = row.attachment;
    if (a?.type !== 'hook_success' || a.hookEvent !== 'PreToolUse' || !a.stdout?.trim()) continue;
    if (!owned.has(a.toolUseID)) { counts.unmatchedHook++; continue; }
    if (!bash.has(a.toolUseID)) continue;
    let out;
    try { out = JSON.parse(a.stdout).hookSpecificOutput; } catch { counts.unreadableHook++; continue; }
    const updated = out?.updatedInput?.command;
    if (/RTK auto-rewrite/.test(out?.permissionDecisionReason ?? '') && typeof updated === 'string' && updated !== bash.get(a.toolUseID)) {
      rewrite.set(a.toolUseID, updated);
    }
  }
  for (const [id, original] of bash) {
    counts.shell++;
    if (splitOutside(original, ['\n', ';', '|', '&'], { comments: true, hereDocs: true }).some(cmd => /^hb-rtk(?:\s|$)/.test(cmd))) counts.explicitRtk++;
    const updated = rewrite.get(id) ?? original;
    if (updated !== original) counts.rewritten++;
    if (!isPiped(original)) continue;
    counts.piped++;
    const kind = pipedKind(original, updated);
    if (kind === 'raw') counts.raw++;
    else if (kind === 'alignment-unknown') counts.alignmentUnknown++;
    else {
      counts.rewrittenPart++;
      if (kind === 'partly') counts.partly++;
      else counts.fully++;
    }
  }
  // A name is shown as the call made it, plain or namespaced; any other Skill input is counted, never echoed.
  for (const name of skillCalls.values()) {
    if (!SAFE_SKILL.test(name)) counts.otherSkillCalls++;
    else if (!counts.skills.includes(name)) counts.skills.push(name);
  }
  counts.skills.sort();
  counts.toolCalls = owned.size;
  return counts;
}

// Reads every session of a node, labelled for its warnings; a missing or unreadable one makes the whole node unreadable.
// The first problem is returned, and the count of skipped lines. Warnings name the transcript by its label, never by session id.
function readSessions(ids, folder, warnings, label) {
  let rows = [];
  let problem = null;
  let skipped = 0;
  for (const id of ids) {
    const t = readTranscript(folder, id);
    if (t.problem) { warnings.push(`${label} is ${t.problem}`); problem ??= t.problem; continue; }
    if (t.skipped) { warnings.push(`${t.skipped} unreadable line(s) skipped in the ${label}`); skipped += t.skipped; }
    rows = rows.concat(t.rows);
  }
  return problem ? { problem } : { rows, skipped };
}

// One Claude step. Its boundary is known only when its own records can be told apart: a fresh session's are all its own, a
// resumed session's are those left after its source node's records are removed. A cross-run source (a rerun that continued
// an earlier run's session) is read from that run's own transcript folder, and its copied records are removed the same way.
export function stepRead(nodeId, steps, folder, sources = {}) {
  const step = steps[nodeId];
  const warnings = [];
  const base = { node: nodeId, provider: step.provider, warnings };
  const unknown = (code, reason) => ({ ...base, boundary: 'unknown', code, reason });
  if (step.state === 'skipped') return { ...base, boundary: 'not-run', reason: step.state };
  if (step.provider !== 'claude') return { ...base, boundary: 'not-measured', reason: step.provider ? `${step.provider === 'codex' ? 'Codex' : step.provider} steps run no Claude hook` : 'provider not recorded' };
  // A skipped node never ran. Any other node with no session recorded ran, so its transcript cannot be read.
  if (!Array.isArray(step.sessionIds) || !step.sessionIds.length) {
    return unknown('transcript-missing', `no session recorded for a ${step.state} node`);
  }
  let source = null;
  const cross = sources[nodeId] ?? null;
  if (cross) {
    if (cross.provider && cross.provider !== 'claude') return unknown('source-unrecorded', 'source provider mismatch');
    // The run record is the authority for a cross-run resume; only its source transcript has to be read.
    const ids = (cross.sessionIds ?? []).filter((id) => typeof id === 'string' && id);
    const from = `run ${cross.run ?? 'unknown'}`;
    if (!ids.length) return unknown('source-unrecorded', `the source session of ${from} is not recorded`);
    if (!cross.folder) return unknown('source-missing', `the transcript folder of ${from} is unknown`);
    const src = readSessions(ids, cross.folder, warnings, `source transcript of ${from}`);
    if (src.problem) return unknown('source-missing', `source transcript of ${from} is ${src.problem}`);
    if (src.skipped) return unknown('source-incomplete', `source transcript of ${from} has unreadable lines`);
    source = { uuids: new Set(src.rows.map((r) => r.uuid).filter(Boolean)), toolIds: new Set(src.rows.flatMap(toolIdsOf)) };
  } else if (step.origin === 'resumed') {
    const from = step.resumeFrom ? steps[step.resumeFrom] : null;
    if (from?.provider !== 'claude' || !Array.isArray(from.sessionIds) || !from.sessionIds.length) return unknown('source-unrecorded', 'source node not recorded');
    const src = readSessions(from.sessionIds, folder, warnings, `source transcript of ${step.resumeFrom}`);
    if (src.problem) return unknown('source-missing', `source transcript of ${step.resumeFrom} is ${src.problem}`);
    // A skipped source line may hold a record the resumed session copied, so the copies cannot be told apart.
    if (src.skipped) return unknown('source-incomplete', `source transcript of ${step.resumeFrom} has unreadable lines`);
    source = { uuids: new Set(src.rows.map((r) => r.uuid).filter(Boolean)), toolIds: new Set(src.rows.flatMap(toolIdsOf)) };
  } else if (step.origin !== 'fresh') return unknown('origin-unrecorded', `session origin is ${step.origin}`);
  const own = readSessions(step.sessionIds, folder, warnings, 'transcript');
  if (own.problem) return unknown('transcript-missing', `transcript ${own.problem}`);
  return { ...base, boundary: 'known', counts: countStep(ownRows(own.rows, source)) };
}

// Metrics reader for one Claude step: preserves a partial subtotal when own sessions are partially readable, while
// keeping a resumed step unavailable if any source session is missing, unreadable, mismatched or has skipped lines.
export function readStepTranscripts(nodeId, steps, folder, sources = {}, { validateSession = true, onPath } = {}) {
  const step = steps[nodeId];
  const empty = (status, coverage = 'unavailable', extra = {}) => ({
    node: nodeId, status, coverage, rows: [], skippedLines: 0, missingSessions: 0, ...extra,
  });
  if (!step || step.provider !== 'claude') return empty('not-measured', 'unavailable');
  const sessionIds = Array.isArray(step.sessionIds) ? step.sessionIds : [];
  if (!sessionIds.length) {
    if (step.state === 'skipped') return empty('not-run', 'complete');
    return empty('missing', 'unavailable');
  }
  const readSourceComplete = (ids, srcFolder) => {
    if (!ids.length || !srcFolder) return { ok: false, status: 'incomplete-resume-source' };
    let rows = [];
    for (const id of ids) {
      const t = readTranscript(srcFolder, id, { validateSession, onPath });
      if (t.problem === 'mismatched') return { ok: false, status: 'mismatched' };
      if (t.problem || t.skipped > 0) return { ok: false, status: 'incomplete-resume-source' };
      rows = rows.concat(t.rows);
    }
    return { ok: true, source: { uuids: new Set(rows.map((r) => r.uuid).filter(Boolean)), toolIds: new Set(rows.flatMap(toolIdsOf)) } };
  };
  let source = null;
  const cross = sources[nodeId] ?? null;
  if (cross) {
    const ids = (cross.sessionIds ?? []).filter((id) => typeof id === 'string' && id);
    const res = readSourceComplete(ids, cross.folder);
    if (!res.ok) return empty(res.status, 'unavailable');
    source = res.source;
  } else if (step.origin === 'resumed') {
    const from = step.resumeFrom ? steps[step.resumeFrom] : null;
    const ids = Array.isArray(from?.sessionIds) ? from.sessionIds : [];
    const res = readSourceComplete(ids, folder);
    if (!res.ok) return empty(res.status, 'unavailable');
    source = res.source;
  } else if (step.origin !== 'fresh') {
    return empty('origin-unrecorded', 'unavailable');
  }
  let ownAll = [];
  let skippedLines = 0;
  let readableSessions = 0;
  let missingSessions = 0;
  let unreadableSessions = 0;
  for (const id of sessionIds) {
    const t = readTranscript(folder, id, { validateSession, onPath });
    if (t.problem === 'mismatched') return empty('mismatched', 'unavailable');
    if (t.problem === 'missing') { missingSessions++; continue; }
    if (t.problem === 'unreadable') { unreadableSessions++; continue; }
    if (t.rows.length === 0 && t.skipped > 0) { unreadableSessions++; skippedLines += t.skipped; continue; }
    readableSessions++;
    skippedLines += t.skipped;
    ownAll = ownAll.concat(t.rows);
  }
  if (readableSessions === 0) {
    return empty(unreadableSessions ? 'unreadable' : 'missing', 'unavailable', { skippedLines, missingSessions: missingSessions + unreadableSessions });
  }
  const rows = ownRows(ownAll, source);
  const partial = missingSessions > 0 || unreadableSessions > 0 || skippedLines > 0;
  return {
    node: nodeId,
    status: partial ? 'partial' : 'complete',
    coverage: partial ? 'partial' : 'complete',
    rows,
    skippedLines,
    missingSessions: missingSessions + unreadableSessions,
  };
}

// The current verdict of a run is the verdict of its last line in file order that carries one.
export function currentVerdicts(lines) {
  const last = new Map();
  lines.forEach((line, index) => { if (line.run && line.verdict) last.set(line.run, { line, index }); });
  return last;
}

// The latest passed run of a workflow on a release: the greatest `at` among runs whose current verdict is passed; a tie goes to the later line.
export function latestPassed(lines, releaseId, workflow) {
  const name = currentWorkflow(workflow);
  let best = null;
  for (const { line, index } of currentVerdicts(lines).values()) {
    if (line.verdict !== 'passed' || currentWorkflow(line.workflow) !== name || line.release !== releaseId) continue;
    const at = Date.parse(line.at) || -Infinity;
    if (!best || at > best.at || (at === best.at && index > best.index)) best = { line, index, at };
  }
  return best?.line ?? null;
}

// Malformed lines are counted, not skipped silently: one could be a later verdict that changes the answer.
export function readRuns(file) {
  if (!exists(file)) return { lines: [], malformed: 0 };
  const lines = [];
  let malformed = 0;
  for (const text of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!text.trim()) continue;
    try { lines.push(JSON.parse(text)); } catch { malformed++; }
  }
  return { lines, malformed };
}

// The run's record, or null when it is missing or unreadable.
export function readRunRecord(artifacts) {
  if (!artifacts) return null;
  try { return readJson(path.join(artifacts, 'run-record.json'), null); } catch { return null; }
}

export const NO_PASSED = 'no passed run on this release';

// One workflow's evidence: a problem with no step lines, or the run and its step reads. Never falls back to an older run.
export function workflowEvidence({ workflow, release, lines, malformed, home, coverageFor }) {
  if (malformed) return { workflow, problem: `runs.jsonl has ${malformed} unreadable line(s); the latest passed run cannot be told` };
  const line = latestPassed(lines, release, workflow);
  if (!line) return { workflow, problem: NO_PASSED };
  const record = readRunRecord(line.artifacts);
  const records = lines.filter(l => l.run === line.run).flatMap(l => [l.profile, l.deliveryLaunch?.profile]);
  records.push(record?.profile, record?.provenance?.profile);
  const ids = new Set(records.map(r => r?.id).filter(id => typeof id === 'string' && /^[\w.-]+$/.test(id)));
  const profile = ids.size === 1 ? [...ids][0] : null;
  if (!record) return { workflow, run: line.run, problem: 'run record missing', ...(profile && { profile }) };
  if (record.run !== line.run || (record.provenance?.run != null && record.provenance.run !== line.run) || record.verdict !== 'passed' ||
      [record.release, record.provenance?.release].some(id => id != null && id !== release) ||
      [record.workflow, record.provenance?.workflow].some(w => w != null && currentWorkflow(w) !== workflow)) return { workflow, run: line.run, problem: 'run record disagrees' };
  const { nodes, reason } = coverageFor?.(workflow, records) ?? {};
  const base = { workflow, run: line.run, at: line.at, profile };
  if (!record.steps || typeof record.steps !== 'object' || !Object.keys(record.steps).length) return { ...base, problem: 'no step records (verified before this change)' };
  // The folder the record names, else the default folder under `home` as before.
  const claudeDir = typeof record.claudeConfig?.dir === 'string' ? record.claudeConfig.dir : path.join(home ?? os.homedir(), '.claude');
  const metadataOnly = currentWorkflow(workflow) === 'hornbook-recheck';
  const folder = !metadataOnly && typeof record.workingPath === 'string' && record.workingPath ? transcriptFolder(record.workingPath, claudeDir) : null;
  // A rerun that continued an earlier run's implement session counts only the records this run added, read from the
  // source run's own transcript folder; a fresh start has no source and keeps the new run's transcript whole.
  const sources = {};
  const recovery = record.recovery;
  if (workflow === 'hornbook-task' && recovery?.action === 'resume' && recovery.source?.run) {
    const source = recovery.source;
    const ids = (source.sessionIds?.length ? source.sessionIds : [source.sessionId]).filter((id) => typeof id === 'string' && id);
    sources.implement = { run: source.run, provider: source.provider, sessionIds: ids, folder: source.workingPath ? transcriptFolder(source.workingPath, claudeDir) : null };
  }
  const steps = Object.entries(record.steps).map(([node, step]) => {
    const expected = nodes?.find(n => n.id === node);
    const provider = step?.provider ?? null;
    const metadata = { node, provider, warnings: [] };
    const state = record.nodes?.[node];
    const binding = record.bindings?.[node]?.provider;
    if ((state && step?.state && state !== step.state) || (binding && binding !== provider)) {
      return { ...metadata, boundary: 'not-measured', reason: 'conflicting step records', guidanceProblem: 'conflicting step records' };
    }
    if (step?.state === 'skipped') return { ...metadata, boundary: 'not-run', reason: 'skipped' };
    const conflict = expected && expected.provider !== provider;
    const read = metadataOnly || !step || conflict
      ? { ...metadata, boundary: 'not-measured', reason: conflict ? 'provider mismatch' : !step ? 'missing step record' : 'recheck metadata only' }
      : stepRead(node, record.steps, folder, sources);
    if (!expected || conflict || step?.state !== 'completed') {
      return { ...read, guidanceProblem: reason ?? (!expected ? 'step not verified' : conflict ? 'provider mismatch' : 'completion not recorded') };
    }
    return { ...read, guidance: expected.guidance };
  });
  for (const { id } of nodes ?? []) {
    if (Object.hasOwn(record.steps, id)) continue;
    const skipped = record.nodes?.[id] === 'skipped';
    steps.push({ node: id, provider: null, warnings: [], boundary: skipped ? 'not-run' : 'not-measured',
      reason: skipped ? 'skipped' : 'missing step record' });
  }
  return { ...base, steps };
}

// RTK counts as exercised only when a counted step has a rewrite; otherwise the first reason that holds, in this order.
// A selected run whose record is missing or disagrees is a missing record; a workflow with no passed run is not.
// Metadata alone cannot establish that zero commands were rewritten.
export function rtkExercised(evidence) {
  evidence = evidence.filter(e => e.workflow !== 'hornbook-recheck');
  const reads = evidence.flatMap((e) => e.steps ?? []);
  if (reads.some((r) => r.boundary === 'known' && r.counts.rewritten > 0)) return { value: 'yes' };
  if (evidence.some((e) => !e.steps && e.problem !== NO_PASSED) || !evidence.some((e) => e.steps)) return { value: 'no', reason: 'no run record' };
  if (reads.some((r) => r.code === 'transcript-missing')) return { value: 'no', reason: 'no transcript' };
  if (reads.some((r) => r.boundary === 'unknown')) return { value: 'no', reason: 'boundary unknown' };
  if (!reads.some(r => r.boundary === 'known')) return { value: 'unmeasured' };
  return { value: 'no', reason: 'no rewrite' };
}
