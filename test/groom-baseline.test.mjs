import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import * as archon from '../src/archon.mjs';
import { hostCheckRecord } from '../src/integrate.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { processStart } from '../components/workflows/.shared/heavy-checks.mjs';
import { collectLeaks } from './process-leaks.mjs';

const gate = path.resolve('components/workflows/.shared/gate.mjs');
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const json = (file) => JSON.parse(fs.readFileSync(file));
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-groom-base-'));
const repo = path.join(tmp, 'repo'), runs = path.join(tmp, 'artifacts/runs');
fs.mkdirSync(repo); fs.mkdirSync(runs, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.test');
fs.writeFileSync(path.join(repo, 'tracked'), 'baseline'); git('add', 'tracked'); git('commit', '-qm', 'baseline');
const baseline = git('rev-parse', 'HEAD');
const sharedRel = '.archon/workflows/hornbook/.shared';
const shared = path.join(repo, sharedRel);
const counter = path.join(tmp, 'count');
const command = [process.execPath, '-e', `require("fs").appendFileSync(${JSON.stringify(counter)}, "x")`];
let seq = 0;
const count = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0);

// Writes one groom's inputs; the gate runs on them synchronously (run) or in the background (start).
function prepare(config, { notes = [], release = 'release', ref = baseline, sharedDir = shared, tiers, seconds = 30, checkSetup = null } = {}) {
  const setupFile = path.join(sharedDir, 'check-setup.json');
  if (checkSetup !== null) write(setupFile, checkSetup); else fs.rmSync(setupFile, { force: true });
  write(path.join(sharedDir, 'checks.json'), config);
  write(path.join(sharedDir, 'check-limit.json'), { seconds });
  const tierFile = path.join(sharedDir, 'check-tiers.json');
  if (tiers) write(tierFile, tiers); else fs.rmSync(tierFile, { force: true });
  const id = `run${++seq}`, art = path.join(runs, id);
  write(path.join(art, 'task.json'), { id: 'T-1', meta: { baseline: ref } });
  write(path.join(art, 'provenance.json'), { release });
  write(path.join(art, 'run-input.json'), notes);
  return { id, art, file: path.join(art, 'groom-baseline/results.json') };
}
// The shared result is kept for no time here, so a rerun of the same contract runs fresh checks, as these tests expect.
const groomEnv = (id, env) => ({ ...process.env, HB_HEAVY_CHECKS: '0', WORKFLOW_ID: id, HB_TEST_GROOM_RETENTION_MS: '0', ...env });
function run(config, { cwd = repo, ...options } = {}) {
  const r = prepare(config, options);
  const proc = spawnSync(process.execPath, [gate, 'groom-baseline', r.art], { cwd, encoding: 'utf8', env: groomEnv(r.id), windowsHide: true });
  return { ...r, proc, result: fs.existsSync(r.file) ? json(r.file) : null };
}
// The run record the host writes: the baseline-check node and its evidence digest bind the manifest; the run's own
// final status and verdict do not (DH-678).
function record(r, nodeState = 'completed') {
  const output = r.proc.stdout.trim();
  const node = { nodeId: 'baseline-check', state: nodeState, outputPreview: output };
  const proof = nodeState === 'completed' ? archon.groomBaselineEvidence([node], r.art) : null;
  write(path.join(r.art, 'run-record.json'), {
    run: r.id, workflow: 'hornbook-groom', status: nodeState === 'completed' ? 'completed' : 'failed',
    verdict: nodeState === 'completed' ? 'passed' : 'blocked', artifacts: r.art,
    nodes: { 'baseline-check': node.state }, outputs: { 'baseline-check': output },
    ...(proof && { baselineEvidence: proof.digest }),
  });
  return proof;
}
const recordFile = (r) => path.join(r.art, 'run-record.json');
function outcome(r, status, verdict) {
  write(recordFile(r), { ...json(recordFile(r)), status, verdict });
}

// --- integration fixture: a finished journal, its retained logs and the ledger receipt ---
const integrationDir = path.join(repo, '.harness/integration');
const execution = () => ({ node: process.version, platform: process.platform, arch: process.arch, limitSeconds: 30 });
const journalFile = (run) => path.join(integrationDir, `${run}.json`);
const gitTry = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
function clearIntegration() {
  fs.rmSync(integrationDir, { recursive: true, force: true });
  gitTry('update-ref', '-d', 'refs/heads/hb/backlog');
  gitTry('update-ref', '-d', 'refs/remotes/origin/hb/backlog');
}
function ledgerCommit(entries) {
  const index = path.join(tmp, `ledger-index-${++seq}`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  execFileSync('git', ['read-tree', '--empty'], { cwd: repo, env, windowsHide: true });
  for (const [file, value] of Object.entries(entries)) {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, env, input: JSON.stringify(value), encoding: 'utf8', windowsHide: true }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { cwd: repo, env, windowsHide: true });
  }
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
  fs.rmSync(index, { force: true });
  return execFileSync('git', ['commit-tree', tree, '-m', 'ledger'], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
}
function integrationJournal({ checks, run = `int${++seq}`, release = 'release', candidate = baseline, execution: ex = execution(), phase = 'done', task = 'T-1', durationMs = 100 } = {}) {
  fs.mkdirSync(path.join(integrationDir, 'host-checks', run), { recursive: true });
  const hostChecks = Object.entries(checks).map(([name, cmd], i) => {
    const output = `.harness/integration/host-checks/${run}/${String(i).padStart(32, '0')}.log`;
    fs.writeFileSync(path.join(repo, output), `host check ${name} of ${run}\n`);
    return hostCheckRecord({ name, command: cmd, candidate, execution: ex, exitCode: 0, durationMs: durationMs + i, loadAverage: null, outputSha256: hash(path.join(repo, output)), output });
  });
  const j = { v: 1, run, task, phase, candidate, release, checks, hostChecks };
  write(journalFile(run), j);
  return j;
}
const saveJournal = (j) => write(journalFile(j.run), j);
const receiptOf = (j, overrides = {}) => ({ task: j.task, type: 'verify', node: 'host', run: j.run, integrated: j.candidate, checks: j.hostChecks, ...overrides });
const saveLedger = (receipt) => git('update-ref', 'refs/heads/hb/backlog', ledgerCommit({ [`receipts/${receipt.task}/${receipt.run}-verify-0000000000000000.json`]: receipt }));

