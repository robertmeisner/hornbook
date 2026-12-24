import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseTask, sectionHashes } from '../components/backlog/lib/format.mjs';
import { validateReceipt } from '../components/backlog/lib/state.mjs';
import { fixtures, gate, git, makeProject, run, snapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const recheck = (project, findings, { as = 'codex:rev', env = { HB_SESSION: 's-rev' } } = {}) =>
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'task', findings })], { as, env });

const stageOf = (project) => task(project, ['status', 'DH-1', '--json']).stage;
const reasons = (project) => gate(project, 'DH-1', 'READY').reasons.join('\n');

// A backlog imported whole: a READY task with no receipts but its migration, so its admission is the only evidence.
const migrated = () => snapshot('migrated ready', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const md = path.join(p.root, 'legacy.md');
  fs.writeFileSync(md, '## DH-1: Legacy work\n\n- **Outcome:** it worked.\n');
  task(p.project, ['migrate', md, '--stage', 'DH-1=READY', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  return p;
});

test('a same-version recheck with a material finding moves READY back, blocks it, and the PO restores it after adjudication', () => {
  const { project } = fixtures.ready();
  assert.equal(stageOf(project), 'READY');
  recheck(project, [{ id: 'S1', severity: 'blocker', text: 'the scope is too broad' }]);
  // The write is recorded, not refused: READY falls to REFINING until the finding is adjudicated.
  assert.equal(stageOf(project), 'REFINING');
  assert.match(reasons(project), /unadjudicated material findings: .*S1/);

  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const receipt = history.find((r) => r.type === 'recheck').receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions: [{ receipt, finding: 'S1', disposition: 'accepted', note: 'scope tightened' }] })], { as: 'claude:coord' });
  assert.doesNotMatch(reasons(project), /unadjudicated/);
  // The approval recorded before the recheck predates the adjudication, so the PO decides again.
  assert.match(reasons(project), /PO approval predates the last adjudication/);
  task(project, ['ready', 'DH-1', '--channel', 'chat: recheck adjudicated'], { as: 'human:robert' });
  assert.equal(stageOf(project), 'READY');
});

test('a should finding of an independent recheck is advice: READY stays, the finding is listed as advice, and a blocker still blocks (DH-726)', () => {
  const { project } = fixtures.ready();
  recheck(project, [{ id: 'A1', severity: 'should', text: 'consider a clearer title' }]);
  assert.equal(stageOf(project), 'READY');
  assert.doesNotMatch(reasons(project), /unadjudicated/);
  const listed = task(project, ['findings', 'DH-1', '--subject', 'task', '--json']);
  assert.deepEqual([listed.findings, listed.advice.map((f) => f.id)], [[], ['A1']]);
  assert.match(task(project, ['findings', 'DH-1', '--subject', 'task']), /advice\s+\S+#A1 consider a clearer title/);
  assert.match(task(project, ['next-step', 'DH-1'], { as: 'claude:coord' }), /1 should finding\(s\) are advice/);
  recheck(project, [{ id: 'B1', severity: 'blocker', text: 'the scope is wrong' }]);
  assert.equal(stageOf(project), 'REFINING');
  assert.match(reasons(project), /unadjudicated material findings: .*B1/);
  assert.doesNotMatch(reasons(project), /A1/);
});

test('a recheck of the current version with no material finding leaves READY in place', () => {
  const { project } = fixtures.ready();
  recheck(project, [{ id: 'N1', severity: 'nit', text: 'a wording nit' }]);
  assert.equal(stageOf(project), 'READY');
  assert.doesNotMatch(reasons(project), /unadjudicated/);
});

test("a drafter's recheck of its own version does not count", () => {
  const { project } = fixtures.ready();
  // claude:coord saved the current version, so its draft receipt marks it as the drafter.
  recheck(project, [{ id: 'S2', severity: 'blocker', text: 'my own review' }], { as: 'claude:coord' });
  assert.equal(stageOf(project), 'READY');
  assert.doesNotMatch(reasons(project), /unadjudicated/);
});

test('a migrated READY task keeps its admission without a finding on its version', () => {
  const { project } = migrated();
  assert.equal(stageOf(project), 'READY');
  recheck(project, [{ id: 'N1', severity: 'nit', text: 'a nit on legacy work' }]);
  assert.equal(stageOf(project), 'READY');
  // The migration is the version's recorded author, so its own recheck does not count either.
  recheck(project, [{ id: 'S3', severity: 'blocker', text: 'self review of the migration' }], { as: 'claude:coord' });
  assert.equal(stageOf(project), 'READY');
});

test('a migrated READY admission stops while an independent recheck holds an open material finding', () => {
  const { project } = migrated();
  assert.equal(stageOf(project), 'READY');
  recheck(project, [{ id: 'S4', severity: 'blocker', text: 'the legacy scope is unsound' }]);
  // The recheck is recorded; the admission stops and the task falls to REFINING until the finding is adjudicated.
  assert.equal(stageOf(project), 'REFINING');
  const ready = gate(project, 'DH-1', 'READY');
  assert.equal(ready.ok, false);
  assert.equal(ready.legacy, undefined);
});

test('a SIZE blocker in a same-version recheck blocks READY like any other material finding', () => {
  const { project } = fixtures.ready();
  const size = { id: 'SIZE', severity: 'blocker', text: 'the task text is over its size budget' };
  recheck(project, [size]);
  assert.equal(stageOf(project), 'REFINING');
  assert.match(reasons(project), /unadjudicated material findings: .*SIZE/);
  const receipt = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'recheck').receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions: [{ receipt, finding: 'SIZE', disposition: 'accepted', note: 'task split' }] })], { as: 'claude:coord' });
  assert.doesNotMatch(reasons(project), /unadjudicated/);
});

