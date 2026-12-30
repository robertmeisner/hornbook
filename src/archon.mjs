import { operatorCli, refusal, refusalCode, runSelector, toolVersion, workflowArgs } from './archon-cli.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { uncollected, waitOf } from '../components/backlog/lib/heavy-checks.mjs';
import { fetchRouteBranches, routeBranches, staleRefs, tip as routeLedgerTip } from '../components/backlog/lib/ledger.mjs';
import { harnessGitConfig } from './archon-gitconfig.mjs';
import { STOP_SIGNALS } from '../components/backlog/lib/process-tree.mjs';
import { NO_CHECK } from '../components/backlog/lib/no-checks.mjs';
import { chargeMode, dailyListing, daySpend, releaseLimits, runSpend, spendStop } from './limits.mjs';
import { accounting, checkRunList, renderCosts, renderProfileCosts } from './costs.mjs';
import { runAttribution } from './runs.mjs';
import { fillResumedSteps, transcriptFolderOf } from './transcript-usage.mjs';
import { HB_VAR, claudeConfig, claudeConfigLine, claudeEnv, recordedFolderEnv, removedNote } from './claude-config.mjs';
import { DEEPSEEK, deepseekRelease, keyNeeds } from './models.mjs';
import { continuationProfile } from './provider-profiles.mjs';
import { retryRegistration } from './provider-retry.mjs';
import { clearLeftover, dropEnded, dropRecord, newRecord, recorded } from './registration-record.mjs';
import { ledgerProblems, readActive, readLedger, readRelease, releasePath } from './project.mjs';
import { boundRunMessage } from './run-message-binding.mjs';
import { announceDownloads, enabledTools, installTool, providerPlan, toolInstalled, toolPath, toolSize } from './tools.mjs';
import { exists, git, readJson, run, storeDir, writeJson, writeJsonAtomic } from './util.mjs';
import { ANSWERED_MERGES, answerMerges } from './answer-merges.mjs';
import { ENGINE_DIR, LEGACY_ENGINE, archonBase, boundBin, boundHome, engineHome, engineHomes, isLegacyEngine, keepRunRecords, withArchonHome } from './archon-home.mjs';
import { startEnv } from './identity.mjs';
import { statePath, stateRel, currentWorkflow, sharedWorkflowFile } from './names.mjs';
import { ACTIVE, RUN_ID, lockProcess, spawnGated, startLowered } from './task-launch.mjs';
import { stillWorking } from './progress.mjs';
import { releaseAnchor } from './host.mjs';
import { committedState } from './committed-state.mjs';
import { restoreRelease } from './release-restore.mjs';
import { integrationBranch } from './session.mjs';
import { boundaryStatus } from './step-boundary.mjs';
import { refuseWhileConsoleLive } from './answer-console.mjs';
import { TRYOUT } from './tryout.mjs';
import { withConsoleGuard } from './console-guard.mjs';
import { LIST_MS, allRunsJson, engineListings, listArgs, listEnv, runDetailAt, withRunHome } from './run-listings.mjs';
import { decisionItems, decisionWaitOf, runArtifactsOf } from './run-verify.mjs';
import { appendRunsLine, checkRun, claudeConfigOf, deepseekReader, deepseekSpend, journalLines, lap, launchLine, profileOf, protectedControl, protectedLaunchOf, runBillings, stoppedSpend } from './verdict-recording.mjs';
import { quotaCustodyRefusal, stopOccurrence } from './run-stops.mjs';
import { ledgerTip, runRoute, taskScript } from './task-branch.mjs';
import { messagePointer, recordedFullMessage, releaseFileRoute, restoreMessageFile } from './run-preflight.mjs';
import { continuedEnv } from './run-resume.mjs';
import { ABANDON_EFFECT, abandonAdvice, appendAdvice, releaseCommand } from './run-cancel.mjs';

export function activeRelease(project) {
  const { release } = readActive(project);
  if (!release) throw new Error('no active harness in this project');
  return readJson(path.join(releasePath(project, release), 'release.json'));
}

// The release's declaration that no internal check runs, read from the release copy in the project's state folder and
// never from a run-written artifact. Its own place keeps `checks` null for every consumer, since no check ran.
export function checksNotApplicable(project, releaseId) {
  try {
    const dir = releasePath(project, releaseId);
    if (readJson(path.join(dir, 'release.json'), null)?.checks !== 'none') return null;
    const declaration = readJson(sharedWorkflowFile(dir, 'checks-declaration.json'), null);
    return declaration?.checks === 'none' && typeof declaration.file === 'string' && typeof declaration.line === 'string'
      ? { state: 'not-applicable', file: declaration.file, line: declaration.line } : null;
  } catch { return null; }
}

// The warning a paid refinement or build shows in a project without a check, or none (DH-2874): it starts all the same.
export const noCheckWarnings = (project, releaseId, kind) => (['hornbook-groom', 'hornbook-task'].includes(kind) && checksNotApplicable(project, releaseId) ? [`warning: ${NO_CHECK}`] : []);

// The codex lookup takes over a second on Windows, and the daily spend check makes one Archon call per run of the day,
// so it is done once per process.
let codexBin;

// Archon 0.20.2 starts no run without a user name, and lets only that user cancel it: so it is the account's, the same
// for every agent, never the --as name (DH-2696). A container may run under a number that has no account.
// shortcut: the compiled hb gets "unknown" here (Bun reads USER), look the account up if it must match hb on Node.
function accountName() {
  try { const name = os.userInfo().username.trim(); if (name) return name; } catch { /* a number without an account */ }
  return `uid-${process.getuid?.() ?? 'unknown'}`;
}

// The environment an Archon call gets. `engine` is a release or a pinned version: the selected engine's home is set,
// unless a run's owning route is bound (withArchonHome), which wins. The legacy 0.14.0 keeps the effective base.
export function archonEnv(engine) {
  if (codexBin === undefined) {
    const found = run(process.platform === 'win32' ? 'where' : 'which', ['codex'], { allowFail: true }).stdout.split(/\r?\n/);
    codexBin = (found.find((l) => l.endsWith('.exe')) ?? found[0]).trim();
  }
  // Only hb run --resume hands a run its attempt number (src/detach.mjs); one inherited from a shell never reaches a run.
  const { HB_RESUME_ATTEMPT: _inherited, ...env } = process.env;
  const version = typeof engine === 'string' ? engine : engine?.tools?.archon?.version;
  // With no engine named the environment's own home stands: a supervisor or step started on another engine keeps that
  // engine's store, which deriving the base here would replace with the legacy one (DH-1152).
  const home = boundHome(env) ?? (version ? engineHome(version, env) : env.ARCHON_HOME || archonBase(env));
  const named = [env.ARCHON_USER_ID, env.USER, env.USERNAME].some((name) => name?.trim());
  // Archon's server binds HOST and defaults to every interface; hb's servers stay local unless HOST says otherwise (DH-1672).
  // Archon gives a Claude step 60 s to print its first output; two groom reviewers starting at once on a busy machine
  // miss it, so hb gives three minutes unless the person set the limit (DH-2203).
  return { HOST: '127.0.0.1', ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS: '180000', ...env, ...(named ? {} : { ARCHON_USER_ID: accountName() }), ARCHON_HOME: home, DO_NOT_TRACK: '1', ...(codexBin ? { CODEX_BIN_PATH: codexBin } : {}) };
}

