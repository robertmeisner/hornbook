// A passing hornbook-task run fast-forwards hb/task/<ID> on origin; every other case leaves it alone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { git, importCommits, task } from './backlog-helpers.mjs';
import { deliverProject, writeDeliveryArchonShim } from './deliver-fixture.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATES = ['provenance', 'verify', 'final-gate'];
const HB = path.join(ROOT, 'bin/hb.mjs');

// The fixture build is paid once at load, outside every test's duration (hb-testing: build a costly fixture once per file);
// each test and each concurrent case below gets its own copy with its own bare remote.
const warm = deliverProject();
let warmUsed = false;
const freshProject = () => (warmUsed ? deliverProject() : ((warmUsed = true), warm));

// A project with DH-1 and DH-2 claimed by codex:w1, and a fake Archon that prints one detail fixture.
function project() {
  const { project: p, root, home, lockFingerprint, builder } = freshProject();
  const fixture = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-shim.cjs');
  writeDeliveryArchonShim(shim, fixture, { listing: path.join(root, 'source-runs.json') });
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  let proof;
  const launch = (args) => spawnSync(process.execPath, [HB, 'run', ...args, '--project', p], { encoding: 'utf8', env, windowsHide: true });
  const hb = (...args) => {
    const r = launch(args);
    if (args[0] === 'hornbook-task' && proof) fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
    let out = null;
    try { out = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1)); } catch { /* not a summary */ }
    return { ...r, out };
  };
  // The same call through an asynchronous start, so independent cases can run side by side.
  const hbAsync = (...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [HB, 'run', ...args, '--project', p], { env, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', () => resolve({ status: null, stdout, stderr, out: null }));
    child.on('close', (status) => {
      if (args[0] === 'hornbook-task' && proof) fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
      let out = null;
      try { out = JSON.parse(stdout.slice(0, stdout.lastIndexOf('}') + 1)); } catch { /* not a summary */ }
      resolve({ status, stdout, stderr, out });
    });
  });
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
  // The row the fake Archon's `workflow run` records: a check finds the run's message and scope from it (the launch
  // command itself is covered by test/deliver.test.mjs, so these delivery cases start from the same recorded row).
  const register = (r, message = 'DH-1') => fs.writeFileSync(`${fixture}.run`, JSON.stringify({ id: r.run, workflow_name: 'hornbook-task', status: 'completed', user_message: `Backlog task ${message} (version x): Task`, metadata: { execution_owner: { host: os.hostname(), pid: process.pid }, workflow_source: { origin: p } } }));
  const origin = (id = 'DH-1') => git(p, 'ls-remote', 'origin', `refs/heads/hb/task/${id}`).split(/\s/)[0];
  // Every receipt this run wrote on the ledger, read raw.
  const receipts = (run) => {
    const { ledger, history } = task(p, ['history', '--json']);
    return history.map((h) => JSON.parse(git(p, 'show', `${ledger}:${h.receipt}`))).filter((r) => r.run === run);
  };
  return { p, root, fixture, hb, hbAsync, runCase, register, origin, receipts };
}

const short = (s) => s.slice(0, 12);

