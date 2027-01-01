// DH-644: hb task refresh brings a stale task branch up to origin's task-specific integration target after a release.
// Every remote here is a disposable local repository; none of these tests reaches the project's own origin.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { advance, commitOnTaskBranch, fixtures, git, ledgerTip, makeReady, refine, setup, sharedSnapshot, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { sealRelease } from './release-fixture.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const ID = 'DH-1';
const BRANCH = `hb/task/${ID}`;
const LEDGER = '.harness/ledger.json';
const ACTIVE = '.harness/active.json';
// Reads reuse the clone's latest fetch: writes always fetch, so the origin refs are current without one per read.
const WINDOW = { HB_FETCH_WINDOW: '30' };
const read = (project, args, opts = {}) => task(project, args, { ...opts, env: { ...WINDOW, ...(opts.env ?? {}) } });

function writeRelease(dir, release) {
  fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(dir, LEDGER), `${JSON.stringify({ release, files: {} })}\n`);
}

function commitAll(dir, message) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
}

// The release this checkout activates; excluded so a later commit -a on main does not carry it.
function setActive(project, release) {
  const exclude = path.join(project, '.git/info/exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.appendFileSync(exclude, `${ACTIVE}\n.harness/releases/\n`);
  fs.writeFileSync(path.join(project, ACTIVE), `${JSON.stringify({ release, history: [] })}\n`);
  sealRelease(path.join(project, '.harness/releases', release));
}

// A commit of its own on the task branch, the way an implementer's work arrives.
function commitWork(project, file = 'work.txt') {
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', 'work', `origin/${BRANCH}`);
  fs.writeFileSync(path.join(project, file), 'task work\n');
  commitAll(project, 'task work');
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  git(project, 'checkout', '-q', 'main');
}

// The task branch and main hold rel-1, the branch has its own commit, main has moved to rel-2, and rel-2 is active.
function buildStale() {
  const p = fixtures.claimed();
  const { project } = p;
  writeRelease(project, 'rel-1');
  commitAll(project, 'release rel-1');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'push', '-q', 'origin', `main:refs/heads/${BRANCH}`);
  commitWork(project);
  writeRelease(project, 'rel-2');
  commitAll(project, 'release rel-2');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const stale = () => sharedSnapshot('refresh stale', buildStale);

// main never reaches rel-2: the target lacks the active release.
function buildStaleTarget() {
  const p = fixtures.claimed();
  const { project } = p;
  writeRelease(project, 'rel-1');
  commitAll(project, 'release rel-1');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'push', '-q', 'origin', `main:refs/heads/${BRANCH}`);
  commitWork(project);
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const staleTarget = () => sharedSnapshot('refresh stale target', buildStaleTarget);

// The task's integration is the non-default branch "release": main stays at rel-1 while release moves to rel-2.
function buildOtherTarget() {
  const p = setup();
  const { project } = p;
  git(project, 'push', '-q', 'origin', 'main:refs/heads/release');
  refine(project, ID, 'claude:coord', { integration: 'release' });
  makeReady(project, ID);
  task(project, ['claim', ID], { as: 'codex:w1' });
  writeRelease(project, 'rel-1');
  commitAll(project, 'release rel-1');
  for (const ref of ['main', 'release', `refs/heads/${BRANCH}`]) git(project, 'push', '-q', 'origin', `main:${ref}`);
  commitWork(project);
  git(project, 'checkout', '-q', '-B', 'release', 'origin/release');
  writeRelease(project, 'rel-2');
  commitAll(project, 'release rel-2');
  git(project, 'push', '-q', 'origin', 'release');
  git(project, 'checkout', '-q', 'main');
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const otherTarget = () => sharedSnapshot('refresh other target', buildOtherTarget);

// A claim taken after rel-1: the branch is still at rel-1 with no work of its own, so the task stays IMPLEMENTING.
function buildJustClaimed() {
  const p = fixtures.ready();
  const { project } = p;
  writeRelease(project, 'rel-1');
  commitAll(project, 'release rel-1');
  git(project, 'push', '-q', 'origin', 'main');
  task(project, ['claim', ID], { as: 'codex:w1' });
  writeRelease(project, 'rel-2');
  commitAll(project, 'release rel-2');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const justClaimed = () => sharedSnapshot('refresh just claimed', buildJustClaimed);

// The branch already names the active release: there is nothing to refresh.
function buildFresh() {
  const p = fixtures.claimed();
  const { project } = p;
  writeRelease(project, 'rel-2');
  commitAll(project, 'release rel-2');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'push', '-q', 'origin', `main:refs/heads/${BRANCH}`);
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const fresh = () => sharedSnapshot('refresh fresh', buildFresh);

// Both sides change app.txt after rel-1: the merge conflicts and no branch may move.
function buildConflict() {
  const p = fixtures.claimed();
  const { project } = p;
  writeRelease(project, 'rel-1');
  commitAll(project, 'release rel-1');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'push', '-q', 'origin', `main:refs/heads/${BRANCH}`);
  commitWork(project, 'app.txt');
  fs.appendFileSync(path.join(project, 'app.txt'), 'release edit\n');
  writeRelease(project, 'rel-2');
  commitAll(project, 'release rel-2');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const conflict = () => sharedSnapshot('refresh conflict', buildConflict);

// DH-1549: the branch and main both name the active rel-2, the branch has its own commit and main a newer one.
function buildDrift(file = 'work.txt', mainFile = 'news.txt') {
  const p = fixtures.claimed();
  const { project } = p;
  writeRelease(project, 'rel-2');
  commitAll(project, 'release rel-2');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'push', '-q', 'origin', `main:refs/heads/${BRANCH}`);
  commitWork(project, file);
  fs.appendFileSync(path.join(project, mainFile), 'newer main\n');
  commitAll(project, 'newer main');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const drift = () => sharedSnapshot('refresh drift', () => buildDrift());
// Both sides change app.txt on the same release: the drift merge conflicts.
const driftConflict = () => sharedSnapshot('refresh drift conflict', () => buildDrift('app.txt', 'app.txt'));

// A branch cut before any release commit has no ledger to compare.
function buildNoBranchLedger() {
  const p = fixtures.claimed();
  const { project } = p;
  writeRelease(project, 'rel-1');
  commitAll(project, 'release rel-1');
  git(project, 'push', '-q', 'origin', 'main');
  commitWork(project);
  writeRelease(project, 'rel-2');
  commitAll(project, 'release rel-2');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const noBranchLedger = () => sharedSnapshot('refresh no branch ledger', buildNoBranchLedger);

// A task taken through integration first; main then moves to the next release.
function buildAt(stage) {
  const p = fixtures.claimed();
  const { project } = p;
  writeRelease(project, 'rel-1');
  commitAll(project, 'release rel-1');
  git(project, 'push', '-q', 'origin', 'main');
  advance(project, ID, stage);
  git(project, 'checkout', '-q', 'main');
  writeRelease(project, 'rel-2');
  commitAll(project, 'release rel-2');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'fetch', '-q', 'origin');
  setActive(project, 'rel-2');
  return p;
}
const atVerify = () => sharedSnapshot('refresh verify', () => buildAt('VERIFY'));
const atAcceptance = () => sharedSnapshot('refresh acceptance', () => buildAt('ACCEPTANCE'));
const atDone = () => sharedSnapshot('refresh done', () => buildAt('DONE'));

// The stale branch at REVIEW with an independent review of its head that raised one unadjudicated material finding.
function buildReviewed() {
  const p = buildStale();
  const { project } = p;
  const base = read(project, ['status', ID, '--json', '--no-fetch']).batchBaseline;
  const head = originHead(p);
  task(project, ['record', ID, 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings: [{ id: 'F1', severity: 'blocker', text: 'check the edge case' }] })], { as: 'claude:reviewer' });
  return { ...p, reviewed: head };
}
const reviewed = () => sharedSnapshot('refresh reviewed', buildReviewed);
const verifyReasons = (p) => read(p.project, ['status', ID, '--json']).gates.find((g) => g.into === 'VERIFY').reasons;
const notCovered = (head) => `task branch head ${head.slice(0, 12)} is not covered by a review or recheck`;

// The temporary worktrees this test process's refreshes create, named hb-refresh-<id>-<pid>-<hex>.
const refreshDirs = () => fs.readdirSync(os.tmpdir())
  .filter((name) => name.startsWith('hb-refresh-') && name.includes(`-${process.pid}-`))
  .map((name) => path.join(os.tmpdir(), name));
after(() => { for (const dir of refreshDirs()) removeFolder(dir); });

const branches = (p) => ({
  branch: git(p.project, 'branch', '--show-current'),
  head: git(p.project, 'rev-parse', 'HEAD'),
  status: git(p.project, 'status', '--porcelain'),
  worktrees: git(p.project, 'worktree', 'list', '--porcelain'),
  ledger: ledgerTip(p.remote),
});
const originHead = (p) => git(p.project, 'rev-parse', `origin/${BRANCH}`);
const releaseOn = (p, ref) => JSON.parse(git(p.project, 'show', `${ref}:${LEDGER}`)).release;

describe('hb task refresh', () => {
  test('merges the integration target into a stale task branch and pushes it without force, preserving the caller', () => {
    const p = stale();
    const { project } = p;
    fs.appendFileSync(path.join(project, 'app.txt'), 'uncommitted edit\n');
    const before = branches(p);
    const baseline = read(project, ['status', ID, '--json', '--no-fetch']).claim.baseline;
    const oldHead = originHead(p);

    const out = task(project, ['refresh', ID, '--json'], { as: 'codex:w1' });

    assert.equal(out.stage, 'REVIEW');
    assert.equal(out.outcome, 'pushed');
    assert.deepEqual(out.release, { from: 'rel-1', to: 'rel-2' });
    assert.equal(out.from, oldHead);
    const newHead = originHead(p);
    assert.notEqual(newHead, oldHead);
    assert.doesNotThrow(() => git(project, 'merge-base', '--is-ancestor', oldHead, newHead));
    assert.equal(out.to, newHead);
    assert.equal(releaseOn(p, `origin/${BRANCH}`), 'rel-2');
    assert.equal(git(project, 'show', `origin/${BRANCH}:work.txt`), 'task work');
    // DH-1189: a branch with its own commit plus the refreshed integration target still reaches REVIEW.
    assert.equal(stageOf(project, ID), 'REVIEW');

    // The caller's checkout, working tree, worktrees and ledger are exactly as they were.
    assert.deepEqual(branches(p), before);
    assert.equal(read(project, ['status', ID, '--json', '--no-fetch']).claim.baseline, baseline);
    assert.deepEqual(refreshDirs(), []);
  });

  test('fast-forwards a claimed branch with no work yet (IMPLEMENTING)', () => {
    const p = justClaimed();
    const oldHead = originHead(p);
    const out = task(p.project, ['refresh', ID, '--json'], { as: 'codex:w1' });

    assert.equal(out.stage, 'IMPLEMENTING');
    assert.equal(out.outcome, 'pushed');
    assert.deepEqual(out.release, { from: 'rel-1', to: 'rel-2' });
    assert.equal(originHead(p), out.to);
    assert.equal(releaseOn(p, `origin/${BRANCH}`), 'rel-2');
    assert.doesNotThrow(() => git(p.project, 'merge-base', '--is-ancestor', oldHead, out.to));
    // DH-1189: the refreshed branch holds only the integration commit, so it has no work of its own to review.
    const status = read(p.project, ['status', ID, '--json']);
    assert.equal(status.stage, 'IMPLEMENTING');
    assert.deepEqual(status.gates.find((g) => g.into === 'REVIEW').reasons, ['no commits after the batch baseline']);
  });

  test('uses the task integration branch rather than main', () => {
    const p = otherTarget();
    const mainHead = git(p.project, 'rev-parse', 'origin/main');
    const out = task(p.project, ['refresh', ID, '--json'], { as: 'codex:w1' });

    assert.equal(out.outcome, 'pushed');
    assert.equal(out.integration, 'release');
    assert.equal(releaseOn(p, `origin/${BRANCH}`), 'rel-2');
    assert.doesNotThrow(() => git(p.project, 'merge-base', '--is-ancestor', 'origin/release', `origin/${BRANCH}`));
    // main never held rel-2, so a refresh that used main would have refused; it is untouched either way.
    assert.equal(git(p.project, 'rev-parse', 'origin/main'), mainHead);
  });

  test('refuses with guidance when the target lacks the active release', () => {
    const p = staleTarget();
    const head = originHead(p);
    const err = task(p.project, ['refresh', ID], { as: 'codex:w1', fail: true });

    assert.match(err, /origin\/main names rel-1/);
    assert.match(err, /active release is rel-2/);
    assert.match(err, /nothing was merged/);
    assert.equal(originHead(p), head);
    assert.deepEqual(refreshDirs(), []);
  });

  test('reports a branch that already names the active release as a no-op', () => {
    const p = fresh();
    const head = originHead(p);
    const out = task(p.project, ['refresh', ID, '--json'], { as: 'codex:w1' });

    assert.equal(out.outcome, 'no-op');
    assert.equal(out.release, 'rel-2');
    assert.equal(out.head, head);
    assert.equal(originHead(p), head);
    assert.deepEqual(refreshDirs(), []);
  });

  test('refuses an actor who is neither the claimant, the coordinator nor the PO', () => {
    const p = stale();
    const before = branches(p);
    const head = originHead(p);
    const err = task(p.project, ['refresh', ID], { as: 'claude:other', fail: true });

    assert.match(err, /claude:other may not push hb\/task\/DH-1/);
    assert.match(err, /codex:w1/);
    assert.match(err, /claude:coord/);
    assert.match(err, /human:robert/);
    assert.match(err, /--no-push/);
    assert.equal(originHead(p), head);
    assert.deepEqual(branches(p), before);
    assert.deepEqual(refreshDirs(), []);
  });

  test('a conflict changes no branch and names the files and the manual route', () => {
    const p = conflict();
    const before = branches(p);
    const err = task(p.project, ['refresh', ID], { as: 'codex:w1', fail: true });

    assert.match(err, /conflicts in app\.txt/);
    assert.match(err, /nothing was pushed and hb\/task\/DH-1 is unchanged/);
    assert.match(err, /hb run hornbook-conflict --task DH-1 --as codex:w1\n[\s\S]*git worktree add --detach/);
    assert.match(err, /merge --no-edit origin\/main/);
    assert.match(err, /resolve the conflicting files/);
    assert.match(err, /push origin HEAD:refs\/heads\/hb\/task\/DH-1/);
    // Who may not push the branch and only looks gets the steps by hand alone.
    const looked = task(p.project, ['refresh', ID, '--no-push'], { as: 'claude:other', fail: true });
    assert.match(looked, /conflicts in app\.txt[\s\S]*git worktree add --detach/);
    assert.doesNotMatch(looked, /hornbook-conflict/);
    assert.deepEqual(branches(p), before);
    assert.deepEqual(refreshDirs(), []);
  });

  test('a target that cannot be fetched is reported and changes nothing', () => {
    const p = otherTarget();
    const head = originHead(p);
    // A ref file naming a commit the remote does not have: ls-remote lists it, the fetch refuses it.
    fs.writeFileSync(path.join(p.remote, 'refs/heads/release'), `${'1'.repeat(40)}\n`);
    const err = task(p.project, ['refresh', ID], { as: 'codex:w1', fail: true });

    assert.match(err, /cannot fetch release from origin/);
    assert.match(err, /nothing was merged/);
    assert.equal(originHead(p), head);
    assert.deepEqual(refreshDirs(), []);
  });

  test('a push failure leaves origin unchanged and keeps the merged worktree', () => {
    const p = stale();
    const head = originHead(p);
    const lock = path.join(p.remote, 'refs/heads', `${BRANCH}.lock`);
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, '');
    try {
      const err = task(p.project, ['refresh', ID], { as: 'codex:w1', fail: true });

      assert.match(err, /pushed nothing/);
      assert.match(err, /origin\/hb\/task\/DH-1 is unchanged/);
      assert.match(err, /push origin HEAD:refs\/heads\/hb\/task\/DH-1/);
      assert.equal(originHead(p), head);
      const kept = refreshDirs();
      assert.equal(kept.length, 1);
      assert.ok(err.includes(kept[0]));
      assert.equal(JSON.parse(fs.readFileSync(path.join(kept[0], LEDGER), 'utf8')).release, 'rel-2');
      // Remove it the way the message says to, so the fixture is not left with a registered worktree.
      git(p.project, 'worktree', 'remove', '--force', kept[0]);
      assert.deepEqual(refreshDirs(), []);
    } finally {
      fs.rmSync(lock, { force: true });
    }
  });

  test('missing release data is reported without a merge', () => {
    const noActive = stale();
    fs.rmSync(path.join(noActive.project, ACTIVE));
    const head = originHead(noActive);
    const missingActive = task(noActive.project, ['refresh', ID], { as: 'codex:w1', fail: true });
    assert.match(missingActive, /cannot read the active release/);
    assert.equal(originHead(noActive), head);

    const noLedger = noBranchLedger();
    const noLedgerHead = originHead(noLedger);
    const missingLedger = task(noLedger.project, ['refresh', ID], { as: 'codex:w1', fail: true });
    assert.match(missingLedger, /has no readable \.harness\/ledger\.json/);
    assert.equal(originHead(noLedger), noLedgerHead);
    assert.deepEqual(refreshDirs(), []);
  });

  test('--no-push keeps the merge, changes origin and prints the push command', () => {
    const p = stale();
    const head = originHead(p);
    const text = task(p.project, ['refresh', ID, '--no-push'], { as: 'codex:w1' });

    assert.match(text, /nothing was pushed/);
    assert.match(text, /git -C ".*" push origin HEAD:refs\/heads\/hb\/task\/DH-1/);
    assert.equal(originHead(p), head);
    const kept = refreshDirs();
    assert.equal(kept.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(kept[0], LEDGER), 'utf8')).release, 'rel-2');
    assert.equal(fs.readFileSync(path.join(kept[0], 'work.txt'), 'utf8').trim(), 'task work');
    git(p.project, 'worktree', 'remove', '--force', kept[0]);
    assert.deepEqual(refreshDirs(), []);
  });

  for (const [stage, build] of [['VERIFY', atVerify], ['ACCEPTANCE', atAcceptance], ['DONE', atDone]]) {
    test(`a task at ${stage} is unchanged and reported as integrating as it is`, () => {
      const p = build();
      const before = branches(p);
      const text = task(p.project, ['refresh', ID], { as: 'codex:w1' });

      assert.match(text, new RegExp(`${ID} is ${stage}; it integrates as it is`));
      assert.match(text, /nothing was merged; its branch is refreshed only at IMPLEMENTING or REVIEW/);
      assert.doesNotMatch(text, /back to REVIEW/);
      assert.deepEqual(branches(p), before);
      assert.deepEqual(refreshDirs(), []);
    });
  }

  test('a refresh merge that leaves the task patch unchanged keeps the review, also after integration (DH-1103)', () => {
    const p = reviewed();
    const { project } = p;
    const findingOnly = verifyReasons(p);
    assert.equal(findingOnly.length, 1);
    assert.match(findingOnly[0], /unadjudicated material findings/);
    const codeTarget = () => read(project, ['recheck-target', ID, '--subject', 'code', '--json']);
    const selected = codeTarget().findings;

    const out = task(project, ['refresh', ID, '--json'], { as: 'codex:w1' });
    assert.equal(out.outcome, 'pushed');
    const head = originHead(p);
    const s = read(project, ['status', ID, '--json']);
    assert.deepEqual(s.inputs.refreshMerges, [head]);
    assert.equal(s.reviewedHead, p.reviewed);
    const target = codeTarget();
    assert.equal(target.head, head);
    assert.equal(target.uncovered, false);
    assert.deepEqual(target.findings, selected);
    assert.deepEqual(verifyReasons(p), findingOnly);

    // origin's main moves past the merged release commit, then merges the reviewed head as an integration does.
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(project, 'other.txt'), 'unrelated\n');
    commitAll(project, 'unrelated work');
    git(project, 'merge', '-q', '--no-ff', '-m', 'integrate DH-1', p.reviewed);
    git(project, 'push', '-q', 'origin', 'main');
    git(project, 'fetch', '-q', 'origin');
    assert.deepEqual(verifyReasons(p), findingOnly);
  });

  test('a refresh merge that edits the task change still needs a review', () => {
    const p = reviewed();
    const { project } = p;
    git(project, 'checkout', '-q', '-B', 'resolve', `origin/${BRANCH}`);
    git(project, 'merge', '-q', '--no-commit', 'origin/main');
    fs.appendFileSync(path.join(project, 'work.txt'), 'resolved\n');
    commitAll(project, 'merge main');
    git(project, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
    git(project, 'checkout', '-q', 'main');
    const head = originHead(p);
    assert.equal(git(project, 'rev-list', '--parents', '-n', '1', head).split(' ').length, 3);
    const reasons = verifyReasons(p);
    assert.ok(reasons.includes(notCovered(head)), reasons.join('; '));
  });

  test('a plain commit after a refresh merge still needs a review', () => {
    const p = reviewed();
    task(p.project, ['refresh', ID], { as: 'codex:w1' });
    commitWork(p.project, 'more.txt');
    const reasons = verifyReasons(p);
    assert.ok(reasons.includes(notCovered(originHead(p))), reasons.join('; '));
  });

  test('an ineligible stage is reported without a merge', () => {
    const p = fixtures.ready();
    const text = task(p.project, ['refresh', ID], { as: 'codex:w1' });

    assert.match(text, /is READY; a task branch is refreshed only at IMPLEMENTING or REVIEW/);
    assert.match(text, /nothing was merged/);
    assert.deepEqual(refreshDirs(), []);
  });
});

