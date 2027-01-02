// The next step a command prints, by task stage and the role of the actor who ran it (lib/next-step.mjs), and the
// commands that print it: the start screen and the writes of hb task.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ADMISSION, APART, COMBINE, DEFAULT, NAMES, OWNER_QUESTION, RECORDING, nextStep } from '../components/backlog/lib/next-step.mjs';
import { NO_START, OLDER_RELEASE, POINTER_LINES, brief, briefText } from '../src/brief.mjs';
import { treeHash } from '../src/util.mjs';
import { flowOf, flowText } from '../src/report.mjs';
import { actorOf } from '../src/run-proposal.mjs';
import { conflictDelivery } from '../src/verdict-recording.mjs';
import { advance, fixtures, git, ledgerTip, makeProject, makeReady, refine, run, setup, snapshot, stageOf, task, taskPath, writeJsonFile } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { noHbPath } from './path-tools.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
test('recorded exact interpretation and done decisions reach claimant next-step through the real ledger', () => {
  const { project, root } = setup(1);
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const shown = task(project, ['show', 'DH-1', '--json']);
  const claimed = task(project, ['status', 'DH-1', '--json']).claim;
  const runId = '00000000-0000-4000-8000-000000000827';
  const artifacts = path.join(root, 'stopped');
  fs.mkdirSync(artifacts);
  const branch = git(project, 'branch', '--show-current');
  const proof = { task: 'DH-1', version: shown.version, actor: 'codex:w1', claimReceipt: claimed.receipt, claimBaseline: claimed.baseline, baseline: claimed.baseline, branch, release: 'test' };
  const provenance = { ...proof, run: runId, workflow: 'hornbook-task', criteriaSnapshot: { id: 'DH-1', version: shown.version.slice(0, 12) } };
  const items = ['coordinator: interpret the current criterion', 'coordinator: finish the reserved action'];
  for (const [file, value] of Object.entries({
    'provenance.json': provenance, 'task-context.json': { id: 'DH-1', version: shown.version },
    'run-record.json': { run: runId, status: 'failed', verdict: 'blocked', completedAt: '2026-11-14T00:00:00.000Z', provenance, workingPath: project },
    'implement-diagnostic.json': { blocked: true, coordinatorItems: items },
    'implement-stop.json': { coordinatorItems: items, remaining: items },
  })) writeJsonFile(artifacts, file, value);
  writeJsonFile(path.join(project, '.harness'), 'active.json', { release: 'test' });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), [
    { run: runId, workflow: 'hornbook-task', deliveryLaunch: proof }, { run: runId, workflow: 'hornbook-task', artifacts },
  ].map((row) => JSON.stringify(row)).join('\n'));
  task(project, ['interpret', 'DH-1', '--run', runId, '--question', items[0], '--criterion', '1', '--answer', 'Keep the approved behavior.', '--widen-scope', 'no'], { as: 'human:robert' });
  const unanswered = run(project, ['next-step', 'DH-1'], { as: 'codex:w1' }).stdout;
  assert.match(unanswered, /unanswered coordinator items/);
  assert.doesNotMatch(unanswered, /hb run hornbook-task|hb run --resume/);
  task(project, ['interpret', 'DH-1', '--run', runId, '--question', items[1], '--done', 'Completed in the named checkout.'], { as: 'human:robert' });
  const answered = run(project, ['next-step', 'DH-1'], { as: 'codex:w1' }).stdout;
  // A criterion interpretation is applied only by an implement step, so the claimant gets a fresh run, not a resume.
  assert.ok(answered.includes('hb run hornbook-task --task DH-1 --as codex:w1'), answered);
  assert.doesNotMatch(answered, /hb run --resume|hb deliver/);
  fs.unlinkSync(path.join(project, '.harness/runs.jsonl'));
  const missingJournal = run(project, ['next-step', 'DH-1'], { as: 'codex:w1' });
  assert.equal(missingJournal.status, 0, missingJournal.stderr);
  assert.match(missingJournal.stdout, /run journal.*unavailable/i);
  assert.ok(missingJournal.stdout.includes(runId), missingJournal.stdout);
  assert.doesNotMatch(missingJournal.stdout, /hb run hornbook-task|hb deliver|hb run --resume/);
  assert.match(missingJournal.stdout, /restore.*runs\.jsonl|inspect.*host/i);
});
// DH-2739: the claimant of a finished build whose review step could not run is sent back to that run, not to a new review.
test('next-step names the run, the review step that could not run with its error, and the resume', () => {
  const { project, root } = setup(1);
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const { version } = task(project, ['show', 'DH-1', '--json']);
  const { claim } = task(project, ['status', 'DH-1', '--json']);
  advance(project, 'DH-1', 'REVIEW');
  const runId = '00000000-0000-4000-8000-000000002739';
  const artifacts = path.join(root, 'unjudged'), worktree = path.join(root, 'run-worktree');
  fs.mkdirSync(artifacts);
  git(project, 'worktree', 'add', '-q', '-b', 'hb/run-2739', worktree, 'origin/hb/task/DH-1');
  const proof = { task: 'DH-1', version, actor: 'codex:w1', claimReceipt: claim.receipt, claimBaseline: claim.baseline, baseline: claim.baseline, branch: 'hb/run-2739', release: 'test' };
  const provenance = { ...proof, run: runId, workflow: 'hornbook-task', criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) } };
  writeJsonFile(artifacts, 'provenance.json', provenance);
  writeJsonFile(artifacts, 'implement-diagnostic.json', { ok: true, blocked: false, checks: 'passed', message: 'complete' });
  writeJsonFile(artifacts, 'run-record.json', { run: runId, status: 'failed', verdict: 'blocked', completedAt: '2026-11-14T00:00:00.000Z', provenance, workingPath: worktree,
    nodes: { verify: 'completed', 'review-r1': 'failed', 'final-gate': 'failed' }, nodeErrors: { 'review-r1': "Node 'review-r1' failed: provider reported unknown: not logged in" } });
  writeJsonFile(path.join(project, '.harness'), 'active.json', { release: 'test' });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), [
    { run: runId, workflow: 'hornbook-task', deliveryLaunch: proof }, { run: runId, workflow: 'hornbook-task', artifacts },
  ].map((row) => JSON.stringify(row)).join('\n'));
  const next = () => run(project, ['next-step', 'DH-1'], { as: 'codex:w1' }).stdout;
  const lines = next();
  assert.match(lines, new RegExp(`run ${runId}: .*review-r1 failed: provider reported unknown: not logged in`));
  assert.ok(lines.includes(`hb run --resume ${runId} --as codex:w1`), lines);
  // A commit after the run's last one makes the build another one, which needs the independent review again.
  git(project, 'commit', '-q', '--allow-empty', '-m', 'later work');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(project, 'fetch', '-q', 'origin');
  assert.doesNotMatch(next(), /--resume/);
});

