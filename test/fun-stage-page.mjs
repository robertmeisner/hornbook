// A page for looking at the 3D worlds of Fun mode: `node test/fun-stage-page.mjs` serves it on this computer only and prints its address. It shows every
// folder of components/fun-worlds/worlds/ with the invented bakery of sample.js. The drawn test (test/fun-stage-drawn.test.mjs) opens the same page.
// Not a test file; `npm test` runs only files named *.test.mjs.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..'), WORLDS = 'components/fun-worlds', FIXTURES = 'test/fixtures/fun-stage';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };

/** The file an address means: the shared folder of the worlds, or the page's own files. Null for everything else. */
function fileOf(address) {
  const name = path.posix.normalize(decodeURIComponent(new URL(address, 'http://localhost').pathname));
  if (name === '/') return path.join(ROOT, FIXTURES, 'page.html');
  const inside = name.startsWith(`/${WORLDS}/`) ? name.slice(1) : /^\/(page\.js|worlds\/[\w-]+\.js)$/.test(name) ? FIXTURES + name : null;
  return inside && !name.includes('\\') && TYPES[path.extname(name)] ? path.join(ROOT, inside) : null;
}
const worlds = () => fs.readdirSync(path.join(ROOT, WORLDS, 'worlds')).filter((id) => fs.existsSync(path.join(ROOT, WORLDS, 'worlds', id, 'index.js')));

/** Serves the page at a free port of this computer. Answers { url, close }. */
export async function servePage({ port = 0 } = {}) {
  const server = http.createServer((request, response) => {
    const answer = (status, type, body) => response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' }).end(body);
    try {
      if (request.url === '/worlds.json') { answer(200, TYPES['.json'], JSON.stringify(worlds())); return; }
      const file = request.method === 'GET' ? fileOf(request.url) : null;
      if (file && fs.existsSync(file)) answer(200, TYPES[path.extname(file)], fs.readFileSync(file)); else answer(404, 'text/plain', 'not here');
    } catch (error) { answer(400, 'text/plain', String(error.message)); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const close = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  return { url: `http://127.0.0.1:${server.address().port}/`, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const { url } = await servePage();
  console.log(`The worlds are at ${url}\nCtrl+C ends this.`);
}
