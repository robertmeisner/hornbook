// DH-103: a build adds only its own commits on the claim baseline. The gate refuses a merge, a rebase or
// fast-forward pull from the integration branch, a cherry-pick of one of its commits, and a run with no
// integration branch. DH-138: the gate counts from the start commit in the run's provenance.json, so an implementer's
// push to origin's task branch does not fail it, and a start commit that is missing, malformed or moved is refused.
// Offline: the remote-tracking refs are made with update-ref, never a remote.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// HB_GATE points the same cases at another gate file, such as a copy of the baseline, to show the change.
const GATE = process.env.HB_GATE ?? path.join(root, 'components/workflows/.shared/gate.mjs');
const BASE = 'origin/hb/task/DH-1';
const INTEGRATION = 'hb/task/DH-2';
const INTEGRATION_REF = `origin/${INTEGRATION}`;
// A second integration branch whose head is a merge commit, as a real integration history can hold.
const MERGE_INTEGRATION = 'hb/task/DH-3';
const MERGE_INTEGRATION_REF = `origin/${MERGE_INTEGRATION}`;
const PHRASE = 'do not merge, rebase, pull or cherry-pick another branch';
const GIT = { cwd: null, encoding: 'utf8' };
// null leaves HB_INTEGRATION_BRANCH unset, as a run started outside hb run would.
const env = (integration = INTEGRATION) => {
  const out = { ...process.env };
  delete out.HB_INTEGRATION_BRANCH;
  if (integration !== null) out.HB_INTEGRATION_BRANCH = integration;
  return out;
};

function gitIn(dir, ...a) {
  const r = spawnSync('git', a, { ...GIT, cwd: dir, windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// base (origin/hb/task/DH-1) -> integration (origin/hb/task/DH-2), a merge-head integration
// (origin/hb/task/DH-3), and a task commit on the base. Built once; each case copies it.
function build() {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'hb-gate-build-'));
  const write = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  const commit = (msg) => { gitIn(repo, 'add', '-A'); gitIn(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); return gitIn(repo, 'rev-parse', 'HEAD'); };
  gitIn(repo, 'init', '-q', '-b', 'work');
  write('base.txt', 'base\n');
  const base = commit('base');
  gitIn(repo, 'update-ref', `refs/remotes/${BASE}`, base);
  write('integration.txt', 'integration\n');
  const integration = commit('integration');
  gitIn(repo, 'update-ref', `refs/remotes/${INTEGRATION_REF}`, integration);
  gitIn(repo, 'checkout', '-q', '-b', 'iside', base);
  write('iside.txt', 'iside\n');
  commit('integration side');
  gitIn(repo, 'checkout', '-q', '-b', 'iwork', base);
  write('mergebase.txt', 'merge\n');
  commit('integration');
  gitIn(repo, 'merge', '-q', '--no-ff', '-m', 'integration merge', 'iside');
  const merge = gitIn(repo, 'rev-parse', 'HEAD');
  gitIn(repo, 'update-ref', `refs/remotes/${MERGE_INTEGRATION_REF}`, merge);
  gitIn(repo, 'checkout', '-q', '-B', 'task', base);
  write('task.txt', 'task\n');
  const task = commit('task work');
  gitIn(repo, 'branch', 'empty', base);
  return { repo, base, integration, merge, task };
}

const template = build();
// A run folder whose provenance.json holds the given text (null leaves the file out).
const runFolder = (text) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-gate-run-'));
  if (text !== null) fs.writeFileSync(path.join(dir, 'provenance.json'), text);
  return dir;
};
const provenance = (baseline) => JSON.stringify({ baseline });
const short = (sha) => sha.slice(0, 7);

const mkRepo = () => {
  const parent = fs.mkdtempSync(path.join(TEST_TMP, 'hb-gate-'));
  const repo = path.join(parent, 'repo');
  fs.cpSync(template.repo, repo, { recursive: true });
  const git = (...a) => gitIn(repo, ...a);
  const write = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  const commit = (msg) => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); return git('rev-parse', 'HEAD'); };
  // gate runs the commits check on a run folder; commits names the run's start commit, the claim baseline by default.
  const gate = (folder, integration = INTEGRATION) => spawnSync(process.execPath, [GATE, 'commits', folder], { cwd: repo, encoding: 'utf8', env: env(integration), windowsHide: true });
  const commits = (integration = INTEGRATION, start = template.base) => gate(runFolder(provenance(start)), integration);
  const { base, integration, merge, task } = template;
  return { repo, git, write, commit, gate, commits, base, integration, merge, task };
};

test('a branch holding only its own commits passes and prints the count since the start commit', () => {
  const r = mkRepo();
  const res = r.commits();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), `1 commit(s) since the run started at ${short(r.base)}`);
});

