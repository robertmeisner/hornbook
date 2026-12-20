// DH-154: a stop of the gate ends its running check and what the check started, on Windows and Linux. DH-174: each started
// process records its own pid and start time, and a cleanup ends it only by that record. The check is a small script
// written into a temporary repository; each case ends what it started in its own cleanup, each recorded target separately.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { lockDirectory, processStart, slotName } from '../components/workflows/.shared/heavy-checks.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { endRecordedPid } from './started-pid.mjs';
import { gateRepo } from './jev-helpers.mjs';

const WINDOWS = process.platform === 'win32';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
// A started process records its own pid and start time in its pid file, which is what lets a cleanup end it by number.
const HOLD = `import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => require('fs').writeFileSync(process.argv[1], JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }))); setTimeout(() => {}, 120000);`;
// The check records its own pid and start time in <file>.check and, by mode, starts a grandchild that records itself in
// <file>.grandchild: tree (the grandchild is in the check's group), resist (the check ignores SIGTERM) or orphan (the check
// exits at once, and its grandchild ignores SIGTERM and keeps the output open, so the gate waits for it).
const CHECK = `import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { startTimeOf } from ${JSON.stringify(HELPER)};
const [mode, file] = process.argv.slice(2);
const hold = ${JSON.stringify(HOLD)};
fs.writeFileSync(file + '.check', JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }));
// The shell that started the check, when the gate ran it through one: the check's own process on Linux.
fs.writeFileSync(file + '.parent', String(process.ppid));
if (mode === 'resist') process.on('SIGTERM', () => {});
if (mode === 'tree') spawn(process.execPath, ['-e', hold, file + '.grandchild'], { stdio: 'ignore', windowsHide: true });
if (mode === 'orphan') {
  spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); " + hold, file + '.grandchild'], { stdio: 'inherit', windowsHide: true }).unref();
  setTimeout(() => { throw new Error('timed out waiting for the grandchild record'); }, 60000);
  const ready = setInterval(() => { if (fs.existsSync(file + '.grandchild')) { clearInterval(ready); fs.writeFileSync(file + '.end', String(process.hrtime.bigint())); process.exit(0); } }, 10);
}
if (mode !== 'orphan') setTimeout(() => {}, 120000);
`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Polls for a condition a started process reaches on its own; the limit only turns a missing event into a failure.
async function until(check, what, gate) {
  const end = performance.now() + 60000;
  for (;;) {
    const value = check();
    if (gate?.failure) throw gate.failure;
    if (value) return value;
    if (gate?.result) throw new Error(`gate exited before ${what} (code ${gate.result.code}, signal ${gate.result.signal}) ${gate.errors}`);
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
// The record a started process wrote about itself; the file is written in one call, so a partial read is not yet a record.
function readRecord(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
const recordOf = (gate, file) => until(() => readRecord(file), `the record in ${path.basename(file)}`, gate);
// An unrelated numeric pid file, parsed as the number its writer wrote.
const pidOf = (gate, file) => until(() => { const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : ''; return /^\d+$/.test(text) ? Number(text) : null; }, `the pid in ${path.basename(file)}`, gate);
const gone = (pid) => until(() => !alive(pid), `process ${pid} to end`);
const exited = gate => until(() => gate.result, `gate ${gate.pid} to exit`, gate);

// A temporary repository with the check as its only configured check, and an output folder for the gate.
function fixture(mode, name) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `gate-stop-${name}-`));
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
  fs.mkdirSync(out);
  const check = path.join(dir, 'check.mjs');
  fs.writeFileSync(check, CHECK);
  const file = path.join(dir, 'pid');
  const command = `"${process.execPath}" "${check}" ${mode} "${file}"`;
  fs.writeFileSync(path.join(repo, SHARED, 'checks.json'), JSON.stringify({ test: command }));
  return { repo, out, file, env: gateEnv(dir), results: path.join(out, 'checks.json') };
}
const gateEnv = dir => ({ ...process.env, NODE_OPTIONS: '', HB_HOME: path.join(dir, 'home'), HB_HEAVY_CHECKS: '1' });
function startGate(t, f, { detached = !WINDOWS, env, args = [GATE, 'checks', f.out] } = {}) {
  const gate = spawn(process.execPath, args, {
    cwd: f.repo, env: { ...f.env, ...env }, stdio: ['pipe', 'ignore', 'pipe'], detached, windowsHide: true,
  });
  gate.errors = '';
  gate.stderr.on('data', chunk => { gate.errors = (gate.errors + chunk).slice(-2000); });
  gate.on('error', error => { gate.failure = error; });
  gate.stdin.on('error', error => { gate.failure = error; });
  gate.once('exit', (code, signal) => { gate.result = { code, signal, end: process.hrtime.bigint() }; });
  t.after(async () => {
    if (!gate.result) await endTree(gate);
    // Startup can fail before the test has read every child's own identity.
    for (const file of f.records ?? [f.file + '.check', f.file + '.grandchild']) {
      const record = readRecord(file);
      if (record) await endRecordedPid(record.pid, record.startTime, { graceMs: 0 });
    }
    gate.stdin.destroy();
    gate.stderr.destroy();
    if (gate.pid && !gate.result) {
      gate.unref();
      assert.fail(`gate ${gate.pid} survived teardown`);
    }
  });
  return gate;
}

