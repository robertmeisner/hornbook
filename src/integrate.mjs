// hornbook-integrate on the host: launch pins the task facts and target in a git-ignored journal, the model-free run
// prepares a merge candidate, and finish checks that candidate again, re-runs the release checks, re-reads every pin
// and the permission, updates the target by compare-and-swap and records one verify receipt.
// The journal is an index only: every value that carries authority is read again from git, origin or the ledger.
import { integrationProgress } from './progress.mjs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { acquireHeavyCheckSync, ADMITTED_ENV, CUSTODY_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { configEnv, git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { heldLock, heldLockRefusal, NET_RETRY_MS, pause } from '../components/backlog/lib/ref-lock.mjs';
import { originRoute, pushWorkflowRefs, workflowPushRoute } from '../components/backlog/lib/remotes.mjs';
import { runTimed } from '../components/backlog/lib/process-tree.mjs';
import { stoodStill } from '../components/backlog/lib/quiet-picture.mjs';
import { NO_CHECK_FINISHED } from '../components/backlog/lib/no-checks.mjs';
import { checkMergeSuffix } from '../components/backlog/lib/landing-gap.mjs';
import { settingsFault } from '../components/backlog/lib/settings-fault.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { STATUS_READ_MS, archonJson, forgottenRun, recordedGone, recordedHome } from './archon.mjs';
import { releaseHas, requireWhole } from './release-whole.mjs';
import { actorOf } from './run-proposal.mjs';
import { NEVER_STARTED_MS } from './run-cancel.mjs';
import { integrationFix } from './run-preflight.mjs';
import { fetchBranch, routeId, runRoute, taskScript } from './task-branch.mjs';
import { checksKey, verifyRun } from './run-verify.mjs';
import { withRunHome } from './run-listings.mjs';
import { checkLimitSeconds } from './manifest.mjs';
import { hostCheckEnv, validateHostCheckOmitEnv } from './host-check-env.mjs';
import { MANIFEST_NAMES, stateName, statePath, stateRel, currentWorkflow, sharedWorkflowFile } from './names.mjs';
import { readActive, releasePath } from './project.mjs';
import { dropBacklog } from './task-reads.mjs';
import { toolWaitLine, toolWaits } from './tools.mjs';
import { exists, git, markTempOwner, readJson, replaceFile, run, sha256, writeJsonAtomic } from './util.mjs';
import { brokenOf, limitLine, loadSensitiveOf, rerunAlone, resultsList, soloRun } from './rerun-alone.mjs';
import { inherited, withConfigEntry, withLongPaths } from './git-longpaths.mjs';
import { landingPrivacy } from './landing-privacy.mjs';
import { lateNumber, sequencesAt } from './lane-numbers.mjs';
import { checkSays, landingSteps } from './check-fault.mjs';

export const INTEGRATE = 'hornbook-integrate';

// Refusal codes. retry: hb run --check may finish later; hold: needs a person (or --reconcile); final: launch again.
// Codes in KEEP are refused without writing the journal: another process may own it, or nothing changed.
export const REFUSALS = {
  'no-task': 'final', 'not-authorized': 'final', 'wrong-stage': 'final', 'no-claim-baseline': 'final', 'reviewed-head-mismatch': 'final',
  'fast-lane-ineligible': 'final', 'no-integration': 'final', 'no-origin-target': 'final', 'no-worktree': 'final', 'no-checks': 'final', 'run-unfinished': 'final', 'base-failed': 'final',
  'no-run': 'final', 'ambiguous-launch': 'hold', 'no-journal': 'final', 'wrong-actor': 'retry', 'run-failed': 'final', 'run-mismatch': 'final',
  'fast-forward': 'final', 'already-integrated': 'final', 'candidate-parents': 'final', 'candidate-tree': 'final', 'candidate-dirty': 'final',
  'candidate-changed': 'final', 'evidence-missing': 'final', 'checks-altered': 'final', 'check-failed': 'retry', 'release-changed': 'final',
  'task-changed': 'final', 'target-moved': 'final', 'range-differs': 'retry', permission: 'retry', 'private-material': 'retry', 'lock-held': 'retry', 'push-failed': 'retry',
  'bad-merge-suffix': 'final', 'protected-target': 'final', 'route-changed': 'hold',
  'ambiguous-update': 'hold', 'not-contained': 'hold', 'receipt-refused': 'hold', 'reconciled-already': 'final', 'no-reconcile-window': 'retry',
  'acceptance-blocked': 'retry', 'ledger-unreadable': 'retry', 'run-active': 'retry', 'digest-refused': 'final', 'already-finished': 'final', 'close-refused': 'final',
  closed: 'final', 'tool-not-installed': 'final', 'engine-silent': 'retry',
};
// Refusals that leave the journal alone: no journal exists, another process owns it, or it is already final.
const KEEP = new Set(['no-journal', 'lock-held', 'reconciled-already']);
const PHASES = ['launching', 'running', 'prepared', 'checked', 'intent', 'pushed', 'updated', 'recorded', 'done'];
const PUSHED = PHASES.slice(PHASES.indexOf('pushed'));
export const UNFINISHED_RUN = ['running', 'pending', 'queued', 'paused'];
const ACTOR = /^[a-z]+:\S+$/;

export class Refusal extends Error {
  constructor(code, message, file = null) {
    super(`integrate refused [${code}]: ${message}${file ? `; journal ${file}` : ''}`);
    this.code = code;
  }
}

// --- journal ---

const dir = (project) => statePath(project, 'integration');
const fileOf = (project, name) => path.join(dir(project), `${name}.json`);
const now = () => new Date().toISOString();

// Journals are <launch>.json until Archon names the run, then <run>.json; batch files and temporaries are skipped.
// Every journal file is reported, the unreadable and unknown-version ones with their error, so readiness can name one.
export function journalFiles(project, read = readJson) {
  const d = dir(project);
  return (exists(d) ? fs.readdirSync(d) : []).filter((f) => /^[\w-]+\.json$/.test(f)).sort().map((f) => {
    const file = path.join(d, f);
    try {
      const j = read(file);
      return j?.v === 1 ? { file, j } : { file, j: null, error: 'not a version 1 integration journal' };
    } catch (e) { return { file, j: null, error: e.message }; }
  });
}
export function journals(project) {
  return journalFiles(project).filter((x) => x.j).map(({ file, j }) => ({ file, j }));
}

const finished = (j) => j.phase === 'done' || (j.phase === 'refused' && REFUSALS[j.refusal?.code] === 'final');
// The phase a journal reached, also when it was refused there, and whether that is one before its update intent.
const reached = (j) => (j.phase === 'refused' ? j.refusal?.from : j.phase);
export const beforeIntent = (j) => PHASES.slice(0, PHASES.indexOf('intent')).includes(reached(j));
// The journal of a run that is bound to it, if any.
export const landingOf = (project, runId) => journals(project).find((x) => x.j.run === runId)?.j;
// DH-3170: refuses to settle a landing that has not begun its update while the engine home its launch recorded gives no answer.
// The run may still go on there, so a copy of it in another home, as a restored backup or a moved folder leaves one, proves
// nothing. Every other run is looked up as before.
export function askRecordedHome(project, runId) {
  const j = recordedHome(project, runId) && landingOf(project, runId);
  const { silent } = j && beforeIntent(j) ? forgottenRun(project, runId) : {};
  if (silent && path.resolve(silent) === path.resolve(recordedHome(project, runId))) throw new Refusal('engine-silent', `the engine home ${silent}, where this landing started, gave no answer about run ${runId}, so the run may still go on there; nothing was changed. Run the same command again once that home answers`);
}
// What hb says of a run no engine home knows (DH-3159). It names the close only for a landing that can be closed.
export function forgottenAnswer(project, runId, actor = '<you>') {
  const says = `no engine home knows run ${runId}`;
  const j = landingOf(project, runId);
  if (!j || finished(j)) return `${says}, so there is nothing left to wait for or to check`;
  if (beforeIntent(j)) return `${says}, so its landing cannot be finished; ${j.integration} was not changed. Close it, so that a new landing of ${j.task} can start: hb run --check ${runId} --close --as ${actor}`;
  return `${says}, and its landing had begun its update: ${j.integration} may already hold the landing${j.candidate ? `, commit ${j.candidate}` : ''}. The coordinator of ${j.task} looks there first, before anything else is done with this landing`;
}
// A paused run does not end by itself, so a text that waits for its end names the command that ends it (DH-3159).
export const endPaused = (runId, status, actor) => (status === 'paused' ? `; a paused run does not end by itself; end it with: hb run --cancel ${runId} --as ${actor ?? '<you>'}` : '');
// Any journal that is not finished blocks a new launch: a retryable refusal leaves a run that hb run --check may still
// finish, and two open integrations of one task would compete for the same target.
export const blocking = (j) => !finished(j);
// The command that settles a launch without a run, with the only actor that may.
export const recoverCommand = (j) => `hb run --recover-launch ${j.launch} --as ${j.actor}`;
// The unfinished hornbook-integrate journal of a task, if any: a lane leaves such a task to its own run.
export const openIntegration = (project, task) => journals(project).find((x) => x.j.task === task && blocking(x.j)) ?? null;

// Records a refusal in the journal with the phase it was refused at, unless the code leaves the journal as it is.
// Callers mark only a journal they have read under the lock, so no stale copy is written.
function mark(code, message, { file, j }) {
  if (!KEEP.has(code)) writeJsonAtomic(file, { ...j, phase: 'refused', refusal: { code, message, kind: REFUSALS[code], from: j.phase === 'refused' ? j.refusal.from : j.phase, at: now() } });
}
function refuse(code, message, at) {
  mark(code, message, at);
  throw new Refusal(code, message, at.file);
}

// --- locks ---

// Exclusive by file creation. A lock whose owner process on this machine has gone is taken over, under a second
// lock so two recoverers never both remove it; a live owner's lock is never removed.
export function withLock(file, fn) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // A full disk makes the file and cannot write into it; the empty file would refuse every later call, so it goes again.
  const make = (made, owner) => {
    const fd = fs.openSync(made, 'wx');
    try { try { fs.writeFileSync(fd, owner); } finally { fs.closeSync(fd); } } catch (e) { fs.rmSync(made, { force: true }); throw e; }
  };
  const take = () => { try { make(file, JSON.stringify({ pid: process.pid, host: os.hostname(), at: now() })); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } };
  if (!take()) {
    const recover = `${file}.recover`;
    let owner = null;
    try { make(recover, String(process.pid)); } catch (e) { throw new Refusal('lock-held', e.code === 'EEXIST' ? `${file} is being recovered by another process` : `${file} is there already, and hb cannot check whether its process still runs: ${e.message}`); }
    try {
      try { owner = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* being written or gone */ }
      if (owner?.host === os.hostname() && recordedGone(owner.pid, owner.at)) fs.rmSync(file, { force: true });
    } finally { fs.rmSync(recover, { force: true }); }
    if (!take()) throw new Refusal('lock-held', `${file} is held by process ${owner?.pid ?? 'unknown'} on ${owner?.host ?? 'unknown'} since ${owner?.at ?? 'unknown'}`);
  }
  try { return fn(); } finally { fs.rmSync(file, { force: true }); }
}

export const lockDir = (project) => path.join(dir(project), 'locks');
// One lock per target remote and integration branch: every update of that branch (a finish here, a landing lane) holds
// it. Origin keeps its URL key; a private workflow route is keyed by its opaque identity (DH-1075).
export const targetLock = (project, integration, route = runRoute(project)) => path.join(lockDir(project),
  `${sha256(route.key ? `route:${route.key}\0${integration}` : `${git(project, 'remote', 'get-url', 'origin').stdout.trim()}\0${integration}`)}.lock`);
// The fetched tip of `branch` on the route's remote, or null when it cannot be read.
export const targetTip = (project, branch, route = originRoute) => { const f = fetchBranch(project, branch, route); return f.ref ? rev(project, f.ref) : null; };

// --- facts ---

const rev = (project, ref) => git(project, 'rev-parse', '-q', '--verify', `${ref}^{commit}`).stdout.trim() || null;
const isAncestor = (project, a, b) => git(project, 'merge-base', '--is-ancestor', a, b).status === 0;

// The manifest at `commit` under either name, the new one first: { ok, stdout, name }.
const manifestAt = (project, commit) => {
  const shown = MANIFEST_NAMES.map((name) => ({ ...git(project, 'show', `${commit}:${name}`), name }));
  return shown.find((s) => s.ok) ?? shown[0];
};

