// DH-166: a check that runs past its limit is ended and recorded as failed, on Windows and Linux. The gate runs in a
// temporary git repository with a 0.5 s limit. Each check is a small script that records the processes it starts, so every
// case ends only what this file started: each recorded pid, and only while its command line still holds the test's token.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readPs } from '../components/backlog/lib/process-tree.mjs';
import { TEST_TMP } from './temp-root.mjs';

const WINDOWS = process.platform === 'win32';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
const LIMIT = 0.5;
// The supervisor's grace above the 200 ms its stubborn case needs between the stop and its own exit; this case is the
// stop path under test, so it keeps a grace instead of the 0 the other fixtures set.
const GRACE = 500;
const LIMIT_TEXT = `timed out after ${LIMIT} s`;
// This progress bound covers check startup, the 500 ms supervisor grace and the 500 ms output drain. LIMIT governs check
// execution, not that full lifecycle; an excessive drain must still fail even while the detached grandchild is alive.
// The grandchild holds the output for 120 s, so 30 s leaves a slow start on a busy machine its room and still fails a wait for it.
const LEAK_PROGRESS_MS = 30000;
// A gate run fails in time when it returns before any process the checks leave holds for 120 s. The bound has room for
// eight checks that start slowly under the suite's own load, since each limit starts only once its check is ready.
const GATE_MS = 90000;
// Both platforms exercise a real shell -> check -> grandchild tree.
const TREE = 'tree';
// The check writes its records under <prefix>.<kind>: own (its pid), grandchild (a process it started), runs (one line a run).
const CHECK = `const fs = require('fs');
const { spawn } = require('child_process');
const [mode, prefix, token] = process.argv.slice(2);
const HOLD = 'setTimeout(() => {}, 120000)';
// The gate starts the limit once this file exists (HB_TEST_CHECK_READY): the check has recorded what the test reads.
const ready = () => fs.writeFileSync(prefix + '.ready', '');
fs.appendFileSync(prefix + '.runs', 'run\\n');
fs.appendFileSync(prefix + '.own', process.pid + '\\n');
if (mode === 'tree' || mode === 'sleep') {
  if (mode === 'tree') {
    const gc = spawn(process.execPath, ['-e', HOLD, token], { stdio: 'ignore', windowsHide: true });
    fs.appendFileSync(prefix + '.grandchild', gc.pid + '\\n');
  }
  ready();
  setTimeout(() => {}, 120000);
} else if (mode === 'loop') {
  fs.writeSync(1, 'started\\n');
  ready();
  for (;;) {}
} else if (mode === 'stubborn') {
  // Exits with 0 once the gate's stop has begun (Windows cannot catch the stop, so it ends by force with another status).
  process.on('SIGTERM', () => setTimeout(() => process.exit(0), 200));
  ready();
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
  ready();
} else if (mode === 'leak') {
  // Exits at once, but its grandchild holds the output open: the gate must not wait for that output to close. The
  // grandchild is detached, because on Windows a child without it dies with this process and holds nothing open.
  const gc = spawn(process.execPath, ['-e', HOLD, token], { stdio: 'inherit', windowsHide: true, detached: true });
  fs.appendFileSync(prefix + '.grandchild', gc.pid + '\\n');
  gc.unref();
}
`;
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number) : []);

// Reads a process's command line: { gone } when no such process is listed, { line } when it is read, else { why }.
function commandLine(pid) {
  if (process.platform === 'darwin') {
    const line = readPs(['-ww', '-p', String(pid), '-o', 'command='])?.trim();
    if (line) return { line };
    return alive(pid) ? { why: 'ps could not read the command line' } : { gone: true };
  }
  if (!WINDOWS) {
    try {
      const line = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
      return line ? { line } : { why: 'its command line is empty' };
    } catch (e) {
      return e.code === 'ENOENT' ? { gone: true } : { why: `/proc/${pid}/cmdline: ${e.code}` };
    }
  }
  return psLine(`$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if (-not $p) { exit 3 }; $p.CommandLine`);
}
// Runs a PowerShell script that ends 0 with a command line, or 3 when the query lists no such process. Errors stop the
// script with another status, so a query that fails is never taken for a process that is gone (DH-166 F1).
function psLine(script) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], { encoding: 'utf8', windowsHide: true });
  if (r.error) return { why: `PowerShell did not start: ${r.error.message}` };
  if (r.status === 3) return { gone: true };
  if (r.status !== 0) return { why: `the CIM query exited ${r.status}: ${r.stderr.trim()}` };
  const line = r.stdout.trim();
  return line ? { line } : { why: 'the CIM query returned no command line' };
}
// 'gone'; 'running' (its command line holds the token); 'reused' (its command line is another program's); 'unknown' (its
// command line could not be read, so it cannot be told apart from a live check).
const classify = (r, token) => (r.gone ? 'gone' : r.why !== undefined ? 'unknown' : r.line.includes(token) ? 'running' : 'reused');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
// The identity of a pid this file started, read now. A pid that was never recorded is 'none', which is not counted as ended.
// Only a live pid has its command line read: a pid that does not exist is gone, and the read costs seconds on Windows.
function identity(pid, token) {
  if (pid === undefined) return { state: 'none' };
  if (!alive(pid)) return { pid, state: 'gone' };
  const r = commandLine(pid);
  return { pid, state: classify(r, token), line: r.line, why: r.why };
}
// Ends one process this file started, by its own pid, and only while it still runs the token: a pid another program took is left alone.
function endOwn(pid, token) {
  if (identity(pid, token).state !== 'running') return;
  try { process.kill(pid); } catch { /* it ended on its own */ }
}

