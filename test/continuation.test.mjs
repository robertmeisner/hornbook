import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { nextStep } from '../components/backlog/lib/next-step.mjs';
import { git } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'coordinator-continuation-'));
after(() => removeFolder(root));
const worktree = path.join(root, 'worktree');
fs.mkdirSync(worktree);
git(worktree, 'init', '-q', '-b', 'task-run');
const version = 'a'.repeat(64), run = '00000000-0000-4000-8000-000000000001';
const claim = { actor: { id: 'codex:builder' }, receipt: 'claim.json', baseline: 'b'.repeat(40) };
const questions = ['coordinator: interpret criterion 1', 'coordinator: perform the reserved action'];
let n = 0;
function fixture() {
  const project = path.join(root, String(++n)), artifacts = path.join(project, 'artifacts');
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.mkdirSync(artifacts);
  const write = (file, value) => fs.writeFileSync(path.join(project, file), JSON.stringify(value));
  const proof = { task: 'APP-1', version, actor: claim.actor.id, claimReceipt: claim.receipt, claimBaseline: claim.baseline, baseline: claim.baseline, release: 'test', branch: 'task-run' };
  const provenance = { ...proof, run, workflow: 'hornbook-task', criteriaSnapshot: { id: 'APP-1', version: version.slice(0, 12) } };
  const record = { run, status: 'failed', verdict: 'blocked', workingPath: worktree, provenance };
  const rows = [{ run, workflow: 'hornbook-task', deliveryLaunch: proof }, { run, workflow: 'hornbook-task', artifacts }];
  const journal = () => fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));
  journal();
  write('.harness/active.json', { release: 'test' });
  write('artifacts/run-record.json', record);
  write('artifacts/provenance.json', provenance);
  write('artifacts/implement-diagnostic.json', { blocked: true, coordinatorItems: questions });
  write('artifacts/implement-stop.json', { coordinatorItems: questions, remaining: questions });
  // Two --done answers keep the stop on the resume route; a criterion interpretation sends it to a fresh run (DH-1122).
  const decisions = [{ taskVersion: version, run, question: questions[0], done: 'Recorded at the named location.' },
    { taskVersion: version, run, question: questions[1], done: 'Completed at the named location.' }];
  const input = { id: 'APP-1', version, claim, decisions };
  const select = () => stoppedContinuation(project, input);
  return { project, artifacts, proof, provenance, record, rows, journal, write, input, select };
}

test('done decisions for every item select the existing run for an independent claimant', () => {
  const f = fixture(), continuation = f.select();
  assert.equal(continuation.action, 'resume');
  assert.equal(continuation.run, run);
  const step = nextStep({ id: 'APP-1', stage: 'REVIEW', actor: claim.actor.id, claimant: claim.actor.id, roles: new Set(['claimant']), continuation });
  assert.ok(step.lines.includes(`hb run --resume ${run} --as codex:builder`));
  assert.ok(step.lines.includes(`hb run --wait ${run} --as codex:builder`));
  assert.equal(step.lines.some((line) => /hb deliver|hb run hornbook-task/.test(line)), false);
});

const interpretation = { taskVersion: version, run, question: questions[0], criterion: 1, answer: 'Use the existing requirement.' };

test('a stop answered by a criterion interpretation and a done answer offers the claimant a fresh run, also on another release', () => {
  for (const release of ['test', 'new']) {
    const f = fixture();
    f.input.decisions[0] = interpretation;
    f.write('.harness/active.json', { release });
    const continuation = f.select();
    assert.equal(continuation.action, 'fresh', continuation.reason);
    assert.equal(continuation.nextAction, 'hb run hornbook-task --task APP-1 --as codex:builder');
    const step = nextStep({ id: 'APP-1', stage: 'REVIEW', actor: claim.actor.id, claimant: claim.actor.id, roles: new Set(['claimant']), continuation });
    assert.ok(step.lines.includes('hb run hornbook-task --task APP-1 --as codex:builder'), step.lines.join('\n'));
    assert.equal(step.lines.some((line) => /hb run --resume/.test(line)), false);
  }
  const spent = fixture();
  spent.input.decisions[0] = interpretation;
  spent.record.stopped = 'token limit'; spent.write('artifacts/run-record.json', spent.record);
  assert.equal(spent.select().action, 'blocked');
  assert.match(spent.select().reason, /spend-stopped/);
});