// Archon 0.13.2 has no per-step base URL or key, so a DeepSeek release points the whole Archon process at DeepSeek.
// An applying release whose HB_CLAUDE_CONFIG_DIR is set runs on that Claude config folder instead (src/claude-config.mjs);
// a DeepSeek release is never an applying one, so it keeps its own path below.
// A key variable a mapped step needs (a pick's `key`), or a set's route key, must reach the run: it is judged in the
// environment the run gets, after that folder's removals, whichever workflow is launched.
export function runEnv(release, env, archon = release?.archon) {
  // The run's Archon home follows its pinned engine (DH-1152): only another engine or a bound owning route needs an
  // explicit ARCHON_HOME, so the legacy release keeps the environment the caller gave, reference and all.
  const bound = boundHome(env);
  const version = release?.tools?.archon?.version;
  const plain = !bound && isLegacyEngine(version) ? env : { ...env, ARCHON_HOME: bound ?? engineHome(version, env) };
  // A profiled run passes its own variant's model facts, so its keys and routing are judged for the steps it will run.
  const chosen = claudeEnv(claudeConfig(archon, plain), plain);
  for (const name of keyNeeds(archon?.models, archon?.modelSource).keys()) {
    if (!(chosen.env[name] ?? '').trim()) throw new Error(`${name} is not set; this release runs AI steps that need it. Set it in your environment, not in a file${removedNote(name, chosen.removed)}`);
  }
  if (chosen.env !== plain) return chosen.env;
  if (!deepseekRelease(archon?.models)) return plain;
  const token = (plain[DEEPSEEK.key] ?? '').trim();
  if (!token) throw new Error(`${DEEPSEEK.key} is not set; this release runs every AI step on DeepSeek. Set it in your environment, not in a file`);
  const out = { ...plain, ANTHROPIC_BASE_URL: DEEPSEEK.url, ANTHROPIC_AUTH_TOKEN: token };
  for (const k of ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) out[k] = DEEPSEEK.background;
  for (const k of ['ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete out[k];
  return out;
}

// The folder a launch records and the one line it prints (only when hb chose the folder) for an applying release.
export function claudeLaunch(release, plain, archon = release?.archon) {
  const config = claudeConfig(archon, plain);
  return { config, line: config?.source === HB_VAR ? claudeConfigLine(config, claudeEnv(config, plain).removed) : null };
}

// The Archon environment and Claude config folder of a launch. A launch of a model-free workflow (unbound, see modelFree)
// starts no AI step and its host checks may need the variables, so it keeps the plain environment and prints no folder
// line; it still records the folder in force, like any other launch of an applying release.
export function launchEnv(release, plain, unbound, archon = release?.archon) {
  const claude = unbound ? { config: claudeConfig(archon, plain), line: null } : claudeLaunch(release, plain, archon);
  return { claude, env: unbound ? plain : runEnv(release, plain, archon) };
}

// The charge mode a run of this release records at launch (DH-1180), from the providers the launched workflow's own
// picks name and the environment the run gets. A Pi vendor mapped in another workflow does not mark a Claude run charged;
// a workflow the mapping does not name falls back to the release's own provider.
export function runChargeMode(release, env, workflow) {
  const picks = Object.values(release.archon?.models?.[currentWorkflow(workflow)] ?? {}).map((p) => p?.provider);
  return chargeMode(picks.length ? picks : [release.archon?.provider], env);
}

// hb tools installs only enabled tools, so advising it for a disabled Archon would not help.
export const ARCHON_DISABLED = 'Archon is not installed: the archon component is disabled, so hb tools does not install it';

export function archonBinFor(release) {
  const archon = release.tools?.archon;
  if (!archon) throw new Error('Archon is not installed: the active release pins no Archon tool');
  if (!toolInstalled('archon', archon)) throw new Error(release.components?.archon?.enabled === false ? ARCHON_DISABLED : 'Archon is not installed; run: hb tools');
  return toolPath('archon', archon);
}

export function archonBin(project) {
  return boundBin() ?? archonBinFor(activeRelease(project));
}

// The binary installed for a pinned engine in the tool store, or null. A release pins its asset name, but the selected
// engine of another release may not be active; the version folder holds that engine's one executable.
function installedEngineBin(version) {
  const dir = path.join(storeDir(), 'tools', 'archon', String(version));
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  const pick = files.find((n) => /^archon(?:-|\.)/.test(n)) ?? (files.length === 1 ? files[0] : null);
  return pick ? path.join(dir, pick) : null;
}

export function engineBinFor(project, version) {
  const bound = boundBin();
  if (bound) return bound;
  let active = null;
  try { active = activeRelease(project); } catch { /* no active release: the store may still hold the engine */ }
  if (active && active.tools?.archon?.version === version) {
    try { return archonBinFor(active); } catch { return installedEngineBin(version); }
  }
  return installedEngineBin(version);
}

// DH-1934: the engine home whose workspaces folder holds a folder, with its version and installed binary (null when
// none is installed here), or null when no known home holds it. Archon makes a run's worktree inside its own home.
export function engineOf(project, dir) {
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const holds = (ws) => [path.resolve(ws), real(ws)].some((w) => fold(path.resolve(dir)).startsWith(fold(w + path.sep)));
  const found = engineHomes().find((h) => holds(path.join(h.home, 'workspaces')));
  return found ? { ...found, bin: engineBinFor(project, found.version) } : null;
}

// The home a run's launch line records is asked first, also outside the known homes when its folder exists, and a
// match there settles the route (DH-2185, DH-2334). Otherwise every other known home is checked for ambiguity.
export function runHomeFor(project, runId, { timeout = STATUS_READ_MS } = {}) {
  if (boundBin() && boundHome()) return { home: boundHome(), bin: boundBin(), version: null };
  const homes = engineHomes();
  const recorded = recordedHome(project, runId);
  const known = recorded && homes.find((h) => path.resolve(h.home) === path.resolve(recorded));
  let first = known;
  if (recorded && !known) {
    try { if (fs.statSync(recorded).isDirectory()) first = { home: recorded, version: path.basename(path.dirname(recorded)) === ENGINE_DIR ? path.basename(recorded) : LEGACY_ENGINE }; } catch { /* gone: the known homes decide */ }
  }
  const match = first && runAtHome(project, runId, first.home, first.version, timeout);
  if (match) return match;
  const matches = [];
  for (const { home, version } of homes) {
    if (home === known?.home) continue;
    const found = runAtHome(project, runId, home, version, timeout);
    if (found) matches.push(found);
  }
  if (matches.length > 1) {
    throw new Error(`run ${runId} is recorded in more than one Archon home (${matches.map((m) => m.home).join(', ')}); the owning route is ambiguous, so nothing was read`);
  }
  return matches[0] ?? null;
}

// The Archon home a run's launch line records, or undefined; an unreadable journal leaves discovery to the engines.
export function recordedHome(project, runId) {
  try { return launchLine(project, row => row.run === runId && row.archonHome)?.archonHome; } catch { return undefined; }
}

function runAtHome(project, runId, home, version, timeout) {
  const bin = engineBinFor(project, version);
  if (!bin) return null;
  const detail = archonTry(bin, project, ['workflow', 'get', runId, '--verbose', '--json'], timeout, { ...archonEnv(version), ARCHON_HOME: home });
  return detail?.id === runId ? { home, bin, version, detail } : null;
}

// The runs the project's own run log names. A linked worktree has no log of its own, so the main checkout's counts too.
export function recordedRuns(project) {
  const recorded = new Set();
  const common = commonDir(project);
  for (const dir of new Set([project, ...(common ? [path.dirname(common)] : [])])) {
    let text = '';
    try { text = fs.readFileSync(statePath(dir, 'runs.jsonl'), 'utf8'); } catch { /* no run log */ }
    for (const line of text.split('\n')) {
      try { const row = JSON.parse(line); if (typeof row?.run === 'string') recorded.add(row.run); } catch { /* blank or partial */ }
    }
  }
  return recorded;
}

// Whether a project has used another engine's home: a row it started there, or an installed (active or historical)
// release pinned to that engine. Without that evidence the home is unused by this project and adds no rows.
export function engineUsed(project, home, version, listing) {
  const realPath = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const common = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const checkout = common.ok ? realPath(path.dirname(common.stdout.trim())) : realPath(project);
  const fromHere = (r) => typeof r?.metadata?.workflow_source?.origin === 'string' && realPath(r.metadata.workflow_source.origin) === checkout;
  if (Array.isArray(listing?.runs) && listing.runs.some(fromHere)) return true;
  // A run the project recorded in its own run log is evidence even when Archon's row carries no origin.
  const recorded = recordedRuns(project);
  if (Array.isArray(listing?.runs) && listing.runs.some((r) => recorded.has(r.id))) return true;
  const ids = new Set();
  try {
    const active = readActive(project);
    for (const id of [active.release, ...(active.history ?? []).flatMap((h) => [h?.release, h?.from])]) if (id) ids.add(id);
  } catch { /* no readable active release */ }
  for (const id of ids) {
    // readRelease hashes every file of a release, so only one that names this engine is read that way.
    try { if (readJson(path.join(releasePath(project, id), 'release.json')).tools?.archon?.version === version && readRelease(project, id).release) return true; } catch { /* not installed */ }
  }
  return false;
}

export async function installTools(project, { validationOnly = false, exec = run, onProvider = () => {}, announce = (line) => console.error(line), size = toolSize } = {}) {
  const release = activeRelease(project);
  // Say what a first run will download, and where, before the first byte is fetched: a new project should not look
  // like a hang. Installed tools say nothing, and the announcements go to stderr so stdout stays machine-readable.
  const tools = enabledTools(release);
  await announceDownloads(tools, announce, size);
  const done = {};
  for (const [name, tool] of tools) done[name] = await installTool(name, tool);
  if (done.archon && !validationOnly) registerProviders(project, release, release.tools.archon.version, done.archon, exec, onProvider, announce);
  return done;
}

// A first registration downloads every provider and takes minutes, so it is announced, and each provider once
// registered, so a break-off shows how far it got. Archon lets one command at a time change a home's plugins: while
// another hb registers there, this one waits, then reads anew what is missing. One that was cut off leaves the lock
// folder; its record tells that it has ended, and this one goes on (registration-record.mjs). Tests pass a clock.
const REGISTRATION_WAIT_MS = 15 * 60 * 1000;
export function registerProviders(project, release, version, bin, exec = run, onProvider = () => {}, announce = (line) => console.error(line), clock = { now: () => performance.now(), sleep: pauseMs }) {
  const home = engineHome(version);
  const lock = path.join(home, 'plugins', '.mutation-lock');
  const done = new Set();
  const missing = () => {
    const plan = providerPlan(project, release, version);
    if (plan.refuse) throw new Error(`provider registration refused: ${plan.refuse}`);
    return plan.add.filter((id) => !done.has(id));
  };
  missing(); // a refusal comes before anything is written
  fs.mkdirSync(home, { recursive: true });
  keepRunRecords(home, version);
  const added = (providers) => {
    const record = newRecord(home);
    dropEnded(home);
    try { exec(bin, ['provider', 'add', ...providers], { env: { ...archonEnv(version), ARCHON_HOME: home }, cwd: project, through: recorded(record) }); }
    catch (e) {
      const refused = e.message.includes('Plugin mutation locked');
      // An Archon that was killed leaves its lock folder, and the next command needs the record to know that.
      if (refused || !exists(lock)) dropRecord(record);
      if (refused) return false;
      failed = providers;
      throw e;
    }
    dropRecord(record);
    return true;
  };
  const cleared = () => {
    if (!clearLeftover(home, lock)) return false;
    announce(`hb: an earlier command that registered providers in ${home} has ended before it was done; going on with what is missing`);
    return true;
  };
  let announced = false;
  let until = null;
  let failed = [];
  const note = (providers, total) => {
    for (const provider of providers) {
      done.add(provider);
      onProvider(provider);
      announce(`hb: registered provider ${provider} (${done.size} of ${total})`);
    }
  };
  // A new try starts here and reads the receipts again: Archon keeps each provider it finished before the fault.
  const register = () => { for (;;) {
    // Looked at before the receipts are read, so a registration that ends in between is not done a second time.
    const free = !exists(lock) || cleared();
    const add = missing();
    const kept = failed.filter((id) => !add.includes(id));
    failed = [];
    note(kept, done.size + kept.length + add.length);
    if (!add.length) return;
    if (free && !announced) {
      announced = true;
      announce(`hb: registering providers ${add.join(', ')} with Archon ${version} in ${home}; each is a download about as large as Archon itself, and the next line can take several minutes. If this is cut off, run the same command again`);
    }
    const now = operatorCli(version) ? add : add.slice(0, 1);
    if (free && added(now)) {
      note(now, done.size + add.length);
      until = null;
      continue;
    }
    if (free && cleared()) continue;
    if (until === null) {
      until = clock.now() + REGISTRATION_WAIT_MS;
      announce(`hb: waiting for another command that registers providers in ${home}; a first registration takes a few minutes`);
    }
    do {
      if (clock.now() >= until) throw new Error(`waited ${REGISTRATION_WAIT_MS / 60000} minutes for another command that registers providers in ${home}; Archon's lock folder is ${lock}. If no hb or archon command is registering providers any more, remove that folder, then run the same command again`);
      clock.sleep(1000);
    } while (exists(lock) && !cleared());
  } };
  retryRegistration(register, { announce, sleep: clock.sleep });
}

// Archon calls added for stopping runs: never throw and never hang. null is no answer: a non-zero exit, a timeout,
// a spawn error or invalid JSON. SIGKILL on timeout, so a call that ignores SIGTERM still ends.
export function archonTry(bin, project, args, timeout, env = archonEnv()) {
  stillWorking(`archon ${args.slice(0, 2).join(' ')}`);
  const argv = workflowArgs(toolVersion(bin), args);
  const result = run(bin, argv, { env, cwd: project, allowFail: true, timeout, killSignal: 'SIGKILL' });
  if (argv !== args && result.status === 2) return { refused: refusal(result), code: refusalCode(result) };
  return tryAnswer(result, argv);
}
export function tryAnswer(r, args) {
  if (!r.ok) return null;
  if (!args.includes('--json')) return true;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// True only when this machine reports that no process has the pid (ESRCH), or on Linux that it has ended and nobody has
// collected it (DH-2695); any other answer means alive. pid 0 or below would address a process group, so it never counts as gone.
export function gone(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return true; }
  return uncollected(pid);
}

// A run whose recorded owner process is on this machine and gone, as after a restart or a kill; callers test its status.
// An owner on another machine, absent or unreadable, never counts as gone.
export function ownerGone(run, { host = os.hostname(), isGone = gone } = {}) {
  const owner = run?.metadata?.execution_owner;
  return owner?.host === host && isGone(owner.pid);
}
// What gives such a run up (DH-1969): hb run --wait saves its commits and prints the release command. Only a build can go
// on instead (DH-2801), so every message about one names the resume first; for another workflow resumeFirst is empty.
export const waitCommand = (runId, actor = '<you>') => `hb run --wait ${runId} --as ${actor}`;
export const resumeFirst = (runId, workflow) => (currentWorkflow(workflow) === 'hornbook-task' ? `go on with it: hb run --resume ${runId} --as <claimant>; or ` : '');
export const goneNext = (runId, workflow, actor) => {
  const resume = resumeFirst(runId, workflow);
  return `${resume}${resume && 'give the run up: '}${waitCommand(runId, actor)}`;
};
export const goneAnswer = (runId, workflow, actor = '<you>', task = null) =>
  `run ${runId} (${workflow ?? 'unknown workflow'}${task ? `, ${task}` : ''}) is shown as running but its process is gone; ${resumeFirst(runId, workflow)}save its commits and get the release command with: ${waitCommand(runId, actor)}`;

// The active release and its pinned Archon CLI, without throwing when there is no readable active release.
// A console's observed version is compared with this pin, never with a candidate lock value.
export function activeFacts(project) {
  try {
    const active = readActive(project);
    if (!active.release) return { release: null, pin: null };
    const release = readJson(path.join(releasePath(project, active.release), 'release.json'), null);
    return { release: release?.id ?? active.release, pin: release?.tools?.archon?.version ?? null };
  } catch { return { release: null, pin: null }; }
}

function realProject(project) {
  try { return fs.realpathSync(project); } catch { return path.resolve(project); }
}

// One short read of Archon's console health endpoint. It reports the version an endpoint serves; it never proves
// which process owns the port, so a caller must not treat this answer as service ownership.
export async function readUiHealth(port, { fetchImpl = globalThis.fetch, timeout = 800 } = {}) {
  if (!Number.isInteger(Number(port)) || Number(port) <= 0) return null;
  try {
    const res = await fetchImpl(`http://127.0.0.1:${Number(port)}/api/health`, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) return null;
    const body = await res.json();
    return typeof body?.version === 'string' && body.version ? { version: body.version } : null;
  } catch { return null; }
}

function readUiMetadata(project) {
  const file = statePath(project, 'ui.json');
  try { return { file, record: readJson(file, null) }; } catch { return { file, record: undefined }; }
}

// Truthful, read-only observation of the project console. Ownership comes only from a complete hb ui start record for
// this project on this host with a live pid; health may supply the running version but never ownership. Nothing here
// starts, stops or signals a process, and no state gates a build.
export async function observeUi(project, { health = readUiHealth } = {}) {
  const { release: active, pin } = activeFacts(project);
  const base = { active, pin, owned: false, restartRequired: false, advisory: true, configured: null, observed: null };
  const { record } = readUiMetadata(project);
  if (record === null) return { ...base, state: 'unconfigured', detail: 'no hb ui start is recorded; start one with hb ui --project <path>' };
  if (!record || typeof record !== 'object' || Array.isArray(record)) return { ...base, state: 'unknown', detail: 'the hb ui record is unreadable; console state unknown' };
  const pid = Number.isInteger(record.pid) && record.pid > 0 ? record.pid : null;
  const port = Number.isInteger(record.port) && record.port > 0 ? record.port : null;
  const configured = pid || port ? { ...(pid && { pid }), ...(port && { port }) } : null;
  // The engine home the console was started for, so a caller can tell this project's console in the other home apart.
  const next = { ...base, configured, home: typeof record.home === 'string' ? record.home : null };
  const complete = pid && port && typeof record.project === 'string' && typeof record.host === 'string'
    && typeof record.release === 'string' && typeof record.pin === 'string';
  if (!complete) return { ...next, state: 'unknown', detail: 'the hb ui record lacks project, host, release or pin identity (legacy metadata); console state unknown' };
  if (record.host !== os.hostname()) return { ...next, state: 'unknown', detail: `the hb ui record belongs to host ${record.host}, not this machine; console state unknown` };
  if (realProject(record.project) !== realProject(project)) return { ...next, state: 'unknown', detail: `the hb ui record belongs to ${record.project}, not this project; console state unknown` };
  if (gone(pid)) return { ...next, state: 'unavailable', detail: `the recorded hb ui process pid ${pid} is no longer running` };
  next.owned = true;
  let answer = null;
  try { answer = await health(port); } catch { answer = null; }
  if (typeof answer?.version === 'string' && answer.version) next.observed = { version: answer.version };
  if (next.observed) {
    if (!pin) return { ...next, state: 'unknown', detail: `running Archon ${next.observed.version}, but the project has no active release pin; console state unknown` };
    if (next.observed.version !== pin) return { ...next, state: 'restart-required', restartRequired: true, advisory: false, detail: `running Archon ${next.observed.version}, pinned ${pin}; restart required` };
    return { ...next, state: 'current', advisory: false, detail: `running Archon ${next.observed.version} matches pinned ${pin}` };
  }
  if (pin && record.pin !== pin) return { ...next, state: 'unknown', detail: `started with Archon ${record.pin}, pinned ${pin}, but the running version could not be observed; a restart may be required` };
  return { ...next, state: 'unknown', detail: `hb ui process pid ${pid} is running but its Archon version could not be observed` };
}

export function uiLine(ui) {
  if (!ui) return 'ui: unknown; no console observation was recorded';
  const parts = [ui.configured?.pid && `pid ${ui.configured.pid}`, ui.configured?.port && `port ${ui.configured.port}`].filter(Boolean);
  const at = parts.length ? ` (${parts.join(', ')})` : '';
  return `ui: ${ui.state}${at}; ${ui.detail}${ui.advisory ? ' [advisory]' : ''}`;
}

// Runs Archon shows as running whose owner process on this machine no longer exists, as after a forced kill of hb run.
export function staleRuns(project, { timeout = 60000, env, bin = archonBin(project) } = {}) {
  const runs = archonTry(bin, project, ['workflow', 'status', '--json'], timeout, env)?.runs;
  if (!Array.isArray(runs)) return [];
  return runs.filter((r) => r?.status === 'running' && ownerGone(r))
    .map((r) => ({ id: r.id, workflow: r.workflow_name, pid: r.metadata.execution_owner.pid }));
}

// The running and paused runs of every project in one Archon home, read with that home's engine; undefined when they cannot
// be read. shortcut: a synchronous read of a second or two, made only before hb ends a console it can prove to be its own.
export function activeRuns(project, engine, home) {
  const bin = engineBinFor(project, engine);
  return bin ? archonTry(bin, project, ['workflow', 'status', '--all', '--json'], 20000, { ...archonEnv(), ARCHON_HOME: home })?.runs : undefined;
}

export { ACTIVE, RUN_ID };

// A stop at the naming bound (DH-938) carries a reason in place of the received signal.
export function stopMessage({ signal, id, status, reason }, bin, log) {
  if (!id) return `hb: ${reason ?? `${signal} received before Archon named the run`}; nothing cancelled; see ${log}`;
  const after = reason ?? signal;
  if (status === null) return `hb: run ${id} was asked to cancel after ${after}, but Archon did not report its status; check it with: "${bin}" workflow get ${id}`;
  if (ACTIVE.includes(status)) return `hb: run ${id} is still ${status} after ${after}; release it with: "${bin}" workflow abandon ${runSelector(toolVersion(bin), id).join(' ')}`;
  if (status !== 'cancelled') return `hb: cancellation requested after ${after}; Archon reports run ${id} ${status}; nothing recorded`;
  return `hb: run ${id} cancelled after ${after}; Archon reports it ${status}; nothing recorded`;
}

// A status read is bounded by this, as the wait loop needs (a read that hangs fails and is retried).
export const STATUS_READ_MS = 60000;
// Every Archon call here is bounded: killed at the timeout, which fails the call. 120 s by default; status reads pass 60 s,
// because a read that takes 10 s is healthy on a busy machine (DH-695).
// A call that names no release still runs the selected engine, so it reads the home that engine writes (DH-1152); a
// bound route (withArchonHome) supplies its own binary and home.
export const archonJson = (project, args, timeout = 120000, release) => {
  stillWorking(`archon ${args.slice(0, 2).join(' ')}`);
  const selected = release ?? (boundBin() ? undefined : activeRelease(project));
  return JSON.parse(run(boundBin() ?? archonBinFor(selected), [...args, '--json'], { env: archonEnv(selected), cwd: project, timeout, killSignal: 'SIGKILL' }).stdout);
};

// The release a run started on, from its provenance.json, and the surface ledger at the run's baseline commit. A run on
// another release is checked against that release's installed copy and its baseline ledger; a run on the active release
// uses the copy in use and the baseline ledger too. A run with no provenance is checked against the active release.
// release is null when that copy cannot be trusted; problems then say why. A hornbook-conflict run's release is read at
// its release anchor (DH-1701) when `integrationRef` and the delivered `head` prove the integration head it names.
export function runRelease(project, provenance, start, { integrationRef, head } = {}) {
  const active = activeRelease(project);
  if (typeof provenance?.release !== 'string') return { id: active.id, release: active, ledger: readLedger(project), problems: [] };
  const id = provenance.release;
  const baseline = typeof start === 'string' && /^[0-9a-f]{7,64}$/.test(start) ? releaseAnchor(project, { baseline: start, provenance, integrationRef, head }) : start;
  let base = null;
  if (typeof baseline === 'string' && /^[0-9a-f]{7,64}$/.test(baseline)) {
    const res = committedState(project, baseline, 'ledger.json');
    try { base = res.ok ? JSON.parse(res.stdout) : null; } catch { /* unreadable ledger */ }
    if (typeof base?.release !== 'string') base = null;
  }
  const holds = base && base.release !== id ? [`provenance.json names release ${id} but the run's baseline ${baseline.slice(0, 12)} holds ${base.release}`] : [];
  const blocked = (problems) => ({ id, release: null, ledger: null, problems });
  // The named release is checked the same way whether or not it is active: its copy must hash as installed, and the
  // baseline ledger at the run's commit must name it and match its copy. Missing evidence blocks the run.
  let found = readRelease(project, id);
  // A folder another checkout's activation untracked is restored from the integration ref, never from the run's commits
  // (DH-1957); the copy is then checked as any other. Read again whatever the outcome: a concurrent check may have restored it.
  const restored = found.missing ? restoreRelease(project, id, () => { const branch = integrationBranch(project); return branch && runRoute(project).ref(branch); }) : null;
  if (restored) found = readRelease(project, id);
  if (found.missing) return blocked([`release ${id} named in provenance.json is not installed in ${stateRel(project, 'releases')}; not verified against another release`, ...(restored?.reason ? [restored.reason] : [])]);
  if (found.mismatch) return blocked([`release ${id} named in provenance.json does not match its content hash; not verified against another release`]);
  if (!base) return blocked([`release ${id} named in provenance.json has no readable ledger at the run's baseline; not verified against another release`]);
  if (holds.length) return blocked(holds);
  const wrong = ledgerProblems(found.release, found.dir, base, project);
  if (wrong.length) return blocked(wrong.map((x) => `the run's baseline ledger does not match release ${id}: ${x}`));
  return { id, release: found.release, ledger: { files: {}, preexisting: {}, reused: {}, ...base }, problems: [] };
}

// The projects of the Archon home hb uses, as `archon project list --json` lists them. Throws one line when the listing
// is unusable: no exit status (a timeout, a kill or no start), a non-zero exit, invalid JSON or no projects array.
// hb doctor reads this list to name leftovers; a run's verdict never does, because a project's registration time cannot
// show which job registered it, and another job's project must not be attributed to this run.
export function archonProjects(project, { timeout = 60000, release = activeRelease(project) } = {}) {
  const r = run(archonBinFor(release), ['project', 'list', '--json'], { env: archonEnv(release), cwd: project, allowFail: true, timeout, killSignal: 'SIGKILL' });
  if (r.status === null) throw new Error('no exit status (timed out, was killed or did not start)');
  if (operatorCli(release.tools.archon.version) && r.status === 2) throw new Error(refusal(r));
  if (!r.ok) throw new Error(`exited ${r.status}: ${r.stderr.trim().split(/\r?\n/)[0] || 'no error output'}`);
  let data;
  try { data = JSON.parse(r.stdout); } catch { throw new Error('invalid JSON'); }
  if (!Array.isArray(data?.projects)) throw new Error('no projects array');
  if (operatorCli(release.tools.archon.version))
    return data.projects.map(row => ({ ...row, default_cwd: row.path, default_branch: row.baseBranch }));
  return data.projects;
}

// The money caps a going run uses (DH-1180): the higher `runUsd` and `dayUsd` of its launch values, every limitsLive row
// already recorded and, for a live supervisor, the active release. So a raise or removal reaches a run that goes and a
// later lower never stops it. `hb run --check` reads the rows only, so it agrees with what the supervisor used instead of
// falling back to the started release.
const liveRows = (project, runId) => journalLines(project).filter((row) => row?.run === runId && row.limitsLive && Number.isFinite(row.limitsLive.runUsd) && Number.isFinite(row.limitsLive.dayUsd));
export function liveLimits(project, runId, launch, { active = false } = {}) {
  let { runUsd, dayUsd } = launch;
  for (const row of liveRows(project, runId)) {
    runUsd = Math.max(runUsd, row.limitsLive.runUsd);
    dayUsd = Math.max(dayUsd, row.limitsLive.dayUsd);
  }
  if (active) {
    try {
      const current = releaseLimits(releasePath(project, activeRelease(project).id));
      runUsd = Math.max(runUsd, current.runUsd);
      dayUsd = Math.max(dayUsd, current.dayUsd);
    } catch { /* no readable active release: the run keeps its own limits */ }
  }
  return { ...launch, runUsd, dayUsd };
}

// The spend check both launch paths share: the reason a run has reached a limit, or null. The effective limits go to
// runs.jsonl when they change, then the reason, so the verdict (and hb run --check) reads them from there.
export function checkSpend(project, { runId, workflow, detail, limits, dayBefore, billing, sessions, claudeConfig }) {
  const live = liveLimits(project, runId, limits, { active: true });
  const last = liveRows(project, runId).at(-1)?.limitsLive ?? { runUsd: limits.runUsd, dayUsd: limits.dayUsd };
  if (live.runUsd !== last.runUsd || live.dayUsd !== last.dayUsd) {
    appendRunsLine(project, { run: runId, limitsLive: { runUsd: live.runUsd, dayUsd: live.dayUsd }, at: new Date().toISOString() });
  }
  // A resumed Claude step Archon reports incomplete takes its own use from its session transcript, so the live limits
  // count it as soon as the step is finished.
  const filled = fillResumedSteps(detail, { folder: transcriptFolderOf(detail?.working_path, claudeConfig), sessions });
  const reason = spendStop({ workflow, detail: filled, dayBefore, limits: live, billing });
  if (reason) appendRunsLine(project, { run: runId, workflow, stopped: reason, at: new Date().toISOString() });
  return reason;
}

// Today's spend across both known homes, or `unavailable` when a required home cannot be read: a check that could not
// be made is not zero spend.
export function homeDay(project, listings, billingOf = () => 'charged', deepseekOf = () => null, { get, limit, answered, timeout = LIST_MS } = {}) {
  const now = new Date();
  const tagged = [];
  for (const entry of listings) {
    const listing = dailyListing(entry, now, (n) => {
      const cached = entry.selected ? answered?.(n) : undefined;
      return cached ?? archonTry(entry.bin ?? archonBin(project), project, listArgs(n), timeout, listEnv(entry));
    }, limit);
    if (listing.unavailable) return { unavailable: listing.unavailable };
    if (!listing.scopeFallback) tagged.push({ runs: listing.runs.map((r) => ({ ...r, _home: entry.home })) });
  }
  const common = commonDir(project);
  const file = common && path.join(common, 'hb/cache/day-spend.json');
  const date = now.toDateString();
  const cache = { runs: new Map(), changed: false, occurrence: stopOccurrence };
  if (file) {
    try {
      const saved = readJson(file, null);
      if (saved?.date === date) {
        for (const [id, spend] of Object.entries(saved.runs)) {
          if (Number.isFinite(spend?.usd) && spend.usd >= 0 && Number.isSafeInteger(spend.tokens) && spend.tokens >= 0)
            cache.runs.set(id, spend);
        }
      }
    } catch { /* Missing or damaged cache: read the engine. */ }
  }
  const day = daySpend(tagged, get ?? ((id, home) => runDetailAt(project, id, home)), now, billingOf, deepseekOf, cache);
  if (file && cache.changed) {
    try { writeJsonAtomic(file, { date, runs: Object.fromEntries(cache.runs) }); }
    catch { /* The sum is complete even without a writable cache. */ }
  }
  return day;
}

// The brief retains each home's original answer independently of its merged display rows.
export function todaySpend(project, { listings, listing, get, limit } = {}) {
  const release = activeRelease(project);
  const limits = releaseLimits(releasePath(project, release.id));
  const billings = runBillings(project);
  const billingOf = (id) => billings.get(id) ?? 'charged';
  const version = release.tools?.archon?.version;
  const homes = listings ?? (listing
    ? [{ home: boundHome() ?? engineHome(version), version, listing }]
    : engineListings(project, { release }));
  const day = homeDay(project, homes, billingOf, deepseekReader(project), { get, limit });
  return { ...withProtectedSpend(project, day), dayUsd: limits.dayUsd, dayTokens: limits.dayTokens };
}

export function withProtectedSpend(project, day, now = new Date()) {
  if (day.unavailable) return day;
  const today = now.toDateString();
  const out = { ...day, chargedUsd: day.chargedUsd ?? day.usd ?? 0, estimateUsd: day.estimateUsd ?? 0 };
  out.usd = day.usd ?? out.chargedUsd + out.estimateUsd;
  const billings = runBillings(project);
  const launches = new Map(journalLines(project).filter((row) => row.stepBoundary && new Date(row.at).toDateString() === today).map((row) => [row.run, row]));
  for (const [id, launch] of launches) {
    const control = protectedControl(launch, id);
    const detail = control.outcome ? null : boundaryStatus(control, id, '--verbose');
    const billing = billings.get(id) ?? 'charged';
    const spend = control.outcome
      ? (['completed', 'failed', 'cancelled'].includes(control.outcome.workflowStatus) ? control.outcome.spend : null)
      : detail && runSpend(detail, billing);
    const usage = control.outcome ? control.outcome.tokens : accounting(detail);
    if (!spend || !usage?.nodes?.some((node) => node.node === 'review' && node.use === 'reported') ||
        ![spend.usd, spend.tokens].every((value) => Number.isFinite(value) && value >= 0)) {
      return { ...day, unavailable: `protected run ${id} has unknown spend today` };
    }
    if (billing === 'estimate') out.estimateUsd += spend.usd; else out.chargedUsd += spend.usd;
    out.usd += spend.usd;
    out.tokens += spend.tokens;
    out.runs += 1;
  }
  return out;
}

export const SUPERVISED_FRESH_MS = 90000;

// The last tail of a log, so a long run's log is read in bounded size.
export function logTail(file, bytes = 262144) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}

// Every question to Archon starts its whole program, so a watcher keeps the last answer while nothing can have changed
// (DH-2731): the run was running, its owner still lives, its log has the size it had before each of the last two
// questions, and the answer is under two minutes old. The second question is there because Archon may write the log line
// a moment before its own record. `ask` may answer at once or with a promise; the size is taken before it is called.
const HOLD_MS = 2 * 60000;
export function statusAsker({ clock = () => performance.now() } = {}) {
  let last = null;
  const logSize = (file) => {
    try { return typeof file === 'string' && path.isAbsolute(file) ? fs.statSync(file).size : null; } catch { return null; }
  };
  return (runId, ask) => {
    if (last?.runId !== runId) last = null;
    const size = logSize(last?.detail?.transcript_path);
    const at = clock();
    if (size !== null && size === last.size && size === last.earlier && last.detail.status === 'running'
      && at - last.at < HOLD_MS && !ownerGone(last.detail)) return last.detail;
    const earlier = last?.size ?? null;
    const keep = (detail) => { last = { runId, detail, at, size, earlier }; return detail; };
    const answer = ask();
    return answer instanceof Promise ? answer.then(keep) : keep(answer);
  };
}

// The time of the last `<kind> <token> <time>` line in a supervisor's log, or null. Lines of other tokens never match.
export function lastStamp(text, kind, token) {
  let last = null;
  for (const m of text.matchAll(new RegExp(`^${kind} ${token} (\\S+)\\r?$`, 'gm'))) {
    const t = Date.parse(m[1]);
    if (Number.isFinite(t)) last = t;
  }
  return last;
}

// How a run is watched: its supervisor's heartbeat (process alive) and its last spend check (limit enforced) are separate.
export function supervisionOf(project, runId, { now = Date.now(), freshMs = SUPERVISED_FRESH_MS } = {}) {
  const line = launchLine(project, (r) => r.run === runId);
  if (!line) return { state: 'unsupervised', spendEnforced: false, reason: 'no detached supervisor started this run' };
  if (line.host !== os.hostname()) return { state: 'unknown', spendEnforced: false, reason: `it was launched on ${line.host}, so its supervisor cannot be seen from this host` };
  let text;
  try { text = logTail(line.log); } catch { return { state: 'unknown', spendEnforced: false, reason: `its log ${line.log} cannot be read` }; }
  const beat = lastStamp(text, 'heartbeat', line.token);
  if (beat === null || now - beat > freshMs) return { state: 'unsupervised', spendEnforced: false, reason: 'its supervisor has stopped' };
  const spend = lastStamp(text, 'spend', line.token);
  return { state: 'supervised', spendEnforced: spend !== null && now - spend <= freshMs, reason: null };
}

// The pid of the supervisor that launched a run on its host, from its launch log, or null. archon.mjs cannot import
// detach.mjs's reader without an import cycle, so the same pattern is read here.
function supervisorOf(project, runId) {
  const line = launchLine(project, (r) => r.run === runId);
  if (!line) return null;
  try { const pid = Number(fs.readFileSync(line.log, 'utf8').match(/supervisor-pid (\d+)/)?.[1]); return pid ? { host: line.host, pid } : null; } catch { return null; }
}
// The record lock options of a wait: the run's own live supervisor may hold the lock while it records the ended run.
const ownSupervisorLock = (project, runId, lock) => {
  const own = supervisorOf(project, runId);
  return { ...lock, patient: (h) => own !== null && h.host === own.host && h.pid === own.pid };
};

// What hb run --wait and hb brief add to the line of a run whose check waits for a place; '' when none waits (DH-2857).
export const placeText = (wait) => (wait ? `, waits for a place for its checks since ${wait.since.slice(0, 16).replace('T', ' ')} UTC${
  wait.holders.length ? `, held by ${wait.holders.map((h) => `run ${h.run} of ${h.project}`).join(' and ')}` : ''}` : '');

const progressLine = (runId, status, sup, wait) => {
  const head = `hb: run ${runId} ${status ?? 'status not read'}${placeText(wait)}`;
  if (sup.state === 'supervised') return `${head}; supervised, ${sup.spendEnforced ? 'spend limit enforced' : 'but its spend limit is NOT enforced (no recent spend check)'}`;
  return `${head}; ${sup.state === 'unknown' ? 'supervision unknown' : 'UNSUPERVISED'} (${sup.reason}); its spend limit is not enforced here; nothing is cancelled`;
};

// Waits until a run pauses or ends, printing progress, then records it as --check does. Cancels nothing: an interrupt only
// ends the waiting, and a later wait or check reads the run again. Each Archon read is bounded by readMs.
// The progress interval of hb run --wait: after a line the wait sleeps what is left of it once the status read before
// the line is taken off. Steady reads give a line every LINE_MS (or every read, when a read takes longer); a slow read
// after a fast one stretches that one gap to LINE_MS plus the slow read, about 55 seconds with readMs at 30 seconds.
export const LINE_MS = 25000;
export const lineWait = (readTookMs, lineMs = LINE_MS) => Math.max(0, lineMs - readTookMs);
// An unchanged progress line is printed again only after this long.
export const PROGRESS_REPEAT_MS = 5 * 60000;
// The report of a run Archon reports active whose owner process on this machine has gone, without the `hb: ` its
// printers add; the advice says what workflow abandon removes. A stale run may live in another engine's home, so
// without a bound route the owning one is found first: the checkpoint read sees the run and the command targets its home.
export function staleReport(project, runId, detail, { bin, env, readMs = 30000 } = {}) {
  if (!bin || !env) {
    const found = runHomeFor(project, runId, { timeout: readMs });
    bin = bin ?? found?.bin ?? archonBin(project);
    env = env ?? (found ? { ...archonEnv(found.version), ARCHON_HOME: found.home } : archonEnv());
  }
  const owner = detail.metadata?.execution_owner;
  const { text } = abandonAdvice(bin, project, runId, env, readMs);
  return appendAdvice(`run ${runId} (${detail.workflow_name}) is marked ${detail.status} but its owner, process ${owner.pid} on this machine, has gone; ${resumeFirst(runId, detail.workflow_name)}release it with: ${releaseCommand(bin, runId, env)}`, text);
}
// The answer to a cancel no supervisor confirmed, for a run Archon reports paused (DH-2185): the reason, then the ways out
// for the home that holds it (found by runHomeFor, else the selected route). It only reads and tells; nothing is abandoned.
export function pausedAnswer(project, runId, detail, found, actor, reason) {
  const bin = found?.bin ?? archonBin(project);
  const env = found ? { ...archonEnv(found.version), ARCHON_HOME: found.home } : archonEnv();
  const wt = detail.working_path ? ` ${detail.working_path}` : '';
  return `${reason}; run ${runId} (${detail.workflow_name}) is paused: hb run --check ${runId} --as ${actor} records the pause and names how it goes on. ` +
    `To give it up, copy the uncommitted files and the files Git ignores that you need out of its worktree${wt} first, then run: ${releaseCommand(bin, runId, env)}. ${ABANDON_EFFECT} ` +
    `A run whose task is DONE or CLOSED is settled with hb run --retire ${runId} --as ${actor} --reason "<why>" instead.`;
}
export async function waitRun(project, runId, actor, options = {}) {
  // Follow the run in the home that owns it, so a pre-routing 0.14.0 run is still polled and settled after cutover.
  if (protectedLaunchOf(project, runId)) return waitRunBody(project, runId, actor, options);
  const found = runHomeFor(project, runId, { timeout: options.readMs ?? 30000 });
  return found ? withArchonHome(found, () => waitRunBody(project, runId, actor, options)) : waitRunBody(project, runId, actor, options);
}

async function waitRunBody(project, runId, actor, { signals = process, readMs = 30000, lineMs = LINE_MS, onPause = () => {}, lock,
  clock = () => performance.now(), repeatMs = PROGRESS_REPEAT_MS, say = (m) => console.error(m) } = {}) {
  const launch = protectedLaunchOf(project, runId);
  if (launch) {
    while (!protectedControl(launch, runId).outcome) {
      const state = await checkRun(project, runId, actor, { lock });
      if (state.verdict !== 'running') return state;
      await new Promise((resolve) => setTimeout(resolve, Math.min(lineMs, 250)));
    }
    return checkRun(project, runId, actor, { lock: ownSupervisorLock(project, runId, lock) });
  }
  const bin = archonBin(project);
  const plain = archonEnv();
  let stop = null;
  let wake = () => {};
  const handlers = {};
  for (const s of STOP_SIGNALS) signals.on(s, (handlers[s] = () => { if (!stop) { stop = s; wake(); } }));
  const off = () => { for (const s of STOP_SIGNALS) if (handlers[s]) signals.off(s, handlers[s]); };
  const interrupted = (status) => {
    off();
    return { run: runId, status, verdict: 'interrupted', signal: stop, exitCode: 128 + os.constants.signals[stop], problems: [], recorded: null,
      message: `hb: ${stop} received; run ${runId} is ${status ?? 'not reported'} and keeps going; nothing cancelled; wait again with: hb run --wait ${runId} --as ${actor}` };
  };
  let last = null;
  let lastAt = 0;
  let confirmingStale = false;
  let lastTranscript;
  let lastSize;
  function logEnded(file) {
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || (file === lastTranscript && stat.size === lastSize)) return false;
      const tail = logTail(file, 16384);
      lastTranscript = file;
      lastSize = stat.size;
      if (!tail.endsWith('\n')) return false;
      const line = tail.slice(tail.lastIndexOf('\n', tail.length - 2) + 1);
      const { type } = JSON.parse(line);
      return type === 'workflow_complete' || type === 'workflow_error';
    } catch { return false; } // An unreadable or incomplete log leaves the regular poll in charge.
  }
  const ask = statusAsker({ clock });
  let detail;
  for (;;) {
    const started = performance.now();
    detail = ask(runId, () => archonTry(bin, project, ['workflow', 'get', runId, '--verbose', '--json'], readMs, plain));
    const took = performance.now() - started;
    const status = detail?.status ?? null;
    if (stop) return interrupted(status);
    if (status === 'paused' || (status && !ACTIVE.includes(status))) break;
    if (ACTIVE.includes(status) && ownerGone(detail)) {
      // The owner may have finished between the state read and the process check.
      if (status === 'running' && !confirmingStale) {
        confirmingStale = true;
        continue;
      }
      off();
      return { run: runId, status, verdict: 'stale', problems: [], recorded: null, exitCode: 1,
        message: `hb: ${staleReport(project, runId, detail, { bin, env: plain, readMs })}` };
    }
    confirmingStale = false;
    const line = progressLine(runId, status, supervisionOf(project, runId), waitOf(runId));
    if (line !== last || clock() - lastAt >= repeatMs) { say(line); last = line; lastAt = clock(); }
    const pause = lineWait(took, lineMs);
    onPause(pause);
    await new Promise((resolve) => {
      const file = detail?.transcript_path;
      let probe;
      wake = () => { clearTimeout(timer); clearInterval(probe); resolve(); };
      const timer = setTimeout(wake, pause);
      if (pause > 1000 && typeof file === 'string' && path.isAbsolute(file)) {
        probe = setInterval(() => { if (logEnded(file)) wake(); }, 1000);
      }
    });
    wake = () => {};
    if (stop) return interrupted(status);
  }
  off();
  return checkRun(project, runId, actor, { lock: ownSupervisorLock(project, runId, lock), waited: detail });
}