// --- lane fixture: a closed lane's record, its retained logs (as integrationJournal keeps them) and its receipts ---
function laneRecord({ checks, id = `lane${++seq}`, steps = [{ task: 'T-1' }], release = 'release', head = baseline, ...extra } = {}) {
  const j = integrationJournal({ checks, run: id, release, candidate: head });
  fs.rmSync(journalFile(id));
  const lane = { v: 1, id, steps, result: { head, release, checks, records: j.hostChecks, at: 'now' }, outcome: 'landed', ...extra };
  write(path.join(integrationDir, 'lane', id, 'lane.json'), lane);
  return { lane, j };
}
const saveLedgers = (receipts) => git('update-ref', 'refs/heads/hb/backlog', ledgerCommit(Object.fromEntries(receipts.map((r, i) => [`receipts/${r.task}/${r.run}-verify-000000000000000${i}.json`, r]))));
const laneReceipt = ({ j }, task = 'T-1', overrides = {}) => receiptOf(j, { task, ...overrides });

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('runs configured checks at baseline, records red and permits only an explicitly evidenced repair', () => {
  const marker = path.join(tmp, 'other-fails');
  const otherCheck = [process.execPath, '-e', `if (require('fs').existsSync(${JSON.stringify(marker)})) process.exit(2)`];
  const checks = { bad: 'node -e "process.exit(1)"', ok: command, other: otherCheck };
  const red = run(checks);
  assert.equal(red.proc.status, 0); assert.deepEqual(red.result.red, ['bad']); assert.match(red.proc.stderr, new RegExp(`bad at ${baseline}.*${red.result.checks[0].log}`));
  assert.equal(red.result.checks[0].exitCode, 1);
  assert.match(spawnSync(process.execPath, [gate, 'groom-baseline-report', red.art], { encoding: 'utf8', windowsHide: true }).stdout, /FAIL bad/);
  const evidence = archon.groomBaselineEvidence([{ nodeId: 'baseline-check', state: 'completed', outputPreview: red.proc.stdout.trim() }], red.art);
  assert.equal(evidence.failures[0].name, 'bad');
  record(red, 'failed');
  const note = `baseline-repair ${JSON.stringify({ task: 'T-1', check: 'bad', run: red.id, sha256: hash(red.file) })}`;
  const repair = run(checks, { notes: [note] });
  assert.equal(repair.proc.status, 0, repair.proc.stderr); assert.equal(repair.result.checks[0].exitCode, 1);
  assert.match(repair.proc.stderr, /FAIL bad/);
  fs.writeFileSync(marker, 'fail');
  const other = run(checks, { notes: [note] });
  assert.notEqual(other.proc.status, 0); assert.match(other.proc.stderr, /other at/);
  fs.unlinkSync(marker);
  const invalid = run({ bad: 'node -e "process.exit(1)"' }, { notes: [note.replace('T-1', 'T-2')] });
  assert.notEqual(invalid.proc.status, 0);
});

test('missing baseline blocks and no checks is explicit', () => {
  const missing = run({}, { ref: 'does-not-exist' }); assert.notEqual(missing.proc.status, 0); assert.match(missing.proc.stderr, /unavailable/);
  const unavailable = run({ missing: ['definitely-no-such-hb-command'] }); assert.notEqual(unavailable.proc.status, 0); assert.equal(unavailable.result.checks[0].exitCode, null);
  const empty = run({}); assert.equal(empty.proc.status, 0, empty.proc.stderr); assert.match(empty.proc.stderr, /no configured checks/);
});

test('groom resolves a commit-message search as written', () => {
  const ref = ':/^baseline';
  assert.equal(git('rev-parse', '--verify', ref), baseline);
  const result = run({}, { ref });
  assert.equal(result.proc.status, 0, result.proc.stderr);
  assert.equal(result.result.contract.baseline, baseline);
});

test('groom resolves a commit abbreviation shared with a blob', () => {
  const cwd = path.join(tmp, 'ambiguous-baseline');
  git('init', '-q', '--object-format=sha1', '-b', 'main', cwd);
  const object = (type, input) => execFileSync('git', ['hash-object', '-w', '-t', type, '--stdin'], { cwd, input, encoding: 'utf8', windowsHide: true }).trim();
  // Fixed object bytes produce the same four-digit prefix under SHA-1.
  const identity = 'Test <test@example.test> 1700000000 +0000';
  const commit = object('commit', `tree ${object('tree', '')}\nauthor ${identity}\ncommitter ${identity}\n\nAbbreviated baseline\n`);
  const ref = commit.slice(0, 4);
  const blob = object('blob', 'Collision 108696');
  assert.equal(blob.slice(0, 4), ref);
  assert.notEqual(gitTry('-C', cwd, 'rev-parse', '--verify', ref).status, 0);
  const options = { cwd, sharedDir: path.join(cwd, sharedRel) };
  const result = run({}, { ...options, ref });
  assert.equal(result.proc.status, 0, result.proc.stderr);
  assert.equal(result.result.contract.baseline, commit);

  const nonCommit = run({}, { ...options, ref: blob });
  assert.equal(nonCommit.proc.status, 1, nonCommit.proc.stderr);
  assert.match(nonCommit.proc.stderr, new RegExp(`groom baseline ${blob} is unavailable`));
});

test('only host-bound passing evidence is reused; altered logs and contracts cause fresh checks', () => {
  const first = run({ check: command }); assert.equal(first.proc.status, 0, first.proc.stderr); assert.ok(record(first));
  const before = count();
  const second = run({ check: command });
  assert.equal(second.result.reusedFrom, first.id);
  assert.equal(second.result.reusedSource, 'groom');
  assert.deepEqual(second.result.checks.map((x) => x.origin), [{ source: 'groom', run: first.id }]);
  assert.equal(count(), before);
  const node = { nodeId: 'baseline-check', state: 'completed', outputPreview: second.proc.stdout.trim() };
  assert.ok(archon.groomBaselineEvidence([node], second.art));
  const firstNode = { nodeId: 'baseline-check', state: 'completed', outputPreview: first.proc.stdout.trim() };
  fs.appendFileSync(path.join(first.art, 'groom-baseline', first.result.checks[0].log), 'altered');
  assert.equal(archon.groomBaselineEvidence([firstNode], first.art), null);
  const fresh = run({ check: command }); assert.equal(fresh.result.reusedFrom, undefined); assert.equal(count(), before + 1);
  record(fresh);
  const changed = run({ check: [...command, "changed"] }); assert.equal(changed.result.reusedFrom, undefined);
  const release = run({ check: command }, { release: 'other' }); assert.equal(release.result.reusedFrom, undefined);
});

