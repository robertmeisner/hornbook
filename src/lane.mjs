// hb lane: several reviewed tasks integrated as one batch. `prep` builds a chain of merge commits, one per task in the
// order given, on a temporary worktree on top of the integration branch of the workflow route's remote (origin, or the
// private remote a project names in workflowRemote, DH-1075); `check` runs the active release's checks
// once, on the head of the chain; `land` pushes that head and records one verify receipt per task and nothing else: a
// recheck is recorded by its reviewer, never by the lane. Each task keeps its
// own compared range (the lane before its merge .. its merge commit), so the ledger's range check and the independent
// recheck of a changed patch work per task as they do for hornbook-integrate. The lane never accepts a task.
// A task whose reviewed head origin's branch already held when the lane started (a merge made by hand) joins as a
// contained task (DH-2199): no merge of its own, its range is the first-parent commit that brought the head in, and it
// is verified on the head the lane checks and lands.
// The state file is an index only: every value that carries authority is read again from git, origin or the ledger.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lockFingerprint } from './resolve.mjs';
import { actorOf } from './run-proposal.mjs';
import { routeId, runRoute, taskScript } from './task-branch.mjs';
import { admittedEnv, atLoad, landingExecution, checksOf, journals, runGitEnv, setupOf, validSetup, keepOutput, leadsText, keptHostSetup, keptHostCheck, keptPass, lockDir, checkMergeSuffix, hiddenFailureSaid, hostCheckRecord, mergeSuffix, openIntegration, permission, push, singleTestOf, sourceChecks, targetLock, targetTip, withLock } from './integrate.mjs';
import { sweepLaneCheckTemps } from './clean.mjs';
import { freshChecks, quickCoverage, reportProof, tierDigest } from './lane-report-proof.mjs';
import { landingOrder, renumberMerge, sequencesAt } from './lane-numbers.mjs';
import { reusedSelection, selectChecks, selectionLine, selectionLines, selectionOf } from './lane-selection.mjs';
import { landingPrivacy } from './landing-privacy.mjs';
import { landedTasks } from './metrics-landings.mjs';
import { earlyTasks, landingOver, yesCommand, yesMissing } from './pump-gather.mjs';
import { activeDrift } from './host.mjs';
import { ownSetup } from './lfs-setup.mjs';
import { readActive, releasePath } from './project.mjs';
import { checkCommands, checkProgress, checkTitle, phaseTimes } from './lane-progress.mjs';
import { liveOwner, processStart } from './retrospect.mjs';
import { exists, git, markTempOwner, readJson, run, runAsync, sha256, writeJsonAtomic } from './util.mjs';
import { fetchLedger, ledgerMoves, raceWait, UNRELATED_ATTEMPTS } from '../components/backlog/lib/ledger.mjs';
import { acquireHeavyCheckSync, ADMITTED_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { stoodStill, stoodStillSeen } from '../components/backlog/lib/quiet-picture.mjs';
import { NO_CHECK_FINISHED } from '../components/backlog/lib/no-checks.mjs';
import { ordinaryPumpLane, takenBackWays } from '../components/backlog/lib/pump-landing.mjs';
import { ownTestsTogether, ownVerdict } from './own-tests.mjs';
import { failureReason, shortReason } from './failure-reason.mjs';
import { brokenLines, brokenOf, loadSensitiveLine, loadSensitiveOf, MAX_ALONE, repeatFailure, rerunAlone, resultsList, soloLine, soloRun } from './rerun-alone.mjs';
import { hostCheckEnv, hostCheckOmissions } from './host-check-env.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { composedLines, wordMergeFile } from './wordmerge.mjs';
import { dropBacklog } from './task-reads.mjs';
import { toolWaitLine, toolWaits } from './tools.mjs';
import { lockName, sharedWorkflowFile, statePath } from './names.mjs';
import { upgradeBuilding } from './upgrade-mark.mjs';
import { coverageEnv, coverageGiveBack, coveragePublish } from './test-coverage.mjs';

const ACTOR = /^[a-z]+:\S+$/;

const home = (project) => statePath(project, 'integration/lane');
const stateFile = (project) => path.join(home(project), 'current.json');
// Everything one lane leaves: merge messages, recheck material, the receipts it recorded and its final state.
const folder = (project, lane) => path.join(home(project), lane.id);
const now = () => new Date().toISOString();
const short = (sha) => String(sha ?? 'none').slice(0, 12);
const SETUP_DOC = 'hb guide checks#check-setup';
// DH-2376: the bisect's extra runs of a failing file at the lane's base before it names a merge.
const BASE_RERUNS = 2;
// DH-2416: the extra runs at a named merge none of whose files is linked to the failure, before it is called possibly flaky.
const MERGE_RERUNS = 2;
// DH-2802: where a file both passed and failed alone, and how often; shared by the lane's lines and the pump's request.
export const unsteadyLine = ({ file, base, unsteady: { commit, passed, runs } }) => `${file} is unsteady: run alone at ${commit === base ? "the lane's base" : 'the lane head'} ${short(commit)}, it passed in ${passed} of ${runs} runs`;
// DH-2852: a check, or the check setup, that was ended at its time limit, and what helps; shared by the lane's lines and the pump's request.
// DH-2909: one ended because it printed nothing names its silent time and its picture instead.
// DH-2932: the landing's page gives the same advice.
export const QUIET_ADVICE = 'If it was still working without printing, set a larger checkQuietSeconds in hornbook.json, then run hb build --bump patch and hb apply; otherwise find what it waited for';
export const timeLimitLine = ({ name, seconds, output, quiet }) => quiet
  ? `the check ${name} ${stoodStill(quiet)} and was ended (output ${output}). ${quiet.picture ? `The picture ${quiet.picture} shows what it was waiting for. ` : ''}${QUIET_ADVICE}`
  : `the check ${name} was ended at its time limit of ${seconds} s (output ${output}). If that output shows it was still going on, set a larger checkLimitSeconds in hornbook.json, then run hb build --bump patch and hb apply; otherwise the same check may pass when the computer is less busy`;
// DH-3142: a file that failed alone in a check that searched no guilty task fails again in the next check; shared by the
// lane's next steps and the pump's request. DH-3148: beside the advice to split (`split`), leaving out the task that broke it helps too.
export const failsAlone = (r, split = false) => {
  const files = brokenOf(r)?.files.map((x) => x.file) ?? [];
  return files.length ? `. ${files.join(', ')} ${files.length === 1 ? 'fails' : 'fail'} alone too, so ${split ? 'the same tasks fail again until that is repaired or the task that broke it is left out' : 'another check fails until that is repaired'}` : '';
};
// Its closing line and next step. Only an unpushed lane of several tasks can be split.
const timeLimitNext = (lane, r) => `${timeLimitLine(r.timedOut)}${failsAlone(r)}; next: hb lane check${!r.onOrigin && lane.steps.length > 1 ? '. Only to find a task that makes the check hang: hb lane split <task>... leaves the named tasks out' : ''}`;
const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const head = (lane) => lane.steps.at(-1)?.merge ?? lane.base;
// The contained tasks (DH-2199); a lane from before them has none.
const containedOf = (lane) => lane.contained ?? [];
const holdsTask = (lane) => lane.steps.length > 0 || containedOf(lane).length > 0;
const singletonFailureAdvice = (task) => 'A one-task lane cannot be split; fix the cause and run hb lane check again, or remove the lane with hb lane drop and rebuild it with hb lane prep ' + task;
// The refusal of laneLand when origin's branch moved after the lane started; hb pump --land recognizes it by this alone.
export const MOVED_ORIGIN = /'s \S+ is at [0-9a-f]{12}, the lane starts at [0-9a-f]{12}; nothing is pushed or recorded/;
const REFRESH_ADVICE = "When no commit it gained changes a file of the lane's tasks, rebuild the lane on it with hb lane refresh, then hb lane check; otherwise remove the lane with hb lane drop and build it again";
const save = (project, lane) => writeJsonAtomic(stateFile(project), lane);
// A lane prepared with --bootstrap-merge-suffix holds its one task only, so no rebuild ever has to carry the value.
const BOOTSTRAPPED = (lane) => `lane ${lane.id} carries the bootstrap merge suffix ${JSON.stringify(lane.mergeSuffix.value)}`;
const suffixLine = (m) => `merge subject suffix: ${!m ? 'not saved (a lane from an older release reads it at its start commit)' : m.value ? `${JSON.stringify(m.value)} from ${m.source === 'bootstrap' ? 'hb lane prep --bootstrap-merge-suffix' : 'integration.mergeMessageSuffix at the lane start'}` : 'none (the lane start configures none)'}`;
// One lane command at a time in a project.
const locked = (project, fn) => withLock(path.join(lockDir(project), 'lane.lock'), fn);

// How a git call that printed nothing ended.
const exitOf = (r) => (r.signal ? `ended by ${r.signal}` : `exit ${r.status}`);
const out = (cwd, ...args) => outIn({}, cwd, ...args);
// `extra` is added to the environment of this git call (DH-1137: GIT_LFS_SKIP_SMUDGE for a worktree add).
const outIn = (extra, cwd, ...args) => {
  const r = run('git', args, { cwd, allowFail: true, env: { ...process.env, ...extra } });
  if (!r.ok) throw new Error(`git ${args.slice(0, 2).join(' ')} failed: ${r.stderr.trim() || exitOf(r)}`);
  return r.stdout.trim();
};
// A backlog read that is never answered from an earlier fetch.
const fresh = (project, args) => taskScript(project, args, { env: { ...process.env, HB_FETCH_WINDOW: '0' } });
// A backlog read of the last fetch: the reads of one land attempt after its first, fresh one (DH-1770).
const fetched = (project, args) => taskScript(project, [...args, '--no-fetch']);
// The branch a task integrates into now: a stored retired legacy branch reads as the project's integration branch (DH-1302).
const integrationOf = (show) => show.liveIntegration ?? show.meta.integration;
const isAncestor = (project, a, b) => git(project, 'merge-base', '--is-ancestor', a, b).status === 0;
// The route a lane lands on is pinned when it is prepared; every later command resolves it again and refuses a change. A
// lane from before DH-1075 names none and stays on origin.
function routeOf(project, lane) {
  const route = runRoute(project);
  if (lane && routeId(route) !== (lane.route ?? 'origin')) throw new Error(`the workflow route changed since lane ${lane.id} was prepared (now ${route.key ? `${route.alias} at another repository` : 'origin'}); nothing is changed. Restore the route the lane was prepared on to land, check or drop it`);
  return route;
}
const remoteOf = (lane) => lane.remote ?? 'origin';
const on = (lane) => `${remoteOf(lane)}'s ${lane.integration}`;
const originTip = (project, lane) => targetTip(project, lane.integration, routeOf(project, lane));

// What a command noted before it refused follows its refusal: hb pump shows only the first line, the one after `hb: `.
function keepLines(lines, fn) {
  try { return fn(); } catch (e) {
    if (lines.length && e instanceof Error) e.message = `${e.message}\nbefore that:\n${lines.join('\n')}`;
    throw e;
  }
}

// How many of the lane's steps origin's branch holds now. The steps form a chain, so these are a prefix of the lane.
// What origin holds, not an earlier push, decides what the lane owes and whether it may be dropped, split or extended.
const heldOf = (project, lane, tip) => lane.steps.filter((s) => isAncestor(project, s.merge, tip)).length;
// An unreadable origin refuses.
function onOrigin(project, lane, lines) {
  const tip = originTip(project, lane);
  if (!tip) throw new Error(`${on(lane)} cannot be read, so it is not known which lane commits were pushed; nothing is changed`);
  const k = heldOf(project, lane, tip);
  note(project, lane, tip, k, lines);
  return { tip, k };
}
// When origin does not hold the whole lane: a saved push record is cleared, so a later push is checked as a first
// landing and never reuses the pass of the old one, and the steps origin does not hold are no longer owed.
function note(project, lane, tip, k, lines) {
  if (k === lane.steps.length) return;
  if (lane.pushed || lane.pushProof) {
    lines.push(`${on(lane)} at ${short(tip)} does not hold the lane head ${short(head(lane))}; the lane's saved push record is cleared`);
    Object.assign(lane, { pushed: null, pushProof: null });
    save(project, lane);
  }
  const rest = lane.steps.slice(k).map((s) => s.task);
  if (k) lines.push(`${on(lane)} holds the lane only up to the merge of ${lane.steps[k - 1].task} (${short(lane.steps[k - 1].merge)}); ${rest.join(' ')} ${rest.length === 1 ? 'is' : 'are'} not on it and no longer owed by this lane`);
}

function load(project) {
  const lane = readJson(stateFile(project), null);
  if (!lane) throw new Error('this project has no lane; start one with: hb lane prep <task>...');
  return lane;
}

// The same identity for the saved lane and for the prep and status answers.
export function laneIdentity(lane) {
  const part = (steps) => (steps ?? []).map((s) => [s.task, s.reviewedHead, s.merge]);
  return createHash('sha256').update(JSON.stringify([lane.id ?? lane.lane, part(lane.steps), part(lane.contained)])).digest('hex');
}

// Read under the lane lock. A status read before acquiring it cannot prevent
// a person from adding another merge between a refusal and a retry.
function forAction(project) {
  const lane = load(project), expected = process.env.HB_PUMP_EXPECT_LANE;
  if (expected && (!ordinaryPumpLane(lane) || expected !== laneIdentity(lane) || receiptWritten(project, lane))) {
    throw new Error('the lane changed since the pump read it, so it stays for its coordinator');
  }
  return lane;
}

// A stale worktree registration pointing at a lost commit can break even the ledger fetch.
function requireLaneHead(project, lane) {
  if (!exists(lane.worktree) && git(project, 'cat-file', '-e', `${head(lane)}^{commit}`).status !== 0) {
    throw new Error(`the lane commit ${short(head(lane))} is gone; remove the lane with hb lane drop and build it again`);
  }
}

// The lane worktree holds exactly the lane: its head is the last merge and nothing is uncommitted.
function sound(lane, project, lines) {
  if (project && !exists(lane.worktree)) {
    // A restart can empty the temporary folder while Git still has the worktree registered.
    outIn(runGitEnv(project, readActive(project).release), project, 'worktree', 'add', '-q', '-f', '--detach', lane.worktree, head(lane));
    lines.push(`recreated the lane worktree ${lane.worktree} at ${short(head(lane))}`);
  }
  if (!exists(lane.worktree)) throw new Error(`the lane worktree ${lane.worktree} is gone; remove the lane with hb lane drop and build it again`);
  const at = out(lane.worktree, 'rev-parse', 'HEAD');
  if (at !== head(lane)) throw new Error(`the lane worktree is at ${short(at)}, not the lane head ${short(head(lane))}; remove the lane with hb lane drop and build it again`);
  if (out(lane.worktree, 'status', '--porcelain')) throw new Error(`the lane worktree ${lane.worktree} is not clean`);
}

// The lane never records a recheck: the reviewer does, through the routes every recheck takes.
const recheckRoute = (s) => `hb task record ${s.task} recheck --file <recheck.json> --as <reviewer>, with {"subject":"code","head":"${s.merge}","findings":[]} in the file (each finding: {"id","severity","text"}), or hb run hornbook-recheck --task ${s.task} --subject code --head ${s.merge} --as <reviewer>`;
const materialOf = (project, lane, task) => path.join(folder(project, lane), `recheck-${task}.txt`);

// The material an independent reviewer needs to recheck a merge whose patch differs from the reviewed one. Read only.
function recheckMaterial(project, lane, step, title) {
  const { task, base, merge, reviewedHead: rh } = step;
  const g = (...a) => git(project, ...a).stdout.trimEnd();
  const cut = (text, width, rows) => text.split('\n').slice(0, rows).map((l) => l.slice(0, width)).join('\n');
  const mb = g('merge-base', base, rh);
  const names = (range) => g('diff', '--name-only', range).split('\n').filter(Boolean);
  const laneSide = new Set(names(`${mb}..${base}`));
  const shared = names(`${mb}..${rh}`).filter((f) => laneSide.has(f));
  const changed = (range) => g('diff', range).split('\n').filter((l) => /^[+-][^+-]/.test(l));
  const before = changed(`${mb}..${rh}`), after = changed(`${base}..${merge}`);
  const only = (a, b) => { const rest = [...b]; return a.filter((l) => { const i = rest.indexOf(l); if (i < 0) return true; rest.splice(i, 1); return false; }); };
  const differing = [...only(before, after).map((l) => `< ${l}`), ...only(after, before).map((l) => `> ${l}`)];
  return `${[
    `Task ${task}${title ? `: ${title}` : ''}. Reviewed head: ${rh}. Lane head it was merged into: ${base}. Merge commit, the head to recheck: ${merge}.`,
    `How it was merged: ${step.how}.`,
    `A reviewer who is not the implementer records the result under their own name: ${recheckRoute(step)}`,
    '', '== 1. Conflict resolutions in the merge commit (git show --remerge-diff); empty means the merge had no conflict',
    cut(g('show', '--remerge-diff', '--format=', merge), 900, 120),
    '', "== 2. The task's own patch before the merge, file list", g('diff', '--stat', `${mb}..${rh}`),
    '', "== 3. The task's own patch after the merge, file list (from the lane head to the merge commit)", g('diff', '--stat', `${base}..${merge}`),
    '', `== 4. Added and removed lines of the two patches compared: ${differing.length} differing line(s) (< reviewed patch only, > merged patch only)`,
    cut(differing.join('\n'), 700, 40),
    '', '== 5. Files both sides changed since the merge base (where git combined two changes in one file)', shared.join('\n'),
    '', '== 6. Hunks of the patch after the merge in those files, with the lines around each change',
    ...shared.map((f) => cut(g('diff', '-U4', `${base}..${merge}`, '--', f), 260, 150)),
    '', '== 7. What the lane side changed in those same files since the merge base (to judge whether the two changes interact)',
    ...shared.map((f) => `--- ${f}\n${cut(g('diff', '-U1', `${mb}..${base}`, '--', f).split('\n').filter((l) => /^@@|^[+-][^+-]/.test(l)).join('\n'), 200, 40)}`),
    '', '== 8. Every line the merge itself composed (present on neither side), compared word by word with the nearest line of each side',
    ...(step.files.length ? step.files.map((f) => composedLines(project, merge, f)) : ['(no file was merged word by word)']),
    '', "== 9. Checks: the release's checks run once on the head of the batch that contains this commit; their result is in the verify receipt",
  ].join('\n')}\n`;
}

// The commit a step merged, its merge's second parent: the task branch head, which is the reviewed head or a refresh
// merge of the integration branch that keeps the reviewed patch (DH-1103, DH-1861). A step saved before DH-1861 names none.
const sideOf = (s) => s.branchHead ?? s.reviewedHead;

// Adds the merge commit at the lane head as the task's step and asks the ledger whether its range may be integrated.
function addStep(project, lane, { task, base, reviewedHead, branchHead, how, files }, lines, kept = false) {
  const merge = out(lane.worktree, 'rev-parse', 'HEAD');
  if (out(lane.worktree, 'rev-list', '--parents', '-n', '1', merge) !== `${merge} ${base} ${branchHead}`) {
    throw new Error(`${task}: the lane head ${short(merge)} is not a merge of the lane at ${short(base)} and the task branch head ${short(branchHead)}; remove the lane with hb lane drop and build it again`);
  }
  const range = fresh(project, ['integration-check', task, '--base', base, '--head', merge, '--json']);
  // The reviewed code of another open task would land unnoticed inside this one, so the merge is taken back (DH-2836).
  if (range.carried?.length) {
    outIn(runGitEnv(project, readActive(project).release), lane.worktree, 'reset', '-q', '--hard', base);
    save(project, lane);
    lines.push(`${task}: left out: ${range.carried.map((c) => c.reason).join('; ')}`);
    return { task, carries: range.carried };
  }
  const step = { task, base, merge, reviewedHead, branchHead, samePatch: range.samePatch === true, how, files };
  lane.steps.push(step);
  lane.result = null;
  save(project, lane);
  lines.push(`${task}: ${how}; merge ${short(merge)}${kept ? ' kept from the earlier lane' : ''}; the patch ${step.samePatch ? 'is the reviewed one' : 'differs from the reviewed one'}`,
    `  subject: ${out(lane.worktree, 'log', '-1', '--format=%s', merge)}`);
  if (range.ok) return;
  lines.push(`  ${task} cannot land yet: ${range.problems.join('; ')}`);
  if (step.samePatch) return;
  const material = materialOf(project, lane, task);
  fs.writeFileSync(material, recheckMaterial(project, lane, step, fresh(project, ['show', task, '--json']).meta.title));
  lines.push(`  it needs an independent recheck of the merge commit ${merge}; the checks can run meanwhile. Material: ${material}`,
    `  the reviewer records it: ${recheckRoute(step)}`);
}

// A conflict the lane cannot merge goes back to the task's builder, not to a coordinator's hand: this file holds both
// sides of each conflicted file since the merge base, the lane commits (so the tasks) behind the other side, and the
// hornbook-conflict run that merges the integration branch into the task branch (DH-1360), then the recheck.
// `empty`: no task joined the lane, so nothing lands and the conflict is with the integration branch itself (DH-1619).
// `withIntegration`: the conflicted files are the same at the lane's start as at `base`, so the conflict is with the
// integration branch itself and its repair need not wait for the landing (DH-1849).
function handOff(project, lane, { task, base, reviewedHead: rh, files, empty = false, withIntegration = false }) {
  const g = (...a) => git(project, ...a).stdout.trimEnd();
  const mb = g('merge-base', base, rh);
  const branch = `hb/task/${task}`, r = remoteOf(lane);
  const file = path.join(folder(project, lane), `conflict-${task}.md`);
  const who = empty
    ? `Who acts: nothing lands, since no task joined this lane: the conflict is with ${on(lane)} itself, at ${base}. Drop the empty lane with hb lane drop; this file stays in the lane's record at ${file}. Then the claimant of ${task}, under its own --as, starts this run against the unchanged ${lane.integration}; hb pump --land drops the lane and starts it itself.`
    : withIntegration
      ? `Who acts: the claimant of ${task}, under its own --as: the repair can start now, without waiting for this lane to land, since the conflicted files are the same at ${short(lane.base)}, where the lane started, as at ${short(base)}: the conflict is with ${on(lane)} itself; hb pump starts this run itself.`
      : `Who acts: the claimant of ${task}, under its own --as, once ${on(lane)} holds the lane commits listed under each file (hb lane status shows no lane once it has landed); hb pump starts this run itself once the lane has landed.`;
  fs.writeFileSync(file, `${[
    `# ${task}: integration conflict in ${files.join(', ')}`, '',
    `The lane for ${lane.integration} could not merge the reviewed head ${rh} of ${task} onto the lane at ${base} (merge base ${mb}): these files conflict, and the lane could not settle every conflict by merging words or imports. The lane left ${task} out and went on with the other tasks; nothing of ${task} was pushed or recorded.`, '',
    `${who} The run merges ${r}/${lane.integration} into ${branch} in a worktree of its own, an agent resolves only the conflicted files, and hb run publishes the merge:`, '',
    `hb run hornbook-conflict --task ${task} --as <actor>`, '',
    `A run that fails commits nothing; its conflict-handoff.json says why, and the conflict goes back to the coordinator.`, '',
    `Then a reviewer who is not the implementer rechecks the new head, covering the resolution (git show --remerge-diff <merge>): hb run hornbook-recheck --task ${task} --subject code --as <reviewer>. ${task} then joins the next lane. A resolution that would change what a task listed below does stops there and goes back to the coordinator.`,
    ...files.flatMap((f) => [
      '', `## ${f}`, '', `Lane commits that changed it (${short(mb)}..${short(base)}):`, g('log', '--first-parent', '--format=%h %s', `${mb}..${base}`, '--', f) || '(none)',
      '', `The lane side, ${short(mb)}..${short(base)}:`, '```diff', g('diff', `${mb}..${base}`, '--', f), '```',
      '', `The side of ${task}, ${short(mb)}..${short(rh)}:`, '```diff', g('diff', `${mb}..${rh}`, '--', f), '```',
    ]),
  ].join('\n')}\n`);
  return file;
}

// The lane worktree was clean before a merge (sound, and every step commits), so an untracked entry after the merge was
// aborted is one the abort left (a directory/file or rename conflict, path~HEAD): it is removed, a directory with what
// it holds. Any other entry stops the lane, naming it.
export function clearAbortedMerge(lane, task) {
  const wt = lane.worktree;
  // Files are removed only at the root of this lane's own worktree.
  if (path.basename(wt) !== `hb-${lane.id}` || path.resolve(out(wt, 'rev-parse', '--show-toplevel')) !== fs.realpathSync(wt)) throw new Error(`${wt} is not the root of the worktree of lane ${lane.id}; nothing is removed`);
  const entries = () => git(wt, 'status', '--porcelain', '-z').stdout.split('\0').filter(Boolean);
  const stop = (what) => new Error(`${task}: after its conflicting merge was aborted, the lane worktree ${wt} ${what}; remove the lane with hb lane drop and build it again`);
  const rest = entries();
  if (rest.some((e) => !e.startsWith('?? '))) throw stop(`still differs: ${rest.join('; ')}`);
  for (const e of rest) fs.rmSync(path.join(wt, e.slice(3)), { recursive: true, force: true });
  if (entries().length) throw stop(`keeps what the abort left: ${rest.map((e) => e.slice(3)).join(' ')}`);
  return rest.map((e) => e.slice(3));
}

const leftOut = (task, left) => `${task}: left out: ${left.join(', ')} conflict${left.length === 1 ? 's' : ''} with the lane`;
// Why a fast-lane task cannot join, naming the command that attests its diff where one would (DH-1717).
const fastLaneWhy = (f) => (f.next ? `${f.reason}; inspect the diff and attest it with ${f.next}` : f.reason);

// Only the two entry maps merge below the top level. A version and its hashes must travel together.
function mergeLock(wt, file) {
  const stages = [];
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  for (const stage of [1, 2, 3]) {
    const blob = git(wt, 'show', `:${stage}:${file}`);
    if (!blob.ok) return { left: 1, note: `missing or unreadable stage ${stage}` };
    let lock;
    try { lock = JSON.parse(blob.stdout); }
    catch { return { left: 1, note: `stage ${stage} is not JSON` }; }
    if (!record(lock) || !record(lock.components) || (lock.bases !== undefined && !record(lock.bases))
      || !Object.values(lock.components).every(record) || !Object.values(lock.bases ?? {}).every(record)) {
      return { left: 1, note: `invalid lock in stage ${stage}` };
    }
    stages.push(lock);
  }

  const [original, landing, task] = stages;
  const keepBases = original.bases ? landing.bases && task.bases : landing.bases || task.bases;
  let ours;
  for (const group of [null, 'components', 'bases']) {
    const maps = stages.map((lock) => new Map(Object.entries(group ? lock[group] ?? {} : lock)));
    const [base, current, incoming] = maps;
    for (const key of new Set([...base.keys(), ...incoming.keys()])) {
      if (!group && ['components', 'bases', 'fingerprint'].includes(key)) continue;
      const old = base.get(key), next = incoming.get(key);
      if (isDeepStrictEqual(old, next) || isDeepStrictEqual(current.get(key), next)) continue;
      if (!isDeepStrictEqual(current.get(key), old)) {
        return { left: 1, note: `both sides changed ${group ? group + '.' : ''}${key} differently` };
      }
      if (next === undefined) current.delete(key);
      else current.set(key, next);
    }
    if (!group) ours = Object.fromEntries(current);
    else if (current.size || group === 'components' || keepBases) {
      ours[group] = Object.fromEntries(current);
    } else delete ours.bases;
  }
  ours.fingerprint = lockFingerprint(ours.components, ours.bases);
  writeJsonAtomic(path.join(wt, file), ours);
  return { left: 0, note: 'merged by entry and recalculated the fingerprint' };
}

// What a failed git command printed, on one line, since hb pump shows only a refusal's first (DH-2693). A long text keeps
// its end, where git gives the reason.
function gitSaid({ stdout, stderr }) {
  const text = (stderr.trim() || stdout.trim()).replace(/\s+/g, ' ');
  return text.length > 600 ? `... ${text.slice(-600)}` : text;
}

// Merges one task onto the lane; a task whose merge conflicts is left out with a hand-off for its builder. `earlier` holds
// the steps of the lane this one replaces: a step with the same base and reviewed head is fast-forwarded to, not merged
// again, so the commit id and every recheck recorded for it stay (a new merge of the same parents would get a new id).
function addTask(project, lane, task, lines, earlier = []) {
  const skip = (why) => { lines.push(`${task}: left out: ${why}`); };
  if ([...lane.steps, ...containedOf(lane)].some((s) => s.task === task)) return lines.push(`${task}: already on the lane`);
  const show = fresh(project, ['show', task, '--json']);
  const d = show.derived, rh = d.reviewedHead, base = head(lane), wt = lane.worktree;
  // Every git call here that checks files out in the lane worktree runs with the release's run environment (DH-1527, DH-1551).
  const lfs = runGitEnv(project, readActive(project).release);
  const gitLfs = (...args) => run('git', args, { cwd: wt, allowFail: true, env: lfs });
  if (d.stage !== 'VERIFY') {
    skip(`it is at ${d.stage}, not VERIFY`);
    return { task, notVerify: true };
  }
  if (integrationOf(show) !== lane.integration) {
    skip(`it integrates into ${integrationOf(show) || 'no branch'}, not ${lane.integration}`);
    return { task, otherBranch: integrationOf(show) ?? null };
  }
  if (d.fastLane && !d.fastLane.eligible) return skip(fastLaneWhy(d.fastLane));
  if (!rh || (rh !== d.inputs?.taskBranch && d.inputs?.refreshMerges?.[0] !== d.inputs?.taskBranch)) return skip(`the reviewed head ${short(rh)} is not the task branch head ${short(d.inputs?.taskBranch)}`);
  // The branch head is merged: the reviewed head itself, or a refresh merge that already resolved the integration branch.
  const bh = d.inputs.taskBranch;
  const open = openIntegration(project, task);
  if (open) return skip(`it has an unfinished integration ${open.j.run ?? open.j.launch}; finish or close that first`);
  if (isAncestor(project, rh, lane.base)) return addContained(project, lane, { task, reviewedHead: rh, branchHead: bh }, lines, skip);
  if (isAncestor(project, rh, base)) {
    const by = lane.steps.find((s) => isAncestor(project, rh, s.merge));
    return skip(`the lane at ${short(base)} already contains its reviewed head ${short(rh)} through its merge of ${by.task} (${short(by.merge)})`);
  }
  // A pin its own change moves to a tool version this machine lacks would leave the lane head unreleasable (DH-1901).
  const release = readJson(path.join(releasePath(project, readActive(project).release), 'release.json'), null);
  const waits = toolWaits(project, { target: base, head: rh, release });
  if (waits.length) {
    skip(waits.map(toolWaitLine).join('; '));
    return { task, waiting: waits.map((w) => ({ task, ...w })) };
  }
  const old = earlier.find((s) => s.task === task);
  let forwarded = null;
  // The old worktree is gone, so its merge is unreachable but still stored until git collects it.
  if (old?.base === base && old.reviewedHead === rh && sideOf(old) === bh && git(project, 'cat-file', '-e', `${old.merge}^{commit}`).ok
    && out(project, 'rev-list', '--parents', '-n', '1', old.merge) === `${old.merge} ${base} ${bh}` && (forwarded = gitLfs('merge', '--ff-only', '-q', old.merge)).ok) {
    lane.conflicts = (lane.conflicts ?? []).filter((c) => c.task !== task);
    return addStep(project, lane, { task, base, reviewedHead: rh, branchHead: bh, how: old.how, files: old.files }, lines, true);
  }
  // A lane from before DH-1577 saved no suffix and reads it at its start commit.
  const suffix = lane.mergeSuffix ? { ok: true, suffix: lane.mergeSuffix.value } : mergeSuffix(project, lane.base);
  if (!suffix.ok) throw new Error(suffix.reason);
  const sequences = sequencesAt(project, show.ledger);
  // The subject is the one hornbook-integrate gives its merge commit.
  const message = path.join(folder(project, lane), `merge-${task}.txt`);
  fs.writeFileSync(message, `Integrate ${task} (${short(rh)})${suffix.suffix ? ` ${suffix.suffix}` : ''}\n\nIntegrated in a batch of several tasks, with one run of the checks on the head of the batch.\n`);
  let how = 'clean merge', files = [];
  const merged = gitLfs('merge', '--no-ff', '-q', '-F', message, bh);
  if (!merged.ok) {
    files = out(wt, '-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
    if (!files.length) {
      gitLfs('merge', '--abort');
      // A fast-forward that stopped on a file leaves others behind, so the merge after it names only those (DH-2682).
      const why = [forwarded, merged].map((r) => r && gitSaid(r)).filter(Boolean).join('; ') || exitOf(merged);
      throw new Error(`${task}: git could not merge ${short(bh)} and reports no conflicted file; the lane stays at ${short(base)}: ${why}`);
    }
    const left = [];
    const lock = lockName(project);
    for (const f of files) {
      const r = f === lock ? mergeLock(wt, f) : wordMergeFile(wt, f);
      lines.push(`${task}: ${f}: ${r.note ?? `${r.merged} block(s) merged word by word, ${r.left} left`}`);
      if (r.left) left.push(f);
    }
    if (left.length) {
      outIn(lfs, wt, 'merge', '--abort');
      clearAbortedMerge(lane, task);
      const withIntegration = git(project, 'diff', '--quiet', lane.base, base, '--', ...files).ok;
      const record = handOff(project, lane, { task, base, reviewedHead: rh, files, withIntegration });
      // `at` is the pump's retry key: one hornbook-conflict run per recorded conflict (DH-1361).
      lane.conflicts = [...(lane.conflicts ?? []).filter((c) => c.task !== task), { task, files, record, at: now(), ...(withIntegration && { withIntegration }), ...(lane.beforeYes && { reviewedHead: rh }) }];
      save(project, lane);
      lines.push(withIntegration
        ? `${leftOut(task, left)}, in files the lane has not changed since it started, so the conflict is with ${on(lane)} itself: hb run hornbook-conflict --task ${task} resolves it and can start now, without waiting for this lane to land (hb pump starts it), as ${record} says`
        : `${leftOut(task, left)}. After this lane lands, hb run hornbook-conflict --task ${task} resolves it (hb pump starts it), as ${record} says`);
      // prepare gives this line and the hand-off the empty-lane wording when no task joins the lane.
      return { task, base, reviewedHead: rh, files, left, record, line: lines.length - 1 };
    }
    out(wt, 'add', '--', ...files);
    out(wt, 'commit', '-q', '-F', message);
    const byWord = files.filter((f) => f !== lock);
    how = [
      files.includes(lock) && `merged ${lock} by entry`,
      byWord.length && `conflict merged word by word: ${byWord.join(' ')}`,
    ].filter(Boolean).join('; ');
  }
  // A new file's number that does not stand above the lane's gets the next one, in this merge commit (DH-2869).
  if (sequences.length) try {
    const numbers = renumberMerge(wt, lfs, sequences, base, path.join(folder(project, lane), 'numbers.index'));
    if (numbers) [how, files] = [`${how}; ${numbers.said}`, files.map(numbers.path)];
  } catch (e) {
    outIn(lfs, wt, 'reset', '-q', '--hard', base);
    return skip(`a new number could not be given: ${e.message.replace(/\s+/g, ' ')}`);
  }
  lane.conflicts = (lane.conflicts ?? []).filter((c) => c.task !== task);
  return addStep(project, lane, { task, base, reviewedHead: rh, branchHead: bh, how, files }, lines);
}

// A task whose reviewed head the lane's start commit already holds (DH-2199): its range is the oldest first-parent commit
// of the start that contains the head, from that commit's first parent, the range hornbook-integrate would have
// recorded for that merge. The ledger then asks a recheck where that commit's patch differs from the reviewed one.
function addContained(project, lane, { task, reviewedHead: rh, branchHead }, lines, skip) {
  const descendants = new Set(out(project, 'rev-list', '--ancestry-path', `${rh}..${lane.base}`).split('\n'));
  const oldest = out(project, 'rev-list', '--first-parent', lane.base, `^${rh}`).split('\n').filter((c) => descendants.has(c)).at(-1);
  const parentOf = (c) => out(project, 'rev-list', '--parents', '-n', '1', c).split(' ')[1];
  // No such commit, or one whose first parent is the head: the head itself is on the first-parent line (a fast-forward).
  const merge = !oldest || parentOf(oldest) === rh ? rh : oldest, base = parentOf(merge);
  if (!base) return skip(`its reviewed head ${short(rh)} is the root commit of ${on(lane)}`);
  const range = fresh(project, ['integration-check', task, '--base', base, '--head', merge, '--json']);
  const entry = { task, base, merge, reviewedHead: rh, branchHead, samePatch: range.samePatch === true, how: `already on ${lane.integration} through ${short(merge)}`, files: [] };
  lane.contained = [...containedOf(lane), entry];
  lane.result = null;
  save(project, lane);
  lines.push(`${task}: contained: ${on(lane)} at the lane start ${short(lane.base)} already holds its reviewed head ${short(rh)} through ${short(merge)} (${out(project, 'log', '-1', '--format=%s', merge)}); it is verified with this lane; the patch ${entry.samePatch ? 'is the reviewed one' : 'differs from the reviewed one'}`);
  if (range.ok) return;
  lines.push(`  ${task} cannot land yet: ${range.problems.join('; ')}`);
  if (entry.samePatch) return;
  const material = materialOf(project, lane, task);
  fs.writeFileSync(material, recheckMaterial(project, lane, entry, fresh(project, ['show', task, '--json']).meta.title));
  lines.push(`  it needs an independent recheck of the commit ${merge}; the checks can run meanwhile. Material: ${material}`,
    `  the reviewer records it: ${recheckRoute(entry)}`);
}

// The phrase hb pump --land reads as a wait for the coordinator's commit rather than a refusal to report (DH-1367).
export const ACTIVATION_NOT_COMMITTED = 'the activation is written but not committed';
// Builds or extends the lane. Nothing is pushed and nothing is written to the ledger. A lane prepared while the checkout
// holds an activation HEAD does not would fail its check (hostRelease), so prep waits for that commit.
// `byPump` marks a new lane as one hb pump prepared (hb lane prep --by-pump), so the pump may drop it after an
// interrupted check (DH-1973); a lane prepared without it has no mark. `beforeYes` marks an early landing (DH-2999): one that
// pump prepares while a coordinator's yes is missing. It is pushed only once each of its tasks has one, and makes room first.
export function lanePrep(project, tasks, { bootstrapSuffix = null, byPump = false, beforeYes = false } = {}) {
  makeRoom(readJson(stateFile(project), null), beforeYes); // before the lock, which a running check holds
  const upgrading = upgradeBuilding(project);
  if (upgrading) throw new Error(`an hb upgrade (process ${upgrading}) is running and will write an activation, treated as the same wait: ${ACTIVATION_NOT_COMMITTED}; run hb lane prep again once its activation is committed; nothing was prepared`);
  const drift = activeDrift(project);
  if (drift) throw new Error(`the checkout's active release (${drift.checkout}) differs from the one at HEAD (${drift.head}): ${ACTIVATION_NOT_COMMITTED}; commit and push it, then run hb lane prep again; nothing was prepared`);
  return locked(project, () => prepare(project, tasks, [], null, bootstrapSuffix, { ...(byPump && { preparedBy: 'pump' }), ...(beforeYes && { beforeYes }) }));
}
// Refuses a prep beside an early landing that is still open, and an early landing beside any open lane.
function makeRoom(lane, beforeYes) {
  if (!lane || !(beforeYes || waitsForYes(lane))) return;
  const what = `lane ${lane.id} (${[...lane.steps, ...containedOf(lane)].map((s) => s.task).join(' ') || 'no task'}) ${waitsForYes(lane) ? "is open: hb pump --land prepared it before its coordinator's yes" : 'is open'}`;
  if (attemptOf(lane) === 'live') throw new Error(`${what}, and its check runs since ${lane.checking.at}; nothing was prepared. Wait for the end of that check, then make room with hb lane drop and run hb lane prep again`);
  throw new Error(`${what}; nothing was prepared. Make room with hb lane drop, then run hb lane prep again`);
}
// An early landing (DH-2999) of which nothing is on origin yet.
const waitsForYes = (lane) => !!lane.beforeYes && !lane.pushed && !lane.partial && !lane.recorded;
// A lane no other task may join: it carries a bootstrap suffix, or it is an early landing.
const takesNoOther = (lane) => lane.mergeSuffix?.source === 'bootstrap' || waitsForYes(lane);
// The refusal of the commands that need a task on the lane.
const NO_TASK = 'the lane holds no task; hb lane drop removes it';
// The way on from a lane that only conflicts left without a task (DH-1619): nothing of it lands, so each is repaired against the unchanged branch.
const conflictRoute = (lane, as = '<actor>') => `nothing lands, as no task joined the lane: hb lane drop (it keeps each hand-off in the lane's record), then against the unchanged ${on(lane)}: ${lane.conflicts.map((c) => `hb run hornbook-conflict --task ${c.task} --as ${as} (hand-off ${c.record})`).join('; ')}`;
const leftByConflict = (lane) => !holdsTask(lane) && !!lane.conflicts?.length;
const noTask = (lane, as) => new Error(leftByConflict(lane) ? conflictRoute(lane, as) : NO_TASK);
// What an open lane without a task says.
const staysOpen = (lane) => leftByConflict(lane) ? `lane ${lane.id} stays open (hb lane status shows it), and ${conflictRoute(lane)}` : `no task joined lane ${lane.id}, and it stays open: hb lane status shows it. ${takesNoOther(lane) ? 'It takes no other task: remove it with hb lane drop' : 'If no other task is to join it with hb lane prep <task>, remove it with hb lane drop'}; ${on(lane)} is unchanged`;
// The marks of a lane that a rebuilt one keeps.
const marksOf = (lane) => ({ ...(lane.preparedBy && { preparedBy: lane.preparedBy }), ...(lane.beforeYes && { beforeYes: true }) });
// The tasks of one call in the order they join (DH-2869): by the numbers they add where the project lists its numbered
// folders, and as given everywhere else. A rebuilt lane keeps its order, so prepare asks this only for a call's own list.
function byNumber(project, lane, typed, lines) {
  const tasks = [...new Set(typed)], show = (task) => fetched(project, ['show', task, '--json']);
  if (tasks.length < 2) return typed;
  const first = fresh(project, ['show', tasks[0], '--json']), sequences = sequencesAt(project, first.ledger);
  if (!sequences.length) return typed;
  const heads = new Map([first, ...tasks.slice(1).map(show)].flatMap(({ id, derived: d }) => (d.stage === 'VERIFY' && d.inputs?.taskBranch ? [[id, d.inputs.taskBranch]] : [])));
  const order = landingOrder(project, sequences, head(lane), tasks, heads);
  if (order.some((task, i) => task !== tasks[i])) lines.push(`the tasks join in the order of the numbers they add: ${order.join(' ')}`);
  return order;
}

