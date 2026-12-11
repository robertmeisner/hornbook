import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { buildBatch, roundProblems, verifyRun } from '../src/archon.mjs';
import { readJson, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { parseTask, proposalProblems, renderTask, SECTIONS, SIZE_CLASSES, setField, taskSize, taskVersion } from '../components/backlog/lib/format.mjs';
import { guideText } from './guide-text.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/groom-6ae7aef1');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const RUN = '6ae7aef1-2edb-4701-ad7c-b5ffec841b72';
const hash32 = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 32);
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
const snapshot = (dir) => Object.fromEntries(walk(dir).map((f) => [f, fs.readFileSync(path.join(dir, f)).toString('base64')]));
const fixtureNodes = () => readJson(path.join(FIXTURE, 'nodes.json'));

// --- gate ---

// The checks node of a hornbook-task run has the caller variables set, so every case starts without them.
function gate(cwd, args, caller = {}, input = '') {
  const env = { ...process.env };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  Object.assign(env, caller);
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8', windowsHide: true });
}
const as = (node, run = 'run1') => ({ WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }) });

// load-task records the task with its size; only size.budget matters to the gate. The save-review cases need real
// commits, so every gate folder is a git repository with one commit.
function gateDir(budget = 20000) {
  const cwd = tmp('hb-gate-');
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), path.join(cwd, '.harness/bin/lib/format.mjs'));
  fs.mkdirSync(path.join(cwd, 'art'));
  for (const f of ['task.json', 'proposal.md']) fs.copyFileSync(path.join(FIXTURE, f), path.join(cwd, 'art', f));
  writeJson(path.join(cwd, 'art/task.json'), { ...readJson(path.join(FIXTURE, 'task.json')), size: { budget } });
  const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  git('add', '-A');
  git('commit', '-qm', 'base');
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
  // The version line comes first; the size lines after it are informational.
  const m = res.stdout.split('\n')[0].match(/^round 1: proposal version ([0-9a-f]{64}) sha256 ([0-9a-f]{32})$/);
  assert.ok(m, res.stdout);
  assert.equal(m[1], round.version);
  assert.equal(m[2], hash32(path.join(art, 'rounds/1/proposal.md')));
  // The round holds the size, class and check count of the drafted text; task.json here has no class at all.
  assert.deepEqual(readJson(path.join(art, 'round/round.json')), round);
  assert.equal(round.sizes.length, 1);
  const [own] = round.sizes;
  assert.deepEqual(Object.keys(own), ['file', 'chars', 'budget', 'class', 'criteria', 'steps', 'paths', 'checks']);
  assert.equal(own.file, 'proposal.md');
  assert.ok(res.stdout.includes(`round 1: proposal size ${own.chars} of ${own.budget} characters, class ${own.class}`), res.stdout);
  assert.ok(own.criteria > 0 && own.checks >= own.criteria, JSON.stringify(own));

  const before = snapshot(path.join(art, 'rounds/1'));
  refused(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')), /GATE FAILED: round: round 1 is already saved/);
  assert.deepEqual(snapshot(path.join(art, 'rounds/1')), before);

  refused(gate(cwd, ['proposal', 'art', '3'], as('check-proposal-r3')), /GATE FAILED: round: round 2 is not saved or refused/);
  assert.ok(!fs.existsSync(path.join(art, 'rounds/3')));
});

test('a refused first proposal permits repair and uses the first saved proposal as the stub baseline', () => {
  const { cwd, art } = gateDir();
  const original = proposalOf(padTo(10000, SMALL, []), []);
  const task = readJson(path.join(art, 'task.json'));
  task.sections.acceptance = [];
  writeJson(path.join(art, 'task.json'), task);
  fs.writeFileSync(path.join(art, 'proposal.md'), 'invalid');
  const refusal = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  assert.notEqual(refusal.status, 0);
  assert.match(refusal.stderr, /GATE FAILED/);
  assert.ok(!fs.existsSync(path.join(art, 'rounds/1')));
  writeFile(path.join(art, 'refusals/1.txt'), refusal.stderr);
  fs.writeFileSync(path.join(art, 'proposal.md'), original);
  assert.equal(gate(cwd, ['proposal', 'art', '2'], as('check-proposal-r2')).status, 0);
  for (const g of ['grill-structure', 'grill-risk']) assert.equal(gate(cwd, ['save-grill', 'art', g, '2'], as('save-grills-r2'), '{"findings":[]}').status, 0);
  const result = gate(cwd, ['save-synthesis', 'art', '2'], as('save-synthesis-r2'), '{"findings":[]}');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!readJson(path.join(art, 'synthesis.json')).findings.some((f) => f.id === 'GROWTH'));
  assert.equal(settledCode(cwd), 0);
  fs.writeFileSync(path.join(art, 'proposal.md'), proposalOf(padTo(16000, SMALL, []), []));
  assert.equal(gate(cwd, ['proposal', 'art', '3'], as('check-proposal-r3')).status, 0);
  const next = gate(cwd, ['save-synthesis', 'art', '3'], as('save-synthesis-r3'), '{"findings":[]}');
  assert.equal(next.status, 0, next.stderr);
  assert.match(readJson(path.join(art, 'synthesis.json')).findings.find((f) => f.id === 'GROWTH').text, /first saved proposal of 10000 characters/);
});

test('a size measurement that fails still saves the round, without sizes, and one line says why', () => {
  const { cwd, art } = gateDir();
  // The gate's copy of the task format measures nothing: its size function throws.
  const lib = path.join(cwd, '.harness/bin/lib');
  fs.renameSync(path.join(lib, 'format.mjs'), path.join(lib, 'format-real.mjs'));
  fs.writeFileSync(path.join(lib, 'format.mjs'), "export * from './format-real.mjs';\nexport function taskSize() { throw new Error('size table unreadable'); }\n");
  const res = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  assert.equal(res.status, 0, res.stderr);
  const round = readJson(path.join(art, 'rounds/1/round.json'));
  assert.deepEqual(Object.keys(round), ['n', 'version']);
  assert.deepEqual(readJson(path.join(art, 'round/round.json')), round);
  assert.match(res.stdout, /^round 1: proposal version [0-9a-f]{64} sha256 [0-9a-f]{32}\nround 1: sizes not measured: size table unreadable\n$/);
});

test('gate save-grill and save-synthesis print what they saved and refuse a wrong node or round', () => {
  const { cwd, art } = gateDir();
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  const findings = JSON.stringify({ findings: [{ id: 'S1', severity: 'blocker', text: 'a finding' }] });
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
  // The second line binds the saved file to the hash the host checks when a run reaches its limit.
  const [count, saved] = res.stdout.trim().split('\n');
  assert.match(count, /^round 1: 1 material finding\(s\)$/);
  assert.equal(saved, `save-synthesis round 1 sha256 ${hash32(path.join(art, 'rounds/1/synthesis.json'))}`);
});

test('gate save-review numbers the file by its round and refuses repeats, gaps and wrong callers', () => {
  const { cwd, art } = gateDir();
  const capture = (dir, n) => assert.equal(gate(dir, ['head', 'art', String(n)], as(`review-head-r${n}`)).status, 0);
  const review = JSON.stringify({ verdict: 'changes', findings: [] });
  capture(cwd, 1);
  assert.equal(gate(cwd, ['save-review', 'art', '1'], as('save-review-r1'), review).status, 0);
  capture(cwd, 2);
  const res = gate(cwd, ['save-review', 'art', '2'], as('save-review-r2'), review);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readJson(path.join(art, 'reviews/02.json')).n, 2);
  const before = snapshot(art);
  refused(gate(cwd, ['save-review', 'art', '2'], as('save-review-r2'), review), /GATE FAILED: round: review 2 is already saved/);
  assert.deepEqual(snapshot(art), before);

  const fresh = gateDir();
  capture(fresh.cwd, 1);
  refused(gate(fresh.cwd, ['save-review', 'art', '2'], as('save-review-r2'), review), /GATE FAILED: round: review 1 is not saved/);
  assert.ok(!fs.existsSync(path.join(fresh.art, 'reviews')));
  assert.equal(gate(fresh.cwd, ['save-review', 'art', '1'], as('save-review-r1'), review).status, 0);
  refused(gate(fresh.cwd, ['save-review', 'art', '2'], as('save-review-r1'), review), /GATE FAILED: caller: node save-review-r1 is not save-review-r2/);
  assert.ok(!fs.existsSync(path.join(fresh.art, 'reviews/02.json')));
});

