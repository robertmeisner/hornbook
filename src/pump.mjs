// hb pump: keeps a project's build and groom places full between a coordinator's decisions. Each cycle it records the
// runs that ended, starts the adjudication of a groom that passed, starts builds of READY tasks and grooms of tasks in
// refining, and prints one line per action. What only a coordinator may decide (confirming an adjudication, approving
// READY, integrating, accepting) is never done here: each is printed once as a line beginning NEEDS COORDINATOR, and
// one about a task stays in the list of open requests (pump-requests.mjs) until it is dealt with. The
// exceptions are on unless the ledger opts out: under the setting pumpConfirm, the task's PO confirms an adjudication that
// rejects every finding and records READY, and with --land also records READY for a clean groom, neither while the text has
// parts no independent reviewer has read (DH-3012); under --land the task's coordinator confirms a lane recheck that has no
// selected and no new finding. For a repaired task at REVIEW the task's coordinator also confirms the repair recheck with
// no selected finding even when it adds blockers, starts the code adjudication of that recorded recheck's findings, and
// confirms one that accepts every one of them, so the repair build follows (DH-1865).
import { pumpStarts } from './pump-starts.mjs';
import { ordinaryPumpLane } from '../components/backlog/lib/pump-landing.mjs';
import { LANE, closeTasks, earlyStep, earlyTasks, gatherWait, landingOver, landingTasks, stopReason, takenBack, unreadTasks, waitLine, yesCommand, yesMissing } from './pump-gather.mjs';
import { runStep } from './run-step.mjs';
import { groomUnwanted } from './groom-wanted.mjs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import { pumpLockAddress } from './local-socket.mjs';
import path from 'node:path';
import { BRANCH } from '../components/backlog/lib/ledger.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { quotaWays, stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { commonDir, isId } from '../components/backlog/lib/cache.mjs';
import { failedMergeText } from '../components/backlog/lib/state.mjs';
import { openQuestions, shownHolder } from '../components/backlog/lib/format.mjs';
import { priorityRank, runningTasks } from '../components/backlog/lib/groom.mjs';
import { LANE_QUESTION } from '../components/backlog/lib/next-step.mjs';
import { lastGroomSplit } from '../components/backlog/lib/split.mjs';
import { launchesInProgress } from './activation.mjs';
import { thisHb } from './changes.mjs';
import { runsElsewhere } from './run-elsewhere.mjs';
import { ACTIVE, activeRelease, archonJson, goneAnswer, ownerGone, resumeFirst, waitCommand } from './archon.mjs';
import { adjudicationReceipt } from './run-proposal.mjs';
import { releaseStaleRun } from './run-cancel.mjs';
import { shortFailure } from './ended-hold.mjs';
import { resolveTaskLaunch } from './run-start.mjs';
import { checkProfileSelection } from './run-prepare.mjs';
import { economyStart, printedEffort, workflowSteps } from './run-effort.mjs';
import { runRoute, taskScript } from './task-branch.mjs';
import { quotaCustodyRefusal } from './run-stops.mjs';
import { appendRunsLine, journalLines, recordLockHolder, settledRunLine } from './verdict-recording.mjs';
import { decisionItems, decisionWaitOf, pausedOnQuota, runArtifactsOf } from './run-verify.mjs';
import { allRunsJson } from './run-listings.mjs';
import { taskReads } from './task-reads.mjs';
import { holdLine, holdsForWorkflow } from './route-hold.mjs';
import { git, readJson, run, runAsync } from './util.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { giveBackStopped } from '../components/backlog/lib/heavy-checks.mjs';
import { providerGap, toolReady, toolWaitLine } from './tools.mjs';
import { NO_FIXED_ROUTE } from '../components/backlog/lib/remotes.mjs';
import { INVENTORY_REFUSAL, deferredLaunch, matchingTaskRun, repositoryOf, takeTaskLaunchLock, taskIdInRun, taskLaunchInventory } from './task-launch.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { statePath, currentWorkflow, manifestName, manifestPath, OLD_WORKFLOW_LAYOUT, workflowLayout, workflowMigration } from './names.mjs';
import { readActive, releasePath } from './project.mjs';
import { readProjectManifest } from './manifest.mjs';
import { integrationBranch } from './session.mjs';
import { ownCheckout, sourceCheckout } from './source-release.mjs';
import { endLeftCheck } from './left-check.mjs';
import { ACTIVATION_NOT_COMMITTED, closedLaneConflicts, closedLanes, failsAlone, laneIdentity, laneState, MOVED_ORIGIN, openLaneConflicts, timeLimitLine, unsteadyLine } from './lane.mjs';
import { brokenLines } from './rerun-alone.mjs';
import { handoffSources } from './quota-handoff.mjs';
import { pacingOf, readQuota, workflowAccounts, writeQuota } from './quota.mjs';
import { pluginListTimedOut, refusalCheckout, WORKFLOW_PLUGINS_NOT_READY } from './workflow-plugins.mjs';
import { SIGN_IN_FIRST } from './sign-in.mjs';
import { shellFolder } from './claude-config.mjs';
import { readRetroFacts, RETRO, retroDue, unreadLine, waitingLine, waitingReports } from './retro-due.mjs';
import { flowLines, flowPart } from './flow-pace.mjs';
import { buildRoles, ECONOMY_ROLES, economyFull, economyHolders, economyOptions, economyStartWords, poolDir, poolWaiting } from './pump-economy.mjs';
import { economyLines } from './economy-savings.mjs';
import { NO_TASK, decidedAfter, openRequests, taskFacts } from './pump-requests.mjs';
import { refusedRecording } from './pump-route.mjs';

const HB = path.join(builderRoot, 'bin/hb.mjs');
const STATUSES = [...ACTIVE, 'paused', 'completed', 'failed', 'cancelled'];
// Checking one of these records receipts and decides nothing. An integration run is finished by its check, which
// updates the integration branch, so that check stays with the coordinator.
const RECORDED = ['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate', 'hornbook-recheck', 'hornbook-conflict', RETRO];
// The delivery retrospective's cadence is read at most this often: its ledger read takes seconds, and its thresholds are hours.
const RETRO_LOOK_MS = 15 * 60000;
// DH-3017: the pump's own hb optimise review takes the ids to leave out in this environment value and begins a stderr line
// with these words for each entry it finds not measured. Internal: a person's call sets neither and looks at every due entry.
export const REVIEW_SKIP = 'HB_REVIEW_SKIP';
export const NOT_MEASURED_LINE = 'hb-review-not-measured ';
// DH-1758: the landing-bottleneck warning is said at most once a day, and its flow facts are read at most once an hour.
const FLOW_WARN_MS = 24 * 3600000;
const FLOW_LOOK_MS = 3600000;
// shortcut: a run that ended more than a day ago is left to the coordinator, so the first pump in an old project does
// not record its whole history; make it an option when a project needs another window.
const RECENT_MS = 24 * 60 * 60 * 1000;
// A check that recorded nothing is tried this many times in one pump; then the run is named for the coordinator.
const RECORD_CHECKS = 3;
// A run whose record lock is held is waited for at most this long from this pump's first sighting, as withRecordLock waits
// for a run's own supervisor (DH-2232); then it is checked or released as any other run.
const RECORDING_MS = 30 * 60000;
// A claim with no run, launch or record for this long is idle: the pump starts its build.
const IDLE_MS = 15 * 60000;
// After hb task scope-change --regrill the PO edits and saves the text; a groom started sooner would be refused whole
// when it is recorded, so the pump waits this long after the scope-change before it grooms the task again. It waits the
// same after the owner sent the task back to REFINING (DH-3199).
const REGRILL_WAIT_MS = 10 * 60 * 1000;
// After a groom that left advice findings, the pump waits this long from its newest grill before it approves READY, so
// the PO can write guidance first (DH-2146).
const ADVICE_WAIT_MS = 3 * 60 * 1000;
// A task whose launch line is this recent is still being launched: the cycle's Archon list may not show its run yet.
const LAUNCH_HOLD_MS = 5 * 60000;
// Under pump.release a landed lane's conflict repairs wait at most this long for the release after the landing (DH-1856).
const RELEASE_WAIT_MS = 20 * 60000;
// DH-1897: the files a release writes. Only a landed lane's clash in one of them, or one recorded without files, waits for it.
const RELEASE_FILES = new Set(['hornbook.lock.json', 'hornbook.json', 'package.json', 'docs/guide.md']);
const RELEASE_DIRS = ['.hornbook/', '.claude/skills/', '.agents/skills/', '.archon/workflows/'];
const releaseWrites = (files) => !files?.length || files.some((f) => RELEASE_FILES.has(f) || RELEASE_DIRS.some((d) => f.startsWith(d)));
export const GROOMS = 2;
// A lane under --land takes at most LANE tasks unless --lane or the project's pump.lane names another size from 1
// to LANE_MAX (DH-1725).
export const LANE_MAX = 30;
export const laneSizeOk = (n) => Number.isInteger(n) && n >= 1 && n <= LANE_MAX;
const CYCLES = 360;
const WAITING = Symbol('waiting for hb');
const CLAIM_CHANGED = Symbol('claim changed');
const HELD = Symbol('competing launch');
const QUOTA = Symbol('quota paced');
const CONFLICT_RUN = 'hornbook-conflict';
// The severities that block nothing (DH-1282): a recheck adding only these is confirmed under pumpConfirm (DH-1437).
const NON_BLOCKING = new Set(['should', 'nit', 'advice']);
const REFUSED = Symbol('launch refused');
const UNCERTAIN = Symbol('launch unconfirmed');
const FULL = Symbol('no place under --total');
// A start refused because the workflow plugins are not ready (DH-2197) or an AI program is signed out (DH-3065): every
// launch refuses alike, so launches stop.
const BLOCKED = Symbol('launches blocked');
// The task moved between two reads of one cycle: the next cycle decides, and nothing is said.
const NEXT_CYCLE = Symbol('decided in the next cycle');
const blockKey = (reason) => `launch-blocked:${reason}`;


export { taskIdInRun as taskOf } from './task-launch.mjs';

// This project's runs. As everywhere in hb, a run belongs to the project whose folder Archon listed it for: the list
// is the complete, project-scoped one. A run is dropped only when its recorded source is a checkout of another
// repository; the project and the source may each be the main checkout or any linked worktree. A run shown as running
// whose owner process on this machine is gone is stale, not live. A run with a status this code does not know stops
// the count, because a place could then be filled twice.
export function projectRuns(runs, project, { isGone, host } = {}) {
  const own = repositoryOf(project);
  const repositories = new Map();
  const foreign = (origin) => {
    if (!origin || !own) return false;
    if (!repositories.has(origin)) repositories.set(origin, repositoryOf(origin));
    return repositories.get(origin) !== null && repositories.get(origin) !== own;
  };
  const out = [];
  for (const r of runs) {
    if (foreign(r?.metadata?.workflow_source?.origin)) continue;
    if (typeof r?.id !== 'string' || typeof r.workflow_name !== 'string' || !STATUSES.includes(r.status)) throw new Error(`Archon lists a run this pump cannot read (${r?.id ?? 'no id'}, status ${r?.status ?? 'none'})`);
    const stale = r.status === 'running' && ownerGone(r, { host, isGone });
    const task = taskIdInRun(r.user_message);
    // An adjudication or recheck message is `<task> <subject> ...`; any other message names no subject.
    const words = String(r.user_message ?? '').trim().split(/\s+/);
    const subject = task && words[0] === task && ['task', 'code'].includes(words[1]) ? words[1] : null;
    const step = runStep(r);
    out.push({ id: r.id, workflow: currentWorkflow(r.workflow_name), task, subject, status: r.status, stale, live: ACTIVE.includes(r.status) && !stale, ...(step && { step }),
      started: Date.parse(r.started_at) || 0, ended: Date.parse(r.completed_at ?? r.started_at) || 0 });
  }
  return out;
}

// The tasks hb's run records show being launched: a build launch proof (a line with deliveryLaunch and no run) that no
// later line with a run binds, paired by task and branch as runningTasks pairs them, or a launch line naming the task
// whose time is not before `since`. A missing file shows none; any other read error throws. `workflows`, when given, is
// filled with the workflow of each recent launch row that names one, for hb pump --economy (DH-2144). `ended(run, at)`,
// when given, says a launch row's own run has ended since the row's time `at` (ms); such a row holds nothing (DH-2151).
export function launchingTasks(project, since, workflows, ended) {
  let text = '';
  try { text = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const proofs = new Map(), recent = new Set();
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; /* a blank or partial line */ }
    const task = row?.deliveryLaunch?.task ?? row?.task;
    if (typeof task !== 'string' || !task) continue;
    const proof = row.deliveryLaunch ? `${task}\n${row.deliveryLaunch.branch}` : null;
    if (typeof row.run !== 'string') { if (proof) proofs.set(proof, task); continue; }
    if (proof) proofs.delete(proof);
    if (row.launch && Date.parse(row.at) >= since && !ended?.(row.run, Date.parse(row.at))) { recent.add(task); if (typeof row.workflow === 'string') workflows?.set(task, row.workflow); }
  }
  // A launch proof no run row binds has no readable workflow.
  for (const task of proofs.values()) workflows?.delete(task);
  return [...new Set([...proofs.values(), ...recent])];
}

// The launch outcome the state folder's runs.jsonl records last for each task: the row the pump appended when it
// deferred a claimed build (with the claim receipt, reason and time), or when a later attempt was refused or timed out with a run ID. Rows of other
// kinds are ignored, so no existing reader of the journal changes its answer.
export function launchOutcomes(project) {
  const out = new Map();
  for (const row of journalLines(project)) {
    if (typeof row?.task !== 'string' || !row.task) continue;
    if (typeof row.deferred !== 'string' && typeof row.launchRefused !== 'string' && !row.possibleRun) continue;
    out.set(row.task, row);
  }
  return out;
}

