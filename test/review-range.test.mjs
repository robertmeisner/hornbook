// DH-133: a review covers the task's own change, origin/<integration>...HEAD, and reads each merge the task branch
// made since the batch baseline with git show --remerge-diff. The prompt text is checked on harness-task.yaml; the
// ranges and the merge walk are checked on a repository with integration merges. Offline: the remote-tracking ref is
// made with update-ref, never a remote.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const YAML = path.join(root, 'components/workflows/harness-task/harness-task.yaml');
const INTEGRATION = 'hb/task/DH-2';
const CONFIG = ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@t'];

// --- prompt text ---

// The block of a node in the source: from its id line to the next node (two to eight spaces, then `- id:`).
function block(src, id) {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => l === `        - id: ${id}` || l.startsWith(`        - id: ${id} `));
  assert.ok(start >= 0, `node ${id} is in harness-task.yaml`);
  let end = start + 1;
  while (end < lines.length && !/^ {2,8}- id: /.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}
// The paragraphs of a node's prompt, the blank-line separated blocks of its `prompt: |` scalar.
const paragraphs = (node) => node.slice(node.indexOf('prompt: |')).split(/\n\s*\n/);
const paragraph = (node, phrase) => {
  const found = paragraphs(node).filter((p) => p.includes(phrase));
  assert.equal(found.length, 1, `one paragraph has "${phrase}"`);
  return found[0].replace(/\s+/g, ' ');
};

const src = fs.readFileSync(YAML, 'utf8').replace(/\r\n/g, '\n');
const review = block(src, 'review');
const fix = block(src, 'fix');
const first = paragraph(review, 'On a first review');
const again = paragraph(review, 'this is a re-review');

