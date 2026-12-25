// DH-2982: a remote that takes the connection and then says nothing. The server runs in this process, so everything that
// asks it runs in a process of its own. A limit of a second or two (git's own GIT_HTTP_LOW_SPEED_TIME, which hb keeps
// when it is set) stands for the one hb uses, so a command's four tries and the 7 s between them are all it waits.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { statePath } from '../src/names.mjs';
import { clone, git, setup, snapshot, task } from './backlog-helpers.mjs';
import { install, readAt } from './ui-page-helpers.mjs';

const fixture = () => snapshot('silent-remote', () => setup(1));
const LEDGER = 'refs/remotes/origin/hb/backlog';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function within(ms, done) {
  const end = performance.now() + ms;
  for (;;) {
    const value = await done();
    if (value || performance.now() > end) return value;
    await wait(50);
  }
}

// Starts `server` on a free port of this computer; `open` holds its connections that are still up.
async function listen(t, server) {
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
function start(t, args, { cwd, env = {} }) {
  const child = spawn(process.execPath, args, { cwd, windowsHide: true, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0', ...env } });
  const run = { child, out: '', err: '', ended: false };
  child.stdout.setEncoding('utf8').on('data', (text) => { run.out += text; });
  child.stderr.setEncoding('utf8').on('data', (text) => { run.err += text; });
  child.on('close', (status) => { run.status = status; run.ended = true; });
  t.after(() => endTree(child, { graceMs: 0 }));
  return run;
}
const command = (t, project, args, env) => start(t, [statePath(project, 'bin/task.mjs'), ...args], { cwd: project, env });

// The command lines of this computer's processes that name the port: git's helper for a remote gets its address.
function processesOf(port) {
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }']]
    : ['ps', ['-A', '-ww', '-o', 'args=']];
  const listed = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
  assert.equal(listed.status, 0, listed.stderr);
  return listed.stdout.split(/\r?\n/).filter((line) => line.includes('127.0.0.1') && line.includes(String(port)));
}
async function nothingLeft(server) {
  assert.ok(await within(5000, () => !server.open.size), 'every connection of the read is closed');
  assert.deepEqual(processesOf(server.port), [], 'no git process of the read is left');
}

const hasSsh = spawnSync('ssh', ['-V'], { windowsHide: true }).status === 0;
const SENTENCE = /^task: cannot fetch hb\/backlog from origin: the remote does not answer[^\n]*\n$/;

describe('a remote that never answers', { concurrency: true }, () => {
  for (const [what, scheme, args] of [
    ['a read', 'http', ['list', '--json']],
    // The connection is up and its encryption never starts, which git's own limit does not watch.
    ['a read over HTTPS', 'https', ['list', '--json']],
    ['a read over SSH', 'ssh', ['list', '--json']],
    ['a ledger write', 'http', ['new', 'Never written', '--as', 'claude:coord']],
  ]) {
    test(`${what} ends with one sentence that names the remote, and leaves no git process`, { skip: scheme === 'ssh' && !hasSsh && 'this computer has no ssh' }, async (t) => {
      const { project } = fixture();
      const server = await listen(t, net.createServer());
      const before = git(project, 'rev-parse', LEDGER);
      git(project, 'remote', 'set-url', 'origin', `${scheme}://127.0.0.1:${server.port}/r.git`);
      const run = command(t, project, args, { GIT_HTTP_LOW_SPEED_TIME: '1', GIT_ALLOW_PROTOCOL: 'http:https:ssh' });
      assert.ok(await within(45000, () => run.ended), 'the command ended by itself');
      assert.ok(server.taken() > 0, 'the remote was asked');
      assert.equal(run.status, 1);
      assert.match(run.err, SENTENCE);
      assert.equal(git(project, 'rev-parse', LEDGER), before, 'the fetched copy is untouched');
      assert.ok(task(project, ['list', '--json', '--no-fetch']), 'the fetched copy is still read');
      await nothingLeft(server);
    });
  }

  test('the brief goes on with the fetched backlog and says that the remote does not answer', async (t) => {
    const { project } = fixture();
    install(project);
    const server = await listen(t, net.createServer());
    git(project, 'remote', 'set-url', 'origin', `http://127.0.0.1:${server.port}/r.git`);
    const run = start(t, [fileURLToPath(new URL('../bin/hb.mjs', import.meta.url)), 'brief', '--json'], { cwd: project, env: { GIT_HTTP_LOW_SPEED_TIME: '1' } });
    assert.ok(await within(45000, () => run.ended), 'the brief ended by itself');
    assert.equal(run.status, 0, run.err);
    const brief = JSON.parse(run.out);
    assert.ok(!brief.backlog.unavailable, brief.backlog.unavailable);
    assert.match(run.out, /origin fetch: the remote does not answer/);
    assert.equal(server.taken(), 1, 'the remote is asked once');
    await nothingLeft(server);
  });

  test('a remote that answers slowly for longer than the limit is read to the end', async (t) => {
    const { root, remote, project } = fixture();
    task(clone(root, remote, 'other'), ['new', 'Slow-Task-Marker'], { as: 'claude:coord' });
    git(remote, 'update-server-info');
    let slow = 0;
    const server = await listen(t, http.createServer(async (req, res) => {
      const file = path.join(remote, decodeURIComponent(new URL(req.url, 'http://remote').pathname).replace('/r.git/', ''));
      if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
      const bytes = fs.readFileSync(file);
      if (!req.url.includes('/info/refs')) { res.end(bytes); return; }
      const began = performance.now(), size = Math.ceil(bytes.length / 20);
      for (let at = 0; at < bytes.length; at += size) { res.write(bytes.subarray(at, at + size)); await wait(250); }
      res.end();
      slow = Math.max(slow, performance.now() - began);
    }));
    git(project, 'remote', 'set-url', 'origin', `http://127.0.0.1:${server.port}/r.git`);
    const run = command(t, project, ['list', '--json'], { GIT_HTTP_LOW_SPEED_TIME: '2' });
    assert.ok(await within(45000, () => run.ended), 'the command ended');
    assert.equal(run.status, 0, run.err);
    assert.match(run.out, /Slow-Task-Marker/);
    assert.ok(slow > 4000, `the answer took ${Math.round(slow)} ms, longer than the limit`);
  });

  test('the panel opens on the last fetched backlog, says how old it is and reads the remote again by itself', async (t) => {
    const { root, remote, project } = fixture();
    const server = await listen(t, net.createServer());
    task(clone(root, remote, 'other'), ['new', 'Newer-Task-Marker'], { as: 'claude:coord' });
    git(project, 'remote', 'set-url', 'origin', `http://127.0.0.1:${server.port}/r.git`);
    fs.writeFileSync(path.join(project, '.git/hb/last-fetch'), `${Date.now() - 10 * 60000}\n`);
    const page = start(t, [fileURLToPath(new URL('./silent-remote-ui.mjs', import.meta.url)), project], { cwd: project, env: { GIT_HTTP_LOW_SPEED_TIME: '2' } });
    const url = await within(30000, () => /^hb: ui: (http:\S+)$/m.exec(page.out)?.[1]);
    assert.ok(url, `the panel opened\n${page.out}${page.err}`);
    const tasks = () => readAt(new URL('/p/shop/tasks', url));
    const first = await tasks();
    assert.match(first, /DH-1\b/, 'the last fetched backlog is shown');
    assert.doesNotMatch(first, /Newer-Task-Marker/);
    assert.match(first.replace(/<[^>]+>/g, ''), /Backlog 1\d min old/);
    assert.ok(await within(20000, () => server.taken()), 'the remote is asked in the background');
    git(project, 'remote', 'set-url', 'origin', remote);
    assert.ok(await within(45000, async () => /Newer-Task-Marker/.test(await tasks())), 'the newest backlog is shown once the remote answers');
    assert.doesNotMatch((await tasks()).replace(/<[^>]+>/g, ''), /Backlog \d+ min old/);
    page.child.stdin.end();
    assert.ok(await within(30000, () => page.ended), 'the panel stopped');
    assert.equal(page.status, 0, page.err);
    await nothingLeft(server);
  });
});
