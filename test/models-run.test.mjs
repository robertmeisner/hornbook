import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { installTools } from '../src/archon.mjs';
import { buildBatch } from '../src/verdict-recording.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { engineHome, PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { toolPath } from '../src/tools.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const RUN = 'run-models';
// The run's start commit: provenance.json names it and Archon recorded it as the checkout baseline, so the run's start is verified.
const START = '0123456789abcdef0123456789abcdef01234567';
const platform = `${process.platform}-${process.arch}`;
const archonTool = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
const MODELS = { 'hornbook-task': { plan: { provider: 'claude', model: 'opus', effort: 'high' }, review: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' } } };

// A project with one active release, and the Archon binary in place under a temporary HB_HOME.
function setup(archon) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'models-run-'));
  process.env.HB_HOME = path.join(root, 'home');
  // A home of its own per setup, so a receipt one test writes is not reused by the next.
  process.env.ARCHON_HOME = path.join(root, 'archon-home');
  const p = path.join(root, 'p');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), { id: 'test', gates: { 'hornbook-task': ['final-gate'] }, tools: { archon: archonTool }, archon });
  const workflow = path.join(p, '.harness/releases/test/archon/hornbook/hornbook-task/hornbook-task.yaml');
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.copyFileSync(path.resolve('test/fixtures/legacy-review-workflow.yaml'), workflow);
  sealRelease(path.join(p, '.harness/releases/test'));
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  const tool = toolPath('archon', archonTool);
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  placeStandIn(tool);
  return { root, p, tool };
}

// A verified receipt for one tag and protocol, written into the home installTools uses. The executable stays inside the
// home, as Archon 0.17.1 installs it.
function receipt(home, provider, { tag = 'vtest', protocol = 3, target = null } = {}) {
  const dir = path.join(home, ...PROVIDER_RECEIPTS, `provider-${provider}`);
  fs.mkdirSync(dir, { recursive: true });
  const executable = target ?? path.join(dir, `archon-provider-${provider}`);
  if (!target) fs.writeFileSync(executable, 'provider');
  writeJson(path.join(dir, 'receipt.json'), {
    descriptor: { id: provider, protocol }, tag,
    manifest: { name: `provider-${provider}`, kind: 'provider', executable: path.relative(dir, executable) || path.basename(executable) },
  });
}

test('hb tools registers each provider the release uses once, or the harness.json provider without a list', async () => {
  const calls = (archon) => {
    const { p, tool } = setup(archon);
    const seen = [];
    return installTools(p, { exec: (bin, args) => { assert.equal(bin, tool); seen.push(args.join(' ')); } }).then(() => seen);
  };
  // The maintained providers are carried for this transition; with no receipt every one is missing.
  assert.deepEqual(await calls({ provider: 'claude', providers: ['claude', 'codex'], models: MODELS }), ['provider add claude', 'provider add codex', 'provider add pi']);
  assert.deepEqual(await calls({ provider: 'claude' }), ['provider add claude', 'provider add codex', 'provider add pi']);
});

test('hb tools reuses a verified receipt for the selected tag and registers only the missing providers', async () => {
  const archon = { provider: 'claude', providers: ['claude', 'codex'], models: MODELS };
  const { p, tool } = setup(archon);
  const home = engineHome('test');
  receipt(home, 'claude', { tag: 'vtest', protocol: 3 });
  const seen = [];
  await installTools(p, { exec: (bin, args) => { assert.equal(bin, tool); seen.push(args.join(' ')); } });
  assert.deepEqual(seen, ['provider add codex', 'provider add pi'], 'the matching receipt is reused and only missing providers are registered');
});

