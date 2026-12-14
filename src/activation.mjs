// What a new activation has to wait for (DH-663). A run in its own worktree is pinned to the release it started on:
// the worktree holds that release's workflows and task script at the run's start commit, provenance.json names the
// release, and the run is checked with that release's installed copy and the host recorded for it. So an activation
// beside such a run is safe and is not held. Two kinds of run are not pinned that way, and they hold it until they end.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ACTIVE, RUN_ID, engineListings, gone, holdingListings, journalLines, protectedControl } from './archon.mjs';
import { INTEGRATE } from './integrate.mjs';
import { git } from './util.mjs';
import { currentWorkflow, statePath, stateRel } from './names.mjs';

const real = (p) => {
  let out;
  try { out = fs.realpathSync(p); } catch { out = path.resolve(p); }
  return process.platform === 'win32' ? out.toLowerCase() : out;
};

// A paused run is resumed later against the same files, so it holds like a running one. A function, not a list: this
// module and archon.mjs import each other (through project.mjs), so ACTIVE is read only once both are loaded.
const holding = (status) => status === 'paused' || ACTIVE.includes(status);
// The two names hb gives a launch log: last-run-<hb pid>.log (a run in the foreground) and
// last-run-<ms>-<hb pid>-<hex>.log (a supervised launch, whose supervisor writes its own pid into the log first).
const LAUNCH_LOG = /^last-run-(?:\d+-)?(\d+)(?:-[0-9a-f]+)?\.log$/;

// When a live process started, in ms, or null when it cannot be read: on Linux the boot time plus the start ticks
// (USER_HZ is 100 for every Linux user-space ABI), elsewhere ps. Windows has no ps, so it answers null.
function startedAt(pid) {
  if (process.platform === 'linux') {
    try {
      const btime = Number(fs.readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)$/m)?.[1]);
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19]);
      return btime > 0 && Number.isSafeInteger(ticks) ? btime * 1000 + ticks * 10 : null;
    } catch { return null; }
  }
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  const at = r.status === 0 ? Date.parse(r.stdout.trim()) : NaN;
  return Number.isFinite(at) ? at : null;
}
// A wall-clock step after a launch started moves its computed start by the step, so a start this close to the log counts.
const CLOCK_SLACK_MS = 60_000;

// Launches hb has started that Archon has not named yet, as { name, pid }. hb opens last-run-<launch>.log in the state folder
// before it starts Archon, so the log is there before the run is in Archon's list; a run that has been named is found
// in that list instead. A log is named when it holds Archon's run id or a line of the state folder's runs.jsonl points at it.
// An unnamed log holds while the process that launches it is alive, however long that takes: the supervisor once it
// has written its pid, before that the hb process in the log's name. A log whose process is gone belongs to a launch
// that has ended; a run it started is in Archon's list. So does a log that records Archon's end (the supervisor's
// `archon exited <code>` line, anywhere in the log), even while its pid lives: that pid may now be an unrelated program.
// So does a log last written before its live process started (DH-2150): the launch ended and its pid was reused.
export function launchesInProgress(project, { protectedOnly = false } = {}) {
  const dir = statePath(project);
  let names;
  try { names = fs.readdirSync(dir).filter((n) => LAUNCH_LOG.test(n)); } catch { return []; }
  const named = new Set();
  try {
    for (const line of fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').split('\n')) {
      try { const row = JSON.parse(line); if (row?.run && typeof row.log === 'string') named.add(path.basename(row.log)); } catch { /* a blank or partial line */ }
    }
  } catch { /* no run records yet */ }
  const found = [];
  for (const name of names) {
    if (named.has(name)) continue;
    try {
      // Archon names the run at the start of its output, so the start of the log is enough.
      const fd = fs.openSync(path.join(dir, name), 'r');
      let text;
      try { const buf = Buffer.alloc(262144); text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)); } finally { fs.closeSync(fd); }
      if (protectedOnly && !/^protected launch$/m.test(text)) continue;
      if (RUN_ID.test(text)) continue;
      const pid = Number(text.match(/^supervisor-pid (\d+)$/m)?.[1] ?? name.match(LAUNCH_LOG)[1]);
      // The whole log is read only for a live pid; the exit line is written last, past the start a long log keeps.
      if (gone(pid) || /^archon exited /m.test(fs.readFileSync(path.join(dir, name), 'utf8'))) continue;
      const start = startedAt(pid);
      if (start === null || start <= fs.statSync(path.join(dir, name)).mtimeMs + CLOCK_SLACK_MS) found.push({ name, pid });
    } catch { /* a log that went away while it was read */ }
  }
  return found;
}

