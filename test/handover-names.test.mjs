// DH-2767: after a handover the refusals, the gate reasons and the start screen name whoever holds the role in force.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { preflightRun } from '../src/run-preflight.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { launchIntegrate, leadsText } from '../src/integrate.mjs';
import { fixtures, git, importCommits, receiptFile, refine, run, sharedSnapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here write the ledger on the remote outside the project and read it at once, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const old = 'claude:coord', next = 'codex:new', third = 'codex:third';
const allRoles = ['po', 'owner', 'coordinator', 'implementer'];

// Two READY tasks whose four roles claude:coord holds by their fields, and DH-3 with an empty PO field.
const prepared = () => sharedSnapshot('handover names', () => {
  const p = fixtures.tasks(3);
  for (const id of ['DH-1', 'DH-2']) {
    refine(p.project, id, 'human:robert', Object.fromEntries(allRoles.map((role) => [role, old])));
    task(p.project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'grill.json', { findings: [] })], { as: 'codex:reviewer' });
    task(p.project, ['ready', id, '--channel', 'approved'], { as: old });
  }
  refine(p.project, 'DH-3', 'human:robert', { po: "''" });
  return p;
}, [import.meta.filename]);

let message = 0;
function handover(project, ids, delegate, roles = allRoles) {
  const authorization = { owner: 'human:robert', delegate, roles, tasks: ids, words: `Appoint ${delegate} to ${roles.join(', ')} for ${ids.join(', ')}.`, source: `owner chat message ${++message}` };
  task(project, ['handover', ...ids, '--authorization', writeJsonFile(tmp(), 'authorization.json', authorization), '--json'], { as: delegate });
}
const refused = (project, args, as) => task(project, args, { as, fail: true });
const show = (project, id = 'DH-1') => task(project, ['show', id, '--json']);
const reasons = (project, into) => task(project, ['status', 'DH-1', '--json']).gates.find((g) => g.into === into).reasons;
// A receipt that reaches the ledger from elsewhere, so no command judged it first.
let count = 0;
const insert = (p, type, actor, fields) => importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries([receiptFile('DH-1', type, actor, ++count, fields)]) }]);
const approval = (p, actor) => insert(p, 'po-decision', actor, { outcome: 'approve', taskVersion: show(p.project).version, channel: 'an approval' });
const thrown = (fn) => { try { fn(); } catch (e) { return e.message; } throw new Error('expected a refusal'); };

test('after a handover every refusal names the present holder', () => {
  const { project } = prepared();
  assert.match(refused(project, ['scope-change', 'DH-3', '--reason', 'wider'], old), /the PO field is empty/, 'nobody holds the role yet');
  handover(project, ['DH-1', 'DH-2', 'DH-3'], next);
  const file = path.join(tmp(), 'log.txt');
  fs.writeFileSync(file, 'a log\n');
  const po = `the PO (${next})`, coordinator = `the coordinator (${next})`;
  for (const [args, ...holders] of [
    [['close', 'DH-1', '--kind', 'obsolete', '--reason', 'not needed'], po],
    [['ready', 'DH-1', '--channel', 'chat: go'], po],
    [['paths', 'DH-1', 'src/other'], coordinator, po],
    [['scope-change', 'DH-1', '--reason', 'wider'], po],
    [['split', 'DH-1', '--run', '2f974b2d-1111-4222-8333-444455556666'], po, coordinator],
    [['goal-fit', 'DH-1', 'yes', 'G1'], `its coordinator (${next})`],
    [['answer', 'DH-1', '--question', '1', '--decision', 'yes'], `its PO (${next})`, `owner (${next})`, `coordinator (${next})`],
    [['lesson', 'The answer.', '--task', 'DH-1', '--answers', 'receipts/DH-1/x.json#F1'], po],
    [['evidence', 'DH-1', '--file', file], coordinator, po, `the owner (${next})`],
    [['start-hold', 'DH-1', '--reason', 'wait'], coordinator, po],
    [['still-waits', 'DH-1', '--reason', 'wait'], coordinator, po],
    [['land-yes', `DH-1@${'a'.repeat(40)}`], `its coordinator (${next})`],
    [['landed', 'DH-1', '--on', 'main', '--commit', git(project, 'rev-parse', 'origin/main'), '--channel', 'chat: landed'], `its coordinator (${next})`, `its PO (${next})`],
  ]) {
    const text = refused(project, args, old);
    for (const holder of holders) assert.ok(text.includes(holder), `${args[0]} names ${holder}: ${text}`);
    assert.ok(!text.includes(`(${old})`), `${args[0]} names the former holder: ${text}`);
  }
  // The person whose words are recorded is not the PO: the limit names who is.
  assert.match(refused(project, ['ready', 'DH-1', '--person', 'human:ann', '--words', 'go', '--source', 'chat'], next), /limit \(b\): human:ann may not decide DH-1; the decision needs the PO \(codex:new\)/);
  // The field stays empty; the handover alone gave somebody the role.
  assert.match(refused(project, ['scope-change', 'DH-3', '--reason', 'wider'], old), /only the PO \(codex:new\)/);
  assert.match(refused(project, ['close', 'DH-3', '--kind', 'obsolete', '--reason', 'not needed'], old), /only the PO \(codex:new\)/);
  assert.match(refused(project, ['ready', 'DH-3', '--channel', 'chat: go'], old), /only the PO \(codex:new\)/);
  // The latest handover counts, also when it gives the role back.
  const close = (as) => refused(project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'not needed'], as);
  handover(project, ['DH-1'], third, ['po']);
  assert.match(close(next), /only the PO \(codex:third\)/);
  handover(project, ['DH-1'], old, ['po']);
  assert.match(close(next), /only the PO \(claude:coord\)/);
});

