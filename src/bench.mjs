// DH-1057: one command runs the limited public-benchmark comparison and writes its report. The same instances are solved
// once by a plain Claude Code session (the direct arm) and once through the harness (the harness arm), both patches are
// graded by the official SWE-bench harness, and one Markdown report holds the per-instance results and aggregates.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runEnv } from './archon.mjs';
import { localRemotePath, NEW_PROJECT_LIMITS } from './edit.mjs';
import { countStep } from './evidence.mjs';
import { builderIdentity, compiled, startEnv } from './identity.mjs';
import { EFFORTS, MODELS_FILE, parseNodes } from './models.mjs';
import { manifestPath, statePath, workflowLayout } from './names.mjs';
import { readActive, releasePath } from './project.mjs';
import { reconcileStream } from './trial.mjs';
import { exists, readJson, walk, writeJson } from './util.mjs';

// The throwaway project's synthetic actor: it is every role of its task, and its decisions are recorded by the real
// commands as automated benchmark approvals, never as a person's.
export const BENCH_ACTOR = 'claude:bench';
const SETUP_MESSAGE = 'bench setup';
const APPROVAL = 'Automated benchmark approval: claude:bench holds every role of this throwaway task, so hb records the decision; no person decided it.';
// The throwaway project's spend limits, the figures the hand runs used (owner instruction 2026-11-22: raise the limits
// on hb): a new project's stepUsd 5 stops a groom's draft step long before it finishes.
const BENCH_LIMITS = { stepUsd: 50, runUsd: 150, dayUsd: 300 };
// The throwaway project's check. Every build and integration gate runs the project's checks, so it needs one, but the
// instance repository's own checks can fail at its base commit (pytest's Python 2 example fails a whole-checkout syntax
// check) and they are not this comparison's gate: the official grader judges both patches. A trivial check always
// passes and keeps integration's host re-check runnable; a checks: none release cannot integrate by design.
export const BENCH_CHECK = 'python3 -c "pass"';
const DESCRIPTION_BEGIN = '<!-- SECTION:DESCRIPTION:BEGIN -->';
const DESCRIPTION_END = '<!-- SECTION:DESCRIPTION:END -->';
const ARMS = ['harness', 'direct'];
// The Claude Code direct session of one instance is one process; its stream can be large.
const MAX_BUFFER = 256 * 1024 * 1024;

