// DH-1071: a paused task whose po and owner are agents and whose own handovers name nobody is resumed by the project's
// human owner: the owner default's person, else the person all counted list and * po or owner handovers name. hb pins
// that person into the resume receipt (projectOwner), so a later handover or default change leaves the resume counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, git, refine, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const condition = (p, id) => task(p.project, ['status', id, '--json']).condition;
const resumeArgs = (id) => ['resume', id, '--channel', 'chat: lift the pause'];
const wordsArgs = (id, person) => ['resume', id, '--person', person, '--words', 'Resume it.', '--source', 'owner chat 2026-11-28'];
const refused = (p, args, as) => run(p.project, args, { as });

function handover(p, { owner = 'human:robert', roles = ['po', 'owner', 'coordinator'], ids = ['DH-1'] } = {}) {
  const said = `${roles.join(', ')} for ${ids.join(', ')}`;
  const authorization = { owner, delegate: 'claude:coord', roles, tasks: ids, words: `Appoint claude:coord to ${said}.`, source: `owner chat 2026-11-20: ${said}` };
  const args = ['handover', ...ids, '--authorization', writeJsonFile(tmp(), 'authorization.json', authorization), '--json'];
  if (ids[0] === 'open') args.push('--confirm', task(p.project, [...args, '--dry-run'], { as: 'claude:coord' }).token);
  const res = run(p.project, args, { as: 'claude:coord' });
  assert.equal(res.status, 0, res.stderr);
}

// DH-1 holds the ledger's only handover (po, owner and coordinator, naming human:robert); DH-2 to DH-4 are agent-owned
// with no handover of their own, and DH-2 and DH-3 are paused.
function setup() {
  const p = fixtures.tasks(4);
  for (const id of ['DH-1', 'DH-2', 'DH-3', 'DH-4']) refine(p.project, id, 'human:robert', { po: 'claude:coord', owner: 'claude:coord', coordinator: 'claude:coord' });
  handover(p);
  for (const id of ['DH-2', 'DH-3']) task(p.project, ['pause', id, '--reason', 'owner hold'], { as: 'claude:coord' });
  return p;
}

function assertRefused(res, re) {
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, re);
}

test("the project's human owner lifts an agent-owned pause by their own command and through the words form", () => {
  const p = setup();
  assert.equal(run(p.project, resumeArgs('DH-2'), { as: 'human:robert' }).status, 0);
  assert.equal(condition(p, 'DH-2'), null);
  assert.equal(run(p.project, wordsArgs('DH-3', 'human:robert'), { as: 'claude:coord' }).status, 0);
  assert.equal(condition(p, 'DH-3'), null);
  const files = git(p.remote, 'ls-tree', '-r', '--name-only', 'refs/heads/hb/backlog', 'receipts/DH-2').split('\n').filter((f) => /-resume-/.test(f));
  assert.equal(JSON.parse(git(p.remote, 'show', `refs/heads/hb/backlog:${files[0]}`)).projectOwner, 'human:robert');
});

test('open authority stays on the handed tasks, even without a human owner default', () => {
  const p = fixtures.tasks(1);
  const person = 'human:robert', as = 'claude:coord';
  task(p.project, ['role-default', 'coordinator=' + as], { as: person });
  handover(p, { ids: ['open'], roles: ['po', 'owner'] });
  assert.equal(task(p.project, ['show', 'DH-1', '--json']).roles.owner.holder, as);
  assertRefused(refused(p, ['role-default', 'po=codex:new', '--person', person, '--words', 'Move PO to codex:new', '--source', 'chat'], as), /limit \(b\).*none named/);
  task(p.project, ['new', 'Later work'], { as });
  refine(p.project, 'DH-2', person, { po: as, owner: as, coordinator: as });
  for (const id of ['DH-1', 'DH-2']) task(p.project, ['pause', id, '--reason', 'hold'], { as });
  task(p.project, resumeArgs('DH-1'), { as: person });
  assertRefused(refused(p, resumeArgs('DH-2'), person), /may not resume/);
  assert.equal(condition(p, 'DH-2'), 'PAUSED');
});

test('the person the owner role default names lifts such a pause, and a handover\'s person then does not', () => {
  const p = setup();
  task(p.project, ['role-default', 'owner=human:ann'], { as: 'human:ann' });
  assertRefused(refused(p, resumeArgs('DH-2'), 'human:robert'), /may not resume/);
  assert.equal(condition(p, 'DH-2'), 'PAUSED');
  assert.equal(run(p.project, resumeArgs('DH-2'), { as: 'human:ann' }).status, 0);
  assert.equal(condition(p, 'DH-2'), null);
});

test('handovers naming two people find nobody, and an earlier resume stays counted', () => {
  const p = setup();
  assert.equal(run(p.project, resumeArgs('DH-2'), { as: 'human:robert' }).status, 0);
  assert.equal(condition(p, 'DH-2'), null);
  handover(p, { owner: 'human:ann', roles: ['po', 'owner'], ids: ['DH-4'] });
  assertRefused(refused(p, resumeArgs('DH-3'), 'human:robert'), /may not resume/);
  assert.equal(condition(p, 'DH-3'), 'PAUSED');
  assert.equal(condition(p, 'DH-2'), null, 'the pinned resume of DH-2 still counts');
});

test("an agent alone still cannot lift such a pause, and the refusal names the project's human owner", () => {
  const p = setup();
  assertRefused(refused(p, resumeArgs('DH-2'), 'claude:coord'), /or, without one, the project's human owner/);
  assertRefused(refused(p, wordsArgs('DH-2', 'human:mallory'), 'claude:coord'), /or, without one, the project's human owner/);
  assert.equal(condition(p, 'DH-2'), 'PAUSED');
});

test("the paused hints name the project's human owner", () => {
  const p = setup();
  const command = 'hb task resume DH-2 --person human:robert --words "<their exact words>" --source "<where and when they said them>" --as claude:coord';
  assert.ok(task(p.project, ['status', 'DH-2', '--json']).actionable.next_action.includes(command));
  assert.ok(task(p.project, ['next-step', 'DH-2'], { as: 'claude:coord' }).includes(command));
});
