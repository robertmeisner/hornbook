// DH-933: the shipped provider table (claude, codex, pi), vendors a project adds to pi in its manifest, the Pi route to OpenAI,
// and the key checks at launch, in the preflight and in hb doctor. Stand-ins only: no key, network, provider or real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { installTools, launchEnv, runEnv } from '../src/archon.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { buildRelease, builderIdentity } from '../src/build.mjs';
import { nextSteps, doctorProbe } from '../src/doctor.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { PROVIDER_TABLE, applyModels, parseModels, parseNodes, providerTable, resolveModels } from '../src/models.mjs';
import { toolPath } from '../src/tools.mjs';
import { git, readJson, walk, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
const SENTINEL = `sk-dh933-sentinel-${process.pid}`;
const HB = 'HB_CLAUDE_CONFIG_DIR';
// Every test passes its environment itself or sets what it needs, so a key in the calling shell changes no result.
delete process.env.OPENAI_API_KEY;
const HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
process.env.HB_HOME = HOME;

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const pi = (model, key = 'OPENAI_API_KEY', effort = 'high') => ({ provider: 'pi', model, effort, ...(key && { key }) });
const OPUS = { provider: 'claude', model: 'opus', effort: 'high' };
const OWNER = [
  'default: pi/openai/gpt-6.1-terra',
  ...['hornbook-task.review', 'hornbook-groom.grill-risk', 'hornbook-groom.grill-structure', 'hornbook-adjudicate.propose', 'hornbook-recheck.review'].map((k) => `${k}: pi/openai/gpt-6.2-sol xhigh`),
  '',
].join('\n');

// A copy of the fixture project with harness.json patched and, when given, a workflow-models.yaml.
function project({ providers, agents = ['claude', 'codex', 'pi'], models } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'providers-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const m = readJson(path.join(dir, 'harness.json'));
  m.agents = agents;
  if (providers !== undefined) m.providers = providers;
  writeJson(path.join(dir, 'harness.json'), m);
  if (models !== undefined) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}
const build = async (dir) => (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
const flowOf = (rel) => read(path.join(rel, 'archon/hornbook/fixture-flow/fixture-flow.yaml'));
// What a rendered node holds, by id: its provider, model, effort and the pi line.
const nodeFacts = (text) => {
  const { lines, nodes } = parseNodes(text);
  const value = (n, name) => { const k = n.keys.find((x) => x.name === name); return k && lines[k.line].slice(lines[k.line].indexOf(':') + 1).trim(); };
  return Object.fromEntries(nodes.filter((n) => n.ai).map((n) => [n.id, { provider: value(n, 'provider'), model: value(n, 'model'), effort: value(n, 'effort'), retry: value(n, 'retry'), pi: value(n, 'pi'), keys: n.keys.map((k) => k.name) }]));
};

test('the shipped table has claude, codex and pi, and a project adds vendors to pi only', () => {
  assert.deepEqual(Object.keys(PROVIDER_TABLE), ['claude', 'codex', 'pi']);
  assert.deepEqual(PROVIDER_TABLE.pi.keys, { openai: 'OPENAI_API_KEY' });
  assert.deepEqual(PROVIDER_TABLE.pi.unsupported, ['hooks', 'agents', 'sandbox', 'settingSources', 'plugins', 'mcp', 'allowed_tools', 'denied_tools', 'fallbackModel', 'maxBudgetUsd']);
  assert.deepEqual(PROVIDER_TABLE.pi.nodeLines, ['pi: { enableExtensions: false }']);
  const table = providerTable({ providers: { pi: { keys: { openrouter: 'OPENROUTER_API_KEY', local: null } } } });
  assert.deepEqual(table.pi.keys, { openai: 'OPENAI_API_KEY', openrouter: 'OPENROUTER_API_KEY', local: null });
  assert.deepEqual([table.pi.unsupported, table.pi.nodeLines], [PROVIDER_TABLE.pi.unsupported, PROVIDER_TABLE.pi.nodeLines]);
  assert.deepEqual([table.claude, table.codex], [PROVIDER_TABLE.claude, PROVIDER_TABLE.codex]);
  // The shipped table is not changed by a project's vendors.
  assert.deepEqual(PROVIDER_TABLE.pi.keys, { openai: 'OPENAI_API_KEY' });
});

test("AC 2: the owner's mapping builds every shipped workflow on pi, with the node line, the effort and the key", () => {
  const manifest = loadManifest(REPO);
  const dir = path.join(REPO, 'components/workflows');
  const workflows = Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
  const models = resolveModels(parseModels(OWNER, 'workflow-models.yaml'), workflows, manifest.archon, [...manifest.agents, 'pi']);
  const sol = new Set(['hornbook-task.review', 'hornbook-groom.grill-risk', 'hornbook-groom.grill-structure', 'hornbook-adjudicate.propose', 'hornbook-recheck.review']);
  let steps = 0;
  for (const [w, nodes] of Object.entries(models)) {
    const built = nodeFacts(applyModels(workflows[w], nodes, manifest.archon.provider));
    for (const [id, got] of Object.entries(nodes)) {
      steps += 1;
      const model = sol.has(`${w}.${id}`) ? 'openai/gpt-6.2-sol' : 'openai/gpt-6.1-terra';
      assert.deepEqual([got.provider, got.model, got.key], ['pi', model, 'OPENAI_API_KEY'], `${w}.${id}`);
      if (sol.has(`${w}.${id}`)) assert.equal(got.effort, 'xhigh', `${w}.${id}`);
      const node = parseNodes(workflows[w]).nodes.find((n) => n.id === id);
      const b = built[id];
      assert.deepEqual([b.provider, b.model, b.pi], ['pi', JSON.stringify(model), '{ enableExtensions: false }'], `${w}.${id}`);
      // A loop node takes no effort line, because Archon ignores it there.
      assert.equal(b.effort, node.loop ? undefined : got.effort, `${w}.${id}`);
      // Nor a retry: Archon 0.14.0 refuses on_error: all on a loop node, so implement keeps only the pi line.
      assert.equal(b.retry, node.loop ? undefined : '{ max_attempts: 3, on_error: all, delay_ms: 60000 }', `${w}.${id}`);
      assert.deepEqual(b.keys.filter((k) => PROVIDER_TABLE.pi.unsupported.includes(k)), [], `${w}.${id} keeps no key pi cannot load`);
    }
  }
  assert.ok(steps > sol.size, `${steps} steps`);
});

test('AC 2: a built release lists pi, records each pick key as a variable name, and renders the pi node line', async () => {
  const rel = await build(project({ models: 'default: pi/openai/gpt-6.1-terra\nreview: pi/openai/gpt-6.2-sol xhigh\n' }));
  const release = readJson(path.join(rel, 'release.json'));
  assert.deepEqual(release.archon.providers, ['claude', 'pi']);
  assert.deepEqual(release.archon.models['fixture-flow'], {
    plan: pi('openai/gpt-6.1-terra'),
    build: pi('openai/gpt-6.1-terra'),
    review: pi('openai/gpt-6.2-sol', 'OPENAI_API_KEY', 'xhigh'),
    'review-security': pi('openai/gpt-6.1-terra'),
  });
  const facts = nodeFacts(flowOf(rel));
  const { keys, ...review } = facts['review-r1'];
  assert.deepEqual(review, { provider: 'pi', model: '"openai/gpt-6.2-sol"', effort: 'xhigh', retry: '{ max_attempts: 3, on_error: all, delay_ms: 60000 }', pi: '{ enableExtensions: false }' });
  assert.equal(facts.build.retry, undefined, 'Archon 0.14.0 refuses on_error: all on a loop step');
  assert.deepEqual(keys.filter((k) => k === 'skills' || k === 'hooks'), []);
  assert.equal(facts.build.effort, undefined, 'a loop node takes no effort');
  assert.equal(facts.build.pi, '{ enableExtensions: false }');
  // The Claude-only skills line is dropped on a pi step and the skill is named in words.
  assert.doesNotMatch(flowOf(rel), /#hb-claude|skills:/);
  assert.match(flowOf(rel), /Use the x skill\./);
});

test('AC 2: a vendor pi does not name, an unknown provider and a model with a slash on claude are refused before the agents check', async () => {
  const d = 'default: claude/opus high\n';
  const cases = [
    [`${d}plan: pi/gemini/x\n`, /workflow-models\.yaml:2: plan: unknown vendor gemini for provider pi; it has openai/],
    [`${d}plan: pi/gpt-6.1-terra\n`, /:2: plan: value must be <provider>\/<vendor>\/<model>/],
    [`${d}plan: pi\n`, /:2: plan: value must be <provider>\/<model>/],
    [`${d}plan: claude/a/b\n`, /:2: plan: value must be <provider>\/<model>/],
    [`${d}plan: gemini/x\n`, /:2: plan: unknown provider gemini; use claude, codex, pi/],
    [`${d}plan: pi/openai/x/\n`, /:2: plan: invalid model or trailing content: x\//],
    [`${d}plan: pi/openai/x huge\n`, /:2: plan: unknown effort huge/],
  ];
  for (const [models, reason] of cases) {
    await assert.rejects(build(project({ models, agents: ['claude'] })), reason, models);
    await assert.rejects(build(project({ models })), reason, models);
  }
  await assert.rejects(build(project({ models: `${d}plan: pi/openai/x\n`, agents: ['claude'] })), /:2: plan: provider pi is not in the manifest's agents/);
});

test('AC 3: a pi step that keeps an unsupported node key fails the build naming workflow, node, line, key and provider', () => {
  const flow = (key, mark = '') => `name: w\nnodes:\n  - id: a\n    ${mark}${key}: x\n    prompt: hi\n`;
  const mapping = (line) => parseModels(`${line}\n`, 'workflow-models.yaml');
  const archon = { effort: 'high' };
  for (const key of PROVIDER_TABLE.pi.unsupported) {
    assert.throws(() => resolveModels(mapping('default: pi/openai/m'), { w: flow(key) }, archon, ['pi']), {
      message: `w: node a keeps ${key}: on line 4, which Pi cannot load; workflow-models.yaml:1: default maps it to pi. Mark the line #hb-claude or map the node to claude`,
    }, key);
    // Marked for Claude, the line is dropped on a step that does not run on Claude.
    const marked = resolveModels(mapping('default: pi/openai/m'), { w: flow(key, '#hb-claude ') }, archon, ['pi']);
    assert.doesNotMatch(applyModels(flow(key, '#hb-claude '), marked.w, 'claude'), new RegExp(`${key}:`), key);
  }
  // skills is not on pi's list, but it is on Codex's, and the Codex message is unchanged.
  resolveModels(mapping('default: pi/openai/m'), { w: flow('skills') }, archon, ['pi']);
  assert.throws(() => resolveModels(mapping('default: codex/m'), { w: flow('skills') }, archon, ['codex']), /w: node a keeps skills: on line 4, which Codex cannot load; workflow-models\.yaml:1: default maps it to codex/);
  // The same node on claude keeps every key.
  resolveModels(mapping('default: claude/opus'), { w: flow('hooks') }, archon, ['claude']);
});

test('AC 1: a project adds a stand-in vendor and a keyless one to pi with no change to hb, and the build records each pick', async () => {
  const providers = { pi: { keys: { acme: 'ACME_API_KEY', lmstudio: null } } };
  const models = 'default: claude/opus high\nplan: pi/acme/org/model:v1 medium\nreview: pi/lmstudio/qwen3-8b\nreview-security: pi/openai/gpt-6.1-terra\n';
  const rel = await build(project({ providers, models }));
  const picks = readJson(path.join(rel, 'release.json')).archon.models['fixture-flow'];
  assert.deepEqual(picks.plan, { provider: 'pi', model: 'acme/org/model:v1', effort: 'medium', key: 'ACME_API_KEY' });
  assert.deepEqual(picks.review, { provider: 'pi', model: 'lmstudio/qwen3-8b', effort: 'high' });
  assert.equal(picks['review-security'].key, 'OPENAI_API_KEY');
  assert.equal(nodeFacts(flowOf(rel))['review-r2'].model, '"lmstudio/qwen3-8b"');
  // Without the project's vendor the same mapping is refused, so the vendor comes from the manifest and not from hb.
  await assert.rejects(build(project({ models })), /:2: plan: unknown vendor acme for provider pi; it has openai/);
});

test('AC 1: manifest loading fails for each bad providers entry naming the provider and the field', () => {
  const load = (providers) => loadManifest(project({ providers }));
  const cases = [
    [{ gemini: { keys: { a: null } } }, /harness\.json: providers\.gemini is not a provider that takes vendors; use pi/],
    [{ claude: { keys: {} } }, /providers\.claude is not a provider that takes vendors/],
    [{ pi: { keys: {}, unsupported: [] } }, /providers\.pi\.unsupported is not a setting/],
    [{ pi: { keys: {}, nodeLines: [] } }, /providers\.pi\.nodeLines is not a setting/],
    [{ pi: {} }, /providers\.pi\.keys must be an object/],
    [{ pi: null }, /providers\.pi must be an object/],
    [{ pi: { keys: { openai: 'MY_KEY' } } }, /providers\.pi\.keys\.openai: openai is shipped with OPENAI_API_KEY; a project cannot give it another variable/],
    [{ pi: { keys: { openai: null } } }, /providers\.pi\.keys\.openai: openai is shipped with OPENAI_API_KEY/],
    [{ pi: { keys: { Acme: 'ACME_API_KEY' } } }, /providers\.pi\.keys\.Acme: vendor name must match/],
    [{ pi: { keys: { 'a_b': 'A_KEY' } } }, /providers\.pi\.keys\.a_b: vendor name must match/],
    [{ pi: { keys: { acme: 'acme_key' } } }, /providers\.pi\.keys\.acme: the variable must be null or a name matching/],
    [{ pi: { keys: { acme: 5 } } }, /providers\.pi\.keys\.acme: the variable must be null or a name matching/],
    [{ pi: { keys: { acme: '' } } }, /providers\.pi\.keys\.acme: the variable must be null or a name matching/],
    [[], /providers must be an object/],
  ];
  for (const [providers, reason] of cases) assert.throws(() => load(providers), reason, JSON.stringify(providers));
  // Stating the shipped variable again is allowed, and a vendor named like an inherited property is only a vendor.
  assert.deepEqual(load({ pi: { keys: { openai: 'OPENAI_API_KEY', constructor: null } } }).providers, { pi: { keys: { openai: 'OPENAI_API_KEY', constructor: null } } });
});

test('AC 1: providers of a base manifest and of the project that extends it merge by provider and vendor', () => {
  const dir = project({ providers: { pi: { keys: { second: 'SECOND_API_KEY' } } } });
  const base = path.join(dir, 'base');
  writeJson(path.join(base, 'harness.json'), { name: 'base', version: '1.0.0', providers: { pi: { keys: { first: 'FIRST_API_KEY', second: 'OLD_KEY' } } }, components: {} });
  const m = readJson(path.join(dir, 'harness.json'));
  writeJson(path.join(dir, 'harness.json'), { ...m, extends: './base' });
  assert.deepEqual(loadManifest(dir).providers, { pi: { keys: { first: 'FIRST_API_KEY', second: 'SECOND_API_KEY' } } });
});

// --- the environment a run gets ---

const MISSING = (name) => `${name} is not set; this release runs AI steps that need it. Set it in your environment, not in a file`;
const releaseOf = (models, provider = 'claude') => ({ archon: { provider, models } });
const openai = releaseOf({ w: { a: pi('openai/gpt-6.1-terra'), b: pi('openai/gpt-6.2-sol', 'OPENAI_API_KEY', 'xhigh') } });

test('AC 4: runEnv refuses a release that needs a key variable when it is unset or empty, and names the variable only', () => {
  const env = { PATH: '/bin', OPENAI_API_KEY: SENTINEL };
  assert.equal(runEnv(openai, env), env, 'the environment is returned as it is');
  for (const value of [undefined, '', '   ']) {
    const e = { PATH: '/bin', OTHER: 'other-made-up', ...(value !== undefined && { OPENAI_API_KEY: value }) };
    assert.throws(() => runEnv(openai, e), { message: MISSING('OPENAI_API_KEY') }, JSON.stringify(value));
  }
  // A keyless vendor, a Claude mapping and a release with no mapping ask for nothing.
  const none = {};
  assert.equal(runEnv(releaseOf({ w: { a: pi('lmstudio/qwen3', null) } }), none), none);
  assert.equal(runEnv(releaseOf({ w: { a: OPUS } }), none), none);
  assert.equal(runEnv({ archon: { provider: 'claude' } }, none), none);
  // The first variable that is missing is named, in mapping order; a hornbook-integrate launch that binds no model skips the check.
  const two = releaseOf({ w: { a: pi('acme/m', 'ACME_API_KEY'), b: pi('openai/x') } });
  assert.throws(() => runEnv(two, { OPENAI_API_KEY: 'k' }), { message: MISSING('ACME_API_KEY') });
  assert.throws(() => runEnv(two, { ACME_API_KEY: 'k' }), { message: MISSING('OPENAI_API_KEY') });
  assert.equal(launchEnv(openai, none, true).env, none);
  assert.throws(() => launchEnv(openai, none, false), { message: MISSING('OPENAI_API_KEY') });
});

test('AC 4: a variable the Claude config folder removes counts as missing, and one it keeps does not', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'claude-folder-'));
  const mixed = releaseOf({ w: { a: OPUS, b: pi('acme/m', 'DEEPSEEK_API_KEY'), c: pi('openai/x') } });
  const env = { PATH: '/bin', [HB]: dir, OPENAI_API_KEY: SENTINEL, DEEPSEEK_API_KEY: 'vendor-made-up' };
  assert.throws(() => runEnv(mixed, env), (e) => {
    assert.equal(e.message, `${MISSING('DEEPSEEK_API_KEY')} (${HB} removes DEEPSEEK_API_KEY from the run's environment; use a variable it keeps, or unset ${HB})`);
    assert.ok(!e.message.includes('vendor-made-up') && !e.message.includes(SENTINEL));
    return true;
  });
  // Without the folder the same variable is present, and a variable the folder keeps still reaches the run.
  assert.doesNotThrow(() => runEnv(mixed, { PATH: '/bin', DEEPSEEK_API_KEY: 'v', OPENAI_API_KEY: 'k' }));
  const kept = runEnv(releaseOf({ w: { a: OPUS, c: pi('openai/x') } }), env);
  assert.equal(kept.OPENAI_API_KEY, SENTINEL);
  assert.equal(kept.CLAUDE_CONFIG_DIR, dir);
  assert.equal('DEEPSEEK_API_KEY' in kept, false);
  // A release with no Claude step never applies the folder, so nothing is removed.
  assert.doesNotThrow(() => runEnv(releaseOf({ w: { b: pi('acme/m', 'DEEPSEEK_API_KEY') } }), env));
});

// --- a launch with a stand-in Archon ---

const platform = `${process.platform}-${process.arch}`;
const archonTool = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
function setup(archon) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'providers-run-'));
  const p = path.join(root, 'p');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), { id: 'test', gates: { 'hornbook-task': ['final-gate'] }, tools: { archon: archonTool }, archon });
  const workflow = path.join(p, '.harness/releases/test/archon/hornbook/hornbook-task/hornbook-task.yaml');
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'test/fixtures/legacy-review-workflow.yaml'), workflow);
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  sealRelease(path.join(p, '.harness/releases/test'));
  git(p, 'init', '-q');
  saveSetup(p);
  // One copy of the node binary stands in for Archon in every project of this file: it is large and every copy is slow.
  const tool = toolPath('archon', archonTool);
  if (!fs.existsSync(tool)) {
    fs.mkdirSync(path.dirname(tool), { recursive: true });
    placeStandIn(tool);
  }
  return { root, p, tool };
}

