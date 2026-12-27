// DH-1599: the newer-release banner's Restart dashboard button. One guarded POST to /hb-ui/restart replaces the page
// process with the same hb program on the same port and options (process.execve), leaving a console it started running;
// without an owned restart path the banner and the 409 answer give the exact command, port included. Fixtures are real
// harness projects with an injected clock and an injected execve; the banner script runs in node:vm with stub document,
// fetch, timers and location; one case restarts a real `hb ui` child.
import assert from 'node:assert/strict';
import { remoteSources } from './ui-remote-fixture.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { setup, snapshot } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, box, projectArg, spacedProject, install, openConsole, optionsFor, output, pageUrl, until } from './ui-workflow-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { escapeHtml } from '../src/ui-components.mjs';
import { listInChild } from '../src/ui-own-runs.mjs';
import { pageRecordPath } from '../src/ui-state.mjs';
import { readJson, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const HB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/hb.mjs');
const shop = () => snapshot('ui-restart-shop', () => setup(1));
const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const CONSOLE_PORT = 6672;
const FACTS = { execPath: '/opt/node runtime/bin/node', execArgv: ['--max-old-space-size=512'], entry: '/opt/hb cli/bin/hb.mjs' };

const activate = (dir, release) => {
  writeJson(statePath(dir, 'releases', release, 'release.json'), { id: release, tools: {} });
  writeJson(statePath(dir, 'active.json'), { release, content: `${release}-content`, history: [] });
};

// One request with exactly the given headers; Host defaults to the page's own.
function request(url, { method = 'GET', path: rel = '/hb-ui/restart', headers = {} } = {}) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: rel, method, headers: { host: u.host, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body, type: res.headers['content-type'] }));
    });
    req.on('error', reject);
    req.end();
  });
}

const restartPost = (url, token, origin = new URL(url).origin) => request(url, { method: 'POST', headers: { origin, ...(token === undefined ? {} : { 'x-hb-restart-token': token }) } });
const bannerOf = (body) => /<div[^>]*id="release-banner"[^>]*>[\s\S]*?<\/details><\/div>/.exec(body)?.[0] ?? null;
const tokenOf = (banner) => /data-restart-token="([^"]+)"/.exec(banner ?? '')?.[1];

// A page over `dir` with an injected clock; `extra` adds openUi options. Returns its url, run, output and ended children.
async function start(t, dir, extra = {}) {
  const out = output();
  const signals = new EventEmitter();
  const clock = { at: T0 };
  const ended = [];
  const endImpl = (child) => { ended.push(child); child.emit('exit', null); child.emit('close', 0); return Promise.resolve(); };
  const run = startUi(t, [dir], optionsFor(box('restart'), out, { signals, port: CONSOLE_PORT, extra: { now: () => new Date(clock.at), endImpl, ...extra } }));
  const url = await pageUrl(out);
  return { url, run, out, clock, ended, port: Number(new URL(url).port) };
}

// Switches the fixture to a newer release, lets the page read it again and returns the banner of a served page.
async function banner(page, dir) {
  activate(dir, 'rel-2');
  page.clock.at = T0 + 6000;
  const res = await request(page.url, { path: '/p/shop/help' });
  assert.equal(res.status, 200);
  const found = bannerOf(res.body);
  assert.ok(found, 'the page shows the newer-release banner');
  return found;
}

const stubExecve = ({ fail } = {}) => {
  const calls = [];
  const execve = (...args) => { calls.push(args); if (fail) throw new Error(fail); };
  return { calls, execve };
};

test('restart route refuses: GET and HEAD answer 405, a foreign Origin or a missing or wrong token 403, and nothing restarts', async (t) => {
  const dir = spacedProject(install(shop(), { release: 'rel-1' }));
  const stub = stubExecve();
  const page = await start(t, dir, { restart: { ...FACTS, execve: stub.execve } });
  const token = tokenOf(await banner(page, dir));
  assert.ok(token, 'the banner carries the restart token');
  for (const method of ['GET', 'HEAD']) assert.equal((await request(page.url, { method })).status, 405, `${method} /hb-ui/restart answers 405`);
  assert.equal((await restartPost(page.url, token, 'http://evil.example')).status, 403, 'a foreign Origin is refused');
  assert.equal((await restartPost(page.url, token, `http://127.0.0.1:${page.port + 1}`)).status, 403, 'another port is a foreign Origin');
  assert.equal((await request(page.url, { method: 'POST', headers: { 'x-hb-restart-token': token } })).status, 403, 'a missing Origin is refused');
  assert.equal((await restartPost(page.url)).status, 403, 'a missing token is refused');
  assert.equal((await restartPost(page.url, 'not-the-token')).status, 403, 'a wrong token is refused');
  assert.equal((await request(page.url, { method: 'POST', headers: { host: 'evil.example', origin: new URL(page.url).origin, 'x-hb-restart-token': token } })).status, 403, 'a foreign Host is refused');
  assert.equal((await request(page.url, { method: 'POST', path: '/p/shop/help', headers: { origin: new URL(page.url).origin, 'x-hb-restart-token': token } })).status, 405, 'a POST to another path still answers 405');
  assert.equal(stub.calls.length, 0, 'execve is never called');
  assert.equal((await request(page.url, { path: '/p/shop/help' })).status, 200, 'the page keeps serving');
});

