import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { recordSignal } from './command-signals.mjs';
import { listenerFeed } from './project-events.mjs';
import { actionable, queueNotice } from './event-wake.mjs';
import { withLock } from './integrate.mjs';

const actions = {
  connected: 'Keep listening and acknowledge notices in this conversation.',
  'active-turn-only': 'Keep this turn open or read events manually on return.',
  disconnected: 'Reopen the conversation, read events and attach the host.',
  unsupported: 'Use hb events read and wait manually.',
  stopped: 'Use hb events listen start --as host:name to register.',
};

function feedFor(project, consumer) {
  if (typeof consumer !== 'string' || !/^[a-z]+:[\w-]+$/.test(consumer) ||
      /^(human|archon):/.test(consumer) || consumer.endsWith('-wake'))
    throw new Error('listen requires --as host:name for an agent, without -wake');
  return listenerFeed(project, consumer);
}

function load(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

function commands(file) {
  return load(file + '.commands') ?? { pending: [], recent: [] };
}

function save(file, record) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(record));
  fs.renameSync(tmp, file);
}

// Only synchronous transitions run under the shared lock. Never wait for a host receipt here.
async function update(file, change) {
  const deadline = performance.now() + 5000;
  for (;;) {
    try { return withLock(file + '.lock', () => change(load(file))); }
    catch (e) {
      if (e.code !== 'lock-held' || performance.now() >= deadline) throw e;
      await sleep(10);
    }
  }
}

export function listenerControl(project, consumer, verb, now = Date.now) {
  const feed = feedFor(project, consumer);
  const status = (record, changed = false) => {
    const state = !record ? 'stopped' : record.expires > now() ? record.state : 'disconnected';
    return { consumer, state, action: actions[state], changed };
  };
  if (verb === 'status') {
    const result = status(load(feed.file));
    const { pending } = commands(feed.file);
    if (pending.length) result.commands = pending;
    return result;
  }
  if (verb !== 'start' && verb !== 'stop') throw new Error('listen needs start, status or stop');
  return update(feed.file, record => {
    if (verb === 'start' && !record) {
      feed.initialize();
      save(feed.file, {});
      return status({}, true);
    }
    if (verb === 'stop' && record) {
      fs.unlinkSync(feed.file);
      return status(null, true);
    }
    return status(record);
  });
}

// A trusted host binds the agent and conversation independently of the local registration.
export async function attachListener({ project, consumer, thread, optIn }, host) {
  if (optIn !== true || !path.isAbsolute(project) || typeof thread !== 'string' || !thread.trim())
    throw new Error('listener needs explicit opt-in, project and current thread');
  const feed = feedFor(project, consumer);
  const owner = randomUUID();
  const now = host.now ?? Date.now;
  function health(command) {
    let current;
    try { current = host.current(); } catch { return 'disconnected'; }
    if (current?.project !== project || current.thread !== thread || current.consumer !== consumer ||
        current.write !== true) return 'disconnected';
    if (command !== undefined && (!(current.commands instanceof Set) || !current.commands.has(command) ||
        typeof host.receiveCommand !== 'function')) return 'unsupported';
    if (typeof host.queue !== 'function' || typeof host.receive !== 'function') return 'unsupported';
    return ['connected', 'active-turn-only', 'unsupported'].includes(current.state) ? current.state : 'disconnected';
  }
  function heartbeat(state) {
    save(feed.file, { owner, state, expires: now() + 30000 });
  }
  await update(feed.file, record => {
    const state = health();
    if (!record || state === 'disconnected') throw new Error('register and authorize the current host first');
    heartbeat(state);
  });

  let checked = 0, pending, preferFeed = false;
  const allowed = state => state === 'connected' || state === 'active-turn-only';
  function signal(command, kind, status) {
    return update(feed.file, record => {
      if (record?.owner !== owner || !allowed(health(command))) return false;
      const state = commands(feed.file);
      const count = state.pending.length;
      if (!recordSignal(state, command, kind, status, now())) return false;
      if (state.pending.length !== count) save(feed.file + '.commands', state);
      return true;
    });
  }

  async function acknowledge(ack) {
    return update(feed.file, record => {
      if (record?.owner !== owner || !pending?.receipt || ack?.receipt !== pending.receipt ||
          ack.project !== project || ack.thread !== thread || !allowed(health(pending.signal?.command))) return false;
      pending.acknowledged = true;
      return drainAcknowledged();
    });
  }

  function drainAcknowledged() {
    if (pending.signal) {
      const state = commands(feed.file);
      const { id, command } = pending.signal;
      if (!allowed(health(command))) return false;
      const result = host.receiveCommand({ ...pending.signal });
      if (result !== true && result !== undefined) return false;
      state.pending = state.pending.filter(s => s.id !== id);
      save(feed.file + '.commands', state);
      pending = null;
      preferFeed = true;
      return true;
    }
    if (!feed.drain(pending.end, events => {
      if (!allowed(health())) return false;
      const result = host.receive(events);
      return result === undefined || result === true;
    })) return false;
    preferFeed = false;
    checked = pending.end;
    pending = null;
    return true;
  }

  async function poll() {
    const attempt = await update(feed.file, record => {
      if (record?.owner !== owner) return 'stopped';
      const state = health();
      heartbeat(state);
      if (!allowed(state)) return state;
      if (pending?.receipt && pending.signal && !allowed(health(pending.signal.command))) pending = null;
      if (pending?.acknowledged && drainAcknowledged()) return 'confirmed';
      if (pending) return 'queued';
      const { found, end } = feed.pending(actionable, checked);
      const next = (!found || !preferFeed) && typeof host.receiveCommand === 'function'
        ? commands(feed.file).pending.find(s => allowed(health(s.command))) : null;
      if (!found && !next) {
        checked = end;
        return 'idle';
      }
      const fresh = health(next?.command);
      if (!allowed(fresh)) {
        heartbeat(fresh);
        return fresh;
      }
      pending = next ? { signal: next } : { end };
      return { result: queueNotice(host, project, thread, 10000, next ? 'command' : 'event') };
    });
    if (typeof attempt === 'string') return attempt;
    const result = await attempt.result;
    if (load(feed.file)?.owner !== owner) return 'stopped';
    if (!result || result === 'timed out' || !allowed(health(pending.signal?.command))) {
      await update(feed.file, record => {
        if (record?.owner === owner) save(feed.file, {});
      });
      return 'failed';
    }
    pending.receipt = result.receipt;
    if (result.ack && await acknowledge(result.ack)) return 'confirmed';
    return 'queued';
  }

  async function run() {
    for (;;) {
      const result = await poll();
      if (!['idle', 'queued', 'confirmed'].includes(result)) return result;
      await (host.sleep ?? sleep)(10000);
    }
  }
  return {
    poll, acknowledge, run,
    output: command => signal(command, 'output'),
    exit: (command, status) => signal(command, 'exit', status),
  };
}
