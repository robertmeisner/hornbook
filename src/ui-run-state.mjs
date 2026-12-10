// DH-1763: one run's step states for its hb ui page when no console draws it, from Archon's own run state: `workflow get
// <id> --verbose --json` from the run's own Archon home (runHomeFor in src/archon.mjs), read in a child of the page server
// (src/ui-run-state-child.mjs) so the page's thread never waits on Archon, as Archon's run list is read (src/ui-own-runs.mjs).
import path from 'node:path';
import { builderRoot } from './identity.mjs';
import { answerInChild, keptAnswers, OWN_REUSE_MS } from './ui-own-runs.mjs';

// Each Archon read in the child is bounded at 30 s; the child is ended with its process tree 15 s after that.
export const READ_MS = 30000;
const CHILD = path.join(builderRoot, 'src/ui-run-state-child.mjs');

// One run's `workflow get` answer read in a child hb; it rejects with the reason when no answer comes.
export const readInChild = (dir, runId, { script = CHILD, ms = READ_MS + 15000, ready = '' } = {}) =>
  answerInChild(script, { dir, runId, timeout: READ_MS }, { ms, ready, key: 'detail', what: "Archon's run state" });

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
