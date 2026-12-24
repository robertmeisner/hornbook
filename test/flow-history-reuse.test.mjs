// DH-1925: readLedgerHistory keeps its finished replay in <git common dir>/hb/cache/ and hands it back, without
// replaying, while the ledger tip and the commits it found absent are unchanged.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { deserialize, serialize } from 'node:v8';
import { keptReplay } from '../components/backlog/lib/cache.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { countedReceipts } from '../components/backlog/lib/state.mjs';
import { gitRun, makeLedgerFixture } from './ledger-history-fixture.mjs';

const keptFile = (f) => path.join(f.project, '.git', 'hb', 'cache', 'history-replay-2.bin');

// One read, with the `git log` and `git cat-file --batch` processes it started. These tests continue the kept replay
// from every moved tip, so each read keeps its replay (`keepEvery: 1`; DH-2202 sets the step).
function read(f) {
  const logs = [];
  const batches = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    const result = original.call(this, command, args, options);
    if (command === 'git' && args[0] === 'log') logs.push(result.stdout.split('\x1e').slice(1).map((r) => r.split('\0')[0]));
    if (command === 'git' && args[0] === 'cat-file' && args[1] === '--batch') batches.push(options.input.trim().split('\n'));
    return result;
  };
  syncBuiltinESMExports();
  try {
    return { history: readLedgerHistory(f.project, { keepEvery: 1 }), logs, batches };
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
  for (const key of ['tasks', 'versions', 'versionRaw', 'config', 'defaults', 'hb', 'hbError', 'parents', 'children', 'linkProblems', 'parentLoops']) {
    assert.deepEqual(a[key], e[key], key);
  }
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

test('AC #1 only the two new commits and their blobs are read, once', () => {
  const f = ledger('reuse-moved');
  read(f);
  const t = f.ledger.taskSpec('APP-5');
  const first = f.ledger.commit('2026-11-02T03:00:00Z', [[t.file, t.raw]]);
  const run = f.ledger.receipt('APP-2', 'run', 'codex:w1', 'implementer', '2026-11-02T04:00:00Z', { run: 'r-2', head: f.c1, verdict: 'passed' });
  const second = f.ledger.commit('2026-11-02T04:00:00Z', [run]);
  const next = read(f);
  assert.deepEqual(next.logs, [[first, second]]);
  assert.deepEqual(next.batches, [[f.ledger.files.get(t.file), f.ledger.files.get(run[0])]]);
  const warm = read(f);
  assert.deepEqual([warm.logs, warm.batches], [[], []]);
  assertSame(warm.history, next.history);
  assertSame(next.history, fresh(f));
});

test('AC #2 continued stages, waits, links, configuration and gaps match a fresh replay', () => {
  const f = ledger('reuse-changes');
  const { taskSpec, receipt, commit } = f.ledger;
  const task = (id, opts) => {
    const t = taskSpec(id, opts);
    return [t.file, t.raw];
  };
  const time = (h) => `2026-11-02T${String(h).padStart(2, '0')}:00:00Z`;
  const decision = (h, fields) => receipt('APP-1', 'owner-decision', 'human:alice', 'owner', time(h), { channel: 'ok', ...fields });
  const verify = [...f.ledger.files.keys()].find((p) => p.startsWith('receipts/APP-1/') && p.endsWith('-verify.json'));
  const head = f.makeCodeCommit(f.c1, 'rework');
  const again = receipt('APP-1', 'verify', 'claude:coord', 'coordinator', time(7), {
    integrated: head, integration: 'main', range: { base: f.baseCommit, head }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }],
  });
  const changes = [
    [decision(3, { outcome: 'accept', verify })],
    [decision(4, { outcome: 'reject', returnTo: 'IMPLEMENTING' })],
    [receipt('APP-1', 'claim', 'codex:w1', 'implementer', time(5), { taskVersion: taskSpec('APP-1').version, branch: 'hb/task/APP-1', baseline: f.baseCommit }),
      receipt('APP-1', 'run', 'codex:w1', 'implementer', time(6), { run: 'again', head, verdict: 'passed' }),
      receipt('APP-1', 'review', 'claude:rev', 'coordinator', time(7), { base: f.baseCommit, head, findings: [] }), again],
    [decision(8, { outcome: 'accept', verify: again[0] })],
    [task('APP-5')],
    [task('APP-5', { paths: ['other'] })],
    [task('APP-6'), task('APP-5', { parent_task_id: 'APP-6', dependencies: ['APP-2'] })],
    [[taskSpec('APP-5').file, null]],
    [['config.yml', 'project_name: changed\ntask_prefix: APP\n']],
    [['hb.json', '{']],
    [['hb.json', '{"integration":"other"}']],
  ];
  let history = read(f).history;
  assert.ok(history.waitIntervals.some((w) => w.task === 'APP-1' && w.end === null));
  for (const [i, files] of changes.entries()) {
    const sha = commit(time(i * 2 + 3), files);
    const next = read(f);
    assert.deepEqual(next.logs, [[sha]]);
    history = next.history;
    const continued = fs.readFileSync(keptFile(f));
    assertSame(history, fresh(f));
    fs.writeFileSync(keptFile(f), continued);
  }
  assert.equal(history.completions.length, 1);
  assert.equal(history.regressions.length, 1);
  assert.ok(history.waitIntervals.some((w) => w.task === 'APP-1' && w.end !== null));
  assert.ok(!history.stageIntervals.some((s) => s.task === 'APP-1' && s.end === null));
});