test('classify: a pid is gone only when it is not listed or its readable command line is another program\'s; an unreadable one is unknown', () => {
  assert.equal(classify({ gone: true }, 'tok'), 'gone');
  assert.equal(classify({ why: 'its command line is empty' }, 'tok'), 'unknown');
  assert.equal(classify({ line: 'node check.cjs tok' }, 'tok'), 'running');
  assert.equal(classify({ line: 'other-program --flag' }, 'tok'), 'reused');
});

test('psLine: a query that fails is not taken for a process that is gone, though the script would otherwise exit 3', { skip: !WINDOWS && 'Windows only: the command line is read through PowerShell' }, () => {
  // The error leaves $p empty, so without ErrorActionPreference Stop the script reaches exit 3, the code for an unlisted process.
  const r = psLine('Write-Error "query failed"; if (-not $p) { exit 3 }');
  assert.equal(r.gone, undefined);
  assert.match(r.why, /query failed/);
});

describe('a check past its limit is ended and recorded as failed', () => {
  const token = randomBytes(8).toString('hex');
  // Fails unless the pid this file started is confirmed ended. A live pid whose command line cannot be read is not confirmed.
  const assertEnded = (who, what) => {
    if (who.state === 'none') assert.fail(`${what}: no process was recorded`);
    if (who.state === 'running') assert.fail(`${what} still runs when the gate returns (pid ${who.pid}): ${who.line}`);
    if (who.state === 'unknown') assert.fail(`${what} could not be confirmed ended: pid ${who.pid}: ${who.why}`);
  };
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'gate-timeout-'));
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  const script = path.join(dir, 'check.cjs').replace(/\\/g, '/');
  const prefix = (name) => path.join(dir, name).replace(/\\/g, '/');
  // A probe is given the prefix of the check it watches as its fourth argument.
  const command = (mode, name, watched = '') => `"${process.execPath}" "${script}" ${mode} "${prefix(name)}" ${token}${watched ? ` "${prefix(watched)}"` : ''}`;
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
    const began = performance.now();
    let r;
    try {
      r = spawnSync(process.execPath, [GATE, 'checks', out, ...step], { cwd: repo, env: { ...process.env, HB_TEST_CHECK_READY: dir, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: String(GRACE) }, stdio: ['ignore', ...fds], windowsHide: true, timeout: GATE_MS });
    } finally {
      for (const fd of fds) fs.closeSync(fd);
    }
    return { status: r.status, ms: Math.round(performance.now() - began), stdout: fs.readFileSync(files[0], 'utf8'), stderr: fs.readFileSync(files[1], 'utf8') };
  };
  const entries = () => JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8'));
  const entry = (name) => entries().find((e) => e.name === name);
  const pidsOf = (name) => ({ own: lines(`${prefix(name)}.own`), grandchild: lines(`${prefix(name)}.grandchild`) });
  const NAMES = ['tree', 'loop', 'leak', 'stubborn'];
  let first;
  // What each watched check and grandchild were doing when the next check started.
  const seen = {};
  // Each process's identity, read the moment the gate returns (DH-166 F1): a process that ends later was not the gate's doing.
  const at = {};

  before(() => {
    fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
    fs.mkdirSync(out);
    fs.writeFileSync(script, CHECK);
    git('init', '-q');
    fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
    fs.writeFileSync(path.join(repo, SHARED, 'checks.json'), JSON.stringify({ tree: command(TREE, 'tree'), probe: command('probe', 'probe', 'tree'), loop: command('loop', 'loop'), 'probe-loop': command('probe', 'probe-loop', 'loop'), leak: command('leak', 'leak'), 'probe-leak': command('probe', 'probe-leak', 'leak'), stubborn: command('stubborn', 'stubborn'), 'probe-stubborn': command('probe', 'probe-stubborn', 'stubborn'), marker: command('pass', 'marker') }));
    fs.writeFileSync(path.join(repo, SHARED, 'identity.json'), JSON.stringify({ release: 'r1' }));
    fs.writeFileSync(path.join(repo, SHARED, 'check-limit.json'), JSON.stringify({ seconds: LIMIT }));
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    first = run('verify');
    const last = (name, kind) => lines(`${prefix(name)}.${kind}`).at(-1);
    at.tree = identity(last('tree', 'own'), token);
    at.loop = identity(last('loop', 'own'), token);
    at.stubborn = identity(last('stubborn', 'own'), token);
    at.grandchild = identity(last('tree', 'grandchild'), token);
    at.leakGrandchild = identity(last('leak', 'grandchild'), token);
    // Each watched check is followed by a probe that records its processes when the next check starts (DH-166 F2).
    // Without a probe's record the gate never reached that check: the gate's output says why.
    for (const [name, probe] of [['tree', 'probe'], ['loop', 'probe-loop'], ['leak', 'probe-leak'], ['stubborn', 'probe-stubborn']]) {
      if (!fs.existsSync(`${prefix(probe)}.seen`)) throw new Error(`the check after ${name} did not start (gate status ${first.status}, ${first.ms} ms):\n${first.stdout.slice(-1500)}\n${first.stderr.slice(-1500)}\n${probe} log: ${fs.existsSync(path.join(out, `check-${probe}.log`)) ? fs.readFileSync(path.join(out, `check-${probe}.log`), 'utf8') : 'none'}`);
      seen[name] = fs.readFileSync(`${prefix(probe)}.seen`, 'utf8');
    }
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
    assert.match(seen.tree, /^own gone$/m, `the next check started while the timed-out check ran:\n${seen.tree}`);
    assertEnded(at.tree, 'the check process');
  });

  test('a1: a check past its limit is recorded as timed out, and the gate fails in time', () => {
    assert.equal(first.status, 1, first.stderr);
    assert.ok(first.ms < GATE_MS, `the gate took ${first.ms} ms`);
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

  test('a2: a grandchild of a timed-out shell check is gone before the next check starts and when the gate returns', () => {
    assert.match(seen.tree, /^grandchild gone$/m, `the grandchild ran when the next check started:\n${seen.tree}`);
    assertEnded(at.grandchild, 'the grandchild');
  });

  test('b: a check that loops is ended and recorded the same way; its log keeps the line it wrote before the loop', () => {
    const loop = entry('loop');
    assert.equal(loop.exitCode, null);
    assert.equal(loop.timedOut, true);
    assert.equal(loop.reason, LIMIT_TEXT);
    assert.match(fs.readFileSync(loop.log, 'utf8'), /^started$/m);
    assert.match(seen.loop, /^own gone$/m, `the next check started while the looping check ran:\n${seen.loop}`);
    assertEnded(at.loop, 'the looping process');
  });

  // The gate records the result only once the check's own exit is seen. A check that exits 0 on the stop must still be
  // recorded as timed out with exitCode null: a close that settled the result first would keep its 0 (or Windows' 1).
  test('e: a check that exits with its own status when the stop reaches it is still recorded as timed out', () => {
    const stubborn = entry('stubborn');
    assert.equal(stubborn.exitCode, null);
    assert.equal(stubborn.timedOut, true);
    assert.equal(stubborn.reason, LIMIT_TEXT);
    assert.match(seen.stubborn, /^own gone$/m, `the next check started while the stubborn check ran:\n${seen.stubborn}`);
    assertEnded(at.stubborn, 'the stubborn check process');
  });

  // The inherited pipe: the check exits, its grandchild keeps the output open. The gate reads what is in the pipes for a
  // moment and moves on; it does not wait for the close, which would hold the next check until the limit.
  test('d: a check that exits on its own is not ended by the limit, keeps its own status, and does not wait for its output to close', () => {
    const leak = entry('leak');
    assert.equal(leak.exitCode, 0);
    assert.equal('timedOut' in leak, false);
    assert.equal(leak.reason, undefined);
    assert.ok(leak.durationMs < LEAK_PROGRESS_MS, `the leak check delayed progress for ${leak.durationMs} ms (limit ${LEAK_PROGRESS_MS} ms)`);
    assert.match(seen.leak, /^own gone$/m, `the leak check still ran when the next check started:\n${seen.leak}`);
    assert.match(seen.leak, /^grandchild alive$/m, `the detached grandchild did not hold the output when the next check started:\n${seen.leak}`);
    assert.equal(at.leakGrandchild.state, 'running', `the recorded grandchild's identity was not still live when the gate returned: ${JSON.stringify(at.leakGrandchild)}`);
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
