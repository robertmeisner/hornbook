// DH-508: hb apply fails honestly. A nonzero exit with one `hb: ` line for every failure, an overlay that is null or
// named when invalid, and a retry that rebuilds a release no recorded state names instead of forcing a version bump.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject, printApply } from '../src/apply.mjs';
import { buildRelease } from '../src/build.mjs';
import { exists, readJson, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
const remote = path.join(TEST_TMP, 'origin.git');
const PLUGIN = 'sample';
const ID = 'plug-1.0.0';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });

git(TEST_TMP, 'init', '--bare', '-q', remote);

// One committed project with a local plugin (no overlay), the shipped-shaped policy and a bare origin; every test
// copies it and edits its own harness.json.
function template() {
  const dir = path.join(TEST_TMP, 'template');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'remote', 'add', 'origin', remote);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'plug', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: {
      [PLUGIN]: { kind: 'plugin', source: { type: 'local', path: 'plugin' } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    },
  });
  writeJson(path.join(dir, 'plugin/.claude-plugin/plugin.json'), { name: 'sample', version: '1.0.0' });
  writeJson(path.join(dir, 'plugin/file.json'), { keep: 1, other: 2 });
  writeFile(path.join(dir, 'plugin/README.md'), 'sample plugin\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'fixture');
  return dir;
}

const base = template();
const fixture = (name) => {
  const dir = path.join(TEST_TMP, name);
  fs.cpSync(base, dir, { recursive: true });
  return dir;
};
const editManifest = (dir, change) => {
  const manifest = readJson(path.join(dir, 'harness.json'));
  change(manifest);
  writeJson(path.join(dir, 'harness.json'), manifest);
};
const addPolicyLine = (dir) => editManifest(dir, (m) => { m.policy = { append: ['a changed policy line'] }; });
const collision = (dir) => path.join(dir, '.claude/skills/hb-guide/SKILL.md');
const buildDir = (dir) => path.join(dir, '.harness/build', ID);
const releaseDir = (dir) => path.join(dir, '.harness/releases', ID);
const content = (dir) => readJson(path.join(dir, '.harness/releases', ID, 'release.json')).content;
const fakeTools = async () => ({});
const fakeDoctor = () => ({ manual: [] });
// An agent's apply names itself: a first apply creates the ledger, whose first commit needs a name.
const apply = (dir) => applyProject(dir, { installTools: fakeTools, doctor: fakeDoctor, actor: 'claude:test' });
const cli = (dir) => spawnSync(process.execPath, [HB, 'apply', '--as', 'claude:test', '--project', dir], { encoding: 'utf8', windowsHide: true });
// Every file a person owns, without the generated state and the one root file apply may write.
const outside = (dir) => treeHash(dir, walk(dir).filter((f) => !f.startsWith('.harness/') && f !== 'harness.lock.json'));

test('apply exits 1 with one hb: line and writes nothing outside .harness on each kind of failure', () => {
  const refusedDir = fixture('cli-activation-refused');
  writeFile(collision(refusedDir), 'mine\n');
  const beforeRefusal = outside(refusedDir);
  const refused = cli(refusedDir);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^hb: /);
  assert.match(refused.stderr, /collision: \.claude\/skills\/hb-guide\/SKILL\.md/);
  assert.equal(outside(refusedDir), beforeRefusal);
  assert.equal(fs.readFileSync(collision(refusedDir), 'utf8'), 'mine\n');

  const errorDir = fixture('cli-build-error');
  editManifest(errorDir, (m) => { m.components.broken = { kind: 'skills', source: { type: 'local', path: 'missing-component' } }; });
  const beforeError = outside(errorDir);
  const error = cli(errorDir);
  assert.equal(error.status, 1);
  assert.match(error.stderr, /^hb: /);
  assert.match(error.stderr, /local component not found/);
  assert.equal(outside(errorDir), beforeError);

  const overlayDir = fixture('cli-invalid-overlay');
  editManifest(overlayDir, (m) => { m.components[PLUGIN].overlay = 'nope'; });
  const beforeOverlay = outside(overlayDir);
  const overlay = cli(overlayDir);
  assert.equal(overlay.status, 1);
  assert.match(overlay.stderr, /^hb: /);
  assert.match(overlay.stderr, new RegExp(`harness\\.json: ${PLUGIN}: overlay`));
  assert.equal(outside(overlayDir), beforeOverlay);
});

test('a plugin with overlay null builds the same release content as overlay {}', async () => {
  const nullDir = fixture('overlay-null');
  const emptyDir = fixture('overlay-empty');
  editManifest(nullDir, (m) => { m.components[PLUGIN].overlay = null; });
  editManifest(emptyDir, (m) => { m.components[PLUGIN].overlay = {}; });
  assert.equal((await apply(nullDir)).id, ID);
  assert.equal((await apply(emptyDir)).id, ID);
  assert.equal(content(nullDir), content(emptyDir));
});