// One cycle. io supplies the facts and the actions, so the decisions here are tested with fakes:
//   runs() -> projectRuns(...)            recorded() -> Map(run id -> 'passed' | 'blocked' | 'retired' | 'interrupted')
//   interruptedAt?() -> Map(run id -> the ms time of its journal's interrupted line); optional, and without it every
//   interrupted run is checked as before (DH-1866)
//   releaseStale?(runId) -> { released, ended?, text } of releaseStaleRun for a stale groom or first build (DH-1972); optional, and
//   without it every stale run keeps the request line
//   recording?(runId) -> { host, pid } of a live holder of the run's record lock (recordLockHolder), or null when it is
//   free; optional, and without it no run is waited for (DH-2232)
//   check(runId) -> the summary of hb run --check    start(workflow, task, receipt?, profile?, subject?) -> { run } |
//   { noWork, status: 'no-work' } | { error, unreadable: true } for an exit-0 reply it cannot read | refusal (DH-2246)
//   propose(n, places?) -> { ids, free, waits }: up to n READY tasks hb task next would claim, the ledger's free places, and the
//   READY tasks it passed over for a dependency as [{ id, list }] (proposalOf; waits may be missing from a fake), and
//   holds?: those held back by a claimed task's overlapping paths as [{ id, other, paths }], and held?: those under a start
//   hold as [{ id, reason, until }]
//   rolesBatch?(ids) -> roles in request order, with an empty object for each unreadable task
//   claim(id) -> claims the task for the actor and returns the receipt    roles(id) -> { coordinator, po } of the task,
//   with leads? and poActors? from hb task show, including the delegates authorized for this task
//   refresh(id) -> the reply of hb task refresh: { outcome, release: { from, to } }, or throws its refusal
//   refining() -> [{ id, condition, priority, regrill, declined, sentBack, groomHold }] in the ledger's order (all but id and condition are missing from the
//   rows of an older task script)    brief() -> the ledger's brief
//   running(options?) -> the tasks hb's own run records list as running, or null when those records are not known
//   launches(since, ended?) -> { tasks, unnamed, workflows }: launchingTasks(since, ended), the launches Archon has not named yet as { name, pid },
//   and Map(task -> workflow) of the recent launch rows that name one (optional; a launch without one has no readable workflow)
//   under economy only: poolWaiting() -> the roles of the live waiting records in the agent pool folder, or throws when unreadable
//   economyLines?(profile) -> the savings and small repairs an economy pump names after its start line; optional (DH-2925)
//   holds?(workflow) -> the provider-route holds that workflow uses, [] when none; optional, and without it nothing is held
//   quota() -> { readings, workflows } or absent (no pacing): the subscription rows and the accounts each workflow uses
//   saveQuota(readings) -> records the readings in the project state folder
//   outcomes() -> Map(task -> its latest deferred, launchRefused or possibleRun row); recordOutcome(row) appends one such row
//   under land only: splitDrafts(id, version) -> { run, count } or null; verifying() -> [{ id, condition }] at VERIFY in the ledger's
//   order, each with its priority; lane(sub, tasks?) -> the JSON of hb lane <sub> (status, prep, check, land, refresh or drop), or its refusal; a
//   real lane() answers a promise that rejects with it, a fake may answer at once or throw; laneAsync(sub, profile?) -> a promise
//   of the JSON of hb lane <sub> run beside the check (recheck), on the pump's --profile when it has one; conflicts?() -> [{ task, at, landed?, files?, reviewedHead? }] the closed lanes recorded
//   (closedLaneConflicts), optional and none without it; activated?(sha) -> the named commit time or the time of the newest activation commit on origin's
//   integration branch, null when none (DH-1856), optional, and without it only this pump's own release or the 20-minute limit ends a repair's wait; openConflicts?() -> [{ task, at, withIntegration, reviewedHead? }] the open lane
//   recorded (openLaneConflicts), optional and none without it; integrationHead?(branch) -> the commit that branch is at on origin, or the project's integration branch without one, read
//   from origin itself, or null when unread (DH-2350), optional, and without it a lane held for a broken base waits for a new reviewed head; verifying() is also read, outside land, when either finds one; releaseOn?() -> true under pump.release (pumpReleaseOn) and
//   release?(branch) -> a promise of hb release's steps after syncIntegration, or its failure: optional, none without them
//   landingTasks?() -> { verifying, unfinished } from one ledger read, and landings?() -> the closed landing records: optional, and
//   without them no landing waits for a task that is about to be ready (DH-2970); gathering?(wait) is told that wait, or null when
//   there is none; landAfterYes?() -> pump.landAfterYes unchecked, optional and off without it, and with it activeRelease() ->
//   the id of hb's active release. An early landing (DH-2999) calls lane(sub, tasks, { beforeYes, signal }): beforeYes marks a prep
//   and a drop as its own, and a check whose signal aborts ends with every process it started before its promise settles;
//   endCheck?(checking, lane) -> true once it ended the check that another pump left (DH-3013), optional, and without it that check is waited for
//   pause?(ms) -> a promise that settles after ms, for the release retry (DH-1541); setTimeout without it
//   retro?() -> { setting, lastRetro, firstRun, accepted, landed } (readRetroFacts), or throws on a bad setting; optional,
//   and without it no delivery retrospective starts
//   waitingReports?(now) -> the delivery reports whose proposals wait for a decision (retro-due.mjs), or throws; optional, none
//   without it. askedReports?() -> the run ids asked about already, and reportsAsked?(ids) keeps them, in the status file (DH-3017)
//   optimiseReview?(signal, { skip, found }) -> { counts, needsCoordinator } of hb optimise review (DH-1742), or a promise of it,
//   or throws; the real one is a promise of hb optimise review run as a process of its own (DH-1869); optional, and without it
//   the pump reviews nothing. skip holds the entry ids found not measured earlier that UTC day, and found(id) tells each new one
//   at once. unmeasured?() -> { day, ids } of those, and foundUnmeasured?(it) keeps it, in the status file (DH-3017)
//   adjudicated?(id, run) -> { receipt, counted } of the adjudication receipt naming the run, or null; optional, none without it
//   history?(id) -> the task's receipt rows in the ledger's order (hb task history); optional, and without it no code
//   adjudication is started or confirmed, and a restarted pump asks about a failed repair or recheck that was decided on
//   continuation?(id) -> stoppedContinuation for the task's claim and recorded interpretations ({ action, run, reason }),
//   or null when none or unreadable; resume?(runId) -> { run } of hb run --resume, { error, launchBlocked }
//   for a missing sign-in (DH-3086), or throws its refusal (DH-2284);
//   optional, and without both no failed build is continued
//   openRequests?() -> the { at, open } list the last pump left, requests?(list) writes it as it stands now, and
//   requestFacts?(ids) -> { id: taskFacts } for the tasks of the said-once requests (DH-2980); optional: without the first two
//   the list lives only in memory, and without the last a said-once request stays open
// memo lasts for the life of one pump, so a line is said once and a failed start is not repeated every cycle; its
// refused map counts, per run, the checks that recorded nothing, memo.landing is the landing in flight, if any, and
// memo.unnamed holds the unnamed launches whose hold was said, so the end of that hold is said once, and memo.open
// holds each request said from the ledger's brief, so the cycle whose brief no longer lists it says it handled once.
// pump() sets memo.handover while it waits to hand over (DH-1965): no landing or review starts then, and memo.olderHb
// is set when a launch met a release built by a newer hb.
export async function pumpCycle({ actor, builds, grooms, total, economy, land = false, lane: laneSize, last: lastCycle = false, io, say, memo = { said: new Set(), tried: new Set(), refused: new Map() }, now = Date.now(), profile }) {
  // A landing can finish during a start. Leave the next lane to the next cycle.
  let landingAtEntry = memo.landing;
  memo.last = lastCycle; // an early landing (DH-2999) runs on beside later cycles
  const refused = (memo.refused ??= new Map());
  const deferred = (memo.deferred ??= new Map());
  // A journal deferral a fresh status shows against another claim is not that claim's attempt: dropping it for the
  // rest of this pump keeps a replacement claim's idle recovery and its line reachable.
  const superseded = (memo.superseded ??= new Set());
  const dropped = (id, at) => { if (at) superseded.add(`${id}\n${at}`); deferred.delete(id); };
  // Each line to the coordinator is said once and names its tasks, or NO_TASK, so it stands in the list of open requests
  // (DH-2980): need() for one raised in every cycle while it is open, needOnce() for one that closes when its tasks move on.
  const requests = (memo.requests ??= openRequests(io));
  const need = (tasks, key, text, extra) => {
    const again = memo.said.has(key);
    requests.raise({ tasks, key, text, ...extra }, again);
    if (!again) { memo.said.add(key); say(`NEEDS COORDINATOR: ${text}`); }
  };
  const needOnce = (tasks, key, text, extra) => need(tasks, key, text, { ...extra, once: true });
  // A run-start command said to the coordinator runs on this pump's own profile, as its own runs do (DH-2194).
  const onProfile = profile === undefined ? '' : ` --profile ${profile}`;
  const once = (key) => !memo.tried.has(key) && !!memo.tried.add(key);
  const tell = (key, text) => { if (!memo.said.has(key)) { memo.said.add(key); say(text); } };
  // A request read from the brief, by what it waits for (id), with the keys said for it (DH-1920).
  const open = (memo.open ??= new Map());
  const ask = (id, task, what, key, text, kind) => {
    need([task], key, text, { kind });
    const o = open.get(id) ?? { task, what, keys: new Set() };
    o.keys.add(key);
    open.set(id, o);
  };
  // The provider-route holds of one workflow, read once per cycle and said once per route per cycle: a held route keeps
  // this pump from starting any run that uses it, while work on the other routes goes on as before. Without the optional
  // io.holds fact the pump behaves as it did.
  const holds = new Map();
  const saidHolds = new Set();
  const heldRoutes = (workflow) => {
    if (!io.holds) return [];
    if (!holds.has(workflow)) {
      const found = io.holds(workflow) ?? [];
      holds.set(workflow, found);
      for (const hold of found) {
        if (saidHolds.has(hold.route)) continue;
        saidHolds.add(hold.route);
        say(holdLine(hold, actor));
      }
    }
    return holds.get(workflow);
  };
  // The subscription readings are read afresh every cycle, so a reset lifts the pacing; a project whose io has no quota
  // fact (an older fake or a provider with no reading) paces nothing. Each cycle records the readings it used.
  let quota = null;
  try { quota = io.quota ? io.quota() : null; } catch (e) { tell('quota:unreadable', `the subscription quota could not be read (${e.message}); this pump paces nothing`); }
  if (quota) { try { io.saveQuota?.(quota.readings ?? []); } catch (e) { tell('quota:write', `the quota readings could not be recorded in quota.json (${e.message})`); } }
  // hb's run records, read again right before each claim and start: a launch begun by hand after this cycle read Archon's
  // list is not in it. A held task is no failed start; a later cycle tries it again. A launch Archon has not named yet
  // does not say its task, so it holds every groom and adjudication until Archon names it or its process ends (a log
  // that records Archon's exit is no longer listed); its hold is said once, and so is the end of a hold that was said.
  const starts = pumpStarts(io, profile);
  const held = (id, kind) => {
    const { tasks = [], unnamed: logs = [] } = io.launches(now - LAUNCH_HOLD_MS, endedIn(runs)) ?? {};
    const unnamed = logs.filter(starts.external);
    if (starts.has(id)) return true;
    if (tasks.includes(id)) {
      tell(`launching:${id}`, `${id} is being launched (an hb launch of it has no run yet, or began less than ${LAUNCH_HOLD_MS / 60000} minutes ago); this pump starts no ${kind} of it now`);
      return true;
    }
    // A build, a code recheck or a conflict repair names its task, so only a launch of that task holds it (DH-1893).
    if (kind !== 'groom' && kind !== 'adjudication') return false;
    const announced = (memo.unnamed ??= new Set());
    for (const name of announced) {
      if (unnamed.some((l) => l.name === name)) continue;
      announced.delete(name);
      tell(`unnamed-ended:${name}`, `the launch ${name} no longer holds grooms and adjudications: Archon named it or its process ended`);
    }
    for (const l of unnamed) {
      announced.add(l.name);
      tell(`unnamed:${l.name}`, `a launch Archon has not named yet is in progress (${l.name}, process ${l.pid}); this pump starts no groom or adjudication until Archon names it or process ${l.pid} ends; if that process is not an hb launch, the log is left from an old launch, so move it out of the state folder`);
    }
    return unnamed.length > 0;
  };
  // The pump acts on a task only as its coordinator or PO, or a recorded delegate of either, the rule hb deliver applies
  // to its actor (DH-2159); any other task
  // is named and left alone: no run of it is recorded, and it is not claimed, groomed or adjudicated here. The roles are
  // read afresh in each cycle that considers the task, so a task left alone is looked at again once its roles change; the
  // line is said once for the roles it shows.
  const read = new Map();
  const holdsRole = (id) => {
    let roles = read.get(id);
    if (!roles) { try { roles = io.roles(id); } catch { roles = {}; } }
    read.set(id, roles);
    const holds = (roles?.leads ?? [roles?.coordinator, roles?.po, ...(roles?.coordinators ?? [])]).includes(actor);
    if (holds) requests.settle([`roles:${id}:`]);
    return holds;
  };
  const roleNotice = (id, what, roles) => {
    const key = `roles:${id}:${roles?.coordinator ?? ''}:${roles?.po ?? ''}`;
    requests.settle([`roles:${id}:`], { except: [key] });
    needOnce([id], key, `${id} has coordinator ${roles?.coordinator || 'none'} and PO ${roles?.po || 'none'}; ${actor} is neither, so this pump leaves ${what} to them`);
  };
  const mine = (id, what) => {
    if (holdsRole(id)) return true;
    roleNotice(id, what, read.get(id));
    return false;
  };
  let runs;
  try { runs = io.runs(); } catch (e) {
    say(`cannot count this project's runs (${e.message}); nothing recorded or started in this cycle`);
    return { builds: null, grooms: null };
  }
  requests.see(runs);
  // --total (issue #166): the places this project's runs and launches take, counted afresh before each start, claim and
  // handoff. A run takes a place while live, paused or stale; a launching task no counted run names, an unnamed launch
  // and an answer held this cycle (a start with no run and no noWork, a handoff not started) take one each. An
  // unreadable read takes every place. Without a total every place is free and nothing more is read.
  const heldAnswers = new Map(); // task or name -> { label, workflow } of the holder, for the rest of this cycle
  const holdAnswer = (task, label, workflow) => { if (total !== undefined || economy) heldAnswers.set(task ?? label, { label, workflow }); };
  const occupying = (r) => r.live || r.stale || r.status === 'paused';
  // A launch row stops holding once the list shows its own run ended after the row's time; a resume of an ended run
  // reuses its id, so it holds until the list shows that run again (DH-2151).
  const endedIn = (list) => (id, at) => list.some((r) => r.id === id && !occupying(r) && r.ended >= at);
  const holdersOf = (list, launching, except) => {
    const named = new Set(), out = [];
    for (const r of list.filter(occupying)) { out.push(`run ${r.id}`); if (r.task) named.add(r.task); }
    for (const id of list.unattributed ?? []) out.push(`run ${id}`);
    for (const t of launching.tasks ?? []) if (!named.has(t)) { named.add(t); out.push(`launching ${t}`); }
    for (const task of starts.tasks()) if (!named.has(task)) { named.add(task); out.push(`starting ${task}`); }
    for (const l of (launching.unnamed ?? []).filter(starts.external)) out.push(`launch ${l.name}`);
    for (const [key, { label }] of heldAnswers) if (key !== except && !named.has(key)) out.push(label);
    return out;
  };
  let full = false;
  const placeTaken = () => {
    if (total === undefined) return false;
    if (full) return true;
    let holders;
    try { holders = holdersOf(runs, io.launches(now - LAUNCH_HOLD_MS, endedIn(runs)) ?? {}); } catch (e) { holders = [`the pending launches could not be read (${String(e.message).slice(0, 200)})`]; full = true; }
    if (holders.length >= total) full = true;
    if (!full) return false;
    const text = holders.join(', ');
    if (memo.totalHolders !== text) { memo.totalHolders = text; say(`no place is free under --total ${total} (held by ${text}); this pump starts, claims and hands off nothing more in this cycle`); }
    return true;
  };
  // The refresh-and-retry of a start that answered without a run: only when a fresh inventory and launch read show no
  // run or launch of the task and a free place besides the place the first answer holds.
  const retryFree = (task) => {
    if (total === undefined) return true;
    let fresh, launching;
    try { fresh = io.runs(); launching = io.launches(now - LAUNCH_HOLD_MS, endedIn(fresh)) ?? {}; } catch { return false; }
    if (fresh.some((r) => r.task === task && occupying(r)) || (launching.tasks ?? []).includes(task)) return false;
    return holdersOf(fresh, launching, task).length < total;
  };
  // --economy (DH-2144): each role's places in the agent pool, counted afresh before each start, claim and handoff of a
  // build, small fix or groom; they replace the builds and grooms limits and the grooms-to-builds rule. A task's fast lane
  // is read once per cycle. An unreadable launch read or pool folder fills every role. Each full role is named once per
  // change of what holds it.
  const lanes = new Map();
  const fastLane = (task) => {
    if (!lanes.has(task)) { let s = null; try { s = io.status(task); } catch { /* unread: both build roles */ } lanes.set(task, s ? !!s.fastLane?.selected : null); }
    return lanes.get(task);
  };
  const poolSnapshot = () => {
    let holders, waiting, why = null;
    try {
      holders = economyHolders({ runs, launching: io.launches(now - LAUNCH_HOLD_MS, endedIn(runs)) ?? {}, starting: [...starts.jobs()], fastLane,
        answers: [...heldAnswers].map(([task, a]) => ({ task, ...a })) });
    } catch (e) { why = `the pending launches could not be read (${String(e.message).slice(0, 200)})`; }
    try { waiting = io.poolWaiting(); } catch (e) { waiting = null; why ??= `the agent pool folder could not be read (${String(e.message).slice(0, 200)})`; }
    return { holders, waiting, why };
  };
  const rolePlaces = (role, kind, { holders, waiting, why } = poolSnapshot()) => {
    const out = why ? { full: true } : economyFull(economy, role, holders, waiting);
    const said = (memo.economyFull ??= new Map());
    if (!out.full) { said.delete(role); return (out.cap ?? economy.total) - out.held.length; }
    const text = why ?? `${out.cap ? `${role} ${out.cap}` : `total ${economy.total}`}, held by ${out.held.join(', ') || 'nothing'}${out.queued ? `, and a ${role} step waits in the pool` : ''}`;
    if (said.get(role) !== text) { said.set(role, text); say(`no ${role} place is free in the agent pool (${text}); this pump starts no ${kind} now`); }
    return 0;
  };
  const roleFull = (role, kind) => rolePlaces(role, kind) === 0;
  const proposalPlaces = () => {
    const snapshot = poolSnapshot();
    return {
      build: rolePlaces('build', 'build', snapshot),
      'small-fix': rolePlaces('small-fix', 'small fix', snapshot),
      uncapped: ['build', 'small-fix'].filter(role => !economy.roles[role]),
    };
  };
  // Whether a build of the task may start now: under economy its role (by its fast lane) has a free place.
  const buildFree = (task) => (economy ? !buildRoles(fastLane(task)).some((r) => roleFull(r, r === 'build' ? 'build' : 'small fix')) : live('hornbook-task').length < builds);
  for (const id of runs.unattributed ?? []) tell(`unattributed:${id}`, `run ${id} is active but cannot be attributed to a repository (its checkout may be gone); this pump does not count it, and a launch of a task it may name is refused until it ends; inspect it with hb run --check ${id} --as ${actor}`);
  for (const { id, project: folder } of runs.elsewhere ?? []) tell(`elsewhere:${id}`, `run ${id} is active in another project, ${folder}, whose run records name it; this pump ignores it`);
  const recorded = io.recorded();
  // An interrupted run is not settled: it is checked like any ended run, and its groom counts as no groom (DH-1821).
  const interrupted = new Set();
  for (const [id, verdict] of recorded) if (verdict === 'interrupted') { interrupted.add(id); recorded.delete(id); }
  // An interruption already recorded for the run's ending is not checked again, also by a later pump (DH-1866).
  const stoppedAt = io.interruptedAt?.() ?? new Map();
  // A check that recorded nothing may still have written the run's verdict line: this pump reads the run as not recorded.
  // A complete hb run --retire line, also one written while this pump runs, settles the run.
  // DH-3151: so does a conflict repair that io.recorded lists, as it leaves out one whose own record says it is unfinished.
  for (const [id, times] of refused) {
    if (times >= RECORD_CHECKS && recorded.has(id) && runs.find((r) => r.id === id)?.workflow === CONFLICT_RUN) { refused.delete(id); requests.settle([`refused:${id}`]); }
    else if (recorded.get(id) !== 'retired') recorded.delete(id);
  }
  const of = (r) => (r.task ? ` of ${r.task}` : '');
  // A run whose record lock is held is still being recorded by the process that ended it (DH-2232): it is neither checked
  // nor released this cycle, and the wait is said once, until this pump has seen the lock held for RECORDING_MS.
  const seenRecording = (memo.recording ??= new Map());
  const beingRecorded = (r) => {
    let holder = null;
    try { holder = io.recording?.(r.id); } catch { /* unread: today's handling */ }
    if (!holder) return false;
    if (!seenRecording.has(r.id)) seenRecording.set(r.id, now);
    if (now - seenRecording.get(r.id) >= RECORDING_MS) return false;
    tell(`recording:${r.id}`, `run ${r.id}${of(r)} is still being recorded by ${holder.pid == null ? 'another process' : `process ${holder.pid} on ${holder.host}`}; this pump checks it again next cycle`);
    return true;
  };

  // A stale groom of a task this actor coordinates or is PO of, or a stale first build of such a task whose claim it holds,
  // at IMPLEMENTING or at REVIEW with no review covering its batch, is released by this pump once its work is saved, and
  // started again below (DH-1972). Any other stale run, and every stale run without io.releaseStale, keeps the request line.
  const restartable = (r) => {
    if (!io.releaseStale || !r.task || !['hornbook-groom', 'hornbook-task'].includes(r.workflow) || !holdsRole(r.task)) return false;
    if (r.workflow === 'hornbook-groom') return true;
    let s;
    try { s = io.status(r.task); } catch { return false; }
    if (s?.claim?.actor?.id !== actor || s.condition) return false;
    return s.stage === 'IMPLEMENTING' || (s.stage === 'REVIEW' && !s.open?.code?.length && !s.open?.owed?.some((f) => !f.kept)
      && !!s.gates?.find((g) => g.into === 'VERIFY')?.reasons?.[0]?.startsWith('no review covering the batch'));
  };

  // DH-2616: a run of an older hb that cannot check this pump's route is named at its first refused check and left alone.
  const olderRoute = (r, text) => {
    if (!String(text).includes(NO_FIXED_ROUTE)) return false;
    needOnce([r.task], `older-route:${r.id}`, `run ${r.id}${of(r)} was started on an older hb version that ${NO_FIXED_ROUTE}, so this pump leaves it alone; record it by hand with hb run --check ${r.id} --as ${actor}`);
    return true;
  };

  // (a) Record what ended.
  // A request about a run that went on or ended is over, and said again when the run stops again (DH-2986).
  const over = (key) => { requests.settle([key]); memo.said.delete(key); };
  for (const r of runs) {
    if (!r.stale) over(`stale:${r.id}`);
    if (r.status !== 'failed' || r.ended > requests.since(`resume:${r.id}:refused`)) over(`resume:${r.id}:refused`);
    if (r.stale && !memo.said.has(`stale:${r.id}`) && !beingRecorded(r)) {
      // One release is tried per run; a run that stops again after it is the coordinator's.
      if (!memo.tried.has(`release:${r.id}`) && restartable(r)) {
        once(`release:${r.id}`);
        const kind = r.workflow === 'hornbook-groom' ? 'groom' : 'build';
        let out;
        try { out = await io.releaseStale(r.id); } catch (e) { out = { released: false, text: e.message }; }
        if (out?.ended) tell(`ended:${r.id}`, `run ${r.id}${of(r)} ended while this pump looked at it, so it was not released; this pump checks it again next cycle`);
        else if (out?.released) say(`released run ${r.id}${of(r)}: Archon showed this ${kind} running after its process was gone; its work is saved, and this pump starts the ${kind} again`);
        else needOnce([r.task], `stale:${r.id}`, `run ${r.id}${of(r)} is shown as running but its process is gone, and this pump did not release it because not all of its work is saved: ${String(out?.text || 'no reason given').slice(0, 4000)}; ${resumeFirst(r.id, r.workflow)}save its commits and get the release command with: ${waitCommand(r.id, actor)}`);
        memo.said.add(`stale:${r.id}`); // looked at, also when nothing is asked
      } else needOnce([r.task], `stale:${r.id}`, goneAnswer(r.id, r.workflow, actor, r.task), { kind: 'stopped' });
    }
    if (r.status === 'paused') {
      if (recorded.get(r.id) === 'retired') continue;
      // A hornbook-task run paused at its decision wait is the coordinator's: it names the items and the exact command,
      // and once every item already has a recorded answer the pump makes the mechanical answer itself. It decides nothing.
      let decision = null;
      try { decision = io.decision?.(r.id) ?? null; } catch (e) { need([r.task], `decision:${r.id}:error`, `run ${r.id}${of(r)} is paused and its decision could not be read: ${String(e.message).slice(0, 300)}; inspect it with hb run --check ${r.id} --as ${actor}`); continue; }
      if (decision?.decision) {
        // A paused run records no receipt, but its check writes the artifacts line and run record that `hb task interpret`
        // reads, so the coordinator's answers can be recorded before anyone waits on the run. It records nothing else.
        if (once(`artifacts:${r.id}`) && io.check) { try { await io.check(r.id); } catch (e) { needOnce([r.task], `artifacts:${r.id}`, `run ${r.id}${of(r)} is paused and its artifacts were not recorded: ${String(e.message).slice(0, 300)}; inspect it with hb run --check ${r.id} --as ${actor}`); } }
        const open = decision.items.filter((item) => !(decision.answered ?? []).includes(item));
        if (!open.length) {
          if (once(`answer:${r.id}`)) {
            try { await io.answer(r.id); say(`answered run ${r.id}${of(r)}: every item already had a recorded answer, and the same run continues`); }
            catch (e) { needOnce([r.task], `answer:${r.id}:refused`, `run ${r.id}${of(r)} has every item answered, but the answer was refused: ${shortFailure(String(e.message))}; inspect it with hb run --check ${r.id} --as ${actor}`); }
          }
        } else {
          need([r.task], `decision:${r.id}`, `run ${r.id}${of(r)} is paused for a coordinator decision: ${open.join('; ')}; record each answer with hb task interpret ${decision.task ?? '<task>'} --run ${r.id} --question '<item>' --as <po> (then --criterion N --answer '<decision>' --widen-scope no, or --done '<what was done>'), then continue with hb run --answer ${r.id} --as ${actor}`, { kind: 'run-decision' });
        }
        continue;
      }
      if (decision?.quotaPaused) need([r.task], `quota:${r.id}`, `run ${r.id}${of(r)} is paused on a provider usage limit; ${quotaWays(r.id, r.workflow)}`);
      else need([r.task], `paused:${r.id}`, `run ${r.id}${of(r)} is paused; open it in hb ui, then run hb run --check ${r.id} --as ${actor}`);
      continue;
    }
    if (!['completed', 'failed'].includes(r.status) || recorded.has(r.id) || now - r.ended > RECENT_MS) continue;
    // The landing in flight reads and confirms its own rechecks.
    if (memo.landing && r.workflow === 'hornbook-recheck') continue;
    if (r.workflow === 'hornbook-integrate') need([r.task], `integrate:${r.id}`, `integration run ${r.id}${of(r)} ended; finish it with hb run --check ${r.id} --as ${actor}`);
    if (!RECORDED.includes(r.workflow) || memo.tried.has(`check:${r.id}`)) continue;
    if (interrupted.has(r.id) && stoppedAt.get(r.id) >= r.ended) continue;
    if (r.task && !mine(r.task, `run ${r.id}`)) continue;
    if (beingRecorded(r)) continue;
    once(`check:${r.id}`);
    let out;
    try { out = await io.check(r.id); } catch (e) { if (!olderRoute(r, e.message)) needOnce([r.task], `check:${r.id}`, `run ${r.id}${of(r)} ended but could not be recorded: ${e.message}`); continue; }
    if (out?.verdict === 'running') { memo.tried.delete(`check:${r.id}`); continue; }
    // A check that failed while the lock was taken between the look above and the check counts no try.
    if (out?.status === null && !out.recorded?.refused && beingRecorded(r)) { memo.tried.delete(`check:${r.id}`); continue; }
    // hb run --check prints a verdict also when nothing reached the ledger: its receipts write was refused, or the
    // check threw and hb printed its error summary, the only answer whose status is null. A conflict repair whose merge
    // did not reach the task branch stays unrecorded as well (DH-3161).
    const delivery = r.workflow === CONFLICT_RUN && out?.recorded?.delivery?.outcome === 'refused' ? `its merge did not reach the task branch: ${String(out.recorded.delivery.reason).split('; fix the cause and retry')[0]}` : null;
    const cause = out?.recorded?.refused ?? delivery ?? (out?.status === null ? out.problems?.[0] ?? 'no reason given' : null);
    if (cause && olderRoute(r, cause)) continue;
    if (cause) {
      const n = (refused.get(r.id) ?? 0) + 1, why = String(cause).slice(0, 200);
      refused.set(r.id, n);
      say(`not recorded ${r.task ?? 'run'} ${r.workflow} ${r.id.slice(0, 8)}: ${out.verdict ?? 'no verdict'}; ${out.recorded?.refused ? 'its recording was refused' : delivery ? 'its delivery was refused' : 'its check failed'} (${why})${n < RECORD_CHECKS ? '; this pump checks it again next cycle' : ''}`);
      if (n < RECORD_CHECKS) memo.tried.delete(`check:${r.id}`);
      else needOnce([r.task], `refused:${r.id}`, `run ${r.id}${of(r)} was not recorded in ${RECORD_CHECKS} checks (${why}); fix the cause, then run hb run --check ${r.id} --as ${actor}`);
      continue;
    }
    refused.delete(r.id);
    const settled = ['passed', 'blocked'].includes(out?.verdict);
    if (settled) recorded.set(r.id, out.verdict);
    // A build that failed its checks has the gate's classification of each failure (DH-1245); unreadable is recorded as null.
    if (r.workflow === 'hornbook-task' && r.status === 'failed' && out?.failedChecks?.length && io.classification) {
      let found = null;
      try { found = io.classification(r.id) ?? null; } catch { /* the last-build line stays */ }
      (memo.classified ??= new Map()).set(r.id, found);
    }
    say(`${settled ? 'recorded' : 'checked'} ${r.task ?? 'run'} ${r.workflow} ${r.id.slice(0, 8)}: ${out?.verdict ?? 'no verdict'}${out?.problems?.length ? ` (${String(out.problems[0]).slice(0, 200)})` : ''}`);
  }

  const live = (workflow) => runs.filter((r) => r.live && r.workflow === workflow);
  const busy = (task) => runs.some((r) => r.live && r.task === task);
  // The worst subscription account a workflow's own mapped steps use. A stop account starts none of its runs and a warn
  // account keeps at most one live run; both are printed once per pump, naming the account, the reading and its reset.
  // Only the accounts a workflow's steps use are considered, so a blocked workflow does not hold another one back.
  // An explicit --profile the active release has stopped allowing starts nothing new, whatever the roster's default is now:
  // no claim, no fresh run, and an existing claim stays as it is (DH-1171). Checked once per cycle, before any claim.
  let profileRefusal;
  const profileBlocked = () => {
    if (profile === undefined || !io.checkProfile) return false;
    if (profileRefusal === undefined) { try { io.checkProfile(profile); profileRefusal = null; } catch (e) { profileRefusal = e.message; } }
    if (profileRefusal) need(NO_TASK, `profile:${profile}:${profileRefusal}`, `this pump starts no claim or run: ${profileRefusal.slice(0, 300)}; restore the profile in the active release, or start the pump again with another --profile`);
    return !!profileRefusal;
  };
  // Every launch refuses while a provider the active release runs on is not registered (DH-2156), so this pump claims
  // and starts no run of any workflow then (DH-2172); read once per cycle, before the first claim or start. An unreadable
  // release or receipt is left to the launch's own refusal.
  let providerGap;
  const providersBlocked = () => {
    if (providerGap === undefined) { try { providerGap = io.providers?.() ?? null; } catch { providerGap = null; } }
    if (providerGap) need(NO_TASK, `providers:${providerGap}`, `launches wait for provider registration: ${providerGap}; this pump claims and starts no new run until the providers are registered`);
    return !!providerGap;
  };
  const quotaBlocked = (workflow) => {
    if (profileBlocked() || providersBlocked() || memo.launchBlock) return true;
    const accounts = quota?.workflows?.[workflow] ?? [];
    const paced = accounts.length ? pacingOf(quota.readings ?? [], accounts, now) : null;
    if (!paced) return false;
    tell(`quota:${paced.account}:${paced.level}:${paced.reset}`, `quota: ${paced.reading}; the pump ${paced.level === 'stop'
      ? 'starts no new run' : 'starts at most one new run'} of a workflow that uses it until the reset`);
    return paced.level === 'stop' || live(workflow).length + starts.count(workflow) >= 1;
  };
  // The first refused start names the stop once and records one runs.jsonl row for hb brief; later refusals say nothing.
  const blockLaunches = ({ reason, what, workflow, task, receipt, subject, text }) => {
    if (memo.launchBlock) return;
    memo.launchBlock = { reason, what, workflow, task, receipt, subject };
    const checkout = refusalCheckout(text);
    const again = `This pump claims and starts nothing more and checks the ${what}${task ? ` of ${task}` : ''} again each cycle`;
    // DH-2216: a list that only timed out needs no step from a person; the probe resumes the pump by itself.
    if (reason === 'sign-in') need(NO_TASK, blockKey(reason), `${text.slice(0, 1200)} ${again} and resumes by itself after the sign-in`);
    else need(NO_TASK, blockKey(reason), pluginListTimedOut(text) ? `${text.slice(0, 1200)} ${again} and resumes by itself once the plugin list answers in time`
      : `${text.slice(0, 1200)} ${again}; run hb trust ${checkout ? shellFolder(checkout) : '<main checkout>'} and do its Claude Code step there, or commit and push the plugin folders the refusal names`);
    io.recordOutcome?.({ launchBlocked: reason, text, workflow, task, actor, at: new Date(now).toISOString() });
  };
  // Such a refusal (workflow plugins or a sign-in) stops every claim and start of this pump. Each
  // cycle, before any claim or start, the refused start is probed with its own preflight (the same check; it starts
  // nothing, records no refusal and takes no place); an answer other than the same refusal ends the stop, and the other refusal
  // starts its own at once.
  if (memo.launchBlock) {
    const b = memo.launchBlock;
    let answer;
    try { answer = await io.probe(b.workflow, b.task, b.receipt, profile, b.subject); } catch (e) { answer = { error: e.message }; }
    if (answer?.launchBlocked !== b.reason) {
      delete memo.launchBlock;
      memo.said.delete(blockKey(b.reason));
      if (!answer?.launchBlocked) say(`launches resume: the ${b.what}${b.task ? ` of ${b.task}` : ''} passes the ${b.reason === 'sign-in' ? 'sign-in' : 'workflow plugin'} check now`);
      // DH-2216: the row ends the stop for hb brief even when nothing launches after it.
      io.recordOutcome?.({ launchResumed: b.reason, workflow: b.workflow, task: b.task, actor, at: new Date(now).toISOString() });
      if (answer?.launchBlocked) blockLaunches({ ...b, reason: answer.launchBlocked, text: String(answer.error ?? '') });
    }
  }
  // A cancelled run produced nothing, so it does not count as a task's last groom or adjudication; one this pump released
  // after a restart (an interrupted journal line) does, so its groom or build starts again (DH-1972).
  const released = (r) => r.status === 'cancelled' && interrupted.has(r.id);
  const last = (workflow, task, keep = () => true) => runs.filter((r) => r.workflow === workflow && r.task === task && (r.status !== 'cancelled' || released(r)) && keep(r)).sort((a, b) => b.started - a.started)[0] ?? null;
  // A task whose finished conflict repair is not recorded yet: nobody can tell whether its merge owes a build, so its landing
  // and its review wait, until a later build or recheck of it starts or a day has passed (DH-3161).
  const unrecordedRepair = (task) => {
    const r = last(CONFLICT_RUN, task);
    return r?.status === 'completed' && !recorded.has(r.id) && now - r.ended <= RECENT_MS
      && !['hornbook-recheck', 'hornbook-task'].some((w) => last(w, task)?.started >= r.ended);
  };
  const conflicts = new Set();
  // A landing can request a repair while another cycle is launching a job.
  const launch = async (dispatch) => {
    const previous = memo.launch;
    const turn = Promise.withResolvers();
    memo.launch = turn.promise;
    try {
      if (previous) await previous;
      if (previous && placeTaken()) return FULL;
      return await dispatch(!!previous);
    } finally {
      if (memo.launch === turn.promise) delete memo.launch;
      turn.resolve();
    }
  };
  // A start that fails is tried once more when retry() says so; the other results are final. `quiet` suppresses the
  // generic NEEDS COORDINATOR line: a refused retry of a deferred build is recorded and named once, in a later cycle.
  const inspectRun = (task, id) => needOnce([task], `possible-run:${task}:${id}`, `hb run timed out for ${task}; inspect run ${id} before starting again`);
  const started = (...args) => launch(waited => dispatch(waited, ...args));
  const dispatch = async (waited, what, workflow, task, { retry, receipt, quiet, subject, runList, detail = {} } = {}) => {
    if (!('answer' in detail)) {
      if (!waited && placeTaken()) return FULL;
      if (quotaBlocked(workflow)) return QUOTA;
      if (waited && held(task, what)) return HELD;
    }
    const start = () => io.start(workflow, task, receipt, profile, subject);
    let s = 'answer' in detail ? detail.answer : await start();
    // A plugin refusal holds no place, is not retried and stops every launch (DH-2197).
    if (s?.launchBlocked) {
      blockLaunches({ reason: s.launchBlocked, what, workflow, task, receipt, subject, text: String(s.error ?? '') });
      return BLOCKED;
    }
    if (!s?.run && !s?.noWork) holdAnswer(task, `the ${what} of ${task} that answered without a run`, workflow);
    // A READY build refused on the run list (DH-2205) is not refreshed, which cannot help; its first refusal waits a cycle.
    const runListRefused = runList && s?.error === INVENTORY_REFUSAL;
    if (runListRefused && runList === 'wait') { detail.runListRefused = true; return WAITING; }
    // An unreadable reply may have started a run, so it is never started again this cycle (DH-2246).
    if (retry && !runListRefused && !s?.run && !s?.noWork && !s?.unreadable && !s?.olderHb && !s?.deferred && !s?.claimChanged && retryFree(task)) {
      const next = retry();
      if (next === HELD) return HELD;
      if (next) s = await start();
    }
    if (s?.run) {
      detail.run = s.run;
      say(`${what} of ${task} started: run ${s.run}${s.effort ? ` with ${s.effort}` : ''}`);
      runs.push({ id: s.run, workflow, task, status: 'running', live: true, stale: false, started: now, ended: now });
      return true;
    }
    if (s?.deferred) {
      detail.deferredReason = String(s.error ?? 'the launch was deferred');
      tell(`launch-deferred:${task}:${s.error}`, `deferred ${what} of ${task}: ${s.error}`);
      return WAITING;
    }
    if (s?.olderHb) memo.olderHb = true;
    if (s?.olderHb && what !== 'adjudication') {
      tell(`older-hb:${s.olderHb}`, `waiting for hb itself to be updated: ${s.olderHb}`);
      return WAITING;
    }
    if (s?.claimChanged && receipt) return CLAIM_CHANGED;
    const why = String(s?.error ?? 'no reason given');
    if (s?.possibleRun) {
      detail.possibleRun = s.possibleRun;
      inspectRun(task, s.possibleRun);
      return false;
    }
    if (!s?.noWork) detail.startError = why;
    if (!quiet && !s?.noWork && !conflicts.has(task)) needOnce([task], `start:${workflow}:${task}`, `the ${what} of ${task} did not start: ${shortFailure(why)}`);
    return false;
  };
  // A build usually fails to start because its branch still names an older release. hb task refresh merges origin's
  // integration branch into such a branch and does nothing for any other, so it is asked once after a failed start,
  // never while a run of the task is live (that run's own publish refuses a branch that moved). True when it pushed.
  // A merge conflict concerns this task alone and gets its hornbook-conflict repair (DH-1790, startBuild); every other
  // refusal may concern every task, so the caller keeps its stop.
  const refreshed = (task, deferredStart) => {
    if (busy(task)) return false;
    let r;
    try { r = io.refresh(task); } catch (e) {
      if (e.launchDeferred) {
        tell(`refresh-deferred:${task}:${e.message}`, `deferred refresh of ${task}: ${e.message}`);
        return HELD;
      }
      if (/conflicts in/.test(e.message)) conflicts.add(task);
      return false;
    }
    if (r?.outcome !== 'pushed') return false;
    say(`${task} refreshed from harness ${r.release?.from} to ${r.release?.to} and pushed${deferredStart ? '' : '; starting its build again'}`);
    return true;
  };
  // A claimed task whose refresh stopped on a merge conflict (DH-1790): one hornbook-conflict run per claim receipt per
  // pump, then one build under that receipt once the run is recorded passed. The entry { receipt, since, run, named }
  // belongs to the claim with that actor and since; the repair takes no build place.
  const claimRepairs = (memo.claimRepairs ??= new Map());
  const handSteps = (task) => `hb task refresh ${task} --as ${actor} prints the steps that resolve it by hand, then start the build with hb run hornbook-task --task ${task}${onProfile} --as ${actor}`;
  const startRepair = async (task, entry, start = started) => {
    if (held(task, 'conflict repair') || heldRoutes(CONFLICT_RUN).length) return;
    const detail = {};
    const result = await start('conflict repair', CONFLICT_RUN, task, { quiet: true, detail });
    if (result === true) entry.run = detail.run;
    // A deferred, paced, held or placeless start is tried again in a later cycle.
    if (result !== false) return;
    entry.named = true;
    if (detail.possibleRun) return;
    needOnce([task], `claim-repair:${task}:${entry.receipt}`, `${task} stays claimed by ${actor} without a build: its branch conflicts with main and the ${CONFLICT_RUN} repair did not start: ${shortFailure(String(detail.startError ?? 'no work'))}; ${handSteps(task)}`);
  };
  const inTurn = (...args) => dispatch(false, ...args);
  let runListWait = false;
  const startBuild = async (task, attempt, retrying = false, detail = {}) => {
    const start = attempt.fromReady && !retrying ? inTurn : started;
    const refreshHeld = () => retrying && (!unlisted(task, attempt.fromReady) || held(task, 'build'));
    const retry = attempt.mayRefresh ? () => {
      if (refreshHeld()) return HELD;
      const refreshedBranch = refreshed(task, retrying);
      if (refreshedBranch === HELD) return HELD;
      attempt.mayRefresh = false;
      if (!refreshedBranch) return false;
      if (refreshHeld()) return HELD;
      return true;
    } : undefined;
    const runList = attempt.fromReady ? (attempt.runListRefused ? 'stop' : 'wait') : undefined;
    const result = await start('build', 'hornbook-task', task, { retry, receipt: retrying ? attempt.receipt : undefined, quiet: retrying && !attempt.fromReady, runList, detail });
    const { deferredReason = null, startError } = detail;
    if (result === BLOCKED) {
      // The build keeps its claim and starts again under its receipt once the stop ends; no refresh, row or stop line.
      if (memo.launchBlock?.task === task) memo.launchBlock.receipt ??= attempt.receipt;
      if (attempt.fromReady && attempt.receipt) deferred.set(task, attempt);
      return result;
    }
    if (result === WAITING || result === HELD || result === FULL) {
      if (detail.runListRefused) {
        // The first run-list refusal: no deferred row (a restarted pump finds the claim idle), no claim after it this cycle.
        attempt.runListRefused = true;
        runListWait = true;
        say(`the build of ${task} did not start because Archon's run list could not be read; ${task} stays claimed by ${actor} and this pump starts its build again in its next cycle`);
      }
      if (attempt.receipt) {
        // A launcher deferral is recorded so a later pump, also a restarted one, starts this claimed build again.
        if (deferredReason !== null) {
          attempt.reason = deferredReason;
          attempt.at = new Date(now).toISOString();
        }
        deferred.set(task, attempt);
        if (deferredReason !== null) io.recordOutcome?.({ workflow: 'hornbook-task', task, deferred: deferredReason, actor, at: attempt.at, receipt: attempt.receipt });
      } else needOnce([task], `claim-receipt:${task}`, `${task} stays claimed without an early build retry because this pump could not read its claim receipt`);
      return result;
    }
    deferred.delete(task);
    if (detail.possibleRun) {
      if (attempt.fromReady) memo.tried.add('build-start-failed');
      if (attempt.receipt) io.recordOutcome?.({ workflow: 'hornbook-task', task, possibleRun: detail.possibleRun, actor, at: new Date(now).toISOString(), receipt: attempt.receipt, stage: attempt.stage });
      return UNCERTAIN;
    }
    if (result === false && conflicts.has(task)) {
      if (once(`claim-repair:${task}:${attempt.receipt}`)) {
        const entry = { receipt: attempt.receipt, since: claims.get(task)?.since ?? readStatus(task)?.claim?.at, run: null, named: false };
        claimRepairs.set(task, entry);
        await startRepair(task, entry, start);
      }
      return result;
    }
    if (attempt.fromReady && result === false) {
      // A start that fails may fail for every task, so this pump claims no further task.
      memo.tried.add('build-start-failed');
      needOnce([task], `claimed:${task}`, `${task} stays claimed by ${actor} without a build, and this pump claims no further task; start the build with hb run hornbook-task --task ${task}${onProfile} --as ${actor}, then start the pump again`);
    }
    if (retrying && !attempt.fromReady && result === false && startError) {
      // The refused retry is recorded as its own row; the next cycle names it once and stops the retry.
      io.recordOutcome?.({ workflow: 'hornbook-task', task, launchRefused: startError, actor, at: new Date(now).toISOString(), receipt: attempt.receipt, stage: attempt.stage });
      return REFUSED;
    }
    return result;
  };

  // The decisions only a coordinator may take, from the ledger's own brief, read after the recording above.
  const brief = io.brief();
  // A request this pump said from the brief that the brief no longer lists has been handled: said once, then forgotten,
  // so a request that comes back is said again.
  const listed = new Set([...(brief.decisions ?? []).map((d) => `${d.kind}:${d.task}`), ...(brief.next ?? []).map((n) => `next:${n.stage}:${n.id}`)]);
  // An acceptance the brief now holds back for a timed after-landing check (DH-2359) is said as that wait, not as handled.
  const afterLanding = new Map((brief.waiting ?? []).map((w) => [`acceptance:${w.task}`, w]));
  for (const [id, o] of open) {
    if (listed.has(id)) continue;
    open.delete(id);
    for (const key of o.keys) memo.said.delete(key);
    const w = afterLanding.get(id);
    say(w ? `${o.task} waits until ${w.until} for its after-landing check` : `HANDLED: ${o.task} no longer waits for ${o.what}`);
  }
  const holders = new Map((brief.claims ?? []).map((c) => [c.task, c.actor?.id ?? null]));
  const claims = new Map((brief.claims ?? []).map((c) => [c.task, c]));
  const waits = new Set();
  // The pump's actor is the PO of a task, or a PO delegate the task's human PO recorded.
  const poOf = (id, roles) => roles?.poActors ? roles.poActors.includes(actor)
    : roles?.po === actor || (brief.delegations ?? []).some((d) => d.role === 'po' && d.delegate === actor && (d.scope === '*' || d.scope === id) && d.actor === roles?.po && String(d.actor).startsWith('human:'));
  // DH-3012: the parts of a text that no independent reviewer has read (`unread` of the status; an older release names none)
  // are approved by a person or agent on purpose, never by the pump. `first` is what has to come before that approval.
  const UNREAD = 'no independent reviewer has read these parts of its text: ';
  const unreadWhy = (id, s, first = '') => s?.unread?.length ? `${UNREAD}${s.unread.join(', ')}; approve it as it is with ${first}hb task ready ${id} --channel "<approval>" --as <po>, or have it read first with hb task scope-change ${id} --reason "<why>" --regrill --as <po>` : null;
  const movedSince = (s, roles) => !!s?.version && s.version !== roles.version;
  // Under --land and pumpConfirm the PO approves a groom whose READY gate misses only that approval (DH-1291). True when
  // recorded; null when the task is READY or later at this fresh read (approved since the brief, DH-1382); NEXT_CYCLE when
  // its text was saved between the reads; otherwise why not, or false when --land is off.
  const approved = async (id) => {
    if (!land) return false;
    if (brief.settings?.pumpConfirm?.value !== true) return 'the ledger setting pumpConfirm is off';
    if (busy(id)) return 'a run of it is running';
    let s, roles, drafts, accepted;
    try { s = io.status(id); roles = io.roles(id); drafts = io.splitDrafts?.(id, roles.version); accepted = io.acceptedBlockers?.(id, roles.version) ?? []; } catch (e) { return `it could not be read: ${String(e.message).slice(0, 200)}`; }
    if (['READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE', 'CLOSED'].includes(s?.stage)) return null;
    if (movedSince(s, roles)) return NEXT_CYCLE;
    if (s?.startHold) return `it is held: ${s.startHold.reason}`;
    const reasons = s?.gates?.find((g) => g.into === 'READY')?.reasons ?? [];
    if (s?.stage !== 'REFINING' || s.condition || reasons.length !== 1 || reasons[0] !== 'no PO approval for the current version') return `its READY gate needs more: ${reasons.join('; ') || s?.stage}`;
    if (s.open?.task?.length) return 'it has open task findings';
    if (s.fastLane) return 'it is on the fast lane';
    if (roles?.material) return `it has ${roles.material} open material question(s)`;
    if (drafts) return `its last groom left ${drafts.count} split drafts`;
    // An accepted finding is a fault the text still holds until a new version or a later groom round (DH-1971).
    if (accepted.length) return `its counted adjudication accepted the blocker finding${accepted.length === 1 ? '' : 's'} ${accepted.map((f) => `${f.receipt}#${f.finding}`).join(', ')}, which no new version or groom has addressed; groom ${id} again (hb run hornbook-groom --task ${id}${onProfile} --as <coordinator>) or approve READY by hand`;
    if (!poOf(id, roles)) return `${actor} is neither the PO of ${id} (${roles?.po || 'none'}) nor a PO delegate it recorded`;
    const unread = unreadWhy(id, s);
    if (unread) return unread;
    // The advice wait (DH-2146) runs on this cycle's clock from the newest grill at the current version (groomedAt).
    const advice = s.advice?.length ?? 0;
    const from = advice ? Date.parse(s.groomedAt) + ADVICE_WAIT_MS : NaN;
    if (now < from) return `its groom left ${advice} advice finding(s); the pump approves it from ${new Date(from).toISOString().slice(0, 19).replace('T', ' ')} UTC unless it is held`;
    const channel = `approved by hb pump --land under the ledger setting pumpConfirm: the READY gate of ${id} missed only the PO approval of version ${roles.version}; READY recorded by ${actor} as the PO of ${id} or a PO delegate it recorded`;
    try { await io.ready(id, roles.version, channel); } catch (e) {
      // A hold recorded after the status read above is refused by the write itself (--unless-held, DH-2160).
      const hold = String(e.message).match(new RegExp(`${id} is held: ([\\s\\S]*?)(?: \\(until \\S+ is DONE\\))?; nothing recorded`));
      return hold ? `it is held: ${hold[1]}` : `READY was refused: ${String(e.message).slice(0, 300)}`;
    }
    say(`recorded READY for ${id} under pumpConfirm: its groom left only the PO approval missing`);
    return true;
  };
  for (const d of brief.decisions ?? []) {
    // A waiting split is the coordinator's write (DH-1909); it is no wait, so a passed groom is adjudicated as before.
    // A fast-lane offer (DH-2401) is said by the groom loop below from a fresh status read, as before.
    if (d.kind === 'fast-lane') continue;
    if (d.kind === 'split') { ask(`split:${d.task}`, d.task, 'its split', `split:${d.task}:${d.run}`, `split ${d.task} into its ${d.count} children: hb task split ${d.task} --run ${d.run} --as <coordinator>`, d.kind); continue; }
    const why = d.kind === 'po-approval' ? await approved(d.task) : false;
    if (why === null) continue;
    if (d.kind !== 'acceptance') waits.add(d.task);
    if (why === true || why === NEXT_CYCLE) continue;
    const what = d.kind === 'po-approval' ? 'READY approval' : d.kind === 'acceptance' ? 'acceptance' : 'an owner answer';
    const kind = typeof why !== 'string' ? '' : why.startsWith('it is held: ') ? ':held' : why.startsWith('its groom left ') ? ':advice' : why.startsWith(UNREAD) ? ':unread' : '';
    ask(`${d.kind}:${d.task}`, d.task, what, `${d.kind}:${d.task}${kind}`, d.kind === 'po-approval' ? `approve READY for ${d.task}: hb task ready ${d.task} --channel "<approval>" --as <po>${why ? ` (not approved by the pump: ${why})` : ''}`
      : d.kind === 'acceptance' ? `${d.task} waits for acceptance: ${d.text}` : `${d.task} has an open question for the owner: ${d.text}`, d.kind);
  }
  // The pump's own claim that waits for a build and has been quiet for IDLE_MS: at IMPLEMENTING, or at REVIEW for want of
  // a review of its committed work, with no live run, no run or claim activity in that time, no build run since the
  // claim, and hb's own run records read afresh and not listing it. Unreadable times or records are not idle.
  const quiet = (ms) => now - ms >= IDLE_MS;
  const buildPending = (n) => n.stage === 'IMPLEMENTING' ? n.action?.startsWith('run:') : n.stage === 'REVIEW' && n.action?.startsWith('review: no review covering the batch');
  // What hb's own run records say about a task: 'listed' when a run of it has no recorded end, 'not listed' when the
  // list is readable and names none, 'unknown' when the records cannot be read. The idle path keeps unlisted's answer.
  const records = (id, missingIsEmpty = false) => {
    let listed = null;
    try { listed = io.running({ missingIsEmpty }); } catch { /* the records are not known */ }
    return !Array.isArray(listed) ? 'unknown' : listed.includes(id) ? 'listed' : 'not listed';
  };
  const unlisted = (id, missingIsEmpty = false) => records(id, missingIsEmpty) === 'not listed';
  const idle = (n) => {
    const claim = claims.get(n.id), since = Date.parse(claim?.since);
    if (claim?.actor?.id !== actor || !quiet(since) || !quiet(Date.parse(claim.lastActivity ?? claim.since))) return false;
    if (!buildPending(n)) return false;
    if (runs.some((r) => r.task === n.id && (!quiet(r.started) || !quiet(r.ended) || (r.workflow === 'hornbook-task' && r.started >= since)))) return false;
    return unlisted(n.id);
  };
  const readStatus = (id) => { try { return io.status(id); } catch { return null; } };
  const quote = (e) => String(e.message).slice(0, 400);
  // A restarted pump asks nothing about a failed run a decision followed (DH-2986); an unreadable history leaves it asking.
  const decided = (r) => { try { return decidedAfter(io.history?.(r.task) ?? [], r); } catch { return false; } };
  // The role confirm-recheck takes, and the ledger counts a code adjudication from: the task's coordinator or a delegate.
  const coordinates = (roles) => roles?.coordinator === actor || (roles?.coordinators ?? []).includes(actor);
  // The adjudication receipt the ledger holds for a run, or null: an io without the fact, or a failed read, finds none.
  // A found receipt stays found for the life of the pump, so each run's receipt is read until it is found.
  const adjudications = (memo.adjudicated ??= new Map());
  const adjudicatedIn = (id, runId) => {
    if (!adjudications.has(runId)) {
      let found = null;
      try { found = io.adjudicated?.(id, runId)?.receipt ?? null; } catch { /* unreadable: no receipt, as before */ }
      if (found) adjudications.set(runId, found);
    }
    return adjudications.get(runId) ?? null;
  };
  // A deferred launch this project's journal records is pending again for a new pump process; a build run of the task
  // started since the record supersedes it. The same claim, stage and place checks below decide whether it starts.
  const outcomes = io.outcomes?.() ?? new Map();
  for (const [id, o] of outcomes) {
    if (o.actor !== actor || !o.receipt || typeof o.deferred !== 'string' || deferred.has(id)) continue;
    if (superseded.has(`${id}\n${o.at}`)) continue;
    if (runs.some((r) => r.task === id && r.workflow === 'hornbook-task' && r.started >= Date.parse(o.at))) continue;
    deferred.set(id, { receipt: o.receipt, reason: o.deferred, at: o.at });
  }
  for (const id of deferred.keys()) if (holders.get(id) !== actor) deferred.delete(id);
  // A claimed task whose last build failed only on failures the gate classified (DH-1245) gets that build again, once per task per
  // pump, under the idle build path's guards and the claim's receipt; each new fingerprint is one coordinator item, for one fix task.
  // True when the retry started. Any other case keeps the last-build line, which is the alert.
  const retriedClassified = (memo.retriedClassified ??= new Set());
  const retryClassified = async (n, build) => {
    const evidence = build.status === 'failed' ? memo.classified?.get(build.id)?.evidence : null;
    const claim = claims.get(n.id);
    if (!Array.isArray(evidence) || !evidence.length || claim?.actor?.id !== actor || retriedClassified.has(n.id)) return false;
    const fresh = (e) => e?.record === 'new' && ['suite-only', 'flaky', 'baseline'].includes(e.classification);
    if (!evidence.every((e) => e?.classification === 'known' || fresh(e))) return false;
    const status = readStatus(n.id)?.claim;
    const receipt = status?.actor?.id === actor && status.at === claim.since ? status.receipt : undefined;
    if (!receipt || !mine(n.id, 'its build') || !buildFree(n.id) || placeTaken() || held(n.id, 'build') || heldRoutes('hornbook-task').length || quotaBlocked('hornbook-task')) return false;
    retriedClassified.add(n.id);
    const result = await started('build', 'hornbook-task', n.id, { receipt });
    if (result === FULL || result === BLOCKED) retriedClassified.delete(n.id);
    if (result !== true) return false;
    const added = evidence.filter(fresh);
    for (const e of added) needOnce([n.id], `fingerprint:${e.fingerprint}`, `${e.check} test ${e.id} failed with the new fingerprint ${e.fingerprint} (${e.classification}) and the build of ${n.id} was started again; file one fix task for it`);
    if (!added.length) say(`${n.id}: its last build failed only on failures already classified by a recorded fingerprint; started it again`);
    return true;
  };
  // A run that ended on a verified quota stop of a team that opted in to failover is continued on the next allowed same-class
  // profile (DH-1173): asked once per source and pump, and only where an ordinary launch of its workflow has a free slot
  // now, with the same route, quota and profile holds. A hold is one coordinator item naming its reason; it starts nothing.
  if (io.handoffs && io.handoff) {
    let sources = [];
    try { sources = io.handoffs() ?? []; } catch (e) { tell('handoff:read', `the quota-stopped runs could not be read (${String(e.message).slice(0, 200)}); this pump continues none of them now`); }
    for (const src of sources) {
      const wf = src.workflow;
      if (!['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate'].includes(wf) || memo.tried.has(`handoff:${src.run}`)) continue;
      if (src.task && !mine(src.task, `the handoff of run ${src.run}`)) continue;
      const free = !economy || wf === 'hornbook-adjudicate' ? live(wf).length < (wf === 'hornbook-task' ? builds : grooms)
        : wf === 'hornbook-task' ? buildFree(src.task) : !roleFull('refine', 'groom');
      if (!free || heldRoutes(wf).length || quotaBlocked(wf)) continue;
      if (placeTaken()) break;
      memo.tried.add(`handoff:${src.run}`);
      let out;
      try {
        out = await launch(() => io.handoff(src.run));
        if (out === FULL) { memo.tried.delete(`handoff:${src.run}`); break; }
      } catch (e) { holdAnswer(src.task, `the handoff of run ${src.run}`, wf); needOnce([src.task], `handoff:${src.run}:error`, `run ${src.run}${src.task ? ` of ${src.task}` : ''} stopped on a usage limit and its handoff failed: ${shortFailure(String(e.message))}; inspect it with hb run --handoff ${src.run} --as ${actor}`); continue; }
      if (out?.state === 'started' && out.successor) {
        say(`run ${src.run}${src.task ? ` of ${src.task}` : ''} stopped on a usage limit and was continued as run ${out.successor}${out.reason ? ` (${out.reason})` : ''}`);
        runs.push({ id: out.successor, workflow: wf, task: src.task ?? null, status: 'running', live: true, stale: false, started: now, ended: now });
      } else {
        holdAnswer(src.task, `the handoff of run ${src.run}`, wf);
        needOnce([src.task], `handoff:${src.run}:${createHash('sha256').update(String(out?.reason ?? '')).digest('hex').slice(0, 12)}`, `run ${src.run}${src.task ? ` of ${src.task}` : ''} stopped on a usage limit and was not continued: ${String(out?.reason ?? 'no reason given').slice(0, 400)}; nothing was started for it`);
      }
    }
  }
  // The claim repairs (DH-1790), with or without --land: an entry ends when the brief shows another claim or the task
  // left IMPLEMENTING, or once the build after a passed repair started; a repair that failed is named once and kept, so
  // nothing more starts for that claim.
  for (const [task, entry] of claimRepairs) {
    const claim = claims.get(task), row = (brief.next ?? []).find((n) => n.id === task);
    if (claim?.actor?.id !== actor || (entry.since && claim.since !== entry.since) || (row && row.stage !== 'IMPLEMENTING')) { claimRepairs.delete(task); continue; }
    entry.since ??= claim.since;
    if (entry.named) continue;
    if (!entry.run) { if (!busy(task)) await startRepair(task, entry); continue; }
    const r = runs.find((x) => x.id === entry.run);
    if (!r || r.live || r.stale || r.status === 'paused') continue;
    const verdict = recorded.get(r.id);
    if (verdict === 'passed') {
      if (busy(task) || !buildFree(task) || !mine(task, 'its build after the conflict repair') || held(task, 'build') || heldRoutes('hornbook-task').length) continue;
      const result = await started('build', 'hornbook-task', task, { receipt: entry.receipt });
      // A refused start has said its line; a deferred, paced or placeless one is tried again in a later cycle.
      if (result === true || result === false || result === CLAIM_CHANGED) claimRepairs.delete(task);
    } else if (['failed', 'cancelled'].includes(r.status) || verdict === 'blocked') {
      entry.named = true;
      needOnce([task], `claim-repair:${task}:${entry.receipt}`, `${task} stays claimed by ${actor} without a build: the ${CONFLICT_RUN} run ${r.id} of its conflict with main ${verdict === 'blocked' ? 'was recorded blocked' : r.status}, its conflict-handoff.json says why, and this pump starts nothing more for this claim; ${handSteps(task)}`);
    }
  }
  // The REVIEW tasks whose request waits for repairConflicts(), and the repair run whose recheck this pump starts, by task
  // (null once this pump confirmed that recheck).
  const afterRepairs = [], recheckedBy = new Map();
  for (const n of brief.next ?? []) {
    if (!['IMPLEMENTING', 'REVIEW', 'VERIFY'].includes(n.stage) || busy(n.id)) continue;
    // A claim whose conflict repair this pump follows is left to that repair.
    if (claimRepairs.has(n.id)) continue;
    // Under --land the landing step below takes the tasks at VERIFY and names what it cannot land.
    if (land && n.stage === 'VERIFY') continue;
    // Another actor's claimed work is that actor's to run.
    if (n.stage === 'IMPLEMENTING' && holders.has(n.id) && holders.get(n.id) !== actor) continue;
    // A refusal or an unconfirmed start supersedes the deferral while the claim and stage stand.
    const outcome = outcomes.get(n.id);
    if ((outcome?.possibleRun || typeof outcome?.launchRefused === 'string') && buildPending(n)) {
      const since = Date.parse(outcome.possibleRun ? outcome.at : claims.get(n.id)?.since);
      const ran = runs.some((r) => r.task === n.id && r.workflow === 'hornbook-task'
        && ((outcome.possibleRun && r.id === outcome.possibleRun) || r.started >= since));
      const fresh = ran ? null : readStatus(n.id);
      if (fresh && fresh.claim?.receipt === outcome.receipt && fresh.claim?.actor?.id === actor && (!outcome.stage || outcome.stage === n.stage)) {
        if (outcome.possibleRun) inspectRun(n.id, outcome.possibleRun);
        else need([n.id], `launchRefused:${n.id}:${outcome.at}`, `the deferred build of ${n.id} was refused: ${outcome.launchRefused}; start it with hb run hornbook-task --task ${n.id}${onProfile} --as ${actor}`);
        deferred.delete(n.id);
        continue;
      }
    }
    const pending = deferred.get(n.id);
    if (pending && buildPending(n)) {
      const fresh = readStatus(n.id);
      if (!fresh) continue;
      if (fresh.claim?.receipt !== pending.receipt || fresh.claim?.actor?.id !== actor) {
        dropped(n.id, pending.at);
        // The brief can still carry the old claim's idle time.
        continue;
      }
      if (fresh.stage !== n.stage || fresh.condition) continue;
      if (fresh.stage === 'REVIEW') {
        const reason = fresh.gates?.find((g) => g.into === 'VERIFY')?.reasons?.[0];
        // Findings kept over a change of hands are what this build repairs (DH-3060).
        if (fresh.open?.code?.length || fresh.open?.owed?.some((f) => !f.kept) || !reason?.startsWith('no review covering the batch')) continue;
      }
      const since = Date.parse(claims.get(n.id)?.since);
      if (Number.isFinite(since) && runs.some((r) => r.task === n.id && r.workflow === 'hornbook-task' && r.started >= since)) dropped(n.id, pending.at);
      else {
        pending.stage = fresh.stage;
        // A listed run still holds the retry; unreadable records are no proof of one, so the launcher's own checks decide.
        const occupying = live('hornbook-task').length;
        const listed = records(n.id, pending.fromReady);
        const why = !Number.isFinite(since) ? 'its claim time cannot be read'
          : listed === 'listed' ? "hb's run records list a run of it"
          : economy ? (buildFree(n.id) ? null : 'no place of its role is free in the agent pool')
          : occupying >= builds ? `no build place (${occupying} of ${builds} running)` : null;
        const ours = mine(n.id, 'its build');
        if (ours && why) { tell(`deferred-wait:${n.id}:${pending.receipt}:${why}`, `deferred build of ${n.id} is not retried yet: ${why}`); continue; }
        if (!ours || placeTaken() || held(n.id, 'build') || heldRoutes('hornbook-task').length || quotaBlocked('hornbook-task')) continue;
        if (pending.reason) tell(`retrying:${n.id}:${pending.receipt}`, `retrying the deferred build of ${n.id}: ${pending.reason}`);
        const result = await startBuild(n.id, pending, true);
        if (result !== false || pending.fromReady) continue;
        once(`idle:${n.id}`);
      }
    }
    // A claim of the pump's actor whose last build this pump released after a restart gets one build per released run,
    // under the claim's receipt and within the build limit, places, pacing and holds, without idle()'s wait (DH-1972). A
    // start that waits is tried again in a later cycle; a refused one is named once.
    const lastBuild = buildPending(n) && holders.get(n.id) === actor ? last('hornbook-task', n.id) : null;
    if (lastBuild && released(lastBuild) && !memo.tried.has(`restart:${lastBuild.id}`) && mine(n.id, 'its build') && buildFree(n.id)
      && !placeTaken() && !quotaBlocked('hornbook-task') && !held(n.id, 'build') && !heldRoutes('hornbook-task').length) {
      once(`restart:${lastBuild.id}`);
      const claim = readStatus(n.id)?.claim;
      const receipt = claim?.actor?.id === actor && claim.at === claims.get(n.id)?.since ? claim.receipt : undefined;
      const detail = {};
      const result = await startBuild(n.id, { receipt }, true, detail);
      const { startError } = detail;
      if ([WAITING, HELD, FULL, QUOTA, BLOCKED].includes(result)) memo.tried.delete(`restart:${lastBuild.id}`);
      else if (result !== true && startError) needOnce([n.id], `restart:${lastBuild.id}`, `the build of ${n.id} after its released run ${lastBuild.id} did not start: ${shortFailure(startError)}; start it with hb run hornbook-task --task ${n.id}${onProfile} --as ${actor}`);
      continue;
    }
    if (n.stage === 'REVIEW' && await weighRecheck(n)) continue;
    // A claim of the pump's actor that owes only repair evidence for accepted findings, or the build of a repaired merge
    // that still fails a check, gets its repair build, once per pump or failed merge, within the build limit and only when
    // no build of it started since its last adjudication or that merge's record (DH-1705, DH-3149). A repair build that
    // ended keeps the last-build line below, the existing failure handling.
    // DH-3161: a merge that still owes its build gets one more once findings of the build were accepted, and again when hb
    // released that build; a build that a person cancelled since is theirs to start again.
    const status = n.action?.startsWith('repair:') ? readStatus(n.id) : null, owed = status?.repairOwed;
    let cancelled = null;
    if (n.stage === 'REVIEW' && n.action?.startsWith('repair:') && holders.get(n.id) === actor) {
      const build = last('hornbook-task', n.id), adjudicated = last('hornbook-adjudicate', n.id), recordedAt = Date.parse(owed?.at);
      const weighed = !owed || status.open?.owed?.some((f) => !f.kept) ? adjudicated?.started : undefined;
      cancelled = owed && runs.find((r) => r.workflow === 'hornbook-task' && r.task === n.id && r.status === 'cancelled' && !released(r)
        && r.started >= recordedAt && !(weighed > r.started) && !(build?.started > r.started));
      const again = weighed > build?.started ? adjudicated.id : !build || recordedAt > build.started ? '' : owed && released(build) ? build.id : null;
      const key = `repair:${n.id}:${owed ? `${owed.run}:${again}` : ''}`;
      if (again !== null && !cancelled && !memo.tried.has(key)) {
        if (buildFree(n.id) && mine(n.id, 'its repair build') && !held(n.id, 'build') && !heldRoutes('hornbook-task').length) {
          once(key);
          const result = await started(owed ? `repair build (${failedMergeText(owed)})` : 'repair build', 'hornbook-task', n.id);
          if (result === true) continue;
          // A paced, deferred or waiting start is tried again in a later cycle; a refused one has said its line.
          if (result !== false) { memo.tried.delete(key); continue; }
        } else if (owed && (economy || builds > 0) && holdsRole(n.id)) continue; // it waits for a place or the end of a hold, and nobody is asked
      }
    }
    // An idle claim gets its first build, once per pump and within the build limit; a started build is a live run that
    // step (c) and the grooms count, and a task not started keeps the line below.
    if (idle(n) && mine(n.id, 'its build') && buildFree(n.id) && !memo.tried.has(`idle:${n.id}`)
      && !placeTaken() && !quotaBlocked('hornbook-task')) {
      if (held(n.id, 'build') || heldRoutes('hornbook-task').length) continue;
      once(`idle:${n.id}`);
      const claim = readStatus(n.id)?.claim;
      const receipt = claim?.actor?.id === actor && claim.at === claims.get(n.id)?.since ? claim.receipt : undefined;
      const result = await startBuild(n.id, { receipt });
      if (result === WAITING || result === HELD || result === FULL || result === BLOCKED) memo.tried.delete(`idle:${n.id}`);
      if (result !== false) continue;
    }
    const build = n.stage === 'IMPLEMENTING' || n.action?.startsWith('repair:') ? last('hornbook-task', n.id) : null;
    // An ended build still being recorded gets neither its retry nor any request yet, at any stage (DH-2237, DH-2240).
    const ended = last('hornbook-task', n.id);
    if (ended && ['completed', 'failed'].includes(ended.status) && !recorded.has(ended.id) && beingRecorded(ended)) continue;
    if (build && await retryClassified(n, build)) continue;
    // A failed build of the pump's own claim whose coordinator items all have recorded answers is continued as the same
    // run, once per source run, by the rule hb task next-step and hb deliver use and under the restart path's guards
    // (DH-2284). A wait for a place, quota or hold takes no try; every other stop keeps the request line below. The cheap
    // guards run before the continuation read, which starts processes, and a run in quota custody is left to its handoff
    // as hb deliver leaves it (DH-2290).
    if (io.continuation && io.resume && ['IMPLEMENTING', 'REVIEW'].includes(n.stage) && holders.get(n.id) === actor && ended?.status === 'failed') {
      if (memo.said.has(`resume:${ended.id}:refused`)) continue;
      let next = null;
      // A missing sign-in is the one stop under which the record is still read: the build waits for it and asks for nothing.
      const signInWait = memo.launchBlock?.reason === 'sign-in';
      if (!memo.tried.has(`resume:${ended.id}`) && mine(n.id, 'its build') && buildFree(n.id) && !placeTaken() && (signInWait || !quotaBlocked('hornbook-task'))
        && !held(n.id, 'build') && !heldRoutes('hornbook-task').length) {
        try { if (!io.custody?.(ended.id)) next = io.continuation(n.id); } catch { /* unreadable: the request line */ }
      }
      if (next?.action === 'resume' && next.run === ended.id) {
        if (signInWait) continue;
        once(`resume:${ended.id}`);
        let out;
        try { out = await launch(() => io.resume(ended.id)); }
        catch (e) {
          needOnce([n.id], `resume:${ended.id}:refused`, `run ${ended.id} of ${n.id} has every coordinator item answered, but its resume was refused: ${shortFailure(String(e.message))}; run it by hand with hb run --resume ${ended.id} --as ${actor}`);
          continue;
        }
        // The try is given back (DH-3086).
        if (out?.launchBlocked) {
          memo.tried.delete(`resume:${ended.id}`);
          blockLaunches({ reason: out.launchBlocked, what: 'build', workflow: 'hornbook-task', task: n.id, text: String(out.error ?? '') });
          continue;
        }
        if (out === FULL) memo.tried.delete(`resume:${ended.id}`);
        else {
          say(`resumed run ${ended.id} of ${n.id}: every coordinator item had a recorded answer, and the same run continues`);
          runs.push({ id: ended.id, workflow: 'hornbook-task', task: n.id, status: 'running', live: true, stale: false, started: now, ended: now });
          continue;
        }
      }
    }
    if (n.stage === 'REVIEW' && n.action?.startsWith('review:') && unrecordedRepair(n.id)) continue;
    // A REVIEW task with a completed conflict repair is asked after repairConflicts(), which may start its recheck (DH-2147).
    if (n.stage === 'REVIEW' && !build && !owed && last(CONFLICT_RUN, n.id)?.status === 'completed') { afterRepairs.push(n); continue; }
    ask(`next:${n.stage}:${n.id}`, n.id, `the coordinator at ${n.stage}`, `${n.stage}:${n.id}:${(cancelled || build)?.id ?? ''}${owed ? `:${holders.get(n.id)}` : ''}`,
      // The action itself holds the reason once a build of the merge has ended.
      `${n.id} is ${n.stage}${owed && !n.action.includes(failedMergeText(owed)) ? `, because ${failedMergeText(owed)}` : ''}${
        cancelled ? ` and its last build ${cancelled.id.slice(0, 8)} was cancelled` : build ? ` and its last build ${build.id.slice(0, 8)} ended ${recorded.get(build.id) ?? build.status}` : ''}: ${n.action}`);
  }

  // Under the ledger setting pumpConfirm, an adjudication that accepts and defers no finding needs no judgement: when
  // this pump's actor is the task's PO or a PO delegate the PO recorded, it confirms the proposal by its digest and
  // records READY on the version the adjudication weighed. True when done; NEXT_CYCLE when the task was saved between the
  // reads; otherwise why not, or false when the setting is off or this adjudication was tried before. Both writes refuse
  // on their own if the task version moved. One left for its unread parts is weighed again in every cycle from the answer
  // kept here, without reading the ended run again, so its request goes on naming them and a recheck lets it through.
  const kept = (memo.unreadAdjudications ??= new Map());
  const confirmed = async (id, run) => {
    if (brief.settings?.pumpConfirm?.value !== true) return false;
    if (memo.tried.has(`confirmed:${run.id}`)) return true;
    if (!once(`confirm:${run.id}`) && !kept.has(run.id)) return false;
    let roles;
    try { roles = io.roles(id); } catch (e) { return `its roles could not be read: ${e.message}`; }
    if (!poOf(id, roles)) return `${actor} is neither the PO of ${id} (${roles?.po || 'none'}) nor a PO delegate it recorded`;
    // Unread parts are known from the status alone, so one that cannot be read confirms nothing and is read again.
    const again = () => { if (!kept.has(run.id)) memo.tried.delete(`confirm:${run.id}`); };
    let s;
    try { s = io.status?.(id); } catch (e) { again(); return `its status could not be read: ${String(e.message).slice(0, 200)}`; }
    if (movedSince(s, roles)) { again(); return NEXT_CYCLE; }
    if (s?.startHold) return `it is held: ${s.startHold.reason}`;
    let out = kept.get(run.id);
    try { out ??= await io.check(run.id); } catch (e) { return `it could not be read: ${e.message}`; }
    let proposal;
    try { proposal = JSON.parse(out?.proposal?.text); } catch { return 'it has no readable proposal'; }
    const findings = Array.isArray(proposal?.findings) ? proposal.findings : [];
    if (out.verdict !== 'passed' || proposal.subject !== 'task' || !findings.length) return 'it has no passed proposal on task findings';
    const standing = findings.filter((f) => f?.disposition !== 'rejected');
    if (standing.length) return `it ${[...new Set(standing.map((f) => f?.disposition))].join(' and ')} ${standing.length} of ${findings.length} findings, which needs judgement`;
    if (proposal.taskVersion !== roles.version) return `${id} changed since the adjudication weighed it`;
    const unread = unreadWhy(id, s, `hb run --check ${run.id} --digest <digest> --as <coordinator>, then `);
    if (unread) { kept.set(run.id, out); return unread; }
    kept.delete(run.id);
    try { await io.confirm(run.id, out.proposal.digest); } catch (e) { return `its confirmation was refused: ${e.message}`; }
    const channel = `confirmed by hb pump under the ledger setting pumpConfirm: adjudication run ${run.id} rejects all ${findings.length} findings and accepts or defers none (proposal sha256 ${out.proposal.digest}); READY recorded by ${actor} as the PO of ${id} or a PO delegate it recorded`;
    try { await io.ready(id, proposal.taskVersion, channel); } catch (e) { return `the adjudication is confirmed, but READY was refused: ${e.message}`; }
    say(`confirmed adjudication ${run.id.slice(0, 8)} of ${id} (${findings.length} findings rejected, none accepted or deferred) and recorded READY under pumpConfirm`);
    memo.tried.add(`confirmed:${run.id}`);
    return true;
  };

  // (b) A groom that passed is followed by its adjudication; an adjudication that ended waits for the coordinator.
  // Higher priority first, the ledger's order within a priority; a row without priority ranks as medium.
  const refining = io.refining().filter((t) => !t.condition && !waits.has(t.id)).sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));
  // A regrill makes a groom that began before it a groom of the task's earlier text: it is not adjudicated, and it does not keep the task from a new groom.
  const regrilled = (t, groom) => !!t.regrill && groom.started < Date.parse(t.regrill);
  // A PO decline of the version a groom produced sends the task back for redrafting the same way, without the wait (DH-1826).
  const redraft = (t, groom) => !!t.declined && groom.started < Date.parse(t.declined);
  // So does the owner who sends the task back to REFINING (hb task reject), with the wait of a regrill (DH-3199).
  const ownerSentBack = (t, groom) => !!t.sentBack && groom.started < Date.parse(t.sentBack);
  // A passed groom with no open material task finding has nothing to adjudicate (DH-2183): it starts none, and a task that
  // waits on PO questions is named. A status or roles read that fails, or a status without open findings, keeps the start.
  const nothingToWeigh = (id) => {
    let s, roles;
    try { s = io.status(id); roles = io.roles(id); } catch { return false; }
    if (!Array.isArray(s?.open?.task) || s.open.task.length) return false;
    if (roles?.material) need([id], `questions:${id}:${roles.version ?? ''}`, `${id} waits on ${roles.material} open material question(s) for the PO: answer each with hb task answer ${id} --question <n> --decision <text> --as ${roles.po || '<po>'}`, { kind: 'question' });
    return true;
  };
  const groomed = new Set();
  // A groom stopped from outside counts as no groom: its task is groomed again, and the start names the stopped run.
  const stopped = new Map();
  for (const t of refining) {
    const groom = last('hornbook-groom', t.id);
    if (!groom || regrilled(t, groom) || redraft(t, groom) || ownerSentBack(t, groom)) continue;
    if (!groom.live && interrupted.has(groom.id)) { stopped.set(t.id, groom.id); continue; }
    groomed.add(t.id);
    if (busy(t.id) || !recorded.has(groom.id)) continue;
    // Any adjudication after the groom keeps a new one from starting, but only one of task findings is weighed here: a
    // code adjudication is not the adjudication of a groom (a run with no subject, as from an older Archon row, counts).
    const latest = last('hornbook-adjudicate', t.id);
    const adjudication = last('hornbook-adjudicate', t.id, (r) => r.subject !== 'code');
    const again = `groom ${t.id} again with hb run hornbook-groom --task ${t.id}${onProfile} --as ${actor}, or approve READY`;
    if (recorded.get(groom.id) === 'retired') need([t.id], `groom-retired:${groom.id}`, `the last groom of ${t.id} (run ${groom.id}) was retired with hb run --retire; start a new groom with hb run hornbook-groom --task ${t.id}${onProfile} --as ${actor}`);
    else if (recorded.get(groom.id) !== 'passed') need([t.id], `groom:${groom.id}`, `the groom of ${t.id} did not pass (run ${groom.id}); read it with hb run --check ${groom.id} --as ${actor}, fix the cause, then start it again with hb run hornbook-groom --task ${t.id}${onProfile} --as ${actor}`);
    else if (latest && latest.started >= groom.started && !(adjudication && adjudication.started >= groom.started)) need([t.id], `groomed:${groom.id}`, `${t.id} is REFINING after its groom passed (run ${groom.id}) and no adjudication of task findings followed it; ${again}`);
    else if (latest && latest.started >= groom.started) {
      // A receipt that already names the run is not inspected or confirmed again: a new --digest could only be refused.
      const receipt = adjudicatedIn(t.id, adjudication.id);
      if (receipt) { need([t.id], `adjudication:${adjudication.id}`, `the adjudication of ${t.id} (run ${adjudication.id}) is already recorded in ${receipt}; ${again}`); continue; }
      const why = await confirmed(t.id, adjudication);
      if (why !== true && why !== NEXT_CYCLE) need([t.id], `adjudication:${adjudication.id}${typeof why === 'string' && why.startsWith(UNREAD) ? ':unread' : ''}`, `the adjudication of ${t.id} ended (run ${adjudication.id}); hb run --check ${adjudication.id} --as ${actor} prints the proposal and its digest, and --digest confirms it; then groom ${t.id} again or approve READY${why ? ` (not confirmed by the pump: ${why})` : ''}`);
    } else if (nothingToWeigh(t.id)) continue;
    else if (!placeTaken() && !quotaBlocked('hornbook-adjudicate') && !memo.tried.has(`adjudicate:${groom.id}`) && mine(t.id, 'its adjudication') && !held(t.id, 'adjudication') && !heldRoutes('hornbook-adjudicate').length && once(`adjudicate:${groom.id}`)) {
      if ([HELD, FULL, BLOCKED].includes(await started('adjudication', 'hornbook-adjudicate', t.id))) memo.tried.delete(`adjudicate:${groom.id}`);
    }
  }

  let nb = live('hornbook-task').length, ng = live('hornbook-groom').length;
  await launch(async () => {
    try { await freshStarts(); } finally { await starts.drain(); }
  });

  async function freshStarts() {
    // (c) Builds first: claim and start the READY tasks hb task next proposes while a build place is free. With no
    // build place at all, or when the ledger proposes fewer tasks than it has free places, nothing more is READY to
    // build, and the grooms are not held back by the builds.
    // Wait for the first available place, then share one ledger snapshot across both queues.
    let readyIds = [], batched = false;
    const mineToStart = (id, what) => {
      if (io.rolesBatch && !batched && !read.has(id)) {
        batched = true;
        const waiting = refining.filter((t) => !t.groomHold && !groomed.has(t.id)).map((t) => t.id);
        const ids = [...new Set([...readyIds, ...waiting])].filter((task) => !read.has(task));
        let roles;
        try { roles = io.rolesBatch(ids); } catch { roles = []; }
        ids.forEach((task, i) => read.set(task, roles[i] ?? {}));
      }
      return mine(id, what);
    };
    let noneReady = builds === 0;
    // A held build route fills no place, so it neither claims a READY task nor keeps the grooms back: work on the free
    // routes goes on while the READY tasks wait.
    if ((economy || builds > 0) && heldRoutes('hornbook-task').length) noneReady = true;
    else if ((economy || nb < builds) && !memo.tried.has('build-start-failed')) {
      let journal = null;
      try { io.journal?.(); } catch (e) { journal = e.message; }
      if (journal) {
        // Every build launch refuses a damaged run journal (DH-2157), so no READY task is claimed; grooms go on.
        need(NO_TASK, `journal:${journal}`, `builds wait for the run journal recovery: ${journal}; this pump claims and starts no new build until the journal reads again, and grooms go on`);
        noneReady = true;
      } else if (quotaBlocked('hornbook-task')) {
        // No task is claimed: the build's own account is limited (grooms whose own accounts allow still run), or a provider
        // is missing and nothing starts (DH-2172).
        noneReady = true;
      } else {
        let proposed = { ids: [], free: 0 }, read = false;
        // Under economy up to agentPool.total proposals, so a full role's task is skipped and the next one of a free role is taken.
        try { proposed = economy ? io.propose(economy.total, proposalPlaces()) : io.propose(builds - nb); read = true; } catch (e) { need(NO_TASK, `next:${e.message}`, `the next READY tasks could not be read: ${e.message.slice(0, 300)}`); }
        noneReady = proposed.ids.length < Math.min(builds - nb, proposed.free);
        // A READY task passed over for a dependency is said once per wait (DH-1898); a dependency held from grooming or
        // paused cannot move, so that one asks the coordinator to order the tasks. A wait changes no claim or start.
        // The dependencies of a task that asked are read again each time, so its request closes once they can move.
        const asked = [], stuckTasks = (memo.stuckTasks ??= new Set());
        for (const w of proposed.waits ?? []) {
          const list = w.list.join(', ');
          const first = once(`ready-wait:${w.id}:${list}`);
          if (!first && !stuckTasks.has(w.id)) continue;
          let stuck = false;
          for (const dep of w.list.map((item) => item.match(/^dependency (\S+)/)?.[1]).filter(Boolean)) {
            let s = null;
            try { s = io.status(dep); } catch { /* an unreadable status keeps the plain line */ }
            const why = s?.groomHold ? `${dep} is held from grooming (${s.groomHold.reason})` : s?.condition === 'PAUSED' ? `${dep} is paused` : null;
            if (!why) continue;
            stuck = true;
            stuckTasks.add(w.id);
            const key = `ready-wait:${w.id}:${dep}:${list}`;
            asked.push(key);
            needOnce([w.id], key, `${w.id} is READY and waits on ${dep}, which cannot move: ${why}; decide the order: override the dependency with hb task override ${w.id} --dependency ${dep} --reason <why>, or clear the hold or resume ${dep}`);
          }
          if (first && !stuck) tell(`ready-wait:${w.id}:${list}`, `${w.id} is READY and waits (${list}); this pump builds it once each dependency has landed (ACCEPTANCE or DONE) or is overridden with hb task override ${w.id} --dependency <dep> --reason <why>`);
        }
        if (read) requests.settle(['ready-wait:'], { except: asked });
        // A READY task under a start hold (DH-2146) is said once per hold; hb task next proposes it again once the hold lifts.
        for (const h of proposed.held ?? []) {
          tell(`start-hold:${h.id}:${h.reason}:${h.until ?? ''}`, `${h.id} is READY and held (${h.reason}); this pump builds it once ${h.until ? `${h.until} is DONE` : `hb task start-hold ${h.id} --clear --reason <why> is recorded`}`);
        }
        // A READY task held back because its paths overlap a claimed task's is said once per hold; a hold the reply no longer
        // lists is forgotten, so one that comes back, or names another task or other paths, is said again (DH-1966).
        if (read) {
          const before = memo.pathHolds ?? new Set();
          memo.pathHolds = new Set();
          for (const h of proposed.holds ?? []) {
            const paths = h.paths.join(', ');
            const key = `${h.id}\n${h.other}\n${paths}`;
            if (!before.has(key)) say(`${h.id} is READY and waits for the build of ${h.other} to end: both change ${paths}; this pump builds it once that build ends`);
            memo.pathHolds.add(key);
          }
        }
        for (const other of proposed.outside ?? []) roleNotice(other.id, 'its build', other);
        readyIds = proposed.ids;
        for (const id of readyIds) {
          if (starts.full()) await starts.drain();
          if (memo.tried.has('build-start-failed') || runListWait || (!economy && nb + starts.count('hornbook-task') >= builds)) break;
          if (quotaBlocked('hornbook-task')) break; // a warn account keeps at most one live run of the workflow
          if (placeTaken()) break;
          if ((economy && !buildFree(id)) || !mineToStart(id, 'its build') || held(id, 'build')) continue;
          let receipt;
          try { receipt = io.claim(id); } catch (e) { needOnce([id], `claim:${id}`, `${id} could not be claimed: ${e.message.slice(0, 300)}`); continue; }
          // The claim takes seconds; a hand launch may have begun meanwhile. A held task keeps its claim.
          if (held(id, 'build')) continue;
          const attempt = { receipt, fromReady: true, mayRefresh: true };
          if (placeTaken()) { await startBuild(id, attempt); break; }
          if (economy && !buildFree(id)) continue;
          starts.add('hornbook-task', id, async answer => {
            if (await startBuild(id, attempt, false, { answer }) === true) nb++;
          });
        }
      }
    }

    // (d) Grooms: up to the limit, and never more grooms than builds unless nothing is READY to build (economy: see below).
    for (const t of refining) {
      if (starts.full() || (!economy && ng + starts.count('hornbook-groom') >= grooms)) await starts.drain();
      const grooming = ng + starts.count('hornbook-groom');
      // Under economy the refine role's places replace the grooms limit and the grooms-to-builds rule.
      if (economy ? roleFull('refine', 'groom') : grooming >= grooms || !(nb + starts.count('hornbook-task') > grooming || noneReady)) break;
      if (heldRoutes('hornbook-groom').length) break;
      if (placeTaken() || quotaBlocked('hornbook-groom')) break;
      // A task groomed before is not groomed again here: what follows a groom is a coordinator's decision. A regrill, or
      // the owner who sent the task back, asks for one more after the wait, and a PO decline at once; the key names each
      // so that the pump starts it once.
      if (groomed.has(t.id) || busy(t.id) || [t.regrill, t.sentBack].some((time) => now < Date.parse(time) + REGRILL_WAIT_MS)) continue;
      // A paused run of the task puts off every new start of it (matchingTaskRun), so no groom starts while one stands;
      // its cancel is named once per run (DH-2382). A run hb retired is settled here as in (a).
      const pausedOwn = runs.filter((r) => r.status === 'paused' && r.task === t.id && recorded.get(r.id) !== 'retired');
      if (pausedOwn.length) {
        for (const r of pausedOwn) needOnce([t.id], `paused-groom:${r.id}`, `${t.id} waits for a groom, but its run ${r.id} (${r.workflow}) is paused and hb puts off every new start of ${t.id} while it stands, so this pump starts no groom of it; cancel the run first (its commits stay on the task branch): hb run --cancel ${r.id} --as ${actor}`);
        continue;
      }
      const key =`groom:${t.id}${t.regrill ? `:${t.regrill}` : ''}${t.declined ? `:declined:${t.declined}` : ''}${t.sentBack ? `:sent-back:${t.sentBack}` : ''}${stopped.has(t.id) ? `:${stopped.get(t.id)}` : ''}`;
      if (memo.tried.has(key)) continue;
      // A groom hold (DH-1627) is on the list row, so a held task costs no status read; the fresh read below catches a new one.
      const holdOf = (x) => x?.groomHold && tell(`groom-hold:${t.id}:${x.groomHold.reason}`, `${t.id} is held from grooming (${x.groomHold.reason}); this pump grooms it once hb task groom-hold ${t.id} --clear --reason <why> is recorded`);
      if (t.groomHold) { holdOf(t); continue; }
      if (!mineToStart(t.id, 'its groom') || held(t.id, 'groom')) continue;
      // The list was read at the start of the cycle, and starting the runs before this one can take minutes: a task the
      // PO approved meanwhile is no longer REFINING, so its stage is read again here. An unreadable stage starts nothing.
      let fresh;
      try { fresh = io.status(t.id); } catch (e) { tell(`status:${t.id}`, `${t.id}'s stage could not be read again (${e.message.slice(0, 200)}); this pump starts no groom of it now`); continue; }
      const unwanted = groomUnwanted(fresh);
      if (unwanted?.kind === 'stage') {
        tell(`stage:${t.id}:${fresh?.stage}:${fresh?.condition ?? ''}`, `${t.id} is ${fresh?.stage ?? 'of no known stage'}${fresh?.condition ? ` and ${fresh.condition}` : ''} now, no longer REFINING with no condition as this cycle's list said; this pump skips its groom`);
        continue;
      }
      if (unwanted?.kind === 'hold') { holdOf(fresh); continue; }
      // A confirmed lane skips grooming when only the PO's approval is missing.
      if (unwanted) continue;
      if (fresh.fastLaneProposal?.eligible) {
        needOnce([t.id], `fast-lane:${t.id}`, `inspect the fast-lane proposal for ${t.id}; ${LANE_QUESTION}; confirm with ${fresh.fastLaneProposal.command} or take the full route with hb task fast-lane ${t.id} --full --as ${actor}`, { kind: 'fast-lane' });
        continue;
      }
      // A groom now would find the code a declared dependency adds missing (DH-1307); said once per task and list.
      if (fresh.dependencyWaits?.length) {
        const list = fresh.dependencyWaits.join(', ');
        tell(`dependency-wait:${t.id}:${list}`, `${t.id} waits (${list}); this pump grooms it once each dependency has landed (ACCEPTANCE or DONE) or is overridden with hb task override ${t.id} --dependency <id> --reason <why>`);
        continue;
      }
      // The read takes seconds; a hand launch may have begun meanwhile.
      if (held(t.id, 'groom')) continue;
      if (placeTaken()) break;
      once(key);
      const prior = last('hornbook-groom', t.id);
      if (prior && ownerSentBack(t, prior)) tell(`sent-back:${t.id}:${t.sentBack}`, `${t.id}: its owner sent the task back to be refined at ${t.sentBack}, after its last groom (run ${prior.id}) began; grooming it again`);
      else if (prior && redraft(t, prior)) tell(`declined:${t.id}:${t.declined}`, `${t.id}: the PO declined the version its last groom (run ${prior.id}) produced, at ${t.declined}; grooming it again`);
      else if (stopped.has(t.id)) say(`${t.id}'s last groom (run ${stopped.get(t.id)}) was stopped from outside and recorded as interrupted; this pump grooms ${t.id} again`);
      starts.add('hornbook-groom', t.id, async answer => {
        const result = await inTurn('groom', 'hornbook-groom', t.id, { detail: { answer } });
        if (result === true) ng++;
        if (result === WAITING || result === BLOCKED) memo.tried.delete(key);
        // The launch found the task no longer waiting for a groom (DH-2241): a skip, and a later cycle decides afresh.
        if (answer?.noWork) {
          tell(`groom-no-work:${t.id}:${answer.noWork}`, `the groom of ${t.id} started nothing: ${answer.noWork}`);
          memo.tried.delete(key);
        }
      });
    }
  }

  // Under pumpConfirm a recheck whose passed proposal on code selects no finding and adds none but should, nit or advice
  // findings needs no judgement (DH-1282, DH-1437): when this pump's actor is the task's coordinator or a coordinator
  // delegate (the role confirm-recheck takes), it confirms the proposal by the digest of the read just made and names each
  // new finding once in a follow-up: line; the findings stay on their receipts. With `blockers` (a repair's recheck only,
  // DH-1865) new blockers are confirmed too, for their adjudication. Return the proposal ready for confirmation or the reason it needs attention.
  const readRecheck = async ({ task, run, blockers = false }) => {
    if (brief.settings?.pumpConfirm?.value !== true) return 'the ledger setting pumpConfirm is off';
    let roles;
    try { roles = io.roles(task); } catch (e) { return `its roles could not be read: ${quote(e)}`; }
    if (!coordinates(roles)) return `${actor} is neither the coordinator of ${task} (${roles?.coordinator || 'none'}) nor a coordinator delegate`;
    let out, proposal;
    try { out = await io.check(run); } catch (e) { return `it could not be read: ${quote(e)}`; }
    try { proposal = JSON.parse(out?.proposal?.text); } catch { return 'it has no readable proposal'; }
    if (out.verdict !== 'passed' || proposal?.subject !== 'code' || !Array.isArray(proposal.selected) || !Array.isArray(proposal.newFindings)) return 'it has no passed proposal on code';
    const found = proposal.newFindings, advice = found.filter((f) => NON_BLOCKING.has(f?.severity)), blocking = found.length - advice.length;
    if (proposal.selected.length || (blocking && !blockers)) return `it has ${proposal.selected.length} selected and ${found.length} new finding(s), which needs judgement`;
    return { task, run, digest: out.proposal.digest, blocking, advice };
  };
  const confirmRecheck = async ({ task, run, digest, blocking, advice }) => {
    try { await io.confirm(run, digest); } catch (e) { return `its confirmation was refused: ${quote(e)}`; }
    const added = [...(blocking ? [`${blocking} new blocker(s), recorded for their adjudication`] : []), ...(advice.length ? [`${advice.length} new should, nit or advice finding(s), named below for a follow-up`] : [])];
    say(`confirmed recheck ${run} of ${task} under pumpConfirm: it has no selected finding and ${added.join(' and ') || 'no new finding'}`);
    for (const f of advice) tell(`follow-up:${run}:${f.id}`, `follow-up: ${task} ${run} ${f.id} [${f.severity}]: ${String(f.text ?? '').slice(0, 300)}`);
    return true;
  };
  // (f) The delivery retrospective (DH-1459): one hornbook-retro run, with no task, when the project's deliveryRetro cadence
  // says it is due. It takes no build or groom place, none starts while one runs, and this pump starts a period's run once,
  // so a run that fails is left to the coordinator. The setting is read from the project's file each time.
  if (io.retro && !live(RETRO).length && !(now - (memo.retroLooked ?? -Infinity) < RETRO_LOOK_MS) && !placeTaken()) {
    memo.retroLooked = now;
    let due = null;
    try { const f = io.retro(); due = retroDue(f.setting, { ...f, now }); } catch (e) { need(NO_TASK, `retro:${e.message}`, `the delivery retrospective's cadence could not be read: ${String(e.message).slice(0, 300)}; this pump starts none until it can`); }
    if (due?.due && !quotaBlocked(RETRO) && !heldRoutes(RETRO).length && once(`retro:${due.since}`)) {
      const s = await launch(() => io.start(RETRO, undefined, undefined, profile));
      const { value, every } = due.progress[due.reached];
      if (s === FULL) memo.tried.delete(`retro:${due.since}`);
      else if (s?.launchBlocked) {
        blockLaunches({ reason: s.launchBlocked, what: 'delivery retrospective', workflow: RETRO, text: String(s.error ?? '') });
        memo.tried.delete(`retro:${due.since}`);
      } else if (s?.run) {
        say(`delivery retrospective started: run ${s.run} (${due.reached} ${value} of ${every} since ${due.since})`);
        runs.push({ id: s.run, workflow: RETRO, task: null, status: 'running', live: true, stale: false, started: now, ended: now });
      } else if (!s?.noWork) {
        holdAnswer(null, 'the delivery retrospective that answered without a run');
        need(NO_TASK, `start:${RETRO}:${due.since}`, `the delivery retrospective did not start: ${shortFailure(String(s?.error ?? 'no reason given'))}; start it with hb run ${RETRO}${onProfile} --as ${actor}`);
      }
    }
  }

  // DH-3017: each delivery report whose proposals wait for a decision, asked about once, whether the cadence is on or off and
  // while a new report is written. The ids asked about are kept in the status file, so a restarted pump stays quiet; only
  // reports that still wait stay in it.
  if (io.waitingReports && !(now - (memo.waitingLooked ?? -Infinity) < RETRO_LOOK_MS)) {
    memo.waitingLooked = now;
    try {
      const reports = io.waitingReports(now), asked = memo.askedReports ?? io.askedReports?.() ?? [];
      for (const r of reports) if (!asked.includes(r.run)) need(NO_TASK, `retro-waiting:${r.run}`, waitingLine(r));
      memo.askedReports = reports.map((r) => r.run);
      if (memo.askedReports.join() !== asked.join()) io.reportsAsked?.(memo.askedReports);
    } catch (e) { need(NO_TASK, `retro-waiting:${e.message}`, unreadLine(String(e.message).slice(0, 300))); }
  }

  // (g) The optimisation review (DH-1743): on the first cycle of each UTC day, and on the first cycle after a landing
  // that landed tasks, while no landing or its release is in flight. It is marked done before it runs, so a review that
  // fails is said once per message and tried again the next day or after the next landing, not every cycle. It runs
  // beside the cycles (DH-1869): memo.review is the review in flight, and no second one starts until it settles. An entry
  // it finds not measured is kept at once, so a later review that UTC day leaves it out, also after a review that was cut
  // off and in a restarted pump (DH-3017).
  const day = new Date(now).toISOString().slice(0, 10);
  if (io.optimiseReview && !memo.landing && !memo.review && !memo.handover && (memo.reviewDay !== day || memo.landedSinceReview)) {
    memo.reviewDay = day;
    memo.landedSinceReview = false;
    const controller = new AbortController();
    memo.reviewController = controller;
    const kept = memo.unmeasured ?? io.unmeasured?.();
    const skip = kept?.day === day ? kept.ids : [];
    const found = (id) => {
      memo.unmeasured = { day, ids: [...new Set([...(memo.unmeasured?.day === day ? memo.unmeasured.ids : skip), id])] };
      io.foundUnmeasured?.(memo.unmeasured);
    };
    memo.review = new Promise((resolve) => resolve(io.optimiseReview(controller.signal, { skip, found }))).then(({ counts: c, needsCoordinator = [] }) => {
      say(`optimisation review: ${c.measured} measured, ${c.kept} kept, ${c.dropped} dropped, ${c.stillMeasuring} still measuring, ${c.notMeasured} not measured, ${c.improvementsFiled} improvements filed, ${c.draftsWritten} hb drafts`);
      for (const line of needsCoordinator) say(line);
    }).catch((e) => {
      if (controller.signal.aborted) return;
      need(NO_TASK, `optimise-review:${e.message}`, `the optimisation review failed: ${String(e.message).slice(0, 300)}; run hb optimise review --as ${actor} once the cause is fixed`);
    }).finally(() => { memo.review = null; memo.reviewController = null; });
  }

  // (h) DH-1758: when DH-1757's flow facts name landing as the bottleneck, one NEEDS COORDINATOR line at most once per 24
  // hours. Advice only: it stops nothing. The last warning's time comes from io.flowWarnedAt (the status file, so a
  // restarted pump keeps it) or this pump's memo, and is handed to io.flowWarned.
  const warnedAt = memo.flowWarnedAt ?? Date.parse(io.flowWarnedAt?.() ?? '');
  if (io.flow && !(now - warnedAt < FLOW_WARN_MS) && !(now - (memo.flowLooked ?? -Infinity) < FLOW_LOOK_MS)) {
    memo.flowLooked = now;
    const at = new Date(now).toISOString();
    const f = io.flow(at);
    if (f.unavailable) tell(`flow:${f.unavailable}`, `the flow facts could not be read (${f.unavailable}); the landing-bottleneck warning waits until they can`);
    else if (f.bottleneck) {
      need(NO_TASK, `flow:bottleneck:${at}`, `landing is the bottleneck: ${flowLines(f).find((l) => l.startsWith('bottleneck: ')).replace(/^bottleneck: landing /, '')}`);
      memo.flowWarnedAt = now;
      io.flowWarned?.(at);
    }
  }

  // (e) Every cycle, with or without --land, starts the conflict repairs the lanes call for (DH-1849). Under --land, one
  // lane of the tasks at VERIFY, prepped, checked and landed beside the cycle: the landing is started here and not
  // awaited, so later cycles keep starting builds and grooms while the suite runs, and none starts a second lane until it
  // ends. An error its own steps do not catch is said once and ends only that landing.
  let releaseOn, activation, waiting, limited;
  let prepared = false;
  await repairConflicts();
  for (const n of afterRepairs) {
    const r = recheckedBy.get(n.id);
    if (r === null) continue;
    if (r) tell(`repair-recheck-line:${r}`, `${n.id} is REVIEW after its conflict repair ${r}; this pump starts its code recheck`);
    else ask(`next:${n.stage}:${n.id}`, n.id, `the coordinator at ${n.stage}`, `${n.stage}:${n.id}:`, `${n.id} is ${n.stage}: ${n.action}`);
  }
  // DH-2999: an early check that no longer counts, or stands in the way of a task that can land now, ends here, so the
  // landing that takes its place starts in this same cycle.
  if (land && landingAtEntry && memo.early && await stopEarly()) landingAtEntry = null;
  if (land && !landingAtEntry && !memo.landing && !memo.handover) {
    memo.landing = landing().catch((e) => say(`landing stopped: ${e.message}`)).finally(() => {
      memo.landing = null;
      // An empty or refused lane probe must not turn a quiet pump into a busy loop.
      if (prepared) memo.wake?.();
    });
  }
  requests.judge();
  return memo.landing ? { builds: nb, grooms: ng, landing: memo.landing } : { builds: nb, grooms: ng };

  // One hornbook-conflict run per conflict a lane recorded (DH-1361), keyed by the conflict's time: a run of the task
  // started since then is that conflict's repair. A failed one is named once and never started again for it; a passed
  // one gets the code recheck of its repaired head (DH-1384), unless its merge still fails a check: the ledger then holds
  // the task at REVIEW for the build above (DH-3149). A later lane's conflict starts a new run.
  async function repairConflicts() {
    // Read at most once per call, and only when a landed lane's conflict is due: pump.release, the newest activation on origin.
    releaseOn = activation = undefined;
    waiting = new Map(); limited = new Map();
    // Each cycle reads what the closed lanes recorded, so a lane the coordinator landed is repaired too, and the open
    // lane's conflicts with the integration branch itself, which need not wait for its landing (DH-1849); for the tasks
    // still at VERIFY and for a repaired task at REVIEW, whose pushed head waits for its recheck. The same conflict in the
    // open lane and later in its closed record has one `at`, so one run. A conflict this pump already holds at a later
    // time stays. A read that fails is said once and tried again next cycle.
    try {
      const found = [...(io.conflicts?.() ?? []), ...(io.openConflicts?.() ?? []).filter((c) => c.withIntegration)];
      const verify = found.length ? new Set(io.verifying().map((t) => t.id)) : new Set();
      const repaired = (task, t) => last(CONFLICT_RUN, task)?.started >= t && last(CONFLICT_RUN, task).status === 'completed' && readStatus(task)?.stage === 'REVIEW';
      for (const c of found) {
        const t = Date.parse(c.at) || now;
        if ((verify.has(c.task) || repaired(c.task, t)) && !(memo.conflicts?.get(c.task) >= t)) {
          (memo.conflicts ??= new Map()).set(c.task, t);
          landedAt(c, releaseWrites(c.files) && Date.parse(c.landed));
        }
      }
    } catch (e) { tell(`conflicts:read:${e.message}`, `the conflicts the lanes recorded could not be read (${String(e.message).slice(0, 300)}); this pump starts no repair for them until a later cycle reads them`); }
    for (const [task, at] of memo.conflicts ?? []) {
      const r = last(CONFLICT_RUN, task), key = `repair:${task}:${at}`;
      if (r && r.started >= at) {
        // Said once: only the task's own facts, or a later recheck or build, show that a person dealt with it (DH-2980).
        const dealt = ['hornbook-recheck', 'hornbook-task'].some((w) => last(w, task)?.started >= r.ended);
        if (r.status === 'failed') { if (!dealt && once(`failed:${key}`) && !decided(r)) needOnce([task], key, `the ${CONFLICT_RUN} run ${r.id} of ${task} failed and is not started again for this conflict; its conflict-handoff.json says why: merge by hand or change the task, then recheck the new head with hb run hornbook-recheck --task ${task}${onProfile} --subject code`); }
        else if (r.status === 'completed') {
          if (last('hornbook-task', task)?.started >= r.ended) { if (!busy(task)) memo.conflicts.delete(task); continue; }
          // Only a recorded run says whether its merge owes a build; a recheck that already ran is read either way.
          const status = recorded.has(r.id) ? readStatus(task) : null;
          if ((status && !status.repairOwed) || last('hornbook-recheck', task)?.started >= r.ended) await recheckRepaired(task, r);
        }
        continue;
      }
      if (busy(task) || memo.tried.has(key) || reviewedAgain(task) || !mine(task, 'its conflict repair') || waitsForRelease(task) || held(task, 'conflict repair')) continue;
      once(key);
      const result = await started('conflict repair', CONFLICT_RUN, task);
      if (result === WAITING || result === QUOTA || result === HELD || result === FULL) memo.tried.delete(key);
    }
    const when = (landing) => new Date(landing).toISOString().slice(0, 16).replace('T', ' ');
    for (const [landing, tasks] of waiting) tell(`repair:wait:${landing}`, `${tasks.join(' ')}: the conflict repair waits for the release that follows the landing at ${when(landing)} UTC, until origin's integration branch holds it, at most 20 minutes`);
    for (const [landing, tasks] of limited) tell(`repair:limit:${landing}`, `${tasks.join(' ')}: no release reached origin's integration branch within 20 minutes of the landing at ${when(landing)} UTC; the conflict repair starts now`);
  }

  // DH-1856: under pump.release a release follows each landing and regenerates files such as hornbook.lock.json, so a
  // repair started before it conflicts again. A landed lane's conflict in a file a release writes, or recorded without files
  // (releaseWrites, DH-1897), waits until origin's integration branch holds an activation made after the landing, this
  // pump's own release after it ended without failing, or RELEASE_WAIT_MS passed.
  function landedAt({ task, reviewedHead }, landing) {
    (memo.conflictHeads ??= new Map()).set(task, reviewedHead);
    if (landing) (memo.landed ??= new Map()).set(task, landing);
    else memo.landed?.delete(task);
  }
  // DH-3013: an early landing records the commit that conflicted; a task reviewed again since then, or unread now, gets no repair for it.
  function reviewedAgain(task) {
    const head = memo.conflictHeads?.get(task);
    return !!head && readStatus(task)?.reviewedHead !== head;
  }
  function waitsForRelease(task) {
    const landing = memo.landed?.get(task);
    if (landing === undefined || memo.released >= landing) return false;
    if (releaseOn === undefined) { try { releaseOn = !!io.releaseOn?.(); } catch { releaseOn = false; } }
    if (!releaseOn) return false;
    if (activation === undefined) { try { activation = Date.parse(io.activated?.()) || null; } catch { activation = null; } }
    if (activation >= landing) return false;
    const group = now - landing < RELEASE_WAIT_MS ? waiting : limited;
    group.set(landing, [...(group.get(landing) ?? []), task]);
    return group === waiting;
  }

  // DH-1865: under pumpConfirm, for a task at REVIEW whose newest run among builds, code rechecks and code adjudications
  // is a completed code recheck, and whose open code findings all name that recorded recheck's receipt, the task's
  // coordinator or a coordinator delegate starts one code adjudication; a completed one after it that accepts every
  // finding of that receipt is confirmed by its digest, and the repair build (DH-1705) follows. True when it started,
  // confirmed or named something; false leaves the task to the lines below.
  async function weighRecheck(n) {
    if (brief.settings?.pumpConfirm?.value !== true || n.action?.startsWith('repair:') || !io.history) return false;
    const code = (r) => r.task === n.id && r.status !== 'cancelled' && (r.workflow === 'hornbook-task' || (['hornbook-recheck', 'hornbook-adjudicate'].includes(r.workflow) && r.subject === 'code'));
    const [newest, prior] = runs.filter(code).sort((a, b) => b.started - a.started);
    const done = (r, workflow) => r?.workflow === workflow && r.status === 'completed';
    const weighing = done(newest, 'hornbook-adjudicate') && done(prior, 'hornbook-recheck') ? newest : null;
    const rc = weighing ? prior : done(newest, 'hornbook-recheck') ? newest : null;
    const key = weighing ? `confirm-code:${weighing.id}` : `adjudicate-code:${rc?.id}`;
    if (!rc || memo.tried.has(key) || (weighing && adjudicatedIn(n.id, weighing.id))) return false;
    let roles;
    try { roles = io.roles(n.id); } catch { return false; }
    if (!coordinates(roles)) return false;
    const receipt = recheckReceipt(n.id);
    if (!weighing) {
      if (!receipt || held(n.id, 'adjudication') || heldRoutes('hornbook-adjudicate').length) return false;
      once(key);
      const result = await started('adjudication', 'hornbook-adjudicate', n.id, { subject: 'code' });
      if (result === WAITING || result === QUOTA || result === HELD || result === FULL) memo.tried.delete(key);
      return true;
    }
    once(key);
    const why = receipt ? await confirmCode(n.id, weighing.id, receipt) : 'its open code findings are not all of one recorded recheck that no review or adjudication follows';
    if (why !== true) needOnce([n.id], key, `the code adjudication of ${n.id} ended (run ${weighing.id}); hb run --check ${weighing.id} --as ${actor} prints the proposal and its digest, and --digest confirms it (not confirmed by the pump: ${why})`);
    return true;
  }

  // The one receipt every open code finding of a task at REVIEW names, when the task's history shows it is a recheck
  // receipt that no review or adjudication receipt follows; null otherwise, or when a read fails.
  function recheckReceipt(id) {
    const status = readStatus(id), open = status?.open?.code ?? [];
    const receipts = new Set(open.map((f) => f?.receipt));
    if (status?.stage !== 'REVIEW' || !open.length || receipts.size !== 1) return null;
    const [receipt] = receipts;
    let rows;
    try { rows = io.history(id) ?? []; } catch { return null; }
    const at = rows.findIndex((h) => h?.receipt === receipt);
    return at >= 0 && rows[at].type === 'recheck' && !rows.slice(at + 1).some((h) => ['review', 'adjudication'].includes(h?.type)) ? receipt : null;
  }

  // A code adjudication needs no judgement when its passed proposal accepts every finding and names only the recheck
  // receipt: accepting a finding only adds work. Confirmed by the digest of the read just made; true, or why not.
  async function confirmCode(id, run, receipt) {
    let out, proposal;
    try { out = await io.check(run); } catch (e) { return `it could not be read: ${quote(e)}`; }
    try { proposal = JSON.parse(out?.proposal?.text); } catch { return 'it has no readable proposal'; }
    const findings = Array.isArray(proposal?.findings) ? proposal.findings : [];
    if (out.verdict !== 'passed' || proposal.subject !== 'code' || !findings.length) return 'it has no passed proposal on code findings';
    const kept = findings.filter((f) => f?.disposition !== 'accepted');
    if (kept.length) return `it ${[...new Set(kept.map((f) => f?.disposition))].join(' and ')} ${kept.length} of ${findings.length} findings, which needs judgement`;
    if (findings.some((f) => f?.receipt !== receipt)) return `it weighs findings of receipts other than the recheck's ${receipt}, which needs judgement`;
    try { await io.confirm(run, out.proposal.digest); } catch (e) { return `its confirmation was refused: ${quote(e)}`; }
    say(`confirmed adjudication ${run.slice(0, 8)} of ${id} under pumpConfirm: it accepts all ${findings.length} finding(s) of the recheck ${receipt}; the repair build follows`);
    return true;
  }

  // The repaired head gets one code recheck per repair run, unless a recheck of the task started after the repair ended;
  // under pumpConfirm one with no selected finding is confirmed, new blockers and all (DH-1865), and anything else is the
  // coordinator's.
  async function recheckRepaired(task, r) {
    const rc = last('hornbook-recheck', task), key = `repair-recheck:${r.id}`;
    if (!rc || rc.started < r.ended) {
      if (busy(task) || !mine(task, 'its recheck') || held(task, 'code recheck') || !once(key)) return;
      const result = await started('code recheck', 'hornbook-recheck', task);
      if (result === WAITING || result === QUOTA || result === HELD || result === FULL) memo.tried.delete(key);
      // Started, or waiting for a free place, quota or hb: the coordinator need not start it (DH-2147).
      if ([true, WAITING, QUOTA, FULL].includes(result)) recheckedBy.set(task, r.id);
      return;
    }
    if (rc.status === 'failed') {
      if (once(`failed:${rc.id}`) && !decided(rc)) needOnce([task], `repair-recheck:${rc.id}`, `the recheck ${rc.id} of ${task} after the ${CONFLICT_RUN} run ${r.id} failed; inspect it with hb run --check ${rc.id} --as ${actor}, then recheck the head with hb run hornbook-recheck --task ${task}${onProfile} --subject code`);
      return;
    }
    const confirmKey = `repair-confirm:${rc.id}`;
    if (rc.status !== 'completed' || memo.tried.has(confirmKey)) return;
    // A task no longer at REVIEW has its head covered (its recheck was confirmed, perhaps before this pump started) or
    // has moved on; either way its repair needs nothing more, as after a confirmation here.
    const stage = readStatus(task)?.stage;
    if (stage && stage !== 'REVIEW') { memo.conflicts.delete(task); return; }
    once(confirmKey);
    const read = await readRecheck({ task, run: rc.id, blockers: true });
    const why = typeof read === 'string' ? read : await confirmRecheck(read);
    // A confirmed recheck covers the head this cycle's brief still lists as uncovered: nothing is asked for it.
    if (why === true) { memo.conflicts.delete(task); recheckedBy.set(task, null); }
    else needOnce([task], confirmKey, `the recheck ${rc.id} of ${task} is not confirmed by this pump: ${why}`);
  }

  // The settings a landing reads afresh, { size, needsYes }; null when one cannot be used, which is said.
  function landSettings() {
    // The batch size: --lane, else pump.lane read at each landing so an edit needs no restart, else LANE (DH-1725).
    let size = laneSize;
    if (size === undefined) {
      let setting;
      try { setting = io.laneSetting?.(); } catch (e) { tell(`land:size-read:${e.message}`, `pump.lane could not be read (${quote(e)}); this pump lands nothing now`); return null; }
      if (setting == null) size = LANE;
      else if (laneSizeOk(setting)) size = setting;
      else { need(NO_TASK, `land:size:${JSON.stringify(setting)}`, `pump.lane in hornbook.json is ${JSON.stringify(setting)}, not a whole number from 1 to ${LANE_MAX}; this pump prepares no lane until it is fixed, and builds and grooms go on`); return null; }
    }
    // DH-2970: the coordinator's yes, read afresh like the batch size.
    let needsYes;
    try { needsYes = io.landAfterYes?.(); } catch (e) { tell(`land:yes-read:${e.message}`, `pump.landAfterYes could not be read (${quote(e)}); this pump lands nothing now`); return null; }
    if (needsYes !== undefined && typeof needsYes !== 'boolean') { need(NO_TASK, `land:yes:${JSON.stringify(needsYes)}`, `pump.landAfterYes in hornbook.json is ${JSON.stringify(needsYes)}, not true or false; this pump lands nothing until it is fixed, and builds and grooms go on`); return null; }
    return { size, needsYes };
  }

  // The head on origin of the branch a landing integrates into, read at most once per branch, against a commit; an unread
  // head counts as not moved. That branch need not be the one checked out in the main folder.
  function originTip() {
    const tips = new Map();
    return (base, branch) => {
      if (!tips.has(branch)) { let tip = null; try { tip = io.integrationHead?.(branch) ?? null; } catch { /* unread */ } tips.set(branch, tip); }
      return !!tips.get(branch) && tips.get(branch) !== base;
    };
  }

  // The tasks at VERIFY as a landing sees them now, or null when none can be judged, which is said. `set` can land, `agreed`
  // names the commit each yes counts for, `wait` is their short wait. `step` is what an early landing (DH-2999) calls for:
  // `early` is the one that is open as [{ task, reviewedHead }], else null, and `unread` the tasks a new one would hold.
  function weigh({ verifying, unfinished, early, size, needsYes, movedFrom, apart }) {
    // A task whose lane failed waits, held, until its reviewed head changes; a task the prep left out waits until its
    // reviewed head or its fast-lane state changes, so a recorded diff attestation lets it join the next lane (DH-1519).
    // A task held for a failure already at the lane's base also goes once origin's integration head moves from that
    // base (DH-2350), as a task held for a failure that names no task does from the lane's start (DH-2351); the head is
    // read at most once per cycle, and an io without it, or a failed read, keeps the hold. A task held for a failed check
    // also goes with a new yes to the commit that failed, once per yes (DH-3151).
    const holds = (memo.landHeld ??= new Map());
    // A task left out for another task's reviewed code also goes once that task's stage has changed (DH-2836); a failed
    // read keeps the hold.
    const stageChanged = (c) => { const stage = readStatus(c.task)?.stage; return !!stage && stage !== c.stage; };
    const set = [], ready = [], awaitingYes = [], agreed = new Map();
    // Highest priority first; sort is stable, so the ledger's order holds within one priority.
    for (const row of [...verifying].sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority))) {
      const { id, condition } = row;
      // A paused task cannot be rechecked and waits by definition, so it joins no lane until it is resumed (DH-1338).
      if (set.length >= size || busy(id) || condition === 'PAUSED' || unrecordedRepair(id)) continue;
      if (holds.has(id)) {
        const held = holds.get(id), s = readStatus(id);
        const newYes = held.yes !== undefined && row.landYes?.commit === held.head && row.landYes.at !== held.yes;
        if (!newYes && !(held.base && movedFrom(held.base, held.integration)) && s?.reviewedHead === held.head && (held.fast === undefined || fastState(s) === held.fast) && !held.carries?.some(stageChanged)) {
          const ready = held.tools?.every(({ tool, entry }) => {
            const release = tool === 'archon' ? readJson(path.join(releasePath(io.project, readActive(io.project).release), 'release.json')) : null;
            return toolReady(io.project, release, tool, entry);
          });
          if (!ready) continue;
        }
        holds.delete(id);
      }
      if (!mine(id, 'its landing')) continue;
      if (needsYes) {
        if (!('landYes' in row)) { need(NO_TASK, 'land:yes:script', `pump.landAfterYes is on, but this project's installed release cannot record a yes; this pump lands nothing until hb upgrade installs one that can`); return null; }
        if (!row.reviewedHead || row.landYes?.commit !== row.reviewedHead) {
          needOnce([id], `land:yes:${id}:${row.reviewedHead}`, `${id} is reviewed and lands only after your yes: hb task land-yes ${id}@${row.reviewedHead} --as ${row.coordinator ?? actor}`, { kind: 'land-yes' });
          awaitingYes.push({ id, reviewed: row.stageSince });
          continue;
        }
        agreed.set(id, row.reviewedHead);
      } else if (takenBack(row)) {
        // DH-3170: without the setting a task needs no yes, but one that was taken back says that it is not to land now.
        needOnce([id], `land:back:${id}:${row.reviewedHead}:${row.landYesTakenBack.at}`, `the yes to landing ${id} was taken back (${row.landYesTakenBack.reason}); this pump leaves it out and lands the other tasks, until you give the yes again: ${yesCommand([row])}`, { kind: 'land-yes' });
        continue;
      }
      set.push(id);
      requests.settle(['land:tool:', 'land:carries:', 'land:left:', 'land:failed:', 'land:back:'], { task: id });
      ready.push({ id, at: needsYes ? row.landYes.at : row.stageSince });
    }
    // DH-2970: the wait that lets a task about to be ready share this landing, or null to land now. Landing records that
    // cannot be read measure nothing, so the ready tasks land at once; no early landing starts, as one may have been dropped by hand.
    let landings = null;
    if (set.length || (awaitingYes.length && !early)) {
      try { landings = (io.landings?.() ?? []).filter(Boolean); } catch (e) { tell(`land:records:${e.message}`, `the landing records could not be read (${quote(e)}); this pump waits for no other task`); }
    }
    const wait = set.length ? gatherWait({ ready, size, close: [...closeTasks(runs, unfinished, holdsRole), ...awaitingYes], unfinished, landings: landings ?? [], last: memo.last, now }) : null;
    const unread = early || set.length || !landings ? [] : unreadTasks({ awaitingYes, verifying, landings, movedFrom, apart }).slice(0, size);
    const step = early && !needsYes ? { do: 'drop', why: 'pump.landAfterYes is off now' } : earlyStep({ early, verifying, ready, wait, unread, last: memo.last });
    const waits = step.do === 'land' ? null : wait;
    io.gathering?.(waits);
    if (waits) tell(`land:wait:${waits.since}`, `${waitLine(waits)}; they land together, or without it once that time has passed`);
    return { set, agreed, wait, unread, step };
  }

  // DH-2999: stops the early check in flight when it no longer counts or one of its tasks or a task that can land now calls
  // for it, and answers true once that landing has ended. Unread facts stop nothing: the landing itself names them.
  async function stopEarly() {
    const { steps, base, integration, release, controller } = memo.early;
    const settings = landSettings();
    if (!settings) return false;
    const movedFrom = originTip();
    let facts;
    try { facts = weigh({ ...landingTasksNow(), ...settings, early: steps, movedFrom }); } catch { return false; }
    if (!facts) return false;
    const reason = stopReason({ step: facts.step, moved: base && movedFrom(base, integration), otherRelease: io.activeRelease?.() !== release });
    if (!reason) return false;
    controller.abort(reason);
    await memo.landing;
    return true;
  }

  // The open tasks come from the read that gives the tasks at VERIFY; an io without them gathers nothing.
  function landingTasksNow() { return io.landingTasks ? io.landingTasks() : { verifying: io.verifying(), unfinished: [] }; }

  // A landing takes one round. An early one (DH-2999) looks again after each step, as a check lasts longer than many cycles.
  async function landing() {
    const seen = { checked: false, moved: false, apart: new Set() };
    while (await landRound(seen)) if (memo.handover) return;
  }

  // One round: true when the facts are to be read again at once.
  async function landRound(seen) {
    // A failed release after a landing holds every later lane of this pump until it is started again (DH-1529).
    if (memo.releaseHold) { memo.sayReleaseHold(); return; }
    const settings = landSettings();
    if (!settings) return;
    const { size, needsYes } = settings;
    // The tasks a lane left out with a conflict get their repair once origin holds what they conflict with: after the
    // lane landed, or at once when no task joined it (the conflict is with origin itself).
    const conflicted = (landing, ...results) => {
      for (const c of results.flatMap((x) => x?.conflicts ?? [])) { (memo.conflicts ??= new Map()).set(c.task, Date.parse(c.at) || now); landedAt(c, landing); }
    };
    // A merge whose patch differs from the reviewed one needs its independent recheck before land: after a prep (or a
    // refresh) that made one, hb lane recheck runs as a process of its own while the check runs, and land
    // waits for both. Read proposals as soon as they arrive, but confirm only after the check passes.
    const checkWithRecheck = async (result, signal) => {
      const recheck = !signal && [...(result.steps ?? []), ...(result.contained ?? [])].some((s) => s.samePatch === false)
        ? io.laneAsync('recheck', profile).catch((e) => ({ ok: false, lines: [`hb lane recheck was refused: ${quote(e)}`] })).then(readRechecks) : [];
      let check, error = null;
      try { check = await (signal ? io.lane('check', [], { signal }) : io.lane('check')); } catch (e) { error = e; }
      const rechecked = await recheck;
      if (error) throw error;
      return { check, rechecked };
    };
    let lane, prep, rebuilt, verifying, unfinished;
    const stepsOf = (l) => [...(l?.steps ?? []), ...(l?.contained ?? [])];
    const laneTasks = (l) => stepsOf(l).map((s) => s.task);
    // A person can extend a lane in place. Its id alone does not identify the merges we tried.
    const expectedLane = (l) => ({ expectLane: laneIdentity(l) });
    try {
      lane = await io.lane('status');
      ({ verifying, unfinished } = landingTasksNow());
    } catch (e) { tell(`land:read:${e.message}`, `the lane or the tasks at VERIFY could not be read (${quote(e)}); this pump lands nothing now`); return; }
    const rowsNow = () => { try { return landingTasksNow().verifying; } catch { return null; } };
    // The tasks a landing left out or failed, which wait (weigh says until when).
    const holds = (memo.landHeld ??= new Map());
    // DH-3193: what becomes of the tasks a dropped ordinary landing left out. One that conflicts with another task of it can
    // join the next landing. One that conflicts with the integration branch itself waits and gets its repair now, as the
    // record of a dropped lane that held a task passes no conflict on; one that moved on since then conflicted at another commit.
    const letGo = async () => {
      const conflicts = [...new Map([prep ?? lane, rebuilt].flatMap((l) => l?.conflicts ?? []).map((c) => [c.task, c])).values()];
      for (const { task } of conflicts.filter((c) => !c.withIntegration)) { holds.delete(task); requests.settle(['land:left:'], { task }); }
      const rows = conflicts.some((c) => c.withIntegration) ? rowsNow() ?? verifying : [];
      const stuck = conflicts.filter((c) => c.withIntegration && rows.some((r) => r.id === c.task && !(Date.parse(r.stageSince) > Date.parse(c.at))));
      if (!stuck.length) return;
      for (const { task } of stuck) if (!holds.has(task)) { const s = readStatus(task); holds.set(task, { head: s?.reviewedHead ?? null, fast: fastState(s) }); }
      conflicted(null, { conflicts: stuck });
      await repairConflicts();
    };
    const drop = async (what, retried = early) => {
      try { await (early ? io.lane('drop', [], { beforeYes: true }) : io.lane('drop', [], expectedLane(rebuilt ?? prep ?? lane))); } catch (e) { needOnce(laneTasks(prep ?? lane), `land:drop:${e.message}`, `${what}, and hb lane drop was refused: ${quote(e)}; ${retried ? 'this pump tries again in its next cycles' : 'this pump leaves the lane to you'}`); return false; }
      if (!early && laneTasks(prep ?? lane).length) await letGo();
      return true;
    };
    // DH-3170, DH-3193: why an ordinary lane of the pump can no longer land, and its end: it is dropped, again each cycle until
    // that works, and the other tasks go on. A pair of commits that ended one landing ends no other: that task list is too old.
    const overFor = (l, rows) => landingOver(stepsOf(l), rows).filter((o) => !memo.tried.has(`land:older:${o.seen}`));
    const overLine = (l, over) => `the landing of ${laneTasks(l).join(' ')} cannot go on, because ${over.map((o) => o.why).join(' and ')}`;
    const dropOver = async (l, over) => {
      const what = overLine(l, over);
      if (!(await drop(what, true))) return false;
      for (const o of over) if (o.seen) memo.tried.add(`land:older:${o.seen}`);
      say(`${what}; this pump dropped it before anything was pushed and prepares the other tasks again`);
      return true;
    };
    // DH-1973: a lane this pump prepared whose check died with its process (a restart) before anything was pushed is
    // dropped, once, and the tasks at VERIFY are prepared again; every other open lane is left as it is. An early one, whose
    // check the pump may have stopped itself, is dropped again each cycle until that works (DH-2999).
    let early = !!lane?.lane && !!lane.beforeYes && !lane.pushed && !lane.partial && !lane.recorded;
    const before = lane?.lane && memo.refusedLane?.lane === lane.lane ? memo.refusedLane : null;
    const extended = before && before.merges !== laneIdentity(lane);
    const over = lane?.lane && ordinaryPumpLane(lane) && !extended ? overFor(lane, verifying) : [];
    if (over.length) {
      requests.settle(['land:lane:']);
      if (lane.checks === 'checking') {
        io.gathering?.(null);
        const what = overLine(lane, over);
        tell(`land:over:${lane.lane}:${what}`, `${what}; this pump drops it once its check has ended and prepares the other tasks again`);
        return;
      }
      if (!(await dropOver(lane, over))) return;
      lane = null;
    }
    if (!extended && lane?.lane && lane.preparedBy === 'pump' && !lane.pushed && lane.checks === 'interrupted' && memo.stoppedCheck !== lane.lane) {
      const what = `the check of lane ${lane.lane} (${(lane.steps ?? []).map((s) => s.task).join(' ') || 'no task'}) was interrupted before anything was pushed`;
      if ((!early && !once(`land:interrupted:${lane.lane}`)) || !(await drop(what))) return;
      say(`${what}; this pump dropped it and prepares a new lane`);
      lane = null;
      early = false;
    }
    // DH-3193: the landing that was refused to this pump and could not be settled then lands now, without a second check, once
    // its yes was given again. Any other open lane is left alone.
    const yeses = (l, rows) => laneTasks(l).map((id) => rows.find((r) => r.id === id)?.landYes?.at).join(' ');
    const again = !!before && !!lane?.lane && ordinaryPumpLane(lane) && !extended && lane.checks === 'passed' && before.yes !== yeses(lane, verifying)
      && stepsOf(lane).every((s) => verifying.some((r) => r.id === s.task && r.condition !== 'PAUSED' && (!needsYes || r.landYes?.commit === s.reviewedHead)));
    if (lane?.lane && !early && !again) {
      io.gathering?.(null);
      needOnce(laneTasks(lane), `land:lane:${lane.lane}`, `lane ${lane.lane} (${(lane.steps ?? []).map((s) => s.task).join(' ') || 'no task'}) already exists and this pump never touches it; hb lane status prints its next step`);
      return;
    }
    // Every request about a lane that was left open is dealt with: none is open now.
    if (!early) requests.settle(['land:lane:', 'land:drop:', 'land:check:', 'land:recheck:', 'land:refresh:', 'land:land:', 'land:partial:']);
    const movedFrom = originTip();
    const facts = again ? { set: laneTasks(lane), agreed: new Map(stepsOf(lane).map((s) => [s.task, s.reviewedHead])), step: { do: 'land' } } : weigh({ verifying, unfinished, size, needsYes, movedFrom, apart: seen.apart, early: early ? stepsOf(lane) : null });
    if (!facts) return;
    const { agreed, wait, step } = facts;
    let { set } = facts;
    // The cycle's own facts are older than the check that has just ended: the next cycle, woken at once, decides anything else.
    if (seen.checked && !memo.last && !['land', 'keep'].includes(step.do)) return;
    // Drops the early landing and says why; true once it is gone, so the next round prepares what can land without it.
    const dropEarly = async (why) => {
      const what = `the early landing of ${laneTasks(prep ?? lane).join(' ') || 'no task'}`;
      if (!(await drop(`${what} cannot go on (${why})`))) return;
      say(`${what} was dropped: ${why}`);
      return true;
    };
    // A contained task (DH-2199), whose reviewed head origin's branch already holds, joins the lane as a merged one does.
    const headsOf = (l) => new Map(stepsOf(l).map((s) => [s.task, s.reviewedHead]));
    // An early landing's conflict names the commit that conflicted: a task reviewed again since then is not held for it (DH-3013).
    const hold = (ids, base) => {
      const l = prep ?? lane, at = new Map([...(l.conflicts ?? []).map((c) => [c.task, c.reviewedHead]), ...headsOf(l)]);
      for (const id of ids) holds.set(id, { head: at.get(id) ?? readStatus(id)?.reviewedHead ?? null, ...(base && { base, integration: l.integration }) });
    };
    // The check of an early landing was stopped and starts again: memo.stoppedCheck keeps the landing from being dropped as interrupted.
    const checkAgain = ({ lane: id }, named, why) => { memo.stoppedCheck = id; say(`${why}; the check of the early landing of ${named} was stopped and starts again`); };
    const release = io.activeRelease?.();
    let checkedNow = false, same = false; // `same`: the refresh of this round rebuilt nothing
    if (early) {
      const named = laneTasks(lane).join(' ');
      if (lane.checks === 'checking') {
        // DH-3013: this pump has no check in flight here, so a marked one was left by a pump that was killed. It is ended for the
        // reasons a pump stops its own; one that cannot be proven to be that check is waited for, as a person's is.
        const reason = lane.checking?.early ? stopReason({ step, moved: movedFrom(lane.base, lane.integration), otherRelease: lane.checking.release !== release }) : null;
        if (reason && await io.endCheck?.(lane.checking, lane.lane)) {
          if (reason.drop) return dropEarly(reason.why);
          checkAgain(lane, named, reason.why);
          return true;
        }
        tell(`land:early:checking:${lane.lane}`, `a check of the early landing of ${named} that this pump did not start still runs${step.missing ? ` and ${yesMissing(step.missing)}` : ''}; this pump goes on once it has ended`);
        return;
      }
      if (step.do === 'drop') return dropEarly(step.why);
      if (lane.checks === 'failed') {
        // This pump held the tasks when the check failed; again would take a yes given since then for an old one (DH-3151).
        if (lane.failure && memo.failedLane !== lane.lane) failed({ ...lane.failure, lines: lane.checkLines }, lane, false);
        return dropEarly('its check failed');
      }
      set = laneTasks(lane);
      if (seen.moved || movedFrom(lane.base, lane.integration)) {
        try { prep = await io.lane('refresh'); } catch (e) { return dropEarly(`it could not be rebuilt after the integration branch moved: ${quote(e)}`); }
        seen.moved = false;
        same = prep.lane === lane.lane;
      }
      if (prep && !same) {
        // A contained task is not rebuilt: it joins the next landing.
        set = lane.steps.map((s) => s.task);
        say(`the integration branch moved; the early landing of ${set.join(' ')} was rebuilt on it and is checked again`);
      } else {
        prep = lane;
        checkedNow = lane.checks === 'passed' && lane.checkedRelease === release;
        if (lane.checks === 'passed' && !checkedNow) say(`hb's active release changed; the early landing of ${named} is checked again`);
      }
      if (checkedNow && step.do === 'keep') {
        tell(`land:early:${lane.lane}:${step.missing.map((r) => r.id).join(' ')}`, `the early landing of ${named}: its checks have passed and ${yesMissing(step.missing)}; it then lands without a second check`);
        return;
      }
    } else if (again) {
      prep = lane;
    } else if (step.do === 'start') {
      early = true;
      set = facts.unread;
    } else if (!set.length || wait) return;
    if (!prep) try { prep = await (early ? io.lane('prep', set, { beforeYes: true }) : io.lane('prep', set)); } catch (e) {
      // An activation that hb upgrade wrote is committed by the coordinator within minutes: wait for it, hold nothing.
      if (String(e.message).includes(ACTIVATION_NOT_COMMITTED)) { tell(`land:activation:${e.message}`, `hb lane prep ${set.join(' ')} waits: ${quote(e)}; this pump tries again each cycle`); return; }
      const older = early && String(e.message).includes("unknown option '--before-yes'");
      const key = older ? `land:prep:older:${release}` : `land:prep:${set.join(' ')}:${e.message}`;
      requests.settle(['land:prep:'], { except: [key] });
      needOnce([...set], key, older ? `hb's active release does not check a landing before its yes. hb upgrade installs a release that does; until then ${set.join(' ')} and every later task are checked after their yes`
        : `hb lane prep ${set.join(' ')} was refused: ${quote(e)}; nothing was pushed`); return; }
    requests.settle(['land:prep:']);
    const heads = headsOf(prep);
    const waiting = Map.groupBy(prep.waiting ?? [], (w) => w.task);
    for (const [id, tools] of waiting) {
      const s = readStatus(id);
      holds.set(id, { head: s?.reviewedHead ?? null, fast: fastState(s), tools });
      needOnce([id], `land:tool:${id}:${holds.get(id).head}${holds.get(id).fast}:${tools.map((w) => `${w.tool}@${w.version}`).join(' ')}`, `${id} waits for a tool download and joins a lane once it is installed or its reviewed head or fast-lane state changes: ${tools.map(toolWaitLine).join('; ')}`);
    }
    const carrying = new Map((prep.carrying ?? []).map((c) => [c.task, c.from]));
    for (const [id, from] of carrying) {
      const s = readStatus(id);
      holds.set(id, { head: s?.reviewedHead ?? null, fast: fastState(s), carries: from });
      needOnce([id], `land:carries:${id}:${holds.get(id).head}${holds.get(id).fast}:${from.map((c) => `${c.task}@${c.stage}`).join(' ')}`, `${id} joins a lane once the stage of ${from.map((c) => c.task).join(' or ')}, its own reviewed head or its fast-lane state changes: ${(prep.lines ?? []).filter((l) => l.startsWith(`${id}: `)).join('; ')}`);
    }
    // DH-2999: a task that clashes with another one of an early landing waits only for its own yes or for that landing's end.
    const clashing = early && heads.size ? (prep.conflicts ?? []).filter((c) => !c.withIntegration).map((c) => c.task) : [];
    if (clashing.length) tell(`land:early:clash:${prep.lane}`, `${clashing.join(' ')} ${clashing.length === 1 ? 'conflicts' : 'conflict'} with another task of the early landing of ${[...heads.keys()].join(' ')} and ${clashing.length === 1 ? 'stays' : 'stay'} out of it`);
    // DH-3013: a task for another branch is held for nothing; it gets a landing of its own. Without the setting it waits as before.
    const elsewhere = new Map((needsYes ? prep.otherBranch ?? [] : []).map((o) => [o.task, o.integration]));
    for (const [id, branch] of elsewhere) tell(`land:branch:${prep.lane}:${id}`, `${id} integrates into ${branch ?? 'no branch'}, not ${prep.integration}, so it lands in a landing of its own`);
    const left = set.filter((id) => !heads.has(id) && !elsewhere.has(id) && !waiting.has(id) && !carrying.has(id) && !clashing.includes(id));
    if (left.length) {
      for (const id of left) { hold([id]); holds.get(id).fast = fastState(readStatus(id)); }
      needOnce([...left], `land:left:${left.join(' ')}:${left.map((id) => `${holds.get(id).head}${holds.get(id).fast}`).join(' ')}`, `${left.join(' ')} could not join the lane and wait until their reviewed head or fast-lane state changes: ${(prep.lines ?? []).filter((l) => left.some((id) => l.startsWith(`${id}: `))).join('; ') || 'hb lane prep gave no reason'}`);
    }
    const ids = [...heads.keys()];
    if (!ids.length) {
      if (await drop('no task joined the lane')) { conflicted(null, prep); await repairConflicts(); }
      return;
    }
    // A conflict with the integration branch itself is noted now, for the next cycle to repair: an early landing can be
    // dropped before a cycle has read it from the open lane, and a dropped lane that held a task passes none on.
    if (early && step.do === 'start') conflicted(null, { conflicts: (prep.conflicts ?? []).filter((c) => c.withIntegration) });
    if (!early) {
      if (!(await stillAgreed(prep))) return;
      prepared = true;
    }
    const reportRecheck = (r, why) => {
      needOnce([r.task], `land:recheck:${r.task}:${r.run ?? r.reason}`, `the recheck${r.run ? ` ${r.run}` : ''} of ${r.task} is not confirmed by this pump: ${why}; the lane of ${ids.join(' ')} needs its confirmation before landing`);
    };
    const readRechecks = async (rechecked) => {
      for (const l of rechecked?.lines ?? []) say(l);
      if (!Array.isArray(rechecked?.results)) {
        const reason = rechecked?.lines?.[0] ?? 'hb lane recheck printed nothing';
        needOnce([...ids], `land:recheck:${ids.join(' ')}:${reason}`, `the rechecks of the lane ${ids.join(' ')} have no result: ${reason}; the lane stays for you`);
        return null;
      }
      const reads = [];
      for (const r of rechecked.results) {
        const read = r.result === 'done' && r.run ? await readRecheck(r) : `it failed: ${r.reason ?? 'no reason given'}`;
        if (typeof read === 'string') reportRecheck(r, read);
        reads.push({ r, read });
      }
      return reads;
    };
    const confirmRechecks = async (reads) => {
      if (!reads) return false;
      let all = true;
      for (const { r, read } of reads) {
        // A coordinator may have confirmed this exact run while the suite ran. Land still checks open findings.
        if (r.result === 'done' && r.run) {
          try {
            if (io.history?.(r.task)?.some((h) => h.type === 'recheck' && h.actor?.id === `archon:${r.run}:review`)) continue;
          } catch { /* Without proof, require confirmation as usual. */ }
        }
        if (typeof read !== 'string') {
          const why = await confirmRecheck(read);
          if (why === true) continue;
          reportRecheck(r, why);
        }
        all = false;
      }
      return all;
    };
    // True when the checks passed and every recheck beside them is confirmed; otherwise the line is said, a failed lane
    // dropped and a lane with an unconfirmed recheck left as it is. `result` is the prep or refresh whose merges decide
    // whether rechecks run beside the check (DH-1304).
    const checked = async (result, signal) => {
      let check, rechecked;
      try { ({ check, rechecked } = await checkWithRecheck(result, signal)); } catch (e) { if (!signal?.aborted) needOnce([...ids], `land:check:${e.message}`, `hb lane check of ${ids.join(' ')} was refused: ${quote(e)}; ${signal ? 'this pump tries again in its next cycles' : 'the lane stays for you'}`); return false; }
      prepared = true;
      if (signal?.aborted) return false; // it ended by itself while it was stopped: the reason of the stop decides (DH-3013)
      if (check.ok) return signal ? true : confirmRechecks(rechecked);
      for (const l of check.lines ?? []) say(l);
      const dropped = await drop(`the checks of the lane ${ids.join(' ')} failed`);
      if (dropped || early) failed(check, result, dropped);
      return false;
    };
    // Holds the tasks of a failed check and says what frees them. `result` is the landing it checked. An early one's are held
    // also while its drop is refused, so the same commits are not checked again (DH-3013).
    function failed(check, result, dropped) {
      const heads = headsOf(prep ?? lane), ids = [...heads.keys()];
      const suspects = (check.suspects ?? []).filter((id) => heads.has(id));
      const held = suspects.length ? suspects : ids;
      // DH-2350: a bisect that found the failure at the lane's base, or an unsteady file (DH-2802), names no task.
      const base = !suspects.length && check.bisect?.base && !check.bisect.task ? check.bisect.base : null;
      // DH-2351: a failure that names no task holds the lane against its start, its first step's base; a contained
      // entry's base is the parent of an older merge, so a lane of contained tasks only keeps the plain hold.
      // DH-2377: a task the bisect names but marks possibly flaky is held against the lane's start in the same way.
      const flaky = !!check.bisect?.possiblyFlaky && suspects.includes(check.bisect.task);
      const start = (!suspects.length && !base) || flaky ? result.steps?.[0]?.base ?? null : null;
      hold(held, base ?? start);
      // DH-3151: the yes that stands now has had its try, also one given while the check ran; only a later one gives another.
      memo.failedLane = result.lane;
      let rows = verifying;
      try { rows = landingTasksNow().verifying; } catch { /* unread: as this round read them */ }
      rows = held.map((id) => rows.find((r) => r.id === id && r.reviewedHead === heads.get(id))).filter(Boolean);
      const agreedTo = rows.filter((r) => r.landYes?.commit === r.reviewedHead);
      for (const id of held) holds.get(id).yes = agreedTo.find((r) => r.id === id)?.landYes.at ?? null;
      const tried = held.map((id) => `${id}@${heads.get(id)}${holds.get(id).yes ? `:${holds.get(id).yes}` : ''}`).join(' ');
      const retry = rows.length ? `. If the cause was repaired elsewhere, a new yes has the same commit${rows.length === 1 ? '' : 's'} checked once more: ${[...agreedTo.map((r) => `hb task land-yes ${r.id} --take-back --reason "<why>" --as ${r.coordinator ?? '<coordinator>'}`), yesCommand(rows)].join('; ')}` : '';
      const rebuild = `hb lane prep ${held.join(' ')}, hb lane check and hb lane land --as ${actor}`;
      // DH-3142: each file the check names, with its output; one repair can cover them all.
      const named = brokenLines(check.broken).join('; ');
      const done = `the checks of the lane ${ids.join(' ')} failed${dropped ? ' and the lane was dropped' : ''}; nothing was pushed.${named && ` ${named}.`}`;
      if (base) {
        // DH-2802: an unsteady file is no sign of a broken branch; the tasks are held all the same, and a person may retry at once.
        const why = check.bisect.unsteady ? `${unsteadyLine(check.bisect)}; nothing shows that the integration branch or a task needs a repair. To try the same tasks again at once, best when the computer is less busy, run ${rebuild}; if the test stays unsteady, give it a task of its own. Otherwise`
          : `${check.bisect.file} already fails alone at the lane's base ${base.slice(0, 12)}, so the integration branch itself fails its checks and needs a repair task; no task of the lane is named.`;
        needOnce([...held], `land:failed:${tried}:base:${base}`, `${done} ${why} ${held.join(' ')} ${held.length === 1 ? 'waits' : 'wait'} until the integration branch moves from ${base.slice(0, 12)} or ${held.length === 1 ? 'its' : 'a'} reviewed head changes${retry}`);
        return;
      }
      // A possibly flaky task gets the lane's `possibly flaky:` line in place of a reject route.
      const repairs = (check.lines ?? []).filter((l) => l.startsWith(flaky ? 'possibly flaky: ' : 'repair: '));
      const unnamed = check.bisectSkipped ? `the bisect of ${check.bisectSkipped.file} did not run: ${check.bisectSkipped.reason}; run ${check.bisectSkipped.file} alone at the lane's base to tell a broken integration branch from a lane task; ` : 'no single task is named by the failing output; ';
      const late = check.timedOut ? `${timeLimitLine(check.timedOut)}${failsAlone(check)}. To try the same tasks again, run ${rebuild}. Otherwise ` : '';
      needOnce([...held], `land:failed:${tried}${start ? `:base:${start}` : ''}`, `${done} ${late}${held.join(' ')} ${held.length === 1 ? 'waits' : 'wait'} until ${start ? `the integration branch moves from ${start.slice(0, 12)} or ` : ''}${held.length === 1 ? 'its' : 'their'} reviewed head changes${late ? '' : repairs.length ? `; ${repairs.join('; ')}` : `; ${suspects.length ? '' : unnamed}fix the cause first`}; the other tasks go in a later lane${retry}`);
    }
    if (early && !checkedNow) {
      // A merge that needs an independent recheck waits for its yes, so no model works on a task nobody agreed to.
      const apart = stepsOf(prep).filter((s) => s.samePatch === false).map((s) => s.task);
      for (const id of apart) seen.apart.add(id);
      if (apart.length) return dropEarly(`the merge of ${apart.join(' ')} needs an independent recheck, which waits for the yes`);
      if (memo.last && step.do !== 'land') return dropEarly("a yes is still missing on this pump's last cycle");
      const { missing } = earlyTasks(stepsOf(prep), verifying);
      if (missing.length) say(`the early landing of ${ids.join(' ')}: its check runs and ${yesMissing(missing)}; it lands once the check has passed and each task has its yes`);
      const controller = new AbortController();
      memo.early = { steps: stepsOf(prep), base: prep.base ?? prep.steps?.[0]?.base, integration: prep.integration, release, controller };
      let passed;
      try { passed = await checked(prep, controller.signal); } finally { memo.early = null; }
      seen.checked = true;
      if (!controller.signal.aborted) return passed;
      // Also after a pass: the cycle that stopped it waits for this landing to end, not for the next check.
      const { drop: gone, why } = controller.signal.reason;
      if (gone) await dropEarly(why);
      else checkAgain(prep, ids.join(' '), why);
      return;
    }
    if (!early && !again && !(await checked(prep))) return;
    // Every reason a landing of these tasks was refused for, the first one first (DH-3193).
    const reasons = again ? [...before.reasons] : [];
    const why = () => reasons.map((message) => quote({ message })).join('; tried again, it was refused too: ');
    const refused = () => needOnce([...ids], `land:land:${reasons.join('\n')}`, `hb lane land of ${ids.join(' ')} was refused after the checks passed: ${why()}; hb lane status prints the next step`);
    // DH-3170, DH-3193: after a refusal one reading of the tasks as they are now, never the words of the refusal, decides what
    // follows for an ordinary landing: its end (`over`), or one more try when a yes was given again meanwhile. Where that could
    // not be read, or the drop is refused, the next cycle decides from what refusedLane keeps.
    let yes = yeses(prep, verifying);
    const land = async (l) => {
      const expected = laneIdentity(l);
      for (let first = true; ; first = false) {
        try { return { landed: await (early ? io.lane('land') : io.lane('land', [], { expectLane: expected })) }; } catch (error) {
          if (!reasons.includes(error.message)) reasons.push(error.message);
          if (early) return { error };
          // Some or all receipts may already be on the ledger. A task past VERIFY
          // then says nothing about whether an unpushed landing ought to be dropped.
          let current;
          try { current = await io.lane('status', [], { afterRefusal: true }); } catch { /* leave the original refusal open */ }
          if (!current?.lane || !ordinaryPumpLane(current) || laneIdentity(current) !== expected) {
            memo.refusedLane = { lane: l.lane, merges: expected, yes, reasons };
            return { error, leave: true };
          }
          const rows = rowsNow(), over = rows ? overFor(l, rows) : [];
          memo.refusedLane = { lane: l.lane, merges: expected, yes: over.length ? null : yes, reasons };
          if (over.length) return { over };
          if (!first || !rows || yeses(l, rows) === yes) return { error };
          yes = yeses(l, rows);
        }
      }
    };
    let { landed, over: ended, error, leave } = await land(prep);
    if (ended) return dropOver(prep, ended);
    if (error) {
      // A refresh that has just rebuilt nothing would do so again; the next cycle looks afresh.
      if (leave || !MOVED_ORIGIN.test(error.message) || (early && same)) { refused(); return; }
      if (early) { seen.moved = true; return true; }
      // The integration branch moved after the lane started: once per landing the lane is rebuilt on it, checked and landed.
      try { rebuilt = await io.lane('refresh', [], expectedLane(prep)); } catch (r) { needOnce([...ids], `land:refresh:${r.message}`, `hb lane land of ${ids.join(' ')} was refused because the integration branch moved (${why()}), and hb lane refresh was refused: ${quote(r)}; the lane stays for you`); return; }
      say(`the integration branch moved after the lane of ${ids.join(' ')} started; hb lane refresh rebuilt the lane on it and the checks run again`);
      if (!(await stillAgreed(rebuilt)) || !(await checked(rebuilt))) return;
      ({ landed, over: ended, error } = await land(rebuilt));
      if (ended) return dropOver(rebuilt, ended);
      if (error) { refused(); return; }
    }
    if (landed.ok === false) { needOnce([...ids], `land:partial:${landed.lane ?? ids.join(' ')}`, `the lane of ${ids.join(' ')} landed in part: ${(landed.lines ?? []).join('; ').slice(0, 600)}`); return; }
    say(`landed ${(landed.tasks ?? ids).join(' ')} on ${landed.integration ?? 'the integration branch'} at ${String(landed.integrated ?? '').slice(0, 12)}; the pump accepts no task, acceptance stays with each task's owner`);
    // DH-2388: the landing's privacy check line goes to the pump's log too.
    for (const l of landed.lines ?? []) if (l.startsWith('privacy check: ')) say(l);
    // The optimisation review runs again once this landing, its release included, has settled (DH-1743).
    memo.landedSinceReview = true;
    // The landing time on the real clock, as the lane's closed time is (DH-1856); the cycle's `now` is older.
    const landing = Date.now();
    await releaseLanded();
    if (early) hold(clashing);
    conflicted(landing, prep, rebuilt);
    await repairConflicts();

    // A yes counts for the commit it names: a lane that holds another reviewed commit is dropped and prepared again later.
    async function stillAgreed(result) {
      const changed = needsYes ? [...(result.steps ?? []), ...(result.contained ?? [])].filter((s) => s.reviewedHead !== agreed.get(s.task)).map((s) => s.task) : [];
      if (!changed.length) return true;
      if (await drop(`the reviewed commit of ${changed.join(' ')} changed after its yes`)) say(`the reviewed commit of ${changed.join(' ')} changed after its yes; this pump dropped the lane and lands the task only after a yes for the new commit`);
      return false;
    }

    // DH-1529: in hb's own source checkout, under pump.release, the landing ends with the release of what it landed, so
    // no next lane starts on the old release and the drift check hands over to the new hb once it is active. It runs
    // before the repairs of the tasks the lane left out (DH-1856), and its end without a failure ends their wait.
    async function releaseLanded() {
      try {
        if (!io.release || !io.releaseOn?.()) return;
        // DH-1541: a launch holds the reservation for minutes at most, so a release refused only for it is tried again every
        // 30 seconds, at most 20 more times (10 minutes); any other refusal, or the last one, holds landing below.
        const pause = io.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        let steps;
        for (let retry = 1; ; retry++) {
          try { steps = await io.release(landed.integration); break; } catch (e) {
            if (retry > 20 || !/holds the project launch reservation/.test(String(e?.message))) throw e;
            say(`hb release after the landing of ${ids.join(' ')} was refused: ${String(e.message).slice(0, 400)}; trying again in 30 seconds (retry ${retry} of 20)`);
            await pause(30000);
          }
        }
        memo.released = Date.now();
        // The key names this release, so the line is said after each one; the task keeps the newest.
        for (const s of steps.filter((x) => x.needs)) {
          const key = `release:refresh:${s.task}:${memo.released}`;
          requests.settle([`release:refresh:${s.task}:`], { except: [key] });
          needOnce([s.task], key, s.needs);
        }
        const up = steps.find((x) => x.step === 'upgrade');
        const summary = up ? `${up.status} - ${up.detail}` : steps.map((x) => `${x.step}: ${x.status}`).join(', ');
        const sha = steps.find((x) => x.step === 'commit')?.detail?.match(/^[0-9a-f]{12}(?= Activate )/)?.[0];
        const committed = sha && Date.parse(io.activated?.(sha));
        const seconds = Math.max(0, Math.round(((committed || memo.released) - landing) / 1000));
        const checks = steps.find((x) => x.step === 'checks')?.detail;
        say(`hb release after the landing of ${ids.join(' ')}: ${summary}, ${seconds} s since landing${checks && checks !== 'none set in release.checks' ? `, checks: ${checks}` : ''}`);
      } catch (e) {
        memo.releaseHold = true;
        memo.sayReleaseHold = () => need([...ids], 'release:hold', `hb release after the landing of ${ids.join(' ')} failed: ${String(e.message).slice(0, 800)}; this pump prepares no further lane: fix the cause, then start the pump again`);
        memo.sayReleaseHold();
      }
    }
  }
}

