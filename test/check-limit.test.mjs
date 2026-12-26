// DH-166: the limit each check has. checkLimitSeconds is the rule src/manifest.mjs exports; the gate applies the same rule
// when check-limit.json is absent and prints the limit it uses, so both are checked here. No limit is waited for.
// DH-636: full-tier checks of several projects share one bounded number of slots per machine and user, keep a slot until
// the supervised check tree is confirmed stopped, and record the machine load beside each duration.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { endRecordedPid, startTimeOf } from './started-pid.mjs';
import { acquireHeavyCheck as acquireV1 } from './fixtures/heavy-checks-v1.mjs';
import { checkLimitSeconds, loadManifest } from '../src/manifest.mjs';
import { acquireHeavyCheck, groupGone, heavyCheckSettings, identityGone, loadAverage, lockDirectory, processStart, slotName, WAIT_LIMIT_MS, withSlotGuard, ADMITTED_ENV } from '../components/workflows/.shared/heavy-checks.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';

test('checkLimitSeconds: 60 minutes, or 15 times suiteSeconds when that is larger, and an explicit value wins', () => {
  assert.equal(checkLimitSeconds({ testBudget: { suiteSeconds: 240 } }), 3600);
  assert.equal(checkLimitSeconds({ testBudget: { suiteSeconds: 600 } }), 9000);
  assert.equal(checkLimitSeconds({ testBudget: { suiteSeconds: null } }), 3600);
  assert.equal(checkLimitSeconds({ testBudget: { fileSeconds: 60 } }), 3600);
  assert.equal(checkLimitSeconds({ checkLimitSeconds: 120, testBudget: { suiteSeconds: 600 } }), 120);
});

function project(extra) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-check-limit-'));
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'p', version: '1.0.0', extends: 'hb:default', ...extra }));
  return dir;
}

test('loadManifest: refuses a checkLimitSeconds that is not a positive number, and names it', () => {
  for (const v of [0, -1, '60', null]) {
    assert.throws(() => loadManifest(project({ checkLimitSeconds: v })), { message: 'harness.json: checkLimitSeconds must be a positive number of seconds' }, JSON.stringify(v));
  }
});

test('loadManifest: a checkLimitSeconds that is a positive number is the limit; without it the default rule applies', () => {
  assert.equal(checkLimitSeconds(loadManifest(project({ checkLimitSeconds: 120 }))), 120);
  assert.equal(checkLimitSeconds(loadManifest(project({}))), 3600);
});

// The gate prints the limit it applies. Without check-limit.json it applies the same rule to suiteSeconds. A limit longer
// than setTimeout's maximum is re-armed to its deadline: a single timer that long would fire at once, and the check
// would be ended; here a passing check runs to its end.
test('gate: prints the rule when check-limit.json is absent, and a limit above the timer maximum does not end a passing check', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-gate-limit-'));
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
  fs.mkdirSync(out);
  const write = (name, data) => fs.writeFileSync(path.join(repo, SHARED, name), JSON.stringify(data));
  write('checks.json', { ok: `"${process.execPath}" -e 0` });
  const gate = () => spawnSync(process.execPath, [GATE, 'checks', out], { cwd: repo, encoding: 'utf8', windowsHide: true });

  write('test-budget.json', { suiteSeconds: 240 });
  let res = gate();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^check limit 3600 s$/m);

  write('test-budget.json', { suiteSeconds: 600 });
  res = gate();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^check limit 9000 s$/m);

  write('check-limit.json', { seconds: 2147484 });
  res = gate();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^check limit 2147484 s$/m);
  assert.doesNotMatch(res.stderr, /TimeoutOverflowWarning/);
});

// DH-636 fixtures. Each test uses its own temporary hb home, so slot coordination never meets another test's state.
// A check's start and end are appended to a log as wall-clock milliseconds, which compare across processes.
function heavyHome(name) {
  return fs.mkdtempSync(path.join(TEST_TMP, `hb-heavy-home-${name}-`));
}

function gateProject(name) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `hb-heavy-${name}-`));
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
  fs.mkdirSync(out);
  const write = (file, data) => fs.writeFileSync(path.join(repo, SHARED, file), JSON.stringify(data));
  return { dir, repo, out, write };
}

// A release keeps its slot when it cannot confirm the stopped check tree within 5 s (STOP_WAIT_MS), which a busy machine
// can exceed, so a test that asserts the slot is gone after a normal check would fail by load. The wait ends as soon as
// the tree stops, so every launch gets a wait far above that; a test that expects a release to give up passes its own
// short value in `extra`, which wins.
function heavyEnv(home, run, extra = {}) {
  return { ...process.env, HB_HOME: home, WORKFLOW_ID: run, HB_HEAVY_CHECKS: '1', HB_TEST_HEAVY_CHECK_WAIT_MS: '20000', HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '60000', ...extra };
}

const withNode = (name) => `"${process.execPath}" "${name}"`;

// With `until`, the script ends as soon as that file exists, not before `min` and after `ms` at the latest: a check that
// must still be running when another gate starts or waits cannot rely on a fixed duration on a loaded machine.
function timingScript(repo, file, ms, until = null, min = 0) {
  const name = `timing-${path.basename(file)}.mjs`;
  fs.writeFileSync(path.join(repo, name), [
    `import fs from 'node:fs';`,
    `const file = ${JSON.stringify(file)};`,
    `fs.appendFileSync(file, 'start ' + Date.now() + '\\n');`,
    `const until = ${JSON.stringify(until)};`,
    `const deadline = Date.now() + ${ms};`,
    `if (until) { await new Promise((resolve) => setTimeout(resolve, ${min})); while (!fs.existsSync(until) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25)); }`,
    `else await new Promise((resolve) => setTimeout(resolve, ${ms}));`,
    `fs.appendFileSync(file, 'end ' + Date.now() + '\\n');`,
  ].join('\n'));
  return withNode(name);
}

function stoppableScript(repo, file) {
  fs.writeFileSync(path.join(repo, 'stoppable.mjs'), [
    `import fs from 'node:fs';`,
    `const file = ${JSON.stringify(file)};`,
    `const mark = (kind) => fs.appendFileSync(file, kind + ' ' + Date.now() + '\\n');`,
    // The mark means the check is ready to record a stop, so the handlers exist before it is written: a test that
    // signals the moment it sees "started" must not race the handler registration.
    `process.on('SIGTERM', () => { mark('stopped'); process.exit(0); });`,
    `process.on('SIGINT', () => { mark('stopped'); process.exit(0); });`,
    `mark('started');`,
    `setInterval(() => {}, 1000);`,
  ].join('\n'));
  return withNode('stoppable.mjs');
}

function marks(file) {
  const text = fs.readFileSync(file, 'utf8');
  const pick = (kind) => { const m = new RegExp(`^${kind} (\\d+)$`, 'm').exec(text); return m ? Number(m[1]) : null; };
  return { start: pick('start'), end: pick('end'), started: pick('started'), stopped: pick('stopped'), text };
}

const gateArgs = (out, step) => [GATE, 'checks', out, ...(step ? [step] : [])];

function runGate(repo, out, env, step) {
  return spawnSync(process.execPath, gateArgs(out, step), { cwd: repo, encoding: 'utf8', env, windowsHide: true, timeout: 120000 });
}

function startGate(repo, out, env, step = null) {
  return launch(repo, env, gateArgs(out, step));
}

function launch(repo, env, args) {
  const child = spawn(process.execPath, args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  let failure;
  const done = new Promise((resolve) => {
    child.once('error', (error) => { failure = error.message; });
    child.once('close', (status, signal) => {
      failure ??= `exit ${signal ?? status}`;
      resolve({ status, signal, stdout, stderr });
    });
  });
  // output() is what the gate has written so far, for a test that acts on a line before the gate ends.
  return { child, done, failure: () => failure, output: () => ({ stdout, stderr }) };
}

function stop(child) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }

