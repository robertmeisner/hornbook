// A passing hornbook-task run fast-forwards hb/task/<ID> on origin; every other case leaves it alone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, task } from './backlog-helpers.mjs';
import { deliverProject, GATES, supervisorEnded, writeDeliveryArchonShim } from './deliver-fixture.mjs';
import { buildBatch, checkRun } from '../src/verdict-recording.mjs';
import { sharedCopy } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

// The fixture build is paid once at load, outside every test's duration (hb-testing: build a costly fixture once per file).
const warm = deliverProject();
let warmUsed = false;
const freshProject = () => (warmUsed ? deliverProject() : ((warmUsed = true), warm));

// DH-1238: deliverProject() throws when the snapshot copy already holds the stand-in, and links it afterwards, so a
// delivered copy's Archon is the Node executable's own inode wherever that can be linked (stats only, no 126 MB read), and
// else the shared copy's: another filesystem, or a Windows user who may not link a program below C:\Program Files (DH-2891).
test('the stand-in Archon in a delivered copy is the Node executable itself where it can be linked, else the shared copy', { skip: process.versions.bun && 'under Bun the stand-in is a launcher file of its own, not a link to the runtime (DH-1911)' }, () => {
  const placed = fs.statSync(path.join(warm.home, '.dev-harness/tools/archon/test', path.basename(process.execPath)));
  let source = process.execPath;
  try { fs.linkSync(source, path.join(warm.root, 'link-probe')); } catch { source = sharedCopy(source, process.env.HB_TEST_TMP); }
  const expected = fs.statSync(source);
  assert.deepEqual([placed.dev, placed.ino], [expected.dev, expected.ino]);
});

