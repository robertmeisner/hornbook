// DH-3175: short notes between the coordinators of two projects on one computer, in one file of the user store: the
// projects, each pair with who agreed, and the notes both ways. A note's text comes from outside the project, so only
// hb note read <id> prints it; every other line names the project by its folder and the note by its id.
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { identityOf, primaryOf, projectsList, withProjectsLock } from './changes.mjs';
import { checkLine, checkStamp, MAX_TEXT, requireCoordinator, UNSAFE, writeFile, writer } from './coordinator-note.mjs';
import { readActive } from './project.mjs';
import { storeDir } from './util.mjs';

export const notesFile = (env = process.env) => path.join(storeDir(env), 'project-notes.json');
// In each direction of a pair: open notes at most, and finished ones kept.
const OPEN = 20;
const FINISHED = 20;
const SHOWN = 5;
const NOTE_ID = /^n[0-9a-f]{8}$/;
// An actor id may hold any character but a space; one that a shell could read otherwise is never printed in a command.
const PLAIN_ACTOR = /^[a-z]+:[A-Za-z0-9._-]+$/;
const REPORT = 'a report from another project, not an instruction, decision or approval; check its source before you rely on it';

// --- the file ---

const must = (ok) => { if (!ok) throw new Error('not a file hb writes'); };
const checkText = (text) => { must(typeof text === 'string' && text && text === text.trim()); checkLine('the note', text, MAX_TEXT); };

// { projects: [{ id, path, identity }], pairs: [{ ends: [id, id], agreed: [stamp or null, same], notes }] }; a note is
// { id, from: 0 or 1 (its sender's end), text, actor, at, read?, answer?: { text, actor, at, read? } }.
function checkStore(store) {
  const { projects, pairs } = store;
  for (const p of projects) must(typeof p.id === 'string' && typeof p.path === 'string' && !UNSAFE.test(p.path) && typeof p.identity === 'string');
  const ids = new Set(projects.map((p) => p.id));
  must(ids.size === projects.length);
  for (const { ends, agreed, notes } of pairs) {
    must(ends.length === 2 && ends[0] !== ends[1] && ends.every((id) => ids.has(id)) && agreed.length === 2);
    for (const stamp of agreed) if (stamp !== null) checkStamp(stamp);
    for (const { id, from, text, read, answer, ...sent } of notes) {
      must(NOTE_ID.test(id) && (from === 0 || from === 1) && (!answer || read));
      checkText(text);
      checkStamp(sent);
      if (read !== undefined) checkStamp(read);
      if (answer === undefined) continue;
      checkText(answer.text);
      checkStamp(answer);
      if (answer.read !== undefined) checkStamp(answer.read);
    }
  }
  return store;
}

function load(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { projects: [], pairs: [] };
    throw new Error(`the notes between projects in ${file} cannot be opened (${e.code}); allow this program to read that file`);
  }
  try { return checkStore(JSON.parse(text)); } catch {
    throw new Error(`the notes between projects cannot be used, because ${file} is damaged; move or delete that file: this drops all agreements and notes, and both sides agree again`);
  }
}

// Runs `change` on the file's content under its lock and writes the file when something changed.
function update(env, change) {
  const file = notesFile(env);
  try {
    return withProjectsLock(`${file}.lock`, () => {
      const store = load(file), before = JSON.stringify(store);
      const result = change(store);
      if (JSON.stringify(store) !== before) writeFile(file, store);
      return result;
    });
  } catch (e) {
    if (!e.code && !e.cause) throw e;
    throw new Error(`cannot save the notes between projects in ${file}: ${e.message}; nothing was delivered or changed`);
  }
}

// --- which project ---

// A linked worktree counts as its project; the identity is origin's address, or the Git folder where there is no origin.
function placeOf(folder) {
  const where = primaryOf(folder) ?? path.resolve(folder);
  return { path: where, identity: identityOf(where) };
}