test('reuse rejects changes to the manifest, record identity, runtime, baseline and output binding', () => {
  const unique = [...command, 'identity-test'];
  const original = run({ check: unique }); assert.equal(original.proc.status, 0); record(original);
  const file = original.file, savedManifest = fs.readFileSync(file), savedRecord = fs.readFileSync(recordFile(original));
  const checkFresh = () => { const r = run({ check: unique }); assert.equal(r.proc.status, 0, r.proc.stderr); assert.equal(r.result.reusedFrom, undefined); };
  const checkReuse = () => {
    const r = run({ check: unique }); assert.equal(r.proc.status, 0, r.proc.stderr);
    assert.equal(r.result.reusedFrom, original.id); assert.equal(r.result.reusedSource, 'groom');
  };
  fs.appendFileSync(file, ' '); checkFresh(); fs.writeFileSync(file, savedManifest);
  for (const mutate of [r => r.run = 'other', r => r.artifacts = '/other/project', r => r.workflow = 'hornbook-task', r => r.outputs['baseline-check'] = 'wrong', r => r.baselineEvidence = 'wrong']) {
    const r = JSON.parse(savedRecord); mutate(r); write(recordFile(original), r); checkFresh();
  }
  // The run's own final status and verdict are not part of the baseline binding (DH-678).
  for (const mutate of [r => r.status = 'failed', r => r.verdict = 'blocked', r => r.status = 'blocked', r => r.verdict = 'paused']) {
    const r = JSON.parse(savedRecord); mutate(r); write(recordFile(original), r); checkReuse();
  }
  fs.writeFileSync(recordFile(original), savedRecord);
  for (const mutate of [m => m.contract.execution.node = 'another-runtime', m => m.contract.project = '/another/project']) {
    const manifest = JSON.parse(savedManifest); mutate(manifest); write(file, manifest);
    const r = JSON.parse(savedRecord); r.baselineEvidence = hash(file); r.outputs['baseline-check'] = `baseline evidence ${hash(file)}`; write(recordFile(original), r); checkFresh();
  }
  fs.writeFileSync(file, savedManifest); fs.writeFileSync(recordFile(original), savedRecord);
  fs.writeFileSync(path.join(repo, 'tracked'), 'changed'); git('add', 'tracked'); git('commit', '-qm', 'second');
  const changed = run({ check: unique }, { ref: git('rev-parse', 'HEAD') }); assert.equal(changed.result.reusedFrom, undefined);
});

test('a failed or absent baseline-check node or a failing check is not reused', () => {
  const unique = [...command, 'node-state'];
  const original = run({ check: unique }); assert.equal(original.proc.status, 0, original.proc.stderr); record(original);
  const savedRecord = fs.readFileSync(recordFile(original)), savedManifest = fs.readFileSync(original.file);
  for (const state of ['failed', 'absent']) {
    const r = JSON.parse(savedRecord); r.nodes['baseline-check'] = state; write(recordFile(original), r);
    const before = count();
    const fresh = run({ check: unique });
    assert.equal(fresh.proc.status, 0, fresh.proc.stderr);
    assert.equal(fresh.result.reusedFrom, undefined);
    assert.equal(count(), before + 1);
  }
  fs.writeFileSync(recordFile(original), savedRecord);
  const manifest = JSON.parse(savedManifest);
  manifest.checks[0].exitCode = 1;
  write(original.file, manifest);
  const r = JSON.parse(savedRecord); r.baselineEvidence = hash(original.file); r.outputs['baseline-check'] = `baseline evidence ${hash(original.file)}`; write(recordFile(original), r);
  const before = count();
  const fresh = run({ check: unique });
  assert.equal(fresh.result.reusedFrom, undefined);
  assert.equal(count(), before + 1);
});

test('reuse chains across later grooms and names each check origin', () => {
  const unique = [...command, 'chain'];
  const first = run({ check: unique }); record(first);
  const before = count();
  const second = run({ check: unique }); assert.equal(second.result.reusedFrom, first.id); record(second);
  // The second groom's own reused manifest is valid evidence once the first run's record is gone.
  fs.rmSync(recordFile(first));
  const third = run({ check: unique });
  assert.equal(third.result.reusedFrom, second.id);
  assert.deepEqual(third.result.checks[0].origin, { source: 'groom', run: second.id });
  assert.equal(count(), before);
});

test('a matching finished integration is reused without running checks and names its source', () => {
  clearIntegration();
  try {
    const checks = { check: [...command, 'integration'] };
    const j = integrationJournal({ checks });
    saveLedger(receiptOf(j));
    const before = count();
    const r = run(checks);
    assert.equal(r.proc.status, 0, r.proc.stderr);
    assert.equal(r.result.reusedFrom, j.run);
    assert.equal(r.result.reusedSource, 'integration');
    assert.equal(count(), before);
    assert.deepEqual(r.result.checks[0].origin, { source: 'integration', run: j.run });
    assert.equal(hash(path.join(r.art, 'groom-baseline', r.result.checks[0].log)), r.result.checks[0].sha256);
    const node = { nodeId: 'baseline-check', state: 'completed', outputPreview: r.proc.stdout.trim() };
    assert.ok(archon.groomBaselineEvidence([node], r.art));
    assert.ok(record(r));
  } finally { clearIntegration(); }
});

test('an integration journal is not reused when candidate, release, commands, contract, duration, receipt or a log differs', () => {
  const one = { check: [...command, 'reject'] };
  const two = { first: [...command, 'reject-a'], second: [...command, 'reject-b'] };
  const fresh = (mutate, { receipt = (j) => receiptOf(j), checks = one } = {}) => {
    clearIntegration();
    const j = integrationJournal({ checks });
    const recorded = JSON.parse(JSON.stringify(receiptOf(j)));
    mutate?.(j);
    saveJournal(j);
    saveLedger(receipt(j, recorded));
    const before = count();
    const r = run(checks);
    assert.equal(r.proc.status, 0, r.proc.stderr);
    assert.equal(r.result.reusedFrom, undefined);
    assert.equal(count(), before + Object.keys(checks).length);
  };
  try {
    fresh((j) => { j.candidate = 'f'.repeat(40); });
    fresh((j) => { j.release = 'other'; });
    fresh((j) => { j.checks = { second: two.second, first: two.first }; j.hostChecks.reverse(); }, { checks: two });
    fresh((j) => { j.hostChecks[0].execution = { ...j.hostChecks[0].execution, node: 'v0.0.0' }; });
    fresh((j) => { j.hostChecks[0].durationMs = 30 * 1000 + 1; });
    fresh((j) => { j.hostChecks[0].exitCode = 4; });
    fresh((j) => { j.phase = 'checked'; });
    // The journal disagrees with the receipt recorded before the mutation.
    fresh((j) => { j.hostChecks[0].command = 'other'; }, { receipt: (j, recorded) => recorded });
    fresh(null, { receipt: (j) => receiptOf(j, { integrated: 'f'.repeat(40) }) });
    fresh(null, { receipt: (j) => receiptOf(j, { checks: j.hostChecks.map((c) => ({ ...c, command: 'other' })) }) });
    fresh((j) => { fs.rmSync(path.join(repo, j.hostChecks[0].output)); });
    fresh((j) => { fs.appendFileSync(path.join(repo, j.hostChecks[0].output), 'altered'); });
  } finally { clearIntegration(); }
});

test('a groom run from a linked worktree reads the journal and ledger in the main checkout', () => {
  clearIntegration();
  const wt = path.join(tmp, `wt-${++seq}`);
  git('worktree', 'add', '--detach', wt, baseline);
  try {
    const checks = { check: [...command, 'worktree'] };
    const j = integrationJournal({ checks });
    saveLedger(receiptOf(j));
    const sharedInWorktree = path.join(wt, sharedRel);
    const before = count();
    const r = run(checks, { cwd: wt, sharedDir: sharedInWorktree });
    assert.equal(r.proc.status, 0, r.proc.stderr);
    assert.equal(r.result.reusedFrom, j.run);
    assert.equal(r.result.reusedSource, 'integration');
    assert.equal(count(), before);
  } finally {
    gitTry('worktree', 'remove', '--force', wt);
    fs.rmSync(wt, { recursive: true, force: true });
    clearIntegration();
  }
});

