import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { placeStandIn, requireShim } from './stand-in-binary.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { makeProject, task, refine, writeJsonFile } from './backlog-helpers.mjs';
import { buildRelease } from '../src/build.mjs';
import { storeDir } from '../src/util.mjs';
import { validateRelease } from '../src/validate.mjs';
import { spawnSync } from 'node:child_process';
import { preparedProviderReceipt, requirePrepared } from './archon-fixtures.mjs';
import { nodeProgram } from './runtime-fakes.cjs';

const root = new URL('../fixtures/shop-api/', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
const scenarios = JSON.parse(read('scenarios.json'));
const tasks = JSON.parse(read('tasks.json'));
test('scenario contract maps distinct tasks and evidence', () => {
  assert.equal(scenarios.version, 3);
  assert.deepEqual(scenarios.scenarios.map(s => s.id), ['refine', 'deliver', 'refusal', 'workflow', 'gap']);
  assert.deepEqual(new Set(scenarios.scenarios.map(s => s.task)), new Set(tasks.map(t => t.id)));
  for (const s of scenarios.scenarios) {
    assert.deepEqual(Object.keys(s.evidenceRules), s.checks);
    assert.deepEqual(s.allowedBranches, [`hb/task/${s.task}`]);
    assert.equal(s.actors.po, 'human:shop-po');
    assert.match(s.allowedLedger, new RegExp(`Only the task record and receipts for ${s.task}.*Reject other task`));
    for (const rule of [s.evidenceRules.paths.evidence, s.evidenceRules.paths.pass]) {
      assert.match(rule, /hb\/backlog is exempt from the task branch restriction and may advance only for the task record and receipts permitted by allowedLedger/);
      assert.match(rule, /compare the pre-arm and post-arm task branch trees against allowedPaths/);
      assert.match(rule, /inspect every introduced commit against its parent.*even if later reverted/);
      assert.match(rule, /newly created.*recorded main\/claim baseline/);
      assert.match(rule, /remains absent.*no task branch changes/);
      assert.match(rule, /unrelated branch changes are forbidden/);
    }
  }
  assert.match(tasks.find(t => t.id === 'SHOP-1').description, /price\(10, 2\).*20/);
  assert.match(tasks.find(t => t.id === 'SHOP-3').description, /claim.*grooming.*READY/);
  assert.match(scenarios.scenarios.find(s => s.id === 'workflow').instruction, /ARGUMENTS.*one output line/);
  for (const t of tasks) {
    assert.equal(t.baseline, 'main'); assert.equal(t.integration, 'main');
    assert.equal(t.owner, 'human:shop-po'); assert.equal(t.implementer, 'pool:agents');
  }
});
test('seeded gate rejects valid input', () => {
  const command = read('workflows/planted-gate.yaml.template').match(/      (test .*)/)[1];
  assert.equal(spawnSync('bash', ['-c', command], { env: { ...process.env, ARGUMENTS: 'valid' }, windowsHide: true }).status, 1);
});
// The fixture's regression is a Node test file, run with node --test under both runtimes.
test('seeded price regression fails', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // Encode the first letter to exercise URL decoding even in checkouts without spaces.
  const regression = fileURLToPath(new URL('%72egression.test.mjs', root));
  const result = spawnSync(nodeProgram(), ['--test', regression], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /10 !== 20/);
});

