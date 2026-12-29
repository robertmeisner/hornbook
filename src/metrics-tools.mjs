import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInsideDir, readStepTranscripts, SAFE_SKILL, splitOutside, transcriptFolder } from './evidence.mjs';
import { currentWorkflow } from './names.mjs';
import { bareFileName } from './util.mjs';

const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_TOOL = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const TASK_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const MANAGED_WORKFLOWS = new Set([
  'hornbook-task', 'hornbook-groom', 'hornbook-adjudicate', 'hornbook-recheck', 'hornbook-integrate', 'hornbook-tryout',
]);
const HOOK_ATTACHMENT_TYPES = new Set([
  'hook_success', 'hook_blocking_error', 'hook_non_blocking_error', 'hook_error',
]);
const ALLOWED_COMMANDS = new Set([
  'hb-rtk', 'hb', 'rtk', 'git', 'gh', 'archon', 'npm', 'npx', 'node',
  'pnpm', 'yarn', 'bun', 'pytest', 'python', 'go', 'cargo', 'make',
  'rg', 'grep', 'find', 'ls', 'cat', 'head', 'tail', 'sed', 'awk', 'wc',
  'diff', 'curl', 'jq', 'claude', 'codex', 'bash', 'sh',
]);
const KNOWN_SKILL_PLUGINS = {
  'hb-delegate': 'hb-read-guard',
  'hb-frames': 'hb-read-guard',
  ponytail: 'hb-ponytail',
  'ponytail-review': 'hb-ponytail',
};

const label = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const blocksOf = (row) => (Array.isArray(row?.message?.content) ? row.message.content : []);
const safeToolName = (name) => (typeof name === 'string' && SAFE_TOOL.test(name) ? name : 'other');
const safeSkillName = (name) => (typeof name === 'string' && SAFE_SKILL.test(name) ? name : 'other');

function safePluginName(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/@[A-Za-z0-9._-]+$/, '');
  return SAFE_ID.test(trimmed) ? trimmed : null;
}

function pluginForSkill(skill) {
  if (typeof skill !== 'string' || !skill) return null;
  const colon = skill.indexOf(':');
  if (colon > 0) return safePluginName(skill.slice(0, colon));
  return KNOWN_SKILL_PLUGINS[skill] ?? null;
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function explicitDurationMs(obj) {
  if (!object(obj)) return null;
  for (const key of ['durationMs', 'duration_ms', 'elapsedMs', 'elapsed_ms']) {
    const v = obj[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  }
  return null;
}

function roundMs(value) {
  return Number(value.toPrecision(15));
}

export function medianMs(samples) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return roundMs(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
}

// Tokenize one shell segment outside quotes without executing or retaining raw text.
function shellTokens(segment) {
  const tokens = [];
  let cur = '';
  let quote = null;
  let started = false;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (quote) {
      if (c === '\\' && quote === '"' && i + 1 < segment.length) { cur += segment[++i]; continue; }
      if (c === quote) { quote = null; continue; }
      cur += c;
      continue;
    }
    if (c === '\\' && i + 1 < segment.length) { cur += segment[++i]; started = true; continue; }
    if (c === '"' || c === "'") { quote = c; started = true; continue; }
    if (/\s/.test(c)) {
      if (started) { tokens.push(cur); cur = ''; started = false; }
      continue;
    }
    cur += c;
    started = true;
  }
  if (started) tokens.push(cur);
  return tokens;
}

// Classify a shell command into a fixed allowlisted family so raw commands and arguments never leave this module.
export function classifyCommand(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 'shell';
  let text = raw.trim();
  // Unwrap one shell wrapper such as `/bin/bash -lc "git status"` or `sh -c '...'`.
  const outer = shellTokens(text);
  if (outer.length >= 3) {
    const firstBase = path.basename(outer[0]).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
    if (['bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell'].includes(firstBase)) {
      const flagIdx = outer.findIndex((t, i) => i > 0 && (/^-[a-z]*c$/i.test(t) || /^-command$/i.test(t)));
      if (flagIdx > 0 && outer[flagIdx + 1]) text = outer[flagIdx + 1].trim();
    }
  }
  const segments = splitOutside(text, ['&&', '||', ';']).filter(Boolean);
  for (const seg of segments) {
    const pipeHead = splitOutside(seg, ['|'])[0] ?? '';
    const tokens = shellTokens(pipeHead);
    let idx = 0;
    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) { idx++; continue; }
      const b = path.basename(tok).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
      if (b === 'env' || b === 'nohup' || b === 'command' || b === 'exec') { idx++; continue; }
      if (b === 'timeout') {
        idx++;
        while (idx < tokens.length && tokens[idx].startsWith('-')) idx++;
        if (idx < tokens.length && /^\d/.test(tokens[idx])) idx++;
        continue;
      }
      break;
    }
    if (idx >= tokens.length) continue;
    const cmd = path.basename(tokens[idx]).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
    if (cmd === 'cd' || cmd === 'export' || cmd === 'set' || cmd === 'true') continue;
    const args = tokens.slice(idx + 1);
    if (cmd === 'npm') {
      const sub = args.find((a) => !a.startsWith('-'))?.toLowerCase();
      if (sub === 'test' || sub === 't' || sub === 'tst') return 'npm test';
      if (sub === 'run') {
        const script = args[args.indexOf(sub) + 1]?.toLowerCase() ?? '';
        return script.startsWith('test') ? 'npm test' : 'npm run';
      }
      return 'npm';
    }
    if (cmd === 'node') {
      if (args.some((a) => /(?:^|[\\/])hb\.mjs$/i.test(a) || a === '$HB_CLI' || a === '%HB_CLI%')) return 'hb';
      if (args.includes('--test')) return 'node test';
      return 'node';
    }
    if (cmd === 'python3') return 'python';
    if (ALLOWED_COMMANDS.has(cmd)) return cmd;
    return 'shell';
  }
  return 'shell';
}

function classifyBlockReason(component, reasonText, eventType) {
  const text = typeof reasonText === 'string' ? reasonText : '';
  if (component === 'read-guard' && (/has \d+ lines \(limit \d+\)|limit \d+|read a range with offset and limit|read[- ]?limit/i.test(text))) {
    return 'read-limit';
  }
  if (/Refused: this ends a process/i.test(text)) return 'unsafe-process';
  if (/Refused: this rewrites git state/i.test(text)) return 'unsafe-git';
  if (/Refused: this deletes recursively/i.test(text)) return 'unsafe-delete';
  if (component === 'shell-guard') return 'unsafe-command';
  if (eventType === 'hook_blocking_error' || eventType === 'hook_error') return 'hook-error';
  if (text.trim()) return 'permission-denied';
  return 'other';
}

// Prove a run's backlog task ID from structured fields and managed workflow headers; free-form or conflicting text stays unattributed.
export function extractRunTask(workflow, record, launches = []) {
  const ids = new Set();
  const snap = label(record?.provenance?.criteriaSnapshot?.id);
  if (snap && TASK_ID.test(snap)) ids.add(snap);
  if (MANAGED_WORKFLOWS.has(workflow)) {
    const raw = label(record?.provenance?.task);
    if (raw) {
      const m = workflow === 'hornbook-task'
        ? /^Backlog task ([A-Za-z][A-Za-z0-9]*-\d+)\b/.exec(raw)
        : /^([A-Za-z][A-Za-z0-9]*-\d+)(?:\s|$)/.exec(raw);
      if (m) ids.add(m[1]);
    }
  }
  for (const launch of launches) {
    if (launch.workflow && workflow && launch.workflow !== workflow) continue;
    const t = label(launch.task);
    if (t && TASK_ID.test(t)) ids.add(t);
  }
  return ids.size === 1 ? ids.values().next().value : null;
}

