// hb world new|look|check (DH-2936): what somebody needs who makes a 3D world for Fun mode, without a project, a release or a copy of hb's source. The look
// page (components/fun-worlds/look/) shows the world in the closed frame of the panel, on this computer only. Everything of components/fun-worlds is asked
// for when it is needed, because the copy of hb kept for a release has none of it.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { builderRoot } from './identity.mjs';
import { fileFault, isAside, readAbout, worldsIn } from './own-worlds.mjs';

const SHARED = path.join(builderRoot, 'components', 'fun-worlds'), BASE = '/components/fun-worlds/';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png' };
const USAGE = 'usage: hb world new <folder> | hb world look <folder> [--port <n>] | hb world check <folder>';
const tool = (name) => import(pathToFileURL(path.join(SHARED, 'tools', name)).href);

/** The page and what it shows a world with. The headers know a path in this one spelling only. */
function sharedFile(name) {
  if (name === '/') return path.join(SHARED, 'look', 'page.html');
  if (name === '/page.js') return path.join(SHARED, 'look', 'page.js');
  return /^\/components\/fun-worlds\/(?:frame\.html|sample\.js|(?:stage|three\/build)\/(?:[\w-]+\/)*[\w-][\w.-]*\.js)$/.test(name) ? path.join(SHARED, name.slice(BASE.length)) : null;
}

/**
 * Serves the look page on this computer. list(words): the worlds it offers, { id, name, about, file } each, words being those of its address; fileOf(name):
 * the file of a world at a path, or null; more: what else the page is told. The rest is for hb's own tests (test/fun-stage-page.mjs): `places`, more folders
 * with worlds, and `lacking`, headers that are left out. Answers { url, asked, close }; asked: every address that was asked for.
 */
export async function serveLook({ port = 0, list, fileOf, more = {}, places = [], lacking = [] }) {
  const { headersOf } = await tool('policy.mjs'), asked = []; let own = [];
  const server = http.createServer((request, response) => {
    const answer = (status, type, body, headers) => response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', ...headers }).end(body);
    const { host } = request.headers;
    // Another name for this computer could be the one of a page on the internet that wants to read the world.
    if (!own.includes(host)) { answer(403, 'text/plain', `This page answers only at http://${own[0]}/`); return; }
    asked.push(request.url);
    try {
      const { pathname, searchParams } = new URL(request.url, `http://${host}`), name = path.posix.normalize(decodeURIComponent(pathname));
      if (request.method !== 'GET' || name.includes('\\')) { answer(404, 'text/plain', 'not here'); return; }
      if (name === '/worlds.json') { answer(200, 'application/json', JSON.stringify({ worlds: list(searchParams), ...more })); return; }
      const file = fileOf(name) ?? sharedFile(name), type = file && TYPES[path.extname(file)];
      if (!type || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) { answer(404, 'text/plain', 'not here'); return; }
      const body = fs.readFileSync(file), headers = headersOf(name, { origin: `http://${host}`, base: BASE, page: '/', worlds: places }, String(body));
      answer(200, type, body, Object.fromEntries(Object.entries(headers).filter(([header]) => !lacking.includes(header))));
    } catch (error) { answer(400, 'text/plain', String(error.message)); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const at = server.address().port, close = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  own = [`127.0.0.1:${at}`, `localhost:${at}`]; return { url: `http://${own[0]}/`, asked, close };
}

/** The worlds in the folder as it is now: itself, or each folder in it that is one. Answers { id, folder } each. */
function worldsAt(folder) {
  const has = (...names) => fs.existsSync(path.join(folder, ...names, 'index.js')), id = path.basename(folder).replace(/[^\w-]+/g, '-');
  const names = has() ? ['index.js'] : fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && has(e.name)).map((e) => `${e.name}/index.js`);
  return worldsIn(id, names).map((w) => ({ id: w.id, folder: path.join(folder, w.folder) }));
}
/** What the panel would load of a world, and nothing else: no other file of the folder, and none that a link leads to. */
function ownFile(folder, name) {
  const [, id, file] = /^([^/]+)\/(.+)$/.exec(name) ?? [], world = file && file !== 'world.json' && !isAside(file) && !fileFault(file) && worldsAt(folder).find((w) => w.id === id);
  if (!world) return null;
  const real = path.join(fs.realpathSync(world.folder), file);
  try { return fs.realpathSync(real) === real ? real : null; } catch { return null; }
}
function aboutOf({ id, folder }) {
  let bytes = null; try { bytes = fs.readFileSync(path.join(folder, 'world.json')); } catch { /* the check says that it is missing */ }
  const { name, about } = readAbout(bytes);
  return { id, name: name || id, about, file: `${BASE}worlds/${id}/index.js` };
}

function make(folder, given) {
  if (fs.existsSync(folder)) throw new Error(`${given} is already there; give a new folder a name of its own`);
  fs.cpSync(path.join(SHARED, 'worlds', '_template'), folder, { recursive: true });
  console.log([`${given} holds a complete small world now. The order of work:`,
    '1. Read or ask what the person wants to see, and read hb guide ui-fun-worlds.',
    `   Every call and every fact: ${path.join(SHARED, 'WORLD.md')} and STATE.md beside it`,
    `2. Change one thing at a time in ${path.join(given, 'index.js')}.`,
    `3. Look at it after each change, the hard moments too: hb world look ${given}`,
    `4. Check it until nothing must be changed: hb world check ${given}`,
    `5. Then its picture (${path.join(given, 'thumb.jpg')}), its name and one sentence (${path.join(given, 'world.json')}), and a LICENSE file in the folder.`,
    '6. Add it to a project, in the folder of that project: hb component add <id> worlds --local <folder in the project>, or --git <address>; then hb upgrade',
  ].join('\n'));
  return 0;
}
async function look(folder, given, port) {
  if (!worldsAt(folder).length) throw new Error(`there is no world in ${given}: neither it nor a folder in it holds an index.js; hb world new <folder> makes one`);
  const { url } = await serveLook({ port, list: () => worldsAt(folder).map(aboutOf), fileOf: (name) => (name.startsWith(`${BASE}worlds/`) ? ownFile(folder, name.slice(BASE.length + 7)) : null) });
  console.log(`Your world is at ${url}\nLoad the page again to see what you saved last. Ctrl+C ends this.`);
  return new Promise(() => {});
}
async function check(folder, given) {
  const { check: one } = await tool('check-world.mjs'), worlds = worldsAt(folder); let worst = 0;
  for (const at of worlds.length > 1 || (worlds[0] && path.resolve(worlds[0].folder) !== folder) ? worlds.map((w) => path.join(given, path.basename(w.folder))) : [given]) worst = Math.max(worst, await one(at));
  return worst;
}

/** The command. Answers how it ends; `look` goes on until the person ends it. */
export async function worldCommand([what, given, ...rest], { port = '0' } = {}) {
  const does = { new: make, look, check }[what];
  if (!does || !given || rest.length || !/^\d{1,5}$/.test(port) || Number(port) > 65535 || (port !== '0' && what !== 'look')) { console.error(`hb: ${USAGE}`); return 2; }
  const folder = path.resolve(given);
  try {
    if (!fs.existsSync(SHARED)) throw new Error('this copy of hb holds no 3D worlds; start the hb you installed');
    if (what !== 'new' && !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`there is no folder ${given}; hb world new <folder> makes one`);
    return await does(folder, given, Number(port));
  } catch (error) {
    console.error(`hb: ${error.code === 'EADDRINUSE' ? `port ${port} is taken; give another one, or leave --port out` : error.message}`); return 1;
  }
}
