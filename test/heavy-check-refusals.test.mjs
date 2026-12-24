// DH-2803: Windows refuses a file that another process is removing or has open, for a few milliseconds. Such a refusal
// must cost a check neither its place in the line nor its slot. The cases run on every system: one fs function refuses
// a file while process.platform says win32, and both are put back afterwards.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { acquireHeavyCheck, acquireHeavyCheckSync, lockDirectory, processStart, slotName } from '../components/workflows/.shared/heavy-checks.mjs';

const runner = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'components/backlog/lib/heavy-check-run.mjs');
const SLOT = /slot-1\.lock$/;
const WAITING = /wait-[^/\\]*\.json$/;
// No system gives a process this pid.
const GONE = 2 ** 31 - 1;

// Runs action while fs[name] refuses the first `times` calls for a file; the file is the last path argument.
async function refusing({ name, file, times = 3, code = 'EPERM', platform = 'win32' }, action) {
  const real = fs[name], system = Object.getOwnPropertyDescriptor(process, 'platform');
  const last = ['renameSync', 'linkSync'].includes(name) ? 1 : 0;
  let refused = 0;
  fs[name] = (...args) => {
    if (refused < times && file.test(String(args[last]))) {
      refused++;
      throw Object.assign(new Error(`${code}: operation not permitted, '${args[last]}'`), { code });
    }
    return real.apply(fs, args);
  };
  Object.defineProperty(process, 'platform', { ...system, value: platform });
  try { return { result: await action(), refused }; }
  finally {
    fs[name] = real;
    Object.defineProperty(process, 'platform', system);
  }
}

function setup() {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-refusals-'));
  const dir = lockDirectory({ HB_HOME: home });
  fs.mkdirSync(dir, { recursive: true });
  const log = [];
  const options = { project: '/work/refused', run: 'refused', env: { HB_HOME: home, HB_HEAVY_CHECKS: '1' }, log: (text) => log.push(text) };
  return { home, dir, log, options, files: () => fs.readdirSync(dir).sort() };
}

for (const [name, file, code] of [['writeFileSync', SLOT, 'EPERM'], ['renameSync', WAITING, 'EACCES'], ['rmSync', WAITING, 'EBUSY']]) {
  test(`a short refusal of ${name} does not cost a check its place`, async () => {
    const { log, options, files } = setup();
    await refusing({ name, file, code }, async () => {
      const holder = await acquireHeavyCheck(options);
      assert.deepEqual(log, []);
      assert.equal(holder.slot, 1);
      assert.deepEqual(files(), [slotName(1)], 'the waiting record is gone');
      assert.equal(holder.releaseSync(), true);
    }).then(({ refused }) => assert.equal(refused, 3));
    assert.deepEqual(files(), []);
  });
}

test('a short refusal does not stop a check from taking the slot an ended check left', async () => {
  const { dir, log, options, files } = setup();
  fs.writeFileSync(path.join(dir, slotName(1)), JSON.stringify({ version: 1, slot: 1, pid: GONE, start: 1, project: '/work/ended', run: 'ended' }));
  const link = await refusing({ name: 'linkSync', file: /slot-1\.lock\.reclaim$/ }, async () => {
    const remove = await refusing({ name: 'rmSync', file: SLOT }, () => acquireHeavyCheckSync(options));
    assert.deepEqual(log, ['reclaimed slot 1 from /work/ended (run ended)']);
    assert.equal(remove.result.slot, 1);
    assert.equal(remove.refused, 3);
    assert.deepEqual(files(), [slotName(1)]);
    assert.equal(remove.result.releaseSync(), true);
  });
  assert.equal(link.refused, 3);
  assert.deepEqual(files(), []);
});

test('a short refusal keeps the slot when the supervisor is recorded and frees it at the end', async () => {
  const { dir, log, options, files } = setup();
  const { result: holder } = await refusing({ name: 'rmSync', file: SLOT, times: 0 }, () => acquireHeavyCheckSync(options));
  const recorded = await refusing({ name: 'renameSync', file: SLOT }, () => holder.supervise({ pid: GONE, start: null }));
  assert.deepEqual(log, []);
  assert.deepEqual(recorded, { result: true, refused: 3 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, slotName(1)), 'utf8')).supervisor.pid, GONE);
  const freed = await refusing({ name: 'readFileSync', file: SLOT }, () => refusing({ name: 'rmSync', file: SLOT }, () => holder.releaseSync()));
  assert.deepEqual(freed, { result: { result: true, refused: 3 }, refused: 3 });
  assert.deepEqual(files(), []);
});

test('a short refusal keeps the slot of a landing check when its supervisor registers', () => {
  const { home, dir } = setup();
  const lockFile = path.join(dir, slotName(1)), handoff = path.join(home, 'handoff.json');
  const held = { pid: process.pid, start: processStart(process.pid), slot: 1 };
  fs.writeFileSync(lockFile, JSON.stringify({ version: 1, ...held, project: home, run: 'landing' }));
  // The platform is put back before the check starts, so its command runs in this system's own shell.
  const preload = `import fs from 'node:fs';
const real = fs.renameSync, system = Object.getOwnPropertyDescriptor(process, 'platform');
let refused = 0;
Object.defineProperty(process, 'platform', { ...system, value: 'win32' });
fs.renameSync = (...args) => {
  if (refused++ < 3) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
  fs.renameSync = real;
  Object.defineProperty(process, 'platform', system);
  return real.apply(fs, args);
};`;
  const res = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, runner, lockFile, JSON.stringify(held), handoff, `"${process.execPath}" -e 0`], { encoding: 'utf8', windowsHide: true });
  assert.equal(JSON.parse(fs.readFileSync(handoff, 'utf8')).note, null);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).supervisor.pid, res.pid);
});

test('a refusal that lasts is reported and the check runs without a slot', async () => {
  const { log, options, files } = setup();
  const attempt = async (platform) => {
    const started = performance.now();
    const { result, refused } = await refusing({ name: 'writeFileSync', file: SLOT, times: Infinity, platform }, () => acquireHeavyCheckSync(options));
    assert.equal(result.slot, null);
    assert.equal(result.fallback, true);
    assert.match(log.pop(), /^cannot use coordination storage .*; running without a slot$/);
    assert.deepEqual(log, []);
    assert.deepEqual(files(), []);
    return { ms: performance.now() - started, refused };
  };
  assert.equal((await attempt('linux')).refused, 1, 'other systems report it at once');
  const { ms } = await attempt('win32');
  assert.ok(ms > 1000, `tried for ${Math.round(ms)} ms`);
});