// Whether the manifest at `commit` lets `actor` update `branch`: one exact entry, no patterns.
export function permission(project, commit, branch, actor) {
  const no = (reason) => ({ ok: false, reason });
  const shown = manifestAt(project, commit);
  if (!shown.ok) return no(`${MANIFEST_NAMES.join(' or ')} is missing at ${commit.slice(0, 12)}`);
  let allow;
  try { allow = JSON.parse(shown.stdout).integration?.allow; } catch (e) { return no(`${shown.name} at ${commit.slice(0, 12)} is not valid JSON${settingsFault(shown.stdout, e)}`); }
  if (allow === undefined) return no(`${shown.name} at ${commit.slice(0, 12)} has no integration.allow`);
  const words = (e) => [e?.target, ...(Array.isArray(e?.actors) ? e.actors : [])];
  if (!Array.isArray(allow) || allow.some((e) => typeof e?.target !== 'string' || !Array.isArray(e.actors) || words(e).some((w) => typeof w !== 'string' || !w) || e.actors.some((actor) => !ACTOR.test(actor)))) {
    return no('integration.allow is malformed: expected [{"target": "<name>", "actors": ["<host>:<name>"]}]');
  }
  if (allow.some((e) => words(e).some((w) => /[*?[\]]/.test(w)))) return no('integration.allow uses a pattern; only exact branch and actor names count');
  const entries = allow.filter((e) => (e.target.startsWith('refs/heads/') ? e.target.slice(11) : e.target) === (branch.startsWith('refs/heads/') ? branch.slice(11) : branch));
  if (!entries.length) return no(`integration.allow has no entry for ${branch}`);
  if (entries.length > 1) return no(`integration.allow has ${entries.length} entries for ${branch}`);
  if (!entries[0].actors.includes(actor)) return no(`integration.allow does not name ${actor} for ${branch}`);
  return { ok: true, reason: `integration.allow names ${actor} for ${branch}` };
}

export { checkMergeSuffix };

// The optional subject suffix for the integration merge, read from the manifest at the pinned target commit beside
// integration.allow. The value is opaque text; absent, null or empty means none. A missing or unparsable file yields
// none too, so the permission read decides that launch. A present value must be a short string whose percent-encoding
// keeps it one token of the run message.
export function mergeSuffix(project, commit) {
  const shown = manifestAt(project, commit);
  if (!shown.ok) return { ok: true, suffix: '' };
  let value;
  try { value = JSON.parse(shown.stdout)?.integration?.mergeMessageSuffix; } catch { return { ok: true, suffix: '' }; }
  return checkMergeSuffix(value);
}

// Whether the manifest at `commit` declares `branch` protected: a list of exact branch names in integration.protected,
// read from the same commit as integration.allow, so a task branch cannot declare or undeclare it for itself. Absent or
// empty means none; a missing or unparsable file yields none too, so an unreadable manifest adds no refusal. A listed
// branch takes no push of finished work, so the reason names the pull-request route and the correction of task `id`.
export function protectedTarget(project, commit, branch, id, remote = 'origin') {
  const shown = manifestAt(project, commit);
  if (!shown.ok) return { ok: true };
  let list;
  try { list = JSON.parse(shown.stdout)?.integration?.protected; } catch { return { ok: true }; }
  if (list === undefined) return { ok: true };
  if (!Array.isArray(list) || list.some((b) => typeof b !== 'string' || !b || /[*?[\]]/.test(b))) {
    return { ok: false, reason: `integration.protected in ${shown.name} at ${remote}'s ${branch} is malformed: expected a list of exact branch names such as ["main"], with no * ? [ or ]` };
  }
  const plain = (b) => (b.startsWith('refs/heads/') ? b.slice(11) : b);
  if (!list.some((b) => plain(b) === plain(branch))) return { ok: true };
  return { ok: false, reason: `${branch} is declared protected by integration.protected in ${shown.name} at ${remote}'s ${branch}, so only a reviewed pull request changes it and a push of ${id}'s finished work would be refused after the paid steps. Integrate on another branch and land through a pull request: hb promote <task>... --to ${branch} (see hb guide landing#landing-on-a-protected-branch). ${integrationFix(id)}` };
}

// The task facts a launch pins and a finish requires unchanged.
function facts(show) {
  const d = show.derived;
  return { taskVersion: show.version, batchBaseline: d.batchBaseline, claimBaseline: (d.claim ?? d.released)?.baseline ?? null, reviewedHead: d.reviewedHead };
}

// A backlog read of origin's ledger and task branches that is never answered from an earlier fetch: HB_FETCH_WINDOW=0
// makes the backlog fetch first. A read that fails is a named refusal, not a state the host may act on.
const freshRead = (project, args, fail) => {
  try { return taskScript(project, args, { env: { ...process.env, HB_FETCH_WINDOW: '0' } }); } catch (e) {
    return fail('ledger-unreadable', `cannot read the ledger from origin (${args.slice(0, 2).join(' ')}): ${e.message}`);
  }
};
const throwRefusal = (code, message) => { throw new Refusal(code, message); };
// The branch a task integrates into now: a stored retired legacy branch reads as the project's integration branch (DH-1302).
const integrationOf = (show) => show.liveIntegration ?? show.meta.integration;
// The task's coordinator and PO actors from a `show --json` read, coordinators first; an older ledger has no roles.
const rolesOf = (show) => (show.roles ? [...show.roles.coordinator.actors, ...show.roles.po.actors] : [show.meta.coordinator, show.meta.po, ...(show.coordinators ?? [])]).filter((r) => r && r !== 'pool:agents');
// The coordinator and PO a refusal names: the holders in force, or the task's fields where an older release's script
// gives no roles (DH-2767).
export const leadsText = ({ roles, meta }) => `coordinator (${(roles ? roles.coordinator.holder : meta?.coordinator) || 'none'}) or PO (${(roles ? roles.po.holder : meta?.po) || 'none'})`;

// A shared file of a release, or null where the release does not have it. Throws for a folder that is not whole and lacks it: a
// default would then stand in for a value the release may set.
const releaseFile = (project, release, name) => {
  const dir = releasePath(project, release), file = sharedWorkflowFile(dir, name);
  return releaseHas(dir, file) ? file : null;
};

export const checksOf = (project, release) => {
  const file = releaseFile(project, release, 'checks.json');
  return file ? readJson(file) : {};
};

// Older releases have no map. A damaged one must never silently restore inherited settings.
function omissionsOf(project, release) {
  const dir = releasePath(project, release), shared = sharedWorkflowFile(dir, '');
  const file = path.join(shared, 'host-check-omit-env.json');
  let hostCheckOmitEnv;
  const there = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!there) return void requireWhole(dir, file);
  try {
    hostCheckOmitEnv = readJson(file);
  } catch {
    throw new Error(`release ${release}: cannot read hostCheckOmitEnv`);
  }
  validateHostCheckOmitEnv({
    hostCheckOmitEnv, checks: checksOf(project, release), checkTiers: readJson(path.join(shared, 'check-tiers.json'), null),
  }, message => { throw new Error(`release ${release}: ${message}`); });
  if (Object.keys(hostCheckOmitEnv).length) return hostCheckOmitEnv;
}

export const setupOf = (project, release) => {
  const file = releaseFile(project, release, 'check-setup.json');
  if (!file) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? false; } catch { return false; }
};
// DH-1137: the environment a release built with "lfs": { "runs": "pointers" } adds to its run and host-check processes, so
// Git LFS leaves pointer files in their worktrees; {} for any other release, which keeps an inherited GIT_LFS_SKIP_SMUDGE.
// `release` is null in a project without one.
export const lfsEnv = (project, release) => {
  if (!release) return {};
  const dir = releasePath(project, release), file = sharedWorkflowFile(dir, 'lfs.json');
  let setting;
  try { setting = readJson(file); } catch { requireWhole(dir, file, 'cannot be read'); }
  return setting?.runs === 'pointers' ? { GIT_LFS_SKIP_SMUDGE: '1' } : {};
};
// The environment of a run's Archon process and of host checks and their worktrees: `base` with the release's lfs
// variable and, on Windows, the process-scoped core.longpaths=true (DH-1551), added even when the lfs.json of a whole
// release cannot be read.
// A pointers release also gets checkout.workers=0 after it, so large worktrees check out on every core (DH-1554); a value
// the base or a Git config the project reads already sets is kept, and no Git config file is written.
// Any other release promises the content, so a skip in the Git settings (`git lfs install --skip-smudge` writes --skip into
// both filter commands) is set aside by the same commands without it (DH-2682); GIT_LFS_SKIP_SMUDGE in the base still skips.
export const runGitEnv = (project, release, base = process.env, platform = process.platform) => {
  const lfs = lfsEnv(project, release);
  let env = { ...withLongPaths(base, platform), ...lfs };
  delete env.CLAUDE_PROJECT_DIR;
  if (!lfs.GIT_LFS_SKIP_SMUDGE) {
    for (const key of ['filter.lfs.smudge', 'filter.lfs.process']) {
      const command = run('git', ['config', '--get', key], { cwd: project, env: base, allowFail: true }).stdout.trim();
      const content = command.replace(/\s+--skip(?=\s|$)/g, '');
      if (content !== command) env = withConfigEntry(env, key, content);
    }
    return env;
  }
  if (inherited(base, 'checkout.workers') !== undefined) return env;
  if (run('git', ['config', '--get', 'checkout.workers'], { cwd: project, env: base, allowFail: true }).ok) return env;
  return withConfigEntry(env, 'checkout.workers', '0');
};
export const validSetup = (v) => v === null || (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.trim()));

// The run message Archon records for a launch; gate.mjs parses the same shape. The optional suffix is percent-encoded,
// so the field stays one token. The launch actor is in it, so the run itself says who launched it, whatever the
// journal holds.
const runMessage = ({ task, target, reviewed, launch, actor, suffix = '' }) => `${task} target=${target} reviewed=${reviewed} launch=${launch}${suffix ? ` suffix=${encodeURIComponent(suffix)}` : ''} actor=${actor}`;
const messageActor = (message) => message.match(/ actor=(\S+)$/)?.[1] ?? null;

// --- launch ---

