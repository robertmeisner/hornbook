// DH-1761: the sidebar footer's Turn off button. One guarded POST to /hb-ui/stop stops the page as Ctrl+C does (reads
// aborted, page records removed) but leaves a console it started running, released so `hb ui` exits 0. Fixtures are
// real harness projects; the button's script runs in node:vm with stub document, fetch and confirm; a stand-in Metrics
// read is a real child process; one case stops a real `hb ui` child.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { EventEmitter, box, projectArg, spacedProject, install, openConsole, optionsFor, output, pageUrl, until } from './ui-workflow-helpers.mjs';
import { openUi } from '../src/ui.mjs';
import { pageRecordPath } from '../src/ui-state.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const HB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/hb.mjs');
const shop = () => snapshot('ui-stop-shop', () => setup(1));
const CONSOLE_PORT = 6673;

// One request with exactly the given headers; Host defaults to the page's own.
function request(url, { method = 'GET', path: rel = '/hb-ui/stop', headers = {} } = {}) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: rel, method, headers: { host: u.host, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const stopPost = (url, token) => request(url, { method: 'POST', headers: { origin: new URL(url).origin, 'x-hb-restart-token': token } });
const footerOf = (body) => /<footer class="side-foot">[\s\S]*?<\/footer>/.exec(body)?.[0] ?? '';
const tokenOf = (body) => /data-stop-token="([^"]+)"/.exec(footerOf(body))?.[1];

// A page over `dir`; `extra` adds openUi options. Returns its url, run, output and the children endImpl ended.
async function start(t, dir, extra = {}) {
  const out = output();
  const signals = new EventEmitter();
  const ended = [];
  const endImpl = (child) => { ended.push(child); child.emit('exit', null); child.emit('close', 0); return Promise.resolve(); };
  const run = openUi([dir], optionsFor(box('stop'), out, { signals, port: CONSOLE_PORT, extra: { endImpl, ...extra } }));
  run.catch(() => {});
  t.after(() => { signals.emit('SIGTERM'); return run.catch(() => {}); });
  return { url: await pageUrl(out), run, out, ended };
}

test('stop route refuses: GET answers 405 and the page Origin with a wrong token 403, and the page keeps serving', async (t) => {
  const dir = spacedProject(install(shop()));
  const page = await start(t, dir);
  assert.equal((await request(page.url)).status, 405, 'GET /hb-ui/stop answers 405');
  assert.equal((await stopPost(page.url, 'not-the-token')).status, 403, 'a wrong token is refused');
  assert.equal((await request(page.url, { path: '/p/shop/overview' })).status, 200, 'the Overview still answers');
});

test('a valid stop ends the page reads and records, leaves the console it started running and releases it', async (t) => {
  const dir = spacedProject(install(shop()));
  const reads = [];
  // A Metrics read stood in by a real child process that runs until the page's abort signal ends it.
  const metrics = (project, args, signal) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', signal, windowsHide: true });
    reads.push(new Promise((done) => child.once('exit', (code, sig) => done({ code, sig }))));
    child.once('error', () => {});
    child.once('close', () => reject(new Error('stopped')));
  });
  let unrefs = 0;
  const consoleSpawn = () => {
    const child = new EventEmitter();
    child.pid = 71500;
    child.unref = () => { unrefs += 1; };
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  const page = await start(t, dir, { metrics, consoleSpawn });
  await openConsole(page.url);
  assert.equal((await request(page.url, { path: '/p/shop/metrics' })).status, 200);
  await until(() => reads.length > 0, 'the stand-in Metrics read');
  assert.ok(fs.existsSync(pageRecordPath(dir)), 'the page wrote its record');
  const token = tokenOf((await request(page.url, { path: '/p/shop/overview' })).body);
  const res = await stopPost(page.url, token);
  assert.equal(res.status, 202, res.body);
  assert.deepEqual(JSON.parse(res.body), { state: 'off', command: `hb ui --project ${projectArg(dir)} --port ${new URL(page.url).port}` });
  assert.equal(await page.run, 0, 'openUi resolves 0');
  assert.deepEqual(await reads[0], { code: null, sig: 'SIGTERM' }, 'the abort ended the Metrics read');
  assert.equal(fs.existsSync(pageRecordPath(dir)), false, 'no page record remains');
  assert.equal(page.ended.filter((child) => child.pid === 71500).length, 0, 'the console is not ended');
  assert.equal(unrefs, 1, 'the console is released');
});

