// A task whose branch holds the reviewed code of another open task (DH-2836): hb lane prep leaves it out and a single
// landing refuses it before its run, both naming the other task. A real backlog and a local bare origin.
import assert from 'node:assert/strict';
import test from 'node:test';
import { git, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { buildModel, deriveTask } from '../components/backlog/lib/state.mjs';
import { launchIntegrate } from '../src/integrate.mjs';
import { COORD, fixture, originMain } from './lane-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

const branchHead = (p, id) => git(p.remote, 'rev-parse', `refs/heads/hb/task/${id}`);
const move = (p, id, sha) => {
  git(p.project, 'push', '-q', '--force', 'origin', `${sha}:refs/heads/hb/task/${id}`);
  git(p.project, 'fetch', '-q', 'origin');
};
// Records the run and the review of the task's branch head, so a task whose branch moved is back at VERIFY.
const review = (p, id, claimant) => {
  const t = tmp(), head = branchHead(p, id);
  const { batchBaseline: base } = task(p.project, ['status', id, '--json']);
  task(p.project, ['record', id, 'run', '--file', writeJsonFile(t, 'run.json', { run: `run-${id}-${head.slice(0, 8)}`, head, verdict: 'pass', claimant, role: 'implementer' })], { as: claimant });
  task(p.project, ['record', id, 'review', '--file', writeJsonFile(t, 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  assert.equal(stageOf(p.project, id), 'VERIFY');
};
// Commits on top of the branch of `id`: a merge of the branch of `other`, or an empty commit.
const commitOn = (p, id, other = null) => {
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', `work-${id}`, `origin/hb/task/${id}`);
  if (other) git(p.project, 'merge', '-q', '--no-ff', '-m', `Take in ${other}`, `origin/hb/task/${other}`);
  else git(p.project, 'commit', '-q', '--allow-empty', '-m', `${id} goes on`);
  move(p, id, 'HEAD');
  git(p.project, 'checkout', '-q', 'main');
};
// DH-2 takes in the reviewed head of DH-1, with a merge commit or by moving to it, and is reviewed again.
const carry = (p, how = 'merge') => {
  const carried = branchHead(p, 'DH-1');
  if (how === 'merge') commitOn(p, 'DH-2', 'DH-1');
  else move(p, 'DH-2', carried);
  review(p, 'DH-2', 'codex:w2');
  return carried;
};
// The owner sends DH-1 back to IMPLEMENTING, which ends its claim, so it stands at READY until it is claimed again.
const sendBack = (p) => {
  task(p.project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'not good yet', '--channel', 'chat: send it back'], { as: 'human:robert' });
  assert.equal(stageOf(p.project, 'DH-1'), 'READY');
};
const tasksOf = (prep) => prep.steps.map((s) => s.task);
// DH-2 is left out with one line that names the commit, DH-1, its stage and what to do; the lane is what it was before.
const leftOut = (prep, carried, stage, on = [], missing = ['DH-2']) => {
  const lines = prep.lines.filter((l) => l.startsWith('DH-2: '));
  assert.equal(lines.length, 1, prep.lines.join('\n'));
  assert.match(lines[0], new RegExp(`^DH-2: left out: .*${carried.slice(0, 12)}.* DH-1.* ${stage}.*land DH-1 first.*close DH-1`));
  assert.deepEqual([tasksOf(prep), prep.missing, prep.ok], [on, missing, false]);
  const [{ task: id, from: [{ reason, ...from }] }] = prep.carrying;
  assert.deepEqual([id, from], ['DH-2', { task: 'DH-1', stage, commits: [carried] }]);
};
const worktreeOf = (prep) => prep.lines[0].match(/; worktree (.+)$/)[1];

for (const how of ['merge', 'forward']) {
  test(`code of a task that was sent back does not get onto the lane inside another task (${how})`, () => {
    const p = fixture();
    const carried = carry(p, how);
    sendBack(p);
    const start = originMain(p);
    const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
    leftOut(prep, carried, 'READY', [], ['DH-1', 'DH-2']);
    assert.equal(prep.head, start);
    const wt = worktreeOf(prep);
    assert.deepEqual([git(wt, 'rev-parse', 'HEAD'), git(wt, 'status', '--porcelain')], [start, '']);
  });
}

test('a newer commit without a review on the other task leaves the carrying task out', () => {
  const p = fixture();
  const carried = carry(p);
  commitOn(p, 'DH-1');
  assert.equal(stageOf(p.project, 'DH-1'), 'REVIEW');
  leftOut(lanePrep(p.project, ['DH-2']), carried, 'REVIEW');
});

test('two finished tasks land together once the one whose code is contained goes first', () => {
  const p = fixture();
  const carried = carry(p);
  leftOut(lanePrep(p.project, ['DH-2', 'DH-1']), carried, 'VERIFY', ['DH-1']);
  const second = lanePrep(p.project, ['DH-2']);
  assert.deepEqual([second.ok, tasksOf(second)], [true, ['DH-1', 'DH-2']], second.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const landed = laneLand(p.project, { actor: COORD });
  assert.deepEqual([landed.ok, landed.tasks], [true, ['DH-1', 'DH-2']], landed.lines.join('\n'));
  assert.deepEqual([stageOf(p.project, 'DH-1'), stageOf(p.project, 'DH-2')], ['ACCEPTANCE', 'ACCEPTANCE']);
});

test('a task takes over the work of a closed one', () => {
  const p = fixture();
  carry(p);
  sendBack(p);
  task(p.project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'DH-2 takes it over'], { as: 'human:robert' });
  const prep = lanePrep(p.project, ['DH-2']);
  assert.deepEqual([prep.ok, tasksOf(prep)], [true, ['DH-2']], prep.lines.join('\n'));
});

test('a commit the integration branch already holds does not count', () => {
  const p = fixture();
  carry(p);
  git(p.project, 'checkout', '-q', '-B', 'hand', 'origin/main');
  git(p.project, 'merge', '-q', '--no-ff', '-m', 'Merge DH-2 by hand', 'origin/hb/task/DH-2');
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'checkout', '-q', 'main');
  sendBack(p);
  const prep = lanePrep(p.project, ['DH-2']);
  assert.deepEqual([prep.ok, prep.contained.map((c) => c.task)], [true, ['DH-2']], prep.lines.join('\n'));
  assert.equal(prep.lines.some((l) => l.includes('cannot land yet')), false, prep.lines.join('\n'));
});

test('of two tasks with the same head the one reviewed first joins', () => {
  const p = fixture();
  carry(p, 'forward');
  assert.equal(branchHead(p, 'DH-1'), branchHead(p, 'DH-2'));
  const prep = lanePrep(p.project, ['DH-1']);
  assert.deepEqual([prep.ok, tasksOf(prep)], [true, ['DH-1']], prep.lines.join('\n'));
});

test('another task whose branch was only moved here, without a review of it, does not count', () => {
  const p = fixture();
  move(p, 'DH-1', branchHead(p, 'DH-2'));
  const prep = lanePrep(p.project, ['DH-2']);
  assert.deepEqual([prep.ok, tasksOf(prep)], [true, ['DH-2']], prep.lines.join('\n'));
});

test('a single landing refuses before its run starts and names the other task', () => {
  const p = fixture();
  const preflight = () => launchIntegrate(p.project, { task: 'DH-2', actor: COORD, preflight: true, listRuns: () => ({ runs: [] }) });
  assert.equal(preflight(), null, 'without code of DH-1');
  const carried = carry(p);
  sendBack(p);
  assert.throws(preflight, (e) => e.code === 'range-differs' && e.message.includes('DH-1') && e.message.includes(carried.slice(0, 12)));
});

test('the ledger reads no receipt of a task stored as closed to answer the question', () => {
  const p = fixture();
  carry(p);
  sendBack(p);
  task(p.project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'DH-2 takes it over'], { as: 'human:robert' });
  const names = git(p.project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const { history } = task(p.project, ['history', '--json']);
  const model = buildModel(new Map(names.map((n) => [n, git(p.project, 'show', `origin/hb/backlog:${n}`)])), new Map(history.map((r, index) => [r.receipt, { index }])));
  const read = new Set(), get = model.receipts.get.bind(model.receipts);
  model.receipts.get = (id) => { read.add(id); return get(id); };
  const ask = () => deriveTask(model, 'DH-2', { repo: p.project, probe: { base: originMain(p), head: branchHead(p, 'DH-2') } }).probe;
  assert.equal(model.tasks.get('DH-1').meta.status, 'CLOSED');
  assert.deepEqual([ask().carried, read.has('DH-1')], [[], false]);
  // The same question does read a task that is stored as open.
  model.tasks.get('DH-1').meta.status = 'IMPLEMENTING';
  ask();
  assert.equal(read.has('DH-1'), true);
});
