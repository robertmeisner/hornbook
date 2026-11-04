import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { buildBatch, roundProblems, verifyRun } from '../src/archon.mjs';
import { readJson, walk, writeFile, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/groom-6ae7aef1');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const RUN = '6ae7aef1-2edb-4701-ad7c-b5ffec841b72';
const hash32 = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 32);
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
const snapshot = (dir) => Object.fromEntries(walk(dir).map((f) => [f, fs.readFileSync(path.join(dir, f)).toString('base64')]));
const fixtureNodes = () => readJson(path.join(FIXTURE, 'nodes.json'));

// --- gate ---

// The checks node of a harness-task run has the caller variables set, so every case starts without them.
function gate(cwd, args, caller = {}, input = '') {
  const env = { ...process.env };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  Object.assign(env, caller);
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8' });
}
const as = (node, run = 'run1') => ({ WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }) });

function gateDir() {
  const cwd = tmp('hb-gate-');
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), path.join(cwd, '.harness/bin/lib/format.mjs'));
  fs.mkdirSync(path.join(cwd, 'art'));
  for (const f of ['task.json', 'proposal.md']) fs.copyFileSync(path.join(FIXTURE, f), path.join(cwd, 'art', f));
  return { cwd, art: path.join(cwd, 'art') };
}

function refused(res, reason) {
  assert.notEqual(res.status, 0, res.stdout);
  assert.match(res.stderr, reason);
}

test('gate proposal refuses a missing or invalid round and every wrong caller, writing nothing', () => {
  const { cwd, art } = gateDir();
  const nothing = () => assert.ok(!fs.existsSync(path.join(art, 'rounds')) && !fs.existsSync(path.join(art, 'round')));
  for (const round of [[], ['x'], ['0']]) {
    refused(gate(cwd, ['proposal', 'art', ...round], as('check-proposal-r1')), /GATE FAILED: round: /);
    nothing();
  }
  const exec = JSON.stringify({ runId: 'run1', path: 'check-proposal-r1' });
  const cases = [
    [{ ARCHON_NODE_EXECUTION: exec }, /GATE FAILED: caller: WORKFLOW_ID is not set/],
    [{ WORKFLOW_ID: 'run1' }, /GATE FAILED: caller: ARCHON_NODE_EXECUTION is not set/],
    [{ WORKFLOW_ID: 'run1', ARCHON_NODE_EXECUTION: '{not json' }, /GATE FAILED: caller: ARCHON_NODE_EXECUTION is not JSON/],
    [{ WORKFLOW_ID: 'run2', ARCHON_NODE_EXECUTION: exec }, /GATE FAILED: caller: run run1 is not run2/],
    [as('draft-r1'), /GATE FAILED: caller: node draft-r1 is not check-proposal-r1/],
  ];
  for (const [caller, reason] of cases) {
    refused(gate(cwd, ['proposal', 'art', '1'], caller), reason);
    nothing();
  }
});

