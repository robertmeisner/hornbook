// hb validate --domain (DH-1617): the domain check runs the domain's tests, builds a release in a scratch project that
// extends the domain folder, and hands that release to the release check, stubbed here so no Archon or Claude runs.
// The domain is a copy of fixtures/domain-2d-game extending a local base folder: no network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateDomain } from '../src/domain-validate.mjs';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const HB = path.join(REPO, 'bin', 'hb.mjs');
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, ...IDENTITY }, windowsHide: true });
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const json = (data) => `${JSON.stringify(data, null, 2)}\n`;

// The offline base: the shipped policy component and one skill.
const BASE = path.join(TEST_TMP, 'base');
write(path.join(BASE, 'hornbook.json'), json({
  name: 'base',
  version: '1.0.0',
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components', 'policy') } },
    base: { kind: 'skills', source: { type: 'local', path: 'skills' } },
  },
}));
write(path.join(BASE, 'skills/base-skill/SKILL.md'), '---\nname: base-skill\ndescription: x\n---\nbase-skill\n');

let n = 0;
// A committed copy of the fixture whose extends names the offline base; `change` edits the copy before the commit.
function domain(change = () => {}) {
  const dir = path.join(TEST_TMP, `domain-${++n}`);
  fs.cpSync(path.join(REPO, 'fixtures/domain-2d-game'), dir, { recursive: true });
  const file = path.join(dir, 'hornbook.json');
  const manifest = { ...JSON.parse(fs.readFileSync(file, 'utf8')), extends: BASE };
  change(dir, manifest);
  write(file, json(manifest));
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'domain');
  return dir;
}

// The stub release check: records each folder it was given and passes.
function stub() {
  const calls = [];
  const check = async (dir) => { calls.push({ dir, release: fs.existsSync(path.join(dir, 'release.json')) }); return { ok: true }; };
  return { calls, check };
}

// Runs the check and asserts it left nothing behind: no new hb- entry in the temporary folder and a clean domain copy.
async function checked(dir, check) {
  const tmp = os.tmpdir();
  const hbEntries = () => fs.readdirSync(tmp).filter((e) => e.startsWith('hb-'));
  const before = hbEntries();
  const result = await validateDomain(dir, { checkRelease: check });
  assert.deepEqual(hbEntries(), before, 'the run left an hb- entry in the temporary folder');
  assert.equal(git(dir, 'status', '--porcelain', '--ignored'), '', 'the run wrote into the domain folder');
  return result;
}

test('a passing domain: its tests pass, its release builds and the release check gets the built folder', async () => {
  const dir = domain();
  const { calls, check } = stub();
  const r = await checked(dir, check);
  assert.equal(r.ok, true, JSON.stringify(r, null, 2));
  assert.equal(r.domain, dir);
  assert.equal(r.release, '2d-game-0.1.0');
  assert.deepEqual(r.results.map((x) => [x.name, x.ok]), [['domain tests', true], ['build', true], ['release check', true], ['version tag', true]]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].release, true, 'the release check was not given a folder holding release.json');
  assert.equal(path.basename(calls[0].dir), '2d-game-0.1.0');
});

// The version tag result of a run on dir; tags and commits never change the domain folder's working tree.
async function versionTag(dir) {
  const r = await checked(dir, stub().check);
  return { ok: r.ok, step: r.results.find((x) => x.name === 'version tag') };
}
// A second commit on dir, so a tag on the first one names an earlier commit.
const commitAgain = (dir) => { write(path.join(dir, 'notes.md'), 'later\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'later'); };
const atVersion = (version) => domain((d, m) => { m.version = version; });

test('a version not raised fails the version tag step: its tag on an earlier commit, or a newer tag, is named', async () => {
  const earlier = atVersion('0.1.0');
  git(earlier, 'tag', 'v0.1.0');
  commitAgain(earlier);
  const newer = atVersion('0.1.0');
  git(newer, 'tag', '-a', 'v0.2.0', '-m', 'newer');
  for (const [dir, tag] of [[earlier, 'v0.1.0'], [newer, 'v0.2.0']]) {
    const { ok, step } = await versionTag(dir);
    assert.equal(ok, false);
    assert.equal(step.ok, false, step.detail);
    assert.match(step.detail, new RegExp(`${tag.replace(/\./g, '\\.')}\\b`));
    assert.match(step.detail, /raise version in hornbook\.json/);
  }
});

test('a raised version passes the version tag step and names the tag to make', async () => {
  const dir = atVersion('0.1.1');
  git(dir, 'tag', 'v0.1.0');
  git(dir, 'tag', 'v0.1.0-rc.1');
  git(dir, 'tag', '0.9.0');
  const { ok, step } = await versionTag(dir);
  assert.equal(ok, true, step.detail);
  assert.match(step.detail, /tag v0\.1\.1\b/);
});

test('a first release and a re-check of the tagged commit pass the version tag step', async () => {
  const first = atVersion('0.1.0');
  const tagged = atVersion('0.1.0');
  git(tagged, 'tag', '-a', 'v0.1.0', '-m', 'release');
  const results = [await versionTag(first), await versionTag(tagged)];
  for (const { ok, step } of results) assert.equal(ok, true, step.detail);
  assert.match(results[0].step.detail, /tag v0\.1\.0\b/);
  assert.match(results[1].step.detail, /v0\.1\.0 already tags the checked commit/);
});

test('a failing tracked test gives a not-ok domain-tests result with its output', async () => {
  const dir = domain((d) => write(path.join(d, 'broken.test.mjs'), "import test from 'node:test';\ntest('sprite-rule-broken', () => { throw new Error('sprite rule broke'); });\n"));
  const r = await checked(dir, stub().check);
  const tests = r.results.find((x) => x.name === 'domain tests');
  assert.equal(r.ok, false);
  assert.equal(tests.ok, false);
  assert.match(tests.detail, /sprite rule broke/);
});

test('a skills component naming a missing folder gives a not-ok build result and no release check', async () => {
  const dir = domain((d, m) => { m.components.art = { kind: 'skills', source: { type: 'local', path: 'missing-art' } }; });
  const { calls, check } = stub();
  const r = await checked(dir, check);
  const build = r.results.find((x) => x.name === 'build');
  assert.equal(r.ok, false);
  assert.equal(r.release, null);
  assert.equal(build.ok, false);
  assert.match(build.detail, /missing-art/);
  assert.equal(calls.length, 0);
});

test('hb validate --domain refuses a folder with no hornbook.json and one outside a Git work tree, exit 1, one line', () => {
  const empty = fs.mkdtempSync(path.join(TEST_TMP, 'no-manifest-'));
  const loose = fs.mkdtempSync(path.join(TEST_TMP, 'no-git-'));
  write(path.join(loose, 'hornbook.json'), json({ name: 'loose', version: '0.1.0' }));
  // Git looks no higher than the test folder, so a repository around it cannot make the folder a work tree.
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: TEST_TMP };
  for (const [folder, cause] of [[empty, /has no readable hornbook\.json/], [loose, /is not inside a Git work tree/]]) {
    const r = spawnSync(process.execPath, [HB, 'validate', '--domain', folder], { cwd: TEST_TMP, encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trimEnd().split('\n').length, 1, r.stderr);
    assert.match(r.stderr, cause);
    assert.match(r.stderr, new RegExp(folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
