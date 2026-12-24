// `extends: git:` (DH-159): parsing, pins in harness.lock.json, the cache, refresh, upgrade and cycles.
// Every remote is a local bare repository, so no test reaches the network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { BASES_FILE, buildRelease, lockProject } from '../src/build.mjs';
import { loadManifest, parseGitRef } from '../src/manifest.mjs';
import { lockFingerprint } from '../src/resolve.mjs';
import { install, verify } from '../src/project.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { readJson, storeDir, writeFile, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HB = path.join(repoRoot, 'bin', 'hb.mjs');
const component = (name) => path.join(repoRoot, 'components', name);
const LOCK = 'harness.lock.json';
const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const headOf = (repo, rev = 'HEAD') => git(repo, 'rev-parse', `${rev}^{commit}`).trim();
const ref = (bare, constraint = '1.2') => `git:${bare}@${constraint}`;
const lockOf = (dir) => fs.readFileSync(path.join(dir, LOCK), 'utf8');
const hb = (cwd, ...args) => spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env: process.env, windowsHide: true });
const pass = () => ({ ok: true, results: [] });
let n = 0;
let base;
let profiles;

// The store is shared by the file: cache entries are keyed by commit, so one store serves every test.
// Tests that need an empty cache delete cacheRoot() themselves.
const cacheRoot = () => path.join(storeDir(), 'cache', 'git');
const bareOf = (name) => path.join(TEST_TMP, `${name}.git`);

// One git fast-import stream writes a whole history in one process, which keeps fixtures cheap on Windows.
// A commit is { files, tag, branch, from }: its files are written in full, `from` is the 1-based index of an
// earlier commit in the stream or a commit SHA, and a tag is a lightweight ref to the commit.
function fastImport(bare, commits) {
  const stream = commits.map((c, i) => {
    const msg = c.tag ?? 'commit';
    let s = `commit refs/heads/${c.branch ?? 'main'}\nmark :${i + 1}\ncommitter t <t@t> 0 +0000\ndata ${Buffer.byteLength(msg)}\n${msg}\n`;
    if (c.from !== undefined) s += `from ${typeof c.from === 'number' ? `:${c.from}` : c.from}\n`;
    for (const [file, body] of Object.entries(c.files ?? {})) s += `M 100644 inline ${file}\ndata ${Buffer.byteLength(body)}\n${body}\n`;
    if (c.tag) s += `reset refs/tags/${c.tag}\nfrom :${i + 1}\n`;
    return `${s}\n`;
  }).join('');
  execFileSync('git', ['fast-import', '--quiet'], { cwd: bare, input: stream, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
}

// A remote is a bare repository; each commit goes on main unless it names another branch.
function remote(name, commits) {
  const bare = bareOf(name);
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', bare);
  fastImport(bare, commits);
  return bare;
}

// A copy of a remote, so a test can move or delete it without changing the shared fixture.
function copyOf(template, name) {
  fs.cpSync(template, bareOf(name), { recursive: true });
  return bareOf(name);
}

// One more commit on a remote's main, tagged when given: what a base maintainer does after a release.
function advance(bare, files, tag) {
  fastImport(bare, [{ files, tag, from: git(bare, 'rev-parse', 'refs/heads/main').trim() }]);
}

// The shared harness: a policy and one skills component whose files sit in the repository.
const baseHarness = () => ({
  name: 'base',
  version: '1.0.0',
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: component('policy') } },
    base: { kind: 'skills', source: { type: 'local', path: 'skills' } },
  },
});
const baseFiles = (text) => ({
  'harness.json': json(baseHarness()),
  'skills/base-skill/SKILL.md': `---\nname: base-skill\ndescription: x\n---\n${text}\n`,
});

