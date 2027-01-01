import { piCatalog } from './pi-catalog.mjs';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { archonBinFor, archonEnv, archonProjects } from './archon.mjs';
import { todaySpend } from './run-costs.mjs';
import { protectedAdmission } from './run-prepare.mjs';
import { claudeConfigFiles, claudeProgram } from './node-env.mjs';
import { engineHome, providerReceipts } from './archon-home.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { originRoute, remoteRoles, splitRoutingRefusal } from '../components/backlog/lib/remotes.mjs';
import { boundaryLine } from './step-boundary.mjs';
import { memoryTmpDecision, memoryTmpFacts, memoryTmpLine } from './run-memory-tmp.mjs';
import { taskReads } from './task-reads.mjs';
import { lfsEnv } from './integrate.mjs';
import { checkSetupLine, lastCheckSetup, lfsTotal, size } from './lfs-setup.mjs';
import { longPathsState } from './git-longpaths.mjs';
import { runsInProgress } from './activation.mjs';
import { HB_VAR, claudeConfig, claudeEnv, claudeLoginCommand, hasClaudeStep, namedFolder, removedNote, shellFolder } from './claude-config.mjs';
import { missingPointer, pointerAdvice } from './brief.mjs';
import { partsOf, thisHb, versionsOf } from './changes.mjs';
import { checkoutMerge, integrationBranch, pendingIntegrationRelease } from './session.mjs';
import { comparisonLine, localGit, releaseComparison, releaseTarget, routeOf } from './release-target.mjs';
import { missingBeforeApply } from './before-apply.mjs';
import { activationStep, setupStep } from './setup-saved.mjs';
import { releaseDamage } from './release-damage.mjs';
import { askedBy, askedEnv } from './sign-in.mjs';
import { appWorktrees } from './app-worktrees.mjs';
import { commitEmailSettings, emailAllowed } from './landing-privacy.mjs';
import { keyWarning, warningLines } from './doctor-warnings.mjs';
import { trackedReleasesWarning, untrackedActiveWarning } from './doctor-tracked-releases.mjs';

// What is shared and what the project pins, said where the versions are shown.
export const SPLIT = 'hb itself is one program, shared on the machine or kept per project. The active release pins the parts below, including the task script that runs every hb task command. Runs, deliveries and lanes use the verified retained host of their release. hb lane land can finish a checked lane through the verified active-release host after the usual orientation and landing checks.';
import { harnessEntries, personalFiles, staleSafeDirectories } from './archon-gitconfig.mjs';
import { cleanupCommand, staleProjects } from './archon-gitconfig-cleanup.mjs';
import { POLICY_PARTS_FILE, buildRelease, builderIdentity, builderRoot, startupRulesLine } from './build.mjs';
import { compareVersions } from './identity.mjs';
import { pumpPathWarning } from './pump-path.mjs';
import { pumpPriorityWarning } from './pump-priority.mjs';
import { readPumpStatus } from './pump-status.mjs';
import { CLI_TIMEOUT_MS, cliIdentity, cliInvocation, cliTarget, hbOrigin, originLine } from './cli-origin.mjs';

// Doctor's callers keep importing these from here; the origin reader lives in cli-origin.mjs so activation can share it.
export { CLI_TIMEOUT_MS, cliIdentity, cliInvocation, cliTarget, hbOrigin, originLine };
import { doctorCoverage, guidanceText, recordedCoverage } from './doctor-coverage.mjs';
import { readRuns, rtkExercised, workflowEvidence } from './evidence.mjs';
import { launcher } from '../components/backlog/lib/jev.mjs';
import { gitObjectSigns } from '../components/backlog/lib/git-objects.mjs';
import { NO_CHECK } from '../components/backlog/lib/no-checks.mjs';
import { spendLine } from './limits.mjs';
import { recordLines, runRecords } from './run-records.mjs';
import { loadManifest } from './manifest.mjs';
import { quotaLine, quotaRecovery, quotaWarnings, readQuota } from './quota.mjs';
import { codexSignedIn, profileLines, profileStatus } from './profile-status.mjs';
import { probeReminder, probeStatus } from './probe.mjs';
import { PROVIDER_CLI } from './provider-cli.mjs';
import { supportsSelection } from './provider-profiles.mjs';
import { MODELS_FILE, deepseekRelease, modelSets, onDeepseek, providerTable, readModelSet, readModels } from './models.mjs';
import { GUIDE_PAGE, RTK_SKIP, isConfigBlockSkip, lineEndingCopies, liveSkips, missingFromTree, missingText, neverActivated, readActive, readLedger, readLocal, readPending, readRelease, releasePath, shellArg, trackedCodexHook, verify } from './project.mjs';
import { ownCheckout, sourceAgrees, sourceCheckout } from './source-release.mjs';
import { codexPolicyText, contextLines, ruleContexts } from './rule-contexts.mjs';
import { builderTools, hostPlatform, pinnedRtk, platformRefusal, providerGap, supportedPlatforms, toolInstalled, toolPath } from './tools.mjs';
import { exists, git, hashFile, quotePs, readJson, run, storeDir, treeHash, userHome } from './util.mjs';
import { gitVersion } from './git-version.mjs';
import { localRemoteLine, localRemoteStatus } from './local-remote-status.mjs';
import { originPushLine, originPushStatus } from './origin-push.mjs';
import { manifestName, manifestPath, showState, statePath, stateRel, workflowLayout, workflowFile, sharedWorkflowFile } from './names.mjs';

// A recorded caller as the warning line names it: the Git name and the e-mail-derived key, the one `unknown` caller.
const callerText = ({ name, key }) => (name === null && key === null ? 'unknown' : `${name ?? '-'}/${key ?? '-'}`);

const TIPS_DIFFER = 'backlog ledger tips differ';

// A write between two of the reads gives them different tips, which is no fault: the backlog is read once more (DH-3080).
function backlogReport(project, routed = routeOf(project)) {
  const first = readBacklog(project, routed);
  return first.reason === TIPS_DIFFER ? readBacklog(project, routed) : first;
}

function readBacklog(project, { route, error }) {
  const script = statePath(project, 'bin/task.mjs');
  if (!exists(script)) return { state: 'not installed' };
  if (error) return { state: 'unavailable', reason: error };
  // An older task script on a private route may read or write origin: it is not run (DH-1076).
  const unmarked = route.key && splitRoutingRefusal(statePath(project, 'bin/lib/remotes.mjs'), "the active release's task script");
  if (unmarked) return { state: 'unavailable', reason: unmarked.message };
  const calls = [['list', '--json', '--no-fetch'], ['who', '--json', '--no-fetch'], ['verify', '--ref', route.ref('hb/backlog'), '--json']];
  // One task-script process answers the three reads on one ledger load (DH-1369). On a private route pushState then reads the
  // refs this fetches, and a push from another clone or by URL moves none of them here, so no earlier fetch answers (DH-2722).
  const answers = taskReads(project, calls, { env: { ...process.env, HB_PROJECT: path.resolve(project), ...(route.key && { HB_FETCH_WINDOW: '0' }) } });
  const results = [];
  for (const [i, args] of calls.entries()) {
    const result = answers[i];
    const error = (result.stderr || result.error?.message || '').trim().split(/\r?\n/)[0];
    if (args[0] === 'list' && result.status !== 0 && /no ledger:/i.test(error)) return { state: 'no ledger' };
    if (result.error || (result.status !== 0 && args[0] !== 'verify')) return { state: 'unavailable', reason: error || `process failed: ${args[0]}` };
    let data;
    try { data = JSON.parse(result.stdout); } catch { return { state: 'unavailable', reason: error || `invalid JSON from ${args[0]}` }; }
    const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
    const valid = data && typeof data.ledger === 'string' && data.ledger.length > 0 && (args[0] === 'list'
      ? Array.isArray(data.tasks) && data.tasks.every((t) => t && typeof t.stage === 'string')
      : args[0] === 'who' ? Array.isArray(data.claims) && data.claims.every((c) => c && typeof c.task === 'string' && typeof c.actor?.id === 'string' && (c.expires === null || typeof c.expires === 'string') && typeof c.expired === 'boolean')
        : typeof data.ok === 'boolean' && strings(data.problems) && strings(data.warnings));
    if (!valid) return { state: 'unavailable', reason: `invalid output from ${args[0]}` };
    if (result.status !== 0 && args[0] === 'verify' && !data.problems.length) return { state: 'unavailable', reason: error || 'process failed: verify' };
    results.push(data);
  }
  const [list, who, verifyResult] = results;
  if (results.some((r) => r.ledger !== list.ledger)) return { state: 'unavailable', reason: TIPS_DIFFER };
  const counts = new Map();
  // Parents are not work: their stage follows their children. A row without `children` (an older script) is a leaf.
  const leaves = list.tasks.filter((t) => !t.children?.length);
  for (const task of leaves) counts.set(task.stage, (counts.get(task.stage) ?? 0) + 1);
  const stages = Object.fromEntries(counts);
  const claims = who.claims.map((c) => ({ task: c.task, actor: c.actor.id, expires: c.expires, expired: c.expired }));
  return { state: 'ok', ledger: list.ledger, stages, parents: list.tasks.length - leaves.length, claims, settings: { integration: list.settings?.integration ?? null, legacyIntegration: list.settings?.legacyIntegration ?? null, legacyRetiredHead: list.settings?.legacyRetiredHead ?? null }, mismatches: list.mismatches ?? [], verify: verifyResult };
}

// The caller supplies a fresh origin read; this diagnostic never fetches or changes a ref.
export function integrationWarnings({ integration, legacyIntegration, legacyRetiredHead } = {}, compared) {
  if (!legacyIntegration) return [];
  const warnings = [];
  if (!integration || integration === legacyIntegration) warnings.push(`integration transition unfinished: integration ${integration ?? '(unset)'}; legacyIntegration ${legacyIntegration}; choose a different integration branch`);
  if (!compared?.ok) return [...warnings, `integration comparison unavailable for ${integration ?? '(unset)'} and ${legacyIntegration}: cannot read origin`];
  const heads = new Map(compared.stdout.trim().split(/\r?\n/).map((line) => line.split(/\s+/)).filter(([head, ref]) => /^[a-f0-9]{40,64}$/.test(head) && ref).map(([head, ref]) => [ref, head]));
  const branches = [...new Set([integration, ...(!legacyRetiredHead ? [legacyIntegration] : [])].filter(Boolean))];
  for (const branch of branches) if (!heads.has(`refs/heads/${branch}`)) warnings.push(`integration comparison: origin has no ${branch}`);
  const target = heads.get(`refs/heads/${integration}`), legacy = heads.get(`refs/heads/${legacyIntegration}`);
  if (legacyRetiredHead) {
    if (legacy && legacy !== legacyRetiredHead) warnings.push(`legacy branch ${legacyIntegration} head ${legacy.slice(0, 12)} differs from recorded retired head ${legacyRetiredHead.slice(0, 12)}; the coordinator must investigate`);
  } else if (target && legacy && target !== legacy) warnings.push(`integration branches differ: ${integration} ${target.slice(0, 12)}; ${legacyIntegration} ${legacy.slice(0, 12)}; the temporary legacy drain needs the coordinator's attention`);
  return warnings;
}

// DH-2383: when hornbook.json at origin/<integration> (as last fetched; nothing is fetched) lists integration.commitEmails,
// one warning when the address commits here use (`email`, as git config reads it) is unset or unlisted. It names the
// folder and the setting, never the address.
export function commitIdentityWarning(project, integration, email) {
  if (!integration) return null;
  const { emails } = commitEmailSettings(project, `refs/remotes/origin/${integration}`);
  const address = String(email ?? '').trim().toLowerCase();
  if (!emails || (address && emailAllowed(emails, address))) return null;
  return `the commit address git uses in ${project} (user.email) is ${address ? 'not one' : 'unset, not one'} integration.commitEmails at origin/${integration} lists, so a landing stops on commits made here; set a listed address in this checkout's own git configuration with git config user.email`;
}

const claimRefresh = 'git fetch --prune origin "+refs/heads/hb/*:refs/remotes/origin/hb/*"';
const claimTail = `A failed fetch leaves the comparison unverified. Run preflight remains authoritative; follow its stale-branch recovery guidance or see the guide's "A task branch built on an older release".`;
// On a private route the task branches are cached from that remote, and hb task list refreshes them (DH-1076).
const claimGuidanceFor = (route) => (route.key
  ? `Comparison uses the refs last fetched from the private workflow route ${route.alias}. Before relying on it, run hb task list; it fetches and prunes every ${route.alias} branch, including deleted task branches. ${claimTail}`
  : `Comparison uses local origin-tracking refs. Before relying on it, run ${claimRefresh}; this updates and prunes cached hb refs, including deleted task branches, regardless of configured fetch refspecs. ${claimTail}`);

function claimReleases(project, backlog, active, route = originRoute) {
  const claimGuidance = claimGuidanceFor(route);
  if (backlog.state !== 'ok') return { state: 'unavailable', reason: 'backlog unavailable', guidance: claimGuidance, claims: [] };
  if (!active) return { state: 'unavailable', reason: 'active release unavailable', guidance: claimGuidance, claims: [] };
  const claims = backlog.claims.filter((c) => !c.expired).map(({ task, actor }) => {
    const branch = `hb/task/${task}`;
    const shown = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(task) && showState((spec) => git(project, 'show', spec), route.ref(branch), 'ledger.json');
    let release;
    try { release = shown?.ok && JSON.parse(shown.stdout).release; } catch { /* unreadable ledger */ }
    if (typeof release !== 'string' || !release) return { task, actor, branch, state: 'unavailable', reason: 'cached branch or release unreadable', activeRelease: active };
    return { task, actor, branch, state: release === active ? 'matching' : 'stale', branchRelease: release, activeRelease: active };
  });
  return { state: 'ok', guidance: claimGuidance, claims };
}

