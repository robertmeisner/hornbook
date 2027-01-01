import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { sha256, writeFile, writeJson } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { preloadEnv } from './runtime-fakes.cjs';
import { sealRelease } from './release-fixture.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const plat = `${process.platform}-${process.arch}`;
const RELEASE = 'dev-harness-1.0.0';
const BODIES = { rtk: Buffer.from('rtk-bytes'), ponytail: Buffer.from('ponytail-bytes') };
const rtkUrl = 'https://github.com/rtk-ai/rtk/releases/download/v0.48.0/rtk';
const skip = !!process.env.HB_TEST_BIN && 'fakes a process through a Node --require preload, which a compiled hb does not load';

// The shim replaces fetch in the hb child: it logs every request and, for rtk only, acts out HB_FETCH_MODE. A pause of
// one second is logged and cut to nothing, so the retry costs the test no wall-clock time. It never touches the network.
const SHIM = `
const fs = require('node:fs');
const log = (line) => fs.appendFileSync(process.env.HB_FETCH_LOG, line + '\\n');
const bodies = { rtk: Buffer.from('rtk-bytes'), ponytail: Buffer.from('ponytail-bytes') };
const timer = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { if (ms === 1000) { log('PAUSE 1000'); ms = 0; } return timer(fn, ms, ...rest); };
let drops = 0;
if (process.env.HB_OLD_NODE) require('node:http').setGlobalProxyFromEnv = undefined;
globalThis.fetch = async (url, options = {}) => {
  const method = (options.method ?? 'GET').toUpperCase();
  log(method + ' ' + url);
  if (method === 'HEAD') return { ok: false, status: 405, headers: { get: () => null } };
  const mode = url.includes('/rtk/') ? process.env.HB_FETCH_MODE : 'serve';
  if (mode === 'drop' || (mode === 'drop-once' && drops++ === 0)) {
    const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    throw new TypeError('fetch failed', { cause });
  }
  if (mode === '404') return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
  if (mode === 'refused') {
    const deepest = Object.assign(new Error('Proxy response (407) !== 200 when HTTP Tunneling'), { code: 'UND_ERR_ABORTED' });
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('Request was cancelled.', { cause: deepest }), { code: 0 }) });
  }
  if (mode === 'break' || (mode === 'break-once' && drops++ === 0)) {
    const cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    return { ok: true, status: 200, arrayBuffer: async () => { throw new TypeError('terminated', { cause }); } };
  }
  const body = url.includes('/rtk/') ? bodies.rtk : bodies.ponytail;
  return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
};
`;

// A project with an active release pinning rtk and ponytail, an empty tool store, and the hb CLI run with the shim.
function runTools(mode, vars = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'fetch-'));
  const project = path.join(root, 'project');
  const home = path.join(root, 'home');
  const tool = (name, repo, tag, version) => ({ version, repo, tag, assets: { [plat]: { name, sha256: sha256(BODIES[name]) } }, bin: { [plat]: name } });
  const release = {
    id: RELEASE, components: {}, skills: {},
    tools: { rtk: tool('rtk', 'rtk-ai/rtk', 'v0.48.0', '0.48.0'), ponytail: tool('ponytail', 'someone/ponytail', 'v1.2.3', '1.2.3') },
  };
  writeJson(path.join(project, '.harness/active.json'), { release: RELEASE, builder: builderIdentity() });
  writeJson(path.join(project, `.harness/releases/${RELEASE}/release.json`), release);
  sealRelease(path.join(project, `.harness/releases/${RELEASE}`));
  const shim = path.join(root, 'fetch-shim.cjs');
  const log = path.join(root, 'fetch.log');
  writeFile(shim, SHIM);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/_proxy$/i.test(name)));
  const result = spawnSync(process.execPath, [CLI, 'tools', '--project', project], {
    cwd: TEST_TMP, encoding: 'utf8', windowsHide: true,
    env: { ...clean, ...vars, HB_HOME: home, HB_FETCH_LOG: log, HB_FETCH_MODE: mode, ...preloadEnv(shim, process.env) },
  });
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split(/\r?\n/) : [];
  return {
    result,
    last: result.stderr.trim().split(/\r?\n/).at(-1),
    requests: lines,
    gets: lines.filter((l) => l === `GET ${rtkUrl}`).length,
    rtkDir: path.join(home, '.hornbook/tools/rtk/0.48.0'),
  };
}

