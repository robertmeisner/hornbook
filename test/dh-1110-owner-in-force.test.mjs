// DH-1110: after an accepted owner handover, the owner decision's refusal and the brief's acceptance line name the
// owner in force (the handover's delegate), not the stale owner field, and the refusal names the handover.
import test from 'node:test';
import assert from 'node:assert/strict';
import { advance, fixtures, makeReady, refine, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

test('after an owner handover from human:a to agent:b, the refusals and the brief name agent:b as the owner', () => {
  const p = fixtures.tasks(1);
  refine(p.project, 'DH-1', 'human:robert', { owner: 'human:a' });
  makeReady(p.project, 'DH-1');
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(p.project, 'DH-1', 'ACCEPTANCE');
  const authorization = { owner: 'human:a', delegate: 'agent:b', roles: ['owner'], tasks: ['DH-1'], words: 'Appoint agent:b to owner for DH-1.', source: 'owner chat 2026-11-27: owner for DH-1' };
  const res = run(p.project, ['handover', 'DH-1', '--authorization', writeJsonFile(tmp(), 'authorization.json', authorization), '--json'], { as: 'agent:b' });
  assert.equal(res.status, 0, res.stderr);
  const handover = task(p.project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'handover').receipt;

  const show = task(p.project, ['show', 'DH-1', '--json']);
  const verify = task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'verify').at(-1).receipt;
  const refused = (args) => task(p.project, args, { as: 'human:a', fail: true });
  const named = `only the owner (agent:b) or a delegate it recorded may; the handover ${handover} moved the owner role from human:a to agent:b`;
  assert.ok(refused(['accept', 'DH-1', '--channel', 'chat: yes', '--expect-version', show.version, '--expect-verify', verify])
    .includes(`human:a may not decide DH-1; ${named}`));
  assert.ok(refused(['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'no', '--channel', 'chat: no'])
    .includes(`human:a may not reject DH-1; ${named}`));

  const brief = task(p.project, ['brief', '--json']);
  assert.deepEqual(brief.decisions.filter((d) => d.task === 'DH-1'), [{ task: 'DH-1', kind: 'acceptance', text: 'agent:b accepts or rejects' }]);
  assert.equal(task(p.project, ['status', 'DH-1', '--json']).stage, 'ACCEPTANCE', 'the refusals wrote nothing');

  // An unbound accept by the former owner is recorded but does not count; the DONE gate names the owner in force.
  // The accept fails because it leaves the task short of DONE, and names that reason (DH-1864).
  assert.match(task(p.project, ['accept', 'DH-1', '--channel', 'chat: yes'], { as: 'human:a', fail: true }), /not DONE: human:a is not the owner \(agent:b\) or a delegate/);
  const s = task(p.project, ['status', 'DH-1', '--json']);
  assert.equal(s.stage, 'ACCEPTANCE');
  assert.ok(s.gates.find((g) => g.into === 'DONE').reasons.includes('human:a is not the owner (agent:b) or a delegate'), JSON.stringify(s.gates));
});