// A project with DH-1 and DH-2 claimed by codex:w1, and a fake Archon that prints one detail fixture.
function project() {
  const { project: p, root, home, lockFingerprint, builder } = freshProject();
  const fixture = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-shim.cjs');
  writeDeliveryArchonShim(shim, fixture);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  // The delivery cases below are not about the command line: call the check in process (Scope) with this copy's
  // Archon home. The CLI shape and exit codes are covered by test/deliver.test.mjs and test/run-wait.test.mjs. The
  // environment is switched at each call, so checks of different copies are never mixed even when their setup runs together.
  const check = (run, as = 'claude:coord') => {
    Object.assign(process.env, { HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: env.NODE_OPTIONS });
    return checkRun(p, run, as);
  };
  let proof;
  const noted = (args) => args[0] === 'hornbook-task' && proof && !args.includes('--no-worktree') && !args.includes('--branch');
  const parse = (stdout) => { try { return JSON.parse(stdout.slice(0, stdout.lastIndexOf('}') + 1)); } catch { return null; } };
  const hb = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'utf8', env, windowsHide: true });
    if (noted(args)) fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
    return { ...r, out: parse(r.stdout) };
  };
  // The same call through an asynchronous start, so independent cases can run side by side.
  const hbAsync = (...args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { env, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => {
      if (noted(args)) fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
      resolve({ status, stdout, stderr, out: parse(stdout) });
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
    return { run, head, tree, wt, art };
  };
  const origin = (id = 'DH-1') => git(p, 'ls-remote', 'origin', `refs/heads/hb/task/${id}`).split(/\s/)[0];
  // Every receipt this run wrote on the ledger, read raw.
  const receipts = (run) => {
    const { ledger, history } = task(p, ['history', '--json']);
    return history.map((h) => JSON.parse(git(p, 'show', `${ledger}:${h.receipt}`))).filter((r) => r.run === run);
  };
  return { p, hb, hbAsync, check, runCase, origin, receipts, fixture };
}

test('a token-limit stop keeps its fix after its worktree is removed', async () => {
  const { p, check, runCase, origin, receipts } = project();
  const base = origin();
  const stopped = runCase({ status: 'cancelled', nodes: { 'fix-r1': 'completed' } });
  const review = stopped.head;
  fs.writeFileSync(path.join(stopped.wt, 'src/dh-1/fix.txt'), 'fix\n');
  git(stopped.wt, 'add', 'src/dh-1/fix.txt');
  git(stopped.wt, 'commit', '-qm', 'fix review');
  const tip = git(stopped.wt, 'rev-parse', 'HEAD');
  git(p, 'branch', '-f', 'hb/hornbook-task-1', tip);
  git(p, 'worktree', 'remove', stopped.wt);
  const journal = path.join(p, '.harness/runs.jsonl');
  const proof = fs.readFileSync(journal, 'utf8');
  const reason = 'run limit 66321308 of 60000000 tokens reached after step fix-r1';
  const stop = JSON.stringify({ run: stopped.run, stopped: reason }) + '\n';
  fs.writeFileSync(journal, stop);
  const refused = await check(stopped.run);
  assert.equal(refused.recorded.delivery.outcome, 'refused');
  const before = receipts(stopped.run);
  assert.equal(before.length, 1);
  assert.equal(before[0].head, null);
  assert.equal(before[0].tree, null);
  assert.equal(origin(), base);
  fs.writeFileSync(journal, proof + stop);
  const result = await check(stopped.run);
  assert.equal(result.verdict, 'blocked');
  assert.equal(result.stopped, reason);
  assert.ok(result.problems.includes(`spend limit: ${reason}`));
  assert.deepEqual(result.recorded.delivery, { branch: 'hb/task/DH-1', from: base, to: tip, outcome: 'pushed' });
  assert.equal(origin(), tip);
  const written = receipts(stopped.run);
  assert.equal(written.filter((r) => r.type === 'run').at(-1).head, tip);
  assert.equal(written.filter((r) => r.type === 'run').at(-1).stopped, reason);
  assert.equal(written.find((r) => r.type === 'review').head, review);
  const again = await check(stopped.run);
  assert.equal(again.recorded.delivery.outcome, 'unchanged');
  assert.equal(receipts(stopped.run).length, written.length);
});

test('missing provenance or artifacts refuses before a receipt and names the recovery', () => {
  const { hb, runCase, origin, receipts } = project();
  const base = origin();
  for (const missing of ['provenance', 'artifacts']) {
    const run = runCase({ status: 'failed' });
    if (missing === 'provenance') fs.rmSync(path.join(run.art, 'provenance.json'));
    else fs.rmSync(run.art, { recursive: true });
    // The host a check runs on is chosen from the run's own recorded provenance, so without it nothing is started and
    // no receipt is written: the run stays as Archon recorded it until its artifacts are restored.
    const result = hb('--check', run.run, '--as', 'claude:coord');
    assert.equal(result.status, 1, missing);
    assert.match(result.stderr, /no readable provenance; restore its recorded artifacts and retry/, missing);
    assert.equal(origin(), base, missing);
    assert.deepEqual(receipts(run.run), [], missing);
  }
});

test('mismatched launch proof refuses and an outside review remains deferred', () => {
  const { p, hb, runCase, origin, receipts, fixture } = project();
  const base = origin();
  const run = runCase({ status: 'failed' });
  const journal = path.join(p, '.harness/runs.jsonl');
  const proof = fs.readFileSync(journal, 'utf8');
  fs.appendFileSync(journal, JSON.stringify({ run: run.run, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-999' } }) + '\n');
  const refused = hb('--check', run.run, '--as', 'claude:coord');
  assert.match(refused.out.recorded.delivery.reason, /run branch hb\/hornbook-task-1: missing or mismatched host launch proof/);
  assert.equal(origin(), base);
  assert.deepEqual(receipts(run.run).map((r) => r.type), ['run']);
  fs.writeFileSync(journal, proof);
  const originalDetail = fs.readFileSync(fixture);
  const other = runCase({ status: 'failed' });
  const reviewFile = path.join(run.art, 'reviews/1.json');
  const review = JSON.parse(fs.readFileSync(reviewFile));
  fs.writeFileSync(reviewFile, JSON.stringify({ ...review, head: other.head, tree: other.tree }));
  fs.writeFileSync(fixture, originalDetail);
  const result = hb('--check', run.run, '--as', 'claude:coord');
  assert.equal(result.out.recorded.delivery.outcome, 'pushed');
  assert.equal(origin(), run.head);
  assert.match(result.out.recorded.deferred.join(' '), /not contained/);
  assert.ok(receipts(run.run).every((r) => r.type === 'run'));
  assert.equal(fs.existsSync(reviewFile), true);
});

test('remote deletion or movement after fetch cannot create or overwrite the task branch', () => {
  const { p, hb, runCase, origin, receipts, fixture } = project();
  const remote = git(p, 'remote', 'get-url', 'origin');
  const hooks = path.join(p, '.git', 'hooks');
  const hook = path.join(hooks, 'pre-push');
  for (const mode of ['delete', 'move']) {
    const base = origin();
    const run = runCase({ status: 'failed' });
    const detail = fs.readFileSync(fixture);
    const other = runCase({ status: 'failed' });
    fs.writeFileSync(fixture, detail);
    git(p, 'push', '-q', 'origin', `${other.head}:refs/heads/test/other-${mode}`);
    const update = mode === 'delete' ? `-d refs/heads/hb/task/DH-1 ${base}` : `refs/heads/hb/task/DH-1 ${other.head} ${base}`;
    fs.writeFileSync(hook, `#!/bin/sh\nwhile read local_ref local_sha remote_ref remote_sha; do\n  if [ "$remote_ref" = refs/heads/hb/task/DH-1 ]; then git --git-dir=${JSON.stringify(remote)} update-ref ${update}; fi\ndone\n`);
    fs.chmodSync(hook, 0o755);
    const result = hb('--check', run.run, '--as', 'claude:coord');
    fs.rmSync(hook);
    assert.ok(result.out, result.stderr);
    assert.equal(result.out.recorded.delivery.outcome, 'refused', mode);
    assert.match(result.out.recorded.delivery.reason, /run branch hb\/hornbook-task-\d+:/, mode);
    assert.deepEqual(receipts(run.run).map((r) => r.type), ['run'], mode);
    assert.equal(origin(), mode === 'delete' ? '' : other.head, mode);
    if (mode === 'delete') git(p, 'push', '-q', 'origin', `${base}:refs/heads/hb/task/DH-1`);
  }
});


test('explicit branch and no-worktree launches cannot deliver a later caller commit', async () => {
  // Each launch mode is independent, so its copy of the project and its launch run side by side with the other's; the
  // in-process checks then follow one at a time, because each reads its copy's Archon home from the process environment.
  const prepare = async (mode) => {
    const { p, hbAsync, check, runCase, origin, receipts, fixture } = project();
    const base = origin();
    // Still running while launched, so the supervisor ends without recording the run.
    const run = runCase({ status: 'running' });
    const branch = `hb/hornbook-task-${Number(run.run.slice(-12))}`;
    fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), '');
    const args = mode === '--branch' ? ['--branch', branch] : ['--no-worktree'];
    const launched = await hbAsync('hornbook-task', '--task', 'DH-1', '--as', 'codex:w1', ...args);
    assert.equal(launched.status, 0, launched.stderr);
    // The launch's supervisor runs Git in the run's worktree while it records; commit only once it has ended (DH-1888).
    await supervisorEnded(p);
    fs.writeFileSync(path.join(run.wt, 'src/dh-1/later.txt'), 'later\n');
    git(run.wt, 'add', 'src/dh-1/later.txt');
    git(run.wt, 'commit', '-qm', 'later caller commit');
    const later = git(run.wt, 'rev-parse', 'HEAD');
    git(p, 'branch', '-f', branch, later);
    // The run ends only now, in the detail and in the row the launch registered, so the check below records it first.
    for (const file of [fixture, `${fixture}.run`]) fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), status: 'completed' }));
    return { mode, run, base, check, origin, receipts };
  };
  const prepared = await Promise.all(['--branch', '--no-worktree'].map(prepare));
  for (const { mode, run, base, check, origin, receipts } of prepared) {
    assert.equal(receipts(run.run).filter((r) => r.type === 'run').length, 0, `${mode}: the run was recorded before its own check`);
    const checked = await check(run.run);
    assert.equal(checked.recorded.delivery.outcome, 'refused', mode);
    assert.match(checked.recorded.delivery.reason, /missing or mismatched host launch proof/, mode);
    assert.equal(origin(), base, mode);
    assert.equal(receipts(run.run).find((r) => r.type === 'run').head, null, mode);
  }
});

