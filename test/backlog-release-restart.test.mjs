// DH-40: a release of finished work keeps the task's stage and evidence; an unfinished release still restarts it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, fixtures, git, makeProject, run, sameInClone, sharedSnapshot, stageOf, task, tmp } from './backlog-helpers.mjs';

const FUTURE = '2100-01-01T00:00:00.000Z';
// A DONE task delivered without workflow runs, shared by every run like fixtures.at: the release below is what this
// file checks, not how the stage was reached.
const doneWithoutRuns = () => sharedSnapshot('release-restart done without runs', () => {
  const p = fixtures.claimed();
  advance(p.project, 'DH-1', 'DONE', { runs: false });
  return p;
});
// The migrated pair the release checks read, built once and shared like the other fixtures.
const migratedPair = () => sharedSnapshot('release-restart migrated pair', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const md = path.join(tmp(), 'backlog.md');
  fs.writeFileSync(md, '# Backlog\n\n## DH-1: Old work\n\n- **Outcome:** shipped.\n\n## DH-2: Current work\n\n- **Outcome:** in flight.\n');
  const base = git(p.project, 'rev-parse', 'HEAD');
  task(p.project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IMPLEMENTING', '--claim', `DH-1=claude:old,hb/task/DH-1,${base}`,
    '--claim', `DH-2=claude:old,hb/task/DH-2,${base}`, '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  return p;
});
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const allOk = (s) => s.gates.every((g) => g.ok);
const release = (p, id = 'DH-1') => run(p, ['release', id, '--reason', 'work is in the release'], { as: 'claude:coord' });
const typesAfter = (p, id, type) => {
  const h = task(p, ['history', '--task', id, '--json']).history;
  return h.slice(h.findLastIndex((r) => r.type === type) + 1).map((r) => r.type);
};

describe('finished releases', () => {
  test('a task delivered without workflow runs, released at DONE, stays DONE', () => {
    const { project } = doneWithoutRuns();
    assert.equal(JSON.parse(run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' }).stdout).finished, true);
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
  });

  test('an unfinished release restarts the task; DH-20 shape: new baseline, DONE, then a finished release', () => {
    // The shared REVIEW state holds the same claimed task and its run and review receipts.
    const { root, remote, project } = fixtures.at('REVIEW');
    const first = status(project).batchBaseline;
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
    const { project } = migratedPair();
    assert.deepEqual(task(project, ['who', '--json']).claims.map((c) => c.task), ['DH-2']);
    assert.ok(task(project, ['status', 'DH-1', '--json']).claim);
    assert.match(release(project, 'DH-1').stdout, /stays DONE/);
    assert.match(release(project, 'DH-2').stdout, /needs a new PO decision/);
    const s = status(project);
    assert.equal(s.stage, 'DONE');
    assert.equal(s.claim, null);
    assert.equal(s.released.actor.id, 'claude:old');
    assert.equal(stageOf(project, 'DH-2'), 'REFINING');
    assert.deepEqual(task(project, ['who', '--json']).claims, []);
  });
});
