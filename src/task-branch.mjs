// The task script, the workflow route and the branch a task is built on: fetched, checked and delivered.
import os from 'node:os';
import path from 'node:path';
import { taskRuns } from '../components/backlog/lib/groom.mjs';
import { fetchLedger, git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { guardWorkflowWrite, originRoute, pushWorkflowRefs, resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { taskWritesWorkflowRefs } from '../components/backlog/lib/task-args.mjs';
import { timeoutFrom } from '../components/backlog/lib/jev.mjs';
import { readActive } from './project.mjs';
import { readInProcess } from './task-reads.mjs';
import { git, run } from './util.mjs';
import { startEnv } from './identity.mjs';
import { showState, statePath, stateRel } from './names.mjs';
import { stillWorking } from './progress.mjs';
import { CONFLICT } from './run-proposal.mjs';

// hb run reads and records on the route the task script resolves itself; only a broken manifest stops its writes here.
export const taskScript = (project, args, { exec = run, script, ...opts } = {}) => {
  if (taskWritesWorkflowRefs(args)) guardWorkflowWrite(workflowConfig(project, routeGit));
  stillWorking(`task ${args[0]}`);
  const env = script ? { ...(opts.env ?? process.env), HB_PROJECT: project } : opts.env;
  const file = script ?? statePath(project, 'bin/task.mjs');
  const res = (exec === run && readInProcess(file, args, { cwd: project, ...opts, env })) || exec(process.execPath, [file, ...args], {
    cwd: project, allowFail: true, ...opts, ...(script && { env }), ...startEnv(env),
  });
  const result = (res) => {
    if (!res.ok) throw new Error(`task ${args[0]}: ${res.stderr.trim() || (res.status === null ? 'stopped before it finished' : `exited ${res.status}`)}`);
    return args.includes('--json') ? JSON.parse(res.stdout) : res.stdout;
  };
  return res instanceof Promise ? res.then(result) : result(res);
};

// A filing's task-script call is bounded, so a stalled script ends that filing and never the run: its Jev call ends by the
// Jev timeout, and the margin covers the ledger write around it. shortcut: HB_RETRO_TIMEOUT_MS replaces the bound for tests.
const FILING_MARGIN_MS = 5 * 60_000;
export function filingTimeout(env = process.env) {
  const raw = env.HB_RETRO_TIMEOUT_MS;
  if (raw === undefined || raw === '') return timeoutFrom(env) + FILING_MARGIN_MS;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`HB_RETRO_TIMEOUT_MS must be a positive whole number of milliseconds, not "${raw}"`);
  return Number(raw);
}
// exec is the process seam a test passes to stand in for the killed-or-finished result; production leaves it to run().
export const filer = (project, exec) => (args) => taskScript(project, args, { timeout: filingTimeout(), exec });

// The workflow route of a run (DH-1073): origin, or the verified private remote. Its key is opaque, a hash of the alias
// and the endpoint identity, so launch evidence binds the destination without holding a URL or a credential.
export const runRoute = (project) => resolveWorkflowRoute(project, workflowConfig(project, routeGit), routeGit);
export const routeId = (route) => route.key ?? 'origin';
// Why a launch's recorded route no longer applies, or null. An origin launch recorded before DH-1074 names no route and
// stays valid on origin; a private route needs the binding and its exact identity.
export function routeChange(route, proof) {
  const recorded = proof?.route ?? null;
  if (recorded === null) return route.key ? `the run's launch evidence names no workflow route, and this project now routes to ${route.alias}` : null;
  if (recorded === routeId(route)) return null;
  return `the workflow route changed since the run was launched (launched on ${recorded === 'origin' ? 'origin' : 'another private route'}, now ${route.key ? `${route.alias} at a different repository` : 'origin'})`;
}
// A transfer on the route, with the result in this file's git shape. Origin keeps its plain git call.
export function onRoute(project, route, args, refs) {
  if (!route.key) return git(project, ...args, 'origin', ...refs);
  const r = route.run(routeGit, project, args, refs);
  return { ok: r.ok, status: r.status, stdout: r.out, stderr: r.err };
}

// Ledger commits made while a run was going, with their recorded actors; other agents may write too.
// hb's own ledger fetch, which never moves the ledger ref back over another process's write (DH-1864); a failed fetch
// leaves the last fetched tip, as before.
export function ledgerTip(project, route = originRoute) {
  try { fetchLedger(project, route); } catch {}
  return git(project, 'rev-parse', '-q', '--verify', route.ref('hb/backlog')).stdout.trim() || null;
}

export function ledgerChanges(project, before, route) {
  const after = ledgerTip(project, route);
  if (!after || after === before) return [];
  const range = before ? `${before}..${after}` : after;
  return git(project, 'log', '--format=%h %(trailers:key=Hb-Actor,valueonly,separator=) %s', range).stdout.trim().split(/\r?\n/).filter(Boolean);
}

// Fetches origin's <branch> into its remote-tracking ref, the ref Archon cuts a run from. { invalid } | { missing } |
// { error } | { ref }. The branch goes into a refspec, so git's own ref-name rule refuses a name git would misread, and a
// leading dash is refused explicitly because that rule accepts it (as doctor adds beside the same check) (DH-1041).
// One network trip when the branch is there; only a failed fetch asks ls-remote, to tell a missing branch from an
// unreachable origin (DH-995). git's own fetch text may be translated, so only ls-remote's status 2 says missing.
export function fetchBranch(project, branch, route = originRoute) {
  if (typeof branch !== 'string' || branch.startsWith('-') || !git(project, 'check-ref-format', `refs/heads/${branch}`).ok) return { invalid: branch };
  const ref = route.ref(branch);
  stillWorking(`fetch ${branch} from ${route.alias}`);
  const fetched = onRoute(project, route, ['fetch', '-q'], [`+refs/heads/${branch}:${ref}`]);
  if (fetched.ok) return { ref };
  stillWorking(`ask ${route.alias} whether ${branch} exists`);
  const listed = onRoute(project, route, ['ls-remote', '--exit-code'], [`refs/heads/${branch}`]);
  if (listed.status === 2) return { missing: true };
  const failed = listed.ok ? fetched : listed;
  return { error: failed.stderr.trim() || `git exited ${failed.status}` };
}

// Fetches origin's <branch> and reads the release its ledger names.
function originRelease(project, branch, route) {
  const fetched = fetchBranch(project, branch, route);
  if (!fetched.ref) return fetched;
  const { ref } = fetched;
  const shown = showState((spec) => git(project, 'show', spec), ref, 'ledger.json');
  let release = null;
  try { release = shown.ok ? JSON.parse(shown.stdout).release : null; } catch { /* unreadable ledger */ }
  return { ref, release: typeof release === 'string' && release ? release : null };
}

// True: ancestor, false: not; anything else (an unreachable head) is a refusal with git's own text.
export function ancestor(project, a, b) {
  const r = git(project, 'merge-base', '--is-ancestor', a, b);
  return r.status <= 1 ? r.status === 0 : { error: r.stderr.trim() || `git exited ${r.status}` };
}

// The run branch's commits that the task branch lacks, oldest first, as "short head subject"; [] when it cannot be read.
function commitsBetween(project, from, head) {
  if (!from || !head) return [];
  const r = git(project, 'log', '--format=%h %s', `${from}..${head}`);
  return r.ok ? r.stdout.trim().split(/\r?\n/).filter(Boolean) : [];
}

// The compare-and-push part of the failed-run delivery, shared with the cancel and abandon advice: the commits `head`
// holds that hb/task/<id> lacks go to that branch, fast-forward only, on the run's route. The caller has already refused
// a missing task id, head or cause; unless proofChecked, the recorded launch proof must bind this task and branch on this
// route. Returns { branch, from, to, outcome, commits, reason }: commits are the run branch's commits the task branch
// lacked, and reason carries no retry sentence. Refusals are returned, never thrown.
export function pushRunHead(project, { id, head, runBranch, status, route = originRoute, proof = null, namedTask = null, proofChecked = false, claimUnknown = false }) {
  const branch = `hb/task/${id}`;
  const refuse = (reason, from = null) => ({ branch, from, to: null, outcome: 'refused', commits: commitsBetween(project, from, head), reason });
  const remote = route.alias;
  const fetched = fetchBranch(project, branch, route);
  if (fetched.invalid) return refuse(`${branch} is not a valid refs/heads/ name; not pushed`);
  if (fetched.missing) return refuse(`${remote} has no ${branch}; not pushed`);
  if (fetched.error) return refuse(`cannot fetch ${branch} from ${remote}: ${fetched.error}; not pushed`);
  const sha = git(project, 'rev-parse', fetched.ref).stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return refuse(`cannot resolve ${remote} ${branch}`);
  const contained = head === sha || ancestor(project, head, sha);
  if (contained.error) return refuse(`cannot compare run head ${head.slice(0, 12)} with ${branch}: ${contained.error}; not pushed`, sha);
  if (contained) return { branch, from: sha, to: sha, outcome: 'unchanged', commits: [] };
  const commits = commitsBetween(project, sha, head);
  const forward = ancestor(project, sha, head);
  if (forward.error) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `cannot compare ${branch} with run head ${head.slice(0, 12)}: ${forward.error}; not pushed` };
  if (!forward) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `${remote} ${branch} is at ${sha.slice(0, 12)}, which is not an ancestor of run head ${head.slice(0, 12)}; not pushed` };
  // Without a launch proof the run cannot be tied to this task branch, so its commits are named, never pushed.
  if (!proofChecked) {
    if (namedTask && namedTask !== id) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `the run's provenance names ${namedTask}, not ${id}; not pushed` };
    if (!proof) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: 'the run has no host launch proof tying it to this task and branch; not pushed' };
    if (proof.task !== id || proof.branch !== runBranch) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `the host launch proof names ${proof.task ?? 'no task'} on ${proof.branch ?? 'no branch'}, not ${id} on ${runBranch}; not pushed` };
    const changed = routeChange(route, proof);
    if (changed) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `${changed}; not pushed` };
  }
  if (claimUnknown) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `task ${id}'s claim could not be read; not pushed` };
  if (status?.claim?.branch !== branch) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `${id} has no active claim on ${branch}; not pushed` };
  let pushed;
  try { pushed = pushWorkflowRefs(project, routeGit, ['-q', `--force-with-lease=refs/heads/${branch}:${sha}`], [`${head}:refs/heads/${branch}`], { route: route.key ? route : undefined }); }
  catch (e) { return { branch, from: sha, to: null, outcome: 'refused', commits, reason: e.message }; }
  if (!pushed.ok) return { branch, from: sha, to: null, outcome: 'refused', commits, reason: `git push of ${head.slice(0, 12)} to ${branch} failed: ${pushed.err || `git exited ${pushed.status}`}; not pushed` };
  // The branch has moved; a failed refresh of the local tracking ref does not undo that.
  fetchBranch(project, branch, route);
  return { branch, from: sha, to: head, outcome: 'pushed', commits };
}

