import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { doctor } from '../src/doctor.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { clone, commitOnTaskBranch, fixtures, gate, git, link, makeProject, refine, run, task, tmp, viaProgram, writeJsonFile } from './backlog-helpers.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const WINDOW = { HB_FETCH_WINDOW: '30' };
const read = (project, args, opts = {}) => task(project, args, { ...opts, env: { ...WINDOW, ...(opts.env ?? {}) } });

describe('backlog flow', () => {
  test('status exposes the next gate and missing evidence', () => {
    const { project } = fixtures.tasks(1);
    const status = read(project, ['status', 'DH-1', '--json']);
    assert.equal(status.actionable.next_action.includes('READY'), true);
    assert.ok(status.actionable.blockers.length);
    assert.ok(status.actionable.blockers.some((b) => b.references.length === 0));
  });

  test('parent status follows child blockers and a pause cites its receipt', () => {
    const { project } = fixtures.tasks(2);
    link(project, 'DH-2', 'DH-1');
    task(project, ['pause', 'DH-2', '--reason', 'hold'], { as: 'claude:coord' });
    const child = read(project, ['status', 'DH-2', '--json']);
    assert.match(child.actionable.next_action, /PO, owner or delegated human.*resume/);
    assert.match(child.actionable.next_action, /hb task resume DH-2 --channel "<channel>" --as <actor>/);
    const pause = child.actionable.blockers.find((b) => /paused.*hold/.test(b.message));
    assert.match(pause.references[0].value, new RegExp(`^${child.ledger}:receipts/DH-2/`));
    // DH-1234: a list row names the recorded parent id, which the Tasks Links layout draws or names when it is missing.
    assert.deepEqual(read(project, ['list', '--json']).tasks.map((t) => [t.id, t.parent_task_id]), [['DH-1', null], ['DH-2', 'DH-1']]);
    const parent = read(project, ['status', 'DH-1', '--json']);
    assert.match(parent.actionable.next_action, /children DH-2/);
    assert.ok(parent.actionable.blockers.some((b) => /DH-2:.*paused/.test(b.message)));
    assert.deepEqual(parent.gates, []);
  });

  // A process: one full flow of real pushes goes through the program end to end.
  test('review, verify and owner acceptance take the task to DONE, and a reject returns to the named stage', () => viaProgram(() => {
    const { project } = fixtures.claimed();
    const t = tmp();
    const base = read(project, ['status', 'DH-1', '--json']).batchBaseline;
    let head = commitOnTaskBranch(project, 'DH-1');
    assert.equal(read(project, ['status', 'DH-1', '--json']).stage, 'REVIEW');
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r0.json', { base, head, findings: [] })], { as: 'codex:w1' });
    assert.match(gate(project, 'DH-1', 'VERIFY').reasons.join(), /review by an implementer/);
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r1.json', { base, head, findings: [{ id: 'R1', severity: 'blocker', text: 'fix' }] })], { as: 'claude:reviewer' });
    const review = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
    const blocked = read(project, ['status', 'DH-1', '--json']);
    const finding = blocked.actionable.blockers.find((b) => b.message.includes(`${review}#R1`));
    assert.deepEqual(finding.references, [{ kind: 'ledger', value: `${blocked.ledger}:${review}` }]);
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: review, finding: 'R1', disposition: 'accepted' }] })], { as: 'claude:coord' });
    head = commitOnTaskBranch(project, 'DH-1');
    assert.match(gate(project, 'DH-1', 'VERIFY').reasons.join(), /not covered by a review or recheck/);
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head, findings: [], coverage: [{ receipt: review, finding: 'R1', result: 'resolved' }] })], { as: 'claude:reviewer' });
    assert.equal(read(project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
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
    assert.equal(read(project, ['status', 'DH-1', '--json']).stage, 'ACCEPTANCE');
    // The receipt is written, and the accept fails because it leaves the task short of DONE (DH-1864).
    assert.match(task(project, ['accept', 'DH-1', '--channel', 'chat'], { as: 'claude:coord', fail: true }), /DH-1 is at ACCEPTANCE, not DONE: claude:coord is not the owner/);
    assert.match(gate(project, 'DH-1', 'DONE').reasons.join(), /is not the owner/);
    task(project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'not yet', '--channel', 'chat: no'], { as: 'human:robert' });
    const after = read(project, ['status', 'DH-1', '--json']);
    assert.equal(after.gates.find((g) => g.into === 'READY').ok, true, 'reject to IMPLEMENTING keeps READY');
    assert.equal(after.stage, 'READY', 'the claim is invalidated');
  }));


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


  test('verify uses the same number of git processes for one and six integration fences', () => {
    const { project } = fixtures.tasks(1);
    const count = (ref) => {
      const log = path.join(tmp(), 'git.log');
      const result = run(project, ['verify', '--ref', ref, '--json'], {
        nodeArgs: ['--import', new URL('./count-git.mjs', import.meta.url).href], env: { HB_TEST_GIT_LOG: log },
      });
      assert.equal(result.status, 0, result.stderr + result.stdout);
      return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
    };
    let base = git(project, 'rev-parse', 'origin/hb/backlog');
    const addFence = () => task(project, ['integration-fence', '--base', base, '--attempt', '0123456789abcdef', '--json']).fence;
    base = addFence();
    const one = count(base);
    for (let i = 1; i < 6; i++) base = addFence();
    assert.equal(count(base), one);
  });

  test('verify recognises only integration fence shapes and doctor accepts existing fences', () => {
    const { project } = fixtures.tasks(1);
    const base = git(project, 'rev-parse', 'origin/hb/backlog');
    const tree = git(project, 'rev-parse', `${base}^{tree}`);
    const fence = task(project, ['integration-fence', '--base', base, '--attempt', '0123456789abcdef', '--json']).fence;
    git(project, 'push', '-q', 'origin', `${fence}:refs/heads/hb/backlog`);
    assert.equal(task(project, ['verify', '--json']).ok, true);
    assert.equal(doctor(project).backlog.verify.ok, true);
    const env = { ...process.env, GIT_AUTHOR_NAME: 'Hornbook', GIT_AUTHOR_EMAIL: 'hornbook@localhost', GIT_COMMITTER_NAME: 'Hornbook', GIT_COMMITTER_EMAIL: 'hornbook@localhost' };
    const make = (args, extra = {}) => execFileSync('git', ['commit-tree', ...args], { cwd: project, encoding: 'utf8', env: { ...env, ...extra }, windowsHide: true }).trim();
    const subject = 'Integration fence 0123456789abcdef';
    const otherTree = git(project, 'rev-parse', 'HEAD^{tree}');
    const cases = [
      make([tree, '-p', fence, '-m', subject + 'x']),
      make([tree, '-p', fence, '-m', subject], { GIT_AUTHOR_NAME: 'Other' }),
      make([tree, '-p', fence, '-m', subject], { GIT_COMMITTER_EMAIL: 'other@localhost' }),
      make([tree, '-p', fence, '-p', base, '-m', subject]),
      make([otherTree, '-p', fence, '-m', subject]),
      make([tree, '-p', fence, '-m', subject + '\ncontinued']),
    ];
    for (const sha of cases) {
      const result = task(project, ['verify', '--ref', sha, '--json'], { anyExit: true });
      assert.ok(result.problems.some((p) => p.includes(sha.slice(0, 12)) && /not written by the task script/.test(p)), sha);
    }
    assert.ok(task(project, ['verify', '--ref', cases[3], '--json'], { anyExit: true }).problems.includes('ledger has merge commits'));
  });

  test('grooming is deterministic for one ledger commit and --now, and loads project rules', () => {
    const { project } = fixtures.tasks(2);
    const ruleDir = path.join(project, '.harness/rules/my-rules');
    fs.mkdirSync(ruleDir, { recursive: true });
    fs.writeFileSync(path.join(ruleDir, 'labels.mjs'), "export default { id: 'needs-label', check: (t) => (t.meta.labels?.length ? [] : ['no labels']) };\n");
    // DH-2349: one --now past staleDays (14) after the fixtures are made, so the case holds on any date.
    const now = new Date(Date.now() + 30 * 864e5).toISOString();
    const args = ['groom', '--json', '--now', now, '--no-fetch'];
    const a = task(project, args);
    const b = task(project, args);
    assert.deepEqual(a, b);
    for (const cmd of [['list'], ['status', 'DH-1'], ['who'], ['history']]) {
      assert.equal(JSON.stringify(task(project, [...cmd, '--json', '--now', now, '--no-fetch'])), JSON.stringify(task(project, [...cmd, '--json', '--now', now, '--no-fetch'])));
    }
    const rules = new Set(a.findings.map((f) => f.rule));
    assert.ok(rules.has('needs-label'));
    assert.ok(rules.has('stale'));
    fs.writeFileSync(path.join(ruleDir, 'dup.mjs'), "export default { id: 'stale', check: () => [] };\n");
    assert.match(task(project, ['groom', '--now', now], { fail: true }), /duplicate grooming rule stale/);
  });


  test('migrate imports a Markdown backlog once, keeping history and legacy stages', () => {
    const { project } = makeProject();
    task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    const md = path.join(tmp(), 'backlog.md');
    fs.writeFileSync(md, '# Backlog\n\n## DH-1: Old work\n\n- **Outcome:** it shipped.\n\n**R1.** reviewed.\n\n## DH-2: Current work\n\n- **Outcome:** in flight.\n');
    const base = git(project, 'rev-parse', 'HEAD');
    task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IMPLEMENTING', '--claim', `DH-2=claude:coord,hb/task/DH-2,${base}`, '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
    assert.equal(read(project, ['status', 'DH-1', '--json']).actionable.next_action, null);
    const list = read(project, ['list', '--json']).tasks;
    assert.deepEqual(list.map((t) => [t.id, t.stage]), [['DH-1', 'DONE'], ['DH-2', 'IMPLEMENTING']]);
    assert.match(read(project, ['show', 'DH-1', '--json']).sections.notes, /\*\*R1\.\*\* reviewed\./);
    assert.equal(read(project, ['who', '--json']).claims[0].actor.id, 'claude:coord');
    assert.match(task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IDEA'], { as: 'claude:coord', fail: true }), /migrate runs once/);
  });

});

