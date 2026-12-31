// DH-1335: hb ui starts no Archon console by itself. The sidebar's Archon console link opens /p/<key>/open/console, whose
// first GET starts the console, whose later GET redirects to it once it answers, and the page ends the console it started
// when it stops. Spawn and health are fakes, the live reads go to a loopback stub console; no network and no real Archon.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { startUi, until } from './ui-page-helpers.mjs';
import { EventEmitter, box, fakeConsole, install, openConsole, optionsFor, output, page, pageUrl, runObject, stubArchon, writeJournal } from './ui-workflow-helpers.mjs';
import { readUiHealth } from '../src/archon.mjs';
import { openTarget } from '../src/ui-open.mjs';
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

// Puts the program files of the console in place, as Archon does when their download is complete.
const serverFile = (home) => path.join(home, 'server', '0.17.1', `archon-server-${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}${process.platform === 'win32' ? '.exe' : ''}`);
const webFile = (home) => path.join(home, 'web-dist', '0.17.1', 'index.html');
const homeOf = (b) => path.join(b.root, 'archon-home', 'hornbook-engines', '0.17.1');

const route = (url) => new URL('/p/shop/open/console', url).toString();
const topBar = (body) => /<header class="topbar">([\s\S]*?)<\/header>/.exec(body)?.[1] ?? '';

test('the first GET starts the console and says it is starting; once it answers the route redirects without a second start, until it has ended', async (t) => {
  let up = false;
  let home;
  const s = await start(t, { before: (dir, b) => { home = homeOf(b); }, health: async (p) => (up && p === PORT ? { version: '0.17.1' } : null) });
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
  writeFile(serverFile(home), 'server');
  assert.match((await get(route(s.url))).body, DOWNLOAD, 'the web files are still missing');
  writeFile(webFile(home), 'web');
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
  up = false;
  s.cons.calls[0].child.emit('exit', 0, null);
  const again = await get(route(s.url));
  assert.equal(again.status, 200, `the console has ended: ${again.location}`);
  assert.match(again.body, /Starting the Archon console/);
  assert.equal(s.cons.calls.length, 2, 'the click after its end starts a new one');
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

// The record of a console on `port` that hb started for the project before.
const recordConsole = (dir, { pid, port, pin, home }) => writeJson(statePath(dir, 'ui.json'), { pid, port, project: fs.realpathSync(dir), host: os.hostname(), release: 'rel-1', pin, home, startedAt: '2026-12-01T00:00:00.000Z' });

test('a live recorded console is redirected to with no start and left running, also when it misses an answer; a console started on demand is ended once', async (t) => {
  let up = true;
  const reused = await start(t, {
    pin: '0.14.0', port: 6651, health: async (p) => (up && p === 6651 ? { version: '0.14.0' } : null),
    before: (dir) => recordConsole(dir, { pid: process.pid, port: 6651, pin: '0.14.0' }),
  });
  const redirect = await get(route(reused.url));
  assert.equal(redirect.status, 302);
  assert.equal(redirect.location, 'http://127.0.0.1:6651/');
  up = false;
  assert.equal((await get(route(reused.url))).location, 'http://127.0.0.1:6651/', 'one missed answer does not unlink it');
  assert.equal(reused.cons.calls.length, 0, 'a live recorded console is not started again');
  await reused.stop();
  assert.deepEqual(reused.ended, [], 'Ctrl+C ends nothing the page did not start');

  const fresh = await start(t);
  assert.equal(await openConsole(fresh.url), `http://127.0.0.1:${PORT}/`);
  assert.equal(fresh.cons.calls.length, 1);
  await fresh.stop();
  assert.deepEqual(fresh.ended, [fresh.cons.calls[0].child], 'the console started on demand is passed to endImpl once');
});

// DH-3162: `found` says when the page finds the console: at its own start, or at a click, once `up`.
for (const found of ['at the start of the page', 'at a click']) {
  test(`a console the page only linked, found ${found}, is forgotten once its process has ended: no page links it and the next click starts one`, async (t) => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true });
    const exited = once(child, 'exit');
    t.after(() => { child.kill(); return exited; });
    let up = found !== 'at a click';
    const s = await start(t, {
      port: 6652, health: async (p) => (up && p === 6652 ? { version: '0.17.1' } : null),
      before: (dir, b) => {
        recordConsole(dir, { pid: child.pid, port: 6652, pin: '0.17.1', home: homeOf(b) });
        writeJournal(dir, b, [{ run: 'run-0002-shop' }]);
        writeFile(path.join(dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), 'name: hornbook-task\nnodes:\n  - id: implement\n    prompt: do it\n');
      },
    });
    const address = 'http://127.0.0.1:6652/';
    // The run list has the link `Open Archon`, the page of a run the transcript of each step.
    const pages = ['/p/shop/workflows', '/p/shop/workflows/run/run-0002-shop'];
    up = true;
    assert.equal((await get(route(s.url))).location, address);
    for (const at of pages) assert.ok((await page(s.url, at)).includes(`href="${address}`), `${at} links the console while it runs`);
    up = false;
    child.stdin.end();
    await exited;
    for (const at of pages) {
      const body = await page(s.url, at);
      assert.ok(!body.includes(address), `${at} no longer links it`);
      assert.ok(body.includes('href="/p/shop/open/console"'), `${at} has the link that starts one`);
    }
    const next = await get(route(s.url));
    assert.equal(next.status, 200, `the console has ended: ${next.location}`);
    assert.match(next.body, /Starting the Archon console/);
    assert.equal(s.cons.calls.length, 1);
    await s.stop();
  });
}