// A null environment skips that program. Doctor and setup ask both by default. With `project` the question is a launch's
// (askedBy and askedEnv in src/sign-in.mjs): the program the engine starts, with a step's environment, in the project's folder.
export function agentAuth(codexEnv = process.env, claudeEnv = codexEnv, project = null) {
  let loggedIn = false;
  // Only a program's own answer; the sign-in stop before a launch reads it (src/sign-in.mjs).
  const signedOut = [];
  if (claudeEnv) {
    const asked = project ? askedBy('claude', claudeEnv, project) : 'claude';
    const claude = run(asked ?? 'claude', ['auth', 'status'], { allowFail: true, env: project ? askedEnv(claudeEnv) : claudeEnv, ...(project && { cwd: project }) });
    try { loggedIn = JSON.parse(claude.stdout).loggedIn; if (loggedIn === false && asked) signedOut.push('claude'); } catch {}
  }
  const codex = codexEnv && run('codex', ['login', 'status'], { allowFail: true, env: codexEnv, ...(project && { cwd: project }) });
  const codexIn = codex ? codexSignedIn(codex) : null;
  if (codexIn === false) signedOut.push('codex');
  return { claude: loggedIn, codex: Boolean(codexIn), signedOut };
}

// The plugins Claude Code lists here, or null when the list is unknown: the command failed, ran past `timeout` or printed no list.
function claudePlugins(project, env = process.env, timeout) {
  const res = run('claude', ['plugin', 'list', '--json'], { allowFail: true, cwd: project, env, ...(timeout && { timeout }) });
  try { const list = JSON.parse(res.stdout); return res.ok && Array.isArray(list) ? list : null; } catch { return null; }
}

// true: the user's Codex config lists the project; false: no file, or the project is not listed; null: the file cannot be
// read for any reason but its absence, so trust is unknown. Never throws. It reads first: existsSync is false on any stat
// error (an unsearchable folder in the path), which would call an unreadable file "not trusted".
function codexTrusted(project, env = process.env) {
  const key = project.replaceAll('\\', '\\\\').toLowerCase();
  let text;
  try { text = fs.readFileSync(path.join(userHome(env), '.codex/config.toml'), 'utf8').toLowerCase(); } catch (e) { return ['ENOENT', 'ENOTDIR'].includes(e.code) ? false : null; }
  return text.includes(`[projects.'${project.toLowerCase()}']`) || text.includes(`[projects."${key}"]`);
}

