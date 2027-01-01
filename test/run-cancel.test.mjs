// DH-96: hb run cancels its own Archon run when it is stopped, names the run at start and reports stale runs.
// A linked node binary under tools/archon/ is the stand-in Archon; a --require shim answers from files in STATE.
// Each started process records its own pid and start time, and a cleanup ends it only by that record (DH-174).
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { localSocket } from '../src/local-socket.mjs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { listenOn, socketAddress } from './socket-address.mjs';
import { armStallDump } from './stall-dump.mjs';
import { staleRuns } from '../src/archon.mjs';
import { engineCommand } from '../src/engine-command.mjs';
import { releaseCommand, unconfirmedCleanup } from '../src/run-cancel.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { endRecordedPid, stillRuns } from './started-pid.mjs';
import { ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { noteOwner, playLaterProgram } from './later-program.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

// DH-906: a case still running after 120 s leaves a dump of what the test holds open (docs/testing.md, "Stalled supervisor tests").
armStallDump(import.meta.url, { folders: [TEST_TMP] });

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-cancel-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
// The stand-in run and its descendant connect here and say who they are; their connection closes when they end.
const PIPE = socketAddress(root, 'ipc');
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
// A started grandchild records its own pid and start time in the file it is given, and says hello with the same record.
const HELLO_GRANDCHILD = `import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => { const record = { pid: process.pid, startTime: startTimeOf(process.pid) }; require('fs').writeFileSync(process.argv[1], JSON.stringify(record)); require('net').connect(${JSON.stringify(PIPE)}).write(JSON.stringify({ role: 'grandchild', ...record }) + '\\n'); }); setTimeout(() => process.exit(), 120000);`;

fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const relDir = path.join(p, '.harness/releases/test');
fs.mkdirSync(relDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
const gates = { 'hornbook-selftest': ['x'] };
const facts = writeWorkflows(relDir, gates);
const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
spawnSync('git', ['add', '-f', '.harness/active.json', '.harness/ledger.json'], { cwd: p, windowsHide: true });
spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
importHost(ROOT, builder, { HB_HOME: home });

// Flag files in STATE choose the stand-in's behaviour; argv.jsonl logs every call. Hangs ignore SIGTERM on purpose.
// The run says hello on PIPE once it is ready; with print.split it writes the rest of its log path when the test says so.
const SHIM = standInSource({ STATE, PIPE, UUID, HELLO_GRANDCHILD, HELPER });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, SHIM);
const env = { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
Object.assign(process.env, env);
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const flag = (...names) => { for (const n of names) fs.writeFileSync(path.join(STATE, n), ''); };
const state = (runs) => publishStandInState(fs, STATE, { runs });
const calls = (sub) => {
  const f = path.join(STATE, 'argv.jsonl');
  const all = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return sub ? all.filter((a) => a[0] === sub) : all;
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Waits for an event; the time limit only turns a missing event into a failure.
const within = (promise, what, ms = 60000) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
};
// The first entry of list that matches, now or when the emitter announces a new one.
const first = (list, emitter, ok, what) => new Promise((resolve, reject) => {
  const cleanup = () => { clearTimeout(timer); emitter.off('new', check); };
  const check = () => { const x = list.find(ok); if (x) { cleanup(); resolve(x); } };
  const timer = setTimeout(() => { cleanup(); reject(new Error(`timed out waiting for ${what}`)); }, 60000);
  emitter.on('new', check);
  check();
});

const peers = [];
const arrived = new EventEmitter();
const server = net.createServer((sock) => {
  let buf = '';
  const closed = new Promise((r) => sock.on('close', r));
  sock.on('error', () => {});
  sock.on('data', (d) => {
    if (buf === null || !(buf += d).includes('\n')) return;
    peers.push({ ...JSON.parse(buf), sock, closed });
    buf = null;
    arrived.emit('new');
  });
});
await listenOn(server, PIPE);
after(() => { for (const x of peers) x.sock.destroy(); server.close(); });
// The next stand-in process of a role that has said hello; each is handed out once.
const peer = async (role) => {
  const x = await first(peers, arrived, (y) => y.role === role && !y.taken, `the stand-in ${role}`);
  x.taken = true;
  return x;
};
// Ends a leftover descendant by the record it wrote about itself, and waits for its connection to close: Windows cannot
// remove the temporary folder while it runs.
const end = async (x) => { await endRecordedPid(x.pid, x.startTime); await within(x.closed, `process ${x.pid} to end`); };
// DH-169: a freed pid can be taken by another program within seconds, so the dead owner is DEAD_PID, which installDeadPid() answers as gone.
after(installDeadPid());
const deadPid = () => DEAD_PID;
// Waits until a pid has ended; a wait that starts long after the end gives the start time of the process too. Windows reports a killed process as gone only once it has ended, Linux a zombie until it is reaped.
const gone = (pid, startTime) => within(new Promise((resolve) => { const check = () => (stillRuns(pid, startTime) ? setTimeout(check, 50) : resolve()); check(); }), `process ${pid} to end`);
const owner = (pid, host = os.hostname()) => ({ execution_owner: { host, pid } });
// The sentence every message that gives the abandon command carries (DH-934).
const EFFECT = 'Archon\'s workflow abandon removes the run\'s worktree with any uncommitted files and keeps its branch.';
const message = (status) => `hb: run ${UUID} cancelled after SIGINT; Archon reports it ${status}; nothing recorded; ${unconfirmedCleanup()}`;

// Starts runWorkflow with its own signal emitter and records every stderr line with whether `workflow run` had been called.
// `extra` adds options to the call (the naming bound).
function start(t, queryTimeout = 30000, extra = {}) {
  const signals = new EventEmitter();
  const errors = [];
  const logs = [];
  const said = new EventEmitter();
  t.mock.method(console, 'error', (m) => { errors.push({ m: String(m), afterRun: calls('run').length > 0 }); said.emit('new'); });
  t.mock.method(console, 'log', (m) => { logs.push(String(m)); said.emit('new'); });
  const run = runWorkflow(p, 'hornbook-selftest', 'x', { noWorktree: true, signals, queryTimeout, ...extra });
  let settled = false, result;
  const runEvents = new EventEmitter();
  const outcome = run.then((value) => ({ value }), (error) => ({ error })).then((r) => {
    settled = true;
    result = r;
    runEvents.emit('settled', r);
    return r;
  });
  const evidence = () => {
    const files = fs.existsSync(STATE) ? fs.readdirSync(STATE) : [];
    const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return '(unavailable)'; } };
    return `flags/files: ${files.join(', ')}\nargv: ${read(path.join(STATE, 'argv.jsonl'))}\nstate: ${read(path.join(STATE, 'state.json'))}\nlast-run: ${read(path.join(p, '.harness', `last-run-${process.pid}.log`))}`;
  };
  const cleanup = async () => {
    if (!settled) { process.stderr.write(`owned run cleanup before fixture reset: ${evidence()}\n`); signals.emit('SIGINT'); }
    await outcome;
  };
  t.after(cleanup);
  const ownedPeer = (role, ms = 60000) => new Promise((resolve, reject) => {
    let finished = false;
    const close = () => { finished = true; clearTimeout(timer); arrived.off('new', check); runEvents.off('settled', ended); };
    const check = () => {
      const x = peers.find((y) => y.role === role && !y.taken);
      if (x) { x.taken = true; close(); resolve(x); }
    };
    const fail = (text) => { if (!finished) { close(); reject(new Error(`${text}\n${evidence()}`)); } };
    const timer = setTimeout(() => fail(`timed out waiting for the stand-in ${role}`), ms);
    const ended = (r) => fail(`owned run ended before stand-in ${role}: ${r.error ? r.error.stack : JSON.stringify(r.value)}`);
    arrived.on('new', check);
    runEvents.on('settled', ended);
    check();
    if (settled && !finished) ended(result);
  });
  const done = async () => {
    const r = await run;
    for (const s of SIGNALS) assert.equal(signals.listenerCount(s), 0, `${s} listener left`);
    return r;
  };
  return {
    signals, done, peer: ownedPeer, cleanup,
    lines: (re) => errors.filter((e) => re.test(e.m)),
    line: (re) => first(errors, said, (e) => re.test(e.m), String(re)),
    logged: (re) => first(logs, said, (m) => re.test(m), String(re)),
  };
}