const fail = (message) => { throw new Error(message); };
const firstLine = (text) => String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)[0] ?? '';
const oneLine = (text, count = 2) => String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, count).join('; ');
const sumKnown = (values) => {
  const known = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

// The directory one instance's artifacts live in: its id with every character unsafe in a folder name replaced.
const folderOf = (id) => String(id).replace(/[^A-Za-z0-9._-]+/g, '-');

// An instance repository is `owner/name` in the dataset (a GitHub repository) or a URL or path cloned as it stands.
const repoUrl = (repo) => (/^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}.git` : repo);

// The hb program the harness arm runs: a JavaScript file runs on this node, anything else through PATH.
const hbArgv = (hb) => (/\.(?:mjs|cjs|js)$/i.test(hb) ? [process.execPath, hb] : [hb]);
// A start of this runtime with a JavaScript file is a script start; the compiled hb itself (no file) starts as a command.
export const startsScript = (argv) => argv[0] === process.execPath && /\.(?:mjs|cjs|js)$/i.test(argv[1] ?? '');

// The version a chosen `--hb` program reports; null when it prints none.
function hbVersionOf(hb, env) {
  const res = execute([...hbArgv(hb), '--version'], { env, allowFail: true });
  const line = String(res.stdout ?? '').split('\n').map((l) => l.trim()).find((l) => /^hb \S+/.test(l));
  return line ? line.split(/\s+/)[1] : null;
}

// --model is <provider>/<model>; the release names both when the option does not. The direct arm is Claude Code only.
export function chooseModel(model, release) {
  let provider, name;
  if (model !== undefined) {
    const at = model.indexOf('/');
    if (at <= 0 || at === model.length - 1) fail('bench --model must be <provider>/<model>');
    provider = model.slice(0, at);
    name = model.slice(at + 1);
  } else if (typeof release?.archon?.provider === 'string' && typeof release?.archon?.model === 'string' && release.archon.provider && release.archon.model) {
    provider = release.archon.provider;
    name = release.archon.model;
  } else fail("bench needs a provider and model: the project's release names none; pass --model claude/<model>");
  if (provider !== 'claude') fail(`bench compares through Claude Code only, so provider ${provider} cannot run the direct arm; pass --model claude/<model>`);
  return { provider, model: name };
}

// The 95% Wilson score interval of a resolved rate, as [lower, upper] fractions; null when nothing can be told.
export function wilson(resolved, total, z = 1.959963984540054) {
  if (!(Number.isInteger(total) && total > 0) || !(Number.isInteger(resolved) && resolved >= 0 && resolved <= total)) return null;
  const p = resolved / total, z2 = z * z, den = 1 + z2 / total;
  const centre = (p + z2 / (2 * total)) / den;
  const margin = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / den;
  return [Math.max(0, centre - margin), Math.min(1, centre + margin)];
}

function execute(argv, { cwd, env, allowFail = false } = {}) {
  const res = spawnSync(argv[0], argv.slice(1), { cwd, env, ...startEnv(env, { script: startsScript(argv) }), encoding: 'utf8', windowsHide: true, maxBuffer: MAX_BUFFER });
  if (res.error) {
    if (allowFail) return { code: null, stdout: '', stderr: '', error: res.error };
    fail(`${path.basename(argv[0])}: ${res.error.message}`);
  }
  const out = { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
  if (out.code !== 0 && !allowFail) fail(`${path.basename(argv[0])} ${argv.slice(1, 2).join(' ')} exited ${out.code}: ${oneLine(out.stderr) || oneLine(out.stdout) || 'no message'}`);
  return out;
}

function git(args, { cwd, env, allowFail = false } = {}) {
  return execute(['git', ...args], { cwd, env, allowFail });
}

// A command's JSON; hb run --wait may print a suggestion line after its pretty-printed summary.
const parseObject = (text) => {
  const trimmed = String(text ?? '').trim();
  try {
    const value = JSON.parse(trimmed);
    if (value && typeof value === 'object') return value;
  } catch { /* a trailing line may follow the object */ }
  const end = trimmed.lastIndexOf('\n}');
  if (end >= 0) {
    try {
      const value = JSON.parse(trimmed.slice(0, end + 2));
      if (value && typeof value === 'object') return value;
    } catch { /* not JSON either */ }
  }
  return null;
};

const parseJson = (text, what) => {
  const value = parseObject(text);
  if (value) return value;
  fail(`${what} printed no JSON: ${oneLine(text) || 'no output'}`);
};

// A dataset file is one JSON array (or an object with a `data` or `instances` array) or one JSON object per line.
function parseRows(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  try {
    const value = JSON.parse(trimmed);
    if (Array.isArray(value)) return value;
    if (Array.isArray(value?.data)) return value.data;
    if (Array.isArray(value?.instances)) return value.instances;
    return null;
  } catch { /* JSONL */ }
  const rows = [];
  for (const line of trimmed.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { return null; }
  }
  return rows.length ? rows : null;
}

function readDataset(opts, env) {
  const label = opts.datasetFile ?? opts.dataset;
  let rows;
  if (opts.datasetFile !== undefined) {
    let text;
    try { text = fs.readFileSync(opts.datasetFile, 'utf8'); } catch (e) { fail(`bench cannot read the dataset ${opts.datasetFile}: ${e.message}`); }
    rows = parseRows(text);
    if (!rows) fail(`bench cannot read the dataset ${opts.datasetFile}: it is not a JSON array, an object holding one, or JSONL`);
  } else {
    const script = 'import json, sys\nfrom datasets import load_dataset\nprint(json.dumps([dict(row) for row in load_dataset(sys.argv[1], split="test")]))';
    const res = execute(['python3', '-c', script, opts.dataset], { env, allowFail: true });
    if (res.code !== 0) fail(`bench cannot read the dataset ${opts.dataset} through python3 and datasets: ${oneLine(res.stderr) || 'it printed no error'}`);
    rows = parseRows(res.stdout);
    if (!rows) fail(`bench cannot read the dataset ${opts.dataset} through python3 and datasets: it printed no instance list`);
  }
  const byId = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const id = row.instance_id;
    if (typeof id !== 'string' || !id) continue;
    if (!['repo', 'base_commit', 'problem_statement'].every((k) => typeof row[k] === 'string' && row[k].trim())) fail(`bench: instance ${id} in ${label} has no repo, base_commit or problem_statement`);
    byId.set(id, row);
  }
  if (!byId.size) fail(`bench cannot read the dataset ${label}: it holds no instance with an instance_id`);
  return byId;
}

function selectInstances(opts, byId) {
  const label = opts.datasetFile ?? opts.dataset;
  if (opts.instances !== undefined) {
    const ids = [...new Set(String(opts.instances).split(',').map((s) => s.trim()).filter(Boolean))];
    if (!ids.length) fail('bench --instances needs at least one instance id');
    for (const id of ids) if (!byId.has(id)) fail(`bench does not know instance id ${id} in ${label}`);
    return ids;
  }
  if (!/^[1-9]\d*$/.test(String(opts.sample))) fail(`bench --sample needs a positive whole number, not "${opts.sample}"`);
  const n = Number(opts.sample);
  if (n > byId.size) fail(`bench cannot sample ${n} instances from a dataset of ${byId.size}`);
  return [...byId.keys()].sort().slice(0, n);
}

// The project the command runs in: its release supplies the default provider, model and effort.
function projectRelease(project) {
  let active;
  try { active = readActive(project); } catch { return null; }
  if (typeof active?.release !== 'string' || !active.release) return null;
  try { return readJson(path.join(releasePath(project, active.release), 'release.json'), null); } catch { return null; }
}

// The throwaway project's release, once hb apply has built it; the manifest's archon facts stand in before that.
function throwawayRelease(dir, archon) {
  try {
    const active = readActive(dir);
    const release = active?.release ? readJson(path.join(releasePath(dir, active.release), 'release.json'), null) : null;
    if (release) return release;
  } catch { /* a fixture hb may build no release */ }
  return { archon };
}

// The per-step bindings of the harness runs, as `<node> <provider>/<model> <effort>` strings.
function stepBindings(records) {
  const steps = new Set();
  for (const record of records) {
    for (const [node, binding] of Object.entries(record.bindings ?? {})) {
      if (!binding || typeof binding !== 'object' || typeof binding.provider !== 'string' || !binding.provider) continue;
      const model = binding.requestedModel ?? binding.model ?? '';
      steps.add(`${node} ${binding.provider}/${model}${binding.effort ? ` ${binding.effort}` : ''}`);
    }
  }
  return [...steps].sort();
}

// The per-step efforts of a throwaway release that carries no model mapping, which binds no step in its run records:
// each AI node's own rendered effort, else the release effort. Exported for its own test.
export function releaseSteps(dir, archon) {
  try {
    const active = readActive(dir);
    if (!active?.release) return [];
    const root = path.join(releasePath(dir, active.release), workflowLayout(releasePath(dir, active.release)).release);
    const steps = new Set();
    for (const file of walk(root).filter((f) => f.endsWith('.yaml'))) {
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      const lines = text.split('\n');
      for (const node of parseNodes(text).nodes.filter((n) => n.ai)) {
        const key = node.keys.find((k) => k.name === 'effort');
        const effort = key ? lines[key.line].slice(lines[key.line].indexOf(':') + 1).trim() : archon.effort;
        steps.add(`${path.basename(file, '.yaml')}.${node.id} ${archon.provider}/${archon.model}${effort ? ` ${effort}` : ''}`);
      }
    }
    return [...steps].sort();
  } catch { return []; }
}

// Cost, tokens, tool calls, wall time and per-step bindings of the runs an arm started, from the throwaway project's
// own run records; a value no record holds stays null rather than being guessed.
function runEvidence(project, runIds) {
  const evidence = { usd: null, input: null, output: null, toolCalls: null, wallMs: null, bindings: [] };
  if (!runIds.length) return evidence;
  let lines;
  try { lines = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return evidence; }
  const records = [];
  for (const id of runIds) {
    const line = lines.filter((l) => l?.run === id).at(-1);
    if (!line?.artifacts) continue;
    try { records.push(readJson(path.join(path.resolve(project, line.artifacts), 'run-record.json'))); } catch { /* no record */ }
  }
  evidence.usd = sumKnown(records.map((r) => r.costUsd));
  evidence.input = sumKnown(records.map((r) => r.tokens?.run?.input));
  evidence.output = sumKnown(records.map((r) => r.tokens?.run?.output));
  evidence.wallMs = sumKnown(records.map((r) => (Number.isFinite(Date.parse(r.completedAt)) && Number.isFinite(Date.parse(r.startedAt)) ? Date.parse(r.completedAt) - Date.parse(r.startedAt) : null)));
  evidence.toolCalls = sumKnown(records.flatMap((r) => Object.values(r.stepUsage ?? {}).map((s) => (Number.isInteger(s?.toolCalls) ? s.toolCalls : null))));
  evidence.bindings = stepBindings(records);
  return evidence;
}

// The git work tree a folder (or its nearest existing parent) is inside; null when it is outside every checkout.
function insideCheckout(dir, env) {
  let at = path.resolve(dir);
  while (!exists(at) && path.dirname(at) !== at) at = path.dirname(at);
  const top = git(['rev-parse', '--show-toplevel'], { cwd: at, env, allowFail: true });
  return top.code === 0 ? top.stdout.trim() : null;
}

function manifestCap(dir) {
  try {
    const limits = readJson(manifestPath(dir), {}).limits ?? {};
    return Number.isFinite(limits.runUsd) && limits.runUsd > 0 ? limits.runUsd : NEW_PROJECT_LIMITS.runUsd;
  } catch { return NEW_PROJECT_LIMITS.runUsd; }
}

// The throwaway manifest installs the harness as it is, changing only what the comparison needs: the trivial check
// above (every build and integration gate runs it), the chosen provider, model and effort, and the spend limits the hand
// runs used. The inherited model set or mapping is cleared, and one mapping in its place names exactly the chosen model
// for every AI step: it keeps each step's own effort, and it is what makes hb run the release on that model's provider
// (a DeepSeek release gets hb run's environment rewrite).
function rewriteManifest(dir, { provider, model, effort }) {
  const file = manifestPath(dir);
  let manifest;
  try { manifest = readJson(file); } catch (e) { fail(`bench cannot read the throwaway manifest ${file}: ${e.message}`); }
  manifest.checks = { test: BENCH_CHECK };
  manifest.archon = { provider, model, effort };
  manifest.limits = { ...(manifest.limits ?? {}), ...BENCH_LIMITS };
  delete manifest.modelSet;
  writeJson(file, manifest);
  const mapping = path.join(dir, MODELS_FILE);
  if (exists(mapping)) fs.rmSync(mapping);
  fs.writeFileSync(mapping, `# hb bench: every AI step runs the comparison's shared model; each step keeps its own effort.\ndefault: ${provider}/${model}\n`);
}