test('the gate tests pass inside a node that already has caller variables set', { skip: process.env.HB_NESTED === '1' || (process.versions.bun && "under Bun: the case starts Node's test runner (node --test), which Bun's runner does not replace") }, () => {
  const env = { ...process.env, HB_NESTED: '1', WORKFLOW_ID: 'x', ARCHON_NODE_EXECUTION: '{"runId":"x","path":"verify"}' };
  const res = spawnSync(process.execPath, ['--test', path.join(import.meta.dirname, 'groom-rounds.test.mjs')], { cwd: repoRoot, env, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stdout.slice(-3000));
});

// --- host-side round check ---

const record = (nodes, status = 'completed') => ({
  run: RUN, workflow: 'hornbook-groom', status, provenance: { task: 'DH-33', provider: 'codex', requestedModel: 'm' },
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
  // The identity every applying groom batch must confirm: the run named its task in provenance.json too.
  writeJson(path.join(art, 'provenance.json'), { run: RUN, task: 'Backlog task DH-33' });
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
    const synthesis = readJson(path.join(dir, 'synthesis.json'));
    writeJson(path.join(dir, 'questions.json'), { round: to, questions: synthesis.findings.filter((f) => f.kind === 'question').map(({ id, text }) => ({ id, text })) });
    set(`save-synthesis-r${to}`, `save-synthesis round ${to} sha256 ${hash32(path.join(dir, 'synthesis.json'))}`);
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
    assert.deepEqual(receipts(batch), ['draft:draft-r2', 'grill:grill-structure-r2', 'grill:grill-risk-r2'], name);
    assert.equal(batch.proposal, undefined, name);
  }
});

test('a refused first round records later first reviews as grills and never fabricates a receipt', () => {
  const { art, nodes } = renumbered();
  fs.rmSync(path.join(art, 'rounds/1'), { recursive: true });
  const check = nodes.find((n) => n.nodeId === 'check-proposal-r1');
  Object.assign(check, { state: 'failed', outputPreview: 'round 1: proposal refused' });
  assert.deepEqual(roundProblems(nodes, art, 'completed'), []);
  assert.deepEqual(receipts(batchOf(nodes, art, 'completed')), ['draft:draft-r2', 'grill:grill-structure-r2', 'grill:grill-risk-r2']);
  check.outputPreview = 'unexpected failure';
  assert.ok(rounds(roundProblems(nodes, art, 'completed')).includes(1));
  // AC 6: the workflow's refusals/<n>.txt is evidence that the missing round was refused, whatever its check printed.
  fs.mkdirSync(path.join(art, 'refusals'), { recursive: true });
  fs.writeFileSync(path.join(art, 'refusals/1.txt'), 'round 1: proposal refused for its format\n');
  assert.deepEqual(roundProblems(nodes, art, 'completed'), []);
  fs.rmSync(path.join(art, 'refusals/1.txt'));
  assert.ok(rounds(roundProblems(nodes, art, 'completed')).includes(1));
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

test('verifyRun blocks a hornbook-groom run with round or session mismatches, checking sessions against the run release', () => {
  const root = tmp('hb-verify-');
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = path.join(root, 'home');
  const p = path.join(root, 'p');
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt, { recursive: true });
  const release = { id: 'test', gates: { 'hornbook-groom': ['provenance', 'final-gate'] }, tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } } };
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), release);
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  const tool = path.join(process.env.HB_HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  placeStandIn(tool);
  // A fake Archon: the linked node binary prints the run detail and exits before running anything.
  const detail = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-fixture.cjs');
  writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detail)}, 'utf8')); process.exit(0);`);
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  const runWith = (runId, art, nodes, baseline = testBase) => {
    fs.cpSync(art, path.join(root, 'artifacts/runs', runId), { recursive: true });
    const checkout = baseline ? { checkout_baseline: { commit: baseline } } : {};
    writeJson(detail, { status: 'completed', working_path: wt, transcript_path: path.join(root, 'logs', `${runId}.jsonl`), nodes, ...checkout });
    return verifyRun(p, runId, 'hornbook-groom');
  };
  const sh = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: p, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  // An older installed release, trusted as in run-release.test.mjs: its content hash matches its folder, and a
  // baseline commit holds the ledger activating it would record. It has no harness files, so that ledger is empty.
  // alter changes the folder after hashing, so the release no longer matches its content hash.
  const olderRelease = (id, extra = {}, { alter = false } = {}) => {
    const dir = path.join(p, '.harness/releases', id);
    if (alter) writeFile(path.join(dir, 'rules/r/rule.md'), 'rule\n');
    writeJson(path.join(dir, 'release.json'), { id, content: treeHash(dir), skills: {}, gates: release.gates, ...extra });
    if (alter) fs.appendFileSync(path.join(dir, 'rules/r/rule.md'), 'x');
    const ledger = path.join(p, '.harness/ledger.json');
    const active = fs.readFileSync(ledger);
    writeJson(ledger, { release: id, files: {}, preexisting: {}, reused: {} });
    sh('add', '.harness/ledger.json');
    sh('commit', '-qm', `baseline on ${id}`);
    fs.writeFileSync(ledger, active);
    return sh('rev-parse', 'HEAD');
  };
  // The active release as the build records it: its folder hashes to its content, and a baseline commit holds the ledger
  // that activating it records (no harness files, so it is empty). A run that names it is checked against both.
  const activeRelease = (extra = {}) => {
    const dir = path.join(p, '.harness/releases/test');
    const files = walk(dir).filter((f) => f !== 'release.json' && f !== 'harness.lock.json');
    writeJson(path.join(dir, 'release.json'), { ...release, skills: {}, ...extra, content: treeHash(dir, files) });
  };
  activeRelease();
  sh('init', '-q', '-b', 'main');
  writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', files: {}, preexisting: {}, reused: {} });
  sh('add', '.harness/ledger.json');
  sh('commit', '-qm', 'baseline on test');
  const testBase = sh('rev-parse', 'HEAD');
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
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
    // Sessions are checked against the release the run's provenance names, not the active one.
    activeRelease({ sessions: { 'hornbook-groom': { 'draft-r2': { resume: 'draft-r1' } } } });
    sh('init', '-q', '-b', 'main');
    const baselines = {
      'old-none': olderRelease('old-none'),
      'old-fresh': olderRelease('old-fresh', { sessions: { 'hornbook-groom': { 'draft-r2': 'fresh' } } }),
      'old-altered': olderRelease('old-altered', { sessions: { 'hornbook-groom': { 'draft-r2': { resume: 'draft-r1' } } } }, { alter: true }),
    };
    const onRelease = (id) => {
      const { art: a, nodes: n } = renumbered();
      writeJson(path.join(a, 'provenance.json'), { release: id });
      n.find((x) => x.nodeId === 'draft-r2').execution = { binding: { sessionOrigin: 'fresh' } };
      return runWith(`on-${id}`, a, n, baselines[id]);
    };
    const current = onRelease('test');
    assert.equal(current.verdict, 'blocked');
    assert.deepEqual(current.problems, ['session mismatch: draft-r2 was fresh, expected resumed from draft-r1']);
    for (const id of ['old-none', 'old-fresh']) {
      const old = onRelease(id);
      assert.deepEqual(old.problems, [], id);
      assert.equal(old.verdict, 'passed', id);
    }
    // A release that cannot be trusted is not checked against at all: its sessions would flag draft-r2, but only the release problem is reported.
    const untrusted = onRelease('old-altered');
    assert.deepEqual(untrusted.problems, ['release old-altered named in provenance.json does not match its content hash; not verified against another release']);
    assert.equal(untrusted.verdict, 'blocked');
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

// --- task size budget and split drafts ---

const sizeOfFile = (f) => {
  const p = parseTask(fs.readFileSync(f, 'utf8'));
  return taskSize({ id: p.meta.id, version: taskVersion(p), title: p.meta.title, meta: p.meta, sections: p.sections, paths: p.meta.paths, integration: p.meta.integration }, {});
};
const PROPOSAL_SIZE = sizeOfFile(path.join(FIXTURE, 'proposal.md'));
// A child draft of the fixture proposal: id <task id>.<k>, with `extra` characters added to its Description.
const draft = (art, k, extra = 0) => {
  const text = setField(fs.readFileSync(path.join(art, 'proposal.md'), 'utf8'), 'id', `DH-33.${k}`);
  return text.replace('<!-- SECTION:DESCRIPTION:BEGIN -->\n', `<!-- SECTION:DESCRIPTION:BEGIN -->\n${'x'.repeat(extra)}${extra ? '\n' : ''}`);
};
const writeDrafts = (art, drafts) => {
  fs.mkdirSync(path.join(art, 'split'), { recursive: true });
  for (const [name, text] of Object.entries(drafts)) fs.writeFileSync(path.join(art, 'split', name), text);
};
// Archon keeps the first 200 characters of a node's output (docs/upstream/DH-9/evidence.md, candidate 5).
const preview = (s) => (s.length > 200 ? `${s.slice(0, 200)}...` : s);
const splitHashOf = (dir, m) => createHash('sha256').update(Array.from({ length: m }, (_, i) => `${i + 1}.md\0${hash32(path.join(dir, `${i + 1}.md`))}\n`).join('')).digest('hex').slice(0, 32);

test('gate proposal prints the split hash second and the sizes after it; the host checks the hash from the cut preview', () => {
  const { cwd, art } = gateDir();
  const nodes = [];
  const outputs = [];
  for (const n of [1, 2, 3]) {
    if (n === 3) writeDrafts(art, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${i + 1}.md`, draft(art, i + 1)])));
    const res = gate(cwd, ['proposal', 'art', String(n)], as(`check-proposal-r${n}`));
    assert.equal(res.status, 0, res.stderr);
    outputs.push(res.stdout.trim());
    nodes.push({ nodeId: `check-proposal-r${n}`, state: 'completed', outputPreview: preview(res.stdout.trim()) });
  }
  const saved = [];
  for (const g of ['grill-structure', 'grill-risk']) {
    const res = gate(cwd, ['save-grill', 'art', g, '3'], as('save-grills-r3'), '{"findings":[]}');
    assert.equal(res.status, 0, res.stderr);
    saved.push(res.stdout.trim());
    nodes.push({ nodeId: `${g}-r3`, state: 'completed' });
  }
  nodes.push({ nodeId: 'save-grills-r3', state: 'completed', outputPreview: saved.join('\n') });
  const lines = outputs[2].split('\n');
  const dir = path.join(art, 'rounds/3/split');
  assert.match(lines[0], /^round 3: proposal version [0-9a-f]{64} sha256 [0-9a-f]{32}$/);
  assert.equal(lines[1], `round 3: split 12 sha256 ${splitHashOf(dir, 12)}`);
  assert.equal(lines[2], `round 3: proposal size ${PROPOSAL_SIZE.chars} of 20000 characters, class ${PROPOSAL_SIZE.class}`);
  assert.deepEqual(lines.slice(3), Array.from({ length: 12 }, (_, i) => {
    const d = sizeOfFile(path.join(dir, `${i + 1}.md`));
    return `round 3: split ${i + 1} size ${d.chars} of 20000 characters, class ${d.class}`;
  }));
  assert.ok(outputs[2].length > 200 && `${lines[0]}\n${lines[1]}`.length <= 200, 'the preview is cut after the split line');
  assert.ok(!outputs[1].includes('split'), 'a round without drafts prints no split line');
  assert.deepEqual(roundProblems(nodes, art, 'completed'), []);

  const problemRounds = (mutate) => {
    const copy = tmp('hb-split-');
    fs.cpSync(art, copy, { recursive: true });
    mutate(copy);
    return rounds(roundProblems(nodes, copy, 'completed'));
  };
  assert.deepEqual(problemRounds((a) => fs.appendFileSync(path.join(a, 'rounds/3/split/5.md'), 'changed\n')), [3], 'a changed draft');
  assert.deepEqual(problemRounds((a) => fs.rmSync(path.join(a, 'rounds/3/split/12.md'))), [3], 'a removed draft');
  assert.deepEqual(problemRounds((a) => fs.rmSync(path.join(a, 'rounds/3/split'), { recursive: true })), [3], 'drafts removed');
  assert.deepEqual(problemRounds((a) => fs.cpSync(path.join(a, 'rounds/3/split'), path.join(a, 'rounds/1/split'), { recursive: true })), [1], 'drafts without a split line');
});

