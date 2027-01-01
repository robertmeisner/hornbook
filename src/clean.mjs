// hb clean lists merged run branches and the worktrees of checked runs. Failed runs recorded blocked or interrupted
// can retire unless kept for coordinator recovery. It also lists grooms that repaired refused proposals, integrations whose journal,
// receipt and merged candidate agree, and integrations refused for good before they chose a candidate (their branch
// stays), and removes eligible items on --yes. A task's branch on the fetched backlog and any branch its receipts name
// are always kept. Run records (Archon's artifacts, logs, runs.jsonl, last-run logs) are never touched, except as hb
// clean --records archives a finished task's old runs (src/records-archive.mjs, DH-1651); the workflow copies of
// finished runs go on --yes (src/clean-workflow-copies.mjs, DH-2320), and so do the message folders that ended runs left
// behind (src/clean-message-folders.mjs, DH-3140) and the short folders a stopped browser left in /tmp
// (src/clean-browser-folders.mjs, DH-3183). On a private workflow route only the folders of
// landings go, each proven by the private remote; no branch and no ref does (DH-2562).
import { operatorCli, refusal, toolVersion, workflowArgs } from './archon-cli.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchLedger, git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { NET_RETRY_MS, pause } from '../components/backlog/lib/ref-lock.mjs';
import { pushWorkflowRefs, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { activeRelease, archonBin, archonEnv, archonTry, engineOf, ownerGone, runHomeFor } from './archon.mjs';
import { fetchBranch, runRoute } from './task-branch.mjs';
import { isOperatorStop, operatorStops } from './run-stops.mjs';
import { appendRunsLine, journalLines, settledRunLine } from './verdict-recording.mjs';
import { allRunsJson, engineListings } from './run-listings.mjs';
import { committedMedia } from './committed-media.mjs';
import { ignoredMedia } from './ignored-media.mjs';
import { gitFailure, readObjects, sizedObjects } from './receipt-parts.mjs';
import { exists, git, run, storeDir, tempOwnerLive } from './util.mjs';
import { startEnv } from './identity.mjs';
import { withLongPaths } from './git-longpaths.mjs';
import { statePath, stateRel, currentWorkflow } from './names.mjs';
import { REFUSALS } from './integrate.mjs';
import { routeIntegration } from './app-worktrees.mjs';
import { integrationBranch } from './session.mjs';
import { printedArg } from './project.mjs';
import { repositoryOf, taskIdInRun } from './task-launch.mjs';
import { RELEASE_KINDS, releaseChanged, releasePlan, releaseRemove, runNeeds } from './clean-releases.mjs';
import { COPY_KIND, copyChanged, copyPlan, copyRemove } from './clean-workflow-copies.mjs';
import { MESSAGE_KIND, messageChanged, messagePlan, messageRemove } from './clean-message-folders.mjs';
import { BROWSER_KIND, browserChanged, browserPlan, browserRemove } from './clean-browser-folders.mjs';
import { engineLines, engineReport } from './clean-engines.mjs';
import { primaryOf } from './changes.mjs';
import { recoveryCheck } from './clean-recovery.mjs';

const CANDIDATE = /^hb\/(?:task\/([^/]+)|[a-z][a-z0-9-]*-\d+)$/;
// The project's own convention for a commit head; a receipt head of another shape names a branch.
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const KINDS = ['worktree', 'baseline-checkout', 'temp-worktree', 'branch', 'origin-branch', ...RELEASE_KINDS, COPY_KIND, MESSAGE_KIND, BROWSER_KIND];
// A baseline check works in a detached checkout at <temporary folder>/hb-groom-baseline-<run id>-<random>/checkout (a
// groom) or hb-baseline-<run id>-<random>/checkout (a task run) and removes it when it ends; a run that was cancelled
// or killed leaves it behind, still registered as a worktree. The value is the workflow that makes each.
const BASELINES = { 'hb-groom-baseline-': 'hornbook-groom', 'hb-baseline-': 'hornbook-task' };
const baselineOf = (dir) => Object.entries(BASELINES).find(([prefix]) => path.basename(path.dirname(dir)).startsWith(prefix))?.[1] ?? null;
// Only a checkout under the system temporary folder counts, by its own name or the one its links resolve to.
const underTemp = (dir) => [os.tmpdir(), (() => { try { return fs.realpathSync(os.tmpdir()); } catch { return os.tmpdir(); } })()].some((tmp) => inside(dir, tmp));
const isBaseline = (wt) => !wt.branch && !wt.bare && path.basename(wt.path) === 'checkout' && baselineOf(wt.path) !== null && underTemp(wt.path);
// hb lane check, hb integrate and an acceptance packet run each check in a detached worktree at
// <temporary folder>/<prefix><random>/wt and remove it when they end; a kill leaves it registered (DH-1499).
const TEMPS = ['hb-lane-check-', 'hb-integrate-', 'hb-acceptance-'];
const isTemp = (wt) => !wt.branch && !wt.bare && path.basename(wt.path) === 'wt' && TEMPS.some((p) => path.basename(path.dirname(wt.path)).startsWith(p)) && underTemp(wt.path);
// Longer than the longest default check limit (2.5 hours), for a folder an older release made without an owner record.
const NO_OWNER_MS = 6 * 3600 * 1000;
// A worktree Archon made: <home>/workspaces/<owner>/<repo>/worktrees/<branch>.
const ARCHON_WORKTREE = /[\\/]workspaces[\\/][^\\/]+[\\/][^\\/]+[\\/]worktrees[\\/]/;
// Task ids a branch name holds, such as DH-12 in hb/DH-12-side; run branches (hb/hornbook-task-<launch>) hold none.
const branchTasks = (branch) => [...branch.matchAll(/(?:^|[^A-Za-z0-9])([A-Z][A-Za-z0-9]*-\d+)(?![0-9])/g)].map((m) => m[1]);
// The newest modification time in a folder, its top-level .git file left out; -Infinity when it cannot be read.
function newest(dir, top = true) {
  let t = -Infinity;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (top && e.name === '.git') continue;
      const p = path.join(dir, e.name);
      t = Math.max(t, fs.lstatSync(p).mtimeMs, e.isDirectory() ? newest(p, false) : -Infinity);
    }
    return Math.max(t, fs.lstatSync(dir).mtimeMs);
  } catch { return t; }
}
// How a listed worktree will be retired, kept out of the item so its JSON shape stays the same: { mode, run, evidence },
// or { mode: 'archive', tips } for one --archive saves and then removes.
const RETIRE = new WeakMap();
// Sharing runs whose recovery eligibility must be checked against the locked ledger.
const RECOVERY = new WeakMap();

export const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const heldStops = (project) => [...operatorStops(project).values()].filter((row) => !row.operatorStopResolution);
// The unresolved operator stops: hb's own records and the runs Archon lists as stopped.
const holdsOf = (project, runs) => [...heldStops(project), ...runs.filter(isOperatorStop).map((run) => ({
  run: run.id, workingPath: run.working_path, branch: run.branch,
}))];
function heldReason(holds, checkout, branch) {
  const hold = holds.find((row) => (checkout && typeof row.workingPath === 'string' && key(row.workingPath) === key(checkout)) || (branch && row.branch === branch));
  return hold ? `run ${hold.run} has an unresolved operator stop; inspect it with hb run --check ${hold.run}` : null;
}
// a is inside b: equal to it, or below it.
const inside = (a, b) => { const x = key(a), y = key(b); return x === y || x.startsWith(y.endsWith(path.sep) ? y : y + path.sep); };
const mb = (bytes) => (bytes / 2 ** 20).toFixed(1);
const tail = (r) => ((r.stderr ?? r.err) || (r.stdout ?? r.out)).trim().split('\n').pop();
// DH-2404: a registered worktree whose folder is gone is reported as gone, never kept; hb clean removes nothing for it.
const GONE = 'its folder is gone; git still lists the worktree';
// Why git status failed in checkout dir: its folder is gone, or git's last line, its start error or its exit code.
const statusFailed = (dir, st) => (exists(dir) ? `git status failed: ${tail(st) || st.error?.message || `exit code ${st.status}`}` : GONE);

function must(cwd, args, what) {
  const r = git(cwd, ...args);
  if (!r.ok || r.error) throw new Error(`${what}: ${gitFailure(r)}`); // an answer over the limit can come with exit 0
  return r.stdout;
}

// Local branches, origin's branches and origin's default branch (refs/remotes/origin/HEAD, else main), in one git call.
function refs(project) {
  const out = must(project, ['for-each-ref', '--format=%(refname) %(objectname) %(symref)', 'refs/heads', 'refs/remotes/origin'], 'git for-each-ref failed');
  const local = new Map();
  const origin = new Map();
  let defaultBranch = 'main';
  for (const [ref, sha, sym] of out.split('\n').filter(Boolean).map((l) => l.split(' '))) {
    if (ref === 'refs/remotes/origin/HEAD') { if (sym?.startsWith('refs/remotes/origin/')) defaultBranch = sym.slice(20); }
    else if (ref.startsWith('refs/heads/')) local.set(ref.slice(11), sha);
    else origin.set(ref.slice(20), sha);
  }
  return { local, origin, defaultBranch };
}

export function worktrees(project, platform = process.platform) {
  const output = must(project, ['worktree', 'list', '--porcelain'], 'git worktree list failed');
  return parseWorktrees(output, platform);
}

export function parseWorktrees(output, platform) {
  return output.split(/\r?\n\r?\n/).filter((b) => b.trim()).map((block) => {
    const f = Object.fromEntries(block.split(/\r?\n/).map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)]));
    if (platform === 'win32') f.worktree = f.worktree.replaceAll('/', '\\');
    return { path: f.worktree, sha: f.HEAD ?? null, branch: f.branch ? f.branch.replace(/^refs\/heads\//, '') : null, bare: 'bare' in f };
  });
}

const LIST_LIMIT = 100000;
// Every known home's runs, so a legacy run's worktree is still protected after cutover. A home that has no project for
// this folder lists every project's runs (scope fallback, DH-1553): that list is taken only when it is complete, fewer
// rows than the limit and not fewer than its own total, and its rows are marked `_fallback` for completePlan.
// listings is injectable for a test (hb clean --records, DH-1651).
export function archonRuns(project, listings = () => engineListings(project, { limit: LIST_LIMIT })) {
  let rows = 0, total = 0;
  const runs = [];
  for (const { listing } of listings()) {
    if (!Array.isArray(listing?.runs)) throw new Error('Archon did not return every run of this project from its known homes');
    if (listing.scopeFallback === true) {
      const n = listing.runs.length;
      if (n >= LIST_LIMIT || (Number.isInteger(listing.total) && n < listing.total)) throw new Error(`Archon listed every project's runs and returned ${n} of ${listing.total ?? `at least ${n}`} runs`);
      runs.push(...listing.runs.map((r) => ({ ...r, _fallback: true })));
      continue;
    }
    // A scoped listing without a total is the whole list it returned; a total smaller than its rows is not a whole list.
    const seen = Number.isInteger(listing.total) ? listing.total : listing.runs.length;
    if (seen < listing.runs.length) throw new Error('Archon did not return every run of this project from its known homes');
    rows += listing.runs.length;
    total += seen;
    runs.push(...listing.runs);
  }
  if (rows < total) throw new Error(`Archon returned ${rows} of ${total} runs`);
  return runs;
}
// A fallback row must belong to this repository. Even a scoped build cannot prove recovery
// or retirement here when its recorded origin positively identifies a different repository.
function foreignRun(r, own, recovery = false) {
  const origin = r.metadata?.workflow_source?.origin;
  if (origin === undefined || !r._fallback && !recovery) return null;
  const repo = repositoryOf(origin);
  if (own && repo === own) return null;
  if (!r._fallback) return own && repo ? `run ${r.id} names another repository` : null;
  return `run ${r.id} names another repository (${origin}) in a run list Archon could not limit to this project`;
}

