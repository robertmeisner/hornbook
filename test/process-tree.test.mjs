// DH-154: endTree ends a started process and what it started that is still reachable from it; runTimed and run() with a
// timeout, and callJev, end their processes at the timeout. DH-174: endTree refuses a number, and a cleanup ends a started
// process only by the start time that process wrote about itself at its start. Each case ends what it started in its own
// cleanup, each recorded target separately, even after an assertion fails.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { run } from '../src/util.mjs';
import { callJev, callJevAsync } from '../components/backlog/lib/jev.mjs';
import * as tree from '../components/backlog/lib/process-tree.mjs';
import { endRecordedPid, moment, startTimeOf, stillRuns } from './started-pid.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { playWindows } from './later-program.mjs';

const { endTree, runTimed } = tree;
const WINDOWS = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'process-tree-'));
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
// A started process records its own pid and start time in its pid file, which is what lets a cleanup end it by number.
const SELF_RECORD = `import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => require('fs').writeFileSync(process.argv[1], JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) })));`;
const HOLD = `${SELF_RECORD} setTimeout(() => {}, 120000);`;
const IGNORE_TERM = `process.on('SIGTERM', () => {}); ${HOLD}`;
// A started process: a leader that starts a grandchild with the given script and waits; the grandchild records itself in argv[1].
const leader = (grandchild) => `const hold = ${JSON.stringify(grandchild)}; const c = require('child_process').spawn(process.execPath, ['-e', hold, process.argv[1]], { stdio: 'ignore', windowsHide: true }); c.unref(); setTimeout(() => {}, 120000);`;
// A leader that records itself, waits, then starts a grandchild that records itself, so the two start times differ even at macOS ps resolution (one second).
const STAGGERED = `const fs = require('fs'); import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => { fs.writeFileSync(process.argv[2], JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) })); setTimeout(() => require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(IGNORE_TERM)}, process.argv[1]], { stdio: 'ignore', windowsHide: true }), process.platform === 'darwin' ? 1100 : 100); }); setTimeout(() => {}, 120000);`;
// A Jev launcher that starts a descendant holding its output, ignores SIGTERM and waits. The descendant records itself in PIDFILE.
const DESCENDANT_LAUNCHER = path.join(root, 'launcher-descendant.mjs');
fs.writeFileSync(DESCENDANT_LAUNCHER, `import { spawn } from 'node:child_process';
process.on('SIGTERM', () => {});
spawn(process.execPath, ['-e', ${JSON.stringify(HOLD)}, process.env.PIDFILE], { stdio: 'inherit', windowsHide: true });
setTimeout(() => {}, 120000);
`);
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
const pidFile = (name) => path.join(root, name);
// The record a started process wrote about itself; the file is written in one call, so a partial read is not yet a record.
const recordOf = (file) => until(() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }, `the record in ${path.basename(file)}`);
// Ends the record a started process wrote about itself, if it wrote one: registered before a case's assertions, so it runs after a failure too.
async function endRecorded(file) {
  let record;
  try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
  return endRecordedPid(record.pid, record.startTime);
}
// Waits for a pid to be gone: Windows reports a killed process as gone only after it has ended.
const gone = (pid) => until(() => !alive(pid), `process ${pid} to end`);
const start = (script, ...args) => spawn(process.execPath, ['-e', script, ...args], { stdio: 'ignore', cwd: os.tmpdir(), windowsHide: true, detached: !WINDOWS });
const exited = (child) => child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.on('exit', resolve));

