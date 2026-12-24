// DH-1115 (child of DH-1113): a person's delegation of a role, for one task or for every task where they hold it, given
// in the chat counts when an agent holding the task's coordinator role records it with their words (`said`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, importCommits, ledgerTip, receiptFile, refine, run, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ANN = 'human:ann';
const CO = 'claude:coord';
const said = (words, person = ANN) => ['--person', person, '--words', words, '--source', 'chat 2026-11-27'];
const delegate = (scope, words, person) => ['delegate', scope, '--role', 'po', '--delegate', 'claude:po2', ...said(words, person)];
const ready = (p, id) => run(p.project, ['ready', id, '--channel', 'x'], { as: 'claude:po2' });
const stage = (p, id) => task(p.project, ['status', id, '--json']).stage;

// A groomed DH-1 whose PO is human:ann and coordinator claude:coord; a DH-2 whose PO and coordinator are human:ann.
const groomed = () => snapshot('chat delegate', () => {
  const p = fixtures.tasks(2);
  refine(p.project, 'DH-1', ANN, { po: ANN, coordinator: CO });
  refine(p.project, 'DH-2', ANN, { po: ANN, coordinator: ANN });
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'codex:reviewer', env: { HB_SESSION: 's-review' } });
  return p;
});

test('the coordinator records a person\'s one-task delegation in their words, and the delegate decides', () => {
  const p = groomed();
  const res = run(p.project, delegate('DH-1', 'yes, po2 may approve it'), { as: CO });
  assert.equal(res.status, 0, res.stderr);
  const r = ready(p, 'DH-1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(stage(p, 'DH-1'), 'READY');
  const row = task(p.project, ['history', '--task', 'DH-1', '--json']).history.find((x) => x.type === 'delegation');
  assert.equal(row.actor.id, CO);
  assert.deepEqual(row.said, { person: ANN, words: 'yes, po2 may approve it', source: 'chat 2026-11-27' });
});

test('history names the role, the delegate and the scope of a delegation, in the text and in the --json row (DH-2870)', () => {
  const p = groomed();
  task(p.project, delegate('DH-1', 'yes, po2 may approve it'), { as: CO });
  const line = task(p.project, ['history', 'DH-1']).split('\n').find((l) => / delegation /.test(l));
  assert.match(line, / claude:coord for human:ann said "yes, po2 may approve it" \(chat 2026-11-27\) gives po to claude:po2 scope DH-1 caller /);
  const rows = task(p.project, ['history', 'DH-1', '--json']).history;
  const { role, delegate: to, scope } = rows.find((x) => x.type === 'delegation');
  assert.deepEqual({ role, to, scope }, { role: 'po', to: 'claude:po2', scope: 'DH-1' });
  assert.ok(rows.filter((x) => x.type !== 'delegation').every((x) => !('delegate' in x) && !('scope' in x)), 'other rows keep their fields');
});

test('the one-task words form is refused, writing nothing, naming the failed limit', () => {
  const p = groomed();
  const tip = ledgerTip(p.remote);
  let res = run(p.project, delegate('DH-1', 'yes, po2 may approve it'), { as: 'claude:other' });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /limit \(a\): claude:other .*coordinator role/);
  res = run(p.project, delegate('DH-1', 'yes, po2 may approve it', 'human:mallory'), { as: CO });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /limit \(b\): human:mallory may not delegate the po role of DH-1/);
  assert.equal(ledgerTip(p.remote), tip, 'nothing was written');
});

test('a ledger-wide words form counts where the delegate is named, and is refused when it is not', () => {
  const p = groomed();
  const tip = ledgerTip(p.remote);
  let res = run(p.project, delegate('*', 'you may approve my tasks'), { as: CO });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /delegate claude:po2 is not named/);
  assert.equal(ledgerTip(p.remote), tip, 'nothing was written');

  res = run(p.project, delegate('*', 'po2 may approve my tasks'), { as: CO });
  assert.equal(res.status, 0, res.stderr);
  const r = ready(p, 'DH-1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(stage(p, 'DH-1'), 'READY');
});

test('a coordinator delegation recorded by its own delegate grants nothing and does not support itself', () => {
  const p = groomed();
  const words = { person: ANN, words: 'other coordinates', source: 'chat 2026-11-27' };
  // Both forms, for DH-2 and for every task, each recorded by claude:other for itself.
  const files = Object.fromEntries(['DH-2', '*'].map((scope, n) => receiptFile(scope, 'delegation', 'claude:other', 90 + n,
    { role: 'coordinator', delegate: 'claude:other', scope, channel: 'chat', said: words })));
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files }]);
  const tip = ledgerTip(p.remote);
  const res = run(p.project, delegate('DH-2', 'yes, po2 may approve it'), { as: 'claude:other' });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /limit \(a\): claude:other/);
  assert.doesNotMatch(res.stderr, /RangeError/);
  assert.equal(ledgerTip(p.remote), tip, 'nothing was written');
});
