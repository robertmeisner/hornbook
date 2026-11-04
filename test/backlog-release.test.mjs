// DH-40: a release of finished work keeps the task's stage and evidence; an unfinished release still restarts it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, commitOnTaskBranch, fixtures, git, makeProject, makeReady, refine, run, sameInClone, setup, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const FUTURE = '2100-01-01T00:00:00.000Z';
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const allOk = (s) => s.gates.every((g) => g.ok);
const release = (p, id = 'DH-1') => run(p, ['release', id, '--reason', 'work is in the release'], { as: 'claude:coord' });
const typesAfter = (p, id, type) => {
  const h = task(p, ['history', '--task', id, '--json']).history;
  return h.slice(h.findLastIndex((r) => r.type === type) + 1).map((r) => r.type);
};

describe('finished releases', () => {
  test('a DONE task released by the coordinator stays DONE, unclaimed and unclaimable', () => {
    const { root, remote, project } = fixtures.at('DONE');
    const res = release(project);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /released DH-1; it stays DONE and its finished work is kept/);
    const s = status(project);
    assert.equal(s.stage, 'DONE');
    assert.ok(allOk(s), JSON.stringify(s.gates));
    assert.equal(s.claim, null);
    assert.equal(s.lease, null);
    assert.equal(s.released.actor.id, 'codex:w1');
    assert.deepEqual(task(project, ['who', '--json']).claims, []);
    for (const now of [[], ['--now', FUTURE]]) {
      const rules = task(project, ['groom', 'DH-1', '--json', ...now]).findings.map((f) => f.rule);
      assert.ok(!rules.includes('expired-lease') && !rules.includes('claim-without-activity'), rules.join());
    }
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /DH-1 is DONE; finished work needs no claim/);
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w2', fail: true }), /DONE/);
    assert.match(task(project, ['heartbeat', 'DH-1'], { as: 'codex:w1', fail: true }), /does not hold/);
    assert.match(release(project).stderr, /has no active claim/);
    const [a, b] = sameInClone(root, remote, project);
    assert.deepEqual(b, a);
  });

  test('after a finished release, a new commit moves the task to REVIEW only, and a deleted branch changes nothing', () => {
    const { root, remote, project } = fixtures.at('DONE');
    release(project);
    const baseline = status(project).batchBaseline;
    const head = commitOnTaskBranch(project, 'DH-1', 'src/dh-1/second.txt');
    let s = status(project);
    assert.equal(s.stage, 'REVIEW');
    assert.deepEqual(s.gates.filter((g) => g.ok).map((g) => g.into), ['READY', 'IMPLEMENTING', 'REVIEW']);
    assert.deepEqual(s.ignored, []);
    assert.deepEqual(s.gates.find((g) => g.into === 'VERIFY').reasons, [`task branch head ${head.slice(0, 12)} is not covered by a review or recheck`]);
    const t = tmp();
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r.json', { base: baseline, head, findings: [] })], { as: 'claude:reviewer' });
    // The old verify still counts: it is now stale, not missing.
    assert.match(status(project).gates.find((g) => g.into === 'ACCEPTANCE').reasons.join(), /verify must name the last reviewed task-branch head/);
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    git(project, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
    git(project, 'commit', '-qm', 'integrate DH-1 again');
    git(project, 'push', '-q', 'origin', 'main');
    const integrated = git(project, 'rev-parse', 'HEAD');
    // main holds only DH-1's changes, so the batch from its baseline is the compared range.
    task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: baseline, head: integrated }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
    task(project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: 'human:robert' });
    s = status(project);
    assert.equal(s.stage, 'DONE');
    assert.ok(allOk(s));
    assert.ok(!typesAfter(project, 'DH-1', 'release').includes('claim'));
    // With run receipts the head is known without the branch.
    const second = setup();
    makeReady(second.project, 'DH-1');
    task(second.project, ['claim', 'DH-1'], { as: 'codex:w1' });
    advance(second.project, 'DH-1', 'DONE');
    release(second.project);
    git(second.project, 'push', '-q', 'origin', '--delete', 'hb/task/DH-1');
    assert.equal(stageOf(second.project, 'DH-1'), 'DONE');
    const [a, b] = sameInClone(root, remote, project);
    assert.deepEqual(b, a);
  });
});
