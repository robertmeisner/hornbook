import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { placeStandIn } from './stand-in-binary.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { git, task } from './backlog-helpers.mjs';
import { admitBuild } from '../src/launch-reservations.mjs';
import { resolveTaskLaunch } from '../src/run-start.mjs';
import { checkBuildCapacity } from '../src/run-prepare.mjs';
import { appendRunsLine } from '../src/verdict-recording.mjs';
import os from 'node:os';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { acquireWaiting, acquireDeliveryLock, lockProcess, lockRecord, supervisorProcess, beginTaskAttempt, handoffTaskAttempt, matchingTaskRun, takeTaskLaunchLock } from '../src/task-launch.mjs';
import { fixture, removeLaunchRoot } from './launch-fixture.mjs';
import { noteOwner, playLaterProgram, withOriginalHolder } from './later-program.mjs';

test('launch cleanup retries handle locks only and surfaces persistent errors', async t => {
  let waits = 0;
  const pause = ms => { assert.equal(ms, 50); waits++; };
  const remove = (root, options) => {
    assert.equal(root, 'fixture');
    assert.deepEqual(options, { recursive: true, force: true });
    const code = ['EBUSY', 'EPERM', 'ENOTEMPTY'][waits];
    if (code) throw Object.assign(new Error(code), { code });
  };
  await removeLaunchRoot('fixture', remove, pause);
  assert.equal(waits, 3);
  const system = process.platform;
  const on = platform => Object.defineProperty(process, 'platform', { value: platform });
  t.after(() => on(system));
  for (const [platform, code] of [['linux', 'EIO'], ['win32', 'EIO'], ['linux', 'EBUSY']]) {
    on(platform);
    waits = 0;
    const failure = Object.assign(new Error(code), { code });
    await assert.rejects(removeLaunchRoot('fixture', () => { throw failure; }, pause), error => error === failure);
    assert.equal(waits, code === 'EIO' ? 0 : 10);
  }
  // Windows: a folder held to the end is named in one line, and the case keeps its own result (DH-2993).
  on('win32');
  waits = 0;
  const { mock } = t.mock.method(process.stderr, 'write', () => true);
  await removeLaunchRoot('fixture', () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); }, pause);
  assert.equal(waits, 10);
  assert.deepEqual(mock.calls.map(call => call.arguments[0]), ['cannot remove the temporary folder fixture: EBUSY\n']);
});

test('linked grooms overlap before listing and restore the public ref', async t => {
  const { p, f, start, linked, mark, publish } = fixture(t, 2, { privateRoute: true });
  const side = linked();
  const tip = dir => git(dir, 'rev-parse', 'HEAD');
  const tracking = () => git(p, 'rev-parse', 'origin/main');
  const original = tracking();
  const first = start(1);
  await first.reached('fetch-DH-1');
  assert.equal(tracking(), tip(p));
  const second = start(2, side);
  await second.reached('snapshot-DH-2');
  mark('cut-DH-1');
  await first.reached();
  await second.reached('fetch-DH-2');
  mark('cut-DH-2');
  await second.reached();
  for (const run of [first, second]) {
    assert.equal(tip(f('wt-' + run.id)), tip(p));
    publish(run.id);
    assert.equal((await run.done).code, 0);
  }
  assert.equal(tracking(), original);
  console.log('private', tip(p), 'restored', tracking());
});

const deferral = /^hb: launch deferred: parallel\.max 10 reached \(10 builds active or starting\); retry when a place opens$/m;

