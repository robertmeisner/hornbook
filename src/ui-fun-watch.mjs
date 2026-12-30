// The files that tell Fun mode a change sooner than the panel's kept readings (DH-2888): each is remembered by its time
// and size, so a look that finds nothing new only asks for those, and of a file that grows only the added lines are read.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { BRANCH, git, staleRefs, tip } from '../components/backlog/lib/ledger.mjs';
import { SUMMARY_TYPES } from '../components/backlog/lib/state.mjs';
import { runRoute } from './task-branch.mjs';
import { statePath } from './names.mjs';
import { readActive } from './project.mjs';
import { runJournalRows } from './runs.mjs';

// How far back `lately` reaches, and how old a run list may be against a line of the journal: the list takes seconds.
export const LATELY_MS = 600000;
export const KEPT_MS = 15000;

export const statOf = (file) => { try { return fs.statSync(file); } catch { return null; } };
export const stampOf = (file) => { const s = statOf(file); return s && `${s.mtimeMs}:${s.size}:${s.ino}`; };

// `(file, read)` answers what `read(file)` gave until the file's time or size changes; null without the file.
export function byStamp() {
  const kept = new Map();
  return (file, read) => {
    const stamp = stampOf(file);
    if (kept.get(file)?.stamp !== stamp) kept.set(file, { stamp, value: stamp === null ? null : read(file) });
    return kept.get(file).value;
  };
}

// Hands each whole line added to `file` since the last look to `line`; `begin` starts over when the file was replaced or
// cut. The look answers the file's stat, or null without one, and throws where something else than a file stands. A last
// line without its end waits for the rest.
export function addedLines(file, { begin, line }) {
  let at = 0, ino = null, rest = Buffer.alloc(0);
  return () => {
    const stat = statOf(file);
    if (!stat) return null;
    if (stat.ino !== ino || stat.size < at) { at = 0; rest = Buffer.alloc(0); ino = stat.ino; begin(); }
    if (!stat.isFile()) throw new Error('not a file'); // before the sizes are compared: a folder has none on Windows
    if (stat.size === at) return stat;
    const added = Buffer.alloc(stat.size - at), fd = fs.openSync(file, 'r');
    let read;
    try { read = fs.readSync(fd, added, 0, added.length, at); } finally { fs.closeSync(fd); }
    at += read;
    const all = Buffer.concat([rest, added.subarray(0, read)]), end = all.lastIndexOf(10) + 1;
    rest = all.subarray(end);
    for (const text of all.toString('utf8', 0, end).split('\n')) if (text) line(text);
    return stat;
  };
}

// Whether a line of the run journal puts its run at work: its launch, or a resume that Archon took. An adoption only names
// the run whose work a new one took over, the new one has its own launch, and a recovery that is tried or failed starts nothing.
export const startsRun = (row) => Boolean(row.launch) || (row.recovery === 'resume' && row.state === 'started');

const LIMIT = 'It waits for the provider limit to reset.', ANSWER = 'It waits for an answer.';

// The last word of the run journal on each run: { state: 'work' | 'stopped' | 'ended', at, reason, verdict, launch,
// profile, artifacts }. A damaged line is left out.
export function journalReader(dir) {
  const runs = new Map();
  const look = addedLines(statePath(dir, 'runs.jsonl'), {
    begin: () => runs.clear(),
    line: (text) => {
      for (const { row, invalid } of runJournalRows(text)) {
        if (invalid || typeof row?.run !== 'string') continue;
        const run = runs.get(row.run) ?? { state: 'work', at: row.at, reason: null, verdict: null, launch: null, profile: null, artifacts: null };
        runs.set(row.run, run);
        const set = (state, more) => Object.assign(run, { state, at: row.at ?? run.at, reason: null, verdict: null }, more);
        if (row.profile?.id) run.profile ??= row.profile;
        if (typeof row.artifacts === 'string') run.artifacts = row.artifacts;
        if (row.launch) run.launch ??= row;
        if (startsRun(row)) set('work');
        if (row.quotaStop) set('stopped', { reason: LIMIT });
        if (row.decisionWait) set('stopped', { reason: ANSWER });
        if (row.verdict === 'paused') set('stopped', { reason: run.reason ?? ANSWER });
        else if (row.verdict) set('ended', { verdict: row.cancelledBy ? 'cancelled' : row.verdict });
        if (row.cancelLaunch) set('ended', { verdict: 'cancelled' });
        if (row.retired) set('ended');
      }
    },
  });
  return () => { look(); return runs; };
}
// Why a run Archon lists as paused stands still, where the journal does not say.
export const pauseReason = (row) => (row.metadata?.wait?.kind === 'quota' ? LIMIT : ANSWER);