test('a closed lane whose checks passed on the baseline is reused, and its source reaches the run record', () => {
  clearIntegration();
  try {
    const checks = { check: [...command, 'lane'] };
    const f = laneRecord({ checks });
    saveLedgers([laneReceipt(f)]);
    const before = count();
    const r = run(checks);
    assert.equal(r.proc.status, 0, r.proc.stderr);
    assert.equal(r.result.reusedFrom, f.lane.id);
    assert.equal(r.result.reusedSource, 'lane');
    assert.deepEqual(r.result.checks[0].origin, { source: 'lane', run: f.lane.id });
    assert.equal(hash(path.join(r.art, 'groom-baseline', r.result.checks[0].log)), r.result.checks[0].sha256);
    assert.equal(count(), before);
    const proof = record(r);
    assert.equal(proof.source, 'lane'); assert.equal(proof.run, f.lane.id);
    // A later groom chains from this manifest, and a fresh one names no source run.
    const chained = run(checks);
    assert.equal(chained.result.reusedSource, 'groom');
    assert.equal(archon.groomBaselineEvidence([{ nodeId: 'baseline-check', state: 'completed', outputPreview: chained.proc.stdout.trim() }], chained.art).source, 'groom');
    const untouched = run({ other: [...command, 'lane-fresh'] });
    const fresh = archon.groomBaselineEvidence([{ nodeId: 'baseline-check', state: 'completed', outputPreview: untouched.proc.stdout.trim() }], untouched.art);
    assert.equal(fresh.source, 'fresh'); assert.equal(fresh.run, null);
  } finally { clearIntegration(); }
});

test('a lane pass is not reused without a matching receipt or when head, release, checks, contract or a log differs', () => {
  const one = { check: [...command, 'lane-reject'] };
  const two = { first: [...command, 'lane-a'], second: [...command, 'lane-b'] };
  const fresh = (mutate, { receipts = (f) => [laneReceipt(f)], checks = one, options = {} } = {}) => {
    clearIntegration();
    const f = laneRecord({ checks, ...options });
    const recorded = JSON.parse(JSON.stringify(laneReceipt(f)));
    mutate?.(f);
    write(path.join(integrationDir, 'lane', f.lane.id, 'lane.json'), f.lane);
    saveLedgers(receipts(f, recorded));
    const before = count();
    const r = run(checks);
    assert.equal(r.proc.status, 0, r.proc.stderr);
    assert.equal(r.result.reusedFrom, undefined);
    assert.equal(count(), before + Object.keys(checks).length);
  };
  try {
    fresh(null, { receipts: () => [] });
    fresh(null, { receipts: (f) => [laneReceipt(f, 'T-1', { run: 'other-run' })] });
    fresh(null, { receipts: (f) => [laneReceipt(f, 'T-1', { integrated: 'f'.repeat(40) })] });
    fresh(null, { receipts: (f) => [laneReceipt(f, 'T-1', { checks: f.j.hostChecks.map((c) => ({ ...c, command: 'other' })) })] });
    fresh(null, { receipts: (f) => [laneReceipt(f), { ...laneReceipt(f), node: 'again' }] });
    // A given-up step and an unlanded step hold no receipt of this lane that counts.
    fresh(null, { options: { steps: [{ task: 'T-1' }], givenUp: [{ task: 'T-1' }] } });
    fresh(null, { options: { steps: [{ task: 'T-1' }, { task: 'T-2' }], landedSteps: 1 }, receipts: (f) => [laneReceipt(f, 'T-2')] });
    fresh((f) => { f.lane.result.head = 'f'.repeat(40); });
    fresh((f) => { f.lane.result.release = 'other'; });
    fresh((f) => { f.lane.result.checks = { second: two.second, first: two.first }; f.lane.result.records.reverse(); }, { checks: two });
    fresh((f) => { f.lane.result.records[0].execution = { ...f.lane.result.records[0].execution, node: 'v0.0.0' }; });
    fresh((f) => { f.lane.result.records[0].exitCode = 4; });
    fresh((f) => { fs.appendFileSync(path.join(repo, f.lane.result.records[0].output), 'altered'); });
    // A lane that is still open has only current.json.
    fresh((f) => { fs.renameSync(path.join(integrationDir, 'lane', f.lane.id, 'lane.json'), path.join(integrationDir, 'lane', 'current.json')); f.lane = { ...f.lane, id: 'x' }; });
  } finally { clearIntegration(); }
});

test('a partly landed lane counts through its landed steps that were not given up', () => {
  clearIntegration();
  try {
    const checks = { check: [...command, 'lane-partial'] };
    const f = laneRecord({ checks, steps: [{ task: 'T-1' }, { task: 'T-2' }, { task: 'T-3' }], landedSteps: 2, givenUp: [{ task: 'T-1' }] });
    saveLedgers([laneReceipt(f, 'T-2'), laneReceipt(f, 'T-3', { integrated: 'f'.repeat(40) })]);
    const before = count();
    const r = run(checks);
    assert.equal(r.result.reusedSource, 'lane');
    assert.equal(count(), before);
  } finally { clearIntegration(); }
});

test('with check tiers a fresh groom runs the setup and the quick tier only and names the tier', () => {
  const tiers = {
    full: { check: [...command, 'tier-full'] }, quick: { check: [...command, 'tier-quick'] },
    singleTest: [...command, '{test}'], baselineSetup: [process.execPath, '-e', ''],
  };
  clearIntegration();
  try {
    const before = count();
    const first = run(tiers.full, { tiers });
    assert.equal(first.proc.status, 0, first.proc.stderr);
    assert.equal(first.result.reusedFrom, undefined);
    assert.equal(count(), before + 1);
    assert.deepEqual(first.result.checks.map((x) => x.name), ['check']);
    assert.equal(first.result.contract.tier, 'quick');
    assert.deepEqual(first.result.contract.checks, tiers.quick);
    assert.ok(first.result.setup);
    assert.match(spawnSync(process.execPath, [gate, 'groom-baseline-report', first.art], { encoding: 'utf8', windowsHide: true }).stdout, /quick tier/);
    record(first);
    const middle = count();
    const second = run(tiers.full, { tiers });
    assert.equal(second.result.reusedFrom, first.id);
    assert.equal(second.result.reusedSource, 'groom');
    assert.equal(second.result.setup.sha256, first.result.setup.sha256);
    assert.equal(hash(path.join(second.art, 'groom-baseline/setup.log')), second.result.setup.sha256);
    assert.equal(count(), middle);
  } finally {
    fs.rmSync(path.join(shared, 'check-tiers.json'), { force: true });
    clearIntegration();
  }
});

