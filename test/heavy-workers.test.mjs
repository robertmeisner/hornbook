// DH-1644 (issue #187): each admitted heavy check gets its share of the cores in HB_HEAVY_WORKERS, and this repository's
// runner takes that budget as its number of test files at once (DH-1990). A landing's check gets more (DH-2832). No network or Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as heavy from '../components/backlog/lib/heavy-checks.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { landingWorkers } from '../components/backlog/lib/landing-workers.mjs';
import { ownTestsTogether } from '../src/own-tests.mjs';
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

// DH-2695: a lone check in slot 1 beside one more slot file, within or above the project's own limit of 3.
function workersBeside(t, n, record) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-heavy-left-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const slot = (number, owners) => fs.writeFileSync(path.join(dir, heavy.slotName(number)), JSON.stringify({ version: 1, slot: number, project: 'p', run: 'r', ...owners }));
  slot(1, heavy.processIdentity(process.pid));
  slot(n, record);
  return heavy.heavyWorkers({ cores: 20, limit: 3, dir });
}
const ENDED = { pid: DEAD_PID, start: 1 };

test('a slot left by a killed run does not make a lone check share the computer', (t) => {
  for (const n of [3, 5]) assert.equal(workersBeside(t, n, { ...ENDED, supervisor: ENDED }), 12, `slot ${n}`);
});

test('a slot counts while its holder or its supervisor runs', (t) => {
  const running = heavy.processIdentity(process.pid);
  for (const n of [3, 5]) {
    assert.equal(workersBeside(t, n, { ...running, supervisor: ENDED }), 6, `slot ${n}, holder`);
    assert.equal(workersBeside(t, n, { ...ENDED, supervisor: running }), 6, `slot ${n}, supervisor`);
    assert.equal(workersBeside(t, n, { ...ENDED, start: null }), 6, `slot ${n}, no start time`);
  }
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

test('a landing gets max(floor(cores / limit), floor(cores * 0.9)), and three fifths on Windows, where builds are not lowered (DH-2832)', () => {
  for (const platform of ['linux', 'darwin']) {
    assert.equal(landingWorkers({ cores: 20, limit: 3, platform }), 18);
    assert.equal(landingWorkers({ cores: 20, limit: 2, platform }), 18);
    assert.equal(landingWorkers({ cores: 20, limit: 1, platform }), 20);
    assert.equal(landingWorkers({ cores: 4, limit: 2, platform }), 3);
    assert.equal(landingWorkers({ cores: 1, limit: 2, platform }), 1);
    assert.equal(landingWorkers({ cores: 20, limit: 0, platform }), null);
  }
  assert.equal(landingWorkers({ cores: 20, limit: 3, platform: 'win32' }), 12);
  assert.equal(landingWorkers({ cores: 20, limit: 0, platform: 'win32' }), null);
});

test('the own test files of a landing share the landing\'s number of workers (DH-2832)', (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-landing-workers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // With no file to run, the helper process only reads its job, which names the budget.
  const ran = ownTestsTogether(dir, 'lane', [], { dir, held: true, env: { ...process.env, HB_HEAVY_CHECKS: '3' } });
  assert.equal(ran.unconfirmed, null);
  const cores = os.availableParallelism();
  const { budget } = JSON.parse(fs.readFileSync(path.join(dir, 'own-tests.json'), 'utf8'));
  assert.equal(budget, Math.max(1, Math.floor(cores / 3), Math.floor(cores * (process.platform === 'win32' ? 0.6 : 0.9))));
});