test('the first review names the task branch\'s own range and drops the batch-baseline diff', () => {
  assert.match(first, /`git diff origin\/<integration>\.\.\.HEAD` \(three dots\)/);
  assert.match(first, /the review range the task message's Review range line names/);
  assert.doesNotMatch(src, /if the task names a batch baseline/);
  assert.doesNotMatch(first, /the diff from that commit to HEAD/);
});

test('content the integration branch already had at the merge base is out of the review, and merge resolutions are in it', () => {
  assert.match(first, /Content the integration branch already had at the merge base of HEAD and origin\/<integration> is outside the review and must not be raised or repaired\./);
  assert.match(first, /Findings may concern the task's own change, including how it uses integrated code, and what a merge resolution changed\./);
});

test('the first review walks the merges since the batch baseline with --remerge-diff; a continued re-review does not', () => {
  assert.match(first, /Read each merge the task branch made since the batch baseline named in the message, listed by `git rev-list --merges HEAD --not <batch baseline> origin\/<integration>`/);
  assert.match(first, /`git show --remerge-diff <merge>`/);
  assert.match(first, /a resolution that dropped or changed the task's own work shows there, and that is a finding/);
  assert.match(first, /A re-review that continues this session does not repeat the merge walk\./);
  assert.doesNotMatch(again, /--remerge-diff|rev-list|merge walk/);
  assert.match(again, /give the verdict on the whole change at HEAD within the review range/);
});

test('a review with no range, or one that cannot read its range or walk, is never an approval', () => {
  assert.match(first, /If the message names no review range, review the diff against the merge base with \$BASE_BRANCH and read no merges\./);
  assert.match(first, /If a range or the merge walk cannot be read \(the message names no batch baseline, or git rejects a command\), the verdict cannot be approve: give verdict changes with a should finding that says what could not be read\./);
});

test('the fix reads the task\'s range, repairs only the task\'s own work a merge dropped, and keeps its last line', () => {
  const text = paragraph(fix, 'read `git log`');
  assert.match(text, /read `git log` and `git diff origin\/<integration>\.\.\.HEAD` before you edit \(`git diff origin\/\$BASE_BRANCH` when the message names no review range\)/);
  assert.match(text, /Content outside that review range is not to be repaired, even when a finding points at it, except the task's own work that a merge resolution dropped or changed/);
  assert.match(text, /leave the integrated code around it as it is/);
  assert.doesNotMatch(text, /git diff origin\/\$BASE_BRANCH before you edit/);
  assert.equal(fix.split('\n').map((l) => l.trim()).filter(Boolean).at(-1), 'Fix these review findings and nothing else, run the checks closest to the change, then commit: $review.output.findings');
});

// --- ranges and merge walk on git ---

// origin/<INTEGRATION> stays at its integration tip; the task branch is `task`.
//   base      the batch baseline B0 (work); shared.txt
//   iside     B0 + iside.txt                                  (integration side)
//   int       B0 + integration.txt, shared.txt says A, merges iside  -> im1 (integration-side merge)
//   task      B0 + task.txt, shared.txt says B (T1)
// The rest is made by the test: the task merges im1, a resolution keeps A and drops B (m1); int moves on
// (later.txt); the task merges that (m2). The walk from B0 must list m1 and m2, and not im1.
function build() {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'review-range-'));
  const git = (...a) => execFileSync('git', [...CONFIG, ...a], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  const commit = (msg) => { git('add', '-A'); git('commit', '-qm', msg); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'work');
  write('shared.txt', 'shared\n');
  const base = commit('batch baseline');
  git('checkout', '-q', '-b', 'iside');
  write('iside.txt', 'iside\n');
  commit('integration side');
  git('checkout', '-q', '-b', 'int', base);
  write('integration.txt', 'integration\n');
  write('shared.txt', 'shared\nintegration says A\n');
  commit('integration');
  git('merge', '-q', '--no-ff', '-m', 'integration merge', 'iside');
  const im1 = git('rev-parse', 'HEAD');
  git('update-ref', `refs/remotes/origin/${INTEGRATION}`, im1);
  git('checkout', '-q', '-b', 'task', base);
  write('task.txt', 'task\n');
  write('shared.txt', 'shared\ntask says B\n');
  const t1 = commit('task work');
  // A merge of the integration branch; `resolved` is what the conflicted file holds after the resolution.
  const mergeIntegration = (resolved) => {
    const r = spawnSync('git', [...CONFIG, 'merge', '--no-ff', '--no-commit', `origin/${INTEGRATION}`], { cwd: repo, encoding: 'utf8' });
    if (resolved !== undefined) write('shared.txt', resolved);
    return { status: r.status, sha: commit('merge the integration branch') };
  };
  return { repo, git, write, commit, base, im1, t1, mergeIntegration };
}

test('the batch range keeps what came in with the merge, and the three-dot range keeps only the task\'s own files', () => {
  const r = build();
  const batch = () => r.git('diff', '--name-only', r.base, 'HEAD').split('\n').sort();
  const threeDot = () => r.git('diff', '--name-only', `origin/${INTEGRATION}...HEAD`).split('\n').sort();
  assert.deepEqual(threeDot(), ['shared.txt', 'task.txt'], 'before the merge, the three-dot range is the task\'s own change');
  const m1 = r.mergeIntegration('shared\nintegration says A\n').sha;
  assert.ok(batch().includes('iside.txt'), 'the batch range lists the file that came in with the merge');
  assert.deepEqual(threeDot(), ['task.txt'], 'the three-dot range lists the task\'s own file and not iside.txt');
  // int moves on; the task has not merged the new tip yet.
  r.git('checkout', '-q', 'int');
  r.write('later.txt', 'later\n');
  const later = r.commit('integration later');
  r.git('update-ref', `refs/remotes/origin/${INTEGRATION}`, later);
  r.git('checkout', '-q', 'task');
  assert.ok(batch().includes('iside.txt'));
  assert.deepEqual(threeDot(), ['task.txt'], 'still holds after the integration branch moved on');
  // The walk reads the second task-side merge, which takes the new tip in.
  const m2 = r.mergeIntegration(undefined).sha;
  assert.ok(batch().includes('iside.txt'));
  assert.deepEqual(threeDot(), ['task.txt'], 'still holds after the second merge');
  assert.ok(m1 !== m2);
});

test('with no integration merge, the batch range and the three-dot range list the same files', () => {
  const r = build();
  const batch = r.git('diff', '--name-only', r.base, 'HEAD').split('\n').sort();
  const threeDot = r.git('diff', '--name-only', `origin/${INTEGRATION}...HEAD`).split('\n').sort();
  assert.deepEqual(threeDot, batch);
  assert.deepEqual(batch, ['shared.txt', 'task.txt']);
});

test('git show --remerge-diff shows the task\'s own line as removed when the resolution drops it', () => {
  const r = build();
  const m1 = r.mergeIntegration('shared\nintegration says A\n').sha;
  const remerge = r.git('show', '--remerge-diff', m1);
  assert.match(remerge, /^-task says B$/m);
});

test('the merge walk from the batch baseline lists both task-side merges and not the integration-side one', () => {
  const r = build();
  const m1 = r.mergeIntegration('shared\nintegration says A\n').sha;
  r.git('checkout', '-q', 'int');
  r.write('later.txt', 'later\n');
  const later = r.commit('integration later');
  r.git('update-ref', `refs/remotes/origin/${INTEGRATION}`, later);
  r.git('checkout', '-q', 'task');
  const m2 = r.mergeIntegration(undefined).sha;
  const walk = r.git('rev-list', '--merges', 'HEAD', '--not', r.base, `origin/${INTEGRATION}`).split('\n').sort();
  assert.deepEqual(walk, [m1, m2].sort());
  assert.ok(!walk.includes(r.im1), 'the integration-side merge is not read');
});
