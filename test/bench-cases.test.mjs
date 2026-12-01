// DH-1057: hb bench refusals, provider routing and single-run cases. The fixtures stand in for claude, python3, docker
// and the harness (--hb) through PATH, so this file needs no Archon, no model and no Docker (test/bench-fixture.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  TMP, upstream, DATASET, FIXTURE_HB, PROJECT, BIN, NO_SWEBENCH, NO_DOCKER, NO_CLAUDE, CLAUDE_DIR, prepareProject, calls, argOf, cli,
} from './bench-fixture.mjs';

const REAL_CLAUDE_JSON = path.join(os.homedir(), '.claude.json');

test('the pre-model refusals name what is missing, print the install or start step, and start nothing', async () => {
  await prepareProject();
  const empty = path.join(TMP, 'no-release');
  fs.mkdirSync(empty, { recursive: true });
  const cases = [
    ['one dataset form only', ['--instances', 'alpha-fail'], {}, /needs one dataset form/],
    ['dataset and file both', ['--dataset', 'a/b', '--dataset-file', DATASET, '--instances', 'alpha-fail'], {}, /needs one dataset form/],
    ['one instance form only', ['--dataset-file', DATASET], {}, /needs one instance form/],
    ['instances and sample both', ['--dataset-file', DATASET, '--instances', 'alpha-fail', '--sample', '1'], {}, /needs one instance form/],
    ['a sample larger than the dataset', ['--dataset-file', DATASET, '--sample', '7'], {}, /cannot sample 7 instances from a dataset of 6/],
    ['an unknown instance id', ['--dataset-file', DATASET, '--instances', 'nope-1'], {}, /does not know instance id nope-1/],
    ['an unreadable dataset', ['--dataset-file', path.join(TMP, 'missing.json'), '--instances', 'alpha-fail'], {}, /cannot read the dataset .*missing\.json/],
    ['a work folder inside a checkout', ['--dataset-file', DATASET, '--instances', 'alpha-fail', '--work', path.join(upstream, 'bench-work')], {}, /is inside the git work tree .*; --work must be outside every checkout/],
    ['a provider the direct arm cannot run', ['--dataset-file', DATASET, '--instances', 'alpha-fail', '--model', 'codex/gpt-5'], {}, /Claude Code only, so provider codex cannot run the direct arm/],
    ['no python3 that imports swebench', ['--dataset-file', DATASET, '--instances', 'alpha-fail'], { pathPrefix: NO_SWEBENCH }, /needs python3 with the swebench package: run: python3 -m pip install swebench/],
    ['Docker not reachable', ['--dataset-file', DATASET, '--instances', 'alpha-fail'], { pathPrefix: NO_DOCKER }, /needs Docker reachable through docker info: start Docker/],
    ['no claude on PATH', ['--dataset-file', DATASET, '--instances', 'alpha-fail'], { pathPrefix: NO_CLAUDE }, /needs the Claude Code CLI on PATH/],
  ];
  let n = 0;
  for (const [name, args, options, expected] of cases) {
    const log = path.join(TMP, `calls-refusal-${++n}.jsonl`);
    const result = cli([ 'bench', '--project', PROJECT, '--work', path.join(TMP, `work-refusal-${n}`), '--hb', FIXTURE_HB, ...args], { ...options, log });
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, expected, name);
    assert.deepEqual(calls(log).filter((row) => row.prog === 'claude' || row.prog === 'hb'), [], `${name} started an arm`);
  }
  // A dataset refusal names no install step: it is not the grader's package that is missing.
  const missing = cli(['bench', '--project', PROJECT, '--dataset-file', path.join(TMP, 'missing.json'), '--instances', 'alpha-fail'], { log: path.join(TMP, 'calls-refusal-dataset.jsonl') });
  assert.doesNotMatch(missing.stderr, /pip install|swebench/);
  // No provider and model: a project whose release names none must be told to pass --model.
  const bare = cli(['bench', '--project', empty, '--dataset-file', DATASET, '--instances', 'alpha-fail'], { pathPrefix: BIN, log: path.join(TMP, 'calls-refusal-choice.jsonl') });
  assert.notEqual(bare.status, 0);
  assert.match(bare.stderr, /needs a provider and model: the project's release names none; pass --model claude\/<model>/);
});