// --- which earlier task findings are open (DH-684), one test per row of the rule table ---
// Every material finding a Grill or task recheck recorded, at any version and in any run, is open until an adjudication
// decides it or a later reviewer result of a workflow round, for the current version, names it in `rechecked` by its
// full reference and does not report its id again. Nothing else settles one.

const RUN = 'run-684';
const versionOf = (project) => task(project, ['status', 'DH-1', '--json']).version;
// A groom run's receipt for one reviewer and round, as the host records it from the round files.
const groomReceipt = (project, reviewer, round, findings, extra = {}, run = RUN) => ({
  type: round === 1 ? 'grill' : 'recheck', ...(round > 1 && { subject: 'task' }), task: 'DH-1', run, node: `${reviewer}-r${round}`, role: 'reviewer',
  actor: { kind: 'agent', id: `archon:${run}:${reviewer}-r${round}`, host: 'archon', model: 'unknown', session: run },
  taskVersion: versionOf(project), findings, round, ...extra,
});
const batch = (project, receipts, opts = {}) => task(project, ['record-batch', '--file', writeJsonFile(tmp(), 'b.json', { receipts })], { as: 'claude:coord', ...opts });
// Each call changes the Description, so the task gets a new version.
const redraft = (project) => {
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/Do DH-1[^\n]*/, (line) => `${line} Redrafted.`));
  task(project, ['save', 'DH-1'], { as: 'claude:coord' });
};
// Who recorded a receipt: the node of a groom run (prefixed with the run when it is not RUN), or "hand".
const labelOf = (r) => (r.actor?.id?.startsWith('archon:') ? r.actor.id.slice('archon:'.length).replace(`${RUN}:`, '') : 'hand');
const history = (project) => task(project, ['history', '--task', 'DH-1', '--json']).history;
// The open task findings as "<id>@<who recorded it>", as hb task findings lists them.
const openFindings = (project) => {
  const labels = new Map(history(project).map((r) => [r.receipt, labelOf(r)]));
  return task(project, ['findings', 'DH-1', '--subject', 'task', '--json']).findings.map((f) => `${f.finding}@${labels.get(f.receipt)}`).sort();
};
// A finding's two full references: its receipt on the ledger, and the name the gate gives it inside its own run.
const ledgerRef = (project, id, label) => `${history(project).find((r) => labelOf(r) === label && r.type !== 'draft').receipt}#${id}`;
const inRun = (node, id, run = RUN) => `run:${run}:${node}#${id}`;
const blocker = (id) => ({ id, severity: 'blocker', text: `${id} is open` });
// Round 1 of a groom: both reviewers find something in the first draft.
const grilled = () => snapshot('grilled 684', () => {
  const p = fixtures.tasks(1);
  batch(p.project, [groomReceipt(p.project, 'grill-structure', 1, [blocker('S1')]), groomReceipt(p.project, 'grill-risk', 1, [blocker('R1')])]);
  return p;
});

