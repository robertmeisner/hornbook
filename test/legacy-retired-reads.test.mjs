// DH-890: once legacyRetiredHead is recorded, a read of the legacy branch name resolves to the integration branch's tip
// while the frozen head is an ancestor of it, so finished work that named the old branch keeps its stage without its
// receipts being rewritten. A frozen head off the integration tip reads as nothing and the existing reachability refusal
// stands; without the retirement the legacy name is read from the legacy branch, as today. Local bare-Git fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runSync } from '../components/backlog/task.mjs';
import { commitOnTaskBranch, fixtures, git, makeReady, refine, snapshot, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const MAIN = 'main';
const LEGACY = 'hb/task/DH-2';
const OWNER = 'human:robert';
const COORD = 'claude:coord';
const REVIEWER = 'claude:reviewer';
const BUILDER = 'codex:builder';
const RELEASE = 'hornbook-1.2.0';
const ENV = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0' };

const json = (data) => writeJsonFile(tmp(), 'body.json', data);
const active = (project) => fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: RELEASE }));
const originHead = (project, branch) => git(project, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`).split(/\s/)[0];
const hasRef = (repo, ref) => {
  try { git(repo, 'rev-parse', '--verify', '-q', `${ref}^{commit}`); return true; } catch { return false; }
};
// A commit made in the bare remote on top of a branch, as a landing there would leave it.
const commitOn = (remote, branch, message) => {
  const commit = git(remote, '-c', 'user.name=other', '-c', 'user.email=other@example.com', 'commit-tree', `refs/heads/${branch}^{tree}`, '-p', `refs/heads/${branch}`, '-m', message);
  git(remote, 'update-ref', `refs/heads/${branch}`, commit);
  return commit;
};
const refusal = (status) => status.gates.filter((g) => !g.ok).flatMap((g) => g.reasons).join('\n');
const reachRefusal = () => new RegExp(`[0-9a-f]{40} is not reachable from ${LEGACY.replace(/[/]/g, '\\/')}`);
const receiptOf = (project, id, type) => {
  const file = task(project, ['history', '--task', id, '--json']).history.find((r) => r.type === type).receipt;
  return JSON.parse(git(project, 'show', `origin/hb/backlog:${file}`));
};

// Integrates a task branch into the legacy branch with a squash commit, as a landing there would.
function integrateOnLegacy(project, id, message) {
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', `work-${id}`, `origin/${LEGACY}`);
  const base = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--squash', `origin/hb/task/${id}`);
  git(project, 'commit', '-qm', message);
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/${LEGACY}`);
  return { base, head: git(project, 'rev-parse', 'HEAD') };
}

// A reviewed commit on the legacy branch for DH-3, delivered with hb task direct.
function directWork(project) {
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', 'work-direct', `origin/${LEGACY}`);
  const base = git(project, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(project, 'work-dh-3.txt'), 'direct\n');
  git(project, 'add', 'work-dh-3.txt');
  git(project, 'commit', '-qm', 'direct work for DH-3');
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/${LEGACY}`);
  return { base, head: git(project, 'rev-parse', 'HEAD') };
}

// Two DONE tasks that each name the legacy branch as their integration: DH-1 delivered by a verify receipt and DH-3 by
// a direct record. Built once and copied per case.
const delivered = () => snapshot('legacy delivered', () => {
  const p = fixtures.tasks(3);
  const { project } = p;
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/${LEGACY}`);
  task(project, ['set', 'legacyIntegration', LEGACY], { as: OWNER });
  for (const id of ['DH-1', 'DH-3']) refine(project, id, COORD, { baseline: MAIN, integration: LEGACY });

  // DH-1: a run and an approving review, then a verify receipt that integrates the work on the legacy branch.
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const batch = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  const head = commitOnTaskBranch(project, 'DH-1', 'src/dh-1/work.txt');
  task(project, ['record', 'DH-1', 'run', '--file', json({ run: 'run-dh-1', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  task(project, ['record', 'DH-1', 'review', '--file', json({ base: batch, head, findings: [] })], { as: REVIEWER });
  const verified = integrateOnLegacy(project, 'DH-1', 'integrate DH-1');
  task(project, ['record', 'DH-1', 'verify', '--file', json({ integrated: verified.head, integration: LEGACY, range: { base: verified.base, head: verified.head }, reviewedHead: head, checks: [{ name: 'tests', exitCode: 0 }] })], { as: COORD });
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: OWNER });

  // DH-3: a reviewed commit on the legacy branch, delivered with hb task direct.
  const work = directWork(project);
  task(project, ['record', 'DH-3', 'review', '--file', json({ base: work.base, head: work.head, verdict: 'approve', findings: [] })], { as: REVIEWER });
  const checks = json({ commit: work.head, checks: [{ name: 'tests', command: 'npm test', exitCode: 0 }] });
  const direct = runSync(['direct', 'DH-3', '--range', `${work.base}..${work.head}`, '--implementer', BUILDER, '--checks', checks, '--channel', 'chat: the owner asked for this delivery', '--as', OWNER],
    { project, cwd: project, env: ENV, live: [] });
  assert.equal(direct.status, 0, direct.stderr);
  task(project, ['accept', 'DH-3', '--channel', 'chat: accepted'], { as: OWNER });
  assert.equal(stageOf(project, 'DH-1'), 'DONE');
  assert.equal(stageOf(project, 'DH-3'), 'DONE');
  return p;
});

