// DH-627: a project that tracks its own .codex/hooks.json. hb never writes the file, so the hook entry is the project's
// own; once the file holds it, the recorded "tracked; hook not added" skip has nothing left to report.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { liveSkips, trackedCodexHook } from '../src/project.mjs';

const SKIP = '.codex/hooks.json is tracked; machine-local RTK hook not added';

test('the tracked hook file is read for the RTK entry, and the skip is reported only while the entry is missing', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'dh627-'));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true }).status, 0, args.join(' '));
  git('init', '-q');
  const file = path.join(project, '.codex/hooks.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo other' }] }] } }));
  assert.equal(trackedCodexHook(project), null, 'a file that is not tracked is hb sync\'s to write');
  git('add', '.codex/hooks.json');
  const local = { entries: [], skipped: [SKIP] };
  assert.deepEqual(trackedCodexHook(project), { present: false });
  assert.deepEqual(liveSkips(project, { tools: {} }, local), [SKIP]);
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook codex' }] }] } }));
  assert.deepEqual(trackedCodexHook(project), { present: true });
  assert.deepEqual(liveSkips(project, { tools: {} }, local), []);
  fs.writeFileSync(file, '{ not json');
  assert.deepEqual(trackedCodexHook(project), { present: false });
});