// DH-3149: DH-1 at VERIFY, whose passed hornbook-conflict run delivered a clean merge of main that its review still covers.
// `record(actor)` records that run as hb does; `failing()` leaves the check that still fails on the merge in its artifacts.
const REPAIR = '00000000-0000-4000-8000-000000003149';
function repairedMerge() {
  const { project, root } = fixtures.at('VERIFY');
  git(project, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(project, 'other.txt'), 'later work\n');
  git(project, 'add', '-A', 'other.txt');
  git(project, 'commit', '-qm', 'later work on main');
  git(project, 'push', '-q', 'origin', 'main');
  const branch = 'hb/hornbook-conflict-3149', artifacts = path.join(root, 'repair');
  git(project, 'checkout', '-q', '-b', branch, 'origin/hb/task/DH-1');
  git(project, 'merge', '-q', '--no-ff', '-m', 'Merge main into the task branch', 'origin/main');
  const merge = git(project, 'rev-parse', 'HEAD');
  git(project, 'checkout', '-q', 'main');
  fs.mkdirSync(artifacts);
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: REPAIR, workflow: 'hornbook-conflict', deliveryLaunch: { task: 'DH-1', branch } })}\n`);
  const read = (args, as) => run(project, args, { as, env: { HB_FETCH_WINDOW: '0' } }).stdout;
  return {
    project, merge,
    failing: (found = { check: { name: 'changed' }, tests: ['test/a.test.mjs', 'test/b.test.mjs'] }) => fs.writeFileSync(path.join(artifacts, 'conflict-build.json'), typeof found === 'string' ? found : JSON.stringify(found)),
    record: (actor = 'claude:coord') => conflictDelivery(project, { run: REPAIR, verdict: 'passed', artifacts, provenance: { task: 'DH-1', branch } }, 'DH-1', actor),
    next: (as) => read(['next-step', 'DH-1'], as),
    line: () => read(['brief']).split('\n').find((l) => /^ *DH-1 .*(verify|repair|review|claim|run): /.test(l)) ?? '',
  };
}

test('a repaired merge that still fails a check is built again before it can land, though its review covers it', () => {
  const r = repairedMerge();
  assert.equal(r.record().delivery.outcome, 'pushed');
  assert.match(r.next('claude:coord'), /^next: hb lane prep DH-1$/m);
  assert.match(r.line(), /verify: integrate into main/);
  r.failing();
  r.record();
  for (const as of ['codex:w1', 'claude:coord']) {
    const next = r.next(as);
    for (const part of ['changed', 'test/a.test.mjs', 'test/b.test.mjs', 'hb run hornbook-task --task DH-1 --as codex:w1']) assert.ok(next.includes(part), `${as}: ${part} missing: ${next}`);
    assert.doesNotMatch(next, /hb lane|land-yes/);
  }
  assert.match(r.line(), /repair: hb run hornbook-task --task DH-1 --as codex:w1/);
  assert.doesNotMatch(r.line(), /integrate|land/);
});

const repairOwed = (project) => JSON.parse(run(project, ['status', 'DH-1', '--json']).stdout).repairOwed;
const owedRecords = (project) => JSON.parse(run(project, ['history', '--task', 'DH-1', '--json']).stdout).history.filter((e) => e.type === 'repair-owed');

test('a repaired merge has one record, whoever records its run again, also when hb cannot read which check failed', () => {
  const r = repairedMerge();
  r.failing('{ not JSON');
  assert.equal(r.record().refused, undefined);
  const ledger = ledgerTip(r.project);
  assert.deepEqual([r.record().refused, r.record('codex:w1').refused, ledgerTip(r.project)], [undefined, undefined, ledger]);
  assert.equal(owedRecords(r.project).length, 1);
  const { head, check, tests } = repairOwed(r.project);
  assert.deepEqual({ head, check, tests }, { head: r.merge, check: null, tests: [] });
  assert.match(r.next('codex:w1'), /a check whose name hb could not read[\s\S]*hb run hornbook-task --task DH-1 --as codex:w1/);
});

// Pushes what `work` leaves on the run's branch to the task branch, as a refresh, a person or a later repair does.
function moveBranch(r, work) {
  git(r.project, 'checkout', '-q', 'hb/hornbook-conflict-3149');
  work();
  git(r.project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(r.project, 'checkout', '-q', 'main');
}
// origin's main gets one more commit of `file`, for the next merge into the task branch.
function mainGets(r, file) {
  fs.mkdirSync(path.dirname(path.join(r.project, file)), { recursive: true });
  fs.writeFileSync(path.join(r.project, file), 'main again\n');
  git(r.project, 'add', '-A', file);
  git(r.project, 'commit', '-qm', `main changes ${file}`);
  git(r.project, 'push', '-q', 'origin', 'main');
}
const recordBuild = (r, fields = {}) => task(r.project, ['record', 'DH-1', 'run', '--file',
  writeJsonFile(path.dirname(r.project), 'build.json', { run: 'build-3149', head: r.merge, verdict: 'passed', claimant: 'codex:w1', role: 'implementer', ...fields })], { as: 'codex:w1' });
// A build whose delivery hb refused: its receipt names the commit it started from and no head or tree of its own.
const recordUndelivered = (r, fields = {}) => recordBuild(r, { head: null, tree: null, checkout_baseline: r.merge,
  delivery: { outcome: 'refused', reason: 'the claim could not be read' }, ...fields });
// One commit of a build on top of the task branch, delivered to it; answers the new head.
const buildCommits = (r, message = 'work of the build') => {
  moveBranch(r, () => git(r.project, 'commit', '-q', '--allow-empty', '-m', message));
  return git(r.project, 'rev-parse', 'origin/hb/task/DH-1');
};
// A build that ended blocked and its independent review, in one batch as hb records them (DH-3161).
const recordReviewed = (r, { run = 'build-3161', head = r.merge, findings = [], ...fields }) => {
  const common = { task: 'DH-1', run, head, tree: git(r.project, 'rev-parse', `${head}^{tree}`) };
  task(r.project, ['record-batch', '--file', writeJsonFile(path.dirname(r.project), 'batch.json', { message: 'Record a build', snapshots: [], receipts: [
    { ...common, type: 'run', node: 'run', actor: actorOf('claude:coord', run), role: 'coordinator', checkout_baseline: r.merge, verdict: 'blocked', claimant: 'codex:w1', implementers: [`archon:${run}:implement`], delivery: { outcome: head === r.merge ? 'unchanged' : 'pushed' }, ...fields },
    { ...common, type: 'review', node: 'review-r1', actor: actorOf(`archon:${run}:review-r1`, run), role: 'reviewer', base: task(r.project, ['status', 'DH-1', '--json']).batchBaseline, verdict: findings.length ? 'changes' : 'approve', findings },
  ] })], { as: 'claude:coord' });
};

for (const [name, change] of [
  ['a build passed on the same commit', (r) => recordBuild(r)],
  ['a build that contains it passed and was delivered', (r) => recordBuild(r, { head: buildCommits(r), checkout_baseline: r.merge, delivery: { outcome: 'pushed' } })],
  // DH-3161: other ends with delivered commits leave the new head to its review, as before.
  ...[['a person cancelled', 'interrupted'], ['an outage stopped', 'provider']].map(([who, stopCause]) => [`${who} a build that had delivered commits`, (r) => {
    const head = buildCommits(r);
    recordBuild(r, { head, checkout_baseline: r.merge, verdict: 'blocked', stopCause, delivery: { outcome: 'pushed' } });
    assert.deepEqual([repairOwed(r.project), stageOf(r.project, 'DH-1')], [undefined, 'REVIEW']);
    assert.match(r.line(), new RegExp(`review: task branch head ${head.slice(0, 12)} is not covered`));
    task(r.project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(path.dirname(r.project), 'recheck.json', { subject: 'code', head, findings: [] })], { as: 'claude:reviewer' });
    assert.equal(stageOf(r.project, 'DH-1'), 'VERIFY');
  }]),
  ['a commit by hand followed a build that a check stopped', (r) => {
    recordReviewed(r, { head: buildCommits(r), stopCause: 'checks' });
    assert.equal(repairOwed(r.project)?.head, r.merge);
    buildCommits(r, 'repaired by hand');
  }],
  ['the task branch moved on', (r) => moveBranch(r, () => git(r.project, 'commit', '-q', '--allow-empty', '-m', 'repaired by hand'))],
  ['a later merge of main had a conflict to resolve', (r) => {
    const file = git(r.project, 'diff', '--name-only', 'origin/main', r.merge).split('\n')[0];
    mainGets(r, file);
    moveBranch(r, () => {
      assert.throws(() => git(r.project, 'merge', '-q', '--no-edit', 'origin/main'), 'the task branch conflicts with main');
      fs.writeFileSync(path.join(r.project, file), 'both\n');
      git(r.project, 'commit', '-qam', 'Merge main, resolved by hand');
    });
  }],
]) test(`a repaired merge owes no build any more once ${name}`, () => {
  const r = repairedMerge();
  r.failing();
  r.record();
  assert.equal(repairOwed(r.project)?.head, r.merge);
  change(r);
  assert.equal(repairOwed(r.project), undefined);
  assert.doesNotMatch(r.next('claude:coord'), /still fails/);
});

test('a repaired merge still owes its build after a clean refresh of the task branch and after a build that was not delivered', () => {
  const owesBuild = (r, when) => {
    assert.match(r.next('claude:coord'), /still fails the check changed[\s\S]*hb run hornbook-task --task DH-1 --as codex:w1/, when);
    assert.deepEqual([stageOf(r.project, 'DH-1'), repairOwed(r.project).head], ['REVIEW', r.merge], when);
  };
  const r = repairedMerge();
  r.failing();
  r.record();
  for (const file of ['release-1.txt', 'release-2.txt']) {
    mainGets(r, file);
    moveBranch(r, () => git(r.project, 'merge', '-q', '--no-edit', 'origin/main'));
    owesBuild(r, `after the merge of ${file}`);
  }
  // DH-3161: a build recorded late whose commits lie before the merge says nothing about the merge.
  recordBuild(r, { run: 'build-early', head: git(r.project, 'rev-parse', `${r.merge}^1`), delivery: { outcome: 'unchanged' } });
  owesBuild(r, 'after a passed build without the merge');
  assert.doesNotMatch(r.next('codex:w1'), /build-early|hb run --check/);
  recordUndelivered(r, { run: 'build-early-2', checkout_baseline: git(r.project, 'rev-parse', `${r.merge}^1`) });
  owesBuild(r, 'after a passed build that started before the merge and was not delivered');
  assert.doesNotMatch(r.next('codex:w1'), /build-early|hb run --check/);
  recordUndelivered(r);
  assert.deepEqual([stageOf(r.project, 'DH-1'), repairOwed(r.project).head], ['REVIEW', r.merge], 'after a build whose delivery was refused');
  recordBuild(r, { delivery: { outcome: 'pushed' } });
  assert.equal(repairOwed(r.project), undefined, 'the same build, delivered');
});

// DH-3161: what the next step says after a build of the merge that did not settle it.
test('after a build that a check stopped, the merge still owes its build, and the next step tells the merge\'s failure as history and names the build', () => {
  const r = repairedMerge();
  r.failing();
  r.record();
  const head = buildCommits(r);
  recordReviewed(r, { head, stopCause: 'checks' });
  const owes = (when) => {
    assert.deepEqual([stageOf(r.project, 'DH-1'), repairOwed(r.project)?.head], ['REVIEW', r.merge], when);
    for (const said of [r.next('codex:w1'), r.next('claude:coord'), r.line()]) {
      assert.match(said, /the repaired merge [0-9a-f]{12} failed the check changed \(test files: test\/a\.test\.mjs, test\/b\.test\.mjs\), and build build-3161 ended blocked since; hb run --check build-3161 --as <you> shows why/, when);
      assert.match(said, /hb run hornbook-task --task DH-1 --as codex:w1/, when);
      assert.doesNotMatch(said, /still fails|integrate/, when);
    }
  };
  owes('after the build');
  mainGets(r, 'release-3.txt');
  moveBranch(r, () => git(r.project, 'merge', '-q', '--no-edit', 'origin/main'));
  owes('after a clean refresh');
});

test('after a passed build whose delivery was refused, that delivery is tried again before a new build, as long as the task branch has not moved', () => {
  const r = repairedMerge();
  r.failing();
  r.record();
  // A blocked one is told as history and settles nothing either, whatever stopped it.
  for (const stopCause of ['findings', 'checks']) {
    recordUndelivered(r, { run: `build-${stopCause}`, verdict: 'blocked', stopCause });
    assert.deepEqual([stageOf(r.project, 'DH-1'), repairOwed(r.project)?.head], ['REVIEW', r.merge], stopCause);
    assert.match(r.next('codex:w1'), new RegExp(`build build-${stopCause} ended blocked since`));
  }
  recordUndelivered(r);
  assert.match(r.next('codex:w1'), /build build-3149 passed since[\s\S]*^ *(?:next: )?hb run --check build-3149 --as codex:w1$[\s\S]*hb run hornbook-task --task DH-1 --as codex:w1/m);
  assert.match(r.line(), /^ *DH-1 REVIEW repair: .*hb run --check build-3149 .*hb run hornbook-task --task DH-1 --as codex:w1/);
  mainGets(r, 'release-4.txt');
  moveBranch(r, () => git(r.project, 'merge', '-q', '--no-edit', 'origin/main'));
  for (const said of [r.next('codex:w1'), r.line()]) {
    assert.match(said, /build build-3149 passed since/);
    assert.match(said, /hb run hornbook-task --task DH-1 --as codex:w1/);
    assert.doesNotMatch(said, /hb run --check/);
  }
});

test('a build of a repaired merge stopped by its own review only leaves its findings to decide what comes next, unless a check stopped a later build', () => {
  // The newest build decides: one that a check stopped before the findings were weighed leaves the build owed.
  for (const [disposition, later] of [['accepted'], ['rejected'], ['rejected', { run: 'build-later', verdict: 'blocked' }]]) {
    const r = repairedMerge();
    r.failing();
    r.record();
    recordReviewed(r, { stopCause: 'findings', findings: [{ id: 'F1', severity: 'blocker', text: 'a wrong bound' }] });
    const receipt = JSON.parse(run(r.project, ['history', '--task', 'DH-1', '--json']).stdout).history.filter((e) => e.type === 'review').at(-1).receipt;
    if (later) recordReviewed(r, { run: later.run, stopCause: 'checks' });
    task(r.project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(path.dirname(r.project), 'a.json', { subject: 'code', dispositions: [{ receipt, finding: 'F1', disposition, ...(disposition === 'rejected' && { reason: 'the bound is right' }) }] })], { as: 'claude:coord' });
    assert.deepEqual([repairOwed(r.project)?.build, stageOf(r.project, 'DH-1')], [later, disposition === 'accepted' || later ? 'REVIEW' : 'VERIFY'], disposition);
    if (disposition === 'accepted') assert.match(r.line(), /repair: hb run hornbook-task --task DH-1 --as codex:w1$/);
  }
});

test('a task released while its repaired merge owes a build keeps its review, and the next holder claims it for that build', () => {
  const r = repairedMerge();
  r.failing();
  r.record();
  const ok = (args, as) => { const done = run(r.project, args, { as }); assert.equal(done.status, 0, done.stderr); return done.stdout; };
  const reviews = () => JSON.parse(ok(['status', 'DH-1', '--json'])).reviewedHead;
  const reviewed = reviews();
  ok(['release', 'DH-1', '--reason', 'handed on'], 'codex:w1');
  assert.match(r.next('codex:w2'), /still fails the check changed \(test files: test\/a\.test\.mjs, test\/b\.test\.mjs\) and no claim; claim it[\s\S]*hb task claim DH-1 --as codex:w2/);
  assert.match(r.line(), /claim: hb task claim DH-1 --as <you> \(the repaired merge /);
  ok(['claim', 'DH-1'], 'codex:w2');
  assert.deepEqual([stageOf(r.project, 'DH-1'), reviews()], ['REVIEW', reviewed]);
  assert.match(r.next('codex:w2'), /hb run hornbook-task --task DH-1 --as codex:w2/);
});
const HB = path.join(REPO, 'bin/hb.mjs');
const V = 'a'.repeat(64), I = 'b'.repeat(40), R = 'receipts/APP-1/verify.json';
// lead (the task's own coordinator or PO field) follows the roles unless a row says otherwise, as for a delegate.
const view = (o) => ({
  id: 'APP-1', stage: 'READY', paused: false, children: [], actor: 'claude:coord', po: 'human:pat', owner: 'human:pat', coordinator: 'claude:coord',
  implementer: 'pool:agents', claimant: null, waits: null, openTask: false, openCode: false, onlyPo: false, goalFit: true, reviewNeed: 'no review of the current head',
  integration: 'main', version: V, verify: R, integrated: I, peers: [], nextReady: null, canResume: false,
  lead: (o.roles ?? []).some((r) => r === 'coordinator' || r === 'po'), ...o, roles: new Set(o.roles ?? []),
});
const ADJUDICATE = (subject) => [`hb run hornbook-adjudicate --task APP-1 --subject ${subject} --as claude:coord`, 'hb run --check <the run id it printed> --as claude:coord',
  'to confirm the proposal it prints, run that check again with --digest <the sha256 it prints>'];
const DELEGATE = (what) => `as a delegate you may not ${what}: it needs APP-1's own coordinator (claude:coord) or PO (human:pat)`;
// The product owner's second answer before implementation: close what the project will not do.
// A person's decision from the chat, recorded under the coordinator's own name with their words (DH-1116).
const WORDS = (person) => `--person ${person} --words "<their exact words>" --source "<where and when they said them>" --as claude:coord`;
const CLOSE = (as) => ['or, if the project will not do it, close it (kind declined, duplicate with --of <id>, obsolete or not-a-fit; hb task reopen brings it back):',
  `hb task close APP-1 --kind declined --reason "<one sentence>" --as ${as}`];

