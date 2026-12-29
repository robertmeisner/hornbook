// DH-2693 (first found in DH-2688): a merge Git refuses without a conflicted file ends hb lane prep with what Git said,
// on the refusal's own line, since hb pump shows only that one. Fixture evidence only: git's real messages in a clone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneDrop, lanePrep } from '../src/lane.mjs';
import { git } from './backlog-helpers.mjs';
import { gitStandIn } from './git-stand-in.mjs';
import { fixture, message } from './lane-fixture.mjs';

process.env.LC_ALL = 'C';

// Runs fn with these environment variables set, or removed where the value is undefined.
function withEnv(vars, fn) {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const put = (o) => { for (const [k, v] of Object.entries(o)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  put(vars);
  try { return fn(); } finally { put(before); }
}

test('a merge without a Git identity names what Git said on one line', () => {
  const p = fixture(), empty = path.join(p.root, 'empty.gitconfig');
  fs.writeFileSync(empty, '');
  const identity = ['user.name', 'user.email'].map((k) => [k, git(p.project, 'config', '--local', '--get', k)]);
  for (const [k] of identity) git(p.project, 'config', '--local', '--unset-all', k);
  git(p.project, 'config', '--local', 'user.useConfigOnly', 'true');
  // The person's own global and system settings may hold an identity too.
  const none = { GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' };
  const refusal = withEnv(none, () => message(() => lanePrep(p.project, ['DH-1'])));
  const line = refusal.split('\n').find((l) => l.includes('git could not merge'));
  assert.match(line, /^DH-1: git could not merge [0-9a-f]{12} .*the lane stays at [0-9a-f]{12}.*Please tell me who you are/);

  for (const [k, v] of identity) git(p.project, 'config', '--local', k, v);
  const prep = lanePrep(p.project, ['DH-1']);
  assert.deepEqual([prep.ok, prep.steps.map((s) => s.task)], [true, ['DH-1']], prep.lines.join('\n'));
});

test('a merge in a shallow project names what Git said', () => {
  const p = fixture();
  const tips = ['main', 'hb/task/DH-1'].map((b) => git(p.remote, 'rev-parse', `refs/heads/${b}`));
  fs.writeFileSync(path.join(p.project, '.git/shallow'), `${tips.join('\n')}\n`);
  assert.match(message(() => lanePrep(p.project, ['DH-1'])), /git could not merge .*the lane stays at .*refusing to merge unrelated histories/);
});

test('a long text of Git keeps its last words on the line', () => {
  const p = fixture();
  // git runs the hook in the merge and refuses without a conflicted file; the reason comes after many lines.
  const hook = path.join(p.project, '.git/hooks/pre-merge-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\ni=0\nwhile [ $i -lt 100 ]; do echo "noise line $i" >&2; i=$((i+1)); done\necho "the reason comes last" >&2\nexit 1\n`, { mode: 0o755 });
  const refusal = message(() => lanePrep(p.project, ['DH-1']));
  assert.match(refusal, /^DH-1: git could not merge .*the lane stays at .*the reason comes last.*$/m);
  assert.ok(refusal.length < 1000, `${refusal.length} characters`);
  assert.equal(laneDrop(p.project).ok, true);
});

// DH-2860: a git ended by a signal prints nothing and has no exit status.
test('a git that a signal ended is named by the signal', { skip: process.platform === 'win32' }, () => {
  for (const [call, line] of [['*" merge --no-ff "*', /^DH-1: git could not merge .*: ended by SIGKILL$/m], ['*" worktree add "*', /^git worktree add failed: ended by SIGKILL$/m]]) {
    const p = fixture();
    const PATH = gitStandIn(`case " $* " in ${call}) kill -KILL $$ ;; esac`);
    assert.match(withEnv({ PATH }, () => message(() => lanePrep(p.project, ['DH-1']))), line);
  }
});
