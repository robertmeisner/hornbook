// DH-143: the test cap for several active builds, the wrapper's arguments and exit rule, and the invalid override.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { activeBuilds, testConcurrency } from '../components/workflows/.shared/test-concurrency.mjs';
import { exitCodeOf, suiteArgs } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WRAPPER = path.join(root, 'test/run-suite.mjs');
// A build's own count must not leak into a child run: the override is set only where a test sets it.
const envWithout = () => { const e = { ...process.env }; delete e.HB_ACTIVE_BUILDS; return e; };

test('testConcurrency: no cap for one build; otherwise the cores shared out, at least 2', () => {
  assert.equal(testConcurrency({ cores: 20, active: 1 }), null);
  assert.equal(testConcurrency({ cores: 20, active: 4 }), 5);
  assert.equal(testConcurrency({ cores: 20, active: 6 }), 3);
  assert.equal(testConcurrency({ cores: 20, active: 2 }), 10);
  assert.equal(testConcurrency({ cores: 20, active: 12 }), 2);
  assert.equal(testConcurrency({ cores: 1, active: 4 }), 2);
});

test('suiteArgs: every build gets the timeout; several builds add the cap before the files', () => {
  assert.deepEqual(suiteArgs({ cores: 20, active: 1 }), ['--test', '--test-timeout=2400000', 'test/**/*.test.mjs']);
  assert.deepEqual(suiteArgs({ cores: 20, active: 4 }), ['--test', '--test-timeout=2400000', '--test-concurrency=5', 'test/**/*.test.mjs']);
});

test('activeBuilds: a positive whole number override is used as given; anything else fails and names the variable', () => {
  assert.equal(activeBuilds({ HB_ACTIVE_BUILDS: '3' }, TEST_TMP), 3);
  // An empty value is unset: the count then comes from the checkout, which this folder has none of.
  assert.equal(activeBuilds({ HB_ACTIVE_BUILDS: '' }, TEST_TMP), 1);
  for (const bad of ['0', 'four', '1.5', '-2', ' 3']) {
    assert.throws(() => activeBuilds({ HB_ACTIVE_BUILDS: bad }, TEST_TMP), (e) => e.message.includes('HB_ACTIVE_BUILDS') && e.message.includes(JSON.stringify(bad)), bad);
  }
});

test('exitCodeOf: the suite status; a signal, a missing status or a start error is 1', () => {
  assert.equal(exitCodeOf({ status: 0 }), 0);
  assert.equal(exitCodeOf({ status: 3 }), 3);
  assert.equal(exitCodeOf({ status: null, signal: 'SIGKILL' }), 1);
  assert.equal(exitCodeOf({ status: null, error: new Error('spawn ENOENT') }), 1);
  assert.equal(exitCodeOf({ status: 0, error: new Error('spawn EPERM') }), 1);
});

test('the wrapper with an invalid override exits 1 before any test starts, and names the variable', () => {
  // An empty folder: the wrapper is run by its absolute path, so only the override decides what happens.
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'wrapper-'));
  const run = spawnSync(process.execPath, [WRAPPER], { cwd: dir, encoding: 'utf8', env: { ...envWithout(), HB_ACTIVE_BUILDS: '0' } });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /HB_ACTIVE_BUILDS/);
  assert.equal(run.stdout, '');
});
