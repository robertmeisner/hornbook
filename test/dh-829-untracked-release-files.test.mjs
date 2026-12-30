// DH-829: an upgrade lists the release files Git does not track yet, and a run is not cut from a tree that lacks them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { runSetupCommands } from './setup-shell.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { doctor, doctorProbe } from '../src/doctor.mjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { missingFromTree, rollback } from '../src/project.mjs';
import { setupStep } from '../src/setup-saved.mjs';
import { useArchon } from './integrate-helpers.mjs';
import { assertSetupSteps, commitSetup, configure, COORD, hb, ok, plainProject } from './private-project-fixture.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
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
  runSetupCommands(dir, setup.commands);
  git(dir, 'commit', '-qm', 'setup');
};
// The machine's CLI, Claude sign-in and plugin-list probes are read once for every doctor call: the HEAD warning reads
// none of them, and each read starts CLI processes (DH-1530). The project's own probes stay fresh per call.
let machine;
const headWarnings = () => {
  machine ??= doctorProbe(dir);
  const probe = { ...doctorProbe(dir), cli: machine.cli, auth: machine.auth, plugins: machine.plugins };
  return doctor(dir, { probe }).warnings.filter((w) => w.includes('the committed tree (HEAD) lacks'));
};
const refusal = (options = {}) => { try { preflightRun(dir, 'hornbook-groom', 'x', options); return null; } catch (e) { return e; } };

test('the first upgrade stages every release file, and a plain commit leaves the doctor silent', async () => {
  const first = await upgrade(dir, pass);
  assert.equal(first.activated, true);
  assert.ok(first.setup.untracked.length > 10);
  assert.ok(first.setup.untracked.includes('.harness/bin/lib/acceptance.mjs'));
  assert.ok(first.setup.untracked.every((rel) => first.setup.paths.includes(rel)));
  for (const project of ['harness.json', '.harness/active.json']) assert.ok(!first.setup.untracked.includes(project), project);
  // The upgrade staged the setup itself: the new installed file and a release-folder file are in the index.
  assert.equal(first.setup.staged.ok, true);
  assert.ok(first.setup.staged.commands.length > 0);
  const staged = git(dir, 'diff', '--cached', '--name-only').split('\n');
  assert.ok(staged.includes('.harness/bin/lib/acceptance.mjs'), staged.join('\n'));
  assert.ok(staged.some((file) => file.startsWith(`.harness/releases/${first.release}/`)), staged.join('\n'));
  assert.match(git(dir, 'status', '--porcelain'), /^A {2}\.harness\/bin\/lib\/acceptance\.mjs$/m);
  const text = formatUpgrade(first);
  assert.match(text, /\nSetup files to save \(branch main\): \d+ path\(s\), and the release folder \S+ \(forced\); hb apply --json lists them\.\n/);
  assert.match(text, new RegExp(`The setup is staged: ${first.setup.paths.length} path\\(s\\), ${first.setup.untracked.length} release file\\(s\\) new to Git; a plain \`git commit\` now includes it\\.`));
  assert.ok(!text.includes('Stage them with:'));
  assert.ok(!text.includes('New files Git does not track yet'));
  // HEAD holds no activation until the staged setup is committed: the doctor and a run launch both name that one step
  // (DH-3065), and the report keeps the list of the files.
  assert.equal(headWarnings().length, 1);
  const step = 'the Hornbook setup is not committed yet: run git commit -m "Set up Hornbook"';
  assert.equal(doctor(dir, { probe: doctorProbe(dir) }).release.setup.line, step);
  assert.equal(refusal().refusal, 'release-files-unsaved');
  assert.equal(refusal().message, step);
  // No git add first: the upgrade staged the setup, so the plain commit saves it.
  git(dir, 'commit', '-qm', 'Activate');
  assert.deepEqual(headWarnings(), []);
  assert.deepEqual(missingFromTree(dir, 'HEAD'), []);
  assert.equal(refusal(), null);
});

