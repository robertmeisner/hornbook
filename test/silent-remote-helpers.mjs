// Shared by the tests of a remote that takes the connection and then says nothing (DH-2982, DH-2992).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { endTree } from '../components/backlog/lib/process-tree.mjs';

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function within(ms, done) {
  const end = performance.now() + ms;
  for (;;) {
    const value = await done();
    if (value || performance.now() > end) return value;
    await wait(50);
  }
}

// Starts `server` on a free port of this computer; `open` holds its connections that are still up.
export async function listen(t, server) {
  const open = new Set();
  let taken = 0;
  server.on('connection', (socket) => {
    taken += 1;
    open.add(socket);
    socket.on('error', () => {}).on('close', () => open.delete(socket)).resume();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const socket of open) socket.destroy(); server.close(); });
  return { port: server.address().port, open, taken: () => taken };
}

// A program of hb's in a process of its own, ended with everything it started when the test ends.
export function start(t, args, { cwd, env = {} }) {
  const child = spawn(process.execPath, args, { cwd, windowsHide: true, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0', ...env } });
  const run = { child, out: '', err: '', ended: false };
  child.stdout.setEncoding('utf8').on('data', (text) => { run.out += text; });
  child.stderr.setEncoding('utf8').on('data', (text) => { run.err += text; });
  child.on('close', (status) => { run.status = status; run.ended = true; });
  t.after(() => endTree(child, { graceMs: 0 }));
  return run;
}

// The command lines of this computer's processes that name the server: git's helper gets its address, ssh its port apart
// from the host. Read without blocking, because the servers of the other cases run in this process.
async function processesOf(port) {
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }']]
    : ['ps', ['-A', '-ww', '-o', 'args=']];
  const list = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let stdout = '';
  list.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
  const [status] = await once(list, 'close');
  assert.equal(status, 0, `${cmd} lists the processes`);
  const named = new RegExp(`(?<![\\d.])127\\.0\\.0\\.1:${port}(?!\\d)|\\s-p ${port}\\s.*(?<![\\d.])127\\.0\\.0\\.1(?![\\d.])`);
  return stdout.split(/\r?\n/).filter((line) => named.test(line));
}
export async function nothingLeft(server) {
  assert.ok(await within(20000, () => !server.open.size), 'every connection of the read is closed');
  let left;
  await within(20000, async () => { left = await processesOf(server.port); return !left.length; });
  assert.deepEqual(left, [], 'no git process of the read is left');
}

export const hasSsh = spawnSync('ssh', ['-V'], { windowsHide: true }).status === 0;
