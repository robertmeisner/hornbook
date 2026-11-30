// DH-1057: hb bench runs one limited public-benchmark comparison and writes its report. The fixtures stand in for
// claude, python3, docker and the harness (--hb) through PATH, so this file needs no Archon, no model and no Docker.
// It holds the fixture run and the report cases that read one shared sample batch (test/bench-fixture.mjs).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { BENCH_CHECK, releaseSteps } from '../src/bench.mjs';
import { comparePairs } from '../benchmarks/heavy/analysis.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import {
  TMP, upstream, BASE, DATASET, SAMPLE, FIXTURE_HB, PROJECT, PROJECT_BEFORE, prepareProject, snapshot, calls, argOf, cli,
} from './bench-fixture.mjs';

test('the fixture run exits 0, keeps its files under the work folder and leaves the project unchanged', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-instances');
  const log = path.join(TMP, 'calls-instances.jsonl');
  const result = cli(['bench', '--dataset-file', DATASET, '--instances', 'beta-ok', '--work', work, '--hb', FIXTURE_HB], { cwd: PROJECT, log });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(work, 'report.md'), 'utf8').split('\n')[0], '# hb bench report');
  assert.equal(result.stdout.trim(), path.join(work, 'report.md'));
  // The throwaway project's origin is the local bare hb init made, not the upstream repository.
  const harness = path.join(work, 'beta-ok', 'harness');
  const origin = git(harness, 'remote', 'get-url', 'origin');
  assert.notEqual(path.resolve(origin), upstream);
  assert.equal(git(origin, 'rev-parse', '--is-bare-repository'), 'true');
  // The setup commit's parent is the instance's base commit.
  const setup = git(harness, 'log', '--format=%H %s', 'origin/main').split('\n').find((line) => line.endsWith('bench setup: beta-ok')).split(' ')[0];
  assert.equal(git(harness, 'rev-parse', `${setup}^`), BASE['beta-ok']);
  // The setup commit carries what the instance repository's ignore rules hide (git add -A alone leaves it out, and a
  // run cut from such a HEAD is refused), and the mapping that pins every AI step to the shared model.
  const tree = git(harness, 'ls-tree', '-r', '--name-only', setup).split('\n');
  assert.ok(tree.includes('.hornbook/bin/lib/acceptance.mjs'), 'the ignored release file is in the setup commit');
  assert.ok(tree.includes('.hornbook/releases/fixture-1/release.json'), 'the release folder is in the setup commit');
  assert.match(git(harness, 'show', `${setup}:workflow-models.yaml`), /^default: claude\/bench-model$/m);
  // The throwaway project carries a check the harness can run at every gate (a build's verify, integration's host
  // re-check); it is trivial because the instance repository's checks can fail at the base commit and the grader judges.
  assert.deepEqual(readJson(path.join(harness, 'hornbook.json')).checks, { test: BENCH_CHECK });
  // Both arms ran with the Archon home under the work folder.
  const logRows = calls(log);
  const hbRows = logRows.filter((row) => row.prog === 'hb');
  const claudeRows = logRows.filter((row) => row.prog === 'claude');
  assert.ok(hbRows.length > 0 && claudeRows.length > 0);
  // The card carries all four roles and the approval words the real owner rule needs for an agent owner.
  const taskNew = hbRows.find((row) => row.argv[0] === 'task' && row.argv[1] === 'new');
  assert.ok(taskNew, 'the fixture hb was asked for a task card');
  for (const flag of ['--po', '--owner', '--coordinator', '--implementer']) assert.equal(argOf(taskNew.argv, flag), 'claude:bench', flag);
  assert.ok(String(argOf(taskNew.argv, '--channel') ?? '').trim(), 'the task card carries the automated approval words');
  for (const row of [...hbRows, ...claudeRows]) {
    assert.equal(row.archonHome, path.join(work, 'archon-home'));
  }
  // The throwaway manifest carries the hand runs' spend limits, so a groom step is not stopped at a new project's
  // default step cap.
  assert.deepEqual(readJson(path.join(harness, 'hornbook.json')).limits, { runUsd: 150, stepUsd: 50, dayUsd: 300 });
  // The direct session got the release's shared model, its effort, that cap, and file edits accepted in its own clone.
  assert.equal(argOf(claudeRows[0].argv, '--model'), 'bench-model');
  assert.equal(argOf(claudeRows[0].argv, '--effort'), 'max');
  assert.equal(argOf(claudeRows[0].argv, '--max-budget-usd'), '150');
  assert.equal(argOf(claudeRows[0].argv, '--permission-mode'), 'acceptEdits');
  assert.deepEqual(snapshot(PROJECT), PROJECT_BEFORE);
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

// The three report tests use the same batch without rerunning either arm.
let sampleReport;
async function readSampleReport() {
  if (sampleReport !== undefined) return sampleReport;
  await prepareProject();
  const work = path.join(TMP, 'work-sample');
  const log = path.join(TMP, 'calls-sample.jsonl');
  const result = cli(['bench', '--project', PROJECT, '--dataset-file', DATASET, '--sample', '5', '--work', work, '--hb', FIXTURE_HB], { log });
  assert.equal(result.status, 0, result.stderr);
  return sampleReport = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
}
// Run the shared sample batch once before the tests, not inside the first report test that reads it (DH-1213).
before(() => readSampleReport());

