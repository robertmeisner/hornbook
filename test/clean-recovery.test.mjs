import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanPlan, cleanRemove, retireRun } from '../src/clean.mjs';
import { cleanFinished } from '../src/clean-finished.mjs';
import { fixtures, git, task, writeJsonFile } from './backlog-helpers.mjs';
import { hb, inProcess, project, runId } from './clean-fixture.mjs';

const question = 'coordinator: which migration applies?';
const actor = 'codex:w1', id = 'DH-1', workflow = 'hornbook-task';
const at = '2026-11-10T01:00:00.000Z';
const source = runId(1), branch = 'hb/hornbook-task-1';

function fixture() {
  const f = project(), p = f.project;
  git(f.remote, 'fetch', '-q', fixtures.claimed().remote, 'refs/heads/hb/*:refs/heads/hb/*');
  git(p, 'fetch', '-q', 'origin');
  const { claim, version } = task(p, ['status', id, '--json']);
  const rows = [], runs = [];
  const save = (scopeFallback = false) => {
    fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), rows.map(row => JSON.stringify(row) + '\n').join(''));
    writeJsonFile(f.root, 'runs.json', { runs, total: runs.length, scopeFallback });
  };
  function build(n, { status = 'failed', share, proof = {}, stop = true } = {}) {
    const run = runId(n), wt = share?.wt ?? f.wt(String(n));
    const name = share?.launch.branch ?? 'hb/hornbook-task-' + n;
    if (!share) git(p, 'worktree', 'add', '-q', '-b', name, wt, 'origin/hb/task/DH-1');
    const baseline = git(wt, 'rev-parse', 'HEAD');
    const launch = { task: id, version, actor, branch: name, claimReceipt: claim.receipt, claimBaseline: claim.baseline, baseline, release: 'test', ...proof };
    const text = `Backlog task ${id} (version ${launch.version.slice(0, 12)}): Task 1`;
    const provenance = { run, task: text, workflow, branch: name, baseline, claimBaseline: claim.baseline, release: 'test', criteriaSnapshot: { id, version: launch.version.slice(0, 12) } };
    const artifacts = path.join(f.root, 'archon/artifacts/runs', run);
    fs.mkdirSync(artifacts, { recursive: true });
    const row = { id: run, workflow_name: workflow, user_message: text, working_path: wt, status, checkout_baseline: { commit: baseline }, output_root: path.join(f.root, 'archon') };
    runs.push(row);
    rows.push({ run, workflow, deliveryLaunch: launch });
    const verdict = { run, workflow, artifacts, verdict: status === 'completed' ? 'passed' : 'blocked', at };
    const record = { run, workflow, artifacts, verdict: verdict.verdict, status, completedAt: at, workingPath: wt, provenance };
    const write = (file, value) => writeJsonFile(artifacts, file + '.json', value);
    write('provenance', provenance);
    if (status !== 'running') {
      rows.push(verdict);
      write('run-record', record);
      write('task-context', { id, version: launch.version });
      write('implement-diagnostic', { blocked: false });
    }
    const block = () => {
      write('implement-diagnostic', { blocked: true, coordinatorItems: [question] });
      write('implement-stop', { coordinatorItems: [question], remaining: [question] });
    };
    if (stop) block();
    return { wt, launch, row, record, verdict, artifacts, write, block };
  }
  const plan = () => inProcess(f, () => cleanPlan(p));
  const answer = (...args) => task(p, ['interpret', id, '--run', source, '--question', question, ...args], { as: 'human:robert' });
  return { ...f, p, rows, runs, save, build, plan, answer };
}

function kept(result, s) {
  const item = result.keep.find(i => i.path === s.wt);
  assert.ok(item, 'cleanup offered removal of the coordinator stop');
  assert.ok(!result.remove.some(i => i.path === s.wt || i.name === s.launch.branch));
  return item.reason;
}

