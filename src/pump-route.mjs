// DH-2616: the one private workflow route a pump is bound to. hb pump is admitted here before it writes anything; the
// route's opaque key then travels in HB_PUMP_ROUTE to every command the pump starts, whose own route resolution refuses
// any other destination (components/backlog/lib/remotes.mjs). A remote is named by its alias, never by its URL.
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../components/backlog/lib/ledger.mjs';
import { guardWorkflowWrite, hasFixedRoute, resolveWorkflowRoute, ROUTE_CHANGED, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { privatePump } from './brief-moves.mjs';
import { statePath } from './names.mjs';
import { monitorDir, monitorPath } from './pump-status.mjs';

const REFUSED = 'workflowRemote routing refused: ';
const refuse = (why) => new Error(`${REFUSED}${why}`);
// A routing refusal names aliases only. Any other error could quote a remote, so its text stays out.
const causeOf = (e) => (String(e.message).startsWith(REFUSED) ? e.message.slice(REFUSED.length).replace(/\s*\n\s*/g, ' ') : 'the route could not be verified');

// monitor/pump-route.json in the primary checkout: { schema, alias, key, tasks }. A missing record is a first start.
function readRecord(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; }
  try {
    const record = JSON.parse(text);
    if (record.schema === 1 && typeof record.alias === 'string' && /^[a-f0-9]{64}$/.test(record.key) && Array.isArray(record.tasks)) return record;
  } catch { /* refused below */ }
  throw refuse(`the record of the route hb pump last ran on cannot be read (${file}). Nothing was started. Restore it, or remove it once you know that no build from another route is left`);
}

const changed = (record, why, file) => refuse(`hb pump last ran here on the private workflow route ${record.alias}, and ${why}. ${
  record.tasks.length ? `Unfinished tasks: ${record.tasks.join(', ')}` : 'It left no task unfinished'}. Nothing was written or started. Restore the ${record.alias} remote and workflowRemote, then start the same pump again from this checkout; do not start these tasks by hand. After a deliberate move of the ledger, remove ${file} first`);

// Checks the start of a pump and returns its route boundary, or null on origin, where the pump works as before.
// hostDir() is the folder of the active release's hb, asked only on a private route.
export function admitPump(project, opts, actor, hostDir) {
  const config = workflowConfig(project, git);
  const { alias } = config;
  if (alias === 'origin') {
    let file = null;
    try { file = path.join(monitorPath(project), 'pump-route.json'); } catch { /* no proven primary checkout: no record */ }
    const record = file && readRecord(file);
    if (record) throw changed(record, 'the route is origin now', file);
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
  try { route = resolveWorkflowRoute(project, config, git); } catch (e) { throw record ? changed(record, causeOf(e), file) : e; }
  if (record && record.key !== route.key) throw changed(record, record.alias === alias ? `${alias} leads to another repository now` : `the route is ${alias} now`, file);
  if (!hasFixedRoute(statePath(project, 'bin/lib/remotes.mjs')) || !hasFixedRoute(path.join(hostDir(), 'components/backlog/lib/remotes.mjs'))) {
    throw refuse(`the active release cannot bind a pump to the private workflow route ${alias}. Build and activate a release with this hb (hb upgrade --bump patch --as ${actor ?? '<host:name>'}), commit it to ${alias}, then run ${supported.command}. Until then start each build by hand with hb run hornbook-task --task <id>. Nothing was written or started`);
  }
  process.env.HB_PUMP_ROUTE = route.key;
  return pumpRoute(project, { alias, key: route.key, primary: config.primary, file });
}

// The pump's functions that write, launch or fetch. Every other one only reads what is already here.
const BOUND = new Set(['handoff', 'releaseStale', 'check', 'answer', 'resume', 'start', 'probe', 'claim', 'confirm', 'refresh', 'ready', 'propose',
  'optimiseReview', 'lane', 'laneAsync', 'release', 'brief']);
const ON_RUN = new Set(['handoff', 'releaseStale', 'check', 'answer', 'resume', 'confirm']);
const failureOf = (out) => out?.error ?? out?.recorded?.refused ?? (out?.status === null ? out.problems?.[0] : out?.state === 'held' ? out.reason : null);

function pumpRoute(project, { alias, key, primary, file }) {
  const tasks = new Set();
  let runs = [], stop = null;
  const save = () => {
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ schema: 1, alias, key, tasks: [...tasks] }, null, 2)}\n`);
    fs.renameSync(temp, file);
  };
  const add = (ids) => {
    const fresh = ids.filter((id) => id && !tasks.has(id));
    for (const id of fresh) tasks.add(id);
    if (fresh.length) save();
    return fresh;
  };
  const drop = (ids) => { if (ids.map((id) => tasks.delete(id)).some(Boolean)) save(); };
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
      if (record && record.key !== key) throw changed(record, `the route is ${alias} now`, file);
      for (const id of record?.tasks ?? []) tasks.add(id);
      monitorDir(project); // creates the folder; later saves need no git, which may be what fails
      save();
    },
    // After a whole cycle only the claimed builds that still wait for their start are unfinished.
    settle(waiting) {
      const left = new Set(waiting);
      drop([...tasks].filter((id) => !left.has(id)));
      add([...left]);
    },
    // Checks the route before each write, launch and fetch, and again when one fails. After a stop nothing more is called.
    guard(io) {
      const guarded = Object.create(io);
      for (const name in io) {
        if (typeof io[name] !== 'function' || name === 'recordOutcome') continue; // a claimed build's local journal row
        guarded[name] = BOUND.has(name) ? bound(io, name) : (...args) => { if (stop) throw stop; return io[name](...args); };
      }
      guarded.runs = (...args) => { if (stop) throw stop; return (runs = io.runs(...args)); };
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
      if (!stop || / started: run \S+$/.test(line)) say(line);
    },
    endedReason: () => `the private route ${alias} changed or could not be verified; unfinished: ${[...tasks].join(', ') || 'none'}`,
    stopLine() {
      const running = [...new Set(runs.filter((r) => r.live && r.task && !tasks.has(r.task)).map((r) => r.task))];
      return `NEEDS COORDINATOR: ${tasks.size ? [...tasks].join(', ') : 'no task was left unstarted'}: the pump stopped and starts nothing more on the private workflow route ${alias}: ${stop.cause}. ${
        running.length ? `Runs of ${running.join(', ')} go on, and their results are recorded once the route is back. ` : ''}Restore the ${alias} remote and workflowRemote, then start the same pump again from this checkout; it starts each waiting build once. Do not start them by hand`;
    },
  };
}
