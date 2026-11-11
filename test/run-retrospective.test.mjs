// DH-32: hb run --check runs the retrospective with a stand-in Archon, and a refused run start is recorded.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { BRIEF_POINTER, checkRun as recheckRun, checkTaskBranch, filingTimeout, preflightRun, runWorkflow, verifyRun, withRecordLock } from '../src/archon.mjs';
import { launchDetached } from '../src/detach.mjs';
import { afterRun, recordSteps, underRecordLockSync } from '../src/retrospect.mjs';
import { SETTINGS_FILE } from '../src/project.mjs';
import { treeHash, walk, writeJson } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const ROOT = path.resolve(import.meta.dirname, '..');
const BUILDER = builderIdentity();
const RUN = '0a1b2c3d-0000-4000-8000-000000000001';
const MIN = 60_000;
const platform = `${process.platform}-${process.arch}`;
const exe = path.basename(process.execPath);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
const commitAs = (cwd, message, file) => git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', 'commit', '-q', '-m', message, '--', file);

// The stand-in task script: logs each call and answers improvement from .harness/stub.json; exit 1 when it says so.
const TASK_STUB = `import fs from 'node:fs';
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
fs.appendFileSync(new URL('../calls.jsonl', import.meta.url), JSON.stringify(process.argv.slice(2)) + '\\n');
const answer = stub[process.argv[2]] ?? (process.argv[2] === 'history' ? { ledger: 'fixture', history: [] } : undefined);
if (answer === 'missing-DH-999' && process.argv[3] === 'DH-999') { process.stderr.write('task: no task DH-999\\n'); process.exit(1); }
if (answer === 'exit1') { process.stderr.write('task: refused by the stub\\n'); process.exit(1); }
process.stdout.write(JSON.stringify(answer ?? {}));
`;

