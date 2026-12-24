// DH-1546: hb lane check records the attempt it runs, so hb lane status, the lane stage and hb report tell a live check
// from one whose process died. Cases 1 to 3 run laneCheck in a child Node process whose check waits at a barrier file;
// cases 4 and 5 read fixture lane states, with a sleeper child for a live pid. No clock and no sleep: the test waits on
// the barrier files and on process exit, and kills every process it started.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { fixture } from './lane-fixture.mjs';
import { lanePrep, laneStatus, laneWaiting } from '../src/lane.mjs';
import { report } from '../src/report.mjs';
import { processStart } from '../src/retrospect.mjs';
import { statePath } from '../src/names.mjs';

import { hb, fixture as integrateFixture, useArchon } from './integrate-helpers.mjs';
import { acquireHeavyCheckSync, ADMITTED_ENV, CUSTODY_ENV, lockDirectory } from '../components/backlog/lib/heavy-checks.mjs';

// Only the isolated CLI fixture takes a slot.
process.env.HB_HEAVY_CHECKS = '0';
const skip = process.platform === 'win32';
const LANE = pathToFileURL(fileURLToPath(new URL('../src/lane.mjs', import.meta.url))).href;
// The check: it writes `started` with its pid and process group, then exits 0 once `release` exists.
const BARRIER = `const fs = require('fs'), path = require('path');
const dir = path.join(process.env.LANE_BARRIER, process.argv[1] === 'setup' ? 'setup' : ''), release = path.join(dir, 'release');
let pgid = null;
try { const s = fs.readFileSync('/proc/self/stat', 'utf8'); pgid = Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[2]); } catch {}
fs.writeFileSync(path.join(dir, 'started.tmp'), JSON.stringify({ pid: process.pid, pgid }));
fs.renameSync(path.join(dir, 'started.tmp'), path.join(dir, 'started'));
const look = () => { if (fs.existsSync(release)) process.exit(0); };
fs.watch(dir, look);
setInterval(look, 250); // Watches can miss a change.
look();
`;

const started = [];
const ended = (child) => child.exitCode !== null || child.signalCode !== null;
const kill = (pid) => { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } };
// The barrier check and the supervisor that leads its group outlive a killed lane check; they go with the group.
const killBarrier = (b) => { if (b?.pgid > 1) kill(-b.pgid); if (b?.pid) kill(b.pid); };
after(async () => {
  for (const s of started) {
    if (!s.settled) killBarrier(s.barrier);
    if (ended(s.child)) continue;
    const exited = new Promise((resolve) => s.child.once('exit', resolve));
    kill(s.child.pid);
    await exited;
  }
});

// A prepared two-task lane whose one check is the barrier, and laneCheck started on it in a child process.
function startCheck(cli = false) {
  const p = cli ? integrateFixture({
    checkSetup: [process.execPath, '-e', "require(process.env.BARRIER_SCRIPT)", 'setup'],
    hostCheck: 'node -e "require(process.env.BARRIER_SCRIPT)"',
  }) : fixture();
  const prep = lanePrep(p.project, cli ? ['DH-1'] : ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const dir = path.join(p.root, 'barrier');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(p.root, 'barrier.cjs'), BARRIER);
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  if (!cli) fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ test: `"${process.execPath}" "${path.join(p.root, 'barrier.cjs')}"` }));
  const code = `import { laneCheck } from ${JSON.stringify(LANE)};
const r = laneCheck(process.env.LANE_PROJECT);
console.log(r.lines.join('\\n'));
process.exit(r.ok ? 0 : 1);`;
  if (cli) useArchon(p);
  const env = { ...process.env, LANE_PROJECT: p.project, LANE_BARRIER: dir };
  const setup = path.join(dir, 'setup');
  let slot;
  if (cli) {
    fs.mkdirSync(setup);
    env.BARRIER_SCRIPT = path.join(p.root, 'barrier.cjs');
    Object.assign(env, { HB_HEAVY_CHECKS: '1', HB_TEST_PROC_ROOT: path.join(p.root, 'empty-proc') });
    fs.mkdirSync(env.HB_TEST_PROC_ROOT);
    env[ADMITTED_ENV] = undefined;
    env[CUSTODY_ENV] = undefined;
    slot = acquireHeavyCheckSync({ project: p.project, run: 'holder', env, log: () => {} });
  }
  const args = cli ? [path.resolve('bin/hb.mjs'), 'lane', 'check', '--project', p.project] : ['--input-type=module', '-e', code];
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exit = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal, output })));
  const s = { p, dir, child, exit, setup, slot, env, barrier: null, settled: false };
  started.push(s);
  return s;
}

