// DH-1038: a project's manifest and the components it names stay inside the folder the release is built in. An overlay
// file key or patch key that would write outside it or reach a prototype is refused at validation; a tool asset name
// must be one file name, checked again from the lock; and a component root or file that is a symbolic link to outside
// its sanctioned tree is refused rather than copied through.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, mergePatch } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { builderTools, hostPlatform, toolDownload } from '../src/tools.mjs';
import { exists, readJson, walk, writeFile, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const PLUGIN = 'sample';
const ID = 'sec-1.0.0';

// A project with a local plugin of regular files and the shipped policy; every test copies or edits its own manifest.
function project(name) {
  const dir = path.join(TEST_TMP, name);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'sec', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' },
    components: {
      [PLUGIN]: { kind: 'plugin', source: { type: 'local', path: 'plugin' } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    },
  });
  writeJson(path.join(dir, 'plugin/.claude-plugin/plugin.json'), { name: PLUGIN, version: '1.0.0' });
  writeFile(path.join(dir, 'plugin/README.md'), 'sample plugin\n');
  return dir;
}
const edit = (dir, change) => {
  const manifest = readJson(path.join(dir, 'harness.json'));
  change(manifest);
  writeJson(path.join(dir, 'harness.json'), manifest);
};
const out = (dir) => path.join(dir, 'out');
const builtDir = (dir) => path.join(out(dir), ID);
const releaseText = (dir) => walk(builtDir(dir)).map((f) => fs.readFileSync(path.join(builtDir(dir), f), 'utf8')).join('\n');

test('an overlay file key that is absolute or holds a .. segment is refused before anything is written', async () => {
  const cases = {
    absolute: (dir, victim) => victim,
    'dot-dot': () => '../../../../victim.json',
  };
  for (const [name, key] of Object.entries(cases)) {
    const dir = project(`overlay-key-${name}`);
    const victim = path.join(dir, 'victim.json');
    writeFile(victim, 'sentinel\n');
    const badKey = key(dir, victim);
    edit(dir, (m) => { m.components[PLUGIN].overlay = { [badKey]: { keep: 1 } }; });
    await assert.rejects(buildRelease(dir, { outDir: out(dir) }), (err) => {
      assert.match(err.message, /^harness\.json: sample: overlay file key /, err.message);
      assert.ok(err.message.includes(badKey), err.message);
      return true;
    }, name);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'sentinel\n', name);
    assert.equal(exists(builtDir(dir)), false, name);
    assert.ok(!releaseText(dir).includes('sentinel'), name);
  }
  // The shipped profile's overlay key stays valid.
  assert.doesNotThrow(() => loadManifest(path.join(root, 'profiles/default')));
});

test('an overlay patch key that names a prototype is refused at any depth, and mergePatch writes own data only', async () => {
  const cases = [
    ['__proto__', '{"__proto__":{"polluted":true}}'],
    ['constructor', '{"constructor":{"prototype":{"polluted":true}}}'],
    ['prototype', '{"prototype":{"polluted":true}}'],
    ['nested', '{"a":{"b":{"__proto__":{"polluted":true}}}}', '__proto__'],
  ];
  for (const [name, json, key = name] of cases) {
    const dir = project(`patch-key-${name}`);
    edit(dir, (m) => { m.components[PLUGIN].overlay = { 'file.json': JSON.parse(json) }; });
    await assert.rejects(buildRelease(dir, { outDir: out(dir) }), (err) => {
      assert.match(err.message, /^harness\.json: sample: overlay\.file\.json/, err.message);
      assert.ok(err.message.includes(`"${key}"`), err.message);
      return true;
    }, name);
    assert.equal(exists(builtDir(dir)), false, name);
    assert.equal({}.polluted, undefined, name);
  }

  // Called directly with a parsed patch, the function still reaches no prototype and keeps null-delete and array replacement.
  const target = JSON.parse('{"a":{"b":1},"list":[1,2]}');
  mergePatch(target, JSON.parse('{"__proto__":{"polluted":true},"a":{"__proto__":{"bad":true},"c":2},"list":[3],"b":null}'));
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.prototype.bad, undefined);
  assert.equal(Object.getPrototypeOf(target), Object.prototype);
  assert.equal(Object.getPrototypeOf(target.a), Object.prototype);
  assert.deepEqual(target, { a: { b: 1, c: 2 }, list: [3] });
});

