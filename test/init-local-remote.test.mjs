// DH-1050: hb init --local-remote prepares a new project's origin itself: a bare with main as its default branch, the
// current commit published as main and tracked, and the setup actor in integration.allow. A detached HEAD is refused
// before anything is made, and an origin that already exists is never re-created, re-pointed or pushed to.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { hasUnmanagedOriginPushTarget, initProject, localRemotePath } from '../src/edit.mjs';
import { manifestPath } from '../src/names.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const HB = path.join(REPO, 'bin/hb.mjs');
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const home = path.join(TEST_TMP, 'init-local-remote-home');
const savedHome = process.env.HB_HOME;
let n = 0;

before(() => { process.env.HB_HOME = home; });
after(() => {
  if (savedHome === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = savedHome;
});

const project = () => {
  const dir = path.join(TEST_TMP, `init-local-remote-${++n}`, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const identify = (dir) => {
  sh(dir, 'config', 'user.name', 'Test');
  sh(dir, 'config', 'user.email', 'test@example.com');
};
const commit = (dir) => {
  fs.writeFileSync(path.join(dir, 'README.md'), '# project\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'first');
};
const setup = (dir, ...args) => spawnSync(process.execPath, [HB, ...args, '--project', dir], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: home, GIT_ALLOW_PROTOCOL: 'file' } });
const allowEntry = (actor) => ({ allow: [{ target: 'main', actors: [actor] }] });
const publicOrigin = /^warn: origin could be public[.].*hb\/backlog.*hb\/task\/\*.*Check access.*before hb apply or ledger setup[.] .*private remote before hb apply.*hb guide getting-started#a-private-workflow-remote[.]$/m;
const hosted = 'https://fixture-user:fixture-password@example.invalid/project.git';

test('Windows setup accepts a verified root alias and refuses a nested folder or missing identity', (t) => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  identify(dir);
  commit(dir);
  const alias = path.join(path.dirname(dir), 'alias');
  fs.symlinkSync(dir, alias, 'junction');
  const nested = path.join(dir, 'nested');
  fs.mkdirSync(nested);
  const options = { platform: 'win32-x64', localRemote: true, as: 'codex:dh-coordinator', probe: () => ({}) };
  // Simulate an Apple Silicon host even when the suite runs on x64.
  t.mock.property(process, 'arch', 'arm64');
  t.mock.property(process, 'platform', 'win32');
  // Windows can retain the caller's spelling even after realpath.
  const real = fs.realpathSync;
  t.mock.method(fs, 'realpathSync', (file, ...args) => file === alias ? alias : real(file, ...args));
  assert.throws(() => initProject(nested, options), /not its root/);
  const stat = fs.statSync;
  const missing = t.mock.method(fs, 'statSync', (file, opts) => {
    if (file === alias && opts?.bigint) throw new Error('identity unavailable');
    return stat(file, opts);
  });
  assert.throws(() => initProject(alias, options), /not its root/);
  missing.mock.restore();
  assert.equal(sh(dir, 'remote'), '');
  assert.equal(fs.existsSync(manifestPath(dir)), false);
  initProject(alias, options);
  assert.deepEqual(readJson(manifestPath(dir)).integration, allowEntry(options.as));
  const remote = sh(dir, 'remote', 'get-url', 'origin');
  assert.equal(remote, localRemotePath(alias));
  assert.equal(sh(remote, 'rev-parse', '--is-bare-repository'), 'true');
  assert.equal(sh(remote, 'rev-parse', 'main'), sh(dir, 'rev-parse', 'HEAD'));
});

test('AC 1: a lone non-main branch becomes main, is published to a bare origin with main as its default, and --as records integration.allow', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'trunk');
  identify(dir);
  commit(dir);
  const head = sh(dir, 'rev-parse', 'HEAD');
  const r = setup(dir, 'init', '--local-remote', '--as', 'claude:setup');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, publicOrigin);
  const remote = sh(dir, 'remote', 'get-url', 'origin');
  assert.equal(sh(remote, 'rev-parse', '--is-bare-repository'), 'true');
  assert.equal(sh(remote, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.equal(sh(dir, 'branch', '--show-current'), 'main');
  assert.equal(sh(dir, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0], head);
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'origin/HEAD'), 'origin/main');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/main');
  assert.deepEqual(readJson(manifestPath(dir)).integration, allowEntry('claude:setup'));
});

test('a repository with no commit yet still gets a main bare origin and has its lone unborn branch renamed', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'trunk');
  const r = setup(dir, 'init', '--local-remote', '--as', 'claude:setup');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, publicOrigin);
  assert.equal(sh(dir, 'branch', '--show-current'), 'main');
  const remote = sh(dir, 'remote', 'get-url', 'origin');
  assert.equal(sh(remote, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.deepEqual(readJson(manifestPath(dir)).integration, allowEntry('claude:setup'));
});