// Resolves with the barrier's { pid, pgid } once it has started; a lane check that ends first fails the wait.
function atBarrier(s, dir = s.dir, waiting = false) {
  const file = path.join(dir, 'started');
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); clearInterval(recheck); w.close(); fn(v); } };
    const check = () => {
      if (waiting) {
        if (fs.readdirSync(dir).some(f => f.startsWith('wait-'))) finish(resolve);
      } else if (fs.existsSync(file)) finish(resolve, (s.barrier = JSON.parse(fs.readFileSync(file, 'utf8'))));
    };
    const w = fs.watch(dir, check);
    const recheck = setInterval(check, 250); // Watches can miss a change.
    const timer = setTimeout(() => finish(reject, new Error('Timed out waiting for ' + (waiting ? 'slot waiter' : 'barrier'))), 30000);
    check();
    s.exit.then((e) => finish(reject, new Error(`the lane check ended before its check started: ${JSON.stringify(e)}`)));
  });
}
const stateOf = (project) => JSON.parse(fs.readFileSync(statePath(project, 'integration/lane/current.json'), 'utf8'));

let live;
test('a live check on the lane head shows checking', { skip }, async () => {
  live = startCheck();
  await atBarrier(live);
  const s = laneStatus(live.p.project);
  assert.equal(s.checks, 'checking', s.lines.join('\n'));
  assert.deepEqual({ head: s.checking.head, pid: s.checking.pid }, { head: s.head, pid: live.child.pid });
  assert.match(s.next, new RegExp(`\\bpid ${live.child.pid}\\b`));
  assert.doesNotMatch(s.next, /^hb lane check/);
  assert.ok(s.next.includes('hb watch --as <you>'), s.next);
  assert.deepEqual(laneWaiting(live.p.project).lane, { id: s.lane, stage: 'checking', since: s.checking.at, next: s.next });
});

test('the pass is recorded after the barrier', { skip }, async () => {
  assert.ok(live?.barrier, 'the first case left its check at the barrier');
  fs.writeFileSync(path.join(live.dir, 'release'), '');
  const e = await live.exit;
  live.settled = true;
  assert.equal(e.code, 0, e.output);
  const s = laneStatus(live.p.project);
  assert.deepEqual([s.checks, s.next, s.checking], ['passed', 'hb lane land --as <coordinator>', null]);
  assert.equal('checking' in stateOf(live.p.project), false);
});

test('an owner that exited without a result shows a retry', { skip }, async () => {
  const run = startCheck();
  await atBarrier(run);
  const pid = run.child.pid;
  run.child.kill('SIGKILL');
  assert.equal((await run.exit).signal, 'SIGKILL');
  killBarrier(run.barrier);
  run.settled = true;
  const s = laneStatus(run.p.project);
  assert.equal(s.checks, 'interrupted', s.lines.join('\n'));
  assert.match(s.next, /^hb lane check\b/);
  assert.match(s.next, new RegExp(`\\bpid ${pid}\\b`));
  assert.equal(s.checking.pid, pid);
  const w = laneWaiting(run.p.project).lane;
  assert.deepEqual([w.stage, w.since, w.next], ['check interrupted', s.checking.at, s.next]);
});