// The one place hb's answer route starts Archon. Archon's answer command may run the rest of the workflow itself (a live
// console in the same home takes it over instead, so the answer refuses while one is live, DH-2221), so the child is
// detached and outlives the command; a test may pass another start function. It starts lowered like every run (DH-2354).
export function startAnswerProcess(bin, args, opts) {
  const child = spawnGated(bin, args, opts);
  startLowered(child);
  return child;
}

// The environment the answering Archon process gets, and the one the rest of the workflow runs in when that process runs
// it (not when a live console in the same home takes the run over, DH-2221): the selected account's for a profiled run,
// else the release's own with the Claude folder the run recorded. A changed or unestablishable account refuses before
// anything is recorded.
export function answerAccount(project, runId, release, provenance) {
  const recorded = profileOf(project, runId) ?? (provenance?.profile && typeof provenance.profile === 'object' ? provenance.profile : null);
  const base = archonEnv(release);
  if (!recorded) return { env: runEnv(release, recordedFolderEnv(claudeConfigOf(project, runId), base)) };
  try { return { env: continuationProfile(release, releasePath(project, release.id), recorded, base).env }; }
  catch (e) { throw new Error(`run ${runId} ${e.message}; nothing recorded`); }
}

// hb run --answer: records the answers a hornbook-task run paused for and lets Archon continue the same run. It decides
// nothing: every exact item must already have a PO interpretation or --done answer for this run and task version. The
// answers are appended to run-input.json (which the implement-continue step reads), Archon is told the wait's occurrence,
// and one journal line keeps the wait's form, item count, times and duration. Archon's answer command runs the rest of the
// workflow itself, so it is started detached; hb waits only until the pause lifts.
export async function answerRun(project, runId, actor, options) {
  if (!/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('--answer <run-id> needs --as host:name: the actor recording the answer');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(runId ?? '')) throw new Error('--answer needs the full run id; nothing recorded');
  readRunJournal(project);
  // The run may live in an engine home other than the selected one, so its first read, the answer launch and the poll all
  // go through the home that owns it (withRunHome), as --check and --wait do (DH-1215).
  return withRunHome(project, runId, () => answerRunInHome(project, runId, actor, options));
}
async function answerRunInHome(project, runId, actor, {
  read = archonJson, exec = startAnswerProcess, operator = run, bin, now = () => new Date().toISOString(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), answerMs = 5 * 60 * 1000, pollMs = 500,
} = {}) {
  { const held = quotaCustodyRefusal(project, runId); if (held) throw new Error(`${held}; nothing recorded`); }
  const detail = read(project, ['workflow', 'get', runId, '--verbose'], STATUS_READ_MS);
  if (detail?.id !== runId) throw new Error(`run ${runId} was not found in this project; nothing recorded`);
  if (currentWorkflow(detail.workflow_name) !== 'hornbook-task') throw new Error(`run ${runId} is ${detail.workflow_name}, not hornbook-task; --answer applies only to a hornbook-task decision pause; nothing recorded`);
  const wait = decisionWaitOf(detail);
  if (detail.status !== 'paused' || !wait) throw new Error(`run ${runId} is ${detail.status ?? 'of unknown status'}, not paused at the decision wait; nothing recorded`);
  const artifacts = runArtifactsOf(detail, runId);
  if (!artifacts) throw new Error(`run ${runId} has no transcript_path, so its artifacts cannot be read; nothing recorded`);
  const provenance = readJson(path.join(artifacts, 'provenance.json'));
  const pinned = provenance?.criteriaSnapshot;
  if (typeof pinned?.id !== 'string' || typeof pinned?.version !== 'string') throw new Error(`run ${runId} has no pinned task in provenance.json; nothing recorded`);
  readRunJournal(project, pinned.id);
  // The answer's Archon process runs the rest of the workflow itself, so it continues on the release the run started on,
  // read from the release copy its provenance names even when a newer release is active. A copy that is missing or
  // altered is refused with the route that restores it.
  const found = readRelease(project, provenance.release);
  if (found.missing || found.mismatch) {
    throw new Error(`run ${runId} started on release ${provenance.release ?? 'none'}, but that copy is ${found.missing ? 'missing' : 'changed'}; restore the payload from a commit (hb guide updating#restoring-a-missing-rollback-payload) or start over with a fresh run; nothing recorded`);
  }
  const current = found.release;
  if (provenance.builder?.fingerprint && current.builder?.fingerprint && provenance.builder.fingerprint !== current.builder.fingerprint) {
    throw new Error(`run ${runId} was built by host ${provenance.builder.fingerprint}, but release ${provenance.release} records ${current.builder.fingerprint}; start over with a fresh run; nothing recorded`);
  }
  if (provenance.lockFingerprint && current.lockFingerprint && provenance.lockFingerprint !== current.lockFingerprint) {
    throw new Error(`run ${runId}'s lock fingerprint is ${provenance.lockFingerprint}, but release ${provenance.release} records ${current.lockFingerprint}; the release changed, so the run cannot be answered; nothing recorded`);
  }
  // A profiled run is answered only as its selected account (DH-1170): the recorded reference must resolve to the same
  // stable account id before the answering Archon process starts, or the run is held with nothing recorded.
  const account = answerAccount(project, runId, current, provenance);
  // A live Archon console in the run's home would take the answered run over in its own environment (DH-2221).
  refuseWhileConsoleLive(runId, account.env.ARCHON_HOME);
  const items = decisionItems(artifacts);
  if (!items.length) throw new Error(`run ${runId} is paused at the decision wait but implement-stop.json names no items; nothing recorded`);
  const status = taskScript(project, ['show', pinned.id, '--no-fetch', '--json'], { timeout: STATUS_READ_MS });
  // A verified path-only or role-only change since the pause keeps the run answerable (DH-1482, `continuesFrom`).
  const versions = [String(status?.version ?? '').slice(0, 12), ...(Array.isArray(status?.continuesFrom) ? status.continuesFrom : [])];
  if (!versions.includes(pinned.version.slice(0, 12))) {
    throw new Error(`${pinned.id} moved to another version since run ${runId} was pinned to ${pinned.version.slice(0, 12)}; nothing recorded`);
  }
  const decisions = Array.isArray(status.interpretations) ? status.interpretations : [];
  // Every answer recorded for the item, criterion answers in criterion order (DH-2340): one item can be answered for
  // several criteria, and each answer is its own run-input.json line.
  const answersOf = (item) => decisions.filter((d) => d?.question === item && d.run === runId
    && (typeof d.answer === 'string' && d.answer.trim() || typeof d.done === 'string' && d.done.trim()))
    .sort((a, b) => (a.criterion ?? 0) - (b.criterion ?? 0));
  const open = items.filter((item) => !answersOf(item).length);
  if (open.length) {
    throw new Error(`run ${runId} still needs ${open.length === 1 ? 'an answer' : 'answers'}: ${open.join('; ')}. Record each with hb task interpret ${pinned.id} --run ${runId} --question '<item>' (--criterion N --answer '<decision>' --widen-scope no, or --done '<what was done>') --as <po>; nothing recorded`);
  }
  // Archon runs the nodes after the wait in this answering process, so it gets the run's own environment, not hb's
  // (DH-1175). Built before anything is written, so a missing provider key refuses with nothing recorded.
  const env = { ...continuedEnv(project, current, account.env, runRoute(project), status.liveIntegration || status.meta?.integration || 'main', bin ?? archonBin(project),
    { workflow: 'hornbook-task', fastLane: !!status.derived?.fastLane?.selected, artifacts: path.dirname(artifacts) }), GIT_CONFIG_GLOBAL: harnessGitConfig(process.env) };
  // A merge the coordinator made in the run's worktree (DH-1711): one of the integration ref the run's commits gate
  // compares against is recorded for that gate; any other merge can never pass it, so the answer refuses now.
  let answered = [];
  if (typeof detail.working_path === 'string' && exists(detail.working_path) && /^[0-9a-f]{40}$/.test(provenance.baseline ?? '')) {
    const ref = `${env.HB_WORKFLOW_REFS ?? 'origin'}/${env.HB_INTEGRATION_BRANCH}`;
    let found;
    try { found = answerMerges(detail.working_path, provenance.baseline, ref); } catch (e) { throw new Error(`${e.message}; nothing recorded`); }
    const [other] = found.other;
    if (other) {
      throw new Error(`run ${runId}'s worktree holds merge commit ${other.merge.slice(0, 7)} since its start commit ${provenance.baseline.slice(0, 7)}, and it is not a merge of ${ref}, so the run's commits gate would refuse it. Bring the branch up to date with hb task refresh ${pinned.id}, then start a new run: hb run hornbook-task --task ${pinned.id} --as <claimant>; nothing recorded`);
    }
    answered = found.integration;
  }
  const linesOf = (item) => answersOf(item).map((a) =>
    `Coordinator answer for run ${runId}: ${item} -> ${typeof a.answer === 'string' && a.answer.trim() ? `criterion ${a.criterion}: ${a.answer.trim()}` : `done: ${a.done.trim()}`}`);
  const inputFile = path.join(artifacts, 'run-input.json');
  let input = [];
  try { input = readJson(inputFile); } catch { /* no run input yet */ }
  if (!Array.isArray(input)) throw new Error(`${inputFile} is not a list of run notes; nothing recorded`);
  // A file-route run's later gates re-read its message file, which the launch's temp folder can lose; put it back before
  // Archon continues, so implement-result and the other gates can read the task. The folder is kept: the detached answer
  // process runs the rest of the workflow.
  if (releaseFileRoute(project, provenance.release, 'hornbook-task')) {
    const recordedMessage = String(detail.user_message ?? '');
    const pointer = messagePointer(recordedMessage);
    if (pointer === undefined) throw new Error(`run ${runId}'s recorded message has a Run message line that does not parse, so its task cannot be read; nothing recorded`);
    if (pointer) {
      const rebuilt = recordedFullMessage(artifacts, recordedMessage);
      if (rebuilt === null) throw new Error(`run ${runId}'s run message file ${pointer.file} is gone and its artifacts copy ${path.join(artifacts, 'message.md')} is missing or changed, so its task cannot be read; nothing recorded`);
      restoreMessageFile(recordedMessage, rebuilt);
    }
  }
  const appended = items.flatMap(linesOf).filter((text) => !input.includes(text));
  writeJsonAtomic(inputFile, [...input, ...appended]);
  if (answered.length) writeJsonAtomic(path.join(artifacts, ANSWERED_MERGES), { merges: answered });
  const occurrence = wait.pauseId;
  if (typeof occurrence !== 'string' || !occurrence) throw new Error(`run ${runId} has no wait occurrence in Archon's record; nothing recorded`);
  const summary = `Coordinator answered ${items.length} item${items.length === 1 ? '' : 's'} of run ${runId}: ${appended.join('; ')}`.slice(0, 4000);
  const binary = bin ?? archonBin(project);
  const version = current.tools?.archon?.version ?? toolVersion(binary);
  const args = workflowArgs(version, ['workflow', 'answer', runId, '--occurrence', occurrence, '--text', summary]);
  if (operatorCli(version)) {
    // An answer only records the decision on 0.20. Resume after Archon acknowledges it.
    for (const command of [args, workflowArgs(version, ['workflow', 'resume', runId])]) {
      const result = operator(binary, command, { cwd: project, env, allowFail: true, timeout: STATUS_READ_MS });
      if (!result.ok) throw new Error(refusal(result) ?? `Archon workflow ${command[1]} exited ${result.status}`);
      const reply = JSON.parse(result.stdout);
      if (!reply.ok || (command[1] === 'resume' && !reply.runs?.some(row => row.runId === runId)))
        throw new Error(`Archon did not confirm workflow ${command[1]} for run ${runId}`);
    }
  } else {
    const child = exec(binary, args,
      { cwd: project, env, detached: true, stdio: 'ignore', windowsHide: true });
    await new Promise((resolve, reject) => {
      let settled = false;
      child.once('error', (e) => { if (!settled) { settled = true; reject(new Error(`cannot start Archon's workflow answer: ${e.message}`)); } });
      child.once('spawn', () => { if (!settled) { settled = true; resolve(); } });
    });
    child.unref();
  }
  // The answer is taken when the run leaves the pause; a wait that stays open means Archon did not accept the answer.
  let after = detail;
  let delay = pollMs;
  const end = Date.now() + answerMs;
  while (Date.now() < end) {
    await sleep(delay);
    delay = Math.min(delay * 2, 5000);
    try { after = read(project, ['workflow', 'get', runId, '--verbose'], STATUS_READ_MS); } catch { continue; }
    if (after.status !== 'paused' || !decisionWaitOf(after)) break;
  }
  if (after.status === 'paused' && decisionWaitOf(after)) {
    throw new Error(`Archon did not take the answer for run ${runId} within ${Math.round(answerMs / 1000)} s; the answers are pinned in run-input.json, so hb run --answer can be run again`);
  }
  // Times and duration come from Archon's own events; when they cannot be read, the times come from the wait record and
  // the duration is unknown, never invented.
  let events = null;
  try { events = read(project, ['workflow', 'get', runId, '--verbose', '--events'], STATUS_READ_MS).events; } catch { /* events unavailable */ }
  const fromEvents = Array.isArray(events) ? events.filter((e) => e?.step_name === wait.nodeId || e?.data?.node?.id === wait.nodeId) : null;
  const startEvent = fromEvents?.find((e) => e.event_type === 'wait_started' || e.event_type === 'node_started');
  const answeredEvent = fromEvents?.find((e) => e.event_type === 'wait_answered' && (!e.data?.occurrence || e.data.occurrence === occurrence));
  const completedEvent = fromEvents?.find((e) => e.event_type === 'wait_completed');
  const startedAt = startEvent ? String(startEvent.data?.attempt?.startedAt ?? startEvent.data?.timing?.startedAt ?? startEvent.created_at ?? '') || null : (wait.waitingSince ?? null);
  const answeredAt = answeredEvent ? String(answeredEvent.created_at ?? '') || null : now();
  const waited = typeof completedEvent?.data?.waited_ms === 'number' ? completedEvent.data.waited_ms : null;
  const span = startedAt && answeredAt && Number.isFinite(Date.parse(startedAt)) && Number.isFinite(Date.parse(answeredAt)) ? Date.parse(answeredAt) - Date.parse(startedAt) : null;
  const durationMs = !fromEvents ? null : waited ?? span;
  appendRunsLine(project, { run: runId, workflow: 'hornbook-task', decisionWait: { node: wait.nodeId, form: wait.form ?? null, items: items.length, startedAt, answeredAt, durationMs }, at: answeredAt ?? now() });
  return { run: runId, workflow: 'hornbook-task', decisionWait: { node: wait.nodeId, form: wait.form ?? null, items: items.length, occurrence, startedAt, answeredAt, durationMs }, answers: appended.length };
}

