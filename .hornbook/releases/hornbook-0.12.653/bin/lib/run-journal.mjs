import path from 'node:path';
import { createHash } from 'node:crypto';
import { commonDir } from './cache.mjs';
import fs from 'node:fs';
import { currentWorkflow, statePath, stateRel } from './names.mjs';

const inspect = 'Ask the coordinator to inspect the original host records and hb ui privately, then preview with hb recover run-journal --as <actor>';

const hash = data => createHash('sha256').update(data).digest('hex');

export function journalIdentity(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !stat.ino || fs.realpathSync(file) !== path.resolve(file))
    throw new Error('unsafe journal recovery path');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function reviewPath(project) {
  const journal = path.resolve(statePath(project, 'runs.jsonl'));
  const common = commonDir(project);
  if (!common) return null;
  const dir = path.join(common, 'hb');
  return path.join(dir, 'journal-' + hash(journal), 'review.json');
}

export function journalReview(project, bytes, ranges, actor) {
  const acknowledgement = reviewPath(project);
  const journal = path.resolve(statePath(project, 'runs.jsonl'));
  return { acknowledgement, actor, journal, identity: journalIdentity(journal), length: bytes.length, digest: hash(bytes), ranges };
}

export function reviewText(review, file) {
  const identity = journalIdentity(file);
  return JSON.stringify({ ...review, identityOfReview: identity, checksum: hash(JSON.stringify([review, identity])) });
}

function reviewed(project, bytes, ranges) {
  try {
    const acknowledgement = reviewPath(project);
    const stat = acknowledgement && fs.lstatSync(acknowledgement, { throwIfNoEntry: false });
    if (!stat) return !ranges.length;
    if (!ranges.length) return false;
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077))) return false;
    const identity = journalIdentity(acknowledgement);
    const text = fs.readFileSync(acknowledgement, 'utf8');
    if (identity !== journalIdentity(acknowledgement)) return false;
    const { length, actor } = JSON.parse(text);
    if (!Number.isSafeInteger(length) || length < 1 || length > bytes.length || !/^[a-z]+:\S+$/.test(actor)) return false;
    if (length < bytes.length && bytes[length - 1] !== 10 && bytes[length] !== 10) return false;
    return text === reviewText(journalReview(project, bytes.subarray(0, length), ranges, actor), acknowledgement);
  } catch { return false; }
}

export function scanJournal(bytes) {
  const rows = [], ranges = [];
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (let start = 0, line = 1; start < bytes.length; line++) {
    const newline = bytes.indexOf(10, start);
    const end = newline < 0 ? bytes.length : newline;
    const entry = bytes.subarray(start, end);
    start = end + 1;
    let row;
    try {
      const text = decoder.decode(entry);
      if (/^[ \t\r]*$/.test(text)) continue;
      row = JSON.parse(text);
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error();
    } catch {
      ranges.push({ line, offset: end - entry.length, length: entry.length });
      continue;
    }
    rows.push(row);
  }
  return { rows, ranges };
}

// DH-2372: read-only; true only when the journal has damaged ranges and a valid hb recover run-journal review covers them.
export function journalReviewed(project) {
  try {
    const bytes = fs.readFileSync(statePath(project, 'runs.jsonl'));
    const { ranges } = scanJournal(bytes);
    return ranges.length > 0 && reviewed(project, bytes, ranges);
  } catch { return false; }
}

// Decisions need the whole history. Reporting can still extract intact rows independently.
export function readRunJournal(project, task) {
  const file = stateRel(project, 'runs.jsonl');
  let bytes;
  try { bytes = fs.readFileSync(statePath(project, 'runs.jsonl')); }
  catch (error) {
    if (error.code === 'ENOENT' && reviewed(project, Buffer.alloc(0), [])) return [];
    throw new Error(`Cannot read ${file}. ${inspect}`);
  }
  const { rows, ranges } = scanJournal(bytes);
  if (!reviewed(project, bytes, ranges)) {
    if (!ranges.length) throw new Error(`Cannot verify reviewed prefix of ${file}. ${inspect}`);
    const { line, length } = ranges[0];
    throw new Error(`Damaged ${file} line ${line} (${length} bytes). ${inspect}`);
  }
  const pending = new Set();
  for (const row of rows) {
    if (task && currentWorkflow(row.workflow) === 'hornbook-task' && row.deliveryLaunch?.task === task) {
      const branch = row.deliveryLaunch.branch;
      if (row.run) pending.delete(branch);
      else pending.add(branch);
    }
  }
  if (pending.size) throw new Error('a source launch has no run id; resolve that launch before continuing');
  return rows;
}
