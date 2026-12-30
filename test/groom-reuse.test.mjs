// Groom baseline reuse (components/workflows/.shared/gate.mjs groom-baseline): a groom reuses only a host-bound pass,
// and a changed manifest, record, runtime, baseline, output or log never counts. Fixtures are in
// test/groom-baseline-fixture.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as archon from '../src/run-verify.mjs';
import {
  baseline, command, count, clearIntegration, git, gitTry, hash, integrationDir, integrationJournal, nextId,
  laneReceipt, laneRecord, receiptOf, record, recordFile, repo, run, saveLedger, saveLedgers, sharedRel, tmp, write,
} from './groom-baseline-fixture.mjs';
import { removeFolder } from './remove-folder.mjs';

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

test('a failed or absent baseline-check node is not reused; a completed red check is reused as red with its log', () => {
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
  manifest.red = ['check'];
  write(original.file, manifest);
  const r = JSON.parse(savedRecord); r.baselineEvidence = hash(original.file); r.outputs['baseline-check'] = `baseline evidence ${hash(original.file)}`; write(recordFile(original), r);
  const before = count();
  const red = run({ check: unique });
  assert.equal(red.proc.status, 0, red.proc.stderr);
  assert.equal(red.result.reusedFrom, original.id); assert.equal(red.result.reusedSource, 'groom');
  assert.equal(count(), before);
  assert.deepEqual(red.result.red, ['check']);
  assert.match(red.proc.stderr, /baseline warning: check at /);
  const log = red.result.checks[0].log;
  assert.equal(hash(path.join(red.art, 'groom-baseline', log)), manifest.checks[0].sha256);
  // A tampered log hash on the red record runs fresh.
  manifest.checks[0].sha256 = '0'.repeat(64);
  write(original.file, manifest);
  const t = JSON.parse(savedRecord); t.baselineEvidence = hash(original.file); t.outputs['baseline-check'] = `baseline evidence ${hash(original.file)}`; write(recordFile(original), t);
  const tampered = run({ check: unique });
  assert.equal(tampered.result.reusedFrom, undefined);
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
  } finally { clearIntegration({ step: false }); }
});

test('a groom run from a linked worktree reads the journal and ledger in the main checkout', () => {
  clearIntegration();
  const wt = path.join(tmp, nextId('wt-'));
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
    removeFolder(wt);
    clearIntegration({ step: false });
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
  } finally { clearIntegration({ step: false }); }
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
  } finally { clearIntegration({ step: false }); }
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
  } finally { clearIntegration({ step: false }); }
});
