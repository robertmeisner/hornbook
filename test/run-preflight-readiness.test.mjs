import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preflightReport, workflowSteps } from '../src/archon.mjs';
import { buildRelease, builderIdentity, estimateFromCosts } from '../src/build.mjs';
import { LIMITS_FILE } from '../src/limits.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { fixtures, git } from './backlog-helpers.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const REPO = path.resolve(import.meta.dirname, '..');
const plat = `${process.platform}-${process.arch}`;
const RELEASE = 'dev-harness-1.0.0';

// Two renderings of the same one-node workflow: a mapped release writes provider/model next to the node, an unmapped
// one leaves only the file's top level, which Archon applies to every node.
const MAPPED = `name: demo
nodes:
  - id: plan
    provider: claude
    model: claude-sonnet-5-5
    effort: high
    prompt: plan it
  - id: write
    provider: codex
    model: gpt-5-codex
    prompt: write it
  - id: check
    provider: claude
    model: deepseek-flash
    prompt: check it
`;
const UNMAPPED = `name: demo
provider: codex
model: gpt-5-codex
nodes:
  - id: only
    prompt: go
`;
const DEEPSEEK = `name: demo
nodes:
  - id: think
    provider: claude
    model: deepseek-flash
    prompt: think
`;
// DH-786/DH-949: a capped Claude step, an uncapped Claude loop, Codex rounds and a Pi step; and a workflow whose AI steps are all capped.
const SPEND_GAP = `name: demo
nodes:
  - id: plan
    provider: claude
    model: claude-sonnet-5-5
    maxBudgetUsd: 10
    prompt: plan it
  - id: implement
    provider: claude
    model: claude-sonnet-5-5
    loop:
      prompt: build it
      until: DONE
      max_iterations: 3
  - id: review
    provider: codex
    model: gpt-5-codex
    prompt: review it
  - id: review-r2
    provider: codex
    model: gpt-5-codex
    prompt: review it again
  - id: polish
    provider: pi
    model: openai/gpt-5
    prompt: polish it
`;
const PI_ONLY = `name: demo
nodes:
  - id: write
    provider: pi
    model: openai/gpt-5
    prompt: write it
`;
const ALL_CAPPED = `name: demo
nodes:
  - id: plan
    provider: claude
    model: claude-sonnet-5-5
    maxBudgetUsd: 10
    prompt: plan it
  - id: review
    provider: claude
    model: claude-sonnet-5-5
    maxBudgetUsd: 10
    prompt: review it
`;
const NO_AI = `name: demo
nodes:
  - id: gather
    command: echo hi
`;
const ESTIMATE = {
  label: 'estimate',
  source: 'docs/costs.md',
  workflows: { demo: { runs: 3, seconds: 930, usd: 7.33 }, solo: { runs: 1, seconds: 60, usd: 1.5 } },
  classes: { S: { tasks: 20, seconds: 1860, usd: 7.33 } },
};
const TASK_STUB = "console.log(JSON.stringify({ size: { class: 'S' } }));\n";

function world({ yaml = MAPPED, estimate = ESTIMATE, tools = {}, agents = ['codex'], taskStub = false, limits } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'preflight-'));
  const project = path.join(root, 'project');
  const home = path.join(root, 'home');
  const release = { id: RELEASE, agents, skills: {}, components: {}, tools, ...(estimate === undefined ? {} : { estimate }) };
  writeJson(path.join(project, `.harness/releases/${RELEASE}/release.json`), release);
  // Built by this hb, as hb apply records it, so hb's release check stays silent.
  writeJson(path.join(project, '.harness/active.json'), { release: RELEASE, builder: builderIdentity() });
  if (limits) writeJson(path.join(project, `.harness/releases/${RELEASE}`, LIMITS_FILE), limits);
  writeFile(path.join(project, '.archon/workflows/hornbook/demo/demo.yaml'), yaml);
  if (taskStub) writeFile(path.join(project, '.harness/bin/task.mjs'), TASK_STUB);
  return { root, project, home, release };
}

const lines = (result) => result.stdout.trim().split(/\r?\n/);
const cli = (w, args, env = {}) => spawnSync(process.execPath, [CLI, 'run', ...args, '--project', w.project], {
  cwd: TEST_TMP, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: w.home, ...env },
});

