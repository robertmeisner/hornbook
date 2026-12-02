import fs from 'node:fs';
import path from 'node:path';
import { gone } from './archon.mjs';
import { statePath } from './names.mjs';
import { readJson } from './util.mjs';

const MARK = 'upgrade-building.json';

// Written while an activating hb upgrade runs, so hb lane prep waits instead of preparing a lane that goes stale.
// Best effort: a write or removal error never stops the upgrade. Returns the remover.
export function markUpgrade(project) {
  const file = statePath(project, MARK);
  let made;
  try {
    // A first upgrade runs before the state folder exists; a folder made here and left empty is removed again.
    made = fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ pid: process.pid })}\n`);
  } catch { return () => {}; }
  return () => {
    try { fs.rmSync(file, { force: true }); } catch { /* left for the liveness check */ }
    if (made) try { fs.rmdirSync(made); } catch { /* the upgrade wrote into it */ }
  };
}

// The pid of a running upgrade holding the mark, or null; a mark whose process has ended is ignored.
// shortcut: a pid reused by a live process after a killed upgrade still counts, until the mark records the start time.
export function upgradeBuilding(project) {
  let pid;
  try { pid = readJson(statePath(project, MARK), null)?.pid; } catch { return null; }
  return Number.isInteger(pid) && pid > 0 && !gone(pid) ? pid : null;
}