test('hb tools refuses a mixed or ambiguous destination before registering anything', async () => {
  // A configured community provider from an older engine is left in its own home; hb never replaces it in the selected home.
  const first = setup({ provider: 'community', models: MODELS });
  receipt(engineHome('test'), 'community', { tag: 'volder' });
  await assert.rejects(installTools(first.p, { exec: () => { throw new Error('registered'); } }), /provider community in .* is not one of the maintained providers/);
  // A receipt whose executable lives outside the selected home is ambiguous.
  const second = setup({ provider: 'claude', models: MODELS });
  const outside = path.join(second.root, 'elsewhere');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'archon-provider-claude'), 'provider');
  receipt(engineHome('test'), 'claude', { tag: 'vtest', target: path.join(outside, 'archon-provider-claude') });
  await assert.rejects(installTools(second.p, { exec: () => { throw new Error('registered'); } }), /outside that home/);
});

test('reports each successful provider before a later registration fails', async () => {
  const { p } = setup({ provider: 'claude', providers: ['claude', 'codex'] });
  const recorded = [];
  await assert.rejects(installTools(p, {
    exec: (_bin, args) => { if (args[2] === 'codex') throw new Error('registration failed'); },
    onProvider: (provider) => recorded.push(provider),
  }), /registration failed/);
  assert.deepEqual(recorded, ['claude']);
});

const bound = (provider, requested, resolved = null) => ({
  binding: { provider, model: { requested, resolved: { source: 'x', value: resolved } }, effort: 'high' },
  spend: { tokens: { source: 'x', value: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 } } },
});