// A project with an installed release whose content hash matches its folder, and the stand-in task script.
function project(root, improvement, stub, legacy = false, builder = BUILDER, taskGates = ['final-gate']) {
  const p = path.join(root, 'p');
  const dir = path.join(p, '.harness/releases/rel-1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marker.txt'), 'x\n');
  const gates = { 'harness-task': taskGates, 'harness-check': ['final-gate'], 'harness-selftest': ['final-gate'] };
  const facts = writeWorkflows(dir, gates, { 'harness-task': `${legacyWorkflow(taskGates)}\n  - id: implement\n    loop:\n      max_iterations: 2\n` });
  // As build writes them: the hashed settings file carries the setting that release.json repeats, and the hash covers it.
  // A legacy release is one an earlier build wrote: the Jev marker, no settings file, and no improvement or jev field in release.json.
  if (legacy) writeJson(path.join(dir, 'archon/harness/.shared/jev.json'), { enabled: true });
  else writeJson(path.join(dir, SETTINGS_FILE), { improvement, jev: false });
  const tools = { archon: { version: 'test', bin: { [platform]: exe } } };
  const lockFingerprint = writeLock(dir, tools);
  const content = releaseContent(dir);
  writeJson(path.join(dir, 'release.json'), {
    id: 'rel-1', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, ...(!legacy && { improvement, jev: false }),
    tools,
  });
  writeJson(path.join(p, '.harness/active.json'), { release: 'rel-1', content, lockFingerprint, builder, history: [] });
  // An installed release whose content no longer matches its hash: a run that names it cannot be verified against it.
  writeJson(path.join(p, '.harness/releases/rel-tampered/release.json'), { id: 'rel-tampered', content: 'not the content hash', gates: {}, jev: false });
  writeJson(path.join(p, '.harness/ledger.json'), { release: 'rel-1', files: ledgerFiles(dir), preexisting: {}, reused: {} });
  fs.mkdirSync(path.join(p, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/bin/task.mjs'), TASK_STUB);
  writeJson(path.join(p, '.harness/stub.json'), stub);
  return p;
}
const calls = (p) => (fs.existsSync(path.join(p, '.harness/calls.jsonl')) ? fs.readFileSync(path.join(p, '.harness/calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

// One copied node binary is the stand-in Archon; its --require shim prints the run detail HB_TEST_DETAIL names.
let fake;
function archon() {
  if (fake) return fake;
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-home-'));
  const tool = path.join(home, '.dev-harness/tools/archon/test', exe);
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  fs.copyFileSync(process.execPath, tool);
  const shim = path.join(home, 'shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs');
  const [sub] = process.argv.slice(2);
  if (require('path').basename(process.argv[1] ?? '') === 'project') { fs.writeSync(1, '{"projects":[]}'); process.exit(0); }
  fs.writeSync(1, sub === 'get' ? fs.readFileSync(process.env.HB_TEST_DETAIL, 'utf8') : JSON.stringify({ runs: [] }));
  process.exit(0);
}
if (process.env.HB_TEST_STOP_TASK) {
  // The filing call answers as a stopped process does: no exit status and no output. Every other call runs as it would.
  const cp = require('child_process');
  const real = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    return String(args?.[0]).endsWith('task.mjs') && args[1] === 'improvement'
      ? { pid: 0, output: [], status: null, signal: 'SIGTERM', stdout: '', stderr: '' } : real.call(this, command, args, options);
  };
  require('module').syncBuiltinESMExports();
}`);
  importHost(ROOT, BUILDER, { HB_HOME: home });
  fake = { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  return fake;
}

// A finished harness-task run as Archon reports it: implement took implementMs, final-gate is gate.
// seed adds three earlier 10-minute implement steps and one earlier run that saw the same slow step.
// The baseline every stage starts from: a repository whose one commit holds the ledger that names rel-1. It is made once
// per file and its .git copied into each project, which saves four git processes per stage.
// A legacy release's baseline ledger lists its Jev marker with the marker's hash, as the earlier install did.
const baseRepos = {};
function baselineRepo(legacy = false, improvement, builder = BUILDER, taskGates = ['final-gate']) {
  const key = JSON.stringify([legacy, improvement, builder, taskGates]);
  if (baseRepos[key]) return baseRepos[key];
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-base-'));
  const dir = project(root, improvement, {}, legacy, builder, taskGates);
  const files = ledgerFiles(path.join(dir, '.harness/releases/rel-1'));
  writeJson(path.join(dir, '.harness/ledger.json'), { release: 'rel-1', files, preexisting: {}, reused: {} });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-f', '.harness/ledger.json', '.harness/active.json');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'baseline', '--', '.harness/ledger.json', '.harness/active.json');
  baseRepos[key] = { git: path.join(dir, '.git'), commit: git(dir, 'rev-parse', 'HEAD') };
  return baseRepos[key];
}

// One node of Archon's run detail; outputPreview is what `hb run` shows and `run-record.json` keeps for it.
const node = (nodeId, state, durationMs, input, outputPreview = `${nodeId} done`) => ({ nodeId, state, durationMs, startedAt: '2026-11-05T10:00:00.000Z', outputPreview,
  execution: { node: { kind: 'agent' }, spend: { tokens: { source: 'provider', value: { input, output: 10 } } } } });

function stage({ improvement, stub = { improvement: { filed: true, task: 'DH-9' } }, implementMs = 40 * MIN, gate = 'completed', seed = true, projectSetting,
  release = 'rel-1', workflow = 'harness-task', legacy = false, builder = BUILDER, taskGates = ['final-gate'], extraNodes = [], status = 'completed', diagnostic = null,
  implementState = 'completed' } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-'));
  const p = project(root, improvement, stub, legacy, builder, taskGates);
  // The project is a repository whose baseline commit holds the ledger naming the release, as a run's baseline does.
  const base = baselineRepo(legacy, improvement, builder, taskGates);
  fs.cpSync(base.git, path.join(p, '.git'), { recursive: true });
  const baseline = base.commit;
  if (projectSetting) writeJson(path.join(p, 'harness.json'), { name: 'p', version: '1.0.0', improvement: projectSetting });
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt);
  installWorkflows(wt, path.join(p, '.harness/releases/rel-1'));
  const artifacts = path.join(root, 'artifacts/runs', RUN);
  fs.mkdirSync(artifacts, { recursive: true });
  const lockFingerprint = JSON.parse(fs.readFileSync(path.join(p, '.harness/active.json'), 'utf8')).lockFingerprint;
  writeJson(path.join(artifacts, 'provenance.json'), { run: RUN, workflow, task: 'DH-1', release, lockFingerprint, builder, baseline });
  if (diagnostic) writeJson(path.join(artifacts, 'implement-diagnostic.json'), diagnostic);
  const detail = path.join(root, 'detail.json');
  writeJson(detail, {
    status, workflow_name: workflow, user_message: 'Backlog task DH-1 v', working_path: wt, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`),
    started_at: '2026-11-05T10:00:00.000Z', completed_at: '2026-11-05T11:00:00.000Z', checkout_baseline: { commit: baseline },
    nodes: [node('implement', implementState, implementMs, 200_000), node('final-gate', gate, 1000, 0), ...extraNodes],
  });
  if (seed) {
    const rows = [0, 1, 2].map((i) => ({ run: `old-${i}`, workflow, node: 'implement', durationMs: 10 * MIN, inputTokens: 200_000, at: `2026-11-0${i + 1}T00:00:00.000Z` }));
    fs.writeFileSync(path.join(p, '.harness/steps.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    fs.writeFileSync(path.join(p, '.harness/friction.jsonl'), `${JSON.stringify({ kind: 'run', cause: `slow-step:${workflow}:implement`, evidence: 'old-2', at: '2026-11-03T00:00:00.000Z', detail: '40 min' })}\n`);
  }
  return { p, artifacts, detail };
}

// hb run --check of the staged run, as a separate process.
const checkRun = ({ p, detail }, extra = {}) => spawnSync(process.execPath, [HB, 'run', '--check', RUN, '--as', 'claude:tester', '--project', p], {
  cwd: p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: detail, HB_ACTOR: '', ...extra }, windowsHide: true,
});

