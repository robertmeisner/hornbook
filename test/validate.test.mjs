import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { buildRelease } from '../src/build.mjs';
import { toolPath } from '../src/tools.mjs';
import { readJson, run, writeJson } from '../src/util.mjs';
import { validateRelease } from '../src/validate.mjs';
import { placeStandIn, requireShim } from './stand-in-binary.mjs';

const PLATFORM = `${process.platform}-${process.arch}`;
const EXE = path.basename(process.execPath);

const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const TMP_VARS = ['TEMP', 'TMP', 'TMPDIR'];

// validateRelease makes its disposable project in os.tmpdir(), so each call gets a fresh folder under TEST_TMP.
async function validate(releaseDir, runCommand) {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'os-tmp-'));
  const previous = Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]]));
  try {
    for (const v of TMP_VARS) process.env[v] = tmp;
    assert.equal(os.tmpdir(), tmp);
    return await validateRelease(releaseDir, runCommand);
  } finally {
    for (const [v, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[v];
      else process.env[v] = value;
    }
    assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.startsWith('hb-validate-')), []);
  }
}

async function built() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
}

// A release whose default provider is codex and whose step mapping runs on claude. It names the mapped provider only in
// archon.models, not in archon.providers, as a release built from a model set or an older builder does.
async function builtWithMappedProvider() {
  const rel = await built();
  const file = path.join(rel, 'release.json');
  writeJson(file, {
    ...readJson(file),
    tools: { archon: { version: '0.14.0', bin: { [PLATFORM]: EXE } } },
    archon: { provider: 'codex', model: 'gpt-x', effort: 'high', models: { 'fixture-flow': { draft: { provider: 'claude', model: 'x' } } } },
  });
  return rel;
}

