// DH-166: a check that runs past its limit is ended and recorded as failed, on Windows and Linux. The gate runs in a
// temporary git repository with a 2 s limit. Each check is a small script that records the processes it starts, so every
// case ends only what this file started: each recorded pid, and only while its command line still holds the test's token.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const WINDOWS = process.platform === 'win32';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/harness/.shared';
const LIMIT = 2;
const LIMIT_TEXT = `timed out after ${LIMIT} s`;
// The check writes its records under <prefix>.<kind>: own (its pid), grandchild (a process it started), runs (one line a run).
const CHECK = `const fs = require('fs');
const { spawn } = require('child_process');
const [mode, prefix, token] = process.argv.slice(2);
const HOLD = 'setTimeout(() => {}, 120000)';
fs.appendFileSync(prefix + '.runs', 'run\\n');
fs.appendFileSync(prefix + '.own', process.pid + '\\n');
if (mode === 'tree') {
  const gc = spawn(process.execPath, ['-e', HOLD, token], { stdio: 'ignore', windowsHide: true });
  fs.appendFileSync(prefix + '.grandchild', gc.pid + '\\n');
  setTimeout(() => {}, 120000);
} else if (mode === 'loop') {
  fs.writeSync(1, 'started\\n');
  for (;;) {}
} else if (mode === 'stubborn') {
  // Exits with 0 once the gate's stop has begun (Windows cannot catch the stop, so it ends by force with another status).
  process.on('SIGTERM', () => setTimeout(() => process.exit(0), 500));
  setTimeout(() => {}, 120000);
} else if (mode === 'leak') {
  // Exits at once, but its grandchild holds the output open, so the gate waits for the close until the limit.
  const gc = spawn(process.execPath, ['-e', HOLD, token], { stdio: 'inherit', windowsHide: true });
  fs.appendFileSync(prefix + '.grandchild', gc.pid + '\\n');
  gc.unref();
}
`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits, bounded, for a process this file started to end. Right after a stop, a process can still be listed for a moment
// under load, so the assertion is made only once it is gone or the bound has passed; the bound is the failure.
async function ended(pid, what, ms = 15000) {
  const end = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() > end) return assert.fail(`${what} still runs (pid ${pid})`);
    await sleep(50);
  }
}
// The command line of a process, or '' when none can be read; it is read only to confirm a pid still runs this test's token.
function commandLine(pid) {
  if (!WINDOWS) {
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { return ''; }
  }
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8', windowsHide: true });
  return r.stdout ?? '';
}
// Ends one process this file started, by its own pid, and only while it still runs the token: a pid another program took is left alone.
function endOwn(pid, token) {
  if (!alive(pid) || !commandLine(pid).includes(token)) return;
  try { process.kill(pid); } catch { /* it ended on its own */ }
}
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number) : []);

