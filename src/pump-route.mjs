// DH-2616: the one private workflow route a pump is bound to. hb pump is admitted here before it writes anything; the
// route's opaque key then travels in HB_PUMP_ROUTE to every command the pump starts, whose own route resolution refuses
// any other destination (components/backlog/lib/remotes.mjs). A remote is named by its alias, never by its URL.
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../components/backlog/lib/ledger.mjs';
import { guardWorkflowWrite, hasFixedRoute, resolveWorkflowRoute, ROUTE_CHANGED, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { journalLines, settledRunLine } from './verdict-recording.mjs';
import { privatePump } from './brief-moves.mjs';
import { statePath } from './names.mjs';
import { monitorDir, monitorPath, primaryOf } from './pump-status.mjs';
import { readJson } from './util.mjs';

const REFUSED = 'workflowRemote routing refused: ';
const refuse = (why) => new Error(`${REFUSED}${why}`);
// A routing refusal names aliases only. Any other error could quote a remote, so its text stays out.
export const causeOf = (e) => (String(e.message).startsWith(REFUSED) ? e.message.slice(REFUSED.length).replace(/\s*\n\s*/g, ' ') : 'the route could not be verified');

// monitor/pump-route.json in the primary checkout: { schema, alias, key, tasks, held }. A missing record is a first start.
// tasks: claimed builds that wait for their start. held: runs with no recorded result as { run, task, since }, missing in
// an older record; since is the time (ms) after which a result line of the run in the journal is that result (DH-2639).
function readRecord(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; }
  try {
    const record = JSON.parse(text);
    if (record.schema === 1 && typeof record.alias === 'string' && /^[a-f0-9]{64}$/.test(record.key) && Array.isArray(record.tasks)) return { ...record, held: Array.isArray(record.held) ? record.held : [] };
  } catch { /* refused below */ }
  throw refuse(`the record of the route hb pump last ran on cannot be read (${file}). Nothing was started. Restore it, or remove it once you know that no build from another route is left`);
}

// A refused recording writes its verdict line too, and marks the run's own record unfinished until a later check records it.
export const refusedRecording = (row) => {
  try { return Boolean(row.artifacts && readJson(path.join(row.artifacts, 'run-record.json'), null)?.unfinished); } catch { return true; }
};
// The held runs without a recorded result, from the journals of this and the primary checkout. A retired run stays
// settled. Unreadable journals prove nothing recorded.
function stillHeld(project, held) {
  if (!held.length) return held;
  const open = new Map(held.map((h) => [h.run, h]));
  try {
    for (const row of [...new Set([path.resolve(project), primaryOf(project)])].flatMap(journalLines)) {
      const h = open.get(row.run), settled = h && settledRunLine(row);
      if (settled && (settled.verdict === 'retired' || (Date.parse(row.at) >= h.since && !refusedRecording(row)))) open.delete(row.run);
    }
  } catch { return held; }
  return [...open.values()];
}
const heldWords = (held) => `Runs of ${[...new Set(held.map((h) => h.task))].sort().join(', ')} are still open: their results are held back until the route is back`;
// What a pump left: the claimed builds that never started, then the runs whose results are held back.
const leftWords = (label, none, tasks, held) => [...(tasks.length ? [`${label}: ${tasks.join(', ')}`] : held.length ? [] : [none]), ...(held.length ? [heldWords(held)] : [])].join('. ');
const endedWords = (alias) => `the private route ${alias} changed or could not be verified; `;
const endedText = (alias, tasks, held) => `${endedWords(alias)}${leftWords('unfinished', 'unfinished: none', tasks, held)}`;

// The reason a pump's status file gives for its end, without the runs whose results were recorded since.
export function endedReasonNow(project, saved) {
  try {
    const { alias, tasks, held } = readRecord(path.join(monitorPath(project), 'pump-route.json'));
    if (saved.startsWith(endedWords(alias))) return endedText(alias, tasks, stillHeld(project, held));
  } catch { /* no readable record: as it was saved */ }
  return saved;
}

const changed = (project, record, why, file) => refuse(`hb pump last ran here on the private workflow route ${record.alias}, and ${why}. ${
  leftWords('Unfinished tasks', 'It left no task unfinished', record.tasks, stillHeld(project, record.held))}. Nothing was written or started. Restore the ${record.alias} remote and workflowRemote, then start the same pump again from this checkout; do not start these tasks by hand. After a deliberate move of the ledger, remove ${file} first`);

