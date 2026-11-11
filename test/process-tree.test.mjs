// DH-154: endTree ends a started process and what it started that is still reachable from it; runTimed and run() with a
// timeout, and callJev, end their processes at the timeout. Each case ends what it started in its own cleanup.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { run } from '../src/util.mjs';
import { callJev, callJevAsync } from '../components/backlog/lib/jev.mjs';
import { endTree, runTimed } from '../components/backlog/lib/process-tree.mjs';

const WINDOWS = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'process-tree-'));
const HOLD = "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 120000);";
const IGNORE_TERM = `process.on('SIGTERM', () => {}); ${HOLD}`;
// A started process: a leader that starts a grandchild with the given script and waits; the grandchild writes its pid to argv[1].
const leader = (grandchild) => `const hold = ${JSON.stringify(grandchild)}; const c = require('child_process').spawn(process.execPath, ['-e', hold, process.argv[1]], { stdio: 'ignore' }); c.unref(); setTimeout(() => {}, 120000);`;
// A Jev launcher that starts a descendant holding its output, ignores SIGTERM and waits. The descendant writes its pid to PIDFILE.
const DESCENDANT_LAUNCHER = path.join(root, 'launcher-descendant.mjs');
fs.writeFileSync(DESCENDANT_LAUNCHER, `import { spawn } from 'node:child_process';
process.on('SIGTERM', () => {});
spawn(process.execPath, ['-e', ${JSON.stringify(HOLD)}, process.env.PIDFILE], { stdio: 'inherit', windowsHide: true });
setTimeout(() => {}, 120000);
`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Polls for a condition a started process reaches on its own; the limit only turns a missing event into a failure.
async function until(check, what, ms = 10000) {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
const pidFile = (name) => path.join(root, name);
// The pid a started process wrote to its file; the file is written in one call, so a read finds all of it or none.
async function pidOf(file) {
  await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').length > 0, `the pid in ${path.basename(file)}`);
  return Number(fs.readFileSync(file, 'utf8'));
}
// Waits for a pid to be gone: Windows reports a killed process as gone only after it has ended.
const gone = (pid) => until(() => !alive(pid), `process ${pid} to end`);
const deadPid = () => spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
const start = (script, ...args) => spawn(process.execPath, ['-e', script, ...args], { stdio: 'ignore', cwd: os.tmpdir(), windowsHide: true, detached: !WINDOWS });
const exited = (child) => new Promise((resolve) => child.on('exit', resolve));

describe('endTree', () => {
  test('a stopped child ends the grandchild it started', async (t) => {
    const child = start(leader(HOLD), pidFile('grandchild-1'));
    t.after(() => endTree(child));
    const grandchild = await pidOf(pidFile('grandchild-1'));
    t.after(() => endTree(grandchild));
    assert.ok(alive(grandchild), 'the grandchild runs before the stop');
    await endTree(child);
    await gone(grandchild);
  });

  test('on Linux, a grandchild that ignores SIGTERM and outlives its leader is ended before endTree resolves', { skip: WINDOWS && 'Linux only: Windows cannot ignore TerminateProcess; the tree is ended there by taskkill' }, async (t) => {
    // The leader starts the grandchild and exits at once, so only the group still reaches the grandchild.
    const child = start(`const hold = ${JSON.stringify(IGNORE_TERM)}; require('child_process').spawn(process.execPath, ['-e', hold, process.argv[1]], { stdio: 'ignore', windowsHide: true }).unref();`, pidFile('grandchild-2'));
    t.after(() => endTree(child));
    await exited(child);
    const grandchild = await pidOf(pidFile('grandchild-2'));
    t.after(() => endTree(grandchild));
    assert.ok(alive(grandchild));
    await endTree(child);
    assert.ok(!alive(grandchild), 'the grandchild is gone when endTree resolves');
  });

  test('a bare pid ends the live tree below it, as a child object does', async (t) => {
    const child = start(leader(HOLD), pidFile('grandchild-3'));
    t.after(() => endTree(child));
    const grandchild = await pidOf(pidFile('grandchild-3'));
    t.after(() => endTree(grandchild));
    await endTree(child.pid);
    await gone(grandchild);
  });

  test('a process that has already ended does not throw', async () => {
    const child = start('');
    await exited(child);
    await endTree(child);
    await endTree(deadPid());
    await endTree(0);
  });
});

describe('timed calls end their process', () => {
  test('run() with a timeout returns in time while a descendant holds the output it inherited, and on Linux the descendant is gone', async (t) => {
    // The root starts a grandchild that inherits its output, then waits. Only the timeout ends the root.
    const script = `const hold = ${JSON.stringify(HOLD)}; require('child_process').spawn(process.execPath, ['-e', hold, process.argv[1]], { stdio: 'inherit', windowsHide: true }); setTimeout(() => {}, 120000);`;
    const file = pidFile('grandchild-4');
    t.after(async () => { if (fs.existsSync(file)) await endTree(Number(fs.readFileSync(file, 'utf8'))); });
    const began = performance.now();
    // On Linux the timeout starts once the grandchild has written its pid (HB_TEST_READY_FILE), so it is one the timeout ends.
    const r = run(process.execPath, ['-e', script, file], { timeout: 4000, allowFail: true, env: { ...process.env, HB_TEST_READY_FILE: file } });
    assert.ok(Math.round(performance.now() - began) < 20000, `run() returned after ${Math.round(performance.now() - began)} ms`);
    assert.equal(r.ok, false);
    assert.equal(r.status, null, 'the root was ended by the timeout');
    if (!WINDOWS) await gone(await pidOf(file));
  });

  test('on Linux, a timed callJev ends the descendants of its launcher at the timeout', { skip: WINDOWS && 'Linux only: the descendants of a timed call are Excluded on Windows' }, async (t) => {
    const env = { ...process.env, HB_JEV_LAUNCHER: DESCENDANT_LAUNCHER, PIDFILE: pidFile('descendant-7'), HB_TEST_READY_FILE: pidFile('descendant-7') };
    const request = path.join(root, 'request-7.json');
    fs.writeFileSync(request, '{}');
    const res = callJev('decide', request, env, { timeout: 2000 });
    assert.equal(res.cause, 'Jev did not answer within 2000 ms');
    const descendant = await pidOf(pidFile('descendant-7'));
    t.after(() => endTree(descendant));
    await gone(descendant);
  });

  test('callJevAsync settles at its timeout while a descendant holds the output, and the descendant is gone on Linux', async (t) => {
    const file = pidFile('descendant-8');
    // Registered before the call: on Windows the descendant is outside hb's reach, so a failed assertion below must still end it.
    t.after(async () => {
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').length > 0) await endTree(Number(fs.readFileSync(file, 'utf8')));
    });
    // The timeout starts once the descendant has written its pid (HB_TEST_READY_FILE), so it is a descendant the timeout ends.
    const env = { ...process.env, HB_JEV_LAUNCHER: DESCENDANT_LAUNCHER, PIDFILE: file, HB_TEST_READY_FILE: file };
    const request = path.join(root, 'request-8.json');
    fs.writeFileSync(request, '{}');
    const began = performance.now();
    const res = await callJevAsync('decide', request, env, { timeout: 2000 });
    assert.ok(Math.round(performance.now() - began) < 20000, `callJevAsync settled after ${Math.round(performance.now() - began)} ms`);
    assert.equal(res.cause, 'Jev did not answer within 2000 ms');
    const descendant = await pidOf(file);
    if (!WINDOWS) await gone(descendant);
  });

  test('callJev with a launcher that ignores SIGTERM returns the timeout cause at its timeout, and the launcher is gone', async (t) => {
    const launcher = path.join(root, 'launcher.mjs');
    fs.writeFileSync(launcher, `import fs from 'node:fs';\nprocess.on('SIGTERM', () => {});\nfs.writeFileSync(${JSON.stringify(pidFile('launcher-5'))}, String(process.pid));\nsetTimeout(() => {}, 120000);\n`);
    const request = path.join(root, 'request.json');
    fs.writeFileSync(request, '{}');
    // On Linux the timeout starts once the launcher has written its pid, so the launcher it ends is one the test can see.
    const env = { ...process.env, HB_JEV_LAUNCHER: launcher, HB_TEST_READY_FILE: pidFile('launcher-5') };
    const res = callJev('decide', request, env, { timeout: 2000 });
    assert.deepEqual(res, { ok: false, started: true, cause: 'Jev did not answer within 2000 ms' });
    const pid = await pidOf(pidFile('launcher-5'));
    t.after(() => endTree(pid));
    await gone(pid);
  });
});

test('output over maxBuffer is an ENOBUFS error with no status, as spawnSync reports it', () => {
  const r = runTimed(process.execPath, ['-e', "process.stdout.write('x'.repeat(5000))"], { maxBuffer: 1000, windowsHide: true });
  assert.equal(r.error?.code, 'ENOBUFS');
  assert.equal(r.status, null);
  assert.equal(r.stdout, '');
});

test('the backlog and workflow copies of process-tree.mjs are byte-identical', () => {
  const copies = ['components/backlog/lib/process-tree.mjs', 'components/workflows/.shared/process-tree.mjs']
    .map((f) => fs.readFileSync(path.resolve(import.meta.dirname, '..', f)));
  assert.ok(copies[0].equals(copies[1]), 'the two copies differ');
});

test('runTimed closes and removes its output files when spawnSync rejects options', (t) => {
  const dir = fs.mkdtempSync(path.join(root, 'throw-'));
  const previous = Object.fromEntries(['TMPDIR', 'TMP', 'TEMP'].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { TMPDIR: dir, TMP: dir, TEMP: dir });
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; fs.rmSync(dir, { recursive: true, force: true }); });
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
