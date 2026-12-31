import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import * as edit from '../src/edit.mjs';
import { parseModels } from '../src/models.mjs';
import { manifestPath } from '../src/names.mjs';
import { readJson } from '../src/util.mjs';

process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'dh813-home-'));
const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const { initProject } = edit;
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
  const r = spawnSync(process.execPath, [HB, 'init', '--json', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stderr.split('\n').filter((l) => l.startsWith('models: '));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\(.+\); to change it, edit "modelSet" in hornbook\.json, then run hb build --bump patch and hb apply$/);
  const { models } = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(models).sort(), ['reason', 'set']);
  assert.ok(lines[0].includes(models.reason));
  assert.ok(lines[0].includes(models.set ?? 'gpt-6.1-terra'));
});

// Codex's saved list as it writes it, cut to the fields hb reads; a string is written as it is, undefined writes no file.
const levels = (...efforts) => efforts.map((effort) => ({ effort, description: effort }));
const TERRA = { slug: 'gpt-6.1-terra', supported_reasoning_levels: levels('low', 'medium', 'high') };
const ASTRA = { slug: 'gpt-6.3-astra', supported_reasoning_levels: levels('low', 'medium', 'high') };
function codexHome(saved) {
  const home = fresh();
  if (saved !== undefined) fs.writeFileSync(path.join(home, 'models_cache.json'), typeof saved === 'string' ? saved : JSON.stringify(saved));
  return home;
}
const DEFAULT = /^models: the default Codex gpt-6\.1-terra builds at high effort and reviews at high effort; hb classes this model as light \(/;
const CHANGE = '; to change it, edit "modelSet" in hornbook.json, then run hb build --bump patch and hb apply';
const lineFor = (auth, saved) => edit.modelsLine(initWith(auth).result.models, 'hornbook.json', { CODEX_HOME: codexHome(saved) });

test('DH-2560: hb init names the building and reviewing model and recommends codex-astra from the saved Codex list', () => {
  const dir = fresh();
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true });
  // Empty account folders and no credential variables: nothing is signed in, so init ends on the Codex default everywhere.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC|CLAUDE|CODEX|OPENAI)/i.test(k)));
  Object.assign(env, { CLAUDE_CONFIG_DIR: fresh(), CODEX_HOME: codexHome({ models: [TERRA, ASTRA] }) });
  const r = spawnSync(process.execPath, [HB, 'init', '--json', '--project', dir], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stderr);
  const line = r.stderr.split('\n').find((l) => l.startsWith('models: '));
  assert.match(line, DEFAULT);
  assert.ok(line.endsWith(`gpt-6.3-astra: hb recommends "modelSet": "codex-astra" (builds at low effort, reviews at medium)${CHANGE}`), line);
  assert.deepEqual(Object.keys(JSON.parse(r.stdout).models).sort(), ['reason', 'set']);
  assert.equal('modelSet' in manifestOf(dir), false, 'a recommendation switches nothing');
});

test('DH-2560: with Codex signed in, a saved list with the model and both efforts gives the recommendation', () => {
  for (const auth of [{ claude: false, codex: true }, { claude: true, codex: true }]) {
    const line = lineFor(auth, { models: [TERRA, ASTRA] });
    assert.match(line, DEFAULT);
    assert.match(line, /hb recommends "modelSet": "codex-astra" \(builds at low effort, reviews at medium\); to change it, edit "modelSet" in hornbook\.json/);
    assert.doesNotMatch(line, /cannot tell/);
  }
});

for (const [name, saved] of [
  ['a saved list without the model', { models: [TERRA] }],
  ['a saved list with the model but not both efforts', { models: [TERRA, { ...ASTRA, supported_reasoning_levels: levels('medium', 'high') }] }],
  ['a saved list with the model and no efforts', { models: [{ slug: ASTRA.slug }] }],
  ['no saved list', undefined],
  ['an unreadable saved list', '{"models": ['],
]) {
  test(`DH-2560: ${name} recommends nothing and says hb cannot tell`, () => {
    const line = lineFor({ claude: false, codex: true }, saved);
    assert.match(line, DEFAULT);
    assert.ok(line.endsWith(`(Codex is signed in; hb cannot tell whether the account offers a newer model)${CHANGE}`), line);
    assert.doesNotMatch(line, /recommend|astra/);
  });
}

test('the recommendation names the model and efforts the recommended set holds', () => {
  const recommended = parseModels('default: codex/gpt-9-nova high\nhornbook-task.implement: codex/gpt-9-nova medium\n', 'a made-up set');
  const line = (...efforts) => edit.modelsLine({ set: null, reason: 'Codex is signed in' }, 'hornbook.json',
    { CODEX_HOME: codexHome({ models: [ASTRA, { slug: 'gpt-9-nova', supported_reasoning_levels: levels(...efforts) }] }) }, recommended);
  const offered = line('medium', 'high');
  assert.ok(offered.endsWith(`offers gpt-9-nova: hb recommends "modelSet": "codex-astra" (builds at medium effort, reviews at high)${CHANGE}`), offered);
  // Without the set's review effort in the saved list there is no recommendation, whatever it says of another model.
  assert.match(line('low', 'medium'), /hb cannot tell whether the account offers a newer model/);
});

test('DH-2560: the Claude-only line is unchanged and never mentions Codex models', () => {
  assert.equal(lineFor({ claude: true, codex: false }, { models: [ASTRA] }), `models: modelSet "sonnet-only" (only Claude Code is signed in)${CHANGE}`);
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
  delete manifest.components; // the fixture harness has no egm to switch off
  fs.writeFileSync(manifestPath(dir), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'README.md'), 'demo\n');
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  assert.equal(built.modelSource, 'set:sonnet-only');
});
