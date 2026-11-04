// DH-40: a release of finished work keeps the task's stage and evidence; an unfinished release still restarts it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, commitOnTaskBranch, git, makeProject, makeReady, refine, run, sameInClone, setup, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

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
    const { root, remote, project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    advance(project, 'DH-1', 'DONE');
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

  test('a task delivered without workflow runs, released at DONE, stays DONE', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    advance(project, 'DH-1', 'DONE', { runs: false });
    assert.equal(JSON.parse(run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' }).stdout).finished, true);
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
  });

  test('an integration recheck does not make a DONE release count as unfinished', () => {
    // (a) a reviewer's recheck of the integrated head with an open finding; (b) the implementer's recheck of it.
    for (const [actor, findings] of [['claude:reviewer', [{ id: 'I1', severity: 'should', text: 'tidy the merge' }]], ['codex:w1', []]]) {
      const { project } = setup();
      makeReady(project, 'DH-1');
      task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
      advance(project, 'DH-1', 'VERIFY');
      const t = tmp();
      const reviewedHead = git(project, 'rev-parse', 'origin/hb/task/DH-1');
      git(project, 'checkout', '-q', 'main');
      git(project, 'pull', '-q', 'origin', 'main');
      fs.mkdirSync(path.join(project, 'other'), { recursive: true });
      fs.writeFileSync(path.join(project, 'other/main.txt'), 'main\n');
      git(project, 'add', '.');
      git(project, 'commit', '-qm', 'main moves on');
      const base = git(project, 'rev-parse', 'HEAD');
      git(project, 'merge', '-q', '--no-ff', '-m', 'integrate DH-1', 'origin/hb/task/DH-1');
      git(project, 'push', '-q', 'origin', 'main');
      const integrated = git(project, 'rev-parse', 'HEAD');
      task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: integrated, findings })], { as: actor });
      task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base, head: integrated }, reviewedHead, checks: [] })], { as: 'claude:coord' });
      task(project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: 'human:robert' });
      assert.equal(stageOf(project, 'DH-1'), 'DONE', actor);
      const res = run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(JSON.parse(res.stdout).finished, true, actor);
      const s = status(project);
      assert.equal(s.stage, 'DONE', actor);
      assert.ok(allOk(s), JSON.stringify(s.gates));
    }
  });

  test('a blocker on an abandoned integration attempt does not make a DONE release count as unfinished', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    advance(project, 'DH-1', 'VERIFY');
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    git(project, 'merge', '-q', '--no-ff', '-m', 'abandoned attempt', 'origin/hb/task/DH-1');
    const abandoned = git(project, 'rev-parse', 'HEAD');
    git(project, 'reset', '-q', '--hard', 'origin/main');
    const t = tmp();
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: abandoned, findings: [{ id: 'B1', severity: 'blocker', text: 'bad merge' }] })], { as: 'claude:reviewer' });
    advance(project, 'DH-1', 'DONE');
    const res = run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).finished, true);
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
  });

  test('a task released at VERIFY reaches DONE without a new claim or PO decision', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    advance(project, 'DH-1', 'VERIFY');
    const out = JSON.parse(run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' }).stdout);
    assert.deepEqual(Object.keys(out).sort(), ['finished', 'id', 'ledger', 'stage']);
    assert.equal(out.finished, true);
    assert.equal(out.stage, 'VERIFY');
    advance(project, 'DH-1', 'DONE');
    assert.ok(allOk(status(project)));
    assert.deepEqual(typesAfter(project, 'DH-1', 'release'), ['verify', 'owner-decision']);
  });

  test('after a finished release, a reject and a scope-change reopen the task as without it', () => {
    const { project } = setup(2);
    for (const id of ['DH-1', 'DH-2']) {
      makeReady(project, id);
      task(project, ['claim', id], { as: 'codex:w1' });
      advance(project, id, 'DONE');
    }
    assert.equal(release(project).status, 0);
    for (const id of ['DH-1', 'DH-2']) {
      const res = run(project, ['reject', id, '--to', 'IMPLEMENTING', '--reason', 'no', '--channel', 'chat: no', '--json'], { as: 'human:robert' });
      assert.equal(JSON.parse(res.stdout).stage, 'READY');
      assert.match(res.stderr, new RegExp(`note: ${id} moved from DONE to READY \\(owner reject\\)`));
    }
    for (const id of ['DH-1', 'DH-2']) {
      const res = run(project, ['scope-change', id, '--reason', 'wider', '--channel', 'chat'], { as: 'human:robert' });
      assert.match(res.stderr, new RegExp(`note: ${id} moved from READY to REFINING \\(scope-change\\)`));
      assert.equal(stageOf(project, id), 'REFINING');
    }
  });

  test('an unfinished release restarts the task; DH-20 shape: new baseline, DONE, then a finished release', () => {
    const { root, remote, project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    const first = status(project).batchBaseline;
    advance(project, 'DH-1', 'REVIEW');
    const res = release(project);
    assert.match(res.stdout, /released DH-1; it needs a new PO decision \(ready\) before it can be claimed again/);
    assert.match(res.stderr, /note: DH-1 moved from REVIEW to REFINING \(unfinished release\)/);
    git(project, 'push', '-q', 'origin', '--delete', 'hb/task/DH-1');
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(project, 'later.txt'), 'later\n');
    git(project, 'add', 'later.txt');
    git(project, 'commit', '-qm', 'later work on main');
    git(project, 'push', '-q', 'origin', 'main');
    task(project, ['ready', 'DH-1', '--channel', 'readmit'], { as: 'human:robert' });
    task(project, ['claim', 'DH-1'], { as: 'codex:w2' });
    assert.notEqual(status(project).batchBaseline, first);
    advance(project, 'DH-1', 'DONE');
    assert.match(release(project).stdout, /stays DONE/);
    const s = status(project);
    assert.equal(s.stage, 'DONE');
    assert.ok(allOk(s));
    const [a, b] = sameInClone(root, remote, project);
    assert.deepEqual(b, a);
  });

  test('migrated tasks: a released DONE task stays DONE without a claim; a released IMPLEMENTING one drops', () => {
    const { project } = makeProject();
    task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    const md = path.join(tmp(), 'backlog.md');
    fs.writeFileSync(md, '# Backlog\n\n## DH-1: Old work\n\n- **Outcome:** shipped.\n\n## DH-2: Current work\n\n- **Outcome:** in flight.\n');
    const base = git(project, 'rev-parse', 'HEAD');
    task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IMPLEMENTING', '--claim', `DH-1=claude:old,hb/task/DH-1,${base}`,
      '--claim', `DH-2=claude:old,hb/task/DH-2,${base}`, '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
    assert.equal(task(project, ['who', '--json']).claims.length, 2);
    assert.match(release(project, 'DH-1').stdout, /stays DONE/);
    assert.match(release(project, 'DH-2').stdout, /needs a new PO decision/);
    const s = status(project);
    assert.equal(s.stage, 'DONE');
    assert.equal(s.claim, null);
    assert.equal(s.released.actor.id, 'claude:old');
    assert.equal(stageOf(project, 'DH-2'), 'REFINING');
    assert.deepEqual(task(project, ['who', '--json']).claims, []);
  });

  test('after a finished release, a new commit moves the task to REVIEW only, and a deleted branch changes nothing', () => {
    const { root, remote, project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    advance(project, 'DH-1', 'DONE');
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