test('first groom: every material finding of round 1 is open and blocks READY', () => {
  const { project } = grilled();
  assert.deepEqual(openFindings(project), ['R1@grill-risk-r1', 'S1@grill-structure-r1']);
  assert.match(reasons(project), /unadjudicated material findings: [^\n]*#S1/);
  assert.match(reasons(project), /unadjudicated material findings: [^\n]*#R1/);
});

test('continuing round: a finding leaves the list only when a reviewer names its full reference; silence and a bare id settle nothing', () => {
  const { project } = grilled();
  redraft(project);
  // Any reviewer of the round may name what the gate showed it: here the risk reviewer names the structure finding.
  // The structure reviewer names R1 by its bare id, which is no reference, and the risk reviewer is silent on R1.
  batch(project, [groomReceipt(project, 'grill-structure', 2, [], { rechecked: ['R1'] }), groomReceipt(project, 'grill-risk', 2, [], { rechecked: [inRun('grill-structure-r1', 'S1')] })]);
  assert.deepEqual(openFindings(project), ['R1@grill-risk-r1']);
  assert.doesNotMatch(reasons(project), /#S1/);
});

test('redraft: what a reviewer of an earlier version named is open again until a reviewer of the new version names it', () => {
  const { project } = grilled();
  redraft(project);
  const both = [inRun('grill-structure-r1', 'S1'), inRun('grill-risk-r1', 'R1')];
  batch(project, [groomReceipt(project, 'grill-structure', 2, [], { rechecked: both })]);
  assert.deepEqual(openFindings(project), []);
  redraft(project);
  assert.deepEqual(openFindings(project), ['R1@grill-risk-r1', 'S1@grill-structure-r1']);
  batch(project, [groomReceipt(project, 'grill-risk', 3, [], { rechecked: both })]);
  assert.deepEqual(openFindings(project), []);
});

test('restart as a new run: the new run\'s round-1 Grill is no cut-off, and it names the earlier findings by their ledger reference', () => {
  const { project } = grilled();
  redraft(project);
  // Run B's round 1 is recorded as a Grill. It names S1 by the reference the gate carried, raises R7, and is silent on R1.
  batch(project, [groomReceipt(project, 'grill-structure', 1, [], { rechecked: [ledgerRef(project, 'S1', 'grill-structure-r1')] }, 'run-b'), groomReceipt(project, 'grill-risk', 1, [blocker('R7')], {}, 'run-b')]);
  assert.deepEqual(openFindings(project), ['R1@grill-risk-r1', 'R7@run-b:grill-risk-r1']);
});

test('text returning to an earlier version: what was settled on other text opens again, and what was raised in between stays', () => {
  const { project } = grilled();
  const file = taskPath(project, 'DH-1');
  const original = fs.readFileSync(file, 'utf8');
  const first = versionOf(project);
  redraft(project);
  batch(project, [groomReceipt(project, 'grill-structure', 2, [blocker('S5')], { rechecked: [inRun('grill-structure-r1', 'S1'), inRun('grill-risk-r1', 'R1')] })]);
  assert.deepEqual(openFindings(project), ['S5@grill-structure-r2']);
  fs.writeFileSync(file, original);
  task(project, ['save', 'DH-1'], { as: 'claude:coord' });
  assert.equal(versionOf(project), first);
  assert.deepEqual(openFindings(project), ['R1@grill-risk-r1', 'S1@grill-structure-r1', 'S5@grill-structure-r2']);
  // Round 3 on the old text names S5 and R1 again; S1 stays open.
  batch(project, [groomReceipt(project, 'grill-structure', 3, [], { rechecked: [inRun('grill-structure-r2', 'S5'), inRun('grill-risk-r1', 'R1')] })]);
  assert.deepEqual(openFindings(project), ['S1@grill-structure-r1']);
});

test('a recheck recorded by hand settles nothing, and its own finding stays open until a reviewer names it', () => {
  const { project } = grilled();
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'task', findings: [blocker('H1')], rechecked: [inRun('grill-structure-r1', 'S1'), inRun('grill-risk-r1', 'R1')] })], { as: 'codex:rev', env: { HB_SESSION: 's-rev' } });
  assert.deepEqual(openFindings(project), ['H1@hand', 'R1@grill-risk-r1', 'S1@grill-structure-r1']);
  // A run and a round node typed into a hand recheck do not make it a round's result: its actor is not that node's.
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'task', run: 'typed-run', node: 'grill-structure-r2', findings: [], rechecked: [inRun('grill-structure-r1', 'S1'), ledgerRef(project, 'S1', 'grill-structure-r1')] })], { as: 'codex:rev', env: { HB_SESSION: 's-rev' } });
  assert.deepEqual(openFindings(project), ['H1@hand', 'R1@grill-risk-r1', 'S1@grill-structure-r1']);
  // A later reviewer names the hand recheck's finding by its receipt.
  batch(project, [groomReceipt(project, 'grill-structure', 2, [], { rechecked: [ledgerRef(project, 'H1', 'hand')] })]);
  assert.deepEqual(openFindings(project), ['R1@grill-risk-r1', 'S1@grill-structure-r1']);
});

