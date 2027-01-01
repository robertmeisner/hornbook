// READY names every empty mandatory field; groom requires a PO while its owner can be named before acceptance.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { git, ledgerTip, refine, setup, task, taskPath, writeJsonFile } from './backlog-helpers.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const PO = 'human:robert';
const CH = ['--channel', 'chat: "Publish READY"'];

test('hb task ready on a task missing several fields refuses once, with a line and an example for each, and writes nothing', () => {
  const { project, remote } = setup(0);
  const id = task(project, ['new', 'Bare', '--po', PO, '--json'], { as: 'claude:coord' }).id;
  const tip = ledgerTip(remote);
  const text = task(project, ['ready', id, ...CH], { as: PO, fail: true });
  assert.match(text, new RegExp(`^task: ${id} is not READY:\\n`));
  const lines = text.split('\n').filter((l) => l.startsWith('  - '));
  for (const name of ['section Description', 'section Scope', 'section Excluded', 'section Acceptance Criteria', 'section Definition of Done', 'section Implementation Plan',
    'field coordinator', 'field implementer', 'field environment', 'field permissions', 'field paths']) {
    assert.ok(lines.some((l) => l.startsWith(`  - ${name} is empty; write e.g. `)), `${name} missing from:\n${text}`);
  }
  assert.ok(lines.some((l) => l === '  - no grill receipt'), 'a reason with no example stays as it was');
  assert.ok(!lines.some((l) => l.includes('field po')), 'the filled po is not listed');
  assert.match(text, new RegExp(`hb task save ${id} --as <actor>`));
  assert.equal(ledgerTip(remote), tip);
});

test('hb task ready on a task never refined names hb deliver and its coordinator; declared admission and a groom hold keep the list', () => {
  const { project, remote } = setup(0);
  const coordinator = 'claude:coord';
  task(project, ['role-default', `coordinator=${coordinator}`, `po=${coordinator}`, 'implementer=pool:agents'], { as: coordinator });
  const id = task(project, ['new', 'Bare', '--json'], { as: coordinator }).id;
  const ready = () => task(project, ['ready', id, ...CH], { as: coordinator, fail: true });
  const tip = ledgerTip(remote);
  const text = ready();
  assert.ok(text.includes(`${id} is not READY: it was never refined`) && text.includes(`Its coordinator (${coordinator}) runs hb deliver ${id} --as ${coordinator} `) && text.includes(`hb task status ${id} `), text);
  assert.doesNotMatch(text, /is empty|hb task save/);
  assert.equal(ledgerTip(remote), tip);
  assert.match(task(project, ['status', id]), /field paths is empty/, 'the status still lists what is missing');
  const listed = () => assert.match(ready(), new RegExp(`${id} is not READY:\\n[^]*  - field paths is empty; write e\\.g\\. [^]*  - no grill receipt`));
  // hb deliver would stop at once for a held task and ask for a typed decision under declared admission.
  task(project, ['groom-hold', id, '--reason', 'waits'], { as: coordinator });
  listed();
  task(project, ['groom-hold', id, '--clear', '--reason', 'goes on'], { as: coordinator });
  assert.match(ready(), /never refined/);
  // Nor does it groom a task whose dependency has not landed.
  const other = task(project, ['new', 'First', '--json'], { as: coordinator }).id, file = taskPath(project, id), text0 = fs.readFileSync(file, 'utf8');
  const save = (text) => { fs.writeFileSync(file, text); task(project, ['save', id], { as: coordinator }); };
  save(text0.replace(/^dependencies:.*$/m, `dependencies: [${other}]`));
  listed();
  save(text0);
  assert.match(ready(), /never refined/);
  task(project, ['set', 'admission', 'declared', '--channel', 'chat: "require a declaration"'], { as: PO });
  listed();
});

// These preflights read a real task ledger but start no Archon or model step.
function groomProject() {
  const p = setup(0);
  writeJson(path.join(p.project, '.harness/releases/rel/release.json'), { id: 'rel', agents: [], skills: {}, components: {}, tools: {} });
  sealRelease(path.join(p.project, '.harness/releases/rel'));
  writeJson(path.join(p.project, '.harness/active.json'), { release: 'rel' });
  saveSetup(p.project);
  writeFile(path.join(p.project, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), 'name: hornbook-groom\nnodes:\n  - id: gather\n    bash: echo hi\n');
  return p;
}
const groom = (project, id) => preflightRun(project, 'hornbook-groom', '', { task: id, actor: 'claude:coord' });