// DH-882: a run Archon still reports active may not have written provenance.json yet (its first step can be minutes late
// when many runs start at once). A refusal flagged `starting` (the file's path) is waited out for up to START_LIMIT_MS; any
// other error, including the plain refusal of an ended run, goes out at once. Each attempt is a full verified read (git, a
// release hash, an Archon process), so between attempts only the file is looked at, every pollMs, and the full read is
// repeated when the file turns readable or every readMs (the cadence of the wait's own status reads), whichever is first.
export const START_LIMIT_MS = 600000;
export const START_POLL_MS = 2000;
const fileReadable = (file) => { try { JSON.parse(fs.readFileSync(file, 'utf8')); return true; } catch { return false; } };
// A limit as whole minutes, whole seconds or milliseconds: 10 minutes, 5 seconds, 250 milliseconds.
const limitText = (ms) => {
  const [unit, size] = ms >= 60000 && ms % 60000 === 0 ? ['minute', 60000] : ms >= 1000 && ms % 1000 === 0 ? ['second', 1000] : ['millisecond', 1];
  return `${ms / size} ${unit}${ms === size ? '' : 's'}`;
};
export async function untilStarted(attempt, { runId, actor, limitMs = START_LIMIT_MS, pollMs = START_POLL_MS, readMs = LINE_MS, readable = fileReadable, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), say = (m) => console.error(m), signals = process, onStale = null } = {}) {
  const limit = limitText(limitMs);
  const end = now() + limitMs;
  let said = false;
  let stop = null;
  const handlers = {};
  // A stop signal ends the starting phase at its next poll or read: the run keeps going and nothing is cancelled.
  for (const s of STOP_SIGNALS) signals.on(s, (handlers[s] = () => { if (!stop) stop = s; }));
  const off = () => { for (const s of STOP_SIGNALS) if (handlers[s]) signals.off(s, handlers[s]); };
  const interrupted = () => Object.assign(new Error(`${stop} received; run ${runId} is still starting and keeps going; nothing cancelled; wait again with: hb run --wait ${runId} --as ${actor}`), { exitCode: 128 + os.constants.signals[stop] });
  try {
    for (;;) {
      let host;
      let starting; // the refusal of a run Archon reports active with no readable provenance yet
      try { host = await attempt(); } catch (e) { if (e.starting === undefined) throw e; starting = e; }
      if (stop) throw interrupted();
      if (!starting) return host;
      // The starting error names the run's detail, so a local owner that has gone is reported here, not at the limit.
      if (onStale && ownerGone(starting.detail)) throw Object.assign(new Error(onStale(starting.detail)), { exitCode: 1 });
      if (now() >= end) throw new Error(`run ${runId} still has no readable provenance.json after ${limit}; it keeps going and nothing was recorded; wait again with: hb run --wait ${runId} --as ${actor}`);
      if (!said) { say(`hb: run ${runId} is still starting: its provenance.json is not written yet; waiting up to ${limit} for it`); said = true; }
      const due = now() + readMs;
      // Without a path to watch only the timed full read repeats; no working-directory-relative file is looked at.
      do { await sleep(pollMs); if (stop) throw interrupted(); } while (now() < due && now() < end && !(starting.starting && readable(starting.starting)));
    }
  } finally { off(); }
}