test('an implementer push to origin\'s task branch does not fail the check: the start commit still counts', () => {
  const r = mkRepo();
  // The implementer pushed: origin's task branch now points at the run's own commit, as it does after a push.
  r.git('update-ref', `refs/remotes/${BASE}`, r.task);
  const res = r.commits();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), `1 commit(s) since the run started at ${short(r.base)}`);
});

test('an empty verification commit passes even when the integration branch also holds an empty commit', () => {
  // DH-181, 2026-11-08: git cherry matches any two empty patches, so a rerun's empty "work already done" commit was
  // refused as a copy of another task's empty commit on the integration branch.
  const r = mkRepo();
  r.git('checkout', '-q', r.integration);
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'Verify DH-9: complete');
  r.git('update-ref', `refs/remotes/${INTEGRATION_REF}`, r.git('rev-parse', 'HEAD'));
  r.git('checkout', '-q', 'task');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'Verify DH-1: complete');
  const res = r.commits();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), `2 commit(s) since the run started at ${short(r.base)}`);
});

test('a branch with no commit beyond the start commit fails, naming the start commit', () => {
  const r = mkRepo();
  r.git('checkout', '-q', 'empty');
  const res = r.commits();
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`no commits on this branch since the run started at ${short(r.base)}`));
});

test('a branch that no longer holds the start commit fails, saying the start commit is no longer on it', () => {
  const r = mkRepo();
  r.git('checkout', '-q', '--orphan', 'rewritten');
  r.write('rewritten.txt', 'rewritten\n');
  r.commit('rewritten history');
  const res = r.commits();
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`the run's start commit ${short(r.base)} is no longer on this branch`));
  assert.match(res.stderr, /reset or rewritten during the run/);
  assert.match(res.stderr, new RegExp(PHRASE));
});

test('a run folder without a readable start commit is refused, and the message names provenance.json', () => {
  const r = mkRepo();
  r.git('tag', '-a', '-m', 'annotated', 'v1', r.base);
  const tagObject = r.git('rev-parse', 'refs/tags/v1');
  const cases = [
    [null, 'missing'],
    ['{not json', 'unreadable'],
    [JSON.stringify({ release: 'x' }), 'missing'],
    [provenance(r.base.toUpperCase()), 'not a 40-character hex value'],
    [provenance(r.base.slice(0, 12)), 'not a 40-character hex value'],
    [provenance('0'.repeat(40)), 'not a commit in this repository'],
    [provenance(tagObject), 'not a commit in this repository'],
  ];
  for (const [text, reason] of cases) {
    const folder = runFolder(text);
    const res = r.gate(folder);
    assert.equal(res.status, 1, `${reason}: ${res.stdout}`);
    assert.ok(res.stderr.includes(`cannot read the run's start commit from ${path.join(folder, 'provenance.json')}: ${reason}`), res.stderr);
  }
});

test('a start commit that is a real commit the branch does not hold fails, as a rewritten start does', () => {
  const r = mkRepo();
  // The integration head is a commit of this repository, but the task branch was not built on it.
  const res = r.commits(INTEGRATION, r.integration);
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`the run's start commit ${short(r.integration)} is no longer on this branch`));
});

test('a merge fails, naming the merge commit and the rule', () => {
  const r = mkRepo();
  r.git('checkout', '-q', '-b', 'side', r.base);
  r.write('side.txt', 'side\n');
  r.commit('side work');
  r.git('checkout', '-q', 'task');
  r.git('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  const merge = r.git('rev-parse', 'HEAD');
  const res = r.commits();
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`merge commit ${merge.slice(0, 7)} since ${short(r.base)}`));
  assert.match(res.stderr, new RegExp(PHRASE));
});

test('a rebase onto the integration head fails, naming the integration commit', () => {
  const r = mkRepo();
  r.git('rebase', '-q', INTEGRATION_REF);
  const res = r.commits();
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`another branch's commit ${r.integration.slice(0, 7)} from ${INTEGRATION_REF} beyond ${short(r.base)}`));
  assert.match(res.stderr, new RegExp(PHRASE));
});

test('a rebase onto an integration history that holds a merge names that merge', () => {
  const r = mkRepo();
  r.git('rebase', '-q', MERGE_INTEGRATION_REF);
  const res = r.commits(MERGE_INTEGRATION);
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`merge commit ${r.merge.slice(0, 7)}`));
  assert.match(res.stderr, new RegExp(PHRASE));
});

test('a cherry-pick fails, naming the copied task-branch commit', () => {
  const r = mkRepo();
  r.git('cherry-pick', r.integration);
  const copy = r.git('rev-parse', 'HEAD');
  const res = r.commits();
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`this branch holds ${copy.slice(0, 7)}, whose patch is already on ${INTEGRATION_REF}`));
  assert.match(res.stderr, new RegExp(PHRASE));
});