beforeEach(() => {
  // A hello that arrived before this case began, such as one an earlier failed case left, is not this case's.
  for (const x of peers) x.taken = true;
  resetStandInDirectory(fs, STATE);
  fs.rmSync(path.join(p, '.harness/runs.jsonl'), { force: true });
  state([]);
});

// Each case is its own top-level test: the group is not a test, and its sum hid the individual cases from a report.
{
  for (const mode of ['whole', 'split']) {
    test(`names the run as soon as Archon prints its log path (${mode}), then SIGINT cancels it and records no verdict`, async (t) => {
      if (mode === 'split') flag('print.split');
      const s = start(t);
      const { pid, startTime, sock } = await s.peer('run');
      if (mode === 'split') {
        // hb has handled the first part of the log path before the stand-in writes the rest.
        await s.logged(/\[stand-in\] Started/);
        assert.equal(s.lines(/started/).length, 0, 'the first part does not name the run');
        sock.write('rest\n');
      }
      await s.line(/started/);
      assert.ok(alive(pid), 'the run is still going when its id is shown');
      s.signals.emit('SIGINT');
      const r = await s.done();
      assert.deepEqual(r, { run: UUID, status: 'cancelled', verdict: 'cancelled', cleanup: 'unknown', signal: 'SIGINT', exitCode: 130, problems: [], recorded: null, message: message('cancelled') });
      assert.deepEqual(s.lines(/started/).map((e) => e.m), [`hb: run ${UUID} started`]);
      assert.equal(calls('cancel').length, 1);
      assert.equal(calls('abandon').length, 0);
      assert.equal(calls('get').filter((a) => a.includes('--verbose')).length, 0);
      assert.ok(!stillRuns(pid, startTime), 'the stand-in run has exited');
      // DH-1180: the launch line records the run's charge mode; a cancelled run still records no verdict.
      const journal = fs.existsSync(path.join(p, '.harness/runs.jsonl'))
        ? fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
      assert.deepEqual(journal.map((l) => [l.run, l.billing, l.verdict, l.stopped]), [[UUID, 'charged', undefined, undefined]]);
    });
  }

  test('SIGTERM exits 143 and a second signal cancels nothing more', async (t) => {
    const s = start(t);
    await s.peer('run');
    s.signals.emit('SIGTERM');
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.equal(r.exitCode, 143);
    assert.equal(r.signal, 'SIGTERM');
    assert.equal(calls('cancel').length, 1);
  });

  test('a run still running after cancel is abandoned; still running after both, the abandon command is printed', async (t) => {
    flag('cancel.keep');
    let s = start(t);
    await s.peer('run');
    s.signals.emit('SIGINT');
    let r = await s.done();
    assert.deepEqual(calls().filter((a) => ['cancel', 'abandon'].includes(a[0])), [['cancel', UUID], ['abandon', UUID]]);
    assert.equal(r.message, message('cancelled'));

    fs.rmSync(path.join(STATE, 'run.pid'));
    state([]);
    flag('abandon.keep');
    s = start(t);
    const { pid, startTime } = await s.peer('run');
    s.signals.emit('SIGINT');
    r = await s.done();
    assert.equal(r.message, `hb: run ${UUID} is still running after SIGINT; release it with: ${engineCommand(bin, engineHome('test'))} workflow abandon ${UUID}; ${unconfirmedCleanup()}. ${EFFECT}`);
    assert.equal(r.exitCode, 130);
    assert.ok(!stillRuns(pid, startTime), 'hb stops its Archon process itself');
  });

  // DH-934: a build run still active after the cancel, with a file left in its worktree, is not abandoned; the stop result names it.
  test('a hornbook-task run left with uncommitted files is not abandoned, and the stop result names the files and the folder', async (t) => {
    const dir = fs.mkdtempSync(path.join(root, 'dirty-'));
    spawnSync('git', ['init', '-q', dir], { windowsHide: true });
    fs.writeFileSync(path.join(dir, 'leftover.txt'), 'x\n');
    flag('cancel.keep');
    const s = start(t);
    await s.peer('run');
    await s.line(/started/);
    const runs = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')).runs;
    Object.assign(runs[0], { workflow_name: 'hornbook-task', working_path: dir, user_message: 'build it' });
    state(runs);
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.equal(r.status, 'running');
    assert.ok(r.message.startsWith(`hb: run ${UUID} is still running after SIGINT; release it with: ${engineCommand(bin, engineHome('test'))} workflow abandon ${UUID}; process cleanup `), r.message);
    assert.ok(r.message.endsWith(`. The run's message names no task, so hb could not tell which files its claim covers and saved nothing. Uncommitted in the run's worktree ${dir} (1 file): leftover.txt. hb does not save these: copy them out of that worktree, do not commit them by hand, before you run the command, because workflow abandon deletes them with it. ${EFFECT}`), r.message);
    assert.equal(calls('abandon').length, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'leftover.txt'), 'utf8'), 'x\n');
  });

  test('a hanging status read leads to no abandon and a check command', async (t) => {
    flag('get.hang');
    const s = start(t, 2000);
    const { pid, startTime } = await s.peer('run');
    // The run's id is known before the signal, so the cancel reads the status alone; the ownership read is not the one under test.
    await s.line(/started/);
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.equal(calls('abandon').length, 0);
    assert.ok(!stillRuns(pid, startTime));
    assert.equal(r.status, null);
    assert.equal(r.exitCode, 130);
    assert.equal(r.message, `hb: run ${UUID} was asked to cancel after SIGINT, but Archon did not report its status; check it with: ${engineCommand(bin, engineHome('test'))} workflow get ${UUID}; ${unconfirmedCleanup()}`);
  });

  test('an Archon process that ignores SIGTERM is still stopped', async (t) => {
    flag('ignore-term', 'cancel.keep', 'abandon.keep');
    const s = start(t);
    const { pid, startTime } = await s.peer('run');
    s.signals.emit('SIGINT');
    await s.done();
    assert.ok(!stillRuns(pid, startTime));
  });

  test('a signal after Archon exits but while a descendant holds its output still cancels and returns', async (t) => {
    flag('grandchild', 'run.exits');
    const s = start(t);
    const run = await s.peer('run');
    const grandchild = await peer('grandchild');
    t.after(() => end(grandchild));
    // Its connection closes a moment before its process ends, and until then hb rightly ends the descendant too.
    await gone(run.pid);
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.equal(r.message, message('cancelled'));
    assert.ok(alive(grandchild.pid), 'the descendant still holds the pipe');
  });

  test('a SIGINT that stops the run leaves neither its stand-in Archon nor a grandchild running, even one that ignores SIGTERM', async (t) => {
    flag('grandchild.tree', 'grandchild.resists');
    const s = start(t);
    const run = await s.peer('run');
    const grandchild = await peer('grandchild');
    t.after(() => endRecordedPid(grandchild.pid, grandchild.startTime));
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.equal(r.message, message('cancelled'));
    assert.ok(!stillRuns(run.pid, run.startTime), 'the stand-in Archon has ended');
    await gone(grandchild.pid, grandchild.startTime);
  });
}

