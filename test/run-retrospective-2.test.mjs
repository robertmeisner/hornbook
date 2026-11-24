// The second part of test/run-retrospective.test.mjs, in a file of its own so both parts run side by side: task-less
// runs, which messages reach task status, a coordinator stop, refused provenance and implement exhaustion.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { verifyRun } from '../src/archon.mjs';
import { writeJson } from '../src/util.mjs';
import { HB, RUN, archon, calls, checkRun, node, stage, useArchon } from './run-retrospective-helpers.mjs';

test('task-less checks and waits record the run without looking up a task', () => {
  const s = stage({ workflow: 'hornbook-selftest', improvement: { retrospective: 'off' }, seed: false });
  const detail = JSON.parse(fs.readFileSync(s.detail));
  detail.user_message = 'selftest';
  fs.writeFileSync(s.detail, JSON.stringify(detail));
  for (const command of ['--check', '--wait']) {
    const result = spawnSync(process.execPath, [HB, 'run', command, RUN, '--as', 'claude:tester', '--project', s.p], {
      cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), ARCHON_HOME: path.join(s.p, 'archon-home'), HB_TEST_DETAIL: s.detail }, windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).verdict, 'passed');
    assert.ok(fs.existsSync(path.join(s.artifacts, 'run-record.json')));
    assert.ok(!fs.existsSync(path.join(s.artifacts, 'receipts-batch.json')));
    assert.ok(!calls(s.p).some((args) => args[0] === 'status'));
  }
});


test('task-less non-passing checks and waits retain gates and do not look up a task', () => {
  for (const status of ['failed', 'cancelled', 'completed']) {
    const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'off' }, gate: 'failed', seed: false });
    const detail = JSON.parse(fs.readFileSync(s.detail));
    Object.assign(detail, { status, user_message: 'DH-999 free text' });
    fs.writeFileSync(s.detail, JSON.stringify(detail));
    for (const command of ['--check', '--wait']) {
      const result = spawnSync(process.execPath, [HB, 'run', command, RUN, '--as', 'claude:tester', '--project', s.p], {
        cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), ARCHON_HOME: path.join(s.p, 'archon-home'), HB_TEST_DETAIL: s.detail }, windowsHide: true,
      });
      assert.notEqual(result.status, 0, result.stderr);
      const summary = JSON.parse(result.stdout);
      assert.equal(summary.status, status);
      assert.equal(summary.verdict, 'blocked');
      assert.ok(summary.problems.some((p) => p.includes('gate final-gate')));
      assert.ok(!calls(s.p).some((args) => args[0] === 'status'));
    }
  }
});


test('only named task and groom messages reach task status', () => {
  for (const [workflow, message, named] of [
    ['hornbook-groom', 'DH-999 ambiguous text', true],
    ['hornbook-groom', 'free text DH-999', false],
    ['hornbook-task', 'Backlog task DH-999 version', true],
    ['hornbook-task', 'free text DH-999', false],
    ['harness-check', 'Backlog task DH-999 version', false],
  ]) {
    const s = stage({ workflow, improvement: { retrospective: 'off' }, stub: { status: 'exit1' }, seed: false });
    const detail = JSON.parse(fs.readFileSync(s.detail));
    detail.user_message = message;
    fs.writeFileSync(s.detail, JSON.stringify(detail));
    const result = checkRun(s);
    assert.equal(calls(s.p).some((args) => args[0] === 'status'), named, result.stderr);
    if (named) assert.notEqual(result.status, 0);
  }
});


// A hornbook-task run stopped on a coordinator item: implement stopped, the unrolled review-cycle node printed its limit
// message although no round ran, verify was skipped and final-gate failed. The diagnostic is what the implement stop
// check writes (components/workflows/.shared/gate.mjs implementComplete).
const COORDINATOR_STOP = 'coordinator-owned work stops retries; coordinator: DH-2 owns the surface map; wait for its release';
const REVIEW_LIMIT = 'review-cycle reached its limit of 3 rounds without settling';
const coordinatorStop = (extra = {}) => stage({
  taskGates: ['verify', 'final-gate'], gate: 'failed', status: 'failed', seed: false,
  extraNodes: [
    node('implement-result', 'failed', 1000, 0),
    node('verify', 'skipped', 0, 0),
    node('review-cycle', 'failed', 1000, 0, REVIEW_LIMIT),
  ],
  diagnostic: { ok: false, blocked: true, message: COORDINATOR_STOP, count: 1, checks: 'passed' },
  ...extra,
});