// Eight settled builds are active rows and one real starter stays pending: four CLI clients wait at once, not twelve (DH-2607).
test('last place admits one of three contenders beside a pending launch and active builds', async t => {
  const { p, f, start, publish } = fixture(t, 4);
  for (let i = 5; i <= 12; i++) {
    fs.writeFileSync(f('row-active-' + i), JSON.stringify({ id: randomUUID(), workflow_name: 'hornbook-task', status: 'running',
      user_message: 'DH-' + i, metadata: { workflow_source: { origin: p } } }));
    fs.writeFileSync(f('done-active-' + i), ''); // No supervisor runs for a row; the fixture cleanup waits for this marker.
  }
  const pending = start(1);
  await pending.reached();
  const contenders = [start(2), start(3), start(4)];
  const results = await Promise.all(contenders.map(run => run.event()));
  const admitted = contenders.filter((_, i) => typeof results[i] === 'string');
  assert.equal(admitted.length, 1, results.map(r => r.out ?? r).join('\n'));
  for (const result of results.filter(r => typeof r !== 'string')) {
    assert.equal(result.code, 1);
    assert.match(result.out, deferral);
  }
  for (const run of [pending, ...admitted]) publish(run.id);
  for (const run of [pending, ...admitted]) assert.equal((await run.done).code, 0);
  const retry = await start(contenders.find(run => !admitted.includes(run)).id.slice(3)).event();
  assert.equal(retry.code, 1);
  assert.match(retry.out, deferral);
});

// Real admission counts ten unlisted reservations held in process; each admission must see exactly the ones before it.
test('ten pending reservations reach parallel.max without waiting clients', t => {
  const { p } = fixture(t, 0); // Twelve unclaimed tasks; admission needs only their status and parallel.max.
  task(p, ['set', 'parallel.max', '10'], { as: 'human:robert' });
  const held = [];
  t.after(() => held.forEach(release => release()));
  const admit = i => admitBuild(p, 'DH-' + i, 'codex:w1', pending => {
    assert.deepEqual([...pending.keys()].sort(), held.map((_, n) => 'DH-' + (n + 1)).sort());
    checkBuildCapacity(p, 'DH-' + i, { id: 'test' }, { rows: [] }, pending);
  });
  for (let i = 1; i <= 10; i++) held.push(admit(i));
  assert.throws(() => admit(11), error => error.launchDeferred && deferral.test('hb: launch deferred: ' + error.message));
});

for (const mode of ['warn', 'refuse']) test('lower limit counts pending builds in ' + mode + ' mode', async t => {
  const { start, publish } = fixture(t, 2, { mode });
  const first = start(1);
  await first.reached();
  const second = start(2);
  if (mode === 'warn') {
    await second.reached();
    publish(second.id);
  }
  const result = await second.done;
  assert.equal(result.code, mode === 'warn' ? 0 : 1);
  assert.match(result.out, /task-run limit 1 reached: active count 1/);
  publish(first.id);
  assert.equal((await first.done).code, 0);
});

test('dead starter before supervisor handoff leaves both tasks free to launch', async t => {
  const { start, publish, mark } = fixture(t, 0);
  const abandoned = start(1, undefined, { env: { STOP_BEFORE: '1' } });
  await abandoned.reached('stop');
  abandoned.child.kill('SIGKILL');
  mark('resume');
  const stopped = await abandoned.done;
  assert.equal(stopped.code, null);
  for (const i of [2, 1]) {
    const run = start(i);
    await run.reached();
    publish(run.id);
    assert.equal((await run.done).code, 0);
  }
});

test('automatic refresh takes exclusive admission without blocking on its own reservation', t => {
  const { p } = fixture(t, 0);
  const own = takeTaskLaunchLock(p, 'DH-1', 'codex:w1', 'launch');
  const other = takeTaskLaunchLock(p, 'DH-2', 'codex:w1', 'launch');
  assert.throws(own.reserveRefresh, /held .*DH-2/);
  other();
  const release = own.reserveRefresh();
  assert.throws(() => takeTaskLaunchLock(p, 'DH-2', 'codex:w1', 'launch'), /held .*DH-1/);
  release();
  own();
});