describe('a signal before Archon names the run', () => {
  test('cancels the one new run this Archon process owns', async (t) => {
    flag('print.none');
    const s = start(t);
    await s.peer('run');
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.deepEqual(calls('cancel'), [['cancel', UUID]]);
    assert.equal(r.run, UUID);
    assert.equal(s.lines(/started/).length, 0);
  });

  for (const [what, flags] of [['another process owns the new run', ['owner.pid']], ['there is no new run', ['run.unlisted']]]) {
    test(`cancels nothing when ${what}`, async (t) => {
      flag('print.none', ...flags);
      fs.writeFileSync(path.join(STATE, 'owner.pid'), String(process.pid));
      const s = start(t);
      const { pid, startTime } = await s.peer('run');
      s.signals.emit('SIGINT');
      const r = await s.done();
      assert.equal(calls('cancel').length + calls('abandon').length, 0);
      assert.ok(!stillRuns(pid, startTime));
      assert.equal(r.run, null);
      assert.equal(r.exitCode, 130);
      assert.ok(r.message.startsWith('hb: SIGINT received before Archon named the run; nothing cancelled'), r.message);
    });
  }
});

// DH-938: the bound on the wait for Archon to name a run. The test holds the timer runWorkflow registers and fires it itself,
// after the event its case needs: the stand-in's hello follows its run registration (or its skipping it), so no short real
// bound races the stand-in's start-up (docs/testing.md, "Time limits on a busy machine").
describe('the naming bound', () => {
  const NAMING_MS = 300000;
  const bound = () => {
    const timers = [];
    const named = [];
    return { timers, named, options: { namingMs: NAMING_MS, namingTimer: (fn, ms) => { timers.push({ fn, ms }); return {}; }, onNamed: (id) => named.push(id) } };
  };
  const registered = (b) => assert.deepEqual(b.timers.map((x) => x.ms), [NAMING_MS], 'one timer with the bound');

  test('ends a launch with no run of its own and says no run was named, not that a signal came', async (t) => {
    flag('print.none', 'run.unlisted');
    const b = bound();
    const s = start(t, 30000, b.options);
    const { pid, startTime } = await s.peer('run');
    registered(b);
    b.timers[0].fn();
    const r = await s.done();
    assert.ok(r.message.startsWith('hb: no run was named within 300 s'), r.message);
    assert.equal(r.verdict, 'interrupted');
    assert.equal(r.run, null);
    assert.equal(r.exitCode, 143);
    assert.ok(!stillRuns(pid, startTime), 'the Archon process has ended');
    assert.equal(calls('cancel').length + calls('abandon').length, 0);
    assert.deepEqual(b.named, []);
    assert.equal(s.lines(/no run was named within 300 s/).length, 1);
    assert.equal(s.lines(/received|started/).length, 0);
  });

  test('names the one run its own process owns and lets the launch go on, once', async (t) => {
    flag('print.none', 'complete.on.signal');
    const b = bound();
    const s = start(t, 30000, b.options);
    const run = await s.peer('run');
    registered(b);
    b.timers[0].fn();
    assert.deepEqual(b.named, [UUID]);
    assert.deepEqual(s.lines(/started/).map((e) => e.m), [`hb: run ${UUID} started`]);
    assert.ok(alive(run.pid), 'the Archon process still runs');
    assert.equal(calls('cancel').length, 0);
    run.sock.write('complete\n');
    const r = await s.done();
    assert.equal(r.run, UUID);
    assert.equal(r.status, 'completed');
    assert.equal(r.signal, undefined);
    assert.deepEqual(b.named, [UUID], 'its exit names it no second time');
    assert.equal(s.lines(/started/).length, 1);
  });

  test('refuses a launch when the pre-launch inventory cannot prove a run is new', async (t) => {
    flag('runs.limit', 'runs.cap', 'run.completes');
    state(Array.from({ length: 21 }, (_, i) => ({ id: `old-${i}`, status: 'completed', workflow_name: 'other' })));
    const s = start(t, 30000, bound().options);
    await assert.rejects(s.done(), /cannot establish complete Archon run inventory/);
    assert.equal(calls('run').length, 0);
  });

  test('does not name or cancel from an incomplete post-launch inventory', async (t) => {
    flag('print.none', 'runs.limit');
    const b = bound();
    const s = start(t, 30000, b.options);
    await s.peer('run');
    const current = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')).runs;
    current.unshift(...Array.from({ length: 21 }, (_, i) => ({ id: `other-${i}`, status: 'completed', workflow_name: 'other' })));
    state(current);
    flag('runs.cap');
    b.timers[0].fn();
    assert.deepEqual(b.named, [], 'a truncated listing cannot prove a unique owner');
    const result = await s.done();
    assert.equal(result.run, null);
    assert.equal(result.verdict, 'interrupted');
    assert.equal(calls('cancel').length, 0);
  });

  for (const route of ['bound', 'signal']) {
    test(`finds only the new owned run beyond a truncated listing on ${route}`, async (t) => {
      flag('print.none', 'complete.on.signal', 'runs.limit');
      const old = Array.from({ length: 1001 }, (_, i) => ({ id: `old-${i}`, status: 'completed', workflow_name: 'other' }));
      state(old);
      const b = bound();
      const s = start(t, 30000, b.options);
      const run = await s.peer('run');
      const current = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')).runs;
      // Simulate PID reuse for an old run outside the baseline's first 1000, plus newer concurrent runs.
      current[0].metadata = owner(run.pid);
      current.push(...Array.from({ length: 25 }, (_, i) => ({ id: `newer-${i}`, status: 'completed', workflow_name: 'other' })));
      state(current);
      registered(b);
      if (route === 'bound') {
        b.timers[0].fn();
        assert.deepEqual(b.named, [UUID]);
        assert.ok(alive(run.pid));
        run.sock.write('complete\n');
        assert.equal((await s.done()).run, UUID);
      } else {
        s.signals.emit('SIGINT');
        assert.equal((await s.done()).run, UUID);
        assert.deepEqual(calls('cancel'), [['cancel', UUID]]);
      }
      assert.ok(calls('runs').some((args) => args.includes('10000')), 'the truncated baseline is expanded');
    });
  }

  test('leaves a run the output has named alone; a SIGINT then cancels it as without the bound', async (t) => {
    const b = bound();
    const s = start(t, 30000, b.options);
    const { pid } = await s.peer('run');
    await s.line(/started/);
    registered(b);
    const listed = calls('runs').length;
    b.timers[0].fn();
    assert.deepEqual(b.named, [UUID]);
    assert.ok(alive(pid), 'the Archon process still runs');
    assert.equal(calls('cancel').length, 0);
    assert.equal(calls('runs').length, listed, 'no lookup of the run');
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.deepEqual(r, { run: UUID, status: 'cancelled', verdict: 'cancelled', cleanup: 'unknown', signal: 'SIGINT', exitCode: 130, problems: [], recorded: null, message: message('cancelled') });
    b.timers[0].fn();
    assert.equal(calls('cancel').length, 1, 'a bound that fires after the stop does nothing more');
  });
});

