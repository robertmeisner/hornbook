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
import { lockDirectory, processStart, slotName } from '../components/workflows/.shared/heavy-checks.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { endRecordedPid } from './started-pid.mjs';
import { gateRepo } from './jev-helpers.mjs';

const WINDOWS = process.platform === 'win32';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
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
  const ready = setInterval(() => { if (fs.existsSync(file + '.grandchild')) { clearInterval(ready); fs.writeFileSync(file + '.end', String(process.hrtime.bigint())); process.exit(0); } }, 10);
}
if (mode !== 'orphan') setTimeout(() => {}, 120000);
`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Polls for a condition a started process reaches on its own; the limit only turns a missing event into a failure.
async function until(check, what, ms = 60000) {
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
  return { repo, out, file, env: gateEnv(dir), results: path.join(out, 'checks.json') };
}
const gateEnv = dir => ({ ...process.env, HB_HOME: path.join(dir, 'home'), HB_HEAVY_CHECKS: '1' });
const startGate = (f, { detached = !WINDOWS, env, cmd = process.execPath, args = [GATE, 'checks', f.out] } = {}) =>
  spawn(cmd, args, { cwd: f.repo, env: { ...f.env, ...env }, stdio: ['pipe', 'ignore', 'ignore'], detached, windowsHide: true });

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
    assert.ok(performance.now() - began < 60000, 'the stop ends in its grace, not after a hang');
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

  for (const mode of ['tree', 'orphan']) test(`a killed gate cannot leave its check group running (${mode})`, { skip: WINDOWS && 'Linux fixture' }, async (t) => {
    const f = fixture(mode, `gate-killed-${mode}`);
    const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', detached: true, windowsHide: true });
    t.after(() => endTree(unrelated, { graceMs: 0 }));
    const gate = startGate(f);
    const done = exited(gate);
    t.after(() => endTree(gate));
    const checkRecord = await recordOf(`${f.file}.check`);
    t.after(() => endRecordedPid(checkRecord.pid, checkRecord.startTime, { graceMs: 0 }));
    const grandchildRecord = await recordOf(`${f.file}.grandchild`);
    t.after(() => endRecordedPid(grandchildRecord.pid, grandchildRecord.startTime, { graceMs: 0 }));
    const check = checkRecord.pid;
    const grandchild = grandchildRecord.pid;
    const ids = [check, grandchild].map(pid => [pid, processStart(pid)]);
    assert.ok(Number.isFinite(ids[1][1]), 'the grandchild has a live identity');
    if (mode === 'orphan') await until(() => !alive(check), 'check leader to exit');
    else assert.ok(Number.isFinite(ids[0][1]), 'the check has a live identity');
    process.kill(gate.pid, 'SIGKILL');
    await done;
    // The check's own supervisor ends the group once it sees the gate gone: wait for that, not for a fixed time.
    const survivors = () => ids.filter(([pid, start]) => start !== null && processStart(pid) === start);
    await until(() => survivors().length === 0, 'the owned check processes to end after the gate was killed').catch(() => {});
    assert.deepEqual(survivors(), [], `owned check identities survived gate SIGKILL: ${JSON.stringify(survivors())}`);
    assert.ok(alive(unrelated.pid), 'an unrelated process was not signalled');
  });

  test('the gate never signals a historical supervisor group', { skip: WINDOWS && 'Linux fixture' }, async (t) => {
    const f = fixture('tree', 'no-stale-group');
    const record = path.join(f.repo, '..', 'signals.jsonl');
    const wrapper = path.join(f.repo, '..', 'signal-wrapper.mjs');
    fs.writeFileSync(wrapper, `import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const [gate, record, ...args] = process.argv.slice(2);
