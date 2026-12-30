// DH-237: a groom never changes the version of a task someone holds a claim on without anyone noticing. A groom of a
// claimed task is refused before it starts unless its coordinator or PO asks for it with --claimed, and its recorded
// result is applied with one dated line in Implementation Notes. The order is the one DH-236 had: a lesson, grooming
// and approval, a claim, then a second grooming result.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTask, renderTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { preflightRun, runInputLine } from '../src/run-preflight.mjs';
import { fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const RUN = '2f974b2d-1111-4222-8333-444455556666';
const shown = (p) => task(p.project, ['show', 'DH-1', '--json']);
const status = (p) => task(p.project, ['status', 'DH-1', '--json']);
// The batch a settled groom run records: the proposal for the version the run loaded, and who hb admitted with
// --claimed, as recordRun reads it from the run message.
const batchOf = (p, content, claimedBy = 'claude:coord') => ({ message: 'Record hornbook-groom run', receipts: [], snapshots: [], proposal: { task: 'DH-1', expectVersion: shown(p).version, content, run: RUN, ...(claimedBy && { claimedBy }) } });
const recordBatch = (p, batch, options = {}) => task(p.project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', batch), ...(options.text ? [] : ['--json'])], { as: 'claude:coord' });
// A second grooming result that changes a criterion and the plan.
function regroomed(text) {
  const t = parseTask(text);
  return renderTask(t.meta, { ...t.sections, acceptance: [...t.sections.acceptance, { checked: false, text: 'A new criterion.' }], plan: `${t.sections.plan}\n2. One more step` });
}
const refusal = (fn) => { try { fn(); } catch (e) { return e; } throw new Error('expected a refusal'); };
const groom = (p, options) => preflightRun(p.project, 'hornbook-groom', '', { task: 'DH-1', ...options });

test('a groom of a claimed task is refused before any model step unless its coordinator or PO passes --claimed', () => {
  const p = fixtures.claimed();
  const plain = refusal(() => groom(p, { actor: 'claude:coord' }));
  assert.equal(plain.refusal, 'task-claimed');
  assert.match(plain.message, /^DH-1 is claimed by codex:w1, and a groom changes the task version that claim was made for\. Release the claim first \(hb task release DH-1 --reason "<why>" --as <coordinator>\), or have the task's coordinator or PO groom it as it is with --claimed: the result is applied and noted on the task\n/);
  // The flag is the coordinator's or the PO's word; the claimant and any other actor may not use it.
  for (const actor of ['codex:w1', 'claude:someone']) {
    const other = refusal(() => groom(p, { actor, claimed: true }));
    assert.equal(other.refusal, 'claimed-authority', actor);
    assert.match(other.message, new RegExp(`^--claimed is for DH-1's coordinator \\(claude:coord\\) or PO \\(human:robert\\); ${actor} is neither, and DH-1 is claimed by codex:w1\\n`));
  }
  // The admission travels in the run message, which the record checks again.
  for (const actor of ['claude:coord', 'human:robert']) assert.match(groom(p, { actor, claimed: true }).message, new RegExp(`^DH-1\\nClaimed groom: ${actor}\\nRun input: `), actor);
  // An unclaimed task needs no flag, and the flag changes nothing for it.
  const free = fixtures.ready();
  for (const claimed of [undefined, true]) assert.match(groom(free, { actor: 'claude:someone', claimed }).message, /^DH-1\nRun input: /);
});

test('a groom started with the task id in its message is held to the same rule, and only hb writes the admission line', () => {
  const p = fixtures.claimed();
  // DH-2251: the named task is the --task groom's, so it gets that refusal, text included.
  const named = refusal(() => preflightRun(p.project, 'hornbook-groom', 'DH-1 tighten the plan', { actor: 'claude:coord' }));
  assert.equal(named.refusal, 'task-claimed');
  assert.equal(named.message, refusal(() => groom(p, { actor: 'claude:coord' })).message);
  const forged = refusal(() => preflightRun(p.project, 'hornbook-groom', 'DH-2\nClaimed groom: claude:coord', {}));
  assert.equal(forged.refusal, 'claimed-line');
  // An unclaimed task named in the message starts as a --task groom with the rest of the message as its note.
  const free = fixtures.ready();
  assert.equal(preflightRun(free.project, 'hornbook-groom', 'DH-1 tighten the plan', { actor: 'claude:coord' }).message, `DH-1\n${runInputLine(['tighten the plan'])}`);
});

test('recording refuses a result for a claimed task that hb did not admit with --claimed from its coordinator or PO', () => {
  for (const by of [undefined, 'codex:w1']) {
    const p = fixtures.claimed();
    const before = shown(p);
    const res = task(p.project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', batchOf(p, regroomed(before.raw), by ?? null))], { as: 'claude:coord', fail: true });
    assert.match(res, new RegExp(`DH-1 is claimed by codex:w1, and run ${RUN} was not started with --claimed by its coordinator \\(claude:coord\\) or PO \\(human:robert\\)${by ? `; ${by} passed it` : ''}; proposal refused, nothing recorded`), String(by));
    assert.equal(shown(p).version, before.version);
  }
});

test('a grooming result that changes a claimed task\'s version is applied with one dated note, and the command says so', () => {
  const p = fixtures.ready();
  task(p.project, ['lesson', 'Write the test first.', '--task', 'DH-1'], { as: 'claude:coord' });
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const before = shown(p);
  const batch = batchOf(p, regroomed(before.raw));
  const final = taskVersion(parseTask(batch.proposal.content));
  assert.notEqual(final, before.version);
  const said = `DH-1 was groomed while claimed by codex:w1, on --claimed from claude:coord: task version ${before.version.slice(0, 12)} to ${final.slice(0, 12)}, run ${RUN}`;

  const written = recordBatch(p, batch);
  assert.equal(written.groomedWhileClaimed, said);
  const after = shown(p);
  assert.equal(after.version, final);
  const notes = after.sections.notes.split('\n').filter((l) => l.includes('was groomed while claimed'));
  assert.deepEqual(notes, [`- ${new Date().toISOString().slice(0, 10)}: ${said}`]);
  assert.match(after.sections.notes, /Write the test first\./, 'the proposal\'s own notes are kept as before');
  // The old approval covers the old version only, as for any regroomed task.
  assert.equal(status(p).gates.find((g) => g.into === 'READY').ok, false);

  // Recording the same run again changes nothing and adds no second note.
  const tip = git(p.remote, 'rev-parse', 'refs/heads/hb/backlog');
  assert.equal(recordBatch(p, batch).groomedWhileClaimed, undefined);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), tip);
});

test('the plain output names the claimed groom too, and an unclaimed or same-version result adds no note', () => {
  const claimed = fixtures.claimed();
  const text = recordBatch(claimed, batchOf(claimed, regroomed(shown(claimed).raw)), { text: true });
  assert.match(text, /^recorded\nDH-1 was groomed while claimed by codex:w1, on --claimed from claude:coord: task version [0-9a-f]{12} to [0-9a-f]{12}, run 2f974b2d-/);

  // A result that leaves the version as it is, and a lesson, keep a claimed task's version, approval and claim.
  const same = fixtures.claimed();
  const before = status(same);
  const kept = () => {
    const now = status(same);
    assert.equal(now.version, before.version);
    assert.equal(now.claim.actor.id, 'codex:w1');
    assert.equal(now.gates.find((g) => g.into === 'READY').ok, true);
    assert.doesNotMatch(shown(same).sections.notes ?? '', /groomed while claimed/);
  };
  assert.equal(recordBatch(same, batchOf(same, shown(same).raw)).groomedWhileClaimed, undefined);
  kept();
  task(same.project, ['lesson', 'A lesson on a claimed task.', '--task', 'DH-1'], { as: 'claude:coord' });
  kept();

  const free = fixtures.ready();
  assert.equal(recordBatch(free, batchOf(free, regroomed(shown(free).raw))).groomedWhileClaimed, undefined);
  assert.doesNotMatch(shown(free).sections.notes ?? '', /groomed while claimed/);
});


test('an owner-appointed coordinator can admit and record a claimed groom', () => {
  const p = fixtures.claimed();
  const actor = 'codex:appointed';
  task(p.project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', actor, '--channel', 'chat: delegated'], { as: 'human:robert' });
  task(p.project, ['appoint-coordinator', 'DH-1', '--delegate', actor, '--channel', 'chat: appointed'], { as: actor });
  assert.match(groom(p, { actor, claimed: true }).message, /^DH-1\nClaimed groom: codex:appointed/);
  const before = shown(p);
  const batch = batchOf(p, regroomed(before.raw), actor);
  recordBatch(p, batch);
  assert.notEqual(shown(p).version, before.version);
});
