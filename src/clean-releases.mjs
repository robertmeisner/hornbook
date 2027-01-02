// hb clean's old releases and builds (DH-2317). Every release leaves a folder under the state folder's releases/ and one
// under build/; nothing else removes them. A `release` item is trimmed to the records hb metrics and Hornbook UI read
// (release.json, provider-profiles.json, provider-profiles/), so a run on it keeps its model cohort; a `build` item goes
// whole. A rollback target, a staged or newer release, a folder Git tracks and the release of an unfinished run stay.
import fs from 'node:fs';
import path from 'node:path';
import { listedArtifactsOf } from './run-verify.mjs';
import { compareVersions } from './identity.mjs';
import { statePath, stateRel } from './names.mjs';
import { bareFileName, exists, git } from './util.mjs';

export const RECORDS = ['release.json', 'provider-profiles.json', 'provider-profiles'];
export const RELEASE_KINDS = ['release', 'build'];
// A release id is <name>-<version>, as src/build.mjs releaseId makes it; anything else under build/ is not listed.
const ID = /^(.+)-(\d+\.\d+\.\d+)$/;
const OPEN = ['pending', 'queued', 'running', 'paused'];
// Rollback targets kept besides the active release.
const LAST = 3;
const mb = (bytes) => (bytes / 2 ** 20).toFixed(1);

// Bytes from lstat alone; a link counts as itself.
export function bytesOf(p) {
  const st = fs.lstatSync(p);
  return st.isDirectory() ? fs.readdirSync(p).reduce((n, name) => n + bytesOf(path.join(p, name)), st.size) : st.size;
}
const folders = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
};
// What trimming a release folder removes: every entry but the records.
const extras = (dir) => fs.readdirSync(dir).filter((name) => !RECORDS.includes(name)).sort();

// active.json, pending.json and ledger.json; { all: reason } when one cannot be read (a missing pending or ledger is none).
function readStates(project) {
  const read = (name, optional) => {
    const file = statePath(project, name);
    if (optional && !exists(file)) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not a JSON object');
    return value;
  };
  const out = {};
  for (const [key, name, optional] of [['active', 'active.json', false], ['pending', 'pending.json', true], ['ledger', 'ledger.json', true]]) {
    try { out[key] = read(name, optional); } catch (e) { return { all: `${stateRel(project, name)} cannot be read (${e.message}), so every release is kept` }; }
  }
  return out;
}

// Why the three state files keep release id, or null.
function stateReason({ active, pending, ledger }, id) {
  if (id === active.release) return 'the active release';
  const before = [active.previous, ...(Array.isArray(active.history) ? active.history : []).map((h) => h?.release).reverse()];
  if ([...new Set(before.filter((r) => typeof r === 'string' && r !== active.release))].slice(0, LAST).includes(id)) return `one of the ${LAST} releases active before the active one (a rollback target)`;
  if (pending?.target === id) return 'the release pending.json stages';
  if (ledger?.release === id) return 'the release ledger.json names';
  const [mine, current] = [id, active.release].map((r) => (typeof r === 'string' ? r.match(ID) : null));
  if (mine && current && mine[1] === current[1] && compareVersions(mine[2], current[2]) > 0) return 'newer than the active release';
  return null;
}

// The release active at time at by active.json's history: the last activation at or before it, else the first one's
// from; null when that cannot be told.
function activeAt(active, at) {
  const t = Date.parse(at);
  const history = Array.isArray(active.history) ? active.history : [];
  if (!Number.isFinite(t) || !history.length) return null;
  const last = history.findLast((h) => Date.parse(h?.at) <= t);
  const id = last ? last.release : history[0]?.from;
  return typeof id === 'string' ? id : null;
}

// The release a run started on: its provenance.json, else the release active when it started.
function runReleaseOf(run, active) {
  const artifacts = listedArtifactsOf(run);
  try {
    const named = artifacts && JSON.parse(fs.readFileSync(path.join(artifacts, 'provenance.json'), 'utf8'))?.release;
    if (bareFileName(named)) return named;
  } catch { /* no readable provenance: the start time decides */ }
  const id = activeAt(active, run.started_at);
  return bareFileName(id) ? id : null;
}

/** What unfinished runs need: { all: reason } when one run's release cannot be worked out, else Map id -> reason. Only a
 * run that is pending, queued, running or paused, or has no recorded verdict, counts; one whose release folder is gone
 * needs nothing. foreign(run) names a run of another repository, which is left out. */
