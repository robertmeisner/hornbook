// Advice from a Grill recorded by hand leaves the list once a later independent hand review names it in `rechecked`
// (DH-2244, issue #269). Blockers keep the round-only rule of DH-684.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fixtures, gate, git, ledgerTip, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases change the ledger on the remote and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const should = (id) => ({ id, severity: 'should', text: `${id} could be clearer` });
const blocker = (id) => ({ id, severity: 'blocker', text: `${id} is open` });
const REV = { as: 'codex:rev', env: { HB_SESSION: 's-rev' } };
const grill = (project, findings, rechecked, who = REV) =>
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings, ...(rechecked && { rechecked }) })], who);
// Each call changes the Description, so the task gets a new version drafted by claude:coord.
const redraft = (project) => {
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/Do DH-1[^\n]*/, (line) => `${line} Redrafted.`));
  task(project, ['save', 'DH-1'], { as: 'claude:coord' });
};
// The advice as full references, as hb task findings prints them.
const advice = (project) => task(project, ['findings', 'DH-1', '--subject', 'task', '--json']).advice.map((f) => `${f.receipt}#${f.id}`).sort();
const status = (project) => task(project, ['status', 'DH-1', '--json']);

test('#1 the issue #269 sequence: a later independent hand Grill naming every earlier should finding clears the advice', () => {
  const { project } = fixtures.tasks(1);
  grill(project, [should('S1'), should('S2'), should('S3')]);
  redraft(project);
  grill(project, [should('S4')]);
  redraft(project);
  const refs = advice(project);
  assert.equal(refs.length, 4);
  grill(project, [], refs);
  assert.deepEqual(task(project, ['findings', 'DH-1', '--subject', 'task', '--json']).advice, []);
  const s = status(project);
  assert.deepEqual(s.advice, []);
  assert.deepEqual(s.toRecheck.filter((e) => e.severity === 'should'), []);
});

test('#2a a hand receipt by the current version\'s drafter that names the finding leaves it listed', () => {
  const { project } = fixtures.tasks(1);
  grill(project, [should('S1')]);
  redraft(project);
  const refs = advice(project);
  grill(project, [], refs, { as: 'claude:coord' });
  assert.deepEqual(advice(project), refs);
});

test('#2b an independent hand receipt that names the finding but reports its id again leaves it listed', () => {
  const { project } = fixtures.tasks(1);
  grill(project, [should('S1')]);
  redraft(project);
  const [ref] = advice(project);
  grill(project, [should('S1')], [ref]);
  assert.ok(advice(project).includes(ref));
  assert.equal(advice(project).length, 2);
});

test('#3 a hand receipt naming a blocker and a should finding clears only the should finding; READY stays blocked', () => {
  const { project, remote, root } = fixtures.tasks(1);
  grill(project, [blocker('B1'), should('S1'), should('S2')]);
  redraft(project);
  const [sRef, second] = advice(project);
  const open = task(project, ['findings', 'DH-1', '--subject', 'task', '--json']).findings;
  assert.deepEqual(open.map((f) => f.finding), ['B1']);
  const receipt = open[0].receipt;
  const bRef = `${receipt}#B1`;
  assert.deepEqual([sRef, second], [`${receipt}#S1`, `${receipt}#S2`]);
  const { ledger, version, derived } = task(project, ['show', 'DH-1', '--json']);
  assert.deepEqual(derived.open.task.map((f) => f.finding), ['B1']);
  const original = JSON.parse(git(project, 'show', `${ledger}:${receipt}`));
  assert.equal(original.type, 'grill');
  assert.ok(original.taskVersion && original.taskVersion !== version);
  const fields = { subject: 'task', taskVersion: version, findings: [], rechecked: [bRef, second] };
  const invalid = { ...fields, coverage: [{ receipt, finding: 'B1', result: 'resolved' }] };
  const single = task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(root, 'bad.json', invalid)], { ...REV, fail: true });
  assert.equal(ledgerTip(remote), ledger);
  const batch = { receipts: [{ type: 'recheck', task: 'DH-1', run: 'r2', node: 'n2', role: 'reviewer',
    actor: { kind: 'workflow-node', id: 'archon:r2:n2', host: 'codex', session: 'r2', model: 'm' }, ...invalid }] };
  const refused = task(project, ['record-batch', '--file', writeJsonFile(root, 'batch.json', batch)], { as: 'claude:coord', fail: true });
  assert.equal(ledgerTip(remote), ledger);

  const trace = `${bRef} ${original.taskVersion} to ${version}`;
  task(project, ['lesson', trace, '--task', 'DH-1'], { as: 'claude:coord' });
  const noted = task(project, ['show', 'DH-1', '--json']);
  assert.ok(noted.sections.notes.includes(trace), noted.sections.notes);
  assert.equal(noted.version, version);
  assert.deepEqual(noted.derived.open.task, derived.open.task);
  assert.deepEqual(advice(project), [sRef, second]);
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(root, 'retry.json', fields)], REV);
  assert.deepEqual(advice(project), [sRef]);
  assert.deepEqual(status(project).open.task, derived.open.task);
  grill(project, [], [bRef, sRef]);
  const after = task(project, ['findings', 'DH-1', '--subject', 'task', '--json']);
  assert.deepEqual(after.advice, []);
  assert.deepEqual(after.findings.map((f) => `${f.receipt}#${f.finding}`), [bRef]);
  assert.match(gate(project, 'DH-1', 'READY').reasons.join('\n'), /unadjudicated material findings/);
  for (const error of [single, refused]) {
    assert.match(error, /coverage.*code review.*code recheck/);
    assert.match(error, /omit coverage.*retry.*amended/i);
    assert.match(error, /coordinator or PO.*Implementation Notes.*hb task lesson "<Grill receipt>#<finding> <old version> to <amended version>" --task DH-1 --as/);
  }
});