function intact(f, s) {
  assert.ok(!fs.existsSync(path.join(f.root, 'calls.jsonl')), 'no abandonment or completion');
  assert.equal(git(s.wt, 'branch', '--show-current'), branch);
}

for (const [decision, command, ...args] of [
  ['open', 'hb task next-step DH-1'],
  ['done', 'hb run --resume ' + source, '--done', 'Migration complete.'],
  ['interpreted', 'hb run hornbook-task --task DH-1', '--criterion', '1', '--answer', 'Use the approved migration.', '--widen-scope', 'no'],
]) test('coordinator preview ' + decision, () => {
  const f = fixture(), s = f.build(1);
  fs.writeFileSync(path.join(s.wt, 'work'), 'saved');
  git(s.wt, 'add', 'work');
  git(s.wt, 'commit', '-qm', 'Save the work');
  f.save();
  if (args.length) f.answer(...args);
  const plain = hb(f, []), json = hb(f, ['--json']);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(json.status, 0, json.stderr);
  const reason = kept(json.out, s);
  assert.ok(plain.stdout.includes(`keep worktree ${s.wt}: ${reason}`), plain.stdout);
  assert.ok(reason.includes(id) && reason.includes(source) && reason.includes(command + ' --as ' + actor), reason);
  assert.doesNotMatch(reason, decision === 'done' ? /--adopt|hb run hornbook-task/ : /--adopt|--resume/);
  assert.deepEqual(json.out.estimates.failed, { count: 0, bytes: 0 });
  assert.match(plain.stdout, /failed: 0 worktrees \(0 bytes\)/);
  if (!args.length) assert.ok(task(f.p, ['next-step', id], { as: actor }).includes(question));
  intact(f, s);
});

test('automatic retirement keeps the claimed stop in both the sweep and targeted removal', () => {
  const f = fixture(), s = f.build(1);
  f.save();
  inProcess(f, () => { cleanFinished(f.p, runId(2), { print: assert.fail }); return true; });
  intact(f, s);
  const lines = inProcess(f, () => retireRun(f.p, source, s.wt));
  assert.ok(lines.some(line => line.startsWith('kept worktree') && line.includes(source)), lines.join('\n'));
  intact(f, s);
});

for (const change of ['artifacts', 'claim', 'attribution']) test('recovery after listing protects the checkout and branches on a change of ' + change, () => {
  const f = fixture(), s = f.build(1, { stop: change === 'claim' });
  git(f.p, 'push', '-q', 'origin', branch);
  if (change === 'attribution') {
    f.rows.splice(0, 2, { run: source, verdict: 'blocked' });
    f.runs[0] = { id: source, status: 'failed', working_path: s.wt };
  }
  f.save();
  const ref = 'refs/heads/hb/backlog', claimed = git(f.remote, 'rev-parse', ref);
  if (change === 'claim') git(f.remote, 'update-ref', ref, claimed + '^', claimed);
  const result = inProcess(f, () => cleanRemove(f.p, { archive: change === 'artifacts', beforeRemove({ remove }) {
    assert.ok(remove.some(i => i.path === s.wt));
    assert.ok(remove.some(i => i.kind === 'branch' && i.name === branch));
    if (change === 'claim') git(f.remote, 'update-ref', ref, claimed, claimed + '^');
    else {
      s.block();
      if (change === 'attribution') {
        f.rows.splice(0, 1, { run: source, workflow, deliveryLaunch: s.launch }, s.verdict);
        f.runs[0] = s.row;
        f.save();
      }
    }
  } }));
  assert.match(result.failed.find(i => i.path === s.wt)?.reason ?? '', /coordinator|recovery/i);
  assert.ok(result.failed.some(i => i.kind === 'branch' && i.name === branch));
  assert.equal(git(f.remote, 'rev-parse', branch), git(s.wt, 'rev-parse', 'HEAD'));
  intact(f, s);
  kept(inProcess(f, () => cleanRemove(f.p, { archive: true })), s);
  intact(f, s);
});