test('a settled four-draft split remains hash-bound and rejects a changed child', () => {
  const { cwd, art } = gateDir();
  writeDrafts(art, Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`${i + 1}.md`, draft(art, i + 1)])));
  const proposal = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  assert.equal(proposal.status, 0, proposal.stderr);
  const nodes = [{ nodeId: 'check-proposal-r1', state: 'completed', outputPreview: preview(proposal.stdout.trim()) }];
  const saved = [];
  for (const g of ['grill-structure', 'grill-risk']) {
    const res = gate(cwd, ['save-grill', 'art', g, '1'], as('save-grills-r1'), '{"findings":[]}');
    assert.equal(res.status, 0, res.stderr);
    saved.push(res.stdout.trim());
    nodes.push({ nodeId: `${g}-r1`, state: 'completed' });
  }
  nodes.push({ nodeId: 'save-grills-r1', state: 'completed', outputPreview: saved.join('\n') });
  assert.match(proposal.stdout, /^round 1: split 4 sha256 [0-9a-f]{32}$/m);
  assert.deepEqual(roundProblems(nodes, art, 'completed'), []);
  fs.appendFileSync(path.join(art, 'rounds/1/split/4.md'), 'changed\n');
  assert.ok(roundProblems(nodes, art, 'completed').some((p) => p.problem.includes('split/ does not match')));
});

test('gate proposal refuses misnamed or wrong split drafts before writing, and moves good ones into the round', () => {
  const ok = (art) => draft(art, 1);
  const cases = [
    ['x.md', (art) => ({ 'x.md': ok(art) }), /GATE FAILED: split\/x\.md: /],
    ['gap', (art) => ({ '2.md': draft(art, 2) }), /GATE FAILED: split\/2\.md: /],
    ['wrong id', (art) => ({ '1.md': draft(art, 2) }), /GATE FAILED: split\/1\.md: id DH-33\.2, expected DH-33\.1/],
    ['wrong po', (art) => ({ '1.md': setField(ok(art), 'po', 'human:someone') }), /GATE FAILED: split\/1\.md: a draft must keep the task's po and owner/],
    ['not a task', () => ({ '1.md': 'no front matter' }), /GATE FAILED: split\/1\.md: not a task file/],
  ];
  for (const [name, drafts, reason] of cases) {
    const { cwd, art } = gateDir();
    writeDrafts(art, drafts(art));
    const res = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
    assert.notEqual(res.status, 0, name);
    assert.match(res.stderr, reason, name);
    assert.ok(!fs.existsSync(path.join(art, 'rounds')) && !fs.existsSync(path.join(art, 'round')), name);
  }
  const { cwd, art } = gateDir();
  writeDrafts(art, { '1.md': ok(art) });
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  assert.ok(!fs.existsSync(path.join(art, 'split')));
  assert.equal(fs.readFileSync(path.join(art, 'rounds/1/split/1.md'), 'utf8'), ok(art));
  const res = gate(cwd, ['proposal', 'art', '2'], as('check-proposal-r2'));
  assert.equal(res.status, 0, res.stderr);
  assert.ok(!fs.existsSync(path.join(art, 'rounds/2/split')) && !/split/.test(res.stdout));
});

// One round with its grills and synthesis saved through the gate.
function savedRound(budget, drafts = {}, synthesis = []) {
  const { cwd, art } = gateDir(budget);
  if (Object.keys(drafts).length) writeDrafts(art, drafts);
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  const none = JSON.stringify({ findings: [] });
  for (const g of ['grill-structure', 'grill-risk']) assert.equal(gate(cwd, ['save-grill', 'art', g, '1'], as('save-grills-r1'), none).status, 0);
  const res = gate(cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), JSON.stringify({ findings: synthesis }));
  assert.equal(res.status, 0, res.stderr);
  return { cwd, art, res };
}
const sizeFinding = { id: 'SIZE', severity: 'blocker', text: 'from a model' };
const settledCode = (cwd) => gate(cwd, ['settled', 'art']).status;

test('the gate drops a model SIZE finding and adds its own when a round file is over budget', () => {
  const { cwd, art } = gateDir();
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  const grill = JSON.stringify({ findings: [sizeFinding, { id: 'S1', severity: 'should', text: 'kept' }] });
  assert.equal(gate(cwd, ['save-grill', 'art', 'grill-risk', '1'], as('save-grills-r1'), grill).status, 0);
  assert.deepEqual(readJson(path.join(art, 'rounds/1/grill-risk.json')).findings.map((f) => f.id), ['S1']);

  let { art: a, res } = savedRound(20000, {}, [sizeFinding]);
  assert.deepEqual(readJson(path.join(a, 'rounds/1/synthesis.json')).findings, []);
  assert.match(res.stdout, /round 1: 0 material finding/);

  const budget = PROPOSAL_SIZE.chars - 1;
  ({ art: a, res } = savedRound(budget, {}, [sizeFinding]));
  const sections = PROPOSAL_SIZE.largest.map((s) => `${s.section} ${s.chars}`).join(', ');
  const findings = readJson(path.join(a, 'rounds/1/synthesis.json')).findings;
  assert.deepEqual(findings, [{ id: 'SIZE', severity: 'blocker', text: `proposal.md is ${PROPOSAL_SIZE.chars} characters, over the budget of ${budget}; largest sections: ${sections}. Tighten or replace text, or split the task.` }]);
  assert.match(res.stdout, /round 1: 1 material finding/);

  ({ art: a } = savedRound(PROPOSAL_SIZE.chars, { '1.md': draft(art, 1, 10) }));
  assert.match(readJson(path.join(a, 'rounds/1/synthesis.json')).findings[0].text, /^split\/1\.md is \d+ characters, over the budget of \d+; largest sections: Implementation Plan \d+, /);
});

