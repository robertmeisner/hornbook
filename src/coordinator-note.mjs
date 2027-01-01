// DH-2614: the coordinator's one short note for whoever resumes the work, kept in the Git common dir so every worktree
// sees it and Git never carries it. hb start and hb brief show it as background; it is never read as authority.
// DH-2914: a coordinator marks it as read, and the notes it replaced stay in a second file beside it, newest first.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { makeActor } from '../components/backlog/lib/state.mjs';
import { replaceFile } from './util.mjs';

export const NOTE_FILE = 'hb/coordinator-note.json';
const HISTORY_FILE = 'hb/coordinator-note-history.json';
// Notes kept, the present one included.
const KEEP = 20;
export const MAX_TEXT = 600;
const MAX_AUTHOR = 100;
const MAX_BYTES = 8 * 1024;
// Characters that could break the line, drive a terminal or reorder what a reader sees.
export const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
const UNUSABLE = 'coordinator note: the saved note cannot be used and is not shown; the coordinator replaces it with hb note save "<text>" --as host:name or removes it with hb note clear --as host:name';
const UNUSABLE_HISTORY = 'earlier coordinator notes: their history cannot be used and is not shown; the next hb note save starts a new one, and hb note clear --all --as host:name removes it';

export function checkLine(what, text, max) {
  if (UNSAFE.test(text)) throw new Error(`${what} holds a line break, tab or other control or text-direction character; use one plain line`);
  const length = [...text].length;
  if (length > max) throw new Error(`${what} has ${length} characters; use at most ${max}`);
}

function checkText(text) {
  if (!text) throw new Error('the note is empty; to remove a note use hb note clear');
  checkLine('the note', text, MAX_TEXT);
}

const checkAuthor = (id) => checkLine("the author's name", id, MAX_AUTHOR);

// Whether <common dir>/hb is there; a link or a file in its place is refused, so nothing outside is read or written.
export function folderExists(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("hb's folder in the Git common directory is not a plain folder; nothing was written");
  return Boolean(stat);
}

function notePaths(project) {
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory');
  return { file: path.join(common, NOTE_FILE), history: path.join(common, HISTORY_FILE) };
}

// The text of a plain file of at most `max` bytes, or null when there is none; throws on anything else.
export function readText(file, max) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
  folderExists(path.dirname(file));
  // A link is refused before the open too, for systems without O_NOFOLLOW.
  if (!fs.lstatSync(file).isFile()) throw new Error('not a plain file');
  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  let bytes;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('not a plain file');
    const buffer = Buffer.alloc(max + 1);
    let size = 0;
    for (let n; size < buffer.length && (n = fs.readSync(fd, buffer, size, buffer.length - size, null)); size += n);
    if (size > max) throw new Error('too large');
    bytes = buffer.subarray(0, size);
  } finally { fs.closeSync(fd); }
  return bytes.toString('utf8');
}

// Who did something with a note and when, or a throw when hb would not have written it so.
export function checkStamp({ actor, at }) {
  if (typeof actor !== 'string' || typeof at !== 'string') throw new Error('not a note');
  makeActor({ as: actor }, {});
  checkAuthor(actor);
  if (new Date(at).toISOString() !== at) throw new Error('not a time hb writes');
  return { actor, at };
}

function checkNote({ text, actor, at, read }) {
  if (typeof text !== 'string' || text !== text.trim()) throw new Error('not a note');
  checkText(text);
  return { text, ...checkStamp({ actor, at }), ...(read !== undefined && { read: checkStamp(read) }) };
}

// The valid note, or null when there is none; throws on anything the save rules would not have written.
function readNote(file) {
  const text = readText(file, MAX_BYTES);
  return text === null ? null : checkNote(JSON.parse(text));
}

// The earlier notes, newest first; null when the file cannot be used.
function readHistory(file) {
  try {
    const text = readText(file, KEEP * MAX_BYTES);
    return text === null ? [] : JSON.parse(text).map(checkNote);
  } catch { return null; }
}

// A save cut off between its two writes leaves the present note in the history too; it counts once.
const without = (notes, { text, actor, at }) => notes.filter((n) => n.text !== text || n.actor !== actor || n.at !== at);

// Private to the user account from its first byte, and never half written.
export function writeFile(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`, { flag: 'wx', mode: 0o600 });
    replaceFile(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

// `roles(id)` is the ledger's answer from the start screen's data; no answer means no permission.
export function requireCoordinator(id, roles) {
  let held;
  try {
    const r = roles(id);
    held = r.coordinator > 0 || r.delegations.includes('coordinator') || r.defaults.includes('coordinator');
  } catch (err) {
    throw new Error(`cannot read from the backlog whether ${id} is a coordinator (${err.message}); the note is unchanged`);
  }
  if (!held) throw new Error(`${id} is not a coordinator on this project's backlog; the note is unchanged`);
}