test('a gate that exits before recording its check reports the exit', async t => {
  const f = fixture('none', 'early');
  const gate = startGate(t, f, { args: ['-e', 'process.exit(17)'] });
  await assert.rejects(recordOf(gate, f.file + '.check'), /gate exited before the record in pid.check .*code 17/);
});

describe('a stop of the gate ends its check', () => {
  test('a stop of the gate group, as hb sends it, leaves neither the running check nor the grandchild it started', async (t) => {
    const f = fixture('tree', 'a');
    const gate = startGate(t, f);
    const check = await recordOf(gate, `${f.file}.check`);
    const grandchild = await recordOf(gate, `${f.file}.grandchild`);
    await endTree(gate);
    await gone(check.pid);
    await gone(grandchild.pid);
    assert.ok(!fs.existsSync(f.results), 'a stopped gate records no results');
  });

  test('on Linux, a check that ignores SIGTERM is gone by the end of the grace', { skip: WINDOWS && 'Linux only: Windows cannot ignore TerminateProcess' }, async (t) => {
    const f = fixture('resist', 'b');
    const gate = startGate(t, f);
    const check = await recordOf(gate, `${f.file}.check`);
    const began = performance.now();
    await endTree(gate);
    assert.ok(performance.now() - began < 60000, 'the stop ends in its grace, not after a hang');
    await gone(check.pid);
    assert.ok(!fs.existsSync(f.results));
  });

  test('on Linux, a grandchild that ignores SIGTERM and outlives its check is ended by the group', { skip: WINDOWS && 'Linux only: the group is the reach; Windows ends the tree by its parent links' }, async (t) => {
    const f = fixture('orphan', 'c');
    const gate = startGate(t, f);
    const grandchild = await recordOf(gate, `${f.file}.grandchild`);
    assert.ok(alive(grandchild.pid), 'the grandchild outlives its check');
    await endTree(gate);
    await gone(grandchild.pid);
  });

  for (const mode of ['tree', 'orphan']) test(`a killed gate cannot leave its check group running (${mode})`, { skip: WINDOWS && 'Linux fixture' }, async (t) => {
    const f = fixture(mode, `gate-killed-${mode}`);
    const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', detached: true, windowsHide: true });
    t.after(() => endTree(unrelated, { graceMs: 0 }));
    const gate = startGate(t, f);
    const checkRecord = await recordOf(gate, `${f.file}.check`);
    const grandchildRecord = await recordOf(gate, `${f.file}.grandchild`);
    const check = checkRecord.pid;
    const grandchild = grandchildRecord.pid;
    const ids = [check, grandchild].map(pid => [pid, processStart(pid)]);
    assert.ok(Number.isFinite(ids[1][1]), 'the grandchild has a live identity');
    if (mode === 'orphan') await until(() => !alive(check), 'check leader to exit', gate);
    else assert.ok(Number.isFinite(ids[0][1]), 'the check has a live identity');
    gate.kill('SIGKILL');
    await exited(gate);
    // The check's own supervisor ends the group once it sees the gate gone: wait for that, not for a fixed time.
    const survivors = () => ids.filter(([pid, start]) => start !== null && processStart(pid) === start);
    await until(() => survivors().length === 0, 'the owned check processes to end after the gate was killed').catch(() => {});
    assert.deepEqual(survivors(), [], `owned check identities survived gate SIGKILL: ${JSON.stringify(survivors())}`);
    assert.ok(alive(unrelated.pid), 'an unrelated process was not signalled');
  });

  test('the gate never signals a historical supervisor group', { skip: WINDOWS && 'Linux fixture' }, async (t) => {
    const f = fixture('tree', 'no-stale-group');
    const record = path.join(f.repo, '..', 'signals.jsonl');
    const wrapper = path.join(f.repo, '..', 'signal-wrapper.mjs');
    fs.writeFileSync(wrapper, `import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const [gate, record, ...args] = process.argv.slice(2);
const kill = process.kill;
process.kill = (pid, signal) => { fs.appendFileSync(record, JSON.stringify({ pid, signal }) + '\\n'); return kill(pid, signal); };
process.argv = [process.argv[0], gate, ...args];
await import(pathToFileURL(gate));`);
    const gate = startGate(t, f, { args: [wrapper, GATE, record, 'checks', f.out] });
    const owned = async file => (await recordOf(gate, file)).pid;
    const check = await owned(`${f.file}.check`);
    const grandchild = await owned(`${f.file}.grandchild`);
    gate.kill('SIGTERM');
    await exited(gate);
    const signals = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
    // Signal 0 only asks whether a group exists; the gate uses it to confirm a recorded supervisor's tree has stopped
    // before it frees the heavy-check slot (DH-636). Any real signal to a group by pid is still refused (DH-154).
    assert.deepEqual(signals.filter(({ pid, signal }) => pid < 0 && signal !== 0), [], 'gate must not signal a possibly reused group');
    await gone(check);
    await gone(grandchild);
  });

  test('a gate stopped by its own signal exits with 128 plus the signal number and ends its check', async (t) => {
    const f = fixture('tree', 'd');
    // Windows cannot send a catchable signal to a child, so the wrapper emits it when the test writes to its stdin.
    const wrapper = path.join(f.repo, '..', 'wrapper.mjs');
    fs.writeFileSync(wrapper, `import { pathToFileURL } from 'node:url';
const [gate, ...rest] = process.argv.slice(2);
process.argv = [process.argv[0], gate, ...rest];
process.stdin.once('data', () => process.emit('SIGTERM'));
await import(pathToFileURL(gate));
`);
    const gate = WINDOWS
      ? startGate(t, f, { detached: false, args: [wrapper, GATE, 'checks', f.out] })
      : startGate(t, f, { detached: false });
    const check = await recordOf(gate, `${f.file}.check`);
    const parent = await pidOf(gate, `${f.file}.parent`);
    const grandchild = await recordOf(gate, `${f.file}.grandchild`);
    if (WINDOWS) gate.stdin.end('stop\n');
    else gate.kill('SIGTERM');
    const { code, signal } = await exited(gate);
    assert.equal(signal, null);
    assert.equal(code, 128 + os.constants.signals.SIGTERM);
    // Windows ends the check's whole tree. Linux ends the check's own process, the shell the gate started; the check
    // and the grandchild share the run's group, which only a stop of that group reaches (Excluded in DH-154).
    if (WINDOWS) { await gone(check.pid); await gone(grandchild.pid); } else await gone(parent);
    assert.ok(!fs.existsSync(f.results), 'a stopped gate records no results');
  });
});