// Verifies one finished run of a release with this mapping whose Archon record holds `nodes`. `extra` adds fields to its
// release.json; `profile` is the provider profile the run used, from the release's own roster.
const run = (archon, nodes, extra = {}, profile = null) => {
  const { root, p } = setup(archon);
  const rel = path.join(p, '.harness/releases/test');
  writeJson(path.join(rel, 'release.json'), { ...readJson(path.join(rel, 'release.json')), ...extra });
  if (extra.providerProfiles) writeJson(path.join(rel, 'provider-profiles.json'), extra.providerProfiles);
  sealRelease(rel);
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt, { recursive: true });
  const art = path.join(root, 'artifacts/runs', RUN);
  writeJson(path.join(art, 'reviews/01.json'), { n: 1, verdict: 'approve' });
  writeJson(path.join(art, 'provenance.json'), { baseline: START, ...(profile && { profile }) });
  // A fake Archon: the linked node binary prints the run detail and exits before running anything.
  const detail = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-fixture.cjs');
  writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detail)}, 'utf8')); process.exit(0);`);
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  writeJson(detail, { events: [{ workflow_run_id: RUN, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' } } }, { workflow_run_id: RUN, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, node_output: JSON.stringify({ verdict: 'approve' }) } }], status: 'completed', working_path: wt, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), checkout_baseline: { commit: START }, nodes });
  return verifyRun(p, RUN, 'hornbook-task');
};

test('verifyRun records bindings and blocks a mapped node that ran elsewhere or has no binding', () => {
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  try {
    const nodes = [
      { nodeId: 'provenance', state: 'completed', execution: { binding: {} } },
      { nodeId: 'plan', state: 'completed' },
      { nodeId: 'review-r1', state: 'completed', outputPreview: '{"verdict":"approve","findings":[]}', sessionIds: ['s1'], execution: { ...bound('claude', 'opus', 'claude-opus-5-5'), attempt: { id: 'attempt-1' } } },
      { nodeId: 'review-r2', state: 'skipped' },
      { nodeId: 'final-gate', state: 'completed', execution: { binding: {} } },
    ];
    const mapped = run({ provider: 'claude', models: MODELS }, nodes);
    assert.deepEqual(mapped.bindings, {
      'review-r1': { provider: 'claude', requestedModel: 'opus', resolvedModel: 'claude-opus-5-5', effort: 'high', tokens: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 }, sessions: ['s1'] },
    });
    assert.deepEqual(mapped.problems, [
      "node plan has no provider binding in Archon's record",
      'node review-r1 ran on claude/opus; the release maps it to codex/gpt-6.1-sol',
    ]);
    assert.equal(mapped.verdict, 'blocked');

    const codex = nodes.map((n) => (n.nodeId === 'review-r1' ? { ...n, execution: { ...bound('codex', 'gpt-6.1-sol'), attempt: { id: 'attempt-1' } } } : n.nodeId === 'plan' ? { ...n, execution: bound('claude', 'opus') } : n));
    const ok = run({ provider: 'claude', models: MODELS }, codex);
    assert.equal(ok.bindings['review-r1'].resolvedModel, null);
    assert.deepEqual(ok.problems, []);
    assert.equal(ok.verdict, 'passed');

    const unmapped = run({ provider: 'claude' }, nodes);
    assert.deepEqual(unmapped.problems, []);
    assert.equal('bindings' in unmapped, false);
    assert.equal('modelSource' in unmapped, false);
    // Each run has its own project, so its runs.jsonl holds that run's line only.
    const runsLine = (r) => fs.readFileSync(path.join(path.dirname(r.workingPath), 'p/.harness/runs.jsonl'), 'utf8').trim();
    assert.doesNotMatch(runsLine(unmapped), /modelSource/);

    const fromSet = run({ provider: 'claude', models: MODELS, modelSource: 'set:mix' }, codex);
    assert.equal(fromSet.modelSource, 'set:mix');
    assert.equal(JSON.parse(fs.readFileSync(path.join(fromSet.artifacts, 'run-record.json'), 'utf8')).modelSource, 'set:mix');
    assert.match(runsLine(fromSet), /"modelSource":"set:mix"/);
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('verifyRun records which text each step got, a later review round by its step, from the profile the run used or the default', () => {
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  try {
    const nodes = [
      { nodeId: 'plan', state: 'completed', execution: bound('claude', 'opus') },
      ...['review-r1', 'review-r2'].map((nodeId) => ({ nodeId, state: 'completed', outputPreview: '{"verdict":"approve","findings":[]}', sessionIds: [], execution: { ...bound('codex', 'gpt-6.1-sol'), attempt: { id: 'attempt-1' } } })),
      { nodeId: 'final-gate', state: 'completed', execution: { binding: {} } },
    ];
    const archon = { provider: 'claude', models: MODELS };
    const roster = { failover: false, profiles: [{ id: 'sub', models: MODELS, gates: { 'hornbook-task': ['final-gate'] }, sessions: {}, variants: {} }] };
    const release = { providerProfiles: roster, shortSteps: { default: { 'hornbook-task': ['plan'] }, profiles: { sub: { 'hornbook-task': ['review'] } } } };
    const texts = (record) => {
      const saved = readJson(path.join(record.artifacts, 'run-record.json')).bindings;
      return Object.fromEntries(Object.entries(saved).map(([node, b]) => [node, b.instruction]));
    };
    assert.deepEqual(texts(run(archon, nodes, release)), { plan: 'short', 'review-r1': 'full', 'review-r2': 'full' });
    assert.deepEqual(texts(run(archon, nodes, release, { id: 'sub' })), { plan: 'full', 'review-r1': 'short', 'review-r2': 'short' });
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('review receipts name the host and requested model of their own binding, falling back to provenance', () => {
  const art = fs.mkdtempSync(path.join(TEST_TMP, 'models-receipts-'));
  for (const n of [1, 2]) writeJson(path.join(art, `reviews/0${n}.json`), { n, verdict: n === 1 ? 'changes' : 'approve', head: 'h', tree: 't', findings: [] });
  const record = {
    run: RUN, workflow: 'hornbook-task', status: 'completed', verdict: 'passed', nodes: {},
    provenance: { task: 'Backlog task DH-8', provider: 'claude', requestedModel: 'opus' },
    bindings: { 'review-r2': { provider: 'codex', requestedModel: 'gpt-6.1-sol' } },
  };
  const { batch } = buildBatch(record, { actor: 'claude:coord', artifacts: art, status: {} });
  const actor = (node) => batch.receipts.find((r) => r.node === node).actor;
  assert.deepEqual([actor('review-r1').host, actor('review-r1').model], ['claude', 'opus']);
  assert.deepEqual([actor('review-r2').host, actor('review-r2').model], ['codex', 'gpt-6.1-sol']);
});
