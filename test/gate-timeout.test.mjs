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
} else if (mode === 'probe') {
  // Runs as the check after the timed-out one: records whether that check's own process and its grandchild still run
  // at the moment the gate starts this check (argv 4 is the watched check's prefix).
  const watched = process.argv[5];
  // A pid that something holds counts as alive. A reused pid can only make this record say alive, so the ordering check
  // fails rather than passes; the probe stays quick, because it has a limit of its own.
  const state = (pid) => { try { process.kill(pid, 0); return 'alive'; } catch (e) { return e.code === 'EPERM' ? 'alive' : 'gone'; } };
  const last = (file) => fs.readFileSync(file, 'utf8').trim().split('\\n').pop();
  const own = state(Number(last(watched + '.own')));
  const grand = fs.existsSync(watched + '.grandchild') ? state(Number(last(watched + '.grandchild'))) : 'none';
  fs.writeFileSync(prefix + '.seen', 'own ' + own + '\\ngrandchild ' + grand + '\\n');
} else if (mode === 'leak') {
  // Exits at once, but its grandchild holds the output open, so the gate waits for the close until the limit.
  const gc = spawn(process.execPath, ['-e', HOLD, token], { stdio: 'inherit', windowsHide: true });
  fs.appendFileSync(prefix + '.grandchild', gc.pid + '\\n');
  gc.unref();
}
`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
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
// What a pid this file started is doing now: 'gone'; 'reused' (alive, and its command line is another program's); 'running'
// (alive, and it runs this test's token); 'unknown' (alive, but its command line cannot be read, so it cannot be told apart).
const verdict = (isAlive, line, token) => (!isAlive ? 'gone' : !line ? 'unknown' : line.includes(token) ? 'running' : 'reused');

test('verdict: a live pid whose command line cannot be read is unknown, not gone; only a confirmed other command line is reused', () => {
  assert.equal(verdict(false, '', 'tok'), 'gone');
  assert.equal(verdict(true, '', 'tok'), 'unknown');
  assert.equal(verdict(true, 'node check.cjs tok', 'tok'), 'running');
  assert.equal(verdict(true, 'other-program --flag', 'tok'), 'reused');
});

describe('a check past its limit is ended and recorded as failed', () => {
  const token = randomBytes(8).toString('hex');
  // Fails when the pid this file started still runs the token; the message names what runs under that pid now.
  // Fails for a pid that still runs this test's token, and for a live pid whose command line cannot be read: such a pid
  // cannot be told from a live check, so it is not counted as ended.
  const assertEnded = (pid, what) => {
    const isAlive = alive(pid);
    const line = isAlive ? commandLine(pid) : '';
    const v = verdict(isAlive, line, token);
    if (v === 'running') assert.fail(`${what} still runs when the gate returns (pid ${pid}): ${line}`);
    if (v === 'unknown') assert.fail(`${what} may still run: pid ${pid} is alive and its command line could not be read`);
  };
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'gate-timeout-'));
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  const script = path.join(dir, 'check.cjs').replace(/\\/g, '/');
  const prefix = (name) => path.join(dir, name).replace(/\\/g, '/');
  // A probe is given the prefix of the check it watches as its fourth argument.
  const command = (mode, name, watched = '') => `${WINDOWS ? '' : 'exec '}"${process.execPath}" "${script}" ${mode} "${prefix(name)}" ${token}${watched ? ` "${prefix(watched)}"` : ''}`;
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
  let seen = '';
  const ownAfterFirst = {};

  before(() => {
    fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
    fs.mkdirSync(out);
    fs.writeFileSync(script, CHECK);
    git('init', '-q');
    fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
    fs.writeFileSync(path.join(repo, SHARED, 'checks.json'), JSON.stringify({ tree: command('tree', 'tree'), probe: command('probe', 'probe', 'tree'), loop: command('loop', 'loop'), leak: command('leak', 'leak'), stubborn: command('stubborn', 'stubborn'), marker: command('pass', 'marker') }));
    fs.writeFileSync(path.join(repo, SHARED, 'identity.json'), JSON.stringify({ release: 'r1' }));
    fs.writeFileSync(path.join(repo, SHARED, 'check-limit.json'), JSON.stringify({ seconds: LIMIT }));
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    first = run('verify');
    // Without the probe's record the gate never reached the next check: its output says why.
    if (!fs.existsSync(`${prefix('probe')}.seen`)) throw new Error(`the next check did not start (gate status ${first.status}, ${first.ms} ms):\n${first.stdout.slice(-1500)}\n${first.stderr.slice(-1500)}\nprobe log: ${fs.existsSync(path.join(out, 'check-probe.log')) ? fs.readFileSync(path.join(out, 'check-probe.log'), 'utf8') : 'none'}`);
    seen = fs.readFileSync(`${prefix('probe')}.seen`, 'utf8');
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

  // The gate starts the next check only after the timed-out check's own process has exited (DH-166 F1): the probe reads
  // the state at its own start, before any wait.
  test('a1: the next check starts only after the timed-out check has ended, and its own process is gone when the gate returns', () => {
    assert.match(seen, /^own gone$/m, `the next check started while the timed-out check ran:\n${seen}`);
    assertEnded(ownAfterFirst.tree, 'the check process');
  });

  test('a1: a check past its limit is recorded as timed out, and the gate fails in time', () => {
    assert.equal(first.status, 1, first.stderr);
    assert.ok(first.ms < 30000, `the gate took ${first.ms} ms`);
    const tree = entry('tree');
    assert.equal(tree.exitCode, null);
    assert.equal(tree.timedOut, true);
    assert.equal(tree.reason, LIMIT_TEXT);
    assert.match(first.stdout, /^FAIL tree /m);
    assert.match(first.stdout, new RegExp(LIMIT_TEXT));
    assert.match(fs.readFileSync(tree.log, 'utf8'), new RegExp(LIMIT_TEXT));
  });

  test('a1: the other checks still ran after the timed-out one', () => {
    assert.equal(entry('loop').timedOut, true);
    assert.equal(entry('marker').exitCode, 0);
    assert.equal(lines(`${prefix('marker')}.runs`).length, 1);
  });

  test('a2: on Windows, a grandchild of a timed-out check is gone too, when the gate returns and when the next check starts', { skip: !WINDOWS && 'Linux: a child of a timed-out check keeps running until it ends or the run stops (DH-166 Open Questions; DH-160)' }, () => {
    assert.match(seen, /^grandchild gone$/m, `the grandchild ran when the next check started:\n${seen}`);
    assertEnded(ownAfterFirst.grandchildTree, 'the grandchild');
  });

  test('b: a check that loops is ended and recorded the same way; its log keeps the line it wrote before the loop', () => {
    const loop = entry('loop');
    assert.equal(loop.exitCode, null);
    assert.equal(loop.timedOut, true);
    assert.equal(loop.reason, LIMIT_TEXT);
    assert.match(fs.readFileSync(loop.log, 'utf8'), /^started$/m);
    assertEnded(ownAfterFirst.loop, 'the looping process');
  });

  // The gate records the result only once the check's own exit is seen. A check that exits 0 on the stop must still be
  // recorded as timed out with exitCode null: a close that settled the result first would keep its 0 (or Windows' 1).
  test('e: a check that exits with its own status when the stop reaches it is still recorded as timed out', () => {
    const stubborn = entry('stubborn');
    assert.equal(stubborn.exitCode, null);
    assert.equal(stubborn.timedOut, true);
    assert.equal(stubborn.reason, LIMIT_TEXT);
    assertEnded(ownAfterFirst.stubborn, 'the stubborn check process');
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
