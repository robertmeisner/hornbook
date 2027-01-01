// DH-1527: hb lane prep merges each task into the lane worktree with the release's lfs environment, as the worktree add
// does. Fixture evidence only: the release runs lfs as pointers, the lane's base makes every task's src/dh-N/DH-N.txt
// LFS-filtered, and the repository's required smudge filter fails unless GIT_LFS_SKIP_SMUDGE=1, as git-lfs with no LFS
// store does (the filter of test/lane-bisect.test.mjs, set here before the prep).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { lanePrep, laneSplit } from '../src/lane.mjs';
import { git } from './backlog-helpers.mjs';
import { fixture } from './lane-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

function lfsLane() {
  const p = fixture();
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  fs.writeFileSync(path.join(shared, 'lfs.json'), JSON.stringify({ runs: 'pointers' }));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  fs.writeFileSync(path.join(p.project, '.gitattributes'), '*.txt filter=lfs diff=lfs merge=lfs -text\n');
  git(p.project, 'add', '.gitattributes');
  git(p.project, 'commit', '-qm', 'LFS-filtered task files');
  git(p.project, 'push', '-q', 'origin', 'main');
  const filter = path.join(p.root, 'lfs-filter.cjs'), cmd = (mode) => `"${process.execPath.replaceAll('\\', '/')}" "${filter.replaceAll('\\', '/')}" ${mode}`;
  fs.writeFileSync(filter, `const input = require('fs').readFileSync(0);
if (process.argv[2] === 'smudge' && process.env.GIT_LFS_SKIP_SMUDGE !== '1') { console.error('no LFS store'); process.exit(1); }
process.stdout.write(input);
`);
  git(p.project, 'config', 'filter.lfs.smudge', cmd('smudge'));
  git(p.project, 'config', 'filter.lfs.clean', cmd('clean'));
  git(p.project, 'config', 'filter.lfs.required', 'true');
  return p;
}

test('lane prep merges tasks that change LFS-filtered files with the release lfs environment', () => {
  const p = lfsLane();
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.steps.map((s) => [s.task, s.how]), [['DH-1', 'clean merge'], ['DH-2', 'clean merge']]);
  for (const s of prep.steps) assert.equal(git(p.project, 'rev-list', '--parents', '-n', '1', s.merge), `${s.merge} ${s.base} ${s.reviewedHead}`);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => git(p.project, 'cat-file', '-t', `${prep.head}:src/${id.toLowerCase()}/${id}.txt`)), ['blob', 'blob']);
});

test('a split fast-forwards to the kept merge with the release lfs environment', () => {
  const p = lfsLane();
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const split = laneSplit(p.project, ['DH-2']);
  assert.deepEqual(split.steps.map((s) => [s.task, s.merge]), [['DH-1', prep.steps[0].merge]], split.lines.join('\n'));
  assert.ok(split.lines.some((l) => l.startsWith('DH-1: clean merge; merge ') && l.endsWith('kept from the earlier lane; the patch is the reviewed one')), split.lines.join('\n'));
});
