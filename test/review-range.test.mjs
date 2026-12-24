// DH-133: a review covers the task's own change, origin/<integration>...HEAD, and reads each merge the task branch
// made since the batch baseline with git show --remerge-diff. The prompt text is checked on hornbook-task.yaml; the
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
const YAML = path.join(root, 'components/workflows/hornbook-task/hornbook-task.yaml');
const INTEGRATION = 'hb/task/DH-2';
const CONFIG = ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@t'];

// --- prompt text ---

// The block of a node in the source: from its id line to the next node (two to eight spaces, then `- id:`).
function block(src, id) {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => l === `        - id: ${id}` || l.startsWith(`        - id: ${id} `));
  assert.ok(start >= 0, `node ${id} is in hornbook-task.yaml`);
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
  assert.match(first, /Content the integration branch already had at the merge base of HEAD and origin\/<integration> is outside the review: never put it in blockers, never repair it and do not search it for faults\./);
  assert.match(first, /A real fault you meet there [^.]*goes in advice, with a text that begins `older than this change:`\./);
  assert.match(first, /Findings may concern the task's own change, including how it uses integrated code, and what a merge resolution changed\./);
});

test('the first review walks the merges since the batch baseline with --remerge-diff; a continued re-review does not', () => {
  assert.match(first, /Read each merge the task branch made since the batch baseline named in the message, listed by `git rev-list --merges HEAD --not <batch baseline> origin\/<integration>`/);
  assert.match(first, /`git show --remerge-diff <merge>`/);
  assert.match(first, /A resolution that dropped or changed the task's own work shows there: examine it for a defect/);
  assert.match(first, /do not treat the change as a defect in itself, because a correct resolution may adapt the task's code to integrated changes\./);
  assert.match(first, /A re-review that continues this session does not repeat the merge walk\./);
  assert.doesNotMatch(again, /--remerge-diff|rev-list|merge walk/);
  assert.match(again, /review only the new commits for blocker defects they introduce/);
});

test('a review with no range, or one that cannot read its range or walk, is never an approval', () => {
  assert.match(first, /If the message names no review range, review the diff against the merge base with \$BASE_BRANCH and read no merges\./);
  assert.match(first, /If a range or the merge walk cannot be read \(the message names no batch baseline, or git rejects a command\), return a blocker that says what could not be read, because the change was not seen\./);
});

test('the fix reads the range and limits repairs to missing task behaviour or merge defects', () => {
  const text = paragraph(fix, 'read `git log`');
  assert.match(text, /read `git log` and `git diff origin\/<integration>\.\.\.HEAD` before you edit \(`git diff origin\/\$BASE_BRANCH` when the message names no review range\)/);
  assert.match(text, /Implement required behaviour that review reports missing within the task Scope, even when it is outside the review diff/);
  assert.match(text, /Do not make unrelated repairs to integrated code outside the review range, except a defect in the task's own work that a merge resolution lost or broke/);
  assert.match(text, /leave the integrated code around it as it is/);
  assert.doesNotMatch(text, /git diff origin\/\$BASE_BRANCH before you edit/);
  assert.equal(fix.split('\n').map((l) => l.trim()).filter(Boolean).at(-1), 'Fix any failures in the latest $ARTIFACTS_DIR/post-fix/<round>/checks.json and its check logs as well as these review findings, run the checks closest to the change, then commit: $review.output.blockers');
});

// --- ranges and merge walk on git ---

const git = (repo, ...a) => execFileSync('git', [...CONFIG, ...a], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
const writer = (repo) => (file, text) => fs.writeFileSync(path.join(repo, file), text);
const committer = (repo) => (msg) => { git(repo, 'add', '-A'); git(repo, 'commit', '-qm', msg); return git(repo, 'rev-parse', 'HEAD'); };

// The common history, built once per file. origin/<INTEGRATION> stays at its integration tip im1; the task branch is `task`.
//   base      the batch baseline B0 (work); shared.txt
//   iside     B0 + iside.txt                                  (integration side)
//   int       B0 + integration.txt, shared.txt says A, merges iside  -> im1 (integration-side merge)
//   task      B0 + task.txt, shared.txt says B (T1)
// Each scenario copies this repository and makes its own merges: the task merges im1, a resolution keeps A and
// drops B (m1); int moves on (later.txt); the task merges that (m2). The walk from B0 must list m1 and m2, and not im1.
const template = (() => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'review-range-build-'));
  const g = (...a) => git(repo, ...a);
  const write = writer(repo);
  const commit = committer(repo);
  g('init', '-q', '-b', 'work');
  write('shared.txt', 'shared\n');
  const base = commit('batch baseline');
  g('checkout', '-q', '-b', 'iside');
  write('iside.txt', 'iside\n');
  commit('integration side');
  g('checkout', '-q', '-b', 'int', base);
  write('integration.txt', 'integration\n');
  write('shared.txt', 'shared\nintegration says A\n');
  commit('integration');
  g('merge', '-q', '--no-ff', '-m', 'integration merge', 'iside');
  const im1 = g('rev-parse', 'HEAD');
  g('update-ref', `refs/remotes/origin/${INTEGRATION}`, im1);
  g('checkout', '-q', '-b', 'task', base);
  write('task.txt', 'task\n');
  write('shared.txt', 'shared\ntask says B\n');
  commit('task work');
  return { repo, base, im1 };
})();

// A copy of the template, with the helpers a scenario uses.
function scenario() {
  const repo = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'review-range-')), 'repo');
  fs.cpSync(template.repo, repo, { recursive: true });
  const g = (...a) => git(repo, ...a);
  const write = writer(repo);
  const commit = committer(repo);
  // A merge of the integration branch; `resolved` is what the conflicted file holds after the resolution.
  const mergeIntegration = (resolved) => {
    spawnSync('git', [...CONFIG, 'merge', '--no-ff', '--no-commit', `origin/${INTEGRATION}`], { cwd: repo, encoding: 'utf8', windowsHide: true });
    if (resolved !== undefined) write('shared.txt', resolved);
    return commit('merge the integration branch');
  };
  // The integration branch moves on by one commit, which the task has not merged yet.
  const advanceIntegration = () => {
    g('checkout', '-q', 'int');
    write('later.txt', 'later\n');
    const later = commit('integration later');
    g('update-ref', `refs/remotes/origin/${INTEGRATION}`, later);
    g('checkout', '-q', 'task');
    return later;
  };
  const batch = () => g('diff', '--name-only', template.base, 'HEAD').split('\n').sort();
  const threeDot = () => g('diff', '--name-only', `origin/${INTEGRATION}...HEAD`).split('\n').sort();
  return { g, mergeIntegration, advanceIntegration, batch, threeDot };
}

