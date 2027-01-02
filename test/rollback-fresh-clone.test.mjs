// DH-2853: after hb rollback a fresh copy of the project can be set up. The release folder comes back from the project's own
// history, hb lists what to save after the switch, and a copy that cannot be helped that way is told what to do.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { runSetupCommands } from './setup-shell.mjs';
import { applyProject } from '../src/apply.mjs';
import { recoverRelease } from '../src/build.mjs';
import { statePath } from '../src/names.mjs';
import { readRelease } from '../src/project.mjs';
import { exists, readJson, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
const [R1, R2] = ['shop-1.0.0', 'shop-2.0.0'];
const folder = (id) => `.hornbook/releases/${id}`;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const hb = (cwd, ...args) => spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', windowsHide: true });
const identify = (dir) => { git(dir, 'config', 'user.name', 'Test'); git(dir, 'config', 'user.email', 'test@example.com'); return dir; };
const held = (dir, id) => git(dir, 'ls-tree', '-r', '--name-only', 'HEAD', '--', folder(id)).split('\n').filter(Boolean);
const printed = (text) => text.split('\n').filter((line) => /^ {2}git (add|rm) /.test(line)).map((line) => line.trim());
const fresh = (name) => path.join(TEST_TMP, name);

// `saved`: release 1 saved, then release 2 saved with the printed commands, pushed. `stuck`: its remote after hb rollback
// and an ordinary `git commit -a`. Every case copies or clones one of the two and changes only its copy.
const saved = fresh('saved');
const savedRemote = fresh('saved.git');
const stuck = fresh('stuck');
const stuckRemote = fresh('stuck.git');
let recorded;

function copyOf(project, remote, name) {
  const dir = fresh(name);
  fs.cpSync(project, dir, { recursive: true });
  fs.cpSync(remote, `${dir}.git`, { recursive: true });
  git(dir, 'remote', 'set-url', 'origin', `${dir}.git`);
  return dir;
}
// The literal folder: a private workflow remote takes no percent escape, and TEST_TMP has a space.
const cloneOf = (remote, name, ...options) => {
  const dir = fresh(name);
  git(TEST_TMP, 'clone', '-q', ...options, decodeURI(pathToFileURL(remote).href), dir);
  return identify(dir);
};

before(async () => {
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', savedRemote);
  git(TEST_TMP, 'init', '-q', '-b', 'main', saved);
  identify(saved);
  git(saved, 'remote', 'add', 'origin', savedRemote);
  const manifest = path.join(saved, 'hornbook.json');
  const options = { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'claude:test' };
  for (const version of ['1.0.0', '2.0.0']) {
    writeJson(manifest, { name: 'shop', version, agents: ['claude'], checks: { test: 'true' },
      components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } } } });
    const { setup } = await applyProject(saved, options);
    runSetupCommands(saved, setup.commands);
    git(saved, 'commit', '-qm', `Save ${version}`);
  }
  git(saved, 'push', '-q', '-u', 'origin', 'main');
  recorded = readJson(path.join(saved, folder(R1), 'release.json')).content;
  assert.deepEqual([held(saved, R1).length, held(saved, R2).length > 0], [0, true], 'the update takes the older folder out of Git');

  fs.cpSync(saved, stuck, { recursive: true });
  fs.cpSync(savedRemote, stuckRemote, { recursive: true });
  git(stuck, 'remote', 'set-url', 'origin', stuckRemote);
  const r = hb(stuck, 'rollback');
  assert.equal(r.status, 0, r.stderr);
  git(stuck, 'commit', '-qam', 'Go back');
  git(stuck, 'push', '-q');
  assert.equal(held(stuck, R1).length, 0, 'an ordinary commit leaves the active folder out');
});

test('hb sync sets up a fresh clone after a rollback that was committed the ordinary way', () => {
  const dir = cloneOf(stuckRemote, 'teammate');
  const sync = hb(dir, 'sync');
  assert.equal(sync.status, 0, sync.stderr);
  assert.equal(readRelease(dir, R1).release?.content, recorded);
  assert.doesNotMatch(hb(dir, 'doctor').stdout, new RegExp(`active release (${R1} is missing|rebuild failed)`));
});

