// DH-2325: a restarted monitor reports the run and lane changes that happened while it restarted. Two monitor loops run
// one after the other on one scratch project, in-process with an injected clock and stand-in readers; the second starts
// with its default starting state, as a successor started for a release does.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { monitorLoop, readStatusFile } from '../src/pump-monitor.mjs';
import { TEST_TMP } from './temp-root.mjs';

const T0 = Date.parse('2026-12-17T19:00:00.000Z');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

let n = 0;
function project() {
  const dir = path.join(TEST_TMP, `carry${n++}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
const monitorFolder = (dir) => path.join(dir, '.hornbook', 'monitor');
const events = (dir) => {
  try { return fs.readFileSync(path.join(monitorFolder(dir), 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const run = (state, id = 'r1') => ({ id, workflow: 'hornbook-task', task: 'DH-1', state });
const lane = (stage, id = 'DH-1') => ({ kind: 'lane', id, stage });

// One loop of one tick on the project: no pump, the given runs and lane. Its default starting state is kept.
async function loop(dir, read, t = T0) {
  const io = { readStatus: readStatusFile, probe: async () => null, readInFlight: () => ({ runs: read.runs ?? [], lane: read.lane ?? [], unavailable: {} }) };
  await monitorLoop(dir, { io, ticks: 1, now: () => t, sleep: async () => {}, hbCode: () => null, limits: { checkSeconds: 3600 }, log: () => {} });
}
const changes = (dir) => events(dir).filter((e) => e.kind === 'run' || e.kind === 'lane');

test('a run that pauses while the monitor restarts is reported by the restarted monitor', async () => {
  const dir = project();
  await loop(dir, { runs: [run('running')] });
  assert.deepEqual(changes(dir), []);
  await loop(dir, { runs: [run('paused')] }, T0 + 60000);
  assert.deepEqual(changes(dir).map((e) => [e.kind, e.run, e.state, e.previous]), [['run', 'r1', 'paused', 'running']]);
});

test('a landing that moves on while the monitor restarts is reported by the restarted monitor', async () => {
  const dir = project();
  await loop(dir, { lane: [lane('checking')] });
  await loop(dir, { lane: [lane('landing')] }, T0 + 60000);
  assert.deepEqual(changes(dir).map((e) => [e.kind, e.task, e.state, e.previous]), [['lane', 'DH-1', 'landing', 'checking']]);
});

test('a restart over an unchanged run and lane adds only its started event', async () => {
  const dir = project();
  const read = { runs: [run('running')], lane: [lane('checking')] };
  await loop(dir, read);
  await loop(dir, read, T0 + 60000);
  assert.deepEqual(events(dir).map((e) => [e.kind, e.state]), [['monitor', 'started'], ['monitor', 'started']]);
});

test('a monitor with nothing saved stays silent on its first read', async () => {
  const dir = project();
  fs.mkdirSync(monitorFolder(dir), { recursive: true });
  // monitor.json as an older release writes it, with no reported field.
  fs.writeFileSync(path.join(monitorFolder(dir), 'monitor.json'), JSON.stringify({ pid: 1, startedAt: new Date(T0).toISOString(), lastPollAt: null, release: null, hb: null }));
  await loop(dir, { runs: [run('paused')], lane: [lane('checking')] });
  assert.deepEqual(events(dir).map((e) => [e.kind, e.state]), [['monitor', 'started']]);
});
