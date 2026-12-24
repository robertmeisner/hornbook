// DH-1671: readLedgerHistory keeps its stable git answers in <git common dir>/hb/cache/history-answers-2.json between reads.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { makeLedgerFixture } from './ledger-history-fixture.mjs';

const GATES = ['merge-base', 'rev-list', 'diff', 'patch-id'];
const answersFile = (f) => path.join(f.project, '.git', 'hb', 'cache', 'history-answers-2.json');
const readAnswers = (f) => JSON.parse(fs.readFileSync(answersFile(f), 'utf8'));

// The gate git processes (their arguments) readLedgerHistory starts, and its `git cat-file -e` processes in `exists`;
// `onGate(args, n)` runs before the nth gate starts. The kept replay (DH-1925) is deleted first, so every read replays
// and these tests see what the answers file alone saves.
function read(f, { onGate, ...opts } = {}) {
  fs.rmSync(path.join(f.project, '.git', 'hb', 'cache', 'history-replay-2.bin'), { force: true });
  const gates = [];
  const exists = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git' && args[0] === 'cat-file' && args[1] === '-e') exists.push(args);
    if (command === 'git' && GATES.includes(args[0])) {
      gates.push(args);
      onGate?.(args, gates.length);
    }
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try {
    const { tipModel, ...history } = readLedgerHistory(f.project, opts);
    return { history, gates, exists };
  } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
}

// One task taken from draft to verify on a real code commit, so the replay asks git about baseline and head.
function deliveredTask(name) {
  const f = makeLedgerFixture(name);
  f.ledger.init('2026-11-01T00:00:00Z');
  const t = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 00:00' });
  const c1 = f.makeCodeCommit(f.baseCommit, 'c1');
  f.ledger.commit('2026-11-02T01:00:00Z', [
    [t.file, t.raw],
    f.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version }),
    f.ledger.receipt('APP-1', 'grill', 'codex:rev', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version, findings: [] }),
    f.ledger.receipt('APP-1', 'po-decision', 'human:alice', 'po', '2026-11-02T00:00:00Z', { outcome: 'approve', taskVersion: t.version, channel: 'ok' }),
    f.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T00:00:00Z', { taskVersion: t.version, branch: 'hb/task/APP-1', baseline: f.baseCommit }),
  ]);
  f.ledger.commit('2026-11-02T02:00:00Z', [
    f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T01:00:00Z', { run: 'r1', head: c1, verdict: 'passed' }),
    f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T01:30:00Z', { base: f.baseCommit, head: c1, findings: [] }),
    f.ledger.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
      integrated: c1, integration: 'main', range: { base: f.baseCommit, head: c1 }, reviewedHead: c1, checks: [{ name: 'test', exitCode: 0 }],
    }),
  ]);
  return { ...f, c1 };
}

test('AC #1 a warm read returns the same history and starts no merge-base, rev-list, diff or patch-id process', () => {
  const f = deliveredTask('warm');
  const cold = read(f);
  assert.ok(cold.gates.length > 0, 'the fixture makes the replay ask git');
  const warm = read(f);
  assert.deepEqual(warm.history, cold.history);
  assert.deepEqual(warm.gates, []);
});

test('AC #2 after a new ledger commit, the next read asks git only about the new code commit', () => {
  const f = deliveredTask('new-history');
  read(f);
  const c2 = f.makeCodeCommit(f.c1, 'c2');
  f.ledger.commit('2026-11-02T03:00:00Z', [
    f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T03:00:00Z', { run: 'r2', head: c2, verdict: 'passed' }),
    f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T03:00:00Z', { base: f.baseCommit, head: c2, findings: [] }),
  ]);
  const { gates } = read(f);
  assert.ok(gates.length > 0, 'the new receipts make the replay ask git');
  // patch-id reads the diff on stdin, so it is judged by the diff process just before it.
  gates.forEach((args, i) => assert.ok(args[0] === 'patch-id' ? gates[i - 1]?.[0] === 'diff' && gates[i - 1].join(' ').includes(c2)
    : args.join(' ').includes(c2), `git ${args.join(' ')} names an old question`));
});