test('the batch range keeps what came in with the merge, and the three-dot range keeps only the task\'s own files', () => {
  const r = scenario();
  assert.deepEqual(r.threeDot(), ['shared.txt', 'task.txt'], 'before the merge, the three-dot range is the task\'s own change');
  const m1 = r.mergeIntegration('shared\nintegration says A\n');
  assert.ok(r.batch().includes('iside.txt'), 'the batch range lists the file that came in with the merge');
  assert.deepEqual(r.threeDot(), ['task.txt'], 'the three-dot range lists the task\'s own file and not iside.txt');
  // The integration branch moves on; the task has not merged the new tip yet.
  r.advanceIntegration();
  assert.ok(r.batch().includes('iside.txt'));
  assert.deepEqual(r.threeDot(), ['task.txt'], 'still holds after the integration branch moved on');
  // The second task-side merge takes the new tip in.
  const m2 = r.mergeIntegration(undefined);
  assert.ok(r.batch().includes('iside.txt'));
  assert.deepEqual(r.threeDot(), ['task.txt'], 'still holds after the second merge');
  assert.ok(m1 !== m2);
});

test('with no integration merge, the batch range and the three-dot range list the same files', () => {
  const r = scenario();
  assert.deepEqual(r.threeDot(), r.batch());
  assert.deepEqual(r.batch(), ['shared.txt', 'task.txt']);
});

test('git show --remerge-diff shows the task\'s own line as removed when the resolution drops it', () => {
  const r = scenario();
  const m1 = r.mergeIntegration('shared\nintegration says A\n');
  assert.match(r.g('show', '--remerge-diff', m1), /^-task says B$/m);
});

test('the merge walk from the batch baseline lists both task-side merges and not the integration-side one', () => {
  const r = scenario();
  const m1 = r.mergeIntegration('shared\nintegration says A\n');
  r.advanceIntegration();
  const m2 = r.mergeIntegration(undefined);
  const walk = r.g('rev-list', '--merges', 'HEAD', '--not', template.base, `origin/${INTEGRATION}`).split('\n').sort();
  assert.deepEqual(walk, [m1, m2].sort());
  assert.ok(!walk.includes(template.im1), 'the integration-side merge is not read');
});
