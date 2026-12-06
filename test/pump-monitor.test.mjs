// DH-1596: hb monitor, the one observe-only watcher of a project's pump. The classifier and the loop run in-process with
// an injected clock and stand-in readers; the spawned cases start real detached monitors in fixture projects, each with
// its own ARCHON_HOME and a stand-in Archon on PATH, wait by polling with a bounded deadline and stop their monitor in a
// finally.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { pumpLock } from '../src/pump.mjs';
import { pumpLockAddress } from '../src/pump-status.mjs';
import { classifyPump, monitorAddress, monitorLoop, probePump, readStatusFile } from '../src/pump-monitor.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN = 60000;
const T0 = Date.parse('2026-12-06T12:00:00.000Z');
const ago = (ms, t = T0) => new Date(t - ms).toISOString();
const HOLD = { workflow: 'hornbook-task', route: 'claude/claude-opus', until: '2026-12-06T18:00:00.000Z' };
const LIMITS = { checkSeconds: 3600 };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

let n = 0;
// A Git project with one commit; `args` go to git init (a separate Git directory, for one).
function project({ args = [] } = {}) {
  const dir = path.join(TEST_TMP, `p${n++}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', ...args, dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
const monitorFolder = (dir) => path.join(dir, '.hornbook', 'monitor');
const statusFile = (dir) => path.join(monitorFolder(dir), 'pump-status.json');
function writeStatus(dir, status) {
  fs.mkdirSync(monitorFolder(dir), { recursive: true });
  fs.writeFileSync(statusFile(dir), typeof status === 'string' ? status : JSON.stringify(status));
}
const events = (dir) => {
  try { return fs.readFileSync(path.join(monitorFolder(dir), 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
// A pump status as DH-1594 writes it: pump 4242, sleeping after a cycle 30 seconds ago.
const pumpStatus = (over = {}, t = T0) => ({
  schema: 1, pid: 4242, actor: 'claude:coordinator', release: 'hornbook-0.0.1', startedAt: ago(30 * MIN, t), intervalMs: MIN, limit: null,
  cycle: 3, phase: 'sleeping', phaseAt: ago(30000, t), lastCycleAt: ago(30000, t), lastOutput: null, held: [], landingSince: null, endedReason: null, ...over,
});
const run = (state, id = `run-${state}`) => ({ id, workflow: 'hornbook-task', task: 'DH-1', state, next: 'hb brief --as <you>' });
const inFlight = (runs = []) => ({ runs, lane: [], unavailable: {} });

test('classifier: one state each, the first that applies, from the status file, the lock holder and the runs', () => {
  const holder = { pid: 4242 };
  const cases = [
    ['a fresh-cycle holder with only a paused run listed', pumpStatus(), holder, { runs: [run('paused')] }, 'idle'],
    ['quota-held', pumpStatus({ held: [HOLD] }), holder, { runs: [] }, 'quota-held'],
    ['stalled', pumpStatus({ phase: 'cycle', phaseAt: ago(11 * MIN), lastCycleAt: ago(11 * MIN) }), holder, { runs: [] }, 'stalled'],
    ['a long landing within the limit', pumpStatus({ phase: 'cycle', phaseAt: ago(40 * MIN), lastCycleAt: ago(40 * MIN), landingSince: ago(30 * MIN) }), holder, { runs: [] }, 'working'],
    ['a held route beside a running run', pumpStatus({ held: [HOLD] }), holder, { runs: [run('running')] }, 'working'],
    ['a pump gone with no holder, last phase sleeping', pumpStatus(), null, { runs: [] }, 'stopped'],
    ['a holder with no status file', null, holder, { runs: [] }, 'unavailable'],
  ];
  for (const [name, status, h, flight, state] of cases) assert.equal(classifyPump(status, h, flight, LIMITS, T0).state, state, name);
  const held = classifyPump(pumpStatus({ held: [HOLD] }), holder, { runs: [] }, LIMITS, T0);
  assert.match(held.reason, /claude\/claude-opus/);
  assert.match(held.reason, /2026-12-06T18:00:00\.000Z/);
  assert.deepEqual(held.holds, [HOLD]);
  assert.equal(classifyPump(pumpStatus(), null, null, LIMITS, T0).reason, 'gone without ending in phase sleeping');
});

test('classifier extras: ended, unreadable, handoff age, a first cycle, a landing past its limit and a new holder', () => {
  const holder = { pid: 4242 };
  const at = (status, h = holder, flight = { runs: [] }) => classifyPump(status, h, flight, LIMITS, T0);
  assert.deepEqual([at(pumpStatus({ phase: 'ended', endedReason: 'limit' }), null).state, at(pumpStatus({ phase: 'ended', endedReason: 'limit' }), null).reason], ['stopped', 'ended: limit']);
  assert.equal(at(pumpStatus({ phase: 'ended', endedReason: 'error' }), null).reason, 'ended: error');
  assert.equal(at(null, null).reason, 'no pump has run');
  assert.equal(at(new Error('the pump status file is unreadable (Unexpected token)'), null).state, 'unavailable');
  assert.equal(at(pumpStatus({ schema: 2 })).state, 'unavailable');
  assert.equal(at(pumpStatus(), new Error('the pump lock probe failed (EACCES)')).state, 'unavailable');
  assert.equal(at(pumpStatus({ phase: 'handoff', phaseAt: ago(2 * MIN) }), null).state, 'working');
  assert.deepEqual(at(pumpStatus({ phase: 'handoff', phaseAt: ago(6 * MIN) }), null), { state: 'stopped', reason: 'handoff not taken up', holds: [], unknown: [] });
  // A first cycle has no lastCycleAt nor intervalMs: its age runs from startedAt against 60 seconds.
  const first = (startedAgo) => pumpStatus({ phase: 'cycle', startedAt: ago(startedAgo), lastCycleAt: null, intervalMs: null, cycle: 1 });
  assert.equal(at(first(5 * MIN)).state, 'idle');
  assert.equal(at(first(11 * MIN)).state, 'stalled');
  // A long interval stretches the stall time to 3 intervals.
  assert.equal(at(pumpStatus({ intervalMs: 5 * MIN, lastCycleAt: ago(14 * MIN) })).state, 'idle');
  assert.equal(at(pumpStatus({ phase: 'cycle', lastCycleAt: ago(80 * MIN), landingSince: ago(75 * MIN) })).state, 'stalled');
  // A holder that is not the pump the status file names has not written its own status yet.
  assert.equal(at(pumpStatus(), { pid: 5151 }).state, 'unavailable');
  assert.equal(at(pumpStatus(), { pid: null }).state, 'idle');
  const unknown = at(pumpStatus({ held: [{ workflow: 'hornbook-groom', unknown: true }] }));
  assert.deepEqual([unknown.state, unknown.unknown], ['idle', ['hornbook-groom']]);
  assert.equal(at(pumpStatus(), holder, { runs: [run('pending')] }).state, 'working');
});

test('busy probe: a listener that accepts and says nothing is a holder with pid unknown; no listener is no holder', async () => {
  const dir = project();
  const busy = project();
  const sockets = [];
  const server = net.createServer((s) => { sockets.push(s); s.on('error', () => {}); });
  await new Promise((resolve) => server.listen(pumpLockAddress(busy), resolve));
  try {
    assert.deepEqual(await probePump(busy, { timeoutMs: 300 }), { pid: null });
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(await probePump(busy), null);
  // The real pump lock answers with its process id.
  const release = await pumpLock(dir);
  try { assert.deepEqual(await probePump(dir), { pid: process.pid }); } finally { await release(); }
  assert.equal(await probePump(dir), null);
});

// Every file under dir with its size and modification time, so a write anywhere shows.
function snapshot(dir) {
  const out = new Map();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { const s = fs.statSync(p); out.set(path.relative(dir, p).replaceAll('\\', '/'), `${s.size} ${s.mtimeMs}`); }
    }
  };
  walk(dir);
  return out;
}
// The loop on an injected clock: each sleep moves it by the time asked and then runs between(tick).
const clock = (between = () => {}) => {
  let t = T0, slept = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; between(++slept, t); } };
};

test('observe only: 5 ticks over an unchanged status file read the runs once, call no write and write only below monitor/', async () => {
  const dir = project();
  writeStatus(dir, pumpStatus());
  const before = snapshot(dir);
  const calls = [];
  const writes = ['start', 'resume', 'cancel', 'record', 'claim', 'land', 'release'];
  const io = {
    readStatus: (p) => { calls.push('readStatus'); return readStatusFile(p); },
    probe: async () => { calls.push('probe'); return { pid: 4242 }; },
    readInFlight: () => { calls.push('readInFlight'); return inFlight([run('paused')]); },
    ...Object.fromEntries(writes.map((w) => [w, () => { calls.push(w); }])),
  };
  await monitorLoop(dir, { io, ticks: 5, ...clock(), limits: LIMITS, log: () => {} });
  assert.equal(calls.filter((c) => c === 'readInFlight').length, 1);
  assert.equal(calls.filter((c) => c === 'readStatus').length, 5);
  assert.deepEqual(calls.filter((c) => writes.includes(c)), []);
  const after = snapshot(dir);
  const changed = [...after].filter(([p, v]) => before.get(p) !== v).map(([p]) => p);
  assert.ok(changed.length, 'the loop wrote its own files');
  for (const p of [...changed, ...[...before.keys()].filter((p) => !after.has(p))]) assert.match(p, /^\.hornbook\/monitor\//, p);
  const state = JSON.parse(fs.readFileSync(path.join(monitorFolder(dir), 'monitor.json'), 'utf8'));
  assert.deepEqual(Object.keys(state).sort(), ['lastPollAt', 'pid', 'release', 'startedAt']);
  assert.equal(state.lastPollAt, new Date(T0 + 4 * MIN).toISOString());
  assert.deepEqual(events(dir).map((e) => [e.kind, e.state]), [['monitor', 'started']]);
});

test('scoped hold: beside a running run, a status that gains a held route appends one hold event and no pump event', async () => {
  const dir = project();
  writeStatus(dir, pumpStatus());
  const io = { readStatus: readStatusFile, probe: async () => ({ pid: 4242 }), readInFlight: () => inFlight([run('running')]) };
  await monitorLoop(dir, { io, ticks: 3, ...clock((tick, t) => { if (tick === 1) writeStatus(dir, pumpStatus({ held: [HOLD] }, t)); }), limits: LIMITS, log: () => {} });
  const all = events(dir);
  assert.deepEqual([all[0].kind, all[0].state], ['monitor', 'started']);
  assert.match(all[0].detail, /^working/);
  const later = all.slice(1);
  assert.equal(later.length, 1, JSON.stringify(later));
  assert.deepEqual([later[0].kind, later[0].state, later[0].workflow, later[0].route, later[0].reset], ['hold', 'held', HOLD.workflow, HOLD.route, HOLD.until]);
});

test('first read is a baseline: 3 finished runs give only the started event, a later change gives run and pump events', async () => {
  const dir = project();
  writeStatus(dir, pumpStatus());
  const done = [run('completed', 'a'), run('failed', 'b'), run('cancelled', 'c')];
  let runs = done;
  const io = { readStatus: readStatusFile, probe: async () => ({ pid: 4242 }), readInFlight: () => inFlight(runs) };
  await monitorLoop(dir, { io, ticks: 1, ...clock(), limits: LIMITS, log: () => {} });
  assert.deepEqual(events(dir).map((e) => [e.kind, e.state, e.detail]), [['monitor', 'started', 'idle: no run in flight']]);
  // A second monitor: its baseline again, then a new running run and the output change that makes it read the runs.
  runs = done;
  await monitorLoop(dir, {
    io, ticks: 2, limits: LIMITS, log: () => {},
    ...clock((tick, t) => { runs = [...done, run('running', 'd')]; writeStatus(dir, pumpStatus({ lastOutput: { at: ago(0, t), kind: 'run-started', ref: 'd' } }, t)); }),
  });
  const later = events(dir).slice(2);
  assert.deepEqual(later.map((e) => [e.kind, e.state, e.previous ?? null, e.run ?? null]), [['run', 'running', null, 'd'], ['pump', 'working', 'idle', null]]);
});

test('a failing runs read is said once, retried at most every 5 minutes, and its recovery said once', async () => {
  const dir = project();
  writeStatus(dir, pumpStatus());
  let reads = 0;
  const lines = [];
  const io = {
    readStatus: readStatusFile, probe: async () => ({ pid: 4242 }),
    readInFlight: () => (++reads === 1 ? { runs: [], lane: [], unavailable: { runs: 'Archon runs: boom' } } : inFlight()),
  };
  // Every tick changes the status, which alone would read the runs again.
  await monitorLoop(dir, { io, ticks: 6, limits: LIMITS, log: (l) => lines.push(l), ...clock((tick, t) => writeStatus(dir, pumpStatus({ lastOutput: { at: ago(0, t), kind: 'landed', ref: `c${tick}` } }, t))) });
  assert.equal(reads, 2);
  const said = events(dir).filter((e) => e.kind === 'unavailable');
  assert.deepEqual(said.map((e) => [e.state, e.detail]), [['failing', 'runs: Archon runs: boom'], ['recovered', 'runs']]);
  assert.equal(lines.filter((l) => /boom/.test(l)).length, 1);
});

test('separate Git directories sharing a parent never share monitor records or a monitor socket', async () => {
  const parent = path.join(TEST_TMP, `gitdirs${n++}`);
  fs.mkdirSync(parent);
  const a = project({ args: ['--separate-git-dir', path.join(parent, 'a.git')] });
  const b = project({ args: ['--separate-git-dir', path.join(parent, 'b.git')] });
  assert.notEqual(monitorAddress(a), monitorAddress(b));
  const io = { readStatus: readStatusFile, probe: async () => null, readInFlight: () => inFlight() };
  await monitorLoop(a, { io, ticks: 1, ...clock(), limits: LIMITS, log: () => {} });
  assert.equal(events(a).length, 1);
  assert.deepEqual(events(b), []);
  assert.deepEqual(fs.readdirSync(parent).sort(), ['a.git', 'b.git']);
});

// Spawned monitors: their own Archon home and a stand-in Archon that lists no run.
const SPAWN_ENV = (() => {
  const bin = path.join(TEST_TMP, 'stand-in-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'archon'), '#!/bin/sh\necho \'{"runs":[],"total":0}\'\n', { mode: 0o755 });
  const archonHome = path.join(TEST_TMP, 'monitor-archon-home');
  fs.mkdirSync(archonHome, { recursive: true });
  return { ...process.env, HB_ACTOR: '', ARCHON_HOME: archonHome, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
})();
const hb = (cwd, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args], { cwd, env: SPAWN_ENV, encoding: 'utf8', timeout: 120000, windowsHide: true });
const START = ['monitor', 'start', '--as', 'claude:test', '--every', '1', '--wait', '60'];
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(what, ok, ms = 120000) {
  for (const deadline = Date.now() + ms; !ok();) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const startedPid = (r) => {
  const m = /^monitor started \(process (\d+)\)$/m.exec(r.stdout);
  assert.ok(m, `${r.status} ${r.stdout}${r.stderr}`);
  return Number(m[1]);
};
// Stops the monitor through hb; a monitor this test started that still runs is ended by its pid.
async function cleanup(dir, pid) {
  hb(dir, 'monitor', 'stop', '--as', 'claude:test');
  if (!pid) return;
  try { await until('the monitor to end', () => !alive(pid), 30000); } finally { if (alive(pid)) process.kill(pid); }
}

test('one per project: a start from a linked worktree finds the monitor the project already runs', async () => {
  const dir = project();
  const linked = path.join(TEST_TMP, `linked${n++}`);
  git(dir, 'worktree', 'add', '-q', '-b', 'side', linked);
  let pid;
  try {
    pid = startedPid(hb(dir, ...START));
    const second = hb(linked, ...START);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout.trim(), `monitor already running (process ${pid})`);
    assert.equal(fs.existsSync(path.join(linked, '.hornbook', 'monitor')), false);
  } finally { await cleanup(dir, pid); }
});

test('detached: after the launcher exits, a pump status change reaches the feed, and hb monitor stop ends the monitor', async () => {
  const dir = project();
  let pid;
  try {
    const started = hb(dir, ...START);
    pid = startedPid(started);
    assert.equal(started.status, 0);
    await until('the started event', () => events(dir).some((e) => e.kind === 'monitor' && e.state === 'started'));
    writeStatus(dir, pumpStatus({ phase: 'handoff', phaseAt: new Date().toISOString(), endedReason: 'handoff' }, Date.now()));
    await until('a pump event', () => events(dir).some((e) => e.kind === 'pump' && e.state === 'working'));
    const stop = hb(dir, 'monitor', 'stop', '--as', 'claude:test');
    assert.equal(stop.status, 0, stop.stderr);
    assert.equal(stop.stdout.trim(), `monitor stopped (process ${pid})`);
    await until('the monitor to end', () => !alive(pid), 30000);
    assert.doesNotMatch(fs.readFileSync(path.join(monitorFolder(dir), 'monitor.log'), 'utf8') + JSON.stringify(events(dir)), /stop [0-9a-f]{16}/);
  } finally { await cleanup(dir, pid); }
});

test('status: --json names the running monitor, and not running with the pump state once it is stopped', async () => {
  const dir = project();
  let pid;
  try {
    pid = startedPid(hb(dir, ...START));
    const running = hb(dir, 'monitor', 'status', '--json');
    assert.equal(running.status, 0, running.stderr);
    const r = JSON.parse(running.stdout);
    assert.deepEqual([r.monitor.state, r.monitor.pid, r.pump.state], ['running', pid, 'stopped']);
    await until('a poll', () => Boolean(JSON.parse(hb(dir, 'monitor', 'status', '--json').stdout).monitor.lastPollAt));
    assert.equal(hb(dir, 'monitor', 'stop', '--as', 'claude:test').status, 0);
    await until('the monitor to end', () => !alive(pid), 30000);
    const stopped = JSON.parse(hb(dir, 'monitor', 'status', '--json').stdout);
    assert.deepEqual([stopped.monitor.state, stopped.pump.state, stopped.pump.reason], ['not running', 'stopped', 'no pump has run']);
    assert.match(hb(dir, 'monitor', 'status').stdout, /^monitor: not running$/m);
  } finally { await cleanup(dir, pid); }
});

test('a start whose monitor fails at once exits 1 with the last log line', async () => {
  const dir = project();
  fs.mkdirSync(path.join(monitorFolder(dir), 'monitor.json'), { recursive: true });
  const r = hb(dir, ...START);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /^monitor did not start: .*monitor\.json/m);
  assert.equal(hb(dir, 'monitor', 'status', '--json').status, 0);
  assert.equal(JSON.parse(hb(dir, 'monitor', 'status', '--json').stdout).monitor.state, 'not running');
});
