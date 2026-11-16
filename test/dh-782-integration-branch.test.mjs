// DH-782: a new ledger records the branch the project really has; a missing one is refused before any paid step.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseTask } from '../components/backlog/lib/format.mjs';
import { preflightReport } from '../src/archon.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { fixtures, git, ledgerTip, makeProject, setup, task, taskPath } from './backlog-helpers.mjs';

const as = { as: 'claude:coord' };
const integrationOf = (remote) => JSON.parse(git(remote, 'show', 'hb/backlog:hb.json')).integration;
const meta = (project, id) => parseTask(fs.readFileSync(taskPath(project, id), 'utf8')).meta;
// What the person is told: the missing branch and the commands that fix it, which differ by what is wrong. A task that
// belongs to a run is corrected by a scope change, never by the ledger default; source-task creation leaves its source alone.
const FIXES = (b, fix) => [`origin has no ${b}.`, `git push origin ${b}`, fix];
const hasFixes = (text, b, fix = 'hb task set integration <branch>') => FIXES(b, fix).forEach((part) => assert.ok(text.includes(part), `${part} missing from: ${text}`));
const TASK_FIX = (id) => `hb task scope-change ${id} --reason <reason> --regrill`;

const hasSourceFix = (text, branch, id) => {
  assert.ok(text.includes(`origin has no ${branch}.`), text);
  assert.ok(text.includes(`source task ${id}`), text);
  assert.ok(text.includes(`local branch ${JSON.stringify(branch)} exists, push that exact branch to origin`), text);
  assert.ok(text.includes('create the new task without --source-task'), text);
  assert.ok(!text.includes('scope-change') && !text.includes('hb task set integration'), text);
  assert.ok(!text.includes('git push'), 'source recovery is prose, never an unquoted copyable command');
};

test('a ledger created on develop records develop, and a new task gets it as baseline and integration', () => {
  const { project } = makeProject();
  git(project, 'checkout', '-q', '-b', 'develop');
  git(project, 'push', '-q', 'origin', 'develop');
  task(project, ['init', '--prefix', 'DH'], as);
  assert.equal(integrationOf(git(project, 'remote', 'get-url', 'origin')), 'develop');
  const id = task(project, ['new', 'On develop', '--json'], as).id;
  assert.deepEqual([meta(project, id).baseline, meta(project, id).integration], ['develop', 'develop']);
});

test('a detached HEAD takes the branch origin/HEAD names, else main', () => {
  for (const [head, expected] of [['master', 'master'], [null, 'main']]) {
    const { project, remote } = makeProject();
    git(project, 'push', '-q', 'origin', 'main:refs/heads/master');
    if (head) git(project, 'remote', 'set-head', 'origin', head);
    else git(project, 'remote', 'set-head', 'origin', '-d');
    git(project, 'checkout', '-q', '--detach');
    task(project, ['init', '--prefix', 'DH'], as);
    assert.equal(integrationOf(remote), expected, String(head));
  }
});

test('init on an existing ledger leaves hb.json byte for byte as it was, whatever branch is checked out', () => {
  const { project, remote } = setup(0);
  const before = git(remote, 'show', 'hb/backlog:hb.json');
  const tip = ledgerTip(remote);
  git(project, 'checkout', '-q', '-b', 'develop');
  task(project, ['init', '--prefix', 'DH'], as);
  assert.equal(git(remote, 'show', 'hb/backlog:hb.json'), before);
  assert.equal(ledgerTip(remote), tip);
});

