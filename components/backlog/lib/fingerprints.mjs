// Failure fingerprints (DH-1245): a failing test's check, identity and normalised first failure line, hashed, and the project's
// record of the fingerprints already classified. Node built-ins, ./names.mjs and ./known-folders.mjs only; shipped
// byte-identical in the backlog library and the workflows' .shared folder, so keep both copies equal.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FOLDER_FLAGS, folderPattern, knownFolders, spaced } from './known-folders.mjs';
import { statePath } from './names.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
export const WINDOW_DAYS = 30;
export const MAX_ENTRIES = 200;
const LINE_CAP = 200;

export const fingerprintOf = (check, id, line) => line === null || line === undefined ? null : createHash('sha256').update(JSON.stringify([check, id, line])).digest('hex');

// Report markup is never the failure line: the `✖` failure marks, TAP `not ok` and `#` lines, and `at ...` stack frames.
const markup = (line) => line === '' || /^(?:✖|not ok\b|#|at\s)/.test(line);
// Noise that differs between two runs of the same failure becomes a fixed token. Paths go first, because they hold hex and digits.
const NORMAL = [
  [/(?<![\w.])(?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/)[^\s'"`()<>:]+(?:[\\/][^\s'"`()<>:]+)*/g, '<path>'],
  [/\b\d+(?:\.\d+)?\s?(?:ms|µs|us|ns|s)\b/g, '<duration>'],
  [/\b[0-9a-f]{8,}\b/gi, '<hex>'],
  [/\s+/g, ' '],
];
// DH-3141: a path with a space counts as one path in a folder hb knows, and where Node itself names a file in single quotes: in
// a system error (open '<path>', rename '<path>' -> '<path>') and in Cannot find module '<path>'. Any other quoted text can be
// a command or a message, and two of those must keep two fingerprints. The words between the code and the path have a greatest
// length: a long line that repeats a code would else be read to its end from each of them.
const NODE_NAMES = new RegExp(`\\b(?:(?:${[...Object.keys(os.constants.errno), 'UNKNOWN'].join('|')}): [^',]{1,200}, \\w{1,40}|Cannot find module) '[^']*'(?: -> '[^']*')?`, 'g');
const SPACED_NAME = /'(?:file:\/\/)?(?:[A-Za-z]:)?[\\/][^'\s]*\s[^']*'/g;
function wholePaths(line) {
  const known = new RegExp(`(?<![\\w.])(?:file://)?${folderPattern(knownFolders().filter(spaced))}[^\\s'"\`()<>:]*`, FOLDER_FLAGS);
  return line.replace(known, '<path>').replace(NODE_NAMES, (named) => named.replace(SPACED_NAME, "'<path>'"));
}
const normalise = (line) => NORMAL.reduce((s, [re, to]) => s.replace(re, to), wholePaths(line)).trim();

// The first line that names the identity and is not markup, joined with the first non-markup line after it; null when there is
// no such pair. Only the hash of this line is kept, never the line itself.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export function failureLine(log, id) {
  if (typeof log !== 'string' || typeof id !== 'string' || !id) return null;
  const lines = log.replace(ANSI, '').split(/\r?\n/).map((x) => x.trim());
  const at = lines.findIndex((x) => !markup(x) && x.includes(id));
  const next = at < 0 ? -1 : lines.findIndex((x, i) => i > at && !markup(x));
  return next < 0 ? null : `${normalise(lines[at])} | ${normalise(lines[next])}`.slice(0, LINE_CAP);
}

export const recordPath = (project) => statePath(project, 'checks', 'fingerprints.json');

const time = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : null; };
const shaped = (e) => e && typeof e === 'object' && /^[0-9a-f]{64}$/.test(e.fingerprint) && typeof e.check === 'string' && typeof e.id === 'string' && ['load-sensitive', 'baseline'].includes(e.classification) && time(e.firstSeen) !== null;

// The record's entries. A missing file is an empty record; an invalid or unreadable one is too, and `warn` hears why.
export function readRecord(project, warn = () => {}) {
  let text;
  try { text = fs.readFileSync(recordPath(project), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') warn(e.message); return []; }
  try {
    const record = JSON.parse(text);
    if (record?.version !== 1 || !Array.isArray(record.entries)) throw new Error('not a version 1 record');
    return record.entries.filter(shaped);
  } catch (e) { warn(`invalid record: ${e.message}`); return []; }
}

// Entries older than the window by firstSeen go; the newest MAX_ENTRIES by lastSeen stay. The write goes through a temporary
// file and a rename, so a reader never sees half a file. It throws when the store cannot be written.
export function writeRecord(project, entries, now = Date.now()) {
  const kept = entries.filter((e) => now - time(e.firstSeen) <= WINDOW_DAYS * DAY_MS)
    .sort((a, b) => (time(b.lastSeen) ?? 0) - (time(a.lastSeen) ?? 0)).slice(0, MAX_ENTRIES);
  const file = recordPath(project), temp = `${file}.${process.pid}.${now}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temp, JSON.stringify({ version: 1, entries: kept }, null, 2));
    fs.renameSync(temp, file);
  } catch (e) { fs.rmSync(temp, { force: true }); throw e; }
  return kept;
}

// A load-sensitive entry is always reusable; a baseline entry only for the claim baseline it was recorded at; none after the window.
export function recoverable(entry, claimBaseline, now = Date.now()) {
  if (!shaped(entry) || now - time(entry.firstSeen) > WINDOW_DAYS * DAY_MS) return false;
  return entry.classification === 'load-sensitive' || (typeof claimBaseline === 'string' && entry.baseline === claimBaseline);
}
