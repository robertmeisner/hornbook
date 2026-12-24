import assert from 'node:assert/strict';
import test from 'node:test';
import { builtNodes } from './built-nodes.mjs';

const full = await builtNodes('hornbook-task');
const lean = await builtNodes('hornbook-task', true);
const recheck = (await builtNodes('hornbook-recheck')).review;

test('compatibility with skill-only builds and rechecks without Ponytail', () => {
  assert.match(full.implement, /You are a lazy senior developer/);
  assert.doesNotMatch(recheck, /You are a lazy senior developer|skill:ponytail|\$ponytail/);
  assert.match(lean['review-r1'], /Tool-call budget: 40/);
  assert.doesNotMatch(full['review-r1'], /Tool-call budget: 40/);
});

test('builders keep one design example with task evidence through continuation and repairs', () => {
  for (const id of ['implement', 'implement-continue', 'fix-r1', 'fix-r2', 'fix-r3']) {
    assert.ok(/task-record\.md.*code and tests only.*small fixes.*one current.*simpler option taken or rejected and why/i.test(full[id]), id + ' lacks a current code example');
  }
});

for (const [mode, nodes] of Object.entries({ full, lean })) {
  test(mode + ' reviews compare the permitted diff with the build record each round', () => {
    for (const id of ['review-r1', 'review-r2', 'review-r3']) {
      assert.ok(/code and tests only.*diff.*task-record\.md.*needless code, duplicate helpers or avoidable dependencies/i.test(nodes[id]), id + ' lacks the comparison');
      assert.ok(/round.*specific.*advice.*none.*missing example/i.test(nodes[id]), id + ' lacks advice limits');
    }
  });
}

test('standalone simplifications respect code scope, covered severity and merge limits', () => {
  assert.ok(/"subject": "code".*code and tests only.*diff.*captured.*needless code, duplicate helpers or avoidable dependencies/.test(recheck), 'missing code-only comparison');
  assert.match(recheck, /at most "should".*mergeScope.*resolution defects/);
  assert.match(recheck, /"covered" severity rule still decides/);
  assert.match(recheck, /When "mergeScope" is set, answer "wholeChangeRead": false/);
});