async function waitFor(check, label, ms = 60000, launch) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (launch?.failure()) throw new Error(`waiting for ${label}: ${launch.failure()}\n${launch.output().stderr.slice(0, 4096)}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const evidence = (out) => JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8'));
const lockDir = (home) => lockDirectory({ HB_HOME: home });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
// The process group Linux reports for a pid; null when it is gone.
function pgid(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[2]);
  } catch { return null; }
}

test('heavy check settings: default, machine.json, the override, invalid values, and zero disables the limit', async () => {
  const home = heavyHome('settings');
  const machine = path.join(home, '.hornbook/machine.json');
  let settings = heavyCheckSettings({ HB_HOME: home });
  assert.deepEqual([settings.limit, settings.source, settings.notes], [2, 'default', []]);
  fs.mkdirSync(path.dirname(machine), { recursive: true });
  fs.writeFileSync(machine, JSON.stringify({ heavyChecks: 5 }));
  settings = heavyCheckSettings({ HB_HOME: home });
  assert.deepEqual([settings.limit, settings.source, settings.notes], [5, machine, []]);
  assert.deepEqual(heavyCheckSettings({ HB_HOME: home, HB_HEAVY_CHECKS: '3' }).limit, 3);
  assert.deepEqual(heavyCheckSettings({ HB_HOME: home, HB_HEAVY_CHECKS: '0' }).limit, 0);
  for (const bad of ['two', '-1', '1.5']) {
    settings = heavyCheckSettings({ HB_HOME: home, HB_HEAVY_CHECKS: bad });
    assert.deepEqual([settings.limit, settings.source], [5, machine], bad);
    assert.match(settings.notes[0], /HB_HEAVY_CHECKS .* is not a non-negative integer/);
  }
  fs.writeFileSync(machine, JSON.stringify({ heavyChecks: 0 }));
  settings = heavyCheckSettings({ HB_HOME: home });
  assert.deepEqual([settings.limit, settings.source], [2, 'default']);
  assert.match(settings.notes[0], /heavyChecks must be a positive integer/);
  fs.writeFileSync(machine, '{ not json');
  settings = heavyCheckSettings({ HB_HOME: home });
  assert.deepEqual([settings.limit, settings.source], [2, 'default']);
  assert.match(settings.notes[0], /is unreadable .* using 2/);
  // Zero disables the limit: admission returns at once and creates no storage at all.
  const off = heavyHome('off');
  const holder = await acquireHeavyCheck({ project: '/work/p', run: 'r', env: { HB_HOME: off, HB_HEAVY_CHECKS: '0' }, log: () => {} });
  assert.deepEqual([holder.slot, holder.fallback], [null, false]);
  assert.equal(fs.existsSync(path.join(off, '.hornbook')), false);
  assert.equal(fs.existsSync(path.join(off, '.dev-harness')), false);
  assert.equal(holder.releaseSync(), true);
});

test('the two copies are byte-identical, a reused PID is told apart, and the load is sampled', () => {
  const gateCopy = fs.readFileSync(path.join(root, 'components/workflows/.shared/heavy-checks.mjs'), 'utf8');
  const hostCopy = fs.readFileSync(path.join(root, 'components/backlog/lib/heavy-checks.mjs'), 'utf8');
  assert.equal(gateCopy, hostCopy);
  const start = processStart(process.pid);
  if (process.platform === 'linux' || process.platform === 'darwin') {
    assert.ok(Number.isFinite(start));
    assert.equal(identityGone({ pid: process.pid, start }), false);
    assert.equal(identityGone({ pid: process.pid, start: start + 1 }), true);
  } else {
    assert.equal(start, null);
    assert.equal(identityGone({ pid: process.pid, start: null }), false);
  }
  const load = loadAverage();
  assert.ok(load === null || Number.isFinite(load));
  // The interval between the waiting reports; a waiter never runs without a slot at the bound (DH-1241).
  assert.equal(WAIT_LIMIT_MS, 30 * 60 * 1000);
  assert.equal(ADMITTED_ENV, 'HB_HEAVY_ADMITTED');
});

test('two projects sharing an hb home take one full-tier slot each, and both record duration and load', async () => {
  const home = heavyHome('shared');
  const a = gateProject('shared-a');
  const b = gateProject('shared-b');
  // The first check lasts at least a second and until the second gate has reported that it waits, 15 s at most (less
  // than the 20 s after which a waiter runs without a slot), so the wait does not depend on how fast that gate starts.
  const waiting = path.join(a.dir, 'second-gate-waits');
  a.write('checks.json', { slow: timingScript(a.repo, path.join(a.repo, 'a.log'), 15000, waiting, 1000) });
  b.write('checks.json', { quick: timingScript(b.repo, path.join(b.repo, 'b.log'), 0) });
  const ga = startGate(a.repo, a.out, heavyEnv(home, 'run-a'), 'verify');
  try {
    await waitFor(() => fs.existsSync(path.join(a.repo, 'a.log')), 'the first check to start');
    const gb = startGate(b.repo, b.out, heavyEnv(home, 'run-b'), 'stop');
    try {
      await waitFor(() => gb.output().stderr.includes('waiting for a slot'), 'the second gate to wait for a slot');
      fs.writeFileSync(waiting, '');
      const [ra, rb] = await Promise.all([ga.done, gb.done]);
      assert.equal(ra.status, 0, ra.stderr);
      assert.equal(rb.status, 0, rb.stderr);
      const first = marks(path.join(a.repo, 'a.log'));
      const second = marks(path.join(b.repo, 'b.log'));
      assert.ok(second.start >= first.end, `the second check started at ${second.start}, before the first ended at ${first.end}`);
      assert.match(rb.stderr, /heavy checks: waiting for a slot; held by .* \(run run-a\); waiting until a slot is free/);
      assert.match(rb.stderr, /heavy checks: slot 1 admitted after \d+\.\d s/);
      assert.doesNotMatch(rb.stderr, /still waiting/);
      const ea = evidence(a.out)[0];
      const eb = evidence(b.out)[0];
      assert.deepEqual([ea.name, ea.step, ea.exitCode, eb.name, eb.step, eb.exitCode], ['slow', 'verify', 0, 'quick', 'stop', 0]);
      assert.ok(Number.isInteger(ea.durationMs) && ea.durationMs >= 900, JSON.stringify(ea));
      assert.ok(Number.isInteger(eb.durationMs) && eb.durationMs >= 0, JSON.stringify(eb));
      for (const e of [ea, eb]) assert.ok(e.loadAverage === null || Number.isFinite(e.loadAverage), JSON.stringify(e));
      if (process.platform === 'linux') assert.ok(Number.isFinite(ea.loadAverage));
      assert.deepEqual(fs.readdirSync(lockDir(home)), [], `${ra.stderr}\n---\n${rb.stderr}`);
    } finally { stop(gb.child); }
  } finally { fs.writeFileSync(waiting, ''); stop(ga.child); }
});

test("each contender applies its own effective setting: a second slot does not wait behind another project's limit of one", async () => {
  const home = heavyHome('effective');
  const a = gateProject('effective-a');
  const b = gateProject('effective-b');
  // The first check lasts until the second has started, 10 s at most: shorter than the 20 s after which a waiter runs
  // without a slot, so a second check that wrongly waited would still start after the first ended.
  a.write('checks.json', { slow: timingScript(a.repo, path.join(a.repo, 'a.log'), 10000, path.join(b.repo, 'b.log')) });
  b.write('checks.json', { quick: timingScript(b.repo, path.join(b.repo, 'b.log'), 0) });
  const ga = startGate(a.repo, a.out, heavyEnv(home, 'run-a', { HB_HEAVY_CHECKS: '1' }));
  try {
    await waitFor(() => fs.existsSync(path.join(a.repo, 'a.log')), 'the first check to start');
    // Limit 3: a long check leaves the top slot for short checks (DH-1667), so slot 2 is the one it may take.
    const gb = startGate(b.repo, b.out, heavyEnv(home, 'run-b', { HB_HEAVY_CHECKS: '3' }));
    try {
      const [ra, rb] = await Promise.all([ga.done, gb.done]);
      assert.equal(ra.status, 0, ra.stderr);
      assert.equal(rb.status, 0, rb.stderr);
      assert.doesNotMatch(rb.stderr, /waiting for a slot/);
      const first = marks(path.join(a.repo, 'a.log'));
      const second = marks(path.join(b.repo, 'b.log'));
      assert.ok(second.start <= first.end, `the second check started at ${second.start}, not alongside the first (ends ${first.end})`);
      assert.deepEqual(fs.readdirSync(lockDir(home)), [], `${ra.stderr}\n---\n${rb.stderr}`);
    } finally { stop(gb.child); }
  } finally { stop(ga.child); }
});

test('a live holder keeps its slot, a reused PID is reclaimed, and an incomplete or unverifiable lock stays in place', async () => {
  const home = heavyHome('identity');
  const p = gateProject('identity');
  p.write('checks.json', { ok: withNode('ok.mjs') });
  const ran = path.join(p.repo, 'ran.log');
  fs.writeFileSync(path.join(p.repo, 'ok.mjs'), `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(ran)}, '');\n`);
  const helper = launch(p.repo, heavyEnv(home, 'helper'), ['-e', "console.log('ready'); setInterval(() => {}, 1000)"]);
  try {
    await waitFor(() => helper.output().stdout.includes('ready'), 'helper readiness', undefined, helper);
    const start = process.platform === 'win32' ? processStart(helper.child.pid)
      : await waitFor(() => processStart(helper.child.pid), 'the helper process to appear', undefined, helper);
    if (process.platform === 'win32') assert.equal(start, null);
    const lockFile = path.join(lockDir(home), slotName(1));
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    const held = { version: 1, slot: 1, pid: helper.child.pid, start, project: '/work/other', run: 'other-run', at: new Date().toISOString() };
    fs.writeFileSync(lockFile, JSON.stringify(held));
    // A live holder is waited for: the waiter reports again at each interval and never runs without a slot (DH-1241); its
    // check starts only once the holder releases the slot.
    const waiter = startGate(p.repo, p.out, heavyEnv(home, 'run-gate', { HB_TEST_HEAVY_CHECK_WAIT_MS: '400' }));
    try {
      await waitFor(() => (waiter.output().stderr.match(/still waiting after \d+ ms; held by \/work\/other \(run other-run\); waiting until a slot is free/g) ?? []).length >= 2, 'two waiting reports', undefined, waiter);
      assert.match(waiter.output().stderr, /heavy checks: waiting for a slot; held by \/work\/other \(run other-run\); waiting until a slot is free/);
      assert.match(waiter.output().stderr, /still waiting after 400 ms; held by .*; waiting until a slot is free/);
      assert.match(waiter.output().stderr, /still waiting after 800 ms/);
      assert.doesNotMatch(waiter.output().stderr, /running without a slot/);
      assert.equal(fs.existsSync(ran), false, 'the check did not run beside the live holder');
      assert.deepEqual(JSON.parse(fs.readFileSync(lockFile, 'utf8')), held);
      fs.rmSync(lockFile);
      const done = await waiter.done;
      assert.equal(done.status, 0, done.stderr);
      assert.ok(fs.existsSync(ran), 'the check ran once the holder released the slot');
      assert.match(done.stderr, /heavy checks: slot 1 admitted after/);
    } finally { stop(waiter.child); await waiter.done; }
    let res;
    if (process.platform === 'linux' || process.platform === 'darwin') {
      // The same PID with another start time is a different process: the original holder is gone.
      fs.writeFileSync(lockFile, JSON.stringify({ ...held, start: start + 1 }));
      res = runGate(p.repo, p.out, heavyEnv(home, 'run-gate', { HB_TEST_HEAVY_CHECK_WAIT_MS: '5000' }));
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /heavy checks: reclaimed slot 1 from \/work\/other \(run other-run\)/);
      assert.equal(fs.existsSync(lockFile), false, res.stderr);
    }
    assert.deepEqual(fs.readdirSync(lockDir(home)), [], res?.stderr);
    // Incomplete metadata is unverifiable, so it is named and left in place rather than reclaimed.
    const truncated = '{"version":1,"slot":1,';
    fs.writeFileSync(lockFile, truncated);
    res = runGate(p.repo, p.out, heavyEnv(home, 'run-gate', { HB_TEST_HEAVY_CHECK_WAIT_MS: '300' }));
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /held by slot 1 \(unverifiable: incomplete metadata\)/);
    assert.match(res.stderr, /still waiting after 300 ms; held by slot 1 \(unverifiable: incomplete metadata\); running without a slot/);
    assert.equal(fs.readFileSync(lockFile, 'utf8'), truncated);
    // A dead holder without a start time cannot prove PID reuse, so its lock is unverifiable too.
    const dead = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
    await new Promise((resolve) => dead.on('exit', resolve));
    await waitFor(() => { try { process.kill(dead.pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } }, 'the dead helper to be reaped');
    const gone = { version: 1, slot: 1, pid: dead.pid, start: null, project: '/work/gone', run: 'gone-run', at: new Date().toISOString() };
    fs.writeFileSync(lockFile, JSON.stringify(gone));
    res = runGate(p.repo, p.out, heavyEnv(home, 'run-gate', { HB_TEST_HEAVY_CHECK_WAIT_MS: '300' }));
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /held by slot 1 \(unverifiable: no start time to distinguish PID reuse\)/);
    assert.deepEqual(JSON.parse(fs.readFileSync(lockFile, 'utf8')), gone);
  } finally { stop(helper.child); await helper.done; }
});

test('two contenders reclaiming one stale slot never remove each other\'s lock', async () => {
  const home = heavyHome('race');
  const shared = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-heavy-race-log-')), 'shared.log');
  const a = gateProject('race-a');
  const b = gateProject('race-b');
  // Both checks last until this test has seen a reclaim and a wait, 15 s at most: less than the 20 s after which a
  // waiter runs without a slot, so the losing contender is still waiting when the release is written.
  const release = path.join(a.dir, 'release-the-slot');
  a.write('checks.json', { check: timingScript(a.repo, shared, 15000, release) });
  b.write('checks.json', { check: timingScript(b.repo, shared, 15000, release) });
  const dead = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  await new Promise((resolve) => dead.on('exit', resolve));
  await waitFor(() => { try { process.kill(dead.pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } }, 'the dead helper to be reaped');
  const lockFile = path.join(lockDir(home), slotName(1));
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({ version: 1, slot: 1, pid: dead.pid, start: 1, project: '/work/gone', run: 'gone-run', at: new Date().toISOString() }));
  const ga = startGate(a.repo, a.out, heavyEnv(home, 'run-a'));
  const gb = startGate(b.repo, b.out, heavyEnv(home, 'run-b'));
  try {
    // The reclaiming gate is not necessarily the gate that ends up holding the slot, and one gate may print both
    // lines, so the wait looks at the two gates together.
    await waitFor(() => {
      const out = ga.output().stderr + gb.output().stderr;
      return /reclaimed slot 1 from \/work\/gone \(run gone-run\)/.test(out) && out.includes('waiting for a slot');
    }, 'a reclaim and a wait among the two gates');
    fs.writeFileSync(release, '');
    const [ra, rb] = await Promise.all([ga.done, gb.done]);
    assert.equal(ra.status, 0, ra.stderr);
    assert.equal(rb.status, 0, rb.stderr);
    const reclaimed = [ra.stderr, rb.stderr].filter((text) => /reclaimed slot 1 from \/work\/gone \(run gone-run\)/.test(text));
    assert.equal(reclaimed.length, 1, `${ra.stderr}\n---\n${rb.stderr}`);
    assert.match(`${ra.stderr}\n${rb.stderr}`, /waiting for a slot/);
    const events = [...fs.readFileSync(shared, 'utf8').matchAll(/^(start|end) (\d+)$/gm)].map((m) => [m[1], Number(m[2])]);
    assert.deepEqual(events.map(([kind]) => kind), ['start', 'end', 'start', 'end'], JSON.stringify(events));
    assert.ok(events[2][1] >= events[1][1], JSON.stringify(events));
    assert.deepEqual(fs.readdirSync(lockDir(home)), [], `${ra.stderr}\n---\n${rb.stderr}`);
  } finally { fs.writeFileSync(release, ''); stop(ga.child); stop(gb.child); }
});

// Windows launches the check without a supervisor. Give it its own exit path even if the gate dies.
async function withWindowsCheck(inspect) {
  const home = heavyHome('windows');
  const p = gateProject('windows');
  const marker = path.join(p.repo, 'pid');
  const release = () => fs.writeFileSync(path.join(p.repo, 'release'), '');
  fs.writeFileSync(path.join(p.repo, 'hold.mjs'), `
    import fs from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    fs.writeFileSync('pid', process.pid + '\\n');
    const deadline = performance.now() + 15000;
    while (!fs.existsSync('release')) {
      if (performance.now() >= deadline) process.exit(1);
      await setTimeout(25);
    }
    fs.writeFileSync('finished', '');
  `);
  p.write('checks.json', { hold: withNode('hold.mjs') });
  const gate = startGate(p.repo, p.out, heavyEnv(home, 'run-a'));
  const lock = path.join(lockDir(home), slotName(1));
  let pid, held;
  try {
    pid = await waitFor(() => fs.existsSync(marker) && Number(/^(\d+)\n$/.exec(fs.readFileSync(marker, 'utf8'))?.[1]),
      'the Windows check PID', undefined, gate);
    held = fs.readFileSync(lock, 'utf8');
    const record = JSON.parse(held);
    assert.deepEqual([record.pid, record.start, record.run], [gate.child.pid, null, 'run-a']);
    assert.ok(alive(pid));
    await inspect({ gate, home, pid, lock, held, release });
  } finally {
    release();
    await gate.done;
    if (pid) await waitFor(() => !alive(pid), 'the owned check to exit');
  }
  assert.ok(fs.existsSync(path.join(p.repo, 'finished')));
  return { lock, held };
}

test('a gate killed abruptly leaves a slot that is reclaimed only after its check tree stopped', async () => {
  if (process.platform === 'win32') {
    const result = await withWindowsCheck(async ({ gate, home, pid, lock, held }) => {
      gate.child.kill('SIGKILL');
      await gate.done;
      assert.ok(!alive(gate.child.pid));
      assert.ok(alive(pid), 'the check outlives its gate');
      const b = gateProject('abrupt-b');
      b.write('checks.json', { ok: withNode('--version') });
      const contender = runGate(b.repo, b.out, heavyEnv(home, 'run-b', { HB_TEST_HEAVY_CHECK_WAIT_MS: '300' }));
      assert.equal(contender.status, 0, contender.stderr);
      assert.match(contender.stderr, /no start time to distinguish PID reuse.*running without a slot/);
      assert.doesNotMatch(contender.stderr, /reclaimed slot/);
      assert.ok(alive(pid));
      assert.equal(fs.readFileSync(lock, 'utf8'), held);
    });
    assert.equal(fs.readFileSync(result.lock, 'utf8'), result.held);
    return;
  }
  const home = heavyHome('abrupt');
  const a = gateProject('abrupt-a');
  const b = gateProject('abrupt-b');
  const marker = path.join(a.repo, 'check.log');
  a.write('checks.json', { stop: stoppableScript(a.repo, marker) });
  b.write('checks.json', { ok: timingScript(b.repo, path.join(b.repo, 'b.log'), 0) });
  const lockFile = path.join(lockDir(home), slotName(1));
  const ga = startGate(a.repo, a.out, heavyEnv(home, 'run-a'));
  try {
    await waitFor(() => fs.existsSync(marker) && /^started \d+$/m.test(fs.readFileSync(marker, 'utf8')), 'the check to start', undefined, ga);
    await waitFor(() => { try { return JSON.parse(fs.readFileSync(lockFile, 'utf8')).supervisor?.pid > 0; } catch { return false; } }, 'the supervisor to be recorded', undefined, ga);
    // The wait ends when this gate reclaims the killed gate's slot, which needs the old check tree confirmed stopped; a busy
    // machine can take longer than the 20 s default for that, so the limit is far above it, as in the other reclaim tests.
    const gb = startGate(b.repo, b.out, heavyEnv(home, 'run-b', { HB_TEST_HEAVY_CHECK_WAIT_MS: '60000' }));
    let waiting = '';
    gb.child.stderr.on('data', (chunk) => { waiting += chunk; });
    try {
      await waitFor(() => waiting.includes('heavy checks: waiting for a slot'), 'the second gate to wait', undefined, gb);
      ga.child.kill('SIGKILL');
      const ra = await ga.done;
      assert.equal(ra.signal, 'SIGKILL');
      const rb = await gb.done;
      assert.equal(rb.status, 0, rb.stderr);
      assert.match(rb.stderr, /heavy checks: reclaimed slot 1 from .* \(run run-a\)/);
      assert.match(rb.stderr, /heavy checks: slot 1 admitted after \d+\.\d s/);
      assert.doesNotMatch(rb.stderr, /still waiting/);
      const stoppedAt = marks(marker).stopped;
      assert.ok(stoppedAt, fs.readFileSync(marker, 'utf8'));
      const bStart = marks(path.join(b.repo, 'b.log')).start;
      assert.ok(bStart >= stoppedAt, `the next check started at ${bStart}, before the old tree stopped at ${stoppedAt}`);
      assert.deepEqual(fs.readdirSync(lockDir(home)), [], rb.stderr);
    } finally { stop(gb.child); }
  } finally { stop(ga.child); }
});

test('SIGTERM ends the running check, releases the slot after its tree stopped, and exits 143', async () => {
  if (process.platform === 'win32') {
    let owned;
    const failure = new Error('injected after check startup');
    await assert.rejects(withWindowsCheck(async ({ gate, pid }) => {
      owned = [gate.child.pid, pid];
      throw failure;
    }), (error) => error === failure);
    assert.deepEqual(owned.map(alive), [false, false]);
    const { lock } = await withWindowsCheck(async ({ gate, release }) => {
      release();
      const result = await gate.done;
      assert.equal(result.status, 0, result.stderr);
    });
    assert.equal(fs.existsSync(lock), false);
    return;
  }
  const home = heavyHome('sigterm');
  const p = gateProject('sigterm');
  const marker = path.join(p.repo, 'check.log');
  p.write('checks.json', { stop: stoppableScript(p.repo, marker) });
  const lockFile = path.join(lockDir(home), slotName(1));
  const gate = startGate(p.repo, p.out, heavyEnv(home, 'run-a'));
  try {
    await waitFor(() => fs.existsSync(marker) && /^started \d+$/m.test(fs.readFileSync(marker, 'utf8')), 'the check to start', undefined, gate);
    await waitFor(() => { try { return JSON.parse(fs.readFileSync(lockFile, 'utf8')).supervisor?.pid > 0; } catch { return false; } }, 'the supervisor to be recorded', undefined, gate);
    gate.child.kill('SIGTERM');
    const r = await gate.done;
    assert.equal(r.status, 143, r.stderr);
    assert.ok(marks(marker).stopped, fs.readFileSync(marker, 'utf8'));
    assert.deepEqual(fs.readdirSync(lockDir(home)), []);
  } finally { stop(gate.child); }
});

// The release waits in its own process without reaping, so each holder is a helper process, and the supervisor it records
// is a child of this test, which ends and reaps it. The wait is then decided by the variable: the 5000 ms default gives
// neither a 100 ms release that returns in under half the time a default release takes in the same run, nor a release that
// outlasts it and still removes the slot. The release's custody scan reads HB_TEST_PROC_ROOT, so it reads an empty list
// instead of the machine's churning /proc.
test('HB_TEST_HEAVY_CHECK_STOP_WAIT_MS decides how long a release waits for the check tree to stop', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-heavy-stop-wait-'));
  const procs = path.join(dir, 'proc');
  fs.mkdirSync(procs);
  const helper = path.join(dir, 'holder.mjs');
  fs.writeFileSync(helper, [
    `import fs from 'node:fs';`,
    `import { acquireHeavyCheckSync, processIdentity } from ${JSON.stringify(pathToFileURL(path.join(root, 'components/workflows/.shared/heavy-checks.mjs')).href)};`,
    `const [pid, began] = process.argv.slice(2);`,
    `const holder = acquireHeavyCheckSync({ project: '/work/stop-wait', run: 'stop-wait', env: process.env, log: () => {} });`,
    `const supervised = holder.supervise(processIdentity(Number(pid)));`,
    `const t0 = performance.now();`,
    `fs.writeFileSync(began, '');`,
    `const released = holder.releaseSync();`,
    `console.log(JSON.stringify({ slot: holder.slot, supervised, released, ms: performance.now() - t0 }));`,
  ].join('\n'));
  const holders = [];
  const start = (name, stopWaitMs) => {
    const home = heavyHome(`stop-wait-${name}`);
    const supervisor = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    const began = path.join(dir, `${name}-began`);
    const env = heavyEnv(home, `run-${name}`, { HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: String(stopWaitMs), HB_TEST_PROC_ROOT: procs });
    const child = spawn(process.execPath, [helper, String(supervisor.pid), began], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const done = new Promise((resolve) => child.on('close', (status) => resolve({ status, stderr, ...(status === 0 && JSON.parse(stdout)) })));
    const held = { home, supervisor, began, child, done };
    holders.push(held);
    return held;
  };
  try {
    // No variable: the 5000 ms default, with its supervisor running throughout; it runs beside the others and keeps the slot.
    const byDefault = start('default', '');
    // 100 ms: the supervisor runs throughout, so the release gives up quickly and keeps the slot.
    const short = start('short', 100);
    const kept = await short.done;
    assert.deepEqual([kept.status, kept.slot, kept.supervised, kept.released], [0, 1, true, false], kept.stderr);
    assert.equal(alive(short.supervisor.pid), true);
    assert.deepEqual(fs.readdirSync(lockDir(short.home)), [slotName(1)]);
    // 20000 ms: the supervisor ends 6 s after the release began, so the release outlasts the 5000 ms default and succeeds.
    const long = start('long', 20000);
    await waitFor(() => fs.existsSync(long.began), 'the long release to begin');
    await new Promise((resolve) => setTimeout(resolve, 6000));
    long.supervisor.kill('SIGKILL');
    const freed = await long.done;
    assert.deepEqual([freed.status, freed.slot, freed.supervised, freed.released], [0, 1, true, true], freed.stderr);
    assert.ok(freed.ms > 5000, `a release given 20000 ms took ${freed.ms} ms`);
    assert.deepEqual(fs.readdirSync(lockDir(long.home)), []);
    const waitedDefault = await byDefault.done;
    assert.deepEqual([waitedDefault.status, waitedDefault.slot, waitedDefault.supervised, waitedDefault.released], [0, 1, true, false], waitedDefault.stderr);
    // Still proves the 100 ms release did not wait the 5000 ms default: one that did would take as long as the default
    // release measured in this run. Both are measured here, so a busy machine stretches the bound too; no fixed ceiling.
    assert.ok(waitedDefault.ms > 2 * kept.ms, `a release given 100 ms took ${kept.ms} ms, the default one ${waitedDefault.ms} ms`);
  } finally { for (const h of holders) { stop(h.supervisor); stop(h.child); } }
});

// DH-915: a release waits for the stop on a steady clock and sleeps the same way in both forms. The helper holds a slot
// whose supervisor this test keeps alive and releases it with a 1500 ms stop wait. In 'sync' and 'async' it steps Date.now
// an hour forward after its first reading, as a wall-clock correction would; in 'tick' it keeps the real clock and counts
// 1 ms timer ticks, which only a release that yields to the event loop lets run, and measures its own CPU time.
const STOP_WAIT_PROBE_MS = 1500;
function stopWaitProbe(mode) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `hb-heavy-stop-clock-${mode}-`));
  const helper = path.join(dir, 'holder.mjs');
  fs.writeFileSync(helper, [
    `import { acquireHeavyCheckSync, processIdentity } from ${JSON.stringify(pathToFileURL(path.join(root, 'components/workflows/.shared/heavy-checks.mjs')).href)};`,
    `const [mode, pid] = process.argv.slice(2);`,
    `const holder = acquireHeavyCheckSync({ project: '/work/stop-clock', run: 'stop-clock', env: process.env, log: () => {} });`,
    `const supervised = holder.supervise(processIdentity(Number(pid)));`,
    `if (mode !== 'tick') { const real = Date.now; let calls = 0; Date.now = () => (calls++ === 0 ? real() : real() + 3600000); }`,
    `let ticks = 0;`,
    `const timer = mode === 'tick' ? setInterval(() => { ticks++; }, 1) : null;`,
    `const cpu = process.cpuUsage();`,
    `const t0 = performance.now();`,
    `const released = mode === 'sync' ? holder.releaseSync() : await holder.release();`,
    `const ms = performance.now() - t0;`,
    `const used = process.cpuUsage(cpu);`,
    `clearInterval(timer);`,
    `console.log(JSON.stringify({ slot: holder.slot, supervised, released, ms, ticks, cpuMs: (used.user + used.system) / 1000 }));`,
  ].join('\n'));
  const home = heavyHome(`stop-clock-${mode}`);
  const supervisor = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  try {
    const env = heavyEnv(home, `run-${mode}`, { HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: String(STOP_WAIT_PROBE_MS) });
    const r = spawnSync(process.execPath, [helper, mode, String(supervisor.pid)], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    const out = r.status === 0 ? JSON.parse(r.stdout) : {};
    assert.equal(alive(supervisor.pid), true, 'the supervisor must stay alive for the whole wait');
    return { home, status: r.status, stderr: r.stderr, ...out };
  } finally { stop(supervisor); }
}

test('releaseSync waits its full stop wait when the wall clock steps an hour forward, and keeps the slot', () => {
  const r = stopWaitProbe('sync');
  assert.deepEqual([r.status, r.slot, r.supervised, r.released], [0, 1, true, false], r.stderr);
  assert.ok(r.ms >= STOP_WAIT_PROBE_MS, `releaseSync returned after ${r.ms} ms, before the ${STOP_WAIT_PROBE_MS} ms stop wait`);
  assert.deepEqual(fs.readdirSync(lockDir(r.home)), [slotName(1)]);
});

test('release waits its full stop wait when the wall clock steps an hour forward, and keeps the slot', () => {
  const r = stopWaitProbe('async');
  assert.deepEqual([r.status, r.slot, r.supervised, r.released], [0, 1, true, false], r.stderr);
  assert.ok(r.ms >= STOP_WAIT_PROBE_MS, `release returned after ${r.ms} ms, before the ${STOP_WAIT_PROBE_MS} ms stop wait`);
  assert.deepEqual(fs.readdirSync(lockDir(r.home)), [slotName(1)]);
});

test('release neither yields to a timer nor spins the processor while it waits for the stop', () => {
  const r = stopWaitProbe('tick');
  assert.deepEqual([r.status, r.slot, r.supervised, r.released], [0, 1, true, false], r.stderr);
  assert.ok(r.ms >= STOP_WAIT_PROBE_MS, `release returned after ${r.ms} ms, before the ${STOP_WAIT_PROBE_MS} ms stop wait`);
  assert.equal(r.ticks, 0, 'a 1 ms timer ran during the release, so it yielded to the event loop');
  assert.ok(r.cpuMs < 500, `the release used ${r.cpuMs} ms of processor time in a ${STOP_WAIT_PROBE_MS} ms wait`);
});

test("the heavy-check wait is outside the check's own time limit", async () => {
  const home = heavyHome('timeout');
  const a = gateProject('timeout-a');
  const b = gateProject('timeout-b');
  // The check itself is instantaneous and has LIMIT_S seconds. The first check holds the slot until this test releases
  // it, after the second gate has waited longer than that limit, so a limit that counted the wait would end the check
  // before or as it starts. The times are wide because a loaded machine needs seconds to start a process: with a
  // two-second limit the instantaneous check itself timed out.
  const LIMIT_S = 8;
  const release = path.join(a.dir, 'release-the-slot');
  const env = (run) => heavyEnv(home, run, { HB_TEST_HEAVY_CHECK_WAIT_MS: '60000' });
  a.write('checks.json', { slow: timingScript(a.repo, path.join(a.repo, 'a.log'), 45000, release) });
  b.write('checks.json', { slow: timingScript(b.repo, path.join(b.repo, 'b.log'), 0) });
  b.write('check-limit.json', { seconds: LIMIT_S });
  const ga = startGate(a.repo, a.out, env('run-a'));
  try {
    await waitFor(() => fs.existsSync(path.join(a.repo, 'a.log')), 'the first check to start');
    const gb = startGate(b.repo, b.out, env('run-b'), 'post-fix');
    try {
      await waitFor(() => gb.output().stderr.includes('waiting for a slot'), 'the second gate to wait for a slot');
      await new Promise((resolve) => setTimeout(resolve, (LIMIT_S + 1) * 1000));
      fs.writeFileSync(release, '');
      const [ra, rb] = await Promise.all([ga.done, gb.done]);
      assert.equal(ra.status, 0, ra.stderr);
      assert.equal(rb.status, 0, rb.stderr);
      const waited = /slot 1 admitted after (\d+\.\d) s/.exec(rb.stderr);
      assert.ok(waited && Number(waited[1]) > LIMIT_S, `the wait must be longer than the check's limit of ${LIMIT_S} s: ${rb.stderr}`);
      assert.doesNotMatch(rb.stderr, /timed out/);
      const eb = evidence(b.out)[0];
      assert.deepEqual([eb.exitCode, eb.timedOut, eb.step], [0, undefined, 'post-fix']);
      // Still proves the slot wait is not counted in the check's recorded duration: one that counted it would be at least
      // the wait the gate reported in this run (shown rounded to 0.1 s, hence the 0.05 s); no fixed ceiling on elapsed time.
      assert.ok(Number.isInteger(eb.durationMs) && eb.durationMs >= 0 && (Number(waited[1]) - 0.05) * 1000 > eb.durationMs, `${JSON.stringify(eb)}\n${rb.stderr}`);
      assert.ok(marks(path.join(b.repo, 'b.log')).start >= marks(path.join(a.repo, 'a.log')).end);
      assert.deepEqual(fs.readdirSync(lockDir(home)), [], `${ra.stderr}\n---\n${rb.stderr}`);
    } finally { stop(gb.child); }
  } finally { fs.writeFileSync(release, ''); stop(ga.child); }
});