const kill = process.kill;
process.kill = (pid, signal) => { fs.appendFileSync(record, JSON.stringify({ pid, signal }) + '\\n'); return kill(pid, signal); };
process.argv = [process.argv[0], gate, ...args];
await import(pathToFileURL(gate));`);
    const gate = startGate(f, { args: [wrapper, GATE, record, 'checks', f.out] });
    const done = exited(gate);
    t.after(() => endTree(gate));
    const owned = async (file) => { const record = await recordOf(file); t.after(() => endRecordedPid(record.pid, record.startTime, { graceMs: 0 })); return record.pid; };
    const check = await owned(`${f.file}.check`);
    const grandchild = await owned(`${f.file}.grandchild`);
    process.kill(gate.pid, 'SIGTERM');
    await done;
    const signals = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
    // Signal 0 only asks whether a group exists; the gate uses it to confirm a recorded supervisor's tree has stopped
    // before it frees the heavy-check slot (DH-636). Any real signal to a group by pid is still refused (DH-154).
    assert.deepEqual(signals.filter(({ pid, signal }) => pid < 0 && signal !== 0), [], 'gate must not signal a possibly reused group');
    await gone(check);
    await gone(grandchild);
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
    const gate = spawn(process.execPath, [GATE, 'jev-adjudicate', g.dir], { cwd: g.root, env: { ...gateEnv(dir), HB_JEV_LAUNCHER: launcher }, stdio: 'ignore', detached: !WINDOWS, windowsHide: true });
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
  const interrupted = fixture('tree', 'interrupted');
  const f = fixture('none', 'e');
  const prior = lockDirectory(interrupted.env);
  assert.notEqual(prior, lockDirectory(f.env), 'independent gates must not share slots');
  assert.notEqual(prior, lockDirectory());
  fs.mkdirSync(prior, { recursive: true });
  const slot = path.join(prior, slotName(1));
  const evidence = JSON.stringify({ version: 1, slot: 1, pid: 2147483647, start: null, project: interrupted.repo, run: 'stopped' });
  fs.writeFileSync(slot, evidence, { flag: 'wx' });
  fs.writeFileSync(path.join(f.repo, SHARED, 'checks.json'), JSON.stringify({ test: `"${process.execPath}" -e "process.exit(0)"` }));
  const gate = startGate(f, { detached: false });
  const { code } = await exited(gate);
  assert.equal(code, 0);
  const [r] = JSON.parse(fs.readFileSync(f.results, 'utf8'));
  assert.equal(r.exitCode, 0);
  assert.ok(fs.existsSync(lockDirectory(f.env)), 'healthy gate used its own store');
  assert.equal(fs.readFileSync(slot, 'utf8'), evidence);
});

describe('check supervisor grace', { skip: !['linux', 'darwin'].includes(process.platform) && 'requires the process-group supervisor' }, () => {
  test('an empty group finishes within 15 seconds even with a 30 second grace', async () => {
    const f = fixture('none', 'empty');
    fs.writeFileSync(path.join(f.repo, SHARED, 'checks.json'), JSON.stringify({ test: [process.execPath, '-e', 'process.exit(0)'] }));
    const began = performance.now();
    const gate = startGate(f, { env: { HB_TEST_CHECK_GRACE_MS: '30000' } });
    assert.equal((await exited(gate)).code, 0);
    assert.ok(performance.now() - began < 15000);
    assert.equal(JSON.parse(fs.readFileSync(f.results, 'utf8'))[0].exitCode, 0);
  });

  test('a surviving grandchild gets the full grace before group cleanup', async (t) => {
    const f = fixture('orphan', 'grace');
    const gate = startGate(f, { env: { HB_TEST_CHECK_GRACE_MS: '1500' } });
    t.after(() => endTree(gate));
    const done = exited(gate).then(({ code }) => ({ code, end: process.hrtime.bigint() }));
    const child = await recordOf(f.file + '.grandchild');
    t.after(() => endRecordedPid(child.pid, child.startTime));
    const { code, end } = await done;
    assert.equal(code, 0);
    assert.ok(end - BigInt(fs.readFileSync(f.file + '.end', 'utf8')) >= 1500000000n);
    await gone(child.pid);
  });
});

test('the gate recognises a live macOS helper and a finished one through ps', () => {
  const started = 'Sun Dec 20 04:56:39 2026';
  const read = (line) => processStart(4242, (args) => {
    assert.deepEqual(args, ['-p', '4242', '-o', 'state=', '-o', 'lstart=']);
    return line;
  });
  assert.equal(read(` S+  ${started}\n`), Date.UTC(2026, 11, 20, 4, 56, 39));
  assert.equal(read(` Z  ${started}\n`), null);
  assert.equal(read(null), null);
  assert.equal(read('S unknown'), null);
});
