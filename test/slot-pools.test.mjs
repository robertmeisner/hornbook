// Independent CLI processes in separate checkouts, sharing only their test store.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ADMITTED_ENV, CUSTODY_ENV, WORKERS_ENV, acquireHeavyCheckSync, lockDirectory, takenSlots } from '../components/backlog/lib/heavy-checks.mjs';
import { validate } from '../src/manifest.mjs';
import { TEST_TMP } from './temp-root.mjs';

const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
function project(t, limit = 4) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'pool-'));
  const env = { ...process.env, HB_HOME: path.join(root, 'machine'), HB_HEAVY_CHECKS: String(limit) };
  for (const key of [ADMITTED_ENV, CUSTODY_ENV, WORKERS_ENV, 'WORKFLOW_ID', 'NODE_OPTIONS', 'NODE_TEST_CONTEXT', 'HB_TEST_PROC_ROOT', 'HB_SLOT_POOL', 'HB_POOL_CUSTODY']) delete env[key];
  const cwd = path.join(root, 'a'), other = path.join(root, 'b');
  for (const dir of [cwd, other]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ slots: { engine: 2, build: 1 } }));
  }
  const run = (args, dir = cwd) => spawnSync(process.execPath, [cli, 'slot', ...args], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  function job(pool, dir = cwd, admitted = false, sentinel = null) {
    // When the wrapper dies, its stdin may close before the caller asks the command to finish.
    const hold = sentinel
      ? "const fs = require('node:fs'); setInterval(() => { if (!fs.existsSync(process.argv[2])) process.exit() }, 50); setTimeout(() => process.exit(1), 30000)"
      : 'process.stdin.resume()';
    const prefix = pool ? ['--pool', pool] : [];
    const child = spawn(process.execPath, [cli, 'slot', ...prefix, '--', process.execPath, '-e',
      "console.log('started ' + process.pid + ' ' + process.env.HB_HEAVY_WORKERS); " + hold, 'private-argument', ...(sentinel ? [sentinel] : [])],
    { cwd: dir, env: admitted ? { ...env, [ADMITTED_ENV]: '1', [WORKERS_ENV]: '17' } : env, windowsHide: true });
    let text = '', ended = false;
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { text += chunk; });
    child.stdin.on('error', () => {});
    const done = new Promise((resolve) => child.once('close', (status) => { ended = true; resolve(status); }));
    t.after(() => { if (sentinel) fs.rmSync(sentinel, { force: true }); child.stdin.destroy(); if (!ended) child.kill('SIGKILL'); });
    async function until(pattern) {
      const stop = performance.now() + 20000;
      while (!ended && !pattern.test(text) && performance.now() < stop) await delay(30);
      assert.match(text, pattern);
    }
    return { child, done, text: () => text, started: () => until(/started \d+/), until,
      finish: () => { if (sentinel) fs.rmSync(sentinel, { force: true }); child.stdin.end(); return done; } };
  }
  return { cwd, other, env, run, job, count: () => takenSlots(lockDirectory(env)) };
}

for (const buildFirst of [true, false]) test(`independent pool limits across checkouts, build first: ${buildFirst}`, { timeout: 60000 }, async (t) => {
  const f = project(t);
  let build;
  if (buildFirst) { build = f.job('build'); await build.started(); }
  const one = f.job('engine'), two = f.job('engine', f.other);
  await Promise.all([one.started(), two.started()]);
  const third = f.job('engine');
  await third.until(/pool engine.*held by pid \d+ for \d+ s/);
  assert.doesNotMatch(third.text(), /private-argument|started /);
  if (!buildFirst) {
    assert.equal(f.count(), 2, 'a pool waiter leaves room for unrelated work');
    build = f.job('build', f.other);
    await build.started();
  }
  const next = f.job('build');
  await next.until(/pool build.*held by pid/);
  assert.equal(f.count(), 3);
  assert.equal(await one.finish(), 0);
  await third.started();
  assert.doesNotMatch(next.text(), /started /);
  assert.equal(await build.finish(), 0);
  await next.started();
  for (const j of [next, third]) assert.equal(j.text().match(/waiting for/g).length, 1);
  assert.deepEqual(await Promise.all([next.finish(), third.finish(), two.finish()]), [0, 0, 0]);
  assert.equal(f.count(), 0);
});

test('a project check uses its own admission while an outside command waits for the machine', { timeout: 45000 }, async (t) => {
  const f = project(t, 1);
  const gate = acquireHeavyCheckSync({ env: f.env, project: f.cwd, run: 'gate', kind: 'build' });
  assert.equal(gate.slot, 1);
  t.after(() => gate.releaseSync());
  const outside = f.job('build');
  await outside.until(/waiting for a machine slot/);
  const check = f.job('build', f.other, true);
  await check.until(/started \d+ 17/);
  const second = f.job('build', f.cwd, true);
  await second.until(/pool build.*held by pid/);
  assert.equal(await check.finish(), 0);
  await second.started();
  assert.equal(await second.finish(), 0);
  assert.doesNotMatch(outside.text(), /started /);
  gate.releaseSync();
  await outside.started();
  assert.equal(await outside.finish(), 0);
});

