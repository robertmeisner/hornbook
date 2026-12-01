// DH-1021: an owner handover that leaves an agent as the task's po and owner must not trap a pause. The human the
// accepted handover names may lift it, and only while both roles stay with agents (state.mjs, handoverResumeOwner).
import test from 'node:test';
import assert from 'node:assert/strict';
import { handoverRequest } from '../components/backlog/lib/handover.mjs';
import { fixtures, git, importCommits, refine, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const status = (p, id = 'DH-1') => task(p.project, ['status', id, '--json']);
const show = (p, id = 'DH-1') => task(p.project, ['show', id, '--json']);
const history = (p, id = 'DH-1') => task(p.project, ['history', '--task', id, '--json']).history;
const refused = (p, args, as) => task(p.project, args, { as, fail: true });
const resumeArgs = (id = 'DH-1') => ['resume', id, '--channel', 'chat: lift the pause'];

// Two tasks whose po and owner are agents, the state the 2026-11-19 owner handover left DH-761 and its neighbours in.
function agentOwned() {
  const p = fixtures.tasks(2);
  for (const id of ['DH-1', 'DH-2']) {
    refine(p.project, id, 'human:robert', { po: 'claude:coord', owner: 'claude:coord', coordinator: 'claude:coord' });
  }
  return p;
}

// DH-1 approved under its agent PO, so a resume has a stage to restore.
function readyAgentOwned() {
  const p = agentOwned();
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'grill.json', { findings: [] })], { as: 'codex:reviewer', env: { HB_SESSION: 's-review' } });
  task(p.project, ['ready', 'DH-1', '--channel', 'approved under the agent PO'], { as: 'claude:coord' });
  return p;
}

const pause = (p, id = 'DH-1') => task(p.project, ['pause', id, '--reason', 'owner hold'], { as: 'claude:coord' });
const resume = (p, who, id = 'DH-1') => task(p.project, resumeArgs(id), { as: who });

function handover(p, { owner = 'human:robert', roles = ['po', 'owner', 'coordinator'], ids = ['DH-1'] } = {}) {
  const said = `${roles.join(', ')} for ${ids.join(', ')}`;
  const authorization = { owner, delegate: 'claude:coord', roles, tasks: ids, words: `Appoint claude:coord to ${said}.`, source: `owner chat 2026-11-20: ${said}` };
  const file = writeJsonFile(tmp(), 'authorization.json', authorization);
  const res = run(p.project, ['handover', ...ids, '--authorization', file, '--json'], { as: 'claude:coord' });
  assert.equal(res.status, 0, res.stderr);
  return authorization;
}

const receipt = (taskId, type, actor, fields = {}) => ({
  at: '2026-11-20T00:00:00.000Z', harness: { release: 'test', scriptHash: 'test' }, ...fields,
  task: taskId, type, role: 'coordinator', actor: { kind: actor.startsWith('human:') ? 'human' : 'agent', id: actor, host: 'test', session: 's', model: 'm' },
});
// A receipt written straight into the ledger, in its own commit, the way an older hb or a lost command could have left it.
const insert = (p, name, data) => importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { [`receipts/${data.task}/${name}.json`]: JSON.stringify(data) } }]);
const ledgerRoot = (p) => git(p.remote, 'rev-list', '--max-parents=0', 'refs/heads/hb/backlog').split('\n')[0];

test('the human owner an accepted handover names lifts an agent-owned pause, and the derived stage comes back', () => {
  const p = readyAgentOwned();
  pause(p);
  handover(p); // recorded while paused, as the 2026-11-19 handover was
  assert.equal(status(p).condition, 'PAUSED');
  assert.deepEqual([show(p).derived.stage, show(p).derived.condition], ['READY', 'PAUSED']);
  assert.match(refused(p, resumeArgs(), 'claude:coord'), /claude:coord may not resume DH-1/);
  assert.match(refused(p, resumeArgs(), 'human:mallory'), /human:mallory may not resume DH-1/);
  assert.equal(status(p).condition, 'PAUSED', 'neither the handover delegate nor a stranger lifts it');

  resume(p, 'human:robert');
  const s = status(p);
  assert.equal(s.condition, null);
  assert.equal(s.stage, 'READY');
  assert.equal(show(p).derived.condition, null);
  assert.equal(show(p).derived.stage, 'READY');
  assert.ok(!s.ignored.some((x) => /resume/.test(x.receipt)), JSON.stringify(s.ignored));
  const written = history(p).filter((r) => r.type === 'resume');
  assert.equal(written.length, 1);
  assert.equal(JSON.parse(git(p.remote, 'show', `refs/heads/hb/backlog:${written[0].receipt}`)).actor.id, 'human:robert');
});

