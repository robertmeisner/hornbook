// hb task split: a settled groom run's last-round split drafts become real child tasks in one ledger write.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { advance, git, ledgerTip, refine, run, setup, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { parseTask, renderTask, sha256 } from '../components/backlog/lib/format.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { handedOverRoleValue } from '../components/backlog/task.mjs';

const COORD = 'claude:coord';
const PO = 'human:robert';
const hash32 = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 32);

// The gate's split hash, written here independently of the command's helper: names in order, each by raw-byte hash.
const gateSplitHash = (dir, names) => sha256(names.map((f) => `${f}\0${hash32(fs.readFileSync(path.join(dir, f)))}\n`).join('')).slice(0, 32);

let seq = 0;
const runId = () => `0000000${++seq}-1111-2222-3333-444444444444`;

// Gives the refined parent the criteria and description the drafts are built from: placeholders, a tenth draft and
// one criterion that names no child.
function prepareParent(project, id) {
  const file = taskPath(project, id);
  let text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const body = (marker, content) => `<!-- ${marker}:BEGIN -->\n${content}\n<!-- ${marker}:END -->`;
  text = text.replace(/<!-- SECTION:DESCRIPTION:BEGIN -->[\s\S]*?<!-- SECTION:DESCRIPTION:END -->/, body('SECTION:DESCRIPTION', `Builds ${id}.1; the last piece is ${id}.10.`));
  text = text.replace(/<!-- AC:BEGIN -->[\s\S]*?<!-- AC:END -->/, body('AC', [
    `- [ ] #1 ${id}.1 builds`,
    `- [ ] #2 ${id}.2 checks`,
    `- [ ] #3 ${id}.10 ships`,
    '- [ ] #4 the rest is delivered elsewhere',
  ].join('\n')));
  fs.writeFileSync(file, text);
  return task(project, ['save', id, '--json'], { as: COORD });
}

