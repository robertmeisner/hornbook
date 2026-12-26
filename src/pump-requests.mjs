// DH-2980: the pump's open requests to the coordinator. A NEEDS COORDINATOR line about a task stands in this list until it
// is dealt with; the pump keeps the list in its status file, and hb brief, hb report and the panel show it from there.
// A request is raised in every cycle while it is open, or said `once`. The first closes with the full cycle that no longer
// raises it. The second closes task by task: when the task's stage, version, claim or branch changed, a decision about it
// was recorded or a newer run of it started, since the request was said. An entry goes with its last task.
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../components/backlog/lib/ledger.mjs';
import { workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { gone } from './archon.mjs';
import { statePath } from './names.mjs';

// The tasks of a line that concerns none, such as a full disk: it is printed and never listed.
export const NO_TASK = Object.freeze([]);

// The receipts that record a decision about a task. Every other one closes nothing: a heartbeat, a goal-fit line, a handover.
const DECISIONS = new Set(['po-decision', 'owner-decision', 'adjudication', 'recheck', 'interpretation', 'answer', 'dependency-override', 'scope-change',
  'fast-lane', 'fast-lane-diff', 'path-change', 'start-hold', 'groom-hold', 'land-yes', 'checkpoint', 'resume', 'direct', 'close', 'reopen']);
// Whether a task's history holds a decision made after this run of it ended. What the run itself recorded is none.
export const decidedAfter = (history, run) => history.some((r) => DECISIONS.has(r.type) && Date.parse(r.at) > run.ended && !r.actor?.id?.includes(run.id));

// What a said-once request compares, from the answers of hb task status and hb task history.
export const taskFacts = (status, history) => ({
  stage: status.stage ?? null, version: status.version ?? null, claim: status.claim?.receipt ?? null, branch: status.inputs?.taskBranch ?? null,
  decided: history.findLast((r) => DECISIONS.has(r.type))?.receipt ?? null,
});
const moved = (was, is) => ['stage', 'version', 'claim', 'branch', 'decided'].some((k) => was[k] !== is[k])
  || (is.run !== null && is.run !== was.run && is.started > was.started);

const entriesOf = (list) => (Array.isArray(list?.open) ? list.open : [])
  .filter((e) => typeof e?.key === 'string' && typeof e.text === 'string' && Array.isArray(e.tasks) && e.tasks.length);

// The list of one pump, started from what the last one left. `io` may have openRequests() -> the saved list,
// requestFacts(ids) -> { id: taskFacts } and requests(list), told each change; without them the list lives in memory and
// a said-once request stays open. Once halted() answers true the pump has stopped, and only finish() adds an entry.
export function openRequests(io = {}, halted = () => false) {
  const saved = io.openRequests?.();
  const open = new Map(entriesOf(saved).map((e) => [e.key, { ...e }]));
  const raised = new Set(); // the keys this cycle raised again
  let at = saved?.at ?? null, runs = [];
  const publish = () => io.requests?.({ at: (at ??= new Date().toISOString()), open: [...open.values()] });
  const factsOf = (tasks) => {
    let rows = {};
    try { rows = io.requestFacts?.(tasks) ?? {}; } catch { /* unread: the request stays as it is */ }
    return Object.fromEntries(tasks.filter((t) => rows[t]).map((t) => {
      const run = runs.filter((r) => r.task === t).reduce((a, b) => (a && a.started >= b.started ? a : b), null);
      return [t, { ...rows[t], run: run?.id ?? null, started: run?.started ?? 0 }];
    }));
  };
  const aboutOf = (tasks) => [...new Set(tasks.filter(Boolean))];
  const add = ({ key, tasks, text, once = false, kind }) => {
    const about = aboutOf(tasks);
    if (!about.length) return;
    open.set(key, { key, tasks: about, text, at: open.get(key)?.at ?? new Date().toISOString(), ...(kind && { kind }), ...(once && { once, facts: factsOf(about) }) });
    publish();
  };
  return {
    // The start of a cycle, with its run list; the pump adds the runs it starts to the same array.
    see(list) { runs = list; raised.clear(); },
    // `again`: this pump said the line before. An entry still open takes the text and tasks of now and keeps its first time.
    raise(request, again = false) {
      if (halted()) return;
      if (again || !request.once) raised.add(request.key);
      const was = again && open.get(request.key);
      if (!was || was.text !== request.text || was.tasks.join() !== aboutOf(request.tasks).join()) add(request);
    },
    // When the open entry of this key was first raised, in milliseconds; NaN without one.
    since: (key) => Date.parse(open.get(key)?.at),
    // The line a pump says as it ends.
    finish: add,
    // Closes what the pump itself sees dealt with: every key that begins with one of the prefixes, but `except`; with
    // `task` only that task leaves.
    settle(prefixes, { task, except = [] } = {}) {
      const done = [...open.values()].filter((e) => prefixes.some((p) => e.key.startsWith(p)) && !except.includes(e.key) && (!task || e.tasks.includes(task)));
      for (const e of done) keep(e, task ? e.tasks.filter((t) => t !== task) : [], e.facts);
      if (done.length) publish();
    },
    // At the end of a full cycle.
    judge() {
      if (halted()) return;
      const said = [...open.values()].filter((e) => e.once);
      const now = said.length ? factsOf([...new Set(said.flatMap((e) => e.tasks))]) : {};
      for (const e of [...open.values()]) {
        const again = raised.has(e.key);
        if (!e.once) { if (!again) open.delete(e.key); continue; }
        const was = (t) => (again ? now[t] : null) ?? e.facts?.[t] ?? now[t];
        const left = e.tasks.filter((t) => !(was(t) && now[t] && moved(was(t), now[t])));
        keep(e, left, Object.fromEntries(left.filter(was).map((t) => [t, was(t)])));
      }
      at = new Date().toISOString();
      publish();
    },
  };
  function keep(e, left, facts) {
    if (!left.length) open.delete(e.key);
    else open.set(e.key, { ...e, tasks: left, ...(facts && { facts }), ...(left.length < e.tasks.length && { part: true }) });
  }
}

// The decisions a request may repeat, by the outcome hb task report and hb report name each with.
const OUTCOMES = { 'owner-question': 'Decision', question: 'Decision', 'po-approval': 'PO approval', acceptance: 'Acceptance', 'fast-lane': 'Fast lane', split: 'Split', stopped: 'Run stopped' };
export const shownInReport = (items) => items.flatMap((i) => Object.keys(OUTCOMES).filter((kind) => OUTCOMES[kind] === i.outcome).map((kind) => ({ task: i.id, kind })));

// The status file observePump writes in the project's primary checkout, found once per folder (pump-status.mjs is not
// imported here: it imports the whole pump, and hb brief and hb ui read only this file).
const files = new Map();
function statusFile(project) {
  if (!files.has(project)) files.set(project, path.join(statePath(workflowConfig(project, git).primary, 'monitor'), 'pump-status.json'));
  return files.get(project);
}

// The open requests as rows for an agent, oldest first, without the ones the place shows as a decision already (`shown`:
// { task, kind }). Those of a pump that stopped begin with the time they were last seen. No status file, or one of an
// older pump without a list, gives none.
export function pumpRequests(project, shown = []) {
  if (!project) return [];
  let status;
  try { status = JSON.parse(fs.readFileSync(statusFile(project), 'utf8')); } catch { return []; }
  const { requests } = status ?? {};
  const stopped = status?.phase === 'ended' || gone(status?.pid);
  // One raised after the last full cycle, as the line a stopping pump says, was seen then.
  const seen = (e) => String([requests.at, e.at].filter(Boolean).sort().at(-1)).slice(0, 16).replace('T', ' ');
  return entriesOf(requests)
    .filter((e) => !(e.kind && e.tasks.every((t) => shown.some((s) => s.task === t && s.kind === e.kind))))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((e) => ({ id: e.tasks[0], tasks: e.tasks, key: e.key, outcome: 'Pump request',
      result: `${stopped ? `the pump has stopped, last seen ${seen(e)} UTC: ` : ''}${e.part ? `still open for ${e.tasks.join(', ')}: ` : ''}${e.text}`.replace(/\s+/g, ' '),
      waitsOn: status.actor ?? null, person: false, since: e.at }));
}

// The panel's With agents items: those of the ledger's report, then the pump's requests as they stand now, because the
// panel keeps its report until the ledger moves. DH-2984: a request to accept a task whose check still waits for its time
// is left out, as `hb report` leaves it out: nobody can act on it yet.
export const agentItems = (project) => [...(project.agentQueue ?? []),
  ...pumpRequests(project.dir, shownInReport([...(project.needsYou ?? []), ...(project.agentQueue ?? []), ...(project.waiting ?? [])]))];