export const ADJUDICATE = 'hornbook-adjudicate';
export const RECHECK = 'hornbook-recheck';
// Merges the integration branch into a conflicting task branch (DH-1360); a passed run is delivered as a build is.
export const CONFLICT = 'hornbook-conflict';
// Judges one accepted task's criteria that no test checks (DH-1974); it records no receipt and needs no claim.
export const JUDGE = 'hornbook-judge';
export const sha256 = (b) => createHash('sha256').update(b).digest('hex');

// The exact bytes the coordinator reads; their digest is what a confirmation must name.
// by names the route that proposed them, from the run's jev/route.json when that file is present.
export function inspectProposal(record) {
  if (record.verdict !== 'passed' || !record.artifacts) return null;
  const file = path.join(record.artifacts, 'proposal.json');
  if (!exists(file)) return null;
  const bytes = fs.readFileSync(file);
  const routeFile = path.join(record.artifacts, 'jev/route.json');
  let by = null;
  if (exists(routeFile)) {
    try {
      const r = readJson(routeFile);
      by = r.route === 'jev' && r.model ? { route: 'jev', model: r.model } : { route: 'agent', cause: r.cause ?? 'unknown' };
    } catch { by = { route: 'agent', cause: 'route.json is unreadable' }; }
  }
  return { file, bytes, digest: sha256(bytes), ...(by && { by }) };
}

