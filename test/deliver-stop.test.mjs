// A passing harness-task run fast-forwards hb/task/<ID> on origin; every other case leaves it alone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { hashFile } from '../src/util.mjs';
import { buildBatch } from '../src/archon.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATES = ['provenance', 'verify', 'final-gate'];

// A project with DH-1 and DH-2 claimed by codex:w1, and a fake Archon that prints one detail fixture.
function project() {
  const { project: p, root } = setup(2);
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
  const gates = { 'harness-task': GATES };
  const facts = writeWorkflows(relDir, gates, { 'harness-task': legacyWorkflow(GATES) });
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.archon/workflows/harness/harness-task/harness-task.yaml');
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
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(p, id);
    task(p, ['claim', id], { as: 'codex:w1' });
  }
  const fixture = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  let proof;
  const hb = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'utf8', env, windowsHide: true });
    if (args[0] === 'harness-task' && proof && !args.includes('--no-worktree') && !args.includes('--branch')) fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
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
    const branch = `hb/harness-task-${n}`;
    git(p, 'branch', branch, head);
    proof = { run, workflow: 'harness-task', deliveryLaunch: { task: message, branch } };
    fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
    const art = path.join(root, 'arch/artifacts/runs', run);
    fs.mkdirSync(path.join(art, 'reviews'), { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ branch, task: `Backlog task ${provenance} (version x): Task`, release: 'test', lockFingerprint, builder, baseline: git(p, 'rev-parse', from) }));
    fs.writeFileSync(path.join(art, 'reviews/1.json'), invalidReview ? '{' : JSON.stringify({ n: 1, head, tree, verdict: 'approve', findings: [] }));
    const states = { ...Object.fromEntries(GATES.map((g) => [g, 'completed'])), 'review-r1': 'completed', ...nodes };
    fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'harness-task', status, user_message: `Backlog task ${message} (version x): Task`, working_path: wt, checkout_baseline: { commit: git(p, 'rev-parse', from) },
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
  return { p, hb, runCase, origin, receipts, fixture };
}

test('a token-limit stop keeps its fix after its worktree is removed', () => {
  const { p, hb, runCase, origin, receipts } = project();
  const base = origin();
  const stopped = runCase({ status: 'cancelled', nodes: { 'fix-r1': 'completed' } });
  const review = stopped.head;
  fs.writeFileSync(path.join(stopped.wt, 'src/dh-1/fix.txt'), 'fix\n');
  git(stopped.wt, 'add', 'src/dh-1/fix.txt');
  git(stopped.wt, 'commit', '-qm', 'fix review');
  const tip = git(stopped.wt, 'rev-parse', 'HEAD');
  git(p, 'branch', '-f', 'hb/harness-task-1', tip);
  git(p, 'worktree', 'remove', stopped.wt);
  const journal = path.join(p, '.harness/runs.jsonl');
  const proof = fs.readFileSync(journal, 'utf8');
  const reason = 'run limit 66321308 of 60000000 tokens reached after step fix-r1';
  const stop = JSON.stringify({ run: stopped.run, stopped: reason }) + '\n';
  fs.writeFileSync(journal, stop);
  const refused = hb('--check', stopped.run, '--as', 'claude:coord');
  assert.equal(refused.out.recorded.delivery.outcome, 'refused');
  const before = receipts(stopped.run);
  assert.equal(before.length, 1);
  assert.equal(before[0].head, null);
  assert.equal(before[0].tree, null);
  assert.equal(origin(), base);
  fs.writeFileSync(journal, proof + stop);
  const result = hb('--check', stopped.run, '--as', 'claude:coord');
  assert.equal(result.out.verdict, 'blocked');
  assert.equal(result.out.stopped, reason);
  assert.ok(result.out.problems.includes(`spend limit: ${reason}`));
  assert.deepEqual(result.out.recorded.delivery, { branch: 'hb/task/DH-1', from: base, to: tip, outcome: 'pushed' });
  assert.equal(origin(), tip);
  const written = receipts(stopped.run);
  assert.equal(written.filter((r) => r.type === 'run').at(-1).head, tip);
  assert.equal(written.filter((r) => r.type === 'run').at(-1).stopped, reason);
  assert.equal(written.find((r) => r.type === 'review').head, review);
  const again = hb('--check', stopped.run, '--as', 'claude:coord');
  assert.equal(again.out.recorded.delivery.outcome, 'unchanged');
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
  fs.appendFileSync(journal, JSON.stringify({ run: run.run, workflow: 'harness-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/harness-task-999' } }) + '\n');
  const refused = hb('--check', run.run, '--as', 'claude:coord');
  assert.match(refused.out.recorded.delivery.reason, /run branch hb\/harness-task-1: missing or mismatched host launch proof/);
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
    assert.match(result.out.recorded.delivery.reason, /run branch hb\/harness-task-\d+:/, mode);
    assert.deepEqual(receipts(run.run).map((r) => r.type), ['run'], mode);
    assert.equal(origin(), mode === 'delete' ? '' : other.head, mode);
    if (mode === 'delete') git(p, 'push', '-q', 'origin', `${base}:refs/heads/hb/task/DH-1`);
  }
});


