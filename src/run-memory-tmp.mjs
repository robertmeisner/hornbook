// DH-1731: a workflow run's temp folder in memory. The process that starts a fresh run's Archon process and waits for it
// (the foreground hb or the detached supervisor) gives that process TMPDIR, TMP and TEMP in a private folder under
// /dev/shm/hb-run-<uid> when that tmpfs is usable, and removes the folder once the Archon process has exited. The detached
// supervisor leaves it while the run goes on without them and has its owner record name the run's own process (DH-3140);
// the sweep of a later launch then removes it once that process has ended.
import fs from 'node:fs';
import path from 'node:path';
import { readFree } from './disk-capacity.mjs';
import { readProjectManifest } from './manifest.mjs';
import { markTempOwner, tempOwnerLive } from './util.mjs';

const GB = 1e9;
const NEED = 2 * GB;
const DAY_MS = 24 * 60 * 60 * 1000;
const TMPFS_MAGIC = 0x01021994;
const gb = (bytes) => `${(bytes / GB).toFixed(1)} GB`;

// The mount options of the mount holding `dir`, from the longest matching mount point in /proc/self/mountinfo.
function mountOptions(dir) {
  let best = null;
  for (const line of fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n')) {
    const f = line.split(' ');
    if (f.length < 6) continue;
    const at = f[4].replace(/\\040/g, ' ');
    const under = dir === at || dir.startsWith(at.endsWith('/') ? at : `${at}/`);
    if (under && (!best || at.length > best.at.length)) best = { at, options: f[5].split(',') };
  }
  return best?.options ?? [];
}

// What the decision reads, from this machine and the project's hornbook.json. HB_TEST_MEMORY_TMP_ROOT names a folder
// tests use in place of /dev/shm, read as a writable tmpfs; HB_TEST_DISK_FREE_BYTES replaces its free space (readFree).
export function memoryTmpFacts(project, env = process.env, platform = process.platform) {
  const seam = env.HB_TEST_MEMORY_TMP_ROOT;
  const root = seam || '/dev/shm';
  let setting;
  try { setting = readProjectManifest(project)?.run?.memoryTmp; } catch { /* no readable manifest: the default */ }
  const facts = { platform, root, uid: process.getuid?.() ?? null, setting };
  if (platform !== 'linux') return facts;
  try {
    facts.tmpfs = seam ? true : fs.statfsSync(root).type === TMPFS_MAGIC;
    fs.accessSync(root, fs.constants.W_OK);
    facts.writable = true;
  } catch (e) {
    facts.error = e.message;
    return facts;
  }
  try { facts.noexec = seam ? false : mountOptions(fs.realpathSync(root)).includes('noexec'); } catch { facts.noexec = false; }
  Object.assign(facts, readFree(root, env));
  try {
    const s = fs.lstatSync(path.join(root, `hb-run-${facts.uid}`));
    facts.folder = { symlink: s.isSymbolicLink(), directory: s.isDirectory(), uid: s.uid, mode: s.mode & 0o777 };
  } catch (e) {
    if (e.code !== 'ENOENT') facts.folderError = e.message;
    facts.folder = null;
  }
  return facts;
}

// Whether a launch gets an in-memory temp folder: { available: true, root, dir, free } or { available: false, reason }.
export function memoryTmpDecision(f) {
  const no = (reason) => ({ available: false, reason, root: f.root, ...(Number.isFinite(f.free) && { free: f.free }) });
  if (f.setting === false) return no('run.memoryTmp is false in hornbook.json');
  if (f.platform !== 'linux') return no(`the platform is ${f.platform}, not Linux`);
  if (f.error) return no(`${f.root} cannot be used (${f.error})`);
  if (!f.tmpfs) return no(`${f.root} is not a tmpfs`);
  if (!f.writable) return no(`${f.root} is not writable`);
  if (f.noexec) return no(`${f.root} is mounted noexec, so tools that run programs from their temp folder would fail`);
  if (!Number.isFinite(f.free)) return no(`the free space of ${f.root} cannot be read`);
  if (f.free < NEED) return no(`${f.root} has ${gb(f.free)} free, below the ${gb(NEED)} a run needs`);
  const dir = path.join(f.root, `hb-run-${f.uid}`);
  if (f.folderError) return no(`${dir} cannot be read (${f.folderError})`);
  if (f.folder) {
    if (f.folder.symlink) return no(`${dir} is a symlink`);
    if (!f.folder.directory) return no(`${dir} is not a folder`);
    if (f.folder.uid !== f.uid) return no(`${dir} is owned by uid ${f.folder.uid}, not ${f.uid}`);
    if (f.folder.mode !== 0o700) return no(`${dir} has mode ${f.folder.mode.toString(8).padStart(4, '0')}, not 0700`);
  }
  return { available: true, root: f.root, dir, free: f.free };
}

// hb doctor's line.
export function memoryTmpLine(d) {
  return d.available
    ? `memory tmp: runs here get a private temp folder in memory under ${d.dir} (${gb(d.free)} free)`
    : `memory tmp: runs here do not get an in-memory temp folder: ${d.reason}`;
}

// Removes the folders under `dir` whose owner record names an ended process, or that have no readable owner record and
// are over a day old; a folder whose owner lives is kept. Never throws.
export function sweepMemoryTmp(dir, now = Date.now()) {
  const removed = [];
  let names;
  try { names = fs.readdirSync(dir); } catch { return removed; }
  for (const name of names) {
    const entry = path.join(dir, name);
    try {
      const owner = tempOwnerLive(entry);
      if (owner === null || (owner === undefined && now - fs.lstatSync(entry).mtimeMs > DAY_MS)) {
        fs.rmSync(entry, { recursive: true, force: true });
        removed.push(entry);
      }
    } catch { /* another sweep or its owner changed it; the next launch sees it again */ }
  }
  return removed;
}

// At a fresh launch: sweeps the leftovers and creates this process's own folder. Returns { dir, env } to merge into the
// Archon process's environment, or null when the decision says no or the folder cannot be made (the environment stays).
export function memoryTmpFor(project, env = process.env, facts = memoryTmpFacts(project, env)) {
  const d = memoryTmpDecision(facts);
  if (!d.available) return null;
  try {
    try { fs.mkdirSync(d.dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    // /dev/shm is shared by every user: the folder is checked again after the make, which another user may have raced.
    const s = fs.lstatSync(d.dir);
    if (!s.isDirectory() || s.uid !== facts.uid || (s.mode & 0o777) !== 0o700) return null;
    sweepMemoryTmp(d.dir);
    const dir = markTempOwner(fs.mkdtempSync(path.join(d.dir, 'run-')));
    return { dir, env: { TMPDIR: dir, TMP: dir, TEMP: dir } };
  } catch { return null; }
}