test('unusable coordination storage is reported and the check runs without a slot', () => {
  const home = heavyHome('blocked');
  fs.writeFileSync(path.join(home, '.hornbook'), 'not a directory');
  const p = gateProject('blocked');
  p.write('checks.json', { ok: `"${process.execPath}" -e 0` });
  const res = runGate(p.repo, p.out, heavyEnv(home, 'run-b'));
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /heavy checks: cannot use coordination storage .*; running without a slot/);
  const [e] = evidence(p.out);
  assert.equal(e.exitCode, 0);
  assert.ok(e.loadAverage === null || Number.isFinite(e.loadAverage));
});

function waitForHost(host, ms) {
  return waitFor(() => host.output().stderr.includes('heavy checks: waiting for a slot'), 'the host check to wait for a slot', ms, host);
}

test('a broken host import reports the launch error before the readiness deadline', async () => {
  const b = gateProject('broken-host');
  fs.writeFileSync(path.join(b.repo, 'host.mjs'), "import './missing-host.mjs';");
  const host = launch(b.repo, heavyEnv(heavyHome('broken'), 'broken'), ['host.mjs']);
  try {
    await assert.rejects(waitForHost(host, 5000), /exit 1[\s\S]*ERR_MODULE_NOT_FOUND[\s\S]*missing-host/);
  } finally { stop(host.child); await host.done; }
});

test('a host integration check waits for a heavy slot and records its duration and load', async () => {
  const home = heavyHome('host');
  const a = gateProject('host-a');
  const b = gateProject('host-b');
  // The holder lasts until the host check has reported that it waits, 15 s at most (less than the 20 s after which a
  // waiter runs without a slot), so the wait does not depend on how fast the host starts.
  const waiting = path.join(a.dir, 'host-waits');
  a.write('checks.json', { slow: timingScript(a.repo, path.join(a.repo, 'a.log'), 15000, waiting) });
  const command = timingScript(b.repo, path.join(b.repo, 'b.log'), 0);
  const resultFile = path.join(b.dir, 'host-result.json');
  // runHostCheck is synchronous, so the host runs in a child process: its stderr shows the wait while it happens.
  const host = path.join(b.dir, 'host.mjs');
  fs.writeFileSync(host, [
    `import fs from 'node:fs';`,
    `import { runHostCheck } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/integrate.mjs')).href)};`,
    `const [command, cwd, file] = process.argv.slice(2);`,
    `const { exitCode, durationMs, loadAverage, outputSha256 } = runHostCheck(command, { cwd, project: cwd, run: 'run-b', env: process.env });`,
    `fs.writeFileSync(file, JSON.stringify({ exitCode, durationMs, loadAverage, outputSha256 }));`,
  ].join('\n'));
  const ga = startGate(a.repo, a.out, heavyEnv(home, 'run-a'));
  let runner;
  try {
    await waitFor(() => fs.existsSync(path.join(a.repo, 'a.log')), 'the slot holder to start', undefined, ga);
    runner = launch(b.repo, heavyEnv(home, 'run-b'), [host, command, b.repo, resultFile]);
    await waitForHost(runner);
    fs.writeFileSync(waiting, '');
    const [{ status, stderr }, ra] = await Promise.all([runner.done, ga.done]);
    assert.equal(status, 0, stderr);
    assert.equal(ra.status, 0, ra.stderr);
    assert.match(stderr, /heavy checks: waiting for a slot; held by .* \(run run-a\)/);
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.equal(result.exitCode, 0);
    assert.ok(Number.isInteger(result.durationMs) && result.durationMs >= 0);
    if (process.platform === 'linux') assert.ok(Number.isFinite(result.loadAverage), JSON.stringify(result));
    else assert.ok(result.loadAverage === null || Number.isFinite(result.loadAverage));
    assert.match(result.outputSha256, /^[0-9a-f]{64}$/);
    assert.ok(marks(path.join(b.repo, 'b.log')).start >= marks(path.join(a.repo, 'a.log')).end);
    assert.deepEqual(fs.readdirSync(lockDir(home)), [], `${ra.stderr}\n---\n${stderr}`);
  } finally {
    fs.writeFileSync(waiting, '');
    if (runner) stop(runner.child);
    await Promise.all([runner?.done, ga.done]);
  }
});