describe('a stop of the gate ends the Jev launcher it waits for', () => {
  test('the launcher that ignores SIGTERM is gone, the gate exits with 128 plus the signal number on Linux, and records no route', async (t) => {
    // The gate runs jev-adjudicate with a launcher that ignores SIGTERM and waits; the launcher is not in the gate's group
    // on Linux, so only the gate's stop handler reaches it.
    const g = gateRepo('task');
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'gate-jev-'));
    const launcher = path.join(dir, 'launcher.mjs');
    const pidfile = path.join(dir, 'launcher.pid');
    fs.writeFileSync(launcher, `import fs from 'node:fs';
import { startTimeOf } from ${JSON.stringify(HELPER)};
process.on('SIGTERM', () => {});
fs.writeFileSync(${JSON.stringify(pidfile)}, JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }));
setTimeout(() => {}, 120000);
`);
    const gate = startGate(t, { repo: g.root, env: gateEnv(dir), records: [pidfile] }, {
      args: [GATE, 'jev-adjudicate', g.dir], env: { HB_JEV_LAUNCHER: launcher },
    });
    const launched = await recordOf(gate, pidfile);
    await endTree(gate);
    const { code, signal } = await exited(gate);
    await gone(launched.pid);
    if (!WINDOWS) {
      assert.equal(signal, null);
      assert.equal(code, 128 + os.constants.signals.SIGTERM);
    }
    assert.ok(!fs.existsSync(path.join(g.dir, 'jev/route.json')), 'a stopped gate records no route');
  });
});

