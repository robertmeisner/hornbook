// DH-1469: a project's runs in progress for hb ui, from Archon's run list read through its command line as `hb report`
// reads it (src/report.mjs), so the page's running counter, Live and the top of the Workflows list need
// no console. A run counts when its status is in progress (paused included: it still waits on someone) and its workflow
// source proves it is this checkout's (runOwner, with the project's run journal naming the runs hb launched). DH-1693: the
// list reads every Archon home the journal records a launch under as well as the default one.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DETACHED, endTree, whenReady } from '../components/backlog/lib/process-tree.mjs';
import { neverStarted } from './run-cancel.mjs';
import { runListMarks } from './run-listings.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { laneState } from './lane.mjs';
import { statePath } from './names.mjs';
import { checkoutOf, runOwner } from './report.mjs';
import { stampOf } from './ui-fun-watch.mjs';
import { ACTIVE, readJournal } from './ui-workflows.mjs';

export const OWN_REUSE_MS = 15000;
// DH-2896: how late Archon is asked while the files that name a change (the run journal, a run's own log) name none.
export const UNNAMED_MS = 120000;
// A last good list answers a page while the new one is read, until this long after the last look that needed no new one
// (DH-2877).
const LAST_GOOD_MS = 120000;
// The list children end with their process tree after 30 s; a slower list is kept from the page by its own bound.
export const LIST_MS = 30000;
// DH-1579: the child that runs the list is ended with its process tree 15 s after the list's own bound.
const CHILD_MS = LIST_MS + 15000;
const CHILD = path.join(builderRoot, 'src/ui-runs-child.mjs');

// One answer read in a child hb (`script`, given `input` and an `out` file), so no read step runs on the page server's
// thread. The child writes { [key] } or { error } to the file; one alive after `ms` is ended with its process tree and the
// read fails, so a hung child never keeps its read in flight. `what` names the read in its errors. A test names in `ready`
// the file its stand-in writes once started, so the bound cannot run out while the stand-in is still starting. DH-2343: an
// aborted `signal` (the page stopping) ends the child's tree at once and fails the read after its close, so it is collected.
// `env` is added to the child's environment, for what its arguments must not hold (DH-3071).
export function answerInChild(script, input, { ms, ready = '', key, what, signal, env }) {
  return new Promise((resolve, reject) => {
    const stoppedError = () => new Error(`the page stopped the read of ${what}`);
    if (signal?.aborted) { reject(stoppedError()); return; }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-ui-runs-'));
    const out = path.join(tmp, 'answer.json');
    let late = false, stopped = false, settled = false, timer, cancel = () => {};
    const done = (failure) => {
      if (settled) return;
      settled = true;
      cancel();
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      let answer = null;
      try { answer = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* the child wrote no answer */ }
      fs.rmSync(tmp, { recursive: true, force: true });
      if (answer && Object.hasOwn(answer, key)) resolve(answer[key]);
      else if (stopped) reject(stoppedError());
      else if (late) reject(new Error(`${what} gave no answer within ${ms / 1000} seconds; its reader was ended`));
      else reject(failure ?? new Error(answer?.error ?? `${what} reader ended without an answer`));
    };
    let child;
    const given = { ...process.env, ...env };
    const stop = () => { stopped = true; cancel(); clearTimeout(timer); endTree(child, { graceMs: 0 }); };
    try {
      child = spawn(process.execPath, [script, JSON.stringify({ ...input, out })], { env: given, ...startEnv(given), stdio: 'ignore', detached: DETACHED, windowsHide: true });
    } catch (e) { done(e); return; }
    child.on('error', done);
    child.on('close', () => done());
    // The answer waits for close, so a killed child is reaped before the read fails.
    cancel = whenReady(ready, () => { timer = setTimeout(() => { late = true; endTree(child, { graceMs: 0 }); }, ms); });
    signal?.addEventListener('abort', stop, { once: true });
  });
}

