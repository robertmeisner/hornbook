// One command runs a resumable public-benchmark comparison and writes its report. The same instances are solved
// once by a plain Claude Code session (the direct arm) and once through the harness (the harness arm), both patches are
// graded by the official SWE-bench harness, and one Markdown report holds the per-instance results and aggregates.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gone, runEnv } from './archon.mjs';
import { pluginsRefused, refusalCause, runCause } from './bench-outside-cause.mjs';
import { comparePairs, selectTasks } from './bench-stats.mjs';
import { localRemotePath, NEW_PROJECT_LIMITS } from './edit.mjs';
import { countStep } from './evidence.mjs';
import { HB_VAR, claudeConfig, folderInForce, trustFolder } from './claude-config.mjs';
import { builderIdentity, compiled, startEnv } from './identity.mjs';
import { EFFORTS, MODELS_FILE, parseNodes } from './models.mjs';
import { checkAccounts } from './manifest.mjs';
import { profileFolder } from './provider-profiles.mjs';
import { manifestPath, statePath, workflowLayout } from './names.mjs';
import { readActive, releasePath, surfaceDrift } from './project.mjs';
import { reconcileStream } from './trial.mjs';
import { bareFileName, exists, readJson, walk, writeJson, writeJsonAtomic } from './util.mjs';

// The throwaway project's synthetic actor: it is every role of its task, and its decisions are recorded by the real
// commands as automated benchmark approvals, never as a person's.
export const BENCH_ACTOR = 'claude:bench';
const SETUP_MESSAGE = 'bench setup';
const APPROVAL = 'Automated benchmark approval: claude:bench holds every role of this throwaway task, so hb records the decision; no person decided it.';
// The throwaway project's spend limits, the figures the hand runs used (owner instruction 2026-11-22: raise the limits
// on hb): a new project's stepUsd 5 stops a groom's draft step long before it finishes.
export const BENCH_LIMITS = { stepUsd: 50, runUsd: 150, dayUsd: 300 };
// The throwaway project's check. Every build and integration gate runs the project's checks, so it needs one, but the
// instance repository's own checks can fail at its base commit (pytest's Python 2 example fails a whole-checkout syntax
// check) and they are not this comparison's gate: the official grader judges both patches. A trivial check always
// passes and keeps integration's host re-check runnable; a checks: none release cannot integrate by design.
export const BENCH_CHECK = 'python3 -c "pass"';
const DESCRIPTION_BEGIN = '<!-- SECTION:DESCRIPTION:BEGIN -->';
const DESCRIPTION_END = '<!-- SECTION:DESCRIPTION:END -->';
const ARMS = ['harness', 'direct'];
const STEPS = ['groom', 'build', 'review', 'other'];
const BATCH_FILE = 'batch.json';
const BATCH_LOCK = '.bench.lock';
const BATCH_CLAIMS = '.bench-claims';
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
  if (res.code !== 0) return null;
  return res.stdout.split('\n').map((l) => l.trim()).find((l) => /^hb \S+/.test(l)) ?? null;
}

// --model is <provider>/<model>; the release names both when the option does not. The direct arm is Claude Code only, so
// any other provider is refused unless the caller runs no direct arm (anyProvider, DH-1962).
export function chooseModel(model, release, { anyProvider = false } = {}) {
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
  if (provider !== 'claude' && !anyProvider) fail(`bench compares through Claude Code only, so provider ${provider} cannot run the direct arm; pass --model claude/<model>`);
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
  if (out.code !== 0 && !allowFail) {
    throw Object.assign(new Error(`${path.basename(argv[0])} ${argv.slice(1, 2).join(' ')} exited ${out.code}: ${oneLine(out.stderr) || oneLine(out.stdout) || 'no message'}`), { stderr: out.stderr });
  }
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
    const ids = instanceList(opts.instances);
    if (!ids.length) fail('bench --instances needs at least one instance id');
    for (const id of ids) if (!byId.has(id)) fail(`bench does not know instance id ${id} in ${label}`);
    return ids;
  }
  if (!/^[1-9]\d*$/.test(String(opts.sample))) fail(`bench --sample needs a positive whole number, not "${opts.sample}"`);
  const n = Number(opts.sample);
  if (n > byId.size) fail(`bench cannot sample ${n} instances from a dataset of ${byId.size}`);
  const ids = [...byId.keys()];
  return opts.seed === undefined ? ids.sort().slice(0, n) : selectTasks(ids, n, opts.seed);
}

