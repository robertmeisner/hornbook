// Judges a finished run: its start, steps, sessions, checks, reviews and handoffs. It records nothing.
import { GROOM_SURFACE_PROOF_COMMAND, GROOM_SURFACE_PROOF_LEGACY_COMMANDS } from './groom-proof-command.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { refusalOf, refusalRoutes } from '../components/backlog/lib/provider-refusal.mjs';
import { creditsLine, creditsOf } from '../components/backlog/lib/provider-credits.mjs';
import { codexRefresh } from '../components/backlog/lib/codex-refresh.mjs';
import { stoodStillSeen } from '../components/backlog/lib/quiet-picture.mjs';
import { capStop, releaseLimits, runSpend, spendStop, weighedRunTokens } from './limits.mjs';
import { accounting } from './costs.mjs';
import { isUnreachable, stopCause } from './runs.mjs';
import { stepRead, transcriptFolder } from './evidence.mjs';
import { fillResumedSteps, transcriptFolderOf } from './transcript-usage.mjs';
import { parseNodes, providerProfileFacts } from './models.mjs';
import { supportsSelection } from './provider-profiles.mjs';
import { releaseJev, releasePath, surfaceDrift, verifyReused, claudeSkillsRoot } from './project.mjs';
import { improvementConfig } from './retrospect.mjs';
import { exists, git, readJson, writeJsonAtomic } from './util.mjs';
import { currentWorkflow, workflowFile, sharedWorkflowFile, workflowLayout, WORKFLOW_LAYOUT } from './names.mjs';
import { committedState } from './committed-state.mjs';
import { recordedQuotaDomain, recordHolds, trustedWorkflowSource } from './route-hold.mjs';
import { STATUS_READ_MS, archonJson, checksNotApplicable, runRelease } from './archon.mjs';
import { CONFLICT, readDir, sha256 } from './run-proposal.mjs';
import { liveLimits } from './run-costs.mjs';
import { messagePointer, releaseFileRoute } from './run-preflight.mjs';
import { cancellationCaller, isOperatorStop, operatorStopResult, operatorStops, quotaStopsFor, recordOperatorStop, sleepsFor } from './run-stops.mjs';
import { appendRunsLine, billingFor, claudeConfigOf, conflictAnchor, deliveryLaunchOf, journalLines, latestAttemptOf, profileOf, recordedStop, runModes } from './verdict-recording.mjs';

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
  // A record cut off while it was written is a missing one (DH-3159).
  const provenance = jsonOrNull(path.join(artifacts, 'provenance.json'));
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
  let launchLimits = null;
  try { if (release) launchLimits = releaseLimits(releasePath(project, started.id)); } catch (e) { problems.push(e.message); }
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
  const quotaStops = quotaStopsFor(project, runId), sleeps = sleepsFor(project, runId);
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
    ...(sleeps && { sleeps }),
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
export function readReview(file) {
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

export const GRILLS = ['grill-structure', 'grill-risk'];
// The reviewers of a groom round: grill-structure alone when its grill-route node printed `combined` (DH-1280), else both,
// also for a run recorded before the route existed. The node's recorded output decides, not a file any node could write.
export const roundGrills = (route) => (String(route ?? '').trim() === 'combined' ? ['grill-structure'] : GRILLS);
export const ROUND = /^[1-9]\d*$/;
// Raw bytes, as gate.mjs hashes them; hashFile would normalise line endings.
export const hash32 = (f) => sha256(fs.readFileSync(f)).slice(0, 32);
// The split drafts as gate.mjs hashes them: 1.md..m.md in order, each by its raw-byte hash; other names never match.
const splitHash = (dir, names) => (names.every((f, i) => f === `${i + 1}.md`)
  ? sha256(names.map((f) => `${f}\0${hash32(path.join(dir, f))}\n`).join('')).slice(0, 32) : null);
export const jsonOrNull = (f) => { try { return readJson(f, null); } catch { return null; } };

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