// A project that extends a reference and adds one local skills component.
function project(extendsRef) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  writeFile(path.join(dir, 'mine/my-skill/SKILL.md'), '---\nname: my-skill\ndescription: x\n---\nmine\n');
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture',
    version: '1.0.0',
    extends: extendsRef,
    components: { mine: { kind: 'skills', source: { type: 'local', path: 'mine' } } },
  });
  return dir;
}

before(() => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  base = remote('base', [
    { files: baseFiles('v1.0.0'), tag: 'v1.0.0' },
    { files: baseFiles('v1.2.0'), tag: 'v1.2.0' },
    { files: baseFiles('v1.2.1-rc'), tag: 'v1.2.1-rc.1' },
    { files: baseFiles('v1.3.0'), tag: 'v1.3.0' },
  ]);
  // A repository whose folder holds the shared harness. Its root harness extends a relative path, which a git base may not
  // use; the subpath test never loads the root, and the relative-path test loads nothing else.
  profiles = remote('profiles', [{
    files: {
      'harness.json': json({ name: 'root', version: '1.0.0', extends: '../elsewhere', components: {} }),
      'profiles/default/harness.json': json(baseHarness()),
      'profiles/default/skills/base-skill/SKILL.md': '---\nname: base-skill\ndescription: x\n---\nv0.12.0\n',
    },
    tag: 'v0.12.0',
  }]);
});

test('parseGitRef reads the accepted forms', () => {
  assert.deepEqual(parseGitRef('owner/repo@1.2'), { url: 'https://github.com/owner/repo', constraint: '1.2', path: null });
  assert.deepEqual(parseGitRef('owner/repo@0.12//profiles/default'), { url: 'https://github.com/owner/repo', constraint: '0.12', path: 'profiles/default' });
  assert.deepEqual(parseGitRef('git@host:owner/repo.git'), { url: 'git@host:owner/repo.git', constraint: null, path: null });
  assert.deepEqual(parseGitRef('C:/x/base.git@1.2'), { url: 'C:/x/base.git', constraint: '1.2', path: null });
  assert.deepEqual(parseGitRef('file:///srv/base.git'), { url: 'file:///srv/base.git', constraint: null, path: null });
  assert.deepEqual(parseGitRef('https://host/team//repo@1.2'), { url: 'https://host/team//repo', constraint: '1.2', path: null });
  assert.deepEqual(parseGitRef('/srv/base.git@^1.2'), { url: '/srv/base.git', constraint: '^1.2', path: null });
  // UNC paths, versioned and not, in both separator styles.
  assert.deepEqual(parseGitRef(String.raw`\\server\share\base.git@1.2`), { url: String.raw`\\server\share\base.git`, constraint: '1.2', path: null });
  assert.deepEqual(parseGitRef(String.raw`\\server\share\base.git`), { url: String.raw`\\server\share\base.git`, constraint: null, path: null });
  assert.deepEqual(parseGitRef('//server/share/base.git'), { url: '//server/share/base.git', constraint: null, path: null });
  assert.deepEqual(parseGitRef('//server/share/base.git@1.2//profiles/x'), { url: '//server/share/base.git', constraint: '1.2', path: 'profiles/x' });
});

test('parseGitRef refuses what the rules name, and its message never repeats the text', () => {
  const refused = [
    '../base.git@1.2',
    'owner/repo@',
    'alice@host:owner/repo.git',
    'owner/repo//profiles',
    'https://host/team//repo',
    'owner/repo@1.2//',
    'owner/repo@1.2//../x',
    'owner/repo@1.2///etc',
    'owner/repo@1.2//C:/x',
    'https://user:NOTASECRET@example.invalid/repo',
    'https://user:NOTASECRET@example.invalid/repo@1.2',
    'https://user:NOTASECRET@example.invalid/repo@1.2//profiles',
    'ssh://git@host/repo.git',
    '//server/share//base.git',
    String.raw`\\server\share\base.git@1.2//..`,
    'https://example.invalid/repo@1.2?x=1',
    'https://example.invalid/repo@1.2#frag',
  ];
  for (const text of refused) {
    assert.throws(() => parseGitRef(text, 'harness.json'), (err) => err.message.startsWith('harness.json: git reference ')
      && !err.message.includes(text) && !err.message.includes('NOTASECRET'), text);
  }
});