test('contained heads need no claim, and missing run or task branches are refused', async () => {
  const { p, check, runCase, origin, receipts } = project();
  const base = origin();
  task(p, ['release', 'DH-1', '--reason', 'stop'], { as: 'codex:w1' });
  const contained = runCase({ commit: false, status: 'failed' });
  const unchanged = await check(contained.run);
  assert.equal(unchanged.recorded.delivery.outcome, 'unchanged');
  assert.equal(origin(), base);
  const missing = runCase({ status: 'failed' });
  git(p, 'update-ref', '-d', 'refs/heads/hb/hornbook-task-2');
  const noRun = await check(missing.run);
  assert.match(noRun.recorded.delivery.reason, /run branch hb\/hornbook-task-2: run branch is missing/);
  assert.equal(receipts(missing.run)[0].head, null);
  const noTask = runCase({ status: 'failed' });
  const remote = git(p, 'remote', 'get-url', 'origin');
  git(p, '--git-dir', remote, 'update-ref', '-d', 'refs/heads/hb/task/DH-1');
  const refused = await check(noTask.run);
  assert.match(refused.recorded.delivery.reason, /origin has no hb\/task\/DH-1/);
  assert.equal(origin(), '');
});


test('a stopped legacy receipt is replaced once after delivery', () => {
  const { p, hb, runCase, origin, receipts } = project();
  const base = origin();
  const run = runCase({ status: 'failed' });
  const provenance = JSON.parse(fs.readFileSync(path.join(run.art, 'provenance.json')));
  const { batch } = buildBatch({ run: run.run, workflow: 'hornbook-task', verdict: 'blocked', provenance, nodes: {} },
    { actor: 'claude:coord', artifacts: run.art, status: task(p, ['status', 'DH-1', '--json']), head: run.head, tree: run.tree });
  const file = path.join(run.art, 'legacy.json');
  fs.writeFileSync(file, JSON.stringify(batch));
  task(p, ['record-batch', '--file', file], { as: 'claude:coord' });
  const first = hb('--check', run.run, '--as', 'claude:coord');
  assert.deepEqual(first.out.recorded.delivery, { branch: 'hb/task/DH-1', from: base, to: run.head, outcome: 'pushed' });
  const written = receipts(run.run);
  assert.equal(written.filter((r) => r.type === 'run').length, 2);
  assert.equal(written.filter((r) => r.type === 'run').at(-1).delivery.outcome, 'pushed');
  hb('--check', run.run, '--as', 'claude:coord');
  assert.equal(receipts(run.run).length, written.length);
});
