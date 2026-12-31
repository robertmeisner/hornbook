// Runs stopped by a person or by a quota: how such a stop is told apart, recorded and settled.
import { runSelector, toolVersion } from './archon-cli.mjs';
import { runStep } from './run-step.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { parseNodes, providerProfileFacts } from './models.mjs';
import { resolveAccounts } from './provider-profiles.mjs';
import { releasePath, shellArg } from './project.mjs';
import { exists, git, readJson, writeJsonAtomic } from './util.mjs';
import { currentWorkflow } from './names.mjs';
import { ACTIVE } from './task-launch.mjs';
import { homeCommand } from './engine-command.mjs';
import { lossOf, unsavedFiles } from './unsaved-files.mjs';
import { quotaObservation, quotaStopsOf } from './quota-stop.mjs';
import { sleepsOf } from './run-sleep.mjs';
import { chainOf, custodyHold, custodyOf, resumableFailure, selectSuccessor, settlementHold } from './quota-failover.mjs';
import { withRunHome } from './run-listings.mjs';
import { runArtifactsOf, startProblems } from './run-verify.mjs';
import { adoptionOf, appendRunsLine, conflictAnchor, deliveryLaunchOf, handoffBase, journalLines, profileOf, withRecordLock, writeDeliveryLine } from './verdict-recording.mjs';
import { STATUS_READ_MS, activeRelease, archonBinFor, archonJson, recordedHome, runRelease } from './archon.mjs';
import { engineHome } from './archon-home.mjs';
import { RUN_UUID } from './run-resume.mjs';

export const OPERATOR_STOP_WORKFLOWS = ['hornbook-task', 'hornbook-groom', 'hornbook-selftest'];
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

export function cancellationCaller(rows) {
  const launch = rows.findLast(row => row.launch)?.launch;
  return launch && rows.find(row => row.cancelLaunch === launch)?.cancelledBy;
}

// A run stopped from outside is recorded once as `interrupted`, with its signal and Archon's error text, instead of
// being verified as a blocked build (DH-1191). Called with the run's record lock held by checkRun.
export function recordInterrupted(project, runId, detail, actor, { cause, signal }) {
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
      const quotaStops = quotaStopsFor(project, runId), sleeps = sleepsFor(project, runId);
      writeJsonAtomic(file, { ...prior, run: runId, workflow, status: detail.status, verdict: 'interrupted', cause, ...(signal && { signal }),
        startedAt: detail.started_at ?? detail.completed_at ?? new Date().toISOString(), completedAt: detail.completed_at ?? null, provenance,
        ...(quotaStops.length && { quotaStops }), ...(sleeps && { sleeps }) });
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
export const stopOccurrence = (detail) => JSON.stringify([detail.completed_at ?? null, detail.metadata?.execution_claim ?? null]);

// Called with the record lock held. Verify the run independently of how far its steps got through Hornbook's gates.
export function recordOperatorStop(project, runId, detail, read, started, known) {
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
    const quotaStops = quotaStopsFor(project, runId), sleeps = sleepsFor(project, runId);
    writeJsonAtomic(file, { ...row, provenance, ...(quotaStops.length && { quotaStops }), ...(sleeps && { sleeps }) });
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

export function operatorStopResult(project, hold, actor, detail, platform) {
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
    const release = readJson(path.join(releasePath(project, hold.release), 'release.json'));
    const bin = archonBinFor(release);
    selector = runSelector(toolVersion(bin), id).join(' ');
    archon = homeCommand(bin, recordedHome(project, id) ?? engineHome(release.tools.archon.version), platform);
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

// The recorded sleep of the computer during a run (DH-3102): a list, empty when it did not sleep, or null when not known.
export const sleepsFor = (project, runId) => sleepsOf(journalLines(project), runId);

// Another process can record a run as soon as Archon reports it ended, before the run's watcher has written its last row.
// The watcher then adds what the journal says to that record; a run with no record is left to the check that writes one.
export const projectSleeps = (project, runId, artifacts) => withRecordLock(project, runId, () => {
  const file = path.join(artifacts, 'run-record.json');
  const record = readJson(file, null), sleeps = sleepsFor(project, runId);
  if (record?.run !== runId || !sleeps || JSON.stringify(record.sleeps) === JSON.stringify(sleeps)) return;
  writeJsonAtomic(file, { ...record, sleeps });
});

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
export async function observeQuotaStopLocked(project, runId, { read = archonJson, detail, now = () => new Date().toISOString() } = {}) {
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
