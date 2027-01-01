// DH-2867: `hb slot` puts a person's or an agent's own command in the line for a check slot or a small place. Every case has
// a store of its own. The orphan and Windows reuse cases consult the real process list.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { extractArchive } from './archive-fixture.mjs';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
// A namespace import, so a missing export fails its own case and not the whole file.
import * as heavy from '../components/backlog/lib/heavy-checks.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const POSIX = { skip: process.platform === 'win32' && 'Windows ends a process without a signal it could handle' };
const LINUX = { skip: process.platform !== 'linux' && 'only Linux shows whose command a process belongs to' };
const WAITING = /waiting for a slot; held by/;
const USAGE = /^usage: hb slot \[--short\] -- <command> \[args\]/m;
const MARKS = ['HB_HEAVY_ADMITTED', 'HB_HEAVY_CUSTODY', 'HB_HEAVY_WORKERS'];

// The command most cases run: it writes down what it was given, says so, and with `stay` runs until its input ends.
const COMMAND = path.join(TEST_TMP, 'command.mjs');
fs.writeFileSync(COMMAND, `const args = process.argv.slice(2);
const { HB_HEAVY_ADMITTED: admitted, HB_HEAVY_WORKERS: workers } = process.env;
console.log('ran ' + JSON.stringify({ args, admitted, workers, pid: process.pid }));
if (args[0] === 'stay') process.stdin.resume().on('end', () => process.exit(7));
`);
const NODE = [process.execPath, COMMAND];
const said = (stdout) => JSON.parse(/^ran (.*)$/m.exec(stdout)?.[1] ?? assert.fail(`the command never ran: ${stdout}`));

function fixture({ limit = 1, ...more } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'slot-'));
  fs.mkdirSync(path.join(root, 'project'));
  fs.mkdirSync(path.join(root, 'proc'));
  const env = { ...process.env, HB_HOME: path.join(root, 'home'), HB_HEAVY_CHECKS: String(limit), HB_TEST_PROC_ROOT: path.join(root, 'proc') };
  for (const key of [...MARKS, 'WORKFLOW_ID', 'HB_TEST_HEAVY_CHECK_STOP_WAIT_MS', 'NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete env[key];
  return { root, cwd: path.join(root, 'project'), env: { ...env, ...more } };
}

// Starts hb with these arguments. `until` settles once the output so far matches, and fails the case when hb ends before that.
function hb(t, { cwd, env, cli = CLI }, ...args) {
  const child = spawn(process.execPath, [cli, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { child.stdin.destroy(); child.kill('SIGKILL'); });
  child.stdin.on('error', () => {});
  const out = { stdout: '', stderr: '' };
  let look = () => {};
  for (const name of ['stdout', 'stderr']) child[name].on('data', (d) => { out[name] += d; look(); });
  const done = new Promise((resolve) => child.once('close', (status) => resolve({ status, ...out })));
  const until = (name, pattern) => Promise.race([
    new Promise((resolve) => { look = () => { if (pattern.test(out[name])) resolve(); }; look(); }),
    done.then((r) => assert.match(r[name], pattern, `hb ended (${r.status}): ${r.stdout}${r.stderr}`)),
  ]);
  return { child, out, done, until, end: () => { child.stdin.end(); return done; } };
}
const slot = (t, f, ...args) => hb(t, f, 'slot', ...args);

// Takes a place inside this process, in the line the command itself will stand in.
function hold(t, { cwd, env }, options = {}) {
  const holder = heavy.acquireHeavyCheckSync({ project: cwd, run: 'long-check', env, kind: 'build', log: () => {}, ...options });
  t.after(() => holder.releaseSync());
  assert.ok(holder.slot, 'the case holds a place');
  return holder;
}
const places = (env) => fs.readdirSync(heavy.lockDirectory(env));

// DH-3205: exercise the actual Windows reader and CLI. This process started after the
// recorded holder, and stays alive throughout. No system process needs to end.
test('Windows gives a command the place of an earlier holder with the same process number', {
  skip: process.platform !== 'win32' && 'requires the Windows process creation time', timeout: 60000,
}, async (t) => {
  const prepare = () => {
    const f = fixture(), dir = heavy.lockDirectory(f.env), at = new Date(Date.now() - 40 * 60_000);
    delete f.env.HB_TEST_PROC_ROOT;
    const file = path.join(dir, heavy.slotName(1));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, slot: 1, pid: process.pid, start: null, project: 'sample', run: 'earlier', at }));
    fs.utimesSync(file, at, at);
    return f;
  };
  // Compare with the last affected public release when its exact local tree is available.
  // A shallow checkout still checks the current CLI. Never fetch a release for this test.
  const before = 'd523ca31488b6104e2132e68e7c856f5c2c8623f';
  const git = { cwd: import.meta.dirname, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 };
  if (spawnSync('git', ['--no-replace-objects', 'cat-file', '-e', before], { ...git, windowsHide: true }).status === 0) {
    const f = prepare();
    extractArchive(f.root, execFileSync('git', ['--no-replace-objects', '-C', '..', 'archive', before, 'bin', 'src', 'components', 'package.json'], { ...git, windowsHide: true }));
    const old = slot(t, { ...f, cli: path.join(f.root, 'bin/hb.mjs') }, '--', 'node', '--version');
    await old.until('stderr', WAITING);
    t.diagnostic('0.12.900 hb slot -- node --version: ' + old.out.stderr.trim());
    old.child.kill();
    await old.done;
  }
  const f = prepare();
  const result = await slot(t, f, '--', 'node', '--version').end();
  t.diagnostic('current hb slot -- node --version: ' + result.stdout.trim());
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), process.version);
  assert.match(result.stderr, /reclaimed slot 1/);
  assert.deepEqual(places(f.env), []);
});

