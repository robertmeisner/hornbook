// The 3D worlds of Fun mode in the panel (DH-2895): which project shows them, which worlds there are, and their files. Those
// that come with hb are in this hb's own components/fun-worlds, are read once at start and are served by name from that list,
// for every project of the panel while one of them runs a release that has the component on. Those a project added itself (DH-2936) are read from the
// release it runs, for that project alone. What a world is called is data: none of its code runs here.
import fs from 'node:fs';
import path from 'node:path';
import { addedWorlds } from './added-worlds.mjs';
import { builderRoot } from './identity.mjs';
import { isAside, readAbout } from './own-worlds.mjs';
import { readActive, releasePath } from './project.mjs';
import { readJson } from './util.mjs';

// The copy of hb kept for a release (src/host.mjs) holds no worlds, so this one is asked for and not required.
const optional = (e) => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; return {}; };
const { headersOf } = await import('../components/fun-worlds/tools/policy.mjs').catch(optional);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.mp3': 'audio/mpeg' };
// What a browser may load: the frame, the stage, the library, the worlds and, for the page around them, the sounds. The handbook, the sample and the tools stay here.
const SERVED = /^(?:frame\.html|sounds\/[\w-]+\.mp3|(?:stage|three\/build|worlds\/[\w-]+)\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:js|jpg|png))$/;
const EXAMPLE = '_template';

function filesOf(folder) {
  let found = [];
  try { found = fs.readdirSync(folder, { recursive: true, withFileTypes: true }); } catch { /* an hb without the component has no worlds */ }
  return new Map(found.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).map((file) => [path.relative(folder, file).split(path.sep).join('/'), file])
    .filter(([name]) => SERVED.test(name) && !isAside(name)).map(([name, file]) => [name, fs.readFileSync(file)]));
}

// The worlds a person can open, by name. The example is offered only where no other world is; its address always works.
function worldsOf(folder, files) {
  const all = [...files.keys()].flatMap((name) => /^worlds\/([\w-]+)\/index\.js$/.exec(name)?.[1] ?? []).flatMap((id) => {
    let bytes = null;
    try { bytes = fs.readFileSync(path.join(folder, 'worlds', id, 'world.json')); } catch { /* readAbout says that it is missing */ }
    const { name, about, sound, wrong } = readAbout(bytes);
    return wrong.length || !files.has(`worlds/${id}/thumb.jpg`) ? [] : [{ id, name, about, sound }];
  }).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const own = all.some((w) => w.id !== EXAMPLE);
  return all.map((w) => ({ ...w, offered: w.id !== EXAMPLE || !own }));
}

// `state` is the page server's; `base` the address of the files and `page` the one of the page around the frame.
export function funWorlds(state, { base, page }) {
  const folder = state.worlds ?? path.join(builderRoot, 'components', 'fun-worlds'), files = filesOf(folder), kept = new Map();
  const worlds = worldsOf(folder, files).map((w) => ({ ...w, file: `${base}worlds/${w.id}/index.js`, picture: `${base}worlds/${w.id}/thumb.jpg` }));
  // A release never changes, so its record is read once; which release a project runs is asked each time.
  // A project opened by its address has the worlds of this hb and none of its own, as nothing it brings runs (DH-3071).
  const of = ({ dir, remote }) => {
    if (remote) return { on: worlds.length > 0, added: [] };
    try {
      const { release } = readActive(dir), key = releasePath(dir, release);
      if (!kept.has(key)) {
        const record = readJson(path.join(key, 'release.json'));
        kept.set(key, { on: worlds.length > 0 && record.components?.['fun-worlds']?.enabled === true, added: addedWorlds(key, record).filter((w) => w.name !== null) });
      }
      return kept.get(key);
    } catch { return { on: false, added: [] }; }
  };
  const on = () => state.projects.filter((p) => of(p).on);
  // An added world lies two folders below the one of the stage, as every world does, because its files name the kit from there.
  const folderOf = (project) => `of-${encodeURIComponent(project.key)}/`;
  const addedBy = (project, all) => of(project).added.map(({ id, name, about, sound, from }) => {
    const at = `${base}${folderOf(project)}${id}/`;
    return { id, name, about, sound, offered: true, file: `${at}index.js`, picture: `${at}thumb.jpg`, project: project.key, from: all ? `In ${project.name}, from ${from}` : `From ${from}` };
  });
  const bytesOf = (name) => {
    const [, place, id, file] = /^(of-[^/]+\/)([^/]+)\/(.+)$/.exec(name) ?? [];
    if (place) { const project = state.projects.find((p) => folderOf(p) === place); return project ? of(project).added.find((w) => w.id === id)?.read(file) : null; }
    return on().length || (!name.startsWith('worlds/') && state.projects.some((p) => of(p).added.length)) ? files.get(name) : null;
  };
  const headers = (name, origin, more) => headersOf(name, { origin, base, page, worlds: more }, name === `${base}frame.html` ? String(files.get('frame.html')) : '');
  return {
    // The file of this name with its headers, or null. Only this panel may show the frame, and in it only the worlds of hb and of the project `key`.
    file(name, origin, key) {
      const type = TYPES[path.extname(name)], body = type && files.has('frame.html') ? bytesOf(name) : null; if (!body) return null;
      const more = state.projects.filter((p) => p.key === key || name.startsWith(folderOf(p))).map((p) => base + folderOf(p));
      return { body, type, headers: { ...headers(base + name, origin, more), ...(name === 'frame.html' && { 'x-frame-options': 'SAMEORIGIN' }) } };
    },
    // What the page is told: null for an hb without the component; `frame` is null where no world can be shown, `off` says that those of hb are
    // switched on nowhere, and `elsewhere` names the worlds that only another project has.
    about(chosen) {
      if (!files.has('frame.html')) return null;
      const some = on().length > 0, added = (chosen ? [chosen] : state.projects).flatMap((p) => addedBy(p, !chosen && state.projects.length > 1));
      const shown = [...added, ...(some ? worlds : [])], ids = new Set(shown.map((w) => w.id));
      const elsewhere = chosen ? state.projects.flatMap((p) => of(p).added.filter((w) => !ids.has(w.id)).map(({ id, name }) => ({ id, name, project: p.name }))) : [];
      const frame = shown.length ? `${base}frame.html${chosen && added.length ? `?project=${encodeURIComponent(chosen.key)}` : ''}` : null;
      return { frame, worlds: shown, off: !some, elsewhere };
    },
    pageHeaders: (origin) => ({ 'content-security-policy': `${headers(page, origin)['content-security-policy']}; frame-ancestors 'none'` }),
  };
}