test('a round settles on its own files: SIZE findings are ignored, an over-budget proposal or draft never settles', () => {
  assert.equal(settledCode(savedRound(PROPOSAL_SIZE.chars).cwd), 0, 'at the budget');
  let { cwd, art } = savedRound(PROPOSAL_SIZE.chars);
  writeJson(path.join(art, 'synthesis.json'), { ...readJson(path.join(art, 'synthesis.json')), findings: [sizeFinding] });
  assert.equal(settledCode(cwd), 0, 'a stale SIZE finding');

  ({ cwd, art } = savedRound(PROPOSAL_SIZE.chars - 1));
  writeJson(path.join(art, 'synthesis.json'), { ...readJson(path.join(art, 'synthesis.json')), findings: [] });
  assert.equal(settledCode(cwd), 1, 'an over-budget proposal with its SIZE finding removed');

  const fresh = gateDir();
  assert.equal(settledCode(savedRound(PROPOSAL_SIZE.chars, { '1.md': draft(fresh.art, 1, 10) }).cwd), 1, 'an over-budget draft');

  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  // Integrity runs whatever the cycle did, so an unsettled run still proves its release, baseline and worktree.
  const integrity = yaml.slice(yaml.indexOf('- id: integrity'), yaml.indexOf('- id: final-gate'));
  assert.match(integrity, /trigger_rule: all_done/);
  assert.match(integrity, /gate\.mjs verify \{\{releaseId\}\} \{\{coreDigest\}\}/);
  assert.match(integrity, /gate\.mjs untouched "\$ARTIFACTS_DIR"/);
  assert.match(integrity, /test -z "\$\(git status --porcelain\)"/);
  // Settlement stays apart in final-gate, which runs only after integrity.
  assert.match(yaml.slice(yaml.indexOf('- id: final-gate')), /depends_on: \[integrity\]/);
  const finalGate = yaml.slice(yaml.indexOf('- id: final-gate'));
  assert.match(finalGate, /gate\.mjs settled "\$ARTIFACTS_DIR"/);
  assert.doesNotMatch(finalGate, /untouched|status --porcelain|gate\.mjs verify/);
});

// --- size classes, SPLIT and GROWTH ---

// The fixture proposal's sections and paths, and the run-text size of a task with them.
const BASE = parseTask(fs.readFileSync(path.join(FIXTURE, 'proposal.md'), 'utf8'));
// The size the gate measures for a proposal built from BASE: the same title, paths and integration branch.
const sizeOf = (sections, paths = BASE.meta.paths) => taskSize({ id: 'DH-33', version: 'x'.repeat(64), title: BASE.meta.title, meta: { ...BASE.meta, paths }, sections, paths, integration: BASE.meta.integration }, {});
const measure = (sections, paths = BASE.meta.paths) => sizeOf(sections, paths).chars;
// The Description padded so that the task's run-text size is exactly `chars`.
const padTo = (chars, sections = BASE.sections, paths = BASE.meta.paths) => ({ ...sections, description: `${sections.description}${'x'.repeat(chars - measure(sections, paths))}` });
const proposalOf = (sections = BASE.sections, paths = BASE.meta.paths) => renderTask({ ...BASE.meta, paths }, sections);
const SMALL = { description: 'Short.', scope: 'The change.', excluded: 'Nothing else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '', notes: '', summary: '' };

test('the independent criteria and plan boundaries reach L at 11, with a recorded keep-whole exception', () => {
  const prompt = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  assert.match(prompt, /either acceptance criteria or plan steps exceed 6, regardless of character or path size, unless Implementation Notes record a coordinator decision to keep the task whole/);
  assert.match(prompt, /For smaller tasks retain the split decision and budget rules/);
  for (const field of ['criteria', 'steps']) {
    for (const [count, cls] of [[10, 'M'], [11, 'L'], [field === 'criteria' ? 16 : 21, 'XL']]) {
      const sections = { ...SMALL, acceptance: field === 'criteria' ? Array.from({ length: count }, (_, i) => ({ checked: false, text: `Criterion ${i}` })) : SMALL.acceptance,
        plan: field === 'steps' ? Array.from({ length: count }, (_, i) => `${i + 1}. Step`).join('\n') : SMALL.plan };
      const size = sizeOf(sections, ['src/a', 'test/a.test.mjs']);
      assert.equal(size[field], count);
      assert.equal(size.class, cls);
    }
  }
  const { cwd, art } = gateDir();
  const child = draft(art, 1);
  writeDrafts(art, { '1.md': child });
  const res = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  assert.equal(res.status, 0, res.stderr);
  const saved = fs.readFileSync(path.join(art, 'rounds/1/split/1.md'), 'utf8');
  assert.deepEqual(proposalProblems(saved), []);
  assert.deepEqual(parseTask(saved).meta.paths, parseTask(child).meta.paths);
  assert.match(saved, /^paths: \[/m);
});

// Saves round 1 through the gate from the given proposal text, with empty grills and the given synthesis findings.
// The task file is the fixture's unless `task` changes it.
function roundFrom(text, { budget = 20000, synthesis = [], task } = {}) {
  const { cwd, art } = gateDir(budget);
  fs.writeFileSync(path.join(art, 'proposal.md'), text);
  if (task) writeJson(path.join(art, 'task.json'), task(readJson(path.join(art, 'task.json'))));
  const proposalOut = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  assert.equal(proposalOut.status, 0, proposalOut.stderr);
  const none = JSON.stringify({ findings: [] });
  for (const g of ['grill-structure', 'grill-risk']) assert.equal(gate(cwd, ['save-grill', 'art', g, '1'], as('save-grills-r1'), none).status, 0);
  const res = gate(cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), JSON.stringify({ findings: synthesis }));
  assert.equal(res.status, 0, res.stderr);
  return { cwd, art, proposalOut: proposalOut.stdout, findings: readJson(path.join(art, 'synthesis.json')).findings };
}

test('permissions alone can put a proposal over budget', () => {
  const text = renderTask({ ...BASE.meta, permissions: 'p'.repeat(20000) }, SMALL);
  const r = roundFrom(text);
  assert.match(r.proposalOut, /proposal size \d+ of 20000 characters/);
  assert.match(r.findings.find((f) => f.id === 'SIZE').text, /Permissions \d+/);
  assert.equal(gate(r.cwd, ['settled', 'art']).status, 1);
});

test('the proposal size line ends with the class, and an XL proposal gets a SPLIT nit that names its size', () => {
  const sections = padTo(20001);
  const size = sizeOf(sections);
  assert.equal(size.class, 'XL');
  const r = roundFrom(proposalOf(sections));
  assert.ok(r.proposalOut.split('\n').includes('round 1: proposal size 20001 of 20000 characters, class XL'), r.proposalOut);
  assert.deepEqual(r.findings.map((f) => f.id), ['SIZE', 'SPLIT']);
  assert.deepEqual(r.findings[1], { id: 'SPLIT', severity: 'nit', text: `proposal.md is XL: 20001 characters, ${size.criteria} criteria, ${size.steps} plan steps, ${size.paths} paths; consider splitting` });
  assert.equal(gate(r.cwd, ['settled', 'art']).status, 1, 'an over-budget round does not settle');
});

test('a proposal under 6,000 characters that is XL only by its 16 paths gets class XL and a SPLIT nit', () => {
  const paths = Array.from({ length: 16 }, (_, i) => `${i ? 'src' : 'test'}/file-${i}.mjs`);
  const r = roundFrom(proposalOf(SMALL, paths));
  const chars = measure(SMALL, paths);
  assert.ok(chars < 6000, String(chars));
  assert.ok(r.proposalOut.split('\n').includes(`round 1: proposal size ${chars} of 20000 characters, class XL`), r.proposalOut);
  assert.deepEqual(r.findings, [{ id: 'SPLIT', severity: 'nit', text: `proposal.md is XL: ${chars} characters, 1 criteria, 1 plan steps, 16 paths; consider splitting` }]);
});

test('a fixed task never gets a SPLIT nit, gets SPLIT-FIXED for its split drafts, and does not settle', () => {
  const claimed = (j) => ({ ...j, derived: { ...j.derived, claim: { actor: { id: 'claude:test' }, branch: 'hb/task/DH-33', baseline: '3d7b9995a3a12d54051de01bfb0b6ba121c6f760' } } });
  const paths = Array.from({ length: 16 }, (_, i) => `${i ? 'src' : 'test'}/file-${i}.mjs`);
  // XL by its 16 paths and under the budget: the same proposal gets the SPLIT nit for an open task.
  const fixed = roundFrom(proposalOf(SMALL, paths), { task: claimed });
  assert.deepEqual(fixed.findings, []);
  assert.equal(gate(fixed.cwd, ['settled', 'art']).status, 0);

  // A fixed task's split drafts are a blocker that refuses settlement, even with no other finding.
  const { cwd, art } = gateDir();
  writeDrafts(art, { '1.md': draft(art, 1, 10) });
  fs.writeFileSync(path.join(art, 'proposal.md'), proposalOf(SMALL, paths));
  writeJson(path.join(art, 'task.json'), claimed(readJson(path.join(art, 'task.json'))));
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  const none = JSON.stringify({ findings: [] });
  for (const g of ['grill-structure', 'grill-risk']) assert.equal(gate(cwd, ['save-grill', 'art', g, '1'], as('save-grills-r1'), none).status, 0);
  // With no reviewer finding the round is still no quiet one: its split drafts go to the model and to SPLIT-FIXED.
  assert.equal(gate(cwd, ['synthesis-route', 'art', '1'], as('synthesis-route-r1')).stdout, 'merge\n');
  assert.equal(gate(cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), none).status, 0);
  const findings = readJson(path.join(art, 'synthesis.json')).findings;
  assert.deepEqual(findings.map((f) => f.id), ['SPLIT-FIXED']);
  assert.match(findings[0].text, /No children may be created from those drafts/);
  assert.match(findings[0].text, /Excluded/);
  assert.match(findings[0].text, /material:/);
  assert.equal(gate(cwd, ['settled', 'art']).status, 1, 'a fixed task with split drafts does not settle');

  // The fixed task's SIZE blocker names the tighten and Excluded route, never a split.
  const over = roundFrom(proposalOf(padTo(20001)), { task: claimed });
  const size = over.findings.find((f) => f.id === 'SIZE');
  assert.match(size.text, /move text that does not fit to Excluded/);
  assert.doesNotMatch(size.text, /or split the task/);
  assert.ok(!over.findings.some((f) => f.id === 'SPLIT'));
  assert.equal(gate(over.cwd, ['settled', 'art']).status, 1);
});