// Every launch check, then the journal, written before Archon starts; the per-task lock makes check and reservation one step.
export function launchIntegrate(project, { task, actor, noWorktree, listRuns, preflight = false }) {
  if (!task) throw new Refusal('no-task', `${INTEGRATE} needs --task`);
  if (!ACTOR.test(actor ?? '')) throw new Refusal('not-authorized', 'name the task coordinator or PO with --as <host>:<name>');
  if (noWorktree) throw new Refusal('no-worktree', `${INTEGRATE} runs only in an isolated worktree; drop --no-worktree`);
  const check = () => {
    const show = freshRead(project, ['show', task, '--json'], throwRefusal);
    const { meta, derived: d } = show;
    const integration = integrationOf(show);
    const roles = rolesOf(show);
    if (actor === 'pool:agents' || !roles.includes(actor)) throw new Refusal('not-authorized', `${actor} is not the ${leadsText(show)} of ${task}`);
    if (d.stage !== 'VERIFY') throw new Refusal('wrong-stage', `${task} is at ${d.stage}, not VERIFY`);
    if (d.fastLane && !d.fastLane.eligible) throw new Refusal('fast-lane-ineligible', `${d.fastLane.reason}; use hb task fast-lane ${task} --full --as <coordinator-or-po> and hb deliver ${task} for the full route`);
    const pinned = facts(show);
    if (!pinned.claimBaseline) throw new Refusal('no-claim-baseline', `${task} has no claim baseline`);
    // Refresh merges that keep the reviewed patch cover the head; the reviewed head is still what is merged (DH-1103).
    if (!d.reviewedHead || (d.reviewedHead !== d.inputs?.taskBranch && d.inputs?.refreshMerges?.[0] !== d.inputs?.taskBranch)) throw new Refusal('reviewed-head-mismatch', `the reviewed head ${d.reviewedHead ?? 'none'} is not the task branch head ${d.inputs?.taskBranch ?? 'none'}`);
    if (!integration) throw new Refusal('no-integration', `${task} has no integration branch`);
    // The target lives on the workflow route: origin, or the private remote a project names in workflowRemote (DH-1075).
    const route = runRoute(project);
    const fetched = fetchBranch(project, integration, route);
    if (!fetched.ref) throw new Refusal('no-origin-target', `${fetched.invalid ? `${integration} is not a valid refs/heads/ name` : `${route.alias} has no readable ${integration}`}${fetched.error ? `: ${fetched.error}` : ''}`);
    const open = journals(project).find((x) => x.j.task === task && blocking(x.j));
    // An unbound journal, also one a signal stopped, blocks new launches until its run is identified or it is closed.
    const stuck = open && !open.j.run ? `; recover it with ${recoverCommand(open.j)}`
      : open ? `; finish it with hb run --check ${open.j.run} --as ${open.j.actor}${open.j.refusal && PHASES.includes(open.j.refusal.from) && PHASES.indexOf(open.j.refusal.from) < PHASES.indexOf('intent') ? `, or close the refused attempt with hb run --check ${open.j.run} --as ${open.j.actor} --close` : ''}` : '';
    if (open) throw new Refusal('run-unfinished', `${task} has an unfinished integration ${open.j.run ?? open.j.launch} at ${open.j.phase}${open.j.refusal ? ` (${open.j.refusal.code})` : ''}${stuck}`, open.file);
    const active = (listRuns().runs ?? []).filter((r) => currentWorkflow(r.workflow_name) === INTEGRATE && UNFINISHED_RUN.includes(r.status) && String(r.user_message ?? '').trim().split(' ')[0] === task);
    if (active.length) throw new Refusal('run-unfinished', `Archon has an unfinished ${INTEGRATE} run for ${task}: ${active.map((r) => r.id).join(', ')}`);
    const target = rev(project, fetched.ref);
    const release = readActive(project).release;
    // A pin the task's own change moves to a tool version this machine lacks: landing never downloads (DH-1901).
    const waits = toolWaits(project, { target, head: d.reviewedHead, release: readJson(path.join(releasePath(project, release), 'release.json'), null) });
    if (waits.length) throw new Refusal('tool-not-installed', `${task}: ${waits.map(toolWaitLine).join('; ')}; launch again once it is installed`);
    const checks = checksOf(project, release);
    const hostCheckOmitEnv = omissionsOf(project, release);
    const checkSetup = setupOf(project, release);
    if (!validSetup(checkSetup)) throw new Refusal('no-checks', `release ${release} has malformed checkSetup`);
    if (!Object.keys(checks).length) throw new Refusal('no-checks', `release ${release} configures no checks, so the host has nothing to re-run before it updates ${integration}; ${NO_CHECK_FINISHED}`);
    const suffix = mergeSuffix(project, target);
    if (!suffix.ok) throw new Refusal('bad-merge-suffix', suffix.reason);
    const guarded = protectedTarget(project, target, integration, task, route.alias);
    if (!guarded.ok) throw new Refusal('protected-target', guarded.reason);
    // Another open task's reviewed code inside this one is refused before the run (DH-2836); an answer that cannot be read
    // now does not stop the launch, because the host asks again before it pushes.
    let carried = [];
    try { carried = freshRead(project, ['integration-check', task, '--base', target, '--head', d.reviewedHead, '--json'], throwRefusal).carried ?? []; } catch { /* asked again at the finish */ }
    if (carried.length) throw new Refusal('range-differs', `${task} cannot land yet: ${carried.map((c) => c.reason).join('; ')}`);
    // Only the lane can give a new file the next number, so a number that comes too late is refused here (DH-2869).
    const late = lateNumber(project, sequencesAt(project, show.ledger), target, d.reviewedHead);
    if (late) throw new Refusal('range-differs', `${task} cannot land alone: it adds ${late.file}, and ${integration} already holds ${late.last} in ${late.folder}; hb lane prep ${task} gives the new file the next number, and the changed merge then needs an independent recheck`);
    if (preflight) return null;
    const launch = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const j = {
      v: 1, launch, run: null, message: runMessage({ task, target, reviewed: d.reviewedHead, launch, actor, suffix: suffix.suffix }), actor, task, ...pinned,
      ledger: show.ledger, integration, route: routeId(route), target, release, workflow: INTEGRATE, checks, checkSetup, fastLaneDigest: d.fastLane?.digest ?? null,
      ...(hostCheckOmitEnv && { hostCheckOmitEnv }),
      ...(suffix.suffix && { mergeSuffix: suffix.suffix }),
      base: `hb/integrate-base/${launch}`, permissionAtLaunch: permission(project, target, integration, actor),
      phase: 'launching', refusal: null, candidate: null, evidence: null, hostChecks: [], intent: null, pushProof: null, reconciled: false, receipt: null, at: now(),
    };
    const file = fileOf(project, launch);
    writeJsonAtomic(file, j);
    const branched = git(project, 'branch', j.base, target);
    if (!branched.ok) {
      fs.rmSync(file, { force: true });
      throw new Refusal('base-failed', `cannot create ${j.base}: ${branched.stderr.trim()}`);
    }
    return { ...j, file };
  };
  return preflight ? check() : withLock(path.join(lockDir(project), `task-${sha256(task).slice(0, 16)}.lock`), check);
}

// Bind as soon as Archon names the run; its base remains until the run has ended (dropBase).
export function bindLaunch(project, launch, runId) {
  if (!/^[\w-]+$/.test(runId ?? '') || !/^[\w-]+$/.test(launch.launch ?? '')) throw new Refusal('ambiguous-launch', 'invalid launch or run id');
  const from = fileOf(project, launch.launch);
  const to = fileOf(project, runId);
  if (!exists(from)) {
    if (exists(to) && readJson(to).launch === launch.launch) return to;
    throw new Refusal('no-journal', `no unbound journal for launch ${launch.launch}`);
  }
  if (exists(to)) throw new Refusal('ambiguous-launch', `run ${runId} already has a journal`);
  const j = readJson(from);
  writeJsonAtomic(from, { ...j, run: runId, phase: 'running' });
  fs.renameSync(from, to);
  return to;
}

// Recovery binds only a unique exact-message match. A whole list without one closes a launch older than NEVER_STARTED_MS:
// a run that still appears later has no journal, so it lands nothing. `listRuns(limit)` answers the newest `limit` runs.
export function recoverLaunch(project, launchId, actor, listRuns) {
  if (!/^[\w-]+$/.test(launchId ?? '')) throw new Refusal('no-journal', 'invalid launch id');
  const file = fileOf(project, launchId);
  if (!exists(file)) throw new Refusal('no-journal', `no unbound journal for ${launchId}`);
  const initial = readJson(file);
  return withLock(path.join(lockDir(project), `task-${sha256(initial.task).slice(0, 16)}.lock`), () => {
    if (!exists(file)) throw new Refusal('no-journal', `launch ${launchId} was already bound`);
    const j = readJson(file);
    if (actor !== j.actor) throw new Refusal('wrong-actor', `only ${j.actor} may recover launch ${launchId}`);
    let listing;
    for (let limit = 1000; limit <= 100000; limit *= 10) {
      listing = listRuns(limit);
      if (!(listing?.total > listing?.runs?.length) || listing.runs.length < limit) break;
    }
    const why = listing?.refused ? `: ${listing.refused}` : '';
    if (!Array.isArray(listing?.runs)) throw new Refusal('ambiguous-launch', `Archon did not return a run list${why}`);
    const matches = listing.runs.filter((r) => currentWorkflow(r.workflow_name) === INTEGRATE && String(r.user_message ?? '').trim() === j.message);
    if (matches.length === 1) return { launch: launchId, run: matches[0].id, journal: bindLaunch(project, j, matches[0].id) };
    const pending = `${matches.length} runs match launch ${launchId}; its journal remains pending`;
    const free = Date.parse(j.at) + NEVER_STARTED_MS;
    if (matches.length || Number.isNaN(free)) throw new Refusal('ambiguous-launch', pending);
    if (Date.now() <= free) {
      const retryAt = new Date(free).toISOString();
      throw Object.assign(new Refusal('ambiguous-launch', `${pending}: its run may still start. After ${retryAt} hb deliver ${j.task} --as ${j.actor} closes the launch and lands the task`), { retryAt });
    }
    if (listing.scopeFallback || listing.total !== listing.runs.length) throw new Refusal('ambiguous-launch', `${pending}: Archon's run list is not complete${why}`);
    git(project, 'branch', '-D', j.base);
    fs.rmSync(file, { force: true });
    return { launch: launchId, run: null, message: `launch ${launchId} never became a run in ${NEVER_STARTED_MS / 60000} minutes; its journal and base branch are removed`, nextAction: `hb deliver ${j.task} --as ${j.actor}` };
  });
}

// Bind a named run, remove a launch proven not to have started, or retain an ambiguous launch.
export function settleLaunch(project, launch, runId, count, notStarted = false) {
  const file = fileOf(project, launch.launch);
  if (runId) return bindLaunch(project, launch, runId);
  const j = readJson(file);
  if (notStarted) {
    fs.rmSync(file, { force: true });
    git(project, 'branch', '-D', j.base);
    throw new Refusal('no-run', `Archon started no ${INTEGRATE} run with this launch's message; nothing to finish`);
  }
  refuse('ambiguous-launch', `${count} new ${INTEGRATE} runs carry this launch's message; check Archon, then use ${recoverCommand(j)}`, { file, j });
}

// After a signal: a named run is bound, and closed only when `status` shows that it has ended; until then, and without a
// status, hb run --check finishes or closes it later. A run never named is kept for a person.
export function cancelLaunch(project, launch, runId, status) {
  if (!runId) {
    const file = fileOf(project, launch.launch);
    const j = readJson(file);
    mark('ambiguous-launch', `stopped before Archon named the run; use ${recoverCommand(j)} after checking Archon`, { file, j });
    return;
  }
  const file = bindLaunch(project, launch, runId);
  if (!status || UNFINISHED_RUN.includes(status)) return;
  const j = readJson(file);
  dropBase(project, j, status);
  mark('run-failed', `run ${runId} was cancelled`, { file, j });
}

// The journal of a run, or the launch journal whose message Archon recorded for it, bound now.
function loadJournal(project, runId, message) {
  const file = fileOf(project, runId);
  if (exists(file)) return { file, j: readJson(file) };
  const launch = journals(project).find((x) => !x.j.run && x.j.message === message && x.j.phase !== 'refused');
  if (!launch) throw new Refusal('no-journal', `no integration journal names run ${runId}; only a run started by hb run ${INTEGRATE} can finish`);
  return { file: bindLaunch(project, launch.j, runId), j: readJson(fileOf(project, runId)) };
}

// Archon may cut the workspace from the base branch long after it named the run, so only an ended run loses it (DH-2711).
const dropBase = (project, j, status) => { if (j.base && status && !UNFINISHED_RUN.includes(status)) git(project, 'branch', '-D', j.base); };

// --- finish ---

// DH-2278: Git reads of the run's worktree allow long paths on Windows, as runs (DH-1551) and hb clean (DH-2243) do: a
// deep worktree read without them lists every file past 260 characters as deleted.
const wtGit = (wt, platform, ...args) => run('git', args, { cwd: wt, allowFail: true, env: withLongPaths(process.env, platform) });

// Why the run's worktree is not clean, from its git status result, or null when it is clean.
export function dirtText(wt, st) {
  if (!st.stdout.trim()) return null;
  if (/file ?name too long/i.test(st.stderr)) return `the run's worktree ${wt} is not clean: Git could not open paths that are too long (Filename too long); allow long paths in Windows, or set core.longpaths=true in the project's Git config`;
  return `the run's worktree ${wt} is not clean`;
}

// The candidate the run left, accepted only as the exact merge of the pinned target and reviewed head.
export function acceptCandidate(project, at, wt, platform = process.platform) {
  const { j } = at;
  const fail = (code, message) => refuse(code, message, at);
  // Before a candidate is pinned the run's worktree must hold it; once pinned, it is re-proven from git alone, so the
  // worktree may be gone. Both the ref and the worktree must still hold the pinned candidate.
  const live = !!wt && exists(wt);
  if (!live && !j.candidate) fail('candidate-dirty', `the run's worktree ${wt} is gone and no candidate is pinned`);
  const head = live ? wtGit(wt, platform, 'rev-parse', '-q', '--verify', 'HEAD^{commit}').stdout.trim() || null : j.candidate;
  const ref = rev(project, `refs/hb/integrate/${j.run}`);
  if (j.candidate && (head !== j.candidate || ref !== j.candidate)) fail('candidate-changed', `the candidate was ${j.candidate}; the worktree holds ${head ?? 'none'} and refs/hb/integrate/${j.run} ${ref ?? 'none'}`);
  const dirt = live && dirtText(wt, wtGit(wt, platform, 'status', '--porcelain'));
  if (dirt) fail('candidate-dirty', dirt);
  if (head === j.target || isAncestor(project, j.reviewedHead, j.target)) fail('already-integrated', `${j.integration} at ${j.target.slice(0, 12)} already contains ${j.reviewedHead.slice(0, 12)}`);
  if (head === j.reviewedHead) fail('fast-forward', `the candidate is the reviewed head itself, not a merge`);
  const parents = git(project, 'rev-list', '--parents', '-n', '1', head).stdout.trim().split(' ').slice(1);
  if (parents.join(' ') !== `${j.target} ${j.reviewedHead}`) fail('candidate-parents', `the candidate ${head.slice(0, 12)} has parents ${parents.map((p) => p.slice(0, 12)).join(' ') || 'none'}, not the pinned target and the reviewed head`);
  const merged = git(project, 'merge-tree', '--write-tree', j.target, j.reviewedHead);
  const tree = git(project, 'rev-parse', `${head}^{tree}`).stdout.trim();
  if (!merged.ok || merged.stdout.split('\n')[0].trim() !== tree) fail('candidate-tree', `the candidate tree ${tree} is not git merge-tree's result for the pinned target and the reviewed head`);
  git(project, 'update-ref', `refs/hb/integrate/${j.run}`, head);
  return head;
}