test('restart replaces the process: 202, the same program, port and project, and the console it started keeps running', async (t) => {
  const dir = spacedProject(install(shop(), { release: 'rel-1' }));
  const stub = stubExecve();
  const remotes = ['ssh://private-host/a/shop.git', 'private-host:b/shop.git'];
  const { workers, options } = remoteSources(...remotes);
  const page = await start(t, dir, { ...options, restart: { ...FACTS, platform: 'win32', execve: stub.execve } });
  await openConsole(page.url);
  const found = await banner(page, dir);
  assert.match(found, /Restart dashboard/, 'the banner carries the Restart dashboard button');
  assert.doesNotMatch(found, /private-host/);
  assert.match(found, /--remote &lt;URL&gt;/);
  const res = await restartPost(page.url, tokenOf(found), `http://localhost:${page.port}`);
  assert.equal(res.status, 202);
  assert.match(res.type, /^application\/json/);
  assert.deepEqual(JSON.parse(res.body), { state: 'starting' });
  assert.equal(await page.run, 0, 'openUi resolves 0 when the injected execve returns');
  assert.equal(stub.calls.length, 1, 'execve is called once');
  const [file, args, env] = stub.calls[0];
  assert.equal(file, FACTS.execPath);
  assert.deepEqual(args, [FACTS.execPath, ...FACTS.execArgv, FACTS.entry, 'ui', '--project', dir, '--remote', remotes[0], '--remote', remotes[1], '--port', String(page.port)], 'args[0] is the executable, then the same entry, projects, remote sources and bound port');
  for (const worker of workers) assert.deepEqual(worker.requests.at(-1), { stop: true });
  assert.equal(env, process.env);
  assert.equal(page.ended.filter((child) => child.pid >= 71000 && child.pid < 72000).length, 0, 'the console the page started is not ended');
});

// DH-2343: a run-list child still running when the page restarts is ended and collected before execve, so the new
// process image inherits no child it does not know. The stand-in records its pid and never exits.
test('restart ends and collects a run-list child still running before execve', async (t) => {
  const dir = spacedProject(install(shop(), { release: 'rel-1' }));
  const scratch = fs.mkdtempSync(path.join(TEST_TMP, 'restart-list-'));
  const pids = path.join(scratch, 'pids');
  const hangs = path.join(scratch, 'hangs.cjs');
  fs.writeFileSync(hangs, `require('fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n');\nsetInterval(() => {}, 1000);\n`);
  const started = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  t.after(() => {
    for (const pid of started()) { try { process.kill(pid, 'SIGKILL'); } catch { /* already ended */ } }
    removeFolder(scratch);
  });
  const seen = [];
  const execve = () => { for (const pid of started()) { try { process.kill(pid, 0); seen.push([pid, 'alive']); } catch (e) { seen.push([pid, e.code]); } } };
  const runList = (d, homes, opts) => listInChild(d, { script: hangs, ms: 60000, homes, ...opts });
  const page = await start(t, dir, { restart: { ...FACTS, execve }, runList, countMs: 50 });
  assert.equal((await request(page.url, { path: '/p/shop/help' })).status, 200);
  await until(() => started().length, 'the run-list stand-in', 20000);
  assert.equal((await restartPost(page.url, tokenOf(await banner(page, dir)))).status, 202);
  assert.equal(await page.run, 0);
  assert.ok(seen.length, 'execve was called with a stand-in started');
  assert.deepEqual(seen.filter(([, state]) => state !== 'ESRCH'), [], 'every stand-in is gone and collected when execve is called');
});

