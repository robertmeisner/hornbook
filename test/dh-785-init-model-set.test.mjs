import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { initProject } from '../src/edit.mjs';
import { manifestPath } from '../src/names.mjs';
import { readJson } from '../src/util.mjs';

process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'dh813-home-'));
const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const OFF = { claude: false, codex: false };
const fresh = () => fs.mkdtempSync(path.join(TEST_TMP, 'dh813-'));
const initWith = (auth, dir = fresh()) => ({ dir, result: initProject(dir, { probe: () => auth }) });
const manifestOf = (dir) => readJson(manifestPath(dir));

test('AC 1: only Claude signed in writes modelSet sonnet-only', () => {
  const { dir, result } = initWith({ claude: true, codex: false });
  assert.equal(manifestOf(dir).modelSet, 'sonnet-only');
  assert.equal(result.models.set, 'sonnet-only');
  assert.match(result.models.reason, /only Claude Code is signed in/);
});

test('AC 2: Codex signed in, alone or with Claude, or nothing signed in, writes no modelSet', () => {
  for (const auth of [{ claude: false, codex: true }, { claude: true, codex: true }, OFF]) {
    const { dir, result } = initWith(auth);
    assert.equal('modelSet' in manifestOf(dir), false, JSON.stringify(auth));
    assert.equal(result.models.set, null);
  }
  assert.match(initWith(OFF).result.models.reason, /no coding tool is signed in/);
});

test('AC 3: hb init prints one models: line on stderr and the JSON carries models', () => {
  const dir = fresh();
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true });
  // The CLI cannot inject a probe, so assert the shape, not the machine's choice.
  const r = spawnSync(process.execPath, [HB, 'init', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stderr.split('\n').filter((l) => l.startsWith('models: '));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\(.+\); to change it, edit "modelSet" in hornbook\.json, then run hb build --bump patch and hb apply$/);
  const { models } = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(models).sort(), ['reason', 'set']);
  assert.ok(lines[0].includes(models.reason));
  assert.ok(lines[0].includes(models.set ?? 'gpt-6.1-terra'));
});

test('AC 4: an existing harness.json is not probed and stays byte for byte the same', () => {
  const dir = fresh();
  const file = path.join(dir, 'harness.json');
  fs.writeFileSync(file, '{"name":"mine",  "version":"1.0.0"}\n');
  const before = fs.readFileSync(file);
  const result = initProject(dir, { probe: () => assert.fail('the probe must not run') });
  assert.equal(result.manifest, 'exists');
  assert.equal('models' in result, false);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('DoD 2: a release built from an init-written Claude-only hornbook.json reports modelSource set:sonnet-only', async () => {
  const { dir } = initWith({ claude: true, codex: false });
  const manifest = manifestOf(dir);
  assert.equal(manifest.modelSet, 'sonnet-only');
  // Keep the init-written selection while replacing the remote default profile with local workflow fixtures.
  manifest.extends = path.resolve(import.meta.dirname, 'fixtures/models');
  fs.writeFileSync(manifestPath(dir), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'README.md'), 'demo\n');
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  assert.equal(built.modelSource, 'set:sonnet-only');
});
