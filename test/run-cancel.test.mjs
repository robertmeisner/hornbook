// DH-96: hb run cancels its own Archon run when it is stopped, names the run at start and reports stale runs.
// A copied node binary under tools/archon/ is the stand-in Archon; a --require shim answers from files in STATE.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { runWorkflow, staleRuns } from '../src/archon.mjs';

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
const PIPE = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(root)}-${process.pid}` : path.join(root, 'ipc');
const HELLO_GRANDCHILD = `require('net').connect(${JSON.stringify(PIPE)}).write(JSON.stringify({ role: 'grandchild', pid: process.pid }) + '\\n'); setTimeout(() => process.exit(), 120000);`;

fs.mkdirSync(path.dirname(bin), { recursive: true });
fs.copyFileSync(process.execPath, bin);
fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p]);
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ files: {}, preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', gates: { 'harness-selftest': ['x'] }, tools: { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } } }));

// Flag files in STATE choose the stand-in's behaviour; argv.jsonl logs every call. Hangs ignore SIGTERM on purpose.
// The run says hello on PIPE once it is ready; with print.split it writes the rest of its log path when the test says so.
const SHIM = `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), os = require('os');
  const f = (n) => path.join(${JSON.stringify(STATE)}, n), has = (n) => fs.existsSync(f(n));
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const hang = () => { process.on('SIGTERM', () => {}); sleep(60000); process.exit(0); };
  const state = () => JSON.parse(fs.readFileSync(f('state.json'), 'utf8'));
  const save = (s) => fs.writeFileSync(f('state.json'), JSON.stringify(s));
  const set = (id, status) => { const s = state(); const r = s.runs.find((x) => x.id === id); if (r) r.status = status; save(s); };
  const out = (o) => fs.writeSync(1, JSON.stringify(o));
  const [sub, id] = process.argv.slice(2);
  if (path.basename(process.argv[1] ?? '') === 'project') { fs.writeSync(1, '{"projects":[]}'); process.exit(0); }
  fs.appendFileSync(f('argv.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
  if (sub === 'status') {
    if (has('status.fail')) process.exit(1);
    if (has('status.invalid')) { fs.writeSync(1, '{oops'); process.exit(0); }
    if (has('status.hang')) hang();
    out({ runs: state().runs.filter((r) => ['running', 'paused'].includes(r.status)) });
  }
  if (sub === 'runs') out({ runs: state().runs });
  if (sub === 'get') { if (has('get.hang')) hang(); out(state().runs.find((r) => r.id === id) ?? {}); }
  if (sub === 'cancel' && !has('cancel.keep')) { try { process.kill(Number(fs.readFileSync(f('run.pid'), 'utf8'))); } catch {} set(id, 'cancelled'); }
  if (sub === 'abandon' && !has('abandon.keep')) set(id, 'cancelled');
  if (sub === 'run') {
    if (has('ignore-term')) process.on('SIGTERM', () => {});
    // detached: on Windows libuv's job object would otherwise end the descendant with this process. It runs the real node
    // outside the temporary folder, so it locks nothing there.
    if (has('grandchild')) {
      require('child_process').spawn(${JSON.stringify(process.execPath)}, ['-e', ${JSON.stringify(HELLO_GRANDCHILD)}], { stdio: 'inherit', detached: true, cwd: os.tmpdir(), windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } });
    }
    const owner = has('owner.pid') ? Number(fs.readFileSync(f('owner.pid'), 'utf8')) : process.pid;
    if (!has('run.unlisted')) { const s = state(); s.runs.push({ id: ${JSON.stringify(UUID)}, workflow_name: process.argv[3], status: 'running', metadata: { execution_owner: { host: os.hostname(), pid: owner } } }); save(s); }
    const line = 'logs/' + ${JSON.stringify(UUID)} + '.jsonl\\n';
    if (has('print.split')) fs.writeSync(1, '[stand-in] Started\\nrun log ' + line.slice(0, 20));
    else if (!has('print.none')) fs.writeSync(1, 'run log ' + line);
    fs.writeFileSync(f('run.pid'), String(process.pid));
    if (has('run.completes')) { set(${JSON.stringify(UUID)}, 'completed'); process.exit(0); }
    const sock = require('net').connect(${JSON.stringify(PIPE)});
    sock.write(JSON.stringify({ role: 'run', pid: process.pid }) + '\\n');
    if (has('run.exits')) sock.end(() => process.exit(0));
    else sock.on('data', () => fs.writeSync(1, line.slice(20)));
    // The arguments name no script: Node is kept from loading one, and the open connection keeps the run alive.
    require('module').runMain = () => {};
    return;
  }
  process.exit(0);
}
`;
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, SHIM);
const env = { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
Object.assign(process.env, env);
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const flag = (...names) => { for (const n of names) fs.writeFileSync(path.join(STATE, n), ''); };
const state = (runs) => fs.writeFileSync(path.join(STATE, 'state.json'), JSON.stringify({ runs }));
const calls = (sub) => {
  const f = path.join(STATE, 'argv.jsonl');
  const all = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return sub ? all.filter((a) => a[0] === sub) : all;
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Waits for an event; the time limit only turns a missing event into a failure.
const within = (promise, what, ms = 30000) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
};
// The first entry of list that matches, now or when the emitter announces a new one.
const first = (list, emitter, ok, what) => within(new Promise((resolve) => {
  const check = () => { const x = list.find(ok); if (x) { emitter.off('new', check); resolve(x); } };
  emitter.on('new', check);
  check();
}), what);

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
await new Promise((r) => server.listen(PIPE, r));
after(() => { for (const x of peers) x.sock.destroy(); server.close(); });
// The next stand-in process of a role that has said hello; each is handed out once.
const peer = async (role) => {
  const x = await first(peers, arrived, (y) => y.role === role && !y.taken, `the stand-in ${role}`);
  x.taken = true;
  return x;
};
// Ends a leftover descendant and waits for its connection to close: Windows cannot remove the temporary folder while it runs.
const end = async (x) => { try { process.kill(x.pid); } catch {} await within(x.closed, `process ${x.pid} to end`); };
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;
const owner = (pid, host = os.hostname()) => ({ execution_owner: { host, pid } });
const message = (status) => `hb: run ${UUID} cancelled after SIGINT; Archon reports it ${status}; nothing recorded`;

// Starts runWorkflow with its own signal emitter and records every stderr line with whether `workflow run` had been called.
function start(t, queryTimeout = 30000) {
  const signals = new EventEmitter();
  const errors = [];
  const logs = [];
  const said = new EventEmitter();
  t.mock.method(console, 'error', (m) => { errors.push({ m: String(m), afterRun: calls('run').length > 0 }); said.emit('new'); });
  t.mock.method(console, 'log', (m) => { logs.push(String(m)); said.emit('new'); });
  const run = runWorkflow(p, 'harness-selftest', 'x', { noWorktree: true, signals, queryTimeout });
  const done = async () => {
    const r = await run;
    for (const s of SIGNALS) assert.equal(signals.listenerCount(s), 0, `${s} listener left`);
    return r;
  };
  return {
    signals, done,
    lines: (re) => errors.filter((e) => re.test(e.m)),
    line: (re) => first(errors, said, (e) => re.test(e.m), String(re)),
    logged: (re) => first(logs, said, (m) => re.test(m), String(re)),
  };
}

beforeEach(() => {
  fs.rmSync(STATE, { recursive: true, force: true });
  fs.mkdirSync(STATE);
  fs.rmSync(path.join(p, '.harness/runs.jsonl'), { force: true });
  state([]);
});

describe('a signal while the Archon run is alive', () => {
  for (const mode of ['whole', 'split']) {
    test(`names the run as soon as Archon prints its log path (${mode}), then SIGINT cancels it and records nothing`, async (t) => {
      if (mode === 'split') flag('print.split');
      const s = start(t);
      const { pid, sock } = await peer('run');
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
      assert.deepEqual(r, { run: UUID, status: 'cancelled', verdict: 'cancelled', signal: 'SIGINT', exitCode: 130, problems: [], recorded: null, message: message('cancelled') });
      assert.deepEqual(s.lines(/started/).map((e) => e.m), [`hb: run ${UUID} started`]);
      assert.equal(calls('cancel').length, 1);
      assert.equal(calls('abandon').length, 0);
      assert.equal(calls('get').filter((a) => a.includes('--verbose')).length, 0);
      assert.ok(!alive(pid), 'the stand-in run has exited');
      assert.ok(!fs.existsSync(path.join(p, '.harness/runs.jsonl')));
    });
  }

  test('SIGTERM exits 143 and a second signal cancels nothing more', async (t) => {
    const s = start(t);
    await peer('run');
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
    await peer('run');
    s.signals.emit('SIGINT');
    let r = await s.done();
    assert.deepEqual(calls().filter((a) => ['cancel', 'abandon'].includes(a[0])), [['cancel', UUID], ['abandon', UUID]]);
    assert.equal(r.message, message('cancelled'));

    fs.rmSync(path.join(STATE, 'run.pid'));
    state([]);
    flag('abandon.keep');
    s = start(t);
    const { pid } = await peer('run');
    s.signals.emit('SIGINT');
    r = await s.done();
    assert.equal(r.message, `hb: run ${UUID} is still running after SIGINT; release it with: "${bin}" workflow abandon ${UUID}`);
    assert.equal(r.exitCode, 130);
    assert.ok(!alive(pid), 'hb stops its Archon process itself');
  });

  test('a hanging status read leads to no abandon and a check command', async (t) => {
    flag('get.hang');
    const s = start(t, 2000);
    const { pid } = await peer('run');
    // The run's id is known before the signal, so the cancel reads the status alone; the ownership read is not the one under test.
    await s.line(/started/);
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.equal(calls('abandon').length, 0);
    assert.ok(!alive(pid));
    assert.equal(r.status, null);
    assert.equal(r.exitCode, 130);
    assert.equal(r.message, `hb: run ${UUID} was asked to cancel after SIGINT, but Archon did not report its status; check it with: "${bin}" workflow get ${UUID}`);
  });

  test('an Archon process that ignores SIGTERM is still stopped', async (t) => {
    flag('ignore-term', 'cancel.keep', 'abandon.keep');
    const s = start(t);
    const { pid } = await peer('run');
    s.signals.emit('SIGINT');
    await s.done();
    assert.ok(!alive(pid));
  });

  test('a signal after Archon exits but while a descendant holds its output still cancels and returns', async (t) => {
    flag('grandchild', 'run.exits');
    const s = start(t);
    const run = await peer('run');
    const grandchild = await peer('grandchild');
    t.after(() => end(grandchild));
    await within(run.closed, 'the stand-in to exit');
    s.signals.emit('SIGINT');
    const r = await s.done();
    assert.equal(r.message, message('cancelled'));
    assert.ok(alive(grandchild.pid), 'the descendant still holds the pipe');
  });
});

describe('a signal before Archon names the run', () => {
  test('cancels the one new run this Archon process owns', async (t) => {
    flag('print.none');
    const s = start(t);
    await peer('run');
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
      const { pid } = await peer('run');
      s.signals.emit('SIGINT');
      const r = await s.done();
      assert.equal(calls('cancel').length + calls('abandon').length, 0);
      assert.ok(!alive(pid));
      assert.equal(r.run, null);
      assert.equal(r.exitCode, 130);
      assert.ok(r.message.startsWith('hb: SIGINT received before Archon named the run; nothing cancelled'), r.message);
    });
  }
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
      { id: 'run-a', workflow_name: 'harness-groom', status: 'running', metadata: owner(dead) },
      { id: 'run-b', workflow_name: 'harness-groom', status: 'running', metadata: owner(process.pid) },
      { id: 'run-c', workflow_name: 'harness-groom', status: 'running', metadata: owner(dead, `not-${os.hostname()}`) },
      { id: 'run-d', workflow_name: 'harness-groom', status: 'paused', metadata: owner(dead) },
      { id: 'run-e', workflow_name: 'harness-groom', status: 'running', metadata: {} },
    ]);
    assert.deepEqual(staleRuns(p, { timeout: 30000 }), [{ id: 'run-a', workflow: 'harness-groom', pid: dead }]);
    const s = start(t);
    await peer('run');
    const stale = s.lines(/marked running/);
    assert.deepEqual(stale, [{ m: `hb: run run-a (harness-groom) is marked running but its owner, process ${dead} on this machine, has gone; release it with: "${bin}" workflow abandon run-a`, afterRun: false }]);
    s.signals.emit('SIGINT');
    await s.done();
    assert.deepEqual(calls('cancel'), [['cancel', UUID]]);
    assert.equal(calls('abandon').length, 0);
  });

  for (const mode of ['fail', 'invalid', 'hang']) {
    test(`a status read that ends in ${mode} reports nothing and the run still starts`, async (t) => {
      state([{ id: 'run-a', workflow_name: 'harness-groom', status: 'running', metadata: owner(deadPid()) }]);
      flag(`status.${mode}`);
      assert.deepEqual(staleRuns(p, { timeout: 1000 }), []);
      const s = start(t, mode === 'hang' ? 2000 : 30000);
      await peer('run');
      assert.equal(s.lines(/marked running/).length, 0);
      s.signals.emit('SIGINT');
      await s.done();
    });
  }
});

test('hb run prints the cancel message, no summary, and exits 128 plus the signal number, even when a descendant keeps a pipe', async (t) => {
  flag('grandchild');
  // The wrapper delivers SIGTERM through process.emit when the test writes to its stdin: Windows cannot send a child a
  // catchable SIGTERM.
  const wrapper = path.join(root, 'wrapper.mjs');
  fs.writeFileSync(wrapper, `import { pathToFileURL } from 'node:url';