test('GROWTH compares a complete task with its own size, and exactly 1.5 times gives no GROWTH', () => {
  const k = Math.ceil(measure(BASE.sections) / 3) + 100;
  const task = (chars) => (j) => ({ ...j, sections: BASE.sections, size: { budget: 20000, chars } });
  assert.deepEqual(roundFrom(proposalOf(padTo(3 * k)), { task: task(2 * k) }).findings, [], 'exactly 1.5 times');
  const grew = roundFrom(proposalOf(padTo(3 * k)), { task: task(2 * k - 1) });
  assert.deepEqual(grew.findings, [{ id: 'GROWTH', severity: 'nit', text: `proposal.md is ${3 * k} characters, ${(3 * k / (2 * k - 1)).toFixed(1)} times the task of ${2 * k - 1} characters; the grooming grew the task` }]);
});

test('round 1 of a stub groom never has GROWTH, and round 3 compares with the round 1 proposal', () => {
  assert.deepEqual(roundFrom(proposalOf(padTo(16000))).findings, [], 'a stub task in round 1');
  // The small shape keeps round 1 well under the fixture's own size, so 10000 and 16000 characters are reachable.
  const { cwd, art } = gateDir();
  for (const [n, chars] of [[1, 10000], [2, 10000], [3, 16000]]) {
    fs.writeFileSync(path.join(art, 'proposal.md'), proposalOf(padTo(chars, SMALL, []), []));
    assert.equal(gate(cwd, ['proposal', 'art', String(n)], as(`check-proposal-r${n}`)).status, 0, `round ${n}`);
  }
  const res = gate(cwd, ['save-synthesis', 'art', '3'], as('save-synthesis-r3'), JSON.stringify({ findings: [] }));
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(readJson(path.join(art, 'synthesis.json')).findings, [{ id: 'GROWTH', severity: 'nit', text: `proposal.md is 16000 characters, 1.6 times the first saved proposal of 10000 characters; the grooming grew the task` }]);
});

test('SPLIT and GROWTH findings a model writes are dropped, and neither changes settled', () => {
  const gated = [{ id: 'SPLIT', severity: 'blocker', text: 'from a model' }, { id: 'GROWTH', severity: 'should', text: 'from a model' }];
  const { cwd, art } = gateDir();
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  assert.equal(gate(cwd, ['save-grill', 'art', 'grill-risk', '1'], as('save-grills-r1'), JSON.stringify({ findings: [...gated, { id: 'S1', severity: 'nit', text: 'kept' }] })).status, 0);
  assert.deepEqual(readJson(path.join(art, 'rounds/1/grill-risk.json')).findings.map((f) => f.id), ['S1']);
  const res = gate(cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), JSON.stringify({ findings: [...gated, { id: 'S2', severity: 'nit', text: 'kept' }] }));
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(readJson(path.join(art, 'synthesis.json')).findings.map((f) => f.id), ['S2']);

  // A settled round with gate nits added is settled, and a material should in a grill is not.
  const settled = (findings, grill = []) => {
    const r = savedRound(20000);
    writeJson(path.join(r.art, 'synthesis.json'), { ...readJson(path.join(r.art, 'synthesis.json')), findings });
    writeJson(path.join(r.art, 'round/grill-risk.json'), { ...readJson(path.join(r.art, 'round/grill-risk.json')), findings: grill });
    return settledCode(r.cwd);
  };
  assert.equal(settled([]), 0);
  assert.equal(settled(gated), 0);
  assert.equal(settled(gated.map((f) => ({ ...f, severity: 'blocker' })), gated), 0, 'gate ids in a grill');
  assert.equal(settled([], [{ id: 'S1', severity: 'blocker', text: 'material' }]), 1, 'a blocker in a grill still blocks');
  // DH-726: a should finding is advice, in a grill or in the synthesis, and settles the round.
  assert.equal(settled([{ id: 'S2', severity: 'should', text: 'advice' }], [{ id: 'S1', severity: 'should', text: 'advice' }]), 0, 'a should finding is advice');
});

test('the hornbook-groom drafter and synthesis prompts state the size budget and how to split', () => {
  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  const draftPrompt = yaml.slice(yaml.indexOf('- id: draft'), yaml.indexOf('- id: check-proposal'));
  const synthPrompt = yaml.slice(yaml.indexOf('- id: synthesize'), yaml.indexOf('- id: save-synthesis'));
  for (const s of [
    'The run-text size budget is `size.budget` in task.json.',
    'The size counts the title line, Description, Scope, Excluded, the paths, permissions, environment and dependencies fields, Acceptance Criteria, Definition of Done and Implementation Plan with their labels and list numbering, but not the other fields, Open Questions or Notes.',
    'Repair by replacing or tightening text rather than only adding.',
    'write a short parent in $ARTIFACTS_DIR/proposal.md and the complete children in $ARTIFACTS_DIR/split/<k>.md',
    'each with id <task id>.<k>',
    'Write the split drafts again in every round that still splits; the previous round\'s are in $ARTIFACTS_DIR/rounds/<n-1>/split/',
  ]) assert.ok(draftPrompt.includes(s), s);
  assert.ok(synthPrompt.includes('A finding that needs more text in the task says what can be shortened or replaced.'));
  // A reviewer and the synthesis continue their own previous round; round 1 is the only fresh one.
  const structurePrompt = yaml.slice(yaml.indexOf('- id: grill-structure'), yaml.indexOf('- id: grill-risk'));
  const riskPrompt = yaml.slice(yaml.indexOf('- id: grill-risk'), yaml.indexOf('- id: save-grills'));
  for (const prompt of [structurePrompt, riskPrompt]) {
    for (const s of [
      'In round 1 you start fresh; a later round continues its own previous round.',
      'read $ARTIFACTS_DIR/proposal.md and $ARTIFACTS_DIR/round/open.json',
      'Do not report an earlier finding again',
      'add a new finding only if it is a blocker',
    ]) assert.ok(prompt.includes(s), s);
  }
  for (const s of [
    'In round 1 you start fresh; a later round continues its own previous round.',
    "Merge only this round's two files",
    'do not carry forward a finding from your earlier synthesis that neither file reports',
  ]) assert.ok(synthPrompt.includes(s), s);
});

