// DH-2584: which runs of an older Archon home are this project's. A home knows a project by the folder it was registered
// under, so after the folder moved the home either does not recognise the project or lists only its newer registration.
// A run the project's own run log names is ours wherever it was registered (DH-2660). Any other is placed by its
// registration: run -> project id -> that home's project list -> folder -> Git repository. Names and a run's own recorded
// folder prove nothing here.
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIRS } from './names.mjs';
import { repositoryOf } from './task-launch.mjs';

const FINISHED = new Set(['completed', 'failed', 'cancelled']);

// A folder without a readable repository that still holds a .git entry, a dangling link included, or hb's state folder may
// be what is left of the project's old place.
const abandoned = (folder) => ['.git', ...STATE_DIRS].some((name) => {
  try { return fs.lstatSync(path.join(folder, name)); } catch { return false; }
});

// `runs` is the home's whole list, `projects` its registrations as { id, folder }, `own` this checkout's repository
// (repositoryOf), `scoped` the ids of the runs the home lists for this project alone, or null when it does not recognise
// the project, and `recorded` the run ids in the project's own run log. Returns our runs in the home's order, whether the
// home registers this project, and `unplaced`: the first unfinished run that names no project, one the home does not list
// or one whose folder is gone or abandoned. A home that recognises the project has already named its runs, so there such a
// run is not ours, as a finished one never is.
export function ownRuns({ runs, projects, own, scoped, recorded = new Set() }) {
  const folders = new Map(projects.map((p) => [p.id, p.folder]));
  const places = new Map([...folders].map(([id, folder]) => {
    if (typeof folder !== 'string' || !fs.existsSync(folder)) return [id, 'unknown'];
    const repository = repositoryOf(folder);
    // hb can write its own files under a .git that is no longer a repository; a repository has a HEAD.
    if (!(repository && fs.existsSync(path.join(repository, 'HEAD'))) && abandoned(folder)) return [id, 'unknown'];
    return [id, own && repository === own ? 'ours' : 'other'];
  }));
  const placeOf = (run) => recorded.has(run.id) ? 'ours' : places.get(run.codebase_id) ?? 'unknown';
  const listed = new Set(scoped);
  return {
    runs: runs.filter((r) => listed.has(r.id) || placeOf(r) === 'ours'),
    registered: [...places.values()].includes('ours'),
    unplaced: scoped ? undefined : runs.find((r) => !FINISHED.has(r.status) && placeOf(r) === 'unknown'),
  };
}

// A row without the parts no reader of the run list uses (a run's detail has them all): they are most of a row's bytes,
// and an old home's whole list is saved.
export function listedRow({ checkout_baseline: _baseline, ...row }) {
  if (!row.metadata) return row;
  const { terminal_graph: _graph, ai_configuration: _ai, model_bindings: _models, node_counts: _counts, dispatch: _dispatch,
    owned_worktree: _worktree, workflow_source: source, ...metadata } = row.metadata;
  return { ...row, metadata: { ...metadata, ...(source && { workflow_source: { origin: source.origin } }) } };
}