test('AC #2 continuing after an ordinal-only edit preserves sibling order', () => {
  const f = makeLedgerFixture('reuse-ordinal');
  const { init, taskSpec, commit } = f.ledger;
  const parent = taskSpec('APP-1');
  const child = (id, ordinal) => {
    const t = taskSpec(id, { parent_task_id: parent.id });
    return [t.file, t.raw.replace('ordinal: 1', `ordinal: ${ordinal}`)];
  };
  init('2026-11-01T00:00:00Z');
  commit('2026-11-02T01:00:00Z', [[parent.file, parent.raw], child('APP-2', 2), child('APP-3', 3)]);
  commit('2026-11-02T02:00:00Z', [child('APP-2', 4)]);
  const saved = read(f).history.tipModel;
  assert.equal(saved.tasks.get('APP-2').meta.ordinal, 4);
  const sha = commit('2026-11-02T03:00:00Z', [['hb.json', '{"integration":"other"}']]);
  const next = read(f);
  assert.deepEqual(next.logs, [[sha]]);
  assertSame(next.history, fresh(f));
});

test('AC #2 a rewritten ledger discards the saved prefix', () => {
  const f = ledger('reuse-rewrite');
  const before = read(f).history;
  const parent = before.commits[1].sha;
  gitRun(f.project, ['update-ref', f.ledgerRef, parent]);
  const next = read(f);
  assert.deepEqual(next.logs.at(-1), before.commits.slice(0, 2).map((c) => c.sha));
  assertSame(next.history, fresh(f));
});

test('AC #3 binary replay preserves shared values and replaces format one', () => {
  const f = makeLedgerFixture('reuse-binary');
  const old = path.join(path.dirname(keptFile(f)), 'history-replay-1.json');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.writeFileSync(old, '{}');
  const cache = keptReplay(path.join(f.project, '.git'));
  const entry = { at: 1n, missing: undefined, ids: new Set(['a']), end: null };
  const value = { entry, map: new Map([['a', entry]]) };
  cache.keep(value);
  assert.equal(fs.existsSync(old), false);
  assert.deepEqual(deserialize(fs.readFileSync(keptFile(f))), { format: 2, replay: value });
  const saved = cache.read();
  assert.deepEqual(saved, value);
  assert.equal(saved.entry, saved.map.get('a'));
});

test('AC #3 a code commit the kept replay found absent, once created, brings a fresh replay', () => {
  const g = ledger('reuse-absent', { absent: true });
  read(g);
  g.ledger.commit('2026-11-02T03:00:00Z', []);
  const before = read(g).history;
  gitRun(g.project, ['hash-object', '-t', 'commit', '-w', '--stdin'], { input: g.later.text });
  const after = read(g).history;
  const { tipModel, ...data } = after;
  assert.notDeepEqual(data, (({ tipModel: _, ...rest }) => rest)(before), 'the created commit changes the history');
  assertSame(after, fresh(g));
});

test('AC #4 a corrupt kept file or one of another format is ignored and replaced', () => {
  const f = ledger('reuse-damaged');
  const expected = fresh(f);
  for (const bad of ['{"format": 1, "tip": ', serialize({ format: 999, tip: f.ledger.tip() })]) {
    fs.mkdirSync(path.dirname(keptFile(f)), { recursive: true });
    fs.writeFileSync(keptFile(f), bad);
    const rebuilt = read(f);
    assert.deepEqual(rebuilt.logs, [expected.commits.map((c) => c.sha)]);
    assertSame(rebuilt.history, expected);
    const warm = read(f);
    assert.deepEqual(warm.logs, []);
    assertSame(warm.history, expected);
  }
});

test('DH-2885 a replay stopped before its last commit goes on from there and equals a fresh one', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = ledger('reuse-stopped');
  const head = f.makeCodeCommit(f.c1, 'last');
  const last = f.ledger.commit('2026-11-02T03:00:00Z', [
    f.ledger.receipt('APP-2', 'run', 'codex:w1', 'implementer', '2026-11-02T03:00:00Z', { run: 'r-2', head, verdict: 'passed' }),
    f.ledger.receipt('APP-2', 'review', 'claude:rev', 'coordinator', '2026-11-02T03:00:00Z', { base: f.baseCommit, head, findings: [] }),
  ]);
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    // Each question about the delivered commit takes three minutes; the one about the last commit's head stops the replay.
    if (args.join(' ').includes(head)) throw new Error('stopped');
    if (args.join(' ').includes(f.c1)) t.mock.timers.tick(180_000);
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try { assert.throws(() => readLedgerHistory(f.project), /stopped/); } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
  const next = read(f);
  assert.deepEqual(next.logs, [[last]], 'only the last commit is read');
  assertSame(next.history, fresh(f));
});
