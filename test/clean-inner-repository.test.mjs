// DH-2769: a run's worktree stays while a Git repository inside it holds a commit or a stash that none of its remotes is
// known to have, also where git status is silent about it; a repository that was only downloaded does not keep it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, makeProject, task } from './backlog-helpers.mjs';
import { registeredPaths } from './clean-paths.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, retireRun } from '../src/clean.mjs';
import { statePath } from '../src/names.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const NOW = new Date('2026-01-02T12:00:00Z');
const slash = (p) => p.replaceAll('\\', '/');

// The fake Archon: a link to node under tools/archon that prints this test's run list.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8')); process.exit(0); }\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${slash(SHIM)}"`,
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
delete process.env.HB_READONLY;

const write = (dir, file, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};
const commit = (dir, message) => { git(dir, 'commit', '-q', '--allow-empty', '-m', message); return git(dir, 'rev-parse', 'HEAD'); };

// The repository the inner ones are downloaded from: its tag v1 is on no branch.
const SOURCE = path.join(TEST_TMP, 'source');
git(TEST_TMP, 'init', '-q', '-b', 'main', SOURCE);
write(SOURCE, 'lib.txt', 'v0\n');
git(SOURCE, 'add', 'lib.txt');
commit(SOURCE, 'first');
commit(SOURCE, 'second');
git(SOURCE, 'checkout', '-q', '--detach');
const TAGGED = commit(SOURCE, 'release');
git(SOURCE, 'tag', 'v1');
git(SOURCE, 'checkout', '-q', 'main');

