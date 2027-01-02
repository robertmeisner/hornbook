import { operatorCli, refusal, refusalCode, runSelector, toolVersion, workflowArgs } from './archon-cli.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { uncollected } from '../components/backlog/lib/heavy-checks.mjs';
import { laterProgram } from '../components/backlog/lib/process-tree.mjs';
import { NO_CHECK } from '../components/backlog/lib/no-checks.mjs';
import { chargeMode } from './limits.mjs';
import { HB_VAR, claudeConfig, claudeConfigLine, claudeEnv, removedNote } from './claude-config.mjs';
import { DEEPSEEK, deepseekRelease, keyNeeds } from './models.mjs';
import { retryRegistration } from './provider-retry.mjs';
import { clearLeftover, dropEnded, dropRecord, newRecord, recorded } from './registration-record.mjs';
import { ledgerProblems, projectEngines, readActive, readLedger, readRelease, releasePath } from './project.mjs';
import { announceDownloads, enabledTools, installTool, providerPlan, toolInstalled, toolPath, toolSize } from './tools.mjs';
import { exists, git, readJson, run, storeDir, writeJson } from './util.mjs';
import { ENGINE_DIR, LEGACY_ENGINE, archonBase, boundBin, boundHome, differingSettings, dropCopies, engineHome, engineHomes, isLegacyEngine, keepRunRecords, providerReceipts, takeOverSettings, withArchonHome } from './archon-home.mjs';
import { statePath, stateRel, currentWorkflow, sharedWorkflowFile } from './names.mjs';
import { ACTIVE, RUN_ID, lockProcess } from './task-launch.mjs';
import { stillWorking } from './progress.mjs';
import { homeCommand } from './engine-command.mjs';
import { releaseAnchor } from './host.mjs';
import { runBaselineState, runReleaseCopy } from './release-restore.mjs';
import { askConsole, consoleHost } from './console-address.mjs';
import { withConsoleGuard } from './console-guard.mjs';
import { effectiveLaunches, journalLines } from './verdict-recording.mjs';
import { pauseMs } from './run-costs.mjs';
import { ownerKnownSince } from './run-owner-note.mjs';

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
    try { if (fs.statSync(recorded).isDirectory()) first = homeAt(recorded); } catch { /* gone: the known homes decide */ }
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

// An engine home by its folder alone, with the engine version that folder names.
const homeAt = (home) => ({ home, version: path.basename(path.dirname(home)) === ENGINE_DIR ? path.basename(home) : LEGACY_ENGINE });

// Whether the run is gone for good (DH-3159): asks the home the run's line records, every known engine home and the active
// release's own, in turn. Only Archon's own not_found answer for this run says that a home does not hold it, and at least
// one home must have given it. A home whose engine is not installed is empty only without a database. `silent` is the first
// home that gave no answer; it proves nothing. A bound route would answer for every home, so none is used here.
// `quiet` is for a sweep over many runs: the homes that gave no answer in it, which are not asked again. The sweep goes on
// past them and learns the run's `status`, as runHomeFor finds it: the recorded home settles it, else one home must hold it.
// While the recorded home gives no answer, a copy of the run in another home settles nothing (DH-3170).
export function forgottenRun(project, runId, { timeout = STATUS_READ_MS, quiet } = {}) {
  return withArchonHome(null, () => {
    const homes = engineHomes();
    try { const { version } = activeRelease(project).tools.archon; homes.push({ home: engineHome(version), version }); } catch { /* no active engine */ }
    const recorded = recordedHome(project, runId);
    if (recorded && exists(recorded)) homes.unshift(homeAt(recorded));
    const asked = new Set(), held = [];
    let absent = false, silent = null;
    for (const { home, version } of homes) {
      const at = path.resolve(home);
      if (asked.has(at)) continue;
      asked.add(at);
      const bin = engineBinFor(project, version);
      if (!bin && !exists(path.join(home, 'archon.db'))) continue;
      let answer = null;
      try { answer = bin && !quiet?.has(at) && JSON.parse(run(bin, ['workflow', 'get', runId, '--json'], { env: { ...archonEnv(version), ARCHON_HOME: home }, cwd: project, allowFail: true, timeout, killSignal: 'SIGKILL' }).stdout); } catch { /* no answer */ }
      if (answer?.id === runId) held.push(answer.status);
      else if (answer?.error === 'not_found' && answer.runId === runId) absent = true;
      else { silent ??= home; quiet?.add(at); }
      if ((held.length || silent) && (!quiet || (recorded && at === path.resolve(recorded)))) break;
    }
    if (held.length) return { forgotten: false, silent: null, status: held.length === 1 ? held[0] : null };
    return { forgotten: absent && !silent, silent, status: null };
  });
}