test('readiness reports the actual early run result without waiting for the timeout', async (t) => {
  flag('run.completes');
  const s = start(t);
  await assert.rejects(s.peer('run'), /owned run ended before stand-in run: .*"status":"completed"/);
  const result = await s.done();
  assert.equal(result.status, 'completed');
  assert.equal(arrived.listenerCount('new'), 0);
});

test('a readiness timeout keeps evidence and settles the owned run before state reset', async (t) => {
  flag('run.nohello');
  const s = start(t);
  await s.line(/started/);
  await assert.rejects(s.peer('run', 100), (error) => {
    assert.match(error.message, /timed out waiting for the stand-in run/);
    assert.match(error.message, /run.nohello/);
    assert.match(error.message, /argv:/);
    assert.match(error.message, /state:/);
    assert.match(error.message, /last-run:/);
    return true;
  });
  assert.equal(arrived.listenerCount('new'), 0);
  t.after(async () => {
    assert.equal((await s.done()).verdict, 'cancelled');
    assert.equal(calls('cancel').length, 1);
  });
});

test('without a signal a run ends as before and leaves no listeners', async (t) => {
  flag('run.completes');
  const s = start(t);
  const r = await s.done();
  assert.equal(r.run, UUID);
  assert.equal(r.status, 'completed');
  assert.equal(r.verdict, 'blocked');
  assert.equal(r.signal, undefined);
  assert.equal(calls('cancel').length, 0);
});

