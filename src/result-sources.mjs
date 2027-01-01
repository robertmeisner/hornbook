// hb store sources (DH-3184): a list in Git names a finished result by its hash and the files needed to change it later,
// each by a folder name and a path inside that folder. This only reads, and tells which of them are still there.
// No line and no refusal prints where a folder lies on this computer, so a raw system message, which does, never gets out.
import fs from 'node:fs';
import path from 'node:path';
import { prospectiveRealpath, within } from './names.mjs';
import { hashFile, objectPath, parseHash, storeRoot } from './store.mjs';

const isLine = (v) => typeof v === 'string' && v.trim() !== '' && !/[\p{Cc}\u2028\u2029]/u.test(v);
const FOLDER = /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u;
// Two spellings that one of Linux, macOS and Windows takes for the same file count as one on all of them.
const fold = (rel) => rel.normalize('NFC').toLowerCase();

function readList(file) {
  const name = path.basename(file);
  const bad = (why) => new Error(`${name} is not a valid list: ${why}`);
  let text, list;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw new Error(`cannot read the list ${name} (${e.code})`); }
  try { list = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw bad(e.message); }
  // An unknown field is refused, because a mistyped "rebuilt" would otherwise read as nobody tried.
  const fields = (where, value, names, optional = []) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad(`${where} must be an object with ${names.join(', ')}`);
    const missing = names.find((k) => !Object.hasOwn(value, k));
    if (missing) throw bad(`${where} has no "${missing}"`);
    const extra = Object.keys(value).find((k) => !names.includes(k) && !optional.includes(k));
    if (extra !== undefined) throw bad(`${where} has an unknown field ${JSON.stringify(extra)}`);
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
    if (!FOLDER.test(entry.folder)) throw bad(`${at}: "folder" must be a short name of letters, digits, dots, dashes and underscores`);
    const { role, folder, path: rel } = entry;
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
    const [, name, place] = /^([^=]+)=(.+)$/s.exec(option) ?? [];
    if (!name) throw new Error('--folder takes <name>=<path>, such as --folder work=../moved/work');
    if (!used.includes(name)) throw new Error(`--folder ${name}: the list does not use this folder name; it uses ${used.join(', ')}`);
    if (places.has(name)) throw new Error(`--folder ${name} is given twice`);
    let real;
    try { if (fs.statSync(place).isDirectory()) real = fs.realpathSync.native(place); } catch (e) {
      if (!gone(e)) throw new Error(`--folder ${name}: its path cannot be read (${e.code})`);
    }
    if (!real) throw new Error(`--folder ${name}: its path is not a folder`);
    places.set(name, real);
  }
  return places;
}

const gone = (e) => e.code === 'ENOENT' || e.code === 'ENOTDIR';
const failed = (e) => (gone(e) ? { state: 'missing' } : { state: 'unknown', why: `it cannot be read${e.code ? `, ${e.code}` : ''}` });

// The place of a link that cannot be followed to its end, as far as it can be followed.
function reachOf(link) {
  let target = path.resolve(path.dirname(link), fs.readlinkSync(link));
  for (;;) {
    try { return prospectiveRealpath(target); } catch (e) {
      if (target === path.dirname(target)) throw e;
      target = path.dirname(target);
    }
  }
}

// The real place of an entry. Each part is followed on its own, so that a link out of the folder is refused even where
// what lies behind it cannot be read.
function placeOf(root, { parts, label }) {
  let at = root;
  for (const part of parts) {
    const next = path.join(at, part);
    let error;
    try { at = prospectiveRealpath(next); } catch (e) {
      error = e;
      if (fs.lstatSync(next).isSymbolicLink()) at = reachOf(next);
    }
    if (!within(at, root)) throw Object.assign(new Error(`${label}: a link leads out of the folder`), { refused: true });
    if (error) throw error;
  }
  return at;
}

// { state, why } of the file at `place`. Only a regular file is opened; a pipe there would never answer.
function stateOf(place, hex) {
  try {
    if (!fs.statSync(place).isFile()) return { state: 'missing' };
    if (!hex) return { state: 'unknown', why: 'its content was never recorded' };
    return { state: hashFile(place) === hex ? 'unchanged' : 'changed' };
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
        file.place = placeOf(root, file);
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
  const found = files.map((f) => f.found ?? stateOf(f.place, f.hex));
  return {
    ok: stored.state === 'unchanged' && found.every((f) => f.state === 'unchanged'),
    lines: [
      say(`result ${result.name}`, { unchanged: 'whole', changed: 'damaged' }[stored.state] ?? stored.state, stored.why),
      ...files.map((f, i) => say(`${f.role} ${f.folder}/${f.rel}`, found[i].state, found[i].why)),
      `rebuild: ${rebuilt ?? 'nobody tried to rebuild the result from these files'}`,
    ],
  };
}
