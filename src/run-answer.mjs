// Answers a paused run.
import { operatorCli, refusal, toolVersion, workflowArgs } from './archon-cli.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { harnessGitConfig } from './archon-gitconfig.mjs';
import { STOP_SIGNALS } from '../components/backlog/lib/process-tree.mjs';
import { recordedFolderEnv } from './claude-config.mjs';
import { continuationProfile } from './provider-profiles.mjs';
import { releasePath } from './project.mjs';
import { restoreDetail, runReleaseCopy } from './release-restore.mjs';
import { exists, readJson, run, writeJsonAtomic } from './util.mjs';
import { ANSWERED_MERGES, answerMerges } from './answer-merges.mjs';
import { currentWorkflow } from './names.mjs';
import { spawnGated, startLowered } from './task-launch.mjs';
import { refuseWhileConsoleLive } from './answer-console.mjs';
import { withRunHome } from './run-listings.mjs';
import { decisionItems, decisionWaitOf, runArtifactsOf } from './run-verify.mjs';
import { appendRunsLine, claudeConfigOf, profileOf } from './verdict-recording.mjs';
import { dropOwnerNote } from './run-owner-note.mjs';
import { quotaCustodyRefusal } from './run-stops.mjs';
import { runRoute, taskScript } from './task-branch.mjs';
import { messagePointer, recordedFullMessage, releaseFileRoute, restoreMessageFile } from './run-preflight.mjs';
import { continuedEnv } from './run-resume.mjs';
import { LINE_MS } from './run-wait.mjs';
import { STATUS_READ_MS, archonBin, archonEnv, archonJson, ownerGone, runEnv } from './archon.mjs';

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
  // read from the release copy its provenance names even when a newer release is active. A copy that is missing and not
  // in the integration branch's history, or that is altered, is refused with the route that restores it.
  const found = runReleaseCopy(project, provenance.release, console.error);
  if (found.missing || found.mismatch) {
    throw new Error(`run ${runId} started on release ${provenance.release ?? 'none'}, but that copy is ${found.missing ? 'missing' : 'changed'}${restoreDetail(found)}; restore the payload from a commit (hb guide updating#restoring-a-missing-rollback-payload) or start over with a fresh run; nothing recorded`);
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
  // No hb program watches the process that goes on with the run, so the run has no note from here on.
  dropOwnerNote(runId);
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
