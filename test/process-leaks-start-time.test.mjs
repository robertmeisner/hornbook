// On Linux the suite's process guard ends a registered process only while /proc still shows the start time it registered
// with (test/process-leaks.mjs). That comparison is all that keeps it from killing an unrelated process that reuses the pid.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { collectLeaks, parseStat } from './process-leaks.mjs';
import { TEST_TMP } from './temp-root.mjs';

const LINUX = { skip: process.platform !== 'linux' && 'reads /proc' };
const PRELOAD = pathToFileURL(path.join(import.meta.dirname, 'process-leaks.mjs')).href;
const startTime = (pid) => parseStat(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')).startTime;
const exited = (child) => new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve() : child.once('exit', resolve)));
// Waits up to a minute for check() to hold.
async function until(check, what) {
  for (const end = performance.now() + 60000; !check();) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
// A registry holding one start-time entry, as a registered process writes it.
function registry(pid, recorded) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'registry-'));
  fs.writeFileSync(path.join(dir, `${pid}-${recorded}.json`), JSON.stringify({ owner: 'fixture', pid, startTime: recorded }));
  return dir;
}

test('a stat line is read after the last parenthesis, so a command name with spaces and parentheses does not shift it', () => {
  // Fields 3 to 52 of /proc/<pid>/stat: the state, then 0 everywhere but field 22, the start time.
  const line = (comm, state, start) => `4321 (${comm}) ${state} ${Array.from({ length: 49 }, (_, i) => (i === 18 ? start : '0')).join(' ')}\n`;
  assert.deepEqual(parseStat(line('a) b', 'S', '987')), { startTime: '987', zombie: false });
  assert.deepEqual(parseStat(line(') Z 1 2 3 (', 'R', '42')), { startTime: '42', zombie: false });
  assert.deepEqual(parseStat(line('x (y) z', 'Z', '55')), { startTime: '55', zombie: true });
  assert.equal(parseStat('4321 (cut'), null);
});

test('a recorded process is ended only while /proc shows the start time it was recorded with', LINUX, async () => {
  const child = spawn('sleep', ['60'], { stdio: 'ignore', windowsHide: true });
  try {
    const recorded = startTime(child.pid);
    assert.deepEqual(await collectLeaks(registry(child.pid, String(BigInt(recorded) + 1n))), []);
    assert.equal(child.exitCode ?? child.signalCode, null, 'a pid with another start time is never signalled');
    process.kill(child.pid, 0);
    const [leak] = await collectLeaks(registry(child.pid, recorded));
    assert.deepEqual([leak.pid, leak.stopped], [child.pid, true]);
    await exited(child);
    assert.equal(child.signalCode, 'SIGKILL');
  } finally {
    child.kill('SIGKILL');
  }
});

test('a recorded process that is gone is not a leak', LINUX, async () => {
  const child = spawn('sleep', ['60'], { stdio: 'ignore', windowsHide: true });
  const recorded = startTime(child.pid);
  child.kill('SIGKILL');
  await exited(child);
  assert.deepEqual(await collectLeaks(registry(child.pid, recorded)), []);
});

test('a recorded process that is a zombie is not a leak and is not waited for', LINUX, async () => {
  // The subshell exits once its parent has become `sleep`, which never reaps it, so it stays a zombie until sleep ends.
  const parent = spawn('sh', ['-c', 'p=$$; (until [ "$(cat /proc/$p/comm)" = sleep ]; do sleep 0.01; done) & echo $!; exec sleep 60'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  try {
    let out = '';
    parent.stdout.on('data', (data) => { out += data; });
    await until(() => out.includes('\n'), 'the zombie pid');
    const pid = Number(out.trim());
    const stat = () => { try { return parseStat(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return null; } };
    await until(() => stat()?.zombie, 'the subshell to become a zombie');
    assert.deepEqual(await collectLeaks(registry(pid, stat().startTime)), []);
  } finally {
    parent.kill('SIGKILL');
    await exited(parent);
  }
});

test('without a readable /proc a started process registers an endpoint instead of failing', LINUX, () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'registry-'));
  const script = [
    "import fs from 'node:fs';",
    'const read = fs.readFileSync;',
    "fs.readFileSync = (p, ...rest) => { if (String(p).startsWith('/proc/')) throw Object.assign(new Error('no /proc'), { code: 'ENOENT' }); return read(p, ...rest); };",
    `await import(${JSON.stringify(PRELOAD)});`,
    "const dir = process.env.HB_TEST_PROCESS_REGISTRY;",
    "console.log(JSON.stringify(fs.readdirSync(dir).map((f) => JSON.parse(read(dir + '/' + f, 'utf8')))));",
  ].join('\n');
  const env = { ...process.env, HB_TEST_PROCESS_REGISTRY: dir, HB_TEST_PROCESS_OWNER: 'fixture' };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const [entry, ...more] = JSON.parse(r.stdout);
  assert.deepEqual(more, []);
  assert.equal(entry.owner, 'fixture');
  assert.equal(entry.startTime, undefined);
  assert.equal(typeof entry.nonce, 'string');
  assert.equal(typeof entry.port, 'number');
});