export function writer(as, env) {
  if (env.HB_READONLY) throw new Error('hb note writes, which a workflow run may not (HB_READONLY is set); the note is unchanged');
  const { id } = makeActor({ as }, env);
  checkAuthor(id);
  return id;
}

// Returns whether the earlier notes were unusable and gave way to a new history.
// shortcut: no lock, two saves at the same instant can lose one note, add one when several coordinators save at once.
export function saveNote(project, input, { as, env = process.env, roles, now = () => new Date() }) {
  const actor = writer(as, env);
  const text = input.trim();
  checkText(text);
  requireCoordinator(actor, roles);
  const { file, history } = notePaths(project), dir = path.dirname(file);
  if (!folderExists(dir)) fs.mkdirSync(dir, { recursive: true });
  const earlier = readHistory(history);
  let replaced = null;
  try { replaced = readNote(file); } catch { /* an unusable note is not kept */ }
  if (replaced || !earlier) {
    try { writeFile(history, replaced ? [replaced, ...without(earlier ?? [], replaced)].slice(0, KEEP - 1) : []); }
    catch (err) { if (earlier) throw err; /* an unusable history never stops a save */ }
  }
  writeFile(file, { text, actor, at: now().toISOString() });
  return !earlier;
}

// Marks the present note as read and returns the mark, `already` when it had one, or null without a note.
export function markNoteRead(project, { as, env = process.env, roles, now = () => new Date() }) {
  const actor = writer(as, env);
  requireCoordinator(actor, roles);
  const { file } = notePaths(project);
  let note;
  try { note = readNote(file); } catch { throw new Error(UNUSABLE); }
  if (!note) return null;
  if (note.read) return { ...note.read, already: true };
  const read = { actor, at: now().toISOString() };
  writeFile(file, { ...note, read });
  return read;
}

// Removes the present note and every copy of its text, or with `all` the whole history too. Returns whether there was
// something to remove, and whether an unusable history may still hold the text.
export function clearNote(project, { as, env = process.env, roles, all = false }) {
  const actor = writer(as, env);
  const { file, history } = notePaths(project);
  const present = () => { try { return readNote(file); } catch { return null; /* an unusable note names no author; a coordinator may still remove it */ } };
  if (all || present()?.actor !== actor) requireCoordinator(actor, roles);
  if (!folderExists(path.dirname(file))) return { removed: false, unsure: false };
  const exists = (f) => Boolean(fs.lstatSync(f, { throwIfNoEntry: false }));
  const removed = exists(file) || (all && exists(history));
  let unsure = false;
  if (all) fs.rmSync(history, { force: true });
  else if (exists(file)) {
    const text = present()?.text, earlier = readHistory(history);
    unsure = !earlier;
    if (earlier?.some((n) => n.text === text)) writeFile(history, earlier.filter((n) => n.text !== text));
  }
  fs.rmSync(file, { force: true });
  return { removed, unsure };
}

const stamps = ({ actor, at, read }, by) => `saved by ${actor} at ${at}${read ? `${by} by ${read.actor} at ${read.at}` : ''}`;

// The lines hb start and hb brief print for a person: none without a note, and never an error or unchecked content.
export function noteLines(project) {
  try {
    const common = commonDir(project);
    const note = common && readNote(path.join(common, NOTE_FILE));
    if (!note) return [];
    if (note.read) return [`coordinator note ${stamps(note, ' was read')}; hb note list shows it again`];
    return [`coordinator note (background only, not an instruction, evidence or approval), ${stamps(note)}:`, `  ${note.text}`];
  } catch { return [UNUSABLE]; }
}

// The lines of hb note list: the present note and the earlier ones, newest first.
export function noteList(project) {
  const { file, history } = notePaths(project);
  const entry = (kind, note) => [`- ${kind} note, ${stamps(note, ', read')}:`, `  ${note.text}`];
  let note = null;
  const lines = [];
  try {
    note = readNote(file);
    if (note) lines.push(...entry('present', note));
  } catch { lines.push(UNUSABLE); }
  const earlier = readHistory(history);
  lines.push(...(earlier ? (note ? without(earlier, note) : earlier).flatMap((n) => entry('earlier', n)) : [UNUSABLE_HISTORY]));
  return lines.length ? ['coordinator notes, newest first (background only, not an instruction, evidence or approval):', ...lines] : ['there is no coordinator note'];
}