test('completed abandoned attempts free capacity and previous engines count only toward parallel.max', async t => {
  const { p, f, start, publish } = fixture(t, 2, { mode: 'refuse' });
  const row = i => ({ id: randomUUID(), workflow_name: 'hornbook-task', status: 'running',
    user_message: 'DH-' + i, metadata: { workflow_source: { origin: p } } });
  const completed = { ...row(99), status: 'completed' };
  fs.writeFileSync(f('row-DH-99'), JSON.stringify(completed));
  fs.writeFileSync(f('done-DH-99'), '');
  fs.writeFileSync(f('abandoned'), 'logs/' + completed.id + '.jsonl\n');
  const attempt = beginTaskAttempt(p, 'DH-99', completed.workflow_name, completed.user_message, [], f('abandoned'));
  fs.mkdirSync(f('archon/hornbook-engines/previous'), { recursive: true });
  placeStandIn(f('home/.dev-harness/tools/archon/previous/archon-test.exe'));
  const previous = Array.from({ length: 8 }, (_, i) => row(i + 10));
  const other = row(1);
  const listWith = last => fs.writeFileSync(f('previous'), JSON.stringify([...previous, last]));
  listWith(other);
  const duplicate = await start(1).event();
  assert.equal(duplicate.code, 1, 'previous engine already holds DH-1');
  assert.ok(duplicate.out.includes(other.id));
  listWith(row(18));
  const first = start(1);
  await first.reached();
  assert.ok(!fs.existsSync(attempt.file));
  // An unrelated run with the same task number cannot stand in for the pending run.
  listWith(other);
  assert.match((await start(2).event()).out, /parallel\.max 10 reached/);
  listWith(row(18));
  publish(first.id);
  assert.equal((await first.done).code, 0);
  assert.match((await start(2).event()).out, /parallel\.max 10 reached/);
});

test('last place stays available when a build is named and confirmed during inventory', t => {
  const { p, f } = fixture(t, 2);
  const actor = 'codex:w1';
  const log = f('first.log');
  const first = admitBuild(p, 'DH-1', actor, () => {}, log);
  t.after(first);
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: randomUUID(), workflow_name: 'hornbook-task', status: 'running', user_message: 'DH-' + (i ? i + 2 : 1),
  }));
  const run = rows[0];
  admitBuild(p, 'DH-2', actor, pending => {
    const attempt = beginTaskAttempt(p, 'DH-1', run.workflow_name, run.user_message, [], log);
    handoffTaskAttempt(attempt, process.pid, true);
    run.metadata = { execution_owner: { host: attempt.owner.host, pid: process.pid } };
    checkBuildCapacity(p, 'DH-2', { id: 'test' }, { rows }, pending);
    const failed = [{ ...run, status: 'failed' }, ...rows.slice(1), { ...rows[1], id: randomUUID(), user_message: 'DH-20' }];
    checkBuildCapacity(p, 'DH-2', { id: 'test' }, { rows: failed }, pending);
    fs.writeFileSync(log, 'logs/' + run.id + '.jsonl\n');
    assert.ok(resolveTaskLaunch(p, 'DH-1', actor, () => rows).settled);
    first();
    checkBuildCapacity(p, 'DH-2', { id: 'test' }, { rows }, pending);
    // Inventory discovery also survives confirmation without a printed ID.
    fs.writeFileSync(log, '');
    appendRunsLine(p, { launch: randomUUID(), log, run: run.id });
    checkBuildCapacity(p, 'DH-2', { id: 'test' }, { rows }, pending);
  })();
});

// DH-3205
test('a cut-off build does not hold up the launch of its task although a later program has its number', t => {
  const match = id => matchingTaskRun([{ id, workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-1 (version 1)',
    metadata: { execution_owner: { host: os.hostname(), pid: process.pid } } }], 'DH-1', 'codex:w1')?.run;
  noteOwner('launch-noted', process.pid);
  assert.equal(withOriginalHolder(() => match('launch-noted')), 'launch-noted', 'the owner itself still runs');
  playLaterProgram(t);
  assert.equal(match('launch-noted'), undefined);
  assert.equal(match('launch-without-a-note'), 'launch-without-a-note');
});