test('the report holds every field, the sorted sample, 4 of 5 resolved with its 38-96 interval, and a failed arm before the next instance', async () => {
  const report = await readSampleReport();
  assert.match(report, /^- Date: \d{4}-\d\d-\d\d$/m);
  assert.match(report, /^- hb: \d+\.\d+\.\d+$/m);
  assert.match(report, /^- Release under test: benchfixture-1\.0\.0$/m);
  assert.match(report, /^- Provider and model: claude\/bench-model$/m);
  assert.match(report, /^- Direct session effort: max$/m);
  assert.match(report, /^- Per-step efforts: hornbook-groom\.draft claude\/bench-model max; hornbook-task\.implement claude\/bench-model max$/m);
  assert.match(report, /^- Cost cap per arm: \$150\.00 each \(the throwaway project's limits\.runUsd\)$/m);
  assert.match(report, new RegExp(`^- Dataset: ${DATASET.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  // The sample takes the first five ids after sorting, in that order, and leaves the sixth out.
  assert.match(report, new RegExp(`^- Instances: ${SAMPLE.join(', ')}$`, 'm'));
  assert.ok(!report.includes('zeta-extra'));
  // One row per arm per instance: a failed arm is unresolved with its reason, and the next instance still ran.
  assert.match(report, /\| alpha-fail \| harness \| unresolved \| not run \| n\/a \| [\d.]+ \| 7 \| 400 \| 160 \| the build run run-\d+ blocked: fixture build failed \|/);
  assert.match(report, /\| alpha-fail \| direct \| resolved \| applied \|/);
  assert.match(report, /\| beta-ok \| harness \| resolved \| applied \|/);
  assert.match(report, /\| delta-broken \| harness \| unresolved \| failed \|/);
  assert.match(report, /\| gamma-unresolved \| direct \| unresolved \| applied \|/);
  assert.ok(report.includes(`- Throwaway project check: ${BENCH_CHECK} (a trivial check that always passes; the instance repository's checks do not run and the official grader judges both patches)`), 'the report names the check the throwaway project carries');
  // Direct resolves 4 of 5.
  assert.match(report, /\| direct \| 4\/5 \| 80% \| 38–96% \| 1 \| 6000 \| 1500 \| [\d.]+ \| [\d.]+ \|/);
  // The harness resolved 3 of 5.
  assert.match(report, /\| harness \| 3\/5 \| 60% \| \d+–\d+% \|/);
  assert.match(report, /^This comparison covers 5 instances and does not produce an official leaderboard result/m);
});

test('per-step efforts fall back to the throwaway release workflows when no run record binds them', () => {
  const dir = path.join(TMP, 'steps-project');
  const release = path.join(dir, '.hornbook', 'releases', 'fixture-1.0.0');
  writeJson(path.join(dir, '.hornbook', 'active.json'), { release: 'fixture-1.0.0' });
  writeJson(path.join(release, 'release.json'), { archon: { provider: 'claude', model: 'bench-model', effort: 'max' } });
  fs.mkdirSync(path.join(release, 'archon', 'hornbook', 'hornbook-groom'), { recursive: true });
  fs.writeFileSync(path.join(release, 'archon', 'hornbook', 'hornbook-groom', 'hornbook-groom.yaml'),
    'workflows:\n  - id: hornbook-groom\n    steps:\n  - id: draft\n    prompt: "plan"\n    effort: medium\n  - id: grill\n    prompt: "check"\n');
  assert.deepEqual(releaseSteps(dir, { provider: 'claude', model: 'bench-model', effort: 'max' }), [
    'hornbook-groom.draft claude/bench-model medium',
    'hornbook-groom.grill claude/bench-model max',
  ]);
});

test('the report counts regressions and shows no wall time', async () => {
  const report = await readSampleReport();
  const lines = report.split('\n');
  assert.doesNotMatch(report, /wall time/i);
  assert.ok(lines.includes('| Instance | Arm | Result | Patch apply | PASS_TO_PASS failures | Cost (USD) | Tool calls | Input tokens | Output tokens | Note |'));
  assert.ok(lines.includes('| Arm | Resolved | Resolved rate | 95% Wilson interval | Regressions | Input tokens | Output tokens | Cost per task (USD) | Cost per resolved task (USD) |'));
  assert.match(report, /^\| gamma-unresolved \| direct \| unresolved \| applied \| 2 \|/m);
  assert.match(report, /^\| direct \| 4\/5 \| 80% \| 38–96% \| 1 \|/m);
  assert.match(report, /^\| harness \| 3\/5 \| 60% \| \d+–\d+% \| 0 \|/m);
});

test('the report pairs the arms and splits the harness tokens by step', async () => {
  const report = await readSampleReport();
  const attempts = Object.fromEntries(SAMPLE.map((id) => {
    const scored = (arm) => ({ status: 'scored', success: report.includes(`| ${id} | ${arm} | resolved |`) });
    return [id, { harness: scored('harness'), plain: scored('direct') }];
  }));
  const paired = comparePairs(SAMPLE, attempts, 'hb-bench');
  const points = (value) => (value * 100).toFixed(2);
  const pairedLine = report.split('\n').find((line) => line.startsWith('- Paired:')) ?? '';
  assert.match(pairedLine, /both 2, harness only 1, direct only 2, neither 0, excluded 0/);
  assert.ok(pairedLine.includes(`difference ${points(paired.mean)} pp (95% interval ${paired.interval95.map(points).join(' to ')} pp)`));
  assert.ok(pairedLine.endsWith(paired.inconclusive ? 'inconclusive' : 'direct ahead'));
  for (const row of [
    '| Harness steps | Input tokens | Output tokens | Cost (USD) |',
    '| groom | 500 | 200 | 2.5000 |',
    '| build | 900 | 350 | 3.7500 |',
    '| review | 600 | 250 | 2.5000 |',
    '| other | 40 | 20 | 0.4000 |',
  ]) assert.ok(report.includes(row), row);
});
