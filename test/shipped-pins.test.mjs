import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before } from 'node:test';
import { placeStandIn, requireShim } from './stand-in-binary.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { lockProject } from '../src/build.mjs';
import { checkShippedPins, loadManifest, validate } from '../src/manifest.mjs';
import { lockPath } from '../src/names.mjs';
import { resolveComponent } from '../src/resolve.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { readJson, storeDir, writeFile, writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const SHIPPED = path.join(repoRoot, 'profiles/default/hornbook.json');
const SHIPPED_LOCK = lockPath(repoRoot);
const examplePin = { kind: 'skills', enabled: false, source: { type: 'git', repo: 'fixture/example', commit: 'a'.repeat(40) } };
const OUTSIDE = ['archon', 'rtk', 'ponytail', 'egm', 'pi'];
const originalFetch = globalThis.fetch;
let tmp;
let base;

// Git spawns cost most of the file's time, so one base upstream is built once and each test that moves a tag
// works on a copy of its folder. Releases: v1.0.0 and v1.1.0 are tags; the first commit carries no tag.
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();

function commit(dir, body, tag) {
  writeFile(path.join(dir, 'skills/up-skill/SKILL.md'), `---\nname: up-skill\ndescription: x\n---\n${body}\n`);
  sh(dir, 'add', '-A');
  sh(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', body);
  if (tag) sh(dir, 'tag', tag);
}

function buildUpstream(dir) {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  writeFile(path.join(dir, 'LICENSE'), 'MIT License\n');
  commit(dir, 'one', null);
  commit(dir, 'two', 'v1.0.0');
  commit(dir, 'three', 'v1.1.0');
  return dir;
}

// A private copy of the base upstream, so a test can move tags or add commits without touching other tests.
function fork(name) {
  const dir = path.join(tmp, 'upstream', name);
  fs.cpSync(base, dir, { recursive: true });
  return dir;
}

// The checksum file a release publishes for its one asset; a changed digest stands for a re-uploaded asset.
function releaseSums(digest) {
  globalThis.fetch = async () => ({ ok: true, text: async () => `${digest}  tool.tar.gz\n` });
}

// Checksum retries wait on timers; this clock replaces setTimeout and clearTimeout with a queue the test fires in
// order, so a retry, a backoff and a 5-second attempt timeout never make the test wait. The durations fired are
// exactly the ones the code asked for.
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
    timers,
    fired: () => timers.filter((t) => t.fired).map((t) => t.ms),
    restore() { globalThis.setTimeout = real.setTimeout; globalThis.clearTimeout = real.clearTimeout; },
    // Runs work to its end, firing each pending timer while the code awaits it.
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

// A stand-in for the release download service. A step is an HTTP status, an error thrown as a network failure,
// 'body-error' for a response whose body fails to read, 'stall' for a request that never answers, or 'stall-body'
// for a response whose body never arrives. Every status response carries Retry-After: 5.
function checksumService(steps) {
  const calls = [];
  const aborted = () => new DOMException('This operation was aborted', 'AbortError');
  globalThis.fetch = (url, { signal } = {}) => {
    const step = steps[Math.min(calls.length, steps.length - 1)];
    calls.push(url);
    if (step instanceof Error) return Promise.reject(step);
    if (step === 'stall') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(aborted())));
    if (step === 'stall-body' || step === 'body-error') return Promise.resolve({
      ok: true,
      status: 200,
      text: () => (step === 'stall-body'
        ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(aborted())))
        : Promise.reject(new TypeError('terminated'))),
    });
    return Promise.resolve({
      ok: step >= 200 && step < 300,
      status: step,
      headers: { get: (name) => (name.toLowerCase() === 'retry-after' ? '5' : null) },
      text: async () => `${'a'.repeat(64)}  tool.tar.gz\n`,
    });
  };
  return calls;
}

const gitUp = (url, source) => ({ kind: 'skills', source: { type: 'git', url, path: 'skills', ...source } });
const tool = (url, constraint) => ({ kind: 'tool', source: { type: 'github-release', url, constraint }, assets: { 'linux-x64': 'tool.tar.gz' } });

function project(name, components, extra = {}) {
  const dir = path.join(tmp, 'projects', name);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', components: typeof components === 'function' ? components(dir) : components, ...extra });
  return dir;
}

