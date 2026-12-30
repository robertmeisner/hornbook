// The production side of the quota handoff (DH-1173): the facts, locks, settlement and launch that handoffQuota (the
// orchestrator in quota-failover.mjs) is given. It imports Archon and the detached launcher, so the callers that start a
// run (hb run --handoff, hb deliver, hb pump) use it and archon.mjs itself never does.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { activeRelease, archonJson, STATUS_READ_MS } from './archon.mjs';
import { messagePointer, readRunInput, recordedFullMessage } from './run-preflight.mjs';
import { taskScript } from './task-branch.mjs';
import { failoverOpted, quotaStopsFor } from './run-stops.mjs';
import { checkRun, deliveryLaunchOf, handoffBase, journalLines, withRecordLock, writeDeliveryLine } from './verdict-recording.mjs';
import { runArtifactsOf } from './run-verify.mjs';
import { withRunHome } from './run-listings.mjs';
import { launchDetached } from './detach.mjs';
import { currentWorkflow } from './names.mjs';
import { parseNodes, providerProfileFacts } from './models.mjs';
import { resolveAccounts } from './provider-profiles.mjs';
import { releasePath } from './project.mjs';
import { inspectTaskLaunch, taskIdInRun, takeTaskLaunchLock, taskLaunchInventory } from './task-launch.mjs';
import { custodyOf, handoffQuota, handoffsOf, bindingOf, launchesOf } from './quota-failover.mjs';
import { git } from './util.mjs';

const HOST_LINES = /^(?:Provider profile|Host launch branch): .*$/gm;
// A message as the user gave it: the lines hb adds at launch (the profile and the run branch) are not part of the input.
export const inputMessage = (message) => String(message ?? '').replace(HOST_LINES, '').replace(/\n{2,}/g, '\n').trim();
const words = (message) => inputMessage(message).split(/\s+/);

const rosterOf = (project) => {
  const release = activeRelease(project);
  return release?.providerProfiles ? { release: release.id, roster: providerProfileFacts(release, releasePath(project, release.id), { parseNodes }) } : { release: release?.id ?? null, roster: null };
};

// The workflow inputs a successor reproduces, as hb launches them: a build is the claimed task itself, the others carry the
// subject and exact target the source recorded.
const inputsOf = (workflow, detail) => {
  const [task, subject, target] = words(detail.user_message);
  return { task: taskIdInRun(detail.user_message) ?? task ?? null, subject: workflow === 'hornbook-groom' || workflow === 'hornbook-task' ? undefined : subject, target: workflow === 'hornbook-recheck' ? target : undefined };
};

// The whole message of a run: a file-route run's recorded message is only a pointer (its path differs per run), so the copy the
// provenance gate kept in the run's artifacts, or the file itself while its bytes still match the pointer, stands in for it.
function fullMessage(detail, runId) {
  const text = String(detail?.user_message ?? '');
  const pointer = messagePointer(text);
  if (!pointer) return text;
  const artifacts = runArtifactsOf(detail, runId);
  const copy = artifacts ? recordedFullMessage(artifacts, text) : null;
  if (copy !== null) return copy;
  try {
    const bytes = fs.readFileSync(pointer.file);
    if (createHash('sha256').update(bytes).digest('hex') === pointer.sha256) return bytes.toString('utf8');
  } catch { /* the file is gone: the pointer alone is all there is */ }
  return text;
}

const readDetail = (project, runId) => withRunHome(project, runId, () => archonJson(project, ['workflow', 'get', runId, '--verbose'], STATUS_READ_MS));

// Everything that can already explain the stop besides quota: a recorded spend or operator stop, or a failed step the typed
// quota occurrence does not name.
function otherCauses(rows, runId, detail, entry) {
  const found = [];
  if (rows.some((r) => r?.run === runId && typeof r.stopped === 'string' && r.stopped.trim())) found.push('a spend or limit stop is recorded for the run');
  if (rows.some((r) => r?.run === runId && r.operatorStop) && !rows.some((r) => r?.run === runId && r.operatorStopResolution)) found.push('an unresolved operator stop is recorded for the run');
  const named = new Set((entry?.steps ?? []).map((s) => s.step));
  for (const node of detail?.nodes ?? []) if (node?.state === 'failed' && !named.has(node.nodeId)) found.push(`step ${node.nodeId} failed and the quota occurrence does not name it`);
  return found;
}

