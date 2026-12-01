// DH-1238: placeStandIn links the stand-in and copies only where a link fails; the small source and the injected link keep
// every case off the 126 MB Node executable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { placeStandIn } from './stand-in-binary.mjs';
import { TEST_TMP } from './temp-root.mjs';

const source = path.join(TEST_TMP, 'source-bin');
fs.writeFileSync(source, 'stand-in', { mode: 0o755 });

test('a link gives the destination the source device and inode, and makes the parent folder', () => {
  const dest = path.join(TEST_TMP, 'linked/deeper/bin');
  placeStandIn(dest, { source });
  const a = fs.statSync(source);
  const b = fs.statSync(dest);
  assert.equal(b.dev, a.dev);
  assert.equal(b.ino, a.ino);
});

test('a failing link copies the source and keeps its executable mode', { skip: process.platform === 'win32' }, () => {
  const dest = path.join(TEST_TMP, 'copied/bin');
  placeStandIn(dest, { source, link: () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); } });
  assert.notEqual(fs.statSync(dest).ino, fs.statSync(source).ino);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'stand-in');
  assert.equal(fs.statSync(dest).mode & 0o777, 0o755);
});

test('an existing destination is replaced, not written through', () => {
  const dest = path.join(TEST_TMP, 'replaced/bin');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, 'old');
  placeStandIn(dest, { source });
  assert.equal(fs.readFileSync(dest, 'utf8'), 'stand-in');
  assert.equal(fs.readFileSync(source, 'utf8'), 'stand-in');
  placeStandIn(dest, { source });
  assert.equal(fs.statSync(dest).ino, fs.statSync(source).ino);
});
