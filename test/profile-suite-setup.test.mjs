// DH-2293: scripts/profile-suite-setup.mjs counts git and Node processes however a test starts them, per test file,
// with the file's test counts, and names a child it cannot count. The fixture runs through the real test runner.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { defaultSample, profile } from '../scripts/profile-suite-setup.mjs';

const FIXTURE = path.join(import.meta.dirname, 'fixtures/profile-suite-setup');

test('counts git and Node by every start route, per test file, and names what it cannot count', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'profile-'));
  const file = path.join(dir, 'starts.test.mjs');
  fs.copyFileSync(path.join(FIXTURE, 'starts.mjs'), file);
  fs.copyFileSync(path.join(FIXTURE, 'child.mjs'), path.join(dir, 'child.mjs'));
  let output = '';
  // A nested run takes a test root of its own and no heavy-check slot (docs/testing.md, "Nested test runs").
  const env = { ...process.env, HB_TEST_TMP: path.join(dir, 'tmp'), HB_HEAVY_CHECKS: '0' };
  const out = profile(['--files', file], { env, stderr: { write: (t) => { output += t; } } });
  const row = out.files[file];
  assert.ok(row, output);
  assert.deepEqual({ tests: row.tests, pass: row.pass, fail: row.fail }, { tests: 2, pass: 2, fail: 0 }, output);
  assert.deepEqual(row.git, { count: 4, subcommands: { 'check-ref-format': 1, 'hash-object': 1, stripspace: 1, version: 1 } });
  assert.deepEqual(row.node, { count: 4, scripts: { '…/child.mjs': 2, '(eval)': 1, '(test file)': 1 } });
  assert.deepEqual(out.sample.files, [file]);
  assert.equal(out.total.tests, 2);
  assert.equal(typeof row.loadStart, 'number');
  assert.ok(out.uncounted.some((u) => u.command === path.basename(process.execPath) && u.starts === 1 && u.kinds.join() === 'git,node'), JSON.stringify(out.uncounted));
});

test('the default sample is every 20th suite file in sorted order', () => {
  const sample = defaultSample();
  assert.ok(sample.length >= 40, `${sample.length}`);
  assert.deepEqual(sample, [...sample].sort());
  assert.ok(sample.every((f) => /^test\/.*\.test\.mjs$/.test(f)));
});