let dropped;
const droppedRun = () => (dropped ??= runTools('drop'));

test('a dropped download names the tool', { skip }, () => {
  const { result, last, requests, gets } = droppedRun();
  assert.equal(result.status, 1, result.stderr);
  assert.match(last, /^hb: /);
  for (const part of ['rtk', '0.48.0', rtkUrl, 'ECONNRESET', 'hb tools']) assert.ok(last.includes(part), `${part} missing from: ${last}`);
  assert.equal(gets, 2, 'a dropped download is tried once more');
  assert.ok(requests.includes('PAUSE 1000'), requests.join('\n'));
});

test('a failed download leaves no folder', { skip }, () => {
  const { result, rtkDir } = droppedRun();
  assert.equal(result.status, 1, result.stderr);
  assert.equal(fs.existsSync(rtkDir), false, `${rtkDir} was left behind`);
});

test('one dropped download is retried', { skip }, () => {
  const { result, requests, gets, rtkDir } = runTools('drop-once');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(gets, 2, requests.join('\n'));
  const pause = requests.indexOf('PAUSE 1000');
  assert.ok(pause > requests.indexOf(`GET ${rtkUrl}`) && pause < requests.lastIndexOf(`GET ${rtkUrl}`), requests.join('\n'));
  assert.equal(fs.readFileSync(path.join(rtkDir, 'rtk'), 'utf8'), 'rtk-bytes');
  assert.equal(JSON.parse(result.stdout).rtk, path.join(rtkDir, 'rtk'));
});

test('an HTTP 404 names the tool', { skip }, () => {
  const { result, last, requests, gets, rtkDir } = runTools('404');
  assert.equal(result.status, 1, result.stderr);
  for (const part of ['rtk', '0.48.0', rtkUrl, 'HTTP 404', 'hb tools']) assert.ok(last.includes(part), `${part} missing from: ${last}`);
  assert.equal(gets, 1, 'an HTTP error answer is not retried');
  assert.equal(requests.includes('PAUSE 1000'), false);
  assert.equal(fs.existsSync(rtkDir), false);
});

test('a failed download behind a proxy names the variable and the cause', { skip }, () => {
  const HTTPS_PROXY = 'http://someone:sekret@127.0.0.1:9';
  const old = runTools('drop', { HTTPS_PROXY, HB_OLD_NODE: '1' });
  assert.equal(old.result.status, 1, old.result.stderr);
  for (const part of ['HTTPS_PROXY', 'ECONNRESET']) assert.ok(old.last.includes(part), `${part} missing from: ${old.last}`);
  // A runtime other than Node.js follows the proxy by itself, so the Node.js setting is no advice for it.
  assert.equal(old.last.includes('NODE_USE_ENV_PROXY=1'), !process.versions.bun, old.last);
  assert.match(old.last, /run hb tools again, it downloads only what is missing$/);

  const refused = runTools('refused', { HTTPS_PROXY });
  assert.equal(refused.result.status, 1, refused.result.stderr);
  assert.ok(refused.last.includes(`${rtkUrl}: Proxy response (407)`), refused.last);
  assert.ok(refused.last.includes('HTTPS_PROXY'), refused.last);
  if (http.setGlobalProxyFromEnv) assert.equal(refused.last.includes('NODE_USE_ENV_PROXY'), false, refused.last);

  for (const { result } of [old, refused]) assert.equal(result.stderr.includes('sekret'), false, result.stderr);
  assert.equal(droppedRun().last.includes('PROXY'), false, 'without a proxy the message does not mention one');
});

test('a download that breaks off in the middle is tried once more and names the tool', { skip }, () => {
  const broken = runTools('break');
  assert.equal(broken.result.status, 1, broken.result.stderr);
  for (const part of ['rtk', '0.48.0', rtkUrl, 'other side closed', 'hb tools']) assert.ok(broken.last.includes(part), `${part} missing from: ${broken.last}`);
  assert.equal(broken.gets, 2, broken.requests.join('\n'));
  assert.equal(fs.existsSync(broken.rtkDir), false, `${broken.rtkDir} was left behind`);

  const repaired = runTools('break-once');
  assert.equal(repaired.result.status, 0, repaired.result.stderr);
  assert.equal(repaired.gets, 2, repaired.requests.join('\n'));
  assert.equal(fs.readFileSync(path.join(repaired.rtkDir, 'rtk'), 'utf8'), 'rtk-bytes');
});