test('a run stopped on a coordinator item reports review not started and keeps its gates, verdict and node output', () => {
  const { p, detail } = coordinatorStop();
  const restore = useArchon(detail);
  let record;
  try { record = verifyRun(p, RUN, 'hornbook-task'); } finally { restore(); }
  assert.deepEqual(record.problems.slice(0, 3), ['gate verify is skipped', 'gate final-gate is failed', `review not started: ${COORDINATOR_STOP}`]);
  assert.match(record.problems[3], /--criterion.*--done.*--resume.*worktree.*fresh one/);
  assert.deepEqual(record.gates, { verify: 'skipped', 'final-gate': 'failed' });
  assert.equal(record.verdict, 'blocked');
  assert.equal(record.status, 'failed');
  assert.equal(record.outputs['review-cycle'], REVIEW_LIMIT);
  assert.equal(record.outcome, undefined, 'a task run has no groom limit outcome');
  assert.equal(record.limit, undefined);
});

test('a run whose diagnostic is not a blocked coordinator stop gets no review not started line', () => {
  const { p, detail } = coordinatorStop({ diagnostic: { ok: false, blocked: false, message: 'fix: retry the failed check', count: 1, checks: 'failed' } });
  const restore = useArchon(detail);
  let record;
  try { record = verifyRun(p, RUN, 'hornbook-task'); } finally { restore(); }
  assert.deepEqual(record.problems, ['gate verify is skipped', 'gate final-gate is failed']);
});

test('hb run --check and --wait print the coordinator stop in their JSON problems, with the blocked verdict and non-zero exit', () => {
  for (const command of ['--check', '--wait']) {
    const s = coordinatorStop({ improvement: { retrospective: 'off' } });
    const res = spawnSync(process.execPath, [HB, 'run', command, RUN, '--as', 'claude:tester', '--project', s.p], {
      cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' }, windowsHide: true,
    });
    const summary = JSON.parse(res.stdout);
    assert.notEqual(res.status, 0, res.stderr);
    assert.equal(summary.verdict, 'blocked', res.stderr);
    assert.deepEqual(summary.gates, { verify: 'skipped', 'final-gate': 'failed' });
    assert.ok(summary.problems.includes(`review not started: ${COORDINATOR_STOP}`), summary.problems.join('; '));
    assert.match(summary.problems.at(-1), /--criterion.*--done.*--resume.*worktree.*fresh one/);
    assert.doesNotMatch(summary.problems.at(-1), /drain/);
  }
});

test('wait and check include the drain instruction for first and resumed main-checkout stops', () => {
  for (const command of ['--wait', '--check']) for (const attempt of [0, 1]) {
    const item = 'coordinator: install in the main checkout';
    const s = coordinatorStop({ improvement: { retrospective: 'off' }, diagnostic: { ok: false, blocked: true, message: item, coordinatorItems: [item], attempt } });
    const res = spawnSync(process.execPath, [HB, 'run', command, RUN, '--as', 'claude:tester', '--project', s.p], {
      cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' }, windowsHide: true,
    });
    const problems = JSON.parse(res.stdout).problems;
    const instruction = problems[problems.findIndex((p) => p.startsWith('review not started:')) + 1];
    assert.match(instruction, /hb task interpret <id> --run /);
    assert.match(instruction, /--criterion.*--done.*--resume.*worktree.*fresh one.*main checkout.*drain/);
  }
});

