// The Git settings an Archon run reads. Archon registers each new worktree as a safe.directory in the global Git config,
// which is the person's own file, and on Windows those rewrites can make unrelated Git commands fail. So a run gets a
// harness file that includes the person's files (XDG first, then ~/.gitconfig): identity, credentials and settings still
// apply, and Archon's new entries go to the harness. hb never writes the person's files; it only reads them.
// Each personal configuration has a harness file of its own, so runs with different settings never change each other's.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { RUN_VIEW_FILE, RUN_VIEW_FOLDER, RUN_VIEW_SETTINGS, runViewRoot } from '../components/backlog/lib/remotes.mjs';
import { run, sha256, storeDir } from './util.mjs';

const WIN = process.platform === 'win32';
const LOCK_MS = 10000;
const PAUSE_MS = 50;
const slash = (p) => (WIN ? p.replaceAll('\\', '/') : p);
const storeGit = (env) => path.join(storeDir(env), 'git');
const HEADER = /^\s*\[/;
const SAFE = /^\s*\[safe\]/i;
const OTHER_KEY = /^\s*(?!directory\s*(=|$))[a-z]/i;
const WORKTREE = /\/workspaces\/[^/]+\/[^/]+\/worktrees\//;
// A stale entry is removed only from a harness that has not been written for this long: a freshly written entry may be
// waiting for the folder its run is creating.
const QUIET_MS = 60000;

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

// A folder is gone only when its lookup says not found: a lookup that fails for another reason (such as a permission
// error) keeps the entry, so hb never removes a grant it could not check.
export function folderGone(value, stat = fs.statSync) {
  try { stat(value); return false; } catch (e) { return e.code === 'ENOENT'; }
}

// An Archon worktree entry whose folder is gone: a path under `workspaces/<owner>/<repo>/worktrees/`, read with `\` as `/`
// and in lower case, as the personal-file count always did.
export function staleEntry(value, stat = fs.statSync) {
  return WORKTREE.test(value.replaceAll('\\', '/').toLowerCase()) && folderGone(value, stat);
}

// Archon worktree entries whose folder is gone, per file they are written in: their count and values, a repeat included.
// hb reports them and never edits a file.
export function staleSafeDirectories(files, stat = fs.statSync) {
  return [...valuesByOrigin(files)].map(([origin, values]) => {
    const stale = values.filter((v) => staleEntry(v, stat));
    return { origin, count: stale.length, stale };
  });
}

// The harness's own entry count and how many of its entries are stale. Reads only, and the one-minute rule above is for
// removal, not for this report. A missing file is empty; a file that cannot be read throws.
export function harnessEntries(env = process.env) {
  const file = harnessPath(personalSources(env), env);
  // Git exits 1 both for an absent key and for a file it cannot read, so readability is checked here, before reading it.
  try { fs.readFileSync(file); } catch (e) {
    if (e.code === 'ENOENT') return { file, entries: 0, stale: 0 };
    throw new Error(`hb: cannot read ${file}: ${e.message}`);
  }
  const values = valuesOf(file, { includes: false }).map((e) => e.value);
  return { file, entries: values.length, stale: values.filter((v) => staleEntry(v)).length };
}

// One value as Git reads it: leading whitespace, an optional quoted part, backslash escapes, and a trailing comment.
// Only what Git writes, and simple hand-written lines, need to round-trip; the read-back in harnessGitConfig refuses
// anything this gets wrong instead of editing it.
function gitValue(raw) {
  let out = '';
  let end = 0;
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\') {
      const e = raw[++i];
      out += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'b' ? '\b' : (e ?? '');
      end = out.length;
    } else if (c === '"') {
      quoted = !quoted;
      end = out.length;
    } else if (!quoted && (c === '#' || c === ';')) break;
    else {
      out += c;
      if (quoted || (c !== ' ' && c !== '\t')) end = out.length;
    }
  }
  return out.slice(0, end);
}

// Removes the `directory` lines of the harness's own plain [safe] sections whose value is stale. Every other byte stays.
function withoutStaleDirectories(text, stale) {
  const out = [];
  let safe = false;
  for (const line of text.split('\n')) {
    const header = /^\s*\[([^\]]*)\]/.exec(line);
    if (header) safe = /^safe$/i.test(header[1]);
    const entry = safe && /^\s*directory\s*=\s*(.*)$/i.exec(line.replace(/\r$/, ''));
    if (entry && stale.has(gitValue(entry[1]))) continue;
    out.push(line);
  }
  return out.join('\n');
}