test('restart failure: an execve that throws prints the reason and the exact command and resolves 1', async (t) => {
  const dir = spacedProject(install(shop(), { release: 'rel-1' }));
  const stub = stubExecve({ fail: 'exec format error' });
  const page = await start(t, dir, { restart: { ...FACTS, execve: stub.execve } });
  assert.equal((await restartPost(page.url, tokenOf(await banner(page, dir)))).status, 202);
  assert.equal(await page.run, 1);
  assert.ok(page.out.noted.includes(`hb: ui: restart failed: exec format error; run: hb ui --project ${projectArg(dir)} --port ${page.port}`), page.out.noted.join('\n'));
});

test('Windows native execve is unavailable before shutdown and the same dashboard keeps serving', async (t) => {
  const native = t.mock.method(process, 'execve', () => { throw new Error('unsupported on Windows'); });
  const dir = spacedProject(install(shop()));
  const page = await start(t, dir, { restart: { ...FACTS, platform: 'win32', execve: native } });
  const boot = async () => JSON.parse((await request(page.url, { path: '/hb-ui/release' })).body).boot;
  const before = await boot();
  assert.ok(before);
  const found = await banner(page, dir);
  const res = await restartPost(page.url, tokenOf(found));
  assert.equal(res.status, 409);
  assert.doesNotMatch(found, /Restart dashboard/);
  const command = `hb ui --project ${projectArg(dir)} --port ${page.port}`;
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', command });
  assert.ok(found.includes(`<code>${escapeHtml(command)}</code>`));
  assert.equal(native.mock.callCount(), 0);
  assert.equal(await boot(), before);
  assert.equal((await request(page.url, { path: '/p/shop/help' })).status, 200);
});

test('no owned path: no button, the banner names the exact command with its port, and a valid POST answers 409', async (t) => {
  const dir = spacedProject(install(shop(), { release: 'rel-1' }));
  const page = await start(t, dir);
  const found = await banner(page, dir);
  const command = `hb ui --project ${projectArg(dir)} --port ${page.port}`;
  assert.doesNotMatch(found, /Restart dashboard/, 'no Restart dashboard button');
  assert.ok(found.includes(`<code>${escapeHtml(command)}</code>`), `the banner shows ${command}: ${found}`);
  const res = await restartPost(page.url, tokenOf(found));
  assert.equal(res.status, 409);
  assert.deepEqual(JSON.parse(res.body), { state: 'unavailable', command });
  assert.equal((await request(page.url, { path: '/p/shop/help' })).status, 200, 'nothing stops');
  // A non-function execve is no owned path either.
  const other = install(shop(), { release: 'rel-1' });
  const second = await start(t, other, { restart: { ...FACTS, execve: undefined } });
  assert.doesNotMatch(await banner(second, other), /Restart dashboard/);
});

// The banner script in node:vm: a click listener on the page, a stub fetch whose POST answers `post` and whose release
// polls answer `boots` in turn (an Error rejects), manual timers and a counted location.reload(). The script starts
// before any banner exists; `addBanner` then adds one with the token and command as the banner carries them.
function runScript(source, { post, boots }) {
  const elements = {};
  const timers = [];
  const calls = [];
  const listeners = {};
  let reloads = 0;
  let poll = 0;
  const answer = (value) => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value));
  const context = {
    document: { getElementById: (id) => elements[id] ?? null, addEventListener: (type, fn) => { listeners[type] = fn; } },
    fetch: (address, init = {}) => {
      calls.push({ address, method: init.method ?? 'GET', headers: init.headers });
      if (address === '/hb-ui/restart') return answer(post);
      const boot = boots[Math.min(poll++, boots.length - 1)];
      return answer(boot instanceof Error ? boot : { ok: true, status: 200, json: () => Promise.resolve({ boot, release: 'rel-2' }) });
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    location: { reload: () => { reloads += 1; } },
  };
  vm.runInNewContext(source, context);
  const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); };
  const addBanner = ({ token, command }) => {
    const attrs = { 'data-restart-token': token, 'data-restart-command': command };
    const banner = elements['release-banner'] = { id: 'release-banner', getAttribute: (name) => attrs[name] ?? null };
    elements['restart-status'] = { id: 'restart-status', textContent: '' };
    const button = elements['restart-button'] = { id: 'restart-button', disabled: false, closest: (selector) => ({ '#restart-button': button, '#release-banner': banner })[selector] ?? null };
  };
  return {
    elements, calls, timers, reloads: () => reloads, settle, addBanner,
    click: async () => { listeners.click({ target: elements['restart-button'] }); await settle(); },
    tick: async () => { const next = timers.shift(); if (next) { next.fn(); await settle(); } return next; },
  };
}