// The legacy and integration heads equal at the frozen head, so the retirement setting accepts it.
function caughtUp(project) {
  const frozen = originHead(project, LEGACY);
  git(project, 'push', '-q', 'origin', `${frozen}:refs/heads/${MAIN}`);
  git(project, 'fetch', '-q', 'origin', MAIN);
  return frozen;
}

function retire(project, frozen) {
  active(project);
  task(project, ['set', 'maxRunChars', '100'], { as: OWNER }); // the first ledger write on the release the retirement needs
  task(project, ['set', 'legacyRetiredHead', frozen, '--min-release', RELEASE], { as: OWNER });
}

test('a frozen head on the integration tip keeps verify- and direct-delivered legacy work at DONE after the legacy ref is gone', () => {
  const { project, remote } = delivered();
  const frozen = caughtUp(project);
  retire(project, frozen);
  assert.equal(originHead(project, MAIN), frozen);
  assert.equal(originHead(project, LEGACY), frozen);

  // The integration branch moves past the frozen head, and every copy of the legacy ref is deleted.
  const next = commitOn(remote, MAIN, 'a later landing');
  git(project, 'fetch', '-q', 'origin', MAIN);
  git(remote, 'update-ref', '-d', `refs/heads/${LEGACY}`);
  git(project, 'fetch', '-q', '--prune', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  git(project, 'fetch', '-q', '--prune', 'origin');
  assert.ok(!hasRef(remote, `refs/heads/${LEGACY}`), 'origin holds no legacy branch');
  assert.ok(!hasRef(project, `refs/remotes/origin/hb/task/DH-2`), 'the origin-tracking legacy ref is pruned');
  assert.ok(!hasRef(project, `refs/heads/${LEGACY}`), 'no local legacy branch');

  for (const id of ['DH-1', 'DH-3']) {
    const status = task(project, ['status', id, '--json']);
    assert.equal(status.stage, 'DONE', `${id} stays DONE: ${refusal(status)}`);
  }
  assert.equal(task(project, ['status', 'DH-1', '--json']).inputs.integration, next, 'the verify target is the mapped integration tip');
  assert.equal(receiptOf(project, 'DH-1', 'verify').integration, LEGACY, 'the verify receipt keeps the recorded branch name');
  assert.equal(receiptOf(project, 'DH-3', 'direct').integration, LEGACY, 'the direct receipt keeps the recorded branch name');
});

test('a frozen head off the integration tip reads as nothing while the legacy ref still exists', () => {
  const { project, remote } = delivered();
  const frozen = caughtUp(project);
  retire(project, frozen);
  // An integration tip on an unrelated history, so the frozen head is not its ancestor; the legacy ref stays.
  const unrelated = git(remote, '-c', 'user.name=other', '-c', 'user.email=other@example.com', 'commit-tree', `refs/heads/${MAIN}^{tree}`, '-m', 'unrelated history');
  git(remote, 'update-ref', `refs/heads/${MAIN}`, unrelated);
  git(project, 'fetch', '-q', 'origin', MAIN);
  git(project, 'fetch', '-q', 'origin', LEGACY);
  assert.ok(hasRef(project, 'refs/remotes/origin/hb/task/DH-2'), 'the legacy ref still exists');

  const verified = task(project, ['status', 'DH-1', '--json']);
  assert.equal(verified.stage, 'VERIFY', 'the verify-delivered task falls to the reachability refusal');
  assert.match(refusal(verified), reachRefusal());
  const direct = task(project, ['status', 'DH-3', '--json']);
  assert.notEqual(direct.stage, 'DONE', 'the direct-delivered task falls to the reachability refusal');
  assert.match(refusal(direct), reachRefusal());
});

test('an unreadable integration tip reads the legacy name as nothing', () => {
  const { project } = delivered();
  const frozen = caughtUp(project);
  retire(project, frozen);
  // No integration tip to check the frozen head against, in the origin-tracking refs or locally.
  git(project, 'checkout', '-q', '--detach');
  git(project, 'update-ref', '-d', `refs/heads/${MAIN}`);
  git(project, 'update-ref', '-d', `refs/remotes/origin/${MAIN}`);
  assert.ok(!hasRef(project, `refs/remotes/origin/${MAIN}`) && !hasRef(project, `refs/heads/${MAIN}`));

  for (const id of ['DH-1', 'DH-3']) {
    const status = task(project, ['status', id, '--json']);
    assert.notEqual(status.stage, 'DONE', `${id} falls to the reachability refusal`);
    assert.match(refusal(status), reachRefusal());
  }
});

test('without a recorded retirement the legacy name is read from the legacy branch, as today', () => {
  const { project, remote } = delivered();
  const frozen = originHead(project, LEGACY);
  git(project, 'push', '-q', 'origin', `${frozen}:refs/heads/${MAIN}`);
  commitOn(remote, MAIN, 'main moves on');
  git(project, 'fetch', '-q', 'origin', MAIN);
  assert.equal(stageOf(project, 'DH-1'), 'DONE', 'the legacy branch still holds the integrated work');
  assert.equal(stageOf(project, 'DH-3'), 'DONE');

  // The mapping is not used without the retirement: deleting the legacy ref leaves the name unreadable even though the
  // integration branch holds the same work.
  git(remote, 'update-ref', '-d', `refs/heads/${LEGACY}`);
  git(project, 'fetch', '-q', '--prune', 'origin');
  const status = task(project, ['status', 'DH-1', '--json']);
  assert.equal(status.stage, 'VERIFY');
  assert.match(refusal(status), reachRefusal());
  assert.match(refusal(task(project, ['status', 'DH-3', '--json'])), reachRefusal());
});