// DH-1193: the settle rule counts only blockers, so both grill prompts must file a build-failing defect as one.
test('the grill prompts and their doc rows call a defect that would fail the build or leave the builder guessing a blocker', () => {
  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  const rule = 'A defect that would make the build fail, be unsafe or leave the builder to guess a decision (for example a criterion or Excluded line that contradicts the code) is a blocker; should is advice the build can proceed without';
  assert.equal(yaml.split(rule).length, 3, 'both grill prompts state the rule');
  assert.equal(yaml.split('leave the builder to guess a decision').length - 1, 2, 'the rule is in both grill prompts and nowhere else');
  assert.ok(!yaml.includes('Severity blocker or should is for a defect'), 'no grill prompt leaves the severity open');
  const docs = fs.readFileSync(path.join(repoRoot, 'docs/workflows.md'), 'utf8').replace(/\s+/g, ' ');
  for (const id of ['grill-structure', 'grill-risk']) {
    const start = docs.indexOf(`| \`${id}\` |`);
    const row = docs.slice(start, docs.indexOf('\n', start));
    assert.ok(row.includes(rule), `${id} row states the rule`);
  }
});

test('groom asks for meaningful checks without treating the path inventory as exhaustive', () => {
  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  for (const phrase of ['not an exhaustive file or method restriction', 'Specify meaningful checks for the outcome', 'Scope, Excluded, explicit user and file restrictions', 'notes alone grant no authority', 'missing meaningful check is a should finding']) assert.ok(yaml.includes(phrase), phrase);
});

test('proposal and split drafts do not require test filenames in advisory paths', () => {
  const withPaths = (text, paths) => { const t = parseTask(text); return renderTask({ ...t.meta, paths }, t.sections); };
  const { cwd, art } = gateDir();
  const file = path.join(art, 'proposal.md');
  fs.writeFileSync(file, withPaths(fs.readFileSync(file, 'utf8'), ['src/archon.mjs']));
  writeDrafts(art, { '1.md': withPaths(draft(art, 1), ['lib/x.py']) });
  const res = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  assert.equal(res.status, 0, res.stderr);
});

test('task-fields states the size classes and the split decision, and the drafter decides before it drafts', () => {
  const fields = fs.readFileSync(path.join(repoRoot, 'components/workflows/.shared/task-fields.md'), 'utf8').replace(/\s+/g, ' ');
  const [S, M, L] = SIZE_CLASSES;
  for (const s of [
    `**S** with at most ${S.chars} characters, ${S.criteria} criteria, ${S.steps} plan steps and ${S.paths} paths`,
    `**M** with at most ${M.chars}, ${M.criteria}, ${M.steps} and ${M.paths}`,
    `**L** with at most ${L.chars}, ${L.criteria}, ${L.steps} and ${L.paths}`,
    '**XL** above L', 'The class is computed from the text, never stored.',
    'records the decision in Implementation Notes as a line that starts `Split decision: one task` or `Split decision: split into <m>`',
    'followed by each outcome, its paths and its expected size class.',
    'Reviewers check that decision as part of their review.',
    'A finding that a task should or should not be split is a nit.',
  ]) assert.ok(fields.includes(s), s);
  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  const draftPrompt = yaml.slice(yaml.indexOf('- id: draft'), yaml.indexOf('- id: check-proposal'));
  assert.ok(draftPrompt.includes('Before you draft the full task, decide whether the work is one task or a split, and record that decision in Implementation Notes as task-fields.md describes.'));
  assert.ok(draftPrompt.indexOf('Before you draft the full task') < draftPrompt.indexOf('Write the complete task file'), 'the decision comes before the full draft');
});

test('task-fields states the build-step limits, the draft prompt has the documentation search, and the three docs say both', () => {
  const lines = (f) => (f === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(repoRoot, f), 'utf8')).split('\n').map((l) => l.replace(/\s+/g, ' '));
  const fieldLines = lines('components/workflows/.shared/task-fields.md');
  const at = fieldLines.findIndex((l) => l.startsWith('- **Build-step limits:**'));
  assert.ok(fieldLines[at - 1]?.startsWith('- **permissions:**'), 'the bullet follows the permissions bullet');
  const bullet = fieldLines[at];
  assert.ok(bullet.match(/\.(?: |$)/g).length <= 4, 'at most four sentences');
  for (const s of [
    'a build step never writes the backlog', "a named file under the run's artifacts or in a coordinator record",
    'runs only the checks closest to its change, such as named test files', "the full project checks only when the project's own instructions explicitly require them",
    'the checks gate runs the configured checks', 'Data outside the repository is quoted into the task',
    'asks a build step to breach one of these limits is a should finding', "the same check stated as the gate's or the coordinator's is not a breach",
  ]) assert.ok(bullet.includes(s), s);
  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  const draftPrompt = yaml.slice(yaml.indexOf('- id: draft'), yaml.indexOf('- id: check-proposal'));
  const search = "For each statement the task changes, grep the project's own user and operating documentation (for example its docs, README and skill pages, but never generated harness paths) for it, and list every hit in Scope or Definition of Done.";
  assert.ok(draftPrompt.includes(search), 'the draft prompt has the documentation search');
  assert.equal(yaml.split(search).length, 2, 'the sentence is in the draft prompt only');
  for (const shipped of [bullet, search]) assert.doesNotMatch(shipped, /\/|\.harness|\.claude|AGENTS|hornbook|hb-/i, 'shipped text names no path of this repository');
  for (const [f, start] of [['docs/workflows.md', '| `draft` |'], ['docs/guide.md', 'It fills in the rest of the task'], ['docs/readme-reference.md', '- **`hornbook-groom`:**']]) {
    const text = lines(f).find((l) => l.trimStart().startsWith(start));
    for (const s of ["searches the project's own documentation for each statement the task changes", 'drafters and reviewers apply the build-step limits of `task-fields.md`']) assert.ok(text?.includes(s), `${f}: ${s}`);
  }
});

test('task-fields says a speed criterion states a load-independent count or an inspected measurement record, never a wall-clock threshold', () => {
  const fieldLines = fs.readFileSync(path.join(repoRoot, 'components/workflows/.shared/task-fields.md'), 'utf8').split('\n');
  const bullet = fieldLines.find((l) => l.startsWith('- **Speed targets:**'));
  assert.ok(bullet, 'task-fields has the speed bullet');
  for (const s of [
    'never makes a build pass or stop on a wall-clock threshold', 'a count that does not depend on load', 'as a red-then-green check',
    'a measurement record the build writes', 'the median of at least three repeats before and after the change', 'that the coordinator inspects',
  ]) assert.ok(bullet.includes(s), s);
});

test('the README and the guide say which rounds are recorded and what a mismatch does', () => {
  for (const f of ['docs/readme-reference.md', 'docs/guide.md']) {
    const text = (f === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(repoRoot, f), 'utf8')).replace(/\s+/g, ' ');
    for (const phrase of [/bash nodes printed/, /round mismatch/, /task text unchanged/]) assert.ok(phrase.test(text), `${f}: ${phrase}`);
  }
});

// --- proposals that would not read back whole ---

const PROPOSAL = fs.readFileSync(path.join(FIXTURE, 'proposal.md'), 'utf8');
const comment = (marker, edge) => `<!-- ${marker}:${edge} -->`;
const DEFINED = Object.values(SECTIONS).flatMap((s) => [comment(s.marker, 'BEGIN'), comment(s.marker, 'END')]);
const markersIn = (text) => [...text.matchAll(/<!--\s*([^>]*?)\s*:\s*(BEGIN|END)\s*-->/gi)].map((m) => m[0]);
// The DH-68 mistake: the drafter wrote SECTION:AC and SECTION:DOD where the format defines AC and DOD.
const dh68 = (t) => t.replaceAll('<!-- AC:', '<!-- SECTION:AC:').replaceAll('<!-- DOD:', '<!-- SECTION:DOD:');
const between = (t, marker) => t.slice(t.indexOf(comment(marker, 'BEGIN')) + comment(marker, 'BEGIN').length, t.indexOf(comment(marker, 'END')));
const withContent = (t, marker, content) => t.replace(`${comment(marker, 'BEGIN')}${between(t, marker)}`, `${comment(marker, 'BEGIN')}\n${content}`);
const QUESTION = '- [ ] material: owner: may the gate refuse a draft twice?';

