// DH-1957: Git tracks only the active release folder (DH-1042), so a checkout that fast-forwards to another checkout's
// activation loses the older release folder. A run on that release is checked against a copy restored from the integration
// ref's history, written without the index, and is then checked as before: a payload changed on the run's own branch blocks.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { runReleaseCopy } from '../src/release-restore.mjs';
import { runRelease } from '../src/archon.mjs';
import { hashFile, treeHash, walk } from '../src/util.mjs';

const ID = 'rel-A';
const REF = 'refs/remotes/origin/main';
const notInstalled = (id) => `release ${id} named in provenance.json is not installed in .hornbook/releases; not verified against another release`;

// main: "activate rel-A" tracks the release folder and a ledger naming it; "activate rel-B" is another checkout's
// activation, which untracks rel-A, and origin/main points there. `onBranch` adds commits on a task branch cut at the activation.
function fixture(name, onBranch) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd: project, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const folder = path.join(project, '.hornbook/releases', ID);
  const write = (rel, text, mode = 0o644) => { const f = path.join(project, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); fs.chmodSync(f, mode); };
  const activate = (task) => {
    write(`.hornbook/releases/${ID}/bin/task.mjs`, task);
    write(`.hornbook/releases/${ID}/bin/run.sh`, '#!/bin/sh\n', 0o755);
    fs.rmSync(path.join(folder, 'release.json'), { force: true });
    write(`.hornbook/releases/${ID}/release.json`, JSON.stringify({ id: ID, content: treeHash(folder), skills: {}, gates: {} }));
    write('.hornbook/ledger.json', JSON.stringify({ release: ID, files: Object.fromEntries(['task.mjs', 'run.sh'].map((f) => [`.hornbook/bin/${f}`, hashFile(path.join(folder, 'bin', f))])) }));
    git('add', '-f', '.hornbook/ledger.json', `.hornbook/releases/${ID}`);
    git('update-index', '--chmod=+x', `.hornbook/releases/${ID}/bin/run.sh`);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'core.filemode', 'false'); // Exercise a checkout that cannot infer executable bits.
  write('.hornbook/.gitignore', 'releases/\n');
  git('add', '.hornbook/.gitignore');
  activate('task\n');
  git('commit', '-qm', 'activate rel-A');
  const baseline = git('rev-parse', 'HEAD');
  const branch = onBranch?.({ git, activate }) ?? null;
  git('rm', '-r', '-q', `.hornbook/releases/${ID}`);
  write('.hornbook/releases/rel-B/release.json', JSON.stringify({ id: 'rel-B', content: treeHash(path.join(project, '.hornbook/releases/rel-B')), skills: {}, gates: {} }));
  write('.hornbook/active.json', JSON.stringify({ release: 'rel-B' }));
  git('add', '-f', '.hornbook/active.json', '.hornbook/releases/rel-B');
  git('commit', '-qm', 'activate rel-B, dropping rel-A');
  git('update-ref', REF, 'HEAD');
  assert.ok(!fs.existsSync(folder));
  return { project, git, folder, baseline, branch };
}

const files = (project) => walk(project).filter((f) => !f.startsWith('.git/')).sort();
const staged = (git) => git('diff', '--cached', '--name-only');

test('a run whose release folder another checkout\'s activation removed is restored from origin/main and passes, with nothing staged', () => {
  const { project, git, folder, baseline } = fixture('restore');
  assert.equal(git('ls-tree', '--format=%(objectmode) %(path)', `${baseline}:.hornbook/releases/${ID}/bin`),
    '100755 run.sh\n100644 task.mjs');
  const r = runRelease(project, { release: ID }, baseline);
  assert.deepEqual(r.problems, []);
  assert.equal(r.id, ID);
  assert.equal(r.release?.id, ID);
  assert.equal(fs.readFileSync(path.join(folder, 'bin/task.mjs'), 'utf8'), 'task\n');
  assert.equal(fs.readFileSync(path.join(folder, 'bin/run.sh'), 'utf8'), '#!/bin/sh\n');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(folder, 'bin/run.sh')).mode & 0o777, 0o755);
  assert.equal(fs.statSync(path.join(folder, 'bin/task.mjs')).mode & 0o111, 0);
  assert.deepEqual(fs.readdirSync(path.dirname(folder)).sort(), [ID, 'rel-B'], 'no scratch folder is left');
  assert.equal(staged(git), '');
  assert.equal(git('status', '--porcelain'), '', 'the restored copy stays untracked under the ignore rule');
});