describe('a check past its limit is ended and recorded as failed', () => {
  const token = randomBytes(8).toString('hex');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'gate-timeout-'));
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  const script = path.join(dir, 'check.cjs').replace(/\\/g, '/');
  const prefix = (name) => path.join(dir, name).replace(/\\/g, '/');
  const command = (mode, name) => `${WINDOWS ? '' : 'exec '}"${process.execPath}" "${script}" ${mode} "${prefix(name)}" ${token}`;
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  // Each run's output goes to files, not pipes: a grandchild that keeps a pipe open would hold spawnSync until it ends.
  let runs = 0;
  const run = (...step) => {
    const files = ['stdout', 'stderr'].map((n) => path.join(dir, `${n}-${runs}.txt`));
    runs += 1;
    const fds = files.map((f) => fs.openSync(f, 'w'));
    const began = Date.now();
    let r;
    try {
      r = spawnSync(process.execPath, [GATE, 'checks', out, ...step], { cwd: repo, stdio: ['ignore', ...fds], windowsHide: true, timeout: 30000 });
    } finally {
      for (const fd of fds) fs.closeSync(fd);
    }
    return { status: r.status, ms: Date.now() - began, stdout: fs.readFileSync(files[0], 'utf8'), stderr: fs.readFileSync(files[1], 'utf8') };
  };
  const entries = () => JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8'));
  const entry = (name) => entries().find((e) => e.name === name);
  const pidsOf = (name) => ({ own: lines(`${prefix(name)}.own`), grandchild: lines(`${prefix(name)}.grandchild`) });
  const NAMES = ['tree', 'loop', 'leak', 'stubborn'];
  let first;
  const ownAfterFirst = {};

  before(() => {
    fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
    fs.mkdirSync(out);
    fs.writeFileSync(script, CHECK);
    git('init', '-q');
    fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
    fs.writeFileSync(path.join(repo, SHARED, 'checks.json'), JSON.stringify({ tree: command('tree', 'tree'), loop: command('loop', 'loop'), leak: command('leak', 'leak'), stubborn: command('stubborn', 'stubborn'), marker: command('pass', 'marker') }));
    fs.writeFileSync(path.join(repo, SHARED, 'identity.json'), JSON.stringify({ release: 'r1' }));
    fs.writeFileSync(path.join(repo, SHARED, 'check-limit.json'), JSON.stringify({ seconds: LIMIT }));
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    first = run('verify');
    for (const n of NAMES) ownAfterFirst[n] = lines(`${prefix(n)}.own`).at(-1);
    ownAfterFirst.grandchildTree = lines(`${prefix('tree')}.grandchild`).at(-1);
  });

  // Ends whatever this file started, by pid and token; a process that has already ended is skipped.
  after(() => {
    for (const name of NAMES) {
      const { own, grandchild } = pidsOf(name);
      for (const pid of [...own, ...grandchild]) endOwn(pid, token);
    }
  });

  test('a1: a check past its limit is recorded as timed out, its own process ends, and the gate fails in time', async () => {
    assert.equal(first.status, 1, first.stderr);
    assert.ok(first.ms < 30000, `the gate took ${first.ms} ms`);
    const tree = entry('tree');
    assert.equal(tree.exitCode, null);
    assert.equal(tree.timedOut, true);
    assert.equal(tree.reason, LIMIT_TEXT);
    assert.match(first.stdout, /^FAIL tree /m);
    assert.match(first.stdout, new RegExp(LIMIT_TEXT));
    assert.match(fs.readFileSync(tree.log, 'utf8'), new RegExp(LIMIT_TEXT));
    await ended(ownAfterFirst.tree, 'the check process');
  });

  test('a1: the other checks still ran after the timed-out one', () => {
    assert.equal(entry('loop').timedOut, true);
    assert.equal(entry('marker').exitCode, 0);
    assert.equal(lines(`${prefix('marker')}.runs`).length, 1);
  });

  test('a2: on Windows, a grandchild of a timed-out check is gone too', { skip: !WINDOWS && 'Linux: a child of a timed-out check keeps running until it ends or the run stops (DH-166 Open Questions; DH-160)' }, async () => {
    await ended(ownAfterFirst.grandchildTree, 'the grandchild');
  });

  test('b: a check that loops is ended and recorded the same way; its log keeps the line it wrote before the loop', async () => {
    const loop = entry('loop');
    assert.equal(loop.exitCode, null);
    assert.equal(loop.timedOut, true);
    assert.equal(loop.reason, LIMIT_TEXT);
    assert.match(fs.readFileSync(loop.log, 'utf8'), /^started$/m);
    await ended(ownAfterFirst.loop, 'the looping process');
  });

  // The gate records the result only once the check's own exit is seen. A check that exits 0 on the stop must still be
  // recorded as timed out with exitCode null: a close that settled the result first would keep its 0 (or Windows' 1).
  test('e: a check that exits with its own status when the stop reaches it is still recorded as timed out', async () => {
    const stubborn = entry('stubborn');
    assert.equal(stubborn.exitCode, null);
    assert.equal(stubborn.timedOut, true);
    assert.equal(stubborn.reason, LIMIT_TEXT);
    await ended(ownAfterFirst.stubborn, 'the stubborn check process');
  });

  test('d: a check that exits on its own is not ended by the limit and keeps its own status', () => {
    const leak = entry('leak');
    assert.equal(leak.exitCode, 0);
    assert.equal('timedOut' in leak, false);
    assert.equal(leak.reason, undefined);
  });

  test('c: checks --reuse does not reuse a timed-out result', () => {
    const second = run('verify', '--reuse');
    assert.equal(second.status, 1, second.stderr);
    assert.doesNotMatch(second.stdout, /reused from/);
    assert.equal(lines(`${prefix('tree')}.runs`).length, 2, 'the timed-out check did not run again');
    assert.equal(lines(`${prefix('loop')}.runs`).length, 2, 'the looping check did not run again');
    assert.equal(entry('tree').reused, false);
  });
});