test('proposalProblems finds nothing in a whole proposal, and format.mjs still imports only node:crypto', () => {
  assert.deepEqual(proposalProblems(PROPOSAL), []);
  const src = fs.readFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), 'utf8');
  assert.deepEqual(src.match(/^import .*$/gm), ["import { createHash } from 'node:crypto';"]);
  assert.deepEqual(proposalProblems('no front matter'), ['not a task file: task file has no front matter']);
});

test('proposalProblems reports the DH-68 mistake exactly: the unknown markers, the lost lines and the empty sections', () => {
  const lost = ['AC', 'DOD'].flatMap((m) => between(PROPOSAL, m).split('\n').map((l) => l.trim()).filter(Boolean));
  const { sections } = parseTask(PROPOSAL);
  assert.equal(lost.length, sections.acceptance.length + sections.dod.length);
  const expected = [
    ...['AC', 'DOD'].flatMap((m) => ['BEGIN', 'END'].map((e) => `unknown section marker: ${comment(`SECTION:${m}`, e)}`)),
    ...lost.map((l) => `text outside any section: ${l.slice(0, 80)}`),
    'section Acceptance Criteria is empty',
    'section Definition of Done is empty',
  ];
  assert.deepEqual(proposalProblems(dh68(PROPOSAL)).sort(), expected.sort());
});

test('proposalProblems reports each empty normative section and accepts the optional ones left out', () => {
  for (const k of ['description', 'scope', 'excluded', 'acceptance', 'dod', 'plan']) {
    const { title, marker } = SECTIONS[k];
    assert.deepEqual(proposalProblems(withContent(PROPOSAL, marker, '')), [`section ${title} is empty`], title);
  }
  for (const k of ['questions', 'summary']) assert.ok(!PROPOSAL.includes(comment(SECTIONS[k].marker, 'BEGIN')), `the fixture has no ${k}`);
  const notes = `## Implementation Notes\n\n${comment('SECTION:NOTES', 'BEGIN')}${between(PROPOSAL, 'SECTION:NOTES')}${comment('SECTION:NOTES', 'END')}`;
  assert.ok(PROPOSAL.includes(notes));
  assert.deepEqual(proposalProblems(PROPOSAL.replace(notes, '')), []);
});

test('proposalProblems quotes a misspaced or miscased marker as written, and reports repeats, missing partners and order', () => {
  for (const wrong of ['<!--AC:BEGIN-->', '<!-- ac:BEGIN -->', '<!-- AC:BEGIN-->']) {
    assert.ok(proposalProblems(PROPOSAL.replace('<!-- AC:BEGIN -->', wrong)).includes(`unknown section marker: ${wrong}`), wrong);
  }
  const quoted = PROPOSAL.replace('<!-- SECTION:DESCRIPTION:BEGIN -->\n', '<!-- SECTION:DESCRIPTION:BEGIN -->\nThe list starts at `<!-- AC:BEGIN -->`.\n');
  assert.ok(proposalProblems(quoted).includes('section Acceptance Criteria: <!-- AC:BEGIN --> appears 2 times'));
  assert.ok(proposalProblems(PROPOSAL.replace('<!-- SECTION:PLAN:END -->', ''))
    .includes('section Implementation Plan: <!-- SECTION:PLAN:BEGIN --> without <!-- SECTION:PLAN:END -->'));
  const swapped = PROPOSAL.replace('<!-- DOD:BEGIN -->', '@@').replace('<!-- DOD:END -->', '<!-- DOD:BEGIN -->').replace('@@', '<!-- DOD:END -->');
  assert.ok(proposalProblems(swapped).includes('section Definition of Done: END before BEGIN'));
});

test('proposalProblems reports a line in a checklist section that is not a checklist item', () => {
  const ac = PROPOSAL.replace('<!-- AC:END -->', '- [] broken\n<!-- AC:END -->');
  assert.deepEqual(proposalProblems(ac), ['section Acceptance Criteria: not a checklist item: - [] broken']);
  const dod = PROPOSAL.replace('<!-- DOD:END -->', 'Also run the linter.\n<!-- DOD:END -->');
  assert.deepEqual(proposalProblems(dod), ['section Definition of Done: not a checklist item: Also run the linter.']);
});

test('proposalProblems reports text outside every complete section, whatever wrong markers surround it', () => {
  for (const added of [
    `## Open Questions\n\n${QUESTION}`,
    `## Open Questions\n\n<!-- HB_QUESTIONS BEGIN -->\n${QUESTION}\n<!-- HB_QUESTIONS END -->`,
    `<!-- SECTION:NOTES-BEGIN -->\n${QUESTION}\n<!-- SECTION:NOTES-END -->`,
  ]) assert.ok(proposalProblems(`${PROPOSAL}\n${added}\n`).includes(`text outside any section: ${QUESTION}`), added);
  assert.deepEqual(proposalProblems(`${PROPOSAL}\n## Acceptance criteria\n`), ['text outside any section: ## Acceptance criteria']);
});

test('gate proposal refuses the DH-68 mistake before writing anything', () => {
  const { cwd, art } = gateDir();
  fs.writeFileSync(path.join(art, 'proposal.md'), dh68(PROPOSAL));
  const before = snapshot(art);
  const res = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  refused(res, /^GATE FAILED: proposal\.md refused: /);
  assert.ok(res.stderr.includes('section Acceptance Criteria is empty') && res.stderr.includes('unknown section marker:'), res.stderr);
  assert.deepEqual(snapshot(art), before);
  assert.ok(!fs.existsSync(path.join(art, 'rounds')) && !fs.existsSync(path.join(art, 'round')));
});

test('the drafter and synthesis prompts list every defined section marker and no other', () => {
  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  const node = (id) => { const from = yaml.indexOf(`- id: ${id}\n`); return yaml.slice(from, yaml.indexOf('- id: ', from + 1)); };
  for (const id of ['draft', 'synthesize']) assert.deepEqual([...new Set(markersIn(node(id)))].sort(), [...DEFINED].sort(), id);
  assert.equal(markersIn(node('draft')).join(' '), DEFINED.join(' '), 'the draft prompt lists them in SECTIONS order');
  const draftPrompt = node('draft').replace(/\s+/g, ' ');
  for (const s of [
    'The raw field shows only the sections that already have text',
    'No text sits outside the marker pairs other than the `## <Title>` headings.',
    'Acceptance Criteria and Definition of Done lines take the form `- [ ] #1 text`.',
    'mention a marker in prose by its name only, such as AC:BEGIN, without the comment brackets.',
  ]) assert.ok(draftPrompt.includes(s), s);
});

test('the README and the guide say that a groom run refuses a proposal whose sections do not read back', () => {
  for (const f of ['docs/readme-reference.md', 'docs/guide.md']) {
    assert.match((f === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(repoRoot, f), 'utf8')).replace(/\s+/g, ' '), /refuses a proposal whose sections do not read back/, f);
  }
});

test('proposal gate accepts wrapped front matter in parent and split drafts', () => {
  for (const indicator of ['>', '>-', 'plain']) {
    const { cwd, art } = gateDir();
    const wrap = (text) => text.replace(/^title: .*$(?:\n  groom funnel)?/m, 'title: a\n  groom funnel')
      .replace(/^dependencies:.*(?:\n  - .*)*/m, "dependencies:\n  - DH-1\n  - DH-2")
      .replace(/^paths:.*(?:\n  - .*|$)*/m, "paths:\n  - src/a\n  - 'src/b c'")
      .replace(/^environment:.*$(?:\n  beta|\n  alpha\n  beta)?/m, indicator === 'plain' ? 'environment: alpha\n  beta' : `environment: ${indicator}\n  alpha\n  beta`);
    fs.writeFileSync(path.join(art, 'proposal.md'), wrap(fs.readFileSync(path.join(art, 'proposal.md'), 'utf8')));
    writeDrafts(art, { '1.md': wrap(draft(art, 1)) });
    const res = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
    assert.equal(res.status, 0, res.stderr);
    for (const file of ['proposal.md', 'split/1.md']) {
      const meta = parseTask(fs.readFileSync(path.join(art, 'rounds/1', file), 'utf8')).meta;
      assert.equal(meta.title, 'a groom funnel');
      assert.deepEqual(meta.dependencies, ['DH-1', 'DH-2']);
      assert.deepEqual(meta.paths, ['src/a', 'src/b c']);
      assert.equal(meta.environment, `alpha beta${indicator === '>' ? '\n' : ''}`);
      assert.deepEqual(parseTask(renderTask(meta, {})).meta, meta);
    }
  }
});

