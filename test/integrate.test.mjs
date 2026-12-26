import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { bindLaunch, permission, recoverLaunch } from '../src/integrate.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('integration permission refuses malformed actor identities', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'permission-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore', windowsHide: true });
  try {
    git('init');
    fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ integration: { allow: [{ target: 'main', actors: ['bad-actor', 'human:owner'] }] } }));
    git('add', 'harness.json');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'fixture');
    assert.equal(permission(dir, 'HEAD', 'main', 'human:owner').ok, false);
  } finally { removeFolder(dir); }
});


test('interrupted integration launches bind only one exact run for their launch actor', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'launch-'));
  const journals = path.join(dir, '.harness/integration');
  fs.mkdirSync(journals, { recursive: true });
  const j = { v: 1, launch: 'launch-1', task: 'DH-1', actor: 'claude:coord', message: 'DH-1 launch=launch-1', phase: 'launching' };
  const file = path.join(journals, `${j.launch}.json`);
  fs.writeFileSync(file, JSON.stringify(j));
  const run = { id: 'run-1', workflow_name: 'hornbook-integrate', user_message: j.message };
  const list = (runs) => () => ({ runs });
  assert.throws(() => recoverLaunch(dir, j.launch, 'human:other', list([run])), { code: 'wrong-actor' });
  assert.throws(() => recoverLaunch(dir, j.launch, j.actor, list([])), { code: 'ambiguous-launch' });
  assert.throws(() => recoverLaunch(dir, j.launch, j.actor, list([run, { ...run, id: 'run-2' }])), { code: 'ambiguous-launch' });
  assert.ok(fs.existsSync(file));
  const result = recoverLaunch(dir, j.launch, j.actor, list([{ ...run, user_message: 'other' }, run]));
  assert.equal(result.run, 'run-1');
  assert.equal(JSON.parse(fs.readFileSync(result.journal)).message, j.message);
  assert.equal(fs.existsSync(file), false);
  assert.equal(bindLaunch(dir, j, 'run-1'), result.journal);
  assert.throws(() => bindLaunch(dir, j, 'run-2'), { code: 'no-journal' });
});