// `start`, from refresh, is the commit a new lane starts at in place of origin's tip read now. `bootstrap` is the merge
// subject suffix of a new one-task lane whose start commit configures none (DH-1577); every refusal comes before any write.
// `marks` are a new lane's: preparedBy (DH-1973) and beforeYes (DH-2999).
function prepare(project, tasks, earlier = [], start = null, bootstrap = null, marks = {}) {
  const lines = [];
  let lane = readJson(stateFile(project), null);
  const created = !lane;
  makeRoom(lane, marks.beforeYes);
  if (lane?.mergeSuffix?.source === 'bootstrap') throw new Error(`${BOOTSTRAPPED(lane)} and takes no other task; nothing is added. ${holdsTask(lane) ? 'Land it with hb lane check and hb lane land, or remove' : 'Remove'} it with hb lane drop`);
  if (lane && bootstrap !== null) throw new Error(`--bootstrap-merge-suffix starts a new lane only, and lane ${lane.id} exists; nothing is added. Land it, or remove it with hb lane drop`);
  if (!lane) {
    if (!tasks.length) throw new Error('usage: hb lane prep <task>...');
    if (bootstrap !== null) {
      if (tasks.length !== 1) throw new Error(`--bootstrap-merge-suffix applies to a lane of exactly one task, not ${tasks.length}; nothing was prepared`);
      const valid = checkMergeSuffix(bootstrap);
      if (!bootstrap || !valid.ok) throw new Error(`--bootstrap-merge-suffix is refused: ${bootstrap ? valid.reason.replace('integration.mergeMessageSuffix', 'the value') : 'the value is empty'}; nothing was prepared`);
    }
    const show = fresh(project, ['show', tasks[0], '--json']), integration = integrationOf(show);
    if (!integration) throw new Error(`${tasks[0]} has no integration branch`);
    sequencesAt(project, show.ledger); // a broken setting stops here, before the lane exists
    const route = routeOf(project);
    const base = start ?? targetTip(project, integration, route);
    if (!base) throw new Error(`${route.alias} has no readable ${integration}`);
    const configured = mergeSuffix(project, base);
    if (bootstrap !== null && (!configured.ok || configured.suffix)) throw new Error(`the manifest at ${short(base)} on ${route.alias}'s ${integration} ${configured.ok ? `sets integration.mergeMessageSuffix to ${JSON.stringify(configured.suffix)}, which the lane uses` : `has an integration.mergeMessageSuffix that is refused (${configured.reason})`}; --bootstrap-merge-suffix applies only where none is configured; nothing was prepared`);
    const id = `lane-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const worktree = path.join(os.tmpdir(), `hb-${id}`);
    outIn(runGitEnv(project, readActive(project).release), project, 'worktree', 'add', '-q', '--detach', worktree, base);
    // An invalid configured value is saved as no field, so addTask refuses it from the start commit as before DH-1577.
    const saved = !configured.ok ? null : configured.suffix ? { value: configured.suffix, source: 'target' } : bootstrap !== null ? { value: bootstrap, source: 'bootstrap' } : { value: '', source: 'none' };
    lane = { v: 1, id, integration, route: routeId(route), remote: route.alias, base, worktree, steps: [], conflicts: [], result: null, pushed: null, at: now(), ...(saved && { mergeSuffix: saved }), ...marks };
    fs.mkdirSync(folder(project, lane), { recursive: true });
    save(project, lane);
    lines.push(`lane ${id} starts at ${short(base)} for ${integration}; worktree ${worktree}`);
  }
  if (lane.recorded) throw new Error('the lane is landed and recorded; remove what it left with hb lane drop, then start a new lane');
  const read = lane.steps.length ? onOrigin(project, lane, lines) : { tip: lane.base, k: 0 };
  if (read.k) throw new Error(`${lines.join('\n')}${lines.length ? '\n' : ''}${on(lane)} holds lane commits; record their receipts with hb lane land --as <coordinator>, or give them up with hb lane drop --give-up <task> --as <coordinator>; nothing is added`);
  sound(lane);
  const before = lane.steps.length;
  let added;
  try {
    added = (earlier.length ? tasks : byNumber(project, lane, tasks, lines)).map((task) => addTask(project, lane, task, lines, earlier));
  } catch (e) {
    // On a line of its own, and the same for a lane left open earlier: hb pump says a refusal again when its text changes.
    if (!holdsTask(lane)) e.message += `\n${staysOpen(lane)}`;
    throw e;
  }
  const left = added.filter((c) => c?.record);
  const waiting = added.flatMap((c) => c?.waiting ?? []);
  const carrying = added.filter((c) => c?.carries).map((c) => ({ task: c.task, from: c.carries }));
  const otherBranch = added.filter((c) => c?.otherBranch !== undefined).map((c) => ({ task: c.task, integration: c.otherBranch }));
  // DH-1619: with no task on the lane nothing lands, so the conflicts this prep recorded take the empty-lane route.
  if (!holdsTask(lane)) for (const c of left) {
    handOff(project, lane, { ...c, empty: true });
    lines[c.line] = `${leftOut(c.task, c.left)}. Nothing lands: no task joined the lane, so the conflict is with ${on(lane)} itself. Run hb lane drop (it keeps ${c.record} in the lane's record), then hb run hornbook-conflict --task ${c.task} --as <actor> against the unchanged ${lane.integration} (hb pump --land does both), as ${c.record} says`;
  }
  const notVerify = [...new Set(added.filter((c) => c?.notVerify).map((c) => c.task))];
  const createdEmpty = created && !holdsTask(lane) && !left.length; // a conflict names its own route above
  const contained = containedOf(lane);
  const missing = tasks.filter((t) => ![...lane.steps, ...contained].some((s) => s.task === t));
  const conflicts = (lane.conflicts ?? []).filter((c) => tasks.includes(c.task));
  const merged = lane.steps.map((s) => s.task).join(' ');
  if (holdsTask(lane)) lines.push(forecast(project, lane, read.tip));
  lines.push(`lane head ${short(head(lane))}: ${merged || (contained.length ? 'no merge' : 'no task')}${contained.length ? `; contained ${contained.map((c) => c.task).join(' ')}` : ''}${holdsTask(lane) ? '; next: hb lane check' : ''}`);
  if (createdEmpty) lines.push(`${staysOpen(lane)}${notVerify.length ? `. For a task not at VERIFY: ${notVerify.map((t) => `hb task next-step ${t}`).join('; ')}` : ''}`);
  return { ok: !missing.length, lane: lane.id, integration: lane.integration, head: head(lane), added: lane.steps.slice(before).map((s) => s.task), missing, steps: lane.steps, contained, conflicts, waiting, carrying, otherBranch, ...(createdEmpty && { createdEmpty }), lines };
}

// The line saying which checks hb lane check will run on the lane head and why (DH-2615), decided at the integration tip prep
// read. A head that has passed keeps the decision of that check, as the check reuses the pass.
function forecast(project, lane, tip) {
  const candidate = head(lane), release = readActive(project).release;
  let tiers, passed = false;
  try { tiers = readJson(sharedWorkflowFile(releasePath(project, release), 'check-tiers.json'), {}); } catch { /* unreadable tiers have no short route */ }
  try { passed = reusable(project, lane, candidate, release, landingExecution(project, release), tip); } catch { /* hb lane check names what it cannot read */ }
  if (!passed) {
    lane.selection = selectChecks(project, lane, { candidate, release, tiers, tip, closed: closedLanes }).selection;
    save(project, lane);
  }
  return selectionLine(selectionOf(lane));
}

// shortcut: at most this many recheck runs at once, like LANE in src/pump.mjs; make it a setting when a project needs another.
const RECHECKS = 4;
const HB = path.join(builderRoot, 'bin/hb.mjs');
const hbReason = (r) => (r.stderr.trim().split('\n').filter((l) => l.startsWith('hb: ')).pop() ?? (r.stderr.trim().split('\n').pop() || `exited ${r.status}`)).replace(/^hb: /, '');
// One recheck, as a coordinator starts it by hand: hb run hornbook-recheck, then hb run --wait until the run pauses or ends.
// The run proposes the recheck; its reviewer confirms it, as for every recheck. A profile goes to hb run (DH-1700).
export async function startRecheck(project, { task, merge, actor, profile }, run = runAsync) {
  const hb = (...args) => run(process.execPath, [HB, ...args, '--project', project], { cwd: project, ...startEnv(process.env) });
  const r = await hb('run', 'hornbook-recheck', '--task', task, '--subject', 'code', '--head', merge, '--as', actor, ...(profile === undefined ? [] : ['--profile', profile]), '--json');
  let started = null;
  try { started = JSON.parse(r.stdout); } catch { /* the reason is in stderr */ }
  if (!r.ok || !started?.run) throw new Error(started?.message ?? hbReason(r));
  const w = await hb('run', '--wait', started.run, '--as', actor, '--json');
  let waited = null;
  try { waited = JSON.parse(w.stdout); } catch { /* the reason is in stderr */ }
  const verdict = waited?.verdict;
  if (!w.ok || (verdict && verdict !== 'passed')) throw new Error(`run ${started.run}: ${verdict && verdict !== 'passed' ? `ended ${verdict}` : hbReason(w)}`);
  return { run: started.run, digest: waited?.proposal?.digest ?? null };
}

// Starts the independent recheck of every lane merge the ledger still asks one for, at most RECHECKS at once, waits for
// them all and reports each. It takes no lane lock and writes no lane state: hb lane check holds that lock for the
// whole suite, and the rechecks run beside it. The lane records no recheck: each run's reviewer does.
export async function laneRecheck(project, { actor, profile, start = (s) => startRecheck(project, s) } = {}) {
  if (!ACTOR.test(actor ?? '') || actor === 'pool:agents') throw new Error('name who starts the rechecks with --as <host>:<name>');
  const lane = load(project);
  const lines = [], owed = [], skipped = [];
  for (const s of [...lane.steps, ...containedOf(lane)]) {
    const range = fresh(project, ['integration-check', s.task, '--base', s.base, '--head', s.merge, '--json']);
    if (!range.ok && range.problems.some((p) => p.includes('has no recheck'))) owed.push(s);
    else { skipped.push(s.task); lines.push(`${s.task}: no recheck started; the ledger asks none for its merge ${short(s.merge)}`); }
  }
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < owed.length) {
      const { task, merge } = owed[next++];
      try { results.push({ task, merge, result: 'done', ...(await start({ task, merge, actor, ...(profile !== undefined && { profile }) })) }); } catch (e) { results.push({ task, merge, result: 'failed', reason: e.message }); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(RECHECKS, owed.length) }, worker));
  results.sort((a, b) => owed.findIndex((s) => s.task === a.task) - owed.findIndex((s) => s.task === b.task));
  for (const r of results) lines.push(r.result === 'done' ? `${r.task}: the recheck of ${short(r.merge)} ran${r.run ? ` as ${r.run}; its reviewer confirms the proposal with hb run --check ${r.run} --as <reviewer>${r.digest ? ` --digest ${r.digest}` : ''}` : ''}` : `${r.task}: the recheck of ${short(r.merge)} failed: ${r.reason}`);
  const failed = results.filter((r) => r.result === 'failed').map(({ task, reason }) => ({ task, reason }));
  lines.push(owed.length ? `${results.length - failed.length} of ${owed.length} recheck(s) ran${failed.length ? `; failed: ${failed.map((f) => f.task).join(' ')}` : ''}` : 'no merge of the lane needs a recheck');
  return { ok: !failed.length, lane: lane.id, started: owed.map((s) => s.task), skipped, results, failed, lines };
}