// B1: the supervisor the slot records must lead the check's process group. When the host and the supervisor are
// killed, the check keeps that group alive, so no contender may reclaim the slot beside it; once the group is gone,
// the slot is reclaimed.
test('a host check keeps its slot while its tree lives, after the host and supervisor are killed', { skip: process.platform !== 'linux' && 'Linux process groups' }, async () => {
  const home = heavyHome('host-death');
  const a = gateProject('host-death');
  const marker = path.join(a.repo, 'host-check.log');
  fs.writeFileSync(path.join(a.repo, 'hold.mjs'), [
    `import fs from 'node:fs';`,
    `fs.appendFileSync(${JSON.stringify(marker)}, 'started ' + process.pid + '\\n');`,
    `process.on('SIGTERM', () => {});`,
    `setInterval(() => {}, 1000);`,
  ].join('\n'));
  const command = withNode('hold.mjs');
  // The host is a process of its own, so it can be killed while its synchronous runHostCheck waits for the check.
  const host = path.join(a.dir, 'host.mjs');
  fs.writeFileSync(host, [
    `import { runHostCheck } from ${JSON.stringify(path.join(root, 'src/integrate.mjs'))};`,
    `const [command, cwd] = process.argv.slice(2);`,
    `runHostCheck(command, { cwd, project: cwd, run: 'real-run', env: process.env });`,
  ].join('\n'));
  const child = spawn(process.execPath, [host, command, a.repo], { cwd: a.repo, env: heavyEnv(home, 'real-run'), stdio: 'ignore', windowsHide: true });
  let check = null;
  let supervisor = null;
  try {
    await waitFor(() => fs.existsSync(marker) && /^started \d+$/m.test(fs.readFileSync(marker, 'utf8')), 'the host check to start');
    const lockFile = path.join(lockDir(home), slotName(1));
    supervisor = await waitFor(() => {
      try { const s = JSON.parse(fs.readFileSync(lockFile, 'utf8')).supervisor; return s?.pid > 0 ? s : null; } catch { return null; }
    }, 'the supervisor to be recorded');
    check = Number(/^started (\d+)$/m.exec(fs.readFileSync(marker, 'utf8'))[1]);
    assert.equal(pgid(supervisor.pid), supervisor.pid, 'the recorded supervisor leads its check group');
    assert.equal(pgid(check), supervisor.pid, "the check runs in the supervisor's group");
    child.kill('SIGKILL');
    process.kill(supervisor.pid, 'SIGKILL');
    await waitFor(() => !alive(supervisor.pid), 'the supervisor to die');
    assert.ok(alive(check), 'the check survived the host and the supervisor');
    // The slot still names the dead supervisor, whose group is alive: a contender keeps waiting and never runs beside it (DH-1241).
    const c = gateProject('host-death-contender');
    c.write('checks.json', { ok: `"${process.execPath}" -e 0` });
    // The wait ends when the slot is reclaimed, which needs two clean custody scans, 100 ms apart; the report interval is
    // short, so the contender reports more than once and only the reclaim ends its wait. A scan of the machine's whole
    // /proc that another suite's process churn interrupts at a report counts as unverifiable and runs without a slot,
    // so the contender scans a process list that links only the real check: what it reads changes only on this test's
    // own events, never on how busy the machine is.
    const procRoot = fs.mkdtempSync(path.join(TEST_TMP, 'hb-heavy-host-death-proc-'));
    fs.symlinkSync(`/proc/${check}`, path.join(procRoot, String(check)));
    const contender = startGate(c.repo, c.out, heavyEnv(home, 'run-c', { HB_TEST_ORPHAN_GRACE_MS: '300000', HB_TEST_HEAVY_CHECK_WAIT_MS: '1200', HB_TEST_PROC_ROOT: procRoot }));
    try {
      await waitFor(() => /still waiting after 1200 ms; .*waiting until a slot is free/.test(contender.output().stderr), 'the contender to report that it keeps waiting');
      assert.doesNotMatch(contender.output().stderr, /running without a slot|reclaimed slot 1/);
      assert.ok(fs.existsSync(lockFile), 'the slot is kept while the check tree lives');
      assert.ok(alive(check), 'the check was never reclaimed beside');
      // Ending the check ends the group; only then may the contender reclaim the slot. The link goes first, so no scan
      // meets the dead check's entry, while the live group still holds the slot.
      fs.unlinkSync(path.join(procRoot, String(check)));
      assert.ok(alive(check), 'the check still lives when its custody entry is dropped');
      process.kill(check, 'SIGKILL');
      await waitFor(() => groupGone(supervisor.pid), 'the check group to end');
      const reclaimed = await contender.done;
      assert.equal(reclaimed.status, 0, reclaimed.stderr);
      assert.match(reclaimed.stderr, /reclaimed slot 1 from .* \(run real-run\)/);
      assert.doesNotMatch(reclaimed.stderr, /running without a slot/);
      assert.deepEqual(fs.readdirSync(lockDir(home)), [], reclaimed.stderr);
    } finally { stop(contender.child); }
  } finally {
    stop(child);
    if (supervisor) { try { process.kill(supervisor.pid, 'SIGKILL'); } catch {} }
    if (check) { try { process.kill(check, 'SIGKILL'); } catch {} }
  }
});

// B1: a check must never start under a slot this run still holds but cannot record the supervisor in. When the slot
// itself cannot be removed either, the runner refuses to start the check.
test('a host check is not started when its slot cannot record the supervisor', { skip: process.platform === 'win32' ? 'POSIX folder permissions' : (process.getuid?.() === 0 ? 'root ignores folder permissions' : false) }, () => {
  const home = heavyHome('no-record');
  const p = gateProject('no-record');
  const marker = path.join(p.repo, 'check.log');
  const command = timingScript(p.repo, marker, 0);
  const dir = lockDir(home);
  fs.mkdirSync(dir, { recursive: true });
  const lockFile = path.join(dir, slotName(1));
  const start = processStart(process.pid);
  fs.writeFileSync(lockFile, JSON.stringify({ version: 1, slot: 1, pid: process.pid, start, project: p.repo, run: 'host-run', at: new Date().toISOString() }));
  const handoff = path.join(p.dir, 'handoff.json');
  fs.chmodSync(dir, 0o555);
  try {
    const runner = path.join(root, 'components/backlog/lib/heavy-check-run.mjs');
    const res = spawnSync(process.execPath, [runner, lockFile, JSON.stringify({ pid: process.pid, start, slot: 1 }), handoff, command], { encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 1, res.stderr);
    const sample = JSON.parse(fs.readFileSync(handoff, 'utf8'));
    assert.match(sample.note, /cannot record the check supervisor in slot 1/);
    assert.match(sample.note, /the check was not started/);
    assert.ok(!fs.existsSync(marker), 'the check did not start');
    assert.ok(fs.existsSync(lockFile), 'the unrecorded slot is left in place, never freed beside a check');
  } finally {
    fs.chmodSync(dir, 0o755);
  }
});

// DH-874: a bridge starts a separate-session grandchild with independent stdio. The leaf records its own identity.
function custodyFixture(p, hold = false, failLeaf = false, stubborn = false) {
  const ready = path.join(p.dir, 'leaf.json');
  const stopFile = path.join(p.dir, 'stop');
  const records = ['leaf', 'bridge', 'main'].map((name) => path.join(p.dir, `${name}-pid.json`));
  const leaf = path.join(p.repo, 'leaf.mjs');
  const bridge = path.join(p.repo, 'bridge.mjs');
  const main = path.join(p.repo, 'custody.mjs');
  fs.writeFileSync(leaf, `import fs from 'node:fs';
const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
const identity = {pid: process.pid, start: stat[19], custody: process.env.HB_HEAVY_CUSTODY};
fs.writeFileSync(${JSON.stringify(records[0])}, JSON.stringify(identity));
${failLeaf ? 'process.exit(19);' : ''}
process.on('SIGTERM', () => {
  fs.writeFileSync(${JSON.stringify(ready + '.term')}, '');
  if (!${stubborn}) process.exit(0);
});
fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify(identity));
const deadline = Date.now() + 120000;
while (!fs.existsSync(${JSON.stringify(stopFile)}) && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
`);
  fs.writeFileSync(bridge, `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
fs.writeFileSync(${JSON.stringify(records[1])}, JSON.stringify({pid: process.pid, start: stat[19]}));
const child = spawn(process.execPath, [${JSON.stringify(leaf)}], { detached: true, stdio: 'ignore', windowsHide: true });
let exited = false;
child.on('exit', () => { exited = true; });
child.on('error', () => { exited = true; });
const deadline = Date.now() + 120000;
while (!fs.existsSync(${JSON.stringify(ready)}) && !exited && !fs.existsSync(${JSON.stringify(stopFile)}) && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
if (fs.existsSync(${JSON.stringify(ready)})) child.unref();
else {
  fs.writeFileSync(${JSON.stringify(stopFile)}, '');
  const stopDeadline = Date.now() + 60000;
  while (!exited && Date.now() < stopDeadline) await new Promise(r => setTimeout(r, 25));
  if (!exited) {
    try {
      const { pid, start } = JSON.parse(fs.readFileSync(${JSON.stringify(records[0])}, 'utf8'));
      const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ').pop().split(' ');
      if (pid === child.pid && stat[19] === start) process.kill(pid, 'SIGKILL');
    } catch {}
  }
  child.unref();
  process.exitCode = 1;
}
`);
  fs.writeFileSync(main, `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
fs.writeFileSync(${JSON.stringify(records[2])}, JSON.stringify({pid: process.pid, start: stat[19]}));
const child = spawn(process.execPath, [${JSON.stringify(bridge)}], { stdio: 'ignore', windowsHide: true });
const code = await new Promise(r => { child.on('exit', r); child.on('error', () => r(1)); });
if (code !== 0) process.exit(1);
${hold ? `while (!fs.existsSync(${JSON.stringify(stopFile)})) await new Promise(r => setTimeout(r, 25));` : ''}
`);
  return { command: withNode(main), ready, stopFile, records };
}

async function cleanupCustody(fixture) {
  fs.writeFileSync(fixture.stopFile, '');
  let failure = null;
  for (const record of [fixture.records[2], fixture.records[1]]) {
    try {
      const { pid, start } = JSON.parse(fs.readFileSync(record, 'utf8'));
      await waitFor(() => startTimeOf(pid) !== start, `fixture pid ${pid} to finish`);
    } catch (e) { if (e.code !== 'ENOENT') failure ??= e; }
  }
  for (const record of fixture.records) {
    try {
      const { pid, start } = JSON.parse(fs.readFileSync(record, 'utf8'));
      await endRecordedPid(pid, start, { graceMs: 100 });
      await waitFor(() => startTimeOf(pid) !== start, `fixture pid ${pid} to end`);
    } catch (e) { if (e.code !== 'ENOENT') failure ??= e; }
  }
  if (failure) throw failure;
}

const linuxCustody = { skip: process.platform !== 'linux' && 'Linux custody' };
// DH-1911: under Bun these cases skip with their cause; they use no stand-in Archon.
const PRELOAD_UNDER_BUN = process.versions.bun && 'under Bun: the case drives its child through a NODE_OPTIONS preload, which Bun does not read (DH-1912)';
const preloadCustody = { skip: linuxCustody.skip || PRELOAD_UNDER_BUN };

// The contender reclaims once the leaf is gone. A scan that loses the leaf's exit mid-scan is unverifiable, and the
// contender then runs without a slot as documented; the slot is then reclaimed by the next check.
function reclaimedAfter(output, repo, out, home) {
  if (!/reclaimed slot 1/.test(output)) {
    assert.match(output, /unverifiable: process list changed during scan\); running without a slot/);
    const next = runGate(repo, out, heavyEnv(home, 'reclaimer', { HB_TEST_HEAVY_CHECK_WAIT_MS: '60000' }));
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stderr, /reclaimed slot 1/);
  }
  assert.deepEqual(fs.readdirSync(lockDir(home)), []);
}