// Writes one settled groom run's artifacts and its .harness/runs.jsonl line. `mutate` changes the artifacts after the
// run record and evidence are written, to prove the command rechecks them.
function writeRun(project, id, { drafts = 2, version, status = 'completed', verdict = 'passed', problems = [], taskId = id, workflow = 'hornbook-groom', mutate, owner, findings = {} } = {}) {
  const run = runId();
  const artifacts = tmp();
  const round = path.join(artifacts, 'rounds', '1');
  const split = path.join(round, 'split');
  fs.mkdirSync(split, { recursive: true });
  const parentRaw = fs.readFileSync(taskPath(project, id), 'utf8');
  const parent = parseTask(parentRaw);
  const roundVersion = version ?? task(project, ['status', id, '--json']).version;
  fs.writeFileSync(path.join(round, 'proposal.md'), parentRaw);
  const texts = Array.from({ length: drafts }, (_, i) => {
    const k = i + 1;
    const meta = { ...parent.meta, id: `${id}.${k}`, title: `Child ${id}.${k}`, status: 'TO DO', dependencies: k === 1 ? [] : [`${id}.${k - 1}`], ...(owner !== undefined && { owner }) };
    return renderTask(meta, parent.sections);
  });
  const names = texts.map((text, i) => `${i + 1}.md`);
  texts.forEach((text, i) => fs.writeFileSync(path.join(split, names[i]), text));
  writeJsonFile(round, 'round.json', { n: 1, version: roundVersion });
  for (const reviewer of ['grill-structure', 'grill-risk']) writeJsonFile(round, `${reviewer}.json`, { node: reviewer, round: 1, version: roundVersion, findings: findings[reviewer] ?? [] });
  writeJsonFile(artifacts, 'task.json', { id: taskId, version: roundVersion });
  writeJsonFile(artifacts, 'run-record.json', {
    run, workflow, status, verdict, problems, artifacts,
    outputs: {
      'check-proposal-r1': `round 1: proposal version ${roundVersion} sha256 ${hash32(fs.readFileSync(path.join(round, 'proposal.md')))}\nround 1: split ${drafts} sha256 ${gateSplitHash(split, names)}`,
      'save-grills-r1': ['grill-structure', 'grill-risk'].map((reviewer) => `${reviewer} round 1 sha256 ${hash32(fs.readFileSync(path.join(round, `${reviewer}.json`)))}`).join('\n'),
    },
    nodes: { 'draft-r1': 'completed', 'grill-structure-r1': 'completed', 'grill-risk-r1': 'completed' },
    bindings: { 'draft-r1': { provider: 'stub', requestedModel: 'stub-draft' }, 'grill-structure-r1': { provider: 'stub', requestedModel: 'stub-grill' }, 'grill-risk-r1': { provider: 'stub', requestedModel: 'stub-grill' } },
    provenance: { provider: 'stub', requestedModel: 'stub' },
  });
  mutate?.(round, artifacts);
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run, workflow, verdict, artifacts, at: '2026-11-11T00:00:00Z' })}\n`);
  return { run, artifacts, version: roundVersion };
}

const receiptOf = (project, rel) => JSON.parse(fs.readFileSync(path.join(project, 'backlog', rel), 'utf8'));

// One refusal with nothing written: the fixture remote's ledger tip stays as it was.
function refuses({ project, remote }, args, pattern) {
  const before = ledgerTip(remote);
  const message = task(project, args, { as: PO, fail: true });
  assert.match(message, pattern);
  assert.equal(ledgerTip(remote), before, 'a refusal writes nothing');
  return message;
}

test('split creates one child per draft in one commit, rewrites every placeholder and transfers the receipts', () => {
  const p = setup(1);
  prepareParent(p.project, 'DH-1');
  const parentVersion = task(p.project, ['status', 'DH-1', '--json']).version;
  const { run: runId } = writeRun(p.project, 'DH-1', { drafts: 10, version: parentVersion });
  const before = ledgerTip(p.remote);

  // --dry-run reports every file and receipt and writes nothing.
  const dry = task(p.project, ['split', 'DH-1', '--run', runId, '--dry-run', '--json'], { as: PO });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.files.filter((f) => f.action === 'add' && f.path.startsWith('tasks/')).length, 10);
  assert.equal(dry.files.filter((f) => f.action === 'add' && f.path.startsWith('versions/')).length, 10);
  assert.equal(dry.receipts.length, 30);
  assert.equal(ledgerTip(p.remote), before, 'a dry run writes nothing');
  assert.equal(task(p.project, ['show', 'DH-2', '--json'], { fail: true }).includes('no task DH-2'), true);

  const out = task(p.project, ['split', 'DH-1', '--run', runId], { as: PO });
  for (const id of Array.from({ length: 10 }, (_, i) => `DH-${i + 2}`)) assert.ok(out.includes(id), out);
  // One ledger write: exactly one commit lands on the ledger branch.
  assert.equal(git(p.project, 'rev-list', '--count', `${before}..${ledgerTip(p.remote)}`), '1');

  // AC#2: the parent's sections and each child's title and dependencies name the real ids, longest placeholder first.
  const show = (id) => task(p.project, ['show', id, '--json']);
  const dh1 = show('DH-1');
  assert.match(dh1.sections.description, /Builds DH-2; the last piece is DH-11\./);
  assert.match(dh1.sections.acceptance.map((c) => c.text).join('\n'), /DH-2 builds/);
  assert.match(dh1.sections.acceptance.map((c) => c.text).join('\n'), /DH-3 checks/);
  assert.match(dh1.sections.acceptance.map((c) => c.text).join('\n'), /DH-11 ships/);
  assert.equal(/\bDH-1\.\d/.test(dh1.raw), false);
  assert.equal(/DH-20/.test(dh1.raw), false, 'DH-1.10 is one replacement, not DH-2 followed by 0');
  const children = [2, 3, 11].map((n) => show(`DH-${n}`));
  children.forEach((child, i) => assert.equal(child.meta.title, `Child DH-${[2, 3, 11][i]}`));
  assert.deepEqual(show('DH-2').meta.dependencies, []);
  assert.deepEqual(show('DH-3').meta.dependencies, ['DH-2']);
  assert.deepEqual(show('DH-11').meta.dependencies, ['DH-10']);
  for (let n = 2; n <= 11; n++) {
    const child = show(`DH-${n}`);
    assert.ok(fs.readFileSync(path.join(p.project, 'backlog', child.file), 'utf8').includes(`parent_task_id: DH-1`));
    assert.equal(/\bDH-1\.\d/.test(child.raw), false, `DH-${n} keeps no placeholder`);
    assert.equal(child.meta.ordinal, n);
  }
  assert.deepEqual(show('DH-1').derived.children.map((c) => c.id), Array.from({ length: 10 }, (_, i) => `DH-${i + 2}`));

  // AC#2: parent-coverage passes for the criteria that named a placeholder and still reports the one that named none.
  const coverage = task(p.project, ['groom', 'DH-1', '--json']).findings.filter((f) => f.rule === 'parent-coverage');
  assert.deepEqual(coverage.map((f) => f.message), ['criterion #4 names no child: the rest is delivered elsewhere']);

  // AC#3: each child holds the round's draft and both grills, bound to its final version.
  for (const id of ['DH-2', 'DH-10']) {
    const version = show(id).version;
    const history = task(p.project, ['history', '--task', id, '--json']).history;
    // DH-2295 AC#3: a split that changes no role writes no role-change.
    assert.deepEqual(history.map((r) => r.type).sort(), ['draft', 'grill', 'grill']);
    assert.equal(history.some((r) => r.type === 'role-change'), false);
    const draft = receiptOf(p.project, history.find((r) => r.type === 'draft').receipt);
    assert.equal(draft.run, runId);
    assert.equal(draft.node, 'draft-r1');
    assert.equal(draft.actor.id, `archon:${runId}:draft-r1`);
    assert.equal(draft.actor.session, `${runId}:draft-r1`);
    assert.equal(draft.role, 'drafter');
    assert.equal(draft.taskVersion, version);
    for (const node of ['grill-structure-r1', 'grill-risk-r1']) {
      const row = history.find((r) => r.type === 'grill' && r.actor.id === `archon:${runId}:${node}`);
      assert.ok(row, node);
      const grill = receiptOf(p.project, row.receipt);
      assert.equal(grill.actor.session, `${runId}:${node}`);
      assert.equal(grill.role, 'reviewer');
      assert.equal(grill.taskVersion, version);
      assert.equal(grill.round, 1);
      assert.deepEqual(grill.findings, []);
    }
    // Only the PO's approval is missing: no draft, grill, recheck or finding reason.
    const ready = task(p.project, ['status', id, '--json']).gates.find((g) => g.into === 'READY');
    assert.equal(task(p.project, ['status', id, '--json']).stage, 'REFINING');
    assert.deepEqual(ready.reasons, ['no PO approval for the current version']);
  }

  // A parent with children refuses a second split.
  refuses(p, ['split', 'DH-1', '--run', runId], /already has children/);
});

// DH-1624: a grill finding whose text cites the draft split/<j>.md goes only to child j; one citing no draft goes to every child.
test('split gives each child only the findings that cite its own draft or no draft', () => {
  const p = setup(1);
  const should = (id, text) => ({ id, severity: 'should', text });
  const findings = {
    'grill-structure': [should('S1', 'rounds/1/split/2.md criterion #2: the check is vague'), should('S2', 'split/1.md plan step 1 names no file')],
    'grill-risk': [should('S3', 'proposal.md Description: the outcome is long'), should('S4', 'the round names no owner for the docs')],
  };
  const { run: id } = writeRun(p.project, 'DH-1', { version: task(p.project, ['status', 'DH-1', '--json']).version, findings });
  task(p.project, ['split', 'DH-1', '--run', id], { as: PO });
  const held = (child) => task(p.project, ['history', '--task', child, '--json']).history.filter((r) => r.type === 'grill')
    .flatMap((r) => receiptOf(p.project, r.receipt).findings.map((f) => f.id)).sort();
  // AC#1: the first child (DH-2) holds no finding citing split/2.md, the second (DH-3) none citing split/1.md.
  assert.deepEqual(held('DH-2'), ['S2', 'S3', 'S4']);
  assert.deepEqual(held('DH-3'), ['S1', 'S3', 'S4']);
  // AC#2: the first child's advice names no sibling's finding and still names the proposal.md one.
  const advice = task(p.project, ['status', 'DH-2', '--json']).advice;
  assert.equal(advice.some((f) => f.text.includes('split/2.md')), false, JSON.stringify(advice));
  assert.ok(advice.some((f) => f.id === 'S3' && f.text.startsWith('proposal.md')), JSON.stringify(advice));
});

// DH-711: split takes no person's words, so an agent's split keeps the parent's owner; a person's may name another.
test('split children keep the parent\'s owner when an agent splits; a person may name another', () => {
  const p = setup(2);
  const version = (id) => task(p.project, ['status', id, '--json']).version;
  const other = writeRun(p.project, 'DH-1', { version: version('DH-1'), owner: 'claude:other' });
  const before = ledgerTip(p.remote);
  assert.match(task(p.project, ['split', 'DH-1', '--run', other.run], { as: COORD, fail: true }), /claude:coord may not change the owner of DH-3 \(human:robert\)/);
  assert.equal(ledgerTip(p.remote), before);
  task(p.project, ['split', 'DH-1', '--run', writeRun(p.project, 'DH-1', { version: version('DH-1') }).run], { as: COORD });
  task(p.project, ['split', 'DH-2', '--run', writeRun(p.project, 'DH-2', { version: version('DH-2'), owner: 'claude:other' }).run], { as: PO });
  assert.deepEqual(['DH-3', 'DH-4', 'DH-5', 'DH-6'].map((id) => task(p.project, ['show', id, '--json']).meta.owner), ['human:robert', 'human:robert', 'claude:other', 'claude:other']);
});

test('split refuses an ineligible run, changed evidence, a moved parent and an unauthorized actor, writing nothing', () => {
  const p = setup(1);
  prepareParent(p.project, 'DH-1');
  const version = task(p.project, ['status', 'DH-1', '--json']).version;

  refuses(p, ['split', 'DH-1', '--run', 'no-such-run'], /cannot find hornbook-groom run no-such-run/);

  const failed = writeRun(p.project, 'DH-1', { version, status: 'failed', verdict: 'blocked' });
  refuses(p, ['split', 'DH-1', '--run', failed.run], /only a completed, passed run/);

  const problems = writeRun(p.project, 'DH-1', { version, problems: ['gate final-gate is failed'] });
  refuses(p, ['split', 'DH-1', '--run', problems.run], /recorded problems: gate final-gate is failed/);

  const other = writeRun(p.project, 'DH-1', { version, taskId: 'DH-999' });
  refuses(p, ['split', 'DH-1', '--run', other.run], /groomed DH-999, not DH-1/);

  const noDrafts = writeRun(p.project, 'DH-1', { version, drafts: 0 });
  refuses(p, ['split', 'DH-1', '--run', noDrafts.run], /holds no split drafts/);

  const moved = writeRun(p.project, 'DH-1', { version: 'a'.repeat(64) });
  refuses(p, ['split', 'DH-1', '--run', moved.run], /last round settled at aaaaaaaaaaaa.*hb run --check/s);

  // Changed evidence: the proposal, one draft and one grill no longer hash to what the run recorded.
  const changedProposal = writeRun(p.project, 'DH-1', { version, mutate: (round) => fs.appendFileSync(path.join(round, 'proposal.md'), '\n') });
  refuses(p, ['split', 'DH-1', '--run', changedProposal.run], /proposal changed since the run recorded it/);
  const changedDraft = writeRun(p.project, 'DH-1', { version, mutate: (round) => fs.appendFileSync(path.join(round, 'split', '2.md'), '\n') });
  refuses(p, ['split', 'DH-1', '--run', changedDraft.run], /split drafts changed since the run recorded them/);
  const changedGrill = writeRun(p.project, 'DH-1', { version, mutate: (round) => fs.appendFileSync(path.join(round, 'grill-risk.json'), ' ') });
  refuses(p, ['split', 'DH-1', '--run', changedGrill.run], /grill-risk evidence changed since the run recorded it/);

  // Authority: the parent's PO, coordinator or a recorded delegate, not anyone else.
  const good = writeRun(p.project, 'DH-1', { version });
  const before = ledgerTip(p.remote);
  assert.match(task(p.project, ['split', 'DH-1', '--run', good.run], { as: 'codex:stranger', fail: true }), /may not split DH-1/);
  assert.equal(ledgerTip(p.remote), before);
  assert.equal(run(p.project, ['show', 'DH-2', '--json']).status !== 0, true);
});


test('split uses authorized new-task defaults after a parent-only handover without extending it or claiming new-role review', () => {
  const p = setup(1);
  const old = 'claude:old', current = 'codex:new';
  refine(p.project, 'DH-1', PO, { po: old, owner: old, coordinator: old });
  const auth = writeJsonFile(tmp(), 'handover.json', { owner: PO, delegate: current, roles: ['po', 'owner', 'coordinator'],
    tasks: ['DH-1'], words: 'Appoint the agent for this parent only.', source: 'fixture owner instruction' });
  task(p.project, ['handover', 'DH-1', '--authorization', auth], { as: current });
  task(p.project, ['role-default', 'po=codex:new', 'owner=codex:new', 'coordinator=codex:new'], { as: PO });
  const parent = task(p.project, ['show', 'DH-1', '--json']);
  assert.deepEqual([parent.meta.po, parent.meta.owner, parent.meta.coordinator], [old, old, old]);
  assert.deepEqual(['po', 'owner', 'coordinator'].map((role) => parent.roles[role].holder), [current, current, current]);
  const evidence = writeRun(p.project, 'DH-1');
  task(p.project, ['split', 'DH-1', '--run', evidence.run], { as: current });
  for (const id of ['DH-2', 'DH-3']) {
    const child = task(p.project, ['show', id, '--json']);
    assert.deepEqual([child.meta.po, child.meta.owner, child.meta.coordinator], [current, current, current]);
    assert.equal(child.meta.implementer, 'pool:agents');
    assert.equal(child.derived.stage, 'REFINING');
    const history = task(p.project, ['history', '--task', id, '--json']).history;
    // DH-2295 AC#2: one role-change joins the reviewed version to the child's own, recorded by the split's actor.
    assert.deepEqual(history.map((r) => r.type).sort(), ['draft', 'grill', 'grill', 'role-change']);
    const reviewed = receiptOf(p.project, history.find((r) => r.type === 'draft').receipt).taskVersion;
    for (const row of history.filter((r) => r.type !== 'role-change')) {
      const receipt = receiptOf(p.project, row.receipt);
      assert.notEqual(receipt.taskVersion, child.version, 'original reviewer never inspected changed role fields');
      assert.equal(receipt.taskVersion, reviewed);
      assert.ok(receipt.actor.id.startsWith('archon:' + evidence.run + ':'));
    }
    const bridge = receiptOf(p.project, history.find((r) => r.type === 'role-change').receipt);
    assert.deepEqual([bridge.from, bridge.to, bridge.actor.id, bridge.attestation], [reviewed, child.version, current, 'roles-only']);
    assert.deepEqual(bridge.roles, { po: current, owner: current, coordinator: current, implementer: 'pool:agents' });
    assert.deepEqual([bridge.ownerInForce, bridge.ownerAfter], [old, current]);
    assert.deepEqual(task(p.project, ['status', id, '--json']).gates.find((g) => g.into === 'READY').reasons, ['no PO approval for the current version']);
  }
});

// DH-2295 (issue #287): only the coordinator moved, so the bridge counts on the parent's coordinator role alone.
test('a child whose coordinator changed in the split is approved READY by its PO with no groom or recheck', () => {
  const p = setup(1);
  const old = 'claude:old', current = 'codex:new';
  refine(p.project, 'DH-1', PO, { coordinator: old });
  const auth = writeJsonFile(tmp(), 'handover.json', { owner: PO, delegate: current, roles: ['coordinator'],
    tasks: ['DH-1'], words: 'Appoint the agent as coordinator of this parent.', source: 'fixture owner instruction' });
  task(p.project, ['handover', 'DH-1', '--authorization', auth], { as: current });
  task(p.project, ['role-default', `coordinator=${current}`], { as: PO });
  task(p.project, ['split', 'DH-1', '--run', writeRun(p.project, 'DH-1').run], { as: current });
  const child = task(p.project, ['show', 'DH-2', '--json']);
  assert.deepEqual([child.meta.po, child.meta.owner, child.meta.coordinator], [PO, PO, current]);
  task(p.project, ['ready', 'DH-2', '--channel', 'fixture approval'], { as: PO });
  assert.equal(task(p.project, ['status', 'DH-2', '--json']).stage, 'READY');
});

test('split refuses atomically when only a frozen parent handover would authorize changed roles', () => {
  const p = setup(1);
  const old = 'claude:old', current = 'codex:new';
  refine(p.project, 'DH-1', PO, { po: old, owner: old, coordinator: old });
  const auth = writeJsonFile(tmp(), 'handover.json', { owner: PO, delegate: current, roles: ['po', 'owner', 'coordinator'],
    tasks: ['DH-1'], words: 'Appoint the agent for this parent only.', source: 'fixture owner instruction' });
  task(p.project, ['handover', 'DH-1', '--authorization', auth], { as: current });
  const evidence = writeRun(p.project, 'DH-1');
  const before = ledgerTip(p.remote);
  const result = run(p.project, ['split', 'DH-1', '--run', evidence.run], { as: current });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /default|authoriz/i);
  assert.equal(ledgerTip(p.remote), before);
  assert.match(task(p.project, ['show', 'DH-2', '--json'], { fail: true }), /no task DH-2/);
});


test('split rejects retired defaults and unrelated draft owners without a partial child write', () => {
  for (const scenario of ['retired default', 'unrelated human draft']) {
    const p = setup(1);
    const old = 'claude:old', current = 'codex:new';
    refine(p.project, 'DH-1', PO, { po: old, owner: old, coordinator: old });
    const auth = writeJsonFile(tmp(), 'handover.json', { owner: PO, delegate: current, roles: ['po', 'owner', 'coordinator'],
      tasks: ['DH-1'], words: 'Appoint the agent for this parent only.', source: 'fixture owner instruction' });
    task(p.project, ['handover', 'DH-1', '--authorization', auth], { as: current });
    const d = scenario === 'retired default' ? old : current;
    task(p.project, ['role-default', 'po=' + d, 'owner=' + d, 'coordinator=' + d], { as: PO });
    const evidence = writeRun(p.project, 'DH-1', scenario === 'unrelated human draft' ? { owner: 'human:someone-else' } : {});
    const before = ledgerTip(p.remote);
    const result = run(p.project, ['split', 'DH-1', '--run', evidence.run], { as: current });
    assert.notEqual(result.status, 0, scenario);
    assert.match(result.stderr, /default|authoriz/i);
    assert.equal(ledgerTip(p.remote), before, scenario);
    assert.match(task(p.project, ['show', 'DH-2', '--json'], { fail: true }), /no task DH-2/);
  }
});

// DH-1609 (issue #177): a handed-over implementer is a handed-over role like the others.
function implementerHandover(implementerDefault, { from = 'codex:old', to = 'claude:new' } = {}) {
  const p = setup(1);
  refine(p.project, 'DH-1', PO, { implementer: from });
  const auth = writeJsonFile(tmp(), 'handover.json', { owner: PO, delegate: to, roles: ['implementer'],
    tasks: ['DH-1'], words: 'Appoint the agent for this parent only.', source: 'fixture owner instruction' });
  task(p.project, ['handover', 'DH-1', '--authorization', auth], { as: to });
  task(p.project, ['role-default', `implementer=${implementerDefault}`], { as: PO });
  assert.equal(task(p.project, ['show', 'DH-1', '--json']).roles.implementer.holder, to);
  return { p, evidence: writeRun(p.project, 'DH-1') };
}

test('split gives a handed-over implementer the new-task default', () => {
  const { p, evidence } = implementerHandover('claude:new');
  task(p.project, ['split', 'DH-1', '--run', evidence.run], { as: COORD });
  for (const id of ['DH-2', 'DH-3']) {
    const child = task(p.project, ['show', id, '--json']);
    assert.equal(child.meta.implementer, 'claude:new', id);
    assert.equal(child.roles.implementer.holder, 'claude:new', id);
  }
});

test('split refuses a handed-over implementer whose new-task default is the parent\'s file value, writing nothing', () => {
  const { p, evidence } = implementerHandover('codex:old');
  const message = refuses(p, ['split', 'DH-1', '--run', evidence.run], /no independently authorized new-task default for implementer; nothing written/);
  assert.match(message, /hb task role-default implementer=/);
  assert.match(task(p.project, ['show', 'DH-2', '--json'], { fail: true }), /no task DH-2/);
});

// DH-1950: one of the pool's own members taking a pool role over does not retire the pool.
test('split gives an agent-pool implementer an agent took over the pool default', () => {
  const { p, evidence } = implementerHandover('pool:agents', { from: 'pool:agents', to: 'claude:new' });
  task(p.project, ['split', 'DH-1', '--run', evidence.run], { as: COORD });
  for (const id of ['DH-2', 'DH-3']) assert.equal(task(p.project, ['show', id, '--json']).meta.implementer, 'pool:agents', id);
});

// hb refuses a person as a handover delegate (lib/handover.mjs), so the ledger cannot hold this takeover; the split's rule is
// checked directly: a pool that does not admit the current holder is no authorized default, and the split refuses.
test('split\'s role rule refuses an agent-pool default for a pool role a person took over', () => {
  const role = { original: 'pool:agents', parentValue: 'pool:agents', draft: 'pool:agents', replacement: 'pool:agents' };
  assert.equal(handedOverRoleValue({ ...role, current: 'human:taker' }), null);
  assert.equal(handedOverRoleValue({ ...role, current: 'claude:new' }), 'pool:agents');
  assert.equal(handedOverRoleValue({ ...role, current: 'human:taker', original: 'pool:any', parentValue: 'pool:any', draft: 'pool:any', replacement: 'pool:any' }), 'pool:any');
  assert.equal(handedOverRoleValue({ original: 'codex:old', parentValue: 'codex:old', draft: 'codex:old', replacement: 'codex:old', current: 'claude:new' }), null);
});

// DH-2162: one damaged runs.jsonl line (NUL bytes, as a cut write leaves) no longer hides the recorded groom run.
test('split skips a damaged run-history line and still finds or misses the named run', () => {
  const p = setup(1);
  prepareParent(p.project, 'DH-1');
  const version = task(p.project, ['status', 'DH-1', '--json']).version;
  fs.appendFileSync(path.join(p.project, '.harness/runs.jsonl'), '\0\0\0\0{"run":\n');
  refuses(p, ['split', 'DH-1', '--run', 'no-such-run'], /cannot find hornbook-groom run no-such-run/);
  const good = writeRun(p.project, 'DH-1', { version });
  const out = task(p.project, ['split', 'DH-1', '--run', good.run], { as: PO });
  assert.ok(out.includes('DH-2') && out.includes('DH-3'), out);
  for (const id of ['DH-2', 'DH-3']) assert.ok(task(p.project, ['show', id, '--json']).raw.includes('parent_task_id: DH-1'), id);
});

// DH-2843: the bridge of a split child counts by its parent's roles, so an edit of the parent can take a finished child back.
test('a finished child is worked out again after its parent changed hands', () => {
  const p = setup(1);
  const { project } = p;
  const delegate = 'claude:po2';
  refine(project, 'DH-1', PO, { coordinator: 'claude:old' });
  const auth = writeJsonFile(tmp(), 'handover.json', { owner: PO, delegate: COORD, roles: ['coordinator'],
    tasks: ['DH-1'], words: 'Appoint the agent as coordinator of this parent.', source: 'fixture owner instruction' });
  task(project, ['handover', 'DH-1', '--authorization', auth], { as: COORD });
  task(project, ['role-default', `coordinator=${COORD}`], { as: PO });
  task(project, ['delegate', 'DH-1', '--role', 'po', '--delegate', delegate, '--channel', 'chat: you may split it'], { as: PO });
  task(project, ['split', 'DH-1', '--run', writeRun(project, 'DH-1').run], { as: delegate });
  task(project, ['ready', 'DH-2', '--channel', 'fixture approval'], { as: PO });
  task(project, ['claim', 'DH-2'], { as: 'codex:w1' });
  advance(project, 'DH-2', 'DONE');

  const read = (args, env = {}) => task(project, [...args, '--json', '--no-fetch', '--now', '2000-01-01T00:00:00.000Z'], { env });
  const screens = (env) => [read(['list', '--all'], env), read(['brief'], env), read(['start', '--as', PO], env)];
  const stage = () => read(['list', '--all']).tasks.find((t) => t.id === 'DH-2').stage;
  screens();
  assert.equal(stage(), 'DONE');

  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, 'po: human:other'));
  task(project, ['save', 'DH-1', '--json'], { as: PO });
  const [list, brief, start] = screens();
  const root = path.join(commonDir(project), 'hb/cache');
  for (const d of fs.readdirSync(root)) fs.rmSync(path.join(root, d, 'brief-ended.json'), { force: true });
  const scratch = screens({ HB_TASK_CACHE: 'read' });
  assert.equal(scratch[0].tasks.find((t) => t.id === 'DH-2').stage, 'REFINING');
  assert.deepEqual(brief, scratch[1], 'brief');
  assert.deepEqual(start, scratch[2], 'start');
  assert.deepEqual(list, scratch[0], 'list');
});