describe('stale runs', () => {
  test('only a running run whose owner process on this machine has gone is reported, before the new run starts', async (t) => {
    const dead = deadPid();
    state([
      { id: 'run-a', workflow_name: 'hornbook-groom', status: 'running', metadata: owner(dead) },
      { id: 'run-b', workflow_name: 'hornbook-groom', status: 'running', metadata: owner(process.pid) },
      { id: 'run-c', workflow_name: 'hornbook-groom', status: 'running', metadata: owner(dead, `not-${os.hostname()}`) },
      { id: 'run-d', workflow_name: 'hornbook-groom', status: 'paused', metadata: owner(dead) },
      { id: 'run-e', workflow_name: 'hornbook-groom', status: 'running', metadata: {} },
    ]);
    assert.deepEqual(staleRuns(p, { timeout: 30000 }), [{ id: 'run-a', workflow: 'hornbook-groom', pid: dead }]);
    const s = start(t);
    await s.peer('run');
    const stale = s.lines(/marked running/);
    // The test engine's home is under the base, so the command names it (DH-1152): the base is not where the run lives.
    const engineHome = path.join(process.env.ARCHON_HOME, 'hornbook-engines', 'test');
    assert.deepEqual(stale, [{ m: `hb: run run-a (hornbook-groom) is marked running but its owner, process ${dead} on this machine, has gone; release it with: ${engineCommand(bin, engineHome)} workflow abandon run-a. ${EFFECT}`, afterRun: false }]);
    s.signals.emit('SIGINT');
    await s.done();
    assert.deepEqual(calls('cancel'), [['cancel', UUID]]);
    assert.equal(calls('abandon').length, 0);
  });

  for (const mode of ['fail', 'invalid', 'hang']) {
    test(`a status read that ends in ${mode} reports nothing and the run still starts`, async (t) => {
      state([{ id: 'run-a', workflow_name: 'hornbook-groom', status: 'running', metadata: owner(deadPid()) }]);
      flag(`status.${mode}`);
      assert.deepEqual(staleRuns(p, { timeout: 1000 }), []);
      const s = start(t, mode === 'hang' ? 2000 : 30000);
      await s.peer('run');
      assert.equal(s.lines(/marked running/).length, 0);
      s.signals.emit('SIGINT');
      await s.done();
    });
  }
});