test('macOS waits for a live launch and takes its lock after exit without procfs', t => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'launch-ps-'));
  t.after(() => removeFolder(root));
  const file = path.join(root, 'delivery.lock');
  let state = 'S+';
  const readProcess = pid => lockProcess(pid, { platform: 'darwin', ps(command, args) {
    assert.equal(command, 'ps');
    assert.deepEqual(args, ['-p', String(process.pid), '-o', 'state=', '-o', 'lstart=']);
    return { status: 0, stdout: state + '  Mon Dec  7 12:34:56 2026\n' };
  } });
  const held = lockRecord(file, 'DH-1', 'codex:w1', readProcess, 'launch');
  const { current, body } = lockRecord(file, 'DH-2', 'codex:w2', readProcess);
  const take = () => acquireDeliveryLock(file, 'DH-2', 'codex:w2', body, { current, readProcess });
  fs.writeFileSync(file, held.body);
  const live = take();
  assert.equal(live.busy, 'launch');
  assert.match(live.blocked.reason, /delivery lock held by process/);
  assert.equal(fs.readFileSync(file, 'utf8'), held.body);
  state = '?';
  assert.match(take().blocked.reason, /cannot determine/);
  assert.equal(fs.readFileSync(file, 'utf8'), held.body);
  state = 'Z';
  assert.ok(take().tookOver);
  assert.equal(fs.readFileSync(file, 'utf8'), body);
});

const creation = '2026-12-07T12:34:56.1234567Z';
const windows = { platform: 'win32', state: 'live', identity: creation };
const winOptions = { platform: 'win32', systemRoot: 'D:\\Windows' };

test('Windows waits for another launch until its owner releases the lock', t => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'launch-win-'));
  t.after(() => removeFolder(root));
  const file = path.join(root, 'delivery.lock');
  const probe = () => ({ status: 0, stdout: process.pid + ' ' + creation + '\r\n' });
  const readProcess = pid => lockProcess(pid, { ...winOptions, probe });
  const held = lockRecord(file, 'DH-1', 'codex:w1', readProcess, 'launch');
  const { current, body } = lockRecord(file, 'DH-2', 'codex:w2', readProcess);
  const take = () => acquireDeliveryLock(file, 'DH-2', 'codex:w2', body, { current, readProcess });
  fs.writeFileSync(file, held.body);
  const result = take();
  assert.equal(result.busy, 'launch', result.blocked.reason);
  assert.equal(fs.readFileSync(file, 'utf8'), held.body);
  held.release(file);
  assert.equal(take().tookOver, null);
  assert.equal(fs.readFileSync(file, 'utf8'), body);
});

