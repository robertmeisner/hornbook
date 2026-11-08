// DH-40: a release of finished work keeps the task's stage and evidence; an unfinished release still restarts it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, commitOnTaskBranch, fixtures, git, run, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const FUTURE = '2100-01-01T00:00:00.000Z';
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const allOk = (s) => s.gates.every((g) => g.ok);
const release = (p, id = 'DH-1') => run(p, ['release', id, '--reason', 'work is in the release'], { as: 'claude:coord' });
const typesAfter = (p, id, type) => {
  const h = task(p, ['history', '--task', id, '--json']).history;
  return h.slice(h.findLastIndex((r) => r.type === type) + 1).map((r) => r.type);
};

describe('finished releases', () => {
  test('an integration recheck does not make a DONE release count as unfinished', () => {
    // (a) a reviewer's recheck of the integrated head with an open finding; (b) the implementer's recheck of it.
    for (const [actor, findings] of [['claude:reviewer', [{ id: 'I1', severity: 'should', text: 'tidy the merge' }]], ['codex:w1', []]]) {
      const { project } = fixtures.at('VERIFY');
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
      if (findings.length) {
        const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').at(-1).receipt;
        task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'I1', disposition: 'rejected' }] })], { as: 'claude:coord' });
      }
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
    const { project } = fixtures.at('VERIFY');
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

  test('a repaired branch finding permits a finished release using ledger evidence', () => {
    const { project } = fixtures.claimed();
    const t = tmp();
    const base = status(project).batchBaseline;
    const first = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r.json', { base, head: first, findings: [{ id: 'F', severity: 'should', text: 'repair' }] })], { as: 'claude:reviewer' });
    const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'F', disposition: 'accepted' }] })], { as: 'claude:coord' });
    assert.equal(stageOf(project, 'DH-1'), 'REVIEW');
    const head = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'F', result: 'resolved' }] })], { as: 'claude:reviewer' });
    assert.equal(stageOf(project, 'DH-1'), 'VERIFY');
    assert.equal(JSON.parse(run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' }).stdout).finished, true);
    assert.equal(stageOf(project, 'DH-1'), 'VERIFY');
  });

  test('accepted integration finding needs a newer recheck, verify and acceptance', () => {
    const { project } = fixtures.at('VERIFY');
    const t = tmp();
    const reviewedHead = git(project, 'rev-parse', 'origin/hb/task/DH-1');
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    const base = git(project, 'rev-parse', 'HEAD');
    git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
    git(project, 'push', '-q', 'origin', 'main');
    const oldHead = git(project, 'rev-parse', 'HEAD');
    const verify = (head) => task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated: head, integration: 'main', range: { base, head }, reviewedHead, checks: [] })], { as: 'claude:coord' });
    verify(oldHead);
    task(project, ['accept', 'DH-1', '--channel', 'chat'], { as: 'human:robert' });
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: oldHead, findings: [{ id: 'I1', severity: 'blocker', text: 'repair' }] })], { as: 'claude:reviewer' });
    const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').at(-1).receipt;
    assert.ok(task(project, ['findings', 'DH-1', '--subject', 'code', '--json']).findings.some((f) => f.receipt === source && f.finding === 'I1'));
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'I1', disposition: 'accepted' }] })], { as: 'claude:coord' });
    assert.match(JSON.stringify(status(project).gates), /accepted integration findings need independent repair evidence/);
    fs.writeFileSync(path.join(project, 'repair.txt'), 'repair\n');
    git(project, 'add', 'repair.txt');
    git(project, 'commit', '-qm', 'repair integration');
    git(project, 'push', '-q', 'origin', 'main');
    const repaired = git(project, 'rev-parse', 'HEAD');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'repair.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: source, finding: 'I1', result: 'resolved' }] })], { as: 'claude:reviewer' });
    assert.match(JSON.stringify(status(project).gates), /verify must follow repair evidence/);
    verify(repaired);
    assert.equal(stageOf(project, 'DH-1'), 'ACCEPTANCE');
    task(project, ['accept', 'DH-1', '--channel', 'chat'], { as: 'human:robert' });
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
    assert.equal(JSON.parse(run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' }).stdout).finished, true);
  });

  test('a task released at VERIFY reaches DONE without a new claim or PO decision', () => {
    const { project } = fixtures.at('VERIFY');
    const out = JSON.parse(run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' }).stdout);
    assert.deepEqual(Object.keys(out).sort(), ['finished', 'id', 'ledger', 'stage']);
    assert.equal(out.finished, true);
    assert.equal(out.stage, 'VERIFY');
    advance(project, 'DH-1', 'DONE');
    assert.ok(allOk(status(project)));
    assert.deepEqual(typesAfter(project, 'DH-1', 'release'), ['verify', 'owner-decision']);
  });
});
