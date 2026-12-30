// What runs spend: the day's spend, a running run's limits and the cost record in docs/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { dailyListing, daySpend, releaseLimits, runSpend, spendStop } from './limits.mjs';
import { accounting, checkRunList, renderCosts, renderProfileCosts } from './costs.mjs';
import { runAttribution } from './runs.mjs';
import { fillResumedSteps, transcriptFolderOf } from './transcript-usage.mjs';
import { releasePath } from './project.mjs';
import { readJson, run, writeJsonAtomic } from './util.mjs';
import { boundHome, engineHome } from './archon-home.mjs';
import { startEnv } from './identity.mjs';
import { statePath } from './names.mjs';
import { boundaryStatus } from './step-boundary.mjs';
import { LIST_MS, allRunsJson, engineListings, listArgs, listEnv, runDetailAt } from './run-listings.mjs';
import { appendRunsLine, deepseekReader, deepseekSpend, journalLines, lap, protectedControl, runBillings, stoppedSpend } from './verdict-recording.mjs';
import { stopOccurrence } from './run-stops.mjs';
import { activeRelease, archonBin, archonTry, gone } from './archon.mjs';

// The money caps a going run uses (DH-1180): the higher `runUsd` and `dayUsd` of its launch values, every limitsLive row
// already recorded and, for a live supervisor, the active release. So a raise or removal reaches a run that goes and a
// later lower never stops it. `hb run --check` reads the rows only, so it agrees with what the supervisor used instead of
// falling back to the started release.
const liveRows = (project, runId) => journalLines(project).filter((row) => row?.run === runId && row.limitsLive && Number.isFinite(row.limitsLive.runUsd) && Number.isFinite(row.limitsLive.dayUsd));
export function liveLimits(project, runId, launch, { active = false } = {}) {
  let { runUsd, dayUsd } = launch;
  for (const row of liveRows(project, runId)) {
    runUsd = Math.max(runUsd, row.limitsLive.runUsd);
    dayUsd = Math.max(dayUsd, row.limitsLive.dayUsd);
  }
  if (active) {
    try {
      const current = releaseLimits(releasePath(project, activeRelease(project).id));
      runUsd = Math.max(runUsd, current.runUsd);
      dayUsd = Math.max(dayUsd, current.dayUsd);
    } catch { /* no readable active release: the run keeps its own limits */ }
  }
  return { ...launch, runUsd, dayUsd };
}

// The spend check both launch paths share: the reason a run has reached a limit, or null. The effective limits go to
// runs.jsonl when they change, then the reason, so the verdict (and hb run --check) reads them from there.
export function checkSpend(project, { runId, workflow, detail, limits, dayBefore, billing, sessions, claudeConfig }) {
  const live = liveLimits(project, runId, limits, { active: true });
  const last = liveRows(project, runId).at(-1)?.limitsLive ?? { runUsd: limits.runUsd, dayUsd: limits.dayUsd };
  if (live.runUsd !== last.runUsd || live.dayUsd !== last.dayUsd) {
    appendRunsLine(project, { run: runId, limitsLive: { runUsd: live.runUsd, dayUsd: live.dayUsd }, at: new Date().toISOString() });
  }
  // A resumed Claude step Archon reports incomplete takes its own use from its session transcript, so the live limits
  // count it as soon as the step is finished.
  const filled = fillResumedSteps(detail, { folder: transcriptFolderOf(detail?.working_path, claudeConfig), sessions });
  const reason = spendStop({ workflow, detail: filled, dayBefore, limits: live, billing });
  if (reason) appendRunsLine(project, { run: runId, workflow, stopped: reason, at: new Date().toISOString() });
  return reason;
}

// Today's spend across both known homes, or `unavailable` when a required home cannot be read: a check that could not
// be made is not zero spend.
export function homeDay(project, listings, billingOf = () => 'charged', deepseekOf = () => null, { get, limit, answered, timeout = LIST_MS } = {}) {
  const now = new Date();
  const tagged = [];
  for (const entry of listings) {
    const listing = dailyListing(entry, now, (n) => {
      const cached = entry.selected ? answered?.(n) : undefined;
      return cached ?? archonTry(entry.bin ?? archonBin(project), project, listArgs(n), timeout, listEnv(entry));
    }, limit);
    if (listing.unavailable) return { unavailable: listing.unavailable };
    if (!listing.scopeFallback) tagged.push({ runs: listing.runs.map((r) => ({ ...r, _home: entry.home })) });
  }
  const common = commonDir(project);
  const file = common && path.join(common, 'hb/cache/day-spend.json');
  const date = now.toDateString();
  const cache = { runs: new Map(), changed: false, occurrence: stopOccurrence };
  if (file) {
    try {
      const saved = readJson(file, null);
      if (saved?.date === date) {
        for (const [id, spend] of Object.entries(saved.runs)) {
          if (Number.isFinite(spend?.usd) && spend.usd >= 0 && Number.isSafeInteger(spend.tokens) && spend.tokens >= 0)
            cache.runs.set(id, spend);
        }
      }
    } catch { /* Missing or damaged cache: read the engine. */ }
  }
  const day = daySpend(tagged, get ?? ((id, home) => runDetailAt(project, id, home)), now, billingOf, deepseekOf, cache);
  if (file && cache.changed) {
    try { writeJsonAtomic(file, { date, runs: Object.fromEntries(cache.runs) }); }
    catch { /* The sum is complete even without a writable cache. */ }
  }
  return day;
}

