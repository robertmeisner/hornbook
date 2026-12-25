// The 3D worlds a project adds to Fun mode (DH-2936): the build takes them out of a component into the release and writes down what it took; hb ui and hb
// validate read them from there and from nowhere else. What a world may be is src/own-worlds.mjs. None of a world's code runs here.
import fs from 'node:fs';
import path from 'node:path';
import { fileFault, nameFault, readAbout, sizeFault, worldsIn } from './own-worlds.mjs';
import { copyFile, hashBytes, hashFile, readJson, storeDir } from './util.mjs';

/** The component that ships hb's own worlds. The panel serves those from hb itself, so a release takes no file of it. */
export const SHIPPED_COMPONENT = 'fun-worlds';
const FOLDER = 'worlds';

const inside = (child, parent) => { const rel = path.relative(parent, child); return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };

/** Where a git source comes from in words for people: no name or password of the address, and no folder of this computer. */
function placeOf({ repo, url }) {
  if (!url) return repo;
  const at = /^(?:https|ssh):\/\//.test(url) ? new URL(url) : null, scp = !at && /^(?:[^@/\\]+@)([^:/\\]{2,}):(?!\/\/)(.+)$/.exec(url);
  const [host, rest] = at ? [at.host, at.pathname] : scp ? [scp[1], scp[2]] : [];
  return host ? `${host}/${rest.replace(/^\/+/, '').replace(/(?:\.git)?\/*$/, '')}` : 'a git repository on this computer';
}

/** Does the source lie in the project itself? A world from git, also one that an extended harness brings, does not: nobody here wrote it. */
function isOwn(project, source, root) {
  const at = fs.realpathSync(root), cache = path.join(storeDir(), 'cache');
  return source.type === 'local' && inside(at, fs.realpathSync(project)) && !(fs.existsSync(cache) && inside(at, fs.realpathSync(cache)));
}

/**
 * Copies the worlds of the component `cid` below `out` and answers their records for release.json; `taken` holds those of the other components. `own` in a
 * record says that hb validate may play the world. Throws a sentence that names the component and the file when something is not as it must be.
 */
export function takeWorlds(cid, { source }, { root, files }, { project, out, taken }) {
  const refuse = (why) => { throw new Error(`components.${cid}: ${why}`); };
  const found = worldsIn(cid, files), own = isOwn(project, source, root);
  if (!found.length) refuse('there is no world in it: neither its folder nor a folder in it holds an index.js; hb guide ui-fun-worlds says how a world is made');
  return found.map(({ id, folder, files: names }) => {
    const wrong = nameFault(id); if (wrong) refuse(wrong);
    const other = taken.find((w) => w.id.toLowerCase() === id.toLowerCase());
    if (other) refuse(`its world ${id} has the same name as the one of components.${other.component}; rename one of the two`);
    const fault = names.map(fileFault).find(Boolean); if (fault) refuse(folder + fault);
    const heavy = sizeFault(names.reduce((n, name) => n + fs.statSync(path.join(root, folder, name)).size, 0)); if (heavy) refuse(`${id}: ${heavy}`);
    for (const name of names) copyFile(path.join(root, folder, name), path.join(out, FOLDER, id, name));
    return { id, component: cid, from: source.type === 'git' ? placeOf(source) : own ? 'this project' : 'the setup this project builds on', own,
      files: Object.fromEntries(names.map((name) => [name, hashFile(path.join(out, FOLDER, id, name))])) };
  });
}

/**
 * The added worlds of the release in `dir`: { id, component, from, own, folder, names, name, about, read }. `name` and `about` are null while its world.json or its
 * picture is not right; read(file) answers the bytes the build took, or null for a file it did not take and for one that was changed since.
 */
export function addedWorlds(dir, { worlds = [] } = readJson(path.join(dir, 'release.json'))) {
  return worlds.filter((w) => !nameFault(w.id)).map((w) => {
    const folder = path.join(dir, FOLDER, w.id);
    const read = (name) => {
      if (!Object.hasOwn(w.files, name) || fileFault(name)) return null;
      try { const bytes = fs.readFileSync(path.join(folder, name)); return hashBytes(bytes) === w.files[name] ? bytes : null; } catch { return null; }
    };
    const { name, about, sound, wrong } = readAbout(read('world.json')), ready = !wrong.length && Object.hasOwn(w.files, 'thumb.jpg') && Object.hasOwn(w.files, 'index.js');
    return { id: w.id, component: w.component, from: w.from, own: w.own === true, folder, names: Object.keys(w.files), name: ready ? name : null, about: ready ? about : null, sound, read };
  });
}
