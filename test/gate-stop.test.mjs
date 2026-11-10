// DH-154: a stop of the gate ends its running check and what the check started, on Windows and Linux. DH-174: each started
// process records its own pid and start time, and a cleanup ends it only by that record. The check is a small script
// written into a temporary repository; each case ends what it started in its own cleanup, each recorded target separately.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { endRecordedPid } from './started-pid.mjs';
import { gateRepo } from './jev-helpers.mjs';

const WINDOWS = process.platform === 'win32';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/harness/.shared';
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
// A started process records its own pid and start time in its pid file, which is what lets a cleanup end it by number.
const HOLD = `import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => require('fs').writeFileSync(process.argv[1], JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }))); setTimeout(() => {}, 120000);`;
// The check records its own pid and start time in <file>.check and, by mode, starts a grandchild that records itself in
// <file>.grandchild: tree (the grandchild is in the check's group), resist (the check ignores SIGTERM) or orphan (the check
// exits at once, and its grandchild ignores SIGTERM and keeps the output open, so the gate waits for it).
const CHECK = `import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { startTimeOf } from ${JSON.stringify(HELPER)};
const [mode, file] = process.argv.slice(2);
const hold = ${JSON.stringify(HOLD)};
fs.writeFileSync(file + '.check', JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }));
// The shell that started the check, when the gate ran it through one: the check's own process on Linux.
fs.writeFileSync(file + '.parent', String(process.ppid));
if (mode === 'resist') process.on('SIGTERM', () => {});
if (mode === 'tree') spawn(process.execPath, ['-e', hold, file + '.grandchild'], { stdio: 'ignore', windowsHide: true });
if (mode === 'orphan') {
  spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); " + hold, file + '.grandchild'], { stdio: 'inherit', windowsHide: true }).unref();
  const ready = setInterval(() => { if (fs.existsSync(file + '.grandchild')) { clearInterval(ready); process.exit(0); } }, 10);
}
if (mode !== 'orphan') setTimeout(() => {}, 120000);
`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Polls for a condition a started process reaches on its own; the limit only turns a missing event into a failure.
async function until(check, what, ms = 15000) {
  const end = performance.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
// The record a started process wrote about itself; the file is written in one call, so a partial read is not yet a record.
const recordOf = (file) => until(() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }, `the record in ${path.basename(file)}`);
// An unrelated numeric pid file, parsed as the number its writer wrote.
const pidOf = (file) => until(() => { const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : ''; return /^\d+$/.test(text) ? Number(text) : null; }, `the pid in ${path.basename(file)}`);
const gone = (pid) => until(() => !alive(pid), `process ${pid} to end`);
const exited = (child) => child.exitCode !== null || child.signalCode !== null ? Promise.resolve({ code: child.exitCode, signal: child.signalCode }) : new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));

// A temporary repository with the check as its only configured check, and an output folder for the gate.
function fixture(mode, name) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `gate-stop-${name}-`));
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
  fs.mkdirSync(out);
  const check = path.join(dir, 'check.mjs');
  fs.writeFileSync(check, CHECK);
  const file = path.join(dir, 'pid');
  const command = `"${process.execPath}" "${check}" ${mode} "${file}"`;
  fs.writeFileSync(path.join(repo, SHARED, 'checks.json'), JSON.stringify({ test: command }));
  return { repo, out, file, results: path.join(out, 'checks.json') };
}
const startGate = (f, { detached = !WINDOWS, cmd = process.execPath, args = [GATE, 'checks', f.out] } = {}) =>
  spawn(cmd, args, { cwd: f.repo, stdio: ['pipe', 'ignore', 'ignore'], detached, windowsHide: true });

