import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import * as archon from '../src/archon.mjs';
import { hostCheckRecord } from '../src/integrate.mjs';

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
const sharedRel = '.archon/workflows/harness/.shared';
const shared = path.join(repo, sharedRel);
const counter = path.join(tmp, 'count');
const command = [process.execPath, '-e', `require("fs").appendFileSync(${JSON.stringify(counter)}, "x")`];
let seq = 0;
const count = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0);

function run(config, { notes = [], release = 'release', ref = baseline, cwd = repo, sharedDir = shared, tiers } = {}) {
  write(path.join(sharedDir, 'checks.json'), config);
  write(path.join(sharedDir, 'check-limit.json'), { seconds: 30 });
  const tierFile = path.join(sharedDir, 'check-tiers.json');
  if (tiers) write(tierFile, tiers); else fs.rmSync(tierFile, { force: true });
  const id = `run${++seq}`, art = path.join(runs, id);
  write(path.join(art, 'task.json'), { id: 'T-1', meta: { baseline: ref } });
  write(path.join(art, 'provenance.json'), { release });
  write(path.join(art, 'run-input.json'), notes);
  const proc = spawnSync(process.execPath, [gate, 'groom-baseline', art], { cwd, encoding: 'utf8', env: { ...process.env, WORKFLOW_ID: id }, windowsHide: true });
  const file = path.join(art, 'groom-baseline/results.json');
  return { id, art, proc, file, result: fs.existsSync(file) ? json(file) : null };
}
// The run record the host writes: the baseline-check node and its evidence digest bind the manifest; the run's own
// final status and verdict do not (DH-678).
function record(r, nodeState = 'completed') {
  const output = r.proc.stdout.trim();
  const node = { nodeId: 'baseline-check', state: nodeState, outputPreview: output };
  const proof = nodeState === 'completed' ? archon.groomBaselineEvidence([node], r.art) : null;
  write(path.join(r.art, 'run-record.json'), {
    run: r.id, workflow: 'harness-groom', status: nodeState === 'completed' ? 'completed' : 'failed',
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

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('runs configured checks at baseline, blocks red and permits only an explicitly evidenced repair', () => {
  const marker = path.join(tmp, 'other-fails');
  const otherCheck = [process.execPath, '-e', `if (require('fs').existsSync(${JSON.stringify(marker)})) process.exit(2)`];
  const checks = { bad: 'node -e "process.exit(1)"', ok: command, other: otherCheck };
  const red = run(checks);
  assert.notEqual(red.proc.status, 0); assert.match(red.proc.stderr, new RegExp(`bad at ${baseline}`));
  assert.equal(red.result.checks[0].exitCode, 1); record(red, 'failed');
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
  for (const mutate of [r => r.run = 'other', r => r.artifacts = '/other/project', r => r.workflow = 'harness-task', r => r.outputs['baseline-check'] = 'wrong', r => r.baselineEvidence = 'wrong']) {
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

test('check tiers skip the integration source and a reused tiered manifest keeps setup.log', () => {
  clearIntegration();
  const tiers = {
    full: { check: [...command, 'tier-full'] }, quick: { check: [...command, 'tier-quick'] },
    singleTest: [...command, '{test}'], baselineSetup: [process.execPath, '-e', ''],
  };
  try {
    // The journal matches the tier contract exactly, so only the tier skip keeps the integration source from firing.
    const j = integrationJournal({ checks: tiers.full });
    saveLedger(receiptOf(j));
    const before = count();
    const first = run(tiers.full, { tiers });
    assert.equal(first.proc.status, 0, first.proc.stderr);
    assert.equal(first.result.reusedFrom, undefined);
    assert.equal(count(), before + 1);
    assert.ok(first.result.setup);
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

test('workflow gates model rounds and instructs reviewers on all three premise outcomes', () => {
  const yaml = fs.readFileSync(path.resolve('components/workflows/harness-groom/harness-groom.yaml'), 'utf8');
  assert.match(yaml, /id: baseline-check # hb:gate/);
  assert.match(yaml, /id: split-state # hb:gate\n    depends_on: \[baseline-check\]/);
  assert.match(yaml, /depends_on: \[split-state\]\s+hb_rounds:/);
  assert.match(yaml, /expected pre-change failure/);
  assert.match(yaml, /contradicted prerequisite or invariant/);
  assert.match(yaml, /already-passing work as potentially delivered/);
  assert.equal(yaml.split('potentially delivered in observations only, never as a finding').length - 1, 2);
  assert.match(yaml, /criterion, command or file and line, and result/);
  assert.match(yaml, /untestable criteria without inventing evidence/);
});
