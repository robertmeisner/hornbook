// DH-2360: whether a landing pump (hb pump --land) runs for this project, read from the status file the pump writes,
// monitor/pump-status.json in the state folder of the project's primary checkout (the rule of monitorPath in
// src/pump-status.mjs, which the pinned task script cannot import). Answers 'pump', 'deliver' or 'unknown'; never throws.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from './cache.mjs';
import { git } from './ledger.mjs';
import { statePath } from './names.mjs';
import { workflowConfig } from './remotes.mjs';

const real = (dir) => fs.realpathSync(dir);

// A pid that answers signal 0 is live; EPERM means it lives under another user.
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) {
    if (e.code === 'EPERM') return true;
    if (e.code === 'ESRCH') return false;
    throw e;
  }
}

// shortcut: a pid reused after a killed pump reads as a live pump; probe the pump lock socket if that ever misleads.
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
    return alive(status.pid) ? 'pump' : 'deliver';
  } catch { return 'unknown'; }
}
