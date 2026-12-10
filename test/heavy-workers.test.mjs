// DH-1644 (issue #187): each admitted heavy check gets its share of the cores in HB_HEAVY_WORKERS, and this repository's
// runner never passes more test workers than that budget. Pure functions only: no process, network or Archon.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as heavy from '../components/backlog/lib/heavy-checks.mjs';
import { suiteArgs, testConcurrency } from './run-suite.mjs';

test('the worker budget: max(1, floor(cores / limit)) per admitted check, none with the limit off', () => {
  assert.equal(heavy.WORKERS_ENV, 'HB_HEAVY_WORKERS');
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 2 }), 10);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 3 }), 6);
  assert.equal(heavy.heavyWorkers({ cores: 1, limit: 2 }), 1);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 0 }), null);
});

test('the suite honours the budget: a positive integer caps the concurrency, any other value is ignored', () => {
  assert.equal(testConcurrency({ cores: 20, limit: 2, workers: '3' }), 3);
  assert.equal(testConcurrency({ cores: 20, limit: 2 }), 10);
  assert.equal(testConcurrency({ cores: 20, limit: 2, workers: 'abc' }), 10);
  // A budget above the share leaves it; a budget below the floor of 2 still caps it.
  assert.equal(testConcurrency({ cores: 20, limit: 2, workers: '16' }), 10);
  assert.equal(testConcurrency({ cores: 20, limit: 2, workers: '1' }), 1);
  for (const workers of ['0', '-2', '2.5', '']) assert.equal(testConcurrency({ cores: 20, limit: 2, workers }), 10, workers);
  // With no other cap the budget is the cap.
  assert.equal(testConcurrency({ cores: 20, active: 1, workers: '4' }), 4);
  assert.equal(testConcurrency({ cores: 20, limit: 0, workers: '4' }), 4);
  assert.deepEqual(suiteArgs({ cores: 20, limit: 2, workers: '3' }), ['--test', '--test-timeout=1800000', '--test-concurrency=3', 'test/**/*.test.mjs']);
});
