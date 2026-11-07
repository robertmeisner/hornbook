// DH-103: a build adds only its own commits on the claim baseline. The gate refuses a merge, a rebase or
// fast-forward pull from the integration branch, a cherry-pick of one of its commits, and a run with no
// integration branch. Offline: the remote-tracking refs are made with update-ref, never a remote.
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
const mkRepo = () => {
  const parent = fs.mkdtempSync(path.join(TEST_TMP, 'hb-gate-'));
  const repo = path.join(parent, 'repo');
  fs.cpSync(template.repo, repo, { recursive: true });
  const git = (...a) => gitIn(repo, ...a);
  const write = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  const commit = (msg) => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); return git('rev-parse', 'HEAD'); };
  const commits = (integration = INTEGRATION) => spawnSync(process.execPath, [GATE, 'commits', BASE], { cwd: repo, encoding: 'utf8', env: env(integration), windowsHide: true });
  const { base, integration, merge, task } = template;
  return { repo, git, write, commit, commits, base, integration, merge, task };
};

test('a branch holding only its own commits passes and prints the count', () => {
  const res = mkRepo().commits();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), `1 commit(s) since ${BASE}`);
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
  assert.match(res.stderr, new RegExp(`merge commit ${merge.slice(0, 7)} since ${BASE}`));
  assert.match(res.stderr, new RegExp(PHRASE));
});

test('a rebase onto the integration head fails, naming the integration commit', () => {
  const r = mkRepo();
  r.git('rebase', '-q', INTEGRATION_REF);
  const res = r.commits();
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`another branch's commit ${r.integration.slice(0, 7)} from ${INTEGRATION_REF}`));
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
  assert.match(res.stderr, /HB_INTEGRATION_BRANCH is not set: start the run through hb run harness-task --task <ID> --as <actor>, or set it to the task's integration branch/);
  assert.doesNotMatch(res.stderr, new RegExp(PHRASE));
});

test('an integration branch origin does not have is refused with the push advice, not the merge rule', () => {
  const res = mkRepo().commits('hb/task/DH-9');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /cannot resolve origin\/hb\/task\/DH-9: push that branch or correct the task's integration field, then run again/);
  assert.doesNotMatch(res.stderr, new RegExp(PHRASE));
});

test('the empty branch keeps its own message even with an integration branch set', () => {
  const r = mkRepo();
  r.git('checkout', '-q', 'empty');
  const res = r.commits();
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`no commits on this branch since ${BASE}`));
});
