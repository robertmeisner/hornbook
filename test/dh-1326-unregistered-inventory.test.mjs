import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { taskLaunchInventory } from '../src/task-launch.mjs';

// DH-1326: a project not registered in a new Archon home gets a fallback run list; the stop names the registering run.
const project = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
assert.equal(spawnSync('git', ['init', '-q', project], { windowsHide: true }).status, 0);
const row = { id: 'run-1', workflow_name: 'hornbook-task', status: 'completed', working_path: project };
// What allRunsListing returns on a fallback: the rows with a total below the row count.
const fallback = { runs: [row], total: 0, scopeFallback: true };
const OLD = { message: 'cannot establish complete Archon run inventory; nothing launched' };

test('a fallback run list with a task id names the registering run', () => {
  assert.throws(() => taskLaunchInventory(project, 'DH-1', () => fallback), (e) => {
    assert.match(e.message, /cannot establish complete Archon run inventory/);
    assert.match(e.message, /nothing launched/);
    assert.match(e.message, /uses no AI model: hb run hornbook-selftest --as <you>$/);
    return true;
  });
});

test('other refusals and a refusal with no task id keep the old message', () => {
  assert.throws(() => taskLaunchInventory(project, 'DH-1', () => ({ runs: [], total: 2 })), OLD);
  assert.throws(() => taskLaunchInventory(project, null, () => fallback), OLD);
});
