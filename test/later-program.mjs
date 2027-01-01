// DH-3205: plays a Windows computer on which every live process number belongs to a program that started at `started`, so a
// case can have a later program take an old number without freeing one. Only the shared question in process-tree.mjs sees
// it: the rest of hb goes on as on the real system.
import fs from 'node:fs';
import path from 'node:path';
import * as tree from '../components/backlog/lib/process-tree.mjs';
import { storeDir } from '../src/util.mjs';

export const hourAgo = () => new Date(Date.now() - 3600_000);

// Returns what puts the real reader back. started: a Date, or null for a start that cannot be read. more: other parts of
// the reader, such as a clock. reader: that of another copy of hb loaded in this process.
export function playWindows(started, more = {}, reader = tree.startTimes ?? {}) {
  // Without the question nothing is played, so a case fails on its own assertion.
  const real = { ...reader };
  Object.assign(reader, { system: () => 'win32', read: () => started?.toISOString() ?? null, kept: new Map(), ...more });
  return () => Object.assign(reader, real);
}
// The live control must predate the hour-old record even on a real Windows host.
// Restore the reader and its cache before simulating a different holder of the same number.
export function withOriginalHolder(read) {
  const restore = playWindows(new Date(Date.now() - 2 * 3600_000));
  try { return read(); } finally { restore(); }
}
// For one case: every live number belongs to a program that started just now.
export const playLaterProgram = (t, started = new Date()) => t.after(playWindows(started));

// hb's note on the owner of a run, in hb's own store for this computer.
export const noteFile = (run) => path.join(storeDir(), 'run-owners', `${run}.json`);
export const noteOf = (run) => { try { return JSON.parse(fs.readFileSync(noteFile(run), 'utf8')); } catch { return null; } };
export function noteOwner(run, pid, at = hourAgo()) {
  fs.mkdirSync(path.dirname(noteFile(run)), { recursive: true });
  fs.writeFileSync(noteFile(run), JSON.stringify({ pid, at: at.toISOString() }));
}
