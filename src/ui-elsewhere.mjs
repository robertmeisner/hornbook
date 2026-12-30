// Which tasks of a project are being built on another computer (DH-3081). The backlog names every claim, whoever made it;
// what this computer started and wrote lies in its own files, so nothing is asked of the other computer.
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { stamp } from '../components/backlog/lib/format.mjs';
import { IDLE_CLAIM_MS } from '../components/backlog/lib/groom.mjs';
import { BRANCH, git, ownClaimsPath } from '../components/backlog/lib/ledger.mjs';
import { runRoute } from './task-branch.mjs';
import { repeatsBacklog } from './ui-components.mjs';
import { fetchedAt } from './ui-project.mjs';
import { addedLines, journalReader, recordNames } from './ui-fun-watch.mjs';
import { journalFolders } from './ui-remote-mode.mjs';
import { taskOfRun } from './ui-run-reason.mjs';

const MIN = 60000;
// A claim made here is on record some minutes before its run stands in the journal.
const WAIT_MS = 5 * MIN;

// What one checkout knows of its own work: the runs it launched, and whether a claim reached the backlog from here. The
// backlog script notes each claim it writes. A claim it has not noted came from elsewhere, or from an older script here:
// then git's log of the ref tells how each revision came, a write of this computer as `update by push`, and the first
// revision that holds the claim's record tells how the claim came. A clone starts without a log, so its first line says
// nothing of a claim that stood there before it. With neither the note nor the log only the journal decides.
function ownWork(dir) {
  const common = commonDir(dir), route = runRoute(dir), ref = route.ref(BRANCH), revisions = [], written = new Map(), noted = new Set();
  const notes = addedLines(ownClaimsPath(dir, route), { begin: () => noted.clear(), line: (name) => noted.add(name.slice(0, name.lastIndexOf('-') + 1)) });
  const journals = journalFolders(dir, common).map((d) => journalReader(d));
  const look = addedLines(path.join(common, 'logs', ref), {
    begin: () => { revisions.length = 0; written.clear(); },
    line: (text) => { const [, was, sha, how] = /^(\S+) (\S+) [^\t]*(?:\t(.*))?$/.exec(text) ?? []; if (sha) revisions.push({ was, sha, here: how === 'update by push' }); },
  });
  return {
    launched: ({ id, at }) => journals.some((read) => [...read().values()].some(({ launch }) => launch && taskOfRun(launch) === id && Date.parse(launch.at) >= Date.parse(at))),
    wrote({ id, at }) {
      const name = `receipts/${id}/${stamp(at)}-claim-`;
      try { notes(); } catch { /* it cannot be read, so the log tells */ }
      if (noted.has(name)) return true;
      look();
      if (!written.has(name)) {
        const holds = (sha) => git(dir, ['ls-tree', '--name-only', sha, `receipts/${id}/`], { allowFail: true }).out.includes(name);
        let from = 0, to = revisions.length;
        while (from < to) { const mid = (from + to) >> 1; if (holds(revisions[mid].sha)) to = mid; else from = mid + 1; }
        if (from === revisions.length) return false; // not in the log yet
        written.set(name, revisions[from].here && !(from === 0 && holds(revisions[0].was)));
      }
      return written.get(name);
    },
  };
}

// `(project, shown)` answers the builds elsewhere of a project, [{ id, task, holder, at, minutes }]; one of whose holder
// nothing was heard for IDLE_CLAIM_MS has `quiet` too, the minutes since (DH-3104). They count only to the last reading of
// the backlog, since nothing can be heard while the remote does not answer (DH-3105). `shown` are the
// projects the page is about, of which the first checkout of a backlog tells them. The runs a project opened by its
// address knows are those its backlog recorded, so none of its work is this computer's and nothing is waited for.
export function elsewhereReader({ projects, now }) {
  const own = new Map(), ends = new Map();
  const ownOf = ({ dir }) => { if (!own.has(dir)) own.set(dir, ownWork(dir)); return own.get(dir); };
  const ended = (project, { id, at }) => {
    if (ends.get(project)?.ledger !== project.ledger) ends.set(project, { ledger: project.ledger, of: new Map() });
    const { of } = ends.get(project);
    if (!of.has(id)) of.set(id, recordNames(project.dir, null, project.ledger, `receipts/${id}/`).filter((r) => r.step === 'run').map((r) => Date.parse(r.at)));
    return of.get(id).some((end) => end >= Date.parse(at));
  };
  return (project, shown) => {
    if (project.error || !project.claims?.length || repeatsBacklog(project, shown)) return [];
    const at = now().getTime(), checkouts = projects.filter((p) => !p.remote && (p === project || (p.backlog && p.backlog === project.backlog)));
    const here = (claim) => at - Date.parse(claim.at) < WAIT_MS || checkouts.map(ownOf).some((o) => o.launched(claim) || o.wrote(claim));
    const read = Math.min(at, fetchedAt(project) || at);
    return project.claims.filter((claim) => !(!project.remote && here(claim)) && !ended(project, claim))
      .map((claim) => {
        const heard = read - Date.parse(claim.seen ?? claim.at); // an older task script does not tell the last record
        return { id: `elsewhere-${claim.id}`, task: claim.id, holder: claim.actor, at: claim.at, minutes: Math.max(0, Math.floor((at - Date.parse(claim.at)) / MIN)), ...(heard > IDLE_CLAIM_MS && { quiet: Math.floor(heard / MIN) }) };
      });
  };
}