test('the restore needs no index: it passes while .git/index.lock is held', () => {
  const { project, git, folder, baseline } = fixture('locked');
  const lock = path.join(project, '.git/index.lock');
  fs.writeFileSync(lock, '');
  const r = runRelease(project, { release: ID }, baseline);
  assert.deepEqual(r.problems, []);
  assert.ok(fs.existsSync(path.join(folder, 'release.json')));
  assert.ok(fs.existsSync(lock), 'the lock is left as it was');
  fs.rmSync(lock);
  assert.equal(staged(git), '');
});

test('a payload and ledger changed on the run\'s own branch still block: the copy comes from origin/main', () => {
  const { project, git, folder } = fixture('edited', ({ git: g, activate }) => {
    g('checkout', '-q', '-b', 'task');
    activate('edited\n');
    g('commit', '-qm', 'edit the payload and its ledger');
    const head = g('rev-parse', 'HEAD');
    g('checkout', '-q', 'main');
    return head;
  });
  const task = git('rev-parse', 'task');
  const r = runRelease(project, { release: ID }, task);
  assert.equal(r.release, null);
  assert.ok(r.problems.includes(`the run's baseline ledger does not match release ${ID}: .hornbook/bin/task.mjs`), r.problems.join('\n'));
  assert.equal(fs.readFileSync(path.join(folder, 'release.json'), 'utf8'), git('show', `${REF}~1:.hornbook/releases/${ID}/release.json`));
});

test('a release origin/main never held still blocks as not installed, and a second problem names the ref searched', () => {
  const { project, git, baseline } = fixture('never');
  let r = runRelease(project, { release: 'rel-Z' }, baseline);
  assert.equal(r.release, null);
  assert.equal(r.problems[0], notInstalled('rel-Z'));
  assert.equal(r.problems.length, 2, r.problems.join('\n'));
  assert.match(r.problems[1], new RegExp(`release rel-Z was not restored from ${REF}`));
  assert.ok(!r.problems[1].includes('baseline'));
  assert.ok(!fs.existsSync(path.join(project, '.hornbook/releases/rel-Z')));
  // With no integration ref at all, the reason still names the ref it looked for.
  git('update-ref', '-d', REF);
  r = runRelease(project, { release: ID }, baseline);
  assert.equal(r.problems[0], notInstalled(ID));
  assert.match(r.problems[1] ?? '', new RegExp(`release ${ID} was not restored from ${REF}`));
});

test('an unsafe release id writes nothing and blocks as not installed', () => {
  const { project, baseline } = fixture('unsafe');
  const before = files(project);
  for (const id of ['../escape', `..${path.sep}rel-A`, 'a/b', `${ID}/../${ID}`]) {
    const r = runRelease(project, { release: id }, baseline);
    assert.equal(r.release, null, id);
    assert.equal(r.problems[0], notInstalled(id), id);
  }
  assert.deepEqual(files(project), before);
});

test('a partial folder already at the release\'s place is never replaced', () => {
  const { project, folder, baseline } = fixture('partial');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'partial.txt'), 'kept\n');
  const r = runRelease(project, { release: ID }, baseline);
  assert.equal(r.problems[0], notInstalled(ID));
  assert.match(r.problems[1] ?? '', /already exists/);
  assert.deepEqual(fs.readdirSync(folder), ['partial.txt']);
  assert.deepEqual(fs.readdirSync(path.dirname(folder)).sort(), [ID, 'rel-B'], 'no scratch folder is left');
});

test('a damaged copy from the newest holding commit is refused before it can stay or be announced', () => {
  const { git, project, folder, baseline } = fixture('bad-release');
  git('checkout', '-q', '-b', 'damaged', baseline);
  fs.writeFileSync(path.join(folder, 'bin/task.mjs'), 'changed');
  git('commit', '-qam', 'damage the release');
  const head = git('rev-parse', 'HEAD');
  git('update-ref', REF, head);
  git('checkout', '-q', 'main');
  const said = [];
  const result = runReleaseCopy(project, ID, (line) => said.push(line));
  assert.ok(result.missing);
  assert.ok(!fs.existsSync(folder));
  assert.match(result.reason, new RegExp(head.slice(0, 12) + '.*another commit'));
  assert.deepEqual(said, []);
});
