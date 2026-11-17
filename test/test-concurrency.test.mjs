// DH-155: the test cap for the test runs going at once, the wrapper's arguments and exit rule.
import assert from 'node:assert/strict';
import test from 'node:test';
import { exitCodeOf, suiteArgs, testConcurrency } from './run-suite.mjs';

test('testConcurrency: no cap for one run; otherwise the cores shared out, at least 2', () => {
  assert.equal(testConcurrency({ cores: 20, active: 1 }), null);
  assert.equal(testConcurrency({ cores: 20, active: 4 }), 5);
  assert.equal(testConcurrency({ cores: 20, active: 6 }), 3);
  assert.equal(testConcurrency({ cores: 20, active: 2 }), 10);
  assert.equal(testConcurrency({ cores: 20, active: 12 }), 2);
  assert.equal(testConcurrency({ cores: 1, active: 4 }), 2);
});

test('suiteArgs: every run gets the timeout; several runs add the cap before the files', () => {
  assert.deepEqual(suiteArgs({ cores: 20, active: 1 }), ['--test', '--test-timeout=1800000', 'test/**/*.test.mjs']);
  assert.deepEqual(suiteArgs({ cores: 20, active: 4 }), ['--test', '--test-timeout=1800000', '--test-concurrency=5', 'test/**/*.test.mjs']);
});

test('exitCodeOf: the suite status; a signal, a missing status or a start error is 1', () => {
  assert.equal(exitCodeOf({ status: 0 }), 0);
  assert.equal(exitCodeOf({ status: 3 }), 3);
  assert.equal(exitCodeOf({ status: null, signal: 'SIGKILL' }), 1);
  assert.equal(exitCodeOf({ status: null, error: new Error('spawn ENOENT') }), 1);
  assert.equal(exitCodeOf({ status: 0, error: new Error('spawn EPERM') }), 1);
});