test('workflowSteps reads a mapped release per node and falls back to the unmapped top level', () => {
  assert.deepEqual(workflowSteps(world({ yaml: MAPPED }).project, 'demo'), [
    { node: 'plan', provider: 'claude', model: 'claude-sonnet-5-5', loop: false, capped: false },
    { node: 'write', provider: 'codex', model: 'gpt-5-codex', loop: false, capped: false },
    { node: 'check', provider: 'claude', model: 'deepseek-flash', loop: false, capped: false },
  ]);
  assert.deepEqual(workflowSteps(world({ yaml: UNMAPPED }).project, 'demo'), [{ node: 'only', provider: 'codex', model: 'gpt-5-codex', loop: false, capped: false }]);
});

test('AC 9: a mapped release names every AI step provider and the sign-in or key it needs, and reports when one is absent', () => {
  const w = world({ yaml: MAPPED });
  const ready = preflightReport(w.project, 'demo', { env: { DEEPSEEK_API_KEY: 'key' }, auth: () => ({ claude: true, codex: true }) });
  assert.equal(ready.ok, true);
  assert.ok(ready.lines.includes('step plan: claude/claude-sonnet-5-5; Claude login present'));
  assert.ok(ready.lines.includes('step write: codex/gpt-5-codex; Codex login present'));
  assert.ok(ready.lines.includes('step check: claude/deepseek-flash; DEEPSEEK_API_KEY present'));
  assert.ok(ready.lines.includes('launch checks: Archon run-state checks unknown without an Archon process'));

  const absent = preflightReport(w.project, 'demo', { env: {}, auth: () => ({ claude: false, codex: false }) });
  assert.equal(absent.ok, false);
  assert.ok(absent.lines.includes('unmet: Claude login is missing; run claude auth login'));
  assert.ok(absent.lines.includes('unmet: Codex login is missing; run codex login'));
  assert.ok(absent.lines.includes('unmet: DEEPSEEK_API_KEY is missing; set DEEPSEEK_API_KEY in the environment, not in a file'));
});

test('AC 9: an unmapped release takes each step provider from the file top level', () => {
  const w = world({ yaml: UNMAPPED });
  const ready = preflightReport(w.project, 'demo', { env: {}, auth: () => ({ claude: false, codex: true }) });
  assert.equal(ready.ok, true);
  assert.ok(ready.lines.includes('step only: codex/gpt-5-codex; Codex login present'));
  assert.equal(ready.lines.some((line) => line.includes('Claude login')), false);
  const absent = preflightReport(w.project, 'demo', { env: {}, auth: () => ({ claude: false, codex: false }) });
  assert.equal(absent.ok, false);
  assert.ok(absent.lines.includes('unmet: Codex login is missing; run codex login'));
});

test('AC 9: a workflow with no AI step reports none and needs no sign-in', () => {
  const w = world({ yaml: NO_AI });
  const report = preflightReport(w.project, 'demo', { env: {}, auth: () => ({ claude: false, codex: false }) });
  assert.equal(report.ok, true);
  assert.ok(report.lines.includes('steps: none; this workflow has no AI step that needs a sign-in or key'));
});

test('AC 11: the worktree statement names the default and the --no-worktree request', () => {
  const w = world({ yaml: NO_AI });
  const report = preflightReport(w.project, 'demo', {});
  assert.ok(report.lines.includes('worktree: the run uses its own git worktree; the current checkout is left unchanged'));
  const plain = preflightReport(w.project, 'demo', { noWorktree: true });
  assert.ok(plain.lines.includes('worktree: --no-worktree was requested; the run works in the current checkout, which it may change'));
});

test('AC 10: the estimate is labelled, names its source and sample, and a task preflight adds its class', () => {
  const w = world({ yaml: NO_AI, estimate: ESTIMATE, taskStub: true });
  const report = preflightReport(w.project, 'demo', {});
  assert.ok(report.lines.includes('estimate: demo about 16m per run, about $7.33 per run (sample: 3 completed runs; source: docs/costs.md)'));
  const withTask = preflightReport(w.project, 'demo', { task: 'DH-1', actor: 'human:test' });
  assert.ok(withTask.lines.includes('preflight demo for DH-1'));
  assert.ok(withTask.lines.includes('estimate: task class S about 31m per task, about $7.33 per task (sample: 20 tasks; source: docs/costs.md)'));
});

test('AC 10: a DeepSeek release prints no USD figure, and a release without evidence says so instead of a number', () => {
  const w = world({ yaml: DEEPSEEK, estimate: ESTIMATE });
  const report = preflightReport(w.project, 'demo', { env: { DEEPSEEK_API_KEY: 'key' }, auth: () => ({}) });
  assert.ok(report.lines.includes('estimate: demo about 16m per run (sample: 3 completed runs; source: docs/costs.md)'));
  assert.ok(report.lines.includes('estimate: no USD figure is shown because this release runs its AI steps on DeepSeek'));
  assert.equal(report.lines.some((line) => line.includes('$')), false);

  const old = world({ yaml: NO_AI, estimate: null });
  assert.ok(preflightReport(old.project, 'demo', {}).lines.includes('estimate: no estimate is available for this release; original evidence is unavailable'));
  const empty = world({ yaml: NO_AI, estimate: { label: 'estimate', source: 'docs/costs.md', workflows: {}, classes: {} } });
  assert.ok(preflightReport(empty.project, 'demo', {}).lines.includes('estimate: no estimate is available for workflow demo'));
});

