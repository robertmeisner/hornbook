// DH-1445: helpers for test/run-detach.test.mjs. Every case there records the same run id in one project, so a process
// an earlier case started can still hold the run record lock (refs/hb/record/<run>, withRecordLock in src/archon.mjs)
// when the next case's hb run --check waits for it 60 seconds and refuses with nothing on stdout.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const holderOf = (project, sha) => { try { return JSON.parse(git(project, 'cat-file', '-p', sha)); } catch { return null; } };
// The git lock files in the way of a change of the ref, by path in the common git directory (refLockFiles in src/archon.mjs).
const lockFiles = (project, ref) => {
  const dir = path.resolve(project, git(project, 'rev-parse', '--git-common-dir'));
  return [path.join(dir, `${ref}.lock`), path.join(dir, 'packed-refs.lock')].filter((f) => fs.existsSync(f));
};
const commandOf = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' '); } catch { return null; } };

// Waits until no record ref is held. A ref whose holder on this machine has ended is deleted at once, as the product's own
// next locker would; a ref still held after waitMs fails with its run, holder pid, host and, where /proc has it, command.
// A ref whose delete fails counts as still held, so a git lock file in its way fails the wait at waitMs, named, instead of
// looping forever.
export async function clearRecordLocks(project, { waitMs = 120000, pollMs = 50 } = {}) {
  for (const end = Date.now() + waitMs; ;) {
    const refs = git(project, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/hb/record').split('\n').filter(Boolean).map((line) => line.split(' '));
    const live = [];
    for (const [sha, ref] of refs) {
      const holder = holderOf(project, sha);
      if (holder?.host === os.hostname() && Number.isInteger(holder.pid) && !alive(holder.pid)) {
        try { git(project, 'update-ref', '-d', ref, sha); } catch { live.push({ ref, holder, locks: lockFiles(project, ref) }); }
      } else live.push({ ref, holder });
    }
    if (!refs.length) return;
    if (live.length && Date.now() >= end) {
      throw new Error(`record lock still held after ${waitMs} ms: ${live.map(({ ref, holder, locks }) => {
        const command = holder?.host === os.hostname() ? commandOf(holder.pid) : null;
        const inWay = locks ? `, not deleted: ${locks.length ? `git lock file ${locks.join(' and ')} in the way` : 'git refused the delete'}` : '';
        return `${ref} by ${holder ? `process ${holder.pid} on ${holder.host}${command ? ` (${command})` : ''}` : 'an unreadable holder'}${inWay}`;
      }).join('; ')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

// The JSON a child printed on stdout; when it is not JSON the error carries the child's status, stdout and stderr, so a
// refusal printed on stderr is not lost behind "Unexpected end of JSON input".
export function parseJsonOutput(result, label) {
  try { return JSON.parse(result.stdout); } catch (err) {
    throw new Error(`${label} printed no JSON (${err.message}): status ${result.status}${result.signal ? `, signal ${result.signal}` : ''}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}
