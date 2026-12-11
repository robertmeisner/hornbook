// DH-1057 hb bench fixtures, shared by test/bench-runner.test.mjs, test/bench-cases.test.mjs and
// test/bench-batch.test.mjs. `hb bench` runs one limited public-benchmark comparison and writes its report; the fixtures
// stand in for claude, python3, docker and the harness (--hb) through PATH, so these tests need no Archon, no model and no
// Docker. Each test process builds its own TMP and project once, so the split files share no state.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import runtimeFakes from './runtime-fakes.cjs';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const CLI = path.join(ROOT, 'bin/hb.mjs');
export const TMP = fs.mkdtempSync(path.join(TEST_TMP, 'bench-'));
const DELIM = path.delimiter;
// The fixture tools start with `#!/usr/bin/env node`; under Bun process.execPath is Bun, whose folder holds no node.
const NODE_DIR = path.dirname(runtimeFakes.nodeProgram());
// The smallest PATH bench's pre-model checks need: a node for the fixtures and which itself, and nothing that could
// supply a real claude, python3 or docker first.
const BASE_PATH = process.platform === 'win32' ? `${NODE_DIR}${DELIM}${process.env.SystemRoot}\\System32` : `${NODE_DIR}${DELIM}/usr/bin${DELIM}/bin`;

// One upstream repository with two commits; an instance's base commit is one of them.
export const upstream = path.join(TMP, 'upstream');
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
export const SECOND = git(upstream, 'rev-parse', 'HEAD');

// Six instances, in an order the command must not keep: sorted, they begin alpha-fail ... gamma-unresolved and leave
// zeta-extra out of a five-instance sample. alpha-fail's harness arm fails; delta-broken's harness patch does not apply;
// gamma-unresolved's direct patch is unresolved.
export const ORDER = ['zeta-extra', 'delta-broken', 'alpha-fail', 'epsilon-ok', 'gamma-unresolved', 'beta-ok'];
const SORTED = [...ORDER].sort();
export const SAMPLE = SORTED.slice(0, 5);
export const BASE = Object.fromEntries(ORDER.map((id, i) => [id, i % 2 ? FIRST : SECOND]));
export const DATASET = path.join(TMP, 'dataset.json');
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
      'hornbook-task': { implement: { provider: pick[1], model: pick[2], effort: pick[3] ?? archon.effort } },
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
  // What the Claude config file in force (bench tests set HB_CLAUDE_CONFIG_DIR) holds for this project when a run starts.
  if (process.env.HB_BENCH_FIXTURE_TRUST_LOG && argv[1] !== '--wait') {
    let projects = null;
    try { projects = JSON.parse(fs.readFileSync(path.join(process.env.HB_CLAUDE_CONFIG_DIR, '.claude.json'), 'utf8')).projects ?? null; } catch { /* no file */ }
    fs.appendFileSync(process.env.HB_BENCH_FIXTURE_TRUST_LOG, JSON.stringify({ cwd: fs.realpathSync(cwd), workflow: argv[1], projects }) + '\\n');
  }
  // The refusal hb run prints when Claude did not load the workflow plugins in an untrusted folder.
  if (process.env.HB_BENCH_FIXTURE_PLUGINS_REFUSED && argv[1] !== '--wait') {
    process.stderr.write('workflow-plugins: Workflow plugins are not ready: read-guard (hb-read-guard@skills-dir) is missing, disabled or reports errors\\n');
    process.exit(1);
  }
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
export const BIN = makeBin('main', { claude: CLAUDE, python3: PYTHON, docker: DOCKER, hb: HB });
export const NO_SWEBENCH = makeBin('noswebench', { claude: CLAUDE, python3: 'process.exit(1);', docker: DOCKER, hb: HB });
export const NO_DOCKER = makeBin('nodocker', { claude: CLAUDE, python3: PYTHON, docker: "process.stderr.write('Cannot connect to the Docker daemon\\n'); process.exit(1);", hb: HB });
// The host may hold a real claude outside /usr/bin; the fixture which answers the PATH lookup so absence is testable.
export const NO_CLAUDE = makeBin('noclau', {
  python3: PYTHON, docker: DOCKER, hb: HB,
  ...(process.platform === 'win32' ? {} : { which: "const { spawnSync } = require('node:child_process');\nif (process.argv[2] === 'claude') process.exit(1);\nconst res = spawnSync('/usr/bin/which', process.argv.slice(2), { stdio: 'inherit', windowsHide: true });\nprocess.exit(res.status ?? 1);" }),
});
export const FIXTURE_HB = path.join(BIN, 'hb');

// A harness project that holds an installed release built by this very checkout: its release supplies the shared
// provider, model and effort, and the release gate sees the hb that built it.
export const PROJECT = path.join(TMP, 'project');
export let PROJECT_BEFORE = null;
export async function prepareProject() {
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
export function snapshot(dir) {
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

export const calls = (log) => {
  try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; }
};
// The Claude config folder of every bench test (DH-1178): bench writes its trust entry into this folder's .claude.json,
// never the person's ~/.claude.json. HOME stays, so the arms' git commits keep the real git identity.
export const CLAUDE_DIR = path.join(TMP, 'claude-config');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
const { CLAUDE_CONFIG_DIR: _ambient, ...BENCH_ENV } = process.env;
export const cli = (args, { cwd = ROOT, pathPrefix = BIN, log, env = {} } = {}) => spawnSync(process.execPath, [CLI, ...args], {
  cwd, encoding: 'utf8', windowsHide: true,
  env: { ...BENCH_ENV, HB_CLAUDE_CONFIG_DIR: CLAUDE_DIR, PATH: `${pathPrefix}${DELIM}${BASE_PATH}`, ...(log ? { HB_BENCH_FIXTURE_LOG: log } : {}), ...env },
});
export const argOf = (argv, name) => argv[argv.indexOf(name) + 1];

export function batchFixture(name) {
  const work = path.join(TMP, `work-${name}`);
  const args = ['bench', '--project', PROJECT, '--work', work, '--hb', FIXTURE_HB];
  return {
    work,
    run: (options, log, env) => cli([...args, ...options], { log, env }),
    report: () => fs.readFileSync(path.join(work, 'report.md'), 'utf8'),
    log: (run) => path.join(TMP, `calls-${name}-${run}.jsonl`),
  };
}

export const armCalls = (log) => calls(log).filter(({ prog, argv }) => prog === 'claude' || (prog === 'hb' && argv[0] !== '--version'));
export const armStarts = (log) => armCalls(log).flatMap(({ prog, argv }) => {
  if (prog === 'claude') return [`direct:${/Instance: (\S+)/.exec(argv.at(-1))?.[1]}`];
  if (argv[0] === 'task' && argv[1] === 'new') return [`harness:${argv[2].split(':')[0]}`];
  return [];
});
export const startsFor = (ids) => ids.flatMap((id) => [`harness:${id}`, `direct:${id}`]);