test('a later stop of the same claim after an interpreted stop continues by its own answers', () => {
  const f = fixture(), second = '00000000-0000-4000-8000-000000000002';
  f.input.decisions[0] = interpretation;
  const secondArtifacts = path.join(f.project, 'second');
  fs.cpSync(f.artifacts, secondArtifacts, { recursive: true });
  fs.writeFileSync(path.join(secondArtifacts, 'run-record.json'), JSON.stringify({ ...f.record, run: second }));
  fs.writeFileSync(path.join(secondArtifacts, 'provenance.json'), JSON.stringify({ ...f.provenance, run: second }));
  f.rows.push({ run: second, workflow: 'hornbook-task', deliveryLaunch: f.proof }, { run: second, workflow: 'hornbook-task', artifacts: secondArtifacts });
  f.journal();
  const pending = f.select();
  assert.equal(pending.action, 'blocked');
  assert.doesNotMatch(pending.reason, /more than one stopped source/);
  assert.match(pending.reason, /unanswered coordinator items/);
  f.input.decisions.push(...questions.map((question) => ({ taskVersion: version, run: second, question, done: 'Done again.' })));
  const resumed = f.select();
  assert.deepEqual([resumed.action, resumed.run], ['resume', second]);
});

test('a resumed stop that failed the commits gate with every item answered offers the claimant a fresh run', () => {
  const f = fixture();
  f.write('artifacts/implement-diagnostic.json', { blocked: true, coordinatorItems: questions, implementLeft: true });
  const continuation = f.select();
  assert.equal(continuation.action, 'fresh', continuation.reason);
  assert.equal(continuation.nextAction, 'hb run hornbook-task --task APP-1 --as codex:builder');
  const step = nextStep({ id: 'APP-1', stage: 'REVIEW', actor: claim.actor.id, claimant: claim.actor.id, roles: new Set(['claimant']), continuation });
  assert.ok(step.lines.includes('hb run hornbook-task --task APP-1 --as codex:builder'), step.lines.join('\n'));
  assert.equal(step.lines.some((line) => /hb run --resume/.test(line)), false);
});

test('a later stop of the same claim after a commits-gate stop sent to a fresh run continues by its own answers', () => {
  const f = fixture(), second = '00000000-0000-4000-8000-000000000002';
  const secondArtifacts = path.join(f.project, 'second');
  fs.cpSync(f.artifacts, secondArtifacts, { recursive: true });
  f.write('artifacts/implement-diagnostic.json', { blocked: true, coordinatorItems: questions, implementLeft: true });
  fs.writeFileSync(path.join(secondArtifacts, 'run-record.json'), JSON.stringify({ ...f.record, run: second }));
  fs.writeFileSync(path.join(secondArtifacts, 'provenance.json'), JSON.stringify({ ...f.provenance, run: second }));
  f.rows.push({ run: second, workflow: 'hornbook-task', deliveryLaunch: f.proof }, { run: second, workflow: 'hornbook-task', artifacts: secondArtifacts });
  f.journal();
  const pending = f.select();
  assert.equal(pending.action, 'blocked');
  assert.doesNotMatch(pending.reason, /more than one stopped source/);
  assert.match(pending.reason, /unanswered coordinator items/);
  f.input.decisions.push(...questions.map((question) => ({ taskVersion: version, run: second, question, done: 'Done again.' })));
  const resumed = f.select();
  assert.deepEqual([resumed.action, resumed.run], ['resume', second]);
});

test('an answer for another run, item or version cannot answer the stop; notes cannot answer it', () => {
  for (const patch of [{ run: 'other-run' }, { question: `${questions[0]} ` }, { taskVersion: 'old-version' }]) {
    const f = fixture();
    f.input.decisions[0] = { ...f.input.decisions[0], ...patch };
    const result = f.select();
    assert.equal(result.action, 'blocked');
    assert.match(result.reason, /unanswered coordinator items/);
    assert.doesNotMatch(result.nextAction, /hornbook-task|--resume/);
  }
  const f = fixture();
  f.input.decisions = [];
  f.input.notes = 'All items answered.';
  assert.equal(f.select().action, 'blocked');
});