test('with no stop, the gate waits for its check and writes the result', async (t) => {
  const interrupted = fixture('tree', 'interrupted');
  const f = fixture('none', 'e');
  const prior = lockDirectory(interrupted.env);
  assert.notEqual(prior, lockDirectory(f.env), 'independent gates must not share slots');
  assert.notEqual(prior, lockDirectory());
  fs.mkdirSync(prior, { recursive: true });
  const slot = path.join(prior, slotName(1));
  const evidence = JSON.stringify({ version: 1, slot: 1, pid: 2147483647, start: null, project: interrupted.repo, run: 'stopped' });
  fs.writeFileSync(slot, evidence, { flag: 'wx' });
  fs.writeFileSync(path.join(f.repo, SHARED, 'checks.json'), JSON.stringify({ test: `"${process.execPath}" -e "process.exit(0)"` }));
  const gate = startGate(t, f, { detached: false });
  const { code } = await exited(gate);
  assert.equal(code, 0);
  const [r] = JSON.parse(fs.readFileSync(f.results, 'utf8'));
  assert.equal(r.exitCode, 0);
  assert.ok(fs.existsSync(lockDirectory(f.env)), 'healthy gate used its own store');
  assert.equal(fs.readFileSync(slot, 'utf8'), evidence);
});

describe('check supervisor grace', { skip: !['linux', 'darwin'].includes(process.platform) && 'requires the process-group supervisor' }, () => {
  test('an empty group finishes within 15 seconds even with a 30 second grace', async (t) => {
    const f = fixture('none', 'empty');
    fs.writeFileSync(path.join(f.repo, SHARED, 'checks.json'), JSON.stringify({ test: [process.execPath, '-e', 'process.exit(0)'] }));
    const began = performance.now();
    const gate = startGate(t, f, { env: { HB_TEST_CHECK_GRACE_MS: '30000' } });
    assert.equal((await exited(gate)).code, 0);
    assert.ok(performance.now() - began < 15000);
    assert.equal(JSON.parse(fs.readFileSync(f.results, 'utf8'))[0].exitCode, 0);
  });

  test('a surviving grandchild gets the full grace before group cleanup', async (t) => {
    const f = fixture('orphan', 'grace');
    const gate = startGate(t, f, { env: { HB_TEST_CHECK_GRACE_MS: '1500' } });
    const child = await recordOf(gate, f.file + '.grandchild');
    const { code, end } = await exited(gate);
    assert.equal(code, 0);
    assert.ok(end - BigInt(fs.readFileSync(f.file + '.end', 'utf8')) >= 1500000000n);
    await gone(child.pid);
  });
});

test('the gate recognises a live macOS helper and a finished one through ps', () => {
  const started = 'Sun Dec 20 04:56:39 2026';
  const read = (line) => processStart(4242, (args) => {
    assert.deepEqual(args, ['-p', '4242', '-o', 'state=', '-o', 'lstart=']);
    return line;
  });
  assert.equal(read(` S+  ${started}\n`), Date.UTC(2026, 11, 20, 4, 56, 39));
  assert.equal(read(` Z  ${started}\n`), null);
  assert.equal(read(null), null);
  assert.equal(read('S unknown'), null);
});