for (const missing of ['launch', 'diagnostic', 'listing', 'baseline']) test('uncertain source missing ' + missing, () => {
  const f = fixture(), s = f.build(1);
  if (missing === 'launch') f.rows.shift();
  else if (missing === 'listing') f.runs.pop();
  else if (missing === 'baseline') {
    delete s.row.checkout_baseline;
    s.write('run-record', { ...s.record, baseline: null });
  } else fs.writeFileSync(path.join(s.artifacts, 'implement-diagnostic.json'), '{');
  f.save();
  if (missing === 'baseline') f.answer('--done', 'Migration complete.');
  const reason = kept(inProcess(f, () => cleanRemove(f.p)), s);
  assert.match(reason, new RegExp(missing, 'i'));
  assert.doesNotMatch(reason, /--resume|--adopt|hb run hornbook-task/);
  intact(f, s);
});

test('uncertain source with only a ledger answer keeps just the answered run', () => {
  const f = fixture(), s = f.build(1), other = f.build(2, { stop: false });
  f.save();
  f.answer('--done', 'Migration complete.');
  f.rows.splice(0, f.rows.length, s.verdict, other.verdict);
  for (const run of [s, other]) fs.renameSync(run.artifacts, run.artifacts + '-missing');
  f.save();
  const plan = f.plan();
  assert.match(kept(plan, s), /inspect.*artifacts/i);
  assert.deepEqual(plan.remove.filter(i => i.kind === 'worktree').map(i => i.path), [other.wt]);
});

test('uncertain source on detached HEAD keeps both copies of its launch branch', () => {
  const f = fixture(), s = f.build(1);
  git(f.p, 'push', '-q', 'origin', branch);
  git(s.wt, 'switch', '-q', '--detach');
  f.save();
  const result = inProcess(f, () => cleanRemove(f.p));
  kept(result, s);
  for (const repo of [f.p, f.remote]) assert.equal(git(repo, 'rev-parse', branch), s.launch.baseline);
});

test('recovery after listing rechecks receipt settlement for an in-place resume', () => {
  const f = fixture(), s = f.build(1);
  f.save();
  f.answer('--done', 'Migration complete.');
  s.row.status = 'completed';
  f.rows.push({ run: source, recovery: 'resume', state: 'started', attempt: 1 }, { ...s.verdict, verdict: 'passed', attempt: 1 });
  const passed = { ...s.record, status: 'completed', verdict: 'passed', attempt: 1 };
  s.write('run-record', passed);
  f.save();
  const result = inProcess(f, () => cleanRemove(f.p, { completedWorktreesOnly: true, beforeRemove({ remove }) {
    assert.ok(remove.some(i => i.path === s.wt));
    s.write('run-record', { ...passed, unfinished: 'delivery or receipts refused' });
  } }));
  assert.match(result.failed.find(i => i.path === s.wt)?.reason ?? '', /settle|unfinished/i);
  const preview = f.plan();
  kept(preview, s);
  assert.deepEqual(preview.estimates.successful, { count: 0, bytes: 0 });
  intact(f, s);
  s.write('run-record', passed);
  assert.ok(inProcess(f, () => cleanRemove(f.p)).removed.some(i => i.path === s.wt));
});