function startCustodyGate(p, env, longAfterKeep = false) {
  const record = path.join(p.dir, 'gate-pid.json');
  const wrapper = path.join(p.dir, 'gate-wrapper.mjs');
  fs.writeFileSync(wrapper, `import fs from 'node:fs'; import { pathToFileURL } from 'node:url';
const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({pid: process.pid, start: stat[19]}));
${longAfterKeep ? "const log = console.error; console.error = (...args) => { if (String(args[0]).includes('slot 1 kept')) process.env.HB_TEST_HEAVY_CHECK_STOP_WAIT_MS = '20000'; log(...args); };" : ''}
const [gate, ...args] = process.argv.slice(2); process.argv = [process.argv[0], gate, ...args]; await import(pathToFileURL(gate));`);
  const child = spawn(process.execPath, [wrapper, ...gateArgs(p.out)], { cwd: p.repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (data) => { stdout += data; });
  child.stderr.on('data', (data) => { stderr += data; });
  const done = new Promise((resolve) => child.on('exit', (status, signal) => resolve({ status, signal, stdout, stderr })));
  return { child, done, record, output: () => ({ stdout, stderr }) };
}

async function cleanupRecordedChild(child, record) {
  try {
    const identity = JSON.parse(fs.readFileSync(record, 'utf8'));
    if (identity.pid === child.pid) await endRecordedPid(identity.pid, identity.start, { graceMs: 100 });
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

test('detached custody retains a slot for other gates and is reclaimed by the next check', linuxCustody, async () => {
  const home = heavyHome('custody-gate');
  const a = gateProject('custody-a'), b = gateProject('custody-b');
  const fixture = custodyFixture(a);
  a.write('checks.json', { leaves: fixture.command, next: `"${process.execPath}" -e 0` });
  b.write('checks.json', { quick: `"${process.execPath}" -e 0` });
  const ga = startCustodyGate(a, heavyEnv(home, 'custody-a', { HB_HEAVY_CUSTODY: 'outer-marker', HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '1500', HB_TEST_HEAVY_CHECK_WAIT_MS: '60000' }), true);
  let gb;
  try {
    const leaf = await waitFor(() => { try { return JSON.parse(fs.readFileSync(fixture.ready)); } catch { return null; } }, 'detached leaf');
    await waitFor(() => ga.output().stderr.includes(`live: pid ${leaf.pid}`) && ga.output().stderr.includes('waiting for a slot'), 'kept slot and next check wait');
    assert.match(leaf.custody, /^[0-9a-f]{32}$/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(lockDir(home), slotName(1)))).custody, leaf.custody);
    gb = startCustodyGate(b, heavyEnv(home, 'custody-b', { HB_TEST_HEAVY_CHECK_WAIT_MS: '1000' }));
    // A live custody holder keeps the contender waiting beyond its bound: it neither runs without a slot nor reclaims.
    await waitFor(() => /still waiting after 1000 ms; .*waiting until a slot is free/.test(gb.output().stderr), 'the contender to report its wait');
    assert.match(gb.output().stderr, new RegExp(`custody held by pid ${leaf.pid}`));
    assert.doesNotMatch(gb.output().stderr, /running without a slot|reclaimed slot 1/);
    assert.ok(fs.existsSync(path.join(lockDir(home), slotName(1))));
    fs.writeFileSync(fixture.stopFile, '');
    await waitFor(() => !startTimeOf(leaf.pid), 'leaf to end');
    const [ra, rb] = await Promise.all([ga.done, gb.done]);
    assert.equal(ra.status, 0, ra.stderr);
    assert.equal(rb.status, 0, rb.stderr);
    reclaimedAfter(ra.stderr + rb.stderr, b.repo, b.out, home);
  } finally { await cleanupCustody(fixture); if (gb) await cleanupRecordedChild(gb.child, gb.record); await cleanupRecordedChild(ga.child, ga.record); }
});

test('a killed gate cannot surrender the slot beside its detached descendant', linuxCustody, async () => {
  const home = heavyHome('custody-killed');
  const a = gateProject('custody-killed-a'), b = gateProject('custody-killed-b');
  const fixture = custodyFixture(a, true);
  a.write('checks.json', { leaves: fixture.command });
  b.write('checks.json', { quick: `"${process.execPath}" -e 0` });
  const ga = startCustodyGate(a, heavyEnv(home, 'killed'));
  let contender;
  try {
    const leaf = await waitFor(() => { try { return JSON.parse(fs.readFileSync(fixture.ready)); } catch { return null; } }, 'detached leaf');
    const identity = JSON.parse(fs.readFileSync(ga.record, 'utf8'));
    assert.equal(identity.pid, ga.child.pid);
    assert.equal(startTimeOf(identity.pid), identity.start);
    // Only a helper whose parent has ended is left to custody; one still linked to the check ends with it (DH-2931).
    const bridge = JSON.parse(fs.readFileSync(fixture.records[1], 'utf8'));
    await waitFor(() => startTimeOf(bridge.pid) !== bridge.start, 'the helper to lose its parent');
    ga.child.kill('SIGKILL');
    assert.equal((await ga.done).signal, 'SIGKILL');
    contender = startGate(b.repo, b.out, heavyEnv(home, 'contender', { HB_TEST_ORPHAN_GRACE_MS: '300000', HB_TEST_HEAVY_CHECK_WAIT_MS: '1200' }));
    await waitFor(() => /still waiting after 1200 ms; .*waiting until a slot is free/.test(contender.output().stderr), 'the contender to report its wait');
    assert.doesNotMatch(contender.output().stderr, /running without a slot|reclaimed slot 1/);
    assert.ok(fs.existsSync(path.join(lockDir(home), slotName(1))));
    fs.writeFileSync(fixture.stopFile, '');
    await waitFor(() => !startTimeOf(leaf.pid), 'leaf to end');
    const rc = await contender.done;
    assert.equal(rc.status, 0, rc.stderr);
    reclaimedAfter(rc.stderr, b.repo, b.out, home);
  } finally { if (contender) stop(contender.child); await cleanupCustody(fixture); await cleanupRecordedChild(ga.child, ga.record); }
});

for (const stubborn of [false, true]) test(`cancelled gate recovers when its helper ${stubborn ? 'ignores SIGTERM' : 'exits on SIGTERM'}`, linuxCustody, async (t) => {
  const home = heavyHome('cancelled');
  const a = gateProject('cancelled'), b = gateProject('waiting');
  t.after(() => {
    for (const dir of [home, a.dir, b.dir]) removeFolder(dir);
  });
  const fixture = custodyFixture(a, false, false, stubborn);
  a.write('checks.json', { leaves: fixture.command, next: `"${process.execPath}" -e 0` });
  b.write('checks.json', { quick: `"${process.execPath}" -e 0` });
  const gate = startCustodyGate(a, heavyEnv(home, 'cancelled', { HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '200' }));
  let waiter;
  try {
    await waitFor(() => gate.output().stderr.includes('waiting for a slot'), 'the supervisor to exit and the next check to wait');
    const leaf = JSON.parse(fs.readFileSync(fixture.ready));
    const lock = JSON.parse(fs.readFileSync(path.join(lockDir(home), slotName(1))));
    assert.ok(identityGone(lock.supervisor));
    assert.equal(lock.pid, gate.child.pid);
    gate.child.kill('SIGKILL');
    assert.equal((await gate.done).signal, 'SIGKILL');
    assert.equal(startTimeOf(leaf.pid), leaf.start);
    const proc = path.join(home, 'proc');
    fs.mkdirSync(proc);
    const link = path.join(proc, String(leaf.pid));
    fs.symlinkSync(`/proc/${leaf.pid}`, link);
    waiter = startCustodyGate(b, heavyEnv(home, 'waiting', { HB_TEST_PROC_ROOT: proc, HB_TEST_ORPHAN_GRACE_MS: '400' }));
    await waitFor(() => fs.existsSync(fixture.ready + '.term'), 'SIGTERM to the detached helper', 15000);
    await waitFor(() => startTimeOf(leaf.pid) !== leaf.start, 'helper to stop', 15000);
    fs.unlinkSync(link);
    await waitFor(() => waiter.child.exitCode !== null, 'waiting gate to finish', 15000);
    const { status, stderr } = await waiter.done;
    assert.equal(status, 0, stderr);
    assert.match(stderr, /waiting for a slot/);
    assert.match(stderr, /reclaimed slot 1 .*run cancelled/);
    assert.match(stderr, /slot 1 admitted/);
    assert.ok(!stderr.includes(leaf.custody));
    const lines = stderr.split('\n').filter(line => line.includes('cleanup'));
    assert.deepEqual(lines, [`heavy checks: cleanup for run cancelled stopped pid ${leaf.pid}`]);
    t.diagnostic(lines[0]);
  } finally {
    if (waiter) await cleanupRecordedChild(waiter.child, waiter.record);
    await cleanupRecordedChild(gate.child, gate.record);
    await cleanupCustody(fixture);
  }
});

test('host check retains custody for a detached descendant against a real gate', linuxCustody, async () => {
  const home = heavyHome('custody-host');
  const a = gateProject('custody-host-a'), b = gateProject('custody-host-b');
  const fixture = custodyFixture(a);
  const host = path.join(a.dir, 'host.mjs');
  const record = path.join(a.dir, 'host-pid.json');
  fs.writeFileSync(host, `import fs from 'node:fs';
import { runHostCheck } from ${JSON.stringify(path.join(root, 'src/integrate.mjs'))};
const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({pid: process.pid, start: stat[19]}));
const r = runHostCheck(${JSON.stringify(fixture.command)}, {cwd: ${JSON.stringify(a.repo)}, project: ${JSON.stringify(a.repo)}, run: 'host', env: process.env});
process.exitCode = r.exitCode;`);
  b.write('checks.json', { quick: `"${process.execPath}" -e 0` });
  const child = spawn(process.execPath, [host], { cwd: a.repo, env: heavyEnv(home, 'host', { HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '200' }), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (data) => { stderr += data; });
  const done = new Promise((resolve) => child.on('close', resolve));
  let contender;
  try {
    const leaf = await waitFor(() => { try { return JSON.parse(fs.readFileSync(fixture.ready)); } catch { return null; } }, 'host leaf');
    assert.equal(await done, 0, stderr);
    assert.match(stderr, new RegExp(`slot 1 kept;.*live: pid ${leaf.pid}`));
    contender = startGate(b.repo, b.out, heavyEnv(home, 'contender', { HB_TEST_ORPHAN_GRACE_MS: '300000', HB_TEST_HEAVY_CHECK_WAIT_MS: '1000' }));
    await waitFor(() => /still waiting after 1000 ms; .*waiting until a slot is free/.test(contender.output().stderr), 'the contender to report its wait');
    assert.match(contender.output().stderr, new RegExp(`custody held by pid ${leaf.pid}`));
    assert.doesNotMatch(contender.output().stderr, /running without a slot|reclaimed slot 1/);
    fs.writeFileSync(fixture.stopFile, '');
    await waitFor(() => !startTimeOf(leaf.pid), 'leaf to end');
    const r = await contender.done;
    assert.equal(r.status, 0, r.stderr);
    reclaimedAfter(r.stderr, b.repo, b.out, home);
  } finally {
    if (contender) stop(contender.child);
    try {
      await cleanupCustody(fixture);
      await waitFor(() => child.exitCode !== null || child.signalCode !== null, 'host fixture to finish');
      await done;
      await cleanupCustody(fixture);
    } finally { await cleanupRecordedChild(child, record); }
  }
});

test('version-1 readers and an unreadable process list retain version-2 custody', linuxCustody, async () => {
  const fixture = fs.readFileSync(path.join(root, 'test/fixtures/heavy-checks-v1.mjs'));
  assert.equal(createHash('sha256').update(fixture).digest('hex'), 'f20d33d8adf5e41e6e10711c6d384b0b637950c848bb3d139e2547e6802bad38');
  const home = heavyHome('custody-unreadable');
  // The frozen version-1 reader only knows .dev-harness; an upgraded machine keeps that store selected, so both readers share it.
  fs.mkdirSync(path.join(home, '.dev-harness'));
  const env = heavyEnv(home, 'holder', { HB_TEST_PROC_ROOT: path.join(home, 'missing'), HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '0', HB_TEST_HEAVY_CHECK_WAIT_MS: '300' });
  const holder = await acquireHeavyCheck({ project: '/work/custody', run: 'holder', env, log: () => {} });
  assert.match(holder.custody, /^[0-9a-f]{32}$/);
  assert.equal(holder.supervise({ pid: 2147483647, start: 1 }), true);
  assert.equal(holder.releaseSync(), false);
  const file = path.join(lockDir(home), slotName(1));
  const record = JSON.parse(fs.readFileSync(file));
  assert.deepEqual([record.version, record.released], [2, true]);
  const oldLog = [];
  const old = await acquireV1({ project: '/work/old', run: 'old', env, log: (s) => oldLog.push(s) });
  assert.equal(old.fallback, true);
  assert.equal(old.releaseSync(), true);
  assert.match(oldLog.join('\n'), /unverifiable/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), record);
  const logs = [];
  const blocked = await acquireHeavyCheck({ project: '/work/new', run: 'new', env, log: (s) => logs.push(s) });
  assert.equal(blocked.fallback, true);
  assert.match(logs.join('\n'), /process list unreadable/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), record);
  delete env.HB_TEST_PROC_ROOT;
  env.HB_TEST_HEAVY_CHECK_STOP_WAIT_MS = '20000';
  const reclaimed = await acquireHeavyCheck({ project: '/work/new', run: 'new', env, waitLimitMs: 60000, log: (s) => logs.push(s) });
  assert.equal(reclaimed.slot, 1);
  assert.match(logs.join('\n'), /reclaimed slot 1/);
  assert.equal(reclaimed.releaseSync(), true);
  assert.deepEqual(fs.readdirSync(lockDir(home)), []);

  // Even an unrecorded supervisor must not let an unreadable process list free a version-2 slot.
  const unrecordedEnv = { ...env, HB_HOME: heavyHome('custody-no-supervisor'), HB_TEST_PROC_ROOT: path.join(home, 'missing'), HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '0' };
  const unrecorded = await acquireHeavyCheck({ env: unrecordedEnv, log: () => {} });
  assert.equal(unrecorded.releaseSync(), false);
  assert.equal(JSON.parse(fs.readFileSync(unrecorded.file)).released, true);
  const noProof = await acquireHeavyCheck({ env: unrecordedEnv, log: () => {} });
  assert.equal(noProof.fallback, true);
  delete unrecordedEnv.HB_TEST_PROC_ROOT;
  unrecordedEnv.HB_TEST_HEAVY_CHECK_STOP_WAIT_MS = '20000';
  const recovered = await acquireHeavyCheck({ env: unrecordedEnv, waitLimitMs: 60000, log: () => {} });
  assert.equal(recovered.slot, 1);
  assert.equal(recovered.releaseSync(), true);
});

test('unreadable processes count only through a counted parent, including a cached orphan', linuxCustody, async () => {
  const home = heavyHome('custody-parents');
  const procRoot = path.join(home, 'proc');
  const token = 'a'.repeat(32);
  const proc = (pid, parent, environment) => {
    const dir = path.join(procRoot, String(pid));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'stat'), `${pid} (fixture) S ${parent} ${Array(17).fill('0').join(' ')} ${pid}\n`);
    if (environment === null) fs.mkdirSync(path.join(dir, 'environ'));
    else fs.writeFileSync(path.join(dir, 'environ'), environment);
  };
  proc(10001, 1, `HB_HEAVY_CUSTODY=${token}\0`);
  proc(10002, 10001, null);
  proc(10003, 1, null);
  const dir = lockDir(home);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, slotName(1));
  const record = { version: 2, slot: 1, pid: process.pid, start: processStart(process.pid), project: '/work/parents', run: 'parents', custody: token, released: true, supervisor: { pid: process.pid, start: processStart(process.pid) } };
  fs.writeFileSync(file, JSON.stringify(record));
  const env = heavyEnv(home, 'parent-test', { HB_TEST_PROC_ROOT: procRoot, HB_TEST_HEAVY_CHECK_WAIT_MS: '250' });
  const log = [];
  // The counted processes keep the waiter waiting past its bound; it neither reclaims nor runs without a slot.
  const pending = acquireHeavyCheck({ env, log: (s) => log.push(s) });
  await waitFor(() => log.some((t) => /still waiting after 250 ms/.test(t)), 'the waiter to report its wait');
  assert.match(log.join('\n'), /custody held by pid 10001, 10002/);
  assert.match(log.join('\n'), /waiting until a slot is free/);
  assert.doesNotMatch(log.join('\n'), /10003|running without a slot/);
  fs.writeFileSync(path.join(procRoot, '10001', 'environ'), '');
  fs.writeFileSync(file, JSON.stringify({ ...record, supervisor: { pid: 2147483647, start: 1 } }));
  const reclaimed = await pending;
  assert.equal(reclaimed.slot, 1);
  assert.match(log.join('\n'), /reclaimed slot 1/);
  assert.equal(reclaimed.releaseSync(), true, log.join('\n'));
});

test('a nested heavy check without a slot does not inherit the outer custody', linuxCustody, async () => {
  const { runHostCheck } = await import('../src/integrate.mjs');
  const home = heavyHome('custody-nested-off');
  const p = gateProject('custody-nested-off');
  const marker = path.join(p.repo, 'marker.txt');
  const script = path.join(p.repo, 'marker.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, process.env.HB_HEAVY_CUSTODY ?? 'none');`);
  const command = withNode(script);
  const env = heavyEnv(home, 'nested', { HB_HEAVY_CHECKS: '0', HB_HEAVY_CUSTODY: 'outer-marker' });
  p.write('checks.json', { nested: command });
  const gate = runGate(p.repo, p.out, env);
  assert.equal(gate.status, 0, gate.stderr);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'none');
  fs.writeFileSync(marker, 'not-run');
  const host = runHostCheck(command, { cwd: p.repo, project: p.repo, run: 'nested', env });
  assert.equal(host.exitCode, 0, host.output);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'none');
});

test('a scan that loses a listed process cannot establish settled custody', linuxCustody, async () => {
  for (const missing of ['stat', 'environ']) {
    const home = heavyHome(`custody-race-${missing}`);
    const proc = path.join(home, 'proc', '12345');
    fs.mkdirSync(proc, { recursive: true });
    const stat = '12345 (fixture) S 1 ' + Array(17).fill('0').join(' ') + ' 12345\n';
    if (missing !== 'stat') fs.writeFileSync(path.join(proc, 'stat'), stat);
    if (missing !== 'environ') fs.writeFileSync(path.join(proc, 'environ'), '');
    const env = heavyEnv(home, 'race', { HB_TEST_PROC_ROOT: path.join(home, 'proc'), HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '300', HB_TEST_HEAVY_CHECK_WAIT_MS: '350' });
    const holder = await acquireHeavyCheck({ env, log: () => {} });
    if (missing === 'stat') fs.writeFileSync(path.join(proc, 'environ'), `HB_HEAVY_CUSTODY=${holder.custody}\0`);
    assert.equal(holder.supervise({ pid: 2147483647, start: 1 }), true);
    assert.equal(holder.releaseSync(), false, `${missing} vanished during both scans`);
    const logs = [];
    const blocked = await acquireHeavyCheck({ env, log: (s) => logs.push(s) });
    assert.equal(blocked.fallback, true);
    assert.match(logs.join('\n'), /process list changed during scan/);
    assert.ok(fs.existsSync(holder.file));
    fs.writeFileSync(path.join(proc, missing), missing === 'stat' ? stat : '');
    fs.writeFileSync(path.join(proc, 'environ'), '');
    const reclaimed = await acquireHeavyCheck({ env, waitLimitMs: 5000, log: (s) => logs.push(s) });
    assert.equal(reclaimed.slot, 1);
    assert.match(logs.join('\n'), /reclaimed slot 1/);
    assert.equal(reclaimed.releaseSync(), true);
  }
});

test('a failed supervisor registration bypasses custody without marking the supervisor or check', preloadCustody, async () => {
  const { runHostCheck } = await import('../src/integrate.mjs');
  for (const kind of ['gate', 'host', 'gate-unremovable', 'host-unremovable']) {
    const home = heavyHome(`custody-write-${kind}`);
    const p = gateProject(`custody-write-${kind}`);
    const probe = path.join(p.dir, 'probe.json');
    const result = path.join(p.repo, 'marker.json');
    const preload = path.join(p.dir, 'fail-rename.cjs');
    const slotFile = path.join(lockDir(home), slotName(1));
    fs.writeFileSync(preload, `const fs = require('node:fs');
const rename = fs.renameSync, remove = fs.rmSync;
fs.renameSync = function(from, to) {
  if (to === ${JSON.stringify(slotFile)} && String(from).endsWith('.tmp')) {
    const meta = JSON.parse(fs.readFileSync(from, 'utf8'));
    const env = fs.readFileSync('/proc/' + meta.supervisor.pid + '/environ', 'utf8');
    fs.writeFileSync(${JSON.stringify(probe)}, JSON.stringify({ marked: env.split('\\0').includes('HB_HEAVY_CUSTODY=' + meta.custody), supervisor: meta.supervisor }));
    throw Object.assign(new Error('synthetic full disk'), {code: 'ENOSPC'});
  }
  return rename.apply(this, arguments);
};
fs.rmSync = function(file) {
  if (${kind.endsWith('unremovable')} && file === ${JSON.stringify(slotFile)}) throw Object.assign(new Error('synthetic unlink failure'), {code: 'EACCES'});
  return remove.apply(this, arguments);
};`);
    const script = path.join(p.repo, 'check.mjs');
    fs.writeFileSync(script, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(result)}, JSON.stringify({marker: process.env.HB_HEAVY_CUSTODY ?? null, slot: fs.existsSync(${JSON.stringify(slotFile)})}));`);
    const command = withNode(script);
    const env = heavyEnv(home, kind, { NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${JSON.stringify(preload)}`].filter(Boolean).join(' ') });
    if (kind.startsWith('host')) {
      const r = runHostCheck(command, { cwd: p.repo, project: p.repo, run: kind, env });
      assert.equal(r.exitCode, 0, r.output);
    } else {
      p.write('checks.json', { check: command });
      const r = runGate(p.repo, p.out, env);
      assert.equal(r.status, 0, r.stderr);
      if (kind === 'gate-unremovable') assert.match(r.stderr, /slot was kept; the check runs without a slot/);
    }
    const observed = JSON.parse(fs.readFileSync(probe));
    assert.equal(observed.marked, false, kind);
    assert.notEqual(startTimeOf(observed.supervisor.pid), String(observed.supervisor.start), 'the supervisor ended before the caller returned');
    if (kind.endsWith('unremovable')) {
      assert.deepEqual(JSON.parse(fs.readFileSync(result)), { marker: null, slot: true });
      assert.equal(fs.existsSync(slotFile), true);
    } else {
      assert.deepEqual(JSON.parse(fs.readFileSync(result)), { marker: null, slot: false }, kind);
    }
  }
});

