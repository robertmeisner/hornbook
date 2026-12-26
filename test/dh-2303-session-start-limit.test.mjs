// DH-2303: at ordinary load on a busy machine the live backlog read takes 7.5 to 9.5 s, so the SessionStart hook waits up to
// 20 s for it instead of 8 s. The real hook runs on a stub task script, as in test/dh-1345-session-brief-cache.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh2303-'));
after(() => removeFolder(tmp));
const CORE = '# Core\nrules\n';
const SUCCESS_TAIL = 'Backlog summary only; run hb brief for runs, releases and changes, and hb start --as <host>:<name> for your role and your next command.';

test('a 9-second live read ends with the live closing line', () => {
  const hook = path.join(tmp, 'hook/hooks/session-start.mjs');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'components/core/hooks/session-start.mjs'), hook);
  fs.writeFileSync(path.join(tmp, 'hook/policy-core.md'), CORE);
  const project = path.join(tmp, 'project'), home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.mkdirSync(home);
  const lines = ['DH-1 READY first task', 'DH-2 VERIFY second task'];
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), [
    'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 9000);',
    `process.stdout.write(${JSON.stringify(`${lines.join('\n')}\n`)});`,
  ].join('\n'));
  // A fresh refresh stamp in the user store, so a read that times out starts no background run that outlives the case.
  const brief = path.join(home, '.hornbook/brief');
  fs.mkdirSync(brief, { recursive: true });
  fs.writeFileSync(path.join(brief, `${createHash('sha256').update(fs.realpathSync(project)).digest('hex')}.refresh`), '');
  const { HB_READONLY: readonly, HB_BRIEF_TIMEOUT_MS: seam, ...base } = process.env;
  const res = spawnSync(process.execPath, [hook], {
    encoding: 'utf8', windowsHide: true, env: { ...base, NODE_TEST_CONTEXT: 'child', CLAUDE_PROJECT_DIR: project, HB_HOME: home },
  });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout).hookSpecificOutput.additionalContext;
  assert.equal(out, `${CORE}${lines.join('\n')}\n${SUCCESS_TAIL}`, 'the live summary and its closing line');
});
