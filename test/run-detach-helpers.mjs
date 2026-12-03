// DH-1445: helpers for test/run-detach.test.mjs. Every case there records the same run id in one project, so a process
// an earlier case started can still hold the run record lock (refs/hb/record/<run>, withRecordLock in src/archon.mjs)
// when the next case's hb run --check waits for it 60 seconds and refuses with nothing on stdout.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const holderOf = (project, sha) => { try { return JSON.parse(git(project, 'cat-file', '-p', sha)); } catch { return null; } };
const commandOf = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' '); } catch { return null; } };

// Waits until no record ref is held. A ref whose holder on this machine has ended is deleted at once, as the product's own
// next locker would; a ref still held after waitMs fails with its run, holder pid, host and, where /proc has it, command.
export async function clearRecordLocks(project, { waitMs = 120000, pollMs = 50 } = {}) {
  for (const end = Date.now() + waitMs; ;) {
    const refs = git(project, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/hb/record').split('\n').filter(Boolean).map((line) => line.split(' '));
    const live = [];
    for (const [sha, ref] of refs) {
      const holder = holderOf(project, sha);
      if (holder?.host === os.hostname() && Number.isInteger(holder.pid) && !alive(holder.pid)) {
        try { git(project, 'update-ref', '-d', ref, sha); } catch { /* changed meanwhile: read again */ }
      } else live.push({ ref, holder });
    }
    if (!refs.length) return;
    if (live.length && Date.now() >= end) {
      throw new Error(`record lock still held after ${waitMs} ms: ${live.map(({ ref, holder }) => {
        const command = holder?.host === os.hostname() ? commandOf(holder.pid) : null;
        return `${ref} by ${holder ? `process ${holder.pid} on ${holder.host}${command ? ` (${command})` : ''}` : 'an unreadable holder'}`;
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
