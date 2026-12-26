// DH-2233: the monitor follows moved hb code in a project whose own release stays the same. The loop runs in-process
// with an injected clock and stand-in hb readers; status and the brief read a monitor.json this file writes, beside a
// stand-in listener on the monitor socket; the spawned case starts a real detached monitor from a scratch copy of hb,
// with its own ARCHON_HOME and a stand-in Archon, waits with a bounded deadline and stops it in a finally.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brief, briefMonitor, briefText } from '../src/brief.mjs';
import { askMonitor, monitorAddress, monitorLoop, monitorStatus, monitorStatusText, readStatusFile } from '../src/pump-monitor.mjs';
import { monitorDir } from '../src/pump-status.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

process.env.HB_FETCH_WINDOW = '0';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T0 = Date.parse('2026-12-16T12:00:00.000Z');
const NOW = new Date(T0).toISOString();
const LIMITS = { checkSeconds: 3600 };
const A = { version: '0.12.566', fingerprint: 'a'.repeat(64) };
const B = { version: '0.12.569', fingerprint: 'b'.repeat(64) };
const HB_A = '0.12.566 (aaaaaaaaaaaa)', HB_B = '0.12.569 (bbbbbbbbbbbb)';
const RESTART = 'restart it with hb monitor stop --as <you>, then hb monitor start --as <you>';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

