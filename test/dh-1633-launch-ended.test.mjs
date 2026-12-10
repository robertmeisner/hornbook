// DH-1633: a supervised launch log that records Archon's end (`archon exited <code>`) holds nothing, even while the
// process number in it is alive: an unrelated program that reuses the pid no longer holds grooms or activations.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { launchesInProgress } from '../src/activation.mjs';
import { statePath } from '../src/names.mjs';

const NAME = 'last-run-1700000000000-1234-ab12cd34.log';
const launch = (body) => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'dh1633-'));
  fs.mkdirSync(statePath(project), { recursive: true });
  fs.writeFileSync(path.join(statePath(project), 'runs.jsonl'), '');
  fs.writeFileSync(path.join(statePath(project), NAME), body);
  return project;
};
const head = `supervisor-pid ${process.pid}\nheartbeat 2026-12-08T10:00:00.000Z\nError: Archon could not load the workflow\n`;

test('a launch whose log records that Archon exited is not in progress, though its pid lives', () => {
  const project = launch(`${head}archon exited 1\n`);
  try {
    assert.deepEqual(launchesInProgress(project), []);
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

test('the exit line is found after more than 256 KiB of output', () => {
  const project = launch(`${head}${'Archon output line\n'.repeat(20000)}archon exited 1\n`);
  try {
    assert.deepEqual(launchesInProgress(project), []);
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

test('the same log without the exit line still holds', () => {
  const project = launch(head);
  try {
    assert.deepEqual(launchesInProgress(project), [{ name: NAME, pid: process.pid }]);
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});
