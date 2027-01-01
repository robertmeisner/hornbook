// hb store sources (DH-3184): a list in Git names a finished result by its hash and the files needed to change it later,
// each by a folder name and a path inside that folder. This only reads, and tells which of them are still there.
// No line and no refusal prints the place of a folder given with --folder, so a raw system message, which does, never gets out.
import fs from 'node:fs';
import path from 'node:path';
import { prospectiveRealpath, within } from './names.mjs';
import { hashFile, objectPath, parseHash, storeRoot } from './store.mjs';

const isLine = (v) => typeof v === 'string' && v.trim() !== '' && !/[\p{Cc}\u2028\u2029]/u.test(v);
const FOLDER = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*$/u;
// Two spellings that one of Linux, macOS and Windows takes for the same file count as one on all of them.
const fold = (rel) => rel.normalize('NFC').toLowerCase();

// A field name for a refusal; one with a slash can be a private place, so it is left out.
const named = (key) => (/[\\/]/.test(key) ? '' : ` ${JSON.stringify(key)}`);

// Refuses valid JSON in which an object names a field twice: JSON.parse keeps only the last one, so files would go unreported.
function refuseTwice(text) {
  const open = [];
  for (const { 0: token, 1: key, index } of text.matchAll(/("[^"\\]*(?:\\.[^"\\]*)*")(?:\s*:)?|[{}]/g)) {
    if (token === '{') open.push(new Set());
    else if (token === '}') open.pop();
    else if (token !== key) {
      const field = JSON.parse(key);
      if (open.at(-1).has(field)) throw new Error(`line ${text.slice(0, index).split('\n').length}: the field${named(field)} is written twice`);
      open.at(-1).add(field);
    }
  }
}

function readList(file) {
  const name = path.basename(file);
  const bad = (why) => new Error(`${name} is not a valid list: ${why}`);
  let text, list;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw new Error(`cannot read the list ${name} (${e.code})`); }
  text = text.replace(/^\uFEFF/, '');
  // The message of JSON.parse can end with a piece of the text in quotes, which can hold a private place.
  try { list = JSON.parse(text); } catch (e) { throw bad(e.message.split(/, (?:\.{3})?"/)[0]); }
  try { refuseTwice(text); } catch (e) { throw bad(e.message); }
  // An unknown field is refused, because a mistyped "rebuilt" would otherwise read as nobody tried.
  const fields = (where, value, names, optional = []) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad(`${where} must be an object with ${names.join(', ')}`);
    const missing = names.find((k) => !Object.hasOwn(value, k));
    if (missing) throw bad(`${where} has no "${missing}"`);
    const extra = Object.keys(value).find((k) => !names.includes(k) && !optional.includes(k));
    if (extra !== undefined) throw bad(`${where} has an unknown field${named(extra)}`);
  };
  const line = (where, value, key) => { if (!isLine(value[key])) throw bad(`${where}: "${key}" must be one line of text`); };
  const hash = (where, value, orUnknown = '') => {
    try { return parseHash(value.sha256); } catch { throw bad(`${where}: "sha256" must be sha256:<64 hex characters> or the 64 hex characters${orUnknown}`); }
  };
  fields('the list', list, ['result', 'files'], ['rebuilt']);
  fields('the result', list.result, ['name', 'sha256']);
  line('the result', list.result, 'name');
  if (Object.hasOwn(list, 'rebuilt')) line('the list', list, 'rebuilt');
  if (!Array.isArray(list.files) || !list.files.length) throw bad('"files" must name at least one file');
  const files = list.files.map((entry, i) => {
    const at = `file ${i + 1}`;
    fields(at, entry, ['role', 'folder', 'path', 'sha256']);
    for (const key of ['role', 'folder', 'path']) line(at, entry, key);
    const folder = entry.folder.normalize('NFC');
    if (!FOLDER.test(folder)) throw bad(`${at}: "folder" must be a short name of letters, digits, dots, dashes and underscores`);
    const { role, path: rel } = entry;
    // An absolute path can itself be a private place, so the refusal does not repeat it.
    if (/^(?:[\\/]|[a-z]:)/i.test(rel)) throw new Error(`${at} (${role}, in ${folder}): its path is absolute or has a drive letter; write the path inside the folder`);
    const label = `${at} (${role}, ${folder}/${rel})`;
    if (rel.includes('\\')) throw new Error(`${label}: its path has a backslash; write it with /`);
    const parts = rel.split('/').filter((p) => p !== '' && p !== '.');
    if (parts.includes('..')) throw new Error(`${label}: its path has a ..; write the path inside the folder`);
    if (!parts.length) throw new Error(`${label}: its path names no file`);
    return { role, folder, rel, label, parts, hex: entry.sha256 === 'unknown' ? null : hash(label, entry, ', or the word unknown') };
  });
  return { result: { name: list.result.name, hex: hash('the result', list.result) }, files, rebuilt: list.rebuilt };
}

// Map of folder name -> its real place, from the `<name>=<path>` texts of --folder.
function readFolders(options, files) {
  const used = [...new Set(files.map((f) => f.folder))];
  const places = new Map();
  for (const option of options) {
    const [, given = '', place] = /^([^=]+)=(.+)$/s.exec(option) ?? [];
    const name = given.normalize('NFC');
    if (!FOLDER.test(name)) throw new Error('--folder takes <name>=<path>, such as --folder work=../moved/work');
    if (!used.includes(name)) throw new Error(`--folder ${name}: the list does not use this folder name; it uses ${used.join(', ')}`);
    if (places.has(name)) throw new Error(`--folder ${name} is given twice`);
    let real;
    try { if (fs.statSync(place).isDirectory()) real = fs.realpathSync.native(place); } catch (e) {
      if (!gone(e)) throw new Error(`--folder ${name}: its path cannot be read (${e.code})`);
      if (place.startsWith('~')) throw new Error(`--folder ${name}: its path is not found, because the shell did not replace ~; give the full or a relative path`);
    }
    if (!real) throw new Error(`--folder ${name}: its path is not a folder`);
    places.set(name, real);
  }
  return places;
}

const gone = (e) => e.code === 'ENOENT' || e.code === 'ENOTDIR';
const failed = (e) => (gone(e) ? { state: 'missing' } : { state: 'unknown', why: `it cannot be read${e.code ? `, ${e.code}` : ''}` });

// Whether a path that cannot be followed to its end leads out of `root`, as far as its links can be followed.
function leadsOut(file, root) {
  for (let links = 0; links < 40; links++) {
    // The longest beginning that can be followed, and the part after it, which is a link or the end.
    let dir = path.dirname(file), part = path.basename(file), real;
    while (!real) {
      try { real = prospectiveRealpath(dir); } catch {
        if (dir === path.dirname(dir)) return true; // the top of another drive
        part = path.basename(dir);
        dir = path.dirname(dir);
      }
    }
    const at = path.join(real, part);
    if (!within(at, root)) return true;
    let target;
    try { target = fs.readlinkSync(at); } catch { return false; }
    // Not path.join, which would drop a .. together with the link before it.
    file = path.isAbsolute(target) ? target : `${real}${path.sep}${target}`;
  }
  return false;
}

// `name` in the Unicode form in which the folder `dir` holds it; a move between systems can change the form.
function storedName(dir, name) {
  const composed = name.normalize('NFC');
  const there = [name, composed, name.normalize('NFD')].find((form) => fs.lstatSync(path.join(dir, form), { throwIfNoEntry: false }));
  if (there !== undefined) return there;
  // Any other form, such as a mixed one, shows only in the list of the folder.
  try { return fs.readdirSync(dir).find((n) => n.normalize('NFC') === composed) ?? name; } catch (e) {
    if (gone(e)) return name;
    throw e;
  }
}

// { place, listed }: the real place of an entry, and its path as listed with the stored names. The place is worked out
// even where the system cannot follow the path, so only `listed` tells whether the file can be opened. Each part is
// followed on its own, so that a link out of the folder is refused even where what lies behind it cannot be read.
function placeOf(root, { parts, label }) {
  let at = root, listed = root;
  for (const part of parts) {
    const name = storedName(at, part), next = path.join(at, name);
    listed = path.join(listed, name);
    let error;
    try { at = prospectiveRealpath(next); } catch (e) { error = e; }
    if (error ? leadsOut(next, root) : !within(at, root)) throw Object.assign(new Error(`${label}: a link leads out of the folder`), { refused: true });
    if (error) throw error;
  }
  return { place: at, listed };
}

// { state, why } of the file at `file`. Only a regular file is opened; a pipe there would never answer.
function stateOf(file, hex) {
  try {
    if (!fs.statSync(file).isFile()) return { state: 'missing' };
    if (!hex) return { state: 'unknown', why: 'its content was never recorded' };
    return { state: hashFile(file) === hex ? 'unchanged' : 'changed' };
  } catch (e) { return failed(e); }
}

// The report as { ok, lines }; ok only when the result is whole and every file unchanged. Throws before it reads any
// declared file when the list, a path in it or a --folder is refused.
export function resultSources(project, listFile, folderOptions = []) {
  const { result, files, rebuilt } = readList(listFile);
  const places = readFolders(folderOptions, files);
  const object = objectPath(storeRoot(project), result.hex);
  const seen = new Map();
  for (const file of files) {
    const root = places.get(file.folder);
    const keys = [`${file.folder}\0${fold(file.parts.join('/'))}`];
    if (!root) file.found = { state: 'unknown', why: `no --folder was given for ${file.folder}` };
    else {
      try {
        Object.assign(file, placeOf(root, file));
        keys.push(file.place, `${root}\0${fold(path.relative(root, file.place))}`);
      } catch (e) {
        if (e.refused) throw e;
        file.found = failed(e);
      }
    }
    const twin = keys.map((k) => seen.get(k)).find(Boolean);
    if (twin) throw new Error(`${file.label} is the same place as ${twin}`);
    for (const key of keys) seen.set(key, file.label);
  }
  const stored = stateOf(object, result.hex);
  const say = (what, state, why) => `${what}: ${state}${why ? ` (${why})` : ''}`;
  const found = files.map((f) => f.found ?? stateOf(f.listed, f.hex));
  return {
    ok: stored.state === 'unchanged' && found.every((f) => f.state === 'unchanged'),
    lines: [
      say(`result ${result.name}`, { unchanged: 'whole', changed: 'damaged' }[stored.state] ?? stored.state, stored.why),
      ...files.map((f, i) => say(`${f.role} ${f.folder}/${f.rel}`, found[i].state, found[i].why)),
      `rebuild: ${rebuilt ?? 'nobody tried to rebuild the result from these files'}`,
    ],
  };
}