// The brief retains each home's original answer independently of its merged display rows.
export function todaySpend(project, { listings, listing, get, limit } = {}) {
  const release = activeRelease(project);
  const limits = releaseLimits(releasePath(project, release.id));
  const billings = runBillings(project);
  const billingOf = (id) => billings.get(id) ?? 'charged';
  const version = release.tools?.archon?.version;
  const homes = listings ?? (listing
    ? [{ home: boundHome() ?? engineHome(version), version, listing }]
    : engineListings(project, { release }));
  const day = homeDay(project, homes, billingOf, deepseekReader(project), { get, limit });
  return { ...withProtectedSpend(project, day), dayUsd: limits.dayUsd, dayTokens: limits.dayTokens };
}

export function withProtectedSpend(project, day, now = new Date()) {
  if (day.unavailable) return day;
  const today = now.toDateString();
  const out = { ...day, chargedUsd: day.chargedUsd ?? day.usd ?? 0, estimateUsd: day.estimateUsd ?? 0 };
  out.usd = day.usd ?? out.chargedUsd + out.estimateUsd;
  const billings = runBillings(project);
  const launches = new Map(journalLines(project).filter((row) => row.stepBoundary && new Date(row.at).toDateString() === today).map((row) => [row.run, row]));
  for (const [id, launch] of launches) {
    const control = protectedControl(launch, id);
    const detail = control.outcome ? null : boundaryStatus(control, id, '--verbose');
    const billing = billings.get(id) ?? 'charged';
    const spend = control.outcome
      ? (['completed', 'failed', 'cancelled'].includes(control.outcome.workflowStatus) ? control.outcome.spend : null)
      : detail && runSpend(detail, billing);
    const usage = control.outcome ? control.outcome.tokens : accounting(detail);
    if (!spend || !usage?.nodes?.some((node) => node.node === 'review' && node.use === 'reported') ||
        ![spend.usd, spend.tokens].every((value) => Number.isFinite(value) && value >= 0)) {
      return { ...day, unavailable: `protected run ${id} has unknown spend today` };
    }
    if (billing === 'estimate') out.estimateUsd += spend.usd; else out.chargedUsd += spend.usd;
    out.usd += spend.usd;
    out.tokens += spend.tokens;
    out.runs += 1;
  }
  return out;
}

const COSTS_BEGIN = /^<!-- hb:costs:begin -->\r?\n/m;
const COSTS_END = /^<!-- hb:costs:end -->\r?$/m;
const PROFILES_BEGIN = /^<!-- hb:costs:profiles:begin -->\r?\n/m;
const PROFILES_END = /^<!-- hb:costs:profiles:end -->\r?$/m;
const COSTS_FILES = { costs: ['docs/costs.md', COSTS_BEGIN, COSTS_END], profiles: ['docs/costs-profiles.md', PROFILES_BEGIN, PROFILES_END] };

// A cost file's bytes and the span between its markers, or null when it is missing or lacks the pair.
// latin1 keeps one character per byte, so offsets are byte offsets and the bytes outside the markers stay exact.
function markedCostFile(project, [rel, beginMark, endMark]) {
  const file = path.join(project, rel);
  let bytes;
  try { bytes = fs.readFileSync(file); } catch { return null; }
  const text = bytes.toString('latin1');
  const begin = beginMark.exec(text);
  const from = begin ? begin.index + begin[0].length : -1;
  const end = begin ? endMark.exec(text.slice(from)) : null;
  return end ? { file, bytes, from, to: from + end.index } : null;
}

// Runs `fn` while holding costs.lock in the state folder, so overlapping updaters write one after another. Without a state
// folder there is no other hb to wait for. A lock held by a process this host reports gone is taken over.
export const pauseMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function withCostsLock(project, fn, waitMs = 60000) {
  const lock = statePath(project, 'costs.lock');
  if (!fs.existsSync(path.dirname(lock))) return fn();
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname() })); } finally { fs.closeSync(fd); }
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') return { error: `cost lock: ${e.message}` };
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(lock, 'utf8')); } catch { /* being written, or unreadable */ }
      let stale = holder ? holder.host === os.hostname() && gone(holder.pid) : false;
      if (!holder) { try { stale = Date.now() - fs.statSync(lock).mtimeMs > 10000; } catch { stale = true; } }
      if (stale) { fs.rmSync(lock, { force: true }); continue; }
      if (Date.now() > deadline) return { error: 'cost lock is held by another process' };
      pauseMs(50);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

