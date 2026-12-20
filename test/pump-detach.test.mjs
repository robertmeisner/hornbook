// DH-2268: hb pump --detach. The spawned case starts a real detached pump in a fixture project with its own ARCHON_HOME
// and a stand-in Archon on PATH, from a launcher in its own process group, waits by polling with a bounded deadline and
// ends the pump by its own pid in a finally; the in-process cases inject the start and stand in for the lock holder.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startPump } from '../src/pump-detach.mjs';
import { probePump } from '../src/pump-monitor.mjs';
import { pumpLockAddress } from '../src/pump-status.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
let n = 0;
function project() {
  const dir = path.join(TEST_TMP, `p${n++}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
const logOf = (dir) => path.join(dir, '.hornbook', 'monitor', 'pump.log');
const ENV = (() => {
  const bin = path.join(TEST_TMP, 'stand-in-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'archon'), '#!/bin/sh\necho \'{"runs":[],"total":0}\'\n', { mode: 0o755 });
  const archonHome = path.join(TEST_TMP, 'detach-archon-home');
  fs.mkdirSync(archonHome, { recursive: true });
  const env = { ...process.env, HB_ACTOR: '', ARCHON_HOME: archonHome, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  // The pump stands for a coordinator's, not a workflow node's: a run's marks from the launching shell stay out.
  for (const name of ['HB_READONLY', 'HB_PROJECT', 'HB_INTEGRATION_BRANCH']) delete env[name];
  return env;
})();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(what, ok, ms = 30000) {
  for (const deadline = Date.now() + ms; !(await ok());) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('a detached pump outlives its launcher\'s process group, logs its start and ends on SIGTERM to the printed pid', { skip: process.platform === 'win32' }, async () => {
  const dir = project();
  // The launcher leads a process group of its own, as a chat's shell would; before DH-2268 it ran the pump in the foreground.
  const launcher = spawn(process.execPath, [HB, 'pump', '--as', 'claude:test', '--cycles', '2', '--builds', '0', '--grooms', '0', '--detach'],
    { cwd: dir, env: ENV, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '', status;
  launcher.stdout.on('data', (d) => { stdout += d; });
  launcher.stderr.on('data', (d) => { stderr += d; });
  const closed = new Promise((r) => launcher.on('close', (code) => { status = code; r(); }));
  let pid;
  try {
    await until('the launcher to exit', () => status !== undefined, 60000);
    await closed;
    const m = /^pump started \(process (\d+)\); output in (.+)$/m.exec(stdout);
    assert.ok(m, `${status} ${stdout}${stderr}`);
    pid = Number(m[1]);
    assert.equal(status, 0, stderr);
    assert.equal(fs.realpathSync(m[2]), fs.realpathSync(logOf(dir)));
    try { process.kill(-launcher.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
    assert.deepEqual(await probePump(dir), { pid });
    process.kill(pid, 'SIGTERM');
    await until('the pump lock to be free', async () => (await probePump(dir)) === null);
    assert.match(fs.readFileSync(logOf(dir), 'utf8'), /pump started for 2 cycles/);
  } finally {
    try { process.kill(-launcher.pid, 'SIGKILL'); } catch { /* the group is gone */ }
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a pump already holding the lock: the launcher exits 1 naming its process and starts nothing', { skip: process.platform === 'win32' }, async () => {
  const dir = project();
  const server = net.createServer((socket) => socket.end('424242'));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pumpLockAddress(dir, { bind: true }), resolve); });
  try {
    let started = 0;
    const r = await startPump(dir, { as: 'claude:test', detach: true }, { start: async () => { started++; return 1; } });
    assert.deepEqual(r, { code: 1, line: 'a pump is already running for this project (process 424242); one pump per project' });
    assert.equal(started, 0);
    const cli = await new Promise((resolve) => {
      const child = spawn(process.execPath, [HB, 'pump', '--as', 'claude:test', '--detach'], { cwd: dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '', err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('close', (status) => resolve({ status, out, err }));
    });
    assert.equal(cli.status, 1, cli.out + cli.err);
    assert.match(cli.err, /^a pump is already running for this project \(process 424242\)/m);
    assert.equal(fs.existsSync(logOf(dir)), false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a pump that ends before it takes the lock: pump did not start with its last log line', async () => {
  const dir = project();
  try {
    // An injected start whose process writes its reason to the log and exits at once, so the lock is never taken.
    const start = async (argv, { log }) => {
      const fd = fs.openSync(log, 'a');
      try { return spawnSync(process.execPath, ['-e', 'console.log("first line"); console.error("hb: the pump stopped at once")'], { stdio: ['ignore', fd, fd], windowsHide: true }).pid; } finally { fs.closeSync(fd); }
    };
    const r = await startPump(dir, { as: 'claude:test', detach: true }, { start, probe: async () => null, waitMs: 10000 });
    assert.deepEqual(r, { code: 1, line: 'pump did not start: hb: the pump stopped at once' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// DH-2279: the started pump is a stand-in pid that process.kill reports alive; every other signal to it is recorded.
async function waitEnds(probeAtDeadline) {
  const dir = project();
  const PID = 2 ** 22 + 12345, signals = [], kill = process.kill;
  process.kill = (pid, sig) => {
    if (pid !== PID) return kill.call(process, pid, sig);
    if (sig !== 0) signals.push(sig ?? 'SIGTERM');
    return true;
  };
  try {
    let probes = 0;
    const probe = async () => (probes++ === 0 ? null : probeAtDeadline);
    const r = await startPump(dir, { as: 'claude:test', detach: true }, { start: async () => PID, probe, waitMs: 300 });
    return { r, signals, probes, log: logOf(fs.realpathSync(dir)) };
  } finally {
    process.kill = kill;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a busy pump that holds the lock but sends no pid by the deadline keeps running and is reported started', async () => {
  const { r, signals, probes, log } = await waitEnds({ pid: null });
  assert.ok(probes > 2, `the launcher waited to the deadline (${probes} probes)`);
  assert.deepEqual(signals, []);
  assert.equal(r.code, 0, r.line);
  assert.equal(r.line, `pump started (process ${2 ** 22 + 12345}); the pump lock's holder was too busy to confirm its process; output in ${log}`);
});