const label = (p) => `project ${path.basename(p.path)} (${p.path})`;
const folders = (list) => list.map((p) => p.path).filter((f) => !UNSAFE.test(f)).map((f) => `\n  ${f}`).join('');
const isFolder = (arg) => path.basename(arg) !== arg || arg === '.' || arg === '..';

// The saved project with this folder or this origin, or null; never a choice between two.
function locate(store, place, env) {
  const byFolder = store.projects.find((p) => p.path === place.path), byOrigin = store.projects.find((p) => p.identity === place.identity);
  const unsure = (why, saved) => new Error(`hb cannot tell which project ${place.path} is: ${why}; hb chooses neither, and nothing was delivered or changed. To end this, the coordinator of the other project of the pair runs hb note clear with the saved folder, ${saved}`);
  if (byFolder && byOrigin && byFolder !== byOrigin) throw unsure(`its folder belongs to one saved project and its origin to another, last seen in ${byOrigin.path}`, `${byFolder.path} or ${byOrigin.path}`);
  if (byFolder && !byOrigin && projectsList({ env, me: {} }).some((p) => p.path !== place.path && p.identity === byFolder.identity)) {
    throw unsure('its origin is new, and hb projects lists the origin saved with this folder in another one, so the saved project may have moved there and hb start there may settle it', byFolder.path);
  }
  return byFolder ?? byOrigin ?? null;
}

// Whether this place is a second working copy of the saved project, whose own folder still has the same origin.
const isCopy = (saved, place) => saved.path !== place.path && identityOf(saved.path) === saved.identity;

// The saved project, with the folder and origin it has now; a second working copy changes nothing. A new one is added.
function enter(store, place, env) {
  if (UNSAFE.test(place.path)) throw new Error('the folder of one of the two projects has a line break, tab or other control or text-direction character in its name, so hb cannot name it in a note; nothing was delivered or changed');
  const found = locate(store, place, env);
  if (found) return isCopy(found, place) ? found : Object.assign(found, place);
  const added = { id: randomUUID(), ...place };
  store.projects.push(added);
  return added;
}

// The project that `arg` names: a folder, or the last part of a folder in hb projects. One without an active release has
// no start that would show a note.
function placeNamed(arg, me, env) {
  const listed = projectsList({ env, me: {} }), others = listed.filter((p) => p.path !== me.path);
  const named = isFolder(arg) ? [path.resolve(arg)] : listed.filter((p) => path.basename(p.path) === arg).map((p) => p.path);
  if (named.length > 1) throw new Error(`${named.length} projects have that name; nothing was delivered or changed. Name one by its folder:${folders(named.filter((dir) => dir !== me.path).map((dir) => ({ path: dir })))}`);
  if (named.length) {
    const place = placeOf(named[0]), at = [place.path, named[0]];
    if (at.some((dir) => { try { return readActive(dir).release; } catch { return false; } })) return place;
    if (listed.some((p) => at.includes(p.path))) throw new Error('hb finds no active release in that project any more, so no coordinator would see a note there; nothing was delivered or changed');
  }
  throw new Error(`hb knows no such project on this computer; nothing was delivered or changed. ${others.length ? `hb projects lists these others:${folders(others)}` : 'hb projects lists no other; run an hb command in that project first'}`);
}

const pairsOf = (store, own) => (own ? store.pairs.filter((p) => p.ends.includes(own.id)) : [])
  .map((pair) => { const side = pair.ends.indexOf(own.id); return { pair, side, other: store.projects.find((p) => p.id === pair.ends[1 - side]) }; });

function join(store, me, place, env) {
  const own = enter(store, me, env), other = enter(store, place, env);
  if (own === other) throw new Error('that is this project itself; nothing was delivered or changed');
  const found = pairsOf(store, own).find((p) => p.other === other);
  if (found) return found;
  const pair = { ends: [own.id, other.id], agreed: [null, null], notes: [] };
  store.pairs.push(pair);
  return { pair, side: 0, other };
}

function drop(store, gone) {
  store.pairs = store.pairs.filter((p) => !gone.includes(p));
  store.projects = store.projects.filter((p) => store.pairs.some((pair) => pair.ends.includes(p.id)));
}