// { held, unreadable }. held: one line per run or launch that holds the activation. unreadable: why the runs in
// progress could not be read, or null; the caller refuses then too, because a check that could not be made is not a
// pass. With no active release or no installed Archon, hb has started no run from this project and there is nothing
// to ask. A running record whose owner process on this machine is gone is a leftover and holds nothing.
export function activationBlockers(project, { list } = {}) {
  const { held, unreadable } = scanRuns(project, { list });
  return { held, unreadable };
}

// How many of this project's runs are running or paused (the runs activationBlockers reads, with its this-project filter
// and leftover exclusion), or null when the list cannot be read: hb says how many finish on the release they started on.
// fresh: false lets an informational count use saved listings (DH-1515); listings replaces engineListings in tests.
export function runsInProgress(project, { list, fresh, listings } = {}) {
  const { count, unreadable } = scanRuns(project, { list, fresh, listings });
  return unreadable === null && count !== null ? count : null;
}

// The ids of the runs runsInProgress counts, and why the list could not be read, or null (DH-887: hb uninstall --all --yes
// refuses while any run of this project is running or paused). With no active release or no installed Archon there is no run.
export function runsHolding(project, { list } = {}) {
  const { ids, unreadable } = scanRuns(project, { list });
  try {
    const unnamed = launchesInProgress(project, { protectedOnly: true });
    const protectedRuns = new Map(journalLines(project).filter((row) => row.stepBoundary).map((row) => [row.run, row]));
    for (const [run, launch] of protectedRuns) {
      const { outcome } = protectedControl(launch, run);
      if (!outcome && !ids.includes(run)) ids.push(run);
    }
    if (unnamed.length) return { ids, unreadable: 'a protected review launch has not been named yet' };
  } catch {
    return { ids, unreadable: 'the protected run journal or supervisor records could not be read' };
  }
  return { ids, unreadable };
}

