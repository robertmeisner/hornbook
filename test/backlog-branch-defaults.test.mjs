import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTask } from '../components/backlog/lib/format.mjs';
import { fixtures, git, ledgerTip, run, task, taskPath } from './backlog-helpers.mjs';

const actor = { as: 'human:robert' };
const meta = (project, id) => parseTask(fs.readFileSync(taskPath(project, id), 'utf8')).meta;

test('branch configuration, creation and source failures', () => {
  const p = fixtures.tasks(1), { project } = p;
  assert.equal(JSON.parse(git(p.remote, 'show', 'hb/backlog:hb.json')).integration, 'main');
  task(project, ['set', 'integration', '"feature/target"'], actor);
  const before = ledgerTip(p.remote);
  for (const value of ['""', '"bad branch"', '"-option"', '42']) {
    assert.match(task(project, ['set', 'integration', value], { ...actor, fail: true }), /valid nonempty Git branch/);
    assert.equal(ledgerTip(p.remote), before);
  }
  const id = task(project, ['new', 'Default branches', '--json'], actor).id;
  assert.equal(meta(project, id).baseline, 'feature/target');
  assert.equal(meta(project, id).integration, 'feature/target');
  const sourceFile = taskPath(project, 'DH-1');
  fs.writeFileSync(sourceFile, fs.readFileSync(sourceFile, 'utf8').replace(/^baseline:.*$/m, 'baseline: base/source').replace(/^integration:.*$/m, 'integration: target/source'));
  task(project, ['save', 'DH-1'], actor);
  const copied = task(project, ['new', 'Copied branches', '--source-task', 'DH-1', '--json'], actor).id;
  assert.equal(meta(project, copied).baseline, 'base/source');
  assert.equal(meta(project, copied).integration, 'target/source');
  const body = path.join(p.root, 'body.txt'); fs.writeFileSync(body, 'Details');
  const imp = task(project, ['improvement', '--title', 'A finding', '--body', body, '--cause', 'example', '--run', 'one,two', '--source-task', 'DH-1', '--json'], actor);
  assert.equal(meta(project, imp.task).baseline, 'base/source');
  assert.equal(meta(project, imp.task).integration, 'target/source');
  const lesson = task(project, ['lesson', 'A lesson', '--json'], actor).id;
  assert.equal(meta(project, lesson).integration, 'feature/target');
  const tip = ledgerTip(p.remote);
  assert.match(task(project, ['new', 'Unknown source', '--source-task', 'DH-999'], { ...actor, fail: true }), /no task DH-999/);
  assert.equal(ledgerTip(p.remote), tip);
  fs.writeFileSync(sourceFile, fs.readFileSync(sourceFile, 'utf8').replace(/^baseline:.*$/m, "baseline: ''"));
  task(project, ['save', 'DH-1'], actor);
  const missingTip = ledgerTip(p.remote);
  assert.match(task(project, ['new', 'Missing source', '--source-task', 'DH-1'], { ...actor, fail: true }), /missing baseline/);
  assert.equal(ledgerTip(p.remote), missingTip);
});

test('mismatches warn without suppressing ready recommendations or claims', () => {
  const { project } = fixtures.ready();
  task(project, ['set', 'integration', '"other"'], actor);
  const brief = task(project, ['brief', '--json']);
  assert.ok(brief.plan.claim.includes('DH-1'));
  assert.ok(brief.plan.parallel.includes('DH-1'));
  assert.deepEqual(brief.mismatches.map((m) => m.field), ['baseline', 'integration']);
  assert.match(brief.text, /DH-1 baseline is main; configured default is other.*READY approval/);
  const proposal = task(project, ['next', '--parallel', '1', '--json']);
  assert.equal(proposal.tasks[0].id, 'DH-1');
  assert.equal(proposal.mismatches.length, 2);
  const claimed = run(project, ['claim', 'DH-1', '--json'], { as: 'codex:w1' });
  assert.equal(claimed.status, 0, claimed.stderr);
  assert.match(claimed.stderr, /DH-1 integration is main; configured default is other/);
  assert.equal(JSON.parse(claimed.stdout).mismatches.length, 2);
});
