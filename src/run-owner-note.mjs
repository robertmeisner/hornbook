// hb's own note on the process that carries a run (DH-3205): its number and since when hb knows it. Archon's record names the
// number without a time, and Windows gives the number of an ended process to another program within seconds, so only the
// note tells that program from the owner. One small file per run in hb's store for this computer, so every worktree reads it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, storeDir, writeJson } from './util.mjs';

const KEEP_MS = 30 * 24 * 3600_000;
const folder = () => path.join(storeDir(), 'run-owners');
// Null for a run id that is no plain file name.
const fileOf = (runId) => (/^[\w-]+$/.test(runId ?? '') ? path.join(folder(), `${runId}.json`) : null);
const read = (runId) => { try { return readJson(fileOf(runId)); } catch { return null; } };

// Called at each look at a run that hb carries. The first look that names an owner writes the note, a later one leaves its
// time alone. A note that cannot be written only means that this run is judged without one.
export function noteRunOwner(runId, detail) {
  const { host, pid } = detail?.metadata?.execution_owner ?? {};
  const file = fileOf(runId);
  if (!file || host !== os.hostname() || !Number.isInteger(pid) || pid <= 0 || read(runId)?.pid === pid) return;
  try {
    writeJson(file, { pid, at: new Date().toISOString() });
    for (const name of fs.readdirSync(folder())) {
      const old = path.join(folder(), name);
      if (Date.now() - fs.statSync(old).mtimeMs > KEEP_MS) fs.rmSync(old, { force: true });
    }
  } catch { /* the next look tries again */ }
}

// Since when hb knows `pid` as the owner of the run; null without a note or with one on another number.
export const ownerKnownSince = (runId, pid) => { const note = read(runId); return note?.pid === pid ? note.at : null; };

// Archon goes on with a run in a new process, which can have the old number: a note from before `before` is about the old one.
export function dropOwnerNote(runId, before = Date.now()) {
  const note = read(runId);
  if (note && !(Date.parse(note.at) >= before)) try { fs.rmSync(fileOf(runId), { force: true }); } catch { /* the new owner's note replaces it */ }
}
