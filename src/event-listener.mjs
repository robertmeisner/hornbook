import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { listenerFeed } from './project-events.mjs';
import { actionable, NOTICE } from './event-wake.mjs';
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
  if (verb === 'status') return status(load(feed.file));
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
