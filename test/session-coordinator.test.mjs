import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { coordinatorOf } from '../src/session.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('upgrade notices prefer the current coordinator within role_defaults only', (t) => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-coordinator-'));
  t.after(() => removeFolder(project));
  const config = path.join(project, 'backlog/config.yml');
  const task = path.join(project, 'backlog/tasks/old.md');
  fs.mkdirSync(path.dirname(task), { recursive: true });
  const history = '---\ncoordinator: codex:former\n---\n';
  fs.writeFileSync(task, history);

  const roles = 'role_defaults:\n  po: codex:po\n';
  const current = '  coordinator: codex:current';
  for (const [label, input, expected] of [
    ['LF', roles + current + '\n', 'codex:current'],
    ['CRLF', (roles + current + '\n').replaceAll('\n', '\r\n'), 'codex:current'],
    ['mixed without final newline', roles.replace('po\n', 'po\r\n') + current, 'codex:current'],
    ['other block', roles + 'other:\n  coordinator: codex:other\n', 'codex:former'],
  ]) {
    fs.writeFileSync(config, input);
    const actual = coordinatorOf(project);
    assert.deepEqual(fs.readFileSync(config), Buffer.from(input));
    assert.deepEqual(fs.readFileSync(task), Buffer.from(history));
    assert.equal(actual, expected, label);
  }
});