// The Archon home a run's newest line records, or undefined; an unreadable journal leaves discovery to the engines. The line
// of a foreground run, as hb deliver starts a landing, names no launch (DH-3159).
export function recordedHome(project, runId) {
  try { return effectiveLaunches(journalLines(project)).findLast((row) => row.run === runId && row.archonHome)?.archonHome; } catch { return undefined; }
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
  const { before, current } = projectEngines(project, version);
  const first = !providerReceipts(home).length;
  const taken = takeOverSettings(home, version, before);
  // Names only: a badly written .env line can hold a secret in the place of a variable name.
  if (taken) announce(`hb: took over ${taken.names.join(' and ')} from ${taken.from} into ${home}, the new engine's folder, so your key and settings there still count`);
  fs.mkdirSync(home, { recursive: true });
  dropCopies(home, gone);
  keepRunRecords(home, version);
  // hb apply switches before this folder is set up, so the comparison activate() makes at a switch comes here (DH-3172).
  if (first && before && current === version) for (const line of differingSettings(before, version)) announce(line);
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

// The same for a process that a record names: on Windows it has also gone when a program that started after `since`, the time
// of that record, has its number (DH-3205).
export const recordedGone = (pid, since) => gone(pid) || laterProgram(pid, since);

// A run whose recorded owner process is on this machine and gone, as after a restart or a kill; callers test its status.
// An owner on another machine, absent or unreadable, never counts as gone. Archon's record holds no time, so a later
// program with the owner's number is told by hb's own note on the run.
export function ownerGone(run, { host = os.hostname(), isGone = gone } = {}) {
  const owner = run?.metadata?.execution_owner;
  return owner?.host === host && (isGone(owner.pid) || laterProgram(owner.pid, ownerKnownSince(run.id, owner.pid)));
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
export async function readUiHealth(port, { address = '127.0.0.1', fetchImpl = globalThis.fetch, timeout = 800 } = {}) {
  if (!Number.isInteger(Number(port)) || Number(port) <= 0) return null;
  try {
    const res = await fetchImpl(`http://${address}:${Number(port)}/api/health`, { signal: AbortSignal.timeout(timeout) });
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
  // A record from before hb wrote the address is of a console asked at 127.0.0.1; the host in server.json comes after it (DH-3154).
  try { answer = await askConsole(port, { health, address: record.address || '127.0.0.1', home: next.home }); } catch { answer = null; }
  if (typeof answer?.version === 'string') Object.assign(next, { observed: { version: answer.version }, address: answer.address });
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

// A stop at the naming bound (DH-938) carries a reason in place of the received signal. env is the one the run got.
export function stopMessage({ signal, id, status, reason, stopping }, bin, log, env) {
  const engine = homeCommand(bin, env?.ARCHON_HOME);
  if (!id) return `hb: ${reason ?? `${signal} received before Archon named the run`}; nothing cancelled; see ${log}`;
  const after = reason ?? signal;
  if (status === null) return `hb: run ${id} was asked to cancel after ${after}, but Archon did not report its status; check it with: ${engine} workflow get ${id}`;
  if (stopping) return `hb: Archon is still stopping run ${id} after ${after}`;
  if (ACTIVE.includes(status)) return `hb: run ${id} is still ${status} after ${after}; release it with: ${engine} workflow abandon ${runSelector(toolVersion(bin), id).join(' ')}`;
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
    const res = runBaselineState(project, baseline, 'ledger.json');
    if (res.unavailable) return { id, release: null, ledger: null, problems: [res.unavailable], incomplete: true };
    try { base = res.ok ? JSON.parse(res.stdout) : null; } catch { /* unreadable ledger */ }
    if (typeof base?.release !== 'string') base = null;
  }
  const holds = base && base.release !== id ? [`provenance.json names release ${id} but the run's baseline ${baseline.slice(0, 12)} holds ${base.release}`] : [];
  const blocked = (problems) => ({ id, release: null, ledger: null, problems });
  // The named release is checked the same way whether or not it is active: its copy must hash as installed, and the
  // baseline ledger at the run's commit must name it and match its copy. Missing evidence blocks the run.
  // A folder another checkout's activation untracked is restored from the integration ref, never from the run's commits (DH-1957).
  const found = runReleaseCopy(project, id);
  if (found.missing) {
    const problem = `release ${id} named in provenance.json is not installed in ${stateRel(project, 'releases')}; not verified against another release`;
    const result = blocked(found.reason ? [problem, found.reason] : [problem]);
    if (found.incomplete) result.incomplete = true;
    return result;
  }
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
  const address = consoleHost(childEnv.HOST);
  // Archon answers every website open in the browser when this is unset, empty or *, so the console names its own address (DH-3106).
  childEnv.WEB_UI_ORIGIN = (childEnv.WEB_UI_ORIGIN ?? '').trim();
  if (['', '*'].includes(childEnv.WEB_UI_ORIGIN)) childEnv.WEB_UI_ORIGIN = `http://${address}:${port || 3090}`;
  // With another form the console refuses its own page, so nothing is started (DH-3135).
  if (!/^https?:\/\//i.test(childEnv.WEB_UI_ORIGIN)) {
    const origin = childEnv.WEB_UI_ORIGIN.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    // Only a host with an optional port gives an address to advise; put before anything else, a scheme makes another wrong value.
    const isHost = /^(?:[\w.-]+|\[[\da-f:.]+\])(?::\d+)?$/i.test(origin) && URL.canParse(`http://${origin}`);
    const form = isHost ? `the address with its scheme: https://${origin}, or http://${origin}`
      : 'the whole address with its scheme, such as https://console.example.org, or http://desk.example.org:8080';
    throw new Error(`WEB_UI_ORIGIN is "${childEnv.WEB_UI_ORIGIN}", which does not begin with http:// or https://, so the console was not started; set it to ${form} when it is opened without encryption`);
  }
  childEnv.BUN_OPTIONS = withConsoleGuard(childEnv.BUN_OPTIONS, childEnv.HOST, childEnv.WEB_UI_ORIGIN);
  const child = spawnImpl(bin, ['serve', ...(port ? ['--port', String(port)] : [])], { cwd: project, env: childEnv, stdio: 'inherit', windowsHide: true, ...(detached && { detached: true }) });
  // A start record identifies this project, the release and pin it resolved, its engine home, and the process on this
  // host. Older records with fewer fields are observed as legacy/unknown rather than assumed to be this project's console.
  child.once('spawn', () => writeJson(file, {
    pid: child.pid,
    port: Number(port ?? 3090),
    // Where it is asked and linked; `host` below is the name of this computer.
    address,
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
