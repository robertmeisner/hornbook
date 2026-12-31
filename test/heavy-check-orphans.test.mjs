import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { acquireHeavyCheckSync, groupGone, identityGone, lockDirectory, processStart, slotName } from '../components/backlog/lib/heavy-checks.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { uncollected } from './uncollected.mjs';

const linux = { skip: process.platform !== 'linux' };
const term = [10000, 103, 'SIGTERM'];
const kill = [15000, 103, 'SIGKILL'];

// `capped` is a landing that the landing cap holds back: the limit, the leftover's place and the living checks' kinds by place;
// `pause` is the poll at which the leftover's record cannot be read, so its place does not count toward the cap.
function observe(change, at, capped) {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-orphans-'));
  const other = change === 'other slot';
  const slot = capped?.slot ?? (other ? 2 : 1);
  const env = { HB_HOME: home, HB_TEST_PROC_ROOT: path.join(home, 'proc'), HB_HEAVY_CHECKS: String(capped?.limit ?? slot) };
  const file = path.join(lockDirectory(env), slotName(slot));
  const first = path.join(lockDirectory(env), slotName(1));
  const custody = randomBytes(16).toString('hex');
  const meta = { version: 2, slot, custody, released: true, run: 'old', project: 'p',
    pid: 101, start: 1, supervisor: { pid: 102, start: 2 }, ...(capped && { kind: 'lane' }) };
  const stat = start => `103 (node) S 1 ${'0 '.repeat(17)}${start}`;
  const marker = `HB_HEAVY_CUSTODY=${custody}\0`;
  const signals = [];
  let now = 0;
  const { readFileSync } = fs, { wait } = Atomics, { kill } = process;
  const clock = performance.now;
  const guarded = () => now >= at && fs.existsSync(file + '.custody-reclaim');
  try {
    fs.mkdirSync(lockDirectory(env), { recursive: true });
    if (other) fs.writeFileSync(first, JSON.stringify({ ...meta, slot: 1, start: null, released: false }));
    fs.writeFileSync(file, JSON.stringify(meta));
    // Each living check has a marked helper of its own, which must never get a signal.
    for (const [n, kind] of Object.entries(capped?.living ?? {})) {
      const pid = 200 + Number(n), token = randomBytes(16).toString('hex'), folder = path.join(env.HB_TEST_PROC_ROOT, String(pid));
      fs.writeFileSync(path.join(lockDirectory(env), slotName(n)), JSON.stringify({ ...meta, slot: Number(n), custody: token, released: false, run: 'living', kind, pid: 106, start: 6 }));
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'stat'), stat(7).replace('103', String(pid)));
      fs.writeFileSync(path.join(folder, 'environ'), `HB_HEAVY_CUSTODY=${token}\0`);
    }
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
      if (other && now === 11000) fs.unlinkSync(first);
      if (change === 'new helper' && now === 5000) {
        const late = path.join(env.HB_TEST_PROC_ROOT, '105');
        fs.mkdirSync(late);
        fs.writeFileSync(path.join(late, 'stat'), stat(5).replace('103', '105'));
        fs.writeFileSync(path.join(late, 'environ'), marker);
      }
    };
    process.kill = (pid, signal) => {
      if (signal !== 0) { signals.push([now, pid, signal]); return true; }
      if (pid === 106) return true;
      if (guarded() && ((change?.endsWith('holder') && pid === 101) || (change?.endsWith('supervisor') && pid === 102))) return true;
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    };
    fs.readFileSync = (name, ...args) => {
      if (name === file && guarded() && change === 'lock') return JSON.stringify({ ...meta, run: 'new' });
      if (name === file && capped && now === capped.pause) throw Object.assign(new Error('unreadable'), { code: 'EIO' });
      if (name === '/proc/106/stat') return stat(6);
      if (name === '/proc/105/stat') return stat(5).replace('103', '105');
      if (name === '/proc/105/environ') return Buffer.from(marker);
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
    if (other) {
      const lines = [];
      const holder = acquireHeavyCheckSync({ env, short: true, log: line => lines.push(line) });
      assert.equal(holder.slot, 1);
      assert.deepEqual(signals, [term]);
      return lines.filter(line => line.includes('cleanup'));
    }
    assert.throws(() => acquireHeavyCheckSync({ env, log() {}, ...(capped && { kind: 'landing' }) }), /end of observation/);
    return signals;
  } finally {
    fs.readFileSync = readFileSync;
    process.kill = kill;
    Atomics.wait = wait;
    performance.now = clock;
    removeFolder(home);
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

test('host reports cleanup of slot 2 even when slot 1 opens first', linux, () => {
  assert.deepEqual(observe('other slot'), ['cleanup for run old stopped pid 103']);
});

test('a helper born during grace receives SIGTERM alongside the original helper', linux, () => {
  assert.deepEqual(observe('new helper'), [term, [10000, 105, 'SIGTERM'], kill, [15000, 105, 'SIGKILL']]);
});

test('a landing held back by the landing cap ends the leftovers in the places that hold it back', linux, async (t) => {
  const late = [[13000, 103, 'SIGTERM']];
  for (const [name, capped, expected] of [
    ['only a leftover holds it back', { limit: 3, slot: 1 }, [term, kill]],
    ['a living landing holds it back too', { limit: 4, slot: 2, living: { 1: 'landing' } }, [term, kill]],
    ['the cap was free for one poll', { limit: 3, slot: 4, living: { 1: 'build', 2: 'build' }, pause: 2000 }, late],
    ['the place did not count for one poll while others kept the cap full', { limit: 4, slot: 3, living: { 1: 'landing', 2: 'landing' }, pause: 2000 }, late],
  ]) await t.test(name, () => assert.deepEqual(observe(undefined, undefined, capped), expected));
});

// DH-2695: newer kernels answer ESRCH for the environment of a kernel thread (S) and of an ended, uncollected process (Z).
test('a process without memory of its own does not keep the slot of a finished check', linux, async (t) => {
  for (const state of ['S', 'Z']) await t.test(state, () => {
    const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-no-memory-'));
    const proc = path.join(home, 'proc'), environ = path.join(proc, '103', 'environ');
    fs.mkdirSync(path.dirname(environ), { recursive: true });
    fs.writeFileSync(path.join(proc, '103', 'stat'), `103 (kthreadd) ${state} 1 ${'0 '.repeat(17)}3`);
    const lines = [];
    const env = { HB_HOME: home, HB_TEST_PROC_ROOT: proc, HB_HEAVY_CHECKS: '1', HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '2000' };
    const holder = acquireHeavyCheckSync({ env, log: (line) => lines.push(line) });
    assert.equal(holder.supervise({ pid: DEAD_PID, start: 1 }), true);
    const { readFileSync } = fs;
    fs.readFileSync = (name, ...args) => {
      if (name === environ) throw Object.assign(new Error('no memory'), { code: 'ESRCH' });
      return readFileSync(name, ...args);
    };
    try { assert.equal(holder.releaseSync(), true, lines.join('\n')); } finally { fs.readFileSync = readFileSync; }
  });
});

for (const who of ['holder', 'supervisor']) {
  test(`an ended ${who} that nobody collected does not keep the slot`, linux, async (t) => {
    const { pid } = await uncollected(t);
    const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-uncollected-'));
    const env = { HB_HOME: home, HB_TEST_PROC_ROOT: path.join(home, 'proc'), HB_HEAVY_CHECKS: '1' };
    fs.mkdirSync(env.HB_TEST_PROC_ROOT);
    fs.mkdirSync(lockDirectory(env), { recursive: true });
    const ended = { pid, start: processStart(pid) }, gone = { pid: DEAD_PID, start: 1 };
    const [holder, supervisor] = who === 'holder' ? [ended, gone] : [gone, ended];
    fs.writeFileSync(path.join(lockDirectory(env), slotName(1)), JSON.stringify({ version: 2, slot: 1, custody: randomBytes(16).toString('hex'), project: 'p', run: 'old', ...holder, supervisor }));
    let reports = 0;
    const log = (line) => { if (line.startsWith('still waiting') && ++reports === 10) throw new Error(line); };
    assert.equal(acquireHeavyCheckSync({ env, log, waitLimitMs: 500, pollMs: 50 }).slot, 1);
  });
}

test('a process whose state cannot be read counts as alive', linux, async (t) => {
  const { pid } = await uncollected(t);
  const { readFileSync } = fs;
  fs.readFileSync = (name, ...args) => {
    if (name === `/proc/${pid}/stat`) throw Object.assign(new Error('not allowed'), { code: 'EACCES' });
    return readFileSync(name, ...args);
  };
  try {
    assert.equal(identityGone({ pid, start: 1 }), false);
    assert.equal(groupGone(pid), false);
  } finally { fs.readFileSync = readFileSync; }
});

test('a group counts as gone only when every member has ended, also one that started during the look', linux, () => {
  const { readFileSync, readdirSync } = fs, { kill } = process;
  for (const [late, gone] of [['S', false], ['Z', true]]) {
    let lists = 0;
    fs.readdirSync = (name, ...args) => (name === '/proc' ? (lists++ ? ['700', '701'] : ['700']) : readdirSync(name, ...args));
    fs.readFileSync = (name, ...args) => {
      if (name === '/proc/700/stat') return `700 (sh) Z 1 700 ${'0 '.repeat(16)}1`;
      if (name === '/proc/701/stat') return `701 (sh) ${late} 1 700 ${'0 '.repeat(16)}2`;
      return readFileSync(name, ...args);
    };
    process.kill = () => true;
    try { assert.equal(groupGone(700), gone); } finally { Object.assign(fs, { readFileSync, readdirSync }); process.kill = kill; }
  }
});