test('a harness.json may not write bases by hand', () => {
  const dir = project();
  writeJson(path.join(dir, 'harness.json'), { name: 'x', version: '1.0.0', bases: {}, components: {} });
  assert.throws(() => loadManifest(dir), /bases is written by hb/);
});

test('the newest stable 1.2.x tag is pinned under bases, and its content is what gets built', async () => {
  const dir = project(ref(base));
  const { lock } = await lockProject(dir);
  const commit = headOf(base, 'v1.2.0');
  assert.deepEqual(lock.bases, { [ref(base)]: { version: '1.2.0', tag: 'v1.2.0', commit } });
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(readJson(path.join(dir, LOCK)).bases, lock.bases);
  const built = await buildRelease(dir);
  assert.match(fs.readFileSync(path.join(built.dir, 'skills/base-skill/SKILL.md'), 'utf8'), /v1\.2\.0/);
  assert.deepEqual(readJson(path.join(built.dir, BASES_FILE)), lock.bases);
});

test('a subpath loads that folder\'s harness.json at the pinned commit, and the lock entry keeps the subpath', async () => {
  const reference = `git:${profiles}@0.12//profiles/default`;
  const dir = project(reference);
  const { lock } = await lockProject(dir);
  assert.deepEqual(lock.bases[reference], { version: '0.12.0', tag: 'v0.12.0', commit: headOf(profiles, 'v0.12.0') });
  const built = await buildRelease(dir);
  assert.match(fs.readFileSync(path.join(built.dir, 'skills/base-skill/SKILL.md'), 'utf8'), /v0\.12\.0/);
});

test('without a version the newest stable tag is taken, and HEAD when there is none', async () => {
  const ahead = remote('ahead', [
    { files: baseFiles('1.0.0'), tag: 'v1.0.0' },
    { files: { 'notes.md': 'later\n' } },
  ]);
  const { lock: tagged } = await lockProject(project(`git:${ahead}`));
  assert.deepEqual(tagged.bases[`git:${ahead}`], { version: '1.0.0', tag: 'v1.0.0', commit: headOf(ahead, 'v1.0.0') });
  const rc = remote('rc-only', [{ files: baseFiles('rc'), tag: 'v2.0.0-rc.1' }]);
  const { lock: head } = await lockProject(project(`git:${rc}`));
  assert.deepEqual(head.bases[`git:${rc}`], { version: headOf(rc).slice(0, 12), tag: null, commit: headOf(rc) });
});

test('a caret range is not a version: no stable release matches', async () => {
  await assert.rejects(lockProject(project(ref(base, '^1.2'))), /no stable release matches \^1\.2/);
});

test('a version that is gone is refused with the newest one there is', async () => {
  for (const gone of ['1.1.0', '2']) {
    await assert.rejects(lockProject(project(ref(base, gone))), (err) => {
      assert.ok(err.message.includes(`no stable release matches ${gone}`), err.message);
      assert.match(err.message, /newest stable version there is 1\.3\.0/);
      return true;
    });
  }
  const untagged = remote('no-stable', [{ files: baseFiles('rc'), tag: 'v2.0.0-rc.1' }]);
  await assert.rejects(lockProject(project(ref(untagged, '2'))), /no stable release matches 2$/);
});

test('a credential-bearing URL is refused, and no token reaches the lock or the output', () => {
  const token = 'NOTASECRET-7f3a';
  const dir = project(`git:https://user:${token}@example.invalid/repo@1.2`);
  const r = hb(dir, 'build', '--project', dir);
  assert.notEqual(r.status, 0);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(token));
  assert.equal(fs.existsSync(path.join(dir, LOCK)), false);
  assert.equal(fs.existsSync(statePath(dir)), false);
});

