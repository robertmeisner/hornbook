// DH-1363: after a person hands every task (`*`) to a new agent as coordinator, that agent may record the person's chat
// words for a role default (limit (a)), next to the coordinator default; limit (b) stays as DH-1249 and DH-1327 set it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handoverRequest } from '../components/backlog/lib/handover.mjs';
import { git, importCommits, ledgerTip, makeProject, refine, run, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases read the remote ledger right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const ANN = 'human:ann';
const CO = 'claude:coord';
const NEW = 'claude:new';
const OTHER = 'claude:other';
const WORDS = 'claude:new is the product owner and coordinator from now on';
const SOURCE = 'coordinator chat 2026-12-02 09:00';
const ALL = ['po', 'owner', 'coordinator'];
const said = (person = ANN) => ['--person', person, '--words', WORDS, '--source', SOURCE];
const moveArgs = (person) => ['role-default', `po=${NEW}`, `coordinator=${NEW}`, ...said(person)];
const config = (remote) => git(remote, 'show', 'refs/heads/hb/backlog:config.yml');
const holds = (role, value) => new RegExp(`^role_defaults:\\n(?:  .*\\n)*  ${role}: '?${value}'?$`, 'm');

// Two tasks owned by human:ann; the owner default is human:ann and the coordinator default claude:coord.
const project = () => snapshot('dh-1363 role-default handover recorder', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: CO });
  for (const id of ['DH-1', 'DH-2']) {
    task(p.project, ['new', `Task ${id}`], { as: CO });
    refine(p.project, id, CO, { po: ANN, owner: ANN, coordinator: CO });
  }
  task(p.project, ['role-default', `owner=${ANN}`, `coordinator=${CO}`, `po=${CO}`, 'implementer=pool:agents'], { as: ANN });
  return p;
});

// human:ann's words hand `roles` of `ids` to `delegate`, recorded by that delegate as `hb task handover` requires.
function handover(p, { delegate = NEW, roles = ALL, ids = ['*'] } = {}) {
  const what = `${roles.join(', ')} of ${ids.join(', ')} to ${delegate}`;
  const authorization = { owner: ANN, delegate, roles, tasks: ids, words: `I hand ${what}.`, source: `owner chat 2026-12-02: ${what}` };
  const args = ['handover', ...ids, '--authorization', writeJsonFile(tmp(), 'authorization.json', authorization), '--json'];
  if (ids[0] === 'open') args.push('--confirm', task(p.project, [...args, '--dry-run'], { as: delegate }).token);
  const res = run(p.project, args, { as: delegate });
  assert.equal(res.status, 0, res.stderr);
}

function refused(p, as, pattern, person) {
  const tip = ledgerTip(p.remote);
  const res = run(p.project, moveArgs(person), { as });
  assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, pattern);
  assert.equal(ledgerTip(p.remote), tip, 'nothing was written');
  return res.stderr;
}

test('the coordinator a `*` handover names records the owner\'s words', () => {
  const p = project();
  handover(p);
  const res = run(p.project, moveArgs(), { as: NEW });
  assert.equal(res.status, 0, res.stderr);
  for (const role of ['po', 'coordinator']) assert.match(config(p.remote), holds(role, NEW), role);
  const msg = git(p.remote, 'log', '-1', '--format=%B', 'refs/heads/hb/backlog');
  for (const part of [WORDS, SOURCE, ANN, `recorded by ${NEW}`]) assert.ok(msg.includes(part), msg);
});

test('a later `*` handover without the coordinator role leaves the recorder', () => {
  const p = project();
  handover(p);
  handover(p, { delegate: OTHER, roles: ['po'] });
  assert.equal(run(p.project, moveArgs(), { as: NEW }).status, 0);
});

test('a handover without coordinator, of explicit ids, or superseded does not qualify', () => {
  let p = project();
  handover(p, { roles: ['po', 'owner'] });
  refused(p, NEW, /limit \(a\)/);
  p = project();
  handover(p, { ids: ['DH-1', 'DH-2'] });
  refused(p, NEW, /limit \(a\)/);
  p = project();
  handover(p, { ids: ['open'] });
  assert.equal(task(p.project, ['show', 'DH-1', '--json']).roles.coordinator.holder, NEW);
  refused(p, NEW, /limit \(a\)/);
  p = project();
  handover(p);
  handover(p, { delegate: OTHER });
  refused(p, NEW, /limit \(a\)/);
});

test('the limit (a) refusal names both ways to qualify', () => {
  const p = project();
  handover(p);
  handover(p, { delegate: OTHER });
  const err = refused(p, NEW, /limit \(a\)/);
  assert.ok(err.includes(`only the coordinator default (${CO}) or the coordinator the latest \`*\` handover names (${OTHER}) may`), err);
});

test('a `*` handover the ledger did not accept does not qualify', () => {
  const p = project();
  // Its frozen selection names a commit outside the ledger's history, so the ledger never counted it.
  const authorization = { owner: ANN, delegate: NEW, roles: ALL, tasks: ['*'], words: 'I hand everything to claude:new.', source: 'owner chat 2026-12-02 message 3' };
  const selection = { ledger: git(p.remote, 'rev-parse', 'refs/heads/main').trim(), tasks: ['DH-1', 'DH-2'], requested: ['*'] };
  const name = '20261202T000000000Z-handover-unaccepted';
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { [`receipts/DH-1/${name}.json`]: JSON.stringify({
    at: '2026-12-02T00:00:00.000Z', harness: { release: 'test', scriptHash: 'test' }, task: 'DH-1', type: 'handover', role: 'appointee',
    actor: { kind: 'agent', id: NEW, host: 'test', session: 's', model: 'm' },
    scope: 'DH-1', authorization, selection, request: handoverRequest(authorization, ['*']),
  }) } }]);
  const ignored = task(p.project, ['status', 'DH-1', '--json']).ignored;
  assert.ok(ignored.some((x) => x.receipt.includes(name)), JSON.stringify(ignored));
  refused(p, NEW, /limit \(a\)/);
});

test('limit (b) still holds for the handover coordinator', () => {
  const p = project();
  handover(p);
  refused(p, NEW, /limit \(b\)/, 'human:bob');
});