const [hb, ...rest] = process.argv.slice(2);
process.argv = [process.argv[0], hb, ...rest];
process.stdin.once('data', () => process.emit('SIGTERM'));
await import(pathToFileURL(hb));
`);
  const child = spawn(process.execPath, [wrapper, path.join(ROOT, 'bin/hb.mjs'), 'run', 'harness-selftest', 'x', '--no-worktree', '--project', p], { env: { ...process.env, HB_ACTOR: '' } });
  t.after(async () => end(await peer('grandchild')));
  let stdout = '', stderr = '';
  const named = new Promise((resolve) => child.stderr.on('data', (d) => { stderr += d; if (stderr.includes(`hb: run ${UUID} started`)) resolve(); }));
  child.stdout.on('data', (d) => { stdout += d; });
  await within(named, 'the started line', 30000);
  child.stdin.end('stop\n');
  const code = await new Promise((resolve) => {
    const limit = setTimeout(() => { child.kill(); resolve('hung'); }, 30000);
    child.on('close', (c) => { clearTimeout(limit); resolve(c); });
  });
  assert.equal(code, 143, stderr);
  assert.equal(stdout, '');
  assert.match(stderr, new RegExp(`hb: run ${UUID} started`));
  assert.match(stderr, new RegExp(`hb: run ${UUID} cancelled after SIGTERM; Archon reports it cancelled; nothing recorded`));
  assert.ok(!fs.existsSync(path.join(p, '.harness/runs.jsonl')));
});
