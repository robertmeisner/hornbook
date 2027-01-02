import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { initProject } from '../src/edit.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { DEFAULT_LIMITS, resolveLimits } from '../src/limits.mjs';
import { manifestName, manifestPath } from '../src/names.mjs';

const CLI = path.resolve('bin/hb.mjs');
let n = 0;
const project = () => {
  const dir = path.join(TEST_TMP, `dh785-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const manifest = (dir) => manifestPath(dir);

test('AC 1: a new hornbook.json holds the small limits and resolveLimits accepts them', () => {
  const dir = project();
  initProject(dir);
  const { limits } = JSON.parse(fs.readFileSync(manifest(dir), 'utf8'));
  assert.deepEqual(limits, { runUsd: 10, stepUsd: 5, dayUsd: 25 });
  assert.deepEqual(resolveLimits(limits), { ...DEFAULT_LIMITS, runUsd: 10, stepUsd: 5, dayUsd: 25 });
});

test('AC 2: an existing hornbook.json is left byte for byte unchanged', () => {
  const dir = project();
  const own = '{"name":"mine","version":"2.0.0",\n  "extends":"hb:default"}';
  fs.writeFileSync(manifest(dir), own);
  assert.equal(initProject(dir).manifest, 'exists');
  assert.equal(fs.readFileSync(manifest(dir), 'utf8'), own);
});

// DH-3173: the plugin's own commands and skills are 74 files that no workflow reads.
test('a new hornbook.json leaves the egm plugin switched off, and hb component enable egm switches it on', () => {
  const dir = project();
  initProject(dir);
  const own = () => JSON.parse(fs.readFileSync(manifest(dir), 'utf8')).components;
  const enabled = () => loadManifest(dir, { offline: true }).components.egm.enabled;
  assert.deepEqual(own(), { egm: { enabled: false } });
  assert.equal(enabled(), false);
  const on = spawnSync(process.execPath, [CLI, 'component', 'enable', 'egm', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(on.status, 0, on.stderr);
  assert.deepEqual(own(), { egm: { enabled: true } });
  assert.equal(enabled(), true);
});

test('AC 3: hb init prints one stderr line with the limits and how to raise them, only when it wrote the file', () => {
  const dir = project();
  const init = () => spawnSync(process.execPath, [CLI, 'init', '--project', dir], { encoding: 'utf8', windowsHide: true });
  const lines = (r) => r.stderr.split('\n').filter((l) => l.startsWith('spend limits:'));
  const first = init();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(lines(first).length, 1);
  assert.match(lines(first)[0], /Claude.*Codex.*tokens.*estimates.*countEstimates/);
  assert.ok(lines(first)[0].startsWith(`spend limits: $10 a run, $5 a step, $25 a day; to raise them, edit limits in ${manifestName(dir)}, then run hb build --bump patch and hb apply`));
  assert.deepEqual(lines(init()), []);
});

test('AC 4: the defaults are unchanged', () => {
  assert.deepEqual(DEFAULT_LIMITS, { runUsd: 30, runTokens: 400000000, stepUsd: 10, dayUsd: 1000, dayTokens: 4000000000, countEstimates: false, deriveStepCaps: true });
});

test('apply announces limits only when it creates the manifest', () => {
  const dir = project();
  const apply = () => spawnSync(process.execPath, [CLI, 'apply', '--project', dir, '--as', 'human:test'], { encoding: 'utf8', windowsHide: true });
  const lines = (r) => r.stderr.split('\n').filter((l) => l.startsWith('spend limits:'));
  const initDir = project();
  const init = spawnSync(process.execPath, [CLI, 'init', '--project', initDir], { encoding: 'utf8', windowsHide: true });
  const expected = lines(init).map((line) => line.replace(manifestName(initDir), manifestName(dir)));
  assert.equal(expected.length, 1);
  assert.deepEqual(lines(apply()), expected);
  assert.deepEqual(lines(apply()), []);
});
