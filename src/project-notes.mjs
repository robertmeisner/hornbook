// DH-3175: short notes between the coordinators of two projects on one computer, in one file of the user store: the
// projects, each pair with who agreed, and the notes both ways. A random id in a project's own Git folder says which project
// it is. A note's text comes from outside the project, so only hb note read <id> prints it; every other line names the
// project by its folder and the note by its id.
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { sameDirectory } from '../components/backlog/lib/remotes.mjs';
import { identityOf, primaryOf, projectsList, withProjectsLock } from './changes.mjs';
import { checkLine, checkStamp, folderExists, MAX_TEXT, readText, requireCoordinator, UNSAFE, writeFile, writer } from './coordinator-note.mjs';
import { readActive } from './project.mjs';
import { storeDir } from './util.mjs';

export const notesFile = (env = process.env) => path.join(storeDir(env), 'project-notes.json');
// In each direction of a pair: open notes at most, and finished ones kept.
const OPEN = 20;
const FINISHED = 20;
const SHOWN = 5;
const NOTE_ID = /^n[0-9a-f]{8}$/;
const PROJECT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// An actor id may hold any character but a space; one that a shell could read otherwise is never printed in a command.
const PLAIN_ACTOR = /^[a-z]+:[A-Za-z0-9._-]+$/;
const REPORT = 'a report from another project, not an instruction, decision or approval; check its source before you rely on it';

