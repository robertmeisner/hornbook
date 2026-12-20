import assert from 'node:assert/strict';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { runSetupCommands, setupShell } from './setup-shell.mjs';

test('Windows uses the shell shipped with Git even when PATH offers WSL', () => {
  const git = 'D:/Program Files/Git/mingw64/libexec/git-core';
  assert.equal(setupShell('win32', git), 'D:\\Program Files\\Git\\bin\\sh.exe');
  assert.throws(() => setupShell('win32', '/usr/lib/git-core'), /Git for Windows/);
});

test('a missing setup command stops execution before the next command succeeds', () => {
  assert.throws(() => runSetupCommands(TEST_TMP, ['hb-missing-setup-command', 'exit 0']), { status: 127 });
});
