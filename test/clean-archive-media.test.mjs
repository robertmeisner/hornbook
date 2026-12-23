// DH-2680: hb clean --archive saves changed Git LFS files whole in <name>.media/ beside the diff, which holds only their
// pointers, and leaves a worktree that holds a Git repository of its own in place.
import { test } from 'node:test';
import { registeredPaths } from './clean-paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanRemove } from '../src/clean.mjs';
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
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${slash(SHIM)}"` });
delete process.env.HB_READONLY;

// One project for the file: DH-1 is DONE on the fetched ledger, and main holds two clips and a submodule's commit.
const { project } = makeProject();
task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
const md = path.join(TEST_TMP, 'backlog.md');
fs.writeFileSync(md, '## DH-1: Done\n\n- **Outcome:** shipped.\n');
task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
fs.mkdirSync(statePath(project, 'releases/test'), { recursive: true });
fs.writeFileSync(statePath(project, 'active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(statePath(project, 'releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));

// Stands in for git-lfs clean: content becomes its pointer, and a pointer passes through unchanged as in the real one.
const FILTER = path.join(TEST_TMP, 'lfs-clean.cjs');
fs.writeFileSync(FILTER, `const b = require('fs').readFileSync(0);
const head = 'version https://git-lfs.github.com/spec/v1\\n';
process.stdout.write(b.toString('latin1').startsWith(head) ? b : head + 'oid sha256:' + require('crypto').createHash('sha256').update(b).digest('hex') + '\\nsize ' + b.length + '\\n');
`);
git(project, 'config', 'filter.lfs.clean', `"${slash(process.execPath)}" "${slash(FILTER)}"`);

const write = (dir, file, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};
const clip = (name) => Buffer.from(`\0\x01${name} `.repeat(200), 'latin1');
const MODULE = path.join(TEST_TMP, 'module');
fs.mkdirSync(MODULE);
git(MODULE, 'init', '-q');
git(MODULE, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'module');
write(project, '.gitattributes', '*.mp4 filter=lfs -text\n');
write(project, 'clips/intro/kept.mp4', clip('kept'));
write(project, 'clips/intro/take.mp4', clip('take 1'));
write(project, 'clips/outro/end.mp4', clip('end'));
write(project, 'notes/outro.txt', 'v1\n');
git(project, 'add', '.gitattributes', 'clips', 'notes');
git(project, 'update-index', '--add', '--cacheinfo', `160000,${git(MODULE, 'rev-parse', 'HEAD')},module`);
git(project, 'commit', '-q', '-m', 'media');
git(project, 'push', '-q', 'origin', 'main');

