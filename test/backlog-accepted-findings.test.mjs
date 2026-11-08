import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel, deriveTask } from '../components/backlog/lib/state.mjs';
import { fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

test('a later integration finding blocks ledger-only acceptance', () => {
  const { project } = fixtures.at('DONE');
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(project, 'advance.txt'), 'advance\n');
  git(project, 'add', 'advance.txt');
  git(project, 'commit', '-qm', 'advance');
  git(project, 'push', '-q', 'origin', 'main');
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'finding.json', { subject: 'code', head, findings: [{ id: 'I1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  const state = deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true });
  assert.notEqual(state.stage, 'DONE');
  assert.ok(state.open.code.some((f) => f.finding === 'I1'));
});
