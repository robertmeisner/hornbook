// Advice from a Grill recorded by hand leaves the list once a later independent hand review names it in `rechecked`
// (DH-2244, issue #269). Blockers keep the round-only rule of DH-684.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fixtures, gate, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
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
  const { project } = fixtures.tasks(1);
  grill(project, [blocker('B1'), should('S1')]);
  redraft(project);
  const [sRef] = advice(project);
  const open = task(project, ['findings', 'DH-1', '--subject', 'task', '--json']).findings;
  assert.deepEqual(open.map((f) => f.finding), ['B1']);
  const bRef = `${open[0].receipt}#B1`;
  grill(project, [], [bRef, sRef]);
  const after = task(project, ['findings', 'DH-1', '--subject', 'task', '--json']);
  assert.deepEqual(after.advice, []);
  assert.deepEqual(after.findings.map((f) => `${f.receipt}#${f.finding}`), [bRef]);
  assert.match(gate(project, 'DH-1', 'READY').reasons.join('\n'), /unadjudicated material findings/);
});
