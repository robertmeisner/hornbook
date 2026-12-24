// DH-2818: hb clean --yes holds the lock on origin's hb/backlog only for the removals a backlog change can keep, gives
// it back after about a second with a longer pause, never reads a run list under it and waits for another holder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git, importCommits } from './backlog-helpers.mjs';
import { inProcess, project, writeRuns } from './clean-fixture.mjs';
import { cleanRemove } from '../src/clean.mjs';

const RECEIPT = 'receipts/DH-77/20260101T000000000Z-claim-aaaaaaaa.json';
const branch = (n) => `hb/hornbook-task-${n}`;
const lockOf = (f) => path.join(f.remote, 'refs/heads/hb/backlog.lock');
// Another backlog writer: one try to commit a claim receipt that names a branch. Returns git's refusal, or null.
function pushReceipt(f, name) {
  try {
    importCommits(f.remote, 'refs/heads/hb/backlog', [{ files: { [RECEIPT]: JSON.stringify({ type: 'claim', task: 'DH-77', branch: name, baseline: 'main' }) }, message: 'claim' }]);
    return null;
  } catch (e) { return String(e.stderr || e.message); }
}
// A project with a backlog and a run worktree per row [folder, run number, Archon's status, verdict] on its own branch.
function runsFixture(rows) {
  const f = project({ backlog: true });
  for (const [w, n] of rows) git(f.project, 'worktree', 'add', '-q', '-b', branch(n), f.wt(w), 'main');
  writeRuns(f, rows);
  return f;
}
const probe = (f, wait = 0) => fs.writeFileSync(path.join(f.root, 'probe.json'), JSON.stringify({ lock: lockOf(f), wait }));
const probed = (f) => fs.readFileSync(path.join(f.root, 'probe.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
// Milliseconds on the clock of the fixture's `end`: no setting of the time moves it, and all processes of a computer share it.
const clock = () => Number(process.hrtime.bigint() / 1000000n);
const heads = (f) => new Set(git(f.project, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads').split('\n'));

test('the backlog can be written while a failed run is given up, and what the write names stays', () => {
  const f = runsFixture([['F1', 1, 'failed', 'blocked'], ['F2', 2, 'failed', 'blocked']]);
  git(f.project, 'branch', branch(99), 'main');
  let refused;
  const r = inProcess(f, () => cleanRemove(f.project, { print: (text) => {
    if (refused === undefined && /^removed worktree /.test(text)) refused = pushReceipt(f, branch(99));
  } }));
  assert.equal(refused, null);
  assert.deepEqual(r.failed.map((i) => [i.kind, i.name, i.reason]), [['branch', branch(99), `named by receipt ${RECEIPT} since the listing`]]);
  assert.equal(r.removed.length, r.remove.length - 1);
  assert.ok(!fs.existsSync(f.wt('F1')) && !fs.existsSync(f.wt('F2')));
  assert.ok(heads(f).has(branch(99)) && !heads(f).has(branch(1)) && !heads(f).has(branch(2)));
  assert.ok(!fs.existsSync(lockOf(f)));
});

for (const completedWorktreesOnly of [false, true]) {
  test(`no run list is read while the backlog is locked${completedWorktreesOnly ? ', with only completed worktrees' : ''}`, () => {
    const f = runsFixture([['P1', 1, 'completed', 'passed'], ['F2', 2, 'failed', 'blocked'], ['P3', 3, 'completed', 'passed']]);
    const r = inProcess(f, () => cleanRemove(f.project, { completedWorktreesOnly, beforeRemove: () => probe(f) }));
    assert.deepEqual(r.failed, []);
    const calls = probed(f);
    const locked = (name) => calls.filter((c) => c.call.startsWith(name)).map((c) => c.locked);
    assert.deepEqual(locked('complete'), [true, true], 'the worktree of a passed run goes under the lock');
    assert.ok(locked('workflow runs').length > 0);
    assert.deepEqual(locked('workflow abandon'), completedWorktreesOnly ? [] : [false]);
    assert.ok(!locked('workflow runs').includes(true), JSON.stringify(calls));
  });
}

test('the lock is given back between two slow removals and the second is judged again', () => {
  const f = runsFixture([['P1', 1, 'completed', 'passed'], ['P2', 2, 'completed', 'passed'], ['P3', 3, 'completed', 'passed']]);
  const second = {};
  let refused;
  const taken = [];
  const r = inProcess(f, () => cleanRemove(f.project, {
    beforeRemove: ({ remove }) => { probe(f, 1200); Object.assign(second, remove.filter((i) => i.kind === 'worktree')[1]); },
    beforeLock: () => { if (taken.length === 1 && refused === undefined) refused = pushReceipt(f, second.branch); },
    afterLock: () => taken.push(clock()),
  }));
  assert.equal(refused, null, 'the lock is taken a second time, and the write before it lands');
  assert.deepEqual(r.failed.map((i) => [i.name, i.reason]), [[second.name, `branch ${second.branch}: named by receipt ${RECEIPT} since the listing`]]);
  assert.equal(r.removed.length, 2);
  assert.ok(fs.existsSync(second.path) && heads(f).has(second.branch));
  const end = probed(f).find((c) => c.call.startsWith('complete')).end;
  const [held, free] = [end - taken[0], taken[1] - end];
  assert.ok(free >= held + 1000 - 20, `held ${held} ms, then free ${free} ms`);
});

test('a lock another write holds for a moment is waited for', async () => {
  const f = project({ backlog: true });
  git(f.project, 'branch', branch(1), 'main');
  let writer;
  const r = inProcess(f, () => cleanRemove(f.project, { beforeLock: () => {
    if (writer) return;
    fs.writeFileSync(lockOf(f), '');
    writer = spawn(process.execPath, ['-e', 'setTimeout(() => fs.rmSync(process.argv[1]), 700)', lockOf(f)], { stdio: 'ignore', windowsHide: true });
  } }));
  if (writer.exitCode === null) await once(writer, 'exit');
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.removed.map((i) => i.name), [branch(1)]);
});
