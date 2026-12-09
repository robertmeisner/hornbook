// DH-1731: the decision whether a workflow run gets a temp folder in memory, the launch-time sweep of leftovers, the
// run.memoryTmp setting and hb doctor's line. Facts are injected; the folder tests use a folder under TEST_TMP as the root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { printDoctor } from '../src/doctor.mjs';
import { validate } from '../src/manifest.mjs';
import { memoryTmpDecision, memoryTmpFacts, memoryTmpFor, sweepMemoryTmp } from '../src/run-memory-tmp.mjs';
import { markTempOwner } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const GB = 1e9;
const LINUX = process.platform === 'linux';
const USABLE = { platform: 'linux', root: '/dev/shm', uid: 1000, setting: undefined, tmpfs: true, writable: true, noexec: false, free: 8 * GB, folder: null };
const project = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
const caller = { TMPDIR: '/caller/tmp', TMP: '/caller/tmp', TEMP: '/caller/tmp' };
const runEnv = (facts) => ({ ...caller, ...memoryTmpFor(project, {}, facts)?.env });

test('usable facts say yes with the per-user folder and its free space', () => {
  assert.deepEqual(memoryTmpDecision(USABLE), { available: true, root: '/dev/shm', dir: path.join('/dev/shm', 'hb-run-1000'), free: 8 * GB });
  assert.equal(memoryTmpDecision({ ...USABLE, folder: { symlink: false, directory: true, uid: 1000, mode: 0o700 } }).available, true);
});

test('a non-tmpfs root, under 2 GB free, run.memoryTmp false and a symlinked folder each say no with their own reason and keep the caller TMPDIR', () => {
  const cases = {
    'not a tmpfs': { ...USABLE, tmpfs: false },
    'below the 2.0 GB': { ...USABLE, free: 1.5 * GB },
    'run.memoryTmp is false': { ...USABLE, setting: false },
    'is a symlink': { ...USABLE, folder: { symlink: true, directory: false, uid: 1000, mode: 0o777 } },
  };
  const reasons = new Set();
  for (const [expected, facts] of Object.entries(cases)) {
    const d = memoryTmpDecision(facts);
    assert.equal(d.available, false, expected);
    assert.ok(d.reason.includes(expected), `${expected} in ${d.reason}`);
    reasons.add(d.reason);
    assert.deepEqual(runEnv(facts), caller, `${expected}: the run environment keeps the caller's temp folder`);
  }
  assert.equal(reasons.size, 4);
  // The other refusals name their cause too.
  assert.match(memoryTmpDecision({ ...USABLE, platform: 'darwin' }).reason, /darwin, not Linux/);
  assert.match(memoryTmpDecision({ ...USABLE, folder: { symlink: false, directory: true, uid: 0, mode: 0o700 } }).reason, /owned by uid 0, not 1000/);
  assert.match(memoryTmpDecision({ ...USABLE, folder: { symlink: false, directory: true, uid: 1000, mode: 0o755 } }).reason, /mode 0755, not 0700/);
  assert.match(memoryTmpDecision({ ...USABLE, noexec: true }).reason, /noexec/);
});

test('the facts read a symlinked hb-run-<uid> under the root as a symlink, which says no', { skip: !LINUX && 'Linux only: the folder is a Linux feature' }, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'shm-'));
  const elsewhere = fs.mkdtempSync(path.join(TEST_TMP, 'elsewhere-'));
  fs.symlinkSync(elsewhere, path.join(root, `hb-run-${process.getuid()}`));
  const env = { HB_TEST_MEMORY_TMP_ROOT: root, HB_TEST_DISK_FREE_BYTES: String(8 * GB) };
  const facts = memoryTmpFacts(project, env);
  assert.match(memoryTmpDecision(facts).reason, /is a symlink/);
  assert.equal(memoryTmpFor(project, env), null);
  assert.deepEqual(fs.readdirSync(elsewhere), [], 'nothing is made through the link');
});

test('a launch-time sweep removes a leftover of an exited owner and an old one without a record, and keeps a live owner\'s', { skip: !LINUX && 'Linux only' }, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'shm-'));
  const env = { HB_TEST_MEMORY_TMP_ROOT: root, HB_TEST_DISK_FREE_BYTES: String(8 * GB) };
  const dir = path.join(root, `hb-run-${process.getuid()}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const exited = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true }).pid;
  const dead = fs.mkdtempSync(path.join(dir, 'run-'));
  fs.writeFileSync(path.join(dead, 'owner.json'), JSON.stringify({ pid: exited, host: os.hostname() }));
  const live = markTempOwner(fs.mkdtempSync(path.join(dir, 'run-')));
  const old = fs.mkdtempSync(path.join(dir, 'run-'));
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
  const young = fs.mkdtempSync(path.join(dir, 'run-'));
  const made = memoryTmpFor(project, env);
  assert.ok(made, 'the launch makes its folder');
  assert.equal(fs.existsSync(dead), false, 'the exited owner\'s leftover is removed');
  assert.equal(fs.existsSync(old), false, 'a day-old leftover without a record is removed');
  assert.equal(fs.existsSync(live), true, 'the live test process\'s folder is kept');
  assert.equal(fs.existsSync(young), true, 'a young folder without a record is kept');
  assert.deepEqual(sweepMemoryTmp(dir), [], 'the new folder is owned by this live process and kept');
  assert.equal(path.dirname(made.dir), dir);
});

test('the manifest refuses run.memoryTmp "no" and another key under run, naming them, and accepts false', () => {
  const m = { name: 'p', version: '1.0.0', components: {} };
  assert.doesNotThrow(() => validate({ ...m, run: { memoryTmp: false } }));
  assert.throws(() => validate({ ...m, run: { memoryTmp: 'no' } }), /run\.memoryTmp must be true or false/);
  assert.throws(() => validate({ ...m, run: { tmp: false } }), /run\.tmp is not a setting/);
  assert.throws(() => validate({ ...m, run: false }), /run must be an object/);
});

test('hb doctor prints one line: in memory with its free space, or not because run.memoryTmp is false', () => {
  const printed = (facts) => {
    const lines = [];
    const say = console.log;
    console.log = (line = '') => lines.push(...String(line).split('\n'));
    const report = { project, active: 'test', spend: { unavailable: 'test' }, backlog: { state: 'missing' }, claimReleases: { guidance: 'claims', state: 'ok', claims: [] },
      components: [], warnings: [], drift: [], memoryTmp: memoryTmpDecision(facts) };
    try { printDoctor(report); } finally { console.log = say; }
    return lines.filter((l) => l.startsWith('memory tmp:'));
  };
  assert.deepEqual(printed(USABLE), [`memory tmp: runs here get a private temp folder in memory under ${path.join('/dev/shm', 'hb-run-1000')} (8.0 GB free)`]);
  assert.deepEqual(printed({ ...USABLE, setting: false }), ['memory tmp: runs here do not get an in-memory temp folder: run.memoryTmp is false in hornbook.json']);
});