test('a blocked run from the CLI keeps its blocked verdict and exit status when the task script exits 1, and the failure is printed', () => {
  const failing = checkRun(stage({ improvement: { retrospective: 'always', file_to: 'project' }, stub: { improvement: 'exit1' }, gate: 'failed' }));
  const fixture = stage({ improvement: { retrospective: 'always', file_to: 'project' }, gate: 'failed', taskGates: ['verify', 'final-gate'], extraNodes: [node('verify', 'failed', 1, 0)] });
  writeJson(path.join(fixture.artifacts, 'failure-source.json'), { step: 'verify', file: 'checks.json' });
  writeJson(path.join(fixture.artifacts, 'checks.json'), [{ name: 'test', exitCode: 1, log: '/saved/check.log', failureDetail: 'failing test: a late failure' }]);
  const working = checkRun(fixture, { CHANGED_CREDENTIAL: 'new environment' });
  assert.deepEqual(JSON.parse(working.stdout).failedChecks, ['check test failed (log: /saved/check.log): failing test: a late failure']);
  assert.equal(JSON.parse(failing.stdout).verdict, 'blocked', failing.stderr);
  assert.equal(failing.status, working.status, failing.stderr);
  assert.ok(failing.status !== 0);
  assert.match(failing.stderr, /retrospective: failed:/);
  assert.match(JSON.parse(working.stdout).retrospective.line, /^retrospective: /);
  assert.ok(!/retrospective: failed:/.test(working.stderr));
});

test('hb run --check writes retrospective.json and prints the summary field; a task script that exits 1 changes neither verdict nor exit code', () => {
  // The fixture is not a git checkout, so this passed task run's delivery is refused and both runs exit 1 alike; the claim
  // is that a failing retrospective leaves that exit code as it is.
  const { p, artifacts, detail } = stage({ improvement: { retrospective: 'always', file_to: 'project' }, stub: { improvement: 'exit1' } });
  const res = checkRun({ p, detail });
  const filed = checkRun(stage({ improvement: { retrospective: 'always', file_to: 'project' } }));
  assert.equal(filed.status, res.status, res.stderr);
  assert.match(JSON.parse(filed.stdout).retrospective.line, /^retrospective: 1 finding\(s\): slow-step:harness-task:implement; filed DH-9 for slow-step:harness-task:implement$/);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.verdict, 'passed');
  assert.match(summary.retrospective.line, /^retrospective: failed: slow-step:harness-task:implement: task improvement: task: refused by the stub/);
  assert.deepEqual(summary.retrospective.findings.map((f) => f.cause), ['slow-step:harness-task:implement']);
  assert.ok(res.stderr.includes(summary.retrospective.line));
  const saved = JSON.parse(fs.readFileSync(path.join(artifacts, 'retrospective.json'), 'utf8'));
  assert.equal(saved.line, summary.retrospective.line);
  // The retrospective called the task script as the host, with both runs as evidence.
  const args = calls(p).find((a) => a[0] === 'improvement');
  assert.equal(args[0], 'improvement');
  assert.equal(args[args.indexOf('--run') + 1], `old-2,${RUN}`);
  assert.equal(args[args.indexOf('--as') + 1], 'hb:retrospective');
});

test('a passed run exits 0 whether or not its task script exits 1, and the failure is printed (the exit-0 proof for AC 13)', () => {
  // A passed run of a workflow other than harness-task delivers no task branch, so the stand-in is the only thing that differs.
  const passed = (stub) => stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, stub });
  const failing = checkRun(passed({ improvement: 'exit1' }));
  const working = checkRun(passed({ improvement: { filed: true, task: 'DH-9' } }));
  assert.equal(JSON.parse(working.stdout).verdict, 'passed', working.stderr);
  assert.equal(JSON.parse(failing.stdout).verdict, 'passed', failing.stderr);
  assert.equal(working.status, 0, working.stderr);
  assert.equal(failing.status, 0, failing.stderr);
  assert.match(failing.stderr, /retrospective: failed: slow-step:harness-check:implement: task improvement: task: refused by the stub/);
});

test('upstream writes its draft from the check alone: upstream starts no task script, and both starts the one that files', () => {
  // The retrospective opens no connection itself; the task script's ledger write is the only step that can reach the network,
  // and it is started only for project or both. The stub logs every call, the run's own ledger writes included, so the filing
  // calls are those whose first argument is improvement.
  const filings = (p) => calls(p).filter((a) => a[0] === 'improvement');
  const up = stage({ improvement: { retrospective: 'always', file_to: 'upstream' } });
  const res = JSON.parse(checkRun(up).stdout);
  assert.deepEqual(res.retrospective.upstream.map((f) => path.basename(f)), ['slow-step-harness-task-implement.md']);
  assert.ok(fs.existsSync(path.join(up.p, '.harness/upstream/slow-step-harness-task-implement.md')));
  assert.deepEqual(filings(up.p), []);
  const both = stage({ improvement: { retrospective: 'always', file_to: 'both' } });
  assert.equal(JSON.parse(checkRun(both).stdout).retrospective.filed.length, 1);
  assert.ok(fs.existsSync(path.join(both.p, '.harness/upstream/slow-step-harness-task-implement.md')));
  assert.equal(filings(both.p).length, 1);
});

