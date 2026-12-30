// DH-1053: the groom's exploring prompts carry a tool-call budget and a stop rule, and a groom run records each model
// step's tool calls, its budget and whether it went over. The record is read through a fake Archon in the shape Archon
// 0.14 reports, with the transcripts the run left behind.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { checkSessionRules } from '../src/build.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { countStep } from '../src/evidence.mjs';
import { hashFile, readJson, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const GROOM = path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml');
const RULE = 'when the budget is spent, stop exploring and finish this step with what you have';

// The block of one node in a workflow source, from its id line to the next node at the same or a lower indent.
function nodeBlock(text, id) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\s*- id: ${id}\\b`).test(l));
  assert.ok(start >= 0, `${id} is in hornbook-groom.yaml`);
  const indent = lines[start].match(/^\s*/)[0].length;
  let end = start + 1;
  for (; end < lines.length; end++) {
    const m = lines[end].match(/^(\s*)- id: /);
    if (m && m[1].length <= indent) break;
  }
  return lines.slice(start, end).join('\n');
}

test('AC 1: the draft prompt budgets 60 tool calls and each grill 25, each with the stop rule', () => {
  const yaml = fs.readFileSync(GROOM, 'utf8');
  for (const [id, budget] of [['draft', 60], ['grill-structure', 25], ['grill-risk', 25]]) {
    const block = nodeBlock(yaml, id);
    assert.match(block, new RegExp(`Tool-call budget: ${budget}\\b`), id);
    assert.match(block, new RegExp(`Stop rule: ${RULE}`), id);
  }
  assert.equal(yaml.split('Tool-call budget:').length - 1, 3, 'only the draft and the two grills carry a budget');
});

test('AC 2: a groom run records each model step\'s tool calls beside the budget its own release declares', () => {
  const transcriptRow = (count) => JSON.stringify({ type: 'assistant', message: { content: Array.from({ length: count }, (_, i) => ({ type: 'tool_use', id: `t${i}`, name: 'Read', input: {} })) } });
  assert.equal(countStep([JSON.parse(transcriptRow(61))]).toolCalls, 61, 'one tool call per tool_use record');

  // The release copy is the unrolled workflow: every round's node keeps its prompt, so the budget is read per node id.
  const yaml = [
    'name: hornbook-groom', 'nodes:',
    '  - id: provenance # hb:gate', '    bash: |', '      echo provenance',
    '  - id: draft-r1', '    context: fresh', '    prompt: |',
    '      Tool-call budget: 60. Stop rule: when the budget is spent, stop exploring and finish this step with what you have.',
    '  - id: grill-risk-r1', '    context: fresh', '    prompt: |',
    '      Tool-call budget: 7. Stop rule: when the budget is spent, stop exploring and finish this step with what you have.',
    '  - id: grill-structure-r1', '    context: fresh', '    prompt: |',
    '      Tool-call budget: 5. Stop rule: when the budget is spent, stop exploring and finish this step with what you have.',
    '  - id: synthesize-r1', '    context: fresh', '    prompt: |', '      Merge the two reviews.',
    '  - id: refine-cycle', '    bash: |',
    '      if true; then echo "refine-cycle reached its limit of 3 rounds without settling"; exit 1; fi', '',
  ].join('\n');

  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, HB_TEST_DETAIL: process.env.HB_TEST_DETAIL };
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-groom-budget-'));
  try {
    const p = path.join(root, 'p');
    const relDir = path.join(p, '.harness/releases/test');
    const yamlRel = 'archon/hornbook/hornbook-groom/hornbook-groom.yaml';
    writeFile(path.join(relDir, yamlRel), yaml);
    const release = {
      id: 'test', gates: { 'hornbook-groom': ['provenance'] }, sessions: checkSessionRules('hornbook-groom', yaml), skills: {},
      tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } },
    };
    writeJson(path.join(relDir, 'release.json'), { ...release, content: treeHash(relDir, walk(relDir).filter((f) => f !== 'release.json')) });
    writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
    writeFile(path.join(p, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), yaml);
    writeJson(path.join(p, '.harness/ledger.json'), {
      release: 'test', preexisting: {}, reused: {}, files: { '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml': hashFile(path.join(relDir, yamlRel)) },
    });
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: p, encoding: 'utf8', windowsHide: true }).trim();
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'baseline');
    const baseline = git('rev-parse', 'HEAD');

    // A fake Archon: the linked node binary loads the shim, which prints the run detail named by HB_TEST_DETAIL.
    process.env.HB_HOME = path.join(root, 'home');
    const tool = path.join(process.env.HB_HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath));
    fs.mkdirSync(path.dirname(tool), { recursive: true });
    placeStandIn(tool);
    const detailFile = path.join(root, 'detail.json');
    const shim = path.join(root, 'archon-fixture.cjs');
    writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detailFile)}, 'utf8')); process.exit(0);`);
    process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;

    const claudeDir = path.join(root, 'claude');
    const folder = path.join(claudeDir, 'projects', p.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(folder, { recursive: true });
    const stage = (runId, draftCalls, grillCalls) => {
      fs.writeFileSync(path.join(folder, `${runId}-draft.jsonl`), `${transcriptRow(draftCalls)}\n`);
      fs.writeFileSync(path.join(folder, `${runId}-grill.jsonl`), `${transcriptRow(grillCalls)}\n`);
      const artifacts = path.join(root, 'artifacts/runs', runId);
      fs.mkdirSync(artifacts, { recursive: true });
      writeJson(path.join(artifacts, 'provenance.json'), { run: runId, workflow: 'hornbook-groom', task: 'DH-1', release: 'test', baseline });
      fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ run: runId, claudeConfig: { dir: claudeDir, source: 'test' } })}\n`);
      const node = (nodeId, sessionId) => ({ nodeId, state: 'completed', sessionIds: sessionId ? [sessionId] : [], execution: { binding: { provider: 'claude', model: { requested: 'm' }, sessionOrigin: 'fresh' } } });
      writeJson(detailFile, {
        status: 'completed', workflow_name: 'hornbook-groom', working_path: p, transcript_path: path.join(root, 'logs', `${runId}.jsonl`),
        started_at: '2026-11-22T10:00:00.000Z', completed_at: '2026-11-22T10:05:00.000Z', checkout_baseline: { commit: baseline },
        // A bash node carries a binding too, with no provider, as Archon 0.14 records it; it is not a model step.
        nodes: [{ nodeId: 'provenance', state: 'completed', execution: { binding: { provider: null, model: null, sessionOrigin: 'fresh' } } },
          node('draft-r1', `${runId}-draft`), node('grill-risk-r1', `${runId}-grill`), node('grill-structure-r1', `${runId}-missing-grill`), node('synthesize-r1', `${runId}-missing`)],
      });
      return verifyRun(p, runId, 'hornbook-groom');
    };

    const over = stage('over-budget', 61, 8);
    const steps = over.stepUsage;
    assert.deepEqual([steps['draft-r1'].toolCalls, steps['draft-r1'].toolBudget, steps['draft-r1'].overBudget], [61, 60, true]);
    // The budget is the release's own, not a number in the code: 8 calls are over a budget of 7.
    assert.deepEqual([steps['grill-risk-r1'].toolCalls, steps['grill-risk-r1'].toolBudget, steps['grill-risk-r1'].overBudget], [8, 7, true]);
    assert.equal(steps['synthesize-r1'].toolCalls, null, 'a transcript that cannot be read records null');
    assert.ok(!('toolBudget' in steps['synthesize-r1']), 'a step without a budget declares none');
    assert.deepEqual([steps['grill-structure-r1'].toolCalls, steps['grill-structure-r1'].toolBudget, steps['grill-structure-r1'].overBudget], [null, 5, null], 'an unmeasured step is not reported as within budget');
    assert.ok(!('toolCalls' in steps.provenance), 'a bash step is not a model step');
    assert.deepEqual(readJson(path.join(over.artifacts, 'run-record.json')).stepUsage['draft-r1'].overBudget, true);

    const under = stage('under-budget', 59, 6);
    assert.deepEqual([under.stepUsage['draft-r1'].toolCalls, under.stepUsage['draft-r1'].overBudget], [59, false]);
    assert.deepEqual([under.stepUsage['grill-risk-r1'].toolCalls, under.stepUsage['grill-risk-r1'].overBudget], [6, false]);
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    removeFolder(root);
  }
});
