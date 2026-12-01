// DH-1249: a person's chat words move the po, coordinator or implementer role default to another agent, recorded by the
// coordinator default under its own name, when the person is the project's human owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { git, ledgerTip, run, setup, snapshot, task } from './backlog-helpers.mjs';
// Cases read the remote ledger right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const ANN = 'human:ann';
const CO = 'claude:coord';
const WORDS = 'po2 is the product owner from now on';
const SOURCE = 'coordinator chat 2026-12-01 10:00';
const said = (person = ANN, words = WORDS) => ['--person', person, '--words', words, '--source', SOURCE];
const show = (remote, file) => git(remote, 'show', `refs/heads/hb/backlog:${file}`);
const message = (remote) => git(remote, 'log', '-1', '--format=%B', 'refs/heads/hb/backlog');

// The owner default is human:ann and the coordinator default claude:coord.
const project = () => snapshot('dh-1249 role-default words', () => {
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
}

test('the coordinator records the person\'s words', () => {
  const p = project();
  const res = run(p.project, ['role-default', 'po=claude:po2', ...said()], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  assert.match(show(p.remote, 'config.yml'), /^role_defaults:\n(?:  .*\n)*  po: '?claude:po2'?$/m);
  const msg = message(p.remote);
  assert.ok(msg.includes(WORDS), msg);
  assert.ok(msg.includes(SOURCE), msg);
  assert.ok(msg.includes(ANN), msg);
});

test('limit (a)', () => {
  refused(project(), ['role-default', 'po=claude:po2', ...said()], 'claude:other', /limit \(a\)/);
});

test('limit (b)', () => {
  refused(project(), ['role-default', 'po=claude:po2', ...said('human:bob')], CO, /limit \(b\)/);
});

test('incomplete or invalid options', () => {
  const p = project();
  refused(p, ['role-default', 'po=claude:po2', '--person', ANN], CO);
  refused(p, ['role-default', 'po=claude:po2', ...said(ANN, ' ')], CO);
  refused(p, ['role-default', 'po=claude:po2', ...said('claude:x')], CO);
});

test('out of scope', () => {
  const p = project();
  refused(p, ['role-default', 'owner=claude:po2', ...said()], CO);
  refused(p, ['role-default', 'po', '--clear', ...said()], CO);
  refused(p, ['role-default', `po=${ANN}`, ...said()], CO);
});