test('button states: Restarting… on click, Ready and one reload on a new boot id, a failure line with the command otherwise', async () => {
  const mod = await import('../src/ui-restart.mjs').catch(() => ({}));
  assert.equal(mod.RESTART_POLLS, 30, 'RESTART_POLLS is exported');
  assert.equal(mod.RESTART_POLL_MS, 2000, 'RESTART_POLL_MS is exported');
  const command = 'hb ui --project /work/shop --port 4000';
  const source = mod.restartScript('boot-1');
  const accepted = { ok: true, status: 202, json: () => Promise.resolve({ state: 'starting' }) };
  const banner = { token: 'tok-1', command };

  const ready = runScript(source, { post: accepted, boots: [new Error('down'), 'boot-1', 'boot-2'] });
  ready.addBanner(banner);
  await ready.click();
  assert.equal(ready.elements['restart-status'].textContent, 'Restarting…');
  assert.deepEqual(JSON.parse(JSON.stringify(ready.calls[0])), { address: '/hb-ui/restart', method: 'POST', headers: { 'x-hb-restart-token': 'tok-1' } });
  for (let i = 0; i < 6; i += 1) await ready.tick();
  assert.equal(ready.elements['restart-status'].textContent, 'Ready');
  assert.equal(ready.reloads(), 1, 'a new boot id reloads the same address once');
  assert.equal(ready.calls.filter((c) => c.address === '/hb-ui/release').length, 3, 'polling stops at the new boot id');

  const never = runScript(source, { post: accepted, boots: ['boot-1'] });
  never.addBanner(banner);
  await never.click();
  assert.ok(never.timers.every((timer) => timer.ms === mod.RESTART_POLL_MS), 'it polls every RESTART_POLL_MS');
  while (await never.tick());
  assert.equal(never.calls.filter((c) => c.address === '/hb-ui/release').length, mod.RESTART_POLLS, 'it gives up after RESTART_POLLS polls');
  assert.match(never.elements['restart-status'].textContent, /failed/i);
  assert.ok(never.elements['restart-status'].textContent.includes(command), 'the failure line names the exact command');
  assert.equal(never.reloads(), 0);

  for (const post of [new Error('connection refused'), { ok: false, status: 409, json: () => Promise.resolve({ state: 'unavailable', command }) }]) {
    const refused = runScript(source, { post, boots: ['boot-2'] });
    refused.addBanner(banner);
    await refused.click();
    assert.match(refused.elements['restart-status'].textContent, /failed/i);
    assert.ok(refused.elements['restart-status'].textContent.includes(command));
    assert.equal(refused.calls.filter((c) => c.address === '/hb-ui/release').length, 0, 'a failed POST polls nothing');
    assert.equal(refused.reloads(), 0);
  }
});

// DH-1988: an open page gets the banner from `/hb-ui/release` after its scripts started; its button restarts as on a
// fresh page, with the page's own token and command read from that banner.
test('arrived banner: the button of a banner added after the page script started restarts with the page token', async (t) => {
  const dir = spacedProject(install(shop(), { release: 'rel-1' }));
  const page = await start(t, dir, { restart: { ...FACTS, execve: stubExecve().execve } });
  const served = await request(page.url, { path: '/p/shop/help' });
  const boot = JSON.parse((await request(page.url, { path: '/hb-ui/release' })).body).boot;
  const pageToken = /data-stop-token="([^"]+)"/.exec(served.body)?.[1];
  assert.ok(pageToken, 'the page carries its token');
  const script = /<script id="release-restart">([\s\S]*?)<\/script>/.exec(served.body)?.[1];
  assert.ok(script, 'a page without a banner still carries the restart script');
  activate(dir, 'rel-2');
  page.clock.at = T0 + 6000;
  const arrived = JSON.parse((await request(page.url, { path: '/hb-ui/release' })).body).banner;
  assert.match(arrived ?? '', /id="restart-button"[^>]*>Restart dashboard</, 'the arriving banner carries the button');
  const attr = (name) => new RegExp(`${name}="([^"]*)"`).exec(arrived)?.[1];
  const command = `hb ui --project ${projectArg(dir)} --port ${page.port}`;
  assert.equal(attr('data-restart-token'), pageToken);
  assert.equal(attr('data-restart-command'), escapeHtml(command));

  const accepted = { ok: true, status: 202, json: () => Promise.resolve({ state: 'starting' }) };
  const run = runScript(script, { post: accepted, boots: [boot, 'boot-new'] });
  run.addBanner({ token: attr('data-restart-token'), command });
  await run.click();
  const posts = run.calls.filter((c) => c.method === 'POST');
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{ address: '/hb-ui/restart', method: 'POST', headers: { 'x-hb-restart-token': pageToken } }], 'one POST with the page token');
  assert.equal(run.elements['restart-status'].textContent, 'Restarting…');
  for (let i = 0; i < 4; i += 1) await run.tick();
  assert.equal(run.elements['restart-status'].textContent, 'Ready');
  assert.equal(run.reloads(), 1, 'one reload on a new boot id');
});

