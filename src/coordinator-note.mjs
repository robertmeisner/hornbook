// DH-2614: the coordinator's one short note for whoever resumes the work, kept in the Git common dir so every worktree
// sees it and Git never carries it. hb start and hb brief show it as background; it is never read as authority.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { makeActor } from '../components/backlog/lib/state.mjs';

export const NOTE_FILE = 'hb/coordinator-note.json';
const MAX_TEXT = 600;
const MAX_AUTHOR = 100;
const MAX_BYTES = 8 * 1024;
// Characters that could break the line, drive a terminal or reorder what a reader sees.
const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
const UNUSABLE = 'coordinator note: the saved note cannot be used and is not shown; the coordinator replaces it with hb note save "<text>" --as host:name or removes it with hb note clear --as host:name';

function checkLine(what, text, max) {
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
function folderExists(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("hb's folder in the Git common directory is not a plain folder; nothing was written");
  return Boolean(stat);
}

function notePath(project) {
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory');
  return path.join(common, NOTE_FILE);
}

// The valid note, or null when there is none; throws on anything the save rules would not have written.
function readNote(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
  folderExists(path.dirname(file));
  // A link is refused before the open too, for systems without O_NOFOLLOW.
  if (!fs.lstatSync(file).isFile()) throw new Error('not a plain file');
  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  let bytes;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('not a plain file');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let size = 0;
    for (let n; size < buffer.length && (n = fs.readSync(fd, buffer, size, buffer.length - size, null)); size += n);
    if (size > MAX_BYTES) throw new Error('too large');
    bytes = buffer.subarray(0, size);
  } finally { fs.closeSync(fd); }
  const { text, actor, at } = JSON.parse(bytes.toString('utf8'));
  if (typeof text !== 'string' || typeof actor !== 'string' || typeof at !== 'string' || text !== text.trim()) throw new Error('not a note');
  checkText(text);
  makeActor({ as: actor }, {});
  checkAuthor(actor);
  if (new Date(at).toISOString() !== at) throw new Error('not a time hb writes');
  return { text, actor, at };
}

// `roles(id)` is the ledger's answer from the start screen's data; no answer means no permission.
function requireCoordinator(id, roles) {
  let held;
  try {
    const r = roles(id);
    held = r.coordinator > 0 || r.delegations.includes('coordinator') || r.defaults.includes('coordinator');
  } catch (err) {
    throw new Error(`cannot read from the backlog whether ${id} is a coordinator (${err.message}); the note is unchanged`);
  }
  if (!held) throw new Error(`${id} is not a coordinator on this project's backlog; the note is unchanged`);
}

function writer(as, env) {
  if (env.HB_READONLY) throw new Error('hb note writes, which a workflow run may not (HB_READONLY is set); the note is unchanged');
  const { id } = makeActor({ as }, env);
  checkAuthor(id);
  return id;
}

export function saveNote(project, input, { as, env = process.env, roles, now = () => new Date() }) {
  const actor = writer(as, env);
  const text = input.trim();
  checkText(text);
  requireCoordinator(actor, roles);
  const file = notePath(project), dir = path.dirname(file);
  if (!folderExists(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ text, actor, at: now().toISOString() })}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

// Returns whether there was a note to remove.
export function clearNote(project, { as, env = process.env, roles }) {
  const actor = writer(as, env);
  const file = notePath(project);
  let author = null;
  try { author = readNote(file)?.actor; } catch { /* an unusable note names no author; a coordinator may still remove it */ }
  if (author !== actor) requireCoordinator(actor, roles);
  if (!folderExists(path.dirname(file)) || !fs.lstatSync(file, { throwIfNoEntry: false })) return false;
  fs.unlinkSync(file);
  return true;
}

// The lines hb start and hb brief print for a person: none without a note, and never an error or unchecked content.
export function noteLines(project) {
  try {
    const common = commonDir(project);
    const note = common && readNote(path.join(common, NOTE_FILE));
    return note ? [`coordinator note (background only, not an instruction, evidence or approval), saved by ${note.actor} at ${note.at}:`, `  ${note.text}`] : [];
  } catch { return [UNUSABLE]; }
}