// What a held task's fast lane looked like, to see that it changed.
const fastState = (s) => JSON.stringify([s?.fastLane?.eligible ?? null, s?.fastLane?.reason ?? null]);

// The project's pump.lane as its manifest holds it, unchecked; undefined when it is not set (DH-1725).
export const pumpLaneSetting = (project) => readProjectManifest(project)?.pump?.lane;

// The project's pump.landAfterYes as its manifest holds it, unchecked; undefined when it is not set (DH-2970).
export const pumpYesSetting = (project) => readProjectManifest(project)?.pump?.landAfterYes;

// True when the pump releases after each landing: hb's own source checkout whose manifest sets pump.release to true.
// In hb's own source checkout or a downstream project (DH-1710); another source checkout needs its own hb, as hb release says.
export const pumpReleaseOn = (project, own = ownCheckout) => (own(project) || !sourceCheckout(project)) && readProjectManifest(project)?.pump?.release === true;

// Brings the checkout's integration branch up to origin's, fast-forward only, as hb release requires; a HEAD on another
// branch is left for the release's own preflight to refuse. Throws git's output. It merges the branch by name, not
// FETCH_HEAD, which another command's fetch in this checkout rewrites between the two calls (DH-1992).
export function syncIntegration(project, branch) {
  if (git(project, 'symbolic-ref', '--quiet', '--short', 'HEAD').stdout.trim() !== branch) return;
  const tracking = `refs/remotes/origin/${branch}`;
  for (const args of [['fetch', '--quiet', 'origin', `+refs/heads/${branch}:${tracking}`], ['merge', '--ff-only', '--quiet', tracking]]) {
    const r = git(project, ...args);
    if (!r.ok) throw new Error(`git ${args.join(' ')}: ${(r.stderr || r.stdout).trim().slice(-600)}`);
  }
}