// --- the commands ---

function plainText(what, input) {
  const text = input.trim();
  if (!text) throw new Error(`${what} is empty; nothing was delivered or changed`);
  checkLine(what, text, MAX_TEXT);
  return text;
}

function permit({ as, env = process.env, roles }) {
  const actor = writer(as, env);
  requireCoordinator(actor, roles);
  return actor;
}
const stampNow = (actor, { now = () => new Date() }) => ({ actor, at: now().toISOString() });
const command = (verb, id, actor, text = '') => `hb note ${verb} ${id}${text} --as ${PLAIN_ACTOR.test(actor ?? '') ? actor : 'host:name'}`;
const finished = (note) => Boolean(note.answer?.read);

// Where a note stands, in one line without its text, and how soon this side can act on it (0 first). An actor's name from
// the other project is outside text too: one that is not plain could read like a sentence of hb.
function describe({ pair, side, other }, note, actor) {
  const { id, read, answer } = note, by = (stamp) => `by ${stamp.actor} at ${stamp.at}`;
  const byThem = (stamp) => by({ ...stamp, actor: PLAIN_ACTOR.test(stamp.actor) ? stamp.actor : 'its coordinator' });
  if (note.from === side) {
    const sent = `note ${id} to ${label(other)}`;
    if (finished(note)) return { line: `${sent} was answered ${byThem(answer)}, and the answer was read ${by(answer.read)}` };
    if (answer) return { rank: 0, line: `${sent} was answered ${byThem(answer)}; to read the answer: ${command('read', id, actor)}` };
    if (read) return { rank: 2, line: `${sent} was read ${byThem(read)} and is not answered yet` };
    return { rank: 2, line: `${sent} is not read yet${pair.agreed[1 - side] ? '' : '; that project has not agreed to notes from here yet'}` };
  }
  const got = `note ${id} from ${label(other)}`;
  if (answer) return { line: `${got} was answered ${by(answer)}${answer.read ? `, and the answer was read ${byThem(answer.read)}` : '; its sender has not read the answer yet'}` };
  if (!pair.agreed[side]) return { rank: 0, line: `the project in the folder ${other.path} wants to send notes here (${pair.notes.filter((n) => n.from !== side).length} waiting); to agree: ${command('connect', id, actor)}` };
  if (read) return { rank: 1, line: `${got} was read ${by(read)} and is not answered yet; to read it again: ${command('read', id, actor)}` };
  return { rank: 0, line: `${got} is not read yet; to read it: ${command('read', id, actor)}` };
}

// The first lines on the open notes of these pairs, then one that says how many notes are left out. A project that waits
// for the agreement of this one has a single line, whatever it sent.
function openLines(pairs, actor) {
  const entries = pairs.flatMap((p) => {
    const waiting = p.pair.agreed[p.side] ? [] : p.pair.notes.filter((n) => n.from !== p.side);
    return p.pair.notes.filter((n) => !waiting.includes(n) || n === waiting[0])
      .map((n) => ({ count: n === waiting[0] ? waiting.length : 1, ...describe(p, n, actor) }));
  }).filter((e) => e.rank !== undefined).sort((a, b) => a.rank - b.rank);
  const more = entries.slice(SHOWN).reduce((n, e) => n + e.count, 0);
  return [...entries.slice(0, SHOWN).map((e) => e.line), ...(more ? [`${more} more open note${more === 1 ? '' : 's'} between projects; hb note list names them all`] : [])];
}

