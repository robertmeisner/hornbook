// DH-2248: the machine's list of projects names a git project's primary checkout and its release, whichever checkout
// ran the command, so an agent's linked worktree that comes and goes never moves the entry or hides the project. Where
// no primary checkout can be proven (no git, a linked worktree of a bare repository) the entry names the folder itself.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { forgetProject, listedProjects, projectsFile, projectsList, touchProject } from '../src/changes.mjs';
import { TEST_TMP } from './temp-root.mjs';

const me = { version: '2.0.0', fingerprint: 'f'.repeat(64) };
const tmp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(TEST_TMP, `${name}-`)));
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const activate = (dir, release) => {
  fs.mkdirSync(path.join(dir, '.hornbook'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.hornbook/active.json'), JSON.stringify({ release }));
  return dir;
};
// A git project with one commit and an origin, its primary checkout at release p-1, in a scratch store of its own.
const repo = () => {
  const root = tmp('hb-projects-primary');
  const primary = path.join(root, 'primary');
  git(root, 'init', '-q', primary);
  git(primary, 'commit', '-q', '--allow-empty', '-m', 'start');
  git(primary, 'remote', 'add', 'origin', 'https://example.invalid/project.git');
  activate(primary, 'p-1');
  const env = { HB_HOME: path.join(root, 'home') };
  const worktree = (name, release = 'w-1') => {
    const dir = path.join(root, name);
    git(primary, 'worktree', 'add', '-q', '--detach', dir);
    return activate(dir, release);
  };
  return { root, primary, env, worktree, entries: () => JSON.parse(fs.readFileSync(projectsFile(env), 'utf8')).projects };
};

test('a command in a linked worktree records the primary checkout and its release', () => {
  const { primary, env, worktree, entries } = repo();
  const wt = worktree('wt');
  assert.equal(touchProject(wt, { env, me }), null);
  assert.deepEqual(entries().map((p) => [p.path, p.release]), [[primary, 'p-1']]);
});

test('the project stays listed at its primary checkout after the worktree is removed, and an entry naming a removed worktree is replaced', () => {
  const { primary, env, worktree, entries } = repo();
  const wt = worktree('wt');
  touchProject(wt, { env, me });
  git(primary, 'worktree', 'remove', '--force', wt);
  assert.deepEqual(projectsList({ env, me }).map((p) => [p.path, p.release]), [[primary, 'p-1']]);

  // An older hb left the entry pointing at a worktree that is gone; one command in another worktree replaces it.
  const [entry] = entries();
  fs.writeFileSync(projectsFile(env), JSON.stringify({ projects: [{ ...entry, path: wt, release: 'w-1' }] }));
  touchProject(worktree('other'), { env, me });
  assert.deepEqual(entries().map((p) => [p.identity, p.path, p.release]), [[entry.identity, primary, 'p-1']]);
});

test('listedProjects and forgetProject called from a linked worktree find and drop the entry naming the primary checkout', () => {
  const { root, primary, env, worktree, entries } = repo();
  const wt = worktree('wt');
  const other = activate(path.join(root, 'other-project'), 'o-1');
  touchProject(primary, { env, me });
  touchProject(other, { env, me });
  assert.deepEqual(listedProjects(wt, { env }).map((p) => p.path), [primary]);
  assert.equal(forgetProject(wt, { env }), 1);
  assert.deepEqual(entries().map((p) => p.path), [other]);
});

test('a project folder below the worktree root records the same folder in the primary checkout', () => {
  const { primary, env, worktree, entries } = repo();
  activate(path.join(primary, 'sub'), 'ps-1');
  const wt = worktree('wt');
  touchProject(activate(path.join(wt, 'sub'), 'ws-1'), { env, me });
  assert.deepEqual(entries().map((p) => [p.path, p.release]), [[path.join(primary, 'sub'), 'ps-1']]);
});

test('a folder outside git and a linked worktree of a bare repository record the folder the command ran in', () => {
  const { root, primary, env, entries } = repo();
  const plain = activate(path.join(root, 'plain'), 'n-1');
  touchProject(plain, { env, me });
  const bare = path.join(root, 'bare.git');
  git(root, 'clone', '-q', '--bare', primary, bare);
  const bw = path.join(root, 'bare-wt');
  git(bare, 'worktree', 'add', '-q', '--detach', bw);
  touchProject(activate(bw, 'b-1'), { env, me });
  assert.deepEqual(entries().map((p) => [p.path, p.release]).sort(), [[bw, 'b-1'], [plain, 'n-1']]);
});

// DH-3175: the address was cut at its first space, so both projects had one identity and the second took the first one's entry.
test('two projects whose origins lie below one folder with a space are both listed', () => {
  const root = tmp('hb-projects-space');
  const env = { HB_HOME: path.join(root, 'home') };
  const projects = ['shop', 'web'].map((name) => {
    const dir = path.join(root, name);
    git(root, 'init', '-q', dir);
    git(dir, 'remote', 'add', 'origin', path.join(root, 'my remotes', `${name}.git`));
    return activate(dir, `${name}-1`);
  });
  for (const dir of projects) assert.equal(touchProject(dir, { env, me }), null);
  assert.deepEqual(projectsList({ env, me }).map((p) => p.path), projects);
});

// DH-3175: Git reads such an address from the project's folder, so the same words name another repository in each project.
test('two projects whose origins are the same relative address are both listed, each also from a linked worktree', () => {
  const root = tmp('hb-projects-relative');
  const env = { HB_HOME: path.join(root, 'home') };
  const projects = ['a', 'b'].map((parent) => {
    const dir = path.join(root, parent, 'web');
    fs.mkdirSync(path.dirname(dir));
    git(root, 'init', '-q', dir);
    git(dir, 'remote', 'add', 'origin', '../app.git');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'start');
    git(dir, 'worktree', 'add', '-q', '--detach', path.join(root, `linked-${parent}`));
    return activate(dir, `${parent}-1`);
  });
  for (const dir of [...projects, path.join(root, 'linked-a')]) assert.equal(touchProject(dir, { env, me }), null);
  assert.deepEqual(projectsList({ env, me }).map((p) => [p.path, p.identity]), projects.map((dir) => [dir, path.join(path.dirname(dir), 'app.git')]));
});