test('a missing integration is refused by new, new --batch and the groom preflight, and each names the fix that fits', () => {
  const { project, remote, root } = setup(1);
  task(project, ['set', 'integration', 'release'], { as: 'human:robert' });
  const tip = ledgerTip(remote);
  const single = task(project, ['new', 'Never written'], { ...as, fail: true });
  hasFixes(single, 'release');
  const batch = path.join(root, 'batch.json');
  fs.writeFileSync(batch, JSON.stringify([{ title: 'Never written' }]));
  hasFixes(task(project, ['new', '--batch', batch], { ...as, fail: true }), 'release');
  assert.equal(ledgerTip(remote), tip, 'no task was written');
  // --no-fetch stays offline, so it cannot refuse.
  assert.equal(task(project, ['new', 'Offline', '--no-fetch', '--json'], as).id, 'DH-2');

  // The preflight of a groom for a task whose own integration is missing: no Archon process is involved at all.
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^integration:.*$/m, 'integration: release'));
  task(project, ['save', 'DH-1'], { as: 'human:robert' });
  writeJson(path.join(project, '.harness/releases/rel/release.json'), { id: 'rel', agents: [], skills: {}, components: {}, tools: {} });
  writeJson(path.join(project, '.harness/active.json'), { release: 'rel' });
  writeFile(path.join(project, '.archon/workflows/harness/harness-groom/harness-groom.yaml'), 'name: harness-groom\nnodes:\n  - id: gather\n    command: echo hi\n');
  const report = preflightReport(project, 'harness-groom', { task: 'DH-1', actor: 'claude:coord', env: { ...process.env, HB_HOME: path.join(root, 'home') } });
  const unmet = report.lines.filter((l) => l.startsWith('unmet:'));
  assert.equal(report.ok, false);
  assert.equal(unmet.length, 1);
  hasFixes(unmet[0], 'release', TASK_FIX('DH-1'));
  assert.ok(!unmet[0].includes('hb task set integration'), 'a task that exists is not told to change the ledger default');
  assert.ok(unmet[0].startsWith('unmet:') && unmet[0].includes('origin has no release. If release exists locally, push it: git push origin release.'));

  // A new task copied from a source whose integration is gone is told about the source, not the ledger default.
  const sourced = task(project, ['new', 'Copied', '--source-task', 'DH-1'], { ...as, fail: true });
  hasSourceFix(sourced, 'release', 'DH-1');
  assert.ok(sourced.includes('source task DH-1') && !sourced.includes('hb task set integration'), sourced);
});

test('source-task refusal names an exact valid shell-sensitive branch as non-executable advice', () => {
  const { project, remote } = setup(1);
  const branch = 'topic$HOME';
  git(project, 'check-ref-format', `refs/heads/${branch}`);
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^integration:.*$/m, `integration: ${branch}`));
  task(project, ['save', 'DH-1'], { as: 'human:robert' });
  const tip = ledgerTip(remote);
  const text = task(project, ['new', 'Copied', '--source-task', 'DH-1'], { ...as, fail: true });
  hasSourceFix(text, branch, 'DH-1');
  assert.equal(ledgerTip(remote), tip, 'refusal writes no task or source receipt');
});

test('missing source integration preserves DONE and claimed custody and allows ordinary creation', () => {
  for (const stage of ['DONE', 'IMPLEMENTING']) {
    const { project, remote } = stage === 'DONE' ? fixtures.at('DONE') : fixtures.claimed();
    const main = git(remote, 'rev-parse', 'refs/heads/main');
    git(remote, 'update-ref', 'refs/heads/available', main);
    task(project, ['set', 'integration', 'available'], { as: 'human:robert' });
    git(remote, 'update-ref', '-d', 'refs/heads/main');
    const before = task(project, ['show', 'DH-1', '--json']);
    const tip = ledgerTip(remote);
    assert.equal(before.derived.stage, stage);
    const text = task(project, ['new', 'Copied', '--source-task', 'DH-1'], { ...as, fail: true });
    hasSourceFix(text, 'main', 'DH-1');
    assert.equal(ledgerTip(remote), tip, 'a refusal leaves the whole ledger unchanged');
    const assertSourceUnchanged = () => {
      const after = task(project, ['show', 'DH-1', '--json']);
      assert.equal(after.raw, before.raw, 'source task bytes stay unchanged');
      assert.equal(after.derived.stage, before.derived.stage);
      assert.deepEqual(after.derived.claim, before.derived.claim, 'source claimant, claim receipt and baseline stay unchanged');
    };
    assertSourceUnchanged();
    const created = task(project, ['new', 'Without source', '--json'], as).id;
    assert.deepEqual([meta(project, created).baseline, meta(project, created).integration], ['available', 'available']);
    assertSourceUnchanged();
  }
});
