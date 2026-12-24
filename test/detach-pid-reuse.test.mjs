import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { fixture } from './launch-fixture.mjs';
import { freshRunStart, launchDetached } from '../src/detach.mjs';
import { deliveryLinesOf, launchLine, resolveTaskLaunch } from '../src/archon.mjs';
import { beginTaskAttempt, handoffTaskAttempt, takeTaskLaunchLock } from '../src/task-launch.mjs';

// Gate both status replies on the supervisor processing the print, not on a delay.
function engine(real, guess, print) {
  const fs = require('fs');
  const f = name => require('path').join(__dirname, name);
  const mark = (name, text = '') => fs.writeFileSync(f(name), text);
  const has = name => fs.existsSync(f(name));
  const when = (ready, act) => {
    const timer = setTimeout(() => { throw Error('missing event: ' + ready); }, 20000);
    const watcher = fs.watch(__dirname, check);
    const recheck = setInterval(check, 250); // Watches can miss a change.
    function check() { if (ready()) { clearTimeout(timer); clearInterval(recheck); watcher.close(); act(); } }
    check();
  };
  if (process.argv.includes('--supervise')) {
    process.on('exit', () => mark('ended'));
    const write = fs.writeSync;
    fs.writeSync = function (fd, data, ...args) {
      if (fd === 1 && String(data).includes('.jsonl')) queueMicrotask(() => mark('printed'));
      if (fd === 1 && String(data).startsWith('spend ') && !has('next')) mark('stale');
      return write(fd, data, ...args);
    };
  }
  if (!process.execPath.replaceAll('\\', '/').includes('/tools/archon/')) return;
  require('module').runMain = () => {};
  const [cmd, arg, ...opts] = process.argv.slice(2);
  const send = value => { fs.writeSync(1, JSON.stringify(value)); process.exit(); };
  if (cmd === 'run') {
    mark('child.tmp', JSON.stringify({ workflow_name: arg, status: 'running', started_at: new Date().toISOString(),
      metadata: { execution_owner: { host: require('os').hostname(), pid: process.pid } } }));
    fs.renameSync(f('child.tmp'), f('child'));
    if (print) {
      fs.writeSync(1, 'logs/' + real.slice(0, 8));
      when(() => has('verbose') && has('confirm'), () => fs.writeSync(1, real.slice(8) + '.jsonl\n'));
    }
    when(() => has('finish'), () => process.exit());
    return;
  }
  const row = has('child') && JSON.parse(fs.readFileSync(f('child')));
  if (cmd === 'status' || !row) send({ runs: [], total: 0 });
  if (cmd === 'runs') {
    const owner = row.metadata.execution_owner;
    const bad = [{ status: 'completed', started_at: '2001-01-01T00:00:00Z' }, { status: 'completed' },
      { workflow_name: 'other' }, { started_at: null }, { started_at: 'invalid' }, { started_at: '2001-01-01T00:00:00Z' },
      ...[{ host: 'elsewhere' }, { pid: owner.pid + 1 }].map(change => ({ metadata: { execution_owner: { ...owner, ...change } } }))];
    const i = has('index') ? Number(fs.readFileSync(f('index'))) : 0;
    mark('index', String(i + 1));
    const rejected = { ...row, id: guess, ...bad[i] };
    const runs = print ? [{ ...row, id: guess }] : i < bad.length ? [rejected]
      : [{ ...row, id: real }, { ...rejected, status: i === bad.length ? 'running' : 'completed' }];
    send({ runs, total: runs.length });
  }
  if (cmd !== 'get' || ![guess, real].includes(arg)) process.exit(1);
  const reply = () => send({ ...row, id: arg });
  if (!print) reply();
  const verbose = opts.includes('--verbose');
  if (verbose && has('verbose')) { if (!has('next')) mark('next', arg); reply(); }
  mark(verbose ? 'verbose' : 'confirm');
  when(() => has('printed'), reply);
}

async function exercise(t, print) {
  const { f, p, mark, wait, shim, nodeOptions } = fixture(t, 0);
  const real = randomUUID(), guess = randomUUID();
  fs.writeFileSync(shim, `(${engine})('${real}', '${guess}', ${print})`);
  const env = { HB_HOME: f('home'), ARCHON_HOME: f('archon'), NODE_OPTIONS: nodeOptions };
  const old = { ...process.env };
  const unref = t.mock.method(ChildProcess.prototype, 'unref');
  Object.assign(process.env, env);
  try {
    const result = await launchDetached(p, 'hornbook-groom', 'x', { noWorktree: true,
      timing: { spendMs: 80, pollMs: 30, heartbeatMs: 30000, confirmMs: 30000, readMs: 25000 } });
    assert.ok(result.started, result.error);
    if (print) await wait('next');
    return { real, guess, p, f, started: result.started };
  } finally {
    for (const key of Object.keys(env)) if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
    mark('finish');
    // Windows launches the supervisor directly. POSIX launches a stager that exits first.
    const script = fileURLToPath(new URL('../src/detach.mjs', import.meta.url));
    const launcher = unref.mock.calls.find(call => call.this.spawnargs.includes(script))?.this;
    const cleanup = [];
    if (fs.existsSync(f('child'))) {
      assert.ok(launcher, 'missing detached launcher');
      cleanup.push(wait('ended'));
    }
    if (launcher && launcher.exitCode === null && launcher.signalCode === null) {
      cleanup.push(new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('missing launcher exit: ' + launcher.pid)), 45000);
        launcher.once('exit', () => { clearTimeout(timer); resolve(); });
      }));
    }
    await Promise.all(cleanup);
  }
}

