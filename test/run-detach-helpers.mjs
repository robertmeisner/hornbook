// DH-1445: helpers for test/run-detach.test.mjs, and for test/run-resume.test.mjs (DH-2173). Every case there records
// in one project, so a process an earlier case started can still hold the run record lock (refs/hb/record/<run>,
// withRecordLock in src/archon.mjs) when the next case's hb run --check waits for it 60 seconds and refuses with nothing
// on stdout.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let starts = 0;
// The git processes this helper has started, so a test can count those a wait makes (DH-2336).
export const gitStarts = () => starts;
const git = (cwd, ...args) => { starts += 1; return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); };
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const holderOf = (project, sha) => { try { return JSON.parse(git(project, 'cat-file', '-p', sha)); } catch { return null; } };
// The git lock files in the way of a change of the ref, by path in the common git directory (refLockFiles in src/archon.mjs).
const lockFiles = (project, ref) => {
  const dir = path.resolve(project, git(project, 'rev-parse', '--git-common-dir'));
  return [path.join(dir, `${ref}.lock`), path.join(dir, 'packed-refs.lock')].filter((f) => fs.existsSync(f));
};
// Removes at any age the git lock files of every run's record lock and packed-refs.lock (DH-3096): only for a clean-up that
// has just ended the processes which could still hold one.
export function removeLeftLockFiles(project) {
  const dir = path.resolve(project, git(project, 'rev-parse', '--git-common-dir'));
  const records = path.join(dir, 'refs/hb/record');
  const left = fs.existsSync(records) ? fs.readdirSync(records).filter((f) => f.endsWith('.lock')).map((f) => path.join(records, f)) : [];
  for (const f of [...left, path.join(dir, 'packed-refs.lock')]) fs.rmSync(f, { force: true });
}
const STALE_MS = 60000;
// Removes the lock files older than 60 seconds (STALE_LOCK_MS in src/archon.mjs): a killed process left them. True when
// one was removed.
const removeStale = (files, now) => files.filter((f) => { try { if (now() - fs.statSync(f).mtimeMs <= STALE_MS) return false; fs.rmSync(f); return true; } catch { return false; } }).length > 0;
// Every record ref with the holder its blob names, or null when the blob is unreadable.
export const recordHolders = (project) => git(project, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/hb/record').split('\n').filter(Boolean)
  .map((line) => { const [sha, ref] = line.split(' '); return { sha, ref, holder: holderOf(project, sha) }; });
const commandOf = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' '); } catch { return null; } };

// Resolves after ms, or as soon as one of files is gone (its git process finished, or someone removed it). Watching the
// files starts no process.
export const untilGone = (ms, files) => new Promise((resolve) => {
  const watchers = [];
  // macOS can miss an unlink immediately after fs.watch starts. Recheck only the file, never Git.
  const check = () => { if (files.some((f) => !fs.existsSync(f))) done(); };
  const fallback = process.platform === 'darwin' && files.length ? setInterval(check, 100) : null;
  const done = () => { clearInterval(fallback); clearTimeout(timer); for (const w of watchers) w.close(); resolve(); };
  const timer = setTimeout(done, ms);
  for (const f of files) {
    try { watchers.push(fs.watch(f, check).on('error', done)); } catch { done(); }
  }
  check();
});

// Waits until no record ref is held. A ref whose holder on this machine has ended is deleted at once, as the product's own
// next locker would; a ref still held after waitMs fails with its run, holder pid, host and, where /proc has it, command.
// A git lock file older than 60 seconds in the way of that delete is removed first (DH-1815); a ref whose delete still
// fails counts as still held, so a younger lock file fails the wait at waitMs, named, instead of looping forever. While
// only such younger lock files are in the way, one timer waits until the youngest is 60 seconds old, it is gone or waitMs
// ends, with no git process meanwhile (DH-2336). now and wait are the clock and the timer, which a test replaces.
export async function clearRecordLocks(project, { waitMs = 120000, pollMs = 50, now = Date.now, wait = untilGone } = {}) {
  for (const end = now() + waitMs; ;) {
    const refs = recordHolders(project);
    const live = [];
    for (const { sha, ref, holder } of refs) {
      if (holder?.host === os.hostname() && Number.isInteger(holder.pid) && !alive(holder.pid)) {
        const del = () => { try { git(project, 'update-ref', '-d', ref, sha); return true; } catch { return false; } };
        if (!del() && !(removeStale(lockFiles(project, ref), now) && del())) live.push({ ref, holder, locks: lockFiles(project, ref) });
      } else live.push({ ref, holder });
    }
    if (!refs.length) return;
    if (live.length && now() >= end) {
      throw new Error(`record lock still held after ${waitMs} ms: ${live.map(({ ref, holder, locks }) => {
        const command = holder?.host === os.hostname() ? commandOf(holder.pid) : null;
        const inWay = locks ? `, not deleted: ${locks.length ? `git lock file ${locks.join(' and ')} in the way` : 'git refused the delete'}` : '';
        return `${ref} by ${holder ? `process ${holder.pid} on ${holder.host}${command ? ` (${command})` : ''}` : 'an unreadable holder'}${inWay}`;
      }).join('; ')}`);
    }
    const locks = live.every((l) => l.locks?.length) ? live.flatMap((l) => l.locks) : [];
    const ages = locks.map((f) => { try { return now() - fs.statSync(f).mtimeMs; } catch { return null; } });
    const aged = locks.length && !ages.includes(null) ? Math.min(STALE_MS + 1 - Math.min(...ages), end - now()) : 0;
    await wait(Math.max(pollMs, aged), aged ? locks : []);
  }
}

// The JSON a child printed on stdout; when it is not JSON the error carries the child's status, stdout and stderr, so a
// refusal printed on stderr is not lost behind "Unexpected end of JSON input".
export function parseJsonOutput(result, label) {
  try { return JSON.parse(result.stdout); } catch (err) {
    throw new Error(`${label} printed no JSON (${err.message}): status ${result.status}${result.signal ? `, signal ${result.signal}` : ''}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}
