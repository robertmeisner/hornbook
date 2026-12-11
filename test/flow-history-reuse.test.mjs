// DH-1925: readLedgerHistory keeps its finished replay in <git common dir>/hb/cache/ and hands it back, without
// replaying, while the ledger tip and the commits it found absent are unchanged.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { countedReceipts } from '../components/backlog/lib/state.mjs';
import { gitRun, makeLedgerFixture } from './ledger-history-fixture.mjs';

const keptFile = (f) => path.join(f.project, '.git', 'hb', 'cache', 'history-replay-1.json');

// One read, with the `git log` and `git cat-file --batch` processes it started.
function read(f) {
  const logs = [];
  const batches = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git' && args[0] === 'log') logs.push(args);
    if (command === 'git' && args[0] === 'cat-file' && args[1] === '--batch') batches.push(args);
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try {
    return { history: readLedgerHistory(f.project), logs, batches };
  } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
}

// A read with the kept replay deleted first: what a fresh replay gives.
function fresh(f) {
  fs.rmSync(keptFile(f), { force: true });
  return read(f).history;
}

// The comparison of AC #2: the result's data, the tip model's tasks and receipts, and every task's counted receipts.
function assertSame(actual, expected) {
  const { tipModel: a, ...restA } = actual;
  const { tipModel: e, ...restE } = expected;
  assert.deepEqual(restA, restE);
  assert.deepEqual(a.tasks, e.tasks);
  assert.deepEqual(a.receipts, e.receipts);
  assert.ok(e.tasks.size > 1, 'the fixture has several tasks');
  for (const id of e.tasks.keys()) assert.deepEqual(countedReceipts(a, id).valid, countedReceipts(e, id).valid, `counted receipts of ${id}`);
}

// A commit's id and the text that creates it, without creating it.
function pendingCommit(f, tag) {
  const blob = gitRun(f.project, ['hash-object', '-w', '--stdin'], { input: `${tag}\n` });
  const tree = gitRun(f.project, ['mktree'], { input: `100644 blob ${blob}\t${tag}.txt\n` });
  const text = `tree ${tree}\nparent ${f.baseCommit}\nauthor F <f@example.invalid> 1790000000 +0000\ncommitter F <f@example.invalid> 1790000000 +0000\n\n${tag}\n`;
  return { sha: gitRun(f.project, ['hash-object', '-t', 'commit', '--stdin'], { input: text }), text };
}

// APP-1 delivered on a real code commit, APP-2 approved and claimed, APP-3 drafted, and APP-4 verified on a code commit
// that, with `absent`, is not yet in the repository (`later` creates it).
function ledger(name, { absent = false } = {}) {
  const f = makeLedgerFixture(name);
  const later = absent ? pendingCommit(f, 'later') : null;
  const integrated = later?.sha ?? f.makeCodeCommit(f.baseCommit, 'c4');
  f.ledger.init('2026-11-01T00:00:00Z');
  const [t1, t2, t3, t4] = ['APP-1', 'APP-2', 'APP-3', 'APP-4'].map((id) => f.ledger.taskSpec(id, { created_date: '2026-11-02 00:00' }));
  const c1 = f.makeCodeCommit(f.baseCommit, 'c1');
  const approved = (t) => [
    f.ledger.receipt(t.id, 'draft', 'claude:drafter', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version }),
    f.ledger.receipt(t.id, 'grill', 'codex:rev', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version, findings: [] }),
    f.ledger.receipt(t.id, 'po-decision', 'human:alice', 'po', '2026-11-02T00:00:00Z', { outcome: 'approve', taskVersion: t.version, channel: 'ok' }),
    f.ledger.receipt(t.id, 'claim', 'codex:w1', 'implementer', '2026-11-02T00:00:00Z', { taskVersion: t.version, branch: `hb/task/${t.id}`, baseline: f.baseCommit }),
  ];
  const delivered = (t, head) => [
    f.ledger.receipt(t.id, 'run', 'codex:w1', 'implementer', '2026-11-02T01:00:00Z', { run: `r-${t.id}`, head, verdict: 'passed' }),
    f.ledger.receipt(t.id, 'review', 'claude:rev', 'coordinator', '2026-11-02T01:30:00Z', { base: f.baseCommit, head, findings: [] }),
    f.ledger.receipt(t.id, 'verify', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
      integrated: head, integration: 'main', range: { base: f.baseCommit, head }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }],
    }),
  ];
  f.ledger.commit('2026-11-02T01:00:00Z', [
    ...[t1, t2, t3, t4].map((t) => [t.file, t.raw]),
    ...approved(t1), ...approved(t2), ...approved(t4),
    f.ledger.receipt('APP-3', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t3.version }),
  ]);
  f.ledger.commit('2026-11-02T02:00:00Z', [...delivered(t1, c1), ...delivered(t4, integrated)]);
  return { ...f, c1, later };
}

test('AC #1 with the ledger unchanged, a repeated read starts no git log or git cat-file --batch process', () => {
  const f = ledger('reuse-warm');
  const cold = read(f);
  assert.ok(cold.logs.length > 0 && cold.batches.length > 0, 'a fresh replay reads the log and the blobs');
  const warm = read(f);
  assert.deepEqual({ logs: warm.logs, batches: warm.batches }, { logs: [], batches: [] });
});

test('AC #2 a reused replay answers the metrics readers as a fresh replay does', () => {
  const f = ledger('reuse-same');
  read(f);
  const warm = read(f).history;
  assertSame(warm, fresh(f));
});

test('AC #3 a new ledger commit brings a fresh replay', () => {
  const f = ledger('reuse-moved');
  read(f);
  read(f);
  f.ledger.commit('2026-11-02T03:00:00Z', [
    f.ledger.receipt('APP-2', 'run', 'codex:w1', 'implementer', '2026-11-02T03:00:00Z', { run: 'r-2', head: f.c1, verdict: 'passed' }),
  ]);
  const next = read(f);
  assert.ok(next.logs.length > 0, 'the moved tip is replayed');
  assertSame(next.history, fresh(f));
});

test('AC #3 a code commit the kept replay found absent, once created, brings a fresh replay', () => {
  const g = ledger('reuse-absent', { absent: true });
  const before = read(g).history;
  read(g);
  gitRun(g.project, ['hash-object', '-t', 'commit', '-w', '--stdin'], { input: g.later.text });
  const after = read(g).history;
  const { tipModel, ...data } = after;
  assert.notDeepEqual(data, (({ tipModel: _, ...rest }) => rest)(before), 'the created commit changes the history');
  assertSame(after, fresh(g));
});

test('AC #4 a corrupt kept file or one of another format is ignored and replaced', () => {
  const f = ledger('reuse-damaged');
  const expected = fresh(f);
  for (const bad of ['{"format": 1, "tip": ', JSON.stringify({ format: 999, tip: f.ledger.tip() })]) {
    fs.mkdirSync(path.dirname(keptFile(f)), { recursive: true });
    fs.writeFileSync(keptFile(f), bad);
    assertSame(read(f).history, expected);
    assertSame(read(f).history, expected);
  }
});