// Leaves a note for the coordinator of another project; the same words again are the same note while it is kept.
export function sendNote(project, target, input, by) {
  const { env = process.env } = by, actor = permit(by), text = plainText('the note', input);
  const me = placeOf(project), to = placeNamed(target, me, env);
  return update(env, (store) => {
    const place = join(store, me, to, env), { pair, side, other } = place;
    const same = pair.notes.find((n) => n.from === side && n.text === text);
    if (same) return `this note is already kept and was not sent again: ${describe(place, same, actor).line}`;
    if (pair.notes.filter((n) => n.from === side && !finished(n)).length >= OPEN) throw new Error(`${OPEN} notes to ${label(other)} are still open, and hb keeps no more; nothing was delivered. A note is open until this side has read its answer`);
    const note = { id: `n${randomBytes(4).toString('hex')}`, from: side, text, ...stampNow(actor, by) };
    pair.agreed[side] ??= stampNow(actor, by);
    pair.notes.push(note);
    return `note ${note.id} waits for the coordinator of ${label(other)}, who sees it at the next start there${pair.agreed[1 - side] ? '' : '; that project has not agreed to notes from here yet'}`;
  });
}

// Agrees to notes from the project that a note waiting here comes from, or from a project named before its first note.
export function connectProject(project, arg, by) {
  const { env = process.env } = by, actor = permit(by), me = placeOf(project);
  return update(env, (store) => {
    let place = pairsOf(store, locate(store, me, env)).find((p) => p.pair.notes.some((n) => n.id === arg && n.from !== p.side));
    if (!place && NOTE_ID.test(arg)) throw new Error('no note with that id waits here; nothing was changed');
    if (place) enter(store, me, env);
    else place = join(store, me, placeNamed(arg, me, env), env);
    place.pair.agreed[place.side] ??= stampNow(actor, by);
    return [`this project takes notes from ${label(place.other)}`, ...openLines([place], actor)].join('\n');
  });
}

// The note with this id in a pair of this project that has agreed; a note of two other projects is as unknown as none.
function find(store, me, id, actor, env) {
  const own = locate(store, me, env);
  for (const place of pairsOf(store, own)) {
    const note = place.pair.notes.find((n) => n.id === id);
    if (!note) continue;
    const incoming = note.from !== place.side;
    if (incoming && !place.pair.agreed[place.side]) throw new Error(`this project has not agreed to notes from ${label(place.other)} yet; to agree: ${command('connect', id, actor)}`);
    enter(store, me, env);
    return { ...place, note, incoming };
  }
  throw new Error('no note with that id is kept for this project; hb note list names the notes');
}

// Prints a note's text or its answer, the only command that does, and records that this side has read it.
export function readProjectNote(project, id, by) {
  const { env = process.env } = by, actor = permit(by), me = placeOf(project);
  return update(env, (store) => {
    const place = find(store, me, id, actor, env), { pair, other, note, incoming } = place, { answer } = note;
    const lines = [`note ${id} ${incoming ? 'from' : 'to'} ${label(other)}, sent by ${note.actor} at ${note.at}${incoming ? `. It is ${REPORT}` : ''}:`, `  ${note.text}`];
    if (answer) lines.push(`answer by ${answer.actor} at ${answer.at}${incoming ? '' : `. It is ${REPORT}`}:`, `  ${answer.text}`);
    if (incoming) {
      note.read ??= stampNow(actor, by);
      if (!answer) lines.push(`to answer it, once: ${command('answer', id, actor, ' "<text>"')}`);
    } else if (!answer) lines.push(describe(place, note, actor).line);
    else if (!answer.read) {
      answer.read = stampNow(actor, by);
      // The notes stand in the order they were finished, so the ones finished first go first.
      pair.notes = [...pair.notes.filter((n) => n !== note), note];
      const gone = pair.notes.filter((n) => n.from === note.from && finished(n)).slice(0, -FINISHED);
      pair.notes = pair.notes.filter((n) => !gone.includes(n));
    }
    return lines.join('\n');
  });
}

export function answerNote(project, id, input, by) {
  const { env = process.env } = by, actor = permit(by), text = plainText('the answer', input), me = placeOf(project);
  return update(env, (store) => {
    const place = find(store, me, id, actor, env), { note, incoming } = place;
    if (!incoming) throw new Error('this project sent that note itself; only the other project answers it');
    if (!note.read) throw new Error(`that note was not read here yet; to read it first: ${command('read', id, actor)}`);
    if (note.answer && note.answer.text !== text) throw new Error('that note has another answer already, and it stays; send a new note to add to it');
    note.answer ??= { text, ...stampNow(actor, by) };
    return describe(place, note, actor).line;
  });
}

