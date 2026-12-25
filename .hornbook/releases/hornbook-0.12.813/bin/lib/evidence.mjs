// Evidence kept with a task on the ledger (DH-1548): text files a decision cites, one blob per content at
// evidence/<id>/<sha256>, named by one evidence receipt. Everything is checked before anything is written.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { scrub } from './jev.mjs';

export const FILE_LIMIT = 256 * 1024;
export const CALL_LIMIT = 1024 * 1024;
const PLACEHOLDERS = { '<secret>': 'a credential', '<path>': 'an absolute path', '<email>': 'an e-mail address' };
const TEXT_ONLY = 'evidence is UTF-8 text only; keep a picture with hb deliverables protect <file> --task <id> --as <you>';

export const blobPath = (id, sha256) => `evidence/${id}/${sha256}`;
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Where scrub first changes the text and what it puts there: { line, kind }, or null when it changes nothing.
// The text before the first differing offset is the same in both, so the line counts from either.
export function sensitive(text) {
  const clean = scrub(text);
  if (clean === text) return null;
  let i = 0;
  while (i < text.length && text[i] === clean[i]) i++;
  const line = text.slice(0, i).split('\n').length;
  // The placeholder whose span holds the first difference (a value may begin like one), else the last one before it.
  let kind = PLACEHOLDERS['<secret>'];
  for (const m of clean.matchAll(/<(?:secret|path|email)>/g)) {
    if (m.index > i) break;
    kind = PLACEHOLDERS[m[0]];
  }
  return { line, kind };
}

// Reads and checks the named files; returns [{ name, bytes, sha256, text }] or throws naming the first file refused.
// Nothing in the thrown message quotes the file's content.
export function readEvidence(files) {
  if (!files.length) throw new Error('evidence needs --file <path>');
  // Kind and size first, for every file, so no content is read or scrubbed for a call that a limit refuses.
  let total = 0;
  for (const file of files) {
    const name = path.basename(file);
    let st;
    try { st = fs.lstatSync(file); } catch { throw new Error(`${name}: no such file (${file})`); }
    if (!st.isFile()) throw new Error(`${name}: not a regular file (${st.isSymbolicLink() ? 'a symlink' : st.isDirectory() ? 'a directory' : 'another kind of file'})`);
    if (st.size > FILE_LIMIT) throw new Error(`${name}: ${st.size} bytes is over the limit of 256 KiB per file; ${TEXT_ONLY}`);
    total += st.size;
    if (total > CALL_LIMIT) throw new Error(`${name}: the files of this call come to over the limit of 1 MiB per call; ${TEXT_ONLY}`);
  }
  const out = [];
  for (const file of files) {
    const name = path.basename(file);
    // shortcut: scrub's e-mail pattern is quadratic on one long run of address characters (about 2 s at 40 KiB); real
    // text breaks such runs, so it stays; upgrade if retained files ever hold long unbroken tokens.
    const bytes = fs.readFileSync(file);
    if (bytes.length > FILE_LIMIT) throw new Error(`${name}: ${bytes.length} bytes is over the limit of 256 KiB per file; ${TEXT_ONLY}`);
    let text;
    // ignoreBOM keeps a byte order mark in the text, so the stored bytes equal the source.
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new Error(`${name}: not valid UTF-8 text; ${TEXT_ONLY}`); }
    const hit = sensitive(text);
    if (hit) throw new Error(`${name}: line ${hit.line} holds what looks like ${hit.kind}; remove it and add the file again`);
    out.push({ name, bytes: bytes.length, sha256: sha256(bytes), text });
  }
  return out;
}

// The receipt's file list as validateReceipt checks it.
export function fileListProblems(files) {
  if (!Array.isArray(files) || !files.length) return ['files must be a nonempty list'];
  return files.some((f) => !f || typeof f.name !== 'string' || !f.name.trim() || /[\\/]/.test(f.name) || !Number.isInteger(f.bytes) || f.bytes < 0 || f.bytes > FILE_LIMIT || !/^[0-9a-f]{64}$/.test(f.sha256 ?? ''))
    ? ['each file needs a base name, a byte count within 256 KiB and a full sha256'] : [];
}
