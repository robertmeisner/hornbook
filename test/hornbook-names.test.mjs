// DH-803: hb reads hornbook.json and hornbook.lock.json, still reads harness.json and harness.lock.json, and a new
// project gets the new names. Every project here is a local folder; the one git base is a local bare repository.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, lockProject } from '../src/build.mjs';
import { addComponent, initProject } from '../src/edit.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { run as runTask } from '../components/backlog/task.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HB = path.join(root, 'bin', 'hb.mjs');
const policy = { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } };
const MANIFEST = { name: 'fixture', version: '1.0.0', checks: { test: 'node -e 0' }, components: { policy } };
// The notice mark is inherited from the hb that launched this test (a run of an old-name project), so it is removed.
const { HB_OLD_NAMES_NOTICED: _mark, ...cleanEnv } = process.env;
const hb = (dir, ...args) => spawnSync(process.execPath, [HB, ...args, '--project', dir], { encoding: 'utf8', windowsHide: true, env: cleanEnv });
const files = (dir) => fs.readdirSync(dir).filter((f) => /^h(arness|ornbook)(\.lock)?\.json$/.test(f)).sort();
let n = 0;

// A project folder holding the given manifest and lock names.
function project(...names) {
  const dir = path.join(TEST_TMP, `p${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) writeJson(path.join(dir, name), name.includes('.lock') ? { components: {} } : MANIFEST);
  return dir;
}

test('AC1: a new project gets hornbook.json and, after a build, hornbook.lock.json and no old file', async () => {
  const dir = project();
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true });
  assert.equal(initProject(dir, { platform: `${process.platform}-${process.arch}` }).manifest, 'created');
  assert.deepEqual(files(dir), ['hornbook.json']);
  writeJson(path.join(dir, 'hornbook.json'), MANIFEST);
  await buildRelease(dir, { outDir: path.join(dir, 'out') });
  assert.deepEqual(files(dir), ['hornbook.json', 'hornbook.lock.json']);
});

test('AC2: an old project builds as before and hb prints move commands on stderr while leaving stdout alone', async () => {
  const old = project('harness.json');
  const fresh = project('hornbook.json');
  await buildRelease(old, { outDir: path.join(old, 'out') });
  await buildRelease(fresh, { outDir: path.join(fresh, 'out') });
  assert.deepEqual(files(old), ['harness.json', 'harness.lock.json']);
  assert.deepEqual(readJson(path.join(old, 'harness.lock.json')), readJson(path.join(fresh, 'hornbook.lock.json')));
  assert.deepEqual(Object.keys(loadManifest(old).components), Object.keys(loadManifest(fresh).components));

  const a = hb(old, 'version');
  const b = hb(fresh, 'version');
  assert.equal(a.status, 0, a.stderr);
  assert.equal(a.stdout, b.stdout);
  assert.equal(b.stderr, '');
  assert.equal(a.stderr.split('\n')[0], 'hb: this project still uses harness.json and harness.lock.json; the new names are hornbook.json and hornbook.lock.json');
  for (const [source, dest] of [['harness.json', 'hornbook.json'], ['harness.lock.json', 'hornbook.lock.json']]) {
    assert.ok(a.stderr.includes(`git ls-files -- ${source}`));
    assert.ok(a.stderr.includes(`test ! -e ${dest} && test ! -L ${dest} && git mv -- ${source} ${dest}`));
    assert.ok(a.stderr.includes(`&& mv -- ${source} ${dest}`));
  }
  assert.match(a.stderr, /hb upgrade --bump patch .*hb doctor/);
  // The notice gives commands only for the old files present.
  fs.rmSync(path.join(old, 'harness.lock.json'));
  const remaining = hb(old, 'version').stderr;
  assert.equal(remaining.split('\n')[0], 'hb: this project still uses harness.json; the new name is hornbook.json');
  assert.doesNotMatch(remaining, /harness\.lock\.json/);
});

test('AC3: a rewrite in an old project writes the old names and makes no hornbook file', async () => {
  const dir = project('harness.json', 'harness.lock.json');
  const lock = fs.readFileSync(path.join(dir, 'harness.lock.json'), 'utf8');
  fs.mkdirSync(path.join(dir, 'mine/s'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'mine/s/SKILL.md'), '---\nname: s\ndescription: x\n---\nmine\n');
  addComponent(dir, 'mine', 'skills', { local: 'mine' });
  assert.ok(readJson(path.join(dir, 'harness.json')).components.mine);
  await lockProject(dir);
  assert.notEqual(fs.readFileSync(path.join(dir, 'harness.lock.json'), 'utf8'), lock);
  assert.deepEqual(files(dir), ['harness.json', 'harness.lock.json']);
});

test('AC4: hb, the task script and the session hook refuse occupied file pairs before writing', async () => {
  const hook = path.join(root, 'components/core/hooks/session-start.mjs');
  for (const [legacy, current, dangling] of [
    ['harness.json', 'hornbook.json', false],
    ['harness.lock.json', 'hornbook.lock.json', false],
    ['harness.json', 'hornbook.json', true],
    ['harness.lock.json', 'hornbook.lock.json', true],
  ]) {
    const dir = project(...new Set(['harness.json', legacy, ...(!dangling ? [current] : [])]));
    if (dangling) fs.symlinkSync(path.join(dir, 'missing'), path.join(dir, current), process.platform === 'win32' ? 'junction' : 'file');
    fs.mkdirSync(path.join(dir, `${current}.backup`));
    const backup = `${current}.backup.1`;
    const before = fs.readdirSync(dir).sort();
    const original = fs.readFileSync(path.join(dir, legacy));
    const { HB_READONLY: _readonly, ...env } = cleanEnv;
    const context = spawnSync(process.execPath, [hook], { cwd: dir, encoding: 'utf8', env: { ...env, CLAUDE_PROJECT_DIR: dir }, windowsHide: true });
    assert.equal(context.status, 0, context.stderr);
    for (const [what, text] of [
      ['hb', hb(dir, 'version').stderr],
      ['hb build', hb(dir, 'build').stderr],
      ['task script', (await runTask(['list'], { project: dir, env: process.env, cwd: dir })).stderr],
      ['hook', JSON.parse(context.stdout).hookSpecificOutput.additionalContext],
    ]) {
      assert.ok(text.includes(`both ${current} and ${legacy} exist`), `${what}: ${text}`);
      if (what === 'hook') {
        assert.match(text, /Park only the non-authoritative entry/);
        assert.ok(text.includes('vacant() { test ! -e "$1" && test ! -L "$1"; }'), text);
        assert.ok(text.includes(`git ls-files -- ${current}\nTracked: vacant ${backup} && git mv -- ${current} ${backup}`), text);
        assert.ok(text.includes(`Else: vacant ${legacy}.backup && mv -- ${legacy} ${legacy}.backup`), text);
      } else {
        assert.match(text, /authoritative entry.*vacant backup path/);
        assert.ok(text.includes(`test ! -e ${backup} && test ! -L ${backup} && git mv -- ${current} ${backup}`), text);
        assert.ok(text.includes(`mv -- ${legacy} ${legacy}.backup`), text);
      }
      assert.match(text, /hb upgrade --bump patch .*hb doctor/);
    }
    assert.notEqual(hb(dir, 'version').status, 0);
    assert.deepEqual(fs.readdirSync(dir).sort(), before);
    assert.deepEqual(fs.readFileSync(path.join(dir, legacy)), original);
    if (dangling) assert.ok(fs.lstatSync(path.join(dir, current)).isSymbolicLink());
  }
  assert.throws(() => loadManifest(project('hornbook.json', 'harness.json')), /both hornbook\.json and harness\.json exist/);
});

test('AC5: a git base whose repository holds only harness.json is still resolved by extends', () => {
  const bare = path.join(TEST_TMP, 'base.git');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  const work = path.join(TEST_TMP, 'base-work');
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  writeJson(path.join(work, 'harness.json'), { name: 'base', version: '1.0.0', components: { policy } });
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'base');
  git(work, 'tag', 'v1.0.0');
  git(TEST_TMP, 'clone', '-q', '--bare', work, bare);
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  for (const name of ['hornbook.json', 'harness.json']) {
    const dir = path.join(TEST_TMP, `ext-${name}`);
    fs.mkdirSync(dir);
    writeJson(path.join(dir, name), { name: 'child', version: '1.0.0', extends: `git:${bare}@1`, checks: MANIFEST.checks });
    assert.ok(loadManifest(dir).components.policy, name);
  }
});

test('init refuses a lone dangling settings entry before writing through it', () => {
  for (const name of ['harness.json', 'hornbook.json']) {
    const dir = project();
    const target = path.join(TEST_TMP, `outside-${n}.json`);
    const link = path.join(dir, name);
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'file');
    const result = hb(dir, 'init');
    assert.notEqual(result.status, 0, result.stdout);
    assert.ok(result.stderr.includes(`cannot read ${name}`), result.stderr);
    assert.match(result.stderr, /Repair the link or park the entry before retrying/);
    assert.ok(result.stderr.includes(`test ! -e ${name}.backup && test ! -L ${name}.backup && mv -- ${name} ${name}.backup`), result.stderr);
    assert.equal(fs.existsSync(target), false);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.deepEqual(fs.readdirSync(dir), [name]);
  }
});

test('updating refuses a lone dangling pin before creating its target or another pin', () => {
  for (const [manifest, pin] of [['hornbook.json', 'harness.lock.json'], ['hornbook.json', 'hornbook.lock.json'], ['harness.json', 'harness.lock.json']]) {
    const dir = project(manifest);
    const target = path.join(TEST_TMP, `outside-${n}.json`);
    const link = path.join(dir, pin);
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'file');
    const result = hb(dir, 'update', '--json');
    assert.notEqual(result.status, 0, result.stdout);
    assert.ok(result.stderr.includes(`cannot read ${pin}`), result.stderr);
    assert.ok(result.stderr.includes(`mv -- ${pin} ${pin}.backup`), result.stderr);
    assert.equal(fs.existsSync(target), false);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.deepEqual(files(dir), [manifest, pin].sort());
  }
});

// The standalone session-start hook checks the pairs before it can call even an older installed task script.
// The installed delegation helper checks project manifests independently of the harness CLI.
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
test('the copies of names.mjs are identical and legacy settings literals are confined to the standalone entry points', () => {
  const copies = ['src/names.mjs', 'components/backlog/lib/names.mjs', 'components/workflows/.shared/names.mjs'];
  const scripts = ['src', 'bin', 'components'].flatMap((d) => walk(path.join(root, d))).filter((f) => f.endsWith('.mjs')).map((f) => path.relative(root, f).split(path.sep).join('/'));
  const literal = /\bharness(?:\.lock)?\.json\b/;
  const allowed = [...copies, 'components/core/hooks/session-start.mjs', 'components/hb-read-guard/skills/hb-delegate/delegate.mjs'];
  const found = scripts.filter((f) => !allowed.includes(f) && fs.readFileSync(path.join(root, f), 'utf8').split('\n').some((l) => !/^\s*\/\//.test(l) && literal.test(l)));
  assert.deepEqual(found, []);
  const [first, ...rest] = copies.map((f) => fs.readFileSync(path.join(root, f)));
  for (const copy of rest) assert.ok(first.equals(copy));
});