test('AC #3 a corrupt or other-format answers file is ignored and replaced', () => {
  const f = deliveredTask('bad-cache');
  const fresh = read(f).history;
  const saved = readAnswers(f);
  assert.equal(saved.format, 2);
  for (const bad of ['{"format": 2, "answers": {', JSON.stringify({ format: 3, answers: Object.fromEntries(Object.keys(saved.answers).map((k) => [k, 7])) })]) {
    fs.writeFileSync(answersFile(f), bad);
    assert.deepEqual(read(f).history, fresh);
    assert.deepEqual(readAnswers(f), saved);
  }
});

test('AC #3 an entry that fails its validator is asked again, and a save keeps the file\'s other answers', () => {
  const f = deliveredTask('merge-cache');
  const fresh = read(f).history;
  const saved = readAnswers(f).answers;
  const [count] = Object.keys(saved).filter((k) => k.startsWith('c:'));
  const other = `a:${'1'.repeat(40)}:${'2'.repeat(40)}`;
  fs.writeFileSync(answersFile(f), JSON.stringify({ format: 2, answers: { ...saved, [count]: -1, [other]: true } }));
  const again = read(f);
  assert.deepEqual(again.history, fresh);
  assert.deepEqual(again.gates.map((g) => g[0]), ['rev-list']);
  assert.deepEqual(readAnswers(f).answers, { ...saved, [other]: true });
});

test('AC #4 a read stopped by an error keeps the answers it saved every saveEvery answers', () => {
  const f = deliveredTask('stopped');
  let first;
  let heldAtStop;
  assert.throws(() => read(f, {
    saveEvery: 1,
    onGate(args, n) {
      if (n === 1) first = args;
      if (n < 2) return;
      heldAtStop = fs.existsSync(answersFile(f)) ? readAnswers(f) : null;
      throw new Error('stopped');
    },
  }), /stopped/);
  // The first gate process is the one-process question rev-list --count <base>..<head>.
  assert.deepEqual(first.slice(0, 2), ['rev-list', '--count']);
  const [a, b] = first[2].split('..');
  // The replay first learns that both commits are present (DH-1923 keeps those answers too).
  assert.deepEqual(heldAtStop, { format: 2, answers: { [`e:${a}:${a}`]: true, [`e:${b}:${b}`]: true, [`c:${a}:${b}`]: 1 } }, 'saved before the read stopped');
  assert.equal(readAnswers(f).answers[`c:${a}:${b}`], 1);
});

test('AC #5 no answer about a commit absent from the repository is kept', () => {
  const absent = 'f'.repeat(40);
  const f = deliveredTask('absent');
  f.ledger.commit('2026-11-02T03:00:00Z', [
    f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T03:00:00Z', { run: 'r2', head: absent, verdict: 'passed' }),
    f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T03:00:00Z', { base: f.baseCommit, head: absent, findings: [] }),
  ]);
  const { gates } = read(f);
  assert.ok(gates.some((g) => g.join(' ').includes(absent)), 'the replay asks git about the absent commit');
  const keys = Object.keys(readAnswers(f).answers);
  assert.ok(keys.length > 0);
  assert.deepEqual(keys.filter((k) => k.includes(absent)), []);
});

test('DH-1923 AC #1 a second read asks git no "is this commit present" question an earlier read answered yes', () => {
  const f = deliveredTask('present');
  const cold = read(f);
  assert.ok(cold.exists.some((args) => args[2].startsWith(f.c1)), 'the first read asks whether the code commit is present');
  const warm = read(f);
  assert.deepEqual(warm.history, cold.history);
  assert.deepEqual(warm.exists, []);
});

test('a shallow repository reads and writes no answers file', () => {
  const f = deliveredTask('shallow');
  fs.writeFileSync(path.join(f.project, '.git', 'shallow'), `${f.baseCommit}\n`);
  read(f);
  assert.equal(fs.existsSync(path.join(f.project, '.git', 'hb')), false);
});

