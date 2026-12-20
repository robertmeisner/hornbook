// DH-1597: hb brief's one monitor line, from the status read hb monitor status uses. A stand-in listener on the monitor
// socket answers as a monitor does; the Archon client is a plain fixture object, so no Archon process runs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { brief, briefMonitor, briefText } from '../src/brief.mjs';
import { monitorAddress, monitorStatusText } from '../src/pump-monitor.mjs';
import { statePath } from '../src/names.mjs';
import { monitorDir } from '../src/pump-status.mjs';
import { fixtures } from './backlog-helpers.mjs';

// Every backlog read here is local.
process.env.HB_FETCH_WINDOW = '0';

const NOW = '2000-01-01T00:00:00.000Z';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
// One fixture project: no pump has run and no pump status file is written until a case writes one.
const { project } = fixtures.tasks(0);
const briefed = (monitor) => brief(project, { fetch: false, now: NOW, archon, ...(monitor && { monitor }) });

// Runs fn while a stand-in listener on the project's (or `at`'s) monitor socket answers every connection with `answer`.
async function listening(answer, fn, at = project) {
  const server = net.createServer((s) => { s.on('error', () => {}); s.end(answer); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(monitorAddress(at, { bind: true }), resolve); });
  try { return await fn(); } finally { await new Promise((resolve) => server.close(resolve)); }
}

test('running: a monitor answering 4242 and no pump give the running line, and --json carries it as monitor', async () => {
  const monitor = await listening('4242\n', () => briefMonitor(project, { archon }));
  const result = briefed(monitor);
  assert.ok(briefText(result, NOW).split('\n').includes('monitor: running (process 4242), pump stopped (no pump has run), last cycle none, last output none'), briefText(result, NOW));
  assert.deepEqual(JSON.parse(JSON.stringify(result)).monitor, {
    monitor: { state: 'running', pid: 4242, lastPollAt: null },
    pump: { state: 'stopped', reason: 'no pump has run', holds: [], unknown: [] },
    lastCycleAt: null, lastOutput: null, settings: null,
  });
  // A caller that passes no monitor gets the parts as before.
  assert.equal('monitor' in briefed(), false);
  assert.equal(briefText(briefed(), NOW).split('\n').some((l) => l.startsWith('monitor:')), false);
});

test('running: a pump status file names the last cycle and the last output', async () => {
  const at = '2000-01-01T00:00:00.000Z';
  fs.writeFileSync(path.join(monitorDir(project), 'pump-status.json'), JSON.stringify({
    schema: 1, pid: 99, phase: 'sleeping', phaseAt: at, startedAt: at, lastCycleAt: at, intervalMs: 60000, held: [],
    lastOutput: { kind: 'landed', ref: 'DH-7', at },
  }));
  try {
    const monitor = await listening('4242\n', () => briefMonitor(project, { archon }));
    assert.ok(briefText(briefed(monitor), NOW).split('\n').includes(
      `monitor: running (process 4242), pump stopped (gone without ending in phase sleeping), last cycle ${at}, last output landed DH-7 at ${at}`));
  } finally { fs.rmSync(path.join(monitorDir(project), 'pump-status.json')); }
});

test('not running: no listener on the monitor socket gives the start line', async () => {
  const monitor = await briefMonitor(project, { archon });
  assert.ok(briefText(briefed(monitor), NOW).split('\n').includes('monitor: not running; start it with hb monitor start --as <you>'));
});

test('read only: the monitor read creates no monitor folder in a project that never had one, running or not', async () => {
  const { project: fresh } = fixtures.tasks(0);
  const dir = statePath(fresh, 'monitor');
  assert.equal(fs.existsSync(dir), false);
  assert.equal((await briefMonitor(fresh, { archon })).monitor.state, 'not running');
  assert.equal(fs.existsSync(dir), false, 'the not-running read created the monitor folder');
  assert.equal((await listening('4242\n', () => briefMonitor(fresh, { archon }), fresh)).monitor.state, 'running');
  assert.equal(fs.existsSync(dir), false, 'the running read created the monitor folder');
});

test('unavailable: a socket that answers no pid, and a read that throws, give the unavailable line with the reason', async () => {
  const silent = await listening('', () => briefMonitor(project, { archon }));
  assert.ok(briefText(briefed(silent), NOW).split('\n').includes('monitor: unavailable (the monitor does not answer: no answer)'));
  const io = { readStatus: () => { throw new Error('status read failed\nsecond line'); }, probe: async () => null, readInFlight: () => ({ runs: [], unavailable: {} }) };
  const failed = await briefMonitor(project, { archon, io });
  assert.deepEqual(failed, { unavailable: 'status read failed' });
  assert.ok(briefText(briefed(failed), NOW).split('\n').includes('monitor: unavailable (status read failed)'));
});

// DH-2217: the monitor's monitor.json and the primary checkout's active release, written for one case and removed after.
async function onReleases({ running, active, restartFailed }, fn) {
  const json = path.join(monitorDir(project), 'monitor.json');
  const activeFile = statePath(project, 'active.json');
  const before = fs.existsSync(activeFile) ? fs.readFileSync(activeFile) : null;
  fs.writeFileSync(json, JSON.stringify({ pid: 4242, startedAt: NOW, lastPollAt: NOW, release: running, ...(restartFailed && { restartFailed }) }));
  fs.writeFileSync(activeFile, JSON.stringify({ release: active, history: [] }));
  try { return await fn(); } finally {
    fs.rmSync(json, { force: true });
    if (before) fs.writeFileSync(activeFile, before); else fs.rmSync(activeFile, { force: true });
  }
}

test('behind: a monitor on an older release is named in the brief, and status says why its own restart failed', async () => {
  await onReleases({ running: 'hornbook-0.0.1', active: 'hornbook-0.0.2', restartFailed: { release: 'hornbook-0.0.2', reason: 'boom' } }, async () => {
    const monitor = await listening('4242\n', () => briefMonitor(project, { archon }));
    const line = briefText(briefed(monitor), NOW).split('\n').find((l) => l.startsWith('monitor:'));
    assert.ok(line.includes('it runs release hornbook-0.0.1, not the active hornbook-0.0.2'), line);
    assert.ok(monitorStatusText(monitor).includes('its own restart failed (boom)'), monitorStatusText(monitor));
  });
});

test('current: a monitor on the primary active release gets no note, asked from a linked worktree on another release', async () => {
  const linked = path.join(path.dirname(project), `linked-${process.pid}`);
  execFileSync('git', ['worktree', 'add', '-q', '--detach', linked], { cwd: project, windowsHide: true });
  try {
    fs.mkdirSync(statePath(linked), { recursive: true });
    fs.writeFileSync(statePath(linked, 'active.json'), JSON.stringify({ release: 'hornbook-0.0.9', history: [] }));
    await onReleases({ running: 'hornbook-0.0.2', active: 'hornbook-0.0.2' }, async () => {
      const monitor = await listening('4242\n', () => briefMonitor(linked, { archon }));
      assert.equal(monitor.monitor.state, 'running');
      const line = briefText(briefed(monitor), NOW).split('\n').find((l) => l.startsWith('monitor:'));
      assert.doesNotMatch(line, /not the active/);
      assert.doesNotMatch(monitorStatusText(monitor), /not the active/);
    });
  } finally { execFileSync('git', ['worktree', 'remove', '--force', linked], { cwd: project, windowsHide: true }); }
});
