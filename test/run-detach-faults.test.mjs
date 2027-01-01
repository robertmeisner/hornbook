// DH-3140: the supervisor of a detached run when one look at the run fails, when a limit check in a look fails, and when it
// or its child ends while the run goes on. A real supervisor (src/detach.mjs --supervise) gets its spec on standard input
// and works against a stand-in Archon, a copy of the Node binary with a --require shim. In the supervisor the same shim
// makes the start of the status program fail, and ends the supervisor by an uncaught error outside a look: a killed
// supervisor runs no exit handler, so a signal would prove nothing about the folders it removes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sweepMemoryTmp } from '../src/run-memory-tmp.mjs';
import { supervisionOf } from '../src/run-wait.mjs';
import { journalLines } from '../src/verdict-recording.mjs';
import { armStallDump } from './stall-dump.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { stillRuns } from './started-pid.mjs';
import { TEST_TMP } from './temp-root.mjs';

armStallDump(import.meta.url, { folders: [TEST_TMP] });

const LINUX = process.platform === 'linux';
const DETACH = path.resolve(import.meta.dirname, '../src/detach.mjs');
const BIN = placeStandIn(path.join(TEST_TMP, 'tools/archon/test', path.basename(process.execPath)));
const SHIM = path.join(TEST_TMP, 'faults-shim.cjs');
// Files in HB_FAULTS_STATE steer both programs: `run.json` is what Archon answers for the run, `child-go` lets the started
// child end, `fault` holds how the next starts of the status program fail (and `once` for one of them only), `crash` ends
// the supervisor by an uncaught error of a timer that is no look. With `pending` the child names no run, as while Archon
// holds an accepted start, and ends with the code that file holds.
fs.writeFileSync(SHIM, `const fs = require('fs'), path = require('path');
const at = (name) => path.join(process.env.HB_FAULTS_STATE, name);
if (process.argv.includes('--supervise')) {
  const cp = require('child_process'), { EventEmitter } = require('events');
  const real = cp.spawn;
  cp.spawn = function (bin, args, options) {
    if (args[0] === 'workflow' && args[1] === 'get' && fs.existsSync(at('fault'))) {
      const [form, times] = fs.readFileSync(at('fault'), 'utf8').split(' ');
      if (times === 'once') fs.rmSync(at('fault'));
      fs.appendFileSync(at('faults'), '+');
      if (form === 'throws') throw Object.assign(new Error('spawn ENOMEM'), { code: 'ENOMEM' });
      const child = new EventEmitter(); // as Node answers EMFILE: no pid, no output pipe, the error a moment later
      process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })));
      return child;
    }
    return real.call(this, bin, args, options);
  };
  require('node:module').syncBuiltinESMExports();
  setInterval(() => { if (fs.existsSync(at('crash'))) throw new Error('an error outside a look'); }, 25).unref();
} else if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const [sub] = process.argv.slice(2);
  const run = JSON.parse(fs.readFileSync(at('run.json'), 'utf8'));
  if (sub === 'run') {
    fs.writeFileSync(at('child.pid'), String(process.pid));
    fs.writeSync(1, fs.existsSync(at('pending')) ? 'hb archon pending\\n' : 'run log logs/' + run.id + '.jsonl\\n');
    for (const end = Date.now() + 120000; !fs.existsSync(at('child-go')) && Date.now() < end;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    if (fs.existsSync(at('pending'))) process.exit(Number(fs.readFileSync(at('pending'), 'utf8')));
  } else fs.writeSync(1, JSON.stringify(sub === 'get' ? run : { runs: [run], total: 1 }));
  process.exit(0);
}`);