// The host's record of the verification that accepted the candidate. It is written before the candidate is pinned; the
// journal keeps its digest, and a later finish, possibly with the run's worktree gone, needs both to agree and to name
// this run and candidate. Anyone who can write the state folder can change both, so this guards against loss and accidents.
const evidenceFile = (project, run) => path.join(dir(project), 'evidence', `${run}.json`);
function writeEvidence(project, at, record, candidate) {
  const { j } = at;
  const text = `${JSON.stringify({ run: j.run, candidate, target: j.target, reviewedHead: j.reviewedHead, verdict: record.verdict, gates: record.gates, problems: record.problems, at: now() }, null, 2)}\n`;
  const file = evidenceFile(project, j.run);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text);
  replaceFile(`${file}.tmp`, file);
  return sha256(text);
}
// The evidence the journal pins, or null when the file is missing, changed, or names another run or candidate.
function evidenceOf(project, j) {
  let text = null;
  try { text = fs.readFileSync(evidenceFile(project, j.run), 'utf8'); } catch { /* missing: null below */ }
  if (text === null || sha256(text) !== j.evidence) return null;
  const ev = JSON.parse(text);
  return ev.run === j.run && ev.candidate === j.candidate && ev.verdict === 'passed' ? ev : null;
}

// Test hook, like HB_TEST_INTEGRATE_CRASH: HB_TEST_INTEGRATE_HOOK_<POINT> runs a shell command at that step of a finish,
// so a test can change a task fact at an exact point.
const hook = (point, cwd) => {
  const cmd = process.env[`HB_TEST_INTEGRATE_HOOK_${point.toUpperCase().replaceAll('-', '_')}`];
  if (cmd) spawnSync(cmd, { shell: true, cwd, stdio: 'ignore', windowsHide: true });
};

// A host-verified source run can supply checks only for the reviewed tree and the same execution contract. A completed
// final gate proves a full-tier pass either by the key-and-log chain of a result it reused, or by the bare key it printed
// for a full-tier pass it ran itself (DH-1026); every other shape runs the host checks. Under a pinned checkSetup every
// record must carry one identical successful proof of that setup whose retained log still hashes to it (DH-1576).
export function integrationReuse(record, { tree, head, release, checks, tiers = null, execution, checkSetup = null, readable = (file) => { try { fs.accessSync(file, fs.constants.R_OK); return fs.statSync(file).isFile(); } catch { return false; } }, digest = (file) => { try { return sha256(fs.readFileSync(file)); } catch { return null; } } }) {
  if (tiers && JSON.stringify(tiers.full) !== JSON.stringify(checks)) return null;
  const list = Object.entries(checks ?? {}), key = checksKey(tree, tiers ? { tier: 'full', contract: tiers } : checks, release);
  // Workflow gates inherit the shell. Their passes cannot prove a host-only omission.
  if (!execution || list.some(([name]) => Object.hasOwn(execution.hostCheckOmitEnv ?? {}, name))) return null;
  if (record?.verdict !== 'passed' || record.provenance?.release !== release || record.nodes?.['final-gate'] !== 'completed' || !list.length || !Array.isArray(record.checks) || record.checks.length !== list.length) return null;
  const lines = String(record.outputs?.['final-gate'] ?? '').split(/\r?\n/);
  const chain = lines.some((line) => line.startsWith(`checks key ${key} reused from `));
  // A fresh pass is the final gate's own full-tier result for this tree; the chain's records must not stand in for it.
  const fresh = !chain && lines.some((line) => line === `checks key ${key}`);
  if (!fresh && !chain) return null;
  if (!record.checks.every((c, i) => c.name === list[i][0] && c.wholeSuiteOwed !== true && JSON.stringify(c.command) === JSON.stringify(list[i][1]) && c.exitCode === 0 && c.reused === chain && (!fresh || c.step === 'final-gate') && !c.timedOut && c.head === head && c.tree === tree && c.key === key && ['node', 'platform', 'arch', 'limitSeconds'].every((k) => c.execution?.[k] === execution[k]) && readable(c.log))) return null;
  const proof = record.checks[0].setup;
  if (checkSetup && (!proof || JSON.stringify(proof.command) !== JSON.stringify(checkSetup) || proof.exitCode !== 0 || proof.timedOut !== false
    || typeof proof.log !== 'string' || typeof proof.outputSha256 !== 'string' || !record.checks.every((c) => JSON.stringify(c.setup) === JSON.stringify(proof))
    || digest(proof.log) !== proof.outputSha256)) return null;
  // Named sourceSetup, not setup, so keptPass and keptSetup never take it for a host setup record.
  const sourceSetup = checkSetup ? { sourceSetup: { command: proof.command, outputSha256: proof.outputSha256, log: proof.log } } : {};
  return record.checks.map((c) => ({ name: c.name, command: c.command, exitCode: 0, reused: true, sourceRun: record.run, sourceHead: head, tree, key, ...sourceSetup }));
}

