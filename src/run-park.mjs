// Parked runs (DH-1588): a coordinator leaves a paused run on purpose, with a reason, and passes it on. A park is one
// line in the project state folder's run-parks.jsonl; it changes nothing in Archon, the run or the backlog. It is not
// `hb run --handoff` (another provider profile) and not a provider route hold. A park counts only while its run is paused.
import fs from 'node:fs';
import { taskOf } from './run-cancel.mjs';
import { taskScript } from './task-branch.mjs';
import { statePath } from './names.mjs';

const FILE = 'run-parks.jsonl';
const firstLine = (message) => String(message ?? 'unknown error').split('\n')[0];
// A run as listRuns gives it carries its task; a raw Archon row names it in its message.
const taskIn = (run) => ('task' in run ? run.task : taskOf(run));

// Who may park a run: for a run of a task, the actors in force in the task's coordinator role (its field, an accepted
// handover or a recorded delegate); for a run with no task, the project's default coordinator. No new role is read.
export function parkers(project, run, read = (args) => taskScript(project, args)) {
  const task = taskIn(run);
  if (task) {
    const shown = read(['show', task, '--json']);
    return { task, actors: shown?.roles?.coordinator?.actors ?? [] };
  }
  const start = read(['start', '--json']);
  return { task: null, actors: start?.coordinatorDefault ? [start.coordinatorDefault] : [] };
}

// Appends { run, by, reason, at } for a paused run whose coordinator is the actor; refuses, writing nothing, otherwise.
export function recordPark(project, { runId, actor, reason, runs, coordinators, now = () => new Date().toISOString() }) {
  const id = String(runId ?? '');
  const by = String(actor ?? '').trim();
  const why = String(reason ?? '').trim();
  if (!by) throw new Error('--park needs --as <host>:<name>: the coordinator parking the run; nothing recorded');
  if (!why) throw new Error('--park needs --reason "<why>": why the run is left paused; nothing recorded');
  const run = (Array.isArray(runs) ? runs : []).find((r) => r.id === id);
  if (!run) throw new Error(`run ${id || '(none)'} is not one of this project's runs; nothing recorded`);
  if (run.status !== 'paused') throw new Error(`run ${id} is ${run.status}, not paused; only a paused run can be parked; nothing recorded`);
  let allowed;
  try { allowed = typeof coordinators === 'function' ? coordinators(run) : coordinators; }
  catch (e) { throw new Error(`run ${id}: its coordinator cannot be read (${firstLine(e.message)}); nothing recorded`); }
  const { task = taskIn(run), actors = [] } = Array.isArray(allowed) ? { actors: allowed } : allowed ?? {};
  if (!actors.includes(by)) {
    throw new Error(`${by} may not park run ${id}: only ${task ? `the coordinator of ${task}` : "the project's default coordinator"} (${actors.join(', ') || 'nobody named'}) may; nothing recorded`);
  }
  const line = { run: id, by, reason: why, at: now() };
  fs.appendFileSync(statePath(project, FILE), `${JSON.stringify(line)}\n`);
  return line;
}

// The newest park per run, { parks: Map<run, { by, reason, at }>, unavailable: [reason] }. A missing file gives no parks
// and no reason; a line that is not a park is skipped and named. The caller keeps only the parks of paused runs.
export function readParks(project) {
  const parks = new Map(), unavailable = [];
  let text;
  try { text = fs.readFileSync(statePath(project, FILE), 'utf8'); }
  catch (e) { return { parks, unavailable: e.code === 'ENOENT' ? [] : [`${FILE}: ${firstLine(e.message)}`] }; }
  text.split('\n').forEach((raw, i) => {
    if (!raw.trim()) return;
    let p;
    try { p = JSON.parse(raw); } catch { p = null; }
    const ok = p && typeof p === 'object' && ['run', 'by', 'reason', 'at'].every((k) => typeof p[k] === 'string' && p[k]);
    if (!ok) { unavailable.push(`${FILE} line ${i + 1} is not a park; skipped`); return; }
    parks.set(p.run, { by: p.by, reason: p.reason, at: p.at });
  });
  return { parks, unavailable };
}

export const parkSuffix = (park) => `parked by ${park.by}: ${park.reason}`;
