// The 3D worlds of Fun mode in the panel (DH-2895): which project shows them, which worlds there are, and their files. The
// files come from this hb's own components/fun-worlds, are read once at start and are served by name from that list, only
// while a shown project runs a release that has the component on. What a world is called is data: none of its code runs here.
import fs from 'node:fs';
import path from 'node:path';
import { builderRoot } from './identity.mjs';
import { readActive, releasePath } from './project.mjs';
import { readJson } from './util.mjs';

// The copy of hb kept for a release (src/host.mjs) holds no worlds, so these two are asked for and not required.
const optional = (e) => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; return {}; };
const { headersOf } = await import('../components/fun-worlds/tools/policy.mjs').catch(optional);
const { isAside, readAbout } = await import('../components/fun-worlds/tools/world-text.mjs').catch(optional);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png' };
// What a browser may load: the frame, the stage, the library and the worlds. The handbook, the sample and the tools stay here.
const SERVED = /^(?:frame\.html|(?:stage|three\/build|worlds\/[\w-]+)\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:js|jpg|png))$/;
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
    const { name, about, wrong } = readAbout(bytes);
    return wrong.length || !files.has(`worlds/${id}/thumb.jpg`) ? [] : [{ id, name, about }];
  }).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const own = all.some((w) => w.id !== EXAMPLE);
  return all.map((w) => ({ ...w, offered: w.id !== EXAMPLE || !own }));
}

// `state` is the page server's; `base` the address of the files and `page` the one of the page around the frame.
export function funWorlds(state, { base, page }) {
  const folder = state.worlds ?? path.join(builderRoot, 'components', 'fun-worlds'), files = filesOf(folder), kept = new Map();
  const worlds = worldsOf(folder, files).map((w) => ({ ...w, file: `${base}worlds/${w.id}/index.js`, picture: `${base}worlds/${w.id}/thumb.jpg` }));
  // A release never changes, so its record is read once; which release a project runs is asked each time.
  const isOn = ({ dir }) => {
    try {
      const { release } = readActive(dir), key = releasePath(dir, release);
      if (!kept.has(key)) kept.set(key, readJson(path.join(key, 'release.json')).components?.['fun-worlds']?.enabled === true);
      return kept.get(key);
    } catch { return false; }
  };
  const on = () => (files.has('frame.html') && worlds.length ? state.projects.filter(isOn) : []);
  const headers = (name, origin) => headersOf(name, { origin, base, page }, name === `${base}frame.html` ? String(files.get('frame.html')) : '');
  return {
    // The file of this name with its headers, or null. Only this panel may show the frame.
    file(name, origin) {
      if (!files.has(name) || !on().length) return null;
      return { body: files.get(name), type: TYPES[path.extname(name)], headers: { ...headers(base + name, origin), ...(name === 'frame.html' && { 'x-frame-options': 'SAMEORIGIN' }) } };
    },
    // What the page is told: null for a project that has no worlds, and for all projects when none has.
    about(chosen) {
      const projects = on();
      return (chosen ? projects.includes(chosen) : projects.length) ? { frame: `${base}frame.html`, projects: projects.map((p) => p.key), worlds } : null;
    },
    pageHeaders: (origin) => ({ 'content-security-policy': `${headers(page, origin)['content-security-policy']}; frame-ancestors 'none'` }),
  };
}