// A run is checked only by a verification line, passed or blocked, and the last one wins. Launch, stop and paused
// lines do not count, so an unchecked detached run keeps its worktree. A groom that Archon failed only for refused
// proposals a later round repaired is recorded passed with its outcome (DH-801); it reads 'repaired' here, because it
// is still a failed run in Archon and retires like a blocked one. A failed run recorded interrupted (stopped from outside,
// DH-1191) retires like a blocked one too, but an interrupted line never checks a completed run (DH-1201). So does a
// failed run that hb run --retire settled with a complete retired line (DH-1542); a retired line never checks a completed run.
function verdicts(project, latest) {
  const file = statePath(project, 'runs.jsonl');
  const out = new Map();
  if (!exists(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    let r;
    try { r = JSON.parse(line); } catch {
      if (line.trim()) latest?.clear();
      continue;
    }
    if (latest && r?.run) latest.set(r.run, r);
    if (r?.run && ['passed', 'blocked', 'interrupted'].includes(r.verdict)) out.set(r.run, r.verdict === 'passed' && r.outcome === 'refusal-repaired' ? 'repaired' : r.verdict);
    else if (settledRunLine(r)?.verdict === 'retired') out.set(r.run, 'retired');
  }
  return out;
}
const failedRecorded = (verdict) => ['blocked', 'repaired', 'interrupted', 'retired'].includes(verdict);

// Broad cleanup accepts several retirement verdicts. Estimates need positive, current
// evidence for every owner, including a unique identity across all engine homes.
function outcomes(latest, runs) {
  const seen = new Set();
  for (const r of runs) {
    if (seen.has(r.id)) latest.delete(r.id);
    seen.add(r.id);
  }
  return (used) => {
    let group = 'successful';
    for (const r of used) {
      const row = latest.get(r.id);
      if (!row || typeof r.id !== 'string' || !r.id.trim() || r._fallback || ownerProblem(r) || isOperatorStop(r)) return null;
      if (row.retired || row.stopped || row.cancelledBy || row.outcome || row.operatorStop) return null;
      if (row.status && row.status !== r.status) return null;
      if (row.archonStatus && row.archonStatus !== r.status) return null;
      if (r.completed_at != null && Date.parse(row.at) !== Date.parse(r.completed_at)) return null;
      if (row.at != null && !Number.isFinite(Date.parse(row.at))) return null;
      if (row.workflow && r.workflow_name && row.workflow !== r.workflow_name) return null;
      if (row.workingPath != null && (typeof row.workingPath !== 'string' || key(row.workingPath) !== key(r.working_path))) return null;
      if (r.status === 'failed' && row.verdict === 'blocked') group = 'failed';
      else if (r.status !== 'completed' || row.verdict !== 'passed') return null;
    }
    return used.length ? group : null;
  };
}

const owners = used => JSON.stringify(used.map(r => r.id).sort());
function completionChanged(project, item, expected, runs) {
  const used = runs.filter(r => r.working_path && key(r.working_path) === key(item.path));
  const hold = heldReason(holdsOf(project, runs), item.path, item.branch);
  if (hold) return hold;
  const latest = new Map();
  verdicts(project, latest);
  if (owners(used) !== expected || outcomes(latest, runs)(used) !== 'successful' || used.some(r => journal(project, r.id))) {
    return 'sharing runs or completion evidence changed since the listing';
  }
  return null;
}

// Why Archon's record of a run does not prove no owner process is active, or null when it does. An absent owner is
// safe, as it is for Archon's own abandon; another host, another uid or a live pid keeps the checkout.
function ownerProblem(run) {
  const owner = run.metadata?.execution_owner;
  if (owner === undefined) return null;
  const bad = `run ${run.id} has a malformed execution owner; not retiring it`;
  if (typeof owner !== 'object' || owner === null || Array.isArray(owner)) return bad;
  if (typeof owner.host !== 'string' || !owner.host) return bad;
  if (owner.host !== os.hostname()) return `run ${run.id} is owned on ${owner.host}, not this host`;
  if (owner.uid !== undefined && owner.uid !== null) {
    const uid = process.getuid?.();
    if (uid === undefined) return `run ${run.id} records owner uid ${owner.uid}, which cannot be checked here`;
    if (owner.uid !== uid) return `run ${run.id} is owned by uid ${owner.uid}, not ${uid}`;
  }
  if (owner.pid !== undefined && owner.pid !== null) {
    if (!Number.isInteger(owner.pid) || owner.pid <= 0) return bad;
    if (!ownerGone(run)) return `run ${run.id} still has an active owner process (pid ${owner.pid})`;
  }
  return null;
}

// Why a baseline checkout may still be in use, or null when no run can be using it. Its folder is named
// <prefix><run id>-<six random characters>: that run must have ended. A folder without a run id (an older release
// made it) goes only when no run of the workflow that makes such checkouts is going in this project at all. A
// registration whose folder is gone has nothing left to use.
function baselineInUse(dir, runs) {
  if (!exists(dir)) return null;
  const going = (r) => ['running', 'pending', 'queued', 'paused'].includes(r.status);
  const name = path.basename(path.dirname(dir));
  const id = name.slice(Object.keys(BASELINES).find((prefix) => name.startsWith(prefix)).length).match(/^(.+)-[A-Za-z0-9]{6}$/)?.[1] ?? null;
  if (id) {
    const made = runs.find((r) => r.id === id);
    if (!made) return `run ${id} made it, and Archon does not list that run for this project`;
    return going(made) ? `run ${id} is ${made.status}` : null;
  }
  const other = runs.find((r) => currentWorkflow(r.workflow_name) === baselineOf(dir) && going(r));
  return other ? `it records no run, and ${baselineOf(dir)} run ${other.id} is ${other.status}` : null;
}

// Why a temporary worktree may still be in use, or null: its folder's owner lives on this host, it holds a setup result
// file, or the folder has no owner record and is younger than 6 hours. A registration whose folder is gone has nothing left to use.
function tempInUse(dir) {
  const folder = path.dirname(dir);
  if (!exists(folder)) return null;
  const pid = tempOwnerLive(folder);
  if (pid) return `in use by pid ${pid}`;
  // A lane check or integration that could not confirm its setup cleanup keeps its worktree and leaves this file (DH-1516).
  const setup = fs.readdirSync(folder).find((f) => /^setup-.+\.json$/.test(f));
  if (setup) return `its check setup cleanup is unconfirmed (${setup} is beside it)`;
  if (pid === undefined && Date.now() - fs.statSync(folder).mtimeMs < NO_OWNER_MS) return 'it has no owner record and its folder is younger than 6 hours';
  return null;
}

// Removes the hb-lane-check-* folders in tmp whose owner record names a process that is gone, keeping one whose owner
// lives, whose record is unreadable or absent, or that holds an unconfirmed setup cleanup (DH-1533). Returns the removed
// folders and never throws; a stale worktree registration it leaves is listed by hb clean.
export function sweepLaneCheckTemps(tmp = os.tmpdir()) {
  const removed = [];
  let names;
  try { names = fs.readdirSync(tmp); } catch { return removed; }
  for (const name of names) {
    if (!name.startsWith('hb-lane-check-')) continue;
    const dir = path.join(tmp, name);
    try {
      if (tempOwnerLive(dir) !== null || fs.readdirSync(dir).some((f) => /^setup-.+\.json$/.test(f))) continue;
      fs.rmSync(dir, { recursive: true, force: true });
      removed.push(dir);
    } catch { /* another sweep or its owner changed it; the next sweep or hb clean sees it again */ }
  }
  return removed;
}

// DH-2243: Git into a run worktree, its removal included, allows long paths on Windows, as runs do (DH-1551): a run's
// worktree sits deep on disk, and without it Git reads files past 260 characters as deleted and cannot remove them.
export function worktreeGit(cwd, args, { env = process.env, platform = process.platform, ...opts } = {}) {
  return run('git', args, { ...opts, cwd, allowFail: true, env: withLongPaths(env, platform) });
}

// The removal of worktree dir that hb clean and hb uninstall use, never forced: git refuses one with changes.
export function removeWorktree(project, dir, platform = process.platform) {
  return worktreeGit(project, ['worktree', 'remove', dir], { platform });
}

// A checkout with modified or untracked files is kept: hb clean removes nothing by force.
export function dirty(dir, platform = process.platform) {
  const st = worktreeGit(dir, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'], { platform });
  return !st.ok ? statusFailed(dir, st) : st.stdout.trim() ? 'has uncommitted changes' : null;
}

// DH-2769: why worktree dir stays for a Git repository inside it, or null: the first one that goes with the worktree and
// holds a commit or stash none of its remotes is known to have. git status is silent about one in an ignored folder or
// beside tracked files, and about a submodule whose new commit the project already points to.
export function innerRepository(dir) {
  const real = (p) => fs.realpathSync.native(p);
  let homes;
  const holdsWork = (dotGit) => {
    // Fails for a folder that is only named .git, where every other question would be answered by the worktree itself.
    const found = worktreeGit(dir, ['rev-parse', '--resolve-git-dir', dotGit]);
    if (!found.ok) return false;
    const gitDir = real(found.stdout.trim());
    // A submodule's repository lies in the worktree's own Git folder; a linked worktree of another one lies in neither,
    // and a copy of this worktree's .git file names that folder itself.
    homes ??= [dir, worktreeGit(dir, ['rev-parse', '--absolute-git-dir']).stdout.trim()].map(real);
    if (gitDir === homes[1] || !homes.some((home) => inside(gitDir, home))) return false;
    const ask = (args, opts) => worktreeGit(dir, [`--git-dir=${gitDir}`, ...args], opts);
    // Git cuts a shallow clone off at these commits, so each was downloaded.
    const shallow = path.resolve(dir, ask(['rev-parse', '--git-path', 'shallow']).stdout.trim());
    let input = '';
    try { input = fs.readFileSync(shallow, 'utf8').replace(/^(?=\w)/gm, '^'); } catch { /* not a shallow clone */ }
    // A dependency checked out at a version tag has a HEAD on no branch, so HEAD may lie on a tag. No answer counts as work.
    return [['--exclude=refs/tags/*', '--glob=refs/*', '--not', '--remotes'], ['HEAD', '--not', '--remotes', '--tags']].some((revs) => {
      const r = ask(['rev-list', '--max-count=1', '--ignore-missing', '--stdin', ...revs], { input });
      return !r.ok || r.stdout.trim() !== '';
    });
  };
  const search = (rel) => {
    let entries;
    try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return null; }
    // Not path.join: Git for Windows resolves a submodule's relative .git file only from a path with a forward slash before .git.
    if (rel && entries.some((e) => e.name === '.git') && holdsWork(`${dir}/${rel}/.git`)) return rel;
    for (const e of entries) {
      const found = e.isDirectory() && e.name !== '.git' && search(rel ? `${rel}/${e.name}` : e.name);
      if (found) return found;
    }
    return null;
  };
  const folder = search('');
  return folder && `it holds a Git repository of its own in "${folder}" with commits or a stash that no remote is known to have: move that folder out of the worktree, or push its commits (a submodule keeps its history outside its folder: push it, or clone it elsewhere and then delete the folder here)`;
}

// What ended runs have left in this repository: its linked worktrees, the baseline checkouts among them, and its
// local run branches. hb deliver prints these before it admits a new run.
export function leftovers(project) {
  const [, ...others] = worktrees(project);
  const branches = must(project, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/hb'], 'git for-each-ref failed').split('\n');
  return { worktrees: others.length, baselineCheckouts: others.filter(isBaseline).length, runBranches: branches.filter((b) => CANDIDATE.test(b) && !b.startsWith('hb/task/')).length };
}

// A finished integration's own journal in this checkout: null when there is none, { problem } when it cannot prove a
// finished integration, else { j }, or { j, refused: true } for one refused for good, by its stored kind and by the
// refusal table, before it chose a candidate (DH-1575). Rechecked before removal, because the file is ordinary project state.
export function journal(project, id) {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return { problem: `run ${id} cannot name an integration journal` };
  const file = statePath(project, 'integration', `${id}.json`);
  const rel = path.relative(project, file);
  if (!exists(file)) return null;
  const bad = (why) => ({ problem: `integration journal ${rel} ${why}` });
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return bad(`cannot be read: ${e.message}`); }
  if (typeof j !== 'object' || j === null || Array.isArray(j)) return bad('is not a JSON object');
  if (j.v !== 1) return bad('is not version 1');
  if (currentWorkflow(j.workflow) !== 'hornbook-integrate') return bad('is not a hornbook-integrate journal');
  if (typeof j.launch !== 'string' || !j.launch) return bad('has no launch');
  if (j.run !== id) return bad(`names run ${String(j.run)}, not ${id}`);
  if (typeof j.integration !== 'string' || !j.integration) return bad('has no target branch');
  if (!COMMIT.test(j.target ?? '')) return bad('has no target commit');
  if (j.candidate == null && j.phase === 'refused' && j.refusal?.kind === 'final' && REFUSALS[j.refusal.code] === 'final') return { j, refused: true };
  if (!COMMIT.test(j.candidate ?? '')) return bad('has no candidate commit');
  // The one journal problem --archive may take over, for a run that has ended.
  if (j.phase !== 'done') return { ...bad(`is not done (phase ${j.phase ?? 'unset'})`), notDone: true };
  return { j };
}

// The Git command a person runs to remove worktree dir; Windows needs long paths allowed for a run's deep worktrees.
export function worktreeRemoveCommand(dir, { force = false, platform = process.platform } = {}) {
  return `git ${platform === 'win32' ? '-c core.longpaths=true ' : ''}worktree remove ${force ? '--force ' : ''}${printedArg(dir, platform)}`;
}

// DH-2562: what the private workflow route proves about landings: target(branch) is { ref } or { problem }, receipts() is
// { list } or { problem }; each is fetched once. When the route itself cannot be resolved, both give that error. A
// problem is the reason a landing's folder stays: origin is never asked in the route's place.
function privateProofs(project) {
  const first = (e) => e.message.split('\n')[0];
  let route;
  try { route = runRoute(project); } catch (e) { return { target: () => ({ problem: first(e) }), receipts: () => ({ problem: first(e) }) }; }
  const targets = new Map();
  let read;
  return {
    route,
    target(branch) {
      if (!targets.has(branch)) targets.set(branch, privateTarget(project, route, branch));
      return targets.get(branch);
    },
    receipts() {
      if (!read) {
        try {
          const ledger = fetchLedger(project, route);
          read = { list: ledger ? receipts(project, ledger) : [] };
        } catch (e) { read = { problem: `cannot read the backlog on ${route.alias}: ${first(e)}` }; }
      }
      return read;
    },
  };
}

// The target branch of a landing, freshly fetched from the private route: { ref }, or { problem } without any URL.
function privateTarget(project, route, branch) {
  let got;
  try { got = fetchBranch(project, branch, route); } catch (e) { return { problem: e.message.split('\n')[0] }; }
  if (got.ref) return got;
  return { problem: got.missing ? `integration target ${branch} is not on ${route.alias}` : got.error ? `cannot read ${branch} on ${route.alias}: ${route.detail(got.error)}` : `integration target ${branch} is not a branch name` };
}

// What a person runs to see whether the private integration branch holds every commit of a landing's folder; '' when the
// route or that branch cannot be read. It fetches first: hb keeps a ref of its own, so the ordinary <remote>/<branch> is
// often old (DH-2860).
function landedCheck(project, dir) {
  let route;
  try { route = runRoute(project); } catch { return ''; }
  const branch = routeIntegration(project, route) ?? integrationBranch(project);
  if (!branch) return '';
  const at = `git -C ${printedArg(dir)}`;
  return `; to check it yourself, run \`${at} fetch ${route.alias} ${branch}\`, then \`${at} log --oneline FETCH_HEAD..HEAD\`: no output of the second means that ${branch} on ${route.alias} holds every commit of this folder`;
}

const notOnPrivate = (project, route, branch, candidate, ref) => (git(project, 'merge-base', '--is-ancestor', candidate, ref).ok ? null
  : `the candidate ${candidate} is not on ${route.alias} ${branch}, so it stays`);

// Why the folder of a landing that is on the private target stays, or null when it may go. Its line names the two Git
// commands only when nothing but the receipt is missing or files are left over: git worktree remove refuses leftover
// files, so the line then names them and the forced form (DH-2226, DH-2234).
function landedFolder(project, wt, { branch, landed, problem }) {
  const st = worktreeGit(wt.path, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all']);
  if (!st.ok) return statusFailed(wt.path, st);
  const missing = problem ? `${problem}; ` : '';
  const inner = innerRepository(wt.path) ?? ignoredMedia(project, wt.path).reason;
  if (inner) return `${missing}${inner}`;
  const files = st.stdout.split('\n').filter(Boolean).map((l) => l.slice(3));
  if (files.length) return `${missing}${landed}, and the worktree holds ${files.length} uncommitted or untracked files that are not part of the landing (${files.slice(0, 3).join(', ')}): remove it and them with ${worktreeRemoveCommand(wt.path, { force: true })} and git branch -D ${branch}`;
  return problem ? `${missing}${landed}: remove it with ${worktreeRemoveCommand(wt.path)} and git branch -D ${branch}` : null;
}

// What a finished integration's journal, verify receipt and freshly fetched target prove: { ok, ... } when the
// worktree at this run is the integrated candidate on that target, { refused, ... } when it is the run branch of an
// integration refused for good without a candidate, { problem } otherwise, null when no journal exists. proofs() is null
// on origin; with a private route's, landed says that the candidate is on the target, also beside a missing receipt.
function integrationEvidence(project, wt, run, { receipts: list, origin, proofs }) {
  const got = journal(project, run.id);
  if (!got) return null;
  if (got.problem) return got;
  const { j } = got;
  const branch = `hb/${j.workflow}-${j.launch}`;
  if (wt.branch !== branch) return { problem: `integration journal ${j.launch} belongs to ${branch}, but the worktree is on ${wt.branch ?? 'a detached HEAD'}` };
  // No candidate means no receipt or ancestry to check; the branch, HEAD and cleanliness are rechecked before removal.
  if (got.refused) return { refused: true, branch, launch: j.launch, code: j.refusal.code };
  if (wt.sha !== j.candidate) return { problem: `integration candidate ${j.candidate} is not the worktree HEAD ${wt.sha}` };
  const proven = { branch, integration: j.integration, launch: j.launch, target: j.target, candidate: j.candidate };
  const priv = proofs();
  if (priv) {
    const target = priv.target(j.integration);
    const problem = target.problem ?? notOnPrivate(project, priv.route, j.integration, j.candidate, target.ref);
    if (problem) return { problem };
    const { alias } = priv.route;
    const read = priv.receipts();
    if (read.problem) return read;
    const unverified = verifyProblem(read.list, run.id, j, `the backlog on ${alias}`);
    if (unverified && verifyReceipts(read.list, run.id).length) return { problem: unverified };
    return { ...proven, landed: `the candidate is on ${alias} ${j.integration}`, ...(unverified ? { problem: unverified } : { ok: true, route: priv.route }) };
  }
  const unverified = verifyProblem(list, run.id, j);
  if (unverified) return { problem: unverified };
  const tip = origin.get(j.integration);
  if (!tip) return { problem: `integration target ${j.integration} is not on origin` };
  if (!git(project, 'merge-base', '--is-ancestor', j.candidate, tip).ok) return { problem: `integration candidate ${j.candidate} is not on the fetched origin ${j.integration}` };
  return { ok: true, ...proven, tip };
}

const verifyReceipts = (list, id) => list.filter(([, r]) => r && typeof r === 'object' && r.type === 'verify' && r.run === id);

// Why the receipts do not confirm integration run id's journal j (its integration, launch, target and candidate), or null.
function verifyProblem(list, id, j, where = 'the fetched backlog') {
  const found = verifyReceipts(list, id);
  if (!found.length) return `verify receipt for integration run ${id} is missing from ${where}`;
  const confirms = ([, r]) => r.integration === j.integration && r.integrated === j.candidate && r.range?.base === j.target && r.range?.head === j.candidate && r.launch === j.launch;
  return found.every(confirms) ? null : `verify receipt for run ${id} does not confirm ${j.integration} at ${j.candidate}`;
}

// Every receipt at L, historical and invalidated ones included, as [path, parsed] pairs; a receipt that cannot be read
// or parsed stops the plan, because its branch names might be the only thing protecting a ref.
// On recheck, only changed receipts still present at L need reading.
function receipts(project, L, changed, partBytes) {
  // About 150 bytes for each receipt, so this list stays small.
  const tree = must(project, ['ls-tree', '-r', '-z', L, '--', 'receipts/'], 'git ls-tree failed');
  const names = [], ids = [];
  for (const entry of tree.split('\0')) {
    if (!entry.endsWith('.json')) continue;
    const tab = entry.indexOf('\t');
    const name = entry.slice(tab + 1);
    if (changed && !changed.has(name)) continue;
    names.push(name);
    ids.push(entry.slice(0, tab).split(' ')[2]);
  }
  // Read in tree order by id so Git need not walk the tree again for each path.
  const out = [];
  for (const [{ id }, body] of readObjects(project, sizedObjects(project, ids), { partBytes })) {
    const name = names[out.length];
    if (!body) throw new Error(`cannot read receipt ${name} at ${L}: git has no readable object ${id}`);
    try { out.push([name, JSON.parse(body.toString('utf8'))]); } catch { throw new Error(`receipt ${name} is not valid JSON`); }
  }
  return out;
}

// The paths under dir at ledger commit L: names only, about 100 bytes for each file, so the list stays small.
const ledgerPaths = (project, L, dir) => must(project, ['ls-tree', '-r', '-z', '--name-only', L, '--', dir], 'git ls-tree failed').split('\0').filter(Boolean);

// Branch names a receipt names: a claim's top-level branch, a migrated claim's nested claim.branch, a non-commit string
// head, and a verify's integration. A null head names none. recheck.branch is a boolean attestation, not a ref.
// Malformed fields stop the plan. Map name -> the first receipt that names it.
function receiptRefs(list) {
  const refs = new Map();
  const add = (name, file) => { if (name && !refs.has(name)) refs.set(name, file); };
  for (const [file, r] of list) {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) throw new Error(`receipt ${file} is not a JSON object`);
    if (r.branch !== undefined) {
      if (typeof r.branch === 'string') add(r.branch, file);
      else if (!(r.type === 'recheck' && typeof r.branch === 'boolean')) throw new Error(`receipt ${file} has a malformed branch`);
    }
    if (r.claim !== undefined) {
      if (typeof r.claim !== 'object' || r.claim === null || Array.isArray(r.claim)) throw new Error(`receipt ${file} has a malformed claim`);
      if (r.claim.branch !== undefined) {
        if (typeof r.claim.branch !== 'string') throw new Error(`receipt ${file} has a malformed claim.branch`);
        add(r.claim.branch, file);
      }
    }
    if (r.head !== undefined && r.head !== null) {
      if (typeof r.head !== 'string') throw new Error(`receipt ${file} has a malformed head`);
      if (!COMMIT.test(r.head)) add(r.head, file);
    }
    if (r.integration !== undefined) {
      if (typeof r.integration !== 'string') throw new Error(`receipt ${file} has a malformed integration`);
      add(r.integration, file);
    }
    // A historical claim has no branch field: its task's branch is the one it worked on.
    const nested = typeof r.claim?.branch === 'string' && r.claim.branch;
    if (r.type === 'claim' && typeof r.branch !== 'string' && !nested) {
      if (typeof r.task !== 'string' || !r.task) throw new Error(`receipt ${file} has no task for its claim branch`);
      add(`hb/task/${r.task}`, file);
    }
  }
  return refs;
}

// Stages, each task file's baseline and integration, and the branches its receipts name, all at one ledger commit;
// null when there is no backlog. L is origin/hb/backlog's commit as the fetch left it, from the same ref listing as
// the branches. With a backlog ref but no usable task script the plan fails: the protected refs cannot be known. With
// lazy the stages are read when first asked for, and that read fails the same way.
function backlog(project, L, taskCache, lazy = false, partBytes) {
  if (!L) return null;
  // Receipts first: a malformed one stops the plan before the task script reads, and so before a removal writes the task cache.
  const all = receipts(project, L, null, partBytes);
  const files = taskFiles(project, L);
  let stages = lazy ? null : stagesAt(project, L, taskCache);
  return { get stages() { return stages ??= stagesAt(project, L, taskCache); }, files, refs: receiptRefs(all), receipts: all };
}

// Each task's stage at ledger commit L, CLOSED tasks included (--all), from the task script; throws when it cannot be read.
// taskCache 'read' (a listing) or 'write' (a removal and its recheck): how the script uses the project's task cache.
function stagesAt(project, L, taskCache) {
  const script = statePath(project, 'bin/task.mjs');
  if (!exists(script)) throw new Error(`hb/backlog is fetched but ${stateRel(project, 'bin/task.mjs')} is missing: refusing to clean without the task script`);
  // Every call reads through the project's own task cache (DH-1801, DH-1906), so after an earlier task read it starts no
  // git read of the ledger; at a fixed ledger commit it answers the same. A listing passes HB_TASK_CACHE=read, which reads
  // the stored cache and writes no cache file; an older task script ignores it and keeps the cache as any task read does.
  const cwd = path.resolve(project);
  const env = { ...process.env, HB_PROJECT: cwd };
  delete env.GIT_DIR;
  if (taskCache === 'read') env.HB_TASK_CACHE = 'read';
  else delete env.HB_TASK_CACHE;
  const r = run(process.execPath, [script, 'list', '--all', '--json', '--ref', L], { cwd, env, ...startEnv(env), allowFail: true });
  if (!r.ok) throw new Error(`task list failed: ${tail(r)}`);
  let list;
  try { list = JSON.parse(r.stdout); } catch { throw new Error('task list did not print JSON'); }
  if (!Array.isArray(list.tasks)) throw new Error('task list did not print its tasks');
  if (list.ledger !== L) throw new Error('backlog moved while reading');
  return new Map(list.tasks.map((t) => [t.id, t.stage]));
}

// Each task file's id, baseline and integration at ledger commit L: Map path -> meta.
function taskFiles(project, L) {
  const files = new Map();
  const g = git(project, 'grep', '-z', '-E', '^(id|baseline|integration):', L, '--', 'tasks/');
  if (!g.ok && g.status !== 1) throw new Error(`git grep failed: ${tail(g)}`);
  for (const line of g.stdout.split('\n').filter(Boolean)) {
    const [named, text] = line.split('\0');
    const file = named.slice(L.length + 1);
    const m = text.match(/^(\w+):\s*(.*?)\s*$/);
    const meta = files.get(file) ?? {};
    meta[m[1]] ??= m[2].replace(/^(['"])(.*)\1$/, '$2');
    files.set(file, meta);
  }
  return files;
}

// The names the ledger protects, each with its reason: a task file's baseline or integration that origin has, then
// a receipt's branch name.
function ledgerNames(files, refs, origin) {
  const kept = new Map();
  for (const meta of files.values()) {
    for (const v of [meta.baseline, meta.integration]) if (v && origin.has(v) && !kept.has(v)) kept.set(v, `baseline or integration of ${meta.id}`);
  }
  for (const [name, file] of refs) if (!kept.has(name)) kept.set(name, `named by receipt ${file}`);
  return kept;
}

// Why --archive may not take a worktree of tasks ids at these stages: a task that is not DONE or CLOSED.
function stageBarAt(stages, ids) {
  const open = ids.find((t) => !['DONE', 'CLOSED'].includes(stages.get(t)));
  return open === undefined ? null : stages.has(open) ? `task ${open} is ${stages.get(open)}` : `task ${open} is not on the backlog`;
}

// The freshly fetched backlog, read as the plan reads it; throws when there is none or it cannot be read.
export function fetchedBacklog(project) {
  must(project, ['fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*'], 'git fetch origin failed');
  const tasks = backlog(project, refs(project).origin.get('hb/backlog'));
  if (!tasks) throw new Error('origin has no hb/backlog: the task stages cannot be read');
  return tasks;
}
// Each task's stage on it (hb clean --records, DH-1651).
export const fetchedStages = (project) => fetchedBacklog(project).stages;

// Folder size in bytes from lstat alone, without the worktree's top-level .git file.
function size(dir, top = true) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (top && e.name === '.git') continue;
    const p = path.join(dir, e.name);
    n += e.isDirectory() ? size(p, false) : fs.lstatSync(p).size;
  }
  return n;
}

const order = (items) => KINDS.flatMap((k) => items.filter((i) => i.kind === k));
// Calls progress with `clean: <name> <seconds since the last call>s<extra>`.
function timer(progress) {
  let start = performance.now();
  return (name, extra = '') => {
    const t = performance.now();
    progress(`clean: ${name} ${((t - start) / 1000).toFixed(2)}s${extra}`);
    start = t;
  };
}

// gone is listed only when some worktree is gone, so the JSON of hb clean keeps its shape otherwise.
const goneKey = (gone) => (gone.length ? { gone } : {});
/** Plan: { remove, keep, gone }, arrays of { kind, name, reason, sha, ... } (gone: worktrees whose folder is gone,
 * listed and never removed); throws when the plan cannot be made. With archive, a finished task's worktree kept only
 * for its own commits, changes, an unfinished journal or the several failed runs that share it is listed for removal
 * after an archive (DH-1540, DH-2681); now is the clock for that. On a private workflow route the plan covers the folders
 * of landings only, and landingsOnly names the route (DH-2562). */
export function cleanPlan(project, opts) {
  const { remove, keep, gone, engines, estimates, landings } = completePlan(project, opts);
  return { remove, keep, ...goneKey(gone), engines, estimates, ...landingsKey(landings) };
}
const landingsKey = (alias) => (alias ? { landingsOnly: alias } : {});

// The plan plus what the removal needs to re-verify: origin's path when it is a directory (null for a URL, which is
// re-read), the ledger commit the plan read, and the view of that commit a recheck starts from (origin's refs, task
// files and receipts).
// progress receives one `clean: <phase> <seconds>s` line as each phase ends (DH-1612). only (a run's retirement) says which
// items to plan, by kind and by name or path: no other item is examined, and the task stages are read when a planned task
// branch first needs one (DH-2786). It also leaves old releases and builds (DH-2317), the workflow copies of finished runs
// (DH-2320), the message folders runs left behind (DH-3140) and the report of unused engine homes and programs (DH-2321, engines; it removes nothing) unread. partBytes
// is about how much of the receipts one git call reads (readObjects).
function completePlan(project, { cwd = process.cwd(), archive = false, now = new Date(), progress = () => {}, taskCache = 'read', only, completedWorktreesOnly = false, partBytes } = {}) {
  if (completedWorktreesOnly && archive) throw new Error('completed worktrees cannot be combined with archive');
  const phase = timer(progress);
  const url = git(project, 'remote', 'get-url', 'origin');
  if (!url.ok) throw new Error('no origin remote');
  // The run list first: when it is unusable the plan fails before any git work.
  const listings = engineListings(project, { limit: LIST_LIMIT, fresh: completedWorktreesOnly });
  const runs = archonRuns(project, () => listings);
  phase('runs');
  const [main, ...others] = worktrees(project);
  const byPath = new Map();
  for (const r of runs) if (r.working_path) byPath.set(key(r.working_path), [...(byPath.get(key(r.working_path)) ?? []), r]);
  // DH-2562: on a private workflow route the plan is for the folders of landings only, those of an integration run or of a
  // run with an integration journal, and origin's branches and backlog say nothing about them. landings is the route then.
  const { alias } = workflowConfig(project, routeGit);
  const isLanding = (w) => (byPath.get(key(w.path)) ?? []).some((r) => currentWorkflow(r.workflow_name) === 'hornbook-integrate' || journal(project, r.id));
  const asked = only && others.filter((w) => only({ kind: 'worktree', name: w.path, path: w.path }));
  const landings = alias !== 'origin' && !archive && !completedWorktreesOnly && (!only || (asked.length > 0 && asked.every(isLanding))) ? alias : null;
  const releases = !only && !landings;
  const planned = (kind, name) => (!landings || kind === 'worktree') && (!only || only({ kind, name, path: name }));
  if (!landings) must(project, ['fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*'], 'git fetch origin failed');
  phase('fetch');
  const { local, origin, defaultBranch } = refs(project);
  const holds = holdsOf(project, runs);
  const latest = !archive && releases ? new Map() : null;
  const checked = verdicts(project, latest);
  const ledger = origin.get('hb/backlog');
  const tasks = landings ? null : backlog(project, ledger, taskCache, Boolean(only), partBytes);
  phase('backlog');

  // Kept names of rule (iii) with their reasons; a task's own stage wins over a baseline, integration or receipt reason.
  const kept = tasks ? ledgerNames(tasks.files, tasks.refs, origin) : new Map();
  const keptReason = (name) => {
    const id = name.match(CANDIDATE)?.[1];
    if (id !== undefined) {
      if (!tasks) return 'no backlog';
      const stage = tasks.stages.get(id);
      return stage === undefined ? `task ${id} is not on the backlog` : `task ${id} is ${stage}`;
    }
    return name === defaultBranch ? "origin's default branch" : kept.get(name) ?? null;
  };
  // A task branch is kept at every stage, so this asks for none.
  const isKept = (name) => name === 'hb/backlog' || name.startsWith('hb/keep/') || CANDIDATE.exec(name)?.[1] !== undefined || keptReason(name) !== null;
  const targets = [...origin].filter(([name]) => isKept(name));

  // Every hb ref tip some target contains, in one git call per 200 distinct target tips (repeated --merged lists the
  // refs reachable from any of them); 200 keeps the command line far below Windows' 32767 characters.
  const reachable = new Set();
  const tipList = [...new Set(targets.map(([, tip]) => tip))];
  for (let i = 0; i < tipList.length; i += 200) {
    const out = must(project, ['for-each-ref', '--format=%(objectname)', ...tipList.slice(i, i + 200).flatMap((tip) => ['--merged', tip]), 'refs/heads/hb', 'refs/remotes/origin/hb'], 'git for-each-ref failed');
    for (const sha of out.split('\n').filter(Boolean)) reachable.add(sha);
  }
  const hbCount = [...local.keys(), ...origin.keys()].filter((name) => name.startsWith('hb/')).length;
  phase('reachability', ` (${hbCount} hb branches, ${targets.length} kept branches)`);
  // An hb tip outside that set is not merged. Any other commit, and a detached HEAD, is named lazily: the first target,
  // in targets' order, among the origin refs that contain it, in one git call per distinct commit; an unknown commit is
  // not merged.
  const merged = new Map();
  for (const [name, sha] of [...local, ...origin]) if (name.startsWith('hb/') && !reachable.has(sha)) merged.set(sha, null);
  const mergedInto = (sha) => {
    if (!merged.has(sha)) {
      const r = git(project, 'for-each-ref', '--format=%(refname)', '--contains', sha, 'refs/remotes/origin');
      const containing = new Set(r.ok ? r.stdout.split('\n').filter(Boolean) : []);
      merged.set(sha, targets.find(([name]) => containing.has(`refs/remotes/origin/${name}`))?.[0] ?? null);
    }
    return merged.get(sha);
  };
  const unmerged = `has commits not on any kept branch (${targets.length} checked)`;
  // Rules (iii) and (iv) of a candidate; null when it may be removed.
  const branchRule = (name, sha) => heldReason(holds, null, name) ?? keptReason(name) ?? (mergedInto(sha) ? null : unmerged);
  const mainRule = (name) => (main.branch === name ? 'checked out in the main checkout' : null);
  // A retire-mode worktree leaves its branch behind, so that branch gets the same protections as the ordinary loop:
  // the always-kept names, the run/task-branch gate, the main checkout and then the task/receipt and merged rules.
  // Only an integration's journal-matched branch may pass the gate, and only for the worktree it matched.
  const retireBranchRule = (name, sha, evidenceBranch) => {
    if (name === 'hb/backlog') return 'hb/backlog is always kept';
    if (name.startsWith('hb/keep/')) return 'hb/keep branches are always kept';
    if (!CANDIDATE.test(name) && !evidenceBranch) return 'not a run or task branch';
    return mainRule(name) ?? branchRule(name, sha);
  };

  const own = repositoryOf(path.resolve(project));
  const recovery = recoveryCheck(project, { ledger, receipts: tasks?.receipts ?? [], runs, holds, key, foreign: r => foreignRun(r, own, true), ownerProblem });
  const recoveryBranches = new Map();
  // Why --archive may not take a worktree: a task that is not DONE or CLOSED, or a branch other than an unprotected
  // hb/ run branch. An unmerged branch is no bar: its commits go into the bundle, and the branch stays.
  const stageBar = (ids) => (tasks ? stageBarAt(tasks.stages, ids) : 'no backlog');
  const archiveBranchBar = (name) => {
    if (!name) return null;
    if (!name.startsWith('hb/') || name === 'hb/backlog' || name.startsWith('hb/keep/') || name.startsWith('hb/task/')) return `branch ${name} is not a run branch`;
    const why = mainRule(name) ?? keptReason(name);
    return why && `branch ${name}: ${why}`;
  };
  const statusBar = (dir) => {
    const st = worktreeGit(dir, ['--no-optional-locks', 'status', '--porcelain']);
    return st.ok ? null : statusFailed(dir, st);
  };
  const tips = targets.map(([, tip]) => tip);
  // ids: the tasks whose stage lets --archive take it, for the recheck after a ledger move.
  const toArchive = (item, why, ids) => {
    item.bytes = size(item.path);
    item.reason = `${why}; --archive saves it to ${stateRel(project, 'archive')}/<date>/ first; ${mb(item.bytes)} MB`;
    remove.push(item);
    RETIRE.set(item, { mode: 'archive', tips, tasks: ids });
  };

  // The private route's proofs, or null on origin: resolved once per plan, only when a journal reaches them.
  let priv;
  const proofs = () => (alias === 'origin' ? null : priv ??= privateProofs(project));
  const estimates = !latest ? undefined : { successful: { count: 0, bytes: 0 }, failed: { count: 0, bytes: 0 } };
  const classify = estimates && outcomes(latest, runs);
  const successful = new Map();

  const remove = [];
  const keep = [];
  const gone = [];
  const removedBranches = new Set();
  const decidedBranches = new Set();
  for (const wt of others.filter((w) => !w.bare && planned('worktree', w.path) && (!landings || isLanding(w)))) {
    const hold = heldReason(holds, wt.path, wt.branch);
    if (hold) {
      keep.push({ kind: 'worktree', name: wt.path, reason: hold, path: wt.path, branch: wt.branch, sha: wt.sha, bytes: null });
      continue;
    }
    const used = byPath.get(key(wt.path));
    const foreign = used?.map((r) => foreignRun(r, own)).find(Boolean);
    const { watch, why, branch } = foreign || landings ? {} : recovery(wt, used ?? []);
    if (wt.branch && (foreign || why)) recoveryBranches.set(wt.branch, foreign || why);
    if (branch && why) recoveryBranches.set(branch, why);
    if (!used) {
      if (why) {
        keep.push({ kind: 'worktree', name: wt.path, reason: why, path: wt.path, branch: wt.branch, sha: wt.sha, bytes: null });
        continue;
      }
      // A worktree in an Archon home that no run of this project names: listed, so it does not stay unseen. Under
      // --archive it goes once nothing changed in it for 6 hours (a run Archon does not list yet may still use it).
      if (!ARCHON_WORKTREE.test(wt.path) || isBaseline(wt) || isTemp(wt)) continue;
      const item = { kind: 'worktree', name: wt.path, reason: 'has no run record', path: wt.path, branch: wt.branch, sha: wt.sha, bytes: null };
      if (watch) RECOVERY.set(item, owners([]));
      const bar = !archive ? null : inside(project, wt.path) || inside(cwd, wt.path) ? 'contains the project folder or the current directory'
        : now.getTime() - newest(wt.path) < NO_OWNER_MS ? 'it changed in the last 6 hours'
          : archiveBranchBar(wt.branch) ?? stageBar(wt.branch ? branchTasks(wt.branch) : []) ?? statusBar(wt.path);
      if (!archive || bar) {
        if (bar) item.reason += `; ${bar}`;
        (bar === GONE ? gone : keep).push(item);
      } else toArchive(item, `has no run record, and its branch names no open task`, wt.branch ? branchTasks(wt.branch) : []);
      continue;
    }
    // A journal speaks only for a finished integration; a failure with a journal that cannot prove one keeps it.
    const evidence = new Map();
    for (const r of used) if (r.status === 'completed' || r.status === 'failed') evidence.set(r.id, integrationEvidence(project, wt, r, { receipts: tasks?.receipts ?? [], origin, proofs }));
    // archiving: a journal that is only not done is no problem, as --archive saves the worktree's work first.
    const problem = (r, archiving = false) => {
      const ev = evidence.get(r.id);
      if (ev?.ok) return null;
      if (ev?.refused) return ownerProblem(r);
      if (ev?.problem && !(archiving && ev.notDone)) return ev.problem;
      if (r.status === 'cancelled') return null;
      if (r.status === 'failed') return failedRecorded(checked.get(r.id)) ? ownerProblem(r) : `run ${r.id} is failed and hb has not recorded a blocked verdict; run hb run --check ${r.id}`;
      if (r.status === 'completed') return checked.has(r.id) && !['interrupted', 'retired'].includes(checked.get(r.id)) ? null : `hb has not checked run ${r.id}; run hb run --check ${r.id}`;
      return `run ${r.id} is ${r.status}`;
    };
    const unsafe = foreign ?? used.map(problem).find(Boolean);
    // A refused-for-good integration's own evidence wins over the blocked verdict hb run --check records for that run.
    const refused = used.filter((r) => evidence.get(r.id)?.refused);
    const retirable = used.filter((r) => !refused.includes(r) && r.status === 'failed' && failedRecorded(checked.get(r.id)) && !ownerProblem(r));
    const integrated = used.filter((r) => evidence.get(r.id)?.ok);
    const ids = (list) => list.map((r) => r.id).join(', ');
    const branchKeep = () => {
      if (!wt.branch) return mergedInto(wt.sha) ? null : `detached HEAD: ${unmerged}`;
      const why = CANDIDATE.test(wt.branch) ? mainRule(wt.branch) ?? branchRule(wt.branch, wt.sha) : 'not a run or task branch';
      return why && `branch ${wt.branch}: ${why}`;
    };
    const noChoice = `runs ${ids(retirable)} are failed and blocked; refusing to choose which one retires the worktree`;
    let mode = null;
    let reason = inside(project, wt.path) || inside(cwd, wt.path) ? 'contains the project folder or the current directory' : unsafe;
    if (!reason && refused.length && used.length > 1) reason = `runs ${ids(used)} share the worktree of refused integration run ${ids(refused)}; not retiring an ambiguous worktree`;
    else if (!reason && refused.length) mode = 'refused';
    else if (!reason && retirable.length && integrated.length) reason = `runs ${ids([...retirable, ...integrated])} mix a failed run and a finished integration; not retiring an ambiguous worktree`;
    else if (!reason && retirable.length > 1) reason = noChoice;
    else if (!reason && integrated.length > 1) reason = `runs ${ids(integrated)} each claim a finished integration; not retiring an ambiguous worktree`;
    else if (!reason && integrated.length) mode = 'integration';
    else if (!reason && retirable.length) {
      mode = 'abandon';
      if (!wt.branch && !mergedInto(wt.sha)) reason = `detached HEAD: ${unmerged}`;
    } else if (!reason) { mode = 'complete'; reason = branchKeep(); }
    // On a private route a landing's folder goes only as a proven or a refused landing, never as an ordinary run's.
    if (landings && ['complete', 'abandon'].includes(mode)) {
      const r = used.find((u) => !journal(project, u.id) && currentWorkflow(u.workflow_name) === 'hornbook-integrate');
      reason = r ? `integration run ${r.id} has no landing record` : `the landing of run ${ids(used)} was cancelled, so nothing proves it`;
      reason += landedCheck(project, wt.path);
    }
    const landed = used.length === 1 && evidence.get(used[0].id);
    let media = null;
    if (landed?.landed && (!reason || reason === landed.problem)) reason = landedFolder(project, wt, landed);
    else if (!reason) {
      const st = worktreeGit(wt.path, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all']);
      reason = !st.ok ? statusFailed(wt.path, st) : st.stdout.trim() ? 'has uncommitted changes' : innerRepository(wt.path);
      if (!reason) ({ files: media, reason } = ignoredMedia(project, wt.path));
    }
    const item = { kind: 'worktree', name: wt.path, reason, path: wt.path, branch: wt.branch, sha: wt.sha, bytes: null };
    if (reason === GONE) { gone.push(item); continue; }
    if (why) {
      item.reason = reason ? `${reason}; ${why}` : why;
      keep.push(item);
      continue;
    }
    if (watch) RECOVERY.set(item, owners(used));
    if (reason && archive) {
      // Only the five reasons a saved archive answers: the worktree's own commits, its changes, its ignored media, an
      // unfinished journal and several failed runs on it (no run is abandoned here, so none has to be chosen), and only for
      // runs that ended, were checked and have no live owner, of a task that is DONE or CLOSED.
      const ended = used.every((r) => ['completed', 'failed', 'cancelled'].includes(r.status) && !problem(r, true) && !ownerProblem(r));
      const own = [`branch ${wt.branch}: ${unmerged}`, `detached HEAD: ${unmerged}`, 'has uncommitted changes', noChoice].includes(reason) || reason === unsafe || media?.length > 0;
      const ids = used.map((r) => taskIdInRun(r.user_message));
      // A run of another repository is never archived here: that repository owns its worktree.
      const bar = foreign || !ended || !own || inside(project, wt.path) || inside(cwd, wt.path) || ids.includes(null) ? true
        : archiveBranchBar(wt.branch) ?? stageBar(ids) ?? statusBar(wt.path);
      const why = reason === noChoice ? `failed runs ${retirable.map((r) => r.id).join(', ')} share the worktree` : media ? `it holds ${media.length} media file${media.length === 1 ? '' : 's'} that Git ignores` : reason;
      if (!bar) { toArchive(item, `${why}; task ${[...new Set(ids)].map((t) => `${t} is ${tasks.stages.get(t)}`).join(', ')}`, ids); continue; }
    }
    if (reason) { keep.push(item); continue; }
    item.bytes = size(wt.path);
    item.reason = `runs ${used.map((r) => `${r.id} ${r.status}`).join(', ')}; ${mb(item.bytes)} MB`;
    const group = classify && (mode === 'complete' || mode === 'abandon') && classify(used);
    if (group) {
      estimates[group].count++;
      estimates[group].bytes += item.bytes;
      if (group === 'successful' && mode === 'complete') successful.set(item, owners(used));
    }
    remove.push(item);
    if (mode === 'complete') {
      if (wt.branch) removedBranches.add(wt.branch);
      continue;
    }
    const by = mode === 'integration' ? integrated[0] : mode === 'refused' ? refused[0] : retirable[0];
    RETIRE.set(item, mode === 'abandon' ? { mode, run: by.id } : { mode, run: by.id, evidence: evidence.get(by.id) });
    // Abandon and git worktree remove both leave the branch; it goes only when the ordinary rules allow it, and a
    // refused integration's branch always stays as its record.
    if (wt.branch) {
      decidedBranches.add(wt.branch);
      const evidenceBranch = mode === 'integration' && RETIRE.get(item).evidence?.branch === wt.branch;
      const why = mode === 'refused' ? `record of refused integration run ${by.id} (${evidence.get(by.id).code}); always kept`
        : RETIRE.get(item).evidence?.route ? `the branch of a finished landing stays on ${alias}; when nobody needs it, remove it with git branch -D ${wt.branch}`
          : retireBranchRule(wt.branch, wt.sha, evidenceBranch);
      (why ? keep : remove).push({ kind: 'branch', name: wt.branch, sha: wt.sha, reason: why ?? `merged into ${mergedInto(wt.sha)}` });
    }
  }

  // Baseline checkouts of runs that ended. The folder name is hb's own and git lists the checkout as this
  // repository's worktree, so it is hb's; it holds no branch, and its commit must be on a kept branch.
  for (const wt of others.filter((w) => isBaseline(w) && planned('baseline-checkout', w.path) && !byPath.has(key(w.path)) && !heldReason(holds, w.path, w.branch))) {
    const present = exists(wt.path);
    const reason = (inside(project, wt.path) || inside(cwd, wt.path) ? 'contains the project folder or the current directory' : null)
      ?? baselineInUse(wt.path, runs) ?? (mergedInto(wt.sha) ? null : `detached HEAD: ${unmerged}`) ?? (present ? dirty(wt.path) : null);
    const item = { kind: 'baseline-checkout', name: wt.path, reason, path: wt.path, branch: null, sha: wt.sha, bytes: null };
    if (reason) { keep.push(item); continue; }
    item.bytes = present ? size(wt.path) : 0;
    item.reason = `baseline checkout of a run that ended; ${present ? `${mb(item.bytes)} MB` : 'its folder is gone'}`;
    remove.push(item);
  }

  // Temporary worktrees a killed check left: detached, hb's own folder name, no run uses them.
  for (const wt of others.filter((w) => isTemp(w) && planned('temp-worktree', w.path) && !byPath.has(key(w.path)) && !heldReason(holds, w.path, w.branch))) {
    const present = exists(wt.path);
    const reason = (inside(project, wt.path) || inside(cwd, wt.path) ? 'contains the project folder or the current directory' : null)
      ?? tempInUse(wt.path) ?? (present ? dirty(wt.path) : null);
    const item = { kind: 'temp-worktree', name: wt.path, reason, path: wt.path, branch: null, sha: wt.sha, bytes: null };
    if (reason) { keep.push(item); continue; }
    item.bytes = present ? size(wt.path) : 0;
    item.reason = `temporary worktree a stopped check left; ${present ? `${mb(item.bytes)} MB` : 'its folder is gone'}`;
    remove.push(item);
  }

  phase('worktrees');
  const holder = new Map(others.filter((w) => w.branch).map((w) => [w.branch, w.path]));
  for (const [name, sha] of [...local].sort()) {
    if (!CANDIDATE.test(name) || !planned('branch', name) || removedBranches.has(name) || decidedBranches.has(name)) continue;
    const why = heldReason(holds, holder.get(name), name) ?? mainRule(name) ?? (holder.has(name) ? `checked out by worktree ${holder.get(name)}${exists(holder.get(name)) ? '' : ', whose folder is gone'}` : recoveryBranches.get(name) ?? branchRule(name, sha));
    (why ? keep : remove).push({ kind: 'branch', name, reason: why ?? `merged into ${mergedInto(sha)}`, sha });
  }
  const originPath = url.stdout.trim();
  // A URL (scheme:// or scp-like host:path) is never the local remote; a path, relative ones too, is read against the project.
  const isPath = !/^[a-z][a-z0-9+.-]*:\/\//i.test(originPath) && !/^[^/\\]{2,}:/.test(originPath);
  const localRemote = isPath && inside(path.resolve(project, originPath), path.join(storeDir(), 'remotes'));
  for (const [name, sha] of [...origin].sort()) {
    if (!CANDIDATE.test(name) || !planned('origin-branch', name)) continue;
    const why = heldReason(holds, holder.get(name), name) ?? recoveryBranches.get(name) ?? branchRule(name, sha) ?? (localRemote ? null : 'origin is not the local remote');
    (why ? keep : remove).push({ kind: 'origin-branch', name, reason: why ?? `merged into ${mergedInto(sha)}`, sha });
  }
  phase('branches');
  let engines;
  if (releases && !completedWorktreesOnly) {
    const r = releasePlan(project, { runs, verdicts: checked, foreign: (row) => foreignRun(row, own) });
    remove.push(...r.remove);
    keep.push(...r.keep);
    phase('releases');
    const c = copyPlan(project, { verdicts: checked, listings, holds });
    remove.push(...c.remove);
    keep.push(...c.keep);
    phase('workflow-copies');
    const m = messagePlan(project, { verdicts: checked, listings, holds });
    remove.push(...m.remove);
    keep.push(...m.keep);
    phase('message-folders');
    const b = browserPlan();
    remove.push(...b.remove);
    keep.push(...b.keep);
    phase('browser-folders');
    engines = engineReport(project, { listings, verdicts: checked, foreign: (row) => foreignRun(row, own) });
    phase('engines');
  }
  if (completedWorktreesOnly) {
    for (const item of remove) if (item.kind === 'worktree' && !successful.has(item)) {
      keep.push({ ...item, reason: 'outside successful selection; ' + item.reason });
    }
  }
  return { estimates, successful, remove: completedWorktreesOnly ? [...successful.keys()] : order(remove), keep: order(keep), gone: order(gone), engines, landings, remote: {
    path: isPath ? path.resolve(project, originPath) : null, ledger: ledger ?? null,
    view: { origin, files: tasks?.files ?? new Map(), receipts: tasks?.receipts ?? [] },
  } };
}

const line = (verb, i) => `${verb} ${i.kind} ${i.name}: ${i.reason}`;

export function formatClean({ remove, keep, gone = [], removed = [], failed = [], engines, estimates, landingsOnly }) {
  const count = (k) => remove.filter((i) => i.kind === k).length;
  const sum = (k) => remove.filter((i) => i.kind === k).reduce((n, i) => n + (i.bytes ?? 0), 0);
  const bytes = sum('worktree');
  return [
    ...order([...remove.map((i) => ({ ...i, verb: 'remove' })), ...keep.map((i) => ({ ...i, verb: 'keep' })), ...gone.map((i) => ({ ...i, verb: 'gone' }))]).map((i) => line(i.verb, i)),
    ...Object.entries(estimates ?? {}).map(([name, g]) => `${name}: ${g.count} worktrees (${g.bytes} bytes)`),
    ...(landingsOnly ? [`private workflow route ${landingsOnly}: only the folders of landings go here and nothing else is cleaned; branches, the folders of other runs, saved releases, workflow copies, message folders and browser folders stay`] : []),
    `total: remove ${count('worktree')} worktrees (${mb(bytes)} MB), ${count('branch')} branches, ${count('origin-branch')} origin branches${count('baseline-checkout') ? `, ${count('baseline-checkout')} baseline checkouts (${mb(sum('baseline-checkout'))} MB)` : ''}${count('temp-worktree') ? `, ${count('temp-worktree')} temp worktrees (${mb(sum('temp-worktree'))} MB)` : ''}${count('release') ? `, ${count('release')} releases (${mb(sum('release'))} MB)` : ''}${count('build') ? `, ${count('build')} builds (${mb(sum('build'))} MB)` : ''}${count(COPY_KIND) ? `, ${count(COPY_KIND)} workflow copies (${mb(sum(COPY_KIND))} MB)` : ''}${count(MESSAGE_KIND) ? `, ${count(MESSAGE_KIND)} message folders (${mb(sum(MESSAGE_KIND))} MB)` : ''}${count(BROWSER_KIND) ? `, ${count(BROWSER_KIND)} browser folders (${mb(sum(BROWSER_KIND))} MB)` : ''}; keep ${keep.length} items${gone.length ? `; ${gone.length} gone` : ''}`,
    ...(engines ? engineLines(engines) : []), ...removed.map(removedLine), ...failed.map((i) => line('failed', i)),
  ].join('\n');
}

// A completed worktree took its branch with it through archon complete; an abandoned or integration one leaves that
// branch for its own listed item, if it is removable at all.
const removedLine = (i) => {
  if (i.kind !== 'worktree') return `removed ${i.kind} ${i.name}`;
  if (i.archive) return `removed worktree ${i.name}; archived ${i.archive.length ? i.archive.join(', ') : 'nothing, as it held no commit or change of its own'}${i.branch ? '; its branch stays' : ''}`;
  return i.branch && !RETIRE.has(i) ? `removed worktree ${i.name} (branch ${i.branch})` : `removed worktree ${i.name}`;
};

// archon workflow abandon, accepted only when Archon reports it cancelled the run and released this very checkout.
function abandonRun(project, id, dir) {
  // The run is abandoned through the engine home that owns it.
  const found = runHomeFor(project, id);
  const env = withLongPaths(found ? { ...archonEnv(), ARCHON_HOME: found.home } : archonEnv());
  const bin = found?.bin ?? archonBin(project);
  const version = found?.version ?? toolVersion(bin);
  const r = run(bin, workflowArgs(version, ['workflow', 'abandon', id, '--json']), { env, cwd: project, allowFail: true });
  if (!r.ok) return operatorCli(version) && r.status === 2 ? { ...r, stderr: refusal(r) } : r;
  let out;
  try { out = JSON.parse(r.stdout); } catch { return { ok: false, stderr: `archon workflow abandon ${id} did not print JSON` }; }
  if (operatorCli(version) && out?.ok === true && Array.isArray(out.runs)) {
    const row = out.runs.find(item => item.runId === id);
    const detail = row && archonTry(bin, project, ['workflow', 'get', id, '--json'], 60000, env);
    out = { ok: detail?.id === id, status: detail?.status, releasedWorktrees: row?.releasedWorktrees };
  }
  if (out?.ok !== true || out?.status !== 'cancelled') return { ok: false, stderr: `archon workflow abandon ${id} did not cancel the run (status ${out?.status ?? 'unknown'})` };
  try { recordCancel(project, id); } catch (e) { return { ok: false, stderr: `archon workflow abandon cancelled run ${id}, but the move to cancelled was not recorded in the run journal: ${e.message}` }; }
  const released = Array.isArray(out.releasedWorktrees) ? out.releasedWorktrees : [];
  if (!released.some((w) => typeof w?.path === 'string' && key(w.path) === key(dir))) return { ok: false, stderr: `archon workflow abandon ${id} did not confirm retiring the worktree` };
  return { ok: true, stdout: r.stdout, stderr: r.stderr, status: r.status };
}

// DH-2167: a run retired as failed (the status clean abandons) that Archon has now cancelled gets its retirement restated
// with the new status, so the review, which holds a retirement to Archon's listing, accepts it. Any other last line stays.
function recordCancel(project, id) {
  const last = journalLines(project).filter((r) => r.run === id).at(-1);
  if (settledRunLine(last)?.verdict !== 'retired' || last.archonStatus !== 'failed') return;
  const { run, workflow, retired, reason, by, retiredAt } = last;
  appendRunsLine(project, { run, workflow, retired, reason, by, retiredAt, archonStatus: 'cancelled', archonStatusFrom: 'failed', abandonedBy: 'hb clean', abandonedAt: new Date().toISOString() });
}

// DH-1934: archon complete, through the engine whose home holds the worktree (Archon finds a branch only in its own
// home's records). When that engine left it (with no record Archon prints `Not found` and exits 0) or is not installed
// here, git removes it, never forced, and the branch goes only at the listed commit. A worktree in no known home keeps
// the active engine. A non-zero complete stays the item's failure.
function completeWorktree(project, item) {
  const engine = engineOf(project, item.path);
  const release = engine ? null : activeRelease(project);
  const args = operatorCli(engine ? engine.version : release.tools.archon.version)
    ? ['isolation', 'complete', '--branch', item.branch]
    : ['complete', item.branch];
  if (!engine) return run(archonBin(project), args, { env: withLongPaths(archonEnv(release)), cwd: project, allowFail: true });
  if (engine.bin) {
    const r = run(engine.bin, args, { env: withLongPaths({ ...archonEnv(engine.version), ARCHON_HOME: engine.home }), cwd: project, allowFail: true });
    if (!r.ok || !exists(item.path)) return r;
  }
  const removed = removeWorktree(project, item.path);
  return removed.ok ? git(project, 'update-ref', '-d', `refs/heads/${item.branch}`, item.sha) : removed;
}

// Why an item may no longer be removed as planned, or null. Re-read before each removal: checkouts, run records and
// origins change too.
function changed(project, item, ledger, receipts, fresh) {
  const now = worktrees(project);
  const branch = ['branch', 'origin-branch'].includes(item.kind) ? item.name : item.branch;
  const hold = heldReason(heldStops(project), item.path ?? now.find((wt) => wt.branch === branch)?.path, branch);
  if (hold) return hold;
  if (item.kind === 'baseline-checkout') {
    const wt = now.find((w) => key(w.path) === key(item.path));
    if (!wt || !isBaseline(wt) || wt.sha !== item.sha) return 'moved or changed checkout since the listing';
    try { return baselineInUse(item.path, archonRuns(project)) ?? (exists(item.path) ? dirty(item.path) : null); } catch (e) { return e.message; }
  }
  if (item.kind === 'temp-worktree') {
    const wt = now.find((w) => key(w.path) === key(item.path));
    if (!wt || !isTemp(wt) || wt.sha !== item.sha) return 'moved or changed checkout since the listing';
    return tempInUse(item.path) ?? (exists(item.path) ? dirty(item.path) : null);
  }
  if (item.kind === 'worktree') {
    const wt = now.find((w) => key(w.path) === key(item.path));
    if (!wt || wt.branch !== item.branch || wt.sha !== item.sha) return 'moved or changed checkout since the listing';
    const retire = RETIRE.get(item);
    if (fresh) {
      const users = fresh.filter(r => r.working_path && key(r.working_path) === key(wt.path));
      const holds = holdsOf(project, fresh);
      const own = repositoryOf(path.resolve(project));
      const check = recoveryCheck(project, { ledger, receipts, runs: fresh, holds, key, foreign: r => foreignRun(r, own, true), ownerProblem });
      const { watch, why } = check(wt, users);
      const reason = heldReason(holds, wt.path, wt.branch) ?? why;
      if (reason) return reason;
      // Attribution appeared after planning an ordinary, unlocked abandonment. Its ledger was never fenced.
      if (watch && !RECOVERY.has(item)) return 'coordinator recovery evidence changed since the listing';
      if (RECOVERY.has(item)) {
        if (owners(users) !== RECOVERY.get(item)) return 'sharing runs changed since the listing';
        for (const r of users) {
          if (!['completed', 'failed', 'cancelled'].includes(r.status)) return `run ${r.id} is ${r.status} since the listing`;
          const problem = ownerProblem(r) ?? foreignRun(r, own);
          if (problem) return problem;
        }
      }
    }
    // An archive item's changes go into its diff before removal.
    if (retire?.mode === 'archive') return null;
    const st = worktreeGit(item.path, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all']);
    if (!st.ok || st.stdout.trim()) return 'has uncommitted changes';
    const inner = innerRepository(item.path) ?? ignoredMedia(project, item.path).reason;
    if (inner) return inner;
    if (retire?.mode === 'abandon') {
      const got = journal(project, retire.run);
      if (got) return got.problem ?? `an integration journal for run ${retire.run} appeared since the listing`;
      const run = fresh.find((r) => r.id === retire.run);
      if (!run) return `run ${retire.run} is no longer listed by Archon`;
      if (isOperatorStop(run)) return `run ${run.id} has an unresolved operator stop; inspect it with hb run --check ${run.id}`;
      if (!run.working_path || key(run.working_path) !== key(wt.path)) return `run ${run.id} changed checkout since the listing`;
      if (run.status !== 'failed') return `run ${retire.run} is ${run.status} since the listing`;
      if (!failedRecorded(verdicts(project).get(retire.run))) return `run ${retire.run} has no blocked verdict since the listing`;
      const owner = ownerProblem(run);
      if (owner) return owner;
    } else if (retire?.mode === 'integration') {
      const got = journal(project, retire.run);
      if (!got) return `integration journal for run ${retire.run} disappeared since the listing`;
      if (got.problem) return got.problem;
      const { j } = got;
      const ev = retire.evidence;
      if (j.integration !== ev.integration || j.launch !== ev.launch || j.candidate !== ev.candidate || j.target !== ev.target) return 'integration journal changed since the listing';
      if (ev.route) {
        const target = privateTarget(project, ev.route, ev.integration);
        return target.problem ?? notOnPrivate(project, ev.route, ev.integration, ev.candidate, target.ref);
      }
      const fetched = git(project, 'fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*');
      if (!fetched.ok) return `git fetch origin failed: ${tail(fetched)}`;
      const tip = refs(project).origin.get(ev.integration);
      if (!tip) return `integration target ${ev.integration} is not on origin`;
      if (!git(project, 'merge-base', '--is-ancestor', ev.candidate, tip).ok) return `integration candidate ${ev.candidate} is not on the fetched origin ${ev.integration}`;
    } else if (retire?.mode === 'refused') {
      const got = journal(project, retire.run);
      if (!got) return `integration journal for run ${retire.run} disappeared since the listing`;
      if (got.problem) return got.problem;
      if (!got.refused || got.j.launch !== retire.evidence.launch || got.j.refusal.code !== retire.evidence.code) return 'integration journal changed since the listing';
      let runs;
      try { runs = archonRuns(project); } catch (e) { return e.message; }
      const stop = runs.find((r) => isOperatorStop(r) && (r.id === retire.run || (typeof r.working_path === 'string' && key(r.working_path) === key(wt.path))));
      if (stop) return `run ${stop.id} has an unresolved operator stop; inspect it with hb run --check ${stop.id}`;
      const run = runs.find((r) => r.id === retire.run);
      if (!run) return `run ${retire.run} is no longer listed by Archon`;
      if (!['completed', 'failed'].includes(run.status)) return `run ${retire.run} is ${run.status} since the listing`;
      const users = runs.filter((r) => typeof r.working_path === 'string' && key(r.working_path) === key(wt.path));
      if (users.length !== 1) return `runs ${users.map((r) => r.id).join(', ')} share the worktree since the listing`;
      const owner = ownerProblem(run);
      if (owner) return owner;
    }
    return null;
  }
  if (item.kind === 'branch') {
    const holder = now.find((w) => w.branch === item.name);
    if (holder) return `checked out by worktree ${holder.path} since the listing`;
    const tip = git(project, 'rev-parse', '-q', '--verify', `refs/heads/${item.name}`);
    return tip.stdout.trim() === item.sha ? null : 'moved since the listing';
  }
  return null;
}

// origin's hb/backlog holds found, not ledger; found is on the error for the recheck.
const moved = (ledger, found) => Object.assign(new Error(`origin's hb/backlog moved since the snapshot (expected ${ledger ?? 'none'}, found ${found ?? 'none'})`), { found });
// Lock attempts, each time the lock is taken, before a ledger that keeps moving stops every removal that needs it.
const LOCK_ATTEMPTS = 3;
// DH-2818: the lock is given back once it was held this long, and stays free for as long as it was held and FREE_MS more:
// a ledger write tries again after 1, 2 and 4 seconds, and a pause no longer than the hold can meet a hold each time.
const HOLD_MS = 1000;
const FREE_MS = 1000;
// Whether a move of origin's ledger can keep the item, so that it goes only under the lock: the items recheck can give a
// reason for. A landing on a private route has its proofs there, so origin's ledger does not judge it.
const needsLock = (item) => {
  if (item.kind !== 'worktree') return ['branch', 'origin-branch'].includes(item.kind);
  if (RECOVERY.has(item)) return true;
  const retire = RETIRE.get(item);
  return retire ? retire.mode === 'archive' || (retire.mode === 'integration' && !retire.evidence.route) : !!item.branch;
};

// DH-1892: what a ledger move from commit from (null: none) to commit to changes for the planned items: Map item ->
// the reason that now keeps it, ending "since the listing". Only the ledger facts the listing read are read again (a
// name a task file or receipt gives the item's branch, the stages of an --archive item's tasks, an integration's verify
// receipts), and stages only for the tasks the changed files concern. view (origin, files, receipts) moves to to.
function recheck(project, from, to, view, items) {
  const changed = from
    ? must(project, ['diff', '--name-only', '-z', '--no-renames', from, to, '--', 'tasks/', 'receipts/'], 'git diff failed').split('\0').filter(Boolean)
    : [...ledgerPaths(project, to, 'tasks/'), ...ledgerPaths(project, to, 'receipts/')];
  const out = new Map();
  if (!changed.length) return out;
  const touched = new Set();
  const receiptPaths = new Set(changed.filter((p) => p.startsWith('receipts/') && p.endsWith('.json')));
  if (receiptPaths.size) {
    for (const p of receiptPaths) touched.add(p.split('/')[1]);
    view.receipts = [...view.receipts.filter(([p]) => !receiptPaths.has(p)), ...receipts(project, to, receiptPaths)];
  }
  if (changed.some((p) => p.startsWith('tasks/'))) {
    const files = taskFiles(project, to);
    for (const p of changed) for (const meta of [view.files.get(p), files.get(p)]) if (meta?.id) touched.add(meta.id);
    view.files = files;
  }
  const names = ledgerNames(view.files, receiptRefs(view.receipts), view.origin);
  let stages = null;
  for (const item of items) {
    const retire = RETIRE.get(item);
    // A completed worktree's branch goes with it, and an archived one's branch must stay unprotected.
    const branch = ['branch', 'origin-branch'].includes(item.kind) ? item.name : item.kind === 'worktree' && (!retire || retire.mode === 'archive') ? item.branch : null;
    let why = branch && names.has(branch) ? (item.kind === 'worktree' ? `branch ${branch}: ${names.get(branch)}` : names.get(branch)) : null;
    if (!why && retire?.mode === 'archive' && retire.tasks.some((t) => touched.has(t))) why = stageBarAt(stages ??= stagesAt(project, to, 'write'), retire.tasks);
    if (!why && retire?.mode === 'integration' && receiptPaths.size) why = verifyProblem(view.receipts, retire.run, retire.evidence);
    if (why) out.set(item, `${why} since the listing`);
  }
  return out;
}

// Takes origin's hb/backlog ref lock (the files backend's .lock file) and verifies the ref still holds the snapshot's
// commit, or still has none, so no ledger update can land between that look and the deletions made before the release.
// Returns the release; throws when the lock cannot be taken (held: another process has it) or the ledger moved. Locking
// first makes a concurrent update either fail on the lock or, when it landed before, show up in the verification. A URL
// origin cannot be locked: it is re-read once, and returns no release, so an update landing after that read is not
// prevented.
function lockBacklog(project, { path: origin, ledger }) {
  if (!origin) {
    const r = git(project, 'ls-remote', 'origin', 'refs/heads/hb/backlog');
    if (!r.ok) throw new Error(`cannot read origin's hb/backlog ref: ${tail(r)}`);
    const found = r.stdout.trim().split(/\s+/)[0] || null;
    if (found !== (ledger ?? null)) throw moved(ledger, found);
    return null;
  }
  if (!exists(origin)) throw new Error('origin is not a local directory, so its hb/backlog ref cannot be locked');
  const config = git(origin, 'config', '--get', 'extensions.refStorage');
  const storage = config.ok ? config.stdout.trim() : '';
  if (storage && storage !== 'files') throw new Error(`origin stores refs as ${storage}, so its hb/backlog ref cannot be locked`);
  const gitPath = must(origin, ['rev-parse', '--git-path', 'refs/heads/hb/backlog'], 'git rev-parse failed').trim();
  const lock = `${path.resolve(origin, gitPath)}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  try { fs.writeFileSync(lock, '', { flag: 'wx' }); }
  // A stopped hb clean leaves the lock behind, and every ledger push then fails until it goes (DH-399).
  catch (e) { throw Object.assign(new Error(`cannot lock origin's hb/backlog ref: ${e.code === 'EEXIST' ? `another process holds it; if no hb clean, hb run --check or ledger write is running and ${lock} stays, a stopped one left it: delete that file` : e.message}`), { held: e.code === 'EEXIST' }); }
  const release = () => { try { fs.unlinkSync(lock); } catch { /* already gone */ } };
  const now = git(origin, 'rev-parse', '-q', '--verify', 'refs/heads/hb/backlog');
  if (!now.ok && now.status !== 1) { release(); throw new Error(`cannot verify origin's hb/backlog ref: ${tail(now)}`); }
  const found = now.ok ? now.stdout.trim() : null;
  if (found !== (ledger ?? null)) {
    release();
    throw moved(ledger, found);
  }
  return release;
}

// DH-688: once hb has recorded a run's verdict, the run gives back its own worktree with its branch and its baseline
// checkouts, through the same plan, checks and removal as hb clean --yes; an item with anything unpushed or
// uncommitted stays, and its line says why. One line per item of this run; none when it left nothing registered.
export function retireRun(project, runId, workingPath, opts = {}) {
  if (process.env.HB_READONLY) return [];
  const linked = worktrees(project).slice(1);
  const own = (w) => (typeof workingPath === 'string' && key(w.path) === key(workingPath)) || (isBaseline(w) && path.basename(path.dirname(w.path)).includes(runId));
  const mine = linked.filter(own);
  if (!mine.length) return [];
  const branches = new Set(mine.map((w) => w.branch).filter(Boolean));
  const only = (i) => (i.kind === 'branch' ? branches.has(i.name) : (i.kind === 'worktree' || i.kind === 'baseline-checkout') && mine.some((w) => key(w.path) === key(i.path)));
  const r = cleanRemove(project, { ...opts, only });
  return [...r.removed.map((i) => `retired ${i.kind} ${i.name}`), ...r.keep.map((i) => `kept ${i.kind} ${i.name}: ${i.reason}`), ...(r.gone ?? []).map((i) => line('gone', i)), ...r.failed.map((i) => `not retired ${i.kind} ${i.name}: ${i.reason}`)];
}

// The changed files of a worktree whose temporary index env names that its diff does not hold whole, deleted and left-out
// ones not among them: Git LFS files, and files git add skipped (no new object id), changed outside a sparse checkout.
function wholeFiles(dir, env) {
  const raw = worktreeGit(dir, ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--diff-filter=d', 'HEAD'], { env });
  if (!raw.ok) return raw;
  // `:<old mode> <new mode> <old id> <new id> <status>`, then the path; mode 100 is a regular file.
  const changed = [...raw.stdout.matchAll(/:\d+ (\d+) \w+ (\w+) \w+\0([^\0]+)\0/g)].filter((m) => m[1].startsWith('100'));
  const attr = worktreeGit(dir, ['check-attr', '-z', '--stdin', 'filter'], { env, input: changed.map((m) => `${m[3]}\0`).join('') });
  if (!attr.ok) return attr;
  const lfs = new Set([...attr.stdout.matchAll(/([^\0]+)\0filter\0([^\0]*)\0/g)].filter((m) => m[2] === 'lfs').map((m) => m[1]));
  return { ok: true, files: changed.filter((m) => lfs.has(m[3]) || /^0+$/.test(m[2])).map((m) => m[3]) };
}

// DH-2768: the project's archive folder. It hides itself, as an older release's ignore list does not name it, and lies in
// the main checkout where there is one: Git deletes a linked worktree together with the ignored files in it.
function archiveFolder(project) {
  const dir = statePath(primaryOf(project) ?? project, 'archive');
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!exists(ignore)) fs.writeFileSync(ignore, '*\n');
  return dir;
}

// DH-1540: saves what only this worktree holds into <state>/archive/<date>/, then removes it by force; the branch stays.
// The bundle holds the commits on no kept tip, verified with git bundle verify; the diff holds every uncommitted change,
// untracked and binary files included, made through a temporary index so the worktree's own index is not touched. The
// .media folder holds whole the changed files the diff cannot: a Git LFS file is a pointer there (DH-2680); also the media
// Git ignores and, without a branch, every version of a Git LFS file the bundled commits bring in (DH-2910). A worktree
// that holds a changed Git repository of its own, or one innerRepository names, stays, as the archive cannot save one.
// An existing archive file is never overwritten. Returns git's result, with files when the worktree went; nothing is
// removed unless every write and the bundle check passed.
function archiveWorktree(project, item, tips, now) {
  // Without showStash=false a person's setting adds a line about the stash, and a worktree without changes gets a diff.
  const st = worktreeGit(item.path, ['--no-optional-locks', '-c', 'status.showStash=false', 'status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none']);
  if (!st.ok) return st;
  // An untracked repository is listed as a folder, `? <path>/`; a changed submodule has mode 160000 in the worktree.
  const nested = st.stdout.split('\0').map((e) => /^(?:\? (.+)\/|1 (?:\S+ ){4}160000 (?:\S+ ){2}(.+)|u (?:\S+ ){5}160000 (?:\S+ ){3}(.+))$/s.exec(e)).find(Boolean);
  if (nested) return { ok: false, stderr: `it holds a Git repository of its own in "${nested[1] ?? nested[2] ?? nested[3]}", which the archive cannot save: move that folder out of the worktree (for a submodule, save its changes elsewhere and undo them here), then run hb clean --archive --yes again` };
  const inner = innerRepository(item.path);
  if (inner) return { ok: false, stderr: inner };
  const revs = `${item.branch ? `refs/heads/${item.branch}` : 'HEAD'}\n${tips.map((t) => `^${t}\n`).join('')}`;
  const ignored = ignoredMedia(project, item.path);
  if (!ignored.files) return { ok: false, stderr: ignored.reason };
  // A branch stays, and with it the content its commits name; without one the bundle would hold pointers to nothing.
  const committed = item.branch ? { ok: true, versions: [] } : committedMedia(item.path, revs);
  if (!committed.ok) return committed;
  let dir;
  try {
    dir = path.join(archiveFolder(project), now.toISOString().slice(0, 10));
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) { return { ok: false, stderr: `cannot make the archive folder: ${e.message}` }; }
  const stem = `${path.basename(item.path)}-${(item.sha ?? 'unborn').slice(0, 12)}`;
  let base = stem;
  for (let n = 2; ['.bundle', '.diff', '.media'].some((ext) => exists(path.join(dir, base + ext))); n++) base = `${stem}-${n}`;
  const files = [];
  const media = path.join(dir, `${base}.media`);
  const save = (from, name) => {
    const to = path.join(media, name);
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      // A link takes no space, and the other name of the file goes right after or with git lfs prune.
      try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); }
      return null;
    } catch (e) { return { ok: false, stderr: `cannot save ${name} in ${media}: ${e.message}` }; }
  };
  const count = run('git', ['rev-list', '--count', '--stdin'], { cwd: item.path, input: revs, allowFail: true });
  if (!count.ok) return count;
  if (Number(count.stdout.trim()) > 0) {
    const bundle = path.join(dir, `${base}.bundle`);
    const made = run('git', ['bundle', 'create', '-q', bundle, '--stdin'], { cwd: item.path, input: revs, allowFail: true });
    if (!made.ok) return made;
    files.push(bundle);
    const checked = git(project, 'bundle', 'verify', '-q', bundle);
    if (!checked.ok) return { ok: false, stderr: `git bundle verify ${bundle} failed: ${tail(checked)}` };
  }
  if (st.stdout) {
    const index = path.join(dir, `.${base}.index`);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    try {
      for (const args of [['read-tree', 'HEAD'], ['add', '-A']]) {
        const r = worktreeGit(item.path, args, { env });
        // Every line but the hints: the last one alone does not name the file git could not add.
        if (!r.ok) return { ...r, stderr: r.stderr.split('\n').filter((l) => l && !l.startsWith('hint:')).join(' ') };
      }
      const d = worktreeGit(item.path, ['diff', '--cached', '--binary', 'HEAD'], { env, encoding: null });
      if (!d.ok) return { ok: false, stderr: `git diff failed: ${String(d.stderr).trim()}` };
      const diff = path.join(dir, `${base}.diff`);
      try { fs.writeFileSync(diff, d.stdout, { flag: 'wx' }); } catch (e) { return { ok: false, stderr: `cannot write ${diff}: ${e.message}` }; }
      files.push(diff);
      const whole = wholeFiles(item.path, env);
      if (!whole.ok) return whole;
      for (const file of whole.files) {
        const failed = save(path.join(item.path, file), file);
        if (failed) return failed;
      }
    } finally { fs.rmSync(index, { force: true }); }
  }
  // Several versions of one clip share its path, so each committed one lies in a folder named after its content.
  for (const [from, name] of [...ignored.files.map((f) => [path.join(item.path, f), f]), ...committed.versions.map((v) => [v.file, `committed/${v.oid.slice(0, 12)}/${v.path}`])]) {
    const failed = save(from, name);
    if (failed) return failed;
  }
  if (exists(media)) files.push(media);
  // The one forced removal. Every commit, every changed or untracked file and all ignored media are in the files above; what
  // goes with the folder is what else Git ignores, a version that was only staged, and a repository without work of its own.
  const r = worktreeGit(project, ['worktree', 'remove', '--force', item.path]);
  return r.ok ? { ...r, files } : r;
}

/** Recomputes the plan, prints it, then removes each removable item; returns { remove, keep, gone, removed, failed },
 * gone only when some worktree is gone. */
// progress also receives `clean: remove <i>/<n> <kind> <name>` as each item starts, with the item as its second argument,
// and a timed remove line at the end.
// beforeLock(attempt) runs before each try for the lock, afterLock() once it is held; attempt counts from 1 each time
// the lock is taken, and goes up when the ledger moved.
export function cleanRemove(project, { cwd, beforeRemove = () => {}, beforeLock = () => {}, afterLock = () => {}, print = () => {}, only, completedWorktreesOnly = false, archive = false, now = new Date(), progress = () => {} } = {}) {
  if (process.env.HB_READONLY) throw new Error('hb clean --yes cannot run inside a workflow run (HB_READONLY is set)');
  // A removal (hb clean --yes, --archive --yes, a run's retire) keeps the project's task cache as any task read does.
  const plan = completePlan(project, { cwd, archive, completedWorktreesOnly, now, progress, taskCache: 'write', only });
  const phase = timer(progress);
  // only: the items one caller may touch (retireRun's one run); every other item is neither examined, listed nor removed.
  const { remote, estimates, remove, keep, gone } = plan;
  print(formatClean({ remove, keep, gone, estimates, engines: plan.engines, ...landingsKey(plan.landings) }));
  beforeRemove({ remove, keep });
  const removed = [];
  const failed = [];
  // A worktree that stays keeps its branch.
  const keptWorktrees = new Map();
  const fail = (item, why) => {
    failed.push({ ...item, reason: why });
    print(line('failed', { ...item, reason: why }));
    if (item.kind === 'worktree' && item.branch) keptWorktrees.set(item.branch, item.path);
  };
  // pending: the planned items not yet removed or failed.
  let pending = remove;
  // The lock on the ledger while it is held, since when, from when it may be taken again, and why it cannot be had.
  let release = null;
  let since = 0;
  let freeUntil = 0;
  let barred = null;
  const unlock = () => {
    // A URL origin has no lock to give back: it is read once.
    if (!release || !remote.path) return;
    release();
    release = null;
    const now = performance.now();
    freeUntil = now + (now - since) + FREE_MS;
  };
  // Takes the lock for the first pending item, or returns why that item stays. judge reads the run lists, so it runs
  // before each try and never under the lock. A ledger that moved is read again for what the move can change, outside
  // the lock so ledger writes are not held up, and the lock is retried against that commit (DH-1892); the items the move
  // keeps leave pending. A lock another process holds is waited for as a ledger write waits for it.
  let ledger = remote.ledger;
  const lock = (judge) => {
    const item = pending[0];
    pause(Math.max(0, freeUntil - performance.now()));
    const waits = [...NET_RETRY_MS];
    for (let attempt = 1; pending[0] === item;) {
      const why = judge();
      if (why) return why;
      try {
        beforeLock(attempt);
        release = lockBacklog(project, { ...remote, ledger }) ?? (() => {});
        since = performance.now();
        afterLock();
        return null;
      } catch (e) {
        release?.();
        release = null;
        if (e.held && waits.length) { pause(waits.shift()); continue; }
        if (!('found' in e) || e.found === null) return barred = e.message;
        if (attempt++ === LOCK_ATTEMPTS) return barred = `origin's hb/backlog moved before each of ${LOCK_ATTEMPTS} lock attempts (last expected ${ledger ?? 'none'}, found ${e.found})`;
        try {
          must(project, ['fetch', '-q', 'origin', '+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog'], 'git fetch origin failed');
          const to = must(project, ['rev-parse', '--verify', 'refs/remotes/origin/hb/backlog^{commit}'], 'git rev-parse failed').trim();
          const kept = recheck(project, ledger, to, remote.view, pending);
          for (const [i, reason] of kept) fail(i, reason);
          pending = pending.filter((i) => !kept.has(i));
          ledger = to;
        } catch (err) { return barred = err.message; }
      }
    }
    return null;
  };
  // What unfinished runs need, from the run list read once, outside the lock, for the release and build items.
  let needs = null;
  const releaseNeeds = () => {
    try { return runNeeds(project, archonRuns(project), verdicts(project), JSON.parse(fs.readFileSync(statePath(project, 'active.json'), 'utf8')), (row) => foreignRun(row, repositoryOf(path.resolve(project)))); } catch (e) { return { all: e.message }; }
  };
  // The verdicts, run lists and operator stops the removal of a workflow copy or a message folder checks, read live once outside the lock.
  let copyState = null;
  const readCopyState = () => {
    try {
      const listings = engineListings(project, { limit: LIST_LIMIT, fresh: true });
      return { verdicts: verdicts(project), listings, holds: holdsOf(project, archonRuns(project, () => listings)) };
    } catch (e) { return { all: e.message }; }
  };
  try {
    while (pending.length) {
      const item = pending[0];
      let fresh;
      const judge = () => {
        if (!completedWorktreesOnly && !RECOVERY.has(item) && RETIRE.get(item)?.mode !== 'abandon') return null;
        try {
          fresh = archonRuns(project, () => engineListings(project, { limit: LIST_LIMIT, fresh: true }));
          return completedWorktreesOnly ? completionChanged(project, item, plan.successful.get(item), fresh) : null;
        } catch (e) { return e.message; }
      };
      const locked = needsLock(item);
      if (!locked || completedWorktreesOnly || RECOVERY.has(item) || performance.now() - since >= HOLD_MS) unlock();
      let why = locked && barred ? barred : locked && !release ? lock(judge) : judge();
      // The ledger moved, and the recheck kept this item.
      if (pending[0] !== item) continue;
      pending = pending.slice(1);
      progress(`clean: remove ${remove.indexOf(item) + 1}/${remove.length} ${item.kind} ${item.name}`, item);
      why ??= RELEASE_KINDS.includes(item.kind) ? releaseChanged(project, item, needs ??= releaseNeeds())
        : item.kind === COPY_KIND ? copyChanged(project, item, copyState ??= readCopyState())
        : item.kind === MESSAGE_KIND ? messageChanged(item, copyState ??= readCopyState())
        : item.kind === BROWSER_KIND ? browserChanged(item) : changed(project, item, ledger, remote.view.receipts, fresh);
      let files = null;
      if (!why && ['branch', 'origin-branch'].includes(item.kind) && keptWorktrees.has(item.name)) why = `its worktree ${keptWorktrees.get(item.name)} was not removed`;
      if (!why) {
        const retire = RETIRE.get(item);
        const r = item.kind === 'worktree'
          ? (retire?.mode === 'archive' ? archiveWorktree(project, item, retire.tips, now)
            : retire?.mode === 'abandon' ? abandonRun(project, retire.run, item.path)
            : retire?.mode === 'integration' || retire?.mode === 'refused' || !item.branch ? removeWorktree(project, item.path)
              : completeWorktree(project, item))
          : item.kind === 'baseline-checkout' || item.kind === 'temp-worktree' ? removeWorktree(project, item.path)
          : RELEASE_KINDS.includes(item.kind) ? releaseRemove(item)
          : item.kind === COPY_KIND ? copyRemove(item)
          : item.kind === MESSAGE_KIND ? messageRemove(item)
          : item.kind === BROWSER_KIND ? browserRemove(item)
          : item.kind === 'branch' ? git(project, 'update-ref', '-d', `refs/heads/${item.name}`, item.sha)
            : pushWorkflowRefs(project, routeGit, [`--force-with-lease=refs/heads/${item.name}:${item.sha}`], [`:refs/heads/${item.name}`]);
        files = r.files ?? null;
        // Git's last line on a locked folder advises to force the removal, so a landing's line takes the fatal one.
        if (!r.ok) why = (plan.landings && /^fatal: .*[^;\s]/m.exec(r.stderr)?.[0]) || tail(r) || `exited ${r.status}`;
        else if (['worktree', 'baseline-checkout', 'temp-worktree'].includes(item.kind) && exists(item.path)) why = 'still present after removal';
        else if (item.kind === 'temp-worktree') {
          // Only its owner record and the emptied folder go, never recursively.
          const folder = path.dirname(item.path);
          try { fs.rmSync(path.join(folder, 'owner.json'), { force: true }); if (exists(folder)) fs.rmdirSync(folder); } catch (e) { why = `removed the worktree but not its folder: ${e.message}`; }
        }
      }
      if (why) fail(item, why);
      else {
        const done = files ? { ...item, archive: files } : item;
        removed.push(done);
        print(removedLine(done));
      }
    }
  } finally {
    release?.();
  }
  phase('remove', ` (${removed.length} removed, ${failed.length} failed)`);
  return { remove, keep, ...goneKey(gone), estimates, removed, failed, engines: plan.engines, ...landingsKey(plan.landings) };
}
