// DH-829: an upgrade lists the release files Git does not track yet, and a run is not cut from a tree that lacks them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { preflightReport, preflightRun } from '../src/archon.mjs';
import { doctor } from '../src/doctor.mjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { missingFromTree, rollback } from '../src/project.mjs';
import { git as taskGit, makeReady, setup as taskProject, task as taskCommand } from './backlog-helpers.mjs';

const root = path.resolve(import.meta.dirname, '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const pass = { validate: () => ({ ok: true, results: [] }) };
const NEW_FILE = '.harness/bin/lib/extra.mjs';
process.env.HB_HOME = path.join(TEST_TMP, 'home');

// One committed project with the backlog component, which installs .harness/bin/lib; its source is a copy this file adds a
// file to, so the second release is the one that "adds a file". The tests below run in order on this one project.
const dir = path.join(TEST_TMP, 'dh829');
const source = path.join(dir, 'backlog-source');
fs.mkdirSync(dir, { recursive: true });
fs.cpSync(path.join(root, 'components/backlog'), source, { recursive: true });
git(dir, 'init', '-q', '-b', 'main');
git(dir, 'config', 'user.name', 'Test');
git(dir, 'config', 'user.email', 'test@example.com');
writeJson(path.join(dir, 'harness.json'), {
  name: 'plug', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    backlog: { kind: 'backlog', source: { type: 'local', path: source } },
  },
});
writeFile(path.join(dir, '.harness/.gitignore'), 'build/\nreleases/\n');
git(dir, 'add', '-A');
git(dir, 'commit', '-qm', 'fixture');

// Runs the printed commands as a person would, then commits what they staged.
const saveSetup = (setup) => {
  for (const command of setup.commands) execFileSync('/bin/sh', ['-c', command], { cwd: dir, stdio: 'pipe', windowsHide: true });
  git(dir, 'commit', '-qm', 'setup');
};
const headWarnings = () => doctor(dir).warnings.filter((w) => w.includes('the committed tree (HEAD) lacks'));
const refusal = (options = {}) => { try { preflightRun(dir, 'hornbook-groom', 'x', options); return null; } catch (e) { return e; } };

test('the first upgrade lists every release file Git does not track, ten names and then the count', async () => {
  const first = await upgrade(dir, pass);
  assert.equal(first.activated, true);
  assert.ok(first.setup.untracked.length > 10);
  assert.ok(first.setup.untracked.includes('.harness/bin/lib/acceptance.mjs'));
  assert.ok(first.setup.untracked.every((rel) => first.setup.paths.includes(rel)));
  for (const project of ['harness.json', '.harness/active.json']) assert.ok(!first.setup.untracked.includes(project), project);
  const text = formatUpgrade(first);
  assert.match(text, /\nSetup files to save \(branch main\): \d+ path\(s\), and the release folder \S+ \(forced\); hb apply --json lists them\. Stage them with:\n  git add /);
  assert.match(text, new RegExp(`\nNew files Git does not track yet \\(${first.setup.untracked.length}\\): ${first.setup.untracked.slice(0, 10).join(', ')} and ${first.setup.untracked.length - 10} more;`));
  assert.ok(!text.includes(first.setup.untracked[10]));
  // The project's HEAD still lacks them: the doctor and a run launch both say which.
  // The warning names ten files and the count; the printed command carries them all, the guide's topic files among them (DH-992).
  assert.match(headWarnings()[0], /lacks \d+ file\(s\) the active release needs.*save them: git add -f -- .*:\(literal\)\.harness\/bin\/lib\/acceptance\.mjs/);
  assert.equal(refusal().refusal, 'release-files-unsaved');
  saveSetup(first.setup);
});