test('groom preflight requires PO, with or without an owner, and permits an unnamed owner', () => {
  const { project, root } = groomProject();
  const id = task(project, ['new', 'Role combinations', '--po', PO, '--json'], { as: 'claude:coord' }).id;
  const file = taskPath(project, id);
  for (const [po, owner] of [[PO, ''], ['', PO], ['', ''], [PO, PO]]) {
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, "po: '" + po + "'").replace(/^owner:.*$/m, "owner: '" + owner + "'"));
    task(project, ['save', id], { as: PO });
    if (po) {
      assert.doesNotThrow(() => groom(project, id), 'owner ' + (owner || 'unnamed') + ' does not block grooming');
    } else {
      assert.throws(() => groom(project, id), (e) => e.refusal === 'roles-missing' && e.message.includes('has no product owner yet'));
      const report = preflightReport(project, 'hornbook-groom', { task: id, actor: 'claude:coord', env: { ...process.env, HB_HOME: path.join(root, 'home') } });
      assert.equal(report.ok, false);
      const advice = report.lines.filter((l) => l.startsWith('unmet:')).join('\n');
      assert.ok(advice.includes('hb task save ' + id + ' --as <the product owner>'), advice);
      assert.match(advice, /product owner is a person.*as themselves/);
      assert.doesNotMatch(advice, /hb task role-default|has no owner/);
    }
  }
});

const next = 'codex:next';
function handedOver(project, root, po) {
  const { id } = task(project, ['new', 'Appointed roles', '--json'], { as: 'claude:coord' });
  refine(project, id, PO, { po, coordinator: "''", implementer: "''" });
  const auth = writeJsonFile(root, 'authorization.json', {
    owner: PO, delegate: next, roles: ['po', 'owner', 'coordinator', 'implementer'], tasks: [id],
    words: 'Appoint codex:next to all four roles for ' + id, source: 'fixture owner instruction',
  });
  task(project, ['handover', id, '--authorization', auth], { as: next });
  return id;
}

test('manual groom launches for a counted PO handover with a named or blank original PO', () => {
  const { project, root } = groomProject();
  for (const po of [PO, "''"]) {
    const id = handedOver(project, root, po);
    assert.equal(preflightRun(project, 'hornbook-groom', '', { task: id, actor: next }).message, id + '\nRun input: none');
  }
});

test('the new PO approves the reviewed version with the required roles supplied by handover', () => {
  const { project, root } = groomProject();
  const id = handedOver(project, root, "''");
  const { meta, version } = task(project, ['show', id, '--json']);
  assert.equal(meta.implementer, '');
  task(project, ['record', id, 'grill', '--file', writeJsonFile(root, 'review.json', { findings: [] })], { as: 'claude:reviewer' });
  task(project, ['ready', id, '--expect-version', version, ...CH], { as: next, cli: true });
  const status = task(project, ['status', id, '--json']);
  assert.equal(status.version, version);
  assert.equal(status.stage, 'READY');
});

test('the assigned agent PO repairs only this task and cannot invent owner authority', () => {
  const { project, remote } = groomProject();
  const actor = 'claude:coord';
  task(project, ['role-default', 'coordinator=' + actor, 'po=' + actor, 'implementer=pool:agents'], { as: actor });
  const id = task(project, ['new', 'PO recovery', '--json'], { as: actor }).id;
  const file = taskPath(project, id);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, "po: ''"));
  task(project, ['save', id], { as: actor });
  const defaults = git(remote, 'show', 'hb/backlog:config.yml');
  assert.throws(() => groom(project, id), (e) => e.message.includes('hb task save ' + id + ' --as <the product owner>'));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, 'po: ' + actor));
  task(project, ['save', id], { as: actor });
  assert.equal(git(remote, 'show', 'hb/backlog:config.yml'), defaults);
  assert.equal(task(project, ['show', id, '--json']).meta.owner, '');
  assert.doesNotThrow(() => groom(project, id));

  const tip = ledgerTip(remote);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, 'owner: ' + actor));
  assert.match(task(project, ['save', id], { as: actor, fail: true }), /may not make .* the owner/);
  assert.equal(ledgerTip(remote), tip);
});

test('groom preserves an owner default and a recorded owner handover without rewriting the task roles', () => {
  const { project, root } = groomProject();
  task(project, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], { as: 'claude:coord' });
  task(project, ['role-default', 'owner=human:ann', '--channel', 'fixture: Ann accepts the work'], { as: 'claude:coord' });
  const id = task(project, ['new', 'Effective owner', '--po', 'claude:coord', '--json'], { as: 'claude:coord' }).id;
  const file = taskPath(project, id);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, "owner: ''"));
  task(project, ['save', id], { as: 'claude:coord' });
  const before = task(project, ['show', id, '--json']);
  assert.equal(before.owner, 'human:ann');
  assert.doesNotThrow(() => groom(project, id));
  const auth = writeJsonFile(root, 'authorization.json', {
    owner: 'human:ann', delegate: 'codex:next', roles: ['owner'], tasks: [id],
    words: 'Appoint codex:next as owner of this fixture task.', source: 'fixture owner instruction',
  });
  task(project, ['handover', id, '--authorization', auth, '--json'], { as: 'codex:next' });
  const after = task(project, ['show', id, '--json']);
  assert.equal(after.roles.owner.holder, 'codex:next');
  assert.equal(after.raw, before.raw);
  assert.doesNotThrow(() => groom(project, id));
});
