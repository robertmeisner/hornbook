// DH-138: a hornbook-task run's start commit, as its provenance.json names it, must be the checkout baseline Archon
// recorded for the run. A mismatch or a missing value blocks the run, paused or completed, and the run receipt carries
// Archon's value. Offline: verifyRun reads a fake Archon, a copy of the node binary, as test/models-run.test.mjs does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildBatch } from '../src/verdict-recording.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { toolPath } from '../src/tools.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const RUN = 'run-start';
const platform = `${process.platform}-${process.arch}`;
const archonTool = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
// Archon's recorded checkout baseline, and a different commit that provenance.json may name instead.
const ARCHON = '0123456789abcdef0123456789abcdef01234567';
const NAMED = 'fedcba9876543210fedcba9876543210fedcba98';
const short = (sha) => sha.slice(0, 7);
const mismatch = (named, recorded) => `provenance.json names start commit ${named ? short(named) : 'none'}, but Archon recorded ${short(recorded)}; the run's start commit is not verified`;
const NO_RECORD = 'Archon recorded no checkout baseline for this run, so its start commit is not verified';

// A project with one active release and the Archon binary in place under a temporary HB_HOME.
function setup() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-start-'));
  process.env.HB_HOME = path.join(root, 'home');
  const p = path.join(root, 'p');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), { id: 'test', gates: { 'hornbook-task': ['final-gate'] }, tools: { archon: archonTool }, archon: { provider: 'claude' } });
  const workflow = path.join(p, '.harness/releases/test/archon/hornbook/hornbook-task/hornbook-task.yaml');
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.copyFileSync(path.resolve('test/fixtures/legacy-review-workflow.yaml'), workflow);
  sealRelease(path.join(p, '.harness/releases/test'));
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  const tool = toolPath('archon', archonTool);
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  placeStandIn(tool);
  return { root, p };
}

// verifyRun on one run: provenance is what its folder holds (undefined leaves provenance.json out), recorded is the
// checkout_baseline field of Archon's detail (undefined leaves it out).
function verify({ workflow = 'hornbook-task', status = 'completed', provenance, recorded }) {
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  try {
    const { root, p } = setup();
    const wt = path.join(root, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    const art = path.join(root, 'artifacts/runs', RUN);
    writeJson(path.join(art, 'reviews/01.json'), { n: 1, verdict: 'approve' });
    if (provenance !== undefined) writeJson(path.join(art, 'provenance.json'), provenance);
    // A fake Archon: the linked node binary prints the run detail, or an empty project list, and exits.
    const detail = path.join(root, 'detail.json');
    const shim = path.join(root, 'archon-fixture.cjs');
    writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detail)}, 'utf8')); process.exit(0);`);
    process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
    const nodes = [
      { nodeId: 'provenance', state: 'completed' },
      { nodeId: 'review-r1', state: 'completed', execution: { attempt: { id: 'attempt-1' } }, outputPreview: '{"verdict":"approve","findings":[]}' },
      { nodeId: 'final-gate', state: 'completed' },
    ];
    writeJson(detail, { events: [{ workflow_run_id: RUN, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' } } }, { workflow_run_id: RUN, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, node_output: JSON.stringify({ verdict: 'approve' }) } }], status, working_path: wt, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), nodes, ...(recorded !== undefined && { checkout_baseline: recorded }) });
    return verifyRun(p, RUN, workflow);
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

const startLines = (r) => r.problems.filter((p) => /start commit|checkout baseline/.test(p));

test('a completed run whose provenance names Archon\'s checkout baseline has no start problem', () => {
  const r = verify({ provenance: { baseline: ARCHON }, recorded: { commit: ARCHON } });
  assert.deepEqual(startLines(r), []);
  assert.deepEqual(r.problems, []);
  assert.equal(r.verdict, 'passed');
});

test('a completed run whose provenance names another start commit is blocked, in either direction', () => {
  // provenance.json names an earlier commit than Archon recorded, then a later one.
  const earlier = verify({ provenance: { baseline: NAMED }, recorded: { commit: ARCHON } });
  assert.deepEqual(earlier.problems, [mismatch(NAMED, ARCHON)]);
  assert.equal(earlier.verdict, 'blocked');
  const later = verify({ provenance: { baseline: ARCHON }, recorded: { commit: NAMED } });
  assert.deepEqual(later.problems, [mismatch(ARCHON, NAMED)]);
  assert.equal(later.verdict, 'blocked');
});

test('Archon recording no checkout baseline blocks the run, and so does an empty recorded value', () => {
  for (const recorded of [undefined, { commit: '' }, { commit: null }]) {
    const r = verify({ provenance: { baseline: ARCHON }, recorded });
    assert.deepEqual(startLines(r), [NO_RECORD]);
    assert.equal(r.verdict, 'blocked');
  }
});

test('a provenance.json without a start commit is blocked, and so is an empty one', () => {
  for (const provenance of [undefined, {}, { baseline: '' }]) {
    const r = verify({ provenance, recorded: { commit: ARCHON } });
    assert.deepEqual(startLines(r), [mismatch(null, ARCHON)]);
    assert.equal(r.verdict, 'blocked');
  }
});

test('a paused run is blocked by a start-commit problem, and stays paused when the start commit matches', () => {
  const bad = verify({ status: 'paused', provenance: { baseline: NAMED }, recorded: { commit: ARCHON } });
  assert.deepEqual(startLines(bad), [mismatch(NAMED, ARCHON)]);
  assert.equal(bad.verdict, 'blocked');
  const missing = verify({ status: 'paused', provenance: { baseline: ARCHON }, recorded: undefined });
  assert.deepEqual(startLines(missing), [NO_RECORD]);
  assert.equal(missing.verdict, 'blocked');
  const ok = verify({ status: 'paused', provenance: { baseline: ARCHON }, recorded: { commit: ARCHON } });
  assert.equal(ok.verdict, 'paused');
});

test('the start-commit rule applies to hornbook-task runs only', () => {
  const r = verify({ workflow: 'hornbook-groom', provenance: { baseline: NAMED }, recorded: { commit: ARCHON } });
  assert.deepEqual(startLines(r), []);
});

test('the run receipt carries Archon\'s checkout baseline, not the baseline provenance.json names', () => {
  const art = fs.mkdtempSync(path.join(TEST_TMP, 'run-start-receipt-'));
  const record = {
    run: RUN, workflow: 'hornbook-task', status: 'completed', verdict: 'blocked', nodes: {},
    provenance: { task: 'Backlog task DH-8', baseline: NAMED }, baseline: ARCHON,
  };
  const { batch } = buildBatch(record, { actor: 'claude:coord', artifacts: art, status: {} });
  const receipt = batch.receipts.find((r) => r.type === 'run');
  assert.equal(receipt.checkout_baseline, ARCHON);
});
