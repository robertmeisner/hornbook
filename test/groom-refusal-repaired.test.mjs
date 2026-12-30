// DH-801: a groom run whose first draft the format check refused and a later round repaired is recorded as passed and
// names the refusal; a run Archon failed for any other reason stays blocked. The round files come from the real gate, and
// verifyRun reads them through a fake Archon in the shape Archon 0.14 reports: status failed, the refused check-proposal
// node failed with no output, the cycle node completed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildBatch } from '../src/verdict-recording.mjs';
import { refusedRounds, verifyRun } from '../src/run-verify.mjs';
import { hashFile, readJson, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/groom-6ae7aef1');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const RUN = '2f00d1e4-0000-4000-8000-000000000801';
const CYCLE = 'refine-cycle';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-repaired-'));
const hash32 = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 32);

const as = (id) => ({ WORKFLOW_ID: RUN, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: RUN, path: id }) });
function gate(cwd, args, caller, input = '') {
  const env = { ...process.env, NODE_OPTIONS: '' };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env: { ...env, ...caller }, input, encoding: 'utf8', windowsHide: true });
}
const ok = (res) => { assert.equal(res.status, 0, res.stderr); return res.stdout.trim(); };

// Round 1: a draft with a section marker the gate does not know is refused, and the workflow's node keeps the refusal in
// refusals/1.txt. Round 2: the repaired proposal is saved and settles. Built once with the real gate, copied per case.
const cwd = path.join(root, 'gate');
fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
fs.copyFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), path.join(cwd, '.harness/bin/lib/format.mjs'));
const art = path.join(cwd, 'art');
fs.mkdirSync(path.join(art, 'refusals'), { recursive: true });
const good = fs.readFileSync(path.join(FIXTURE, 'proposal.md'), 'utf8');
fs.writeFileSync(path.join(art, 'proposal.md'), `${good}\n<!-- SECTION:AC:BEGIN -->\n`);
fs.copyFileSync(path.join(FIXTURE, 'task.json'), path.join(art, 'task.json'));
writeJson(path.join(art, 'task.json'), { ...readJson(path.join(art, 'task.json')), size: { budget: 20000 } });
writeJson(path.join(art, 'provenance.json'), { run: RUN, task: 'Backlog task DH-33', release: 'test' });
const refused = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
assert.equal(refused.status, 1);
assert.match(refused.stderr, /^GATE FAILED: /m);
fs.writeFileSync(path.join(art, 'refusals/1.txt'), refused.stderr);
const REASON = refused.stderr.split('\n').find((l) => l.startsWith('GATE FAILED:'));
fs.writeFileSync(path.join(art, 'proposal.md'), good);
const checked = ok(gate(cwd, ['proposal', 'art', '2'], as('check-proposal-r2')));
const saved = ['grill-structure', 'grill-risk'].map((g) => ok(gate(cwd, ['save-grill', 'art', g, '2'], as('save-grills-r2'), JSON.stringify({ findings: [] }))));
const synthesis = ok(gate(cwd, ['save-synthesis', 'art', '2'], as('save-synthesis-r2'), JSON.stringify({ findings: [] })));
assert.equal(gate(cwd, ['settled', 'art']).status, 0, 'round 2 settles');

// Archon's record of that run: every node completed except the refused check, which failed and has no output preview.
const loaded = readJson(path.join(art, 'task.json'));
const outputs = {
  load: `DH-33 version ${loaded.version.slice(0, 12)} at ledger ${'a'.repeat(12)}`, 'check-proposal-r2': checked, 'save-grills-r2': saved.join('\n'),
  'save-synthesis-r2': synthesis, 'resume-route-r2': 'fresh', [`${CYCLE}`]: `${CYCLE} settled`,
};
const states = { provenance: 'completed', load: 'completed', 'draft-r1': 'completed', 'check-proposal-r1': 'failed', 'draft-r2': 'completed', 'check-proposal-r2': 'completed',
  'resume-route-r2': 'completed', 'grill-structure-r2': 'skipped', 'grill-structure-fresh-r2': 'completed', 'grill-risk-r2': 'skipped', 'grill-risk-fresh-r2': 'completed',
  'save-grills-r2': 'completed', 'save-synthesis-r2': 'completed', 'draft-r3': 'skipped', 'check-proposal-r3': 'skipped', [CYCLE]: 'completed', integrity: 'completed', 'final-gate': 'completed' };