test('a stalled task script ends its filing through the production filer: the bound is passed, the record lock is free during the call, and the verdict stands', async () => {
  // The process seam answers as a stopped call does (no exit status), so the filer's own check ends the filing. No process is
  // started and no clock runs; the test reads the timeout the filer passed.
  const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' } });
  const seen = {};
  const filingExec = (cmd, args, opts) => {
    seen.timeout = opts.timeout;
    seen.task = args[1];
    try { execFileSync('git', ['rev-parse', '-q', '--verify', `refs/hb/record/${RUN}`], { cwd: s.p, stdio: 'ignore', windowsHide: true }); seen.lock = 'held'; } catch { seen.lock = 'free'; }
    return { ok: false, status: null, stdout: '', stderr: '' };
  };
  const restore = useArchon(s.detail);
  let out;
  try { out = await recheckRun(s.p, RUN, 'claude:tester', { filingExec }); } finally { restore(); }
  assert.equal(out.verdict, 'passed');
  assert.equal(seen.timeout, filingTimeout());
  assert.equal(seen.task, 'improvement', 'the seam saw the filing call, not a record call');
  assert.equal(seen.lock, 'free');
  assert.equal(out.retrospective.line, 'retrospective: failed: slow-step:harness-check:implement: task improvement: stopped before it finished');
});

test('a stopped task script ends the filing in the CLI too: the passed run keeps its verdict and exit status 0, and the stop is printed', () => {
  // The stand-in Archon's shim stops the filing call (no clock, no timer); the production filer and hb run's exit code do the rest.
  const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' } });
  const stalled = checkRun(s, { HB_TEST_STOP_TASK: '1' });
  const summary = JSON.parse(stalled.stdout);
  assert.equal(summary.verdict, 'passed', stalled.stderr);
  assert.equal(stalled.status, 0, stalled.stderr);
  assert.equal(summary.retrospective.line, 'retrospective: failed: slow-step:harness-check:implement: task improvement: stopped before it finished');
  assert.ok(stalled.stderr.includes(summary.retrospective.line));
  assert.deepEqual(calls(s.p).filter((a) => a[0] === 'improvement'), []); // the stop came from the filer's process result, not the stub
});

test('the filing bound is the Jev timeout plus five minutes, or HB_RETRO_TIMEOUT_MS when it is set', () => {
  assert.equal(filingTimeout({}), 120_000 + 5 * MIN);
  assert.equal(filingTimeout({ HB_JEV_TIMEOUT_MS: '600000' }), 600_000 + 5 * MIN);
  assert.equal(filingTimeout({ HB_RETRO_TIMEOUT_MS: '3000' }), 3000);
  assert.throws(() => filingTimeout({ HB_RETRO_TIMEOUT_MS: '0' }), /HB_RETRO_TIMEOUT_MS must be a positive whole number/);
});

// Points this process at the stand-in Archon, as hb run would have it; the returned function restores the environment.
function useArchon(detail) {
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, HB_TEST_DETAIL: process.env.HB_TEST_DETAIL };
  Object.assign(process.env, archon(), { HB_TEST_DETAIL: detail });
  return () => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  };
}

test('a blocked run keeps its verdict when the task script exits 1, and the failure is reported', async () => {
  const { p, detail } = stage({ improvement: { retrospective: 'always', file_to: 'project' }, stub: { improvement: 'exit1' }, gate: 'failed' });
  const restore = useArchon(detail);
  let out;
  try { out = await recheckRun(p, RUN, 'claude:tester'); } finally { restore(); }
  assert.equal(out.verdict, 'blocked');
  assert.match(out.retrospective.line, /^retrospective: failed: slow-step:harness-task:implement: task improvement: task: refused by the stub/);
});

// verifyRun against the stand-in Archon, in this process, then the retrospective with a recording task runner.
function verified(opts) {
  const { p, artifacts, detail } = stage({ seed: false, ...opts });
  const restore = useArchon(detail);
  try {
    const record = verifyRun(p, RUN, 'harness-task');
    underRecordLockSync(RUN, () => recordSteps(p, record)); // the real path writes the rows inside the lock, then calls afterRun
    return { p, artifacts, record, out: afterRun(p, { record, runTask: () => assert.fail('nothing is filed') }) };
  } finally { restore(); }
}

test('the release the run started on decides, not the project setting', () => {
  const off = verified({ improvement: { retrospective: 'off' }, projectSetting: { retrospective: 'always' } });
  assert.deepEqual(off.record.settings, { improvement: { retrospective: 'off', file_to: 'project', suggestions: 'keep' }, jev: false });
  assert.deepEqual(off.record.stepUsage.implement, { durationMs: 40 * MIN, inputTokens: 200_000, at: '2026-11-05T10:00:00.000Z' });
  assert.equal(off.out.line, 'retrospective: off');
  for (const f of ['steps.jsonl', 'friction.jsonl']) assert.ok(!fs.existsSync(path.join(off.p, '.harness', f)), f);
  assert.ok(!fs.existsSync(path.join(off.artifacts, 'retrospective.json')));
  const always = verified({ improvement: { retrospective: 'always' }, projectSetting: { retrospective: 'off' } });
  assert.match(always.out.line, /^retrospective: 0 finding\(s\)$/);
  assert.ok(fs.existsSync(path.join(always.p, '.harness/steps.jsonl')));
  assert.ok(fs.existsSync(path.join(always.artifacts, 'retrospective.json')));
  // A release without the setting uses blocked-only: steps are kept, a passing run gets no retrospective.json.
  const plain = verified({});
  assert.deepEqual(plain.record.settings.improvement, { retrospective: 'blocked-only', file_to: 'project', suggestions: 'keep' });
  assert.match(plain.out.line, /blocked-only/);
  assert.ok(fs.existsSync(path.join(plain.p, '.harness/steps.jsonl')));
  assert.ok(!fs.existsSync(path.join(plain.artifacts, 'retrospective.json')));
});

