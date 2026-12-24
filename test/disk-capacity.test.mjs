// DH-1552: the disk decision a worktree launch makes from a free-space reading and the release's `disk.runGB`, the
// reading's test seam, and the manifest check of the setting. The launch and preflight wiring is in disk-capacity-launch.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { diskCheck, diskDecision, readFree } from '../src/disk-capacity.mjs';
import { validate } from '../src/manifest.mjs';
import { writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const GB = 1e9;
const WHERE = path.join(TEST_TMP, 'archon-home', 'workspaces');

test('10 GB free below disk.runGB 15 refuses, naming the free space, the need, the path and the setting', () => {
  const d = diskDecision({ free: 10 * GB, needGB: 15, path: WHERE });
  assert.equal(d.ok, false);
  assert.match(d.line, /^disk: /);
  // A run reads the limit from the active release, so a lower one counts only once it is built, applied and committed.
  for (const part of ['10.0 GB free', '15.0 GB', WHERE, 'lower disk.runGB in hornbook.json', 'hb build --bump patch', 'hb apply', 'commit what hb apply lists']) assert.ok(d.line.includes(part), `${part} in ${d.line}`);
});

test('40 GB free admits disk.runGB 15 with 25 GB left; no setting and an unreadable reading admit and say so', () => {
  const fits = diskDecision({ free: 40 * GB, needGB: 15, path: WHERE });
  assert.equal(fits.ok, true);
  for (const part of ['disk: ', '40.0 GB free', '15.0 GB needed', '25.0 GB left']) assert.ok(fits.line.includes(part), `${part} in ${fits.line}`);
  const unset = diskDecision({ free: 40 * GB, path: WHERE });
  assert.equal(unset.ok, true);
  assert.match(unset.line, /^disk: 40\.0 GB free/);
  assert.match(unset.line, /disk\.runGB is not set/);
  const unreadable = diskDecision({ error: 'EACCES: permission denied', needGB: 15, path: WHERE });
  assert.equal(unreadable.ok, true);
  assert.match(unreadable.line, /^disk: /);
  for (const part of [WHERE, 'EACCES: permission denied']) assert.ok(unreadable.line.includes(part), `${part} in ${unreadable.line}`);
});

test('the reading takes the seam, or the nearest existing folder, and the release file gives the requirement', () => {
  assert.deepEqual(readFree(WHERE, { HB_TEST_DISK_FREE_BYTES: String(10 * GB) }), { free: 10 * GB });
  assert.match(readFree(WHERE, { HB_TEST_DISK_FREE_BYTES: 'unreadable' }).error, /unreadable/);
  // A missing workspaces folder is read on its nearest existing parent, as a first run finds it.
  const real = readFree(path.join(TEST_TMP, 'no', 'such', 'workspaces'), {});
  assert.ok(Number.isFinite(real.free) && real.free >= 0, JSON.stringify(real));
  const release = path.join(TEST_TMP, 'release');
  fs.mkdirSync(path.join(release, 'archon/hornbook/.shared'), { recursive: true });
  const env = { HB_TEST_DISK_FREE_BYTES: String(10 * GB) };
  assert.match(diskCheck(release, WHERE, env).line, /disk\.runGB is not set/, 'a release without disk.json has no requirement');
  writeJson(path.join(release, 'archon/hornbook/.shared/disk.json'), { runGB: 15 });
  assert.equal(diskCheck(release, WHERE, env).ok, false);
});

test('the manifest accepts disk.runGB 15 and refuses 0, a string and another key, naming the key', () => {
  const m = { name: 'p', version: '1.0.0', components: {} };
  assert.doesNotThrow(() => validate({ ...m, disk: { runGB: 15 } }));
  assert.throws(() => validate({ ...m, disk: { runGB: 0 } }), /disk\.runGB must be a positive number/);
  assert.throws(() => validate({ ...m, disk: { runGB: '15' } }), /disk\.runGB must be a positive number/);
  assert.throws(() => validate({ ...m, disk: { reserveGB: 5 } }), /disk\.reserveGB is not a setting/);
  assert.throws(() => validate({ ...m, disk: 15 }), /disk must be an object/);
});
