import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { releasePath } from '../src/project.mjs';
import { makeLedgerFixture } from './ledger-history-fixture.mjs';

const at = m => new Date(Date.UTC(2026, 10, 2, 0, m)).toISOString();
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}
function report(project, ...extra) {
  const result = spawnSync(process.execPath, [path.resolve('bin/hb.mjs'), 'metrics', '--since', '2026-11-02', '--until', '2026-11-03', ...extra], { cwd: project, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
function fixture(shared) {
  const { project, state, ledger, baseCommit, makeCodeCommit } = makeLedgerFixture(shared ? 'shared' : 'older');
  ledger.init(at(-5000));
  const steps = [];
  const changes = [];
  const count = shared ? 4 : 3;
  for (let i = 1; i <= count; i++) {
    const task = 'APP-' + i, run = 'build-' + i, release = !shared && i === 3 ? 'B' : 'A';
    const workflow = 'hornbook-task', artifacts = path.join(project, run);
    write(path.join(releasePath(project, release), 'release.json'), { archon: { models: { [workflow]: { implement: { provider: 'codex', model: release } } } } });
    write(path.join(artifacts, 'run-record.json'), { run, workflow, startedAt: at(-3000), provenance: { release } });
    fs.appendFileSync(path.join(state, 'runs.jsonl'), JSON.stringify({ task, run, workflow, artifacts, at: at(-2900), verdict: 'passed' }) + '\n');
    const { file, raw, version: taskVersion } = ledger.taskSpec(task, { created_date: '2026-10-30 00:00' });
    const base = shared && steps.length ? steps.at(-1).merge : baseCommit;
    const head = makeCodeCommit(base, task);
    steps.push({ task, base, merge: head, reviewedHead: head });
    const receipt = (...args) => ledger.receipt(task, ...args);
    changes.push([file, raw],
      receipt('draft', 'claude:draft', 'coordinator', at(-4000), { taskVersion }),
      receipt('grill', 'codex:rev', 'coordinator', at(-3900), { taskVersion, findings: [] }),
      receipt('po-decision', 'human:alice', 'po', at(-3800), { taskVersion, outcome: 'approve', channel: 'ok' }),
      receipt('claim', 'codex:w1', 'implementer', at(-3700), { taskVersion, branch: 'hb/task/' + task, baseline: baseCommit }),
      receipt('run', 'codex:w1', 'implementer', at(-2900), { run, head, verdict: 'passed' }),
      receipt('review', 'claude:rev', 'coordinator', at(2), { base: baseCommit, head, findings: [] }));
    if (i === 1) changes.push(receipt('review', 'claude:second', 'coordinator', at(8), { base: baseCommit, head, findings: [] }));
  }
  ledger.commit(at(9), changes);
  const done = [];
  for (const step of steps) {
    const { task, base, merge: head } = step;
    const id = shared ? 'batch' : task, end = !shared && task === 'APP-2' ? 14 : 20;
    const lane = { id, steps: shared ? steps : [step], outcome: 'landed', at: at(10), recorded: at(end) };
    const save = l => write(path.join(state, 'integration/lane', l.id, 'lane.json'), l);
    if (shared || task !== 'APP-3') save(lane);
    if (!shared && task === 'APP-2') save({ ...lane, id: 'retry', at: at(4), outcome: 'dropped' });
    const verify = ledger.receipt(task, 'verify', 'claude:coord', 'coordinator', at(end), {
      run: id, integrated: lane.steps.at(-1).merge, integration: 'main', range: { base, head }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }],
    });
    done.push(verify, ledger.receipt(task, 'owner-decision', 'human:alice', 'owner', at(end + (end === 14 ? 2 : 6)), { outcome: 'accept', verify: verify[0], channel: 'ok' }));
  }
  ledger.commit(at(27), done);
  if (shared) write(path.join(state, 'integration/host-checks/batch', 'a'.repeat(32) + '.json'), {
    name: 'test', exitCode: 0, durationMs: 360000, timing: { id: 'b'.repeat(32), at: at(11), source: 'lane', release: 'A', tier: 'full' },
  });
  return project;
}

test('older builds retain distinct completion groups in text and JSON', () => {
  const project = fixture(false);
  const { current } = JSON.parse(report(project, '--json')).projects[0];
  assert.equal(current.rows.find(r => r.measureId === 'flow.throughput' && r.value === 2)?.value, 2);
  for (const [model, values] of [['A', [300000, 420000, 240000]], ['B', [null, null, null]]]) {
    const rows = current.rows.filter(r => r.cohort?.includes('codex/' + model) && r.measureId.startsWith('flow.landing.'));
    assert.deepEqual(rows.map(r => [r.value, r.sampleSize, r.eligibleCount, r.missingCount]), values.map(v => v ? [v, 2, 2, 0] : [null, 0, 1, 1]));
  }
  const text = report(project);
  for (const v of [300000, 420000, 240000]) assert.ok(text.includes(' | ' + v + ' | 2 | 2 | complete | missing 0'));
  assert.match(text, /codex\/B[\s\S]*unavailable \| 0 \| 1 \| unavailable \| missing 1/);
});

test('four tasks share one landing and one suite execution', () => {
  const { current } = JSON.parse(report(fixture(true), '--json')).projects[0];
  const row = current.rows.find(r => r.measureId === 'flow.landing.verify' && r.sampleSize);
  assert.deepEqual([row?.value, row?.sampleSize], [600000, 4]);
  assert.deepEqual(current.timing.suite.map(s => [s.samples, s.medianMs, s.totalMs]), [[1, 360000, 360000]]);
});