function editDescription(dir, file, problem) {
  const taskFile = path.join(dir, 'backlog', file?.startsWith('backlog/') ? file.slice('backlog/'.length) : file ?? '');
  let text;
  try { text = fs.readFileSync(taskFile, 'utf8'); } catch (e) { fail(`bench cannot read the task file ${taskFile}: ${e.message}`); }
  if (!text.includes(DESCRIPTION_BEGIN) || !text.includes(DESCRIPTION_END)) fail(`bench: the task file ${taskFile} has no Description section`);
  const next = text.replace(
    new RegExp(`${DESCRIPTION_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${DESCRIPTION_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    `${DESCRIPTION_BEGIN}\n${String(problem).trim()}\n${DESCRIPTION_END}`,
  );
  fs.writeFileSync(taskFile, next);
}

// One harness arm: a disposable project at the instance's base commit, its setup committed as the pre-task main, then a
// task card taken through the real delivery route (groom, READY, claim, build, integrate). The patch is the diff from
// the setup commit to the integrated head, so the harness setup never enters it.
function runHarnessArm({ work, instance, hb, env, choice, harnessEffort }) {
  const dir = path.join(work, folderOf(instance.instance_id), 'harness');
  const arm = { ok: false, reason: null, patch: null, project: dir, usd: null, input: null, output: null, toolCalls: null, wallMs: null, bindings: [] };
  const runIds = [];
  let setup = null;
  try {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git(['clone', '--quiet', repoUrl(instance.repo), dir], { env });
    git(['remote', 'remove', 'origin'], { cwd: dir, env });
    git(['switch', '--quiet', '-C', 'main', instance.base_commit], { cwd: dir, env });
    // A local bare that an earlier attempt at this same path left behind still holds its last setup, so hb init's first
    // push would be refused as a non-fast-forward. Move its main to this attempt's base commit first, as a fresh bare
    // starts; the bare is keyed by this path, so it belongs to this throwaway project and no other.
    const bare = localRemotePath(dir);
    if (exists(bare)) git(['push', '--quiet', '--force', bare, 'main:main'], { cwd: dir, env });
    const hbCall = (...args) => execute([...hbArgv(hb), ...args], { cwd: dir, env });
    hbCall('init', '--local-remote', '--as', BENCH_ACTOR);
    rewriteManifest(dir, { provider: choice.provider, model: choice.model, effort: harnessEffort });
    const applied = parseJson(hbCall('apply', '--json', '--as', BENCH_ACTOR).stdout, 'hb apply');
    git(['add', '-A'], { cwd: dir, env });
    // The release's files can sit under the instance repository's own ignore rules (pytest ignores any bin/), which
    // `git add -A` leaves out; hb apply names them, and the release folder, so they are forced in and HEAD is runnable.
    const forced = [...new Set([...(applied.setup?.ignored ?? []), ...(applied.setup?.release ? [applied.setup.release] : [])])];
    if (forced.length) git(['add', '-f', '--', ...forced.map((rel) => `:(literal)${rel}`)], { cwd: dir, env });
    git(['commit', '--quiet', '-m', `${SETUP_MESSAGE}: ${instance.instance_id}`], { cwd: dir, env });
    git(['push', '--quiet', 'origin', 'main'], { cwd: dir, env });
    setup = git(['rev-parse', 'HEAD'], { cwd: dir, env }).stdout.trim();
    const title = `${instance.instance_id}: ${firstLine(instance.problem_statement).slice(0, 120)}`;
    const created = parseJson(hbCall('task', 'new', title, '--po', BENCH_ACTOR, '--owner', BENCH_ACTOR, '--coordinator', BENCH_ACTOR, '--implementer', BENCH_ACTOR, '--channel', APPROVAL, '--json', '--as', BENCH_ACTOR).stdout, `hb task new ${instance.instance_id}`);
    const id = created.id;
    if (typeof id !== 'string' || !id) fail('bench: hb task new named no task id');
    const shown = parseJson(hbCall('task', 'show', id, '--json').stdout, `hb task show ${id}`);
    editDescription(dir, shown.file, instance.problem_statement);
    hbCall('task', 'save', id, '--as', BENCH_ACTOR);
    const started = (workflow, ...extra) => {
      const run = parseJson(hbCall('run', workflow, ...extra, '--as', BENCH_ACTOR).stdout, `hb run ${workflow}`).run;
      if (typeof run !== 'string' || !run) fail(`bench: hb run ${workflow} named no run id`);
      runIds.push(run);
      return run;
    };
    // A paused run exits 0 too, so only a passed verdict lets the arm go on.
    const wait = (run, workflow) => {
      const res = execute([...hbArgv(hb), 'run', '--wait', run, '--as', BENCH_ACTOR], { cwd: dir, env, allowFail: true });
      const body = parseObject(res.stdout) ?? {};
      if (res.code === 0 && body.verdict === 'passed') return;
      const problems = Array.isArray(body.problems) && body.problems.length ? body.problems.join('; ')
        : body.verdict === 'paused' ? `it paused; inspect it: hb run --check ${run}`
          : (oneLine(res.stderr) || oneLine(res.stdout) || `exit ${res.code}`);
      fail(`the ${workflow} run ${run} ${body.verdict ?? 'failed'}: ${problems}`);
    };
    wait(started('hornbook-groom', '--task', id), 'groom');
    hbCall('task', 'ready', id, '--channel', APPROVAL, '--as', BENCH_ACTOR);
    hbCall('task', 'claim', id, '--as', BENCH_ACTOR);
    wait(started('hornbook-task', '--task', id), 'build');
    wait(started('hornbook-integrate', '--task', id), 'integration');
    git(['fetch', '--quiet', 'origin'], { cwd: dir, env });
    const head = git(['rev-parse', 'origin/main'], { cwd: dir, env }).stdout.trim();
    arm.patch = git(['diff', setup, head], { cwd: dir, env }).stdout;
    arm.ok = true;
  } catch (e) {
    arm.reason = oneLine(e.message);
  }
  Object.assign(arm, runEvidence(dir, runIds));
  return arm;
}

// One direct arm: a single headless Claude Code session in its own clone at the base commit, hard-capped by the
// throwaway project's runUsd and allowed to edit that clone (a headless session cannot answer a permission prompt, so
// without acceptEdits its edits are denied and the arm produces no change). Its stream is kept under the work folder;
// cost and tokens come from its result event and tool calls from its tool_use blocks.
function runDirectArm({ work, instance, harnessDir, env, choice, effort, harnessEffort, cap }) {
  const dir = path.join(work, folderOf(instance.instance_id), 'direct');
  const streamFile = path.join(work, folderOf(instance.instance_id), 'direct-stream.jsonl');
  const arm = { ok: false, reason: null, patch: null, usd: null, input: null, output: null, toolCalls: null, wallMs: null, cap };
  try {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git(['clone', '--quiet', repoUrl(instance.repo), dir], { env });
    git(['remote', 'remove', 'origin'], { cwd: dir, env });
    git(['checkout', '--quiet', instance.base_commit], { cwd: dir, env });
    const prompt = `You are given a software issue in this repository. Plan the change first, then implement it.\n\nInstance: ${instance.instance_id}\n\nProblem statement:\n${instance.problem_statement}\n`;
    const argv = ['claude', '-p', '--model', choice.model, '--output-format', 'stream-json', '--verbose', '--effort', effort, '--max-budget-usd', String(cap), '--permission-mode', 'acceptEdits', prompt];
    // The direct session carries the throwaway release's environment rewrite, exactly as the harness runs do, so a shared
    // DeepSeek model gets its route and key. A harness arm that failed before hb apply built no release; the mapping bench
    // wrote into the throwaway manifest stands in, since the route follows the model the session runs, not the build.
    const archon = { provider: choice.provider, model: choice.model, effort: harnessEffort };
    const built = throwawayRelease(harnessDir, archon);
    const models = Object.keys(built?.archon?.models ?? {}).length ? built.archon.models : { bench: { direct: { provider: choice.provider, model: choice.model } } };
    const directEnv = runEnv({ ...built, archon: { ...(built?.archon ?? archon), models } }, env);
    const startedAt = Date.now();
    const res = execute(argv, { cwd: dir, env: directEnv, allowFail: true });
    arm.wallMs = Date.now() - startedAt;
    fs.writeFileSync(streamFile, res.stdout);
    if (res.code !== 0) fail(`the claude session exited ${res.code}: ${oneLine(res.stderr) || 'no message'}`);
    const parsed = reconcileStream('claude', res.stdout, 'direct', streamFile);
    if (parsed.usage.usd === null || !parsed.usage.session_id) fail(`the session stream has no result event: ${oneLine(parsed.reasons.join('; '), 3) || 'no reason recorded'}`);
    const events = res.stdout.split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
    arm.usd = parsed.usage.usd;
    arm.input = parsed.usage.input_tokens;
    arm.output = parsed.usage.output_tokens;
    arm.toolCalls = countStep(events).toolCalls;
    git(['add', '-A'], { cwd: dir, env });
    arm.patch = git(['diff', '--cached', instance.base_commit], { cwd: dir, env }).stdout;
    arm.ok = true;
  } catch (e) {
    arm.reason = oneLine(e.message);
  }
  return arm;
}

// Grade one arm's patches with the official harness, once for every instance it finished. A local dataset file is handed
// to the grader as --dataset_path (a fixture grader reads it); a graded run uses --dataset, which reaches
// swebench as --dataset_name.
function gradeArm({ work, arm, opts, rows, env }) {
  const predictions = rows.filter((row) => row.instance && row[arm]?.ok).map((row) => ({ instance_id: row.instance, model_name_or_path: `hb-bench-${arm}`, model_patch: row[arm].patch ?? '' }));
  if (!predictions.length) return {};
  const file = path.join(work, `predictions-${arm}.jsonl`);
  fs.writeFileSync(file, `${predictions.map((p) => JSON.stringify(p)).join('\n')}\n`);
  const reportDir = path.join(work, `grade-${arm}`);
  fs.mkdirSync(reportDir, { recursive: true });
  const argv = ['python3', '-m', 'swebench.harness.run_evaluation',
    ...(opts.dataset !== undefined ? ['--dataset_name', opts.dataset] : ['--dataset_path', opts.datasetFile]),
    '--predictions_path', file, '--report_dir', reportDir, '--run_id', `hb-bench-${arm}`, '--max_workers', '1',
    '--instance_ids', ...predictions.map((p) => p.instance_id)];
  const res = execute(argv, { env, allowFail: true });
  if (res.code !== 0) return { error: `the grader exited ${res.code}: ${oneLine(res.stderr) || oneLine(res.stdout) || 'no message'}` };
  let report = null;
  try {
    for (const name of fs.readdirSync(reportDir).filter((f) => f.endsWith('.json'))) {
      const candidate = readJson(path.join(reportDir, name), null);
      if (Array.isArray(candidate?.resolved_ids) || Array.isArray(candidate?.unresolved_ids) || Array.isArray(candidate?.error_ids)) { report = candidate; break; }
    }
  } catch { /* no report */ }
  if (!report) return { error: 'the grader wrote no report' };
  const grade = {};
  for (const { instance_id: id } of predictions) {
    if ((report.resolved_ids ?? []).includes(id)) grade[id] = { result: 'resolved', patchApply: 'applied' };
    else if ((report.error_ids ?? []).includes(id)) grade[id] = { result: 'unresolved', patchApply: 'failed' };
    else if ((report.empty_patch_ids ?? []).includes(id)) grade[id] = { result: 'unresolved', patchApply: 'no patch' };
    else if ((report.unresolved_ids ?? []).includes(id)) grade[id] = { result: 'unresolved', patchApply: 'applied' };
    else grade[id] = { result: 'unresolved', patchApply: 'unknown' };
  }
  return { grade };
}

function aggregate(rows, arm) {
  const mine = rows.filter((row) => row.arm === arm);
  const total = mine.length;
  const resolved = mine.filter((row) => row.result === 'resolved').length;
  const usd = sumKnown(mine.map((row) => row.usd));
  return {
    total, resolved,
    rate: total ? resolved / total : null,
    wilson: resolved > 0 ? wilson(resolved, total) : null,
    usd,
    costPerTask: usd !== null && total ? usd / total : null,
    costPerResolved: resolved > 0 && usd !== null ? usd / resolved : null,
    wallMs: sumKnown(mine.map((row) => row.wallMs)),
  };
}

const plain = (v, digits) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'n/a');
const whole = (v) => (Number.isInteger(v) ? String(v) : 'n/a');
const seconds = (ms) => (typeof ms === 'number' && Number.isFinite(ms) ? (ms / 1000).toFixed(1) : 'n/a');
const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

// The check the throwaway projects actually carry, read back from the first manifest bench wrote; null when no
// throwaway project got that far, so the report never claims a declaration the project does not hold.
function throwawayCheck(rows) {
  for (const entry of rows) {
    try {
      const checks = readJson(manifestPath(entry.harness.project), {}).checks;
      if (checks && typeof checks === 'object' && Object.keys(checks).length) return Object.values(checks).join('; ');
    } catch { /* no manifest */ }
  }
  return null;
}

function writeReport({ work, ids, rows, choice, effort, cap, hbVersion, runningVersion, releaseId, dataset, steps, check }) {
  const text = [
    '# hb bench report', '',
    `- Date: ${new Date().toISOString().slice(0, 10)}`,
    `- hb: ${hbVersion}`,
    ...(runningVersion && runningVersion !== hbVersion ? [`- hb running the command: ${runningVersion}`] : []),
    `- Release under test: ${releaseId ?? 'n/a'}`,
    `- Provider and model: ${choice.provider}/${choice.model}`,
    `- Direct session effort: ${effort}`,
    `- Per-step efforts: ${steps.length ? steps.join('; ') : 'n/a'}`,
    `- Throwaway project check: ${check ?? 'n/a'} (a trivial check that always passes; the instance repository's checks do not run and the official grader judges both patches)`,
    `- Cost cap per arm: $${cap.toFixed(2)} each (the throwaway project's limits.runUsd)`,
    `- Dataset: ${dataset}`,
    `- Instances: ${ids.join(', ')}`,
    '', '## Per-instance results', '',
    '| Instance | Arm | Result | Patch apply | Cost (USD) | Tool calls | Input tokens | Output tokens | Wall time (s) | Note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| ${[cell(row.instance), row.arm, row.result, row.patchApply, plain(row.usd, 4), whole(row.toolCalls), whole(row.input), whole(row.output), seconds(row.wallMs), cell(row.note ?? '')].join(' | ')} |`),
    '', '## Aggregates', '',
    '| Arm | Resolved | Resolved rate | 95% Wilson interval | Cost per task (USD) | Cost per resolved task (USD) | Wall time (s) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...ARMS.map((arm) => {
      const a = aggregate(rows, arm);
      return `| ${[arm, `${a.resolved}/${a.total}`, a.rate === null ? 'n/a' : `${Math.round(a.rate * 100)}%`, a.wilson ? `${Math.round(a.wilson[0] * 100)}–${Math.round(a.wilson[1] * 100)}%` : 'n/a', plain(a.costPerTask, 4), plain(a.costPerResolved, 4), seconds(a.wallMs)].join(' | ')} |`;
    }),
    '',
    `Small sample (${ids.length} instance${ids.length === 1 ? '' : 's'}): this is a limited comparison, not an official leaderboard result, and it is not comparable with official SWE-bench submissions.`,
    '',
  ].join('\n');
  const file = path.join(work, 'report.md');
  fs.writeFileSync(file, text);
  return file;
}