// Checks the start of a pump and returns its route boundary, or null on origin, where the pump works as before.
// hostDir() is the folder of the active release's hb, asked only on a private route.
export function admitPump(project, opts, actor, hostDir) {
  const config = workflowConfig(project, git);
  const { alias } = config;
  if (alias === 'origin') {
    let file = null;
    try { file = path.join(monitorPath(project), 'pump-route.json'); } catch { /* no proven primary checkout: no record */ }
    const record = file && readRecord(file);
    if (record) throw changed(project, record, 'the route is origin now', file);
    resolveWorkflowRoute(project, config, git); // refuses a key inherited from a pump that hands over
    return null;
  }
  guardWorkflowWrite(config);
  const supported = privatePump(alias, actor);
  const form = opts.land ? '--land' : opts.continuous ? '--continuous' : null;
  if (form) {
    throw refuse(`hb pump ${form} is unavailable on the private workflow route ${alias}. Run ${supported.command}, or ${supported.once} for one cycle, and ${
      opts.land ? `land finished tasks by hand: ${supported.landing.join(', then ')}` : 'start it again by hand when its cycle limit ends'}. Nothing was written or started`);
  }
  const file = path.join(monitorPath(project), 'pump-route.json');
  const record = readRecord(file);
  let route;
  try { route = resolveWorkflowRoute(project, config, git); } catch (e) { throw record ? changed(project, record, causeOf(e), file) : e; }
  if (record && record.key !== route.key) throw changed(project, record, record.alias === alias ? `${alias} leads to another repository now` : `the route is ${alias} now`, file);
  if (!hasFixedRoute(statePath(project, 'bin/lib/remotes.mjs')) || !hasFixedRoute(path.join(hostDir(), 'components/backlog/lib/remotes.mjs'))) {
    throw refuse(`the active release cannot bind a pump to the private workflow route ${alias}. Build and activate a release with this hb (hb upgrade --bump patch --as ${actor ?? '<host:name>'}), commit it to ${alias}, then run ${supported.command}. Until then start each build by hand with hb run hornbook-task --task <id>. Nothing was written or started`);
  }
  process.env.HB_PUMP_ROUTE = route.key;
  return pumpRoute(project, { alias, key: route.key, primary: config.primary, file });
}

// The pump's functions that write, launch or fetch. Every other one only reads what is already here.
const BOUND = new Set(['handoff', 'releaseStale', 'check', 'answer', 'resume', 'start', 'probe', 'claim', 'confirm', 'refresh', 'ready', 'propose',
  'optimiseReview', 'lane', 'laneAsync', 'release', 'brief']);
const ON_RUN = new Set(['handoff', 'resume', 'confirm']);
const RECENT_MS = 24 * 60 * 60 * 1000; // an older run that ended is not recorded by the pump either
const failureOf = (out) => out?.error ?? out?.recorded?.refused ?? (out?.status === null ? out.problems?.[0] : out?.state === 'held' ? out.reason : null);