test('gate proposal saves the round it is given, prints its full version and hash, and refuses repeats and gaps', () => {
  const { cwd, art } = gateDir();
  const res = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  assert.equal(res.status, 0, res.stderr);
  const round = readJson(path.join(art, 'rounds/1/round.json'));
  assert.equal(round.n, 1);
  const m = res.stdout.trim().match(/^round 1: proposal version ([0-9a-f]{64}) sha256 ([0-9a-f]{32})$/);
  assert.ok(m, res.stdout);
  assert.equal(m[1], round.version);
  assert.equal(m[2], hash32(path.join(art, 'rounds/1/proposal.md')));

  const before = snapshot(path.join(art, 'rounds/1'));
  refused(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')), /GATE FAILED: round: round 1 is already saved/);
  assert.deepEqual(snapshot(path.join(art, 'rounds/1')), before);

  refused(gate(cwd, ['proposal', 'art', '3'], as('check-proposal-r3')), /GATE FAILED: round: round 2 is not saved/);
  assert.ok(!fs.existsSync(path.join(art, 'rounds/3')));
});

test('gate save-grill and save-synthesis print what they saved and refuse a wrong node or round', () => {
  const { cwd, art } = gateDir();
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  const findings = JSON.stringify({ findings: [{ id: 'S1', severity: 'should', text: 'a finding' }] });
  const lines = [];
  for (const g of ['grill-structure', 'grill-risk']) {
    const res = gate(cwd, ['save-grill', 'art', g, '1'], as('save-grills-r1'), findings);
    assert.equal(res.status, 0, res.stderr);
    const m = res.stdout.trim().match(new RegExp(`^${g} round 1 sha256 ([0-9a-f]{32})$`));
    assert.ok(m, res.stdout);
    assert.equal(m[1], hash32(path.join(art, `rounds/1/${g}.json`)));
    lines.push(res.stdout.trim());
  }
  assert.ok(lines.join('\n').length < 200, 'both lines fit in Archon\'s output preview');

  const before = snapshot(art);
  const cases = [
    [['save-grill', 'art', 'grill-structure', '1'], as('save-synthesis-r1'), /GATE FAILED: caller: node save-synthesis-r1 is not save-grills-r1/],
    [['save-grill', 'art', 'grill-structure', '2'], as('save-grills-r2'), /GATE FAILED: round: round\/round.json is round 1, not 2/],
    [['save-synthesis', 'art', '1'], as('save-grills-r1'), /GATE FAILED: caller: node save-grills-r1 is not save-synthesis-r1/],
    [['save-synthesis', 'art', '2'], as('save-synthesis-r2'), /GATE FAILED: round: round\/round.json is round 1, not 2/],
  ];
  for (const [args, caller, reason] of cases) {
    refused(gate(cwd, args, caller, findings), reason);
    assert.deepEqual(snapshot(art), before);
  }
  const res = gate(cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), findings);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readJson(path.join(art, 'rounds/1/synthesis.json')).round, 1);
});

test('gate save-review numbers the file by its round and refuses repeats, gaps and wrong callers', () => {
  const { cwd, art } = gateDir();
  writeJson(path.join(art, 'review-head.json'), { head: 'h', tree: 't' });
  const review = JSON.stringify({ verdict: 'changes', findings: [] });
  assert.equal(gate(cwd, ['save-review', 'art', '1'], as('save-review-r1'), review).status, 0);
  const res = gate(cwd, ['save-review', 'art', '2'], as('save-review-r2'), review);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readJson(path.join(art, 'reviews/02.json')).n, 2);
  const before = snapshot(art);
  refused(gate(cwd, ['save-review', 'art', '2'], as('save-review-r2'), review), /GATE FAILED: round: review 2 is already saved/);
  assert.deepEqual(snapshot(art), before);

  const fresh = gateDir();
  writeJson(path.join(fresh.art, 'review-head.json'), { head: 'h', tree: 't' });
  refused(gate(fresh.cwd, ['save-review', 'art', '2'], as('save-review-r2'), review), /GATE FAILED: round: review 1 is not saved/);
  assert.ok(!fs.existsSync(path.join(fresh.art, 'reviews')));
  assert.equal(gate(fresh.cwd, ['save-review', 'art', '1'], as('save-review-r1'), review).status, 0);
  refused(gate(fresh.cwd, ['save-review', 'art', '2'], as('save-review-r1'), review), /GATE FAILED: caller: node save-review-r1 is not save-review-r2/);
  assert.ok(!fs.existsSync(path.join(fresh.art, 'reviews/02.json')));
});