test('hb doctor says that the folder came back from the history, not from a rebuild', () => {
  const { stdout } = hb(cloneOf(stuckRemote, 'doctor'), 'doctor');
  assert.match(stdout, /active release put back from the project's Git history/);
  assert.doesNotMatch(stdout, /active release rebuilt/);
});

// DH-3189
test('a half folder is completed from the history, and one with an altered file is left as it is', async () => {
  const dir = cloneOf(stuckRemote, 'half');
  assert.equal(await recoverRelease(dir), 'history');
  const target = path.join(dir, folder(R1)), policy = path.join(target, 'policy.md'), other = path.join(target, 'harness-settings.json');
  const text = fs.readFileSync(policy, 'utf8'), written = fs.statSync(other).mtimeMs;
  fs.rmSync(policy);
  assert.equal(await recoverRelease(dir), 'history');
  assert.equal(readRelease(dir, R1).release?.content, recorded);
  assert.equal(fs.statSync(other).mtimeMs, written, 'a file that is left is not written again');
  fs.rmSync(other);
  fs.writeFileSync(policy, `${text}altered\n`);
  await assert.rejects(recoverRelease(dir), /not whole.*; next: /s);
  assert.equal(fs.readFileSync(policy, 'utf8'), `${text}altered\n`);
  assert.equal(exists(other), false);
  assert.deepEqual(fs.readdirSync(path.dirname(target)).filter((name) => name.startsWith('.')), [], 'no copy is left beside the folder');
});

// DH-3189: a rebuild has no cost estimate, so a copy from it differs from the saved one and hb doctor called it damaged.
test('a release that a rebuild could give too comes back as it was saved', async () => {
  const dir = cloneOf(savedRemote, 'as-saved');
  fs.rmSync(path.join(dir, folder(R2), 'release.json'));
  assert.equal(await recoverRelease(dir), 'history');
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('a linked worktree takes the folder from the same history', async () => {
  const main = cloneOf(stuckRemote, 'main-checkout');
  const linked = fresh('linked');
  git(main, 'worktree', 'add', '-q', '-b', 'side', linked);
  assert.equal(await recoverRelease(linked), 'history');
  assert.equal(readRelease(linked, R1).release?.content, recorded);
});

test('on a private workflow remote the history of that remote is read, and never the public one', async () => {
  const dir = cloneOf(stuckRemote, 'private', '-o', 'hb-private');
  const publicRemote = fresh('public.git');
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', publicRemote);
  git(dir, 'remote', 'add', 'origin', publicRemote);
  writeJson(path.join(dir, 'hornbook.json'), { ...readJson(path.join(dir, 'hornbook.json')), workflowRemote: 'hb-private' });
  assert.equal(await recoverRelease(dir), 'history');
  assert.equal(readRelease(dir, R1).release?.content, recorded);

  fs.rmSync(statePath(dir, 'releases', R1), { recursive: true });
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'refs/remotes/hb-private/main');
  git(dir, 'update-ref', '-d', 'refs/remotes/hb-private/main');
  await assert.rejects(recoverRelease(dir), /git fetch hb-private/);
});

for (const [what, file, change] of [
  ['one altered file', 'policy.md', (text) => `${text}altered\n`],
  ['an unreadable release.json', 'release.json', () => '{'],
]) {
  test(`a folder with ${what} in the history is refused and not left behind`, () => {
    const dir = cloneOf(stuckRemote, `altered-${path.parse(file).name}`);
    // The newest commit that holds the folder holds the altered copy; the one after it takes the folder out again.
    git(dir, 'checkout', '-q', 'HEAD~2', '--', folder(R1));
    const target = path.join(dir, folder(R1), file);
    fs.writeFileSync(target, change(fs.readFileSync(target, 'utf8')));
    git(dir, 'add', '-f', '--', folder(R1));
    git(dir, 'commit', '-qm', 'Alter the folder');
    git(dir, 'rm', '-rq', '--', folder(R1));
    git(dir, 'commit', '-qm', 'Take it out');
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sync = hb(dir, 'sync');
    assert.equal(sync.status, 1, sync.stdout);
    assert.match(sync.stderr, /not the content .*active\.json records/);
    assert.equal(exists(path.join(dir, folder(R1))), false);
  });
}

test('a clone with a short history says how to get the rest, and that way works', () => {
  const dir = cloneOf(stuckRemote, 'shallow', '--depth', '1');
  const sync = hb(dir, 'sync');
  assert.equal(sync.status, 1, sync.stdout);
  assert.match(sync.stderr, new RegExp(R1.replaceAll('.', '\\.')));
  assert.match(sync.stderr, /rebuilt release content or lock mismatch/);
  assert.match(sync.stderr, /git fetch --unshallow origin/);
  assert.match(sync.stderr, /hb apply.*gives up the rollback/);
  git(dir, 'fetch', '-q', '--unshallow', 'origin');
  const again = hb(dir, 'sync');
  assert.equal(again.status, 0, again.stderr);
});

test('the hb apply that a stuck clone names takes the release of the manifest', () => {
  const dir = cloneOf(stuckRemote, 'shallow-apply', '--depth', '1');
  const [, command] = /`(hb apply .*?)` to take/.exec(hb(dir, 'sync').stderr);
  const apply = hb(dir, ...command.replace('<host>:<name>', 'claude:test').split(' ').slice(1));
  assert.equal(apply.status, 0, apply.stderr);
  assert.equal(readJson(statePath(dir, 'active.json')).release, R2);
});

for (const [name, args] of [['rollback', ['rollback']], ['activate', ['activate', R1]]]) {
  test(`hb ${name} lists the files to save, and saving just these is enough`, () => {
    const dir = copyOf(saved, savedRemote, `lists-${name}`);
    const r = hb(dir, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).id, R1, 'the JSON stays alone on stdout');
    assert.match(r.stderr, /Setup files to save \(branch main\)/);
    // hb apply would activate the release the person has just left.
    assert.doesNotMatch(r.stderr, /hb apply/);
    assert.match(r.stderr, /commit only the reviewed setup on main.*verify the integration branch.*before pushing/s);
    assert.doesNotMatch(r.stderr, /git push/);
    if (name === 'rollback') assert.match(r.stderr, /the manifest and the lock remain as they were/);
    assert.ok(printed(r.stderr).length > 0, r.stderr);
    runSetupCommands(dir, printed(r.stderr));
    git(dir, 'commit', '-qm', 'Go back');
    assert.ok(held(dir, R1).includes(`${folder(R1)}/release.json`));
    assert.deepEqual(held(dir, R2), []);
  });
}

test('a damaged setup saved here but not pushed gives a working step even after a component changes', () => {
  const dir = copyOf(saved, savedRemote, 'unpushed');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD~1');
  git(`${dir}.git`, 'update-ref', 'refs/heads/main', 'HEAD~1');
  const manifest = path.join(dir, 'hornbook.json'), project = readJson(manifest);
  const policy = path.join(dir, 'other-policy');
  fs.cpSync(project.components.policy.source.path, policy, { recursive: true });
  fs.appendFileSync(path.join(policy, 'policy.md'), '\nA new rule.\n');
  project.components.policy.source.path = 'other-policy';
  writeJson(manifest, project);
  fs.rmSync(path.join(dir, folder(R2), 'policy.md'));
  const sync = hb(dir, 'sync');
  assert.equal(sync.status, 1, sync.stdout);
  const step = /run (git restore [^;,\n]+)|`(hb apply .*?)` to take/.exec(sync.stderr);
  assert.ok(step, sync.stderr);
  if (step[1]) git(dir, ...step[1].split(' ').slice(1));
  else {
    const apply = hb(dir, ...step[2].replace('<host>:<name>', 'claude:test').split(' ').slice(1));
    assert.equal(apply.status, 0, apply.stderr);
  }
  assert.ok(readRelease(dir, R2).release);
  assert.doesNotMatch(sync.stderr, /hb apply/);
});