// Hands a passing run's head to its task branch on origin: fast-forward only, never forced, never created.
// All git runs in the project, which shares its object store with Archon's worktree. Refusals are returned, not thrown.
export function deliver(project, trustedId, provenanceId, status, head, runBranch, runId, cause, route = originRoute) {
  const id = trustedId ?? provenanceId;
  const branch = `hb/task/${id}`;
  const prefix = runBranch ? `run branch ${runBranch}: ` : '';
  const retry = `; fix the cause and retry with hb run --check ${runId} --as <actor>`;
  const refuse = (reason, from = null) => ({ branch, from, to: null, outcome: 'refused', reason: `${prefix}${reason}${retry}` });
  if (!trustedId) return refuse("Archon's run message names no backlog task; not pushed");
  if (trustedId !== provenanceId) return refuse(`Archon's run message names ${trustedId} but the run's provenance names ${provenanceId}; not pushed`);
  if (cause) return refuse(cause);
  // The id goes into a refspec; only a plain task id may reach git.
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(id)) return refuse(`${id} is not a task id; not pushed`);
  if (!head) return refuse('the run has no head; not pushed');
  const pushed = pushRunHead(project, { id, head, runBranch, status, route, proofChecked: true });
  if (pushed.outcome === 'refused') return { branch: pushed.branch, from: pushed.from, to: null, outcome: 'refused', reason: `${prefix}${pushed.reason}${retry}` };
  return { branch: pushed.branch, from: pushed.from, to: pushed.to, outcome: pushed.outcome };
}