// DH-2860: hb run --check writes the record of such a pause and a journal line with the verdict `paused` together. Stop files
// beside them belong to an earlier pause of the same run.
test('a build paused on a usage limit names the commands that resume it or give it up, with or without earlier stop files', () => {
  const checked = { run, workflow: 'hornbook-task', verdict: 'paused' };
  const paused = (f) => {
    f.write('artifacts/run-record.json', { ...f.record, status: 'paused', verdict: 'paused', quotaPaused: true });
    f.rows.push({ run, quotaStop: { state: 'paused' } }, checked);
    f.journal();
    return f;
  };
  const answered = paused(fixture()), open = paused(fixture()), none = paused(fixture());
  open.input.decisions = [];
  for (const file of ['implement-stop.json', 'implement-diagnostic.json']) fs.rmSync(path.join(none.artifacts, file));
  const again = paused(fixture());
  again.rows.push({ run, recovery: 'resume', state: 'started' });
  again.journal();
  assert.match(again.select().reason, /attempt is already recorded/, 'a resumed run that has not paused again');
  again.rows.push({ run, quotaStop: { state: 'paused' } }, checked);
  again.journal();
  for (const [name, f] of Object.entries({ answered, open, none, again })) {
    const continuation = f.select();
    assert.equal(continuation?.action, 'blocked', name);
    assert.match(continuation.reason, /paused on a provider usage limit/, name);
    const { lines } = nextStep({ id: 'APP-1', stage: 'IMPLEMENTING', actor: claim.actor.id, claimant: claim.actor.id, roles: new Set(['claimant']), continuation });
    const text = lines.join('\n');
    assert.match(text, new RegExp(`hb run --resume ${run} --as codex:builder; or .*hb run --cancel ${run} --as `), name);
    assert.doesNotMatch(text, /hb ui|coordinator:/, name);
  }
  none.rows.push({ run, verdict: 'interrupted' });
  none.journal();
  assert.equal(none.select(), null, 'a run given up since then');
});

test('a changed task version names the fresh route without resuming the old run', () => {
  const f = fixture();
  f.input.version = 'c'.repeat(64);
  assert.equal(f.select().action, 'fresh');
  assert.match(f.select().reason, /current READY and claim gates/);
  assert.equal(f.select().nextAction, 'hb run hornbook-task --task APP-1 --as codex:builder');
});

test('ambiguous, stale, missing and ineligible evidence names recovery and never a new build', () => {
  const cases = [
    (f) => { f.rows.push({ ...f.rows[0], run: 'another-run' }, { ...f.rows[1], run: 'another-run' }); f.journal(); },
    (f) => { f.proof.claimReceipt = 'reclaimed.json'; f.journal(); },
    (f) => { f.write('.harness/active.json', null); },
    (f) => { f.write('artifacts/provenance.json', null); },
    (f) => { f.write('artifacts/implement-diagnostic.json', null); f.write('artifacts/implement-stop.json', { remaining: questions }); },
    (f) => { f.provenance.baseline = 'wrong'; f.write('artifacts/provenance.json', f.provenance); },
    (f) => { f.record.workingPath = path.join(root, 'gone'); f.write('artifacts/run-record.json', f.record); },
    (f) => { f.record.status = 'cancelled'; f.write('artifacts/run-record.json', f.record); },
    (f) => { f.record.stopped = 'token limit'; f.write('artifacts/run-record.json', f.record); },
    (f) => { f.write('artifacts/implement-stop.json', { coordinatorItems: [], remaining: [] }); },
    (f) => { f.write('artifacts/implement-stop.json', { coordinatorItems: questions, remaining: [null] }); },
    (f) => { fs.unlinkSync(path.join(f.artifacts, 'implement-stop.json')); },
    (f) => { fs.unlinkSync(path.join(f.artifacts, 'run-record.json')); },
    (f) => { f.rows.shift(); f.journal(); },
    (f) => { f.rows.push({ workflow: 'hornbook-task', deliveryLaunch: { task: 'APP-1', branch: 'pending' } }); f.journal(); },
    (f) => { fs.appendFileSync(path.join(f.project, '.harness/runs.jsonl'), '\n{'); },
    (f) => { f.rows.push(null); f.journal(); },
    (f) => { f.write('artifacts/implement-stop.json', { coordinatorItems: questions, remaining: [...questions, 'run: unfinished code'] }); },
  ];
  for (const change of cases) {
    const f = fixture(); change(f);
    const result = f.select();
    assert.equal(result.action, 'blocked', result.reason);
    assert.doesNotMatch(result.nextAction, /hornbook-task|--resume/, result.reason);
  }
});