test('two reviewers using the same id: two findings, each settled only by its own reference', () => {
  const p = fixtures.tasks(1);
  batch(p.project, [groomReceipt(p.project, 'grill-structure', 1, [blocker('X1')]), groomReceipt(p.project, 'grill-risk', 1, [blocker('X1')])]);
  redraft(p.project);
  batch(p.project, [groomReceipt(p.project, 'grill-structure', 2, [], { rechecked: [inRun('grill-structure-r1', 'X1')] })]);
  assert.deepEqual(openFindings(p.project), ['X1@grill-risk-r1']);
});

test('a finding reported again under its id is not settled by naming it; the new copy is open too', () => {
  const { project } = grilled();
  redraft(project);
  // The gate's own mechanical finding has the same id in every round, so a reviewer that still observes it reports it
  // again under that id, and the earlier one stays open.
  batch(project, [groomReceipt(project, 'grill-structure', 2, [blocker('S1')], { rechecked: [inRun('grill-structure-r1', 'S1')] })]);
  assert.deepEqual(openFindings(project), ['R1@grill-risk-r1', 'S1@grill-structure-r1', 'S1@grill-structure-r2']);
});

test('adjudication still decides a finding from a receipt of an older version', () => {
  const { project } = grilled();
  redraft(project);
  batch(project, [groomReceipt(project, 'grill-structure', 2, [], { rechecked: [] })]);
  const dispositions = ['S1', 'R1'].map((finding) => ({ receipt: ledgerRef(project, finding, finding === 'S1' ? 'grill-structure-r1' : 'grill-risk-r1').split('#')[0], finding, disposition: 'rejected', note: 'already addressed' }));
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions })], { as: 'claude:coord' });
  assert.deepEqual(openFindings(project), []);
  task(project, ['ready', 'DH-1', '--channel', 'chat: approved'], { as: 'human:robert' });
  assert.equal(stageOf(project), 'READY');
});

// An approval an earlier release recorded without this rule: a copy of the task's approval, committed to the ledger.
function earlierApproval(p) {
  const approval = history(p.project).find((r) => r.type === 'po-decision').receipt;
  const dir = path.join(tmp(), 'ledger');
  git(path.dirname(dir), 'clone', '-q', '-b', 'hb/backlog', p.remote, dir);
  fs.copyFileSync(path.join(dir, approval), path.join(dir, 'receipts/DH-1/zz-po-decision-earlier-release.json'));
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'an approval recorded by an earlier release');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
}

test('an approval of the current version stands for what was recorded before it, until the version changes; a new approval needs an empty list', () => {
  const p = fixtures.ready();
  // A recheck of the approved version finds S1: READY falls back until S1 is decided.
  batch(p.project, [groomReceipt(p.project, 'grill-structure', 2, [blocker('S1')])]);
  assert.equal(stageOf(p.project), 'REFINING');
  // The gate on the written model would no longer see S1, so hb task ready reads the list before it writes.
  const refused = run(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: 'human:robert' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /DH-1 is not READY: unadjudicated material findings: receipts\/DH-1\/\S+#S1/);
  earlierApproval(p);
  assert.equal(stageOf(p.project), 'READY');
  assert.deepEqual(openFindings(p.project), []);
  // An adjudication after the approval ends it: the approval predates it, and what was recorded before shows again.
  batch(p.project, [groomReceipt(p.project, 'grill-structure', 3, [blocker('T1')])]);
  assert.deepEqual(openFindings(p.project), ['T1@grill-structure-r3']);
  task(p.project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions: [{ receipt: ledgerRef(p.project, 'T1', 'grill-structure-r3').split('#')[0], finding: 'T1', disposition: 'rejected', note: 'addressed' }] })], { as: 'claude:coord' });
  assert.deepEqual(openFindings(p.project), ['S1@grill-structure-r2']);
});

