// A process registered with an endpoint is known to the suite's process guard by its number, and the system gives the number
// of an ended process to another program (DH-2622). That program is no leak; a process that made its own record still is.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test, { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { collectLeaks } from './process-leaks.mjs';
import { TEST_TMP } from './temp-root.mjs';

const PRELOAD = pathToFileURL(path.join(import.meta.dirname, 'process-leaks.mjs')).href;

// A Node process that lives until the test ends it and is outside the suite's own guard.
async function running(t, script, env = {}) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `${script}\nprocess.send('ready');\nsetInterval(() => {}, 1000);`], {
    env: { ...process.env, NODE_OPTIONS: '', HB_TEST_PROCESS_REGISTRY: '', ...env }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  const end = () => { child.kill('SIGKILL'); return exited; };
  t.after(end);
  await Promise.race([once(child, 'message'), exited.then(() => { throw new Error('the process ended before it was ready'); })]);
  return { pid: child.pid, end, runs: () => child.exitCode === null && child.signalCode === null };
}

// A process that registered itself with an endpoint, as on Windows; on Linux it does so where it cannot read /proc.
async function recorded(t) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'registry-'));
  const child = await running(t, `
    import fs from 'node:fs';
    const read = fs.readFileSync;
    fs.readFileSync = (p, ...rest) => { if (String(p).startsWith('/proc/')) throw new Error('no /proc'); return read(p, ...rest); };
    await import(${JSON.stringify(PRELOAD)});`, { HB_TEST_PROCESS_REGISTRY: dir, HB_TEST_PROCESS_OWNER: 'fixture' });
  const [name, ...more] = fs.readdirSync(dir);
  assert.deepEqual(more, []);
  const file = path.join(dir, name);
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(typeof entry.port, 'number', 'the process registered an endpoint');
  return { dir, child, entry, rewrite: (change) => fs.writeFileSync(file, JSON.stringify({ ...entry, ...change })) };
}

// Runs fn while the start time of another process cannot be read: no PowerShell on Windows, no /proc on Linux.
async function withoutStartTimes(fn) {
  const PATH = process.env.PATH;
  const read = fs.readFileSync;
  const hidden = mock.method(fs, 'readFileSync', (p, ...rest) => { if (String(p).startsWith('/proc/')) throw new Error('no /proc'); return read(p, ...rest); });
  if (process.platform === 'win32') process.env.PATH = '';
  try { return await fn(); } finally { hidden.mock.restore(); process.env.PATH = PATH; }
}

test('a program that took over the number of an ended test process is not a leak and is left alone', {
  skip: process.platform === 'darwin' && 'macOS already compares the start time ps shows, tested in process-leaks.test.mjs',
}, async (t) => {
  const { dir, child, entry, rewrite } = await recorded(t);
  await child.end();
  const other = await running(t, '');
  assert.equal(typeof entry.madeAt, 'number', 'the record holds the time it was made');
  // No test can make the system reuse a number, so the ended process's record gets the number of a program started later.
  // It is also made a second older: Linux shows start times in steps of 10 ms, and the two processes start closer than that.
  rewrite({ pid: other.pid, madeAt: entry.madeAt - 1000 });
  assert.deepEqual(await collectLeaks(dir), []);
  assert.ok(other.runs(), 'the other program is never signalled');
  const [leak] = await withoutStartTimes(() => collectLeaks(dir));
  assert.deepEqual([leak?.pid, leak?.stopped], [other.pid, false], 'without a start time nothing proves another program');
});

test('a test process that still runs but does not answer on its endpoint is reported', async (t) => {
  const { dir, child, rewrite } = await recorded(t);
  // The endpoint refuses another nonce, so the process is alive and never answers as the recorded one.
  rewrite({ nonce: 'another nonce' });
  const leaks = await collectLeaks(dir);
  assert.deepEqual(leaks.map((leak) => [leak.owner, leak.pid, leak.stopped]), [['fixture', child.pid, false]]);
  assert.ok(child.runs());
});

test('a process that ends while its start time is read is not reported', async (t) => {
  const { dir, child, rewrite } = await recorded(t);
  rewrite({ nonce: 'another nonce' });
  // The number is in use when the guard first asks and free when it asks again, as when the process ends in between.
  const asked = [];
  const kill = mock.method(process, 'kill', (...args) => {
    asked.push(args);
    if (asked.length > 1) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    return true;
  });
  try { assert.deepEqual(await withoutStartTimes(() => collectLeaks(dir)), []); } finally { kill.mock.restore(); }
  assert.deepEqual(asked, [[child.pid, 0], [child.pid, 0]], 'the guard only asks, and signals nothing');
});
