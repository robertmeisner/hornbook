// DH-155: the test runs going under the test root, counted by the wrapper that npm test runs (test/run-suite.mjs).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerSuite, removeSuite, runningSuites } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-suite.mjs');
const RUN_SUITE = pathToFileURL(WRAPPER).href;
const RECORD = '# hb-test-concurrency ';
const cores = os.availableParallelism();
// This test process: alive for the whole file, so it stands for another live test run.
const LIVE = process.pid;
// The pid of a process that has exited; spawnSync returns once its process is gone.
const deadPid = () => spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' }).pid;
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, name));
// One wrapper run's test root; its registry is <root>/running-suites, and no other run uses that root.
const rootFor = (name) => tmp(`${name}-`);
const registry = (root) => path.join(root, 'running-suites');
const names = (dir) => fs.readdirSync(dir).sort();

const PASS = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('passes', () => assert.equal(1, 1));\n";
const FAIL = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('fails', () => assert.equal(1, 2));\n";
// Holds its test process open for about five seconds, so a run can be killed while its test process still runs.
const HOLD = "import test from 'node:test';\n\ntest('holds', () => new Promise((resolve) => setTimeout(resolve, 5000)));\n";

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
function wrapperEnv(root, extra = {}) {
  const env = { ...process.env, HB_TEST_TMP: root, ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

const runWrapper = (root, cwd, { execArgv = [], env = {} } = {}) => spawnSync(process.execPath, [...execArgv, WRAPPER], { cwd, encoding: 'utf8', env: wrapperEnv(root, env) });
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

// Resolves with the registry entries other than `not`, once there is one. It watches the folder, so it waits on events, not time.
function entriesOtherThan(dir, not, proc) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const found = fs.existsSync(dir) ? names(dir).filter((n) => n !== not) : [];
      if (found.length) { watcher.close(); resolve(found); }
    };
    const watcher = fs.watch(path.dirname(dir), { recursive: true }, check);
    proc.once('exit', () => { watcher.close(); reject(new Error('the wrapper exited before its test process registered')); });
    check();
  });
}

// Runs a script that counts one folder; resolves with its exit status and the count it printed.
const runCount = (script, dir) => new Promise((resolve) => {
  const child = spawn(process.execPath, [script, dir]);
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (status) => resolve({ status, out: out.trim() }));
});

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
  fs.writeFileSync(script, `import { runningSuites } from ${JSON.stringify(RUN_SUITE)};\nconsole.log(runningSuites(process.argv[2]));\n`);
  const outs = await Promise.all([runCount(script, dir), runCount(script, dir)]);
  assert.deepEqual(outs, [{ status: 0, out: '1' }, { status: 0, out: '1' }]);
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

test('a lone run prints value null and runningSuites 1, and leaves no entry once its test process passes or fails', () => {
  for (const [file, text, status] of [['pass.test.mjs', PASS, 0], ['fail.test.mjs', FAIL, 1]]) {
    const root = rootFor(`lone-${status}`);
    const run = runWrapper(root, fixture({ [file]: text }));
    assert.equal(run.status, status, run.stdout + run.stderr);
    assert.deepEqual(recordOf(run.stdout), { value: null, runningSuites: 1, cores });
    assert.deepEqual(names(registry(root)), []);
  }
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
  const proc = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  registerSuite(dir, proc.pid);
  assert.equal(runningSuites(dir), 1);
  proc.stdin.end();
  await exited;
  assert.equal(runningSuites(dir), 0);
  assert.deepEqual(names(dir), []);
});

test('a killed wrapper leaves its test process\'s entry; the count follows that process, and a later count removes the entry once it has ended', async () => {
  const root = rootFor('killed');
  const dir = registry(root);
  const wrapper = spawn(process.execPath, [WRAPPER], { cwd: fixture({ 'hold.test.mjs': HOLD }), env: wrapperEnv(root), stdio: 'ignore' });
  const exited = new Promise((resolve) => wrapper.once('exit', resolve));
  const entries = await entriesOtherThan(dir, String(wrapper.pid), wrapper);
  assert.equal(entries.length, 1);
  wrapper.kill();
  await exited;
  // On Windows the test process ends with its killed wrapper; elsewhere it runs on for about five seconds. Either way the
  // count reaches 0 and the entry goes. The test process is not this test's child, so poll, bounded, until it has ended.
  for (let i = 0; i < 600 && runningSuites(dir) !== 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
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
  assert.deepEqual(recordOf(run.stdout), { value: null, runningSuites: 1, cores });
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
  assert.deepEqual(recordOf(run.stdout), { value: null, runningSuites: 1, cores });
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
  assert.deepEqual(recordOf(run.stdout), { value: null, runningSuites: 1, cores });
  assert.equal(runningSuites(dir), 0);
  assert.deepEqual(names(dir), []);
});