test('--dataset reads through python3, and --effort moves only the direct session', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-dataset');
  const log = path.join(TMP, 'calls-dataset.jsonl');
  const result = cli(['bench', '--project', PROJECT, '--dataset', 'fixture/set', '--instances', 'beta-ok', '--work', work, '--hb', FIXTURE_HB, '--effort', 'high'], { log, env: { HB_BENCH_FIXTURE_DATASET: DATASET } });
  assert.equal(result.status, 0, result.stderr);
  const report = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(report, /^- Dataset: fixture\/set$/m);
  assert.match(report, /^- Direct session effort: high$/m);
  assert.match(report, /^- Per-step efforts: hornbook-groom\.draft claude\/bench-model max; hornbook-task\.implement claude\/bench-model max$/m);
  assert.equal(argOf(calls(log).find((row) => row.prog === 'claude').argv, '--effort'), 'high');
});

test('a shared DeepSeek model routes the direct session through the release environment rewrite', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-deepseek');
  const log = path.join(TMP, 'calls-deepseek.jsonl');
  // The ambient routing is a sentinel: only the throwaway release's rewrite can point the session at DeepSeek.
  const result = cli(['bench', '--project', PROJECT, '--dataset-file', DATASET, '--instances', 'beta-ok', '--work', work, '--hb', FIXTURE_HB, '--model', 'claude/deepseek-flash'], {
    log,
    env: { ANTHROPIC_BASE_URL: 'https://example.invalid/anthropic', ANTHROPIC_AUTH_TOKEN: 'ambient', DEEPSEEK_API_KEY: 'fixture-deepseek-key' },
  });
  assert.equal(result.status, 0, result.stderr);
  const claude = calls(log).find((row) => row.prog === 'claude');
  // The CLI takes the model without the provider part, and the rewrite carries the DeepSeek route and key.
  assert.equal(argOf(claude.argv, '--model'), 'deepseek-flash');
  assert.equal(claude.baseUrl, 'https://api.deepseek.com/anthropic');
  assert.equal(claude.authToken, true);
  assert.match(fs.readFileSync(path.join(work, 'report.md'), 'utf8'), /^- Provider and model: claude\/deepseek-flash$/m);
});

test('the direct session keeps the shared model route when the harness arm failed before apply', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-noinit');
  const log = path.join(TMP, 'calls-noinit.jsonl');
  // The harness arm fails at hb init, so no throwaway release is built; the direct arm still runs, and must get the
  // route of the model it was told to run, not whatever the ambient environment says.
  const result = cli(['bench', '--project', PROJECT, '--dataset-file', DATASET, '--instances', 'beta-ok', '--work', work, '--hb', FIXTURE_HB, '--model', 'claude/deepseek-flash'], {
    log,
    env: { HB_BENCH_FIXTURE_NOINIT: '1', ANTHROPIC_BASE_URL: 'https://example.invalid/anthropic', ANTHROPIC_AUTH_TOKEN: 'ambient', DEEPSEEK_API_KEY: 'fixture-deepseek-key' },
  });
  assert.equal(result.status, 0, result.stderr);
  const report = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(report, /\| beta-ok \| harness \| unresolved \| not run \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| hb init exited 1: fixture init refused \|/);
  assert.match(report, /\| beta-ok \| direct \| resolved \| applied \|/);
  const claude = calls(log).find((row) => row.prog === 'claude');
  assert.equal(argOf(claude.argv, '--model'), 'deepseek-flash');
  assert.equal(claude.baseUrl, 'https://api.deepseek.com/anthropic');
  assert.equal(claude.authToken, true);
});

test('a local bare left by an earlier attempt does not block the next run', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-stale');
  const args = ['bench', '--project', PROJECT, '--dataset-file', DATASET, '--instances', 'beta-ok', '--work', work, '--hb', FIXTURE_HB];
  const first = cli(args, { log: path.join(TMP, 'calls-stale-1.jsonl') });
  assert.equal(first.status, 0, first.stderr);
  // A re-run keeps hb's store remote but starts without the instance folder, as a cleanup after a failed attempt does.
  fs.rmSync(path.join(work, 'beta-ok'), { recursive: true, force: true });
  const second = cli(args, { log: path.join(TMP, 'calls-stale-2.jsonl') });
  assert.equal(second.status, 0, second.stderr);
  assert.match(fs.readFileSync(path.join(work, 'report.md'), 'utf8'), /\| beta-ok \| harness \| resolved \| applied \|/);
});

