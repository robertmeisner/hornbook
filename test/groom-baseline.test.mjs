import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import * as archon from '../src/archon.mjs';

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
const shared = path.join(repo, '.archon/workflows/harness/.shared');
const counter = path.join(tmp, 'count');
const command = [process.execPath, '-e', `require("fs").appendFileSync(${JSON.stringify(counter)}, "x")`];
let seq = 0;
function run(config, { notes = [], release = 'release', ref = baseline } = {}) {
  write(path.join(shared, 'checks.json'), config);
  write(path.join(shared, 'check-limit.json'), { seconds: 30 });
  const id = `run${++seq}`, art = path.join(runs, id);
  write(path.join(art, 'task.json'), { id: 'T-1', meta: { baseline: ref } });
  write(path.join(art, 'provenance.json'), { release });
  write(path.join(art, 'run-input.json'), notes);
  const proc = spawnSync(process.execPath, [gate, 'groom-baseline', art], { cwd: repo, encoding: 'utf8', env: { ...process.env, WORKFLOW_ID: id }, windowsHide: true });
  const file = path.join(art, 'groom-baseline/results.json');
  return { id, art, proc, file, result: fs.existsSync(file) ? json(file) : null };
}
function record(r, passed = true) {
  const output = r.proc.stdout.trim();
  const node = { nodeId: 'baseline-check', state: passed ? 'completed' : 'failed', outputPreview: output };
  const proof = passed ? archon.groomBaselineEvidence([node], r.art) : null;
  write(path.join(r.art, 'run-record.json'), { run: r.id, workflow: 'harness-groom', status: passed ? 'completed' : 'failed', verdict: passed ? 'passed' : 'blocked', artifacts: r.art, nodes: { 'baseline-check': node.state }, outputs: { 'baseline-check': output }, ...(proof && { baselineEvidence: proof.digest }) });
  return proof;
}
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('runs configured checks at baseline, blocks red and permits only an explicitly evidenced repair', () => {
  const marker = path.join(tmp, 'other-fails');
  const otherCheck = [process.execPath, '-e', `if (require('fs').existsSync(${JSON.stringify(marker)})) process.exit(2)`];
  const checks = { bad: 'node -e "process.exit(1)"', ok: command, other: otherCheck };
  const red = run(checks);
  assert.notEqual(red.proc.status, 0); assert.match(red.proc.stderr, new RegExp(`bad at ${baseline}`));
  assert.equal(red.result.checks[0].exitCode, 1); record(red, false);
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
  const before = fs.readFileSync(counter, 'utf8').length;
  const second = run({ check: command }); assert.equal(second.result.reusedFrom, first.id); assert.equal(fs.readFileSync(counter, 'utf8').length, before);
  const node = { nodeId: 'baseline-check', state: 'completed', outputPreview: first.proc.stdout.trim() };
  fs.appendFileSync(path.join(first.art, 'groom-baseline', first.result.checks[0].log), 'altered');
  assert.equal(archon.groomBaselineEvidence([node], first.art), null);
  const fresh = run({ check: command }); assert.equal(fresh.result.reusedFrom, undefined); assert.equal(fs.readFileSync(counter, 'utf8').length, before + 1);
  record(fresh);
  const changed = run({ check: [...command, "changed"] }); assert.equal(changed.result.reusedFrom, undefined);
  const release = run({ check: command }, { release: 'other' }); assert.equal(release.result.reusedFrom, undefined);
});


test('reuse rejects changes to the manifest, record identity, runtime, baseline and output binding', () => {
  const unique = [...command, 'identity-test'];
  const original = run({ check: unique }); assert.equal(original.proc.status, 0); record(original);
  const file = original.file, recordFile = path.join(original.art, 'run-record.json');
  const savedManifest = fs.readFileSync(file), savedRecord = fs.readFileSync(recordFile);
  const checkFresh = () => { const r = run({ check: unique }); assert.equal(r.proc.status, 0, r.proc.stderr); assert.equal(r.result.reusedFrom, undefined); };
  fs.appendFileSync(file, ' '); checkFresh(); fs.writeFileSync(file, savedManifest);
  for (const mutate of [r => r.run = 'other', r => r.artifacts = '/other/project', r => r.workflow = 'harness-task', r => r.status = 'failed', r => r.verdict = 'blocked', r => r.outputs['baseline-check'] = 'wrong', r => r.baselineEvidence = 'wrong']) {
    const r = JSON.parse(savedRecord); mutate(r); write(recordFile, r); checkFresh();
  }
  fs.writeFileSync(recordFile, savedRecord);
  for (const mutate of [m => m.contract.execution.node = 'another-runtime', m => m.contract.project = '/another/project']) {
    const manifest = JSON.parse(savedManifest); mutate(manifest); write(file, manifest);
    const r = JSON.parse(savedRecord); r.baselineEvidence = hash(file); r.outputs['baseline-check'] = `baseline evidence ${hash(file)}`; write(recordFile, r); checkFresh();
  }
  fs.writeFileSync(file, savedManifest); fs.writeFileSync(recordFile, savedRecord);
  fs.writeFileSync(path.join(repo, 'tracked'), 'changed'); git('add', 'tracked'); git('commit', '-qm', 'second');
  const changed = run({ check: unique }, { ref: git('rev-parse', 'HEAD') }); assert.equal(changed.result.reusedFrom, undefined);
});

test('workflow gates model rounds and instructs reviewers on all three premise outcomes', () => {
  const yaml = fs.readFileSync(path.resolve('components/workflows/harness-groom/harness-groom.yaml'), 'utf8');
  assert.match(yaml, /id: baseline-check # hb:gate/);
  assert.match(yaml, /id: split-state # hb:gate\n    depends_on: \[baseline-check\]/);
  assert.match(yaml, /depends_on: \[split-state\]\s+hb_rounds:/);
  assert.match(yaml, /expected pre-change failure/);
  assert.match(yaml, /contradicted prerequisite or invariant/);
  assert.match(yaml, /already-passing work as potentially delivered/);
  assert.match(yaml, /criterion, command or file and line, and result/);
  assert.match(yaml, /untestable criteria without inventing evidence/);
});