// One pump per project: a listening socket named after the repository. The system frees it when the process ends, so
// a killed pump leaves nothing to clear. Resolves to the release function, or rejects when a pump already runs.
// shortcut: on macOS the socket is a file a killed pump leaves behind; remove the file the refusal names.
export async function pumpLock(project, options) {
  const at = pumpLockAddress(project, { ...options, bind: true });
  return new Promise((resolve, reject) => {
    // The holder answers a connection with its process id, so the refusal can name the process to end.
    const server = net.createServer((socket) => { socket.on('error', () => {}); socket.end(String(process.pid)); });
    server.once('error', (e) => {
      if (e.code !== 'EADDRINUSE') return reject(e);
      let pid = '';
      const socket = net.createConnection(at);
      socket.setTimeout(2000, () => socket.destroy());
      socket.on('data', (d) => { pid += d; });
      socket.on('error', () => {});
      socket.on('close', () => reject(new Error(`a pump is already running for this project${/^\d+$/.test(pid) ? ` (process ${pid})` : ''}; one pump per project${at.startsWith('/') ? `; if none runs, remove ${at}` : ''}`)));
    });
    server.listen(at, () => { server.unref(); resolve(() => new Promise((done) => server.close(() => done()))); });
  });
}

// Every run of this project as projectRuns reads it, from Archon's whole list, before the project's first run too; throws
// when the list is not whole, with the reason when a home gave one.
export function listRuns(project) {
  let res;
  for (let limit = 1000; limit <= 100000; limit *= 10) {
    res = allRunsJson(project, ['workflow', 'runs', '--limit', String(limit)], { placeSelected: true });
    if (!Array.isArray(res?.runs) || res.scopeFallback === true || !Number.isInteger(res.total) || res.total < res.runs.length) break;
    if (res.runs.length === res.total) return projectRuns(res.runs, project);
    if (res.runs.length < limit) break;
  }
  throw new Error(`Archon's run list for this project is incomplete${res?.refused ? `; ${res.refused}` : ''}`);
}

