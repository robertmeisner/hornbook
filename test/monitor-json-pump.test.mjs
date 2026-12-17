// DH-2339: a coordinator waiting on the event feed hears when any run of the project ends, however the pump was started.
// `hb pump --json` writes no status file, so its pump reads `unavailable` and the runs are read every 5 minutes. The
// loop runs in-process with an injected clock; the first case uses a stand-in run reader, the others the monitor's own
// run reader over a scratch project whose Archon calls a stand-in answers per home (no real Archon, pump or network).
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { engineHome, withArchonHome } from '../src/archon-home.mjs';
import { monitorLoop, readRunsAndLane, readStatusFile } from '../src/pump-monitor.mjs';
import { treeHash, writeJson } from '../src/util.mjs';
import { syncBuiltins } from './runtime-fakes.cjs';
import { TEST_TMP } from './temp-root.mjs';

const MIN = 60000;
const T0 = Date.parse('2026-12-17T09:00:00.000Z');
const LIMITS = { checkSeconds: 3600 };
const BIN = 'fixture-archon';
const SELECTED = '0.19.0', OLD = '0.18.0';
const git = (cwd, ...args) => cp.execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

let n = 0;
function project() {
  const dir = path.join(TEST_TMP, `json${n++}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
const events = (dir) => {
  try { return fs.readFileSync(path.join(dir, '.hornbook/monitor/events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const said = (dir, kind) => events(dir).filter((e) => e.kind === kind);
// One poll a tick, each 5 minutes after the last, so every tick reads the runs; `onTick(tick)` runs before its poll.
const clock = (onTick = () => {}) => {
  let t = T0, tick = 0;
  return { now: () => t, sleep: async () => { t += 5 * MIN; tick += 1; onTick(tick); } };
};
// A pump started with `hb pump --json`: it holds the lock and writes no status file.
const jsonPump = { readStatus: readStatusFile, probe: async () => ({ pid: 4242 }) };
const loop = (dir, io, ticks, onTick) => monitorLoop(dir, { io, ticks, ...clock(onTick), hbCode: () => null, limits: LIMITS, log: () => {} });

test('a run started by a pump that writes no status file is reported when it ends, while the pump stays unavailable', async () => {
  const dir = project();
  let state = 'running';
  const io = { ...jsonPump, readInFlight: () => ({ runs: [{ id: 'r1', workflow: 'hornbook-task', task: 'DH-1', state }], lane: [], unavailable: {} }) };
  await loop(dir, io, 3, (tick) => { if (tick === 2) state = 'completed'; });
  assert.deepEqual(said(dir, 'run').map((e) => [e.run, e.state, e.previous]), [['r1', 'completed', 'running']]);
  assert.deepEqual(said(dir, 'pump'), []);
  assert.match(said(dir, 'monitor')[0].detail, /^unavailable: pump 4242 holds the lock but has no status file/);
});

// The project's runs are in the selected engine's home; an older engine's home the project used before (its earlier
// release pins that engine) answers or fails as `old` says. The stand-in Archon asserts the listing call it answers.
function homes(dir) {
  const release = (id, version) => {
    const folder = path.join(dir, '.hornbook/releases', id);
    writeJson(path.join(folder, 'release.json'), { id, gates: {}, improvement: null, content: treeHash(folder, []), tools: { archon: { version } } });
  };
  release('r1', OLD);
  release('r2', SELECTED);
  writeJson(path.join(dir, '.hornbook/active.json'), { release: 'r2', history: [{ release: 'r1' }] });
  for (const v of [SELECTED, OLD]) fs.mkdirSync(engineHome(v), { recursive: true });
  const origin = fs.realpathSync(dir);
  const row = (id, status) => ({ id, workflow_name: 'hornbook-task', status, user_message: 'Backlog task DH-1', metadata: { workflow_source: { origin } } });
  const answers = { [engineHome(SELECTED)]: [row('r1', 'running')], [engineHome(OLD)]: [row('old-1', 'completed')] };
  const failing = new Set();
  return {
    set: (v, runs) => { answers[engineHome(v)] = runs; },
    fail: (v, on = true) => { if (on) failing.add(engineHome(v)); else failing.delete(engineHome(v)); },
    row,
    answer(args, home) {
      assert.deepEqual(args, ['workflow', 'runs', '--limit', '1000', '--json']);
      if (failing.has(home) || !answers[home]) return null;
      return { runs: answers[home], total: answers[home].length };
    },
  };
}
// Runs fn with every Archon call answered by the fixture's stand-in, as a monitor bound to that binary.
async function withStandIn(fixture, fn) {
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(bin, args, options) {
    if (bin !== BIN) return original.call(this, bin, args, options);
    const answer = fixture.answer(args, options.env.ARCHON_HOME);
    if (!answer) return { status: 1, stdout: '', stderr: '' };
    fs.writeSync(options.stdio[1], JSON.stringify(answer));
    return { status: 0 };
  };
  syncBuiltins();
  try { return await withArchonHome({ bin: BIN }, fn); } finally {
    cp.spawnSync = original;
    syncBuiltins();
  }
}
const ownReader = { ...jsonPump, readInFlight: (p) => readRunsAndLane(p) };

test('a run that ends while an older engine home the project used cannot be listed is still reported', async () => {
  const dir = project();
  const f = homes(dir);
  f.fail(OLD);
  await withStandIn(f, () => loop(dir, ownReader, 3, (tick) => { if (tick === 2) f.set(SELECTED, [f.row('r1', 'completed')]); }));
  assert.deepEqual(said(dir, 'run').map((e) => [e.run, e.state, e.previous]), [['r1', 'completed', 'running']]);
  // The failing home is said once, by its engine, and never by its folder.
  const failing = said(dir, 'unavailable');
  assert.equal(failing.length, 1, JSON.stringify(failing));
  assert.match(failing[0].detail, /^runs: Archon runs: engine 0\.18\.0: /);
  assert.doesNotMatch(failing[0].detail, new RegExp(TEST_TMP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a home that answers again reports only what changed in it, not every run it holds', async () => {
  const dir = project();
  const f = homes(dir);
  // The home fails from the first read, so the monitor never saw its runs, and answers again at the third read.
  f.fail(OLD);
  await withStandIn(f, () => loop(dir, ownReader, 4, (tick) => {
    if (tick === 2) f.fail(OLD, false);
    if (tick === 3) f.set(OLD, [f.row('old-1', 'completed'), f.row('old-2', 'running')]);
  }));
  assert.deepEqual(said(dir, 'run').map((e) => [e.run, e.state, e.previous]), [['old-2', 'running', null]]);
  assert.deepEqual(said(dir, 'unavailable').map((e) => e.state), ['failing', 'recovered']);
});

test('runs of a home that stops answering keep their last state, so its recovery reports only real changes', async () => {
  const dir = project();
  const f = homes(dir);
  f.set(OLD, [f.row('old-1', 'running')]);
  await withStandIn(f, () => loop(dir, ownReader, 4, (tick) => {
    if (tick === 1) f.fail(OLD);
    if (tick === 2) f.set(OLD, [f.row('old-1', 'completed')]);
    if (tick === 3) f.fail(OLD, false);
  }));
  assert.deepEqual(said(dir, 'run').map((e) => [e.run, e.state, e.previous]), [['old-1', 'completed', 'running']]);
  const json = JSON.parse(fs.readFileSync(path.join(dir, '.hornbook/monitor/monitor.json'), 'utf8'));
  assert.deepEqual(json.reported.runs, { r1: 'running', 'old-1': 'completed' });
});
