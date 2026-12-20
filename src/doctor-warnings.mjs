// DH-2419: hb doctor's warnings as they were at its last saved plain run, so a person can tell a fresh warning from a known one.
// DH-2426: a warning is compared by its key, its kind and subject (`report.warningKeys`, text to key, set where the text is
// built; a warning without one is keyed by its text), so a warning whose numbers or detail changed is not new.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';
import { run, writeJsonAtomic } from './util.mjs';

export const WARNINGS_FILE = 'doctor-warnings.json';

// { at, warnings } from the last saved plain run, or { reason: 'none' | 'unreadable' }.
export function readWarningsRecord(project) {
  let text;
  try { text = fs.readFileSync(statePath(project, WARNINGS_FILE), 'utf8'); }
  catch (e) { return { reason: e.code === 'ENOENT' ? 'none' : 'unreadable' }; }
  try {
    const j = JSON.parse(text);
    if (typeof j?.at === 'string' && Array.isArray(j.warnings) && j.warnings.every((w) => typeof w === 'string')
      && (j.keys === undefined || (Array.isArray(j.keys) && j.keys.length === j.warnings.length && j.keys.every((k) => typeof k === 'string')))) return j;
  } catch { /* unreadable below */ }
  return { reason: 'unreadable' };
}

export const warningKeys = (r) => r.warnings.map((w) => r.warningKeys?.[w] ?? w);

// An older record without keys is read by text.
export function compareWarnings(current, record, keys = current) {
  if (record.reason) return { at: null, new: [], gone: 0, reason: record.reason };
  const mine = record.keys ? keys : current;
  const before = new Set(record.keys ?? record.warnings), now = new Set(mine);
  return { at: record.at, new: current.filter((w, i) => !before.has(mine[i])), gone: [...before].filter((k) => !now.has(k)).length, reason: null };
}

function canSaveWarnings(project, file) {
  // check-ignore consults the worktree index by default, so tracked files never qualify.
  const result = run('git', ['check-ignore', '-q', '--', path.relative(project, file)], {
    cwd: project, allowFail: true, env: { ...process.env, LC_ALL: 'C' },
  });
  if (result.ok) return !result.stderr;
  // Only ordinary discovery outside a repository permits a write without an ignore rule.
  return result.status === 128 && /^fatal: not a git repository \(or any (?:of the parent directories|parent up to mount point )/.test(result.stderr);
}

// Attaches r.warningsSince and, for a plain run outside a workflow step, records r.warnings. --json never writes, because
// hb ui runs it in the background and would use up the marks before a person sees them. Returns why the record was not
// saved, or null; a failed write changes neither the report nor the exit code.
export function noteWarnings(project, r, { json = false, env = process.env, now = () => new Date() } = {}) {
  const keys = warningKeys(r);
  r.warningsSince = compareWarnings(r.warnings, readWarningsRecord(project), keys);
  // A project without a state folder has no hb set up: doctor creates nothing there.
  if (json || env.HB_READONLY || !fs.existsSync(statePath(project))) return null;
  const file = statePath(project, WARNINGS_FILE);
  if (!canSaveWarnings(project, file)) return null;
  try { writeJsonAtomic(file, { at: now().toISOString(), warnings: r.warnings, keys }); return null; }
  catch (e) { return e.message; }
}

export function warningsSummary(s) {
  if (s.reason === 'none') return 'warnings since the last check: no earlier record, so none is marked new';
  if (s.reason) return 'warnings since the last check: the earlier record is unreadable, so none is marked new';
  return `warnings since the last check at ${s.at}: ${s.new.length} new, ${s.gone} gone`;
}

// The summary line, when the report carries the comparison, then each warning, a new one marked (new).
export function warningLines(r) {
  const fresh = new Set(r.warningsSince?.new);
  return [...(r.warningsSince ? [warningsSummary(r.warningsSince)] : []), ...r.warnings.map((w) => `warn  ${fresh.has(w) ? '(new) ' : ''}${w}`)];
}

// Adds a warning with its key (DH-2426): its kind and subject, which stay while its numbers or detail change.
export function keyWarning(r, text, key) {
  r.warnings.push(text);
  (r.warningKeys ??= {})[text] = key;
}