function tierCommands(map) {
  return map && typeof map === 'object' ? Object.entries(map).filter(([, c]) => typeof c === 'string' && c.trim()) : [];
}

// A test file by its base name: x.test.<ext>, x.spec.<ext>, test_x.<ext> or x_test.<ext>, with one extension (DH-1895).
export const testFileName = (file) => /^(?:.+\.(?:test|spec)|.+_test|test_[^.]+)\.[^.]+$/.test(path.posix.basename(file));
// The test files each step's own merged patch added or changed that exist in `wt`, in lane order, each once with its task.
function ownTestFiles(project, steps, wt) {
  const seen = new Map();
  for (const s of steps) {
    for (const f of out(project, 'diff', '--name-only', '--no-renames', '--diff-filter=AM', s.base, s.merge).split('\n')) {
      if (f && !seen.has(f) && testFileName(f) && fs.existsSync(path.join(wt, f))) seen.set(f, s.task);
    }
  }
  return [...seen].map(([file, task]) => ({ file, task }));
}

// A lane check's line. It shows the suite's exit, so a check a rerun alone recovered still reads as failed, and a failed
// one ends with the one-minute load it ran under (DH-1452). One ended at the check limit names that instead (DH-2693), and one that
// stood still names its picture (DH-2909).
export const checkLine = (name, r, tier) => {
  const exit = r.suiteExitCode ?? r.exitCode, load = (exit || r.exitCode) !== 0 && atLoad(r.loadAverage);
  return `${checkTitle(name, tier)}: ${r.quiet ? stoodStillSeen(r.quiet) : r.timedOut ? `timed out after ${r.execution.limitSeconds} s` : `exit ${exit} in ${Math.round(r.durationMs / 1000)} s`}; output ${r.output}${load ? `;${load}` : ''}`;
};