// Real asynchronous gate under the stand-in Archon; cleanup verifies the exact fixture identity.
function ownedGate(t) {
  const repo = path.join(STATE, 'gate-repo'), out = path.join(STATE, 'gate-out');
  const shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const identityFile = path.join(STATE, 'check-identity.json');
  const script = path.join(STATE, 'check.cjs');
  fs.writeFileSync(script, `const fs = require('fs'); const stat = fs.readFileSync('/proc/' + process.pid + '/stat', 'utf8'); fs.writeFileSync(${JSON.stringify(identityFile)}, JSON.stringify({ pid: process.pid, start: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] })); setTimeout(() => {}, 120000);`);
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ test: `"${process.execPath}" "${script}"` }));
  fs.writeFileSync(path.join(STATE, 'gate.fixture'), JSON.stringify({ gate: path.join(ROOT, 'components/workflows/.shared/gate.mjs'), repo, out }));
  const identity = () => { try { return JSON.parse(fs.readFileSync(identityFile)); } catch { return null; } };
  const stillOwned = (id) => { try { const stat = fs.readFileSync(`/proc/${id.pid}/stat`, 'utf8'); const f = stat.slice(stat.lastIndexOf(')') + 2).split(' '); return f[0] !== 'Z' && f[19] === id.start; } catch { return false; } };
  t.after(() => { const id = identity(); if (id && stillOwned(id)) try { process.kill(id.pid, 'SIGKILL'); } catch {} });
  return { identity, stillOwned };
}

test('an already failed backend remains failed when cancellation is requested', async (t) => {
  flag('cancel.keep');
  const s = start(t);
  await s.peer('run');
  const current = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  current.runs[0].status = 'failed';
  publishStandInState(fs, STATE, current);
  s.signals.emit('SIGINT');
  const result = await s.done();
  assert.equal(result.status, 'failed');
  assert.equal(result.verdict, 'interrupted');
  assert.equal(result.cleanup, 'unknown');
  assert.match(result.message, /Archon reports run .* failed/);
});

