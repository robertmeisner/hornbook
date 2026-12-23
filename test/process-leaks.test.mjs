import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { collectLeaks } from './process-leaks.mjs';
import { endRecordedPid } from './started-pid.mjs';

// This file tests Node's own test runner (node --test), whose output Bun's test runner does not give: under Bun the file
// is one skipped case naming that reason, and its cases do not register (DH-1910).
const UNDER_BUN = process.versions.bun ? "under Bun: this file tests Node's test runner (node --test), which Bun's runner does not replace" : '';
if (UNDER_BUN) nodeTest(UNDER_BUN, { skip: UNDER_BUN }, () => {});
const test = UNDER_BUN ? () => {} : nodeTest;

const here = path.dirname(fileURLToPath(import.meta.url));
const wrapper = path.join(here, 'run-suite.mjs');
const HELPER = pathToFileURL(path.join(here, 'started-pid.mjs')).href;
// The record a fixture process wrote about itself, or null until that file exists and parses.
const recordOf = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function waitForRecord(ready, helper, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const end = performance.now() + timeout;
    let timer;
    const poll = (failure) => {
      clearTimeout(timer);
      const record = recordOf(ready);
      if (record?.pid && (!helper || record.startTime)) return resolve();
      if (failure) return reject(Error(failure));
      if (performance.now() > end) return reject(Error('child not ready'));
      timer = setTimeout(poll, 10);
    };
    helper?.once('error', (error) => poll('child failed to start: ' + error.code));
    helper?.once('exit', (code, signal) => poll('child exited before ready: ' + (signal || 'code ' + code)));
    poll();
  });
}

test('non-Node fixture reports exit before a complete record', async () => {
  const ready = path.join(TEST_TMP, 'partial');
  fs.writeFileSync(ready, '{');
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore', windowsHide: true });
  await assert.rejects(waitForRecord(ready, child, 10000), /child exited before ready.*code 0/);
});

test('non-Node fixture reports a missing executable without exposing its path', async () => {
  const child = spawn(path.join(TEST_TMP, 'missing-helper'), [], { stdio: 'ignore', windowsHide: true });
  await assert.rejects(waitForRecord(path.join(TEST_TMP, 'missing'), child, 10000), {
    message: 'child failed to start: ENOENT',
  });
});