// DH-1809: an older release reads and writes the format-1 file history-answers.json; this release keeps its own file.
const legacyFile = (f) => path.join(f.project, '.git', 'hb', 'cache', 'history-answers.json');
const legacyText = JSON.stringify({ format: 1, answers: { [`a:${'1'.repeat(40)}:${'2'.repeat(40)}`]: true } });
const writeLegacy = (f) => {
  fs.mkdirSync(path.dirname(legacyFile(f)), { recursive: true });
  fs.writeFileSync(legacyFile(f), legacyText);
};

test('DH-1809 AC #1 reading and saving answers leaves an older release\'s format-1 file byte for byte unchanged', () => {
  const f = deliveredTask('legacy-kept');
  writeLegacy(f);
  assert.ok(read(f).gates.length > 0, 'the read asks git, so it saves new answers');
  assert.ok(read(f).gates.length === 0, 'the saved answers are read back');
  assert.equal(fs.readFileSync(legacyFile(f), 'utf8'), legacyText);
});

test('DH-1809 AC #2 saved answers, patch ids included, stay warm after an older release writes its format-1 file', () => {
  const f = deliveredTask('legacy-written');
  const cold = read(f);
  assert.ok(cold.gates.some((g) => g[0] === 'patch-id'), 'the fixture asks for a patch id');
  writeLegacy(f);
  const warm = read(f);
  assert.deepEqual(warm.history, cold.history);
  assert.deepEqual(warm.gates, []);
});

// DH-2885: a kept replay's missing commits are asked about together. APP-1 to APP-3 are verified on commits the repository lacks.
test('DH-2885 commits a kept replay found missing are checked in one git process, and none is asked about again', () => {
  const f = makeLedgerFixture('missing-together');
  f.ledger.init('2026-11-01T00:00:00Z');
  const missing = ['a', 'b', 'c'].map((c) => c.repeat(40));
  const tasks = missing.map((head, i) => ({ head, ...f.ledger.taskSpec(`APP-${i + 1}`, { created_date: '2026-11-02 00:00' }) }));
  f.ledger.commit('2026-11-02T01:00:00Z', tasks.flatMap((t) => [
    [t.file, t.raw],
    f.ledger.receipt(t.id, 'draft', 'claude:drafter', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version }),
    f.ledger.receipt(t.id, 'grill', 'codex:rev', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version, findings: [] }),
    f.ledger.receipt(t.id, 'po-decision', 'human:alice', 'po', '2026-11-02T00:00:00Z', { outcome: 'approve', taskVersion: t.version, channel: 'ok' }),
    f.ledger.receipt(t.id, 'claim', 'codex:w1', 'implementer', '2026-11-02T00:00:00Z', { taskVersion: t.version, branch: `hb/task/${t.id}`, baseline: f.baseCommit }),
    f.ledger.receipt(t.id, 'run', 'codex:w1', 'implementer', '2026-11-02T01:00:00Z', { run: `r-${t.id}`, head: t.head, verdict: 'passed' }),
    f.ledger.receipt(t.id, 'review', 'claude:rev', 'coordinator', '2026-11-02T01:30:00Z', { base: f.baseCommit, head: t.head, findings: [] }),
    f.ledger.receipt(t.id, 'verify', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
      integrated: t.head, integration: 'main', range: { base: f.baseCommit, head: t.head }, reviewedHead: t.head, checks: [{ name: 'test', exitCode: 0 }],
    }),
  ]));
  read(f);
  // A configuration change works every task out again, so each missing commit comes up again.
  f.ledger.commit('2026-11-02T03:00:00Z', [['config.yml', 'project_name: changed\ntask_prefix: APP\n']]);
  const naming = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git' && missing.some((sha) => `${args.join(' ')} ${options?.input ?? ''}`.includes(sha))) naming.push(args.slice(0, 2).join(' '));
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  let continued;
  try { continued = readLedgerHistory(f.project); } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
  assert.equal(naming.length, 1, `one git process names the missing commits, not ${naming.join(', ')}`);
  const { tipModel, ...history } = continued;
  assert.deepEqual(history, read(f).history, 'the history is that of a fresh replay');
});