test('malformed task refuses backlog reads and claims until repaired', () => {
  const { project } = fixtures.tasks(1);
  const wt = path.join(project, 'backlog');
  const file = path.join(wt, 'tasks', 'broken.md');
  fs.writeFileSync(file, '---\nid: DH-99\nbad line\n---\n');
  git(wt, 'add', 'tasks/broken.md');
  git(wt, 'commit', '-qm', 'broken task');
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  for (const args of [['list'], ['status', 'DH-1'], ['next'], ['claim', 'DH-1']]) {
    for (const json of [false, true]) {
      const result = run(project, [...args, ...(json ? ['--json'] : [])], { as: 'claude:coord', env: { HB_FETCH_WINDOW: '60' } });
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /tasks\/broken\.md:.*line 3: bad line/);
    }
  }
  const verify = task(project, ['verify', '--json'], { anyExit: true });
  assert.ok(verify.problems.some((p) => /tasks\/broken\.md:.*line 3: bad line/.test(p)));
  assert.equal(read(project, ['who', '--json']).claims.length, 0);
  fs.writeFileSync(file, "---\nid: DH-99\ntitle: repaired\nstatus: DONE\ndependencies: ['DH-1']\nreferences: ['DH-1', 'DH-404']\n---\n");
  git(wt, 'add', 'tasks/broken.md');
  git(wt, 'commit', '-qm', 'repair task');
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  const rows = read(project, ['list', '--json']).tasks.filter((t) => ['DH-1', 'DH-99'].includes(t.id));
  // DH-1234: each list row carries the task's recorded dependencies and references, empty when it records none.
  assert.deepEqual(rows.map((t) => [t.id, t.dependencies]), [['DH-1', []], ['DH-99', ['DH-1']]]);
  assert.deepEqual(rows.map((t) => [t.id, t.references]), [['DH-1', []], ['DH-99', ['DH-1', 'DH-404']]]);
});