function pumpRoute(project, { alias, key, primary, file }) {
  const tasks = new Set();
  let runs = [], reads = [], held = [], stop = null;
  const resumed = new Map(); // run id -> when this pump resumed it, after which an earlier result no longer counts
  const save = () => {
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ schema: 1, alias, key, tasks: [...tasks], held }, null, 2)}\n`);
    fs.renameSync(temp, file);
  };
  const add = (ids) => {
    const fresh = ids.filter((id) => id && !tasks.has(id));
    for (const id of fresh) tasks.add(id);
    if (fresh.length) save();
    return fresh;
  };
  const drop = (ids) => { if (ids.map((id) => tasks.delete(id)).some(Boolean)) save(); };
  // Keeps the runs still open: going, paused, or ended without a recorded result. The pump adds the runs it starts to the
  // list it read, and may read twice in a cycle, so every list since the last whole cycle counts. Before the first read
  // the runs an earlier pump left stay. A task's latest run of a workflow stands for the ones it adopted.
  const track = () => {
    const before = JSON.stringify(held), known = new Set(held.map((h) => h.run)), latest = new Map();
    const ended = (r) => ['completed', 'failed'].includes(r.status);
    const rows = reads.flatMap(({ at, list }) => list.map((r) => ({ ...r, since: ended(r) ? r.ended : Math.max(at, resumed.get(r.id) ?? 0) })));
    for (const r of rows.toSorted((a, b) => a.started - b.started)) if (r.task) latest.set(`${r.workflow} ${r.task}`, r);
    if (reads.length) held = [...latest.values()].filter((r) => r.status !== 'cancelled' && (!ended(r) || known.has(r.id) || Date.now() - r.ended <= RECENT_MS)).map((r) => ({ run: r.id, task: r.task, since: r.since }));
    held = stillHeld(project, held);
    if (JSON.stringify(held) !== before) save();
  };
  const stopFor = (cause) => (stop ??= Object.assign(new Error(`the pump stopped at its private workflow route: ${cause}`), { cause }));
  const check = () => {
    if (stop) throw stop;
    try {
      const config = workflowConfig(project, git);
      guardWorkflowWrite(config);
      if (config.primary !== primary) throw refuse('the primary checkout is another one now');
      resolveWorkflowRoute(project, config, git);
    } catch (e) { throw stopFor(causeOf(e)); }
  };
  // A command that failed may have met the change first, also when the route is already back.
  const checkFailure = (text) => {
    if (String(text).includes(ROUTE_CHANGED)) stopFor(`the current route ${ROUTE_CHANGED}, as a command it had started found`);
    check();
  };

  function bound(io, name) {
    return (...args) => {
      const task = ON_RUN.has(name) ? runs.find((r) => r.id === args[0])?.task : ['start', 'probe'].includes(name) ? args[1] : ['claim', 'refresh', 'ready'].includes(name) ? args[0] : null;
      const added = add([task]);
      const done = (out) => {
        const failure = failureOf(out);
        if (failure) {
          // An unreadable answer may hide a started run, so it stays what it is.
          try { checkFailure(failure); } catch (e) { if (out.unreadable) return out; throw e; }
        }
        if (name === 'resume') resumed.set(args[0], Date.now());
        if (name === 'propose') add(out?.ids ?? []);
        else if (name === 'start' ? out?.run : name !== 'claim') drop(name === 'start' ? [task] : added);
        return out;
      };
      const failed = (e) => { checkFailure(e.message); throw e; };
      check();
      let out;
      try { out = io[name](...args); } catch (e) { return failed(e); }
      return typeof out?.then === 'function' ? out.then(done, failed) : done(out);
    };
  }

  return {
    stopped: () => stop !== null,
    // Under the pump lock: another pump may have recorded its route since admission.
    begin() {
      const record = readRecord(file);
      if (record && record.key !== key) throw changed(project, record, `the route is ${alias} now`, file);
      for (const id of record?.tasks ?? []) tasks.add(id);
      held = record?.held ?? [];
      monitorDir(project); // creates the folder; later saves need no git, which may be what fails
      save();
    },
    // After a whole cycle the claimed builds that still wait for their start and the open runs are unfinished.
    settle(waiting) {
      const left = new Set(waiting);
      drop([...tasks].filter((id) => !left.has(id)));
      add([...left]);
      track();
      reads = [];
    },
    // Checks the route before each write, launch and fetch, and again when one fails. After a stop nothing more is called.
    guard(io) {
      const guarded = Object.create(io);
      for (const name in io) {
        if (typeof io[name] !== 'function' || name === 'recordOutcome') continue; // a claimed build's local journal row
        guarded[name] = BOUND.has(name) ? bound(io, name) : (...args) => { if (stop) throw stop; return io[name](...args); };
      }
      guarded.runs = (...args) => {
        if (stop) throw stop;
        const at = Date.now();
        runs = io.runs(...args);
        reads.push({ at, list: runs });
        return runs;
      };
      // A start the stop kept back answers as deferred, so its claimed build is kept for the next admitted pump.
      if (io.start) {
        const start = guarded.start;
        guarded.start = async (...args) => {
          try { return await start(...args); } catch (e) {
            if (!stop) throw e;
            return { error: stop.message, deferred: true };
          }
        };
      }
      return guarded;
    },
    // After a stop only the starts that still answer are said: every other line would ask for the wrong next step.
    lines: (say) => (line) => {
      if (!stop && /^(?:NEEDS COORDINATOR:|cycle \d+ stopped)/.test(line)) { try { check(); } catch { /* said once, at the end */ } }
      if (!stop || / started: run \S+(?: with effort: .*)?$/.test(line)) say(line);
    },
    endedReason: () => { track(); return endedText(alias, [...tasks], held); },
    // The pump's last request to the coordinator, with the tasks left unstarted.
    stopLine() {
      track();
      return { tasks: [...tasks], text: `${tasks.size ? [...tasks].join(', ') : 'no task was left unstarted'}: the pump stopped and starts nothing more on the private workflow route ${alias}: ${stop.cause}. ${
        held.length ? `${heldWords(held)}. ` : ''}Restore the ${alias} remote and workflowRemote, then start the same pump again from this checkout; it starts each waiting build once. Do not start them by hand` };
    },
  };
}
