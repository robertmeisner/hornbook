import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildBatch } from '../src/verdict-recording.mjs';
import { parseTask, renderTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { fixtures, ledgerTip, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

const RUN = '0b9a7c1d-1111-4222-8333-444455556666';
const GRILLS = ['grill-structure', 'grill-risk'];
const hash32 = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 32);
const material = (findings) => findings.filter((f) => f.severity === 'blocker' || f.severity === 'should').length;

// Round files and the node outputs the gate prints for them: a complete run of `rounds` rounds that never settled.
// Every round is a saved proposal with its two reviews and its merged findings, so the host's round check passes.
function artifacts({ id, loadedVersion, proposal, rounds = 2, findings = () => [{ id: 'S1', severity: 'should', text: 'still open' }] }) {
  const dir = tmp();
  writeJson(path.join(dir, 'task.json'), { id, version: loadedVersion, meta: { po: 'human:robert' } });
  writeJson(path.join(dir, 'provenance.json'), { run: RUN, task: `Backlog task ${id}` });
  const version = taskVersion(parseTask(proposal));
  const nodes = [];
  const add = (nodeId, state, outputPreview = null) => nodes.push({ nodeId, state, outputPreview });
  add('provenance', 'completed');
  add('load', 'completed', `${id} version ${loadedVersion.slice(0, 12)} at ledger ${'c'.repeat(12)}`);
  for (let n = 1; n <= rounds; n++) {
    const at = path.join(dir, 'rounds', String(n));
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'proposal.md'), proposal);
    writeJson(path.join(at, 'round.json'), { n, version });
    add(`draft-r${n}`, 'completed');
    add(`check-proposal-r${n}`, 'completed', `round ${n}: proposal version ${version} sha256 ${hash32(path.join(at, 'proposal.md'))}`);
    const saved = [];
    for (const g of GRILLS) {
      writeJson(path.join(at, `${g}.json`), { node: g, round: n, version, findings: [] });
      saved.push(`${g} round ${n} sha256 ${hash32(path.join(at, `${g}.json`))}`);
      add(`${g}-r${n}`, 'completed');
    }
    add(`save-grills-r${n}`, 'completed', saved.join('\n'));
    add(`synthesize-r${n}`, 'completed');
    const roundFindings = findings(n);
    writeJson(path.join(at, 'synthesis.json'), { round: n, version, findings: roundFindings });
    writeJson(path.join(at, 'questions.json'), { round: n, questions: roundFindings.filter((f) => f.kind === 'question').map(({ id, text }) => ({ id, text })) });
    add(`save-synthesis-r${n}`, 'completed',
      `round ${n}: ${material(roundFindings)} material finding(s)\nsave-synthesis round ${n} sha256 ${hash32(path.join(at, 'synthesis.json'))}`);
    add('refine-cycle-check-r' + n, 'completed', 'open');
  }
  fs.copyFileSync(path.join(dir, 'rounds', String(rounds), 'proposal.md'), path.join(dir, 'proposal.md'));
  fs.copyFileSync(path.join(dir, 'rounds', String(rounds), 'synthesis.json'), path.join(dir, 'synthesis.json'));
  add('refine-cycle', 'failed', `refine-cycle reached its limit of ${rounds} rounds without settling`);
  add('integrity', 'completed');
  add('final-gate', 'failed');
  return { dir, nodes };
}

function record(art, { status = 'failed', outcome = 'limit-reached', limit = 2, problems } = {}) {
  return {
    run: RUN, workflow: 'hornbook-groom', status, ...(outcome && { outcome, limit }), ...(problems && { problems }),
    provenance: readJson(path.join(art.dir, 'provenance.json')),
    nodes: Object.fromEntries(art.nodes.map((n) => [n.nodeId, n.state])),
    outputs: Object.fromEntries(art.nodes.map((n) => [n.nodeId, n.outputPreview ?? null])),
  };
}

// The task as this groom would leave it: normative sections changed, one new owner question, the rest kept.
function groomed(raw) {
  const t = parseTask(raw);
  return renderTask(t.meta, {
    ...t.sections,
    description: 'A groomed description that differs from the original one.',
    scope: `${t.sections.scope}\nThe groomed addition.`,
    acceptance: [...t.sections.acceptance, { checked: false, text: 'The groomed criterion is observable.' }],
    questions: '- [ ] material: owner: may the groomed task proceed?',
  });
}