test('the base is cached at cache/git/<commit>; with the cache a build needs no remote, without it the error names the reference', async () => {
  const bare = copyOf(base, 'offline');
  const dir = project(ref(bare));
  const built = await buildRelease(dir);
  const { bases } = readJson(path.join(dir, LOCK));
  const folder = path.join(cacheRoot(), bases[ref(bare)].commit);
  assert.ok(fs.existsSync(path.join(folder, '.hb-complete')));
  assert.ok(fs.existsSync(path.join(folder, 'harness.json')));
  const saved = lockOf(dir);
  const stamp = fs.statSync(path.join(folder, '.hb-complete')).mtimeMs;
  fs.rmSync(bare, { recursive: true, force: true });
  // The release is rebuilt from the cache alone: a changed content would throw, and an unchanged one reports unchanged.
  const offline = await buildRelease(dir);
  assert.equal(offline.unchanged, true);
  assert.equal(offline.id, built.id);
  assert.equal(lockOf(dir), saved);
  assert.equal(fs.statSync(path.join(folder, '.hb-complete')).mtimeMs, stamp);
  fs.rmSync(cacheRoot(), { recursive: true, force: true });
  await assert.rejects(buildRelease(dir), (err) => err.message.includes(ref(bare)));
  assert.equal(lockOf(dir), saved);
});

test('a build from another working directory gives the same pin and content, also after the cache is deleted', async () => {
  const dir = project(ref(base));
  const contentOf = (built) => readJson(path.join(built.dir, 'release.json')).content;
  // The first build runs from the test's own working directory; the others run from elsewhere.
  const first = await buildRelease(dir);
  const saved = lockOf(dir);
  const here = process.cwd();
  const elsewhere = path.join(TEST_TMP, `elsewhere-${++n}`);
  fs.mkdirSync(elsewhere, { recursive: true });
  process.chdir(elsewhere);
  try {
    // unchanged means the rebuilt content matched the first build's; a different content throws instead.
    const second = await buildRelease(dir);
    assert.equal(second.unchanged, true);
    assert.equal(second.id, first.id);
    assert.equal(contentOf(second), contentOf(first));
    assert.equal(lockOf(dir), saved);
    fs.rmSync(cacheRoot(), { recursive: true, force: true });
    const refetched = await buildRelease(dir);
    assert.equal(refetched.unchanged, true);
    assert.equal(contentOf(refetched), contentOf(first));
    assert.equal(lockOf(dir), saved);
    assert.ok(fs.existsSync(path.join(cacheRoot(), headOf(base, 'v1.2.0'), '.hb-complete')));
  } finally {
    process.chdir(here);
  }
});

test('a newer 1.2.x tag does not move a pin: a build keeps it, and hb update moves it only when asked', async () => {
  const bare = copyOf(base, 'newer');
  const dir = project(ref(bare));
  const first = await buildRelease(dir);
  const saved = lockOf(dir);
  advance(bare, baseFiles('v1.2.1'), 'v1.2.1');
  const again = await buildRelease(dir);
  assert.equal(again.unchanged, true);
  assert.equal(again.id, first.id);
  assert.equal(lockOf(dir), saved);
  const cli = hb(dir, 'update', '--project', dir);
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(JSON.parse(cli.stdout).changes.includes(`~ ${ref(bare)} 1.2.0 -> 1.2.1`), cli.stdout);
  advance(bare, baseFiles('v1.2.2'), 'v1.2.2');
  const named = await lockProject(dir, { refresh: true, only: ['mine'] });
  assert.deepEqual(named.diff, []);
  assert.equal(named.lock.bases[ref(bare)].version, '1.2.1');
  const all = await lockProject(dir, { refresh: true, only: [] });
  assert.ok(all.diff.includes(`~ ${ref(bare)} 1.2.1 -> 1.2.2`), all.diff.join('\n'));
  assert.equal(all.lock.bases[ref(bare)].version, '1.2.2');
});