test('a leaf failing before readiness ends the host fixture and its bridge', linuxCustody, async () => {
  const home = heavyHome('custody-leaf-failure');
  const p = gateProject('custody-leaf-failure');
  const fixture = custodyFixture(p, false, true);
  const host = path.join(p.dir, 'host-failure.mjs');
  const record = path.join(p.dir, 'host-failure-pid.json');
  fs.writeFileSync(host, `import fs from 'node:fs';
import { runHostCheck } from ${JSON.stringify(path.join(root, 'src/integrate.mjs'))};
const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({pid: process.pid, start: stat[19]}));
const r = runHostCheck(${JSON.stringify(fixture.command)}, {cwd: ${JSON.stringify(p.repo)}, project: ${JSON.stringify(p.repo)}, run: 'leaf-failure', env: process.env});
process.exitCode = r.exitCode;`);
  const child = spawn(process.execPath, [host], { cwd: p.repo, env: heavyEnv(home, 'leaf-failure'), stdio: 'ignore', windowsHide: true });
  const done = new Promise((resolve) => child.on('exit', resolve));
  try {
    const status = await done;
    assert.equal(status, 1);
    assert.equal(fs.existsSync(fixture.ready), false);
    for (const file of fixture.records) {
      const { pid, start } = JSON.parse(fs.readFileSync(file));
      assert.notEqual(startTimeOf(pid), start, `fixture pid ${pid} must have ended`);
    }
  } finally {
    try {
      await cleanupCustody(fixture);
      await waitFor(() => child.exitCode !== null || child.signalCode !== null, 'failed host fixture to finish');
      await done;
      await cleanupCustody(fixture);
    } finally { await cleanupRecordedChild(child, record); }
  }
});

test('a slow custody scan is cached from completion and clean observations stay spaced', linuxCustody, async () => {
  const home = heavyHome('custody-slow-scan');
  const proc = path.join(home, 'proc', '12345');
  fs.mkdirSync(proc, { recursive: true });
  const environ = path.join(proc, 'environ');
  fs.writeFileSync(environ, '');
  fs.writeFileSync(path.join(proc, 'stat'), '12345 (fixture) S 1 ' + Array(17).fill('0').join(' ') + ' 12345\n');
  const env = heavyEnv(home, 'slow-scan', { HB_TEST_PROC_ROOT: path.dirname(proc), HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '0' });
  const holder = await acquireHeavyCheck({ env, log: () => {} });
  assert.equal(holder.supervise({ pid: 2147483647, start: 1 }), true);
  const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
  const read = fs.readFileSync;
  let clock = 1000, scans = 0;
  try {
    Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
    fs.readFileSync = function(file, ...args) {
      if (file === environ) { scans++; clock += 150; }
      return read.call(this, file, ...args);
    };
    assert.equal(holder.releaseSync(), false);
    assert.equal(scans, 1, 'one slow scan must be reused for the whole release');
    assert.equal(holder.releaseSync(), false);
    assert.equal(scans, 1, 'a completed scan younger than 100 ms is reused');
    clock += 100;
    assert.equal(holder.releaseSync(), true);
    assert.equal(scans, 2);
  } finally {
    fs.readFileSync = read;
    if (descriptor) Object.defineProperty(performance, 'now', descriptor);
    else delete performance.now;
  }
});

test('a newly observed zombie leads to a new process list and keeps a clean custody scan', linuxCustody, async () => {
  for (const unreadable of [true, false]) {
    const home = heavyHome('custody-zombie');
    const proc = path.join(home, 'proc');
    fs.mkdirSync(proc);
    const env = heavyEnv(home, 'zombie', { HB_TEST_PROC_ROOT: proc, HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '0' });
    const holder = await acquireHeavyCheck({ env, log: () => {} });
    assert.equal(holder.supervise({ pid: 2147483647, start: 1 }), true);
    const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
    let clock = 1000;
    try {
      Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
      assert.equal(holder.releaseSync(), false, 'first clean observation');
      const zombie = path.join(proc, '12345');
      fs.mkdirSync(zombie);
      if (unreadable) fs.mkdirSync(path.join(zombie, 'environ'));
      else fs.writeFileSync(path.join(zombie, 'environ'), '');
      fs.writeFileSync(path.join(zombie, 'stat'), '12345 (fixture) Z 1 ' + Array(17).fill('0').join(' ') + ' 12345\n');
      clock += 100;
      const list = fs.readdirSync;
      let lists = 0;
      fs.readdirSync = function(folder, ...args) { if (folder === proc) lists++; return list.call(this, folder, ...args); };
      try { assert.equal(holder.releaseSync(), true, 'the clean observation before the zombie still counts'); }
      finally { fs.readdirSync = list; }
      assert.equal(lists, 2, 'what the zombie may have forked after the first list is looked for in a second one');
      const next = await acquireHeavyCheck({ env, log: () => {} });
      assert.equal(next.supervise({ pid: 2147483647, start: 1 }), true);
      assert.equal(next.releaseSync(), false, 'first clean observation beside the unchanged zombie');
      clock += 100;
      assert.equal(next.releaseSync(), true, 'an unchanged zombie does not block custody forever');
    } finally {
      if (descriptor) Object.defineProperty(performance, 'now', descriptor);
      else delete performance.now;
    }
  }
});

// Under process churn most scans lose a process, so a release that made one attempt per 200 ms poll ran out of its
// stop wait and kept a slot nothing held. Fourteen lost reads outlast the 2 s wait at one scan per poll (ten polls).
test('a release repeats a scan that lost a process, so churn does not use up its stop wait', linuxCustody, async () => {
  const home = heavyHome('custody-churn');
  const proc = path.join(home, 'proc', '12345');
  fs.mkdirSync(proc, { recursive: true });
  const environ = path.join(proc, 'environ');
  fs.writeFileSync(environ, '');
  fs.writeFileSync(path.join(proc, 'stat'), '12345 (fixture) S 1 ' + Array(17).fill('0').join(' ') + ' 12345\n');
  const env = heavyEnv(home, 'churn', { HB_TEST_PROC_ROOT: path.dirname(proc), HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '2000' });
  const holder = await acquireHeavyCheck({ env, log: () => {} });
  assert.equal(holder.supervise({ pid: 2147483647, start: 1 }), true);
  const read = fs.readFileSync;
  let lost = 0;
  try {
    fs.readFileSync = function(file, ...args) {
      if (file === environ && lost < 14) { lost++; throw Object.assign(new Error('the process ended'), { code: 'ENOENT' }); }
      return read.call(this, file, ...args);
    };
    assert.equal(holder.releaseSync(), true, 'two clean scans 100 ms apart settle the custody');
    assert.equal(lost, 14);
    assert.equal(fs.existsSync(holder.file), false);
  } finally { fs.readFileSync = read; }
});

// DH-2710: a made-up process list that changes at every listing, as /proc does on a busy machine: `ends(next)` names the
// process that ends right after the list was read, so a scan meets it gone, or ended and uncollected.
function changingProcs(home, uncollected) {
  const dir = path.join(home, 'proc');
  fs.mkdirSync(dir);
  let last = 20000;
  const stat = (pid, state) => fs.writeFileSync(path.join(dir, String(pid), 'stat'), `${pid} (fixture) ${state} 1 ${Array(17).fill('0').join(' ')} ${pid}\n`);
  return {
    dir,
    start(environ) {
      const pid = ++last;
      fs.mkdirSync(path.join(dir, String(pid)));
      fs.writeFileSync(path.join(dir, String(pid), 'environ'), environ);
      stat(pid, 'S');
      return pid;
    },
    end(pid) {
      if (!uncollected) return fs.rmSync(path.join(dir, String(pid)), { recursive: true });
      fs.writeFileSync(path.join(dir, String(pid), 'environ'), '');
      stat(pid, 'Z');
    },
    // Runs action with `change` called after every listing of the made-up folder.
    during(change, action) {
      const list = fs.readdirSync;
      fs.readdirSync = function(folder, ...args) {
        const names = list.call(this, folder, ...args);
        if (folder === dir) change();
        return names;
      };
      try { return action(); } finally { fs.readdirSync = list; }
    },
  };
}

test('a finished check gives its slot back while in every pass a process of the machine ends', linuxCustody, async (t) => {
  for (const uncollected of [false, true]) await t.test(uncollected ? 'uncollected' : 'vanished', async () => {
    const home = heavyHome('custody-busy');
    const procs = changingProcs(home, uncollected);
    const strangers = [1, 2, 3].map(() => procs.start('PATH=/usr/bin\0'));
    const logs = [];
    const holder = await acquireHeavyCheck({ env: heavyEnv(home, 'busy', { HB_TEST_PROC_ROOT: procs.dir, HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '2000' }), log: (s) => logs.push(s) });
    assert.equal(holder.supervise({ pid: 2147483647, start: 1 }), true);
    // The oldest process ends and a new one starts: a scan reads the oldest last, so it always meets it ended.
    const churn = () => { procs.end(strangers.shift()); strangers.push(procs.start('PATH=/usr/bin\0')); };
    assert.equal(procs.during(churn, () => holder.releaseSync()), true, logs.join('\n'));
    assert.equal(fs.existsSync(holder.file), false);
  });
});

test('a process of the check whose parent ends while the list is read keeps the slot', linuxCustody, async (t) => {
  for (const uncollected of [false, true]) await t.test(uncollected ? 'uncollected' : 'vanished', async () => {
    const home = heavyHome('custody-chain');
    const procs = changingProcs(home, uncollected);
    const logs = [];
    const holder = await acquireHeavyCheck({ env: heavyEnv(home, 'chain', { HB_TEST_PROC_ROOT: procs.dir, HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '1000' }), log: (s) => logs.push(s) });
    assert.equal(holder.supervise({ pid: 2147483647, start: 1 }), true);
    const marked = `HB_HEAVY_CUSTODY=${holder.custody}\0`;
    let living = procs.start(marked), left = 4;
    const chain = () => { if (left-- > 0) { const parent = living; living = procs.start(marked); procs.end(parent); } };
    assert.equal(procs.during(chain, () => holder.releaseSync()), false);
    assert.ok(left < 0, 'the whole chain ran');
    assert.match(logs.join('\n'), new RegExp(`slot 1 kept; .*; live: pid ${living}$`, 'm'));
    assert.equal(fs.existsSync(holder.file), true);
  });
});

