import { operatorCli, refusal, refusalCode, runSelector, STORAGE_HINT, toolVersion, workflowArgs } from './archon-cli.mjs';
import { piCatalog } from './pi-catalog.mjs';
import { preflightRoles } from './preflight-roles.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { appendJournal } from './run-journal-append.mjs';
import { runStep } from './run-step.mjs';
import { GROOM_SURFACE_PROOF_COMMAND, GROOM_SURFACE_PROOF_LEGACY_COMMANDS } from './groom-proof-command.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { canonical, parseTask, runMessage, shownHolder, taskVersion } from '../components/backlog/lib/format.mjs';
import { uncollected, waitOf } from '../components/backlog/lib/heavy-checks.mjs';
import { runRows, taskRuns } from '../components/backlog/lib/groom.mjs';
import { fetchLedger, fetchRouteBranches, git as routeGit, routeBranches, staleRefs, tip as routeLedgerTip } from '../components/backlog/lib/ledger.mjs';
import { dropUnrunBranch } from '../components/backlog/lib/run-refs.mjs';
import { refusalOf, refusalRoutes } from '../components/backlog/lib/provider-refusal.mjs';
import { creditsLine, creditsOf } from '../components/backlog/lib/provider-credits.mjs';
import { codexRefresh } from '../components/backlog/lib/codex-refresh.mjs';
import { guardWorkflowWrite, originRoute, pushWorkflowRefs, resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { taskWritesWorkflowRefs } from '../components/backlog/lib/task-args.mjs';
import { harnessGitConfig, personalFiles, precheck, restoreBaseView, workflowBaseView } from './archon-gitconfig.mjs';
import { oneLine, timeoutFrom } from '../components/backlog/lib/jev.mjs';
import { DETACHED, STOP_SIGNALS, endTree } from '../components/backlog/lib/process-tree.mjs';
import { stoodStillSeen } from '../components/backlog/lib/quiet-picture.mjs';
import { NO_CHECK } from '../components/backlog/lib/no-checks.mjs';
import { capsLine, capStop, chargeMode, dailyListing, dayRefusal, daySpend, releaseLimits, runSpend, spendGapLine, spendStop, weighedRunTokens } from './limits.mjs';
import { accounting, checkRunList, renderCosts, renderProfileCosts } from './costs.mjs';
import { isFastLaneStop, isUnreachable, runAttribution, stopCause } from './runs.mjs';
import { listedRow, ownRuns } from './own-runs.mjs';
import { readRuns, stepRead, transcriptFolder } from './evidence.mjs';
import { fillResumedSteps, transcriptFolderOf } from './transcript-usage.mjs';
import { requiredWorkflowPlugins, workflowPluginsProblem } from './workflow-plugins.mjs';
import { HB_VAR, claudeConfig, claudeConfigLine, claudeConfigMismatch, claudeEnv, claudeLoginCommand, namedFolder, recordedFolderEnv, removedNote } from './claude-config.mjs';
import { DEEPSEEK, EFFORTS, PROVIDER_TABLE, deepseekRelease, keyNeeds, nodePlugins, onDeepseek, parseNodes, providerProfileFacts } from './models.mjs';
import { PROTECTED_PROFILE_REFUSAL, continuationProfile, piChildVars, profileEnv, profileLine, profileRecord, resolveAccounts, resolveRunProfile, supportsSelection, variantText, writeProfileWorkflowSource } from './provider-profiles.mjs';
import { retryRegistration } from './provider-retry.mjs';
import { clearLeftover, dropEnded, dropRecord, newRecord, recorded } from './registration-record.mjs';
import { ledgerProblems, missingFromTree, missingText, readActive, readLedger, readRelease, releaseJev, releasePath, shellArg, surfaceDrift, verifyReused, claudeSkillsRoot } from './project.mjs';
import { afterRun, failedRetrospective, improvementConfig, recordRefusal, recordSteps, underRecordLock } from './retrospect.mjs';
import { fileSuggestions } from './suggestions.mjs';
import { noteTaskRecord } from './task-record.mjs';
import { releaseTarget, routeOf, taskSourceLines } from './release-target.mjs';
import { readInProcess } from './task-reads.mjs';
import { preserveDeliverables, referenceLines } from './deliverables.mjs';
import { boundRunMessage } from './run-message-binding.mjs';
import { interruptedOf } from './run-interrupted.mjs';
import { INTEGRATE, Refusal, bindLaunch, cancelLaunch, closeIntegrate, finishIntegrate, launchIntegrate, leadsText, protectedTarget, runGitEnv, settleLaunch } from './integrate.mjs';
import { announceDownloads, enabledTools, installTool, providerGap, providerPlan, pinnedRtk, toolInstalled, toolPath, toolSize } from './tools.mjs';
import { agentCliProblem, agentPoolEnv, claudeConfigFiles, stepEnv, stepPath } from './node-env.mjs';
import { workspaceFolders } from './run-records.mjs';
import { exists, git, hashFile, readJson, run, storeDir, writeJson, writeJsonAtomic } from './util.mjs';
import { ANSWERED_MERGES, answerMerges } from './answer-merges.mjs';
import { ENGINE_DIR, LEGACY_ENGINE, archonBase, boundBin, boundHome, engineHome, engineHomes, isLegacyEngine, keepRunRecords, withArchonHome } from './archon-home.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { showState, STATE_DIRS, statePath, stateRel, currentWorkflow, workflowFile, sharedWorkflowFile, workflowLayout, WORKFLOW_LAYOUT, workflowMigration, manifestName } from './names.mjs';
import { ACTIVE, RUN_ID, beginTaskAttempt, listedBuild, deferredLaunch, taskLaunchInventory, inspectTaskLaunch, launchTaskId, lockProcess, repositoryOf, spawnGated, spawnTaskArchon, startLowered, taskIdInRun } from './task-launch.mjs';
import { stillWorking, withProgress } from './progress.mjs';
import { diskCheck } from './disk-capacity.mjs';
import { codexState } from './profile-status.mjs';
import { memoryTmpFor } from './run-memory-tmp.mjs';
import { adviceOf, lossOf, unsavedFiles } from './unsaved-files.mjs';
import { activeDrift, releaseAnchor } from './host.mjs';
import { committedState } from './committed-state.mjs';
import { restoreRelease } from './release-restore.mjs';
import { integrationBranch } from './session.mjs';
import { KEY_VAR, claudeKey } from './step-boundary-claude.mjs';
import { boundaryAdmission, boundaryExec, boundaryLine, boundaryStatus, boundaryDotenv, safeBoundaryFile, stageBoundary } from './step-boundary.mjs';
import { checkProposal as checkRecheckProposal, freshnessProblems } from '../components/backlog/lib/recheck.mjs';
import { claudeAccount, codexAccount, holdRefusal, holdsForWorkflow, launchHoldDomain, recordedQuotaDomain, recordHolds, trustedWorkflowSource } from './route-hold.mjs';
import { quotaStop } from './quota-admission.mjs';
import { setupStep } from './setup-saved.mjs';
import { signInElsewhere, signInStop } from './sign-in.mjs';
import { quotaObservation, quotaStopsOf } from './quota-stop.mjs';
import { chainOf, custodyHold, custodyOf, resumableFailure, selectSuccessor, settlementHold } from './quota-failover.mjs';
import { refuseWhileConsoleLive } from './answer-console.mjs';
import { groomUnwanted } from './groom-wanted.mjs';
import { lessThinking } from './economy-savings.mjs';
import { checkTryoutStart, TRYOUT } from './tryout.mjs';
import { confirmTryout } from './tryout-confirm.mjs';
import { withConsoleGuard } from './console-guard.mjs';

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
const noCheckWarnings = (project, releaseId, kind) => (['hornbook-groom', 'hornbook-task'].includes(kind) && checksNotApplicable(project, releaseId) ? [`warning: ${NO_CHECK}`] : []);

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
function claudeLaunch(release, plain, archon = release?.archon) {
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

function engineBinFor(project, version) {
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
function recordedHome(project, runId) {
  try { return launchLine(project, row => row.run === runId && row.archonHome)?.archonHome; } catch { return undefined; }
}

function runAtHome(project, runId, home, version, timeout) {
  const bin = engineBinFor(project, version);
  if (!bin) return null;
  const detail = archonTry(bin, project, ['workflow', 'get', runId, '--verbose', '--json'], timeout, { ...archonEnv(version), ARCHON_HOME: home });
  return detail?.id === runId ? { home, bin, version, detail } : null;
}

// The runs the project's own run log names. A linked worktree has no log of its own, so the main checkout's counts too.
function recordedRuns(project) {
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
function engineUsed(project, home, version, listing) {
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

// The homes one run-list read asks, each with the binary that can read it: the selected engine's home first, then every
// other created home whose engine has a binary here. DH-1693: `named` adds the homes a caller names (the homes the
// project's run journal records its launches under, such as a project's own ARCHON_HOME), each read with the binary of
// the engine its folder names (`<base>/hornbook-engines/<version>`, else the legacy engine).
function listingEntries(project, release, named = []) {
  const rel = release !== undefined ? release : activeRelease(project);
  const version = rel?.tools?.archon?.version;
  const home = boundHome() ?? engineHome(version);
  const entries = [{ home, version, bin: boundBin() ?? archonBinFor(rel), selected: true }];
  for (const h of engineHomes()) {
    if (h.home === home) continue;
    const bin = engineBinFor(project, h.version);
    if (bin && exists(h.home)) entries.push({ ...h, bin, selected: false });
  }
  for (const h of named) {
    const at = path.resolve(h);
    if (entries.some((e) => path.resolve(e.home) === at) || !exists(at)) continue;
    const v = path.basename(path.dirname(at)) === ENGINE_DIR ? path.basename(at) : LEGACY_ENGINE;
    const bin = engineBinFor(project, v);
    if (bin) entries.push({ home: at, version: v, bin, selected: false, named: true });
  }
  return entries;
}
const listArgs = (limit) => ['workflow', 'runs', '--limit', String(limit), '--json'];
const listEnv = (entry) => ({ ...archonEnv(entry.version), ARCHON_HOME: entry.home });
// An uncreated home, or one this project never used, adds no rows; the selected engine's home and a named one always count.
const usedListings = (project, listed) => listed.filter((e) => e.selected || e.named || engineUsed(project, e.home, e.version, e.listing));
// A run list is bounded: killed at this, which fails it.
const LIST_MS = 120000;

// DH-1500: an unselected home is answered from the listing saved at its last live read while its marks (the mtimes of each
// workspace's run, worktree and log folders, and its database's) are unchanged and every saved run is finished. Reading an
// old engine's home costs seconds and starts its background server, so an idle one is read once, not on every list.
const FINISHED = new Set(['completed', 'failed', 'cancelled']);
const SAVED_LISTINGS = 'engine-listings.json';
// DH-2584: the whole lists of the older homes with the folders their projects are registered under (readWhole). Its name
// starts like the file above, so the ignore line of that file covers it.
const SAVED_WHOLE = `${SAVED_LISTINGS}.whole`;
// DH-2794: Archon writes every change of a run, a resume included, into the home's database or first into the log beside
// it, and a read changes neither: their sizes and times are marks. An empty log is none, since a reader can create one.
// null: no saved list may answer. Windows shows a file's right time only once its writer has closed it, so there a log
// that holds something proves nothing.
const DATABASE = 'archon.db';
function databaseMarks(home, platform) {
  try {
    // SQLite keeps the log beside the file a link leads to.
    const db = fs.realpathSync(path.join(home, DATABASE));
    const log = fs.statSync(`${db}-wal`, { throwIfNoEntry: false });
    const { size, mtimeMs } = fs.statSync(db);
    if (!log?.size) return [[DATABASE, size, mtimeMs]];
    return platform === 'win32' ? null : [[DATABASE, size, mtimeMs], [`${DATABASE}-wal`, log.size, log.mtimeMs]];
  } catch (e) { return e.code === 'ENOENT' ? [] : null; }
}
const hasDatabase = (marks) => marks.some(([name]) => name === DATABASE);
// DH-2896: the databases' marks of every home a run list can come from (`named` are the homes the project's run journal
// names), as one text to compare, or null where they prove nothing: a home without a database holds no run, but when none
// holds one the runs are kept somewhere hb does not look.
export function runListMarks(named = [], platform = process.platform) {
  const homes = new Set([...engineHomes().map((h) => h.home), ...named].map((home) => path.resolve(home)));
  const marks = [...homes].map((home) => [home, databaseMarks(home, platform)]);
  return marks.every(([, m]) => m) && marks.some(([, m]) => hasDatabase(m)) ? JSON.stringify(marks) : null;
}
const sameMarks = (saved, marks) => marks !== null && JSON.stringify(saved) === JSON.stringify(marks);
export function runMarks(home, platform = process.platform) {
  const marks = databaseMarks(home, platform);
  if (!marks) return null;
  const names = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
  const workspaces = path.join(home, 'workspaces');
  for (const owner of names(workspaces)) {
    for (const repo of names(path.join(workspaces, owner))) {
      for (const leaf of ['artifacts/runs', 'worktrees', 'logs']) {
        const dir = path.join(workspaces, owner, repo, leaf);
        try { marks.push([dir, fs.statSync(dir).mtimeMs]); } catch { /* not created */ }
      }
    }
  }
  return marks;
}
// DH-1522: one entry per home, `{ marks, limit, listing }`, holding the listing read with the largest limit; it answers
// a smaller or equal limit by its newest runs, and a larger one only when it is whole. An entry without a numeric
// limit is the old per-limit format: never used, dropped at the next save.
const readSavedListings = (file) => readJson(file, {});
// DH-1579: a saved file is written only where git ignores it (an older release's ignore file may not), so a save never
// dirties the checkout: null there. An unreadable file or one that holds no object is replaced.
function openSaved(project, name) {
  const file = statePath(project, name);
  if (!git(project, 'check-ignore', '-q', '--', file).ok) return null;
  let all = {};
  try { all = readJson(file, {}); } catch { /* unreadable: replaced */ }
  return { file, all: all && typeof all === 'object' && !Array.isArray(all) ? all : {} };
}
const isWhole = (listing) => !(Number.isInteger(listing.total) && listing.total > listing.runs.length);
// The saved listing that answers this entry now, or null: the selected home, a moved mark, an unfinished saved run, a
// short listing read with a smaller limit, or no or an unreadable saved listing reads live. `all` is the parsed file.
function savedListing(all, entry, limit, marks) {
  if (entry.selected) return null;
  const saved = all?.[entry.home];
  const runs = saved?.listing?.runs;
  // DH-1591: a saved fallback (an earlier release's, or one whose --all proof failed) is read live and proven again. One
  // whose --all answer named runs (provenEmpty) is settled: that home is not empty. engineListings decides whether it may answer.
  if (saved?.listing?.scopeFallback === true && saved.listing.others !== true) return null;
  if (!Number.isInteger(saved?.limit) || !Array.isArray(runs) || !sameMarks(saved.marks, marks)) return null;
  if (saved.limit < limit && !isWhole(saved.listing)) return null;
  return runs.every((r) => FINISHED.has(r?.status)) ? { ...saved.listing, runs: runs.slice(0, limit) } : null;
}
// Saves an unselected home's live answer with the marks read before that read, so a run that starts during the read moves
// a mark past the saved one. A lost race between two writers only costs a later live read. An entry with the same marks
// read with a larger limit, whose runs are all finished, is kept: it still answers this limit.
function saveListing(project, entry, limit, marks, listing) {
  if (entry.selected || !marks || !Array.isArray(listing?.runs)) return;
  try {
    const saved = openSaved(project, SAVED_LISTINGS);
    if (!saved) return;
    const kept = Object.fromEntries(Object.entries(saved.all).filter(([, v]) => Number.isInteger(v?.limit)));
    const prior = kept[entry.home];
    if (prior && prior.limit > limit && savedListing(kept, entry, limit, marks)) return;
    kept[entry.home] = { marks, limit, listing };
    // DH-2812: the file holds the rows of every home, tens of megabytes on a long-lived project, so the same answer is not written again.
    if (JSON.stringify(prior) !== JSON.stringify(kept[entry.home])) writeJsonAtomic(saved.file, kept);
  } catch { /* a state folder that cannot be written only loses the saving */ }
}
// DH-1524: drops the saved listing of the selected home, the one a resume works in. A resumed run appends to files that
// already exist, so the marks of a home without a database file may not move, and its old saved entry would answer once
// the home is unselected again. A missing, unreadable or non-object file, or one without the entry, is left as it is.
export function forgetSavedListing(project) {
  for (const name of [SAVED_LISTINGS, SAVED_WHOLE]) {
    try {
      const file = statePath(project, name);
      const all = readSavedListings(file);
      const home = listingEntries(project)[0].home;
      if (!all || typeof all !== 'object' || Array.isArray(all) || !Object.hasOwn(all, home)) continue;
      delete all[home];
      writeJsonAtomic(file, all);
    } catch { /* a missing or unreadable saved file changes nothing */ }
  }
}
// Each entry with its marks and, when one answers, its saved listing. `fresh` reads every home live. The saved file is
// parsed once per call, and only when an unselected home may be answered from it.
function withSaved(project, entries, limit, fresh, readSaved = readSavedListings) {
  let all = null;
  if (!fresh && entries.some((e) => !e.selected)) {
    try { all = readSaved(statePath(project, SAVED_LISTINGS)); } catch { /* unreadable: every home reads live */ }
  }
  return entries.map((entry) => {
    const marks = entry.selected ? null : runMarks(entry.home);
    return { entry, marks, saved: fresh || entry.selected ? null : savedListing(all, entry, limit, marks) };
  });
}

// Every known engine home's run list, each with the binary that can read it. An uncreated home, or a home this project
// never used, is skipped and adds no rows; the selected engine's home is always asked, even before its first run, and an
// idle unselected home is answered from its saved listing unless `fresh`. `list` (tests) answers for one home.
// `selectedListing`, when given, is the selected home's list a caller has just read with the same arguments.
// `readSaved` (tests) parses the saved listings file. `save: false` writes no saved listing (an observe-only reader).
export function engineListings(project, { limit = 1000, timeout = LIST_MS, release, list, fresh = false, selectedListing, readSaved, save = true } = {}) {
  if (list) return [{ ...listingEntries(project, release)[0], listing: list() }];
  return usedListings(project, withSaved(project, listingEntries(project, release), limit, fresh, readSaved).map(({ entry, marks, saved }) => {
    // A saved fallback spares asking a home this project never used, whose rows are dropped here anyway. One it did use is
    // read live unless its database is among the marks: without it a run resumed there from another checkout moves none.
    if (saved && !(saved.others && !hasDatabase(marks) && engineUsed(project, entry.home, entry.version, saved))) return { ...entry, listing: saved };
    const listing = provenEmpty(project, entry, (entry.selected && selectedListing) || archonTry(entry.bin, project, listArgs(limit), timeout, listEnv(entry)), limit, timeout);
    if (save) saveListing(project, entry, limit, marks, listing);
    return { ...entry, listing };
  }));
}

// DH-1539: every known home's runs that can hold an activation, read live by status, in engineListings' shape. Archon
// counts pending, running and paused besides the finished statuses (it has no queued); the running answer's `counts`
// says which other status needs a call, so a large idle home answers in one short call. `total` is the sum of the three
// counts, so a short answer stays short. An answer without counts is from an Archon that does not filter: the home is
// read whole. A failed call leaves the listing null. Nothing is saved: a holding-only list is not the home's listing.
// An unselected home that answers with no such run adds nothing, so it is left out before usedListings, which asks git,
// reads the run log and hashes the files of a release on that engine.
const HOLDING_STATUSES = ['running', 'pending', 'paused'];
const holdsNone = (e) => !e.selected && e.listing?.runs?.length === 0 && e.listing.total === 0;
export function holdingListings(project, { timeout = LIST_MS, limit = 100000 } = {}) {
  return usedListings(project, listingEntries(project).map((entry) => {
    const read = (args) => archonTry(entry.bin, project, args, timeout, listEnv(entry));
    const byStatus = (status) => read(['workflow', 'runs', '--status', status, '--limit', String(limit), '--json']);
    const first = byStatus('running');
    const counts = first?.counts;
    if (!Array.isArray(first?.runs)) return { ...entry, listing: null };
    if (!HOLDING_STATUSES.every((s) => Number.isInteger(counts?.[s]))) return { ...entry, listing: read(listArgs(limit)) };
    let runs = first.runs;
    for (const status of HOLDING_STATUSES.slice(1)) {
      if (counts[status] === 0) continue;
      const more = byStatus(status);
      if (!Array.isArray(more?.runs)) return { ...entry, listing: null };
      runs = runs.concat(more.runs);
    }
    return { ...entry, listing: { runs, total: HOLDING_STATUSES.reduce((n, s) => n + counts[s], 0), scopeFallback: first.scopeFallback } };
  }).filter((e) => !holdsNone(e)));
}

// DH-1591: an unselected home whose list falls back to another scope has no record of this project. It counts as empty
// only when Archon's explicit all-projects query answers whole, with no rows and no fallback of its own; any other
// answer, a failure included, leaves the fallback listing, which keeps the merged list refusing. `others` marks one whose
// query named runs, so the saved listing may answer while nothing in that home changes.
function provenEmpty(project, entry, listing, limit, timeout) {
  if (entry.selected || listing?.scopeFallback !== true) return listing;
  const all = archonTry(entry.bin, project, ['workflow', 'runs', '--all', '--limit', String(limit), '--json'], timeout, listEnv(entry));
  if (!Array.isArray(all?.runs) || all.scopeFallback === true) return listing;
  if (all.runs.length > 0) return { ...listing, others: true };
  return all.total === 0 ? { runs: [], total: 0 } : listing;
}

// The listings of the homes as one, each row tagged with `_home`. null when a required home could not be read or a list
// was short, so a caller that needs the whole inventory does not act on part of it.
export function mergeListings(listings) {
  let total = 0;
  const runs = [];
  for (const entry of listings) {
    const listing = entry.listing;
    // An older home hb could not decide about: its reason goes with the list, and so do the runs known up to there, whose
    // total stays short of them, for a view that shows part of a list.
    if (entry.refused) return { ...(entry.known && { runs: runs.concat(entry.known.map((r) => ({ ...r, _home: entry.home }))) }), total, scopeFallback: true, refused: entry.refused };
    if (!Array.isArray(listing?.runs)) return null;
    if (listing.scopeFallback) return { runs: runs.concat(listing.runs.map((r) => ({ ...r, _home: entry.home }))), total, scopeFallback: true };
    // A listing that answers without a total is the whole list it returned; a total that is smaller than its rows is short.
    const seen = Number.isInteger(listing.total) ? listing.total : listing.runs.length;
    if (seen < listing.runs.length) return null;
    total += seen;
    runs.push(...listing.runs.map((r) => ({ ...r, _home: entry.home })));
  }
  return { runs, total };
}

// --- this project's runs in the older homes (DH-2584) ---

const LIST_CAP = 100000;
// A list read with a larger limit until it is whole: { listing }, or { problem } for a failed or short read. `listing`
// is the answer already read with `limit`. Without a total only an answer shorter than its limit is whole: a full one may
// have been cut off.
function untilWhole(listing, limit, read) {
  for (;;) {
    if (!Array.isArray(listing?.runs)) return { problem: 'could not list its runs' };
    const count = listing.runs.length;
    const total = Number.isInteger(listing.total) ? listing.total : null;
    if (total === null ? count < limit : total === count) return { listing };
    if (count < limit || limit >= LIST_CAP) return { problem: `listed ${count} of ${total ?? 'an unknown number of'} runs` };
    limit = Math.min(limit * 10, LIST_CAP);
    listing = read(limit);
  }
}

// Everything an older home holds that placing its runs needs: { runs, scoped, projects } as ownRuns takes them, or
// { problem, runs } with the runs seen so far. `first` is the home's answer for this project alone, read with `limit`.
// The registrations are asked for only when there are runs.
function readWhole(project, entry, first, limit, timeout) {
  const read = (args) => archonTry(entry.bin, project, args, timeout, listEnv(entry));
  const recognised = first?.scopeFallback !== true;
  const own = recognised ? untilWhole(first, limit, (n) => read(listArgs(n))) : { listing: { runs: [] } };
  if (own.problem) return { ...own, runs: first?.runs };
  const allArgs = (n) => ['workflow', 'runs', '--all', '--limit', String(n), '--json'];
  const size = Math.max(limit, 1000);
  const all = untilWhole(read(allArgs(size)), size, (n) => read(allArgs(n)));
  if (all.problem || all.listing.scopeFallback) return { problem: all.problem ?? 'could not list the runs of all its projects', runs: first.runs };
  const runs = [...new Map([...all.listing.runs, ...own.listing.runs].map((r) => [r.id, listedRow(r)])).values()];
  const scoped = recognised ? own.listing.runs.map((r) => r.id) : null;
  if (!runs.length) return { runs, scoped, projects: [] };
  const projects = read(['project', 'list', '--json'])?.projects;
  if (!Array.isArray(projects)) return { problem: 'could not list its projects', runs };
  return { runs, scoped, projects: projects.map((p) => ({ id: p.id, folder: p.default_cwd ?? p.path })) };
}

// The homes a merged list reads, each older one with its marks and, by the rules of a saved listing (withSaved), what
// readWhole last read there. Folders are saved, never where they lead: that is looked up at every read.
function withSavedWhole(project, named, release) {
  let all = null;
  try { all = readSavedListings(statePath(project, SAVED_WHOLE)); } catch { /* unreadable: every home reads live */ }
  return listingEntries(project, release, named).map((entry) => {
    if (entry.selected) return { entry };
    const marks = runMarks(entry.home);
    const saved = all?.[entry.home];
    const answers = Array.isArray(saved?.runs) && Array.isArray(saved.projects) && sameMarks(saved.marks, marks)
      && saved.runs.every((r) => FINISHED.has(r?.status));
    return { entry, marks, saved: answers ? saved : null };
  });
}

// An older home as a merged list counts it: its listing holds our runs alone, or `refused` says which home hb could not
// decide about, why and what to do. null for a home this project never used. A registration of this project is proof of
// use beside those of engineUsed. The engine in use comes here too for a caller that asks for it (mergedEntry); its home
// counts whether or not this project used it, and a first run there names the project's own runs.
function ownEntry(project, entry, whole, limit) {
  const refuse = (why, known) => ({ ...entry, listing: null, refused: `${entry.selected ? '' : 'older '}Archon home ${entry.home} ${why}`, known });
  const used = () => entry.selected || entry.named || engineUsed(project, entry.home, entry.version, { runs: whole.runs });
  if (whole.problem) return used() ? refuse(`${whole.problem}; try again`) : null;
  const { runs, registered, unplaced } = ownRuns({ ...whole, own: repositoryOf(path.resolve(project)), recorded: recordedRuns(project) });
  if (!registered && !runs.length && !used()) return null;
  if (!unplaced) return { ...entry, listing: { runs: runs.slice(0, limit), total: runs.length } };
  const stuck = `holds the unfinished run ${unplaced.id} (${unplaced.status}), and no project registered there tells whose it is: `;
  if (entry.selected) {
    return refuse(`${stuck}have a person check that run first; when it is not this project's, a first run here helps, `
      + 'and the self-test uses no AI model: hb run hornbook-selftest --as <you>', [...runs, unplaced]);
  }
  return refuse(`${stuck}have a person check it and, if nobody needs it, look in its worktree for uncommitted files and files Git ignores first, because hb looked into no folder; then end it with: ${releaseCommand(entry.bin, unplaced.id, listEnv(entry))} (${ABANDON_EFFECT})`, [...runs, unplaced]);
}

// The one entry of a merged list: the selected home's answer as it came, an older home's by ownEntry, saving what was
// read. `placeSelected` places the selected home's runs too while its engine does not know the project (DH-2750); its
// list is read live every time.
function mergedEntry(project, { entry, marks, saved }, answer, limit, timeout, save, placeSelected = false) {
  if (entry.selected && !(placeSelected && answer?.scopeFallback === true)) return { ...entry, listing: answer };
  const whole = saved ?? readWhole(project, entry, answer, limit, timeout);
  if (save && marks && !saved && !whole.problem) {
    try {
      const opened = openSaved(project, SAVED_WHOLE);
      if (opened) writeJsonAtomic(opened.file, { ...opened.all, [entry.home]: { marks, ...whole } });
    } catch { /* a state folder that cannot be written only loses the saving */ }
  }
  return ownEntry(project, entry, whole, limit);
}

// Every home's listing for a merged list: engineListings' shape, with the older homes' runs placed by their registration.
export function mergedListings(project, { limit = 1000, timeout = LIST_MS, save = true, placeSelected } = {}) {
  return withSavedWhole(project).map((home) => mergedEntry(project, home,
    home.saved ? null : archonTry(home.entry.bin, project, listArgs(limit), timeout, listEnv(home.entry)), limit, timeout, save, placeSelected)).filter(Boolean);
}

// Both known homes' complete run list as one (mergeListings).
export function allRunsListing(project, { limit = 1000, save, placeSelected } = {}) {
  return mergeListings(mergedListings(project, { limit, save, placeSelected }));
}

// allRunsListing, read by children that start now, so the read goes on beside other work (DH-1386). Each home's list
// runs in its own hb child (src/runs-list-child.mjs) that writes its answer to a file, so nothing waits on a pipe while
// this process is blocked in a synchronous call. `wait()` awaits the children; `take()` waits for their files without
// the event loop, for a synchronous caller. Both then apply the checks allRunsListing applies, and answer or throw as it
// does; a failure to start is thrown by both.
export function startRunsListing(project, { limit = 1000, timeout = LIST_MS, homes = [], separate = false } = {}) {
  let entries, dir, children;
  try {
    entries = withSavedWhole(project, homes);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-runs-'));
    // A home answered from its saved listing starts no child.
    children = entries.map(({ entry, saved }, i) => {
      if (saved) return null;
      const out = path.join(dir, `${i}.json`);
      const env = listEnv(entry);
      const child = spawn(process.execPath, [path.join(builderRoot, 'src/runs-list-child.mjs'), JSON.stringify([entry.bin, listArgs(limit), timeout, out])], { cwd: project, env, ...startEnv(env), stdio: 'ignore', windowsHide: true });
      return { out, closed: new Promise((resolve) => { child.on('close', resolve); child.on('error', resolve); }) };
    });
  } catch (error) {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    const fail = () => { throw error; };
    return { take: fail, wait: async () => fail() };
  }
  let result = null;
  const finish = () => {
    if (!result) {
      try {
        // The child's answer read as archonTry reads one; a child that wrote none gives no answer.
        const answer = (file) => { try { const r = JSON.parse(fs.readFileSync(file, 'utf8')); return tryAnswer(r, listArgs(limit)); } catch { return null; } };
        const listings = entries.map((home, i) => mergedEntry(project, home, home.saved ? null : answer(children[i].out), limit, timeout, true)).filter(Boolean);
        result = { value: separate ? listings : mergeListings(listings) };
      } catch (error) { result = { error }; }
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (result.error) throw result.error;
    return result.value;
  };
  return {
    async wait() { await Promise.all(children.filter(Boolean).map((c) => c.closed)); return finish(); },
    take() {
      if (result) return finish();
      // shortcut: a child that dies without writing is waited for until the bound; a crash of node itself is that rare.
      const end = Date.now() + timeout + 15000;
      const pause = new Int32Array(new SharedArrayBuffer(4));
      for (const { out } of children.filter(Boolean)) while (!exists(out) && Date.now() < end) Atomics.wait(pause, 0, 0, 20);
      return finish();
    },
  };
}

// The same for a caller that hands an Archon-style argv (`workflow runs --limit <n>`).
export function allRunsJson(project, args = [], { placeSelected } = {}) {
  const at = args.indexOf('--limit');
  return allRunsListing(project, { limit: at >= 0 ? Number(args[at + 1]) : 1000, placeSelected });
}

// A reader for a caller that passes through to Archon, like hb deliver's injected `runs`: a run list covers both known
// homes, before this project's first run too, one run's detail comes from the home that owns it, and every other call
// keeps the ordinary archonJson behavior.
export function runsReader(project, args = [], timeout) {
  if (args[0] === 'workflow' && args[1] === 'runs') return allRunsJson(project, args, { placeSelected: true });
  if (args[0] === 'workflow' && args[1] === 'get' && typeof args[2] === 'string') return withRunHome(project, args[2], () => archonJson(project, args, timeout));
  return archonJson(project, args, timeout);
}

// Runs fn under the home that owns this run, or unbound when no home has it (the selected route then answers, as before).
export function withRunHome(project, runId, fn) {
  const found = runHomeFor(project, runId);
  return found ? withArchonHome(found, fn) : fn();
}

// One run's detail, read through the home that owns it. Without a known home the selected route answers.
export function runDetailAt(project, runId, home) {
  if (!home) return archonJson(project, ['workflow', 'get', runId, '--verbose']);
  const version = engineHomes().find((h) => h.home === home)?.version;
  return withArchonHome({ home, bin: engineBinFor(project, version) }, () => archonJson(project, ['workflow', 'get', runId, '--verbose']));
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
function tryAnswer(r, args) {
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
function stopMessage({ signal, id, status, reason }, bin, log) {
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

// A hornbook-task run's start commit is the baseline its provenance.json names, and it must be the checkout baseline
// Archon recorded for the run: the agent cannot change Archon's record, and the commit checks count from the start commit.
// Both values are read as strings, and an empty one counts as absent.
export function startProblems(provenance, checkoutBaseline) {
  const recorded = typeof checkoutBaseline?.commit === 'string' && checkoutBaseline.commit ? checkoutBaseline.commit : null;
  if (!recorded) return ['Archon recorded no checkout baseline for this run, so its start commit is not verified'];
  const named = typeof provenance?.baseline === 'string' && provenance.baseline ? provenance.baseline : null;
  if (named === recorded) return [];
  return [`provenance.json names start commit ${named ? named.slice(0, 7) : 'none'}, but Archon recorded ${recorded.slice(0, 7)}; the run's start commit is not verified`];
}

// A run's verdict from its recorded evidence; hb replay (src/replay.mjs) derives it again with the same rule.
export function recordedVerdict({ stopped, start, status, problems, repaired }) {
  return stopped || start.length ? 'blocked' : status === 'paused' ? 'paused' : problems.length || (status !== 'completed' && !repaired) ? 'blocked' : 'passed';
}

// The event log and a host-side hash check decide the verdict, not the agent-writable worktree.
// What Archon bound and how each node's session started, for hb doctor's evidence; the release's session map gives the source.
// The session ids are the ones the agent CLI reported, kept with the provider and requested model so a later run of the
// same task can find a session it may continue (never across a change of model).
export function stepRecords(nodes, sessions = {}) {
  return Object.fromEntries(nodes.filter((n) => n.execution?.binding).map((n) => [n.nodeId, {
    provider: n.execution.binding.provider ?? null,
    model: n.execution.binding.model?.requested ?? null,
    state: n.state,
    sessionIds: n.sessionIds ?? [],
    origin: n.execution.binding.sessionOrigin ?? 'unrecorded',
    resumeFrom: sessions[n.nodeId]?.resume ?? null,
  }]));
}

// The folder a run's artifacts live in: beside the log's parent folder, under artifacts/runs/<id>.
export function runArtifacts(detail, runId) {
  const logs = path.dirname(detail.transcript_path ?? '');
  return path.join(path.dirname(logs), 'artifacts', 'runs', runId);
}

// The artifacts folder only from an absolute transcript_path: without one there is no base, and runArtifacts would
// fall back to a path relative to hb's working directory.
export function runArtifactsOf(detail, runId) {
  return typeof detail?.transcript_path === 'string' && path.isAbsolute(detail.transcript_path) ? runArtifacts(detail, runId) : null;
}

// The same folder for a row of Archon's run list, which names no transcript_path but its workspace, `output_root`.
export function listedArtifactsOf(run) {
  return runArtifactsOf(run, run.id) ?? (typeof run.output_root === 'string' && path.isAbsolute(run.output_root) ? path.join(run.output_root, 'artifacts', 'runs', run.id) : null);
}

// The wait node a hornbook-task run pauses at for a coordinator decision, and the exact items its stop check left. Both
// hb's answer route and its surfaces read the same two facts, so they cannot disagree about which pause this is.
export const DECISION_WAIT_NODE = 'implement-decision-wait';
export const decisionWaitOf = (detail) => {
  const wait = detail?.metadata?.wait;
  return wait && wait.kind === 'attention' && wait.nodeId === DECISION_WAIT_NODE && wait.form === 'message' ? wait : null;
};
// Whether the run waits now for a provider usage limit to reset; its recorded quota stops also name pauses that are over.
export const pausedOnQuota = (detail) => detail?.status === 'paused' && detail.metadata?.wait?.kind === 'quota';
export function decisionItems(artifacts) {
  try {
    const stop = readJson(path.join(artifacts, 'implement-stop.json'));
    return Array.isArray(stop?.coordinatorItems) ? stop.coordinatorItems.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch { return []; }
}

// The completed gate output binds the manifest; its hashes bind every retained log.
export function groomBaselineEvidence(nodes, artifacts, state = 'completed') {
  try {
    const node = nodes.find((n) => n.nodeId === 'baseline-check');
    const file = path.join(artifacts, 'groom-baseline/results.json');
    const hash = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    const digest = hash(file), result = readJson(file);
    if (node?.state !== state || node.outputPreview?.split(/\r?\n/)[0] !== `baseline evidence ${digest}` || result.contract?.project !== fs.realpathSync(path.dirname(artifacts)) || !Array.isArray(result.checks)) return null;
    if (result.checks.some((x) => !/^[a-f0-9]{16}\.log$/.test(x.log) || hash(path.join(path.dirname(file), x.log)) !== x.sha256)) return null;
    if (result.setup && hash(path.join(path.dirname(file), 'setup.log')) !== result.setup.sha256) return null;
    if (result.checkSetup && hash(path.join(path.dirname(file), 'check-setup.log')) !== result.checkSetup.sha256) return null;
    return { digest, source: result.reusedSource ?? 'fresh', run: result.reusedFrom ?? null, failures: result.checks.filter((x) => x.exitCode !== 0).map((x) => ({ name: x.name, baseline: result.contract.baseline, log: path.join(path.dirname(file), x.log) })) };
  } catch { return null; }
}

// The gate's record of checks that could not start for a cause outside the change (DH-689), as one problem line; null
// when the run has none.
export function checksBlockedProblem(artifacts) {
  let stop = null;
  try { stop = readJson(path.join(artifacts, 'checks-blocked.json'), null); } catch { /* unreadable record */ }
  if (!stop || typeof stop.cause !== 'string' || !stop.cause.trim()) return null;
  const line = (s, limit) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, limit);
  return `checks cannot start at ${line(stop.step ?? 'the checks step', 40)} (check ${line(stop.check, 100)}): ${line(stop.cause, 300)}`;
}

// DH-1580: a task run whose review cycle hit its limit after a committed last fix with passing post-fix checks stopped
// for want of an approving review, not for its checks: one line names the unreviewed head and its recheck; else null.
export function reviewLimitProblem(workflow, nodes, artifacts, task) {
  if (currentWorkflow(workflow) !== 'hornbook-task') return null;
  const state = (id) => nodes.find((n) => n.nodeId === id)?.state;
  if (state('review-cycle') !== 'failed' || state('final-gate') !== 'failed') return null;
  const round = Math.max(0, ...readDir(path.join(artifacts, 'reviews')).map((f) => /^\d{2,}\.json$/.test(f) ? Number(f.slice(0, -5)) : 0));
  if (!round || state(`fix-check-r${round}`) !== 'completed') return null;
  if (nodes.some((n) => n.state === 'failed' && /^(?:review|review-head|save-review|fix|fix-check)-r[1-9]\d*$/.test(n.nodeId) && Number(n.nodeId.match(/\d+$/)[0]) > round)) return null;
  const page = String(round).padStart(2, '0');
  const reviewFile = path.join(artifacts, 'reviews', `${page}.json`), fixFile = path.join(artifacts, 'fixes', `${page}.json`);
  let review, fix, entries;
  try {
    review = readJson(reviewFile); fix = readJson(fixFile);
    entries = readJson(path.join(artifacts, 'post-fix', String(round), 'checks.json'));
  } catch { return null; }
  if (review?.verdict !== 'changes' || typeof fix?.head !== 'string' || !/^[0-9a-f]{7,64}$/.test(fix.head)) return null;
  if (!Array.isArray(entries) || !entries.length || entries.some((r) => r?.exitCode !== 0 || typeof r.name !== 'string' || typeof r.log !== 'string')) return null;
  const id = typeof task === 'string' && /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(task) ? task : '<task id>';
  return `review rounds exhausted after round ${round}: no approving review covers head ${fix.head}; last findings ${reviewFile}, last fix ${fixFile}; recheck that exact head: hb run hornbook-recheck --task ${id} --subject code --head ${fix.head} --as <reviewer>`;
}

// Check output is captured by the gate, while its original environment is available. Never reopen raw logs here.
export function failedCheckDetails(workflow, nodes, artifacts) {
  workflow = currentWorkflow(workflow);
  if (!['hornbook-selftest', 'hornbook-task'].includes(workflow)) return [];
  const byId = Object.fromEntries(nodes.map((n) => [n.nodeId, n]));
  const failed = (id) => byId[id]?.state === 'failed';
  let source;
  try { source = readJson(path.join(artifacts, 'failure-source.json')); } catch { /* older or unreadable artifacts */ }
  const step = source?.step;
  const root = source?.file === 'checks.json' && ((workflow === 'hornbook-selftest' && step === 'required-check' && failed('required-check')) ||
    (workflow === 'hornbook-task' && ['verify', 'final-gate'].includes(step) && failed(step)));
  const post = workflow === 'hornbook-task' && step === 'post-fix' && failed('final-gate') &&
    typeof source?.file === 'string' && /^post-fix\/[1-9]\d*\/checks\.json$/.test(source.file) &&
    byId[`fix-check-r${source.file.split('/')[1]}`]?.state === 'completed' &&
    !nodes.some((n) => /^fix-check-r[1-9]\d*$/.test(n.nodeId) && Number(n.nodeId.slice(11)) > Number(source.file.split('/')[1]) && n.state === 'completed');
  if (!root && !post) {
    const gate = workflow === 'hornbook-selftest' ? ['required-check'] : ['verify', 'final-gate'];
    if (reviewLimitProblem(workflow, nodes, artifacts, null)) return [];
    if (gate.some((id) => failed(id) && /^checks key /m.test(String(byId[id]?.outputPreview ?? '')))) return ['failed check evidence unavailable'];
    if (workflow === 'hornbook-task' && failed('review-cycle') && failed('final-gate')) {
      const fixes = nodes.filter((n) => /^fix-check-r[1-9]\d*$/.test(n.nodeId)).sort((a, b) => Number(b.nodeId.slice(11)) - Number(a.nodeId.slice(11)));
      const last = fixes[0], round = Number(last?.nodeId.slice(11));
      const laterFailure = nodes.some((n) => n.state === 'failed' && /^(?:review|review-head|save-review|fix)-r[1-9]\d*$/.test(n.nodeId) && Number(n.nodeId.match(/\d+$/)[0]) > round);
      // A completed fix-check without a post-fix folder is a fix whose checks wait for the next review: no evidence to explain.
      const deferred = last?.state === 'completed' && !exists(path.join(artifacts, 'post-fix', String(round)));
      if ((last?.state === 'completed' || (last?.state === 'failed' && /^checks key /m.test(String(last.outputPreview ?? '')))) && !laterFailure && !deferred) {
        let entries;
        try { entries = readJson(path.join(artifacts, 'post-fix', String(round), 'checks.json')); } catch { /* unavailable */ }
        if (!Array.isArray(entries) || !entries.length || entries.some((r) => !r || typeof r.name !== 'string' || typeof r.log !== 'string' || !(r.exitCode === null || Number.isInteger(r.exitCode))) || entries.some((r) => r.exitCode !== 0)) return ['post-fix check evidence unavailable'];
      }
    }
    return [];
  }
  let entries;
  try { entries = readJson(path.join(artifacts, source.file)); } catch { return ['failed check evidence unavailable']; }
  if (!Array.isArray(entries) || !entries.length || entries.some((r) => !r || typeof r.name !== 'string' || typeof r.log !== 'string' ||
    !(r.exitCode === null || Number.isInteger(r.exitCode)))) return ['failed check evidence unavailable'];
  const failures = entries.filter((r) => r.exitCode !== 0);
  if (!failures.length) return ['failed check evidence unavailable'];
  const line = (s, limit) => s.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, limit);
  return failures.map((r) => `check ${line(r.name, 100)} failed (log: ${line(r.log, 500)}): ${
    Number.isFinite(r.quiet?.seconds) ? line(stoodStillSeen({ seconds: r.quiet.seconds, picture: typeof r.quiet.picture === 'string' && r.quiet.picture }), 600) :
    typeof r.failureDetail === 'string' && /^failing test: [^\r\n]{1,160}$/.test(r.failureDetail)
      ? line(r.failureDetail, 174) : r.exitCode === null ? 'no exit status; output unavailable' : `exit code ${r.exitCode}; output unavailable`}`);
}

// DH-1167: each timed node of a settlement snapshot, failed ones included, under its exact node ID and, where Archon names
// one, its attempt ID; a node without an attempt ID is told apart by its start time. Entries the earlier snapshot held and
// this one lacks are kept, because a settlement replaces run-record.json.
export function stepTimings(nodes, prior) {
  const kept = new Map();
  const add = (n) => {
    const key = `${n.node}\0${n.attempt ?? n.startedAt ?? ''}`;
    kept.set(key, n);
  };
  for (const n of Array.isArray(prior) ? prior : []) {
    if (typeof n?.node === 'string' && Number.isFinite(n.durationMs) && n.durationMs >= 0) add({ node: n.node, attempt: n.attempt ?? null, state: n.state ?? null, durationMs: n.durationMs, startedAt: n.startedAt ?? null });
  }
  for (const n of nodes) {
    if (typeof n?.nodeId !== 'string' || !Number.isFinite(n.durationMs) || n.durationMs < 0) continue;
    const attempt = n.execution?.attempt?.id;
    add({ node: n.nodeId, attempt: typeof attempt === 'string' && attempt ? attempt : null, state: n.state ?? null, durationMs: n.durationMs, startedAt: n.startedAt ?? null });
  }
  return [...kept.values()];
}

// DH-732: a run recorded as passed on this working path was verified while its worktree existed; hb gives the worktree back
// afterwards (retire), so a later look at it must not read the missing folder as a problem.
function passedBefore(artifacts, wt) {
  const before = readJson(path.join(artifacts, 'run-record.json'), null);
  return before?.verdict === 'passed' && typeof wt === 'string' && before.workingPath === wt;
}

// Only a completed groom's own trusted final gate can attest a missing checkout. The proof is tied to the
// pinned release, run, baseline ledger, provenance bytes and Git tree; old or incomplete runs remain blocked.
function groomSurfaceProof(project, runId, detail, artifacts, provenance, started) {
  try {
    const dir = releasePath(project, started.id);
    const workflow = detail.workflow_name;
    const file = workflowFile(dir, 'hornbook-groom');
    if (detail.id !== runId || workflow !== path.basename(file, '.yaml') || detail.status !== 'completed' ||
        provenance?.run !== runId || provenance.workflow !== workflow || provenance.release !== started.id ||
        !/^[0-9a-f]{40}$/.test(provenance.baseline ?? '') || provenance.baseline !== detail.checkout_baseline?.commit) return false;
    const yaml = fs.readFileSync(file);
    const parsed = parseNodes(yaml.toString('utf8'));
    const gate = parsed.nodes.find((n) => n.id === 'final-gate' && n.indent === 2);
    const commands = parsed.lines.filter((line, i) => parsed.owner[i] === gate && line.trim() && !line.trim().startsWith('#'));
    const layout = workflowLayout(dir);
    const trusted = layout === WORKFLOW_LAYOUT ? [GROOM_SURFACE_PROOF_COMMAND] : GROOM_SURFACE_PROOF_LEGACY_COMMANDS;
    if (!gate || !trusted.includes(commands.at(-1)?.trim())) return false;
    if (!trustedWorkflowSource(detail, runId, yaml, started.release?.tools?.archon?.version, layout)) return false;
    const nodes = (detail.nodes ?? []).filter((n) => n.nodeId === 'final-gate');
    if (nodes.length !== 1 || nodes[0].state !== 'completed') return false;
    const line = String(nodes[0].outputPreview ?? '').split(/\r?\n/)[0];
    const match = /^groom surface proof ([0-9a-f]{64})$/.exec(line);
    if (!match) return false;
    const proofFile = path.join(artifacts, 'groom-surface-proof.json');
    if (!fs.lstatSync(proofFile).isFile()) return false;
    const bytes = fs.readFileSync(proofFile);
    if (createHash('sha256').update(bytes).digest('hex') !== match[1]) return false;
    const proof = JSON.parse(bytes);
    const tree = git(project, 'rev-parse', `${provenance.baseline}^{tree}`);
    const baselineLedger = committedState(project, provenance.baseline, 'ledger.json');
    const execution = nodes[0].execution, sample = execution?.invocation?.checkoutStart;
    if (execution?.runId !== runId || execution.path !== 'final-gate' || sample?.kind !== 'git' ||
        sample.commit !== provenance.baseline || !tree.ok || sample.tree !== tree.stdout.trim() ||
        sample.worktree?.status !== 'clean' || !baselineLedger.ok) return false;
    const provenanceBytes = fs.readFileSync(path.join(artifacts, 'provenance.json'));
    return Object.keys(proof).sort().join(',') === 'baseline,head,ledgerSha256,provenanceSha256,release,run,schema,tree,workflow' &&
      proof.schema === 1 && proof.run === runId && proof.workflow === workflow &&
      proof.release === started.id && proof.baseline === provenance.baseline && proof.head === provenance.baseline &&
      tree.ok && proof.tree === tree.stdout.trim() &&
      proof.ledgerSha256 === createHash('sha256').update(JSON.stringify(JSON.parse(baselineLedger.stdout))).digest('hex') &&
      proof.provenanceSha256 === createHash('sha256').update(provenanceBytes).digest('hex');
  } catch { return false; }
}

// A hornbook-conflict run merges the integration commit (`theirs` in the conflict.json its prepare gate wrote) into the task
// branch, which brings in a newer release's surfaces: a surface file whose worktree content equals theirs's, or that is absent
// in both, came in with the merge and is not the run's change (DH-1385). With no readable theirs nothing counts as merged.
// `also` names more commits matched the same way: a handed-off run's task head (DH-1814).
function mergedSurface(wt, artifacts, also = []) {
  let theirs;
  try { theirs = readJson(path.join(artifacts, 'conflict.json'), null)?.theirs; } catch { /* unreadable: nothing merged */ }
  const commits = [theirs, ...also].filter((c) => typeof c === 'string' && /^[0-9a-f]{40,64}$/.test(c) && git(wt, 'cat-file', '-e', `${c}^{commit}`).ok);
  if (!commits.length) return () => false;
  return (rel) => {
    const blob = exists(path.join(wt, rel)) ? git(wt, 'hash-object', '--', rel) : null;
    return commits.some((c) => {
      const at = git(wt, 'rev-parse', '--verify', '--quiet', `${c}:${rel}`);
      return blob ? at.ok && blob.ok && blob.stdout.trim() === at.stdout.trim() : !at.ok;
    });
  };
}

// A hornbook-conflict run hands off when its gate refused the merge: conflict-handoff.json names a reason, conflict.json's
// head is Archon's start commit and the worktree is still at it (nothing committed). Returns { reason, head } or null (DH-1814).
function conflictHandoff(wt, artifacts, start) {
  let reason, head;
  try {
    reason = readJson(path.join(artifacts, 'conflict-handoff.json'), null)?.reason;
    head = readJson(path.join(artifacts, 'conflict.json'), null)?.head;
  } catch { return null; }
  if (typeof reason !== 'string' || !reason.trim() || typeof head !== 'string' || !/^[0-9a-f]{40,64}$/.test(head) || head !== start) return null;
  const at = git(wt, 'rev-parse', 'HEAD');
  return at.ok && at.stdout.trim() === head ? { reason: reason.trim(), head } : null;
}

export function verifyRun(project, runId, expectedWorkflow, { surfaces = true, actor, recovery, recordStops = false, deferVerdict } = {}) {
  const query = recovery ? (_project, args, timeout) => recovery.read(args, timeout) : archonJson;
  const detail = query(project, ['workflow', 'get', runId, '--verbose'], STATUS_READ_MS);
  const workflow = detail.workflow_name ?? expectedWorkflow;
  const kind = currentWorkflow(workflow);
  const artifacts = runArtifacts(detail, runId);
  const provenance = readJson(path.join(artifacts, 'provenance.json'), null);
  // A record marked unfinished asks for another recording, so its earlier verdict line does not stand for this one.
  const unfinishedBefore = !!readJson(path.join(artifacts, 'run-record.json'), null)?.unfinished;
  if (recovery && (detail.id !== runId || detail.workflow_name !== expectedWorkflow || detail.status !== (recovery.status ?? 'failed') || provenance?.run !== runId || provenance?.baseline !== detail.checkout_baseline?.commit)) throw new Error('historical run evidence changed before recording');
  const started = runRelease(project, provenance, detail.checkout_baseline?.commit ?? null, conflictAnchor(project, runId, detail));
  if (recovery && started.problems.length) throw new Error(`historical release evidence cannot be verified: ${started.problems.join('; ')}`);
  if (recordStops && isOperatorStop(detail) && workflow === expectedWorkflow) {
    recovery?.verify();
    const hold = recordOperatorStop(project, runId, detail, query, started);
    if (hold) return operatorStopResult(project, hold, actor, detail);
  }
  const { release, ledger } = started;
  // The verified roster of the release the run started on (DH-1170). Whether profile proof is required comes from the
  // starting release's runtime capability and this workflow's mapped steps, never from the profile fields being checked,
  // so a run whose proof was removed is still recognised as a profiled launch.
  let roster = null;
  const profileProblems = [];
  if (release?.providerProfiles) {
    try { roster = providerProfileFacts(release, releasePath(project, started.id), { parseNodes }); }
    catch (e) { profileProblems.push(`the starting release's provider profile roster cannot be verified: ${e.message}`); }
  }
  const eligible = Object.keys(release?.archon?.models?.[workflow] ?? {}).length > 0;
  const proofRequired = Boolean(roster) && supportsSelection(roster) && eligible;
  const hostProfile = profileOf(project, runId);
  const provenanceProfile = provenance?.profile && typeof provenance.profile === 'object' ? provenance.profile : null;
  let runProfile = null;
  if (proofRequired) {
    const recorded = provenanceProfile ?? hostProfile;
    if (!recorded) {
      profileProblems.push(`run ${runId} is a fresh ${workflow} run of release ${started.id}, which selects a provider profile at runtime, but neither its provenance nor its host launch evidence records one; the provider profile proof is missing`);
    } else {
      const found = (roster.profiles ?? []).find((p) => p.id === recorded.id);
      if (!found) profileProblems.push(`run ${runId} records provider profile ${JSON.stringify(recorded.id)}, which release ${started.id} does not list`);
      else {
        runProfile = found;
        const variant = found.variants?.[workflow];
        if (typeof variant !== 'string') profileProblems.push(`run ${runId} records provider profile ${found.id}, but release ${started.id} rendered no ${workflow} variant for it`);
        for (const [where, rec] of [['provenance', provenanceProfile], ['host launch', hostProfile]]) {
          if (!rec) profileProblems.push(`run ${runId}'s ${where} evidence records no provider profile, but the other does; the profile proof is incomplete`);
          else if (typeof rec.variant !== 'string' || rec.variant !== variant) profileProblems.push(`run ${runId}'s ${where} evidence records profile ${rec.id} variant ${String(rec.variant).slice(0, 12)}, but release ${started.id} rendered ${String(variant).slice(0, 12)} for ${workflow}`);
        }
      }
    }
  } else if (provenanceProfile || hostProfile) {
    // A recorded profile on a release that does not require one is still checked against its roster where it has one.
    runProfile = (roster?.profiles ?? []).find((p) => p.id === (provenanceProfile ?? hostProfile).id) ?? null;
  }
  const required = runProfile?.gates?.[workflow] ?? release?.gates[workflow] ?? [];
  const states = Object.fromEntries((detail.nodes ?? []).map((n) => [n.nodeId, n.state]));
  const mismatch = kind === currentWorkflow(expectedWorkflow) && (!provenance?.workflow || provenance.workflow === workflow)
    ? [] : ['run workflow does not match its expected workflow or provenance'];
  const problems = [...started.problems, ...mismatch, ...profileProblems, ...required.filter((g) => states[g] !== 'completed').map((g) => `gate ${g} is ${states[g] ?? 'absent'}`)];
  // A file-route run carries a pointer in Archon's recorded message; the artifact it names must still be that message.
  // Only a run whose own release pins the file route is checked: on the command-line route such a line was legal text.
  const recorded = String(detail.user_message ?? '').trimEnd();
  if (states.provenance === 'completed' && /^Run message:/m.test(recorded) && releaseFileRoute(project, started.id, workflow)) {
    const pointer = messagePointer(recorded);
    if (!pointer) problems.push('run message pointer unreadable in run');
    else {
      const artifact = path.join(artifacts, 'message.md');
      if (!exists(artifact)) problems.push('run message missing in run: message.md');
      else if (createHash('sha256').update(fs.readFileSync(artifact)).digest('hex') !== pointer.sha256) problems.push('run message changed in run: message.md');
    }
  }
  const wt = detail.working_path;
  const handoff = kind === CONFLICT && wt && exists(wt) ? conflictHandoff(wt, artifacts, detail.checkout_baseline?.commit) : null;
  // An untrusted release skips every check that depends on it; started.problems already block the run.
  if (release) {
    if (!required.length) problems.push('workflow has no declared gates');
    if (!surfaces) { /* checked by the caller from git */ } else if (wt && exists(wt)) {
      const merged = kind === CONFLICT ? mergedSurface(wt, artifacts, handoff ? [handoff.head] : []) : () => false;
      for (const { rel } of surfaceDrift(wt, ledger)) if (!merged(rel)) problems.push(`surface changed in run: ${rel}`);
    } else if (!passedBefore(artifacts, wt) && !(kind === 'hornbook-groom' && groomSurfaceProof(project, runId, detail, artifacts, provenance, started))) problems.push(`worktree ${wt} is gone; surfaces not verified`);
    // The reused skills are those of the folder the run recorded, not of this shell's environment.
    const recorded = claudeConfigOf(project, runId);
    problems.push(...verifyReused(ledger, recorded && recorded.source !== 'default' ? path.join(recorded.dir, 'skills') : claudeSkillsRoot(release.archon, { HB_HOME: process.env.HB_HOME })));
  }
  if (kind === 'hornbook-task' && detail.status !== 'paused') {
    const reviews = readDir(path.join(artifacts, 'reviews')).map((f) => readReview(path.join(artifacts, 'reviews', f)));
    let events;
    try {
      const evidence = query(project, ['workflow', 'get', runId, '--verbose', '--events'], STATUS_READ_MS);
      // Archon 0.13.2: workflow-node-summaries.ts listRunEvents requests all rows; file-store/transaction-reads.ts does not paginate.
      if (!evidence.truncated && !evidence.has_more && !evidence.next_page && !evidence.next_cursor) events = evidence.events;
    } catch (e) { if (e.recoveryBinding) throw e; /* unavailable evidence */ }
    let contract = null;
    if (release && started.problems.length === 0) {
      const file = workflowFile(releasePath(project, started.id), 'hornbook-task');
      try { contract = reviewContract(fs.readFileSync(file, 'utf8')); } catch { /* pinned workflow unavailable */ }
    }
    if (!contract) problems.push('review unconfirmed: pinned review output schema is missing or unknown');
    else problems.push(...reviewProblems(detail.nodes ?? [], reviews, events, runId, contract));
    const limitLine = reviewLimitProblem(workflow, detail.nodes ?? [], artifacts, String(provenance?.task ?? '').match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1]);
    if (limitLine) problems.push(limitLine);
  }
  // An implement stop on a coordinator item ends the run before review; name it, so the skipped gates do not read as
  // failed review attempts. Archon's own node output and the gates stay in the record as evidence. A run paused at the
  // decision wait instead names its items and the command that records their answers.
  const decisionWait = kind === 'hornbook-task' && detail.status === 'paused' ? decisionWaitOf(detail) : null;
  let implementChecks = null;
  if (kind === 'hornbook-task') {
    let diagnostic = null;
    try { diagnostic = readJson(path.join(artifacts, 'implement-diagnostic.json'), null); } catch { /* no or unreadable diagnostic */ }
    if (decisionWait) {
      const items = decisionItems(artifacts);
      problems.push(`paused for a coordinator decision${items.length ? `: ${items.join('; ')}` : ` (the items could not be read from implement-stop.json): ${decisionWait.message ?? ''}`}; record each answer, then continue with hb run --answer ${runId} --as <you>`);
    } else if (detail.status !== 'paused' && diagnostic?.blocked === true && typeof diagnostic.message === 'string' && diagnostic.message.trim()) {
      problems.push(`review not started: ${diagnostic.message}`);
      const items = diagnostic.coordinatorItems ?? [];
      problems.push(`For each item of run ${runId}, the PO can use hb task interpret <id> --run ${runId} --question '<item>' with --criterion and --answer for a question or --done for a completed action. hb run --resume keeps the run's worktree; a new run starts a fresh one, so actions done only in the old worktree are lost.${items.some((item) => /main checkout/i.test(item)) ? ' Do the action in the main checkout; other worktrees may need to drain first.' : ''}`);
    }
    if (diagnostic?.checks === 'failed' && ['implement', 'implement-result'].some((n) => states[n] === 'failed')) implementChecks = 'failed';
    const stoppedChecks = checksBlockedProblem(artifacts);
    if (stoppedChecks) problems.push(stoppedChecks);
  }
  const baselineEvidence = kind === 'hornbook-groom' && required.includes('baseline-check') ? groomBaselineEvidence(detail.nodes ?? [], artifacts) : null;
  if (kind === 'hornbook-groom' && required.includes('baseline-check') && states['baseline-check'] === 'completed' && !baselineEvidence) problems.push('groom baseline evidence does not match the completed node output');
  const failedBaseline = kind === 'hornbook-groom' && states['baseline-check'] === 'failed' ? groomBaselineEvidence(detail.nodes ?? [], artifacts, 'failed') : null;
  if (failedBaseline) for (const failure of failedBaseline.failures) problems.push(`groom baseline FAIL ${failure.name} at ${failure.baseline}: ${failure.log}`);
  // A groom run Archon failed only for refused proposals a later round repaired has settled; its rounds are checked as a settled run's.
  const pinned = kind === 'hornbook-groom' && release ? releasedGroomWorkflow(project, started.id) : null;
  const refused = pinned ? refusedRounds(detail.nodes ?? [], artifacts, { status: detail.status, cycle: pinned.cycle }) : null;
  if (kind === 'hornbook-groom') problems.push(...roundProblems(detail.nodes ?? [], artifacts, refused ? 'completed' : detail.status).map((p) => `round mismatch: round ${p.round}: ${p.problem}`));
  // The start commit a hornbook-task run builds on is checked against Archon's record; a paused run is blocked as well.
  const start = kind === 'hornbook-task' ? startProblems(provenance, detail.checkout_baseline) : [];
  problems.push(...start);
  let checks = null;
  try { checks = JSON.parse(fs.readFileSync(path.join(artifacts, 'checks.json'), 'utf8')); } catch { /* no or unreadable checks.json */ }
  const checked = passedBefore(artifacts, wt) && Array.isArray(checks) ? checks.find((c) => c?.reused === true)?.head : null;
  problems.push(...checksProblems(detail.nodes ?? [], checks, release ? checksExpected(project, started.id, wt, checked) : null));
  // Sessions are checked against what the run's own release declared, so a run on an earlier release keeps its rules;
  // a profiled run is checked against the variant it ran.
  problems.push(...sessionProblems(detail.nodes ?? [], runProfile?.sessions?.[workflow] ?? release?.sessions?.[workflow] ?? {}));
  if (kind === 'hornbook-task' && (detail.nodes ?? []).some((n) => n.nodeId === 'review-r1' && n.state === 'completed')) {
    // The full message lives in message.md on a file-route run; provenance.task is its short pointer there.
    const full = (() => { try { return fs.readFileSync(path.join(artifacts, 'message.md'), 'utf8'); } catch { return String(provenance?.task ?? ''); } })();
    const match = full.match(/^Task context: source ".*" \(SHA-256 ([0-9a-f]{64})\)\./m);
    if (match) {
      try {
        const bytes = fs.readFileSync(path.join(artifacts, 'task-context.json'));
        if (sha256(bytes) !== match[1]) throw new Error('digest mismatch');
        if (JSON.parse(bytes).derived?.fastLane?.selected) problems.push(...fastLaneSessionProblems(detail.nodes ?? []));
      } catch { problems.push('session mismatch: pinned task context unavailable or changed'); }
    }
  }
  // A release built with workflow-models.yaml records what Archon bound to each node and checks it against the mapping;
  // a profiled run is checked against the selected variant's binding, which is what it was expected to run.
  let bindings;
  if (release?.archon?.models) {
    // The steps that got the short text; a release built before hb recorded them gives no value (DH-2827).
    const short = (runProfile ? release.shortSteps?.profiles?.[runProfile.id] : release.shortSteps?.default)?.[workflow];
    bindings = Object.fromEntries((detail.nodes ?? []).filter((n) => n.execution?.binding?.provider).map((n) => {
      const b = n.execution.binding;
      return [n.nodeId, {
        provider: b.provider, requestedModel: b.model?.requested ?? null, resolvedModel: b.model?.resolved?.value ?? null,
        effort: b.effort ?? null, tokens: n.execution.spend?.tokens?.value ?? null, sessions: n.sessionIds ?? [],
        ...(short && { instruction: short.includes(n.nodeId.replace(/-r\d+$/, '').replace(/-fresh$/, '')) ? 'short' : 'full' }),
      }];
    }));
    const mapped = runProfile?.models?.[workflow] ?? release.archon.models[workflow] ?? {};
    for (const n of (detail.nodes ?? []).filter((x) => x.state === 'completed')) {
      const want = mapped[n.nodeId.replace(/-r\d+$/, '').replace(/-fresh$/, '')];
      if (!want) continue;
      const got = bindings[n.nodeId];
      if (!got) problems.push(`node ${n.nodeId} has no provider binding in Archon's record`);
      else if (got.provider !== want.provider || got.requestedModel !== want.model) problems.push(`node ${n.nodeId} ran on ${got.provider}/${got.requestedModel}; the release maps it to ${want.provider}/${want.model}`);
    }
  }
  // A spend stop is what hb run recorded while the run went, what Archon recorded for a capped step, or the final spend
  // against the run's own release limits; an untrusted release is already blocked, so its limits are not read. The
  // limits are the run's launch limits raised by any limitsLive row the supervisor recorded, so a check agrees with it.
  const billing = billingFor(project, runId);
  // The run log's marker alone decides a run's DeepSeek route (`runModes` reads it from any of the run's lines): a record
  // an earlier check already marked stays priced, while DeepSeek bindings alone never re-price an older record.
  const deepseek = runModes(project).get(runId) === 'deepseek';
  // A resumed Claude step Archon reports incomplete takes its own use from its session transcript, before any spend
  // computation below reads the run. The folder is the launch's own, not this check's environment.
  const claudeConfig = claudeConfigOf(project, runId);
  const filled = fillResumedSteps(detail, { folder: transcriptFolderOf(wt, claudeConfig), sessions: release?.sessions?.[workflow] ?? {} });
  const spend = runSpend(filled, billing, { priceDeepseek: deepseek });
  const launchLimits = release ? releaseLimits(releasePath(project, started.id)) : null;
  const limits = launchLimits && liveLimits(project, runId, launchLimits);
  const stopped = recordedStop(project, runId) ?? capStop(detail.nodes) ?? (limits && spendStop({ workflow, detail: filled, limits, billing, final: true, priceDeepseek: deepseek }));
  if (stopped) problems.push(`spend limit: ${stopped}`);
  // A groom run that stopped at its round limit keeps its final round, but only when Archon's record and the artifacts
  // show a clean, complete run; the host re-checks the worktree because a run node's evidence is not enough.
  let outcome = null;
  let limit = null;
  if (kind === 'hornbook-groom' && release) {
    const candidate = pinned && limitOutcome(detail.nodes ?? [], artifacts, {
      run: runId, status: detail.status, cycle: pinned.cycle, limit: pinned.limit, expected: pinned.nodes,
    });
    const verdict = limitVerdict(problems, candidate, candidate ? integrityProblems(provenance, detail) : []);
    if (verdict?.limit) { outcome = 'limit-reached'; limit = verdict.limit; }
    else if (verdict) problems.push(...verdict.problems);
  }
  const steps = stepRecords(detail.nodes ?? [], release?.sessions?.[workflow] ?? {});
  const { nodeErrors, outputs } = nodeDiagnostics(detail.nodes ?? [], steps, hostProfile ?? provenanceProfile);
  // A provider content-policy refusal leads the problems, so the implement-limit row below no longer reads it as tries run out (DH-1721).
  const providerRefusal = refusalOf(nodeErrors);
  if (providerRefusal) {
    const refusedTask = provenance?.criteriaSnapshot?.id ?? String(provenance?.task ?? '').match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1];
    problems.unshift(`provider refused content at ${providerRefusal.step}${providerRefusal.iteration === null ? '' : ` (iteration ${providerRefusal.iteration})`}: "${providerRefusal.message}"; ${refusalRoutes({ task: refusedTask, actor, workflow: kind })}`);
  }
  // A provider account with no credits leads the problems: every later failure follows from it (DH-2421).
  const providerCredits = creditsOf(nodeErrors);
  if (providerCredits) problems.unshift(creditsLine(providerCredits, actor));
  // A conflict run that handed off leads with why, ahead of the gate its hand-off failed (DH-1814).
  if (handoff) problems.unshift(`conflict hand-off: ${handoff.reason}`);
  if (kind === 'hornbook-task' && release && started.problems.length === 0) {
    const file = workflowFile(releasePath(project, started.id), 'hornbook-task');
    let limit = null, attempts = null, diagnostic = null, iterations = null;
    try {
      const yaml = fs.readFileSync(file, 'utf8');
      const matches = [...yaml.matchAll(/^  - id: implement[^\n]*\n(?:(?!  - id:)[^\n]*\n)*? +max_iterations: ([1-9]\d*)[ \t]*$/gm)];
      if (matches.length === 1) limit = Number(matches[0][1]);
      const lines = fs.readFileSync(path.join(artifacts, 'implement-attempts.jsonl'), 'utf8');
      if (lines.endsWith('\n')) attempts = lines.slice(0, -1).split('\n').map((line) => JSON.parse(line));
      diagnostic = readJson(path.join(artifacts, 'implement-diagnostic.json'), null);
      const transcript = fs.readFileSync(detail.transcript_path, 'utf8');
      if (transcript.endsWith('\n')) iterations = transcript.trim().split('\n').map(JSON.parse).filter((e) => /^implement-iteration-/.test(e.step ?? '')
        && (e.type === 'node_complete' || (e.type === 'exec_output' && e.content === '<until_bash>')));
    } catch { /* incomplete evidence cannot establish exhaustion */ }
    const task = String(detail.user_message ?? '').match(/^Backlog task ([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1];
    const named = String(provenance?.task ?? '').match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1];
    // A run on an earlier release skipped verify and failed the review cycle; the current workflow starts verify after a
    // failed implement (its conditional ancestor needs all_done) where it fails at once, and skips the review cycle.
    const expectedProblems = new Set(['gate implement-result is failed', 'gate verify is skipped', 'gate verify is failed', 'gate final-gate is failed']);
    const ids = new Set();
    const valid = Number.isSafeInteger(limit) && limit > 0 && Array.isArray(attempts) && attempts.length === limit
      && Array.isArray(iterations) && iterations.length === limit * 2
      && iterations.every((e, i) => e.workflow_id === runId && e.step === `implement-iteration-${Math.floor(i / 2) + 1}`
        && (i % 2 ? e.type === 'node_complete' && e.content === 'implement' : e.type === 'exec_output' && e.exit_code === 1
          && typeof e.stderr_tail === 'string' && e.stderr_tail.trimEnd().split('\n').at(-1) === `implement-evaluation: ${attempts[i / 2]?.id}`))
      && attempts.every((a, i) => {
        if (!a || a.run !== runId || a.n !== i + 1 || typeof a.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(a.id) || ids.has(a.id)) return false;
        ids.add(a.id);
        return a.valid === true && a.status?.complete === false && Array.isArray(a.status.remaining)
          && a.status.remaining.length > 0 && a.status.remaining.every((x) => typeof x === 'string' && /^\s*(run|verify):\s*\S/i.test(x))
          && a.status.remaining.some((x) => /^\s*run:\s*\S/i.test(x))
          && a.result?.ok === false && a.result.blocked === false && a.result.checks === 'not-run'
          && a.result.count === a.status.remaining.filter((x) => /^\s*run:/i.test(x)).length
          && a.result.message === [...a.status.remaining.filter((x) => /^\s*run:/i.test(x)), ...a.status.remaining.filter((x) => /^\s*verify:/i.test(x))].map((x) => x.trim()).join('; ');
      });
    if (valid && JSON.stringify(attempts.at(-1).result) === JSON.stringify(diagnostic)
        && detail.status === 'failed' && states.implement === 'failed' && states['implement-result'] === 'failed'
        && ['skipped', 'failed'].includes(states.verify) && ['failed', 'skipped'].includes(states['review-cycle']) && states['final-gate'] === 'failed'
        && new Set((detail.nodes ?? []).map((n) => n.nodeId)).size === (detail.nodes ?? []).length
        && (detail.nodes ?? []).every((n) => n.state !== 'failed' || ['implement', 'implement-result', 'verify', 'review-cycle', 'final-gate'].includes(n.nodeId))
        && (!Array.isArray(checks) || checks.every((c) => c?.exitCode === 0))
        && !(detail.nodes ?? []).some((n) => /^review-r\d+$/.test(n.nodeId) && n.state === 'completed')
        && problems.length > 0 && problems.every((p) => expectedProblems.has(p))
        && !stopped && provenance?.run === runId && task && task === named && /^[a-z]+:\S+$/.test(actor ?? '')) {
      const commandActor = /^[A-Za-z0-9_.:-]+$/.test(actor) ? actor : `'${actor.replaceAll("'", "'\\''")}'`;
      problems.push(`implement did not finish in ${limit} tries; nothing blocks it; continue: hb run hornbook-task --task ${task} --as ${commandActor}`);
    }
  }
  // Archon's shared project list is not read here: a project registered while the run went may belong to another job, so
  // its creation time is not evidence about this run and never blocks it. hb doctor names leftovers by folder instead.
  const tokens = accounting(filled, { priceDeepseek: deepseek });
  const modelSource = release?.archon?.modelSource;
  // The delivery launch the run started with carries the rerun recovery decision, so the record keeps it with the run.
  const deliveredLaunch = kind === 'hornbook-task' ? deliveryLaunchOf(project, runId) : null;
  // A continuation is identified by its durable attempt; a legacy run has none and is attempt zero. A run whose latest
  // attempt failed still records under that attempt, so the failure and a later success never merge.
  const continuation = kind === 'hornbook-task' ? latestAttemptOf(project, runId) : null;
  // Tool calls are recorded for the groom only (DH-1053): reading each step's transcript costs time, and the measured
  // problem is the groom's free exploration. The folder is the launch's own, as evidence.mjs reads it.
  const groomTools = kind === 'hornbook-groom' ? {
    steps,
    budgets: release ? groomToolBudgets(project, started.id) : {},
    folder: wt ? transcriptFolder(wt, typeof claudeConfig?.dir === 'string' ? claudeConfig.dir : path.join(os.homedir(), '.claude')) : null,
  } : null;
  // Every problem is gathered by now: a refused run with none is the settled run its rounds show, whatever Archon reports.
  const repaired = refused && !problems.length;
  // A run on a release that declares checks: none records the declaration from that release, in its own field.
  const notApplicable = release && started.problems.length === 0 ? checksNotApplicable(project, started.id) : null;
  const priorOperatorStop = recordStops ? operatorStops(project).get(runId) : null;
  // The quota stops observed so far stay in the record this check replaces; the journal holds them (DH-1172).
  const quotaStops = quotaStopsFor(project, runId);
  const quotaDomain = recordedQuotaDomain(project, runId, detail);
  const record = {
    run: runId, workflow, status: repaired ? 'completed' : detail.status,
    ...(continuation && { attempt: continuation.attempt, continuation: {
      mode: continuation.recovery, actor: continuation.actor ?? null,
      originalActor: continuation.originalActor ?? null, sourceRun: continuation.sourceRun ?? null,
    } }),
    verdict: recordedVerdict({ stopped, start, status: detail.status, problems, repaired }),
    ...(outcome && { outcome, limit }),
    ...(repaired && { outcome: 'refusal-repaired', archonStatus: detail.status, refusals: refused }),
    artifacts: exists(artifacts) ? artifacts : null,
    problems, failedChecks: failedCheckDetails(workflow, detail.nodes ?? [], artifacts), ...(implementChecks && { implementChecks }), gates: Object.fromEntries(required.map((g) => [g, states[g] ?? 'absent'])), nodes: states,
    outputs,
    ...(decisionWait && { decisionWait: { node: decisionWait.nodeId, form: decisionWait.form ?? null, items: decisionItems(artifacts) } }),
    ...(bindings && { bindings }),
    steps,
    ...(deliveredLaunch?.recovery && { recovery: deliveredLaunch.recovery }),
    // The provider profile this run was admitted on, from its own evidence, carried into the run record (DH-1170).
    ...(provenanceProfile || hostProfile ? { profile: provenanceProfile ?? hostProfile } : runProfile && { profile: { id: runProfile.id, workflow } }),
    ...(modelSource && { modelSource }),
    baseline: detail.checkout_baseline?.commit ?? null, workingPath: wt,
    ...(claudeConfig && { claudeConfig }),
    provenance,
    ...(priorOperatorStop && {
      previousOperatorStop: priorOperatorStop.operatorStop,
      operatorStopResolution: priorOperatorStop.operatorStopResolution ?? null,
    }),
    ...(baselineEvidence && { baselineEvidence: baselineEvidence.digest, baselineSource: { source: baselineEvidence.source, run: baselineEvidence.run }, baselineFailures: baselineEvidence.failures }),
    checks: readJson(path.join(artifacts, 'checks.json'), null),
    ...(notApplicable && { checksNotApplicable: notApplicable }),
    tokens, costUsd: tokens.run.costUsd, ...(tokens.run.cliEstimateUsd !== undefined && { cliEstimateUsd: tokens.run.cliEstimateUsd }),
    ...(deepseek && { deepseek: true }),
    ...(quotaStops.length && { quotaStops }),
    ...(pausedOnQuota(detail) && { quotaPaused: true }),
    ...(quotaDomain && { quotaDomain }),
    startedAt: detail.started_at, completedAt: detail.completed_at,
    spend: { usd: spend.usd, tokens: spend.tokens, nodes: spend.nodes, unmetered: spend.unmetered, ...(spend.cliEstimateUsd !== undefined && { cliEstimateUsd: spend.cliEstimateUsd }) }, billing,
    // A profiled run's caps are its profile's, so its record and its caps: line name the caps it really had (DH-1645).
    limits: limits && runProfile ? { ...limits, stepCaps: runProfile.stepCaps } : limits, stopped: stopped || null,
    // What the run's token limit counted: cache reads at their weight. spend.tokens stays the raw count.
    weighedTokens: weighedRunTokens(filled),
    // The retrospective follows the setting of the release the run started on. Without a starting release that provenance
    // names and the baseline confirms, the setting is null and the retrospective writes nothing for the run.
    settings: release && typeof provenance?.release === 'string' && started.problems.length === 0
      ? { improvement: improvementConfig(release), jev: releaseJev(releasePath(project, started.id), release) } : null,
    stepTimings: stepTimings(detail.nodes ?? [], readJson(path.join(artifacts, 'run-record.json'), null)?.stepTimings),
    stepUsage: Object.fromEntries((filled.nodes ?? []).filter((n) => n.state === 'completed').map((n) => {
      const input = n.execution?.spend?.tokens?.value?.input;
      const entry = { durationMs: Number.isFinite(n.durationMs) ? n.durationMs : null, inputTokens: Number.isFinite(input) ? input : null, at: n.startedAt ?? detail.started_at ?? null };
      // A groom's model step carries its tool-call count and, where its release declares one, its budget (DH-1053). A
      // bash step records a binding too, with no provider, and is not a model step.
      if (groomTools?.steps[n.nodeId]?.provider) Object.assign(entry, groomStepTools(n.nodeId, groomTools));
      return [n.nodeId, entry];
    })),
    nodeErrors,
    ...(providerRefusal && { providerRefusal }),
    ...(providerCredits && { providerCredits }),
  };
  // A credits-exhausted failure, or a limit whose reset is later than the five-minute window, is kept in the project
  // state folder by the check that first records the run: a launch-time read of the journal cannot see either later, and
  // a later re-check of an old run must not re-add a hold the coordinator has cleared.
  const firstRecord = !readJson(path.join(artifacts, 'run-record.json'), null)?.verdict;
  recovery?.verify();
  if (firstRecord) recordHolds(project, { run: runId, at: record.completedAt, nodes: detail.nodes ?? [], quotaDomain });
  if (exists(artifacts)) writeJsonAtomic(path.join(artifacts, 'run-record.json'), record);
  recovery?.verify();
  const verdictRow = { run: runId, workflow, verdict: record.verdict, ...(repaired && { outcome: record.outcome }), release: started.id, ...(claudeConfig && { claudeConfig }), ...(continuation && { attempt: continuation.attempt }), ...(modelSource && { modelSource }), ...(deepseek && { deepseek: true }), ...(quotaDomain && { quotaDomain }), artifacts: record.artifacts, at: detail.completed_at, usd: spend.usd, tokens: spend.tokens, stopped: record.stopped };
  if (detail.status === 'cancelled' && !record.stopped) {
    const cancelledBy = cancellationCaller(journalLines(project).filter(row => row.run === runId));
    if (cancelledBy) verdictRow.cancelledBy = cancelledBy;
  }
  // Kept for hb metrics (DH-3016): a resume overwrites the record that shows the cause, and a paused run has no time of its own.
  if (record.verdict === 'blocked' && detail.status !== 'cancelled' && isUnreachable(record)) verdictRow.unreachable = true;
  if (record.verdict === 'paused' && detail.metadata?.wait?.waitingSince) verdictRow.waitingSince = detail.metadata.wait.waitingSince;
  const why = kind === 'hornbook-task' ? stopCause(record, record.verdict) : null;
  if (why) verdictRow.stopCause = why;
  // A caller that writes the receipts after this read hands the line back and writes it once they are in, so a recording
  // killed partway leaves no verdict line that makes the run look recorded.
  if (deferVerdict) { deferVerdict.row = verdictRow; deferVerdict.unfinishedBefore = unfinishedBefore; } else appendRunsLine(project, verdictRow);
  return record;
}

const RUNS = (project) => statePath(project, 'runs.jsonl');
// The runs whose verdict this process wrote down: a landing that is then refused has one too (DH-2910).
export const recordedHere = new Set();
export function appendRunsLine(project, line) {
  appendJournal(RUNS(project), line);
  if (settledRunLine(line)) recordedHere.add(line.run);
  shareSpendLine(project, line);
}
// Intent and identity must survive a crash in the order in which they were observed.
export function writeDeliveryLine(project, line) {
  appendJournal(RUNS(project), line, true);
  shareSpendLine(project, line);
}

// What a run's spend counts as, in the Git folder every checkout of the project shares, so the others count the run the same
// way and the lines outlive the checkout that wrote them. Null for a project that is not the top of a checkout.
function sharedSpendFile(project) {
  const common = commonDir(project);
  return common && path.join(common, 'hb/run-spend.jsonl');
}
function shareSpendLine(project, { run, billing, deepseek, verdict, usd, tokens }) {
  if (typeof run !== 'string' || !run || (typeof billing !== 'string' && deepseek !== true)) return;
  const file = sharedSpendFile(project);
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    appendJournal(file, { run, billing, deepseek, verdict, usd, tokens });
  } catch { /* The other checkouts then count the run as charged; the run itself goes on. */ }
}

// The delivery launch a managed run started with, from the state folder's runs.jsonl: the last line that names it.
export function deliveryLaunchOf(project, runId, workflow = 'hornbook-task') {
  const file = RUNS(project);
  if (!exists(file)) return null;
  let found = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    try { const row = JSON.parse(line); if (row.run === runId && currentWorkflow(row.workflow) === workflow && row.deliveryLaunch) found = row.deliveryLaunch; } catch { /* a partial journal line */ }
  }
  return found;
}

// The release anchor facts of a hornbook-conflict run (DH-1701): the integration ref its launch proof names and the head it
// delivered, its run branch tip or its worktree HEAD. A head still at the baseline delivered nothing, so only the ancestry of
// the recorded integration head is checked then. Any other run, or one without the proof, gets none and keeps its baseline.
export function conflictAnchor(project, runId, detail) {
  if (currentWorkflow(detail?.workflow_name) !== CONFLICT) return {};
  const proof = deliveryLaunchOf(project, runId, CONFLICT);
  if (typeof proof?.integration !== 'string' || !proof.integration) return {};
  const tip = (cwd, spec) => { const r = cwd ? git(cwd, 'rev-parse', '--verify', '--quiet', `${spec}^{commit}`) : { ok: false }; return r.ok ? r.stdout.trim() : null; };
  const head = (typeof proof.branch === 'string' && tip(project, `refs/heads/${proof.branch}`))
    || (typeof detail?.working_path === 'string' && exists(detail.working_path) && tip(detail.working_path, 'HEAD')) || null;
  const baseline = detail?.checkout_baseline?.commit ?? null;
  return { integrationRef: runRoute(project).ref(proof.integration), ...(head && head !== baseline && { head }) };
}

// The provider profile a run's host launch line records, from the first journal line that names one: a resume appends
// lines of its own, and the original launch decides. Null when the run recorded none.
export function profileOf(project, runId) {
  const file = RUNS(project);
  for (const line of exists(file) ? fs.readFileSync(file, 'utf8').split('\n') : []) {
    try {
      const row = JSON.parse(line);
      if (row?.run === runId && row.profile && typeof row.profile === 'object' && typeof row.profile.id === 'string') return row.profile;
    } catch { /* a blank or partial line */ }
  }
  return null;
}

// What a stopped run needs before a quota handoff may hold or continue it (DH-1173): a managed task workflow launched with a
// provider profile, bound to a task, not protected or integration, and for a build with its host launch proof. `eligible`
// false leaves the run its ordinary recovery. Shared by the custody claim and the handoff, so they cannot disagree.
export const HANDOFF_WORKFLOWS = ['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate', 'hornbook-recheck', TRYOUT];
export function handoffBase(project, runId, detail) {
  const workflow = currentWorkflow(detail?.workflow_name);
  const proof = deliveryLaunchOf(project, runId);
  const protectedRun = /--hb-protected-recheck/.test(detail?.user_message ?? '') || workflow === 'hornbook-integrate';
  const profile = profileOf(project, runId)?.id ?? null;
  const task = proof?.task ?? taskIdInRun(detail?.user_message);
  return { workflow, proof, protectedRun, profile, task, eligible: HANDOFF_WORKFLOWS.includes(workflow) && !protectedRun && !!profile && !!task && (workflow !== 'hornbook-task' || !!proof) };
}

// The Claude config folder a run recorded at launch, from the first journal line that names one: a resume appends lines of
// its own, and the original launch decides. Null for a run of a release that does not apply, or recorded before this existed.
export function claudeConfigOf(project, runId) {
  const file = RUNS(project);
  for (const line of exists(file) ? fs.readFileSync(file, 'utf8').split('\n') : []) {
    try {
      const c = JSON.parse(line);
      if (c?.run === runId && typeof c.claudeConfig?.dir === 'string' && typeof c.claudeConfig.source === 'string') return { dir: c.claudeConfig.dir, source: c.claudeConfig.source };
    } catch { /* a blank or partial line */ }
  }
  return null;
}

// The last stop reason the state folder's runs.jsonl holds for a run, so hb run --check decides as hb run did.
function recordedStop(project, runId) {
  let found = null;
  const text = exists(RUNS(project)) ? fs.readFileSync(RUNS(project), 'utf8') : '';
  for (const line of text.split('\n')) {
    try {
      const r = JSON.parse(line);
      if (r?.run === runId && typeof r.stopped === 'string') found = r.stopped;
    } catch { /* a blank or partial line */ }
  }
  return found;
}

// One journal line that settles its run for the brief: a verdict, unless it was paused, with a time, or a complete
// retirement (run, retired: true, a nonblank reason and actor, and a time). Anything less leaves the run to record.
export function settledRunLine(row) {
  if (!row || typeof row.run !== 'string' || !row.run) return null;
  if (typeof row.verdict === 'string' && row.verdict !== 'paused' && row.at != null) return { verdict: row.verdict };
  if (row.retired === true && typeof row.reason === 'string' && row.reason.trim() && typeof row.by === 'string' && row.by.trim() && row.retiredAt != null) return { verdict: 'retired', reason: row.reason, by: row.by };
  return null;
}

// Every well-formed journal line, in the order it was written.
export const journalLines = (project) => jsonLines(RUNS(project));
function jsonLines(file) {
  if (!exists(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try { const r = JSON.parse(line); return r && typeof r === 'object' && !Array.isArray(r) ? [r] : []; } catch { return []; }
  });
}

// This checkout's journal, then the lines all checkouts share. A shared file that cannot be read adds nothing.
function spendLines(project) {
  const own = journalLines(project);
  const file = sharedSpendFile(project);
  try { return file ? [...own, ...jsonLines(file)] : own; } catch { return own; }
}

// The charge mode each run's launch recorded; a line that says charged wins, else the last one. A run with none (started
// from hb ui or the Archon command line) is absent here and counts as charged, the conservative default.
export function runBillings(project, lines = spendLines(project)) {
  const billings = new Map();
  for (const row of lines) if (typeof row?.run === 'string' && typeof row.billing === 'string' && billings.get(row.run) !== 'charged') billings.set(row.run, row.billing);
  return billings;
}
export const billingFor = (project, runId) => runBillings(project).get(runId) ?? 'charged';

// The route each run's launch and verdict lines recorded: `deepseek` for a run hb launched as a DeepSeek run, else null.
// A run may name the marker on any of its lines, so a plain later line does not erase it.
export function runModes(project) {
  const modes = new Map();
  for (const row of spendLines(project)) {
    if (typeof row?.run !== 'string' || !row.run) continue;
    if (row.deepseek === true || !modes.has(row.run)) modes.set(row.run, row.deepseek === true ? 'deepseek' : null);
  }
  return modes;
}

// The priced USD and tokens each finished DeepSeek run's verdict line recorded; a running DeepSeek run has no entry. A
// `paused` line is not final, so a paused DeepSeek run is still running and read from Archon until a final line prices it.
export function deepseekSpend(project) {
  const spent = new Map();
  for (const r of spendLines(project)) {
    if (typeof r.run === 'string' && r.run && r.deepseek === true && typeof r.verdict === 'string' && r.verdict !== 'paused'
      && Number.isFinite(r.usd) && r.usd >= 0) spent.set(r.run, { usd: r.usd, tokens: Number.isFinite(r.tokens) ? r.tokens : 0 });
  }
  return spent;
}

// The day and the cost page's route reader: a DeepSeek run's recorded price from the run log, `{ running: true }` for a
// DeepSeek run that has not finished, and null for every other run.
export function deepseekReader(project) {
  const modes = runModes(project);
  const spent = deepseekSpend(project);
  return (id) => (modes.get(id) === 'deepseek' ? spent.get(id) ?? { running: true } : null);
}

const OPERATOR_STOP_WORKFLOWS = ['hornbook-task', 'hornbook-groom', 'hornbook-selftest'];
export const isOperatorStop = (detail) => detail?.status === 'failed' && detail.metadata?.stop_reason?.reason === 'outcome_unknown'
  && OPERATOR_STOP_WORKFLOWS.includes(currentWorkflow(detail.workflow_name));

// Only these host-written rows change the hold. Ordinary verdicts, attempts and inventory rows cannot replace them.
export function operatorStops(project, rows = journalLines(project)) {
  const stops = new Map();
  for (const row of rows) {
    if (row.operatorStop?.reason === 'outcome_unknown') stops.set(row.run, row);
    else if (row.operatorStopEvent && stops.get(row.run)?.operatorStop.occurrence === row.occurrence) {
      const hold = stops.get(row.run);
      stops.set(row.run, { ...hold, operatorStop: { ...hold.operatorStop, eventId: row.operatorStopEvent } });
    }
    else if (row.operatorStopResolution && stops.get(row.run)?.operatorStop.occurrence === row.occurrence) {
      stops.set(row.run, { ...stops.get(row.run), operatorStopResolution: row.operatorStopResolution });
    }
  }
  return stops;
}

function cancellationCaller(rows) {
  const launch = rows.findLast(row => row.launch)?.launch;
  return launch && rows.find(row => row.cancelLaunch === launch)?.cancelledBy;
}

// A run stopped from outside is recorded once as `interrupted`, with its signal and Archon's error text, instead of
// being verified as a blocked build (DH-1191). Called with the run's record lock held by checkRun.
function recordInterrupted(project, runId, detail, actor, { cause, signal }) {
  if (!actor) throw new Error(`run ${runId} was stopped from outside; name the recorder with --as host:name; nothing recorded`);
  const workflow = detail.workflow_name ?? null;
  const artifacts = runArtifactsOf(detail, runId);
  const provenance = artifacts ? readJson(path.join(artifacts, 'provenance.json'), null) : null;
  let release = null;
  try { release = typeof provenance?.release === 'string' && provenance.release ? provenance.release : activeRelease(project).id; } catch { /* the report groups it as unrecorded */ }
  // Keep an existing verdict record as evidence; a run with none, or only the verdict-less file a live quota pause projected
  // (DH-1172), gets the minimal one the report reads for its day, workflow and release, keeping the quota history.
  const file = artifacts && path.join(artifacts, 'run-record.json');
  const prior = file ? readJson(file, null) : null;
  if (file && !prior?.verdict) {
    try {
      fs.mkdirSync(artifacts, { recursive: true });
      const quotaStops = quotaStopsFor(project, runId);
      writeJsonAtomic(file, { ...prior, run: runId, workflow, status: detail.status, verdict: 'interrupted', cause, ...(signal && { signal }),
        startedAt: detail.started_at ?? detail.completed_at ?? new Date().toISOString(), completedAt: detail.completed_at ?? null, provenance,
        ...(quotaStops.length && { quotaStops }) });
    } catch { /* the journal line still records the interrupted verdict */ }
  }
  const rows = journalLines(project).filter(row => row.run === runId);
  const cancelledBy = cancellationCaller(rows);
  if (!rows.some(row => row.verdict === 'interrupted')) {
    appendRunsLine(project, { run: runId, workflow, verdict: 'interrupted', ...(release && { release }), cause, ...(signal && { signal }), by: actor,
      ...(cancelledBy && { cancelledBy }),
      at: detail.completed_at ?? new Date().toISOString(), ...(artifacts && { artifacts }) });
  }
  // The run's own cancel request ended it (DH-2165): name the cancel and who asked, not an outside stop.
  const reason = `run ${runId} was stopped ${cancelledBy ? `by hb run --cancel, requested by ${cancelledBy}` : 'from outside'}${signal ? ` (${signal})` : ''}: ${cause}`;
  return { run: runId, workflow, status: detail.status, verdict: 'interrupted', interrupted: true,
    cause, ...(signal && { signal }), problems: [reason], reason, exitCode: 1, recorded: null,
    message: `hb: ${reason}; recorded as interrupted and left out of the pass rate`, ...(artifacts && exists(artifacts) && { artifacts }) };
}

const sameCheckout = (one, two) => typeof one === 'string' && typeof two === 'string' && path.resolve(one) === path.resolve(two);
const stopDisplay = (value) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 1200) : '';
const stopTask = (value) => String(value ?? '').match(/^Backlog task ([\w-]+) /)?.[1] ?? null;
const failedWithUnknownOutcome = (event) => event.event_type === 'workflow_failed' && event.data?.exit_reason === 'outcome_unknown';
const stopOccurrence = (detail) => JSON.stringify([detail.completed_at ?? null, detail.metadata?.execution_claim ?? null]);

// Called with the record lock held. Verify the run independently of how far its steps got through Hornbook's gates.
function recordOperatorStop(project, runId, detail, read, started, known) {
  const artifacts = RUN_UUID.test(runId) && runArtifactsOf(detail, runId);
  const baseline = detail.checkout_baseline?.commit;
  const provenance = artifacts && readJson(path.join(artifacts, 'provenance.json'), null);
  const workflow = detail.workflow_name;
  if (detail.id !== runId || !provenance || provenance.run !== runId || provenance.workflow !== workflow
      || typeof provenance.release !== 'string' || startProblems(provenance, detail.checkout_baseline).length) return null;
  const release = started ?? runRelease(project, provenance, baseline, conflictAnchor(project, runId, detail));
  if (!release.release || release.problems.length) return null;
  const proof = deliveryLaunchOf(project, runId);
  const task = stopTask(detail.user_message);
  if (currentWorkflow(workflow) === 'hornbook-task' && (task !== stopTask(provenance.task)
      || (provenance.criteriaSnapshot && provenance.criteriaSnapshot.id !== task)
      || (proof && (proof.task !== task || proof.branch !== provenance.branch || (proof.baseline && proof.baseline !== baseline)
        || (proof.release && proof.release !== release.id))))) return null;
  const workingPath = detail.working_path;
  if (!workingPath || !path.isAbsolute(workingPath)) return null;
  const prior = known ?? operatorStops(project).get(runId);
  if (prior && !matchesOperatorStop(prior, detail)) return null;
  const at = detail.completed_at;
  const occurrence = stopOccurrence(detail);
  const terminal = detail.terminal_record?.run_id === runId ? detail.terminal_record : null;
  const cause = [terminal?.error, detail.metadata?.error, ...(Array.isArray(detail.reason) ? detail.reason : [])].map(stopDisplay).find(Boolean) ?? null;
  const steps = (Array.isArray(terminal?.nodes) ? terminal.nodes : []).filter((node) => node?.failure_kind === 'outcome_unknown')
    .map((node) => stopDisplay(node.node_id)).filter(Boolean);
  if (!steps.length) {
    const step = stopDisplay(terminal?.first_failed_node ?? runStep(detail));
    if (step) steps.push(step);
  }
  let row = { run: runId, workflow, task, release: release.id, baseline, artifacts, workingPath,
    branch: provenance.branch ?? detail.leave_behind?.branch ?? null, codebase: detail.codebase_id ?? null,
    noWorktree: sameCheckout(project, workingPath) && !detail.metadata?.owned_worktree,
    status: 'failed', verdict: 'blocked', at, operatorStop: { reason: 'outcome_unknown', occurrence, cause, steps } };
  const repeated = prior?.operatorStop.occurrence === occurrence;
  if (repeated) row = prior;
  if (!row.operatorStop.eventId && !row.operatorStopResolution) {
    const history = operatorStopEvents(project, row, detail, read);
    const failure = history?.events.findLast(failedWithUnknownOutcome);
    if (failure?.id && isOperatorStop(history.detail) && stopOccurrence(history.detail) === occurrence) {
      row.operatorStop.eventId = failure.id;
      if (repeated) writeDeliveryLine(project, { run: runId, occurrence, operatorStopEvent: failure.id });
    }
  }
  if (!repeated) writeDeliveryLine(project, row);
  // The journal is written first so an interrupted record write can be retried without duplicating the stop.
  const file = path.join(artifacts, 'run-record.json');
  const saved = repeated ? readJson(file, null)?.operatorStop : null;
  if (saved?.occurrence !== occurrence || saved?.eventId !== row.operatorStop.eventId) {
    const quotaStops = quotaStopsFor(project, runId);
    writeJsonAtomic(file, { ...row, provenance, ...(quotaStops.length && { quotaStops }) });
  }
  return row;
}

function matchesOperatorStop(hold, detail) {
  return detail?.id === hold.run && detail.workflow_name === hold.workflow && (detail.codebase_id ?? null) === hold.codebase
    && detail.checkout_baseline?.commit === hold.baseline && runArtifactsOf(detail, hold.run) === hold.artifacts
    && sameCheckout(detail.working_path, hold.workingPath)
    && (currentWorkflow(hold.workflow) !== 'hornbook-task' || stopTask(detail.user_message) === hold.task);
}

function operatorStopEvents(project, hold, detail, read) {
  let evidence;
  try { evidence = read(project, ['workflow', 'get', hold.run, '--verbose', '--events'], STATUS_READ_MS); }
  catch (e) { if (e.recoveryBinding) throw e; return null; }
  if (!matchesOperatorStop(hold, evidence) || evidence.status !== detail.status
      || evidence.truncated || evidence.has_more || evidence.next_page || evidence.next_cursor || !Array.isArray(evidence.events)) return null;
  return { detail: evidence, events: evidence.events.filter((event) => event?.workflow_run_id === hold.run) };
}

function operatorStopResolution(project, hold, detail, read) {
  if (detail.status !== 'cancelled' && (![...ACTIVE, 'paused', 'completed', 'failed'].includes(detail.status) || isOperatorStop(detail))) return null;
  const history = operatorStopEvents(project, hold, detail, read);
  if (!history) return null;
  // Archon returns these events in lifecycle order, even when they share a SQLite timestamp.
  const { events } = history;
  // The hold's own failure, not the last one: the run may have been resumed and stopped again since.
  let stop;
  if (hold.operatorStop.eventId) {
    stop = events.findIndex((event) => failedWithUnknownOutcome(event) && event.id === hold.operatorStop.eventId);
  } else {
    // SQLite can cross a clock tick between writing completed_at and inserting the failure event.
    const timestamp = (value) => typeof value === 'string'
      ? Date.parse(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value) ? `${value.replace(' ', 'T')}Z` : value)
      : NaN;
    const at = timestamp(hold.at);
    stop = events.findIndex((event) => failedWithUnknownOutcome(event) && at <= timestamp(event.created_at));
    // A resume after the hold's time before that failure means the history lacks the hold's own failure.
    const previous = events.slice(0, stop).findLast((event) => event.event_type === 'workflow_resumed');
    if (stop >= 0 && previous && !(timestamp(previous.created_at) <= at)) return null;
  }
  if (!events[stop]?.id) return null;
  if (detail.status === 'cancelled') {
    const cancelled = events.slice(stop + 1).findLast((event) => event.event_type === 'workflow_cancelled');
    if (cancelled?.data?.cancel_reason !== 'operator') return null;
    if (hold.noWorktree) return 'abandoned';
    // Archon records cancellation before attempting release. The exact checkout must be gone from disk and Git.
    if (exists(hold.workingPath)) return null;
    const registered = git(project, 'worktree', 'list', '--porcelain', '-z');
    if (registered.ok && !registered.stdout.split('\0').some((line) => line.startsWith('worktree ') && sameCheckout(line.slice(9), hold.workingPath))) return 'abandoned';
    return null;
  }
  return events.slice(stop + 1).some((event) => event.event_type === 'workflow_resumed') ? 'resumed' : null;
}

// What giving up a run with an operator stop would delete from its checkout, as a sentence for the recovery text, or ''. The
// caller's own checkout and one that is gone lose nothing. Never throws.
function checkoutLoss(project, { noWorktree, workingPath }) {
  try {
    if (noWorktree || !workingPath || !fs.statSync(workingPath, { throwIfNoEntry: false })) return '';
    const look = unsavedFiles(project, workingPath, { timeout: STATUS_READ_MS });
    const loss = look.own ? null : lossOf(look);
    return loss ? ` The checkout ${loss}; hb does not save them, so copy out what you need first.` : '';
  } catch (e) {
    return ` hb could not read what the checkout holds (${String(e.message).replace(/\s+/g, ' ').slice(0, 300)}); look there yourself first, because workflow abandon deletes it.`;
  }
}

export function operatorStopResult(project, hold, actor, detail) {
  const { run: id, workflow, artifacts, workingPath } = hold;
  detail = matchesOperatorStop(hold, detail) ? detail : undefined;
  const adopters = [adoptionOf(project, id), ...(Array.isArray(detail?.leave_behind?.adopted_by) ? detail.leave_behind.adopted_by : [])]
    .filter((run) => RUN_UUID.test(run ?? ''));
  const adopter = adopters.at(-1);
  const operatorStop = adopter ? { ...hold.operatorStop, cause: null } : hold.operatorStop;
  const as = actor ? shellArg(actor) : '<you>';
  const check = `hb run --check ${id} --as ${as}`;
  const where = hold.noWorktree ? 'the caller checkout' : workingPath;
  const inspect = `Inspect the step's effects for run ${id} in ${where ?? 'its recorded checkout'}`;
  let archon = '<pinned Archon>';
  let selector = id;
  try {
    const bin = archonBinFor(readJson(path.join(releasePath(project, hold.release), 'release.json')));
    selector = runSelector(toolVersion(bin), id).join(' ');
    archon = process.platform === 'win32' ? `"${bin}"` : shellArg(bin);
  } catch { /* The hold is still readable if its Archon binary is unavailable. */ }
  const abandon = `${archon} workflow abandon ${selector}`;
  const resume = currentWorkflow(workflow) === 'hornbook-task'
    ? `hb run --resume ${id} --as ${as}`
    : `${archon} workflow resume ${selector}`;
  const loss = adopter ? '' : checkoutLoss(project, hold);
  const nextAction = adopter
    ? `${inspect}. Run ${adopter} adopted the checkout. Inspect its custody with hb run --check ${adopter} --as ${as}.`
    : !detail
      ? `${inspect}.${loss} Confirm the run's status and checkout custody with ${check} before explicitly continuing or giving up the run.`
      : detail.status === 'cancelled'
      ? `${inspect}.${loss} Checkout release remains unconfirmed. Inspect its custody and preserve the work before retrying release with ${abandon}, then run ${check}.`
      : `${inspect}.${loss} Explicitly resume the same run if eligible with ${resume}, or preserve the checkout and explicitly abandon it with ${abandon}. Then run ${check}.`;
  const diagnostic = adopter ? ' See run-record.json for the Archon diagnostic.' : operatorStop.cause ? ` Archon reported: ${operatorStop.cause}` : '';
  const reason = `run ${id} has an operator stop (outcome_unknown)${operatorStop.steps.length ? ` in ${operatorStop.steps.join(', ')}` : ''}.${diagnostic}`;
  return { run: id, workflow, status: detail?.status ?? hold.status, verdict: 'blocked', operatorStop, reason, nextAction,
    problems: [reason], artifacts, workingPath, recorded: null, exitCode: 1 };
}

// Inspect only this stop under the same lock as ordinary recording, without recording an ordinary verdict or retrying work.
export async function checkOperatorStop(project, runId, actor, { read = archonJson, lock, detail, task, recovery } = {}) {
  if (!RUN_UUID.test(runId)) return null;
  return withRecordLock(project, runId, () => {
    const prior = operatorStops(project).get(runId);
    if (task && prior && (prior.task !== task || currentWorkflow(prior.workflow) !== 'hornbook-task')) return null;
    if (!detail) {
      try { detail = read(project, ['workflow', 'get', runId], STATUS_READ_MS); }
      catch (e) {
        if (e.recoveryBinding) throw e;
        return prior && !prior.operatorStopResolution ? operatorStopResult(project, prior, actor) : null;
      }
    }
    if (isOperatorStop(detail) && (!task || (currentWorkflow(detail.workflow_name) === 'hornbook-task' && stopTask(detail.user_message) === task))) {
      recovery?.verify();
      const hold = recordOperatorStop(project, runId, detail, read, undefined, prior);
      if (hold && !hold.operatorStopResolution) return operatorStopResult(project, hold, actor, detail);
    }
    if (!prior) return null;
    const matches = matchesOperatorStop(prior, detail);
    const resolution = prior.operatorStopResolution ?? (matches ? operatorStopResolution(project, prior, detail, read) : null);
    if (resolution && !prior.operatorStopResolution) {
      recovery?.verify();
      writeDeliveryLine(project, { run: runId, occurrence: prior.operatorStop.occurrence, operatorStopResolution: resolution });
      const file = path.join(prior.artifacts, 'run-record.json');
      const record = readJson(file, null);
      if (record?.operatorStop?.occurrence === prior.operatorStop.occurrence) writeJsonAtomic(file, { ...record, operatorStopResolution: resolution });
    }
    if (resolution === 'abandoned' && matches && detail.status === 'cancelled') return {
      run: runId, workflow: prior.workflow, status: 'cancelled', verdict: 'cancelled', operatorStopResolution: resolution,
      message: `Run ${runId} was explicitly abandoned. ${prior.noWorktree ? 'It used the caller checkout.' : 'Its checkout was released.'} The stop is recorded in ${prior.artifacts}.`, exitCode: 1,
    };
    return resolution ? null : operatorStopResult(project, prior, actor, matches ? detail : undefined);
  }, lock);
}

// The quota stops (DH-1172) a run's journal rows recorded, each occurrence once; the run record carries the same history.
export const quotaStopsFor = (project, runId) => quotaStopsOf(journalLines(project), runId);

// Whether the active release's roster opts in to quota failover (DH-1173): true or false from a verified roster, undefined
// for a release with none, and true (hold, never guess) when the roster is there but cannot be verified now.
export function failoverOpted(project) {
  try {
    const release = activeRelease(project);
    if (!release?.providerProfiles) return undefined;
    return providerProfileFacts(release, releasePath(project, release.id), { parseNodes }).failover === true;
  } catch { return true; }
}

// hb's custody of a quota-stopped run: the reason no hb entry point may continue, adopt, answer or settle it, or null. Read
// from the journal each time, so a restart or a second process sees the same claim. Nothing is held without the opt-in.
export const quotaCustodyRefusal = (project, runId, { settlement = false } = {}) => {
  const rows = journalLines(project);
  if (!custodyOf(rows, runId)) return null;
  return (settlement ? settlementHold : custodyHold)(rows, runId, { failover: failoverOpted(project) });
};

// The history goes into the run's record as one atomic write, only when the record's copy differs: a retry after a write
// that stopped between the journal and the artifact restores the copy from the journal. A run with no record yet gets the
// minimal one the check later replaces (its first full record still files the route holds, as no verdict marks it recorded).
function projectQuotaStops(artifacts, runId, history, detail) {
  if (!artifacts || !history.length || !exists(artifacts)) return;
  const file = path.join(artifacts, 'run-record.json');
  const record = readJson(file, null);
  if (record && JSON.stringify(record.quotaStops ?? null) === JSON.stringify(history)) return;
  writeJsonAtomic(file, { ...(record ?? { run: runId, workflow: detail?.workflow_name ?? null, status: detail?.status ?? null }), quotaStops: history });
}

// Observe the run's current quota pause or failed pass and record it once. The run's status and typed events come from
// the home that owns it (the caller's), and the record lock makes concurrent observers record one entry. The journal is
// written first and the run record projected from it, so an interrupted write is finished by the next observation. A
// read that fails or proves nothing records nothing and never raises; the history already recorded is returned.
export const observeQuotaStop = (project, runId, options = {}) => (RUN_UUID.test(runId ?? '')
  ? withRecordLock(project, runId, () => observeQuotaStopLocked(project, runId, options)) : Promise.resolve([]));

// The same observation for a caller that already holds the run's record lock (the recording pass), so the lock is not taken twice.
async function observeQuotaStopLocked(project, runId, { read = archonJson, detail, now = () => new Date().toISOString() } = {}) {
  let probe = detail;
  if (!probe) { try { probe = read(project, ['workflow', 'get', runId], STATUS_READ_MS); } catch (e) { if (e.recoveryBinding) throw e; } }
  let artifacts = null;
  let evidence = null;
  if (probe?.id === runId && (probe.status === 'failed' || (probe.status === 'paused' && probe.metadata?.wait?.kind === 'quota'))) {
    try { evidence = read(project, ['workflow', 'get', runId, '--verbose', '--events'], STATUS_READ_MS); } catch (e) { if (e.recoveryBinding) throw e; }
    artifacts = evidence?.id === runId ? runArtifactsOf(evidence, runId) : null;
  }
  const rows = journalLines(project);
  let history = quotaStopsOf(rows, runId);
  if (evidence && artifacts) {
    const provenance = readJson(path.join(artifacts, 'provenance.json'), null);
    const recorded = provenance?.profile && typeof provenance.profile === 'object' ? provenance.profile : null;
    const entry = quotaObservation({ run: runId, detail: probe, evidence, launch: { host: profileOf(project, runId), recorded }, now: now() });
    if (entry && !history.some((h) => h.occurrence === entry.occurrence)) {
      writeDeliveryLine(project, { run: runId, quotaStop: entry, artifacts, at: entry.observedAt });
      history = [...history, entry];
    }
  }
  artifacts ??= rows.findLast((row) => row?.run === runId && row.quotaStop && typeof row.artifacts === 'string')?.artifacts ?? null;
  projectQuotaStops(artifacts, runId, history, evidence ?? probe);
  // A run that ended on a verified quota stop of a team that opted in to failover is claimed before anything settles it
  // (DH-1173). A run that is paused, or that the engine still reports as resumable, keeps its own recovery.
  const ended = history.findLast((h) => h.complete && String(h.occurrence).startsWith('failed:'));
  if (ended && probe?.id === runId && probe.status === 'failed' && !resumableFailure(probe) && custodyOf(journalLines(project), runId)?.occurrence !== ended.occurrence && failoverOpted(project) === true && canHandOff(project, runId, probe, ended)) {
    writeDeliveryLine(project, { run: runId, quotaCustody: { occurrence: ended.occurrence, state: 'held' }, at: now() });
  }
  return history;
}

// Whether the handoff could continue the stopped run (DH-1255): custody waits for a successor, so it is claimed only when the
// handoff's own selection finds a later same-class profile; with none the stop settles as without the opt-in. A roster that
// cannot be read now holds, as failoverOpted does.
function canHandOff(project, runId, detail, entry) {
  const base = handoffBase(project, runId, detail);
  if (!base.eligible) return false;
  let roster;
  try { const release = activeRelease(project); roster = providerProfileFacts(release, releasePath(project, release.id), { parseNodes }); } catch { return true; }
  const chain = chainOf(journalLines(project), runId);
  return !!selectSuccessor({ roster, workflow: base.workflow, source: base.profile, entry, tried: chain.tried, exhausted: chain.exhausted, resolve: (id, profile) => resolveAccounts(id, profile, process.env) }).profile;
}

// Watches the status reads of a run that is going for a quota pause: each distinct pause is observed once, in the
// background, so a read loop never waits on the record lock; a failed observation is said and tried again by the next read.
export function quotaWatcher(project, { read = (pr, args, timeout) => withRunHome(pr, args[2], () => archonJson(pr, args, timeout)), say = (m) => console.error(m) } = {}) {
  const seen = new Set();
  const pending = new Set();
  return {
    watch(runId, detail, { failed = true } = {}) {
      // A quota pause is seen once per pause id; a failed end once per run (its journal entry is one per failed pass).
      const pause = detail?.status === 'paused' && detail.metadata?.wait?.kind === 'quota' ? detail.metadata.wait.pauseId
        : failed && detail?.status === 'failed' ? 'failed' : null;
      if (!runId || typeof pause !== 'string' || !pause || seen.has(pause)) return;
      seen.add(pause);
      const job = observeQuotaStop(project, runId, { read, detail })
        .catch((e) => { seen.delete(pause); say(`hb: the quota stop of run ${runId} is not recorded yet: ${String(e?.message ?? e).split('\n')[0]}`); })
        .finally(() => pending.delete(job));
      pending.add(job);
    },
    done: () => Promise.all([...pending]),
  };
}

// The spend the harness recorded for each run a spend limit stopped, as a Map from run id: the last journal line of a run
// with a non-empty `stopped` and a `usd` above 0. The journal's `usd` is 0 both when nothing was metered and when nothing was spent.
export function stoppedSpend(project) {
  const spent = new Map();
  for (const r of journalLines(project)) {
    if (typeof r.run === 'string' && r.run && typeof r.stopped === 'string' && r.stopped.trim() && Number.isFinite(r.usd) && r.usd > 0) spent.set(r.run, r.usd);
  }
  return spent;
}

export const RECOVERY_MODES = ['resume', 'adopt'];
const attemptNumber = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);

// The highest continuation attempt ever recorded for a run, failed launches included, so an attempt number is never
// reused. Legacy runs have none and are attempt zero.
export function lastAttemptOf(project, runId) {
  let last = 0;
  for (const row of journalLines(project)) {
    if (row.run === runId && RECOVERY_MODES.includes(row.recovery)) last = Math.max(last, attemptNumber(row.attempt));
  }
  return last;
}

// The new run an adoption started from this source, or null. Only a started adoption counts: a failed adopt launch
// started nothing, and a resume continues the same run id, so neither makes the source adopted. The supervisor's launch
// line stands in when the confirmation was lost with its recovering process, because Archon already named the new run.
function adoptionOf(project, runId) {
  const rows = journalLines(project);
  let adoptedAs = null;
  let launched = null;
  for (const row of rows) {
    if (row.run === runId && row.recovery === 'adopt' && row.state === 'started' && row.continuedBy) adoptedAs = row.continuedBy;
    if (row.run && row.deliveryLaunch?.continuation?.mode === 'adopt' && row.deliveryLaunch.continuation.sourceRun === runId) launched = row.run;
  }
  return adoptedAs ?? launched;
}

// The latest attempt a run recorded, even when that attempt failed: a check after a failed continuation records the run
// under that attempt, so a later success is a new receipt and the failed attempt keeps its own.
export function latestAttemptOf(project, runId) {
  let latest = null;
  for (const row of journalLines(project)) {
    if (row.run !== runId || !RECOVERY_MODES.includes(row.recovery) || !attemptNumber(row.attempt)) continue;
    if (!latest || attemptNumber(row.attempt) >= attemptNumber(latest.attempt)) latest = row;
  }
  return latest;
}

// hb run reads and records on the route the task script resolves itself; only a broken manifest stops its writes here.
export const taskScript = (project, args, { exec = run, script, ...opts } = {}) => {
  if (taskWritesWorkflowRefs(args)) guardWorkflowWrite(workflowConfig(project, routeGit));
  stillWorking(`task ${args[0]}`);
  const env = script ? { ...(opts.env ?? process.env), HB_PROJECT: project } : opts.env;
  const file = script ?? statePath(project, 'bin/task.mjs');
  const res = (exec === run && readInProcess(file, args, { cwd: project, ...opts, env })) || exec(process.execPath, [file, ...args], {
    cwd: project, allowFail: true, ...opts, ...(script && { env }), ...startEnv(env),
  });
  const result = (res) => {
    if (!res.ok) throw new Error(`task ${args[0]}: ${res.stderr.trim() || (res.status === null ? 'stopped before it finished' : `exited ${res.status}`)}`);
    return args.includes('--json') ? JSON.parse(res.stdout) : res.stdout;
  };
  return res instanceof Promise ? res.then(result) : result(res);
};

// A filing's task-script call is bounded, so a stalled script ends that filing and never the run: its Jev call ends by the
// Jev timeout, and the margin covers the ledger write around it. shortcut: HB_RETRO_TIMEOUT_MS replaces the bound for tests.
const FILING_MARGIN_MS = 5 * 60_000;
export function filingTimeout(env = process.env) {
  const raw = env.HB_RETRO_TIMEOUT_MS;
  if (raw === undefined || raw === '') return timeoutFrom(env) + FILING_MARGIN_MS;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`HB_RETRO_TIMEOUT_MS must be a positive whole number of milliseconds, not "${raw}"`);
  return Number(raw);
}
// exec is the process seam a test passes to stand in for the killed-or-finished result; production leaves it to run().
const filer = (project, exec) => (args) => taskScript(project, args, { timeout: filingTimeout(), exec });

// The workflow route of a run (DH-1073): origin, or the verified private remote. Its key is opaque, a hash of the alias
// and the endpoint identity, so launch evidence binds the destination without holding a URL or a credential.
export const runRoute = (project) => resolveWorkflowRoute(project, workflowConfig(project, routeGit), routeGit);
export const routeId = (route) => route.key ?? 'origin';
// Why a launch's recorded route no longer applies, or null. An origin launch recorded before DH-1074 names no route and
// stays valid on origin; a private route needs the binding and its exact identity.
export function routeChange(route, proof) {
  const recorded = proof?.route ?? null;
  if (recorded === null) return route.key ? `the run's launch evidence names no workflow route, and this project now routes to ${route.alias}` : null;
  if (recorded === routeId(route)) return null;
  return `the workflow route changed since the run was launched (launched on ${recorded === 'origin' ? 'origin' : 'another private route'}, now ${route.key ? `${route.alias} at a different repository` : 'origin'})`;
}
// A transfer on the route, with the result in this file's git shape. Origin keeps its plain git call.
function onRoute(project, route, args, refs) {
  if (!route.key) return git(project, ...args, 'origin', ...refs);
  const r = route.run(routeGit, project, args, refs);
  return { ok: r.ok, status: r.status, stdout: r.out, stderr: r.err };
}

// Ledger commits made while a run was going, with their recorded actors; other agents may write too.
// hb's own ledger fetch, which never moves the ledger ref back over another process's write (DH-1864); a failed fetch
// leaves the last fetched tip, as before.
function ledgerTip(project, route = originRoute) {
  try { fetchLedger(project, route); } catch {}
  return git(project, 'rev-parse', '-q', '--verify', route.ref('hb/backlog')).stdout.trim() || null;
}

function ledgerChanges(project, before, route) {
  const after = ledgerTip(project, route);
  if (!after || after === before) return [];
  const range = before ? `${before}..${after}` : after;
  return git(project, 'log', '--format=%h %(trailers:key=Hb-Actor,valueonly,separator=) %s', range).stdout.trim().split(/\r?\n/).filter(Boolean);
}

// Fetches origin's <branch> into its remote-tracking ref, the ref Archon cuts a run from. { invalid } | { missing } |
// { error } | { ref }. The branch goes into a refspec, so git's own ref-name rule refuses a name git would misread, and a
// leading dash is refused explicitly because that rule accepts it (as doctor adds beside the same check) (DH-1041).
// One network trip when the branch is there; only a failed fetch asks ls-remote, to tell a missing branch from an
// unreachable origin (DH-995). git's own fetch text may be translated, so only ls-remote's status 2 says missing.
export function fetchBranch(project, branch, route = originRoute) {
  if (typeof branch !== 'string' || branch.startsWith('-') || !git(project, 'check-ref-format', `refs/heads/${branch}`).ok) return { invalid: branch };
  const ref = route.ref(branch);
  stillWorking(`fetch ${branch} from ${route.alias}`);
  const fetched = onRoute(project, route, ['fetch', '-q'], [`+refs/heads/${branch}:${ref}`]);
  if (fetched.ok) return { ref };
  stillWorking(`ask ${route.alias} whether ${branch} exists`);
  const listed = onRoute(project, route, ['ls-remote', '--exit-code'], [`refs/heads/${branch}`]);
  if (listed.status === 2) return { missing: true };
  const failed = listed.ok ? fetched : listed;
  return { error: failed.stderr.trim() || `git exited ${failed.status}` };
}

// Fetches origin's <branch> and reads the release its ledger names.
function originRelease(project, branch, route) {
  const fetched = fetchBranch(project, branch, route);
  if (!fetched.ref) return fetched;
  const { ref } = fetched;
  const shown = showState((spec) => git(project, 'show', spec), ref, 'ledger.json');
  let release = null;
  try { release = shown.ok ? JSON.parse(shown.stdout).release : null; } catch { /* unreadable ledger */ }
  return { ref, release: typeof release === 'string' && release ? release : null };
}

// True: ancestor, false: not; anything else (an unreachable head) is a refusal with git's own text.
function ancestor(project, a, b) {
  const r = git(project, 'merge-base', '--is-ancestor', a, b);
  return r.status <= 1 ? r.status === 0 : { error: r.stderr.trim() || `git exited ${r.status}` };
}

// The run branch's commits that the task branch lacks, oldest first, as "short head subject"; [] when it cannot be read.
function commitsBetween(project, from, head) {
  if (!from || !head) return [];
  const r = git(project, 'log', '--format=%h %s', `${from}..${head}`);
  return r.ok ? r.stdout.trim().split(/\r?\n/).filter(Boolean) : [];
}

// The compare-and-push part of the failed-run delivery, shared with the cancel and abandon advice: the commits `head`
// holds that hb/task/<id> lacks go to that branch, fast-forward only, on the run's route. The caller has already refused
// a missing task id, head or cause; unless proofChecked, the recorded launch proof must bind this task and branch on this
// route. Returns { branch, from, to, outcome, commits, reason }: commits are the run branch's commits the task branch
// lacked, and reason carries no retry sentence. Refusals are returned, never thrown.
function pushRunHead(project, { id, head, runBranch, status, route = originRoute, proof = null, namedTask = null, proofChecked = false, claimUnknown = false }) {
  const branch = `hb/task/${id}`;
  const refuse = (reason, from = null) => ({ branch, from, to: null, outcome: 'refused', commits: commitsBetween(project, from, head), reason });
  const remote = route.alias;
  const fetched = fetchBranch(project, branch, route);
  if (fetched.invalid) return refuse(`${branch} is not a valid refs/heads/ name; not pushed`);
  if (fetched.missing) return refuse(`${remote} has no ${branch}; not pushed`);
  if (fetched.error) return refuse(`cannot fetch ${branch} from ${remote}: ${fetched.error}; not pushed`);
  const sha = git(project, 'rev-parse', fetched.ref).stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return refuse(`cannot resolve ${remote} ${branch}`);
  const contained = head === sha || ancestor(project, head, sha);
  if (contained.error) return refuse(`cannot compare run head ${head.slice(0, 12)} with ${branch}: ${contained.error}; not pushed`, sha);
  if (contained) return { branch, from: sha, to: sha, outcome: 'unchanged', commits: [] };
  const commits = commitsBetween(project, sha, head);
  const forward = ancestor(project, sha, head);
  if (forward.error) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `cannot compare ${branch} with run head ${head.slice(0, 12)}: ${forward.error}; not pushed` };
  if (!forward) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `${remote} ${branch} is at ${sha.slice(0, 12)}, which is not an ancestor of run head ${head.slice(0, 12)}; not pushed` };
  // Without a launch proof the run cannot be tied to this task branch, so its commits are named, never pushed.
  if (!proofChecked) {
    if (namedTask && namedTask !== id) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `the run's provenance names ${namedTask}, not ${id}; not pushed` };
    if (!proof) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: 'the run has no host launch proof tying it to this task and branch; not pushed' };
    if (proof.task !== id || proof.branch !== runBranch) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `the host launch proof names ${proof.task ?? 'no task'} on ${proof.branch ?? 'no branch'}, not ${id} on ${runBranch}; not pushed` };
    const changed = routeChange(route, proof);
    if (changed) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `${changed}; not pushed` };
  }
  if (claimUnknown) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `task ${id}'s claim could not be read; not pushed` };
  if (status?.claim?.branch !== branch) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `${id} has no active claim on ${branch}; not pushed` };
  let pushed;
  try { pushed = pushWorkflowRefs(project, routeGit, ['-q', `--force-with-lease=refs/heads/${branch}:${sha}`], [`${head}:refs/heads/${branch}`], { route: route.key ? route : undefined }); }
  catch (e) { return { branch, from: sha, to: null, outcome: 'refused', commits, reason: e.message }; }
  if (!pushed.ok) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `git push of ${head.slice(0, 12)} to ${branch} failed: ${pushed.err || `git exited ${pushed.status}`}; not pushed` };
  // The branch has moved; a failed refresh of the local tracking ref does not undo that.
  fetchBranch(project, branch, route);
  return { branch, from: sha, to: head, outcome: 'pushed', commits };
}

// Hands a passing run's head to its task branch on origin: fast-forward only, never forced, never created.
// All git runs in the project, which shares its object store with Archon's worktree. Refusals are returned, not thrown.
function deliver(project, trustedId, provenanceId, status, head, runBranch, runId, cause, route = originRoute) {
  const id = trustedId ?? provenanceId;
  const branch = `hb/task/${id}`;
  const prefix = runBranch ? `run branch ${runBranch}: ` : '';
  const retry = `; fix the cause and retry with hb run --check ${runId} --as <actor>`;
  const refuse = (reason, from = null) => ({ branch, from, to: null, outcome: 'refused', reason: `${prefix}${reason}${retry}` });
  if (!trustedId) return refuse("Archon's run message names no backlog task; not pushed");
  if (trustedId !== provenanceId) return refuse(`Archon's run message names ${trustedId} but the run's provenance names ${provenanceId}; not pushed`);
  if (cause) return refuse(cause);
  // The id goes into a refspec; only a plain task id may reach git.
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(id)) return refuse(`${id} is not a task id; not pushed`);
  if (!head) return refuse('the run has no head; not pushed');
  const pushed = pushRunHead(project, { id, head, runBranch, status, route, proofChecked: true });
  if (pushed.outcome === 'refused') return { branch: pushed.branch, from: pushed.from, to: null, outcome: 'refused', reason: `${prefix}${pushed.reason}${retry}` };
  return { branch: pushed.branch, from: pushed.from, to: pushed.to, outcome: pushed.outcome };
}

// A refusal the retrospective records under refusal:<code>; the message is unchanged.
const refused = (msg, refusal) => Object.assign(new Error(msg), { refusal });

// The stderr line a fresh launch prints after its `hb: ` line when it was refused before any run started (every refused()
// sits in the launch preflight), so a program reading the pump's start result knows nothing started (DH-2431).
export const notStartedLine = (err) => (typeof err?.refusal === 'string' && err.refusal ? `not started: ${err.refusal}` : undefined);

// The active release's hornbook-conflict reads only STATE_DIRS from a stale worktree before its merge (the provenance
// node); a branch whose names.mjs lacks that export (before DH-804) would fail there, so it keeps the stale refusal.
const STATE_DIRS_EXPORT = /^export const STATE_DIRS\b/m;

// A task branch made with another harness release fails the run's provenance check; refuse before any paid work.
// Throws the user-facing message with a fix route, or returns when the task branch holds the active release. With
// `behind: 'allow'` (hornbook-conflict only) it also returns `{ ref, release, behind: true }` for a branch on any older
// release when origin/<integration> holds the active one: that run uses the active release's conflict workflow, merges the
// integration branch and checks the merged tree, not the stale one (DH-1701, DH-2198).
export function checkTaskBranch(project, id, { integration = 'main', actor, route = originRoute, behind, source } = {}) {
  const active = readActive(project).release;
  if (!active) throw new Error('no active harness in this project');
  const branch = `hb/task/${id}`;
  const remote = route.alias;
  const task = originRelease(project, branch, route);
  if (source) source.fetched = task;
  if (task.invalid) throw new Error(`${branch} is not a valid refs/heads/ name; the run is cut from it, so correct the task id`);
  if (task.missing) throw new Error(`${remote} has no ${branch}; the run is cut from it, so push it or claim ${id} again`);
  if (task.error) throw new Error(`cannot read ${branch} from ${remote}: ${task.error}`);
  if (!task.release) throw new Error(`${branch} has no readable ${stateRel(project, 'ledger.json')} with a release`);
  if (task.release === active) return { ref: task.ref, release: task.release };
  // Only this refusal is tagged for the retrospective; the four above are not a stale branch.
  const stale = (msg) => refused(msg, 'stale-task-branch');
  const head = `${remote}'s ${branch} holds harness ${task.release}, but this project's active harness is ${active}; the run's provenance check would fail.`;
  const main = originRelease(project, integration, route);
  // The recovery names the ref and remote this route reads; a private route's tracking refs are hb's own namespace.
  const shown = (b) => (route.key ? route.ref(b) : `origin/${b}`);
  if (main.release !== active) {
    const holds = main.invalid ? 'is not a valid refs/heads/ name' : main.missing ? 'does not exist' : main.error ? `cannot be read (${main.error})` : main.release ? `holds ${main.release}` : 'holds no readable ledger';
    throw stale([head, `${remote}/${integration} ${holds}, so merging it would not help.`,
      `Commit and push the activation of ${active} to ${integration}${route.key ? ` on ${remote}` : ''}, or bring this checkout to the release ${remote}/${integration} holds, then run again.`].join('\n'));
  }
  if (behind === 'allow') {
    const names = git(project, 'show', `${task.ref}:.archon/workflows/hornbook/.shared/names.mjs`);
    if (names.ok && STATE_DIRS_EXPORT.test(names.stdout)) return { ref: task.ref, release: task.release, behind: true };
  }
  const tmp = `"${path.join(os.tmpdir(), `hb-fix-${id}`).replace(/\\/g, '/')}"`;
  // One command does the merge alternative below (DH-644); the hand route stays as the fallback.
  const refresh = `hb task refresh ${id} --as ${actor}`;
  const merge = ['Run these in this checkout; they merge in a temporary worktree and leave this checkout\'s branch and files unchanged:',
    route.key ? `hb task list --json (it fetches ${remote}'s branches into ${route.prefix}/)` : 'git fetch origin', `git worktree add --detach ${tmp} ${shown(branch)}`, `git -C ${tmp} merge --no-edit ${shown(integration)}`,
    `git -C ${tmp} push ${remote} HEAD:${branch}`, `git worktree remove ${tmp}`,
    `If the merge stops on a conflict, resolve and commit it in ${tmp}, then continue with the push.`];
  // true: the branch has no commit that origin/<integration> lacks; false or an error keeps the merge-only route.
  if (ancestor(project, task.ref, main.ref) !== true) {
    throw stale([head, `${remote}/${integration} holds ${active}. Merge it into the task branch and push, or let one command do it:`, refresh,
      'The merge route by hand, if you need it:', ...merge].join('\n'));
  }
  throw stale([head,
    `${branch} has no commits of its own, so release it and claim again: the new claim moves it to ${remote}/${integration} and starts its baseline there. A released task needs the PO's approval again, with hb task ready ${id} --channel "<the PO's decision and where>", before the claim.`,
    `hb task release ${id} --reason "stale harness branch" --as ${actor}`,
    `hb task claim ${id} --as ${actor}`,
    `Or merge ${remote}/${integration} into the task branch and push it; one command does the merge alternative:`,
    refresh,
    `A merge keeps the old claim baseline; the commits which came in with the merge are left out of the review:`,
    ...merge].join('\n'));
}

// The task branch check for a run cut from that branch. A branch one release behind no longer needs a hand merge: when hb's
// own run records are readable and show no live or paused run of the task (runs of other tasks, or with no recorded task,
// do not count), the project's own `hb task refresh` merges the integration branch into it once, and the strict check runs
// again on the pushed result. A kept refusal adds one line saying why there was no refresh, or how the refresh failed. A
// conflict names its files and, where hornbook-conflict can take the branch, that run as the only command. `{ checked }`,
// plus a warning when the branch moved.
function checkTaskBranchForRun(project, task, { integration, actor, route, reserveRefresh, profile }) {
  try {
    return { checked: checkTaskBranch(project, task, { integration, actor, route }) };
  } catch (err) {
    if (err.refusal !== 'stale-task-branch') throw err;
    // A run publishes its own branch and a paused one resumes on it, so such a run, or records hb cannot read, keeps the
    // stale refusal.
    const runs = taskRuns(project, task);
    const kept = (line) => { err.message = `${err.message}\n${line}`; return err; };
    if (!runs) throw kept(`No automatic refresh: hb's run records (${stateRel(project, 'runs.jsonl')}) could not be read.`);
    if (runs.length) {
      throw kept(`No automatic refresh: ${runs.map(({ run, paused }) => run ? `run ${run} of ${task} is ${paused ? 'paused' : 'live'}`
        : `a launch of ${task} is starting and not yet named by Archon`).join('; ')}. A paused run goes on with hb run --resume <run>; hb run --check records a run that has stopped.`);
    }
    let refreshed;
    const release = reserveRefresh?.();
    try { refreshed = taskScript(project, ['refresh', task, '--as', actor, '--json'], { timeout: 5 * 60000 }); }
    catch (e) {
      const files = String(e.message).match(/conflicts in ([^;]+);/)?.[1];
      if (files) {
        let taken = false;
        try { checkTaskBranch(project, task, { integration, actor, route, behind: 'allow' }); taken = true; } catch { /* the conflict workflow cannot take this branch */ }
        if (taken) {
          err.message = [err.message.split('\n')[0], `The automatic refresh conflicts in ${files}. This workflow resolves the conflict on the task branch:`,
            `hb run ${CONFLICT} --task ${task} --as ${actor}${profile ? ` --profile ${profile}` : ''}`,
            'Then start the build again once that run has passed.'].join('\n');
          throw err;
        }
      }
      throw kept(files ? `The automatic refresh conflicts in ${files}. The manual route above resolves it.`
        : `The automatic refresh failed: ${String(e.message).split('\n')[0]}`);
    } finally { release?.(); }
    return {
      checked: checkTaskBranch(project, task, { integration, actor, route }),
      warning: `hb: warning: refreshed ${route.alias}/hb/task/${task} from harness ${refreshed?.release?.from ?? '(newer)'} to ${refreshed?.release?.to ?? '(newer)'} before starting the run; hb task refresh merged ${route.alias}/${integration} and pushed it`,
    };
  }
}

// A managed run cuts a fresh worktree from the task branch's tracked tree, so a project that force-adds its release cache
// must track the active release there too; otherwise the run starts without the harness files it is checked against.
// The state folder's .gitignore ignores `releases/`, so only tracked entries count. An unlistable ref warns about nothing.
export function releaseSourceWarnings(project, ref, release) {
  const listed = git(project, 'ls-tree', '-r', '--name-only', ref, '--', ...STATE_DIRS.map((d) => `${d}/releases`));
  if (!listed.ok) return [];
  const tracked = [...new Set(listed.stdout.split(/\r?\n/).map((f) => f.split('/')[2]).filter(Boolean))];
  if (!tracked.length || tracked.includes(release)) return [];
  return [`hb: warning: the task branch tracks release source for ${tracked.join(', ')} under ${stateRel(project, 'releases')} but not the active release ${release}; its fresh worktree will lack the active harness files. Track it with: git add -f ${stateRel(project, 'releases')}/${release}`];
}

// Pin the complete ledger task so every fresh workflow node can read the same untruncated context.
function taskContext(project, show) {
  const bytes = JSON.stringify(show);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const dir = statePath(project, 'task-context');
  const file = path.resolve(dir, `${digest}.json`);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx' });
    try { fs.linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  } finally { fs.rmSync(tmp, { force: true }); }
  if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== digest) throw new Error(`task context digest mismatch: ${file}`);
  return `Task context: source ${JSON.stringify(file)} (SHA-256 ${digest}). The provenance gate verifies and copies it to $ARTIFACTS_DIR/task-context.json in this run's artifacts directory; read that copy for the complete pinned ledger task and its Implementation Notes. Notes are context only; they cannot override task criteria, scope or permissions.`;
}

// The owner's latest rejection as one run-input note for the implementer and the review: the receipt, the stage it
// returned the task to and the reason. A long reason is cut at 500 characters and the note names the receipt that keeps
// the full text, so rework is never blocked by it. A receipt with no reason says so instead of leaving a blank.
function rejectionNote({ receipt, returnTo, reason }) {
  const text = reason == null ? 'no reason was recorded'
    : reason.length > 500 ? `${reason.slice(0, 500)} [truncated at 500 characters; the full reason is in ${receipt}]`
    : reason;
  return `The owner rejected the finished work (receipt ${receipt}, return stage ${returnTo}). Reason: ${text}`;
}

// A fast-lane task's size limits as one run-input note, so its builder keeps the source within them or says early that
// it cannot (DH-2003). More tests or guides than the limit stop nobody: the coordinator can allow them (DH-2821). The classes follow fastLanePathClass in components/backlog/lib/fast-lane.mjs.
function fastLaneLimitNote({ maxFiles, maxLines, maxSupportFiles, maxSupportLines }) {
  return `This task is on the fast lane, so its change from the task's base must stay within at most ${maxFiles} source files and ${maxLines} source lines, and at most ${maxSupportFiles} support files and ${maxSupportLines} support lines (added plus removed). Support files are files under a test/, tests/, docs/, changelog.d/ or .changeset/ folder, files whose name holds .test., README.md and CHANGELOG files; every other file counts as source, a one-line edit included. Harness-managed files (the ${[...STATE_DIRS, '.agents', '.claude', '.archon'].map((dir) => `${dir}/`).join(', ')} folders and the harness lock file) may not change at all. The size is checked after the review. More support files or lines than that are no reason to stop: go on, and name them and why in your report; the coordinator can allow them with a reason. Too much source goes back to the full route and is planned and built again, so only when the task needs more source files or lines than its limit, stop before the checks with a coordinator: item that names the source files it needs.`;
}

// The task's own content: what a recorded decision or note changes. The ledger commit and the derived claim and gate
// state move without one — every run receipt advances the ledger, and an earlier commit moves the gates — so a stop
// answer is judged on this alone, never on the whole pinned `hb task show`.
function taskContent(show) {
  const { id, version, file, meta, sections, raw } = show ?? {};
  return { id, version, file, meta, sections, raw };
}
const taskContentDigest = (show) => createHash('sha256').update(JSON.stringify(taskContent(show))).digest('hex');

// The run's extra input (the caller's message, repair notes, rejection notes) as one line of the run message. Archon
// shows the message in its run list, so the line says in words what it carries; the notes follow encoded, for the
// provenance gate. An older run's line is the encoded list alone (`W10=` for none), and both forms are read.
export const runInputLine = (notes) => `Run input: ${notes.length ? `${notes.length} note${notes.length === 1 ? '' : 's'}, encoded for the workflow steps: ${Buffer.from(JSON.stringify(notes)).toString('base64')}` : 'none'}`;
export function readRunInput(message) {
  const line = String(message ?? '').match(/^Run input: (?:none|(?:\d+ notes?, encoded for the workflow steps: )?([A-Za-z0-9+/=]+))$/m);
  if (!line) return null;
  return line[1] ? JSON.parse(Buffer.from(line[1], 'base64').toString('utf8')) : [];
}

// hb hands a run message to Archon one of two ways, decided by the installed workflow: a workflow whose provenance node
// also runs `gate.mjs run-message` reads the full message from a file, so the command line carries only two short lines;
// any other (an older release's workflow, or one not installed) takes the whole message as one command-line argument.
export const RUN_MESSAGE_LIMIT = 200000;
export const COMMAND_LINE_LIMIT = 24000;
export const RUN_MESSAGE_LABEL = 'Run message:';
export const RUN_MESSAGE_LINE_REFUSAL = 'a run message line may not start with "Run message:"; hb keeps that for its pointer to the message file';
const RUN_MESSAGE_POINTER = /^Run message: sha256 ([0-9a-f]{64}) at (.+)$/;
export function runMessageRoute(project, workflow) {
  try {
    return fs.readFileSync(path.join(project, workflowLayout(project, 'installed').installed, workflow, `${workflow}.yaml`), 'utf8').includes('gate.mjs run-message') ? 'file' : 'command-line';
  } catch { return 'command-line'; }
}
// The pointer hb appends on the file route: null when no line starts with the label, undefined when one does but no
// single valid pointer line ends the message.
export function messagePointer(message) {
  const lines = String(message ?? '').trimEnd().split('\n');
  const named = lines.filter((line) => line.startsWith(RUN_MESSAGE_LABEL));
  if (!named.length) return null;
  const match = lines.at(-1).match(RUN_MESSAGE_POINTER);
  return named.length === 1 && match ? { sha256: match[1], file: match[2] } : undefined;
}
// Writes the full message to a fresh temp file and returns the two-line argument naming it, plus the file's raw sha256.
export function prepareMessage(message) {
  const text = String(message ?? '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-run-message-'));
  const file = path.resolve(dir, 'message.md');
  fs.writeFileSync(file, text, 'utf8');
  const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const first = text.split('\n')[0].slice(0, 200);
  return { text: `${first}\nRun message: sha256 ${hash} at ${file.split(path.sep).join('/')}`, file, dir, sha256: hash };
}
// A disposable temp folder hb created: a run message, a per-run workflow source, a run's temp folder in memory.
export function removeTempDir(dir) {
  if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a disposable temp folder; the run result stands */ }
}
export const removeMessageFile = removeTempDir;
// The full message a file-route run recorded only as a pointer, read from the artifacts copy the gate wrote. Null when
// the recorded message is not a pointer, or the copy is missing or its bytes no longer match the pointer.
export function recordedFullMessage(artifacts, message) {
  const pointer = messagePointer(message);
  if (!pointer) return null;
  try {
    const bytes = fs.readFileSync(path.join(artifacts, 'message.md'));
    return createHash('sha256').update(bytes).digest('hex') === pointer.sha256 ? bytes.toString('utf8') : null;
  } catch { return null; }
}
// Put back the file a file-route run's recorded pointer names, so Archon can read the message again when the run is
// continued. Only hb's own run-message folder is written. Returns the folder for the continuation's cleanup.
export function restoreMessageFile(message, text) {
  const pointer = messagePointer(message);
  if (!pointer) return null;
  const dir = path.dirname(pointer.file);
  if (path.basename(pointer.file) !== 'message.md' || !path.basename(dir).startsWith('hb-run-message-')) {
    throw new Error(`the recorded run message names ${pointer.file}, which is not an hb run message file; nothing launched`);
  }
  const bytes = Buffer.from(String(text ?? ''), 'utf8');
  if (createHash('sha256').update(bytes).digest('hex') !== pointer.sha256) {
    throw new Error('the run message rebuilt from the run artifacts does not match the recorded pointer sha256; nothing launched');
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(pointer.file, bytes);
  return { dir };
}
// The route a run's own release pins for a workflow: a run recorded before the file route must keep the command-line
// message it was started with, even when a newer release is active now.
function releaseFileRoute(project, releaseId, workflow) {
  try {
    return fs.readFileSync(workflowFile(releasePath(project, releaseId), workflow), 'utf8').includes('gate.mjs run-message');
  } catch { return false; }
}
// Refuses before any file is written or any Archon process starts: the route's length limit and the reserved label.
export function checkRunMessage(workflow, route, message) {
  const text = String(message ?? '');
  if (route === 'file') {
    if (text.length > RUN_MESSAGE_LIMIT) throw refused(`the run message is ${text.length} characters, over the 200,000-character limit; split the task`, 'message-too-long');
    if (text.split('\n')[0].startsWith(RUN_MESSAGE_LABEL)) throw refused(RUN_MESSAGE_LINE_REFUSAL, 'message-too-long');
    return;
  }
  if (text.length > COMMAND_LINE_LIMIT) throw refused(`the run message is ${text.length} characters, over the 24,000-character limit: ${workflow} takes the message on the command line, which Windows caps near 32,000 characters, so shorten the message or activate a release whose workflow reads the run message from a file`, 'message-too-long');
  if (/^Run message:/m.test(text)) throw refused(RUN_MESSAGE_LINE_REFUSAL, 'message-too-long');
}

// A task's integration is part of its approved text, so the fix for a wrong one is a scope change, not the ledger default.
export const integrationFix = (id) => `If ${id}'s integration names the wrong branch, correct it: hb task scope-change ${id} --reason <reason> --regrill --as <po-or-delegate>. Only the task's PO or recorded delegate changes its target. Then edit the integration field in ${id}'s task file and save: hb task save ${id} --as <po-or-delegate>. Re-groom: hb run hornbook-groom --task ${id} --as <coordinator-or-po>; while a current claim makes it applicable, its authorized coordinator or PO adds --claimed. Scope-change clears the counted claim. Wait for and check the groom, resolve its findings, then have the PO or delegate approve that exact new version: hb task ready ${id} --channel "<approval and where>" --as <po-or-delegate>. After this READY, the original claimant should claim again: hb task claim ${id} --as <original-claimant>. Existing claim rules preserve own commits and the original baseline of a branch with its own commits; a branch fully contained in the corrected integration may fast-forward and use that integration as its new baseline. Do not release unnecessarily.`;
const originMissing = (branch, id, route = originRoute) => route.key ? `${route.alias} has no ${branch}. Branch (literal JSON data): ${JSON.stringify(branch)}. Push that exact branch to ${route.alias} if it exists locally, only under existing authority. ${integrationFix(id)} Then retry the task run as its claimant.` : `origin has no ${branch}. Branch (literal JSON data): ${JSON.stringify(branch)}. Fetch refspec (literal JSON data): ${JSON.stringify(`refs/heads/${branch}:refs/remotes/origin/${branch}`)}. Push that exact branch if it exists locally, only under existing authority. If it is restored remotely, fetch the exact refspec from origin to populate the tracking ref, including in single-branch clones. ${integrationFix(id)} Then retry the task run as its claimant.`;

// The task's integration branch must exist on origin and not be declared protected there (integration.protected, read
// at the ref the fetch just made), so both are refused before any paid step. An unreachable origin adds no refusal.
function refuseOrigin(project, branch, id, route, source) {
  const fetched = fetchBranch(project, branch, route);
  if (source) source.fetched = fetched;
  if (fetched.invalid) throw new Error(`the integration branch ${JSON.stringify(branch)} is not a valid refs/heads/ name, so a run cannot be cut from it. ${integrationFix(id)}`);
  if (fetched.missing) throw new Error(originMissing(branch, id, route));
  const guarded = fetched.ref ? protectedTarget(project, fetched.ref, branch, id, (route ?? originRoute).alias) : { ok: true };
  if (!guarded.ok) throw refused(guarded.reason, 'protected-target');
}

// A worktree run is cut from a tree; a release file that tree lacks fails the run at its provenance step (DH-829).
function verifyLaunchSource(project, ref) {
  const shown = committedState(project, ref, 'active.json');
  let saved;
  try { if (shown.ok) saved = JSON.parse(shown.stdout); } catch { /* refuse below */ }
  if (!saved?.release || activeDrift(project, saved))
    throw deferredLaunch(`${ref} lacks the active release; commit the activation and make it available on the source branch, then retry`);
}

function refuseUnsaved(project, ref) {
  const missing = missingFromTree(project, ref);
  if (missing.length) throw refused(`${ref} lacks ${missing.length} file(s) the active release needs, so the run cut from it would fail: ${missingText(missing)}. Commit them${ref === 'HEAD' ? '' : ' to the branch and push it'}, then run again.`, 'release-files-unsaved');
}

// Every check a new run needs before any Archon process starts. Returns the run message, the base branch, the task's
// integration branch for a task run, which the run's gate checks against, and warnings to print before the run starts.
// Every hornbook-task run with a task refreshes its integration branch; a worktree run also checks the task branch.
function requireRunActor(kind, task, actor) {
  if (task && kind !== ADJUDICATE && kind !== RECHECK && !/^[a-z]+:\S+$/.test(actor ?? '')) {
    throw refused('name who runs this with --as <host>:<name> (or set HB_ACTOR); a --task run records its receipts as that actor', 'actor-missing');
  }
}

function preflightRunBody(project, workflow, message, { noWorktree, task, actor, branch, claimed, env = process.env, pluginList, prepareSteps = false, refreshStale = true, reserveRefresh, profile, profileSelection, profileResolved = false, source } = {}) {
  const kind = currentWorkflow(workflow);
  requireRunActor(kind, task, actor);
  // recordRun delivers the task a run's message names, so only a --task run may carry that prefix.
  if (!task && /^\s*Backlog task\b/.test(message ?? '')) {
    throw new Error('a run started without --task cannot begin "Backlog task": hb sets that prefix for a --task run, whose task is the one it delivers; start it with --task <ID> --as <host>:<name>, or reword the message');
  }
  let base = git(project, 'branch', '--show-current').stdout.trim();
  // Every ref the run is cut from or compared with is read on its workflow route (DH-1074).
  const route = runRoute(project);
  // A hornbook-task run checks the task branch it is cut from and a --task groom its integration branch (DH-1127); any
  // other worktree run is cut from this checkout's commit.
  const ownBase = task && (kind === 'hornbook-task' || kind === 'hornbook-groom' || kind === CONFLICT);
  // A run cut from this checkout needs the commit only; one cut from the workflow remote needs the push too.
  const setup = noWorktree ? null : ownBase ? unsavedSetup(project, task, route) : setupStep(project, route);
  if (setup?.state === 'uncommitted') throw Object.assign(refused(setup.line, 'release-files-unsaved'), { oneLine: true, setupStep: true });
  if (setup && ownBase) throw Object.assign(deferredLaunch(setup.line), { oneLine: true });
  if (!noWorktree && !ownBase) refuseUnsaved(project, 'HEAD');
  if (kind === CONFLICT && !task) throw new Error(`${CONFLICT} needs --task`);
  let integration, sourceFacts, recovery, effortCard, economyTask, large = false;
  const warnings = [];
  const originalMessage = message ?? '';
  if (task && kind === 'hornbook-task') {
    const expectedClaim = env.HB_PUMP_CLAIM_RECEIPT;
    const show = taskScript(project, ['show', task, '--json'], expectedClaim
      ? { env: { ...process.env, HB_FETCH_WINDOW: '0' } } : undefined);
    const status = show.derived;
    large = show.aims?.taskSize === 'large';
    if (expectedClaim && status?.claim?.receipt !== expectedClaim) {
      throw refused(`${task} claim changed before its deferred pump start; nothing launched`, 'claim-missing');
    }
    if (status?.stage === 'CLOSED') throw refused(`${task} is closed; nothing to run. Its PO reopens it with hb task reopen ${task} --channel "<words>" --as <po>`, 'task-closed');
    if (status?.condition === 'PAUSED') throw refused(`${task} is paused; nothing to run`, 'task-paused');
    // A task past building is not built again: its work is integrated and waits to land or be accepted (DH-1189). A
    // VERIFY task with an accepted finding still owed keeps the repair run hb deliver names.
    const stageRoute = {
      VERIFY: `${task} is at VERIFY, so its reviewed work is integrated rather than built again: run the lane with hb lane prep ${task}, hb lane check and hb lane land --as <coordinator>, or hb run hornbook-integrate --task ${task} --as ${actor}. The owner then records hb task accept ${task} --as <owner> --channel "<where and when the owner said it>" or hb task reject ${task} --to REVIEW --reason <reason> --as <owner> --channel "<where and when the owner said it>".`,
      ACCEPTANCE: `${task} is at ACCEPTANCE, so its work is integrated and waits for the owner's decision: hb task accept ${task} --as <owner> --channel "<where and when the owner said it>", or hb task reject ${task} --to REVIEW --reason <reason> --as <owner> --channel "<where and when the owner said it>".`,
      DONE: `${task} is DONE; its work is accepted, so there is nothing to build.`,
    }[status?.stage];
    if (stageRoute && !(status.stage === 'VERIFY' && ((status.open?.owed ?? []).length || repairBuildOwed(project, task)))) throw new Error(stageRoute);
    if (!status?.claim || status.claim.actor.id !== actor) throw refused(`${task} must be claimed by ${actor} before a run (claim: ${status?.claim?.actor.id ?? 'none'})`, 'claim-missing');
    if (status.version !== show.version || !status.gates?.some((g) => g.into === 'IMPLEMENTING' && g.ok)) throw refused(`${task} claim is not authorized for the current task version`, 'claim-version');
    // A task naming the retired branch is built on the project's integration branch (DH-1301).
    integration = show.liveIntegration || show.meta.integration || 'main';
    if (show.liveIntegration || show.liveBaseline) warnings.push(retiredNote(show));
    sourceFacts = { version: show.version, claimBaseline: status.claim.baseline ?? null, claimReceipt: status.claim.receipt ?? null };
    if (source) Object.assign(source, { route, branch: `hb/task/${task}`, target: integration, baseline: sourceFacts.claimBaseline });
    // The card's optional effort; a hand-edited value outside the levels is refused before any Archon process.
    effortCard = cardEffort(show);
    if (env.HB_AGENT_POOL_ECONOMY === '1') economyTask = { meta: show.meta, size: show.size };
    // The run's gate resolves origin/<integration>, so a missing branch is refused here, before any Archon call.
    refuseOrigin(project, integration, task, route);
    // A managed run (no --branch, no --no-worktree) alone records the host launch proof delivery needs and cuts a fresh
    // worktree from the task branch, so the two warnings name what such a run would otherwise discover after it started.
    if (noWorktree) warnings.push(`hb: warning: a --no-worktree run cannot deliver its task branch automatically: delivery needs a host launch proof that only a managed run records. The run still starts; rerun it as a managed run (hb run hornbook-task --task ${task} --as ${actor}) to deliver.`);
    else {
      if (!branch) readRunJournal(project, task);
      const result = !branch && refreshStale
        ? checkTaskBranchForRun(project, task, { integration, actor, route, reserveRefresh, profile })
        : { checked: checkTaskBranch(project, task, { integration, actor, route, source }) };
      const { checked } = result;
      if (result.warning) warnings.push(result.warning);
      refuseUnsaved(project, checked.ref);
      if (!branch) warnings.push(...releaseSourceWarnings(project, checked.ref, checked.release));
    }
    // A managed rerun continues the implement session of the latest unfinished run for this task and task branch, or
    // starts fresh for a recorded reason. An unanswered coordinator stop refuses the rerun before any Archon process.
    if (!noWorktree && !branch) {
      const release = activeRelease(project);
      const binding = release.archon?.models?.[workflow]?.implement ?? { provider: release.archon?.provider ?? null, model: release.archon?.model ?? null };
      const lines = readRunJournal(project, task);
      recovery = resumeDecision({
        task, version: show.version, branch: `hb/task/${task}`, provider: binding.provider, model: binding.model,
        runInput: originalMessage, contextDigest: taskContentDigest(show), decisions: show.interpretations ?? [],
        lines, mechanism: crossRunResume(release),
      });
      if (recovery.action === 'blocked') {
        if (!recovery.source) throw new Error(recovery.reason);
        throw refused(`${task}'s latest run (${recovery.source.run}) stopped on a coordinator item: ${recovery.reason} Nothing has answered it since. Record the decision in the task's Implementation Notes (hb task save ${task} --as ${actor}), have the PO record it with hb task interpret ${task} --run ${recovery.source.run}, or pass it as this run's message, then start the rerun again; nothing launched.`, 'stop-unanswered');
      }
    }
    const outstanding = (status.repairs ?? []).filter((r) => !r.repair);
    const repairNotes = outstanding.length ? `Accepted code findings needing repair:\n${outstanding.map((r) => `${r.receipt}#${r.finding} (${r.severity}, head ${r.head}): ${r.text}`).join('\n')}` : '';
    const rejectionNotes = status.rejection ? rejectionNote(status.rejection) : '';
    const limitNote = status.fastLane?.selected && status.fastLane.limits ? fastLaneLimitNote(status.fastLane.limits) : '';
    message = runMessage({ id: show.id, version: show.version, title: show.meta.title, meta: show.meta, sections: show.sections }, { batchBaseline: status.batchBaseline, integration, notes: undefined, startedOn: status.startedOn, ...(route.key && { base: route.ref(integration) }) });
    const runHead = noWorktree ? 'HEAD' : route.ref(`hb/task/${task}`);
    const merges = status.batchBaseline && git(project, 'rev-list', '--merges', runHead, '--not', status.batchBaseline, route.ref(integration));
    message += `\nPrior task-branch merges (review walk): ${!merges || !merges.ok ? 'unavailable; comparison could not be read' : merges.stdout.trim() || 'none'}`;
    message += `\n\n${taskContext(project, show)}`;
    // Each protected reference follows the task context line, for the provenance gate to verify and copy (DH-1636).
    for (const line of referenceLines(project, task)) message += `\n${line}`;
    message += `\n${runInputLine([originalMessage, repairNotes, rejectionNotes, limitNote].filter(Boolean))}`;
    message += `\n\nClaim baseline: ${status.claim.baseline ?? 'unavailable'}`;
    base = `hb/task/${task}`;
  } else if (task && kind === 'hornbook-groom') {
    // A groom must keep its PO; its owner may still be unnamed until acceptance.
    // Match load-task before any model step and give per-task recovery without changing default roles.
    const pumped = env.HB_PUMP_GROOM === '1';
    const shown = taskScript(project, ['show', task, '--json'], pumped ? { env: { ...process.env, HB_FETCH_WINDOW: '0' } } : undefined);
    // A groom the pump started checks at launch that the task still waits for one: approved, paused or held since the
    // pump chose it, it starts nothing and records no refusal (DH-2241). A groom started by hand is not checked here.
    const unwanted = pumped && groomUnwanted(shown.derived);
    if (unwanted) return { noWork: { status: 'no-work', verdict: 'no-work', problems: [], recorded: null, message: `${task} no longer waits for a groom: ${unwanted.text}; nothing launched` } };
    // A closed task takes no groom until its PO reopens it.
    if (shown.derived?.stage === 'CLOSED') throw refused(`${task} is closed; nothing to groom. Its PO reopens it with hb task reopen ${task} --channel "<words>" --as <po>`, 'task-closed');
    if (!shownHolder(shown, 'po')) throw refused(`${task} has no product owner yet, and a groom proposal must keep the one it has. Nothing launched. Its product owner (by default the agent that set the harness up) sets po in this task's file and saves it under its own name: hb task save ${task} --as <the product owner>. If the product owner is a person, they save it as themselves; an agent uses its own assigned role and actor. If authority is missing, ask the authorized role holder or the person who must supply it; never appoint yourself or act as that person. This per-task repair needs no change to role defaults. An unnamed owner does not block grooming; acceptance still needs an owner in force through the existing onboarding rules. hb task next-step ${task} shows the existing role recovery. Then run again`, 'roles-missing');
    // A groom changes the task version a claim was made for, so a claimed task is groomed only on the explicit word of
    // its coordinator or PO; the result is then applied and noted on the task. Refused here, before any model step.
    const claimant = shown.derived?.claim?.actor?.id;
    if (claimant && !claimed) throw refused(`${task} is claimed by ${claimant}, and a groom changes the task version that claim was made for. Release the claim first (hb task release ${task} --reason "<why>" --as <coordinator>), or have the task's coordinator or PO groom it as it is with --claimed: the result is applied and noted on the task`, 'task-claimed');
    if (claimant && !(shown.roles ? [...shown.roles.coordinator.actors, ...shown.roles.po.actors] : [shown.meta?.coordinator, shown.meta?.po, ...(shown.coordinators ?? [])]).filter(Boolean).includes(actor)) throw refused(`--claimed is for ${task}'s ${leadsText(shown)}; ${actor} is neither, and ${task} is claimed by ${claimant}`, 'claimed-authority');
    // The admission travels in the run message, which hb alone writes for a --task run; recording checks it again.
    // The groom's task is later claimed on its integration branch, so a missing one is refused before any paid step.
    const groomBranch = shown.liveIntegration || shown.meta?.integration || 'main';
    if (shown.liveIntegration || shown.liveBaseline) warnings.push(retiredNote(shown));
    if (source) Object.assign(source, { route, branch: groomBranch });
    refuseOrigin(project, groomBranch, task, route, source);
    // The groom is cut from that branch, whatever this checkout is on, so its release files are read there (DH-1127).
    base = groomBranch;
    if (!noWorktree) refuseUnsaved(project, route.ref(groomBranch));
    message = `${task}${claimant ? `\n${CLAIMED_LINE} ${actor}` : ''}\n${runInputLine([originalMessage].filter(Boolean))}`;
  } else if (kind === 'hornbook-groom') {
    // A groom message naming a task became its --task groom in preflightRun (DH-2251). Only hb writes the line that
    // admits a groom of a claimed task, and only for a --task run.
    if (new RegExp(`^${CLAIMED_LINE}`, 'm').test(message ?? '')) throw refused(`a run started without --task cannot carry a "${CLAIMED_LINE}" line; hb writes it for a --task run with --claimed`, 'claimed-line');
  }
  else if (task && kind === CONFLICT) {
    // The merge is cut from the claimed task branch, as a build is, and its passed head is delivered to that branch.
    const show = taskScript(project, ['show', task, '--json']);
    const status = show.derived;
    if (status?.stage === 'CLOSED') throw refused(`${task} is closed; nothing to merge`, 'task-closed');
    if (status?.condition === 'PAUSED') throw refused(`${task} is paused; nothing to merge`, 'task-paused');
    if (!status?.claim) throw refused(`${task} has no active claim, so its task branch takes no merge; claim it first`, 'claim-missing');
    if (noWorktree) throw new Error(`${CONFLICT} runs in its own worktree cut from hb/task/${task}; drop --no-worktree`);
    integration = show.liveIntegration || show.meta.integration || 'main';
    if (show.liveIntegration || show.liveBaseline) warnings.push(retiredNote(show));
    refuseOrigin(project, integration, task, route);
    const { ref, behind } = checkTaskBranch(project, task, { integration, actor, route, behind: 'allow' });
    // A branch that already holds the integration head (a hand merge got there first) is not launched: its prepare gate
    // would refuse it inside the run (DH-1511). One line, with no brief pointer and no refusal code to file.
    if (ancestor(project, route.ref(integration), ref) === true) throw Object.assign(new Error(`hb/task/${task} already holds ${route.key ? route.ref(integration) : `origin/${integration}`}; nothing to merge, nothing launched`), { oneLine: true });
    // A branch one release behind gets the release files with the merge, so they are checked where it takes them (DH-1701).
    refuseUnsaved(project, behind ? route.ref(integration) : ref);
    base = `hb/task/${task}`;
    message = task;
  }
  else if (task && kind !== ADJUDICATE && kind !== RECHECK) message = `${task} ${message ?? ''}`.trim();
  checkRunMessage(workflow, runMessageRoute(project, workflow), message);
  // A private route cuts a worktree run at the exact tip its base has on the workflow remote, fetched here.
  let baseTip = null;
  const baseMissing = (alias, detail) => refused(`the run base ${JSON.stringify(base)} cannot be read on ${alias}${detail}; push it to ${alias} under existing authority or run from a branch it has. Nothing launched.`, 'base-missing');
  if (route.key && !noWorktree) {
    const fetched = task && kind === 'hornbook-task' ? { ref: route.ref(base) } : fetchBranch(project, base, route);
    if (source && kind === 'hornbook-groom') source.fetched = fetched;
    if (!fetched.ref) throw baseMissing(route.alias, fetched.missing ? ': the branch does not exist there' : fetched.error ? `: ${fetched.error}` : '');
    baseTip = git(project, 'rev-parse', '--verify', `${fetched.ref}^{commit}`).stdout.trim() || null;
    if (source) source.tip = baseTip;
    if (!baseTip) throw refused(`cannot resolve ${fetched.ref}; nothing launched`, 'base-missing');
  } else if (!noWorktree && !ownBase && base && !base.startsWith('-') && git(project, 'check-ref-format', `refs/heads/${base}`).ok) {
    // Archon refuses a base origin lacks only after it starts; ask origin read-only first, writing no ref. Only its
    // explicit "no such branch" (status 2) refuses; an unreachable origin adds no refusal (DH-1127).
    stillWorking(`ask origin whether ${base} exists`);
    if (onRoute(project, route, ['ls-remote', '--exit-code'], [`refs/heads/${base}`]).status === 2) throw baseMissing('origin', ': the branch does not exist there');
  }
  let release, preparedPath;
  try { release = activeRelease(project); } catch { /* older callers can preflight without an installed release */ }
  let installed = [];
  if (!profileResolved || (!profileSelection && release?.archon?.workflowPlugins?.length)) {
    try { installed = workflowSteps(project, workflow); } catch { /* not a rendered harness workflow */ }
  }
  const selected = profileResolved ? profileSelection : resolveRunProfile(release, release ? releasePath(project, release.id) : null,
    { workflow, requested: profile, steps: installed, env });
  if (release?.archon?.workflowPlugins?.length) {
    const steps = selected ? profileSteps(project, release, selected) : installed;
    const plugins = requiredWorkflowPlugins(release, steps);
    if (plugins.length) {
      try { preparedPath = stepPath(env, { rtk: pinnedRtk(release), preview: !prepareSteps }); }
      catch (err) { throw refused(`Cannot determine the step PATH for the workflow plugin check: ${err.message}. Nothing launched.`, 'workflow-plugins'); }
      const problem = workflowPluginsProblem(project, release, plugins, { selection: selected, base, baseRef: base && route.ref(base), noWorktree, env: { ...env, ...preparedPath }, list: pluginList });
      if (problem) throw Object.assign(refused(problem.message, 'workflow-plugins'), { workflowPluginName: problem.pluginName });
    }
  }
  // A large task on a weaker model is said once and never refused (DH-2821).
  const builder = large && (release?.buildModels?.profiles?.[selected?.id] ?? release?.buildModels?.default);
  if (['mid', 'light'].includes(builder?.class)) warnings.push(`note: ${task} is sized large, and ${builder.model}, a model of class ${builder.class}, builds it; a large task fits a frontier model better, and the build goes on`);
  return { message, base, integration, sourceFacts, warnings, route, baseTip,
    ...(prepareSteps && preparedPath && { preparedPath, stepRelease: release.id }),
    ...(effortCard !== undefined && { effortCard }), ...(economyTask && { economyTask }), ...(recovery && { recovery }),
    ...(selected && { profileSelection: selected }) };
}

// The one note a launch prints for a task whose stored fields name the retired branch, as hb task claim words it (DH-1301).
function retiredNote(show) {
  const fields = [['baseline', show.liveBaseline], ['integration', show.liveIntegration]].filter(([, live]) => live);
  const old = show.meta?.[fields[0][0]];
  return `note: ${show.id} names the retired branch ${old} as ${fields.map(([f]) => f).join(' and ')}; using ${fields[0][1]}`;
}

// The line every preflight refusal ends with: where a session reads the state that explains the refusal.
export const BRIEF_POINTER = 'Run hb brief to see the current claims, runs and next steps.';

// Every refusal a preflight throws points at the state a new session reads; the error keeps its refusal code.
export function preflightRun(project, workflow, message, options = {}) {
  try {
    const target = groomRunTarget(workflow, options.task, message);
    return preflightRunBody(project, workflow, target.message, { ...options, task: target.task });
  } catch (e) {
    throw briefPointer(e);
  }
}

function briefPointer(error) {
  if (!error.oneLine && !String(error.message).endsWith(`\n${BRIEF_POINTER}`)) error.message = `${error.message}\n${BRIEF_POINTER}`;
  return error;
}

const minutesText = (seconds) => {
  const total = Math.round(Number(seconds) / 60);
  if (!Number.isFinite(total) || total < 0) return 'unknown';
  if (total < 1) return '<1m';
  return total >= 60 ? `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m` : `${total}m`;
};

const scalar = (text) => {
  const value = String(text ?? '').trim();
  const match = /^(?:"([^"]*)"|'([^']*)'|(.*?))(?:\s+#.*)?$/.exec(value);
  return match ? (match[1] ?? match[2] ?? match[3]) : value;
};

// The AI steps of a rendered workflow file. A mapped release writes provider/model next to each AI node; an unmapped one
// has only the file's top level, filled from the manifest's archon, which applies to every step. The per-node line wins,
// exactly as Archon reads it. `capped` is true for a Claude step that is not a loop and carries its own maxBudgetUsd:
// the only step Archon stops inside the step at a dollar cap. A step that runs a saved command starts a model too, but
// parseNodes does not mark it `ai`: the models file does not reach it (DH-2626).
export function renderedSteps(text) {
  const parsed = parseNodes(text);
  const { lines, nodes } = parsed;
  const top = {};
  for (const line of lines) {
    const m = /^(["']?)(provider|model|effort)\1:\s*(.*)$/.exec(line);
    if (m) top[m[2]] = scalar(m[3]);
  }
  const own = (node, name) => {
    const key = node.keys.find((k) => k.name === name && !k.claudeOnly);
    return key ? scalar((lines[key.line].match(/:\s*(.*)$/) ?? [])[1]) : undefined;
  };
  return nodes.filter((n) => n.ai || n.keys.some((k) => k.name === 'command' && !k.claudeOnly)).map((node) => {
    const provider = own(node, 'provider') ?? top.provider ?? 'unknown';
    const plugins = provider === 'claude' && !node.loop ? nodePlugins(parsed, node) : [];
    return {
      node: node.id,
      provider,
      model: own(node, 'model') ?? top.model ?? 'unknown',
      loop: node.loop,
      capped: provider === 'claude' && !node.loop && node.keys.some((k) => k.name === 'maxBudgetUsd' && !k.claudeOnly),
      ...(plugins.length && { plugins }),
    };
  });
}

// The effort a task's card names, validated: an empty value reads as absent, and a hand-edited value outside the levels
// is refused before any launch. The field is not versioned, so setting it leaves the task's approval as it is.
function cardEffort(shown) {
  const raw = shown?.meta?.effort;
  const level = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!level) return null;
  if (!EFFORTS.includes(level)) throw new Error(`${shown.id} names effort ${JSON.stringify(raw)} on its card; use one of ${EFFORTS.join(', ')}. Correct it and save: hb task save ${shown.id} --as <actor>`);
  return level;
}

function workflowEffort(text, release) {
  return parseNodes(text).lines.map((line) => line.match(/^effort:\s*(\S+)/)).find(Boolean)?.[1] ?? release.archon?.effort;
}

// The text a run starts from: the selected profile's compiled variant, or the release's own workflow.
const releaseText = (releaseDir, workflow, profile) =>
  profile ? variantText(releaseDir, profile, workflow) : fs.readFileSync(workflowFile(releaseDir, workflow), 'utf8');

// The effort a run is told it starts with, which its provenance records. An inherited HB_RUN_EFFORT is replaced, or
// dropped when the release names no level.
function withEffort({ HB_RUN_EFFORT: _inherited, ...env }, { level, source }) {
  return level ? { ...env, HB_RUN_EFFORT: `${level} (${source})` } : env;
}

// The build a launch of this release starts with (DH-2925): the run's level, the build step's own one where a model mapping
// gave it another, its provider, and the steps that got a short text. A loop step has no level of its own.
function buildStart(project, release, selection, workflow) {
  const text = releaseText(releasePath(project, release.id), workflow, selection?.id);
  const level = workflowEffort(text, release);
  const { lines, nodes } = parseNodes(text);
  const node = nodes.find((n) => n.id === 'implement');
  const key = node && !node.loop && effortKey(node);
  return { level, build: key ? lineValue(lines[key.line]) : level, provider: renderedSteps(text).find((s) => s.node === 'implement')?.provider,
    short: selection ? release.shortSteps?.profiles?.[selection.id] : release.shortSteps?.default };
}
// The same for the task builds a pump starts, with the profile it was given or the release's default one.
export function economyStart(project, profile, env = process.env) {
  const release = activeRelease(project), workflow = 'hornbook-task';
  return buildStart(project, release, resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps: workflowSteps(project, workflow), env }), workflow);
}

// The effort of a task build: the card's level, or one below the run's own for a small task the economy pump starts
// (DH-2925), whose `note` is the one line that says why such a build keeps its level. `override` is the level to write.
function taskEffort(project, release, selection, workflow, task, { effortCard, economyTask }) {
  const economy = economyTask && lessThinking(project, economyTask, buildStart(project, release, selection, workflow));
  const override = economy?.level ?? effortCard;
  return { ...runEffort(project, release, selection, workflow, task, override, economy?.level && 'economy'), override,
    ...(economy?.reason && { note: `economy: this build keeps its level: ${economy.reason}` }) };
}

// A level given here is the build's; `review` is the level the review has beside it in the text that will be launched.
function runEffort(project, release, selection, workflow, task, level, source) {
  if (level) {
    const text = releaseText(releasePath(project, release.id), workflow, selection?.id);
    return { level, source: source || `task ${task}`, review: reviewEffort(rewriteEffort(text, { from: workflowEffort(text, release), to: level }), level) };
  }
  if (selection) {
    const text = variantText(releasePath(project, release.id), selection.id, workflow);
    return { level: workflowEffort(text, release), source: `profile ${selection.id}` };
  }
  return { level: release?.archon?.effort ?? null, source: 'manifest' };
}
const effortLines = ({ level, source, review, note }) => [`effort: ${level} (${source})${review && review !== level ? `; review at ${review}` : ''}`, ...(note ? [note] : [])];
// The same lines read back from what a launch printed, as one text for the pump's log; '' when it printed none.
export const printedEffort = (text) => text.split(/\r?\n/).filter((line) => /^(effort|economy: this build keeps its level): /.test(line)).join('; ');

const lineValue = (line) => scalar((line.match(/:\s*(.*)$/) ?? [])[1]);
// A review round of the built workflow, or its fresh twin. A loop step has no effort of its own, so it is never one.
const isReview = (node) => node.ai && !node.loop && node.id.replace(/-r\d+$/, '').replace(/-fresh$/, '') === 'review';
const effortKey = (node) => node.keys.find((k) => k.name === 'effort' && !k.claudeOnly);

function reviewEffort(text, fallback) {
  const { lines, nodes } = parseNodes(text);
  const review = nodes.find(isReview);
  const key = review && effortKey(review);
  return key ? lineValue(lines[key.line]) : fallback;
}

// The release's rendered hornbook-task YAML with one run's effort: the top-level effort and every AI step whose value is the
// workflow's own effort carry `to`, while a step a model mapping or an effort hint gave another effort keeps it. A lower
// level never reaches the review (DH-2834): it keeps `from`, written on it where it had no line of its own. Only effort
// lines change. `keepReview: false` is the form of the runs started before DH-2834.
export function rewriteEffort(text, { from, to, keepReview = true }) {
  const { lines, nodes } = parseNodes(text);
  const keeps = keepReview && EFFORTS.indexOf(to) < EFFORTS.indexOf(from);
  const replace = (line) => line.slice(0, line.indexOf(':') + 1) + ` ${to}`;
  const top = lines.findIndex((line) => /^effort:/.test(line));
  if (top >= 0 && lineValue(lines[top]) === from) lines[top] = replace(lines[top]);
  // Last node first, so an added line moves no line still to be read.
  for (const node of nodes.filter((n) => n.ai).reverse()) {
    const key = effortKey(node);
    if (keeps && isReview(node)) {
      if (!key) lines.splice(node.keys[0].line, 0, `${' '.repeat(node.keyIndent)}effort: ${from}`);
    } else if (key && lineValue(lines[key.line]) === from) lines[key.line] = replace(lines[key.line]);
  }
  return lines.join('\n');
}

// The text of an earlier run whose card set a level, found by the digest it was launched with, or null. Runs started before
// DH-2834 had the review lowered with the build, so both forms are tried.
export function launchedText(text, { from, source }) {
  for (const to of EFFORTS) for (const keepReview of [true, false]) {
    const rewritten = rewriteEffort(text, { from, to, keepReview });
    if (sha256(rewritten) === source) return rewritten;
  }
  return null;
}

// A temporary workflow source (the folder `--workflow-source` reads) holding one workflow with a run's own changes: the
// task effort override and/or the selected provider profile's compiled variant. The installed tree and the release are
// never edited; the caller removes the folder when the run ends. Returns the folder and the digest of the text written.
export function writeWorkflowSource(project, release, workflow, { level = null, profile = null } = {}) {
  const releaseDir = releasePath(project, release.id);
  const text = releaseText(releaseDir, workflow, profile);
  const from = workflowEffort(text, release);
  const composed = level ? rewriteEffort(text, { from, to: level }) : text;
  const dir = profile ? writeProfileWorkflowSource(releaseDir, workflow, composed) : fs.mkdtempSync(path.join(os.tmpdir(), 'hb-workflow-source-'));
  try {
    if (!profile) {
      const target = path.join(dir, workflowLayout(releaseDir).installed, workflow, `${workflow}.yaml`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, composed);
    }
  } catch (e) { removeTempDir(dir); throw e; }
  return { dir, source: createHash('sha256').update(composed).digest('hex') };
}

// A model-free workflow asks for no model key at preflight or launch (DH-2399): its installed file renders no AI step, or it
// is a hornbook-integrate the release maps no step for. A workflow hb cannot read keeps the key check.
export function modelFree(project, workflow, models) {
  if (currentWorkflow(workflow) === INTEGRATE && !Object.keys(models?.[INTEGRATE] ?? {}).length) return true;
  try { return !workflowSteps(project, workflow).length; } catch { return false; }
}

// The AI steps the run would take, as the installed release renders them.
// With the release, a step whose pick carries a key variable names it (the pick of a round node is its logical node's).
export function workflowSteps(project, workflow, release, root = 'installed') {
  if (!/^[A-Za-z0-9][\w-]*$/.test(workflow)) throw new Error(`invalid workflow name ${JSON.stringify(workflow)}`);
  const file = workflowFile(project, workflow, root);
  if (!exists(file)) throw new Error(`the active release has no workflow ${workflow}; hb apply installs the release's workflows`);
  const picks = release?.archon?.models?.[workflow] ?? {};
  return renderedSteps(fs.readFileSync(file, 'utf8')).map((step) => {
    const key = picks[step.node.replace(/-r\d+$/, '').replace(/-fresh$/, '')]?.key;
    return key ? { ...step, key } : step;
  });
}

// The AI steps of a selected profile's compiled variant, which is what a profiled run actually executes.
function profileSteps(project, release, selection) {
  const text = variantText(releasePath(project, release.id), selection.id, selection.workflow);
  return renderedSteps(text).map((step) => {
    const pick = selection.models?.[step.node.replace(/-r\d+$/, '').replace(/-fresh$/, '')];
    return pick?.key ? { ...step, key: pick.key } : step;
  });
}

// What a step needs before it can run: the key variable its pick names (a Pi vendor), the DeepSeek key for a deepseek-*
// model (the release points the whole Archon process at DeepSeek), otherwise the provider's own login. null: a provider
// with vendors whose vendor needs no key. `auth` is injected: agentAuth from doctor.mjs in the CLI, a fake in tests,
// because doctor.mjs already imports this module.
// `env` is the environment the run gets; `named` is the Claude config folder of a run when it is not the default.
function stepNeed(step, authState, env, named, removed) {
  if (step.key) return { id: step.key, label: step.key, present: Boolean((env[step.key] ?? '').trim()), how: `set ${step.key} in the environment, not in a file${removedNote(step.key, removed)}` };
  if (PROVIDER_TABLE[step.provider]?.keys) return null;
  if (onDeepseek(step)) return { id: 'deepseek', label: DEEPSEEK.key, present: Boolean((env[DEEPSEEK.key] ?? '').trim()), how: `set ${DEEPSEEK.key} in the environment, not in a file` };
  if (step.provider === 'claude') return { id: 'claude', label: 'Claude login', present: authState.claude === true, how: named ? `run ${claudeLoginCommand(named)}` : 'run claude auth login' };
  if (step.provider === 'codex') return { id: 'codex', label: 'local Codex login', present: authState.codex === true, missing: 'missing or unconfirmed', how: 'run codex login for this profile' };
  return { id: step.provider, label: `${step.provider} sign-in`, present: false, how: `install and sign in the ${step.provider} provider` };
}

const modelFreeLine = (workflow) => `estimate: ${workflow} uses no model, so it has no model cost; what its project checks cost outside hb is unknown`;

function estimateText(estimate, { workflow, sizeClass, deepseek, free }) {
  if (!estimate) return ['estimate: no estimate is available for this release; original evidence is unavailable', ...(free ? [modelFreeLine(workflow)] : [])];
  const lines = [];
  const source = estimate.source ?? 'docs/costs.md';
  const workflowMean = workflowEstimate(estimate, workflow);
  if (!workflowMean) lines.push(`estimate: no estimate is available for workflow ${workflow}`);
  else {
    const usd = !deepseek && !free && typeof workflowMean.usd === 'number' ? `, about $${workflowMean.usd.toFixed(2)} per run` : '';
    lines.push(`estimate: ${workflow} about ${minutesText(workflowMean.seconds)} per run${usd} (sample: ${workflowMean.runs} completed run${workflowMean.runs === 1 ? '' : 's'}; source: ${source})`);
  }
  if (sizeClass) {
    const classMean = estimate.classes?.[sizeClass];
    if (!classMean) lines.push(`estimate: no estimate is available for task class ${sizeClass}`);
    else {
      const usd = !deepseek && typeof classMean.usd === 'number' ? `, about $${classMean.usd.toFixed(2)} per task` : '';
      lines.push(`estimate: task class ${sizeClass} about ${minutesText(classMean.seconds)} per task${usd} over all its runs, not this run (sample: ${classMean.tasks} task${classMean.tasks === 1 ? '' : 's'}; source: ${source})`);
    }
  }
  if (free) lines.push(modelFreeLine(workflow));
  else if (deepseek) lines.push('estimate: no USD figure is shown because this release runs its AI steps on DeepSeek');
  return lines;
}

// `hb run` prints the estimate by itself for a project's first run (no journal line names a run) and for a run whose
// estimated cost, the workflow's own mean, reaches this share of `limits.runUsd`. A task class mean covers every run of a
// task, so it never counts as the price of one (DH-2569). A model-free launch always says that it uses no model. A
// launch-only line has no `run`, so a first launch that died before starting still counts as no earlier run.
const ESTIMATE_SHARE = 0.5;
export function launchEstimateLines(project, release, workflow, { task, deepseek, limits }) {
  const first = !readRuns(RUNS(project)).lines.some((l) => typeof l?.run === 'string');
  const free = modelFree(project, workflow, release.archon?.models);
  const usd = workflowEstimate(release.estimate, workflow)?.usd;
  const heavy = !free && !deepseek && typeof usd === 'number' && usd >= limits.runUsd * ESTIMATE_SHARE;
  if (!first && !heavy) return free ? [modelFreeLine(workflow)] : [];
  const lines = estimateText(release.estimate, { workflow, sizeClass: taskSizeClass(estimateTask(project, task)), deepseek, free });
  if (heavy) lines.push(`estimate: this run is estimated at about $${usd.toFixed(2)}, ${Math.round((usd / limits.runUsd) * 100)}% of the $${limits.runUsd} run limit (limits.runUsd); hb prints the estimate for a run that reaches ${ESTIMATE_SHARE * 100}% of the limit and for a project's first run, and never stops a run for it`);
  return lines;
}

// `hb run --preflight`: read what the run would need, print it, and stop before any Archon process, run record or
// model call. Launch refusals are reported as unmet requirements. Returns { ok, lines }; the caller prints and exits.
export function preflightReport(project, workflow, options = {}) {
  const target = groomRunTarget(workflow, options.task, options.message);
  return withProgress(() => preflightReportBody(project, workflow, { ...options, ...target }));
}

function preflightReportBody(project, workflow, { task, actor, subject, head, branch, claimed, message = '', noWorktree = false, env = process.env, auth = () => ({}), requireStepBoundary, profile, admission, overrideQuota } = {}) {
  if (requireStepBoundary) {
    const lines = [`preflight ${workflow}${task ? ` for ${task}` : ''}`];
    // A protected recheck keeps its dedicated account: an explicit profile is refused rather than silently ignored.
    if (profile !== undefined) return { ok: false, lines: [...lines, `unmet: ${PROTECTED_PROFILE_REFUSAL}`] };
    try {
      validateProtectedForm(workflow, { task, subject, head, branch, claimed, message, noWorktree });
      const decision = protectedAdmission(project, env, admission);
      lines.push(boundaryLine(decision));
      if (!decision.available) return { ok: false, lines };
      selectRecheckTarget(project, task, subject, head);
      lines.push('recheck target: checked against local refs; launch fetches current refs');
      const disk = diskCheck(decision.dir, path.join(storeDir(), 'step-boundary'), env);
      lines.push(disk.ok ? disk.line : `unmet: ${disk.line}`);
      return { ok: disk.ok, lines };
    } catch (error) { return { ok: false, lines: [...lines, `unmet: ${error.message}`] }; }
  }
  const kind = currentWorkflow(workflow);
  const release = activeRelease(project);
  refuseObsoleteWorkflow(project, workflow);
  const installedSteps = workflowSteps(project, workflow, release);
  // The provider profile this preflight reports, resolved with the same rules as the launch (DH-1170). A refusal is an
  // unmet line, so both CLI forms say the same thing and neither starts Archon.
  let selection;
  try { selection = resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps: installedSteps, env }); }
  catch (err) { return { ok: false, lines: [`preflight ${workflow}${task ? ` for ${task}` : ''}`, `unmet: ${err.message}`] }; }
  const steps = selection ? profileSteps(project, release, selection) : installedSteps;
  const archonForRun = selection ? { ...release.archon, models: selection.profile.models, modelSource: null } : release.archon;
  const folderEnv = selection?.configDir ? { ...env, [HB_VAR]: selection.configDir } : env;
  // The login is judged with the environment a run gets, so the folder a run uses is the one asked; an unusable
  // HB_CLAUDE_CONFIG_DIR is reported as the refusal a run would give, and the default folder is not asked instead.
  let effective = { env: folderEnv, named: null, removed: [] };
  let refusal = null;
  try {
    const config = claudeConfig(archonForRun, folderEnv);
    effective = { ...claudeEnv(config, folderEnv), named: namedFolder(config) };
  } catch (err) { refusal = err.message; }
  if (selection) {
    try { effective = { ...effective, ...profileEnv(selection, effective.env) }; }
    catch (err) { refusal = refusal ?? err.message; }
  }
  // Only ask for logins the rendered steps use. A failed selection must never consult the ambient account.
  const needsLogin = (provider) => steps.some((s) => s.provider === provider && !s.key && !onDeepseek(s));
  const claudeKey = selection?.accounts.some((a) => a.provider === 'claude' && a.mode === 'api-key');
  const codexLogin = needsLogin('codex');
  const claudeLogin = !claudeKey && needsLogin('claude');
  // The launch's own question (signInStop): in the engine's home, and only of a program whose sign-in is not known already.
  const launch = { ...effective.env, ARCHON_HOME: archonEnv(release).ARCHON_HOME };
  const elsewhere = (provider) => !selection && !refusal && needsLogin(provider) && signInElsewhere(provider, launch, project);
  const unasked = { claude: elsewhere('claude'), codex: elsewhere('codex') };
  const ask = { claude: claudeLogin && !unasked.claude, codex: codexLogin && !unasked.codex };
  const authState = !refusal && (ask.codex || ask.claude)
    ? auth(ask.codex ? launch : null, ask.claude ? launch : null, project) ?? {} : {};
  if (claudeKey) authState.claude = true;
  for (const provider of ['claude', 'codex']) if (unasked[provider]) authState[provider] = true;
  const lines = [`preflight ${workflow}${task ? ` for ${task}` : ''}`];
  if (selection) lines.push(profileLine({ id: selection.id, variant: selection.variant, accounts: selection.accounts }));
  const needs = new Map();
  for (const step of steps) {
    if (step.provider === 'unknown') { lines.push(`step ${step.node}: ${step.provider}/${step.model}; neither the step nor its workflow names a provider, so hb cannot check its sign-in`); continue; }
    const need = stepNeed(step, authState, effective.env, effective.named, effective.removed);
    if (!need) { lines.push(`step ${step.node}: ${step.provider}/${step.model}; no key needed`); continue; }
    needs.set(need.id, need);
    lines.push(`step ${step.node}: ${step.provider}/${step.model}; ${need.label} ${unasked[need.id] ? 'not asked about (hb guide short-answers#sign-in-first)' : need.present ? 'present' : need.missing ?? 'missing'}`);
  }
  if (codexLogin) {
    const state = refusal ? 'unknown' : codexState(project, effective.env);
    lines.push(state === 'unwritable'
      ? 'warning: Codex state directory: unwritable. Ask the operator to provide writable state for this profile.'
      : `Codex state directory: ${state}`);
    lines.push('Codex network: untested');
  }
  for (const warning of piCatalog(steps, env).warnings) lines.push(`warning: ${warning}`);
  if (!steps.length) lines.push('steps: none; this workflow has no AI step that needs a sign-in or key');
  const shown = estimateTask(project, task);
  if (task) lines.push(...preflightRoles(shown));
  // A launch asks for every key variable of the release, whichever workflow it runs, except a model-free one (launchEnv skips
  // it), so the variables no step of this workflow names are reported too. A profiled run asks for its variant's.
  const free = modelFree(project, workflow, archonForRun?.models);
  if (!free) {
    for (const [name, by] of keyNeeds(selection ? selection.profile.models : release.archon?.models, selection ? null : release.archon?.modelSource)) {
      if (needs.has(name)) continue;
      const need = stepNeed({ key: name }, authState, effective.env, effective.named, effective.removed);
      needs.set(name, need);
      lines.push(`key ${name}: ${need.present ? 'present' : 'missing'} (needed by ${by})`);
    }
  }
  const deepseek = selection ? selection.deepseek : steps.some(onDeepseek);
  // Every launch of an applying release refuses an unusable folder, whatever the workflow's steps, so the preflight does too.
  if (refusal) lines.push(`unmet: ${refusal}`);
  const signIn = !refusal && signInStop(steps, { project, env: launch, profile: !!selection, folder: effective.named, signedOut: authState.signedOut ?? [] });
  if (signIn) lines.push(`unmet: ${signIn.message}`);
  for (const need of needs.values()) if (!need.present && !(refusal && need.id === 'claude') && !(signIn && authState.signedOut.includes(need.id))) lines.push(`unmet: ${need.label} is ${need.missing ?? 'missing'}; ${need.how}`);
  lines.push(...estimateText(release.estimate, { workflow, sizeClass: taskSizeClass(shown), deepseek, free }), ...noCheckWarnings(project, release.id, kind));
  // A DeepSeek step has no in-step cap either, and its table price is what the run limits count.
  const limits = releaseLimits(releasePath(project, release.id));
  const gap = spendGapLine(steps, limits);
  if (gap) lines.push(gap);
  // The caps the release was built with (DH-1051), a profiled run's from its profile (DH-1645); a release built before
  // derived caps has no record and prints no line.
  const caps = capsLine(workflow, selection ? selection.profile.stepCaps : limits.stepCaps);
  if (caps) lines.push(caps);
  lines.push(noWorktree
    ? 'worktree: --no-worktree was requested; the run works in the current checkout, which it may change'
    : 'worktree: the run uses its own git worktree; the current checkout is left unchanged');
  // The launch's disk check, read in the Archon home a launch on this release uses (DH-1552).
  const disk = kind === INTEGRATE || !noWorktree ? diskCheck(releasePath(project, release.id), path.join(archonEnv(release).ARCHON_HOME, 'workspaces'), env) : null;
  if (disk) lines.push(disk.ok ? disk.line : `unmet: ${disk.line}`);
  // The providers a launch needs in the engine home it uses (issue #232); the launch refuses on the same message.
  const providers = providerGap(project, release, env);
  if (providers) lines.push(`unmet: ${providers.message}`);
  const stop = !refusal && quotaStop(release, selection, steps, effective.env);
  if (stop) lines.push(`${overrideQuota ? 'warning' : 'unmet'}: ${stop}`);
  let launchOk = !stop || overrideQuota === true;
  // Preserve the observations even when a later check throws, without changing the launch result or error.
  const source = task && !noWorktree && (kind === 'hornbook-task' || kind === 'hornbook-groom') ? {} : null;
  try {
    refuseObsoleteWorkflow(project, workflow);
  validateRunTargetOptions(workflow, { task, subject, head });
    if (kind === TRYOUT) checkTryoutStart(task, (args) => taskScript(project, args));
    if (kind === RECHECK) {
      selectRecheckTarget(project, task, subject, head);
      lines.push('recheck target: checked against local refs; launch fetches current refs');
    }
    if (kind === ADJUDICATE && !task) throw new Error(`${ADJUDICATE} needs --task`);
    if (kind === ADJUDICATE) {
      const sel = taskScript(project, ['findings', task, ...(subject !== undefined ? ['--subject', subject] : []), '--json']);
      if (sel.condition === 'PAUSED') throw new Error(`${task} is paused; nothing to adjudicate`);
    }
    precheck(personalFiles(env));
    if (kind === INTEGRATE) {
      launchIntegrate(project, { task, actor, noWorktree, preflight: true, listRuns: () => ({ runs: [] }) });
      lines.push('launch checks: Archon run-state checks unknown without an Archon process');
    } else {
      // The read-only report changes nothing, so a stale task branch is reported, never refreshed here (DH-1182).
      const checked = preflightRun(project, workflow, message, { noWorktree, task, actor, branch, claimed, env, refreshStale: false, source, profileSelection: selection, profileResolved: true });
      // The same line a launch prints when a groom the pump started finds the task no longer waiting (DH-2241).
      if (checked.noWork) lines.push(checked.noWork.message);
      // The same line the run preparation prints: the effort this task's hornbook-task run would apply and its source.
      if (kind === 'hornbook-task' && task && checked.effortCard !== undefined) lines.push(...effortLines(taskEffort(project, release, selection, workflow, task, checked)));
      lines.push('launch checks: Archon run-state checks unknown without an Archon process');
    }
  } catch (err) {
    launchOk = false;
    // The unusable-folder refusal is printed above; the launch check throws the same text with the brief pointer after it.
    if (!(refusal && err.message.startsWith(refusal))) lines.push(`unmet: ${err.message}`);
  }
  if (source?.branch) {
    const at = lines.findIndex(line => line.startsWith('unmet: ') || line.startsWith('launch checks: '));
    lines.splice(at < 0 ? lines.length : at, 0, ...taskSourceLines(project, release.id, source));
  }
  return { ok: launchOk && !refusal && !providers && (disk?.ok ?? true) && [...needs.values()].every((n) => n.present), lines };
}

// The estimate and the advisory role lines share one optional read. Launch checks do their own required reads.
function estimateTask(project, task) {
  if (!task) return null;
  try { return taskScript(project, ['show', task, '--json']); } catch { return null; }
}

function taskSizeClass(shown) {
  const cls = shown?.size?.class;
  return typeof cls === 'string' && /^[A-Z]+$/.test(cls) ? cls : null;
}

// The environment of the Archon process a run starts. HB_CLI is the absolute entry point of the CLI that started the
// run, so a node whose shell cannot find hb on PATH can run it with node; an inherited value is replaced, so the
// variable can never be redirected to another CLI. HB_ARCHON is the absolute Archon binary the run uses, for a gate
// that reads the run's own node states; an inherited value is replaced the same way. An inherited
// HB_INTEGRATION_BRANCH is kept when hb run knows no task integration branch, so a --task-less run can be pointed at
// one; `plain` stays for hb's own queries. HB_WORKFLOW_REFS names the tracking-ref prefix of a private workflow route,
// where a step reads the ledger, task and integration branches; it is never inherited, so a step on the origin route
// reads refs/remotes/origin as before. HB_PUMP_ROUTE binds the pump's own commands, not a run's steps (DH-2616).
export function runChildEnv(env, origin, integration, refs, bin) {
  const { HB_STEP_BOUNDARY_SELECTION: _protectedInput, HB_WORKFLOW_REFS: _inherited, HB_ARCHON: _inheritedArchon, HB_PUMP_ROUTE: _pumpRoute, ...ordinary } = env;
  return { ...ordinary, HB_READONLY: origin, HB_CLI: path.join(builderRoot, 'bin/hb.mjs'), ...(bin && { HB_ARCHON: bin }), ...(integration && { HB_INTEGRATION_BRANCH: integration }), ...(refs && { HB_WORKFLOW_REFS: refs }) };
}

// The HB_READONLY a run's steps get: origin's URL, or 1 without one; on a private route the route's opaque identity, which
// the task script and the orientation gate match against the route they resolve themselves (no URL in the environment).
export const readOnlyValue = (project, route) => route.key ? `hb-workflow:${route.key}` : git(project, 'remote', 'get-url', 'origin').stdout.trim() || '1';

// Launch checks, in order, before any Archon process starts: the subject rule, the adjudication pre-checks and findings
// selection (where no work launches nothing), then the run's preflight, the daily spend limit and the provider environment.
// Foreground runs and --detach both come through here.
// The default run branch: the workflow, the time and the process id, so it ends in digits (hb clean recognises it) and two
// launches in one millisecond from different processes still differ.
const managedBuildBranch = (branch, workflow) => {
  const match = /^hb\/(.+)-\d+$/.exec(branch ?? '');
  return !!match && currentWorkflow(match[1]) === 'hornbook-task' && (!workflow || match[1] === workflow);
};

export const branchName = (workflow, now = Date.now(), pid = process.pid) => `hb/${workflow}-${now}${pid}`;

// A saved whole list as the home's own answer to `workflow runs`, for this project alone or with --all.
function wholeAnswer({ runs, scoped }, all) {
  const listed = new Set(scoped);
  const rows = all ? runs : runs.filter((r) => listed.has(r.id));
  return { runs: rows, total: rows.length, ...(!all && !scoped && { scopeFallback: true }) };
}

// DH-2794: the older homes' rows for a start. The list hb brief saved answers for a home whose database is among the
// unchanged marks; nothing is saved here, so any other home is asked live at every start.
export function otherEngineTaskRows(project, task, release) {
  const rows = [];
  for (const { entry, marks, saved } of withSavedWhole(project, [], release)) {
    if (entry.selected) continue;
    rows.push(...taskLaunchInventory(project, task, (dir, args) => saved && hasDatabase(marks)
      ? wholeAnswer(saved, args.includes('--all'))
      : archonTry(entry.bin, dir, [...args, '--json'], LIST_MS, listEnv(entry))));
  }
  return rows;
}

// The builds that count against parallel.max, for hb run and for hb deliver.
export function buildCount(rows, pending) {
  const unlisted = new Map(pending);
  let count = 0;
  for (const row of rows) {
    if (currentWorkflow(row.workflow_name) !== 'hornbook-task') continue;
    const task = taskIdInRun(row.user_message);
    const slot = unlisted.get(task);
    if (row.id && slot && listedBuild(slot, row)) unlisted.delete(task);
    if (ACTIVE.includes(row.status)) count++;
  }
  return count + unlisted.size;
}

// Check both limits before publishing the build place. A refused contender
// must never appear in the next contender's count.
export function checkBuildCapacity(project, task, release, guardedTaskLaunch, pending) {
  const answered = args => guardedTaskLaunch?.listings?.get(JSON.stringify(args));
  if (pending) {
    const { parallelMax } = taskScript(project, ['status', task, '--json']);
    if (!Number.isSafeInteger(parallelMax) || parallelMax < 1) throw deferredLaunch('cannot establish parallel.max; inspect task status and retry');
    const count = buildCount(guardedTaskLaunch.rows.filter(row => !row.attributionUnknown), pending);
    if (count >= parallelMax) throw deferredLaunch(`parallel.max ${parallelMax} reached (${count} builds active or starting); retry when a place opens`);
  }
  const scoped = [...pending ?? []].filter(([, slot]) => slot.project === path.resolve(project));
  const file = path.join(releasePath(project, release.id), 'task-run-limit.json');
  const warning = taskRunLimitCheck(exists(file) ? readJson(file) : undefined, (limit) => answered(['workflow', 'runs', '--limit', String(limit)]) ?? archonJson(project, ['workflow', 'runs', '--limit', String(limit)], undefined, release), scoped);
  if (warning) console.error(warning);
}

export function taskRunLimitCheck(config, list, pending) {
  if (config === undefined) return null;
  if (!config || typeof config !== 'object' || Array.isArray(config) || !Number.isSafeInteger(config.limit) || config.limit <= 0 || !['warn', 'refuse'].includes(config.mode) || Object.keys(config).some((k) => !['limit', 'mode'].includes(k)))
    throw new Error('taskRunLimit in the manifest requires a positive integer limit and mode warn or refuse');
  let count;
  try {
    for (let limit = 1000; limit <= 100000; limit *= 10) {
      const res = list(limit);
      if (!Array.isArray(res?.runs) || res.scopeFallback === true || !Number.isInteger(res.total) || res.total < res.runs.length) throw new Error('incomplete inventory');
      if (res.runs.length === res.total) {
        if (res.runs.some((r) => typeof r?.workflow_name !== 'string' || ![...ACTIVE, 'paused', 'completed', 'failed', 'cancelled'].includes(r.status))) throw new Error('invalid inventory');
        count = buildCount(res.runs, pending);
        break;
      }
      if (res.runs.length < limit) break;
    }
  } catch { /* unavailable inventory */ }
  const diagnostic = count === undefined ? `task-run limit ${config.limit}: active count unknown (incomplete or unavailable Archon project inventory)` : count >= config.limit ? `task-run limit ${config.limit} reached: active count ${count}` : null;
  if (diagnostic && config.mode === 'refuse') throw new Error(`hb: ${diagnostic}; nothing launched`);
  return diagnostic && `hb: warning: ${diagnostic}`;
}

// Archon returns only the newest rows; a complete baseline proves that a later owned run is new even after PID reuse.
function completeRunListing(list, first) {
  for (let limit = 1000; limit <= 100000; limit *= 10) {
    const res = limit === 1000 && first ? first : list(limit);
    if (!Array.isArray(res?.runs) || res.scopeFallback === true || !Number.isInteger(res.total) || res.total < res.runs.length) break;
    if (res.runs.length === res.total) return res.runs;
    if (res.runs.length < limit) break;
  }
  throw new Error('cannot establish complete Archon run inventory');
}

function workflowEstimate(estimate, workflow) {
  return estimate?.workflows?.[workflow] ?? Object.entries(estimate?.workflows ?? {})
    .find(([name]) => currentWorkflow(name) === currentWorkflow(workflow))?.[1];
}

export function refuseObsoleteWorkflow(project, workflow) {
  const replacement = currentWorkflow(workflow);
  if (replacement === workflow || workflowLayout(project, 'installed') !== WORKFLOW_LAYOUT ||
      !exists(workflowFile(project, replacement, 'installed'))) return;
  throw new Error([
    `Workflow ${workflow} was renamed. Run hb run ${replacement} with the same arguments.`,
    ...workflowMigration(manifestName(project)),
  ].join('\n'));
}

const leadingTaskId = (message) => String(message ?? '').trim().match(/^([A-Za-z][A-Za-z0-9]*-\d+)(?:\s|$)/)?.[1] ?? null;

// A groom whose message starts with a task ID is the --task groom of that ID, the rest of the message its notes (DH-2251).
// A message with a "Claimed groom:" line is left as it is, so preflight still refuses it as claimed-line.
export function groomRunTarget(workflow, task, message) {
  const id = !task && currentWorkflow(workflow) === 'hornbook-groom' && !new RegExp(`^${CLAIMED_LINE}`, 'm').test(message ?? '') ? leadingTaskId(message) : null;
  return id ? { task: id, message: String(message).trim().slice(id.length).trim() } : { task, message };
}

export function positionalTaskHint(workflow, message) {
  const kind = currentWorkflow(workflow);
  if (!['hornbook-task', INTEGRATE, ADJUDICATE, RECHECK, CONFLICT, TRYOUT].includes(kind)) return null;
  const id = leadingTaskId(message);
  return id ? `Found a positional task ID for ${workflow}. Pass --task ${id}.` : null;
}

function validateRunTargetOptions(workflow, { task, subject, head }) {
  const kind = currentWorkflow(workflow);
  if (subject !== undefined && kind !== ADJUDICATE && kind !== RECHECK) throw new Error(`--subject is only for ${ADJUDICATE} or ${RECHECK}`);
  if (head !== undefined && kind !== RECHECK) throw new Error(`--head is only for ${RECHECK}`);
  if (kind === JUDGE && !task) throw new Error(`${JUDGE} needs --task`);
  if (kind === RECHECK) {
    if (!task) throw new Error(`${RECHECK} needs --task`);
    if (!['task', 'code'].includes(subject ?? '')) throw new Error(`${RECHECK} needs --subject task or code`);
    if (subject === 'task' && head !== undefined) throw new Error('--head is only for --subject code');
  }
}

function selectRecheckTarget(project, task, subject, head) {
  const sel = taskScript(project, ['recheck-target', task, '--subject', subject, ...(head !== undefined ? ['--head', head] : []), '--no-fetch', '--json']);
  if (sel.condition === 'PAUSED') throw new Error(`${task} is paused; nothing to recheck`);
  return sel;
}

function validateProtectedForm(workflow, { task, subject, head, branch, claimed, message, noWorktree }) {
  if (workflow !== RECHECK || subject !== 'code' || !task || branch !== undefined || claimed || message || noWorktree) {
    throw new Error('--require-step-boundary needs a fresh hornbook-recheck --task ID --subject code in a private worktree');
  }
  validateRunTargetOptions(workflow, { task, subject, head });
}

// `seam` replaces the pinned-input and boundary checks of boundaryAdmission, for offline tests only; no command line or
// environment reaches it.
export function protectedAdmission(project, env = process.env, seam = {}) {
  const unavailable = (reason, providers = {}, provider = 'codex') => {
    const off = { available: false, reason };
    return { ...off, provider, providers: { pi: { available: false, reason: 'only Codex and Claude are supported' }, codex: off, claude: off, ...providers, [provider]: off } };
  };
  try {
    const { id } = activeRelease(project);
    const { release, dir } = readRelease(project, id);
    if (!release) return unavailable('the installed release could not be verified');
    const steps = workflowSteps(dir, RECHECK, release, 'release');
    const decision = boundaryAdmission({ release, releaseDir: dir, steps, env, ...seam });
    if (!decision.available) return decision;
    refuseUnsaved(project, 'HEAD');
    const status = git(project, 'status', '--porcelain');
    if (!status.ok || status.stdout.trim() || surfaceDrift(project).length) return unavailable('the trusted launch checkout must be clean and hold the active release', decision.providers, decision.provider);
    const baseline = git(project, 'rev-parse', '--verify', 'HEAD^{commit}').stdout.trim();
    if (!/^[a-f0-9]{40,64}$/.test(baseline)) return unavailable('the trusted launch checkout has no exact HEAD', decision.providers, decision.provider);
    const tree = git(project, 'ls-tree', '-z', '--name-only', baseline);
    const archonTree = git(project, 'ls-tree', '-z', '--name-only', baseline, '--', '.archon/');
    if (!tree.ok || !archonTree.ok || tree.stdout.split('\0').some(boundaryDotenv) ||
        archonTree.stdout.split('\0').some((name) => boundaryDotenv(name.slice('.archon/'.length)))) {
      return unavailable('the trusted launch checkout must be free of committed dotenv input', decision.providers, decision.provider);
    }
    const configs = git(project, 'ls-tree', '--name-only', baseline, '--', '.archon/config.yaml', '.archon/config.yml');
    if (!configs.ok || configs.stdout.trim()) return unavailable('the protected route requires the default Archon project configuration', decision.providers, decision.provider);
    const source = workflowFile(project, RECHECK, 'installed');
    if (hashFile(source) !== hashFile(workflowFile(dir, RECHECK)) ||
        hashFile(sharedWorkflowFile(project, 'gate.mjs', 'installed')) !== hashFile(sharedWorkflowFile(dir, 'gate.mjs'))) {
      return unavailable('the review workflow differs from the installed release', decision.providers, decision.provider);
    }
    return { ...decision, release, dir, baseline, step: steps[0] };
  } catch (error) { return unavailable(error.message); }
}

function protectedSelection(project, task, head, covered, script) {
  const fetched = git(project, 'fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*');
  if (!fetched.ok) throw new Error('cannot fetch authoritative refs for the protected recheck');
  if (!git(project, 'show-ref', '--verify', '--quiet', 'refs/remotes/origin/hb/backlog').ok) {
    throw new Error('the authoritative ledger branch is missing; nothing to recheck');
  }
  return taskScript(project, ['recheck-target', task, '--subject', 'code', '--ref', 'origin/hb/backlog',
    ...(head !== undefined ? ['--head', head] : []), ...(covered ? ['--covered', covered] : []), '--json'], { script });
}

function prepareProtectedRun(project, workflow, options) {
  validateProtectedForm(workflow, options);
  const decision = protectedAdmission(project);
  if (!decision.available) throw new Error(boundaryLine(decision));
  const { release, dir, approved, baseline, step } = decision;
  const selection = protectedSelection(project, options.task, options.head, undefined, path.join(dir, 'bin/task.mjs'));
  if (selection.condition === 'PAUSED') throw new Error(`${options.task} is paused; nothing to recheck`);
  if (!selection.work) return { noWork: { status: 'no-work', verdict: 'no-work', problems: [], recorded: null,
    message: `${options.task} has no selected finding and no uncovered code target; nothing to recheck (${selection.reason})` } };
  const limits = releaseLimits(dir);
  const dayBefore = todaySpend(project);
  const refusal = dayRefusal(dayBefore, limits);
  if (refusal) throw new Error(refusal);
  // A protected recheck stages its checkout in the store's step-boundary folder, not in the Archon home (DH-1552).
  const disk = diskCheck(dir, path.join(storeDir(), 'step-boundary'));
  if (!disk.ok) throw new Error(`${disk.line}; nothing launched`);
  console.error(disk.line);
  // The Claude key goes to the supervisor's helper only; it is read again here and must still be the key admission approved.
  let supervisorEnv;
  if (approved.route === 'claude') {
    if (claudeKey(process.env, release).digest !== approved.key.digest) throw new Error(`${KEY_VAR} changed after admission; nothing launched`);
    supervisorEnv = { [KEY_VAR]: process.env[KEY_VAR] };
  }
  const boundary = stageBoundary(project, options.launchId, { ...approved, workflowFile: workflowFile(dir, workflow) }, selection, baseline);
  const message = `${selection.id} code ${selection.head} --hb-protected-recheck`;
  const billing = runChargeMode(release, process.env, workflow);
  const control = { ...boundary, release: release.id, lockFingerprint: release.lockFingerprint, builder: release.builder,
    ...step, route: approved.route, workflow, message, billing };
  writeJsonAtomic(path.join(boundary.dir, 'launch.json'), control);
  return { boundary: control, supervisorEnv, limits, dayBefore, billing, message, ledgerBefore: selection.ledger };
}

export function prepareRun(project, workflow, message, options) {
  return withProgress(() => prepareRunBody(project, workflow, message, options));
}

// The release selector's refusal for an explicit --profile, raised before a claim or a launch asks for it (DH-1171): the
// same resolution a launch makes, for each AI workflow the caller may start. Nothing is started or recorded.
export function checkProfileSelection(project, workflows, requested, env = process.env) {
  const release = activeRelease(project);
  for (const workflow of workflows) {
    let steps = [];
    try { steps = workflowSteps(project, workflow); } catch { /* not a rendered harness workflow */ }
    resolveRunProfile(release, releasePath(project, release.id), { workflow, requested, steps, env });
  }
}

// Delivery checks the same subscription before taking ownership of a READY task.
export function buildQuotaStop(project, profile, env = process.env) {
  const workflow = 'hornbook-task';
  let installed;
  try { installed = workflowSteps(project, workflow); } catch { return null; }
  if (!installed.length) return null;
  const release = activeRelease(project);
  const selection = resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps: installed, env });
  if (selection) return quotaStop(release, selection, profileSteps(project, release, selection), profileEnv(selection, env).env);
  return quotaStop(release, null, installed, claudeEnv(claudeConfig(release.archon, env), env).env);
}

// The step a setup never pushed still needs before a run is cut from the workflow remote, or null (DH-3065). Another
// checkout may have pushed it, or this clone never fetched the branch, so it is fetched before either is asked for. A task with an integration branch of
// its own is cut from that one, so a setup it holds is enough.
export function unsavedSetup(project, task, route = routeOf(project).route) {
  const step = setupStep(project, route);
  if (!step) return null;
  const own = task && taskScript(project, ['show', task, '--json']).meta?.integration;
  if (own && committedState(project, route.ref(own), 'active.json').ok) return null;
  if (step.state === 'uncommitted') return step;
  const { missing } = fetchBranch(project, releaseTarget(project, route).branch ?? git(project, 'branch', '--show-current').stdout.trim(), route);
  return setupStep(project, route, { missing });
}

// The sign-in stop of a workflow a delivery is about to start, read before it claims or launches anything (DH-3065). What
// keeps the workflow or its folder from being read is the launch's own refusal.
export function workflowSignInStop(project, workflow, profile) {
  try {
    const release = activeRelease(project), env = archonEnv(release);
    const steps = workflowSteps(project, workflow, release);
    if (resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps, env })) return null;
    const config = claudeConfig(release.archon, env);
    return signInStop(steps, { project, env: claudeEnv(config, env).env, folder: namedFolder(config) });
  } catch { return null; }
}

// The same stop for a stopped run about to be continued, in the environment and account it goes on with (DH-3086).
export function continuedSignInStop(project, { detail, profile, env, claudeConfig: config }) {
  try { return signInStop(workflowSteps(project, detail.workflow_name, activeRelease(project)), { project, env, profile: !!profile, folder: namedFolder(config) }); } catch { return null; }
}

function prepareRunBody(project, workflow, message, { branch, noWorktree, task, actor, subject, head, claimed, queryTimeout = 180000, namingMs, requireStepBoundary, launchId, guardedTaskLaunch, quotaSource, profile, overrideQuota } = {}) {
  const kind = currentWorkflow(workflow);
  const route = runRoute(project);
  // A protected recheck keeps its own dedicated account, so an explicit profile is refused before anything starts.
  if (requireStepBoundary && profile !== undefined) throw new Error(PROTECTED_PROFILE_REFUSAL);
  // A landing run has no model step a profile selects, so an explicit profile is refused rather than silently ignored.
  if (kind === INTEGRATE && profile !== undefined) throw new Error(`workflow ${workflow} has no AI step, so it takes no --profile`);
  // The protected recheck still reads origin only; its private route belongs to a later slice. hornbook-integrate lands on
  // the route's remote (DH-1075).
  if (route.key && requireStepBoundary) throw new Error('a protected recheck is unavailable on a private workflow route; nothing launched');
  if (requireStepBoundary) return prepareProtectedRun(project, workflow, { task, subject, head, branch, noWorktree, claimed, message, launchId });
  refuseObsoleteWorkflow(project, workflow);
  validateRunTargetOptions(workflow, { task, subject, head });
  if (kind === TRYOUT) checkTryoutStart(task, (args) => taskScript(project, args));
  // A missing provider refuses before the task guard, admission or a stale-run read starts Archon (issue #232).
  // A project with no readable release is refused below, where the refusal is recorded.
  let gap = null;
  try { gap = providerGap(project, activeRelease(project)); } catch { /* refused in the preparation below */ }
  if (gap) throw new Error(`${gap.message}; nothing launched`);
  if (guardedTaskLaunch?.check) {
    try { requireRunActor(kind, task, actor); } catch (error) { throw briefPointer(error); }
    guardedTaskLaunch.check();
  }
  if (kind === RECHECK) {
    // Capture the task version or the task branch head at launch: fetch both before the selection reads them.
    const fetched = onRoute(project, route, ['fetch', '-q'], [`+refs/heads/hb/*:${route.ref('hb/*')}`]);
    if (!fetched.ok) throw new Error(`cannot fetch the ledger and task branches before the recheck: ${fetched.stderr.trim() || `git exited ${fetched.status}`}`);
    const sel = selectRecheckTarget(project, task, subject, head);
    if (!sel.work) return { noWork: { status: 'no-work', verdict: 'no-work', problems: [], recorded: null, message: `${task} has no selected ${sel.subject} finding and no uncovered ${sel.subject} target; nothing to recheck (${sel.reason})` } };
    message = `${task} ${sel.subject} ${sel.target}`;
  }
  if (kind === ADJUDICATE) {
    if (!task) throw new Error(`${ADJUDICATE} needs --task`);
    const sel = taskScript(project, ['findings', task, ...(subject !== undefined ? ['--subject', subject] : []), '--json']);
    if (sel.condition === 'PAUSED') throw new Error(`${task} is paused; nothing to adjudicate`);
    if (!sel.findings.length) return { noWork: { status: 'no-work', verdict: 'no-work', problems: [], recorded: null, message: `${task} has no open material ${sel.subject} findings; nothing to adjudicate` } };
    // Both subjects run on the current branch: a code finding is read at its own head from the shared object store.
    message = `${task} ${sel.subject}`;
  }
  let pre, launch, messageFile = null, workflowSourceDir = null, view = null;
  let plain, release, selection;
  try {
    precheck(personalFiles(process.env));
    release = activeRelease(project);
    // A mistyped name (hb run status <id>) is refused before the stale-run read or a supervisor starts Archon (DH-1456);
    // with no installed workflow folder there is no list to check the name against.
    const installedFile = workflowFile(project, workflow, 'installed');
    if (exists(path.dirname(path.dirname(installedFile))) && (!/^[A-Za-z0-9][\w-]*$/.test(workflow) || !exists(installedFile))) {
      throw new Error(`${workflow} is not a workflow of the active release ${release.id}; nothing launched\n` +
        'To list runs use hb runs recent, to check one use hb run --check <run-id>, and hb brief shows claims, runs and next steps.');
    }
    // The selected engine's home, so a stale run and its release command are read where the run lives (DH-1152).
    plain = archonEnv(release);
    // Resolve the provider profile before any Archon read, so a roster-only, model-free, unknown or unavailable
    // selection refuses without starting anything (DH-1170). The outer catch records the refusal.
    let profileSteps = [];
    try { profileSteps = workflowSteps(project, workflow); } catch { /* not a rendered harness workflow */ }
    selection = resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps: profileSteps, env: process.env });
    // Warn about and release stale runs before the launch reads its base: the delivery a warning makes moves the
    // claimed task branch this managed run is cut from, and the review walk must span the delivered commits (DH-1187).
    // A missing Archon is named later, after the preflight refusals that need no Archon. A release whose key or step
    // credential is missing refuses in launchEnv, as before, so its launch starts no Archon read for the warning first.
    let staleBin = null;
    try { staleBin = archonBinFor(release); } catch { /* preflight or the launch names the missing tool */ }
    const unbound = modelFree(project, workflow, selection ? selection.profile.models : release.archon?.models);
    let ready = null;
    try { ready = launchEnv(release, selection ? { ...plain, ...piChildVars(selection, plain) } : plain, unbound); } catch { /* refused where the launch builds its environment */ }
    const signIn = ready && signInStop(profileSteps, { project, env: ready.env, profile: !!selection, folder: namedFolder(ready.claude.config) });
    if (signIn) throw Object.assign(new Error(signIn.message), { oneLine: true });
    if (staleBin && ready) for (const s of staleRuns(project, { timeout: queryTimeout, env: plain, bin: staleBin })) {
      const { text } = abandonAdvice(staleBin, project, s.id, plain, queryTimeout);
      console.error(appendAdvice(`hb: run ${s.id} (${s.workflow}) is marked running but its owner, process ${s.pid} on this machine, has gone; ${resumeFirst(s.id, s.workflow)}release it with: ${releaseCommand(staleBin, s.id, plain)}`, text));
    }
    launch = kind === INTEGRATE
      ? launchIntegrate(project, { task, actor, noWorktree, listRuns: () => archonJson(project, ['workflow', 'runs', '--limit', '1000']) }) : null;
    pre = launch ? { message: launch.message, integration: launch.integration } : preflightRun(project, workflow, message, { noWorktree, task, actor, branch, claimed, env: process.env, prepareSteps: true, reserveRefresh: guardedTaskLaunch?.reserveRefresh, profile, profileSelection: selection, profileResolved: true });
    if (pre.noWork) return { noWork: pre.noWork };
    if (guardedTaskLaunch?.revalidateSource && !noWorktree) {
      const ref = pre.baseTip ?? (task ? route.ref(pre.base) : fetchBranch(project, pre.base, route).ref);
      if (!ref) throw deferredLaunch('cannot verify the launch source on ' + route.alias + '; check the base branch and retry');
      verifyLaunchSource(project, ref);
    }
  } catch (err) {
    const r = recordRefusal(project, err, { workflow, task, runTask: filer(project) });
    if (r.line) console.error(r.line);
    throw err;
  }
  try {
  // The recovery decision promises only what a supported mechanism can do; claiming one without launch wiring would
  // record a resume that never happened.
  if (pre.recovery?.action === 'resume') throw new Error('this release reports a cross-run implement resume mechanism, but this hb has no launch wiring for it; nothing launched');
  const checkStepRelease = (id) => {
    if (pre.stepRelease && pre.stepRelease !== id) {
      throw new Error(`The active release changed from ${pre.stepRelease} to ${id ?? '(none)'} during run preparation. Nothing launched. Retry on the active release.`);
    }
  };
  // The stale warning may have run a while; the active release this run starts on is read again, as before, with its
  // engine home, so the launch never pairs one release with another release's home.
  release = activeRelease(project);
  plain = archonEnv(release);
  checkStepRelease(release.id);
  // The effort this run starts with, for every launch: the provenance gate records it from HB_RUN_EFFORT (DH-2274). Only a
  // hornbook-task run with a task applies a level of its own, the card's or economy's, and only that run prints the line.
  const effort = kind === 'hornbook-task' && task ? taskEffort(project, release, selection, workflow, task, pre) : null;
  const started = effort ?? runEffort(project, release, selection, workflow, task, null);
  // The provider profile this fresh run selected, and the model facts of its compiled variant: the run's keys, routing,
  // charge mode and steps are judged for the variant it will actually run, not the conventional render (DH-1170).
  const archonForRun = selection ? { ...release.archon, models: selection.profile.models, modelSource: null } : release.archon;
  // A config-folder profile is resolved as this launch's own folder, so runEnv validates and strips it exactly as one.
  // A Pi vendor's child is set from its selected source first, so the key check judges the key the run will get.
  const selectedPlain = selection ? { ...plain, ...piChildVars(selection, plain) } : plain;
  const folderPlain = selection?.configDir ? { ...selectedPlain, [HB_VAR]: selection.configDir } : selectedPlain;
  const launchResult = launchEnv(release, folderPlain, modelFree(project, workflow, archonForRun?.models), archonForRun);
  const claude = selection ? { ...launchResult.claude, line: null } : launchResult.claude;
  const baseEnv = launchResult.env;
  const profiled = selection ? profileEnv(selection, baseEnv) : { env: baseEnv, removed: [] };
  const env = profiled.env;
  const bin = archonBinFor(release);
  // A workflow hb cannot read names no agent CLI, so nothing is asked for it.
  let aiSteps = [];
  try { aiSteps = selection ? profileSteps(project, release, selection) : workflowSteps(project, workflow); } catch { /* not a rendered harness workflow */ }
  const billing = selection ? chargeMode(aiSteps.map((step) => step.provider), env) : runChargeMode(release, env, workflow);
  const stop = !quotaSource && quotaStop(release, selection, aiSteps, env);
  if (stop && !overrideQuota) throw Object.assign(new Error(stop), { quotaRefusal: true });
  const quotaDomain = launchHoldDomain(aiSteps, env);
  const deepseek = selection ? selection.deepseek : aiSteps.some(onDeepseek);
  // The run's own environment, the files where Archon may name the Claude Code executable (DH-1626) and the pinned
  // Archon version, whose order the check follows (DH-1806).
  const archonHomeDir = env.ARCHON_HOME || archonBase(env);
  const brokenCli = agentCliProblem(aiSteps, { env, engine: release.tools?.archon?.version, configFiles: claudeConfigFiles(project, archonHomeDir) });
  if (brokenCli) throw new Error(brokenCli);
  // A task launch's guard has just read the selected home's run lists; a read with the same arguments takes that answer
  // instead of asking Archon again (DH-1493).
  const answered = (limit) => guardedTaskLaunch?.listings?.get(JSON.stringify(['workflow', 'runs', '--limit', String(limit)]));
  if (kind === 'hornbook-task' && !guardedTaskLaunch?.capacityChecked)
    checkBuildCapacity(project, task, release, guardedTaskLaunch);
  // The run starts in the selected engine's home; a row from the other known home still counts for the day's spend.
  const listings = engineListings(project, { limit: 1000, release, timeout: queryTimeout, selectedListing: answered(1000) });
  const selected = listings.find((e) => e.selected);
  const listing = selected?.listing;
  if (!Array.isArray(listing?.runs)) throw new Error(`daily spend unavailable: an Archon home could not be read (${selected?.home ?? plain.ARCHON_HOME}); nothing launched`);
  // A route is held by a quota wait this project's run list shows, a fresh failure it recorded, or an uncleared credits
  // hold. A launch waits when one of the workflow's own step routes is held; other workflows start as before. A profiled
  // launch on one Claude login, or one Codex account, is not held by a hold proved to be another's (DH-2141, DH-2397).
  const held = holdsForWorkflow(project, workflow, {
    steps: aiSteps, domain: quotaDomain, account: claudeAccount(selection?.accounts), codexAccount: codexAccount(selection?.accounts),
    runs: listing.runs, readDetail: (id) => archonJson(project, ['workflow', 'get', id, '--verbose'], queryTimeout, release),
  });
  if (held.length) throw new Error(holdRefusal(held[0], actor));
  const baselineRuns = guardedTaskLaunch?.rows ?? (namingMs > 0 ? completeRunListing((limit) => archonJson(project, ['workflow', 'runs', '--limit', String(limit)], queryTimeout, release), listing) : listing.runs);
  const before = new Set(baselineRuns.map((r) => r.id));
  // The limits of the active release, the one this run starts on; today's spend is read once, before the run.
  const limits = releaseLimits(releasePath(project, release.id));
  const billings = runBillings(project);
  const dayBefore = withProtectedSpend(project, homeDay(project, listings, (id) => billings.get(id) ?? 'charged', deepseekReader(project), { timeout: queryTimeout, answered }));
  const refusal = dayRefusal(dayBefore, limits);
  if (refusal) throw new Error(refusal);
  // DH-1552: a launch that makes a worktree (an integration always does) checks the free space where Archon makes it,
  // before any message file, delivery line or workflow run; a refusal deletes nothing.
  const disk = launch || !noWorktree ? diskCheck(releasePath(project, release.id), path.join(plain.ARCHON_HOME, 'workspaces')) : null;
  if (disk && !disk.ok) throw new Error(`${disk.line}; nothing launched`);
  const estimateLines = launchEstimateLines(project, { ...release, archon: archonForRun }, workflow, { task, deepseek, limits });
  const gitConfig = harnessGitConfig(process.env);
  // Archon requires an origin base; the pinned local base is the cut point. A private route pins the base's private tip.
  const where = launch ? ['--branch', branch ?? `hb/${workflow}-${launch.launch}`, '--base', launch.integration, '--from', launch.base]
    : noWorktree ? ['--no-worktree'] : ['--branch', branch ?? (kind === 'hornbook-task' && task ? `${branchName(workflow)}${randomBytes(8).readBigUInt64BE()}` : branchName(workflow)), '--base', pre.base, ...(pre.baseTip ? ['--from', pre.baseTip] : [])];
  const readonly = readOnlyValue(project, route);
  // A hornbook-conflict run is delivered to hb/task/<id> too, so it carries the same launch proof (DH-1360).
  let deliveryLaunch = (kind === 'hornbook-task' || kind === CONFLICT) && task && !branch && !noWorktree
    ? { task, branch: where[1], taskBranch: pre.base, ...(pre.recovery && { recovery: pre.recovery }), ...(quotaSource && { quotaSource }),
      // A conflict run names the integration branch its release anchor must stay on (DH-1701).
      ...(kind === CONFLICT && pre.integration && { integration: pre.integration }) } : null;
  // The per-run workflow source: the selected profile's compiled variant and, for a task run, the card's or economy's
  // effort override composed into it. The installed tree and the release stay byte-identical; removing the folder belongs to the launcher
  // that owns the run. It is written once every other refusal passed, after the branch and base.
  let runProfile = null;
  const override = effort?.override;
  if (selection || override) {
    const written = writeWorkflowSource(project, release, workflow, {
      level: override, profile: selection?.id ?? null,
    });
    workflowSourceDir = written.dir;
    where.push('--workflow-source', workflowSourceDir);
    if (selection) runProfile = profileRecord(selection, written.source);
  }
  // Keep Run input followed by Claim baseline as the terminal suffix parsed by the provenance gate. The profile line is
  // echoed into provenance.json by the gate and carried into the run record.
  let launchMessage = deliveryLaunch ? pre.message.replace('\nRun input:', `\nHost launch branch: ${deliveryLaunch.branch}\nRun input:`) : pre.message;
  if (runProfile) {
    const line = `Provider profile: ${runProfile.id} ${runProfile.variant}`;
    launchMessage = /\nRun input:/.test(launchMessage) ? launchMessage.replace('\nRun input:', `\n${line}\nRun input:`) : `${launchMessage}\n${line}`;
  }
  // The final message decides the route's limits; the file is written only after every refusal check passed.
  const messageRoute = runMessageRoute(project, workflow);
  checkRunMessage(workflow, messageRoute, launchMessage);
  messageFile = messageRoute === 'file' ? prepareMessage(launchMessage) : null;
  if (deliveryLaunch) {
    const resolved = git(project, 'rev-parse', '--verify', `${route.ref(pre.base)}^{commit}`);
    const baseline = pre.baseTip ?? (resolved.ok ? resolved.stdout.trim() : null);
    // The route binds the launch to its destination; a later delivery, record or continuation checks it again.
    deliveryLaunch = { ...deliveryLaunch, ...(route.key && { route: routeId(route) }), actor, version: pre.sourceFacts?.version ?? null,
      claimBaseline: pre.sourceFacts?.claimBaseline ?? null, claimReceipt: pre.sourceFacts?.claimReceipt ?? null,
      baseline, release: release.id,
      messageHash: createHash('sha256').update(launchMessage).digest('hex') };
  }
  // Written last, after every refusal: the view holds the private URL until the worktree is cut (restoreBaseView).
  // An integration on a private route has Archon look its base up on the private remote, at the pinned target (DH-1075).
  // The view numbers its GIT_CONFIG entry after those of the run environment it is merged into (DH-1551).
  const runEnv = withEffort(agentPoolEnv(project, runGitEnv(project, release.id, stepEnv(runChildEnv(env, readonly, pre.integration, route.prefix, bin), { rtk: pinnedRtk(release) }, pre.preparedPath)),
    { workflow: kind, fastLane: () => taskFastLane(project, task), artifacts: poolArtifacts(project, env.ARCHON_HOME || plain.ARCHON_HOME), rtk: pinnedRtk(release), configFiles: claudeConfigFiles(project, archonHomeDir) }), started);
  view = pre.baseTip ? workflowBaseView(project, route, pre.base, pre.baseTip, runEnv, !!launchId) : launch && route.key ? workflowBaseView(project, route, launch.integration, launch.target, runEnv, !!launchId) : null;
  const prep = { engine: release.tools?.archon?.version, message: messageFile ? messageFile.text : launchMessage, messageFile, integration: pre.integration, launch, bin, plain, env: runEnv, gitConfig,
    route, view, limits, dayBefore, billing, quotaDomain, ...(deepseek && { deepseek: true }), where, before, ledgerBefore: ledgerTip(project, route), deliveryLaunch, workflowSourceDir,
    warnings: [...(stop ? [stop] : []), ...(runProfile ? [profileLine(runProfile)] : []), ...(claude.line ? [claude.line] : []), ...(pre.warnings ?? []), ...piCatalog(aiSteps, env).warnings.map(w => `hb: warning: ${w}`), ...(disk ? [disk.line] : []), ...estimateLines, ...noCheckWarnings(project, release.id, kind).map((w) => `hb: ${w}`)],
    ...(runProfile && { profile: runProfile }), claudeConfig: claude.config, sessions: release?.sessions?.[workflow] ?? {} };
  if (pre.stepRelease) checkStepRelease(readActive(project).release);
  // Both foreground and detached launchers use this preparation. Persist before
  // either can start a supervisor or Archon.
  if (deliveryLaunch && kind === 'hornbook-task') readRunJournal(project, task);
  if (deliveryLaunch && !guardedTaskLaunch) writeDeliveryLine(project, { workflow, deliveryLaunch });
  // Printed here, so every launcher shows the warning before the run it starts.
  for (const warning of prep.warnings) console.error(warning);
  // The step caps this run starts with (DH-1051), a profiled run's from its profile (DH-1645); a release built before
  // derived caps has no record and prints no line.
  const caps = capsLine(workflow, selection ? selection.profile.stepCaps : limits.stepCaps);
  if (caps) console.error(caps);
  if (effort) for (const line of effortLines(effort)) console.error(line);
  return prep;
  } catch (error) {
    removeMessageFile(messageFile?.dir);
    removeTempDir(workflowSourceDir);
    restoreBaseView(project, view, null, true);
    if (launch) settleFailedLaunch(project, { ...launch, started: false }, workflow, error);
    throw error;
  }
}

export function settleFailedLaunch(project, launch, workflow, error) {
  try {
    if (launch.started === false || error?.syscall?.startsWith('spawn')) return settleLaunch(project, launch, null, 0, true);
    const ids = archonJson(project, ['workflow', 'runs', '--limit', '1000']).runs
      .filter((r) => r.workflow_name === workflow && String(r.user_message ?? '').trim() === launch.message).map((r) => r.id);
    settleLaunch(project, launch, ids.length === 1 ? ids[0] : null, ids.length);
  } catch { /* preserve the original error */ }
}

// Publish the usual delivery proof once the common launch attempt identifies its run.
export function resolveTaskLaunch(project, task, actor, inventory, options = {}) {
  return inspectTaskLaunch(project, task, actor, inventory, { ...options, settle: (attempt, row) => {
    if (!attempt.deliveryLaunch || !row) return;
    const entry = { workflow: attempt.workflow, deliveryLaunch: attempt.deliveryLaunch, run: row.id };
    const save = (dir) => {
      if (!deliveryLines(dir, task).some((known) => known.run === row.id)) writeDeliveryLine(dir, entry);
    };
    if (repositoryOf(attempt.project) === repositoryOf(path.resolve(project))) save(attempt.project);
    if (options.adopt && project !== attempt.project && attempt.deliveryLaunch.actor === actor) save(project);
  } });
}

// namingMs bounds the wait for Archon to name the run (a launch that holds a lock until then); namingTimer is how the bound
// is set, injected by tests the way signals is. Neither applies to a launch that does not pass namingMs.
export async function runWorkflow(project, workflow, message, { branch, noWorktree, task, actor, subject, head, claimed, signals = process, queryTimeout = 180000, pollMs = 15000, lock, onNamed, namingMs, guardedTaskLaunch, namingTimer = setTimeout, profile, quotaSource } = {}) {
  const prep = prepareRun(project, workflow, message, { branch, noWorktree, task, actor, subject, head, claimed, queryTimeout, namingMs, guardedTaskLaunch, profile, quotaSource });
  if (prep.noWork) return prep.noWork;
  const { bin, plain, env, gitConfig, limits, dayBefore, where, before, ledgerBefore, launch } = prep;
  message = prep.message;
  // Every read and write of this run goes through the engine home it was launched in, including its settlement.
  const engine = { home: plain.ARCHON_HOME, bin };
  // DH-1731: this process waits for the Archon process, so it owns the run's temp folder in memory and removes it below.
  let memory = null;
  let splitStorage = false;
  try {
    memory = memoryTmpFor(project);
    return await withArchonHome(engine, startRun);
  } catch (e) {
    if (launch) await withArchonHome(engine, () => settleFailedLaunch(project, launch, workflow, e));
    if (splitStorage && e.code === 'ambiguous-launch') e.message = appendAdvice(e.message, STORAGE_HINT);
    throw e;
  } finally {
    removeTempDir(memory?.dir);
    // The full message stays readable, and the per-run workflow source stays readable to Archon, until the Archon workflow
    // process has exited; the run settles above first.
    removeMessageFile(prep.messageFile?.dir);
    removeTempDir(prep.workflowSourceDir);
    restoreBaseView(project, prep.view, null, true);
  }
  async function startRun() {
  const log = statePath(project, `last-run-${process.pid}${guardedTaskLaunch ? `-${randomBytes(8).toString('hex')}` : ''}.log`);
  const guardedId = guardedTaskLaunch && launchTaskId(workflow, task, message);
  const attempt = guardedId && beginTaskAttempt(project, guardedId, workflow, message, guardedTaskLaunch.rows, log, prep.deliveryLaunch);
  let runId = null;
  let bindingError = null;
  let namedError = null;
  let stop = null;
  let limited = null;
  let poller;
  let namingBound;
  let visibilityTimer;
  let viewTimer;
  let visible = false;
  const handlers = {};
  let code;
  const quota = quotaWatcher(project);
  // A launch that ended before Archon recorded its run leaves no branch hb named for it (DH-1754).
  const dropBranch = () => {
    const line = !branch && where[0] === '--branch' ? dropUnrunBranch(project, where[1]) : null;
    if (line) console.error(line);
  };
  if (launch) launch.started = true;
  // The run's launch line, written once its id is known by whichever route finds it; the folder rides on it, so every
  // run of an applying release records its Claude config folder, found from the output or from the run list alike.
  const writeFoundRunLine = (id) => {
    // DH-1693: the Archon home the run runs under, so hb ui reads its runs from there too.
    const folder = { quotaDomain: prep.quotaDomain ?? null, ...(plain.ARCHON_HOME && { archonHome: plain.ARCHON_HOME }), ...(prep.claudeConfig && { claudeConfig: prep.claudeConfig }), ...(prep.billing && { billing: prep.billing }), ...(prep.profile && { profile: prep.profile }), ...(prep.deepseek && { deepseek: true }), ...(quotaSource && { quotaSource }) };
    if (prep.deliveryLaunch) writeDeliveryLine(project, { run: id, workflow, deliveryLaunch: prep.deliveryLaunch, ...folder });
    // Any other run given a task says so too, so the task counts as having a run until its verdict is recorded (DH-383).
    else if (task && !launch) writeDeliveryLine(project, { run: id, workflow, task, ...folder });
    else if (Object.keys(folder).length) writeDeliveryLine(project, { run: id, workflow, ...folder });
  };
  // Called once, with the run's id, when the run is named (by the output, by the run list at the naming bound, else by the run
  // list after the process ended). An error it throws is kept like bindingError and rethrown when the run ends, never raised
  // inside the stream handler.
  const named = (id) => { try { onNamed?.(id); } catch (e) { namedError ??= e; } };
  // Names the run while it goes, from the output or at the naming bound: whichever finds the id first, once, so the run is
  // spend-polled and its exit adds no second launch line or onNamed call.
  const nameRun = (id) => {
    runId = id;
    // The delivery lock can be inspected before buffered Archon output reaches disk.
    if (attempt) fs.appendFileSync(log, `run log logs/${id}.jsonl\n`);
    if (launch) { try { bindLaunch(project, launch, runId); } catch (e) { bindingError = e; } }
    // The folder is recorded at launch, on the line that names the run; a run that gets no other line gets its own.
    writeFoundRunLine(runId);
    // Archon 0.20 names the run before it cuts the branch, so the view is tried again until then. A failed try, such as a
    // file Windows still holds open, never ends the run: the next one or the forced removal at the end takes it.
    const giveUpView = () => {
      try { restoreBaseView(project, prep.view, where[1]); } catch { return; }
      if (prep.view.restored) clearInterval(viewTimer);
    };
    if (prep.view) {
      viewTimer = setInterval(giveUpView, 1000);
      giveUpView();
    }
    if (!attempt) named(runId);
    console.error(`hb: run ${runId} started`);
  };
  const confirmVisibility = () => {
    if (!attempt || visible) return;
    let result;
    try { result = resolveTaskLaunch(project, guardedId, actor, guardedTaskLaunch.inventory, { named: runId }); }
    catch { return; } // The attempt remains durable when Archon is unavailable.
    if (!result.settled) return;
    visible = true;
    clearInterval(visibilityTimer);
    if (result.row) {
      if (!runId) nameRun(result.row.id);
      named(result.row.id);
    }
  };
  let refused;
  try {
    code = await new Promise((resolve, reject) => {
      const child = spawnTaskArchon(attempt, bin, ['workflow', 'run', workflow, ...where, prep.message],
        { cwd: project, engine: prep.engine, env: { ...env, ...prep.view?.env, GIT_CONFIG_GLOBAL: gitConfig, ...memory?.env }, detached: DETACHED });
      const out = fs.createWriteStream(log, attempt ? { flags: 'a' } : undefined);
      const carry = { stdout: '', stderr: '' };
      const tail = (name) => (d) => {
        out.write(d);
        // This process's own run id, so concurrent runs of one workflow are never confused. The carry finds an id split across chunks.
        const text = carry[name] + d.toString();
        carry[name] = text.slice(-Math.max(120, STORAGE_HINT.length));
        // An accepted receipt can outlive the naming bound while its host holds it.
        if (operatorCli(prep.engine) && name === 'stdout' && /^hb archon pending$/m.test(text)) clearTimeout(namingBound);
        if (operatorCli(prep.engine)) {
          refused = text.match(/Archon refused: [\w-]+/)?.[0] ?? refused;
          // Only repeat the fixed advice. The rest of the diagnostic can contain private paths.
          if (name === 'stderr' && text.includes(STORAGE_HINT)) splitStorage = true;
        }
        const id = runId ? null : text.match(RUN_ID)?.[1];
        if (id) { nameRun(id); confirmVisibility(); }
        for (const line of d.toString().split('\n')) if (/^\[[\w-]+\] (Started|Completed|Failed|Skipped)/.test(line)) console.log(line);
      };
      const exited = () => child.exitCode !== null || child.signalCode !== null;
      // After a stop the wait ends when the process exits: a descendant may keep its pipes open, so they are let go here.
      const finish = () => { out.end(); child.stdout.destroy(); child.stderr.destroy(); resolve(child.exitCode); };
      let ended = null;
      // Archon names the run's owner { host, pid } of this process; a run is cancelled only when it is proven to be this one.
      const own = () => {
        let runs;
        try {
          runs = attempt ? guardedTaskLaunch.inventory() : namingMs > 0
            ? completeRunListing((limit) => archonTry(bin, project, ['workflow', 'runs', '--limit', String(limit), '--json'], queryTimeout, plain))
            : archonTry(bin, project, ['workflow', 'runs', '--json'], queryTimeout, plain)?.runs;
        } catch { /* an incomplete inventory cannot prove ownership */ }
        const mine = Array.isArray(runs) ? runs.filter((r) => !before.has(r?.id) && r.metadata?.execution_owner?.host === os.hostname() && r.metadata.execution_owner.pid === child.pid) : [];
        return mine.length === 1 ? mine[0].id : null;
      };
      const cancel = (id) => cancelRun(bin, project, id, plain, queryTimeout);
      // Ends the process tree of this Archon process once, then cancels the run (a stop) or records the cancel (a spend
      // stop), and only then lets the wait end. The tree goes first, so the run is never cancelled under a live process.
      const end = () => {
        ended ??= endTree(child).then(() => {
          if (stop) {
            stop.id = runId ?? own();
            if (!runId && stop.id) writeFoundRunLine(stop.id);
            if (stop.id) Object.assign(stop, cancel(stop.id));
          } else if (limited) cancelStopped();
          finish();
        });
      };
      // A stop with a reason (the naming bound) says it in place of a received signal; the signal then only sets the exit code.
      const onSignal = (signal, reason) => {
        if (stop) return;
        clearTimeout(namingBound);
        stop = { signal, id: null, status: null, text: '', reason };
        console.error(reason ? `hb: ${reason}; ending the launch` : `hb: ${signal} received; cancelling run ${runId ?? 'not yet named'}`);
        end();
      };
      // The bound on the wait for a name (DH-938): a run of this process's own is named and goes on; with none, the launch ends
      // through the stop route. A named run, a stop begun or an exited process is left alone.
      const onNamingBound = () => {
        if (runId || stop || exited()) return;
        const id = own();
        if (id) { nameRun(id); confirmVisibility(); }
        else onSignal('SIGTERM', `no run was named within ${namingMs / 1000} s`);
      };
      // The spend of the run's finished steps, read while it goes; the first limit reached cancels it in Archon.
      // The reason goes to runs.jsonl first, so the verdict (and hb run --check) reads it from there.
      const status = statusAsker();
      const poll = () => {
        if (stop || limited || exited() || !runId) return;
        const detail = status(runId, () => archonTry(bin, project, ['workflow', 'get', runId, '--verbose', '--json'], queryTimeout, plain));
        // A quota pause is recorded while Archon's process waits for the reset, once per pause (DH-1172).
        quota.watch(runId, detail, { failed: false });
        // A run that has just ended is left to the final check, so a finished run is never cancelled.
        if (!ACTIVE.includes(detail?.status) || stop || exited()) return;
        limited = checkSpend(project, { runId, workflow, detail, limits, dayBefore, billing: prep.billing, sessions: prep.sessions, claudeConfig: prep.claudeConfig });
        if (!limited) return;
        console.error(`hb: stopped: ${limited}`);
        // Archon stops a foreground run only from its own process, which cannot be interrupted from here on Windows,
        // so that process ends first and the run is cancelled in Archon when it has exited.
        end();
      };
      const cancelStopped = () => {
        const { status, text } = cancel(runId);
        if (status === null || ACTIVE.includes(status)) console.error(appendAdvice(`hb: could not stop run ${runId}: Archon reports it ${status ?? 'without a status'}; check it with: "${bin}" workflow get ${runId}`, text));
      };
      poller = setInterval(poll, pollMs);
      if (attempt) visibilityTimer = setInterval(confirmVisibility, 1000);
      if (namingMs > 0) namingBound = namingTimer(onNamingBound, namingMs);
      for (const s of STOP_SIGNALS) signals.on(s, (handlers[s] = () => onSignal(s)));
      child.stdout.on('data', tail('stdout'));
      child.stderr.on('data', tail('stderr'));
      child.on('error', reject);
      child.on('exit', () => {
        clearInterval(poller);
        clearTimeout(namingBound);
        if (stop || limited) end();
      });
      // A stop or spend stop settles through end(), after the tree has ended and the run is cancelled.
      child.on('close', (code) => { if (stop || limited) end(); else resolve(code); });
    });
  } finally {
    clearInterval(poller);
    clearInterval(visibilityTimer);
    clearInterval(viewTimer);
    clearTimeout(namingBound);
    for (const s of STOP_SIGNALS) if (handlers[s]) signals.off(s, handlers[s]);
  }
  confirmVisibility();
  if (bindingError ?? namedError) throw bindingError ?? namedError;
  if (stop) {
    const { signal } = stop;
    if (launch) cancelLaunch(project, launch, stop.id);
    if (!stop.id) dropBranch();
    return { run: stop.id, status: stop.status, verdict: stop.status === 'cancelled' ? 'cancelled' : 'interrupted', cleanup: 'unknown', signal, exitCode: 128 + os.constants.signals[signal], problems: [], recorded: null, message: appendAdvice(`${stopMessage(stop, bin, log)}; ${stop.id ? cleanupResult(bin, project, stop.id, plain, queryTimeout) : unconfirmedCleanup()}`, stop.text) };
  }
  // Archon has exited: its fetch is over, so origin's tracking ref goes back whether or not the worktree was cut.
  restoreBaseView(project, prep.view, null, true);
  if (operatorCli(prep.engine) && !runId && code === 2) {
    if (launch) launch.started = false;
    dropBranch();
    throw new Error((refused ?? 'Archon refused the start') + (splitStorage ? ': ' + STORAGE_HINT : ''));
  }
  const candidates = archonJson(project, ['workflow', 'runs']).runs.filter((r) => !before.has(r.id) && r.workflow_name === workflow && (!(launch || prep.deliveryLaunch) || String(r.user_message ?? '').trim() === message));
  const id = runId ?? (candidates.length === 1 ? candidates[0].id : null);
  if (!runId && id) { writeFoundRunLine(id); if (!attempt) named(id); }
  if (launch) settleLaunch(project, launch, id, candidates.length);
  if (namedError) throw namedError;
  if (!id) {
    dropBranch();
    throw new Error(appendAdvice(`cannot tell which run this was (${candidates.length} new runs); see ${log}`, splitStorage && STORAGE_HINT));
  }
  await settle(project, id);
  await quota.done();
  if (launch) {
    const ledgerWrites = ledgerChanges(project, ledgerBefore, prep.route);
    return { ...finishIntegrate(project, id, actor), exitCode: code, ledgerWrites };
  }
  const ledgerWrites = ledgerChanges(project, ledgerBefore, prep.route);
  const record = await verifyAndRecord(project, id, workflow, { actor, trustedId: task, message, records: !!task, lock });
  return { ...record, exitCode: code, ledgerWrites };
  }
}

// A full run id: the forms hb records, never a prefix that could name a different run between the check and the launch.
const RUN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TERMINAL_RUN = ['completed', 'failed', 'cancelled'];
const recoveryRefused = (message) => new Error(`${message}; nothing launched`);
// The end of every refusal of a resume of a run whose process is gone (DH-2801).
export const giveUpInstead = (runId, actor) => `to save its work and give the run up instead: ${waitCommand(runId, actor)}`;

// The environment a continued run's nodes get: the run's own release, its route's readonly value, the task's integration
// branch and the release's pinned rtk and LFS setting. Recovery and the decision answer both continue a run this way, so
// Archon's process runs the rest of the workflow in the environment the run's nodes expect (DH-1175).
// With the agent pool on (DH-2142) the continuation's agents take places under the run's recorded workflow and lane.
function continuedEnv(project, release, env, route, integration, bin, pool) {
  return agentPoolEnv(project, runGitEnv(project, release.id, stepEnv(runChildEnv(env, readOnlyValue(project, route), integration, route.prefix, bin), { rtk: pinnedRtk(release) })),
    { ...pool, rtk: pinnedRtk(release), configFiles: claudeConfigFiles(project, env.ARCHON_HOME || archonBase(env)) });
}

// The agent pool's facts of a run (DH-2142): whether its task is on the fast lane (null when the task cannot be read),
// and the folder holding the project's run artifacts in an Archon home. shortcut: a project with no workspace folder in
// that home yet (its first run there) gets none, so that run writes no agent-pool.jsonl lines; upgrade if it matters.
function taskFastLane(project, task) {
  if (!task) return false;
  try {
    const derived = taskScript(project, ['show', task, '--no-fetch', '--json'])?.derived;
    return derived ? !!derived.fastLane?.selected : null;
  } catch { return null; }
}
const poolArtifacts = (project, home) => {
  const [folder] = home ? workspaceFolders(project, [{ home }]) : [];
  return folder ? path.join(folder, 'artifacts', 'runs') : '';
};

// Everything a continuation needs, read before anything is written or started. Every refusal names the route that
// remains. The caller runs this again under the run lock, so a state that moved while it waited is refused there.
// A build Archon still shows as running although its process is gone is resumed as it is: Archon takes it over itself
// (DH-2801). `before.goneOwner` holds that process, and every refusal of such a run also says how to give it up.
export function prepareRecovery(project, options = {}) {
  const cutOff = {};
  try { return eligibleRecovery(project, options, cutOff); } catch (e) {
    if (cutOff.owner) e.message = `${e.message}; run ${options.runId} is shown as running but its process is gone; ${giveUpInstead(options.runId, options.actor)}`;
    throw e;
  }
}

function eligibleRecovery(project, { mode, runId, actor }, cutOff) {
  try { readRunJournal(project); } catch (error) { throw recoveryRefused(error.message); }
  if (protectedLaunchOf(project, runId)) throw recoveryRefused('protected rechecks cannot be resumed or adopted; start a fresh recheck with --require-step-boundary');
  if (!RECOVERY_MODES.includes(mode)) throw new Error(`recovery mode must be resume or adopt, not ${mode}`);
  { const held = RUN_UUID.test(String(runId ?? '')) ? quotaCustodyRefusal(project, runId) : null; if (held) throw recoveryRefused(held); }
  if (!RUN_UUID.test(String(runId ?? ''))) throw recoveryRefused(`recovery needs the full run id (8-4-4-4-12 hex digits), not ${JSON.stringify(runId ?? '')}`);
  if (!/^[a-z]+:\S+$/.test(actor ?? '')) throw recoveryRefused(`recovery records its actor; pass --as <host>:<name> (or set HB_ACTOR), not ${JSON.stringify(actor ?? '')}`);
  let detail;
  try { detail = archonJson(project, ['workflow', 'get', runId, '--verbose'], STATUS_READ_MS, activeRelease(project)); }
  catch (e) { throw recoveryRefused(`run ${runId} cannot be read: ${e.message}; check the id with hb runs report or archon workflow runs`); }
  if (detail.status === 'running' && ownerGone(detail)) {
    if (mode !== 'resume' || currentWorkflow(detail.workflow_name) !== 'hornbook-task') throw recoveryRefused(goneAnswer(runId, detail.workflow_name, actor));
    cutOff.owner = detail.metadata.execution_owner.pid;
  }
  if (currentWorkflow(detail.workflow_name) !== 'hornbook-task') {
    throw recoveryRefused(`run ${runId} is ${detail.workflow_name ?? 'an unknown workflow'}, not hornbook-task; only a hornbook-task run can be continued`);
  }
  const artifacts = runArtifacts(detail, runId);
  const provenance = readJson(path.join(artifacts, 'provenance.json'), null);
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) {
    throw recoveryRefused(`run ${runId} has no readable provenance.json at ${artifacts}; its recorded artifacts are needed for recovery`);
  }
  let rows;
  try { rows = readRunJournal(project, provenance.criteriaSnapshot?.id); } catch (error) { throw recoveryRefused(error.message); }
  const proof = rows.findLast(row => row.run === runId && currentWorkflow(row.workflow) === 'hornbook-task' && row.deliveryLaunch)?.deliveryLaunch;
  if (!proof) {
    throw recoveryRefused(`run ${runId} has no host launch proof in ${stateRel(project, 'runs.jsonl')}; only a managed run started with hb run hornbook-task --task <ID> --as <actor> can be continued; start over with that command`);
  }
  const task = String(detail.user_message ?? '').match(/^Backlog task (\S+)(?:\s|$)/)?.[1] ?? null;
  if (!task) throw recoveryRefused(`run ${runId} does not carry a Backlog task message; recovery is only for a managed task run`);
  if (proof.task !== task) throw recoveryRefused(`run ${runId} carries task ${task}, but its host launch proof names ${proof.task ?? 'none'}; the evidence disagrees, so nothing can be continued safely`);
  if (proof.actor !== actor) {
    throw recoveryRefused(`run ${runId} was launched as ${proof.actor ?? 'an unnamed actor'}, but --as names ${actor}; recovery must be run by the active claimant and never transfers a claim`);
  }
  if (!proof.claimReceipt) {
    throw recoveryRefused(`run ${runId} was launched before its claim receipt was recorded with the launch proof; the claim cannot be proven unchanged; start over with hb run hornbook-task --task ${task} --as ${actor}`);
  }
  // The task, its claim and the exact version the run loaded must be the same ones the launch recorded.
  const show = taskScript(project, ['show', task, '--json']);
  const status = taskScript(project, ['status', task, '--json']);
  const claim = status.claim;
  if (!claim) throw recoveryRefused(`${task} is not claimed; recovery does not create or transfer a claim; claim it first with hb task claim ${task} --as ${actor}`);
  if (claim.actor.id !== actor) throw recoveryRefused(`${task} is claimed by ${claim.actor.id}, not ${actor}; only the active claimant can continue its run, and recovery never transfers a claim`);
  if (claim.receipt !== proof.claimReceipt) throw recoveryRefused(`${task} is now claimed by receipt ${claim.receipt ?? 'none'}, but run ${runId} launched under ${proof.claimReceipt}; the claim changed, so the run cannot be continued`);
  if ((claim.baseline ?? null) !== (proof.claimBaseline ?? null)) throw recoveryRefused(`${task}'s claim baseline is ${claim.baseline ?? 'none'}, but run ${runId} launched on ${proof.claimBaseline ?? 'none'}; the claim changed, so the run cannot be continued`);
  if (status.version !== show.version || !status.gates?.some((g) => g.into === 'IMPLEMENTING' && g.ok)) {
    throw recoveryRefused(`${task}'s current claim is not authorized for the current task version; recover only a run whose claim still authorizes its implementation`);
  }
  if (show.version !== proof.version) {
    throw recoveryRefused(`${task} is now version ${String(show.version).slice(0, 12)}, but run ${runId} loaded ${String(proof.version ?? 'none').slice(0, 12)}; the task changed after the run started; start over with hb run hornbook-task --task ${task} --as ${actor}`);
  }
  const named = String(provenance.task ?? '').match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1] ?? null;
  const mismatch = [
    ['task', named, task],
    ['run', provenance.run, runId],
    ['workflow', provenance.workflow, detail.workflow_name],
    ['branch', provenance.branch, proof.branch],
    ['baseline', provenance.baseline, proof.baseline],
    ['claim baseline', provenance.claimBaseline, proof.claimBaseline],
    ['release', provenance.release, proof.release],
    ['criteria snapshot', provenance.criteriaSnapshot?.id, task],
  ].find(([, got, want]) => got !== want);
  if (mismatch) {
    throw recoveryRefused(`run ${runId}'s provenance ${mismatch[0]} is ${mismatch[1] ?? 'none'}, but its launch proof records ${mismatch[2] ?? 'none'}; the evidence disagrees, so nothing can be continued safely`);
  }
  const snapshotVersion = String(provenance.criteriaSnapshot?.version ?? '');
  if (!snapshotVersion || !String(proof.version).startsWith(snapshotVersion)) {
    throw recoveryRefused(`run ${runId}'s provenance names criteria version ${snapshotVersion || 'none'}, which is not the launched version ${String(proof.version ?? 'none').slice(0, 12)}; the evidence disagrees`);
  }
  if (detail.checkout_baseline?.commit !== proof.baseline) {
    throw recoveryRefused(`Archon records run ${runId}'s baseline as ${detail.checkout_baseline?.commit ?? 'none'}, but its launch proof records ${proof.baseline ?? 'none'}; the evidence disagrees`);
  }
  // The run continues on the release it started on. A changed active release refuses rather than migrating the run.
  const active = readActive(project);
  // A release id whose record is missing is not the release the run started on, even when the id happens to match.
  const current = active.release && active.release === proof.release ? activeRelease(project) : null;
  if (!current || current.id !== proof.release) {
    throw recoveryRefused(`the active release is ${active.release ?? 'none'}, but run ${runId} started on ${proof.release ?? 'none'}; activate that release (hb activate ${proof.release ?? '<release>'}) or start over with hb run hornbook-task --task ${task} --as ${actor}; recovery never migrates a run across releases`);
  }
  if (provenance.builder?.fingerprint && active.builder?.fingerprint && provenance.builder.fingerprint !== active.builder.fingerprint) {
    throw recoveryRefused(`run ${runId} was built by host ${provenance.builder.fingerprint}, but the active release records ${active.builder.fingerprint}; reactivate the release the run started on, or start over with hb run hornbook-task --task ${task} --as ${actor}`);
  }
  if (provenance.lockFingerprint && active.lockFingerprint && provenance.lockFingerprint !== active.lockFingerprint) {
    throw recoveryRefused(`run ${runId}'s lock fingerprint is ${provenance.lockFingerprint}, but the active release records ${active.lockFingerprint}; the release changed, so the run cannot be continued; start over with hb run hornbook-task --task ${task} --as ${actor}`);
  }
  // A live owner is running the work already; recovery never takes its lane.
  const owner = detail.metadata?.execution_owner;
  if (owner?.host === os.hostname() && Number.isInteger(owner.pid) && !gone(owner.pid)) {
    throw recoveryRefused(`run ${runId} still has a live owner process (pid ${owner.pid}) on this machine; wait for it to end or stop it first`);
  }
  if (mode === 'resume') {
    // Archon resumes a run paused on a usage limit before its reset time too; while the limit holds, it pauses again.
    if (detail.status !== 'failed' && !pausedOnQuota(detail) && !cutOff.owner) {
      const takes = '--resume continues only a failed run or one paused on a usage limit, and a running one whose process on this computer is gone';
      const elsewhere = detail.status === 'running' && owner?.host && owner.host !== os.hostname() ? `, owned by process ${owner.pid} on ${owner.host}, which hb cannot check from here` : '';
      throw recoveryRefused(detail.status === 'paused'
        ? `run ${runId} is paused, not failed; ${decisionWaitOf(detail) ? `record each answer, then continue with hb run --answer ${runId} --as ${actor}` : `finish or abandon the pause, then check it with hb run --check ${runId} --as ${actor}, or start over`}; ${takes}`
        : `run ${runId} is ${detail.status}${elsewhere}; ${takes}; use --adopt for an ownerless terminal run, or start over`);
    }
    // The adopted run is the continuation of this source's work; resuming the source beside it would run two Archon runs
    // on one worktree, and its stale nodes would repeat work the adopted run already did.
    const adoptedAs = adoptionOf(project, runId);
    if (adoptedAs) {
      throw recoveryRefused(`run ${runId} was already adopted as run ${adoptedAs}; an adopted source is not resumed; continue run ${adoptedAs} instead: hb run --check ${adoptedAs} --as ${actor}`);
    }
  } else {
    if (!TERMINAL_RUN.includes(detail.status)) {
      throw recoveryRefused(`run ${runId} is still ${detail.status}; --adopt takes only a terminal, ownerless run; respond to or resume it, or abandon it first`);
    }
    const prior = readJson(path.join(artifacts, 'run-record.json'), null);
    if (detail.status === 'completed' && prior?.verdict === 'passed') {
      throw recoveryRefused(`run ${runId} completed and its recorded verdict passed; there is no stopped work to adopt; start a new run with hb run hornbook-task --task ${task} --as ${actor}`);
    }
    const adoptedAs = adoptionOf(project, runId);
    if (adoptedAs) {
      throw recoveryRefused(`run ${runId} was already adopted as run ${adoptedAs}; a source is adopted once; continue run ${adoptedAs} instead: hb run --check ${adoptedAs} --as ${actor}`);
    }
  }
  const stopped = recordedStop(project, runId) ?? capStop(detail.nodes ?? []) ?? readJson(path.join(artifacts, 'run-record.json'), null)?.stopped ?? null;
  if (stopped) {
    throw recoveryRefused(`run ${runId} is spend-stopped: ${stopped}; a stopped run cannot be resumed or adopted and its limit record is kept; start over with hb run hornbook-task --task ${task} --as ${actor} after the limit is raised`);
  }
  // The stop items this run left pending, read once for both routes.
  const items = readJson(path.join(artifacts, 'implement-stop.json'), null)?.coordinatorItems ?? readJson(path.join(artifacts, 'implement-diagnostic.json'), null)?.coordinatorItems;
  // A resume reruns only the failed gates, never the implement step, so a stop the PO answered with a criterion
  // interpretation goes to a fresh run, which pins the answer for its implement step. A run cut off after its answer has
  // that answer pinned already, and the resume runs the step that was cut off again.
  if (mode === 'resume') {
    const interpreted = !cutOff.owner && Array.isArray(items) ? items.find((item) => (show.interpretations ?? []).some((d) => d.run === runId && d.taskVersion === show.version && d.question === item && Number.isInteger(d.criterion))) : undefined;
    if (interpreted) throw recoveryRefused(`run ${runId}'s coordinator item "${interpreted}" is answered by a criterion interpretation, which only the implement step applies, and --resume does not run it again; start a fresh run, which pins every recorded answer: hb run hornbook-task --task ${task} --as ${actor}`);
  } else {
    // An adoption repeats the implement step from the source's starting instructions, which pin no answer, so a stop
    // answered either way would stop it again; only a fresh run pins every current-version answer.
    const interpreted = Array.isArray(items) ? items.find((item) => (show.interpretations ?? []).some((d) => d.run === runId && d.taskVersion === show.version && d.question === item)) : undefined;
    if (interpreted) throw recoveryRefused(`run ${runId}'s coordinator item "${interpreted}" is answered for this run and task version, but an adopted run repeats the implement step without the recorded answer and would stop on the same question; start a fresh run, which pins every recorded answer: hb run hornbook-task --task ${task} --as ${actor}`);
  }
  // A continuation runs on the route its launch was bound to, so a changed or unbound private route refuses here.
  const route = runRoute(project);
  const changed = routeChange(route, proof);
  if (changed) throw recoveryRefused(`run ${runId}: ${changed}; nothing was continued, delivered or recorded; restore the workflow remote the run was launched on, then retry`);
  const workingPath = detail.working_path;
  if (typeof workingPath !== 'string' || !workingPath || !exists(workingPath)) {
    throw recoveryRefused(`run ${runId} has no worktree at ${workingPath || 'an unrecorded path'}; recovery uses the existing worktree, and a deleted one is not recoverable; start over with hb run hornbook-task --task ${task} --as ${actor}`);
  }
  const branch = git(workingPath, 'branch', '--show-current').stdout.trim();
  if (!git(workingPath, 'rev-parse', '--git-dir').ok || branch !== proof.branch) {
    throw recoveryRefused(`run ${runId}'s worktree at ${workingPath} is on ${branch || 'a detached HEAD'}, not its recorded branch ${proof.branch}; restore the branch or start over`);
  }
  const release = current;
  const plain = archonEnv(release);
  // A profiled run continues only on the account it was admitted on (DH-1170). Before any authentication the recorded
  // reference must resolve to the same stable account id; a changed or unestablishable account is a recoverable hold,
  // and the continuation gets the selected account's environment, so it authenticates as that account.
  const recordedProfile = proof.profile ?? profileOf(project, runId) ?? (provenance.profile && typeof provenance.profile === 'object' ? provenance.profile : null);
  let continuation = null;
  if (recordedProfile) {
    try { continuation = continuationProfile(release, releasePath(project, release.id), recordedProfile, plain); }
    catch (e) { throw recoveryRefused(`run ${runId} ${e.message}`); }
  }
  const archonForRun = continuation ? { ...release.archon, models: continuation.selection.profile.models, modelSource: null } : release.archon;
  const folderPlain = continuation?.selection.configDir ? { ...plain, [HB_VAR]: continuation.selection.configDir } : plain;
  // A resume continues under the folder the run was launched with, and never switches silently. A profiled run's account
  // check above is stricter and replaces the folder comparison.
  const claude = claudeLaunch(release, folderPlain, archonForRun);
  const switched = mode === 'resume' && !continuation ? claudeConfigMismatch(claudeConfigOf(project, runId), claude.config) : null;
  if (switched) throw recoveryRefused(`run ${runId} ${switched}`);
  const env = continuation ? continuation.env : runEnv(release, plain);
  const bin = archonBin(project);
  const listings = engineListings(project, { limit: 1000, release });
  const limits = releaseLimits(releasePath(project, current.id));
  const billings = runBillings(project);
  const billing = billings.get(runId) ?? (continuation ? chargeMode(Object.values(continuation.selection.models ?? {}).map((p) => p?.provider), env) : runChargeMode(current, env, detail.workflow_name));
  const deepseek = runModes(project).get(runId) === 'deepseek';
  const dayBefore = withProtectedSpend(project, homeDay(project, listings, (id) => billings.get(id) ?? 'charged', deepseekReader(project)));
  const refusal = dayRefusal(dayBefore, limits);
  if (refusal) throw recoveryRefused(refusal);
  const recorded = String(detail.user_message ?? '');
  // A file-route run recorded only its pointer; the gate's message.md holds the full message. Rebuild it so the
  // continuation's own gates read the task, and hash the full text as the original launch proof did.
  let message = recorded;
  let messageText = recorded;
  if (runMessageRoute(project, detail.workflow_name) === 'file') {
    const pointer = messagePointer(recorded);
    if (pointer === undefined) throw recoveryRefused(`run ${runId}'s recorded message has a Run message line that does not parse, so its task cannot be read; the worktree is kept; start over with hb run hornbook-task --task ${task} --as ${actor}`);
    if (pointer) {
      const rebuilt = recordedFullMessage(artifacts, recorded);
      if (rebuilt === null) throw recoveryRefused(`run ${runId}'s run message file ${pointer.file} is gone and its artifacts copy ${path.join(artifacts, 'message.md')} is missing or changed, so its task cannot be read; the worktree is kept; start over with hb run hornbook-task --task ${task} --as ${actor}`);
      messageText = rebuilt;
    }
  }
  // The adopted run starts on this worktree, so its own start baseline is the worktree's HEAD, not the source run's
  // baseline; an older adoption proof carries the source baseline, which the historical check still accepts.
  const adoptBaseline = mode === 'adopt' ? git(workingPath, 'rev-parse', 'HEAD').stdout.trim() : null;
  const adoptProof = mode === 'adopt' ? {
    task, branch: proof.branch, ...(proof.route && { route: proof.route }), taskBranch: proof.taskBranch ?? `hb/task/${task}`, actor, originalActor: proof.actor,
    version: proof.version, claimBaseline: proof.claimBaseline, claimReceipt: proof.claimReceipt,
    baseline: /^[0-9a-f]{7,64}$/.test(adoptBaseline ?? '') ? adoptBaseline : proof.baseline, release: proof.release, messageHash: createHash('sha256').update(messageText).digest('hex'),
    continuation: { mode: 'adopt', sourceRun: runId },
  } : null;
  const integration = show.liveIntegration || show.meta?.integration || 'main';
  const continued = continuedEnv(project, release, env, route, integration, bin,
    { workflow: currentWorkflow(detail.workflow_name ?? ''), fastLane: () => !!show.derived?.fastLane?.selected, artifacts: path.dirname(artifacts) });
  // An adopted run starts as a fresh one of this release does: from its source's profile, at the effort the card names now.
  const selected = continuation?.selection ?? null;
  const level = mode === 'adopt' ? cardEffort(show) : null;
  return {
    engine: current.tools?.archon?.version, mode, runId, actor, originalActor: proof.actor, task, message, messageText, workingPath, branch,
    proof, adoptProof, artifacts, detail, release: current.id, bin, plain, env, billing, ...(deepseek && { deepseek: true }), claudeConfig: claude.config, claudeLine: claude.line,
    sessions: release?.sessions?.[detail.workflow_name] ?? {},
    ...(recordedProfile && { profile: recordedProfile }),
    ...(mode === 'adopt' && (selected || level) && { writeSource: () => writeWorkflowSource(project, release, detail.workflow_name, { level, profile: selected?.id }) }),
    envForRun: mode === 'adopt' ? withEffort(continued, runEffort(project, release, selected, detail.workflow_name, task, level)) : continued, gitConfig: harnessGitConfig(process.env),
    limits, dayBefore, ledgerBefore: ledgerTip(project, route),
    before: {
      status: detail.status, completedAt: detail.completed_at ?? null, startedAt: detail.started_at ?? null, pauseId: detail.metadata?.wait?.pauseId ?? null, goneOwner: cutOff.owner ?? null,
      nodes: (detail.nodes ?? []).map((n) => `${n.nodeId}:${n.state}`).join(','),
    },
  };
}

// The task a run works on: the id after "Backlog task" in its message, else its first word when that has the task-id
// form (taskIdInRun, as launch reads it), else null, so a run with no task such as a retrospective names none.
export function taskOf(run) {
  const named = String(run.user_message ?? '').match(/Backlog task (\S+)/);
  return named ? named[1] : taskIdInRun(run.user_message);
}

// Retire a settled run whose recorded artifacts are gone, so the brief stops asking for a check that cannot work. The
// journal line says only what is true: no verdict, no run record, no invented outcome. A readable provenance.json means
// the run can still be checked, so the call refuses toward hb run --check instead, unless that check cannot verify the
// run's release (runRelease, as checkRun reads it); the line's reason then quotes why. A paused run whose task is DONE or
// CLOSED is retired too, without the Archon read: its supervisor may be gone, and nothing is left to decide (DH-1532).
// A pending run with no execution owner and no current step, started over NEVER_STARTED_MS ago, never started: a pump
// stopped right after asking Archon for it (DH-1707). The limit is well above the 5-minute launch confirmation in
// src/detach.mjs, so a launch still being confirmed is never taken for one.
export const NEVER_STARTED_MS = 30 * 60 * 1000;
export function neverStarted(r, now = Date.now()) {
  const at = Date.parse(r?.started_at);
  return r?.status === 'pending' && !r.metadata?.execution_owner && !runStep(r)
    && Number.isFinite(at) && new Date(now).getTime() - at > NEVER_STARTED_MS;
}

// A pending run that never started is abandoned in Archon through the home that owns it, and retired only once Archon
// reads it back settled; an unreadable or still active status records nothing. A working folder that holds uncommitted
// files or ignored files at risk (unsavedFiles), or that cannot be read, refuses before the abandon, which would delete
// them (ABANDON_EFFECT).
function retirePending(project, run, id, by, why, now) {
  let found;
  try { found = runHomeFor(project, id); } catch (e) { throw new Error(`run ${id} cannot be read from Archon (${e.message}); nothing abandoned, nothing recorded`); }
  const bin = found?.bin ?? archonBin(project);
  const env = found?.home ? { ...archonEnv(found.version ?? undefined), ARCHON_HOME: found.home } : archonEnv(activeRelease(project));
  const detail = found?.detail ?? archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], STATUS_READ_MS, env);
  if (!detail || typeof detail !== 'object') throw new Error(`run ${id} cannot be read from Archon; nothing abandoned, nothing recorded`);
  if (!neverStarted(detail, now)) throw new Error(`run ${id} is ${detail.status ?? 'unknown'} in Archon and has an owner, a current step or a start under ${NEVER_STARTED_MS / 60000} minutes ago, so it may still start; nothing abandoned, nothing recorded`);
  const wt = typeof detail.working_path === 'string' ? detail.working_path : '';
  if (wt && fs.statSync(wt, { throwIfNoEntry: false })) {
    const loss = lossOf(unsavedFiles(project, wt, { timeout: STATUS_READ_MS }));
    if (loss) throw new Error(`run ${id}'s working folder ${wt} ${loss}; copy out what you need first; nothing abandoned, nothing recorded`);
  }
  const stop = archonTry(bin, project, ['workflow', 'abandon', id], STATUS_READ_MS, env);
  if (stop?.refused) throw new Error(stop.refused);
  const status = archonTry(bin, project, ['workflow', 'get', id, '--json'], STATUS_READ_MS, env)?.status ?? null;
  if (!TERMINAL_RUN.includes(status)) throw new Error(`run ${id} was asked to abandon, but Archon reports it ${status ?? 'unreadably'}, not settled; nothing recorded; run hb run --retire again once Archon reports it cancelled`);
  const line = { run: id, workflow: run.workflow_name ?? run.workflow ?? detail.workflow_name ?? null, retired: true, reason: why, by, retiredAt: new Date().toISOString(), archonStatus: status };
  appendRunsLine(project, line);
  return line;
}

// DH-2315: a paused hornbook-task run of an older version of `task` holds the checkout a fresh build needs, and after a
// scope change it can never resume (continuation.mjs). Its run branch's commits go to hb/task/<task> first (pushRunHead,
// as cancel delivers them); it is abandoned in its own Archon home, read back settled and retired, only when then no
// uncommitted file, no ignored file at risk (unsavedFiles) and no commit hb/task/<task> lacks is left. Returns the
// retirement line, or { refused: <why> } with nothing abandoned. A run of another task or workflow, not paused, of the
// current version or a --no-worktree run is refused.
export const SUPERSEDED = 'superseded: the task version changed';
export function clearOldPausedRun(project, id, { task, actor } = {}) {
  const refuse = (why) => ({ refused: why });
  const by = String(actor ?? '').trim();
  if (!by || by === '<you>') return refuse('no actor was named to record the retirement');
  let found;
  try { found = runHomeFor(project, id); } catch (e) { return refuse(`run ${id} cannot be read from Archon (${e.message})`); }
  const bin = found?.bin ?? archonBin(project);
  const env = found?.home ? { ...archonEnv(found.version ?? undefined), ARCHON_HOME: found.home } : archonEnv(activeRelease(project));
  const detail = archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], STATUS_READ_MS, env);
  if (!detail || typeof detail !== 'object') return refuse(`run ${id} cannot be read from Archon`);
  if (detail.status !== 'paused' || currentWorkflow(detail.workflow_name) !== 'hornbook-task') return refuse(`run ${id} is a ${detail.status ?? 'unknown'} ${detail.workflow_name ?? 'unknown'} run, not a paused hornbook-task run`);
  const named = taskOf(detail);
  if (!task || named !== task) return refuse(`run ${id} works on ${named ?? 'no task'}, not ${task ?? 'a named task'}`);
  const wt = typeof detail.working_path === 'string' ? detail.working_path : '';
  if (!wt || !exists(wt)) return refuse(`run ${id} has no worktree to read`);
  const dirs = ['--git-dir', '--git-common-dir'].map((flag) => git(wt, 'rev-parse', '--path-format=absolute', flag));
  if (!dirs.every((r) => r.ok)) return refuse(`run ${id}'s worktree ${wt} cannot be read with git`);
  if (dirs[0].stdout.trim() === dirs[1].stdout.trim() || fs.realpathSync(wt) === fs.realpathSync(project)) return refuse(`run ${id} works in ${wt}, not a linked run worktree (a --no-worktree run)`);
  let status;
  try { status = taskScript(project, ['status', task, '--no-fetch', '--json']); } catch (e) { return refuse(`task ${task} cannot be read (${String(e.message).split('\n')[0]})`); }
  const proof = deliveryLaunchOf(project, id);
  if (!proof?.version || !status?.version || proof.version === status.version) return refuse(`run ${id} is not shown to have started on an older version of ${task}`);
  const branch = git(wt, 'branch', '--show-current').stdout.trim();
  const head = git(wt, 'rev-parse', 'HEAD').stdout.trim();
  if (!branch || !head) return refuse(`run ${id}'s worktree ${wt} has no readable branch or head`);
  let route;
  try { route = runRoute(project); } catch (e) { return refuse(`the workflow route cannot be read (${e.message})`); }
  const pushed = pushRunHead(project, { id: task, head, runBranch: branch, status, route, proof });
  if (pushed.outcome === 'refused') return refuse(`its commits were not delivered to hb/task/${task}: ${pushed.reason}`);
  const loss = lossOf(unsavedFiles(project, wt, { timeout: STATUS_READ_MS }));
  if (loss) return refuse(`run ${id}'s worktree ${wt} ${loss}`);
  const left = git(project, 'rev-list', head, '--not', route.ref(`hb/task/${task}`));
  if (!left.ok || left.stdout.trim()) return refuse(left.ok ? `run ${id}'s branch ${branch} keeps commits hb/task/${task} lacks` : `run ${id}'s branch ${branch} cannot be compared with hb/task/${task}`);
  const stop = archonTry(bin, project, ['workflow', 'abandon', id], STATUS_READ_MS, env);
  if (stop?.refused) return refuse(stop.refused);
  const after = archonTry(bin, project, ['workflow', 'get', id, '--json'], STATUS_READ_MS, env)?.status ?? null;
  if (!TERMINAL_RUN.includes(after)) return refuse(`run ${id} was asked to abandon, but Archon reports it ${after ?? 'unreadably'}, not settled`);
  const line = { run: id, workflow: detail.workflow_name, retired: true, reason: SUPERSEDED, by, retiredAt: new Date().toISOString(), archonStatus: after };
  appendRunsLine(project, line);
  return { ...line, ...(pushed.outcome === 'pushed' && { delivered: pushed.commits }) };
}

// The run Archon names in its refusal of a start on a checkout another run holds (Archon 0.19.0, a start with --no-wait),
// or null: { run, status }. Archon may print a short id; a single listed row it begins resolves it.
const HOLD = /(?:Workflow already active on this path \(([a-z]+)\): \S+, run|This checkout is held by run) ([0-9a-f][0-9a-f-]{7,})/;
export function heldCheckout(text, rows = []) {
  const m = String(text ?? '').match(HOLD);
  if (!m) return null;
  const found = rows.filter((r) => typeof r?.id === 'string' && r.id.startsWith(m[2]));
  const row = found.length === 1 ? found[0] : null;
  return { run: row?.id ?? m[2], status: m[1] ?? row?.status ?? 'holding' };
}
// A fresh start a held checkout stopped (DH-2315): the holding run, its status and the command that clears it lead, so
// the pump's 300-character need line keeps them, and the reason hb did not clear it follows.
export const heldMessage = (run, status, task, actor, why) =>
  `${run} (${status}) holds the checkout ${task} needs, so no fresh run started; clear it with hb run --cancel ${run} --as ${actor ?? '<you>'}, then start again; hb did not clear it: ${why}`;

// Why a settled run's working folder cannot be retired away (DH-2163), or null: a linked run worktree holding uncommitted or
// untracked files, or commits no branch other than the one it has checked out (local or remote-tracking) contains, or one
// git cannot read. A missing folder holds nothing; a main checkout (a --no-worktree run) holds the person's work, not the run's.
function unsavedWork(project, id, wt) {
  if (!wt || !exists(wt)) return null;
  const save = 'commit them to another branch, push them, or copy them out, then run hb run --retire again; nothing recorded';
  const unreadable = `run ${id}'s working folder ${wt} cannot be read with git, so work kept only there is unknown; ${save}`;
  const dirs = ['--git-dir', '--git-common-dir'].map((flag) => git(wt, 'rev-parse', '--path-format=absolute', flag));
  if (!dirs.every((r) => r.ok)) return unreadable;
  const [own, common] = dirs.map((r) => r.stdout.trim());
  if (own === common || fs.realpathSync(wt) === fs.realpathSync(project)) return null;
  const dirty = git(wt, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all');
  if (!dirty.ok) return unreadable;
  const files = dirty.stdout.split('\0').filter(Boolean).map((l) => l.slice(3));
  if (files.length) return `run ${id}'s working folder ${wt} holds ${files.length} uncommitted file${files.length === 1 ? '' : 's'} (${files.slice(0, 20).join(', ')}${files.length > 20 ? ', …' : ''}); ${save}`;
  const branch = git(wt, 'branch', '--show-current');
  if (!branch.ok) return unreadable;
  const name = branch.stdout.trim();
  const ahead = git(wt, 'rev-list', '--count', 'HEAD', '--not', ...(name ? [`--exclude=${name}`] : []), '--branches', '--remotes');
  if (!ahead.ok) return unreadable;
  const count = Number(ahead.stdout.trim());
  if (count) return `run ${id}'s working folder ${wt} holds ${count} commit${count === 1 ? '' : 's'} on ${name ? `branch ${name}` : 'a detached HEAD'} that no other branch contains; ${save}`;
  return null;
}

export function retireSettledRun(project, { runId, actor, reason, runs, now = Date.now(), stageOf = (task) => taskScript(project, ['show', task, '--json']).derived?.stage } = {}) {
  const id = String(runId ?? '');
  const by = String(actor ?? '').trim();
  const why = String(reason ?? '').trim();
  if (!by) throw new Error('--retire needs --as <host>:<name>: the actor deciding the retirement; nothing recorded');
  if (!why) throw new Error('--retire needs --reason "<why>": the reason the result cannot be inspected; nothing recorded');
  const run = (Array.isArray(runs) ? runs : []).find((r) => r.id === id);
  if (!run) throw new Error(`run ${id || '(none)'} is not one of this project's runs; nothing recorded`);
  const paused = run.status === 'paused';
  const pending = neverStarted(run, now);
  if (!TERMINAL_RUN.includes(run.status) && !paused && !pending) throw new Error(`run ${id} is ${run.status}, not settled; only a completed, failed or cancelled run, a paused run of a DONE or CLOSED task, or a pending run that never started (no execution owner, no current step, started over ${NEVER_STARTED_MS / 60000} minutes ago) can be retired; nothing recorded`);
  // A settled run retired only by an older hb, without archonStatus, is retired once more to record it (DH-2163),
  // but only while that old retirement is the last line naming the run (DH-2164).
  const mine = journalLines(project).filter((row) => row.run === id);
  const oldRetirement = (row) => settledRunLine(row)?.verdict === 'retired' && row.archonStatus === undefined;
  const again = TERMINAL_RUN.includes(run.status) && mine.length > 0 && oldRetirement(mine.at(-1));
  // A finished run that runRows reads as started again after its last end is judged only from that last start (DH-2168).
  // Read without retirement lines, which runRows counts as an end (DH-2315): the loop below judges them itself.
  const open = (rows) => { const st = runRows(rows.filter((row) => row.retired !== true)).runs.get(id); return Boolean(st?.started && !st.ended); };
  let from = 0;
  if (TERMINAL_RUN.includes(run.status) && open(mine)) for (from = mine.length; from > 0 && open(mine.slice(0, from)); from--);
  for (const row of mine.slice(from)) {
    const settled = settledRunLine(row);
    if (!settled || (again && oldRetirement(row))) continue;
    throw new Error(settled.verdict === 'retired'
      ? `run ${id} is already retired; nothing recorded`
      : `run ${id} is already recorded with verdict ${settled.verdict}; nothing recorded`);
  }
  if (pending) return retirePending(project, run, id, by, why, now);
  if (paused) {
    // listRuns rows (what hb run --retire passes) carry the task as `task`; raw Archon rows only in user_message.
    const task = typeof run.task === 'string' && run.task ? run.task : taskOf(run);
    let stage = null;
    if (task) {
      try { stage = stageOf(task); } catch (e) { throw new Error(`run ${id} is paused and its task ${task} cannot be read (${String(e.message).split('\n')[0]}); nothing recorded`); }
    }
    if (stage !== 'DONE' && stage !== 'CLOSED') throw new Error(`run ${id} is paused, not settled: its task ${task ?? '(none)'} is ${stage ?? 'unknown'}, and only a paused run of a DONE or CLOSED task can be retired; nothing recorded`);
    const line = { run: id, workflow: run.workflow_name ?? run.workflow ?? null, retired: true, reason: why, by, retiredAt: new Date().toISOString() };
    appendRunsLine(project, line);
    return line;
  }
  let detail;
  try { detail = withRunHome(project, id, () => archonJson(project, ['workflow', 'get', id, '--verbose'], STATUS_READ_MS)); }
  catch (e) { throw new Error(`run ${id} cannot be read from Archon (${e.message}); nothing recorded`); }
  if (!TERMINAL_RUN.includes(detail?.status)) throw new Error(`run ${id} is ${detail?.status ?? 'unreadable'} in Archon, not completed, failed or cancelled; nothing recorded`);
  if (!detail.transcript_path) throw new Error(`run ${id} has no transcript_path, so its artifacts cannot be located; nothing recorded`);
  const unsaved = unsavedWork(project, id, typeof detail.working_path === 'string' ? detail.working_path : '');
  if (unsaved) throw new Error(unsaved);
  const artifacts = runArtifacts(detail, id);
  const provenance = (() => { try { return readJson(path.join(artifacts, 'provenance.json'), null); } catch { return null; } })();
  let problems = [];
  if (provenance && typeof provenance === 'object' && !Array.isArray(provenance)) {
    const checked = runRelease(project, provenance, detail.checkout_baseline?.commit ?? null, conflictAnchor(project, id, detail));
    if (checked.release) throw new Error(`run ${id} has a readable provenance.json at ${artifacts}; its result can be checked: hb run --check ${id} --as ${by}; nothing recorded`);
    problems = checked.problems;
  }
  const line = { run: id, workflow: run.workflow ?? detail.workflow_name ?? null, retired: true, reason: problems.length ? `${why} (hb run --check cannot verify its release: ${problems.join('; ')})` : why, by, retiredAt: new Date().toISOString(), archonStatus: detail.status };
  appendRunsLine(project, line);
  return line;
}

// Archon's `workflow abandon` removes the run's worktree with its uncommitted files and keeps only the branch (DH-934).
// Every message that gives the command says so; each reader of such a message appends the advice text after it.
export const ABANDON_EFFECT = 'Archon\'s workflow abandon removes the run\'s worktree with any uncommitted files and keeps its branch.';
const ADVICE_LIMIT = 4000;
export const appendAdvice = (message, text) => (text ? `${message}. ${text}` : message);

// The command that releases a stale run, naming its owning home when that is not the effective base, so a run in another
// engine's home is abandoned there and not in the legacy store (DH-1152).
function releaseCommand(bin, id, env) {
  const home = env?.ARCHON_HOME;
  const command = `"${bin}" workflow abandon ${runSelector(toolVersion(bin), id).join(' ')}`;
  return home && path.resolve(home) !== path.resolve(archonBase()) ? `ARCHON_HOME="${home}" ${command}` : command;
}

// The text of abandonAdvice: the lead sentences, what a look into the worktree found (unsavedFiles), then ABANDON_EFFECT.
const adviceText = (lead, look, wt) => adviceOf(lead, look, wt, ABANDON_EFFECT, ADVICE_LIMIT);

// The commits an advice names: the first 20, each cut to 120 characters, then a count of the rest. Bounded so the advice
// stays inside its 4000-character limit even with the delivery reason beside it.
const COMMITS_SHOWN = 20;
const COMMIT_WIDTH = 120;
const listCommits = (commits) => commits.slice(0, COMMITS_SHOWN)
  .map((c) => (c.length > COMMIT_WIDTH ? `${c.slice(0, COMMIT_WIDTH - 1)}…` : c)).join(', ')
  + (commits.length > COMMITS_SHOWN ? `, and ${commits.length - COMMITS_SHOWN} more` : '');

// Before hb cancels or abandons a managed task run, deliver the commits its run branch holds that hb/task/<task> lacks,
// with the failed-run delivery's launch-proof, claim and fast-forward rules. The branch comes from the worktree, else
// from the run's provenance, so a gone worktree is covered too. Never throws. Returns { note, delivery, unsafe }: note is
// the advice sentence (what was delivered or why not), delivery is that sentence for a cancel answer, and unsafe is true
// when a commit stays undelivered or a branch or route cannot be read. status is the task's parsed status when already
// read; undefined reads it here, bounded by timeout. claimUnknown marks a claim read that failed.
function deliverBeforeAbandon(project, id, detail, task, status, timeout, claimUnknown = false) {
  if (!task) return { note: '', delivery: '', unsafe: false };
  const taskBranch = `hb/task/${task}`;
  let route;
  try { route = runRoute(project); } catch (e) {
    return { note: `hb could not read the workflow route, so it could not deliver the run branch's commits to ${taskBranch}: ${String(e.message).slice(0, 300)}.`, delivery: '', unsafe: true };
  }
  let provenance = null;
  const artifacts = runArtifactsOf(detail, id);
  if (artifacts) try { provenance = readJson(path.join(artifacts, 'provenance.json'), null); } catch { /* no readable provenance */ }
  const wt = typeof detail.working_path === 'string' ? detail.working_path : '';
  const branch = (wt && exists(wt) ? git(wt, 'branch', '--show-current').stdout.trim() : '') || (typeof provenance?.branch === 'string' ? provenance.branch : '');
  if (!branch || !managedBuildBranch(branch, 'hornbook-task')) return { note: '', delivery: '', unsafe: false };
  const head = (wt && exists(wt) ? git(wt, 'rev-parse', 'HEAD').stdout.trim() : '')
    || git(project, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`).stdout.trim();
  if (!head) return { note: `hb could not read the run branch ${branch}, so it cannot tell which commits ${taskBranch} lacks.`, delivery: '', unsafe: true };
  let claim = status;
  let unknown = claimUnknown;
  if (claim === undefined) {
    try { claim = taskScript(project, ['status', task, '--no-fetch', '--json'], { timeout }); } catch { claim = null; unknown = true; }
  }
  const namedTask = String(provenance?.task ?? '').match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1] ?? null;
  let pushed;
  try { pushed = pushRunHead(project, { id: task, head, runBranch: branch, status: claim, route, proof: deliveryLaunchOf(project, id), namedTask, claimUnknown: unknown }); }
  catch (e) {
    const note = `hb could not deliver the run branch ${branch}'s commits to ${taskBranch}: ${String(e.message).slice(0, 300)}.`;
    return { note, delivery: note, unsafe: true };
  }
  if (pushed.outcome === 'unchanged') return { note: '', delivery: '', unsafe: false };
  if (pushed.outcome === 'pushed') {
    const note = pushed.commits.length
      ? `hb delivered the run branch's commits to ${taskBranch}: ${listCommits(pushed.commits)}.`
      : `hb delivered the run branch's commits to ${taskBranch}.`;
    return { note, delivery: note, unsafe: false };
  }
  const reason = String(pushed.reason).slice(0, 600).replace(/[.;]\s*$/, '');
  // With no task-branch tip to diff from, name the run branch's head so the work is still identified (DH-1187).
  const headLine = pushed.commits.length ? '' : (() => {
    const line = git(project, 'log', '-1', '--format=%h %s', head).stdout.trim();
    return line ? ` Run branch ${branch} is at ${line}.` : '';
  })();
  const lacks = pushed.commits.length ? ` ${taskBranch} lacks: ${listCommits(pushed.commits)}.` : headLine;
  const note = `hb could not deliver the run branch's commits to ${taskBranch}: ${reason}.${lacks}`;
  return { note, delivery: note, unsafe: true };
}

// For a run Archon reports active, before hb names or runs `workflow abandon` on it: the commits its run branch holds
// that the task branch lacks are delivered, what a hornbook-task builder left uncommitted inside the task's claimed paths
// becomes a checkpoint on the run's own branch. Then, for a run of every workflow, a fresh look into its worktree lists what
// stays unsaved: the uncommitted files and the ignored files that cannot be made again, with sizes (unsavedFiles). Never
// throws. safe is true only when nothing is undelivered and the worktree is gone, or was read whole and holds no such file;
// a run, claim, status or folder that cannot be read, or one above entryLimit, is unsafe. Another workflow's worktree is
// never checkpointed, and its run in the project's own folder is always safe, because no abandon removes that folder.
export function abandonAdvice(bin, project, id, env, timeout, { entryLimit } = {}) {
  const lead = [];
  let wt = '';
  let delivery = '';
  try {
    const detail = archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], timeout, env);
    if (!detail || typeof detail !== 'object') return { safe: false, text: adviceText([`hb could not read run ${id} from Archon, so it cannot tell whether its worktree holds uncommitted files.`], null, wt), delivery };
    wt = typeof detail.working_path === 'string' ? detail.working_path : '';
    const build = currentWorkflow(detail.workflow_name) === 'hornbook-task';
    const task = build && String(detail.user_message ?? '').trim().match(/^Backlog task (\S+) /)?.[1];
    const hasWt = !!wt && !!fs.statSync(wt, { throwIfNoEntry: false });
    let safe = true;
    let status = null;
    let paths = null;
    let claimUnknown = false;
    if (task) {
      try { status = taskScript(project, ['status', task, '--no-fetch', '--json'], { timeout }); paths = status.claim?.paths ?? []; } catch (e) {
        safe = false;
        claimUnknown = true;
        lead.push(`hb could not read task ${task}'s claim (${String(e.message).slice(0, 300)}), so it saved nothing.`);
      }
      if (paths && hasWt) {
        let drift = false;
        try { drift = surfaceDrift(wt).length > 0; } catch { drift = true; }
        const branch = git(wt, 'branch', '--show-current').stdout.trim();
        const made = checkpointWork(wt, id, branch, { problems: drift ? ['surface changed in run: a generated harness file changed or cannot be read'] : [], paths });
        if (made?.commit) lead.push(`hb committed the run's uncommitted work as ${made.commit} on branch ${branch}.`);
        else if (made?.reason) lead.push(`hb made no checkpoint; ${made.reason}.`);
      }
    }
    // A cancel answers with the delivery note alone; the abandon advice carries it after the checkpoint sentence.
    const shipped = deliverBeforeAbandon(project, id, detail, task, status, timeout, claimUnknown);
    if (shipped.note) lead.push(shipped.note);
    delivery = shipped.delivery;
    if (shipped.unsafe) safe = false;
    if (!hasWt) return { safe, text: adviceText(lead, null, wt), delivery };
    const look = unsavedFiles(project, wt, { timeout, limit: entryLimit });
    if (!build && look.own) return { safe, text: adviceText(lead, null, wt), delivery };
    if (look.files.length && build && !task) lead.push('The run\'s message names no task, so hb could not tell which files its claim covers and saved nothing.');
    return { safe: safe && look.safe, text: adviceText(lead, look, wt), delivery };
  } catch (e) {
    return { safe: false, text: adviceText([`hb could not check run ${id}: ${String(e.message).slice(0, 300)}.`], null, wt), delivery };
  }
}

// DH-3019: what giving up a cut-off run would lose, said by this hb where the kept copy of an older release answers, which
// names no ignored file and uncommitted ones only for a build. before is a look ahead of that copy's work, checked one
// after its --check, which commits nothing: in both a build's files may still be saved. It only reads. '' for a run that
// is not cut off or loses nothing. Never throws. The text does not begin with `hb: `, because hb pump and hb lane read the
// last such line as the older copy's reason.
export function cutOffLoss(project, id, { before = false, checked = false } = {}) {
  let wt = '';
  try {
    let found;
    // Read twice: the owner may have finished between the state read and the process check.
    for (let reads = 0; reads < 2; reads += 1) {
      found = runHomeFor(project, id);
      if (!found) throw new Error('Archon did not answer about it');
      if (found.detail.status !== 'running' || !ownerGone(found.detail)) return '';
    }
    const { working_path: folder, workflow_name: workflow, metadata, user_message: message } = found.detail;
    wt = typeof folder === 'string' ? folder : '';
    if (!wt || !fs.statSync(wt, { throwIfNoEntry: false })) return '';
    const look = unsavedFiles(project, wt, { timeout: STATUS_READ_MS });
    if (look.own || look.safe) return '';
    const command = before
      ? `release it with: ${releaseCommand(found.bin, id, { ...archonEnv(found.version), ARCHON_HOME: found.home })}`
      : `give it up with the command ${waitCommand(id)} prints`;
    const build = currentWorkflow(workflow) === 'hornbook-task' && /^\s*Backlog task \S+ /.test(message ?? '');
    const saver = before ? 'The older hb that goes on from here' : checked && 'hb run --wait';
    const lead = saver && build ? [`${saver} may still save files inside the task's claimed paths.`] : [];
    return appendAdvice(`files at risk: run ${id} (${workflow}) is marked running but its owner, process ${metadata.execution_owner.pid} on this machine, has gone; ${resumeFirst(id, workflow)}${command}`, adviceText(lead, look, wt));
  } catch (e) {
    return `files at risk: hb could not tell what giving up run ${id} would lose: ${String(e.message).replace(/\s+/g, ' ').slice(0, 300)}. Look into its worktree${wt && ` ${wt}`} yourself before you give it up.`;
  }
}

// The command for a process that is not a child of Archon: cancel, then abandon a run still active, when abandonAdvice
// says that loses nothing, no uncommitted file and no ignored one, whatever the workflow. The run is read and its run
// branch's commits delivered before the cancel, so a cancel that succeeds still keeps the finished work; a delivery
// that fails never blocks or fails the cancel. Archon 0.13.2 refuses both for a foreground run whose own process still
// lives. Returns { status, text }: the status Archon then reports, or null, the advice text while the run is still
// active and only the delivery note once it is cancelled.
// Archon 0.20 answers not_stopped while an ended process is still listed, so that cancel is asked once more. Its
// no_owner_answered leads to the abandon only when the run's owner was on this machine and is gone (DH-2699). A run it is
// still starting is asked for again for START_CANCEL_MS on a person's cancel; one that has not begun then gives `starting`.
const START_CANCEL_MS = 30000;
export function cancelRun(bin, project, id, env, timeout, { explicit = false, wait = pauseMs } = {}) {
  let note = '';
  try {
    const before = archonTry(bin, project, ['workflow', 'get', id, '--json'], timeout, env);
    const task = String(before?.user_message ?? '').trim().match(/^Backlog task (\S+)/)?.[1];
    const managed = before && task && currentWorkflow(before.workflow_name) === 'hornbook-task';
    // The provenance fallback needs the artifacts folder only a verbose read names; read it only when the worktree
    // cannot give the run branch.
    const detail = managed && !(typeof before.working_path === 'string' && exists(before.working_path))
      ? archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], timeout, env) ?? before
      : before;
    if (managed) note = deliverBeforeAbandon(project, id, detail, task, undefined, timeout).delivery;
  } catch { /* a cancel never waits on the delivery */ }
  const ask = () => archonTry(bin, project, ['workflow', 'cancel', id], timeout, env);
  let cancel = ask();
  const until = performance.now() + START_CANCEL_MS;
  while (explicit && cancel?.code === 'starting' && performance.now() < until) {
    wait(2000);
    cancel = ask() ?? cancel;
  }
  if (cancel?.code === 'not_stopped') {
    wait(2000);
    // A second ask without an answer leaves the first refusal standing.
    cancel = ask() ?? cancel;
  }
  const read = () => archonTry(bin, project, ['workflow', 'get', id, '--json'], timeout, env)?.status ?? null;
  let status = read();
  const ownerless = cancel?.code === 'no_owner_answered' && ACTIVE.includes(status)
    && ownerGone(archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], timeout, env));
  // Archon 0.20 refuses to cancel a paused run and points to abandon, so a person's cancel goes on to it.
  if (cancel?.refused && !ownerless && !(explicit && status === 'paused')) return { status, text: appendAdvice(cancel.refused, note), ...(cancel.code === 'starting' && { starting: true }) };
  let text = '';
  const unresolved = (state) => ACTIVE.includes(state) || (explicit && state === 'paused');
  if (unresolved(status)) {
    const advice = abandonAdvice(bin, project, id, env, timeout);
    text = advice.text;
    if (advice.delivery) note = advice.delivery;
    if (advice.safe) {
      const stop = archonTry(bin, project, ['workflow', 'abandon', id], timeout, env);
      if (stop?.refused) return { status, text: appendAdvice(stop.refused, text) };
      status = read();
    }
  }
  return { status, text: unresolved(status) ? text : note };
}

// hb pump's release of a stale run (DH-1972): in the run's own engine home, abandonAdvice saves its work first, and
// only when that answers safe, so no uncommitted or ignored file would be lost, is the run abandoned; once Archon reads
// it back settled, the run journal gets its interrupted line, so the pump sees the build or groom as stopped from
// outside. A run no longer stale is left alone. Never throws.
// The whole release runs under the run's record lock and reads the run first under it (DH-2439): a run that ended on its own
// while the pump looked at it, or while it waited for its supervisor's lock, is neither saved, abandoned nor recorded over.
// Answers { released, text }, with ended: true for such a run; text is the advice text, which names the undelivered commits or unsaved files.
export async function releaseStaleRun(project, runId, actor, { timeout = STATUS_READ_MS } = {}) {
  try {
    const found = runHomeFor(project, runId, { timeout });
    const bin = found?.bin ?? archonBin(project);
    const env = found ? { ...archonEnv(found.version), ARCHON_HOME: found.home } : archonEnv();
    const get = () => archonTry(bin, project, ['workflow', 'get', runId, '--verbose', '--json'], timeout, env);
    return await withRecordLock(project, runId, async () => {
      const first = get();
      if (TERMINAL_RUN.includes(first?.status)) return { released: false, ended: true, text: `run ${runId} ended on its own (Archon shows it ${first.status}) while this pump looked at it, so hb released nothing.` };
      if (!ACTIVE.includes(first?.status)) return { released: false, text: `Archon reports run ${runId} as ${first?.status ?? 'unreadable'}, so hb released nothing.` };
      const owner = first.metadata?.execution_owner;
      // The pump read its list at the start of the cycle; a run resumed by hand since then has a live owner again.
      if (owner?.host !== os.hostname() || !gone(owner.pid)) return { released: false, text: `run ${runId} is no longer shown with a gone owner process on this machine, so hb released nothing.` };
      const advice = abandonAdvice(bin, project, runId, env, timeout);
      if (!advice.safe) return { released: false, text: advice.text };
      const stop = archonTry(bin, project, ['workflow', 'abandon', runId], timeout, env);
      if (stop?.refused) return { released: false, text: stop.refused };
      const detail = get();
      if (!TERMINAL_RUN.includes(detail?.status)) return { released: false, text: `hb asked Archon to abandon run ${runId}, but Archon reports it ${detail?.status ?? 'unreadably'}, not settled, so nothing was recorded. ${advice.text}` };
      recordInterrupted(project, runId, detail, actor, { cause: 'its owner process on this machine is gone' });
      return { released: true, text: advice.text };
    });
  } catch (e) {
    return { released: false, text: `hb could not release run ${runId}: ${String(e.message).slice(0, 300)}.` };
  }
}

// The numbers of the processes that have the run's folder as their working folder; null when hb cannot tell.
export function leftoversIn(project, dir) {
  if (typeof dir !== 'string' || !dir || process.platform !== 'linux' || path.resolve(dir) === path.resolve(project)) return null;
  let root, names;
  try { root = fs.realpathSync(dir); names = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n) && Number(n) !== process.pid); } catch { return null; }
  return names.filter((n) => { try { const c = fs.readlinkSync(`/proc/${n}/cwd`); return c === root || c.startsWith(root + path.sep); } catch { return false; } });
}

// hb's own read-only check, after a stop, for processes left in the run's working folder (Linux: /proc): the result a stop
// prints instead of "process cleanup unconfirmed" when it can say. It ends nothing. A run that works in the project folder
// itself is not checked, because every shell open there would count.
export function cleanupResult(bin, project, id, env, timeout) {
  const dir = archonTry(bin, project, ['workflow', 'get', id, '--json'], timeout, env)?.working_path;
  const left = leftoversIn(project, dir);
  if (!left) return unconfirmedCleanup(typeof dir === 'string' && dir ? dir : undefined);
  return left.length ? `process cleanup incomplete: ${left.length} process(es) still have ${dir} as their working folder (pid ${left.join(', ')}); hb ended none of them`
    : `process cleanup confirmed: no process hb can read has ${dir} as its working folder`;
}

// The one command a person runs to look for leftovers when hb's own check cannot say: the processes whose working folder is
// the run's folder (lsof, when available and the folder is known), else the process list. Returned as an argv so the line and test use the
// same words. shortcut: a Windows process list names no working folder, upgrade when hb reads them there.
export function leftoverCommand(dir, platform = process.platform) {
  if (platform === 'win32') return ['tasklist', '/v'];
  const hasLsof = (process.env.PATH ?? '').split(path.delimiter).some((entry) => {
    try { const file = path.join(entry || '.', 'lsof'); fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
  });
  return dir && hasLsof ? ['lsof', '-a', '-d', 'cwd', '+D', dir] : ['ps', '-eo', 'pid,ppid,etime,args'];
}

// The line every stop path prints when the check could not run: still unconfirmed, and how to check by hand.
export function unconfirmedCleanup(dir, platform = process.platform) {
  const word = (a) => platform === 'win32' ? a : (/^[a-zA-Z0-9_.,/+:-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);
  return `process cleanup unconfirmed; to look for leftovers run: ${leftoverCommand(dir, platform).map(word).join(' ')}`;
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

// One record lock per run. The git ref refs/hb/record/<run> holds a blob with the holder's host, pid, token and time. It
// is created only when absent and deleted only while it still holds the caller's blob, so every change is a compare-and-
// swap on the exact blob read. A holder on this machine whose process is gone is reclaimed that way, and so is a lock this
// process could not release; any other live, other-host or unreadable holder is never removed. A caller that waits longer
// than waitMs refuses, having recorded nothing; a live local holder the caller's patient(holder) accepts is waited for up
// to patientMs instead, and waitMs starts again there.
const recordRef = (runId) => `refs/hb/record/${runId}`;
const NO_REF = '0'.repeat(40);
// The locks this call chain holds, so a check that must re-read status under a lock can call the one recording path without
// waiting on itself. Each key is the resolved project and the run id. The marker follows the async call chain, not the
// process: two recoveries of one run started together in one process are rivals and wait for each other, while a nested
// call made by the holder passes straight through.
const recordLockScope = new AsyncLocalStorage();
const lockKey = (project, runId) => `${path.resolve(project)}\0${runId}`;
const holdsRecordLock = (key) => recordLockScope.getStore()?.has(key) ?? false;
const underRecordScope = (key, fn) => recordLockScope.run(new Set([...(recordLockScope.getStore() ?? []), key]), fn);
function holderOf(project, sha) {
  const r = git(project, 'cat-file', '-p', sha);
  try { return r.ok ? JSON.parse(r.stdout) : null; } catch { return null; }
}
// The git lock files that stop a change of the ref, found by path in the common git directory rather than in git's message.
const STALE_LOCK_MS = 60000;
function refLockFiles(project, ref) {
  const common = git(project, 'rev-parse', '--git-common-dir');
  if (!common.ok) return [];
  const dir = path.resolve(project, common.stdout.trim());
  return [path.join(dir, `${ref}.lock`), path.join(dir, 'packed-refs.lock')].filter((f) => fs.existsSync(f));
}
// A process killed while it changed the ref can leave git's lock file behind; a live git holds one for milliseconds.
// Removes the files past that age, says so on one line, and returns the files found and whether one was removed.
function clearStaleLockFiles(project, runId, by, say) {
  const inWay = refLockFiles(project, recordRef(runId));
  const removed = inWay.filter((f) => { try { if (Date.now() - fs.statSync(f).mtimeMs <= STALE_LOCK_MS) return false; fs.rmSync(f); return true; } catch { return false; } });
  if (removed.length) say(`hb: removed the stale git lock file ${removed.join(' and ')} left by ${by} on run ${runId}'s record lock`);
  return { inWay, removed: removed.length > 0 };
}
// The blobs of locks whose release git refused: this process is done with them, so its next call takes them over.
const unreleased = new Set();
// Who holds a run's record lock, read only (DH-2232): { host, pid }, both null when the holder is unreadable, or null when
// the lock is free or its holder on this machine has gone, as withRecordLock judges a holder.
export function recordLockHolder(project, runId, { unknown = null } = {}) {
  const held = git(project, 'rev-parse', '-q', '--verify', recordRef(runId));
  if (!held.ok) return held.status === 1 ? null : unknown;
  const holder = holderOf(project, held.stdout.trim());
  if (holder?.host === os.hostname() && gone(holder.pid)) return null;
  return { host: holder?.host ?? null, pid: holder?.pid ?? null };
}
// The longer wait a caller may grant a holder it names as patient: hb run --wait grants it to the run's own supervisor.
const PATIENT_MS = 30 * 60000;
export async function withRecordLock(project, runId, fn, { waitMs = 60000, patient = null, patientMs = PATIENT_MS, pollMs = 250, say = (m) => console.error(m) } = {}) {
  const key = lockKey(project, runId);
  if (holdsRecordLock(key)) return fn();
  // A folder that is not a git repository has no backlog ledger to record into, so there is no record to lock.
  if (!git(project, 'rev-parse', '--git-dir').ok) return underRecordScope(key, fn);
  const ref = recordRef(runId);
  const mine = run('git', ['hash-object', '-w', '--stdin'], { cwd: project, input: `${JSON.stringify({ host: os.hostname(), pid: process.pid, token: randomBytes(8).toString('hex'), at: new Date().toISOString() })}\n` }).stdout.trim();
  const start = Date.now();
  // waitMs counts from the last look that saw the patient holder: it may free the lock between the two git calls of a look.
  let from = start;
  let said = false;
  for (;;) {
    if (git(project, 'update-ref', ref, mine, NO_REF).ok) break;
    const read = git(project, 'rev-parse', '-q', '--verify', ref);
    const held = read.stdout.trim();
    const holder = held ? holderOf(project, held) : null;
    const own = unreleased.has(held);
    if (own && git(project, 'update-ref', ref, mine, held).ok) { unreleased.delete(held); break; }
    const ended = holder?.host === os.hostname() && gone(holder.pid);
    if (ended && git(project, 'update-ref', '-d', ref, held).ok) continue;
    // Without a ref nobody holds the lock. Git also exits 1 for a broken ref, but warns: that lock is unreadable, not free.
    const free = read.status === 1 && !read.stderr.trim();
    let inWay = [];
    if (ended || own || free) {
      const left = clearStaleLockFiles(project, runId, ended ? `ended process ${holder.pid}` : 'an ended process', say);
      if (left.removed) continue;
      inWay = left.inWay;
    }
    const who = `${holder ? `process ${holder.pid} on ${holder.host}` : 'another process'}${inWay.length ? `, git lock file ${inWay.join(' and ')} in the way` : ''}`;
    // Only a live holder on this machine that the caller names is waited for past waitMs.
    const longer = holder?.host === os.hostname() && !gone(holder.pid) && Boolean(patient?.(holder));
    if (longer) from = Date.now();
    if (longer ? from - start >= patientMs : Date.now() - from >= waitMs) throw new Error(`run ${runId} is being recorded by ${who}; waited ${longer ? '30 minutes for the run\'s own supervisor' : '60 seconds'}; nothing recorded`);
    if (!said) { say(`hb: waiting for the record lock of run ${runId}, held by ${who}`); said = true; }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  try { return await underRecordScope(key, () => underRecordLock(runId, fn)); } finally {
    const release = () => git(project, 'update-ref', '-d', ref, mine).ok;
    if (!release() && !(clearStaleLockFiles(project, runId, 'an ended process', say).removed && release())) unreleased.add(mine);
  }
}

// Writes the run's step rows under the record lock; the error, if any, is returned for the retrospective to report.
const stepRows = (project, record) => { try { recordSteps(project, record); return null; } catch (err) { return err; } };

// A run whose record is final: suggestions are collected only then, never for a paused, cancelled or running run.
export const finalRun = (record) => record.status === 'completed' || record.status === 'failed';

// The one path that verifies a finished run and records its receipts, for hb run, --check and --wait. It runs under the
// run's record lock, so concurrent calls record once: the second one verifies and writes a batch that adds nothing.
async function verifyAndRecord(project, runId, workflow, opts = {}) {
  const pieces = await recordPieces(project, runId, workflow, opts);
  return finishRecord(project, pieces, opts.filingExec);
}

// The recording pass alone: verify, write the receipts and collect suggestions under the run's record lock. The
// retrospective is not part of it, so a caller that takes the lock around a status read can release it before the
// retrospective's filing call, which may take minutes. A caller's timing object gets the milliseconds of the verification,
// the receipts and the filing (DH-1791).
async function recordPieces(project, runId, workflow, { actor, trustedId, message, records = true, digest, setAside, lock, filingExec, recovery, reverify = false, detail, timing, keepAnswer = false } = {}) {
  const kind = currentWorkflow(workflow);
  // Suggestions share the record lock so concurrent checks cannot file or note the same item twice.
  return withRecordLock(project, runId, async () => {
    const deferred = {};
    // A verified quota stop is recorded before the verdict is read, so the run record the verdict writes carries it. A
    // failure to observe never changes the run's verdict or receipts.
    await observeQuotaStopLocked(project, runId, { read: recovery ? (_project, args, timeout) => recovery.read(args, timeout) : archonJson, detail }).catch((e) => { if (e.recoveryBinding) throw e; });
    const record = lap(timing, 'verify', () => verifyRun(project, runId, workflow, { actor, recovery, recordStops: true, deferVerdict: deferred }));
    // The verdict line goes down once the receipts are in: a recording killed before then leaves the run unrecorded, so
    // the next check or pump finishes it. A repeated plain check adds no second line for the same verdict, because the
    // line already describes that completion; --reverify records the fresh verification again.
    const writeVerdict = () => {
      const row = deferred.row;
      if (!row) return;
      const earlier = journalLines(project).filter((r) => r?.run === row.run && (Number(r.attempt) || 0) === (Number(row.attempt) || 0) && r.verdict === row.verdict
        // A run can pause again in the same attempt: another wait is another pause.
        && r.waitingSince === row.waitingSince);
      if (earlier.length && !reverify && !deferred.unfinishedBefore) return;
      // The reason written first for the attempt stays, as in its receipt.
      const why = earlier.find((r) => r.stopCause)?.stopCause;
      if (why) row.stopCause = why;
      appendRunsLine(project, row);
      return row;
    };
    if (record.operatorStop) { writeVerdict(); return { result: record, record, retro: false }; }
    // Without a digest a tryout is recorded as any other run is; the digest is the coordinator's confirmation of its list.
    if (kind === ADJUDICATE || kind === RECHECK || (kind === TRYOUT && digest !== undefined)) {
      writeVerdict();
      if (digest === undefined) {
        const proposal = inspectProposal(record);
        const adjudicated = kind === ADJUDICATE && proposal ? inspectedReceipt(project, record, proposal) : null;
        return { result: { ...record, recorded: null, proposal, ...(adjudicated && { adjudicated }) }, record, retro: false };
      }
      const recorded = lap(timing, 'receipt', () => {
        const detail = archonJson(project, ['workflow', 'get', runId], STATUS_READ_MS);
        if (kind === TRYOUT) {
          ledgerTip(project, runRoute(project));
          return confirmTryout(project, record, { id: leadingTaskId(detail.user_message), actor, digest, setAside, task: (args) => taskScript(project, args), reviewer: nodeActor(record, 'refute') });
        }
        return kind === ADJUDICATE ? confirmAdjudication(project, record, detail, actor, digest) : confirmRecheck(project, record, detail, actor, digest);
      });
      return { result: { ...record, recorded }, record, retro: true, stepsError: lap(timing, 'filing', () => stepRows(project, record)),
        suggestions: finalRun(record) ? lap(timing, 'filing', () => fileSuggestions(project, record, { runTask: filer(project, filingExec) })) : null };
    }
    // A passed record is read as it stands only once its delivery and receipts are recorded; an unfinished one is marked, so
    // the plain check that the delivery refusal names still retries it.
    const unfinished = (why) => { if (record.artifacts && exists(record.artifacts)) writeJsonAtomic(path.join(record.artifacts, 'run-record.json'), { ...record, unfinished: why }); };
    let recorded = null;
    recovery?.verify();
    // An outstanding quota custody hold defers settlement before any checkout, index or ref write: the run is reported with
    // its evidence and the hold, and its delivery stays pending (DH-1173).
    const custody = !records || record.status === 'paused' ? null : lap(timing, 'receipt', () => quotaCustodyRefusal(project, runId, { settlement: true }));
    if (custody) recorded = { held: custody, custody: true, delivery: { outcome: 'pending', reason: custody } };
    else try { recorded = !records || record.status === 'paused' ? null : lap(timing, 'receipt', () => recordRun(project, record, actor, trustedId, message, recovery)); } catch (e) { if (e.recoveryBinding) throw e; unfinished('receipts not recorded'); throw e; }
    // A held run is not settled: its verdict line waits for the recording that preserves its work.
    const appended = custody ? null : writeVerdict();
    if (recorded?.delivery?.outcome === 'refused' || recorded?.refused) unfinished('delivery or receipts refused');
    recovery?.verify();
    const stepsError = lap(timing, 'filing', () => stepRows(project, record));
    recovery?.verify();
    const filed = {
      suggestions: finalRun(record) ? lap(timing, 'filing', () => fileSuggestions(project, record, { runTask: filer(project, filingExec) })) : null,
      taskRecord: finalRun(record) ? lap(timing, 'filing', () => noteTaskRecord(record, { runTask: filer(project, filingExec) })) : null,
      deliverables: finalRun(record) ? preserveDeliverables(record, { project }) : null };
    // Last, so an answer in the record means that everything above was done.
    if (keepAnswer && appended && !stepsError && leftToSupervisor(project, record, { recorded, ...filed })) {
      try { writeJsonAtomic(path.join(record.artifacts, 'run-record.json'), { ...record, answer: { recorded, ...filed } }); }
      catch { /* a wait then checks the run in full */ }
    }
    return { appended, result: { ...record, recorded }, record, retro: true, stepsError, ...filed };
  }, lock);
}

// Whether a recording settled everything and the supervisor that made it goes on to clean up after the run: the
// conditions recordDetached (src/detach.mjs) sets for that. Only then may a wait show the answer and clean up nothing.
function leftToSupervisor(project, record, { recorded, suggestions, taskRecord, deliverables }) {
  return record.status === 'completed' && record.verdict === 'passed' && record.outcome !== 'refusal-repaired' && !!record.workingPath
    && !recorded?.held && !recorded?.refused && (!recorded?.delivery || ['unchanged', 'pushed'].includes(recorded.delivery.outcome))
    && (currentWorkflow(record.workflow) !== 'hornbook-groom' || !!recorded?.proposalApplied)
    && !suggestions?.error && !suggestions?.failed && !taskRecord?.error && deliverables?.status !== 'incomplete'
    && record.continuation?.mode !== 'adopt' && !launchLine(project, row => row.run === record.run && row.recovery === 'adopt');
}

// The answer the run's supervisor kept for this very end of the run (DH-2795), or null: another end, a newer attempt, an
// unfinished record or a missing verdict line leaves the wait to check the run in full. Every full check drops the answer.
function supervisorAnswer(project, runId, detail) {
  const { answer, ...record } = readJson(path.join(runArtifacts(detail, runId), 'run-record.json'), null) ?? {};
  const attempt = lastAttemptOf(project, runId);
  const sameEnd = (row, at) => row?.run === runId && row.verdict === 'passed' && (Number(row.attempt) || 0) === attempt && at === detail.completed_at;
  return answer && !record.unfinished && detail.status === 'completed' && detail.completed_at && sameEnd(record, record.completedAt)
    && journalLines(project).some((row) => sameEnd(row, row?.at)) ? { ...record, ...answer, retrospective: null, leftToSupervisor: true } : null;
}

// The retrospective runs after release, including for confirmed adjudications but not inspections. A step row that could
// not be written is the retrospective's failure; the verdict and receipts above stand. Suggestions follow the same rule:
// only a final run is read, and their failure never changes the verdict.
function finishRecord(project, { result, record, retro, stepsError, suggestions, taskRecord, deliverables }, filingExec, recovery, timing) {
  recovery?.verify();
  return retro ? {
    ...result,
    retrospective: stepsError ? failedRetrospective(stepsError) : lap(timing, 'filing', () => afterRun(project, { record, runTask: filer(project, filingExec) })),
    suggestions,
    taskRecord,
    deliverables,
  } : result;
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

// The CLI can exit before the run's final status is written; wait briefly for a settled status.
async function settle(project, runId, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const { status } = archonJson(project, ['workflow', 'get', runId], STATUS_READ_MS);
    if (!ACTIVE.includes(status) || Date.now() > end) return status;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Re-checks a settled run; a running run is reported without recording anything. The status is re-read under the run's
// record lock, the lock recovery also takes: a check cannot record a run while a continuation is starting, and a
// continuation cannot start under a check that is recording. The retrospective runs after the lock is released, so its
// filing call never holds up a recovery.
export async function checkRun(project, runId, actor, options = {}) {
  // A run is settled through the engine home that owns it (DH-1152); a protected recheck records no Archon run.
  if (options?.recovery || protectedLaunchOf(project, runId)) return withProgress(() => checkRunBody(project, runId, actor, options));
  return withProgress(() => withRunHome(project, runId, () => checkRunBody(project, runId, actor, options)));
}

// A retained host may be unable to enforce a newer write guard. Recognize the same read-only result before handing off.
export function storedRunVerdict(detail, runId, { reverify, digest, reconcile, close } = {}) {
  if (reverify || digest !== undefined || reconcile || close || ACTIVE.includes(detail.status) ||
      [INTEGRATE, ADJUDICATE, RECHECK].includes(currentWorkflow(detail.workflow_name))) return null;
  const stored = readJson(path.join(runArtifacts(detail, runId), 'run-record.json'), null);
  return stored?.verdict === 'passed' && !stored.unfinished && stored.run === runId && stored.workingPath && !exists(stored.workingPath)
    ? { ...stored, recorded: null, readOnly: true } : null;
}

async function checkRunBody(project, runId, actor, { digest, setAside, reconcile, close, reverify, lock, filingExec, recovery, timing, onVerdict, waited } = {}) {
  const protectedRun = protectedLaunchOf(project, runId);
  if (protectedRun) {
    if (recovery || reconcile || close) throw new Error('protected rechecks cannot use recovery, reconciliation or closing');
    return withRecordLock(project, runId, () => checkProtectedRun(project, runId, protectedRun, actor, digest), lock);
  }
  const query = recovery ? (_project, args, timeout) => recovery.read(args, timeout) : archonJson;
  recovery?.verify();
  const settled = await withRecordLock(project, runId, async () => {
    // The detail a wait polled is still this run's end: a continuation journals its attempt under this lock first.
    const kept = waited && supervisorAnswer(project, runId, waited);
    if (kept) return { result: kept };
    let detail;
    try { detail = query(project, ['workflow', 'get', runId], STATUS_READ_MS); }
    catch (e) {
      if (recovery) throw e;
      const hold = operatorStops(project).get(runId);
      if (hold && !hold.operatorStopResolution) return { result: operatorStopResult(project, hold, actor) };
      if (boundHome()) throw e;
      // No home answered the run (DH-2185): say so, name the home its launch recorded, and keep Archon's own words.
      const recorded = recordedHome(project, runId);
      throw new Error(`run ${runId} is in no Archon home in use${recorded ? `; its launch recorded the Archon home ${recorded}` : ''}: ${e.message}`);
    }
    if (recovery && (detail.id !== runId || detail.workflow_name !== (recovery.workflow ?? 'hornbook-task') || detail.status !== (recovery.status ?? 'failed'))) throw new Error('historical run changed before recording');
    if (reconcile && currentWorkflow(detail.workflow_name) !== INTEGRATE) throw new Error(`--reconcile applies only to ${INTEGRATE} runs; ${runId} is ${detail.workflow_name}`);
    if (close && currentWorkflow(detail.workflow_name) !== INTEGRATE) throw new Error(`--close applies only to ${INTEGRATE} runs; ${runId} is ${detail.workflow_name}`);
    if (close && reconcile) throw new Error('--close and --reconcile are different recoveries; give one');
    if (setAside && currentWorkflow(detail.workflow_name) !== TRYOUT) throw new Error(`--set-aside applies only to ${TRYOUT} runs; ${runId} is ${detail.workflow_name}`);
    if (digest !== undefined && ![ADJUDICATE, RECHECK, TRYOUT].includes(currentWorkflow(detail.workflow_name))) {
      if (currentWorkflow(detail.workflow_name) === INTEGRATE) throw new Refusal('digest-refused', `--digest confirms only ${ADJUDICATE}, ${RECHECK} or ${TRYOUT} runs; ${runId} is ${INTEGRATE}; nothing finished`);
      throw new Error(`--digest confirms only ${ADJUDICATE}, ${RECHECK} or ${TRYOUT} runs; ${runId} is ${detail.workflow_name}`);
    }
    if (close) return { result: await closeIntegrate(project, runId, actor) };
    const operator = await checkOperatorStop(project, runId, actor, { read: query, detail, lock, recovery });
    if (operator) return { result: operator };
    // An ownerless source run that a later run adopted is history: its continuation is checked, not recorded again.
    const continuedAs = currentWorkflow(detail.workflow_name) === 'hornbook-task' ? adoptionOf(project, runId) : null;
    // Only the workflows whose stops the harness records keep their interrupted runs apart; a landing or review run keeps
    // its own recovery. A run hb's spend guard stopped keeps that stop, and an adopted one is continued (DH-1201).
    const interrupted = OPERATOR_STOP_WORKFLOWS.includes(currentWorkflow(detail.workflow_name)) ? interruptedOf(detail) : null;
    if (interrupted && !continuedAs && !recordedStop(project, runId)) return { result: recordInterrupted(project, runId, detail, actor, interrupted) };
    if (ACTIVE.includes(detail.status)) {
      const claudeConfig = claudeConfigOf(project, runId);
      // A run whose process is gone keeps verdict running (the pump and hb deliver branch on it) with the mark and answer.
      const dead = detail.status === 'running' && ownerGone(detail);
      return { result: { run: runId, status: detail.status, workflow: detail.workflow_name, verdict: 'running', problems: [], recorded: null, ...(claudeConfig && { claudeConfig }),
        ...(dead && { ownerGone: true, message: goneAnswer(runId, detail.workflow_name, actor ?? '<you>') }) } };
    }
    if (continuedAs) {
      return { result: { run: runId, status: detail.status, workflow: detail.workflow_name, verdict: 'continued', continuedBy: continuedAs,
        problems: [], recorded: null,
        message: `hb: run ${runId} was adopted by run ${continuedAs}; check that run with: hb run --check ${continuedAs} --as ${actor}` } };
    }
    if (currentWorkflow(detail.workflow_name) === INTEGRATE) return { result: await finishIntegrate(project, runId, actor, { reconcile }) };
    // Show the stored verdict for a recorded pass whose worktree is gone, without verifying or recording it again.
    // --reverify verifies it again; an unfinished record (delivery refused, receipts not recorded) is checked as before.
    if (!reverify && digest === undefined && !reconcile && currentWorkflow(detail.workflow_name) !== ADJUDICATE && currentWorkflow(detail.workflow_name) !== RECHECK) {
      const verbose = query(project, ['workflow', 'get', runId, '--verbose'], STATUS_READ_MS);
      const stored = storedRunVerdict({ ...detail, transcript_path: verbose.transcript_path }, runId);
      if (stored) {
        // A pending or changed build record can still be noted; an already noted text adds no line.
        return { result: { ...stored, taskRecord: finalRun(stored) ? lap(timing, 'filing', () => noteTaskRecord(stored, { runTask: filer(project, filingExec) })) : null,
          deliverables: finalRun(stored) ? preserveDeliverables(stored, { project }) : null } };
      }
    }
    // The task to deliver comes from Archon's record of the run message hb built, not from a file inside the run.
    const trustedId = currentWorkflow(detail.workflow_name) === CONFLICT ? leadingTaskId(detail.user_message)
      : String(detail.user_message ?? '').trim().match(/^Backlog task (\S+) /)?.[1] ?? null;
    return { pieces: await recordPieces(project, runId, detail.workflow_name, { actor, trustedId, message: detail.user_message, digest, setAside, lock, filingExec, recovery, reverify, detail, timing,
      // Only a run's supervisor asks for the verdict line it wrote, and only it cleans up after the recording.
      keepAnswer: !!onVerdict }) };
  }, lock);
  if (settled.pieces?.appended) onVerdict?.(settled.pieces.appended);
  return settled.pieces ? finishRecord(project, settled.pieces, filingExec, recovery, timing) : settled.result;
}

// A later naming of the same detached launch supersedes the guess, even for lookups by run ID.
function effectiveLaunches(lines) {
  const last = new Map();
  for (const row of lines) if (row?.launch && row.run) last.set(row.launch, row);
  return lines.filter(row => !row?.launch || !row.run || last.get(row.launch) === row);
}

export function launchLine(project, match) {
  const file = RUNS(project);
  if (!exists(file)) return null;
  const launches = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    try { const row = JSON.parse(line); if (row?.launch) launches.push(row); } catch { /* a blank or partial line */ }
  }
  return effectiveLaunches(launches).findLast(match) ?? null;
}

export const protectedLaunchOf = (project, run) => launchLine(project, (row) => row.run === run && row.stepBoundary);

export function protectedControl(launch, run) {
  const dir = launch.stepBoundary;
  const control = readJson(path.join(dir, 'launch.json'));
  const named = readJson(path.join(dir, 'run.json'));
  if (control.dir !== dir || control.root !== path.join(dir, 'root') || named.run !== run ||
      control.workflow !== RECHECK || !['codex', 'claude'].includes(control.provider) || (control.route ?? 'codex') !== control.provider ||
      control.selection.ledger !== launch.ledger) {
    throw new Error('protected recheck host launch evidence does not match the requested run');
  }
  return { ...control, ...named, outcome: readJson(path.join(dir, 'outcome.json'), null) };
}

function checkProtectedRun(project, run, launch, actor, digest) {
  const boundary = protectedControl(launch, run);
  const { selection, root, state, dir, outcome, release } = boundary;
  const result = { run, workflow: RECHECK, status: 'running', verdict: 'running', stepBoundary: true, release,
    problems: [], gates: {}, recorded: null, tokens: { total: 0, run: 0 } };
  if (!outcome) {
    if (gone(boundary.supervisorPid)) throw new Error('protected recheck supervisor ended without a trusted terminal record');
    if (digest !== undefined) throw new Error('a protected recheck can be confirmed only after it completes');
    return result;
  }
  if (outcome.status === 'cancelled') {
    return { ...result, status: 'cancelled', verdict: 'cancelled', exitCode: 1,
      problems: outcome.authErased ? [] : ['staged sign-in cleanup failed'],
      message: `hb: protected run ${run} cancelled${outcome.authErased ? '' : '; staged sign-in cleanup failed'}` };
  }
  try {
    if (outcome.stopped) throw new Error(`spend limit: ${outcome.stopped}`);
    if (outcome.rejected) throw new Error(outcome.rejected);
    if (outcome.code !== 0 || !outcome.authErased) throw new Error('the supervised protected recheck failed or did not finish cleanly');
    result.tokens = outcome.tokens;
    result.spend = outcome.spend;
    result.status = outcome.workflowStatus === 'completed' ? 'completed' : 'failed';
    const gates = ['provenance', 'load', 'review', 'save-proposal', 'final-gate'];
    if (result.status !== 'completed' || outcome.reviewer?.provider !== boundary.provider || outcome.reviewer.model !== boundary.model ||
        !gates.every((id) => outcome.gates?.[id] === 'completed')) {
      throw new Error('protected workflow did not complete its pinned gates');
    }
    const git = (...args) => boundaryExec(root, ['/usr/bin/env', 'GIT_OBJECT_DIRECTORY=/work/.git/objects',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES=', '/usr/bin/git', ...args], 30000, state);
    const clean = git('status', '--porcelain', '--untracked-files=all');
    const head = git('rev-parse', 'HEAD');
    if (clean.status !== 0 || clean.stdout || head.status !== 0 || head.stdout.trim() !== boundary.baseline) {
      throw new Error('protected review checkout changed or could not be verified');
    }
    const identities = [];
    const file = (name) => safeBoundaryFile(root, [...boundary.artifacts, name], 1024 * 1024, identities);
    const json = (name) => {
      const bytes = file(name);
      try { return JSON.parse(bytes); } catch { throw new Error(`protected artifact ${name} is not JSON`); }
    };
    const context = json('provenance.json');
    const loaded = json('selection.json');
    if (context.run !== run || context.release !== release || context.lockFingerprint !== boundary.lockFingerprint || context.workflow !== RECHECK ||
        context.baseline !== boundary.baseline || context.task !== boundary.message || JSON.stringify(loaded) !== JSON.stringify(selection)) {
      throw new Error('protected artifact provenance or selection differs from trusted launch evidence');
    }
    const bytes = file('proposal.json');
    const proposal = checkRecheckProposal(bytes, { run, task: selection.id, subject: 'code', head: selection.head, selection });
    if (proposal.problems.length) throw new Error(`protected proposal refused: ${proposal.problems.join('; ')}`);
    const script = path.join(releasePath(project, release), 'bin/task.mjs');
    const snapshot = { digest: proposal.digest, identities, gates, run, checkout: boundary.baseline };
    const recordFile = path.join(dir, 'inspection.json');
    const artifacts = path.join(dir, 'snapshot');
    const saved = path.join(artifacts, 'proposal.json');
    if (digest !== undefined) {
      const inspected = readJson(recordFile, null);
      if (digest !== proposal.digest || JSON.stringify(inspected) !== JSON.stringify(snapshot)) {
        throw new Error('protected proposal was not inspected or its artifacts changed; inspect it again');
      }
    } else {
      const current = protectedSelection(project, selection.id, selection.head, selection.covered?.receipt, script);
      const stale = freshnessProblems(selection, current);
      if (current.condition === 'PAUSED' || stale.length) throw new Error(`stale protected recheck: ${stale.join('; ') || 'task is paused'}`);
    }
    fs.mkdirSync(artifacts, { recursive: true, mode: 0o700 });
    fs.writeFileSync(saved, bytes);
    writeJsonAtomic(path.join(artifacts, 'selection.json'), selection);
    writeJsonAtomic(recordFile, snapshot);
    Object.assign(result, { verdict: 'passed', artifacts, gates: Object.fromEntries(gates.map((id) => [id, 'completed'])),
      provenance: { provider: boundary.provider, requestedModel: boundary.model } });
    if (digest !== undefined) result.recorded = confirmRecheck(project, result, { user_message: `${selection.id} code ${selection.head}` }, actor, digest, script);
    else result.proposal = { file: saved, bytes, digest: proposal.digest };
    return result;
  } catch (error) {
    return { ...result, status: result.status === 'running' ? 'failed' : result.status,
      verdict: 'blocked', problems: [error.message], recorded: null };
  }
}

// Every delivery launch line of a runs.jsonl for a task, oldest first: the run ids and branches a resumed delivery may
// recognise without another launch. A run recorded twice is one attempt, so a stop that writes the line again cannot
// make a single attempt look ambiguous.
export function deliveryLinesOf(lines, task) {
  const found = [];
  const seen = new Set();
  const intents = new Map();
  for (const r of effectiveLaunches(lines)) {
    if (!r || currentWorkflow(r.workflow) !== 'hornbook-task' || r.deliveryLaunch?.task !== task) continue;
    const branch = r.deliveryLaunch.branch;
    if (!r.run) intents.set(branch, r);
    else {
      intents.delete(branch);
      if (!seen.has(r.run)) { seen.add(r.run); found.push(r); }
    }
  }
  return [...found, ...intents.values()];
}

export function deliveryLines(project, task) {
  const file = RUNS(project);
  const lines = exists(file) ? fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => {
    try { return [JSON.parse(l)]; } catch { return []; }
  }) : [];
  return deliveryLinesOf(lines, task);
}

// The mechanism a managed rerun would use to continue a prior implement session inside a new Archon run. The pinned
// Archon 0.14.0 has none: a CLI run starts without a conversation scope, so persist_session saves nothing for a later
// run, persistence is dropped on loop nodes, and context.resume reaches only completed nodes of the same run. A release
// that gains a supported mechanism sets supported and must also wire its launch, or preflight refuses to claim a resume
// it cannot make. The reason is recorded on the rerun, so an operator sees why it started fresh.
export function crossRunResume(release) {
  return {
    supported: false,
    reason: `Archon ${release?.tools?.archon?.version ?? 'unknown'} cannot continue a prior run's implement session in a new run: a CLI run has no persist_session scope, loop nodes keep no cross-run session, and context.resume stays inside one run`,
  };
}

// What a managed hornbook-task rerun knows about continuing the implement session of the latest prior run for the same
// task and task branch, from local evidence only. Only the latest prior run is ever considered: when it completed, is
// still live, or its evidence is missing or incompatible, the rerun starts fresh rather than searching an older run.
// A coordinator stop that nothing has answered since blocks the rerun outright. The decision is recorded on the rerun:
//   { action: 'resume', code: 'resume', source }                  the session can be continued by the supplied mechanism
//   { action: 'fresh', code, reason, source }                     the rerun starts fresh for the stated reason
//   { action: 'blocked', code: 'evidence-unavailable', reason, source: null }  uncertain history
//   { action: 'blocked', code: 'stop-unanswered', reason, source }  starting the rerun would retry an unanswered stop
export function resumeDecision({
  task, version, branch, provider, model, runInput = '', contextDigest = null, decisions = [],
  lines = [], malformed = 0,
  readRecord = (artifacts) => (artifacts ? readJson(path.join(artifacts, 'run-record.json'), null) : null),
  readDiagnostic = (artifacts) => (artifacts ? readJson(path.join(artifacts, 'implement-diagnostic.json'), null) : null),
  readContext = (artifacts) => {
    try { return taskContentDigest(JSON.parse(fs.readFileSync(path.join(artifacts, 'task-context.json'), 'utf8'))); } catch { return null; }
  },
  mechanism = { supported: false, reason: 'no supported cross-run resume mechanism' },
} = {}) {
  const fresh = (code, reason, source = null) => ({ action: 'fresh', code, reason, source });
  // A malformed line could be the latest prior run, so nothing is selected from an inventory that cannot be trusted.
  const blocked = reason => ({ action: 'blocked', code: 'evidence-unavailable', reason, source: null });
  if (malformed) return blocked('runs.jsonl contains unreadable entries');
  // A delivery launch line attributes a managed task run to this task, even before its record is written.
  const delivered = new Map();
  let pending = null;
  for (const launch of deliveryLinesOf(lines, task)) {
    if (launch.run) delivered.set(launch.run, launch.deliveryLaunch);
    else pending = launch.deliveryLaunch;
  }
  // A launch with no run id is the latest attempted run for this task. Its run cannot be established, and an older run
  // must never stand in for it, so no session is offered while the intent is unresolved.
  if (pending) return blocked('a source launch has no run id');
  // Every line of each run: a run is attributed by any of them, read from the one that names its artifacts (a delivery
  // line recovered after the fact has none) and ordered by the latest time recorded for it.
  const current = new Map();
  lines.forEach((line, index) => {
    if (!line || typeof line.run !== 'string' || !line.run || currentWorkflow(line.workflow) !== 'hornbook-task') return;
    const entry = current.get(line.run) ?? { lines: [], index };
    entry.lines.push({ line, index });
    entry.index = index;
    current.set(line.run, entry);
  });
  const named = (record) => {
    const id = record?.provenance?.criteriaSnapshot?.id;
    if (typeof id === 'string' && id) return id;
    const m = String(record?.provenance?.task ?? '').match(/^Backlog task (\S+) /);
    return m?.[1] ?? null;
  };
  const candidates = [];
  for (const [run, entry] of current) {
    const source = entry.lines.filter(({ line }) => line.artifacts).at(-1)?.line ?? null;
    const record = readRecord(source?.artifacts ?? null);
    const id = named(record);
    const managed = delivered.has(run);
    if (id !== task && !managed) continue;
    // A record that names another task, names another run, or cannot be read is kept as the latest candidate with no
    // usable evidence: it was still launched for this task, so no older run may be searched in its place.
    const usable = id === task && record?.run === run ? record : null;
    const times = entry.lines.map(({ line }) => Date.parse(line.at)).filter((t) => Number.isFinite(t));
    const fallback = Date.parse(usable?.completedAt ?? '');
    const at = times.length ? times.at(-1) : fallback;
    candidates.push({ run, index: entry.index, record: usable, delivery: delivered.get(run) ?? null, at: Number.isFinite(at) ? at : null });
  }
  if (!candidates.length) return fresh('no-prior-run', 'no prior run for this task is recorded');
  // An unorderable run could be the latest, so no run is selected when the times cannot be told apart.
  if (candidates.some((c) => c.at === null)) return fresh('evidence-unavailable', 'a recorded run for this task has no readable time, so the latest prior run cannot be told');
  candidates.sort((a, b) => b.at - a.at || b.index - a.index);
  const chosen = candidates[0];
  const base = { run: chosen.run };
  if (!chosen.record) return fresh('evidence-unavailable', 'the latest prior run for this task has no usable run record; no older run is searched', base);
  const record = chosen.record;
  // A spend limit or a stop leaves a completed workflow unfinished: hb recorded the stop on the run.
  const halted = !!(record.stopped || record.status === 'cancelled');
  if (record.status === 'completed' && !halted) return fresh('prior-completed', 'the latest prior run completed', base);
  // A paused or live run is not a source: its own resume and the existing admission gates decide what happens to it.
  if (record.status === 'paused') return fresh('prior-paused', 'the latest prior run is paused; resume that run instead of starting a new one', base);
  if (ACTIVE.includes(record.status)) return fresh('prior-active', `the latest prior run is still ${record.status}; the existing admission gates decide what happens to it`, base);
  if (!['completed', 'failed', 'cancelled'].includes(record.status)) return fresh('evidence-unavailable', `the latest prior run's outcome is ${record.status ?? 'unrecorded'}, so it cannot be called unfinished`, base);
  // An unanswered coordinator stop blocks before any compatibility judgement: starting fresh would still retry the same
  // item. The stop is answered by the task's own content changing (a recorded decision or note) or by this rerun's own
  // message; the ledger and derived state move on their own, so they never answer it.
  const diagnostic = readDiagnostic(record.artifacts ?? null);
  if (diagnostic?.blocked === true) {
    const stop = typeof diagnostic.message === 'string' && diagnostic.message.trim() ? diagnostic.message.trim() : 'coordinator-owned work stops retries';
    const pinned = contextDigest ? readContext(record.artifacts ?? null) : null;
    const questions = Array.isArray(diagnostic.coordinatorItems) ? diagnostic.coordinatorItems : stop.match(/coordinator:.*?(?=; (?:coordinator|run|verify):|$)/gs) ?? [];
    // A PO decision for this run and item answers it: a criterion interpretation or a `--done` answer on the current
    // version. Its time is not compared with the run's completion, which a resume of the run rewrites.
    const answered = questions.length > 0 && questions.every((question) => decisions.some((d) => d.run === chosen.run && d.taskVersion === version && d.question === question
      && (Number.isInteger(d.criterion) && d.criterion > 0 && typeof d.answer === 'string' && d.answer.trim() || typeof d.done === 'string' && d.done.trim())))
      && String(version).startsWith(record.provenance?.criteriaSnapshot?.version ?? '!');
    if (!answered && String(runInput ?? '').trim() === '' && !(pinned && pinned !== contextDigest)) {
      return { action: 'blocked', code: 'stop-unanswered', reason: stop, source: { run: chosen.run } };
    }
  }
  // A managed run is cut from the task branch hb sets, so a launch line proves the branch; a newer explicit-branch or
  // --no-worktree run leaves no launch line and cannot stand for the task branch.
  if (!chosen.delivery) return fresh('branch-unavailable', 'the latest prior run was not a managed launch on the task branch; no older run is searched', base);
  if (chosen.delivery.taskBranch && chosen.delivery.taskBranch !== branch) return fresh('branch-changed', `the latest prior run was cut from ${chosen.delivery.taskBranch}, not ${branch}`, base);
  const priorVersion = record.provenance?.criteriaSnapshot?.version;
  if (typeof priorVersion !== 'string' || priorVersion.length < 12) return fresh('evidence-unavailable', 'the latest prior run did not record the task version it read', base);
  if (!String(version ?? '').startsWith(priorVersion)) return fresh('task-version-changed', `the task version is ${String(version ?? '').slice(0, 12) || 'unrecorded'}, but the latest prior run read ${priorVersion}`, base);
  const binding = record.bindings?.implement ?? null;
  const priorProvider = binding?.provider ?? record.steps?.implement?.provider ?? null;
  const priorModel = binding?.requestedModel ?? record.provenance?.requestedModel ?? null;
  if (!priorProvider || !priorModel) return fresh('binding-unavailable', 'the latest prior run did not record the provider and model of its implement step', base);
  if (priorProvider !== provider) return fresh('provider-changed', `the implement step now runs on ${provider}, but the latest prior run ran on ${priorProvider}`, base);
  if (priorModel !== model) return fresh('model-changed', `the implement step now runs ${model}, but the latest prior run ran ${priorModel}`, base);
  const sessionIds = (record.steps?.implement?.sessionIds ?? []).filter((id) => typeof id === 'string' && id);
  if (!sessionIds.length) return fresh('session-unavailable', 'the latest prior run recorded no implement session', base);
  const kind = diagnostic?.blocked === true ? 'coordinator-stop' : halted ? 'stopped' : 'incomplete';
  const source = {
    run: chosen.run, sessionId: sessionIds.at(-1), sessionIds,
    workingPath: typeof record.workingPath === 'string' && record.workingPath ? record.workingPath : null,
    branch: chosen.delivery.taskBranch ?? branch, provider: priorProvider, model: priorModel, taskVersion: priorVersion,
    ended: record.status, stopped: record.stopped ?? null, kind,
  };
  if (!mechanism?.supported) return fresh('unsupported', mechanism?.reason ?? 'the pinned Archon has no supported cross-run resume', source);
  return { action: 'resume', code: 'resume', reason: `continue the implement session of run ${chosen.run}`, source };
}

// Recover an interrupted source launch only from a single durable intent and independent
// backend and run-artifact evidence. A missing or ambiguous fact leaves the intent pending.
export function recoverSourceIntent(project, record, actor, message, status, list = (limit) => archonJson(project, ['workflow', 'runs', '--limit', String(limit)]), verify = () => {}) {
  try {
    if (currentWorkflow(record.workflow) !== 'hornbook-task' || typeof message !== 'string') return false;
    const p = record.provenance;
    const context = readJson(path.join(record.artifacts, 'task-context.json'), null);
    // The launch proof hashed the full message; a file-route run recorded only the pointer, so read the artifact copy.
    const fullText = recordedFullMessage(record.artifacts, message) ?? message;
    const lines = fs.readFileSync(RUNS(project), 'utf8').split('\n').flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const possible = lines.filter((r) => !r.run && r.workflow === record.workflow && r.deliveryLaunch?.branch === p?.branch);
    if (possible.length !== 1) return false;
    const d = possible[0].deliveryLaunch;
    if (lines.some((r) => r.run && r.deliveryLaunch?.branch === d.branch)) return false;
    if (!/^[0-9a-f]{64}$/.test(d.version ?? '') || !/^[0-9a-f]{40,64}$/.test(d.baseline ?? '') ||
        !/^[0-9a-f]{40,64}$/.test(d.claimBaseline ?? '') || !d.release || d.actor !== actor ||
        d.messageHash !== createHash('sha256').update(fullText).digest('hex')) return false;
    if (p.run !== record.run || p.workflow !== record.workflow || p.task !== message || p.branch !== d.branch ||
        p.release !== d.release || p.baseline !== d.baseline || record.baseline !== d.baseline ||
        p.claimBaseline !== d.claimBaseline || p.criteriaSnapshot?.id !== d.task || p.criteriaSnapshot?.version !== d.version.slice(0, 12) ||
        context?.id !== d.task || context.version !== d.version || context.derived?.version !== d.version ||
        status.version !== d.version || status.claim?.actor?.id !== actor || status.claim?.baseline !== d.claimBaseline) return false;
    let all;
    for (let limit = 1000; limit <= 100000; limit *= 10) {
      const result = list(limit);
      if (!Array.isArray(result?.runs) || result.scopeFallback === true || !Number.isInteger(result.total) || result.total < result.runs.length) return false;
      if (result.total === result.runs.length) { all = result.runs; break; }
      if (result.runs.length < limit) return false;
    }
    if (!all) return false;
    const matches = all.filter((r) => r.workflow_name === record.workflow && r.user_message === message);
    if (matches.length !== 1 || matches[0].id !== record.run) return false;
    verify();
    writeDeliveryLine(project, { run: record.run, workflow: record.workflow, deliveryLaunch: d });
    return true;
  } catch (e) { if (e.recoveryBinding) throw e; return false; }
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

const ADJUDICATE = 'hornbook-adjudicate';
const RECHECK = 'hornbook-recheck';
// Merges the integration branch into a conflicting task branch (DH-1360); a passed run is delivered as a build is.
const CONFLICT = 'hornbook-conflict';
// Judges one accepted task's criteria that no test checks (DH-1974); it records no receipt and needs no claim.
const JUDGE = 'hornbook-judge';
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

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
function inspectedReceipt(project, record, proposal) {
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

function confirmAdjudication(project, record, detail, actor, digest) {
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
function confirmRecheck(project, record, detail, actor, digest, script) {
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
const nodeActor = (record, node, ran = node) => ({
  kind: 'workflow-node', id: `archon:${record.run}:${node}`,
  host: record.bindings?.[ran]?.provider ?? record.provenance?.provider ?? 'unknown',
  model: record.bindings?.[ran]?.requestedModel ?? record.provenance?.requestedModel ?? 'unknown', session: `${record.run}:${node}`,
});

export const actorOf = (id, session) => ({ kind: id.startsWith('human:') ? 'human' : 'agent', id, host: id.split(':')[0], model: 'unknown', session });

const readDir = (dir) => (exists(dir) ? fs.readdirSync(dir).sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')) || (a < b ? -1 : 1)) : []);

// The gate's key for reusable checks: the committed tree, the checks configuration and the release.
export const checksKey = (tree, config, release) => sha256(JSON.stringify([tree, config, release])).slice(0, 32);

// The final commit's key, from the release copy of checks.json (a run step can edit the worktree copy); null when not keyable.
// A run that passed before hb gave its worktree back (DH-2875) names the commit its result was for, `checked`: its files in
// Git give the key, and checksProblems still wants a completed gate to have printed that key.
export function checksExpected(project, releaseId, wt, checked = null) {
  if (!wt) return null;
  const there = exists(wt);
  if (!there && !/^[0-9a-f]{40,64}$/.test(checked ?? '')) return null;
  const t = there ? git(wt, 'rev-parse', 'HEAD^{tree}') : git(project, 'rev-parse', '--verify', '--quiet', `${checked}^{tree}`);
  const tree = t.ok ? t.stdout.trim() : '';
  const clean = !there || (({ ok, stdout }) => ok && !stdout.trim())(git(wt, 'status', '--porcelain'));
  const config = sharedWorkflowFile(releasePath(project, releaseId), 'checks.json');
  if (!tree || !clean || !exists(config)) return null;
  const tiers = sharedWorkflowFile(releasePath(project, releaseId), 'check-tiers.json');
  return checksKey(tree, exists(tiers) ? { tier: 'full', contract: readJson(tiers) } : readJson(config), releaseId);
}

// Archon cuts a node's output preview at about 200 characters and ends it with "..."; a long first line (a rerun of a branch
// that already holds commits) cuts the key, so a cut key counts by its first 16 or more characters.
const cutKey = (line, k) => { const m = /^checks key ([0-9a-f]{16,})\.\.\.$/.exec(line); return !!m && k.startsWith(m[1]); };

// Any step can write checks.json, so a reused result counts only for the final commit's key, printed by a completed gate
// node: verify for its own result, or final-gate when it reuses a post-fix result at the final commit (DH-55).
// An entry marked wholeSuiteOwed (DH-931, DH-969) is an afterFix result, whose key is that tier's and not the full tier's: it
// makes no full-check claim to compare with the final commit's full key, and landing takes it for no full-check proof.
export function checksProblems(nodes, checks, expected) {
  if (!Array.isArray(checks)) return [];
  const keys = [...new Set(checks.filter((c) => c?.reused === true && c.wholeSuiteOwed !== true).map((c) => c.key))];
  const gates = nodes.filter((n) => (n.nodeId === 'verify' || n.nodeId === 'final-gate') && n.state === 'completed');
  const lines = gates.flatMap((n) => String(n.outputPreview ?? '').split(/\r?\n/));
  return keys.flatMap((k) => [
    ...(k === expected ? [] : [`checks mismatch: the reused checks are for key ${k}, but the final commit's key is ${expected ?? 'none'}`]),
    ...(lines.some((l) => l.startsWith(`checks key ${k}`) || cutKey(l, k)) ? [] : [`checks mismatch: no completed gate node printed checks key ${k}`]),
  ]);
}

// sessions: { node: 'fresh' | { resume: source } } from release.json. Each completed node must have started its session
// as declared, and a continued node must have forked rather than reused its source's session.
export function sessionProblems(nodes, sessions) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const problems = [];
  for (const n of nodes.filter((x) => x.state === 'completed' && sessions[x.nodeId])) {
    const want = sessions[n.nodeId];
    const origin = n.execution?.binding?.sessionOrigin ?? 'unrecorded';
    if (want === 'fresh') {
      if (origin !== 'fresh') problems.push(`session mismatch: ${n.nodeId} was ${origin}, expected fresh`);
      continue;
    }
    if (origin !== 'resumed') problems.push(`session mismatch: ${n.nodeId} was ${origin}, expected resumed from ${want.resume}`);
    const source = new Set(byId.get(want.resume)?.sessionIds ?? []);
    if ((n.sessionIds ?? []).some((id) => source.has(id))) problems.push(`session mismatch: ${n.nodeId} reused the session of ${want.resume}`);
  }
  return problems;
}

export function fastLaneSessionProblems(nodes) {
  const completed = new Map(nodes.filter((n) => n.state === 'completed').map((n) => [n.nodeId, n.sessionIds ?? []]));
  const independent = (review, builder) => {
    const sessions = completed.get(review), ids = completed.get(builder);
    return sessions?.length && ids?.length && !ids.some((id) => sessions.includes(id));
  };
  if (!independent('review-r1', 'implement')) return ['session mismatch: fast lane review must use a different recorded session from implementation'];
  if (completed.has('review-r2')) {
    const builders = ['implement', 'fix-r1'];
    if (completed.has('implement-continue')) builders.push('implement-continue');
    for (const builder of builders) {
      if (!independent('review-r2', builder)) return [`session mismatch: fast lane review-r2 must use a different recorded session from ${builder}`];
    }
  }
  return [];
}

// Review files are written inside the run, where an implementer node could forge one, so each must
// match a completed review node and the verdict Archon recorded for it.
function readReview(file) {
  try { return readJson(file); } catch { return null; }
}

// Select the contract from the verified run release, never from mutable run artifacts.
export function reviewContract(workflow) {
  const nodes = [...workflow.matchAll(/^  - id: review-r\d+\s*\n([\s\S]*?)(?=^  - id: |$(?![\s\S]))/gm)];
  if (!nodes.length) return null;
  const schemas = nodes.map((node) => node[1].match(/^    output_format:\s*\n([\s\S]*?)(?=^    [A-Za-z_][A-Za-z0-9_]*:)/m)?.[1]);
  if (schemas.some((schema) => !schema || schema !== schemas[0])) return null;
  const schema = schemas[0];
  const form = "type: object\n      properties:\n        policy: { type: string, enum: [defects-only-v1] }\n        blockers:\n          type: array\n          items:\n            type: object\n            properties:\n              id: { type: string }\n              text: { type: string }\n            required: [id, text]\n            additionalProperties: false\n        advice:\n          type: array\n          items:\n            type: object\n            properties:\n              id: { type: string }\n              text: { type: string }\n            required: [id, text]\n            additionalProperties: false\n        coverage:\n          type: array\n          items:\n            type: object\n            properties:\n              receipt: { type: string }\n              finding: { type: string }\n              result: { type: string, enum: [resolved, unresolved] }\n            required: [receipt, finding, result]\n            additionalProperties: false\n      required: [policy, blockers, advice, coverage]\n      additionalProperties: false";
  // DH-2864: the same form since the reviewer also answers each criterion; older releases have it without.
  const asked = form.replace('\n      required: [policy, blockers, advice, coverage]', "\n        criteria:\n          type: array\n          items:\n            type: object\n            properties:\n              criterion: { type: integer }\n              answer: { type: string, enum: [met, not met, cannot tell from here] }\n              place: { type: string }\n            required: [criterion, answer, place]\n            additionalProperties: false\n      required: [policy, blockers, advice, coverage, criteria]");
  if ([form, asked].includes(schema.trim())) return 'defects-only-v1';
  if (["type: object\n      properties:\n        verdict: { type: string, enum: [approve, changes] }\n        findings:\n          type: array\n          items:\n            type: object\n            properties:\n              id: { type: string }\n              severity: { type: string, enum: [blocker, should, nit] }\n              text: { type: string }\n            required: [id, severity, text]\n            additionalProperties: false\n      required: [verdict, findings]\n      additionalProperties: false", "type: object\n      properties:\n        verdict: { type: string, enum: [approve, changes] }\n        findings:\n          type: array\n          items:\n            type: object\n            properties:\n              id: { type: string }\n              severity: { type: string, enum: [blocker, should, nit] }\n              text: { type: string }\n            required: [id, severity, text]\n            additionalProperties: false\n        coverage:\n          type: array\n          items:\n            type: object\n            properties:\n              receipt: { type: string }\n              finding: { type: string }\n              result: { type: string, enum: [resolved, unresolved] }\n            required: [receipt, finding, result]\n            additionalProperties: false\n      required: [verdict, findings, coverage]\n      additionalProperties: false"].includes(schema.trim())) return 'legacy';
  return null;
}

export function reviewProblems(nodes, reviews, events, runId, contract = 'legacy') {
  const done = nodes.filter((n) => /^review-r\d+$/.test(n.nodeId) && n.state === 'completed');
  const problems = [];
  if (done.length !== reviews.length) problems.push(`review mismatch: ${reviews.length} review file(s) for ${done.length} completed review node(s)`);
  if (reviews.some((r) => !r || typeof r !== 'object')) problems.push('review mismatch: invalid review file');
  reviews = reviews.filter((r) => r && typeof r === 'object');
  if (new Set(reviews.map((r) => r.n)).size !== reviews.length) problems.push('review mismatch: duplicate review files');
  for (const r of reviews) {
    const node = done.find((n) => n.nodeId === `review-r${r.n}`);
    if (!node) problems.push(`review mismatch: review ${r.n} has no completed review-r${r.n} node`);
    else {
      const matches = Array.isArray(events) ? events.filter((e) => e?.event_type === 'node_completed' && e.step_name === node.nodeId) : [];
      const failures = Array.isArray(events) ? events.filter((e) => e?.event_type === 'node_failed' && e.step_name === node.nodeId) : [];
      const starts = Array.isArray(events) ? events.filter((e) => e?.event_type === 'node_started' && e.step_name === node.nodeId) : [];
      const unidentified = typeof runId !== 'string' || !runId || (Array.isArray(events) && events.some((e) => !e || (['node_started', 'node_failed', 'node_completed'].includes(e.event_type) && (typeof e.step_name !== 'string' || !e.step_name || e.workflow_run_id !== runId))));
      let verdict, actual;
      try {
        const e = matches[0];
        const data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        const output = data.node_output;
        const attemptOf = (ev) => (typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data)?.attempt?.id;
        const attempt = data.attempt?.id;
        const named = (ev) => { const id = attemptOf(ev); return typeof id === 'string' && id.length > 0; };
        // An earlier attempt that failed (a usage-limit wait before a resume) left no output; every start and failure must
        // name its attempt, the completed attempt started once, and each failure names another attempt.
        const tied = starts.every(named) && starts.filter((s) => attemptOf(s) === attempt).length === 1 && failures.every((f) => named(f) && attemptOf(f) !== attempt);
        // Archon 0.13.2 persists at most 32 KiB of node output.
        if (matches.length === 1 && typeof attempt === 'string' && attempt.length > 0 && tied && node.execution?.attempt?.id === attempt && !unidentified && e.workflow_run_id === runId && typeof output === 'string' && Buffer.byteLength(output) < 32768 && !data.node_output_truncated && !data.node_output_spill_path) {
          const value = JSON.parse(output);
          const tokens = output.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:]/g) ?? [];
          let depth = 0, verdictKeys = 0;
          for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token === '{' || token === '[') depth++;
            else if (token === '}' || token === ']') depth--;
            else if (depth === 1 && token.startsWith('"') && tokens[i + 1] === ':' && JSON.parse(token) === 'verdict') verdictKeys++;
          }
          if (contract === 'legacy' && verdictKeys === 1 && value && !Array.isArray(value) && typeof value === 'object' && ['approve', 'changes'].includes(value.verdict)) verdict = value.verdict;
          if (contract === 'defects-only-v1') {
            const stack = [];
            let duplicate = false;
            for (let i = 0; i < tokens.length; i++) {
              const token = tokens[i];
              if (token === '{') stack.push(new Set());
              else if (token === '[') stack.push(null);
              else if (token === '}' || token === ']') stack.pop();
              else if (token.startsWith('"') && tokens[i + 1] === ':' && stack.at(-1)) {
                const key = JSON.parse(token), current = stack.at(-1);
                if (current.has(key)) duplicate = true;
                current.add(key);
              }
            }
            const keys = (o) => o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().join(',') : '';
            const item = (x) => keys(x) === 'id,text' && typeof x.id === 'string' && x.id.trim() && typeof x.text === 'string' && x.text.trim();
            const coverage = (x) => keys(x) === 'finding,receipt,result' && typeof x.receipt === 'string' && !!x.receipt && typeof x.finding === 'string' && !!x.finding && ['resolved', 'unresolved'].includes(x.result);
            if (!duplicate && ['advice,blockers,coverage,policy', 'advice,blockers,coverage,criteria,policy'].includes(keys(value)) && value.policy === contract && Array.isArray(value.blockers) && Array.isArray(value.advice) && Array.isArray(value.coverage) && value.blockers.every(item) && value.advice.every(item) && value.coverage.every(coverage) && new Set([...value.blockers, ...value.advice].map((f) => f.id)).size === value.blockers.length + value.advice.length) {
              actual = value;
              verdict = value.blockers.length ? 'changes' : 'approve';
            }
          }
        }
      } catch { /* malformed or absent evidence */ }
      if (!verdict) problems.push(`review unconfirmed: cannot confirm output of ${node.nodeId}`);
      else if (verdict !== r.verdict) problems.push(`review mismatch: review ${r.n} says ${r.verdict}, which node review-r${r.n} did not output`);
      else if (contract === 'defects-only-v1' && (r.policy !== contract || JSON.stringify(r.findings) !== JSON.stringify(actual.blockers.map((f) => ({ ...f, severity: 'blocker' }))) || JSON.stringify(r.advice) !== JSON.stringify(actual.advice) || JSON.stringify(r.coverage) !== JSON.stringify(actual.coverage) || JSON.stringify(r.criteria) !== JSON.stringify(actual.criteria))) problems.push('review mismatch: saved review content differs from the completed node output');
    }
  }
  return problems;
}

const GRILLS = ['grill-structure', 'grill-risk'];
// The reviewers of a groom round: grill-structure alone when its grill-route node printed `combined` (DH-1280), else both,
// also for a run recorded before the route existed. The node's recorded output decides, not a file any node could write.
const roundGrills = (route) => (String(route ?? '').trim() === 'combined' ? ['grill-structure'] : GRILLS);
const ROUND = /^[1-9]\d*$/;
// Raw bytes, as gate.mjs hashes them; hashFile would normalise line endings.
const hash32 = (f) => sha256(fs.readFileSync(f)).slice(0, 32);
// The split drafts as gate.mjs hashes them: 1.md..m.md in order, each by its raw-byte hash; other names never match.
const splitHash = (dir, names) => (names.every((f, i) => f === `${i + 1}.md`)
  ? sha256(names.map((f) => `${f}\0${hash32(path.join(dir, f))}\n`).join('')).slice(0, 32) : null);
const jsonOrNull = (f) => { try { return readJson(f, null); } catch { return null; } };

// Round files are written inside the run, where any node could write or renumber them, so each round must
// match what its own bash nodes printed, as Archon recorded it.
export function roundProblems(nodes, artifacts, status) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const done = (id) => byId.get(id)?.state === 'completed';
  const output = (id) => String(byId.get(id)?.outputPreview ?? '');
  const problems = [];
  const add = (round, problem) => problems.push({ round, problem });
  const dir = path.join(artifacts, 'rounds');
  const numbers = [];
  for (const name of readDir(dir)) {
    if (!ROUND.test(name)) { add(null, `folder rounds/${name} is not a round number`); continue; }
    const n = Number(name);
    numbers.push(n);
    const at = (f) => path.join(dir, name, f);
    const round = jsonOrNull(at('round.json'));
    if (!round) { add(n, 'no readable round.json'); continue; }
    if (round.n !== n) add(n, `round.json says round ${round.n}`);
    const check = `check-proposal-r${n}`;
    const line = done(check) && output(check).match(new RegExp(`^round ${n}: proposal version ([0-9a-f]{64}) sha256 ([0-9a-f]{32})$`, 'm'));
    if (!line) add(n, `${check} did not complete with a round ${n} proposal line`);
    else {
      if (line[1] !== round.version) add(n, `round.json version ${round.version} is not ${line[1]}, which ${check} printed`);
      if (!exists(at('proposal.md')) || hash32(at('proposal.md')) !== line[2]) add(n, `proposal.md does not match the hash ${check} printed`);
      const split = output(check).match(new RegExp(`^round ${n}: split ([0-9]+) sha256 ([0-9a-f]{32})$`, 'm'));
      const drafts = readDir(at('split'));
      if (drafts.length && !split) add(n, `split/ has ${drafts.length} draft(s), but ${check} printed no split line`);
      else if (split && !drafts.length) add(n, `${check} printed ${split[1]} split draft(s), but split/ is empty`);
      else if (split && Number(split[1]) !== drafts.length) add(n, `split/ has ${drafts.length} draft(s), but ${check} printed ${split[1]}`);
      else if (split && splitHash(at('split'), drafts) !== split[2]) add(n, `split/ does not match the hash ${check} printed`);
    }
    const save = `save-grills-r${n}`;
    const printed = new Map(done(save) ? [...output(save).matchAll(new RegExp(`^(${GRILLS.join('|')}) round ${n} sha256 ([0-9a-f]{32})$`, 'gm'))].map((m) => [m[1], m[2]]) : []);
    for (const g of roundGrills(done(`grill-route-r${n}`) && output(`grill-route-r${n}`))) {
      const file = at(`${g}.json`);
      if (!exists(file)) { if (printed.has(g)) add(n, `${g}.json is missing, but ${save} saved it`); continue; }
      if (!printed.has(g)) { add(n, `${g}.json was not saved by a completed ${save}`); continue; }
      if (hash32(file) !== printed.get(g)) add(n, `${g}.json does not match the hash ${save} printed`);
      const grill = jsonOrNull(file);
      if (grill?.round !== n || grill?.version !== round.version) add(n, `${g}.json is not round ${n} at version ${round.version}`);
      // From round 2 on a reviewer ran as the resuming node or as its fresh twin (DH-744); the route skipped the other.
      if (!done(`${g}-r${n}`) && !done(`${g}-fresh-r${n}`)) add(n, `${g}-r${n} did not complete`);
    }
  }
  for (const { nodeId } of nodes) {
    const n = Number(nodeId.match(/^check-proposal-r(\d+)$/)?.[1]);
    if (n && done(nodeId) && !numbers.includes(n)) add(n, `${nodeId} completed but rounds/${n} is missing`);
  }
  for (let n = 1; n <= Math.max(0, ...numbers); n++) {
    // A round refused for a format reason has no round folder; the workflow's refusals/<n>.txt is its evidence.
    const refusedCheck = byId.get(`check-proposal-r${n}`)?.state === 'failed' && output(`check-proposal-r${n}`).includes(`round ${n}: proposal refused`);
    if (!numbers.includes(n) && !refusedCheck && !exists(path.join(artifacts, 'refusals', `${n}.txt`))) add(n, `round ${n} is missing without a failed proposal check`);
  }
  if (status === 'completed' && numbers.length) {
    const last = Math.max(...numbers);
    for (const g of roundGrills(done(`grill-route-r${last}`) && output(`grill-route-r${last}`))) if (!exists(path.join(dir, String(last), `${g}.json`))) add(last, `${g}.json is missing from the settled round`);
    for (const [id, node] of byId) {
      const n = Number(id.match(/^check-proposal-r(\d+)$/)?.[1]);
      if (n > last && node.state === 'failed') add(n, `${id} failed after the last saved round`);
    }
    const top = path.join(artifacts, 'proposal.md');
    const snap = path.join(dir, String(last), 'proposal.md');
    if (!exists(top) || !exists(snap) || hash32(top) !== hash32(snap)) add(last, 'the final proposal.md is not this round\'s snapshot');
  }
  return problems;
}

// The unrolled hornbook-groom workflow a run started on, read from its release: the cycle that owns the rounds, the
// limit its final message names, and every node the run should hold. null when the release copy cannot be read.
export function releasedGroomWorkflow(project, releaseId) {
  const file = workflowFile(releasePath(project, releaseId), 'hornbook-groom');
  if (!exists(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const limit = text.match(/echo "([\w-]+) reached its limit of (\d+) rounds without settling"/);
  const nodes = [...text.matchAll(/^  - id: ([\w-]+)/gm)].map((m) => m[1]);
  if (!limit || !nodes.length) return null;
  return { cycle: limit[1], limit: Number(limit[2]), nodes };
}

// The tool-call budgets a groom run's own release declares, by the unrolled node id the run recorded (DH-1053). The
// release copy is unrolled, so each round's node carries the budget of its prompt; empty when the copy has none.
function groomToolBudgets(project, releaseId) {
  const file = workflowFile(releasePath(project, releaseId), 'hornbook-groom');
  if (!exists(file)) return {};
  const budgets = {};
  for (const block of fs.readFileSync(file, 'utf8').split(/^(?=  - id: )/m)) {
    const id = block.match(/^  - id: ([\w-]+)/)?.[1];
    const budget = Number(block.match(/^ *Tool-call budget: (\d+)\b/m)?.[1]);
    if (id && Number.isSafeInteger(budget)) budgets[id] = budget;
  }
  return budgets;
}

// A groom step's tool calls, counted from its own transcript records, beside the budget its release declares for it. The
// count is null when the transcript cannot be read (never measured, resumed from a missing source, or the wrong provider);
// overBudget is true or false only for a known count, and null too otherwise, so an unmeasured step never reads as within budget.
function groomStepTools(nodeId, { steps, folder, budgets }) {
  let toolCalls = null;
  try {
    const read = stepRead(nodeId, steps, folder);
    if (read.boundary === 'known') toolCalls = read.counts.toolCalls;
  } catch { /* an unreadable transcript leaves the count unknown */ }
  const budget = budgets[nodeId];
  return Number.isSafeInteger(budget) ? { toolCalls, toolBudget: budget, overBudget: toolCalls === null ? null : toolCalls > budget } : { toolCalls };
}

const sameBytes = (a, b) => exists(a) && exists(b) && fs.readFileSync(a).equals(fs.readFileSync(b));

// The limit outcome of a failed groom run: null unless the cycle node failed with its limit message. The returned
// problems then say why the run's record and artifacts do not account for every round; the caller applies a proposal
// only when the list is empty and nothing else is wrong.
export function limitOutcome(nodes, artifacts, { run, status, cycle, limit, expected }) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  // Archon 0.14 gives a failed exec node no outputPreview: its last output line is the tail of the node's error,
  // "Bash node '<id>' failed [exit <n>]: <line>". Read without it, the limit message was never found and a groom that
  // used every round lost its final proposal.
  const output = (id) => {
    const n = byId.get(id);
    // An empty preview counts as none, so a failed node that carries only an error is still read.
    return String(n?.outputPreview || String(n?.error ?? '').replace(/^Bash node '[\w-]+' failed \[exit \d+\]: /, ''));
  };
  const message = output(cycle).match(new RegExp(`^${cycle} reached its limit of ([1-9]\\d*) rounds without settling$`, 'm'));
  if (byId.get(cycle)?.state !== 'failed' || !message) return null;
  const problems = [];
  const add = (problem) => problems.push(`limit outcome: ${problem}`);
  if (status !== 'failed') add(`the run is ${status}, not failed`);
  if (Number(message[1]) !== limit) add(`the cycle names a limit of ${message[1]}, but the release copy names ${limit}`);
  const found = nodes.map((n) => n.nodeId);
  const extra = found.filter((id) => !expected.includes(id));
  const missing = expected.filter((id) => !byId.has(id));
  if (extra.length) add(`unexpected node ${extra.join(', ')}`);
  if (missing.length) add(`node ${missing.join(', ')} is missing`);
  const rounds = Array.from({ length: limit }, (_, i) => i + 1);
  const refused = new Set(rounds.slice(0, -1).filter((n) =>
    byId.get(`check-proposal-r${n}`)?.state === 'failed' && proposalRefusal(artifacts, n)));
  for (const id of expected) {
    const state = byId.get(id)?.state;
    const [, step, round] = id.match(/^(.+)-r([1-9]\d*)$/) ?? [];
    let want = id === cycle || id === 'final-gate' ? 'failed' : 'completed';
    if (refused.has(Number(round))) {
      if (step === 'check-proposal') want = 'failed';
      if (/^(?:resume-route|grill-route|grill-(?:structure|risk)(?:-fresh)?|save-grills|synthesis-route|synthesize(?:-fresh)?|save-synthesis)$/.test(step)) want = 'skipped';
    } else if (/^grill-risk(?:-fresh)?$/.test(step) && !roundGrills(output(`grill-route-r${round}`)).includes('grill-risk')) want = 'skipped';
    // The route runs exactly one of a node and its fresh twin; the other is skipped.
    const twin = id.replace(/^(.+?)(-fresh)?-r(\d+)$/, (_, base, fresh, n) => `${base}${fresh ? '' : '-fresh'}-r${n}`);
    const pair = twin !== id && expected.includes(twin);
    if (want === 'completed' && state === 'skipped' && pair && byId.get(twin)?.state === 'completed') continue;
    if (state !== want) add(`${id} is ${state ?? 'absent'}, expected ${want}`);
  }
  const dir = path.join(artifacts, 'rounds');
  const numbers = [];
  for (const name of readDir(dir)) {
    if (ROUND.test(name)) numbers.push(Number(name));
    else add(`folder rounds/${name} is not a round number`);
  }
  for (const n of numbers) if (!rounds.includes(n)) add(`rounds/${n} is beyond the limit of ${limit}`);
  for (const n of rounds) {
    const tick = output(`${cycle}-check-r${n}`).trim();
    if (tick !== 'open') add(`${cycle}-check-r${n} printed ${JSON.stringify(tick)}, not "open"`);
    if (refused.has(n)) continue;
    const at = (f) => path.join(dir, String(n), f);
    if (!numbers.includes(n)) { add(`round ${n} is missing`); continue; }
    const round = jsonOrNull(at('round.json'));
    if (!round) { add(`round ${n} has no readable round.json`); continue; }
    if (round.n !== n) add(`round ${n}'s round.json says round ${round.n}`);
    let version;
    try { version = taskVersion(parseTask(fs.readFileSync(at('proposal.md'), 'utf8'))); } catch (e) { add(`round ${n}'s proposal.md is not a task file: ${e.message}`); continue; }
    if (round.version !== version) add(`round ${n}'s round.json version ${round.version} is not ${version}, the hash of its proposal`);
    const check = `check-proposal-r${n}`;
    const line = output(check).match(new RegExp(`^round ${n}: proposal version ([0-9a-f]{64}) sha256 ([0-9a-f]{32})$`, 'm'));
    if (!line) add(`${check} did not print a round ${n} proposal line`);
    else if (line[1] !== version || hash32(at('proposal.md')) !== line[2]) add(`round ${n}'s proposal.md does not match the version or hash ${check} printed`);
    const save = `save-grills-r${n}`;
    const printed = new Map([...output(save).matchAll(new RegExp(`^(${GRILLS.join('|')}) round ${n} sha256 ([0-9a-f]{32})$`, 'gm'))].map((m) => [m[1], m[2]]));
    for (const g of roundGrills(byId.get(`grill-route-r${n}`)?.state === 'completed' && output(`grill-route-r${n}`))) {
      const grill = jsonOrNull(at(`${g}.json`));
      if (!printed.has(g) || !grill || hash32(at(`${g}.json`)) !== printed.get(g)) add(`${g}.json is not the file ${save} saved`);
      if (grill && (grill.round !== n || grill.version !== version)) add(`${g}.json is not round ${n} at version ${version}`);
    }
    const synthesis = jsonOrNull(at('synthesis.json'));
    if (!synthesis) add(`round ${n} has no readable synthesis.json`);
    else {
      if (synthesis.round !== n) add(`round ${n}'s synthesis.json says round ${synthesis.round}`);
      if (synthesis.version !== version) add(`round ${n}'s synthesis.json is version ${synthesis.version}, not ${version}`);
      if (!Array.isArray(synthesis.findings)) add(`round ${n}'s synthesis.json has no findings list`);
    }
    const printedHash = output(`save-synthesis-r${n}`).match(new RegExp(`^save-synthesis round ${n} sha256 ([0-9a-f]{32})$`, 'm'));
    if (!printedHash) add(`save-synthesis-r${n} did not print the hash of its saved synthesis`);
    else if (!exists(at('synthesis.json')) || hash32(at('synthesis.json')) !== printedHash[1]) add(`round ${n}'s synthesis.json does not match the hash save-synthesis-r${n} printed`);
  }
  const last = rounds[rounds.length - 1];
  if (!sameBytes(path.join(artifacts, 'synthesis.json'), path.join(dir, String(last), 'synthesis.json'))) add(`the top-level synthesis.json is not round ${last}'s copy`);
  if (!sameBytes(path.join(artifacts, 'proposal.md'), path.join(dir, String(last), 'proposal.md'))) add(`the top-level proposal.md is not round ${last}'s copy`);
  const provenance = jsonOrNull(path.join(artifacts, 'provenance.json'));
  if (provenance?.run !== run) add('provenance.json does not name this run');
  const final = jsonOrNull(path.join(dir, String(last), 'synthesis.json'));
  const findings = Array.isArray(final?.findings) ? final.findings : [];
  if (!findings.some((f) => f && (f.severity === 'blocker' || f.severity === 'should'))) add(`round ${last}'s synthesis has no blocker or should finding`);
  return { limit, problems };
}

function proposalRefusal(artifacts, round) {
  let text;
  try { text = fs.readFileSync(path.join(artifacts, 'refusals', `${round}.txt`), 'utf8'); } catch { return null; }
  return text.split('\n').find((line) => line.startsWith('GATE FAILED:')) ?? null;
}

// The refused rounds a settled groom run repaired: Archon marks a run failed when any node fails, and a refused proposal
// fails its check-proposal node by design. null unless Archon's status is failed, the cycle node completed and every
// failed node is a check-proposal-r<n> whose refusals/<n>.txt holds the workflow's own `GATE FAILED:` line; at least one
// node must have failed, or a run Archon failed for another reason would read as repaired. Otherwise [{ round, reason }]
// in round order. The reason comes from the refusal file in the agent-writable artifacts, so it is read only for a node
// Archon recorded as failed (Archon 0.14 keeps no output for it), stripped of control characters and cut.
export function refusedRounds(nodes, artifacts, { status, cycle }) {
  if (status !== 'failed' || nodes.find((n) => n.nodeId === cycle)?.state !== 'completed') return null;
  const failed = nodes.filter((n) => n.state === 'failed');
  const rounds = [];
  for (const { nodeId } of failed) {
    const round = Number(nodeId.match(/^check-proposal-r([1-9]\d*)$/)?.[1]);
    if (!round) return null;
    const line = proposalRefusal(artifacts, round);
    if (!line) return null;
    rounds.push({ round, reason: line.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 300) });
  }
  return rounds.length ? rounds.sort((a, b) => a.round - b.round) : null;
}

// The host's own integrity checks, re-run in the run's worktree: the untouched baseline is the commit Archon recorded,
// never the provenance a node can write, and an uncommitted file is as inadmissible as a moved backlog.
export function integrityProblems(provenance, detail) {
  const problems = [];
  const recorded = typeof detail?.checkout_baseline?.commit === 'string' && detail.checkout_baseline.commit ? detail.checkout_baseline.commit : null;
  const named = typeof provenance?.baseline === 'string' && provenance.baseline ? provenance.baseline : null;
  if (!recorded) problems.push('limit outcome: Archon recorded no checkout baseline for this run');
  else if (named && named !== recorded) problems.push(`limit outcome: provenance.json names baseline ${named.slice(0, 12)}, but Archon recorded ${recorded.slice(0, 12)}`);
  const wt = detail?.working_path;
  if (!wt || !exists(wt)) return [...problems, `limit outcome: worktree ${wt ?? '(none)'} is gone; backlog/ and uncommitted files are not verified`];
  if (recorded) {
    const diff = git(wt, 'diff', '--quiet', recorded, 'HEAD', '--', 'backlog');
    if (diff.status === 1) problems.push(`limit outcome: backlog/ changed since the run's baseline ${recorded.slice(0, 12)}`);
    else if (!diff.ok) problems.push(`limit outcome: cannot compare backlog/ with the run's baseline ${recorded.slice(0, 12)}: ${diff.stderr.trim()}`);
  }
  const status = git(wt, 'status', '--porcelain');
  if (!status.ok) problems.push(`limit outcome: cannot list uncommitted files in the run's worktree: ${status.stderr.trim()}`);
  else if (status.stdout.trim()) {
    const lines = status.stdout.trim().split(/\r?\n/);
    problems.push(`limit outcome: the run's worktree has uncommitted files: ${lines.slice(0, 5).join(', ')}${lines.length > 5 ? ` and ${lines.length - 5} more` : ''}`);
  }
  return problems;
}

// What Archon says each failed node died of, on one line of at most 1,000 characters (300 before DH-2897), so the runs
// report can tell a provider failure from the others. A failed node with no error text is left out.
export function nodeErrorsOf(nodes) {
  return nodeDiagnostics(nodes ?? [], stepRecords(nodes ?? [])).nodeErrors;
}

function nodeDiagnostics(nodes, steps, profile) {
  const nodeErrors = Object.fromEntries(nodes.filter((n) => n.state === 'failed' && typeof n.error === 'string' && n.error.trim())
    .map((n) => [n.nodeId, n.error]));
  const outputs = Object.fromEntries(nodes.map((n) => [n.nodeId, n.outputPreview ?? null]));
  const raw = { steps, nodeErrors, outputs, profile };
  const safe = codexRefresh(raw)?.source ?? raw;
  for (const [id, error] of Object.entries(safe.nodeErrors)) safe.nodeErrors[id] = error.replace(/\s+/g, ' ').trim().slice(0, 1000);
  return safe;
}

// What a failed groom run's problem list means: a clean limit outcome applies the final proposal, every other recorded
// problem is named and blocks it. null when the run did not stop at its limit.
export function limitVerdict(problems, outcome, integrity = []) {
  if (!outcome) return null;
  if (problems.length === 1 && problems[0] === 'gate final-gate is failed' && !integrity.length && !outcome.problems.length) return { limit: outcome.limit };
  return { problems: [...integrity, ...outcome.problems] };
}

// Every record of a groomed task's identity must agree before its proposal is applied. Returns the refusal, or null.
export function groomIdentity(record, artifacts, id) {
  const target = String(id ?? '').trim();
  const line = String(record.outputs?.load ?? '').match(/^([A-Za-z][A-Za-z0-9]*-\d+) version ([0-9a-f]{12}) at ledger ([0-9a-f]{12})\s*$/m);
  const task = jsonOrNull(path.join(artifacts, 'task.json'));
  const provenance = jsonOrNull(path.join(artifacts, 'provenance.json'));
  let proposal = null;
  try { proposal = parseTask(fs.readFileSync(path.join(artifacts, 'proposal.md'), 'utf8')); } catch { /* reported below */ }
  const absent = [
    ...(target ? [] : ['the message names no task']),
    ...(line ? [] : ['the load node printed no task line']),
    ...(task ? [] : ['task.json is missing or unreadable']),
    ...(provenance ? [] : ['provenance.json is missing or unreadable']),
    ...(proposal ? [] : ['proposal.md is missing or is not a task file']),
  ];
  if (absent.length) return `cannot apply the groomed proposal: ${absent.join('; ')}`;
  const first = (text) => String(text ?? '').trim().replace(/^Backlog task /, '').split(/\s+/)[0];
  const named = [['the load line', line[1]], ['provenance.json', first(provenance.task)], ['task.json', task.id], ['proposal.md', proposal.meta.id]];
  const wrong = named.filter(([, v]) => v !== target).map(([what, v]) => `${what} names ${v || 'none'}`);
  if (wrong.length) return `cannot apply the groomed proposal for ${target}: ${wrong.join(', ')}`;
  if (typeof task.version !== 'string' || !task.version.startsWith(line[2])) return `cannot apply the groomed proposal for ${target}: task.json's version ${task.version} does not begin with the load line's ${line[2]}`;
  return null;
}

// One batch of receipts from a finished run's artifacts. Pure, so it can be tested without Archon.
// PO decisions are never taken from a run: Archon cannot tell who approved, and adjudication comes first.
// The run-message line by which hb admitted a groom of a claimed task, followed by the actor who passed --claimed.
const CLAIMED_LINE = 'Claimed groom:';
const batchTask = (workflow, message) => currentWorkflow(workflow) === 'hornbook-task'
  ? String(message ?? '').match(/^Backlog task (\S+)(?:\s|$)/)?.[1] ?? null
  : currentWorkflow(workflow) === 'hornbook-groom' ? leadingTaskId(message) : null;

// The owner questions of the settling round (rounds/<n>/questions.json, written by the gate) as Open Questions lines. The
// proposal's own bytes and hash stay as the round recorded them: the lines go only into the content the ledger saves, and
// Open Questions are not part of the task version. A line already there is not added again.
export const questionLine = ({ id, text }) => `- [ ] material: ${String(text).replace(/^\s*material:\s*/i, '').replace(/\s*\r?\n\s*/g, ' ').trim()} (${id})`;
export function withQuestions(content, questions) {
  const have = new Set(parseTask(content.replace(/\r\n/g, '\n')).sections.questions.split('\n').map((l) => l.trim()));
  const lines = [...new Set(questions.map(questionLine))].filter((l) => !have.has(l));
  if (!lines.length) return content;
  const end = '<!-- SECTION:HB_QUESTIONS:END -->';
  const at = content.indexOf(end);
  if (at >= 0) return `${content.slice(0, at)}${/\n$/.test(content.slice(0, at)) ? '' : '\n'}${lines.join('\n')}\n${content.slice(at)}`;
  const section = `## Open Questions\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n${lines.join('\n')}\n${end}\n\n`;
  const notes = content.indexOf('## Implementation Notes');
  return notes >= 0 ? `${content.slice(0, notes)}${section}${content.slice(notes)}` : `${content.replace(/\n*$/, '\n\n')}${section.trimEnd()}\n`;
}

// What a run receipt says of the build's start and, for one that did not pass, why it stopped: one fixed word, never a text
// from the run. Not named `cause`: an interrupted run's record and journal line keep Archon's own text under that name.
function stopFields(record) {
  const why = stopCause(record, record.verdict);
  const started = Date.parse(record.startedAt);
  return { ...(Number.isFinite(started) && { startedAt: new Date(started).toISOString() }), ...(why && { stopCause: why }),
    ...(isFastLaneStop(record, record.verdict) && { fastLaneStop: true }), ...(record.checksNotApplicable?.state === 'not-applicable' && { checksNotApplicable: true }) };
}

export function buildBatch(record, { actor, artifacts, status, head, tree, delivery, id = String(record.provenance.task ?? '').match(/^Backlog task (\S+)/)?.[1] ?? String(record.provenance.task ?? '').trim().split(/\s+/)[0] }) {
  const provenance = record.provenance;
  if (!id) return { id: null, batch: null };
  const batch = { message: `Record ${record.workflow} run ${record.run.slice(0, 8)} for ${id}`, receipts: [], snapshots: [] };
  const attempt = Number.isSafeInteger(record.attempt) && record.attempt > 0 ? record.attempt : 0;
  const base = { task: id, run: record.run, ...(attempt > 0 && { attempt }) };
  if (currentWorkflow(record.workflow) === 'hornbook-task') {
    batch.receipts.push({ ...base, type: 'run', node: 'run', actor: actorOf(actor, record.run), role: 'coordinator',
      release: provenance.release, checkout_baseline: record.baseline, head, tree, verdict: record.verdict,
      claimant: status.claim?.actor.id ?? null, implementers: ['implement', 'fix'].map((n) => `archon:${record.run}:${n}`).concat(Object.keys(record.nodes ?? {}).filter((n) => /^fix-r\d+$/.test(n)).map((n) => `archon:${record.run}:${n}`)),
      ...(attempt > 0 && record.continuation?.originalActor && { originalActor: record.continuation.originalActor }),
      ...(attempt > 0 && record.continuation?.mode && { recovery: record.continuation.mode }),
      ...(delivery ? { delivery } : {}), tokens: record.tokens,
      ...(readJson(path.join(artifacts, 'task-context.json'), null)?.interpretations?.length ? { interpretations: readJson(path.join(artifacts, 'task-context.json')).interpretations } : {}),
      ...(record.spend && { spend: { usd: record.spend.usd, tokens: record.spend.tokens } }), stopped: record.stopped ?? null, ...stopFields(record) });
    if (record.problems?.some((p) => p.startsWith('review mismatch:') || p.startsWith('review unconfirmed:'))) return { id, batch };
    const reviews = readDir(path.join(artifacts, 'reviews')).map((f) => readJson(path.join(artifacts, 'reviews', f)));
    // In attempt 1 or later the reviewer's attempt-less reference to its own earlier round means this attempt's round (DH-1630).
    const own = new Set(reviews.map((r) => `run:${record.run}:review-r${r.n}`));
    const mapped = (c) => {
      const [ref, ...finding] = typeof c?.receipt === 'string' ? c.receipt.split('#') : [];
      return attempt > 0 && own.has(ref) ? { ...c, receipt: [`run:${record.run}@${attempt}:${ref.slice(`run:${record.run}:`.length)}`, ...finding].join('#') } : c;
    };
    // DH-2864: what reaches the ledger of the reviewer's answers: each well-formed one, its place as one clean line.
    const answers = (list) => (Array.isArray(list) ? list : []).filter((c) => Number.isInteger(c?.criterion) && ['met', 'not met', 'cannot tell from here'].includes(c.answer))
      .map((c) => ({ criterion: c.criterion, answer: c.answer, place: oneLine(c.place) }));
    reviews.forEach((r, i) => {
      // Only a passing run proves both session independence and deferred checks for the repair.
      if (i > 0 && status.fastLane?.selected && r.verdict === 'approve' && record.verdict !== 'passed') return;
      const common = { ...base, node: `review-r${r.n}`, actor: nodeActor(record, `review-r${r.n}`), role: 'reviewer', head: r.head, tree: r.tree, verdict: r.verdict, findings: r.findings, ...(r.policy === 'defects-only-v1' && { policy: r.policy, advice: r.advice }), ...(r.criteria !== undefined && { criteria: answers(r.criteria) }), ...(r.coverage !== undefined && { coverage: Array.isArray(r.coverage) ? r.coverage.map(mapped) : r.coverage }) };
      // Keep new blockers, but a reviewer sharing a builder's session cannot resolve earlier ones.
      if (i > 0 && status.fastLane?.selected && record.problems?.some((p) => p.startsWith('session mismatch:')) && Array.isArray(common.coverage)) {
        common.coverage = common.coverage.filter((c) => c?.result !== 'resolved');
      }
      batch.receipts.push(i === 0 ? { ...common, type: 'review', base: status.batchBaseline } : { ...common, type: 'recheck', subject: 'code' });
    });
    return { id, batch };
  }
  if (currentWorkflow(record.workflow) !== 'hornbook-groom') return { id, batch: null };
  // Every validated round is evidence: its draft, then each reviewer's first Grill and subsequent rechecks.
  const nodes = Object.entries(record.nodes ?? {}).map(([nodeId, state]) => ({ nodeId, state, outputPreview: record.outputs?.[nodeId] }));
  const problems = roundProblems(nodes, artifacts, record.status);
  const bad = new Set(problems.map((p) => String(p.round)));
  const rounds = readDir(path.join(artifacts, 'rounds')).filter((n) => ROUND.test(n));
  const reviewed = new Set();
  for (const n of rounds.sort((a, b) => Number(a) - Number(b)).filter((r) => !bad.has(r))) {
    const dir = path.join(artifacts, 'rounds', n);
    const round = readJson(path.join(dir, 'round.json'));
    batch.snapshots.push(fs.readFileSync(path.join(dir, 'proposal.md'), 'utf8'));
    batch.receipts.push({ ...base, type: 'draft', node: `draft-r${n}`, actor: nodeActor(record, `draft-r${n}`), role: 'drafter', taskVersion: round.version });
    for (const reviewer of roundGrills(record.nodes?.[`grill-route-r${n}`] === 'completed' && record.outputs?.[`grill-route-r${n}`])) {
      const g = readJson(path.join(dir, `${reviewer}.json`), null);
      if (!g) continue;
      const common = { ...base, node: `${reviewer}-r${n}`, actor: nodeActor(record, `${reviewer}-r${n}`, record.nodes?.[`${reviewer}-fresh-r${n}`] === 'completed' ? `${reviewer}-fresh-r${n}` : undefined), role: 'reviewer', taskVersion: g.version, findings: g.findings, ...(g.observations !== undefined && { observations: g.observations }), ...(g.rechecked !== undefined && { rechecked: g.rechecked }), ...(g.sections !== undefined && { sections: g.sections }), round: Number(n) };
      batch.receipts.push(!reviewed.has(reviewer) ? { ...common, type: 'grill' } : { ...common, type: 'recheck', subject: 'task' });
      reviewed.add(reviewer);
    }
  }
  // Only a settled or exhausted run whose rounds all match replaces the task, and its identity must be confirmed first;
  // it must not have changed since the run loaded it. The run's own problem list blocks the proposal as well: a release
  // verification, surface, session, binding, spend or reused-check problem stops it with or without the round limit, and a
  // limit run's only expected problem is the failed final-gate.
  const exhausted = record.outcome === 'limit-reached';
  let questions = [];
  const recordProblems = record.problems ?? [];
  const applicationProblems = exhausted ? recordProblems.filter((p) => p !== 'gate final-gate is failed') : recordProblems;
  if ((record.status === 'completed' || exhausted) && rounds.length && !problems.length && !applicationProblems.length) {
    const refusal = groomIdentity(record, artifacts, id);
    if (refusal) return { id, batch: null, refusal };
    const task = readJson(path.join(artifacts, 'task.json'));
    const content = fs.readFileSync(path.join(artifacts, 'proposal.md'), 'utf8');
    const last = rounds.at(-1);
    const dir = path.join(artifacts, 'rounds', last);
    const synthesisFile = path.join(dir, 'synthesis.json');
    const synthesis = jsonOrNull(synthesisFile);
    const printed = String(record.outputs?.[`save-synthesis-r${last}`] ?? '').match(new RegExp(`^save-synthesis round ${last} sha256 ([0-9a-f]{32})$`, 'm'));
    const evidence = jsonOrNull(path.join(dir, 'questions.json'));
    const expected = Array.isArray(synthesis?.findings) ? synthesis.findings.filter((f) => f?.kind === 'question').map(({ id, text }) => ({ id, text })) : null;
    const legacy = !Object.hasOwn(record.nodes ?? {}, 'resume-route-r2') && !exists(path.join(dir, 'questions.json')) && expected?.length === 0 && GRILLS.every((g) => {
      const findings = jsonOrNull(path.join(dir, `${g}.json`))?.findings;
      return Array.isArray(findings) && findings.every((f) => f && typeof f === 'object' && (f.kind === undefined || f.kind === 'defect'));
    });
    if (!printed || !synthesis || !exists(synthesisFile) || hash32(synthesisFile) !== printed[1] || !Array.isArray(expected) || expected.some((q) => typeof q.id !== 'string' || !q.id.trim() || typeof q.text !== 'string' || !q.text.trim()) || (!legacy && (evidence?.round !== Number(last) || JSON.stringify(evidence.questions) !== JSON.stringify(expected)))) {
      return { id, batch: null, refusal: `round ${last}'s question evidence is missing, invalid or does not match its saved synthesis` };
    }
    questions = expected;
    batch.proposal = { task: id, expectVersion: task.version, content: withQuestions(content, questions), loaded: task.raw, run: record.run };
    if (exhausted) {
      // The final synthesis's findings join the receipts so every material one, SIZE included, is adjudicated at READY;
      // the earlier findings it repeats with their `ref` stay open on their own receipts, so they are not copied;
      // the one-line note keeps the task's own content and where the findings are.
      const last = rounds[rounds.length - 1];
      const synthesis = readJson(path.join(artifacts, 'rounds', last, 'synthesis.json'), null);
      if (synthesis && Array.isArray(synthesis.findings)) batch.receipts.push({ ...base, type: 'recheck', subject: 'task', node: `save-synthesis-r${last}`,
        actor: nodeActor(record, `save-synthesis-r${last}`), role: 'reviewer', taskVersion: synthesis.version, findings: synthesis.findings.filter((f) => !f?.ref), round: Number(last) });
      const version = taskVersion(parseTask(content));
      batch.note = { run: record.run, text: `${record.run}: the task is unsettled: the grooming reached its round limit of ${record.limit ?? last} rounds; final version ${version.slice(0, 12)}; findings and history: hb task history` };
    }
  }
  return { id, batch, questions };
}

// A run that ends without passing can leave edits uncommitted in its worktree, and the next run starts from a fresh one
// (DH-656). They are committed on the run branch as a checkpoint whose subject starts with CHECKPOINT, so the task branch
// carries them to the next run and nobody reads them as finished work: the commits gate does not count a checkpoint as
// the task's own work. Only a managed run's own worktree is touched, on its hb/hornbook-task-<n> branch; backlog/ and the
// harness's folders are left out, because a run may not change them, and a run that changed a harness surface is not
// committed at all. A checkpoint is delivered to origin, so it holds only what the task's claim covers: every change
// (added, changed, deleted, or either side of a move) inside the task's declared paths and outside backlog/, the state folder
// and .archon/. Every other change stays uncommitted in the worktree, unstaged when the run had staged it. The commit
// message names the first twenty of them and counts the rest, because Git gets it as one argument, whose size is limited;
// it is pushed with the branch and so never names the worktree's folder, a path in someone's home. Returns null when
// nothing is uncommitted, { commit, files } after a checkpoint (with path and left when changes stayed behind), or
// { path, files, reason } when no commit was made: the work is still in that folder.
export const CHECKPOINT = 'hb checkpoint:';

// Whether a claim's paths entry, as written, names a file (a relative path with `/`): the root `.` covers everything, a
// folder covers what is under it, a plain path equals itself, and an entry with `*` is a pattern on the whole path whose
// `*` never crosses a `/`. Unlike the overlap check, nothing widens to the folder holding a pattern.
export function declares(entry, file) {
  const raw = String(entry).replace(/\\/g, '/');
  if (/^\.\/?$/.test(raw)) return true;
  const e = raw.replace(/^\.\//, '');
  if (!e) return false;
  if (e.includes('*')) return new RegExp(`^${e.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`).test(file);
  const dir = e.replace(/\/+$/, '');
  return file === dir || file.startsWith(`${dir}/`);
}
export function checkpointWork(wt, runId, branch, { problems = [], paths = [] } = {}) {
  if (!wt || !exists(wt) || !managedBuildBranch(branch) || git(wt, 'branch', '--show-current').stdout.trim() !== branch) return null;
  const KEPT_OUT = ['backlog', ...STATE_DIRS, '.archon'];
  const inside = (file) => !KEPT_OUT.some((d) => file.startsWith(`${d}/`)) && paths.some((entry) => declares(entry, file));
  // -z: names come whole and unquoted. --no-renames: a move is its deletion and its addition, each judged by its own path.
  const names = (res) => res.stdout.split('\0').filter(Boolean);
  const literal = (list) => list.map((f) => `:(literal)${f}`);
  const status = git(wt, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all');
  const rows = status.ok ? names(status) : [];
  const changed = rows.map((l) => l.slice(3));
  if (!changed.length) return null;
  const files = changed.filter(inside);
  const other = changed.filter((f) => !inside(f));
  // A change already staged with nothing more in the worktree (a staged deletion matches no path) needs no add.
  const toAdd = rows.filter((l) => l[1] !== ' ' && inside(l.slice(3))).map((l) => l.slice(3));
  const left = (reason) => ({ path: wt, files: changed.slice(0, 20), reason: `uncommitted work was not committed: ${reason}` });
  if (!files.length) return left('only changes outside the task\'s paths are there');
  if (problems.some((p) => p.startsWith('surface changed in run'))) return left('the run changed a harness surface');
  const failed = (step, res) => { git(wt, 'reset', '-q'); return left((res.stderr.trim() || `${step} exited ${res.status}`).slice(-300)); };
  const added = toAdd.length ? git(wt, 'add', '-A', '--', ...literal(toAdd)) : status;
  if (!added.ok) return failed('git add', added);
  // Whatever else is staged, by the run or by the move of a file, stays out; when it cannot be unstaged nothing is committed.
  const staged = git(wt, 'diff', '--cached', '--name-only', '-z', '--no-renames');
  if (!staged.ok) return failed('git diff --cached', staged);
  const out = names(staged).filter((f) => !inside(f));
  const unstaged = out.length ? git(wt, 'reset', '-q', '--', ...literal(out)) : staged;
  if (!unstaged.ok) return failed('git reset', unstaged);
  if (git(wt, 'diff', '--cached', '--quiet').ok) return other.length ? left('only changes outside the task\'s paths are there') : null;
  const leftNote = other.length ? `\n\nLeft out of this commit and still uncommitted only in the run's worktree, on branch ${branch} (outside the task's paths, or in backlog/, ${STATE_DIRS.join('/, ')}/ or .archon/):\n${other.slice(0, 20).map((f) => `- ${f}`).join('\n')}${other.length > 20 ? `\nand ${other.length - 20} more` : ''}\n\nOn the computer where the run ran, \`git worktree list\` shows that worktree's folder.` : '';
  const committed = git(wt, 'commit', '-q', '-m', `${CHECKPOINT} uncommitted work of run ${runId}\n\nThe run ended without passing and left these edits uncommitted. They are unfinished and unreviewed; the next run continues from them.${leftNote}`);
  if (!committed.ok) return failed('git commit', committed);
  return { commit: git(wt, 'rev-parse', 'HEAD').stdout.trim(), files: files.slice(0, 20), ...(other.length && { path: wt, left: other.slice(0, 20) }) };
}

// DH-1862: a VERIFY task is built again while the newest finished passed hornbook-conflict run of it left
// conflict-build.json (its delivered merge still fails a check) and no hornbook-task run of it has passed since. A run's
// task is the one its launch line names.
export function repairBuildOwed(project, task) {
  const rows = journalLines(project);
  const taskOf = new Map();
  for (const r of rows) if (typeof r.run === 'string' && (r.deliveryLaunch?.task ?? r.task)) taskOf.set(r.run, r.deliveryLaunch?.task ?? r.task);
  const passed = (r, workflow) => r.verdict === 'passed' && currentWorkflow(r.workflow) === workflow && taskOf.get(r.run) === task;
  const finished = (r) => { try { return !readJson(path.join(r.artifacts, 'run-record.json'), null)?.unfinished; } catch { return false; } };
  const at = rows.findLastIndex((r) => passed(r, CONFLICT) && typeof r.artifacts === 'string' && finished(r));
  return at >= 0 && exists(path.join(rows[at].artifacts, 'conflict-build.json'))
    && !rows.slice(at + 1).some((r) => passed(r, 'hornbook-task'));
}

// A passed hornbook-conflict run hands its merge to hb/task/<id> as a build's delivery does: fast-forward only, on the run's
// route, while the task is claimed, and only with the host launch proof `hb run` recorded for this task and run branch on
// that route. It records no receipt; a failed run delivers nothing and its conflict-handoff.json says why (DH-1360). A
// delivered run that left conflict-build.json carries `build`: the failed check and the build command (DH-1789).
const CONFLICT_BRANCH = /^hb\/hornbook-conflict-\d+$/;
export function conflictDelivery(project, record, trustedId) {
  if (!trustedId) return { skipped: `${CONFLICT} run names no task; nothing delivered` };
  if (record.verdict !== 'passed') return { task: trustedId, skipped: `${CONFLICT} did not pass; nothing delivered${record.artifacts ? ` (see ${path.join(record.artifacts, 'conflict-handoff.json')})` : ''}` };
  const provenanceId = leadingTaskId(record.provenance?.task);
  const runBranch = record.provenance?.branch;
  const proof = deliveryLaunchOf(project, record.run, CONFLICT);
  const route = runRoute(project);
  let cause = !record.provenance ? 'run has no provenance' : !runBranch ? 'provenance names no run branch' : !CONFLICT_BRANCH.test(runBranch) ? `run branch ${runBranch} is not a ${CONFLICT} run branch`
    : !proof || proof.task !== trustedId || proof.branch !== runBranch ? 'missing or mismatched host launch proof' : routeChange(route, proof);
  const resolved = cause ? null : git(project, 'rev-parse', '--verify', `refs/heads/${runBranch}^{commit}`);
  if (!cause && !resolved.ok) cause = 'run branch is missing';
  const head = cause ? null : resolved.stdout.trim();
  const status = cause ? {} : taskScript(project, ['status', trustedId, '--json']);
  const delivery = deliver(project, trustedId, provenanceId, status, head, runBranch, record.run, cause, route);
  // DH-1789: a delivered merge that still fails a check names the build that fixes it, which hb pump --land starts.
  let failed = null;
  // An unreadable file still names a build: the merge it describes was delivered.
  if (delivery.outcome !== 'refused' && record.artifacts) try { failed = readJson(path.join(record.artifacts, 'conflict-build.json'), null); } catch { failed = {}; }
  const build = failed && { check: failed.check?.name ?? null, next: `hb run hornbook-task --task ${trustedId} --as ${status.claim?.actor?.id ?? '<claimant>'}` };
  return { task: trustedId, delivery, ...(build && { build }) };
}

// trustedId is the task named by hb's own run message; only delivery depends on it.
function recordRun(project, record, actor, trustedId, message, recovery) {
  if (!actor) throw new Error('name the recording actor with --as');
  if (!['completed', 'failed', 'cancelled'].includes(record.status)) return { skipped: `run is ${record.status}; recorded nothing` };
  if (!record.artifacts || !record.provenance) {
    if (currentWorkflow(record.workflow) === 'hornbook-task' && (trustedId || record.verdict === 'passed')) return { task: trustedId, delivery: deliver(project, trustedId, trustedId, {}, null, null, record.run, 'run has no artifacts or provenance') };
    return { skipped: 'run has no artifacts' };
  }
  if (currentWorkflow(record.workflow) === CONFLICT) return conflictDelivery(project, record, trustedId);
  const namedId = batchTask(record.workflow, message);
  if (!namedId) {
    if (currentWorkflow(record.workflow) === 'hornbook-task' && record.verdict === 'passed') return { delivery: deliver(project, null, null, {}, null, record.provenance.branch, record.run) };
    return { skipped: `${record.workflow} records no backlog receipts` };
  }
  const id = namedId;
  const status = taskScript(project, ['status', id, '--json']);
  const route = runRoute(project);
  const provenanceId = String(record.provenance.task ?? '').match(/^Backlog task (\S+)/)?.[1] ?? String(record.provenance.task ?? '').trim().split(/\s+/)[0];
  const wt = record.workingPath;
  const reviews = readDir(path.join(record.artifacts, 'reviews'));
  let head = wt && exists(wt) ? git(wt, 'rev-parse', 'HEAD').stdout.trim() : null;
  let tree = head ? git(wt, 'rev-parse', `${head}^{tree}`).stdout.trim() : null;
  if (!head && reviews.length) ({ head, tree } = readReview(path.join(record.artifacts, 'reviews', reviews.at(-1))) ?? {});
  let delivery, checkpoint, earlierText;
  if (currentWorkflow(record.workflow) === 'hornbook-task' && (trustedId || record.verdict === 'passed')) {
    const runBranch = record.provenance.branch;
    let proof = null;
    for (const line of (exists(RUNS(project)) ? fs.readFileSync(RUNS(project), 'utf8').split('\n') : [])) {
      try { const row = JSON.parse(line); if (row.run === record.run && row.workflow === record.workflow && row.deliveryLaunch) proof = row.deliveryLaunch; } catch { /* partial journal line */ }
    }
    if (!proof && recoverSourceIntent(project, record, actor, message, status, recovery ? (limit) => recovery.read(['workflow', 'runs', '--limit', String(limit)]) : undefined, recovery?.verify)) {
      proof = deliveryLines(project, trustedId).find((r) => r.run === record.run)?.deliveryLaunch ?? null;
    }
    // A launch bound to another route than the one this project resolves now is neither delivered nor recorded. A run
    // with no launch proof (unmanaged) keeps its existing refusal of delivery.
    const changed = proof && routeChange(route, proof);
    if (changed) return { task: id, refused: `${changed}; nothing was delivered or recorded. Restore the workflow remote the run was launched on, then check it again: hb run --check ${record.run} --as <actor>` };
    // A build that started before its task was corrected and claimed again judged the earlier text (DH-2660). A version
    // that differs in paths or roles alone is still the same text.
    if (proof?.version && proof.claimReceipt && status.claim && proof.version !== status.version && proof.claimReceipt !== status.claim.receipt
      && !(taskScript(project, ['show', id, '--json']).continuesFrom ?? []).some((v) => proof.version.startsWith(v))) earlierText = proof.version;
    // Before the run head is read, so the delivered head holds the checkpoint.
    recovery?.verify();
    if (trustedId && record.verdict !== 'passed') checkpoint = checkpointWork(wt, record.run, runBranch, { problems: record.problems, paths: status.claim?.paths ?? [] });
    let cause = !runBranch ? 'provenance names no run branch' : !proof || proof.task !== trustedId || proof.branch !== runBranch || !managedBuildBranch(runBranch, record.workflow) ? 'missing or mismatched host launch proof' : null;
    const resolved = cause ? null : git(project, 'rev-parse', '--verify', `refs/heads/${runBranch}^{commit}`);
    if (!cause && !resolved.ok) cause = 'run branch is missing';
    head = cause ? null : resolved.stdout.trim();
    tree = head ? git(project, 'rev-parse', `${head}^{tree}`).stdout.trim() : null;
    recovery?.verify();
    delivery = deliver(project, trustedId, provenanceId, status, head, runBranch, record.run, cause, route);
    if (delivery.outcome === 'refused') { head = null; tree = null; }
  }
  const { batch, refusal, questions = [] } = buildBatch(record, { actor, artifacts: record.artifacts, status, head, tree, delivery, id });
  if (refusal) return { task: id, refused: refusal, ...(checkpoint && { checkpoint }) };
  if (!batch) return { skipped: `${record.workflow} records no backlog receipts` };
  // Who hb admitted to groom a claimed task, from the run's own message; the task script checks it against the claim.
  const claimedBy = String(message ?? '').match(new RegExp(`^${CLAIMED_LINE} (\\S+)$`, 'm'))?.[1];
  if (batch.proposal && claimedBy) batch.proposal.claimedBy = claimedBy;
  const deferred = [];
  if (delivery) batch.receipts = batch.receipts.filter((receipt) => {
    if (receipt.type === 'run') return true;
    if (earlierText) {
      deferred.push(`review ${receipt.node} judged an earlier text of ${id} (version ${earlierText.slice(0, 12)}, now ${status.version.slice(0, 12)}), which was corrected and claimed again, so it does not count`);
      return false;
    }
    if (delivery.outcome !== 'refused' && receipt.head && ancestor(project, receipt.head, delivery.to) === true) return true;
    deferred.push(`review ${receipt.node} head ${receipt.head ?? '(missing)'} is not contained in the delivered task branch`);
    return false;
  });
  // A later observer reads an existing run receipt instead of submitting it under a different actor.
  // Delivery and usage are fresh observations; preserve the first receipt when immutable run evidence agrees.
  const runReceipt = batch.receipts.find((r) => r.type === 'run' && r.node === 'run');
  if (runReceipt) {
    const history = taskScript(project, ['history', '--task', id, '--json']);
    let prior;
    for (const entry of history.history.filter((r) => r.type === 'run').reverse()) {
      const stored = git(project, 'show', `${history.ledger}:${entry.receipt}`);
      if (!stored.ok) throw new Error(`cannot read recorded run receipt ${entry.receipt}`);
      const candidate = JSON.parse(stored.stdout);
      // A receipt without an attempt is attempt zero, the legacy identity.
      if (candidate.run === runReceipt.run && (candidate.attempt ?? 0) === (runReceipt.attempt ?? 0) && candidate.node === runReceipt.node) { prior = candidate; break; }
    }
    if (prior) {
      const retry = ['pushed', 'unchanged'].includes(runReceipt.delivery?.outcome)
        && (prior.delivery?.outcome === 'refused' || (!prior.delivery && prior.verdict !== 'passed'));
      const fields = ['release', 'checkout_baseline', 'head', 'tree', 'verdict', 'claimant', 'implementers', 'stopped', 'originalActor', 'recovery'];
      const same = fields.every((k) => prior[k] === undefined || runReceipt[k] === undefined
        || canonical(prior[k]) === canonical(runReceipt[k]));
      if (same && !retry) batch.receipts = batch.receipts.filter((r) => r !== runReceipt);
      // The start and the reason written first stay (DH-2863): a later look can find the worktree gone, and the ledger
      // refuses a receipt that differs from the earlier one.
      if (prior.startedAt) runReceipt.startedAt = prior.startedAt;
      if (prior.stopCause && runReceipt.verdict !== 'passed') {
        runReceipt.stopCause = prior.stopCause;
        if (prior.fastLaneStop) runReceipt.fastLaneStop = true; else delete runReceipt.fastLaneStop;
      }
    }
  }
  const file = path.join(record.artifacts, 'receipts-batch.json');
  recovery?.verify();
  writeJsonAtomic(file, batch);
  recovery?.verify();
  // A refusal writes nothing; it is reported with the run's own verdict and cause instead of disappearing in an error.
  let written;
  try { written = taskScript(project, ['record-batch', '--file', file, '--as', actor, '--json']); }
  catch (e) { return { task: id, refused: e.message, delivery, ...(checkpoint && { checkpoint }) }; }
  return { task: id, receipts: batch.receipts.length, proposalApplied: !!batch.proposal, ...(written.droppedCoverage?.length && { droppedCoverage: written.droppedCoverage }), ...(questions.length && { questions: questions.map(questionLine) }), status: taskScript(project, ['status', id, '--json']).stage, delivery, deferred, unchanged: !!written.unchanged, ...(checkpoint && { checkpoint }), ...(written.groomedWhileClaimed && { groomedWhileClaimed: written.groomedWhileClaimed }) };
}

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
const pauseMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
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

// DH-1503, DH-1791: the stderr line `hb run --check` prints under HB_CHECK_TIMING=1, from the milliseconds of its phases
// and of the parts of recording (verify, receipt, filing) and of the cost record (task sizes); a phase the check did not
// reach is 0. Without the variable there is no line.
export const checkTimingLine = ({ record = 0, verify = 0, receipt = 0, filing = 0, costRecord = 0, taskSizes = 0, retire = 0 }, env = process.env) => {
  if (env.HB_CHECK_TIMING !== '1') return null;
  const ms = (n) => `${Math.round(n)} ms`;
  return `check timing: record ${ms(record)} (verify ${ms(verify)}, receipt ${ms(receipt)}, filing ${ms(filing)}), cost record ${ms(costRecord)} (task sizes ${ms(taskSizes)}), retire ${ms(retire)}`;
};

// Adds the milliseconds fn takes to timing[phase] when the caller keeps a timing object (DH-1791).
function lap(timing, phase, fn) {
  if (!timing) return fn();
  const start = performance.now();
  try { return fn(); } finally { timing[phase] = (timing[phase] ?? 0) + performance.now() - start; }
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