// stage, the actor's roles and what else differs, whether the actor acts, and the exact lines.
const TABLE = [
  ['answered stop, independent claimant', { stage: 'REVIEW', actor: 'codex:w1', claimant: 'codex:w1', roles: ['claimant'], continuation: { action: 'resume', run: 'stopped-run', reason: 'all coordinator items are answered' } }, true,
    ['run stopped-run: all coordinator items are answered', 'hb run --resume stopped-run --as codex:w1', 'hb run --wait stopped-run --as codex:w1']],
  ['unanswered stop, claimant', { stage: 'IMPLEMENTING', actor: 'codex:w1', claimant: 'codex:w1', roles: ['claimant'], continuation: { action: 'blocked', run: 'stopped-run', reason: 'coordinator: decide', nextAction: 'hb task show APP-1' } }, false,
    ['run stopped-run: coordinator: decide', 'hb task show APP-1']],
  ['REFINING, coordinator, no goal-fit line', { stage: 'REFINING', roles: ['coordinator'], goalFit: false }, true,
    ['hb task goal-fit APP-1 yes|partly|no "<the goals it serves and why>" --as claude:coord', 'hb run hornbook-groom --task APP-1 --as claude:coord', 'hb run --wait <the run id it printed> --as claude:coord', 'hb task status APP-1']],
  ['REFINING with open grill findings, coordinator', { stage: 'REFINING', openTask: true, roles: ['coordinator'] }, true, ADJUDICATE('task')],
  ['REFINING with open grill findings, PO', { stage: 'REFINING', openTask: true, actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 has open grill findings; its coordinator (claude:coord) weighs them', ...CLOSE('human:pat')]],
  ['REFINING, only the PO approval missing, PO', { stage: 'REFINING', onlyPo: true, actor: 'human:pat', roles: ['po', 'owner'] }, true,
    ['hb task ready APP-1 --channel "<your words and where you said them>" --as human:pat', ...CLOSE('human:pat')]],
  ['REFINING, only the PO approval missing, coordinator', { stage: 'REFINING', onlyPo: true, roles: ['coordinator'] }, true,
    ['ask human:pat in the chat whether APP-1 is approved READY, and record their answer under your own name:', `hb task ready APP-1 ${WORDS('human:pat')}`]],
  // A delegate or an appointed coordinator may not record a person's words (DH-1114, limit (a)): today's line.
  ['REFINING, only the PO approval missing, coordinator by delegation', { stage: 'REFINING', onlyPo: true, actor: 'claude:delegate', roles: ['coordinator'], lead: false }, false,
    ['APP-1 waits for its PO (human:pat): hb task ready APP-1 --channel "<the PO\'s words>" --as human:pat']],
  ['REFINING, only the PO approval missing, an agent PO', { stage: 'REFINING', onlyPo: true, po: 'claude:po', roles: ['coordinator'] }, false,
    ['APP-1 waits for its PO (claude:po): hb task ready APP-1 --channel "<the PO\'s words>" --as claude:po']],
  ['REFINING, no role', { stage: 'REFINING', actor: 'codex:w1', roles: ['implementer'] }, false,
    ['APP-1 is being refined by its coordinator (claude:coord); hb task status APP-1 names what READY lacks']],
  ['REFINING, PO who does not coordinate', { stage: 'REFINING', actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 is being refined by its coordinator (claude:coord); hb task status APP-1 names what READY lacks', ...CLOSE('human:pat')]],
  ['IDEA with no role set yet', { stage: 'IDEA', coordinator: '', po: '', owner: '', unroled: true, file: 'backlog/tasks/app-1 - Thing.md' }, false, [
    `no role is set on APP-1 yet. ${DEFAULT}`, 'the agent that sets the harness up records it for the tasks to come, under its own name:',
    'hb task role-default coordinator=claude:coord po=claude:coord implementer=pool:agents --as claude:coord',
    'and for APP-1 writes coordinator: claude:coord, po: claude:coord and implementer: pool:agents into backlog/tasks/app-1 - Thing.md, then saves it:',
    'hb task save APP-1 --as claude:coord', NAMES]],
  // Roles are recorded elsewhere on the ledger, or a person holds one here: no first setup, nobody writes itself in.
  ...[['a project that records roles', { po: '' }], ['a person as its PO', { po: 'human:pat', unroled: true }]].map(([what, o]) => [
    `IDEA with no coordinator in ${what}`, { stage: 'IDEA', coordinator: '', owner: '', file: 'backlog/tasks/app-1 - Thing.md', ...o }, false, [
      'APP-1 has no coordinator yet: its empty role fields take the project\'s roles (hb task who lists them), written into backlog/tasks/app-1 - Thing.md and saved by the coordinator the project names or by a person, under their own name (hb task save APP-1 --as <them>); never write a role for yourself that you do not hold']]),
  ['READY, coordinator who may build', { roles: ['coordinator', 'implementer'] }, true,
    ['hb task claim APP-1 --as claude:coord', `hb deliver APP-1 --as claude:coord ${ADMISSION}`]],
  ['READY, PO by delegation who may build', { actor: 'claude:po-delegate', roles: ['po', 'implementer'], lead: false }, true,
    ['hb task claim APP-1 --as claude:po-delegate', 'hb run hornbook-task --task APP-1 --as claude:po-delegate', 'hb run --wait <the run id it printed> --as claude:po-delegate', DELEGATE('drive it with hb deliver'), ...CLOSE('claude:po-delegate')]],
  ['READY, builder', { actor: 'codex:w1', roles: ['implementer'] }, true,
    ['hb task claim APP-1 --as codex:w1', 'hb run hornbook-task --task APP-1 --as codex:w1', 'hb run --wait <the run id it printed> --as codex:w1']],
  ['READY, PO who may not build', { actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 is READY for its implementer (pool:agents): hb task claim APP-1 --as <an implementer>', ...CLOSE('human:pat')]],
  ['READY, waiting on a dependency', { roles: ['coordinator', 'implementer'], waits: 'dependency APP-0 is REVIEW' }, false, ['APP-1 waits: dependency APP-0 is REVIEW']],
  ['IMPLEMENTING, coordinator holding the claim', { stage: 'IMPLEMENTING', claimant: 'claude:coord', roles: ['coordinator', 'claimant', 'implementer'] }, true,
    [`hb deliver APP-1 --as claude:coord ${ADMISSION}`]],
  ['IMPLEMENTING, builder holding the claim', { stage: 'IMPLEMENTING', actor: 'codex:w1', claimant: 'codex:w1', roles: ['claimant', 'implementer'] }, true,
    ['hb run hornbook-task --task APP-1 --as codex:w1', 'hb run --wait <the run id it printed> --as codex:w1']],
  ['IMPLEMENTING, another builder', { stage: 'IMPLEMENTING', actor: 'codex:w2', claimant: 'codex:w1', roles: ['implementer'] }, false, ['APP-1 is being built by codex:w1']],
  ['IMPLEMENTING after a release, builder', { stage: 'IMPLEMENTING', actor: 'codex:w2', roles: ['implementer'] }, true,
    ['APP-1 has no claim; claim it again, and its finished work is kept:', 'hb task claim APP-1 --as codex:w2', 'hb run hornbook-task --task APP-1 --as codex:w2', 'hb run --wait <the run id it printed> --as codex:w2']],
  ['REVIEW with open findings, coordinator', { stage: 'REVIEW', openCode: true, roles: ['coordinator'] }, true, ADJUDICATE('code')],
  ['REVIEW, the builder', { stage: 'REVIEW', actor: 'codex:w1', claimant: 'codex:w1', roles: ['claimant', 'implementer'] }, false,
    ['APP-1 needs an independent review (no review of the current head); a reviewer who did not build it records it, not you']],
  ['REVIEW, anyone else', { stage: 'REVIEW', actor: 'claude:rev', claimant: 'codex:w1', roles: ['implementer'] }, false,
    ['APP-1 needs an independent review (no review of the current head); a reviewer who did not build it reads git diff origin/main...origin/hb/task/APP-1 and records: hb task record APP-1 review --file <review.json> --as <reviewer>']],
  ['REVIEW, released with only a known defect to confirm, a builder', { stage: 'REVIEW', takeOver: true, actor: 'codex:w2', roles: ['implementer'] }, true,
    ['APP-1 was released with its work done and waits only for an independent check of a known defect; claim it to order that check:', 'hb task claim APP-1 --as codex:w2']],
  ['REVIEW, released with only a known defect to confirm, someone who may not build', { stage: 'REVIEW', takeOver: true, roles: ['coordinator'] }, false,
    ['APP-1 was released with its work done and waits only for an independent check of a known defect; its implementer (pool:agents) claims it to order that check: hb task claim APP-1 --as <an implementer>']],
  ['REVIEW, a repair is due, its claimant', { stage: 'REVIEW', repair: true, actor: 'codex:w1', claimant: 'codex:w1', roles: ['claimant', 'implementer'] }, true,
    ['hb run hornbook-task --task APP-1 --as codex:w1', 'hb run --wait <the run id it printed> --as codex:w1']],
  ['REVIEW, a repair is due, another actor holds the claim', { stage: 'REVIEW', repair: true, claimant: 'codex:w1', roles: ['coordinator', 'implementer'] }, false,
    ['APP-1 has accepted findings to repair; its claimant (codex:w1) repairs them: hb run hornbook-task --task APP-1 --as codex:w1']],
  ['REVIEW, a repair is due and nobody holds the claim, a builder', { stage: 'REVIEW', repair: true, actor: 'codex:w2', roles: ['implementer'] }, true,
    ['APP-1 has accepted findings to repair and no claim; claim it, then build the repair:', 'hb task claim APP-1 --as codex:w2', 'hb run hornbook-task --task APP-1 --as codex:w2', 'hb run --wait <the run id it printed> --as codex:w2']],
  ['REVIEW, a repair is due and nobody holds the claim, someone who may not build', { stage: 'REVIEW', repair: true, roles: ['coordinator'] }, false,
    ['APP-1 has accepted findings to repair and no claim; its implementer (pool:agents) claims it: hb task claim APP-1 --as <an implementer>']],
  ['REVIEW, private refs shown as literal data', { stage: 'REVIEW', actor: 'claude:rev', integration: 'release/stable$channel',
    route: { key: 'key', ref: (branch) => `refs/hb/workflow/key/${branch}` } }, false,
    ['APP-1 needs an independent review (no review of the current head); a reviewer who did not build it compares the Git refs "refs/hb/workflow/key/release/stable$channel" and "refs/hb/workflow/key/hb/task/APP-1" and records: hb task record APP-1 review --file <review.json> --as <reviewer>']],
  ['VERIFY with another VERIFY task, coordinator', { stage: 'VERIFY', roles: ['coordinator'], peers: ['APP-2'] }, true,
    ['hb lane prep APP-1 APP-2', 'hb lane check', 'hb lane land --as claude:coord']],
  ['VERIFY alone, coordinator without the claim (a pool builder held it)', { stage: 'VERIFY', roles: ['coordinator'], claimant: 'codex:w1' }, true,
    ['hb lane prep APP-1', 'hb lane check', 'hb lane land --as claude:coord']],
  ['VERIFY alone, coordinator holding the claim', { stage: 'VERIFY', roles: ['coordinator', 'claimant'], claimant: 'claude:coord' }, true, [`hb deliver APP-1 --as claude:coord ${ADMISSION}`]],
  ['VERIFY, coordinator by delegation', { stage: 'VERIFY', actor: 'claude:delegate', roles: ['coordinator'], lead: false }, false, [DELEGATE('integrate it')]],
  ['VERIFY, the builder', { stage: 'VERIFY', actor: 'codex:w1', roles: ['claimant'] }, false, ['APP-1 waits for its coordinator (claude:coord) to integrate it']],
  ['ACCEPTANCE, owner', { stage: 'ACCEPTANCE', actor: 'human:pat', roles: ['po', 'owner'] }, true, [
    'check the integrated result on main against the acceptance criteria (hb task show APP-1; hb acceptance APP-1 prints their test commands and any answers of the build review), then:',
    `hb task accept APP-1 --expect-version ${V} --expect-verify ${R} --expect-integrated ${I} --channel "<the decision and where it was said>" --as human:pat`,
    'or, to send it back instead:', 'hb task reject APP-1 --to <STAGE> --reason "<why>" --channel "<your words>" --as human:pat']],
  ['ACCEPTANCE, coordinator', { stage: 'ACCEPTANCE', roles: ['coordinator'] }, true, [
    'check the integrated result on main against the acceptance criteria (hb task show APP-1; hb acceptance APP-1 prints their test commands and any answers of the build review), then ask human:pat in the chat whether they accept it, and record their answer under your own name:',
    `hb task accept APP-1 --expect-version ${V} --expect-verify ${R} --expect-integrated ${I} ${WORDS('human:pat')}`,
    'or, if they send it back:', `hb task reject APP-1 --to <STAGE> --reason "<why>" ${WORDS('human:pat')}`]],
  ['ACCEPTANCE, coordinator by delegation', { stage: 'ACCEPTANCE', actor: 'claude:delegate', roles: ['coordinator'], lead: false }, false,
    [`APP-1 waits for its owner (human:pat): hb task accept APP-1 --expect-version ${V} --expect-verify ${R} --expect-integrated ${I} --channel "<the decision and where it was said>" --as human:pat`]],
  ['DONE with a task ready to build', { stage: 'DONE', nextReady: 'APP-5' }, false, ['APP-1 is done. To build APP-5, run hb task claim APP-5 --as claude:coord']],
  ['paused, PO', { stage: 'IMPLEMENTING', paused: true, actor: 'human:pat', roles: ['po', 'owner'], canResume: true }, true, ['hb task resume APP-1 --channel "<your words and where you said them>" --as human:pat']],
  ['paused, an agent PO delegate (its resume would not count)', { stage: 'IMPLEMENTING', paused: true, actor: 'claude:po-delegate', roles: ['po'], lead: false }, false,
    ['APP-1 is paused; only a person resumes it: its PO (human:pat), its owner (human:pat) or a human delegate of the PO']],
  ['paused, coordinator', { stage: 'IMPLEMENTING', paused: true, po: 'claude:coord', owner: 'claude:coord', handoverOwner: 'human:robert', roles: ['po', 'owner', 'coordinator'] }, false,
    [`APP-1 is paused; only a person resumes it: the human owner (human:robert) or a human delegate of the PO; when human:robert says in the chat to resume it, record it under your own name: hb task resume APP-1 ${WORDS('human:robert')}`]],
  ['paused, an agent PO with a human owner (DH-1720)', { stage: 'IMPLEMENTING', paused: true, po: 'claude:coord', owner: 'human:pat', roles: ['po', 'coordinator'] }, false,
    [`APP-1 is paused; only a person resumes it: its owner (human:pat) or a human delegate of the PO; when human:pat says in the chat to resume it, record it under your own name: hb task resume APP-1 ${WORDS('human:pat')}`]],
  ['paused, builder', { stage: 'IMPLEMENTING', paused: true, actor: 'codex:w1', roles: ['claimant'] }, false,
    ['APP-1 is paused; only a person resumes it: its PO (human:pat), its owner (human:pat) or a human delegate of the PO']],
  ['closed', { stage: 'CLOSED' }, false, ['APP-1 is closed; only its PO brings it back: hb task reopen APP-1 --channel "<the PO\'s words and where>" --as human:pat']],
  ['parent', { stage: 'REFINING', children: ['APP-2', 'APP-3'], roles: ['coordinator'] }, false, ['APP-1 is a parent: its stage follows its children APP-2, APP-3; work on them']],
  ['no actor named', { actor: null, roles: [] }, false, ['APP-1 is READY for its implementer (pool:agents): hb task claim APP-1 --as <an implementer>']],
];

for (const [label, o, mine, lines] of TABLE) {
  test(`next step: ${label}`, () => assert.deepEqual(nextStep(view(o)), { mine, lines }));
}

// An actor who holds the PO, owner, coordinator and implementer roles of the task (DH-896): the one hb deliver line,
// with the typed admission unless the ledger setting admission is auto. The existing rows above keep their lines.
const FOUR = ['po', 'owner', 'coordinator', 'implementer'];
const SOLO = { actor: 'human:pat', coordinator: 'human:pat', roles: FOUR };
const DELIVER = (admission = true, as = 'human:pat') => `hb deliver APP-1 --as ${as}${admission ? ` ${ADMISSION}` : ''}`;
const ADVICE = (n) => `${n} should finding(s) are advice and do not block READY: hb task findings APP-1`;
const SOLO_TABLE = [
  ['IDEA, no goal fit: the one line replaces the goal-fit and groom lines', { ...SOLO, stage: 'IDEA', goalFit: false }, true, [DELIVER(), ...CLOSE('human:pat')]],
  ['REFINING with more than the approval missing', { ...SOLO, stage: 'REFINING' }, true, [DELIVER(), ...CLOSE('human:pat')]],
  ['REFINING with open grill findings, and the advice line stays', { ...SOLO, stage: 'REFINING', openTask: true, advice: 2 }, true, [DELIVER(), ...CLOSE('human:pat'), ADVICE(2)]],
  ['REFINING, another actor holds the claim: the weighing lines, because hb deliver refuses', { ...SOLO, stage: 'REFINING', claimant: 'codex:w1', openTask: true }, true, ADJUDICATE('task').map((l) => l.replaceAll('claude:coord', 'human:pat'))],
  ['REFINING, only the PO approval missing: today\'s line', { ...SOLO, stage: 'REFINING', onlyPo: true }, true,
    ['hb task ready APP-1 --channel "<your words and where you said them>" --as human:pat', ...CLOSE('human:pat')]],
  ['READY, unclaimed', { ...SOLO, stage: 'READY' }, true, [DELIVER(), ...CLOSE('human:pat')]],
  ['READY, waiting on a dependency: today\'s line', { ...SOLO, stage: 'READY', waits: 'dependency APP-0 is REVIEW' }, false, ['APP-1 waits: dependency APP-0 is REVIEW', ...CLOSE('human:pat')]],
  // A claim survives a new version (groom --claimed, then hb task ready); hb deliver claims only an unclaimed task, so the claim comes first.
  ['READY, the actor still holds a claim from before the new version: claim again, then deliver', { ...SOLO, stage: 'READY', claimant: 'human:pat', roles: [...FOUR, 'claimant'] }, true, ['hb task claim APP-1 --as human:pat', DELIVER()]],
  ['READY, another actor holds the claim: today\'s lines', { ...SOLO, stage: 'READY', claimant: 'codex:w1' }, true, ['hb task claim APP-1 --as human:pat', DELIVER()]],
  ['IMPLEMENTING, holding the claim', { ...SOLO, stage: 'IMPLEMENTING', claimant: 'human:pat', roles: [...FOUR, 'claimant'] }, true, [DELIVER()]],
  ['REVIEW with open code findings, holding the claim', { ...SOLO, stage: 'REVIEW', openCode: true, claimant: 'human:pat', roles: [...FOUR, 'claimant'] }, true, [DELIVER()]],
  ['REVIEW with open code findings, another actor holds the claim: the weighing lines', { ...SOLO, stage: 'REVIEW', openCode: true, claimant: 'codex:w1' }, true, ADJUDICATE('code').map((l) => l.replaceAll('claude:coord', 'human:pat'))],
  ['VERIFY alone, holding the claim', { ...SOLO, stage: 'VERIFY', claimant: 'human:pat', roles: [...FOUR, 'claimant'] }, true, [DELIVER()]],
  ['ACCEPTANCE: the owner\'s lines', { ...SOLO, stage: 'ACCEPTANCE' }, true, [
    'check the integrated result on main against the acceptance criteria (hb task show APP-1; hb acceptance APP-1 prints their test commands and any answers of the build review), then:',
    `hb task accept APP-1 --expect-version ${V} --expect-verify ${R} --expect-integrated ${I} --channel "<the decision and where it was said>" --as human:pat`,
    'or, to send it back instead:', 'hb task reject APP-1 --to <STAGE> --reason "<why>" --channel "<your words>" --as human:pat']],
  // Under admission auto the argument is left out of the new lines and of the IMPLEMENTING and VERIFY lines.
  ['IDEA, admission auto', { ...SOLO, stage: 'IDEA', admission: 'auto' }, true, [DELIVER(false), ...CLOSE('human:pat')]],
  ['REFINING, admission auto', { ...SOLO, stage: 'REFINING', openTask: true, admission: 'auto' }, true, [DELIVER(false), ...CLOSE('human:pat')]],
  ['READY, admission auto', { ...SOLO, stage: 'READY', admission: 'auto' }, true, [DELIVER(false), ...CLOSE('human:pat')]],
  ['REVIEW with open code findings, holding the claim, admission auto', { ...SOLO, stage: 'REVIEW', openCode: true, claimant: 'human:pat', roles: [...FOUR, 'claimant'], admission: 'auto' }, true, [DELIVER(false)]],
  ['IMPLEMENTING, admission auto', { ...SOLO, stage: 'IMPLEMENTING', claimant: 'human:pat', roles: [...FOUR, 'claimant'], admission: 'auto' }, true, [DELIVER(false)]],
  ['VERIFY alone, admission auto', { ...SOLO, stage: 'VERIFY', claimant: 'human:pat', roles: [...FOUR, 'claimant'], admission: 'auto' }, true, [DELIVER(false)]],
  ['IMPLEMENTING for a coordinator who lacks a role, admission auto', { stage: 'IMPLEMENTING', claimant: 'claude:coord', roles: ['coordinator', 'claimant', 'implementer'], admission: 'auto' }, true, ['hb deliver APP-1 --as claude:coord']],
  ['READY, admission declared names the argument', { ...SOLO, stage: 'READY', admission: 'declared' }, true, [DELIVER(), ...CLOSE('human:pat')]],
  // An actor who lacks any one of the four roles keeps today's lines.
  ['READY without the owner role', { ...SOLO, roles: ['po', 'coordinator', 'implementer'] }, true, ['hb task claim APP-1 --as human:pat', DELIVER(), ...CLOSE('human:pat')]],
  ['READY without the PO role', { ...SOLO, roles: ['owner', 'coordinator', 'implementer'] }, true, ['hb task claim APP-1 --as human:pat', DELIVER()]],
  ['READY without the coordinator role', { ...SOLO, roles: ['po', 'owner', 'implementer'] }, true, ['hb task claim APP-1 --as human:pat', DELIVER(), ...CLOSE('human:pat')]],
  ['READY without the implementer role', { ...SOLO, roles: ['po', 'owner', 'coordinator'] }, false,
    ['APP-1 is READY for its implementer (pool:agents): hb task claim APP-1 --as <an implementer>', ...CLOSE('human:pat')]],
  ['REFINING without the owner role', { ...SOLO, stage: 'REFINING', roles: ['po', 'coordinator', 'implementer'] }, true, [
    'hb run hornbook-groom --task APP-1 --as human:pat', 'hb run --wait <the run id it printed> --as human:pat', 'hb task status APP-1', ...CLOSE('human:pat')]],
  ['REVIEW with open code findings without the owner role, holding the claim', { ...SOLO, stage: 'REVIEW', openCode: true, claimant: 'human:pat', roles: ['po', 'coordinator', 'implementer', 'claimant'] }, true,
    ADJUDICATE('code').map((l) => l.replaceAll('claude:coord', 'human:pat'))],
];
for (const [label, o, mine, lines] of SOLO_TABLE) {
  test(`next step, one actor holding every role: ${label}`, () => assert.deepEqual(nextStep(view(o)), { mine, lines }));
}

// DH-3064: under admission auto the coordinator whom hb deliver accepts gets that one command to refine and build, also
// when a person is the owner. The rows of TABLE without admission stay as they are: a project with declared admission.
const AUTO = { admission: 'auto', roles: ['coordinator'] };
const GROOM = (as) => [`hb run hornbook-groom --task APP-1 --as ${as}`, `hb run --wait <the run id it printed> --as ${as}`, 'hb task status APP-1'];
const FIT = 'hb task goal-fit APP-1 yes|partly|no "<the goals it serves and why>" --as claude:coord';
const ONE = DELIVER(false, 'claude:coord');
const LANE = { auto: false, command: 'hb task fast-lane APP-1 --attest observable --as claude:coord' };
const AUTO_TABLE = [
  ['IDEA without a goal fit', { ...AUTO, stage: 'IDEA', goalFit: false }, true, [FIT, ONE]],
  ['REFINING, also the product owner', { ...AUTO, stage: 'REFINING', po: 'claude:coord', roles: ['coordinator', 'po'] }, true, [ONE, ...CLOSE('claude:coord')]],
  ['REFINING with open grill findings, which hb deliver weighs', { ...AUTO, stage: 'REFINING', openTask: true }, true, [ONE]],
  // hb deliver starts no groom of a version a recorded groom produced or failed on, or while a dependency has not landed.
  ['REFINING, a version hb deliver would not groom: the groom command', { ...AUTO, stage: 'REFINING', byHand: true, goalFit: false }, true, [FIT, ...GROOM('claude:coord')]],
  ['REFINING, such a version with open grill findings, which hb deliver still weighs', { ...AUTO, stage: 'REFINING', byHand: true, openTask: true }, true, [ONE]],
  // DH-3083: the same order as hb deliver: a refinement that runs, an unsettled text, the fast lane, then the groom command.
  ['REFINING, a refinement runs: its wait and no second one', { ...AUTO, stage: 'REFINING', byHand: true, runningGrooms: ['groom-2'], settled: 'an open question', fastLane: LANE }, true,
    ['refinement groom-2 of APP-1 is running, and hb starts no second one beside it; wait for it:', 'hb run --wait groom-2 --as claude:coord', 'hb task status APP-1']],
  ['REFINING, a refined text with an open question: the question and no refinement', { ...AUTO, stage: 'REFINING', byHand: true, settled: '1 material question(s) open' }, true,
    ['APP-1 was refined and waits for: 1 material question(s) open; settle that in the task before any other refinement:', 'hb task show APP-1']],
  ['REFINING, waits for another task and fits the fast lane: both answers', { ...AUTO, stage: 'REFINING', byHand: true, fastLane: LANE }, true,
    ['APP-1 waits for another task and fits the fast lane, which needs no refinement; inspect each criterion; the fast lane is right only if no change affects schema, authentication, contracts or safety; if one does, or you are unsure, the full route is the answer; confirm with the first command or take the full route with the second:', LANE.command, 'hb task fast-lane APP-1 --full --as claude:coord']],
  ['REFINING, the same where hb deliver signs the fast lane itself: hb deliver', { ...AUTO, stage: 'REFINING', byHand: true, fastLane: { ...LANE, auto: true } }, true, [ONE]],
  ['REFINING, the same for a delegate whom hb deliver refuses: as before', { ...AUTO, stage: 'REFINING', byHand: true, fastLane: LANE, actor: 'claude:delegate', lead: false }, true, GROOM('claude:delegate')],
  // A groom with --claimed leaves the claim standing, and hb deliver refines only a task nobody holds.
  ['REFINING, another actor holds the claim: as before', { ...AUTO, stage: 'REFINING', claimant: 'codex:w1', goalFit: false }, true, [FIT, ...GROOM('claude:coord')]],
  ['REFINING with open grill findings, another actor holds the claim: the weighing lines', { ...AUTO, stage: 'REFINING', claimant: 'codex:w1', openTask: true }, true, ADJUDICATE('task')],
  ['REFINING, only the PO approval missing: as before', { ...AUTO, stage: 'REFINING', onlyPo: true }, true,
    ['ask human:pat in the chat whether APP-1 is approved READY, and record their answer under your own name:', `hb task ready APP-1 ${WORDS('human:pat')}`]],
  ['READY, may also implement', { ...AUTO, roles: ['coordinator', 'implementer'] }, true, [ONE]],
  ['READY, still holds a claim from before the new version', { ...AUTO, claimant: 'claude:coord', roles: ['coordinator', 'implementer', 'claimant'] }, true, ['hb task claim APP-1 --as claude:coord', ONE]],
  ['READY, may not implement: as before', AUTO, false, ['APP-1 is READY for its implementer (pool:agents): hb task claim APP-1 --as <an implementer>']],
  ['REFINING, a delegate whom hb deliver refuses: as before', { ...AUTO, stage: 'REFINING', actor: 'claude:delegate', lead: false }, true, GROOM('claude:delegate')],
  ['REFINING, a PO who does not coordinate: as before', { ...AUTO, stage: 'REFINING', actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 is being refined by its coordinator (claude:coord); hb task status APP-1 names what READY lacks', ...CLOSE('human:pat')]],
  ['REFINING, admission declared: as before', { ...AUTO, stage: 'REFINING', admission: 'declared' }, true, GROOM('claude:coord')],
];
for (const [label, o, mine, lines] of AUTO_TABLE) {
  test(`next step, a coordinator under admission auto: ${label}`, () => assert.deepEqual(nextStep(view(o)), { mine, lines }));
}

// Two READY tasks for a project's start screen; two tasks at VERIFY for its coordinator.
const twoAtVerify = () => snapshot('next-step two at verify', () => {
  const p = setup(2);
  for (const [id, as] of [['DH-1', 'codex:w1'], ['DH-2', 'codex:w2']]) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as });
    advance(p.project, id, 'VERIFY');
  }
  return p;
});
// The role skills as a release installs them (Claude surface); the start screen names only what the project has.
const ROLE_SKILLS = ['hb-coordinator', 'hb-po', 'hb-owner', 'hb-implementer'];
const installSkills = (project, names = ROLE_SKILLS) => {
  for (const n of names) {
    fs.mkdirSync(path.join(project, '.claude/skills/hb-delivery/skills', n), { recursive: true });
    fs.writeFileSync(path.join(project, '.claude/skills/hb-delivery/skills', n, 'SKILL.md'), `---\nname: ${n}\n---\n`);
  }
  return project;
};
const start = (project, as) => run(installSkills(project), ['start', ...(as ? ['--as', as] : [])]);

test('the start screen gives a builder the claim and the build, in at most forty lines', () => {
  const { project } = fixtures.ready();
  const res = start(project, 'codex:w1');
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trimEnd().split('\n');
  assert.ok(lines.length <= 40, `${lines.length} lines`);
  assert.match(lines[0], /^hb start: /);
  assert.ok(lines.includes('you: codex:w1: your role here is not settled: no task, claim, delegation or role default names you'), res.stdout);
  const at = lines.indexOf('next, for DH-1 at READY:');
  assert.deepEqual(lines.slice(at + 1, at + 4), ['  hb task claim DH-1 --as codex:w1', '  hb run hornbook-task --task DH-1 --as codex:w1', '  hb run --wait <the run id it printed> --as codex:w1']);
  assert.ok(lines.includes('never:') && lines.includes("load: hb-guide first; once the person names your role, load that role's skill (hb-review to review a change you did not build)"), res.stdout);
});

test('the start screen gives the coordinator the foreground route, and an unnamed agent the names to choose from', () => {
  const { project } = fixtures.ready();
  const coord = start(project, 'claude:coord').stdout;
  assert.match(coord, /\nyou: claude:coord: coordinator of 1 open task\(s\); may claim 1 READY task\(s\)\n/);
  assert.match(coord, /\nnext, for DH-1 at READY:\n {2}hb deliver DH-1 --as claude:coord\nnever:/);
  assert.match(coord, /\nload \(required for your role\): hb-guide, hb-coordinator, hb-implementer; also hb-delivery \(the stages and gates\); hb-batch/);
  const nobody = start(project).stdout;
  assert.match(nobody, /\nyou: not named yet\./);
  assert.match(nobody, /\n {2}coordinator: claude:coord\n {2}po: human:robert\n {2}owner: human:robert\n {2}implementer: pool:agents\n/);
  assert.match(nobody, /\nnext:\n {2}hb start --as <host>:<name>\n/);
  const po = JSON.parse(run(project, ['start', '--as', 'human:robert', '--json']).stdout);
  assert.deepEqual([po.next, po.roles.po, po.roles.owner], [null, 1, 1]);
});

test('the start screen sends a coordinator with two tasks at VERIFY to one lane', () => {
  const { project } = twoAtVerify();
  const out = start(project, 'claude:coord').stdout;
  assert.match(out, /\nnext, for DH-1 at VERIFY:\n {2}hb lane prep DH-1 DH-2\n {2}hb lane check\n {2}hb lane land --as claude:coord\n/);
  assert.doesNotMatch(out, /also yours/);
});

// The active release declares `checks: none`, as hb build writes it.
const declareNone = (project) => {
  const rel = path.join(project, '.harness/releases/graded-1.0.0');
  fs.mkdirSync(path.join(rel, 'archon/hornbook/.shared'), { recursive: true });
  writeJsonFile(path.join(project, '.harness'), 'active.json', { release: 'graded-1.0.0' });
  writeJsonFile(rel, 'release.json', { id: 'graded-1.0.0', checks: 'none' });
  writeJsonFile(path.join(rel, 'archon/hornbook/.shared'), 'checks-declaration.json', { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
};

test('a finished task without checks asks for a check', () => {
  const { project } = twoAtVerify();
  declareNone(project);
  const step = (id, as) => run(project, ['next-step', id], { as }).stdout;
  const texts = { coordinator: step('DH-1', 'claude:coord'), claimant: step('DH-1', 'codex:w1'), start: start(project, 'claude:coord').stdout, brief: task(project, ['brief']) };
  for (const [who, text] of Object.entries(texts)) {
    assert.match(text, /finished work cannot land without a check: add a check .*the finished build is kept/, who);
    assert.doesNotMatch(text, /hb lane (prep|check|land)|hb deliver DH|hornbook-integrate|integrate into/, who);
  }
  // Only the coordinator or PO acts on it; the builder waits for them.
  assert.match(texts.claimant, /DH-1 waits for its coordinator \(claude:coord\)/);
});

test('a write ends with its next step in text, and its --json output holds only the write', () => {
  const { project } = fixtures.ready();
  const res = run(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, 'codex:w1 claimed DH-1 on hb/task/DH-1\nnext: hb run hornbook-task --task DH-1 --as codex:w1\nnext: hb run --wait <the run id it printed> --as codex:w1\n');
  const other = fixtures.ready().project;
  const json = JSON.parse(run(other, ['claim', 'DH-1', '--json'], { as: 'codex:w1' }).stdout);
  assert.deepEqual(Object.keys(json), ['id', 'ledger', 'branch', 'receipt']);
  assert.match(json.receipt, /^receipts\/DH-1\/\S+-claim\S*\.json$/);
  assert.equal(run(other, ['next-step', 'DH-1'], { as: 'codex:w1' }).stdout, 'next: hb run hornbook-task --task DH-1 --as codex:w1\nnext: hb run --wait <the run id it printed> --as codex:w1\n');
});

const owner = 'human:robert';
const builder = 'codex:builder';
const acceptOne = ['accept', 'DH-1', '--channel', 'chat: accepted'];
function addReady(project, id, fields) {
  task(project, ['new', 'Next assignment'], { as: 'claude:coord' });
  refine(project, id, 'claude:coord', fields);
  makeReady(project, id);
}

// Compare the two displays with the ordinary read on the same ledger. Never run the suggested claim.
function doneAdvice(project, expected, { as, actor = '', cli, extra = [] } = {}) {
  const opts = { as, cli, env: { HB_READONLY: '1', HB_ACTOR: actor } };
  const proposal = task(project, ['next', '--parallel', '1', '--json', ...extra], opts);
  assert.deepEqual(proposal.tasks.map(t => t.id), expected ? [expected] : []);
  const args = ['next-step', 'DH-1', ...extra];
  const read = task(project, [...args, '--json'], opts);
  const text = task(project, args, opts);
  const line = read.steps[0].lines[0];
  assert.deepEqual(read, { ledger: proposal.ledger, steps: [{ id: 'DH-1', mine: false, lines: [line] }] });
  assert.equal(text, `next: ${line}\n`);
  const who = as || actor;
  if (!who) assert.match(line, /pool agent/);
  if (expected) assert.ok(line.includes(`hb task claim ${expected} --as ${who || '<host>:<name>'}`), line);
  else {
    assert.doesNotMatch(line, /hb task claim|unavailable/);
    assert.ok(line.includes(`hb task next --parallel 1${who ? ` --as ${who}` : ''}`), line);
  }
  return text;
}

test('DONE advice matches the explicit builder, environment, pool and accepting owner', () => {
  const { project, remote } = fixtures.at('ACCEPTANCE');
  addReady(project, 'DH-2', { implementer: builder });
  const accepted = task(project, acceptOne, { as: owner });
  const refs = () => git(remote, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/hb');
  const before = refs();
  const named = doneAdvice(project, 'DH-2', { as: builder, actor: 'codex:other', cli: true });
  assert.equal(doneAdvice(project, 'DH-2', { actor: builder }), named);
  doneAdvice(project, null, { actor: 'codex:other' });
  doneAdvice(project, null);
  assert.ok(accepted.endsWith(doneAdvice(project, null, { as: owner })), accepted);
  const { steps } = task(project, ['next-step', 'DH-2', 'DH-1', 'DH-1', '--json'], { as: builder });
  assert.deepEqual(steps.map(s => s.id), ['DH-2', 'DH-1', 'DH-1']);
  assert.deepEqual(steps.slice(1).map(s => `next: ${s.lines.join('\n')}\n`), [named, named]);
  assert.equal(refs(), before);
  assert.equal(stageOf(project, 'DH-1'), 'DONE');
});

test('accept advises the owner from the ledger just written even with an older ref', () => {
  const { project, remote } = fixtures.at('ACCEPTANCE');
  addReady(project, 'DH-2', { implementer: owner });
  const accepted = task(project, [...acceptOne, '--ref', ledgerTip(remote)], { as: owner });
  assert.equal(stageOf(project, 'DH-1'), 'DONE');
  assert.ok(accepted.endsWith(doneAdvice(project, 'DH-2', { as: owner })), accepted);
});

test('DONE advice distinguishes pool agents from a human and respects a start hold', () => {
  const { project } = fixtures.at('DONE');
  doneAdvice(project, null, { as: builder });
  addReady(project, 'DH-2');
  doneAdvice(project, 'DH-2');
  assert.match(doneAdvice(project, null, { as: builder, extra: ['--kind', 'human'] }), /--as codex:builder --kind human/);
  task(project, ['start-hold', 'DH-2', '--reason', 'wait'], { as: 'claude:coord' });
  doneAdvice(project, null, { as: builder });
});

test('DONE advice in a linked worktree counts live runs in the main checkout', () => {
  const { root, project } = fixtures.at('DONE');
  addReady(project, 'DH-2');
  addReady(project, 'DH-3');
  task(project, ['set', 'parallel.max', '1'], { as: owner });
  task(project, ['claim', 'DH-3'], { as: 'codex:busy' });
  const { claim } = task(project, ['status', 'DH-3', '--json']);
  const now = new Date(Date.parse(claim.at) + 7 * 3600000).toISOString();
  const linked = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
  const opts = { as: builder, actor: 'codex:other', extra: ['--now', now] };
  const journal = path.join(project, '.harness/runs.jsonl');
  fs.writeFileSync(journal, '');
  doneAdvice(linked, 'DH-2', opts);
  fs.writeFileSync(journal, JSON.stringify({ run: 'r1', workflow: 'hornbook-task', task: 'DH-3' }) + '\n');
  doneAdvice(linked, null, opts);
});

test('a malformed task makes DONE advice unavailable without undoing acceptance', () => {
  const { project } = fixtures.at('ACCEPTANCE');
  const wt = path.join(project, 'backlog');
  fs.writeFileSync(path.join(wt, 'tasks/broken.md'), '---\nid: DH-99\nbad line\n---\n');
  git(wt, 'add', 'tasks/broken.md');
  git(wt, 'commit', '-qm', 'broken task');
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  const accepted = task(project, acceptOne, { as: owner });
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.stage, 'DONE');
  assert.match(task(project, ['next', '--parallel', '1'], { as: owner, fail: true }), /broken\.md/);
  const advice = task(project, ['next-step', 'DH-1'], { as: owner });
  assert.match(advice, /unavailable.*hb task next --parallel 1 --as human:robert/);
  assert.ok(accepted.endsWith(advice), accepted);
});

test('a person made every role by hb task role-default gets the one hb deliver line from hb task new, hb task next-step and hb start', () => {
  const me = 'human:pat';
  const roles = (owner) => ['role-default', `po=${me}`, `coordinator=${me}`, `implementer=${me}`, ...(owner ? [`owner=${me}`] : []), '--channel', 'chat: "I hold every role"'];
  const lines = (text) => text.split('\n').filter((l) => l.startsWith('next: ')).map((l) => l.slice(6));
  const single = (auto) => `hb deliver DH-1 --as ${me}${auto ? '' : ` ${ADMISSION}`}`;
  const { project } = fixtures.tasks(0);
  task(project, roles(true), { as: me });
  const created = lines(run(project, ['new', 'Solo'], { as: me }).stdout);
  const next = lines(run(project, ['next-step', 'DH-1'], { as: me }).stdout);
  const screen = run(project, ['start', '--as', me]).stdout.split('\n');
  // The one line, none of the separate steps; how to close the task follows where it is asked for, not at its creation.
  assert.deepEqual(created, [single(true)]);
  assert.deepEqual([next[0], next.length], [single(true), 3]);
  assert.equal(screen[screen.indexOf('next, for DH-1 at IDEA:') + 1], `  ${single(true)}`);
  assert.ok(!screen.some((l) => /hb run hornbook-groom|hb task goal-fit|hb run --wait/.test(l)), screen.join('\n'));
  // The explicit opt-out restores the typed declaration.
  task(project, ['set', 'admission', 'declared', '--channel', 'chat: "require a declaration"'], { as: me });
  assert.equal(lines(run(project, ['next-step', 'DH-1'], { as: me }).stdout)[0], single(false));
  // The owner is part of the setup: where nobody is named owner, the goal fit comes first.
  const unowned = fixtures.tasks(0).project;
  task(unowned, roles(false), { as: me });
  assert.deepEqual(lines(run(unowned, ['new', 'Solo'], { as: me }).stdout), [`hb task goal-fit DH-1 yes|partly|no "<the goals it serves and why>" --as ${me}`, single(true)]);
});

test('the start screen names hb-guide and the required skill of every role the actor holds', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  for (const [id, fields] of [['DH-1', { owner: 'human:ann' }], ['DH-2', { po: 'claude:solo', owner: 'claude:solo', coordinator: 'claude:solo' }]]) {
    task(p.project, ['new', `Task ${id}`], { as: 'claude:coord' });
    // Only a person makes an agent the owner.
    refine(p.project, id, 'human:ann', fields);
  }
  installSkills(p.project);
  const required = (project, as) => JSON.parse(run(project, ['start', '--as', as, '--json']).stdout).required;
  assert.deepEqual(required(p.project, 'claude:coord'), ['hb-guide', 'hb-coordinator']);
  assert.deepEqual(required(p.project, 'human:robert'), ['hb-guide', 'hb-po']);
  assert.deepEqual(required(p.project, 'human:ann'), ['hb-guide', 'hb-owner']);
  assert.deepEqual(required(p.project, 'claude:solo'), ['hb-guide', 'hb-coordinator', 'hb-po', 'hb-owner']);
  assert.deepEqual(required(installSkills(fixtures.ready().project), 'codex:w1'), ['hb-guide']);
  const po = run(p.project, ['start', '--as', 'human:robert']).stdout;
  assert.match(po, /\nload \(required for your role\): hb-guide, hb-po;/);
  assert.match(po, /\nyour decisions as product owner: .*close what the project will not do \(hb task close\) and bring it back \(hb task reopen\)/);
});

test('a role skill the project\'s release did not install is not named as required; the screen says how to get it', () => {
  // The project's release has hb-coordinator (Codex surface) but not the product owner's skill: the shared CLI may
  // know skills the project's release does not have yet.
  const codexOnly = (project) => {
    fs.mkdirSync(path.join(project, '.agents/skills/hb-coordinator'), { recursive: true });
    fs.writeFileSync(path.join(project, '.agents/skills/hb-coordinator/SKILL.md'), '---\nname: hb-coordinator\n---\n');
    return project;
  };
  const project = codexOnly(fixtures.ready().project);
  const s = JSON.parse(run(project, ['start', '--as', 'human:robert', '--json']).stdout);
  assert.deepEqual([s.required, s.missingSkills], [['hb-guide'], ['hb-po', 'hb-owner']]);
  const out = run(project, ['start', '--as', 'human:robert']).stdout;
  assert.match(out, /\nload \(required for your role\): hb-guide; also /);
  assert.doesNotMatch(out.split('\n').find((l) => l.startsWith('load ')), /hb-po|hb-owner/);
  assert.match(out, /\nthis project's release \S+ does not have hb-po, hb-owner yet: the coordinator \(claude:coord\) gets them with hb upgrade --bump patch; then run hb start --as human:robert again\n/);
  // An actor with no role is offered only the role skills the project has.
  assert.match(run(codexOnly(fixtures.tasks(0).project), ['start', '--as', 'claude:nobody']).stdout, /\nload: hb-guide first; once the person names your role, that role's skill: hb-coordinator \(hb-review/);
});

test('when nobody holds a role, the start screen gives the default, the command that records it, the owner question and the adapt step', () => {
  const { project } = fixtures.tasks(0);
  for (const as of [null, 'claude:worker']) {
    const me = as ?? '<host>:<name>';
    const out = start(project, as).stdout;
    for (const s of ['  product owner (po): decides what is built', `  ${DEFAULT}`, `  ${COMBINE}`, `  ${APART}`, `  ${NAMES}`, RECORDING,
      `nobody holds a role yet. ${DEFAULT}`, `hb task role-default coordinator=${me} po=${me} implementer=pool:agents --as ${me}`,
      `ask the person "${OWNER_QUESTION}"`, `hb task role-default owner=human:<name> --channel "<their words and where>" --as ${me}`,
      'after such an edit run hb build --bump patch, then hb apply', "load: hb-guide first; once the person names your role, that role's skill"]) assert.ok(out.includes(s), `${as}: ${s}`);
    assert.doesNotMatch(out, /ask the person you work for who the product owner/);
    assert.ok(out.trimEnd().split('\n').length <= 40, `${out.split('\n').length} lines`);
  }
});

// A project set up by an agent, as hb apply --as records it: the agent coordinates and is product owner, no owner yet.
const agentSetUp = () => {
  const p = fixtures.tasks(0);
  task(p.project, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], { as: 'claude:coord' });
  return p;
};

test('the coordinator of an agent set-up is told the one owner question and how to make the first task', () => {
  const { project } = agentSetUp();
  const out = start(project, 'claude:coord').stdout;
  for (const s of [`the owner is still to be named: ask the person "${OWNER_QUESTION}" and record the answer, with their words, under your own name:`,
    'hb task role-default owner=human:<name> --channel "<their words and where>" --as claude:coord',
    'no task yet; the first one:', "write the project's goal at the head of docs/goals.md", 'hb task new "<title>" --as claude:coord',
    'hb task goal-fit <id> yes "<the goals it serves>" --as claude:coord', 'hb deliver <id> --as claude:coord']) assert.ok(out.includes(s), `${s}\n${out}`);
  // Anyone else is told who asks.
  assert.match(start(project, 'codex:w1').stdout, /\nthe owner is still to be named: the coordinator \(claude:coord\) asks the person/);
  // hb task new ends with two lines, also when a person is the owner: the goal fit, then the one command.
  task(project, ['role-default', 'owner=human:ann', '--channel', 'chat: "I accept as ann"'], { as: 'claude:coord' });
  const next = (...args) => run(project, args, { as: 'claude:coord' }).stdout.split('\n').filter((l) => l.startsWith('next: ')).map((l) => l.slice(6));
  const fit = 'hb task goal-fit DH-1 yes|partly|no "<the goals it serves and why>" --as claude:coord', deliver = 'hb deliver DH-1 --as claude:coord';
  assert.deepEqual(next('new', 'The first'), [fit, deliver]);
  const step = next('next-step', 'DH-1');
  assert.deepEqual([step.slice(0, 2), step.length], [[fit, deliver], 4], 'asked for the next step, the way to close the task stays');
  assert.deepEqual(next('goal-fit', 'DH-1', 'yes', 'G1'), [deliver]);
  assert.match(run(project, ['next-step', 'DH-1'], { as: 'claude:coord' }).stdout, /^alternative: hb task close DH-1/m);
  // With declared admission every launch needs a typed decision, so today's separate steps stay, here and on the start screen.
  task(project, ['set', 'admission', 'declared', '--channel', 'chat: "require a declaration"'], { as: 'human:ann' });
  assert.equal(next('new', 'The second')[1], 'hb run hornbook-groom --task DH-2 --as claude:coord');
  const declared = agentSetUp().project;
  task(declared, ['set', 'admission', 'declared', '--channel', 'chat: "require a declaration"'], { as: 'human:ann' });
  assert.match(start(declared, 'claude:coord').stdout, /\n {2}hb run hornbook-groom --task <id> --as claude:coord\n/);
});

test('role defaults: an agent records the first setup and, as coordinator, the owner once; a person changes any role in one command', () => {
  const { project } = fixtures.tasks(0);
  const refused = (args, as, why) => { const r = run(project, ['role-default', ...args], { as }); assert.equal(r.status, 1, args.join(' ')); assert.match(r.stderr, why); };
  // Only itself as coordinator and product owner, and pool:agents as implementer, while no default exists.
  refused(['coordinator=claude:other', 'po=claude:coord'], 'claude:coord', /may not set these role defaults/);
  refused(['owner=claude:coord'], 'claude:coord', /the owner is a person/);
  task(project, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], { as: 'claude:coord' });
  refused(['po=claude:coord'], 'claude:coord', /may not set these role defaults/);
  // The owner: once, with the person's words, by the coordinator default, under its own name.
  refused(['owner=human:ann'], 'claude:coord', /names a person: add --channel/);
  refused(['owner=human:ann', '--channel', 'chat: "I accept as ann"'], 'claude:other', /may not set these role defaults/);
  task(project, ['role-default', 'owner=human:ann', '--channel', 'chat: "I accept as ann"'], { as: 'claude:coord' });
  refused(['owner=human:bob', '--channel', 'chat: "bob"'], 'claude:coord', /changes hands only by the owner's own command: human:ann runs/);
  refused(['owner=human:bob', '--channel', 'chat: "bob"'], 'human:carol', /changes hands only by the owner's own command/);
  // A person takes the product owner role back and names another coordinator, in one command; the owner hands over.
  task(project, ['role-default', 'po=human:carol', 'coordinator=claude:next', '--channel', 'chat: "I take po back"'], { as: 'human:carol' });
  task(project, ['role-default', 'owner=human:bob', '--channel', 'chat: "bob accepts from now on"'], { as: 'human:ann' });
  const who = task(project, ['who', '--json']).roles;
  assert.deepEqual([who.po.default, who.coordinator.default, who.owner.default, who.implementer.default], ['human:carol', 'claude:next', 'human:bob', 'pool:agents']);
  // An agent becomes the owner only on a person's words (where a person is the owner, the owner's), as often as a person
  // says so; the ledger commit keeps the words.
  refused(['owner=claude:next'], 'claude:next', /the owner is a person by default: .*a person makes an agent the owner with their own command \(--as human:<name>\), or an agent's command carries the person's words: --channel/);
  refused(['owner=claude:next'], 'human:carol', /human:bob is the owner, so the words must be human:bob's/);
  task(project, ['role-default', 'owner=claude:next', '--channel', 'chat: "claude:next accepts for me", said bob'], { as: 'claude:next' });
  task(project, ['role-default', 'owner=claude:other', '--channel', 'chat: "claude:other accepts now", said bob'], { as: 'claude:next' });
  assert.equal(task(project, ['who', '--json']).roles.owner.default, 'claude:other');
  assert.equal(git(project, 'log', '-1', '--format=%s', 'refs/remotes/origin/hb/backlog'), 'Role default owner=claude:other (chat: "claude:other accepts now", said bob)');
  // A person takes the role over from an agent owner. The coordinator names a person as owner once for good: after the
  // owner cleared the default, an agent still may not name one.
  task(project, ['role-default', 'owner', '--clear'], { as: 'human:bob' });
  refused(['owner=human:dan', '--channel', 'chat: "dan"'], 'claude:next', /an owner was recorded on this ledger before, so only a person names or changes it/);
  // Where a task names roles already, an agent's first setup is refused and the refusal names who records roles.
  const named = fixtures.tasks(1).project;
  const r = run(named, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], { as: 'claude:coord' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /roles are recorded here already \(hb task who lists them\), so they are changed by a person, the owner \(none named\) or a ledger-wide owner delegate: hb task role-default <role>=<value> --channel "<why>" --as <one of them>/);
  // A task there with empty role fields is told to take the project's roles, not the first setup.
  task(named, ['new', 'Second'], { as: 'claude:coord' });
  const next = run(named, ['next-step', 'DH-2'], { as: 'claude:coord' }).stdout;
  assert.match(next, /DH-2 has no coordinator yet: its empty role fields take the project's roles/);
  assert.doesNotMatch(next, /role-default coordinator=/);
});

test('on a task-file write an agent sets the owner only to a person where none is in force, or an agent on a person\'s words; a person writes any owner', () => {
  const { project } = agentSetUp();
  const save = (id, owner, as, extra = []) => {
    const file = taskPath(project, id);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, `owner: ${owner}`));
    return run(project, ['save', id, ...extra], { as });
  };
  const subject = () => git(project, 'log', '-1', '--format=%s', 'refs/remotes/origin/hb/backlog');
  const refused = (res, why) => { assert.equal(res.status, 1, res.stdout); assert.match(res.stderr, why); };
  // An agent names no agent as owner: not with new --owner, not in a saved file.
  refused(run(project, ['new', 'A', '--owner', 'claude:coord'], { as: 'claude:coord' }), /claude:coord may not make claude:coord the owner of <the new task>: the owner is a person \(human:<name>\)/);
  task(project, ['new', 'A'], { as: 'claude:coord' });
  refused(save('DH-1', 'claude:coord', 'claude:coord'), /may not make claude:coord the owner of DH-1: the owner is a person/);
  // A person it names where none is in force stands; changing or clearing it is not the agent's.
  assert.equal(save('DH-1', 'human:ann', 'claude:coord').status, 0);
  refused(save('DH-1', 'human:bob', 'claude:coord'), /may not change the owner of DH-1 \(human:ann\): the owner or a person changes it, as themselves, .*hb task save DH-1 --as human:<name>/);
  refused(save('DH-1', '', 'claude:coord'), /may not change the owner of DH-1 \(human:ann\)/);
  // The owner default is in force on a new task: an agent does not pass over it.
  task(project, ['role-default', 'owner=human:ann', '--channel', 'chat: "I accept as ann"'], { as: 'human:ann' });
  refused(run(project, ['new', 'B', '--owner', 'human:bob'], { as: 'claude:coord' }), /may not change the owner of <the new task> \(human:ann\)/);
  // An agent makes an agent the owner only with a person's words, here the owner's; the ledger commit keeps them.
  refused(run(project, ['new', 'C', '--owner', 'claude:coord'], { as: 'claude:coord' }), /a person makes an agent the owner with their own command \(--as human:<name>\), or an agent's command carries the person's words: --channel .*; human:ann is the owner, so the words must be human:ann's/);
  task(project, ['new', 'C', '--owner', 'claude:coord', '--channel', 'chat: "claude:coord accepts C", said ann'], { as: 'claude:coord' });
  assert.equal(subject(), 'New DH-2 (owner claude:coord: chat: "claude:coord accepts C", said ann)');
  refused(save('DH-1', 'claude:coord', 'claude:coord'), /may not change the owner of DH-1 \(human:ann\)/);
  assert.equal(save('DH-1', 'claude:coord', 'claude:coord', ['--channel', 'chat: "claude:coord accepts DH-1", said ann']).status, 0);
  assert.equal(subject(), 'Save DH-1 (owner claude:coord: chat: "claude:coord accepts DH-1", said ann)');
  // A person writes any owner: an agent on a new task, another agent in a saved file, a person in place of an agent.
  task(project, ['new', 'B', '--owner', 'claude:x'], { as: 'human:ann' });
  assert.equal(save('DH-1', 'claude:x', 'human:ann').status, 0);
  assert.equal(save('DH-1', 'human:bob', 'human:ann').status, 0);
  assert.deepEqual(['DH-1', 'DH-2', 'DH-3'].map((id) => task(project, ['show', id, '--json']).meta.owner), ['human:bob', 'claude:coord', 'claude:x']);
});

test('without an owner the work goes up to acceptance; the owner named later accepts, and the agent cannot', () => {
  const p = agentSetUp();
  task(p.project, ['new', 'Solo'], { as: 'claude:coord' });
  refine(p.project, 'DH-1', 'claude:coord', { po: 'claude:coord', owner: '', coordinator: 'claude:coord', implementer: 'pool:agents' });
  // The READY gate does not ask for the owner.
  assert.ok(!task(p.project, ['status', 'DH-1', '--json']).gates.find((g) => g.into === 'READY').reasons.includes('field owner is empty'));
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-owner-'));
  const grill = (as, env) => task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp, `g-${as.replace(':', '-')}.json`, { findings: [] })], { as, env });
  // What stays apart for one agent that coordinates, approves and builds: its own grill of the text it drafted does not count.
  grill('claude:coord');
  assert.ok(task(p.project, ['status', 'DH-1', '--json']).gates.find((g) => g.into === 'READY').reasons.some((r) => /grill by the drafter/.test(r)));
  grill('claude:reviewer', { HB_SESSION: 's-rev' });
  task(p.project, ['ready', 'DH-1', '--channel', 'my decision as product owner'], { as: 'claude:coord' });
  task(p.project, ['claim', 'DH-1'], { as: 'claude:coord' });
  advance(p.project, 'DH-1', 'REVIEW');
  // Its own review of the change it built does not count either.
  const s = task(p.project, ['status', 'DH-1', '--json']);
  const head = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  task(p.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp, 'r.json', { base: s.batchBaseline, head, findings: [] })], { as: 'claude:coord' });
  assert.equal(stageOf(p.project, 'DH-1'), 'REVIEW');
  advance(p.project, 'DH-1', 'ACCEPTANCE');
  const done = task(p.project, ['status', 'DH-1', '--json']).gates.find((g) => g.into === 'DONE');
  assert.ok(done.reasons.some((r) => r.startsWith('no owner is named yet')), done.reasons.join('; '));
  // Acceptance is the owner's: the agent that coordinates, approved and built may not, before or after an owner is named.
  assert.match(run(p.project, ['accept', 'DH-1', '--channel', 'x'], { as: 'claude:coord' }).stderr, /has no owner yet/);
  task(p.project, ['role-default', 'owner=human:ann', '--channel', 'chat: "I accept as ann"'], { as: 'claude:coord' });
  // An acceptance written by the agent does not count: the task stays at ACCEPTANCE and the gate names why.
  run(p.project, ['accept', 'DH-1', '--channel', 'x'], { as: 'claude:coord' });
  assert.equal(stageOf(p.project, 'DH-1'), 'ACCEPTANCE');
  assert.ok(task(p.project, ['status', 'DH-1', '--json']).gates.find((g) => g.into === 'DONE').reasons.includes('claude:coord is not the owner (human:ann) or a delegate'));
  // The owner default reaches the task without a new version: its approval stands, and the person accepts it.
  task(p.project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:ann' });
  assert.equal(stageOf(p.project, 'DH-1'), 'DONE');
});

test('an actor with no role where others hold roles is shown the lines that give it one', () => {
  // A person: pool:agents lets any agent build, so an agent here would hold the implementer role.
  const out = start(fixtures.ready().project, 'human:visitor').stdout;
  for (const s of [RECORDING, 'hb task role-default <role>=human:visitor --channel "<their words and where>" --as human:<name>',
    'hb task delegate <id|*> --role po|owner|coordinator --delegate human:visitor --channel "<their words and where>" --as <holder>']) assert.ok(out.includes(s), `${s}\n${out}`);
});

test('hb task init asks who holds the roles only on a ledger with none; hb task new prints the file, the roles from the defaults and what is missing', () => {
  const fresh = fixtures.tasks(0).project;
  assert.ok(run(fresh, ['init']).stdout.includes(`\nnext: ${DEFAULT} The agent that sets the harness up records it for itself: hb task role-default coordinator=<you> po=<you> implementer=pool:agents --as <you>\n`));
  const set = fixtures.ready().project;
  const again = run(set, ['init']).stdout;
  assert.match(again, /\nnext: hb start --as <host>:<name> shows who holds which role and your next command\n/);
  assert.doesNotMatch(again, /By default/);
  // A task with no role: the agent's own commands, never a line for it to run under a person's name.
  const roleless = run(fresh, ['new', 'A thing'], { as: 'claude:coord' }).stdout;
  assert.match(roleless, /^created DH-1\nfile: backlog\/tasks\/[^\n]+\.md\n/);
  assert.ok(roleless.includes('hb task role-default coordinator=claude:coord po=claude:coord implementer=pool:agents --as claude:coord') && roleless.includes('hb task save DH-1 --as claude:coord'), roleless);
  assert.doesNotMatch(roleless, /--as human:/);
  task(fresh, ['role-default', 'coordinator', 'claude:coord'], { as: 'human:robert' });
  assert.match(run(fresh, ['new', 'Another'], { as: 'claude:coord' }).stdout, /\nroles from the project's defaults: coordinator claude:coord\n/);
});

test('hb task who lists who holds each role on open tasks and by default', () => {
  const out = run(fixtures.ready().project, ['who']).stdout;
  assert.match(out, /\nroles\n {2}po {11}on open tasks: human:robert; default for new tasks: none\n/);
  assert.match(out, /\n {2}implementer {2}on open tasks: pool:agents; default for new tasks: none/);
  assert.ok(run(fixtures.tasks(0).project, ['who']).stdout.includes(`nobody holds a role yet. ${DEFAULT} hb start --as <host>:<name> prints the command that records it`));
});

test('hb init ends with its next lines; hb doctor --pointer prints the block alone; hb --version says where hb comes from', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-init-next-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true });
  const hb = (...args) => spawnSync(process.execPath, [HB, ...args, '--project', dir], { encoding: 'utf8', env: { ...process.env, HB_HOME: path.join(dir, '.home') }, windowsHide: true });
  const init = hb('init', '--local-remote');
  assert.equal(init.status, 0, init.stderr);
  const next = init.stderr.split('\n').filter((l) => l.startsWith('next: '));
  assert.deepEqual(next.slice(-3), ['next: hb init found no checks, and finished work cannot land without a check: before hb apply, add a check to "checks" in hornbook.json (for texts a link check is enough; guide: A link check for texts), for example "checks": { "test": "<command>" }. Only a project that is judged elsewhere writes "checks": "none"',
    'next: ask the person: "Should the AI steps run on Claude Code only, or on Codex too?" hb init picked the model set from the tools signed in (see its models line); to change it, edit "modelSet" in the manifest now; Codex too: the person installs and signs in to Codex (hb doctor names the step)',
    'next: hb apply --as <host>:<name> (your own name; a person at a terminal gives human:<their name>)']);
  assert.equal(hb('doctor', '--pointer').stdout, `${POINTER_LINES.join('\n')}\n`);
  // The version on stdout, and again on stderr with where hb comes from: either stream alone shows it. Run by path with
  // no hb on the PATH, this builder is the project's own clone and no central choice is claimed (DH-1126).
  const noHb = { ...process.env, HB_HOME: path.join(dir, '.home'), PATH: noHbPath(path.join(dir, '.tools')) };
  const version = spawnSync(process.execPath, [HB, '--version', '--project', dir], { encoding: 'utf8', env: noHb, windowsHide: true });
  const line = version.stdout.trim();
  assert.match(line, /^hb \S+ revision \S+$/);
  const builder = path.dirname(path.dirname(HB)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(version.stderr, new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} from ${builder} \\(this project's own clone, run by path\\)\\n$`));
  // Only what is known: a folder with no harness records no choice; inside hb's own repository hb is that checkout.
  const empty = fs.mkdtempSync(path.join(TEST_TMP, 'hb-version-none-'));
  const none = spawnSync(process.execPath, [HB, '--version', '--project', empty], { encoding: 'utf8', env: noHb, windowsHide: true }).stderr;
  assert.match(none, /\(this project's own clone, run by path\)\n$/);
  assert.doesNotMatch(none, /chose/);
  const own = spawnSync(process.execPath, [HB, '--version', '--project', REPO], { encoding: 'utf8', windowsHide: true }).stderr;
  assert.match(own, /\(this repository's own checkout\)\n$/);
});

test('a product owner by delegation is shown as such, with the person who delegated', () => {
  const { project } = fixtures.ready();
  task(project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: "deputy decides"'], { as: 'human:robert' });
  const out = start(project, 'claude:deputy').stdout;
  assert.match(out, /\nyou: claude:deputy: [^\n]*product owner by delegation of human:robert/);
  assert.doesNotMatch(out, /\nyou: claude:deputy: [^\n]*PO of/);
});

test('a paused agent-owned task offers the resume to the human owner its accepted handover names (DH-1021)', () => {
  const { project } = fixtures.tasks(1);
  refine(project, 'DH-1', 'human:robert', { po: 'claude:coord', owner: 'claude:coord', coordinator: 'claude:coord' });
  task(project, ['pause', 'DH-1', '--reason', 'owner hold'], { as: 'claude:coord' });
  const authorization = { owner: 'human:robert', delegate: 'claude:coord', roles: ['po', 'owner', 'coordinator'], tasks: ['DH-1'],
    words: 'Appoint claude:coord to these roles.', source: 'owner chat 2026-11-20 message 7' };
  task(project, ['handover', 'DH-1', '--authorization', writeJsonFile(fs.mkdtempSync(path.join(TEST_TMP, 'hb-dh1021-')), 'auth.json', authorization)], { as: 'claude:coord' });
  const resumeLine = 'hb task resume DH-1 --channel "<your words and where you said them>" --as human:robert';
  assert.equal(run(project, ['next-step', 'DH-1'], { as: 'human:robert' }).stdout, `next: ${resumeLine}\n`);
  // Someone the handover does not name is offered nothing, and the write's own next step is not a resume line.
  assert.doesNotMatch(run(project, ['next-step', 'DH-1'], { as: 'human:mallory' }).stdout, /hb task resume/);
  const text = briefText(brief(project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: 'human:robert' }));
  assert.match(text, new RegExp(`\\n {2}next, for DH-1: ${resumeLine.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`));
});

test('hb brief --as under a release whose task script has no start screen says what hb start says, with the upgrade', () => {
  const { project } = fixtures.ready();
  // A task script two releases back: no start command, so it prints its usage and exits 1.
  const releaseDir = path.join(project, '.harness/releases/legacy');
  fs.mkdirSync(path.join(releaseDir, 'skills/hb-guide'), { recursive: true });
  fs.writeFileSync(path.join(releaseDir, 'skills/hb-guide/SKILL.md'), '---\nname: hb-guide\n---\nInstalled legacy guidance');
  fs.writeFileSync(path.join(releaseDir, 'release.json'), JSON.stringify({ skills: { 'hb-guide': {} }, content: treeHash(releaseDir, []) }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'legacy', history: [] }));
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), "const HELP = `usage: task.mjs <command> [args]`;\nif (process.argv[2] === 'start') { console.log(HELP); process.exit(1); }\nprocess.exit(1);\n");
  const text = briefText(brief(project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: 'codex:w1' }));
  // The you part says what hb start says, not "the backlog script exited 1" (the other parts of this stub fail as they may).
  assert.ok(text.startsWith(`you\nunavailable: ${NO_START}\n`), text.slice(0, 300));
  const start = spawnSync(process.execPath, [HB, 'start', '--as', 'codex:w1', '--project', project], { encoding: 'utf8', windowsHide: true });
  assert.equal(start.status, 0, start.stderr);
  assert.match(start.stdout, /active release: .+\nThis release has no start screen/);
  assert.doesNotMatch(start.stdout, /role card:/);
  // By path with no hb on the PATH, this screen names the clone first too (DH-1126).
  const tools = noHbPath(fs.mkdtempSync(path.join(TEST_TMP, 'hb-legacy-tools-')));
  const byPath = spawnSync(process.execPath, [HB, 'start', '--as', 'codex:w1', '--project', project], {
    encoding: 'utf8', env: { ...process.env, HB_HOME: path.join(project, '.home'), PATH: tools }, windowsHide: true,
  });
  assert.equal(byPath.status, 0, byPath.stderr);
  assert.match(byPath.stdout.split('\n')[0], / \(this project's own clone, run by path\)$/);
  assert.match(byPath.stdout, /active release: .+\nThis release has no start screen/);
});

test('under a release older than this hb, brief and start name no role skill and give the update in one line', () => {
  const { project } = fixtures.ready();
  // The current release, whose start command sits in commands/reading.mjs, is not called older (DH-2298).
  const current = spawnSync(process.execPath, [HB, 'start', '--as', 'codex:w1', '--project', project], { encoding: 'utf8', windowsHide: true });
  assert.equal(current.status, 0, current.stderr);
  assert.ok(!current.stdout.includes(OLDER_RELEASE), current.stdout);
  // An older task script: its start screen has no implementer field and no required skills.
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `const a = process.argv.slice(2);
if (a[0] !== 'start') process.exit(1);
const s = { actor: 'codex:w1', roles: { coordinator: 0, po: 0, owner: 0, claims: [], build: 1, delegations: [] }, named: { coordinator: ['claude:coord'], po: [], owner: [], implementer: ['pool:agents'] }, noneNamed: false, next: null };
console.log(a.includes('--json') ? JSON.stringify(s) : 'hb start: an older screen');
`);
  const you = briefText(brief(project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: 'codex:w1' })).split('\n');
  const at = you.indexOf('you');
  assert.deepEqual(you.slice(at + 1, at + 3), ['  codex:w1: you are an implementer who may claim READY tasks; load (required for your role): hb-guide', `  ${OLDER_RELEASE}`]);
  const res = spawnSync(process.execPath, [HB, 'start', '--as', 'codex:w1', '--project', project], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  // The role card follows (hb start --as); the line comes right after the older screen.
  assert.match(res.stdout, new RegExp(`\\nhb start: an older screen\\n${OLDER_RELEASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`));
});

test('hb report --flow gives each stage, its count, the tasks that moved since, and what waits on a person', () => {
  const read = (args) => (args[0] === 'list' ? { tasks: [{ id: 'A-1', stage: 'READY' }, { id: 'A-2', stage: 'READY' }, { id: 'A-3', stage: 'DONE' }] }
    : args[0] === 'history' ? { history: [{ task: 'A-2', at: '2026-11-11T10:00:00Z' }, { task: 'A-3', at: '2026-11-01T00:00:00Z' }] }
      : { decisions: [{ task: 'A-1', kind: 'po-approval' }, { task: 'A-2', kind: 'owner-question' }] });
  const f = flowOf('/nowhere', { since: '2026-11-10T00:00:00Z', read });
  assert.deepEqual(f.stages.find((s) => s.stage === 'READY'), { stage: 'READY', count: 2, tasks: ['A-1', 'A-2'], moved: ['A-2'] });
  assert.deepEqual(f.stages.find((s) => s.stage === 'DONE').moved, []);
  assert.match(flowText(f), /\n {2}READY +2 {2}moved: A-2\n/);
  assert.match(flowText(f), /waiting on a person: A-1 po-approval, A-2 owner-question\n/);
  assert.match(flowText(f), /\n {2}A-2 owner-question: write the decision on the question's line in the task file under backlog\/tasks\/ in the backlog checkout, tick it and run hb task save A-2 --as the owner or PO; no new version is made$/);
});

test('hb start in a folder with no harness prints the setup route', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-start-none-'));
  const res = spawnSync(process.execPath, [HB, 'start', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  // Whoever reads this has hb already: the setup guide asked where hb is kept before it was installed.
  assert.match(res.stdout, /^no harness yet\n {2}run hb init \(--local-remote if there is no origin\), then hb apply --as <host>:<name>\n/);
  // The import writes people into roles, so the person runs it as themselves.
  assert.match(res.stdout, /the person then imports a Markdown task list one time, as themselves, .*\(an agent shows them the line\): hb task migrate .* --as human:<name>\n/);
});

test('a take-back names the reviewed commit and reason and keeps that task out of other landing commands', () => {
  const { project } = twoAtVerify(), as = 'claude:coord';
  const head = task(project, ['status', 'DH-1', '--json']).reviewedHead;
  task(project, ['land-yes', `DH-1@${head}`], { as });
  task(project, ['land-yes', 'DH-1', '--take-back', '--reason', 'a doubt'], { as });
  const own = task(project, ['next-step', 'DH-1'], { as }), other = task(project, ['next-step', 'DH-2'], { as });
  assert.match(own, /taken back.*a doubt/);
  assert.ok(own.includes(`hb task land-yes DH-1@${head} --as ${as}`), own);
  assert.doesNotMatch(own, /hb lane prep DH-1/);
  assert.match(other, /^next: hb lane prep DH-2$/m);
});