test('with check tiers an integration or lane pass of tiers.full is reused as the full tier, and other checks are not', () => {
  const tiers = {
    full: { check: [...command, 'host-full'] }, quick: { check: [...command, 'host-quick'] },
    singleTest: [...command, '{test}'], baselineSetup: [process.execPath, '-e', ''],
  };
  try {
    for (const make of [(checks) => { const j = integrationJournal({ checks }); saveLedger(receiptOf(j)); return [j.run, 'integration']; },
      (checks) => { const f = laneRecord({ checks }); saveLedgers([laneReceipt(f)]); return [f.lane.id, 'lane']; }]) {
      clearIntegration();
      const [id, source] = make(tiers.full);
      const before = count();
      const r = run(tiers.quick, { tiers });
      assert.equal(r.proc.status, 0, r.proc.stderr);
      assert.equal(r.result.reusedFrom, id); assert.equal(r.result.reusedSource, source);
      assert.equal(r.result.setup, null);
      assert.equal(r.result.contract.tier, 'full');
      assert.deepEqual(r.result.contract.checks, tiers.full);
      assert.equal(count(), before);
      assert.match(spawnSync(process.execPath, [gate, 'groom-baseline-report', r.art], { encoding: 'utf8', windowsHide: true }).stdout, /full tier/);
      assert.ok(record(r));
      // A full-tier manifest is not chained: the next groom finds the host source itself.
      const next = run(tiers.quick, { tiers });
      assert.equal(next.result.reusedSource, source);
      // The host pass of the quick tier is not a full-tier pass, and the groom then runs its quick tier.
      clearIntegration();
      make(tiers.quick);
      const other = run(tiers.quick, { tiers });
      assert.equal(other.result.reusedSource, undefined);
      assert.equal(count(), before + 1);
    }
  } finally {
    fs.rmSync(path.join(shared, 'check-tiers.json'), { force: true });
    clearIntegration();
  }
});