// DH-3137: a stand-in console that listens at one address of this computer; its port, or null with the reason said to `t`.
async function listening(t, address) {
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ version: '0.17.1' })); });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, address, resolve); });
  } catch (e) { t.skip(`this computer cannot listen at ${address} (${e.code ?? e.message})`); return null; }
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
}

// `HOST` is what hb's environment sets; `listens` where the console then listens; `names` the host Archon's own server.json
// gives once the console runs; `link` the host the link leads to.
for (const [name, { HOST, listens = '127.0.0.1', names, link = '127.0.0.1' }] of [
  ['another number of this computer', { HOST: '127.0.0.2', listens: '127.0.0.2', link: '127.0.0.2' }],
  ['an IPv6 address', { HOST: '::1', listens: '::1', link: '[::1]' }],
  ['the name of this computer', { HOST: os.hostname(), listens: os.hostname(), link: os.hostname().toLowerCase() }],
  ['an address only Archon\'s own settings name', { listens: '127.0.0.2', names: '127.0.0.2', link: '127.0.0.2' }],
  ['no HOST', {}],
  ['an empty HOST', { HOST: '' }],
  ['every IPv4 address', { HOST: '0.0.0.0', names: '0.0.0.0' }],
  ['every address', { HOST: '::', names: '::' }],
  ['a HOST that cannot stand in a web address', { HOST: 'no host' }],
]) {
  test(`the link leads to the address the console listens at: ${name}`, async (t) => {
    const port = await listening(t, listens);
    if (port === null) return;
    const cons = fakeConsole();
    let home;
    const consoleSpawn = (...args) => {
      if (names) writeJson(path.join(home, 'server.json'), { pid: process.pid, port, host: names, startedAt: new Date().toISOString() });
      return cons.spawn(...args);
    };
    const s = await start(t, {
      port, before: (dir, b) => { home = homeOf(b); }, health: (asked, options) => readUiHealth(asked, { ...options, timeout: 10000 }),
      extra: { consoleSpawn, consoleEnv: HOST === undefined ? {} : { HOST } },
    });
    let to;
    for (let n = 0; n < 3 && !to; n++) to = (await get(route(s.url))).location;
    assert.equal(to, `http://${link}:${port}/`, 'the starting page ends at the console');
    assert.equal(cons.calls.length, 1);
    // The console is told the address hb handed it; one that only Archon's settings name is not known at the start.
    assert.equal(cons.calls[0].opts.env.WEB_UI_ORIGIN, `http://${HOST === undefined ? '127.0.0.1' : link}:${port}`);
    await s.stop();
  });
}