const reportLine = ({ lane, commit, release }, records) =>
  `full suite from landed lane ${lane} at ${commit} under ${release}. Fresh checks: ${records.map(c => c.command).join(', ')}`;

// DH-2738: the passed checks of the reviewed build for a lane of exactly one merged task, by the single-task integration's
// own rule, or null. A release with an afterFix tier leaves the whole suite to the lane, so its builds are not asked.
function buildChecks(project, lane, candidate, release, opts) {
  if (lane.steps.length !== 1 || containedOf(lane).length) return null;
  try { if (tierCommands(readJson(sharedWorkflowFile(releasePath(project, release), 'check-tiers.json'), {})?.afterFix).length) return null; } catch { return null; }
  const [{ task, reviewedHead }] = lane.steps, { batchBaseline } = fetched(project, ['show', task, '--json']).derived;
  return sourceChecks(project, { release, task, reviewedHead, batchBaseline, checks: checksOf(project, release), checkSetup: setupOf(project, release) }, candidate, opts);
}

// Whether the lane's result is a build's, which its records name instead of a kept log of the lane's own (DH-2738).
const fromBuild = (result) => !!result?.records?.length && result.records.every((c) => c?.sourceRun);

function lanePass(project, lane, candidate, release, execution) {
  const { result } = lane;
  // The build's evidence is proven again each time, and quietly: the caller says what it means.
  if (fromBuild(result)) return isDeepStrictEqual(buildChecks(project, lane, candidate, release, { quiet: true, execution }), result.records);
  if (result.reportBase) return !!reportProof(project, lane, candidate, release, closedLanes, true);
  return Array.isArray(result.records) && !result.records.some(c => c?.timing?.tier === 'report')
    && keptPass(project, lane.id, result.records, { checks: result.checks, candidate, release, execution });
}

// What follows passed checks. These lines are kept with the lane, so an early landing's (DH-2999) name no yes that may come later.
const landNext = (lane) => (waitsForYes(lane) ? "it lands once each of its tasks has its coordinator's yes; hb lane status names a missing one" : 'next: hb lane land --as <coordinator>');

// Whether the lane's result stands for `candidate`, so no check runs again; `k` is how many lane commits origin holds.
const reusable = (project, lane, candidate, release, execution, tip, k = 0) => lane.result?.head === candidate && lane.result.release === release
  && lanePass(project, lane, candidate, release, execution) && (!lane.result.reportBase || tip === lane.base || k > 0);

function startupRanges(project, steps) {
  // The installed script's usage advertises support without a probe process.
  const script = fs.readFileSync(statePath(project, 'bin/task.mjs'), 'utf8');
  if (!script.includes('integration-check --batch')) {
    return steps.map(s => fresh(project, ['integration-check', s.task, '--base', s.base, '--head', s.merge, '--json']));
  }
  const ranges = steps.map(({ task: id, base, merge: head }) => ({ id, base, head }));
  const input = JSON.stringify(ranges);
  if (Buffer.byteLength(input) > 20 * 1024) throw new Error('integration-check batch exceeds 20 KiB');
  const proof = fresh(project, ['integration-check', '--batch', input, '--json']);
  const valid = (row, i) => row?.id === ranges[i].id && row.base === ranges[i].base && row.head === ranges[i].head &&
    row.ledger === proof.ledger && Array.isArray(row.problems) && row.ok === (row.problems.length === 0) &&
    row.problems.every(problem => typeof problem === 'string' && problem.trim());
  if (typeof proof?.ledger !== 'string' || !/^[0-9a-f]{40}$/.test(proof.ledger) ||
      !Array.isArray(proof.results) || proof.results.length !== ranges.length || !proof.results.every(valid))
    throw new Error('invalid integration-check batch: expected ordered decisions for every requested range on one ledger');
  return proof.results;
}

// DH-3022: what a quick or afterFix command left out of the whole suite, as the end of the lane's line: only a first line `left out: <reason>`
// in its HB_CHANGED_WHOLE_SUITE file counts, without control characters and at most 300 characters long.
function leftOutText(file) {
  let first;
  try { [first] = fs.readFileSync(file, 'utf8').split('\n', 1); } catch { return ''; }
  const reason = /^left out: (.+)/s.exec(first)?.[1].replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
  return reason ? `; left out: ${reason.length > 300 ? `${reason.slice(0, 297)}...` : reason}` : '';
}