// The `node` that runs the workflow gate and the project's checks: the one on PATH, whatever runs hb itself (DH-1119,
// DH-2692), read once per process. When it cannot be read the contract keeps hb's own version.
let pathNode;
const nodeVersion = () => {
  if (pathNode === undefined) {
    const r = spawnSync('node', ['--version'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    pathNode = r.status === 0 && /^v\d+\.\d+\.\d+\S*$/.test(r.stdout.trim()) ? r.stdout.trim() : null;
  }
  return pathNode ?? process.version;
};

// The release's check limit in seconds, by the check-limit.json/test-budget.json rule; null when it is not a positive number.
export function checkLimit(project, release) {
  const limitFile = releaseFile(project, release, 'check-limit.json');
  const budget = readJson(sharedWorkflowFile(releasePath(project, release), 'test-budget.json'), {});
  const seconds = limitFile ? readJson(limitFile).seconds : Math.max(3600, 15 * (Number.isFinite(budget.suiteSeconds) && budget.suiteSeconds > 0 ? budget.suiteSeconds : 0));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

// The release's silent time for one named check in seconds, or null (DH-2909); a release without checkQuietSeconds has none.
export function quietLimit(project, release, name) {
  const file = releaseFile(project, release, 'check-limit.json');
  const { quiet } = file ? readJson(file) : {};
  const seconds = quiet && typeof quiet === 'object' ? Object.hasOwn(quiet, name) && quiet[name] : quiet;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

// Acceptance commands also use the runtime and limit, without any landing policy.
export function checkExecution(project, release) {
  const limitSeconds = checkLimit(project, release);
  return limitSeconds === null ? null : { node: nodeVersion(), platform: process.platform, arch: process.arch, limitSeconds };
}

export function landingExecution(project, release) {
  const runtime = checkExecution(project, release);
  const hostCheckOmitEnv = omissionsOf(project, release);
  return runtime && hostCheckOmitEnv ? { ...runtime, hostCheckOmitEnv } : runtime;
}

// The one-minute load a check ran under, for its failure text (DH-1452): one decimal, none when the record holds none.
export const atLoad = (n) => (Number.isFinite(n) ? ` at load ${Math.round(n * 10) / 10}` : '');

// DH-3148: a check whose command hides its test runner's exit code (`npm test | tee log`) names the failed file and the way to accept it.
export const hiddenFailureSaid = (file) => `reported success (exit code 0) although ${file} failed in it (to accept a known failure: hb guide checks#accept-a-known-failure)`;

// The check-failed refusal text: each failed check with its exit, the limit it ran past (DH-2693) or how long it stood still (DH-2909), its load and, from onTarget, a failure the target shares.
export const checkFailedMessage = (failed, onTarget = () => '') => `check ${failed.map((c) => `${c.name} ${c.quiet ? stoodStill(c.quiet) : c.timedOut ? `timed out after ${c.execution.limitSeconds} s` : c.hiddenFailure ? hiddenFailureSaid(c.hiddenFailure) : `exited ${c.exitCode}`}${atLoad(c.loadAverage)}${onTarget(c)}`).join(', ')}`;

// One host check's record, written identically into the integration journal and the verify receipt (DH-678).
export const hostCheckRecord = (fields) => ({
  name: fields.name, command: fields.command, candidate: fields.candidate, exitCode: fields.exitCode, ...(fields.timedOut && { timedOut: true }), ...(fields.quiet && { quiet: fields.quiet }),
  durationMs: fields.durationMs, loadAverage: fields.loadAverage, outputSha256: fields.outputSha256,
  output: fields.output, execution: fields.execution, ...(fields.setup && { setup: fields.setup }),
  ...(fields.timing && { timing: fields.timing }),
});

// A reviewed run's completed final-gate full-tier result for the candidate tree, for any task (DH-1026); null runs the
// host checks. The review, task and release pins below hold a fast-lane task to the same evidence. A reviewed build that
// is not reused is named with one fixed reason (DH-2737), by console.error because a finish may run outside withProgress;
// `quiet` leaves that line out. hb lane asks the same rule for a lane of one task (DH-2738).
export function sourceChecks(project, j, candidate, { quiet = false, execution } = {}) {
  let why = null;
  try {
    const release = releasePath(project, j.release);
    const shared = sharedWorkflowFile(release, '');
    const tiersFile = path.join(shared, 'check-tiers.json');
    const tiers = exists(tiersFile) ? readJson(tiersFile) : null;
    const tree = git(project, 'rev-parse', `${candidate}^{tree}`).stdout.trim();
    const sameFiles = tree && tree === git(project, 'rev-parse', `${j.reviewedHead}^{tree}`).stdout.trim();
    const history = taskScript(project, ['history', '--task', j.task, '--json'], { env: { ...process.env, HB_FETCH_WINDOW: '0' } });
    for (const row of [...history.history].reverse().filter((r) => r.type === 'review')) {
      const value = git(project, 'show', `${history.ledger}:${row.receipt}`);
      if (!value.ok) continue;
      const review = JSON.parse(value.stdout);
      if (review.head !== j.reviewedHead || review.base !== j.batchBaseline || !review.run) continue;
      if (!sameFiles) { why = 'the files differ from the reviewed ones'; break; }
      why ??= 'the build holds no matching full pass';
      if (exists(tiersFile) && !tiers?.full) break;
      const record = verifyRun(project, review.run, 'hornbook-task');
      if (!String(record.provenance?.task ?? '').startsWith(`Backlog task ${j.task} `)) continue;
      if (!record.workingPath) continue;
      // A passed build gives its worktree back, so a missing one leaves the decision to the check records.
      const wtHead = exists(record.workingPath) ? git(record.workingPath, 'rev-parse', 'HEAD') : null;
      if (wtHead && (!wtHead.ok || wtHead.stdout.trim() !== j.reviewedHead)) { why = "the build's worktree is not at the reviewed commit"; continue; }
      if (execution === undefined) execution = landingExecution(project, j.release);
      // Under checkSetup only records carrying the run's intact successful setup proof are reused (DH-1576).
      const reused = execution && integrationReuse(record, { tree, head: j.reviewedHead, release: j.release, checks: j.checks, tiers, execution, checkSetup: j.checkSetup ?? null });
      if (reused) return reused;
      break;
    }
  } catch { /* No trusted matching evidence: run the candidate checks. */ }
  if (why && !quiet) console.error(`hb: the reviewed build's checks run again: ${why}`);
  return null;
}

// The host check supervisor ships beside the builder's host files, so it exists in the host snapshot this runs from.
const HEAVY_RUN = path.join(builderRoot, 'components/backlog/lib/heavy-check-run.mjs');

// One host check, admitted to the shared heavy-check limit and run under a supervisor that outlives this host when it
// is killed (DH-636). Admission waits before the check starts, so the wait is outside the recorded duration; the load
// is sampled by the supervisor immediately before the check starts.
// DH-1167: the holder's own wait for this admission, kept apart from the check's time. null when the limit is off; a wait that
// ran out keeps its elapsed time without a slot; unmeasured when storage failed at once.
// shortcut: the rule is also written in components/workflows/.shared/gate.mjs; upgrade: one shared module when heavy-checks.mjs may change.
const admissionOf = (holder) => holder.slot !== null ? { state: 'measured', ms: holder.waitedMs }
  : !holder.fallback ? null : holder.waitedMs > 0 ? { state: 'timed-out', ms: holder.waitedMs } : { state: 'unmeasured', ms: null };

// True while the slot file still names this holder, as the supervisor's own test reads it.
function holds(holder) {
  try {
    const meta = JSON.parse(fs.readFileSync(holder.file, 'utf8'));
    return meta.pid === holder.pid && meta.start === holder.start && (meta.custody ?? null) === holder.custody;
  } catch { return false; }
}

// The environment that names a run admitted under `holder`'s slot, with its custody token unless the supervisor noted a
// failed registration; {} when the slot is not held. Shared with hb lane check's own test files (DH-1895).
export const admittedEnv = (holder, note = null) => holds(holder) ? { [ADMITTED_ENV]: '1', ...(!note && holder.custody && { [CUSTODY_ENV]: holder.custody }) } : {};

// DH-1666: `then(result, admitted)`, when given, runs before the slot is given back, so a settle step's reruns and bisect
// run under the slot the check held: `admitted` is the environment that names them admitted (and, where the check's
// custody registered, carries its custody token), or {} when no slot is held.
// DH-1797: with `slot`, a holder the caller already took, the check runs under it and neither takes nor gives back a
// slot; `wait` says whether this check's result carries that admission's wait. A failed version-2 registration under it
// marks the holder `kept`, so the caller leaves the slot for a contender as this function does with its own.
// DH-2693: with `limitSeconds` the supervisor ends a check that runs longer; the result then says timedOut and never passes.
// DH-2909: with `quietSeconds` it ends one that prints nothing for that long too; `quiet` then holds the seconds and the
// text of the picture the supervisor left beside the handoff, null when it could not.
export function runHostCheck(command, { cwd, project, run, env = process.env, name, hostCheckOmitEnv, slot = null, wait: withWait = true, watch, limitSeconds, quietSeconds, kind = 'landing', then = (result) => result }) {
  dropBacklog();
  const holder = slot ?? acquireHeavyCheckSync({ project, run, env, kind });
  const wait = withWait ? admissionOf(holder) : null;
  const releaseOwn = () => { if (!slot) holder.releaseSync(); };
  const file = path.join(os.tmpdir(), `hb-heavy-${process.pid}-${randomBytes(6).toString('hex')}`);
  const handoff = `${file}.json`, pictureFile = `${handoff}.quiet`;
  const monitor = watch && process.platform === 'linux' ? JSON.stringify({
    ...watch, project, run, module: pathToFileURL(path.join(builderRoot, 'src/lane-failure-watch.mjs')).href,
  }) : '';
  const t = performance.now();
  let status = 1;
  try {
    // Admission used the original environment. The supervisor also hands this copy to live retries.
    env = hostCheckEnv(env, hostCheckOmitEnv, name);
    if (process.platform === 'linux') {
      env = { ...env };
      delete env[CUSTODY_ENV];
    }
    const fd = fs.openSync(file, 'w+'); // readable too: the picture shows the end of the output
    try {
      const held = holder.file ? JSON.stringify({ pid: holder.pid, start: holder.start, slot: holder.slot, custody: holder.custody }) : '';
      // The supervisor leads the check's process group, so the identity the slot records names the whole tree even
      // after this host is killed (DH-636).
      const res = spawnSync(process.execPath, [HEAVY_RUN, holder.file ?? '', held, handoff, command, monitor, String(limitSeconds ?? ''), String(quietSeconds ?? '')], { cwd, stdio: ['ignore', fd, fd], env, ...startEnv(env), windowsHide: true, detached: process.platform !== 'win32' });
      status = res.status ?? 1;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    status = 1;
  }
  const durationMs = Math.round(performance.now() - t);
  let bytes;
  try { bytes = fs.readFileSync(file); } catch (error) { releaseOwn(); throw error; }
  let progress;
  let loadAverage = null;
  let note = null;
  let timedOut = false, quiet = null;
  try {
    const sample = JSON.parse(fs.readFileSync(handoff, 'utf8'));
    if (monitor) progress = sample;
    if (Number.isFinite(sample?.loadAverage)) loadAverage = sample.loadAverage;
    if (typeof sample?.note === 'string' && sample.note) note = sample.note;
    timedOut = sample?.timedOut === true;
    if (sample?.quiet) quiet = { seconds: sample.quiet, text: exists(pictureFile) ? fs.readFileSync(pictureFile, 'utf8') : null };
  } catch { /* no sample: null, as when the platform reports none */ }
  fs.rmSync(file, { force: true });
  fs.rmSync(handoff, { force: true });
  fs.rmSync(pictureFile, { force: true });
  if (note) console.error(`heavy checks: ${note}`);
  if (timedOut) status ||= 1;
  const admitted = admittedEnv(holder, note);
  try {
    if (monitor && !note && !progress?.cleanupConfirmed) {
      status = 1;
      progress = { ...progress, cleanupConfirmed: false };
      if (slot) slot.kept = true;
    }
    return then({ ...(monitor && { progress }), exitCode: status, timedOut, quiet, durationMs, loadAverage, wait, outputSha256: sha256(bytes), output: bytes.toString('utf8'), outputBytes: bytes }, admitted);
  } finally {
    // A failed version-2 registration ran unmarked; leave any retained slot for a contender to verify.
    if (!note || !holder.custody) releaseOwn();
    else if (slot) slot.kept = true;
  }
}

// Setup has no originating check. Its proof covers the runtime and limit alone.
const setupExecution = ({ hostCheckOmitEnv, ...runtime }) => runtime;

// The existing bounded setup supervisor, also used by lane checks. Raw output travels with the check records.
export function keptHostSetup(project, run, { command, cwd, candidate, execution, env = process.env }) {
  dropBacklog();
  const t = performance.now(), folder = path.join(dir(project), 'host-checks', run);
  fs.mkdirSync(folder, { recursive: true });
  const id = randomBytes(16).toString('hex'), resultFile = path.join(path.dirname(cwd), `setup-${id}.json`);
  const ms = Math.max(1, Math.min(0x7fffffff, Math.ceil(execution.limitSeconds * 1000)));
  const res = runTimed(process.execPath, [path.join(builderRoot, 'src/setup-supervisor.mjs'), resultFile, String(ms), ...command], { cwd, encoding: 'utf8', maxBuffer: 1 << 28, env, ...startEnv(env) });
  const result = readJson(resultFile, null), output = stateRel(project, `integration/host-checks/${run}/${id}.log`);
  const bytes = Buffer.from(`${res.stdout ?? ''}${res.stderr ?? ''}`);
  fs.writeFileSync(path.join(project, output), bytes, { flag: 'wx' });
  const setup = { command, candidate, execution: setupExecution(execution), exitCode: res.error ? 1 : result?.status ?? 1, timedOut: result?.timedOut === true, cleanupConfirmed: result?.cleanupConfirmed === true, durationMs: Math.round(performance.now() - t), output, outputSha256: sha256(bytes) };
  fs.writeFileSync(path.join(folder, `${id}.json`), `${JSON.stringify(setup, null, 2)}\n`, { flag: 'wx' });
  if (setup.cleanupConfirmed) fs.rmSync(resultFile, { force: true });
  return setup;
}

// The path a kept host-check log may have: under the state folder in use, named by a random id.
const hostLog = (project, run) => new RegExp(`^${stateName(project).replace('.', '\\.')}/integration/host-checks/${run}/[0-9a-f]{32}\\.log$`);

// The supervisor decides command timeout; outer duration includes startup and evidence I/O.
export function keptSetup(project, run, setup, { command, candidate, execution }) {
  if (command === null) return !setup;
  if (!validSetup(command) || !setup || JSON.stringify(setup.command) !== JSON.stringify(command)
    || setup.candidate !== candidate || JSON.stringify(setup.execution) !== JSON.stringify(setupExecution(execution))
    || setup.exitCode !== 0 || setup.timedOut || setup.cleanupConfirmed !== true
    || !Number.isFinite(setup.durationMs) || setup.durationMs < 0
    || typeof setup.output !== 'string' || !hostLog(project, run).test(setup.output)) return false;
  try { return sha256(fs.readFileSync(path.join(project, setup.output))) === setup.outputSha256; } catch { return false; }
}

// Raw output kept under host-checks/<run>, named by a random id; returns the folder, the id and the output's path from the project.
export function keepOutput(project, run, bytes) {
  const folder = path.join(dir(project), 'host-checks', run);
  fs.mkdirSync(folder, { recursive: true });
  const id = randomBytes(16).toString('hex');
  const output = stateRel(project, `integration/host-checks/${run}/${id}.log`);
  fs.writeFileSync(path.join(project, output), bytes, { flag: 'wx' });
  return { folder, id, output };
}

// The release's singleTest command (DH-1000): an argv array with exactly one whole argument {test}; null when it has none or the file is unreadable.
export function singleTestOf(project, release) {
  try {
    const argv = readJson(sharedWorkflowFile(releasePath(project, release), 'check-tiers.json'), {}).singleTest;
    return Array.isArray(argv) && argv.every((x) => typeof x === 'string' && x.trim()) && argv.filter((x) => x === '{test}').length === 1 && !argv.some((x) => x !== '{test}' && x.includes('{test}')) ? argv : null;
  } catch { return null; }
}

// Pin absence too, so deleting both files cannot turn a planned quick check into a lint.
export function coverageDigest(results) {
  try {
    const digest = file => fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null;
    return sha256(JSON.stringify([digest(results), digest(results + '.expected')]));
  } catch { return null; }
}

// One host check run in `cwd` and kept: its raw output and its record are written under host-checks/<run>. `settle`, when
// given, sees the record of a check that failed and returns the final one (DH-1000); the record file is written once.
// DH-3148: a command that exits 0 failed too when a file's run alone during it did not pass or its results list names a failed
// file; such a record keeps the command's 0 as suiteExitCode and, when it stays failed, the file as hiddenFailure.
// DH-3151: without a readable final list, the one written during the run names that file. It never lets the check recover.
// It runs under the slot the check held, with the environment that names its own runs admitted (DH-1666).
// DH-1167: `timing` keeps the check's own identity, finish time, source, pinned release, tier and slot wait (and the results file
// of a lane suite) with the record. It is diagnostic, except that keptPass reads `tier` and `wholeSuite` of a lane's quick
// or afterFix record (DH-1455, DH-2341).
// DH-1797: `slot` and `wait` pass through to runHostCheck, for checks run under a slot their caller holds.
export function keptHostCheck(project, run, { name, command, cwd, candidate, execution, setup, env, settle, source = 'integration', release = null, tier = 'full', results = null, bindResults = false, slot = null, watch, wait = true }) {
  return runHostCheck(command, { cwd, project, run, env, name, hostCheckOmitEnv: execution?.hostCheckOmitEnv, slot, watch, wait, limitSeconds: execution?.limitSeconds, quietSeconds: release && quietLimit(project, release, name), then: ({ progress, exitCode, timedOut, quiet: silent, durationMs, loadAverage, wait, outputSha256, outputBytes }, admitted) => {
    const { folder, id, output } = keepOutput(project, run, outputBytes);
    const picture = silent?.text ? output.replace(/\.log$/, '.quiet.txt') : null, quiet = silent && { seconds: silent.seconds, picture };
    if (picture) fs.writeFileSync(path.join(project, picture), silent.text, { flag: 'wx' });
    const timing = { id: randomBytes(16).toString('hex'), at: now(), source, release, tier, ...(wait && { wait }), ...(results && { results: path.basename(results) }) };
    if (bindResults) timing.coverageDigest = coverageDigest(results);
    let record = hostCheckRecord({ name, command, candidate, execution, exitCode, timedOut, quiet, durationMs, loadAverage, outputSha256, output, setup, timing });
    const hidden = exitCode === 0 && (progress?.retries?.find(([, x]) => !x.passed)?.[0] ?? (resultsList(results) ?? (results && resultsList(`${results}.live`)))?.find((x) => x.status === 'failed')?.id);
    if (hidden) record = { ...record, exitCode: 1, suiteExitCode: 0 };
    if (record.exitCode !== 0 && settle) record = settle(record, admitted, progress);
    if (hidden && record.exitCode !== 0) record = { ...record, hiddenFailure: hidden };
    fs.writeFileSync(path.join(folder, `${id}.json`), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
    return record;
  } });
}

// Whether kept host-check records are a complete pass of `checks` at `candidate` under `execution` that can stand for a
// new run: the release still configures exactly these check commands, and there is one passed record per check, in
// order, each with its retained log still matching its recorded hash. It trusts what the host itself wrote into the
// project's git-ignored integration folder in the state folder: the records and the logs. A lane's quick or afterFix record
// marked `timing.wholeSuite` ran the whole of its check, so it stands for that check under its tier's command (DH-1455, DH-2341).
export function keptPass(project, run, records, { checks, candidate, release, execution }) {
  const list = Object.entries(checks ?? {});
  if (!list.length || !execution || !Array.isArray(records) || records.length !== list.length) return false;
  if (JSON.stringify(checksOf(project, release)) !== JSON.stringify(checks)) return false;
  const command = setupOf(project, release);
  if (!validSetup(command)) return false;
  return records.every((c, i) => c?.name === list[i][0]
    && (c.command === list[i][1] || (['quick', 'afterFix'].includes(c.timing?.tier) && c.timing.wholeSuite === true))
    && keptRecord(project, run, c, { command, candidate, execution }));
}

export function keptRecord(project, run, c, { command, candidate, execution }) {
  if (!keptSetup(project, run, c.setup, { command, candidate, execution })) return false;
  if (c.candidate !== candidate || c.exitCode !== 0 || JSON.stringify(c.execution) !== JSON.stringify(execution)) return false;
  if (typeof c.output !== 'string' || !hostLog(project, run).test(c.output)) return false;
  try { return sha256(fs.readFileSync(path.join(project, c.output))) === c.outputSha256; } catch { return false; }
}

// The release's checks, run by the host in a fresh detached worktree at the candidate.
function hostChecks(project, at, candidate, execution) {
  const { j } = at;
  if (!Object.keys(j.checks).length) refuse('no-checks', `release ${j.release} configures no checks; ${NO_CHECK_FINISHED}`, at);
  if (JSON.stringify(checksOf(project, j.release)) !== JSON.stringify(j.checks)) refuse('checks-altered', `the checks of release ${j.release} differ from the ones pinned at launch`, at);
  if (JSON.stringify(setupOf(project, j.release)) !== JSON.stringify(j.checkSetup ?? null)) refuse('checks-altered', `the check setup of release ${j.release} differs from the one pinned at launch`, at);
  const env = runGitEnv(project, j.release);
  const wt = path.join(markTempOwner(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-integrate-'))), 'wt');
  const added = run('git', ['worktree', 'add', '-q', '--detach', wt, candidate], { cwd: project, allowFail: true, env });
  if (!added.ok) refuse('check-failed', `cannot check out the candidate: ${added.stderr.trim()}`, at);
  let cleanupConfirmed = true;
  const target = { wt: undefined, cleanupConfirmed: true, ready: false };
  try {
    if (j.checkSetup) {
      cleanupConfirmed = false;
      j.hostSetup = integrationProgress('setup', () =>
        keptHostSetup(project, j.run, { command: j.checkSetup, cwd: wt, candidate, execution, env }));
      cleanupConfirmed = j.hostSetup.cleanupConfirmed;
      writeJsonAtomic(at.file, j);
      if (!cleanupConfirmed || j.hostSetup.exitCode !== 0 || j.hostSetup.timedOut) refuse('check-failed', `setup ${j.checkSetup.join(' ')} exited ${j.hostSetup.exitCode}${j.hostSetup.timedOut ? ` (timed out after ${execution.limitSeconds} s)` : ''}${cleanupConfirmed ? '' : `; process cleanup unconfirmed, worktree retained at ${wt}`}`, at);
    }
    // Each check gets its own results file under host-checks/<run>; a failed one whose failed test files all pass alone
    // through singleTest counts as passed, as in hb lane check (DH-1397). The rerun notes have no output channel here.
    const singleTest = singleTestOf(project, j.release), folder = path.resolve(dir(project), 'host-checks', j.run);
    // DH-1420: each file that still fails alone runs once alone at the pinned target, in a worktree made on first need. A
    // file the target lacks, a target that cannot run it or a pass there gives no failure; the verdict never reads it.
    // One that runs out of time ends these runs: the next file could take the whole time limit again. A crash is a failure there.
    const atTarget = (id, results, retryEnv) => {
      if (!run('git', ['cat-file', '-e', `${j.target}:${id}`], { cwd: project, allowFail: true }).ok) return null;
      if (target.wt === undefined) {
        const twt = path.join(markTempOwner(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-integrate-'))), 'wt');
        target.wt = run('git', ['worktree', 'add', '-q', '--detach', twt, j.target], { cwd: project, allowFail: true, env }).ok ? twt : null;
        if (!target.wt) fs.rmSync(path.dirname(twt), { recursive: true, force: true });
        if (target.wt && j.checkSetup) {
          target.cleanupConfirmed = false;
          // The target's setup is kept under host-checks/<run> but never replaces j.hostSetup, which keptPass reads.
          const setup = keptHostSetup(project, j.run, { command: j.checkSetup, cwd: target.wt, candidate: j.target, execution, env });
          target.cleanupConfirmed = setup.cleanupConfirmed;
          target.ready = setup.cleanupConfirmed && setup.exitCode === 0 && !setup.timedOut;
        } else target.ready = !!target.wt;
      }
      if (!target.ready) return null;
      const r = soloRun(project, j.run, id, { results, singleTest, cwd: target.wt, execution, keepOutput, env: retryEnv });
      if (r.timedOut) target.ready = false;
      return r.passed || r.timedOut || r.notStarted ? null : { id, target: j.target, durationMs: r.durationMs, output: r.output, outputSha256: r.outputSha256 };
    };
    return Object.entries(j.checks).map(([name, command], index) => {
      fs.mkdirSync(folder, { recursive: true });
      const results = path.join(folder, `results-${randomBytes(8).toString('hex')}.json`);
      const settle = (rec, admitted) => {
        let log;
        try { log = fs.readFileSync(path.join(project, rec.output), 'utf8'); } catch { return rec; }
        const retryEnv = hostCheckEnv({ ...env, ...admitted }, execution.hostCheckOmitEnv, name);
        const out = rerunAlone(project, j.run, rec, { results, singleTest, cwd: wt, execution, notes: [], log, keepOutput, env: retryEnv });
        // DH-3142: targetFailure is the first of them, for older readers.
        const targetFailures = (out.broken?.files ?? []).map(({ file }) => atTarget(file, results, retryEnv)).filter(Boolean);
        return targetFailures.length ? { ...out, targetFailure: targetFailures[0], targetFailures } : out;
      };
      return integrationProgress(`check ${index + 1}`, () => keptHostCheck(project, j.run, {
        name, command, cwd: wt, candidate, execution, setup: j.hostSetup,
        env: { ...env, HB_TEST_RESULTS: results }, release: j.release, results, settle,
      }));
    });
  } finally {
    for (const [w, confirmed] of [[wt, cleanupConfirmed], [target.wt, target.cleanupConfirmed]]) {
      if (!w || !confirmed) continue;
      git(project, 'worktree', 'remove', '--force', w);
      fs.rmSync(path.dirname(w), { recursive: true, force: true });
    }
  }
}

// The durable record of one push attempt. git writes the output of its own `git push` into this file, so the record
// survives this process being killed after the push. The name carries the attempt nonce that the intent recorded, so a
// record is bound to one run and one attempt; nothing else in the clone (a reflog entry, another push) can stand for it.
const ATTEMPT = /^[0-9a-f]{16}$/;
const attemptFile = (project, nonce) => path.join(dir(project), 'attempts', `${nonce}.push`);

// What one attempt's porcelain output proves: the integration ref moved from the pinned target to the candidate. Only a
// " " or "+" line for that exact update counts; "=" (already up to date), a rejection or an error proves nothing.
function pushProofOf(j, candidate, runId, nonce, text) {
  const dst = `refs/heads/${j.integration}`;
  const line = text.split('\n').map((l) => l.split('\t')).find((f) => f[1]?.endsWith(`:${dst}`));
  const m = line?.[2]?.match(/^([0-9a-f]+)\.\.\.?([0-9a-f]+)/);
  if ([' ', '+'].includes(line?.[0]) && m && j.target.startsWith(m[1]) && candidate.startsWith(m[2])) {
    return { proof: { run: runId, attempt: nonce, at: now(), from: j.target, to: candidate, out: line.join('\t') } };
  }
  return { flag: line?.[0] ?? null, out: line?.join('\t') ?? null };
}

// Runs this run's push of the candidate, with its output written to the attempt's own file. `j` gives the integration
// branch and the pinned target; a lane passes its own. One atomic push to the route's remote moves the target and the
// ledger fence together: origin, or the verified private remote with its bound one-use destination (DH-1075). A push that
// found a ref locked in the remote wrote nothing and is sent again after a wait; the last attempt decides (DH-2776).
export function push(project, j, candidate, runId, nonce, fence, ledger, route = originRoute) {
  const dst = `refs/heads/${j.integration}`;
  const file = attemptFile(project, nonce);
  const flags = ['--porcelain', '--atomic', `--force-with-lease=${dst}:${j.target}`, `--force-with-lease=refs/heads/hb/backlog:${ledger}`];
  const refs = [`${candidate}:${dst}`, `${fence}:refs/heads/hb/backlog`];
  let res, text;
  for (let sent = 1; ; sent++) {
    try {
      res = pushWorkflowRefs(project, routeGit, flags, refs, { route: route.key ? route : undefined, run(cwd, args, options = {}) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const fd = fs.openSync(file, 'w');
        // The C locale keeps the text read below in English.
        const env = configEnv({ ...process.env, ...options.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' }, options.config);
        try { return spawnSync('git', args, { cwd, stdio: ['ignore', fd, fd], windowsHide: true, env }); }
        finally { fs.closeSync(fd); }
      } });
    } catch (e) { return { error: e.message }; }
    text = fs.readFileSync(file, 'utf8');
    const held = res.status ? heldLock(text) : null;
    if (!held) break;
    const wait = NET_RETRY_MS[sent - 1];
    if (!wait) return { error: heldLockRefusal(held, sent, route), ledgerRace: false };
    pause(wait);
  }
  const { proof, flag, out } = pushProofOf(j, candidate, runId, nonce, text);
  if (res.status === 0 && proof) return { proof };
  if (flag === '=') return { ambiguous: out };
  const lines = text.split('\n').filter((line) => line.startsWith('!\t')).map((line) => line.split('\t'));
  const ledgerLine = lines.find((line) => line[1]?.endsWith(':refs/heads/hb/backlog'));
  const targetLine = lines.find((line) => line[1]?.endsWith(`:${dst}`));
  const stale = /\[rejected\] \(stale info\)/.test(ledgerLine?.[2] ?? '')
    && /\[rejected\] \(atomic push failed\)/.test(targetLine?.[2] ?? '');
  const transaction = ledgerLine?.[2] === '[remote rejected] (atomic transaction failed)'
    && targetLine?.[2] === '[remote rejected] (atomic transaction failed)'
    && text.includes(`cannot lock ref 'refs/heads/hb/backlog': is at `)
    && text.includes(` but expected ${ledger}`)
    && (text.match(/cannot lock ref /g) ?? []).length === 1;
  // GitHub's third form (DH-1848): only the ledger line is rejected, though the atomic push moved nothing; the remote
  // target, read once, must still be at the pinned tip.
  const lockOnly = lines.length === 1 && ledgerLine
    && /^\[remote rejected\] \(cannot lock ref 'refs\/heads\/hb\/backlog': is at [0-9a-f]+ but expected ([0-9a-f]+)\)$/.exec(ledgerLine[2] ?? '')?.[1] === ledger;
  const failed = Number.isInteger(res.status) && res.status !== 0;
  const ledgerRace = failed && ((lines.length === 2 && (stale || transaction)) || (lockOnly && targetTip(project, j.integration, route) === j.target));
  return { error: text.trim() || `git exited ${res.status}`, ledgerRace };
}

// This run's own push, from the attempt its intent names; null when no such record shows the update.
export function fenceProof(project, j, runId, candidate, targetTip, ledgerTip) {
  const { fence, ledger, attempt } = j.intent ?? {};
  if (targetTip !== candidate || !/^[0-9a-f]{16}$/.test(attempt ?? '') || !fence || !ledger || !ledgerTip) return null;
  const commit = git(project, 'show', '-s', '--format=%P%n%T%n%s', fence);
  const tree = git(project, 'rev-parse', `${ledger}^{tree}`);
  const [parents, fenceTree, subject] = commit.stdout.trim().split('\n');
  if (!commit.ok || !tree.ok || parents !== ledger || fenceTree !== tree.stdout.trim() || subject !== `Integration fence ${attempt}` || !isAncestor(project, fence, ledgerTip)) return null;
  return { run: runId, fence, from: j.target, to: candidate };
}

const pushedHere = (j, runId, candidate) => j.intent?.from === j.target && j.intent?.to === candidate
  && (j.reconciled || (j.pushProof?.run === runId && j.pushProof.attempt === j.intent.attempt && j.pushProof.to === candidate));

// Test hook: HB_TEST_INTEGRATE_CRASH kills this process at the named point, inside the locked section.
const crash = (point) => { if (process.env.HB_TEST_INTEGRATE_CRASH === point) process.kill(process.pid, 'SIGKILL'); };

// Finishes a run: every path re-checks the actor, the candidate, the checks and the pins before it pushes or records.
export function finishIntegrate(project, runId, actor, { reconcile = false } = {}) {
  const detail = archonJson(project, ['workflow', 'get', runId]);
  const message = String(detail.user_message ?? '').trim();
  const first = loadJournal(project, runId, message);
  const route = runRoute(project);
  return withLock(targetLock(project, first.j.integration, route), () => {
    const at = { file: first.file, j: readJson(first.file) };
    const { j } = at;
    // The base branch goes with an answer about the ended run; an unexpected error leaves it beside the open journal (DH-3159).
    const drop = () => dropBase(project, j, detail.status);
    const fail = (code, text) => { drop(); refuse(code, text, at); };
    if (j.phase === 'refused' && j.refusal.kind === 'final') { drop(); throw new Refusal(j.refusal.code, j.refusal.message, at.file); }
    const from = j.phase === 'refused' ? j.refusal.from : j.phase;
    // The launch actor is in Archon's record of the run and in the journal; the finishing actor must be that one.
    // A stranger finishing a final integration is refused without changing its journal.
    const stray = (code, text) => { if (finished(j)) throw new Refusal(code, text, at.file); fail(code, text); };
    if (actor !== j.actor) stray('wrong-actor', `${actor ?? 'nobody'} did not launch this integration; ${j.actor} finishes it`);
    if (message !== j.message || messageActor(message) !== j.actor) fail('run-mismatch', `Archon's message for run ${runId} is not the one this launch pinned`);
    // The target remote is the one the launch pinned; a journal from before DH-1075 names none and stays on origin.
    if (routeId(route) !== (j.route ?? 'origin')) stray('route-changed', `the workflow route changed since the launch pinned ${j.route && j.route !== 'origin' ? 'a private route' : 'origin'}; this project now routes to ${route.key ? `${route.alias} at another repository` : 'origin'}. Check ${j.integration} on both remotes before any further step`);
    if (reconcile && j.reconciled) throw new Refusal('reconciled-already', 'this integration was already reconciled once', at.file);
    // A run still going has no settled verdict; its refusal would be final, so it is refused as retryable instead.
    if (UNFINISHED_RUN.includes(detail.status)) stray('run-active', `run ${runId} is ${detail.status}; hb run --check finishes it once it has ended${endPaused(runId, detail.status, actor)}`);
    if (readActive(project).release !== j.release) fail('release-changed', `the active release is ${readActive(project).release}, not ${j.release}`);
    if (JSON.stringify(checksOf(project, j.release)) !== JSON.stringify(j.checks)) fail('checks-altered', `the checks of release ${j.release} differ from the ones pinned at launch`);
    if (JSON.stringify(setupOf(project, j.release)) !== JSON.stringify(j.checkSetup ?? null)) fail('checks-altered', `the check setup of release ${j.release} differs from the one pinned at launch`);
    if (!Object.values(j.checks).length || Object.values(j.checks).some((command) => typeof command !== 'string' || !command.trim())) fail('no-checks', `release ${j.release} contains an empty or invalid check command`);
    // Once a candidate is pinned, the run is verified again from its host evidence and git, since its worktree may be gone.
    if (j.candidate && !evidenceOf(project, j)) fail('evidence-missing', `the host's verification evidence for ${runId} is missing or does not match the journal`);
    const record = verifyRun(project, runId, INTEGRATE, { surfaces: !j.candidate });
    drop();
    if (record.verdict !== 'passed') fail('run-failed', `run ${runId} is ${record.status}, verdict ${record.verdict}${record.problems.length ? `: ${record.problems.join('; ')}` : ''}`);
    const candidate = acceptCandidate(project, at, record.workingPath);
    const evidence = j.candidate ? j.evidence : writeEvidence(project, at, record, candidate);
    // The phase never moves back, so a re-check keeps the evidence of an intent or a push.
    const progress = (phase, extra = {}) => { Object.assign(j, extra, { phase: PHASES.indexOf(phase) < PHASES.indexOf(from) ? from : phase, refusal: null, at: now() }); writeJsonAtomic(at.file, j); };
    const tipNow = () => targetTip(project, j.integration, route);
    const remote = route.alias;
    const movedFrom = (tip) => fail('target-moved', `${remote}'s ${j.integration} is at ${tip ?? 'none'}, not the pinned ${j.target}`);
    progress('prepared', { candidate, evidence });
    // The ledger's range check comes before the checks (DH-697), so a candidate that needs a recheck is refused, by
    // name, before the suite is spent on it. Only a task still at VERIFY with the pinned reviewed head and baseline is
    // refused here; a changed task keeps the refusal the pins below give it. The same check runs again below, on the
    // ledger the update fences.
    if (!PUSHED.includes(from)) {
      // DH-2875: a target that moved, as a repair of a red main moves it, ends this attempt before a check runs on the old
      // state. A target that equals the candidate, or cannot be read, keeps its handling below.
      const tip = tipNow();
      if (tip && tip !== j.target && tip !== candidate) movedFrom(tip);
      const early = freshRead(project, ['integration-check', j.task, '--base', j.target, '--head', candidate, '--json'], fail);
      if (!early.ok && early.stage === 'VERIFY' && early.reviewedHead === j.reviewedHead && early.batchBaseline === j.batchBaseline) fail('range-differs', early.problems.join('; '));
    }
    // A retry of the same candidate reuses the passed host checks the journal holds (DH-697). keptPass compares the
    // release's check commands with the launch pins again and each retained log with its recorded hash; when the
    // commands differ nothing is reused and hostChecks refuses checks-altered.
    const execution = landingExecution(project, j.release);
    if (JSON.stringify(execution?.hostCheckOmitEnv) !== JSON.stringify(j.hostCheckOmitEnv)) fail('checks-altered', `the hostCheckOmitEnv of release ${j.release} differs from the one pinned at launch`);
    const kept = keptPass(project, j.run, j.hostChecks, { checks: j.checks, candidate, release: j.release, execution }) ? j.hostChecks : null;
    const reused = kept ?? sourceChecks(project, j, candidate, { execution });
    if (reused) integrationProgress(kept ? 'reused retained host checks' : 'reused source checks');
    const checks = reused ?? hostChecks(project, at, candidate, execution);
    progress('checked', { hostChecks: checks });
    const failed = checks.filter((c) => c.exitCode !== 0);
    // DH-3142: every file that failed in the check and again alone, with those the target has the same fault in.
    const filesOf = (c) => brokenOf(c)?.files ?? [], failsThere = (c, file) => c.targetFailures?.some((x) => x.id === file);
    const onTarget = (c) => filesOf(c).map(({ file }) => (failsThere(c, file)
      ? `; ${file} also fails alone on ${j.integration} at ${j.target.slice(0, 12)}, so the target needs the fix` : `; ${file} fails alone too`)).join('')
      + (c.unclear ? `; ${c.unclear}` : '') + (c.broken?.limit ? `; ${limitLine(c.broken.limit)}` : '');
    if (failed.length) {
      const said = checkFailedMessage(failed, onTarget);
      mark('check-failed', said, at);
      // DH-2875: what the check said and the next step are printed, not recorded: the journal keeps the refusal alone. The
      // claimant decides only the form of the steps, so a ledger that cannot be read now gives them by hand.
      let claimant = null;
      try { claimant = taskScript(project, ['show', j.task, '--json']).derived.claim?.actor?.id ?? null; } catch { /* by hand */ }
      const steps = landingSteps({ ...j, run: runId, claimant, onTarget: failed.every((c) => filesOf(c).length && filesOf(c).every(({ file }) => failsThere(c, file))) });
      throw new Refusal('check-failed', `${said}${failed.filter((c) => c.quiet?.picture).map((c) => `; picture ${c.quiet.picture}`).join('')}${failed.flatMap(filesOf).map(({ file, output }) => `; output of ${file} alone: ${output}`).join('')}${checkSays(failed.map((c) => ({ name: c.name, log: c.output })), project)}; next: ${steps}`, at.file);
    }
    // The pins, inside the lock, immediately before the update.
    if (readActive(project).release !== j.release) fail('release-changed', `the active release changed to ${readActive(project).release} during the checks`);
    const pushedBefore = PUSHED.includes(from);
    let window = false;
    const tip = tipNow();
    if (pushedBefore) {
      if (!pushedHere(j, runId, candidate)) fail('ambiguous-update', `${j.integration} is recorded at ${from} without this run's intent and push proof; check ${remote}'s ${j.integration} before any further step`);
      if (!tip || !(tip === candidate || isAncestor(project, candidate, tip))) fail('not-contained', `${remote}'s ${j.integration} at ${tip ?? 'none'} does not contain the pushed candidate ${candidate}`);
    } else if (tip !== j.target) {
      if (tip !== candidate) movedFrom(tip);
      if (from !== 'intent') fail('ambiguous-update', `${remote}'s ${j.integration} already equals the candidate, but this run recorded no intent; nothing in this run updated it`);
      if (!reconcile) fail('ambiguous-update', `${remote}'s ${j.integration} already equals the candidate but this run has no proof it pushed it; check, then run hb run --check ${runId} --as ${j.actor} --reconcile`);
      window = true;
    }
    if (reconcile && !window) stray('no-reconcile-window', '--reconcile applies only to a target that equals the candidate after a recorded intent without push proof');
    let show, privacyLine = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      show = freshRead(project, ['show', j.task, '--json'], fail);
      // Authority is re-read from the ledger at every finish: the launch actor must still be the task's coordinator or PO.
      if (j.actor === 'pool:agents' || !(show.roles ? [...show.roles.coordinator.actors, ...show.roles.po.actors] : [show.meta.coordinator, show.meta.po, ...(show.coordinators ?? [])]).includes(j.actor)) fail('not-authorized', `${j.actor} is no longer the coordinator or PO of ${j.task}`);
      if ((show.derived.fastLane?.digest ?? null) !== (j.fastLaneDigest ?? null) || (show.derived.fastLane && !show.derived.fastLane.eligible)) fail('fast-lane-ineligible', `fast lane evidence changed or is missing; use hb task fast-lane ${j.task} --full --as <coordinator-or-po> and hb deliver ${j.task} for the full route`);
      if (integrationOf(show) !== j.integration) fail('task-changed', `${j.task} integrates into ${integrationOf(show)}, not the pinned ${j.integration}`);
      const changed = Object.entries(facts(show)).filter(([k, v]) => v !== j[k]).map(([k, v]) => `${k} ${v} (pinned ${j[k]})`);
      if (changed.length) fail('task-changed', `${j.task} changed since launch: ${changed.join(', ')}`);
      if (!pushedBefore && !window && show.derived.stage !== 'VERIFY') fail('task-changed', `${j.task} is at ${show.derived.stage}, not VERIFY`);
      const range = freshRead(project, ['integration-check', j.task, '--base', j.target, '--head', candidate, '--json'], fail);
      if (!range.ok) fail('range-differs', range.problems.join('; '));
      if (show.ledger !== range.ledger) fail('ledger-unreadable', 'the ledger advanced during validation; retry the check');
      if (!pushedBefore && !window) {
        // The target is read again just before the intent, and the permission is read from that tip: a moved target refuses.
        const before = tipNow();
        if (before !== j.target) fail('target-moved', `${remote}'s ${j.integration} is at ${before ?? 'none'}, not the pinned ${j.target}, before the update`);
        const allowed = permission(project, before, j.integration, j.actor);
        if (!allowed.ok) fail('permission', allowed.reason);
        // DH-2383: unlisted commit addresses and private material the candidate adds, with the settings at that tip.
        const privacy = landingPrivacy(project, before, j.target, candidate);
        if (!privacy.ok) fail('private-material', privacy.lines.join('\n'));
        privacyLine = privacy.lines[0] ?? null;
        const nonce = randomBytes(8).toString('hex');
        const prepared = freshRead(project, ['integration-fence', '--base', range.ledger, '--attempt', nonce, '--json'], fail);
        try { workflowPushRoute(project, routeGit, { route: route.key ? route : undefined }); }
        catch (e) { fail('push-failed', e.message); }
        progress('intent', { intent: { at: now(), from: j.target, to: candidate, attempt: nonce, ledger: range.ledger, fence: prepared.fence } });
        crash('before-push');
        const pushed = push(project, j, candidate, runId, nonce, prepared.fence, range.ledger, route);
        crash('after-push');
        if (pushed.ambiguous) fail('ambiguous-update', `the target was already current: ${pushed.ambiguous}`);
        if (pushed.error) {
          if (tipNow() !== j.target) fail('target-moved', `the atomic push failed: ${pushed.error}`);
          if (pushed.ledgerRace && attempt < 4) {
            const latest = freshRead(project, ['show', j.task, '--json'], fail);
            if (latest.ledger && latest.ledger !== range.ledger) {
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** attempt);
              continue;
            }
          }
          fail('push-failed', `the atomic push failed: ${pushed.error}`);
        }
        progress('pushed', { pushProof: pushed.proof });
      }
      break;
    }
    if (window) {
      // The window closes under the permission the launch read at the pinned target: the tip is the candidate now.
      const allowed = permission(project, j.target, j.integration, j.actor);
      if (!allowed.ok) fail('permission', allowed.reason);
      progress('pushed', { reconciled: true, pushProof: null });
    }
    // The ref the acceptance gate reads must contain the candidate before the receipt is written.
    const after = tipNow();
    if (!after || !isAncestor(project, candidate, after)) fail('not-contained', `${route.ref(j.integration)} at ${after ?? 'none'} does not contain ${candidate}`);
    progress('updated');
    const receipt = {
      task: j.task, type: 'verify', node: 'host', run: runId, actor: actorOf(j.actor, runId), role: 'coordinator',
      integration: j.integration, integrated: candidate, reviewedHead: j.reviewedHead, range: { base: j.target, head: candidate },
      checks, launch: j.launch, ...(j.reconciled && { reconciled: true }),
    };
    // A re-check reuses its kept pass or executes the checks again. Duration and output are observations, so reuse
    // the first receipt only when its identity, candidate and successful check commands match.
    const history = freshRead(project, ['history', '--task', j.task, '--json'], fail);
    if (!history.ledger || !Array.isArray(history.history)) fail('ledger-unreadable', 'task history has no readable ledger and history');
    const prior = [];
    for (const entry of history.history.filter((item) => item.type === 'verify')) {
      const stored = git(project, 'show', `${history.ledger}:${entry.receipt}`);
      if (!stored.ok) fail('ledger-unreadable', `cannot read verify receipt ${entry.receipt}`);
      let value;
      try { value = JSON.parse(stored.stdout); } catch { fail('ledger-unreadable', `invalid verify receipt ${entry.receipt}`); }
      if (value.run === runId && value.node === receipt.node) prior.push(value);
    }
    const old = prior.length === 1 ? prior[0] : null;
    const same = old && ['task', 'type', 'node', 'run', 'role', 'integration', 'integrated', 'reviewedHead', 'launch']
      .every((key) => old[key] === receipt[key])
      && old.actor?.id === receipt.actor.id
      && old.range?.base === receipt.range.base && old.range?.head === receipt.range.head
      && !!old.reconciled === !!receipt.reconciled
      && Array.isArray(old.checks) && old.checks.length === checks.length && checks.length > 0
      && old.checks.every((c, i) => c.name === checks[i].name && c.command === checks[i].command
        && c.exitCode === 0 && checks[i].exitCode === 0
        && Number.isInteger(c.durationMs) && c.durationMs >= 0 && /^[0-9a-f]{64}$/.test(c.outputSha256));
    if (same) receipt.checks = old.checks;
    // The batch names the facts checked above; record-batch refuses it, inside the ledger's own write, if any has moved.
    const batch = path.join(dir(project), `${runId}.batch.json`);
    const expect = { version: show.version, batchBaseline: show.derived.batchBaseline, reviewedHead: show.derived.reviewedHead };
    fs.writeFileSync(batch, `${JSON.stringify({ message: `Record ${INTEGRATE} run ${runId.slice(0, 8)} for ${j.task}`, expect: { [j.task]: expect }, receipts: [receipt] }, null, 2)}\n`);
    hook('before-record', project);
    // The receipt goes to the ledger of the route the candidate was pushed to.
    if (routeId(runRoute(project)) !== routeId(route)) fail('route-changed', `the workflow route changed before the verify receipt was recorded; ${remote}'s ${j.integration} holds ${candidate.slice(0, 12)}`);
    try {
      taskScript(project, ['record-batch', '--file', batch, '--as', j.actor, '--json']);
    } catch (e) {
      fail('receipt-refused', `no verify receipt was recorded (${e.message.trim()}); ${j.integration} already holds ${candidate.slice(0, 12)}`);
    }
    progress('recorded', { receipt: batch });
    const stage = taskScript(project, ['status', j.task, '--json']).stage;
    if (stage !== 'ACCEPTANCE') fail('acceptance-blocked', `${j.task} is at ${stage} after the verify receipt, not ACCEPTANCE; resolve the blocking conditions and retry`);
    progress('done', { stage });
    return {
      ...record, journal: at.file,
      recorded: { task: j.task, integration: j.integration, candidate, receipts: 1, status: stage, reconciled: j.reconciled, checks: checks.map((c) => `${c.name} ${c.exitCode}`), loadSensitive: loadSensitiveOf(checks), ...(privacyLine && { privacy: privacyLine }) },
    };
  });
}

// Closes an integration that has not reached its update intent, so a new launch of the task may start. The launch actor,
// or the task's coordinator or PO as origin's ledger names them (DH-1344), closes it, and only once Archon, read through
// the home that owns the run, shows the run has ended, or every engine home says it does not hold it (DH-3159). Nothing outside this machine
// changes: no ref is moved, no receipt is written, and the candidate and its evidence stay as they are. Once an intent
// exists the target may have moved, so such an integration is finished or reconciled, never closed.
export function closeIntegrate(project, runId, actor) {
  let detail;
  try { detail = withRunHome(project, runId, () => archonJson(project, ['workflow', 'get', runId])); }
  catch (e) {
    const { forgotten, silent } = forgottenRun(project, runId);
    if (silent) throw new Refusal('engine-silent', `the engine home ${silent} gave no answer about run ${runId}, so the run may still go on there; nothing was closed. Close it once that home answers`);
    if (!forgotten) throw e;
    detail = { status: 'forgotten' };
  }
  const message = String(detail.user_message ?? '').trim();
  const first = loadJournal(project, runId, message);
  return withLock(targetLock(project, first.j.integration), () => {
    const at = { file: first.file, j: readJson(first.file) };
    const { j } = at;
    if (finished(j)) throw new Refusal('already-finished', `${runId} is already ${j.phase === 'done' ? 'done' : `closed for good (${j.refusal.code})`}; nothing to close`, at.file);
    if (actor !== j.actor) {
      const show = freshRead(project, ['show', j.task, '--json'], (code, text) => { throw new Refusal(code, text, at.file); });
      if (!rolesOf(show).includes(actor)) throw new Refusal('wrong-actor', `${actor ?? 'nobody'} did not launch this integration and is not the coordinator or PO of ${j.task}; ${j.actor} or they close it`, at.file);
    }
    const from = j.phase === 'refused' ? j.refusal.from : j.phase;
    if (PHASES.indexOf(from) >= PHASES.indexOf('intent')) throw new Refusal('close-refused', `${runId} reached ${from}, so it may have moved ${j.integration}; finish it with hb run --check, or reconcile it, instead of closing it`, at.file);
    if (UNFINISHED_RUN.includes(detail.status)) throw new Refusal('run-active', `run ${runId} is still ${detail.status}; close it once it has ended${endPaused(runId, detail.status, actor)}`, at.file);
    dropBase(project, j, detail.status);
    mark('closed', `closed by ${actor} at ${from}; ${j.integration} was not changed and no receipt was written`, at);
    return { run: runId, task: j.task, integration: j.integration, closedAt: from, journal: at.file };
  });
}

// The readiness sweep an upgrade runs once it activated or found the release current: a refused integration that never
// reached its update intent is closed, so it cannot block a new launch, and every other open journal is named with the
// command that finishes it. An upgrade is not the launch actor, and a refusal before intent moved nothing, so the close
// takes the target lock and reads the journal again. It asks Archon only while the base branch is there (DH-3159): the
// branch goes with the journal once its run has ended or no home knows it, and a run still going keeps both. A home that
// gave no answer is not asked again, so one that hangs costs one wait in all. A journal an
// older release left before intent is closed as abandoned only when the ledger shows its task DONE and the Archon home
// that owns its run shows the run ended (DH-1344); one no home holds stays. A journal it cannot read is named and left in
// place. Each outcome is one line; nothing here fails the upgrade.
export function readyIntegrations(project, { timeout = STATUS_READ_MS } = {}) {
  const lines = [];
  const quiet = new Set();
  const ask = (runId) => forgottenRun(project, runId, { timeout, quiet });
  for (const { file, j, error } of journalFiles(project)) {
    const name = path.basename(file);
    if (!j) { lines.push(`integration journal ${name} could not be read (${error}); left in place.`); continue; }
    const code = j.phase === 'refused' ? j.refusal?.code : null;
    const from = j.phase === 'refused' ? j.refusal?.from : j.phase;
    const id = j.run ?? j.launch ?? name.replace(/\.json$/, '');
    const actor = j.actor ?? '<host:name>';
    const state = j.phase === 'refused'
      ? `refused${code ? ` [${code}]` : ''} from ${PHASES.includes(from) ? from : 'an unknown phase'}`
      : `at ${j.phase}`;
    const finish = j.run ? `hb run --check ${j.run} --as ${actor}`
      : j.launch ? `hb run --recover-launch ${j.launch} --as ${actor}` : `inspect ${name}`;
    if (j.phase === 'done' || code === 'closed') continue;
    if (code && beforeIntent(j)) {
      const left = j.base && git(project, 'rev-parse', '--verify', '--quiet', `refs/heads/${j.base}`).ok;
      const seen = left && j.run ? ask(j.run) : {};
      const status = seen.forgotten ? 'forgotten' : seen.status ?? null;
      if (UNFINISHED_RUN.includes(status)) { lines.push(`integration journal ${id} is ${state} and its run is still ${status}; left open: once the run has ended, finish it with ${finish}${endPaused(j.run, status, actor)}.`); continue; }
      let closed = false, failure = null;
      try {
        withLock(targetLock(project, j.integration), () => {
          const at = { file, j: readJson(file) };
          if (at.j.phase !== 'refused' || at.j.refusal?.code !== code || !beforeIntent(at.j)) return;
          dropBase(project, at.j, status);
          mark('closed', `closed by hb upgrade at ${from}, where it was refused [${code}]; ${j.integration} was not changed and no receipt was written`, at);
          closed = true;
        });
      } catch (e) { failure = e.message; }
      const kept = left && !status ? ` Its base branch ${j.base} stays, because ${j.run ? 'no engine home told how its run ended' : 'the journal names no run'}; once no run uses it, remove it with: git branch -D ${j.base}.` : '';
      lines.push(closed
        ? `integration journal ${id} closed: it was ${state}, before intent, so a new launch may start.${kept}`
        : failure
          ? `integration journal ${id} could not be closed (${failure}); it is ${state}: finish it with ${finish}.`
          : `integration journal ${id} changed while it was read; it is left: check it with ${finish}.`);
      continue;
    }
    if (j.run && !code && PHASES.indexOf(j.phase) >= 0 && PHASES.indexOf(j.phase) < PHASES.indexOf('intent')) {
      const settled = abandoned(project, file, j, ask);
      if (settled.closed) { lines.push(`integration journal ${id} closed: ${settled.reason}; it was at ${j.phase}, before intent, so a new launch may start.`); continue; }
      const by = settled.coordinator ? ` Once its run has ended, the task's coordinator or PO can close it: hb run --check ${j.run} --close --as ${settled.coordinator}.` : '';
      lines.push(`integration journal ${id} is ${state}; left in place: finish it with ${finish}.${by}`);
      continue;
    }
    lines.push(`integration journal ${id} is ${state}; left in place: finish it with ${finish}.`);
  }
  return lines;
}

// Closes a journal before intent whose task the ledger shows DONE and whose run has ended in the Archon home that owns
// it, under the target lock with the journal read again. Any failed read, or a run no known home holds, leaves it.
// Returns { closed, reason, coordinator }: the coordinator the ledger names, for the advice on a journal left open.
function abandoned(project, file, j, ask) {
  let show, coordinator;
  try { show = taskScript(project, ['show', j.task, '--json']); coordinator = rolesOf(show)[0] ?? null; } catch { return {}; }
  if (show.derived?.stage !== 'DONE') return { coordinator };
  const { status } = ask(j.run);
  if (!status || UNFINISHED_RUN.includes(status)) return { coordinator };
  const reason = `abandoned by hb upgrade: task ${j.task} is DONE and run ${j.run} is ${status}`;
  try {
    return withLock(targetLock(project, j.integration), () => {
      const at = { file, j: readJson(file) };
      if (at.j.run !== j.run || at.j.phase !== j.phase) return { coordinator };
      dropBase(project, at.j, status);
      mark('closed', reason, at);
      return { closed: true, reason };
    });
  } catch { return { coordinator }; }
}