// The whole command. Refusals happen before any model call; a failed arm becomes an unresolved row and the next
// instance runs. It returns the report path, and removes nothing outside its work folder.
export function bench(project, options = {}) {
  const env0 = options.env ?? process.env;
  if ((options.dataset !== undefined) === (options.datasetFile !== undefined)) fail('bench needs one dataset form: --dataset <name> or --dataset-file <path>');
  if ((options.instances !== undefined) === (options.sample !== undefined)) fail('bench needs one instance form: --instances <id>[,<id>] or --sample <n>');
  const release = projectRelease(project);
  const choice = chooseModel(options.model, release);
  const effort = options.effort ?? release?.archon?.effort ?? 'high';
  if (!EFFORTS.includes(effort)) fail(`bench --effort must be one of ${EFFORTS.join(', ')}`);
  const harnessEffort = release?.archon?.effort ?? effort;
  // A relative --hb is resolved where the person typed it, not in each throwaway project.
  const hb = options.hb === undefined ? (compiled ? process.execPath : path.resolve(process.argv[1])) : (/[\\/]/.test(options.hb) ? path.resolve(options.hb) : options.hb);
  const exit = execute(['python3', '-c', 'import swebench'], { env: env0, allowFail: true });
  if (exit.code !== 0) fail('bench needs python3 with the swebench package: run: python3 -m pip install swebench');
  const docker = execute(['docker', 'info'], { env: env0, allowFail: true });
  if (docker.code !== 0) fail('bench needs Docker reachable through docker info: start Docker, then run hb bench again');
  const which = process.platform === 'win32' ? 'where' : 'which';
  const claude = execute([which, 'claude'], { env: env0, allowFail: true });
  if (claude.code !== 0 || !claude.stdout.trim()) fail('bench needs the Claude Code CLI on PATH for the direct arm: install claude and sign in');
  const byId = readDataset(options, env0);
  const ids = selectInstances(options, byId);
  if (new Set(ids.map(folderOf)).size !== ids.length) fail('bench: two selected instance ids name one work folder');
  const work = path.resolve(options.work ?? path.join(project, '..', 'bench-work'));
  const tree = insideCheckout(work, env0);
  if (tree) fail(`bench: the work folder ${work} is inside the git work tree ${tree}; --work must be outside every checkout`);
  for (const id of ids) if (exists(path.join(work, folderOf(id)))) fail(`bench: ${path.join(work, folderOf(id))} already holds instance ${id}: choose another --work folder or remove it`);
  const env = { ...env0, ARCHON_HOME: path.join(work, 'archon-home') };
  fs.mkdirSync(env.ARCHON_HOME, { recursive: true });
  const say = (line) => { if (options.print) options.print(line); };
  const rows = [];
  for (const id of ids) {
    const instance = byId.get(id);
    say(`bench: ${id}: harness arm`);
    const harness = runHarnessArm({ work, instance, hb, env, choice, harnessEffort });
    if (!harness.ok) say(`bench: ${id}: harness arm unresolved: ${harness.reason}`);
    const cap = manifestCap(harness.project);
    say(`bench: ${id}: direct arm`);
    const direct = runDirectArm({ work, instance, harnessDir: harness.project, env, choice, effort, harnessEffort, cap });
    if (!direct.ok) say(`bench: ${id}: direct arm unresolved: ${direct.reason}`);
    rows.push({ instance: id, harness, direct });
  }
  const grades = Object.fromEntries(ARMS.map((arm) => [arm, gradeArm({ work, arm, opts: options, rows, env })]));
  const table = [];
  for (const entry of rows) {
    for (const arm of ARMS) {
      const result = entry[arm];
      const grade = grades[arm].grade?.[entry.instance] ?? null;
      if (!result.ok) table.push({ instance: entry.instance, arm, result: 'unresolved', patchApply: 'not run', usd: result.usd, toolCalls: result.toolCalls, input: result.input, output: result.output, wallMs: result.wallMs, note: result.reason });
      else if (grade) table.push({ instance: entry.instance, arm, ...grade, usd: result.usd, toolCalls: result.toolCalls, input: result.input, output: result.output, wallMs: result.wallMs, note: grade.patchApply === 'failed' ? 'the grader reported an evaluation error (a patch that did not apply or failing tests)' : grade.patchApply === 'no patch' ? 'the arm produced no change' : '' });
      else table.push({ instance: entry.instance, arm, result: 'unresolved', patchApply: 'unknown', usd: result.usd, toolCalls: result.toolCalls, input: result.input, output: result.output, wallMs: result.wallMs, note: grades[arm].error ? `grading failed: ${grades[arm].error}` : 'the grader reported no result' });
    }
  }
  // Per-step efforts: the run records' own bindings, else what the throwaway release's rendered workflows run each node at.
  const bound = [...new Set(rows.flatMap((entry) => entry.harness.bindings ?? []))].sort();
  const steps = bound.length ? bound : rows.map((entry) => releaseSteps(entry.harness.project, { provider: choice.provider, model: choice.model, effort: harnessEffort })).find((s) => s.length) ?? [];
  const cap = rows.find((entry) => typeof entry.direct.cap === 'number')?.direct.cap ?? NEW_PROJECT_LIMITS.runUsd;
  const running = builderIdentity().version;
  const report = writeReport({ work, ids, rows: table, choice, effort, cap, hbVersion: options.hb === undefined ? running : (hbVersionOf(hb, env) ?? running), runningVersion: running, releaseId: release ? (readActive(project).release ?? null) : null, dataset: options.datasetFile ?? options.dataset, steps, check: throwawayCheck(rows) });
  return { report, rows: table };
}