test('manifest validation names the component and overlay before any build output, and a null patch still deletes a key', async () => {
  const cases = {
    string: 'nope',
    number: 7,
    array: [],
    'value string': { 'file.json': 'nope' },
    'value null': { 'file.json': null },
  };
  for (const [name, overlay] of Object.entries(cases)) {
    const dir = fixture(`bad-overlay-${name.replaceAll(' ', '-')}`);
    editManifest(dir, (m) => { m.components[PLUGIN].overlay = overlay; });
    await assert.rejects(apply(dir), new RegExp(`harness\\.json: ${PLUGIN}: overlay`), name);
    assert.equal(exists(buildDir(dir)), false, name);
  }
  const patchedDir = fixture('overlay-patch');
  editManifest(patchedDir, (m) => { m.components[PLUGIN].overlay = { 'file.json': { keep: null } }; });
  const built = await buildRelease(patchedDir);
  assert.deepEqual(readJson(path.join(built.dir, 'claude', `hb-${PLUGIN}`, 'file.json')), { other: 2 });
});

test('apply removes and rebuilds a never-activated release at the same version', async () => {
  // A refused activation leaves the build and the installed release behind.
  const refusedDir = fixture('replace-refused-activation');
  writeFile(collision(refusedDir), 'mine\n');
  await assert.rejects(apply(refusedDir), /activation refused/);
  assert.ok(exists(buildDir(refusedDir)) && exists(releaseDir(refusedDir)));
  fs.rmSync(collision(refusedDir));
  const before = content(refusedDir);
  addPolicyLine(refusedDir);
  const lines = [];
  const log = console.log;
  let result;
  try {
    console.log = (line) => lines.push(line);
    result = await apply(refusedDir);
    printApply(result);
  } finally { console.log = log; }
  assert.equal(result.replaced, ID);
  assert.match(lines.join('\n'), new RegExp(`Replaced never-activated ${ID}\\.`));
  const rebuilt = content(refusedDir);
  assert.notEqual(rebuilt, before);
  assert.equal(readJson(path.join(buildDir(refusedDir), 'release.json')).content, rebuilt);
});

test('apply replaces only a build folder left by hb build, and ignores unrelated run records', async () => {
  const builtDir = fixture('replace-build-only');
  await buildRelease(builtDir);
  const before = readJson(path.join(buildDir(builtDir), 'release.json')).content;
  addPolicyLine(builtDir);
  const built = await apply(builtDir);
  assert.equal(built.replaced, ID);
  const rebuilt = readJson(path.join(buildDir(builtDir), 'release.json')).content;
  assert.notEqual(rebuilt, before);
  assert.equal(readJson(path.join(releaseDir(builtDir), 'release.json')).content, rebuilt);

  const runsDir = fixture('replace-unrelated-runs');
  writeFile(collision(runsDir), 'mine\n');
  await assert.rejects(apply(runsDir), /activation refused/);
  fs.rmSync(collision(runsDir));
  addPolicyLine(runsDir);
  writeFile(path.join(runsDir, '.harness/runs.jsonl'), '{"run":"00000000-0000-4000-8000-000000000000","release":"other-9.9.9","workflow":"harness-task","verdict":"passed"}\n');
  const runs = await apply(runsDir);
  assert.equal(runs.replaced, ID);
  assert.equal(readJson(path.join(buildDir(runsDir), 'release.json')).content, readJson(path.join(releaseDir(runsDir), 'release.json')).content);
});

test('a manifest name that would escape the release folders is refused and removes nothing', async () => {
  const dir = fixture('name-traversal');
  editManifest(dir, (m) => { m.name = '../../../victim'; });
  const victim = path.join(TEST_TMP, 'victim-1.0.0');
  writeFile(path.join(victim, 'keep.txt'), 'keep\n');
  await assert.rejects(apply(dir), /harness\.json: name must not contain a path separator/);
  assert.equal(fs.readFileSync(path.join(victim, 'keep.txt'), 'utf8'), 'keep\n');
});

test('a release any recorded state names, or whose state is unreadable, is never discarded', async () => {
  const states = {
    'active release': (d) => writeJson(path.join(d, '.harness/active.json'), { release: ID, history: [] }),
    history: (d) => writeJson(path.join(d, '.harness/active.json'), {
      release: 'other-1.0.0',
      history: [
        { release: 'other-1.0.0', action: 'activate', from: ID, at: '2026-11-10T00:00:00.000Z' },
        { release: ID, action: 'rollback', from: 'other-1.0.0', at: '2026-11-10T00:00:00.000Z' },
      ],
    }),
    'pending target': (d) => writeJson(path.join(d, '.harness/pending.json'), { target: ID, files: {} }),
    'ledger release': (d) => writeJson(path.join(d, '.harness/ledger.json'), { release: ID, files: {}, preexisting: {}, reused: {} }),
    'run record': (d) => writeFile(path.join(d, '.harness/runs.jsonl'), `{"run":"11111111-1111-4111-8111-111111111111","release":"${ID}","workflow":"harness-task","verdict":"passed"}\n`),
    'malformed active.json': (d) => writeFile(path.join(d, '.harness/active.json'), '{not json\n'),
    'malformed run line': (d) => writeFile(path.join(d, '.harness/runs.jsonl'), 'not json\n'),
  };
  for (const [name, state] of Object.entries(states)) {
    const dir = fixture(`keep-${name.replaceAll(/[ .]/g, '-')}`);
    writeFile(collision(dir), 'mine\n');
    await assert.rejects(apply(dir), /activation refused/, name);
    fs.rmSync(collision(dir));
    addPolicyLine(dir);
    state(dir);
    const result = cli(dir);
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, /^hb: /, name);
    assert.match(result.stderr, /already exists with different content; bump the version/, name);
    assert.ok(exists(buildDir(dir)), name);
    assert.ok(exists(releaseDir(dir)), name);
  }
});