test('a release that adds a file: the upgrade names it, the printed command tracks it, and nothing is left to warn of', async () => {
  // Saved by the first release, so the committed tree is complete and the doctor says nothing.
  assert.deepEqual(headWarnings(), []);
  assert.equal(refusal(), null);
  writeFile(path.join(source, 'lib/extra.mjs'), 'export const extra = 1;\n');
  // A project that ignores the new file still has it listed, forced.
  writeFile(path.join(dir, '.gitignore'), `${NEW_FILE}\n`);
  git(dir, 'add', '.gitignore');
  git(dir, 'commit', '-qm', 'ignore');
  const next = await upgrade(dir, pass);
  assert.deepEqual(next.setup.untracked, [NEW_FILE]);
  assert.match(formatUpgrade(next), /New files Git does not track yet \(1\): \.harness\/bin\/lib\/extra\.mjs; `git add -u` alone leaves them out\./);
  assert.ok(!git(dir, 'ls-files').split('\n').includes(NEW_FILE));

  // `git add -u` would leave the new file out of the commit: the doctor warns, the launch refuses.
  git(dir, 'add', '-u');
  const warning = headWarnings();
  assert.equal(warning.length, 1);
  assert.match(warning[0], /lacks 1 file\(s\) the active release needs, so a run cut from it fails: \.harness\/bin\/lib\/extra\.mjs; save them: git add -f -- ':\(literal\)\.harness\/bin\/lib\/extra\.mjs'/);
  const refused = refusal();
  assert.equal(refused.refusal, 'release-files-unsaved');
  assert.match(refused.message, /HEAD lacks 1 file\(s\)[^\n]*\.harness\/bin\/lib\/extra\.mjs/);
  assert.match(refused.message, /Run hb brief/);
  // --no-worktree works in the checkout, where the file is.
  assert.equal(refusal({ noWorktree: true }), null);
  // The preflight reports it as unmet instead of starting anything.
  writeFile(path.join(dir, '.archon/workflows/hornbook/demo/demo.yaml'), 'name: demo\nnodes:\n  - id: plan\n    provider: claude\n    model: opus\n    prompt: plan\n');
  const env = { ...process.env };
  const report = preflightReport(dir, 'demo', { env });
  assert.equal(report.ok, false);
  assert.ok(report.lines.some((l) => l.startsWith('unmet: HEAD lacks 1 file(s)') && l.includes(NEW_FILE)), report.lines.join('\n'));
  assert.ok(preflightReport(dir, 'demo', { noWorktree: true, env }).lines.every((l) => !l.includes('HEAD lacks')));

  saveSetup(next.setup);
  assert.ok(git(dir, 'ls-files').split('\n').includes(NEW_FILE));
  assert.deepEqual(headWarnings(), []);
  assert.equal(refusal(), null);
});

test('an up-to-date or --no-activate upgrade adds and prints no setup section', async () => {
  const same = await upgrade(dir, pass);
  assert.equal(same.upToDate, true);
  assert.equal('setup' in same, false);
  assert.ok(!formatUpgrade(same).includes('Setup files to save'));

  writeFile(path.join(source, 'lib/more.mjs'), 'export const more = 1;\n');
  const planned = await upgrade(dir, { ...pass, activateNow: false });
  assert.equal(planned.activated, false);
  assert.equal('setup' in planned, false);
  assert.ok(!formatUpgrade(planned).includes('Setup files to save'));
});

test('an upgrade of a folder that is not a Git work tree adds no setup', async () => {
  const plain = fs.mkdtempSync(path.join(TEST_TMP, 'plain-'));
  writeJson(path.join(plain, 'harness.json'), {
    name: 'plain', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } } },
  });
  const done = await upgrade(plain, pass);
  assert.equal(done.activated, true);
  assert.equal('setup' in done, false);
  assert.ok(!formatUpgrade(done).includes('Setup files to save'));
});


