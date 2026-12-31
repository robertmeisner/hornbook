// hb clean's workflow copies of finished runs (DH-2320). Archon keeps the workflow files a run started with in
// <engine home>/workspaces/<owner>/<repo>/workflow-source/runs/<run id>: a full copy in older engines, a link into the
// shared store/ beside it from 0.18.0. Only a resume (a failed run with its worktree) and hb run --check before it records
// a verdict read it, so a copy of a run whose verdict is recorded and that can no longer be continued is listed and goes on
// --yes. Only folders whose run id a line of this project's runs.jsonl names are looked at; a link goes as the link, and
// store/ is never touched.
import fs from 'node:fs';
import path from 'node:path';
import { engineHomes } from './archon-home.mjs';
import { engineOf } from './archon.mjs';
import { bytesOf } from './clean-releases.mjs';
import { exists } from './util.mjs';
import { statePath } from './names.mjs';

export const COPY_KIND = 'workflow-copy';
export const OPEN = ['pending', 'queued', 'running', 'paused'];
// The recorded verdicts of a failed run (src/clean.mjs verdicts): it may still be resumed while Archon has it failed.
const FAILED = ['blocked', 'repaired', 'interrupted', 'retired'];
const mb = (bytes) => (bytes / 2 ** 20).toFixed(1);
const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };

// Entries of dir, [] when it is missing; never follows a link (Dirent reads the entry itself).
function entries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []; throw e; }
}

// Every run id a line of this project's runs.jsonl names.
export function projectRuns(project) {
  const file = statePath(project, 'runs.jsonl');
  const ids = new Set();
  if (!exists(file)) return ids;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    try { const r = JSON.parse(line); if (typeof r?.run === 'string' && r.run) ids.add(r.run); } catch { /* blank or partial */ }
  }
  return ids;
}

// The copies of this project's runs in the known homes: { home, version, run, path, link }.
function copies(project, homes) {
  const ids = projectRuns(project);
  const out = [];
  if (!ids.size) return out;
  for (const { home, version } of homes) {
    const ws = path.join(home, 'workspaces');
    for (const owner of entries(ws).filter((e) => e.isDirectory())) {
      for (const repo of entries(path.join(ws, owner.name)).filter((e) => e.isDirectory())) {
        const runs = path.join(ws, owner.name, repo.name, 'workflow-source', 'runs');
        for (const e of entries(runs)) {
          if (ids.has(e.name) && (e.isDirectory() || e.isSymbolicLink())) out.push({ home, version, run: e.name, path: path.join(runs, e.name), link: e.isSymbolicLink() });
        }
      }
    }
  }
  return out;
}

// Why a copy stays, or null when it may go. state: { verdicts, listings, holds } as hb clean read them; listings are
// engineListings' entries, and a known home missing from them was not read.
function keepReason(project, copy, { verdicts, listings, holds }, programs) {
  const id = copy.run;
  if (holds.some((h) => h.run === id)) return `run ${id} has an unresolved operator stop; inspect it with hb run --check ${id}`;
  const verdict = verdicts.get(id);
  if (!verdict) return `hb has not recorded a verdict for run ${id}`;
  const listed = listings.find((e) => key(e.home) === key(copy.home));
  if (!listed) {
    if (!programs.has(copy.home)) programs.set(copy.home, !!engineOf(project, copy.path)?.bin);
    return programs.get(copy.home)
      ? `hb did not read the run list of its engine home ${copy.home}, so it cannot tell whether run ${id} can be continued`
      : `its engine home ${copy.home} has no engine program (Archon ${copy.version}) here, so hb cannot list that home's runs`;
  }
  const row = (listed.listing?.runs ?? []).find((r) => r?.id === id);
  if (row && OPEN.includes(row.status)) return `Archon lists run ${id} as ${row.status}`;
  if (verdict === 'passed') return null;
  if (!FAILED.includes(verdict)) return `run ${id} has verdict ${verdict}`;
  // Only a failed run with its worktree can be resumed (hb run --resume).
  if (row?.status === 'failed' && typeof row.working_path === 'string' && row.working_path && exists(row.working_path)) {
    return `run ${id} is failed and its worktree ${row.working_path} exists, so hb run --resume may still continue it`;
  }
  return null;
}

// Why the run can no longer be continued, for a copy keepReason lets go.
function goneReason(copy, { verdicts, listings }) {
  const verdict = verdicts.get(copy.run);
  if (verdict === 'passed') return `run ${copy.run} passed`;
  const row = (listings.find((e) => key(e.home) === key(copy.home))?.listing?.runs ?? []).find((r) => r?.id === copy.run);
  return !row ? `run ${copy.run} is ${verdict} and Archon no longer lists it`
    : row.status !== 'failed' ? `run ${copy.run} is ${verdict} and Archon has it ${row.status}`
      : `run ${copy.run} is ${verdict} and its worktree is gone`;
}

/** { remove, keep } of workflow-copy items: { kind, name, path, run, reason, bytes }. state is { verdicts, listings,
 * holds }: the recorded verdict per run id, engineListings' entries and the held operator stops ({ run }). */
export function copyPlan(project, state, homes = engineHomes()) {
  const remove = [];
  const keep = [];
  const programs = new Map();
  for (const copy of copies(project, homes)) {
    const item = { kind: COPY_KIND, name: copy.path, path: copy.path, run: copy.run, reason: keepReason(project, copy, state, programs), bytes: null };
    if (item.reason) { keep.push(item); continue; }
    item.bytes = bytesOf(copy.path);
    item.reason = `${goneReason(copy, state)}; ${copy.link ? 'a link into the shared store, which stays' : `${mb(item.bytes)} MB`}`;
    remove.push(item);
  }
  return { remove, keep };
}

/** Why a listed copy may no longer go, or null. state is read again for the removal: { verdicts, listings, holds }, or
 * { all: reason } when it could not be. */
export function copyChanged(project, item, state) {
  if (state.all) return state.all;
  try { fs.lstatSync(item.path); } catch { return 'gone since the listing'; }
  const homes = engineHomes();
  const home = homes.find((h) => key(item.path).startsWith(key(path.join(h.home, 'workspaces')) + path.sep));
  if (!home) return 'no longer in a known engine home';
  const why = keepReason(project, { ...home, run: item.run, path: item.path }, state, new Map());
  return why ? `${why} since the listing` : null;
}

/** Removes a copy: a link as the link, a folder whole; { ok, stderr }. */
export function copyRemove(item) {
  try {
    const link = fs.lstatSync(item.path).isSymbolicLink();
    fs.rmSync(item.path, { recursive: !link });
  } catch (e) { return { ok: false, stderr: e.message }; }
  try { fs.lstatSync(item.path); return { ok: false, stderr: 'still present after removal' }; } catch { return { ok: true }; }
}