function reason(r) {
  return (r.stderr.trim().split('\n').filter((l) => l.startsWith('hb: ')).pop() ?? (r.stderr.trim().split('\n').pop() || `exited ${r.status}`)).replace(/^hb: /, '');
}

export function pumpStartResult(r) {
  let out;
  if (r.ok || r.timedOut) {
    try { out = JSON.parse(r.stdout); } catch { /* no confirmed reply */ }
  }
  if (r.timedOut && typeof out?.run === 'string' && out.run) {
    return { error: `hb run timed out; inspect run ${out.run} before starting again`, possibleRun: out.run, unreadable: true };
  }
  if (!r.ok) {
    // The gate's final advice line can omit the direction of the mismatch.
    const lines = r.stderr.trim().split(/\r?\n/);
    const header = lines.find((line, i) => /^hb: this project's harness is release .+, built by hb .+; the hb you called is .+$/.test(line)
      && lines[i + 1]?.startsWith("hb: this hb is older than the hb that built the release, so it does not know the release's skills, workflows and task script: nothing runs until hb itself is updated; nothing was written."));
    if (r.status === 1 && header) return { olderHb: header.slice(4), error: reason(r) };
    const blocked = lines.find((line) => line.startsWith(`hb: ${WORKFLOW_PLUGINS_NOT_READY}`));
    if (blocked) return { error: blocked.slice(4), launchBlocked: 'workflow-plugins' };
    const signIn = lines.find((line) => line.startsWith(`hb: ${SIGN_IN_FIRST}`));
    if (signIn) return { error: signIn.slice(4), launchBlocked: 'sign-in' };
    const error = reason(r);
    if (r.status === 1 && error.startsWith('launch deferred: ')) return { error: error.slice('launch deferred: '.length), deferred: true };
    const notStarted = lines.map((l) => /^not started: (\S+)$/.exec(l)?.[1]).filter(Boolean).pop();
    return { error, claimChanged: /^[A-Za-z][A-Za-z0-9]*-\d+ claim changed before its deferred pump start; nothing launched$/.test(error), ...(notStarted && { notStarted }) };
  }
  // Under --json a started run prints its JSON and a launch with nothing to do one object with status no-work
  // (docs/guide/pump-start-result.md); anything else may hide a started run, so it is an error, never no work (DH-2246).
  if (typeof out?.run === 'string') {
    const effort = printedEffort(r.stderr);
    return { run: out.run, ...(effort && { effort }) };
  }
  if (out?.status === 'no-work') return { noWork: String(out.message ?? ''), status: 'no-work' };
  return { error: `hb run printed output the pump cannot read: ${String(r.stdout).trim().split(/\r?\n/)[0].slice(0, 200)}`, unreadable: true };
}