test('AC 4 and 5: hb tools registers pi, and hb run stops before Archon without the key and runs with it', async () => {
  const withProvider = releaseOf({ 'hornbook-groom': { draft: pi('openai/gpt-6.1-terra') } });
  withProvider.archon.providers = ['claude', 'pi'];
  const registered = setup(withProvider.archon);
  const seen = [];
  await installTools(registered.p, { exec: (bin, args) => { assert.equal(bin, registered.tool); seen.push(args.join(' ')); } });
  // The configured providers, then the maintained set this transition carries (codex was not configured here).
  assert.deepEqual(seen, ['provider add claude', 'provider add pi', 'provider add codex']);

  const previous = { NODE_OPTIONS: process.env.NODE_OPTIONS };
  // The stand-in Archon (the linked node binary runs this first) records its subcommand and whether the key reached it, never the value.
  const shim = (root) => `const fs = require('fs'), path = require('path');
const [cmd, sub] = [path.basename(process.argv[1] ?? ''), process.argv[2]];
fs.appendFileSync(path.join(${JSON.stringify(root)}, 'calls.jsonl'), JSON.stringify([cmd, sub, Boolean(process.env.OPENAI_API_KEY)]) + '\\n');
if (cmd === 'workflow' && sub === 'runs') process.stdout.write('{"runs":[]}');
process.exit(0);
`;
  const launch = async (key) => {
    const s = setup(withProvider.archon);
    const calls = path.join(s.root, 'calls.jsonl');
    writeFile(path.join(s.root, 'shim.cjs'), shim(s.root));
    process.env.NODE_OPTIONS = `--require="${path.join(s.root, 'shim.cjs').replaceAll('\\', '/')}"`;
    if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key;
    let error = null;
    await runWorkflow(s.p, 'hornbook-groom', 'x', {}).catch((e) => { error = e; });
    return { ...s, error, calls: fs.existsSync(calls) ? read(calls).trim().split('\n').map((l) => JSON.parse(l)) : [] };
  };
  try {
    for (const key of [undefined, '']) {
      const refused = await launch(key);
      assert.equal(refused.error?.message, MISSING('OPENAI_API_KEY'));
      assert.deepEqual(refused.calls, [], 'Archon was not asked for anything');
    }
    const ran = await launch(SENTINEL);
    assert.match(ran.error?.message ?? '', /cannot tell which run this was/);
    assert.ok(ran.calls.some(([cmd, sub]) => cmd === 'workflow' && sub === 'run'), 'Archon was asked to run');
    assert.ok(ran.calls.every(([, , has]) => has), 'the key reached every Archon call');
    // The value is in no file the run wrote: not the project, not the stand-in's record.
    const files = [...walk(ran.p).map((f) => path.join(ran.p, f)), path.join(ran.root, 'calls.jsonl')];
    assert.ok(files.some((f) => path.basename(f).startsWith('last-run-')), 'the run log is scanned');
    for (const f of files) assert.ok(!fs.readFileSync(f, 'latin1').includes(SENTINEL), f);
  } finally {
    delete process.env.OPENAI_API_KEY;
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('AC 5: the binding check accepts a stand-in record of pi with the requested model and blocks another model', () => {
  const previous = { NODE_OPTIONS: process.env.NODE_OPTIONS };
  const RUN = 'run-providers';
  const START = '0123456789abcdef0123456789abcdef01234567';
  const bound = (provider, requested) => ({
    binding: { provider, model: { requested, resolved: { source: 'x', value: null } }, effort: 'high' },
    spend: { tokens: { source: 'x', value: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 } } },
  });
  try {
    const run = (execution) => {
      const { root, p } = setup({ provider: 'claude', models: { 'hornbook-task': { review: pi('openai/gpt-6.1-terra') } } });
      const wt = path.join(root, 'wt');
      fs.mkdirSync(wt, { recursive: true });
      const art = path.join(root, 'artifacts/runs', RUN);
      writeJson(path.join(art, 'reviews/01.json'), { n: 1, verdict: 'approve' });
      writeJson(path.join(art, 'provenance.json'), { baseline: START });
      const detail = path.join(root, 'detail.json');
      const shim = path.join(root, 'archon-fixture.cjs');
      writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detail)}, 'utf8')); process.exit(0);`);
      process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
      const nodes = [
        { nodeId: 'provenance', state: 'completed', execution: { binding: {} } },
        { nodeId: 'review-r1', state: 'completed', outputPreview: '{"verdict":"approve","findings":[]}', sessionIds: ['s1'], execution: { ...execution, attempt: { id: 'attempt-1' } } },
        { nodeId: 'final-gate', state: 'completed', execution: { binding: {} } },
      ];
      writeJson(detail, { events: [{ workflow_run_id: RUN, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' } } }, { workflow_run_id: RUN, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, node_output: JSON.stringify({ verdict: 'approve' }) } }], status: 'completed', working_path: wt, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), checkout_baseline: { commit: START }, nodes });
      return verifyRun(p, RUN, 'hornbook-task');
    };
    const ok = run(bound('pi', 'openai/gpt-6.1-terra'));
    assert.deepEqual(ok.problems, []);
    assert.equal(ok.bindings['review-r1'].requestedModel, 'openai/gpt-6.1-terra');
    for (const [provider, model] of [['pi', 'openai/gpt-6.2-sol'], ['pi', 'gpt-6.1-terra'], ['codex', 'openai/gpt-6.1-terra']]) {
      const wrong = run(bound(provider, model));
      assert.deepEqual(wrong.problems, [`node review-r1 ran on ${provider}/${model}; the release maps it to pi/openai/gpt-6.1-terra`]);
      assert.equal(wrong.verdict, 'blocked');
    }
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

// --- the preflight and hb doctor ---

let worlds = 0;
// An installed release, as hb apply leaves it, whose workflows are written as a mapped build writes them.
function world(models, yamls) {
  const root = path.join(TEST_TMP, `world-${++worlds}`);
  const id = 'dev-harness-1.0.0';
  writeJson(path.join(root, `.harness/releases/${id}/release.json`), { id, agents: ['claude', 'pi'], skills: {}, components: {}, plugins: [], tools: {}, archon: { provider: 'claude', models } });
  sealRelease(path.join(root, `.harness/releases/${id}`));
  writeJson(path.join(root, '.harness/active.json'), { release: id, builder: builderIdentity() });
  for (const [name, nodes] of Object.entries(yamls)) {
    const body = nodes.map(([node, provider, model]) => `  - id: ${node}\n    provider: ${provider}\n    model: ${JSON.stringify(model)}\n    prompt: go\n`).join('');
    writeFile(path.join(root, `.archon/workflows/hornbook/${name}/${name}.yaml`), `name: ${name}\nnodes:\n${body}`);
  }
  return root;
}
const noAuth = () => ({ claude: true, codex: true });
const allSatisfied = {
  onPath: () => true, cli: () => ({ state: 'same' }), auth: noAuth, plugins: () => [], codexTrusted: () => true, claudeHook: () => null,
  local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => '/launcher/jev.mjs',
};
const unmet = (r) => r.lines.filter((l) => l.startsWith('unmet:') && /_KEY|key/.test(l));

test('AC 4: the preflight reports each key variable, a keyless vendor, and a variable no step of the workflow names', () => {
  const models = {
    demo: { plan: pi('openai/gpt-6.1-terra'), write: pi('lmstudio/qwen3', null), check: OPUS },
    other: { x: pi('acme/m', 'ACME_API_KEY') },
  };
  const w = world(models, { demo: [['plan', 'pi', 'openai/gpt-6.1-terra'], ['write', 'pi', 'lmstudio/qwen3'], ['check', 'claude', 'opus']], other: [['x', 'pi', 'acme/m']] });
  const absent = preflightReport(w, 'demo', { env: {}, auth: noAuth });
  assert.equal(absent.ok, false);
  assert.ok(absent.lines.includes('step plan: pi/openai/gpt-6.1-terra; OPENAI_API_KEY missing'), absent.lines.join('\n'));
  assert.ok(absent.lines.includes('step write: pi/lmstudio/qwen3; no key needed'));
  assert.ok(absent.lines.includes('step check: claude/opus; Claude login present'));
  assert.ok(absent.lines.includes('key ACME_API_KEY: missing (needed by other.x)'));
  assert.deepEqual(unmet(absent), [
    'unmet: OPENAI_API_KEY is missing; set OPENAI_API_KEY in the environment, not in a file',
    'unmet: ACME_API_KEY is missing; set ACME_API_KEY in the environment, not in a file',
  ]);
  const set = preflightReport(w, 'demo', { env: { OPENAI_API_KEY: SENTINEL, ACME_API_KEY: ' k ' }, auth: noAuth });
  assert.equal(set.ok, true, set.lines.join('\n'));
  assert.ok(set.lines.includes('step plan: pi/openai/gpt-6.1-terra; OPENAI_API_KEY present'));
  assert.ok(set.lines.includes('key ACME_API_KEY: present (needed by other.x)'));
  assert.deepEqual(unmet(set), []);
  const catalog = set.lines.filter(l => l.startsWith('warning: Pi catalog'));
  assert.equal(catalog.length, 2);
  assert.ok(catalog.some(l => l.includes('openai/gpt-6.1-terra: cannot confirm')));
  assert.ok(catalog.some(l => l.includes('lmstudio/qwen3: cannot confirm')));
  assert.equal(set.lines.join('\n').includes(SENTINEL), false, 'no value is printed');
  // Asked about the other workflow, the first variable is the extra one and the second is the step's own.
  const asked = preflightReport(w, 'other', { env: { ACME_API_KEY: 'k' }, auth: noAuth });
  assert.ok(asked.lines.includes('step x: pi/acme/m; ACME_API_KEY present'));
  assert.ok(asked.lines.includes('key OPENAI_API_KEY: missing (needed by demo.plan)'));
  assert.equal(asked.ok, false);
});

test('AC 4: the preflight of hornbook-integrate skips the keys when the release maps none of its steps, as the launch does', () => {
  const picks = { 'hornbook-task': { review: pi('openai/gpt-6.1-terra') } };
  const unbound = world({ ...picks, 'hornbook-integrate': {} }, { 'hornbook-integrate': [] });
  const skipped = preflightReport(unbound, 'hornbook-integrate', { env: {}, auth: noAuth });
  assert.equal(skipped.lines.some((l) => l.includes('OPENAI_API_KEY')), false, skipped.lines.join('\n'));
  const bound = world({ ...picks, 'hornbook-integrate': { merge: pi('openai/gpt-6.1-terra') } }, { 'hornbook-integrate': [['merge', 'pi', 'openai/gpt-6.1-terra']] });
  assert.ok(preflightReport(bound, 'hornbook-integrate', { env: {}, auth: noAuth }).lines.includes('step merge: pi/openai/gpt-6.1-terra; OPENAI_API_KEY missing'));
});

test('AC 4: the preflight and hb doctor judge a key in the environment the Claude config folder leaves, for a project vendor', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'claude-folder-'));
  const models = { demo: { plan: OPUS, write: pi('acme/m', 'DEEPSEEK_API_KEY'), check: pi('openai/x') } };
  const w = world(models, { demo: [['plan', 'claude', 'opus'], ['write', 'pi', 'acme/m'], ['check', 'pi', 'openai/x']] });
  const env = { [HB]: dir, DEEPSEEK_API_KEY: 'vendor-made-up', OPENAI_API_KEY: SENTINEL };
  const removed = ` (${HB} removes DEEPSEEK_API_KEY from the run's environment; use a variable it keeps, or unset ${HB})`;
  const report = preflightReport(w, 'demo', { env, auth: noAuth });
  assert.ok(report.lines.includes('step write: pi/acme/m; DEEPSEEK_API_KEY missing'), report.lines.join('\n'));
  assert.ok(report.lines.includes('step check: pi/openai/x; OPENAI_API_KEY present'));
  assert.ok(report.lines.includes(`unmet: DEEPSEEK_API_KEY is missing; set DEEPSEEK_API_KEY in the environment, not in a file${removed}`));
  assert.equal(report.ok, false);
  const plain = preflightReport(w, 'demo', { env: { DEEPSEEK_API_KEY: 'v', OPENAI_API_KEY: 'k' }, auth: noAuth });
  assert.ok(plain.lines.includes('step write: pi/acme/m; DEEPSEEK_API_KEY present'));

  const steps = (env) => nextSteps(w, { env, probe: { ...allSatisfied, claude: doctorProbe(w, env).claude } }).items;
  const ids = (items) => items.map((i) => i.id);
  assert.deepEqual(ids(steps(env)), ['acme-key']);
  assert.match(steps(env)[0].step, /^set DEEPSEEK_API_KEY in the shell profile or the system environment, not in a file \(HB_CLAUDE_CONFIG_DIR removes/);
  assert.deepEqual(ids(steps({ DEEPSEEK_API_KEY: 'v', OPENAI_API_KEY: 'k' })), []);
});

test('AC 4: hb doctor lists a <vendor>-key step while the variable is missing, from a release and from a manifest', () => {
  const w = world({ demo: { plan: pi('openai/gpt-6.1-terra'), write: pi('acme/m', 'ACME_API_KEY'), local: pi('lmstudio/q', null) } }, {});
  const steps = (env) => nextSteps(w, { env, probe: allSatisfied }).items;
  const missing = steps({});
  assert.deepEqual(missing.map((i) => i.id), ['openai-key', 'acme-key']);
  assert.equal(missing[0].actor, 'person');
  assert.equal(missing[0].what, 'OPENAI_API_KEY is not set');
  assert.equal(missing[0].step, 'set OPENAI_API_KEY in the shell profile or the system environment, not in a file');
  assert.equal(missing[0].check, 'hb doctor --all reports no openai-key');
  assert.deepEqual(steps({ OPENAI_API_KEY: ' ' }).map((i) => i.id), ['openai-key', 'acme-key']);
  assert.deepEqual(steps({ OPENAI_API_KEY: SENTINEL }).map((i) => i.id), ['acme-key']);
  assert.deepEqual(steps({ OPENAI_API_KEY: 'k', ACME_API_KEY: 'k' }), []);
  assert.equal(JSON.stringify(steps({ ACME_API_KEY: SENTINEL })).includes(SENTINEL), false);

  // Before a release exists the manifest's mapping says the same, and its project vendor does not make doctor throw.
  const manifest = path.join(TEST_TMP, 'manifest-vendor');
  writeJson(path.join(manifest, 'harness.json'), { name: 'manifest-fixture', version: '1.0.0', agents: ['claude', 'pi'], archon: { provider: 'claude' }, providers: { pi: { keys: { acme: 'ACME_API_KEY', lmstudio: null } } } });
  writeFile(path.join(manifest, 'workflow-models.yaml'), 'default: pi/acme/m\nplan: pi/openai/x\nreview: pi/lmstudio/q\n');
  assert.deepEqual(nextSteps(manifest, { env: {}, probe: allSatisfied }).items.map((i) => i.id), ['acme-key', 'openai-key']);
  assert.deepEqual(nextSteps(manifest, { env: { ACME_API_KEY: 'k', OPENAI_API_KEY: 'k' }, probe: allSatisfied }).items.map((i) => i.id), []);
});

test('AC 4: a sentinel key value is in no command output, release.json or built release folder', async () => {
  process.env.OPENAI_API_KEY = SENTINEL;
  try {
    const dir = project({ models: 'default: pi/openai/gpt-6.1-terra\n' });
    const rel = await build(dir);
    const w = world(readJson(path.join(rel, 'release.json')).archon.models, { 'fixture-flow': [['plan', 'pi', 'openai/gpt-6.1-terra']] });
    const out = [
      ...preflightReport(w, 'fixture-flow', { env: process.env, auth: noAuth }).lines,
      JSON.stringify(nextSteps(w, { env: process.env, probe: allSatisfied })),
      JSON.stringify(nextSteps(w, { env: { ...process.env, OPENAI_API_KEY: '' }, probe: allSatisfied })),
    ].join('\n');
    assert.ok(out.includes('OPENAI_API_KEY'));
    assert.equal(out.includes(SENTINEL), false);
    const files = walk(rel);
    assert.ok(files.includes('release.json') && files.length > 5);
    for (const f of files) assert.ok(!fs.readFileSync(path.join(rel, f), 'latin1').includes(SENTINEL), f);
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});