// The task sizes from the project's task script: null when the script is missing or is a release without `sizes`, which
// answers an unknown command with its usage text and exit 1. Any other failure throws with its reason. The delivered
// counts are kept in the state folder's delivered-counts.json, so a check diffs only newly finished ranges (DH-1791); a
// script that refuses --counts is asked again without it.
export function taskSizes(project) {
  const script = statePath(project, 'bin/task.mjs');
  if (!fs.existsSync(script)) return null;
  const sizes = (extra) => run(process.execPath, [script, 'sizes', '--json', ...extra], { cwd: project, allowFail: true, ...startEnv() });
  let res = sizes(['--counts', statePath(project, 'delivered-counts.json')]);
  if (!res.ok) res = sizes([]);
  if (res.status === 1 && res.stdout.startsWith('usage: task.mjs')) return null;
  if (!res.ok) throw new Error(res.stderr.trim() || `task sizes exited ${res.status}`);
  try { return JSON.parse(res.stdout); } catch (e) { throw new Error(`task sizes printed no readable JSON: ${e.message}`); }
}

// Regenerates the marked part of docs/costs.md, and of its companion docs/costs-profiles.md (the settled runs by starting
// release and provider profile), from one run-list call, the task sizes, the known spend of the runs a spend limit stopped and
// the priced USD of the finished DeepSeek runs. Never throws: the outcome is only reported. The run list is checked before the
// sizes and the run log are read, so a refused list reports its own reason. With neither file marked Archon is not asked;
// `only: 'profiles'` refreshes the companion alone, as hb does after a retained host rewrote docs/costs.md.
// The work runs under costs.lock, and each process writes its own temporary file per record and renames it, so a record is
// never half-written. The run list is the project's whole inventory, both known homes (DH-1152), so a run from before a
// switch keeps its cost.
export function updateCostRecord(project, listRuns = () => allRunsJson(project, ['workflow', 'runs', '--limit', '10000']), readSizes = taskSizes, verify = () => {}, readSpent = stoppedSpend, readDeepseek = deepseekSpend, { only, attribution = runAttribution, lockMs, timing } = {}) {
  const wanted = only ? [only] : ['costs', 'profiles'];
  if (!wanted.some((k) => markedCostFile(project, COSTS_FILES[k]))) return { skipped: true };
  return withCostsLock(project, () => {
    const marked = Object.fromEntries(wanted.map((k) => [k, markedCostFile(project, COSTS_FILES[k])]));
    if (!wanted.some((k) => marked[k])) return { skipped: true };
    let list;
    try { list = listRuns(); } catch (e) { if (e.recoveryBinding) throw e; return { error: `archon workflow runs failed: ${e.message}` }; }
    const refused = list?.refused ?? checkRunList(list);
    if (refused) return { error: refused };
    let sizes = null;
    if (marked.costs) { try { sizes = lap(timing, 'taskSizes', () => readSizes(project)); } catch (e) { return { error: `sizes: ${e.message}` }; } }
    let spent;
    try { spent = readSpent(project); } catch (e) { return { error: `run log: ${e.message}` }; }
    let deepseek;
    try { deepseek = readDeepseek(project); } catch (e) { return { error: `run log: ${e.message}` }; }
    // The renderers take a Map from run id to its priced USD, as stoppedSpend gives one from run id to known spend.
    const priced = new Map([...deepseek].map(([id, spend]) => [id, spend.usd]));
    const outs = {};
    if (marked.costs) outs.costs = renderCosts(list, sizes, spent, priced);
    if (marked.profiles) {
      let joined;
      try { joined = attribution(project); } catch (e) { return { error: `run log: ${e.message}` }; }
      outs.profiles = renderProfileCosts(list, joined, spent, priced);
    }
    for (const out of Object.values(outs)) if (out.refused) return { error: out.refused };
    verify();
    for (const [kind, out] of Object.entries(outs)) {
      const { file, bytes, from, to } = marked[kind];
      const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
      try {
        fs.writeFileSync(tmp, Buffer.concat([bytes.subarray(0, from), Buffer.from(out.text, 'utf8'), bytes.subarray(to)]));
        fs.renameSync(tmp, file);
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* the error below is what is reported */ }
        return { error: e.message };
      }
    }
    return { updated: Object.values(outs)[0].runs };
  }, lockMs);
}