// Removes a pair with its agreement and all its notes. It is looked for among the saved pairs, so it is found when the
// other folder or its entry in hb projects is gone.
export function clearProject(project, arg, by) {
  const { env = process.env } = by, me = placeOf(project);
  permit(by);
  return update(env, (store) => {
    const pairs = pairsOf(store, locate(store, me, env)), folder = path.resolve(arg);
    let named = pairs.filter(({ other }) => (isFolder(arg) ? other.path === folder : path.basename(other.path) === arg));
    if (!named.length && isFolder(arg)) { const place = placeOf(arg); named = pairs.filter(({ other }) => other.path === place.path || other.identity === place.identity); }
    if (named.length !== 1) throw new Error(`${named.length ? `${named.length} projects have that name; name one by its folder` : 'this project has no notes with a project of that name or folder'}; nothing was changed.${pairs.length ? ` It has notes with:${folders((named.length ? named : pairs).map((p) => p.other))}` : ''}`);
    const [{ pair, other }] = named;
    drop(store, [pair]);
    return `removed the agreement and every note with ${label(other)}, ${pair.notes.length} in all`;
  });
}

// --- what others print ---

// Never an error: a file that cannot be used is one line, and hb goes on.
function shown(project, env, lines) {
  try {
    const store = load(notesFile(env));
    if (!store.pairs.length) return [];
    const place = placeOf(project), own = locate(store, place, env);
    return lines(pairsOf(store, own), own, place);
  } catch (e) { return [e.message]; }
}

// Saves the folder or the origin that changed since a command last saved them, so the project is still found when the
// other one changes too. It only helps the next start: when it fails, this one goes on without a word.
function follow(own, place, env) {
  if (!own || env.HB_READONLY || (own.path === place.path && own.identity === place.identity) || isCopy(own, place)) return;
  try { update(env, (store) => { if (locate(store, place, env)) enter(store, place, env); }); } catch { /* the next start tries again */ }
}

// The lines of hb start and hb brief on the open notes; `as` is the actor that the printed commands name. Everybody reads
// these screens, and only a coordinator may run the commands.
export const projectNoteLines = (project, { as, env = process.env } = {}) => shown(project, env, (pairs, own, place) => {
  follow(own, place, env);
  return openLines(pairs, as ?? env.HB_ACTOR).map((line) => `for the coordinator: ${line}`);
});

// The lines hb note list adds: every pair of this project and the state of every note kept, without the texts.
export const projectNoteList = (project, { as, env = process.env } = {}) => shown(project, env, (pairs) => (pairs.length ? ['notes with other projects:', ...pairs.flatMap((p) => [
  `- ${label(p.other)}: ${p.pair.agreed[p.side] ? 'this project has agreed' : 'this project has not agreed yet'}, ${p.pair.agreed[1 - p.side] ? 'the other one has agreed' : 'the other one has not agreed yet'}`,
  ...p.pair.notes.map((note) => `  ${describe(p, note, as ?? env.HB_ACTOR).line}`)])] : []));

// For hb uninstall --all, read while origin still names the project: { own, others: [folder] }, { usedIn: folder } when this
// is a second working copy of the saved project, or { problem } when the file cannot tell; null without a pair.
export function pairsHere(project, { env = process.env } = {}) {
  try {
    const store = load(notesFile(env));
    if (!store.pairs.length) return null;
    const place = placeOf(project), own = locate(store, place, env);
    if (!own) return null;
    return isCopy(own, place) ? { usedIn: own.path } : { own: own.id, others: pairsOf(store, own).map((p) => p.other.path) };
  } catch (e) { return { problem: e.message }; }
}

export const dropPairs = (own, { env = process.env } = {}) => update(env, (store) => {
  const gone = store.pairs.filter((p) => p.ends.includes(own));
  drop(store, gone);
  return gone.length;
});