test('a command behaves as if it had been started directly', async (t) => {
  const f = fixture();
  const run = slot(t, f, '--', ...NODE, 'stay', 'two words', '--short', '$HOME');
  await run.until('stdout', /^ran .*\n/m);
  assert.deepEqual(places(f.env), [heavy.slotName(1)], 'it holds a slot while it runs');
  const result = await run.end();
  assert.equal(result.status, 7, result.stderr);
  assert.equal(result.stderr, '');
  const { args, admitted, workers } = said(result.stdout);
  assert.deepEqual(args, ['stay', 'two words', '--short', '$HOME']);
  assert.equal(admitted, '1');
  assert.ok(Number(workers) >= 1, workers);
  assert.deepEqual(places(f.env), [], 'no place stays taken');
});

test('npm, a .cmd file on Windows, starts', async (t) => {
  const result = await slot(t, fixture(), '--', 'npm', '--version').end();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^\d+\.\d+\.\d+/);
});

test('the second of two commands waits for the only slot and says for what', async (t) => {
  const f = fixture();
  const first = slot(t, f, '--', ...NODE, 'stay');
  await first.until('stdout', /^ran /m);
  const second = slot(t, f, '--', ...NODE);
  await second.until('stderr', WAITING);
  assert.equal(second.out.stdout, '');
  assert.equal((await first.end()).status, 7);
  const result = await second.done;
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /admitted after/);
  said(result.stdout);
});

test('--short does not wait for a long check, but for a small place', async (t) => {
  const f = fixture();
  hold(t, f);
  const beside = await slot(t, f, '--short', '--', ...NODE).end();
  assert.equal(beside.stderr, '');
  assert.equal(said(beside.stdout).workers, '1');

  const env = heavy.smallPlaces(f.env);
  const small = Array.from({ length: Number(env.HB_HEAVY_CHECKS) }, () => hold(t, { ...f, env }, { short: true }));
  const waits = slot(t, f, '--short', '--', ...NODE);
  await waits.until('stderr', WAITING);
  assert.equal(waits.out.stdout, '');
  small[0].releaseSync();
  const result = await waits.done;
  assert.equal(result.status, 0, result.stderr);
  said(result.stdout);
});

test('inside an admitted check, and with the limit off, the command starts at once with its caller\'s environment', async (t) => {
  const f = fixture();
  hold(t, f);
  for (const [more, seen] of [[{ HB_HEAVY_ADMITTED: '1', HB_HEAVY_WORKERS: '5' }, ['1', '5']], [{ HB_HEAVY_CHECKS: '0' }, [undefined, undefined]]]) {
    for (const short of [[], ['--short']]) {
      const result = await slot(t, { ...f, env: { ...f.env, ...more } }, ...short, '--', ...NODE).end();
      assert.equal(result.stderr, '');
      const { admitted, workers } = said(result.stdout);
      assert.deepEqual([admitted, workers], seen);
    }
  }
});