// Reads the child's stdout lines as they come.
function lines(child) {
  const seen = [];
  let rest = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { rest += chunk; const parts = rest.split('\n'); rest = parts.pop(); seen.push(...parts); });
  return seen;
}

test('real restart keeps pid and port with a new boot on supported hosts and the original boot on Windows', { timeout: 120000 }, async (t) => {
  const dir = spacedProject(install(shop(), { release: 'rel-1' }));
  const env = { ...process.env, HB_HOME: path.join(TEST_TMP, 'real-hb-home'), ARCHON_HOME: path.join(TEST_TMP, 'real-archon-home') };
  const child = spawn(process.execPath, [HB, 'ui', '--project', dir, '--port', '0'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  t.after(() => { if (child.exitCode === null && child.signalCode === null) process.kill(child.pid, 'SIGTERM'); return exited; });
  const out = lines(child);
  const urls = () => out.filter((l) => l.startsWith('hb: ui: http'));
  const deadline = 60000;
  await until(() => urls().length || child.exitCode !== null, 'the page URL', deadline);
  assert.equal(child.exitCode, null, `hb ui started: ${stderr}`);
  const url = urls()[0].slice('hb: ui: '.length);
  const pid = child.pid;
  const first = JSON.parse((await request(url, { path: '/hb-ui/release' })).body);
  activate(dir, 'rel-2');
  // The page reads the active release again at most every 5 seconds of real time.
  let found = null;
  const end = Date.now() + deadline;
  while (!found && Date.now() < end) {
    found = bannerOf((await request(url, { path: '/p/shop/help' })).body);
    if (!found) await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(found, 'the banner appears');
  if (process.platform === 'win32') {
    const command = `hb ui --project ${projectArg(dir)} --port ${new URL(url).port}`;
    assert.doesNotMatch(found, /Restart dashboard/);
    assert.ok(found.includes(`<code>${escapeHtml(command)}</code>`));
    const refused = await restartPost(url, tokenOf(found));
    assert.equal(refused.status, 409);
    assert.deepEqual(JSON.parse(refused.body), { state: 'unavailable', command });
    const still = JSON.parse((await request(url, { path: '/hb-ui/release' })).body);
    assert.equal(still.boot, first.boot);
    assert.equal(readJson(pageRecordPath(dir), null)?.pid, pid);
    assert.equal(child.exitCode, null);
    return;
  }
  assert.match(found, /Restart dashboard/, 'a page started by the hb command carries the button');
  const posted = await restartPost(url, tokenOf(found));
  assert.equal(posted.status, 202, posted.body);
  let next = null;
  const back = Date.now() + deadline;
  while (Date.now() < back && child.exitCode === null) {
    next = await request(url, { path: '/hb-ui/release' }).then((r) => JSON.parse(r.body), () => null);
    if (next && next.boot !== first.boot) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(child.exitCode, null, `the child has not exited: ${stderr}`);
  assert.equal(child.signalCode, null);
  assert.ok(next && next.boot !== first.boot, 'a new boot id answers on the same port');
  assert.equal(next.release, 'rel-2', 'the restarted page runs on the active release');
  assert.equal(child.pid, pid);
  assert.equal(readJson(pageRecordPath(dir), null)?.pid, pid, 'the restarted page records the same process id');
  await until(() => urls().length > 1, 'the restarted page URL', deadline);
  assert.equal(urls().at(-1), `hb: ui: ${url}`, 'the restarted page announces the same address');
  process.kill(pid, 'SIGTERM');
  await exited;
});