// The one line the CLI adds to stderr after the digest, so stdout stays exactly the proposal bytes.
export const proposalRouteLine = (by) => (by?.route === 'jev' ? `proposed by: jev ${by.model}` : `proposed by: agent (${by?.cause ?? 'unknown'})`);
// DH-897: a gone worktree can show the stored verdict and note a build record, or retry an unfinished recording.
export const groomCheckLine = (r, actor) => `next: to see this groom again${r.workingPath && !exists(r.workingPath) ? ' (may show the stored verdict or verify and record again; a build record may be noted)' : ' (this check verifies the run and records again)'}: hb run --check ${r.run} --as ${actor ?? '<you>'}`;

// The adjudication receipt of a task that names a run, as { task, receipt, counted }, or null when none names it; counted
// is false once a later reject or reopen set the receipt aside. Read-only: hb task history of that task alone.
export function adjudicationReceipt(project, task, run, { fetch = true } = {}) {
  const { history } = taskScript(project, ['history', '--task', task, ...(fetch ? [] : ['--no-fetch']), '--json']);
  const row = history.findLast((h) => h.type === 'adjudication' && h.run === run);
  return row ? { task, receipt: row.receipt, counted: row.counted !== false } : null;
}

// The receipt an inspected adjudication proposal is already recorded in, from the task the proposal names; a proposal
// naming no task, or a failed ledger read, gives null, and the inspection then reads as before.
export function inspectedReceipt(project, record, proposal) {
  try {
    const task = JSON.parse(proposal.bytes).task;
    return typeof task === 'string' && /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(task) ? adjudicationReceipt(project, task, record.run) : null;
  } catch { return null; }
}