test('owned asynchronous gate check ends after foreground cancellation', { skip: process.platform !== 'linux' }, async (t) => {
  const fixture = ownedGate(t);
  const s = start(t);
  await s.peer('run');
  const wait = async (check, what) => { const deadline = performance.now() + 60000; while (!check()) { if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`); await new Promise(r => setTimeout(r, 20)); } };
  await wait(fixture.identity, 'check identity');
  const id = fixture.identity();
  assert.ok(fixture.stillOwned(id));
  s.signals.emit('SIGINT');
  const result = await s.done();
  assert.equal(result.status, 'cancelled');
  assert.equal(result.cleanup, 'unknown');
  await wait(() => !fixture.stillOwned(id), 'owned check cleanup');
});

test('a normal launch returns while the run continues and cancellation by ID stops it', async (t) => {
  flag('grandchild.tree', 'cancel.refuse-live');
  // Each record the fixture processes wrote about themselves is ended separately, including the supervisor's, after a failure too.
  t.after(async () => {
    const files = fs.existsSync(STATE) ? fs.readdirSync(STATE).filter((f) => /^supervisor-.*\.pid$/.test(f)).map((f) => path.join(STATE, f)) : [];
    for (const name of ['grandchild.pid', 'run.pid']) if (fs.existsSync(path.join(STATE, name))) files.push(path.join(STATE, name));
    for (const file of files) {
      try {
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        await endRecordedPid(record.pid, record.startTime, { graceMs: 0 });
      } catch { /* not a record, or it ended before its record was read */ }
    }
  });
  // HB_TEST_SLOW_START names a preload that holds the launcher's stager start, to reproduce a launcher slow under load.
  const slow = process.env.HB_TEST_SLOW_START;
  const launcherEnv = { ...process.env, HB_ACTOR: '', ...(slow ? { NODE_OPTIONS: `${process.env.NODE_OPTIONS} --require="${slow.replaceAll('\\', '/')}"` } : {}) };
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', 'hornbook-selftest', 'x', '--no-worktree', '--project', p], { env: launcherEnv, windowsHide: true });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) await endTree(child, { graceMs: 0 }); });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  // A command the test starts and waits for gets 120 s (docs/testing.md, "Time limits on a busy machine").
  const code = await within(new Promise((resolve) => child.on('close', resolve)), 'the launcher to exit', 120000);
  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout);
  assert.equal(result.run, UUID);
  assert.match(result.log, /last-run-/);
  assert.match(result.wait, new RegExp(`hb run --wait ${UUID}`));
  const run = await peer('run');
  assert.ok(alive(run.pid), 'the run survives its launcher');
  assert.equal(calls('cancel').length, 0);
  const grandchild = await peer('grandchild');
  const cancelled = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--cancel', UUID, '--project', p], { env: process.env, windowsHide: true, timeout: 120000 });
  assert.equal(cancelled.status, 0, String(cancelled.stderr));
  assert.equal(JSON.parse(cancelled.stdout).status, 'cancelled');
  await gone(run.pid, run.startTime);
  await within(grandchild.closed, 'the descendant to end');
  assert.ok(!stillRuns(run.pid, run.startTime));
  assert.deepEqual(calls('cancel'), [['cancel', UUID]]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'))).runs[0].status, 'cancelled');
});


test('cancellation refuses a stale supervisor identity without signalling its reused PID', () => {
  const journal = path.join(p, '.harness/runs.jsonl');
  fs.writeFileSync(journal, JSON.stringify({ launch: 'old', run: UUID, host: os.hostname(), token: randomBytes(12).toString('hex'), log: 'old' }) + '\n');
  const cancelled = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--cancel', UUID, '--project', p], { env: process.env, windowsHide: true, timeout: 120000 });
  assert.notEqual(cancelled.status, 0);
  assert.match(String(cancelled.stderr), /cannot confirm supervisor cancellation/);
  assert.equal(calls('cancel').length, 0);
  assert.ok(alive(process.pid));
});


// DH-2185: a paused run whose supervisor cannot be asked, because another computer started it, keeps the reason and names
// the ways out, for the home that holds it.
test('cancelling a paused run started on another computer names check, its worktree, the abandon command for its home and retire', async (t) => {
  const engine = engineHome('test');
  fs.mkdirSync(engine, { recursive: true });
  t.after(() => removeFolder(engine));
  const wt = path.join(root, 'paused-worktree');
  state([{ id: UUID, workflow_name: 'hornbook-task', status: 'paused', working_path: wt }]);
  fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify({ launch: 'gone', run: UUID, host: 'another-computer', token: randomBytes(12).toString('hex') }) + '\n');
  const { cancelDetached } = await import('../src/detach.mjs');
  await assert.rejects(cancelDetached(p, UUID, { actor: 'claude:coord' }), (err) => {
    assert.match(err.message, /^supervisor ownership is missing, ambiguous or remote/);
    for (const part of [`hb run --check ${UUID} --as claude:coord`, wt, `${engineCommand(bin, engine)} workflow abandon ${UUID}`, `hb run --retire ${UUID}`]) assert.ok(err.message.includes(part), `${part} in: ${err.message}`);
    return true;
  });
  assert.equal(calls('abandon').length, 0);
  assert.equal(calls('cancel').length, 0);
});

// DH-3205
test('cancelling a run whose number a later program has names the ways on, and without a note it is left as running', async (t) => {
  const { cancelDetached } = await import('../src/detach.mjs');
  playLaterProgram(t);
  for (const [id, noted] of [['abcdef01-0000-4000-8000-000000000003', true], ['abcdef01-0000-4000-8000-000000000004', false]]) {
    if (noted) noteOwner(id, process.pid);
    state([{ id, workflow_name: 'hornbook-task', status: 'running', metadata: owner(process.pid) }]);
    await assert.rejects(cancelDetached(p, id, { actor: 'claude:coord' }), (e) => {
      assert.equal(/its process is gone.*hb run --resume .*hb run --wait /.test(e.message), noted, e.message);
      return true;
    });
  }
  assert.equal(calls('cancel').length + calls('abandon').length, 0);
});

test('a stale endpoint cannot impersonate a supervisor acknowledgement', async (t) => {
  const token = randomBytes(12).toString('hex');
  const address = localSocket(token, { bind: true });
  const fake = net.createServer((socket) => { socket.on('data', () => socket.end(JSON.stringify({ status: 'cancelled', proof: 'wrong' }))); });
  await new Promise((resolve, reject) => { fake.once('error', reject); fake.listen(address, resolve); });
  t.after(() => fake.close());
  fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify({ launch: 'old', run: UUID, host: os.hostname(), token }) + '\n');
  const { cancelDetached } = await import('../src/detach.mjs');
  await assert.rejects(cancelDetached(p, UUID), /cancellation was not confirmed/);
  assert.equal(calls('cancel').length, 0);
});


test('a proven failed or completed status says the run had ended, and still exits nonzero: cleanup is not confirmed (DH-660)', async (t) => {
  const token = randomBytes(12).toString('hex');
  const address = localSocket(token, { bind: true });
  const fake = net.createServer((socket) => { socket.on('data', (data) => {
    const request = JSON.parse(String(data)); const status = 'failed';
    const proof = createHmac('sha256', token).update(`${request.challenge}:${status}`).digest('hex');
    socket.end(JSON.stringify({ status, proof }));
  }); });
  await new Promise((resolve, reject) => { fake.once('error', reject); fake.listen(address, resolve); });
  t.after(() => fake.close());
  fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify({ launch: 'owned', run: UUID, host: os.hostname(), token }) + '\n');
  const { cancelDetached, cancelOutcome } = await import('../src/detach.mjs');
  // The command still fails, but with what is true: not "cannot confirm supervisor cancellation".
  await assert.rejects(cancelDetached(p, UUID), (err) => {
    assert.equal(err.message, `the run had already ended as failed: Archon reports run ${UUID} failed, not cancelled; ${unconfirmedCleanup()}`);
    return true;
  });
  assert.deepEqual(cancelOutcome(UUID, 'cancelled'), { run: UUID, status: 'cancelled', cleanup: 'unknown' });
  assert.throws(() => cancelOutcome(UUID, 'completed'), /^Error: the run had already ended as completed: /);
  for (const status of ['running', 'pending', 'paused', null]) assert.throws(() => cancelOutcome(UUID, status), /^Error: Archon reports .*process cleanup unconfirmed; to look for leftovers run: .*; check run/);
});

// DH-2165: a supervisor that stopped the run with the cancel marks its `failed` answer, and binds the mark with a proof of
// its own; the status-only proof stays as it is, so an older caller still verifies the answer and keeps the old words.
test('a proven cancel mark says the cancel stopped the run, and a mark the proof does not cover is refused', async (t) => {
  const token = randomBytes(12).toString('hex');
  const address = localSocket(token, { bind: true });
  const sign = (text) => createHmac('sha256', token).update(text).digest('hex');
  let forge = false;
  const answers = [];
  const fake = net.createServer((socket) => { socket.on('data', (data) => {
    const { challenge } = JSON.parse(String(data)); const status = 'failed';
    const answer = { status, cleanup: 'process cleanup confirmed: no process hb can read has /w as its working folder', proof: sign(`${challenge}:${status}`),
      stoppedByCancel: true, cancelProof: forge ? 'wrong' : sign(`${challenge}:${status}:stopped-by-cancel`) };
    answers.push({ challenge, answer });
    socket.end(JSON.stringify(answer));
  }); });
  await new Promise((resolve, reject) => { fake.once('error', reject); fake.listen(address, resolve); });
  t.after(() => fake.close());
  fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify({ launch: 'owned', run: UUID, host: os.hostname(), token }) + '\n');
  const { cancelDetached } = await import('../src/detach.mjs');
  await assert.rejects(cancelDetached(p, UUID), (err) => {
    assert.equal(err.message, `the cancel stopped run ${UUID}: Archon reports it failed, not cancelled; process cleanup confirmed: no process hb can read has /w as its working folder`);
    return true;
  });
  // A marked answer still verifies under today's status-only check, so an older caller reads it as before.
  const [{ challenge, answer }] = answers;
  assert.equal(answer.proof, sign(`${challenge}:failed`));
  forge = true;
  await assert.rejects(cancelDetached(p, UUID), /^Error: cannot confirm supervisor cancellation: /);
  assert.equal(calls('cancel').length, 0);
});

test('a signal before the run id is printed saves the generated task branch proof', async () => {
  const { project } = setup();
  fs.cpSync(path.join(p, '.harness/releases/test'), path.join(project, '.harness/releases/test'), { recursive: true });
  fs.copyFileSync(path.join(p, '.harness/active.json'), path.join(project, '.harness/active.json'));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
  git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json');
  git(project, 'commit', '-qm', 'activate test release');
  git(project, 'push', '-q', 'origin', 'main');
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  flag('print.none');
  const signals = new EventEmitter();
  const pending = runWorkflow(project, 'hornbook-task', '', { task: 'DH-1', actor: 'codex:w1', signals, queryTimeout: 30000 });
  await peer('run');
  signals.emit('SIGINT');
  const result = await pending;
  assert.equal(result.run, UUID);
  const lines = fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const proof = lines.find((line) => line.run === UUID && line.deliveryLaunch);
  assert.equal(proof.deliveryLaunch.task, 'DH-1');
  assert.match(proof.deliveryLaunch.branch, /^hb\/hornbook-task-\d+$/);
});

// DH-1237: a run hello that arrived before the case began (an earlier failed case leaves one) is never taken as the case's own.
// The group's `before` runs ahead of the file's beforeEach, as the earlier case's leftover does.
describe('a run hello left by an earlier case', () => {
  let leftover, client;
  before(async () => {
    client = net.connect(PIPE);
    client.on('error', () => {});
    client.write(JSON.stringify({ role: 'run', pid: DEAD_PID, startTime: 'left over' }) + '\n');
    leftover = await first(peers, arrived, (y) => y.pid === DEAD_PID, 'the left-over hello');
    assert.ok(!leftover.taken, 'the hello is untaken when the group starts');
  });
  after(() => client.destroy());

  test("a run hello left by an earlier case is not taken as this case's run", async (t) => {
    const s = start(t);
    const run = await s.peer('run');
    assert.notEqual(run, leftover);
    assert.notEqual(run.pid, DEAD_PID);
    assert.ok(alive(run.pid), "the case's own run is the one taken");
    s.signals.emit('SIGINT');
    assert.equal((await s.done()).status, 'cancelled');
  });
});

test('the command that gives up a run stands whole in the shell of its platform', () => {
  const odd = `/srv/Ann's "$HOME" \`x\`/`, posix = odd.replace("'", "'\\''"), ps = odd.replace("'", "''");
  for (const [platform, home, command] of [
    ['linux', `${odd}home`, `ARCHON_HOME='${posix}home' '${posix}archon' workflow abandon r1`],
    ['win32', `${odd}home`, `$env:ARCHON_HOME='${ps}home'; & '${ps}archon' workflow abandon r1`],
    ['linux', undefined, `'${posix}archon' workflow abandon r1`],
    ['win32', undefined, `& '${ps}archon' workflow abandon r1`],
  ]) assert.equal(releaseCommand(`${odd}archon`, 'r1', { ARCHON_HOME: home }, platform), command);
});