test('a run whose provenance names a release that is missing or does not match writes nothing, whatever the project setting', () => {
  // The baseline commit is valid, so each refusal below is the release check itself, not an unreadable baseline.
  const cases = [['rel-missing', 'is not installed in .harness/releases'], ['rel-tampered', 'does not match its content hash']];
  for (const [release, why] of cases) {
    const v = verified({ release, improvement: { retrospective: 'always' }, projectSetting: { retrospective: 'always' } });
    assert.equal(v.record.settings, null, release);
    assert.ok(v.record.problems.some((m) => m.includes(release)), release);
    assert.ok(v.record.problems.some((m) => m.includes(why)), `${release}: ${v.record.problems}`);
    assert.ok(!v.record.problems.some((m) => m.includes('baseline')), `${release}: ${v.record.problems}`);
    assert.equal(v.out.skipped, 'no-release', release);
    for (const f of ['steps.jsonl', 'friction.jsonl']) assert.ok(!fs.existsSync(path.join(v.p, '.harness', f)), `${release} ${f}`);
    assert.ok(!fs.existsSync(path.join(v.artifacts, 'retrospective.json')), release);
  }
});

// The stale history is built once per file and copied for each test; each copy points its origin at its own remote.
let staleRoot = null;
// Origin's task branch holds rel-old while main and the project hold rel-1, the active release.
function staleTemplate() {
  if (staleRoot) return staleRoot;
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-stale-base-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'clone', '-q', remote, path.join(root, 'p'));
  const p = project(root, { retrospective: 'blocked-only', file_to: 'project' }, {
    show: { id: 'DH-1', version: 'f'.repeat(64), meta: { title: 'Stub', integration: '' }, sections: {},
      derived: { version: 'f'.repeat(64), claim: { actor: { id: 'claude:tester' } }, batchBaseline: null, gates: [{ into: 'IMPLEMENTING', ok: true }] } },
    improvement: { filed: true, task: 'DH-9' },
  });
  // Each git process costs about a second on a busy Windows machine, so the history is made in as few as possible.
  const commit = (release) => {
    writeJson(path.join(p, '.harness/ledger.json'), { release, files: {}, preexisting: {}, reused: {} });
    git(p, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', 'commit', '-q', '-m', release, '--', '.harness/ledger.json');
  };
  git(p, 'add', '.harness/ledger.json');
  commit('rel-old');
  git(p, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:refs/heads/hb/task/DH-1');
  commit('rel-1');
  git(p, 'push', '-q', 'origin', 'HEAD:main');
  staleRoot = root;
  return root;
}

// A project for one test: a copy of the stale history, with its origin pointed at the copy's own remote.
function staleProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-stale-'));
  fs.cpSync(staleTemplate(), root, { recursive: true });
  const p = path.join(root, 'p');
  git(p, 'remote', 'set-url', 'origin', path.join(root, 'remote.git'));
  return p;
}

const thrown = async (fn) => { try { await fn(); } catch (e) { return e; } assert.fail('expected a refusal'); };

