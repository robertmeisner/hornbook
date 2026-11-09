// A passing harness-task run fast-forwards hb/task/<ID> on origin; every other case leaves it alone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { hashFile, treeHash, walk } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';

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
  fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', gates: { 'harness-task': GATES }, tools: { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } } }));
  // The release copy holds the harness files the ledger names, as a build copies them, and its content hash is its folder's.
  // A run that names this release is checked against it and against the baseline ledger, as an installed release is.
  const relDir = path.join(p, '.harness/releases/test');
  for (const f of git(p, 'ls-files', '.harness/bin').split('\n').filter(Boolean)) {
    const dest = path.join(relDir, 'bin', f.slice('.harness/bin/'.length));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(p, f), dest);
  }
  const workflow = path.join(relDir, 'archon/harness/harness-task/harness-task.yaml');
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.copyFileSync(path.resolve('test/fixtures/legacy-review-workflow.yaml'), workflow);
  const surface = path.join(p, '.archon/workflows/harness/harness-task/harness-task.yaml');
  fs.mkdirSync(path.dirname(surface), { recursive: true });
  fs.copyFileSync(workflow, surface);
  git(p, 'add', '-f', '.archon/workflows/harness/harness-task/harness-task.yaml');
  const relJson = JSON.parse(fs.readFileSync(path.join(relDir, 'release.json'), 'utf8'));
  const content = treeHash(relDir, walk(relDir).filter((x) => x !== 'release.json'));
  const builder = builderIdentity();
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ ...relJson, skills: {}, content, lockFingerprint: 'lock' }));
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint: 'lock', builder }));
  importHost(ROOT, builder, { HB_HOME: home });
  // The task branches are cut from main, so main holds the active release and the run's surfaces are unchanged.
  const preexisting = Object.fromEntries(git(p, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(p, f))]));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: { '.archon/workflows/harness/harness-task/harness-task.yaml': hashFile(surface) }, reused: {}, preexisting }));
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
    if (args[0] === 'harness-task' && proof) fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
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
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ branch, task: `Backlog task ${provenance} (version x): Task`, release: 'test', lockFingerprint: 'lock', builder, baseline: git(p, 'rev-parse', from) }));
    fs.writeFileSync(path.join(art, 'reviews/1.json'), invalidReview ? '{' : JSON.stringify({ n: 1, head, tree, verdict: 'approve', findings: [] }));
    const states = { ...Object.fromEntries(GATES.map((g) => [g, 'completed'])), 'review-r1': 'completed', ...nodes };
    fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'harness-task', status, user_message: `Backlog task ${message} (version x): Task`, working_path: wt, checkout_baseline: { commit: git(p, 'rev-parse', from) },
      transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${run}.jsonl`, runs: [], ...eventMetadata,
      events: [{ workflow_run_id: run, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' } } }, { workflow_run_id: run, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, node_output: output } }],
      nodes: Object.entries(states).map(([nodeId, state]) => ({ nodeId, state, ...(nodeId === 'review-r1' ? { outputPreview: '{"verdict":"approve"}', execution: { attempt: { id: 'attempt-1' } } } : {}) })) }));
    return { run, head };
  };
  const origin = (id = 'DH-1') => git(p, 'ls-remote', 'origin', `refs/heads/hb/task/${id}`).split(/\s/)[0];
  // Every receipt this run wrote on the ledger, read raw.
  const receipts = (run) => {
    const { ledger, history } = task(p, ['history', '--json']);
    return history.map((h) => JSON.parse(git(p, 'show', `${ledger}:${h.receipt}`))).filter((r) => r.run === run);
  };
  return { p, hb, runCase, origin, receipts };
}

const short = (s) => s.slice(0, 12);

describe('hb run delivers a passing harness-task run to its task branch', () => {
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
    assert.match(r7.stderr, /task branch not delivered: run branch hb\/harness-task-\d+: DH-1 has no active claim on hb\/task\/DH-1; not pushed/);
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
    // #6: provenance names DH-2 while hb's message names DH-1, on the first check and on recheck.
    const dh2 = origin('DH-2');
    const mixed = runCase({ provenance: 'DH-2' });
    const mixedLaunch = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(mixedLaunch.status, 0, mixedLaunch.stderr);
    assert.equal(mixedLaunch.out.run, mixed.run);
    assert.equal(origin(), one.head);
    for (const args of [['--check', mixed.run, '--as', 'codex:w1'], ['--check', mixed.run, '--as', 'claude:coord']]) {
      const r = hb(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.equal(r.out.verdict, 'passed');
      assert.match(r.stderr, /task branch not delivered: run branch hb\/harness-task-\d+: Archon's run message names DH-1 but the run's provenance names DH-2; not pushed/);
      assert.equal(origin(), one.head);
      assert.equal(origin('DH-2'), dh2);
    }
    // Initial verification and rechecks use the same recorded evidence, including when the preview looks approving.
    for (const [output, verdict, diagnosis] of [
      [JSON.stringify({ findings: 'x'.repeat(300), verdict: 'approve' }), 'passed', null],
      ['{"verdict":"changes"}', 'blocked', /review mismatch/],
      ['{', 'blocked', /review unconfirmed/],
    ]) {
      const run = runCase({ output });
      const launched = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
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
