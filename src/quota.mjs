// Subscription quota: how much of each account's allowance is left and when it resets, read from the files the
// providers already write. Nothing here calls a provider or spends anything. Only rate-limit fields are used; a
// message, prompt or conversation value is never kept, printed or logged.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { folderInForce } from './claude-config.mjs';
import { ambientKey, onDeepseek } from './models.mjs';
import { statePath } from './names.mjs';
import { writeJsonAtomic } from './util.mjs';

// One row per subscription account hb can run on, in this order.
export const QUOTA_ACCOUNTS = ['codex', 'claude'];
// The reader's bounds: the newest session files, a tail of each, and only files touched in the last seven days.
// Codex writes a rate-limit window with every token-count event, so its newest files are enough. Claude Code writes the
// usage-limit report only into the session that hit the limit, which can sit far behind newer sessions (DeepSeek's too),
// so many more files are inspected with a much smaller tail.
export const QUOTA_MAX_FILES = 20;
export const QUOTA_TAIL_BYTES = 256 * 1024;
export const QUOTA_CLAUDE_MAX_FILES = 200;
export const QUOTA_CLAUDE_TAIL_BYTES = 16 * 1024;
export const QUOTA_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// The pump warns from 80% used and stops new runs from 95% used or at a reached limit.
export const QUOTA_WARN = 80;
export const QUOTA_STOP = 95;

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// A provider's time is epoch seconds (Codex and Claude Code), epoch milliseconds, or an ISO string.
function timeOf(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return iso(value > 1e12 ? value : value * 1000);
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return timeOf(n);
    const t = Date.parse(value);
    return Number.isFinite(t) ? iso(t) : null;
  }
  return null;
}

// Only a number or a numeric string is a reading: Number() turns null, '', '  ' and false into 0, which would read as 0% used.
const percent = (value) => {
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.round(Math.min(100, Math.max(0, n)) * 10) / 10 : null;
};

// The newest `maxFiles` `.jsonl` files under root touched in the last seven days, newest first.
function recentFiles(root, now, maxFiles) {
  const found = [];
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 8) stack.push({ dir: file, depth: depth + 1 });
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = fs.statSync(file);
          if (now - stat.mtimeMs <= QUOTA_MAX_AGE_MS) found.push({ file, mtime: stat.mtimeMs });
        } catch { /* a file that cannot be read is not a record */ }
      }
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).slice(0, maxFiles);
}

// The complete lines of the file's last maxBytes; a line cut by the bound is dropped as truncated.
function tailLines(file, maxBytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    if (length) fs.readSync(fd, buffer, 0, length, size - length);
    let text = buffer.toString('utf8');
    if (length < size) text = text.slice(text.indexOf('\n') + 1);
    return text.split('\n').filter((line) => line.trim());
  } finally { fs.closeSync(fd); }
}

const objects = (file, maxBytes) => tailLines(file, maxBytes).flatMap((line) => {
  try { return [JSON.parse(line)]; } catch { return []; }
});

// The last Codex token-count event with a rate-limit window: used_percent, window_minutes and resets_at.
function codexReading(root, now) {
  let best = null;
  for (const { file, mtime } of recentFiles(root, now, QUOTA_MAX_FILES)) {
    let rows;
    try { rows = objects(file, QUOTA_TAIL_BYTES); } catch { continue; }
    for (const o of rows) {
      const limits = o?.payload?.type === 'token_count' && o.payload.rate_limits?.primary;
      if (!limits) continue;
      const observed = Date.parse(o.timestamp ?? '') || mtime;
      if (now - observed > QUOTA_MAX_AGE_MS) continue;
      const reset = timeOf(limits.resets_at);
      const usedPercent = percent(limits.used_percent);
      if (!reset || usedPercent === null) continue;
      if (!best || observed >= best.observed) {
        best = { usedPercent, window: Number.isFinite(limits.window_minutes) ? `${limits.window_minutes}m` : 'unknown', reset, observed };
      }
    }
  }
  return best;
}

// A normal Claude reply: an assistant line that is no API error and not a synthetic message.
const claudeSuccess = (o) => o?.type === 'assistant' && !o.apiError && !o.isApiErrorMessage && o.message?.model !== '<synthetic>';

// The last Claude Code usage-limit report: a limit was reached, with the window and its reset time. A normal reply
// strictly newer than that report shows the account works again, so the reading is unknown (DH-2393).
function claudeReading(root, now) {
  let best = null;
  let success = 0;
  for (const { file, mtime } of recentFiles(root, now, QUOTA_CLAUDE_MAX_FILES)) {
    let rows;
    try { rows = objects(file, QUOTA_CLAUDE_TAIL_BYTES); } catch { continue; }
    for (const o of rows) {
      if (claudeSuccess(o)) { success = Math.max(success, Date.parse(o.timestamp ?? '') || mtime); continue; }
      const info = o?.apiErrorParams?.rate_limit_info ?? o?.quotaLimits;
      if (!info || (o.apiError !== 'usage_limit_reached' && info.status !== 'rejected')) continue;
      const observed = Date.parse(o.timestamp ?? '') || mtime;
      if (now - observed > QUOTA_MAX_AGE_MS) continue;
      const reset = timeOf(info.resetsAt);
      if (!reset) continue;
      if (!best || observed >= best.observed) {
        best = { atLimit: true, window: typeof info.rateLimitType === 'string' ? info.rateLimitType : 'unknown', reset, observed };
      }
    }
  }
  return best && success > best.observed ? null : best;
}