test('a later passing source supersedes the old stop', () => {
  const f = fixture();
  f.record.status = 'completed'; f.record.verdict = 'passed';
  f.write('artifacts/run-record.json', f.record);
  assert.equal(f.select(), null);
});

test('a missing journal distinguishes a known stopped run from a task never launched', () => {
  const known = fixture();
  fs.unlinkSync(path.join(known.project, '.harness/runs.jsonl'));
  assert.equal(known.select().action, 'blocked');
  assert.equal(known.select().run, run);
  assert.doesNotMatch(known.select().nextAction, /hornbook-task|--resume/);
  fs.writeFileSync(path.join(known.project, '.harness/runs.jsonl'), '');
  assert.equal(known.select().action, 'blocked', 'an empty replacement journal does not erase the known stop');
  const neverLaunched = fixture();
  fs.unlinkSync(path.join(neverLaunched.project, '.harness/runs.jsonl'));
  neverLaunched.input.decisions = [];
  assert.equal(neverLaunched.select(), null);
  const oldVersion = fixture();
  fs.unlinkSync(path.join(oldVersion.project, '.harness/runs.jsonl'));
  oldVersion.input.decisions = oldVersion.input.decisions.map((d) => ({ ...d, taskVersion: 'older' }));
  assert.equal(oldVersion.select(), null);
});

test('two stopped sources of the same claim are ambiguous and a live continuation is waited for', () => {
  const f = fixture(), second = '00000000-0000-4000-8000-000000000002';
  const secondArtifacts = path.join(f.project, 'second');
  fs.cpSync(f.artifacts, secondArtifacts, { recursive: true });
  fs.writeFileSync(path.join(secondArtifacts, 'run-record.json'), JSON.stringify({ ...f.record, run: second }));
  f.rows.push({ run: second, workflow: 'hornbook-task', deliveryLaunch: f.proof }, { run: second, workflow: 'hornbook-task', artifacts: secondArtifacts });
  f.journal();
  assert.match(f.select().reason, /more than one stopped source/);
  assert.equal(f.select().action, 'blocked');
  const active = fixture();
  active.rows.push({ run, recovery: 'resume', state: 'started' }); active.journal();
  assert.match(active.select().nextAction, /hb run --wait/);
  assert.equal(active.select().action, 'blocked');
});

// A fast-lane check that ends a build writes fullRoute and no stop (gate.mjs); the task then moves to the full route (DH-1991).
const fastLaneStop = (f) => {
  f.write('artifacts/implement-diagnostic.json', { ok: false, blocked: true, checks: 'failed', fullRoute: 'fast lane check failed; use hb task fast-lane APP-1 --full --as <coordinator-or-po>, then hb deliver APP-1 for full route repair, independent review and fresh checks' });
  fs.unlinkSync(path.join(f.artifacts, 'implement-stop.json'));
  f.input.decisions = [];
};

test('a fast-lane build its check ended leaves nothing to continue once the task is claimed again', () => {
  const f = fixture();
  fastLaneStop(f);
  f.input.claim = { ...claim, receipt: 'reclaimed.json' };
  assert.equal(f.select(), null);
  const all = new Set(['po', 'owner', 'coordinator', 'implementer', 'claimant']);
  const step = nextStep({ id: 'APP-1', stage: 'IMPLEMENTING', actor: claim.actor.id, claimant: claim.actor.id, coordinator: claim.actor.id, lead: true, roles: all, continuation: f.select() });
  assert.ok(step.lines.some((line) => line.startsWith('hb deliver APP-1 --as codex:builder')), step.lines.join('\n'));
  assert.equal(step.lines.some((line) => /saved coordinator stop/.test(line)), false);
});