// Reconcile the local receipt with the project file before reporting the hook.
export function codexHookStatus(project, entries, env = process.env, home = userHome(env), matched) {
  const commands = entries.filter((e) => e.kind === 'codex-hook' && typeof e.command === 'string').map((e) => e.command);
  let data;
  const invalidMcpNumber = Symbol('invalid MCP number');
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(path.join(project, '.codex/hooks.json')));
    data = JSON.parse(text, (_key, value, context) => {
      if (typeof value === 'number' && /^(?:0|[1-9]\d*)$/.test(context.source) && value >= 2 ** 63) {
        const n = BigInt(context.source);
        if (n >= 2n ** 63n && n < 2n ** 64n) return invalidMcpNumber;
      }
      return value;
    });
    const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\]:,]/g) ?? [];
    const stack = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === '{') stack.push(new Set());
      else if (token === '[') stack.push(null);
      else if (token === '}' || token === ']') stack.pop();
      else if (token.startsWith('"') && tokens[i + 1] === ':') {
        const key = JSON.parse(token);
        const keys = stack.at(-1);
        if (keys.has(key)) throw new Error('duplicate field');
        keys.add(key);
      }
    }
  }
  catch (e) { return e.code === 'ENOENT' ? 'no hook' : 'hook state unknown'; }
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const optional = (v, check) => v == null || check(v);
  const string = (v) => typeof v === 'string';
  const uint = (v) => Number.isSafeInteger(v) && v >= 0;
  const events = ['PreModelRequest', 'PostModelRequest', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PreCompact', 'PostCompact', 'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'SubagentStart', 'SubagentStop', 'Stop', 'Interrupt'];
  const validMcpValue = (v) => v !== null && v !== invalidMcpNumber && (typeof v !== 'object' || Object.values(v).every(validMcpValue));
  const validHandler = (h) => {
    if (!object(h) || !optional(h.timeout, uint) || !optional(h.statusMessage, string)) return false;
    if (h.type === 'command') return !(Object.hasOwn(h, 'commandWindows') && Object.hasOwn(h, 'command_windows')) && string(h.command) && optional(h.commandWindows, string) && optional(h.command_windows, string) && (h.async === undefined || typeof h.async === 'boolean') && optional(h.additionalContextLimit, uint);
    if (h.type === 'mcp_tool') return string(h.server) && string(h.tool) && (h.input === undefined || object(h.input) && validMcpValue(h.input));
    return h.type === 'prompt' || h.type === 'agent';
  };
  if (!object(data) || Object.keys(data).some((k) => !['description', 'hooks'].includes(k)) || !optional(data.description, string) || (data.hooks !== undefined && !object(data.hooks))) return 'hook state unknown';
  if (data.hooks === undefined) return 'no hook';
  if (Object.entries(data.hooks).some(([event, list]) => events.includes(event) && (!Array.isArray(list) || list.some((g) => !object(g) || !optional(g.matcher, string) || (g.hooks !== undefined && (!Array.isArray(g.hooks) || g.hooks.some((h) => !validHandler(h)))))))) return 'hook state unknown';
  const groups = data.hooks.PreToolUse;
  if (groups === undefined) return 'no hook';
  const effectiveCommand = (h) => process.platform === 'win32' ? (h.commandWindows ?? h.command_windows ?? h.command) : h.command;
  const matches = [];
  groups.forEach((g, i) => (g.hooks ?? []).forEach((h, j) => {
    if (g.matcher === 'Bash' && h.type === 'command' && effectiveCommand(h).trim() && commands.includes(effectiveCommand(h))) matches.push([h, i, j]);
  }));
  if (!matches.length) return 'no hook';
  if (matches.length === 1) matched?.(effectiveCommand(matches[0][0]));
  let config;
  try { config = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'))); }
  catch (e) { return e.code === 'ENOENT' ? 'project hook (needs /hooks trust)' : 'project hook (trust state unknown)'; }
  // Python's standard TOML parser validates the entire config before any approval is used.
  const args = ['-c', "import sys,json,tomllib; print(json.dumps(tomllib.loads(sys.stdin.read()), default=str))"];
  let parser = spawnSync(process.platform === 'win32' ? 'python' : 'python3', args, { input: config, encoding: 'utf8', windowsHide: true });
  if (parser.error && process.platform !== 'win32') parser = spawnSync('/usr/bin/python3', args, { input: config, encoding: 'utf8', windowsHide: true });
  let state;
  try {
    if (parser.status !== 0) throw new Error();
    const parsed = JSON.parse(parser.stdout);
    if (parsed.hooks !== undefined && (parsed.hooks === null || typeof parsed.hooks !== 'object' || Array.isArray(parsed.hooks))) throw new Error();
    state = parsed.hooks?.state === undefined ? {} : parsed.hooks.state;
    if (state === null || typeof state !== 'object' || Array.isArray(state)) throw new Error();
    if (Object.values(state).some((entry) => !object(entry) || (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') || (entry.trusted_hash !== undefined && typeof entry.trusted_hash !== 'string') || (entry.trusted_content_hash !== undefined && typeof entry.trusted_content_hash !== 'string'))) throw new Error();
  } catch { return 'project hook (trust state unknown)'; }
  // Codex 0.167.0 hashes the normalized handler and keys trust by file, event and positions.
  // https://github.com/openai/codex/blob/rust-v0.167.0/codex-rs/hooks/src/engine/discovery.rs
  const hookFile = path.resolve(project, '.codex/hooks.json');
  let unknown = false;
  for (const [handler, i, j] of matches) {
    const key = `${hookFile}:pre_tool_use:${i}:${j}`;
    const entry = state[key];
    if (entry === undefined) continue;
    const allowed = ['type', 'command', 'commandWindows', 'command_windows', 'timeout', 'async', 'statusMessage', 'additionalContextLimit'];
    if (Object.keys(handler).some((k) => !allowed.includes(k)) || (handler.timeout != null && (!Number.isSafeInteger(handler.timeout) || handler.timeout < 0)) || (handler.async !== undefined && typeof handler.async !== 'boolean') || (handler.statusMessage != null && typeof handler.statusMessage !== 'string') || (handler.additionalContextLimit != null && (!Number.isSafeInteger(handler.additionalContextLimit) || handler.additionalContextLimit < 0))) { unknown = true; continue; }
    const command = effectiveCommand(handler);
    if (typeof command !== 'string') { unknown = true; continue; }
    const normalized = { async: handler.async ?? false, command, timeout: Math.max(1, handler.timeout ?? 600), type: 'command' };
    if (handler.statusMessage != null) normalized.statusMessage = handler.statusMessage;
    if (handler.additionalContextLimit != null && handler.additionalContextLimit !== 2500) normalized.additionalContextLimit = handler.additionalContextLimit;
    const sortedHandler = Object.fromEntries(Object.entries(normalized).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    const identity = { event_name: 'pre_tool_use', hooks: [sortedHandler], matcher: 'Bash' };
    const hash = 'sha256:' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    if (entry.trusted_hash !== undefined && !/^sha256:[0-9a-f]{64}$/.test(entry.trusted_hash)) { unknown = true; continue; }
    if (entry.trusted_hash === hash) {
      matched?.(command);
      return 'project hook (trusted)';
    }
  }
  return unknown ? 'project hook (trust state unknown)' : 'project hook (needs /hooks trust)';
}

// Match only the installer command and an existing binary in this home’s versioned store.
function hookVersion(command, tool, env) {
  const file = /^"([^"]+)" hook codex$/.exec(command)?.[1];
  if (!file || !tool?.bin?.[hostPlatform()]) return null;
  const version = path.basename(path.dirname(file));
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const expected = toolPath('rtk', { ...tool, version }, env);
  try {
    return file === expected.replaceAll('\\', '/') && fs.lstatSync(expected).isFile() ? version : null;
  } catch { return null; }
}

// The RTK that the user's Claude hook runs: its executable (a bare rtk resolves on PATH) and its version.
export function claudeRtk(claudeDir, versionOf) {
  const file = path.join(claudeDir, 'settings.json');
  if (!exists(file)) return null;
  let settings;
  try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { unreadable: true }; }
  const hooks = [];
  const visit = (v) => {
    if (typeof v === 'string') { if (/\brtk(\.exe)?"?\s+hook claude/.test(v)) hooks.push(v); }
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  visit(settings);
  if (!hooks.length) return null;
  const exe = hooks[0].match(/^(.*?)\s*hook claude/)[1].trim().replace(/^"(.*)"$/, '$1') || 'rtk';
  return { exe, bare: !/[\\/]/.test(exe), version: versionOf(exe) };
}

export function rtkVersion(exe) {
  return run(exe, ['--version'], { allowFail: true, timeout: 10000 }).stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null;
}

// The row's text and warnings for the RTK the Claude hook runs, against the pinned version.
// `installable` is false on a platform with no download, where `hb tools` is not a way to the pinned RTK.
export function rtkHookReport(hook, pinned, installable = true) {
  if (!hook) return { active: 'claude: no hook', warnings: [] };
  if (hook.unreadable) return { active: 'claude: user settings unreadable', warnings: ['the user Claude settings are not valid JSON; the RTK the Claude hook runs is unknown'] };
  const where = hook.bare ? 'PATH' : hook.exe;
  if (!hook.version) return { active: `claude: user hook runs rtk of unknown version (${where})`, warnings: [`could not read the version of the RTK the Claude hook runs (${where}); harmless for hb, which works without it (RTK only shortens command output)${installable ? "; to use the pinned RTK, run hb tools and then the hook command doctor names (the person's step, since it changes their Claude settings)" : ''}`] };
  const warnings = hook.version === pinned ? [] : [`the Claude hook runs rtk ${hook.version} (${where}); the pinned version is ${pinned}`];
  return { active: `claude: user hook runs rtk ${hook.version} (${where})`, warnings };
}

// One line per Claude step, with counts only.
export function stepLine(s) {
  const head = `${s.node} (${s.provider ?? 'provider unknown'})`;
  if (s.boundary === 'not-measured') return `${head}: not measured: ${s.reason}.`;
  if (s.boundary === 'not-run') return `${head}: not run (${s.reason}).`;
  if (s.boundary === 'unknown') return `${head}: boundary unknown: ${s.reason}.`;
  const c = s.counts;
  const align = c.alignmentUnknown ? `; alignment unknown ${c.alignmentUnknown}` : '';
  const other = c.otherSkillCalls ? `, other skill calls ${c.otherSkillCalls}` : '';
  return `${head}: shell ${c.shell}, rewritten ${c.rewritten}, piped ${c.piped} (rewritten part ${c.rewrittenPart}, of which partly ${c.partly}; raw ${c.raw}${align}), unmatched hook ${c.unmatchedHook}, skills ${c.skills.length ? c.skills.join(', ') : 'none'}${other}.`;
}

// Read the same pinned tree as the workflows row, even if a concurrent fetch moves the ref.
export function workflowPluginWarnings(project, release, route, target = releaseTarget(project, route)) {
  const listed = release.archon?.workflowPlugins ?? [];
  if (!listed.length || !hasClaudeStep(release.archon)) return [];
  const { tip, name: shown } = target.fallback ?? target;
  if (!tip) return [];
  const read = localGit(project);
  return listed.flatMap((id) => {
    const { dir, name } = release.plugins.find((p) => p.id === id) ?? {};
    if (!dir) return [];
    const pluginId = name ? `${name}@skills-dir` : id;
    const tree = read('ls-tree', '-r', '--name-only', tip, '--', `.claude/skills/${dir}/`);
    if (!tree.ok) return [`cannot verify workflow plugin ${pluginId} on ${shown}; check the local Git objects`];
    if (tree.stdout.trim()) return [];
    const prefix = target.fallback ? 'Local fallback only (integration unknown): ' : '';
    const action = target.fallback ? `verify the integration branch before including .claude/skills/${dir} there`
      : `ask the coordinator to include .claude/skills/${dir} on ${shown}`;
    return [`${prefix}workflow plugin ${pluginId} is not on ${shown}: ${action}. Claude steps naming it fail with "Claude plugin not installed: ${pluginId}"`];
  });
}

export function pushState(project, id, route, comparison = releaseComparison(project, id, route)) {
  const { target } = comparison;
  const next = comparison.setup?.line ?? comparison.next;
  const { name, release, fallback, unavailable } = target;
  if (!name) {
    if (!target.remote) return `${unavailable}. ${next}`;
    const local = fallback ? `; local fallback ${fallback.name} has ${fallback.release ?? 'no readable ledger'}` : '';
    return unavailable + local;
  }
  if (!unavailable && comparison.committed && target.containsActivation && release === id) return `pushed to ${name}`;
  const evidence = release ? `has ${release}${unavailable ? ', ' + unavailable : ''}` : `has ${unavailable}`;
  const state = target.containsActivation === false ? 'not pushed'
    : target.containsActivation ? 'saved activation in history' : 'verify activation';
  return `${state}: ${name} ${evidence}. Next: ${next}`;
}

export function skillWarnings(project, ledger, claudeDir = path.join(userHome(), '.claude')) {
  const warnings = [];
  const root = path.join(project, '.claude/skills');
  const owned = new Set(Object.keys(ledger.files).map((file) => /^\.claude\/skills\/([^/]+)\//.exec(file)?.[1]).filter(Boolean));
  const repo = git(project, 'rev-parse', '--is-inside-work-tree');
  if (!repo.ok && !/not a git repository/i.test(repo.stderr)) throw new Error(`git rev-parse failed: ${repo.stderr}`);
  if (repo.ok && repo.stdout.trim() === 'true' && exists(root)) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || owned.has(entry.name)) continue;
      const tracked = git(project, 'ls-files', '--', `:(literal).claude/skills/${entry.name}/`);
      if (!tracked.ok) throw new Error(`git ls-files failed: ${tracked.stderr}`);
      if (!tracked.stdout.trim()) warnings.push(`untracked project skill ${entry.name} will be missing from git worktrees: a tracked .claude/skills directory stops Claude Code reading through to untracked skills in the main checkout`);
    }
  }
  for (const name of owned) {
    if (name.startsWith('hb-')) continue;
    const local = path.join(root, name);
    const personal = claudeDir && path.join(claudeDir, 'skills', name);
    if (personal && exists(local) && exists(personal) && treeHash(local) !== treeHash(personal)) warnings.push(`personal skill ${name} takes precedence over the pinned project copy and has different content`);
  }
  return warnings;
}

export function instructionWarnings(project) {
  const names = ['AGENTS.md', 'CLAUDE.md'];
  const present = names.filter((name) => exists(path.join(project, name)));
  const notCommitted = `project instruction file not committed: ${present.join(', ')} exist only in this checkout; workflow worktrees and other machines do not see them`;
  const repo = git(project, 'rev-parse', '--is-inside-work-tree');
  if (!repo.ok && !/not a git repository/i.test(repo.stderr)) throw new Error(`git rev-parse failed: ${repo.stderr}`);
  // A project without its own instruction files is valid (DH-2270); only files the checkout alone holds are named.
  if (!(repo.ok && repo.stdout.trim() === 'true') || !present.length) return [];
  const tracked = git(project, 'ls-files', '--', ...names.map((name) => `:(literal)${name}`));
  if (!tracked.ok) throw new Error(`git ls-files failed: ${tracked.stderr}`);
  const trackedNames = new Set(tracked.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  return present.some((name) => trackedNames.has(name)) ? [] : [notCommitted];
}

const LEFTOVER = ': remove it in the Archon Web UI; agents: find the probe or scratch run that registered it and give it its own ARCHON_HOME';

// A folder as doctor compares folders: resolved, and case-insensitively on Windows.
const folderKey = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

// One warning for each Archon project whose folder is gone or lies in one of the temporary roots. A root matches
// by path prefix ending at a separator, and case-insensitively on Windows. A project in `skip` gets no line here.
export function projectWarnings(projects, { roots, exists: present, skip = new Set() }) {
  const inside = (dir, root) => {
    const d = folderKey(dir);
    const r = folderKey(root);
    return d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  };
  return projects.flatMap((p) => {
    if (skip.has(p)) return [];
    const folder = p.default_cwd;
    if (typeof folder !== 'string' || !present(folder)) return [`Archon project ${p.name} at ${folder} has no folder${LEFTOVER}`];
    if (roots.some((root) => inside(folder, root))) return [`Archon project ${p.name} at ${folder} is in a temporary folder${LEFTOVER}`];
    return [];
  });
}

// A remote as Archon compares remotes (read in 0.17.2 and 0.19.0): no scheme, no user part, `host:path`
// read as `host/path`, no trailing slashes or `.git`, in lower case. Host aliases and insteadOf rewrites are not resolved.
export function remoteKey(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i;
  let s = url.trim();
  const scp = !scheme.test(s);
  s = s.replace(scheme, '').replace(/^[^@/]*@/, '');
  if (scp) s = s.replace(/^([^/:]+):/, '$1/');
  s = s.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  return s.toLowerCase() || null;
}

const movesById = version => ['0.20.2', '0.21.2'].includes(version);
// The operator command takes an ID. Older engines take a name in a chat command.
// shortcut: Windows PowerShell 5.1 strips the inner double quotes of a native argument, so a name or folder with spaces
// needs PowerShell 7.3 or later there.
export function relocationCommand({ bin, home, provider, version }, target, checkout, platform = process.platform) {
  if (movesById(version)) return platform === 'win32'
    ? `$env:ARCHON_HOME=${quotePs(home)}; & ${quotePs(bin)} project move --project ${quotePs(target)} --path ${quotePs(checkout)}`
    : `ARCHON_HOME=${shellArg(home)} ${shellArg(bin)} project move --project ${shellArg(target)} --path ${shellArg(checkout)}`;
  const update = `/update-project "${target}" "${checkout}"`;
  return platform === 'win32'
    ? `$env:ARCHON_HOME=${quotePs(home)}; $env:DEFAULT_AI_ASSISTANT=${quotePs(provider)}; & ${quotePs(bin)} chat ${quotePs(update)}`
    : `ARCHON_HOME=${shellArg(home)} DEFAULT_AI_ASSISTANT=${shellArg(provider)} ${shellArg(bin)} chat ${shellArg(update)}`;
}

const GUIDE_SECTION = 'see "A checkout that replaces a registered clone" in the guide';

function relocationHow(relocation, target, checkout, platform) {
  try { return `: ${relocationCommand(relocation(), target, checkout, platform)}`; }
  catch (e) { return ` (the relocation command could not be built: ${String(e?.message ?? e).split('\n')[0].trim()}; ${GUIDE_SECTION})`; }
}

function physicalFolder(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  try { return folderKey(fs.realpathSync.native(dir)); } catch { return null; }
}

// The list has paths from 0.20 on, without repository URLs. An alias still opens the checkout, so even an
// ambiguous match must stay out of the scratch-project cleanup advice.
function aliasWarnings(projects, [project, main], relocation, platform) {
  const checkout = path.resolve(project);
  const real = physicalFolder(checkout);
  const mainRoot = physicalFolder(main);
  const matches = projects.filter(p => {
    const folder = physicalFolder(p.default_cwd);
    return folder && (folder === real || folder === mainRoot);
  });
  const covered = new Set(matches);
  const exact = matches.some(p => [folderKey(checkout), real].includes(folderKey(p.default_cwd)));
  if (!matches.length || exact || real !== mainRoot) return { covered, lines: [] };
  const named = matches.map(p => `${p.name} (${p.id || 'ID unavailable'}) at ${p.default_cwd}`).join(', ');
  const [p] = matches;
  if (matches.length > 1 || typeof p.id !== 'string' || !p.id.trim())
    return { covered, lines: [`Archon project registrations for ${checkout} need an ID check before relocation: ${named}; ${GUIDE_SECTION}`] };
  const head = `Archon project ${named} still points to this checkout through an alias. To keep its ID and runs, move the registration to ${checkout}`;
  return { covered, lines: [head + relocationHow(relocation, p.id, checkout, platform)] };
}

// The registration that keeps Archon from running in this checkout: a project with the same remote as `origin` whose
// folder is elsewhere, while no project is registered at one of `checkouts` (this checkout and, for a linked worktree,
// its main checkout). One line with the relocation command for a single match, one line naming every folder and no
// command for several. `relocation()` gives the command's parts and is called only for a single match; its failure
// gives the line with the reason. `covered` holds the projects a line names, which get no leftover line.
export function relocationWarnings(projects, { checkouts, origin, exists: present, relocation, version, platform = process.platform }) {
  if (movesById(version)) return aliasWarnings(projects, checkouts, relocation, platform);
  const none = { lines: [], covered: new Set() };
  const key = remoteKey(origin);
  if (!key || !checkouts.length) return none;
  const here = new Set(checkouts.map(folderKey));
  if (projects.some((p) => typeof p.default_cwd === 'string' && here.has(folderKey(p.default_cwd)))) return none;
  const matches = projects.filter((p) => remoteKey(p.repository_url) === key);
  if (!matches.length) return none;
  const gone = (p) => typeof p.default_cwd !== 'string' || !present(p.default_cwd);
  const covered = new Set(matches);
  if (matches.length > 1) {
    const named = matches.map((p) => `${p.name} at ${p.default_cwd} (${gone(p) ? 'gone' : 'present'})`).join(', ');
    return { covered, lines: [`Archon projects ${named} are all registered for this checkout's remote, so Archon refuses runs here; choose the one to relocate here and keep the others' runs, ${GUIDE_SECTION}`] };
  }
  const [p] = matches;
  const checkout = path.resolve(checkouts[0]);
  const how = relocationHow(relocation, p.name, checkout, platform);
  const head = `Archon project ${p.name} for this checkout's remote is registered at ${p.default_cwd}, which ${gone(p) ? 'is gone' : 'still exists'}, so Archon refuses runs here`;
  const line = gone(p)
    ? `${head}; relocate it to this checkout, which keeps its id and runs${how}`
    : `${head}; relocate it only if this checkout replaces that clone${how}; otherwise give this checkout its own ARCHON_HOME, so the clone that stays keeps its registration and runs, or use a git worktree of that clone`;
  return { covered, lines: [line] };
}

// One warning per file that lists Archon worktree entries whose folder is gone, with their projects and the command for the
// platform's shell that backs the file up and removes just those (src/archon-gitconfig-cleanup.mjs). hb never runs it.
export function gitConfigWarnings(counts, platform = process.platform) {
  return counts.filter((c) => c.count > 0).map(({ origin, count, stale }) => `${count} stale Archon worktree entr${count === 1 ? 'y' : 'ies'} in ${origin} (${staleProjects(stale)}); hb never edits this file; to back it up and remove just those, run: ${cleanupCommand(origin, stale, platform)}`);
}

// hb asks for a merge's result with `git merge-tree --write-tree`, new in Git 2.38 (DH-2722). An unreadable version says nothing.
export function gitTooOldWarnings(version) {
  const [major, minor] = (version ?? '').split('.').map(Number);
  if (!version || major > 2 || (major === 2 && minor >= 38)) return [];
  return [`Git ${version} is too old for hb: with a Git older than Git 2.38, hb deliver cannot land a finished task, and its message speaks of a conflict that does not exist; install Git 2.38 or newer`];
}

// Only the releases below were observed repairing a copied backlog fixture worktree; this is evidence, not a minimum.
// Those fixtures are Hornbook's own tests, so only a checkout of its source hears of them (DH-2722).
export function gitSnapshotWarnings(version, project) {
  if (!sourceCheckout(project)) return [];
  if (!version) return ['the Git version could not be read (git --version); copied backlog fixture worktrees were observed to fail on Git 2.43 and pass on Git 2.56, and no other release was measured'];
  const [, major, minor] = version.match(/^(\d+)\.(\d+)/) ?? [];
  if (Number(major) !== 2 || Number(minor) !== 43) return [];
  return ['Git 2.43 was observed to leave a copied backlog fixture worktree pointing at the original after git worktree repair, so backlog test files that use fixture snapshots fail there; Git 2.56 was observed to pass. No other release was measured, so hb states no minimum Git version for this'];
}

// The release's own record, or null for one that is missing or damaged: hb doctor names the damage and reads on (DH-3080).
function releaseRecord(project, id) {
  try {
    const record = readJson(path.join(releasePath(project, id), 'release.json'));
    return record && typeof record === 'object' ? record : null;
  } catch { return null; }
}

// The release's Archon facts, or those of harness.json before a release: what claudeConfig reads to tell whether a Claude step runs.
function archonFacts(project) {
  try {
    const id = readActive(project).release;
    const release = id && releaseRecord(project, id);
    if (release) return release.archon;
    const manifest = loadManifest(project);
    const entries = (readModels(project, providerTable(manifest)) ?? (manifest.modelSet ? readModelSet(manifest.modelSet) : null))?.entries ?? [];
    return { provider: manifest.archon?.provider, ...(entries.length && { models: { all: Object.fromEntries(entries.map((e, i) => [i, e])) } }) };
  } catch { return null; }
}

// The installed workflow files as { name: text }, or null when none can be read: the steps' side of the rules by context.
function installedWorkflows(project) {
  const root = path.join(project, workflowLayout(project, 'installed').installed);
  try {
    const files = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => [d.name, path.join(root, d.name, `${d.name}.yaml`)]).filter(([, file]) => exists(file));
    return files.length ? Object.fromEntries(files.map(([name, file]) => [name, fs.readFileSync(file, 'utf8')])) : null;
  } catch { return null; }
}

// The checks the next steps ask for, bound to one project and environment. `home`, `versionOf` and `cliTimeout` are the
// user's home, the RTK version reader and the bound on the hb on PATH, injected by tests, as is `pluginTimeout`, the bound
// on the plugin list of one further account folder.
export function doctorProbe(project, env = process.env, { home = userHome(env), versionOf = rtkVersion, cliTimeout = CLI_TIMEOUT_MS, pluginTimeout = 15000, platform = hostPlatform() } = {}) {
  const once = (fn) => { let done = false; let value; return () => (done ? value : ((done = true), (value = fn()))); };
  const paths = new Map();
  // The Claude config folder a run of this project uses (src/claude-config.mjs), with the env its claude calls get. Nothing
  // reads the default folder when another applies. `dir` is the default folder's own path unless one is named.
  const claude = once(() => {
    try {
      const config = claudeConfig(archonFacts(project), env);
      const chosen = claudeEnv(config, env);
      return { config, named: namedFolder(config), env: chosen.env, removed: chosen.removed, dir: namedFolder(config) ?? path.join(home, '.claude') };
    } catch (e) { return { error: e.message }; }
  });
  const cli = once(() => cliIdentity(env, cliTimeout));
  return {
    platform,
    onPath: (cmd) => {
      if (!paths.has(cmd)) paths.set(cmd, run(process.platform === 'win32' ? 'where' : 'which', [cmd], { allowFail: true, env }).ok);
      return paths.get(cmd);
    },
    cli,
    // The origin read once for the whole report, so doctor and its next steps share the one PATH probe.
    origin: once(() => hbOrigin(project, undefined, { cli })),
    claude,
    auth: once(() => agentAuth(env, claude().error ? null : claude().env)),
    plugins: once(() => (claude().error ? null : claudePlugins(project, claude().env))),
    pluginsIn: (chosen) => claudePlugins(project, chosen, pluginTimeout),
    codexTrusted: once(() => codexTrusted(project, env)),
    claudeHook: once(() => (claude().error ? null : claudeRtk(claude().dir, versionOf))),
    local: once(() => readLocal(project)),
    toolInstalled: (name, tool) => toolInstalled(name, tool, env),
    providerGap: (release) => providerGap(project, release, env),
    jevLauncher: once(() => { const file = launcher(env); return file && exists(file) ? file : null; }),
    codexHookTracked: once(() => trackedCodexHook(project)),
  };
}

// The entry a project adds to its own tracked .codex/hooks.json. It names rtk on PATH: a tracked file is shared, so it
// must not hold this machine's tool path.
const CODEX_HOOK_ENTRY = '{"matcher":"Bash","hooks":[{"type":"command","command":"rtk hook codex"}]}';

const NOT_INSTALLED_NOTE = 'No provider CLI this release needs is installed. These still work: the backlog commands (hb task ...), hb build, hb install and hb activate, and the project\'s own checks. Every workflow run (hb run) fails. Do the provider and agent steps below to enable runs.';
const nextStep = (id, what, why, actor, step, check) => ({ id, what, why, actor, step, check });

const identityText = (version, revision) => `version ${version ?? 'unknown'} revision ${revision ?? 'unknown'}`;

// One warning for an hb on PATH that is not the running builder, and the person's step to replace it. Never run by an agent.
export function cliWarning(cli, running) {
  if (cli.timedOut) return `the hb on PATH (${cli.command}) did not answer in time, so its version is not known; to check it by hand, run hb --version`;
  return `the hb on PATH (${cli.command}) is ${identityText(cli.version, cli.revision)}; the running builder is ${identityText(running.version, running.revision)}`;
}

export function cliStep(running) {
  return nextStep('hb-cli', 'the hb on PATH is not the running builder', 'commands that use the hb on PATH run an older build, even when it reports the same version', 'person', `npm install -g "${builderRoot}"`, `hb --version shows hb ${running.version} revision ${running.revision ?? 'unknown'}`);
}

// Rules 1-5: the provider CLIs, their sign-ins, the DeepSeek key and the key of each mapped vendor ({ vendor, key } in `keys`).
// Every source, release or manifest, emits these.
function providerSteps({ providers, deepseek, keys = [], probe, env }) {
  const items = [];
  const has = (p) => providers.includes(p);
  if (has('claude') && !probe.onPath('claude')) items.push(nextStep('claude-cli', PROVIDER_CLI.claude.title, 'the project runs AI steps on Claude Code', 'person', PROVIDER_CLI.claude.install, 'claude --version'));
  // A Claude-only project needs no Codex: its agent sets the model set instead of asking the person to install it.
  const codexWhy = 'the project runs AI steps on Codex (hb init picks the model set from the tools signed in: a project that runs on Claude Code only gets "modelSet": "sonnet-only" in the manifest; to change the set later, edit "modelSet" there, then hb build --bump patch and hb apply)';
  if (has('codex') && !probe.onPath('codex')) items.push(nextStep('codex-cli', PROVIDER_CLI.codex.title, codexWhy, 'person', PROVIDER_CLI.codex.install, 'codex --version'));
  const folder = probe.claude?.() ?? {};
  if (has('claude') && !deepseek && probe.onPath('claude') && folder.error) items.push(nextStep('claude-login', 'the Claude config folder of a run is unusable', 'the project runs AI steps on Claude Code', 'person', folder.error, 'hb doctor --all no longer lists claude-login'));
  else if (has('claude') && !deepseek && probe.onPath('claude') && !probe.auth().claude) items.push(folder.named
    ? nextStep('claude-login', `Claude Code is not signed in in ${folder.named}`, 'the project runs AI steps on Claude Code', 'person', claudeLoginCommand(folder.named), `claude auth status, run with CLAUDE_CONFIG_DIR=${shellFolder(folder.named)}, reports "loggedIn": true`)
    : nextStep('claude-login', 'Claude Code is not signed in', 'the project runs AI steps on Claude Code', 'person', 'claude auth login', 'claude auth status reports "loggedIn": true'));
  if (has('codex') && probe.onPath('codex') && !probe.auth().codex) items.push(nextStep('codex-login', 'Codex is not signed in', codexWhy, 'person', 'codex login', 'codex login status reports logged in'));
  // A key is judged in the environment a run gets, which the Claude config folder may have stripped of it.
  const gets = folder.env ? folder : { env };
  for (const { vendor, key } of keys) {
    if (!(gets.env[key] ?? '').trim()) items.push(nextStep(`${vendor}-key`, `${key} is not set`, `the project maps AI steps to ${vendor}`, 'person', `set ${key} in the shell profile or the system environment, not in a file${removedNote(key, gets.removed)}`, `hb doctor --all reports no ${vendor}-key`));
  }
  if (deepseek && !(env.DEEPSEEK_API_KEY ?? '').trim()) items.push(nextStep('deepseek-key', 'DEEPSEEK_API_KEY is not set', 'every AI step is mapped to DeepSeek', 'person', 'set DEEPSEEK_API_KEY in the shell profile or the system environment, not in a file', 'hb doctor --all reports no deepseek-key'));
  return items;
}

// The { vendor, key } of each mapped vendor that has a key variable, once per vendor; a model is <vendor>/<model>.
const vendorKeys = (pairs) => [...new Map(pairs.filter(([, key]) => key).map(([model, key]) => [model.split('/')[0], { vendor: model.split('/')[0], key }])).values()];

function noteFor(providers, probe) {
  const required = providers.filter((p) => p === 'claude' || p === 'codex');
  return required.length && !required.some((p) => probe.onPath(p)) ? NOT_INSTALLED_NOTE : null;
}

function jevStep(jev, probe) {
  return jev && !probe.jevLauncher()
    ? nextStep('jev-launcher', 'the Jev launcher is not configured or its file is missing', 'Jev is on for this project; without a launcher every Jev decision falls back to the agent', 'person', 'set HB_JEV_LAUNCHER to the full path of the launcher file (jev.mjs), or install the shared launcher at %LOCALAPPDATA%\\Jev\\bin\\jev.mjs, the default where LOCALAPPDATA is set', 'the launcher file exists and hb doctor --all shows no jev-launcher')
    : null;
}

function platformStep(tools, probe) {
  const current = probe.platform ?? hostPlatform();
  const refusal = platformRefusal(tools, current);
  return refusal && nextStep('platform', `this platform (${current}) is not supported`, refusal, 'person', 'use a machine, VM or container of a supported platform (for example a linux/amd64 container), or ask for this platform to be pinned', 'hb doctor shows no platform warning');
}

// Doctor's two trust steps, used by its rows and printed by hb trust, so the texts cannot drift. The Claude step names the
// folder only when one is in force; hb trust prints that folder beside it.
export const claudeTrustStep = (named) => named ? `start claude in this folder with CLAUDE_CONFIG_DIR=${shellFolder(named)} and accept its workspace trust prompt` : "accept Claude Code's workspace trust prompt in this folder";
export const codexTrustStep = 'accept the Codex trust prompt and approve the hooks with /hooks';

const trusts = (list) => list.some((p) => p.id === 'hb-core@skills-dir');

// DH-2652: Claude Code asks its trust question once per account folder, so the plugins are listed once under each folder a
// selectable profile's Claude steps use, in the environment a run on it gets. Sets `trust` on each such route and returns one
// step per folder still open; the folder in force is not read again and keeps its own claude-trust step.
function profileTrustSteps(status, release, probe, env) {
  if (!status?.selectable || !release?.plugins?.length) return [];
  const folderOf = (e) => (e.CLAUDE_CONFIG_DIR ? path.resolve(e.CLAUDE_CONFIG_DIR) : null);
  const inForce = probe.claude?.().env;
  const withClaude = new Set(release.providerProfiles.profiles.filter((p) => hasClaudeStep(p)).map((p) => p.id));
  const folders = new Map();
  for (const { id, routes } of status.profiles.filter((p) => withClaude.has(p.id))) {
    for (const route of routes.filter((r) => r.provider === 'claude' && r.mode === 'config-dir')) {
      const chosen = claudeEnv({ dir: route.reference, source: HB_VAR }, env).env;
      const key = folderOf(chosen);
      if (!folders.has(key)) {
        const own = Boolean(inForce) && folderOf(inForce) === key;
        // Claude would create a missing folder, so it is not started there.
        const list = !probe.onPath('claude') || !exists(route.reference) ? null : own ? probe.plugins() : probe.pluginsIn?.(chosen);
        folders.set(key, { dir: route.reference, named: chosen.CLAUDE_CONFIG_DIR, own, trust: !list ? 'unknown' : trusts(list) ? 'trusted' : 'open', ids: [] });
      }
      const folder = folders.get(key);
      folder.ids.push(id);
      route.trust = folder.trust;
    }
  }
  return [...folders.values()].filter((f) => f.trust === 'open' && !f.own).map(({ dir, named, ids }) => nextStep(`claude-trust-${ids[0]}`,
    `Claude Code has not been trusted in this folder under ${dir} (profile ${ids.join(', ')})`, 'a run on this profile is refused while the hb-* plugins do not load there', 'person',
    // The default folder's trust is read only without the variable (claudeEnv), which this shell may have set.
    named ? claudeTrustStep(named) : `with CLAUDE_CONFIG_DIR unset (env -u CLAUDE_CONFIG_DIR claude), ${claudeTrustStep(null)}`, `hb doctor --all no longer lists claude-trust-${ids[0]}`));
}

// Rules 6-11: the pinned tools, Jev, and the Claude and Codex trust and RTK hooks. Only a release records these.
function releaseSteps(release, { tools, agents, plugins, jev, probe, env, codex }) {
  const items = [];
  // Without a download for this platform `hb tools` cannot install anything: one step replaces the install steps.
  const unsupported = platformStep(release.tools ?? {}, probe);
  if (unsupported) items.push(unsupported);
  for (const [id, tool] of unsupported ? [] : tools) {
    if (!probe.toolInstalled(id, tool)) items.push(nextStep(`tool-${id}`, `pinned tool ${id} is not installed`, `the release pins ${id} and its runs use it`, 'agent', 'hb tools', `the ${id} row of hb doctor --all says installed=true`));
  }
  // An installed Archon whose engine home lacks a provider the release binds: a run refuses until hb tools registers it.
  const gap = !unsupported && probe.providerGap?.(release);
  if (gap) items.push(nextStep('archon-providers', `the Archon home ${gap.home} holds no provider for ${gap.missing.join(', ')}`, 'the release runs on these providers, and a run refuses to start without them', 'agent', 'hb tools', 'hb doctor --all no longer lists archon-providers'));
  const jevItem = jevStep(jev, probe);
  if (jevItem) items.push(jevItem);
  if (plugins.length && probe.onPath('claude')) {
    const list = probe.plugins();
    if (list && !trusts(list)) {
      const named = probe.claude?.().named;
      items.push(nextStep('claude-trust', 'Claude Code has not been trusted in this folder', 'without the trust dialog the hb-* plugins do not load', 'person', claudeTrustStep(named), 'the "hb-* plugins are not loading" warning is gone'));
    }
  }
  const rtk = tools.find(([id]) => id === 'rtk')?.[1];
  const claude = probe.claude?.() ?? {};
  if (agents.includes('claude') && rtk && !claude.error && probe.toolInstalled('rtk', rtk)) {
    const hook = probe.claudeHook();
    const pinned = `"${toolPath('rtk', rtk, env)}"`;
    if (!hook) {
      // `rtk init` installs the hook; `rtk hook claude` is only the command the installed hook then runs.
      const init = `${probe.onPath('rtk') ? 'rtk' : pinned} init -g --auto-patch`;
      const step = claude.named ? `CLAUDE_CONFIG_DIR=${shellFolder(claude.named)} ${init}, then check that ${path.join(claude.named, 'settings.json')} holds the hook (if rtk wrote the default Claude settings instead, move the hook entry into that file)` : init;
      items.push(nextStep('claude-rtk-hook', 'the Claude Code user hook for RTK is missing', 'the release pins RTK and expects Claude commands to run through it', 'person', step, 'the rtk row of hb doctor --all no longer says "claude: no hook" and names the installed rtk'));
    } else if (rtk.version && hook.version !== rtk.version) {
      // An unreadable version gets the same step, so the warning that names "the hook command doctor names" is true.
      items.push(nextStep('claude-rtk-version', `the Claude Code user hook runs rtk ${hook.version ?? 'of unknown version'}, not the pinned ${rtk.version}`, 'the release pins RTK, and Claude commands should run through that version', 'person', `in the user Claude settings (${claude.named ? path.join(claude.named, 'settings.json') : '.claude/settings.json in your home folder'}) change the RTK hook command to: ${pinned} hook claude (written inside a JSON string, each quote is \\")`, 'hb doctor no longer warns that the Claude hook runs another rtk'));
    }
  }
  if (!unsupported && codex && agents.includes('codex') && rtk && !probe.local().entries.some((e) => e.kind === 'codex-hook')) {
    // hb sync never writes a file the project tracks, so there the step is the project's own edit, and the check
    // passes once the tracked file holds the entry.
    const tracked = probe.codexHookTracked?.() ?? null;
    if (!tracked) items.push(nextStep('codex-rtk-hook', 'the Codex project hook for RTK is missing', 'the release pins RTK and expects Codex commands to run through it', 'agent', 'hb sync', 'the rtk row of hb doctor --all says "codex: project hook"'));
    else if (!tracked.present) items.push(nextStep('codex-rtk-hook', 'the Codex project hook for RTK is missing', 'the release pins RTK and expects Codex commands to run through it; the project tracks its own .codex/hooks.json, which hb sync never changes', 'agent', `add ${CODEX_HOOK_ENTRY} to the hooks.PreToolUse list of the project's .codex/hooks.json and commit it (rtk must be on PATH)`, 'hb doctor --all no longer lists codex-rtk-hook'));
  }
  if (codex && agents.includes('codex') && probe.onPath('codex') && probe.codexTrusted() === false) {
    items.push(nextStep('codex-trust', 'the project is not trusted by Codex', 'without trust Codex does not load the project policy or run its hooks', 'person', codexTrustStep, 'hb doctor --all no longer lists codex-trust'));
  }
  return items;
}

// A release lists its default provider beside the mapped ones; a model mapping names the provider of every step, so
// the default is not asked for when no mapped step uses it.
function releaseProviders(archon = {}) {
  const mapped = archon.models ? [...new Set(Object.values(archon.models).flatMap((w) => Object.values(w).map((m) => m.provider)).filter(Boolean))] : [];
  const listed = [...new Set(archon.providers ?? (archon.provider ? [archon.provider] : []))];
  return mapped.length ? [...new Set([...listed.filter((p) => p !== archon.provider || mapped.includes(p)), ...mapped])] : listed;
}

function claudeVersionStep(project, engine, env) {
  if (compareVersions(engine, '0.19.0') < 0) return null;
  const minimum = '2.1.334';
  const target = claudeProgram(env, claudeConfigFiles(project, engineHome(engine, env)));
  if (!target) return null;
  const result = run(target, ['--version'], { env: { ...env, DISABLE_AUTOUPDATER: '1' }, timeout: 5000, allowFail: true });
  const version = result.ok && result.stdout.match(/\d+\.\d+\.\d+/)?.[0];
  if (!version || compareVersions(version, minimum) >= 0) return null;
  return nextStep('claude-version', `Claude Code ${version} is older than ${minimum}`,
    `Archon ${engine} cannot retry a missing session with this version`, 'person',
    `update Claude Code at ${target} to ${minimum} or newer`, 'hb doctor shows no Claude version warning');
}

export function doctorPiCatalog(release, env) {
  const roster = release.providerProfiles;
  const mappings = [release.archon, ...(supportsSelection(roster) ? roster.profiles : [])];
  const steps = mappings.flatMap(m => Object.values(m?.models ?? {}).flatMap(Object.values));
  return piCatalog(steps, env);
}

function releaseNextSteps(project, id, release, probe, env) {
  const archon = release.archon ?? {};
  const providers = releaseProviders(archon);
  const roster = release.providerProfiles;
  const usesClaude = providers.includes('claude') || (supportsSelection(roster)
    && roster.profiles?.some((profile) => releaseProviders(profile).includes('claude')));
  const warning = usesClaude && claudeVersionStep(project, release.tools?.archon?.version, env);
  const tools = Object.entries(release.tools ?? {}).filter(([tid]) => release.components?.[tid]?.enabled !== false);
  const extras = { tools, codex: providers.includes('codex'), agents: release.agents ?? [], plugins: release.plugins ?? [], jev: exists(sharedWorkflowFile(releasePath(project, id), 'jev.json')), probe, env };
  return {
    items: [...(warning ? [warning] : []), ...providerSteps({ providers, deepseek: deepseekRelease(archon.models), keys: vendorKeys(Object.values(archon.models ?? {}).flatMap((w) => Object.values(w)).map((p) => [p.model, p.key])), probe, env }), ...releaseSteps(release, extras)],
    note: noteFor(providers, probe),
  };
}

function manifestNextSteps(project, probe, env) {
  // The platform does not depend on harness.json, so a project without one still gets the step.
  const platform = platformStep(builderTools(), probe);
  try {
    const manifest = loadManifest(project);
    const mapping = readModels(project, providerTable(manifest)) ?? (manifest.modelSet ? readModelSet(manifest.modelSet) : null);
    const entries = mapping?.entries ?? [];
    // A model mapping names the provider of every step; the default provider counts only without one.
    const providers = [...new Set(entries.length ? entries.map((e) => e.provider) : (manifest.archon?.provider ? [manifest.archon.provider] : []))];
    const deepseek = entries.length > 0 && entries.every(onDeepseek);
    const items = [...(platform ? [platform] : []), ...providerSteps({ providers, deepseek, keys: vendorKeys(entries.map((e) => [e.model, e.variable])), probe, env })];
    const jevItem = jevStep(manifest.jev === true, probe);
    if (jevItem) items.push(jevItem);
    return { items, note: noteFor(providers, probe) };
  } catch {
    return { items: platform ? [platform] : [], note: null };
  }
}

// The next steps for a project: derived from its active release when one is installed, otherwise from the manifest.
// `manifestOnly` is for `hb init`, which lists only what exists before a release.
export function nextSteps(project, { probe, env = process.env, manifestOnly = false } = {}) {
  probe ??= doctorProbe(project, env);
  const id = readActive(project).release;
  const release = id && !manifestOnly ? releaseRecord(project, id) : null;
  const steps = release ? releaseNextSteps(project, id, release, probe, env) : manifestNextSteps(project, probe, env);
  // `hb init` lists only what exists before a release, so the hb on PATH is not its concern.
  const cli = manifestOnly ? null : probe.cli?.();
  // A clone run by path updates by tag, never by a global install, so its next steps leave the shared step out (DH-1140).
  const origin = manifestOnly ? null : (probe.origin ? probe.origin() : hbOrigin(project, undefined, { cli: probe.cli }));
  // An hb that only answered too late is no reason to install anything (DH-2761).
  if ((cli?.state === 'different' || (cli?.state === 'unverified' && !cli.timedOut)) && origin?.kind !== 'path') steps.items.unshift(cliStep(builderIdentity()));
  return steps;
}

export function printNextSteps(items, note = null, write = console.log) {
  if (note) write(note);
  if (!items?.length) return;
  write(`Next steps (${items.length}):`);
  for (const i of items) {
    write(`${i.id} — ${i.what} — ${i.why}`);
    write(`${i.actor === 'person' ? 'you' : 'agent'}: ${i.step}`);
    write(`check: ${i.check}`);
  }
}

// `home`, `versionOf` and `external` are injected by tests: the user's home, the RTK version reader, and the Archon, Claude
// and Codex queries that would start those programs.
// The `load:` warning (DH-1452), information only: the 15-minute load average above the core count while a run is running
// or paused, so a check that fails or times out may have failed from load. The runs are read only when the load is above
// the cores, from the saved run listings (DH-1515); null (an unreadable run list) counts as none.
export function loadWarning({ load15, cores, running }) {
  if (!Number.isFinite(load15) || !(cores > 0) || load15 <= cores) return null;
  const n = running();
  if (!(n > 0)) return null;
  return `load: the 15-minute load average is ${Math.round(load15 * 10) / 10} on ${cores} cores while ${n} run${n === 1 ? ' is' : 's are'} running or paused; a check that fails or times out now may have failed from load rather than from a defect`;
}

// DH-2355: whether the process a pump status names is the pump. With the lock probe's answer (`holder`, which hb doctor's
// command reads first) the lock holder must be that process; without one (hb apply, tests), the process must exist.
export function pumpAlive(pid, holder) {
  if (holder !== undefined) return Boolean(holder) && !(holder instanceof Error) && (holder.pid === null || holder.pid === pid);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// `records` (DH-1650) adds the disk the run records use; hb doctor sets it, hb apply leaves it off and pays no walk.
export function doctor(project, { home = os.homedir(), versionOf = rtkVersion, external = {}, probe, env = process.env, now = () => new Date(), records = false } = {}) {
  const { spend = () => todaySpend(project), auth, plugins, admission } = external;
  const { load = () => ({ load15: os.loadavg()[2], cores: os.cpus().length }), running = () => runsInProgress(project, { fresh: false, listings: external.listings }) } = external;
  probe ??= doctorProbe(project, env, { home, versionOf });
  if (auth || plugins) probe = { ...probe, ...(auth && { auth }), ...(plugins && { plugins }) };
  const active = readActive(project);
  const ledger = readLedger(project);
  const routed = routeOf(project);
  const route = routed.route ?? originRoute;
  const report = { project, active: active.release, previous: active.previous ?? null, components: [], warnings: [], drift: verify(project), backlog: backlogReport(project, routed) };
  if (active.release) {
    const compared = releaseComparison(project, active.release, routed.route ?? null, { backlog: report.backlog.state !== 'not installed' });
    // Whether the active release is the one hb run takes and the project saved (DH-3072, DH-3080). A repair comes before its result is saved.
    const damage = releaseDamage(project, { route: routed.route, target: compared.target });
    report.damaged = Boolean(damage);
    if (damage) report.damage = damage;
    // In a clone that holds only part of the history the step for that fetches every branch too.
    const first = () => { const step = setupStep(project, routed.route); return compared.short && step?.state === 'unfetched' ? null : step; };
    const saving = () => first() ?? (report.drift.length ? null : activationStep(project, compared.target, routed.route));
    report.release = { ...compared, setup: damage ? null : saving() };
  } else if (exists(manifestPath(project))) {
    report.beforeApply = [];
    try { for (const missing of missingBeforeApply(project)) report.beforeApply.push(missing); } catch { /* hb apply names a manifest it cannot read */ }
  }
  // Each remote's role, by alias only (DH-1076).
  report.remotes = routed.error ? { unavailable: routed.error } : remoteRoles(route);
  // Whether origin is the local bare hb init --local-remote makes for this checkout path (DH-1561).
  report.localRemote = localRemoteStatus(project);
  // On a private route, whether a push to origin is off in this clone (DH-2683); null on the default route.
  report.originPush = originPushStatus(project);
  const { available, reason, note, provider, providers } = protectedAdmission(project, env, admission);
  report.stepBoundary = { available, ...(reason && { reason }), ...(note && { note }), provider, providers };
  // DH-1731: whether runs here get a temp folder in memory, its free space or the reason they do not.
  report.memoryTmp = memoryTmpDecision(external.memoryTmp ?? memoryTmpFacts(project, env));
  // The last attempt per service, from the local probe history only: doctor never calls a service or spends.
  report.probes = probeStatus(project);
  report.probeReminder = probeReminder(project, { now });
  // A project whose mapped steps use no DeepSeek model has no DeepSeek probe to show or to remind of.
  const mapped = Object.values(archonFacts(project)?.models ?? {}).flatMap((w) => Object.values(w));
  if (mapped.length && !mapped.some(onDeepseek)) { delete report.probes.deepseek; report.probeReminder = null; }
  // Files the project had before the harness (adopted, not owned): --force does not replace them, so drift says another way.
  report.preexisting = Object.keys(readJson(statePath(project, 'ledger.json'), {}).preexisting ?? {});
  // Where the running hb comes from, and whether it is the kind the project chose.
  report.hb = probe.origin ? probe.origin() : hbOrigin(project, undefined, { cli: probe.cli });
  if (report.hb.warning) report.warnings.push(report.hb.warning);
  // This hb, the hb that built the active release, and the release, with what holds when they differ.
  try {
    const me = thisHb();
    report.versions = versionsOf(project, me);
    if (report.versions?.order === 'newer') {
      try {
        const target = pendingIntegrationRelease(project, integrationBranch(project, env), active.release, me);
        if (target) {
          report.versions.merge = checkoutMerge(target);
          report.versions.note = `checkout check: this checkout needs release ${target.release} from ${target.name}${target.fetched ? ' (as of the last fetch)' : ''}. Confirm the checkout update with the coordinator before running ${report.versions.merge}`;
        }
      } catch (e) {
        report.versions.integrationError = e.message;
        report.versions.note = e.message;
      }
    }
  } catch { report.versions = null; }
  // Each part the release installed into the project, current or older than this hb, so "up to date" is not a guess.
  try { report.parts = partsOf(project, { drift: report.drift ?? [] }); } catch { report.parts = []; }
  report.claimReleases = claimReleases(project, report.backlog, active.release, route);
  if (report.backlog.settings?.legacyIntegration) {
    const listed = route.key ? route.run(routeGit, project, ['ls-remote', '--heads'], []) : null;
    report.warnings.push(...integrationWarnings(report.backlog.settings, listed ? { ok: listed.ok, stdout: listed.out } : git(project, 'ls-remote', '--heads', 'origin')));
  }
  const identity = commitIdentityWarning(project, report.backlog.settings?.integration ?? integrationBranch(project, env), git(project, 'config', 'user.email').stdout);
  if (identity) report.warnings.push(identity);
  const tracked = trackedReleasesWarning(project, active.release);
  if (tracked) keyWarning(report, tracked, 'tracked inactive releases');
  const unheld = untrackedActiveWarning(project, active.release);
  if (unheld) keyWarning(report, unheld, 'active release not in Git');
  const steps = nextSteps(project, { probe, env });
  const manualRelease = active.release ? releaseRecord(project, active.release) : null;
  // The pinned tools of the active release, else of the builder's profile, say which platforms hb supports.
  const pinned = manualRelease ? manualRelease.tools ?? {} : builderTools();
  report.platform = { platform: probe.platform ?? hostPlatform(), supported: supportedPlatforms(pinned) };
  // DH-1551: on Windows, whether runs get core.longpaths=true from hb or keep the one the environment sets.
  const longpaths = longPathsState(env, report.platform.platform);
  if (longpaths) report.longpaths = longpaths;
  const refusal = platformRefusal(pinned, report.platform.platform);
  if (refusal) report.warnings.push(refusal);
  const agents = manualRelease?.agents ?? [];
  // Only what doctor cannot see from here, for a person to confirm once. What it can check (a sign-in, a trust, the
  // instruction files) is a next step or a warning while it is unmet, so a healthy project lists nothing here.
  report.manual = [
    ...(agents.includes('claude') && probe.onPath('claude') && probe.plugins() === null
      ? ["cannot be checked from here: a person confirms once that Claude Code's workspace trust prompt was accepted in this folder"] : []),
  ];
  report.nextSteps = steps.items;
  report.nextStepsNote = steps.note;
  // The same claude-trust detection, with the exact command hb apply prints (DH-1050): none when the plugin is listed
  // or the list cannot be read.
  if (steps.items.some((item) => item.id === 'claude-trust')) {
    const named = probe.claude?.()?.named;
    report.claudeTrust = `Claude Code has not been trusted in ${project}; accept its workspace trust prompt with: ${named ? `CLAUDE_CONFIG_DIR=${shellFolder(named)} claude` : 'claude'}`;
  }
  // A warning only: it never changes the drift exit code.
  const cli = probe.cli?.();
  if (cli?.state === 'different' || cli?.state === 'unverified') report.warnings.push(cliWarning(cli, builderIdentity()));
  try { report.spend = spend(); } catch (e) { report.spend = { unavailable: e.message.split('\n')[0].trim() }; }
  if (records) {
    try { report.records = (external.records ?? (() => runRecords(project, { env, now })))(); }
    catch (e) { report.records = { unavailable: e.message.split('\n')[0].trim() }; }
  }
  // Local provider files only, read-only: the remaining subscription quota and its reset, and the 80%/95% warnings.
  try {
    const { rows } = readQuota({ env, now: now().getTime() });
    const warnings = quotaWarnings(rows);
    report.quota = { rows, warnings };
    report.warnings.push(...warnings);
  } catch (e) { report.quota = { unavailable: e.message.split('\n')[0].trim() }; }
  // The approved provider profiles of a profiled active release and their local route status (DH-1174); no key otherwise.
  try { const profiles = profileStatus(project, { env }); if (profiles) report.profiles = profiles; }
  catch (e) { report.profiles = { status: 'unavailable', reason: e.message.split('\n')[0].trim() }; }
  report.nextSteps.push(...profileTrustSteps(report.profiles, manualRelease, probe, env));
  try { const warning = loadWarning({ ...load(), running }); if (warning) keyWarning(report, warning, 'load'); } catch { /* no load sample: no warning */ }
  // DH-2355: a live pump running lowered, and (DH-2430) one that cannot find a command its checks need; a status file that cannot be read, or none, adds nothing.
  try {
    const status = (external.pumpStatus ?? (() => readPumpStatus(project)))();
    const alive = { alive: pumpAlive(status?.pid, external.pumpHolder) };
    for (const warning of status instanceof Error ? [] : [pumpPriorityWarning(status, alive), pumpPathWarning(status, alive)]) if (warning) report.warnings.push(warning);
  } catch { /* no pump status: no warning */ }
  if (report.backlog.state === 'ok') report.warnings.push(...report.backlog.verify.problems.map((p) => `backlog: ${p}`));
  // The recorded callers of each actor, from the verify summary; a mismatch is a warning only and never moves the exit status.
  if (report.backlog.state === 'ok') report.warnings.push(...(report.backlog.verify.identities?.mismatches ?? [])
    .map((m) => `backlog identity: ${m.actor} is recorded with ${m.identities.map(callerText).join(', ')}`));
  // The user-level skills of the folder a run uses; none are read while that folder is unusable.
  const claude = probe.claude?.() ?? {};
  const claudeDir = claude.error ? null : claude.named ?? path.join(userHome(), '.claude');
  report.warnings.push(...skillWarnings(project, ledger, claudeDir));
  report.warnings.push(...instructionWarnings(project));
  // DH-1123: a warning only, since drift ignores line endings (core.autocrlf); an unreadable release adds none.
  try {
    const copies = lineEndingCopies(project);
    if (copies.length) report.warnings.push(`${copies.length} harness file(s) differ from the active release's copy only in line endings, first ${copies[0][0]}; drift ignores line endings, and hb apply rewrites them with the release's bytes`);
  } catch {}
  const unsaved = missingFromTree(project, 'HEAD');
  if (unsaved.length) report.warnings.push(`the committed tree (HEAD) lacks ${unsaved.length} file(s) the active release needs, so a run cut from it fails: ${missingText(unsaved)}`);
  // hb never writes the project's instruction files; a missing pointer is an optional info line (DH-2270).
  const pointer = missingPointer(project);
  if (pointer) report.pointerMissing = pointer;
  const gitFound = gitVersion();
  report.warnings.push(...gitTooOldWarnings(gitFound), ...gitSnapshotWarnings(gitFound, project));
  // DH-3000: an abandoned lock that stops Git's own packing, and a pile-up of loose objects; read only.
  const packing = gitObjectSigns(project, { now: now().getTime(), ...external.gitObjects });
  for (const { key, text } of packing.signs) keyWarning(report, text, key);
  if (packing.unavailable) keyWarning(report, `whether Git still packs this repository could not be read: ${packing.unavailable}`, 'Git packing not read');
  // Probe and scratch runs leave projects in temporary folders; the person's Archon home is the one listed here.
  try {
    const roots = [os.tmpdir(), process.env.HB_TEST_TMP, path.join(userHome(), '.dev-harness', 'test-tmp'), path.join(os.homedir(), '.dev-harness', 'test-tmp'), path.join(storeDir(), 'test-tmp'), path.join(storeDir({}), 'test-tmp')];
    // Keep the command on the release that supplied the listing, even across an activation.
    const list = external.projects ? external.projects() : archonProjects(project, { release: manualRelease ?? undefined });
    const version = manualRelease?.tools?.archon?.version;
    const relocation = external.relocation ?? (() => {
      const bin = archonBinFor(manualRelease);
      const home = archonEnv(manualRelease).ARCHON_HOME;
      if (movesById(version)) return { bin, home, version };
      const provider = providerReceipts(home)[0]?.id;
      if (!provider) throw new Error(`the Archon home ${home} holds no provider receipt`);
      return { bin, home, provider };
    });
    // A registration of this checkout's remote at another folder replaces those projects' leftover lines (DH-1556).
    const origin = git(project, 'remote', 'get-url', 'origin');
    const common = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    const checkouts = [project, ...(common.ok ? [path.dirname(common.stdout.trim())] : [])];
    const moved = relocationWarnings(list, { checkouts, origin: origin.ok ? origin.stdout.trim() : null, exists, relocation, version });
    report.warnings.push(...moved.lines, ...projectWarnings(list, { roots: roots.filter(Boolean), exists, skip: moved.covered }));
  } catch (e) { report.archonProjects = { unavailable: e.message.split('\n')[0].trim() }; }
  try { report.warnings.push(...gitConfigWarnings(staleSafeDirectories(personalFiles(env)))); }
  catch (e) { report.warnings.push(`the Git settings could not be read for Archon worktree entries: ${e.message.split('\n')[0].trim()}`); }
  try { report.harnessGitConfig = harnessEntries(env); }
  catch (e) { report.harnessGitConfig = { unavailable: e.message.split('\n')[0].trim() }; }
  // Linked app worktrees behind the default branch (DH-1558): read only, one warning each.
  try {
    report.appWorktrees = appWorktrees(project, { route, env });
    for (const e of report.appWorktrees.entries) keyWarning(report, `app worktree: ${e.line}`, `app worktree: ${e.path}`);
  } catch (e) {
    report.appWorktrees = { unavailable: e.message.split('\n')[0].trim() };
    keyWarning(report, `app worktree check unavailable: ${report.appWorktrees.unavailable}`, 'app worktree check unavailable');
  }
  if (!active.release) return report;
  if (!exists(path.join(releasePath(project, active.release), 'release.json'))) {
    report.warnings.push(`active release ${active.release} is missing; rebuild required`);
    return report;
  }
  const release = manualRelease;
  if (!release) return report;
  report.piWorkflows = [release.archon, ...(release.providerProfiles?.profiles ?? [])].some((mapping) => releaseProviders(mapping).includes('pi'));
  // A release built before DH-1011 has no plan; one whose plan leaves appended lines out says how many the session does not receive.
  const parts = readJson(path.join(releasePath(project, active.release), 'claude/hb-core', POLICY_PARTS_FILE), null);
  if (parts?.omitted > 0) report.warnings.push(`the session hook leaves out ${parts.omitted} appended policy line${parts.omitted === 1 ? '' : 's'}: shorten policy.append, or move rules into AGENTS.md, which CLAUDE.md loads${release.startupRules ? `. Left out: ${release.startupRules.leftOut.join(', ')}` : ''}`);
  if (release.startupRules) report.startupRules = release.startupRules;
  report.warnings.push(...workflowPluginWarnings(project, release, route, report.release.target));
  const shared = (rel) => sharedWorkflowFile(releasePath(project, active.release), rel);
  const checks = readJson(shared('checks.json'), {});
  // A declared `checks: none` gets one line naming the declaration, and never the `set checks` warning an undeclared empty
  // map gets; a release whose record is missing still says it declares none rather than asking for checks.
  const declaredNone = release.checks === 'none';
  const declaration = declaredNone ? readJson(shared('checks-declaration.json'), null) : null;
  report.checks = declaredNone
    ? (declaration?.checks === 'none' && typeof declaration.file === 'string' && typeof declaration.line === 'string' ? { file: declaration.file, line: declaration.line } : { file: `${active.release}/release.json`, line: 'checks: none' })
    : null;
  if (!declaredNone && !Object.keys(checks).length) report.warnings.push(`set checks in ${manifestName(project)}`);
  // DH-1244: only a release whose test budget sets a write budget says whether this machine measures it.
  const fileWriteMB = readJson(shared('test-budget.json'), {}).fileWriteMB;
  if (typeof fileWriteMB === 'number' && fileWriteMB > 0) {
    const kind = report.platform.platform.split('-')[0]; // the tools' platform key is `<os>-<arch>`
    report.checkWrites = { budget: fileWriteMB, measured: kind === 'linux', platform: kind }; // the same Linux-only rule as test-writes.cjs counterSupported, which a host copy of src cannot import
  }
  // Where the workflow models come from, what else could be chosen, and the file that overrides it.
  const source = release.archon?.modelSource ?? 'default profile';
  const catalog = doctorPiCatalog(release, env);
  report.piPrices = catalog.confirmed;
  report.warnings.push(...catalog.warnings);
  report.models = { source, sets: modelSets(), file: MODELS_FILE };
  // DH-1137: information only; a project whose index holds no Git LFS file gets no lfs line.
  const lfs = lfsTotal(project);
  const { lines, malformed } = readRuns(statePath(project, 'runs.jsonl'));
  if (lfs) {
    // null where the release folder is not whole: the report then leaves the setting out.
    const pointers = (id) => { try { return !!lfsEnv(project, id).GIT_LFS_SKIP_SMUDGE; } catch { return null; } };
    const runs = { true: 'pointers', false: 'content' }[pointers(active.release)];
    const setup = lastCheckSetup(lines);
    // A run of a release that gave the content had every file before its setup, so its record says nothing about the setup.
    const everyFile = lfs.bytes > 0 && pointers(active.release) && pointers(setup?.release) && setup.exitCode === 0 && setup.lfs?.bytes >= lfs.bytes && setup.lfs.files >= lfs.files;
    let needs;
    try { needs = readJson(shared('lfs.json'), {})?.needs; } catch { /* unreadable: no list, as for the setting */ }
    report.lfs = { ...lfs, ...(runs && { runs }), ...(needs && { needs }), setup, ...(everyFile && { everyFile }) };
  }
  // An edit of checks or modelSet in the manifest reaches the workflows only in a new release.
  try {
    const manifest = loadManifest(project);
    const sorted = (o) => JSON.stringify(Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    const built = typeof release.archon?.modelSource === 'string' && release.archon.modelSource.startsWith('set:') ? release.archon.modelSource.slice(4) : null;
    const checksEdited = (manifest.checks === 'none') !== declaredNone || (!declaredNone && sorted(manifest.checkTiers?.full ?? manifest.checks) !== sorted(checks));
    const edited = [...(checksEdited ? ['checks'] : []), ...((source !== MODELS_FILE || !exists(path.join(project, MODELS_FILE))) && (manifest.modelSet ?? null) !== built ? ['modelSet'] : [])];
    if (edited.length) report.warnings.push(`${manifestName(project)} changed since ${release.id} was built (${edited.join(', ')}); it takes effect in a new release: hb build --bump patch, then hb apply`);
  } catch { /* an unreadable manifest is reported by the build that reads it */ }
  const local = probe.local();
  const authState = probe.auth();
  const pluginList = probe.plugins();
  const exercised = new Set();
  const passed = lines.filter((r) => r.release === release.id && r.verdict === 'passed');
  if (passed.length) ['archon', 'workflows', 'policy'].forEach((c) => exercised.add(c));
  const coverage = doctorCoverage(project, release, report.profiles, () => installedWorkflows(project));
  const { nodes, match, ...summary } = coverage;
  report.coverage = summary;
  const coverageFor = (workflow, records) => recordedCoverage(summary.source, match, workflow, records);
  report.evidence = ['hornbook-task', 'hornbook-groom', 'hornbook-recheck'].map(workflow =>
    workflowEvidence({ workflow, release: release.id, lines, malformed, home, coverageFor }));
  const skills = new Set();
  for (const e of report.evidence) {
    if (e.steps) e.steps = e.steps.map((s) => ({ ...s, line: stepLine(s) }));
    for (const step of e.steps ?? []) for (const name of step.counts?.skills ?? []) skills.add(name);
    report.warnings.push(...(e.steps ?? []).flatMap((s) => s.warnings.map((w) => `${e.workflow} ${s.node}: ${w}`)));
  }
  const rtk = rtkExercised(report.evidence);
  // The same probes and values the rows below use; the rules by context add no claude or codex call.
  const skips = liveSkips(project, release, local);
  let version = null;
  const codexHook = codexHookStatus(project, local.entries, env, home, command => {
    version = hookVersion(command, release.tools?.rtk, env);
  });
  const facts = {
    release, nodes, problem: coverage.problem, plugins: pluginList, claudeError: claude.error,
    claudeRtk: claude.error ? null : probe.claudeHook?.() ?? null, codexEntries: local.entries, codexTrusted: probe.codexTrusted ? probe.codexTrusted() : false,
    codexHook, blockSkips: skips.filter(isConfigBlockSkip),
    rtkInstalled: Boolean(pinnedRtk(release)) && probe.toolInstalled('rtk', release.tools.rtk),
  };
  report.contexts = ruleContexts(facts);
  report.rtk = { codexHook, hookVersion: version, pin: pinnedRtk(release)?.version ?? null, installed: facts.rtkInstalled };

  for (const [id, c] of Object.entries(release.components)) {
    const row = { id, kind: c.kind, version: c.version, enabled: c.enabled, installed: 'n/a', authenticated: 'n/a', active: 'n/a', exercised: exercised.has(id) };
    if (['plugin', 'skills'].includes(c.kind)) {
      const plugin = release.plugins?.find(p => p.id === id);
      const calls = [...skills].filter(name => release.skills?.[name]?.component === id ||
        (plugin?.name && name.startsWith(plugin.name + ':')));
      row.exercised = calls.length ? `Skill: ${calls.join(', ')}` : 'unknown';
    }
    if (c.kind === 'tool') {
      row.installed = probe.toolInstalled(id, release.tools[id]);
      // A disabled tool is not downloaded or hooked, so its hooks are neither checked nor suggested.
      if (c.enabled === false) row.active = 'disabled';
      else if (id === 'rtk') {
        const hook = claude.error ? { active: 'claude: hook not read, the Claude config folder is unusable', warnings: [] } : rtkHookReport(probe.claudeHook(), release.tools?.rtk?.version, !refusal);
        row.active = hook.active;
        report.warnings.push(...hook.warnings);
        row.exercised = rtk.reason ? `${rtk.value} (${rtk.reason})` : rtk.value;
        if (claude.named) row.active += `, claude folder ${claude.named}`;
        row.active += `, codex: ${codexHook}`;
      }
      // The pinned CLI sits in the tool store, apart from the Pi SDK Archon bundles for its Pi provider.
      else if (id === 'pi') row.active = `pinned Pi CLI ${release.tools.pi.version} in the hb tool store; Archon's bundled Pi adapter is separate`;
      if (id === 'archon') row.authenticated = `codex ${authState.codex}, claude ${claude.error ? `unknown (${claude.error})` : authState.claude}${claude.named ? ` (${claude.named})` : ''}`;
    } else if (c.kind === 'plugin' && c.enabled) {
      const plugin = release.plugins.find((p) => p.id === id);
      if (!plugin) { report.components.push(row); continue; }
      row.installed = Object.keys(ledger.files).some((f) => f.startsWith(`.claude/skills/${plugin.dir}/`));
      const seen = pluginList?.find((p) => p.id === `${plugin.name}@skills-dir`);
      row.active = pluginList === null ? 'unknown' : seen ? (seen.errors?.length ? `error: ${seen.errors[0]}` : `claude: ${seen.enabled ? 'loaded' : 'disabled'}`) : 'claude: not loaded';
      const other = pluginList?.find((p) => p.id.startsWith(`${plugin.name}@`) && !p.id.endsWith('@skills-dir'));
      if (other) report.warnings.push(`${other.id} has the same name as ${plugin.name}@skills-dir and takes precedence over it`);
    } else if (c.kind === 'skills' && c.enabled) {
      const names = Object.keys(release.skills).filter((s) => release.skills[s].component === id);
      const reused = Object.keys(ledger.reused).length;
      row.installed = `${names.length} skills, ${reused} surface copies reused from user`;
      for (const [key, hash] of Object.entries(ledger.reused)) {
        const [surface, name] = key.split(':');
        const base = surface === 'claude' ? claudeDir && path.join(claudeDir, 'skills') : path.join(userHome(), '.agents/skills');
        if (!base) continue;
        const dir = path.join(base, name);
        if (!exists(dir) || treeHash(fs.realpathSync(dir)) !== hash) report.warnings.push(`user copy of ${name} (${surface}) no longer matches the lock`);
      }
    } else if (!c.enabled) {
      const missing = (c.blockedBy ?? []).filter((b) => !probe.onPath(b));
      row.active = missing.length ? `blocked: missing ${missing.join(', ')}` : 'disabled';
    } else if (c.kind === 'workflows') {
      row.installed = exists(workflowFile(project, 'hornbook-task', 'installed'));
      row.active = pushState(project, release.id, route, report.release);
    } else if (c.kind === 'policy') {
      row.active = `claude: ${pluginList?.some((p) => p.id === 'hb-core@skills-dir') ? 'session hook' : 'not loaded'}${releaseProviders(release.archon).includes('codex') ? `, codex: ${codexPolicyText(facts)}` : ''}`;
    }
    if (c.kind === 'backlog' && report.backlog.state === 'ok') row.active = `ledger ${report.backlog.ledger.slice(0, 12)}`;
    report.components.push(row);
  }
  if (pluginList && !pluginList.some((p) => p.id === 'hb-core@skills-dir')) {
    report.warnings.push('hb-* plugins are not loading: accept the Claude Code workspace trust dialog in this folder');
  }
  // A recorded skip is shown only while its cause is still true: an old receipt must not outlive what it reported.
  // On a platform with no download the recorded RTK skip names `hb tools`, which cannot help there.
  report.warnings.push(...skips.filter((w) => !(refusal && w === RTK_SKIP)));
  return report;
}

// Every row, for hb doctor --all; the short screen is src/doctor-short.mjs.
export function printDoctor(r) {
  console.log(`project ${r.project}\nactive  ${r.active ?? 'none'}  previous ${r.previous ?? 'none'}`);
  if (r.release) console.log(comparisonLine(r.release));
  if (r.hb) console.log(originLine(r.hb));
  if (r.platform) console.log(`platform ${r.platform.platform}; supported ${r.platform.supported.join(', ') || 'any'}`);
  if (r.stepBoundary) console.log(boundaryLine(r.stepBoundary));
  if (r.memoryTmp) console.log(memoryTmpLine(r.memoryTmp));
  console.log(r.spend.unavailable ? `spend unavailable: ${r.spend.unavailable}` : spendLine(r.spend, r.spend));
  // The same rows hb brief prints, after the spend line; a hand-built report may carry none.
  if (r.quota) {
    if (r.quota.unavailable) console.log(`quota unavailable: ${r.quota.unavailable}`);
    else for (const row of r.quota.rows ?? []) console.log(`quota ${quotaLine(row)}`);
  }
  for (const line of quotaRecovery(r.quota?.rows, r.profiles)) console.log(line);
  if (r.piWorkflows !== undefined) console.log(`Pi workflows: ${r.piWorkflows ? "use Archon's bundled Pi adapter" : "not mapped to Archon's bundled Pi adapter"}; the optional CLI is not required`);
  for (const line of profileLines(r.profiles)) console.log(line);
  if (r.records) for (const line of recordLines(r.records)) console.log(line);
  for (const [service, last] of Object.entries(r.probes ?? {})) {
    console.log(last ? `probe ${service} ${last.time} ${last.version ?? 'unknown'} ${last.result}` : `probe ${service} never`);
  }
  if (r.probeReminder) console.log(r.probeReminder);
  if (r.archonProjects) console.log(`archon projects unavailable: ${r.archonProjects.unavailable}`);
  if (r.remotes) console.log(r.remotes.unavailable ? `remotes unavailable: ${r.remotes.unavailable}` : `remotes ${r.remotes.map((x) => `${x.alias}: ${x.role}`).join('; ')}`);
  if (r.originPush) console.log(originPushLine(r.originPush));
  else if (r.localRemote) console.log(localRemoteLine(r.localRemote));
  // A hand-built report may predate this line; doctor's own report always has it.
  if (r.harnessGitConfig) console.log(r.harnessGitConfig.unavailable
    ? `harness git config unavailable: ${r.harnessGitConfig.unavailable}`
    : `harness git config ${r.harnessGitConfig.file} entries ${r.harnessGitConfig.entries} stale ${r.harnessGitConfig.stale}`);
  console.log(r.backlog.state === 'ok' ? `backlog ledger ${r.backlog.ledger} stages ${JSON.stringify(r.backlog.stages)} parents ${r.backlog.parents} claims ${r.backlog.claims.length}` : `backlog ${r.backlog.state}${r.backlog.reason ? `: ${r.backlog.reason}` : ''}`);
  if (r.backlog.state === 'ok') for (const m of r.backlog.mismatches) console.log(`branch mismatch ${m.task} ${m.field}: ${m.actual}; configured ${m.configured}`);
  if (r.backlog.state === 'ok') for (const c of r.backlog.claims) console.log(`claim ${c.task} ${c.actor} expires=${c.expires ?? 'none'} expired=${c.expired}`);
  for (const line of r.piPrices ?? []) console.log(line);
  if (r.startupRules) console.log(`startup rules: ${startupRulesLine(r.startupRules)}`);
  if (r.models) console.log(`models: ${r.models.source}; sets ${r.models.sets.join(', ')}; override file ${r.models.file}`);
  const lfsSize = r.lfs?.bytes ? size(r.lfs.bytes) ?? `${r.lfs.bytes} bytes` : null;
  if (r.lfs) console.log(`lfs: ${r.lfs.files} file${r.lfs.files === 1 ? '' : 's'} tracked in Git LFS${!r.lfs.runs ? '' : r.lfs.runs === 'pointers'
    ? `; runs of ${r.active} get pointer files${r.lfs.needs ? '' : ' ("lfs": { "runs": "pointers" })'}${lfsSize ? ` in place of ${lfsSize} of content` : ''}; ${r.lfs.needs ? 'lfs.needs names the files a check needs' : 'checkSetup fills the files a check needs'}`
    : `; runs of ${r.active} get the LFS content${lfsSize ? `: each run gets a full copy of ${lfsSize}` : ''}; to avoid that, or when worktree creation is slow or times out, set "lfs": { "runs": "pointers" } in ${manifestName(r.project)}, from the next release built`}`);
  // DH-1560: a hand-built report may predate lfs.setup; doctor's own report always has it, null included.
  if (r.lfs && r.lfs.setup !== undefined) console.log(checkSetupLine(r.lfs.setup, r.lfs.everyFile, r.lfs.needs ? 'lfs.needs' : undefined));
  if (r.longpaths) console.log(r.longpaths.source === 'hb' ? 'longpaths: runs get core.longpaths=true from hb; no Git config file is changed'
    : `longpaths: core.longpaths=${r.longpaths.value} from the environment is kept for runs`);
  if (r.checkWrites) console.log(`check writes: budget ${r.checkWrites.budget} MB per test file; ${r.checkWrites.measured ? 'measured' : 'unmeasured'} on ${r.checkWrites.platform}`);
  if (r.checks) console.log(`checks none declared in ${r.checks.file} (${r.checks.line}); no internal check runs, the project's checks are judged outside the harness; ${NO_CHECK}`);
  console.log(r.claimReleases.guidance);
  if (r.claimReleases.state !== 'ok') console.log(`claim release comparison unavailable: ${r.claimReleases.reason}`);
  for (const c of r.claimReleases.claims.filter((c) => c.state !== 'matching')) console.log(`claim release ${c.state}: ${c.task} ${c.actor} ${c.branch} branch=${c.branchRelease ?? 'unavailable'} active=${c.activeRelease}${c.reason ? ` (${c.reason})` : ''}`);
  for (const c of r.components) {
    console.log(`${c.id.padEnd(11)} ${String(c.version).padEnd(20)} enabled=${c.enabled} installed=${c.installed} auth=${c.authenticated} active=${c.active} exercised=${c.exercised}`);
  }
  if (r.coverage) {
    const { source, profile, steps, problem } = r.coverage;
    console.log(problem ?? (source === 'variant' ? `workflow coverage from default profile ${profile} (verified variants)` : 'workflow coverage from installed workflows'));
    for (const s of steps) console.log(`  ${s.workflow}.${s.id} (${s.provider ?? 'unknown'}): ${guidanceText(s.guidance)}`);
    console.log('References do not prove file reads. Calls do not prove compliance.');
  }
  if (r.rtk) console.log(`RTK Codex ${r.rtk.codexHook}, version ${r.rtk.hookVersion ?? 'unknown'}, use unknown, workflow pin ${r.rtk.pin ?? 'none'}, installed=${r.rtk.installed}`);
  if (r.contexts) for (const line of contextLines(r.contexts)) console.log(line);
  for (const e of r.evidence ?? []) {
    if (e.problem) console.log(`${e.workflow}: ${e.problem}; no step lines${e.profile ? ', recorded profile ' + e.profile : ''}`);
    else {
      console.log(`${e.workflow}: run ${e.run} (passed ${e.at}), recorded profile ${e.profile ?? 'unknown'}`);
      for (const s of e.steps) {
        console.log(s.line);
        if (s.boundary !== 'not-run') console.log(`  ${guidanceText(s.guidance)}${s.guidanceProblem ? ' (' + s.guidanceProblem + ')' : ''}, explicit hb-rtk ${s.counts?.explicitRtk ?? 'unmeasured'}`);
      }
    }
  }
  for (const line of warningLines(r)) console.log(line);
  if (r.pointerMissing) console.log(`info  ${pointerAdvice(r.pointerMissing)}`);
  for (const d of r.drift) console.log(`drift ${d}`);
  if (!r.drift.length) console.log('drift none');
  printNextSteps(r.nextSteps ?? [], r.nextStepsNote ?? null);
  if (r.manual?.length) {
    console.log('Manual steps:');
    for (const step of r.manual) console.log(`  ${step}`);
  }
  if (r.versions) {
    console.log(`versions: this hb ${r.versions.hb}; the active release ${r.versions.release} was built by hb ${r.versions.built}${r.versions.activatedBy ? ` and activated by hb ${r.versions.activatedBy}` : ''}${r.versions.differs ? `; they differ: ${r.versions.note}` : '; the same'}`);
    if (r.versions.base) console.log(`  ${r.versions.base.line}`);
    console.log(`  ${r.versions.limit}`);
    console.log(`  ${SPLIT}`);
    for (const p of r.parts ?? []) console.log(`  ${p.part}: ${p.state} (${p.files} file(s))`);
  }
  for (const line of doctorNext(r)) console.log(`next: ${line}`);
}

// Which hb runs and which kind the project chose: its own (a hornbook dependency in package.json, run from the
// project's node_modules) or the shared one on the PATH. argv1 is the path the hb command was started as.
// The person's choice between Claude Code alone and Codex too, as one question with its two answers: before hb apply
// (hb init's next line) and after it (doctor, while a Codex step is open).
export const CODEX_QUESTION = {
  before: 'ask the person: "Should the AI steps run on Claude Code only, or on Codex too?" hb init picked the model set from the tools signed in (see its models line); to change it, edit "modelSet" in the manifest now; Codex too: the person installs and signs in to Codex (hb doctor names the step)',
  after: 'ask the person: "Should the AI steps run on Claude Code only, or on Codex too?" hb init picked the model set from the tools signed in; to run on Claude Code only, set "modelSet" in the manifest (hb init writes "sonnet-only" when only Claude Code is signed in), then hb build --bump patch and hb apply, and the Codex step above is gone; Codex too: the Codex step above is the person\'s (install and sign in)',
};

// A source checkout's upgrade that failed before the switch put its version records back but left the pending record
// of its half-built candidate: activating that candidate directly would not match the records, so the checkout's own
// upgrade (which prepares them first) is the way through. A rollback, an older target or records that already agree
// keep the plain activation; so does anything unreadable.
function ownUpgradeFinishes(project, target) {
  if (!project || !sourceCheckout(project)) return false;
  try {
    const pending = readPending(project);
    if (pending?.target !== target || pending.action !== 'activate' || !pending.from) return false;
    const [to, from] = [target, pending.from].map((id) => readJson(path.join(releasePath(project, id), 'release.json')).version);
    return typeof to === 'string' && typeof from === 'string' && compareVersions(to, from) > 0 && !sourceAgrees(project, to);
  } catch { return false; }
}

// DH-2387: hb apply --force builds the manifest's version again, and a build or installed folder already holding that id
// with other content refuses it ("bump the version"), unless hb apply discards it as never activated (not in hb's own
// checkout). `probe` is a build made now under the manifest's version: its id and content.
export const bumpThenForce = (files, replaced, id) => `hb build --bump patch, then hb apply --force: together they activate the next patch release and put its copies of ${files} in place, keeping your versions under ${replaced}/ (hb apply --force alone refuses: ${id} is already built with other content)`;
export function forceTaken(project, probe) {
  const taken = ['build', 'releases'].some((folder) => {
    const have = readJson(path.join(statePath(project, folder, probe.id), 'release.json'), null);
    return have !== null && have.content !== probe.content;
  });
  return taken && (ownCheckout(project) || !neverActivated(project, probe.id));
}

// hb doctor's own probe for its `modified:` advice: a build in a temporary folder, paid only when drift names an edited
// file. A build that fails leaves today's advice; the build the person runs then reports it.
export async function checkForceTaken(project, report) {
  if (!(report.drift ?? []).some((d) => d.startsWith('modified: '))) return report;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-doctor-'));
  try {
    const probe = await buildRelease(project, { outDir: dir, recovery: true });
    // The taken id, or false.
    report.forceTaken = forceTaken(project, { id: probe.id, content: readJson(path.join(probe.dir, 'release.json')).content }) && probe.id;
  } catch { /* today's advice stays */ } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return report;
}

// What an agent runs next after doctor: each agent step, the command behind each warning that has one, and otherwise
// the start screen. A person's step stays under "you:" above.
export function doctorNext(r) {
  const out = (r.nextSteps ?? []).filter((i) => i.actor !== 'person').map((i) => i.step);
  if ((r.nextSteps ?? []).some((i) => ['codex-cli', 'codex-login'].includes(i.id))) out.push(CODEX_QUESTION.after);
  for (const w of r.warnings ?? []) {
    // Only the files that exist: git add stages nothing when one named file is missing.
    if (w.startsWith('project instruction file not committed')) out.push(`git add ${/not committed: (.+?) exist only/.exec(w)[1].split(', ').join(' ')} and commit them`);
    else if (w.startsWith('set checks in ')) out.push(`${w}, then hb build --bump patch and hb apply`);
    else if (/^\S+ changed since \S+ was built/.test(w)) out.push('hb build --bump patch, then hb apply');
    else if (w.startsWith('this project keeps its own hb')) out.push('npx hb doctor');
  }
  if (r.damage) out.push(r.damage.step);
  if (r.release?.short) out.push(`${r.release.next}; then hb doctor again`);
  if (r.versions?.base?.order === 'newer') out.push(`${r.versions.base.line}; then hb doctor again`);
  if (r.versions?.merge) out.push(`confirm the checkout update with the coordinator before running ${r.versions.merge}, then hb changes and hb start --as <host>:<name>`);
  else if (r.versions?.integrationError) out.push(r.versions.integrationError);
  // An upgrade waits until the first setup is saved, so the missing commit or push stays the one step (DH-3065).
  else if (r.versions?.order === 'newer') out.push(...(r.damage || r.release?.setup ? [] : [r.release?.next ?? `the project's coordinator can plan hb upgrade --bump patch for ${r.release?.target.name ?? 'the verified integration branch'}, then hb changes and hb start --as <host>:<name>`]));
  else if (r.versions?.order === 'older') out.push('update hb itself to the hb that built this release (any hb command here prints how), then hb doctor again');
  else if (r.versions?.differs) out.push('hb changes, then hb start --as <host>:<name>');
  // One command per kind of drift, each one that works for that kind (hb apply --force replaces edited or missing
  // harness files; it never takes over a file the harness does not own).
  const drifted = (kind) => (r.drift ?? []).filter((d) => d.startsWith(`${kind}: `)).map((d) => d.slice(kind.length + 2));
  const theirs = new Set(r.preexisting ?? []);
  const replace = [...drifted('modified').filter((p) => !theirs.has(p)), ...drifted('missing')];
  const kept = drifted('modified').filter((p) => theirs.has(p));
  if (replace.length) {
    // A guide page that an older release installed is in no release this hb builds (DH-3173), so no step promises it back.
    const pages = replace.filter((p) => GUIDE_PAGE.test(p)).join(', ');
    const files = replace.filter((p) => !GUIDE_PAGE.test(p)).join(', ');
    const aside = stateRel(r.project, 'replaced');
    const force = r.forceTaken ? bumpThenForce(files, aside, r.forceTaken)
      : `hb apply --force puts the release's copies of ${files} back, keeping your versions under ${aside}/ (or git checkout -- <path> restores a committed copy)`;
    const command = r.forceTaken ? 'hb build --bump patch, then hb apply --force' : 'hb apply --force';
    const gone = `the next release has no ${pages} (hb guide <page> prints a page), and an edited one is kept under ${aside}/`;
    out.push(`${!pages ? force : files ? `${force}; ${gone}` : `${command}: ${gone}`}; then hb doctor again`);
  }
  if (kept.length) out.push(`${kept.join(', ')} existed before the harness and changed since: hb apply --force does not replace ${kept.length > 1 ? 'them' : 'it'} (not the harness's file); keep your version by making its folder the component's source, the route hb apply --force names in its collision line (hb guide customising#your-own-version-of-a-workflow-skill), or take the adopted version back with git checkout -- <path>; then hb doctor again`);
  if (drifted('unowned').length) out.push(`move ${drifted('unowned').join(', ')} out of the harness folders (a skill or workflow of your own goes in with hb component add); then hb doctor again`);
  if ((r.drift ?? []).some((d) => d.startsWith('reused skill '))) out.push('hb apply');
  for (const target of drifted('interrupted activation')) {
    out.push(ownUpgradeFinishes(r.project, target)
      ? `node bin/hb.mjs upgrade --locked --bump patch (this checkout's own hb, from its root) prepares the version records again and builds and activates a new release in place of the interrupted ${target}`
      : `hb activate ${target} finishes the interrupted activation`);
  }
  if (r.release?.setup) out.push(r.release.setup.line);
  out.push(...(r.beforeApply ?? []).map((missing) => missing.step));
  // With a manifest and no active release hb start would only refuse: the release comes first (DH-2722).
  if (!out.length) out.push(!r.active && r.project && exists(manifestPath(r.project)) ? 'hb apply --as <host>:<name>' : 'hb start --as <host>:<name>');
  return [...new Set(out)];
}
