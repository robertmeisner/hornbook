// DH-1644 (issue #187): each admitted heavy check gets its share of the cores in HB_HEAVY_WORKERS, and this repository's
// runner takes that budget as its number of test files at once (DH-1990). No process, network or Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as heavy from '../components/backlog/lib/heavy-checks.mjs';
import { suiteArgs, testConcurrency } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('the worker budget: the only taken slot gets max(floor(cores / limit), floor(cores * 0.6)), a slot beside another the equal share (DH-1990)', () => {
  assert.equal(heavy.WORKERS_ENV, 'HB_HEAVY_WORKERS');
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 3, taken: 1 }), 12);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 3, taken: 2 }), 6);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 3, taken: 3 }), 6);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 2, taken: 1 }), 12);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 2, taken: 2 }), 10);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 1, taken: 1 }), 20);
  assert.equal(heavy.heavyWorkers({ cores: 1, limit: 2, taken: 1 }), 1);
  assert.equal(heavy.heavyWorkers({ cores: 1, limit: 2, taken: 2 }), 1);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 0, taken: 1 }), null);
});

test('the worker budget counts the slot files of the lock folder; a folder it cannot read gives the equal share (DH-1990)', (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-heavy-workers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, heavy.slotName(2)), '{}');
  fs.writeFileSync(path.join(dir, `${heavy.slotName(1)}.tmp-1`), '{}');
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 3, dir }), 12);
  fs.writeFileSync(path.join(dir, heavy.slotName(1)), '{}');
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 3, dir }), 6);
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 3, dir: path.join(dir, 'missing') }), 6);
  // Without a folder it reads the machine's own lock folder.
  assert.equal(heavy.heavyWorkers({ cores: 20, limit: 0 }), null);
});

test('the suite takes the budget as its number of test files at once; any other value leaves the share (DH-1990)', () => {
  assert.equal(testConcurrency({ cores: 20, limit: 3, workers: '12' }), 12);
  assert.equal(testConcurrency({ cores: 20, limit: 3, workers: '3' }), 3);
  assert.equal(testConcurrency({ cores: 20, limit: 3 }), 6);
  assert.equal(testConcurrency({ cores: 20, limit: 2, workers: 'abc' }), 10);
  // A budget below the floor of 2 is still the number.
  assert.equal(testConcurrency({ cores: 20, limit: 2, workers: '1' }), 1);
  for (const workers of ['0', '-2', '2.5', '']) assert.equal(testConcurrency({ cores: 20, limit: 2, workers }), 10, workers);
  // With no other cap the budget is the cap.
  assert.equal(testConcurrency({ cores: 20, active: 1, workers: '4' }), 4);
  assert.equal(testConcurrency({ cores: 20, limit: 0, workers: '4' }), 4);
  assert.deepEqual(suiteArgs({ cores: 20, limit: 2, workers: '12' }), ['--test', '--test-timeout=1800000', '--test-concurrency=12', 'test/**/*.test.mjs']);
});
