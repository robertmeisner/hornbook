// READY names every empty mandatory field; groom requires a PO while its owner can be named before acceptance.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preflightReport, preflightRun } from '../src/archon.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { git, ledgerTip, setup, task, taskPath, writeJsonFile } from './backlog-helpers.mjs';
import { guideText } from './guide-text.mjs';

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

// These preflights read a real task ledger but start no Archon or model step.
function groomProject() {
  const p = setup(0);
  writeJson(path.join(p.project, '.harness/releases/rel/release.json'), { id: 'rel', agents: [], skills: {}, components: {}, tools: {} });
  writeJson(path.join(p.project, '.harness/active.json'), { release: 'rel' });
  writeFile(path.join(p.project, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), 'name: hornbook-groom\nnodes:\n  - id: gather\n    command: echo hi\n');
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

for (const [file, prefix] of [['docs/guide.md', '- Refining a task,'], ['docs/workflows.md', '`load` ']]) {
  test(file + ' keeps grooming role recovery PO-required and owner-optional', () => {
    const entry = (file === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(import.meta.dirname, '..', file), 'utf8')).split('\n').find((line) => line.startsWith(prefix));
    assert.match(entry, /requires a product owner/);
    assert.match(entry, /unnamed owner does not block grooming/);
    assert.ok(entry.includes('hb task save <id> --as <the product owner>'), entry);
  });
}
