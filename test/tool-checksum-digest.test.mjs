// DH-1040: a tool checksum recorded from a release is checked against the sha256 digest GitHub computes for the
// uploaded asset whenever the release metadata reports one; a missing digest or an unreadable metadata read keeps the
// checksum-file result and says so. Offline: a local bare repository for the tag lookup, and the HTTP seam for the
// checksums file and the release metadata.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { lockProject } from '../src/build.mjs';
import { http, resolveComponent } from '../src/resolve.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const locked = readJson(path.join(repoRoot, 'hornbook.lock.json')).components;
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const TOOL = 'https://github.com/hb-test/tool';
const SUMS_URL = `${TOOL}/releases/download/v1.0.0/checksums.txt`;
const API_URL = 'https://api.github.com/repos/hb-test/tool/releases/tags/v1.0.0';
const originalFetch = http.fetch;
let upstream;
let n = 0;

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });

// The URL rewrites that answer the shipped pins' tag lookups from the fixture repository, so no test reaches GitHub.
function rewrite(urls) {
  process.env.GIT_CONFIG_COUNT = String(urls.length);
  urls.forEach((prefix, i) => {
    process.env[`GIT_CONFIG_KEY_${i}`] = `url.${upstream}.insteadOf`;
    process.env[`GIT_CONFIG_VALUE_${i}`] = prefix;
  });
}

before(() => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  upstream = path.join(TEST_TMP, 'upstream');
  fs.mkdirSync(upstream);
  git(upstream, 'init', '-q', '-b', 'main');
  writeFile(path.join(upstream, 'README'), 'tool\n');
  git(upstream, 'add', '-A');
  git(upstream, 'commit', '-qm', 'release');
  for (const tag of new Set(['v1.0.0', locked.archon.tag, locked.rtk.tag])) git(upstream, 'tag', tag);
  rewrite([TOOL, 'https://github.com/coleam00/Archon', 'https://github.com/rtk-ai/rtk']);
});

after(() => { http.fetch = originalFetch; });

// One HTTP answer: a body, an HTTP status, a network error, 'stall' for a request that never answers.
function answer(step, signal) {
  if (step instanceof Error) return Promise.reject(step);
  if (step === 'stall') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError'))));
  if (typeof step === 'number') return Promise.resolve({ ok: step >= 200 && step < 300, status: step, text: async () => '' });
  return Promise.resolve({ ok: true, status: 200, text: async () => step });
}

// Routes the metadata and checksum reads by URL and records every call.
function serve(routes) {
  const calls = [];
  http.fetch = (url, { signal } = {}) => {
    calls.push(url);
    if (!(url in routes)) return Promise.reject(new Error(`unexpected fetch ${url}`));
    return answer(routes[url], signal);
  };
  return calls;
}

const toolRoutes = ({ checksum = A, metadata }) => ({ [SUMS_URL]: `${checksum}  tool.tar.gz\n`, [API_URL]: metadata });
const metadata = (digest) => JSON.stringify({ tag_name: 'v1.0.0', assets: [{ name: 'tool.tar.gz', digest }] });

function project(assets = { 'linux-x64': 'tool.tar.gz' }) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0',
    components: { tool: { kind: 'tool', source: { type: 'github-release', repo: 'hb-test/tool', constraint: '1.0.0' }, assets } },
  });
  return dir;
}

const lockFile = (dir) => path.join(dir, 'harness.lock.json');
const lockedAsset = (dir) => readJson(lockFile(dir)).components.tool.assets['linux-x64'];

// The fallback line goes to stderr, so a test reads it without starting a process.
function captureErrors() {
  const original = console.error;
  const lines = [];
  console.error = (line) => lines.push(String(line));
  return { lines, restore: () => { console.error = original; } };
}