// The io of one handoff attempt on `runId`. `launch` and `admit` come from the caller: the CLI and the pump pass the ordinary
// ones, so a fresh launch's actor, route and spend checks still apply in full.
export function handoffIo(project, runId, { actor, admit = () => null, launch = launchDetached, check = checkRun, realpath = (p) => fs.realpathSync(p), account = resolveAccounts } = {}) {
  let held = null;
  let detail = null;
  let task = null;
  // The orchestrator reads under the record lock and again under the launch reservation.
  const rows = () => {
    if (detail) return currentWorkflow(detail.workflow_name) === 'hornbook-task' ? readRunJournal(project, task) : journalLines(project);
    const history = journalLines(project);
    const source = history.findLast(row => row.run === runId && row.workflow);
    if (source && currentWorkflow(source.workflow) !== 'hornbook-task') return history;
    const proof = history.findLast(row => row.run === runId && row.deliveryLaunch)?.deliveryLaunch;
    return readRunJournal(project, proof?.task);
  };
  const entryOf = () => quotaStopsFor(project, runId).findLast((h) => h.complete && String(h.occurrence).startsWith('failed:'));
  const factsOf = () => {
    detail = readDetail(project, runId);
    if (detail?.id !== runId) throw new Error(`run ${runId} cannot be read from its engine home`);
    const workflow = currentWorkflow(detail.workflow_name);
    const { release, roster } = rosterOf(project);
    const base = handoffBase(project, runId, detail);
    const { proof, protectedRun, profile } = base;
    const inputs = inputsOf(workflow, detail);
    task = base.task ?? inputs.task;
    return {
      status: detail.status, workflow, task, profile, roster, release, proof,
      pause: detail.status === 'paused' && detail.metadata?.wait ? detail.metadata.wait : null,
      resumable: detail.metadata?.resumable === true || (detail.status !== 'paused' && detail.metadata?.wait != null && typeof detail.metadata.wait === 'object'),
      other: otherCauses(rows(), runId, detail, entryOf()),
      inputs,
      binding: base.eligible ? bindingOf({ workflow, task, message: inputMessage(fullMessage(detail, runId)), proof, ...inputs }) : null,
    };
  };
  return {
    rows, append: (row) => writeDeliveryLine(project, row),
    locked: (fn) => withRecordLock(project, runId, fn),
    facts: factsOf,
    resolve: (id, profile) => account(id, profile, process.env), realpath,
    admit: () => admit(),
    reserve: () => { held = takeTaskLaunchLock(project, task ?? runId, actor); return held; },
    // The same facts read again under the project reservation, with the claim that must still be the original one.
    revalidate(facts, choice) {
      const problems = [];
      const now = rosterOf(project);
      if (now.release !== facts.release) problems.push(`the active release changed from ${facts.release} to ${now.release} (a pending or finished activation)`);
      if (now.roster?.failover !== true || !now.roster.profiles?.some((p) => p.id === choice.profile)) problems.push('the roster no longer opts in or no longer allows the chosen profile');
      if (failoverOpted(project) !== true) problems.push('failover is no longer opted in');
      if (facts.workflow === 'hornbook-task') {
        const status = taskScript(project, ['status', facts.task, '--json']);
        const proof = facts.proof;
        if (!proof) problems.push('the run has no host launch proof');
        else {
          if (status.version !== proof.version) problems.push(`the task version changed from ${proof.version} to ${status.version}`);
          if (status.claim?.receipt !== proof.claimReceipt) problems.push('the claim receipt is not the original one');
          if ((status.claim?.baseline ?? null) !== (proof.claimBaseline ?? null)) problems.push('the claim baseline is not the original one');
          if (status.claim?.actor?.id !== actor) problems.push(`the task is claimed by ${status.claim?.actor?.id ?? 'nobody'}, not by ${actor}`);
        }
      }
      return { problems };
    },
    // Ordinary settlement of the proved source: the existing checkpoint and task-branch delivery path, nothing of its own.
    async settle() {
      const res = await check(project, runId, actor);
      const recorded = res?.recorded;
      if (recorded?.held) return { held: recorded.held };
      if (recorded?.refused) return { held: `recording was refused: ${String(recorded.refused).slice(0, 300)}` };
      if (recorded?.checkpoint?.reason) return { held: `uncommitted work was not committed: ${recorded.checkpoint.reason}` };
      if (detail && currentWorkflow(detail.workflow_name) === 'hornbook-task') {
        if (!['pushed', 'unchanged'].includes(recorded?.delivery?.outcome)) return { held: `the task branch delivery is ${recorded?.delivery?.outcome ?? 'not recorded'}${recorded?.delivery?.reason ? ` (${recorded.delivery.reason})` : ''}` };
        return { preserved: true, head: recorded.checkpoint?.commit ?? recorded.delivery?.to ?? recorded.delivery?.head ?? null };
      }
      return { preserved: true, head: null };
    },
    contains: (head, base) => (head && base ? git(project, 'merge-base', '--is-ancestor', head, base).ok : null),
    // No start is proved only when the exact launch never reached its pending record, or its recorded attempt settles to no run.
    async noStart(intent) {
      const pending = rows().some((r) => r?.launchPending && r.quotaSource?.intent === intent);
      if (!pending) return true;
      if (!task || !['hornbook-task', 'hornbook-groom'].includes(currentWorkflow(detail?.workflow_name))) return false;
      try {
        const inventory = () => taskLaunchInventory(project, task, (dir, args) => archonJson(dir, args));
        const res = inspectTaskLaunch(project, task, actor, inventory, { onlyPending: false });
        return res.settled === true && res.row === null;
      } catch { return false; }
    },
    async launch({ profile, source }) {
      const facts = detail && { workflow: currentWorkflow(detail.workflow_name), ...inputsOf(currentWorkflow(detail.workflow_name), detail) };
      if (!facts) throw Object.assign(new Error('the source run was not read'), { noStart: true });
      // A groom's own notes are its input: the successor is launched with them, as the source's first Run input note.
      const notes = facts.workflow === 'hornbook-groom' ? readRunInput(fullMessage(detail, runId)) : null;
      const out = await launch(project, facts.workflow, notes?.[0] ?? '', { task: facts.task, actor, subject: facts.subject, head: facts.target, profile, quotaSource: source, reserved: true });
      if (out?.error) throw Object.assign(new Error(out.error), { noStart: out.deferred === true });
      if (out?.noWork) throw Object.assign(new Error(out.noWork.message ?? 'nothing to launch'), { noStart: true });
      return { run: out?.started?.run ?? null };
    },
    // The started run's actual launch facts, in the shape verifyStart compares.
    started(run) {
      const workflow = currentWorkflow(detail.workflow_name);
      const now = readDetail(project, run);
      const proof = deliveryLaunchOf(project, run);
      const inputs = inputsOf(workflow, now);
      const task = proof?.task ?? inputs.task;
      return { ...bindingOf({ workflow, task, message: inputMessage(fullMessage(now, run)), proof, ...inputs }) };
    },
  };
}