function built(p, options = {}) {
  const raw = fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8');
  const loaded = taskVersion(parseTask(raw));
  const proposal = options.proposal ?? groomed(raw);
  const art = artifacts({ id: 'DH-1', loadedVersion: loaded, proposal, findings: options.findings });
  const result = buildBatch(record(art, options), { actor: 'claude:coord', artifacts: art.dir, status: {} });
  return { ...result, art, loaded, proposal };
}

const recordBatch = (p, batch, { as = 'claude:coord', fail = false } = {}) =>
  task(p.project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', batch), '--json'], { as, fail });
const rawTask = (p) => fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8');
const typeAndNode = (batch) => batch.receipts.map((r) => `${r.type}:${r.node}`);

test('an exhausted groom batch carries every round, the final proposal, one note and the final findings as a recheck', () => {
  const p = fixtures.tasks(1);
  const { batch, loaded, proposal } = built(p);
  assert.deepEqual(typeAndNode(batch), [
    'draft:draft-r1', 'grill:grill-structure-r1', 'grill:grill-risk-r1',
    'draft:draft-r2', 'recheck:grill-structure-r2', 'recheck:grill-risk-r2', 'recheck:save-synthesis-r2',
  ]);
  const final = taskVersion(parseTask(proposal));
  assert.equal(batch.proposal.task, 'DH-1');
  assert.equal(batch.proposal.expectVersion, loaded);
  assert.equal(batch.proposal.content, proposal);
  assert.equal(batch.snapshots.length, 2);
  assert.match(batch.note.text, new RegExp(`^${RUN}: the task is unsettled: the grooming reached its round limit of 2 rounds; final version ${final.slice(0, 12)}; findings and history: hb task history$`));
  assert.ok(batch.note.text.length <= 300, String(batch.note.text.length));
  const recheck = batch.receipts.at(-1);
  assert.equal(recheck.taskVersion, final);
  assert.equal(recheck.subject, 'task');
  assert.deepEqual(recheck.findings, [{ id: 'S1', severity: 'should', text: 'still open' }]);
  assert.equal(recheck.actor.id, `archon:${RUN}:save-synthesis-r2`);
});

test('the final synthesis recheck leaves out the earlier findings it lists, which stay open on their own receipts', () => {
  const p = fixtures.tasks(1);
  const earlier = { id: 'F1', severity: 'should', text: 'carried', ref: 'receipts/DH-1/a-grill.json#F1' };
  const { batch } = built(p, { findings: () => [{ id: 'S1', severity: 'should', text: 'still open' }, earlier] });
  assert.deepEqual(batch.receipts.at(-1).findings, [{ id: 'S1', severity: 'should', text: 'still open' }]);
});

test('a settled groom batch still replaces the task and adds no note and no synthesis recheck', () => {
  const p = fixtures.tasks(1);
  const { batch } = built(p, { status: 'completed', outcome: null, problems: [] });
  assert.deepEqual(typeAndNode(batch), ['draft:draft-r1', 'grill:grill-structure-r1', 'grill:grill-risk-r1', 'draft:draft-r2', 'recheck:grill-structure-r2', 'recheck:grill-risk-r2']);
  assert.equal(batch.note, undefined);
  assert.ok(batch.proposal);
});

test('a run whose record carries any other problem applies no proposal, with or without the limit', () => {
  const p = fixtures.tasks(1);
  // A settled run applies only when its own record is clean: a surface, session, gate, binding, spend or reused-check
  // problem stops the proposal with or without the round limit.
  for (const problem of [
    'session mismatch: draft-r1 was resumed, expected fresh',
    'surface changed in run: src/archon.mjs',
    'gate integrity is failed',
    'node draft-r1 ran on codex/gpt; the release maps it to claude/opus',
    'spend limit: node draft-r1 exceeded its cap',
    'check reused from an earlier run',
  ]) {
    const { batch } = built(p, { status: 'completed', outcome: null, problems: [problem] });
    assert.equal(batch.proposal, undefined, problem);
    assert.equal(batch.note, undefined, problem);
  }
  // A limit run's only expected problem is the failed final-gate; anything else withholds the proposal too, while the
  // rounds stay in the batch as evidence.
  const limited = built(p, { problems: ['gate final-gate is failed'] });
  assert.ok(limited.batch.proposal);
  const extra = built(p, { problems: ['gate final-gate is failed', 'surface changed in run: components/backlog/task.mjs'] });
  assert.equal(extra.batch.proposal, undefined);
  assert.equal(extra.batch.note, undefined);
  assert.deepEqual(typeAndNode(extra.batch), [
    'draft:draft-r1', 'grill:grill-structure-r1', 'grill:grill-risk-r1',
    'draft:draft-r2', 'recheck:grill-structure-r2', 'recheck:grill-risk-r2',
  ]);
});

test('a batch whose records disagree about the task refuses before anything is applied', () => {
  const p = fixtures.tasks(1);
  const { art, loaded, proposal } = built(p);
  writeJson(path.join(art.dir, 'task.json'), { id: 'DH-2', version: loaded, meta: { po: 'human:robert' } });
  const { batch, refusal } = buildBatch(record(art), { actor: 'claude:coord', artifacts: art.dir, status: {} });
  assert.equal(batch, null);
  assert.match(refusal, /cannot apply the groomed proposal for DH-1: task\.json names DH-2/);
  // The load line's own task id is part of the identity too, not only its version.
  writeJson(path.join(art.dir, 'task.json'), { id: 'DH-1', version: loaded, meta: { po: 'human:robert' } });
  const wrongLoad = record(art);
  wrongLoad.outputs.load = wrongLoad.outputs.load.replace(/^DH-1 /, 'DH-2 ');
  const other = buildBatch(wrongLoad, { actor: 'claude:coord', artifacts: art.dir, status: {} });
  assert.equal(other.batch, null);
  assert.match(other.refusal, /the load line names DH-2/);
  // A task.json version that does not begin with the load line refuses as well.
  const wrongVersion = record(art);
  writeJson(path.join(art.dir, 'task.json'), { id: 'DH-1', version: 'd'.repeat(64), meta: { po: 'human:robert' } });
  const mismatch = buildBatch(wrongVersion, { actor: 'claude:coord', artifacts: art.dir, status: {} });
  assert.equal(mismatch.batch, null);
  assert.match(mismatch.refusal, new RegExp(`task\\.json's version ${'d'.repeat(64)} does not begin with the load line's ${loaded.slice(0, 12)}`));
  assert.equal(proposal, groomed(fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8')));
});

test('a loaded task takes the proposal, its new question and one note in one ledger commit, and a repeat changes nothing', () => {
  const p = fixtures.tasks(1);
  const original = parseTask(rawTask(p));
  const { batch, proposal } = built(p);
  const final = taskVersion(parseTask(proposal));
  const before = ledgerTip(p.remote);
  const out = recordBatch(p, batch);
  assert.equal(out.unchanged, false);
  const after = ledgerTip(p.remote);
  assert.notEqual(after, before);
  assert.equal(ledgerTip(p.remote), after, 'one commit only');
  const raw = rawTask(p);
  const now = parseTask(raw);
  assert.equal(taskVersion(now), final);
  assert.equal(now.meta.title, original.meta.title);
  assert.equal(now.meta.status, original.meta.status);
  assert.equal(now.sections.summary, original.sections.summary);
  assert.match(now.sections.notes, new RegExp(`^${RUN}: the task is unsettled`, 'm'));
  assert.ok(now.sections.questions.includes('material: owner: may the groomed task proceed?'));
  assert.equal(raw.split(`${RUN}:`).length, 2, 'one note line for the run');

  const again = recordBatch(p, batch);
  assert.equal(again.unchanged, true);
  assert.equal(ledgerTip(p.remote), after, 'a repeat writes no commit');
  assert.equal(rawTask(p), raw);
  assert.equal(rawTask(p).split(`${RUN}:`).length, 2);
});

test('a repeat keeps concurrent non-normative edits and other notes, refreshes its own note, and adds a lost note', () => {
  const p = fixtures.tasks(1);
  const { batch } = built(p);
  recordBatch(p, batch);
  let raw = rawTask(p);
  raw = raw.replace(new RegExp(`^${RUN}: .*$`, 'm'), `${RUN}: a stale note`);
  // The task has no Final Summary section of its own yet; a coordinator writes one and adds a note by hand.
  raw += '\n## Final Summary\n\n<!-- SECTION:FINAL_SUMMARY:BEGIN -->\nA final summary written by the coordinator.\n<!-- SECTION:FINAL_SUMMARY:END -->\n';
  raw = raw.replace(/(<!-- SECTION:NOTES:BEGIN -->\n)/, `$1another-run: a note from another run\n`);
  fs.writeFileSync(taskPath(p.project, 'DH-1'), raw);
  task(p.project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  const before = ledgerTip(p.remote);
  const out = recordBatch(p, batch);
  assert.equal(out.unchanged, false);
  const edited = rawTask(p);
  assert.notEqual(ledgerTip(p.remote), before);
  assert.ok(edited.includes('another-run: a note from another run'));
  assert.ok(!edited.includes(`${RUN}: a stale note`));
  assert.match(edited, new RegExp(`^${RUN}: the task is unsettled`, 'm'));
  assert.ok(edited.includes('A final summary written by the coordinator.'));
  assert.equal(edited.split(`${RUN}:`).length, 2);

  // The task keeps the final content but loses its note: a repeat writes the note again and nothing else.
  fs.writeFileSync(taskPath(p.project, 'DH-1'), edited.replace(new RegExp(`^${RUN}: .*\\n`, 'm'), ''));
  task(p.project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  const missing = rawTask(p);
  assert.ok(!missing.includes(`${RUN}:`));
  recordBatch(p, batch);
  assert.ok(rawTask(p).includes(`${RUN}: the task is unsettled`));
  assert.equal(taskVersion(parseTask(rawTask(p))), taskVersion(parseTask(missing)));
});

test('a task on another normative version refuses the proposal and nothing is written', () => {
  const p = fixtures.tasks(1);
  const { batch } = built(p);
  task(p.project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  // A concurrent normative edit: a changed Description is a new version.
  let raw = rawTask(p);
  raw = raw.replace('Do DH-1.', 'Do DH-1 differently.');
  fs.writeFileSync(taskPath(p.project, 'DH-1'), raw);
  task(p.project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  const changed = rawTask(p);
  const before = ledgerTip(p.remote);
  const error = recordBatch(p, batch, { fail: true });
  assert.match(error, /DH-1 changed since the run loaded it; proposal refused/);
  assert.equal(ledgerTip(p.remote), before, 'nothing recorded');
  assert.equal(rawTask(p), changed);
});

test('a receipt that disagrees with the recorded one refuses the whole batch; a matching one is left unchanged', () => {
  const p = fixtures.tasks(1);
  const { batch } = built(p);
  recordBatch(p, batch);
  const raw = rawTask(p);
  const tip = ledgerTip(p.remote);

  const conflicting = structuredClone(batch);
  conflicting.receipts.at(-1).findings = [{ id: 'S1', severity: 'should', text: 'a different finding' }];
  assert.match(recordBatch(p, conflicting, { fail: true }),
    new RegExp(`recheck save-synthesis-r2 for run ${RUN} differs in findings; nothing recorded`));
  assert.equal(ledgerTip(p.remote), tip);
  assert.equal(rawTask(p), raw);

  const versionConflict = structuredClone(batch);
  versionConflict.receipts[0].taskVersion = 'e'.repeat(64);
  assert.match(recordBatch(p, versionConflict, { fail: true }),
    new RegExp(`draft draft-r1 for run ${RUN} differs in taskVersion; nothing recorded`));
  assert.equal(ledgerTip(p.remote), tip);

  const actorConflict = structuredClone(batch);
  actorConflict.receipts[4].actor = { ...actorConflict.receipts[4].actor, id: `archon:${RUN}:someone-else` };
  assert.match(recordBatch(p, actorConflict, { fail: true }), new RegExp(`recheck grill-structure-r2 for run ${RUN} differs in actor`));
  assert.equal(ledgerTip(p.remote), tip);

  // A field the receipt does not carry counts as equal: dropping it leaves the recorded receipt alone.
  const dropped = structuredClone(batch);
  delete dropped.receipts[1].round;
  assert.equal(recordBatch(p, dropped).unchanged, true);
  assert.equal(ledgerTip(p.remote), tip);
  assert.equal(rawTask(p), raw);
});

test('a different recorder cannot replay run or verify receipts', () => {
  const p = fixtures.tasks(1);
  const actor = (id) => ({ kind: 'agent', id, host: id.split(':')[0], model: 'unknown', session: RUN });
  const receipts = [
    { type: 'run', task: 'DH-1', node: 'run', run: RUN, role: 'coordinator', head: 'a'.repeat(40), verdict: 'passed', actor: actor('codex:w1') },
    { type: 'verify', task: 'DH-1', node: 'verify', run: RUN, role: 'coordinator', integrated: 'b'.repeat(40), integration: 'main', range: { base: 'a'.repeat(40), head: 'b'.repeat(40) }, reviewedHead: 'a'.repeat(40), checks: [], actor: actor('codex:w1') },
  ];
  recordBatch(p, { receipts }, { as: 'codex:w1' });
  const tip = ledgerTip(p.remote);
  assert.equal(recordBatch(p, { receipts }, { as: 'codex:w1' }).unchanged, true);
  for (const r of receipts) {
    const conflict = { ...r, actor: actor('claude:coord') };
    assert.match(recordBatch(p, { receipts: [conflict] }, { as: 'claude:coord', fail: true }), /differs in actor/);
    assert.equal(ledgerTip(p.remote), tip);
  }
});

test('a conflicting same-key run cannot be mixed with a new review in one batch', () => {
  const p = fixtures.tasks(1);
  const a = { kind: 'agent', id: 'claude:coord', host: 'claude', model: 'unknown', session: RUN };
  const run = { type: 'run', task: 'DH-1', node: 'run', run: RUN, role: 'coordinator', head: 'a'.repeat(40), verdict: 'passed', actor: a };
  recordBatch(p, { receipts: [run] });
  const tip = ledgerTip(p.remote);
  const review = { type: 'review', task: 'DH-1', node: 'review-r1', run: RUN, role: 'reviewer', actor: { ...a, id: `archon:${RUN}:review-r1` }, base: 'c'.repeat(40), head: 'b'.repeat(40), findings: [] };
  for (const changed of [{ head: 'b'.repeat(40) }, { verdict: 'failed' }]) {
    assert.match(recordBatch(p, { receipts: [{ ...run, ...changed }, review] }, { fail: true }), /differs in/);
    assert.equal(ledgerTip(p.remote), tip, 'no review or other partial write');
  }
});

test('verify evidence changes and contradictory duplicate entries refuse atomically', () => {
  const p = fixtures.tasks(1);
  const actor = { kind: 'agent', id: 'claude:coord', host: 'claude', model: 'unknown', session: RUN };
  const verify = { type: 'verify', task: 'DH-1', node: 'host', run: RUN, role: 'coordinator', actor,
    integrated: 'a'.repeat(40), integration: 'main', range: { base: 'b'.repeat(40), head: 'a'.repeat(40) }, reviewedHead: 'c'.repeat(40), checks: [{ name: 'test', exitCode: 0 }] };
  recordBatch(p, { receipts: [verify] });
  const tip = ledgerTip(p.remote);
  for (const changed of [{ integrated: 'd'.repeat(40) }, { range: { ...verify.range, base: 'e'.repeat(40) } }, { checks: [{ name: 'test', exitCode: 1 }] }]) {
    assert.match(recordBatch(p, { receipts: [{ ...verify, ...changed }] }, { fail: true }), /differs in/);
    assert.equal(ledgerTip(p.remote), tip);
  }
  const next = { ...verify, run: 'another-run' };
  assert.match(recordBatch(p, { receipts: [next, { ...next, checks: [] }] }, { fail: true }), /differs in checks/);
  assert.equal(ledgerTip(p.remote), tip, 'a contradictory new batch writes nothing');
});

test('a final synthesis holding only a SIZE blocker still joins the batch as a recheck', () => {
  const p = fixtures.tasks(1);
  const size = { id: 'SIZE', severity: 'blocker', text: 'proposal.md is 21000 characters, over the budget of 20000; tighten or split the task.' };
  const { batch } = built(p, { findings: (n) => (n === 2 ? [size] : []) });
  const recheck = batch.receipts.find((r) => r.node === 'save-synthesis-r2');
  assert.ok(recheck);
  assert.deepEqual(recheck.findings, [size]);
  assert.ok(batch.proposal);
  recordBatch(p, batch);
  const findings = task(p.project, ['findings', 'DH-1', '--json'], { as: 'claude:coord' }).findings;
  assert.ok(findings.some((f) => f.finding === 'SIZE' && f.severity === 'blocker'), JSON.stringify(findings));
});
