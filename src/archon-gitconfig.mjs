// The Git settings an Archon run reads. Archon registers each new worktree as a safe.directory in the global Git config,
// which is the person's own file, and on Windows those rewrites can make unrelated Git commands fail. So a run gets a
// harness file that includes the person's files (XDG first, then ~/.gitconfig): identity, credentials and settings still
// apply, and Archon's new entries go to the harness. hb never writes the person's files; it only reads them.
// Each personal configuration has a harness file of its own, so runs with different settings never change each other's.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, sha256 } from './util.mjs';

const WIN = process.platform === 'win32';
const LOCK_MS = 10000;
const PAUSE_MS = 50;
const slash = (p) => (WIN ? p.replaceAll('\\', '/') : p);
const storeGit = (env) => path.join(env.HB_HOME ?? os.homedir(), '.dev-harness', 'git');
const INCLUDE = /^\s*\[include\]\s*$/i;
const HEADER = /^\s*\[/;
const WORKTREE = /\/workspaces\/[^/]+\/[^/]+\/worktrees\//;

// HOME, then HOMEDRIVE+HOMEPATH, as Git reads them; a HOME in Git Bash's /c/... form becomes C:/... USERPROFILE is the last
// resort: Git spawned from Node ignores it when the other two are unset, and Windows always sets those two.
function homeOf(env) {
  if (env.HOME) return WIN ? slash(env.HOME).replace(/^\/([a-zA-Z])(?=\/|$)/, (_, d) => `${d.toUpperCase()}:`) : env.HOME;
  if (env.HOMEDRIVE && env.HOMEPATH) return slash(env.HOMEDRIVE + env.HOMEPATH);
  return slash(env.USERPROFILE ?? '');
}

// The locations Git would read as the person's global config, existing or not: the GIT_CONFIG_GLOBAL the person set, or XDG
// then ~/.gitconfig. Inside a run GIT_CONFIG_GLOBAL is the harness, and the harness header names the same locations.
export function personalSources(env = process.env) {
  const configured = env.GIT_CONFIG_GLOBAL;
  // Resolved here, against the folder hb runs in: the harness include is read from the harness folder, so a relative path would not find the file.
  if (configured) return harnessSources(configured) ?? [slash(path.resolve(configured))];
  const home = homeOf(env);
  return [path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'git', 'config'), path.join(home, '.gitconfig')].map(slash);
}

// The person's global files that exist: the ones Git reads and the harness includes.
export function personalFiles(env = process.env) {
  return personalSources(env).filter((f) => fs.existsSync(f));
}

// The first line of each harness names its sources, so a file appearing or disappearing keeps the same harness. Only a file
// with this line is a harness: a personal file, even one kept under the harness folder, is read as the person's own.
const SOURCES_LINE = '# dev-harness Archon Git config; sources: ';
function harnessSources(file) {
  if (!fs.existsSync(file)) return null;
  const head = fs.readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith(SOURCES_LINE));
  return head ? JSON.parse(head.slice(SOURCES_LINE.length)) : null;
}

// The harness for one set of sources. Its name hashes the sources, not the files that exist, so it does not change between runs.
export function harnessPath(sources, env = process.env) {
  const id = sha256(sources.map((f) => folderKey(f)).join('\n')).slice(0, 12);
  return slash(path.join(storeGit(env), `archon-${id}.gitconfig`));
}

// Values compare by folder: separators and case (on Windows) do not count.
const folderKey = (value) => (WIN ? value.replaceAll('\\', '/').toLowerCase() : value.replaceAll('\\', '/')).replace(/\/+$/, '');

// `git config --null --show-origin` writes origin and value pairs, each ended by a NUL. Git exits 1 when the key is absent.
export function valuesOf(file, { includes = true } = {}) {
  const r = run('git', ['config', ...(includes ? ['--includes'] : []), '--show-origin', '--null', '--file', file, '--get-all', 'safe.directory'], { allowFail: true });
  if (r.status === 1) return [];
  if (!r.ok) throw new Error(`git cannot read ${file}: ${r.stderr.trim()}`);
  const parts = r.stdout.split('\0');
  const out = [];
  // Git writes an included file's origin with backslashes on Windows, a file read directly with its own spelling: one spelling here.
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ origin: slash(parts[i].replace(/^file:/, '')), value: parts[i + 1] });
  return out;
}

