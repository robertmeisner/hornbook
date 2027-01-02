// DH-2360: whether a landing pump (hb pump --land) runs for this project, read from the status file the pump writes,
// monitor/pump-status.json in the state folder of the project's primary checkout (the rule of monitorPath in
// src/pump-status.mjs, which the pinned task script cannot import). Answers 'pump', 'deliver' or 'unknown'; never throws.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from './cache.mjs';
import { git } from './ledger.mjs';
import { statePath } from './names.mjs';
import { laterProgram } from './process-tree.mjs';
import { workflowConfig } from './remotes.mjs';

// DH-3133: the open lane (src/lane.mjs) in the state folder of `main`, the main checkout, that holds this task at this
// reviewed commit, or null. A lane file that is there and cannot be read throws.
export function laneHolding(main, id, reviewedHead) {
  let text;
  try { text = fs.readFileSync(path.join(statePath(main, 'integration/lane'), 'current.json'), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  const lane = JSON.parse(text);
  return [...lane.steps, ...(lane.contained ?? [])].some((s) => s.task === id && s.reviewedHead === reviewedHead) ? lane : null;
}

// A take-back belongs to one reviewed commit. Keep its reason on the same line
// even when the coordinator gave several lines of explanation.
export function takenBackStep(id, d) {
  const back = d.landYesTakenBack;
  if (!d.reviewedHead || back?.commit !== d.reviewedHead) return null;
  return `the yes was taken back (${back.reason.replace(/\s+/g, ' ')}): hb task land-yes ${id}@${d.reviewedHead} --as ${d.roles?.coordinator?.holder || '<coordinator>'}`;
}

export const reachedOrigin = (lane) => !!(lane.pushed || lane.partial || lane.recorded);
// A lane the pump prepared after each yes. Its landing step reads the yes again only to see whether it was taken back.
export const ordinaryPumpLane = (lane) => lane.preparedBy === 'pump' && !lane.beforeYes && !lane.hasReceipts && !reachedOrigin(lane);

// What becomes of an ordinary pump lane whose yes was taken back (DH-3170): a running pump settles it alone; the two lane
// commands are for a person without one. `yes` is the command that gives the yes again; `lane` is named while its check may run.
export const takenBackWays = (yes, lane) => `a running hb pump --land drops ${lane ? `lane ${lane}` : 'this lane'} ${lane ? 'by itself once its check has ended' : 'by itself'} and lands the other tasks; the task itself lands after a new yes or, when it was sent back, like any task after its next review; a new yes given before the drop still lands this lane without a second check, with hb lane land when the pump was started again meanwhile: ${yes}; where no pump runs, hb lane land --as <coordinator> lands this lane after that yes without a second check, or hb lane drop${lane ? ', once no check runs,' : ''} removes it for the other tasks`;

const real = (dir) => fs.realpathSync(dir);

// A pid that answers signal 0 is live; EPERM means it lives under another user.
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) {
    if (e.code === 'EPERM') return true;
    if (e.code === 'ESRCH') return false;
    throw e;
  }
}

// shortcut: on Linux and macOS a pid reused after a killed pump reads as a live pump; probe the pump lock socket if that
// ever misleads. On Windows the pump's start in the status tells a later program.
export function pumpLanding(project) {
  try {
    const common = commonDir(project);
    const primary = common && workflowConfig(project, git).primary;
    // As primaryOf does: the primary must own the shared Git directory, never be guessed.
    if (!primary || commonDir(primary) == null || real(commonDir(primary)) !== real(common)) return 'unknown';
    let text;
    try { text = fs.readFileSync(path.join(statePath(primary, 'monitor'), 'pump-status.json'), 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return 'deliver';
      throw e;
    }
    const status = JSON.parse(text);
    if (!status || typeof status !== 'object' || Array.isArray(status)) return 'unknown';
    if (status.endedReason || status.land !== true) return 'deliver';
    if (!Number.isInteger(status.pid) || status.pid <= 0) return 'unknown';
    return alive(status.pid) && !laterProgram(status.pid, status.startedAt) ? 'pump' : 'deliver';
  } catch { return 'unknown'; }
}
