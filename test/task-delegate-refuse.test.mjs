// DH-2200: a delegation that would count on no task is refused and writes nothing; it points an agent to the
// handover or to the person's words, never to acting as the person. A person's `*` delegation is still recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, git, ledgerTip, run } from './backlog-helpers.mjs';

// DH-1 with po and owner human:robert and coordinator claude:coord.
const delegate = (p, scope, role, who, as, json = false) =>
  run(p.project, ['delegate', scope, '--role', role, '--delegate', who, '--channel', 'chat: try', ...(json ? ['--json'] : [])], { as });
const newReceipts = (p, before) => git(p.remote, 'diff', '--name-only', before, 'refs/heads/hb/backlog', '--', 'receipts/').split('\n').filter(Boolean);

test('case 1: an agent delegating a role to itself is refused, pointed to the handover, and nothing is written', () => {
  const p = fixtures.tasks(1);
  const before = ledgerTip(p.remote);
  const res = delegate(p, 'DH-1', 'coordinator', 'claude:x', 'claude:x');
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /hb task handover DH-1 --authorization <file> --as claude:x/);
  assert.doesNotMatch(res.stdout + res.stderr, /--as human:/);
  assert.equal(ledgerTip(p.remote), before);
});

test('case 2: an agent delegating a role to another actor is refused and shown the words form', () => {
  const p = fixtures.tasks(1);
  const before = ledgerTip(p.remote);
  const res = delegate(p, 'DH-1', 'po', 'codex:x', 'claude:coord');
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /--person human:robert --words .* --source /);
  assert.doesNotMatch(res.stdout + res.stderr, /--as human:/);
  assert.equal(ledgerTip(p.remote), before);
});

test('case 3: a delegation from the person who holds the role is recorded and effective', () => {
  const p = fixtures.tasks(1);
  const before = ledgerTip(p.remote);
  const res = delegate(p, 'DH-1', 'owner', 'codex:x', 'human:robert', true);
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual([out.effective, out.tasks], [true, ['DH-1']]);
  assert.equal(newReceipts(p, before).length, 1);
});

test('case 4: a person\'s delegation for every task that counts on no task is recorded without a route', () => {
  const p = fixtures.tasks(1);
  const before = ledgerTip(p.remote);
  const res = delegate(p, '*', 'po', 'codex:x', 'human:mallory');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(newReceipts(p, before).length, 1);
  assert.match(res.stdout, /counts on no current task/);
  assert.doesNotMatch(res.stdout + res.stderr, /--as human:/);
});