export function resolveStepBinding(stepId, record) {
  const b = object(record?.bindings?.[stepId]) ? record.bindings[stepId] : null;
  const s = object(record?.steps?.[stepId]) ? record.steps[stepId] : null;
  const bProvider = label(b?.provider);
  const sProvider = label(s?.provider);
  if (bProvider && sProvider && bProvider !== sProvider) {
    return { provider: null, model: null, effort: null };
  }
  const provider = bProvider ?? sProvider ?? null;
  const bReq = label(b?.requestedModel);
  const sModel = label(s?.model);
  const model = (bReq && sModel && bReq !== sModel)
    ? null
    : (bReq ?? sModel ?? label(b?.resolvedModel) ?? null);
  const effort = label(b?.effort) ?? null;
  return { provider, model, effort };
}

function normalizePath(p) {
  if (typeof p !== 'string' || !p.trim()) return null;
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

// Locate and validate a run's Archon workspace log inside `<workspace>/logs/<runId>.jsonl` before opening; `onPath` is told
// that path before it is looked at.
export function archonLogFile(artifactsDir, runId, onPath) {
  if (typeof artifactsDir !== 'string' || !artifactsDir.trim()) return { status: 'missing' };
  if (!bareFileName(runId) || runId.includes('\0')) return { status: 'mismatched' };
  const absArtifacts = path.resolve(artifactsDir);
  if (path.basename(absArtifacts) !== runId
    || path.basename(path.dirname(absArtifacts)) !== 'runs'
    || path.basename(path.dirname(path.dirname(absArtifacts))) !== 'artifacts') {
    return { status: 'missing' };
  }
  const logsRoot = path.join(path.dirname(path.dirname(path.dirname(absArtifacts))), 'logs');
  const candidate = path.join(logsRoot, `${runId}.jsonl`);
  onPath?.(candidate);
  let realLogsRoot;
  try { realLogsRoot = fs.realpathSync.native(logsRoot); }
  catch (e) { return { status: e.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
  try { fs.lstatSync(candidate); }
  catch (e) { return { status: e.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
  let realCandidate;
  try { realCandidate = fs.realpathSync.native(candidate); }
  catch (e) { return { status: e.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
  if (!isInsideDir(realCandidate, realLogsRoot)) return { status: 'mismatched' };
  try {
    const stat = fs.statSync(realCandidate);
    if (!stat.isFile()) return { status: 'unreadable' };
    fs.accessSync(realCandidate, fs.constants.R_OK);
    return { file: realCandidate, mtimeMs: stat.mtimeMs };
  } catch { return { status: 'unreadable' }; }
}

export function readArchonLog(artifactsDir, runId, workflow, workingPath, onPath) {
  const { file, status } = archonLogFile(artifactsDir, runId, onPath);
  if (!file) return { status, rows: [], skipped: 0 };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch { return { status: 'unreadable', rows: [], skipped: 0 }; }

  const rows = [];
  let skipped = 0;
  const expectedWt = normalizePath(workingPath);
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let parsed;
    try { parsed = JSON.parse(line); }
    catch { skipped++; continue; }
    if (!object(parsed)) { skipped++; continue; }
    if (typeof parsed.workflow_id === 'string' && parsed.workflow_id !== runId) {
      return { status: 'mismatched', rows: [], skipped: 0 };
    }
    if (parsed.type === 'workflow_start') {
      const logWf = currentWorkflow(label(parsed.workflow_name));
      if (logWf && workflow && logWf !== workflow) return { status: 'mismatched', rows: [], skipped: 0 };
      const logWt = normalizePath(parsed.working_path);
      if (logWt && expectedWt && logWt !== expectedWt) return { status: 'mismatched', rows: [], skipped: 0 };
    }
    rows.push(parsed);
  }
  if (rows.length === 0 && skipped > 0) return { status: 'unreadable', rows: [], skipped };
  return { status: skipped > 0 ? 'partial' : 'complete', rows, skipped };
}

// The step an Archon log row belongs to: its own, or the looped step an `-iteration-N` row repeats.
export function normalizeArchonStep(rawStep, record) {
  const step = label(rawStep);
  if (!step) return null;
  if (record?.steps?.[step] || record?.bindings?.[step]) return step;
  const iter = /^(.+)-iteration-\d+$/.exec(step);
  if (iter && (record?.steps?.[iter[1]] || record?.bindings?.[iter[1]])) return iter[1];
  return step;
}

// Parse Codex/non-Claude tool calls and hooks from validated Archon event log rows.
export function parseArchonEvents(rows, record) {
  const byStep = new Map();
  const ensure = (step) => {
    let entry = byStep.get(step);
    if (!entry) {
      entry = { subtasks: new Map(), toolCalls: new Map(), hooks: new Map() };
      byStep.set(step, entry);
    }
    return entry;
  };
  for (const row of rows) {
    if (row.type !== 'provider_event' || !object(row.event)) continue;
    const step = normalizeArchonStep(row.step, record);
    if (!step) continue;
    const ev = row.event;
    const attempt = typeof row.attemptId === 'string' ? row.attemptId : '';
    const ts = parseTimestampMs(row.ts ?? row.observedAt);
    const bucket = ensure(step);

    if (ev.type === 'subtask' && typeof ev.taskId === 'string' && ev.taskId) {
      const key = `${attempt}\0${ev.taskId}`;
      const existing = bucket.subtasks.get(key);
      const isCmd = ev.taskType === 'command_execution' || ev.taskType === 'local_bash';
      if (!existing && !isCmd) continue;
      const call = existing ?? {
        tool: classifyCommand(typeof ev.description === 'string' ? ev.description : ''),
        startTs: null,
        terminal: false,
        failed: false,
        durationMs: null,
      };
      if (!existing) bucket.subtasks.set(key, call);
      if (ev.status === 'started') {
        if (call.startTs === null && ts !== null) call.startTs = ts;
        if (call.tool === 'shell' && typeof ev.description === 'string' && ev.description.trim()) {
          call.tool = classifyCommand(ev.description);
        }
      } else if (ev.status === 'completed' || ev.status === 'failed') {
        if (!call.terminal) {
          call.terminal = true;
          call.failed = ev.status === 'failed';
          const explicit = explicitDurationMs(ev) ?? explicitDurationMs(row);
          if (explicit !== null) call.durationMs = explicit;
          else if (call.startTs !== null && ts !== null && ts >= call.startTs) call.durationMs = ts - call.startTs;
        }
      }
      continue;
    }

    if (ev.type === 'tool_call' && typeof ev.toolCallId === 'string' && ev.toolCallId) {
      const key = `${attempt}\0${ev.toolCallId}`;
      if (!bucket.toolCalls.has(key)) {
        const rawName = typeof ev.name === 'string' ? ev.name : '';
        const tool = rawName === 'Bash'
          ? classifyCommand(String(ev.rawInput?.command ?? ''))
          : safeToolName(rawName);
        bucket.toolCalls.set(key, { tool, startTs: ts, terminal: false, failed: false, durationMs: null });
      }
      continue;
    }

    if (ev.type === 'tool_call_update' && typeof ev.toolCallId === 'string' && ev.toolCallId) {
      const key = `${attempt}\0${ev.toolCallId}`;
      const call = bucket.toolCalls.get(key);
      if (!call || call.terminal) continue;
      if (ev.status === 'completed' || ev.status === 'failed') {
        call.terminal = true;
        call.failed = ev.status === 'failed';
        const explicit = explicitDurationMs(ev) ?? explicitDurationMs(row);
        if (explicit !== null) call.durationMs = explicit;
        else if (call.startTs !== null && ts !== null && ts >= call.startTs) call.durationMs = ts - call.startTs;
      }
      continue;
    }

    if (ev.type === 'hook' && typeof ev.hookId === 'string' && ev.hookId) {
      const key = `${attempt}\0${ev.hookId}`;
      let hook = bucket.hooks.get(key);
      if (!hook) {
        const id = identifyHook({ hookEvent: ev.hookEvent, hookName: ev.hookName, command: ev.command, plugin: ev.plugin }, null, null);
        if (id.component === 'policy' || id.component === 'ponytail') bucket.sessionHookRecorded = true;
        // A terminal-only record proves no start, so it contributes no elapsed sample.
        const isTerminal = ev.status === 'succeeded' || ev.status === 'failed';
        hook = { ...id, startTs: isTerminal ? null : ts, terminal: false, failed: false, durationMs: null };
        bucket.hooks.set(key, hook);
      }
      if (ev.status === 'succeeded' || ev.status === 'failed') {
        if (!hook.terminal) {
          hook.terminal = true;
          hook.failed = ev.status === 'failed' || (Number.isInteger(ev.exitCode) && ev.exitCode !== 0);
          const explicit = explicitDurationMs(ev) ?? explicitDurationMs(row);
          if (explicit !== null) hook.durationMs = explicit;
          else if (hook.startTs !== null && ts !== null && ts >= hook.startTs) hook.durationMs = ts - hook.startTs;
        }
      }
    }
  }

  const out = new Map();
  for (const [step, bucket] of byStep) {
    const calls = [...bucket.subtasks.values(), ...bucket.toolCalls.values()].map(({ tool, terminal, failed, durationMs }) => ({
      tool, terminal, failed, durationMs,
    }));
    const components = [];
    for (const h of bucket.hooks.values()) {
      components.push({
        kind: 'hook', component: h.component, plugin: h.plugin,
        firings: 1, allowances: h.terminal && !h.failed ? 1 : 0, blocks: 0, blockReason: null, rewrites: 0,
        outcomes: h.terminal ? 1 : 0, failures: h.failed ? 1 : 0, durationMs: h.durationMs,
      });
      if (h.plugin) {
        components.push({
          kind: 'plugin', component: h.plugin, plugin: h.plugin,
          uses: 1, outcomes: h.terminal ? 1 : 0, failures: h.failed ? 1 : 0, durationMs: h.durationMs,
        });
      }
    }
    out.set(step, { calls, components, sessionHookRecorded: bucket.sessionHookRecorded === true });
  }
  return out;
}

function identifyHook(a, call, hso) {
  const cmd = typeof a?.command === 'string' ? a.command : '';
  const name = typeof a?.hookName === 'string' ? a.hookName : '';
  const event = typeof a?.hookEvent === 'string' ? a.hookEvent : '';
  const reason = typeof hso?.permissionDecisionReason === 'string' ? hso.permissionDecisionReason : '';
  const context = typeof hso?.additionalContext === 'string' ? hso.additionalContext : '';
  const stdout = typeof a?.stdout === 'string' ? a.stdout : '';

  if (/RTK auto-rewrite/.test(reason) || /(?:^|[\\/\s"'])rtk(?:\.exe)?(?:["']?\s+hook\b)/i.test(cmd) || name.toLowerCase() === 'rtk') {
    return { component: 'rtk', plugin: null };
  }
  if (/hb-read-guard|read-guard/i.test(cmd) || /read-guard/i.test(name)
    || (hso?.permissionDecision === 'deny' && /has \d+ lines \(limit \d+\)|Read a range with offset and limit/i.test(reason))) {
    return { component: 'read-guard', plugin: 'hb-read-guard' };
  }
  if (/hb-shell-guard|shell-guard/i.test(cmd) || /shell-guard/i.test(name)
    || (hso?.permissionDecision === 'deny' && /Refused: this (?:ends a process|rewrites git state|deletes recursively)/i.test(reason))) {
    return { component: 'shell-guard', plugin: 'hb-shell-guard' };
  }
  if (/hb-core[\\/].*session-start|session-start\.mjs/i.test(cmd) || /(?:hb-core|policy)/i.test(name)
    || (event === 'SessionStart' && /# Effective harness policy/.test(context))) {
    return { component: 'policy', plugin: 'hb-core' };
  }
  if (/ponytail/i.test(cmd) || /ponytail/i.test(name)
    || ((event === 'SessionStart' || event === 'SubagentStart' || event === 'UserPromptSubmit')
      && (/# Ponytail\b|You are a lazy senior developer|PONYTAIL/i.test(context) || /# Ponytail\b|You are a lazy senior developer|PONYTAIL/i.test(stdout)))) {
    return { component: 'ponytail', plugin: 'hb-ponytail' };
  }
  return { component: 'project-hook', plugin: safePluginName(a?.plugin) };
}

// Parse owned Claude transcript rows into tool calls, hook/skill/plugin events and component load coverage.
// The skills and plugins one Claude transcript row lists as loaded (a skill or plugin listing, or the session's init
// record), named as `hb metrics` names them. The run detail of hb ui shows the same.
export function claudeLoads(row) {
  const out = { skills: [], plugins: [], skillsListed: false, pluginsListed: false };
  const plugin = (e) => safePluginName(typeof e === 'string' ? e : (e?.name ?? e?.source));
  const addSkills = (list, pick) => { out.skillsListed = true; for (const e of list) { const n = pick(e); if (typeof n === 'string') out.skills.push(safeSkillName(n)); } };
  const addPlugins = (list) => { out.pluginsListed = true; for (const e of list) { const p = plugin(e); if (p) out.plugins.push(p); } };
  if (row?.attachment?.type === 'skill_listing' && Array.isArray(row.attachment.names)) addSkills(row.attachment.names, (n) => n);
  if (row?.attachment?.type === 'plugin_listing' && Array.isArray(row.attachment.plugins)) addPlugins(row.attachment.plugins);
  if (row?.type === 'system' && row.subtype === 'init') {
    if (Array.isArray(row.skills)) addSkills(row.skills, (e) => (typeof e === 'string' ? e : e?.name));
    if (Array.isArray(row.plugins)) addPlugins(row.plugins);
  }
  return out;
}

export function parseClaudeEvents(rows) {
  const calls = new Map();
  let skillLoadsCovered = false;
  let pluginLoadsCovered = false;
  let sessionHookRecorded = false;
  const loadedSkills = new Set();
  const loadedPlugins = new Set();

  for (const row of rows) {
    if (!object(row)) continue;
    const loads = claudeLoads(row);
    if (loads.skillsListed) skillLoadsCovered = true;
    if (loads.pluginsListed) pluginLoadsCovered = true;
    for (const n of loads.skills) loadedSkills.add(n);
    for (const p of loads.plugins) loadedPlugins.add(p);
    const ts = parseTimestampMs(row.timestamp);
    for (const b of blocksOf(row)) {
      if (b?.type !== 'tool_use' || typeof b.id !== 'string' || !b.id || calls.has(b.id)) continue;
      const rawName = typeof b.name === 'string' ? b.name : '';
      const bashCommand = rawName === 'Bash' ? String(b.input?.command ?? '') : null;
      const skillName = rawName === 'Skill' ? String(b.input?.skill ?? '') : null;
      const tool = rawName === 'Bash' ? classifyCommand(bashCommand) : safeToolName(rawName);
      calls.set(b.id, {
        id: b.id, rawName, tool, bashCommand, skillName, startTs: ts,
        terminal: false, failed: false, durationMs: null,
      });
    }
  }

  // Match tool_result blocks strictly to owned tool_use IDs.
  for (const row of rows) {
    if (!object(row)) continue;
    const ts = parseTimestampMs(row.timestamp);
    for (const b of blocksOf(row)) {
      if (b?.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
      const call = calls.get(b.tool_use_id);
      if (!call || call.terminal) continue;
      call.terminal = true;
      call.failed = b.is_error === true;
      const explicit = explicitDurationMs(b) ?? explicitDurationMs(row.toolUseResult) ?? explicitDurationMs(row);
      if (explicit !== null) call.durationMs = explicit;
      else if (call.startTs !== null && ts !== null && ts >= call.startTs) call.durationMs = ts - call.startTs;
    }
  }

  const components = [];
  for (const call of calls.values()) {
    if (call.rawName !== 'Skill') continue;
    const skill = safeSkillName(call.skillName);
    const plugin = pluginForSkill(skill);
    components.push({
      kind: 'skill', component: skill, plugin,
      uses: 1, outcomes: call.terminal ? 1 : 0, failures: call.terminal && call.failed ? 1 : 0, durationMs: call.durationMs,
    });
    if (plugin) {
      components.push({
        kind: 'plugin', component: plugin, plugin,
        uses: 1, outcomes: call.terminal ? 1 : 0, failures: call.terminal && call.failed ? 1 : 0, durationMs: call.durationMs,
      });
    }
  }

  const seenHooks = new Set();
  for (const row of rows) {
    const h = claudeHookOutcome(row, calls);
    if (!h) continue;
    if (typeof row.uuid === 'string' && row.uuid) {
      if (seenHooks.has(row.uuid)) continue;
      seenHooks.add(row.uuid);
    }
    const { component, plugin, durationMs } = h;
    if (component === 'policy' || component === 'ponytail') sessionHookRecorded = true;
    components.push({
      kind: 'hook', component, plugin,
      firings: 1,
      allowances: h.allowed ? 1 : 0,
      blocks: h.blocked ? 1 : 0,
      blockReason: h.blockReason,
      rewrites: h.rewrote ? 1 : 0,
      outcomes: 1,
      failures: h.failed ? 1 : 0,
      durationMs,
    });
    if (plugin) {
      components.push({
        kind: 'plugin', component: plugin, plugin,
        uses: 1, outcomes: 1, failures: h.failed ? 1 : 0, durationMs,
      });
    }
  }

  return {
    calls: [...calls.values()].map(({ tool, terminal, failed, durationMs }) => ({ tool, terminal, failed, durationMs })),
    components,
    loadedSkills: [...loadedSkills].sort(),
    loadedPlugins: [...loadedPlugins].sort(),
    sessionHookRecorded,
    componentLoadCoverage: {
      skills: skillLoadsCovered ? 'complete' : 'unavailable',
      plugins: pluginLoadsCovered ? 'complete' : 'unavailable',
    },
  };
}

// One Claude transcript hook record: its component and outcome as `hb metrics` counts them (the run detail of hb ui shows
// the same). `calls` maps the step's own tool_use ids to `{ bashCommand }`; null for a row that is not a hook record or
// names a tool call the step does not own.
export function claudeHookOutcome(row, calls) {
  if (!object(row)) return null;
  const isAttachmentHook = object(row.attachment) && HOOK_ATTACHMENT_TYPES.has(row.attachment.type);
  const isSystemHook = row.type === 'system' && row.subtype === 'hook_response';
  if (!isAttachmentHook && !isSystemHook) return null;
  const a = isAttachmentHook ? row.attachment : {
    type: Number.isInteger(row.exit_code) && row.exit_code !== 0 ? 'hook_error' : 'hook_success',
    hookEvent: row.hook_event ?? row.hookEvent,
    hookName: row.hook_name ?? row.hookName,
    command: row.command,
    toolUseID: row.toolUseID,
    stdout: row.output ?? row.stdout,
    exitCode: row.exit_code ?? row.exitCode,
    durationMs: explicitDurationMs(row),
    plugin: row.plugin,
  };
  const toolUseID = typeof a.toolUseID === 'string' && a.toolUseID ? a.toolUseID : null;
  if (toolUseID && !calls.has(toolUseID)) return null;
  const call = toolUseID ? calls.get(toolUseID) : null;
  let parsedStdout = null;
  if (typeof a.stdout === 'string' && a.stdout.trim()) {
    try { parsedStdout = JSON.parse(a.stdout); } catch { /* raw stdout, e.g. Ponytail SessionStart */ }
  }
  const hso = object(parsedStdout?.hookSpecificOutput) ? parsedStdout.hookSpecificOutput : null;
  const { component, plugin } = identifyHook(a, call, hso);
  const updatedCmd = hso?.updatedInput?.command;
  const isRtkRewrite = component === 'rtk'
    && /RTK auto-rewrite/.test(hso?.permissionDecisionReason ?? '')
    && typeof updatedCmd === 'string'
    && (call?.bashCommand == null || updatedCmd !== call.bashCommand);
  const isOtherRewrite = component !== 'rtk'
    && object(hso?.updatedInput) && Object.keys(hso.updatedInput).length > 0
    && hso?.permissionDecision !== 'deny';
  const isBlock = hso?.permissionDecision === 'deny' || a.type === 'hook_blocking_error';
  const isFailure = !isBlock && (a.type === 'hook_error' || a.type === 'hook_non_blocking_error'
    || (Number.isInteger(a.exitCode) && a.exitCode !== 0)
    || (Number.isInteger(a.exit_code) && a.exit_code !== 0));
  const isAllow = !isRtkRewrite && !isOtherRewrite && !isBlock && !isFailure
    && (hso?.permissionDecision === 'allow' || (a.hookEvent === 'PreToolUse' && a.type === 'hook_success'));
  const reasonText = hso?.permissionDecisionReason ?? a.stderr ?? '';
  return {
    component, plugin, hookName: label(a.hookName), hookEvent: label(a.hookEvent), toolUseID,
    allowed: isAllow, blocked: isBlock, rewrote: isRtkRewrite || isOtherRewrite, failed: isFailure,
    blockReason: isBlock ? classifyBlockReason(component, reasonText, a.type) : null,
    reasonText: isBlock && typeof reasonText === 'string' ? reasonText : null,
    updatedCommand: isRtkRewrite ? updatedCmd : null,
    durationMs: explicitDurationMs(a) ?? explicitDurationMs(row),
  };
}

// Where a run's Claude transcripts are: its transcript folder and, for a cross-run resume, the source run's sessions.
export function claudeSources(record, claudeConfig, home = os.homedir()) {
  const claudeDir = label(record?.claudeConfig?.dir) ?? label(claudeConfig?.dir) ?? path.join(home, '.claude');
  const workingPath = label(record?.workingPath);
  const claudeFolder = workingPath && path.isAbsolute(claudeDir) ? transcriptFolder(workingPath, claudeDir) : null;
  const crossSources = {};
  if (record?.recovery?.action === 'resume' && object(record.recovery.source)) {
    const src = record.recovery.source;
    const srcIds = (Array.isArray(src.sessionIds) && src.sessionIds.length ? src.sessionIds : [src.sessionId])
      .filter((id) => typeof id === 'string' && id);
    const srcClaudeDir = label(src.claudeConfig?.dir) ?? claudeDir;
    const srcWt = label(src.workingPath);
    crossSources.implement = {
      run: src.run ?? 'unknown',
      sessionIds: srcIds,
      folder: srcWt && path.isAbsolute(srcClaudeDir) ? transcriptFolder(srcWt, srcClaudeDir) : null,
    };
  }
  return { folder: claudeFolder, crossSources };
}

// One Claude step's own transcript rows, read only from the sessions its run record names (readStepTranscripts).
export function readClaudeStep(stepId, record, { folder, crossSources }, onPath) {
  const stepsObj = object(record?.steps) ? record.steps : {};
  const bindingsObj = object(record?.bindings) ? record.bindings : {};
  const rawStep = object(stepsObj[stepId]) ? stepsObj[stepId] : null;
  const stepsForRead = rawStep ? stepsObj : {
    ...stepsObj,
    [stepId]: {
      provider: 'claude',
      state: 'completed',
      sessionIds: Array.isArray(bindingsObj[stepId]?.sessions) ? bindingsObj[stepId].sessions : [],
      origin: 'unrecorded',
      resumeFrom: null,
    },
  };
  return readStepTranscripts(stepId, stepsForRead, folder, crossSources, { validateSession: true, onPath });
}

// `onPath` is told every transcript and log path the call looks at, before it does (DH-1924).
export function collectRunToolEvidence({ run, workflow, task, artifacts, record, claudeConfig, home = os.homedir(), onPath }) {
  const stepsObj = object(record?.steps) ? record.steps : {};
  const bindingsObj = object(record?.bindings) ? record.bindings : {};
  const stepNames = new Set([...Object.keys(stepsObj), ...Object.keys(bindingsObj)]);

  // Determine whether we need the Archon log (any non-Claude step, or no step map at all).
  let needArchon = stepNames.size === 0;
  for (const name of stepNames) {
    const b = resolveStepBinding(name, record);
    if (b.provider && b.provider !== 'claude') needArchon = true;
  }
  const archonLog = needArchon ? readArchonLog(artifacts, run, workflow, record?.workingPath ?? null, onPath) : null;
  const archonEvents = archonLog && (archonLog.status === 'complete' || archonLog.status === 'partial')
    ? parseArchonEvents(archonLog.rows, record)
    : new Map();
  for (const name of archonEvents.keys()) stepNames.add(name);

  const claude = claudeSources(record, claudeConfig, home);

  const stepEvidence = [];
  const sourceStats = {
    archonLogs: { complete: 0, partial: 0, missing: 0, unreadable: 0, mismatched: 0 },
    claudeSessions: { complete: 0, partial: 0, missing: 0, unreadable: 0, mismatched: 0, incompleteResumeSource: 0 },
  };
  let archonCounted = false;
  const countArchonOnce = () => {
    if (archonCounted || !archonLog) return;
    archonCounted = true;
    if (Object.hasOwn(sourceStats.archonLogs, archonLog.status)) sourceStats.archonLogs[archonLog.status]++;
  };

  const orderedSteps = [...stepNames].sort();
  if (!orderedSteps.length) {
    countArchonOnce();
    const status = archonLog?.status ?? 'missing';
    const sourceCoverage = status === 'complete' ? 'complete' : status === 'partial' ? 'partial' : 'unavailable';
    stepEvidence.push({
      run, workflow, task, step: null, provider: null, model: null, effort: null,
      sourceKind: archonLog ? 'archon-log' : 'none',
      sourceStatus: status,
      sourceCoverage,
      skippedLines: archonLog?.skipped ?? 0,
      missingSessions: 0,
      calls: [],
      components: [],
      loadedSkills: [],
      loadedPlugins: [],
      componentLoadCoverage: { skills: 'unavailable', plugins: 'unavailable' },
      componentFiringCoverage: { preTool: sourceCoverage, session: 'unavailable' },
    });
    return { steps: stepEvidence, sourceStats };
  }

  for (const stepId of orderedSteps) {
    const rawStep = object(stepsObj[stepId]) ? stepsObj[stepId] : null;
    const binding = resolveStepBinding(stepId, record);
    // Skip non-model bash steps with no provider unless Archon logged provider events for them.
    if (!binding.provider && !archonEvents.has(stepId)) continue;
    // Skip steps that never ran.
    if (rawStep?.state === 'skipped' && !(Array.isArray(rawStep.sessionIds) && rawStep.sessionIds.length) && !archonEvents.has(stepId)) {
      continue;
    }

    if (binding.provider === 'claude') {
      const read = readClaudeStep(stepId, record, claude, onPath);
      if (read.status === 'not-run') continue;
      if (read.status === 'complete') sourceStats.claudeSessions.complete++;
      else if (read.status === 'partial') sourceStats.claudeSessions.partial++;
      else if (read.status === 'missing') sourceStats.claudeSessions.missing++;
      else if (read.status === 'unreadable' || read.status === 'origin-unrecorded') sourceStats.claudeSessions.unreadable++;
      else if (read.status === 'mismatched') sourceStats.claudeSessions.mismatched++;
      else if (read.status === 'incomplete-resume-source') sourceStats.claudeSessions.incompleteResumeSource++;
      const parsed = (read.coverage === 'complete' || read.coverage === 'partial')
        ? parseClaudeEvents(read.rows)
        : { calls: [], components: [], loadedSkills: [], loadedPlugins: [], componentLoadCoverage: { skills: 'unavailable', plugins: 'unavailable' } };
      stepEvidence.push({
        run, workflow, task, step: stepId, ...binding,
        sourceKind: 'claude-transcript',
        sourceStatus: read.status,
        sourceCoverage: read.coverage,
        skippedLines: read.skippedLines,
        missingSessions: read.missingSessions,
        ...parsed,
        componentFiringCoverage: { preTool: read.coverage, session: parsed.sessionHookRecorded ? read.coverage : 'unavailable' },
      });
    } else {
      countArchonOnce();
      const status = archonLog?.status ?? 'missing';
      const sourceCoverage = status === 'complete' ? 'complete' : status === 'partial' ? 'partial' : 'unavailable';
      const parsed = (sourceCoverage === 'complete' || sourceCoverage === 'partial')
        ? (archonEvents.get(stepId) ?? { calls: [], components: [] })
        : { calls: [], components: [] };
      stepEvidence.push({
        run, workflow, task, step: stepId, ...binding,
        sourceKind: 'archon-log',
        sourceStatus: status,
        sourceCoverage,
        skippedLines: archonLog?.skipped ?? 0,
        missingSessions: 0,
        calls: parsed.calls,
        components: parsed.components,
        loadedSkills: [],
        loadedPlugins: [],
        componentLoadCoverage: { skills: 'unavailable', plugins: 'unavailable' },
        componentFiringCoverage: { preTool: sourceCoverage, session: parsed.sessionHookRecorded ? sourceCoverage : 'unavailable' },
      });
    }
  }
  return { steps: stepEvidence, sourceStats };
}

function combineCoverage(statuses) {
  if (!statuses.length) return 'unavailable';
  const hasComplete = statuses.includes('complete');
  const hasPartial = statuses.includes('partial');
  const hasUnavailable = statuses.includes('unavailable');
  if (hasComplete && !hasPartial && !hasUnavailable) return 'complete';
  if (hasComplete || hasPartial) return 'partial';
  return 'unavailable';
}

function makeCallBucket() {
  return { calls: 0, failures: 0, outcomes: 0, samples: [], coverages: [] };
}

function addCall(bucket, call) {
  bucket.calls++;
  if (call.terminal) {
    bucket.outcomes++;
    if (call.failed) bucket.failures++;
  }
  if (call.durationMs !== null) bucket.samples.push(call.durationMs);
}

function finalizeCallBucket(bucket, externalGap = false) {
  const baseCov = bucket.coverages.length ? combineCoverage(bucket.coverages) : (externalGap ? 'unavailable' : 'complete');
  const sourceCoverage = externalGap && baseCov === 'complete' ? (bucket.calls > 0 ? 'partial' : 'unavailable') : baseCov;
  if (sourceCoverage === 'unavailable') {
    return {
      calls: null, failures: null, outcomes: null, totalMs: null, medianMs: null, timingSamples: 0,
      sourceCoverage: 'unavailable', outcomeCoverage: 'unavailable', timingCoverage: 'unavailable',
    };
  }
  const timingSamples = bucket.samples.length;
  const totalMs = timingSamples ? roundMs(bucket.samples.reduce((sum, n) => sum + n, 0)) : null;
  const med = medianMs(bucket.samples);
  const outcomeCoverage = bucket.calls === 0 || bucket.outcomes === bucket.calls ? 'complete'
    : bucket.outcomes > 0 ? 'partial' : 'unavailable';
  const timingCoverage = bucket.calls === 0 || timingSamples === bucket.calls ? 'complete'
    : timingSamples > 0 ? 'partial' : 'unavailable';
  return {
    calls: bucket.calls,
    failures: bucket.failures,
    outcomes: bucket.outcomes,
    totalMs,
    medianMs: med,
    timingSamples,
    sourceCoverage,
    outcomeCoverage,
    timingCoverage,
  };
}

function makeComponentBucket(kind, component, plugin) {
  return {
    kind, component, plugin,
    loads: 0, uses: 0, firings: 0, allowances: 0, blocks: 0, blockReasons: {}, rewrites: 0,
    failures: 0, outcomes: 0, samples: [], coverages: [], loadCoverages: [],
  };
}

function finalizeComponentBucket(bucket) {
  const sourceCoverage = combineCoverage(bucket.coverages);
  const timingSamples = bucket.samples.length;
  const totalMs = timingSamples ? roundMs(bucket.samples.reduce((sum, n) => sum + n, 0)) : null;
  const med = medianMs(bucket.samples);
  const isHook = bucket.kind === 'hook';
  const loadCoverage = isHook ? 'not-applicable' : combineCoverage(bucket.loadCoverages);
  const events = isHook ? bucket.firings : bucket.uses;
  const outcomeCoverage = events === 0 || bucket.outcomes === events ? 'complete'
    : bucket.outcomes > 0 ? 'partial' : 'unavailable';
  const timingCoverage = events === 0 || timingSamples === events ? 'complete'
    : timingSamples > 0 ? 'partial' : 'unavailable';
  const blockReasons = Object.fromEntries(Object.entries(bucket.blockReasons).sort(([a], [b]) => cmpStr(a, b)));
  return {
    kind: bucket.kind,
    component: bucket.component,
    plugin: bucket.plugin,
    loads: isHook ? null : (loadCoverage === 'unavailable' ? null : bucket.loads),
    uses: isHook ? null : (sourceCoverage === 'unavailable' ? null : bucket.uses),
    firings: isHook ? (sourceCoverage === 'unavailable' ? null : bucket.firings) : null,
    allowances: isHook ? (sourceCoverage === 'unavailable' ? null : bucket.allowances) : null,
    blocks: isHook ? (sourceCoverage === 'unavailable' ? null : bucket.blocks) : null,
    blockReasons: isHook ? blockReasons : {},
    rewrites: isHook ? (sourceCoverage === 'unavailable' ? null : bucket.rewrites) : null,
    failures: sourceCoverage === 'unavailable' ? null : bucket.failures,
    outcomes: sourceCoverage === 'unavailable' ? null : bucket.outcomes,
    totalMs,
    medianMs: med,
    timingSamples,
    sourceCoverage,
    loadCoverage,
    outcomeCoverage,
    timingCoverage,
  };
}

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const compareNullable = (a, b) => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return cmpStr(String(a), String(b));
};

export function summarizeProjectEvidence(runs) {
  const archonLogs = { complete: 0, partial: 0, missing: 0, unreadable: 0, mismatched: 0 };
  const claudeSessions = { complete: 0, partial: 0, missing: 0, unreadable: 0, mismatched: 0, incompleteResumeSource: 0 };
  const skillLoadCov = [];
  const pluginLoadCov = [];
  for (const r of runs) {
    const ev = r.toolEvidence;
    if (!ev) continue;
    for (const k of Object.keys(archonLogs)) archonLogs[k] += ev.sourceStats.archonLogs[k] ?? 0;
    for (const k of Object.keys(claudeSessions)) claudeSessions[k] += ev.sourceStats.claudeSessions[k] ?? 0;
    for (const s of ev.steps) {
      skillLoadCov.push(s.componentLoadCoverage.skills);
      pluginLoadCov.push(s.componentLoadCoverage.plugins);
    }
  }
  return {
    archonLogs,
    claudeSessions,
    componentLoads: {
      skills: combineCoverage(skillLoadCov),
      plugins: combineCoverage(pluginLoadCov),
    },
  };
}

export function aggregateToolWindow({ runs, coverage }, [since, until], by, { groupKeyOf, groupDimensionsOf }) {
  const entries = runs.filter((r) => since <= r.startedAt && r.startedAt < until);
  const runGaps = coverage.journal.status !== 'readable' || coverage.journal.invalid > 0
    || Object.values(coverage.runRecords).some((count) => count > 0);

  const totalBucket = makeCallBucket();
  const byWorkflow = new Map();
  const byGroup = new Map();
  const byTool = new Map();
  const byRun = new Map();
  const byTask = new Map();
  const byStep = new Map();
  const byStepTool = new Map();
  const byBinding = new Map();
  const componentBuckets = new Map();
  const evidenceCoverage = [];

  const allSkillLoadCov = [];
  const allPluginLoadCov = [];
  const totalComponents = {
    firings: 0, loads: 0, uses: 0,
    sourceCoverages: [], firingCoverages: [], skillLoadCoverages: [], pluginLoadCoverages: [],
  };
  const wfComponents = new Map();
  const groupComponents = new Map();

  const ensureMap = (map, key, factory) => {
    let v = map.get(key);
    if (!v) { v = factory(); map.set(key, v); }
    return v;
  };
  const ensureCompSummary = (map, key) => ensureMap(map, key, () => ({
    firings: 0, loads: 0, uses: 0, sourceCoverages: [], firingCoverages: [], skillLoadCoverages: [], pluginLoadCoverages: [],
  }));

  for (const run of entries) {
    const ev = run.toolEvidence;
    const steps = ev?.steps ?? [];
    const gKey = by ? groupKeyOf(run) : undefined;

    for (const s of steps) {
      totalBucket.coverages.push(s.sourceCoverage);
      const wfBucket = ensureMap(byWorkflow, run.workflow, makeCallBucket);
      wfBucket.coverages.push(s.sourceCoverage);
      const grpBucket = by ? ensureMap(byGroup, gKey, makeCallBucket) : null;
      if (grpBucket) grpBucket.coverages.push(s.sourceCoverage);

      const runEntry = ensureMap(byRun, run.run, () => ({ run: run.run, workflow: run.workflow, task: run.task, bucket: makeCallBucket() }));
      runEntry.bucket.coverages.push(s.sourceCoverage);

      const taskEntry = ensureMap(byTask, run.task ?? null, () => ({ task: run.task ?? null, bucket: makeCallBucket() }));
      taskEntry.bucket.coverages.push(s.sourceCoverage);

      const stepKey = JSON.stringify([run.workflow, s.step, s.provider, s.model, s.effort]);
      const stepEntry = ensureMap(byStep, stepKey, () => ({
        workflow: run.workflow, step: s.step, provider: s.provider, model: s.model, effort: s.effort, bucket: makeCallBucket(),
      }));
      stepEntry.bucket.coverages.push(s.sourceCoverage);

      const bindKey = JSON.stringify([s.provider, s.model, s.effort]);
      const bindEntry = ensureMap(byBinding, bindKey, () => ({
        provider: s.provider, model: s.model, effort: s.effort, bucket: makeCallBucket(),
      }));
      bindEntry.bucket.coverages.push(s.sourceCoverage);

      const stepLocal = makeCallBucket();
      stepLocal.coverages.push(s.sourceCoverage);

      for (const call of s.calls) {
        addCall(totalBucket, call);
        addCall(wfBucket, call);
        if (grpBucket) addCall(grpBucket, call);
        addCall(runEntry.bucket, call);
        addCall(taskEntry.bucket, call);
        addCall(stepEntry.bucket, call);
        addCall(bindEntry.bucket, call);
        addCall(stepLocal, call);

        const toolBucket = ensureMap(byTool, call.tool, makeCallBucket);
        toolBucket.coverages.push(s.sourceCoverage);
        addCall(toolBucket, call);

        const stKey = JSON.stringify([run.workflow, s.step, s.provider, s.model, s.effort, call.tool]);
        const stEntry = ensureMap(byStepTool, stKey, () => ({
          workflow: run.workflow, step: s.step, provider: s.provider, model: s.model, effort: s.effort, tool: call.tool, bucket: makeCallBucket(),
        }));
        stEntry.bucket.coverages.push(s.sourceCoverage);
        addCall(stEntry.bucket, call);
      }

      const finLocal = finalizeCallBucket(stepLocal);
      evidenceCoverage.push({
        run: run.run,
        workflow: run.workflow,
        task: run.task ?? null,
        step: s.step,
        provider: s.provider,
        model: s.model,
        effort: s.effort,
        sourceKind: s.sourceKind,
        sourceStatus: s.sourceStatus,
        sourceCoverage: s.sourceCoverage,
        calls: finLocal.calls,
        skippedLines: s.skippedLines,
        missingSessions: s.missingSessions,
        outcomeCoverage: finLocal.outcomeCoverage,
        timingCoverage: finLocal.timingCoverage,
        componentLoadCoverage: s.componentLoadCoverage,
        componentFiringCoverage: s.componentFiringCoverage,
      });

      // Component accounting
      allSkillLoadCov.push(s.componentLoadCoverage.skills);
      allPluginLoadCov.push(s.componentLoadCoverage.plugins);
      const wfComp = ensureCompSummary(wfComponents, run.workflow);
      const grpComp = by ? ensureCompSummary(groupComponents, gKey) : null;
      for (const summary of [totalComponents, wfComp, ...(grpComp ? [grpComp] : [])]) {
        summary.sourceCoverages.push(s.sourceCoverage);
        summary.firingCoverages.push(s.componentFiringCoverage.preTool, s.componentFiringCoverage.session);
        summary.skillLoadCoverages.push(s.componentLoadCoverage.skills);
        summary.pluginLoadCoverages.push(s.componentLoadCoverage.plugins);
      }

      for (const skill of s.loadedSkills) {
        const plugin = pluginForSkill(skill);
        const cKey = JSON.stringify(['skill', skill, plugin]);
        const cb = ensureMap(componentBuckets, cKey, () => makeComponentBucket('skill', skill, plugin));
        cb.coverages.push(s.sourceCoverage);
        cb.loadCoverages.push(s.componentLoadCoverage.skills);
        cb.loads++;
        totalComponents.loads++;
        wfComp.loads++;
        if (grpComp) grpComp.loads++;
      }
      for (const plugin of s.loadedPlugins) {
        const cKey = JSON.stringify(['plugin', plugin, plugin]);
        const cb = ensureMap(componentBuckets, cKey, () => makeComponentBucket('plugin', plugin, plugin));
        cb.coverages.push(s.sourceCoverage);
        cb.loadCoverages.push(s.componentLoadCoverage.plugins);
        cb.loads++;
        totalComponents.loads++;
        wfComp.loads++;
        if (grpComp) grpComp.loads++;
      }
      for (const c of s.components) {
        const cKey = JSON.stringify([c.kind, c.component, c.plugin ?? null]);
        const cb = ensureMap(componentBuckets, cKey, () => makeComponentBucket(c.kind, c.component, c.plugin ?? null));
        cb.coverages.push(s.sourceCoverage);
        if (c.kind === 'skill') cb.loadCoverages.push(s.componentLoadCoverage.skills);
        else if (c.kind === 'plugin') cb.loadCoverages.push(s.componentLoadCoverage.plugins);
        if (c.firings) {
          cb.firings += c.firings;
          totalComponents.firings += c.firings;
          wfComp.firings += c.firings;
          if (grpComp) grpComp.firings += c.firings;
        }
        if (c.uses) {
          cb.uses += c.uses;
          totalComponents.uses += c.uses;
          wfComp.uses += c.uses;
          if (grpComp) grpComp.uses += c.uses;
        }
        if (c.allowances) cb.allowances += c.allowances;
        if (c.blocks) cb.blocks += c.blocks;
        if (c.blockReason) cb.blockReasons[c.blockReason] = (cb.blockReasons[c.blockReason] ?? 0) + 1;
        if (c.rewrites) cb.rewrites += c.rewrites;
        if (c.outcomes) cb.outcomes += c.outcomes;
        if (c.failures) cb.failures += c.failures;
        if (c.durationMs !== null && c.durationMs !== undefined) cb.samples.push(c.durationMs);
      }
    }
  }

  const tools = [...byTool.entries()]
    .sort(([a], [b]) => cmpStr(a, b))
    .map(([tool, bucket]) => ({ tool, ...finalizeCallBucket(bucket, runGaps) }));

  const runsRollup = [...byRun.values()]
    .sort((a, b) => cmpStr(a.run, b.run))
    .map(({ run, workflow, task, bucket }) => ({ run, workflow, task, ...finalizeCallBucket(bucket, runGaps) }));

  const tasksRollup = [...byTask.values()]
    .sort((a, b) => compareNullable(a.task, b.task))
    .map(({ task, bucket }) => ({ task, ...finalizeCallBucket(bucket, runGaps) }));

  const stepsRollup = [...byStep.values()]
    .sort((a, b) => cmpStr(a.workflow, b.workflow)
      || compareNullable(a.step, b.step)
      || compareNullable(a.provider, b.provider)
      || compareNullable(a.model, b.model)
      || compareNullable(a.effort, b.effort))
    .map(({ workflow, step, provider, model, effort, bucket }) => ({
      workflow, step, provider, model, effort, ...finalizeCallBucket(bucket, runGaps),
    }));

  const stepToolsRollup = [...byStepTool.values()]
    .sort((a, b) => cmpStr(a.workflow, b.workflow)
      || compareNullable(a.step, b.step)
      || compareNullable(a.provider, b.provider)
      || compareNullable(a.model, b.model)
      || compareNullable(a.effort, b.effort)
      || cmpStr(a.tool, b.tool))
    .map(({ workflow, step, provider, model, effort, tool, bucket }) => ({
      workflow, step, provider, model, effort, tool, ...finalizeCallBucket(bucket, runGaps),
    }));

  const bindingsRollup = [...byBinding.values()]
    .sort((a, b) => compareNullable(a.provider, b.provider)
      || compareNullable(a.model, b.model)
      || compareNullable(a.effort, b.effort))
    .map(({ provider, model, effort, bucket }) => ({
      provider, model, effort, ...finalizeCallBucket(bucket, runGaps),
    }));

  const groupKeys = by
    ? [...byGroup.keys()].filter((k) => k !== null).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    : [];
  if (by && byGroup.has(null)) groupKeys.push(null);
  const groupsRollup = groupKeys.map((key) => ({
    dimensions: groupDimensionsOf(key),
    ...finalizeCallBucket(byGroup.get(key), runGaps),
  }));

  const kindOrder = { hook: 0, skill: 1, plugin: 2 };
  const components = [...componentBuckets.values()]
    .map(finalizeComponentBucket)
    .sort((a, b) => (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9)
      || cmpStr(a.component, b.component)
      || compareNullable(a.plugin, b.plugin));

  evidenceCoverage.sort((a, b) => cmpStr(a.run, b.run) || compareNullable(a.step, b.step));

  // Catalogue scalar rows (Total, Workflow, and --by groups) for DH-1161's unified window.rows
  const catalogueRows = [];
  const pushToolCatalogueRows = (dimensions, bucket, externalGap = false) => {
    const fin = finalizeCallBucket(bucket, externalGap);
    const complete = fin.sourceCoverage === 'complete';
    catalogueRows.push(
      { measureId: 'tools.calls', dimensions, value: fin.calls, sampleSize: fin.calls ?? 0, eligibleCount: complete ? fin.calls : null, sourceCoverage: fin.sourceCoverage },
      { measureId: 'tools.failures', dimensions, value: fin.failures, sampleSize: fin.outcomes ?? 0, eligibleCount: complete && fin.outcomeCoverage === 'complete' ? fin.calls : null, sourceCoverage: fin.sourceCoverage === 'unavailable' ? 'unavailable' : fin.outcomeCoverage },
      { measureId: 'tools.duration_ms.total', dimensions, value: fin.totalMs, sampleSize: fin.timingSamples, eligibleCount: complete && fin.timingCoverage === 'complete' ? fin.calls : null, sourceCoverage: fin.sourceCoverage === 'unavailable' ? 'unavailable' : fin.timingCoverage },
      { measureId: 'tools.duration_ms.median', dimensions, value: fin.medianMs, sampleSize: fin.timingSamples, eligibleCount: complete && fin.timingCoverage === 'complete' ? fin.calls : null, sourceCoverage: fin.sourceCoverage === 'unavailable' ? 'unavailable' : fin.timingCoverage },
    );
  };
  const pushComponentCatalogueRows = (dimensions, summary, externalGap = false) => {
    const baseSrc = summary.sourceCoverages.length ? combineCoverage(summary.sourceCoverages) : (externalGap ? 'unavailable' : 'complete');
    const srcCov = externalGap && baseSrc === 'complete' ? (summary.firings + summary.uses > 0 ? 'partial' : 'unavailable') : baseSrc;
    const baseFire = summary.firingCoverages.length ? combineCoverage(summary.firingCoverages) : (externalGap ? 'unavailable' : 'complete');
    const fireCov = externalGap && baseFire === 'complete' ? (summary.firings > 0 ? 'partial' : 'unavailable') : baseFire;
    const baseLoad = summary.skillLoadCoverages.length || summary.pluginLoadCoverages.length
      ? combineCoverage([...summary.skillLoadCoverages, ...summary.pluginLoadCoverages])
      : (externalGap ? 'unavailable' : 'complete');
    const loadCov = externalGap && baseLoad === 'complete' ? (summary.loads > 0 ? 'partial' : 'unavailable') : baseLoad;
    catalogueRows.push(
      { measureId: 'components.firings', dimensions, value: fireCov === 'unavailable' ? null : summary.firings, sampleSize: summary.firings, eligibleCount: fireCov === 'complete' ? summary.firings : null, sourceCoverage: fireCov },
      { measureId: 'components.loads', dimensions, value: loadCov === 'unavailable' ? null : summary.loads, sampleSize: summary.loads, eligibleCount: loadCov === 'complete' ? summary.loads : null, sourceCoverage: loadCov },
      { measureId: 'components.uses', dimensions, value: srcCov === 'unavailable' ? null : summary.uses, sampleSize: summary.uses, eligibleCount: srcCov === 'complete' ? summary.uses : null, sourceCoverage: srcCov },
    );
  };

  pushToolCatalogueRows({}, totalBucket, runGaps);
  for (const wf of [...byWorkflow.keys()].sort()) pushToolCatalogueRows({ workflow: wf }, byWorkflow.get(wf), runGaps);
  for (const key of groupKeys) pushToolCatalogueRows(groupDimensionsOf(key), byGroup.get(key), runGaps);

  pushComponentCatalogueRows({}, totalComponents, runGaps);
  for (const wf of [...wfComponents.keys()].sort()) pushComponentCatalogueRows({ workflow: wf }, wfComponents.get(wf), runGaps);
  for (const key of groupKeys) pushComponentCatalogueRows(groupDimensionsOf(key), groupComponents.get(key), runGaps);

  return {
    catalogueRows,
    tools,
    rollups: {
      runs: runsRollup,
      tasks: tasksRollup,
      steps: stepsRollup,
      stepTools: stepToolsRollup,
      bindings: bindingsRollup,
      groups: groupsRollup,
    },
    components,
    evidenceCoverage,
  };
}