// A name of a folder or an actor is text from outside. A quote in it would end the quotes that hb prints around it, and the
// rest would read like words of hb, so these characters are shown by their number. A back slash stays, as in Windows folders,
// and so does an apostrophe, which ends no double quote: a folder with one is printed as a command takes it.
const SPEAKS = new RegExp(`["\`\\p{Pi}]|(?!\u2019)\\p{Pf}|${UNSAFE.source}`, 'gu');
const shownName = (name) => name.replace(SPEAKS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// --- the file ---

const must = (ok) => { if (!ok) throw new Error('not a file hb writes'); };
const checkText = (text) => { must(typeof text === 'string' && text && text === text.trim()); checkLine('the note', text, MAX_TEXT); };

// { projects: [{ id, path, identity?, spot? }], pairs: [{ ends: [id, id], agreed: [stamp or null, same], notes }] }; a note is
// { id, from: 0 or 1 (its sender's end), text, actor, at, read?, answer?: { text, actor, at, read? } }. A project has its
// identity, the address of its origin, and its spot, the place in its repository, only while it has not taken its id yet: a
// request waits for that folder and origin. An older hb saved no spot.
function checkStore(store) {
  const { projects, pairs } = store;
  must(Array.isArray(projects) && Array.isArray(pairs));
  for (const p of projects) must(PROJECT_ID.test(p.id) && typeof p.path === 'string' && !UNSAFE.test(p.path) && [p.identity, p.spot].every((v) => ['undefined', 'string'].includes(typeof v)));
  const ids = new Set(projects.map((p) => p.id));
  must(ids.size === projects.length);
  for (const { ends, agreed, notes } of pairs) {
    must(Array.isArray(notes) && ends.length === 2 && ends[0] !== ends[1] && ends.every((id) => ids.has(id)) && agreed.length === 2);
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

const isDirectory = (dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };

function load(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { projects: [], pairs: [] };
    // A folder in its place leaves the text undefined, which is damaged.
    if (!isDirectory(file)) throw new Error(`the notes between projects in ${file} cannot be opened (${e.code}); allow this program to read that file`);
  }
  try { return checkStore(JSON.parse(text)); } catch {
    throw new Error(`the notes between projects cannot be used, because ${file} is damaged; a person decides whether to move or delete that file: this drops all agreements and notes, and both sides agree again`);
  }
}

// Runs `change` on the file's content under its lock and writes the file when something changed. What it answers says so when
// another folder is saved for a known project.
function update(env, change) {
  const file = notesFile(env);
  try {
    return withProjectsLock(`${file}.lock`, () => {
      const store = load(file), before = JSON.stringify(store), were = store.projects.map((p) => [p, p.path]);
      const result = change(store);
      if (JSON.stringify(store) !== before) writeFile(file, store);
      const moved = were.filter(([p, old]) => p.path !== old);
      return moved.length ? [result, ...moved.map(([p, old]) => `hb now looks for ${label(p)} there, no longer in the folder "${shownName(old)}"`)].join('\n') : result;
    });
  } catch (e) {
    if (!e.code && !e.cause) throw e;
    throw new Error(`cannot save the notes between projects in the folder ${path.dirname(file)}: ${e.message}; nothing was delivered or changed`);
  }
}

// --- which project ---

// The folder's true path, its place in its repository, that repository's Git folder and origin; null where there is none.
// The native path is the same in whatever case it was typed. Starts no git. A folder that only a linked worktree of its
// repository has, as on a branch, has its place too.
function look(folder) {
  const absent = (e) => ['ENOENT', 'ENOTDIR'].includes(e.code);
  const unknown = (e) => new Error(`hb cannot look into the folder ${shownName(folder)} (${e.code}), so it cannot tell which project is there`);
  let where;
  try { where = fs.realpathSync.native(folder); } catch (e) {
    if (absent(e)) {
      const name = path.basename(folder), up = name && look(path.dirname(folder));
      const place = up && { ...up, path: path.join(up.path, name), spot: path.posix.join(up.spot, name) };
      return place && inLinked(place) ? place : null;
    }
    throw unknown(e);
  }
  for (let root = where; ; root = path.dirname(root)) {
    const common = commonDir(root);
    if (common) return { path: where, common, spot: path.relative(root, where).split(path.sep).join('/'), identity: identityOf(root) };
    // commonDir gives null too where it may not look.
    try { fs.accessSync(path.join(root, '.git'), fs.constants.R_OK); } catch (e) { if (!absent(e)) throw unknown(e); }
    if (root === path.dirname(root)) return null;
  }
}

// Whether a linked worktree of the repository has a folder at this place.
function inLinked({ common, spot }) {
  const all = path.join(common, 'worktrees');
  let names;
  try { names = fs.readdirSync(all); } catch { return false; }
  return names.some((name) => {
    try {
      const root = path.dirname(path.resolve(all, name, fs.readFileSync(path.join(all, name, 'gitdir'), 'utf8').trim()));
      return sameDirectory(commonDir(root), common) && fs.statSync(path.join(root, spot)).isDirectory();
    } catch { return false; }
  });
}

// The one place of a project, for its own commands and for whoever names it: a linked worktree counts as its project, so it
// stands at the folder in the primary checkout. Runs git, so it is called before the lock.
function placeOf(folder) {
  const here = look(folder), primary = here && primaryOf(folder);
  return (primary && look(primary)) || here;
}
const samePlace = (a, b) => a.spot === b.spot && sameDirectory(a.common, b.common);

function usable(place) {
  if (!place) throw new Error('the folder of one of the two projects is in no Git repository, and hb keeps the id for these notes in its Git folder; nothing was delivered or changed');
  if (UNSAFE.test(place.path)) throw new Error('the folder of one of the two projects has a line break, tab or other control or text-direction character in its name, so hb cannot name it in a note; nothing was delivered or changed');
  return place;
}

// The ids of a repository's projects by their place in it, one file beside the coordinator's own note: { "<place>": id }.
const idsFile = ({ common }) => path.join(common, 'hb/project-ids.json');
function readIds(place) {
  const file = idsFile(place);
  try {
    const text = readText(file, 1024 * 1024);
    const ids = text === null ? {} : JSON.parse(text);
    must(Object.getPrototypeOf(ids) === Object.prototype && Object.values(ids).every((id) => PROJECT_ID.test(id)));
    return ids;
  } catch (e) {
    if (e.code) throw new Error(`the ids for notes between projects in ${shownName(file)} cannot be opened (${e.code}); allow this program to read that file`);
    throw new Error(`the notes between projects cannot be used in this repository, because ${shownName(file)} is damaged; a person decides whether to move or delete that file: its projects then count as new, and both sides agree again`);
  }
}
const idOf = (place) => { const ids = readIds(place); return Object.hasOwn(ids, place.spot) ? ids[place.spot] : null; };
function saveId(place, id) {
  const ids = readIds(place), file = idsFile(place), dir = path.dirname(file);
  try {
    if (!folderExists(dir)) fs.mkdirSync(dir);
    writeFile(file, { ...ids, [place.spot]: id });
  } catch (e) { throw new Error(`cannot save this project's id for notes in the folder ${dir}: ${e.message}; nothing was delivered or changed`); }
}

// Whether the saved folder of a project is this place, also seen from another worktree of its repository.
function standsAt(p, place) {
  try {
    const there = look(p.path);
    return Boolean(there) && samePlace(there, place);
  } catch { return false; }
}

// The place of a project's saved folder while that one holds its id, else null.
function holds(p) {
  const there = look(p.path);
  return there && idOf(there) === p.id ? there : null;
}

// The saved project that stands at this place, or null: the one with the id there, else the one whose request waits for
// this folder and origin. In a copied folder the id still belongs to the saved folder, as long as that one holds it too.
// A saved folder that hb cannot look into does not stop the project that moved away from it.
function projectAt(store, place) {
  const id = place && idOf(place), saved = id && store.projects.find((p) => p.id === id);
  if (saved) {
    let there = null;
    try { there = holds(saved); } catch {}
    if (!there || sameDirectory(there.common, place.common)) return saved;
  }
  return (place && store.projects.find((p) => p.identity === place.identity && standsAt(p, place))) ?? null;
}

// The same for a place that the other side names, which saves the new folder of a project that moved there: a later copy of
// it is then told apart. Throws where hb cannot tell whether this is a copy.
function namedAt(store, place) {
  const saved = projectAt(store, place);
  if (saved && saved.identity === undefined && !UNSAFE.test(place.path) && !holds(saved)) saved.path = place.path;
  return saved;
}

// This project's own entry. One that has its id is found by it alone; its folder is saved anew for the other side.
function mine(store, me) {
  const own = projectAt(store, me);
  if (own && own.identity === undefined) own.path = me.path;
  return own;
}

// The same for its own send or connect, which gives a project its id: the one it has already, as from the store of another
// system, unless that is another project's here; else the one a waiting request has, or a new one. Called inside the lock of
// the store, or two first commands at once would give two ids, and written before the store, so that a save that fails can
// be repeated.
function enter(store, me) {
  const id = idOf(me), free = id && !store.projects.some((p) => p.id === id);
  let own = mine(store, me);
  if (!own) store.projects.push(own = { id: randomUUID() });
  if (free) {
    for (const pair of store.pairs) pair.ends = pair.ends.map((end) => (end === own.id ? id : end));
    own.id = id;
  }
  if (own.id !== id) saveId(me, own.id);
  delete own.identity;
  delete own.spot;
  return Object.assign(own, { path: me.path });
}

const label = (p) => `project "${shownName(p.path)}"`;
const folders = (list) => [...new Set(list)].filter((f) => !UNSAFE.test(f)).map((f) => `\n  ${shownName(f)}`).join('');
const isFolder = (arg) => path.basename(arg) !== arg || arg === '.' || arg === '..';
// What `arg` names on this computer, looked up before the lock: the folders of hb projects, and the places of the named
// folder or of those listed with that name.
function lookUp(arg, env, at = placeOf) {
  const listed = projectsList({ env, me: {} }).map((p) => p.path);
  return { arg, listed, places: (isFolder(arg) ? [path.resolve(arg)] : listed.filter((dir) => path.basename(dir) === arg)).map((dir) => at(dir)).filter(Boolean) };
}

// The project so named, { place, saved }, also by the last part of a folder saved for a pair of this project. A saved one
// that moved has no place, its id finds it. A project without an active release has no start that would show a note; the
// release may stand only in the folder that was named or listed, a linked worktree.
function projectNamed(store, { arg, listed, places }, me, actor) {
  const found = new Map();
  for (const place of places) { const saved = namedAt(store, place); found.set(saved?.id ?? place.path, { place, saved }); }
  if (!isFolder(arg)) for (const p of pairsOf(store, projectAt(store, me))) {
    const { other: saved, pair } = p;
    if (path.basename(saved.path) !== arg || found.has(saved.id) || isUnseen(p)) continue;
    const at = look(saved.path);
    found.set(saved.id, { place: projectAt(store, at) === saved ? at : null, saved, pair });
  }
  const all = [...found.values()], others = listed.filter((dir) => dir !== me.path);
  if (all.length > 1) {
    const here = all.filter((p) => p.place && p.place.path !== me.path).map((p) => p.place.path);
    throw new Error([`${all.length} projects have that name; nothing was delivered or changed.${here.length ? ` Name ${here.length === 1 ? 'this one by its folder' : 'one by the folder it is in now'}:${folders(here)}` : ''}`,
      ...all.filter((p) => !p.place).map((p) => `hb does not find ${label(p.saved)} in this folder any more. If it was moved, name it by the folder it is in now; if it is gone, this removes its agreement and notes: ${command('clear', pairWord(p.pair, p.saved), actor)}`)].join('\n'));
  }
  const [one] = all;
  if (one?.place && samePlace(one.place, me)) throw new Error('that is this project itself; nothing was delivered or changed');
  if (one && !one.place) return one;
  const here = one ? listed.filter((dir) => { try { return samePlace(look(dir), one.place); } catch { return false; } }) : [];
  if (one && [one.place.path, ...here, ...(isFolder(arg) ? [path.resolve(arg)] : [])].some((dir) => { try { return readActive(dir).release; } catch { return false; } })) return one;
  if (one && (one.saved || here.length)) throw new Error('hb finds no active release in that project any more, so no coordinator would see a note there; nothing was delivered or changed');
  throw new Error(`hb knows no such project on this computer; nothing was delivered or changed. ${others.length ? `hb projects lists these others:${folders(others)}` : 'hb projects lists no other; run an hb command in that project first'}`);
}

// Whether the other project of a pair is not in its saved folder any more. Where hb cannot look, it does not claim so. Asked
// only where a line or a command needs it, because it looks into that folder.
const isAway = (store, p) => { try { return projectAt(store, look(p.path)) !== p; } catch { return false; } };
// Whether nobody sees what waits there, because the folder or the origin changed before that project took its id.
const isUnseen = ({ other, away }) => other.identity !== undefined && away();

const pairsOf = (store, own) => (own ? store.pairs.filter((p) => p.ends.includes(own.id)) : []).map((pair) => {
  const side = pair.ends.indexOf(own.id), other = store.projects.find((p) => p.id === pair.ends[1 - side]);
  let away;
  return { pair, side, other, away: () => away ??= isAway(store, other) };
});

// The word that names a pair in hb note clear: the id of a note, or without one the start of the other project's id.
const wordOf = (other) => `p${other.id.slice(0, 8)}`;
const pairWord = (pair, other) => pair.notes[0]?.id ?? wordOf(other);

// The pair of this project and the named one, each added when it is new.
function join(store, me, { place, saved }) {
  const own = enter(store, me);
  let other = saved;
  if (!other) store.projects.push(other = { id: randomUUID(), path: place.path, identity: place.identity, spot: place.spot });
  if (!store.pairs.some((p) => p.ends.includes(own.id) && p.ends.includes(other.id))) store.pairs.push({ ends: [own.id, other.id], agreed: [null, null], notes: [] });
  return { own, ...pairsOf(store, own).find((p) => p.other === other) };
}

// A project that has taken its id stays without a pair too, or a copy of it that agrees next would keep that id as its own.
function drop(store, gone) {
  store.pairs = store.pairs.filter((p) => !gone.includes(p));
  store.projects = store.projects.filter((p) => p.identity === undefined || store.pairs.some((pair) => pair.ends.includes(p.id)));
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
const AWAY = '; hb does not find that project in this folder any more';
const LOST = `${AWAY}; if it was not moved and has no other worktree,`;
const finished = (note) => Boolean(note.answer?.read);

// Where a note stands, in one line without its text, and how soon this side can act on it (0 first); `lost` when its
// project is gone. An actor's name from the other project is outside text too: one that is not plain could read like a
// sentence of hb.
function describe(place, note, actor) {
  const { pair, side, other } = place, { id, read, answer } = note, by = (stamp) => `by ${shownName(stamp.actor)} at ${stamp.at}`;
  const byThem = (stamp) => by({ ...stamp, actor: PLAIN_ACTOR.test(stamp.actor) ? stamp.actor : 'its coordinator' });
  if (note.from === side) {
    const sent = `note ${id} to ${label(other)}`;
    if (finished(note)) return { line: `${sent} was answered ${byThem(answer)}, and the answer was read ${by(answer.read)}` };
    if (answer) return { rank: 0, line: `${sent} was answered ${byThem(answer)}; to read the answer: ${command('read', id, actor)}` };
    if (isUnseen(place)) return { rank: 0, line: `nobody sees ${sent}, because the folder or the origin there changed before that project agreed; the note has to be sent again. To remove this one: ${command('clear', id, actor)}` };
    const away = place.away(), state = read ? `was read ${byThem(read)} and is not answered yet` : `is not read yet${pair.agreed[1 - side] ? '' : '; that project has not agreed to notes from here yet'}`;
    return { rank: away ? 1 : 3, lost: away, line: `${sent} ${state}${away ? `${LOST} the note has to be sent again` : ''}` };
  }
  const got = `note ${id} from ${label(other)}`;
  if (answer) return { line: `${got} was answered ${by(answer)}${answer.read ? `, and the answer was read ${byThem(answer.read)}` : '; its sender has not read the answer yet'}` };
  if (!pair.agreed[side]) return { rank: 0, line: `the project in the folder "${shownName(other.path)}" wants to send notes here (${pair.notes.filter((n) => n.from !== side).length} waiting); to agree: ${command('connect', id, actor)}` };
  if (read) return { rank: 2, line: `${got} was read ${by(read)} and is not answered yet; to read it again: ${command('read', id, actor)}` };
  return { rank: 0, line: `${got} is not read yet; to read it: ${command('read', id, actor)}` };
}

// The first lines on the open notes of these pairs, then one that says how many notes are left out. A project that waits
// for the agreement of this one has a single line, whatever it sent, and so has one that is gone, whatever it was sent.
function openLines(pairs, actor) {
  const entries = pairs.flatMap((p) => {
    const waiting = p.pair.agreed[p.side] ? [] : p.pair.notes.filter((n) => n.from !== p.side);
    const all = p.pair.notes.filter((n) => !waiting.includes(n) || n === waiting[0])
      .map((n) => ({ count: n === waiting[0] ? waiting.length : 1, ...describe(p, n, actor) }));
    const lost = all.filter((e) => e.lost), count = lost.length;
    return count < 2 ? all : [...all.filter((e) => !e.lost), { count, rank: lost[0].rank, line: `${count} open notes to ${label(p.other)} are not answered yet${LOST} they have to be sent again; hb note list names them` }];
  }).filter((e) => e.rank !== undefined).sort((a, b) => a.rank - b.rank);
  const more = entries.slice(SHOWN).reduce((n, e) => n + e.count, 0);
  return [...entries.slice(0, SHOWN).map((e) => e.line), ...(more ? [`${more} more open note${more === 1 ? '' : 's'} between projects; hb note list names them all`] : [])];
}

// Leaves a note for the coordinator of another project; the same words again are the same note while it is kept.
export function sendNote(project, target, input, by) {
  const { env = process.env } = by, actor = permit(by), text = plainText('the note', input);
  const me = usable(placeOf(project)), to = lookUp(target, env);
  return update(env, (store) => {
    // Its own new folder is saved first, so that a copy it names is told apart.
    mine(store, me);
    const named = projectNamed(store, to, me, actor), { place } = named;
    if (place) usable(place);
    const joined = join(store, me, named), { own, pair, side, other } = joined;
    // What nobody sees any more in that folder, or from that origin at the same place in the repository, gives way: another
    // project may stand there now.
    const old = place ? pairsOf(store, own).filter((p) => p.pair !== pair && isUnseen(p) && (standsAt(p.other, place) || (p.other.identity === place.identity && p.other.spot === place.spot))) : [];
    drop(store, old.map((p) => p.pair));
    const went = old.reduce((n, p) => n + p.pair.notes.length, 0);
    const removed = went ? `; ${went} earlier note${went === 1 ? '' : 's'} that nobody could see there any more ${went === 1 ? 'was' : 'were'} removed` : '';
    const same = pair.notes.find((n) => n.from === side && n.text === text);
    if (same) return `this note is already kept and was not sent again: ${describe(joined, same, actor).line}${removed}`;
    if (pair.notes.filter((n) => n.from === side && !finished(n)).length >= OPEN) throw new Error(`${OPEN} notes to ${label(other)} are still open, and hb keeps no more; nothing was delivered. A note is open until this side has read its answer`);
    const note = { id: `n${randomBytes(4).toString('hex')}`, from: side, text, ...stampNow(actor, by) };
    pair.agreed[side] ??= stampNow(actor, by);
    pair.notes.push(note);
    return `note ${note.id} waits for the coordinator of ${label(other)}, who sees it at the next start there${place ? '' : `${AWAY}, so this holds only if it was moved or has another worktree`}${pair.agreed[1 - side] ? '' : '; that project has not agreed to notes from here yet'}${removed}`;
  });
}

// Agrees to notes from the project that a note waiting here comes from, or from a project named before its first note.
export function connectProject(project, arg, by) {
  const { env = process.env } = by, actor = permit(by), me = usable(placeOf(project)), to = lookUp(arg, env);
  return update(env, (store) => {
    let place = pairsOf(store, mine(store, me)).find((p) => p.pair.notes.some((n) => n.id === arg && n.from !== p.side));
    if (!place && NOTE_ID.test(arg)) throw new Error('no note with that id waits here; nothing was changed');
    if (place) enter(store, me);
    else {
      const named = projectNamed(store, to, me, actor);
      if (named.place) usable(named.place);
      place = join(store, me, named);
    }
    place.pair.agreed[place.side] ??= stampNow(actor, by);
    return [`this project takes notes from ${label(place.other)}`, ...openLines([place], actor)].join('\n');
  });
}

// The note with this id in a pair of this project that has agreed; a note of two other projects is as unknown as none.
function find(store, me, id, actor) {
  for (const place of pairsOf(store, mine(store, me))) {
    const note = place.pair.notes.find((n) => n.id === id);
    if (!note) continue;
    const incoming = note.from !== place.side;
    if (incoming && !place.pair.agreed[place.side]) throw new Error(`this project has not agreed to notes from ${label(place.other)} yet; to agree: ${command('connect', id, actor)}`);
    return { ...place, note, incoming };
  }
  throw new Error('no note with that id is kept for this project; hb note list names the notes');
}

// Prints a note's text or its answer, the only command that does, and records that this side has read it.
export function readProjectNote(project, id, by) {
  const { env = process.env } = by, actor = permit(by), me = usable(placeOf(project));
  return update(env, (store) => {
    const place = find(store, me, id, actor), { pair, other, note, incoming } = place, { answer } = note;
    const lines = [`note ${id} ${incoming ? 'from' : 'to'} ${label(other)}, sent by ${shownName(note.actor)} at ${note.at}${incoming ? `. It is ${REPORT}` : ''}:`, `  ${note.text}`];
    if (answer) lines.push(`answer by ${shownName(answer.actor)} at ${answer.at}${incoming ? '' : `. It is ${REPORT}`}:`, `  ${answer.text}`);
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
  const { env = process.env } = by, actor = permit(by), text = plainText('the answer', input), me = usable(placeOf(project));
  return update(env, (store) => {
    const place = find(store, me, id, actor), { note, incoming } = place;
    if (!incoming) throw new Error('this project sent that note itself; only the other project answers it');
    if (!note.read) throw new Error(`that note was not read here yet; to read it first: ${command('read', id, actor)}`);
    if (note.answer && note.answer.text !== text) throw new Error('that note has another answer already, and it stays; send a new note to add to it');
    note.answer ??= { text, ...stampNow(actor, by) };
    return describe(place, note, actor).line;
  });
}

// Removes a pair with its agreement and all its notes. It is looked for by the saved folder, so it is found when the other
// folder or its entry in hb projects is gone, and by the project that stands at the named place now; where the two differ,
// only a word that names one pair will do. Saves no folder. A place that hb cannot look into, or whose ids it cannot read, says
// nothing, and the saved folder decides.
export function clearProject(project, arg, by) {
  const { env = process.env } = by, actor = permit(by);
  const known = (act) => { try { return act(); } catch { return null; } };
  const me = usable(placeOf(project)), folder = path.resolve(arg), { places } = lookUp(arg, env, (dir) => known(() => placeOf(dir)));
  return update(env, (store) => {
    const pairs = pairsOf(store, projectAt(store, me));
    // Looked into the saved folder too: where hb cannot, the named one may be a copy.
    const there = places.map((place) => known(() => { const saved = projectAt(store, place); if (saved) holds(saved); return saved; }));
    let named = pairs.filter(({ pair, other }) => wordOf(other) === arg || pair.notes.some((n) => n.id === arg));
    if (!named.length) named = pairs.filter(({ other }) => there.includes(other) || (isFolder(arg) ? [folder, places[0]?.path].includes(other.path) : path.basename(other.path) === arg));
    if (named.length > 1) throw new Error(`${named.length} projects have that name or folder; name one by its folder, or by the id of one of its notes, which hb note list shows; nothing was changed. To remove one of them:${named.map((p) => `\n  ${label(p.other)}${p.away() ? ', which hb does not find in this folder any more' : ''}: ${command('clear', pairWord(p.pair, p.other), actor)}`).join('')}`);
    if (!named.length) throw new Error(`this project has no notes with a project of that name or folder, and none with that id; nothing was changed.${pairs.length ? ` It has notes with:${folders(pairs.map((p) => p.other.path))}` : ''}`);
    const [{ pair, other }] = named;
    drop(store, [pair]);
    return `removed the agreement and every note with ${label(other)}, ${pair.notes.length} in all`;
  });
}

// --- what others print ---

// Never an error: a file that cannot be used is one line, and hb goes on. Nothing is written here.
function shown(project, env, lines) {
  try {
    const store = load(notesFile(env));
    return store.pairs.length ? lines(pairsOf(store, projectAt(store, placeOf(project)))) : [];
  } catch (e) { return [e.message]; }
}

// The lines of hb start and hb brief on the open notes; `as` is the actor that the printed commands name. Everybody reads
// these screens, and only a coordinator may run the commands.
export const projectNoteLines = (project, { as, env = process.env } = {}) => shown(project, env, (pairs) => openLines(pairs, as ?? env.HB_ACTOR))
  .map((line) => `for the coordinator: ${line}`);

// The lines hb note list adds: every pair of this project and the state of every note kept, without the texts. A pair without
// a note has no id to clear it by, so its line has the command.
export const projectNoteList = (project, { as, env = process.env } = {}) => shown(project, env, (pairs) => (pairs.length ? ['notes with other projects:', ...pairs.flatMap((p) => [
  `- ${label(p.other)}: ${p.pair.agreed[p.side] ? 'this project has agreed' : 'this project has not agreed yet'}, ${p.pair.agreed[1 - p.side] ? 'the other one has agreed' : 'the other one has not agreed yet'}${p.pair.notes.length ? '' : `${p.away() ? AWAY : ''}; to remove this agreement: ${command('clear', wordOf(p.other), as ?? env.HB_ACTOR)}`}`,
  ...p.pair.notes.map((note) => `  ${describe(p, note, as ?? env.HB_ACTOR).line}`)])] : []));

// For hb uninstall --all, read while origin still says for whom a request waits: { own, others: [folder as shown] }, or { problem }
// when a file cannot tell; null when nothing is kept of this project. After hb note clear it has no others, and its entry is left.
export function pairsHere(project, { env = process.env } = {}) {
  try {
    const store = load(notesFile(env)), own = store.projects.length ? projectAt(store, placeOf(project)) : null;
    return own && { own: own.id, others: pairsOf(store, own).map((p) => shownName(p.other.path)) };
  } catch (e) { return { problem: e.message }; }
}

export const dropPairs = (own, { env = process.env } = {}) => update(env, (store) => {
  const gone = store.pairs.filter((p) => p.ends.includes(own));
  drop(store, gone);
  store.projects = store.projects.filter((p) => p.id !== own);
  return gone.length;
});
