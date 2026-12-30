import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { failedCheckDetails } from '../src/run-verify.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'failed-check-'));
const write = (file, value) => { const dest = path.join(root, file); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, JSON.stringify(value)); };
const nodes = (...pairs) => pairs.map(([nodeId, state, outputPreview]) => ({ nodeId, state, outputPreview }));
const checks = [{ name: 'unit', exitCode: 1, log: '/logs/unit', failureDetail: 'failing test: late failure' },
  { name: 'lint', exitCode: 2, log: '/logs/lint' }, { name: 'ok', exitCode: 0, log: '/logs/ok' }];

test('reports all failed checks for the stopping gate, without changing or re-reading logs', () => {
  write('failure-source.json', { step: 'verify', file: 'checks.json' });
  write('checks.json', checks);
  const n = nodes(['verify', 'failed']);
  assert.deepEqual(failedCheckDetails('hornbook-task', n, root), [
    'check unit failed (log: /logs/unit): failing test: late failure',
    'check lint failed (log: /logs/lint): exit code 2; output unavailable',
  ]);
  assert.deepEqual(failedCheckDetails('hornbook-task', nodes(['verify', 'completed'], ['final-gate', 'failed']), root), []);
  assert.deepEqual(failedCheckDetails('hornbook-task', nodes(['verify', 'completed']), root), []);
  assert.deepEqual(failedCheckDetails('other', n, root), []);
});

test('selftest and final gate select their own root evidence', () => {
  write('checks.json', checks);
  for (const [workflow, gate] of [['hornbook-selftest', 'required-check'], ['hornbook-task', 'final-gate']]) {
    write('failure-source.json', { step: gate, file: 'checks.json' });
    assert.match(failedCheckDetails(workflow, nodes([gate, 'failed']), root)[0], /late failure/);
    assert.deepEqual(failedCheckDetails(workflow, nodes([gate, 'completed']), root), []);
  }
});

test('post-fix evidence is selected only at the final gate and only for its completed fix', () => {
  write('failure-source.json', { step: 'post-fix', file: 'post-fix/2/checks.json' });
  write('post-fix/2/checks.json', [{ name: 'new', exitCode: null, log: '/logs/new' }]);
  const result = failedCheckDetails('hornbook-task', nodes(['final-gate', 'failed'], ['fix-check-r2', 'completed']), root);
  assert.deepEqual(result, ['check new failed (log: /logs/new): no exit status; output unavailable']);
  assert.deepEqual(failedCheckDetails('hornbook-task', nodes(['final-gate', 'failed'], ['fix-check-r1', 'completed']), root), []);
  assert.deepEqual(failedCheckDetails('hornbook-task', nodes(['verify', 'failed'], ['fix-check-r2', 'completed']), root), []);
  assert.deepEqual(failedCheckDetails('hornbook-task', nodes(['final-gate', 'failed'], ['fix-check-r2', 'completed'], ['fix-check-r3', 'completed']), root), []);
});

test('malformed or missing check evidence falls back, and fields are bounded', () => {
  write('failure-source.json', { step: 'verify', file: 'checks.json' });
  const n = nodes(['verify', 'failed', 'checks key abc']);
  write('checks.json', { invalid: true });
  assert.deepEqual(failedCheckDetails('hornbook-task', n, root), ['failed check evidence unavailable']);
  fs.unlinkSync(path.join(root, 'checks.json'));
  assert.deepEqual(failedCheckDetails('hornbook-task', n, root), ['failed check evidence unavailable']);
  write('checks.json', [{ name: 'x'.repeat(1000), log: 'y'.repeat(1000), exitCode: 1, failureDetail: 'z'.repeat(1000) }]);
  assert.ok(failedCheckDetails('hornbook-task', n, root)[0].length < 700);
  write('failure-source.json', { step: 'post-fix', file: '../checks.json' });
  assert.deepEqual(failedCheckDetails('hornbook-task', nodes(['final-gate', 'failed']), root), []);
});

test('a stopped review cycle reports unavailable post-fix evidence without blaming unrelated stops', () => {
  const stop = nodes(['review-cycle', 'failed', 'review-cycle reached its limit of 3 rounds without settling'],
    ['fix-check-r2', 'completed'], ['final-gate', 'failed']);
  const marker = path.join(root, 'failure-source.json');
  fs.rmSync(marker, { force: true });
  write('post-fix/2/checks.json', [{ name: 'test', exitCode: 1, log: '/logs/test' }]);
  assert.deepEqual(failedCheckDetails('hornbook-task', stop, root), ['post-fix check evidence unavailable']);
  fs.writeFileSync(marker, '{');
  assert.deepEqual(failedCheckDetails('hornbook-task', stop, root), ['post-fix check evidence unavailable']);
  fs.rmSync(path.join(root, 'post-fix/2/checks.json'));
  assert.deepEqual(failedCheckDetails('hornbook-task', stop, root), ['post-fix check evidence unavailable']);
  write('post-fix/2/checks.json', { invalid: true });
  assert.deepEqual(failedCheckDetails('hornbook-task', stop, root), ['post-fix check evidence unavailable']);
  // A fix whose checks wait for the next review has no post-fix folder: nothing to explain.
  fs.rmSync(path.join(root, 'post-fix/2'), { recursive: true });
  assert.deepEqual(failedCheckDetails('hornbook-task', stop, root), []);
  write('post-fix/2/checks.json', { invalid: true });
  write('post-fix/2/checks.json', [{ name: 'test', exitCode: 0, log: '/logs/test' }]);
  assert.deepEqual(failedCheckDetails('hornbook-task', stop, root), []);
  write('post-fix/2/checks.json', [{ name: 'test', exitCode: 1, log: '/logs/test' }]);
  assert.deepEqual(failedCheckDetails('hornbook-task', nodes(['review-cycle', 'completed'], ['fix-check-r2', 'completed'], ['final-gate', 'failed']), root), []);
  assert.deepEqual(failedCheckDetails('hornbook-task', [...stop, { nodeId: 'review-r3', state: 'failed' }], root), []);
  assert.deepEqual(failedCheckDetails('hornbook-task', [...stop, { nodeId: 'fix-check-r3', state: 'failed' }], root), []);
  write('post-fix/3/checks.json', [{ name: 'test', exitCode: null, log: '/logs/test' }]);
  assert.deepEqual(failedCheckDetails('hornbook-task', [...stop, { nodeId: 'fix-check-r3', state: 'failed', outputPreview: 'checks key none' }], root), ['post-fix check evidence unavailable']);
});
