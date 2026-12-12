import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { importCommits, ledgerTip, makeProject, refine, task, taskFile, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

test('status proposes the fast lane only when the task meets every sign', async (t) => {
  const { project, remote } = makeProject();
  const id = 'DH-1', coordinator = 'claude:coord';
  const status = () => task(project, ['status', id, '--json']);
  const setLane = (enabled) => task(project, ['set', 'fastLane', JSON.stringify({ enabled, maxFiles: 1, maxSupportFiles: 1 })], { as: 'human:robert' });
  task(project, ['init', '--prefix', 'DH'], { as: coordinator });
  const [file, card] = taskFile(id, { title: 'Task 1' });
  const original = card.replace('status: REFINING', 'status: IDEA');
  const save = (text) => importCommits(remote, 'refs/heads/hb/backlog', [{ files: { [file]: text } }]);
  save(original);
  const proposal = {
    eligible: true, reasons: [], auto: false,
    command: `hb task fast-lane ${id} --attest observable --as ${coordinator}`,
  };
  setLane(true);
  const before = ledgerTip(remote);
  const idea = status();
  assert.equal(idea.stage, 'IDEA');
  assert.deepEqual(idea.fastLaneProposal, proposal);
  assert.equal(ledgerTip(remote), before);
  await t.test('a split parent awaiting children gets no proposal', () => {
    save(original.replace('labels: []', 'labels: []\nexpected_children: [DH-3]'));
    const parent = status();
    assert.deepEqual(parent.children, []);
    assert.equal(parent.fastLaneProposal, null);
  });
  await t.test('the confirmation command quotes a coordinator with shell metacharacters', () => {
    save(original.replace('coordinator: claude:coord', 'coordinator: claude:coord(qa)'));
    assert.equal(status().fastLaneProposal.command, "hb task fast-lane DH-1 --attest observable --as 'claude:coord(qa)'");
  });
  save(original);
  setLane(false);
  assert.equal(status().fastLaneProposal, null);
  setLane(true);

  const ineligible = (reason) => {
    const { fastLaneProposal } = status();
    assert.equal(fastLaneProposal.eligible, false);
    assert.equal(fastLaneProposal.command, undefined);
    assert.equal(fastLaneProposal.reasons.length, 1);
    assert.match(fastLaneProposal.reasons[0], reason);
  };
  await t.test('an absolute checkout path to harness state is ineligible', () => {
    save(original.replace('src/dh-1', path.join(project, '.hornbook', 'bin', 'task.mjs')));
    ineligible(/harness-managed/);
  });
  await t.test('a support folder counts once against the support cap', () => {
    for (const folder of ['docs/', 'docs']) {
      save(original.replace('src/dh-1', `src/widget.mjs\n  - ${folder}`));
      assert.deepEqual(status().fastLaneProposal, proposal, folder);
    }
  });
  await t.test('an explicit source folder does not match support filename rules', () => {
    save(original.replace('src/dh-1', 'src/widget.mjs\n  - src/CHANGELOG-parser/'));
    ineligible(/source cap/);
    save(original.replace('src/dh-1', 'src/widget.mjs\n  - src/CHANGELOG-parser'));
    assert.deepEqual(status().fastLaneProposal, proposal);
  });
  for (const [text, reason] of [
    [original.replace('#1 It works', '#1 One\n- [ ] #2 Two\n- [ ] #3 Three\n- [ ] #4 Four'), /one to three/],
    [original.replace('#1 It works', '#2 It works'), /numbered consecutively/],
    [original.replace('src/dh-1', 'src/AuthToken/util.mjs'), /AuthToken/],
    [original.replace('src/dh-1', '.hornbook/bin/task.mjs'), /harness-managed/],
    [original.replace('src/dh-1', '.archon'), /harness-managed/],
    [original.replace('src/dh-1', 'hornbook.lock.json/'), /harness-managed/],
    [original.replace('src/dh-1', 'src/one\n  - src/two'), /source cap/],
    [original.replace('src/dh-1', 'docs/one\n  - docs/two'), /support cap/],
    [original.replace('environment: local', 'environment: ""'), /environment/],
    [original + '\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] material: Which behavior?\n<!-- SECTION:HB_QUESTIONS:END -->\n', /material question/],
  ]) {
    save(text);
    ineligible(reason);
  }
  save(card);

  const state = path.join(project, '.harness');
  const release = path.join(state, 'releases', 'graded-1.0.0');
  const shared = path.join(release, 'archon/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true });
  writeJsonFile(state, 'active.json', { release: 'graded-1.0.0' });
  writeJsonFile(release, 'release.json', { checks: 'none' });
  writeJsonFile(shared, 'checks-declaration.json', { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  ineligible(/checks: none/);
  writeJsonFile(release, 'release.json', { checks: [] });

  const selections = () => task(project, ['history', id, '--json']).history.filter((r) => r.type === 'fast-lane');
  await t.test('choosing the lane for a task naming a harness-managed file is refused with that file', () => {
    for (const file of ['hornbook.lock.json', '.archon/workflows/hornbook/task.yaml']) {
      save(card.replace('src/dh-1', file));
      const tip = ledgerTip(remote), before = selections().length;
      const err = task(project, ['fast-lane', id, '--attest', 'observable'], { as: coordinator, fail: true });
      assert.ok(err.includes(`planned path is harness-managed: ${file}`), err);
      assert.equal(ledgerTip(remote), tip);
      assert.equal(selections().length, before);
    }
  });
  await t.test('a cap or a sensitive name still leaves the lane to the coordinator', () => {
    for (const text of [card.replace('src/dh-1', 'src/one\n  - src/two'), card.replace('src/dh-1', 'src/AuthToken/util.mjs')]) {
      save(text);
      const before = selections().length;
      task(project, ['fast-lane', id, '--attest', 'observable'], { as: coordinator });
      assert.equal(selections().length, before + 1);
    }
  });
  save(card);

  task(project, ['fast-lane', id, '--attest', 'observable'], { as: coordinator });
  const selected = status();
  assert.equal(selected.fastLaneProposal, null);
  assert.deepEqual(selected.gates.find((g) => g.into === 'READY').reasons, ['no PO approval for the current version']);
  task(project, ['fast-lane', id, '--full'], { as: coordinator });
  assert.equal(status().fastLaneProposal, null);

  save(card.replace('Do DH-1.', 'Fix DH-1.'));
  const changed = status();
  assert.equal(changed.stage, 'REFINING');
  assert.deepEqual(changed.fastLaneProposal, proposal);
  const run = 'groom-run', node = 'draft-r1';
  const draft = {
    task: id, type: 'draft', run, node, role: 'drafter', taskVersion: changed.version,
    actor: { id: `archon:${run}:${node}`, kind: 'workflow-node', host: 'codex', model: 'test', session: run },
  };
  task(project, ['record-batch', '--file', writeJsonFile(tmp(), 'groom.json', { receipts: [draft] })], { as: coordinator });
  assert.equal(status().fastLaneProposal, null);
  save(card.replace('Do DH-1.', 'Change DH-1.'));
  assert.equal(status().fastLaneProposal, null);

  task(project, ['new', 'Task 2'], { as: coordinator });
  refine(project, 'DH-2', coordinator);
  const edited = task(project, ['status', 'DH-2', '--json']);
  assert.equal(edited.stage, 'REFINING');
  assert.deepEqual(task(project, ['history', 'DH-2', '--json']).history.map((r) => r.type), ['draft']);
  assert.deepEqual(edited.fastLaneProposal, {
    ...proposal,
    command: `hb task fast-lane DH-2 --attest observable --as ${coordinator}`,
  });
  await t.test('a current PO decline still blocks READY after an eligible proposal is confirmed', () => {
    task(project, ['ready', 'DH-2', '--decline', '--channel', 'fixture PO declined this version'], { as: 'human:robert' });
    assert.deepEqual(task(project, ['status', 'DH-2', '--json']).fastLaneProposal, edited.fastLaneProposal);
    task(project, ['fast-lane', 'DH-2', '--attest', 'observable'], { as: coordinator });
    const declined = task(project, ['status', 'DH-2', '--json']);
    assert.equal(declined.fastLaneProposal, null);
    assert.deepEqual(declined.gates.find((g) => g.into === 'READY').reasons, ['the PO declined this version']);
    const cardPath = taskPath(project, 'DH-2');
    fs.writeFileSync(cardPath, fs.readFileSync(cardPath, 'utf8').replace('Do DH-2.', 'Revise DH-2 after the decline.'));
    task(project, ['save', 'DH-2'], { as: coordinator });
    assert.deepEqual(task(project, ['status', 'DH-2', '--json']).fastLaneProposal, edited.fastLaneProposal);
  });
  task(project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(tmp(), 'grill.json', { findings: [] })], { as: 'claude:reviewer' });
  const reviewed = task(project, ['status', 'DH-2', '--json']);
  assert.equal(reviewed.fastLaneProposal, null);
  refine(project, 'DH-2', coordinator, { description: 'Change DH-2.' });
  const revised = task(project, ['status', 'DH-2', '--json']);
  assert.notEqual(revised.version, reviewed.version);
  assert.equal(revised.fastLaneProposal, null);

  await t.test('a PO-requested regrill takes precedence over proposing the fast lane', () => {
    const id = 'DH-3', po = 'human:robert';
    task(project, ['new', 'Task 3'], { as: coordinator });
    refine(project, id, coordinator);
    task(project, ['fast-lane', id, '--attest', 'observable'], { as: coordinator });
    task(project, ['ready', id, '--channel', 'fixture PO approved'], { as: po });
    task(project, ['scope-change', id, '--reason', 'fixture PO requests review of revised scope', '--regrill', '--channel', 'fixture PO requested a regrill'], { as: po });
    const cardPath = taskPath(project, id);
    fs.writeFileSync(cardPath, fs.readFileSync(cardPath, 'utf8').replace('Do DH-3.', 'Revise DH-3 after the PO requests a regrill.'));
    task(project, ['save', id], { as: coordinator });
    const revised = task(project, ['status', id, '--json']);
    assert.equal(revised.stage, 'REFINING');
    assert.ok(revised.regrill);
    assert.equal(revised.fastLaneProposal, null);
  });
});
