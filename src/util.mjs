import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DETACHED, endTree, runTimed } from '../components/backlog/lib/process-tree.mjs';
import { remoteGit } from '../components/backlog/lib/remotes.mjs';
import { sweepRunRefs } from '../components/backlog/lib/run-refs.mjs';
import { storePath } from './names.mjs';
import { gitStarted } from './committed-state.mjs';

export const userHome = (env = process.env) => env.HB_HOME ?? os.homedir();
export const storeDir = (env = process.env) => storePath(userHome(env));

export const HARNESS_GITIGNORE = 'build/\nreleases/\nui.json\nui-page.json\nui-doctor.json\nquota.json\nproviders.json\npending.json\nlocal.json\nruns.jsonl\nrun-parks.jsonl\nreplay-accepted.jsonl\nroute-holds.json\nlast-run*.log\nfriction.jsonl\nsteps.jsonl\nretrospective/\nupstream/\nintegration/\nchecks/\ntask-context/\nreplaced/\nprobe-history.jsonl\ndoctor-warnings.json\nclean-looked.json\nengine-listings.json*\nrun-attribution.json*\ndelivered-counts.json*\ncosts.lock\nrecords-archive/\njudge/\n/archive/\nupgrade-building.json\n';

// The files hb writes into the state folder for Git. A review or a diff shows the release copy as generated (DH-3189).
export const STATE_GIT_FILES = { '.gitignore': HARNESS_GITIGNORE, '.gitattributes': 'releases/** linguist-generated=true -diff\n' };
// Preserve the other lines byte for byte, including a last line without a newline. A link is somebody else's file.
export function releaseAttributes(dir, add) {
  const file = path.join(dir, '.gitattributes');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) {
    if (!add) return null;
    throw new Error(`${file} is not a regular file; move it aside before activation`);
  }
  const text = stat ? fs.readFileSync(file, 'latin1') : '';
  const rule = STATE_GIT_FILES['.gitattributes'].trimEnd();
  let present = false;
  const kept = text.split(/(?<=\n)/).filter((line) => {
    if (line.replace(/\r?\n$/, '') !== rule) return true;
    if (!add || present) return false;
    present = true;
    return true;
  }).join('');
  const line = rule + (text.includes('\r\n') ? '\r\n' : '\n');
  const result = !add || present ? kept : kept && !kept.endsWith('\n') ? line + kept : kept + line;
  return Buffer.from(result, 'latin1');
}

export function writeStateGitFiles(dir) {
  const attributes = releaseAttributes(dir, true);
  writeFile(path.join(dir, '.gitignore'), HARNESS_GITIGNORE);
  writeFile(path.join(dir, '.gitattributes'), attributes);
}

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// Line endings are normalized because core.autocrlf rewrites bytes on checkout.
export const hashBytes = bytes => sha256(bytes.toString('latin1').replace(/\r\n/g, '\n'));
export const hashFile = file => hashBytes(fs.readFileSync(file));

export const exists = (p) => fs.existsSync(p);

// One value of a command a person copies into PowerShell; shellArg is its POSIX partner.
export const quotePs = (s) => `'${String(s).replaceAll("'", "''")}'`;

// Whether Node was started with the script at this import.meta.url. Node resolves links in import.meta.url but not in argv[1],
// so both are compared resolved; a path that does not resolve is no direct start. A compiled hb asks `compiled` first.
export const isMain = (url) => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url)); } catch { return false; } };

// One path segment, such as a release asset's file name: no separator, no drive or UNC form, and not `.` or `..`.
export const bareFileName = (n) => typeof n === 'string' && !['', '.', '..'].includes(n) && !/[/\\]/.test(n) && !/^[A-Za-z]:/.test(n);

export function readJson(file, fallback) {
  if (fallback !== undefined && !exists(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export const writeJson = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + '\n');

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Puts a finished temporary file in the place of a record. Windows refuses that while another program has the record open,
// so it tries again for ten seconds (DH-2793). Never for a file that is the only copy: a failure removes `tmp`.
// Tests pass a clock that moves only when the code sleeps; the real one is monotonic.
export function replaceFile(tmp, file, clock = { now: () => performance.now(), sleep: pause }) {
  const until = clock.now() + 10000;
  for (;;) {
    try { return fs.renameSync(tmp, file); } catch (e) {
      const held = ['EPERM', 'EACCES', 'EBUSY'].includes(e.code);
      if (held && clock.now() < until) { clock.sleep(50); continue; }
      try { fs.rmSync(tmp, { force: true }); } catch { /* the refusal below says more */ }
      throw held ? new Error(`hb: cannot replace ${file} (${e.code}); close the program that has it open, then run again`, { cause: e }) : e;
    }
  }
}

// Written to a temporary file of its own and renamed over the target, so a reader never sees half of it.
export function writeJsonAtomic(file, data, clock) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeJson(tmp, data);
  replaceFile(tmp, file, clock);
}

export function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

// Sorted POSIX-style relative paths of every file under dir.
export function walk(dir, skip = new Set(['.git', 'node_modules'])) {
  const out = [];
  const visit = (rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(child);
      else out.push(child);
    }
  };
  if (exists(dir)) visit('');
  return out.sort();
}

