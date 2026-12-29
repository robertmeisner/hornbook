// Shared by the run-retrospective test files: a project with an installed release, the stand-in Archon and task script,
// a staged finished run, and hb run --check of it.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { SETTINGS_FILE } from '../src/project.mjs';
import { writeJson } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

export const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
export const ROOT = path.resolve(import.meta.dirname, '..');
export const BUILDER = builderIdentity();
export const RUN = '0a1b2c3d-0000-4000-8000-000000000001';
export const MIN = 60_000;
export const platform = `${process.platform}-${process.arch}`;
export const exe = path.basename(process.execPath);
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
export const commitAs = (cwd, message, file) => git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', 'commit', '-q', '-m', message, '--', file);

// The stand-in task script: logs each call and answers improvement from .harness/stub.json; exit 1 when it says so.
export const TASK_STUB = `import fs from 'node:fs';
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
fs.appendFileSync(new URL('../calls.jsonl', import.meta.url), JSON.stringify(process.argv.slice(2)) + '\\n');
const answer = stub[process.argv[2]] ?? (process.argv[2] === 'history' ? { ledger: 'fixture', history: [] } : undefined);
if (answer === 'missing-DH-999' && process.argv[3] === 'DH-999') { process.stderr.write('task: no task DH-999\\n'); process.exit(1); }
if (answer === 'exit1') { process.stderr.write('task: refused by the stub\\n'); process.exit(1); }
process.stdout.write(JSON.stringify(answer ?? {}));
`;

// A project with an installed release whose content hash matches its folder, and the stand-in task script.
export function project(root, improvement, stub, legacy = false, builder = BUILDER, taskGates = ['final-gate']) {
  const p = path.join(root, 'p');
  const dir = path.join(p, '.harness/releases/rel-1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marker.txt'), 'x\n');
  const gates = { 'hornbook-task': taskGates, 'harness-check': ['final-gate'], 'hornbook-groom': ['baseline-check', 'final-gate'], 'hornbook-selftest': ['final-gate'], 'hornbook-tryout': ['final-gate'] };
  const facts = writeWorkflows(dir, gates, { 'hornbook-task': `${legacyWorkflow(taskGates)}\n  - id: implement\n    loop:\n      max_iterations: 2\n` });
  // As build writes them: the hashed settings file carries the setting that release.json repeats, and the hash covers it.
  // A legacy release is one an earlier build wrote: the Jev marker, no settings file, and no improvement or jev field in release.json.
  if (legacy) writeJson(path.join(dir, 'archon/hornbook/.shared/jev.json'), { enabled: true });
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
export const calls = (p) => (fs.existsSync(path.join(p, '.harness/calls.jsonl')) ? fs.readFileSync(path.join(p, '.harness/calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

// One linked node binary is the stand-in Archon; its --require shim prints the run detail HB_TEST_DETAIL names.
let fake;
export function archon() {
  if (fake) return fake;
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-home-'));
  const tool = path.join(home, '.dev-harness/tools/archon/test', exe);
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  placeStandIn(tool);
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

// A finished hornbook-task run as Archon reports it: implement took implementMs, final-gate is gate.
// seed adds three earlier 10-minute implement steps and one earlier run that saw the same slow step.
// The baseline every stage starts from: a repository whose one commit holds the ledger that names rel-1. It is made once
// per file and its .git copied into each project, which saves four git processes per stage.
// A legacy release's baseline ledger lists its Jev marker with the marker's hash, as the earlier install did.
const baseRepos = {};
export function baselineRepo(legacy = false, improvement, builder = BUILDER, taskGates = ['final-gate']) {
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
export const node = (nodeId, state, durationMs, input, outputPreview = `${nodeId} done`) => ({ nodeId, state, durationMs, startedAt: '2026-11-05T10:00:00.000Z', outputPreview,
  execution: { node: { kind: 'agent' }, spend: { tokens: { source: 'provider', value: { input, output: 10 } } } } });

export function stage({ improvement, stub = { improvement: { filed: true, task: 'DH-9' } }, implementMs = 40 * MIN, gate = 'completed', seed = true, projectSetting,
  release = 'rel-1', workflow = 'hornbook-task', legacy = false, builder = BUILDER, taskGates = ['final-gate'], extraNodes = [], status = 'completed', diagnostic = null,
  implementState = 'completed', task = 'DH-1' } = {}) {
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
  writeJson(path.join(artifacts, 'provenance.json'), { run: RUN, workflow, task, release, lockFingerprint, builder, baseline });
  if (diagnostic) writeJson(path.join(artifacts, 'implement-diagnostic.json'), diagnostic);
  const detail = path.join(root, 'detail.json');
  writeJson(detail, {
    status, workflow_name: workflow, user_message: `Backlog task ${task} v`, working_path: wt, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`),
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
export const checkRun = ({ p, detail }, extra = {}) => spawnSync(process.execPath, [HB, 'run', '--check', RUN, '--as', 'claude:tester', '--project', p], {
  cwd: p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: detail, HB_ACTOR: '', ...extra }, windowsHide: true,
});

// Points this process at the stand-in Archon, as hb run would have it; the returned function restores the environment.
export function useArchon(detail) {
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, HB_TEST_DETAIL: process.env.HB_TEST_DETAIL };
  Object.assign(process.env, archon(), { HB_TEST_DETAIL: detail });
  return () => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  };
}