test('preflight refusals carry their code and runWorkflow records them, rethrowing the same message', async () => {
  const p = staleProject();
  const opts = { task: 'DH-1', actor: 'claude:tester' };
  assert.equal((await thrown(() => preflightRun(p, 'harness-task', '', { task: 'DH-1' }))).refusal, 'actor-missing');
  assert.equal((await thrown(() => preflightRun(p, 'harness-groom', 'x'.repeat(24001), {}))).refusal, 'message-too-long');
  // One earlier stale-branch refusal is on record, so this one is the second and files an idea.
  const earlier = { kind: 'refusal', cause: 'refusal:stale-task-branch', evidence: 'DH-1@2026-11-05T09:00:00.000Z', at: '2026-11-05T09:00:00.000Z', detail: 'earlier' };
  fs.writeFileSync(path.join(p, '.harness/friction.jsonl'), `${JSON.stringify(earlier)}\n`);
  // runWorkflow rethrows the preflight error itself: today's message, tagged with its code.
  const stale = await thrown(() => runWorkflow(p, 'harness-task', '', opts));
  assert.equal(stale.refusal, 'stale-task-branch');
  assert.match(stale.message, /^origin's hb\/task\/DH-1 holds harness rel-old, but this project's active harness is rel-1; the run's provenance check would fail\.\n/);
  const events = fs.readFileSync(path.join(p, '.harness/friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => [e.kind, e.cause]), [['refusal', 'refusal:stale-task-branch'], ['refusal', 'refusal:stale-task-branch'], ['filed', 'refusal:stale-task-branch']]);
  assert.equal(events[1].detail, stale.message.split('\n')[0]);
  const filed = calls(p).filter((a) => a[0] === 'improvement');
  assert.equal(filed.length, 1);
  assert.equal(filed[0][filed[0].indexOf('--cause') + 1], 'refusal:stale-task-branch');
  // An unclaimed task is refused and recorded as claim-missing.
  writeJson(path.join(p, '.harness/stub.json'), { show: { id: 'DH-1', version: 'f'.repeat(64), derived: { version: 'f'.repeat(64), claim: null } }, improvement: { filed: true, task: 'DH-9' } });
  assert.equal((await thrown(() => runWorkflow(p, 'harness-task', '', opts))).refusal, 'claim-missing');
  assert.ok(fs.readFileSync(path.join(p, '.harness/friction.jsonl'), 'utf8').includes('refusal:claim-missing'));
});

test('a run whose active release has no release.json throws the read error untagged and records nothing', async () => {
  const p = staleProject();
  fs.rmSync(path.join(p, '.harness/releases/rel-1/release.json'));
  const err = await thrown(() => runWorkflow(p, 'harness-groom', 'x', {}));
  assert.equal(err.refusal, undefined);
  assert.match(err.message, /^ENOENT: .*release.json/);
  assert.ok(!fs.existsSync(path.join(p, '.harness/friction.jsonl')));
});

test('checkTaskBranch tags only its release-mismatch refusal: a project with no active harness throws untagged', () => {
  // No active release: the first check throws before any git call, so the refusal carries no code.
  const p = fs.mkdtempSync(path.join(TEST_TMP, 'untagged-'));
  let err = null;
  try { checkTaskBranch(p, 'DH-1'); } catch (e) { err = e; }
  assert.equal(err?.message, 'no active harness in this project');
  assert.equal(err.refusal, undefined);
});

test('a refused detached start is recorded as a refusal and starts no run', async () => {
  const p = staleProject();
  const err = await thrown(() => launchDetached(p, 'harness-task', '', { task: 'DH-1' }));
  assert.equal(err.refusal, 'actor-missing');
  assert.equal(err.message, `name who runs this with --as <host>:<name> (or set HB_ACTOR); a --task run records its receipts as that actor\n${BRIEF_POINTER}`);
  const events = fs.readFileSync(path.join(p, '.harness/friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => [e.kind, e.cause]), [['refusal', 'refusal:actor-missing']]);
  assert.deepEqual(calls(p), []);
  assert.deepEqual(fs.readdirSync(path.join(p, '.harness')).filter((f) => f.startsWith('last-run-')), []);
});

test('hb run --wait prints the retrospective line, matching the summary field, after the run is checked', () => {
  const s = stage({ improvement: { retrospective: 'always', file_to: 'project' }, gate: 'skipped', taskGates: ['verify', 'final-gate'], extraNodes: [node('verify', 'failed', 1, 0)] });
  writeJson(path.join(s.artifacts, 'failure-source.json'), { step: 'verify', file: 'checks.json' });
  writeJson(path.join(s.artifacts, 'checks.json'), [{ name: 'test', exitCode: 1, log: '/saved/check.log', failureDetail: 'failing test: a late failure' }]);
  const res = spawnSync(process.execPath, [HB, 'run', '--wait', RUN, '--as', 'claude:tester', '--project', s.p], {
    cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' }, windowsHide: true,
  });
  const summary = JSON.parse(res.stdout);
  assert.match(summary.retrospective.line, /^retrospective: 1 finding\(s\): slow-step:harness-task:implement; filed DH-9/);
  assert.deepEqual(summary.failedChecks, ['check test failed (log: /saved/check.log): failing test: a late failure']);
  // Waiting may print other lines first, so the check is for a line of its own that matches the summary.
  const lines = res.stderr.split('\n').filter((l) => l.startsWith('retrospective:'));
  assert.deepEqual(lines, [summary.retrospective.line], res.stderr);
});

// The nodes of one run's step rows, sorted, so a duplicate row shows as a repeated node.
const runRows = (p) => (fs.existsSync(path.join(p, '.harness/steps.jsonl')) ? fs.readFileSync(path.join(p, '.harness/steps.jsonl'), 'utf8').trim().split('\n')
  .map((l) => JSON.parse(l)).filter((r) => r.run === RUN).map((r) => r.node).sort() : []);

test('the real check path writes step rows only under the record lock: a row written outside it is refused, and checks in turn add each row once', async () => {
  const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, seed: false });
  const restore = useArchon(s.detail);
  const outs = [];
  try {
    const record = verifyRun(s.p, RUN, 'harness-check');
    // The one writer refuses a row outside the lock, so nothing can be written there.
    assert.throws(() => recordSteps(s.p, record), /steps are written only under the record lock/);
    assert.deepEqual(runRows(s.p), []);
    // The rows start absent. The real check path writes them inside the lock; a second check finds them and adds nothing.
    outs.push(await recheckRun(s.p, RUN, 'claude:tester'));
    assert.deepEqual(runRows(s.p), ['final-gate', 'implement']);
    outs.push(await recheckRun(s.p, RUN, 'claude:tester'));
  } finally { restore(); }
  assert.deepEqual(outs.map((o) => o.verdict), ['passed', 'passed']);
  // A row refused outside the lock would surface here as the retrospective failure, so none may be reported.
  for (const o of outs) assert.ok(!o.retrospective.line.startsWith('retrospective: failed:'), o.retrospective.line);
  assert.deepEqual(runRows(s.p), ['final-gate', 'implement']);
});

test('a step row that cannot be written is reported as the retrospective failure; the run keeps its verdict and exit status', () => {
  const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, seed: false });
  // steps.jsonl is a folder, so reading it fails: the write can neither be read back nor appended.
  fs.mkdirSync(path.join(s.p, '.harness/steps.jsonl'));
  const res = checkRun(s);
  assert.equal(res.status, 0, res.stderr);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.verdict, 'passed');
  assert.match(summary.retrospective.line, /^retrospective: failed: /);
  assert.ok(res.stderr.includes(summary.retrospective.line));
});