test('task message controls lookup and mismatched provenance records only a refused run', () => {
  for (const status of ['completed', 'failed', 'cancelled']) {
    const s = stage({ improvement: { retrospective: 'off' }, seed: false });
    const detail = JSON.parse(fs.readFileSync(s.detail));
    Object.assign(detail, { status, user_message: 'Backlog task DH-999 version' });
    fs.writeFileSync(s.detail, JSON.stringify(detail));
    for (const command of ['--check', '--wait']) {
      const result = spawnSync(process.execPath, [HB, 'run', command, RUN, '--as', 'claude:tester', '--project', s.p], {
        cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), ARCHON_HOME: path.join(s.p, 'archon-home'), HB_TEST_DETAIL: s.detail }, windowsHide: true,
      });
      assert.notEqual(result.status, 0, result.stderr);
      assert.ok(calls(s.p).filter((args) => args[0] === 'status').every((args) => args[1] === 'DH-999'));
      assert.ok(calls(s.p).some((args) => args[0] === 'status' && args[1] === 'DH-999'));
      assert.ok(calls(s.p).some((args) => args[0] === 'record-batch'));
      const batch = JSON.parse(fs.readFileSync(path.join(s.artifacts, 'receipts-batch.json')));
      assert.deepEqual(batch.receipts.map((r) => r.type), ['run']);
      assert.equal(batch.receipts[0].task, 'DH-999');
      assert.equal(batch.receipts[0].head, null);
      assert.equal(batch.receipts[0].tree, null);
      assert.equal(batch.receipts[0].delivery.outcome, 'refused');
      assert.match(batch.receipts[0].delivery.reason, /provenance names/);
    }
  }
  const missing = stage({ improvement: { retrospective: 'off' }, stub: { status: 'missing-DH-999' }, seed: false });
  const detail = JSON.parse(fs.readFileSync(missing.detail));
  detail.user_message = 'Backlog task DH-999 version';
  fs.writeFileSync(missing.detail, JSON.stringify(detail));
  for (const status of ['completed', 'failed', 'cancelled']) {
    detail.status = status;
    fs.writeFileSync(missing.detail, JSON.stringify(detail));
    for (const command of ['--check', '--wait']) {
      const result = spawnSync(process.execPath, [HB, 'run', command, RUN, '--as', 'claude:tester', '--project', missing.p], {
        cwd: missing.p, encoding: 'utf8', env: { ...process.env, ...archon(), ARCHON_HOME: path.join(missing.p, 'archon-home'), HB_TEST_DETAIL: missing.detail }, windowsHide: true,
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no task DH-999/);
      assert.ok(calls(missing.p).some((args) => args[0] === 'status' && args[1] === 'DH-999'));
      assert.ok(!calls(missing.p).some((args) => args[0] === 'record-batch'));
      assert.ok(!fs.existsSync(path.join(missing.artifacts, 'receipts-batch.json')));
    }
  }
});

test('check and wait show unavailable post-fix evidence when its source marker is missing', () => {
  const s = stage({ improvement: { retrospective: 'off' }, taskGates: ['verify', 'final-gate'], gate: 'failed',
    extraNodes: [node('verify', 'completed', 1, 0), node('fix-check-r2', 'completed', 1, 0), node('review-cycle', 'failed', 1, 0, 'review-cycle reached its limit of 3 rounds without settling')] });
  writeJson(path.join(s.artifacts, 'post-fix/2/checks.json'), [{ name: 'test', exitCode: 1, log: '/saved/check.log' }]);
  for (const command of ['--check', '--wait']) {
    const res = spawnSync(process.execPath, [HB, 'run', command, RUN, '--as', 'claude:tester', '--project', s.p], {
      cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' }, windowsHide: true,
    });
    const summary = JSON.parse(res.stdout);
    assert.equal(summary.verdict, 'blocked');
    assert.deepEqual(summary.failedChecks, ['post-fix check evidence unavailable']);
    assert.ok(summary.problems.includes('gate final-gate is failed'));
  }
});