describe('endTree', () => {
  test('a stopped child ends the grandchild it started', async (t) => {
    const child = start(leader(HOLD), pidFile('grandchild-1'));
    t.after(() => endTree(child));
    const grandchild = await recordOf(pidFile('grandchild-1'));
    t.after(() => endRecordedPid(grandchild.pid, grandchild.startTime));
    assert.ok(alive(grandchild.pid), 'the grandchild runs before the stop');
    await endTree(child);
    await gone(grandchild.pid);
  });

  test('on Linux, a grandchild that ignores SIGTERM and outlives its leader is ended before endTree resolves', { skip: WINDOWS && 'Linux only: Windows cannot ignore TerminateProcess; the tree is ended there by taskkill' }, async (t) => {
    // The leader starts the grandchild and exits at once, so only the group still reaches the grandchild.
    const child = start(`const hold = ${JSON.stringify(IGNORE_TERM)}; require('child_process').spawn(process.execPath, ['-e', hold, process.argv[1]], { stdio: 'ignore', windowsHide: true }).unref();`, pidFile('grandchild-2'));
    t.after(() => endTree(child));
    await exited(child);
    const grandchild = await recordOf(pidFile('grandchild-2'));
    t.after(() => endRecordedPid(grandchild.pid, grandchild.startTime));
    assert.ok(alive(grandchild.pid));
    await endTree(child);
    await gone(grandchild.pid);
  });

  test('a number is refused and signals nothing', async (t) => {
    const child = start(HOLD, pidFile('refused-1'));
    t.after(() => endTree(child));
    const proc = await recordOf(pidFile('refused-1'));
    assert.equal(await endTree(proc.pid), false);
    assert.ok(alive(proc.pid), 'the process runs after the refused stop');
  });

  test('a process that has already ended does not throw', async () => {
    const child = start('');
    await exited(child);
    await endTree(child);
    assert.equal(await endTree(DEAD_PID), false);
  });

  test('on Linux, an ended root whose group is empty returns without error', { skip: WINDOWS && 'Linux only: the group signal is the Linux path' }, async () => {
    const child = start('');
    await exited(child);
    await endTree(child);
  });

  test('on Windows, an ended root does not signal its surviving descendant', { skip: !WINDOWS && 'Windows only: the named limit keeps a timed descendant alive, and an ended root does not signal one', timeout: 120000 }, async (t) => {
    // The descendant is detached, so it outlives the root: endTree of the ended root must leave it alone.
    const child = start(`const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(HOLD)}, process.argv[1]], { stdio: 'ignore', detached: true, windowsHide: true }); c.unref(); setTimeout(() => process.exit(0), 500);`, pidFile('windows-descendant'));
    t.after(() => endTree(child));
    await exited(child);
    const descendant = await recordOf(pidFile('windows-descendant'));
    t.after(() => endRecordedPid(descendant.pid, descendant.startTime));
    await endTree(child);
    assert.ok(alive(descendant.pid), 'the descendant of an ended root is left alone');
    assert.equal(await endRecordedPid(descendant.pid, descendant.startTime), true);
    await gone(descendant.pid);
  });
});

describe('startTimeOf', () => {
  test('an unreaped Linux zombie has no start time and cannot be stopped', { skip: process.platform !== 'linux' }, async (t) => {
    const file = pidFile('zombie');
    const script = `import os, sys
pid = os.fork()
if pid == 0:
 s = open('/proc/self/stat').read().rsplit(')', 1)[1].split()
 open(sys.argv[1], 'w').write(str(os.getpid()) + ' ' + s[19])
 os._exit(0)
sys.stdin.read()
os.waitpid(pid, 0)`;
    const parent = spawn('python3', ['-c', script, file], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    t.after(async () => { parent.stdin.end(); await exited(parent); });
    const [pid, recorded] = (await until(() => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }, 'zombie record')).split(' ');
    await until(() => { try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].startsWith('Z '); } catch { return false; } }, 'zombie state');
    assert.equal(startTimeOf(Number(pid)), null);
    assert.equal(await endRecordedPid(Number(pid), recorded), false);
  });
  test('the same live process reads the same time twice, and a number that is not running has none', () => {
    assert.equal(typeof startTimeOf(process.pid), 'string');
    assert.equal(startTimeOf(process.pid), startTimeOf(process.pid));
    assert.equal(startTimeOf(DEAD_PID), null);
  });
});

