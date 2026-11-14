// DH-821 (of DH-787): one READY refusal names every empty field with an example, and a groom of a task with no po or owner
// is refused before any Archon step, in the run and in its --preflight form.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preflightReport, preflightRun } from '../src/archon.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { ledgerTip, setup, task, taskPath } from './backlog-helpers.mjs';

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

// A groom's preflight reads the active release and the workflow's steps; none of them starts Archon.
test('a groom of a task with an empty po or owner is refused before any Archon step, in the run and in --preflight', () => {
  const { project, root } = setup(0);
  const id = task(project, ['new', 'No owner', '--po', PO, '--json'], { as: 'claude:coord' }).id;
  writeJson(path.join(project, '.harness/releases/rel/release.json'), { id: 'rel', agents: [], skills: {}, components: {}, tools: {} });
  writeJson(path.join(project, '.harness/active.json'), { release: 'rel' });
  writeFile(path.join(project, '.archon/workflows/harness/harness-groom/harness-groom.yaml'), 'name: harness-groom\nnodes:\n  - id: gather\n    command: echo hi\n');
  const options = { task: id, actor: 'claude:coord' };
  const words = new RegExp(`${id} has no owner yet.*hb task role-default owner=<name>.*write owner: '<name>'.*hb task save ${id}`);
  assert.match(task(project, ['show', id, '--json']).owner ?? '', /^$/);
  assert.throws(() => preflightRun(project, 'harness-groom', '', options), (e) => words.test(e.message) && e.refusal === 'roles-missing');
  const report = preflightReport(project, 'harness-groom', { ...options, env: { ...process.env, HB_HOME: path.join(root, 'home') } });
  assert.equal(report.ok, false);
  assert.match(report.lines.filter((l) => l.startsWith('unmet:')).join('\n'), words);

  // The product owner field is named in the same refusal when it is empty too.
  const file = taskPath(project, id);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, "po: ''"));
  task(project, ['save', id], { as: 'claude:coord' });
  assert.throws(() => preflightRun(project, 'harness-groom', '', options), /has no product owner and no owner yet.*role-default po=<name> owner=<name>/);

  // With both set, the roles check passes and the run goes on to the next check.
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, `po: ${PO}`).replace(/^owner:.*$/m, `owner: ${PO}`));
  task(project, ['save', id], { as: PO });
  assert.doesNotThrow(() => preflightRun(project, 'harness-groom', '', options));
});