test('hb upgrade moves a base into a new release, with bases.json holding the pin; a base commit that changes no installed file still makes one', async () => {
  const bare = copyOf(base, 'upgrade');
  const dir = project(ref(bare));
  install(dir, (await buildRelease(dir)).dir);
  advance(bare, { 'README.md': 'docs only\n' }, 'v1.2.1');
  const readme = await upgrade(dir, { validate: pass });
  assert.equal(readme.activated, true);
  assert.deepEqual(readJson(statePath(dir, 'releases', readme.release, BASES_FILE)), {
    [ref(bare)]: { version: '1.2.1', tag: 'v1.2.1', commit: headOf(bare, 'v1.2.1') },
  });
  assert.deepEqual(verify(dir), []);
  advance(bare, baseFiles('v1.2.2'), 'v1.2.2');
  const named = await upgrade(dir, { only: ['mine'], validate: pass });
  assert.equal(named.upToDate, true);
  assert.equal(readJson(path.join(dir, LOCK)).bases[ref(bare)].version, '1.2.1');
  const moved = await upgrade(dir, { validate: pass });
  assert.equal(moved.activated, true);
  assert.equal(readJson(path.join(dir, LOCK)).bases[ref(bare)].version, '1.2.2');
  assert.match(fs.readFileSync(statePath(dir, 'releases', moved.release, 'skills/base-skill/SKILL.md'), 'utf8'), /v1\.2\.2/);
  assert.deepEqual(verify(dir), []);
  const saved = lockOf(dir);
  const held = await upgrade(dir, { validate: pass });
  assert.equal(held.upToDate, true);
  assert.equal(lockOf(dir), saved);
});

test('a harness with no git base has no bases entry, no bases.json, and the same fingerprint', async () => {
  const dir = project();
  writeJson(path.join(dir, 'harness.json'), {
    name: 'local',
    version: '1.0.0',
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: component('policy') } },
      mine: { kind: 'skills', source: { type: 'local', path: 'mine' } },
    },
  });
  const { lock } = await lockProject(dir);
  assert.equal('bases' in lock, false);
  assert.equal(lock.fingerprint, lockFingerprint(lock.components));
  assert.notEqual(lockFingerprint(lock.components, { [ref(base)]: { version: '1.2.0', commit: headOf(base, 'v1.2.0') } }), lock.fingerprint);
  const built = await buildRelease(dir);
  assert.equal(fs.existsSync(path.join(built.dir, BASES_FILE)), false);
});

test('hb sync with an empty cache rebuilds the active release from the pinned commit', async () => {
  const bare = copyOf(base, 'sync');
  const dir = project(ref(bare));
  const built = await buildRelease(dir);
  install(dir, built.dir);
  const saved = lockOf(dir);
  const content = readJson(path.join(built.dir, 'release.json')).content;
  fs.rmSync(statePath(dir, 'releases', built.id), { recursive: true, force: true });
  fs.rmSync(cacheRoot(), { recursive: true, force: true });
  const r = hb(dir, 'sync', '--project', dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readJson(statePath(dir, 'releases', built.id, 'release.json')).content, content);
  assert.equal(lockOf(dir), saved);
});

test('a tagged commit off the default branch is pinned and built from a remote that refuses fetch by SHA', async () => {
  // v1.2.5 sits on maint, which main has left behind: the pin is not reachable from main.
  const bare = remote('offbranch', [
    { files: baseFiles('v1.0.0'), tag: 'v1.0.0' },
    { files: baseFiles('v1.2.5'), tag: 'v1.2.5', branch: 'maint', from: 1 },
    { files: { 'notes.md': 'main moved on\n' } },
  ]);
  git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'false');
  git(bare, 'config', 'uploadpack.allowReachableSHA1InWant', 'false');
  const { lock } = await lockProject(project(ref(bare)));
  const pin = lock.bases[ref(bare)];
  assert.deepEqual(pin, { version: '1.2.5', tag: 'v1.2.5', commit: headOf(bare, 'v1.2.5') });
  assert.notEqual(pin.commit, headOf(bare, 'main'));
  assert.match(fs.readFileSync(path.join(cacheRoot(), pin.commit, 'skills/base-skill/SKILL.md'), 'utf8'), /v1\.2\.5/);
});

