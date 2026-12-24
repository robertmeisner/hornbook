import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const workflow = read('components/workflows/hornbook-task/hornbook-task.yaml');
const skill = read('components/delivery/skills/hb-testing/SKILL.md');
const record = '$ARTIFACTS_DIR/reproduction.json';

function prompt(id, indent) {
  const marker = `\n${indent}- id: ${id}\n`;
  const start = workflow.indexOf(marker);
  assert.ok(start >= 0, `workflow has a ${id} node`);
  return workflow.slice(start + marker.length).split(`\n${indent}- id: `, 1)[0].replace(/\s+/g, ' ');
}

test('implement records a failing reproduction on unchanged source and a passing run after the fix', () => {
  const implement = prompt('implement', '  ');
  for (const phrase of [
    record, 'Claim baseline:', 'merge base', 'before changing the code',
    'only test code differs', 'scratch worktree', 'assertion that shows the defect',
    'run the same test', '"commit"', '"tests"', '"command"', '"red"', '"green"', '"none"',
    'every change that touches test code needs this record', '"not a defect: <reason>"', '"no test can reach it: <reason>"',
    'had no usable reproduction.json',
  ]) assert.ok(implement.includes(phrase), `implement names ${phrase}`);
  assert.match(implement, /Run at the red commit and watch the assertion that shows the defect fail before removing the scratch worktree/);
});

test('review checks reproduction evidence and uses recorded checks for regressions', () => {
  const review = prompt('review', '        ');
  for (const phrase of [
    record, 'every round', 'the record is missing', 'says `none`',
    'git diff --name-only <claim baseline> <commit>', 'a file outside test code',
    'the `red` line does not show the task\'s defect',
    'git diff <commit> HEAD -- <tests>', 'the test at HEAD asserts less',
    'cite the fixed code\'s file:line and the record', 'advice',
    'git show <commit>:<test path>', 'the named test and failing assertion exist',
    'After correcting the record, make an empty commit naming the finding ID',
    'no regression', 'checks.json', 'test-changes.json', 'do not rerun tests against the baseline',
  ]) assert.ok(review.includes(phrase), `review names ${phrase}`);
  assert.match(review, /Block if the record is missing or malformed \(including `\{\}`\)/);
  assert.match(review, /requires nonblank `commit`, `command`, `red` and `green` strings and a nonempty `tests` list/);
  assert.match(review, /Skip the red-run checks only for a `none` record with a nonblank reason/);
});

test('hb-testing requires seeing a reproduction fail for the defect before fixing it', () => {
  const bullet = skill.match(/^- A new test must fail without your change\.[^\n]*/m)?.[0];
  assert.ok(bullet, 'hb-testing has the baseline test rule');
  for (const phrase of ['reproduces', 'unchanged code', 'before the fix', 'say why']) {
    assert.ok(bullet.includes(phrase), `the baseline test rule names ${phrase}`);
  }
});

test('fix adds a missing red commit at the claim baseline outside the task branch, never merged in', () => {
  const fix = prompt('fix', '        ');
  for (const phrase of [
    'scratch worktree', 'Claim baseline:', record, 'never merge, rebase or cherry-pick',
  ]) assert.ok(fix.includes(phrase), `fix names ${phrase}`);
});
