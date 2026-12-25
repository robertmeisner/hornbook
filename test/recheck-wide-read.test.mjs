// DH-2933: a review of the whole change still counts at confirmation when the merged branch landed after the run captured
// its selection, so that only the merges would now be asked for; a review that read less is refused.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildProposal } from '../components/backlog/lib/recheck.mjs';
import { commitOnTaskBranch, fixtures, git, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const target = (p) => task(p, ['recheck-target', 'DH-1', '--subject', 'code', '--json']);
const rechecks = (p) => task(p, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').map((r) => r.receipt);
const record = (p, type, data) => task(p, ['record', 'DH-1', type, '--file', writeJsonFile(tmp(), 'r.json', data)], { as: 'claude:reviewer' });

// A reviewed task head, then a merge of a side branch whose conflict resolution changes the task's patch. `whole` is the
// selection while the integration branch lacks the side branch, `scoped` the one after the side branch landed.
const landed = () => snapshot('recheck-wide-read', () => {
  const f = fixtures.ready();
  const p = f.project;
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  const reviewed = commitOnTaskBranch(p, 'DH-1', 'app.txt');
  record(p, 'review', { base: task(p, ['status', 'DH-1', '--json']).batchBaseline, head: reviewed, findings: [] });
  git(p, 'checkout', '-q', '-B', 'side', 'origin/main');
  fs.appendFileSync(path.join(p, 'app.txt'), 'side edit\n');
  git(p, 'commit', '-qam', 'side work');
  git(p, 'checkout', '-q', '-B', 'update', 'origin/hb/task/DH-1');
  const merged = spawnSync('git', ['merge', '-q', '--no-commit', '--no-ff', 'side'], { cwd: p, windowsHide: true });
  assert.notEqual(merged.status, 0, 'the fixture merge conflicts');
  fs.writeFileSync(path.join(p, 'app.txt'), 'v1\nboth edits\n');
  git(p, 'commit', '-qam', 'merge side into DH-1');
  const merge = git(p, 'rev-parse', 'HEAD');
  git(p, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(p, 'checkout', '-q', 'main');
  git(p, 'fetch', '-q', 'origin');
  const whole = target(p);
  assert.deepEqual([whole.head, whole.uncovered, whole.mergeScope], [merge, true, null]);
  git(p, 'push', '-q', 'origin', 'side:refs/heads/main');
  git(p, 'fetch', '-q', 'origin');
  const scoped = target(p);
  assert.deepEqual([scoped.head, scoped.uncovered, scoped.mergeScope], [merge, true, { from: reviewed, merges: [merge] }]);
  return { ...f, whole, scoped };
});

// Confirms the proposal a run with this captured selection built from its reviewer's answer; `edit` changes it by hand.
function confirm(p, selection, wholeChangeRead, { edit = (x) => x, fail = false } = {}) {
  const art = tmp();
  writeJsonFile(art, 'selection.json', selection);
  const built = JSON.parse(buildProposal(selection, { selected: [], newFindings: [], wholeChangeRead }, 'run-1'));
  const file = writeJsonFile(art, 'proposal.json', edit(built));
  return task(p, ['confirm-recheck', 'DH-1', '--run', 'run-1', '--subject', 'code', '--target', selection.head, '--proposal', file,
    '--digest', sha(fs.readFileSync(file)), '--artifacts', art, '--json'], { as: 'claude:coord', fail });
}

test('a review of the whole change counts after the merged branch landed, and its receipt says what was read', () => {
  const { project: p, whole } = landed();
  const { receipt } = confirm(p, whole, true);
  assert.deepEqual(rechecks(p), [receipt]);
  const { head, reviewedRange } = JSON.parse(git(p, 'cat-file', 'blob', `origin/hb/backlog:${receipt}`));
  assert.equal(head, whole.head);
  assert.deepEqual(reviewedRange, { base: whole.batchBaseline, head: whole.head, merges: [whole.head] });
  const after = target(p);
  assert.equal(after.uncovered, false);
  assert.equal(after.covered.receipt, receipt, 'the next recheck takes it as proof of a full read');
});

// Each case confirms in a project copy of its own, so none depends on a receipt another case wrote.
function refuses(name, reason, attempt) {
  test(`refused, and nothing recorded: ${name}`, () => {
    const { project: p, whole, scoped } = landed();
    const { selection, read, edit, before = () => {} } = attempt({ whole, scoped });
    before(p);
    const had = rechecks(p);
    assert.match(confirm(p, selection, read, { edit, fail: true }), reason);
    assert.deepEqual(rechecks(p), had);
  });
}

refuses('a review of the merges when the whole change is asked for', /mergeScope \{.*\} differs from the selection's null/, ({ scoped }) => ({
  selection: scoped, read: false,
  // An independent recheck of the same head leaves the new selection without a merge scope.
  before: (p) => {
    record(p, 'recheck', { subject: 'code', head: scoped.head, findings: [] });
    assert.equal(target(p).mergeScope, null);
  },
}));
refuses('a review of other merges', /mergeScope \{"from":"a{40}".*\} differs from the selection's \{/, ({ scoped }) => ({
  selection: scoped, read: false, edit: (x) => ({ ...x, mergeScope: { ...x.mergeScope, from: 'a'.repeat(40) } }),
}));
refuses('a review that says it did not read the whole change', /mergeScope null differs from the selection's \{/, ({ whole }) => ({ selection: whole, read: false }));
refuses('a review that does not say what it read', /mergeScope null differs from the selection's \{/, ({ whole }) => ({ selection: whole, read: undefined }));
refuses('a run asked for the merges that claims a full read', /wholeChangeRead is true, but this recheck is scoped/, ({ scoped }) => ({ selection: scoped, read: true }));
refuses('the same claim with the merge scope removed from the proposal', /mergeScope null differs from the selection's \{/, ({ scoped }) => ({
  selection: scoped, read: true, edit: ({ mergeScope, ...x }) => x,
}));