test('without a commit init says nothing is published and names the commit and the push that make a plain git push work', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  identify(dir);
  const r = setup(dir, 'init', '--local-remote', '--as', 'claude:setup');
  assert.equal(r.status, 0, r.stderr);
  const note = r.stderr.split('\n').filter((l) => /nothing is published yet/.test(l));
  assert.equal(note.length, 1, r.stderr);
  assert.match(note[0], /first commit.*git commit/);
  const push = note[0].match(/git (push -u origin main)\b/)?.[1];
  assert.ok(push, note[0]);
  commit(dir);
  sh(dir, ...push.split(' '));
  fs.appendFileSync(path.join(dir, 'README.md'), 'more\n');
  sh(dir, 'commit', '-qam', 'second');
  sh(dir, 'push', '-q');
  assert.equal(sh(dir, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0], sh(dir, 'rev-parse', 'HEAD'));

  const other = project();
  sh(other, 'init', '-q', '-b', 'main');
  identify(other);
  commit(other);
  const published = setup(other, 'init', '--local-remote', '--as', 'claude:setup');
  assert.equal(published.status, 0, published.stderr);
  assert.doesNotMatch(published.stderr, /published yet|push -u origin/);
});

test('AC 1: an existing origin is neither re-created nor pushed to, and the created manifest still records the main entry', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  identify(dir);
  commit(dir);
  const origin = path.join(TEST_TMP, `init-local-remote-origin-${++n}.git`);
  sh(TEST_TMP, 'init', '--bare', '-q', origin);
  sh(dir, 'remote', 'add', 'origin', origin);
  const refsBefore = sh(origin, 'for-each-ref');
  const r = setup(dir, 'init', '--local-remote', '--as', 'claude:setup');
  assert.equal(r.status, 0, r.stderr);
  // DH-2253: a bare on this machine gets the neutral line naming its folder, not the warning.
  assert.doesNotMatch(r.stderr, publicOrigin);
  assert.equal(r.stderr.match(/^origin is a bare repository on this machine: (.*)[.] Hornbook keeps the hb\/backlog ledger and hb\/task\/\* branches there, as on any origin[.]$/m)?.[1], fs.realpathSync.native(origin));
  assert.deepEqual(sh(dir, 'remote').split('\n'), ['origin']);
  assert.equal(sh(dir, 'remote', 'get-url', 'origin'), origin);
  assert.equal(sh(origin, 'for-each-ref'), refsBefore);
  assert.deepEqual(readJson(manifestPath(dir)).integration, allowEntry('claude:setup'));
});

test('DH-1072: a second, hosted push URL warns on both fresh and repeated init without exposing the URL', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  const bare = localRemotePath(dir);
  sh(TEST_TMP, 'init', '-q', '--bare', bare);
  sh(dir, 'remote', 'add', 'origin', bare);
  sh(dir, 'remote', 'set-url', '--add', '--push', 'origin', bare);
  sh(dir, 'remote', 'set-url', '--add', '--push', 'origin', hosted);

  const fresh = setup(dir, 'init', '--local-remote', '--json');
  const repeat = setup(dir, 'init', '--json');
  for (const [r, manifest] of [[fresh, 'created'], [repeat, 'exists']]) {
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).manifest, manifest);
    assert.match(r.stderr, publicOrigin);
    assert.doesNotMatch(r.stdout + r.stderr, /fixture-user|fixture-password|example\.invalid/);
  }
  assert.equal(repeat.stderr.match(publicOrigin)[0], fresh.stderr.match(publicOrigin)[0]);
});

test('DH-1072: init uses applicable Git URL rewrites for the push destination', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  const bare = localRemotePath(dir);
  sh(TEST_TMP, 'init', '-q', '--bare', bare);
  sh(dir, 'remote', 'add', 'origin', bare);
  const initStderr = () => {
    const r = setup(dir, 'init');
    assert.equal(r.status, 0, r.stderr);
    return r.stderr;
  };

  sh(dir, 'config', `url.${hosted}.pushInsteadOf`, bare);
  assert.match(initStderr(), publicOrigin);
  // An explicit push URL takes precedence over pushInsteadOf, but insteadOf still applies.
  sh(dir, 'remote', 'set-url', '--push', 'origin', pathToFileURL(bare).href);
  sh(dir, 'remote', 'set-url', '--add', '--push', 'origin', path.relative(dir, bare));
  assert.doesNotMatch(initStderr(), publicOrigin);
  sh(dir, 'config', `url.${hosted}.insteadOf`, 'alias:');
  sh(dir, 'config', '--replace-all', 'remote.origin.pushurl', 'alias:');
  assert.match(initStderr(), publicOrigin);
  sh(dir, 'config', '--unset', `url.${hosted}.insteadOf`);
  sh(dir, 'config', `url.${bare}.insteadOf`, 'alias:');
  assert.doesNotMatch(initStderr(), publicOrigin);
});