test('the gate tests pass inside a node that already has caller variables set', { skip: process.env.HB_NESTED === '1' }, () => {
  const env = { ...process.env, HB_NESTED: '1', WORKFLOW_ID: 'x', ARCHON_NODE_EXECUTION: '{"runId":"x","path":"verify"}' };
  const res = spawnSync(process.execPath, ['--test', path.join(import.meta.dirname, 'groom-rounds.test.mjs')], { cwd: repoRoot, env, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout.slice(-3000));
});

// --- host-side round check ---

const record = (nodes, status = 'completed') => ({
  run: RUN, workflow: 'harness-groom', status, provenance: { task: 'DH-33', provider: 'codex', requestedModel: 'm' },
  nodes: Object.fromEntries(nodes.map((n) => [n.nodeId, n.state])), outputs: Object.fromEntries(nodes.map((n) => [n.nodeId, n.outputPreview ?? null])),
});
const batchOf = (nodes, art, status) => buildBatch(record(nodes, status), { actor: 'claude:coord', artifacts: art, status: {} }).batch;
const receipts = (batch) => batch.receipts.map((r) => `${r.type}:${r.node}`);
const rounds = (problems) => [...new Set(problems.map((p) => p.round))].sort();

// The run as it should have been: the rogue rounds/1 dropped, the others moved down one, and the
// round-saving nodes' outputs the fixed gate prints for those files.
function renumbered() {
  const art = tmp('hb-groom-');
  for (const f of ['task.json', 'proposal.md']) fs.copyFileSync(path.join(FIXTURE, f), path.join(art, f));
  const nodes = fixtureNodes();
  const set = (id, outputPreview) => Object.assign(nodes.find((n) => n.nodeId === id), { outputPreview });
  for (const [from, to] of [[2, 1], [3, 2]]) {
    const dir = path.join(art, 'rounds', String(to));
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FIXTURE, 'rounds', String(from)))) fs.copyFileSync(path.join(FIXTURE, 'rounds', String(from), f), path.join(dir, f));
    const round = { ...readJson(path.join(dir, 'round.json')), n: to };
    writeJson(path.join(dir, 'round.json'), round);
    for (const f of ['grill-structure.json', 'grill-risk.json', 'synthesis.json']) writeJson(path.join(dir, f), { ...readJson(path.join(dir, f)), round: to });
    set(`check-proposal-r${to}`, `round ${to}: proposal version ${round.version} sha256 ${hash32(path.join(dir, 'proposal.md'))}`);
    set(`save-grills-r${to}`, ['grill-structure', 'grill-risk'].map((g) => `${g} round ${to} sha256 ${hash32(path.join(dir, `${g}.json`))}`).join('\n'));
  }
  return { art, nodes };
}

test('the real run 6ae7aef1 has a round mismatch in every round and records no round receipts', () => {
  const nodes = fixtureNodes();
  assert.deepEqual(rounds(roundProblems(nodes, FIXTURE, 'completed')), [1, 2, 3]);
  const batch = batchOf(nodes, FIXTURE, 'completed');
  assert.deepEqual(batch.receipts.filter((r) => ['draft', 'grill', 'recheck'].includes(r.type)), []);
  assert.deepEqual(batch.snapshots, []);
  assert.equal(batch.proposal, undefined);
});

test('the renumbered run matches and records the round-1 Grill and the round-2 rechecks', () => {
  const { art, nodes } = renumbered();
  assert.deepEqual(roundProblems(nodes, art, 'completed'), []);
  const batch = batchOf(nodes, art, 'completed');
  assert.deepEqual(receipts(batch), ['draft:draft-r1', 'grill:grill-structure-r1', 'grill:grill-risk-r1', 'draft:draft-r2', 'recheck:grill-structure-r2', 'recheck:grill-risk-r2']);
  assert.equal(batch.snapshots.length, 2);
  assert.equal(batch.proposal.content, fs.readFileSync(path.join(FIXTURE, 'proposal.md'), 'utf8'));
  assert.equal(batch.proposal.expectVersion, readJson(path.join(FIXTURE, 'task.json')).version);
});

test('groom receipts name the host and requested model of their own binding, falling back to provenance', () => {
  const { art, nodes } = renumbered();
  const bindings = { 'grill-risk-r1': { provider: 'codex', requestedModel: 'gpt-6.1-sol' }, 'draft-r1': { provider: 'claude', requestedModel: 'opus' } };
  const { batch } = buildBatch({ ...record(nodes), bindings }, { actor: 'claude:coord', artifacts: art, status: {} });
  const actor = (node) => { const a = batch.receipts.find((r) => r.node === node).actor; return `${a.host}/${a.model}`; };
  assert.deepEqual(['grill-risk-r1', 'draft-r1', 'grill-structure-r1'].map(actor), ['codex/gpt-6.1-sol', 'claude/opus', 'codex/m']);
});

