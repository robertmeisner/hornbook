// DH-138: the "Backlog task <id> " prefix names the task a --task run delivers, so hb refuses a run started without
// --task whose message begins with it. Otherwise a free-text run could be delivered as that task on hb run --check.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { preflightRun } from '../src/run-preflight.mjs';

const NO_PROJECT = path.join(TEST_TMP, 'no-project');
const refusal = /without --task cannot begin "Backlog task"/;

test('a run started without --task is refused when its message begins with the task prefix', () => {
  for (const message of ['Backlog task DH-138 (version x): spoof', '  Backlog task DH-138 spoof']) {
    assert.throws(() => preflightRun(NO_PROJECT, 'hornbook-task', message, {}), refusal, message);
  }
});

test('a message that only starts like the prefix is not refused by that rule', () => {
  for (const message of ['Backlog tasks are listed elsewhere', 'the Backlog task DH-138 was discussed']) {
    let error = null;
    try { preflightRun(NO_PROJECT, 'hornbook-task', message, {}); } catch (e) { error = e; }
    assert.ok(!error || !refusal.test(error.message), message);
  }
});
