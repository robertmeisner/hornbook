import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { codexHookStatus } from '../src/doctor.mjs';

test('the receipt must match a readable Bash command in the project hook file', () => {
  const project = path.join(TEST_TMP, 'project');
  const file = path.join(project, '.codex/hooks.json');
  const entries = [{ kind: 'codex-hook', command: 'rtk hook codex' }];
  assert.equal(codexHookStatus(project, entries), 'no hook');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{');
  assert.equal(codexHookStatus(project, entries), 'hook state unknown');
  const write = (matcher, command) => fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command }] }] } }));
  write('Bash', 'old');
  assert.equal(codexHookStatus(project, entries), 'no hook');
  write('Other', entries[0].command);
  assert.equal(codexHookStatus(project, entries), 'no hook');
  write('Bash', entries[0].command);
  assert.equal(codexHookStatus(project, entries), 'project hook (trust state unknown)');
});
