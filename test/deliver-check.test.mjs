// A passing hornbook-task run fast-forwards hb/task/<ID> on origin; every other case leaves it alone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { git, importCommits, makeReady, setup, task } from './backlog-helpers.mjs';
import { hashFile } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { writeDeliveryArchonShim } from './deliver-fixture.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATES = ['provenance', 'verify', 'final-gate'];

// A project with DH-1 to DH-3 claimed by codex:w1, and a fake Archon that prints one detail fixture. DH-3 is the launch
// target: DH-1 is built through its checks, and a task past building refuses a new build (DH-1189).
function project() {
  const { project: p, root } = setup(3);
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  fs.copyFileSync(process.execPath, archon);
  fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  // The release copy holds the harness files the ledger names, as a build copies them, and its content hash is its folder's.
  // A run that names this release is checked against it and against the baseline ledger, as an installed release is.
  const relDir = path.join(p, '.harness/releases/test');
  for (const f of git(p, 'ls-files', '.harness/bin').split('\n').filter(Boolean)) {
    const dest = path.join(relDir, 'bin', f.slice('.harness/bin/'.length));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(p, f), dest);
  }
  const gates = { 'hornbook-task': GATES };
  const facts = writeWorkflows(relDir, gates, { 'hornbook-task': legacyWorkflow(GATES) });
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml');
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools }));
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  importHost(ROOT, builder, { HB_HOME: home });
  // The task branches are cut from main, so main holds the active release and the run's surfaces are unchanged.
  const preexisting = Object.fromEntries(git(p, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(p, f))]));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), reused: {}, preexisting }));
  git(p, 'add', '.harness/ledger.json', '.harness/active.json');
  git(p, 'commit', '-qm', 'harness test');
  git(p, 'push', '-q', 'origin', 'main');
  for (const id of ['DH-1', 'DH-2', 'DH-3']) {
    makeReady(p, id);
    task(p, ['claim', id], { as: 'codex:w1' });
  }
  const fixture = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-shim.cjs');
  writeDeliveryArchonShim(shim, fixture, { listing: path.join(root, 'source-runs.json') });
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  let proof;
  const hb = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'utf8', env, windowsHide: true });
    if (args[0] === 'hornbook-task' && proof) fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
    let out = null;
    try { out = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1)); } catch { /* not a summary */ }
    return { ...r, out };
  };
  let n = 0;
  // A run whose worktree is a real git worktree of the project, cut from `from`, with one commit unless `commit` is false.
  const runCase = ({ from = 'origin/hb/task/DH-1', commit = true, provenance = 'DH-1', message = 'DH-1', status = 'completed', nodes = {}, output = '{\"verdict\":\"approve\"}', eventMetadata = {}, invalidReview = false } = {}) => {
    n += 1;
    const run = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const wt = path.join(root, `wt-${n}`);
    git(p, 'fetch', '-q', 'origin');
    git(p, 'worktree', 'add', '-q', '--detach', wt, from);
    if (commit) {
      fs.mkdirSync(path.join(wt, 'src/dh-1'), { recursive: true });
      fs.writeFileSync(path.join(wt, `src/dh-1/run-${n}.txt`), `${n}\n`);
      git(wt, 'add', '-A', 'src');
      git(wt, 'commit', '-qm', `run ${n}`);
    }
    const head = git(wt, 'rev-parse', 'HEAD');
    const tree = git(wt, 'rev-parse', 'HEAD^{tree}');
    const branch = `hb/hornbook-task-${n}`;
    git(p, 'branch', branch, head);
    proof = { run, workflow: 'hornbook-task', deliveryLaunch: { task: message, branch } };
    fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
    const art = path.join(root, 'arch/artifacts/runs', run);
    fs.mkdirSync(path.join(art, 'reviews'), { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ branch, task: `Backlog task ${provenance} (version x): Task`, release: 'test', lockFingerprint, builder, baseline: git(p, 'rev-parse', from) }));
    fs.writeFileSync(path.join(art, 'reviews/1.json'), invalidReview ? '{' : JSON.stringify({ n: 1, head, tree, verdict: 'approve', findings: [] }));
    const states = { ...Object.fromEntries(GATES.map((g) => [g, 'completed'])), 'review-r1': 'completed', ...nodes };
    fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'hornbook-task', status, user_message: `Backlog task ${message} (version x): Task`, working_path: wt, checkout_baseline: { commit: git(p, 'rev-parse', from) },
      transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${run}.jsonl`, runs: [], ...eventMetadata,
      events: [{ workflow_run_id: run, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' } } }, { workflow_run_id: run, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, node_output: output } }],
      nodes: Object.entries(states).map(([nodeId, state]) => ({ nodeId, state, ...(nodeId === 'review-r1' ? { outputPreview: '{"verdict":"approve"}', execution: { attempt: { id: 'attempt-1' }, binding: { sessionOrigin: 'fresh' } } } : {}) })) }));
    return { run, head };
  };
  const origin = (id = 'DH-1') => git(p, 'ls-remote', 'origin', `refs/heads/hb/task/${id}`).split(/\s/)[0];
  // Every receipt this run wrote on the ledger, read raw.
  const receipts = (run) => {
    const { ledger, history } = task(p, ['history', '--json']);
    return history.map((h) => JSON.parse(git(p, 'show', `${ledger}:${h.receipt}`))).filter((r) => r.run === run);
  };
  return { p, root, fixture, hb, runCase, origin, receipts };
}

const short = (s) => s.slice(0, 12);

describe('hb run delivers a passing hornbook-task run to its task branch', () => {
  test('--check delivers; a mismatched task, a non-passing run and a released claim leave the branch alone', () => {
    const { p, hb, runCase, origin, receipts } = project();
    let base = origin();
    // Terminal stopped runs deliver; paused runs remain untouched.
    for (const over of [{ status: 'failed' }, { status: 'cancelled' }, { status: 'paused' }, { nodes: { 'final-gate': 'failed' } }]) {
      const why = JSON.stringify(over);
      const r = runCase(over);
      const res = hb('--check', r.run, '--as', 'claude:coord');
      const json = hb('--check', r.run, '--as', 'claude:coord', '--json');
      assert.deepEqual(JSON.parse(json.stdout), json.out);
      assert.ok(json.out.actionable.next_action);
      assert.ok(json.out.actionable.blockers.length);
      assert.doesNotMatch(res.stderr, /task branch not delivered/, why);
      assert.equal(res.out.verdict, over.status === 'paused' ? 'paused' : 'blocked', why);
      if (over.status === 'paused') {
        assert.equal(res.out.recorded?.delivery, undefined, why);
        assert.equal(origin(), base, why);
      } else {
        assert.deepEqual(res.out.recorded.delivery, { branch: 'hb/task/DH-1', from: base, to: r.head, outcome: 'pushed' }, why);
        assert.equal(origin(), r.head, why);
        base = r.head;
      }
      const written = receipts(r.run);
      assert.equal(written.length > 0, over.status !== 'paused', `${why} records receipts unless paused`);
      if (over.status !== 'paused') assert.equal(written.find((x) => x.type === 'run').delivery.outcome, 'pushed', why);
    }
    for (const output of ['{"verdict":"changes"}', '{']) {
      const run = runCase({ output });
      const result = hb('--check', run.run, '--as', 'claude:coord');
      assert.equal(result.out.verdict, 'blocked');
      assert.ok(receipts(run.run).every((r) => r.type === 'run'));
    }
    const partial = runCase({ eventMetadata: { has_more: true } });
    const partialResult = hb('--check', partial.run, '--as', 'claude:coord');
    assert.equal(partialResult.out.verdict, 'blocked');
    assert.match(partialResult.out.problems.join(' '), /review unconfirmed/);
    assert.ok(receipts(partial.run).every((r) => r.type === 'run'));
    const invalid = runCase({ invalidReview: true });
    const invalidResult = hb('--check', invalid.run, '--as', 'claude:coord');
    assert.equal(invalidResult.out.verdict, 'blocked');
    assert.match(invalidResult.out.problems.join(' '), /review mismatch: invalid review file/);
    assert.ok(receipts(invalid.run).every((r) => r.type === 'run'));
    base = origin();
    // #7: a released claim is not written to.
    task(p, ['release', 'DH-1', '--reason', 'stop'], { as: 'codex:w1' });
    const late = runCase();
    const r7 = hb('--check', late.run, '--as', 'claude:coord');
    const jsonRefused = hb('--check', late.run, '--as', 'claude:coord', '--json');
    assert.match(jsonRefused.out.actionable.next_action, /retry/i);
    assert.match(jsonRefused.out.actionable.blockers.at(-1).message, /Delivery refused/);
    assert.equal(r7.status, 1);
    assert.equal(r7.out.verdict, 'passed');
    assert.match(r7.stderr, /task branch not delivered: run branch hb\/hornbook-task-\d+: DH-1 has no active claim on hb\/task\/DH-1; not pushed/);
    assert.equal(origin(), base);
    // #9: --check on a passing run named DH-1 by Archon's run message, once DH-1 is claimed again.
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const one = runCase();
    const r9 = hb('--check', one.run, '--as', 'claude:coord');
    const jsonPassed = hb('--check', one.run, '--as', 'claude:coord', '--json');
    assert.equal(jsonPassed.out.actionable.next_action, null);
    assert.deepEqual(JSON.parse(jsonPassed.stdout), jsonPassed.out);
    assert.equal(r9.status, 0, r9.stderr);
    assert.deepEqual(r9.out.recorded.delivery, { branch: 'hb/task/DH-1', from: base, to: one.head, outcome: 'pushed' });
    assert.equal(origin(), one.head);
    // #6: provenance names DH-1 while hb's message names DH-2, on the first check and on recheck.
    const dh2 = origin('DH-2');
    const mixed = runCase({ provenance: 'DH-1', message: 'DH-2' });
    const mixedLaunch = hb('hornbook-task', '--task', 'DH-2', '--as', 'codex:w1');
    assert.equal(mixedLaunch.status, 0, mixedLaunch.stderr);
    assert.equal(mixedLaunch.out.run, mixed.run);
    assert.equal(origin(), one.head);
    for (const args of [['--check', mixed.run, '--as', 'codex:w1'], ['--check', mixed.run, '--as', 'claude:coord']]) {
      const r = hb(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.equal(r.out.verdict, 'passed');
      assert.match(r.stderr, /task branch not delivered: run branch hb\/hornbook-task-\d+: Archon's run message names DH-2 but the run's provenance names DH-1; not pushed/);
      assert.equal(origin(), one.head);
      assert.equal(origin('DH-2'), dh2);
    }
    // Initial verification and rechecks use the same recorded evidence, including when the preview looks approving.
    // The passing case runs last: it carries DH-3 past building, and each run is cut from the branch the previous check
    // delivered, so its delivery still fast-forwards.
    for (const [output, verdict, diagnosis] of [
      ['{"verdict":"changes"}', 'blocked', /review mismatch/],
      ['{', 'blocked', /review unconfirmed/],
      [JSON.stringify({ findings: 'x'.repeat(300), verdict: 'approve' }), 'passed', null],
    ]) {
      const run = runCase({ from: 'origin/hb/task/DH-3', message: 'DH-3', provenance: 'DH-3', output });
      const launched = hb('hornbook-task', '--task', 'DH-3', '--as', 'codex:w1');
      assert.equal(launched.status, 0, launched.stderr);
      assert.equal(launched.out.run, run.run);
      for (const args of [['--check', run.run, '--as', 'codex:w1'], ['--check', run.run, '--as', 'claude:coord']]) {
        const result = hb(...args);
        assert.ok(result.out, `${args.join(' ')}: ${result.stderr} ${result.stdout}`);
        assert.equal(result.out.verdict, verdict, args.join(' '));
        if (diagnosis) {
          assert.match(result.out.problems.join(' '), diagnosis);
          assert.ok(receipts(run.run).every((r) => r.type === 'run'));
        } else assert.ok(receipts(run.run).some((r) => r.type === 'review'));
      }
    }
  });
});

test('hb run --check binds only a corroborated interrupted source intent', () => {
  const { p, root, fixture, hb, runCase, origin } = project();
  const initial = origin();
  const { run, head } = runCase();
  const show = task(p, ['show', 'DH-1', '--json']);
  const status = task(p, ['status', 'DH-1', '--json']);
  const detail = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  const art = path.join(root, 'arch/artifacts/runs', run);
  const provenanceFile = path.join(art, 'provenance.json');
  const provenance = JSON.parse(fs.readFileSync(provenanceFile, 'utf8'));
  const version = show.version;
  const message = `Backlog task DH-1 (version ${version.slice(0, 12)}): Task\nHost launch branch: ${provenance.branch}`;
  const intent = { task: 'DH-1', branch: provenance.branch, actor: 'codex:w1', version,
    baseline: detail.checkout_baseline.commit, claimBaseline: status.claim.baseline, release: 'test',
    messageHash: createHash('sha256').update(message).digest('hex') };
  detail.user_message = message;
  fs.writeFileSync(fixture, JSON.stringify(detail));
  Object.assign(provenance, { run, workflow: 'hornbook-task', task: message, claimBaseline: status.claim.baseline,
    criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) } });
  fs.writeFileSync(provenanceFile, JSON.stringify(provenance));
  fs.writeFileSync(path.join(art, 'task-context.json'), JSON.stringify({ id: 'DH-1', version, derived: { version } }));
  const journal = path.join(p, '.harness/runs.jsonl');
  fs.writeFileSync(journal, JSON.stringify({ workflow: 'hornbook-task', deliveryLaunch: intent }) + '\n');
  const inventory = path.join(root, 'source-runs.json');
  const row = { id: run, workflow_name: 'hornbook-task', user_message: message };
  fs.writeFileSync(inventory, JSON.stringify({ total: 1, runs: [{ ...row, user_message: 'different' }] }));
  const refused = hb('--check', run, '--as', 'codex:w1');
  assert.equal(refused.out.recorded.delivery.outcome, 'refused', refused.stderr);
  assert.equal(origin(), initial);
  assert.ok(!fs.readFileSync(journal, 'utf8').split('\n').some((l) => l && JSON.parse(l).deliveryLaunch && JSON.parse(l).run));
  fs.writeFileSync(inventory, JSON.stringify({ total: 1, runs: [row] }));
  const checked = hb('--check', run, '--as', 'codex:w1');
  assert.equal(checked.out.recorded.delivery.outcome, 'pushed', checked.stderr);
  assert.equal(origin(), head);
  assert.ok(fs.readFileSync(journal, 'utf8').split('\n').some((l) => l && JSON.parse(l).deliveryLaunch && JSON.parse(l).run === run));
});

test('--check checkpoints and records an existing stopped run with an invalid admission setting', () => {
  const { p, root, hb, runCase, origin, receipts } = project();
  const r = runCase({ status: 'failed' });
  const wt = path.join(root, 'wt-1');
  git(wt, 'checkout', '-q', 'hb/hornbook-task-1');
  fs.writeFileSync(path.join(wt, 'src/dh-1/half-done.txt'), 'preserve this work\n');
  importCommits(path.join(root, 'remote.git'), 'refs/heads/hb/backlog', [{ files: { 'hb.json': '{"admission":null}' } }]);
  const status = task(p, ['status', 'DH-1', '--json']);
  assert.equal(status.admission, null);
  assert.match(status.admissionError, /admission/);
  const result = hb('--check', r.run, '--as', 'claude:coord');
  assert.ok(result.out?.recorded?.checkpoint?.commit, result.stderr + result.stdout);
  assert.equal(result.out.recorded.delivery.outcome, 'pushed');
  assert.equal(origin(), result.out.recorded.checkpoint.commit);
  assert.ok(receipts(r.run).some((receipt) => receipt.type === 'run'));
});

test('--check commits the uncommitted work of a stopped run as a checkpoint and delivers it (DH-656)', () => {
  const { p, root, hb, runCase, origin } = project();
  const r = runCase({ status: 'failed' });
  const wt = path.join(root, 'wt-1');
  // A managed run works on its run branch, not on a detached head.
  git(wt, 'checkout', '-q', 'hb/hornbook-task-1');
  fs.writeFileSync(path.join(wt, 'src/dh-1/half-done.txt'), 'not committed\n');
  // An untracked file outside the task's paths (src/dh-1) is never published: it stays and the summary names it.
  fs.writeFileSync(path.join(wt, 'scratch.txt'), 'nobody chose to publish this\n');
  const res = hb('--check', r.run, '--as', 'claude:coord');
  const { checkpoint, delivery } = res.out.recorded;
  assert.deepEqual([checkpoint.files, checkpoint.left], [['src/dh-1/half-done.txt'], ['scratch.txt']], res.stderr);
  assert.deepEqual(git(p, 'show', '--name-only', '--format=', checkpoint.commit).split('\n'), ['src/dh-1/half-done.txt']);
  assert.match(git(p, 'log', '-1', '--format=%b', checkpoint.commit), /- scratch\.txt/);
  assert.match(git(p, 'log', '-1', '--format=%s', checkpoint.commit), /^hb checkpoint: uncommitted work of run /);
  assert.equal(git(p, 'rev-parse', `${checkpoint.commit}^`), r.head);
  assert.deepEqual([delivery.outcome, delivery.to, origin()], ['pushed', checkpoint.commit, checkpoint.commit]);
  assert.equal(git(wt, 'status', '--porcelain'), '?? scratch.txt');
  // A second check adds no second checkpoint and says where the file that stayed behind is.
  const again = hb('--check', r.run, '--as', 'claude:coord').out.recorded.checkpoint;
  assert.deepEqual([again.commit, again.path, again.files], [undefined, wt, ['scratch.txt']]);
  assert.equal(origin(), checkpoint.commit);
});
