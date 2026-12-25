// DH-2980: the pump's open requests to the coordinator. A NEEDS COORDINATOR line about a task stands in this list until it
// is dealt with; the pump keeps the list in its status file, and hb brief, hb report and the panel show it from there.
// A request is raised every cycle while it is open, or said `once`. The first closes with the full cycle that no longer
// raises it. The second closes task by task: when the task's stage, version, claim or branch changed, a decision about it
// was recorded or a newer run of it started, since the request was raised. An entry goes with its last task.
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../components/backlog/lib/ledger.mjs';
import { workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { gone } from './archon.mjs';
import { statePath } from './names.mjs';

// The tasks of a line that concerns none, such as a full disk: it is printed and never listed.
export const NO_TASK = Object.freeze([]);

// The receipts that record a decision about a task. Every other one closes nothing: a heartbeat, a goal-fit line, a handover.
const DECISIONS = new Set(['po-decision', 'owner-decision', 'adjudication', 'interpretation', 'answer', 'dependency-override', 'scope-change',
  'fast-lane', 'fast-lane-diff', 'path-change', 'start-hold', 'groom-hold', 'land-yes', 'checkpoint', 'resume', 'direct', 'close', 'reopen']);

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
  const raised = new Set();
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
  const add = ({ key, tasks, text, once = false, kind }) => {
    const about = [...new Set(tasks.filter(Boolean))];
    if (!about.length) return;
    raised.add(key);
    open.set(key, { key, tasks: about, text, at: open.get(key)?.at ?? new Date().toISOString(), ...(kind && { kind }), ...(once && { once, facts: factsOf(about) }) });
    publish();
  };
  return {
    // This cycle's run list; the pump adds the runs it starts to the same array.
    see(list) { runs = list; },
    has: (prefix) => [...open.keys()].some((k) => k.startsWith(prefix)),
    raise(request) { if (!halted()) add(request); },
    // The line a pump says as it ends.
    finish: add,
    // Closes a request the pump itself sees dealt with: by its key, or every key under a prefix that ends with a colon.
    settle(name, except) {
      const done = [...open.keys()].filter((k) => k !== except && (k === name || (name.endsWith(':') && k.startsWith(name))));
      for (const k of done) open.delete(k);
      if (done.length) publish();
    },
    // At the end of a full cycle.
    judge() {
      if (halted()) return;
      const said = [...open.values()].filter((e) => e.once);
      const now = said.length ? factsOf([...new Set(said.flatMap((e) => e.tasks))]) : {};
      for (const e of [...open.values()]) {
        if (!e.once) { if (!raised.has(e.key)) open.delete(e.key); continue; }
        const left = e.tasks.filter((t) => !(e.facts?.[t] && now[t] && moved(e.facts[t], now[t])));
        if (!left.length) open.delete(e.key);
        else open.set(e.key, { ...e, tasks: left, facts: Object.fromEntries(left.map((t) => [t, e.facts?.[t] ?? now[t]])), ...(left.length < e.tasks.length && { part: true }) });
      }
      raised.clear();
      at = new Date().toISOString();
      publish();
    },
  };
}

// The outcome each kind of ledger decision has in hb task report.
const OUTCOMES = { 'owner-question': 'Decision', 'po-approval': 'PO approval', acceptance: 'Acceptance', 'fast-lane': 'Fast lane', split: 'Split' };
export const shownInReport = (items) => items.flatMap((i) => Object.entries(OUTCOMES).filter(([, o]) => o === i.outcome).map(([kind]) => ({ task: i.id, kind })));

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
  let status;
  try { status = JSON.parse(fs.readFileSync(statusFile(project), 'utf8')); } catch { return []; }
  const seen = status?.phase === 'ended' || gone(status?.pid) ? `the pump has stopped, last seen ${String(status.requests?.at).slice(0, 16).replace('T', ' ')} UTC: ` : '';
  return entriesOf(status?.requests)
    .filter((e) => !(e.kind && e.tasks.every((t) => shown.some((s) => s.task === t && s.kind === e.kind))))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((e) => ({ id: e.tasks[0], tasks: e.tasks, key: e.key, outcome: 'Pump request', result: `${seen}${e.part ? `still open for ${e.tasks.join(', ')}: ` : ''}${e.text}`, waitsOn: status.actor ?? null, person: false, since: e.at, pump: true }));
}