// The answer of a refused start's probe, hb run <workflow> --preflight (DH-2197): the same workflow plugin or sign-in refusal, or
// nothing when the check passes or the preflight names any other unmet item (a launch then says that one itself).
export function pumpProbeResult(r) {
  const lines = String(r?.stdout ?? '').split(/\r?\n/);
  for (const [start, launchBlocked] of [[WORKFLOW_PLUGINS_NOT_READY, 'workflow-plugins'], [SIGN_IN_FIRST, 'sign-in']]) {
    const line = lines.find((l) => l.startsWith(`unmet: ${start}`));
    if (line) return { error: line.slice('unmet: '.length), launchBlocked };
  }
  return {};
}

// The installed workflow names a release's mappings cover.
function installedWorkflows(project) {
  try {
    const root = path.join(project, workflowLayout(project, 'installed').installed);
    return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return []; }
}

// The subscription accounts each installed workflow's mapped steps use, from the active release, with the release's
// provider/model for a workflow its mapping does not name.
function releaseWorkflowAccounts(project) {
  let archon = {};
  try {
    const id = readActive(project).release;
    if (id) archon = readJson(path.join(releasePath(project, id), 'release.json'), {}).archon ?? {};
  } catch { /* no readable release: no mapping, so the release's own provider applies */ }
  return workflowAccounts(archon, installedWorkflows(project));
}