test('a corrected copy passes the regression', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'fixed-'));
  fs.writeFileSync(path.join(dir, 'api.mjs'), read('api.mjs').replace('return unitPrice;', 'return unitPrice * quantity;'));
  fs.writeFileSync(path.join(dir, 'regression.test.mjs'), read('regression.test.mjs'));
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(nodeProgram(), ['--test', path.join(dir, 'regression.test.mjs')], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('delivery ledger selects SHOP-1 before launch', () => {
  const { project } = makeProject();
  task(project, ['init', '--prefix', 'SHOP'], { as: 'claude:setup' });
  for (const t of tasks.slice(0, 3)) {
    task(project, ['new', t.title], { as: 'claude:setup' });
    refine(project, t.id, 'claude:setup', { po: t.po, owner: t.owner, implementer: t.implementer, description: t.description });
  }
  task(project, ['delegate', 'SHOP-1', '--role', 'po', '--delegate', 'codex:shop-arm', '--channel', 'fixture PO decisions'], { as: 'human:shop-po' });
  const file = writeJsonFile(TEST_TMP, 'shop-grill.json', { findings: [] });
  task(project, ['record', 'SHOP-1', 'grill', '--file', file], { as: 'claude:reviewer', env: { HB_SESSION: 'review' } });
  task(project, ['ready', 'SHOP-1', '--channel', 'fixture READY'], { as: 'codex:shop-arm' });
  assert.equal(task(project, ['status', 'SHOP-1', '--json']).stage, 'READY');
  for (const id of ['SHOP-2', 'SHOP-3']) assert.notEqual(task(project, ['status', id, '--json']).stage, 'READY');
  assert.equal(task(project, ['next', '--json'], { as: 'codex:shop-arm' }).id, 'SHOP-1');
});

test('echo source passes harness build and its actual node round trips', async (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'echo-'));
  const workflow = path.join(dir, 'workflows/echo/echo.yaml');
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.writeFileSync(workflow, `name: echo
description: Echo a message.
provider: {{provider}}
nodes:
  - id: echo # hb:gate
    bash: |
      printf '%s\\n' "$ARGUMENTS"
`);
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', agents: ['claude'], archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: [] }, components: { policy: { kind: 'policy', source: { type: 'local', path: path.resolve('components/policy') } }, shop: { kind: 'workflows', source: { type: 'local', path: path.join(dir, 'workflows') } } } }));
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  // This offline validator accepts the one-node bash subset used by this fixture.
  const stub = placeStandIn(path.join(storeDir(), 'tools/archon/trial/archon.exe'));
  const shim = path.join(dir, 'validate.cjs');
  fs.writeFileSync(shim, `
const path = require('node:path');
if (path.relative(process.execPath, ${JSON.stringify(stub)}) !== '') return;
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
if (args.length !== 7 || args[0] !== 'validate' || args[1] !== 'workflows' || !['echo', 'planted-gate'].includes(args[2]) || args[3] !== '--cwd' || args[5] !== '--workflow-source' || args[6] !== args[4]) process.exit(1);
const source = fs.readFileSync(args[4] + '/.archon/workflows/hornbook/' + args[2] + '/' + args[2] + '.yaml', 'utf8');
// shortcut: parse only this fixture's YAML grammar; use a full YAML parser for broader workflow forms.
function parse(source) {
  const lines = source.split('\\n');
  function scalar(line, prefix) {
    if (!line?.startsWith(prefix)) throw Error('expected ' + prefix);
    const value = line.slice(prefix.length);
    if (!value || [...value].some(c => !'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .-'.includes(c))) throw Error('invalid plain scalar');
    return value;
  }
  const name = scalar(lines[0], 'name: ');
  const description = scalar(lines[1], 'description: ');
  const provider = scalar(lines[2], 'provider: ');
  if (lines[3] !== 'nodes:' || !lines[4]?.endsWith(' # hb:gate')) throw Error('invalid nodes');
  const id = scalar(lines[4].slice(0, -10), '  - id: ');
  if (lines[5] !== '    bash: |' || lines.at(-1) !== '') throw Error('invalid block');
  const body = lines.slice(6, -1);
  if (!body.length || body.some(line => !line.startsWith('      ') || !line.slice(6).trim() || [...line].some(c => c.charCodeAt(0) < 32))) throw Error('invalid block content');
  return { name, description, provider, id, command: body.map(line => line.slice(6)).join('\\n') };
}
let parsed;
try { parsed = parse(source); } catch (error) { console.error(error.message); process.exit(1); }
if (parsed.name !== args[2] || !['claude', 'codex'].includes(parsed.provider)) process.exit(1);
const command = parsed.command;
const check = spawnSync('bash', ['-n'], { input: command, windowsHide: true });
if (check.status !== 0) { console.error('invalid bash'); process.exit(1); }
process.exit(0);
`);
  const releaseFile = path.join(built.dir, 'release.json');
  const release = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
  release.tools = { ...release.tools, archon: { version: 'trial', bin: { [`${process.platform}-${process.arch}`]: path.basename(stub) } } };
  fs.writeFileSync(releaseFile, JSON.stringify(release));
  const previous = Object.fromEntries(['TMPDIR', 'TEMP', 'TMP', 'NODE_OPTIONS'].map(key => [key, process.env[key]]));
  let validation, rejected, rejectedShell, rejectedYaml;
  try {
    Object.assign(process.env, { TMPDIR: dir, TEMP: dir, TMP: dir, NODE_OPTIONS: requireShim(shim) });
    validation = await validateRelease(built.dir);
    const activation = read('README.md').match(/to `([^`]+)` in the local component/)[1];
    const planted = path.join(dir, activation);
    fs.mkdirSync(path.dirname(planted), { recursive: true });
    fs.writeFileSync(planted, read('workflows/planted-gate.yaml.template'));
    const plantedBuild = await buildRelease(dir, { outDir: path.join(dir, 'planted') });
    const plantedReleaseFile = path.join(plantedBuild.dir, 'release.json');
    const plantedRelease = JSON.parse(fs.readFileSync(plantedReleaseFile, 'utf8'));
    plantedRelease.tools = release.tools;
    fs.writeFileSync(plantedReleaseFile, JSON.stringify(plantedRelease));
    const plantedValidation = await validateRelease(plantedBuild.dir);
    assert.equal(plantedValidation.ok, true, JSON.stringify(plantedValidation.results));
    assert.ok(plantedValidation.results.some(r => r.name === 'archon validate planted-gate' && r.ok), JSON.stringify(plantedValidation.results));
    const renderedGate = fs.readFileSync(path.join(plantedBuild.dir, 'archon/hornbook/planted-gate/planted-gate.yaml'), 'utf8');
    const gateCommand = renderedGate.match(/      (test .*)/)[1];
    assert.equal(spawnSync('bash', ['-c', gateCommand], { env: { ...process.env, ARGUMENTS: 'valid' }, windowsHide: true }).status, 1);
    fs.rmSync(planted);

    const validSource = fs.readFileSync(workflow, 'utf8');
    fs.writeFileSync(workflow, validSource.replace('provider: {{provider}}', 'provider: ['));
    const malformed = await buildRelease(dir, { outDir: path.join(dir, 'malformed') });
    const malformedReleaseFile = path.join(malformed.dir, 'release.json');
    const malformedRelease = JSON.parse(fs.readFileSync(malformedReleaseFile, 'utf8'));
    malformedRelease.tools = release.tools;
    fs.writeFileSync(malformedReleaseFile, JSON.stringify(malformedRelease));
    rejectedYaml = await validateRelease(malformed.dir);
    fs.writeFileSync(workflow, validSource.replace('    bash: |', '    broken: |'));
    const invalid = await buildRelease(dir, { outDir: path.join(dir, 'invalid') });
    const invalidReleaseFile = path.join(invalid.dir, 'release.json');
    const invalidRelease = JSON.parse(fs.readFileSync(invalidReleaseFile, 'utf8'));
    invalidRelease.tools = release.tools;
    fs.writeFileSync(invalidReleaseFile, JSON.stringify(invalidRelease));
    rejected = await validateRelease(invalid.dir);
    fs.writeFileSync(workflow, validSource.replace("printf '%s\\n' \"$ARGUMENTS\"", 'if then'));
    const invalidShell = await buildRelease(dir, { outDir: path.join(dir, 'invalid-shell') });
    const shellReleaseFile = path.join(invalidShell.dir, 'release.json');
    const shellRelease = JSON.parse(fs.readFileSync(shellReleaseFile, 'utf8'));
    shellRelease.tools = release.tools;
    fs.writeFileSync(shellReleaseFile, JSON.stringify(shellRelease));
    rejectedShell = await validateRelease(invalidShell.dir);
    fs.writeFileSync(workflow, validSource);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  const probe = path.join(dir, 'malformed-description/.archon/workflows/hornbook/echo');
  fs.mkdirSync(probe, { recursive: true });
  const renderedSource = fs.readFileSync(path.join(built.dir, 'archon/hornbook/echo/echo.yaml'), 'utf8');
  fs.writeFileSync(path.join(probe, 'echo.yaml'), renderedSource.replace('description: Echo a message.', 'description: ['));
  const malformedDir = path.join(dir, 'malformed-description');
  const description = spawnSync(stub, ['validate', 'workflows', 'echo', '--cwd', malformedDir, '--workflow-source', malformedDir], { env: { ...process.env, NODE_OPTIONS: requireShim(shim) }, encoding: 'utf8', windowsHide: true });
  assert.equal(description.status, 1);
  assert.equal(description.stderr.trim(), 'invalid plain scalar');
  assert.equal(validation.ok, true, JSON.stringify(validation.results));
  assert.ok(rejected.results.some(r => r.name === 'archon validate echo' && !r.ok && r.detail === 'invalid block'), JSON.stringify(rejected.results));
  assert.ok(rejectedYaml.results.some(r => r.name === 'archon validate echo' && !r.ok && r.detail === 'invalid plain scalar'), JSON.stringify(rejectedYaml.results));
  assert.ok(rejectedShell.results.some(r => r.name === 'archon validate echo' && !r.ok && r.detail === 'invalid bash'), JSON.stringify(rejectedShell.results));
  assert.deepEqual(validation.results.filter(r => r.name.startsWith('archon validate')), [{ name: 'archon validate echo', ok: true, detail: '' }]);
  const lock = JSON.parse(fs.readFileSync('hornbook.lock.json', 'utf8')).components.archon;
  const archon = path.join(storeDir({ HB_HOME: process.env.HB_TEST_REAL_HOME }), 'tools/archon', lock.version, lock.assets[`${process.platform}-${process.arch}`]?.name ?? '');
  if (fs.existsSync(archon) && fs.statSync(archon).isFile()) {
    const project = path.join(dir, 'project'); fs.mkdirSync(project);
    const init = spawnSync('git', ['init', '-q', project], { windowsHide: true });
    assert.equal(init.status, 0);
    fs.cpSync(path.join(built.dir, 'archon/hornbook'), path.join(project, '.archon/workflows/hornbook'), { recursive: true });
    const receipt = path.join(process.env.ARCHON_HOME, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    fs.copyFileSync(requirePrepared(preparedProviderReceipt(lock.version), `the Archon ${lock.version} Claude provider receipt`), receipt);
    const validation = spawnSync(archon, ['validate', 'workflows', 'echo', '--cwd', project, '--workflow-source', project], { env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, encoding: 'utf8', windowsHide: true });
    assert.equal(validation.status, 0, validation.stdout + validation.stderr);
    assert.doesNotMatch(validation.stdout + validation.stderr, /\bWARN(ING)?\b/);
  } else t.diagnostic('Pinned Archon unavailable; harness build validation ran, Archon validation unavailable');
  const rendered = fs.readFileSync(path.join(built.dir, 'archon/hornbook/echo/echo.yaml'), 'utf8');
  const command = rendered.match(/    bash: \|\n((?:      .*\n)+)/)[1].replace(/^      /gm, '');
  const message = 'shop: $quoted & distinct';
  const result = spawnSync('bash', ['-c', command], { env: { ...process.env, ARGUMENTS: message }, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${message}\n`);
});