// A refusal the retrospective records under refusal:<code>; the message is unchanged.
export const refused = (msg, refusal) => Object.assign(new Error(msg), { refusal });

// The stderr line a fresh launch prints after its `hb: ` line when it was refused before any run started (every refused()
// sits in the launch preflight), so a program reading the pump's start result knows nothing started (DH-2431).
export const notStartedLine = (err) => (typeof err?.refusal === 'string' && err.refusal ? `not started: ${err.refusal}` : undefined);

// The active release's hornbook-conflict reads only STATE_DIRS from a stale worktree before its merge (the provenance
// node); a branch whose names.mjs lacks that export (before DH-804) would fail there, so it keeps the stale refusal.
const STATE_DIRS_EXPORT = /^export const STATE_DIRS\b/m;

// A task branch made with another harness release fails the run's provenance check; refuse before any paid work.
// Throws the user-facing message with a fix route, or returns when the task branch holds the active release. With
// `behind: 'allow'` (hornbook-conflict only) it also returns `{ ref, release, behind: true }` for a branch on any older
// release when origin/<integration> holds the active one: that run uses the active release's conflict workflow, merges the
// integration branch and checks the merged tree, not the stale one (DH-1701, DH-2198).
export function checkTaskBranch(project, id, { integration = 'main', actor, route = originRoute, behind, source } = {}) {
  const active = readActive(project).release;
  if (!active) throw new Error('no active harness in this project');
  const branch = `hb/task/${id}`;
  const remote = route.alias;
  const task = originRelease(project, branch, route);
  if (source) source.fetched = task;
  if (task.invalid) throw new Error(`${branch} is not a valid refs/heads/ name; the run is cut from it, so correct the task id`);
  if (task.missing) throw new Error(`${remote} has no ${branch}; the run is cut from it, so push it or claim ${id} again`);
  if (task.error) throw new Error(`cannot read ${branch} from ${remote}: ${task.error}`);
  if (!task.release) throw new Error(`${branch} has no readable ${stateRel(project, 'ledger.json')} with a release`);
  if (task.release === active) return { ref: task.ref, release: task.release };
  // Only this refusal is tagged for the retrospective; the four above are not a stale branch.
  const stale = (msg) => refused(msg, 'stale-task-branch');
  const head = `${remote}'s ${branch} holds harness ${task.release}, but this project's active harness is ${active}; the run's provenance check would fail.`;
  const main = originRelease(project, integration, route);
  // The recovery names the ref and remote this route reads; a private route's tracking refs are hb's own namespace.
  const shown = (b) => (route.key ? route.ref(b) : `origin/${b}`);
  if (main.release !== active) {
    const holds = main.invalid ? 'is not a valid refs/heads/ name' : main.missing ? 'does not exist' : main.error ? `cannot be read (${main.error})` : main.release ? `holds ${main.release}` : 'holds no readable ledger';
    throw stale([head, `${remote}/${integration} ${holds}, so merging it would not help.`,
      `Commit and push the activation of ${active} to ${integration}${route.key ? ` on ${remote}` : ''}, or bring this checkout to the release ${remote}/${integration} holds, then run again.`].join('\n'));
  }
  if (behind === 'allow') {
    const names = git(project, 'show', `${task.ref}:.archon/workflows/hornbook/.shared/names.mjs`);
    if (names.ok && STATE_DIRS_EXPORT.test(names.stdout)) return { ref: task.ref, release: task.release, behind: true };
  }
  const tmp = `"${path.join(os.tmpdir(), `hb-fix-${id}`).replace(/\\/g, '/')}"`;
  // One command does the merge alternative below (DH-644); the hand route stays as the fallback.
  const refresh = `hb task refresh ${id} --as ${actor}`;
  const merge = ['Run these in this checkout; they merge in a temporary worktree and leave this checkout\'s branch and files unchanged:',
    route.key ? `hb task list --json (it fetches ${remote}'s branches into ${route.prefix}/)` : 'git fetch origin', `git worktree add --detach ${tmp} ${shown(branch)}`, `git -C ${tmp} merge --no-edit ${shown(integration)}`,
    `git -C ${tmp} push ${remote} HEAD:${branch}`, `git worktree remove ${tmp}`,
    `If the merge stops on a conflict, resolve and commit it in ${tmp}, then continue with the push.`];
  // true: the branch has no commit that origin/<integration> lacks; false or an error keeps the merge-only route.
  if (ancestor(project, task.ref, main.ref) !== true) {
    throw stale([head, `${remote}/${integration} holds ${active}. Merge it into the task branch and push, or let one command do it:`, refresh,
      'The merge route by hand, if you need it:', ...merge].join('\n'));
  }
  throw stale([head,
    `${branch} has no commits of its own, so release it and claim again: the new claim moves it to ${remote}/${integration} and starts its baseline there. A released task needs the PO's approval again, with hb task ready ${id} --channel "<the PO's decision and where>", before the claim.`,
    `hb task release ${id} --reason "stale harness branch" --as ${actor}`,
    `hb task claim ${id} --as ${actor}`,
    `Or merge ${remote}/${integration} into the task branch and push it; one command does the merge alternative:`,
    refresh,
    `A merge keeps the old claim baseline; the commits which came in with the merge are left out of the review:`,
    ...merge].join('\n'));
}

