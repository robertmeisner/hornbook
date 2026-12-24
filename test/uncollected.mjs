// A real process that has ended and that nobody collects, as after a kill in a container without an init process (DH-2695).
// Linux only: its state is read from /proc.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';

const stat = (pid) => { try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); } catch { return ''; } };
const sleeps = (pid) => stat(pid).includes('(sleep)');

async function until(done, what) {
  for (const end = performance.now() + 30000; !done(); await new Promise((r) => setTimeout(r, 10))) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}

// The shell becomes `sleep`, which collects no child. The child, in a group of its own, is killed only after that, since
// a shell may collect it. The parent ends with the test, and the system then collects the child.
export async function uncollected(t) {
  const shell = spawn('sh', ['-c', 'setsid sleep 300 & echo $!; exec sleep 300'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const exit = once(shell, 'exit');
  let pid;
  t.after(async () => {
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* already collected */ } }
    shell.kill('SIGKILL');
    await exit;
  });
  pid = Number((await once(shell.stdout, 'data'))[0]);
  await until(() => sleeps(shell.pid) && sleeps(pid), 'both processes to start');
  process.kill(pid, 'SIGKILL');
  await until(() => / Z /.test(stat(pid)), 'the child to end');
  return { pid, parent: shell.pid };
}
