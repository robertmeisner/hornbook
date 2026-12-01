import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commitOnTaskBranch, fixtures, gate, git, importCommits, receiptFile, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const status = (p, id) => task(p, ['status', id, '--json']);

describe('backlog authority and pauses', () => {
  test('a differing integration can be covered by a recheck of the integrated head', () => {
    const { project } = fixtures.claimed();
    const t = tmp();
    const base = status(project, 'DH-1').batchBaseline;
    const head = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    const before = git(project, 'rev-parse', 'HEAD');
    git(project, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
    fs.writeFileSync(path.join(project, 'src/extra.txt'), 'fixup during integration\n');
    git(project, 'add', '-A');
    git(project, 'commit', '-qm', 'integrate with a fixup');
    git(project, 'push', '-q', 'origin', 'main');
    const integrated = git(project, 'rev-parse', 'HEAD');
    task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
    assert.match(gate(project, 'DH-1', 'ACCEPTANCE').reasons.join(), /differs from the reviewed one/);
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: integrated, findings: [{ id: 'I1', severity: 'blocker', text: 'fixup breaks x' }] })], { as: 'claude:reviewer' });
    assert.match(gate(project, 'DH-1', 'ACCEPTANCE').reasons.join(), /integration recheck/);
    const recheck = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').at(-1).receipt;
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: recheck, finding: 'I1', disposition: 'rejected', note: 'x is unaffected' }] })], { as: 'claude:coord' });
    assert.equal(status(project, 'DH-1').stage, 'ACCEPTANCE');
  });
});

describe('ledger integrity and multiple agents', () => {
  test('a hand-made duplicate claim loses to the first; verify reports modified receipts and skew', () => {
    const { project } = fixtures.claimed();
    const t = tmp();
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(t, 'late.json', { findings: [], at: '2020-01-01T00:00:00.000Z' })], { as: 'codex:rev' });
    const wt = path.join(project, 'backlog');
    git(wt, 'pull', '-q', '--ff-only', 'origin', 'hb/backlog');
    const claimFile = fs.readdirSync(path.join(wt, 'receipts/DH-1')).find((f) => f.includes('-claim-'));
    const copy = JSON.parse(fs.readFileSync(path.join(wt, 'receipts/DH-1', claimFile), 'utf8'));
    fs.writeFileSync(path.join(wt, 'receipts/DH-1', 'zz-claim-second.json'), JSON.stringify({ ...copy, actor: { ...copy.actor, id: 'codex:w2' } }));
    fs.appendFileSync(path.join(wt, 'receipts/DH-1', claimFile), ' ');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-qm', 'tamper');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    const s = status(project, 'DH-1');
    assert.equal(s.claim.actor.id, 'codex:w1');
    assert.equal(s.superseded.length, 1);
    const v = task(project, ['verify', '--json'], { anyExit: true });
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => /modified or deleted/.test(p)));
    assert.ok(v.warnings.some((w) => /more than 10 minutes/.test(w)));
  });

  test('a heartbeat from one clone is visible in another; an expired lease is reported but not freed', () => {
    const p = fixtures.claimed();
    const other = path.join(p.root, 'other');
    git(p.root, 'clone', '-q', p.remote, other);
    fs.cpSync(path.join(p.project, '.harness/bin'), path.join(other, '.harness/bin'), { recursive: true });
    task(p.project, ['heartbeat', 'DH-1'], { as: 'codex:w1' });
    const mine = task(p.project, ['history', '--task', 'DH-1', '--json']).history.at(-1);
    const seen = task(other, ['who', '--json']).claims[0];
    assert.equal(seen.lastActivity, mine.at);
    const later = task(other, ['who', '--json', '--now', '2099-01-01T00:00:00.000Z', '--no-fetch']).claims[0];
    assert.equal(later.expired, true);
    assert.match(task(other, ['claim', 'DH-1'], { as: 'codex:w2', fail: true }), /claimed by codex:w1/);
  });
});

describe('batch reviews', () => {
  test('findings of every independent batch review must be adjudicated', () => {
    // The two reviews and their adjudication are ledger states the gate reads, written in two fast-imports.
    const p = fixtures.claimed();
    const { project } = p;
    const base = status(project, 'DH-1').batchBaseline;
    const head = commitOnTaskBranch(project, 'DH-1');
    const [a, b] = [
      receiptFile('DH-1', 'review', 'claude:reviewer-a', 0, { base, head, findings: [{ id: 'A1', severity: 'blocker', text: 'a' }] }, 'reviewer'),
      receiptFile('DH-1', 'review', 'claude:reviewer-b', 1, { base, head, findings: [] }, 'reviewer'),
    ];
    const push = (files) => { importCommits(p.remote, 'refs/heads/hb/backlog', [{ files, message: 'batch review' }]); git(project, 'fetch', '-q', 'origin'); };
    push({ [a[0]]: a[1], [b[0]]: b[1] });
    assert.match(status(project, 'DH-1').gates.find((g) => g.into === 'VERIFY').reasons.join(), /unadjudicated material findings: .*#A1/);
    const [d] = [receiptFile('DH-1', 'adjudication', 'claude:coord', 2, { subject: 'code', dispositions: [{ receipt: a[0], finding: 'A1', disposition: 'rejected', note: 'not a defect' }] }, 'coordinator')];
    push({ [d[0]]: d[1] });
    assert.equal(status(project, 'DH-1').stage, 'VERIFY');
  });
});
