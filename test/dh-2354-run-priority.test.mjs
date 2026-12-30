// DH-2354: every Archon workflow process hb starts, and everything it starts, runs 10 niceness steps below hb's own
// priority (capped at 19), so a landing check in hb's own process keeps its share of the processor. Every expected value
// is relative to this file's own starting niceness n, because a later build runs this file inside its lowered Archon.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { Duplex } from 'node:stream';
import { spawn } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { beginTaskAttempt, spawnGated, spawnTaskArchon, startLowered } from '../src/task-launch.mjs';
import * as archon from '../src/run-answer.mjs';

const n = os.getPriority();
const lowered = (from) => Math.min(from + 10, 19);
const skip = process.platform === 'win32' ? 'Windows process priority is unchanged' : n >= 19 ? 'this process already runs at niceness 19' : false;

// The fake Archon prints its own niceness and that of a child it starts.
const bin = path.join(TEST_TMP, 'archon');
fs.writeFileSync(bin, '#!/bin/sh\nps -o ni= -p $$\nsh -c \'ps -o ni= -p $$\'\n', { mode: 0o755 });
const project = path.join(TEST_TMP, 'project');
fs.mkdirSync(path.join(project, '.git', 'hb'), { recursive: true });

async function report(child) {
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  let err = '';
  child.stderr.on('data', (data) => { err += data; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, `fake Archon exited ${code}: ${err}`);
  return out.trim().split(/\s+/).map(Number);
}

const opts = { cwd: project, env: process.env, engine: '0.19.0' };

test('AC 1: a build started without a launch attempt runs lower, and so does its child', { skip }, async () => {
  assert.deepEqual(await report(spawnTaskArchon(null, bin, ['workflow', 'run', 'hornbook-task', 'DH-1'], opts)), [lowered(n), lowered(n)]);
});

test('AC 1: a build started with a launch attempt runs lower, and so does its child', { skip }, async () => {
  const attempt = beginTaskAttempt(project, 'DH-1', 'hornbook-task', 'DH-1', [], path.join(TEST_TMP, 'launch.log'));
  assert.deepEqual(await report(spawnTaskArchon(attempt, bin, ['workflow', 'run', 'hornbook-task', 'DH-1'], opts)), [lowered(n), lowered(n)]);
});

test('AC 2: a run continued after a coordinator answer runs lower', { skip }, async () => {
  assert.equal(typeof archon.startAnswerProcess, 'function', "hb's answer start function is exported");
  const child = archon.startAnswerProcess(bin, ['workflow', 'answer'], { cwd: project, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.deepEqual(await report(child), [lowered(n), lowered(n)]);
});

test('AC 3: hb itself keeps its niceness after the launches', () => {
  assert.equal(os.getPriority(), n);
});

const helperSkip = skip || (n + 5 >= 19 ? `the helper would start at niceness ${n + 5}, at or past the cap of 19` : false);
test('AC 3: a hb already running lower is lowered further, never raised', { skip: helperSkip }, async () => {
  const helper = path.join(TEST_TMP, 'helper.mjs');
  fs.writeFileSync(helper, `import os from 'node:os';
os.setPriority(os.getPriority() + 5);
const { spawnTaskArchon } = await import(${JSON.stringify(new URL('../src/task-launch.mjs', import.meta.url).href)});
const child = spawnTaskArchon(null, ${JSON.stringify(bin)}, ['workflow', 'run', 'hornbook-task', 'DH-1'], { cwd: process.cwd(), env: process.env, engine: '0.19.0' });
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.on('close', (code) => { process.exitCode = code; });
`);
  const child = spawn(process.execPath, [helper], { cwd: project, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  assert.deepEqual(await report(child), [Math.min(n + 15, 19), Math.min(n + 15, 19)]);
});

// DH-2973: macOS can lose a priority that is set while the waiting shell is still being started.
test('a build runs lower also when the first change of its priority is lost', { skip }, async (t) => {
  const { setPriority } = os;
  let starting = true;
  t.mock.method(os, 'setPriority', (pid, nice) => { if (!starting) setPriority(pid, nice); });
  const child = spawnTaskArchon(null, bin, ['workflow', 'run', 'hornbook-task', 'DH-1'], opts);
  starting = false;
  assert.deepEqual(await report(child), [lowered(n), lowered(n)]);
});

// The mocked clock never moves in the first case, so the start waits for no time limit; the second shows the limit.
test('a build whose priority can never be set starts at once at hb\'s own priority', { skip }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(os, 'setPriority', () => { throw new Error('EPERM'); });
  assert.deepEqual(await report(spawnTaskArchon(null, bin, ['workflow', 'run', 'hornbook-task', 'DH-1'], opts)), [n, n]);
});

test('a shell that never says it is ready is told to start within a second', { skip }, (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(os, 'setPriority', () => { throw new Error('EPERM'); });
  let written = '';
  const gate = new Duplex({ read() {}, write(chunk, _, done) { written += chunk; done(); } });
  startLowered({ pid: process.pid, stdio: [null, null, null, gate] });
  t.mock.timers.tick(999);
  assert.equal(written, 'start\n');
});

test('Windows: a build keeps hb\'s own priority', { skip: process.platform !== 'win32' && 'only Windows keeps the priority unchanged' }, async () => {
  const child = spawnTaskArchon(null, process.execPath, ['-e', 'console.log(require("os").getPriority())'], opts);
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  assert.equal((await once(child, 'close'))[0], 0);
  assert.equal(Number(out.trim()), n);
});

// DH-2852: Linux with session groups shares the processor between sessions, so a session of its own takes the lowered
// niceness as its session value too. HB_TEST_PROC_ROOT is a stand-in for /proc, so these cases need no such kernel.
const windows = process.platform === 'win32' && 'Windows has no niceness and no session groups';
const standIn = (t) => {
  const proc = fs.mkdtempSync(path.join(TEST_TMP, 'proc-')), before = process.env.HB_TEST_PROC_ROOT;
  process.env.HB_TEST_PROC_ROOT = proc;
  t.after(() => { if (before === undefined) delete process.env.HB_TEST_PROC_ROOT; else process.env.HB_TEST_PROC_ROOT = before; });
  return (pid, make = true) => {
    const file = path.join(proc, String(pid), 'autogroup');
    fs.mkdirSync(path.dirname(file));
    if (make) fs.writeFileSync(file, '');
    return file;
  };
};

test('a run in a session of its own gets the lowered niceness as session value; hb\'s own session and a missing file are left alone', { skip: windows }, async (t) => {
  const group = standIn(t);
  for (const [detached, make, want] of [[true, true, String(lowered(n))], [false, true, ''], [true, false, null]]) {
    const child = spawnGated(process.execPath, ['-e', ''], { ...opts, detached });
    const file = group(child.pid, make);
    startLowered(child);
    assert.equal((await once(child, 'close'))[0], 0);
    assert.equal(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, want, `detached ${detached}, file ${make}`);
  }
});

const gate = path.join(import.meta.dirname, '../components/workflows/.shared/gate.mjs');
for (const nice of [Math.max(n, 5), 0]) {
  test(`a check started at niceness ${nice} ${nice ? 'gives that to its session' : 'leaves its session alone'}`, { skip: windows || (nice < n && `this process already runs at niceness ${n}`) }, async (t) => {
    const file = standIn(t)('self');
    const child = spawn('nice', ['-n', String(nice - n), process.execPath, gate, 'check-supervisor', JSON.stringify([process.execPath, '-e', ''])],
      { cwd: project, env: process.env, detached: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
    const ended = once(child, 'close');
    child.on('message', (m) => { if (m.ready) child.send({ start: true }); });
    await ended;
    assert.equal(fs.readFileSync(file, 'utf8'), nice ? String(nice) : '');
  });
}