// DH-2848: the size word is judged by the roles in force, so its refusal names them too.
test('after a handover the refusal of a changed task size names the present holders', () => {
  const { project } = prepared();
  handover(project, ['DH-1'], next);
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^id: DH-1$/m, 'id: DH-1\ntaskSize: large'));
  const text = refused(project, ['save', 'DH-1'], old);
  assert.match(text, /claude:coord may not change taskSize of DH-1; only the coordinator \(codex:new\), the PO \(codex:new\) or a delegate/);
  task(project, ['save', 'DH-1'], { as: next });
  assert.equal(show(project).meta.taskSize, 'large');
  assert.equal(show(project).meta.po, old);
});

test('after a handover the refusals of integrating and of grooming a claimed task name the present holders', () => {
  const { project } = prepared();
  task(project, ['claim', 'DH-1'], { as: old });
  handover(project, ['DH-1'], next);
  const now = /coordinator \(codex:new\) or PO \(codex:new\)/;
  assert.match(thrown(() => launchIntegrate(project, { task: 'DH-1', actor: old, preflight: true, listRuns: () => ({ runs: [] }) })), now);
  assert.match(thrown(() => preflightRun(project, 'hornbook-groom', '', { task: 'DH-1', actor: old, claimed: true })), now);
  // Recording the result of such a groom checks who admitted it again.
  const { version, raw } = show(project);
  const batch = { message: 'Record hornbook-groom run', receipts: [], snapshots: [], proposal: { task: 'DH-1', expectVersion: version, content: raw.replace('The change.', 'The larger change.'), run: '2f974b2d-1111-4222-8333-444455556666', claimedBy: old } };
  assert.match(refused(project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', batch)], next), now);
  batch.proposal.claimedBy = next;
  task(project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', batch)], { as: next });
  assert.match(show(project).raw, /The larger change\./);
  assert.equal(show(project).meta.implementer, old);
  const current = show(project);
  batch.proposal.expectVersion = current.version;
  batch.proposal.content = current.raw.replace(/^implementer:.*$/m, 'implementer: ' + next);
  assert.match(refused(project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', batch)], next), /implementer/);
  // An older release's script gives no roles: the task's fields are named, as before.
  assert.equal(leadsText({ meta: { coordinator: old } }), 'coordinator (claude:coord) or PO (none)');
});

test('a gate names who held the role when the decision was made', () => {
  const late = prepared();
  handover(late.project, ['DH-1'], next);
  approval(late, old);
  assert.deepEqual(reasons(late.project, 'READY'), ['claude:coord is not the PO (codex:new) or a delegate']);

  const claimed = prepared();
  handover(claimed.project, ['DH-1'], next);
  insert(claimed, 'claim', old, { taskVersion: show(claimed.project).version, branch: 'hb/task/DH-1', baseline: git(claimed.project, 'rev-parse', 'HEAD') });
  assert.deepEqual(reasons(claimed.project, 'IMPLEMENTING'), ['claude:coord does not match implementer codex:new']);

  // Judged by the holder of its own time, before and after the handover that followed it.
  const early = prepared();
  approval(early, next);
  const then = ['codex:new is not the PO (claude:coord) or a delegate'];
  assert.deepEqual(reasons(early.project, 'READY'), then);
  handover(early.project, ['DH-1'], next);
  assert.deepEqual(reasons(early.project, 'READY'), then);
});

test('after a handover the start screen and the brief know the new holder', () => {
  const { project } = prepared();
  const skill = path.join(project, '.claude/skills/hb-delivery/skills/hb-implementer');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: hb-implementer\n---\n');
  task(project, ['role-default', ...allRoles.map((role) => `${role}=${old}`), '--channel', 'chat: the roles of new tasks'], { as: 'human:robert' });
  const start = (as) => task(project, ['start', '--json'], { as });
  assert.ok(start(third).unsettled);
  handover(project, ['DH-1', 'DH-2'], third, ['implementer']);
  const builder = start(third);
  assert.equal(builder.unsettled, undefined);
  assert.ok(builder.required.includes('hb-implementer'), builder.required.join(', '));

  handover(project, ['DH-1', 'DH-2'], next, ['po', 'owner', 'coordinator']);
  const res = spawnSync(process.execPath, [HB, 'start', '--as', next, '--project', project], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stdout, /your role here is not settled/);
  assert.match(res.stdout, /you: codex:new: coordinator of 2 open task\(s\)/);
  const text = briefText(brief(project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: next }));
  assert.doesNotMatch(text, /your role here is not settled/);
  assert.match(text, /codex:new: you are the coordinator of this project/);

  assert.match(run(project, ['start'], { as: 'claude:newcomer' }).stdout, /claude:newcomer: your role here is not settled/);

  // None of the builder's tasks can be claimed: DH-3 is not READY. Both still name the role and ask for none.
  const fourth = 'codex:fourth';
  handover(project, ['DH-3'], fourth, ['implementer']);
  const waiting = run(project, ['start'], { as: fourth }).stdout;
  assert.match(waiting, /\nyou: codex:fourth: implementer by handover of 1 open task\(s\)\n/);
  assert.match(waiting, /load \(required for your role\): hb-guide, hb-implementer;/);
  const you = briefText(brief(project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: fourth }));
  assert.match(you, /codex:fourth: you are the implementer of 1 open task\(s\) by handover, none ready for you to claim now; load \(required for your role\): hb-guide, hb-implementer\n/);
  for (const text of [waiting, you]) assert.doesNotMatch(text, /not settled|you hold no|ask the person you work for/);
  // The role handed on is no longer theirs.
  handover(project, ['DH-3'], third, ['implementer']);
  assert.match(run(project, ['start'], { as: fourth }).stdout, /codex:fourth: your role here is not settled/);
});

test('an empty coordinator field still takes a goal-fit line and a repair link from any writer after a handover', () => {
  const { project } = fixtures.at('ACCEPTANCE');
  task(project, ['new', 'Repair'], { as: old });
  refine(project, 'DH-2', 'human:robert', { coordinator: "''" });
  handover(project, ['DH-2'], next, ['coordinator']);
  assert.equal(show(project, 'DH-2').roles.coordinator.holder, next);
  task(project, ['goal-fit', 'DH-2', 'yes', 'G1'], { as: 'claude:someone' });
  task(project, ['fixes', 'DH-2', 'DH-1', 'the menu overlaps'], { as: 'claude:someone' });
  assert.equal(task(project, ['list', '--json']).tasks.find((t) => t.id === 'DH-2').goalFit, true);
  assert.deepEqual(task(project, ['status', 'DH-2', '--json']).ignored, []);
});
