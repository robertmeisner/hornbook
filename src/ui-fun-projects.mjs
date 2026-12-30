// What Live tells of a project beyond its runs and tasks (DH-2959), from the functions the other views draw with
// (src/ui-work-facts.mjs): the usual time of a workflow, the open failed attempts, where work piles up and how fast it
// goes, the pump, the runs on its other systems and which waiting work has pictures. Live looks every second, so each file is
// opened again only once it has changed, and what depends on the time alone is worked out from what is at hand.
import path from 'node:path';
import { flowFacts } from './flow-pace.mjs';
import { statePath } from './names.mjs';
import { checkoutOf } from './report.mjs';
import { runRecordReader } from './runs.mjs';
import { KEPT_MS, byStamp } from './ui-fun-watch.mjs';
import { mediaKinds } from './ui-media.mjs';
import { elsewhere, endedAttempts, keptPile, otherRuns, settle, sourceFigure } from './ui-work-facts.mjs';
import { flowSentences } from './ui-flow-words.mjs';
import { taskOfRun } from './ui-run-reason.mjs';
import { SYSTEMS } from './ui-run-sources.mjs';
import { readJournal, usualFigures } from './ui-workflows.mjs';

const MINUTE = 60000;
// A page looks at the results of this many runs of a task.
const RUNS = 16;
// DH-3071: only the newest revision of such a project is here.
const NO_PACE = 'Its pace and where work piles up are not known here: that needs the whole history of the backlog.';
const NO_RUNS = { verdicts: [], launches: new Map() };

// The runs of each task that ended, newest first.
export function runsByTask(journal) {
  const runs = new Map();
  for (const v of journal.verdicts) {
    const task = taskOfRun(journal.launches.get(v.run), v);
    if (task) runs.set(task, [...(runs.get(task) ?? []), v.run]);
  }
  return runs;
}

// The facts of one project; `now` answers the time in milliseconds.
export function projectFacts(state, project, now) {
  const { dir } = project, stamped = byStamp(), manifests = byStamp(), records = runRecordReader(dir), usual = new Map();
  let root = null, flow = null;
  const journal = () => stamped(statePath(dir, 'runs.jsonl'), () => { const read = readJournal(dir); return { ...read, tasks: runsByTask(read) }; }) ?? NO_RUNS;

  // The usual time of a workflow changes with a run of it that passed, so only that opens the records again.
  function usualMs(name) {
    const read = journal(), newest = read.verdicts.find((v) => v.verdict === 'passed' && (v.workflow ?? read.launches.get(v.run)?.workflow) === name)?.run ?? null;
    if (usual.get(name)?.newest !== newest) usual.set(name, { newest, ms: newest && usualFigures(read, runRecordReader(dir), [name], { limits: state.limits }).get(name).durationMs });
    return usual.get(name).ms;
  }

  return {
    // The whole minutes a run at work is past the usual time of its workflow, or null.
    over(run) {
      const ms = run.stopped ? null : usualMs(run.workflow), past = Math.floor((now() - Date.parse(run.begun) - ms) / MINUTE);
      return ms && past >= 1 ? past : null;
    },
    // The kinds of results the ended runs of a task left, as `['image']`.
    media(task) {
      const read = journal(), kinds = new Set();
      for (const run of read.tasks?.get(task)?.slice(0, RUNS) ?? []) {
        root ??= checkoutOf(dir);
        for (const kind of manifests(path.join(root, 'hb-deliverables', task, run, 'manifest.json'), () => mediaKinds(project, read).run(run)) ?? []) kinds.add(kind);
      }
      return [...kinds];
    },
    // The attempts of the last 24 hours that ended without success. The time alone can take one off the list.
    attempts(runs) {
      const read = journal();
      return endedAttempts(project, { journal: read, listed: runs.map((r) => ({ run: r.id, task: r.task, workflow: read.launches.get(r.id)?.workflow ?? r.workflow, verdict: r.stopped ? 'paused' : 'running', started: Date.parse(r.begun) })) }, now(), records);
    },
    open: (attempts, tasks, away) => settle(attempts, tasks, away).filter((a) => !a.later).length,
    // Where work piles up, null while the history of the project is still being read.
    pile(tasks) { const rows = tasks && !project.remote && state.history(project); return rows ? keptPile(rows, tasks, now()) : null; },
    // The sentences on the pace; none while the history is not read. The days they count move with the time, so a minute is new.
    flow(tasks) {
      if (project.remote) return [NO_PACE];
      const rows = tasks && state.history(project);
      if (!rows) return [];
      if (flow?.rows !== rows || flow.tasks !== tasks || Math.abs(now() - flow.at) >= MINUTE) flow = { rows, tasks, at: now(), said: flowSentences(flowFacts(rows, tasks, new Date(now()).toISOString())) };
      return flow.said;
    },
    pump: () => state.pumps.get(project)?.latest() ?? null,
  };
}

// The reports of the other systems: undefined without a list of them, null when the list cannot be used. They are read as
// often as the lists of runs, and in between their age goes on.
export function reportsReader(state, now) {
  let kept = null;
  return () => {
    if (!state.sources) return undefined;
    if (!kept || Math.abs(now() - kept.at) >= KEPT_MS) kept = { at: now(), sources: state.sources() };
    return kept.sources?.map((s) => (s.problem ? s : { ...s, ageMs: s.ageMs + now() - kept.at })) ?? null;
  };
}
export const othersOf = (project, sources) => otherRuns(project, sources ?? []);
// The connected projects that are not listed in this panel.
export const unlisted = (projects, sources) => elsewhere(projects, sources ?? []).map((s) => ({ project: s.project, where: `${SYSTEMS[s.system]} · ${s.machine}`, ...sourceFigure(s) }));