test('without HB_INTEGRATION_BRANCH the gate refuses with its own advice, not the merge rule', () => {
  const res = mkRepo().commits(null);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /HB_INTEGRATION_BRANCH is not set: start the run through hb run hornbook-task --task <ID> --as <actor>, or set it to the task's integration branch/);
  assert.doesNotMatch(res.stderr, new RegExp(PHRASE));
});

test('an integration branch origin does not have is refused with the push advice, not the merge rule', () => {
  const res = mkRepo().commits('hb/task/DH-9');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /cannot resolve origin\/hb\/task\/DH-9/);
  for (const part of ['local ref', 'Branch (literal JSON data): "hb/task/DH-9"', 'Fetch refspec (literal JSON data): "refs/heads/hb/task/DH-9:refs/remotes/origin/hb/task/DH-9"', 'existing authority', 'hb task scope-change <ID>', 'edit the integration field', 'hb task save <ID>', 'hb run hornbook-groom --task <ID>', '--claimed', 'Scope-change clears the counted claim', 'hb task ready <ID>', 'hb task claim <ID> --as <original-claimant>', 'own commits', 'original baseline', 'fully contained', 'new baseline', 'Do not release']) assert.ok(res.stderr.includes(part), `${part} missing: ${res.stderr}`);
  assert.doesNotMatch(res.stderr, new RegExp(PHRASE));
});

const adviceData = (text, label) => {
  const encoded = text.match(new RegExp(`${label} \\(literal JSON data\\): ("(?:\\\\.|[^"\\\\])*")`));
  assert.ok(encoded, `missing exact ${label} data: ${text}`);
  return JSON.parse(encoded[1]);
};

test('shell-sensitive valid refs remain exact data for neutral argument passing, without push commands', () => {
  const branch = 'topic$HOME', r = mkRepo();
  assert.equal(r.git('check-ref-format', '--branch', branch), branch);
  const advice = r.commits(branch).stderr;
  const refspec = `refs/heads/${branch}:refs/remotes/origin/${branch}`;
  const data = [adviceData(advice, 'Branch'), adviceData(advice, 'Fetch refspec')];
  const neutral = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...data], { encoding: 'utf8', windowsHide: true });
  assert.equal(neutral.status, 0, neutral.stderr);
  assert.deepEqual(JSON.parse(neutral.stdout), [branch, refspec]);
  assert.doesNotMatch(advice, /git (?:fetch|push) origin/, 'dynamic ref values are not emitted as executable shell snippets');
});

test('following the explicit advised fetch refspec repairs the missing ref in a single-branch clone', () => {
  const r = mkRepo(), parent = path.dirname(r.repo);
  r.git('branch', 'main', r.base); r.git('branch', 'release', r.base);
  const origin = path.join(parent, 'origin.git'), single = path.join(parent, 'single');
  gitIn(parent, 'clone', '-q', '--bare', r.repo, origin);
  gitIn(parent, 'clone', '-q', '--single-branch', '--branch', 'main', origin, single);
  assert.equal(gitIn(single, 'config', '--get-all', 'remote.origin.fetch'), '+refs/heads/main:refs/remotes/origin/main');
  fs.writeFileSync(path.join(single, 'own.txt'), 'task work\n');
  gitIn(single, 'add', 'own.txt'); gitIn(single, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'own work');
  const folder = runFolder(provenance(r.base));
  const gate = () => spawnSync(process.execPath, [GATE, 'commits', folder], { cwd: single, encoding: 'utf8', env: env('release'), windowsHide: true });
  const before = gate();
  assert.equal(before.status, 1);
  assert.match(before.stderr, /cannot resolve origin\/release/);
  const refspec = adviceData(before.stderr, 'Fetch refspec');
  assert.equal(refspec, 'refs/heads/release:refs/remotes/origin/release');
  gitIn(single, 'fetch', 'origin', refspec);
  assert.equal(gitIn(single, 'rev-parse', 'origin/release'), r.base);
  const after = gate();
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /1 commit\(s\) since the run started/);
});

test('a copy of an integration commit made before the run does not fail the check when the run starts after it', () => {
  // The branch already holds a copy of an integration commit when the run starts; the run adds one commit of its own.
  const r = mkRepo();
  r.git('cherry-pick', r.integration);
  const start = r.git('rev-parse', 'HEAD');
  r.write('run.txt', 'run\n');
  r.commit('run work');
  const res = r.gate(runFolder(provenance(start)));
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), `1 commit(s) since the run started at ${short(start)}`);
});

test('commits without a run folder prints its usage instead of throwing', () => {
  const r = mkRepo();
  const res = spawnSync(process.execPath, [GATE, 'commits'], { cwd: r.repo, encoding: 'utf8', env: env(), windowsHide: true });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /usage: commits <run artifacts folder>/);
  assert.doesNotMatch(res.stderr, /TypeError/);
});

