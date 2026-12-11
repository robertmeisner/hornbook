// DH-155: the test runs going under the test root, counted by the wrapper that npm test runs (test/run-suite.mjs).
import assert from 'node:assert/strict';
import { DEAD_PID } from './dead-pid.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerSuite, removeSuite, runningSuites } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

// This file tests Node's own test runner (node --test), whose output Bun's test runner does not give: under Bun the file
// is one skipped case naming that reason, and its cases do not register (DH-1910).
const UNDER_BUN = process.versions.bun ? "under Bun: this file tests Node's test runner (node --test), which Bun's runner does not replace" : '';
if (UNDER_BUN) nodeTest(UNDER_BUN, { skip: UNDER_BUN }, () => {});
const test = UNDER_BUN ? () => {} : nodeTest;

const WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-suite.mjs');
const RUN_SUITE = pathToFileURL(WRAPPER).href;
const RECORD = '# hb-test-concurrency ';
const cores = os.availableParallelism();
// This test process: alive for the whole file, so it stands for another live test run.
const LIVE = process.pid;
// The pid of a process that has exited; spawnSync returns once its process is gone.
// DH-169: a dead entry never uses a just-freed pid, which another program can take within seconds. Odd numbers counting
// down from DEAD_PID are never a live pid (Windows pids are multiples of 4; Linux pids stay below pid_max), so the
// operating system answers ESRCH for each in every process.
let deadPids = 0;
const deadPid = () => DEAD_PID - 2 * deadPids++;
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, name));
// One wrapper run's test root; its registry is <root>/running-suites, and no other run uses that root.
const rootFor = (name) => tmp(`${name}-`);
const registry = (root) => path.join(root, 'running-suites');
// The cap at the wrapper's default heavy-check limit of 2.
const CAP = Math.max(2, Math.floor(cores / 2));
const names = (dir) => fs.readdirSync(dir).sort();

const PASS = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('passes', () => assert.equal(1, 1));\n";
const FAIL = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('fails', () => assert.equal(1, 2));\n";
// Writes STARTED_FILE once it runs, then holds its test process until the test creates RELEASE_FILE. It waits on a file event, not on time.
const HOLD = `import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('held until released', () => new Promise((resolve) => {
  fs.writeFileSync(process.env.STARTED_FILE, '');
  const release = process.env.RELEASE_FILE;
  const check = () => { if (fs.existsSync(release)) { watcher.close(); resolve(); } };
  const watcher = fs.watch(path.dirname(release), check);
  check();
}));
`;

// Counts the folder given as argv[2]. It reports 'ready' once it has listed the folder, then blocks until a line
// arrives on stdin, so a test can hold several counts between the listing and the deletion of a dead entry.
const COUNTER = `import fs from 'node:fs';
const list = fs.readdirSync;
fs.readdirSync = (p, ...a) => {
  const out = list(p, ...a);
  if (String(p) === process.argv[2]) { fs.writeSync(1, 'ready\\n'); fs.readSync(0, Buffer.alloc(8)); }
  return out;
};
const { runningSuites } = await import(${JSON.stringify(RUN_SUITE)});
console.log(runningSuites(process.argv[2]));
`;

// A preload for the wrapper process only: its test process is detached, so it outlives the wrapper's kill on Windows too.
// On Windows a child that is not detached ends with its parent, which would leave nothing for the count to follow.
function detachChildren() {
  const file = path.join(tmp('preload-'), 'detach.mjs');
  fs.writeFileSync(file, `import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const spawn = cp.spawn;
cp.spawn = function (command, args, options) {
  options = { ...options, detached: true, windowsHide: true };
  return spawn.call(this, command, args, options);
};
syncBuiltinESMExports();
`);
  return ['--import', pathToFileURL(file).href];
}

// A working folder holding the given files under test/. The wrapper runs test/**/*.test.mjs from here, never this repository's tests.
function fixture(files) {
  const dir = tmp('fixture-');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'test', name), text);
  }
  return dir;
}

