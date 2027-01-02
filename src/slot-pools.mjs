// Resource limits for hb slot. The ordinary and --short paths do not read this setting.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ADMITTED_ENV, CUSTODY_ENV, POLL_MS, SLOT_DIR, poolAttempt, storeDir } from '../components/backlog/lib/heavy-checks.mjs';
import { assertStoreSeparate, manifestPath } from '../components/backlog/lib/names.mjs';

const valid = (name) => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name) && !Object.hasOwn(Object.prototype, name) && name !== 'prototype';
export function slotsProblem(slots) {
  if (slots === undefined) return null;
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return 'slots must map names to limits';
  for (const [name, limit] of Object.entries(slots)) {
    if (!valid(name)) return 'slots needs a plain name of up to 64 letters, digits, underscores or hyphens, starting with a letter or digit';
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1024) return `slots.${name} must be an integer from 1 to 1024`;
  }
  return null;
}

// Encode the name even on case-insensitive filesystems. Refuse links below the configured store.
function directory(root, parts) {
  fs.mkdirSync(root, { recursive: true });
  for (const part of parts) {
    root = path.join(root, part);
    try { fs.mkdirSync(root); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!fs.lstatSync(root).isDirectory()) throw new Error('unsafe slot directory');
  }
  return root;
}

export async function namedPlaces(name) {
  if (!valid(name)) throw new Error('invalid pool name. See hb guide checks');
  const project = process.cwd(), env = process.env;
  if (env.HB_SLOT_POOL) throw new Error('a named slot command cannot take another pool');
  let slots;
  try { ({ slots } = JSON.parse(fs.readFileSync(manifestPath(project), 'utf8'))); }
  catch { throw new Error('cannot read slots in the project manifest. Run from the project root'); }
  const problem = slotsProblem(slots);
  if (problem) throw new Error(problem);
  if (!slots || !Object.hasOwn(slots, name)) throw new Error(`set slots.${name} in the project manifest first`);
  assertStoreSeparate(project, env.HB_HOME ?? os.homedir());
  const store = storeDir(env);
  const dir = directory(store, ['locks', 'pools-v1', Buffer.from(name).toString('hex')]);
  const inherited = Boolean(env[ADMITTED_ENV] || env[CUSTODY_ENV]);
  if (!inherited) directory(store, SLOT_DIR);
  const attempt = poolAttempt({ project, env, dir, limit: slots[name], inherited });
  let announced = false, uncertain = 0;
  for (;;) {
    const { places, machine, busy, holders } = attempt();
    if (places) return {
      machine, custody: places[0].custody,
      supervise(identity) { return places.map((place) => place.supervise(identity, true)).every(Boolean); },
      releaseSync() { for (const place of places) place.releaseSync(); },
    };
    // A competing process may still be writing its exclusive marker. Never run through a broken one.
    if (busy === 'uncertain') {
      if (++uncertain >= 10) throw new Error('cannot verify a slot holder. Check the slot store');
      await delay(POLL_MS);
      continue;
    }
    uncertain = 0;
    if (!announced) {
      const who = holders.map(({ pid, at }) => `pid ${pid} for ${Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 1000))} s`);
      console.error(`hb slot: waiting for ${busy === 'pool' ? `pool ${name}` : `a machine slot (pool ${name})`}, ${who.length ? `held by ${who.join(', ')}` : 'another command is ahead'}`);
      announced = true;
    }
    await delay(POLL_MS);
  }
}