test('another person is refused, while the only po or owner handover makes its person the project\'s human owner for another task', () => {
  const p = readyAgentOwned();
  pause(p);
  pause(p, 'DH-2');
  handover(p);
  handover(p, { roles: ['coordinator'], ids: ['DH-2'] });
  // DH-2's own handover moves only the coordinator, so it names no resumer; DH-1's is the ledger's only po or owner
  // handover, so human:robert is the project's human owner (DH-1071) and resumes DH-2.
  resume(p, 'human:robert', 'DH-2');
  assert.equal(status(p, 'DH-2').condition, null);
  assert.match(refused(p, resumeArgs('DH-1'), 'human:mallory'), /human:mallory may not resume DH-1/);
  assert.equal(status(p).condition, 'PAUSED');
});

test('a handover that changes neither po nor owner does not let its human owner resume', () => {
  const p = agentOwned();
  handover(p, { roles: ['coordinator'] });
  pause(p);
  assert.match(refused(p, resumeArgs(), 'human:robert'), /human:robert may not resume DH-1/);
  assert.equal(status(p).condition, 'PAUSED');
});

test('a handover the ledger did not accept, and one recorded after the resume, leave the pause standing', () => {
  // The handover names the human but its frozen selection is the ledger before DH-1 existed, so it never counted.
  const p = agentOwned();
  pause(p);
  const authorization = { owner: 'human:robert', delegate: 'claude:coord', roles: ['po', 'owner'], tasks: ['DH-1'], words: 'Appoint claude:coord.', source: 'owner chat 2026-11-20 message 8' };
  const selection = { ledger: ledgerRoot(p), tasks: ['DH-1'], requested: ['DH-1'] };
  insert(p, '20261120T000000000Z-handover-unaccepted', receipt('DH-1', 'handover', 'claude:coord', {
    scope: 'DH-1', authorization, selection, request: handoverRequest(authorization, ['DH-1']),
  }));
  insert(p, '20261120T000001000Z-resume-after-it', receipt('DH-1', 'resume', 'human:robert', { channel: 'chat: lift the pause' }));
  let s = status(p);
  assert.equal(s.condition, 'PAUSED');
  assert.ok(s.ignored.some((x) => /handover-unaccepted/.test(x.receipt) && /selection/.test(x.reason)), JSON.stringify(s.ignored));
  assert.ok(s.ignored.some((x) => /resume-after-it/.test(x.receipt) && /may not resume/.test(x.reason)), JSON.stringify(s.ignored));

  // A resume written before the handover is not retroactively accepted by it; a later resume is.
  const q = agentOwned();
  pause(q);
  insert(q, '20261120T000002000Z-resume-before-it', receipt('DH-1', 'resume', 'human:robert', { channel: 'chat: lift the pause' }));
  handover(q);
  s = status(q);
  assert.equal(s.condition, 'PAUSED');
  assert.ok(s.ignored.some((x) => /resume-before-it/.test(x.receipt) && /may not resume/.test(x.reason)), JSON.stringify(s.ignored));
  resume(q, 'human:robert');
  assert.equal(status(q).condition, null);
});

test('a human po or owner in force keeps today: the handover owner is refused, the person in the role resumes', () => {
  // The po is a person, so the handover-owner clause does not apply; that person still resumes as PO.
  const p = fixtures.tasks(1);
  refine(p.project, 'DH-1', 'human:robert', { po: 'human:robert', owner: 'claude:coord', coordinator: 'claude:coord' });
  handover(p, { owner: 'human:ann' });
  pause(p);
  assert.match(refused(p, resumeArgs(), 'human:ann'), /human:ann may not resume DH-1/);
  resume(p, 'human:robert');
  assert.equal(status(p).condition, null);

  // The owner is a person: a handover validated against that owner stays refused for it after the owner moved.
  const q = fixtures.tasks(1);
  refine(q.project, 'DH-1', 'human:ann', { po: 'claude:coord', owner: 'human:ann', coordinator: 'claude:coord' });
  handover(q, { owner: 'human:ann' });
  refine(q.project, 'DH-1', 'human:ann', { owner: 'human:bertha' });
  pause(q);
  assert.match(refused(q, resumeArgs(), 'human:ann'), /human:ann may not resume DH-1/);
  assert.equal(status(q).condition, 'PAUSED');
  resume(q, 'human:bertha');
  assert.equal(status(q).condition, null);
});
