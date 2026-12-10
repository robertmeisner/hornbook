// DH-1469: a project's runs in progress for hb ui, from Archon's run list read through its command line as `hb report`
// reads it (src/report.mjs), so the page's running counter, Overview's Running now and the top of the Workflows list need
// no console. A run counts when its status is in progress (paused included: it still waits on someone) and its workflow
// source proves it is this checkout's (runOwner, with the project's run journal naming the runs hb launched). DH-1693: the
// list reads every Archon home the journal records a launch under as well as the default one.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DETACHED, endTree, whenReady } from '../components/backlog/lib/process-tree.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { checkoutOf, runOwner } from './report.mjs';
import { ACTIVE, readJournal } from './ui-workflows.mjs';

export const OWN_REUSE_MS = 15000;
// The list children end with their process tree after 30 s; a slower list is kept from the page by its own bound.
export const LIST_MS = 30000;
// DH-1579: the child that runs the list is ended with its process tree 15 s after the list's own bound.
const CHILD_MS = LIST_MS + 15000;
const CHILD = path.join(builderRoot, 'src/ui-runs-child.mjs');

// One project's run list read in a child hb (src/ui-runs-child.mjs), so no listing step (saved-listing parse, run marks,
// saving) runs on the page server's thread. The child writes { listed } or { error } to a file; one alive after `ms` is
// ended with its process tree and the read fails, so a hung child never keeps its project in flight. A test names in
// `ready` the file its stand-in writes once started, so the bound cannot run out while the stand-in is still starting.
export function listInChild(dir, { script = CHILD, ms = CHILD_MS, ready = '', homes = [] } = {}) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-ui-runs-'));
    const out = path.join(tmp, 'answer.json');
    let late = false, settled = false, timer, cancel = () => {};
    const done = (failure) => {
      if (settled) return;
      settled = true;
      cancel();
      clearTimeout(timer);
      let answer = null;
      try { answer = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* the child wrote no answer */ }
      fs.rmSync(tmp, { recursive: true, force: true });
      if (answer && Object.hasOwn(answer, 'listed')) resolve(answer.listed);
      else if (late) reject(new Error(`Archon's run list gave no answer within ${ms / 1000} seconds; its reader was ended`));
      else reject(failure ?? new Error(answer?.error ?? "Archon's run list reader ended without an answer"));
    };
    let child;
    try {
      child = spawn(process.execPath, [script, JSON.stringify({ dir, homes, limit: 1000, timeout: LIST_MS, out })], { ...startEnv(process.env), stdio: 'ignore', detached: DETACHED, windowsHide: true });
    } catch (e) { done(e); return; }
    child.on('error', done);
    child.on('close', () => done());
    // The answer waits for close, so a killed child is reaped before the read fails.
    cancel = whenReady(ready, () => { timer = setTimeout(() => { late = true; endTree(child, { graceMs: 0 }); }, ms); });
  });
}
const time = (at) => (Number.isFinite(Date.parse(at)) ? Date.parse(at) : -Infinity);

// The in-progress runs of the checkout in one listing, newest start first; an unreadable listing throws.
function inProgress(listed, dir, { launched }) {
  if (!Array.isArray(listed?.runs) || listed.runs.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw new Error("Archon's run list is unreadable");
  const checkout = checkoutOf(dir);
  return listed.runs.filter((x) => typeof x.id === 'string' && ACTIVE.has(x.status) && runOwner(x, checkout, launched) === 'own')
    .sort((a, b) => time(b.started_at) - time(a.started_at));
}

// A reader `(project) => Promise<{ runs } | { error }>`: one list read per project, kept while it runs and for 15 seconds
// after it answered, so a load past the bound (`timeoutMs`) gets an error and the late answer serves the next load. A
// read still in flight `timeoutMs` after it started answers its error at once (DH-1579). A failed read is never kept.
// `childScript`, `childMs` and `childReady` name the default list's child, its bound and its ready file, for tests.
// `list(dir, homes)` is given the homes the project's run journal names.
export function ownRunsReader({ childScript = CHILD, childMs = CHILD_MS, childReady = '', list = (dir, homes) => listInChild(dir, { script: childScript, ms: childMs, ready: childReady, homes }), now = () => Date.now(), timeoutMs = 3000, reuseMs = OWN_REUSE_MS } = {}) {
  const kept = new Map();
  return (project) => {
    const { dir } = project;
    let entry = kept.get(dir);
    if (!entry || (entry.at !== null && now() - entry.at >= reuseMs)) {
      const fresh = { at: null, started: now() };
      const journal = readJournal(dir);
      fresh.value = new Promise((resolve) => { resolve(list(dir, [...journal.homes])); }).then((listed) => ({ runs: inProgress(listed, dir, journal) }))
        .catch((e) => ({ error: String(e?.message ?? e) }))
        .then((value) => {
          if (value.error) { if (kept.get(dir) === fresh) kept.delete(dir); } else fresh.at = now();
          return value;
        });
      kept.set(dir, (entry = fresh));
    }
    const error = { error: `Archon's run list gave no answer within ${timeoutMs / 1000} seconds` };
    if (entry.at === null && now() - entry.started >= timeoutMs) return Promise.resolve(error);
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, error); });
    return Promise.race([entry.value, late]).finally(() => clearTimeout(timer));
  };
}

// DH-1259: the top bar's running counter over `projects` (the page's project, or every named one on All projects,
// DH-1604): `{ count, paused }` (running, pending and queued runs, and paused ones apart), `{ error }` when no list could
// be read, and `{ count, paused, unread: [{ name, error }] }` when some answered (DH-1579), so one unreadable project
// hides no others.
export async function runningCount(projects, ownRuns) {
  const lists = await Promise.all(projects.map((p) => ownRuns(p)));
  const unread = projects.flatMap((p, i) => (lists[i].error ? [{ name: p.name, error: lists[i].error }] : []));
  const runs = lists.flatMap((l) => l.runs ?? []);
  const paused = runs.filter((x) => x.status === 'paused').length;
  const count = runs.length - paused;
  if (!unread.length) return { count, paused };
  return unread.length === projects.length ? { error: unread[0].error } : { count, paused, unread };
}