// DH-3205: Windows gives the number of an ended process to another program within seconds.
describe('laterProgram', () => {
  const RECORDED = Date.parse('2026-12-12T12:00:00.000Z');
  const start = (after) => new Date(RECORDED + after);
  const later = (...args) => tree.laterProgram?.(...args);

  for (const [name, want, { started = start(3_600_000), since = RECORDED, system = 'win32' }] of [
    ['a program that started an hour after the record is a later one', true, {}],
    ['so is one that started just past the margin of two seconds', true, { started: start(2001) }],
    ['a record may hold its time as text', true, { since: start(0).toISOString() }],
    ['a program that started before the record is not', false, { started: start(-1000) }],
    ['one that started within the margin is not', false, { started: start(2000) }],
    ['one whose start cannot be read is not', false, { started: null }],
    ['a record without a time names no later program', false, { since: null }],
    ['nor does one whose time cannot be read', false, { since: 'x' }],
    ['on Linux the answer is no', false, { system: 'linux' }],
    ['on macOS the answer is no', false, { system: 'darwin' }],
  ]) {
    test(name, (t) => {
      t.after(playWindows(started, { system: () => system }));
      assert.equal(later(process.pid, since), want);
    });
  }

  test('a number that was later than an old record is not later than the newer record its program wrote', (t) => {
    t.after(playWindows(start(3_600_000)));
    assert.equal(later(process.pid, RECORDED), true);
    assert.equal(later(process.pid, RECORDED + 3_600_500), false);
    assert.equal(later(process.pid, RECORDED), true);
  });

  test('waiting reads a start never for a free number, once a minute for a live holder and once in all for a later program', (t) => {
    // Three minutes of looks, four in a second.
    const reads = (pid, started, want) => {
      let clock = 0, count = 0;
      const restore = playWindows(started, { now: () => clock, read: () => { count += 1; return started?.toISOString() ?? null; } });
      t.after(restore);
      for (; clock < 180_000; clock += 250) assert.equal(later(pid, RECORDED), want);
      restore();
      return count;
    };
    assert.equal(reads(DEAD_PID, start(3_600_000), false), 0);
    assert.equal(reads(process.pid, start(-1000), false), 3);
    assert.equal(reads(process.pid, null, false), 3, 'a start that cannot be read is not asked for at every look either');
    assert.equal(reads(process.pid, start(3_600_000), true), 1);
  });
});

describe('endRecordedPid', () => {
  test('a process the test did not start is refused with no time and with another process\'s time', async (t) => {
    const before = moment() - 5000;
    const child = start(STAGGERED, pidFile('foreign-target'), pidFile('foreign-supervisor'));
    t.after(() => endTree(child));
    const supervisor = await recordOf(pidFile('foreign-supervisor'));
    const target = await recordOf(pidFile('foreign-target'));
    t.after(() => endRecordedPid(target.pid, target.startTime));
    assert.notEqual(supervisor.startTime, target.startTime, 'the two started at different times');
    assert.equal(target.startTime, startTimeOf(target.pid), 'the target still is the process that recorded itself');
    assert.equal(await endRecordedPid(target.pid, undefined), false);
    assert.ok(alive(target.pid), 'no recorded time signals nothing');
    // The supervisor's time is a live process's own record, used here only to stand in for a reused pid.
    assert.equal(await endRecordedPid(target.pid, supervisor.startTime), false);
    assert.ok(alive(target.pid), 'a time from another live process signals nothing');
    assert.equal(stillRuns(target.pid, target.startTime), true, 'the process that recorded this time still runs');
    assert.equal(stillRuns(target.pid, supervisor.startTime), false, 'a number that answers with another start time is another program');
    // A record without a start time tells by a moment at which the process ran: here now, or when it had written its record.
    const ran = [moment(), fs.statSync(pidFile('foreign-target')).mtimeMs];
    assert.deepEqual(ran.map((at) => stillRuns(target.pid, at)), [true, true], 'a program that started before the moment is the one that ran then');
    const now = Date.now, clock = t.mock.method(Date, 'now', () => now() + 60000);
    assert.deepEqual(ran.map((at) => stillRuns(target.pid, at)), [true, true], 'a clock set forward since then ends no program');
    clock.mock.restore();
    assert.equal(stillRuns(target.pid, before), false, 'a program that started after the moment is another one');
    assert.equal(stillRuns(target.pid), true, 'without any time the number alone decides');
  });

  test('a non-leader process is ended by the record it wrote about itself', async (t) => {
    const child = start(leader(HOLD), pidFile('non-leader'));
    t.after(() => endTree(child));
    const grandchild = await recordOf(pidFile('non-leader'));
    t.after(() => endRecordedPid(grandchild.pid, grandchild.startTime));
    assert.ok(alive(grandchild.pid), 'the grandchild runs before the stop');
    assert.equal(await endRecordedPid(grandchild.pid, grandchild.startTime), true);
    await gone(grandchild.pid);
  });

  test('a started process that has exited is refused by its own record', async (t) => {
    const child = start(HOLD, pidFile('exited'));
    t.after(() => endTree(child));
    const proc = await recordOf(pidFile('exited'));
    await endTree(child);
    await exited(child);
    assert.equal(await endRecordedPid(proc.pid, proc.startTime), false);
    assert.equal(stillRuns(proc.pid, proc.startTime), false);
  });
});