function rowOf(account, reading, now) {
  // A reading whose reset has passed, or that is older than seven days, says nothing about the account now.
  if (!reading || now - reading.observed > QUOTA_MAX_AGE_MS || Date.parse(reading.reset) <= now) return { account, unknown: true };
  const observedAt = iso(reading.observed);
  const row = { account, window: reading.window, reset: reading.reset, observedAt };
  if (reading.atLimit) return { ...row, atLimit: true, usedPercent: null, remainingPercent: 0 };
  return { ...row, usedPercent: reading.usedPercent, remainingPercent: Math.round((100 - reading.usedPercent) * 10) / 10 };
}

// The readings for both subscription accounts, unknown for anything that cannot be read; never throws. The row set is
// the accounts hb can run on (QUOTA_ACCOUNTS), so brief and doctor show the same rows whatever the release maps; the
// pump considers only the accounts a workflow's own steps use (workflowAccounts).
// The Codex sessions folder: `sessions` under CODEX_HOME, else under ~/.codex.
export const codexSessionsDir = (env = process.env, home = os.homedir()) => (env.CODEX_HOME ? path.join(env.CODEX_HOME, 'sessions') : path.join(home, '.codex/sessions'));

export function readQuota({ env = process.env, now = Date.now() } = {}) {
  let codex = null;
  try { codex = codexReading(codexSessionsDir(env), now); } catch { /* unknown */ }
  let claude = null;
  try { claude = claudeReading(path.join(folderInForce(env).dir, 'projects'), now); } catch { /* unknown */ }
  return {
    rows: [rowOf('codex', codex, now), rowOf('claude', claude, now)],
  };
}

// One row's text, shared by hb brief and hb doctor.
export function quotaLine(row) {
  if (!row || row.unknown) return `${row?.account ?? 'unknown'} unknown`;
  const used = row.atLimit ? 'at limit' : `${row.usedPercent}% used`;
  return `${row.account} ${used}, ${row.remainingPercent}% remaining, window ${row.window}, reset ${row.reset}${row.observedAt ? `, seen ${row.observedAt}` : ''}`;
}

export function recoveryLine(row, { allowed = [], default: selected } = {}) {
  const others = allowed.filter((id) => id !== selected);
  const choice = others.length ? `other allowed profiles: ${others.join(', ')} (check readiness; they may share this limit)` : 'no known alternative profiles';
  return `${row.account}: wait until ${row.reset}; ${choice}; docs/guide/models.md#subscription-reset`;
}

export function quotaRecovery(rows = [], profiles) {
  return rows.filter((r) => r.atLimit || r.usedPercent >= QUOTA_STOP).map((r) => recoveryLine(r, profiles));
}

// The warning at 80% used, and the stronger one at 95% used or at a reached limit.
export function quotaWarnings(rows = []) {
  return rows.flatMap((row) => {
    if (!row || row.unknown) return [];
    const stop = row.atLimit || row.usedPercent >= QUOTA_STOP;
    if (!stop && !(row.usedPercent >= QUOTA_WARN)) return [];
    const reading = row.atLimit ? 'reached its limit' : `${row.usedPercent}% used`;
    return [`quota ${row.account} ${reading} (${row.remainingPercent}% remaining, window ${row.window}); the pump ${stop
      ? 'starts no new run of a workflow that uses it' : 'starts at most one new run of a workflow that uses it'} until it resets at ${row.reset}`];
  });
}

// The subscription accounts each installed workflow's mapped steps use. A workflow absent from the release's
// mapping runs on the release's provider/model. DeepSeek steps and ambient-key model sets (work-claude) are not a
// Claude subscription, and Pi exposes no reading, so none of those pace.
export function workflowAccounts(archon = {}, workflows = []) {
  const models = archon?.models && typeof archon.models === 'object' ? archon.models : null;
  const ambient = ambientKey(archon?.modelSource);
  const accountsOf = (picks) => {
    const out = new Set();
    for (const pick of picks ?? []) {
      if (!pick || !pick.provider) continue;
      if (typeof pick.model === 'string' && onDeepseek(pick)) continue;
      if (pick.provider === 'claude' && !ambient) out.add('claude');
      else if (pick.provider === 'codex') out.add('codex');
    }
    return [...out];
  };
  const names = new Set([...workflows, ...Object.keys(models ?? {})]);
  const out = {};
  for (const name of names) {
    out[name] = accountsOf(models?.[name] ? Object.values(models[name]) : [{ provider: archon?.provider, model: archon?.model }]);
  }
  return out;
}

// The worst account a workflow's own steps use: { level: 'stop' | 'warn', account, reading, reset }, or null when no
// account is limited (or its reading has expired at `now`, so a reset lifts the pacing).
export function pacingOf(rows = [], accounts = [], now = Date.now()) {
  let warn = null;
  for (const account of accounts) {
    const row = rows.find((r) => r?.account === account);
    if (!row || row.unknown) continue;
    if (!row.atLimit && !Number.isFinite(row.usedPercent)) continue;
    if (Date.parse(row.reset) <= now) continue;
    const found = { account, level: row.atLimit || row.usedPercent >= QUOTA_STOP ? 'stop' : row.usedPercent >= QUOTA_WARN ? 'warn' : null,
      usedPercent: row.usedPercent, remainingPercent: row.remainingPercent, window: row.window, reset: row.reset, reading: quotaLine(row) };
    if (found.level === 'stop') return found;
    if (found.level === 'warn' && (!warn || row.usedPercent > warn.usedPercent)) warn = found;
  }
  return warn;
}

// The readings the pump used, written atomically to the project's active state folder.
export function writeQuota(project, rows, now = Date.now()) {
  writeJsonAtomic(statePath(project, 'quota.json'), { at: new Date(now).toISOString(), rows: Array.isArray(rows) ? rows : [] });
}
