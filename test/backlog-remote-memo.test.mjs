// One task-script call asks each remote-settings question once (DH-2300): the task script runs as a program with
// test/count-git.mjs logging every git process, in fixtures whose invocation, primary checkout and checkout are one folder,
// so the log's argument lists alone tell the questions apart. The last test runs hb itself and compares folders too (DH-3186).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { git, makeProject, recordScript, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { preloadEnv } from './runtime-fakes.cjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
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

// DH-3186: hb checks the checkout before it asks the task script, which needs the same answers. What can move while a
// command waits, such as a branch, is not among these questions.
const settled = (args) => {
  const line = (args[0] === '--git-dir' ? args.slice(2) : args).join(' ');
  return /^(?:worktree list|config|remote get-url) ?/.test(line) || /^rev-parse .*--(?:show-toplevel|absolute-git-dir|git-common-dir|git-path|git-dir|resolve-git-dir)\b/.test(line);
};

test('hb task asks no question about the checkout or the remotes twice, in hb and in the task script together', () => {
  // Typed by an agent: bash under claude, as test/orientation.test.mjs fakes it.
  const proc = tmp();
  for (const [pid, parent, program] of [[300, 200, 'bash'], [200, 1, 'claude']]) {
    fs.mkdirSync(path.join(proc, `${pid}`));
    fs.writeFileSync(path.join(proc, `${pid}`, 'cmdline'), `${program}\0`);
    fs.writeFileSync(path.join(proc, `${pid}`, 'stat'), `${pid} (${program}) S ${parent} ${Array(17).fill('0').join(' ')} 9 0 0\n`);
  }
  for (const workflowRemote of [undefined, REMOTE]) {
    const { root, remote, project } = makeProject();
    if (workflowRemote) {
      const privateRepo = path.join(root, 'private.git');
      git(root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
      git(privateRepo, 'config', 'receive.autoGc', 'false');
      git(project, 'remote', 'add', REMOTE, privateRepo);
    }
    writeJsonFile(project, 'hornbook.json', { name: 'memo-fixture', version: '1.0.0', checks: 'none', workflowRemote });
    recordScript(project);
    git(project, 'add', '-A');
    git(project, 'commit', '-qm', 'setup');
    git(project, 'push', '-q', workflowRemote ?? 'origin', 'main');
    task(project, ['init', '--prefix', 'DH'], COORD);
    task(project, ['new', 'Counted task'], COORD);
    const linked = path.join(root, 'linked');
    git(project, 'worktree', 'add', '-q', '--detach', linked);
    for (const folder of [project, linked]) {
      for (const args of [['status', 'DH-1'], ['show', 'DH-1'], ['list'], ['next', '--parallel', '2']]) {
        const where = `hb task ${args.join(' ')} in the ${folder === linked ? 'linked worktree' : 'main checkout'}${workflowRemote ? ' with a private remote' : ''}`;
        const log = path.join(root, `${args[0]}-${path.basename(folder)}.log`);
        // An agent in a workflow step also has the origin address its run gave it compared.
        const env = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_HOME: path.join(root, 'home'), HB_READONLY: workflowRemote ? '' : remote, HB_TEST_GIT_LOG: log, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: proc, HB_PROC_START: '300' };
        const res = spawnSync(process.execPath, [HB, 'task', ...args, '--project', folder], { cwd: folder, encoding: 'utf8', env: { ...env, ...preloadEnv(path.join(import.meta.dirname, 'count-git.mjs'), env) }, windowsHide: true });
        assert.equal(res.status, 0, `${where}: ${res.stderr}`);
        const asked = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((call) => settled(call.args));
        assert.ok(asked.length > 1, `${where}: the questions were counted`);
        assert.deepEqual(repeated(asked.map(({ cwd, args: list }) => [fs.realpathSync(cwd), ...list]), () => true), [], where);
      }
    }
  }
});
