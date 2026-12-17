// One task-script call asks each remote-settings question once (DH-2300): the task script runs as a program with
// test/count-git.mjs logging every git process, in fixtures whose invocation, primary checkout and checkout are one folder,
// so the log's argument lists alone tell the questions apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, makeProject, run, task, writeJsonFile } from './backlog-helpers.mjs';

const REMOTE = 'hb-private';
const COORD = { as: 'claude:coord' };
const COUNTER = ['--import', pathToFileURL(path.join(import.meta.dirname, 'count-git.mjs')).href];

// Runs `new` as a program and returns the argument list of each git process it started.
function newTaskGit(root, project) {
  const log = path.join(root, 'git.log');
  const res = run(project, ['new', 'Counted task'], { ...COORD, nodeArgs: COUNTER, env: { HB_TEST_GIT_LOG: log } });
  assert.equal(res.status, 0, res.stderr);
  return fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line).args);
}

const repeated = (lists, asked) => {
  const seen = new Map();
  for (const args of lists.filter(asked)) seen.set(args.join(' '), (seen.get(args.join(' ')) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1);
};

test('private route asks each remote question once', () => {
  const { root, project } = makeProject();
  const privateRepo = path.join(root, 'private.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
  git(privateRepo, 'config', 'receive.autoGc', 'false');
  git(project, 'remote', 'add', REMOTE, privateRepo);
  git(project, 'push', '-q', REMOTE, 'main');
  writeJsonFile(project, 'hornbook.json', { name: 'memo-fixture', version: '1.0.0', checks: 'none', workflowRemote: REMOTE });
  task(project, ['init', '--prefix', 'DH', '--json'], COORD);
  const lists = newTaskGit(root, project);
  const remoteQuestion = (args) => {
    const at = args[0] === '--git-dir' ? args.slice(2) : args;
    const line = at.join(' ');
    return line === 'rev-parse --show-toplevel --absolute-git-dir'
      || line === 'rev-parse --path-format=absolute --git-common-dir'
      || /^config --null --get-regexp \^remote\\\.(?:hb-private|origin)\\\./.test(line)
      || /^remote get-url --all (?:--push )?(?:hb-private|origin)$/.test(line);
  };
  // The questions were asked at all, so a renamed question cannot pass unseen.
  assert.ok(lists.some((args) => args.join(' ') === `remote get-url --all --push ${REMOTE}`), lists.map((a) => a.join(' ')).join('\n'));
  assert.deepEqual(repeated(lists, remoteQuestion), []);
});

test('origin route looks up the checkout once', () => {
  const { root, project } = makeProject();
  task(project, ['init', '--prefix', 'DH', '--json'], COORD);
  const lists = newTaskGit(root, project);
  assert.equal(lists.filter((args) => args.join(' ') === 'rev-parse --show-toplevel --absolute-git-dir').length, 1);
});