let n = 0;
function project() {
  const dir = path.join(TEST_TMP, `p${n++}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
const monitorJson = (dir) => JSON.parse(fs.readFileSync(path.join(monitorDir(dir), 'monitor.json'), 'utf8'));
const events = (dir) => {
  try { return fs.readFileSync(path.join(monitorDir(dir), 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const monitorEvents = (dir) => events(dir).filter((e) => e.kind === 'monitor').map((e) => [e.state, e.detail]);
const io = { readStatus: readStatusFile, probe: async () => null, readInFlight: () => ({ runs: [], lane: [], unavailable: {} }) };
const clock = () => { let t = T0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
// A loop on a release that never changes, started on hb A; `answers` are what the hb reader says on each poll, the last repeated.
function loop(dir, { answers, restart, release = () => 'project-0.1.96', ticks = 3 }) {
  let i = 0;
  return monitorLoop(dir, {
    io, ticks, ...clock(), limits: LIMITS, log: () => {}, restart, activeRelease: release,
    hbCode: () => answers[Math.min(i++, answers.length - 1)],
    state: { pid: 1, startedAt: NOW, lastPollAt: null, release: 'project-0.1.96', hb: A },
  });
}

test('hb move restarts', async () => {
  const dir = project();
  const asked = [];
  const result = await loop(dir, { answers: [A, B], restart: async (...args) => { asked.push(args); return { code: 0, line: 'monitor started (process 7)' }; } });
  assert.equal(result, 'restarted');
  assert.equal(asked.length, 1);
  assert.deepEqual(monitorEvents(dir), [['started', 'stopped: no pump has run'], ['restarting', `hb ${HB_A} -> ${HB_B}`]]);
  // An hb identity that cannot be read is no change.
  const quiet = project();
  let calls = 0;
  assert.equal(await loop(quiet, { answers: [A, null], restart: async () => { calls++; return { code: 0, line: 'x' }; } }), undefined);
  assert.equal(calls, 0);
  assert.deepEqual(monitorJson(quiet).hbInstalled, A);
});

test('hb move restart fails once', async () => {
  const dir = project();
  let calls = 0;
  await loop(dir, { answers: [A, B], restart: async () => { calls++; return { code: 1, line: 'boom' }; } });
  assert.equal(calls, 1);
  assert.deepEqual(monitorEvents(dir).filter(([s]) => s === 'restart-failed'), [['restart-failed', 'boom']]);
  const state = monitorJson(dir);
  assert.equal(state.restartFailed.hb, B.fingerprint);
  assert.deepEqual([state.hb, state.hbInstalled], [A, B]);
  // A release and its code that move together are tried once: a failed release restart also records the code it tried.
  const both = project();
  let tries = 0, reads = 0;
  await loop(both, {
    answers: [A, B], restart: async () => { tries++; return { code: 1, line: 'boom' }; },
    release: () => (++reads === 1 ? 'project-0.1.96' : 'project-0.1.97'),
  });
  assert.equal(tries, 1);
  assert.deepEqual(monitorJson(both).restartFailed, { release: 'project-0.1.97', hb: B.fingerprint, reason: 'boom' });
});

// A backlog fixture project, its monitor.json written for one case and removed after, and a stand-in monitor socket.
const { project: briefProject } = fixtures.tasks(0);
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
async function onMonitor(json, fn) {
  const file = path.join(monitorDir(briefProject), 'monitor.json');
  fs.writeFileSync(file, JSON.stringify({ pid: 4242, startedAt: NOW, lastPollAt: NOW, ...json }));
  const server = net.createServer((s) => { s.on('error', () => {}); s.end('4242\n'); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(monitorAddress(briefProject, { bind: true }), resolve); });
  try { return await fn(); } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(file, { force: true });
  }
}

test('status names older hb code', async () => {
  await onMonitor({ hb: A, hbInstalled: B, restartFailed: { hb: B.fingerprint, reason: 'boom' } }, async () => {
    const r = await monitorStatus(briefProject, { io, limits: LIMITS });
    assert.ok(monitorStatusText(r).split('\n').includes(`monitor hb: ${HB_A}, not the installed ${HB_B}; its own restart failed (boom); ${RESTART}`), monitorStatusText(r));
    assert.deepEqual([r.monitor.hb, r.monitor.failed], [{ running: HB_A, installed: HB_B }, 'boom']);
  });
  await onMonitor({ hb: A, hbInstalled: A }, async () => {
    const r = await monitorStatus(briefProject, { io, limits: LIMITS });
    assert.doesNotMatch(monitorStatusText(r), /not the installed/);
    assert.equal('hb' in r.monitor, false);
  });
});

test('brief names older hb code', async () => {
  const line = async () => {
    const monitor = await briefMonitor(briefProject, { archon });
    return briefText(brief(briefProject, { fetch: false, now: NOW, archon, monitor }), NOW).split('\n').find((l) => l.startsWith('monitor:'));
  };
  await onMonitor({ hb: A, hbInstalled: B }, async () => {
    const got = await line();
    assert.ok(got.endsWith(`; it runs hb ${HB_A}, not the installed ${HB_B}: ${RESTART}`), got);
  });
  await onMonitor({ hb: A, hbInstalled: A }, async () => assert.doesNotMatch(await line(), /not the installed/));
});

// The spawned case: a scratch copy of hb's tracked code, a stand-in Archon that lists no run and an Archon home of its own.
const SPAWN_ENV = (() => {
  const bin = path.join(TEST_TMP, 'stand-in-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'archon'), '#!/bin/sh\necho \'{"runs":[],"total":0}\'\n', { mode: 0o755 });
  const archonHome = path.join(TEST_TMP, 'monitor-archon-home');
  fs.mkdirSync(archonHome, { recursive: true });
  return { ...process.env, HB_ACTOR: '', ARCHON_HOME: archonHome, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
})();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(what, ok, ms = 60000) {
  for (const deadline = Date.now() + ms; !(await ok());) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('real monitor follows a moved hb', { skip: process.platform === 'win32' && 'the stand-in Archon is a shell script' }, async () => {
  const copy = fs.mkdtempSync(path.join(TEST_TMP, 'hb-copy-'));
  for (const f of git(ROOT, 'ls-files', 'bin', 'src', 'components', 'profiles', 'model-sets', 'package.json').split('\n')) {
    fs.mkdirSync(path.dirname(path.join(copy, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(copy, f));
  }
  const dir = project();
  const hb = (...args) => spawnSync(process.execPath, [path.join(copy, 'bin/hb.mjs'), ...args], { cwd: dir, env: SPAWN_ENV, encoding: 'utf8', timeout: 120000, windowsHide: true });
  let pid, next;
  try {
    const started = hb('monitor', 'start', '--as', 'claude:test', '--every', '1', '--wait', '60');
    pid = Number(/^monitor started \(process (\d+)\)$/m.exec(started.stdout)?.[1]);
    assert.ok(pid, `${started.status} ${started.stdout}${started.stderr}`);
    await until('a first poll', () => Boolean(monitorJson(dir).lastPollAt));
    fs.appendFileSync(path.join(copy, 'src/brief.mjs'), '\n// DH-2233: a moved hb\n');
    await until('a successor on the socket', async () => { const a = await askMonitor(dir); next = a?.pid; return next && next !== pid; });
    await until('the old monitor to end', () => !alive(pid), 30000);
    await until("the successor's first poll", () => monitorJson(dir).pid === next && Boolean(monitorJson(dir).lastPollAt));
    const status = hb('monitor', 'status');
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, new RegExp(`^monitor: running \\(process ${next}\\)`, 'm'));
    assert.doesNotMatch(status.stdout, /not the installed/);
    assert.ok(events(dir).some((e) => e.kind === 'monitor' && e.state === 'restarting' && /^hb \S+ \(\w{12}\) -> \S+ \(\w{12}\)$/.test(e.detail)), JSON.stringify(events(dir)));
    console.log(`${status.stdout}${JSON.stringify(events(dir).filter((e) => e.kind === 'monitor').map((e) => [e.state, e.detail]))}`);
  } finally {
    hb('monitor', 'stop', '--as', 'claude:test');
    for (const p of [pid, next].filter(Boolean)) { try { await until(`process ${p} to end`, () => !alive(p), 30000); } finally { if (alive(p)) process.kill(p); } }
    removeFolder(copy);
  }
});