// Checksum retries wait on timers; this clock replaces setTimeout and clearTimeout with a queue the test fires in
// order, so a retry, a backoff and a 5-second attempt timeout never make the test wait.
function fakeClock() {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers = [];
  globalThis.setTimeout = (callback, ms) => {
    const timer = { callback, ms, fired: false, cleared: false };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => { if (timer) timer.cleared = true; };
  return {
    fired: () => timers.filter((t) => t.fired).map((t) => t.ms),
    restore() { globalThis.setTimeout = real.setTimeout; globalThis.clearTimeout = real.clearTimeout; },
    async run(work) {
      const state = { done: false };
      Promise.resolve().then(work).then((result) => { state.result = result; state.done = true; }, (error) => { state.error = error; state.done = true; });
      while (!state.done) {
        await new Promise((resolve) => setImmediate(resolve));
        if (state.done) break;
        const next = timers.find((t) => !t.fired && !t.cleared);
        if (next) { next.fired = true; next.callback(); }
      }
      if (state.error) throw state.error;
      return state.result;
    },
  };
}

test('AC1: a checksum that matches the GitHub asset digest resolves as today and the lock records it', async () => {
  const calls = serve(toolRoutes({ metadata: metadata(`sha256:${A}`) }));
  const dir = project();
  const errors = captureErrors();
  try {
    const { lock } = await lockProject(dir);
    assert.equal(lock.components.tool.version, '1.0.0');
    assert.deepEqual(lock.components.tool.assets['linux-x64'], { name: 'tool.tar.gz', sha256: A });
    assert.deepEqual(lockedAsset(dir), { name: 'tool.tar.gz', sha256: A });
    assert.deepEqual(calls, [SUMS_URL, API_URL]);
    assert.deepEqual(errors.lines, [], 'a match prints no fallback line');
  } finally { errors.restore(); }
});

test('AC1: a checksum that disagrees with the GitHub asset digest is refused before the lock is written, naming both values', async () => {
  const calls = serve(toolRoutes({ checksum: A, metadata: metadata(`sha256:${B}`) }));
  const dir = project();
  await assert.rejects(lockProject(dir), (err) => {
    for (const part of ['tool', '1.0.0', 'tool.tar.gz', A, B]) assert.ok(err.message.includes(part), `${part} in ${err.message}`);
    return /sha256/.test(err.message);
  });
  assert.equal(fs.existsSync(lockFile(dir)), false, 'a refused mismatch writes no lock');
  assert.deepEqual(calls, [SUMS_URL, API_URL]);
});

test('AC2: an asset the metadata reports no digest for resolves through the checksum file with one fallback line', async () => {
  for (const reported of [null, undefined]) {
    serve(toolRoutes({ metadata: metadata(reported) }));
    const dir = project();
    const errors = captureErrors();
    try {
      const { lock } = await lockProject(dir);
      assert.equal(lock.components.tool.assets['linux-x64'].sha256, A);
      assert.equal(errors.lines.length, 1, `one fallback line for digest ${reported}`);
      assert.match(errors.lines[0], /^hb: tool 1\.0\.0: tool\.tar\.gz: the release metadata reports no digest; using the checksum file/);
    } finally { errors.restore(); }
  }
});

test('AC2: an unreadable release metadata keeps the checksum-file result with one fallback line', async (t) => {
  // The HTTP responses are local stubs. Test both messages regardless of the host's proxy.
  const held = Object.entries(process.env).filter(([name]) => /^https_proxy$/i.test(name));
  t.after(() => {
    delete process.env.HTTPS_PROXY;
    for (const [name, value] of held) process.env[name] = value;
  });
  for (const [name] of held) delete process.env[name];
  for (const [status, proxy] of [[404, false], [403, false], [404, true]]) {
    if (proxy) process.env.HTTPS_PROXY = 'http://proxy.invalid:8080';
    const calls = serve(toolRoutes({ metadata: status }));
    const dir = project();
    const errors = captureErrors();
    try {
      const { lock } = await lockProject(dir);
      assert.equal(lock.components.tool.assets['linux-x64'].sha256, A);
      assert.equal(errors.lines.length, 1);
      if (status === 403) assert.match(errors.lines[0], /hourly limit.*the checksum file/);
      else {
        const reason = `the release metadata could not be read (tool: ${API_URL}: HTTP 404`;
        const suffix = '); using the checksum file, with the committed lock as the trust anchor';
        if (proxy) {
          assert.ok(errors.lines[0].includes(reason + ' (HTTPS_PROXY is set; '), errors.lines[0]);
          assert.ok(errors.lines[0].endsWith(')' + suffix), errors.lines[0]);
          assert.doesNotMatch(errors.lines[0], /proxy\.invalid/);
        } else assert.ok(errors.lines[0].endsWith(reason + suffix), errors.lines[0]);
      }
      assert.deepEqual(calls, [SUMS_URL, API_URL], `a ${status} is not retried`);
    } finally { errors.restore(); }
  }
});

test('a tool with several platforms gets one line: GitHub\'s hourly limit for a 403 or 429, its own reason for another failure', async () => {
  const names = { 'linux-x64': 'tool.tar.gz', 'darwin-arm64': 'tool-mac.tar.gz', 'win32-x64': 'tool.zip' };
  for (const status of [403, 429, 500]) {
    serve({ [SUMS_URL]: Object.values(names).map((name) => `${A}  ${name}\n`).join(''), [API_URL]: status });
    const dir = project(names);
    const clock = fakeClock();
    const errors = captureErrors();
    try {
      const { lock } = await clock.run(() => lockProject(dir));
      assert.deepEqual(Object.keys(lock.components.tool.assets), Object.keys(names));
      assert.equal(errors.lines.length, 1, errors.lines.join('\n'));
      assert.match(errors.lines[0], /^hb: tool 1\.0\.0: /);
      if (status === 500) {
        assert.match(errors.lines[0], /the release metadata could not be read .*HTTP 500/);
        assert.doesNotMatch(errors.lines[0], /hourly limit/);
      } else {
        for (const part of [/hourly limit for requests without a sign-in/, new RegExp(`HTTP ${status}`), /checksum file and the committed lock still hold/, /nothing .*to do/]) assert.match(errors.lines[0], part);
      }
    } finally { clock.restore(); errors.restore(); }
  }
});

test('AC2: a network failure while reading the metadata is retried like a checksum download, then falls back', async () => {
  const calls = serve(toolRoutes({ metadata: new TypeError('fetch failed') }));
  const clock = fakeClock();
  const dir = project();
  const errors = captureErrors();
  try {
    const { lock } = await clock.run(() => lockProject(dir));
    assert.equal(lock.components.tool.assets['linux-x64'].sha256, A);
    assert.deepEqual(calls, [SUMS_URL, API_URL, API_URL, API_URL]);
    assert.deepEqual(clock.fired(), [200, 400]);
    assert.equal(errors.lines.length, 1);
    assert.match(errors.lines[0], /the release metadata could not be read .*failed after 3 attempts: fetch failed/);
  } finally { clock.restore(); errors.restore(); }
});

test('AC2: a metadata read that never answers times out per attempt, then resolves through the checksum file', async () => {
  const calls = serve(toolRoutes({ metadata: 'stall' }));
  const clock = fakeClock();
  const dir = project();
  const errors = captureErrors();
  try {
    const { lock } = await clock.run(() => lockProject(dir));
    assert.equal(lock.components.tool.assets['linux-x64'].sha256, A);
    assert.deepEqual(calls, [SUMS_URL, API_URL, API_URL, API_URL]);
    // One 5-second attempt timeout, a 200 ms wait, a 5-second attempt, a 400 ms wait, a last 5-second attempt.
    assert.deepEqual(clock.fired(), [5000, 200, 5000, 400, 5000]);
    assert.equal(errors.lines.length, 1);
    assert.match(errors.lines[0], /the release metadata could not be read .*failed after 3 attempts/);
  } finally { clock.restore(); errors.restore(); }
});

test('Scope: the shipped archon and rtk pins resolve against stubbed metadata with their locked hashes', async () => {
  const profile = readJson(path.join(repoRoot, 'profiles/default/hornbook.json')).components;
  for (const id of ['archon', 'rtk']) {
    const c = structuredClone(profile[id]);
    const lock = locked[id];
    const sums = Object.values(lock.assets).map((a) => `${a.sha256}  ${a.name}`).join('\n') + '\n';
    const body = JSON.stringify({ tag_name: lock.tag, assets: Object.values(lock.assets).map((a) => ({ name: a.name, digest: `sha256:${a.sha256}` })) });
    serve({
      [`https://github.com/${c.source.repo}/releases/download/${lock.tag}/checksums.txt`]: sums,
      [`https://api.github.com/repos/${c.source.repo}/releases/tags/${lock.tag}`]: body,
    });
    const errors = captureErrors();
    try {
      const resolved = await resolveComponent(id, c);
      assert.equal(resolved.version, lock.version, id);
      assert.equal(resolved.tag, lock.tag, id);
      assert.deepEqual(resolved.assets, lock.assets, id);
      assert.deepEqual(errors.lines, [], `${id} resolves without a fallback`);
    } finally { errors.restore(); }
  }
});

test('Scope: an already pinned tool reuses the lock without a download or a metadata read', async () => {
  serve(toolRoutes({ metadata: metadata(`sha256:${A}`) }));
  const c = { kind: 'tool', source: { type: 'github-release', repo: 'hb-test/tool', constraint: '1.0.0' }, assets: { 'linux-x64': 'tool.tar.gz' } };
  const first = await resolveComponent('tool', c);
  const calls = serve({});
  assert.deepEqual(await resolveComponent('tool', c, first), first);
  assert.deepEqual(calls, []);
});
