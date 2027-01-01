// DH-1552: the free space where Archon creates run worktrees, read before a launch that creates one, and the decision
// whether one run's documented need (`"disk": { "runGB": <n> }` in hornbook.json, built into the release) fits.
import fs from 'node:fs';
import path from 'node:path';
import { sharedWorkflowFile } from './names.mjs';
import { requireWhole } from './release-whole.mjs';
import { readJson } from './util.mjs';

const GB = 1e9;
const gb = (bytes) => `${(bytes / GB).toFixed(1)} GB`;

// Free bytes on the volume of `dir`, or of its nearest existing parent folder: { free } or { error }.
// HB_TEST_DISK_FREE_BYTES (a byte count, or `unreadable`) replaces the reading in tests.
export function readFree(dir, env = process.env) {
  const seam = env.HB_TEST_DISK_FREE_BYTES;
  if (seam) return /^\d+$/.test(seam) ? { free: Number(seam) } : { error: `HB_TEST_DISK_FREE_BYTES is ${seam}` };
  let at = path.resolve(dir);
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  try {
    const s = fs.statfsSync(at);
    return { free: Number(s.bavail) * Number(s.bsize) };
  } catch (err) { return { error: err.message }; }
}

// The `disk:` line and whether the run may start. Only a reading below a set requirement refuses.
// The limit is read from the active release, so the advice names the steps that make a lower one count (DH-2723).
export function diskDecision({ free, error, needGB = null, path: where }) {
  if (error !== undefined) return { ok: true, line: `disk: free space under ${where} cannot be read (${error}); the run starts without the disk check` };
  if (needGB == null) return { ok: true, line: `disk: ${gb(free)} free under ${where}; disk.runGB is not set, so no requirement is checked` };
  const need = needGB * GB;
  if (free < need) return { ok: false, line: `disk: ${gb(free)} free under ${where}, below the ${gb(need)} one run needs (disk.runGB ${needGB}); free space there, or lower disk.runGB in hornbook.json, run hb build --bump patch and hb apply, and commit what hb apply lists; then start the run again` };
  return { ok: true, line: `disk: ${gb(free)} free under ${where}, ${gb(need)} needed (disk.runGB), ${gb(free - need)} left after the run` };
}

// The check a launch makes: the release's requirement against the free space under `where`, the folder the run's
// worktree is made in (`<ARCHON_HOME>/workspaces`). A release built without the setting has no disk.json and so no requirement;
// a folder that is not whole stops the launch.
export function diskCheck(releaseDir, where, env = process.env) {
  const file = sharedWorkflowFile(releaseDir, 'disk.json');
  let needGB = null;
  try { needGB = readJson(file).runGB ?? null; } catch { requireWhole(releaseDir, file, 'cannot be read'); }
  return diskDecision({ ...readFree(where, env), needGB, path: where });
}
