import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { MODELS_FILE, modelSets } from '../src/models.mjs';
import { writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ENV = { ...process.env, HB_HOME: path.join(TEST_TMP, 'dh785-home'), ARCHON_HOME: path.join(TEST_TMP, 'dh785-archon'), HB_JEV_LAUNCHER: '', DEEPSEEK_API_KEY: '' };
const EXTERNAL = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };
const probe = {
  onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }), plugins: () => [],
  codexTrusted: () => true, claudeHook: () => null, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null,
};

let n = 0;
// A project whose active release was built from `modelSource` with `builtChecks`, and whose harness.json says `manifest`.
function world({ modelSource, builtChecks = { lint: 'x' }, manifest = {}, override = false }) {
  const dir = path.join(TEST_TMP, `dh785-${++n}`);
  const id = 'fixture-1.0.0';
  const archon = { provider: 'claude', providers: ['claude'], models: { 'hornbook-task': { implement: { provider: 'claude', model: 'opus', effort: 'high' } } }, ...(modelSource && { modelSource }) };
  writeJson(path.join(dir, '.harness/active.json'), { release: id });
  writeJson(path.join(dir, `.harness/releases/${id}/release.json`), { id, components: {}, plugins: [], skills: {}, tools: {}, agents: ['claude'], archon });
  writeJson(path.join(dir, `.harness/releases/${id}/archon/hornbook/.shared/checks.json`), builtChecks);
  writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', archon: { provider: 'claude' }, checks: { lint: 'x' }, ...manifest });
  if (override) fs.writeFileSync(path.join(dir, MODELS_FILE), 'default: claude/opus high');
  return dir;
}
const report = (dir) => doctor(dir, { probe, env: ENV, external: EXTERNAL });
const printed = (r) => {
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(' '));
  try { printDoctor(r); } finally { console.log = log; }
  return out;
};
const staleWarning = (r) => r.warnings.find((w) => w.startsWith('harness.json changed since'));

test('AC 1: a release built from a set prints a models line with the source, every set and the override file', () => {
  const line = printed(report(world({ modelSource: 'set:sonnet-only' }))).find((l) => l.startsWith('models:'));
  assert.ok(line, 'a models: line is printed');
  assert.ok(line.includes('set:sonnet-only'), line);
  for (const set of modelSets()) assert.ok(line.includes(set), `${set} in ${line}`);
  assert.ok(line.includes(MODELS_FILE), line);
});

test('AC 2: a release built from workflow-models.yaml names that file as the source', () => {
  const r = report(world({ modelSource: MODELS_FILE }));
  assert.equal(r.models.source, MODELS_FILE);
  assert.ok(printed(r).includes(`models: ${MODELS_FILE}; sets ${modelSets().join(', ')}; override file ${MODELS_FILE}`));
});

test('the default profile is named when the release has no model source', () => {
  assert.equal(report(world({})).models.source, 'default profile');
});

test('AC 3: modelSet is not stale against a release built from workflow-models.yaml, but checks still are', () => {
  assert.equal(staleWarning(report(world({ modelSource: MODELS_FILE, manifest: { modelSet: 'sonnet-only' }, override: true }))), undefined);
  const w = staleWarning(report(world({ modelSource: MODELS_FILE, manifest: { modelSet: 'sonnet-only', checks: { lint: 'y' } }, override: true })));
  assert.match(w, /\(checks\)/);
});

test('AC 4: a modelSet edit against a release built from a set still warns', () => {
  assert.match(staleWarning(report(world({ modelSource: 'set:sonnet-only', manifest: { modelSet: 'claude-only' } }))), /\(modelSet\)/);
  assert.equal(staleWarning(report(world({ modelSource: 'set:sonnet-only', manifest: { modelSet: 'sonnet-only' } }))), undefined);
});

test('a removed workflow-models.yaml exposes the configured modelSet drift', () => {
  const dir = world({ modelSource: MODELS_FILE, manifest: { modelSet: 'sonnet-only' }, override: true });
  assert.equal(staleWarning(report(dir)), undefined);
  fs.rmSync(path.join(dir, MODELS_FILE));
  assert.match(staleWarning(report(dir)), /\(modelSet\)/);
});
