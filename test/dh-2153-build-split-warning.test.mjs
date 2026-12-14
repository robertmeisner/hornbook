// DH-2153: a handover or role default that leaves no actor both coordinator or PO and implementer still records, but
// warns at once, and the brief names the READY tasks the pump and hb deliver therefore never start.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, sharedSnapshot, refine, task, run, tmp, writeJsonFile, git } from './backlog-helpers.mjs';
// Cases read the remote ledger right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const A = 'codex:builder', B = 'claude:lead';
const allRoles = ['po', 'owner', 'coordinator', 'implementer'];
const WARNING = 'warning: no actor is both coordinator or PO and implementer of';
const warnings = (stderr) => stderr.split('\n').filter((l) => l.startsWith(WARNING));

// Two READY tasks whose four roles agent A holds, approved by A as their PO.
const readyAgents = () => sharedSnapshot('dh-2153 agents ready', () => {
  const p = fixtures.tasks(2);
  for (const id of ['DH-1', 'DH-2']) {
    refine(p.project, id, 'human:robert', Object.fromEntries(allRoles.map((role) => [role, A])));
    task(p.project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'grill.json', { findings: [] })], { as: 'codex:reviewer' });
    task(p.project, ['ready', id, '--channel', 'approved original contract'], { as: A });
  }
  return p;
});

// human:robert's words hand `roles` of DH-1 and DH-2 to B, recorded by B as hb task handover requires.
function handover(project, roles) {
  const file = writeJsonFile(tmp(), 'authorization.json', { owner: 'human:robert', delegate: B, roles, tasks: ['DH-1', 'DH-2'],
    words: `Appoint ${B} to ${roles.join(', ')} for DH-1 and DH-2.`, source: 'owner chat 2026-12-14 message 7' });
  return run(project, ['handover', 'DH-1', 'DH-2', '--authorization', file, '--json'], { as: B });
}

test('a handover that splits coordinator from implementer records and warns', () => {
  const { project } = readyAgents();
  const r = handover(project, ['po', 'owner', 'coordinator']);
  assert.equal(r.status, 0, r.stderr);
  const shown = task(project, ['show', 'DH-1', '--json']);
  assert.equal(shown.roles.coordinator.holder, B);
  assert.equal(shown.roles.implementer.holder, A);
  const lines = warnings(r.stderr);
  assert.equal(lines.length, 1, r.stderr);
  for (const part of ['DH-1, DH-2', `coordinator ${B}`, `PO ${B}`, `implementer ${A}`, 'the pump and hb deliver start no build']) assert.ok(lines[0].includes(part), lines[0]);
  assert.deepEqual(JSON.parse(r.stdout).buildSplit, [{ tasks: ['DH-1', 'DH-2'], coordinator: B, po: B, implementer: A }]);
});

test('a handover that keeps a builder prints no warning', () => {
  const { project } = readyAgents();
  const r = handover(project, allRoles);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(warnings(r.stderr), []);
  assert.deepEqual(JSON.parse(r.stdout).buildSplit, []);
});

test('role-default warns only for a split', () => {
  const { project, remote } = readyAgents();
  const split = run(project, ['role-default', `coordinator=${B}`, `po=${B}`, `implementer=${A}`], { as: 'human:robert' });
  assert.equal(split.status, 0, split.stderr);
  const config = git(remote, 'show', 'refs/heads/hb/backlog:config.yml');
  for (const [role, value] of [['coordinator', B], ['po', B], ['implementer', A]]) assert.match(config, new RegExp(`^  ${role}: '?${value}'?$`, 'm'));
  const lines = warnings(split.stderr);
  assert.equal(lines.length, 1, split.stderr);
  for (const part of ['tasks created from now on', `coordinator ${B}`, `PO ${B}`, `implementer ${A}`, 'hb task role-default implementer=<value>']) assert.ok(lines[0].includes(part), lines[0]);
  const fixed = run(project, ['role-default', 'implementer=pool:agents'], { as: 'human:robert' });
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.deepEqual(warnings(fixed.stderr), []);
});

test('the brief names the stopped builds', () => {
  const { project } = readyAgents();
  const whole = (p) => task(p, ['brief']);
  const before = whole(project);
  assert.doesNotMatch(before, /builds stopped/);
  assert.equal(task(project, ['brief', '--json']).buildSplit, undefined);
  assert.equal(handover(project, ['po', 'owner', 'coordinator']).status, 0);
  const text = whole(project);
  const section = text.slice(text.indexOf('\nbuilds stopped\n'));
  assert.ok(text.indexOf('\nplan\n') >= 0 && text.indexOf('\nplan\n') < text.indexOf('\nbuilds stopped\n'), text);
  const line = section.split('\n')[2];
  for (const part of ['DH-1, DH-2', `coordinator ${B}`, `PO ${B}`, `implementer ${A}`, 'the pump and hb deliver start no build']) assert.ok(line.includes(part), text);
  assert.match(task(project, ['brief', '--short']), /^builds stopped: 2 — DH-1, DH-2 /m);
  assert.deepEqual(task(project, ['brief', '--json']).buildSplit.map((g) => g.tasks), [['DH-1', 'DH-2']]);
});