test('a run whose starting release cannot be read writes no step rows, through a check as well', async () => {
  for (const release of ['rel-missing', 'rel-tampered']) {
    const s = stage({ workflow: 'harness-check', release, improvement: { retrospective: 'always', file_to: 'project' }, seed: false });
    const restore = useArchon(s.detail);
    let out;
    try { out = await recheckRun(s.p, RUN, 'claude:tester'); } finally { restore(); }
    assert.equal(out.retrospective.skipped, 'no-release', release);
    assert.deepEqual(runRows(s.p), [], release);
    assert.ok(!fs.existsSync(path.join(s.artifacts, 'retrospective.json')), release);
  }
});

// Starts one hb run --check of the staged run as its own process. HB_RETRO_HOLD is removed unless the env names it.
function startCheck(s, env = {}, hb = HB) {
  const vars = { ...process.env, ...archon(), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' };
  delete vars.HB_RETRO_HOLD;
  const child = spawn(process.execPath, [hb, 'run', '--check', RUN, '--as', 'claude:tester', '--project', s.p], {
    cwd: s.p, env: { ...vars, ...env }, stdio: [env.HB_RETRO_HOLD ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  child.stdin?.on('error', () => {});
  const run = { child, stdout: '', stderr: '', done: false, status: null, events: new EventEmitter() };
  child.stdout.on('data', (d) => { run.stdout += d; });
  child.stderr.on('data', (d) => { run.stderr += d; run.events.emit('change'); });
  run.exited = new Promise((resolve) => child.on('close', (code) => { run.done = true; run.status = code; run.events.emit('change'); resolve(); }));
  return run;
}

// Resolves once the process's stderr matches re; rejects if the process ends first. Each wait is driven by an event.
function stderrMatches(run, re) {
  return new Promise((resolve, reject) => {
    const look = () => {
      if (re.test(run.stderr)) { run.events.off('change', look); resolve(); } else if (run.done) {
        run.events.off('change', look);
        reject(new Error(`exited with ${run.status} before ${re}: ${run.stderr}`));
      }
    };
    run.events.on('change', look);
    look();
  });
}

const holdsRecordLock = (p) => { try { git(p, 'rev-parse', '-q', '--verify', `refs/hb/record/${RUN}`); return true; } catch { return false; } };

// The same code with withRecordLock returning at once. Built once per file; the signature must match, so a changed
// signature fails here instead of silently testing the real lock.
let unlocked = null;
function unlockedHb() {
  if (unlocked) return unlocked;
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-unlocked-'));
  const repo = path.resolve(import.meta.dirname, '..');
  for (const d of ['bin', 'src', 'components', 'profiles', 'model-sets']) fs.cpSync(path.join(repo, d), path.join(root, d), { recursive: true });
  for (const f of ['package.json', 'harness.json']) fs.copyFileSync(path.join(repo, f), path.join(root, f));
  const file = path.join(root, 'src/archon.mjs');
  const src = fs.readFileSync(file, 'utf8');
  const head = 'export async function withRecordLock(project, runId, fn, { waitMs = 60000, pollMs = 250, say = (m) => console.error(m) } = {}) {\n';
  assert.ok(src.includes(head), 'withRecordLock has the signature this copy expects');
  fs.writeFileSync(file, src.replace(head, `${head}  return underRecordLock(runId, fn);\n`));
  const files = walk(root).filter((f) => /^(bin|src|components\/backlog\/lib)\/|^package\.json$/.test(f));
  const builder = { hostFingerprint: treeHash(root, files) };
  importHost(root, builder, { HB_HOME: archon().HB_HOME });
  unlocked = { hb: path.join(root, 'bin/hb.mjs'), builder };
  return unlocked;
}

// Check A is held at the seam while it holds the record lock; check B starts and must wait for that lock. Then A is released.
async function raceChecks(s, hb) {
  const a = startCheck(s, { HB_RETRO_HOLD: 'steps' }, hb);
  let b = null;
  try {
    await stderrMatches(a, /hold: steps/);
    b = startCheck(s, {}, hb);
    await stderrMatches(b, /waiting for the record lock of run/);
    assert.ok(holdsRecordLock(s.p), 'the first check holds the record lock at the seam');
    assert.deepEqual(runRows(s.p), [], 'the second check has written no rows while the first holds the lock');
  } finally {
    a.child.stdin.end('\n');
    await Promise.all([a, b].filter(Boolean).map((r) => r.exited));
  }
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  for (const r of [a, b]) {
    assert.equal(JSON.parse(r.stdout).verdict, 'passed', r.stderr);
    assert.ok(!/retrospective: failed:/.test(r.stderr), r.stderr);
  }
  assert.deepEqual(runRows(s.p), ['final-gate', 'implement']);
}

test('two real checks of one run share the record lock: the second waits while the first writes its rows, and each row is written once', async () => {
  await raceChecks(stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, seed: false }), HB);
});

test('the same two checks without the record lock race: the second writes while the first holds, so the lock is what the test above relies on', async () => {
  const unlocked = unlockedHb();
  await assert.rejects(raceChecks(stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, seed: false, builder: unlocked.builder }), unlocked.hb),
    /before \/waiting for the record lock of run\//);
});

test('a release built before the settings file is judged by its Jev marker: its verified run files through Jev', () => {
  const s = stage({ seed: false, legacy: true, gate: 'failed' });
  fs.writeFileSync(path.join(s.p, '.harness/friction.jsonl'), `${JSON.stringify({ kind: 'run', cause: 'final-gate-failed', evidence: 'old-1', at: '2026-11-03T00:00:00.000Z', detail: 'older' })}\n`);
  const restore = useArchon(s.detail);
  let record;
  try { record = verifyRun(s.p, RUN, 'harness-task'); } finally { restore(); }
  assert.deepEqual(record.settings, { improvement: { retrospective: 'blocked-only', file_to: 'project', suggestions: 'keep' }, jev: true }, record.problems.join('; '));
  record.provenance = { ...record.provenance, task: 'Backlog task DH-7 version' };
  const calls = [];
  const out = afterRun(s.p, { record, runTask: (args) => { calls.push(args); return { filed: true, task: 'DH-9' }; } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][calls[0].indexOf('--source-task') + 1], 'DH-7');
  assert.match(calls[0][calls[0].indexOf('--run') + 1], /old-1/);
  assert.ok(calls[0].includes('--judge'), calls[0].join(' '));
  assert.match(out.line, /filed DH-9 for final-gate-failed/);
});


test('task-less checks and waits record the run without looking up a task', () => {
  const s = stage({ workflow: 'harness-selftest', improvement: { retrospective: 'off' }, seed: false });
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
    ['harness-groom', 'DH-999 ambiguous text', true],
    ['harness-groom', 'free text DH-999', false],
    ['harness-task', 'Backlog task DH-999 version', true],
    ['harness-task', 'free text DH-999', false],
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


// A harness-task run stopped on a coordinator item: implement stopped, the unrolled review-cycle node printed its limit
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
  try { record = verifyRun(p, RUN, 'harness-task'); } finally { restore(); }
  assert.deepEqual(record.problems, ['gate verify is skipped', 'gate final-gate is failed', `review not started: ${COORDINATOR_STOP}`]);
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
  try { record = verifyRun(p, RUN, 'harness-task'); } finally { restore(); }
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
  const result = { ok: false, blocked: false, message: 'run: finish work', count: 1, checks: 'not-run' };
  const s = stage({
    improvement: { retrospective: 'off' }, taskGates: ['verify', 'final-gate'], gate: 'failed', status: 'failed', seed: false,
    implementState: 'failed', diagnostic: result,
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
    assert.ok(summary.problems.includes('implement did not finish in 2 tries; nothing blocks it; continue: hb run harness-task --task DH-1 --as claude:tester'), summary.problems.join('; '));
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
      assert.ok(!verifyRun(s.p, RUN, 'harness-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    }
    write(rows);
    // A successful implement node cannot have ended in an unfinished report, so its shape is never unblocked exhaustion.
    const passedImplement = JSON.parse(fs.readFileSync(s.detail));
    passedImplement.nodes.find((n) => n.nodeId === 'implement').state = 'completed';
    fs.writeFileSync(s.detail, JSON.stringify(passedImplement));
    assert.ok(!verifyRun(s.p, RUN, 'harness-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    passedImplement.nodes.find((n) => n.nodeId === 'implement').state = 'failed';
    fs.writeFileSync(s.detail, JSON.stringify(passedImplement));
    const wrongEvaluation = history.map((e, i) => i === 2 ? { ...e, stderr_tail: 'GATE FAILED: a different evaluation' } : e);
    fs.writeFileSync(transcript, wrongEvaluation.map(JSON.stringify).join('\n') + '\n');
    assert.ok(!verifyRun(s.p, RUN, 'harness-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    fs.writeFileSync(transcript, history.slice(0, 3).map(JSON.stringify).join('\n') + '\n');
    assert.ok(!verifyRun(s.p, RUN, 'harness-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    fs.writeFileSync(transcript, history.map(JSON.stringify).join('\n') + '\n');
    fs.appendFileSync(sequence, '{');
    assert.ok(!verifyRun(s.p, RUN, 'harness-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    write(rows);
    writeJson(path.join(s.artifacts, 'checks.json'), [{ exitCode: 1 }]);
    assert.ok(!verifyRun(s.p, RUN, 'harness-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    fs.rmSync(path.join(s.artifacts, 'checks.json'));
    writeJson(path.join(s.artifacts, 'implement-diagnostic.json'), { ...result, blocked: true });
    assert.ok(!verifyRun(s.p, RUN, 'harness-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
    writeJson(path.join(s.artifacts, 'implement-diagnostic.json'), result);
    const detail = JSON.parse(fs.readFileSync(s.detail));
    detail.nodes.push(node('other', 'failed', 0, 0));
    fs.writeFileSync(s.detail, JSON.stringify(detail));
    assert.ok(!verifyRun(s.p, RUN, 'harness-task', { actor: 'claude:tester' }).problems.some((x) => x.includes('nothing blocks it')));
  } finally { restore(); }
});
