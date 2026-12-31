// The checks before a run starts, and the message, task context and run input it starts with.
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMessage, shownHolder } from '../components/backlog/lib/format.mjs';
import { originRoute } from '../components/backlog/lib/remotes.mjs';
import { laterBuildText } from '../components/backlog/lib/state.mjs';
import { requiredWorkflowPlugins, workflowPluginsProblem } from './workflow-plugins.mjs';
import { resolveRunProfile } from './provider-profiles.mjs';
import { missingFromTree, missingText, releasePath } from './project.mjs';
import { referenceLines } from './deliverables.mjs';
import { leadsText, protectedTarget } from './integrate.mjs';
import { pinnedRtk } from './tools.mjs';
import { stepPath } from './node-env.mjs';
import { git } from './util.mjs';
import { STATE_DIRS, statePath, stateRel, currentWorkflow, workflowFile, workflowLayout } from './names.mjs';
import { deferredLaunch } from './task-launch.mjs';
import { stillWorking } from './progress.mjs';
import { activeDrift } from './host.mjs';
import { committedState } from './committed-state.mjs';
import { setupStep } from './setup-saved.mjs';
import { groomUnwanted } from './groom-wanted.mjs';
import { CLAIMED_LINE } from './verdict-recording.mjs';
import { ancestor, checkTaskBranch, checkTaskBranchForRun, fetchBranch, onRoute, refused, runRoute, taskScript } from './task-branch.mjs';
import { activeRelease } from './archon.mjs';
import { ADJUDICATE, CONFLICT, RECHECK } from './run-proposal.mjs';
import { crossRunResume, resumeDecision } from './run-resume.mjs';
import { groomRunTarget, unsavedSetup } from './run-prepare.mjs';
import { cardEffort, profileSteps, workflowSteps } from './run-effort.mjs';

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
export const taskContentDigest = (show) => createHash('sha256').update(JSON.stringify(taskContent(show))).digest('hex');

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
export function releaseFileRoute(project, releaseId, workflow) {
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
export function verifyLaunchSource(project, ref) {
  const shown = committedState(project, ref, 'active.json');
  let saved;
  try { if (shown.ok) saved = JSON.parse(shown.stdout); } catch { /* refuse below */ }
  if (!saved?.release || activeDrift(project, saved))
    throw deferredLaunch(`${ref} lacks the active release; commit the activation and make it available on the source branch, then retry`);
}

export function refuseUnsaved(project, ref) {
  const missing = missingFromTree(project, ref);
  if (missing.length) throw refused(`${ref} lacks ${missing.length} file(s) the active release needs, so the run cut from it would fail: ${missingText(missing)}. Commit them${ref === 'HEAD' ? '' : ' to the branch and push it'}, then run again.`, 'release-files-unsaved');
}

// Every check a new run needs before any Archon process starts. Returns the run message, the base branch, the task's
// integration branch for a task run, which the run's gate checks against, and warnings to print before the run starts.
// Every hornbook-task run with a task refreshes its integration branch; a worktree run also checks the task branch.
export function requireRunActor(kind, task, actor) {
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
    if (stageRoute && !(status.stage === 'VERIFY' && (status.open?.owed ?? []).length)) throw new Error(stageRoute);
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
    // The build that a repaired merge still failing a check waits for is told what fails (DH-3149).
    const merge = status.repairOwed;
    const mergeNote = merge ? `The repaired merge ${merge.head} on the task branch ${merge.build ? 'failed' : 'still fails'} ${merge.check ? `the check ${merge.check}` : `a check whose name hb could not read (hornbook-conflict run ${merge.run})`}.${merge.build ? ` B${laterBuildText({ ...merge.build, retry: false }).slice(1)}.` : ''} Fix the cause in this run.${merge.tests?.length ? `\nIts failing test files:\n${merge.tests.join('\n')}` : ''}` : '';
    const rejectionNotes = status.rejection ? rejectionNote(status.rejection) : '';
    const limitNote = status.fastLane?.selected && status.fastLane.limits ? fastLaneLimitNote(status.fastLane.limits) : '';
    message = runMessage({ id: show.id, version: show.version, title: show.meta.title, meta: show.meta, sections: show.sections }, { batchBaseline: status.batchBaseline, integration, notes: undefined, startedOn: status.startedOn, ...(route.key && { base: route.ref(integration) }) });
    const runHead = noWorktree ? 'HEAD' : route.ref(`hb/task/${task}`);
    const merges = status.batchBaseline && git(project, 'rev-list', '--merges', runHead, '--not', status.batchBaseline, route.ref(integration));
    message += `\nPrior task-branch merges (review walk): ${!merges || !merges.ok ? 'unavailable; comparison could not be read' : merges.stdout.trim() || 'none'}`;
    message += `\n\n${taskContext(project, show)}`;
    // Each protected reference follows the task context line, for the provenance gate to verify and copy (DH-1636).
    for (const line of referenceLines(project, task)) message += `\n${line}`;
    message += `\n${runInputLine([originalMessage, repairNotes, mergeNote, rejectionNotes, limitNote].filter(Boolean))}`;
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

export function briefPointer(error) {
  if (!error.oneLine && !String(error.message).endsWith(`\n${BRIEF_POINTER}`)) error.message = `${error.message}\n${BRIEF_POINTER}`;
  return error;
}