// A worktree of a finished run of DH-1, by the path git lists. Archon lists the runs of every worktree made so far.
const runs = [];
function worktree(n) {
  const dir = path.join(TEST_TMP, 'wt', `task-${n}`);
  git(project, 'worktree', 'add', '-q', '-b', `hb/hornbook-task-${n}`, dir, 'main');
  const real = fs.realpathSync(dir);
  const listed = registeredPaths(project).find((l) => fs.realpathSync(l) === real);
  const run = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  runs.push({ id: run, workflow_name: 'hornbook-task', status: 'completed', working_path: listed, user_message: `Backlog task DH-1 (version 0a147b3a180d): a task\nRun message: sha256 ${'0'.repeat(64)} at /tmp/hb-run-message-x/message.md` });
  fs.writeFileSync(RUNS, JSON.stringify({ runs, total: runs.length, scopeFallback: false }));
  fs.appendFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify({ run, verdict: 'passed' })}\n`);
  return listed;
}
// One archiving pass over every worktree there is, started from checkout from; of(dir) gives what became of one.
function archive(from = project) {
  const lines = [];
  const r = cleanRemove(from, { archive: true, now: NOW, print: (s) => lines.push(s) });
  const own = (items, dir) => items.find((i) => i.kind === 'worktree' && i.path === dir);
  return { lines, of: (dir) => ({ removed: own(r.removed, dir), failed: own(r.failed, dir) }) };
}
const saved = (dir, ext, from = project) => {
  const day = statePath(from, 'archive', '2026-01-02');
  const name = fs.existsSync(day) && fs.readdirSync(day).find((f) => f.startsWith(`${path.basename(dir)}-`) && f.endsWith(ext));
  return name ? path.join(day, name) : null;
};
const filesIn = (dir) => (dir ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => slash(path.relative(dir, path.join(e.parentPath, e.name)))).sort() : null);

test('a new and a changed media file are saved whole beside the diff', () => {
  const dir = worktree(1);
  write(dir, 'clips/intro/kept.mp4', clip('kept')); // written again with the committed content: unchanged
  write(dir, 'clips/intro/take.mp4', clip('take 2'));
  write(dir, 'clips/new é.mp4', clip('new'));
  write(dir, 'notes.txt', 'text\n');
  fs.rmSync(path.join(dir, 'clips/outro/end.mp4'));

  const { of, lines } = archive();
  const { removed, failed } = of(dir);
  assert.ok(removed, failed?.reason);
  assert.ok(!fs.existsSync(dir));
  const media = saved(dir, '.media');
  assert.deepEqual(filesIn(media), ['clips/intro/take.mp4', 'clips/new é.mp4']);
  assert.deepEqual(fs.readFileSync(path.join(media, 'clips/intro/take.mp4')), clip('take 2'));
  assert.deepEqual(fs.readFileSync(path.join(media, 'clips/new é.mp4')), clip('new'));
  assert.match(fs.readFileSync(saved(dir, '.diff'), 'utf8'), /\+text/);
  assert.ok(lines.some((l) => l.startsWith(`removed worktree ${dir}`) && l.includes(media)), lines.join('\n'));
});

test('a worktree that leaves out some media is still archived', () => {
  const dir = worktree(2);
  git(dir, 'sparse-checkout', 'set', '--no-cone', '/.gitattributes', '/clips/intro/');
  assert.ok(!fs.existsSync(path.join(dir, 'clips/outro/end.mp4')), 'the clip is left out');
  write(dir, 'clips/intro/new.mp4', clip('new'));

  const { removed, failed } = archive().of(dir);
  assert.ok(removed, failed?.reason);
  assert.deepEqual(filesIn(saved(dir, '.media')), ['clips/intro/new.mp4']);
});

test('a file changed outside the part of the project a worktree holds is saved whole, as git add leaves it out of the diff', () => {
  const dir = worktree(3);
  git(dir, 'sparse-checkout', 'set', '--no-cone', '/.gitattributes', '/clips/intro/');
  write(dir, 'clips/outro/end.mp4', clip('end 2'));
  write(dir, 'notes/outro.txt', 'v2\n');

  const { removed, failed } = archive().of(dir);
  assert.ok(removed, failed?.reason);
  const media = saved(dir, '.media');
  assert.deepEqual(filesIn(media), ['clips/outro/end.mp4', 'notes/outro.txt']);
  assert.deepEqual(fs.readFileSync(path.join(media, 'clips/outro/end.mp4')), clip('end 2'));
  assert.equal(fs.readFileSync(path.join(media, 'notes/outro.txt'), 'utf8'), 'v2\n');
});

test('media is copied where it cannot be linked; when neither works the worktree stays with the reason', (t) => {
  const [copied, full] = [worktree(4), worktree(5)];
  write(copied, 'clips/new.mp4', clip('new'));
  write(full, 'clips/full.mp4', clip('full'));
  t.mock.method(fs, 'linkSync', () => { throw new Error('no links here'); });
  const { copyFileSync } = fs;
  t.mock.method(fs, 'copyFileSync', (from, ...rest) => {
    if (path.basename(from) === 'full.mp4') throw new Error('disk full');
    return copyFileSync(from, ...rest);
  });

  const { of } = archive();
  assert.ok(of(copied).removed, of(copied).failed?.reason);
  assert.deepEqual(fs.readFileSync(path.join(saved(copied, '.media'), 'clips/new.mp4')), clip('new'));
  assert.match(of(full).failed?.reason ?? '', /clips\/full\.mp4.*disk full/);
  assert.deepEqual(fs.readFileSync(path.join(full, 'clips/full.mp4')), clip('full'));
});

test('a worktree that holds a repository of its own stays', () => {
  const NESTED = 'tools/nested repo';
  const [nested, empty, changed, unchanged] = [6, 7, 8, 9].map(worktree);
  for (const dir of [nested, empty]) {
    git(dir, 'init', '-q', NESTED);
    write(dir, `${NESTED}/work.txt`, 'mine\n');
  }
  // With a commit git add records only its id; without one git add refuses the folder.
  git(path.join(nested, NESTED), '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'mine');
  for (const dir of [changed, unchanged]) git(dir, 'clone', '-q', MODULE, 'module');
  write(changed, 'module/work.txt', 'mine\n');
  write(unchanged, 'notes.txt', 'text\n');

  const { of } = archive();
  for (const [dir, folder] of [[nested, NESTED], [empty, NESTED], [changed, 'module']]) {
    assert.ok(fs.existsSync(path.join(dir, folder, '.git')), `${dir}: the repository in ${folder} is gone`);
    assert.equal(fs.readFileSync(path.join(dir, folder, 'work.txt'), 'utf8'), 'mine\n');
    assert.ok(of(dir).failed?.reason.includes(`"${folder}"`), of(dir).failed?.reason);
    assert.equal(saved(dir, ''), null, 'nothing is written for a worktree that stays');
  }
  assert.ok(of(unchanged).removed, of(unchanged).failed?.reason);
});

test("what is archived stays out of git status, also under an older release's ignore list", () => {
  const ignore = statePath(project, '.gitignore');
  fs.writeFileSync(ignore, 'runs.jsonl\nrecords-archive/\n'); // as an older release wrote it: no archive entry
  try {
    const dir = worktree(10);
    write(dir, 'notes.txt', 'text\n');
    const { removed, failed } = archive().of(dir);
    assert.ok(removed, failed?.reason);
    assert.ok(saved(dir, '.diff'), 'the change is saved');
    const shown = git(project, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => l.includes('/archive/'));
    assert.deepEqual(shown, []);
  } finally { fs.rmSync(ignore); }
});

test('started from a linked worktree, the archive lies in the main checkout', () => {
  const from = path.join(TEST_TMP, 'wt', 'desk');
  git(project, 'worktree', 'add', '-q', '-b', 'desk', from, 'main');
  // The state folder of this project is not in Git, so the linked worktree gets a copy without the archive.
  fs.cpSync(statePath(project), statePath(from), { recursive: true, filter: (f) => path.basename(f) !== 'archive' });
  const dir = worktree(11);
  fs.copyFileSync(statePath(project, 'runs.jsonl'), statePath(from, 'runs.jsonl'));
  write(dir, 'notes.txt', 'text\n');

  const { of, lines } = archive(from);
  const { removed, failed } = of(dir);
  assert.ok(removed, failed?.reason);
  assert.equal(saved(dir, '.diff', from), null, 'nothing is saved in the linked worktree');
  const diff = saved(dir, '.diff');
  assert.ok(diff, 'the change is saved in the main checkout');
  assert.ok(lines.some((l) => l.startsWith(`removed worktree ${dir}`) && l.includes(diff)), lines.join('\n'));
});
