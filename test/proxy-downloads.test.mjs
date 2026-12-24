import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const src = (name) => pathToFileURL(path.resolve(import.meta.dirname, '../src', name)).href;
const skip = typeof http.setGlobalProxyFromEnv !== 'function' && 'this runtime cannot be told to use a proxy while it runs';

// The child asks for the https address through both of hb's request paths, then for a plain address on this machine.
const CHILD = `
import { toolSize } from ${JSON.stringify(src('tools.mjs'))};
import { http } from ${JSON.stringify(src('resolve.mjs'))};
await toolSize(process.env.HB_ASK);
await http.fetch(process.env.HB_ASK).catch(() => {});
await fetch(process.env.HB_PLAIN).then((res) => res.text(), () => {});
`;

const listen = (server) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});

test("the proxy the environment names carries hb's requests", { skip }, async () => {
  const seen = [];
  const proxy = http.createServer((req, res) => { seen.push(`${req.method} ${req.url}`); res.end('plain'); });
  proxy.on('connect', (req, socket) => {
    seen.push(`CONNECT ${req.url}`);
    socket.on('error', () => {});
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  const unused = http.createServer();
  const closed = await listen(unused);
  await new Promise((resolve) => unused.close(resolve));
  const address = `127.0.0.1:${await listen(proxy)}`;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/_proxy$/i.test(name)));
  const ask = async (vars) => {
    seen.length = 0;
    const env = { ...clean, ...vars, HB_ASK: `https://127.0.0.1:${closed}/`, HB_PLAIN: `http://${address}/plain` };
    const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD], { env, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
    const [status] = await once(child, 'close');
    assert.equal(status, 0);
    return [...seen];
  };
  const tunnel = `CONNECT 127.0.0.1:${closed}`;
  try {
    // The plain request always arrives directly, also where HTTP_PROXY is set beside HTTPS_PROXY.
    for (const [label, vars, tunnels] of [
      ['HTTPS_PROXY', { HTTPS_PROXY: `http://${address}` }, 2],
      ['https_proxy', { https_proxy: `http://${address}` }, 2],
      ['an address without http://', { HTTPS_PROXY: address }, 2],
      ['HTTP_PROXY beside HTTPS_PROXY', { HTTPS_PROXY: `http://${address}`, HTTP_PROXY: `http://${address}` }, 2],
      ['NO_PROXY', { HTTPS_PROXY: `http://${address}`, NO_PROXY: '127.0.0.1' }, 0],
      ['only HTTP_PROXY', { HTTP_PROXY: `http://${address}` }, 0],
      ['an unusable address', { HTTPS_PROXY: 'http://[bad' }, 0],
    ]) assert.deepEqual(await ask(vars), [...Array(tunnels).fill(tunnel), 'GET /plain'], label);
  } finally {
    proxy.closeAllConnections();
    await new Promise((resolve) => proxy.close(resolve));
  }
});
