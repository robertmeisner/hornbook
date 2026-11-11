import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, run, writeJson } from '../src/util.mjs';
import { validateRelease } from '../src/validate.mjs';

const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const TMP_VARS = ['TEMP', 'TMP', 'TMPDIR'];

// validateRelease makes its disposable project in os.tmpdir(), so each call gets a fresh folder under TEST_TMP.
function validate(releaseDir, runCommand) {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'os-tmp-'));
  const previous = Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]]));
  try {
    for (const v of TMP_VARS) process.env[v] = tmp;
    assert.equal(os.tmpdir(), tmp);
    return validateRelease(releaseDir, runCommand);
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

const before = Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]]));
const restored = () => assert.deepEqual(Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]])), before);

test('a release that pins no Archon tool fails validation saying so', async () => {
  const { ok, results } = validate(await built());
  restored();
  assert.equal(ok, false);
  assert.ok(results.some((r) => r.name === 'install and verify' && r.ok), JSON.stringify(results));
  assert.deepEqual(results.filter((r) => r.name === 'archon validate'), [
    { name: 'archon validate', ok: false, detail: 'the release pins no Archon tool; add an archon tool component to harness.json' },
  ]);
  assert.ok(!results.some((r) => r.name === 'validation' || r.detail.includes('Cannot read properties')), JSON.stringify(results));
});

test('a release that pins an Archon tool missing from the store reports it is not installed', async () => {
  const rel = await built();
  const file = path.join(rel, 'release.json');
  writeJson(file, { ...readJson(file), tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: 'archon' } } } });
  const { ok, results } = validate(rel);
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
  const { results } = validate(rel, missing('ENOENT', 'spawn claude ENOENT'));
  restored();
  const steps = results.filter((r) => r.name.startsWith('claude '));
  assert.deepEqual(steps.map((r) => r.name), ['claude plugin validate hb-sample', 'claude session loads plugins and hooks']);
  const cause = 'Claude Code CLI is not installed: claude was not found on the PATH; npm install -g @anthropic-ai/claude-code, or run hb from a shell that has claude on the PATH';
  for (const r of steps) assert.deepEqual([r.ok, r.detail, r.cause], [false, cause, cause]);
  assert.ok(results.filter((r) => !r.name.startsWith('claude ')).every((r) => !r.cause), JSON.stringify(results));
});

test('another start error names the system error and the same advice', async () => {
  const { results } = validate(await builtWithPlugin(), missing('EACCES', 'spawn claude EACCES'));
  restored();
  const steps = results.filter((r) => r.name.startsWith('claude '));
  assert.equal(steps.length, 2);
  for (const r of steps) assert.equal(r.cause, 'Claude Code CLI is not installed: claude could not be started (spawn claude EACCES); npm install -g @anthropic-ai/claude-code, or run hb from a shell that has claude on the PATH');
});