test('reused pid: a run can start at launch, but not before its owner', () => {
  const start = '2026-12-19T12:00:00.050Z';
  const at = Date.parse(start);
  assert.ok(freshRunStart(start, at, at));
  assert.equal(freshRunStart(start, at, at + 1), false);
  assert.equal(freshRunStart(start, at + 1), false);
  assert.equal(freshRunStart('2027-02-30T12:00:00.050Z', at), false);
});

test('reused pid: skip each ineligible row and ambiguous active pair before confirming', async t => {
  const { started, real } = await exercise(t, false);
  assert.equal(started.run, real);
});

test('printed id wins during confirmation and spend switches after a stale response', async t => {
  const { started, real, guess, p, f } = await exercise(t, true);
  await t.test('printed id wins', () => {
    assert.equal(started.run, real);
    assert.equal(launchLine(p, r => r.launch === started.launch).run, real);
    assert.equal(launchLine(p, r => r.run === guess), null);
  });
  await t.test('spend switches', () => {
    assert.equal(fs.readFileSync(f('next'), 'utf8'), real);
    assert.equal(fs.existsSync(f('stale')), false);
  });
});

test('saved attempt', async t => {
  const { p, f } = fixture(t, 0);
  const task = 'DH-1', workflow = 'hornbook-task', real = randomUUID(), old = randomUUID();
  const attempt = beginTaskAttempt(p, task, workflow, task, [], f('log'));
  handoffTaskAttempt(attempt, process.pid, true);
  fs.writeFileSync(attempt.log, `logs/${real}.jsonl`);
  const row = { id: real, user_message: task, workflow_name: workflow, status: 'completed',
    metadata: { execution_owner: { pid: process.pid, host: os.hostname() } } };
  const resolve = rows => resolveTaskLaunch(p, task, 'codex:w1', () => rows, { named: old });
  const collision = { ...row, id: old, user_message: 'DH-2' };
  await t.test('unresolved: preserve and retry', () => {
    for (const rows of [[collision], [row, { ...row, id: old }], [row, { ...collision, user_message: null }],
      [row, { ...collision, status: 'running' }]]) {
      const { pending } = resolve(rows);
      assert.match(pending, /preserve.*verify.*retry hb deliver/i);
      assert.ok(fs.existsSync(attempt.file));
    }
  });
  assert.equal(resolve([row, collision]).row?.id, real);
  assert.equal(resolve([]).pending, undefined);
  // Exercise the other task's real exclusive admission against the same saved evidence.
  const retry = beginTaskAttempt(p, task, workflow, task, [], attempt.log);
  handoffTaskAttempt(retry, process.pid, true);
  const release = takeTaskLaunchLock(p, 'DH-2', 'codex:w1', 'delivery', { remainingMs: () => 30000, read(dir, args) {
    assert.equal(dir, p);
    assert.deepEqual(args, ['workflow', 'runs', ...(args.includes('--all') ? ['--all'] : []), '--limit', '1000']);
    return { runs: [row, collision], total: 2 };
  } });
  release();
  assert.equal(fs.existsSync(retry.file), false);
});

// DH-2646 (issue #338): Archon ended the run before any process claimed it, and its ID never reached the launch log.
test('a start that ended before its first step frees the task', async t => {
  const { p, f } = fixture(t, 0);
  const task = 'DH-1', workflow = 'hornbook-task';
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  t.after(() => child.kill());
  await once(child, 'spawn');
  const attempt = beginTaskAttempt(p, task, workflow, task, [], f('log'));
  handoffTaskAttempt(attempt, child.pid, true);
  const saved = fs.readFileSync(attempt.file);
  const row = { id: randomUUID(), user_message: task, workflow_name: workflow, status: 'failed', metadata: { stop_reason: { reason: 'launch_failed' } } };
  const resolve = rows => resolveTaskLaunch(p, task, 'codex:w1', () => rows);
  const refused = (rows, why) => {
    assert.match(resolve(rows).pending ?? '', /may still register/, why);
    assert.ok(fs.existsSync(attempt.file), why);
  };
  refused([row], 'the launch process still runs');
  child.stdin.end();
  await once(child, 'exit');
  const other = { ...row, id: randomUUID() };
  refused([row, other], 'two runs carry the message');
  refused([{ ...row, status: 'running' }], 'the run has not ended');
  refused([{ ...row, metadata: { execution_owner: { host: os.hostname(), pid: child.pid + 1 } } }], 'another process claimed the run');
  refused([{ ...row, metadata: undefined }], 'the listing does not say whether a process claimed the run');
  refused([{ ...row, attributionUnknown: true }], 'the run may belong to another project');
  refused([row, { ...other, user_message: null, status: 'running', possibleConflict: true }], 'an active run of an unknown task');
  fs.writeFileSync(attempt.log, `logs/${other.id}.jsonl`);
  refused([row], 'the log names another run');
  fs.rmSync(attempt.log);
  const state = resolve([row]);
  assert.equal(state.pending, undefined);
  assert.equal(state.row.id, row.id);
  assert.equal(fs.existsSync(attempt.file), false);
  // The delivery of another task meets the same saved attempt.
  fs.writeFileSync(attempt.file, saved);
  takeTaskLaunchLock(p, 'DH-2', 'codex:w1', 'delivery', { remainingMs: () => 30000, read: () => ({ runs: [row], total: 1 }) })();
  assert.equal(fs.existsSync(attempt.file), false);
});

test('a corrected launch is one delivery attempt', () => {
  const row = { launch: 'one', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1' } };
  const lines = ['guess', 'printed'].map(run => ({ ...row, run }));
  assert.deepEqual(deliveryLinesOf(lines, 'DH-1'), [lines[1]]);
});
