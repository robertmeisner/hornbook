// DH-2322: a dependency that has landed (derived stage ACCEPTANCE or DONE) counts as met, so a dependent is groomed,
// proposed and claimed without waiting for the owner's acceptance; a dependency the owner sends back blocks again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, makeReady, refine, task } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
const status = (project, id) => task(project, ['status', id, '--json']);
const reasons = (s, into) => s.gates.find((g) => g.into === into)?.reasons ?? [];

// DH-1 at ACCEPTANCE, with READY dependents on paths of their own.
function landed(n) {
  const { project } = fixtures.at('ACCEPTANCE');
  const ids = [];
  for (let i = 2; i < 2 + n; i++) {
    task(project, ['new', `Task ${i}`], { as: COORD });
    refine(project, `DH-${i}`, COORD, { dependencies: '[DH-1]' });
    makeReady(project, `DH-${i}`);
    ids.push(`DH-${i}`);
  }
  return { project, ids };
}

test('a landed dependency lets the task be groomed, proposed and claimed', () => {
  const { project } = landed(1);
  assert.equal(status(project, 'DH-1').stage, 'ACCEPTANCE');
  assert.deepEqual(status(project, 'DH-2').dependencyWaits, []);
  const proposal = task(project, ['next', '--parallel', '2', '--json'], { as: 'codex:w2' });
  assert.deepEqual(proposal.tasks.map((t) => t.id), ['DH-2'], JSON.stringify(proposal.skipped));
  task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
  const s = status(project, 'DH-2');
  assert.equal(s.stage, 'IMPLEMENTING');
  assert.deepEqual(reasons(s, 'IMPLEMENTING'), []);
});

test('a dependency sent back blocks again', () => {
  const { project } = landed(2);
  task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
  task(project, ['reject', 'DH-1', '--to', 'VERIFY', '--reason', 'not yet', '--channel', 'chat: no'], { as: 'human:robert' });
  assert.equal(status(project, 'DH-1').stage, 'VERIFY');
  const refused = task(project, ['claim', 'DH-3'], { as: 'codex:w3', fail: true });
  assert.match(refused, /dependency DH-1 is VERIFY/);
  const proposal = task(project, ['next', '--parallel', '2', '--json'], { as: 'codex:w3' });
  assert.ok(!proposal.tasks.some((t) => t.id === 'DH-3'), JSON.stringify(proposal.tasks));
  assert.ok(proposal.skipped.some((x) => x.id === 'DH-3' && x.reason.includes('dependency DH-1 is VERIFY')), JSON.stringify(proposal.skipped));
  // The claimed dependent keeps its claim and falls back to READY with the wait.
  const s = status(project, 'DH-2');
  assert.equal(s.claim?.actor.id, 'codex:w2');
  assert.equal(s.stage, 'READY');
  assert.deepEqual(reasons(s, 'IMPLEMENTING'), ['dependency DH-1 is VERIFY']);
});
