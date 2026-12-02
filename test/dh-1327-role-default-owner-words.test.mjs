// DH-1327: a person's chat words move the owner role default to an agent too, alone or with po, coordinator and
// implementer in one call, recorded by the coordinator default under the limits of DH-1249.
import test from 'node:test';
import assert from 'node:assert/strict';
import { git, ledgerTip, run, setup, snapshot, task } from './backlog-helpers.mjs';
// Cases read the remote ledger right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const ANN = 'human:ann';
const CO = 'claude:coord';
const PO2 = 'claude:po2';
const WORDS = 'po2 is the product owner, owner and coordinator from now on';
const SOURCE = 'coordinator chat 2026-12-01 21:00';
const said = (person = ANN) => ['--person', person, '--words', WORDS, '--source', SOURCE];
const config = (remote) => git(remote, 'show', 'refs/heads/hb/backlog:config.yml');
const message = (remote) => git(remote, 'log', '-1', '--format=%B', 'refs/heads/hb/backlog');
const holds = (role, value) => new RegExp(`^role_defaults:\\n(?:  .*\\n)*  ${role}: '?${value}'?$`, 'm');

// The owner default is human:ann and the coordinator default claude:coord.
const project = () => snapshot('dh-1327 role-default owner words', () => {
  const p = setup(1);
  task(p.project, ['role-default', `owner=${ANN}`, `coordinator=${CO}`, `po=${CO}`, 'implementer=pool:agents'], { as: ANN });
  return p;
});

// Each refused command exits 1 and writes nothing.
function refused(p, args, as, pattern) {
  const tip = ledgerTip(p.remote);
  const res = run(p.project, args, { as });
  assert.equal(res.status, 1, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
  if (pattern) assert.match(res.stderr, pattern, args.join(' '));
  assert.equal(ledgerTip(p.remote), tip, `${args.join(' ')} wrote nothing`);
  return res.stderr;
}

test('owner words', () => {
  const p = project();
  const res = run(p.project, ['role-default', `owner=${PO2}`, ...said()], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  assert.match(config(p.remote), holds('owner', PO2));
  const msg = message(p.remote);
  for (const part of [WORDS, SOURCE, ANN]) assert.ok(msg.includes(part), msg);
});

test('one call', () => {
  const p = project();
  const tip = ledgerTip(p.remote);
  const res = run(p.project, ['role-default', `po=${PO2}`, `owner=${PO2}`, `coordinator=${PO2}`, ...said()], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog~1').trim(), tip.trim(), 'one commit');
  for (const role of ['po', 'owner', 'coordinator']) assert.match(config(p.remote), holds(role, PO2), role);
  const id = task(p.project, ['new', 'After the hand-over', '--json'], { as: PO2 }).id;
  const roles = task(p.project, ['show', id, '--json']).roles;
  assert.deepEqual([roles.po.holder, roles.owner.holder, roles.coordinator.holder], [PO2, PO2, PO2]);
});

test('limits', () => {
  refused(project(), ['role-default', `owner=${PO2}`, ...said()], 'claude:other', /limit \(a\)/);
  refused(project(), ['role-default', `owner=${PO2}`, ...said('human:bob')], CO, /limit \(b\)/);
});

test('still a person\'s own command', () => {
  const p = project();
  refused(p, ['role-default', `owner=${ANN}`, ...said()], CO);
  refused(p, ['role-default', 'owner=pool:agents', ...said()], CO);
  refused(p, ['role-default', 'owner', '--clear', ...said()], CO);
});

test('the refusal names the words form', () => {
  const err = refused(project(), ['role-default', 'po=claude:x'], 'claude:other', /roles are recorded here already/);
  for (const flag of ['--person', '--words', '--source']) assert.ok(err.includes(flag), err);
});
