// Which process of the engine registers providers (DH-3100). Archon's lock folder names no owner, so one it left when it was
// killed looks like one in use. Each start of Archon for a registration has a record of its own in hb's store, which
// src/registration-start.mjs writes, because hb itself is blocked while Archon runs.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { identityGone, processIdentity } from '../components/backlog/lib/heavy-checks.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { sha256, storeDir, writeJson } from './util.mjs';

const folder = () => path.join(storeDir(), 'registrations');
const prefix = (home) => `${sha256(fs.realpathSync(home)).slice(0, 16)}-`;
export const newRecord = (home) => path.join(folder(), `${prefix(home)}${randomUUID()}.json`);
export const dropRecord = (file) => fs.rmSync(file, { force: true });

// A process id counts only among the processes this one sees: a container or a sandbox can share the computer's name.
function processes() {
  if (process.platform !== 'linux') return process.platform;
  try { return fs.readlinkSync('/proc/self/ns/pid'); } catch { return null; }
}
export const recordEngine = (file, pid) => writeJson(file, { host: os.hostname(), processes: processes(), engine: processIdentity(pid) });

// The `through` option of run(): starts Archon by way of the script that puts its process on record.
export const recorded = (file) => (command, args, env) => ({
  command: process.execPath, args: [path.join(builderRoot, 'src/registration-start.mjs'), file, command, ...args], env, ...startEnv(env),
});

// Whether the process on record is confirmed gone; null where nothing here can tell. Windows gives no start time here, so
// there only an id that no process has is proof: 0 is no real start, and a running process, whose start cannot be read
// either, is never taken for gone.
function ended(file) {
  try {
    const { host, processes: seen, engine } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const start = engine?.start ?? (process.platform === 'win32' ? 0 : null);
    if (host !== os.hostname() || !seen || seen !== processes() || !engine || start === null) return null;
    return identityGone({ ...engine, start });
  } catch { return null; }
}
function records(home) {
  let names;
  try { names = fs.readdirSync(folder()); } catch { return []; }
  const own = prefix(home);
  return names.filter((name) => name.startsWith(own)).sort().map((name) => path.join(folder(), name));
}

// Called while the lock folder is absent: what ended commands left on record says nothing about the next lock. A record of
// another computer or container can never be proven ended and would make every later leftover be waited for, so without a
// lock its age decides (DH-3101), and of such a one alone: a process still at work here keeps its record (DH-3105). An hour
// is far more than a registration takes: hb itself waits 15 minutes for one.
const LONGEST_MS = 60 * 60 * 1000;
const outlived = (file) => { try { return Date.now() - fs.statSync(file).mtimeMs > LONGEST_MS; } catch { return false; } };
export const dropEnded = (home) => { for (const file of records(home)) if (ended(file) ?? outlived(file)) dropRecord(file); };

// Removes the lock folder an ended registration left, and says whether it did. Every record of this home must be of an
// ended process, since one that Archon refused stands beside the one at work. Of two commands that find the same
// leftover only one can remove the last record, so the other never takes away the lock of the registration that follows.
// shortcut: an `archon provider add` a person starts by hand has no record, nor has a registration of an hb from before
// DH-3100, so beside a leftover record its lock counts as the leftover; record it too if Archon ever names the owner of
// its lock.
export function clearLeftover(home, lock) {
  const all = records(home);
  try {
    if (!all.length || !all.every(ended) || fs.readdirSync(lock).length) return false;
    for (const file of all) fs.unlinkSync(file);
    fs.rmdirSync(lock);
    return true;
  } catch { return false; } // left as it is, and waited for as without a record
}
