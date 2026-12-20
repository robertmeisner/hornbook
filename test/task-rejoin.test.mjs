import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { ledgerPush } from './lock-race.mjs';
import { advance, clone, fixtures, git, ledgerTip, makeReady, run, snapshot, task } from './backlog-helpers.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0',
  GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });
const as = 'claude:coord';
const args = ['rejoin', '--trusted-source', 'isolated', '--trusted-destination', 'origin', '--integration', 'main', '--json'];
const preview = p => task(p.project, args, { as, cli: true });
const apply = digest => [...args, '--confirm', digest];
const offered = p => task(p.project, ['next', '--parallel', '1', '--json'], { as: 'codex:w1' }).tasks;
const pair = () => snapshot('rejoin', () => {
  const p = fixtures.tasks(3);
  const { project, root, remote } = p;
  for (const id of ['DH-1', 'DH-2', 'DH-3']) makeReady(project, id);
  task(project, ['claim', 'DH-2'], { as: 'codex:w1' });
  advance(project, 'DH-2', 'VERIFY');
  const source = path.join(root, 'isolated.git');
  git(root, 'clone', '-q', '--bare', remote, source);
  const other = clone(root, source, 'other');
  git(project, 'remote', 'add', 'isolated', source);
  git(other, 'config', 'user.name', 'isolated');
  for (const dir of [other, project]) {
    advance(dir, 'DH-2', 'DONE');
    task(dir, ['optimise', 'add', '--option', dir === other ? 'isolated' : 'shared', '--effect', 'e', '--evidence', 'r', '--status', 'works'], { as });
  }
  task(project, ['lesson', 'keep this note', '--task', 'DH-1'], { as });
  task(other, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(other, 'DH-1', 'DONE');
  task(other, ['claim', 'DH-3'], { as: 'codex:w1' });
  git(project, 'fetch', '-q', 'isolated');
  git(project, 'merge', '-qm', 'integrate isolated work', 'isolated/main');
  git(project, 'push', '-q', 'origin', 'main', 'refs/remotes/isolated/hb/task/DH-1:refs/heads/hb/task/DH-1');
  return { ...p, source, other };
});

test('preview, preservation and completion on diverged private ledgers', () => {
  const p = pair();
  const before = ledgerTip(p.remote), source = ledgerTip(p.source);
  assert.match(JSON.stringify(offered(p)), /DH-1/);
  const plan = preview(p);
  console.log(JSON.stringify(plan));
  assert.equal(plan.source, source);
  assert.equal(plan.destination, before);
  assert.equal(plan.integration, git(p.remote, 'rev-parse', 'main'));
  assert.deepEqual(plan.transfer, ['DH-1']);
  assert.deepEqual(plan.retained, ['DH-2']);
  assert.match(plan.omitted.join(), /DH-3.*claim/);
  assert.match(plan.omitted.join(), /optimisation/);
  assert.equal(ledgerTip(p.remote), before);
  task(p.project, apply(plan.digest), { as, cli: true });
  const after = ledgerTip(p.remote);
  assert.equal(git(p.remote, 'show', '-s', '--format=%P', after), before);
  assert.equal(git(p.remote, 'diff', '--name-only', before, after, '--', 'optimisation.jsonl', 'receipts/DH-2', 'versions'), '');
  assert.equal(git(p.remote, 'diff', '--diff-filter=MD', '--name-only', before, after, '--', 'receipts'), '');
  assert.equal(git(p.project, 'diff', '--name-only', source, after, '--', 'receipts/DH-1'), '');
  assert.equal(task(p.project, ['verify', '--json'], { cli: true }).ok, true);
  const card = task(p.project, ['show', 'DH-1', '--json']);
  assert.equal(card.derived.stage, 'DONE');
  assert.equal(card.sections.notes.match(/keep this note/g).length, 1);
  assert.match(card.sections.summary, /human:robert/);
  assert.doesNotMatch(JSON.stringify(offered(p)), /DH-1/);
  const again = preview(p);
  assert.deepEqual(again.transfer, []);
  task(p.project, apply(again.digest), { as });
  assert.equal(ledgerTip(p.remote), after);
  assert.equal(ledgerTip(p.source), source);
});
