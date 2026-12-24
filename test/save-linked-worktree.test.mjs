// DH-2679: in a linked worktree, hb task save and hb task init name the folder that holds the task files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clone, fixtures, git, ledgerTip, makeProject, run, task, taskPath, tmp } from './backlog-helpers.mjs';

const AS = 'claude:coord';
const linked = (project) => {
  const dir = path.join(fs.realpathSync(tmp()), 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', dir);
  return dir;
};
const slashes = (text) => text.replaceAll('\\', '/');

test('save and init in a linked worktree name the folder with the task files', () => {
  const { root, remote } = fixtures.tasks(1);
  const main = fs.realpathSync(clone(root, remote, 'my project'));
  task(main, ['init'], { as: AS });
  const dir = linked(main);
  const tip = ledgerTip(remote);
  for (const args of [['save', 'DH-1'], ['init']]) {
    const res = run(dir, args, { as: AS });
    assert.equal(res.status, 1, res.stdout);
    assert.ok(slashes(res.stderr).includes(slashes(path.join(main, 'backlog'))), res.stderr);
    assert.ok(slashes(res.stderr).includes(`--project "${slashes(main)}"`), res.stderr);
    assert.doesNotMatch(res.stderr, /run hb task init|already used by worktree/);
    assert.match(res.stderr, /hb task edit <id> --file/);
  }
  assert.equal(ledgerTip(remote), tip);
  assert.equal(fs.existsSync(path.join(dir, 'backlog')), false);
});

test('without a backlog folder anywhere save still names hb task init', () => {
  const { root, remote, project } = fixtures.tasks(1);
  const fresh = clone(root, remote, 'fresh');
  assert.match(run(fresh, ['save', 'DH-1'], { as: AS }).stderr, /no backlog\/ checkout; run hb task init/);
  // A folder that is gone holds nothing, though Git still lists it.
  const dir = linked(project);
  fs.rmSync(path.join(project, 'backlog'), { recursive: true });
  assert.match(run(dir, ['save', 'DH-1'], { as: AS }).stderr, /no backlog\/ checkout; run hb task init/);
});

test('a card the folder does not have yet names the step that brings it', () => {
  const { project } = makeProject();
  task(project, ['init', '--prefix', 'DH'], { as: AS });
  task(linked(project), ['new', 'Filed elsewhere'], { as: AS });
  const res = run(project, ['save', 'DH-1'], { as: AS });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /no task DH-1 in backlog\/; .*hb task init/);
  task(project, ['init'], { as: AS });
  assert.ok(fs.existsSync(taskPath(project, 'DH-1')));
  assert.equal(task(project, ['save', 'DH-1'], { as: AS }).split('\n')[0], 'DH-1 unchanged');
});