// One run's log: the step or steps it is at, when the last of them began, whether the run has come to its end, and the
// last sign of life. Between two steps the last one stands. `moves` counts the lines that begin, end or skip a step.
export function logReader(file) {
  const open = new Map();
  let last = null, ended = false, moves = 0;
  const look = addedLines(file, {
    begin: () => { open.clear(); last = null; ended = false; },
    line: (text) => {
      if (!/"type":\s*"(?:node|workflow)_/.test(text)) return;
      let row;
      try { row = JSON.parse(text); } catch { return; }
      const { type, step, ts } = row;
      if (type === 'workflow_start' || type === 'workflow_resume') { open.clear(); ended = false; }
      if (type === 'workflow_complete') ended = true;
      if (typeof step !== 'string') return;
      moves++;
      if (type === 'node_start') { open.set(step, ts); last = { step, at: ts }; ended = false; }
      else open.delete(step);
    },
  });
  return () => {
    const stat = look();
    return stat && { step: [...open.keys()].join(', ') || last?.step || null, at: last?.at ?? null, ended, moves, seen: stat.mtimeMs };
  };
}

const RECEIPT = /^receipts\/([A-Za-z][A-Za-z0-9]*-\d+)\/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z-(.+)-[0-9a-f]+\.json$/;
// The records of tasks the backlog has at `to` and had not at `from` (all of them without one), [{ task, step, at }], from
// their file names alone, below `folder` only. A decision on a summary is the step it decides, as everywhere else (DH-2979).
export function recordNames(dir, from, to, folder = 'receipts') {
  const diff = from && git(dir, ['diff', '--name-only', '--no-renames', '--diff-filter=A', from, to, '--', folder], { allowFail: true });
  const names = (diff?.ok ? diff : git(dir, ['ls-tree', '-r', '--name-only', to, '--', folder])).out.split('\n');
  return names.map((name) => RECEIPT.exec(name)).filter(Boolean).map(([, task, y, mo, d, h, mi, s, ms, step]) => ({ task, step: SUMMARY_TYPES.get(step) ?? step, at: `${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}Z` }));
}

// The steps of tasks recorded lately, [{ task, step, at }], from the names of the files each new tip of the backlog adds.
// Git is asked only when the ref moved, and no receipt is opened. `span` is how far back they reach.
export function stepsReader(dir, now, span = LATELY_MS) {
  let route, refs, stamp, tipSeen = null, steps = [];
  return () => {
    if (!refs) { route = runRoute(dir); refs = [route.ref(BRANCH), 'packed-refs'].map((ref) => path.join(commonDir(dir), ref)); }
    const seen = refs.map(stampOf).join();
    const recent = ({ at }) => now() - Date.parse(at) <= span;
    if (seen !== stamp) {
      staleRefs(dir);
      const at = tip(dir, route);
      if (at && at !== tipSeen) {
        const known = new Set(steps.map((x) => JSON.stringify(x)));
        steps = [...steps, ...recordNames(dir, tipSeen, at).filter((x) => recent(x) && !known.has(JSON.stringify(x)))];
        tipSeen = at;
      }
      stamp = seen;
    }
    return (steps = steps.filter(recent));
  };
}

// The active release and the versions that became active lately.
export function releaseReader(dir, now, span = LATELY_MS) {
  const kept = byStamp();
  return () => {
    const active = kept(statePath(dir, 'active.json'), () => { try { return readActive(dir); } catch { return null; } });
    const history = Array.isArray(active?.history) ? active.history : [];
    return { release: active?.release ?? null, lately: history.filter((h) => h?.action === 'activate' && now() - Date.parse(h.at) <= span).map((h) => ({ release: h.release, at: h.at })) };
  };
}