// A rerun's folder: provenance.json holds the run message with its batch baseline, and implement-diagnostic.json
// what implement-complete recorded (null leaves it out).
const rerunFolder = (start, batch, diagnostic) => {
  const task = `Backlog task DH-1 (version 0123456789ab): t\n\nBatch baseline: ${batch}\nReview range: ${INTEGRATION_REF}...HEAD`;
  const dir = runFolder(JSON.stringify({ baseline: start, task }));
  if (diagnostic) fs.writeFileSync(path.join(dir, 'implement-diagnostic.json'), JSON.stringify(diagnostic));
  return dir;
};
const COMPLETE = { ok: true, message: 'complete' };

test('a rerun that adds no commit passes when the implementer reported complete and the branch has its own commits since the batch baseline', () => {
  const r = mkRepo();
  // The task branch already holds its work (task) when the run starts; the run adds nothing.
  const res = r.gate(rerunFolder(r.task, r.base, COMPLETE));
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), `no commit since the run started at ${short(r.task)}; the implementer reported the work complete and the branch holds 1 commit(s) of its own since the batch baseline ${short(r.base)}`);
});

test('a rerun that adds no commit still fails without a complete report, or without own commits since the batch baseline', () => {
  const r = mkRepo();
  for (const diagnostic of [null, { ok: false, message: 'finish tests' }]) {
    const res = r.gate(rerunFolder(r.task, r.base, diagnostic));
    assert.equal(res.status, 1);
    assert.match(res.stderr, new RegExp(`no commits on this branch since the run started at ${short(r.task)}`));
  }
  // A message without a batch baseline line gives nothing to count from.
  const plain = runFolder(JSON.stringify({ baseline: r.task, task: 'Backlog task DH-1: t' }));
  fs.writeFileSync(path.join(plain, 'implement-diagnostic.json'), JSON.stringify(COMPLETE));
  assert.match(r.gate(plain).stderr, new RegExp(`no commits on this branch since the run started at ${short(r.task)}`));
  // The batch baseline is the branch head: the branch has no work of its own.
  const none = r.gate(rerunFolder(r.task, r.task, COMPLETE));
  assert.equal(none.status, 1);
  assert.match(none.stderr, new RegExp(`none of its own since the batch baseline ${short(r.task)}`));
  // The branch's only commit beyond the batch baseline is the integration branch's own.
  r.git('checkout', '-q', '-B', 'onintegration', r.integration);
  const theirs = r.gate(rerunFolder(r.integration, r.base, COMPLETE));
  assert.equal(theirs.status, 1);
  assert.match(theirs.stderr, new RegExp(`none of its own since the batch baseline ${short(r.base)}`));
});

test('a complete rerun keeps the start-commit and provenance refusals', () => {
  const r = mkRepo();
  // The run started on the integration head, which the task branch does not hold: a rewritten start.
  const moved = r.gate(rerunFolder(r.integration, r.base, COMPLETE));
  assert.equal(moved.status, 1);
  assert.match(moved.stderr, new RegExp(`the run's start commit ${short(r.integration)} is no longer on this branch`));
  const bad = r.gate(rerunFolder('0'.repeat(40), r.base, COMPLETE));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not a commit in this repository/);
  const unset = r.gate(rerunFolder(r.task, r.base, COMPLETE), null);
  assert.equal(unset.status, 1);
  assert.match(unset.stderr, /HB_INTEGRATION_BRANCH is not set/);
});

test('a blocked implement diagnostic passes commits through, so the implement loop ends', () => {
  const r = mkRepo();
  r.git('checkout', '-q', 'empty');
  const res = r.gate(rerunFolder(r.base, r.base, { ok: false, blocked: true, message: 'coordinator: approve' }));
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /commits passed through: implement needs a coordinator decision/);
});

test('the empty branch keeps its own message even with an integration branch set', () => {
  const r = mkRepo();
  r.git('checkout', '-q', 'empty');
  const res = r.commits();
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`no commits on this branch since the run started at ${short(r.base)}`));
});

test('a prior integration merge and task work pass a complete rerun; a new merge fails', () => {
  const r = mkRepo();
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-ff', '-m', 'integrate', INTEGRATION_REF);
  const start = r.git('rev-parse', 'HEAD');
  const folder = rerunFolder(start, r.base, COMPLETE);
  const prior = r.gate(folder);
  assert.equal(prior.status, 0, prior.stderr);
  assert.match(prior.stdout, /1 commit\(s\) of its own/);
  r.git('checkout', '-q', '-b', 'new-side');
  r.write('side-new.txt', 'side\n');
  r.commit('side');
  r.git('checkout', '-q', 'task');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-ff', '-m', 'during run', 'new-side');
  const during = r.gate(folder);
  assert.equal(during.status, 1);
  assert.match(during.stderr, /merge commit/);
});