test('host registration excludes reclaim until its slot update completes', preloadCustody, async () => {
  const home = heavyHome('custody-registration-race');
  const proc = path.join(home, 'proc');
  fs.mkdirSync(proc);
  const dir = lockDir(home);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, slotName(1));
  const custody = 'b'.repeat(32);
  const held = { pid: process.pid, start: processStart(process.pid) + 1, slot: 1, custody };
  const record = { version: 2, ...held, project: '/work/race', run: 'race' };
  fs.writeFileSync(file, JSON.stringify(record));
  const ready = path.join(home, 'ready.json'), proceed = path.join(home, 'proceed');
  const preload = path.join(home, 'pause.cjs'), handoff = path.join(home, 'handoff.json');
  fs.writeFileSync(preload, `const fs = require('node:fs'); const rename = fs.renameSync;
fs.renameSync = function(from, to) {
  if (to === ${JSON.stringify(file)}) {
    const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
    fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify({pid: process.pid, start: stat[19]}));
    while (!fs.existsSync(${JSON.stringify(proceed)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  return rename.apply(this, arguments);
};`);
  const runner = path.join(root, 'components/backlog/lib/heavy-check-run.mjs');
  const env = heavyEnv(home, 'race', { HB_TEST_PROC_ROOT: proc, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${JSON.stringify(preload)}`].filter(Boolean).join(' ') });
  const child = spawn(process.execPath, [runner, file, JSON.stringify(held), handoff, `"${process.execPath}" -e 0`], { env, stdio: 'ignore', windowsHide: true });
  const done = new Promise((resolve) => child.on('close', resolve));
  let contender = null;
  try {
    await waitFor(() => fs.existsSync(ready), 'host registration to pause');
    const logs = [];
    // The contender waits while the registration is in progress: it neither reclaims nor runs without a slot.
    contender = acquireHeavyCheck({ env, waitLimitMs: 700, pollMs: 100, log: (text) => logs.push(text) });
    await waitFor(() => logs.some((t) => /still waiting after 700 ms/.test(t)), 'the contender to report its wait');
    assert.doesNotMatch(logs.join('\n'), /reclaimed slot|running without a slot/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), record);
    fs.writeFileSync(proceed, '');
    assert.equal(await done, 0);
    assert.equal(JSON.parse(fs.readFileSync(handoff)).note, null, 'the registration completed');
    // Only once the registration is done and its supervisor and group are gone is the slot reclaimed.
    const got = await contender;
    assert.equal(got.slot, 1);
    assert.match(logs.join('\n'), /reclaimed slot 1/);
    assert.equal(got.releaseSync(), true);
  } finally {
    fs.writeFileSync(proceed, '');
    if (contender) await Promise.race([contender.then((got) => got.releaseSync()), new Promise((resolve) => setTimeout(resolve, 5000))]).catch(() => {});
    await cleanupRecordedChild(child, ready);
    await done;
  }
});

test('stale guard recovery excludes a concurrent registration or reclaim', linuxCustody, async () => {
  const home = heavyHome('guard-recovery');
  const file = path.join(home, 'slot-1.lock');
  const marker = `${file}.custody-reclaim`;
  const ready = path.join(home, 'ready'), record = path.join(home, 'child.json'), proceed = path.join(home, 'proceed'), result = path.join(home, 'result');
  fs.writeFileSync(marker, JSON.stringify({ pid: 2147483647, start: 1 }));
  const helper = path.join(home, 'recovery.mjs');
  fs.writeFileSync(helper, `import fs from 'node:fs';
import { withSlotGuard } from ${JSON.stringify(pathToFileURL(path.join(root, 'components/workflows/.shared/heavy-checks.mjs')).href)};
const read = fs.readFileSync; let paused = false;
const stat = read.call(fs, '/proc/self/stat', 'utf8').split(') ').pop().split(' ');
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({pid: process.pid, start: stat[19]}));
fs.readFileSync = function(file, ...args) {
  const value = read.call(this, file, ...args);
  if (file === ${JSON.stringify(marker)} && !paused) {
    paused = true;
    fs.writeFileSync(${JSON.stringify(ready)}, '');
    const deadline = performance.now() + 60000;
    while (!fs.existsSync(${JSON.stringify(proceed)}) && performance.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  return value;
};
const acquired = withSlotGuard(${JSON.stringify(file)}, () => true);
fs.writeFileSync(${JSON.stringify(result)}, JSON.stringify(acquired));`);
  const child = spawn(process.execPath, [helper], { env: heavyEnv(home, 'recovery'), stdio: 'ignore', windowsHide: true });
  const done = new Promise((resolve) => child.on('close', resolve));
  try {
    await waitFor(() => fs.existsSync(ready), 'recovery to read the stale marker');
    assert.equal(withSlotGuard(file, () => true), false, 'another client cannot replace the marker while recovery is in progress');
    fs.writeFileSync(proceed, '');
    assert.equal(await done, 0);
    assert.equal(JSON.parse(fs.readFileSync(result)), true);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(withSlotGuard(file, () => true), true);
    fs.writeFileSync(marker, JSON.stringify({ pid: 2147483647, start: 1 }));
    fs.writeFileSync(`${marker}.reclaim`, JSON.stringify({ pid: 2147483647, start: 1 }));
    assert.equal(withSlotGuard(file, () => true), true, 'an abandoned recovery guard is itself recovered');
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(`${marker}.reclaim`), false);
  } finally {
    fs.writeFileSync(proceed, '');
    await cleanupRecordedChild(child, record);
    await done;
  }
});

test('a version-1 host releases its slot after transient registration and unlink failures', preloadCustody, async () => {
  const { runHostCheck } = await import('../src/integrate.mjs');
  const home = heavyHome('host-v1-transient');
  const p = gateProject('host-v1-transient');
  const slot = path.join(lockDir(home), slotName(1));
  const preload = path.join(p.dir, 'fail-registration.cjs');
  const ran = path.join(p.repo, 'ran');
  fs.writeFileSync(preload, `const fs = require('node:fs'); const rename = fs.renameSync, remove = fs.rmSync;
fs.renameSync = function(from, to) { if (to === ${JSON.stringify(slot)}) throw Object.assign(new Error('transient rename'), {code: 'EACCES'}); return rename.apply(this, arguments); };
fs.rmSync = function(file) { if (file === ${JSON.stringify(slot)}) throw Object.assign(new Error('transient unlink'), {code: 'EACCES'}); return remove.apply(this, arguments); };`);
  const script = path.join(p.repo, 'check.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(ran)}, '');`);
  const env = heavyEnv(home, 'v1', { NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${JSON.stringify(preload)}`].filter(Boolean).join(' ') });
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' });
    const r = runHostCheck(withNode(script), { cwd: p.repo, project: p.repo, run: 'v1', env });
    assert.equal(r.exitCode, 1);
    assert.equal(fs.existsSync(ran), false, 'a version-1 check is not started when its slot cannot be removed');
    assert.equal(fs.existsSync(slot), false, 'the holder releases after storage recovers');
  } finally { Object.defineProperty(process, 'platform', platform); }
});

test('a legacy reclaim marker cannot dislodge a version-2 registration guard', linuxCustody, () => {
  const home = heavyHome('guard-legacy');
  const file = path.join(home, 'slot-1.lock');
  const oldMarker = `${file}.reclaim`;
  assert.equal(withSlotGuard(file, () => {
    fs.writeFileSync(oldMarker, JSON.stringify({ pid: 2147483647, start: 1 }));
    fs.rmSync(oldMarker);
    assert.equal(withSlotGuard(file, () => true), false);
    return true;
  }), true);
});

// DH-1241: every check a gate runs, the runner and a host check run under a held slot and say so with HB_HEAVY_ADMITTED.
const ADMITTED = ADMITTED_ENV;
const CUSTODY = 'HB_HEAVY_CUSTODY';
// DH-1644: a check under a held slot also carries its worker budget, max(1, floor(cores / limit)); a check without one, none.
// DH-1990: the check that holds the only taken slot of its lock folder gets at least floor(cores * 0.6).
const WORKERS = 'HB_HEAVY_WORKERS';
const budget = (limit, cores = os.availableParallelism()) => String(Math.max(1, Math.floor(cores / limit), Math.floor(cores * 0.6)));
// DH-2832: a landing's check gets at least floor(cores * 0.9); its case is skipped on Windows, where the share stays 0.6.
const landingBudget = (limit, cores = os.availableParallelism()) => String(Math.max(1, Math.floor(cores / limit), Math.floor(cores * 0.9)));
const linux = process.platform === 'linux';
// One line of a test's slot environment: the marker, and whether a custody token came with it.
const slotEnv = (labelExpr) => `JSON.stringify({ label: ${labelExpr}, admitted: process.env.${ADMITTED} ?? null, custody: !!process.env.${CUSTODY}, workers: process.env.${WORKERS} ?? null })`;
const probed = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// A held slot of a scratch store: a lock file that names this live test process.
function holdSlot(home) {
  const lockFile = path.join(lockDir(home), slotName(1));
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({ version: 1, slot: 1, pid: process.pid, start: processStart(process.pid), project: '/work/holder', run: 'holder-run', at: new Date().toISOString() }));
  return lockFile;
}
const cleanEnv = (env) => Object.fromEntries(Object.entries(env).filter(([k, v]) => v !== undefined && k !== ADMITTED && k !== CUSTODY && k !== WORKERS));

test('the runner takes a slot unless it is named admitted, names its test process admitted, and keeps an outer custody token', { skip: process.versions.bun && "under Bun: the case runs the suite runner, which starts Node's test runner (node --test) that Bun's runner does not replace" }, async () => {
  const home = heavyHome('runner');
  const holder = holdSlot(home);
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-heavy-runner-'));
  const probe = path.join(dir, 'probe.log');
  const fixture = path.join(dir, 'fixture');
  fs.mkdirSync(path.join(fixture, 'test'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'test', 'probe.test.mjs'), `import fs from 'node:fs';\nimport test from 'node:test';\ntest('probed', () => { fs.appendFileSync(${JSON.stringify(probe)}, ${slotEnv("'test'")} + '\\n'); });\n`);
  const launch = (name, extra = {}) => {
    const env = { ...cleanEnv(process.env), HB_HOME: home, HB_HEAVY_CHECKS: '1', HB_TEST_TMP: path.join(dir, name), HB_TEST_HEAVY_CHECK_WAIT_MS: '20000', ...extra };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_OPTIONS;
    const child = spawn(process.execPath, [path.join(root, 'test/run-suite.mjs')], { cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.resume();
    return { child, stderr: () => stderr, done: new Promise((resolve) => child.on('exit', (status) => resolve({ status, stderr }))) };
  };
  // Not named admitted: the run waits while the only slot is held, and starts its tests only after the holder lets go.
  // Its release confirms its finished test processes are gone by a custody scan; on the machine's whole /proc another
  // suite's process churn can interrupt every scan for the release's 5 s and keep the slot, so the scan reads an empty
  // process list, which is what the runner's custody holds once its tests have exited: no machine load decides it.
  const procRoot = path.join(dir, 'proc');
  fs.mkdirSync(procRoot);
  const waiting = launch('waits', { HB_TEST_PROC_ROOT: procRoot });
  try {
    await waitFor(() => waiting.stderr().includes('waiting for a slot'), 'the runner to wait for the slot');
    assert.deepEqual(probed(probe), [], 'no test started while the slot was held');
    fs.rmSync(holder);
    const res = await waiting.done;
    assert.equal(res.status, 0, res.stderr);
  } finally { stop(waiting.child); }
  assert.deepEqual(probed(probe).map((r) => r.admitted), ['1'], 'the test process of an admitted run carries the marker');
  assert.deepEqual(fs.readdirSync(lockDir(home)), [], 'the runner released its slot');
  // Named admitted: no second slot, so the tests start while another run holds the only one.
  fs.rmSync(probe);
  holdSlot(home);
  // An outer worker budget is honoured by the runner but not handed to its test process (DH-1644).
  const res = await launch('admitted', { [ADMITTED]: '1', [WORKERS]: '3' }).done;
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /waiting for a slot/);
  assert.deepEqual(probed(probe).map((r) => [r.admitted, r.workers]), [['1', null]]);
  assert.equal(fs.existsSync(path.join(lockDir(home), slotName(1))), true, 'the holder kept its slot');
  // An outer custody token counts as admitted too, and the test process keeps it.
  fs.rmSync(probe);
  const custody = await launch('custody', { [CUSTODY]: 'a'.repeat(32) }).done;
  assert.equal(custody.status, 0, custody.stderr);
  assert.deepEqual(probed(probe).map((r) => [r.admitted, r.custody]), [['1', true]]);
});

// The slot folder below an hb home, and what the records of the slots held while a command runs say about `short`
// (DH-1667): the gate holds one slot at a time, so a check sees its own record.
const SLOT_FOLDER = path.relative('/home', lockDirectory({ HB_HOME: '/home' }));
const slotShort = `(() => { const fs = require('fs'), path = require('path'), dir = path.join(process.env.HB_HOME ?? '', ${JSON.stringify(SLOT_FOLDER)}); try { return fs.readdirSync(dir).filter((n) => /^slot-\\d+\\.lock$/.test(n)).map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')).short ?? null); } catch { return []; } })()`;

// One repository for the gate-path cases: the quick and full tiers and a single-test command that passes at the claim
// baseline and fails at the head. Every command appends its slot environment and its slot's `short` to one log.
function tierProject(name) {
  const p = gateProject(name);
  const log = path.join(p.dir, 'checks.log');
  const git = (...a) => { const r = spawnSync('git', a, { cwd: p.repo, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const note = (labelExpr) => `require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ ...JSON.parse(${slotEnv(labelExpr)}), short: ${slotShort} }) + '\\n');`;
  const file = (n, text) => fs.writeFileSync(path.join(p.repo, n), text);
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(p.repo, '.git/info/exclude'), '.archon/\n.harness/\n');
  file('state', 'baseline');
  file('quick.cjs', note("'quick'"));
  file('suite.cjs', `${note("'full'")} require('fs').writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'one', status: 'failed' }])); process.exit(1);`);
  file('one.cjs', `const fs = require('fs'); const base = fs.readFileSync('state', 'utf8') === 'baseline'; ${note(`process.cwd() === ${JSON.stringify(p.repo)} ? 'isolated' : 'baseline'`)} if (process.cwd() !== ${JSON.stringify(p.repo)}) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: process.argv[2], status: base ? 'passed' : 'failed' }])); process.exit(base ? 0 : 1);`);
  git('add', 'state', 'quick.cjs', 'suite.cjs', 'one.cjs');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'claim baseline');
  const claim = git('rev-parse', 'HEAD');
  file('state', 'changed');
  git('add', 'state');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'implementation');
  const node = (...a) => [process.execPath, ...a];
  p.write('checks.json', {});
  p.write('identity.json', { release: 'r1' });
  p.write('check-tiers.json', { quick: { quick: node('quick.cjs') }, full: { full: node('suite.cjs') }, singleTest: node('one.cjs', '{test}') });
  fs.mkdirSync(path.join(p.repo, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(p.repo, '.harness/active.json'), JSON.stringify({ release: 'r1' }));
  fs.mkdirSync(path.join(p.repo, '.archon/workflows/hornbook/hornbook-task'), { recursive: true });
  fs.writeFileSync(path.join(p.repo, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), 'workflow');
  const task = `Backlog task DH-1 (version abcdef012345): test\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done\n\nClaim baseline: ${claim}`;
  return { ...p, log, claim, git, task, node };
}

test('every check the gate runs takes a slot and runs admitted: the implement quick tier, the full tier, the baseline single test and the isolated rerun; only the full check is not short', async () => {
  const home = heavyHome('tiers');
  const p = tierProject('tiers');
  const env = heavyEnv(home, 'run-tiers', { HB_TEST_CHECK_GRACE_MS: '0' });
  const prov = spawnSync(process.execPath, [GATE, 'provenance', p.out, 'run-tiers', 'hornbook-task', p.task], { cwd: p.repo, encoding: 'utf8', env, windowsHide: true });
  assert.equal(prov.status, 0, prov.stderr);
  // The only slot is held: the implement quick check waits for it and starts once it is released.
  const holder = holdSlot(home);
  const gate = startGate(p.repo, p.out, env, 'implement');
  try {
    await waitFor(() => gate.output().stderr.includes('waiting for a slot'), 'the implement check to wait for the slot');
    assert.deepEqual(probed(p.log), [], 'the quick check did not run beside the held slot');
    fs.rmSync(holder);
    const res = await gate.done;
    assert.equal(res.status, 0, res.stdout + res.stderr);
  } finally { stop(gate.child); }
  assert.deepEqual(probed(p.log), [{ label: 'quick', admitted: '1', custody: linux, workers: budget(1), short: [true] }]);
  // The failing full check, its isolated rerun and its baseline run each take a slot of their own; the full check is long.
  fs.rmSync(p.log);
  const verify = runGate(p.repo, p.out, env, 'verify');
  assert.equal(verify.status, 1, verify.stdout + verify.stderr);
  assert.deepEqual(probed(p.log).map((r) => [r.label, r.admitted, r.custody, r.workers, r.short]), [['full', '1', linux, budget(1), [false]], ['isolated', '1', linux, budget(1), [true]], ['baseline', '1', linux, budget(1), [true]]]);
  assert.deepEqual(fs.readdirSync(lockDir(home)), [], verify.stderr);
  // With the limit off there is no slot, and a marker or budget in the gate's own environment never reaches a check.
  fs.rmSync(p.log);
  const off = runGate(p.repo, p.out, { ...env, HB_HEAVY_CHECKS: '0', [ADMITTED]: '1', [CUSTODY]: 'outer-marker', [WORKERS]: '99' }, 'implement');
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.deepEqual(probed(p.log), [{ label: 'quick', admitted: null, custody: false, workers: null, short: [] }]);
  // The budget follows the limit the slot was taken under: the project's hornbook.json heavyChecks 3 over machine.json 1.
  fs.rmSync(p.log);
  fs.mkdirSync(path.join(home, '.hornbook'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hornbook/machine.json'), JSON.stringify({ heavyChecks: 1 }));
  fs.writeFileSync(path.join(p.repo, 'hornbook.json'), JSON.stringify({ heavyChecks: 3 }));
  fs.appendFileSync(path.join(p.repo, '.git/info/exclude'), 'hornbook.json\n');
  const { HB_HEAVY_CHECKS: _, ...projectEnv } = env;
  const own = runGate(p.repo, p.out, projectEnv, 'implement');
  assert.equal(own.status, 0, own.stdout + own.stderr);
  assert.deepEqual(probed(p.log), [{ label: 'quick', admitted: '1', custody: linux, workers: budget(3), short: [true] }]);
});

// A tiered project's groom baseline runs its quick tier as a short check; without tiers it stays long (DH-1946).
test('the groom baseline checks run admitted: short with check tiers, long without', () => {
  const home = heavyHome('groom');
  for (const tiered of [false, true]) {
    const p = tierProject(`groom-${tiered}`);
    if (!tiered) { fs.rmSync(path.join(p.repo, SHARED, 'check-tiers.json')); p.write('checks.json', { quick: p.node('quick.cjs') }); }
    const art = path.join(p.dir, 'artifacts/runs/r1');
    fs.mkdirSync(art, { recursive: true });
    fs.writeFileSync(path.join(art, 'task.json'), JSON.stringify({ id: 'T-1', meta: { baseline: p.claim } }));
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ release: 'r1' }));
    fs.writeFileSync(path.join(art, 'run-input.json'), '[]');
    const env = heavyEnv(home, `groom-${tiered}`, { HB_TEST_GROOM_RETENTION_MS: '0', HB_TEST_CHECK_GRACE_MS: '0' });
    const res = spawnSync(process.execPath, [GATE, 'groom-baseline', art], { cwd: p.repo, encoding: 'utf8', env, windowsHide: true });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.deepEqual(probed(p.log), [{ label: 'quick', admitted: '1', custody: linux, workers: budget(1), short: [tiered] }], `tiered ${tiered}: ${res.stderr}`);
    assert.deepEqual(fs.readdirSync(lockDir(home)), [], res.stderr);
  }
});

test('a host check is named admitted while its host still holds the slot, and carries neither marker without one', { skip: process.platform === 'win32' && 'POSIX folder permissions' }, () => {
  const home = heavyHome('host-marker');
  const p = gateProject('host-marker');
  const log = path.join(p.dir, 'host.log');
  fs.writeFileSync(path.join(p.repo, 'probe.cjs'), `require('fs').appendFileSync(${JSON.stringify(log)}, ${slotEnv("'host'")} + '\\n');`);
  const command = `"${process.execPath}" "${path.join(p.repo, 'probe.cjs')}"`;
  const dir = lockDir(home);
  fs.mkdirSync(dir, { recursive: true });
  const lockFile = path.join(dir, slotName(1));
  const start = processStart(process.pid);
  const custody = 'b'.repeat(32);
  const lock = (extra = {}) => fs.writeFileSync(lockFile, JSON.stringify({ version: extra.custody ? 2 : 1, slot: 1, pid: process.pid, start, project: p.repo, run: 'host-run', at: new Date().toISOString(), ...extra }));
  const runner = path.join(root, 'components/backlog/lib/heavy-check-run.mjs');
  const outer = { ...process.env, HB_HOME: home, [ADMITTED]: '1', [CUSTODY]: 'outer-marker', [WORKERS]: '99' };
  const workers = landingBudget(heavyCheckSettings(outer).limit);
  const run = (held, env = outer, cwd = p.repo) => {
    fs.rmSync(log, { force: true });
    const res = spawnSync(process.execPath, [runner, lockFile, held ? JSON.stringify(held) : '', path.join(p.dir, 'handoff.json'), command], { cwd, encoding: 'utf8', env, windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    return probed(log).map((r) => [r.admitted, r.custody, r.workers]);
  };
  const held = { pid: process.pid, start, slot: 1 };
  // Registration succeeded: the marker, and the custody token a version-2 slot recorded.
  lock({ custody });
  assert.deepEqual(run({ ...held, custody }), [['1', true, workers]]);
  lock();
  assert.deepEqual(run(held), [['1', false, workers]]);
  // Registration failed but the host kept its slot (the slot folder cannot be written): the marker and no token.
  if (process.getuid?.() !== 0) {
    lock({ custody });
    fs.chmodSync(dir, 0o555);
    try { assert.deepEqual(run({ ...held, custody }), [['1', false, workers]]); } finally { fs.chmodSync(dir, 0o755); }
  }
  // No slot, a removed slot, or a slot that names another holder: neither marker nor budget, whatever the environment held.
  fs.rmSync(lockFile, { force: true });
  assert.deepEqual(run(null), [[null, false, null]]);
  assert.deepEqual(run({ ...held, custody }), [[null, false, null]]);
  lock({ custody: 'c'.repeat(32) });
  assert.deepEqual(run({ ...held, custody }), [[null, false, null]]);
  // The budget follows the limit the slot was taken under: the slot's project's hornbook.json heavyChecks 3 over
  // machine.json 1, also when the runner starts in another folder.
  fs.mkdirSync(path.join(home, '.hornbook'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hornbook/machine.json'), JSON.stringify({ heavyChecks: 1 }));
  fs.writeFileSync(path.join(p.repo, 'hornbook.json'), JSON.stringify({ heavyChecks: 3 }));
  const { HB_HEAVY_CHECKS: _, ...machineOnly } = outer;
  lock({ custody });
  assert.deepEqual(run({ ...held, custody }, machineOnly, p.dir), [['1', true, landingBudget(3)]]);
  holdSlots(home, 2);
  assert.deepEqual(run({ ...held, custody }, machineOnly, p.dir), [['1', true, landingBudget(3)]]);
});

test('a waiter keeps waiting while a live holder occupies the slot, however long, and takes it once it is free', async () => {
  const home = heavyHome('firm-wait');
  const holder = holdSlot(home);
  const log = [];
  const waiter = acquireHeavyCheck({ project: '/work/waiter', run: 'waiter', env: { HB_HOME: home, HB_HEAVY_CHECKS: '1', HB_TEST_HEAVY_CHECK_WAIT_MS: '150' }, log: (t) => log.push(t) });
  let settled = false;
  waiter.then(() => { settled = true; });
  await waitFor(() => log.filter((t) => t.startsWith('still waiting after')).length >= 2, 'two waiting reports');
  assert.equal(settled, false, 'the waiter is still waiting after the bound');
  assert.equal(log[0], 'waiting for a slot; held by /work/holder (run holder-run); waiting until a slot is free');
  assert.ok(log.every((t) => !t.includes('running without a slot')), log.join('\n'));
  fs.rmSync(holder);
  const slot = await waiter;
  assert.equal(slot.slot, 1);
  assert.equal(slot.fallback, false);
  await slot.release();
});

// DH-1484: waiting checks take a freed slot in the order they arrived. One slot, in-process waiters with a log callback.
const lineEnv = (home) => ({ HB_HOME: home, HB_HEAVY_CHECKS: '1', HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '60000' });
// Stress option (DH-1755): HB_TEST_LINE_STRESS=<runs> repeats each line case that many times in a row while one worker
// thread per core spins, for example
//   HB_TEST_LINE_STRESS=20 node --test --test-name-pattern='arrival order|place in line|clock step' test/check-limit.test.mjs
// Off by default and never part of npm test: the burner loads the whole machine, so only an operator runs it.
const LINE_STRESS_RUNS = /^[1-9]\d*$/.test(process.env.HB_TEST_LINE_STRESS ?? '') ? Number(process.env.HB_TEST_LINE_STRESS) : 0;
async function lineCase(body) {
  if (!LINE_STRESS_RUNS) return body();
  const burners = Array.from({ length: os.availableParallelism() }, () => new Worker('for (;;);', { eval: true }));
  try { for (let run = 0; run < LINE_STRESS_RUNS; run++) await body(); }
  finally { await Promise.all(burners.map((w) => w.terminate())); }
}
const settle = (promise, ms, label) => Promise.race([promise, new Promise((resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), ms).unref())]);

// After a failed assertion, empties the slot folder until every waiter is admitted and releases them all, so no wait
// outlives its test. After a passing test every waiter is already admitted and released, and this changes nothing.
async function drain(home, waiters) {
  let done = false;
  const all = Promise.allSettled(waiters).then((results) => { done = true; return results; });
  for (const deadline = Date.now() + 30000; !done && Date.now() < deadline;) {
    for (const name of fs.readdirSync(lockDir(home))) fs.rmSync(path.join(lockDir(home), name), { force: true });
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (done) for (const r of await all) if (r.status === 'fulfilled') r.value.releaseSync();
}

test('arrival order: three waiters take the freed slot in the order they began waiting', () => lineCase(async () => {
  const home = heavyHome('arrival-order');
  const holder = holdSlot(home);
  const admitted = [];
  const holders = {};
  const waiters = [];
  try {
    // A polls slowly and the later waiters quickly, so without the order a later waiter takes the freed slot first.
    for (const [name, pollMs] of [['A', 2000], ['B', 20], ['C', 20]]) {
      const log = [];
      waiters.push(acquireHeavyCheck({ project: `/work/${name}`, run: name, env: lineEnv(home), pollMs, waitLimitMs: 600000, log: (t) => log.push(t) })
        .then((h) => { holders[name] = h; admitted.push(name); return h; }));
      await waitFor(() => log.some((t) => t.startsWith('waiting for a slot')), `${name} to wait`);
    }
    fs.rmSync(holder);
    for (const [n, name] of ['A', 'B', 'C'].entries()) {
      await waitFor(() => admitted.length > n, `admission ${n + 1}`, 30000);
      assert.deepEqual(admitted, ['A', 'B', 'C'].slice(0, n + 1));
      assert.equal(holders[name].slot, 1);
      assert.equal(await holders[name].release(), true);
    }
    assert.deepEqual(fs.readdirSync(lockDir(home)), []);
  } finally { await drain(home, waiters); }
}));

test('dead waiter: a gone waiter recorded ahead of a live one does not hold the line, and its record is removed', async () => {
  const home = heavyHome('dead-waiter');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const start = process.platform === 'linux' ? await waitFor(() => processStart(child.pid), 'the helper process to appear') : null;
  child.kill('SIGKILL');
  await new Promise((resolve) => (child.exitCode === null && child.signalCode === null ? child.on('exit', resolve) : resolve()));
  await waitFor(() => !alive(child.pid), 'the dead helper to be reaped');
  fs.mkdirSync(lockDir(home), { recursive: true });
  const at = Date.now() - 60000;
  const gone = path.join(lockDir(home), `wait-${at}-${child.pid}-0123abcd.json`);
  fs.writeFileSync(gone, JSON.stringify({ pid: child.pid, start, project: '/work/gone', run: 'gone', at }));
  const waiters = [acquireHeavyCheck({ project: '/work/live', run: 'live', env: lineEnv(home), pollMs: 20, log: () => {} })];
  try {
    const h = await settle(waiters[0], 10000, 'the live waiter to take the free slot');
    assert.equal(h.slot, 1);
    assert.equal(fs.existsSync(gone), false, 'the gone record is removed');
    assert.equal(await h.release(), true);
    assert.deepEqual(fs.readdirSync(lockDir(home)), []);
  } finally { await drain(home, waiters); }
});

test('place in line: the waiting messages of the second of two waiters name the one waiter ahead of it', () => lineCase(async () => {
  const home = heavyHome('place-in-line');
  const holder = holdSlot(home);
  const first = [], second = [];
  const waiters = [acquireHeavyCheck({ project: '/work/first', run: 'first', env: lineEnv(home), pollMs: 20, waitLimitMs: 600000, log: (t) => first.push(t) })];
  try {
    await waitFor(() => first.length, 'the first waiter to wait');
    waiters.push(acquireHeavyCheck({ project: '/work/second', run: 'second', env: lineEnv(home), pollMs: 20, waitLimitMs: 100, log: (t) => second.push(t) }));
    await waitFor(() => second.some((t) => t.startsWith('still waiting after')), 'the second waiter to report again');
    assert.equal(second[0], 'waiting for a slot; held by /work/holder (run holder-run); waiting until a slot is free; 1 waiter ahead in line');
    assert.match(second.find((t) => t.startsWith('still waiting after')), /^still waiting after 100 ms; held by .*; waiting until a slot is free; 1 waiter ahead in line$/);
    assert.equal(first[0], 'waiting for a slot; held by /work/holder (run holder-run); waiting until a slot is free');
    fs.rmSync(holder);
    const a = await settle(waiters[0], 10000, 'the first waiter');
    assert.equal(await a.release(), true);
    const b = await settle(waiters[1], 10000, 'the second waiter');
    assert.equal(await b.release(), true);
    assert.deepEqual(fs.readdirSync(lockDir(home)), []);
  } finally { await drain(home, waiters); }
}));

// DH-1755: the wall clock can repeat a millisecond or step back between two arrivals, as it does under heavy load. The
// clock is injected: each waiter reads a later arrival as no later than the one before it, and the line keeps the order.
test('clock step: waiters that read the same or an earlier millisecond still queue behind the earlier arrivals', () => lineCase(async () => {
  const home = heavyHome('clock-step');
  const holder = holdSlot(home);
  const logs = [[], [], []];
  const waiters = [];
  const now = Date.now;
  try {
    for (const [n, at] of [1000000, 1000000, 999950].entries()) {
      Date.now = () => at;
      try { waiters.push(acquireHeavyCheck({ project: `/work/w${n}`, run: `w${n}`, env: lineEnv(home), pollMs: 20, waitLimitMs: 600000, log: (t) => logs[n].push(t) })); }
      finally { Date.now = now; }
    }
    assert.deepEqual(logs.map((log) => log[0]), [
      'waiting for a slot; held by /work/holder (run holder-run); waiting until a slot is free',
      'waiting for a slot; held by /work/holder (run holder-run); waiting until a slot is free; 1 waiter ahead in line',
      'waiting for a slot; held by /work/holder (run holder-run); waiting until a slot is free; 2 waiters ahead in line',
    ]);
    fs.rmSync(holder);
    for (const waiter of waiters) assert.equal(await (await settle(waiter, 10000, 'a waiter')).release(), true);
    assert.deepEqual(fs.readdirSync(lockDir(home)), []);
  } finally { Date.now = now; await drain(home, waiters); }
}));

// DH-1673: a waiter may take a free slot numbered above the limit of every earlier live waiter, so a project's higher
// limit is not wasted behind lower-limit waiters; for lower slots arrival order holds. A record without a limit counts
// as the machine limit. The earlier waiter is a wait record naming this live test process.
function holdSlots(home, ...slots) {
  fs.mkdirSync(lockDir(home), { recursive: true });
  return slots.map((n) => {
    const file = path.join(lockDir(home), slotName(n));
    fs.writeFileSync(file, JSON.stringify({ version: 1, slot: n, pid: process.pid, start: processStart(process.pid), project: `/work/holder-${n}`, run: `holder-${n}`, at: new Date().toISOString() }));
    return file;
  });
}
function earlierWaiter(home, extra) {
  fs.mkdirSync(lockDir(home), { recursive: true });
  const at = Date.now() - 60000;
  const file = path.join(lockDir(home), `wait-${at}-${process.pid}-0123456789ab.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, start: processStart(process.pid), project: '/work/earlier', run: 'earlier', at, ...extra }));
  return file;
}
const limitEnv = (home, limit) => ({ HB_HOME: home, HB_HEAVY_CHECKS: String(limit), HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '60000' });

// A long check never takes the top slot (DH-1667), so the waiters that take slot 3 here are short.
test('higher limit: with slots 1 and 2 held and an earlier limit-2 waiter waiting, a limit-3 waiter takes slot 3 at once', async () => {
  const home = heavyHome('higher-limit-free');
  holdSlots(home, 1, 2);
  earlierWaiter(home, { limit: 2 });
  const log = [];
  const waiters = [acquireHeavyCheck({ project: '/work/later', run: 'later', short: true, env: limitEnv(home, 3), pollMs: 20, waitLimitMs: 600000, log: (t) => log.push(t) })];
  try {
    const h = await settle(waiters[0], 10000, 'the limit-3 waiter to take slot 3');
    assert.equal(h.slot, 3);
    assert.deepEqual(log, [], 'admitted at once, without waiting');
    assert.equal(await h.release(), true);
  } finally { await drain(home, waiters); }
});

test('higher limit: with slot 2 free and an earlier limit-2 waiter waiting, a limit-3 waiter does not take slot 2', async () => {
  const home = heavyHome('higher-limit-order');
  holdSlots(home, 1, 3);
  const earlier = earlierWaiter(home, { limit: 2 });
  const log = [];
  const waiters = [acquireHeavyCheck({ project: '/work/later', run: 'later', short: true, env: limitEnv(home, 3), pollMs: 20, waitLimitMs: 100, log: (t) => log.push(t) })];
  try {
    await waitFor(() => log.some((t) => t.startsWith('still waiting after')), 'the limit-3 waiter to report again');
    assert.equal(fs.existsSync(path.join(lockDir(home), slotName(2))), false, 'slot 2 stays free for the earlier waiter');
    assert.match(log[0], /1 waiter ahead in line$/);
    fs.rmSync(earlier);
    const h = await settle(waiters[0], 10000, 'the limit-3 waiter once the line is empty');
    assert.equal(h.slot, 2);
    assert.equal(await h.release(), true);
  } finally { await drain(home, waiters); }
});

test('higher limit: an earlier record without a limit counts as the machine limit 2, so it holds slot 2 but not slot 3', async () => {
  const home = heavyHome('higher-limit-legacy');
  fs.mkdirSync(path.join(home, '.hornbook'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hornbook/machine.json'), JSON.stringify({ heavyChecks: 2 }));
  const [, third] = holdSlots(home, 1, 3);
  earlierWaiter(home, {});
  const log = [];
  const waiters = [acquireHeavyCheck({ project: '/work/later', run: 'later', short: true, env: limitEnv(home, 3), pollMs: 20, waitLimitMs: 100, log: (t) => log.push(t) })];
  try {
    await waitFor(() => log.some((t) => t.startsWith('still waiting after')), 'the limit-3 waiter to report again');
    assert.equal(fs.existsSync(path.join(lockDir(home), slotName(2))), false, 'slot 2 stays free for the earlier waiter');
    fs.rmSync(third);
    const h = await settle(waiters[0], 10000, 'the limit-3 waiter to take slot 3');
    assert.equal(h.slot, 3);
    assert.equal(await h.release(), true);
  } finally { await drain(home, waiters); }
});
