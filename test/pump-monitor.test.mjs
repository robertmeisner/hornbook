// DH-1596: hb monitor, the one observe-only watcher of a project's pump. The classifier and the loop run in-process with
// an injected clock and stand-in readers; the spawned cases start real detached monitors in fixture projects, each with
// its own ARCHON_HOME and a stand-in Archon on PATH, wait by polling with a bounded deadline and stop their monitor in a
// finally.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { briefMonitor, pumpLine } from '../src/brief.mjs';
import { pumpLock } from '../src/pump.mjs';
import { pumpLockAddress } from '../src/pump-status.mjs';
import { askMonitor, classifyPump, monitorStatus, monitorStatusText, monitorAddress, monitorLock, monitorLoop, probePump, readStatusFile } from '../src/pump-monitor.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { HARNESS_GITIGNORE, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { nodeProgram } from './runtime-fakes.cjs';
import { moment, stillRuns } from './started-pid.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN = 60000;
const T0 = Date.parse('2026-12-06T12:00:00.000Z');
const ago = (ms, t = T0) => new Date(t - ms).toISOString();
const HOLD = { workflow: 'hornbook-task', route: 'claude/claude-opus', until: '2026-12-06T18:00:00.000Z' };
const LIMITS = { checkSeconds: 3600 };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