describe('a stop of the gate ends its check', () => {
  test('a stop of the gate group, as hb sends it, leaves neither the running check nor the grandchild it started', async (t) => {
    const f = fixture('tree', 'a');
    const gate = startGate(f);
    t.after(() => endTree(gate));
    const check = await recordOf(`${f.file}.check`);
    t.after(() => endRecordedPid(check.pid, check.startTime));
    const grandchild = await recordOf(`${f.file}.grandchild`);
    t.after(() => endRecordedPid(grandchild.pid, grandchild.startTime));
    await endTree(gate);
    await gone(check.pid);
    await gone(grandchild.pid);
    assert.ok(!fs.existsSync(f.results), 'a stopped gate records no results');
  });

  test('on Linux, a check that ignores SIGTERM is gone by the end of the grace', { skip: WINDOWS && 'Linux only: Windows cannot ignore TerminateProcess' }, async (t) => {
    const f = fixture('resist', 'b');
    const gate = startGate(f);
    t.after(() => endTree(gate));
    const check = await recordOf(`${f.file}.check`);
    t.after(() => endRecordedPid(check.pid, check.startTime));
    const began = performance.now();
    await endTree(gate);
    assert.ok(performance.now() - began < 10000, 'the stop ends in its grace, not after a hang');
    await gone(check.pid);
    assert.ok(!fs.existsSync(f.results));
  });

  test('on Linux, a grandchild that ignores SIGTERM and outlives its check is ended by the group', { skip: WINDOWS && 'Linux only: the group is the reach; Windows ends the tree by its parent links' }, async (t) => {
    const f = fixture('orphan', 'c');
    const gate = startGate(f);
    t.after(() => endTree(gate));
    const grandchild = await recordOf(`${f.file}.grandchild`);
    t.after(() => endRecordedPid(grandchild.pid, grandchild.startTime));
    assert.ok(alive(grandchild.pid), 'the grandchild outlives its check');
    await endTree(gate);
    await gone(grandchild.pid);
  });

  test('a gate stopped by its own signal exits with 128 plus the signal number and ends its check', async (t) => {
    const f = fixture('tree', 'd');
    // Windows cannot send a catchable signal to a child, so the wrapper emits it when the test writes to its stdin.
    const wrapper = path.join(f.repo, '..', 'wrapper.mjs');
    fs.writeFileSync(wrapper, `import { pathToFileURL } from 'node:url';
const [gate, ...rest] = process.argv.slice(2);
process.argv = [process.argv[0], gate, ...rest];
process.stdin.once('data', () => process.emit('SIGTERM'));
await import(pathToFileURL(gate));
`);
    const gate = WINDOWS
      ? startGate(f, { detached: false, cmd: process.execPath, args: [wrapper, GATE, 'checks', f.out] })
      : startGate(f, { detached: false });
    t.after(() => endTree(gate));
    const check = await recordOf(`${f.file}.check`);
    t.after(() => endRecordedPid(check.pid, check.startTime));
    const parent = await pidOf(`${f.file}.parent`);
    const grandchild = await recordOf(`${f.file}.grandchild`);
    t.after(() => endRecordedPid(grandchild.pid, grandchild.startTime));
    const done = exited(gate);
    if (WINDOWS) gate.stdin.end('stop\n');
    else process.kill(gate.pid, 'SIGTERM');
    const { code, signal } = await done;
    assert.equal(signal, null);
    assert.equal(code, 128 + os.constants.signals.SIGTERM);
    // Windows ends the check's whole tree. Linux ends the check's own process, the shell the gate started; the check
    // and the grandchild share the run's group, which only a stop of that group reaches (Excluded in DH-154).
    if (WINDOWS) { await gone(check.pid); await gone(grandchild.pid); } else await gone(parent);
    assert.ok(!fs.existsSync(f.results), 'a stopped gate records no results');
  });
});

describe('a stop of the gate ends the Jev launcher it waits for', () => {
  test('the launcher that ignores SIGTERM is gone, the gate exits with 128 plus the signal number on Linux, and records no route', async (t) => {
    // The gate runs jev-adjudicate with a launcher that ignores SIGTERM and waits; the launcher is not in the gate's group
    // on Linux, so only the gate's stop handler reaches it.
    const g = gateRepo('task');
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'gate-jev-'));
    const launcher = path.join(dir, 'launcher.mjs');
    const pidfile = path.join(dir, 'launcher.pid');
    fs.writeFileSync(launcher, `import fs from 'node:fs';
import { startTimeOf } from ${JSON.stringify(HELPER)};
process.on('SIGTERM', () => {});
fs.writeFileSync(${JSON.stringify(pidfile)}, JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }));
setTimeout(() => {}, 120000);
`);
    const gate = spawn(process.execPath, [GATE, 'jev-adjudicate', g.dir], { cwd: g.root, env: { ...process.env, HB_JEV_LAUNCHER: launcher }, stdio: 'ignore', detached: !WINDOWS, windowsHide: true });
    t.after(() => endTree(gate));
    const done = exited(gate);
    const launched = await recordOf(pidfile);
    t.after(() => endRecordedPid(launched.pid, launched.startTime));
    await endTree(gate);
    const { code, signal } = await done;
    await gone(launched.pid);
    if (!WINDOWS) {
      assert.equal(signal, null);
      assert.equal(code, 128 + os.constants.signals.SIGTERM);
    }
    assert.ok(!fs.existsSync(path.join(g.dir, 'jev/route.json')), 'a stopped gate records no route');
  });
});

test('with no stop, the gate waits for its check and writes the result', async () => {
  const f = fixture('none', 'e');
  fs.writeFileSync(path.join(f.repo, SHARED, 'checks.json'), JSON.stringify({ test: `"${process.execPath}" -e "process.exit(0)"` }));
  const gate = startGate(f, { detached: false });
  const { code } = await exited(gate);
  assert.equal(code, 0);
  const [r] = JSON.parse(fs.readFileSync(f.results, 'utf8'));
  assert.equal(r.exitCode, 0);
});