const NODES = Object.entries(states).map(([nodeId, state]) => ({
  nodeId, state, ...(outputs[nodeId] === undefined ? {} : { outputPreview: outputs[nodeId] }),
  ...(nodeId === 'check-proposal-r1' && { error: `Bash node 'check-proposal-r1' failed [exit 1]: ${REASON}` }),
}));
const withState = (changes) => NODES.map((n) => ({ ...n, ...(changes[n.nodeId] && { state: changes[n.nodeId] }) }));
const copy = (name) => { const dir = path.join(root, name); fs.cpSync(art, dir, { recursive: true }); return dir; };

test('refusedRounds names the refused rounds only for a failed run whose cycle completed and whose every failed node is a refused check', () => {
  const want = { status: 'failed', cycle: CYCLE };
  assert.deepEqual(refusedRounds(NODES, art, want), [{ round: 1, reason: REASON }]);
  assert.equal(refusedRounds(NODES, art, { ...want, status: 'completed' }), null);
  // No failed node at all is not a refusal: Archon failed the run for a reason this check cannot name.
  assert.equal(refusedRounds(withState({ 'check-proposal-r1': 'completed' }), art, want), null);
  // Another failed node, or a cycle that did not complete (a run refused in every round or in round 3 ends so), is not repaired.
  assert.equal(refusedRounds(withState({ 'draft-r2': 'failed' }), art, want), null);
  assert.equal(refusedRounds(withState({ 'final-gate': 'failed' }), art, want), null);
  assert.equal(refusedRounds(withState({ [CYCLE]: 'failed' }), art, want), null);
  assert.equal(refusedRounds(withState({ [CYCLE]: 'skipped' }), art, want), null);
  // A refusal file that does not exist, or has no GATE FAILED line, is no evidence.
  const bare = copy('no-line');
  fs.writeFileSync(path.join(bare, 'refusals/1.txt'), 'proposal refused\n');
  assert.equal(refusedRounds(NODES, bare, want), null);
  fs.rmSync(path.join(bare, 'refusals/1.txt'));
  assert.equal(refusedRounds(NODES, bare, want), null);
  // Two refused rounds are named in round order; the reason loses control characters and is cut at 300 characters.
  const two = copy('two-rounds');
  fs.writeFileSync(path.join(two, 'refusals/2.txt'), `note\nGATE FAILED: \u001b[31m${'x'.repeat(400)}\u0000\n`);
  const named = refusedRounds([...NODES.filter((n) => n.nodeId !== 'check-proposal-r2'), { nodeId: 'check-proposal-r2', state: 'failed' }].reverse(), two, want);
  assert.deepEqual(named.map((r) => r.round), [1, 2]);
  assert.equal(named[1].reason, `GATE FAILED: [31m${'x'.repeat(400)}`.slice(0, 300));
  assert.ok(!/[\u0000-\u001f]/.test(named[1].reason));
});

