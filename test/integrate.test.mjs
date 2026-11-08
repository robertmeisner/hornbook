import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { permission } from '../src/integrate.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('integration permission refuses malformed actor identities', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'permission-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  try {
    git('init');
    fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ integration: { allow: [{ branch: 'main', actors: ['bad-actor', 'human:owner'] }] } }));
    git('add', 'harness.json');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'fixture');
    assert.equal(permission(dir, 'HEAD', 'main', 'human:owner').ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