describe('hb task refresh --drift', () => {
  test('merges a newer integration target into a branch on the active release and keeps the claim', () => {
    const p = drift();
    const { project } = p;
    const claim = () => read(project, ['status', ID, '--json', '--no-fetch']).claim;
    const { actor, baseline } = claim();
    const oldHead = originHead(p);

    const out = task(project, ['refresh', ID, '--drift', '--json'], { as: 'codex:w1' });

    assert.equal(out.outcome, 'pushed');
    assert.deepEqual(out.release, { from: 'rel-2', to: 'rel-2' });
    assert.equal(out.from, oldHead);
    assert.equal(originHead(p), out.to);
    assert.doesNotThrow(() => git(project, 'merge-base', '--is-ancestor', 'origin/main', `origin/${BRANCH}`));
    assert.equal(git(project, 'show', `origin/${BRANCH}:work.txt`), 'task work');
    assert.equal(claim().actor.id, actor.id);
    assert.equal(claim().baseline, baseline);
    assert.deepEqual(refreshDirs(), []);
  });

  test('a drift conflict changes no branch, names the files and leaves no worktree', () => {
    const p = driftConflict();
    const before = branches(p);
    const head = originHead(p);
    const err = task(p.project, ['refresh', ID, '--drift'], { as: 'codex:w1', fail: true });

    assert.match(err, /conflicts in app\.txt/);
    assert.match(err, /hb run hornbook-conflict --task DH-1 --as codex:w1\n[\s\S]*git worktree add --detach/);
    assert.match(err, /resolve the conflicting files/);
    assert.equal(originHead(p), head);
    assert.deepEqual(branches(p), before);
    assert.deepEqual(refreshDirs(), []);
  });

  test('a branch that already holds the target is a no-op', () => {
    const p = fresh();
    const head = originHead(p);
    const out = task(p.project, ['refresh', ID, '--drift', '--json'], { as: 'codex:w1' });

    assert.equal(out.outcome, 'no-op');
    assert.equal(originHead(p), head);
    assert.deepEqual(refreshDirs(), []);
  });

  test('without --drift a same-release branch behind its target is left alone and the text names --drift', () => {
    const p = drift();
    const head = originHead(p);
    const out = task(p.project, ['refresh', ID, '--json'], { as: 'codex:w1' });

    assert.equal(out.outcome, 'no-op');
    assert.equal(out.release, 'rel-2');
    assert.equal(originHead(p), head);
    assert.match(task(p.project, ['refresh', ID], { as: 'codex:w1' }), /--drift/);
    assert.equal(originHead(p), head);
  });

  test('a branch started on another task takes in nothing until that task has landed', () => {
    const p = fixtures.claimed();
    const { project } = p, second = 'DH-2', as = 'codex:w2';
    writeRelease(project, 'rel-1');
    commitAll(project, 'release rel-1');
    git(project, 'push', '-q', 'origin', 'main', `main:refs/heads/${BRANCH}`);
    advance(project, ID, 'VERIFY');
    git(project, 'checkout', '-q', 'main');
    task(project, ['new', 'Task 2'], { as: 'claude:coord' });
    refine(project, second, 'claude:coord', { dependencies: `[${ID}]` });
    makeReady(project, second);
    task(project, ['claim', second, '--on', ID], { as });
    const own = commitOnTaskBranch(project, second);
    git(project, 'checkout', '-q', 'main');
    writeRelease(project, 'rel-2');
    commitAll(project, 'release rel-2');
    git(project, 'push', '-q', 'origin', 'main');
    setActive(project, 'rel-2');
    const head = () => git(p.remote, 'rev-parse', `refs/heads/hb/task/${second}`);

    const [refused] = task(project, ['refresh', second], { as, fail: true }).split('\n');
    assert.match(refused, /DH-2 was started on DH-1, which is at VERIFY and has not landed; nothing was merged/);
    assert.equal(head(), own);

    advance(project, ID, 'ACCEPTANCE');
    git(project, 'fetch', '-q', 'origin');
    const out = task(project, ['refresh', second, '--json'], { as });
    assert.equal(out.outcome, 'pushed');
    assert.equal(git(project, 'merge-base', '--is-ancestor', 'origin/main', head()), '');
    // The change of the second task now begins at the merge base again.
    assert.equal(task(project, ['status', second, '--json']).startedOn.ownRange, false);
  });
});
