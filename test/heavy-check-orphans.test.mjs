import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { acquireHeavyCheckSync, lockDirectory, slotName } from '../components/backlog/lib/heavy-checks.mjs';
import { TEST_TMP } from './temp-root.mjs';

const linux = { skip: process.platform !== 'linux' };
const term = [10000, 103, 'SIGTERM'];
const kill = [15000, 103, 'SIGKILL'];

function observe(change, at) {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-orphans-'));
  const env = { HB_HOME: home, HB_TEST_PROC_ROOT: path.join(home, 'proc'), HB_HEAVY_CHECKS: '1' };
  const file = path.join(lockDirectory(env), slotName(1));
  const custody = randomBytes(16).toString('hex');
  const meta = { version: 2, slot: 1, custody, released: true, run: 'old', project: 'p',
    pid: 101, start: 1, supervisor: { pid: 102, start: 2 } };
  const stat = start => `103 (node) S 1 ${'0 '.repeat(17)}${start}`;
  const marker = `HB_HEAVY_CUSTODY=${custody}\0`;
  const signals = [];
  let now = 0;
  const { readFileSync } = fs, { wait } = Atomics, { kill } = process;
  const clock = performance.now;
  const guarded = () => now >= at && fs.existsSync(file + '.custody-reclaim');
  try {
    fs.mkdirSync(lockDirectory(env), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(meta));
    const helper = path.join(env.HB_TEST_PROC_ROOT, '103');
    fs.mkdirSync(helper, { recursive: true });
    fs.writeFileSync(path.join(helper, 'stat'), stat(3));
    fs.writeFileSync(path.join(helper, 'environ'), marker);
    // An unreadable child counts via its parent, but has no proof for a signal.
    const child = path.join(env.HB_TEST_PROC_ROOT, '104');
    fs.mkdirSync(path.join(child, 'environ'), { recursive: true });
    fs.writeFileSync(path.join(child, 'stat'), stat(4).replace('103 (node) S 1 ', '104 (node) S 103 '));
    performance.now = () => now;
    Atomics.wait = () => {
      if (now >= 15000) throw new Error('end of observation');
      now += 1000;
    };
    process.kill = (pid, signal) => {
      if (signal !== 0) { signals.push([now, pid, signal]); return true; }
      if (guarded() && ((change?.endsWith('holder') && pid === 101) || (change?.endsWith('supervisor') && pid === 102))) return true;
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    };
    fs.readFileSync = (name, ...args) => {
      if (name === file && guarded() && change === 'lock') return JSON.stringify({ ...meta, run: 'new' });
      if (name === '/proc/104/environ') throw new Error('unreadable');
      if (name === '/proc/104/stat') return stat(4);
      if (guarded() && change?.startsWith('uncertain') && ['/proc/101/stat', '/proc/102/stat'].includes(name)) throw new Error('unreadable');
      if (name === '/proc/101/stat' || name === '/proc/102/stat') return stat(name === '/proc/101/stat' ? 1 : 2);
      if (name === '/proc/103/stat') {
        if (guarded() && change === 'missing stat') throw new Error('unreadable');
        return stat(guarded() && change === 'start' ? 4 : 3);
      }
      if (name === '/proc/103/environ') {
        if (guarded() && change === 'missing marker') throw new Error('unreadable');
        return Buffer.from(guarded() && change === 'marker' ? 'X' + marker : marker);
      }
      return readFileSync(name, ...args);
    };
    assert.throws(() => acquireHeavyCheckSync({ env, log() {} }), /end of observation/);
    return signals;
  } finally {
    fs.readFileSync = readFileSync;
    process.kill = kill;
    Atomics.wait = wait;
    performance.now = clock;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('host waits ten seconds then gives a survivor five more', linux, () => {
  assert.deepEqual(observe(), [term, kill]);
});

for (const change of ['lock', 'holder', 'supervisor', 'uncertain holder', 'uncertain supervisor', 'start', 'marker', 'missing stat', 'missing marker']) {
  test(`host rechecks ${change} before each signal`, linux, () => {
    assert.deepEqual(observe(change, 10000), []);
    assert.deepEqual(observe(change, 15000), [term]);
  });
}