// Runs thunks side by side, at most `limit` at once, and settles only when all have.
async function pool(thunks, limit = 6) {
  const queue = [...thunks];
  const worker = async () => { while (queue.length) await queue.shift()(); };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

describe('hb run delivers a passing hornbook-task run to its task branch', () => {
  test('--check delivers; a mismatched task, a non-passing run and a released claim leave the branch alone', async () => {
    // Each case is independent of the others, so the cases run side by side, each on its own copy of the project.
    const terminal = [{ status: 'failed' }, { status: 'cancelled' }, { status: 'paused' }, { nodes: { 'final-gate': 'failed' } }].map((over) => async () => {
      const { hbAsync, runCase, origin, receipts } = project();
      const why = JSON.stringify(over);
      const base = origin();
      const r = runCase(over);
      const res = await hbAsync('--check', r.run, '--as', 'claude:coord');
      const json = await hbAsync('--check', r.run, '--as', 'claude:coord', '--json');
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
      }
      const written = receipts(r.run);
      assert.equal(written.length > 0, over.status !== 'paused', `${why} records receipts unless paused`);
      if (over.status !== 'paused') assert.equal(written.find((x) => x.type === 'run').delivery.outcome, 'pushed', why);
    });
    const blocked = [
      ...['{"verdict":"changes"}', '{'].map((output) => async () => {
        const { hbAsync, runCase, receipts } = project();
        const run = runCase({ output });
        const result = await hbAsync('--check', run.run, '--as', 'claude:coord');
        assert.equal(result.out.verdict, 'blocked');
        assert.ok(receipts(run.run).every((r) => r.type === 'run'));
      }),
      async () => {
        const { hbAsync, runCase, receipts } = project();
        const partial = runCase({ eventMetadata: { has_more: true } });
        const partialResult = await hbAsync('--check', partial.run, '--as', 'claude:coord');
        assert.equal(partialResult.out.verdict, 'blocked');
        assert.match(partialResult.out.problems.join(' '), /review unconfirmed/);
        assert.ok(receipts(partial.run).every((r) => r.type === 'run'));
      },
      async () => {
        const { hbAsync, runCase, receipts } = project();
        const invalid = runCase({ invalidReview: true });
        const invalidResult = await hbAsync('--check', invalid.run, '--as', 'claude:coord');
        assert.equal(invalidResult.out.verdict, 'blocked');
        assert.match(invalidResult.out.problems.join(' '), /review mismatch: invalid review file/);
        assert.ok(receipts(invalid.run).every((r) => r.type === 'run'));
      },
    ];
    const late = async () => {
      const { p, hbAsync, runCase, origin, receipts } = project();
      const base = origin();
      // #7: a released claim is not written to.
      task(p, ['release', 'DH-1', '--reason', 'stop'], { as: 'codex:w1' });
      const run = runCase();
      const r7 = await hbAsync('--check', run.run, '--as', 'claude:coord');
      const jsonRefused = await hbAsync('--check', run.run, '--as', 'claude:coord', '--json');
      assert.match(jsonRefused.out.actionable.next_action, /retry/i);
      assert.match(jsonRefused.out.actionable.blockers.at(-1).message, /Delivery refused/);
      assert.equal(r7.status, 1);
      assert.equal(r7.out.verdict, 'passed');
      assert.match(r7.stderr, /task branch not delivered: run branch hb\/hornbook-task-\d+: DH-1 has no active claim on hb\/task\/DH-1; not pushed/);
      assert.equal(origin(), base, 'a released claim leaves the branch alone');
      assert.equal(receipts(run.run).find((x) => x.type === 'run').delivery.outcome, 'refused');
    };
    const passing = async () => {
      const { hbAsync, runCase, origin } = project();
      const base = origin();
      // #9: --check on a passing run named DH-1 by Archon's run message.
      const one = runCase();
      const r9 = await hbAsync('--check', one.run, '--as', 'claude:coord');
      const jsonPassed = await hbAsync('--check', one.run, '--as', 'claude:coord', '--json');
      assert.equal(jsonPassed.out.actionable.next_action, null);
      assert.deepEqual(JSON.parse(jsonPassed.stdout), jsonPassed.out);
      assert.equal(r9.status, 0, r9.stderr);
      assert.deepEqual(r9.out.recorded.delivery, { branch: 'hb/task/DH-1', from: base, to: one.head, outcome: 'pushed' });
      assert.equal(origin(), one.head);
    };
    // #6: provenance names DH-2 while hb's message names DH-1, on the first check and on recheck.
    const mixed = async () => {
      const { hbAsync, runCase, register, origin } = project();
      const base = runCase();
      const delivered = await hbAsync('--check', base.run, '--as', 'claude:coord');
      assert.equal(delivered.out.recorded.delivery.outcome, 'pushed', 'the first run delivers before the mixed case');
      const dh2 = origin('DH-2');
      const run = runCase({ provenance: 'DH-2' });
      register(run, 'DH-1');
      assert.equal(origin(), base.head);
      for (const args of [['--check', run.run, '--as', 'codex:w1'], ['--check', run.run, '--as', 'claude:coord']]) {
        const r = await hbAsync(...args);
        assert.equal(r.status, 1, args.join(' '));
        assert.equal(r.out.verdict, 'passed');
        assert.match(r.stderr, /task branch not delivered: run branch hb\/hornbook-task-\d+: Archon's run message names DH-1 but the run's provenance names DH-2; not pushed/);
        assert.equal(origin(), base.head);
        assert.equal(origin('DH-2'), dh2);
      }
    };
    const rechecks = [
      [JSON.stringify({ findings: 'x'.repeat(300), verdict: 'approve' }), 'passed', null],
      ['{"verdict":"changes"}', 'blocked', /review mismatch/],
      ['{', 'blocked', /review unconfirmed/],
    ].map(([output, verdict, diagnosis]) => async () => {
      const { hbAsync, runCase, register, receipts } = project();
      const run = runCase({ output });
      register(run);
      for (const args of [['--check', run.run, '--as', 'codex:w1'], ['--check', run.run, '--as', 'claude:coord']]) {
        const result = await hbAsync(...args);
        assert.ok(result.out, `${args.join(' ')}: ${result.stderr} ${result.stdout}`);
        assert.equal(result.out.verdict, verdict, args.join(' '));
        if (diagnosis) {
          assert.match(result.out.problems.join(' '), diagnosis);
          assert.ok(receipts(run.run).every((r) => r.type === 'run'));
        } else assert.ok(receipts(run.run).some((r) => r.type === 'review'));
      }
    });
    await pool([...terminal, ...blocked, late, passing, mixed, ...rechecks]);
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
