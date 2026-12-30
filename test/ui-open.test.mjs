// DH-1335: hb ui starts no Archon console by itself. The sidebar's Archon console link opens /p/<key>/open/console, whose
// first GET starts the console, whose later GET redirects to it once it answers, and the page ends the console it started
// when it stops. Spawn and health are fakes, the live reads go to a loopback stub console; no network and no real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, box, fakeConsole, install, openConsole, optionsFor, output, page, pageUrl, runObject, stubArchon } from './ui-workflow-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-open-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' }); return p; });
const PORT = 6650;

// A page over one project. `health` answers for the console port; `ended` collects what Ctrl+C passes to endImpl.
async function start(t, { pin = '0.17.1', port = PORT, health, extra = {}, before } = {}) {
  const b = box('open');
  const dir = install(shop(), { pin });
  before?.(dir, b);
  const out = output();
  const signals = new EventEmitter();
  const cons = fakeConsole();
  const ended = [];
  const endImpl = async (child) => { ended.push(child); child.emit('exit', 0, null); child.emit('close', 0); };
  const options = optionsFor(b, out, { signals, port, extra: { consoleSpawn: cons.spawn, endImpl, ...(health && { health }), ...extra } });
  const promise = startUi(t, [dir], options);
  const url = await pageUrl(out);
  const stop = async () => { signals.emit('SIGINT'); assert.equal(await promise, 0); };
  return { dir, url, out, cons, ended, stop };
}

// A raw GET, so a redirect is seen as sent and any header can be set.
function get(url, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const route = (url) => new URL('/p/shop/open/console', url).toString();
const topBar = (body) => /<header class="topbar">([\s\S]*?)<\/header>/.exec(body)?.[1] ?? '';

test('the first GET starts the console and says it is starting; once it answers the route redirects without a second start', async (t) => {
  let up = false;
  let home;
  const s = await start(t, { before: (dir, b) => { home = path.join(b.root, 'archon-home', 'hornbook-engines', '0.17.1'); }, health: async (p) => (up && p === PORT ? { version: '0.17.1' } : null) });
  assert.equal(s.cons.calls.length, 0, 'the page starts no console by itself');
  const first = await get(route(s.url));
  assert.equal(first.status, 200);
  assert.match(first.body, /Starting the Archon console/);
  assert.match(first.body, /<meta http-equiv="refresh" content="\d+">/, 'the starting page reloads itself');
  assert.equal(s.cons.calls.length, 1, 'the first GET starts one console');
  assert.deepEqual(s.cons.calls[0].args, ['serve', '--port', String(PORT)]);
  // DH-3109: Archon downloads its server and its web files on the first start of a version.
  const DOWNLOAD = /being downloaded now, once for this version: about 120 MB\. This can take several minutes/;
  assert.match(first.body, DOWNLOAD);
  const windows = process.platform === 'win32';
  writeFile(path.join(home, 'server', '0.17.1', `archon-server-${windows ? 'windows' : process.platform}-${process.arch}${windows ? '.exe' : ''}`), 'server');
  assert.match((await get(route(s.url))).body, DOWNLOAD, 'the web files are still missing');
  writeFile(path.join(home, 'web-dist', '0.17.1', 'index.html'), 'web');
  const waiting = await get(route(s.url));
  assert.equal(waiting.status, 200, 'a console that does not answer yet keeps the starting page');
  assert.match(waiting.body, /Starting the Archon console/);
  assert.doesNotMatch(waiting.body, /download/i, 'a version that is there is only started');
  up = true;
  const ready = await get(route(s.url));
  assert.equal(ready.status, 302);
  assert.equal(ready.location, `http://127.0.0.1:${PORT}/`);
  assert.equal((await get(route(s.url))).location, `http://127.0.0.1:${PORT}/`);
  assert.equal(s.cons.calls.length, 1, 'no second console is started');
  await s.stop();
});

// DH-1469: the counter and the Workflows list read Archon's run list, so they count and show the run before any console runs.
test('before the route is opened the counter and Workflows show the run from the run list, with no console line; after it, the runs still count', async (t) => {
  const stub = await stubArchon({});
  t.after(() => stub.close());
  let run;
  const s = await start(t, { port: stub.port, before: (dir) => { stub.codebases.push({ id: 'cb1', name: 'o/shop', default_cwd: fs.realpathSync(dir) }); }, extra: { runList: async () => ({ runs: [run] }) } });
  run = runObject({ id: 'run-0001-shop', status: 'running', origin: fs.realpathSync(s.dir), codebase: stub.codebases[0] });
  stub.runs.set('run-0001-shop', { run, events: [] });
  const before = await page(s.url, '/p/shop/backlog');
  assert.ok(topBar(before).includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span>'), topBar(before));
  const workflows = await page(s.url, '/p/shop/workflows');
  assert.ok(workflows.includes('<tr data-run="run-0001-shop"'), 'the run in progress is listed');
  assert.ok(!workflows.includes('No console is running') && !workflows.includes('live runs are not shown'), 'no console line');
  assert.ok(!workflows.includes('Archon console is unavailable') && !workflows.includes('Live runs are unavailable'), 'no console warning before the console opens');
  assert.equal(stub.requests.length, 0, 'no console is read before one runs');
  assert.equal(await openConsole(s.url), `http://127.0.0.1:${stub.port}/`);
  const after = await page(s.url, '/p/shop/backlog');
  assert.ok(topBar(after).includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span>'), topBar(after));
  await s.stop();
});

test('a cross-site GET and a HEAD start nothing, and a spawn that throws answers a page naming the error', async (t) => {
  const s = await start(t);
  const cross = await get(route(s.url), { 'sec-fetch-site': 'cross-site' });
  assert.equal(cross.status, 403);
  assert.equal((await get(route(s.url), {}, 'HEAD')).status, 405);
  assert.equal(s.cons.calls.length, 0, 'a cross-site request or a HEAD starts no console');
  await s.stop();
  const broken = await start(t, { extra: { consoleSpawn: () => { throw new Error('Spawn-Failure-Marker'); } } });
  const failed = await get(route(broken.url));
  assert.ok(failed.status >= 500, `a failed start is no success: ${failed.status}`);
  assert.match(failed.body, /The Archon console cannot start: Spawn-Failure-Marker/);
  assert.ok(broken.out.noted.some((l) => l.includes('Spawn-Failure-Marker')), 'the failure is also noted on the command line');
  await broken.stop();
});

test('a live recorded console is redirected to with no start and left running; a console started on demand is ended once', async (t) => {
  const reused = await start(t, {
    pin: '0.14.0', port: 6651, health: async (p) => (p === 6651 ? { version: '0.14.0' } : null),
    before: (dir) => writeJson(statePath(dir, 'ui.json'), { pid: process.pid, port: 6651, project: fs.realpathSync(dir), host: os.hostname(), release: 'rel-1', pin: '0.14.0', startedAt: '2026-12-01T00:00:00.000Z' }),
  });
  const redirect = await get(route(reused.url));
  assert.equal(redirect.status, 302);
  assert.equal(redirect.location, 'http://127.0.0.1:6651/');
  assert.equal(reused.cons.calls.length, 0, 'a live recorded console is not started again');
  await reused.stop();
  assert.deepEqual(reused.ended, [], 'Ctrl+C ends nothing the page did not start');

  const fresh = await start(t);
  assert.equal(await openConsole(fresh.url), `http://127.0.0.1:${PORT}/`);
  assert.equal(fresh.cons.calls.length, 1);
  await fresh.stop();
  assert.deepEqual(fresh.ended, [fresh.cons.calls[0].child], 'the console started on demand is passed to endImpl once');
});