// The footer's script in node:vm: a stub document whose body records what replaces it, a stub confirm and a stub fetch
// whose POST answers `post` (an Error rejects).
function runScript(source, { confirmed, post }) {
  const elements = {};
  const element = (id) => (elements[id] ??= { id, textContent: '', disabled: false, listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } });
  const calls = [];
  const replaced = [];
  const context = {
    document: {
      getElementById: element,
      createElement: (tag) => ({ tag, textContent: '', attributes: {}, setAttribute(k, v) { this.attributes[k] = v; } }),
      body: { replaceChildren: (...nodes) => { replaced.push(nodes); } },
    },
    confirm: () => confirmed,
    fetch: (address, init = {}) => { calls.push({ address, method: init.method ?? 'GET', headers: init.headers }); return post instanceof Error ? Promise.reject(post) : Promise.resolve(post); },
  };
  vm.runInNewContext(source, context);
  return {
    elements, calls, replaced,
    click: async () => { elements['stop-button'].listeners.click(); for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); },
  };
}

test('the footer Turn off button: a cancelled confirm sends nothing; a confirmed one POSTs once and shows hb ui is off', async (t) => {
  const dir = spacedProject(install(shop()));
  const page = await start(t, dir);
  const body = (await request(page.url, { path: '/p/shop/overview' })).body;
  const footer = footerOf(body);
  assert.match(footer, /<button type="button" class="stop-button" id="stop-button" data-stop-token="[^"]+">Turn off<\/button>/, footer);
  const token = tokenOf(body);
  const source = /<script id="stop-page">([\s\S]*?)<\/script>/.exec(footer)?.[1];
  assert.ok(source, 'the footer carries the button script');
  const command = `hb ui --project ${projectArg(dir)} --port ${new URL(page.url).port}`;

  const cancelled = runScript(source, { confirmed: false, post: { status: 202 } });
  await cancelled.click();
  assert.equal(cancelled.calls.length, 0, 'a cancelled confirm sends nothing');

  const off = runScript(source, { confirmed: true, post: { status: 202 } });
  await off.click();
  assert.deepEqual(JSON.parse(JSON.stringify(off.calls)), [{ address: '/hb-ui/stop', method: 'POST', headers: { 'x-hb-restart-token': token } }]);
  assert.equal(off.replaced.length, 1);
  assert.equal(off.replaced[0].length, 1, 'the page content becomes one line');
  assert.equal(off.replaced[0][0].textContent, `hb ui is off. Start it again with: ${command}`);

  for (const post of [{ status: 403 }, new Error('connection refused')]) {
    const failed = runScript(source, { confirmed: true, post });
    await failed.click();
    assert.match(failed.elements['stop-status'].textContent, /^Turn off failed/);
    assert.equal(failed.replaced.length, 0);
    assert.equal(failed.elements['stop-button'].disabled, false);
  }
});

test('real stop: a valid POST answers 202 with the start command and the hb ui process exits 0', { timeout: 120000 }, async (t) => {
  const dir = spacedProject(install(shop()));
  const env = { ...process.env, HB_HOME: path.join(TEST_TMP, 'stop-hb-home'), ARCHON_HOME: path.join(TEST_TMP, 'stop-archon-home') };
  const child = spawn(process.execPath, [HB, 'ui', '--project', dir, '--port', '0'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => { if (child.exitCode === null && child.signalCode === null) process.kill(child.pid, 'SIGTERM'); return exited; });
  await until(() => /hb: ui: http/.test(stdout) || child.exitCode !== null, 'the page URL', 60000);
  assert.equal(child.exitCode, null, `hb ui started: ${stderr}`);
  const url = /hb: ui: (http\S+)/.exec(stdout)[1];
  const token = tokenOf((await request(url, { path: '/p/shop/help' })).body);
  const res = await stopPost(url, token);
  assert.equal(res.status, 202, res.body);
  assert.equal(JSON.parse(res.body).command, `hb ui --project ${projectArg(dir)} --port ${new URL(url).port}`);
  assert.deepEqual(await exited, { code: 0, signal: null }, stderr);
});