test('a release that adds an ignored file stages it, and the doctor still names a tree that lacks it', async () => {
  // Saved by the first release, so the committed tree is complete and the doctor says nothing.
  assert.deepEqual(headWarnings(), []);
  assert.equal(refusal(), null);
  writeFile(path.join(source, 'lib/extra.mjs'), 'export const extra = 1;\n');
  // A project that ignores the new file still has it staged, forced.
  writeFile(path.join(dir, '.gitignore'), `${NEW_FILE}\n`);
  git(dir, 'add', '.gitignore');
  git(dir, 'commit', '-qm', 'ignore');
  const next = await upgrade(dir, pass);
  assert.deepEqual(next.setup.untracked, [NEW_FILE]);
  assert.equal(next.setup.staged.ok, true);
  assert.ok(git(dir, 'ls-files').split('\n').includes(NEW_FILE));
  assert.match(git(dir, 'status', '--porcelain'), /^A {2}\.harness\/bin\/lib\/extra\.mjs$/m);
  const text = formatUpgrade(next);
  assert.match(text, new RegExp('The setup is staged: \\d+ path\\(s\\), 1 release file\\(s\\) new to Git; a plain `git commit` now includes it\\.'));
  assert.ok(!text.includes('Stage them with:'));

  // Undo the staging to show what the old hand step left out: `git add -u` cannot see an ignored new file, so the
  // doctor warns and the launch refuses.
  git(dir, 'reset', '-q');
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
  fs.rmSync(path.join(dir, '.archon/workflows/hornbook/demo'), { recursive: true, force: true });

  // The commands the section prints stage the file when run by hand; the plain commit then leaves the doctor silent.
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
  assert.ok(!formatUpgrade(same).includes('The setup is staged'));

  writeFile(path.join(source, 'lib/more.mjs'), 'export const more = 1;\n');
  const planned = await upgrade(dir, { ...pass, activateNow: false });
  assert.equal(planned.activated, false);
  assert.equal('setup' in planned, false);
  assert.ok(!formatUpgrade(planned).includes('Setup files to save'));
  assert.ok(!formatUpgrade(planned).includes('The setup is staged'));
});

test('a stale .git/index.lock leaves the release active, names the failed command and prints the commands to run by hand', async () => {
  writeFile(path.join(source, 'lib/locked.mjs'), 'export const locked = 1;\n');
  fs.writeFileSync(path.join(dir, '.git/index.lock'), '');
  let locked;
  try { locked = await upgrade(dir, pass); } finally { fs.rmSync(path.join(dir, '.git/index.lock')); }
  // A failed staging never fails or undoes the activation.
  assert.equal(locked.activated, true);
  assert.equal(readJson(path.join(dir, '.harness/active.json')).release, locked.release);
  assert.equal(locked.setup.staged.ok, false);
  assert.ok(locked.setup.staged.failed.command);
  assert.match(locked.setup.staged.failed.error, /index\.lock|File exists/);
  // The section still prints every command, then names the failure.
  const text = formatUpgrade(locked);
  assert.match(text, /Stage them with:/);
  for (const command of locked.setup.commands) assert.ok(text.includes(command), command);
  assert.match(text, /Staging failed: .*index\.lock/);
  // Nothing was staged, so the doctor names the new release file until the commands are run by hand.
  assert.ok(headWarnings().length > 0);
  saveSetup(locked.setup);
  assert.deepEqual(headWarnings(), []);
  assert.deepEqual(missingFromTree(dir, 'HEAD'), []);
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
  // The upgrade stages the setup, so saving it is one plain commit.
  const save = () => git(project, 'commit', '-qm', 'setup');

  const first = await upgrade(project, pass);
  save();
  const older = `.harness/releases/${first.release}`;
  const held = git(project, 'rev-parse', 'HEAD').trim();
  const oldFiles = git(project, 'ls-files', '-z', '--', older).split('\0').filter(Boolean);
  assert.ok(oldFiles.length > 1, oldFiles.join('\n'));

  // A second release; its activation takes the first payload out of the index, and its files stay on disk.
  writeFile(path.join(backup, 'lib/rollback.mjs'), 'export const back = 1;\n');
  const second = await upgrade(project, pass);
  assert.notEqual(second.release, first.release);
  assert.deepEqual(second.setup.olderReleases, [older]);
  save();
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

test('DH-3065: a setup that is not saved yet is named as one step, the commit and then the push, until origin has it', () => {
  const s = plainProject();
  useArchon({});
  importHost(root, builderIdentity(), { HB_HOME: process.env.HB_HOME });
  ok(hb(s, ['init', '--as', COORD]));
  configure(s);
  const file = path.join(s.project, 'hornbook.json');
  const { workflowRemote, ...manifest } = readJson(file);
  writeJson(file, manifest);
  // On the default route origin takes the pushes.
  fs.rmSync(path.join(s.publicRepo, 'hooks/pre-receive'));
  const applied = ok(hb(s, ['apply', '--as', COORD])).stdout;
  assertSetupSteps(s, 'origin', () => commitSetup(s, applied, 'Set up Hornbook'));
  // A clone whose copy of the backlog branch is missing cannot name the integration branch; a pushed setup stays pushed.
  git(s.project, 'update-ref', '-d', 'refs/remotes/origin/hb/backlog');
  assert.equal(setupStep(s.project), null);
  git(s.project, 'switch', '-qc', 'work');
  assert.equal(setupStep(s.project), null, 'also from another branch');
});
