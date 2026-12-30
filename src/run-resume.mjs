// Continues or adopts an earlier run, and decides which of the two its state allows.
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { harnessGitConfig } from './archon-gitconfig.mjs';
import { capStop, chargeMode, dayRefusal, releaseLimits } from './limits.mjs';
import { HB_VAR, claudeConfigMismatch } from './claude-config.mjs';
import { continuationProfile } from './provider-profiles.mjs';
import { readActive, releasePath } from './project.mjs';
import { runGitEnv } from './integrate.mjs';
import { pinnedRtk } from './tools.mjs';
import { agentPoolEnv, claudeConfigFiles, stepEnv } from './node-env.mjs';
import { workspaceFolders } from './run-records.mjs';
import { exists, git, readJson } from './util.mjs';
import { archonBase } from './archon-home.mjs';
import { stateRel, currentWorkflow } from './names.mjs';
import { ACTIVE } from './task-launch.mjs';
import { engineListings } from './run-listings.mjs';
import { decisionWaitOf, pausedOnQuota, runArtifacts } from './run-verify.mjs';
import { RECOVERY_MODES, RUNS, adoptionOf, claudeConfigOf, deepseekReader, deliveryLinesOf, profileOf, protectedLaunchOf, recordedStop, runBillings, runModes, writeDeliveryLine } from './verdict-recording.mjs';
import { quotaCustodyRefusal } from './run-stops.mjs';
import { ledgerTip, routeChange, runRoute, taskScript } from './task-branch.mjs';
import { messagePointer, recordedFullMessage, runMessageRoute, taskContentDigest } from './run-preflight.mjs';
import { cardEffort, runEffort, withEffort, writeWorkflowSource } from './run-effort.mjs';
import { readOnlyValue, runChildEnv } from './run-prepare.mjs';
import { STATUS_READ_MS, activeRelease, archonBin, archonEnv, archonJson, claudeLaunch, gone, goneAnswer, ownerGone, runChargeMode, runEnv, waitCommand } from './archon.mjs';
import { homeDay, withProtectedSpend } from './run-costs.mjs';

// A full run id: the forms hb records, never a prefix that could name a different run between the check and the launch.
export const RUN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TERMINAL_RUN = ['completed', 'failed', 'cancelled'];
const recoveryRefused = (message) => new Error(`${message}; nothing launched`);
// The end of every refusal of a resume of a run whose process is gone (DH-2801).
export const giveUpInstead = (runId, actor) => `to save its work and give the run up instead: ${waitCommand(runId, actor)}`;

// The environment a continued run's nodes get: the run's own release, its route's readonly value, the task's integration
// branch and the release's pinned rtk and LFS setting. Recovery and the decision answer both continue a run this way, so
// Archon's process runs the rest of the workflow in the environment the run's nodes expect (DH-1175).
// With the agent pool on (DH-2142) the continuation's agents take places under the run's recorded workflow and lane.
export function continuedEnv(project, release, env, route, integration, bin, pool) {
  return agentPoolEnv(project, runGitEnv(project, release.id, stepEnv(runChildEnv(env, readOnlyValue(project, route), integration, route.prefix, bin), { rtk: pinnedRtk(release) })),
    { ...pool, rtk: pinnedRtk(release), configFiles: claudeConfigFiles(project, env.ARCHON_HOME || archonBase(env)) });
}

// The agent pool's facts of a run (DH-2142): whether its task is on the fast lane (null when the task cannot be read),
// and the folder holding the project's run artifacts in an Archon home. shortcut: a project with no workspace folder in
// that home yet (its first run there) gets none, so that run writes no agent-pool.jsonl lines; upgrade if it matters.
export function taskFastLane(project, task) {
  if (!task) return false;
  try {
    const derived = taskScript(project, ['show', task, '--no-fetch', '--json'])?.derived;
    return derived ? !!derived.fastLane?.selected : null;
  } catch { return null; }
}
export const poolArtifacts = (project, home) => {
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