test('a tool asset name that is not one bare file name is refused at validation and again from a hand-made lock', async () => {
  const platform = hostPlatform();
  for (const [i, name] of ['', 'a/b', 'a\\b', '.', '..', '/abs', 'C:evil'].entries()) {
    const dir = project(`asset-${i}`);
    edit(dir, (m) => {
      m.components.toolsample = { kind: 'tool', source: { type: 'github-release', repo: 'x/y', constraint: '1.0.0' }, assets: { [platform]: name } };
    });
    await assert.rejects(buildRelease(dir, { outDir: out(dir) }), (err) => {
      assert.match(err.message, new RegExp(`^harness\\.json: toolsample: assets\\.${platform} `), err.message);
      return true;
    }, name);
  }
  // toolDownload refuses the lock's name before a release URL or store path is built from it.
  for (const name of ['../escape', 'a/b', '..']) {
    assert.throws(() => toolDownload('archon', { repo: 'x/y', tag: 'v1', version: '1.0.0', assets: { [platform]: { name, sha256: '0' } } }), (err) => {
      assert.match(err.message, new RegExp(`^archon ${platform}: the lock's asset name`), err.message);
      return true;
    }, name);
  }
  // The shipped archon and rtk names still resolve.
  const shipped = builderTools();
  for (const id of ['archon', 'rtk']) {
    const tool = shipped[id];
    const asset = tool.assets[platform];
    assert.ok(asset, `${id} has an asset for this host`);
    const download = toolDownload(id, { repo: tool.source.repo, tag: 'v1', version: '1.0.0', assets: { [platform]: { name: asset, sha256: '0' } } });
    assert.ok(download.url.endsWith(`/v1/${asset}`), download.url);
  }
});

test('a component root through a symlink outside its tree, and a symlinked file, are refused and never copied', async () => {
  const outside = path.join(TEST_TMP, 'outside-plugin');
  writeFile(path.join(outside, 'leak.json'), 'SENTINEL\n');
  writeJson(path.join(outside, '.claude-plugin/plugin.json'), { name: PLUGIN, version: '1.0.0' });

  // A root that is a symbolic link outside the project is refused before it is walked.
  const linkedRoot = project('symlink-root');
  fs.rmSync(path.join(linkedRoot, 'plugin'), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(linkedRoot, 'plugin'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(buildRelease(linkedRoot, { outDir: out(linkedRoot) }), (err) => {
    assert.match(err.message, /^sample: component root .*plugin resolves through a symbolic link to .*outside-plugin/, err.message);
    return true;
  });
  assert.equal(exists(builtDir(linkedRoot)), false);
  assert.ok(!releaseText(linkedRoot).includes('SENTINEL'));

  // A symbolic link below a regular root is refused rather than followed, and its target is never copied.
  const linkedFile = project('symlink-file');
  fs.symlinkSync(path.join(outside, 'leak.json'), path.join(linkedFile, 'plugin/leak.json'), 'file');
  await assert.rejects(buildRelease(linkedFile, { outDir: out(linkedFile) }), (err) => {
    assert.match(err.message, /^sample: .*plugin[\\/]leak\.json is a symbolic link to .*leak\.json; refusing to copy through it/, err.message);
    return true;
  });
  assert.equal(exists(builtDir(linkedFile)), false);
  assert.ok(!releaseText(linkedFile).includes('SENTINEL'));
  assert.equal(fs.readFileSync(path.join(outside, 'leak.json'), 'utf8'), 'SENTINEL\n');
});

test('a component of regular files still builds as before', async () => {
  const dir = project('regular-files');
  const built = await buildRelease(dir, { outDir: out(dir) });
  assert.equal(built.id, ID);
  assert.equal(fs.readFileSync(path.join(built.dir, 'claude', `hb-${PLUGIN}`, 'README.md'), 'utf8'), 'sample plugin\n');
  assert.equal(readJson(path.join(built.dir, 'claude', `hb-${PLUGIN}`, '.claude-plugin/plugin.json')).name, PLUGIN);
});