// The wrapper's environment: its own test root, and no inherited test context or options, so the nested run reports normally.
// The heavy-check limit is fixed and its slot store is the run's own, so the cap is the same wherever the file runs (DH-1241).
// The slot release scans an empty process list with its default stop wait, so a busy machine's churning /proc adds no
// 'slot N kept' line to the stderr the cases count (DH-1418).
function wrapperEnv(root, extra = {}) {
  const procRoot = path.join(root, 'proc');
  fs.mkdirSync(procRoot, { recursive: true });
  const env = { ...process.env, HB_TEST_TMP: root, HB_HOME: path.join(root, 'hb-home'), HB_HEAVY_CHECKS: '2', HB_TEST_PROC_ROOT: procRoot };
  delete env.HB_TEST_HEAVY_CHECK_STOP_WAIT_MS;
  Object.assign(env, extra);
  delete env.HB_HEAVY_ADMITTED;
  delete env.HB_HEAVY_CUSTODY;
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

const runWrapper = (root, cwd, { execArgv = [], env = {} } = {}) => spawnSync(process.execPath, [...execArgv, WRAPPER], { cwd, encoding: 'utf8', env: wrapperEnv(root, env), windowsHide: true });
const recordOf = (out) => JSON.parse(out.split(/\r?\n/).filter((l) => l.startsWith(RECORD)).pop().slice(RECORD.length));

// A preload for the wrapper process only: readdir of the registry folder throws, or rmSync of an entry in it does.
function breakRegistry(op, dir) {
  const file = path.join(tmp('preload-'), 'break.mjs');
  fs.writeFileSync(file, `import fs from 'node:fs';
import path from 'node:path';
const { BREAK_OP: op, BREAK_DIR: dir } = process.env;
const fail = () => { throw Object.assign(new Error('injected registry failure'), { code: 'EACCES' }); };
if (op === 'readdir') { const real = fs.readdirSync; fs.readdirSync = (p, ...a) => (p === dir ? fail() : real(p, ...a)); }
if (op === 'rm') { const real = fs.rmSync; fs.rmSync = (p, ...a) => (path.dirname(String(p)) === dir ? fail() : real(p, ...a)); }
`);
  return { execArgv: ['--import', pathToFileURL(file).href], env: { BREAK_OP: op, BREAK_DIR: dir } };
}

// Resolves once cond() holds, and rejects if proc exits first. It watches the folder recursively, so it waits on events, not time.
function whenTrue(folder, cond, proc) {
  return new Promise((resolve, reject) => {
    const check = () => { if (cond()) { watcher.close(); resolve(); } };
    const watcher = fs.watch(folder, { recursive: true }, check);
    proc.once('exit', () => { watcher.close(); reject(new Error('the process exited before its condition held')); });
    check();
  });
}

// Resolves once pid is no longer a process, as runningSuites counts it; the limit only turns a missing event into a failure.
async function gone(pid, ms = 60000) {
  const end = performance.now() + ms;
  for (;;) {
    try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return; }
    if (performance.now() > end) throw new Error();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Starts a COUNTER on dir. `ready` resolves once it has listed the folder; `done` resolves with its status and stdout.
function startCount(script, dir) {
  const child = spawn(process.execPath, [script, dir], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let out = '';
  let onReady, failReady;
  const ready = new Promise((resolve, reject) => { onReady = resolve; failReady = reject; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; if (out.includes('ready\n')) onReady(); });
  const done = new Promise((resolve) => child.once('close', (status) => {
    failReady(new Error(`the counter exited ${status} before it listed the folder`));
    resolve({ status, out });
  }));
  return { child, ready, done };
}

test('registerSuite writes an entry named by the pid; runningSuites counts the live ones, deletes a dead one, and does not count a folder in a dead entry\'s place', () => {
  const dir = registry(rootFor('count'));
  assert.equal(registerSuite(dir, LIVE), path.join(dir, String(LIVE)));
  fs.writeFileSync(path.join(dir, String(deadPid())), '');
  const stuck = deadPid();
  fs.mkdirSync(path.join(dir, String(stuck)));
  assert.equal(runningSuites(dir), 1);
  assert.deepEqual(names(dir), [String(LIVE), String(stuck)].sort());
});

test('runningSuites is 0 when the folder does not exist', () => {
  assert.equal(runningSuites(registry(rootFor('absent'))), 0);
});

test('two processes that count one folder at the same moment, with a dead entry in it, both print the live count and exit 0', async () => {
  const dir = registry(rootFor('same'));
  registerSuite(dir, LIVE);
  fs.writeFileSync(path.join(dir, String(deadPid())), '');
  const script = path.join(tmp('count-'), 'count.mjs');
  fs.writeFileSync(script, COUNTER);
  const counters = [startCount(script, dir), startCount(script, dir)];
  // Both have listed the folder, with the dead entry still in it, before either is released to delete it.
  await Promise.all(counters.map((c) => c.ready));
  assert.equal(names(dir).length, 2);
  for (const c of counters) c.child.stdin.end('go\n');
  const outs = await Promise.all(counters.map((c) => c.done));
  assert.deepEqual(outs, [{ status: 0, out: 'ready\n1\n' }, { status: 0, out: 'ready\n1\n' }]);
  assert.deepEqual(names(dir), [String(LIVE)]);
});

test('runningSuites throws on a path that is a file; registerSuite throws when a folder is in the entry\'s place; removeSuite never throws', () => {
  const root = rootFor('errors');
  const file = path.join(root, 'a-file');
  fs.writeFileSync(file, '');
  assert.throws(() => runningSuites(file));
  const dir = registry(root);
  fs.mkdirSync(dir);
  const pid = deadPid();
  fs.mkdirSync(path.join(dir, String(pid)));
  assert.throws(() => registerSuite(dir, pid));
  assert.doesNotThrow(() => removeSuite(path.join(dir, String(pid))));
  assert.ok(fs.statSync(path.join(dir, String(pid))).isDirectory());
  assert.doesNotThrow(() => removeSuite(path.join(dir, 'missing')));
});

// A preload for the wrapper process only: writes the arguments of the node process it starts to ARGS_FILE.
function recordSpawn() {
  const file = path.join(tmp('preload-'), 'record.mjs');
  fs.writeFileSync(file, `import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const spawn = cp.spawn;
cp.spawn = function (command, args, options) {
  fs.writeFileSync(process.env.ARGS_FILE, JSON.stringify(args));
  options = { ...options, windowsHide: true };
  return spawn.call(this, command, args, options);
};
syncBuiltinESMExports();
`);
  return ['--import', pathToFileURL(file).href];
}

test('a lone run prints the fixed cap for the heavy-check limit and runningSuites 1, and leaves no entry once its test process passes or fails (DH-1241)', () => {
  for (const [file, text, status] of [['pass.test.mjs', PASS, 0], ['fail.test.mjs', FAIL, 1]]) {
    const root = rootFor(`lone-${status}`);
    const argsFile = path.join(root, 'args.json');
    const run = runWrapper(root, fixture({ [file]: text }), { execArgv: recordSpawn(), env: { HB_HEAVY_CHECKS: '3', ARGS_FILE: argsFile } });
    assert.equal(run.status, status, run.stdout + run.stderr);
    const value = Math.max(2, Math.floor(cores / 3));
    assert.deepEqual(recordOf(run.stdout), { value, runningSuites: 1, cores });
    assert.ok(JSON.parse(fs.readFileSync(argsFile, 'utf8')).includes(`--test-concurrency=${value}`));
    assert.deepEqual(names(registry(root)), []);
  }
});

test('a heavy-check limit of 0 leaves the cap off: a lone run prints value null and starts its test process without --test-concurrency (DH-1241)', () => {
  const root = rootFor('limit-0');
  const argsFile = path.join(root, 'args.json');
  const run = runWrapper(root, fixture({ 'pass.test.mjs': PASS }), { execArgv: recordSpawn(), env: { HB_HEAVY_CHECKS: '0', ARGS_FILE: argsFile } });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(recordOf(run.stdout), { value: null, runningSuites: 1, cores });
  assert.ok(!JSON.parse(fs.readFileSync(argsFile, 'utf8')).some((a) => a.startsWith('--test-concurrency')));
});

test('a run with one other live entry counts 2, prints the cap for two, and leaves that other entry alone', () => {
  const root = rootFor('two');
  registerSuite(registry(root), LIVE);
  const run = runWrapper(root, fixture({ 'pass.test.mjs': PASS }));
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(recordOf(run.stdout), { value: Math.max(2, Math.floor(cores / 2)), runningSuites: 2, cores });
  assert.deepEqual(names(registry(root)), [String(LIVE)]);
});

test('an entry counts while its process runs, and a count after that process has ended removes it', async () => {
  const dir = registry(rootFor('live'));
  // A process that runs until its stdin ends; its exit is an event, so the test waits on nothing else.
  const proc = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  registerSuite(dir, proc.pid);
  assert.equal(runningSuites(dir), 1);
  proc.stdin.end();
  await exited;
  assert.equal(runningSuites(dir), 0);
  assert.deepEqual(names(dir), []);
});

test('a killed wrapper leaves its test process counting until that process ends; a later count then removes its entry', async () => {
  const root = rootFor('killed');
  const dir = registry(root);
  const started = path.join(root, 'started');
  const release = path.join(root, 'release');
  const wrapper = spawn(process.execPath, [...detachChildren(), WRAPPER], { cwd: fixture({ 'hold.test.mjs': HOLD }), env: wrapperEnv(root, { STARTED_FILE: started, RELEASE_FILE: release }), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  wrapper.stdout.resume();
  wrapper.stderr.resume();
  const exited = new Promise((resolve) => wrapper.once('exit', resolve));
  // 'close' comes once every process still holding the wrapper's output has ended: here, the test process it started.
  const closed = new Promise((resolve) => wrapper.once('close', resolve));
  try {
    // The marker shows the test process runs; the entry shows the wrapper has handed over. The wrapper may be descheduled
    // after spawn, so the test process can run before the entry exists: wait for both, not for the marker alone. The
    // handover writes the test process's entry before it removes the wrapper's own, so wait until that one is gone too.
    await whenTrue(root, () => fs.existsSync(started) && fs.existsSync(dir) && names(dir).length === 1 && names(dir)[0] !== String(wrapper.pid), wrapper);
    const [entry] = names(dir).filter((n) => n !== String(wrapper.pid));
    assert.ok(entry, 'the test process has an entry while it runs');
    wrapper.kill();
    await exited;
    // The test process is held until released: it is still running, so its entry is the only one and still counts.
    assert.deepEqual(names(dir), [entry]);
    assert.equal(runningSuites(dir), 1);
  } finally {
    // Released even when an assertion fails, so no held test process outlives the test.
    fs.writeFileSync(release, '');
  }
  await closed;
  // The output closes as the test process exits, a moment before the system has removed it: wait for that event.
  await gone(Number(names(dir)[0]));
  assert.equal(runningSuites(dir), 0);
  assert.deepEqual(names(dir), []);
});

test('a registry that cannot be made does not change the exit status, and says so once on stderr', () => {
  const clean = fixture({ 'pass.test.mjs': PASS });
  const cleanStatus = runWrapper(rootFor('clean'), clean).status;
  const root = rootFor('no-folder');
  fs.writeFileSync(registry(root), '');
  const run = runWrapper(root, clean);
  assert.equal(run.status, cleanStatus, run.stderr);
  assert.equal(run.stderr.trim().split(/\r?\n/).length, 1);
  assert.ok(run.stderr.includes(registry(root)));
  assert.deepEqual(recordOf(run.stdout), { value: CAP, runningSuites: 1, cores });
});

test('a count that fails after the run\'s entry is written does not change the exit status, and says so once on stderr', () => {
  const clean = fixture({ 'pass.test.mjs': PASS });
  const cleanStatus = runWrapper(rootFor('clean-read'), clean).status;
  const root = rootFor('no-read');
  const dir = registry(root);
  const run = runWrapper(root, clean, breakRegistry('readdir', dir));
  assert.equal(run.status, cleanStatus, run.stderr);
  assert.equal(run.stderr.trim().split(/\r?\n/).length, 1);
  assert.ok(run.stderr.includes(dir));
  assert.deepEqual(recordOf(run.stdout), { value: CAP, runningSuites: 1, cores });
  assert.deepEqual(names(dir), []);
});

test('an entry that cannot be removed changes nothing: the run keeps its status and prints no warning; a later count removes what is left', () => {
  const clean = fixture({ 'pass.test.mjs': PASS });
  const cleanStatus = runWrapper(rootFor('clean-rm'), clean).status;
  const root = rootFor('no-rm');
  const dir = registry(root);
  registerSuite(dir, deadPid());
  const run = runWrapper(root, clean, breakRegistry('rm', dir));
  assert.equal(run.status, cleanStatus, run.stderr);
  assert.equal(run.stderr, '');
  assert.deepEqual(recordOf(run.stdout), { value: CAP, runningSuites: 1, cores });
  assert.equal(runningSuites(dir), 0);
  assert.deepEqual(names(dir), []);
});