// DH-3137: a page whose console never answers, on an injected clock. `at` is the time in seconds, and `asked` runs while a
// health question is open.
async function silentConsole(t) {
  const c = { at: 0, up: false, asked: () => {} };
  c.page = await start(t, { before: (dir, b) => { c.home = homeOf(b); }, health: async () => { c.asked(); return c.up ? { version: '0.17.1' } : null; }, extra: { consoleEnv: { HOST: '127.0.0.2' }, consoleClock: () => c.at * 1000 } });
  c.open = (at) => { c.at = at; return get(route(c.page.url)); };
  c.starts = async (at, words = /until it answers\.<\/p><\/body>/) => {
    const { status, body } = await c.open(at);
    assert.equal(status, 200, `at ${at} s: ${body}`);
    assert.match(body, words, `at ${at} s`);
  };
  c.silent = async (at) => {
    const { status, body } = await c.open(at);
    assert.equal(status, 500, `at ${at} s: ${body}`);
    assert.match(body, /<title>The Archon console does not answer<\/title>/);
    const told = c.page.out.noted.filter((line) => line.includes('does not answer'));
    const [{ child }] = c.page.cons.calls;
    for (const text of [body, told.at(-1)]) {
      for (const words of ['Archon console was started but does not answer', `http://127.0.0.2:${PORT}/`, '120 s', 'HOST', process.platform === 'win32' ? `taskkill /PID ${child.pid} /T /F` : `kill ${child.pid}`]) assert.ok(text.includes(words), `${words}: ${text}`);
      assert.doesNotMatch(text, /cannot start/);
    }
    return told.length;
  };
  await c.starts(0, /being downloaded now/);
  await c.starts(1200, /being downloaded now/);
  writeFile(serverFile(c.home), 'server');
  writeFile(webFile(c.home), 'web');
  await c.starts(1200);
  await c.starts(1319);
  assert.equal(await c.silent(1321), 1);
  assert.deepEqual(c.page.ended, [], 'hb leaves the console running');
  return c;
}

test('a console that never answers is reported two minutes after its files are there, and each further try asks the same one for two more', async (t) => {
  const c = await silentConsole(t);
  await c.starts(2000);
  await c.starts(2119);
  assert.equal(await c.silent(2121), 2);
  assert.equal(c.page.cons.calls.length, 1, 'one start in all');
  await c.page.stop();
  assert.deepEqual(c.page.ended, [c.page.cons.calls[0].child], 'Ctrl+C ends it once');
});

test('after a console was reported as silent, a further try opens it when it was only slow, and starts a new one when it has ended', async (t) => {
  const slow = await silentConsole(t);
  slow.up = true;
  assert.equal((await slow.open(1400)).location, `http://127.0.0.2:${PORT}/`);
  assert.equal(slow.page.cons.calls.length, 1);
  await slow.page.stop();

  const ended = await silentConsole(t);
  ended.page.cons.calls[0].child.emit('exit', null, 'SIGTERM');
  await ended.starts(1400);
  assert.equal(ended.page.cons.calls.length, 2, 'the person ended the first one');
  await ended.page.stop();
});

test('a console that ends while the last health question is open is reported as ended, with no command to end it', async (t) => {
  const c = await silentConsole(t);
  await c.starts(2000);
  c.asked = () => { c.asked = () => {}; c.page.cons.calls[0].child.emit('exit', 3, null); };
  const { status, body } = await c.open(2121);
  assert.equal(status, 500);
  for (const text of [body, c.page.out.noted.at(-1)]) {
    assert.match(text, /it exited \(code 3\)/);
    assert.doesNotMatch(text, /does not answer|leaves the console running|kill/);
  }
  await c.starts(2122);
  assert.equal(c.page.cons.calls.length, 2, 'the next try starts a new one');
  await c.page.stop();
});

test('two tabs that wait on a start that died lead to one new start', async () => {
  const children = [], asked = [];
  let hold = true;
  const target = openTarget({
    name: 'program', started: [], note: () => {}, current: () => null, ready: () => {}, found: async () => null, download: async () => null,
    spawn: async () => { children.push(new EventEmitter()); return { address: `address ${children.length}`, child: children.at(-1) }; },
    answers: (address) => (hold ? new Promise((resolve) => { asked.push(resolve); }) : address),
  });
  assert.ok((await target.open()).starting);
  const tabs = [target.open(), target.open()];
  await until(() => asked.length === 2, 'the question of both tabs');
  children[0].emit('exit', 1, null);
  asked[0](null);
  assert.match((await tabs[0]).error, /it exited/);
  assert.ok((await target.open()).starting, 'the first tab tries again');
  asked[1](null);
  assert.match((await tabs[1]).error, /it exited/);
  hold = false;
  const next = await target.open();
  assert.equal(children.length, 2, 'the dead one and the new one');
  assert.deepEqual(next, { to: 'address 2' });
});
