import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { archonJson } from './archon.mjs';
import { resolveTaskLaunch } from './run-start.mjs';
import { launchLine } from './verdict-recording.mjs';
import { currentWorkflow } from './names.mjs';
import { acquireDeliveryLock, deferredLaunch, knownAttemptRun, pendingAttempt, printedRun, lockProcess, lockRecord, taskLaunchInventory } from './task-launch.mjs';

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const startFile = (dir, id) => path.join(dir, 'start-' + id.replace(/[^\w.-]/g, '_') + '.lock');

// Only publication of a task lock and the exclusive scan share delivery.lock.
// A registration never waits for a delivery, refresh or quota owner.
function acquire(file, id, actor, record, options, ordinary = false) {
  const end = performance.now() + 300000;
  for (;;) {
    const result = acquireDeliveryLock(file, id, actor, record.body, { current: record.current, readProcess: lockProcess, probeBudget: () => end - performance.now(), ...options });
    if (result.busy !== 'register' && result.busy !== 'admission' && !(ordinary && result.busy === 'activation')) return result;
    if (performance.now() >= end) return result;
    pause(result.busy === 'activation' ? 100 : 10);
  }
}

function requireLock(result) {
  if (result.blocked) throw Object.assign(deferredLaunch(result.blocked.reason), { busy: result.busy });
}

export function reserveStart(project, dir, id, actor, record) {
  const gate = path.join(dir, 'delivery.lock');
  const file = startFile(dir, id);
  const registration = lockRecord(gate, id, actor, lockProcess, 'register');
  if (registration.blocked) throw deferredLaunch(registration.blocked.reason);
  requireLock(acquire(gate, id, actor, registration, {}, true));
  try {
    requireLock(acquire(file, id, actor, record));
    const release = () => record.release(file);
    release.reserveRefresh = () => {
      const refresh = lockRecord(gate, id, actor);
      if (refresh.blocked) throw deferredLaunch(refresh.blocked.reason);
      requireLock(acquireExclusive(project, gate, id, actor, refresh, { ownStart: record.body }));
      return () => refresh.release(gate);
    };
    return release;
  } finally { registration.release(gate); }
}

// Hold the gate while probing the exact owner of every reservation. A dead
// launcher may already have handed off, so scan attempts after the locks.
export function acquireExclusive(project, lock, id, actor, record, options = {}) {
  const ownership = { current: record.current, readProcess: options.readProcess ?? lockProcess, probeBudget: options.probeBudget ?? options.remainingMs };
  const result = acquireDeliveryLock(lock, id, actor, record.body, { ...ownership, beforeTakeover: options.beforeTakeover });
  if (result.busy === 'register' && result.holder !== id) result.busy = 'launch';
  if (result.blocked) return result;
  const dir = path.dirname(lock);
  let keep = false;
  try {
    for (;;) {
      const starts = fs.readdirSync(dir).filter(name => /^start-.*\.lock$/.test(name));
      let waiting;
      for (const name of starts) {
        const file = path.join(dir, name);
        if (options.ownStart && file === startFile(dir, id) && fs.readFileSync(file, 'utf8') === options.ownStart) continue;
        const probe = acquireDeliveryLock(file, id, actor, record.body, ownership);
        if (!probe.blocked) record.release(file);
        else if (probe.busy === 'launch') waiting ??= probe;
        else return probe;
      }
      if (!waiting) break;
      if (!options.waitForLaunch?.(waiting.blocked.reason)) return waiting;
    }
    const read = (dir, args) => {
      if (!options.remainingMs) return archonJson(dir, args);
      const remaining = options.remainingMs();
      if (remaining <= 0) throw deferredLaunch('activation wait expired');
      return (options.read ?? archonJson)(dir, args, Math.min(120000, remaining));
    };
    for (const name of fs.readdirSync(dir)) {
      const task = /^launch-(.+)\.json$/.exec(name)?.[1];
      if (!task || task === id) continue; // Delivery and quota recover their own attempt with their own proof.
      for (;;) {
        const state = resolveTaskLaunch(project, task, actor, () => taskLaunchInventory(project, task, read));
        if (!state.pending) break;
        const owner = state.liveOwner;
        if (!owner || !options.waitForLaunch?.(`process ${owner.pid} on ${owner.host} for task ${task}`))
          throw deferredLaunch(state.pending);
      }
    }
    keep = true;
    return result;
  } catch (error) {
    return { blocked: { task: id, outcome: 'blocked', reason: error.message, nextAction: 'Inspect the outstanding launch and retry.' } };
  } finally { if (!keep) record.release(lock); }
}

// Take the pending snapshot BEFORE reading inventory. Only build admission
// holds this mutex, never preparation, supervisor handoff or confirmation.
export function admitBuild(project, id, actor, check, log) {
  const dir = path.join(commonDir(project), 'hb');
  const gate = path.join(dir, 'admission.lock');
  const record = lockRecord(gate, id, actor, lockProcess, 'admission');
  if (record.blocked) throw deferredLaunch(record.blocked.reason);
  requireLock(acquire(gate, id, actor, record));
  const place = path.join(dir, 'build-' + id.replace(/[^\w.-]/g, '_') + '.lock');
  try {
    const pending = new Map();
    // Confirmation can remove both files during the inventory read. Keep the unique log and read its ID at count time.
    const remember = (task, { project, log }) => pending.set(task, {
      project,
      get attempt() { return pendingAttempt(dir, task, log); },
      get run() {
        if (!log) return knownAttemptRun(dir, task);
        // The supervisor also records runs discovered from inventory without printed output.
        return printedRun(log) ?? launchLine(project, line => line.log === log)?.run;
      },
    });
    for (const name of fs.readdirSync(dir)) {
      if (!/^build-.*\.lock$/.test(name)) continue;
      const file = path.join(dir, name);
      const probe = acquireDeliveryLock(file, id, actor, record.body, { current: record.current, readProcess: lockProcess });
      if (!probe.blocked) record.release(file);
      else if (probe.busy === 'launch') remember(name.slice(6, -5), probe);
      else requireLock(probe);
    }
    for (const name of fs.readdirSync(dir)) {
      if (!/^launch-.*\.json$/.test(name)) continue;
      let attempt;
      try { attempt = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      const task = attempt.task;
      if (task === id || pending.has(task) || currentWorkflow(attempt.workflow) !== 'hornbook-task') continue;
      // A dead launcher can leave a live supervisor. Serialize settlement with a retry of that task.
      const file = startFile(dir, task);
      const probe = acquireDeliveryLock(file, id, actor, record.body, { current: record.current, readProcess: lockProcess });
      if (probe.busy === 'launch') { remember(task, attempt); continue; }
      requireLock(probe);
      try {
        const state = resolveTaskLaunch(project, task, actor, () => taskLaunchInventory(project, task, archonJson));
        if (state.pending) remember(task, attempt);
      } finally { record.release(file); }
    }
    check(pending);
    const slot = lockRecord(place, id, actor, lockProcess, 'launch', path.resolve(project), log);
    if (slot.blocked) throw deferredLaunch(slot.blocked.reason);
    requireLock(acquire(place, id, actor, slot));
    return () => slot.release(place);
  } finally { record.release(gate); }
}
