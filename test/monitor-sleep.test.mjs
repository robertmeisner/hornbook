// DH-2258: a computer that sleeps (or a WSL that is paused) stops the pump and the monitor alike. The monitor sees the
// pause as a wall clock that moved much further than its process clock, records it, and the classifier, hb monitor
// status and hb brief count the pump's silence in awake time. Clocks are injected; stand-in listeners answer on the
// monitor socket, so no monitor or pump process runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { brief, briefMonitor, briefText } from '../src/brief.mjs';
import { classifyPump, monitorAddress, monitorLoop, readStatusFile } from '../src/pump-monitor.mjs';
import { monitorDir, monitorPath } from '../src/pump-status.mjs';
import { fixtures } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const MIN = 60000;
const T0 = Date.parse('2026-12-16T18:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const LIMITS = { checkSeconds: 3600 };
const NOW = '2000-01-01T00:00:00.000Z';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
const events = (project) => {
  try { return fs.readFileSync(path.join(monitorPath(project), 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
// A pump status as the pump writes it, its last completed cycle at `cycleAt`; no `builds`, so the brief adds no settings.
const pumpStatus = (cycleAt) => ({
  schema: 1, pid: 4242, startedAt: iso(cycleAt - 30 * MIN), intervalMs: MIN, cycle: 3, phase: 'sleeping',
  phaseAt: iso(cycleAt), lastCycleAt: iso(cycleAt), lastOutput: null, held: [], landingSince: null, endedReason: null,
});
// The evidence's shape: a cycle at `wake - 80 min`, a 78-minute pause from 79 to 1 minute before `wake`.
const slept = (wake) => ({ status: pumpStatus(wake - 80 * MIN), pause: { from: iso(wake - 79 * MIN), to: iso(wake - MIN), pausedMs: 78 * MIN } });
const asleep = (p) => `computer asleep or paused from ${p.from} to ${p.to}`;

test('monitor: one pause between two of 5 polls is recorded once in monitor.json and said once in the feed', async () => {
  const { project } = fixtures.tasks(0);
  // Both clocks move by the poll interval, except across the second sleep: the wall 79 minutes, the process 1 minute.
  let wall = T0, proc = 0, sleeps = 0;
  const sleep = async (ms) => { sleeps += 1; wall += sleeps === 2 ? 79 * MIN : ms; proc += ms; };
  const io = { readStatus: () => null, probe: async () => null, readInFlight: () => ({ runs: [], lane: [], unavailable: {} }) };
  await monitorLoop(project, {
    io, ticks: 5, now: () => wall, processNow: () => proc, sleep, limits: LIMITS, log: () => {}, hbCode: () => null,
    state: { pid: 1, startedAt: iso(T0), lastPollAt: null, release: null, hb: null },
  });
  const state = JSON.parse(fs.readFileSync(path.join(monitorPath(project), 'monitor.json'), 'utf8'));
  const pause = { from: iso(T0 + MIN), to: iso(T0 + 80 * MIN), pausedMs: 78 * MIN };
  assert.deepEqual(state.pauses, [pause]);
  assert.deepEqual(events(project).filter((e) => e.kind === 'monitor' && e.state === 'resumed').map((e) => e.detail),
    [`${asleep(pause)} (78 minutes)`]);
});

test('classifier: a pump that slept with the computer is idle, its reason naming the pause', () => {
  const wake = T0;
  const { status, pause } = slept(wake);
  const c = classifyPump(status, { pid: 4242 }, { runs: [] }, { ...LIMITS, pauses: [pause] }, wake);
  assert.deepEqual([c.state, c.reason], ['idle', `no run in flight; ${asleep(pause)}`]);
  // With no pause recorded the stall rule stands as before.
  assert.deepEqual(Object.values(classifyPump(status, { pid: 4242 }, { runs: [] }, LIMITS, wake)).slice(0, 2), ['stalled', 'no completed cycle for 80 minutes']);
});

test('classifier: a pump silent 20 minutes after waking is stalled, counted in awake time', () => {
  const wake = T0;
  const { status, pause } = slept(wake);
  const c = classifyPump(status, { pid: 4242 }, { runs: [] }, { ...LIMITS, pauses: [pause] }, wake + 20 * MIN);
  assert.deepEqual([c.state, c.reason], ['stalled', `no completed cycle for 22 minutes awake, not counting the ${asleep(pause)}`]);
});

test('classifier: a pause before the cycle started does not count against its age', () => {
  const { status } = slept(T0);
  const early = { from: iso(T0 - 200 * MIN), to: iso(T0 - 120 * MIN), pausedMs: 78 * MIN };
  const c = classifyPump(status, { pid: 4242 }, { runs: [] }, { ...LIMITS, pauses: [early] }, T0);
  assert.deepEqual([c.state, c.reason], ['stalled', 'no completed cycle for 80 minutes']);
});

// Runs fn while a stand-in listener on the monitor socket hands each accepted socket to onConnection.
async function standIn(project, onConnection, fn) {
  const sockets = new Set();
  const server = net.createServer({ allowHalfOpen: true }, (s) => {
    sockets.add(s);
    s.on('error', () => {});
    s.on('close', () => sockets.delete(s));
    onConnection(s);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(monitorAddress(project, { bind: true }), resolve); });
  try { return await fn(); } finally {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

// The brief's pump line over a monitor answering as `onConnection` does, with the pause of the classifier case in its
// monitor.json and a pump holding the lock. briefMonitor reads the real clock, so the times are set from it.
async function pumpLine(onConnection) {
  const { project } = fixtures.tasks(0);
  const wake = Date.now();
  const { status, pause } = slept(wake);
  fs.writeFileSync(path.join(monitorDir(project), 'pump-status.json'), JSON.stringify(status));
  fs.writeFileSync(path.join(monitorDir(project), 'monitor.json'), JSON.stringify({ pid: 4242, startedAt: iso(wake - 90 * MIN), lastPollAt: iso(wake), pauses: [pause] }));
  const io = { readStatus: readStatusFile, probe: async () => ({ pid: 4242 }), readInFlight: () => ({ runs: [], unavailable: {} }) };
  const monitor = await standIn(project, onConnection, () => briefMonitor(project, { archon, io }));
  const text = briefText(brief(project, { fetch: false, now: NOW, archon, monitor }), NOW);
  return { line: text.split('\n').find((l) => l.startsWith('pump:')), pause };
}

test('brief: the pump line names the pause the running monitor recorded instead of saying stalled', async () => {
  const { line, pause } = await pumpLine((s) => s.end('4242\n'));
  assert.equal(line, `pump: idle (no run in flight; ${asleep(pause)})`);
});

test('brief: a busy monitor\'s recorded pause still keeps the pump line from saying stalled', async () => {
  const { line, pause } = await pumpLine(() => {});
  assert.equal(line, `pump: idle (no run in flight; ${asleep(pause)})`);
});
