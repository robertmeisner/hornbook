import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import test from 'node:test';
import { monitorAddress } from '../src/pump-monitor.mjs';
import { pumpLockAddress } from '../src/pump-status.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('Darwin measures the monitor separately when the pump still fits', { skip: process.platform === 'win32' }, (t) => {
  const platform = process.platform;
  t.after(() => Object.defineProperty(process, 'platform', { value: platform }));
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  fs.mkdirSync(`${TEST_TMP}/.git`);
  let tmp = '/' + 'x'.repeat(61);
  t.mock.method(os, 'tmpdir', () => tmp);
  assert.equal(Buffer.byteLength(monitorAddress(TEST_TMP)), 103);
  tmp += 'x';
  assert.equal(Buffer.byteLength(pumpLockAddress(TEST_TMP)), 101);
  const bytes = Buffer.byteLength(monitorAddress(TEST_TMP));
  assert.ok(bytes <= 103, `monitor address is ${bytes} bytes, maximum 103`);
});
