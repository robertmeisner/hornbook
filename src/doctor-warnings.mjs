// DH-2419: hb doctor's warnings as they were at its last plain run, so a person can tell a fresh warning from a known one.
// Warnings are compared by exact text: a warning whose number changed shows as new.
import fs from 'node:fs';
import { statePath } from './names.mjs';
import { writeJsonAtomic } from './util.mjs';

export const WARNINGS_FILE = 'doctor-warnings.json';

// { at, warnings } from the last plain run, or { reason: 'none' | 'unreadable' }.
export function readWarningsRecord(project) {
  let text;
  try { text = fs.readFileSync(statePath(project, WARNINGS_FILE), 'utf8'); }
  catch (e) { return { reason: e.code === 'ENOENT' ? 'none' : 'unreadable' }; }
  try {
    const j = JSON.parse(text);
    if (typeof j?.at === 'string' && Array.isArray(j.warnings) && j.warnings.every((w) => typeof w === 'string')) return j;
  } catch { /* unreadable below */ }
  return { reason: 'unreadable' };
}

export function compareWarnings(current, record) {
  if (record.reason) return { at: null, new: [], gone: 0, reason: record.reason };
  const before = new Set(record.warnings), now = new Set(current);
  return { at: record.at, new: current.filter((w) => !before.has(w)), gone: [...before].filter((w) => !now.has(w)).length, reason: null };
}

// Attaches r.warningsSince and, for a plain run outside a workflow step, records r.warnings. --json never writes, because
// hb ui runs it in the background and would use up the marks before a person sees them. Returns why the record was not
// saved, or null; a failed write changes neither the report nor the exit code.
export function noteWarnings(project, r, { json = false, env = process.env, now = () => new Date() } = {}) {
  r.warningsSince = compareWarnings(r.warnings, readWarningsRecord(project));
  // A project without a state folder has no hb set up: doctor creates nothing there.
  if (json || env.HB_READONLY || !fs.existsSync(statePath(project))) return null;
  try { writeJsonAtomic(statePath(project, WARNINGS_FILE), { at: now().toISOString(), warnings: r.warnings }); return null; }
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