test('DH-786: a preflight names every AI step with no dollar cap inside it, once, with the limits that bind only after it', () => {
  const w = world({ yaml: SPEND_GAP, limits: { runUsd: 12.5, runTokens: 1000000 } });
  const spend = preflightReport(w.project, 'demo', { env: {}, auth: () => ({}) }).lines.filter((line) => line.startsWith('spend:'));
  assert.deepEqual(spend, ["spend: no dollar cap inside step implement (loop on claude), review (codex), polish (pi); hb reads a step's spend only when it ends, so one such step can take a run past its limits of $12.50 and 1000000 tokens by its whole cost (USD limits count provider-reported cost; Codex reports tokens only; Pi reports cost from its price list, or $0 without prices); worst case: no ceiling"]);
  const unmarked = world({ yaml: SPEND_GAP });
  assert.match(preflightReport(unmarked.project, 'demo', { env: {}, auth: () => ({}) }).lines.find((line) => line.startsWith('spend:')), /limits of \$30\.00 and 400000000 tokens by/, 'a release without a limits file shows the defaults');
});

test('DH-949: a Pi-only preflight names its uncapped step and configured limits', () => {
  const w = world({ yaml: PI_ONLY, limits: { runUsd: 12.5, runTokens: 1000000 } });
  const spend = preflightReport(w.project, 'demo', { env: {}, auth: () => ({}) }).lines.filter((line) => line.startsWith('spend:'));
  assert.deepEqual(spend, ["spend: no dollar cap inside step write (pi); hb reads a step's spend only when it ends, so one such step can take a run past its limits of $12.50 and 1000000 tokens by its whole cost (USD limits count provider-reported cost; Codex reports tokens only; Pi reports cost from its price list, or $0 without prices); worst case: no ceiling"]);
});

test('DH-786: no spend line when every AI step is a capped Claude step, or the only AI step is on DeepSeek', () => {
  for (const yaml of [ALL_CAPPED, DEEPSEEK, NO_AI]) {
    const w = world({ yaml });
    assert.deepEqual(preflightReport(w.project, 'demo', { env: { DEEPSEEK_API_KEY: 'key' }, auth: () => ({ claude: true }) }).lines.filter((line) => line.startsWith('spend:')), []);
  }
});

test('estimateFromCosts means completed runs and classes, and gives no USD mean when a sampled run has none', () => {
  const text = [
    '## Per run',
    '',
    '| Run | Started | Workflow | Task | Status | Time | Input | Cached | Non-cached | Output | USD |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    '| r1 | x | hornbook-task | DH-1 | completed | 15m | 1 | 0 | 1 | 1 | $7.33 |',
    '| r2 | x | hornbook-task | DH-2 | completed | 1h 15m | 1 | 0 | 1 | 1 | – |',
    '| r3 | x | hornbook-task | DH-3 | failed | 2h | 1 | 0 | 1 | 1 | $1.00 |',
    '| r4 | x | hornbook-groom | DH-1 | completed | 30m | 1 | 0 | 1 | 1 | $1.00 |',
    '| r5 | x | hornbook-groom | DH-2 | completed | 1h 00m | 1 | 0 | 1 | 1 | $3.00 |',
    '',
    '## Size per class',
    '',
    '| Class | Tasks | Run text | Files | Lines | Runs | Time | Non-cached | USD |',
    '|---|---|---|---|---|---|---|---|---|',
    '| S | 20 | x | 1 | 1 | 20 | 31m | 1 | $7.33 |',
    '| M | 0 | x | 1 | 1 | 0 | 1h | 1 | – |',
  ].join('\n');
  assert.deepEqual(estimateFromCosts(text), {
    label: 'estimate',
    source: 'docs/costs.md',
    workflows: {
      'hornbook-task': { runs: 2, seconds: 2700, usd: null },
      'hornbook-groom': { runs: 2, seconds: 2700, usd: 2 },
    },
    classes: { S: { tasks: 20, seconds: 1860, usd: 7.33 } },
  });
});