test('where no place can be taken the command runs without one and says so', async (t) => {
  const inStore = fixture();
  fs.mkdirSync(inStore.env.HB_HOME);
  const noFolder = fixture();
  fs.writeFileSync(noFolder.env.HB_HOME, 'a file');
  for (const f of [{ ...inStore, cwd: inStore.env.HB_HOME }, noFolder]) {
    for (const short of [[], ['--short']]) {
      const result = await slot(t, f, ...short, '--', ...NODE).end();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(said(result.stdout).admitted, undefined);
      assert.match(result.stderr, /running without a slot/);
      assert.doesNotMatch(result.stderr, /^\s+at\s/m, 'no stack trace');
    }
  }
});

test('an interrupt ends the wait, and the command never runs', POSIX, async (t) => {
  const f = fixture();
  const held = hold(t, f);
  const waits = slot(t, f, '--', ...NODE);
  await waits.until('stderr', WAITING);
  waits.child.kill('SIGINT');
  const result = await waits.done;
  assert.equal(result.status, 130, result.stderr);
  assert.equal(result.stdout, '');
  held.releaseSync();
  const next = await slot(t, f, '--', ...NODE).end();
  assert.equal(next.stderr, '', 'nobody stands in line any more');
  said(next.stdout);
});

test('a stop signal ends the running command and gives its place back', POSIX, async (t) => {
  const f = fixture();
  const run = slot(t, f, '--', ...NODE, 'stay');
  await run.until('stdout', /^ran .*\n/m);
  run.child.kill('SIGTERM');
  const result = await run.done;
  assert.equal(result.status, 143, result.stderr);
  assert.throws(() => process.kill(said(result.stdout).pid, 0), { code: 'ESRCH' });
  const next = await slot(t, f, '--', ...NODE).end();
  assert.equal(next.stderr, '');
  said(next.stdout);
});

test('what a finished command left running is ended once another command waits', LINUX, async (t) => {
  const f = fixture({ HB_TEST_ORPHAN_GRACE_MS: '100', HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '300' });
  delete f.env.HB_TEST_PROC_ROOT;
  const leaves = path.join(f.root, 'leaves.mjs');
  fs.writeFileSync(leaves, `import { spawn } from 'node:child_process';
const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', windowsHide: true });
left.unref();
console.log('left ' + left.pid);
`);
  const first = await slot(t, f, '--', process.execPath, leaves).end();
  assert.equal(first.status, 0, first.stderr);
  const pid = Number(/^left (\d+)$/m.exec(first.stdout)[1]);
  const start = heavy.processStart(pid);
  t.after(() => { if (start !== null && heavy.processStart(pid) === start) process.kill(pid, 'SIGKILL'); });
  assert.notEqual(start, null, 'it outlived its command');
  const next = await slot(t, f, '--', ...NODE).end();
  assert.equal(next.status, 0, next.stderr);
  said(next.stdout);
  assert.match(next.stderr, new RegExp(`cleanup for run .* stopped pid ${pid}`));
});

test('a wrong call says how it goes', async (t) => {
  const f = fixture();
  for (const args of [[], ['--'], ['--short'], ['--short', '--'], ['--long', '--', ...NODE]]) {
    const result = await slot(t, f, ...args).end();
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, USAGE);
    assert.equal(result.stdout, '');
  }
  for (const args of [NODE, ['--short', ...NODE]]) {
    const result = await slot(t, f, ...args, '--short').end();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(said(result.stdout).args, ['--short']);
  }
  const missing = await slot(t, f, '--', 'hb-no-such-program', 'x').end();
  assert.equal(missing.status, 127, missing.stderr);
  assert.match(missing.stderr, /hb-no-such-program/);
  assert.deepEqual(places(f.env), []);
});

test('help prints the usage and an example', async (t) => {
  const f = fixture();
  for (const args of [['slot', '--help'], ['slot', '--short', '--help'], ['help', 'slot']]) {
    const result = await hb(t, f, ...args).end();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, USAGE);
    const help = result.stdout.replace(/\s+/g, ' ');
    assert.match(help, /any heavy command \(a test run, a compiler, a render, an export\).*one runs at a time.*--short is for short work only, because all projects.*without the helper program/);
    assert.doesNotMatch(help, /so test runs started by hand|--short is for a few named test files/);
    assert.match(result.stdout, /^example: hb slot --short -- /m);
  }
});