describe('timed calls end their process', () => {
  test('run() with a timeout returns in time while a descendant holds the output it inherited, and on Linux the descendant is gone', async (t) => {
    // The root starts a grandchild that inherits its output, then waits. Only the timeout ends the root.
    const script = `const hold = ${JSON.stringify(HOLD)}; require('child_process').spawn(process.execPath, ['-e', hold, process.argv[1]], { stdio: 'inherit', windowsHide: true }); setTimeout(() => {}, 120000);`;
    const file = pidFile('grandchild-4');
    t.after(() => endRecorded(file));
    const began = performance.now();
    // On Linux the timeout starts once the grandchild has recorded itself (HB_TEST_READY_FILE), so it is one the timeout ends.
    // The bound has room for a slow start on a busy machine and stays below the 120 s the grandchild holds the output.
    const r = run(process.execPath, ['-e', script, file], { timeout: 4000, allowFail: true, env: { ...process.env, HB_TEST_READY_FILE: file } });
    assert.ok(Math.round(performance.now() - began) < 90000, `run() returned after ${Math.round(performance.now() - began)} ms`);
    assert.equal(r.ok, false);
    assert.equal(r.status, null, 'the root was ended by the timeout');
    if (!WINDOWS) await gone((await recordOf(file)).pid);
  });

  test('on Linux, a timed callJev ends the descendants of its launcher at the timeout', { skip: WINDOWS && 'Linux only: the descendants of a timed call are Excluded on Windows' }, async (t) => {
    const file = pidFile('descendant-7');
    t.after(() => endRecorded(file));
    const env = { ...process.env, HB_JEV_LAUNCHER: DESCENDANT_LAUNCHER, PIDFILE: file, HB_TEST_READY_FILE: file };
    const request = path.join(root, 'request-7.json');
    fs.writeFileSync(request, '{}');
    const res = callJev('decide', request, env, { timeout: 2000 });
    assert.equal(res.cause, 'Jev did not answer within 2000 ms');
    const descendant = await recordOf(file);
    await gone(descendant.pid);
  });

  test('callJevAsync settles at its timeout while a descendant holds the output, and the descendant is gone on Linux', async (t) => {
    const file = pidFile('descendant-8');
    // Registered before the call: on Windows the descendant is outside hb's reach, so a failed assertion below must still end it.
    t.after(() => endRecorded(file));
    // The timeout starts once the descendant has recorded itself (HB_TEST_READY_FILE), so it is a descendant the timeout ends.
    const env = { ...process.env, HB_JEV_LAUNCHER: DESCENDANT_LAUNCHER, PIDFILE: file, HB_TEST_READY_FILE: file };
    const request = path.join(root, 'request-8.json');
    fs.writeFileSync(request, '{}');
    const began = performance.now();
    const res = await callJevAsync('decide', request, env, { timeout: 2000 });
    assert.ok(Math.round(performance.now() - began) < 90000, `callJevAsync settled after ${Math.round(performance.now() - began)} ms`);
    assert.equal(res.cause, 'Jev did not answer within 2000 ms');
    const descendant = await recordOf(file);
    if (!WINDOWS) await gone(descendant.pid);
  });

  test('callJev with a launcher that ignores SIGTERM returns the timeout cause at its timeout, and the launcher is gone', async (t) => {
    const launcher = path.join(root, 'launcher.mjs');
    fs.writeFileSync(launcher, `import fs from 'node:fs';
import { startTimeOf } from ${JSON.stringify(HELPER)};
process.on('SIGTERM', () => {});
fs.writeFileSync(${JSON.stringify(pidFile('launcher-5'))}, JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }));
setTimeout(() => {}, 120000);
`);
    const request = path.join(root, 'request.json');
    fs.writeFileSync(request, '{}');
    // On Linux the timeout starts once the launcher has recorded itself, so the launcher it ends is one the test can see.
    const env = { ...process.env, HB_JEV_LAUNCHER: launcher, HB_TEST_READY_FILE: pidFile('launcher-5') };
    const res = callJev('decide', request, env, { timeout: 2000 });
    assert.deepEqual(res, { ok: false, started: true, cause: 'Jev did not answer within 2000 ms' });
    const launcherRecord = await recordOf(pidFile('launcher-5'));
    t.after(() => endRecordedPid(launcherRecord.pid, launcherRecord.startTime));
    await gone(launcherRecord.pid);
  });
});

