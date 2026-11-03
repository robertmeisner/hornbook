import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commitOnTaskBranch, gate, git, makeReady, refine, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const status = (p, id) => task(p, ['status', id, '--json']);

describe('backlog authority and pauses', () => {
  test('only the role holder may reject, change scope, resume or delegate; pause ignores what follows', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'no', '--channel', 'x'], { as: 'codex:w1' });
    task(project, ['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'x'], { as: 'codex:w1' });
    let s = status(project, 'DH-1');
    assert.equal(s.stage, 'READY');
    assert.equal(s.ignored.length, 2);
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /paused/);
    task(project, ['resume', 'DH-1', '--channel', 'x'], { as: 'codex:w1' });
    task(project, ['resume', 'DH-1', '--channel', 'x'], { as: 'claude:coord' });
    task(project, ['resume', 'DH-1', '--channel', 'x'], { as: 'human:mallory' });
    assert.equal(status(project, 'DH-1').condition, 'PAUSED', 'an agent, the coordinator agent and an unrelated person cannot resume');
    task(project, ['resume', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert' });
    s = status(project, 'DH-1');
    assert.equal(s.condition, null);
    // A delegation counts only from the role holder, here the PO human:robert.
    task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'claude:x', '--channel', 'x'], { as: 'human:mallory' });
    task(project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: you may approve'], { as: 'human:robert' });
    task(project, ['new', 'Second'], { as: 'claude:coord' });
    refine(project, 'DH-2', 'claude:coord');
    const t = tmp();
    task(project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(t, 'g.json', { findings: [] })], { as: 'codex:rev', env: { HB_SESSION: 'r' } });
    task(project, ['ready', 'DH-2', '--channel', 'deputy approval'], { as: 'claude:deputy' });
    assert.equal(status(project, 'DH-2').stage, 'READY', 'a ledger-wide delegation from the PO counts');
  });

  test('a paused task does not advance on receipts recorded while paused', () => {
    const { project } = setup();
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    makeReady(project, 'DH-1');
    const s = status(project, 'DH-1');
    assert.equal(s.stage, 'REFINING');
    assert.ok(s.ignored.some((x) => /paused/.test(x.reason)));
  });

  test('a regrill scope change drops the Grill too', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['scope-change', 'DH-1', '--reason', 'rethink', '--regrill', '--channel', 'x'], { as: 'human:robert' });
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no grill receipt/);
  });

  test('a differing integration can be covered by a recheck of the integrated head', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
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

  test('next skips tasks the caller holds; record-batch writes only run receipts bound to their nodes', () => {
    const { project } = setup(2);
    makeReady(project, 'DH-1');
    makeReady(project, 'DH-2');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w1' }).id, 'DH-2');
    const t = tmp();
    const forged = { receipts: [{ task: 'DH-1', type: 'owner-decision', outcome: 'reject', returnTo: 'REFINING', channel: 'x', actor: { kind: 'human', id: 'human:robert', host: 'human', model: 'none', session: 's' }, role: 'owner', run: 'r', node: 'n' }] };
    assert.match(task(project, ['record-batch', '--file', writeJsonFile(t, 'f.json', forged)], { as: 'codex:evil', fail: true }), /does not write owner-decision/);
    const fake = { receipts: [{ task: 'DH-1', type: 'grill', taskVersion: 'x', findings: [], actor: { kind: 'workflow-node', id: 'archon:other:grill', host: 'codex', model: 'm', session: 's' }, role: 'reviewer', run: 'r1', node: 'grill-r1' }] };
    assert.match(task(project, ['record-batch', '--file', writeJsonFile(t, 'g.json', fake)], { as: 'claude:coord', fail: true }), /must name actor archon:r1:grill-r1/);
  });

  test('writes are refused under HB_READONLY and when the script differs from the active release', () => {
    const { project } = setup();
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', env: { HB_READONLY: '1' }, fail: true }), /only read/);
    const origin = git(project, 'remote', 'get-url', 'origin');
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', env: { HB_READONLY: origin }, fail: true }), /only read/, "the run's own ledger is read-only");
    task(project, ['new', 'Other ledger'], { as: 'claude:coord', env: { HB_READONLY: 'C:/somewhere/else.git' } });
    assert.ok(task(project, ['list', '--json'], { env: { HB_READONLY: '1' } }).tasks.length);
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ files: { '.harness/bin/task.mjs': '0'.repeat(64) } }));
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', fail: true }), /differs from the active release/);
  });

  test('save follows a renamed task file', () => {
    const { project } = setup();
    const dir = path.join(project, 'backlog/tasks');
    const old = fs.readdirSync(dir).find((f) => f.startsWith('dh-1'));
    fs.renameSync(path.join(dir, old), path.join(dir, 'dh-1 - Renamed.md'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    const files = git(project, 'ls-tree', '--name-only', 'origin/hb/backlog', 'tasks/').split('\n');
    assert.ok(files.includes('tasks/dh-1 - Renamed.md'));
    assert.ok(!files.includes(`tasks/${old}`));
  });
});

describe('ledger integrity and multiple agents', () => {
  test('a hand-made duplicate claim loses to the first; verify reports modified receipts and skew', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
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

  test('a push refused by the remote is reported as refused, not as contention', () => {
    const p = setup();
    const hook = path.join(p.remote, 'hooks/pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\necho "denied by policy" >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    const err = task(p.project, ['new', 'x'], { as: 'claude:coord', fail: true });
    assert.doesNotMatch(err, /contention/);
    assert.match(err, /push failed|denied|rejected/);
  });

  test('two worktrees of one clone race for a task: exactly one wins and the other is told who holds it', async () => {
    const p = setup();
    makeReady(p.project, 'DH-1');
    const second = path.join(p.root, 'wt2');
    git(p.project, 'worktree', 'add', '-q', '--detach', second, 'origin/main');
    fs.cpSync(path.join(p.project, '.harness/bin'), path.join(second, '.harness/bin'), { recursive: true });
    const run = (dir, as) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(dir, '.harness/bin/task.mjs'), 'claim', 'DH-1', '--as', as], { cwd: dir, env: { ...process.env, HB_ACTOR: '' } });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ as, code, err }));
    });
    const results = await Promise.all([run(p.project, 'codex:a'), run(second, 'codex:b')]);
    const winners = results.filter((r) => r.code === 0);
    assert.equal(winners.length, 1, JSON.stringify(results));
    assert.match(results.find((r) => r.code !== 0).err, new RegExp(`claimed by ${winners[0].as}`));
  });

  test('a heartbeat from one clone is visible in another; an expired lease is reported but not freed', () => {
    const p = setup();
    makeReady(p.project, 'DH-1');
    task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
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
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    const t = tmp();
    const base = status(project, 'DH-1').batchBaseline;
    const head = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'a.json', { base, head, findings: [{ id: 'A1', severity: 'should', text: 'a' }] })], { as: 'claude:reviewer-a' });
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'b.json', { base, head, findings: [] })], { as: 'claude:reviewer-b' });
    assert.match(gate(project, 'DH-1', 'VERIFY').reasons.join(), /unadjudicated material findings: .*#A1/);
    const a = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'review').receipt;
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'd.json', { subject: 'code', dispositions: [{ receipt: a, finding: 'A1', disposition: 'rejected', note: 'not a defect' }] })], { as: 'claude:coord' });
    assert.equal(status(project, 'DH-1').stage, 'VERIFY');
  });
});
