// DH-1057: hb bench runs one limited public-benchmark comparison and writes its report. The fixtures stand in for
// claude, python3, docker and the harness (--hb) through PATH, so this file needs no Archon, no model and no Docker.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { before } from 'node:test';
import { DEAD_PID } from './dead-pid.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { BENCH_CHECK, releaseSteps } from '../src/bench.mjs';
import { comparePairs, selectTasks } from '../benchmarks/heavy/analysis.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin/hb.mjs');
const TMP = fs.mkdtempSync(path.join(TEST_TMP, 'bench-'));
const DELIM = path.delimiter;
const NODE_DIR = path.dirname(process.execPath);
// The smallest PATH bench's pre-model checks need: a node for the fixtures and which itself, and nothing that could
// supply a real claude, python3 or docker first.
const BASE_PATH = process.platform === 'win32' ? `${NODE_DIR}${DELIM}${process.env.SystemRoot}\\System32` : `${NODE_DIR}${DELIM}/usr/bin${DELIM}/bin`;

// One upstream repository with two commits; an instance's base commit is one of them.
const upstream = path.join(TMP, 'upstream');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
fs.mkdirSync(upstream, { recursive: true });
git(upstream, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(upstream, 'calc.py'), 'def add(a, b):\n    return a + b\n');
git(upstream, 'add', '-A');
git(upstream, 'commit', '-qm', 'base one');
const FIRST = git(upstream, 'rev-parse', 'HEAD');
fs.writeFileSync(path.join(upstream, 'calc.py'), 'def add(a, b):\n    return a + b\n\n\ndef sub(a, b):\n    return a - b\n');
git(upstream, 'add', '-A');
git(upstream, 'commit', '-qm', 'base two');
const SECOND = git(upstream, 'rev-parse', 'HEAD');

// Six instances, in an order the command must not keep: sorted, they begin alpha-fail ... gamma-unresolved and leave
// zeta-extra out of a five-instance sample. alpha-fail's harness arm fails; delta-broken's harness patch does not apply;
// gamma-unresolved's direct patch is unresolved.
const ORDER = ['zeta-extra', 'delta-broken', 'alpha-fail', 'epsilon-ok', 'gamma-unresolved', 'beta-ok'];
const SORTED = [...ORDER].sort();
const SAMPLE = SORTED.slice(0, 5);
const BASE = Object.fromEntries(ORDER.map((id, i) => [id, i % 2 ? FIRST : SECOND]));
const DATASET = path.join(TMP, 'dataset.json');
writeJson(DATASET, ORDER.map((id) => ({ instance_id: id, repo: upstream, base_commit: BASE[id], problem_statement: `Make the fixture change for ${id}.` })));