test('a version that is only a draft keeps its finding open, also for a migrated READY task, whose admission stops', () => {
  const p = migrated();
  const draft = 'd'.repeat(64);
  // A groom run recorded round 1 on its draft and then a recheck of the migrated text, and was never applied.
  const r1 = { ...groomReceipt(p.project, 'grill-structure', 1, [blocker('S1')]), taskVersion: draft };
  const drafted = { type: 'draft', task: 'DH-1', run: RUN, node: 'draft-r1', role: 'drafter', taskVersion: draft, actor: { ...r1.actor, id: `archon:${RUN}:draft-r1`, session: `${RUN}-draft` } };
  batch(p.project, [drafted, r1, groomReceipt(p.project, 'grill-structure', 2, [], { rechecked: [] })]);
  assert.deepEqual(openFindings(p.project), ['S1@grill-structure-r1']);
  assert.equal(stageOf(p.project), 'REFINING');
});

test('a fast-lane task lists its Grill findings and cannot be approved while they are open', () => {
  const p = fixtures.tasks(1);
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  batch(p.project, [groomReceipt(p.project, 'grill-structure', 1, [blocker('S1')])]);
  task(p.project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  assert.deepEqual(openFindings(p.project), ['S1@grill-structure-r1']);
  const refused = run(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: 'human:robert' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /DH-1 is not READY: [^\n]*unadjudicated material findings: receipts\/DH-1\/\S+#S1/);
});

test('observations are printed with the findings and at approval, and never block', () => {
  const { project } = fixtures.tasks(1);
  const observations = [{ criterion: '#1 It works', intent: 'change', result: 'pass', evidence: 'test/it.test.mjs passes at the baseline' }];
  batch(project, [groomReceipt(project, 'grill-structure', 1, [], { observations })]);
  const listed = task(project, ['findings', 'DH-1', '--subject', 'task', '--json']);
  assert.deepEqual(listed.findings, []);
  assert.deepEqual(listed.observations.map(({ criterion, outcome, evidence }) => [criterion, outcome, evidence]), [['#1 It works', 'potentially delivered: it already passes at the baseline', 'test/it.test.mjs passes at the baseline']]);
  const lines = /1 observation\(s\) recorded beside the findings \(information, never blocking\):\nobservation \S+ #1 It works: potentially delivered: it already passes at the baseline; test\/it\.test\.mjs passes at the baseline\n/;
  assert.match(task(project, ['findings', 'DH-1', '--subject', 'task']), new RegExp(`^no open material task findings\\n${lines.source}$`));
  // The PO reads the same lines when approving; the approval goes through.
  const ready = run(project, ['ready', 'DH-1', '--channel', 'chat: approved'], { as: 'human:robert' });
  assert.equal(ready.status, 0, ready.stderr);
  assert.match(ready.stderr, new RegExp(`note: DH-1: ${lines.source}`));
  assert.equal(stageOf(project), 'READY');
});

test('a task grill or recheck receipt may carry observations, and a malformed list is refused', () => {
  const { project } = fixtures.tasks(1);
  const observations = [{ criterion: '#1 It works', intent: 'change', result: 'fail', evidence: 'ran the check' }];
  batch(project, [groomReceipt(project, 'grill-structure', 1, [], { observations })]);
  const { receipt } = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill');
  assert.deepEqual(JSON.parse(git(project, 'show', `origin/hb/backlog:${receipt}`)).observations, observations);
  assert.deepEqual(openFindings(project), []);
  const problems = (extra) => validateReceipt({ ...groomReceipt(project, 'grill-risk', 2, []), at: 'now', harness: 'x', ...extra });
  assert.deepEqual(problems({ observations }), []);
  assert.deepEqual(problems({ observations: [{ ...observations[0], result: 'maybe' }] }), ['malformed observations']);
  assert.deepEqual(problems({ observations: 'none' }), ['malformed observations']);
  // Observations belong to a task grill or task recheck only.
  assert.deepEqual(problems({ subject: 'code', head: 'a'.repeat(40), observations }), ['malformed observations']);
  // The same holds for the list of rechecked finding ids.
  assert.deepEqual(problems({ rechecked: ['S1'] }), []);
  assert.deepEqual(problems({ rechecked: [''] }), ['malformed rechecked list']);
  assert.deepEqual(problems({ subject: 'code', head: 'a'.repeat(40), rechecked: ['S1'] }), ['malformed rechecked list']);
});

// DH-728: the PO answers an open task finding with one dated note and an `answer` receipt.
const answerFixture = () => {
  const { project } = fixtures.ready();
  recheck(project, [{ id: 'S1', severity: 'blocker', text: 'which of the two stores?' }]);
  const receipt = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'recheck').receipt;
  return { project, ref: `${receipt}#S1`, receipt };
};
const answer = (project, ref, as, text = 'the file store') => run(project, ['lesson', text, '--task', 'DH-1', '--answers', ref], { as });
const types = (project) => task(project, ['history', '--task', 'DH-1', '--json']).history.map((r) => r.type);

test('the PO answers an open task finding: a dated note and an answer receipt settle it, and the earlier approval stands', () => {
  const { project, ref } = answerFixture();
  assert.equal(stageOf(project), 'REFINING');
  const adjudications = () => types(project).filter((x) => x === 'adjudication').length;
  const adjudicated = adjudications();
  const done = answer(project, ref, 'human:robert');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(stageOf(project), 'READY');
  assert.doesNotMatch(reasons(project), /unadjudicated|predates/);
  const t = task(project, ['show', 'DH-1', '--json']);
  assert.match(t.sections.notes, new RegExp(`- \\d{4}-\\d{2}-\\d{2}: PO answer to ${ref.replace(/[.#]/g, '\\$&')}: the file store`));
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  assert.equal(history.filter((r) => r.type === 'answer').length, 1);
  assert.equal(adjudications(), adjudicated);
  assert.deepEqual(t.derived.open.task, []);
});

test('an answer by someone who is neither PO nor delegate, or to a ref that is no open task finding, is refused and writes nothing', () => {
  const { project, ref } = answerFixture();
  const before = types(project).length;
  const notes = () => task(project, ['show', 'DH-1', '--json']).sections.notes;
  const notesBefore = notes();
  for (const [r, as, pattern] of [[ref, 'claude:coord', /only the PO/], [ref, 'codex:rev', /only the PO/], ['receipts/DH-1/nope.json#S1', 'human:robert', /names no open task finding/], [`${ref.split('#')[0]}#S9`, 'human:robert', /names no open task finding/]]) {
    const res = answer(project, r, as);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, pattern);
  }
  assert.equal(types(project).length, before);
  assert.equal(notes(), notesBefore);
  assert.equal(stageOf(project), 'REFINING');
  // A finding already answered is no longer open, and a hand-typed marker or a bare --answers is refused too.
  assert.equal(answer(project, ref, 'human:robert').status, 0);
  assert.match(answer(project, ref, 'human:robert').stderr, /names no open task finding/);
  assert.match(run(project, ['lesson', 'PO answer to x: fine', '--task', 'DH-1'], { as: 'human:robert' }).stderr, /only its command records it/);
  assert.match(run(project, ['lesson', 'x', '--answers', ref], { as: 'human:robert' }).stderr, /usage: lesson/);
});

