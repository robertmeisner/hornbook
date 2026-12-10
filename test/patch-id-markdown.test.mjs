// DH-1781: Markdown files are compared without their unchanged neighbour lines, so a clean lane merge whose only
// difference is another task's edit to the next paragraph counts as the reviewed patch; code keeps git's context.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { asker, rangeReasons, refreshCover } from '../components/backlog/lib/state.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { makeLedgerFixture, gitRun } from './ledger-history-fixture.mjs';

const sh = (cwd, ...args) => {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
};
const paragraphs = (...ps) => `${ps.join('\n\n')}\n`;

// The task changes paragraph 3 of `file`, main then changes paragraph 2, and the lane merges main into the task cleanly.
function laneMerge(file) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'patch-md-'));
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 't');
  const write = (...ps) => fs.writeFileSync(path.join(dir, file), paragraphs(...ps));
  const commit = (msg) => { sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', msg); return sh(dir, 'rev-parse', 'HEAD'); };
  write('one', 'two', 'three', 'four');
  const base = commit('base');
  sh(dir, 'checkout', '-qb', 'task');
  write('one', 'two', 'three by the task', 'four');
  const reviewed = commit('task');
  sh(dir, 'checkout', '-q', 'main');
  write('one', 'two by another task', 'three', 'four');
  const tip = commit('neighbour');
  sh(dir, 'checkout', '-q', 'task');
  sh(dir, 'merge', '-q', '--no-edit', 'main');
  assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), paragraphs('one', 'two by another task', 'three by the task', 'four'));
  return { ask: asker(dir), base, reviewed, tip, merge: sh(dir, 'rev-parse', 'HEAD') };
}

test('AC #1 a clean merge past a neighbouring Markdown paragraph edit counts as the reviewed patch', () => {
  const m = laneMerge('doc.md');
  const reviewedId = m.ask.patchId(m.base, m.reviewed);
  assert.match(reviewedId, /^[0-9a-f]{40}$/);
  assert.equal(m.ask.patchId(m.tip, m.merge), reviewedId);
});

test('AC #2 the same merge on a code file still differs from the reviewed patch', () => {
  const m = laneMerge('doc.mjs');
  const reviewedId = m.ask.patchId(m.base, m.reviewed);
  assert.match(reviewedId, /^[0-9a-f]{40}$/);
  assert.notEqual(m.ask.patchId(m.tip, m.merge), reviewedId);
});

test('AC #4 the history replay does not reuse a patch answer an earlier release saved', () => {
  const f = makeLedgerFixture('patch-md-history');
  const blob = gitRun(f.project, ['hash-object', '-w', '--stdin'], { input: paragraphs('one', 'two') });
  const tree = gitRun(f.project, ['mktree'], { input: `100644 blob ${blob}\tdoc.md\n` });
  const head = gitRun(f.project, ['commit-tree', tree, '-p', f.baseCommit, '-m', 'doc'], {
    env: { GIT_AUTHOR_DATE: '2026-10-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T00:00:00Z' },
  });
  f.ledger.init('2026-11-01T00:00:00Z');
  const t = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 00:00' });
  f.ledger.commit('2026-11-02T01:00:00Z', [
    [t.file, t.raw],
    f.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version }),
    f.ledger.receipt('APP-1', 'grill', 'codex:rev', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version, findings: [] }),
    f.ledger.receipt('APP-1', 'po-decision', 'human:alice', 'po', '2026-11-02T00:00:00Z', { outcome: 'approve', taskVersion: t.version, channel: 'ok' }),
    f.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T00:00:00Z', { taskVersion: t.version, branch: 'hb/task/APP-1', baseline: f.baseCommit }),
  ]);
  f.ledger.commit('2026-11-02T02:00:00Z', [
    f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T01:00:00Z', { run: 'r1', head, verdict: 'passed' }),
    f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T01:30:00Z', { base: f.baseCommit, head, findings: [] }),
    f.ledger.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
      integrated: head, integration: 'main', range: { base: f.baseCommit, head }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }],
    }),
  ]);
  const file = path.join(f.project, '.git', 'hb', 'cache', 'history-answers.json');
  const own = path.join(f.project, '.git', 'hb', 'cache', 'history-answers-2.json');
  const key = `p:${f.baseCommit}:${head}`;
  const now = asker(f.project).patchId(f.baseCommit, head);
  assert.match(now, /^[0-9a-f]{40}$/);
  // The answers file as the release before DH-1781 wrote it, with a made-up id for the Markdown-only range.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const old = JSON.stringify({ format: 1, answers: { [key]: 'a'.repeat(40) } });
  fs.writeFileSync(file, old);
  readLedgerHistory(f.project);
  // DH-1809: the format-1 file stays the older release's; this release keeps its answer in its own file.
  assert.equal(JSON.parse(fs.readFileSync(own, 'utf8')).answers[key], now);
  assert.equal(fs.readFileSync(file, 'utf8'), old);
});

// Under -U0 git trims the common tail of both files in 1 KiB blocks before diffing, so the length of the closing
// paragraph decides where an inserted blank line between two paragraphs lands (DH-636 on 2026-12-10).
const slideDoc = (closing, task) => [
  '# Doc', '', 'Intro.', '', 'After a full failure.', '', ...(task ? ['Full checks.', '', 'A waiter.', ''] : []),
  '## Why', '', '- one', '- two', '', closing, '',
].join('\n');

test('a merge whose Markdown blank line slides elsewhere without context still counts as the reviewed patch', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'patch-md-slide-'));
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 't');
  const write = (closing, task) => fs.writeFileSync(path.join(dir, 'doc.md'), slideDoc(closing, task));
  const commit = (msg) => { sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', msg); return sh(dir, 'rev-parse', 'HEAD'); };
  write('x'.repeat(1001), false);
  const base = commit('base');
  sh(dir, 'checkout', '-qb', 'task');
  write('x'.repeat(1001), true);
  const reviewed = commit('task');
  sh(dir, 'checkout', '-q', 'main');
  write('x'.repeat(1000), false);
  const tip = commit('closing paragraph');
  sh(dir, 'checkout', '-q', 'task');
  sh(dir, 'merge', '-q', '--no-edit', 'main');
  const merge = sh(dir, 'rev-parse', 'HEAD');
  assert.equal(fs.readFileSync(path.join(dir, 'doc.md'), 'utf8'), slideDoc('x'.repeat(1000), true));
  const ask = asker(dir);
  // The precondition: without context the two ids differ, so only the context-full comparison sees the match.
  assert.notEqual(ask.patchId(tip, merge), ask.patchId(base, reviewed));
  const ctx = { id: 'DH-1', ask: () => ask, batchBaseline: base, reviewedHead: reviewed, codeRechecks: [], codeAdjudications: [], implementers: new Set() };
  assert.deepEqual(rangeReasons(ctx, { reviewedHead: reviewed, range: { base: tip, head: merge } }), { reasons: [], open: [], samePatch: true });
  assert.deepEqual(refreshCover(ask, { reviewed, head: merge, integrationTip: tip, batchBaseline: base }), [merge]);
});
