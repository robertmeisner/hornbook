import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { probePump } from '../src/pump-monitor.mjs';
import { readPumpStatus } from '../src/pump-status.mjs';
import { fixture, inspect } from './startup-fixture.mjs';

test('restart, release handover, manual stop and account change', { skip: process.platform !== 'linux', timeout: 120000 }, async t => {
  const { home, project, env } = fixture();
  for (const id of ['personal', 'work']) {
    const dir = path.join(home, id);
    fs.mkdirSync(dir);
    fs.mkdirSync(dir + '-codex');
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id } }));
    fs.writeFileSync(path.join(dir + '-codex', 'auth.json'), JSON.stringify({ tokens: { account_id: id, access_token: env.ANTHROPIC_API_KEY } }));
  }
  const cli = path.resolve('bin/hb.mjs');
  env.PROJECT = project;
  const loader = path.join(home, 'idle.mjs');
  fs.writeFileSync(loader, `
    export function resolve(specifier, context, next) {
      if (context.parentURL?.includes('/bin/hb') && ['../src/pump-continuous.mjs', '../src/startup.mjs'].includes(specifier))
        return { url: ${JSON.stringify(new URL('./startup-child.mjs', import.meta.url).href)}, shortCircuit: true };
      return next(specifier, context);
    }
  `);
  fs.appendFileSync(path.join(home, 'manager.mjs'), `
    import { register } from 'node:module';
    register('./idle.mjs', import.meta.url);
  `);
  const command = (...args) => [process.execPath, cli, ...args, '--project', project];
  const manual = command('pump', '--continuous', '--as', 'codex:owner', '--builds', '3', '--grooms', '1', '--land', '--lane', '2');
  const run = ([exe, ...args], status = 0) => {
    const r = spawnSync(exe, args, { windowsHide: true, env, encoding: 'utf8', timeout: 120000 });
    inspect(r.stdout + r.stderr);
    assert.equal(r.status, status, r.stdout + r.stderr);
    return r.stdout + r.stderr;
  };
  const preview = run(command('startup', 'enable', '--yes'));
  const unit = fs.readFileSync(JSON.parse(preview.match(/^Entry (.+)$/m)[1]), 'utf8');
  inspect(unit);
  const login = [...unit.match(/^ExecStart=:(.+)$/m)[1].matchAll(/"(?:[^"\\]|\\.)*"/g)].map(m => JSON.parse(m[0]).replaceAll('%%', '%'));
  assert.deepEqual(login.slice(0, 4), [process.execPath, cli, 'pump', '--continuous']);
  const state = () => {
    const dir = path.join(home, '.local/state/hornbook/startup', login[5]);
    const files = fs.readdirSync(dir);
    for (const file of files) inspect(fs.readFileSync(path.join(dir, file), 'utf8'));
    return JSON.parse(fs.readFileSync(path.join(dir, files.find(f => f !== 'consent.json'))));
  };
  function launch([exe, ...args], extra = {}) {
    const child = spawn(exe, args, { windowsHide: true, env: { ...env, ...extra } });
    const ready = Promise.withResolvers();
    let output = '', pid;
    const receive = data => {
      output += data;
      const match = output.match(/^READY (\d+) (.+)\n/m);
      if (match) { pid = Number(match[1]); ready.resolve({ pid, settings: JSON.parse(match[2]) }); }
    };
    child.stdout.on('data', receive);
    child.stderr.on('data', receive);
    const exited = new Promise(resolve => child.once('exit', code => {
      if (code === 0 && !unit.includes('ExitType=cgroup') && pid && pid !== child.pid) process.kill(pid, 'SIGTERM');
      resolve(code);
    }));
    const closed = new Promise(resolve => child.once('close', () => {
      ready.resolve({ output });
      resolve(output);
    }));
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      if (pid && pid !== child.pid && (await probePump(project))?.pid === pid) process.kill(pid, 'SIGTERM');
      inspect(await closed);
    });
    return { ready: ready.promise, exited, closed, async stop(signal) {
      assert.equal((await probePump(project))?.pid, pid);
      process.kill(pid, signal);
      inspect(await closed);
    } };
  }
  env.BOOT = 'one';
  env.DEFAULT = 'personal';
  const first = launch(manual, { PREPARING: 'b true' });
  assert.ok((await first.ready).pid);
  await first.stop('SIGTERM');
  assert.equal(state().stopped, false);
  assert.match(run(login, 1), /new boot/);
  env.BOOT = 'two';
  env.DEFAULT = 'work';
  const contenders = [launch(login), launch(login)];
  const results = await Promise.all(contenders.map(c => c.ready));
  assert.equal(results.filter(r => r.pid).length, 1, JSON.stringify(results));
  const winner = results.findIndex(r => r.pid);
  assert.match(results[1 - winner].output, /already running|new boot/);
  const settings = { as: 'codex:owner', builds: 3, grooms: 1, land: true, lane: 2, profile: 'personal' };
  assert.deepEqual(results[winner].settings, settings);
  assert.deepEqual(state().accounts.map(a => a.reference), ['personal', 'personal-codex'].map(d => path.join(home, d)));
  await contenders[winner].stop('SIGTERM');
  env.BOOT = 'three';
  assert.match(run(login, 1), /stopped manually/);
  const fresh = launch(manual, { DEFAULT: 'personal', PREPARING: 'b true' });
  await fresh.ready;
  await fresh.stop('SIGTERM');
  env.BOOT = 'four';
  env.MAPPING = 'work';
  assert.match(run(login, 1), /account or profile changed/);
  assert.equal(await probePump(project), null);
  delete env.MAPPING;
  const service = launch(login, { MOVE: '1', PREPARING: 'b true' });
  const successor = await service.ready;
  assert.equal(await service.exited, 0);
  assert.deepEqual(successor.settings, settings);
  assert.equal(readPumpStatus(project).release, 'r2');
  assert.equal(state().boot, 'four');
  assert.equal(state().stopped, false);
  await service.stop('SIGINT');
  assert.match(await service.closed, /handed over to pump/);
  env.BOOT = 'five';
  assert.match(run(login, 1), /stopped manually/);
  const ordinary = launch(manual);
  await ordinary.ready;
  await ordinary.stop('SIGTERM');
  env.BOOT = 'six';
  assert.match(run(login, 1), /stopped manually/);
  const eligible = launch(manual, { PREPARING: 'b true' });
  await eligible.ready;
  await eligible.stop('SIGTERM');
  assert.equal(state().land, true);
  env.FAIL_RELOAD = '1';
  assert.match(run(command('startup', 'disable', '--yes'), 1), /daemon-reload/);
  delete env.FAIL_RELOAD;
  env.BOOT = 'after-failed-disable';
  assert.match(run(command('startup', 'enable', '--yes')), /waiting/);
  assert.doesNotMatch(run(command('startup', 'status')), /Saved continuous settings/);
  assert.match(run(login, 1), /waiting/);
  const resumed = launch(manual, { PREPARING: 'b true' });
  await resumed.ready;
  await resumed.stop('SIGTERM');
  assert.equal(state().land, true);
  const unprofiled = launch(manual, { DEFAULT: '', PREPARING: 'b true' });
  await unprofiled.ready;
  await unprofiled.stop('SIGTERM');
  env.BOOT = 'seven';
  assert.match(run(command('startup', 'status')), /waiting.*verifiable account/);
  assert.match(run(login, 1), /waiting/);
  run(command('startup', 'disable', '--yes'));
  assert.match(run(login, 1), /disabled/);
});
