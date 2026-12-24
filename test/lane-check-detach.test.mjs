import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preloadEnv } from './runtime-fakes.cjs';
import { COORD, fixture, hb, originMain, ROOT, useArchon } from './integrate-helpers.mjs';
import { git } from './backlog-helpers.mjs';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { startLaneCheck } from '../src/lane-check-detach.mjs';
import { importHost } from '../src/host.mjs';
import { treeHash, walk } from '../src/util.mjs';

process.env.HB_HEAVY_CHECKS = '0';
// This file's own waits keep the real timers while a case mocks the product's.
const { setTimeout, clearTimeout } = globalThis;
// A held program outlasts the waits it spans: a launch (120 s) and an event (60 s).
const HELD_MS = 240000;
const args = ['lane', 'check', '--detach', '--json'];
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function prepare() {
  const p = fixture({ hostCheck: 'node -e "require(process.env.BARRIER_SCRIPT)"' });
  useArchon(p);
  for (const dir of [p.project, p.remote]) git(dir, 'config', 'gc.auto', '0');
  const prep = lanePrep(p.project, ['DH-1']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  p.state = path.join(p.project, '.harness/integration/lane/current.json');
  p.lock = path.join(p.project, '.harness/integration/locks/lane.lock');
  p.count = path.join(p.root, 'count');
  p.release = path.join(p.root, 'release');
  process.env.BARRIER_SCRIPT = path.join(p.root, 'barrier.cjs');
  fs.writeFileSync(process.env.BARRIER_SCRIPT, `
    const fs = require('fs'), path = require('path');
    fs.appendFileSync(path.join(__dirname, 'count'), 'x');
    const finish = () => {
      if (fs.existsSync(path.join(__dirname, 'release'))) process.exit(process.env.FAKE_CHECK_FAIL ? 4 : 0);
    };
    fs.watch(__dirname, finish);
    setInterval(finish, 250); // Watches can miss a change.
    setTimeout(() => process.exit(9), ${HELD_MS});
    finish();
  `);
  return p;
}

function wait(file, present, ms = 60000) {
  return new Promise((resolve, reject) => {
    const done = () => { watcher.close(); clearInterval(recheck); clearTimeout(timer); };
    const check = () => { if (fs.existsSync(file) === present) { done(); resolve(); } };
    const watcher = fs.watch(path.dirname(file), check);
    const recheck = setInterval(check, 250); // Watches can miss a change.
    const timer = setTimeout(() => { done(); reject(new Error('waiting for ' + file + ' present=' + present)); }, ms);
    check();
  });
}

function launch(p, env = {}, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', p.project],
      { timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

function json(t, r) {
  assert.equal(r.status, 0, JSON.stringify(r));
  let result;
  try { result = JSON.parse(r.stdout); } catch { assert.fail(JSON.stringify(r)); }
  const { started, reused, lane, head, pid, checks, next } = result;
  t.diagnostic(JSON.stringify({ started, reused, lane, head, pid, checks: typeof checks === 'string' ? checks : undefined, next }));
  return result;
}

const status = (t, p) => json(t, hb(p, ['lane', 'status', '--json']));

test('disconnect and custody: racing launchers close before one check finishes, then reuse the pass', async t => {
  const p = prepare(), before = originMain(p), head = read(p.state).steps[0].merge;
  const results = await Promise.all([launch(p), launch(p)]);
  try {
    const start = json(t, results.find(r => r.status === 0) ?? results[0]);
    assert.equal(start.started, true);
    assert.equal(start.head, head);
    assert.match(results.find(r => r.status === 1)?.stderr ?? '', /held|checking|running/);
    await wait(p.count, true);
    assert.equal(read(p.state).checking.pid, start.pid);
  } finally {
    fs.writeFileSync(p.release, '');
    await wait(p.lock, false);
  }
  const end = status(t, p);
  assert.equal(end.checks, 'passed');
  assert.equal(end.head, head);
  const reuse = json(t, await launch(p));
  assert.equal(reuse.reused, true);
  assert.ok(!reuse.started);
  assert.equal(fs.readFileSync(p.count, 'utf8'), 'x');
  assert.equal(originMain(p), before);
});

test('the command the start names ends when the check does', async t => {
  const p = prepare(), calls = path.join(process.env.FAKE_ARCHON_STATE, 'argv.jsonl');
  // Each read of the watch asks the stand-in Archon for its runs once, so the second asks after the first has ended.
  const reads = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(l => l.startsWith('["runs"')).length : 0);
  let ended, out = '', early = null;
  try {
    const start = json(t, await launch(p));
    const command = start.lines.join('\n').match(/hb (watch --as <you>)/)?.[1];
    assert.ok(command, 'the start names no hb watch --as <you>: ' + start.lines.join('\n'));
    await wait(p.count, true);
    const before = reads();
    const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...command.replace('<you>', COORD).split(' '), '--every', '1', '--project', p.project],
      { timeout: 120000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { out += chunk; });
    ended = new Promise(resolve => child.once('close', code => { early ??= code; resolve(code); }));
    for (const end = performance.now() + 60000; reads() < before + 2 && early === null && performance.now() < end;) await new Promise(done => setTimeout(done, 50));
    assert.ok(reads() >= before + 2, 'the watch read no second time: ' + out);
    assert.equal(early, null, out);
  } finally {
    fs.writeFileSync(p.release, '');
    await wait(p.lock, false);
  }
  assert.equal(await ended, 0, out);
  assert.match(out, /checks passed/);
});

// Holds the background process before it runs, until the resume file exists or its launcher has gone.
function held(p) {
  const gate = path.join(p.root, 'gate.mjs');
  fs.writeFileSync(gate, `
    import fs from 'node:fs';
    import path from 'node:path';
    ${wait}
    if (process.argv[1]?.endsWith('lane-check-detach.mjs')) {
      const gone = () => { fs.writeFileSync(import.meta.filename + '.gone', ''); process.exit(); };
      process.once('disconnect', gone);
      fs.writeFileSync(import.meta.filename + '.ready', '');
      await wait(import.meta.filename + '.resume', true, ${HELD_MS});
      process.off('disconnect', gone);
    }
  `);
  return { ready: gate + '.ready', resume: gate + '.resume', gone: gate + '.gone', NODE_OPTIONS: preloadEnv(gate, process.env).NODE_OPTIONS };
}

test('slow start: a check held for a minute is reported as started, and after five minutes the outcome is unknown', async t => {
  const p = prepare(), options = process.env.NODE_OPTIONS;
  fs.writeFileSync(p.release, '');
  const { ready, resume, gone, NODE_OPTIONS } = held(p);
  process.env.NODE_OPTIONS = NODE_OPTIONS;
  t.after(() => { process.env.NODE_OPTIONS = options; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = startLaneCheck(p.project);
  await wait(ready, true);
  t.mock.timers.tick(300000);
  await assert.rejects(late, /lane check startup timed out, outcome unknown\. Check hb lane status/);
  await wait(gone, true);
  const slow = startLaneCheck(p.project);
  t.mock.timers.tick(60000);
  fs.writeFileSync(resume, '');
  assert.equal((await slow).started, true);
  await wait(p.lock, false);
  assert.equal(status(t, p).checks, 'passed');
});

test('failure and custody: only a fresh request can retry after a competing check fails', async t => {
  const p = prepare();
  fs.writeFileSync(p.release, '');
  const { ready, resume, NODE_OPTIONS } = held(p);
  // This launcher waits for the held process, so its limit lies above that one's.
  const delayed = launch(p, { NODE_OPTIONS }, HELD_MS + 120000);
  let late;
  try {
    await wait(ready, true);
    assert.equal(json(t, await launch(p, { FAKE_CHECK_FAIL: '1' })).started, true);
    await wait(p.lock, false);
  } finally {
    fs.writeFileSync(resume, '');
    late = await delayed;
    await wait(p.lock, false);
  }
  assert.equal(late.status, 1, JSON.stringify(late));
  assert.match(late.stderr, /check changed/);
  assert.equal(fs.readFileSync(p.count, 'utf8'), 'x');
  const end = status(t, p);
  assert.equal(end.checks, 'failed');
  assert.match(end.next, /hb lane check/);
  assert.equal(json(t, await launch(p)).started, true);
  await wait(p.lock, false);
  assert.equal(fs.readFileSync(p.count, 'utf8'), 'xx');
  assert.equal(read(p.state).result.records[0].exitCode, 0);
});

// Change only the worker process, before it takes the lock.
function worker(p, code) {
  const file = path.join(p.root, process.platform === 'win32' ? 'worker fake.cjs' : 'worker \\fake.cjs');
  fs.writeFileSync(file, `if (process.argv[1]?.endsWith('lane-check-detach.mjs')) {
    const fs = require('fs'), file = process.env.LANE_STATE;
    ${code}
  }`);
  return { NODE_OPTIONS: preloadEnv(file, process.env).NODE_OPTIONS, LANE_STATE: p.state };
}

test('startup and custody: worker exit and replacement head refuse without a start', async t => {
  const p = prepare();
  fs.writeFileSync(p.release, '');
  const failed = await launch(p, worker(p, 'process.exit(7)'));
  assert.equal(failed.status, 1, JSON.stringify(failed));
  assert.match(failed.stderr, /hb lane status/);
  assert.equal(failed.stdout, '');
  t.diagnostic(failed.stderr);
  const stale = await launch(p, worker(p, `
    const lane = JSON.parse(fs.readFileSync(file));
    lane.steps[0].merge = lane.base;
    fs.writeFileSync(file, JSON.stringify(lane));
  `));
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /lane changed/);
  assert.ok(!read(p.state).checking && !fs.existsSync(p.count));
});

test('recovery: worktree creation error after acknowledgement hides the ineligible pass', async t => {
  const p = prepare();
  fs.writeFileSync(p.release, '');
  assert.ok(laneCheck(p.project).ok);
  const lane = read(p.state);
  lane.result.release = 'previous';
  fs.writeFileSync(p.state, JSON.stringify(lane));
  const start = json(t, await launch(p, worker(p, `
    const mkdir = fs.mkdtempSync;
    fs.mkdtempSync = (prefix, ...args) => {
      if (prefix.endsWith('hb-lane-check-')) throw new Error('worktree directory unavailable');
      return mkdir(prefix, ...args);
    };
  `)));
  assert.equal(start.started, true);
  await wait(p.lock, false);
  const end = status(t, p);
  assert.equal(end.checks, 'interrupted');
  assert.match(end.next, /hb lane check/);
  assert.equal(fs.readFileSync(p.count, 'utf8'), 'x');
});

test('startup: refuse an older active host before it can silently run in foreground', async () => {
  const p = prepare(), dir = path.join(p.root, 'old');
  for (const sub of ['bin', 'src', 'components/backlog/lib', 'package.json']) {
    fs.cpSync(path.join(ROOT, sub), path.join(dir, sub), { recursive: true, filter: f => !f.endsWith('lane-check-detach.mjs') });
  }
  fs.writeFileSync(path.join(dir, 'bin/hb.mjs'), `
    if (process.argv[2] !== 'lane' || process.argv[3] !== 'check' || !process.argv.includes('--detach')) process.exit(2);
    import fs from 'node:fs';
    fs.writeFileSync(process.env.MARKER, 'foreground');
  `);
  const builder = { hostFingerprint: treeHash(dir, walk(dir)) };
  importHost(dir, builder);
  const active = path.join(p.project, '.harness/active.json');
  fs.writeFileSync(active, JSON.stringify({ ...read(active), builder }));
  git(p.project, 'commit', '-qm', 'older host', '--', '.harness/active.json');
  const r = await launch(p, { MARKER: p.count });
  assert.equal(r.status, 1, JSON.stringify(r));
  assert.match(r.stderr, /activate.*hb upgrade/);
  assert.ok(!fs.existsSync(p.count));
});