export async function handoffRun(project, runId, options = {}) {
  return handoffQuota(runId, handoffIo(project, runId, options));
}

// The sources a pump may ask a handoff for: ended runs held in custody whose occurrence nobody has continued yet.
export function handoffSources(project) {
  const rows = journalLines(project);
  const runs = new Set(rows.filter((r) => typeof r?.run === 'string' && r.quotaCustody).map((r) => r.run));
  const out = [];
  for (const run of runs) {
    const claim = custodyOf(rows, run);
    if (!claim || claim.state === 'released' || failoverOpted(project) !== true) continue;
    const handoffs = handoffsOf(rows, run, claim.occurrence);
    if (handoffs.some((h) => h.state === 'started')) continue;
    // An intent still open is reconciled by the next attempt, never started again beside it.
    const task = rows.findLast((r) => r?.run === run && (r.deliveryLaunch?.task ?? r.task))?.deliveryLaunch?.task ?? rows.findLast((r) => r?.run === run && r.task)?.task ?? null;
    const workflow = rows.findLast((r) => r?.run === run && r.workflow)?.workflow ?? null;
    out.push({ run, task, workflow, occurrence: claim.occurrence });
  }
  return out;
}

// The owner's explicit give-back of a run held in custody: the run keeps (or regains) its ordinary recovery.
export function releaseCustody(project, runId, actor, reason = 'released by the owner') {
  if (!/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('releasing custody records its actor; pass --as <host>:<name>');
  const claim = custodyOf(journalLines(project), runId);
  if (!claim) return { released: false, reason: `run ${runId} is not held in quota custody` };
  const started = handoffsOf(journalLines(project), runId, claim.occurrence).find((h) => h.state === 'started');
  if (started) return { released: false, reason: `run ${runId} was already continued by run ${started.successor}` };
  writeDeliveryLine(project, { run: runId, quotaCustody: { occurrence: claim.occurrence, state: 'released', by: actor, reason }, at: new Date().toISOString() });
  return { released: true };
}

export { launchesOf };