// What belongs in the harness besides the header and the include sections, which are regenerated each run: the lines before
// the first section and the `directory` entries of [safe], with their comments. Anything else a run set there is left out.
// Lines keep their ends, so a dropped last section never leaves the file without its final newline.
// shortcut: reads one setting per line, as Git writes them; read continued lines if a person ever writes one here.
function onlySafeDirectories(text) {
  const out = [];
  let keeping = true;
  let safe = false;
  for (const line of text.split(/(?<=\n)/)) {
    if (line.startsWith(SOURCES_LINE)) continue;
    if (HEADER.test(line)) keeping = safe = SAFE.test(line);
    else if (safe && OTHER_KEY.test(line)) continue;
    if (keeping) out.push(line);
  }
  return out.join('');
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// The clock the waits read: tests pass one that moves only when the code sleeps, so the ten-second wait costs no time.
// A monotonic clock, so a step of the wall clock neither ends a wait early nor extends it.
const realClock = { now: () => performance.now(), sleep: pause };

// The lock is `<file>.lock`, the name Git uses for config writes, so Git writers and hb exclude each other. It is taken with
// O_EXCL and held by this process only once created; a lock held by another process is never removed here.
function acquire(lock, clock, waitMs = LOCK_MS) {
  const until = clock.now() + waitMs;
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

// Git removes a section that an unset leaves empty, unless a comment stands in it or right before it. The one inside keeps
// this section whatever comes before it.
const USER_SECTION = '[user]\n\t# Keep this line: a name or address set here gives way to the one in the files included below.\n';

// Brings the harness up to date and returns its path. Writes nothing when the content is unchanged. Runs under the lock:
// duplicates of the person's entries are removed from the harness copy, stale Archon worktree entries of folders that are
// gone go from a harness left quiet for a minute, the [user] and include sections are rewritten, every other setting a run
// left there goes, and the copy is renamed over the harness.
// All runs read this file, and Git adds a key to the last section of its name and takes the last value it reads. So a name
// or address a step sets lands in the [user] section before the includes, and the person's own wins at once.
// Known limit: any other setting, such as a hooks folder, or a name or address the person's files do not set, still
// reaches the runs already going until the next start.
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
    const own = old ? valuesOf(file, { includes: false }) : [];
    const shared = new Set(files.flatMap((f) => valuesOf(f).map((e) => folderKey(e.value))));
    const dupes = [...new Set(own.filter((e) => shared.has(folderKey(e.value))).map((e) => e.value))];
    if (dupes.length) {
      fs.writeFileSync(lock, old);
      for (const value of dupes) {
        const r = run('git', ['config', '--file', lock, '--fixed-value', '--unset-all', 'safe.directory', value], { allowFail: true });
        if (!r.ok) throw new Error(`hb: cannot remove ${value} from ${file}: ${r.stderr.trim()}`);
      }
      text = fs.readFileSync(lock, 'utf8');
    }
    // The file's own age sets when removal may run, read under the lock with the real clock: an entry written just before
    // its folder is created is kept for as long as the file stays recent.
    const quiet = old && Date.now() - fs.statSync(file).mtimeMs >= QUIET_MS;
    const stale = new Set(quiet ? own.map((e) => e.value).filter((v) => staleEntry(v)) : []);
    if (stale.size) {
      if (!dupes.length) fs.writeFileSync(lock, old);
      const edited = withoutStaleDirectories(text, stale);
      fs.writeFileSync(lock, edited);
      // The remaining values are known: check the edit removed exactly the stale entries and changed nothing else.
      const remaining = own.map((e) => e.value).filter((v) => !shared.has(folderKey(v)) && !stale.has(v));
      const actual = valuesOf(lock, { includes: false }).map((e) => e.value);
      if (actual.length !== remaining.length || actual.some((v, i) => v !== remaining[i])) {
        throw new Error(`hb: cannot remove stale Archon worktree entries from ${file} safely; nothing was written`);
      }
      text = edited;
    }
    const sections = files.map((f) => `[include]\n\tpath = ${JSON.stringify(f)}\n`).join('');
    const next = `${SOURCES_LINE}${JSON.stringify(sources)}\n${USER_SECTION}${sections}${onlySafeDirectories(text).replace(/^\n+/, '')}`;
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

// DH-1074: the pinned Archon fetches `origin <base>` and reads `origin/<base>` in the launch checkout before it cuts the
// worktree at --from. On a private workflow route a Git view, local to the Archon process, makes origin's URL the verified
// private one in the two Git directories Archon may work from (one env includeIf each): the launch checkout's own and the
// project's shared one, where Archon fetches even for a launch from a linked worktree. In the main checkout they are the
// same. A run's worktree has another Git directory, so its steps keep the shared configuration there; the route check, which
// reads the primary checkout, leaves the view out (withoutRunView in components/backlog/lib/remotes.mjs). Archon's fetch still
// writes origin's tracking ref for <base>, so that ref's earlier value is kept here and restored by restoreBaseView once
// the worktree is cut.
const GLOB = /[*?[\\]/;
export function workflowBaseView(project, route, base, tip, env = process.env, detached = false) {
  const dirs = run('git', ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd: project, allowFail: true });
  const gitDirs = dirs.ok ? [...new Set(dirs.stdout.trim().split(/\r?\n/))] : [];
  // Git matches insteadOf against the configured URL, before the person's own rewrites; fetch uses the first value.
  // shortcut: a personal rule keyed on origin's whole URL ties with this one and wins; key it on a prefix if that is ever needed.
  const configured = run('git', ['config', '--get-all', 'remote.origin.url'], { cwd: project, allowFail: true });
  const originUrl = configured.ok ? configured.stdout.split('\n')[0].trim() : '';
  if (!gitDirs.length || gitDirs.some((d) => GLOB.test(d))) throw new Error(`hb: the Git directory of ${project} cannot be named in a Git condition; nothing launched`);
  if (!originUrl) throw new Error('hb: Archon cuts a run from origin, and this checkout has no origin remote; nothing launched');
  const ref = `refs/remotes/origin/${base}`;
  // The route check recognises the view by this place.
  const root = runViewRoot(project);
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, RUN_VIEW_FOLDER));
  const file = path.join(dir, RUN_VIEW_FILE);
  for (const [key, value] of [[`url.${route.fetchUrl(project)}.insteadOf`, originUrl], ...RUN_VIEW_SETTINGS]) {
    const set = run('git', ['config', '--file', file, key, value], { allowFail: true });
    if (!set.ok) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error(`hb: cannot write the run's Git view: ${set.stderr.trim()}`); }
  }
  fs.chmodSync(file, 0o600);
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  const entries = gitDirs.flatMap((d, i) => [[`GIT_CONFIG_KEY_${count + i}`, `includeIf.gitdir:${d}.path`], [`GIT_CONFIG_VALUE_${count + i}`, file]]);
  const view = { dir, ref, tip, env: { GIT_CONFIG_COUNT: String(count + gitDirs.length), ...Object.fromEntries(entries) } };
  if (!detached) lockBaseView(project, view);
  return view;
}