// --- DH-722: grooms that need the baseline of one contract at the same time run its checks once ---
const sha = (text) => createHash('sha256').update(text).digest('hex');
const sharedFolder = path.join(tmp, 'artifacts/groom-shared');
// The folder entry of a contract: the SHA-256 of the contract the gate builds for a project without check tiers.
const keyOf = (config, { release = 'release', seconds = 30 } = {}) => sha(JSON.stringify({
  project: fs.realpathSync(runs), checks: config, tiers: null,
  execution: { node: process.version, platform: process.platform, arch: process.arch, limitSeconds: seconds }, release, baseline,
}));
const lockOf = (config, options) => path.join(sharedFolder, `${keyOf(config, options)}.lock`);
const resultOf = (config, options) => path.join(sharedFolder, `${keyOf(config, options)}.result`);
// Waits for the condition, with no time cap: it fails at once when every groom it waits on has exited without it
// (a call with no grooms waits for the condition alone, and the test runner's own timeout bounds it).
const until = async (condition, ...grooms) => {
  while (!condition()) {
    if (grooms.length && grooms.every((g) => g.child.exitCode !== null || g.child.signalCode !== null)) {
      assert.fail(`the grooms exited before the condition held: ${JSON.stringify((grooms[0].peers ?? grooms).map((g) => g.output()))}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
// A groom started in the background; the shared result is kept for the default window and the notes come every 100 ms.
function start(config, { env = {}, prepared, ...options } = {}) {
  const r = prepared ?? prepare(config, options);
  let stderr = '', stdout = '';
  const child = spawn(process.execPath, [gate, 'groom-baseline', r.art], { cwd: repo, windowsHide: true, env: groomEnv(r.id, { HB_TEST_GROOM_RETENTION_MS: '600000', HB_TEST_GROOM_POLL_MS: '20', HB_TEST_GROOM_NOTE_MS: '100', ...env }) });
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const done = new Promise((resolve) => child.on('close', (status) => resolve({ status, stdout, stderr })));
  return { ...r, child, done, stderr: () => stderr, output: () => ({ status: child.exitCode, signal: child.signalCode, stdout, stderr }) };
}
async function groom(config, options) {
  const g = start(config, options);
  const proc = await g.done;
  return { ...g, proc, result: fs.existsSync(g.file) ? json(g.file) : null };
}
const settled = async (g) => ({ ...g, proc: await g.done, result: fs.existsSync(g.file) ? json(g.file) : null });
// A check that counts its runs; its first run waits until the test opens it and, with failFirst, then fails.
function gated(tag, { failFirst = false, limitMs = 30000 } = {}) {
  const open = path.join(tmp, `open-${tag}`), seen = path.join(tmp, `seen-${tag}`);
  const code = `const fs=require("fs");const first=!fs.existsSync(${JSON.stringify(seen)});fs.appendFileSync(${JSON.stringify(seen)},"x");fs.appendFileSync(${JSON.stringify(counter)},"x");`
    + `if(first){const t=Date.now();while(!fs.existsSync(${JSON.stringify(open)})&&Date.now()-t<${limitMs})Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);${failFirst ? 'process.exit(1);' : ''}}`;
  return { config: { check: [process.execPath, '-e', code] }, seen, release: () => fs.writeFileSync(open, '') };
}
const logsMatch = (g) => g.result.checks.every((x) => hash(path.join(g.art, 'groom-baseline', x.log)) === x.sha256);
const waits = (g, run) => (g.stderr().match(new RegExp(`waiting for run ${run},`, 'g')) ?? []).length;

test('two grooms started together run the check once; the second names the run it waits for and takes its result', async () => {
  const c = gated('together');
  const before = count();
  const a = start(c.config);
  await until(() => fs.existsSync(c.seen));
  const b = start(c.config);
  await until(() => waits(b, a.id) >= 2);
  c.release();
  const [first, second] = [await settled(a), await settled(b)];
  assert.equal(first.proc.status, 0, first.proc.stderr); assert.equal(second.proc.status, 0, second.proc.stderr);
  assert.equal(count(), before + 1);
  assert.equal(first.result.reusedSource, undefined);
  assert.equal(second.result.reusedSource, 'sibling'); assert.equal(second.result.reusedFrom, a.id);
  assert.deepEqual(second.result.checks.map((x) => x.origin), [{ source: 'sibling', run: a.id }]);
  assert.ok(logsMatch(second)); assert.deepEqual(second.result.checks.map((x) => x.sha256), first.result.checks.map((x) => x.sha256));
  assert.ok(archon.groomBaselineEvidence([{ nodeId: 'baseline-check', state: 'completed', outputPreview: second.proc.stdout.trim() }], second.art));
  assert.equal(fs.existsSync(lockOf(c.config)), false);
});

test('a groom that starts after the result was published and the lock released, before any run record, takes it without waiting', async () => {
  const config = { check: [...command, 'late'] };
  const before = count();
  const first = await groom(config);
  assert.equal(first.proc.status, 0, first.proc.stderr);
  assert.equal(fs.existsSync(recordFile(first)), false);
  const second = await groom(config);
  assert.equal(second.proc.status, 0, second.proc.stderr);
  assert.equal(count(), before + 1);
  assert.equal(second.result.reusedSource, 'sibling'); assert.equal(second.result.reusedFrom, first.id);
  assert.doesNotMatch(second.proc.stderr, /waiting for run/);
  assert.ok(logsMatch(second));
});

test('a shared result of another contract, with a wrong log hash or past the retention window is ignored and then pruned', async () => {
  const tamper = {
    contract: (file) => write(file, { ...json(file), contract: { ...json(file).contract, release: 'other' } }),
    hash: (file) => fs.appendFileSync(path.join(path.dirname(file), json(file).checks[0].log), 'altered'),
    expired: (file) => write(file, { ...json(file), publishedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() }),
  };
  for (const [name, change] of Object.entries(tamper)) {
    const config = { check: [...command, `ignore-${name}`] };
    assert.equal((await groom(config)).proc.status, 0);
    const before = count();
    change(path.join(resultOf(config), 'result.json'));
    const next = await groom(config);
    assert.equal(next.proc.status, 0, next.proc.stderr);
    assert.equal(next.result.reusedSource, undefined, name);
    assert.equal(count(), before + 1, name);
  }
  // The next groom that takes a lock removes the expired result of any contract.
  const old = { check: [...command, 'prune-old'] }, other = { check: [...command, 'prune-other'] };
  await groom(old);
  tamper.expired(path.join(resultOf(old), 'result.json'));
  assert.ok(fs.existsSync(resultOf(old)));
  await groom(other);
  assert.equal(fs.existsSync(resultOf(old)), false);
  assert.ok(fs.existsSync(resultOf(other)));
});

test('a holder whose check fails or that is stopped shares nothing, releases the lock and the waiting groom runs the check itself', async () => {
  for (const how of ['fails', 'stopped']) {
    const c = gated(`holder-${how}`, { failFirst: how === 'fails' });
    const before = count();
    const a = start(c.config);
    await until(() => fs.existsSync(c.seen));
    const b = start(c.config);
    await until(() => waits(b, a.id) >= 1);
    if (how === 'fails') c.release(); else a.child.kill('SIGTERM');
    const [first, second] = [await settled(a), await settled(b)];
    if (how === 'fails') { assert.equal(first.proc.status, 0); assert.match(first.proc.stderr, /baseline warning/); }
    else assert.notEqual(first.proc.status, 0);
    assert.equal(second.proc.status, 0, second.proc.stderr);
    assert.equal(second.result.reusedSource, undefined, how);
    assert.equal(count(), before + 2, how);
    assert.equal(fs.existsSync(lockOf(c.config)), false);
  }
});

async function contention({ forceFailure = false, env = {} } = {}) {
  // The check limit is far past any real run, so a slow start under load cannot overrun it.
  const seconds = 600;
  const c = gated(forceFailure ? 'stale-forced' : 'stale', { limitMs: seconds * 1000 });
  const contenders = [], started = [];
  let failure;
  try {
    const dead = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, env: { ...process.env, ...env } });
    started.push(dead);
    await new Promise((resolve) => dead.once('spawn', resolve));
    const owner = { run: 'gone', pid: dead.pid, start: processStart(dead.pid) };
    const exited = new Promise((resolve) => dead.once('exit', resolve));
    dead.kill('SIGKILL'); await exited;
    fs.mkdirSync(lockOf(c.config, { seconds }), { recursive: true }); write(path.join(lockOf(c.config, { seconds }), 'owner.json'), owner);
    const before = count();
    // Check the ordering that prevents one contender from reading a partially rewritten configuration.
    const writeFile = fs.writeFileSync;
    let firstStarted = false, rewriteWhileRunning = false;
    fs.writeFileSync = function (file, ...args) {
      if (firstStarted && file === path.join(shared, 'checks.json')) rewriteWhileRunning = true;
      return writeFile.call(this, file, ...args);
    };
    try {
      const inputs = [prepare(c.config, { seconds }), prepare(c.config, { seconds })];
      for (const prepared of inputs) {
        contenders.push(start(c.config, { prepared, env }));
        firstStarted = true;
      }
    } finally { fs.writeFileSync = writeFile; }
    assert.equal(rewriteWhileRunning, false, 'the shared checks file must be prepared before either contender starts');
    const [a, b] = contenders;
    const ownerFile = path.join(lockOf(c.config, { seconds }), 'owner.json');
    // The takeover removes the dead owner's lock and publishes its own, so the file can vanish between a look and a read:
    // one read that may fail is the whole check, and a failed read means no new holder yet.
    let holder;
    await until(() => {
      if (!fs.existsSync(c.seen)) return false;
      try { holder = json(ownerFile).run; } catch { return false; }
      return holder !== 'gone';
    }, a, b);
    const [winner, waiter] = holder === a.id ? [a, b] : [b, a];
    waiter.peers = [a, b];
    await until(() => waits(waiter, winner.id) >= 1, waiter);
    if (forceFailure) assert.fail('forced contention failure');
    c.release();
    const [won, waited] = [await settled(winner), await settled(waiter)];
    assert.equal(won.proc.status, 0, won.proc.stderr); assert.equal(waited.proc.status, 0, waited.proc.stderr);
    assert.equal(count(), before + 1);
    assert.equal(won.result.reusedSource, undefined);
    assert.equal(waited.result.reusedSource, 'sibling'); assert.equal(waited.result.reusedFrom, winner.id);
    assert.equal(fs.existsSync(path.join(sharedFolder, `${keyOf(c.config, { seconds })}.takeover`)), false);

    // A live owner, or one whose owner file is missing, is never taken over: the groom waits for the limit, which the
    // injected clock reaches by the test writing it to the clock file, then runs alone.
    const clockFile = path.join(tmp, 'groom-clock');
    for (const live of [true, false]) {
      const config = { check: [...command, `limit-${live}`] };
      const lock = lockOf(config);
      fs.mkdirSync(lock, { recursive: true });
      if (live) write(path.join(lock, 'owner.json'), { run: 'live', pid: process.pid, start: processStart(process.pid) });
      fs.rmSync(clockFile, { force: true });
      const n = count();
      const running = start(config, { env: { ...env, HB_TEST_GROOM_MARGIN_MS: '0', HB_TEST_GROOM_CLOCK_FILE: clockFile } });
      contenders.push(running);
      await until(() => running.stderr().includes(live ? 'waiting for run live,' : 'waiting for run unknown,'), running);
      fs.writeFileSync(clockFile, String(30 * 1000));
      const g = await settled(running);
      assert.equal(g.proc.status, 0, g.proc.stderr);
      assert.equal(g.result.reusedSource, undefined);
      assert.equal(count(), n + 1);
      assert.match(g.proc.stderr, live ? /waiting for run live,/ : /waiting for run unknown,/);
      assert.match(g.proc.stderr, /ran out/);
      assert.ok(fs.existsSync(lock), 'the lock of another owner stays');
      fs.rmSync(lock, { recursive: true, force: true });
    }
  } catch (error) {
    failure = error;
  } finally {
    for (const g of contenders) if (g.child.exitCode === null && g.child.signalCode === null) g.child.kill('SIGTERM');
    await Promise.all(contenders.map((g) => g.done));
    await Promise.all(started.map(async (child) => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        await endTree(child, { graceMs: 0 });
        await exited;
      }
    }));
  }
  if (failure) {
    failure.message += `; contender output after cleanup: ${JSON.stringify(contenders.map((g) => g.output()))}`;
    throw failure;
  }
}

test('a lock whose owner is gone is taken over by exactly one of two contenders; a wait past the limit runs the checks alone', { skip: process.platform !== 'linux' }, async () => {
  await contention();
});

test('a groom reading the checks file during a rewrite exits, while prepared inputs remain readable', async () => {
  const config = { check: [...command, 'partial-config'] };
  const prepared = prepare(config);
  fs.writeFileSync(path.join(shared, 'checks.json'), '{');
  const broken = start(config, { prepared });
  const failed = await broken.done;
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /JSON|Unexpected|position/i);
  const valid = await groom(config);
  assert.equal(valid.proc.status, 0, valid.proc.stderr);
});

test('a forced contention assertion cleans up the helpers and their groups', { skip: process.platform !== 'linux' }, async () => {
  const registry = path.join(tmp, 'forced-leaks');
  fs.mkdirSync(registry);
  const preload = pathToFileURL(path.resolve('test/process-leaks.mjs')).href;
  const env = { HB_TEST_PROCESS_REGISTRY: registry, HB_TEST_PROCESS_OWNER: 'forced-contention', NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}` };
  await assert.rejects(contention({ forceFailure: true, env }), /forced contention failure/);
  assert.deepEqual(await collectLeaks(registry), []);
});

