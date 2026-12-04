// DH-1469: a project's runs in progress for hb ui, from Archon's run list read through its command line as `hb report`
// reads it (src/report.mjs), so the page's running counter, Overview's Running now and the top of the Workflows list need
// no console. A run counts when its status is in progress (paused included: it still waits on someone) and its workflow
// source proves it is this checkout's (runOwner, with the project's run journal naming the runs hb launched).
import { startRunsListing } from './archon.mjs';
import { checkoutOf, runOwner } from './report.mjs';
import { ACTIVE, readJournal } from './ui-workflows.mjs';

export const OWN_REUSE_MS = 15000;
// The list children end with their process tree after 30 s; a slower list is kept from the page by its own bound.
const LIST_MS = 30000;
const listRuns = (dir) => startRunsListing(dir, { limit: 1000, timeout: LIST_MS }).wait();
const time = (at) => (Number.isFinite(Date.parse(at)) ? Date.parse(at) : -Infinity);

// The in-progress runs of the checkout in one listing, newest start first; an unreadable listing throws.
function inProgress(listed, dir) {
  if (!Array.isArray(listed?.runs) || listed.runs.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw new Error("Archon's run list is unreadable");
  const checkout = checkoutOf(dir);
  const { launched } = readJournal(dir);
  return listed.runs.filter((x) => typeof x.id === 'string' && ACTIVE.has(x.status) && runOwner(x, checkout, launched) === 'own')
    .sort((a, b) => time(b.started_at) - time(a.started_at));
}

// A reader `(project) => Promise<{ runs } | { error }>`: one list read per project, kept while it runs and for 15 seconds
// after it answered, so a load past the bound (`timeoutMs`) gets an error and the late answer serves the next load. A
// failed read is never kept.
export function ownRunsReader({ list = listRuns, now = () => Date.now(), timeoutMs = 3000, reuseMs = OWN_REUSE_MS } = {}) {
  const kept = new Map();
  return (project) => {
    const { dir } = project;
    let entry = kept.get(dir);
    if (!entry || (entry.at !== null && now() - entry.at >= reuseMs)) {
      const fresh = { at: null };
      fresh.value = new Promise((resolve) => { resolve(list(dir)); }).then((listed) => ({ runs: inProgress(listed, dir) }))
        .catch((e) => ({ error: String(e?.message ?? e) }))
        .then((value) => {
          if (value.error) { if (kept.get(dir) === fresh) kept.delete(dir); } else fresh.at = now();
          return value;
        });
      kept.set(dir, (entry = fresh));
    }
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, { error: `Archon's run list gave no answer within ${timeoutMs / 1000} seconds` }); });
    return Promise.race([entry.value, late]).finally(() => clearTimeout(timer));
  };
}