// One project's run list read in a child hb (src/ui-runs-child.mjs), so no listing step (saved-listing parse, run marks,
// saving) runs on the page server's thread.
export const listInChild = (dir, { script = CHILD, ms = CHILD_MS, ready = '', homes = [], signal } = {}) =>
  answerInChild(script, { dir, homes, limit: 1000, timeout: LIST_MS }, { ms, ready, key: 'listed', what: "Archon's run list", signal });

// Answers kept by key: `start()` runs while no answer is kept, its answer is kept for `reuseMs` after it came, so a load past
// the bound (`timeoutMs`) gets `late` and the late answer serves the next load. A read still in flight `timeoutMs` after it
// started answers `late` at once (DH-1579). A failed read ({ error }) is never kept. `startedLate(key,
// start)` starts or finds the same read, waits for nothing and says whether it is past the bound.
export function keptAnswers({ now, timeoutMs, reuseMs, late }) {
  const kept = new Map();
  const isLate = (entry) => entry.at === null && now() - entry.started >= timeoutMs;
  const begin = (key, start) => {
    let entry = kept.get(key);
    if (!entry || (entry.at !== null && now() - entry.at >= reuseMs)) {
      const fresh = { at: null, started: now() };
      fresh.value = new Promise((resolve) => { resolve(start()); }).catch((e) => ({ error: String(e?.message ?? e) }))
        .then((value) => {
          if (value.error) { if (kept.get(key) === fresh) kept.delete(key); } else fresh.at = now();
          return value;
        });
      kept.set(key, (entry = fresh));
    }
    return entry;
  };
  const read = (key, start) => {
    const entry = begin(key, start), error = { error: late };
    if (isLate(entry)) return Promise.resolve(error);
    let timer;
    const wait = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, error); });
    return Promise.race([entry.value, wait]).finally(() => clearTimeout(timer));
  };
  return Object.assign(read, { startedLate: (key, start) => isLate(begin(key, start)) });
}
const time = (at) => (Number.isFinite(Date.parse(at)) ? Date.parse(at) : -Infinity);