test('task worktree preflight checks the fetched task tree even when HEAD has saved every release file', () => {
  const p = taskProject(1), actor = 'codex:worker', id = 'DH-1';
  // The task branch must start on the active release, as a real claimed branch does.
  writeJson(path.join(p.project, '.harness/ledger.json'), { release: 'fixture', files: {} });
  writeJson(path.join(p.project, '.harness/active.json'), { release: 'fixture' });
  writeJson(path.join(p.project, '.harness/releases/fixture/release.json'), { id: 'fixture', skills: {}, plugins: [], gates: {} });
  taskGit(p.project, 'add', '-f', '.harness/ledger.json', '.harness/active.json');
  taskGit(p.project, 'commit', '-qm', 'fixture active release before claim');
  taskGit(p.project, 'push', '-q', 'origin', 'main');
  makeReady(p.project, id); taskCommand(p.project, ['claim', id], { as: actor });
  const rel = '.harness/bin/lib/tree-required.mjs';
  writeFile(path.join(p.project, rel), 'export const required = true;\n');
  const file = path.join(p.project, '.harness/ledger.json');
  const ledger = JSON.parse(fs.readFileSync(file, 'utf8')); ledger.files[rel] = 'fixture';
  writeJson(file, ledger);
  taskGit(p.project, 'add', '-f', rel, '.harness/ledger.json');
  taskGit(p.project, 'commit', '-qm', 'fixture saves required release file on main');
  taskGit(p.project, 'push', '-q', 'origin', 'main');
  assert.deepEqual(missingFromTree(p.project, 'HEAD'), []);
  assert.deepEqual(missingFromTree(p.project, 'origin/hb/task/' + id), [rel]);
  assert.throws(() => preflightRun(p.project, 'hornbook-task', '', { task: id, actor }), e => {
    assert.equal(e.refusal, 'release-files-unsaved');
    assert.ok(e.message.includes('hb/task/' + id) && e.message.includes(rel), e.message);
    return true;
  });
  assert.doesNotThrow(() => preflightRun(p.project, 'hornbook-task', '', { task: id, actor, noWorktree: true }));
  taskGit(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/' + id);
  taskGit(p.project, 'fetch', '-q', 'origin');
  assert.doesNotThrow(() => preflightRun(p.project, 'hornbook-task', '', { task: id, actor }));
});

test('an unreadable source ref supplies no missing-tree evidence', () => {
  assert.deepEqual(missingFromTree(dir, 'refs/heads/no-such-fixture-ref'), []);
});

test('a payload taken out of Git is restored with the documented command and hb rollback activates it', async () => {
  const project = path.join(TEST_TMP, 'dh829-restore');
  const backup = path.join(project, 'backlog-source');
  fs.mkdirSync(project, { recursive: true });
  fs.cpSync(path.join(root, 'components/backlog'), backup, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'user.email', 'test@example.com');
  writeJson(path.join(project, 'harness.json'), {
    name: 'restore', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: backup } },
    },
  });
  writeFile(path.join(project, '.harness/.gitignore'), 'build/\nreleases/\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'fixture');
  const save = (setup) => {
    for (const command of setup.commands) execFileSync('/bin/sh', ['-c', command], { cwd: project, stdio: 'pipe', windowsHide: true });
    git(project, 'commit', '-qm', 'setup');
  };

  const first = await upgrade(project, pass);
  save(first.setup);
  const older = `.harness/releases/${first.release}`;
  const held = git(project, 'rev-parse', 'HEAD').trim();
  const oldFiles = git(project, 'ls-files', '-z', '--', older).split('\0').filter(Boolean);
  assert.ok(oldFiles.length > 1, oldFiles.join('\n'));

  // A second release; its activation takes the first payload out of the index, and its files stay on disk.
  writeFile(path.join(backup, 'lib/rollback.mjs'), 'export const back = 1;\n');
  const second = await upgrade(project, pass);
  assert.notEqual(second.release, first.release);
  assert.deepEqual(second.setup.olderReleases, [older]);
  save(second.setup);
  assert.equal(git(project, 'ls-files', '--', older), '');
  assert.ok(oldFiles.every((rel) => fs.existsSync(path.join(project, rel))));

  // A clone that never held the folder gets it back with the documented command, still untracked.
  fs.rmSync(path.join(project, older), { recursive: true });
  assert.equal(fs.existsSync(path.join(project, older, 'release.json')), false);
  git(project, 'restore', `--source=${held}`, '--', older);
  assert.ok(oldFiles.every((rel) => fs.existsSync(path.join(project, rel))));
  assert.equal(git(project, 'ls-files', '--', older), '');

  // hb rollback --to the restored release succeeds and makes it active again.
  const back = rollback(project, { to: first.release });
  assert.equal(back.id, first.release);
  assert.equal(readJson(path.join(project, '.harness/active.json')).release, first.release);
  assert.equal(fs.existsSync(path.join(project, older, 'release.json')), true);
});