// Fixture lane states, as in test/lane-waiting.test.mjs: one step whose merge is the lane head.
const T0 = '2026-12-01T08:00:00.000Z', T1 = '2026-12-01T09:00:00.000Z';
const STEP = { task: 'DH-1', base: 'a'.repeat(40), reviewedHead: 'b'.repeat(40), merge: 'c'.repeat(40), how: 'merge', samePatch: true, files: [] };
let n = 0;
function laneProject(lane) {
  const dir = path.join(TEST_TMP, `state-${n++}`);
  const file = statePath(dir, 'integration/lane/current.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ v: 1, id: 'lane-1', integration: 'main', remote: 'origin', base: STEP.base, worktree: path.join(dir, 'wt'), steps: [STEP], conflicts: [], result: null, pushed: null, at: T0, ...lane }));
  return dir;
}
// A live pid for the case, ended and awaited when the case ends.
async function withSleeper(fn) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore', windowsHide: true });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    return await fn(child.pid);
  } finally {
    kill(child.pid);
    await exited;
  }
}

test('an unrelated process or a stale head never shows checking', { skip }, () => withSleeper((pid) => {
  const identity = processStart(pid);
  assert.ok(identity, 'the sleeper has a readable identity');
  const record = { head: STEP.merge, pid, identity, at: T1 };
  // The same pid with its own identity is live; another identity is a reused pid, so the attempt is interrupted.
  assert.equal(laneStatus(laneProject({ checking: record })).checks, 'checking');
  const reused = laneStatus(laneProject({ checking: { ...record, identity: `${identity}1` } }));
  assert.equal(reused.checks, 'interrupted');
  assert.match(reused.next, /^hb lane check\b/);
  // A record for a head that is no step merge of the lane is ignored.
  const stale = laneStatus(laneProject({ checking: { ...record, head: 'd'.repeat(40) } }));
  assert.deepEqual([stale.checks, stale.next, stale.checking], ['not run on this head', 'hb lane check', null]);
}));

test('report lists a live lane check under Running', { skip }, () => withSleeper(async (pid) => {
  const dir = laneProject({ checking: { head: STEP.merge, pid, identity: processStart(pid), at: T0 } });
  const { DEEPSEEK_API_KEY: _, ...env } = process.env; // DH-1811: a key in the shell must not reach the stubbed balance read
  const data = await report(dir, { now: T1, since: T0, env, runs: async () => ({ runs: [] }), balance: async () => null, ui: async () => null });
  assert.deepEqual(data.running.filter((i) => i.id === 'lane-1').map((i) => [i.outcome, i.result.split(';')[0]]), [['Lane check', 'checking, 1h 00m']]);
  assert.deepEqual(data.needsYou.filter((i) => /^Lane/.test(i.outcome)), []);
}));

test('CLI separates setup, slot wait and execution on one attempt', { skip }, async (t) => {
  const run = startCheck(true);
  const snapshot = () => {
    const call = (...args) => {
      const r = hb(run.p, ['lane', 'status', ...args], run.env);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return r.stdout;
    };
    return { text: call(), state: JSON.parse(call('--json')) };
  };
  let setup, queued;
  try {
    await atBarrier(run, run.setup);
    setup = snapshot();
    fs.writeFileSync(path.join(run.setup, 'release'), '');
    await atBarrier(run, lockDirectory(run.env), true);
    queued = snapshot();
  } finally { run.slot.releaseSync(); }
  await atBarrier(run);
  const running = snapshot();
  fs.writeFileSync(path.join(run.dir, 'release'), '');
  const exit = await run.exit;
  run.settled = true;
  assert.equal(exit.code, 0, exit.output);
  const passed = snapshot();
  for (const [sample, phase] of [[setup, 'setup'], [queued, 'queued'], [running, 'running'], [passed, 'passed']]) {
    assert.equal(sample.state.checks, sample === passed ? 'passed' : 'checking');
    if (sample !== passed) assert.deepEqual(sample.state.checking, setup.state.checking);
    assert.equal(sample.state.progress?.phase, phase);
    assert.ok(sample.text.includes('check phase: ' + phase));
    t.diagnostic(sample.text.split('\n').find(line => line.startsWith('check phase:')) + ' / JSON ' + JSON.stringify(sample.state.progress));
  }
  assert.ok(queued.state.progress.queueMs > 0);
  assert.equal(queued.state.progress.executionMs, null);
  assert.ok(running.state.progress.executionMs > 0);
  assert.equal(running.state.progress.queueMs, passed.state.progress.queueMs);
});