// The task branch check for a run cut from that branch. A branch one release behind no longer needs a hand merge: when hb's
// own run records are readable and show no live or paused run of the task (runs of other tasks, or with no recorded task,
// do not count), the project's own `hb task refresh` merges the integration branch into it once, and the strict check runs
// again on the pushed result. A kept refusal adds one line saying why there was no refresh, or how the refresh failed. A
// conflict names its files and, where hornbook-conflict can take the branch, that run as the only command. `{ checked }`,
// plus a warning when the branch moved.
export function checkTaskBranchForRun(project, task, { integration, actor, route, reserveRefresh, profile }) {
  try {
    return { checked: checkTaskBranch(project, task, { integration, actor, route }) };
  } catch (err) {
    if (err.refusal !== 'stale-task-branch') throw err;
    // A run publishes its own branch and a paused one resumes on it, so such a run, or records hb cannot read, keeps the
    // stale refusal.
    const runs = taskRuns(project, task);
    const kept = (line) => { err.message = `${err.message}\n${line}`; return err; };
    if (!runs) throw kept(`No automatic refresh: hb's run records (${stateRel(project, 'runs.jsonl')}) could not be read.`);
    if (runs.length) {
      throw kept(`No automatic refresh: ${runs.map(({ run, paused }) => run ? `run ${run} of ${task} is ${paused ? 'paused' : 'live'}`
        : `a launch of ${task} is starting and not yet named by Archon`).join('; ')}. A paused run goes on with hb run --resume <run>; hb run --check records a run that has stopped.`);
    }
    let refreshed;
    const release = reserveRefresh?.();
    try { refreshed = taskScript(project, ['refresh', task, '--as', actor, '--json'], { timeout: 5 * 60000 }); }
    catch (e) {
      const files = String(e.message).match(/conflicts in ([^;]+);/)?.[1];
      if (files) {
        let taken = false;
        try { checkTaskBranch(project, task, { integration, actor, route, behind: 'allow' }); taken = true; } catch { /* the conflict workflow cannot take this branch */ }
        if (taken) {
          err.message = [err.message.split('\n')[0], `The automatic refresh conflicts in ${files}. This workflow resolves the conflict on the task branch:`,
            `hb run ${CONFLICT} --task ${task} --as ${actor}${profile ? ` --profile ${profile}` : ''}`,
            'Then start the build again once that run has passed.'].join('\n');
          throw err;
        }
      }
      throw kept(files ? `The automatic refresh conflicts in ${files}. The manual route above resolves it.`
        : `The automatic refresh failed: ${String(e.message).split('\n')[0]}`);
    } finally { release?.(); }
    return {
      checked: checkTaskBranch(project, task, { integration, actor, route }),
      warning: `hb: warning: refreshed ${route.alias}/hb/task/${task} from harness ${refreshed?.release?.from ?? '(newer)'} to ${refreshed?.release?.to ?? '(newer)'} before starting the run; hb task refresh merged ${route.alias}/${integration} and pushed it`,
    };
  }
}
