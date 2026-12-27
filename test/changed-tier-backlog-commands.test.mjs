// DH-2347: two builds were sent back at the landing (DH-2291, DH-2298) for backlog tests that run or patch the task script
// through test/backlog-helpers.mjs and import no command module. A change to components/backlog/task.mjs or to a module
// under components/backlog/commands/ now selects them, and the tests a task.mjs change already selected, by a reader rule.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changedSelection } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

const READERS = ['backlog-invariants', 'backlog-landed', 'backlog-overlap', 'backlog-result-cache', 'backlog-run',
  'backlog-settings-owner', 'brief-settings', 'next-step'].map((name) => `test/${name}.test.mjs`);

// One repository for the file: the task script, one command module, placeholder tests with the reader names, and padding
// tests that keep the selection under the two-thirds cap.
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'backlog-commands-'));
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
write('components/backlog/task.mjs', 'export const task = 1;\n');
write('components/backlog/commands/reading.mjs', 'export const reading = 1;\n');
for (const file of READERS) write(file, '\n');
for (const pad of ['a', 'b', 'c', 'd']) write(`test/pad-${pad}.test.mjs`, '\n');
git(dir, 'init', '-q');
git(dir, 'add', '-A');
git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
const base = git(dir, 'rev-parse', 'HEAD');

// Each case commits one change on top of the base and returns the changed tier's selection against it.
const changeOnly = (name, text) => {
  git(dir, 'checkout', '-q', '--detach', base);
  write(name, text);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', `change ${name}`);
  return changedSelection(base, dir);
};

test('a change to the task script selects the two tests behind the DH-2291 and DH-2298 send-backs', () => {
  const selection = changeOnly('components/backlog/task.mjs', 'export const task = 2;\n');
  assert.deepEqual(selection.files, READERS);
  assert.equal(selection.capped, false);
});

test('a change to a command module selects the same eight tests', () => {
  const selection = changeOnly('components/backlog/commands/reading.mjs', 'export const reading = 2;\n');
  assert.deepEqual(selection.files, READERS);
  assert.equal(selection.capped, false);
});
