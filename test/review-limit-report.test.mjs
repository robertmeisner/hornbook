import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
// A namespace import, so the file loads and its assertions run where the helper does not exist yet.
import * as archon from '../src/run-verify.mjs';
import { TEST_TMP } from './temp-root.mjs';

const H = 'a'.repeat(40);
const nodes = (...pairs) => pairs.map(([nodeId, state, outputPreview]) => ({ nodeId, state, outputPreview }));
const reviewLimitProblem = (...args) => archon.reviewLimitProblem?.(...args);

// Three completed review rounds, each asking for changes and fixed; the cycle stops at its limit after round 3's fix.
function exhausted({ checks = [{ name: 'test', exitCode: 0, log: '/logs/test' }] } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'review-limit-'));
  const write = (file, value) => { const dest = path.join(root, file); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, JSON.stringify(value)); };
  for (const n of [1, 2, 3]) {
    write(`reviews/0${n}.json`, { verdict: 'changes', head: `${n}`.repeat(40), findings: [{ id: `F${n}`, severity: 'blocker', text: 'x' }] });
    write(`fixes/0${n}.json`, { n, reviewed: `${n}`.repeat(40), head: n === 3 ? H : `${n + 1}`.repeat(40), tree: 'b'.repeat(40) });
  }
  write('post-fix/3/checks.json', checks);
  const list = nodes(...[1, 2, 3].flatMap((n) => [[`review-r${n}`, 'completed'], [`fix-r${n}`, 'completed'], [`fix-check-r${n}`, 'completed']]),
    ['review-cycle', 'failed', 'review-cycle reached its limit of 3 rounds without settling'],
    ['final-gate', 'failed', 'checks key k reused from post-fix']);
  return { root, write, list };
}

test('an exhausted review cycle after a passing last fix is not reported as missing check evidence', () => {
  const { root, list } = exhausted();
  assert.deepEqual(archon.failedCheckDetails('hornbook-task', list, root), []);
});

test('an exhausted review cycle names its rounds, the unreviewed head, its records and the recheck command', () => {
  const { root, list } = exhausted();
  assert.equal(reviewLimitProblem('hornbook-task', list, root, 'DH-9'),
    `review rounds exhausted after round 3: no approving review covers head ${H}; last findings ${path.join(root, 'reviews', '03.json')}, last fix ${path.join(root, 'fixes', '03.json')}; recheck that exact head: hb run hornbook-recheck --task DH-9 --subject code --head ${H} --as <reviewer>`);
  assert.match(reviewLimitProblem('hornbook-task', list, root, null), /--task <task id> --subject code/);
  assert.equal(reviewLimitProblem('hornbook-selftest', list, root, 'DH-9'), null);
  assert.equal(reviewLimitProblem('hornbook-task', [...list, { nodeId: 'review-r4', state: 'failed' }], root, 'DH-9'), null);
  assert.equal(reviewLimitProblem('hornbook-task', list.map((n) => n.nodeId === 'fix-check-r3' ? { ...n, state: 'failed' } : n), root, 'DH-9'), null);
});

test('a failing last post-fix check keeps its own diagnosis and gets no recheck line', () => {
  const { root, write, list } = exhausted({ checks: [{ name: 'test', exitCode: 1, log: '/logs/test' }] });
  write('failure-source.json', { step: 'post-fix', file: 'post-fix/3/checks.json' });
  assert.deepEqual(archon.failedCheckDetails('hornbook-task', list, root), ['check test failed (log: /logs/test): exit code 1; output unavailable']);
  assert.equal(reviewLimitProblem('hornbook-task', list, root, 'DH-9'), null);
});

test('a failed verify without check evidence still reports the evidence as unavailable', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'review-limit-'));
  const list = nodes(['verify', 'failed', 'checks key k']);
  assert.deepEqual(archon.failedCheckDetails('hornbook-task', list, root), ['failed check evidence unavailable']);
  assert.equal(reviewLimitProblem('hornbook-task', list, root, 'DH-9'), null);
});
