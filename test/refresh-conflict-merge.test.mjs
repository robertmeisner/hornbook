// DH-2405: a refresh merge that resolved a conflict keeps no review of work not yet integrated (refreshCover in
// components/backlog/lib/state.mjs), so the resolution is rechecked before it lands. Fixture evidence only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { asker, refreshCover } from '../components/backlog/lib/state.mjs';

import { COORD, PARAGRAPH, fixture } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

const ID = 'DH-2';
const OURS = PARAGRAPH.replace('This paragraph', 'That paragraph');
const write = (p, text) => fs.writeFileSync(path.join(p.project, 'guide.md'), text);
const status = (p) => task(p.project, ['status', ID, '--json']);
const notCovered = (head) => `task branch head ${head.slice(0, 12)} is not covered by a review or recheck`;

// DH-2's reviewed head R changes the first word of guide.md's paragraph, with a run and an independent review.
function reviewed() {
  const p = fixture();
  const { project } = p;
  const t = tmp();
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', `work-${ID}`, `origin/hb/task/${ID}`);
  write(p, `# Guide\n\n${OURS}\n`);
  git(project, 'commit', '-qam', 'DH-2 changes guide.md');
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/hb/task/${ID}`);
  const head = git(project, 'rev-parse', 'HEAD');
  const { batchBaseline } = status(p);
  task(project, ['record', ID, 'run', '--file', writeJsonFile(t, 'run.json', { run: `run-${head.slice(0, 8)}`, head, verdict: 'pass', claimant: 'codex:w2', role: 'implementer' })], { as: 'codex:w2' });
  task(project, ['record', ID, 'review', '--file', writeJsonFile(t, 'r.json', { base: batchBaseline, head, findings: [] })], { as: 'claude:reviewer' });
  git(project, 'checkout', '-q', 'main');
  return { p, reviewed: head, batchBaseline };
}

// origin's main gets one more commit: `text` for guide.md, or a file of its own when text is null.
function mainMoves(p, text) {
  const { project } = p;
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  if (text === null) {
    fs.writeFileSync(path.join(project, 'other.txt'), 'unrelated\n');
    git(project, 'add', 'other.txt');
    git(project, 'commit', '-qm', 'main adds other.txt');
  } else {
    write(p, text);
    git(project, 'commit', '-qam', 'main changes guide.md');
  }
  git(project, 'push', '-q', 'origin', 'main');
  return git(project, 'rev-parse', 'HEAD');
}

// DH-2's branch merges origin's main. With `conflict`, git stops and the merge keeps both changes, so the reviewed
// Markdown patch is unchanged (DH-1781); otherwise git merges by itself.
function mergeMain(p, conflict) {
  const { project } = p;
  git(project, 'checkout', '-q', `work-${ID}`);
  if (conflict) {
    assert.throws(() => git(project, 'merge', '-q', '--no-edit', 'origin/main'), 'the reviewed head conflicts with main');
    write(p, `# Guide\n${OURS}\n`);
    git(project, 'commit', '-qam', 'Merge main into DH-2');
  } else git(project, 'merge', '-q', '--no-edit', 'origin/main');
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/hb/task/${ID}`);
  const head = git(project, 'rev-parse', 'HEAD');
  git(project, 'checkout', '-q', 'main');
  return head;
}

// main removes the blank line above the paragraph R changes; git reports a conflict.
const conflicting = (p) => mainMoves(p, `# Guide\n${PARAGRAPH}\n`);

test('resolved: a merge that resolved a conflict leaves the branch head uncovered', () => {
  const { p } = reviewed();
  conflicting(p);
  const merge = mergeMain(p, true);
  const target = task(p.project, ['recheck-target', ID, '--subject', 'code', '--json']);
  assert.deepEqual([target.head, target.uncovered], [merge, true]);
  assert.equal(status(p).stage, 'REVIEW');
});

test('clean: a merge git made without a conflict keeps the review', () => {
  const { p } = reviewed();
  mainMoves(p, null);
  const merge = mergeMain(p, false);
  assert.deepEqual(status(p).inputs.refreshMerges, [merge]);
  const target = task(p.project, ['recheck-target', ID, '--subject', 'code', '--json']);
  assert.deepEqual([target.head, target.uncovered], [merge, false]);
});

test('unknown: a merge whose remerge diff git cannot report is not covered', () => {
  const { p, reviewed: head, batchBaseline } = reviewed();
  const integrationTip = mainMoves(p, null);
  const merge = mergeMain(p, false);
  const real = asker(p.project);
  const args = { reviewed: head, head: merge, integrationTip, batchBaseline };
  assert.deepEqual(refreshCover(real, args), [merge]);
  // The stand-in answers as git does when it exits non-zero, for the merge only.
  const failing = { ...real, remergeClean: (commit) => (commit === merge ? null : real.remergeClean(commit)) };
  assert.equal(refreshCover(failing, args), null);
});

test('integrated: integrated work whose branch head is a resolved conflict merge keeps its coverage and stage', () => {
  const { p, reviewed: head } = reviewed();
  const { project } = p;
  // The integration of R, recorded by a verify receipt, made in a worktree of its own.
  const wt = path.join(tmp(), 'integration');
  const before = git(project, 'rev-parse', 'origin/main');
  git(project, 'worktree', 'add', '-q', '--detach', wt, before);
  git(wt, 'merge', '-q', '--no-ff', '-m', 'integrate DH-2', head);
  const integrated = git(wt, 'rev-parse', 'HEAD');
  git(project, 'worktree', 'remove', '--force', wt);
  task(project, ['record', ID, 'verify', '--file', writeJsonFile(tmp(), 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }] })], { as: COORD });
  const stage = status(p).stage;
  conflicting(p);
  const merge = mergeMain(p, true);
  const s = status(p);
  assert.deepEqual(s.inputs.refreshMerges, [merge]);
  assert.equal(s.stage, stage);
  for (const g of s.gates) assert.ok(!g.reasons.includes(notCovered(merge)), g.reasons.join('; '));
});