function fixture(mode) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'leak-'));
  fs.mkdirSync(path.join(dir, 'test'));
  // Each started process writes { pid, startTime } about itself before it starts work, so a cleanup after a wrapper
  // failure ends it with endRecordedPid instead of a bare number (DH-174).
  fs.writeFileSync(path.join(dir, 'child.mjs'), [
    "import fs from 'node:fs';",
    `import { startTimeOf } from ${JSON.stringify(HELPER)};`,
    "fs.writeFileSync(process.argv[2], JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }));",
    ['busy', 'shellbusy'].includes(mode)
      ? 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);'
      : 'setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000)',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'launcher.cjs'),
    "const path = require('path'); const cp = require('child_process'); cp.spawn(process.execPath, [path.join(process.cwd(), 'child.mjs'), path.join(process.cwd(), 'ready')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();");
  // The non-Node fixture records itself too: Linux reads its own /proc entry and elsewhere ps reports it, and PowerShell
  // reports its own start time the same way startTimeOf does.
  fs.writeFileSync(path.join(dir, 'owned.sh'), [
    '#!/bin/sh',
    'if [ -r /proc/$$/stat ]; then',
    `  t=$(awk '{ sub(/.*\\) /, ""); print $20 }' /proc/$$/stat)`,
    'else',
    "  t=$(ps -o lstart= -p $$ | sed 's/^ *//;s/ *$//')",
    'fi',
    `  printf '{"pid":%s,"startTime":"%s"}' "$$" "$t" > "$1"`,
    'sleep 60',
    'exit 0',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'owned.ps1'), [
    '$t = (Get-Process -Id $PID -ErrorAction Stop).StartTime.ToFileTimeUtc()',
    `[IO.File]::WriteAllText($args[0], '{"pid":' + $PID + ',"startTime":"' + $t + '"}')`,
    'Start-Sleep -Seconds 60',
    '',
  ].join('\n'));
  const body = mode === 'clean' ? '' : `
  const ready = path.join(process.cwd(), 'ready');
  let helper;
  if (${mode === 'nonnode'}) {
    const win = process.platform === 'win32';
    const script = path.join(process.cwd(), win ? 'owned.ps1' : 'owned.sh');
    const args = win ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ready] : [script, ready];
    // Detached PowerShell can exit successfully without running the script on Windows.
    helper = spawn(win ? 'powershell.exe' : 'sh', args, { detached: !win, stdio: 'ignore', windowsHide: true });
    helper.unref();
  } else if (${['shell', 'shellbusy'].includes(mode)}) {
    const launcher = path.join(process.cwd(), 'launcher.cjs');
    const result = spawnSync([process.execPath, launcher].map(x => JSON.stringify(x)).join(' '), { shell: true, stdio: 'ignore', windowsHide: true });
    if (result.status !== 0) throw Error('launcher failed');
  } else {
    const c = spawn(process.execPath, [path.join(process.cwd(), 'child.mjs'), ready], { detached: true, stdio: 'ignore', windowsHide: true });
    c.unref();
  }
  await waitForRecord(ready, helper);`;
  // A fixture process creates its record file and only then writes the record, and the guard ends the process right after
  // this case, so the wait below takes the file only once it holds a whole record (DH-905): a process ended in between
  // would leave an empty file, and the outer test would find no record to check.
  fs.writeFileSync(path.join(dir, 'test', 'owned.test.mjs'), `import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
const recordOf = ${recordOf};
${waitForRecord}
test('fixture', async () => { ${body} });
`);
  return dir;
}
for (const mode of ['clean', 'direct', 'shell', 'busy', 'shellbusy', 'nonnode']) {
  test('suite reports ' + mode + ' descendants', async () => {
    const dir = fixture(mode);
    const env = { ...process.env, HB_TEST_TMP: path.join(dir, 'tmp') };
    delete env.NODE_OPTIONS;
    delete env.NODE_TEST_CONTEXT;
    delete env.HB_TEST_PROCESS_REGISTRY;
    delete env.HB_TEST_PROCESS_OWNER;
    let run;
    let written = null;
    let endedAtReturn = false;
    try {
      run = spawnSync(process.execPath, [wrapper], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
      written = mode !== 'clean' ? recordOf(path.join(dir, 'ready')) : null;
      if (written) {
        try { process.kill(written.pid, 0); } catch (error) { endedAtReturn = error.code === 'ESRCH'; }
      }
    } finally {
      // On a wrapper failure, authenticate and stop any responsive processes from this fixture only.
      const tmp = path.join(dir, 'tmp');
      if (fs.existsSync(tmp)) {
        for (const name of fs.readdirSync(tmp).filter((n) => n.startsWith('run-'))) {
          const registry = path.join(tmp, name, 'processes');
          if (fs.existsSync(registry)) await collectLeaks(registry);
        }
      }
      const record = recordOf(path.join(dir, 'ready'));
      // The record is the fixture's own, so a reused number cannot name the target after a wrapper failure.
      if (record) await endRecordedPid(record.pid, record.startTime, { graceMs: 0 });
    }
    assert.ifError(run.error);
    assert.equal(run.status, mode === 'clean' ? 0 : 1, run.stdout + run.stderr);
    if (mode !== 'clean') assert.match(run.stdout + run.stderr, /leaked (?:Node |child )process from .*owned\.test\.mjs/);
    if (mode !== 'clean') assert.ok(written, 'the fixture child left no record of itself, so its end cannot be checked');
    if (mode === 'nonnode') assert.ok(written.pid && written.startTime, 'missing helper identity');
    if (mode !== 'clean') assert.equal(endedAtReturn, true, 'guard must end the child before returning, before fixture cleanup');
  });
}

test('ps identifies a live leak and ignores a reused or ended pid', { skip: process.platform === 'win32' && 'requires POSIX ps' }, async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ps-leak-'));
  const guard = pathToFileURL(path.join(here, 'process-leaks.mjs')).href;
  const script = `
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    await import(${JSON.stringify(guard)});
    const { startTimeOf } = await import(${JSON.stringify(HELPER)});
    process.send(startTimeOf(process.pid));
    setTimeout(() => process.exit(1), 30000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, NODE_OPTIONS: '', HB_TEST_PROCESS_REGISTRY: dir, HB_TEST_PROCESS_OWNER: 'ps fixture' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  try {
    const [start] = await Promise.race([once(child, 'message'), exited.then(() => { throw Error('ps fixture exited before registration'); })]);
    const file = path.join(dir, fs.readdirSync(dir)[0]);
    const entry = recordOf(file);
    assert.ok(start);
    assert.equal(entry.psStart, start);
    fs.writeFileSync(file, JSON.stringify({ ...entry, psStart: 'another start' }));
    assert.deepEqual(await collectLeaks(dir), []);
    fs.writeFileSync(file, JSON.stringify(entry));
    const [leak] = await collectLeaks(dir);
    assert.deepEqual([leak.owner, leak.pid, leak.stopped], ['ps fixture', child.pid, true]);
    await exited;
    assert.equal(child.signalCode, 'SIGKILL');
    assert.deepEqual(await collectLeaks(dir), []);
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
});

// Runs one test file under the guard, on the platform it is told, and gives its result. Only `node --test` exits 1 on a leak.
function guarded(platform, body) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'guarded-'));
  const file = path.join(dir, 'ended.test.mjs');
  const url = (name) => pathToFileURL(path.join(here, name)).href;
  // The guard reads the platform when it loads; the file sees the real one again.
  fs.writeFileSync(path.join(dir, 'guard.mjs'), `
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
    await import(${JSON.stringify(url('process-leaks.mjs'))});
    Object.defineProperty(process, 'platform', { value: real });`);
  fs.writeFileSync(file, `import test from 'node:test';
    import { spawn } from 'node:child_process';
    import { psStat } from ${JSON.stringify(url('ps-stat.mjs'))};
    const listed = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
    test('fixture', async () => {
      const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } });
      ${body}
    });`);
  const env = { ...process.env, NODE_OPTIONS: '', HB_TEST_PROCESS_REGISTRY: dir };
  delete env.NODE_TEST_CONTEXT;
  delete env.HB_TEST_PROCESS_OWNER;
  return spawnSync(process.execPath, ['--test', '--import', pathToFileURL(path.join(dir, 'guard.mjs')).href, file], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
}

test('a child that ended while its test was blocked is not reported', () => {
  // The loop never turns before the child has ended, so Node delivers the exit event only after the test.
  const run = guarded(process.platform, `
      const ended = () => (process.platform === 'win32' ? !listed(child.pid) : psStat(child.pid)?.zombie);
      for (const end = performance.now() + 60000; !ended();) {
        if (performance.now() > end) throw new Error('the child did not end');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }`);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('on Windows a child the system no longer lists is not reported, though its exit event is still due', () => {
  // The event never comes here, so the outcome does not hang on how soon Node delivers it.
  const run = guarded('win32', `
      child._handle.onexit = () => {};
      for (const end = performance.now() + 60000; listed(child.pid);) {
        if (performance.now() > end) throw new Error('the child did not end');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }`);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
