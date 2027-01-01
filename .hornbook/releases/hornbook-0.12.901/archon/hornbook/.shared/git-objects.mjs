// DH-3000: the two signs that Git's own packing has stopped, read once for hb doctor and the maintenance report: an
// abandoned objects/maintenance.lock (while it lies there Git packs nothing and still ends with exit code 0) and a pile-up
// of loose objects. This module only reads: hb removes no lock and packs nothing.
// Two byte-identical copies are shipped: components/backlog/lib (hb doctor, because hb's retained host holds that folder and
// not the workflows) and components/workflows/.shared (maintain-evidence.mjs).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DAY = 24 * 3600000;
// Git packs by itself at about 6,700 loose objects (gc.auto), so three times that says its own packing does not keep up.
export const LOOSE_LIMIT = 20000;

const plain = /^[A-Za-z0-9_./-]+$/;
export const bashQuote = (value) => plain.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
export const powershellQuote = (value) => plain.test(value) ? value : `'${value.replaceAll("'", "''")}'`;
// One form when Bash and PowerShell read the same command, else both.
const printed = (bash, powershell) => (bash === powershell ? `run \`${bash}\`` : `run in Bash \`${bash}\` or in PowerShell \`${powershell}\``);
// PowerShell's rm reads [ ] * ? in a path as a pattern, which could name another file.
const removal = (file) => printed(`rm ${bashQuote(file)}`, `rm ${/[[\]*?]/.test(file) ? '-LiteralPath ' : ''}${powershellQuote(file)}`);
const packing = (project) => printed(...[bashQuote, powershellQuote].map((quote) => `git -C ${quote(project)} maintenance run --task=loose-objects`));

// The objects folder of the repository's common Git folder, or null outside a repository.
function objectsFolder(project) {
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, LC_ALL: 'C' } });
  if (r.status === 0) return path.join(path.resolve(project, r.stdout.trim()), 'objects');
  // At the edge of a file system Git adds a second line after the fatal one.
  const said = r.stderr || r.error?.message || `git ended with ${r.status}`;
  const reason = said.match(/^fatal: .*/m)?.[0] ?? said.trim();
  if (!/^fatal: not a git repository \(or any /.test(reason)) throw new Error(reason);
  // Git also says this of a repository whose objects folder it cannot open.
  for (let dir = path.resolve(project); ; dir = path.dirname(dir)) {
    const objects = path.join(dir, '.git', 'objects');
    if (fs.existsSync(objects)) throw new Error(`Git cannot open ${objects}`);
    if (dir === path.dirname(dir)) return null;
  }
}

// 'held' when a running program has the file open, else whose open files could be read: 'all', 'some' or 'none'.
function holders(file, platform, procFolder) {
  if (platform !== 'linux') return 'none';
  let pids;
  try { pids = fs.readdirSync(procFolder).filter((name) => /^\d+$/.test(name)); } catch { return 'none'; }
  const target = fs.realpathSync(file);
  let read = 0, refused = 0;
  for (const pid of pids) {
    const folder = path.join(procFolder, pid, 'fd');
    try {
      for (const fd of fs.readdirSync(folder)) {
        try { if (fs.readlinkSync(path.join(folder, fd)) === target) return 'held'; }
        catch (e) { if (e.code !== 'ENOENT') throw e; } // closed meanwhile
      }
      read++;
    } catch (e) { if (!['ENOENT', 'ESRCH'].includes(e.code)) refused++; } // else the program ended meanwhile
  }
  return !read ? 'none' : refused ? 'some' : 'all';
}
const CHECKED = {
  all: 'No running program holds it',
  some: 'No program of yours holds it, but programs of other users were not checked: make sure that none of them runs Git here',
  none: 'Whether a running program still holds it was not checked: make sure that no Git program runs here',
};

// The lock's file, time and what is known of its holders when it is abandoned, else null.
function abandonedLock(objects, { now, bootMs, platform, procFolder }) {
  const file = path.join(objects, 'maintenance.lock');
  let since;
  try { since = fs.lstatSync(file).mtimeMs; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (since >= bootMs && since >= now - DAY) return null;
  const checked = holders(file, platform, procFolder);
  return checked === 'held' ? null : { file, since, checked };
}

function looseCount(objects) {
  let count = 0;
  for (const name of fs.readdirSync(objects)) {
    if (!/^[0-9a-f]{2}$/.test(name)) continue;
    try { count += fs.readdirSync(path.join(objects, name)).filter((f) => /^([0-9a-f]{38}|[0-9a-f]{62})$/.test(f)).length; }
    catch (e) { if (e.code !== 'ENOENT') throw e; } // Git removed the folder meanwhile
  }
  return count;
}

// { signs: [{ key, text }], unavailable? }: a warning per sign, whose key stays while its numbers change, and why a reading
// failed. A folder that is no Git repository has neither.
export function gitObjectSigns(project, { now = Date.now(), bootMs = now - os.uptime() * 1000, platform = process.platform, procFolder = '/proc', limit = LOOSE_LIMIT } = {}) {
  const signs = [], failed = [];
  const attempt = (read) => { try { return read(); } catch (e) { failed.push(e.message); return null; } };
  const objects = attempt(() => objectsFolder(project));
  const lock = objects && attempt(() => abandonedLock(objects, { now, bootMs, platform, procFolder }));
  const count = objects && attempt(() => looseCount(objects));
  if (lock) {
    const since = new Date(lock.since).toISOString().replace('T', ' ').slice(0, 16);
    signs.push({ key: 'abandoned Git maintenance lock', text: `Git has not packed this repository by itself since ${since} UTC: the lock file ${lock.file} was left behind by a Git program that was cut off. Until it is gone, small files pile up and everything that copies the project, such as tests and landings, gets slower. ${CHECKED[lock.checked]}. To remove it, ${removal(lock.file)}` });
  }
  if (count >= limit) {
    signs.push({ key: 'loose Git objects', text: `Git holds ${count.toLocaleString('en-US')} small files (loose objects) that it normally packs together, ${limit.toLocaleString('en-US')} or more being a pile-up: everything that copies the project, such as tests and landings, waits longer for the disk. ${lock ? `First remove the abandoned lock, because until then Git packs nothing and still reports success: ${removal(lock.file)}. Then, in` : 'In'} a quiet moment, with no build or landing running, ${packing(project)}, and again until the number falls: a run packs at most 50,000 of them, and the next one removes the small files` });
  }
  return { signs, ...(failed.length && { unavailable: [...new Set(failed)].join('; ') }) };
}