test('a started pump with no lock holder at the deadline is ended and reported not started', async () => {
  const { r, signals } = await waitEnds(null);
  assert.deepEqual(signals, ['SIGTERM']);
  assert.deepEqual(r, { code: 1, line: 'pump did not start: no log output' });
});

test('a continuous detached pump carries the chat session; a finite one carries none; neither passes --detach', async () => {
  const dir = project();
  try {
    const session = { pid: 4321, start: '98765' };
    const run = async (opts) => {
      let argv, cwd;
      const start = async (a, o) => { argv = a; cwd = o.cwd; return 777; };
      const probes = [null, { pid: 777 }];
      const r = await startPump(dir, opts, { session, script: HB, start, probe: async () => probes.shift() });
      assert.equal(r.code, 0);
      assert.equal(r.line, `pump started (process 777); output in ${logOf(fs.realpathSync(dir))}`);
      assert.equal(fs.realpathSync(cwd), fs.realpathSync(dir));
      return argv;
    };
    const continuous = await run({ as: 'claude:test', economy: true, land: true, continuous: true, detach: true, project: [dir] });
    assert.deepEqual(continuous.slice(0, 2), [HB, 'pump']);
    assert.ok(!continuous.includes('--detach'));
    assert.deepEqual(continuous.slice(2, 7), ['--as', 'claude:test', '--economy', '--land', '--continuous']);
    assert.deepEqual(continuous.slice(-4), ['--project', fs.realpathSync(dir), '--carry-session', '4321:98765']);
    const finite = await run({ as: 'claude:test', cycles: '3', detach: true });
    assert.deepEqual(finite.slice(2), ['--as', 'claude:test', '--cycles', '3', '--project', fs.realpathSync(dir)]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('hb pump --help names --detach', () => {
  const r = spawnSync(process.execPath, [HB, 'pump', '--help'], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^usage: hb pump .*\[--detach\]$/m);
});