test('a fast-lane build its check ended, still under its own claim, names the move to the full route', () => {
  const f = fixture();
  fastLaneStop(f);
  const result = f.select();
  assert.equal(result.action, 'blocked');
  assert.equal(result.run, run);
  assert.match(result.reason, /fast lane check failed/);
  assert.equal(result.nextAction, 'hb task fast-lane APP-1 --full --as <coordinator-or-po>');
});

// DH-2739: a build that finished and that its review step, or the setup of the checks after an approving review, could not judge.
function unjudged() {
  const f = fixture();
  const tree = path.join(f.project, 'run-worktree');
  fs.mkdirSync(tree);
  git(tree, 'init', '-q', '-b', 'task-run');
  git(tree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'the build');
  Object.assign(f.record, { workingPath: tree, problems: ['gate final-gate is failed'],
    nodes: { 'implement-result': 'completed', verify: 'completed', 'review-r1': 'failed', 'review-cycle': 'failed', 'final-gate': 'failed' },
    nodeErrors: { 'review-r1': "Node 'review-r1' failed: provider reported unknown: not logged in.", 'review-cycle': "Bash node 'review-cycle' failed [exit 1] running 'bash': round 1 failed" } });
  fs.unlinkSync(path.join(f.artifacts, 'implement-stop.json'));
  f.write('artifacts/implement-diagnostic.json', { ok: true, blocked: false, checks: 'passed', message: 'complete' });
  Object.assign(f.input, { decisions: [], stage: 'REVIEW', taskHead: git(tree, 'rev-parse', 'HEAD') });
  return { ...f, select: () => { f.write('artifacts/run-record.json', f.record); f.journal(); return f.select(); } };
}

test('at REVIEW a finished build that nothing could judge is continued in the same run, and only while hb run --resume would accept it', () => {
  const chosen = unjudged().select();
  assert.deepEqual([chosen?.action, chosen?.run], ['resume', run]);
  assert.match(chosen.reason, /review-r1 failed: provider reported unknown: not logged in/);
  // The setup of the checks after an approving second review; the same step with a setup that passed was a red check.
  for (const [exitCode, action] of [[1, 'resume'], [0, undefined]]) {
    const f = unjudged();
    f.record.nodes = { 'review-r2': 'completed', 'save-review-r2': 'failed' };
    f.record.nodeErrors = { 'save-review-r2': "Bash node 'save-review-r2' failed [exit 1] running 'bash': review 2: approve, 0 finding(s)" };
    fs.mkdirSync(path.join(f.artifacts, 'post-fix/1'), { recursive: true });
    f.write('artifacts/post-fix/1/check-setup.json', { exitCode });
    assert.equal(f.select()?.action, action, `setup exit code ${exitCode}`);
  }
  const cases = {
    'another release': (f) => f.write('.harness/active.json', { release: 'new' }),
    'another claim': (f) => { f.input.claim = { ...claim, receipt: 'reclaimed.json' }; },
    'another task version': (f) => { f.input.version = 'c'.repeat(64); },
    'a worktree that is gone': (f) => { f.record.workingPath = path.join(f.project, 'gone'); },
    'a task branch with a newer commit': (f) => { f.input.taskHead = 'c'.repeat(40); },
    'an unknown task branch': (f) => { f.input.taskHead = null; },
    'a spend stop': (f) => { f.record.stopped = 'review-r1 reached its cap'; },
    'an adopted run': (f) => f.rows.push({ run: 'other', deliveryLaunch: { continuation: { mode: 'adopt', sourceRun: run } } }),
    'a cancelled run': (f) => { f.record.status = 'cancelled'; },
    'a red check': (f) => { f.record.nodes = { verify: 'failed' }; f.record.failedChecks = ['check test failed']; },
    'a task back at IMPLEMENTING': (f) => { f.input.stage = 'IMPLEMENTING'; },
    'a caller that gives no stage': (f) => { delete f.input.stage; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const f = unjudged();
    change(f);
    assert.equal(f.select(), null, name);
  }
});
