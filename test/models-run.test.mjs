import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildBatch, installTools, verifyRun } from '../src/archon.mjs';
import { toolPath } from '../src/tools.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const RUN = 'run-models';
// The run's start commit: provenance.json names it and Archon recorded it as the checkout baseline, so the run's start is verified.
const START = '0123456789abcdef0123456789abcdef01234567';
const platform = `${process.platform}-${process.arch}`;
const archonTool = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
const MODELS = { 'harness-task': { plan: { provider: 'claude', model: 'opus', effort: 'high' }, review: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' } } };

// A project with one active release, and the Archon binary in place under a temporary HB_HOME.
function setup(archon) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'models-run-'));
  process.env.HB_HOME = path.join(root, 'home');
  const p = path.join(root, 'p');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), { id: 'test', gates: { 'harness-task': ['final-gate'] }, tools: { archon: archonTool }, archon });
  const workflow = path.join(p, '.harness/releases/test/archon/harness/harness-task/harness-task.yaml');
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.writeFileSync(workflow, 'nodes:\n  - id: review-r1\n    output_format:\n      type: object\n      required: [verdict, findings, coverage]\n    prompt: legacy\n');
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  const tool = toolPath('archon', archonTool);
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  fs.copyFileSync(process.execPath, tool);
  return { root, p, tool };
}

test('hb tools registers each provider the release uses once, or the harness.json provider without a list', async () => {
  const calls = (archon) => {
    const { p, tool } = setup(archon);
    const seen = [];
    return installTools(p, { exec: (bin, args) => { assert.equal(bin, tool); seen.push(args.join(' ')); } }).then(() => seen);
  };
  assert.deepEqual(await calls({ provider: 'claude', providers: ['claude', 'codex'], models: MODELS }), ['provider add claude', 'provider add codex']);
  assert.deepEqual(await calls({ provider: 'claude' }), ['provider add claude']);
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

test('verifyRun records bindings and blocks a mapped node that ran elsewhere or has no binding', () => {
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  try {
    const run = (archon, nodes) => {
      const { root, p } = setup(archon);
      const wt = path.join(root, 'wt');
      fs.mkdirSync(wt, { recursive: true });
      const art = path.join(root, 'artifacts/runs', RUN);
      writeJson(path.join(art, 'reviews/01.json'), { n: 1, verdict: 'approve' });
      writeJson(path.join(art, 'provenance.json'), { baseline: START });
      // A fake Archon: the copied node binary prints the run detail and exits before running anything.
      const detail = path.join(root, 'detail.json');
      const shim = path.join(root, 'archon-fixture.cjs');
      writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detail)}, 'utf8')); process.exit(0);`);
      process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
      writeJson(detail, { events: [{ workflow_run_id: RUN, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' } } }, { workflow_run_id: RUN, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, node_output: JSON.stringify({ verdict: 'approve' }) } }], status: 'completed', working_path: wt, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), checkout_baseline: { commit: START }, nodes });
      return verifyRun(p, RUN, 'harness-task');
    };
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

test('review receipts name the host and requested model of their own binding, falling back to provenance', () => {
  const art = fs.mkdtempSync(path.join(TEST_TMP, 'models-receipts-'));
  for (const n of [1, 2]) writeJson(path.join(art, `reviews/0${n}.json`), { n, verdict: n === 1 ? 'changes' : 'approve', head: 'h', tree: 't', findings: [] });
  const record = {
    run: RUN, workflow: 'harness-task', status: 'completed', verdict: 'passed', nodes: {},
    provenance: { task: 'Backlog task DH-8', provider: 'claude', requestedModel: 'opus' },
    bindings: { 'review-r2': { provider: 'codex', requestedModel: 'gpt-6.1-sol' } },
  };
  const { batch } = buildBatch(record, { actor: 'claude:coord', artifacts: art, status: {} });
  const actor = (node) => batch.receipts.find((r) => r.node === node).actor;
  assert.deepEqual([actor('review-r1').host, actor('review-r1').model], ['claude', 'opus']);
  assert.deepEqual([actor('review-r2').host, actor('review-r2').model], ['codex', 'gpt-6.1-sol']);
});
