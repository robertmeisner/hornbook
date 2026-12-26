// DH-2982: a remote that takes the connection and then says nothing. The server runs in this process, so everything that
// asks it runs in a process of its own. A limit of a few seconds (GIT_HTTP_LOW_SPEED_TIME) stands for hb's 60. Where a read
// has to go on, every pause is some seconds shorter than the limit, because the other cases can hold up this process.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { statePath } from '../src/names.mjs';
import { clone, git, setup, snapshot, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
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

// Starts a git command the way hb starts a read over HTTP, with the limit in seconds.
async function watched(t, args, { cwd, seconds, env }) {
  const { watchedGit } = await import('../components/backlog/lib/silent-remote.mjs');
  const read = watchedGit(args, { ...process.env, ...env, GIT_HTTP_LOW_SPEED_TIME: String(seconds) }, []);
  assert.equal(read.command, process.execPath, 'the read is watched');
  return start(t, read.args, { cwd, env: read.env });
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
async function nothingLeft(server) {
  assert.ok(await within(20000, () => !server.open.size), 'every connection of the read is closed');
  let left;
  await within(20000, async () => { left = await processesOf(server.port); return !left.length; });
  assert.deepEqual(left, [], 'no git process of the read is left');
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
      assert.equal(server.taken(), 1, 'the remote was asked once');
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
      for (let at = 0; at < bytes.length; at += size) { res.write(bytes.subarray(at, at + size)); await wait(350); }
      res.end();
      slow = Math.max(slow, performance.now() - began);
    }));
    git(project, 'remote', 'set-url', 'origin', `http://127.0.0.1:${server.port}/r.git`);
    const run = command(t, project, ['list', '--json'], { GIT_HTTP_LOW_SPEED_TIME: '5' });
    assert.ok(await within(45000, () => run.ended), 'the command ended');
    assert.equal(run.status, 0, run.err);
    assert.match(run.out, /Slow-Task-Marker/);
    assert.ok(slow > 5000, `the answer took ${Math.round(slow)} ms, longer than the limit`);
  });

  test('a server that is still preparing its answer, with only a sign of life now and then, is waited for', async (t) => {
    const { root, remote, project } = fixture();
    task(clone(root, remote, 'other'), ['new', 'Prepared-Task-Marker'], { as: 'claude:coord' });
    git(remote, 'update-server-info');
    let asked = 0;
    const server = await listen(t, http.createServer(async (req, res) => {
      const file = path.join(remote, decodeURIComponent(new URL(req.url, 'http://remote').pathname).replace('/r.git/', ''));
      if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
      const bytes = fs.readFileSync(file);
      if (!req.url.includes('/info/refs')) { res.end(bytes); return; }
      asked += 1;
      // One byte every two seconds: every pause is shorter than the limit, all of them together are longer.
      for (let at = 0; at < 3; at += 1) { await wait(2000); res.write(bytes.subarray(at, at + 1)); }
      await wait(2000);
      res.end(bytes.subarray(3));
    }));
    git(project, 'remote', 'set-url', 'origin', `http://127.0.0.1:${server.port}/r.git`);
    const run = command(t, project, ['list', '--json'], { GIT_HTTP_LOW_SPEED_TIME: '6' });
    assert.ok(await within(45000, () => run.ended), 'the command ended');
    assert.equal(run.status, 0, run.err);
    assert.match(run.out, /Prepared-Task-Marker/);
    assert.equal(asked, 1);
  });

  test('a person who takes longer than the limit to type a password is waited for', async (t) => {
    const { root, remote, project } = fixture();
    task(clone(root, remote, 'other'), ['new', 'Typed-Password-Marker'], { as: 'claude:coord' });
    git(remote, 'update-server-info');
    const server = await listen(t, http.createServer((req, res) => {
      if (!req.headers.authorization) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="r"' }).end(); return; }
      const file = path.join(remote, decodeURIComponent(new URL(req.url, 'http://remote').pathname).replace('/r.git/', ''));
      if (fs.existsSync(file)) res.end(fs.readFileSync(file)); else res.writeHead(404).end();
    }));
    git(project, 'remote', 'set-url', 'origin', `http://127.0.0.1:${server.port}/r.git`);
    // The helper stands for the person at the prompt: git waits for both in the same place.
    git(project, 'config', 'credential.helper', '!f() { if [ "$1" = get ]; then sleep 7; echo username=u; echo password=p; fi; }; f');
    const run = command(t, project, ['list', '--json'], { GIT_HTTP_LOW_SPEED_TIME: '5' });
    assert.ok(await within(45000, () => run.ended), 'the command ended');
    assert.equal(run.status, 0, run.err);
    assert.match(run.out, /Typed-Password-Marker/);
  });

  test('a read ends when git has failed but its helper still waits for a silent server', async (t) => {
    const project = path.join(TEST_TMP, 'helper-waits');
    git(TEST_TMP, 'init', '-q', project);
    const packet = (text) => (text.length + 4).toString(16).padStart(4, '0') + text;
    const answers = [
      ['command=fetch', () => packet('packfile\n') + packet('\x03the pack failed')], // an error in place of the pack, and no end
      ['command=ls-refs', () => `${packet(`${'a'.repeat(40)} refs/heads/main\n`)}0000`],
    ];
    const server = await listen(t, http.createServer(async (req, res) => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/x-git-upload-pack-advertisement' });
        res.end(`${packet('# service=git-upload-pack\n')}0000${packet('version 2\n')}${packet('ls-refs\n')}${packet('fetch\n')}0000`);
        return;
      }
      let body = '';
      for await (const part of req) body += part;
      const [what, answer] = answers.find(([name]) => body.includes(name));
      // Like a real server, it takes a while: the watch looks for the helper while git still runs.
      if (what === 'command=fetch') await wait(2000);
      res.writeHead(200, { 'Content-Type': 'application/x-git-upload-pack-result' });
      res.write(answer());
      if (what !== 'command=fetch') res.end();
    }));
    const run = await watched(t, ['-c', 'protocol.version=2', 'fetch', `http://127.0.0.1:${server.port}/r.git`, 'main'], { cwd: project, seconds: 60 });
    assert.ok(await within(25000, () => run.ended), 'the read ended by itself, long before the limit');
    assert.equal(run.status, 128);
    assert.match(run.err, /the pack failed/);
    assert.doesNotMatch(run.err, /does not answer/);
    // On Windows the helper, and with it its connection, may stay until the connection closes.
    if (process.platform !== 'win32') await nothingLeft(server);
  });

  // `git -c alias.x='!…'` is a real git process on every system that runs the program given.
  test('a connection whose curl trace repeats the same lines while it waits is silent', async (t) => {
    const lines = ['== Info: schannel: SSL/TLS connection with 127.0.0.1 port 9 (step 2/3)', '== Info: schannel: failed to receive handshake, need more data'];
    const program = path.join(TEST_TMP, 'repeating-trace.mjs').replaceAll('\\', '/');
    fs.writeFileSync(program, `import fs from 'node:fs';
const to = process.env.GIT_TRACE_CURL;
setInterval(() => { for (const line of ${JSON.stringify(lines)}) {
  const text = new Date().toISOString().slice(11, 23) + '000 http.c:889              ' + line + '\\n';
  if (to === '2') process.stderr.write(text); else fs.appendFileSync(to, text);
} }, 50);
`);
    const run = await watched(t, ['-c', `alias.x=!'${process.execPath.replaceAll('\\', '/')}' '${program}'`, 'x', 'https://example.invalid/r.git'], { cwd: TEST_TMP, seconds: 1 });
    assert.ok(await within(15000, () => run.ended), 'the read ended by itself');
    assert.equal(run.status, 128);
    // Git's shell, which starts the program, can print a warning of its own first on Windows.
    assert.ok(run.err.endsWith('fatal: the remote does not answer: nothing came for 1 seconds\n'), run.err);
    assert.doesNotMatch(run.err, /schannel|http\.c/);
  });

  test('a read that is ended by force leaves no file, and no secret of the request is written', async (t) => {
    const { project } = fixture();
    const temp = path.join(TEST_TMP, 'read-temp');
    fs.mkdirSync(temp);
    let asked = '';
    const server = await listen(t, net.createServer((socket) => socket.on('data', (data) => { asked += data; })));
    const run = await watched(t, ['-c', 'http.extraHeader=X-Key: Secret-Marker', 'fetch', `http://127.0.0.1:${server.port}/r.git`], { cwd: project, seconds: 30, env: { TMPDIR: temp, TEMP: temp, TMP: temp } });
    assert.ok(await within(20000, () => asked.includes('Secret-Marker')), 'the request was sent');
    assert.deepEqual(fs.readdirSync(temp), [], 'nothing is written during the read');
    await endTree(run.child, { graceMs: 0 });
    assert.ok(await within(5000, () => run.ended));
    assert.deepEqual(fs.readdirSync(temp), []);
    assert.doesNotMatch(run.out + run.err, /Secret-Marker|http\.c/);
    await nothingLeft(server);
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
    assert.ok(await within(30000, () => /asks again by itself: .*the remote does not answer$/m.test(page.out)), page.out);
    assert.doesNotMatch(page.out, /run the command again/);
    git(project, 'remote', 'set-url', 'origin', remote);
    assert.ok(await within(45000, async () => /Newer-Task-Marker/.test(await tasks())), 'the newest backlog is shown once the remote answers');
    assert.doesNotMatch((await tasks()).replace(/<[^>]+>/g, ''), /Backlog \d+ min old/);
    page.child.stdin.end();
    assert.ok(await within(30000, () => page.ended), 'the panel stopped');
    assert.equal(page.status, 0, page.err);
    await nothingLeft(server);
  });

  test('a remote that wants a sign-in is named in the terminal with the command to run, and the page moves on after it', async (t) => {
    const { root, remote, project } = fixture();
    task(clone(root, remote, 'other'), ['new', 'Signed-In-Marker'], { as: 'claude:coord' });
    let asked = 0;
    const server = await listen(t, http.createServer((req, res) => { asked += 1; res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="r"' }).end(); }));
    git(project, 'remote', 'set-url', 'origin', `http://127.0.0.1:${server.port}/r.git`);
    const env = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ASKPASS: '', SSH_ASKPASS: '' };
    const page = start(t, [fileURLToPath(new URL('./silent-remote-ui.mjs', import.meta.url)), project], { cwd: project, env });
    const url = await within(30000, () => /^hb: ui: (http:\S+)$/m.exec(page.out)?.[1]);
    assert.ok(url, `the panel opened\n${page.out}${page.err}`);
    assert.ok(await within(20000, () => /asks for a sign-in; run hb --project \S+ task list /.test(page.out)), page.out);
    const before = asked;
    git(project, 'remote', 'set-url', 'origin', remote);
    task(project, ['list']);
    assert.ok(await within(30000, async () => /Signed-In-Marker/.test(await readAt(new URL('/p/shop/tasks', url)))), 'the page shows the newest backlog');
    assert.equal(asked, before, 'the remote is not asked again without the person');
    assert.equal(page.out.match(/asks for a sign-in/g).length, 1);
    page.child.stdin.end();
    assert.ok(await within(30000, () => page.ended), 'the panel stopped');
  });
});
