// A passing harness-task run fast-forwards hb/task/<ID> on origin; every other case leaves it alone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commitOnTaskBranch, git, makeReady, setup, task } from './backlog-helpers.mjs';
import { hashFile } from '../src/util.mjs';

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
  // The task branches are cut from main, so main holds the active release and the run's surfaces are unchanged.
  const preexisting = Object.fromEntries(git(p, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(p, f))]));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, reused: {}, preexisting }));
  git(p, 'add', '.harness/ledger.json');
  git(p, 'commit', '-qm', 'harness test');
  git(p, 'push', '-q', 'origin', 'main');
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(p, id);
    task(p, ['claim', id], { as: 'codex:w1' });
  }
  const fixture = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { process.stdout.write(require('fs').readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const hb = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'utf8', env });
    let out = null;
    try { out = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1)); } catch { /* not a summary */ }
    return { ...r, out };
  };
  let n = 0;
  // A run whose worktree is a real git worktree of the project, cut from `from`, with one commit unless `commit` is false.
  const runCase = ({ from = 'origin/hb/task/DH-1', commit = true, provenance = 'DH-1', message = 'DH-1', status = 'completed', nodes = {} } = {}) => {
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
    const art = path.join(root, 'arch/artifacts/runs', run);
    fs.mkdirSync(path.join(art, 'reviews'), { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ task: `Backlog task ${provenance} (version x): Task`, release: 'test', baseline: git(p, 'rev-parse', from) }));
    fs.writeFileSync(path.join(art, 'reviews/1.json'), JSON.stringify({ n: 1, head, tree, verdict: 'approve', findings: [] }));
    const states = { ...Object.fromEntries(GATES.map((g) => [g, 'completed'])), 'review-r1': 'completed', ...nodes };
    fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'harness-task', status, user_message: `Backlog task ${message} (version x): Task`, working_path: wt,
      transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${run}.jsonl`, runs: [],
      nodes: Object.entries(states).map(([nodeId, state]) => ({ nodeId, state, ...(nodeId === 'review-r1' ? { outputPreview: '{"verdict":"approve"}' } : {}) })) }));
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
  test('a passing run is pushed; a contained head is unchanged; a diverged branch is refused', () => {
    const { p, hb, runCase, origin, receipts } = project();
    const base = origin();
    // #1, #2: fast-forward from the batch baseline.
    const one = runCase();
    const r1 = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.out.verdict, 'passed');
    assert.equal(origin(), one.head);
    const delivered = { branch: 'hb/task/DH-1', from: base, to: one.head, outcome: 'pushed' };
    assert.deepEqual(r1.out.recorded.delivery, delivered);
    assert.deepEqual(receipts(one.run).find((r) => r.type === 'run').delivery, delivered);
    const status = task(p, ['status', 'DH-1', '--json']);
    assert.equal(status.inputs.taskBranch, one.head);
    assert.ok(!JSON.stringify(status.gates).includes('no commits after the batch baseline'), JSON.stringify(status.gates));
    // #4: origin already at the run head.
    const two = runCase({ commit: false });
    assert.equal(two.head, one.head);
    const r2 = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(r2.out.recorded.delivery, { branch: 'hb/task/DH-1', from: one.head, to: one.head, outcome: 'unchanged' });
    assert.equal(receipts(two.run).find((r) => r.type === 'run').delivery.outcome, 'unchanged');
    assert.equal(origin(), one.head);
    // #5: origin one commit past the run head; --check leaves it alone.
    const past = commitOnTaskBranch(p, 'DH-1', 'src/dh-1/x.txt');
    const r5 = hb('--check', two.run, '--as', 'claude:coord');
    assert.equal(r5.status, 0, r5.stderr);
    assert.deepEqual(r5.out.recorded.delivery, { branch: 'hb/task/DH-1', from: past, to: past, outcome: 'unchanged' });
    assert.equal(origin(), past);
    // #3: a run cut before that commit has diverged from origin.
    const three = runCase({ from: one.head });
    const r3 = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(r3.status, 1);
    assert.equal(r3.out.verdict, 'passed');
    const reason = `origin hb/task/DH-1 is at ${short(past)}, which is not an ancestor of run head ${short(three.head)}; not pushed`;
    assert.match(r3.stderr, new RegExp(`task branch not delivered: ${reason}`));
    assert.equal(origin(), past);
    assert.deepEqual(receipts(three.run).find((r) => r.type === 'run').delivery, { branch: 'hb/task/DH-1', from: past, to: null, outcome: 'refused', reason });
  });

  test('--check delivers; a mismatched task, a non-passing run and a released claim leave the branch alone', () => {
    const { p, hb, runCase, origin, receipts } = project();
    const base = origin();
    // #8: failed, cancelled, paused and blocked runs are never delivered and carry no delivery.
    for (const over of [{ status: 'failed' }, { status: 'cancelled' }, { status: 'paused' }, { nodes: { 'final-gate': 'failed' } }]) {
      const why = JSON.stringify(over);
      const r = runCase(over);
      const res = hb('--check', r.run, '--as', 'claude:coord');
      assert.doesNotMatch(res.stderr, /task branch not delivered/, why);
      assert.equal(res.out.verdict, over.status === 'paused' ? 'paused' : 'blocked', why);
      assert.equal(res.out.recorded?.delivery, undefined, why);
      assert.equal(origin(), base, why);
      const written = receipts(r.run);
      assert.equal(written.length > 0, over.status !== 'paused', `${why} records receipts unless paused`);
      assert.ok(written.every((x) => !('delivery' in x)), why);
    }
    // #7: a released claim is not written to.
    task(p, ['release', 'DH-1', '--reason', 'stop'], { as: 'codex:w1' });
    const late = runCase();
    const r7 = hb('--check', late.run, '--as', 'claude:coord');
    assert.equal(r7.status, 1);
    assert.equal(r7.out.verdict, 'passed');
    assert.match(r7.stderr, /task branch not delivered: DH-1 has no active claim on hb\/task\/DH-1; not pushed/);
    assert.equal(origin(), base);
    // #9: --check on a passing run named DH-1 by Archon's run message, once DH-1 is claimed again.
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const one = runCase();
    const r9 = hb('--check', one.run, '--as', 'claude:coord');
    assert.equal(r9.status, 0, r9.stderr);
    assert.deepEqual(r9.out.recorded.delivery, { branch: 'hb/task/DH-1', from: base, to: one.head, outcome: 'pushed' });
    assert.equal(origin(), one.head);
    // #6: provenance names DH-2 while hb's message names DH-1, both at the end of a run and on --check.
    const dh2 = origin('DH-2');
    const mixed = runCase({ provenance: 'DH-2' });
    for (const args of [['harness-task', '--task', 'DH-1', '--as', 'codex:w1'], ['--check', mixed.run, '--as', 'claude:coord']]) {
      const r = hb(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.equal(r.out.verdict, 'passed');
      assert.match(r.stderr, /task branch not delivered: Archon's run message names DH-1 but the run's provenance names DH-2; not pushed/);
      assert.equal(origin(), one.head);
      assert.equal(origin('DH-2'), dh2);
    }
  });
});