test('replacement attempt must settle the same claim before the earlier source can go', () => {
  const f = fixture(), s = f.build(1);
  f.save();
  f.answer('--criterion', '1', '--answer', 'Use the approved migration.', '--widen-scope', 'no');
  const old = f.build(3, { proof: { claimReceipt: 'receipts/DH-1/older.json' } });
  const stale = f.build(4, { proof: { version: 'a'.repeat(64) } });
  const ordinary = f.build(5, { stop: false });
  f.build(2, { stop: false });
  f.rows.at(-1).verdict = 'launch-failed';
  f.save();
  const preview = f.plan();
  for (const other of [old, stale, ordinary]) assert.ok(preview.remove.some(i => i.path === other.wt));
  kept(preview, s);
  const later = f.build(6, { status: 'completed', stop: false });
  f.rows.pop();
  f.save();
  kept(f.plan(), s);
  f.rows.push(later.verdict);
  later.write('run-record', { ...later.record, unfinished: 'delivery or receipts refused' });
  f.save();
  kept(f.plan(), s);
  later.write('run-record', later.record);
  f.rows.push({ run: runId(6), recovery: 'resume', state: 'started', attempt: 1 });
  f.save();
  kept(f.plan(), s);
  f.rows.push({ ...later.verdict, attempt: 1 });
  f.save();
  kept(f.plan(), s);
  later.write('run-record', { ...later.record, attempt: 1 });
  later.launch.claimReceipt = old.launch.claimReceipt;
  f.save();
  kept(f.plan(), s);
  later.launch.claimReceipt = s.launch.claimReceipt;
  f.save();
  const result = inProcess(f, () => cleanRemove(f.p, { only: i => i.path === s.wt || i.name === branch }));
  assert.ok(result.removed.some(i => i.path === s.wt), JSON.stringify(result.failed));
  assert.ok(!fs.existsSync(s.wt));
});

test('replacement attempt by adoption directs only a bound successor on this checkout', () => {
  const f = fixture(), s = f.build(1);
  const continuation = { mode: 'adopt', sourceRun: source };
  f.rows.push({ run: source, recovery: 'adopt', state: 'starting', attempt: 1 },
    { workflow, deliveryLaunch: { ...s.launch, continuation } });
  f.save();
  const pending = kept(f.plan(), s);
  assert.match(pending, /inspect|unbound/i);
  assert.doesNotMatch(pending, /--check|--resume|--adopt/);
  f.build(2, { share: s, status: 'running', proof: { continuation }, stop: false });
  const bound = f.rows.pop();
  f.rows.push({ run: source, recovery: 'adopt', state: 'started', continuedBy: runId(2), attempt: 1 });
  f.save();
  assert.ok(kept(f.plan(), s).includes('hb run --check ' + runId(2)));
  f.rows.pop();
  f.rows.push(bound);
  f.save();
  const reason = kept(inProcess(f, () => cleanRemove(f.p)), s);
  assert.ok(reason.includes('hb run --check ' + runId(2)), reason);
  assert.doesNotMatch(reason, /--resume|--adopt/);
  intact(f, s);
});

test('replacement attempt cannot use a foreign pass or give up a retained checkout', () => {
  const f = fixture(), s = f.build(1);
  const other = f.build(2, { status: 'completed', stop: false });
  other.row.metadata = { workflow_source: { origin: fixtures.claimed().project } };
  f.save();
  const scoped = f.plan();
  kept(scoped, s);
  assert.match(kept(scoped, other), /another repository/);
  f.save(true);
  const result = f.plan();
  assert.match(kept(result, other), /another repository/);
  kept(result, s);
  s.row.status = 'cancelled';
  f.save(true);
  kept(f.plan(), s);
  git(f.p, 'worktree', 'remove', s.wt);
  f.rows.push({ run: source, operatorStopResolution: 'abandoned' });
  f.save(true);
  const released = inProcess(f, () => cleanRemove(f.p));
  assert.ok(released.removed.some(i => i.kind === 'branch' && i.name === branch));
  assert.ok(!fs.existsSync(path.join(f.root, 'calls.jsonl')));
});

test('replacement attempt no longer needed for a settled task', () => {
  const f = fixture(), s = f.build(1);
  f.save();
  git(f.remote, 'fetch', '-q', fixtures.at('DONE').remote, '+refs/heads/hb/*:refs/heads/hb/*', '+refs/heads/main:refs/heads/main');
  const plan = f.plan();
  assert.equal(task(f.p, ['status', id, '--ref', 'origin/hb/backlog', '--json']).stage, 'DONE');
  assert.ok(plan.remove.some(i => i.path === s.wt), JSON.stringify(plan.keep));
});