test('Windows checks PID and full UTC precision, caching successful self reads only', () => {
  const calls = [];
  let reply;
  const probe = (exe, args, options) => {
    assert.equal(exe, 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.equal(options.windowsHide, true);
    assert.ok(options.timeout > 0 && options.timeout <= 30000);
    const pid = Number(args.at(-1).match(/GetProcessById\((\d+)\)/)[1]);
    calls.push(pid);
    return reply ?? { status: 0, stdout: pid + ' ' + creation };
  };
  const read = pid => lockProcess(pid, { ...winOptions, probe });
  for (const bad of [{ status: null, error: new Error('timeout') }, { status: 1 },
    ...['', '0 ' + creation, process.pid + ' ' + creation.slice(0, -2) + 'Z',
      process.pid + ' ' + creation.replace('12-07', '02-30'), process.pid + ' ' + creation + '\nextra'].map(stdout => ({ status: 0, stdout }))]) {
    reply = bad;
    assert.equal(read(process.pid).state, 'unknown');
  }
  reply = null;
  calls.length = 0;
  // The log reader leaves Windows start times to laterProgram. Locks still need full identities.
  for (let i = 0; i < 2; i++) assert.equal(supervisorProcess(process.ppid, { ...winOptions, probe }).state, 'live');
  assert.deepEqual(calls, []);
  for (const pid of [process.pid, process.pid, process.ppid, process.ppid]) assert.equal(read(pid).identity, creation);
  assert.deepEqual(calls, [process.pid, process.ppid, process.ppid]);
});

test('Windows preserves uncertain owners and takes over only absence or exact PID reuse', t => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'launch-win-'));
  t.after(() => removeFolder(root));
  const file = path.join(root, 'delivery.lock');
  for (const identity of [null, '', 'bad', creation.replace('Z', '')])
    assert.ok(lockRecord(file, 'DH-2', 'codex:w2', () => ({ ...windows, identity })).blocked);
  const { current, body, release } = lockRecord(file, 'DH-2', 'codex:w2', () => windows);
  const held = { ...JSON.parse(body), task: 'DH-1', pid: process.ppid, kind: 'launch' };
  const dead = { platform: 'win32', state: 'dead' };
  const legacy = { pid: held.pid, host: held.host };
  const check = (record, live, expected) => {
    const raw = JSON.stringify(record);
    fs.writeFileSync(file, raw);
    const readProcess = typeof live === 'function' ? live : pid => pid === held.pid && live;
    const result = acquireDeliveryLock(file, 'DH-2', 'codex:w2', body, { current, readProcess });
    assert.equal(result.busy, expected === 'take' ? undefined : expected);
    if (expected === 'take') assert.deepEqual(result.tookOver, record, result.blocked?.reason);
    else assert.ok(result.blocked);
    assert.equal(fs.readFileSync(file, 'utf8'), expected === 'take' ? body : raw);
  };
  for (const kind of ['launch', 'register', 'admission', 'activation']) check({ ...held, kind }, windows, kind);
  check({ ...held, task: 'DH-2' }, windows);
  check({ ...held, kind: undefined }, windows);
  for (const change of [{ host: 'foreign' }, { pid: -1 }, { identityVersion: 1 }, { platform: 'linux' },
    { identity: undefined }, { identity: 'bad' }, { pidNamespace: null }, { timeNamespace: 'none' }]) check({ ...held, ...change }, dead);
  for (const live of [{ ...dead, identity: creation }, { ...dead, platform: 'linux' }, { ...windows, identity: 'bad' },
    { ...windows, state: 'unknown' }, { ...windows, pid: process.pid }]) check(held, live);
  check(legacy, windows);
  check(legacy, dead, 'take');
  check(held, dead, 'take');
  check(held, { ...windows, identity: creation.replace('7Z', '8Z') }, 'take');

  const traces = [];
  for (const code of [null, 'EPERM', 'ESRCH']) {
    const calls = [];
    traces.push(calls);
    const kill = t.mock.method(process, 'kill', (pid, signal) => {
      calls.push([pid, signal]);
      if (calls.length > 1 && code) throw Object.assign(new Error(code), { code });
      return true;
    });
    const probe = (exe, args) => {
      calls.push(args.at(-1).match(/GetProcessById\(\d+\)/)?.[0]);
      return { status: 1 };
    };
    check(held, pid => lockProcess(pid, { ...winOptions, probe }), code === 'ESRCH' ? 'take' : undefined);
    kill.mock.restore();
  }
  release(file);
  assert.equal(fs.existsSync(file), false);
  for (const calls of traces)
    assert.deepEqual(calls, [[held.pid, 0], `GetProcessById(${held.pid})`, [held.pid, 0]]);
});

test('Windows holder probes share the launch wait budget', async t => {
  let elapsed = 0;
  const timeouts = [];
  const probe = (exe, args, options) => {
    timeouts.push(options.timeout);
    elapsed += 400;
    return { status: 0, stdout: process.ppid + ' ' + creation };
  };
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'launch-budget-'));
  t.after(() => removeFolder(root));
  const file = path.join(root, 'delivery.lock');
  const { current, body } = lockRecord(file, 'DH-2', 'codex:w2', () => windows);
  const held = { ...JSON.parse(body), task: 'DH-1', pid: process.ppid, kind: 'launch' };
  const readProcess = (pid, options) => lockProcess(pid, { ...winOptions, probe, ...options });
  for (const replace of [false, true]) {
    elapsed = 0;
    timeouts.length = 0;
    const raw = JSON.stringify(held);
    const final = replace ? JSON.stringify({ ...held, token: randomUUID() }) : raw;
    fs.writeFileSync(file, raw);
    const result = await acquireWaiting(probeBudget =>
      acquireDeliveryLock(file, 'DH-2', 'codex:w2', body, { current, readProcess, probeBudget }),
    { waitMs: 3000, now: () => elapsed, pause(ms) {
      elapsed += ms;
      if (replace && elapsed === 3000) fs.writeFileSync(file, final);
    } });
    assert.deepEqual(timeouts, [3000, 600]);
    assert.equal(elapsed, 3000);
    assert.equal(fs.readFileSync(file, 'utf8'), final);
    assert.equal(result.busy, replace ? undefined : 'launch');
    assert.match(result.blocked.nextAction, replace ? /preserve/ : /launch of task DH-1/);
  }
});
