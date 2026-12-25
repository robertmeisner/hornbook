// A page for looking at the 3D worlds of Fun mode: `node test/fun-stage-page.mjs` serves it on this computer only and prints its address. It shows every
// folder of components/fun-worlds/worlds/ with the invented bakery of sample.js, each in the closed frame. The tests that draw open the same page:
// test/fun-worlds-frame.test.mjs with the frame, test/fun-stage-drawn.test.mjs with ?direct=1, which draws the stage in the page itself.
// Not a test file; `npm test` runs only files named *.test.mjs.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { headersOf } from '../components/fun-worlds/tools/policy.mjs';

const ROOT = path.resolve(import.meta.dirname, '..'), WORLDS = 'components/fun-worlds', FIXTURES = 'test/fixtures/fun-stage';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png' };

/** The path an address means, in the one spelling the headers know. */
const nameOf = (address) => path.posix.normalize(decodeURIComponent(new URL(address, 'http://localhost').pathname));
/** The file at a path: the shared folder of the worlds, or the page's own files. Null for everything else. */
function fileOf(name) {
  if (name === '/') return path.join(ROOT, FIXTURES, 'page.html');
  const inside = name.startsWith(`/${WORLDS}/`) ? name.slice(1) : /^\/(page\.js|worlds\/[\w-]+\.js)$/.test(name) ? FIXTURES + name : null;
  return inside && !name.includes('\\') && TYPES[path.extname(name)] ? path.join(ROOT, inside) : null;
}
const worlds = () => fs.readdirSync(path.join(ROOT, WORLDS, 'worlds')).filter((id) => fs.existsSync(path.join(ROOT, WORLDS, 'worlds', id, 'index.js')));

/** Serves the page at a free port of this computer, without the headers named in `lacking`. Answers { url, asked, close }; asked: every address asked for. */
export async function servePage({ port = 0, lacking = [] } = {}) {
  const asked = []; let url = '';
  const server = http.createServer((request, response) => {
    const answer = (status, type, body, more) => response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', ...more })
      .end(body);
    asked.push(request.url);
    try {
      if (request.url === '/worlds.json') { answer(200, TYPES['.json'], JSON.stringify(worlds())); return; }
      const name = nameOf(request.url), file = request.method === 'GET' ? fileOf(name) : null, place = { origin: url.slice(0, -1), base: `/${WORLDS}/`, page: '/',
        worlds: ['/worlds/'] };
      if (!file || !fs.existsSync(file)) { answer(404, 'text/plain', 'not here'); return; }
      const body = fs.readFileSync(file), headers = Object.entries(headersOf(name, place, String(body))).filter(([header]) => !lacking.includes(header));
      answer(200, TYPES[path.extname(file)], body, Object.fromEntries(headers));
    } catch (error) { answer(400, 'text/plain', String(error.message)); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const close = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  url = `http://127.0.0.1:${server.address().port}/`; return { url, asked, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const { url } = await servePage();
  console.log(`The worlds are at ${url}\nCtrl+C ends this.`);
}