test('a named command must obey its pool even with the machine limit off, and releases on start failure and nonzero exit', async (t) => {
  const f = project(t, 0), prefix = ['--pool', 'build', '--'];
  assert.equal(f.run([...prefix, 'hb-nonexistent-program-3232']).status, 127);
  assert.equal(f.run([...prefix, process.execPath, '-e', 'process.exit(19)']).status, 19);
  const holder = f.job('build');
  await holder.started();
  const waiting = f.job('build');
  await waiting.until(/pool build.*held by pid/);
  holder.child.kill('SIGTERM');
  if (process.platform === 'win32') holder.child.stdin.end();
  await holder.done;
  await waiting.started();
  assert.equal(await waiting.finish(), 0);
});

test('a killed wrapper leaves a live command in charge until it exits', { timeout: 45000 }, async (t) => {
  const f = project(t);
  const sentinel = path.join(f.cwd, 'hold');
  fs.writeFileSync(sentinel, '');
  const holder = f.job('build', f.cwd, false, sentinel);
  await holder.started();
  holder.child.kill('SIGKILL');
  const waiter = f.job('build');
  await waiter.until(/pool build.*held by pid/);
  if (process.platform === 'win32') await delay(2600);
  assert.match(waiter.text(), new RegExp(`held by pid ${holder.text().split(' ')[1]} `));
  assert.doesNotMatch(waiter.text(), /started /);
  await holder.finish();
  await waiter.started();
  assert.equal(await waiter.finish(), 0);
});

test('bad flags, unknown names, malformed limits and broken storage never start a named job', (t) => {
  const f = project(t), command = [process.execPath, '-e', "console.log('started')"];
  for (const args of [['--pool'], ['--pool', 'other'], ['--pool', 'constructor'], ['--pool', '../build'], ['--pool', 'a\\b'], ['--short', '--pool', 'build'], ['--pool', 'build', '--short'], ['--pool', 'build', '--pool', 'build']]) {
    const r = f.run([...args, '--', ...command]);
    assert.equal(r.status, 2, r.stderr);
    assert.doesNotMatch(r.stdout, /started/);
  }
  const run = () => f.run(['--pool', 'build', '--', ...command]);
  fs.writeFileSync(f.env.HB_HOME, 'file');
  assert.equal(run().status, 2);
  fs.rmSync(f.env.HB_HOME);
  if (process.platform !== 'win32') {
    const locks = path.dirname(lockDirectory(f.env));
    fs.mkdirSync(locks, { recursive: true });
    const link = path.join(locks, 'pools-v1');
    fs.symlinkSync(f.other, link, 'dir');
    assert.equal(run().status, 2);
    assert.deepEqual(fs.readdirSync(f.other), ['hornbook.json']);
    fs.unlinkSync(link);
  }
  assert.equal(f.run(['--pool', 'build', '--', process.execPath, cli, 'slot', '--pool', 'engine', '--', ...command]).status, 2);
  const file = path.join(f.cwd, 'hornbook.json');
  for (const slots of [null, [], { build: 0 }, { build: -1 }, { build: 1.5 }, { build: '1' }, { build: 1e99 }, { '..': 1 }, { ['__proto__']: 1 }]) {
    assert.throws(() => validate({ name: 'sample', version: '1.0.0', slots }), /slots/);
    fs.writeFileSync(file, JSON.stringify({ slots }));
    assert.equal(run().status, 2);
  }
  fs.writeFileSync(file, '{invalid');
  assert.equal(run().status, 2);
  fs.unlinkSync(file);
  assert.equal(run().status, 2);
});

test('a named command inside a gate retains the outer custody as well as its own', { skip: process.platform !== 'linux' }, async (t) => {
  const f = project(t, 1);
  f.env.HB_TEST_HEAVY_CHECK_STOP_WAIT_MS = '300';
  const gate = acquireHeavyCheckSync({ env: f.env, project: f.cwd, run: 'gate', kind: 'build' });
  assert.equal(gate.slot, 1);
  t.after(() => gate.releaseSync());
  f.env[CUSTODY_ENV] = gate.custody;
  const sentinel = path.join(f.cwd, 'hold');
  fs.writeFileSync(sentinel, '');
  const inner = f.job('build', f.cwd, true, sentinel);
  await inner.started();
  const pid = inner.text().split(' ')[1];
  const vars = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
  assert.ok(vars.includes(`${CUSTODY_ENV}=${gate.custody}`));
  assert.ok(vars.some((v) => v.startsWith('HB_POOL_CUSTODY=') && !v.endsWith(gate.custody)));
  delete f.env[CUSTODY_ENV];
  inner.child.kill('SIGKILL');
  const outside = f.job(null);
  await outside.until(/waiting for a slot/);
  assert.equal(gate.releaseSync(), false);
  assert.doesNotMatch(outside.text(), /started /);
  await inner.finish();
  await outside.started();
  assert.equal(await outside.finish(), 0);
});

test('a supervised named command stops on failure to publish its child identity', (t) => {
  const f = project(t, 0);
  const code = `import fs from 'node:fs';
    const rename = fs.renameSync;
    fs.renameSync = (a, b) => { if (b.endsWith('slot-1.lock')) throw Error('test failure'); return rename(a, b); };`;
  const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(code)}`, cli, 'slot', '--pool', 'build', '--',
    process.execPath, '-e', 'setTimeout(() => {}, 30000)'], { env: f.env, cwd: f.cwd, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 126, result.stderr);
  assert.match(result.stderr, /Stopping the named command/);
  assert.equal(f.run(['--pool', 'build', '--', process.execPath, '--version']).status, 0);
});