// The project the command runs in: its release supplies the default provider, model and effort.
export function projectRelease(project) {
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

export function harnessStep(workflow, node) {
  if (workflow === 'hornbook-groom') return 'groom';
  if (workflow === 'hornbook-task') {
    const step = node.replace(/-r\d+$/, '');
    if (step === 'implement' || step === 'fix') return 'build';
    if (step === 'review') return 'review';
  }
  if (workflow === 'hornbook-recheck' || workflow === 'hornbook-adjudicate') return 'review';
  // A conflict resolution is build work on the task branch (DH-1360).
  if (workflow === 'hornbook-conflict') return 'build';
  return 'other';
}

// Cost, tokens, tool calls and per-step bindings of the runs an arm started, from the throwaway project's
// own run records; a value no record holds stays null rather than being guessed.
// The run records of the runs an arm started, read through the throwaway project's runs.jsonl; a run without a
// readable record is left out. Exported for hb bench-replay run (DH-1448).
export function runRecords(project, runIds) {
  if (!runIds.length) return [];
  let lines;
  try { lines = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
  const records = [];
  for (const id of runIds) {
    const line = lines.filter((l) => l?.run === id).at(-1);
    if (!line?.artifacts) continue;
    try { records.push(readJson(path.join(path.resolve(project, line.artifacts), 'run-record.json'))); } catch { /* no record */ }
  }
  return records;
}

function runEvidence(project, runIds) {
  const evidence = { usd: null, input: null, output: null, toolCalls: null, bindings: [], nodes: [] };
  const records = runRecords(project, runIds);
  if (!records.length) return evidence;
  evidence.usd = sumKnown(records.map((r) => r.costUsd));
  evidence.input = sumKnown(records.map((r) => r.tokens?.run?.input));
  evidence.output = sumKnown(records.map((r) => r.tokens?.run?.output));
  // A step a run filled from its session transcript is not bench evidence, so bench reports the same nodes as before (DH-1277).
  evidence.nodes = records.flatMap((r) => (r.tokens?.nodes ?? [])
    .filter((n) => typeof n?.node === 'string' && !n.includedIn && n.use === 'reported' && n.via !== 'transcript')
    .map(({ node, input, output, costUsd }) => ({ step: harnessStep(r.workflow, node), input, output, costUsd })));
  evidence.toolCalls = sumKnown(records.flatMap((r) => Object.values(r.stepUsage ?? {}).map((s) => (Number.isInteger(s?.toolCalls) ? s.toolCalls : null))));
  evidence.bindings = stepBindings(records);
  return evidence;
}

// The git work tree a folder (or its nearest existing parent) is inside; null when it is outside every checkout.
export function insideCheckout(dir, env) {
  let at = path.resolve(dir);
  while (!exists(at) && path.dirname(at) !== at) at = path.dirname(at);
  const top = git(['rev-parse', '--show-toplevel'], { cwd: at, env, allowFail: true });
  return top.code === 0 ? top.stdout.trim() : null;
}

export function manifestCap(dir) {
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
// A setup (hb bench-replay run, DH-1962) is { profile: { id, definition } } or { models: text }, with the providers it names:
// the profile is copied in as the only allowed one, or the models text replaces the shared mapping, and its providers
// join agents.
function rewriteManifest(dir, { provider, model, effort, keepChecks, setup }) {
  const file = manifestPath(dir);
  let manifest;
  try { manifest = readJson(file); } catch (e) { fail(`bench cannot read the throwaway manifest ${file}: ${e.message}`); }
  if (!keepChecks) manifest.checks = { test: BENCH_CHECK };
  manifest.archon = { provider, model, effort };
  manifest.limits = { ...(manifest.limits ?? {}), ...BENCH_LIMITS };
  delete manifest.modelSet;
  if (setup?.profile) manifest.providerProfiles = { profiles: { [setup.profile.id]: setup.profile.definition }, allowed: [setup.profile.id] };
  if (setup) manifest.agents = [...new Set([...(manifest.agents ?? ['claude', 'codex']), ...setup.providers])];
  writeJson(file, manifest);
  const mapping = path.join(dir, MODELS_FILE);
  if (exists(mapping)) fs.rmSync(mapping);
  fs.writeFileSync(mapping, setup?.models ?? `# hb bench: every AI step runs the comparison's shared model; each step keeps its own effort.\ndefault: ${provider}/${model}\n`);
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

// An overlay folder in the hb ablate plan variant shape (DH-1657): files/ is copied over a repository and each path in
// variant.json's removed is deleted. Read before any arm starts, so a malformed folder stops the call before it spends.
export function readOverlay(dir) {
  if (!exists(dir) || !fs.statSync(dir).isDirectory()) fail(`the overlay folder ${dir} does not exist`);
  if (exists(path.join(dir, 'files', '.git'))) fail(`the overlay folder ${dir} holds files/.git; an overlay may not replace the repository's Git folder`);
  let meta;
  try { meta = readJson(path.join(dir, 'variant.json'), {}); } catch (e) { fail(`cannot read ${path.join(dir, 'variant.json')}: ${e.message}`); }
  const removed = meta?.removed ?? [];
  // Each removed path stays inside the repository and out of its Git folder.
  const unsafe = (rel) => typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.split(/[\\/]/).some((part) => part === '..' || part === '.git');
  if (!Array.isArray(removed) || removed.some(unsafe)) fail(`${path.join(dir, 'variant.json')}: removed must list relative paths inside the repository`);
  return removed;
}

export function applyOverlay(overlay, dir) {
  const removed = readOverlay(overlay);
  if (exists(path.join(overlay, 'files'))) fs.cpSync(path.join(overlay, 'files'), dir, { recursive: true });
  for (const rel of removed) fs.rmSync(path.join(dir, rel), { recursive: true, force: true });
}

// The overlay of a harness-kind arm goes in after hb apply and before the setup commit. It may not change the installed
// surface (the install ledger is never edited, so the run gates would refuse it): a drift entry the overlay added stops
// the whole replay run, not only this arm. Drift there before the overlay is not the overlay's and is left to the gates.
function overlayThrowaway(overlay, dir) {
  const key = (d) => `${d.kind} ${d.rel}`;
  const before = new Set(surfaceDrift(dir).map(key));
  applyOverlay(overlay, dir);
  const added = surfaceDrift(dir).map(key).filter((k) => !before.has(k));
  if (added.length) {
    throw Object.assign(new Error(`bench: the overlay ${overlay} changes the harness's installed surface, which an arm may not change: ${added.join(', ')}`), { stopsRun: true });
  }
}

// A throwaway project delivers one task card through the real route (groom, READY, claim, build, integrate). checkout()
// prepares dir with main at base; the setup is then committed as the pre-task main, so the patch, the diff from the setup
// commit to the integrated head, never holds it. keepChecks keeps the project's own checks in place of BENCH_CHECK; an
// overlay folder goes in before the setup commit (DH-1657), and an armSetup as rewriteManifest takes it before hb apply; a
// profile setup's launches name it (DH-1962). Returns the arm, the runs it started, the integrated head and the outside
// cause that kept the arm from running, or null (DH-2929).
// Exported for hb bench-replay run (DH-1448).
export function deliverThrowaway({ dir, checkout, label, title, description, hb, env, choice, harnessEffort, keepChecks = false, overlay = null, armSetup = null }) {
  const arm = { ok: false, reason: null, patch: null, project: dir, usd: null, input: null, output: null, toolCalls: null, bindings: [], nodes: [] };
  const runIds = [];
  let setup = null;
  let head = null;
  let outside = null;
  let untrust = null;
  try {
    checkout();
    // Claude loads the workflow plugins only in a trusted folder, and no one is there to accept the prompt, so the arm
    // trusts its own throwaway project for as long as it runs (DH-1178).
    // shortcut: the folder follows the manifest's provider, not the built release's steps, so a DeepSeek arm with
    // HB_CLAUDE_CONFIG_DIR set trusts in that folder while its runs read the ambient or default one; upgrade if benched.
    const accounts = armSetup?.profile?.definition.accounts;
    if (accounts !== undefined) checkAccounts(accounts, armSetup.profile.id, message => { throw new Error(message); });
    const folder = accounts?.claude?.claudeConfigDir;
    untrust = trustFolder(folder ? { dir: profileFolder(folder, env), source: HB_VAR } : claudeConfig({ provider: choice.provider }, env) ?? folderInForce(env), env, dir);
    // A local bare that an earlier attempt at this same path left behind still holds its last setup, so hb init's first
    // push would be refused as a non-fast-forward. Move its main to this attempt's base commit first, as a fresh bare
    // starts; the bare is keyed by this path, so it belongs to this throwaway project and no other.
    const bare = localRemotePath(dir);
    if (exists(bare)) git(['push', '--quiet', '--force', bare, 'main:main'], { cwd: dir, env });
    const hbCall = (...args) => execute([...hbArgv(hb), ...args], { cwd: dir, env });
    hbCall('init', '--local-remote', '--as', BENCH_ACTOR);
    rewriteManifest(dir, { provider: choice.provider, model: choice.model, effort: harnessEffort, keepChecks, setup: armSetup });
    const applied = parseJson(hbCall('apply', '--json', '--as', BENCH_ACTOR).stdout, 'hb apply');
    if (overlay) overlayThrowaway(overlay, dir);
    git(['add', '-A'], { cwd: dir, env });
    // The release's files can sit under the instance repository's own ignore rules (pytest ignores any bin/), which
    // `git add -A` leaves out; hb apply names them, and the release folder, so they are forced in and HEAD is runnable.
    const forced = [...new Set([...(applied.setup?.ignored ?? []), ...(applied.setup?.release ? [applied.setup.release] : [])])];
    if (forced.length) git(['add', '-f', '--', ...forced.map((rel) => `:(literal)${rel}`)], { cwd: dir, env });
    git(['commit', '--quiet', '-m', `${SETUP_MESSAGE}: ${label}`], { cwd: dir, env });
    git(['push', '--quiet', 'origin', 'main'], { cwd: dir, env });
    setup = git(['rev-parse', 'HEAD'], { cwd: dir, env }).stdout.trim();
    const created = parseJson(hbCall('task', 'new', title, '--po', BENCH_ACTOR, '--owner', BENCH_ACTOR, '--coordinator', BENCH_ACTOR, '--implementer', BENCH_ACTOR, '--channel', APPROVAL, '--json', '--as', BENCH_ACTOR).stdout, `hb task new ${label}`);
    const id = created.id;
    if (typeof id !== 'string' || !id) fail('bench: hb task new named no task id');
    const shown = parseJson(hbCall('task', 'show', id, '--json').stdout, `hb task show ${id}`);
    editDescription(dir, shown.file, description);
    hbCall('task', 'save', id, '--as', BENCH_ACTOR);
    // hb run refuses --profile with --wait, so only the launches name the profile.
    const profile = armSetup?.profile ? ['--profile', armSetup.profile.id] : [];
    const started = (workflow, ...extra) => {
      const run = parseJson(hbCall('run', workflow, ...extra, ...profile, '--as', BENCH_ACTOR).stdout, `hb run ${workflow}`).run;
      if (typeof run !== 'string' || !run) fail(`bench: hb run ${workflow} named no run id`);
      runIds.push(run);
      return run;
    };
    // A paused run exits 0 too, so only a passed verdict lets the arm go on.
    const wait = (run, workflow) => {
      const res = execute([...hbArgv(hb), 'run', '--wait', run, '--as', BENCH_ACTOR], { cwd: dir, env, allowFail: true });
      const body = parseObject(res.stdout) ?? {};
      if (res.code === 0 && body.verdict === 'passed') return;
      outside = runCause(body, runRecords(dir, [run])[0]);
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
    head = git(['rev-parse', 'origin/main'], { cwd: dir, env }).stdout.trim();
    arm.patch = git(['diff', setup, head], { cwd: dir, env }).stdout;
    arm.ok = true;
  } catch (e) {
    if (e.stopsRun) throw e;
    outside ??= refusalCause(e.stderr);
    arm.reason = oneLine(e.message);
  } finally {
    untrust?.();
  }
  Object.assign(arm, runEvidence(dir, runIds));
  return { arm, runIds, head, outside };
}

// One harness arm: a disposable project cloned at the instance's base commit, delivered as above.
function runHarnessArm({ attempt, instance, hb, env, choice, harnessEffort }) {
  const dir = path.join(attempt, 'harness');
  const checkout = () => {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git(['clone', '--quiet', repoUrl(instance.repo), dir], { env });
    git(['remote', 'remove', 'origin'], { cwd: dir, env });
    git(['switch', '--quiet', '-C', 'main', instance.base_commit], { cwd: dir, env });
  };
  const title = `${instance.instance_id}: ${firstLine(instance.problem_statement).slice(0, 120)}`;
  return deliverThrowaway({ dir, checkout, label: instance.instance_id, title, description: instance.problem_statement, hb, env, choice, harnessEffort }).arm;
}

// One direct arm: a single headless Claude Code session in its own clone at the base commit, hard-capped by the
// throwaway project's runUsd and allowed to edit that clone (a headless session cannot answer a permission prompt, so
// without acceptEdits its edits are denied and the arm produces no change). Its stream is kept under the work folder;
// cost and tokens come from its result event and tool calls from its tool_use blocks. checkout() prepares dir at base.
// Exported for hb bench-replay run (DH-1448).
export function directSession({ dir, checkout, base, prompt, streamFile, harnessDir, env, choice, effort, harnessEffort, cap }) {
  const arm = { ok: false, reason: null, patch: null, usd: null, input: null, output: null, toolCalls: null, cap };
  try {
    checkout();
    const argv = ['claude', '-p', '--model', choice.model, '--output-format', 'stream-json', '--verbose', '--effort', effort, '--max-budget-usd', String(cap), '--permission-mode', 'acceptEdits', prompt];
    // The direct session carries the throwaway release's environment rewrite, exactly as the harness runs do, so a shared
    // DeepSeek model gets its route and key. A harness arm that failed before hb apply built no release; the mapping bench
    // wrote into the throwaway manifest stands in, since the route follows the model the session runs, not the build.
    const archon = { provider: choice.provider, model: choice.model, effort: harnessEffort };
    const built = throwawayRelease(harnessDir, archon);
    const models = Object.keys(built?.archon?.models ?? {}).length ? built.archon.models : { bench: { direct: { provider: choice.provider, model: choice.model } } };
    const directEnv = runEnv({ ...built, archon: { ...(built?.archon ?? archon), models } }, env);
    const res = execute(argv, { cwd: dir, env: directEnv, allowFail: true });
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
    arm.patch = git(['diff', '--cached', base], { cwd: dir, env }).stdout;
    arm.ok = true;
  } catch (e) {
    arm.reason = oneLine(e.message);
  }
  return arm;
}

function runDirectArm({ attempt, instance, harnessDir, env, choice, effort, harnessEffort, cap }) {
  const dir = path.join(attempt, 'direct');
  const checkout = () => {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git(['clone', '--quiet', repoUrl(instance.repo), dir], { env });
    git(['remote', 'remove', 'origin'], { cwd: dir, env });
    git(['checkout', '--quiet', instance.base_commit], { cwd: dir, env });
  };
  const prompt = `You are given a software issue in this repository. Plan the change first, then implement it.\n\nInstance: ${instance.instance_id}\n\nProblem statement:\n${instance.problem_statement}\n`;
  return directSession({
    dir, checkout, base: instance.base_commit, prompt, streamFile: path.join(attempt, 'direct-stream.jsonl'), harnessDir, env, choice, effort, harnessEffort, cap,
  });
}

function readGradeJson(file) {
  try { return readJson(file); } catch { return null; }
}

// Grade one patch in the instance's folder so the grader's relative logs follow the attempt.
function gradeArm({ dir, arm, id, patch, opts, env }) {
  const model = `hb-bench-${arm}`;
  const runId = `${model}-${randomUUID()}`;
  const file = path.join(dir, `predictions-${arm}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify({ instance_id: id, model_name_or_path: model, model_patch: patch ?? '' })}\n`);
  const reportDir = path.join(dir, `grade-${arm}`);
  fs.mkdirSync(reportDir, { recursive: true });
  const argv = ['python3', '-m', 'swebench.harness.run_evaluation',
    ...(opts.dataset !== undefined ? ['--dataset_name', opts.dataset] : ['--dataset_path', opts.datasetFile]),
    '--predictions_path', file, '--report_dir', reportDir, '--run_id', runId,
    '--max_workers', '1', '--instance_ids', id];
  const res = execute(argv, { cwd: dir, env, allowFail: true });
  if (res.code !== 0) return { error: `the grader exited ${res.code}: ${oneLine(res.stderr) || oneLine(res.stdout) || 'no message'}` };

  const reports = fs.readdirSync(reportDir).filter((f) => f.endsWith('.json'));
  const summary = reports.map((name) => readGradeJson(path.join(reportDir, name)))
    .find((r) => r && ['resolved_ids', 'unresolved_ids', 'error_ids', 'empty_patch_ids', 'infra_failure_ids'].some((key) => Array.isArray(r[key])));
  if (!summary) return { error: 'the grader wrote no report' };

  const detail = readGradeJson(path.join(dir, 'logs', 'run_evaluation', runId, model, id, 'report.json'))?.[id];
  const has = (key) => Array.isArray(summary[key]) && summary[key].includes(id);
  if (has('infra_failure_ids') || detail?.infra_failure === true) return { error: 'the grader reported an infrastructure failure' };
  const failures = detail?.tests_status?.PASS_TO_PASS?.failure;
  const passToPass = Array.isArray(failures) ? failures.length : null;
  if (has('resolved_ids')) return { result: 'resolved', patchApply: 'applied', passToPass };
  if (has('error_ids')) return { result: 'unresolved', patchApply: detail?.patch_successfully_applied ? 'applied' : 'failed', passToPass };
  if (has('empty_patch_ids')) return { result: 'unresolved', patchApply: 'no patch', passToPass };
  if (has('unresolved_ids')) return { result: 'unresolved', patchApply: 'applied', passToPass };
  return { error: 'the grader reported no result for this instance' };
}

function aggregate(rows, arm) {
  const mine = rows.filter((row) => row.arm === arm);
  const total = mine.length;
  const resolved = mine.filter((row) => row.result === 'resolved').length;
  const usd = sumKnown(mine.map((row) => row.usd));
  return {
    total, resolved,
    rate: total ? resolved / total : null,
    wilson: wilson(resolved, total),
    regressions: mine.filter((row) => row.passToPass > 0).length,
    input: sumKnown(mine.map((row) => row.input)),
    output: sumKnown(mine.map((row) => row.output)),
    costPerTask: usd !== null && total ? usd / total : null,
    costPerResolved: resolved > 0 && usd !== null ? usd / resolved : null,
  };
}

const plain = (v, digits) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'n/a');
const whole = (v) => (Number.isInteger(v) ? String(v) : 'n/a');
const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

// Read back the declaration the throwaway project actually carries.
function throwawayCheck(dir) {
  try {
    const checks = readJson(manifestPath(dir), {}).checks;
    if (checks && typeof checks === 'object' && Object.keys(checks).length) return Object.values(checks).join('; ');
  } catch { /* no manifest */ }
  return null;
}

// An arm refused because the workflow plugins were not ready (pluginsRefused) is reported as an infrastructure refusal and
// leaves the paired counts (DH-1178).
function resultRows(entries) {
  return entries.flatMap((entry) => ARMS.map((arm) => {
    const { ok, reason, usd, toolCalls, input, output } = entry[arm];
    const grade = entry.grades[arm];
    const row = { instance: entry.instance, arm, usd, toolCalls, input, output };
    if (!ok) return { ...row, result: 'unresolved', patchApply: 'not run', note: pluginsRefused(reason) ? `infrastructure refusal: ${reason}` : reason };
    if (grade.error) return { ...row, result: 'unresolved', patchApply: 'unknown', note: `grading failed: ${grade.error}` };
    const note = grade.patchApply === 'failed' ? 'the grader reported an evaluation error (a patch that did not apply or failing tests)'
      : grade.patchApply === 'no patch' ? 'the arm produced no change' : '';
    return { ...row, ...grade, note };
  }));
}

function pairedLine(entries, seed) {
  const counts = { both: 0, harness: 0, direct: 0, neither: 0 };
  const attempts = Object.fromEntries(entries.map((entry) => {
    const outcome = (arm) => {
      if (!entry[arm].ok) return pluginsRefused(entry[arm].reason) ? { status: 'infrastructure-failure', reason: entry[arm].reason } : { status: 'agent-failure' };
      const grade = entry.grades[arm];
      if (grade.error) return { status: 'infrastructure-failure', reason: grade.error };
      return { status: 'scored', success: grade.result === 'resolved' };
    };
    const harness = outcome('harness'), plain = outcome('direct');
    if (harness.status !== 'infrastructure-failure' && plain.status !== 'infrastructure-failure') {
      if (harness.success && plain.success) counts.both++;
      else if (harness.success) counts.harness++;
      else if (plain.success) counts.direct++;
      else counts.neither++;
    }
    return [entry.instance, { harness, plain }];
  }));
  const paired = comparePairs(entries.map((e) => e.instance), attempts, seed ?? 'hb-bench');
  const points = (n) => (n * 100).toFixed(2);
  const difference = paired.mean === null ? 'n/a' : `${points(paired.mean)} pp`;
  const interval = paired.interval95 ? `${paired.interval95.map(points).join(' to ')} pp` : 'n/a';
  const verdict = paired.inconclusive ? 'inconclusive' : paired.mean > 0 ? 'harness ahead' : 'direct ahead';
  return `- Paired: both ${counts.both}, harness only ${counts.harness}, direct only ${counts.direct}, neither ${counts.neither}, excluded ${paired.excludedCount}; harness-minus-direct difference ${difference} (95% interval ${interval}); ${verdict}`;
}

function writeReport({ work, ids, rows, entries, seed, choice, effort, cap, hbVersion, runningVersion, releaseId, dataset, steps, check }) {
  const nodes = entries.flatMap((entry) => entry.harness.nodes);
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
    ...(seed !== undefined ? [`- Seed: ${seed}`] : []),
    `- Saved results: ${entries.length}/${ids.length}`,
    '- Subscription costs are list prices.',
    pairedLine(entries, seed),
    '', '## Per-instance results', '',
    '| Instance | Arm | Result | Patch apply | PASS_TO_PASS failures | Cost (USD) | Tool calls | Input tokens | Output tokens | Note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| ${[cell(row.instance), row.arm, row.result, row.patchApply, whole(row.passToPass), plain(row.usd, 4), whole(row.toolCalls), whole(row.input), whole(row.output), cell(row.note ?? '')].join(' | ')} |`),
    '', '## Aggregates', '',
    '| Arm | Resolved | Resolved rate | 95% Wilson interval | Regressions | Input tokens | Output tokens | Cost per task (USD) | Cost per resolved task (USD) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...ARMS.map((arm) => {
      const a = aggregate(rows, arm);
      return `| ${[arm, `${a.resolved}/${a.total}`, a.rate === null ? 'n/a' : `${Math.round(a.rate * 100)}%`, a.wilson ? `${Math.round(a.wilson[0] * 100)}–${Math.round(a.wilson[1] * 100)}%` : 'n/a', a.regressions, whole(a.input), whole(a.output), plain(a.costPerTask, 4), plain(a.costPerResolved, 4)].join(' | ')} |`;
    }),
    '',
    '| Harness steps | Input tokens | Output tokens | Cost (USD) |',
    '| --- | --- | --- | --- |',
    ...STEPS.map((step) => {
      const group = nodes.filter((node) => node.step === step);
      const sum = (field) => sumKnown(group.map((node) => node[field]));
      return `| ${step} | ${whole(sum('input'))} | ${whole(sum('output'))} | ${plain(sum('costUsd'), 4)} |`;
    }),
    '',
    `This comparison covers ${entries.length} instance${entries.length === 1 ? '' : 's'} and does not produce an official leaderboard result comparable with official SWE-bench submissions.`,
    '',
  ].join('\n');
  const file = path.join(work, 'report.md');
  fs.writeFileSync(file, text);
  return file;
}

function requireTools(env) {
  const python = execute(['python3', '-c', 'import swebench'], { env, allowFail: true });
  if (python.code !== 0) fail('bench needs python3 with the swebench package: run: python3 -m pip install swebench');
  const docker = execute(['docker', 'info'], { env, allowFail: true });
  if (docker.code !== 0) fail('bench needs Docker reachable through docker info: start Docker, then run hb bench again');
  const which = process.platform === 'win32' ? 'where' : 'which';
  const claude = execute([which, 'claude'], { env, allowFail: true });
  if (claude.code !== 0 || !claude.stdout.trim()) fail('bench needs the Claude Code CLI on PATH for the direct arm: install claude and sign in');
}

const instanceList = (value) => [...new Set(String(value).split(',').map((s) => s.trim()).filter(Boolean))];
const hbPath = (value) => /[\\/]/.test(value) ? path.resolve(value) : value;

function givenSettings(options) {
  return {
    dataset: options.dataset,
    'dataset-file': options.datasetFile === undefined ? undefined : path.resolve(options.datasetFile),
    instances: options.instances === undefined ? undefined : instanceList(options.instances).join(','),
    sample: options.sample === undefined ? undefined : String(options.sample),
    seed: options.seed,
    model: options.model,
    effort: options.effort,
    hb: options.hb === undefined ? undefined : hbPath(options.hb),
  };
}

function resumeSettings(saved, given) {
  const next = { ...saved };
  for (const [key, value] of Object.entries(given)) {
    if (value === undefined || value === saved[key]) continue;
    // A seeded rank permits extending the saved prefix. Selection verifies the actual prefix before saving it.
    if (key === 'sample' && saved.seed && /^[1-9]\d*$/.test(value) && Number(value) > Number(saved.sample)) {
      next.sample = value;
    } else {
      fail(`bench --resume: --${key} was saved as ${JSON.stringify(saved[key]) ?? 'unset'}, given ${JSON.stringify(value)}`);
    }
  }
  return next;
}

function checkFolders(ids) {
  const folders = ids.map(folderOf);
  if (new Set(folders.map((f) => f.toLowerCase())).size !== ids.length) fail('bench: two selected instance ids name one work folder');
  for (const folder of folders) {
    if (!bareFileName(folder) || [BATCH_FILE, BATCH_LOCK, `${BATCH_LOCK}.recover`, BATCH_CLAIMS, 'report.md', 'archon-home'].includes(folder.toLowerCase())) {
      fail(`bench: instance folder "${folder}" is reserved`);
    }
  }
}

function loadResult(dir, id) {
  const file = path.join(dir, 'result.json');
  const result = readJson(file, null);
  if (result === null && !exists(file)) return null;
  if (result?.instance !== id || ARMS.some((arm) => typeof result[arm]?.ok !== 'boolean'
      || (result[arm].ok && !result.grades?.[arm]?.result && !result.grades?.[arm]?.error))) {
    fail(`bench: invalid saved result in ${file}`);
  }
  return result;
}

function runInstance({ dir, work, instance, settings, env, choice, print, archived, resume }) {
  const id = instance.instance_id;
  const prefix = `${folderOf(id)}.interrupted-`;
  const interrupted = resume && exists(dir);
  if (interrupted) fs.renameSync(dir, path.join(work, prefix + randomUUID()));
  // The harness's local bare origin is keyed by its path. An interrupted attempt may still own that origin.
  const retry = interrupted || archived.has(folderOf(id));
  const attempt = retry ? path.join(dir, `attempt-${randomUUID()}`) : dir;
  const armEnv = retry ? { ...env, ARCHON_HOME: path.join(attempt, 'archon-home') } : env;
  fs.mkdirSync(dir);
  fs.mkdirSync(armEnv.ARCHON_HOME, { recursive: true });

  const { hb, effort, harnessEffort } = settings;
  print?.(`bench: ${id}: harness arm`);
  const harness = runHarnessArm({ attempt, instance, hb, env: armEnv, choice, harnessEffort });
  if (!harness.ok) print?.(`bench: ${id}: harness arm unresolved: ${harness.reason}`);
  harness.check = throwawayCheck(harness.project);
  if (!harness.bindings.length) harness.renderedSteps = releaseSteps(harness.project, { ...choice, effort: harnessEffort });
  print?.(`bench: ${id}: direct arm`);
  const direct = runDirectArm({
    attempt, instance, harnessDir: harness.project, env: armEnv, choice, effort, harnessEffort, cap: manifestCap(harness.project),
  });
  if (!direct.ok) print?.(`bench: ${id}: direct arm unresolved: ${direct.reason}`);
  const arms = { harness, direct };
  const opts = { dataset: settings.dataset, datasetFile: settings['dataset-file'] };
  const grades = Object.fromEntries(ARMS.filter((arm) => arms[arm].ok)
    .map((arm) => [arm, gradeArm({ dir, arm, id, patch: arms[arm].patch, opts, env: armEnv })]));
  const result = { instance: id, ...arms, grades };
  writeJsonAtomic(path.join(dir, 'result.json'), result);
  return result;
}

export function withBatchClaim(work, run) {
  const hostname = os.hostname();
  const host = Buffer.from(hostname).toString('hex');
  const claims = path.join(work, BATCH_CLAIMS);
  const name = `${host}.${process.pid}.${randomUUID()}`;
  const mine = path.join(claims, name);
  const refuse = (detail) => fail(`bench: work folder ${work} is already in use; ${detail}`);
  fs.mkdirSync(claims, { recursive: true });
  fs.mkdirSync(mine);
  try {
    // Publish before checking peers. A later claimant sees the earlier one while it holds the work folder.
    for (const peer of fs.readdirSync(claims)) {
      if (peer === name) continue;
      const [peerHost, pid] = peer.split('.');
      if (peerHost !== host || !gone(Number(pid))) refuse(`check claim ${path.join(claims, peer)} before resuming`);
    }
    // Earlier builds left a PID-only recovery marker. Preserve both records and require local evidence of absence.
    for (const suffix of ['', '.recover']) {
      const file = path.join(work, BATCH_LOCK + suffix);
      let owner;
      try { owner = readJson(file); } catch (err) {
        if (err.code === 'ENOENT') continue;
        refuse(`cannot read ${file}; verify its owner before resuming`);
      }
      const stale = suffix && typeof owner === 'number' ? gone(owner) : owner?.host === hostname && gone(owner.pid);
      if (!stale) refuse(`check lock ${file} before resuming`);
    }
    return run();
  } finally {
    fs.rmdirSync(mine);
  }
}

export function bench(project, options = {}) {
  const env0 = options.env ?? process.env;
  if (options.batch !== undefined && (!/^[1-9]\d*$/.test(String(options.batch)) || !Number.isSafeInteger(Number(options.batch)))) {
    fail(`bench --batch needs a positive whole number, not "${options.batch}"`);
  }
  const work = path.resolve(options.work ?? path.join(project, '..', 'bench-work'));
  const tree = insideCheckout(work, env0);
  if (tree) fail(`bench: the work folder ${work} is inside the git work tree ${tree}; --work must be outside every checkout`);
  return withBatchClaim(work, () => runBatch(project, work, options, env0));
}

function runBatch(project, work, options, env0) {
  const batchFile = path.join(work, BATCH_FILE);
  const saved = readJson(batchFile, null);
  if (options.resume && (!saved || saved.schema !== 1 || !Array.isArray(saved.ids) || !saved.ids.length)) {
    fail(`bench --resume needs saved batch settings in ${batchFile}`);
  }

  const given = givenSettings(options);
  const settings = options.resume ? resumeSettings(saved, given) : given;
  if (!options.resume) {
    if ((settings.dataset !== undefined) === (settings['dataset-file'] !== undefined)) fail('bench needs one dataset form: --dataset <name> or --dataset-file <path>');
    if ((settings.instances !== undefined) === (settings.sample !== undefined)) fail('bench needs one instance form: --instances <id>[,<id>] or --sample <n>');
    if (settings.seed !== undefined && (!settings.seed || settings.sample === undefined)) fail('bench --seed needs nonempty text and --sample');
    const release = projectRelease(project);
    const choice = chooseModel(settings.model, release);
    const effort = settings.effort ?? release?.archon?.effort ?? 'high';
    Object.assign(settings, {
      schema: 1, model: `${choice.provider}/${choice.model}`, effort,
      harnessEffort: release?.archon?.effort ?? effort,
      hb: settings.hb ?? (compiled ? process.execPath : path.resolve(process.argv[1])),
      releaseId: release ? readActive(project).release : null,
    });
  }
  const choice = chooseModel(settings.model);
  if (!EFFORTS.includes(settings.effort)) fail(`bench --effort must be one of ${EFFORTS.join(', ')}`);

  const datasetOpts = { dataset: settings.dataset, datasetFile: settings['dataset-file'], instances: settings.instances, sample: settings.sample, seed: settings.seed };
  let byId;
  let ids = settings.ids;
  const extended = options.resume && settings.sample !== saved.sample;
  if (!options.resume || extended) {
    if (!options.resume) requireTools(env0);
    byId = readDataset(datasetOpts, env0);
    ids = selectInstances(datasetOpts, byId);
    if (extended && !saved.ids.every((id, i) => id === ids[i])) fail('bench --resume: the larger sample does not start with the saved instance ids');
  }
  checkFolders(ids);
  if (!options.resume) {
    const priorIds = saved?.schema === 1 && Array.isArray(saved.ids) ? saved.ids : [];
    checkFolders([...new Set(priorIds)]);
    for (const id of new Set([...ids, ...priorIds])) {
      const dir = path.join(work, folderOf(id));
      if (exists(dir)) fail(`bench: ${dir} already holds instance ${id}: choose another --work folder or remove it`);
    }
  }

  const env = { ...env0, ARCHON_HOME: path.join(work, 'archon-home') };
  const hbVersion = hbVersionOf(settings.hb, env);
  if (options.resume && hbVersion !== saved.hbVersion) {
    fail(`bench --resume: hb --version was saved as ${saved.hbVersion}, given ${hbVersion ?? 'unavailable'}`);
  }
  if (!hbVersion) fail(`bench: ${settings.hb} did not report an hb version with --version`);

  const dirOf = (id) => path.join(work, folderOf(id));
  const results = new Map(options.resume ? ids.map((id) => [id, loadResult(dirOf(id), id)]) : []);
  const pending = ids.filter((id) => !results.get(id)).slice(0, options.batch === undefined ? ids.length : Number(options.batch));
  if (options.resume && pending.length) {
    requireTools(env0);
    byId ??= readDataset(datasetOpts, env0);
  }
  for (const id of pending) if (!byId.has(id)) fail(`bench --resume: saved instance ${id} is missing from the dataset`);
  if (!options.resume || extended) writeJsonAtomic(batchFile, { ...settings, ids, hbVersion });
  const archived = new Set(options.resume && pending.length ? fs.readdirSync(work)
    .flatMap((name) => /^(.*)\.interrupted-[0-9a-f-]{36}$/.exec(name)?.[1] ?? []) : []);
  for (const id of pending) {
    const entry = runInstance({
      dir: dirOf(id), work, instance: byId.get(id), settings, env, choice, print: options.print, archived, resume: options.resume,
    });
    results.set(id, entry);
  }

  const entries = ids.map((id) => results.get(id)).filter(Boolean);
  // Prefer the run records' own bindings, then the rendered workflow efforts.
  const bound = [...new Set(entries.flatMap((entry) => entry.harness.bindings))].sort();
  const steps = bound.length ? bound : entries.find((entry) => entry.harness.renderedSteps?.length)?.harness.renderedSteps ?? [];
  const cap = entries[0]?.direct.cap ?? NEW_PROJECT_LIMITS.runUsd;
  const rows = resultRows(entries);
  const report = writeReport({
    work, ids, rows, entries, seed: settings.seed, choice, effort: settings.effort, cap, hbVersion: hbVersion.split(/\s+/)[1],
    runningVersion: builderIdentity().version, releaseId: settings.releaseId, dataset: datasetOpts.datasetFile ?? datasetOpts.dataset,
    steps, check: entries.find((entry) => entry.harness.check)?.harness.check,
  });
  return { report, rows };
}
