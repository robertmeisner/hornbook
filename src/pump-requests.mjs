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
const FIELDS = ['stage', 'version', 'claim', 'branch', 'decided'];
const moved = (was, is) => FIELDS.some((k) => was[k] !== is[k])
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

// Read the file once so that the ledger reads, the first selected task and the rows use the same requests.
// A panel read is pinned to the page's ledger and its reader supplies --json. A CLI read joins the command's batch.
export function pumpQueue(project, ref) {
  let status;
  try { if (project) status = JSON.parse(fs.readFileSync(statusFile(project), 'utf8')); } catch { /* no list */ }
  const entries = entriesOf(status?.requests);
  const stopped = entries.length && (status.phase === 'ended' || gone(status.pid));
  const options = ref ? ['--ref', ref, '--no-fetch'] : ['--no-fetch', '--json'];
  const tasks = new Map();
  if (stopped) for (const e of entries) for (const id of e.tasks) {
    if (!/^[a-z][a-z0-9]*-\d+(\.\d+)*$/i.test(id)) continue;
    if (!tasks.has(id)) tasks.set(id, [['status', id, ...options]]);
    if (e.once && e.facts?.[id]) tasks.get(id)[1] = ['history', id, ...options];
  }
  return { status, stopped, entries, tasks, reads: [...tasks.values()].flat() };
}

// No inference from a missing task, an older script or an unreadable history. A stopped pump has no fresh run list.
function present(queue, read) {
  const now = new Map();
  for (const [id, [status, history]] of queue.tasks) {
    try {
      const row = read(status);
      if (!row?.stage) continue;
      if (['DONE', 'CLOSED'].includes(row.stage)) { now.set(id, { ended: true }); continue; }
      if (!history) { now.set(id, {}); continue; }
      const log = read(history);
      if (row.ledger !== log?.ledger || !Array.isArray(log.history) || !row.version || !('taskBranch' in (row.inputs ?? {}))) continue;
      const decision = log.history.findLast((r) => DECISIONS.has(r.type));
      if ((row.claim !== null && !row.claim?.receipt) || (decision && !decision.receipt)) continue;
      now.set(id, { ...taskFacts(row, log.history), run: null });
    } catch { /* the request stays visible */ }
  }
  return now;
}

function remaining(entry, now) {
  if (!now) return entry;
  let unknown = false;
  const tasks = entry.tasks.filter((id) => {
    const current = now.get(id), saved = entry.once && entry.facts?.[id];
    if (current?.ended) return false;
    if (!current || (saved && !FIELDS.every((k) => Object.hasOwn(saved, k)))) { unknown = true; return true; }
    return !saved || !moved(saved, current);
  });
  return { ...entry, tasks, part: entry.part || tasks.length < entry.tasks.length, unknown };
}

// The running pump and its own readers keep the saved rows. With a ledger reader, leave out settled tasks of a
// stopped pump before removing duplicate decisions and counting the oldest wait. Never rewrite its status file.
export function pumpRequests(project, shown = [], read, queue = pumpQueue(project)) {
  const { status, stopped, entries } = queue;
  const now = stopped && read ? present(queue, read) : null;
  const seen = (e) => String([status.requests.at, e.at].filter(Boolean).sort().at(-1)).slice(0, 16).replace('T', ' ');
  return entries.map((e) => remaining(e, now))
    .filter((e) => e.tasks.length && !(e.kind && e.tasks.every((t) => shown.some((s) => s.task === t && s.kind === e.kind))))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((e) => ({ id: e.tasks[0], tasks: e.tasks, key: e.key, outcome: 'Pump request',
      result: `${e.unknown ? 'present state unknown: ' : ''}${stopped ? `the pump has stopped, last seen ${seen(e)} UTC: ` : ''}${e.part ? `still open for ${e.tasks.join(', ')}: ` : ''}${e.text}`.replace(/\s+/g, ' '),
      waitsOn: status.actor ?? null, person: false, since: e.at, ...(e.unknown && { stateUnknown: true }) }));
}

// The ledger's own report is cached until the ledger moves, but the pump can ask a new question at any time.
export const agentItems = (project, read, queue = pumpQueue(project.dir, project.ledger)) => [...(project.agentQueue ?? []),
  ...pumpRequests(project.dir, shownInReport([...(project.needsYou ?? []), ...(project.agentQueue ?? []), ...(project.waiting ?? [])]), read, queue)];
