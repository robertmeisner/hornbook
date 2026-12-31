// hb clean's left-behind message folders (DH-3140). hb hands a long run message to Archon through a file in a folder
// hb-run-message-* of its own under the temporary folder. The process that watches the run removes that folder once the run
// is over; when it ended first, or could not learn how the run ended, the folder stays. A run whose result is recorded and
// that Archon does not list as open needs it no more: hb run --resume and --answer put it back from the run artifacts. The
// path comes from the message Archon recorded, so only a folder that still is what hb made is taken.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OPEN, projectRuns } from './clean-workflow-copies.mjs';
import { messagePointer } from './run-preflight.mjs';

export const MESSAGE_KIND = 'message-folder';
const present = (dir) => { try { fs.lstatSync(dir); return true; } catch { return false; } };

// Why the folder is not, or no longer, exactly what hb made, or null.
function foreignReason({ path: dir, sha256 }) {
  try {
    if (!path.basename(dir).startsWith('hb-run-message-')) return 'not a message folder of hb';
    const s = fs.lstatSync(dir);
    if (s.isSymbolicLink()) return 'it is a link, not the folder hb made';
    if (!s.isDirectory()) return 'it is not a folder';
    const file = path.join(dir, 'message.md');
    if (fs.readdirSync(dir).some((name) => name !== 'message.md')) return 'it holds more than message.md';
    if (!fs.lstatSync(file).isFile()) return 'its message.md is not a file';
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex') === sha256 ? null : 'its message.md does not have the recorded digest';
  } catch (e) { return `it cannot be read (${e.code ?? e.message})`; }
}

// Why a folder stays, or null when it may go. state is copyPlan's.
function keepReason(item, { verdicts, listings, holds }) {
  const id = item.run;
  if (holds.some((h) => h.run === id)) return `run ${id} has an unresolved operator stop; inspect it with hb run --check ${id}`;
  const row = listings.flatMap((e) => e.listing?.runs ?? []).find((r) => r?.id === id);
  if (!row) return `Archon no longer lists run ${id}`;
  if (OPEN.includes(row.status)) return `Archon lists run ${id} as ${row.status}`;
  if (!verdicts.get(id)) return `hb has not recorded a verdict for run ${id}`;
  return foreignReason(item);
}

/** { remove, keep } of message-folder items: { kind, name, path, run, sha256, reason, bytes }, one for each folder that
 * still exists and that the recorded message of a run of this project names. state is copyPlan's. */
export function messagePlan(project, state) {
  const ids = projectRuns(project);
  const remove = [];
  const keep = [];
  const seen = new Set();
  for (const row of state.listings.flatMap((e) => e.listing?.runs ?? [])) {
    const pointer = ids.has(row?.id) && messagePointer(row.user_message);
    if (!pointer || path.basename(pointer.file) !== 'message.md') continue;
    const dir = path.dirname(path.resolve(pointer.file));
    if (seen.has(row.id) || !present(dir)) continue;
    seen.add(row.id);
    const item = { kind: MESSAGE_KIND, name: dir, path: dir, run: row.id, sha256: pointer.sha256, bytes: null };
    item.reason = keepReason(item, state);
    if (item.reason) { keep.push(item); continue; }
    item.bytes = fs.statSync(path.join(dir, 'message.md')).size;
    item.reason = `run ${row.id} ended and left its message file behind`;
    remove.push(item);
  }
  return { remove, keep };
}

/** Why a listed folder may no longer go, or null. state is copyChanged's. */
export function messageChanged(item, state) {
  if (state.all) return state.all;
  if (!present(item.path)) return 'gone since the listing';
  const why = keepReason(item, state);
  return why ? `${why} since the listing` : null;
}

/** Removes the message file and then its empty folder, never recursively; { ok, stderr }. */
export function messageRemove(item) {
  try {
    fs.unlinkSync(path.join(item.path, 'message.md'));
    fs.rmdirSync(item.path);
    return { ok: true };
  } catch (e) { return { ok: false, stderr: e.message }; }
}
