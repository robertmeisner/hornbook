import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clone, commitOnTaskBranch, fixtures, gate, git, makeProject, refine, task, tmp, viaProgram, writeJsonFile } from './backlog-helpers.mjs';

describe('backlog flow', () => {
  // A process: one full flow of real pushes goes through the program end to end.
  test('review, verify and owner acceptance take the task to DONE, and a reject returns to the named stage', () => viaProgram(() => {
    const { project } = fixtures.claimed();
    const t = tmp();
    const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
    let head = commitOnTaskBranch(project, 'DH-1');
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'REVIEW');
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r0.json', { base, head, findings: [] })], { as: 'codex:w1' });
    assert.match(gate(project, 'DH-1', 'VERIFY').reasons.join(), /review by an implementer/);
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r1.json', { base, head, findings: [{ id: 'R1', severity: 'should', text: 'fix' }] })], { as: 'claude:reviewer' });
    const review = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: review, finding: 'R1', disposition: 'accepted' }] })], { as: 'claude:coord' });
    assert.match(gate(project, 'DH-1', 'VERIFY').reasons.join(), /accepted findings need independent repair evidence/);
    const covered = (result) => ({ subject: 'code', head, findings: [], coverage: [{ receipt: review, finding: 'R1', result }] });
    assert.match(task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'same.json', covered('resolved'))], { as: 'claude:reviewer', fail: true }), /cannot prove newer descendant/);
    assert.match(task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'missing.json', { ...covered('resolved'), head: '0'.repeat(40) })], { as: 'claude:reviewer', fail: true }), /cannot prove newer descendant/);
    assert.match(task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'unknown.json', { ...covered('resolved'), coverage: [{ receipt: review, finding: 'other', result: 'resolved' }] })], { as: 'claude:reviewer', fail: true }), /unknown code finding/);
    head = commitOnTaskBranch(project, 'DH-1');
    assert.match(gate(project, 'DH-1', 'VERIFY').reasons.join(), /not covered by a review or recheck/);
    assert.match(task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'author.json', covered('resolved'))], { as: 'codex:w1', fail: true }), /independent/);
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'unresolved.json', covered('unresolved'))], { as: 'claude:reviewer' });
    assert.match(gate(project, 'DH-1', 'VERIFY').reasons.join(), /accepted findings need independent repair evidence/);
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head, findings: [], coverage: [{ receipt: review, finding: 'R1', result: 'resolved' }] })], { as: 'claude:reviewer' });
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
    // Integrate with unrelated main changes in between: patch-ids still match.
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(project, 'other.txt'), 'other\n');
    git(project, 'add', 'other.txt');
    git(project, 'commit', '-qm', 'unrelated');
    const before = git(project, 'rev-parse', 'HEAD');
    git(project, 'merge', '-q', '--squash', `origin/hb/task/DH-1`);
    git(project, 'commit', '-qm', 'integrate DH-1');
    git(project, 'push', '-q', 'origin', 'main');
    const integrated = git(project, 'rev-parse', 'HEAD');
    task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'ACCEPTANCE');
    task(project, ['accept', 'DH-1', '--channel', 'chat'], { as: 'claude:coord' });
    assert.match(gate(project, 'DH-1', 'DONE').reasons.join(), /is not the owner/);
    task(project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'not yet', '--channel', 'chat: no'], { as: 'human:robert' });
    const after = task(project, ['status', 'DH-1', '--json']);
    assert.equal(after.gates.find((g) => g.into === 'READY').ok, true, 'reject to IMPLEMENTING keeps READY');
    assert.equal(after.stage, 'READY', 'the claim is invalidated');
  }));


  test('a batch resolves multiple same-run coverage references to its actual review receipt', () => {
    const { project } = fixtures.claimed();
    const t = tmp();
    const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
    const first = commitOnTaskBranch(project, 'DH-1');
    const second = commitOnTaskBranch(project, 'DH-1');
    const actor = (node) => ({ kind: 'workflow-node', id: `archon:r1:${node}`, host: 'codex', session: 'r1', model: 'm' });
    const common = (node, head) => ({ task: 'DH-1', run: 'r1', node, head, actor: actor(node), role: 'reviewer' });
    const batch = { receipts: [
      { ...common('review-r1', first), type: 'review', base, findings: [{ id: 'A', severity: 'should', text: 'a' }, { id: 'B', severity: 'blocker', text: 'b' }] },
      { ...common('review-r2', second), type: 'recheck', subject: 'code', findings: [], coverage: ['A', 'B'].map((finding) => ({ receipt: 'run:r1:review-r1', finding, result: 'resolved' })) },
    ] };
    const file = writeJsonFile(t, 'batch.json', batch);
    task(project, ['record-batch', '--file', file], { as: 'claude:coord' });
    const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
    const source = history.find((r) => r.actor.id === 'archon:r1:review-r1').receipt;
    const target = history.find((r) => r.actor.id === 'archon:r1:review-r2').receipt;
    const receipt = JSON.parse(git(project, 'show', `origin/hb/backlog:${target}`));
    assert.deepEqual(receipt.coverage, ['A', 'B'].map((finding) => ({ receipt: source, finding, result: 'resolved', sourceHead: first, head: second, branch: true })));
    const count = history.length;
    task(project, ['record-batch', '--file', file], { as: 'claude:coord' });
    assert.equal(task(project, ['history', '--task', 'DH-1', '--json']).history.length, count);
    const dispositions = ['A', 'B'].map((finding) => ({ receipt: source, finding, disposition: 'accepted' }));
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions })], { as: 'claude:coord' });
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
  });

  test('verify fails on a rewritten ledger and on commits not made by the script', () => {
    const { project } = fixtures.tasks(1);
    assert.equal(task(project, ['verify', '--json']).ok, true);
    // Rewrite history: amend the tip with a hand-made commit and force-push.
    const wt = path.join(project, 'backlog');
    fs.writeFileSync(path.join(wt, 'tasks', 'extra.md'), '---\nid: DH-1\ntitle: dup\nstatus: IDEA\n---\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-qm', 'hand edit');
    git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    const v = task(project, ['verify', '--json'], { anyExit: true });
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => /not written by the task script/.test(p)));
    assert.ok(v.problems.some((p) => /duplicate id DH-1/.test(p)));
    git(wt, 'reset', '-q', '--hard', 'HEAD~2');
    git(wt, 'push', '-q', '-f', 'origin', 'HEAD:refs/heads/hb/backlog');
    assert.ok(task(project, ['verify', '--json'], { anyExit: true }).problems.some((p) => /force-pushed/.test(p)));
  });


  test('grooming is deterministic for one ledger commit and --now, and loads project rules', () => {
    const { project } = fixtures.tasks(2);
    const ruleDir = path.join(project, '.harness/rules/my-rules');
    fs.mkdirSync(ruleDir, { recursive: true });
    fs.writeFileSync(path.join(ruleDir, 'labels.mjs'), "export default { id: 'needs-label', check: (t) => (t.meta.labels?.length ? [] : ['no labels']) };\n");
    const args = ['groom', '--json', '--now', '2027-01-01T00:00:00.000Z', '--no-fetch'];
    const a = task(project, args);
    const b = task(project, args);
    assert.deepEqual(a, b);
    for (const cmd of [['list'], ['status', 'DH-1'], ['who'], ['history']]) {
      assert.equal(JSON.stringify(task(project, [...cmd, '--json', '--now', '2027-01-01T00:00:00.000Z', '--no-fetch'])), JSON.stringify(task(project, [...cmd, '--json', '--now', '2027-01-01T00:00:00.000Z', '--no-fetch'])));
    }
    const rules = new Set(a.findings.map((f) => f.rule));
    assert.ok(rules.has('needs-label'));
    assert.ok(rules.has('stale'));
    fs.writeFileSync(path.join(ruleDir, 'dup.mjs'), "export default { id: 'stale', check: () => [] };\n");
    assert.match(task(project, ['groom'], { fail: true }), /duplicate grooming rule stale/);
  });


  test('migrate imports a Markdown backlog once, keeping history and legacy stages', () => {
    const { project } = makeProject();
    task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    const md = path.join(tmp(), 'backlog.md');
    fs.writeFileSync(md, '# Backlog\n\n## DH-1: Old work\n\n- **Outcome:** it shipped.\n\n**R1.** reviewed.\n\n## DH-2: Current work\n\n- **Outcome:** in flight.\n');
    const base = git(project, 'rev-parse', 'HEAD');
    task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IMPLEMENTING', '--claim', `DH-2=claude:coord,hb/task/DH-2,${base}`, '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
    const list = task(project, ['list', '--json']).tasks;
    assert.deepEqual(list.map((t) => [t.id, t.stage]), [['DH-1', 'DONE'], ['DH-2', 'IMPLEMENTING']]);
    assert.match(task(project, ['show', 'DH-1', '--json']).sections.notes, /\*\*R1\.\*\* reviewed\./);
    assert.equal(task(project, ['who', '--json']).claims[0].actor.id, 'claude:coord');
    assert.match(task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IDEA'], { as: 'claude:coord', fail: true }), /migrate runs once/);
  });

});