export function runNeeds(project, runs, verdicts, active, foreign = () => null) {
  const needs = new Map();
  for (const run of runs) {
    if (foreign(run) || (!OPEN.includes(run.status) && verdicts.has(run.id))) continue;
    const id = runReleaseOf(run, active);
    if (!id) return { all: `the release of run ${run.id} (${run.status}${verdicts.has(run.id) ? '' : ', unchecked'}) cannot be worked out, so every release is kept` };
    if (!needs.has(id) && exists(statePath(project, 'releases', id))) needs.set(id, `run ${run.id} started on it and is ${OPEN.includes(run.status) ? run.status : 'unchecked'}`);
  }
  return needs;
}

// Release folders holding a file Git tracks.
function tracked(project) {
  const rel = stateRel(project, 'releases');
  const r = git(project, 'ls-files', '-z', '--', rel);
  if (!r.ok) throw new Error(`git ls-files failed: ${(r.stderr ?? '').trim()}`);
  return new Set(r.stdout.split('\0').filter(Boolean).map((f) => f.slice(rel.length + 1).split('/')[0]));
}

// An interrupted restore can leave its scratch folder with or without a manifest.
// A recent one may still be in use. Never follow a link when checking its age.
const scratch = (id) => id.startsWith('.restore-');
function oldScratch(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  return stat?.isDirectory() && Date.now() - stat.mtimeMs > 24 * 60 * 60 * 1000;
}

/** { remove, keep } of `release` and `build` items: { kind, name, path, reason, bytes }. runs is the Archon run list,
 * verdicts the recorded verdict per run id. Reads nothing more when no folder is a candidate. */
export function releasePlan(project, { runs, verdicts, foreign }) {
  const releases = folders(statePath(project, 'releases')).filter((id) => {
    const dir = statePath(project, 'releases', id);
    if (scratch(id)) return oldScratch(dir);
    return exists(path.join(dir, 'release.json')) && extras(dir).length > 0;
  });
  const builds = folders(statePath(project, 'build')).filter((id) => ID.test(id));
  const remove = [];
  const keep = [];
  if (!releases.length && !builds.length) return { remove, keep };
  const states = readStates(project);
  const needs = states.all ? states : runNeeds(project, runs, verdicts, states.active, foreign);
  const held = tracked(project);
  const why = (id) => states.all ?? needs.all ?? stateReason(states, id) ?? (held.has(id) ? 'holds files Git tracks' : null) ?? needs.get(id) ?? null;
  for (const [kind, ids] of [['release', releases], ['build', builds]]) {
    for (const id of ids) {
      const dir = statePath(project, kind === 'release' ? 'releases' : 'build', id);
      const reason = why(id);
      if (reason) { keep.push({ kind, name: id, path: dir, reason, bytes: null }); continue; }
      if (kind === 'release' && scratch(id)) {
        const bytes = bytesOf(dir);
        remove.push({ kind, name: id, path: dir, bytes, reason: `unfinished restore older than a day; ${mb(bytes)} MB` });
        continue;
      }
      const bytes = kind === 'release' ? extras(dir).reduce((n, name) => n + bytesOf(path.join(dir, name)), 0) : bytesOf(dir);
      remove.push({ kind, name: id, path: dir, bytes, reason: kind === 'release' ? `old release; trimming it to its records frees ${mb(bytes)} MB` : `build folder of an old release; ${mb(bytes)} MB` });
    }
  }
  return { remove, keep };
}

/** Why a listed item may no longer go, or null: active.json, pending.json and ledger.json are read again; needs is
 * runNeeds' result from the run list read once for the removal. */
export function releaseChanged(project, item, needs) {
  if (item.kind === 'release' && scratch(item.name) && (!oldScratch(item.path) || tracked(project).has(item.name))) return 'restore folder changed since the listing';
  const states = readStates(project);
  const why = states.all ?? needs.all ?? stateReason(states, item.name) ?? needs.get(item.name);
  return why ? `${why} since the listing` : null;
}

/** Removes a build or restore folder, or trims a release folder to its records; { ok, stderr }. */
export function releaseRemove(item) {
  const whole = item.kind === 'build' || scratch(item.name);
  try {
    if (whole) fs.rmSync(item.path, { recursive: true });
    else for (const name of extras(item.path)) fs.rmSync(path.join(item.path, name), { recursive: true });
  } catch (e) { return { ok: false, stderr: e.message }; }
  return whole && exists(item.path) ? { ok: false, stderr: 'still present after removal' } : { ok: true };
}