test('a git base may extend another git reference; both are pinned and build with the remotes gone', async () => {
  const inner = copyOf(base, 'inner');
  const outer = remote('outer', [{ files: { 'harness.json': json({ name: 'outer', version: '1.0.0', extends: ref(inner) }) }, tag: 'v1.0.0' }]);
  const dir = project(ref(outer, '1'));
  const built = await buildRelease(dir);
  const { bases } = readJson(path.join(dir, LOCK));
  assert.deepEqual(Object.keys(bases).sort(), [ref(outer, '1'), ref(inner)].sort());
  assert.equal(bases[ref(inner)].version, '1.2.0');
  const saved = lockOf(dir);
  fs.rmSync(inner, { recursive: true, force: true });
  fs.rmSync(outer, { recursive: true, force: true });
  // Both links come from the cache: the rebuild matches the first release and its policy comes from the inner base.
  const offline = await buildRelease(dir);
  assert.equal(offline.unchanged, true);
  assert.equal(offline.id, built.id);
  assert.equal(lockOf(dir), saved);
  assert.ok(fs.existsSync(path.join(offline.dir, 'policy.md')));
});

test('a git base may not extend a relative or local path, and the error names the base', async () => {
  const reference = `git:${profiles}@0.12`;
  await assert.rejects(lockProject(project(reference)), (err) => err.message.includes(reference)
    && err.message.includes('a git base may extend only hb:<name> or a git: reference'));
});

test('extends cycles name their links, without a stack overflow, and leave the lock unchanged', async () => {
  const x = path.join(TEST_TMP, `cycle-x-${++n}`);
  const y = path.join(TEST_TMP, `cycle-y-${++n}`);
  writeJson(path.join(x, 'harness.json'), { name: 'x', version: '1.0.0', extends: `../${path.basename(y)}`, components: {} });
  writeJson(path.join(y, 'harness.json'), { name: 'y', version: '1.0.0', extends: `../${path.basename(x)}`, components: {} });
  const xFile = path.join(x, 'harness.json');
  const yFile = path.join(y, 'harness.json');
  await assert.rejects(lockProject(x), { message: `harness.json: extends cycle: ${xFile} -> ${yFile} -> ${xFile}` });
  assert.equal(fs.existsSync(path.join(x, LOCK)), false);

  const aBare = bareOf('cycle-a');
  const bBare = bareOf('cycle-b');
  remote('cycle-a', [{ files: { 'harness.json': json({ name: 'a', version: '1.0.0', extends: ref(bBare), components: {} }) }, tag: 'v1.2.0' }]);
  remote('cycle-b', [{ files: { 'harness.json': json({ name: 'b', version: '1.0.0', extends: ref(aBare), components: {} }) }, tag: 'v1.2.0' }]);
  const dir = project(ref(aBare));
  await assert.rejects(lockProject(dir), { message: `harness.json: extends cycle: ${ref(aBare)} -> ${ref(bBare)} -> ${ref(aBare)}` });
  assert.equal(fs.existsSync(path.join(dir, LOCK)), false);
});

test('locked upgrade refuses an unpinned git base without resolving it', async () => {
  const dir = project(ref(base));
  const manifest = fs.readFileSync(path.join(dir, 'harness.json'));
  await assert.rejects(upgrade(dir, { locked: true }), /missing locked base/);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'harness.json')), manifest);
  assert.equal(fs.existsSync(path.join(dir, LOCK)), false);
});