const until = async (check, what, ms = 60000) => {
  for (const end = performance.now() + ms; ;) {
    const value = check();
    if (value) return value;
    if (performance.now() > end) assert.fail(`waited ${ms} ms for ${what()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
const ended = (child) => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve)));

// A supervised stand-in run with its message folder and, on Linux, its temp folder in memory. `engine` is the process
// Archon names as the run's owner; the supervisor's child only follows the run.
async function supervised(t, { fault, nodes = [], pending, stateFolder = true } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'faults-'));
  const [state, project, shm] = ['state', 'project', 'shm'].map((name) => { const dir = path.join(root, name); fs.mkdirSync(dir); return dir; });
  assert.equal(spawnSync('git', ['init', '-q', project], { windowsHide: true }).status, 0);
  if (stateFolder) fs.mkdirSync(path.join(project, '.hornbook'));
  const at = (name) => path.join(state, name);
  const id = randomUUID();
  const env = { ...process.env, HB_FAULTS_STATE: state, HB_TEST_MEMORY_TMP_ROOT: shm, HB_TEST_DISK_FREE_BYTES: String(8e9) };
  const engine = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  const save = (change) => {
    fs.writeFileSync(at('run.next'), JSON.stringify(Object.assign(run, change)));
    fs.renameSync(at('run.next'), at('run.json'));
  };
  const run = {};
  save({ id, workflow_name: 'w', status: 'running', nodes, metadata: { execution_owner: { host: os.hostname(), pid: engine.pid } } });
  if (fault) fs.writeFileSync(at('fault'), fault);
  if (pending) fs.writeFileSync(at('pending'), pending);
  const messageDir = fs.mkdtempSync(path.join(root, 'hb-run-message-'));
  fs.writeFileSync(path.join(messageDir, 'message.md'), 'hello');
  const log = path.join(root, 'supervisor.log');
  const fd = fs.openSync(log, 'a');
  const supervisor = spawn(process.execPath, [DETACH, '--supervise'], { cwd: project, stdio: ['pipe', fd, fd], windowsHide: true,
    env: { ...env, NODE_OPTIONS: `--require=${JSON.stringify(SHIM.replaceAll('\\', '/'))}` } });
  fs.closeSync(fd);
  const token = randomBytes(12).toString('hex');
  supervisor.stdin.end(JSON.stringify({ launch: 'L1', token, host: os.hostname(), project, bin: BIN, workflow: 'w', actor: 'claude:tester',
    args: ['--no-worktree', 'hi'], limits: { runUsd: 1000, dayUsd: 1000, stepUsd: 1000 }, dayBefore: 0, ledgerBefore: null, log, messageDir,
    timing: { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 100, readMs: 60000 } }));
  const text = () => fs.readFileSync(log, 'utf8');
  const self = {
    id, project, supervisor, engine, messageDir, text, save,
    set: (name, value = '') => fs.writeFileSync(at(name), value),
    faults: () => (fs.existsSync(at('faults')) ? fs.statSync(at('faults')).size : 0),
    lines: (pattern) => text().split(/\r?\n/).filter((line) => pattern.test(line)),
    stamps: () => self.lines(new RegExp(`^spend ${token} `)).length,
    // What the going supervisor is waited for; one that ends instead fails the case at once.
    see: (check, what) => until(() => {
      assert.equal(supervisor.exitCode, null, `the supervisor ended before ${what}:\n${text()}`);
      return check();
    }, () => `${what}; the supervisor's log:\n${text()}`),
    memory: () => (LINUX ? fs.readdirSync(path.join(shm, `hb-run-${process.getuid()}`)) : []),
    sweep: () => { if (LINUX) sweepMemoryTmp(path.join(shm, `hb-run-${process.getuid()}`)); },
    async childEnds() {
      self.set('child-go');
      // The child writes its number itself, so it ran at the time of the file.
      const pid = Number(fs.readFileSync(at('child.pid'), 'utf8')), ranAt = fs.statSync(at('child.pid')).mtimeMs;
      await until(() => !stillRuns(pid, ranAt), () => `the started child ${pid} to end`);
    },
    async engineEnds() { engine.stdin.end(); await ended(engine); },
  };
  t.after(async () => {
    self.set('child-go');
    if (supervisor.exitCode === null) self.set('crash');
    await Promise.all([ended(supervisor), self.engineEnds()]);
    if (fs.existsSync(at('child.pid'))) await self.childEnds();
  });
  return self;
}
// The supervisor's two lines about looks, in their order.
const CHANGES = /^hb: looks at run \S+ (?:fail|work again)/;
const changes = (r) => r.lines(CHANGES).map((line) => (line.includes('work again') ? 'work again' : 'fail'));

for (const form of ['throws', 'no-pipe']) {
  test(`#1 the supervisor goes on after one look whose program could not be started (${form})`, async (t) => {
    const r = await supervised(t, { fault: `${form} once` });
    await r.see(() => r.stamps() >= 2, 'two looks after the failed one');
      assert.equal(r.faults(), 1);
    assert.deepEqual(changes(r), ['fail', 'work again'], r.text());
    assert.equal(supervisionOf(r.project, r.id).spendEnforced, true);
    // The run ends: its supervisor reads the final status, removes the message and turns to recording the result.
    r.save({ status: 'completed' });
    r.set('child-go');
    await ended(r.supervisor);
    assert.equal(r.supervisor.exitCode, 0, r.text());
    assert.doesNotMatch(r.text(), /final status and failure evidence unavailable/);
    assert.equal(r.lines(new RegExp(`^hb: recording run ${r.id} `)).length, 1, r.text());
    assert.equal(fs.existsSync(r.messageDir), false, 'the message folder goes with the run');
    assert.deepEqual(r.memory(), [], 'the temp folder in memory goes with the run');
  });
}

test('#2 looks that keep failing are named once, count as no enforced limit, and leave the folders of a run nothing is known about', async (t) => {
  const r = await supervised(t, { fault: 'throws always' });
  await r.see(() => r.faults() >= 3, 'three failed looks');
  assert.deepEqual(changes(r), ['fail'], r.text());
  const { state, spendEnforced } = supervisionOf(r.project, r.id);
  assert.deepEqual({ state, spendEnforced }, { state: 'supervised', spendEnforced: false });
  r.set('child-go');
  await ended(r.supervisor);
  assert.equal(r.supervisor.exitCode, 0, r.text());
  assert.deepEqual(changes(r), ['fail'], r.text());
  assert.equal(r.stamps(), 0, 'no look checked the limit');
  assert.equal(r.lines(/^hb: final status and failure evidence unavailable for run /).length, 1, r.text());
  assert.ok(fs.existsSync(path.join(r.messageDir, 'message.md')), 'no answer is no proof that the run ended');
  assert.equal(r.memory().length, LINUX ? 1 : 0);
});

test('#7 a spend check that throws writes no enforcement stamp, and the supervisor goes on', async (t) => {
  // A step list with an entry that is no step makes the sum of the run's spend throw.
  const r = await supervised(t, { nodes: [null] });
  await r.see(() => changes(r).length || r.stamps(), 'the first look');
  assert.equal(r.stamps(), 0, `a limit that was not checked is shown as enforced:\n${r.text()}`);
  assert.deepEqual(changes(r), ['fail'], r.text());
  r.save({ nodes: [] });
  await r.see(() => r.stamps() >= 1, 'a look that checks the limit');
  assert.deepEqual(changes(r), ['fail', 'work again'], r.text());
  assert.equal(journalLines(r.project).filter((row) => row.launch === 'L1').length, 1, 'the run was named once');
});

const FIRST = {
  'the supervisor ends first': { status: 'running', async end(r) { r.set('crash'); await ended(r.supervisor); assert.equal(r.supervisor.exitCode, 1); assert.match(r.text(), /an error outside a look/); } },
  'only its child ends, the run is listed as running': { status: 'running', async end(r) { r.set('child-go'); await ended(r.supervisor); assert.equal(r.supervisor.exitCode, 0); } },
  'its child ends at a pause of the run': { status: 'paused', async end(r) { r.set('child-go'); await ended(r.supervisor); assert.equal(r.supervisor.exitCode, 0); } },
};
for (const [name, { status, end }] of Object.entries(FIRST)) {
  test(`#8 the run keeps its message folder and its temp folder in memory while it goes on: ${name}`, async (t) => {
    const r = await supervised(t);
    await r.see(() => r.stamps() >= 1, 'a look');
    r.save({ status });
    await end(r);
    r.sweep();
    assert.ok(fs.existsSync(path.join(r.messageDir, 'message.md')), 'the message stays');
    assert.equal(r.memory().length, LINUX ? 1 : 0, 'the temp folder in memory stays');
    await r.engineEnds();
    r.sweep();
    assert.deepEqual(r.memory(), [], 'the sweep after the end of the run removes the temp folder in memory');
  });
}

test('the temp folder in memory of a paused run goes with the supervisor when the run\'s process has ended; its message stays', async (t) => {
  const r = await supervised(t);
  await r.see(() => r.stamps() >= 1, 'a look');
  r.save({ status: 'paused' });
  await r.engineEnds();
  r.set('child-go');
  await ended(r.supervisor);
  assert.deepEqual(r.memory(), [], r.text());
  assert.ok(fs.existsSync(path.join(r.messageDir, 'message.md')), 'the message stays');
});

for (const [code, kept] of [['1', true], ['2', false]]) {
  test(`a start Archon accepted and still holds when its follower ends with ${code} ${kept ? 'keeps' : 'loses'} its message`, async (t) => {
    const r = await supervised(t, { pending: code });
    await r.see(() => r.lines(/^hb archon pending$/).length, 'the accepted start');
    r.set('child-go');
    await ended(r.supervisor);
    assert.equal(fs.existsSync(path.join(r.messageDir, 'message.md')), kept, r.text());
  });
}

test('the supervisor goes on when the run journal cannot be written as the run is named, and names it once when it can', async (t) => {
  const r = await supervised(t, { stateFolder: false });
  await r.see(() => changes(r).length, 'the failed look');
  assert.deepEqual([changes(r), r.stamps()], [['fail'], 0], r.text());
  fs.mkdirSync(path.join(r.project, '.hornbook'));
  await r.see(() => r.stamps() >= 2, 'two looks after the journal is back');
  assert.deepEqual(changes(r), ['fail', 'work again'], r.text());
  assert.deepEqual(journalLines(r.project).filter((row) => row.launch === 'L1').map((row) => row.run), [r.id]);
});