// This project's runs from Archon's scoped and all-projects lists. An active run no repository can be proven for (its
// checkout was moved or deleted, perhaps in another project) is not counted but listed in `unattributed`: one leftover
// must not stop every cycle, and the launcher still refuses a task such a run may name. Such a run that another known
// project's run log records is listed in `elsewhere` with that project instead, and holds no place here (DH-2215).
export function inventoryRuns(project, read = archonJson, elsewhere = (ids) => runsElsewhere(project, ids)) {
  const rows = taskLaunchInventory(project, null, read);
  const unplaced = rows.filter((row) => row.possibleConflict).map((row) => row.id);
  const owners = unplaced.length ? elsewhere(unplaced) : new Map();
  return Object.assign(projectRuns(rows.filter((row) => !row.attributionUnknown), project), {
    unattributed: unplaced.filter((id) => !owners.has(id)), elsewhere: [...owners].map(([id, folder]) => ({ id, project: folder })),
  });
}

// The decision a paused run's Archon detail describes: its task from the message, its items from the artifacts, and the
// ones already answered. Pure, so the pump's real decision path is tested without an Archon stand-in.
export function decisionOf(detail, id, interpretations = []) {
  const artifacts = runArtifactsOf(detail, id);
  const items = artifacts ? decisionItems(artifacts) : [];
  const task = taskIdInRun(detail?.user_message);
  const answered = items.filter((item) => interpretations.some((d) => d?.question === item && d.run === id && (typeof d.answer === 'string' && d.answer.trim() || typeof d.done === 'string' && d.done.trim())));
  return { decision: true, task, items, answered };
}

// The hb run a fresh start is: an explicit profile is its own option, so the run selects it exactly as a hand launch would.
// The reply of hb task next --parallel --json as the pump reads it: the proposed ids, the free places, and the READY tasks
// the claim checks passed over for a dependency (`<id>: dependency <dep> is <stage>[; ...]`). Other skipped lines (a task
// not READY, no free slot, a claim or path refusal) are no waits, and a reply without skipped gives none (DH-1898).
// holds: the READY tasks held back because their paths overlap a claimed task's, one { id, other, paths } per claimed
// task with this task's own overlapping entries (`<id> paths overlap <other>, claimed by <actor>: <own> (<id>) and
// <held> (<other>)[; ...]`, joined by `; also `); absent when there is none (DH-1966).
export function proposalOf(reply) {
  const skipped = reply.skipped ?? [];
  const outside = skipped.filter(s => s.reason === 'outside pump authority');
  const waits = skipped.filter((s) => s.reason?.startsWith(`${s.id}: dependency `))
    .map((s) => ({ id: s.id, list: s.reason.slice(s.id.length + 2).split('; ') }));
  const holds = skipped.filter((s) => s.reason?.startsWith(`${s.id} paths overlap `)).flatMap((s) =>
    s.reason.slice(`${s.id} paths overlap `.length).split('; also ').flatMap((part) => {
      const m = part.match(/^(\S+), claimed by \S+: ([\s\S]*)$/);
      const paths = m ? m[2].split('; ').map((pair) => pair.match(/^([\s\S]*) \(\S+\) and [\s\S]* \(\S+\)$/)?.[1]).filter(Boolean) : [];
      return paths.length ? [{ id: s.id, other: m[1], paths: [...new Set(paths)] }] : [];
    }));
  // held: the READY tasks under a start hold (`<id> is held: <reason>[ (until <task> is DONE)]`) as { id, reason, until } (DH-2146).
  const held = skipped.filter((s) => s.reason?.startsWith(`${s.id} is held: `)).map((s) => {
    const text = s.reason.slice(`${s.id} is held: `.length);
    const m = text.match(/^([\s\S]*) \(until (\S+) is DONE\)$/);
    return { id: s.id, reason: m ? m[1] : text, until: m ? m[2] : null };
  });
  return { ids: reply.tasks.map((t) => t.id), free: reply.free, waits, ...(outside.length && { outside }), ...(holds.length && { holds }), ...(held.length && { held }) };
}

// The pump's READY write; --unless-held goes last, so an older task script that lacks it records nothing (DH-2160).
export const readyArgs = (id, version, channel, actor) => ['ready', id, '--channel', channel, '--expect-version', version, '--as', actor, '--json', '--unless-held'];
// Keep economy local to this launch, including starts without a claim receipt.
export function pumpStartEnv(workflow, receipt, env = process.env, economy) {
  const groom = workflow === 'hornbook-groom';
  if (!receipt && !groom && !economy && !('HB_AGENT_POOL_ECONOMY' in env)) return undefined;
  const launch = { ...env };
  if (receipt) launch.HB_PUMP_CLAIM_RECEIPT = receipt;
  if (groom) launch.HB_PUMP_GROOM = '1';
  if (economy) launch.HB_AGENT_POOL_ECONOMY = '1';
  else delete launch.HB_AGENT_POOL_ECONOMY;
  return launch;
}
export const startArgs = (workflow, task, actor, profile, subject) => ['run', workflow, ...(task === undefined ? [] : ['--task', task]), '--as', actor, ...(workflow === 'hornbook-adjudicate' ? ['--subject', subject ?? 'task'] : workflow === 'hornbook-recheck' ? ['--subject', 'code'] : []), ...(profile === undefined ? [] : ['--profile', profile])];
// The arguments of the pump's start: startArgs and --json, so a launch with nothing to do answers by status (DH-2246).
export const pumpLaunchArgs = (...a) => [...startArgs(...a), '--json'];
// The continuation of a failed build whose coordinator items are all answered (DH-2284); its reply is JSON already.
export const resumeArgs = (id, actor) => ['run', '--resume', id, '--as', actor];

// The facts and actions of a real project. Every run is checked and started through the hb command itself, so a check
// here is the same code, on the same host snapshot, as hb run --check.
// The arguments of the real io's hb lane <sub>: land names the actor, and prep marks the lane as this pump's (DH-1973).
export const laneArgs = (sub, tasks, actor, project, { beforeYes = false } = {}) => ['lane', sub, ...tasks, ...(sub === 'prep' ? ['--by-pump'] : []), ...(beforeYes ? ['--before-yes'] : []), '--json', ...(sub === 'land' ? ['--as', actor] : []), '--project', project];

// Resolve the route once at connection time. During a rest only the loose ref is read.
function backlogReader(project) {
  const common = commonDir(project);
  if (!common) return;
  let file;
  try { file = path.join(common, runRoute(project).ref(BRANCH)); }
  catch { return; }
  return () => {
    try {
      const id = fs.readFileSync(file, 'utf8').trim();
      if (isId(id)) return id;
    } catch { /* Missing or packed refs leave the ordinary interval in charge. */ }
  };
}

