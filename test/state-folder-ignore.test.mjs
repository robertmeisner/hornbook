import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { HARNESS_GITIGNORE, writeFile } from '../src/util.mjs';

// DH-1787: a finishing run holds .hornbook/costs.lock while it saves its cost; the state folder's .gitignore must
// name it, or a release started then sees an unknown file and refuses.
test('the state folder .gitignore ignores the cost lock a finishing run holds', () => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'state-ignore-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });
    writeFile(path.join(repo, '.hornbook/.gitignore'), HARNESS_GITIGNORE);
    writeFile(path.join(repo, '.hornbook/costs.lock'), '');
    const out = spawnSync('git', ['check-ignore', '-q', '.hornbook/costs.lock'], { cwd: repo, windowsHide: true });
    assert.equal(out.status, 0, 'git check-ignore exits 0 for .hornbook/costs.lock');
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

// DH-2768: work hb clean --archive saved, and the mark a killed hb upgrade leaves, are private to the machine.
test('the state folder .gitignore hides archived work and the mark of a running update', () => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'state-ignore-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });
    writeFile(path.join(repo, '.hornbook/.gitignore'), HARNESS_GITIGNORE);
    const status = (file) => {
      writeFile(path.join(repo, '.hornbook', file), '');
      return spawnSync('git', ['check-ignore', '-q', `.hornbook/${file}`], { cwd: repo, windowsHide: true }).status;
    };
    const statuses = (files) => Object.fromEntries(files.map((f) => [f, status(f)]));
    assert.deepEqual(statuses(['active.json', 'ledger.json', 'bin/task.mjs', 'rules/archive/rule.md']),
      { 'active.json': 1, 'ledger.json': 1, 'bin/task.mjs': 1, 'rules/archive/rule.md': 1 }, 'files that belong into Git stay visible');
    assert.deepEqual(statuses(['archive/2026-01-02/task-1.diff', 'upgrade-building.json']),
      { 'archive/2026-01-02/task-1.diff': 0, 'upgrade-building.json': 0 });
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});