// The values each physical file holds itself. Git reports an include under the spelling it was written with (`x` and `../d/x`
// are two origins), so origins are keyed by the file they resolve to, and each file is read once without includes: a repeat
// is not a duplicate line, and a real duplicate inside one file still is.
export function valuesByOrigin(files) {
  const origins = new Map();
  for (const file of files) for (const e of valuesOf(file)) origins.set(folderKey(fs.realpathSync(e.origin)), e.origin);
  return new Map([...origins.values()].map((o) => [o, valuesOf(o, { includes: false }).map((e) => e.value)]));
}

// Refuses, before Archon starts, a folder listed twice across the personal files and the files they include, or an empty
// safe.directory line. Git accepts a repeat; hb refuses it so that each folder is listed once.
export function precheck(files) {
  const listed = new Map();
  for (const [origin, values] of valuesByOrigin(files)) {
    for (const value of values) {
      if (!value.trim()) throw new Error(`hb: ${origin} has an empty safe.directory line; remove that line, then run again`);
      const key = folderKey(value);
      if (listed.has(key)) throw new Error(`hb: safe.directory ${value} is listed twice, in ${[...new Set([listed.get(key), origin])].join(' and ')}; remove one of the lines, then run again`);
      listed.set(key, origin);
    }
  }
}

// Archon worktree entries whose folder is gone, per file they are written in. hb counts them and never edits a file.
export function staleSafeDirectories(files) {
  return [...valuesByOrigin(files)].map(([origin, values]) => ({
    origin,
    count: values.filter((v) => WORKTREE.test(v.replaceAll('\\', '/').toLowerCase()) && !fs.existsSync(v)).length,
  }));
}

// The include sections and the header are regenerated each run; everything else in the harness is kept.
function withoutIncludes(text) {
  const out = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (line.startsWith(SOURCES_LINE)) continue;
    if (HEADER.test(line)) skipping = INCLUDE.test(line);
    if (!skipping) out.push(line);
  }
  return out.join('\n');
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// The clock the waits read: tests pass one that moves only when the code sleeps, so the ten-second wait costs no time.
// A monotonic clock, so a step of the wall clock neither ends a wait early nor extends it.
const realClock = { now: () => performance.now(), sleep: pause };

// The lock is `<file>.lock`, the name Git uses for config writes, so Git writers and hb exclude each other. It is taken with
// O_EXCL and held by this process only once created; a lock held by another process is never removed here.
function acquire(lock, clock) {
  const until = clock.now() + LOCK_MS;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (clock.now() >= until) throw new Error(`hb: ${lock} is held by another process; wait for its run to finish, or delete the file if no run is going`);
      clock.sleep(PAUSE_MS);
    }
  }
}

// Brings the harness up to date and returns its path. Writes nothing when the content is unchanged. Runs under the lock:
// duplicates of the person's entries are removed from the harness copy, the include sections are rewritten, and the copy is
// renamed over the harness. Include sections a run adds to the harness are lost on the next rewrite (a known limit).
export function harnessGitConfig(env = process.env, clock = realClock) {
  const sources = personalSources(env);
  const files = sources.filter((f) => fs.existsSync(f));
  const file = harnessPath(sources, env);
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let held = false;
  try {
    acquire(lock, clock);
    held = true;
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    let text = old;
    const shared = new Set(files.flatMap((f) => valuesOf(f).map((e) => folderKey(e.value))));
    const dupes = old ? [...new Set(valuesOf(file, { includes: false }).filter((e) => shared.has(folderKey(e.value))).map((e) => e.value))] : [];
    if (dupes.length) {
      fs.writeFileSync(lock, old);
      for (const value of dupes) {
        const r = run('git', ['config', '--file', lock, '--fixed-value', '--unset-all', 'safe.directory', value], { allowFail: true });
        if (!r.ok) throw new Error(`hb: cannot remove ${value} from ${file}: ${r.stderr.trim()}`);
      }
      text = fs.readFileSync(lock, 'utf8');
    }
    const sections = files.map((f) => `[include]\n\tpath = ${JSON.stringify(f)}\n`).join('');
    const next = `${SOURCES_LINE}${JSON.stringify(sources)}\n${sections}${withoutIncludes(text).replace(/^\n+/, '')}`;
    if (next === old) return file;
    fs.writeFileSync(lock, next);
    const until = clock.now() + LOCK_MS;
    for (;;) {
      try {
        fs.renameSync(lock, file);
        held = false;
        return file;
      } catch (e) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
        if (clock.now() >= until) throw new Error(`hb: cannot replace ${file} (${e.code}); close the program that has it open, then run again`);
        clock.sleep(PAUSE_MS);
      }
    }
  } finally {
    if (held) fs.rmSync(lock, { force: true });
  }
}
