// DH-2283: a coordinator: item names only the coordinator's own action, the run's later steps are run: items, and a
// done answer clears only that action, in the implement and implement-continue prompts of hornbook-task.yaml, and in the fix prompt (DH-2289). The text
// is read from the workflow source with whitespace collapsed; nothing is run and no file is written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = fs.readFileSync(path.join(root, 'components/workflows/hornbook-task/hornbook-task.yaml'), 'utf8');

// The text from a start marker up to the next end marker, whitespace collapsed to single spaces.
function section(from, to) {
  const start = src.indexOf(from);
  assert.ok(start >= 0, `${from} is in hornbook-task.yaml`);
  const end = src.indexOf(to, start + from.length);
  assert.ok(end > start, `${to} follows ${from} in hornbook-task.yaml`);
  return src.slice(start, end).replace(/\s+/g, ' ');
}

const implement = section('  - id: implement', '  - id: implement-decision');
const cont = section('  - id: implement-continue', '  - id: implement-continue-check');
const DONE = "A done answer covers only the coordinator's own action";

test('implement tells the builder to keep the coordinator action and its own later steps in separate items', () => {
  assert.ok(implement.includes('names only the decision or action the coordinator must take'));
  assert.ok(implement.includes('as its own run: item'));
});

test('a done answer clears only the coordinator action in implement and implement-continue', () => {
  assert.ok(implement.includes(DONE), 'implement');
  assert.ok(cont.includes(DONE), 'implement-continue');
});

test('the old sentence that let a done item cover everything in it is gone', () => {
  assert.ok(!implement.includes('neither repeat nor raise it.'));
});

test('a done answer clears only the coordinator action in the fix node too', () => {
  const fix = section('        - id: fix', '        - id: fix-check');
  assert.ok(fix.includes(DONE));
  assert.ok(fix.includes("is still this run's work"));
});
