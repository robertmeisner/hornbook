// DH-1573: a Pi provider profile launches on the source variable it names alone. The launch sets each Pi vendor's
// child variable from that source before the run's key check, as the preflight already judges it; a missing source
// still refuses before anything starts, and an ambient child value never reaches the run. Every key is synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { toolPath } from '../src/tools.mjs';
import { hashFile, writeFile, writeJson } from '../src/util.mjs';
import { sealRelease } from './release-fixture.mjs';

const platform = `${process.platform}-${process.arch}`;
const ARCHON = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
// The OpenAI vendor is shipped; the Anthropic vendor is the one DH-1564's roster adds, whose child a Claude folder strips.
const VENDORS = {
  openai: { model: 'openai/gpt-test', child: 'OPENAI_API_KEY', source: 'WORK_OPENAI_KEY' },
  anthropic: { model: 'anthropic/claude-test', child: 'ANTHROPIC_API_KEY', source: 'WORK_PI_ANTHROPIC_KEY' },
};
const SOURCE_VALUE = 'synthetic-source-key-7f3a';
const AMBIENT_VALUE = 'synthetic-ambient-key-91c2';

const variant = (model) => `name: demo\nnodes:\n  - id: plan\n    provider: pi\n    model: ${model}\n    prompt: plan\n  - id: final-gate\n    bash: echo ok\n`;

// One Archon stand-in for the file: this node binary, placed by placeStandIn, that answers the run-list reads a launch makes.
const STAND = (() => {
  const root = path.join(TEST_TMP, 'stand');
  const home = path.join(root, 'home');
  process.env.HB_HOME = home;
  const tool = toolPath('archon', ARCHON);
  placeStandIn(tool);
  const shim = path.join(root, 'archon-shim.cjs');
  writeFile(shim, `const sub = process.argv[2]; const out = sub === 'runs' ? '{"runs":[],"total":0}' : sub === 'status' ? '{"runs":[]}' : require('path').basename(process.argv[1] ?? '') === 'project' ? '{"projects":[]}' : '{}'; process.stdout.write(out); process.exit(0);`);
  return { home, nodeOptions: `--require="${shim.replaceAll('\\', '/')}"` };
})();

// A project whose active release carries one runtime-selectable Pi profile on `vendor`.
function project(vendor) {
  const { model, child, source } = VENDORS[vendor];
  const root = fs.mkdtempSync(path.join(TEST_TMP, `pi-${vendor}-`));
  const p = path.join(root, 'p');
  const rel = path.join(p, '.harness/releases/test');
  const pick = { provider: 'pi', model, effort: 'high', key: child };
  const def = {
    id: 'pi', modelClass: 'pi', accounts: { pi: { apiKeyEnv: { [vendor]: { child, source } } } }, providers: ['pi'],
    efforts: { demo: { plan: 'high' } }, models: { demo: { plan: pick } }, gates: { demo: ['final-gate'] }, sessions: { demo: {} }, stepCaps: {},
  };
  writeFile(variantFile(rel, 'pi', 'demo'), variant(model));
  def.variants = { demo: hashFile(variantFile(rel, 'pi', 'demo')) };
  const roster = { runtime: 'profile-selection', failover: false, profiles: [def] };
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  writeJson(path.join(rel, 'release.json'), { id: 'test', gates: { demo: ['final-gate'] }, sessions: { demo: {} }, tools: { archon: ARCHON },
    archon: { provider: 'pi', effort: 'high', models: { demo: { plan: pick } } }, providerProfiles: roster });
  sealRelease(rel);
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeFile(path.join(p, '.archon/workflows/hornbook/demo/demo.yaml'), variant(model));
  return { root, p, child, source };
}