// The receipt that holds the confirmation of a checked tryout, as adjudicationReceipt gives it, or null: none names the run,
// a later reject or reopen set it aside, or it cannot be read. The list then names the command that confirms it.
export function confirmedTryout(project, record) {
  const proposal = currentWorkflow(record.workflow) === TRYOUT && !record.recorded?.receipt ? inspectProposal(record) : null;
  const found = proposal && inspectedReceipt(project, record, proposal);
  return found?.counted ? found : null;
}

export function confirmAdjudication(project, record, detail, actor, digest) {
  if (!actor) throw new Error('name the coordinator with --as');
  if (record.status !== 'completed' || record.verdict !== 'passed') throw new Error(`run ${record.run} is ${record.status}, verdict ${record.verdict}${record.problems.length ? ` (${record.problems.join('; ')})` : ''}; only a completed passing run can be confirmed; nothing recorded`);
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('--digest must be the 64-character lowercase sha256 shown by inspection; nothing recorded');
  // The task and subject come from Archon's record of the run, not from a file inside it; a profile line must bind to the record.
  const m = boundRunMessage(detail.user_message, record, 'adjudicate');
  const file = path.join(record.artifacts, 'proposal.json');
  if (!exists(file) || sha256(fs.readFileSync(file)) !== digest) throw new Error(`the proposal of run ${record.run} no longer has sha256 ${digest}; inspect it again; nothing recorded`);
  const route = runRoute(project);
  if (route.key) { staleRefs(project); fetchRouteBranches(project, route, route.prefix, routeBranches(project, route, routeLedgerTip(project, route))); }
  else git(project, 'fetch', '-q', 'origin');
  const out = taskScript(project, ['adjudicate', m.task, '--run', record.run, '--subject', m.subject, '--proposal', file, '--digest', digest, '--artifacts', record.artifacts, '--as', actor, '--json']);
  return { task: m.task, subject: m.subject, receipt: out.receipt, unchanged: out.unchanged };
}

// A recheck records the reviewer node as its actor and the coordinator who confirmed the digest as confirmedBy.
// The task, subject and captured target come from Archon's record of the run message, not from a file inside it.
export function confirmRecheck(project, record, detail, actor, digest, script) {
  if (!actor) throw new Error('name the coordinator with --as');
  if (record.status !== 'completed' || record.verdict !== 'passed') throw new Error(`run ${record.run} is ${record.status}, verdict ${record.verdict}${record.problems.length ? ` (${record.problems.join('; ')})` : ''}; only a completed passing run can be confirmed; nothing recorded`);
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('--digest must be the 64-character lowercase sha256 shown by inspection; nothing recorded');
  const m = boundRunMessage(detail.user_message, record, 'recheck');
  const file = record.artifacts && path.join(record.artifacts, 'proposal.json');
  if (!file || !exists(file) || sha256(fs.readFileSync(file)) !== digest) throw new Error(`the proposal of run ${record.run} no longer has sha256 ${digest}; inspect it again; nothing recorded`);
  // The protected receipt transaction fetches the ledger and recognizes retries before checking freshness.
  if (!script) ledgerTip(project, runRoute(project));
  const node = 'review';
  const reviewer = nodeActor(record, node);
  const out = taskScript(project, ['confirm-recheck', m.task, '--run', record.run, '--subject', m.subject, '--target', m.target, '--proposal', file, '--digest', digest, '--artifacts', record.artifacts, '--as', actor, '--node', node, '--node-host', reviewer.host, '--node-model', reviewer.model, '--json'], { script });
  return { ...m, receipt: out.receipt, unchanged: out.unchanged };
}

