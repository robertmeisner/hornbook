// DH-2322: a dependency that has landed (derived stage ACCEPTANCE or DONE) counts as met, so a dependent is groomed,
// proposed and claimed without waiting for the owner's acceptance; a dependency the owner sends back blocks again, but only
// a dependent that has not landed itself (DH-3111).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, fixtures, git, makeReady, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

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

test('a landed task keeps its stage when its dependency is sent back, until it goes back for a reason of its own', () => {
  const { project } = landed(2);
  for (const [id, stage] of [['DH-2', 'ACCEPTANCE'], ['DH-3', 'DONE']]) {
    task(project, ['claim', id], { as: 'codex:w2' });
    advance(project, id, stage);
  }
  task(project, ['reject', 'DH-1', '--to', 'REVIEW', '--reason', 'broken', '--channel', 'chat: no'], { as: 'human:robert' });
  const waits = 'dependency DH-1 is REVIEW';
  assert.equal(status(project, 'DH-1').stage, 'REVIEW');
  const s = status(project, 'DH-2');
  assert.deepEqual([s.stage, status(project, 'DH-3').stage], ['ACCEPTANCE', 'DONE']);
  assert.deepEqual([reasons(s, 'IMPLEMENTING'), reasons(s, 'DONE')], [[], ['no owner acceptance', waits]]);
  // The repair can be linked to the landed task and use its files.
  task(project, ['fixes', 'DH-1', 'DH-2', 'the list is empty'], { as: COORD });
  assert.equal(task(project, ['path-ownership', 'DH-1', 'src/dh-2/DH-2.txt', '--json'], { as: 'codex:w1' }).paths[0].status, 'clear');
  // The wait informs only: the owner may accept.
  task(project, ['accept', 'DH-2', '--channel', 'chat: accepted'], { as: 'human:robert' });
  assert.equal(status(project, 'DH-2').stage, 'DONE');
  // Unfinished work of its own, by the owner's reject or a later finding beside a verify that still counts, waits again.
  task(project, ['reject', 'DH-2', '--to', 'IMPLEMENTING', '--reason', 'redo', '--channel', 'chat: no'], { as: 'human:robert' });
  const finding = { subject: 'code', base: status(project, 'DH-3').batchBaseline, head: git(project, 'rev-parse', 'origin/hb/task/DH-3'), findings: [{ id: 'B1', severity: 'blocker', text: 'breaks' }] };
  task(project, ['record', 'DH-3', 'recheck', '--file', writeJsonFile(tmp(), 'late.json', finding)], { as: 'claude:reviewer' });
  for (const id of ['DH-2', 'DH-3']) {
    const back = status(project, id);
    assert.deepEqual([back.stage, reasons(back, 'IMPLEMENTING')[0]], ['READY', waits], id);
  }
});