test('explicit branch and no-worktree launches cannot deliver a later caller commit', () => {
  const { p, hb, runCase, origin, receipts } = project();
  const base = origin();
  for (const mode of ['--branch', '--no-worktree']) {
    const run = runCase();
    const branch = `hb/harness-task-${Number(run.run.slice(-12))}`;
    fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), '');
    const args = mode === '--branch' ? ['--branch', branch] : ['--no-worktree'];
    const launched = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1', ...args);
    assert.equal(launched.status, 0, launched.stderr);
    fs.writeFileSync(path.join(run.wt, 'src/dh-1/later.txt'), 'later\n');
    git(run.wt, 'add', 'src/dh-1/later.txt');
    git(run.wt, 'commit', '-qm', 'later caller commit');
    const later = git(run.wt, 'rev-parse', 'HEAD');
    git(p, 'branch', '-f', branch, later);
    const checked = hb('--check', run.run, '--as', 'claude:coord');
    assert.equal(checked.out.recorded.delivery.outcome, 'refused', mode);
    assert.match(checked.out.recorded.delivery.reason, /missing or mismatched host launch proof/, mode);
    assert.equal(origin(), base, mode);
    assert.equal(receipts(run.run).find((r) => r.type === 'run').head, null, mode);
  }
});

test('contained heads need no claim, and missing run or task branches are refused', () => {
  const { p, hb, runCase, origin, receipts } = project();
  const base = origin();
  task(p, ['release', 'DH-1', '--reason', 'stop'], { as: 'codex:w1' });
  const contained = runCase({ commit: false, status: 'failed' });
  const unchanged = hb('--check', contained.run, '--as', 'claude:coord');
  assert.equal(unchanged.out.recorded.delivery.outcome, 'unchanged');
  assert.equal(origin(), base);
  const missing = runCase({ status: 'failed' });
  git(p, 'update-ref', '-d', 'refs/heads/hb/harness-task-2');
  const noRun = hb('--check', missing.run, '--as', 'claude:coord');
  assert.match(noRun.out.recorded.delivery.reason, /run branch hb\/harness-task-2: run branch is missing/);
  assert.equal(receipts(missing.run)[0].head, null);
  const noTask = runCase({ status: 'failed' });
  const remote = git(p, 'remote', 'get-url', 'origin');
  git(p, '--git-dir', remote, 'update-ref', '-d', 'refs/heads/hb/task/DH-1');
  const refused = hb('--check', noTask.run, '--as', 'claude:coord');
  assert.match(refused.out.recorded.delivery.reason, /origin has no hb\/task\/DH-1/);
  assert.equal(origin(), '');
});


test('a stopped legacy receipt is replaced once after delivery', () => {
  const { p, hb, runCase, origin, receipts } = project();
  const base = origin();
  const run = runCase({ status: 'failed' });
  const provenance = JSON.parse(fs.readFileSync(path.join(run.art, 'provenance.json')));
  const { batch } = buildBatch({ run: run.run, workflow: 'harness-task', verdict: 'blocked', provenance, nodes: {} },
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