function editHarness(dir, edit) {
  const file = path.join(dir, 'harness.json');
  const manifest = readJson(file);
  edit(manifest);
  writeJson(file, manifest);
}

const lockOf = (dir) => readJson(path.join(dir, 'harness.lock.json')).components;
const bytes = (dir) => ['harness.json', 'harness.lock.json'].map((f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null));

// A copy of the builder, so a test can edit its shipped profile without touching this checkout.
function builderCopy(name, edit = () => {}) {
  const dir = path.join(tmp, 'builders', name);
  // The built-in hb-guide skill reads these two documents from the builder root, so a build of the copy needs them.
  for (const f of ['bin', 'src', 'profiles', 'components', 'model-sets', 'package.json', 'docs/agent-guide.md', 'docs/guide.md', 'docs/guide', 'docs/model-guidance.json', 'LICENSE']) {
    fs.cpSync(path.join(repoRoot, f), path.join(dir, f), { recursive: true });
  }
  const file = path.join(dir, 'profiles/default/hornbook.json');
  const profile = readJson(file);
  edit(profile);
  writeJson(file, profile);
  return dir;
}

// Local components only: a build of this copy reaches the lock without any upstream call.
function localOnly(profile) {
  for (const [id, c] of Object.entries(profile.components)) if (c.source.type !== 'local') delete profile.components[id];
  // The workflows inline skill rules from components this copy drops (DH-147), and these tests check pins, not workflows.
  delete profile.components.workflows;
}

// Runs upgrade from a builder copy with a validator that passes; argv: the copy's upgrade module URL, the project folder.
const UPGRADE_SCRIPT = `
const [src, project] = process.argv.slice(1);
const { upgrade } = await import(src);
const r = await upgrade(project, { bump: 'minor', activateNow: false, validate: () => ({ ok: true, results: [] }) });
console.log(JSON.stringify(r));
`;

const run = (copy, project, args) => spawnSync(process.execPath, [path.join(copy, 'bin/hb.mjs'), ...args, '--project', project], { encoding: 'utf8', windowsHide: true });