// One project for the file: DH-1 is DONE on the fetched ledger; main ignores renders/, tracks tools/ and has a submodule.
const { project } = makeProject();
task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
const md = path.join(TEST_TMP, 'backlog.md');
fs.writeFileSync(md, '## DH-1: Done\n\n- **Outcome:** shipped.\n');
task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
fs.mkdirSync(statePath(project, 'releases/test'), { recursive: true });
fs.writeFileSync(statePath(project, 'active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(statePath(project, 'releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
write(project, '.gitignore', 'renders/\n');
write(project, 'tools/kept.txt', 'tracked\n');
git(project, 'add', '.gitignore', 'tools');
git(project, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', slash(SOURCE), 'module');
git(project, 'commit', '-q', '-m', 'folders');
git(project, 'push', '-q', 'origin', 'main');

// A worktree of a finished run of DH-1, by the path git lists: on a run branch, or detached at main.
const runs = [];
const runId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function worktree(n, { detached = false } = {}) {
  const dir = path.join(TEST_TMP, 'wt', `task-${n}`);
  git(project, 'worktree', 'add', '-q', ...(detached ? ['--detach'] : ['-b', `hb/hornbook-task-${n}`]), dir, 'main');
  const real = fs.realpathSync(dir);
  const listed = registeredPaths(project).find((l) => fs.realpathSync(l) === real);
  runs.push({ id: runId(n), workflow_name: 'hornbook-task', status: 'completed', working_path: listed, user_message: `Backlog task DH-1 (version 0a147b3a180d): a task\nRun message: sha256 ${'0'.repeat(64)} at /tmp/hb-run-message-x/message.md` });
  fs.writeFileSync(RUNS, JSON.stringify({ runs, total: runs.length, scopeFallback: false }));
  fs.appendFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify({ run: runId(n), verdict: 'passed' })}\n`);
  return listed;
}
const submodule = (dir) => git(dir, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init');
const own = (items, dir) => items.find((i) => i.kind === 'worktree' && i.path === dir);
const archive = () => cleanRemove(project, { archive: true, now: NOW });
const saved = (dir) => {
  const day = statePath(project, 'archive', '2026-01-02');
  return fs.existsSync(day) ? fs.readdirSync(day).filter((f) => f.startsWith(`${path.basename(dir)}-`)).map((f) => path.extname(f)).sort() : [];
};
const holds = (repo, sha) => assert.equal(git(repo, 'cat-file', '-t', sha), 'commit', `${repo} lost its commit`);

test('an ignored repository and one in a folder with tracked files keep the worktree when it is archived', () => {
  const cases = [[1, 'renders/film cut'], [2, 'tools'], [3, 'renders/stashed']].map(([n, folder]) => {
    const dir = worktree(n);
    const repo = path.join(dir, folder);
    if (n === 3) {
      git(dir, 'clone', '-q', SOURCE, folder);
      write(repo, 'lib.txt', 'mine\n');
      git(repo, 'stash', '-q');
    } else {
      git(dir, 'init', '-q', folder);
      commit(repo, 'mine');
    }
    write(dir, 'notes.txt', 'text\n');
    return { dir, folder, repo, sha: git(repo, 'rev-parse', n === 3 ? 'refs/stash' : 'HEAD') };
  });

  const r = archive();
  for (const { dir, folder, repo, sha } of cases) {
    assert.ok(fs.existsSync(repo), `${folder} is gone`);
    holds(repo, sha);
    assert.ok(own(r.failed, dir)?.reason.includes(`"${folder}"`), own(r.failed, dir)?.reason);
    assert.deepEqual(saved(dir), [], 'nothing is written for a worktree that stays');
  }
});

test('a commit that only a submodule holds keeps the worktree', () => {
  const dir = worktree(4);
  submodule(dir);
  const repo = path.join(dir, 'module');
  const sha = commit(repo, 'mine');
  git(dir, 'commit', '-q', '-am', 'the project points to it');
  assert.equal(git(dir, 'status', '--porcelain'), '', 'git status is silent');

  const kept = archive();
  assert.ok(fs.existsSync(repo), 'the submodule is gone');
  holds(repo, sha);
  assert.ok(own(kept.failed, dir)?.reason.includes('"module"'), own(kept.failed, dir)?.reason);

  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/mine');
  const r = archive();
  assert.ok(own(r.removed, dir), own(r.failed, dir)?.reason);
});

test('a clean worktree with an ignored repository is kept by hb clean --yes', () => {
  const dir = worktree(5, { detached: true });
  const repo = path.join(dir, 'renders/film');
  git(dir, 'init', '-q', 'renders/film');
  const sha = commit(repo, 'mine');
  const late = worktree(6, { detached: true });
  const lateRepo = path.join(late, 'renders/late');

  assert.match(own(cleanPlan(project).keep, dir)?.reason ?? '', /"renders\/film"/);
  assert.match(retireRun(project, runId(5), dir).join('\n'), /^kept worktree .*"renders\/film"/);
  // The second repository is made between the listing and the removal.
  const r = cleanRemove(project, { beforeRemove: () => { git(late, 'init', '-q', 'renders/late'); commit(lateRepo, 'mine'); } });
  assert.ok(own(r.keep, dir), JSON.stringify(r.failed));
  assert.ok(fs.existsSync(repo), 'the repository is gone');
  holds(repo, sha);
  assert.match(own(r.failed, late)?.reason ?? '', /"renders\/late"/);
  holds(lateRepo, 'HEAD');
});

test('downloaded repositories do not keep the worktree', () => {
  const dir = worktree(7);
  const url = pathToFileURL(SOURCE).href;
  git(dir, 'clone', '-q', SOURCE, 'renders/plain');
  git(dir, '-c', 'advice.detachedHead=false', 'clone', '-q', '--branch', 'v1', SOURCE, 'renders/tag');
  git(dir, '-c', 'advice.detachedHead=false', 'clone', '-q', '--depth', '1', '--branch', 'v1', url, 'renders/shallow-tag');
  git(dir, 'init', '-q', 'renders/by-id');
  git(path.join(dir, 'renders/by-id'), 'fetch', '-q', '--depth', '1', url, TAGGED);
  git(path.join(dir, 'renders/by-id'), 'checkout', '-q', '--detach', 'FETCH_HEAD');
  git(dir, 'init', '-q', 'renders/empty');
  // Its commits lie in SOURCE and do not go with the folder.
  git(SOURCE, 'worktree', 'add', '-q', '--detach', path.join(dir, 'renders/linked'));
  fs.mkdirSync(path.join(dir, 'renders/named/.git'), { recursive: true });
  // A copy of the worktree's own .git file, as copying the whole worktree into a folder leaves one.
  write(dir, 'renders/copy/.git', fs.readFileSync(path.join(dir, '.git')));
  submodule(dir);
  // A commit of the run's own, which neither of those two folders may be taken to hold.
  commit(dir, 'the run');

  const r = archive();
  assert.ok(own(r.removed, dir), own(r.failed, dir)?.reason);
  assert.ok(!fs.existsSync(dir));
});

test('with status.showStash set, a worktree with only commits gets no .diff', () => {
  const dir = worktree(8);
  write(dir, 'tools/kept.txt', 'changed\n');
  git(dir, 'stash', '-q');
  commit(dir, 'the run');
  git(project, 'config', 'status.showStash', 'true');
  try {
    const r = archive();
    assert.ok(own(r.removed, dir), own(r.failed, dir)?.reason);
  } finally { git(project, 'config', '--unset', 'status.showStash'); }
  assert.deepEqual(saved(dir), ['.bundle']);
});