test('output over maxBuffer is an ENOBUFS error with no status, as spawnSync reports it', () => {
  const r = runTimed(process.execPath, ['-e', "process.stdout.write('x'.repeat(5000))"], { maxBuffer: 1000, windowsHide: true });
  assert.equal(r.error?.code, 'ENOBUFS');
  assert.equal(r.status, null);
  assert.equal(r.stdout, '');
});

// DH-2860
test('run names the signal that ended a command, and returns it', { skip: WINDOWS }, () => {
  const args = ['-c', 'kill -KILL $$'];
  assert.throws(() => run('sh', args), (e) => /ended by SIGKILL/.test(e.message) && !/null/.test(e.message));
  assert.throws(() => run('sh', ['-c', 'exit 3']), /exited 3/);
  const { ok, status, signal } = run('sh', args, { allowFail: true });
  assert.deepEqual([ok, status, signal], [false, null, 'SIGKILL']);
});

for (const name of ['process-tree.mjs', 'browser.mjs', 'known-folders.mjs']) test(`the backlog and workflow copies of ${name} are byte-identical`, () => {
  const copies = [`components/backlog/lib/${name}`, `components/workflows/.shared/${name}`]
    .map((f) => fs.readFileSync(path.resolve(import.meta.dirname, '..', f)));
  assert.ok(copies[0].equals(copies[1]), 'the two copies differ');
});

test('runTimed closes and removes its output files when spawnSync rejects options', (t) => {
  const dir = fs.mkdtempSync(path.join(root, 'throw-'));
  const previous = Object.fromEntries(['TMPDIR', 'TMP', 'TEMP'].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { TMPDIR: dir, TMP: dir, TEMP: dir });
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; removeFolder(dir); });
  const opened = [];
  const closed = [];
  const open = fs.openSync.bind(fs);
  const close = fs.closeSync.bind(fs);
  t.mock.method(fs, 'openSync', (...args) => { const fd = open(...args); if (String(args[0]).startsWith(dir)) opened.push(fd); return fd; });
  t.mock.method(fs, 'closeSync', (fd) => { closed.push(fd); return close(fd); });
  assert.throws(() => runTimed(process.execPath, ['-e', ''], { timeout: 1.5, windowsHide: true }), { code: 'ERR_OUT_OF_RANGE' });
  assert.equal(opened.length, 2);
  assert.deepEqual(closed.filter((fd) => opened.includes(fd)).sort(), [...opened].sort());
  assert.deepEqual(fs.readdirSync(dir), []);
});