// Unrolled rounds name their nodes <node>-r<n>; each node instance is its own session.
// `ran` is the node that did the work when it is not `node` itself: a round's reviewer ran as its fresh twin (DH-744), and the
// receipt keeps the node's own name so findings are named the same in every round.
export const nodeActor = (record, node, ran = node) => ({
  kind: 'workflow-node', id: `archon:${record.run}:${node}`,
  host: record.bindings?.[ran]?.provider ?? record.provenance?.provider ?? 'unknown',
  model: record.bindings?.[ran]?.requestedModel ?? record.provenance?.requestedModel ?? 'unknown', session: `${record.run}:${node}`,
});

export const actorOf = (id, session) => ({ kind: id.startsWith('human:') ? 'human' : 'agent', id, host: id.split(':')[0], model: 'unknown', session });

export const readDir = (dir) => (exists(dir) ? fs.readdirSync(dir).sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')) || (a < b ? -1 : 1)) : []);

const COSTS_BEGIN = /^<!-- hb:costs:begin -->\r?\n/m;
const COSTS_END = /^<!-- hb:costs:end -->\r?$/m;
const PROFILES_BEGIN = /^<!-- hb:costs:profiles:begin -->\r?\n/m;
const PROFILES_END = /^<!-- hb:costs:profiles:end -->\r?$/m;
const COSTS_FILES = { costs: ['docs/costs.md', COSTS_BEGIN, COSTS_END], profiles: ['docs/costs-profiles.md', PROFILES_BEGIN, PROFILES_END] };

// A cost file's bytes and the span between its markers, or null when it is missing or lacks the pair.
// latin1 keeps one character per byte, so offsets are byte offsets and the bytes outside the markers stay exact.
function markedCostFile(project, [rel, beginMark, endMark]) {
  const file = path.join(project, rel);
  let bytes;
  try { bytes = fs.readFileSync(file); } catch { return null; }
  const text = bytes.toString('latin1');
  const begin = beginMark.exec(text);
  const from = begin ? begin.index + begin[0].length : -1;
  const end = begin ? endMark.exec(text.slice(from)) : null;
  return end ? { file, bytes, from, to: from + end.index } : null;
}

// Runs `fn` while holding costs.lock in the state folder, so overlapping updaters write one after another. Without a state
// folder there is no other hb to wait for. A lock held by a process this host reports gone is taken over.
export const pauseMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function withCostsLock(project, fn, waitMs = 60000) {
  const lock = statePath(project, 'costs.lock');
  if (!fs.existsSync(path.dirname(lock))) return fn();
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname() })); } finally { fs.closeSync(fd); }
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') return { error: `cost lock: ${e.message}` };
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(lock, 'utf8')); } catch { /* being written, or unreadable */ }
      let stale = holder ? holder.host === os.hostname() && gone(holder.pid) : false;
      if (!holder) { try { stale = Date.now() - fs.statSync(lock).mtimeMs > 10000; } catch { stale = true; } }
      if (stale) { fs.rmSync(lock, { force: true }); continue; }
      if (Date.now() > deadline) return { error: 'cost lock is held by another process' };
      pauseMs(50);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

// The task sizes from the project's task script: null when the script is missing or is a release without `sizes`, which
// answers an unknown command with its usage text and exit 1. Any other failure throws with its reason. The delivered
// counts are kept in the state folder's delivered-counts.json, so a check diffs only newly finished ranges (DH-1791); a
// script that refuses --counts is asked again without it.
export function taskSizes(project) {
  const script = statePath(project, 'bin/task.mjs');
  if (!fs.existsSync(script)) return null;
  const sizes = (extra) => run(process.execPath, [script, 'sizes', '--json', ...extra], { cwd: project, allowFail: true, ...startEnv() });
  let res = sizes(['--counts', statePath(project, 'delivered-counts.json')]);
  if (!res.ok) res = sizes([]);
  if (res.status === 1 && res.stdout.startsWith('usage: task.mjs')) return null;
  if (!res.ok) throw new Error(res.stderr.trim() || `task sizes exited ${res.status}`);
  try { return JSON.parse(res.stdout); } catch (e) { throw new Error(`task sizes printed no readable JSON: ${e.message}`); }
}

// Regenerates the marked part of docs/costs.md, and of its companion docs/costs-profiles.md (the settled runs by starting
// release and provider profile), from one run-list call, the task sizes, the known spend of the runs a spend limit stopped and
// the priced USD of the finished DeepSeek runs. Never throws: the outcome is only reported. The run list is checked before the
// sizes and the run log are read, so a refused list reports its own reason. With neither file marked Archon is not asked;
// `only: 'profiles'` refreshes the companion alone, as hb does after a retained host rewrote docs/costs.md.
// The work runs under costs.lock, and each process writes its own temporary file per record and renames it, so a record is
// never half-written. The run list is the project's whole inventory, both known homes (DH-1152), so a run from before a
// switch keeps its cost.
export function updateCostRecord(project, listRuns = () => allRunsJson(project, ['workflow', 'runs', '--limit', '10000']), readSizes = taskSizes, verify = () => {}, readSpent = stoppedSpend, readDeepseek = deepseekSpend, { only, attribution = runAttribution, lockMs, timing } = {}) {
  const wanted = only ? [only] : ['costs', 'profiles'];
  if (!wanted.some((k) => markedCostFile(project, COSTS_FILES[k]))) return { skipped: true };
  return withCostsLock(project, () => {
    const marked = Object.fromEntries(wanted.map((k) => [k, markedCostFile(project, COSTS_FILES[k])]));
    if (!wanted.some((k) => marked[k])) return { skipped: true };
    let list;
    try { list = listRuns(); } catch (e) { if (e.recoveryBinding) throw e; return { error: `archon workflow runs failed: ${e.message}` }; }
    const refused = list?.refused ?? checkRunList(list);
    if (refused) return { error: refused };
    let sizes = null;
    if (marked.costs) { try { sizes = lap(timing, 'taskSizes', () => readSizes(project)); } catch (e) { return { error: `sizes: ${e.message}` }; } }
    let spent;
    try { spent = readSpent(project); } catch (e) { return { error: `run log: ${e.message}` }; }
    let deepseek;
    try { deepseek = readDeepseek(project); } catch (e) { return { error: `run log: ${e.message}` }; }
    // The renderers take a Map from run id to its priced USD, as stoppedSpend gives one from run id to known spend.
    const priced = new Map([...deepseek].map(([id, spend]) => [id, spend.usd]));
    const outs = {};
    if (marked.costs) outs.costs = renderCosts(list, sizes, spent, priced);
    if (marked.profiles) {
      let joined;
      try { joined = attribution(project); } catch (e) { return { error: `run log: ${e.message}` }; }
      outs.profiles = renderProfileCosts(list, joined, spent, priced);
    }
    for (const out of Object.values(outs)) if (out.refused) return { error: out.refused };
    verify();
    for (const [kind, out] of Object.entries(outs)) {
      const { file, bytes, from, to } = marked[kind];
      const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
      try {
        fs.writeFileSync(tmp, Buffer.concat([bytes.subarray(0, from), Buffer.from(out.text, 'utf8'), bytes.subarray(to)]));
        fs.renameSync(tmp, file);
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* the error below is what is reported */ }
        return { error: e.message };
      }
    }
    return { updated: Object.values(outs)[0].runs };
  }, lockMs);
}

// The one place a foreground console starts. Tests may pass another start function, but this default always hides the
// child window on Windows and is the call the static WindowsHide check audits. Every other option the caller gives,
// such as the detached process group the hub ends on stop, is forwarded.
function startUiProcess(bin, args, opts) {
  return spawn(bin, args, { ...opts, windowsHide: true });
}

// Starts one console and keeps its start record; the caller holds the child, and `serve` waits for it while the hub
// (`hb ui` with its page) ends it with the process tree when it stops.
export function consoleChild(project, port, { spawnImpl = startUiProcess, env, detached = false, engine } = {}) {
  const release = activeRelease(project);
  const active = release.tools?.archon?.version;
  // The console runs on the engine and home it opens (DH-1152), so its provider list and runs are that engine's: the
  // selected engine by default, or the engine the caller names (hb ui --legacy-console names 0.14.0 and the base).
  const version = engine ?? active ?? null;
  const bin = version && version !== active ? engineBinFor(project, version) : archonBinFor(release);
  if (!bin) throw new Error(`Archon ${version} is not installed; install it with hb tools, then open its console`);
  const file = statePath(project, 'ui.json');
  const childEnv = { ...(env ?? archonEnv(release)) };
  // Archon answers every website open in the browser when this is unset, empty or *, so the console names its own address (DH-3106).
  if (['', '*'].includes(childEnv.WEB_UI_ORIGIN ?? '')) childEnv.WEB_UI_ORIGIN = `http://127.0.0.1:${port || 3090}`;
  childEnv.BUN_OPTIONS = withConsoleGuard(childEnv.BUN_OPTIONS, childEnv.HOST, childEnv.WEB_UI_ORIGIN);
  const child = spawnImpl(bin, ['serve', ...(port ? ['--port', String(port)] : [])], { cwd: project, env: childEnv, stdio: 'inherit', windowsHide: true, ...(detached && { detached: true }) });
  // A start record identifies this project, the release and pin it resolved, its engine home, and the process on this
  // host. Older records with fewer fields are observed as legacy/unknown rather than assumed to be this project's console.
  child.once('spawn', () => writeJson(file, {
    pid: child.pid,
    port: Number(port ?? 3090),
    project: realProject(project),
    host: os.hostname(),
    release: release.id ?? null,
    pin: version,
    home: childEnv.ARCHON_HOME ?? null,
    startedAt: new Date().toISOString(),
    // What proves later that a process with this number is still this one (DH-3117); left out where it cannot be read.
    identity: lockProcess(child.pid, { timeout: 5000 }).identity ?? undefined,
  }));
  child.on('close', () => {
    const { record } = readUiMetadata(project);
    if (record?.pid === child.pid) fs.rmSync(file, { force: true });
  });
  return child;
}

export function serve(project, port, { spawnImpl = startUiProcess, env } = {}) {
  return new Promise((resolve) => {
    const child = consoleChild(project, port, { spawnImpl, env });
    child.on('close', (code) => resolve(code));
  });
}