export function treeHash(dir, files = walk(dir), digest = hashFile) {
  return sha256(files.map((f) => `${f}\0${digest(path.join(dir, f))}\n`).join(''));
}

export function copyTree(from, to, files = walk(from)) {
  for (const f of files) copyFile(path.join(from, f), path.join(to, f));
}

export function pruneEmptyDirs(root, rel) {
  for (let d = path.dirname(rel); d !== '.' && d !== ''; d = path.dirname(d)) {
    const full = path.join(root, d);
    if (!exists(full) || fs.readdirSync(full).length) return;
    fs.rmdirSync(full);
  }
}

const DEFAULTS = { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 };

export function run(cmd, args, opts = {}) {
  const { allowFail, through, ...spawnOpts } = opts;
  let start = { command: cmd, args };
  // `through` names the program that starts this one, with its environment; a failure still names the command itself.
  if (through) {
    start = through(cmd, args, spawnOpts.env);
    spawnOpts.env = start.env;
  }
  if (cmd === 'git') {
    const remote = remoteGit(args, spawnOpts.env, spawnOpts.cwd);
    // A call with a time limit of its own needs no watch beside it.
    if (spawnOpts.timeout === undefined) start = remote;
    spawnOpts.env = remote.env;
    gitStarted(args);
  }
  // A console child opens a window on Windows unless the start hides it; the caller's option cannot turn that off (DH-152).
  const options = { ...DEFAULTS, ...spawnOpts, windowsHide: true };
  // A timed call ends the process tree at its timeout (DH-154).
  const res = spawnOpts.timeout === undefined ? spawnSync(start.command, start.args, { ...DEFAULTS, ...spawnOpts, windowsHide: true }) : runTimed(cmd, args, options);
  if (res.error && !allowFail) throw new Error(`${cmd}: ${res.error.message}`);
  if (res.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.join(' ')} ${res.signal ? `ended by ${res.signal}` : `exited ${res.status}`}: ${(res.stderr ?? '').trim().slice(-800)}`);
  }
  return { ok: res.status === 0, status: res.status, signal: res.signal, stdout: res.stdout ?? '', stderr: res.stderr ?? '', error: res.error };
}

// run, without blocking the event loop: for commands that run beside others (hb lane recheck, hb pump --land).
export const runAsync = (cmd, args, opts = {}) => new Promise((resolve) => {
  const out = { stdout: '', stderr: '' };
  const { timeout, onSpawn, ...options } = opts;
  // Match runTimed's hard deadline for the whole command tree.
  if (timeout) options.detached = DETACHED;
  const child = spawn(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  if (child.pid) onSpawn?.(child.pid, child);
  if (timeout) {
    const timer = setTimeout(() => {
      out.timedOut = true;
      endTree(child, { graceMs: 0 });
    }, timeout);
    // A descendant can keep the pipes open after the group leader dies.
    child.once('exit', (_, signal) => { if (signal) endTree(child, { graceMs: 0 }); });
    child.once('close', () => clearTimeout(timer));
  }
  child.stdout.setEncoding('utf8').on('data', (d) => { out.stdout += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { out.stderr += d; });
  child.on('error', (error) => resolve({ ok: false, status: null, ...out, error }));
  child.on('close', (code) => {
    const status = out.timedOut ? null : code;
    resolve({ ok: status === 0, status, ...out, error: null });
  });
});

export function git(cwd, ...args) {
  // An empty run branch ref left by an interrupted start makes every fetch fail with "bad object" (DH-1754).
  if (args[0] === 'fetch') for (const line of sweepRunRefs(cwd)) console.error(line);
  return run('git', args, { cwd, allowFail: true });
}

// Archon 0.20.2 keeps a run's workflow files in read-only folders, which nothing can be deleted from (DH-2721). Gives the
// owner access to each real folder; a link or a Windows junction is not a directory here, so what it points at stays as it is.
export function unlockFolders(dir) {
  if ((fs.lstatSync(dir).mode & 0o700) !== 0o700) fs.chmodSync(dir, 0o700);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) unlockFolders(path.join(dir, e.name));
}

// A temporary folder holding a worktree records the process that made it, so hb clean keeps that worktree while the
// process lives and removes it once a kill left it behind (DH-1499). Returns dir.
export function markTempOwner(dir, pid = process.pid) {
  fs.writeFileSync(path.join(dir, 'owner.json'), `${JSON.stringify({ pid, host: os.hostname() })}\n`);
  return dir;
}

// The pid of dir's owner while it lives on this host; null when the record names an exited pid or another host,
// undefined when dir has no readable record (an older release made it).
export function tempOwnerLive(dir) {
  let o;
  try { o = JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8')); } catch { return undefined; }
  if (!Number.isInteger(o?.pid) || o.pid <= 0 || typeof o.host !== 'string') return undefined;
  if (o.host !== os.hostname()) return null;
  try { process.kill(o.pid, 0); return o.pid; } catch (e) { return e.code === 'ESRCH' ? null : o.pid; }
}