// Runs the active release's checks once, in a fresh worktree at the lane head, each through the host-check runner: it
// waits for a shared full-check slot once and runs every check under it (DH-1797), and keeps the raw output, as an
// integration run does. A failed check that listed
// failed test files reruns each alone before the lane fails (DH-1000). The test files the lane's tasks added or changed run
// first (DH-1895), up to four side by side (DH-2558), then the release's quick commands (DH-1819),
// then its afterFix commands (the tests of the changed files, from the lane's first merge base); when one still fails,
// the later tiers do not run and its record is the lane result (DH-1357).
export function laneCheck(project, request = null) {
  return locked(project, () => attempted(project, load(project), request, (lane) => {
    const lines = [];
    return keepLines(lines, () => {
      if (!holdsTask(lane)) throw noTask(lane);
      // Where origin holds lane commits, the checks run on the last of them, in a fresh worktree: no lane worktree is
      // needed, so a pushed lane can be checked again after its worktree is gone. Origin unreadable: the lane head.
      const tip = originTip(project, lane);
      const k = tip ? heldOf(project, lane, tip) : 0;
      if (request && (!tip || tip !== lane.base || k || lane.pushed || lane.partial || lane.recorded)) {
        throw new Error('detached checks require an unpushed lane at the current integration tip');
      }
      if (tip) note(project, lane, tip, k, lines);
      if (!k) {
        requireLaneHead(project, lane);
        sound(lane, project, lines);
      }
      const steps = k ? lane.steps.slice(0, k) : lane.steps;
      const release = readActive(project).release;
      const checks = checksOf(project, release);
      const list = Object.entries(checks);
      if (!list.length || list.some(([, c]) => typeof c !== 'string' || !c.trim())) throw new Error(`release ${release} configures no checks, or an empty one; the lane has nothing to run; ${NO_CHECK_FINISHED}`);
      const checkSetup = setupOf(project, release);
      if (!validSetup(checkSetup)) throw new Error(`release ${release} has malformed checkSetup`);
      const execution = landingExecution(project, release);
      if (!execution) throw new Error(`release ${release} has no valid check limit`);
      const env = runGitEnv(project, release);
      // DH-3013: only the pump sets it, for the check of an early landing; no check inherits it.
      const early = waitsForYes(lane) && env.HB_EARLY_CHECK === '1';
      for (const key of ['HB_EARLY_CHECK', 'HB_QUICK_PASS_TREE', 'HB_CHANGED_BASE', 'HB_FULL_PASS_HEAD', 'HB_CHANGED_WHOLE_SUITE', 'HB_TEST_COVERAGE']) delete env[key];
      const singleTest = singleTestOf(project, release);
      const tiersFile = sharedWorkflowFile(releasePath(project, release), 'check-tiers.json');
      let tiers;
      try { tiers = readJson(tiersFile, {}); } catch { /* unreadable tiers leave the full checks in place */ }
      const quick = tierCommands(tiers?.quick), afterFix = tierCommands(tiers?.afterFix);
      // A lane of contained tasks only is checked at its start commit (DH-2199).
      const candidate = steps.at(-1)?.merge ?? lane.base;
      // The recheck is asked for before the suite is spent; it can be made while the checks run.
      const selected = [...steps, ...containedOf(lane)];
      for (const [i, range] of startupRanges(project, selected).entries()) {
        if (!range.ok) lines.push(`${selected[i].task} cannot land yet: ${range.problems.join('; ')}`);
      }
      // A build's result is asked for below on every check, so its evidence is read once and a refusal is said (DH-2738).
      if (!fromBuild(lane.result) && reusable(project, lane, candidate, release, execution, tip, k)) {
        lines.push(selectionLine(selectionOf(lane)));
        if (lane.result.reportBase) lines.push(reportLine(lane.result.reportBase, lane.result.records));
        const reusedSensitive = loadSensitiveOf(lane.result.records);
        return { ok: true, head: candidate, checks: lane.result.records, reused: true, lines: [...lines, ...(reusedSensitive.length ? [loadSensitiveLine(reusedSensitive)] : []), `the checks already passed on the lane head ${short(candidate)}; ${landNext(lane)}`] };
      }
      const built = buildChecks(project, lane, candidate, release, { execution });
      if (built) {
        lane.selection = reusedSelection(built[0], candidate, release);
        lines.push(selectionLine(lane.selection), `the build's checks stand for the lane head ${short(candidate)}; ${landNext(lane)}`);
        lane.result = { head: candidate, release, checks, checkSetup, setup: null, records: built, at: now(), onOrigin: k > 0, ...(tiers?.reportOnly && { tierDigest: tierDigest(tiers) }), lines: [...lines] };
        save(project, lane);
        return { ok: true, head: candidate, checks: built, reused: true, lines };
      }
      // A failed reader is run again. A damaged short pass instead requires the ordinary suite. The decision is saved beside the
      // result, which a detached check deletes, with the attempt below.
      const { report, selection } = selectChecks(project, lane, { candidate, release, tiers, tip, closed: closedLanes });
      lane.selection = selection;
      lines.push(selectionLine(selection));
      // The attempt is recorded before the setup and the checks run, so hb lane status shows it as checking (DH-1546).
      const timing = { setupAt: now() };
      lane.checking = { head: candidate, pid: process.pid, identity: processStart(process.pid), at: timing.setupAt, timing, ...(early && { early, release }) };
      if (request) delete lane.result;
      save(project, lane);
      request?.started();
      // DH-2690: each command joins the attempt as it starts and gets its line as it ends, for hb lane status; a caller
      // that waits reads the line on standard error at once. The attempt, and these with it, goes once the result stands.
      const begin = (name, tier) => {
        const c = { name, tier, at: now() };
        (lane.checking.commands ??= []).push(c);
        save(project, lane);
        return (line, facts) => {
          Object.assign(c, facts, { line });
          save(project, lane);
          console.error(`lane check: ${line}`);
        };
      };
      sweepLaneCheckTemps();
      const dir = markTempOwner(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-lane-check-'))), wt = path.join(dir, 'wt');
      const records = [];
      let failure = null, failureLog = null, quickFailed = false, changedFailed = false, added = false, setup = null, cleanupConfirmed = true, bisect = null, bisectSkipped = null, reproduced = 0, ranAlone = [], slot = null, waitKept = false, ownFailed = null;
      try {
        outIn(env, project, 'worktree', 'add', '-q', '--detach', wt, candidate);
        added = true;
        if (checkSetup) {
          cleanupConfirmed = false;
          setup = keptHostSetup(project, lane.id, { command: checkSetup, cwd: wt, candidate, execution, env });
          cleanupConfirmed = setup.cleanupConfirmed;
          lines.push(`setup: exit ${setup.exitCode} in ${Math.round(setup.durationMs / 1000)} s; output ${setup.output}${setup.timedOut ? ` (timed out after ${execution.limitSeconds} s)` : ''}`);
          if (setup.exitCode !== 0 || setup.timedOut || !cleanupConfirmed) failure = fs.readFileSync(path.join(project, failureLog = setup.output), 'utf8');
        }
        // The results files, and the stall dumps beside them, are kept with the raw outputs under host-checks/<lane>.
        const hostFolder = path.resolve(statePath(project, 'integration/host-checks', lane.id));
        const base = steps[0]?.base ?? lane.base;
        let tree, withheld = (!report && !afterFix.length) || !quick.length ? 'no quick tier' : null;
        if (!withheld && (Array.isArray(tiers.quick) || quick.length !== Object.keys(tiers.quick).length)) withheld = 'invalid quick contract';
        // Once uncertain, later commands cannot restore proof for this attempt.
        const proofProblem = () => {
          try {
            if (readActive(project).release !== release || !isDeepStrictEqual(readJson(tiersFile), tiers)
              || !isDeepStrictEqual(checksOf(project, release), checks) || !isDeepStrictEqual(setupOf(project, release), checkSetup)
              || !isDeepStrictEqual(landingExecution(project, release), execution)) return 'check contract changed';
            // A lane with no merge has no first merge to prove.
            const [head, current, parent] = out(wt, 'rev-parse', 'HEAD', 'HEAD^{tree}', ...(steps.length ? [`${steps[0].merge}^1`] : [])).split('\n');
            if (head !== candidate || !current || (tree && current !== tree)) return 'HEAD or tree changed';
            if (steps.length && (parent !== base || !git(wt, 'merge-base', '--is-ancestor', base, candidate).ok)) return 'invalid first merge base';
            if (out(wt, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none')) return 'dirty checkout';
            tree = current;
            return null;
          } catch { return 'candidate or contract probe failed'; }
        };
        // Each passed check's accepted results list, by tier and name, for the coverage line (DH-1622).
        const lists = { quick: new Map(), afterFix: new Map(), full: new Map() };
        // DH-1485: a file that failed alone runs at the lane's base, then at each merge in order; the first merge it
        // fails at is the suspect. A file missing at a commit does not fail there; a checkout or run that cannot be
        // made is said as bisectSkipped (DH-2350) and leaves the name match below to decide. It runs in the check's
        // settle, under the slot the suite held (DH-1666).
        // DH-2376: before a merge is named, the file runs at the base up to BASE_RERUNS more times, and a failure there
        // names no task. DH-2416: a named task none of whose merged files is linked to the failure runs at its merge up to
        // MERGE_RERUNS more times; a rerun that passes marks it possiblyFlaky, and one failing every time is named as a linked
        // task is, with the count in `reproduced` for its bisected: line only.
        // DH-2802: a file that also passed where it failed, at the base or on the lane head (its last merge), names no task
        // and carries `unsteady`, its passed and all runs alone there; `ranAlone` holds one line per run that gave an answer.
        const bisectOf = (file, admitted, checkEnv = env) => {
          // The run's output, with whether it failed; null where the file is missing at the commit.
          const at = (commit, task) => {
            // The release's lfs environment, as the worktree add has it: no smudge where lfs runs as pointers (DH-1517).
            const co = run('git', ['checkout', '-q', '--detach', commit], { cwd: wt, allowFail: true, env });
            if (!co.ok) throw new Error(`cannot check out ${short(commit)}: ${String(co.stderr || co.stdout || '').trim().split('\n').pop() || 'git checkout failed'}`);
            if (!git(wt, 'cat-file', '-e', `${commit}:${file}`).ok) return null;
            const r = soloRun(project, lane.id, file, { results: path.join(hostFolder, 'bisect.json'), singleTest, cwd: wt, execution, keepOutput, env: { ...checkEnv, ...admitted } });
            // Only a run that reports the file failed counts; a timeout or a run that listed nothing proves no failure (DH-2350).
            if (!r.passed && !repeatFailure(r)) throw new Error(`the run of ${file} alone at ${short(commit)} ${r.timedOut ? 'timed out' : `exited ${r.exitCode ?? 'without a status'} and listed no failure`}; output ${r.output}`);
            ranAlone.push(`  run alone: ${file} at ${task ? `the merge of ${task}` : "the lane's base"} (${short(commit)}): ${r.passed ? 'passed' : 'failed'} in ${Math.round(r.durationMs / 1000)} s; output ${r.output}`);
            return { failed: !r.passed, text: fs.readFileSync(path.join(project, r.output), 'utf8') };
          };
          try {
            const base = steps[0].base, first = at(base), kept = first ? [first.text] : [];
            if (first?.failed) { bisect = { file, base }; return; }
            let hit = null;
            const s = steps.find((x) => (hit = at(x.merge, x.task))?.failed);
            if (!s) {
              // The last merge is the lane head, where the file has just failed alone; null means it is no file there.
              if (hit) bisect = { file, base, unsteady: { commit: steps.at(-1).merge, passed: 1, runs: 2 } };
              return;
            }
            for (let i = 0; first && i < BASE_RERUNS; i++) {
              const again = at(base);
              if (again.failed) { bisect = { file, base, unsteady: { commit: base, passed: kept.length, runs: kept.length + 1 } }; return; }
              kept.push(again.text);
            }
            const reruns = linked(project, s, file, hit.text, kept) ? 0 : MERGE_RERUNS;
            let passed = false;
            for (let i = 0; i < reruns && !passed; i++) passed = !at(s.merge, s.task).failed;
            if (!passed) reproduced = reruns;
            bisect = { file, task: s.task, merge: s.merge, ...(passed && { possiblyFlaky: true }) };
          } catch (e) { bisectSkipped = { file, reason: e.message }; }
        };
        let coverageAsked = false;
        const leftOut = new Map(); // by check name, what the last command that ran it left out; printed only, never in its record
        const check = (name, command, tier, extra = {}) => {
          fs.mkdirSync(hostFolder, { recursive: true });
          // DH-2328: the first afterFix or full command that runs may take the day's coverage; reruns alone and bisects never do.
          const coverage = !report && tier !== 'quick' && !coverageAsked ? ((coverageAsked = true), coverageEnv(project)) : {};
          const key = randomBytes(8).toString('hex'), results = path.join(hostFolder, `results-${key}.json`), notes = [];
          // A quick or afterFix command writes HB_CHANGED_WHOLE_SUITE when it ran the whole of its check (DH-1455, DH-2341).
          const whole = tier === 'afterFix' || tier === 'quick' ? path.join(hostFolder, `whole-suite-${key}`) : null;
          const cmdEnv = { ...env, ...extra, ...(whole && { HB_CHANGED_WHOLE_SUITE: whole }) };
          let log = '';
          const ended = begin(name, tier);
          const r = keptHostCheck(project, lane.id, {
            name, command, cwd: wt, candidate, execution, setup, env: { ...cmdEnv, ...coverage, HB_TEST_RESULTS: results }, source: 'lane', release, results, tier,
            bindResults: !!tiers?.reportOnly && !!whole,
            // The first record alone carries the admission's wait, so metrics count one admission per lane check.
            slot, wait: !waitKept, watch: singleTest && { singleTest, execution },
            settle: (rec, admitted, progress) => {
              if (progress?.cleanupConfirmed === false) {
                cleanupConfirmed = false;
                fs.writeFileSync(path.join(dir, 'setup-check.json'), JSON.stringify({ cleanupConfirmed, results }));
                const group = progress.zombieGroup;
                if (Number.isSafeInteger(group) && group > 0) {
                  notes.push(`  check group ${group} has only exited children (state Z) waiting for PID 1 to collect them. In a container, start a fresh one with an init (docker run --init).`);
                }
                // DH-2350: the bisect this failure would start is skipped, since stray processes may still use the worktree; it is said.
                const file = progress.confirmed ?? progress.retries?.find(([, x]) => repeatFailure(x))?.[0];
                if (file && singleTest && !k && steps.length > 1) bisectSkipped = { file, reason: 'the check process cleanup is unconfirmed, so nothing more runs in its worktree' };
              }
              try {
                log = fs.readFileSync(path.join(project, rec.output), 'utf8');
              } catch {
                notes.push(`  cannot read retained check log ${rec.output}`);
                return rec;
              }
              // The short check only names what ran alone meanwhile (DH-3148): a failed file always fails it.
              if (report) { notes.push(...(progress?.retries ?? []).map(([id, x]) => `  ${soloLine(id, x)}`)); return rec; }
              const retryEnv = hostCheckEnv(cmdEnv, execution.hostCheckOmitEnv, name);
              const out = rerunAlone(project, lane.id, rec, { results, singleTest, cwd: wt, execution, notes, log, keepOutput, progress, env: { ...retryEnv, ...admitted } });
              // A failed check ends the checks, so at most one settle bisects, for its first broken file (DH-3142). One that ran
              // out of time or was killed searches no further and says so, and nothing runs beside processes that may still be there.
              if (out.failedAlone && cleanupConfirmed && singleTest && !k && steps.length > 1) {
                const cut = out.quiet ? 'was ended because it printed nothing' : out.timedOut ? 'was ended at its time limit' : progress?.interrupted ? 'was killed' : null;
                if (cut) bisectSkipped = { file: out.failedAlone, reason: `the check ${cut}, so no guilty task was searched for` };
                else bisectOf(out.failedAlone, admitted, hostCheckEnv(env, execution.hostCheckOmitEnv, name));
              }
              return out;
            },
          });
          waitKept = true;
          if (r.exitCode === 0) coveragePublish(project, coverage);
          coverageGiveBack(project, coverage);
          const line = checkLine(name, r, tier);
          if (r.hiddenFailure) notes.push(`  ${name} ${hiddenFailureSaid(r.hiddenFailure)}`);
          lines.push(line, ...notes);
          ended(line, { exitCode: r.suiteExitCode || r.exitCode, durationMs: r.durationMs, ...(r.timedOut && { timedOut: true }) });
          if (r.exitCode !== 0) {
            failure = log;
            failureLog = r.output;
            lines.push(...failure.split('\n').filter((l) => /^\s*(✖|not ok|FAIL|Error)/.test(l)).slice(0, 15).map((l) => `  ${l.trim()}`));
          }
          const list = r.exitCode === 0 && resultsList(results);
          if (tier === 'quick' && !withheld && r.exitCode === 0) {
            const reason = quickCoverage(project, results, list, r);
            if (reason) withheld = `quick tier ${name}: ${reason}`;
          }
          if (list) lists[tier]?.set(name, list);
          leftOut.set(name, whole ? leftOutText(whole) : '');
          // A failed afterFix record keeps the mark too, for the verdict's line; reuse and landing take no failed record (DH-2891).
          return (list || (tier === 'afterFix' && r.exitCode !== 0)) && whole && fs.existsSync(whole) ? { ...r, timing: { ...r.timing, wholeSuite: true } } : r;
        };
        // A passed quick or afterFix record is printed only: reuse and the verify receipts hold the whole-suite records alone,
        // except that a passed record marked wholeSuite stands in its full check's place, which does not run (DH-1455); a
        // whole quick record also spares its afterFix twin (DH-2341).
        const changed = [], quickWhole = new Map();
        // One slot from the first check command through the last (DH-1797); none is taken when the setup failed.
        if (failure === null) {
          timing.queuedAt = now();
          save(project, lane);
          dropBacklog(); // the wait for a slot can be as long as a check
          slot = acquireHeavyCheckSync({ project, run: lane.id, env, kind: 'lane' });
          timing.runningAt = now();
          save(project, lane);
        }
        // DH-1895: each test file a lane task's own merged patch added or changed runs first, under the held slot: one file
        // alone, more side by side, where a failed one runs again alone (DH-2558). A file its own results list marks failed
        // when alone ends the check; a pass or an unknown verdict is printed only.
        const own = failure === null && singleTest ? ownTestFiles(project, steps, wt) : [];
        if (own.length > MAX_ALONE) lines.push(`own test files: ${own.length}, more than ${MAX_ALONE}; none runs alone first`);
        else if (own.length) {
          fs.mkdirSync(hostFolder, { recursive: true });
          const admitted = admittedEnv(slot), files = own.map((x) => x.file);
          const settings = { results: path.join(hostFolder, 'own.json'), singleTest, cwd: wt, execution, env: { ...env, ...admitted } };
          const ended = begin('own test files', 'own');
          const ran = own.length > 1 ? ownTestsTogether(project, lane.id, files, { ...settings, dir, held: !!admitted[ADMITTED_ENV] })
            : { first: [soloRun(project, lane.id, files[0], { ...settings, keepOutput })] };
          const say = ({ file, task }, r, again = '') => {
            const verdict = ownVerdict(r);
            // DH-2184: with no checkSetup, a project that links its dependencies in its tier commands has none here yet.
            const hint = verdict === 'unknown' && !ownSetup(checkSetup) ? `; it listed no results, so it may not have started for want of a check setup (${SETUP_DOC})` : '';
            lines.push(`own test file ${file} (${task})${again}: ${verdict}, ${r ? `exit ${r.exitCode ?? 'none'} in ${Math.round(r.durationMs / 1000)} s; output ${r.output}` : 'no result'}${hint}`);
          };
          own.forEach((x, i) => say(x, ran.first[i]));
          if (ran.again) {
            own.forEach((x, i) => ran.again[i] && say(x, ran.again[i], ' again alone'));
            lines.push(`own test files: ${own.length} in ${Math.round(ran.durationMs / 1000)} s, up to ${ran.together} at once`);
          }
          const alone = ran.again ?? ran.first, broken = alone.findIndex((r) => ownVerdict(r) === 'failed');
          // One entry for them all: the failed file's exit, else the first that is not 0, a file with no result included.
          const exits = own.map((_, i) => (ran.again?.[i] ?? ran.first[i])?.exitCode ?? null), bad = exits.findIndex((e) => e !== 0);
          const exitCode = broken >= 0 ? alone[broken].exitCode || 1 : bad >= 0 ? exits[bad] : 0;
          const durationMs = ran.durationMs ?? ran.first[0].durationMs;
          ended(`own test files: exit ${exitCode ?? 'none'} in ${Math.round(durationMs / 1000)} s`, { exitCode, durationMs });
          if (broken >= 0) {
            const r = alone[broken], file = files[broken];
            records.push(hostCheckRecord({
              name: 'own tests', command: singleTest.map((x) => (x === '{test}' ? file : x)), candidate, execution, exitCode: r.exitCode || 1, durationMs: r.durationMs,
              loadAverage: null, outputSha256: r.outputSha256, output: r.output, setup, timing: { id: randomBytes(16).toString('hex'), at: now(), source: 'lane', release, tier: 'own' },
            }));
            failure = fs.readFileSync(path.join(project, failureLog = r.output), 'utf8');
            ownFailed = file;
          }
          if (ran.unconfirmed) {
            // As for a check whose cleanup is unconfirmed: nothing more runs in the worktree, and it and the slot are kept.
            cleanupConfirmed = false;
            slot.kept = true;
            fs.writeFileSync(path.join(dir, 'setup-check.json'), JSON.stringify({ cleanupConfirmed }));
            failure ??= 'the end of the own test files\' processes is unconfirmed';
            lines.push(`own test files: ${ran.unconfirmed}, so nothing more runs in this check's worktree`);
            const file = ownFailed ?? files.find((_, i) => ownVerdict(ran.first[i]) === 'failed');
            if (file && !k && steps.length > 1) bisectSkipped = { file, reason: 'the check process cleanup is unconfirmed, so nothing more runs in its worktree' };
          } else if (ownFailed && !k && steps.length > 1) bisectOf(ownFailed, admitted);
        }
        for (const [name, command, tier] of report?.fresh ?? []) {
          if (failure !== null) break;
          if (tier === 'quick') withheld ??= proofProblem();
          records.push(check(name, command, tier, tier === 'report' ? { HB_CHANGED_BASE: base } : {}));
          if (tier === 'quick' && failure === null) {
            withheld ??= proofProblem();
            if (withheld) {
              failure = withheld;
              lines.push(`report checks stopped, quick proof withheld: ${withheld}`);
              break;
            }
          }
        }
        // DH-1819: a quick command is printed only when it passes; one equal to its full command is that check, not run twice.
        for (const [name, command] of !report && failure === null ? quick : []) {
          if (command === checks[name]) { withheld ??= `${name} skipped because it equals full`; continue; }
          withheld ??= proofProblem();
          const r = check(name, command, 'quick');
          if (failure !== null) { records.push(r); quickFailed = true; break; }
          if (r.timing?.wholeSuite && Object.hasOwn(checks, name)) quickWhole.set(name, r);
        }
        const omissions = name => hostCheckOmissions(execution.hostCheckOmitEnv, name);
        for (const [name, command] of !report && failure === null ? afterFix : []) {
          if (quickWhole.has(name)) { lines.push(`changed check ${name}: the quick tier ran the whole check; not run again`); continue; }
          withheld ??= proofProblem();
          // The tree proves the whole quick tier, but each recipient can require different omissions.
          const required = omissions(name);
          const mismatch = quick.find(([check]) => !isDeepStrictEqual(omissions(check), required));
          const reason = withheld ?? (mismatch && `quick tier ${mismatch[0]}: different environment omissions`);
          lines.push(`changed check ${name}: quick proof ${reason ? 'withheld: ' + reason : 'supplied'}`);
          changed.push(check(name, command, 'afterFix', { HB_CHANGED_BASE: base, ...(!reason && { HB_QUICK_PASS_TREE: tree }) }));
          if (failure !== null) { records.push(...changed); changedFailed = true; break; }
        }
        for (const [name, command] of !report && failure === null ? list : []) {
          const ran = quickWhole.get(name) ?? changed.find((c) => c.name === name && c.timing?.wholeSuite);
          if (ran) lines.push(`${name}: the ${ran.timing.tier === 'quick' ? 'quick' : 'changed'} tier ran the whole suite; not run again${leftOut.get(name)}`);
          records.push(ran ?? check(name, command, 'full'));
          if (failure !== null) break;
        }
        // DH-1622: how much of the whole suite a passed afterFix check had already passed; it changes no decision.
        for (const c of changed) {
          const mine = !c.timing?.wholeSuite && lists.afterFix.get(c.name), all = lists.full.get(c.name);
          if (!mine || !all) continue;
          const passed = new Set(mine.filter((x) => x.status === 'passed').map((x) => x.id)), n = all.filter((x) => passed.has(x.id)).length;
          lines.push(`${c.name}: the changed tier passed ${n} of the ${all.length} tests the whole suite ran${n === all.length ? '; it already ran the whole suite, so the afterFix command should write HB_CHANGED_WHOLE_SUITE and the whole suite will not run twice (hb guide checks)' : ''}`);
        }
      } finally {
        timing.finishedAt = now();
        if (slot && !slot.kept) slot.releaseSync();
        const removed = added && cleanupConfirmed ? git(project, 'worktree', 'remove', '--force', wt) : { ok: !added };
        if (removed.ok) fs.rmSync(dir, { recursive: true, force: true });
        if (!cleanupConfirmed) lines.push(`${slot ? 'check' : 'setup'} process cleanup unconfirmed; worktree retained at ${wt}`);
        else if (!removed.ok) lines.push(`the check worktree ${wt} could not be removed (${removed.stderr.trim()}); git worktree prune clears its record`);
      }
      // onOrigin: the checked commit is on origin, so a failure there cannot be split away (laneStatus reads it without a fetch).
      delete lane.checking;
      lane.result = { head: candidate, release, checks, checkSetup, setup, records, timing, at: now(), onOrigin: k > 0 };
      const late = setup?.timedOut ? { ...setup, name: 'setup' } : records.find((r) => r.timedOut);
      if (late) lane.result.timedOut = { name: late.name, seconds: execution.limitSeconds, output: late.output, ...(late.quiet && { quiet: late.quiet }) };
      const named = ownFailed ? { files: [{ file: ownFailed, output: failureLog }] } : brokenOf(records.find((r) => r.failedAlone || r.broken));
      const broken = named && { ...named, ...(bisect && { searched: bisect.file }) };
      if (broken) lane.result.broken = broken;
      if (tiers?.reportOnly) lane.result.tierDigest = tierDigest(tiers);
      if (report) {
        lane.result.reportBase = report.reportBase;
        lane.result.checks = freshChecks(report.fresh);
        lines.push(reportLine(report.reportBase, records));
      }
      save(project, lane);
      const ok = records.length === (report?.fresh.length ?? list.length) && records.every((r) => r.exitCode === 0);
      const sensitive = loadSensitiveOf(records);
      if (sensitive.length) lines.push(loadSensitiveLine(sensitive));
      const noSetup = ownFailed && !ownSetup(checkSetup) ? `the lane ran ${ownFailed} with no check setup, so the failure can be a missing setup rather than the code (${SETUP_DOC})` : null;
      if (ownFailed) lines.push(`the own test file ${ownFailed} failed, so the quick tier, the changed tier and the whole suite did not run`, ...(noSetup ? [noSetup] : []));
      else lines.push(...brokenLines(broken));
      if (quickFailed) lines.push('the quick tier failed, so the changed tier and the whole suite did not run');
      if (changedFailed) lines.push(records.at(-1).timing?.wholeSuite ? 'the whole suite ran in the changed tier (afterFix) and failed' : 'the changed tier (afterFix) failed, so the whole suite did not run');
      // The suspects: the first merge that fails the file run alone (none when it fails at the base or is unsteady),
      // else the tasks whose own merged patch touches a file the failing output names; a check that ran out of time names none.
      // shortcut: matches the repository-relative path as written in the output; a reporter that prints only base names
      // finds no suspect, and the batch is halved instead.
      // DH-3148: hb's own lines in the log quote the check command, which can span lines, so they are no evidence.
      const evidence = failure?.replace(`; stopping the check: ${records.at(-1)?.command}`, '').replace(/(heavy checks|lane retry failed): .*/g, '');
      const suspects = bisect ? (bisect.task ? [bisect.task] : [])
        : failure === null || late ? [] : steps.filter((s) => out(project, 'diff', '--name-only', s.base, s.merge).split('\n').some((f) => f && evidence.includes(f))).map((s) => s.task);
      const skippedRun = bisectSkipped && `run ${bisectSkipped.file} alone at the lane's base ${short(steps[0]?.base ?? lane.base)} to tell a broken ${lane.integration} from a lane task`;
      if (bisectSkipped) lines.push(`bisect not run: ${bisectSkipped.file}: ${bisectSkipped.reason}; ${skippedRun}`);
      if (bisect) lines.push(bisect.task ? `bisected: ${bisect.file} passes alone at the lane's base and fails first at the merge of ${bisect.task} (${short(bisect.merge)})${reproduced ? `; reproduced: it failed again in each of ${reproduced} more runs at that merge` : ''}`
        : bisect.unsteady ? `bisected: ${unsteadyLine(bisect)}, so no task of the lane is named`
        : `bisected: ${bisect.file} already fails alone at the lane's base ${short(bisect.base)}; the failure predates the lane, so no task of the lane is named${noSetup ? `; ${noSetup}` : ''}`);
      lines.push(...ranAlone);
      // Each suspect's claimant and the route that repairs it, printed and never started (DH-1291). A lane's task is at
      // VERIFY, which hb run hornbook-task refuses, so the route sends it back first (DH-1444).
      for (const id of suspects) {
        if (bisect?.possiblyFlaky && id === bisect.task) {
          lines.push(`possibly flaky: ${id}: ${bisect.file} fails first at its merge, but its change touches neither ${bisect.file} nor a file it imports, and the failing run names none of its files that the passing runs at the base do not, and it passed in a rerun at its merge; no reject is suggested: try the lane again after ${lane.integration} moves`);
          continue;
        }
        let claimant = null;
        // The status carries no meta: the implementer role's holder is the task's implementer field.
        try { const s = fresh(project, ['status', id, '--json']); claimant = s.claim?.actor?.id || s.roles?.implementer?.holder || null; } catch { /* named as unrecorded */ }
        const as = claimant ?? '<coordinator>';
        lines.push(`repair: ${id}: rejecting finished work is the owner's or the coordinator's decision; if they send it back, hb task reject ${id} --to IMPLEMENTING --reason "<the failure>" --channel "<where and when the owner said it>" --as <owner>, then ${claimant ? `its claimant ${claimant}` : 'no claimant is recorded, so its coordinator'} runs hb task claim ${id} --as ${as}, hb task refresh ${id} --as ${as} and hb run hornbook-task --task ${id} --as ${as} (printed only; nothing is started)`);
      }
      lines.push(ok ? `the checks passed on the lane head ${short(candidate)}; ${landNext(lane)}`
        : late ? `the checks failed on ${short(candidate)}: ${timeLimitNext(lane, lane.result)}`
        : !lane.steps.length ? `the checks failed on ${short(candidate)}, where ${on(lane)} was when the lane started: the lane holds contained tasks only, so ${on(lane)} itself fails its checks and no split removes the failure; nothing is pushed or recorded. Remove the lane with hb lane drop and file a repair task for ${lane.integration}`
        : k ? `the checks failed on ${short(candidate)}, which ${on(lane)} already holds, so the lane cannot be split; fix the cause and run hb lane check again, or give each task's receipt up with hb lane drop --give-up <task> --as <coordinator>`
        : lane.steps.length === 1 ? 'the checks failed on the lane head ' + short(candidate) + '; nothing is pushed. ' + singletonFailureAdvice(lane.steps[0].task)
        : `the checks failed on the lane head ${short(candidate)}; nothing is pushed. ${suspects.length && suspects.length < lane.steps.length
          ? `${bisect ? `${bisect.file} fails first at the merge of ${bisect.task}` : `The failing output names files that ${suspects.join(' ')} changed${bisectSkipped ? failsAlone(lane.result, true) : ''}`}; next: hb lane split ${suspects.join(' ')} (named tasks are excluded and wait for a later lane)`
          : bisect?.unsteady ? `${unsteadyLine(bisect)}; nothing shows that ${lane.integration} or a task needs a repair. If the test stays unsteady, give it a task of its own; next: when the computer is less busy, run hb lane check again`
          : bisect ? `${bisect.file} already fails at the lane's base, so a split does not remove the failure; next: fix the cause on the target and run hb lane check again`
          : bisectSkipped ? `No task is named because the bisect did not run (see the bisect not run: line)${failsAlone(lane.result, true)}; before any split, ${skippedRun}: a file that fails there is not removed by a split; otherwise next: hb lane split (keeps the first half, rounded up; the rest wait for a later lane)`
          : 'No single task is named by the failing output; next: hb lane split (keeps the first half, rounded up; the rest wait for a later lane)'}, or hb lane split <task>... to exclude named tasks into a later lane. With no names, hb lane split keeps the first half, rounded up; the rest wait for a later lane`);
      // DH-2222: what the check printed, through its verdict, stays with its result; hb lane status shows it, also once closed.
      lane.result.lines = [...lines];
      // DH-2690: the failed test file and the one task it points to, for the landing page. Only a bisect that named the
      // task makes the link certain; a match of file names in the failing output, or a flaky blame, does not.
      if (!ok) {
        const file = ownFailed ?? records.find((r) => r.failedAlone)?.failedAlone ?? bisect?.file ?? null, task = suspects.length === 1 ? suspects[0] : null;
        lane.result.failedTest = { file, task, uncertain: !!task && !(bisect && !bisect.possiblyFlaky) };
        // DH-2977: why it failed, best read from the run of the file alone: a suite stopped early prints no reason.
        // One that ran out of time says it itself.
        const output = (!late && records.find((r) => r.failedOutput)?.failedOutput) || failureLog;
        let log = failure;
        if (output && output !== failureLog) try { log = fs.readFileSync(path.join(project, output), 'utf8'); } catch { /* the check's own output stands in */ }
        const reason = output && failureReason(log, { file, tail: !!late });
        if (reason) lane.result.failedReason = { ...reason, output };
        // DH-3013: what the pump holds the tasks by, for one that finds this result later.
        if (lane.beforeYes) lane.result.failure = { suspects, ...(broken && { broken }), ...(late && { timedOut: lane.result.timedOut }), ...(bisect && { bisect }), ...(bisectSkipped && { bisectSkipped }) };
      }
      save(project, lane);
      return { ok, head: candidate, checks: records, suspects, ...(broken && { broken }), ...(late && { timedOut: lane.result.timedOut }), ...(bisect && { bisect }), ...(bisectSkipped && { bisectSkipped }), lines };
    });
  }));
}

// DH-2376: whether the step's own merged files are linked to the failure of `file`: they hold the file, a file it imports
// by a relative JavaScript or TypeScript specifier at the merge, or a file the failing run (`text`) names that no passing
// run at the base (`kept`) names. shortcut: direct relative imports only; an unlinked cause is told by reruns at the merge
// (DH-2416): reproduced every time it is named for repair, else marked possibly flaky and retried, never rejected.
function linked(project, s, file, text, kept) {
  const changed = out(project, 'diff', '--name-only', s.base, s.merge).split('\n').filter(Boolean);
  const source = git(project, 'show', `${s.merge}:${file}`);
  const bare = (f) => f.replace(/\.[cm]?[jt]sx?$/, '');
  const imports = [...(source.ok ? source.stdout : '').matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)]
    .map((m) => path.posix.join(path.posix.dirname(file), m[1]));
  return changed.some((f) => f === file || imports.some((i) => f === i || bare(f) === bare(i) || bare(f) === `${i}/index`)
    || (text.includes(f) && !kept.some((k) => k.includes(f))));
}

const checkGeneration = lane => sha256(JSON.stringify([lane.checking, lane.result]));

export function laneCheckRequest(project) {
  const lane = load(project);
  if (attemptOf(lane) === 'live') throw new Error('a lane check is already running. Check hb lane status');
  return { lane: lane.id, head: head(lane), generation: checkGeneration(lane) };
}

// Preserve an unfinished detached attempt so status can show interruption after the worker exits.
function attempted(project, lane, request, fn) {
  if (request) {
    if (request.lane !== lane.id || request.head !== head(lane)) throw new Error('the lane changed before takeover');
    if (attemptOf(lane) === 'live') throw new Error('a lane check is already running');
    if (request.generation !== checkGeneration(lane)) throw new Error('the lane check changed before takeover');
    return fn(lane);
  }
  try {
    return fn(lane);
  } finally {
    if (lane.checking) { delete lane.checking; save(project, lane); }
  }
}

// DH-2690: a landing's phase, said as it begins on standard error; what it returns, and prints at the end, stays apart.
// It does not begin with `hb: `, which the pump reads as the reason of a refusal.
const phase = (text) => console.error(`lane land: ${text}`);
const counted = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

// Files the lane's state with what it left and removes the lane worktree; the folder is kept as the record.
function close(project, lane, outcome) {
  // Test hook, like HB_TEST_INTEGRATE_CRASH: the cleanup fails at its start.
  if (process.env.HB_TEST_LANE_FAIL === 'cleanup') throw new Error('stopped by HB_TEST_LANE_FAIL');
  git(project, 'worktree', 'remove', '--force', lane.worktree);
  fs.rmSync(lane.worktree, { recursive: true, force: true });
  git(project, 'worktree', 'prune');
  fs.mkdirSync(folder(project, lane), { recursive: true });
  writeJsonAtomic(path.join(folder(project, lane), 'lane.json'), { ...lane, outcome, closed: now() });
  fs.rmSync(stateFile(project), { force: true });
}

// Whether the task already holds this lane's verify receipt for its step.
// A lane of contained tasks writes receipts without ever setting pushed.
function receiptWritten(project, lane) {
  return !lane.steps.length && containedOf(lane).some((s) => holds(project, lane, s, fetched));
}

function holds(project, lane, s, read = fresh) {
  const { ledger, history } = read(project, ['history', '--task', s.task, '--json']);
  return history.filter((h) => h.type === 'verify').some((h) => {
    const stored = git(project, 'show', `${ledger}:${h.receipt}`);
    if (!stored.ok) throw new Error(`cannot read verify receipt ${h.receipt} of ${s.task}`);
    const v = JSON.parse(stored.stdout);
    return v.run === lane.id && v.range?.base === s.base && v.range?.head === s.merge;
  });
}

// The end of a landing. The lane is marked recorded before this runs, so a cleanup that fails is only reported and
// nothing asks for another land: hb lane drop removes what is left.
function landed(project, lane, lines, actor) {
  const steps = lane.steps.slice(0, lane.landedSteps ?? lane.steps.length), ids = [...steps, ...containedOf(lane)].map((s) => s.task), T = steps.at(-1)?.merge ?? lane.base;
  // A task whose receipt was given up (hb lane drop --give-up) holds none from this lane: the lane steps would all refuse it.
  const given = new Set((lane.givenUp ?? []).map((g) => g.task)), gaveUp = ids.filter((id) => given.has(id)), recorded = ids.filter((id) => !given.has(id));
  let cleaned = true;
  phase('cleaning up');
  try { close(project, lane, 'landed'); } catch (e) {
    cleaned = false;
    lines.push(`the lane is landed and recorded, but its worktree and state could not be removed (${e.message}); remove them with hb lane drop`);
  }
  let stages = null;
  try { stages = Object.fromEntries(ids.map((id) => [id, taskScript(project, ['status', id, '--json']).stage])); } catch { /* the landing stands; the stages are only shown */ }
  lines.push(`landed ${ids.join(' ')} at ${T} on ${lane.integration}${stages ? `: ${ids.map((id) => `${id} ${stages[id]}`).join(', ')}` : ''}`,
    `${gaveUp.length ? `${recorded.length} verify receipt${recorded.length === 1 ? '' : 's'} recorded (${recorded.join(' ') || 'none'}); given up: ${gaveUp.join(' ')}` : 'one verify receipt per task is recorded'}; the lane accepts no task, acceptance stays with each task's owner`);
  // Each task's next step as every write words it: its owner's acceptance command, with the real version and receipt.
  // A release whose task script predates next-step prints none; the landing stands either way.
  try {
    if (recorded.length) for (const s of taskScript(project, ['next-step', ...recorded, '--no-fetch', '--as', actor, '--json']).steps) lines.push(...s.lines.map((l) => `next: ${l}`));
  } catch { /* the next steps are advice only */ }
  for (const id of gaveUp) lines.push(`next: ${id}: its receipt was given up; record its verify with hb task record ${id} verify --file <verify.json> --as <coordinator>`);
  return { ok: true, lane: lane.id, integration: lane.integration, integrated: T, tasks: ids, stages, cleaned, lines };
}

// Lands the batch. Under the lock every update of the integration branch takes, and in this order: the actor is the
// coordinator or PO of every task (before any write of any kind); the chain is the one prep built; the checks passed on
// its exact head under the active release; origin's branch still is where the lane started; the actor is allowed by
// the project's integration permission (on every path, also when only receipts are owed); the ledger accepts every
// task's range (a range that differs needs a recheck the reviewer recorded: the lane records none). The push is atomic
// with a fence on the ledger the checks read. Then one ledger write records a verify receipt per task. A second call
// after a failure continues where it stopped: it pushes nothing twice and records no receipt a task already holds.
// After the push, a task the ledger no longer accepts is named and left without a receipt; the others get theirs.
export function laneLand(project, { actor }) {
  if (!ACTOR.test(actor ?? '') || actor === 'pool:agents') throw new Error('name the coordinator or PO of the lane\'s tasks with --as <host>:<name>');
  return locked(project, () => {
    const lane = forAction(project);
    const lines = [];
    const route = routeOf(project, lane);
    return keepLines(lines, () => withLock(targetLock(project, lane.integration, route), () => {
      if (!holdsTask(lane) && !lane.recorded) throw noTask(lane, actor);
      const H = head(lane), tip = lane.recorded ? null : targetTip(project, lane.integration, route);
      // The steps are this lane's own merge commits, made in its own worktree: those origin's branch contains were pushed
      // by an earlier call (also one that died before saving that), and only their receipts are owed. They are a prefix
      // of the lane, ending at T; a push is of the whole lane, so T is H whenever this call may push.
      const k = tip ? heldOf(project, lane, tip) : 0;
      // A lane of contained tasks only (DH-2199) pushes nothing: its tasks are verified on its start commit.
      const pushed = k > 0, merges = pushed ? lane.steps.slice(0, k) : lane.steps, T = merges.at(-1)?.merge ?? H;
      const contained = containedOf(lane), noPush = !lane.steps.length;
      // Every task the lane verifies: its merges, then its contained tasks.
      const steps = [...merges, ...contained], ids = steps.map((s) => s.task);
      // The ledger commit the latest read saw: reads run one after another, so it is the newest any of them saw. Each
      // validation round fetches once, with its first read, and its other reads (show and integration-check) use that
      // fetch (DH-1770).
      let newest = null, fetchNext = true;
      const readLedgerOf = (args) => { const r = (fetchNext ? fresh : fetched)(project, args); fetchNext = false; newest = r.ledger; return r; };
      // The authority rule of hornbook-integrate, read from the ledger now and before anything is written.
      const readShow = (s) => {
        const show = readLedgerOf(['show', s.task, '--json']);
        if (!(show.roles ? [...show.roles.coordinator.actors, ...show.roles.po.actors] : [show.meta.coordinator, show.meta.po, ...(show.coordinators ?? [])]).includes(actor)) throw new Error(`${actor} is not the ${leadsText(show)} of ${s.task}; nothing is pushed or recorded`);
        return show;
      };
      if (!pushed && !lane.recorded) requireLaneHead(project, lane);
      phase(`reading ${counted(steps.length, 'task')}; if this call is cut off, run the same command again and it goes on where it stopped`);
      const shows = steps.map(readShow);
      if (lane.recorded) return landed(project, lane, [`lane ${lane.id} was landed and recorded before; only its cleanup was left`], actor);
      // Only the steps being landed are read: a later merge origin does not hold may have been pruned.
      merges.forEach((s, i) => {
        if (s.base !== (i ? merges[i - 1].merge : lane.base) || out(project, 'rev-list', '--parents', '-n', '1', s.merge) !== `${s.merge} ${s.base} ${sideOf(s)}`) {
          throw new Error(`${s.task}: its merge ${short(s.merge)} is not the lane's next commit with the task branch head ${short(sideOf(s))} as second parent; remove the lane with hb lane drop and build it again`);
        }
      });
      for (const c of contained) {
        if (out(project, 'rev-list', '--parents', '-n', '1', c.merge).split(' ')[1] !== c.base || !isAncestor(project, c.merge, lane.base)) {
          throw new Error(`${c.task}: its commit ${short(c.merge)} is not on the lane start ${short(lane.base)} with ${short(c.base)} as first parent; remove the lane with hb lane drop and build it again`);
        }
      }
      if (tip) note(project, lane, tip, k, lines);
      // A lane with no merge lands also after origin moved on, as long as origin still holds its start commit.
      if (noPush && tip && !isAncestor(project, lane.base, tip)) throw new Error(`${on(lane)} at ${short(tip)} does not contain the lane start ${short(lane.base)}; nothing is recorded. Remove the lane with hb lane drop and build it again`);
      if (!pushed && !noPush && tip !== lane.base) throw new Error(`${on(lane)} is at ${short(tip)}, the lane starts at ${short(lane.base)}; nothing is pushed or recorded. ${REFRESH_ADVICE}`);
      // A push is checked as a first landing is: the lane worktree is the lane, and the pass is valid now. Nothing of the
      // lane is on origin before it, so what an earlier landing left unrecorded or gave up no longer applies.
      if (!pushed) {
        sound(lane, project, lines);
        if (lane.partial || lane.givenUp?.length) { Object.assign(lane, { partial: null, givenUp: [] }); save(project, lane); }
      }
      const at = T === H ? `the lane head ${short(H)}` : `${short(T)}, the last lane commit ${on(lane)} holds`;
      const release = readActive(project).release, result = lane.result;
      if (!result || result.head !== T) throw new Error(`the checks have not run on ${at}; run hb lane check`);
      const stale = result.release !== release ? `the active release changed to ${release} since the checks ran on ${result.release}; run hb lane check again`
        : !lanePass(project, lane, T, release, landingExecution(project, release))
          ? fromBuild(result) ? `the passed checks of build ${result.records[0].sourceRun} no longer prove ${at}; nothing is pushed or recorded; run hb lane check`
            : `the checks did not pass on ${at}, the release's check commands or environment omissions changed, the \`node\` on PATH or the check time limit changed, or a retained log no longer matches its record; run hb lane check` : null;
      if (stale) {
        // Origin holds the head now, and this lane's own push proof names it: the pass that push stood on (checked
        // under this lock before it) stays the evidence, so a release or a retained log changed later asks for no new run.
        const passed = result.records.length === Object.keys(result.checks).length && result.records.every((c) => c.exitCode === 0);
        if (!(pushed && T === H && lane.pushed === H && lane.pushProof?.to === H && lane.pushProof.run === lane.id && passed)) throw new Error(stale);
        lines.push(`the receipts keep the pass of ${short(H)} under ${result.release} that the push stood on; the checks are not run again`);
      }
      // A push whose record was lost (the process died in between) is noted, so the head is still found once the branch moves on.
      if (pushed && T === H && lane.pushed !== H) { lane.pushed = H; save(project, lane); }
      // The project's integration allow list, read at origin's tip now, names the actor on every path, also when only
      // receipts are owed: record-batch checks the ledger roles, not integration.allow.
      const allowed = permission(project, tip, lane.integration, actor);
      if (!allowed.ok) throw new Error(`${allowed.reason}; nothing is ${pushed ? 'recorded' : 'pushed or recorded'}`);
      // DH-2383: a lane about to push is checked for unlisted commit addresses and private material it adds.
      if (!pushed && !noPush) {
        const privacy = landingPrivacy(project, tip, lane.base, H);
        // DH-2388: the result stays on the lane for hb lane status; a pass is saved with the push's own save.
        if (privacy.lines.length) lane.privacy = { head: H, ok: privacy.ok, lines: privacy.lines };
        if (!privacy.ok) {
          save(project, lane);
          throw new Error(`the privacy check refused the lane, nothing is pushed or recorded:\n${privacy.lines.join('\n')}`);
        }
        lines.push(...privacy.lines);
      }
      // After the push a task that already holds this lane's verify receipt, or that was given up, is done: nothing is
      // recorded for it twice.
      const givenUp = new Set((lane.givenUp ?? []).map((g) => g.task));
      // A contained task's receipt is read on every land, pushed or not, so a land after a recorded write ends cleanly.
      const held = steps.map((s, i) => (i >= merges.length ? holds(project, lane, s) : pushed && (givenUp.has(s.task) || holds(project, lane, s))));
      // Reads taken at different ledger commits stand together when only other tasks' records moved between them
      // (DH-1699): only a task whose own records moved is read again, in at most 5 rounds with a growing wait. A fence
      // push lost to unrelated writes is built again on the new tip without new reads, up to the limit for those.
      const ranges = steps.map(() => null);
      let owed, left = [], again = steps.map((_, i) => i), round = 0, lost = 0, pushing = false;
      for (;;) {
        owed = steps.map((s, i) => ({ s, i, show: shows[i] })).filter(({ i }) => !held[i]);
        const faults = owed.map(({ s, show, show: { derived: d } }) => (d.stage !== 'VERIFY' ? `${s.task} is at ${d.stage}, not VERIFY${!pushed && ordinaryPumpLane(lane) ? '; remove the lane with hb lane drop and build it again' : ''}`
          : integrationOf(show) !== lane.integration ? `${s.task} integrates into ${integrationOf(show)}, not ${lane.integration}`
            : d.reviewedHead !== s.reviewedHead ? `${s.task}: its reviewed head is now ${short(d.reviewedHead)}, the lane merged ${short(s.reviewedHead)}${pushed ? '' : '; remove the lane with hb lane drop and build it again'}`
              : d.fastLane && !d.fastLane.eligible ? `${s.task}: ${fastLaneWhy(d.fastLane)}`
                // DH-2999: the pump prepared this lane before its yes, so the push itself asks for one to exactly this commit.
                : !waitsForYes(lane) ? null : d.condition === 'PAUSED' ? `${s.task} is paused`
                  : d.landYes?.commit !== s.reviewedHead ? `${s.task} has no yes from its coordinator for the reviewed commit ${short(s.reviewedHead)}${d.landYesTakenBack ? ` (it was taken back: ${d.landYesTakenBack.reason})` : ''}, nothing is pushed: ${yesCommand([{ id: s.task, reviewedHead: s.reviewedHead, coordinator: show.meta?.coordinator }])}` : null));
        if (!pushed && faults.some(Boolean)) throw new Error(faults.find(Boolean));
        const back = !pushed && ordinaryPumpLane(lane) ? takenBackOf(owed.map(({ s, show }) => ({ s, d: show.derived }))) : [];
        if (back.length) throw new Error(`${takenBackText(back)}; nothing is pushed: ${takenBackWays(yesCommand(back))}`);
        owed.forEach(({ s, i }, k) => {
          if (again.includes(i)) ranges[i] = faults[k] ? null : readLedgerOf(['integration-check', s.task, '--base', s.base, '--head', s.merge, '--json']);
        });
        const why = owed.map(({ s, i }, k) => faults[k] ?? (ranges[i].ok ? null : `${s.task}: ${ranges[i].problems.join('; ')}${ranges[i].problems.some((p) => p.includes('has no recheck'))
          ? `. Its merge commit ${s.merge} needs an independent recheck, recorded by the reviewer: ${recheckRoute(s)}. Material: ${materialOf(project, lane, s.task)}` : ''}`));
        if (!pushed && why.some(Boolean)) throw new Error(`the ledger does not accept the batch, nothing is pushed: ${why.filter(Boolean).join(' | ')}`);
        const ledger = newest, moves = new Map();
        const ownMove = (from, id) => {
          if (!moves.has(`${from} ${id}`)) moves.set(`${from} ${id}`, ledgerMoves(project, from, ledger, [id]));
          return moves.get(`${from} ${id}`);
        };
        let last = null;
        again = steps.map((s, i) => i).filter((i) => [shows[i].ledger, ranges[i]?.ledger].some((from) => {
          const m = from && from !== ledger && ownMove(from, steps[i].task);
          if (m?.own) last = m.last;
          return m?.own;
        }));
        if (again.length) {
          if (++round >= 5) throw new Error(`the ledger kept changing the records of ${again.map((i) => steps[i].task).join(' ')} during validation, last by ${last}; nothing is pushed or recorded; run hb lane land again`);
          pause(raceWait(round - 1));
          fetchNext = true;
          for (const i of again) shows[i] = readShow(steps[i]);
          continue;
        }
        if (pushed || noPush) {
          // The head is on origin already: a task that cannot take its receipt now does not hold back the others.
          left = why.map((w, k) => w && { task: owed[k].s.task, why: w }).filter(Boolean);
          owed = owed.filter((_, k) => !why[k]);
          break;
        }
        const nonce = randomBytes(8).toString('hex');
        const { fence } = fresh(project, ['integration-fence', '--base', ledger, '--attempt', nonce, '--json']);
        if (result.reportBase && (readActive(project).release !== release || !reportProof(project, lane, H, release, closedLanes, true))) {
          throw new Error('the report evidence changed before push; run hb lane check again');
        }
        // Said once: a push lost to other ledger writes is tried again.
        if (!pushing) phase(`pushing ${short(H)} to ${lane.integration}`);
        pushing = true;
        const sent = push(project, { integration: lane.integration, target: lane.base }, H, lane.id, nonce, fence, ledger, route);
        if (sent.proof) {
          // Test hook, like HB_TEST_INTEGRATE_CRASH: the process dies between the push and the save of its record.
          if (process.env.HB_TEST_LANE_FAIL === 'after-push') throw new Error('stopped by HB_TEST_LANE_FAIL');
          Object.assign(lane, { pushed: H, pushProof: sent.proof });
          save(project, lane);
          phase(`pushed ${H} to ${lane.integration}`);
          lines.push(`pushed ${short(H)} to ${lane.integration}`);
          break;
        }
        if (!sent.ledgerRace) throw new Error(`the push was refused, nothing is recorded: ${sent.ambiguous ?? sent.error}`);
        // The next round compares every read with the new tip: a change of a lane task's records is read again there.
        newest = fetchLedger(project, route);
        const m = ledgerMoves(project, ledger, newest, ids);
        if (!m.own) {
          if (++lost >= UNRELATED_ATTEMPTS) throw new Error(`the fenced push lost to other ledger writes ${lost} times, last to ${m.last}; nothing is pushed or recorded; run hb lane land again`);
          pause(raceWait(lost - 1));
        }
      }
      const after = targetTip(project, lane.integration, route);
      if (!after || !isAncestor(project, T, after)) throw new Error(`${on(lane)} at ${short(after)} does not contain the lane commit ${T}; nothing is recorded`);
      if (owed.length) {
        phase(`recording ${counted(owed.length, 'receipt')}`);
        const receipts = owed.map(({ s }) => ({
          task: s.task, type: 'verify', node: 'host', run: lane.id, actor: actorOf(actor, lane.id), role: 'coordinator',
          integration: lane.integration, integrated: T, reviewedHead: s.reviewedHead, range: { base: s.base, head: s.merge }, checks: result.records, batch: ids,
          ...(result.reportBase && { reportBase: result.reportBase }),
        }));
        // The batch names the facts checked above; record-batch refuses it, inside the ledger's own write, if any has moved.
        const expect = Object.fromEntries(owed.map(({ s, show }) => [s.task, { version: show.version, batchBaseline: show.derived.batchBaseline, reviewedHead: show.derived.reviewedHead }]));
        const batch = path.join(folder(project, lane), 'receipts.batch.json');
        fs.writeFileSync(batch, `${JSON.stringify({ message: `Record lane ${lane.id} for ${owed.map(({ s }) => s.task).join(', ')}`, expect, receipts }, null, 2)}\n`);
        if (process.env.HB_TEST_LANE_FAIL === 'before-record') throw new Error('stopped by HB_TEST_LANE_FAIL');
        // The receipts go to the ledger of the route the lane pushed to.
        routeOf(project, lane);
        try { taskScript(project, ['record-batch', '--file', batch, '--as', actor, '--json']); } catch (e) {
          throw new Error(`no verify receipt was recorded (${e.message.trim()}); ${lane.integration} already holds ${short(T)}; settle what the ledger names and run hb lane land again`);
        }
      }
      if (left.length) {
        lane.partial = { at: now(), left };
        save(project, lane);
        const recorded = owed.map(({ s }) => s.task);
        lines.push(...left.map((l) => `${l.why}; ${lane.integration} holds its merge without a verify receipt of this lane`),
          `${recorded.length ? `recorded the verify receipts of ${recorded.join(' ')}` : 'no further receipt could be recorded'}; ${left.map((l) => l.task).join(' ')} ${left.length === 1 ? 'has' : 'have'} none`,
          `next: settle what is named (a recheck, for example) and run hb lane land --as ${actor} again to record the rest, or give a task's receipt up with hb lane drop --give-up <task> --as ${actor}, which prints what the ledger then needs; the lane stays until each is recorded or given up`);
        return { ok: false, lane: lane.id, integration: lane.integration, integrated: T, tasks: ids, recorded, left, lines };
      }
      // Recorded before the cleanup: from here nothing asks for another land.
      lane.landedSteps = merges.length;
      if (process.env.HB_TEST_LANE_FAIL === 'after-receipts') throw new Error('stopped by HB_TEST_LANE_FAIL');
      lane.recorded = now();
      save(project, lane);
      return landed(project, lane, lines, actor);
    }));
  });
}

// A lane check's attempt record (DH-1546): `live` while its owner is alive and still the same process (a pid whose
// identity cannot be read counts, as for a filing claim), `interrupted` once it is not and no result came after it, and
// null for no record or one whose head is no step merge of this lane.
function attemptOf(lane) {
  const c = lane.checking, r = lane.result;
  if (!c || !(lane.steps.some((s) => s.merge === c.head) || c.head === head(lane)) || (r?.head === c.head && !(r.at < c.at))) return null;
  return liveOwner({ pid: c.pid, identity: c.identity, start: c.identity }) ? 'live' : 'interrupted';
}

// The recheck line of a merge whose patch differs (DH-1769): the ledger's code recheck of that exact merge commit, read
// without a fetch, or what land still needs. An unreadable ledger keeps the need, as before. Only the line changes: land
// itself still applies the ledger's full gate (an independent reviewer, adjudicated findings).
function recheckLine(project, lane, s) {
  let found = null;
  try {
    const { ledger, history } = taskScript(project, ['history', '--task', s.task, '--json', '--no-fetch']);
    found = history.filter((h) => h.type === 'recheck').reverse()
      .find((h) => { const r = JSON.parse(out(project, 'show', `${ledger}:${h.receipt}`)); return r.subject === 'code' && r.head === s.merge; });
  } catch { /* the ledger cannot be read here: the need stays named */ }
  return found ? `    the recheck of the merge commit ${s.merge} is recorded on the ledger: ${found.receipt} by ${found.actor?.id ?? 'unknown'}`
    : `    land needs an independent recheck of the merge commit ${s.merge} on the ledger; material ${materialOf(project, lane, s.task)}`;
}

// What the lane holds, the next step and the stage hb brief names, since when: laneStatus's object without its lines.
// It reads the state only and starts no process. `rows` are the project's task rows, for the yes an early landing (DH-2999) still lacks;
// The last argument gives the tasks holding up a checked pump lane.
function stateOf(lane, clock = Date.now(), rows = null, { back = [], moved, hasReceipts } = {}) {
  const H = head(lane), r = lane.result;
  // The checks ran on the lane head, or on the last lane commit origin held when they ran (a pushed prefix).
  // A lane of contained tasks only is checked at its start commit, its head (DH-2199).
  const ran = !!r && (lane.steps.some((s) => s.merge === r.head) || r.head === H), prefix = ran && r.head !== H;
  const attempt = attemptOf(lane), c = attempt && lane.checking;
  const checking = c ? { head: c.head, pid: c.pid, at: c.at, ...(c.early && { early: true, release: c.release, identity: c.identity }) } : null;
  const checks = attempt === 'live' ? 'checking' : attempt ? 'interrupted' : !ran ? 'not run on this head' : r.records.length === Object.keys(r.checks).length && r.records.every((c) => c.exitCode === 0) ? 'passed' : 'failed';
  const conflicts = lane.conflicts ?? [], loadSensitive = ran ? loadSensitiveOf(r.records) : [];
  const next = (waitsForYes(lane) && ['checking', 'passed'].includes(checks) && earlyNext(lane, checks, c, rows)) || (lane.recorded ? 'hb lane drop (the lane is landed and recorded; only its worktree and state are left)'
    : lane.partial ? `hb lane land --as <coordinator> once what it named for ${lane.partial.left.map((l) => l.task).join(' ')} is settled, or hb lane drop --give-up <task> --as <coordinator> for each`
      : lane.pushed ? 'hb lane land --as <coordinator> (the head is pushed; the receipts are owed; with a stale pass, hb lane check first), or hb lane drop --give-up <task> --as <coordinator>'
        : !holdsTask(lane) ? (conflicts.length ? conflictRoute(lane) : takesNoOther(lane) ? 'hb lane drop once no hb lane prep is running (no task joined the lane, and it takes no other task)' : 'hb lane prep <task>... (if no other task is to join it, remove it with hb lane drop)')
          : checks === 'checking' ? `wait for the lane check pid ${c.pid} on ${short(c.head)}, started ${c.at}, with hb watch --as <you>; it records its result itself (hb lane status shows it)`
          : checks === 'interrupted' ? `hb lane check (the check pid ${c.pid} on ${short(c.head)}, started ${c.at}, stopped without a result)`
          : hasReceipts ? 'hb lane land --as <coordinator> (the ledger holds receipts of this lane, finish its record)'
          : moved ? `hb lane drop (${moved.why}, so this landing cannot land)`
          : checks === 'passed' ? (back.length ? `${takenBackText(back)}: ${takenBackWays(yesCommand(back))}` : 'hb lane land --as <coordinator>')
          : checks === 'failed' && r.timedOut ? timeLimitNext(lane, r)
          : checks === 'failed' && !lane.steps.length ? `${on(lane)} itself fails its checks at the lane start ${short(lane.base)}, as the lane holds contained tasks only: hb lane drop, and a repair task for ${lane.integration}`
          : checks === 'failed' ? (prefix || r.onOrigin ? `fix the cause and run hb lane check again, or hb lane drop --give-up <task> --as <coordinator> for each task whose merge ${remoteOf(lane)} holds` : lane.steps.length === 1 ? singletonFailureAdvice(lane.steps[0].task) : failedTaskOf(r.failedTest) ? `hb lane split ${r.failedTest.task} (the failed test points to it; it is excluded and waits for a later lane)` : 'hb lane split [<task>...] (named tasks are excluded and wait for a later lane; no names keeps the first half, rounded up)' + (r.broken && !r.broken.searched ? failsAlone(r, true) : '')) : 'hb lane check');
  // The lane records no push time: a pushed lane is dated by the checks that allowed the push.
  const [stage, since] = lane.recorded ? ['landed', r?.at] : lane.partial ? ['landed in part', lane.partial.at] : lane.pushed ? ['pushed', r?.at]
    : !holdsTask(lane) ? ['empty', lane.at] : checks === 'checking' ? ['checking', checking.at] : checks === 'interrupted' ? ['check interrupted', checking.at]
      : checks === 'passed' ? ['checks passed', r.at] : checks === 'failed' ? ['checks failed', r.at] : ['prepared', lane.at];
  return {
    ...(hasReceipts && { hasReceipts }),
    lane: lane.id, integration: lane.integration, base: lane.base, head: H, worktree: lane.worktree, steps: lane.steps, contained: containedOf(lane), conflicts, selection: selectionOf(lane), checks, checking, loadSensitive, pushed: lane.pushed, partial: lane.partial ?? null, recorded: lane.recorded ?? null, mergeSuffix: lane.mergeSuffix ?? null, preparedBy: lane.preparedBy ?? null, ...(lane.beforeYes && { beforeYes: true, checkedRelease: ran ? r.release : null, ...(ran && r.failure && { failure: r.failure }) }), next,
    progress: checkProgress(checks, c || (ran ? r : null), clock),
    stage, since: since ?? null,
  };
}

// DH-3133: the steps whose yes was taken back, as rows for yesCommand; `d` is the task's derived state.
const takenBackOf = (steps) => steps.filter(({ s, d }) => d.landYesTakenBack?.commit === s.reviewedHead)
  .map(({ s, d }) => ({ id: s.task, reviewedHead: s.reviewedHead, coordinator: d.roles?.coordinator?.holder, reason: d.landYesTakenBack.reason }));
const takenBackText = (rows) => `the yes was taken back for ${rows.map((r) => `${r.id} (${r.reason})`).join(', ')}`;

// Those of an ordinary landing of the pump whose check has passed, for its next step. Where the ledger cannot be read
// there are none: hb lane land reads it again itself and pushes nothing then.
function takenBackIn(project, lane) {
  if (!ordinaryPumpLane(lane) || !holdsTask(lane) || stateOf(lane).checks !== 'passed') return {};
  try {
    if (receiptWritten(project, lane)) return { hasReceipts: true };
    const steps = [...lane.steps, ...containedOf(lane)];
    const read = steps.map((s) => ({ s, d: taskScript(project, ['status', s.task, '--json', '--no-fetch']) }));
    const verifying = read.filter(({ d }) => d.stage === 'VERIFY').map(({ s, d }) => ({ id: s.task, reviewedHead: d.reviewedHead }));
    return { moved: landingOver(steps, verifying)[0], back: takenBackOf(read) };
  } catch { return {}; }
}

// The next step of an early landing whose check runs or has passed; null once every task has its yes, as for any lane then.
function earlyNext(lane, checks, c, rows) {
  const { gone, missing } = rows ? earlyTasks([...lane.steps, ...containedOf(lane)], rows.filter((r) => r.stage === 'VERIFY')) : { gone: null, missing: null };
  if (gone) return `hb lane drop (${gone}, so this landing cannot land; a running hb pump --land drops it itself)`;
  if (missing && !missing.length) return null;
  return `${checks === 'passed' ? 'its check has passed' : `its check runs since ${c.at} (pid ${c.pid})`} and ${missing ? yesMissing(missing) : "it still needs its coordinator's yes for each task; hb lane status names the missing ones"}; a running hb pump --land then lands it${checks === 'passed' ? '' : ' once the check has passed'}`;
}

// DH-1775: read only, without a fetch and starting no process: everything laneStatus returns except its lines, with the
// stage laneWaiting names and since when; { lane: null } with no open lane. hb ui's landing page draws it.
export function laneState(project, clock) {
  const lane = readJson(stateFile(project), null);
  return lane ? stateOf(lane, clock) : { lane: null };
}

// DH-2690: what an open or closed lane that stands at failed checks keeps of the failure, { file, task, uncertain }; null
// for any other lane and for an older record.
export const failedTestOf = (lane) => (lane?.result?.failedTest && stateOf(lane).checks === 'failed' ? lane.result.failedTest : null);
// DH-2977: the same for why it failed, { case, message, output } (failureReason and the path of the whole output).
export const failedReasonOf = (lane) => (lane?.result?.failedReason && stateOf(lane).checks === 'failed' ? lane.result.failedReason : null);
// DH-3142: every file such a lane's check names, as brokenOf gives them.
export const brokenFilesOf = (lane) => (failedTestOf(lane) ? brokenOf(lane.result) : null);
// The task a failedTest points to without doubt, or null.
export const failedTaskOf = (failed) => (failed?.task && !failed.uncertain ? failed.task : null);
// DH-2909: the check whose silence failed the lane's last checks, with its `quiet`, or null.
export const quietCheckOf = (lane) => (lane?.result?.timedOut?.quiet && stateOf(lane).checks === 'failed' ? lane.result.timedOut : null);

// The lines a lane's last check stored (DH-2222), under one heading naming its head and time; none for an older record.
const checkLinesOf = (r) => r?.lines ?? [];
const checkBlock = (r) => (checkLinesOf(r).length ? [`last check on ${short(r.head)} at ${r.at}:`, ...r.lines.map((l) => `  ${l}`)] : []);
// The failed case, the first lines it said (else the check's last ones) and where the rest is.
function reasonLines(lane) {
  const reason = failedReasonOf(lane);
  if (!reason) return [];
  return [reason.case === null ? 'last output of the failed check:' : `failed case: ${reason.case}`,
    ...shortReason({ ...reason, message: reason.message.replace(/\n\s*(?=\n)/g, '') }, 3, 500).split('\n').filter(Boolean).map((l) => `  ${l}`), `  full output: ${reason.output}`];
}

// The rows that name the yes an early landing lacks; null for another lane, and where they cannot be read, so the next step names no task.
function yesRows(project, lane) {
  try { return waitsForYes(lane) ? taskScript(project, ['list', '--status', 'VERIFY', '--json', '--no-fetch']).tasks : null; } catch { return null; }
}

// Read only, and without a fetch: what the lane holds and the next step. With no open lane, the most recently closed
// lane and what its check said.
export function laneStatus(project) {
  const lane = readJson(stateFile(project), null);
  if (!lane) {
    const l = closedLanes(project).filter((x) => typeof x?.closed === 'string').reduce((a, b) => (!a || b.closed > a.closed ? b : a), null);
    const last = l && { lane: l.id, outcome: l.outcome, closed: l.closed, selection: selectionOf(l), checkLines: checkLinesOf(l.result), ...(l.privacy?.lines?.length ? { privacy: l.privacy.lines } : {}) };
    return { lane: null, lines: ['no lane; start one with: hb lane prep <task>...', ...(l ? [`last closed lane ${l.id}: ${l.outcome} at ${l.closed}`, ...(last.privacy ?? []), ...selectionLines(l), ...checkBlock(l.result), ...reasonLines(l)] : [])], last };
  }
  const { stage, since, ...state } = stateOf(lane, undefined, yesRows(project, lane), takenBackIn(project, lane));
  const { head: H, conflicts, checks, checking: c, loadSensitive, next } = state, r = lane.result;
  const prefix = !!r && lane.steps.some((s) => s.merge === r.head) && r.head !== H;
  const contained = containedOf(lane);
  // Only a running check has them; a record of an older release has none.
  const commands = checks === 'checking' && lane.checking.commands ? checkCommands(lane.checking.commands, () => closedLanes(project), Date.now()) : [];
  return {
    ...state,
    ...(commands.length && { commands }),
    checkLines: checkLinesOf(r),
    lines: [
      `lane ${lane.id} for ${lane.integration}: from ${short(lane.base)} to ${short(H)}; worktree ${lane.worktree}`,
      suffixLine(lane.mergeSuffix),
      ...lane.steps.flatMap((s) => [`  ${s.task}: merge ${short(s.merge)}, ${s.how}; the patch ${s.samePatch ? 'is the reviewed one' : 'differs from the reviewed one'}`,
        ...(s.samePatch ? [] : [recheckLine(project, lane, s)])]),
      ...contained.flatMap((s) => [`  ${s.task}: contained, on ${lane.integration} through ${short(s.merge)}; the patch ${s.samePatch ? 'is the reviewed one' : 'differs from the reviewed one'}`,
        ...(s.samePatch ? [] : [recheckLine(project, lane, s)])]),
      ...(contained.length ? [`tasks: ${lane.steps.length} merged, ${contained.length} contained`] : []),
      ...conflicts.map((c) => `  ${c.task}: left out, ${c.files.join(' ')} conflict; hand-off for its claimant: ${c.record}`),
      ...(lane.partial ? lane.partial.left.map((l) => `  ${l.task}: no verify receipt: ${l.why}`) : []),
      ...(lane.givenUp ?? []).map((g) => `  ${g.task}: its receipt was given up by ${g.by}`),
      ...selectionLines(lane, checks === 'checking'),
      `checks: ${checks}${c ? ` by pid ${c.pid} on ${short(c.head)} since ${c.at}${checks === 'checking' ? '' : '; its process is gone and recorded no result'}` : prefix ? ` on ${short(r.head)}, the last lane commit ${on(lane)} held when they ran` : ''}`,
      ...(state.progress ? [[`check phase: ${state.progress.phase}`, ...phaseTimes(state.progress).map(([name, ms]) => `${name} ${ms} ms`)].join(', ')] : []),
      ...commands.map((x) => `  ${x.line}`),
      ...checkBlock(r).map((line) => next.startsWith('hb lane drop') && ordinaryPumpLane(lane)
        ? line.replace(/; next: hb lane land --as <coordinator>$/, '') : line),
      ...(loadSensitive.length ? [loadSensitiveLine(loadSensitive)] : []),
      ...(lane.privacy?.ok === false && lane.privacy.head === H ? [`privacy check refused the lane on ${short(H)}:`, ...lane.privacy.lines.map((l) => `  ${l}`)] : []),
      ...reasonLines(lane),
      `next: ${next}`,
    ],
  };
}

// Read only, and without a fetch: what waits for the coordinator here, the open lane's stage since when it was reached
// and every refused landing whose task has no finished one. hb brief and hb report show both.
// The tasks a lane landed and recorded, from local records only: the open lane once recorded and each closed lane with
// outcome `landed`, its steps up to landedSteps, without a given-up step. An unreadable lane.json counts as nothing.
// The lane.json of each closed lane; an unreadable one is null.
export function closedLanes(project) {
  if (!exists(home(project))) return [];
  return fs.readdirSync(home(project), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => {
    try { return readJson(path.join(home(project), d.name, 'lane.json'), null); } catch { return null; }
  });
}

// When each closed lane landed (DH-1459): the delivery retrospective counts them as landed lanes.
export const landedLaneTimes = (project) => closedLanes(project).filter((l) => l?.outcome === 'landed' && typeof l.closed === 'string').map((l) => l.closed);

function laneLanded(project, state) {
  return new Set([...closedLanes(project).filter((l) => l?.outcome === 'landed'), ...(state?.recorded ? [state] : [])].flatMap(landedTasks));
}

// The conflicts hb pump repairs, read in every cycle (DH-1365, DH-1849): [{ task, at, landed?, files?, reviewedHead? }], the newest per task no older than windowMs,
// from the closed lanes whose conflicts the live pump acts on: landed ones, and dropped ones no task joined.
export function closedLaneConflicts(project, { now = Date.now(), windowMs = 24 * 60 * 60 * 1000 } = {}) {
  const newest = new Map();
  for (const l of closedLanes(project)) {
    if (!(l?.outcome === 'landed' || (l?.outcome === 'dropped' && !l.steps?.length))) continue;
    for (const c of Array.isArray(l.conflicts) ? l.conflicts : []) {
      const t = Date.parse(c?.at);
      if (typeof c?.task === 'string' && now - t <= windowMs && !(Date.parse(newest.get(c.task)?.at) >= t)) {
        // DH-1856: a landed lane's conflict carries its landing time, so a pump under pump.release can wait for the release after it.
        // DH-1897: and the files the lane recorded for it, so only a clash in a file a release writes waits for the release.
        newest.set(c.task, {
          task: c.task, at: c.at,
          ...(l.outcome === 'landed' && typeof l.closed === 'string' && { landed: l.closed }),
          ...(Array.isArray(c.files) && { files: c.files.map(String) }),
          ...(c.reviewedHead && { reviewedHead: c.reviewedHead }), // of an early landing only (DH-3013)
        });
      }
    }
  }
  return [...newest.values()];
}

// The open lane's conflicts the pump repairs at once when marked withIntegration (DH-1849): [{ task, at, withIntegration, reviewedHead? }].
// An unreadable state counts as none.
export function openLaneConflicts(project) {
  let open = null;
  try { open = readJson(stateFile(project), null); } catch { /* an unreadable state counts as none */ }
  return (Array.isArray(open?.conflicts) ? open.conflicts : []).filter((c) => typeof c?.task === 'string')
    .map((c) => ({ task: c.task, at: c.at ?? null, withIntegration: c.withIntegration === true, ...(c.reviewedHead && { reviewedHead: c.reviewedHead }) }));
}

// DH-1775: the recorded conflicts hb ui's Tasks board marks on VERIFY cards (DH-2276): [{ task, files, at }], newest per task, from the open
// lane's state (no window) and from every closed lane's record whatever its outcome, there only while the conflict's own
// `at` is within windowMs of now. An unreadable file counts as nothing; nothing is fetched or run.
export function laneConflicts(project, { now = Date.now(), windowMs = 24 * 60 * 60 * 1000 } = {}) {
  let open = null;
  try { open = readJson(stateFile(project), null); } catch { /* an unreadable state counts as nothing */ }
  const newest = new Map();
  const add = (lane, windowed) => {
    for (const c of Array.isArray(lane?.conflicts) ? lane.conflicts : []) {
      const t = Date.parse(c?.at);
      if (typeof c?.task !== 'string' || !Array.isArray(c.files) || (windowed && !(now - t <= windowMs)) || newest.get(c.task)?.t >= t) continue;
      newest.set(c.task, { task: c.task, files: c.files.map(String), at: c.at ?? null, t });
    }
  };
  add(open, false);
  for (const l of closedLanes(project)) add(l, true);
  return [...newest.values()].map(({ t, ...c }) => c);
}

// `rows`: the project's task rows where the caller has read them, for the yes an early landing lacks.
export function laneWaiting(project, all = journals(project), rows = null) {
  const state = readJson(stateFile(project), null);
  const done = new Set([...all.filter(({ j }) => j.phase === 'done').map(({ j }) => j.task), ...laneLanded(project, state)]);
  const refused = all.filter(({ j }) => j.phase === 'refused' && !done.has(j.task))
    .map(({ file, j }) => ({ task: j.task ?? null, code: j.refusal?.code ?? null, kind: j.refusal?.kind ?? null, since: j.refusal?.at ?? null, file }));
  if (!state) return { lane: null, refused };
  const { stage, since, next } = stateOf(state, undefined, rows ?? yesRows(project, state), takenBackIn(project, state));
  return { lane: { id: state.id, stage, since, next }, refused };
}

// Removes a lane none of whose commits origin holds, a lane whose every task with a merge on origin holds its receipt or
// was given up, or what a landed and recorded lane left. Nothing outside this machine changes. `droppedBy` stays in an early
// landing's record (DH-2999): one a person dropped is not prepared again at once.
function drop(project, lane, { giveUp = null, actor = null, droppedBy = null } = {}) {
  if (lane.recorded) {
    close(project, lane, 'landed');
    return { ok: true, lane: lane.id, lines: [`lane ${lane.id} was landed and recorded; its worktree and state are removed. Its record stays in ${folder(project, lane)}`] };
  }
  const lines = [];
  return keepLines(lines, () => {
    if (giveUp) return giveUpTask(project, lane, giveUp, actor, lines);
    const { k, owed } = owedOf(project, lane, lines);
    if (owed.length) throw new Error(`${on(lane)} holds the merge of ${owed.join(' ')} without a verify receipt of this lane; record ${owed.length === 1 ? 'it' : 'them'} with hb lane land --as <coordinator>, or give each up with hb lane drop --give-up <task> --as <coordinator>`);
    if (k) {
      close(project, lane, 'landed in part');
      return { ok: true, lane: lane.id, lines: [...lines, `lane ${lane.id} ends: every task whose merge ${remoteOf(lane)} holds has its receipt or was given up. Its record stays in ${folder(project, lane)}`] };
    }
    close(project, { ...lane, ...(lane.beforeYes && droppedBy && { droppedBy }) }, 'dropped');
    return { ok: true, lane: lane.id, lines: [...lines, `lane ${lane.id} removed; no commit of it is on ${remoteOf(lane)}. Its record stays in ${folder(project, lane)}`] };
  });
}
export const laneDrop = (project, { beforeYes = false, ...opts } = {}) => locked(project, () => drop(project, forAction(project), { ...opts, ...(beforeYes && { droppedBy: 'pump' }) }));

// What the lane owes, always read from origin now (never from what an earlier landing noted): each of the first k
// steps, those origin holds, that holds no receipt of this lane and was not given up.
function owedOf(project, lane, lines) {
  const k = lane.steps.length ? onOrigin(project, lane, lines).k : 0;
  const given = new Set((lane.givenUp ?? []).map((g) => g.task));
  return { k, owed: lane.steps.slice(0, k).filter((s) => !given.has(s.task) && !holds(project, lane, s)).map((s) => s.task) };
}

// Gives up the receipt a lane owes one task whose merge origin holds: one line in the lane's state, and what the
// coordinator must do for that task on the ledger. The lane ends once no task is owed a receipt.
function giveUpTask(project, lane, task, actor, lines) {
  if (!ACTOR.test(actor ?? '') || actor === 'pool:agents') throw new Error('name who gives the receipt up with --as <host>:<name>');
  const { owed } = owedOf(project, lane, lines);
  if (!owed.includes(task)) throw new Error(`the lane owes no verify receipt to ${task}${owed.length ? `; it owes ${owed.join(' ')}` : ''}`);
  const { meta, coordinators = [], roles } = fresh(project, ['show', task, '--json']);
  if (!(roles ? [...roles.coordinator.actors, ...roles.po.actors] : [meta.coordinator, meta.po, ...coordinators]).includes(actor)) throw new Error(`${actor} is not the ${leadsText({ roles, meta })} of ${task}; nothing is given up`);
  const s = lane.steps.find((x) => x.task === task);
  const why = lane.partial?.left.find((l) => l.task === task)?.why ?? 'its receipt was not recorded';
  lane.givenUp = [...(lane.givenUp ?? []), { task, by: actor, at: now(), why }];
  if (lane.partial) lane.partial.left = lane.partial.left.filter((l) => l.task !== task);
  save(project, lane);
  lines.push(`${task}: its verify receipt from lane ${lane.id} is given up by ${actor}. Its merge ${s.merge} is on ${lane.integration} without one.`,
    `  on the ledger: once ${task} is at VERIFY with the reviewed head ${s.reviewedHead}, run the checks on ${on(lane)} and record its verify with hb task record ${task} verify --file <verify.json> --as <coordinator>, naming "integration":"${lane.integration}", the tested commit as "integrated", "range":{"base":"${s.base}","head":"${s.merge}"}, "reviewedHead":"${s.reviewedHead}" and the checks; with a new reviewed head it is integrated again as usual`);
  const rest = owed.filter((t) => t !== task);
  if (rest.length) return { ok: true, lane: lane.id, lines: [...lines, `the lane still owes ${rest.join(' ')} a receipt`] };
  close(project, lane, 'landed in part');
  return { ok: true, lane: lane.id, lines: [...lines, `lane ${lane.id} ends landed in part; its record stays in ${folder(project, lane)}`] };
}

// Rebuilds a lane that was not pushed without the named tasks (naming every task drops it), or, with none named, with the first half of its tasks
// (for a batch whose checks failed). The tasks left out wait for the next lane. The merges before the first task left out
// are kept, so the rechecks recorded for them still count; the merges after it have a new first parent and are made again.
export function laneSplit(project, without) {
  return locked(project, () => {
    const lane = load(project);
    const pre = [];
    if (lane.recorded) throw new Error('the lane is landed and recorded; nothing is split');
    if (lane.steps.length && onOrigin(project, lane, pre).k) throw new Error([...pre, `${on(lane)} holds commits of the lane; nothing is split`].join('\n'));
    const ids = lane.steps.map((s) => s.task);
    const unknown = without.filter((t) => !ids.includes(t));
    if (unknown.length) throw new Error(`${unknown.join(' ')} ${unknown.length === 1 ? 'is' : 'are'} not on the lane (${ids.join(' ') || 'no task'})`);
    const keep = without.length ? ids.filter((t) => !without.includes(t)) : ids.slice(0, Math.ceil(ids.length / 2));
    if (!keep.length && ids.length) {
      const dropped = drop(project, lane);
      return { steps: [], left: ids, lines: [...pre, ...dropped.lines, `${ids.join(' ')} wait${ids.length === 1 ? 's' : ''} for the next lane: hb lane prep ${ids.join(' ')} once each is ready`] };
    }
    if (!keep.length || keep.length === ids.length) throw new Error(`a split of ${ids.join(' ') || 'no task'} without ${without.join(' ') || 'a named task'} leaves ${keep.length ? 'every task' : 'no task'}; name other tasks, or remove the lane with hb lane drop`);
    const rest = ids.filter((t) => !keep.includes(t));
    const dropped = drop(project, lane, { droppedBy: 'split' });
    const prep = prepare(project, keep, lane.steps, null, null, marksOf(lane));
    carryConflicts(project, lane);
    const [built, then] = prep.steps.length || prep.contained.length ? [`with ${keep.join(' ')}`, 'once this one has landed'] : [`but ${keep.join(' ')} did not join it`, 'after hb lane drop'];
    return { ...prep, left: rest, lines: [...pre, ...dropped.lines, `the lane is built again ${built}; ${rest.join(' ')} wait${rest.length === 1 ? 's' : ''} for the next lane: hb lane prep ${rest.join(' ')} ${then}`, ...prep.lines] };
  });
}

// DH-1891: the conflicts the dropped lane recorded for tasks it never held move to the rebuilt lane as recorded, so the
// pump repairs them once it lands. Its own tasks had none there; the rebuilt lane records only those it keeps.
function carryConflicts(project, lane) {
  const carried = (lane.conflicts ?? []).filter((c) => !lane.steps.some((s) => s.task === c.task));
  if (!carried.length) return;
  const rebuilt = load(project);
  save(project, { ...rebuilt, conflicts: [...(rebuilt.conflicts ?? []), ...carried] });
}

// Rebuilds a lane none of whose commits origin holds on origin's tip, when no commit origin gained since the lane started
// changes a file of the lane's tasks (or of a task it left out on a conflict). The merges are made again as split makes
// them, and the lane has no check result: refresh never carries a pass over. Any refusal leaves the lane as it was.
export function laneRefresh(project) {
  return locked(project, () => {
    const lane = forAction(project);
    if (lane.recorded) throw new Error('the lane is landed and recorded; nothing is refreshed');
    if (leftByConflict(lane)) throw noTask(lane);
    if (lane.mergeSuffix?.source === 'bootstrap') throw new Error(`${BOOTSTRAPPED(lane)}, which a rebuilt lane does not carry; nothing is refreshed. Remove it with hb lane drop, then run hb lane prep ${lane.steps[0]?.task ?? '<task>'} --bootstrap-merge-suffix <text> again`);
    if (!lane.steps.length) throw new Error(holdsTask(lane) ? 'the lane holds only tasks whose work its branch already contains; nothing is refreshed' : `${NO_TASK}, and nothing is refreshed`);
    const pre = [];
    const { tip, k } = onOrigin(project, lane, pre);
    if (k) throw new Error([...pre, `${on(lane)} holds commits of the lane; nothing is refreshed`].join('\n'));
    if (tip === lane.base) return { ok: true, lane: lane.id, head: head(lane), steps: lane.steps, lines: [`${on(lane)} is still at the lane start ${short(tip)}; nothing is refreshed`] };
    if (!isAncestor(project, lane.base, tip)) throw new Error(`${on(lane)} at ${short(tip)} does not descend from the lane's start ${short(lane.base)}; nothing is changed. Remove the lane with hb lane drop and build it again`);
    const g = (...a) => out(project, ...a);
    const names = (text) => text.split('\n').filter(Boolean);
    // Renames count by both names; a task's files are those it changed since it forked from the lane.
    const files = new Set([
      ...lane.steps.flatMap((s) => names(g('diff', '--no-renames', '--name-only', `${g('merge-base', s.base, sideOf(s))}..${sideOf(s)}`))),
      ...(lane.conflicts ?? []).flatMap((c) => c.files),
    ]);
    // Each commit origin gained, with what it changed; a merge lists only the files it changed against every parent (its
    // own resolutions): what each side brought is listed under that side's commits.
    const touching = g('log', '--no-renames', '--cc', '--name-only', '--format=%x00%H %s', `${lane.base}..${tip}`).split('\0').filter(Boolean).map((entry) => {
      const [first, ...rest] = names(entry);
      return { commit: first.slice(0, 40), subject: first.slice(41), files: rest.filter((f) => files.has(f)) };
    }).filter((c) => c.files.length);
    if (touching.length) throw new Error(`${on(lane)} moved from ${short(lane.base)} to ${short(tip)} by commits that change files of the lane's tasks: ${touching.map((c) => `${short(c.commit)} (${c.subject}) changes ${c.files.join(' ')}`).join('; ')}; nothing is changed. Remove the lane with hb lane drop and build it again`);
    const ids = lane.steps.map((s) => s.task);
    const dropped = drop(project, lane, { droppedBy: 'refresh' });
    // The new lane starts at the tip checked above; a commit origin gains meanwhile makes land refuse again.
    const prep = prepare(project, ids, lane.steps, tip, null, marksOf(lane));
    if (lane.beforeYes || ordinaryPumpLane(lane)) carryConflicts(project, lane); // the pump lands it from its state, cycles later
    return { ...prep, lines: [...pre, `${on(lane)} moved from ${short(lane.base)} to ${short(tip)} by commits that change no file of the lane's tasks; the lane is built again on it`, ...dropped.lines, ...prep.lines] };
  });
}
