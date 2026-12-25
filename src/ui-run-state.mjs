// DH-1763: one run's step states for its hb ui page when no console draws it, from Archon's own run state: `workflow get
// <id> --verbose --json` from the run's own Archon home (runHomeFor in src/archon.mjs), read in a child of the page server
// (src/ui-run-state-child.mjs) so the page's thread never waits on Archon, as Archon's run list is read (src/ui-own-runs.mjs).
import path from 'node:path';
import { listedArtifactsOf } from './archon.mjs';
import { builderRoot } from './identity.mjs';
import { archonLogFile } from './metrics-tools.mjs';
import { logReader } from './ui-fun-watch.mjs';
import { answerInChild, keptAnswers, OWN_REUSE_MS, UNNAMED_MS } from './ui-own-runs.mjs';

// Each Archon read in the child is bounded at 30 s; the child is ended with its process tree 15 s after that.
export const READ_MS = 30000;
const CHILD = path.join(builderRoot, 'src/ui-run-state-child.mjs');

// One run's `workflow get` answer read in a child hb; it rejects with the reason when no answer comes, or when `signal`
// (the page stopping) ends it.
export const readInChild = (dir, runId, { script = CHILD, ms = READ_MS + 15000, ready = '', signal } = {}) =>
  answerInChild(script, { dir, runId, timeout: READ_MS }, { ms, ready, key: 'detail', what: "Archon's run state", signal });

// A reader `(project, runId) => Promise<{ detail } | { error }>`: one read per run, kept while it runs and for 15 seconds
// after it answered; a load past `timeoutMs` gets an error and the late answer serves the next load. `read(dir, runId)` is
// the low-level read (hb ui's `runRead` option), the child by default.
export function runStateReader({ read = readInChild, now = () => Date.now(), timeoutMs = 5000, reuseMs = OWN_REUSE_MS } = {}) {
  const kept = keptAnswers({ now, timeoutMs, reuseMs, late: `it gave no answer within ${timeoutMs / 1000} seconds` });
  return ({ dir }, runId) => kept(`${dir}\n${runId}`, () => Promise.resolve(read(dir, runId)).then((detail) => {
    if (detail?.id !== runId) throw new Error(`its answer names ${detail?.id ? `run ${String(detail.id).slice(0, 8)}` : 'no run'}`);
    return { detail };
  }));
}

// DH-2896: a reader `(run) => log | null` of the log a run of the run list writes (logReader in src/ui-fun-watch.mjs says
// what it answers), which costs Archon nothing; null without a readable log.
export function runLogs() {
  // shortcut: one small entry per run seen stays until the page stops, drop ended runs if a page must stay up for months.
  const logs = new Map();
  return (run) => {
    try {
      if (!logs.has(run.id)) {
        const { file } = archonLogFile(listedArtifactsOf(run), run.id);
        if (!file) return null;
        logs.set(run.id, logReader(file));
      }
      return logs.get(run.id)();
    } catch { return null; }
  };
}

// DH-2876: the reader `({ dir }, runId, run) => { step: state } | null` the Overview and the Workflows list share (DH-2942),
// apart from the run page's, so that page never shows an older state because a list asked first. It answers at once with what the last reading said and
// reads in the background: at most two readings at once for the whole page, none for a run whose reading still runs or
// ended less than 15 seconds ago. DH-2896: while the log of `run`, its row of the run list, names no step that began or
// ended since the last reading, the run is read only after two minutes. A failed reading keeps what was known and is
// tried again after 15 seconds. An aborted `signal` starts nothing more, and `settled()` waits for the readings under
// way, as the run-list reader's does. DH-2917: `known()` answers what the last good reading said and starts none, null once
// that is older than two minutes and the log has moved on since, also while a new reading runs or after one failed.
const MOST = 2;
export function stepStatesReader({ read = readInChild, signal, now = () => Date.now(), logs = runLogs() } = {}) {
  // shortcut: one small entry per run seen stays until the page stops, drop ended runs if a page must stay up for months.
  const kept = new Map(), queue = [], jobs = new Set();
  const pump = () => {
    while (jobs.size < MOST && queue.length && !signal?.aborted) {
      const { entry, dir, runId, moves } = queue.shift();
      let good = false;
      const job = (async () => {
        try {
          const detail = await read(dir, runId, { signal });
          if (detail?.id === runId && Array.isArray(detail.nodes)) {
            const states = Object.fromEntries(detail.nodes.map((n) => [n?.nodeId, n?.state]));
            Object.assign(entry, { states, moves, since: now() });
            good = true;
          }
        } catch { /* what was known stays; the run's own page names the reason */ }
      })().then(() => {
        Object.assign(entry, { busy: false, at: now(), good });
        jobs.delete(job);
        pump();
      });
      jobs.add(job);
    }
  };
  const reader = ({ dir }, runId, run) => {
    const key = `${dir}\n${runId}`;
    const entry = kept.get(key) ?? { states: null, at: -Infinity, busy: false, good: false, moves: null, since: -Infinity };
    kept.set(key, entry);
    const moves = (run && logs(run)?.moves) ?? null;
    const unmoved = entry.good && moves !== null && moves === entry.moves;
    if (!entry.busy && now() - entry.at >= (unmoved ? UNNAMED_MS : OWN_REUSE_MS)) {
      entry.busy = true;
      queue.push({ entry, dir, runId, moves });
      pump();
    }
    return entry.states;
  };
  reader.known = ({ dir }, runId, run) => {
    const entry = kept.get(`${dir}\n${runId}`);
    if (!entry?.states) return null;
    const moves = (run && logs(run)?.moves) ?? null;
    return now() - entry.since < UNNAMED_MS || (moves !== null && moves === entry.moves) ? entry.states : null;
  };
  reader.settled = () => Promise.allSettled([...jobs]);
  return reader;
}