function scanRuns(project, { list, fresh = true, listings } = {}) {
  const ids = [];
  const held = launchesInProgress(project).map(({ name, pid }) => `a run is being launched by process ${pid} and Archon has not named it yet (log: ${stateRel(project, name)}). Look at that log: run this command again once it names the run or the process has ended; if the launch is stuck, end process ${pid}; if that process is not an hb launch, the log is left from an old launch, so move it out of ${stateRel(project)}`);
  let entries;
  if (list) {
    let listing = null;
    try { listing = list(); } catch { /* unreadable, below */ }
    entries = [{ home: null, selected: true, listing }];
  } else {
    try {
      // Both known homes: a paused run in the legacy home still holds an activation after cutover (DH-1152). The gate reads
      // live, never from a saved listing (DH-1500), and only each home's pending, running and paused runs (DH-1539): a
      // large idle home's whole list took longer than the limit under load. doctor's informational count (fresh: false)
      // and an injected `listings` keep the whole-list read.
      entries = fresh && !listings ? holdingListings(project, { timeout: 30000 }) : (listings ?? engineListings)(project, { limit: 100000, timeout: 30000, fresh });
    } catch (e) {
      // hb starts runs only through the active release's installed Archon; any other failure is not a pass.
      if (/^(no active harness|Archon is not installed)/.test(e.message)) return { held, unreadable: null, count: null, ids };
      return { held, unreadable: `the active release's Archon could not be found (${e.message})`, count: null, ids };
    }
  }
  const here = real(project);
  // A list Archon could not scope to this project holds every project's runs; only those started from this repository count.
  const common = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const checkout = common.ok ? real(path.dirname(common.stdout.trim())) : here;
  let count = 0;
  const failures = [];
  for (const entry of entries) {
    const listing = entry.listing;
    const label = entry.home ? ` in ${entry.home}` : '';
    if (!Array.isArray(listing?.runs)) {
      failures.push(entry.selected || !entry.home ? 'Archon did not answer within 30 seconds, failed, or printed no run list' : `Archon did not answer for ${entry.home}, failed, or printed no run list`);
      continue;
    }
    const ours = (r) => !listing.scopeFallback || (typeof r.metadata?.workflow_source?.origin === 'string' && real(r.metadata.workflow_source.origin) === checkout);
    for (const r of listing.runs) {
      if (!r || !holding(r.status)) continue;
      const owner = r.metadata?.execution_owner;
      if (r.status !== 'paused' && owner?.host === os.hostname() && gone(owner.pid)) continue;
      if (ours(r)) { count++; ids.push(r.id); }
      const state = r.status === 'paused' ? 'paused' : 'in progress';
      if (typeof r.working_path === 'string' && r.working_path && real(r.working_path) === here) held.push(`run ${r.id} (${r.workflow_name}) is ${state} and works in this checkout, not in a worktree of its own, so it is checked against the files an activation replaces`);
      else if (currentWorkflow(r.workflow_name) === INTEGRATE && ours(r)) held.push(`integration run ${r.id} is ${state}, and an integration is finished against the active release`);
    }
    // The listed runs are judged first, so a run that is seen holds even when the list is short.
    if (listing.runs.length < (listing.total ?? listing.runs.length)) failures.push(`Archon listed ${listing.runs.length} of ${listing.total} runs${label}`);
  }
  if (failures.length) return { held, unreadable: failures.join('; '), count, ids };
  return { held, unreadable: null, count, ids };
}

export const finishingLine = (n, release) => `${n} run(s) in progress finish on the release each started on; the next run starts on ${release}`;

export const activationRefusal = (held) => `activation refused, nothing written: ${held.join('; ')}. Wait for it to end (hb run --wait <run-id> --as <you>), finish or cancel it (hb run --cancel <run-id>), then run this command again. A run in its own worktree does not hold an activation: it finishes on the release it started on`;

export const activationUnreadable = (why, project) => `activation refused, nothing written: the runs in progress could not be read (${why}), so it is not known whether a run works in this checkout or an integration is in progress. Run this command again; hb doctor shows whether Archon answers. When Archon itself is what the new release repairs, and you know no such run is going, add --ignore-unreadable-runs: it skips this one check (a run or launch that is seen still refuses), is recorded in ${project ? stateRel(project, 'active.json') : "the state folder's active.json"}, and is refused inside a workflow run`;

// The check every activation makes before it writes anything; activate() calls it, so no command or option reaches the
// switch without it. Throws while a run or launch holds the activation, and when the runs could not be read unless
// ignoreUnreadableRuns (--ignore-unreadable-runs) was given outside a workflow run. Returns why the runs could not be
// read when that option let the activation through, so the activation records it; otherwise null.
export function guardActivation(project, { ignoreUnreadableRuns = false, list } = {}) {
  if (ignoreUnreadableRuns && process.env.HB_READONLY) throw new Error('activation refused, nothing written: --ignore-unreadable-runs cannot be used inside a workflow run (HB_READONLY is set)');
  const { held, unreadable } = activationBlockers(project, { list });
  if (held.length) throw new Error(activationRefusal(held));
  if (!unreadable) return null;
  if (!ignoreUnreadableRuns) throw new Error(activationUnreadable(unreadable, project));
  console.error(`hb: warning: activating although the runs in progress could not be read (${unreadable}), as --ignore-unreadable-runs asks; it is recorded in ${stateRel(project, 'active.json')} when the activation completes`);
  return unreadable;
}
