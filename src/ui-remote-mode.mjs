// Whether a project is worked on from another computer (DH-3077), told from what already lies on this one: the newest
// record of its shared backlog came here by a fetch, and more than a day after the last thing this computer did for it,
// a line in its run journal or a backlog write of its own. It is worked out again when one of those files changes.
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { BRANCH, git, staleRefs, tip } from '../components/backlog/lib/ledger.mjs';
import { runRoute } from './task-branch.mjs';
import { statePath } from './names.mjs';
import { runJournalRows } from './runs.mjs';
import { addedLines, stampOf } from './ui-fun-watch.mjs';
import { hasOpenLanding } from './ui-own-runs.mjs';
import { fetchedAt } from './ui-project.mjs';

const DAY = 24 * 3600000;

// What a file told last of the lines `line` finds something in; `at()` reads what was added.
function lastOf(file, found) {
  let last = [];
  const look = addedLines(file, { begin: () => { last = []; }, line: (text) => { last = found(text, last); } });
  return () => { look(); return last; };
}
// The folders whose run journals tell of a checkout: a run of a linked worktree stands in the main checkout's as well.
export const journalFolders = (dir, common) => [...new Set([dir, ...(path.basename(common) === '.git' ? [path.dirname(common)] : [])])];

// The facts of one checkout: null for one that is worked on here, else { came } or { unclear }. git notes in the log of
// the ref how each record came: a backlog write of this computer as `update by push`, a fetch otherwise.
function factsReader({ dir }) {
  const route = runRoute(dir), common = commonDir(dir), ref = route.ref(BRANCH), log = path.join(common, 'logs', ref), journals = journalFolders(dir, common).map((d) => statePath(d, 'runs.jsonl'));
  const moved = lastOf(log, (text, [, pushed = 0]) => {
    const [, sha, seconds, how] = /^\S+ (\S+) .*> (\d+) [+-]\d+(?:\t(.*))?$/.exec(text) ?? [], own = how === 'update by push';
    return [{ sha, own, at: seconds * 1000 }, own ? seconds * 1000 : pushed];
  });
  const ran = journals.map((file) => lastOf(file, (text, [at = 0]) => [[...runJournalRows(text)].reduce((max, { row }) => Math.max(max, Date.parse(row?.at) || 0), at)]));
  let kept = null;
  return () => {
    const stamp = [log, path.join(common, ref), path.join(common, 'packed-refs'), ...journals].map(stampOf).join(' ');
    if (kept?.stamp === stamp) return kept.value;
    staleRefs(dir);
    const newest = tip(dir, route);
    if (!newest) return null;
    let dark = false;
    const read = (of) => { try { return of(); } catch { dark = true; return []; } };
    const [last, pushed = 0] = read(moved), here = Math.max(pushed, ...ran.map((of) => read(of)[0] ?? 0));
    const told = Number(git(dir, ['log', '-1', '--format=%ct', newest]).out) * 1000;
    const value = last?.own || told - here <= DAY ? null : !dark && last?.sha === newest ? { came: last.at } : { unclear: true };
    kept = dark ? null : { stamp, value };
    return value;
  };
}

// A project opened by its address (DH-3071) is always in this mode: `recorded` says that its pages show the runs its
// backlog recorded, `fetched` is null before the first reading, and `failed` says why the last reading brought nothing.
function recorded(project) {
  let at = null;
  try { at = project.ledger && fetchedAt(project); } catch { /* never read */ }
  return { fetched: at ? new Date(at).toISOString() : null, recorded: true, ...(project.reading.failed && { failed: project.reading.failed }) };
}

// `(project)` answers { fetched }, the time of the last reading of its backlog, for a project in remote mode, { unclear }
// for one of which this computer cannot tell, and null for every other. A run at work and an open landing end the mode at
// once; a run that has stood paused for days does not. Two checkouts of one backlog on this panel are one project.
export function remoteModeReader({ projects, ownRuns }) {
  const readers = new Map();
  const facts = (project) => {
    try {
      if (!readers.has(project)) readers.set(project, factsReader(project));
      return readers.get(project)();
    } catch { return null; }
  };
  const busy = async (project) => {
    if (hasOpenLanding(project)) return true;
    const { runs, last } = await ownRuns(project);
    return !(runs ?? last?.runs ?? []).every((run) => run.status === 'paused');
  };
  return async (project) => {
    if (project?.remote) return recorded(project);
    if (!project?.dir) return null;
    const same = projects.filter((p) => p === project || (p.backlog && p.backlog === project.backlog)), found = same.map(facts);
    if (found.includes(null) || (await Promise.all(same.map(busy))).includes(true)) return null;
    return found.every((f) => f.came) ? { fetched: new Date(fetchedAt(project) || found[same.indexOf(project)].came).toISOString() } : { unclear: true };
  };
}