// The shape Archon 0.14.0 records when implement exhausts max_iterations: the loop node fails with the exceeded-limit
// error, implement-result fails with the last diagnostic, verify is skipped, the unrolled review cycle fails with no
// output preview, and final-gate fails. The attempt sequence and transcript are added below.
test('check and wait report only proven unblocked exhaustion and retain gate failures', () => {
  for (const task of ['DH-1', 'AB2-7']) exhaustionCase(task);
});
function exhaustionCase(task) {
  const result = { ok: false, blocked: false, message: 'run: finish work', count: 1, checks: 'not-run' };
  const s = stage({
    improvement: { retrospective: 'off' }, taskGates: ['verify', 'final-gate'], gate: 'failed', status: 'failed', seed: false,
    implementState: 'failed', diagnostic: result, task,
    extraNodes: [node('implement-result', 'failed', 1000, 0), node('verify', 'skipped', 0, 0), node('review-cycle', 'failed', 1000, 0, null)],
  });
  const sequence = path.join(s.artifacts, 'implement-attempts.jsonl');
  const row = (n) => ({ run: RUN, n, id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, valid: true,
    status: { complete: false, remaining: ['run: finish work'] }, result });
  const rows = [row(1), row(2)];
  const transcript = JSON.parse(fs.readFileSync(s.detail)).transcript_path;
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const event = (n, type, content) => ({ workflow_id: RUN, step: `implement-iteration-${n}`, type, content, ...(type === 'exec_output' && { exit_code: 1, stderr_tail: `GATE FAILED: run: finish work\nimplement-evaluation: ${row(n).id}` }) });
  const history = [1, 2].flatMap((n) => [event(n, 'exec_output', '<until_bash>'), event(n, 'node_complete', 'implement')]);
  fs.writeFileSync(transcript, history.map(JSON.stringify).join('\n') + '\n');
  const write = (entries) => fs.writeFileSync(sequence, entries.map(JSON.stringify).join('\n') + '\n');
  write(rows);
  for (const command of ['--check', '--wait']) {
    const res = spawnSync(process.execPath, [HB, 'run', command, RUN, '--as', 'claude:tester', '--project', s.p], {
      cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' }, windowsHide: true,
    });
    const summary = JSON.parse(res.stdout);
    assert.notEqual(res.status, 0, res.stderr);
    assert.equal(summary.verdict, 'blocked');
    assert.deepEqual(summary.gates, { verify: 'skipped', 'final-gate': 'failed' });
    assert.ok(summary.problems.includes(`implement did not finish in 2 tries; nothing blocks it; continue: hb run hornbook-task --task ${task} --as claude:tester`), summary.problems.join('; '));
  }
  const negatives = [
    [row(1)], [row(1), row(1)], [row(1), { ...row(2), run: 'old-run' }],
    [row(1), { ...row(2), valid: false }], [row(1), { ...row(2), result: { ...result, checks: 'failed' } }],
    [row(1), { ...row(2), result: { ...result, message: 'other' } }], [row(1), { ...row(2), n: 3 }],
    [row(1), { ...row(2), status: { complete: true, remaining: [] } }],
    [row(1), { ...row(2), status: { complete: false, remaining: ['coordinator: decision'] } }],
  ];
  const restore = useArchon(s.detail);
  try {
    for (const bad of negatives) {
      write(bad);
      assert.ok(!verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    }
    write(rows);
    // A successful implement node cannot have ended in an unfinished report, so its shape is never unblocked exhaustion.
    const passedImplement = JSON.parse(fs.readFileSync(s.detail));
    passedImplement.nodes.find((n) => n.nodeId === 'implement').state = 'completed';
    fs.writeFileSync(s.detail, JSON.stringify(passedImplement));
    assert.ok(!verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    passedImplement.nodes.find((n) => n.nodeId === 'implement').state = 'failed';
    fs.writeFileSync(s.detail, JSON.stringify(passedImplement));
    const wrongEvaluation = history.map((e, i) => i === 2 ? { ...e, stderr_tail: 'GATE FAILED: a different evaluation' } : e);
    fs.writeFileSync(transcript, wrongEvaluation.map(JSON.stringify).join('\n') + '\n');
    assert.ok(!verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    fs.writeFileSync(transcript, history.slice(0, 3).map(JSON.stringify).join('\n') + '\n');
    assert.ok(!verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    fs.writeFileSync(transcript, history.map(JSON.stringify).join('\n') + '\n');
    fs.appendFileSync(sequence, '{');
    assert.ok(!verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    write(rows);
    writeJson(path.join(s.artifacts, 'checks.json'), [{ exitCode: 1 }]);
    assert.ok(!verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    fs.rmSync(path.join(s.artifacts, 'checks.json'));
    writeJson(path.join(s.artifacts, 'implement-diagnostic.json'), { ...result, blocked: true });
    assert.ok(!verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    writeJson(path.join(s.artifacts, 'implement-diagnostic.json'), result);
    const detail = JSON.parse(fs.readFileSync(s.detail));
    detail.nodes.push(node('other', 'failed', 0, 0));
    fs.writeFileSync(s.detail, JSON.stringify(detail));
    assert.ok(!verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
  } finally { restore(); }
}