test('a changed round-1 file or an unfinished round-1 node blocks round 1 only', () => {
  const state = (id, s) => (nodes) => { nodes.find((n) => n.nodeId === id).state = s; };
  const mutations = {
    'grill findings emptied': (nodes, art) => { const f = path.join(art, 'rounds/1/grill-structure.json'); writeJson(f, { ...readJson(f), findings: [] }); },
    'proposal swapped': (nodes, art) => fs.copyFileSync(path.join(art, 'rounds/2/proposal.md'), path.join(art, 'rounds/1/proposal.md')),
    'version with the same prefix': (nodes, art) => {
      const f = path.join(art, 'rounds/1/round.json');
      const round = readJson(f);
      const other = round.version.slice(0, 12) + (round.version[12] === '0' ? '1' : '0') + round.version.slice(13);
      writeJson(f, { ...round, version: other });
    },
    'save-grills-r1 not completed': state('save-grills-r1', 'failed'),
    'grill-structure-r1 not completed': state('grill-structure-r1', 'failed'),
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const { art, nodes } = renumbered();
    mutate(nodes, art);
    assert.deepEqual(rounds(roundProblems(nodes, art, 'completed')), [1], name);
    const batch = batchOf(nodes, art, 'completed');
    assert.deepEqual(receipts(batch), ['draft:draft-r2', 'recheck:grill-structure-r2', 'recheck:grill-risk-r2'], name);
    assert.equal(batch.proposal, undefined, name);
  }
});

test('a missing round folder or proposal check, or a changed final proposal, blocks that round', () => {
  let { art, nodes } = renumbered();
  fs.rmSync(path.join(art, 'rounds/2'), { recursive: true });
  assert.ok(rounds(roundProblems(nodes, art, 'completed')).includes(2));

  ({ art, nodes } = renumbered());
  assert.ok(rounds(roundProblems(nodes.filter((n) => n.nodeId !== 'check-proposal-r2'), art, 'completed')).includes(2));

  ({ art, nodes } = renumbered());
  fs.appendFileSync(path.join(art, 'proposal.md'), '\nchanged\n');
  assert.deepEqual(rounds(roundProblems(nodes, art, 'completed')), [2]);
  assert.equal(batchOf(nodes, art, 'completed').proposal, undefined);
});

test('a folder that is not a round number is a problem and records nothing', () => {
  const { art, nodes } = renumbered();
  fs.cpSync(path.join(art, 'rounds/1'), path.join(art, 'rounds/x'), { recursive: true });
  assert.deepEqual(rounds(roundProblems(nodes, art, 'completed')), [null]);
  const batch = batchOf(nodes, art, 'completed');
  assert.ok(!receipts(batch).some((r) => r.endsWith('-rx')));
  assert.equal(batch.proposal, undefined);
});

test('verifyRun blocks a harness-groom run with round mismatches and records node outputs', () => {
  const root = tmp('hb-verify-');
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = path.join(root, 'home');
  const p = path.join(root, 'p');
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt, { recursive: true });
  const release = { id: 'test', gates: { 'harness-groom': ['provenance', 'final-gate'] }, tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } } };
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), release);
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  const tool = path.join(process.env.HB_HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  fs.copyFileSync(process.execPath, tool);
  // A fake Archon: the copied node binary prints the run detail and exits before running anything.
  const detail = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-fixture.cjs');
  writeFile(shim, `process.stdout.write(require('fs').readFileSync(${JSON.stringify(detail)}, 'utf8')); process.exit(0);`);
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  const runWith = (runId, art, nodes) => {
    fs.cpSync(art, path.join(root, 'artifacts/runs', runId), { recursive: true });
    writeJson(detail, { status: 'completed', working_path: wt, transcript_path: path.join(root, 'logs', `${runId}.jsonl`), nodes });
    return verifyRun(p, runId, 'harness-groom');
  };
  try {
    const real = runWith(RUN, FIXTURE, fixtureNodes());
    assert.equal(real.verdict, 'blocked');
    const mismatches = real.problems.filter((x) => x.startsWith('round mismatch:'));
    assert.ok(mismatches.length && mismatches.every((x) => /^round mismatch: round \d+: /.test(x)), real.problems.join('\n'));
    assert.deepEqual([...new Set(mismatches.map((x) => x.match(/round (\d+):/)[1]))], ['1', '2', '3']);
    assert.equal(real.outputs['check-proposal-r1'], 'round 2: proposal version 36771348641a');
    const { art, nodes } = renumbered();
    const fixed = runWith('renumbered', art, nodes);
    assert.deepEqual(fixed.problems, []);
    assert.equal(fixed.verdict, 'passed');
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('the README and the guide say which rounds are recorded and what a mismatch does', () => {
  for (const f of ['README.md', 'docs/guide.md']) {
    const text = fs.readFileSync(path.join(repoRoot, f), 'utf8').replace(/\s+/g, ' ');
    for (const phrase of [/bash nodes printed/, /round mismatch/, /task text unchanged/]) assert.ok(phrase.test(text), `${f}: ${phrase}`);
  }
});