// The fixture programs all read the call log bench hands through the environment.
const LOG_LINE = "if (process.env.HB_BENCH_FIXTURE_LOG) require('node:fs').appendFileSync(process.env.HB_BENCH_FIXTURE_LOG, JSON.stringify({ prog: TOOL, cwd: process.cwd(), argv: process.argv.slice(2), archonHome: process.env.ARCHON_HOME ?? null, baseUrl: process.env.ANTHROPIC_BASE_URL ?? null, authToken: Boolean(process.env.ANTHROPIC_AUTH_TOKEN) }) + '\\n');";
const script = (tool, body) => `#!/usr/bin/env node\n'use strict';\nconst fs = require('node:fs');\nconst os = require('node:os');\nconst path = require('node:path');\nconst { createHash } = require('node:crypto');\nconst { execFileSync } = require('node:child_process');\nconst TOOL = ${JSON.stringify(tool)};\n${LOG_LINE}\n${body}\n`;
const makeBin = (name, files) => {
  const dir = path.join(TMP, `bin-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, file), script(file, body));
    fs.chmodSync(path.join(dir, file), 0o755);
  }
  return dir;
};

const CLAUDE = `
const argv = process.argv.slice(2);
const argOf = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const prompt = argv[argv.length - 1] ?? '';
const id = /Instance: (\\S+)/.exec(prompt)?.[1] ?? 'unknown';
// A headless session cannot answer a permission prompt: without acceptEdits its edit is denied and nothing changes, as
// the real CLI did on the acceptance run where the direct arm produced no patch.
if (argOf('--permission-mode') === 'acceptEdits') fs.writeFileSync(path.join(process.cwd(), 'bench_change.py'), id.includes('unresolved') ? 'UNRESOLVED = True\\n' : 'FIXED = True\\n');
const session = '11111111-1111-4111-8111-111111111111';
const events = [
  { type: 'system', session_id: session },
  { type: 'assistant', session_id: session, message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' } }] } },
  { type: 'assistant', session_id: session, message: { content: [{ type: 'tool_use', id: 'tool-2', name: 'Write', input: { file_path: 'bench_change.py' } }] } },
  { type: 'result', session_id: session, total_cost_usd: 0.25, usage: { input_tokens: 1200, output_tokens: 300 }, num_turns: 2 },
];
process.stdout.write(events.map((event) => JSON.stringify(event)).join('\\n') + '\\n');
`;
const PYTHON = `
const argv = process.argv.slice(2);
if (argv[0] === '-c') {
  if (argv[1] === 'import swebench' && process.env.HB_BENCH_FIXTURE_OVERLAP) {
    const { spawnSync } = require('node:child_process');
    const { args, log, receipt } = JSON.parse(process.env.HB_BENCH_FIXTURE_OVERLAP);
    const { status, stderr } = spawnSync(process.execPath, args, {
      env: { ...process.env, HB_BENCH_FIXTURE_OVERLAP: '', HB_BENCH_FIXTURE_LOG: log },
      encoding: 'utf8', windowsHide: true,
    });
    fs.writeFileSync(receipt, JSON.stringify({ status, stderr }));
  }
  if (/load_dataset/.test(argv[1] ?? '')) {
    const file = process.env.HB_BENCH_FIXTURE_DATASET;
    if (!file) { process.stderr.write('no fixture dataset\\n'); process.exit(1); }
    process.stdout.write(fs.readFileSync(file, 'utf8'));
  }
  process.exit(0);
}
if (argv[0] === '-m' && argv[1] === 'swebench.harness.run_evaluation') {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const predictions = fs.readFileSync(opt('--predictions_path'), 'utf8').split('\\n').filter(Boolean).map((line) => JSON.parse(line));
  const resolved = [], unresolved = [], errorIds = [], empty = [], infra = [];
  for (const prediction of predictions) {
    const { instance_id: id, model_name_or_path: model } = prediction;
    if (process.env.HB_BENCH_FIXTURE_FAIL_GRADE === model) process.exit(1);
    if (process.env.HB_BENCH_FIXTURE_INFRA_GRADE === model) {
      errorIds.push(id);
      infra.push(id);
      continue;
    }
    const report = path.join(process.cwd(), 'logs', 'run_evaluation', opt('--run_id'), model, id, 'report.json');
    const failure = id === 'gamma-unresolved' && model === 'hb-bench-direct' ? ['test_a', 'test_b'] : [];
    if (process.cwd() === path.dirname(opt('--predictions_path'))) {
      fs.mkdirSync(path.dirname(report), { recursive: true });
      fs.writeFileSync(report, JSON.stringify({ [id]: { tests_status: { PASS_TO_PASS: { failure } } } }));
    }
    const patch = String(prediction.model_patch ?? '');
    if (!patch.trim()) empty.push(prediction.instance_id);
    else if (patch.includes('FIXED')) resolved.push(prediction.instance_id);
    else if (patch.includes('BROKEN')) errorIds.push(prediction.instance_id);
    else unresolved.push(prediction.instance_id);
  }
  const dir = opt('--report_dir');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'hb-bench.' + opt('--run_id') + '.json'), JSON.stringify({ resolved_ids: resolved, unresolved_ids: unresolved, empty_patch_ids: empty, error_ids: errorIds, infra_failure_ids: infra }));
  process.stdout.write('grader done\\n');
  process.exit(0);
}
process.exit(0);
`;
const DOCKER = `process.exit(String(process.argv.slice(2)[0] ?? '') === 'info' ? 0 : 1);`;
const HB = `
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const cwd = process.cwd();
const stateFile = path.join(cwd, '.hornbook', 'fixture.json');
const state = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
const save = (value) => { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(value)); };
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const argv = process.argv.slice(2);
const cmd = argv[0];
if (cmd === '--version') {
  process.stdout.write('hb ' + (process.env.HB_BENCH_FIXTURE_HB_VERSION ?? '1.2.3') + ' revision ' + (process.env.HB_BENCH_FIXTURE_HB_REVISION ?? 'fixture') + '\\n');
  process.exit(0);
}
if (cmd === 'init') {
  if (process.env.HB_BENCH_FIXTURE_NOINIT) { process.stderr.write('fixture init refused\\n'); process.exit(1); }
  // Where hb init --local-remote puts its bare (src/edit.mjs): the harness store's remotes folder, keyed by this path,
  // so it outlives the throwaway project folder as the real one does.
  const bare = path.join(process.env.HB_HOME ?? os.homedir(), '.hornbook', 'remotes',
    path.basename(cwd) + '-' + createHash('sha256').update(path.resolve(cwd)).digest('hex').slice(0, 8) + '.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { encoding: 'utf8' });
  git('remote', 'add', 'origin', bare);
  git('push', '-q', '-u', 'origin', 'main');
  fs.writeFileSync(path.join(cwd, 'hornbook.json'), JSON.stringify({ name: 'fixture', version: '0.1.0', extends: 'hb:default', checks: {}, limits: { runUsd: 4, stepUsd: 2, dayUsd: 8 }, integration: { allow: [{ target: 'main', actors: ['claude:bench'] }] } }, null, 2));
  out({ manifest: 'created' }); process.exit(0);
}
if (cmd === 'apply') {
  // The state folder ignores everything it holds, as a project's own rules may; the release's files are therefore
  // invisible to git add -A, and the setup hb apply prints names them so bench can force them in.
  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'hornbook.json'), 'utf8'));
  const archon = manifest.archon ?? {};
  fs.mkdirSync(path.join(cwd, '.hornbook', 'bin', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.hornbook', 'bin', 'lib', 'acceptance.mjs'), 'export const acceptance = 1;\\n');
  fs.writeFileSync(path.join(cwd, '.hornbook', '.gitignore'), '*\\n');
  // The release the throwaway build makes from workflow-models.yaml: every AI step on the chosen model.
  let models;
  try {
    const line = fs.readFileSync(path.join(cwd, 'workflow-models.yaml'), 'utf8').split('\\n').find((l) => l.trim() && !l.trim().startsWith('#'));
    const pick = /^default: +([^/]+)\\/(\\S+)(?: +(\\S+))?$/.exec(line ?? '');
    if (pick) models = {
      'hornbook-groom': { draft: { provider: pick[1], model: pick[2], effort: pick[3] ?? archon.effort } },
      'hornbook-task': { implement: { provider: pick[1], model: pick[2], effort: archon.effort } },
    };
  } catch { /* no mapping */ }
  const rel = path.join('.hornbook', 'releases', 'fixture-1');
  fs.mkdirSync(path.join(cwd, rel), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel, 'release.json'), JSON.stringify({ id: 'fixture-1', archon: { ...archon, ...(models && { models }) } }));
  fs.writeFileSync(path.join(cwd, '.hornbook', 'active.json'), JSON.stringify({ release: 'fixture-1', history: [] }));
  out({ applied: true, setup: { ignored: ['.hornbook/bin/lib/acceptance.mjs'], release: rel } });
  process.exit(0);
}
if (cmd === 'task') {
  const sub = argv[1];
  if (sub === 'new') {
    // The real script refuses an agent that makes an agent the owner without a person's words (ownerWrite).
    const as = opt('--as'), owner = opt('--owner');
    if (as && owner && /^[a-z][a-z0-9-]*:\\S+$/.test(owner) && !/^(human|pool):/.test(owner) && as === owner && !String(opt('--channel') ?? '').trim()) {
      process.stderr.write(as + ' may not make ' + owner + ' the owner of <the new task> without --channel\\n');
      process.exit(1);
    }
    const value = state();
    value.next = (value.next ?? 0) + 1;
    const id = 'BX-' + value.next;
    const title = argv[2] ?? '';
    const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task';
    const rel = 'tasks/' + id.toLowerCase() + ' - ' + slug + '.md';
    fs.mkdirSync(path.join(cwd, 'backlog', 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'backlog', rel), ['---', 'id: ' + id, "title: '" + String(title).replace(/'/g, "''") + "'", 'status: IDEA', '---', '', '## Description', '', '<!-- SECTION:DESCRIPTION:BEGIN -->', '', '<!-- SECTION:DESCRIPTION:END -->', ''].join('\\n'));
    (value.tasks ??= {})[id] = { file: rel, title };
    save(value);
    out({ id, ledger: 'fixture' }); process.exit(0);
  }
  if (sub === 'show') {
    const task = state().tasks?.[argv[2]];
    if (!task) { process.stderr.write('no task ' + argv[2] + '\\n'); process.exit(1); }
    out({ id: argv[2], file: task.file, title: task.title }); process.exit(0);
  }
  out({ ok: true }); process.exit(0);
}
if (cmd === 'run') {
  const value = state();
  if (argv[1] === '--wait') {
    const run = value.runs?.[argv[2]];
    if (!run) { process.stderr.write('no run ' + argv[2] + '\\n'); process.exit(1); }
    out({ run: argv[2], status: 'completed', verdict: run.verdict, problems: run.problems });
    // A paused run exits 0, as the real hb does; only a blocked one exits non-zero.
    process.exit(run.verdict === 'blocked' ? 1 : 0);
  }
  const workflow = argv[1];
  const taskId = opt('--task');
  const instanceId = String(value.tasks?.[taskId]?.title ?? '').split(':')[0];
  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'hornbook.json'), 'utf8'));
  const archon = manifest.archon ?? {};
  value.nextRun = (value.nextRun ?? 0) + 1;
  const run = 'run-' + value.nextRun;
  const dir = path.join(cwd, '.hornbook', 'runs', run);
  fs.mkdirSync(dir, { recursive: true });
  const startedAt = Date.now() - 1000;
  const record = { run, workflow, verdict: 'passed', startedAt: new Date(startedAt).toISOString(), completedAt: new Date(startedAt + 1000).toISOString(), costUsd: 0.5, tokens: { run: { input: 100, output: 40, cacheRead: 0, cacheWrite: 0, costUsd: 0.5 } }, stepUsage: {}, bindings: {} };
  if (workflow === 'hornbook-groom') {
    if (process.env.HB_BENCH_FIXTURE_PAUSE) record.verdict = 'paused';
    record.tokens.nodes = [{ node: 'draft-r1', use: 'reported', input: 100, output: 40, costUsd: 0.5 }];
    record.stepUsage = { draft: { toolCalls: 2 } };
    record.bindings = { 'hornbook-groom.draft': { provider: 'claude', requestedModel: archon.model, effort: archon.effort } };
  } else if (workflow === 'hornbook-task') {
    if (instanceId.includes('fail')) { record.verdict = 'blocked'; record.problems = ['fixture build failed']; }
    else {
      git('checkout', '--quiet', '-B', 'hb/task/' + taskId, 'main');
      fs.writeFileSync(path.join(cwd, 'bench_change.py'), instanceId.includes('broken') ? 'BROKEN = True\\n' : 'FIXED = True\\n');
      git('add', '-A');
      git('commit', '--quiet', '-m', 'fixture fix');
    }
    record.costUsd = 1.25;
    record.tokens.run = { input: 300, output: 120, cacheRead: 0, cacheWrite: 0, costUsd: 1.25 };
    record.tokens.nodes = [
      { node: 'implement', use: 'reported', input: 120, output: 45, costUsd: 0.5 },
      { node: 'fix-r2', use: 'reported', input: 60, output: 25, costUsd: 0.25 },
      { node: 'review-r1', use: 'reported', input: 120, output: 50, costUsd: 0.5 },
      { node: 'review-r2', use: 'unknown', input: null, output: null, costUsd: 9 },
      { node: 'review-r1.child', includedIn: 'review-r1', use: 'reported', input: 120, output: 50, costUsd: 0.5 },
    ];
    record.stepUsage = { implement: { toolCalls: 5 } };
    record.bindings = { 'hornbook-task.implement': { provider: 'claude', requestedModel: archon.model, effort: archon.effort } };
  } else if (workflow === 'hornbook-integrate') {
    // The real integrate launch refuses a release that configures no checks (src/integrate.mjs: no-checks), so a
    // checks: none release can build but never land. The fixture refuses the same way, before recording a run.
    if (manifest.checks === 'none' || !Object.keys(manifest.checks ?? {}).length) {
      process.stderr.write('no-checks: release fixture configures no checks; the host has nothing to re-run before it updates main\\n');
      process.exit(1);
    }
    git('checkout', '--quiet', 'main');
    git('merge', '--quiet', '--no-ff', '-m', 'fixture integrate', 'hb/task/' + taskId);
    git('push', '--quiet', 'origin', 'main');
    record.costUsd = 0.1;
    record.tokens.run = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.1 };
    record.tokens.nodes = [{ node: 'merge', use: 'reported', input: 10, output: 5, costUsd: 0.1 }];
    record.stepUsage = { merge: { toolCalls: 0 } };
  }
  fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify(record));
  fs.appendFileSync(path.join(cwd, '.hornbook', 'runs.jsonl'), JSON.stringify({ run, workflow, verdict: record.verdict, release: 'fixture', artifacts: dir, at: record.completedAt, usd: record.costUsd }) + '\\n');
  (value.runs ??= {})[run] = { workflow, verdict: record.verdict, problems: record.problems ?? [] };
  save(value);
  out({ run }); process.exit(0);
}
process.stderr.write('fixture hb: unknown command ' + argv.join(' ') + '\\n');
process.exit(1);
`;
const BIN = makeBin('main', { claude: CLAUDE, python3: PYTHON, docker: DOCKER, hb: HB });
const NO_SWEBENCH = makeBin('noswebench', { claude: CLAUDE, python3: 'process.exit(1);', docker: DOCKER, hb: HB });
const NO_DOCKER = makeBin('nodocker', { claude: CLAUDE, python3: PYTHON, docker: "process.stderr.write('Cannot connect to the Docker daemon\\n'); process.exit(1);", hb: HB });
// The host may hold a real claude outside /usr/bin; the fixture which answers the PATH lookup so absence is testable.
const NO_CLAUDE = makeBin('noclau', {
  python3: PYTHON, docker: DOCKER, hb: HB,
  ...(process.platform === 'win32' ? {} : { which: "const { spawnSync } = require('node:child_process');\nif (process.argv[2] === 'claude') process.exit(1);\nconst res = spawnSync('/usr/bin/which', process.argv.slice(2), { stdio: 'inherit', windowsHide: true });\nprocess.exit(res.status ?? 1);" }),
});
const FIXTURE_HB = path.join(BIN, 'hb');

// A harness project that holds an installed release built by this very checkout: its release supplies the shared
// provider, model and effort, and the release gate sees the hb that built it.
const PROJECT = path.join(TMP, 'project');
let PROJECT_BEFORE = null;
async function prepareProject() {
  if (PROJECT_BEFORE) return;
  writeJson(path.join(PROJECT, 'hornbook.json'), {
    name: 'benchfixture', version: '1.0.0', agents: ['claude'], checks: { test: 'node --version' },
    archon: { provider: 'claude', model: 'bench-model', effort: 'max' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } } },
  });
  const built = await buildRelease(PROJECT);
  const release = readJson(path.join(built.dir, 'release.json'));
  fs.mkdirSync(path.join(PROJECT, '.hornbook', 'releases'), { recursive: true });
  fs.cpSync(built.dir, path.join(PROJECT, '.hornbook', 'releases', built.id), { recursive: true });
  writeJson(path.join(PROJECT, '.hornbook', 'active.json'), { release: built.id, builder: release.builder, content: release.content, lockFingerprint: release.lockFingerprint, history: [] });
  PROJECT_BEFORE = snapshot(PROJECT);
}

// A project's files and their contents, so "unchanged" is observable and not only a status line.
function snapshot(dir) {
  const rows = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(at, entry.name);
      if (entry.isDirectory()) { rows.push(`${path.relative(dir, file)}/`); walk(file); }
      else if (entry.isSymbolicLink()) rows.push(`${path.relative(dir, file)} -> ${fs.readlinkSync(file)}`);
      else rows.push(`${path.relative(dir, file)} ${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`);
    }
  };
  walk(dir);
  return rows;
}

const calls = (log) => {
  try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; }
};
const cli = (args, { cwd = ROOT, pathPrefix = BIN, log, env = {} } = {}) => spawnSync(process.execPath, [CLI, ...args], {
  cwd, encoding: 'utf8', windowsHide: true,
  env: { ...process.env, PATH: `${pathPrefix}${DELIM}${BASE_PATH}`, ...(log ? { HB_BENCH_FIXTURE_LOG: log } : {}), ...env },
});
const argOf = (argv, name) => argv[argv.indexOf(name) + 1];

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

function batchFixture(name) {
  const work = path.join(TMP, `work-${name}`);
  const args = ['bench', '--project', PROJECT, '--work', work, '--hb', FIXTURE_HB];
  return {
    work,
    run: (options, log, env) => cli([...args, ...options], { log, env }),
    report: () => fs.readFileSync(path.join(work, 'report.md'), 'utf8'),
    log: (run) => path.join(TMP, `calls-${name}-${run}.jsonl`),
  };
}

const armCalls = (log) => calls(log).filter(({ prog, argv }) => prog === 'claude' || (prog === 'hb' && argv[0] !== '--version'));
const armStarts = (log) => armCalls(log).flatMap(({ prog, argv }) => {
  if (prog === 'claude') return [`direct:${/Instance: (\S+)/.exec(argv.at(-1))?.[1]}`];
  if (argv[0] === 'task' && argv[1] === 'new') return [`harness:${argv[2].split(':')[0]}`];
  return [];
});
const startsFor = (ids) => ids.flatMap((id) => [`harness:${id}`, `direct:${id}`]);

test('a batch resumes where it stopped', async () => {
  await prepareProject();
  const batch = batchFixture('resume');
  const options = ['--dataset-file', DATASET, '--instances', 'beta-ok,epsilon-ok', '--batch', '1'];
  const first = batch.run(options, batch.log(1));
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(armStarts(batch.log(1)), startsFor(['beta-ok']));
  assert.doesNotMatch(batch.report(), /^\| epsilon-ok \|/m);

  const interrupted = path.join(batch.work, 'epsilon-ok');
  fs.mkdirSync(interrupted);
  const resumed = batch.run([...options, '--resume'], batch.log(2), { HB_BENCH_FIXTURE_FAIL_GRADE: 'hb-bench-direct' });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(armStarts(batch.log(2)), startsFor(['epsilon-ok']));
  for (const { cwd } of armCalls(batch.log(2))) assert.ok(cwd.startsWith(interrupted + path.sep), cwd);
  const evaluationCalls = (run) => calls(batch.log(run)).filter(({ prog, argv }) => prog === 'python3' && argv[0] === '-m');
  const evaluations = [...evaluationCalls(1), ...evaluationCalls(2)];
  assert.deepEqual(evaluations.map(({ cwd }) => path.basename(cwd)), ['beta-ok', 'beta-ok', 'epsilon-ok', 'epsilon-ok']);
  assert.equal(new Set(evaluations.map(({ argv }) => argOf(argv, '--run_id'))).size, 4);
  assert.equal(new Set(evaluations.map(({ argv }) => argOf(argv, '--report_dir'))).size, 4);
  const archives = fs.readdirSync(batch.work).filter((name) => name.startsWith('epsilon-ok.') && fs.statSync(path.join(batch.work, name)).isDirectory());
  assert.equal(archives.length, 1);
  assert.deepEqual(fs.readdirSync(path.join(batch.work, archives[0])), []);
  assert.match(batch.report(), /^\| beta-ok \| direct \| resolved \|/m);
  assert.match(batch.report(), /^\| epsilon-ok \| harness \| resolved \|/m);
  assert.match(batch.report(), /^\| epsilon-ok \| direct \| unresolved \| unknown .*grading failed:/m);
  assert.match(batch.report(), /excluded 1/);

  const rebuilt = batch.run(['--resume'], batch.log(3));
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.deepEqual(armCalls(batch.log(3)), []);
  assert.match(batch.report(), /excluded 1/);
});

test('a resume with other settings is refused before any model call', async () => {
  await prepareProject();
  const batch = batchFixture('resume-settings');
  const initial = batch.run(['--dataset-file', DATASET, '--instances', 'beta-ok'], batch.log(1));
  assert.equal(initial.status, 0, initial.stderr);
  const mismatch = batch.run(['--resume', '--model', 'claude/other-model'], batch.log(2));
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /claude\/bench-model/);
  assert.match(mismatch.stderr, /claude\/other-model/);
  assert.deepEqual(calls(batch.log(2)).filter(({ prog }) => prog === 'claude' || prog === 'hb'), []);

  const version = batch.run(['--resume'], batch.log(3), { HB_BENCH_FIXTURE_HB_VERSION: '2.3.4' });
  assert.notEqual(version.status, 0);
  assert.match(version.stderr, /1\.2\.3.*2\.3\.4/);
  assert.deepEqual(armCalls(batch.log(3)), []);

  const revision = batch.run(['--resume'], batch.log(4), { HB_BENCH_FIXTURE_HB_REVISION: 'new-revision' });
  assert.notEqual(revision.status, 0);
  assert.match(revision.stderr, /1\.2\.3 revision fixture.*1\.2\.3 revision new-revision/);
  assert.deepEqual(armCalls(batch.log(4)), []);
});

test('a resume refuses a second invocation for the same work folder', async () => {
  await prepareProject();
  const batch = batchFixture('overlap');
  const initial = batch.run(['--dataset-file', DATASET, '--instances', 'beta-ok,epsilon-ok', '--batch', '1'], batch.log(1));
  assert.equal(initial.status, 0, initial.stderr);

  // The preflight stand-in starts the competing resume after the outer command has read its saved results.
  const receipt = path.join(TMP, 'overlap.json');
  const args = [CLI, 'bench', '--project', PROJECT, '--work', batch.work, '--resume'];
  const resumed = batch.run(['--resume'], batch.log(2), {
    HB_BENCH_FIXTURE_OVERLAP: JSON.stringify({ args, log: batch.log(3), receipt }),
  });
  assert.equal(resumed.status, 0, resumed.stderr);
  const competing = readJson(receipt);
  assert.notEqual(competing.status, 0);
  assert.match(competing.stderr, /work folder .* is already in use/);
  assert.deepEqual(armCalls(batch.log(3)), []);
  assert.deepEqual(armStarts(batch.log(2)), startsFor(['epsilon-ok']));
  assert.ok(!fs.readdirSync(batch.work).some((name) => name.startsWith('epsilon-ok.interrupted-')));
});

test('resume recovers an interrupted lock takeover', async () => {
  await prepareProject();
  const batch = batchFixture('interrupted-recovery');
  const first = batch.run(['--dataset-file', DATASET, '--instances', 'beta-ok,epsilon-ok', '--batch', '1'], batch.log(1));
  assert.equal(first.status, 0, first.stderr);
  const lock = path.join(batch.work, '.bench.lock');
  const owner = { pid: DEAD_PID, host: os.hostname() };
  writeJson(lock, owner);
  fs.writeFileSync(`${lock}.recover`, String(process.pid));

  const held = batch.run(['--resume'], batch.log(2));
  assert.notEqual(held.status, 0);
  assert.match(held.stderr, /work folder .* is already in use/);
  assert.deepEqual(armCalls(batch.log(2)), []);

  fs.writeFileSync(`${lock}.recover`, String(DEAD_PID));
  const host = Buffer.from(os.hostname()).toString('hex');
  fs.mkdirSync(path.join(batch.work, '.bench-claims', `${host}.${DEAD_PID}.abandoned`), { recursive: true });
  const resumed = batch.run(['--resume'], batch.log(3));
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(armStarts(batch.log(3)), startsFor(['epsilon-ok']));
  assert.match(batch.report(), /^\| beta-ok \| direct \| resolved \|/m);
  assert.match(batch.report(), /^\| epsilon-ok \| direct \| resolved \|/m);
});

test('the grader summary can exclude a pair without a per-instance report', async () => {
  await prepareProject();
  const batch = batchFixture('grader-infra');
  const result = batch.run(['--dataset-file', DATASET, '--instances', 'beta-ok'], batch.log(1), {
    HB_BENCH_FIXTURE_INFRA_GRADE: 'hb-bench-direct',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(batch.report(), /^\| beta-ok \| direct \| unresolved \| unknown .*grading failed: the grader reported an infrastructure failure/m);
  assert.match(batch.report(), /both 0, harness only 0, direct only 0, neither 0, excluded 1/);
});

test('a seeded sample selects as DH-38 does and grows on resume', async () => {
  await prepareProject();
  const batch = batchFixture('seed');
  const options = ['--dataset-file', DATASET, '--seed', 's1'];
  const first = batch.run([...options, '--sample', '2'], batch.log(1));
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(armStarts(batch.log(1)), startsFor(selectTasks(ORDER, 2, 's1')));
  const expected = selectTasks(ORDER, 3, 's1');
  const resumed = batch.run([...options, '--resume', '--sample', '3'], batch.log(2));
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(armStarts(batch.log(2)), startsFor(expected.slice(2)));
  assert.ok(batch.report().includes(`- Instances: ${expected.join(', ')}`));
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