test('AC 10: a release built by this change carries the estimate that docs/costs.md supports', async () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'preflight-build-'));
  writeJson(path.join(root, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: [], archon: { provider: 'codex', model: 'm', effort: 'low' }, checks: { ok: 'node -e 0' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components/policy') } } },
  });
  const built = await buildRelease(root, { outDir: path.join(root, 'out') });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  const costs = path.join(REPO, 'docs/costs.md');
  assert.deepEqual(release.estimate, estimateFromCosts(fs.existsSync(costs) ? fs.readFileSync(costs, 'utf8') : ''));
  assert.equal(release.estimate.label, 'estimate');
  assert.equal(release.estimate.source, 'docs/costs.md');
});

// The shim runs in every Node process the CLI starts. It marks one started from the pinned Archon tool, and records a
// fetch from the CLI itself; a preflight must cause neither.
const PROBE = `
const fs = require('node:fs');
const norm = (p) => String(p ?? '').replaceAll('\\\\', '/');
if (norm(process.argv0).includes('/tools/archon/')) fs.writeFileSync(process.env.HB_ARCHON_MARKER, 'started');
if (norm(process.argv[1]).endsWith('/bin/hb.mjs')) {
  globalThis.fetch = async (url) => {
    fs.appendFileSync(process.env.HB_FETCH_LOG, String(url) + '\\n');
    return { ok: false, status: 500, headers: { get: () => null } };
  };
}
`;

test('AC 12: a preflight, including one that reports a missing requirement, starts no Archon, writes no run record and fetches nothing', () => {
  const exe = path.basename(process.execPath);
  const archon = { version: '9.9.9', repo: 'archon/archon', tag: 'v9.9.9', assets: { [plat]: { name: exe, sha256: '' } }, bin: { [plat]: exe } };
  const w = world({ yaml: DEEPSEEK, tools: { archon } });
  const installed = path.join(w.home, `.dev-harness/tools/archon/9.9.9/${exe}`);
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.copyFileSync(process.execPath, installed);
  fs.chmodSync(installed, 0o755);
  const shim = path.join(w.root, 'probe.cjs');
  const marker = path.join(w.root, 'archon-started');
  const log = path.join(w.root, 'fetch.log');
  writeFile(shim, PROBE);
  const nodeOptions = [process.env.NODE_OPTIONS, `--require "${shim.replaceAll('\\', '/')}"`].filter(Boolean).join(' ');
  const result = cli(w, ['demo', '--preflight'], {
    DEEPSEEK_API_KEY: '', NODE_OPTIONS: nodeOptions, HB_ARCHON_MARKER: marker, HB_FETCH_LOG: log,
  });
  assert.equal(result.status, 1, 'the missing key is reported');
  assert.match(result.stdout, /unmet: DEEPSEEK_API_KEY is missing/);
  assert.equal(fs.existsSync(marker), false, 'no Archon process was started');
  assert.equal(fs.existsSync(log), false, 'nothing was fetched');
  assert.equal(fs.existsSync(path.join(w.project, '.harness/runs.jsonl')), false, 'no run record was written');
});

test('AC 9: the command exits 0 when the needed key is present and non-zero when it is absent', () => {
  const w = world({ yaml: DEEPSEEK });
  const missing = cli(w, ['demo', '--preflight'], { DEEPSEEK_API_KEY: '' });
  assert.equal(missing.status, 1);
  assert.ok(lines(missing).includes('step think: claude/deepseek-flash; DEEPSEEK_API_KEY missing'));
  assert.ok(lines(missing).includes('unmet: DEEPSEEK_API_KEY is missing; set DEEPSEEK_API_KEY in the environment, not in a file'));
  assert.equal(missing.stderr, '');
  const present = cli(w, ['demo', '--preflight'], { DEEPSEEK_API_KEY: 'test-key' });
  assert.equal(present.status, 0, present.stderr);
  assert.ok(lines(present).includes('step think: claude/deepseek-flash; DEEPSEEK_API_KEY present'));
  assert.ok(lines(present).includes('launch checks: Archon run-state checks unknown without an Archon process'));
  assert.equal(present.stderr, '');
});

