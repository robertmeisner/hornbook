// DH-2910: no clean-up deletes the only copy of a media file. An ignored file of a kind the project keeps in Git LFS holds
// the worktree in every removal, --archive saves it whole, and a worktree without a branch is archived with every version
// of a clip its commits bring in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { clone, git, makeProject, task } from './backlog-helpers.mjs';
import { registeredPaths } from './clean-paths.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanRemove, retireRun } from '../src/clean.mjs';
import { preserveDeliverables } from '../src/deliverables.mjs';
import { statePath } from '../src/names.mjs';
import { storePut } from '../src/store.mjs';
import { apply, plan } from '../src/uninstall-all.mjs';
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
const clip = (name) => Buffer.from(`\0\x01${name} `.repeat(200), 'latin1');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const commit = (dir, message) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', message); return git(dir, 'rev-parse', 'HEAD'); };

// One project for the file: DH-1 is DONE on the fetched ledger; main keeps clips and pictures in Git LFS and ignores renders.
const { project, remote, root } = makeProject();
task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
const md = path.join(TEST_TMP, 'backlog.md');
fs.writeFileSync(md, '## DH-1: Done\n\n- **Outcome:** shipped.\n');
task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
fs.mkdirSync(statePath(project, 'releases/test'), { recursive: true });
fs.writeFileSync(statePath(project, 'active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(statePath(project, 'releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
const pictures = { stored: clip('stored'), delivered: clip('delivered') };
write(project, '.gitattributes', '*.mp4 filter=lfs -text\n*.png filter=lfs -text\n');
write(project, '.gitignore', 'renders/\nbuild/\nnode_modules/\nenv/\n*.draft.mp4\n');
write(project, 'media.txt', `the stored render is sha256:${sha(pictures.stored)}\n`);
git(project, 'add', '.gitattributes', '.gitignore', 'media.txt');
git(project, 'commit', '-q', '-m', 'media');
git(project, 'push', '-q', 'origin', 'main');

// A detached worktree of a finished run of DH-1 in Archon's workspaces folder, by the path git lists.
const runs = [];
const runId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const record = (row, verdict) => {
  runs.push(row);
  fs.writeFileSync(RUNS, JSON.stringify({ runs, total: runs.length, scopeFallback: false }));
  fs.appendFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify({ run: row.id, verdict })}\n`);
};
function worktree(n, { row = {}, branch } = {}) {
  const dir = path.join(process.env.ARCHON_HOME, 'workspaces/acme/p/worktrees', `task-${n}`);
  git(project, 'worktree', 'add', '-q', ...(branch ? ['-b', branch] : ['--detach']), dir, 'main');
  const real = fs.realpathSync(dir);
  const listed = registeredPaths(project).find((l) => fs.realpathSync(l) === real);
  record({ id: runId(n), workflow_name: 'hornbook-task', status: 'completed', working_path: listed, user_message: `Backlog task DH-1 (version 0a147b3a180d): a task\nRun message: sha256 ${'0'.repeat(64)} at /tmp/hb-run-message-x/message.md`, ...row }, 'passed');
  return listed;
}
const own = (items, dir) => items.find((i) => i.kind === 'worktree' && i.path === dir);
const reasonOf = (r, dir) => (own(r.keep, dir) ?? own(r.failed, dir))?.reason ?? '';
const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => slash(path.relative(dir, path.join(e.parentPath, e.name)))).sort();
const mediaOf = (dir) => {
  const day = statePath(project, 'archive', '2026-01-02');
  const name = fs.existsSync(day) && fs.readdirSync(day).find((f) => f.startsWith(`${path.basename(dir)}-`) && f.endsWith('.media'));
  return name ? path.join(day, name) : null;
};
// The folder stands with its file, and the line names the file and the way to keep it.
function stays(dir, file, reason) {
  assert.ok(fs.existsSync(path.join(dir, file)), `${file} is gone: ${reason}`);
  assert.ok(reason.includes(file), reason);
  assert.match(reason, /hb store put/);
}

test('hb clean --yes keeps a folder with an ignored render that nothing else holds, and names the file', () => {
  const [render, byName, uncited, late] = [1, 2, 3, 4].map((n) => worktree(n));
  write(render, 'renders/é cut/final.mp4', clip('final'));
  write(byName, 'takes/a.draft.mp4', clip('draft')); // ignored by its name, in a folder without a tracked file
  write(uncited, 'renders/put.mp4', clip('put'));
  storePut(project, path.join(uncited, 'renders/put.mp4')); // no tracked file and no task names the object

  const r = cleanRemove(project, { beforeRemove: () => write(late, 'renders/late.mp4', clip('late')) });
  stays(render, 'renders/é cut/final.mp4', reasonOf(r, render));
  stays(byName, 'takes/a.draft.mp4', reasonOf(r, byName));
  stays(uncited, 'renders/put.mp4', reasonOf(r, uncited));
  stays(late, 'renders/late.mp4', reasonOf(r, late)); // made between the listing and the removal
});

test('hb clean --yes keeps a folder whose ignored files Git cannot list', () => {
  const dir = worktree(5);
  const original = cp.spawnSync;
  cp.spawnSync = function (command, args, options) {
    return command === 'git' && args.includes('--ignored') ? { status: 128, stdout: '', stderr: 'fatal: no answer' } : original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  let r;
  try { r = cleanRemove(project, { only: (i) => i.path === dir }); } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
  assert.ok(fs.existsSync(dir), 'the folder is gone');
  assert.match(reasonOf(r, dir), /no answer/);
});

test('hb clean --yes still removes a folder whose ignored files are built, installed or kept elsewhere', () => {
  const [built, installed, stored, delivered] = [6, 7, 8, 9].map((n) => worktree(n));
  write(built, 'build/out.txt', 'built\n');
  write(installed, 'node_modules/pkg/logo.png', clip('logo'));
  write(installed, 'env/pyvenv.cfg', 'home = /usr/bin\n');
  write(installed, 'env/lib/logo.png', clip('logo'));
  write(stored, 'renders/stored.mp4', pictures.stored);
  storePut(project, path.join(stored, 'renders/stored.mp4')); // media.txt on main names its hash
  write(delivered, 'renders/copy.mp4', pictures.delivered);
  const artifacts = path.join(TEST_TMP, 'artifacts');
  write(artifacts, 'film.mp4', pictures.delivered);
  write(artifacts, 'deliverables.json', '{"files":["film.mp4"]}');
  assert.equal(preserveDeliverables({ run: runId(9), artifacts, workingPath: delivered, workflow: 'hornbook-task', provenance: { task: 'Backlog task DH-1 (version 0a147b3a180d): a task' } }, { project }).status, 'complete');

  const r = cleanRemove(project);
  for (const dir of [built, installed, stored, delivered]) assert.ok(own(r.removed, dir), reasonOf(r, dir));
});

test('hb clean --archive --yes saves an ignored render whole under its own path, then removes the folder', () => {
  const dir = worktree(10);
  write(dir, 'renders/only.mp4', clip('only'));
  write(dir, 'node_modules/pkg/logo.png', clip('logo'));
  const r = cleanRemove(project, { archive: true, now: NOW });
  assert.ok(own(r.removed, dir), reasonOf(r, dir));
  assert.ok(mediaOf(dir), 'the render is saved nowhere');
  assert.deepEqual(filesIn(mediaOf(dir)), ['renders/only.mp4']);
  assert.deepEqual(fs.readFileSync(path.join(mediaOf(dir), 'renders/only.mp4')), clip('only'));
});

test('a folder without a branch is archived with every committed version of a clip; one with a missing version stays', (t) => {
  if (cp.spawnSync('git', ['lfs', 'version'], { windowsHide: true }).status !== 0) return t.skip('Git LFS is not installed');
  git(project, 'lfs', 'install', '--local', '--skip-repo');
  const [dir, lost] = [worktree(11), worktree(12)];
  const objects = path.join(project, '.git/lfs/objects');
  const object = (bytes) => { const hex = sha(bytes); return path.join(objects, hex.slice(0, 2), hex.slice(2, 4), hex); };
  const takes = [clip('take 1'), clip('take 2')];
  for (const [i, bytes] of takes.entries()) { write(dir, 'clips/take.mp4', bytes); commit(dir, `take ${i + 1}`); }
  write(dir, 'renders/cut.mp4', clip('cut'));
  write(lost, 'clips/lost.mp4', clip('lost'));
  commit(lost, 'lost');
  git(lost, 'rm', '-q', 'clips/lost.mp4');
  commit(lost, 'without it');
  fs.rmSync(object(clip('lost')));

  const r = cleanRemove(project, { archive: true, now: NOW });
  assert.ok(own(r.removed, dir), reasonOf(r, dir));
  git(project, 'lfs', 'prune');
  assert.ok(takes.every((bytes) => !fs.existsSync(object(bytes))), 'git lfs prune took the versions from the store');
  const media = mediaOf(dir);
  const saved = media ? filesIn(media).map((f) => sha(fs.readFileSync(path.join(media, f)))) : [];
  assert.deepEqual(saved.sort(), [...takes, clip('cut')].map(sha).sort());
  assert.ok(fs.existsSync(lost), 'the folder with a version that cannot be found is gone');
  assert.ok(reasonOf(r, lost).includes('clips/lost.mp4'), reasonOf(r, lost));
  assert.equal(mediaOf(lost), null);
});

test('the removal after a check, a finished landing and hb uninstall --all keep the folder and name the file', () => {
  const checked = worktree(13);
  write(checked, 'renders/checked.mp4', clip('checked'));
  stays(checked, 'renders/checked.mp4', retireRun(project, runId(13), checked).join('\n'));

  // A landing: its candidate is on main, its journal is done and its verify receipt is on the backlog.
  const launch = 'l14-abcdef014';
  const base = git(project, 'rev-parse', 'main');
  const landed = worktree(14, { branch: `hb/hornbook-integrate-${launch}`, row: { workflow_name: 'hornbook-integrate', user_message: undefined } });
  write(landed, 'landed.txt', 'landed\n');
  const candidate = commit(landed, 'landing');
  git(landed, 'push', '-q', 'origin', 'HEAD:main');
  const facts = { run: runId(14), launch, task: 'DH-1', integration: 'main' };
  write(statePath(project, 'integration'), `${runId(14)}.json`, JSON.stringify({ v: 1, workflow: 'hornbook-integrate', ...facts, target: base, candidate, phase: 'done' }));
  const ledger = clone(root, remote, 'writer');
  git(ledger, 'checkout', '-q', 'hb/backlog');
  write(ledger, `receipts/DH-1/${runId(14)}-verify.json`, JSON.stringify({ type: 'verify', ...facts, integrated: candidate, range: { base, head: candidate } }));
  git(ledger, 'add', 'receipts');
  git(ledger, 'commit', '-q', '-m', 'verify');
  git(ledger, 'push', '-q', 'origin', 'hb/backlog');
  write(landed, 'renders/landed.mp4', clip('landed'));
  stays(landed, 'renders/landed.mp4', retireRun(project, runId(14), landed).join('\n'));
  fs.rmSync(path.join(landed, 'renders'), { recursive: true });
  assert.match(retireRun(project, runId(14), landed).join('\n'), /^retired worktree /, 'only the render held the landing');

  const late = worktree(15);
  const p = plan(project);
  write(late, 'renders/late.mp4', clip('late')); // made between the listing and the removal
  const lines = [];
  apply(project, p, { print: (l) => lines.push(l), list: () => ({ runs: [], total: 0, scopeFallback: false }) });
  for (const [dir, file] of [[checked, 'renders/checked.mp4'], [late, 'renders/late.mp4']]) {
    stays(dir, file, lines.join('\n').split('\n').find((l) => l.startsWith(`kept worktree ${dir}: `)) ?? lines.join('\n'));
  }
});