test('only direct script execution enters the monitor when argv matches the module path', () => {
  const script = path.join(ROOT, 'src/pump-monitor.mjs');
  const run = (...flags) => spawnSync(process.execPath, [...flags, script, 'run', 'hornbook-task', 'APP-7', '--version'],
    { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  const direct = run();
  assert.equal(direct.status, 1, direct.stderr);
  assert.match(direct.stdout, /cannot identify the project Git common directory/);

  // Bundled modules share the executable's entry path. Keep that match and change only the runtime flag.
  const url = JSON.stringify(pathToFileURL(path.join(ROOT, 'src/identity.mjs')).href);
  const bun = !!process.versions.bun;
  const preload = path.join(TEST_TMP, 'compiled.mjs');
  fs.writeFileSync(preload, `import { mock } from '${bun ? 'bun:test' : 'node:test'}';
    import * as identity from ${url};
    const exports = { ...identity, compiled: true };
    mock.module(${url}, ${bun ? '() => exports' : '{ namedExports: exports }'});`);
  const bundled = bun ? run('--preload', preload) : run('--experimental-test-module-mocks', '--import', pathToFileURL(preload).href);
  assert.equal(bundled.status, 0, bundled.stdout + bundled.stderr);
  assert.equal(bundled.stdout, '');
});

let n = 0;
// A Git project with one commit; `args` go to git init (a separate Git directory, for one).
function project({ args = [] } = {}) {
  const dir = path.join(TEST_TMP, `p${n++}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', ...args, dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
// The project's state folder: .harness where a fixture made one, else .hornbook.
const monitorFolder = (dir) => path.join(dir, fs.existsSync(path.join(dir, '.harness')) ? '.harness' : '.hornbook', 'monitor');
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
  // DH-3197: a pump that waits to hand over after an update, as src/pump-handoff.mjs writes it.
  const unmet = 'release hornbook-0.0.2 on origin/main is not yet in this checkout, which is at hornbook-0.0.1';
  const deadline = '2026-12-06T12:49:00.000Z';
  const cases = [
    ['a fresh-cycle holder with only a paused run listed', pumpStatus(), holder, { runs: [run('paused')] }, 'idle'],
    ['quota-held', pumpStatus({ held: [HOLD] }), holder, { runs: [] }, 'quota-held'],
    ['stalled', pumpStatus({ phase: 'cycle', phaseAt: ago(11 * MIN), lastCycleAt: ago(11 * MIN) }), holder, { runs: [] }, 'stalled'],
    ['a long landing within the limit', pumpStatus({ phase: 'cycle', phaseAt: ago(40 * MIN), lastCycleAt: ago(40 * MIN), landingSince: ago(30 * MIN) }), holder, { runs: [] }, 'working'],
    ['a held route beside a running run', pumpStatus({ held: [HOLD] }), holder, { runs: [run('running')] }, 'working'],
    ['a pump gone with no holder, last phase sleeping', pumpStatus(), null, { runs: [] }, 'stopped'],
    ['a holder with no status file', null, holder, { runs: [] }, 'unavailable'],
    ...[1, 11].map((n) => [`a hand-over waiting ${n} min after the last cycle`, pumpStatus({ phase: 'handoff-waiting', phaseAt: ago(n * MIN), lastCycleAt: ago(n * MIN), unmet, deadline }), holder, { runs: [] }, 'idle', `waiting until ${deadline} to hand over to the new version: ${unmet}`]),
  ];
  for (const [name, status, h, flight, state, reason] of cases) {
    const c = classifyPump(status, h, flight, LIMITS, T0);
    assert.deepEqual([c.state, c.reason], [state, reason ?? c.reason], name);
  }
  const held = classifyPump(pumpStatus({ held: [HOLD] }), holder, { runs: [] }, LIMITS, T0);
  assert.match(held.reason, /claude\/claude-opus/);
  assert.match(held.reason, /2026-12-06T18:00:00\.000Z/);
  assert.deepEqual(held.holds, [HOLD]);
  assert.equal(classifyPump(pumpStatus(), null, null, LIMITS, T0).reason, 'gone without ending in phase sleeping');
});

test('a handoff stalls only after more than ten awake minutes beyond a readable deadline', () => {
  const check = (deadline, pauses = []) => classifyPump(pumpStatus({ phase: 'handoff-waiting', deadline, unmet: 'still fetching' }),
    { pid: 4242 }, { runs: [] }, { pauses }, T0);
  for (const deadline of ['bad', null, ago(5 * MIN), ago(10 * MIN)]) assert.equal(check(deadline).state, 'idle');
  const late = check(ago(30 * MIN));
  assert.equal(late.state, 'stalled');
  assert.ok(late.reason.includes(ago(30 * MIN)) && late.reason.includes('still fetching'));
  assert.equal(check(ago(30 * MIN), [{ from: ago(40 * MIN), to: ago(9 * MIN), pausedMs: 31 * MIN }]).state, 'idle');
});

test('monitor status keeps runs from homes that answered, and reports incomplete and missing answers', async () => {
  const dir = project();
  const text = async (runs, answered, stopped = false) => {
    const io = { readStatus: () => pumpStatus(), probe: async () => stopped ? null : ({ pid: 4242 }),
      readInFlight: () => ({ runs, answered, unread: ['other'], unavailable: { runs: 'one home failed' } }) };
    return monitorStatusText(await monitorStatus(dir, { io, limits: LIMITS, now: T0 }));
  };
  assert.match(await text([run('running', 'build-47')], 1), /working: .*build-47.*some .*could not be read/);
  assert.match(await text([], 1), /no run in flight.*some .*could not be read/);
  assert.match(await text([], 0), /could not read the runs in flight.*hb brief/);
  assert.match(await text([run('running', 'build-47')], 1, true), /stopped: .*build-47.*some .*could not be read/);
  assert.match(await text([], 0, true), /stopped: .*could not read the runs in flight.*hb brief/);
  const io = { readStatus: () => pumpStatus({}, Date.now()), probe: async () => ({ pid: 4242 }),
    readInFlight: () => ({ runs: [], unavailable: { runs: 'unreadable' } }) };
  const brief = pumpLine(await briefMonitor(dir, { io }));
  assert.match(brief, /could not read the runs in flight/);
  assert.doesNotMatch(brief, /hb brief/);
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
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pumpLockAddress(busy, { bind: true }), resolve); });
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

// DH-2675: a Windows pipe takes four unanswered connections; the next one neither opens nor fails while the holder is busy.
test('a pump that takes no more questions on Windows counts as busy', async (t) => {
  const dir = project();
  const ask = (platform) => probePump(dir, { timeoutMs: 50, socketOptions: { platform } });
  assert.equal(await probePump(dir, { socketOptions: { platform: 'win32' } }), null, 'without a pipe nobody holds the lock');
  t.mock.method(net, 'createConnection', () => new net.Socket());
  assert.deepEqual(await ask('win32'), { pid: null });
  const other = await ask('linux');
  assert.ok(other instanceof Error);
  assert.equal(other.message, 'the pump lock did not answer within 50 ms');
});

test('a pump with a blocked loop is a busy holder for every one of six questions', async () => {
  const dir = project();
  const gate = new Int32Array(new SharedArrayBuffer(4));
  // The real lock in a thread of its own, which blocks until the gate opens and then ends.
  const holder = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    import(workerData.pump).then(({ pumpLock }) => pumpLock(workerData.dir)).then(() => {
      parentPort.postMessage('held');
      Atomics.wait(workerData.gate, 0, 0);
      process.exit();
    });`, { eval: true, workerData: { dir, gate, pump: pathToFileURL(path.join(ROOT, 'src/pump.mjs')).href } });
  const ended = once(holder, 'exit');
  try {
    await Promise.race([once(holder, 'message'), ended.then(() => { throw new Error('the holder ended before it held the lock'); })]);
    for (let question = 1; question <= 6; question++) {
      assert.deepEqual(await probePump(dir, { timeoutMs: 300 }), { pid: null }, `question ${question}`);
    }
  } finally {
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    await ended;
  }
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

test('monitor lock accepts only a complete stop with the exact key', async () => {
  const dir = project();
  const key = 'a'.repeat(64);
  const pid = process.pid;
  let stops = 0;
  const release = await monitorLock(dir, key, () => stops++);
  try {
    for (const request of ['bad', 'stop ' + 'b'.repeat(64), 'stop ' + key + ' ']) {
      assert.deepEqual(await askMonitor(dir, { request }), { pid, reply: 'refused' });
    }
    await new Promise((resolve, reject) => {
      const socket = net.createConnection(monitorAddress(dir));
      socket.once('error', reject);
      socket.setTimeout(2000, () => socket.destroy(new Error('incomplete request timed out')));
      socket.once('data', () => socket.end('stop ' + key));
      socket.once('close', resolve);
    });
    const oversized = await askMonitor(dir, { request: 'stop ' + key + ' '.repeat(1024) });
    assert.notEqual(oversized?.reply, 'stopping');
    assert.equal(stops, 0);
    assert.deepEqual(await askMonitor(dir, { request: 'stop ' + key }), { pid, reply: 'stopping' });
    assert.equal(stops, 1);
  } finally { await release(); }
});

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
  const release = await monitorLock(dir, 'a'.repeat(64), assert.fail);
  const time = clock();
  try {
    await monitorLoop(dir, { io, ticks: 5, ...time, limits: LIMITS, log: () => {}, sleep: async (ms) => {
      await time.sleep(ms);
      assert.deepEqual(await askMonitor(dir), { pid: process.pid, reply: '' });
    } });
  } finally { await release(); }
  assert.equal(calls.filter((c) => c === 'readInFlight').length, 1);
  assert.equal(calls.filter((c) => c === 'readStatus').length, 5);
  assert.deepEqual(calls.filter((c) => writes.includes(c)), []);
  const after = snapshot(dir);
  const changed = [...after].filter(([p, v]) => before.get(p) !== v).map(([p]) => p);
  assert.ok(changed.length, 'the loop wrote its own files');
  for (const p of [...changed, ...[...before.keys()].filter((p) => !after.has(p))]) assert.match(p, /^\.hornbook\/monitor\//, p);
  const state = JSON.parse(fs.readFileSync(path.join(monitorFolder(dir), 'monitor.json'), 'utf8'));
  assert.deepEqual(Object.keys(state).sort(), ['hb', 'hbInstalled', 'lastPollAt', 'pid', 'release', 'reported', 'startedAt']);
  assert.equal(state.lastPollAt, new Date(T0 + 4 * MIN).toISOString());
  assert.deepEqual(events(dir).map((e) => [e.kind, e.state]), [['monitor', 'started']]);
});

// DH-2217: a restart onto a new active release that fails is tried once, said in the feed and kept in monitor.json.
test('failed restart: the monitor keeps polling on its old release, says why once and records it', async () => {
  const dir = project();
  const io = { readStatus: readStatusFile, probe: async () => null, readInFlight: () => inFlight() };
  let reads = 0;
  const asked = [];
  const restart = async (to) => { asked.push(to); return { code: 1, line: 'boom' }; };
  await monitorLoop(dir, {
    io, ticks: 3, ...clock(), limits: LIMITS, log: () => {}, restart,
    activeRelease: () => (++reads === 1 ? 'hornbook-0.0.1' : 'hornbook-0.0.2'),
    state: { pid: 1, startedAt: ago(0), lastPollAt: null, release: 'hornbook-0.0.1' },
  });
  assert.deepEqual(asked, ['hornbook-0.0.2']);
  assert.deepEqual(events(dir).filter((e) => e.kind === 'monitor').map((e) => [e.state, e.detail]),
    [['started', 'stopped: no pump has run'], ['restarting', 'hornbook-0.0.1 -> hornbook-0.0.2'], ['restart-failed', 'boom']]);
  const state = JSON.parse(fs.readFileSync(path.join(monitorFolder(dir), 'monitor.json'), 'utf8'));
  assert.equal(state.lastPollAt, new Date(T0 + 2 * MIN).toISOString());
  assert.deepEqual(state.restartFailed, { release: 'hornbook-0.0.2', reason: 'boom' });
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

test('a failed feed append keeps its events: the next unchanged poll appends them once, in order', async () => {
  const dir = project();
  writeStatus(dir, pumpStatus());
  let runs = [], holder = { pid: 4242 }, failures = 0;
  const appended = [];
  const append = (event) => { if (failures > 0) { failures -= 1; throw new Error('EIO: i/o error'); } appended.push(event); };
  const io = { readStatus: readStatusFile, probe: async () => holder, readInFlight: () => inFlight(runs) };
  // Tick 1: the pump is gone and a run was started, and the first append fails; tick 2 sees the same state.
  const between = (tick, t) => {
    if (tick !== 1) return;
    runs = [run('running', 'd')];
    holder = null;
    failures = 1;
    writeStatus(dir, pumpStatus({ lastOutput: { at: ago(0, t), kind: 'run-started', ref: 'd' } }, t));
  };
  await monitorLoop(dir, { io, append, ticks: 3, ...clock(between), limits: LIMITS, log: () => {} });
  assert.deepEqual(appended.map((e) => [e.kind, e.state, e.run ?? null]), [['monitor', 'started', null], ['run', 'running', 'd'], ['pump', 'stopped', null]]);
});

test('holds: a new pump generation and an unknown hold read keep the last verified hold; a verified read releases it', async () => {
  const dir = project();
  const at = (over, t) => pumpStatus({ held: [HOLD], ...over }, t);
  let holder = { pid: 4242 };
  writeStatus(dir, at({}));
  const steps = {
    // A release handoff: the new pump's first status, written before its first cycle, holds no route yet.
    1: (t) => { holder = { pid: 5151 }; writeStatus(dir, at({ pid: 5151, startedAt: ago(0, t), cycle: 0, phase: 'starting', phaseAt: ago(0, t), lastCycleAt: null, held: [] }, t)); },
    2: (t) => writeStatus(dir, at({ pid: 5151 }, t)),
    // The hold read of that workflow failed in the last cycle.
    3: (t) => writeStatus(dir, at({ pid: 5151, held: [{ workflow: HOLD.workflow, unknown: true }] }, t)),
    // A completed cycle that read the workflow's holds over the held route and found none.
    4: (t) => { const s = at({ pid: 5151, held: [] }, t); writeStatus(dir, { ...s, holdsRead: { at: s.lastCycleAt, workflows: [{ workflow: HOLD.workflow, routes: [HOLD.route] }] } }); },
  };
  const io = { readStatus: readStatusFile, probe: async () => holder, readInFlight: () => inFlight() };
  await monitorLoop(dir, { io, ticks: 5, ...clock((tick, t) => steps[tick]?.(t)), limits: LIMITS, log: () => {} });
  const holds = events(dir).filter((e) => e.kind === 'hold');
  assert.deepEqual(holds.map((e) => [e.state, e.route, e.reset]), [['released', HOLD.route, HOLD.until]]);
});

test('hold release needs proof: a cycle that skipped or failed the hold read keeps the hold; a successful clear read releases it', async () => {
  const dir = project();
  // A completed cycle numbered `cycle`, its hold read proving `proof` (the workflows and routes it read), stamped `stamp`.
  const cycle = (t, cycleNo, held, proof, stamp) => {
    const s = pumpStatus({ cycle: cycleNo, held }, t);
    writeStatus(dir, proof === undefined ? s : { ...s, holdsRead: { at: stamp ?? s.lastCycleAt, workflows: proof } });
  };
  const read = [{ workflow: HOLD.workflow, routes: [HOLD.route] }];
  cycle(T0, 3, [HOLD], read);
  const steps = {
    // The inventory was unreadable, or no groom was eligible: the cycle read no hold.
    1: (t) => cycle(t, 4, [], []),
    2: (t) => cycle(t, 5, [HOLD], read),
    // A pump that writes no holdsRead, a proof stamped for another cycle, and a read whose routes left the held one out.
    3: (t) => cycle(t, 6, []),
    4: (t) => cycle(t, 7, [], read, ago(5 * MIN, t)),
    5: (t) => cycle(t, 8, [], [{ workflow: HOLD.workflow, routes: ['codex/gpt-6'] }]),
    // The successful clear read.
    6: (t) => cycle(t, 9, [], read),
  };
  const io = { readStatus: readStatusFile, probe: async () => ({ pid: 4242 }), readInFlight: () => inFlight() };
  await monitorLoop(dir, { io, ticks: 7, ...clock((tick, t) => steps[tick]?.(t)), limits: LIMITS, log: () => {} });
  const all = events(dir);
  assert.match(all[0].detail, /^quota-held/);
  assert.deepEqual(all.filter((e) => e.kind === 'hold').map((e) => [e.state, e.route, e.reset]), [['released', HOLD.route, HOLD.until]]);
  assert.deepEqual(all.filter((e) => e.kind === 'pump').map((e) => [e.state, e.previous, e.cycle]), [['idle', 'quota-held', 9]]);
});

test('a profiled read releases and counts holds only in its own scope', async () => {
  const WF = 'hornbook-task', SUB = 'claude/opus', API = 'claude/claude-opus-5-5', until = '2026-12-06T18:00:00.000Z';
  // A completed cycle of a pump on `profile` (none: an unprofiled pump) holding `held`, whose hold read proves `proof`.
  const status = (profile, held, proof, t) => {
    const s = pumpStatus({ ...(profile && { profile }), held }, t);
    return { ...s, holdsRead: { at: s.lastCycleAt, workflows: proof } };
  };
  const hold = (route, domain) => ({ workflow: WF, route, until, ...(domain !== undefined && { domain }) });
  const read = (route, domain, profile) => [{ workflow: WF, routes: [route], ...(profile && { domain, profile }) }];
  const subClear = (t) => status('claude-subscription', [], read(SUB, 'subscription', 'claude-subscription'), t);
  // The monitor's events over one status per tick.
  const watch = async (...statuses) => {
    const dir = project();
    writeStatus(dir, statuses[0](T0));
    const io = { readStatus: readStatusFile, probe: async () => ({ pid: 4242 }), readInFlight: () => inFlight() };
    await monitorLoop(dir, { io, ticks: statuses.length, ...clock((tick, t) => writeStatus(dir, statuses[tick](t))), limits: LIMITS, log: () => {} });
    return events(dir);
  };
  const released = (all) => all.filter((e) => e.kind === 'hold' && e.state === 'released').map((e) => e.route);
  const pumpStates = (all) => all.filter((e) => e.kind === 'pump').map((e) => e.state);
  // (a) A subscription read of claude/opus does not prove a legacy (no domain) or a charged claude/opus hold released.
  const legacy = await watch((t) => status(null, [hold(SUB)], read(SUB), t), subClear, subClear);
  assert.deepEqual(released(legacy), []);
  const charged = await watch((t) => status('claude-api', [hold(SUB, 'charged')], read(SUB, 'charged', 'claude-api'), t), subClear, subClear);
  assert.deepEqual(released(charged), []);
  // (b) An API hold on another route does not hold an idle subscription pump.
  const api = await watch((t) => status('claude-api', [hold(API, 'charged')], read(API, 'charged', 'claude-api'), t), subClear);
  assert.match(api[0].detail, /^quota-held/);
  assert.deepEqual(pumpStates(api), ['idle']);
  // (c) The subscription's own hold is released by its own clear read.
  const own = await watch((t) => status('claude-subscription', [hold(SUB, 'subscription')], read(SUB, 'subscription', 'claude-subscription'), t), subClear);
  assert.deepEqual(released(own), [SUB]);
  assert.deepEqual(pumpStates(own), ['idle']);
});

// Stand-in engines for the monitor's default reader: this Node executable placed in the tool store per version, with a
// --require shim that records each call's arguments and answers `workflow runs` from runs-<version>.json. While the
// fixture's `block` file exists, a runs call waits until its `go` file appears (at most 60 seconds), as a slow first
// read does.
const ENGINE_SHIM = `const fs = require('fs'), path = require('path');
if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const version = (/[\\\\/]tools[\\\\/]archon[\\\\/]([^\\\\/]+)[\\\\/]/.exec(process.execPath) || [])[1];
  const root = process.env.PM_ROOT;
  const args = [path.basename(process.argv[1] || ''), ...process.argv.slice(2)];
  fs.appendFileSync(path.join(root, 'calls'), JSON.stringify([version, ...args]) + '\\n');
  if (args[0] === 'workflow' && args[1] === 'runs') {
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (const end = Date.now() + 60000; fs.existsSync(path.join(root, 'block')) && !fs.existsSync(path.join(root, 'go')) && Date.now() < end;) Atomics.wait(pause, 0, 0, 50);
    process.stdout.write(fs.readFileSync(path.join(root, 'runs-' + version + '.json'), 'utf8')); process.exit(0);
  }
  process.exit(1);
}
`;
const PLATFORM = `${process.platform}-${process.arch}`;
const EXE = path.basename(process.execPath);
const OLD_ENGINE = '0.14.0', ENGINE = '0.17.1';
// A project whose active release pins ENGINE, beside the old engine's home (the Archon base) holding this project's
// paused hornbook-task run. env: what a process needs to use these engines.
function engineFixture() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'monitor-engines-'));
  const base = path.join(root, 'archon-base');
  const dir = path.join(root, 'p');
  const store = path.join(root, 'hb-home', '.dev-harness');
  git(root, 'init', '-q', '-b', 'main', dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  fs.mkdirSync(engineHome(ENGINE, { ARCHON_HOME: base }), { recursive: true });
  fs.mkdirSync(path.join(base, 'workspaces', 'owner', 'repo', 'artifacts', 'runs', 'old-1'), { recursive: true });
  for (const v of [OLD_ENGINE, ENGINE]) placeStandIn(path.join(store, 'tools/archon', v, EXE), { source: nodeProgram() });
  const release = `project-${ENGINE}`;
  const tool = { version: ENGINE, bin: { [PLATFORM]: EXE }, assets: { [PLATFORM]: { name: 'unused', sha256: 'x' } } };
  writeJson(path.join(dir, '.harness/releases', release, 'release.json'), { id: release, gates: {}, tools: { archon: tool }, archon: { provider: 'claude' }, components: { archon: { enabled: true } } });
  writeJson(path.join(dir, '.harness/active.json'), { release, history: [] });
  writeFile(path.join(dir, '.harness/.gitignore'), HARNESS_GITIGNORE);
  const origin = { workflow_source: { origin: fs.realpathSync(dir) } };
  writeJson(path.join(root, `runs-${OLD_ENGINE}.json`), { runs: [{ id: 'old-1', workflow_name: 'hornbook-task', status: 'paused', metadata: origin }], total: 1 });
  writeJson(path.join(root, `runs-${ENGINE}.json`), { runs: [{ id: 'new-1', workflow_name: 'hornbook-task', status: 'running', metadata: origin }], total: 1 });
  const shim = path.join(root, 'shim.cjs');
  writeFile(shim, ENGINE_SHIM);
  const env = { HB_HOME: path.join(root, 'hb-home'), ARCHON_HOME: base, PM_ROOT: root, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require=${JSON.stringify(shim)}`.trim() };
  const calls = () => { try { return fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  return { dir, root, env, calls };
}
// Runs fn with the fixture's variables in this process's environment, restored after.
async function withEnv(env, fn) {
  const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}

test("default reader custody: the monitor lists every home's runs without saving a listing or reading a run's detail", async () => {
  const f = engineFixture();
  writeStatus(f.dir, pumpStatus());
  const before = snapshot(f.dir);
  await withEnv(f.env, () => monitorLoop(f.dir, { ticks: 1, ...clock(), limits: LIMITS, log: () => {}, state: { pid: 1, startedAt: ago(0), lastPollAt: null, release: null } }));
  const calls = f.calls();
  assert.deepEqual(calls.filter((c) => c[1] === 'workflow' && c[2] === 'runs').map((c) => c[0]).sort(), [OLD_ENGINE, ENGINE], JSON.stringify(calls));
  assert.deepEqual(calls.filter((c) => !(c[1] === 'workflow' && c[2] === 'runs')), [], 'no call but the run lists');
  const after = snapshot(f.dir);
  const changed = [...after].filter(([p, v]) => before.get(p) !== v).map(([p]) => p);
  for (const p of changed) assert.match(p, /^\.harness\/monitor\//, p);
  assert.match(events(f.dir)[0].detail, /^stopped/);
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
  return answered(Number(m[1]));
};
// The monitors the cases started, by pid, each with a moment at which it ran. One whose end was seen is taken out, because
// another program can have its pid by then.
const monitors = new Map();
const answered = (pid) => { monitors.set(pid, moment()); return pid; };
const runs = (pid) => monitors.has(pid) && stillRuns(pid, monitors.get(pid));
async function ended(pid, what = 'the monitor to end') {
  await until(what, () => !runs(pid), 30000);
  monitors.delete(pid);
}
// Ends by its pid a monitor this test started that still runs.
async function endMonitor(pid, what) {
  try { await ended(pid, what); } finally { if (runs(pid)) process.kill(pid); }
}
// Stops the monitor through hb first.
async function cleanup(dir, pid) {
  hb(dir, 'monitor', 'stop', '--as', 'claude:test');
  await endMonitor(pid);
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
    await ended(pid);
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
    // A stop request whose key is 64 characters but more bytes is refused, and the monitor goes on answering.
    assert.deepEqual(await askMonitor(dir, { request: `stop ${'\u00e9'.repeat(64)}` }), { pid, reply: 'refused' });
    assert.deepEqual([JSON.parse(hb(dir, 'monitor', 'status', '--json').stdout).monitor.state, alive(pid)], ['running', true]);
    assert.equal(hb(dir, 'monitor', 'stop', '--as', 'claude:test').status, 0);
    await ended(pid);
    const stopped = JSON.parse(hb(dir, 'monitor', 'status', '--json').stdout);
    assert.deepEqual([stopped.monitor.state, stopped.pump.state, stopped.pump.reason], ['not running', 'stopped', 'no pump has run']);
    assert.match(hb(dir, 'monitor', 'status').stdout, /^monitor: not running$/m);
  } finally { await cleanup(dir, pid); }
});

test('a start is answered by the ready monitor while its first runs read is still pending', async () => {
  const f = engineFixture();
  writeFile(path.join(f.root, 'block'), '');
  const env = { ...SPAWN_ENV, ...f.env };
  const hbHere = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args], { cwd: f.dir, env, encoding: 'utf8', timeout: 120000, windowsHide: true });
  let pid;
  try {
    const started = hbHere(...START);
    pid = startedPid(started);
    assert.equal(started.status, 0);
    await until('the first runs read', () => f.calls().some((c) => c[2] === 'runs'));
    assert.equal(fs.existsSync(path.join(f.root, 'go')), false, 'the read is still pending');
    assert.equal(alive(pid), true);
    assert.deepEqual(await askMonitor(f.dir, { timeoutMs: 300 }), { busy: true, error: 'no answer within 300 ms' });
  } finally {
    writeFile(path.join(f.root, 'go'), '');
    hbHere('monitor', 'stop', '--as', 'claude:test');
    await endMonitor(pid);
  }
});

test('self-restart: a running monitor hands over to a successor once the active release changes', async () => {
  const dir = project();
  const activeFile = path.join(dir, '.hornbook', 'active.json');
  const activate = (release) => { fs.mkdirSync(path.dirname(activeFile), { recursive: true }); fs.writeFileSync(activeFile, JSON.stringify({ release, history: [] })); };
  activate('hornbook-0.0.1');
  let pid, next;
  try {
    pid = startedPid(hb(dir, ...START));
    await until('the started event', () => events(dir).some((e) => e.kind === 'monitor' && e.state === 'started'));
    activate('hornbook-0.0.2');
    let answer;
    for (const deadline = Date.now() + 60000; !(answer?.pid && answer.pid !== pid);) {
      assert.ok(Date.now() < deadline, 'timed out waiting for a successor on the socket');
      await new Promise((r) => setTimeout(r, 100));
      answer = await askMonitor(dir);
    }
    next = answered(answer.pid);
    assert.ok(events(dir).some((e) => e.kind === 'monitor' && e.state === 'restarting' && e.detail === 'hornbook-0.0.1 -> hornbook-0.0.2'), JSON.stringify(events(dir)));
    await ended(pid, 'the old monitor to end');
    const stop = hb(dir, 'monitor', 'stop', '--as', 'claude:test');
    assert.equal(stop.stdout.trim(), `monitor stopped (process ${next})`, stop.stderr);
    assert.equal(await askMonitor(dir), null);
  } finally {
    await cleanup(dir, pid);
    await endMonitor(next, 'the successor to end');
  }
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