test('AC 11: the command names --no-worktree when it is requested', () => {
  const w = world({ yaml: NO_AI });
  const result = cli(w, ['demo', '--preflight', '--no-worktree']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(lines(result).includes('worktree: --no-worktree was requested; the run works in the current checkout, which it may change'));
});

test('a preflight without a workflow, or for one the release does not ship, is refused in one line', () => {
  const w = world({ yaml: NO_AI });
  const missing = cli(w, ['--preflight']);
  assert.equal(missing.status, 2);
  assert.equal(missing.stderr.trim().split(/\r?\n/).length, 1);
  assert.match(missing.stderr, /^hb: usage: hb run <workflow> --preflight/);
  const unknown = cli(w, ['nope', '--preflight']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /^hb: the active release has no workflow nope/);
});

test('preflight reports the subject restriction and integration admission', () => {
  const w = world({ yaml: NO_AI });
  const subject = preflightReport(w.project, 'demo', { subject: 'code', env: {} });
  assert.equal(subject.ok, false);
  assert.ok(subject.lines.some((line) => line.includes('--subject is only for')));
  writeFile(path.join(w.project, '.archon/workflows/hornbook/hornbook-integrate/hornbook-integrate.yaml'), NO_AI);
  const integration = preflightReport(w.project, 'hornbook-integrate', { env: {} });
  assert.equal(integration.ok, false);
  assert.ok(integration.lines.some((line) => line.includes('needs --task')));
});


test('recheck CLI preflight validates subjects and code heads without launching or recording a run', () => {
  const fx = fixtures.claimed();
  const w = { ...fx, home: path.join(fx.root, 'home') };
  const rel = path.join(w.project, '.harness/releases', RELEASE);
  const exe = path.basename(process.execPath);
  const archon = { version: '9.9.9', bin: { [plat]: exe } };
  writeJson(path.join(rel, 'release.json'), { id: RELEASE, agents: [], skills: {}, components: {}, tools: { archon } });
  const installed = path.join(w.home, '.dev-harness/tools/archon/9.9.9', exe);
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.copyFileSync(process.execPath, installed);
  const shim = path.join(w.root, 'probe.cjs');
  const marker = path.join(w.root, 'archon-started');
  const log = path.join(w.root, 'fetch.log');
  writeFile(shim, PROBE);
  const nodeOptions = [process.env.NODE_OPTIONS, '--require "' + shim.replaceAll('\\', '/') + '"'].filter(Boolean).join(' ');
  writeJson(path.join(w.project, '.harness/active.json'), { release: RELEASE, builder: builderIdentity() });
  for (const workflow of ['hornbook-recheck', 'hornbook-adjudicate', 'demo']) {
    writeFile(path.join(w.project, '.archon/workflows/hornbook', workflow, workflow + '.yaml'), workflow === 'hornbook-recheck' ? DEEPSEEK : NO_AI);
  }
  git(w.project, 'fetch', '-q', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  const head = git(w.project, 'rev-parse', 'HEAD');
  const invoke = (...args) => cli(w, [...args, '--preflight'], { HB_ACTOR: '', HB_FETCH_WINDOW: '0', DEEPSEEK_API_KEY: 'fixture-key', NODE_OPTIONS: nodeOptions, HB_ARCHON_MARKER: marker, HB_FETCH_LOG: log });
  for (const args of [
    ['hornbook-recheck', '--task', 'DH-1', '--subject', 'task'],
    ['hornbook-recheck', '--task', 'DH-1', '--subject', 'code'],
    ['hornbook-recheck', '--task', 'DH-1', '--subject', 'code', '--head', head],
  ]) {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /launch checks:/);
  }
  for (const [args, expected] of [
    [['hornbook-recheck', '--subject', 'task'], /needs --task/],
    [['hornbook-recheck', '--task', 'DH-1'], /needs --subject task or code/],
    [['hornbook-recheck', '--task', 'DH-1', '--subject', 'wrong'], /needs --subject task or code/],
    [['hornbook-recheck', '--task', 'DH-1', '--subject', 'task', '--head', head], /--head is only for --subject code/],
    [['hornbook-recheck', '--task', 'DH-1', '--subject', 'code', '--head', 'bad'], /--head must be a full commit id/],
    [['hornbook-recheck', '--task', 'DH-1', '--subject', 'code', '--head', '0'.repeat(40)], /is not a commit/],
    [['demo', '--subject', 'code'], /--subject is only for/],
    [['demo', '--head', head], /--head is only for/],
    [['hornbook-adjudicate', '--task', 'DH-1', '--head', head], /--head is only for/],
  ]) {
    const result = invoke(...args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, expected);
  }
  const adjudication = invoke('hornbook-adjudicate', '--task', 'DH-1', '--subject', 'task');
  assert.equal(adjudication.status, 0, adjudication.stdout + adjudication.stderr);
  assert.equal(fs.existsSync(marker), false, 'no Archon process or provider started');
  assert.equal(fs.existsSync(log), false, 'no network fetch');
  assert.equal(fs.existsSync(path.join(w.project, '.harness/runs.jsonl')), false);
});