function managedOrigin() {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  const bare = localRemotePath(dir);
  sh(TEST_TMP, 'init', '-q', '--bare', bare);
  sh(dir, 'remote', 'add', 'origin', bare);
  return { dir, bare };
}

test('DH-1072 F1: init warns when a transport helper handles the managed-looking origin', () => {
  const { dir } = managedOrigin();
  sh(dir, 'config', 'remote.origin.vcs', 'fixture-helper');
  for (const manifest of ['created', 'exists']) {
    const r = setup(dir, 'init', '--json');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).manifest, manifest);
    assert.match(r.stderr, publicOrigin);
  }
});

test('DH-1072 F2: a push URL with a trailing carriage return is not the managed repository', () => {
  const { dir, bare } = managedOrigin();
  const other = `${bare}\r`;
  if (process.platform !== 'win32') sh(TEST_TMP, 'init', '-q', '--bare', other);
  sh(dir, 'config', 'remote.origin.pushurl', other);
  assert.equal(hasUnmanagedOriginPushTarget(dir), true);
});

test('DH-1072 F2: line breaks inside a push URL do not count as separate managed destinations', () => {
  const { dir, bare } = managedOrigin();
  sh(dir, 'config', 'remote.origin.pushurl', `${bare}\n${bare}`);
  assert.equal(hasUnmanagedOriginPushTarget(dir), true);
});

test('DH-1072 F3: Git can reach the managed bare through a home-relative path', () => {
  const { dir, bare } = managedOrigin();
  sh(dir, 'config', 'remote.origin.pushurl', `~/${path.relative(os.homedir(), bare)}`);
  assert.equal(hasUnmanagedOriginPushTarget(dir), false);
});

test('DH-1072 F3: Git can reach the managed bare through a path without the .git suffix', () => {
  const { dir, bare } = managedOrigin();
  sh(dir, 'config', 'remote.origin.pushurl', bare.slice(0, -4));
  assert.equal(hasUnmanagedOriginPushTarget(dir), false);
});

test('DH-1072 F3: Git picks a nested .git repository ahead of the managed bare', () => {
  const { dir, bare } = managedOrigin();
  sh(TEST_TMP, 'init', '-q', '--bare', path.join(bare, '.git'));
  assert.equal(hasUnmanagedOriginPushTarget(dir), true);
});

test('DH-1072 F3: an invalid nested gitfile stops Git before the managed bare', () => {
  const { dir, bare } = managedOrigin();
  fs.writeFileSync(path.join(bare, '.git'), 'invalid gitfile\n');
  assert.equal(hasUnmanagedOriginPushTarget(dir), true);
});

test('an --as records the actor without --local-remote, and an existing manifest is left unchanged', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  identify(dir);
  commit(dir);
  const fresh = setup(dir, 'init', '--as', 'claude:setup');
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.doesNotMatch(fresh.stderr, publicOrigin);
  assert.deepEqual(readJson(manifestPath(dir)).integration, allowEntry('claude:setup'));
  // A second init writes nothing over the manifest it finds, whatever it now holds.
  const manifest = readJson(manifestPath(dir));
  writeJson(manifestPath(dir), { ...manifest, integration: { allow: [{ target: 'main', actors: ['human:pat'] }] } });
  const repeat = setup(dir, 'init', '--as', 'claude:other');
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.doesNotMatch(repeat.stderr, publicOrigin);
  assert.deepEqual(readJson(manifestPath(dir)).integration, allowEntry('human:pat'));
});

test('a malformed --as is refused before anything is written', () => {
  for (const args of [['init', '--local-remote', '--as', 'setup'], ['init', '--as', 'setup']]) {
    const dir = project();
    sh(dir, 'init', '-q', '-b', 'main');
    identify(dir);
    commit(dir);
    const r = setup(dir, ...args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /^hb: init refused, nothing written: --as must be <host>:<name>, such as claude:setup, not "setup"$/m);
    assert.equal(fs.existsSync(manifestPath(dir)), false);
    assert.throws(() => sh(dir, 'remote', 'get-url', 'origin'));
    assert.equal(fs.existsSync(localRemotePath(dir)), false);
  }
});

test('a detached HEAD is refused before the store folder or anything else is made, naming the branch command', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  identify(dir);
  commit(dir);
  sh(dir, 'checkout', '-q', '--detach');
  const r = setup(dir, 'init', '--local-remote', '--as', 'claude:setup');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /detached HEAD; run git switch -c main .*then hb init --local-remote/);
  assert.equal(fs.existsSync(manifestPath(dir)), false);
  assert.throws(() => sh(dir, 'remote', 'get-url', 'origin'));
  assert.equal(fs.existsSync(localRemotePath(dir)), false);
});