test('a PO delegate may answer; a lesson without --answers writes only the note line', () => {
  const { project, ref } = answerFixture();
  task(project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'claude:coord', '--channel', 'chat: robert'], { as: 'human:robert' });
  assert.equal(answer(project, ref, 'claude:coord').status, 0);
  const before = types(project);
  task(project, ['lesson', 'a plain lesson', '--task', 'DH-1'], { as: 'claude:coord' });
  assert.deepEqual(types(project), before);
  assert.match(task(project, ['show', 'DH-1', '--json']).sections.notes, /a plain lesson/);
});

test('the answer receipt needs the finding receipt and id, and the notes the builder reads call a PO answer line binding guidance', () => {
  const base = { task: 'DH-1', type: 'answer', at: '2026-11-12T00:00:00Z', actor: { id: 'human:robert', kind: 'human', host: 'h', session: 's', model: 'm' }, role: 'po', harness: 'x', receipt: 'receipts/DH-1/a.json', finding: 'S1' };
  assert.deepEqual(validateReceipt(base), []);
  assert.deepEqual(validateReceipt({ ...base, finding: '' }), ['missing finding', 'an answer names the finding receipt and id']);
  assert.ok(/starts \\?`PO answer to\\?` is the product owner's answer to a finding and is binding guidance, within the criteria/.test(fs.readFileSync(new URL('../components/workflows/.shared/gate.mjs', import.meta.url), 'utf8')));
});

// A finding cites a task section, and a round records a hash of each section it saw (DH-727): a text change reopens
// only what cites a changed section, and a PO's own version with no blocker open needs no new recheck.
const sectionsOf = (project) => sectionHashes(parseTask(fs.readFileSync(taskPath(project, 'DH-1'), 'utf8')));
// Changes one section's text; `as` is who saves the new version.
const edit = (project, from, to, as = 'claude:coord') => {
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));
  task(project, ['save', 'DH-1'], { as });
};
const cited = (id, section) => ({ ...blocker(id), ...(section && { section }) });
// Round 1 finds S1 on the scope and R1 on the acceptance criteria; round 2, on a redrafted description, names both resolved.
const settledOnSections = () => {
  const p = fixtures.tasks(1);
  batch(p.project, [groomReceipt(p.project, 'grill-structure', 1, [cited('S1', 'scope')]), groomReceipt(p.project, 'grill-risk', 1, [cited('R1', 'acceptance')])]);
  redraft(p.project);
  batch(p.project, [groomReceipt(p.project, 'grill-structure', 2, [], { rechecked: [inRun('grill-structure-r1', 'S1'), inRun('grill-risk-r1', 'R1')], sections: sectionsOf(p.project) })]);
  assert.deepEqual(openFindings(p.project), []);
  return p;
};