test('workflow gates model rounds and instructs reviewers on all three premise outcomes', () => {
  const yaml = fs.readFileSync(path.resolve('components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  assert.match(yaml, /id: baseline-check # hb:gate/);
  assert.match(yaml, /id: split-state # hb:gate\n    depends_on: \[baseline-check\]/);
  assert.match(yaml, /id: context-pack\n    depends_on: \[split-state\]/);
  assert.match(yaml, /depends_on: \[context-pack\]\s+hb_rounds:/);
  assert.match(yaml, /expected pre-change failure/);
  assert.equal(yaml.split('an expected pre-change failure on a red check is not evidence').length - 1, 3);
  assert.match(yaml, /contradicted prerequisite or invariant/);
  assert.match(yaml, /already-passing work as potentially delivered/);
  assert.equal(yaml.split('potentially delivered in observations only, never as a finding').length - 1, 2);
  assert.match(yaml, /criterion, command or file and line, and result/);
  assert.match(yaml, /untestable criteria without inventing evidence/);
});


test('DH-869 groom setup precedes baseline setup and checks, with groom and sibling proof reuse', async () => {
  const order = path.join(tmp, 'setup-order');
  const argv = letter => [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(order)},${JSON.stringify(letter)});console.log(${JSON.stringify(letter)})`];
  const checkSetup = argv('s'), config = { check: argv('c') };
  const tiers = { quick: config, full: config, singleTest: ['node', '{test}'], baselineSetup: argv('b') };
  const options = { release: 'setup-order', tiers, checkSetup };
  const first = run(config, options);
  assert.equal(first.proc.status, 0, first.proc.stderr);
  assert.equal(fs.readFileSync(order, 'utf8'), 'sbc');
  assert.deepEqual(first.result.contract.checkSetup, checkSetup);
  assert.deepEqual(first.result.checkSetup.command, checkSetup);
  assert.equal(first.result.checkSetup.exitCode, 0);
  assert.equal(first.result.checkSetup.timedOut, false);
  assert.ok(Number.isInteger(first.result.checkSetup.durationMs));
  assert.equal(hash(path.join(first.art, 'groom-baseline/check-setup.log')), first.result.checkSetup.sha256);
  record(first);
  const second = run(config, options);
  assert.equal(second.result.reusedSource, 'groom');
  assert.equal(fs.readFileSync(order, 'utf8'), 'sbc');
  assert.equal(hash(path.join(second.art, 'groom-baseline/check-setup.log')), first.result.checkSetup.sha256);
  assert.ok(record(second));
  const a = await groom(config, { ...options, release: 'setup-sibling' });
  const b = await groom(config, { ...options, release: 'setup-sibling' });
  assert.equal(b.result.reusedSource, 'sibling');
  assert.equal(hash(path.join(b.art, 'groom-baseline/check-setup.log')), a.result.checkSetup.sha256);
  assert.equal(fs.readFileSync(order, 'utf8'), 'sbcsbc');
});

test('DH-869 groom setup failure and timeout stop baseline setup and checks', () => {
  const marker = path.join(tmp, 'setup-must-not-check');
  const later = [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(marker)},'x')`];
  for (const [tag, code, timedOut] of [['failed', 'console.error("setup failed");process.exit(7)', false], ['timeout', 'setInterval(()=>{},1000)', true]]) {
    const config = { check: later };
    const r = run(config, { release: 'setup-' + tag, seconds: timedOut ? 0.2 : 120, checkSetup: [process.execPath, '-e', code], tiers: { quick: config, full: config, singleTest: ['node', '{test}'], baselineSetup: later } });
    assert.equal(r.proc.status, 1, r.proc.stderr);
    assert.equal(fs.existsSync(marker), false);
    assert.deepEqual(r.result.checks, []);
    assert.equal(r.result.setup, null);
    assert.equal(r.result.checkSetup.timedOut, timedOut);
    assert.ok(fs.existsSync(path.join(r.art, 'groom-baseline/check-setup.log')));
  }
});

test('DH-869 groom reuse requires matching setup and intact successful output', () => {
  const config = { check: [...command, 'setup-integrity'] };
  const options = { release: 'setup-integrity', checkSetup: [process.execPath, '-e', 'console.log("prepared")'] };
  const original = run(config, options); record(original);
  const originalResult = JSON.stringify(original.result), setupFile = path.join(original.art, 'groom-baseline/check-setup.log');
  const setupBytes = fs.readFileSync(setupFile);
  for (const [tag, mutate] of [
    ['command', r => r.checkSetup.command.push('changed')],
    ['failed', r => r.checkSetup.exitCode = 7],
    ['timeout', r => r.checkSetup.timedOut = true],
    ['missing', () => fs.rmSync(setupFile)],
    ['altered', () => fs.appendFileSync(setupFile, 'changed')],
  ]) {
    original.result = JSON.parse(originalResult); fs.writeFileSync(setupFile, setupBytes);
    mutate(original.result); write(original.file, original.result);
    const digest = hash(original.file), rr = json(recordFile(original));
    rr.baselineEvidence = digest; rr.outputs['baseline-check'] = 'baseline evidence ' + digest; write(recordFile(original), rr);
    const before = count(), next = run(config, options);
    assert.equal(next.proc.status, 0, next.proc.stderr);
    assert.equal(next.result.reusedSource, undefined, tag);
    assert.equal(count(), before + 1, tag);
  }
  original.result = JSON.parse(originalResult); write(original.file, original.result); fs.writeFileSync(setupFile, setupBytes); record(original);
  assert.equal(run(config, { ...options, checkSetup: [process.execPath, '-e', 'console.log("two")'] }).result.reusedSource, undefined);
});

test('DH-869 integration and lane setup copies survive a groom reuse chain', () => {
  clearIntegration();
  try {
    const checkSetup = [process.execPath, '-e', 'console.log("host setup")'];
    for (const source of ['integration', 'lane']) {
      clearIntegration();
      const config = { check: [...command, 'setup-host-' + source] };
      const j = integrationJournal({ checks: config });
      const output = `.harness/integration/host-checks/${j.run}/${'f'.repeat(32)}.log`;
      fs.writeFileSync(path.join(repo, output), 'host setup\n');
      // Successful command, but startup/I/O makes the diagnostic outer duration exceed the 30-second contract.
      const setup = { command: checkSetup, candidate: baseline, execution: execution(), exitCode: 0, timedOut: false, durationMs: 31_000, output, outputSha256: hash(path.join(repo, output)), cleanupConfirmed: true };
      j.checkSetup = checkSetup; j.hostSetup = setup; j.hostChecks = j.hostChecks.map(c => ({ ...c, setup }));
      if (source === 'integration') { saveJournal(j); saveLedger(receiptOf(j)); }
      else {
        fs.rmSync(journalFile(j.run));
        write(path.join(integrationDir, 'lane', j.run, 'lane.json'), { v: 1, id: j.run, steps: [{ task: j.task }], result: { head: baseline, release: j.release, checks: config, records: j.hostChecks, setup }, outcome: 'landed' });
        saveLedger(receiptOf(j));
      }
      fs.appendFileSync(path.join(repo, output), 'changed');
      const fresh = run(config, { checkSetup });
      assert.equal(fresh.result.reusedSource, undefined, 'altered host setup output is not proof');
      fs.writeFileSync(path.join(repo, output), 'host setup\n');
      const before = count(), r = run(config, { checkSetup });
      assert.equal(r.result.reusedSource, source);
      assert.equal(count(), before);
      assert.equal(hash(path.join(r.art, 'groom-baseline/check-setup.log')), setup.outputSha256);
      record(r); clearIntegration();
      const chained = run(config, { checkSetup });
      assert.equal(chained.result.reusedSource, 'groom');
      assert.equal(hash(path.join(chained.art, 'groom-baseline/check-setup.log')), setup.outputSha256);
      assert.equal(count(), before);
    }
  } finally { clearIntegration(); }
});


test('DH-870 controlled groom and all adoption records keep literal bytes', async () => {
  const preload = path.join(tmp, 'record-inputs.cjs');
  fs.writeFileSync(preload, 'if(process.argv[1]===' + JSON.stringify(gate) + '&&process.argv[2]!=="check-supervisor"){Object.defineProperty(globalThis,"performance",{value:{now:()=>0}});require("node:os").loadavg=()=>[7,0,0];require("node:module").syncBuiltinESMExports();}');
  const env = { NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require=' + JSON.stringify(preload)].filter(Boolean).join(' ') };
  const argv = text => [process.execPath, '-e', 'process.stdout.write(' + JSON.stringify(text) + ')'];
  const checkSetup = argv('setup\n'), config = { bytes: argv('check\n') };
  const tiers = { quick: config, full: config, singleTest: ['node', '{test}'], baselineSetup: argv('baseline\n') };
  const options = { release: 'literal-groom', seconds: 30, tiers, checkSetup };
  const digest = text => createHash('sha256').update(text).digest('hex');
  const contract = { project: fs.realpathSync(runs), checks: config, tiers, execution: execution(), release: options.release, baseline, tier: 'quick', checkSetup };
  const entry = { name: 'bytes', exitCode: 0, timedOut: false, log: digest('bytes').slice(0, 16) + '.log', sha256: digest('check\n'), durationMs: 0, loadAverage: null };
  const setupProof = { command: checkSetup, exitCode: 0, timedOut: false, durationMs: 0, log: 'check-setup.log', sha256: digest('setup\n') };
  const fresh = { contract, checks: [entry], setup: { exitCode: 0, timedOut: false, sha256: digest('baseline\n') }, checkSetup: setupProof, repair: null, red: [] };
  const runControlled = opts => {
    const r = prepare(config, opts);
    const proc = spawnSync(process.execPath, [gate, 'groom-baseline', r.art], { cwd: repo, encoding: 'utf8', env: groomEnv(r.id, env), windowsHide: true });
    assert.equal(proc.status, 0, proc.stderr);
    return { ...r, proc, result: json(r.file) };
  };
  const assertBytes = (r, expected) => {
    assert.equal(fs.readFileSync(r.file, 'utf8'), JSON.stringify(expected, null, 2) + '\n');
    assert.equal(fs.readFileSync(path.join(r.art, 'groom-baseline', entry.log), 'utf8'), 'check\n');
    assert.equal(fs.readFileSync(path.join(r.art, 'groom-baseline/check-setup.log'), 'utf8'), 'setup\n');
  };
  const first = runControlled(options); assertBytes(first, fresh); record(first);
  const next = runControlled(options);
  assertBytes(next, { ...fresh, checks: [{ ...entry, origin: { source: 'groom', run: first.id } }], reusedFrom: first.id, reusedSource: 'groom' });
  const siblingOptions = { ...options, release: 'literal-sibling', env };
  const one = await groom(config, siblingOptions), two = await groom(config, siblingOptions);
  assert.equal(one.proc.status, 0, one.proc.stderr); assert.equal(two.proc.status, 0, two.proc.stderr);
  const sibling = { contract: { ...contract, release: siblingOptions.release }, checks: [{ ...entry, origin: { source: 'sibling', run: one.id } }], setup: fresh.setup, checkSetup: setupProof, reusedFrom: one.id, reusedSource: 'sibling', repair: null, red: [] };
  assertBytes(two, sibling);
  clearIntegration();
  try {
    for (const source of ['integration', 'lane']) {
      clearIntegration();
      const hostConfig = { bytes: [...config.bytes, source] }, release = 'literal-host-' + source;
      const j = integrationJournal({ checks: hostConfig, release, execution: execution() });
      if (source === 'integration') saveLedger(receiptOf(j));
      else {
        fs.rmSync(journalFile(j.run));
        write(path.join(integrationDir, 'lane', j.run, 'lane.json'), { v: 1, id: j.run, steps: [{ task: j.task }], result: { head: baseline, release, checks: hostConfig, records: j.hostChecks }, outcome: 'landed' });
        saveLedger(receiptOf(j));
      }
      const r = prepare(hostConfig, { release, seconds: 30 });
      const proc = spawnSync(process.execPath, [gate, 'groom-baseline', r.art], { cwd: repo, encoding: 'utf8', env: groomEnv(r.id, env), windowsHide: true });
      assert.equal(proc.status, 0, proc.stderr);
      const expected = {
        contract: { project: fs.realpathSync(runs), checks: hostConfig, tiers: null, execution: execution(), release, baseline },
        checks: [{ name: 'bytes', exitCode: 0, timedOut: false, log: entry.log, sha256: j.hostChecks[0].outputSha256, durationMs: j.hostChecks[0].durationMs, origin: { source, run: j.run } }],
        setup: null, checkSetup: null, reusedFrom: j.run, reusedSource: source, repair: null, red: [],
      };
      assert.equal(fs.readFileSync(r.file, 'utf8'), JSON.stringify(expected, null, 2) + '\n');
      assert.deepEqual(fs.readFileSync(path.join(r.art, 'groom-baseline', entry.log)), fs.readFileSync(path.join(repo, j.hostChecks[0].output)));
    }
  } finally { clearIntegration(); }
});