// The in-progress runs of the checkout in one listing, newest start first; an unreadable listing throws.
function inProgress(listed, dir, { launched }) {
  if (!Array.isArray(listed?.runs) || listed.runs.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw new Error("Archon's run list is unreadable");
  const checkout = checkoutOf(dir);
  return listed.runs.filter((x) => typeof x.id === 'string' && ACTIVE.has(x.status) && runOwner(x, checkout, launched) === 'own')
    .sort((a, b) => time(b.started_at) - time(a.started_at));
}

// Keep the last successful list separately: a page answers with it at once and the new one comes with the next look
// (DH-2877); `ageMs`, the time since the list was last known to be right, is added once the refresh failed or is late.
// After LAST_GOOD_MS it is only handed out as `last` beside the error, for the top bar's count.
// DH-2896: Archon is asked only when something can have changed: `reuseMs` after a reading once the run journal has
// changed since that reading began, UNNAMED_MS after it once a home's database has (`marks`; `reuseMs` while a listed run
// is still to begin), and otherwise not at all.
// Only display readers use this fallback. The update checker needs a fresh idle signal.
// `childScript`, `childMs` and `childReady` name the default list's child, its bound and its ready file, for tests.
// `list(dir, homes, { signal })` is given the homes the project's run journal names and the owner's stop `signal`
// (DH-2343); the reader's `settled()` waits until every list it started has settled.
export function ownRunsReader({ fallback = true, childScript = CHILD, childMs = CHILD_MS, childReady = '', signal, list = (dir, homes, opts) => listInChild(dir, { script: childScript, ms: childMs, ready: childReady, homes, ...opts }), now = () => Date.now(), timeoutMs = 3000, reuseMs = OWN_REUSE_MS, marks = runListMarks } = {}) {
  const read = keptAnswers({ now, timeoutMs, reuseMs, late: `Archon's run list gave no answer within ${timeoutMs / 1000} seconds` });
  const last = new Map();
  const failed = new WeakSet(); // the last lists whose refresh failed
  const pending = new Set();
  const journalStamp = (dir) => stampOf(statePath(dir, 'runs.jsonl'));
  // Whether the last list still stands without a reading. Every look also notes until when it was known to be right.
  const stands = (kept, dir) => {
    const at = now(), age = at - kept.readAt;
    const named = kept.stamp !== journalStamp(dir);
    const same = !named && kept.marks !== null && kept.marks === marks(kept.homes);
    if (same) kept.staleAt = at;
    // hb's line comes when Archon names a run, seconds before the run begins, and none follows when it does.
    const soon = named || kept.runs.some((run) => ['pending', 'queued'].includes(run.status) && !neverStarted(run, at));
    if (!same && age >= (soon ? reuseMs : Math.max(reuseMs, UNNAMED_MS))) return false;
    kept.stoodAt = at;
    return true;
  };
  const reader = async ({ dir, remote }) => {
    if (remote) return { runs: [] }; // no run of a project opened by its address is at work here (DH-3071)
    const start = () => {
      const job = (async () => {
        // Taken before the reading, so a change that comes during it is a change after it.
        const stamp = fallback && journalStamp(dir), journal = readJournal(dir), homes = [...journal.homes];
        const before = fallback && marks(homes);
        const runs = inProgress(await list(dir, homes, { signal }), dir, journal), at = now();
        if (fallback) last.set(dir, { runs, homes, stamp, marks: before, readAt: at, staleAt: at, stoodAt: at });
        return { runs };
      })();
      pending.add(job);
      job.then(() => pending.delete(job), () => { pending.delete(job); if (last.has(dir)) failed.add(last.get(dir)); });
      return job;
    };
    const kept = last.get(dir);
    if (kept && stands(kept, dir)) return { runs: kept.runs };
    const since = kept && now() - kept.stoodAt;
    if (since >= 0 && since <= LAST_GOOD_MS) {
      return read.startedLate(dir, start) || failed.has(kept) ? { runs: kept.runs, staleAt: kept.staleAt, ageMs: now() - kept.staleAt } : { runs: kept.runs };
    }
    const answer = await read(dir, start);
    const previous = last.get(dir), ageMs = previous && now() - previous.staleAt;
    return answer.error && ageMs >= 0 ? { ...answer, last: { runs: previous.runs, ageMs } } : answer;
  };
  reader.settled = () => Promise.allSettled([...pending]);
  return reader;
}

export function hasOpenLanding(project) {
  try { return Boolean(laneState(project.dir).lane); }
  catch { return false; }
}

export const runLabel = (count) => `${count} ${count === 1 ? 'run' : 'runs'}`;
export const landingLabel = (n) => `${n} ${n === 1 ? 'landing' : 'landings'}`;

// `unread` names the projects without any list. `old` names those whose list is past LAST_GOOD_MS, with its age: they add
// their last known count and nothing else (DH-2877).
export async function runningCount(projects, ownRuns) {
  const lists = await Promise.all(projects.map((p) => ownRuns(p)));
  const unread = projects.flatMap((p, i) => (lists[i].error && !lists[i].last ? [{ name: p.name, error: lists[i].error }] : []));
  const old = projects.flatMap((p, i) => (lists[i].last ? [{ name: p.name, error: lists[i].error, ms: lists[i].last.ageMs }] : []));
  const isPaused = (x) => x.status === 'paused';
  const count = lists.flatMap((l) => l.runs ?? l.last?.runs ?? []).filter((x) => !isPaused(x)).length;
  // A project's lane remains known even if its run list is unavailable.
  const landings = projects.filter(hasOpenLanding).length;
  const activity = landings ? { landings } : {};
  if (unread.length && unread.length === projects.length) return { error: unread[0].error, ...activity };
  return { count, paused: lists.flatMap((l) => l.runs ?? []).filter(isPaused).length, ...activity, ...(unread.length && { unread }), ...(old.length && { old }) };
}
