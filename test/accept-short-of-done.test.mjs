// DH-1864: an acceptance that leaves its task short of DONE fails with the DONE gate's reason; one that counts succeeds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, run, task } from './backlog-helpers.mjs';

const accept = (p, as) => run(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as });

test('an accept whose receipt does not count exits 1 and names the DONE gate\'s reason', () => {
  const p = fixtures.at('ACCEPTANCE');
  const res = accept(p, 'claude:stranger');
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /DH-1 is at ACCEPTANCE, not DONE: claude:stranger is not the owner \(human:robert\)/);
  assert.match(res.stdout, /^DH-1 ACCEPTANCE/m);
  // The receipt stays written.
  assert.ok(task(p.project, ['history', '--task', 'DH-1', '--json', '--no-fetch']).history.some((r) => r.type === 'owner-decision'));
});

test('an owner\'s accept that reaches DONE exits 0 and prints DONE', () => {
  const p = fixtures.at('ACCEPTANCE');
  const res = accept(p, 'human:robert');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /^DH-1 DONE/m);
});