const restores = [];
function withEnv(values) {
  const previous = {};
  for (const [k, v] of Object.entries(values)) { previous[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  restores.push(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
}
afterEach(() => { while (restores.length) restores.pop()(); });

// Everything a launch prints, captured; the function's result or thrown error is returned with it.
function captured(fn) {
  const out = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, stdout: process.stdout.write, stderr: process.stderr.write };
  console.log = console.error = console.warn = (...args) => { out.push(args.join(' ')); };
  process.stdout.write = process.stderr.write = (chunk) => { out.push(String(chunk)); return true; };
  try {
    try { return { result: fn(), output: out }; } catch (error) { return { error, output: out }; }
  } finally {
    Object.assign(console, { log: saved.log, error: saved.error, warn: saved.warn });
    process.stdout.write = saved.stdout;
    process.stderr.write = saved.stderr;
  }
}

const filesUnder = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.join(e.parentPath ?? e.path, e.name)) : [];
const leaks = (files) => files.filter((f) => { const text = fs.readFileSync(f, 'utf8'); return text.includes(SOURCE_VALUE) || text.includes(AMBIENT_VALUE); });

// The launch with `values` in the caller's environment, its output, and every file it wrote, the stand-in's home
// (holding the copied binary) aside; the per-run workflow source is read for leaks and then removed.
function launch(vendor, values) {
  const fixture = project(vendor);
  withEnv({ HB_HOME: STAND.home, NODE_OPTIONS: STAND.nodeOptions, ARCHON_HOME: path.join(fixture.root, 'archon-home'), ...values });
  const run = captured(() => prepareRun(fixture.p, 'demo', '', { noWorktree: true, profile: 'pi' }));
  const source = run.result?.where?.[run.result.where.indexOf('--workflow-source') + 1];
  const written = [...filesUnder(fixture.root), ...(source ? filesUnder(source) : [])];
  const leaked = leaks(written);
  if (source) removeFolder(source);
  return { ...fixture, ...run, written, leaked };
}

const noLeak = (run) => {
  assert.doesNotMatch(run.output.join('\n'), new RegExp(`${SOURCE_VALUE}|${AMBIENT_VALUE}`), 'no key value is printed');
  if (run.result) assert.doesNotMatch(JSON.stringify(run.result.profile), new RegExp(`${SOURCE_VALUE}|${AMBIENT_VALUE}`), 'the profile record carries no key value');
  assert.deepEqual(run.leaked, [], 'no written file carries a key value');
};

for (const vendor of Object.keys(VENDORS)) {
  const { child, source } = VENDORS[vendor];

  test(`pi launch (${vendor}): the source variable alone launches, and the run gets it as ${child}`, () => {
    // The Anthropic vendor's case also has a Claude CLI folder configured: a Pi-only profile has no Claude step, so the
    // folder neither strips the mapped child nor reaches the run's Claude folder variable.
    const folder = vendor === 'anthropic' ? fs.mkdtempSync(path.join(TEST_TMP, 'claude-folder-')) : undefined;
    const values = { [source]: SOURCE_VALUE, [child]: undefined, HB_CLAUDE_CONFIG_DIR: folder };
    const fixture = project(vendor);
    withEnv({ HB_HOME: STAND.home, NODE_OPTIONS: STAND.nodeOptions, ...values });
    const report = preflightReport(fixture.p, 'demo', { noWorktree: true, env: { ...process.env }, auth: () => ({}), profile: 'pi' });
    assert.equal(report.ok, true, report.lines.join('\n'));
    const run = launch(vendor, values);
    assert.equal(run.error, undefined, run.error?.message);
    assert.equal(run.result.env[child], SOURCE_VALUE, 'the child carries the selected source value');
    assert.equal(run.result.profile.id, 'pi');
    if (folder) assert.equal(run.result.env.CLAUDE_CONFIG_DIR, process.env.CLAUDE_CONFIG_DIR, 'the Claude folder is not applied to a Pi-only run');
    noLeak(run);
  });

  test(`pi launch (${vendor}): an unset source refuses, naming it, even with ${child} set, and writes no run`, () => {
    const run = launch(vendor, { [source]: undefined, [child]: AMBIENT_VALUE });
    assert.match(run.error?.message ?? '', new RegExp(`provider profile "pi" is unavailable: the variable ${source} it reads for the Pi vendor ${vendor} is not set`));
    assert.equal(run.result, undefined);
    assert.deepEqual(run.written.filter((f) => /provenance\.json$|[\\/]runs[\\/]/.test(f)), [], 'no run folder or provenance file');
    noLeak(run);
  });

  test(`pi launch (${vendor}): an ambient ${child} that differs is replaced by the source's value`, () => {
    const run = launch(vendor, { [source]: SOURCE_VALUE, [child]: AMBIENT_VALUE });
    assert.equal(run.error, undefined, run.error?.message);
    assert.equal(run.result.env[child], SOURCE_VALUE);
    noLeak(run);
  });
}