before(() => {
  tmp = fs.mkdtempSync(path.join(TEST_TMP, 'pins-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  base = buildUpstream(path.join(tmp, 'upstream', 'base'));
});
after(() => {
  globalThis.fetch = originalFetch;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('checkShippedPins passes the shipped profile and refuses each unpinned shape by name', () => {
  const shipped = readJson(SHIPPED);
  assert.doesNotThrow(() => checkShippedPins(SHIPPED, shipped.components));
  const cases = [
    ['a range on a release', (c) => { c.archon.source.constraint = '0.13'; }, /profiles\/default\/hornbook\.json: archon: constraint "0\.13" is not one exact version; set source\.constraint to one exact version x\.y\.z$/],
    ['a range on a git source', (c) => { c.egm.source.constraint = '0'; }, /egm: constraint "0" is not one exact version/],
    ['no pin on a git source', (c) => { delete c.example.source.commit; }, /example: has no pin; set source\.constraint to one exact version x\.y\.z, or source\.commit to a full commit id/],
    ['no pin on a release', (c) => { delete c.rtk.source.constraint; }, /rtk: has no pin; set source\.constraint to one exact version x\.y\.z$/],
    ['an upper-case commit', (c) => { c.example.source.commit = 'D4F1EBE72E8314C3A0C6135BB82F623C650F7218'; }, /example: commit "D4F1EBE72E8314C3A0C6135BB82F623C650F7218" is not 40 lowercase hex characters/],
    ['a short commit', (c) => { c.example.source.commit = 'd4f1ebe72e83'; }, /example: commit "d4f1ebe72e83" is not 40 lowercase hex characters/],
    ['a version and a commit on one source', (c) => { c.example.source.constraint = '1.0.0'; }, /example: constraint "1\.0\.0" and commit "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" both pin this source/],
    ['a commit on a release source', (c) => { c.archon.source.commit = 'b8d01782fac602231a95685dabf42cc0edb0f1c1'; }, /archon: commit "b8d01782fac602231a95685dabf42cc0edb0f1c1" is for a git source/],
    ['a range on a disabled component', (c) => { c.example.source.constraint = '1'; delete c.example.source.commit; }, /example: constraint "1" is not one exact version/],
  ];
  for (const [label, edit, pattern] of cases) {
    const components = structuredClone(shipped.components);
    components.example = structuredClone(examplePin);
    edit(components);
    assert.throws(() => checkShippedPins(SHIPPED, components), pattern, label);
  }
});

test('hb:default resolves through only the shipped hornbook.json profile', () => {
  const dir = project('default-profile', {}, { extends: 'hb:default' });
  const manifest = loadManifest(dir);
  const folder = path.dirname(SHIPPED);
  assert.ok(fs.existsSync(path.join(folder, 'hornbook.json')), 'shipped hornbook.json is missing');
  assert.equal(fs.existsSync(path.join(folder, 'harness.json')), false, 'legacy profile still ships');
  const profile = readJson(path.join(folder, 'hornbook.json'));
  for (const id of OUTSIDE) assert.deepEqual(manifest.components[id], profile.components[id], id);
});

test('a project keeps a range in its own harness.json, while validate refuses a malformed commit in any manifest', () => {
  const ranged = project('ranged', { archon: { source: { type: 'github-release', repo: 'coleam00/Archon', constraint: '0.13' } } }, { extends: 'hb:default' });
  assert.equal(loadManifest(ranged).components.archon.source.constraint, '0.13');
  const rangedOwn = project('ranged-own', { up: { kind: 'skills', source: { type: 'git', repo: 'a/b', constraint: '1' } } });
  assert.doesNotThrow(() => loadManifest(rangedOwn));
  const manifest = (source, kind = 'skills', extra = {}) => ({ name: 'p', version: '1.0.0', components: { up: { kind, source, ...extra } } });
  assert.throws(() => validate(manifest({ type: 'git', repo: 'a/b', commit: 'ABC' })), /up: commit "ABC" is not 40 lowercase hex characters/);
  assert.throws(() => validate(manifest({ type: 'git', repo: 'a/b', commit: 'b'.repeat(40), constraint: '1' })), /up: constraint and commit both pin one source/);
  assert.throws(() => validate(manifest({ type: 'local', path: 'x', commit: 'b'.repeat(40) })), /up: commit is for a git source/);
  assert.throws(() => validate(manifest({ type: 'github-release', repo: 'a/b', constraint: '1.0.0', commit: 'b'.repeat(40) }, 'tool', { assets: {} })), /up: commit is for a git source/);
});

test('each shipped pin equals the release or commit locked in the project lock', () => {
  const profile = readJson(SHIPPED).components;
  const lock = readJson(SHIPPED_LOCK).components;
  for (const id of OUTSIDE) assert.deepEqual(lock[id].source, profile[id].source, id);
  for (const id of ['archon', 'rtk', 'ponytail', 'egm', 'pi']) assert.equal(lock[id].version, profile[id].source.constraint, id);
  assert.equal(profile.shunt, undefined);
});

test('an exact git source and an exact tool resolve to the pinned version and stay there under refresh', async () => {
  const git = gitUp(base, { constraint: '1.0.0' });
  const first = await resolveComponent('up', git);
  assert.equal(first.version, '1.0.0');
  assert.equal(first.commit, sh(base, 'rev-parse', 'v1.0.0'));
  assert.deepEqual(await resolveComponent('up', git, first, true), first);
  releaseSums('a'.repeat(64));
  try {
    const t = tool(base, '1.0.0');
    const locked = await resolveComponent('tool', t);
    assert.equal(locked.version, '1.0.0');
    assert.deepEqual(await resolveComponent('tool', t, locked, true), locked);
  } finally { globalThis.fetch = originalFetch; }
});

test('a moved tag is refused on refresh and leaves the lock bytes alone; a changed asset hash is refused the same way', async () => {
  const up = fork('moved-lib');
  const dir = project('moved-lib', { up: gitUp(up, { constraint: '1.0.0' }) });
  const lockFile = path.join(dir, 'harness.lock.json');
  await lockProject(dir);
  const lockBytes = fs.readFileSync(lockFile, 'utf8');
  const locked = lockOf(dir).up.commit;
  const moved = sh(up, 'rev-parse', 'v1.1.0');
  sh(up, 'tag', '-f', 'v1.0.0', 'v1.1.0');
  await assert.rejects(lockProject(dir, { refresh: true }), (err) => err.message.includes(`up 1.0.0: tag v1.0.0 moved from ${locked} to ${moved}`));
  assert.equal(fs.readFileSync(lockFile, 'utf8'), lockBytes);
  await lockProject(dir);
  assert.equal(lockOf(dir).up.commit, locked);

  const sumDir = project('sum-lib', { tool: tool(fork('sum-lib'), '1.0.0') });
  releaseSums('a'.repeat(64));
  try {
    await lockProject(sumDir);
    const toolBytes = fs.readFileSync(path.join(sumDir, 'harness.lock.json'), 'utf8');
    releaseSums('b'.repeat(64));
    await assert.rejects(lockProject(sumDir, { refresh: true }), (err) => err.message.includes(`tool 1.0.0: tool.tar.gz sha256 is ${'b'.repeat(64)} in the release and ${'a'.repeat(64)} in the lock`));
    assert.equal(fs.readFileSync(path.join(sumDir, 'harness.lock.json'), 'utf8'), toolBytes);
  } finally { globalThis.fetch = originalFetch; }
});

const transient = [408, 429, 500, 502, 503, 504];

test('checksum downloads retry transient statuses, network and body-read failures and timeouts, then use the retried checksums', async () => {
  const upstream = fork('retry-transient');
  releaseSums('a'.repeat(64));
  try {
    const locked = await resolveComponent('tool', tool(upstream, '1.0.0'));
    const cases = [
      ...transient.map((status) => [`HTTP ${status}`, [status, 200], [200]]),
      ['a network failure', [new TypeError('fetch failed'), 200], [200]],
      ['a body-read failure', ['body-error', 200], [200]],
      ['a stalled request', ['stall', 200], [5000, 200]],
      ['a stalled body', ['stall-body', 200], [5000, 200]],
    ];
    for (const [label, steps, delays] of cases) {
      const calls = checksumService(steps);
      const clock = fakeClock();
      try {
        const refreshed = await clock.run(() => resolveComponent('tool', tool(upstream, '1.0.0'), locked, true));
        assert.deepEqual(refreshed, locked, label);
        // The success after the retry is used, so a 504 followed by a release resolves that release.
        assert.equal(refreshed.assets['linux-x64'].sha256, 'a'.repeat(64), label);
        assert.equal(calls.length, 2, label);
        assert.deepEqual(clock.fired(), delays, label);
      } finally { clock.restore(); }
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('checksum retries stop after three attempts, wait 200 ms and then 400 ms, ignore Retry-After and name the component', async () => {
  const upstream = fork('retry-exhausted');
  const calls = checksumService([503]);
  const clock = fakeClock();
  try {
    await assert.rejects(
      clock.run(() => resolveComponent('tool', tool(upstream, '1.0.0'))),
      (err) => err.message.includes(`tool: ${upstream}/releases/download/v1.0.0/checksums.txt: checksum download failed after 3 attempts: HTTP 503`),
    );
    assert.equal(calls.length, 3);
    assert.deepEqual(clock.fired(), [200, 400]);
    // One 5-second abort per attempt, each cleared when its attempt ends.
    assert.equal(clock.timers.filter((t) => t.ms === 5000).length, 3);
    assert.ok(clock.timers.filter((t) => t.ms === 5000).every((t) => t.cleared));
  } finally { clock.restore(); globalThis.fetch = originalFetch; }
});

test('a non-transient checksum HTTP error fails at once and names the component', async () => {
  const upstream = fork('retry-permanent');
  try {
    for (const status of [400, 403, 404]) {
      const calls = checksumService([status, 200]);
      const clock = fakeClock();
      try {
        await assert.rejects(
          clock.run(() => resolveComponent('tool', tool(upstream, '1.0.0'))),
          (err) => err.message.includes(`tool: ${upstream}/releases/download/v1.0.0/checksums.txt: HTTP ${status}`),
        );
        assert.equal(calls.length, 1, `HTTP ${status}`);
        assert.deepEqual(clock.fired(), [], `HTTP ${status}`);
      } finally { clock.restore(); }
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('an exhausted checksum retry fails the upgrade and leaves the manifest, lock and active release unchanged', async () => {
  const upstream = fork('retry-upgrade');
  const dir = project('retry-upgrade', { tool: tool(upstream, '1.0.0') });
  releaseSums('a'.repeat(64));
  await lockProject(dir);
  fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
  const activeFile = path.join(dir, '.harness/active.json');
  writeJson(activeFile, { release: 'fixture-0.9.0', content: 'f'.repeat(64) });
  const before = [...bytes(dir), fs.readFileSync(activeFile, 'utf8')];
  const calls = checksumService([504]);
  const clock = fakeClock();
  try {
    await assert.rejects(
      clock.run(() => upgrade(dir, { bump: 'patch', validate: () => ({ ok: true, results: [] }) })),
      (err) => err.message.includes('tool:') && err.message.includes('checksum download failed after 3 attempts: HTTP 504'),
    );
    assert.equal(calls.length, 3);
    assert.deepEqual(clock.fired(), [200, 400]);
  } finally { clock.restore(); globalThis.fetch = originalFetch; }
  assert.deepEqual([...bytes(dir), fs.readFileSync(activeFile, 'utf8')], before);
});

test('an intentional pin change resolves the new release and writes the lock; a range made exact checks the locked release', async () => {
  const dir = project('change', { up: gitUp(fork('change'), { constraint: '1.0.0' }) });
  await lockProject(dir);
  editHarness(dir, (m) => { m.components.up.source.constraint = '1.1.0'; });
  const { diff } = await lockProject(dir, { refresh: true });
  assert.deepEqual(diff, ['~ up 1.0.0 -> 1.1.0']);
  assert.equal(lockOf(dir).up.version, '1.1.0');

  const kept = project('range-to-exact', { up: gitUp(fork('range-to-exact'), { constraint: '1' }) });
  await lockProject(kept);
  assert.equal(lockOf(kept).up.version, '1.1.0');
  editHarness(kept, (m) => { m.components.up.source.constraint = '1.1.0'; });
  await lockProject(kept);
  assert.equal(lockOf(kept).up.source.constraint, '1.1.0');

  const moved = fork('range-moved');
  const movedDir = project('range-moved', { up: gitUp(moved, { constraint: '1' }) });
  await lockProject(movedDir);
  sh(moved, 'tag', '-f', 'v1.1.0', 'v1.0.0');
  editHarness(movedDir, (m) => { m.components.up.source.constraint = '1.1.0'; });
  await assert.rejects(lockProject(movedDir), /up 1\.1\.0: tag v1\.1\.0 moved/);
});

test('a commit pin resolves to its commit, records 12 characters, and stays put when the upstream branch moves', async () => {
  const up = fork('commit-lib');
  const pinned = sh(up, 'rev-parse', 'HEAD~1');
  const c = gitUp(up, { commit: pinned });
  const first = await resolveComponent('up', c);
  assert.equal(first.commit, pinned);
  assert.equal(first.version, pinned.slice(0, 12));
  assert.equal(first.tag, null);
  commit(up, 'four', null);
  assert.notEqual(sh(up, 'rev-parse', 'HEAD'), pinned);
  assert.deepEqual(await resolveComponent('up', c, first, true), first);
  assert.deepEqual(await resolveComponent('up', c, first), first);
});

const refusals = [
  ['a range', (p) => { p.components.archon.source.constraint = '0.13'; }, /archon: constraint "0\.13" is not one exact version/],
  ['a missing pin', (p) => { delete p.components.example.source.commit; }, /example: has no pin/],
  ['a malformed commit', (p) => { p.components.example.source.commit = 'D4F1EBE72E8314C3A0C6135BB82F623C650F7218'; }, /example: commit "D4F1EBE72E8314C3A0C6135BB82F623C650F7218" is not 40 lowercase hex characters/],
  ['a version and a commit', (p) => { p.components.example.source.constraint = '1.0.0'; }, /example: constraint "1\.0\.0" and commit .* both pin this source/],
  ['a commit on a release', (p) => { p.components.archon.source.commit = 'b8d01782fac602231a95685dabf42cc0edb0f1c1'; }, /archon: commit "b8d01782fac602231a95685dabf42cc0edb0f1c1" is for a git source/],
];

test('hb build, build --bump, update and upgrade refuse each bad shipped pin, name it, and change no file', () => {
  refusals.forEach(([label, edit, pattern], i) => {
    const copy = builderCopy(`refuse-${i}`, (profile) => {
      profile.components.example = structuredClone(examplePin);
      edit(profile);
    });
    const dir = project(`refuse-${i}`, {}, { extends: 'hb:default' });
    writeFile(path.join(dir, 'harness.lock.json'), 'sentinel\n');
    const before = bytes(dir);
    for (const args of [['build'], ['build', '--bump', 'patch'], ['update'], ['upgrade']]) {
      const r = run(copy, dir, args);
      assert.notEqual(r.status, 0, `${args.join(' ')} with ${label}`);
      assert.match(r.stderr, pattern, `${args.join(' ')} with ${label}`);
      assert.deepEqual(bytes(dir), before, `${args.join(' ')} with ${label} changed a file`);
    }
  });
});

test('a range in a project harness.json builds through the command line, and the lock records the version it picked', () => {
  const copy = builderCopy('local-range', localOnly);
  const dir = project('local-range', { up: gitUp(fork('local-range'), { constraint: '1' }) }, { extends: 'hb:default' });
  const r = run(copy, dir, ['build']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lockOf(dir).up.version, '1.1.0');
});

test('an exact pin stays at its version under update and upgrade when a newer release exists', () => {
  const copy = builderCopy('local-exact', localOnly);
  const dir = project('local-exact', { up: gitUp(fork('local-exact'), { constraint: '1.0.0' }) }, { extends: 'hb:default' });
  assert.equal(run(copy, dir, ['build']).status, 0);
  assert.equal(lockOf(dir).up.version, '1.0.0');
  const update = run(copy, dir, ['update']);
  assert.equal(update.status, 0, update.stderr);
  assert.deepEqual(JSON.parse(update.stdout).changes, []);
  // The real validator needs an installed Archon, which this fixture lacks, so the copy's upgrade runs with a passing validator.
  const up = spawnSync(process.execPath, ['--input-type=module', '-e', UPGRADE_SCRIPT, pathToFileURL(path.join(copy, 'src/upgrade.mjs')).href, dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(up.status, 0, up.stderr);
  const result = JSON.parse(up.stdout);
  assert.match(result.release, /-1\.1\.0$/);
  assert.equal(result.activated, false);
  assert.equal(result.failed, undefined, 'the success path returns no failed checks');
  assert.deepEqual(result.lockDiff, []);
  assert.match(result.message, /is installed but not active/);
  assert.equal(lockOf(dir).up.version, '1.0.0');
});

test('a moved release is refused by update and upgrade, and a build without refresh keeps the locked commit', () => {
  const copy = builderCopy('local-moved', localOnly);
  const up = fork('local-moved');
  const dir = project('local-moved', { up: gitUp(up, { constraint: '1.0.0' }) }, { extends: 'hb:default' });
  assert.equal(run(copy, dir, ['build']).status, 0);
  const locked = lockOf(dir).up.commit;
  const moved = sh(up, 'rev-parse', 'v1.1.0');
  sh(up, 'tag', '-f', 'v1.0.0', 'v1.1.0');
  const before = bytes(dir);
  for (const cmd of ['update', 'upgrade']) {
    const r = run(copy, dir, [cmd]);
    assert.notEqual(r.status, 0, cmd);
    assert.match(r.stderr, new RegExp(`up 1\\.0\\.0: tag v1\\.0\\.0 moved from ${locked} to ${moved}`), cmd);
    assert.deepEqual(bytes(dir), before, `${cmd} changed a file`);
  }
  assert.equal(run(copy, dir, ['build']).status, 0);
  assert.equal(lockOf(dir).up.commit, locked);
});

test('a commit pin keeps its commit under update, and an edit to another commit is taken and recorded', () => {
  const copy = builderCopy('local-commit', localOnly);
  const up = fork('local-commit');
  const first = sh(up, 'rev-parse', 'HEAD~2');
  const second = sh(up, 'rev-parse', 'HEAD~1');
  const dir = project('local-commit', { up: gitUp(up, { commit: first }) }, { extends: 'hb:default' });
  assert.equal(run(copy, dir, ['build']).status, 0);
  assert.equal(lockOf(dir).up.commit, first);
  const kept = run(copy, dir, ['update']);
  assert.equal(kept.status, 0, kept.stderr);
  assert.deepEqual(JSON.parse(kept.stdout).changes, []);
  editHarness(dir, (m) => { m.components.up.source.commit = second; });
  const changed = run(copy, dir, ['update']);
  assert.equal(changed.status, 0, changed.stderr);
  assert.deepEqual(JSON.parse(changed.stdout).changes, [`~ up ${first.slice(0, 12)} -> ${second.slice(0, 12)}`]);
  assert.equal(lockOf(dir).up.commit, second);
});

test('the guide, the README and the coordinator rules describe exact pins, the upgrade order, and the task rule', () => {
  const doc = (f) => fs.readFileSync(path.join(repoRoot, f), 'utf8');
  const guide = guideText();
  assert.match(guide, /^### Keeping the harness up to date$/m);
  assert.match(guide, /a full `commit`/);
  assert.match(guide, /40 lowercase hex characters/);
  assert.match(guide, /refuses a moved release/);
  assert.match(guide, /still moves within that range/);
  assert.match(guide, /first 12 characters/);
  assert.match(guide, /checksum file even when its pin has not changed/);
  assert.match(guide, /at most three attempts in total, after 200 ms and then 400 ms/);
  assert.match(guide, /A sustained outage still blocks a full refresh/);
  const order = ['^1\\. \\*\\*Change the pin\\.\\*\\*', '^2\\. \\*\\*Read the new release\'s notes\\*\\*', '^3\\. \\*\\*Check and activate\\.\\*\\*', '^4\\. \\*\\*Run the project\'s checks\\*\\*'];
  let at = 0;
  for (const line of order) {
    const found = guide.slice(at).search(new RegExp(line, 'm'));
    assert.ok(found >= 0, `guide upgrade order is missing ${line}`);
    at += found + 1;
  }
  const commands = ['node bin/hb.mjs build --bump patch', 'node bin/hb.mjs install "<candidate-path>" --no-activate', 'node bin/hb.mjs activate <release>', 'node bin/hb.mjs sync', 'node bin/hb.mjs doctor', 'node bin/hb.mjs validate "<candidate-path>"'];
  let pos = guide.indexOf('Upgrading one outside component on purpose');
  assert.ok(pos >= 0, 'guide tool upgrade section is missing');
  const end = guide.indexOf('\n4. **Run the project', pos);
  assert.ok(end > pos, 'guide tool upgrade section has no end');
  assert.match(guide.slice(pos, end), /Use the build’s printed `dir` for `<candidate-path>` and `release` for `<release>`/);
  for (const c of commands) {
    const found = guide.indexOf(c, pos);
    assert.ok(found > pos && found < end, `guide tool order is missing ${c} after the previous step`);
    pos = found + 1;
  }
  assert.match(guide, /Why `hb sync` and not `hb tools`/);
  assert.match(guide, /DH-147/);
  const readme = doc('docs/readme-reference.md');
  assert.match(readme, /"constraint":"5\.4\.0"/);
  assert.match(readme, /hb install \.hornbook\/build\/my-project-0\.2\.1 --no-activate/);
  assert.match(readme, /guide\/updating\.md#keeping-the-harness-up-to-date/);
  assert.match(readme, /a moved release is refused/);
  assert.match(readme, /a range in your own `hornbook\.json` still moves within that range/);
  assert.match(readme, /checksum file on every refresh, even when its pin is unchanged/);
  assert.match(readme, /at most three attempts in total, after 200 ms and then 400 ms/);
  assert.match(readme, /A sustained outage still blocks a full refresh/);
  const rules = doc('docs/coordinator-rules.md');
  assert.match(rules, /goes through a task, tracked by DH-151/);
  assert.match(rules, /an exact pin whose release has moved is refused rather than taken/);
});

test('locked upgrade reuses a cached pin and refuses missing or changed pins and component arguments', async (t) => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const upstream = fork('locked');
  const host = process.platform + '-' + process.arch;
  const exe = process.platform === 'win32' ? 'archon.exe' : 'archon';
  const dir = project('locked', (dir) => {
    const policy = path.join(dir, 'policy');
    fs.cpSync(path.join(repoRoot, 'components/policy'), policy, { recursive: true });
    return { up: gitUp(upstream, { constraint: '1.0.0' }), archon: { ...tool(upstream, '1.0.0'), assets: { [host]: 'tool.tar.gz' }, bin: { [host]: exe } }, policy: { kind: 'policy', source: { type: 'local', path: policy } } };
  });
  const policy = path.join(dir, 'policy');
  releaseSums('a'.repeat(64));
  await lockProject(dir);
  // The cached Archon answers an empty run list, as an activation beside an installed Archon asks it (DH-663).
  const cached = placeStandIn(path.join(storeDir(), 'tools/archon/1.0.0', exe));
  const shim = path.join(tmp, 'activation.cjs');
  writeFile(shim, `
    const path = require('node:path');
    if (path.relative(process.execPath, ${JSON.stringify(cached)}) === '') {
      const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
      const list = ['workflow', 'runs', '--limit', '100000', '--json'];
      const running = ['workflow', 'runs', '--status', 'running', '--limit', '100000', '--json'];
      const { isDeepStrictEqual } = require('node:util');
      if (!isDeepStrictEqual(args, list) && !isDeepStrictEqual(args, running)) process.exit(1);
      const fs = require('node:fs');
      fs.writeSync(1, '{"runs":[],"total":0}');
      fs.writeFileSync(${JSON.stringify(path.join(tmp, 'answered'))}, '');
      process.exit(0);
    }
  `);
  const previous = process.env.NODE_OPTIONS;
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous;
  });
  process.env.NODE_OPTIONS = requireShim(shim);
  const original = bytes(dir);
  await assert.rejects(upgrade(dir, { locked: true, only: ['up'] }), /cannot be combined/);
  const cli = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), 'upgrade', 'up', '--locked', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /cannot be combined/);
  editHarness(dir, (m) => { m.components.up.source.constraint = '1.1.0'; });
  const changed = bytes(dir);
  await assert.rejects(upgrade(dir, { locked: true }), /stale external lock/);
  assert.deepEqual(bytes(dir), changed);
  fs.writeFileSync(path.join(dir, 'harness.json'), original[0]);
  fs.rmSync(path.join(dir, 'harness.lock.json'));
  await assert.rejects(upgrade(dir, { locked: true }), /missing or stale external lock/);
  assert.equal(fs.existsSync(path.join(dir, 'harness.lock.json')), false);
  fs.writeFileSync(path.join(dir, 'harness.lock.json'), original[1]);
  sh(upstream, 'tag', '-f', 'v1.0.0', 'v1.1.0');
  const result = await upgrade(dir, { locked: true, bump: 'patch' });
  assert.equal(result.activated, true);
  assert.equal(lockOf(dir).up.version, '1.0.0');
  fs.rmSync(upstream, { recursive: true, force: true });
  fs.appendFileSync(path.join(policy, 'policy.md'), '\nA local change.\n');
  const beforeFailure = bytes(dir);
  const failed = await upgrade(dir, { locked: true, bump: 'patch', validate: () => ({ ok: false, results: [{ ok: false }] }) });
  assert.equal(failed.activated, false);
  assert.deepEqual(bytes(dir), beforeFailure);
  const released = await upgrade(dir, { locked: true, bump: 'patch' });
  assert.equal(released.activated, true);
  assert.notEqual(released.release, result.release);
  assert.ok(fs.existsSync(path.join(tmp, 'answered')), 'cached executable answered the activation query');
});

test('locked resolution reuses tool checksums and refuses changed asset names', async () => {
  const upstream = fork('locked-tool');
  const dir = project('locked-tool', { tool: tool(upstream, '1.0.0') });
  releaseSums('a'.repeat(64));
  await lockProject(dir, { refresh: true });
  globalThis.fetch = () => { throw new Error('unexpected checksum fetch'); };
  sh(upstream, 'tag', '-f', 'v1.0.0', 'v1.1.0');
  await lockProject(dir, { locked: true });
  editHarness(dir, (m) => { m.components.tool.assets['linux-x64'] = 'changed.tar.gz'; });
  await assert.rejects(lockProject(dir, { locked: true }), /stale external lock/);
});