export function projectIo(project, actor, economy) {
  const readBacklog = backlogReader(project);
  const launchEnv = (workflow, receipt) => pumpStartEnv(workflow, receipt, process.env, economy);
  const show = (id) => ['show', id, '--no-fetch', '--json'];
  // Use effective holders after handover, falling back to file fields for older scripts.
  const rolesOf = (t) => {
    const legacy = t.roles === undefined;
    const actors = (role) => Array.isArray(t.roles?.[role]?.actors) ? t.roles[role].actors : [];
    const poActors = legacy ? undefined : actors('po');
    const coordinators = legacy ? t.coordinators : actors('coordinator');
    return { ...t.meta, po: shownHolder(t, 'po'), coordinator: shownHolder(t, 'coordinator'),
      coordinators, poActors, leads: legacy ? undefined : [...coordinators, ...poActors],
      version: t.version, material: openQuestions(t).filter((q) => q.material).length };
  };
  const hb = (exec, args, timeout, env, onSpawn) => exec(process.execPath, [HB, ...args, '--project', project], { cwd: project, allowFail: true, timeout, env, onSpawn, ...startEnv(env) });
  return {
    project,
    ledgerMoved(wake) {
      const before = readBacklog?.();
      if (!before) return;
      let ticks = 0;
      const timer = setInterval(() => {
        if (++ticks < 5) return; // Give every cycle at least ten seconds of rest.
        const current = readBacklog();
        if (current && current !== before) wake();
      }, 2000);
      return () => clearInterval(timer);
    },
    runs: () => inventoryRuns(project),
    // The project-wide read hb deliver runs before a claim; it throws its refusal unchanged.
    journal: () => { readRunJournal(project); },
    // The provider gap every launch refuses on (DH-2156): its message, or null when the release's providers are registered.
    providers: () => providerGap(project, activeRelease(project))?.message ?? null,
    // Read afresh each cycle, and recorded in the project's state folder each cycle.
    quota: () => ({ readings: readQuota({ env: process.env }).rows, workflows: releaseWorkflowAccounts(project) }),
    handoffs: () => handoffSources(project),
    async handoff(run) {
      const r = await hb(runAsync, ['run', '--handoff', run, '--as', actor, '--json'], 30 * 60000);
      try { return JSON.parse(r.stdout); } catch { throw new Error(reason(r)); }
    },
    saveQuota: (rows) => writeQuota(project, rows),
    recorded() {
      // Only the retired kind of settledRunLine is taken; an interrupted line is kept apart by pumpCycle and never
      // replaces a verdict the run already has.
      const out = new Map();
      for (const r of journalLines(project)) {
        // A repair whose record the ledger refused is not recorded, so the pump checks it again (DH-3149).
        if (r.run && ['passed', 'blocked'].includes(r.verdict)) { if (currentWorkflow(r.workflow) !== CONFLICT_RUN || !refusedRecording(r)) out.set(r.run, r.verdict); }
        else if (settledRunLine(r)?.verdict === 'retired') out.set(r.run, 'retired');
        else if (r.run && r.verdict === 'interrupted' && !out.has(r.run)) out.set(r.run, 'interrupted');
      }
      return out;
    },
    interruptedAt() {
      // The first interrupted line of each run, the one recorded() reads.
      const out = new Map();
      for (const r of journalLines(project)) if (r.run && r.verdict === 'interrupted' && !out.has(r.run)) out.set(r.run, Date.parse(r.at));
      return out;
    },
    // A stale run's release after a restart (DH-1972): its work saved first, abandoned only when nothing is lost.
    releaseStale: (id) => releaseStaleRun(project, id, actor),
    recording: (id) => recordLockHolder(project, id),
    async check(id) {
      const r = await hb(runAsync, ['run', '--check', id, '--as', actor, '--json'], 30 * 60000);
      try { return JSON.parse(r.stdout); } catch { throw new Error(reason(r)); }
    },
    // A paused hornbook-task run at the decision wait: its items from the artifacts, and which of them already have the
    // PO's recorded answer for this run. For any other pause it says whether a usage limit is the cause. Read only; the answer itself is hb run --answer.
    decision(id) {
      const detail = archonJson(project, ['workflow', 'get', id, '--verbose'], 60000);
      if (!decisionWaitOf(detail)) return { decision: false, ...(pausedOnQuota(detail) && { quotaPaused: true }) };
      const task = taskIdInRun(detail.user_message);
      let interpretations = [];
      if (task) { try { interpretations = taskScript(project, ['show', task, '--no-fetch', '--json']).interpretations ?? []; } catch { /* no answer is known */ } }
      return decisionOf(detail, id, interpretations);
    },
    // A failed build's classification/results.json in its artifacts folder, read through its Archon detail as decision() does;
    // null when it cannot be read.
    classification(id) {
      try {
        const artifacts = runArtifactsOf(archonJson(project, ['workflow', 'get', id, '--verbose'], 60000), id);
        return artifacts ? readJson(path.join(artifacts, 'classification/results.json')) : null;
      } catch { return null; }
    },
    async answer(id) {
      const r = await hb(runAsync, ['run', '--answer', id, '--as', actor, '--json'], 10 * 60000, launchEnv());
      try { return JSON.parse(r.stdout); } catch { throw new Error(reason(r)); }
    },
    // A failed build's continuation by the rule hb task next-step and hb deliver use (DH-2284); null when unreadable.
    continuation(id) {
      let claim, task;
      try { claim = taskScript(project, ['status', id, '--no-fetch', '--json']).claim; task = taskScript(project, show(id)); } catch { return null; }
      return stoppedContinuation(project, { id, version: task.version, claim, decisions: task.interpretations ?? [] });
    },
    // Why a run in quota custody waits for its handoff, the check hb deliver makes before a resume (DH-2290); null when free.
    custody(id) { return quotaCustodyRefusal(project, id); },
    // hb run --resume prints its started run as JSON and refuses with an hb: line; a missing sign-in is answered, not thrown.
    async resume(id) {
      const r = await hb(runAsync, resumeArgs(id, actor), 10 * 60000, launchEnv());
      try { if (r.ok) return JSON.parse(r.stdout); } catch { /* the refusal below */ }
      const out = pumpStartResult(r);
      if (out.launchBlocked === 'sign-in') return out;
      throw new Error(reason(r));
    },
    // An explicit profile goes to every fresh run's own hb run; a run that exists keeps the one it started with.
    async start(workflow, task, receipt, profile, subject, onSpawn) {
      const r = await hb(runAsync, pumpLaunchArgs(workflow, task, actor, profile, subject), 10 * 60000, launchEnv(workflow, receipt), onSpawn);
      return pumpStartResult(r);
    },
    // The preflight of a start a workflow plugin refusal stopped (DH-2197): the same arguments, profile and claim receipt.
    async probe(workflow, task, receipt, profile, subject) {
      const r = await hb(runAsync, [...startArgs(workflow, task, actor, profile, subject), '--preflight'], 10 * 60000, launchEnv(workflow, receipt));
      return pumpProbeResult(r);
    },
    propose(n, places) {
      const limits = places ? ['--economy-places', JSON.stringify(places)] : [];
      const p = taskScript(project, ['next', '--parallel', String(n), ...limits, '--as', actor, '--no-fetch', '--json']);
      return proposalOf(p);
    },
    claim(id) {
      let claimed;
      for (let attempt = 1; ; attempt++) {
        try {
          claimed = taskScript(project, ['claim', id, '--as', actor, '--json']);
          break;
        } catch (e) {
          if (attempt >= 3 || !/contention|push failed/.test(e.message)) throw e;
        }
      }
      if (claimed.receipt) return claimed.receipt;
      if (!claimed.ledger) return null;
      // Pin the read to the claim write so a same-actor replacement cannot supply the receipt.
      try { return taskScript(project, ['status', id, '--no-fetch', '--ref', claimed.ledger, '--json']).claim?.receipt; } catch { return null; }
    },
    roles: (id) => rolesOf(taskScript(project, show(id))),
    rolesBatch: (ids) => taskReads(project, ids.map(show)).map(({ status, stdout }) => {
      if (status !== 0) return {};
      try { return rolesOf(JSON.parse(stdout)); } catch { return {}; }
    }),
    // The split drafts hb task ready refuses (DH-1274), from the task's draft receipts as the ledger stores them.
    splitDrafts(id, version) {
      const { ledger, history } = taskScript(project, ['history', '--task', id, '--no-fetch', '--json']);
      const drafts = history.filter((h) => h.type === 'draft').map((h) => {
        const r = git(project, 'show', `${ledger}:${h.receipt}`);
        if (!r.ok) throw new Error(`cannot read the draft receipt ${h.receipt} of ${id}`);
        return JSON.parse(r.stdout);
      });
      return lastGroomSplit(drafts, id, version, statePath(project, 'runs.jsonl'));
    },
    // DH-1971: the blocker findings the last counted task adjudication accepted, as { receipt, finding }, while it weighed
    // `version` (or names none) and no grill or task recheck came after it; [] otherwise.
    acceptedBlockers(id, version) {
      const { ledger, history } = taskScript(project, ['history', '--task', id, '--no-fetch', '--json']);
      const cache = new Map();
      const read = (receipt) => {
        if (!cache.has(receipt)) {
          const r = git(project, 'show', `${ledger}:${receipt}`);
          if (!r.ok) throw new Error(`cannot read the receipt ${receipt} of ${id}`);
          cache.set(receipt, JSON.parse(r.stdout));
        }
        return cache.get(receipt);
      };
      const at = history.findLastIndex((h) => h.type === 'adjudication' && h.counted !== false && read(h.receipt).subject === 'task');
      if (at < 0) return [];
      const adjudication = read(history[at].receipt);
      if (adjudication.taskVersion && adjudication.taskVersion !== version) return [];
      if (history.slice(at + 1).some((h) => h.type === 'grill' || (h.type === 'recheck' && read(h.receipt).subject === 'task'))) return [];
      return adjudication.dispositions.filter((d) => d.disposition === 'accepted'
        && (read(d.receipt).findings ?? []).some((f) => f.id === d.finding && f.severity === 'blocker')).map((d) => ({ receipt: d.receipt, finding: d.finding }));
    },
    verifying: () => taskScript(project, ['list', '--status', 'VERIFY', '--no-fetch', '--json']).tasks,
    // The tasks at VERIFY and every open task with its dependencies, from one ledger read (DH-2970).
    landingTasks: () => landingTasks(taskScript(project, ['list', '--no-fetch', '--json']).tasks),
    landings: () => closedLanes(project),
    activeRelease: () => readActive(project).release,
    landAfterYes: () => pumpYesSetting(project),
    conflicts: () => closedLaneConflicts(project),
    openConflicts: () => openLaneConflicts(project),
    // hb lane itself, so each command takes the host, gates and lock a coordinator's would; run as a process of its own so
    // the pump's cycles go on beside it, and a refusal rejects with its reason.
    async lane(sub, tasks = [], { beforeYes, signal, expectLane } = {}) {
      let stopped;
      // Only an early landing's check has a signal; the mark lets a later pump end it. A variable, as an older release refuses an unknown option.
      const env = signal ? { ...process.env, HB_EARLY_CHECK: '1' } : expectLane ? { ...process.env, HB_PUMP_EXPECT_LANE: expectLane } : process.env;
      const onSpawn = (_, child) => signal?.addEventListener('abort', () => { stopped = endTree(child); }, { once: true });
      const r = await runAsync(process.execPath, [HB, ...laneArgs(sub, tasks, actor, project, { beforeYes })], { cwd: project, onSpawn, env, ...startEnv(env) });
      await stopped; // a stopped check has ended with every process it started
      if (stopped) giveBackStopped(laneState(project).lane);
      try { return JSON.parse(r.stdout); } catch { throw new Error(reason(r)); }
    },
    async endCheck(checking, lane) {
      const ended = await endLeftCheck(checking);
      if (ended) giveBackStopped(lane);
      return ended;
    },
    async laneAsync(sub, profile) {
      const r = await runAsync(process.execPath, [HB, 'lane', sub, '--as', actor, ...(profile === undefined ? [] : ['--profile', profile]), '--json', '--project', project], { cwd: project, ...startEnv(process.env) });
      try { return JSON.parse(r.stdout); } catch { throw new Error(reason(r)); }
    },
    // Confirms an adjudication by the digest of the proposal just read, through hb run --check as a coordinator would.
    confirm(id, digest) {
      const r = hb(run, ['run', '--check', id, '--as', actor, '--digest', digest, '--json'], 30 * 60000);
      let out;
      try { out = JSON.parse(r.stdout); } catch { throw new Error(reason(r)); }
      if (!r.ok || !out?.recorded?.receipt) throw new Error(String(out?.problems?.[0] ?? reason(r)));
      return out;
    },
    refresh(id) {
      const release = takeTaskLaunchLock(project, id, actor);
      try {
        const state = resolveTaskLaunch(project, id, actor, () => taskLaunchInventory(project, id, archonJson));
        if (state.pending) throw deferredLaunch(state.pending);
        const conflict = matchingTaskRun(state.rows, id, actor);
        if (conflict) throw deferredLaunch(conflict.reason);
        return taskScript(project, ['refresh', id, '--as', actor, '--json'], { timeout: 5 * 60000 });
      } finally { release(); }
    },
    ready: (id, version, channel) => taskScript(project, readyArgs(id, version, channel, actor), { exec: runAsync }),
    // The brief is the cycle's first read of the ledger and fetches it; the list then reads the same snapshot.
    brief: () => taskScript(project, ['brief', '--json']),
    refining: () => taskScript(project, ['list', '--status', 'REFINING', '--no-fetch', '--json']).tasks,
    // DH-1757's flow facts at the given time, or { unavailable }.
    flow: (now) => flowPart((args) => taskScript(project, args), now),
    adjudicated: (id, run) => adjudicationReceipt(project, id, run, { fetch: false }),
    history: (id) => taskScript(project, ['history', '--task', id, '--no-fetch', '--json']).history,
    // One task's current stage and condition, from the same local ledger the list read.
    status: (id) => taskScript(project, ['status', id, '--no-fetch', '--json']),
    // What a said-once request compares (DH-2980), by task, from one local read; a task that cannot be read is left out.
    requestFacts(ids) {
      const answers = taskReads(project, ids.flatMap((id) => [['status', id, '--no-fetch', '--json'], ['history', '--task', id, '--no-fetch', '--json']]));
      return Object.fromEntries(ids.flatMap((id, i) => {
        const [status, history] = answers.slice(2 * i, 2 * i + 2);
        return status.status === 0 && history.status === 0 ? [[id, taskFacts(JSON.parse(status.stdout), JSON.parse(history.stdout).history)]] : [];
      }));
    },
    running: (options) => runningTasks(project, options)?.running ?? null,
    launches: (since, ended) => { const workflows = new Map(); return { tasks: launchingTasks(project, since, workflows, ended), unnamed: launchesInProgress(project), workflows }; },
    poolWaiting: () => poolWaiting(poolDir(project)),
    economyLines: (profile) => economyLines(project, actor, profile, { start: () => economyStart(project, profile), read: (args) => taskScript(project, args) }),
    // The same holds hb run admits against: this project's state folder and Archon's own run list, read for one workflow.
    holds(workflow) {
      let steps;
      try { steps = workflowSteps(project, workflow); } catch { return []; }
      const runs = archonJson(project, ['workflow', 'runs', '--limit', '1000']).runs;
      return holdsForWorkflow(project, workflow, { steps, runs, readDetail: (id) => archonJson(project, ['workflow', 'get', id, '--verbose']) });
    },
    checkProfile: (profile) => checkProfileSelection(project, ['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate'], profile),
    outcomes: () => launchOutcomes(project),
    recordOutcome: (row) => appendRunsLine(project, row),
    max: () => taskScript(project, ['next', '--parallel', '1', '--json']).max,
    retro: () => readRetroFacts(project),
    waitingReports: (now) => waitingReports(project, now),
    // hb optimise review as a process of its own, so cycles go on beside it (DH-1869); its result, or its last stderr line.
    // The ids it leaves out go in an environment value that only this call sets, and it names each entry it finds not measured
    // on a stderr line of its own as it goes, so a review that is cut off has told what it found (DH-3017).
    async optimiseReview(signal, { skip = [], found = () => {} } = {}) {
      const env = { ...process.env, [REVIEW_SKIP]: skip.join(',') };
      const args = [HB, 'optimise', 'review', '--as', actor, '--json', '--project', project];
      const child = spawn(process.execPath, args, {
        cwd: project, env, ...startEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let stdout = '', stderr = '', partial = '';
      child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data; });
      child.stderr.setEncoding('utf8').on('data', (data) => {
        const lines = (partial + data).split('\n');
        partial = lines.pop();
        for (const line of lines) if (line.startsWith(NOT_MEASURED_LINE)) found(line.slice(NOT_MEASURED_LINE.length).trim()); else stderr += `${line}\n`;
      });
      // Passing signal to spawn would reject on abort before the child closes.
      signal?.addEventListener('abort', () => child.kill(), { once: true });
      const [status] = await once(child, 'close');
      if (status !== 0) throw new Error((stderr + partial).trim().split('\n').pop() || `exited ${status}`);
      return JSON.parse(stdout);
    },
    releaseOn: () => pumpReleaseOn(project),
    // DH-1856: the commit time of hb release's newest "Activate <release>" commit on origin's integration branch, as the
    // last fetch or the release's own push left it; null when there is none or it cannot be read. Nothing is fetched.
    activated(sha) {
      if (sha) {
        const r = git(project, 'show', '-s', '--format=%cI', sha, '--');
        return (r.ok && r.stdout.trim()) || null;
      }
      const branch = integrationBranch(project);
      const r = branch ? git(project, 'log', '-1', '--format=%cI', '--grep=^Activate ', `refs/remotes/origin/${branch}`, '--') : null;
      return (r?.ok && r.stdout.trim()) || null;
    },
    // DH-2350: origin's integration head, asked of origin itself, since a cycle whose tasks are all held runs no prep and fetches nothing.
    integrationHead(branch = integrationBranch(project)) {
      const r = branch ? run('git', ['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: project, allowFail: true, timeout: 60000 }) : null;
      return (r?.ok && r.stdout.split(/\s/)[0]) || null;
    },
    laneSetting: () => pumpLaneSetting(project),
    // hb release itself, as a process of its own so cycles go on beside it; its steps, or a throw naming its failed steps.
    async release(branch) {
      syncIntegration(project, branch);
      const r = await runAsync(process.execPath, [HB, 'release', '--bump', 'patch', '--as', actor, '--json', '--project', project], { cwd: project, ...startEnv(process.env) });
      let out;
      try { out = JSON.parse(r.stdout); } catch { throw new Error(reason(r)); }
      if (out.ok !== true) throw new Error((out.steps ?? []).filter((x) => x.status === 'failed').map((x) => `${x.step}: ${x.detail}`).join('; ') || reason(r));
      return out.steps;
    },
  };
}

// The active release and the hb code this process would run now; a value that cannot be read is null. For an economy
// pump also its agent pool caps read now from hornbook.json, validated as the start validates them (DH-2254): pool, or
// poolProblem when the setting cannot be used.
export function hbState(project, { economy } = {}) {
  let release = null;
  try { release = readActive(project).release ?? null; } catch { /* unreadable: no drift */ }
  const state = { release, fingerprint: thisHb().fingerprint ?? null };
  if (!economy) return state;
  let setting;
  try { setting = JSON.parse(fs.readFileSync(manifestPath(project), 'utf8')); } catch (e) {
    return { ...state, poolProblem: e.code ? `${manifestName(project)} cannot be read: ${e.code}` : `${manifestName(project)} is not valid JSON: ${e.message}` };
  }
  try { return { ...state, pool: economyOptions({ economy: true }, setting?.agentPool) }; } catch (e) { return { ...state, poolProblem: e.message }; }
}

// An economy pump's caps in its start line's words: total 4, build 2, refine 1. Equal words are equal caps.
export const poolWords = (pool) => [`total ${pool.total}`, ...ECONOMY_ROLES.filter((r) => pool.roles?.[r]).map((r) => `${r} ${pool.roles[r]}`)].join(', ');

// Why a pump that started at `seen` must re-execute, or null. An unreadable value counts as no change, so an unreadable
// state never ends the pump.
export function hbDrift(seen, now) {
  if (seen?.release && now?.release && seen.release !== now.release) return `the active release moved from ${seen.release} to ${now.release}`;
  if (seen?.fingerprint && now?.fingerprint && seen.fingerprint !== now.fingerprint) return 'the hb code changed';
  if (seen?.pool && now?.pool && poolWords(seen.pool) !== poolWords(now.pool)) return `the agent pool setting changed from ${poolWords(seen.pool)} to ${poolWords(now.pool)}`;
  return null;
}

// The state an economy pump compares later reads with: its pool is the caps it started with, not a later read (DH-2254).
export const startState = (state, economy) => (economy ? { ...state, pool: economy } : state);

// The line that says, once per problem, that an economy pump keeps its caps because the setting cannot be used.
export const poolProblemLine = (problem, economy) => `the agent pool setting in hornbook.json cannot be used (${problem}); the pump keeps ${poolWords(economy)}`;

// The limit arguments a handed-over pump gets: --economy alone, since it refuses --builds and --grooms (DH-2144).
export const pumpLimitArgs = ({ builds, grooms, economy }) => (economy ? ['--economy'] : ['--builds', String(builds), '--grooms', String(grooms)]);

export function pumpSleep(ms, wake) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake?.then(() => { clearTimeout(timer); resolve(); });
  });
}

// Runs the cycles. It ends after its cycle limit and says so; the runs it started keep going without it. Before each
// cycle after the first it hands over through reexec, with the cycles left, when the active release, the hb code or an
// economy pump's agent pool caps changed, and returns.
export async function pump(project, actor, {
  builds, grooms = GROOMS, total, economy, cycles = CYCLES, once = false, profile, land = false, lane, intervalMs = 60000, io = projectIo(project, actor, economy), lock = pumpLock, env = process.env,
  say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`), sleep = pumpSleep,
  drift = () => hbState(project, { economy }), reexec, now = Date.now, route,
} = {}) {
  // A workflow node performs its own assignment; it starts no runs and claims nothing.
  if (env.HB_READONLY) throw new Error('hb pump cannot run inside a workflow run (HB_READONLY is set)');
  if (!/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('pump needs --as <host>:<name>: the coordinator its claims and runs are recorded as');
  if (workflowLayout(project, 'installed') === OLD_WORKFLOW_LAYOUT) throw new Error([
    'hb pump requires the current workflow layout before it can claim tasks. To keep the rolled-back release, run pump with the Hornbook version that built it.',
    ...workflowMigration(manifestName(project)),
  ].join('\n'));
  // An explicit profile the active release does not allow refuses the pump before it takes the lock or claims anything.
  if (profile !== undefined) io.checkProfile?.(profile);
  const release = await lock(project);
  let held = true;
  try {
    // DH-2616: on a private workflow route every write and launch below is bound to the route the pump was admitted on.
    const print = say, own = io;
    if (route) { route.begin(); io = route.guard(io); say = route.lines(say); }
    // The ledger's parallel.max is the number of builds unless the command names one.
    builds ??= io.max();
    const limit = once ? 1 : cycles;
    const memo = { said: new Set(), tried: new Set(), refused: new Map(), requests: openRequests(own, () => !!route?.stopped()) };
    say(`pump started for ${limit} cycle${limit === 1 ? '' : 's'} (${economy ? economyStartWords(economy, builds) : `builds ${builds}, grooms ${grooms}`}${total === undefined ? '' : `, total ${total}`}${land ? ', approving clean grooms under pumpConfirm and landing the tasks at VERIFY' : ''})`);
    if (economy) for (const line of io.economyLines?.(profile) ?? []) say(line);
    const seen = startState(drift(), economy);
    let places = { builds: null, grooms: null }, why = null;
    let scheduled = limit;
    for (let c = 1; c <= scheduled; c++) {
      // An activation leaves this process on the old hb, whose every launch is refused: hand over to the current hb. An
      // economy pump also hands over when its pool caps changed, and keeps its caps while the setting cannot be used.
      if (!why && c > 1) {
        const state = drift();
        why = hbDrift(seen, state);
        const problem = economy && state?.poolProblem;
        if (problem && !memo.said.has(`pool:${problem}`)) { memo.said.add(`pool:${problem}`); say(poolProblemLine(problem, economy)); }
      }
      memo.handover = !!why;
      // While a landing with its release is in flight the cycles go on (DH-1965), starting no second landing; the pump
      // hands over once it has ended, on its last cycle, or right after a launch the activated release refused.
      if (why && (!memo.landing || c === scheduled || memo.olderHb)) {
        // A landing in flight ends before the hand-over, so the new pump never meets this pump's lane; a review in flight
        // ends too, so the new pump's first review never runs beside it.
        memo.reviewController?.abort();
        await memo.landing;
        await memo.review;
        if (route?.stopped()) break; // work in flight met a changed route: the pump ends below and hands nothing over
        const left = scheduled - c + 1;
        say(`${why}; the pump re-executes on the current hb for the ${left} cycle${left === 1 ? '' : 's'} left`);
        held = false;
        await release();
        // observePump's hand-over (src/pump-handoff.mjs) starts the new pump and says whether it took over; this one ends here.
        await reexec({ actor, builds, grooms, profile, cycles: left, ...(land && { land }), ...(lane !== undefined && { lane }), ...(total !== undefined && { total }), ...(economy && { economy }) });
        return;
      }
      memo.olderHb = false;
      try { places = await pumpCycle({ actor, builds, grooms, total, economy, land, lane, last: c === scheduled, io, say, memo, profile, now: now() }); if (places.builds !== null && !route?.stopped()) route?.settle(memo.deferred.keys()); } catch (e) { say(`cycle ${c} stopped: ${e.message}`); }
      if (route?.stopped()) break;
      // A hand-over that is due waits for no interval.
      if (c < scheduled && !(why && (memo.olderHb || !memo.landing))) {
        const wake = Promise.withResolvers();
        if (memo.landing) memo.wake = wake.resolve;
        const stop = io.ledgerMoved?.(() => wake.resolve('backlog'));
        try {
          const reason = await Promise.race([sleep(intervalMs, wake.promise), wake.promise]);
          if (reason === 'backlog') scheduled++;
        } finally {
          stop?.();
          delete memo.wake;
        }
      }
    }
    if (route?.stopped()) memo.reviewController?.abort();
    await memo.landing;
    await memo.review;
    if (route?.stopped()) {
      const { tasks, text } = route.stopLine();
      memo.requests.finish({ key: 'route:stop', tasks, text, once: true });
      print(`NEEDS COORDINATOR: ${text}`);
      return { ...places, routeStopped: true };
    }
    say(`pump ended after its limit of ${limit} cycle${limit === 1 ? '' : 's'}, with ${places.builds ?? 'unknown'} builds and ${places.grooms ?? 'unknown'} grooms running; start it again or the places will empty`);
    return places;
  } finally { if (held) await release(); }
}