test('validateReceipt accepts a finding section and a sections map, and refuses an unknown key or a malformed hash', () => {
  const p = fixtures.tasks(1);
  const ok = groomReceipt(p.project, 'grill-structure', 1, [cited('S1', 'dod')], { sections: sectionsOf(p.project) });
  const full = (r) => validateReceipt({ ...r, at: 'now', harness: 'h', actor: { ...r.actor, kind: 'agent' } });
  assert.deepEqual(full(ok), []);
  assert.match(full({ ...ok, findings: [cited('S1', 'paths')] }).join(), /finding section must be one of/);
  assert.match(full({ ...ok, sections: { ...ok.sections, paths: 'a'.repeat(64) } }).join(), /malformed sections/);
  assert.match(full({ ...ok, sections: { scope: 'xyz' } }).join(), /malformed sections/);
  assert.match(full({ ...ok, sections: { scope: 7 } }).join(), /malformed sections/);
});

test('after a text change to one section, a finding on another, unchanged section stays settled; one on the changed section opens again', () => {
  const { project } = settledOnSections();
  edit(project, 'The change.', 'The change, narrower.');
  assert.deepEqual(openFindings(project), ['S1@grill-structure-r1']);
  assert.match(reasons(project), /#S1/);
  assert.doesNotMatch(reasons(project), /#R1/);
});

test('a finding with no section, or whose section the settling receipt did not record, is open again after any version change', () => {
  for (const [label, findings, hashes] of [['no section', [cited('S1'), cited('R1')], sectionsOf], ['sections without the cited ones', [cited('S1', 'scope'), cited('R1', 'acceptance')], (project) => ({ description: sectionsOf(project).description })]]) {
    const p = fixtures.tasks(1);
    batch(p.project, [groomReceipt(p.project, 'grill-structure', 1, [findings[0]]), groomReceipt(p.project, 'grill-risk', 1, [findings[1]])]);
    redraft(p.project);
    batch(p.project, [groomReceipt(p.project, 'grill-structure', 2, [], { rechecked: [inRun('grill-structure-r1', 'S1'), inRun('grill-risk-r1', 'R1')], sections: hashes(p.project) })]);
    assert.deepEqual(openFindings(p.project), [], label);
    // Only the description changes, and nothing here cites it.
    redraft(p.project);
    assert.deepEqual(openFindings(p.project), ['R1@grill-risk-r1', 'S1@grill-structure-r1'], label);
  }
});

test('a version by the PO with no blocker open passes READY without a new recheck, and the same change by another actor still needs one', () => {
  const byPo = settledOnSections();
  edit(byPo.project, 'Do DH-1.', 'Do DH-1, again.', 'human:robert');
  assert.deepEqual(openFindings(byPo.project), []);
  assert.doesNotMatch(reasons(byPo.project), /recheck/);
  const byOther = settledOnSections();
  edit(byOther.project, 'Do DH-1.', 'Do DH-1, again.');
  assert.match(reasons(byOther.project), /the current version differs from the grilled one and has no recheck/);
  // An open blocker takes the exemption away: the PO's edit of the cited section reopens S1.
  const open = settledOnSections();
  edit(open.project, 'The change.', 'The change, narrower.', 'human:robert');
  assert.match(reasons(open.project), /no recheck/);
});

// The note lines of an approval, which has to pass, about parts no independent reviewer has read (DH-2685).
const unreadNotes = (project) => {
  const ready = run(project, ['ready', 'DH-1', '--channel', 'chat: approved'], { as: 'human:robert' });
  assert.equal(ready.status, 0, ready.stderr);
  return ready.stderr.split('\n').filter((l) => l.startsWith('note: DH-1:') && l.includes('independent reviewer'));
};

test('an approval names the parts that only their author has read', () => {
  const { project } = settledOnSections();
  edit(project, 'Do DH-1.', 'Do DH-1, again.', 'human:robert');
  const notes = unreadNotes(project);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /: Description;/);
  assert.doesNotMatch(notes[0], /Scope|Excluded|Acceptance Criteria|Definition of Done|Implementation Plan|paths|environment/);
  assert.match(notes[0], /hb task record DH-1 recheck/);
});

test('an approval says nothing about unread parts when a reviewer read the version', () => {
  const { project } = settledOnSections();
  assert.deepEqual(unreadNotes(project), [], 'as reviewed');
  edit(project, 'Do DH-1.', 'Do DH-1, again.', 'human:robert');
  recheck(project, []);
  assert.deepEqual(unreadNotes(project), [], 'rechecked by hand');
  // Saved as a new version, so no path-change receipt joins it to the reviewed one.
  const versionNow = () => task(project, ['status', 'DH-1', '--json']).version;
  const before = versionNow();
  edit(project, '  - src/dh-1\n', '  - src/dh-1\n  - extra\n', 'human:robert');
  assert.notEqual(versionNow(), before);
  assert.deepEqual(unreadNotes(project), [], 'only the paths differ');
  edit(project, 'Do DH-1, again.', 'Do DH-1, once more.', 'human:robert');
  assert.equal(unreadNotes(project).length, 1, 'unread');
  edit(project, 'Do DH-1, once more.', 'Do DH-1, at last.', 'human:robert');
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  assert.deepEqual(unreadNotes(project), [], 'fast lane');
});

// Read from the gate, not written down here, so a change of either side alone fails.
test('the coordinator playbook names the recheck exemption of a PO\'s or PO delegate\'s own version while the READY gate has it', () => {
  const { project } = settledOnSections();
  task(project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: robert'], { as: 'human:robert' });
  const exempt = ['human:robert', 'claude:deputy'].every((as) => {
    edit(project, 'Do DH-1', 'Do DH-1 again', as);
    return !/recheck/.test(reasons(project));
  });
  // Whether the PO's own edit still needs a recheck once the coordinator gave both blockers of a groom this disposition.
  const waits = (disposition) => {
    const p = grilled().project;
    const dispositions = [['S1', 'grill-structure-r1'], ['R1', 'grill-risk-r1']].map(([finding, label]) => ({ receipt: ledgerRef(p, finding, label).split('#')[0], finding, disposition, note: 'weighed' }));
    task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions })], { as: 'claude:coord' });
    edit(p, 'Do DH-1', 'Do DH-1 again', 'human:robert');
    return /recheck/.test(reasons(p));
  };
  const playbook = fs.readFileSync(path.join(import.meta.dirname, '../components/delivery/skills/hb-delivery/coordinator-playbook.md'), 'utf8').split('\n');
  const [adjudicate, ready] = ['3. **Adjudicate.**', '4. **READY '].map((step) => playbook.find((l) => l.startsWith(step)));
  for (const [text, says, gate] of [
    [adjudicate, /`recheck`.*unless the PO or a recorded PO delegate saved it under their own name and no blocker still waits for a decision/, exempt],
    [adjudicate, /An accepted blocker counts as decided/, !waits('accepted')],
    [adjudicate, /A deferred blocker still waits/, waits('deferred')],
    [ready, /recheck where step 3 asks for one/, exempt],
  ]) assert.equal(says.test(text), gate, `${says}: ${text.slice(-900)}`);
});