// A provider receipt and the executable it records, laid out as Archon installs them: the receipt under
// plugins/installed/coleam00/Archon/plugins and the verified executable beside the receipt tree at plugins/<name>.
function installProvider(base, id, version = '0.14.0') {
  const plugins = path.join(base, PROVIDER_RECEIPTS[0]);
  const exe = path.join(plugins, `archon-provider-${id}`);
  fs.mkdirSync(plugins, { recursive: true });
  fs.writeFileSync(exe, `provider ${id}\n`);
  const dir = path.join(base, ...PROVIDER_RECEIPTS, `provider-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'receipt.json'), {
    schemaVersion: 1, tag: `v${version}`,
    manifest: { schemaVersion: 1, name: `provider-${id}`, executable: `archon-provider-${id}`, kind: 'provider' },
    files: [{ path: `archon-provider-${id}`, sha256: createHash('sha256').update(fs.readFileSync(exe)).digest('hex') }],
    descriptor: { id, protocol: 3 },
  });
}

// A stand-in engine that answers as Archon does for providers it cannot find: it names each missing one and fails. It
// requires the receipt and each of its files, hash-checked in the throwaway home, and records what it found there.
const ENGINE = `const fs = require('fs'), path = require('path'), crypto = require('crypto');
const parts = process.execPath.split(path.sep);
if (parts.includes('tools') && parts.includes('archon')) {
  const home = process.env.ARCHON_HOME ?? '';
  const wanted = (process.env.VALIDATE_PROVIDERS ?? '').split(',').filter(Boolean);
  const problems = [], seeded = [];
  for (const id of wanted) {
    let receipt = null;
    try { receipt = JSON.parse(fs.readFileSync(path.join(home, ...${JSON.stringify(PROVIDER_RECEIPTS)}, 'provider-' + id, 'receipt.json'), 'utf8')); } catch {}
    const files = receipt?.files ?? [];
    const ok = files.length > 0 && files.every((f) => {
      try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(home, ${JSON.stringify(PROVIDER_RECEIPTS[0])}, f.path))).digest('hex') === f.sha256; } catch { return false; }
    });
    if (ok) seeded.push(id); else problems.push("Provider '" + id + "' is not installed. Add it with: archon provider add " + id);
  }
  if (process.env.VALIDATE_EVIDENCE) fs.appendFileSync(process.env.VALIDATE_EVIDENCE, JSON.stringify({ seeded, argv: process.argv.slice(2) }) + '\\n');
  if (problems.length) { fs.writeSync(2, problems.join('\\n') + '\\n'); process.exit(1); }
  process.exit(0);
}
`;

const before = Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]]));
const restored = () => assert.deepEqual(Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]])), before);

test('a release that pins no Archon tool fails validation saying so', async () => {
  const { ok, results } = await validate(await built());
  restored();
  assert.equal(ok, false);
  assert.ok(results.some((r) => r.name === 'install and verify' && r.ok), JSON.stringify(results));
  assert.deepEqual(results.filter((r) => r.name === 'archon validate'), [
    { name: 'archon validate', ok: false, detail: 'the release pins no Archon tool; add an archon tool component to the manifest' },
  ]);
  assert.ok(!results.some((r) => r.name === 'validation' || r.detail.includes('Cannot read properties')), JSON.stringify(results));
});

test('a release that pins an Archon tool missing from the store reports it is not installed', async () => {
  const rel = await built();
  const file = path.join(rel, 'release.json');
  writeJson(file, { ...readJson(file), tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: 'archon' } } } });
  const { ok, results } = await validate(rel);
  restored();
  assert.equal(ok, false);
  assert.deepEqual(results.filter((r) => r.name.startsWith('archon validate')), [
    { name: 'archon validate', ok: false, detail: 'Archon is not installed; run hb tools' },
  ]);
});

// A runner that cannot start `claude`, as on a PATH without it; everything else runs for real.
const missing = (code, message) => (cmd, args, opts) => (cmd === 'claude'
  ? { ok: false, status: null, stdout: '', stderr: '', error: Object.assign(new Error(message), { code }) }
  : run(cmd, args, opts));

async function builtWithPlugin() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'plugin-project-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'plug', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: {
      sample: { kind: 'plugin', source: { type: 'local', path: 'plugin' } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(import.meta.dirname, '../components/policy') } },
    },
  });
  writeJson(path.join(dir, 'plugin/.claude-plugin/plugin.json'), { name: 'sample', version: '1.0.0' });
  return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
}

test('claude missing from the PATH fails every claude step with one named cause', async () => {
  const rel = await builtWithPlugin();
  const { results } = await validate(rel, missing('ENOENT', 'spawn claude ENOENT'));
  restored();
  const steps = results.filter((r) => r.name.startsWith('claude '));
  assert.deepEqual(steps.map((r) => r.name), ['claude plugin validate hb-sample', 'claude session loads plugins and hooks']);
  const cause = 'Claude Code CLI is not installed: claude was not found on the PATH; npm install -g @anthropic-ai/claude-code, or run hb from a shell that has claude on the PATH';
  for (const r of steps) assert.deepEqual([r.ok, r.detail, r.cause], [false, cause, cause]);
  assert.ok(results.filter((r) => !r.name.startsWith('claude ')).every((r) => !r.cause), JSON.stringify(results));
});

test('another start error names the system error and the same advice', async () => {
  const { results } = await validate(await builtWithPlugin(), missing('EACCES', 'spawn claude EACCES'));
  restored();
  const steps = results.filter((r) => r.name.startsWith('claude '));
  assert.equal(steps.length, 2);
  for (const r of steps) assert.equal(r.cause, 'Claude Code CLI is not installed: claude could not be started (spawn claude EACCES); npm install -g @anthropic-ai/claude-code, or run hb from a shell that has claude on the PATH');
});

// DH-1207: the engine offers receipts for the default provider and for the provider a step mapping names. Validation
// seeds both into its throwaway home; seeding only the default left every workflow unvalidatable on its mapped provider.
test('validation seeds the provider a step mapping names, not only the default provider', async () => {
  const base = fs.mkdtempSync(path.join(TEST_TMP, 'engine-home-'));
  for (const id of ['codex', 'claude']) installProvider(base, id);
  const engine = toolPath('archon', { version: '0.14.0', bin: { [PLATFORM]: EXE } });
  fs.mkdirSync(path.dirname(engine), { recursive: true });
  placeStandIn(engine);
  const shim = path.join(base, 'engine-shim.cjs');
  fs.writeFileSync(shim, ENGINE);
  const evidence = path.join(base, 'seeded.jsonl');
  const saved = Object.fromEntries(['ARCHON_HOME', 'NODE_OPTIONS', 'VALIDATE_PROVIDERS', 'VALIDATE_EVIDENCE'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, {
    ARCHON_HOME: base, NODE_OPTIONS: requireShim(shim), VALIDATE_PROVIDERS: 'codex,claude', VALIDATE_EVIDENCE: evidence,
  });
  let result;
  try {
    result = await validate(await builtWithMappedProvider());
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  restored();
  assert.equal(result.ok, true, JSON.stringify(result.results));
  assert.ok(result.results.filter((r) => r.name.startsWith('archon validate')).every((r) => r.ok), JSON.stringify(result.results));
  const seen = fs.readFileSync(evidence, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(seen.length > 0, 'the engine validated at least one workflow');
  for (const { seeded } of seen) assert.deepEqual(seeded, ['codex', 'claude'], JSON.stringify(seen));
});

// DH-1531: the independent checks run up to 4 at a time and report what a one-at-a-time runner reports.
test('plugin and workflow validations overlap, at most 4 at a time, with the sequential results', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'parallel-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const manifest = readJson(path.join(dir, 'harness.json'));
  for (const name of ['alpha', 'beta', 'gamma']) {
    writeJson(path.join(dir, `plugins/${name}/.claude-plugin/plugin.json`), { name, version: '1.0.0' });
    manifest.components[name] = { kind: 'plugin', source: { type: 'local', path: `plugins/${name}` } };
  }
  writeJson(path.join(dir, 'harness.json'), manifest);
  const rel = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  const tool = { version: 'dh-1531', bin: { [PLATFORM]: EXE } };
  fs.mkdirSync(path.dirname(toolPath('archon', tool)), { recursive: true });
  fs.writeFileSync(toolPath('archon', tool), 'stand-in: the fake runner never starts it\n');
  const file = path.join(rel, 'release.json');
  const release = readJson(file);
  writeJson(file, { ...release, tools: { archon: tool } });
  assert.ok(release.plugins.length >= 2 && Object.keys(release.gates).length >= 2, JSON.stringify([release.plugins, release.gates]));

  // One answer per call, the same for both runners: hb-beta and fixture-flow fail, so failures keep their place too.
  const answer = (cmd, args) => {
    if (args.includes('stream-json')) return { ok: true, status: 0, stdout: JSON.stringify({ subtype: 'init', plugins: [{ source: 'hb-alpha@skills-dir' }] }), stderr: '' };
    const bad = args.some((a) => a.endsWith('hb-beta') || a === 'fixture-flow');
    return { ok: !bad, status: bad ? 1 : 0, stdout: bad ? `rejected ${path.basename(args[2])}` : '', stderr: '' };
  };
  const sequential = await validate(rel, (cmd, args) => answer(cmd, args));

  const events = [];
  let inFlight = 0, most = 0;
  const kind = (cmd, args) => (cmd === 'claude' ? (args[0] === 'plugin' ? 'plugin' : 'session') : 'workflow');
  const concurrent = await validate(rel, async (cmd, args) => {
    const call = { kind: kind(cmd, args), start: events.length };
    events.push(call);
    most = Math.max(most, ++inFlight);
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    inFlight--;
    call.end = events.length;
    events.push({ ended: call });
    return answer(cmd, args);
  });
  restored();
  const calls = events.filter((e) => e.kind);
  const overlap = (k) => calls.filter((c) => c.kind === k).some((a, i, all) => all.some((b, j) => j !== i && a.start < b.end && b.start < a.end));
  assert.ok(overlap('plugin'), `two plugin validations overlap: ${JSON.stringify(calls)}`);
  assert.ok(overlap('workflow'), `two workflow validations overlap: ${JSON.stringify(calls)}`);
  assert.ok(most <= 4, `at most 4 calls in flight, saw ${most}`);
  assert.deepEqual(concurrent, sequential);
  assert.equal(sequential.ok, false);
});