test('verifyRun records a refused-then-repaired groom as passed and names the refusal; every other failed run stays blocked', () => {
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = path.join(root, 'home');
  try {
    const p = path.join(root, 'p');
    const yamlRel = 'archon/hornbook/hornbook-groom/hornbook-groom.yaml';
    const relDir = path.join(p, '.harness/releases/test');
    const yamlText = `name: hornbook-groom\nnodes:\n  - id: ${CYCLE}\n    bash: |\n      if true; then echo "${CYCLE} reached its limit of 3 rounds without settling"; exit 1; fi\n`;
    writeFile(path.join(relDir, yamlRel), yamlText);
    const release = { id: 'test', gates: { 'hornbook-groom': ['provenance', 'integrity', 'final-gate'] }, skills: {},
      tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } } };
    const active = (extra = {}) => writeJson(path.join(relDir, 'release.json'), { ...release, ...extra, content: treeHash(relDir, walk(relDir).filter((x) => x !== 'release.json')) });
    active();
    writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
    writeFile(path.join(p, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), yamlText);
    writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', preexisting: {}, reused: {},
      files: { '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml': hashFile(path.join(relDir, yamlRel)) } });
    const sh = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: p, encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    sh('init', '-q', '-b', 'main');
    sh('add', '-A');
    sh('commit', '-qm', 'baseline');
    const baseline = sh('rev-parse', 'HEAD');
    const wt = path.join(root, 'wt');
    sh('worktree', 'add', '-q', wt, baseline);
    // A fake Archon: the linked node binary prints the run detail and exits before running anything.
    const tool = path.join(process.env.HB_HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath));
    fs.mkdirSync(path.dirname(tool), { recursive: true });
    placeStandIn(tool);
    const detailFile = path.join(root, 'detail.json');
    const shim = path.join(root, 'archon-fixture.cjs');
    writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detailFile)}, 'utf8')); process.exit(0);`);
    process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
    const runWith = (runId, { nodes = NODES, status = 'failed', mutate } = {}) => {
      const dir = path.join(root, 'artifacts/runs', runId);
      fs.cpSync(art, dir, { recursive: true });
      writeJson(path.join(dir, 'provenance.json'), { ...readJson(path.join(dir, 'provenance.json')), run: runId });
      mutate?.(dir);
      writeJson(detailFile, { status, working_path: wt, transcript_path: path.join(root, 'logs', `${runId}.jsonl`), nodes: structuredClone(nodes), checkout_baseline: { commit: baseline } });
      return verifyRun(p, runId, 'hornbook-groom');
    };
    const blocked = (record) => {
      assert.equal(record.status, 'failed');
      assert.equal(record.verdict, 'blocked');
      assert.equal(record.outcome, undefined);
      assert.equal(record.archonStatus, undefined);
      assert.equal(record.refusals, undefined);
    };

    // 1 and 2: the repaired run is passed, completed, names Archon's status and the refused round with its gate line.
    const repaired = runWith('repaired');
    assert.deepEqual(repaired.problems, []);
    assert.equal(repaired.status, 'completed');
    assert.equal(repaired.verdict, 'passed');
    assert.equal(repaired.outcome, 'refusal-repaired');
    assert.equal(repaired.archonStatus, 'failed');
    assert.deepEqual(repaired.refusals, [{ round: 1, reason: REASON }]);
    assert.equal(repaired.nodes['check-proposal-r1'], 'failed', "the refused node stays failed in the record, as in Archon's");
    assert.deepEqual(readJson(path.join(repaired.artifacts, 'run-record.json')).refusals, repaired.refusals);
    const line = fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).find((l) => l.run === 'repaired');
    assert.deepEqual([line.verdict, line.outcome], ['passed', 'refusal-repaired']);

    // 3: each of these stays a blocked failed run with Archon's status and no outcome.
    blocked(runWith('other-node-failed', { nodes: withState({ 'draft-r2': 'failed', 'check-proposal-r2': 'completed' }) }));
    blocked(runWith('cycle-not-completed', { nodes: withState({ [CYCLE]: 'failed' }) }));
    blocked(runWith('no-gate-line', { mutate: (dir) => fs.writeFileSync(path.join(dir, 'refusals/1.txt'), 'proposal refused\n') }));
    blocked(runWith('no-failed-node', { nodes: withState({ 'check-proposal-r1': 'completed' }) }));
    // A completed run is untouched by this change: it passes with no outcome.
    const completed = runWith('plain-completed', { status: 'completed', nodes: withState({ 'check-proposal-r1': 'completed' }) });
    assert.equal(completed.outcome, undefined);
    // Another problem the host finds, here a session mismatch, blocks it too and names the problem.
    active({ sessions: { 'hornbook-groom': { 'draft-r1': 'fresh' } } });
    const session = runWith('session-problem');
    blocked(session);
    assert.ok(session.problems.includes('session mismatch: draft-r1 was unrecorded, expected fresh'), session.problems.join('\n'));
    active();
    // A settled round that does not match what the node printed also blocks it.
    const mismatch = runWith('round-mismatch', { mutate: (dir) => fs.appendFileSync(path.join(dir, 'rounds/2/grill-risk.json'), '\n') });
    blocked(mismatch);
    assert.ok(mismatch.problems.some((x) => x.startsWith('round mismatch: round 2: grill-risk.json does not match the hash save-grills-r2 printed')), mismatch.problems.join('\n'));

    // 4: the batch of the repaired record holds the saved round's receipts only and the settled round's proposal.
    const built = buildBatch(repaired, { actor: 'claude:coord', artifacts: repaired.artifacts, status: {} });
    assert.equal(built.refusal, undefined);
    assert.deepEqual(built.batch.receipts.map((r) => `${r.type}:${r.node}`), ['draft:draft-r2', 'grill:grill-structure-r2', 'grill:grill-risk-r2']);
    assert.equal(built.batch.proposal.content, good);
    assert.equal(hash32(path.join(repaired.artifacts, 'proposal.md')), hash32(path.join(repaired.artifacts, 'rounds/2/proposal.md')));
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