test('a paused harness step is an unresolved arm, not a pass', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-paused');
  const log = path.join(TMP, 'calls-paused.jsonl');
  const result = cli(['bench', '--project', PROJECT, '--dataset-file', DATASET, '--instances', 'beta-ok', '--work', work, '--hb', FIXTURE_HB], { log, env: { HB_BENCH_FIXTURE_PAUSE: '1' } });
  assert.equal(result.status, 0, result.stderr);
  const report = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(report, /\| beta-ok \| harness \| unresolved \| not run \| n\/a \| [\d.]+ \| 2 \| 100 \| 40 \| the groom run run-\d+ paused: it paused; inspect it: hb run --check run-\d+ \|/);
  assert.match(report, /\| beta-ok \| direct \| resolved \| applied \|/);
});

test('the report names the --hb program\'s own version', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-version');
  const log = path.join(TMP, 'calls-version.jsonl');
  const result = cli(['bench', '--project', PROJECT, '--dataset-file', DATASET, '--instances', 'beta-ok', '--work', work, '--hb', FIXTURE_HB], { log, env: { HB_BENCH_FIXTURE_HB_VERSION: '9.9.9' } });
  assert.equal(result.status, 0, result.stderr);
  const report = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(report, /^- hb: 9\.9\.9$/m);
  assert.match(report, /^- hb running the command: \d+\.\d+\.\d+$/m);
});

test('a work folder that already holds an instance is refused before any model call', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-collision');
  fs.mkdirSync(path.join(work, 'beta-ok'), { recursive: true });
  const log = path.join(TMP, 'calls-collision.jsonl');
  const result = cli(['bench', '--project', PROJECT, '--dataset-file', DATASET, '--instances', 'beta-ok', '--work', work, '--hb', FIXTURE_HB], { log });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /already holds instance beta-ok: choose another --work folder or remove it/);
  assert.deepEqual(calls(log).filter((row) => row.prog === 'claude' || row.prog === 'hb'), []);
});

// DH-1178: Claude loads the workflow plugins only in a trusted folder, so the harness arm trusts its own throwaway project in
// the Claude config file in force while it runs, and takes the entry back when it ends, also after a failure.
test('the harness arm trusts its project in the Claude config file in force while it runs, and only then', async () => {
  await prepareProject();
  const work = path.join(TMP, 'work-trust');
  const trustLog = path.join(TMP, 'trust-calls.jsonl');
  const file = path.join(CLAUDE_DIR, '.claude.json');
  const result = cli(['bench', '--project', PROJECT, '--dataset-file', DATASET, '--instances', 'alpha-fail,beta-ok', '--work', work, '--hb', FIXTURE_HB], {
    log: path.join(TMP, 'calls-trust.jsonl'), env: { HB_BENCH_FIXTURE_TRUST_LOG: trustLog },
  });
  assert.equal(result.status, 0, result.stderr);
  const report = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(report, /\| alpha-fail \| harness \| unresolved \|/, 'one arm fails');
  const runs = fs.readFileSync(trustLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.deepEqual(new Set(runs.map((r) => path.basename(path.dirname(r.cwd)))), new Set(['alpha-fail', 'beta-ok']));
  for (const { cwd, workflow, projects } of runs) {
    assert.deepEqual(Object.keys(projects ?? {}), [cwd], `${workflow} in ${cwd}`);
    assert.equal(projects[cwd].hasTrustDialogAccepted, true);
  }
  // The file was hb's own, so nothing is left of it once both arms ended; the person's file is untouched.
  assert.equal(fs.existsSync(file), false);
  const realAfter = fs.existsSync(REAL_CLAUDE_JSON) ? fs.readFileSync(REAL_CLAUDE_JSON, 'utf8') : null;
  if (realAfter !== null) {
    const stray = Object.keys(JSON.parse(realAfter).projects ?? {}).filter((key) => key.startsWith(fs.realpathSync(TMP)) || key.startsWith(TMP));
    assert.deepEqual(stray, []);
  }
});