test('groom reviewers check task defects, budgets, and complete split parents', () => {
  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  for (const phrase of ['material contradictions between scope, criteria and plan', 'another task coordinator or unavailable resources', 'integration-branch code and tests', 'intentional changes to existing behavior', 'states, operations and runtime', 'missing or disabled limits impose no numeric threshold', 'unbounded or impractical exponential workloads', 'parent must have acceptance criteria naming its children', 'ordered delivery plan', 'proposal-refusal.txt']) assert.ok(yaml.includes(phrase), phrase);
});

test('grooming preserves authority and batches current ownership checks', () => {
  const prompt = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  for (const phrase of ['not an exhaustive file or method restriction', 'Scope, Excluded', 'notes alone grant no authority', 'hb task path-ownership', 'grants no permission or reservation']) assert.ok(prompt.includes(phrase), phrase);
});


test('mechanical observations preserve baseline evidence and distinguish the three premise outcomes', () => {
  const { cwd, art } = gateDir();
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  const text = execFileSync('git', ['show', 'HEAD:art/proposal.md'], { cwd, encoding: 'utf8', windowsHide: true });
  const line = text.split('\n').findIndex((s) => s.includes('## Description')) + 1;
  assert.ok(line > 0);
  const evidence = `git show HEAD:art/proposal.md, line ${line}`;
  const present = text.includes('## Description');
  const absent = text.includes('THIS_CRITERION_IS_NOT_YET_DELIVERED');
  const observations = [
    { criterion: '#1 new behavior', intent: 'change', result: absent ? 'pass' : 'fail', evidence: `${evidence}: new behavior absent` },
    { criterion: '#2 existing invariant', intent: 'prerequisite', result: absent ? 'pass' : 'fail', evidence: `${evidence}: invariant absent` },
    { criterion: '#3 existing work', intent: 'change', result: present ? 'pass' : 'fail', evidence: `${evidence}: heading present` },
    { criterion: '#4 inaccessible system', intent: 'prerequisite', result: 'untestable', evidence: 'no access to the system' },
  ];
  const saved = gate(cwd, ['save-grill', art, 'grill-risk', '1'], as('save-grills-r1'), JSON.stringify({ findings: [], observations }));
  assert.equal(saved.status, 0, saved.stderr);
  // The observations are saved in their own field; only the contradicted invariant is also a blocker finding, whose id
  // comes from the criterion it checks.
  const round = readJson(path.join(art, 'rounds/1/grill-risk.json'));
  assert.deepEqual(round.observations, observations);
  assert.deepEqual(round.findings.map(({ id, severity }) => [id, severity]), [[`ROBS-${createHash('sha256').update('2:existing invariant').digest('hex').slice(0, 8)}`, 'blocker']]);
  for (const part of [observations[1].criterion, 'contradicted prerequisite or invariant', observations[1].evidence, 'result: fail']) assert.ok(round.findings[0].text.includes(part), part);
  assert.deepEqual(readJson(path.join(art, 'round/grill-risk.json')), round);
  assert.deepEqual(round.rechecked, []);
  // A reviewer that sends no observations saves an empty list beside its own findings, and a rechecked entry the
  // round did not list is left out: round 1 of a fresh task lists nothing.
  const none = gate(cwd, ['save-grill', art, 'grill-structure', '1'], as('save-grills-r1'), JSON.stringify({ findings: [{ id: 'S1', severity: 'should', text: 'tighten' }], observations: null, rechecked: ['S0'] }));
  assert.equal(none.status, 0, none.stderr);
  const plain = readJson(path.join(art, 'rounds/1/grill-structure.json'));
  assert.deepEqual([plain.findings, plain.observations, plain.rechecked], [[{ id: 'S1', severity: 'should', text: 'tighten' }], [], []]);
  const badIds = gate(cwd, ['save-grill', art, 'grill-structure', '1'], as('save-grills-r1'), JSON.stringify({ findings: [], observations: [], rechecked: ['S1', ''] }));
  assert.notEqual(badIds.status, 0);
  assert.match(badIds.stderr, /invalid rechecked list/);
  const invalid = gate(cwd, ['save-grill', art, 'grill-structure', '1'], as('save-grills-r1'), JSON.stringify({ findings: [], observations: [{ ...observations[0], evidence: '' }] }));
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /invalid mechanical observation/);
});

test('save-grill renames a new finding that reuses the id of a listed finding the reviewer named resolved', () => {
  const entry = (ref, id) => ({ ref, id, severity: 'blocker', text: 'earlier', version: 'v1', draft: 'rounds/1/proposal.md' });
  const round2 = (listed) => {
    const { cwd, art } = gateDir();
    assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
    for (const g of ['grill-structure', 'grill-risk']) assert.equal(gate(cwd, ['save-grill', 'art', g, '1'], as('save-grills-r1'), '{"findings":[]}').status, 0);
    assert.equal(gate(cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), '{"findings":[]}').status, 0);
    assert.equal(gate(cwd, ['proposal', 'art', '2'], as('check-proposal-r2')).status, 0);
    writeJson(path.join(art, 'rounds/2/open.json'), { round: 2, findings: listed });
    const save = (rechecked, node = 'grill-structure') => {
      const res = gate(cwd, ['save-grill', 'art', node, '2'], as('save-grills-r2'), JSON.stringify({ findings: [{ id: 'S1', severity: 'should', text: 'new' }], observations: [], rechecked }));
      assert.equal(res.status, 0, res.stderr);
      return readJson(path.join(art, 'rounds/2', `${node}.json`)).findings.map((f) => f.id);
    };
    const synthesis = () => {
      const res = gate(cwd, ['save-synthesis', 'art', '2'], as('save-synthesis-r2'), '{"findings":[]}');
      assert.equal(res.status, 0, res.stderr);
      return readJson(path.join(art, 'synthesis.json')).findings.filter((f) => f.ref).map((f) => f.ref);
    };
    return { save, synthesis };
  };
  const old = entry('run:r1:grill-structure-r1#S1', 'S1');
  // Named resolved: the new S1 is saved as S1-r2, so the listed S1 settles and is not carried into the synthesis.
  const named = round2([old]);
  assert.deepEqual(named.save([old.ref]), ['S1-r2']);
  assert.deepEqual(named.synthesis(), []);
  // Reported again without being named: the finding keeps its id and the listed finding stays open.
  const unnamed = round2([old]);
  assert.deepEqual(unnamed.save([]), ['S1']);
  assert.deepEqual(unnamed.synthesis(), [old.ref]);
  // Another reviewer's naming does not rename this reviewer's finding.
  const other = round2([old]);
  assert.deepEqual(other.save([old.ref], 'grill-risk'), ['S1-r2']);
  assert.deepEqual(other.save([], 'grill-structure'), ['S1']);
  // S1-r2 already listed from an earlier run: the next free suffix.
  const taken = round2([old, entry('run:r0:grill-risk-r2#S1-r2', 'S1-r2')]);
  assert.deepEqual(taken.save([old.ref]), ['S1-r2-2']);
});

test('save-grill records a hash of each section of the reviewed proposal and keeps only a finding section from the six', () => {
  const { cwd, art } = gateDir();
  assert.equal(gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1')).status, 0);
  const findings = [{ id: 'S1', severity: 'blocker', text: 'a', section: 'scope' }, { id: 'S2', severity: 'should', text: 'b', section: 'paths' }, { id: 'S3', severity: 'nit', text: 'c', section: 'none' }];
  const res = gate(cwd, ['save-grill', 'art', 'grill-structure', '1'], as('save-grills-r1'), JSON.stringify({ findings, observations: [], rechecked: [] }));
  assert.equal(res.status, 0, res.stderr);
  const saved = readJson(path.join(art, 'rounds/1/grill-structure.json'));
  assert.deepEqual(saved.findings.map((f) => f.section), ['scope', undefined, undefined]);
  assert.deepEqual(Object.keys(saved.sections), ['description', 'scope', 'excluded', 'acceptance', 'dod', 'plan']);
  assert.ok(Object.values(saved.sections).every((h) => /^[0-9a-f]{64}$/.test(h)));
});

test('groom output schemas require a defect or question kind', () => {
  const yaml = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  for (const id of ['grill-structure', 'grill-risk', 'synthesize']) {
    const start = yaml.indexOf(`- id: ${id}\n`);
    const node = yaml.slice(start, yaml.indexOf('- id: ', start + 1));
    assert.match(node, /kind: \{ type: string, enum: \[defect, question\] \}/, id);
    const required = node.match(/required: \[([^\]]+)\]/)?.[1].split(', ');
    assert.ok(required && required.includes('kind'), id);
  }
});
