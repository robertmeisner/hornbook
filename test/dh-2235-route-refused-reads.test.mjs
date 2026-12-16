// DH-2235: in a linked worktree whose private route is refused (DH-2224), a read that finds no ledger on the primary's
// route names the refusal and its fix instead of `run hb task init`, and init --adopt and hb sync say why (issue 265).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject, run, writeJsonFile } from './backlog-helpers.mjs';
import * as apply from '../src/apply.mjs';

const manifest = (workflowRemote) => ({ name: 'routing-fixture', version: '1.0.0', checks: 'none', ...(workflowRemote && { workflowRemote }) });

// Issue 257/265: the primary checkout is on main without workflowRemote; the worktree is on a branch that commits hb-private.
function staleFixture() {
  const { root, project } = makeProject();
  const privateRepo = path.join(root, 'private.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
  git(privateRepo, 'config', 'receive.autoGc', 'false');
  git(project, 'remote', 'add', 'hb-private', privateRepo);
  git(project, 'switch', '-q', '-c', 'private-main');
  writeJsonFile(project, 'hornbook.json', manifest('hb-private'));
  git(project, 'add', 'hornbook.json');
  git(project, 'commit', '-qm', 'route Hornbook refs to hb-private');
  git(project, 'push', '-q', 'hb-private', 'private-main');
  git(project, 'switch', '-q', 'main');
  const worktree = path.join(root, 'wt');
  git(project, 'worktree', 'add', '-q', worktree, 'private-main');
  return { project, worktree };
}

const names = (text, project, worktree) => {
  assert.match(text, /workflowRemote routing refused/);
  assert.ok(text.includes(path.join(fs.realpathSync(worktree), 'hornbook.json')), text);
  assert.ok(text.includes(path.join(fs.realpathSync(project), 'hornbook.json')), text);
  assert.match(text, /hb sync/);
};

test('who in a refused worktree with no ledger on the read route names the refusal, not hb task init', () => {
  const { project, worktree } = staleFixture();
  const result = run(worktree, ['who']);
  assert.equal(result.status, 1, result.stdout);
  names(result.stderr, project, worktree);
  assert.doesNotMatch(result.stderr, /hb task init/);
});

test('init --adopt in a refused worktree exits 0 with ledger null and the refusal; hb sync ends with its fix', () => {
  const { project, worktree } = staleFixture();
  const result = run(worktree, ['init', '--adopt', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const backlog = JSON.parse(result.stdout);
  assert.equal(backlog.ledger, null);
  assert.equal(typeof backlog.refused, 'string');
  names(backlog.refused, project, worktree);

  const text = run(worktree, ['init', '--adopt']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /workflowRemote routing refused/);

  assert.equal(typeof apply.syncNext, 'function');
  const lines = apply.syncNext(backlog);
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /^next: .*primary checkout.*hb sync/s);
  assert.doesNotMatch(lines[0], /hb doctor/);
  assert.deepEqual(apply.syncNext({ ledger: null }), ['next: hb doctor']);
  assert.deepEqual(apply.syncNext(null), ['next: hb doctor']);
});

test('a plain project with no ledger still points who at hb task init and adopts nothing without a refusal', () => {
  const { project } = makeProject();
  const result = run(project, ['who']);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /no ledger: .*run hb task init/);
  const adopt = run(project, ['init', '--adopt', '--json']);
  assert.equal(adopt.status, 0, adopt.stderr);
  assert.deepEqual(JSON.parse(adopt.stdout), { ledger: null });
});
