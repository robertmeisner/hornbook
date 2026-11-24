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
  // `new` refuses an integration origin lacks, so the branches the test names exist there.
  for (const branch of ['feature/target', 'target/source']) git(project, 'push', '-q', 'origin', `main:refs/heads/${branch}`);
  task(project, ['set', 'integration', 'feature/target'], actor);
  const before = ledgerTip(p.remote);
  for (const value of ['""', '"bad branch"', '"-option"', '"@{1}"']) {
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
  const copiedLesson = task(project, ['lesson', 'Source lesson', '--source-task', 'DH-1', '--json'], actor).id;
  assert.equal(meta(project, copiedLesson).baseline, 'base/source');
  assert.equal(meta(project, copiedLesson).integration, 'target/source');
  const defaultImp = task(project, ['improvement', '--title', 'Other finding', '--body', body, '--cause', 'other', '--run', 'DH-1', '--json'], actor);
  assert.equal(meta(project, defaultImp.task).baseline, 'feature/target');
  assert.equal(meta(project, defaultImp.task).integration, 'feature/target');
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
  fs.writeFileSync(sourceFile, fs.readFileSync(sourceFile, 'utf8').replace(/^baseline:.*$/m, 'baseline: base/source').replace(/^integration:.*$/m, "integration: ''"));
  task(project, ['save', 'DH-1'], actor);
  const missingIntegrationTip = ledgerTip(p.remote);
  assert.match(task(project, ['lesson', 'Missing target', '--source-task', 'DH-1'], { ...actor, fail: true }), /missing integration/);
  assert.equal(ledgerTip(p.remote), missingIntegrationTip);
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

test('next claims a mismatched approved task and keeps authority checks', () => {
  const { project } = fixtures.ready();
  task(project, ['set', 'integration', 'other'], actor);
  assert.match(task(project, ['claim', 'DH-1'], { as: 'human:someone', fail: true }), /this task is for agents/i);
  const result = run(project, ['next', '--json'], { as: 'codex:w1' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).id, 'DH-1');
  assert.match(result.stderr, /DH-1 baseline is main; configured default is other/);
});

test('a ledger created before the setting uses main', () => {
  const { project } = fixtures.tasks(0);
  const checkout = path.join(project, 'backlog');
  const file = path.join(checkout, 'hb.json');
  const hb = JSON.parse(fs.readFileSync(file, 'utf8')); delete hb.integration;
  fs.writeFileSync(file, JSON.stringify(hb));
  git(checkout, 'add', 'hb.json'); git(checkout, 'commit', '-qm', 'old ledger'); git(checkout, 'push', '-q', 'origin', 'HEAD:hb/backlog');
  const id = task(project, ['new', 'Old ledger', '--json'], actor).id;
  assert.equal(meta(project, id).baseline, 'main');
  assert.equal(meta(project, id).integration, 'main');
});