// A detached supervisor takes the snapshot itself, after the launcher hands
// off. Its lifetime covers the fetch even if the launcher goes away.
export function lockBaseView(project, view) {
  const lock = path.join(commonDir(project), 'hb', 'view-' + sha256(view.ref) + '.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  try { acquire(lock, realClock, 300000); }
  catch (error) { fs.rmSync(view.dir, { recursive: true, force: true }); throw error; }
  view.lock = lock;
  view.old = run('git', ['rev-parse', '-q', '--verify', view.ref], { cwd: project, allowFail: true }).stdout.trim() || null;
}

// Puts origin's tracking ref back to its value before the launch, unless something else moved it since Archon wrote it,
// and removes the view. Waits while the run branch is not cut yet (Archon still reads the ref), unless `force`.
export function restoreBaseView(project, view, runBranch, force = false) {
  if (!view || view.restored) return;
  if (!view.lock) {
    fs.rmSync(view.dir, { recursive: true, force: true });
    return;
  }
  const at = (...args) => run('git', args, { cwd: project, allowFail: true });
  if (!force && runBranch && !at('rev-parse', '-q', '--verify', `refs/heads/${runBranch}`).ok) return;
  const now = at('rev-parse', '-q', '--verify', view.ref).stdout.trim() || null;
  if (now && now !== view.old) {
    if (view.old) at('update-ref', '-m', 'hb: restore after the run view', view.ref, view.old, now);
    else at('update-ref', '-d', view.ref, now);
  }
  fs.rmSync(view.dir, { recursive: true, force: true });
  fs.unlinkSync(view.lock);
  view.restored = true;
}
