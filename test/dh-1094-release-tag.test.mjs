// DH-1094: the third release.after command tags the release with its plain version on the release commit and pushes
// the tag, skips a tag origin already holds at that commit, and fails on a tag (local or on origin) at another commit.
// It runs through the shell against a scratch clone of a local bare origin, as hb release runs it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const COMMAND = JSON.parse(fs.readFileSync(path.join(root, 'hornbook.json'), 'utf8')).release.after
  .find((line) => line.includes('git tag -a'));
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();

// A bare origin and a clone holding two pushed commits; returns the clone and both shas.
function scratch(name) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
  const origin = path.join(dir, 'origin.git');
  const clone = path.join(dir, 'clone');
  git(dir, 'init', '-q', '--bare', origin);
  git(dir, 'clone', '-q', origin, clone);
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'two');
  git(clone, 'push', '-q', 'origin', 'HEAD');
  return { origin, clone, head: git(clone, 'rev-parse', 'HEAD'), older: git(clone, 'rev-parse', 'HEAD~1') };
}
const release = (clone, version, commit) => spawnSync(COMMAND, {
  cwd: clone, shell: true, encoding: 'utf8', windowsHide: true,
  env: { ...ENV, HB_RELEASE: `hornbook-${version}`, HB_RELEASE_COMMIT: commit },
});
// The command is POSIX sh, as the other release.after commands are; under cmd.exe it cannot run.
const POSIX = { skip: process.platform === 'win32' ? 'release.after commands are POSIX sh' : false };
const tags = (cwd) => git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/tags');

test('a new release gets the plain annotated tag on its commit, pushed, and a re-run changes nothing', POSIX, () => {
  const { origin, clone, head, older } = scratch('new');
  // push.followTags would also push a stray local annotated v* tag reachable from the release commit.
  git(clone, 'config', 'push.followTags', 'true');
  git(clone, 'tag', '-a', 'v6.6.6', older, '-m', 'stray');
  const first = release(clone, '9.9.9', head);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(git(clone, 'cat-file', '-t', '9.9.9'), 'tag');
  assert.equal(git(clone, 'rev-parse', '9.9.9^{commit}'), head);
  assert.equal(git(clone, 'cat-file', 'tag', '9.9.9').split('\n').at(-1), 'hornbook-9.9.9');
  assert.match(tags(origin), /^refs\/tags\/9\.9\.9 \S+$/);
  assert.equal(git(origin, 'tag', '-l', 'v*'), '', 'the release pushes no v* tag');
  git(clone, 'tag', '-d', 'v6.6.6');
  assert.equal(git(clone, 'tag', '-l', 'v*'), '', 'the release creates no v* tag');
  assert.equal(tags(origin), tags(clone));

  const before = tags(origin);
  const again = release(clone, '9.9.9', head);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(tags(origin), before);

  git(clone, 'tag', '-d', '9.9.9');
  const originOnly = release(clone, '9.9.9', head);
  assert.equal(originOnly.status, 0, originOnly.stderr);
  assert.equal(tags(clone), '', 'a tag origin already holds at the release commit is not made again');
  assert.equal(tags(origin), before);
});

test('a tag at another commit, on origin or only local, fails and moves nothing', POSIX, () => {
  const { origin, clone, head, older } = scratch('other');
  git(clone, 'tag', '-a', '8.8.8', older, '-m', 'old');
  git(clone, 'push', '-q', 'origin', 'refs/tags/8.8.8');
  git(clone, 'tag', '-d', '8.8.8');
  const onOrigin = release(clone, '8.8.8', head);
  assert.equal(onOrigin.status, 1);
  assert.match(onOrigin.stderr, new RegExp(`tag 8\\.8\\.8 is at ${older}, not the release commit ${head}`));
  assert.equal(tags(clone), '');

  git(clone, 'tag', '-a', '7.7.7', older, '-m', 'stale');
  const localOnly = release(clone, '7.7.7', head);
  assert.equal(localOnly.status, 1);
  assert.match(localOnly.stderr, /tag 7\.7\.7 is at /);
  assert.doesNotMatch(tags(origin), /7\.7\.7/, 'a stale local tag is not pushed');
  assert.equal(git(clone, 'rev-parse', '7.7.7^{commit}'), older);
});
