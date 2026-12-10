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
