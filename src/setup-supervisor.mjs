// The host waits for this process, which owns and ends the setup's process tree on timeout.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { DETACHED, endTree, whenReady } from '../components/backlog/lib/process-tree.mjs';

// Bun's switch (DH-1112) was for this script only: a Bun-compiled program the setup command starts must not inherit it.
delete process.env.BUN_BE_BUN;
const [resultFile, milliseconds, ...command] = process.argv.slice(2);
const child = spawn(command[0], command.slice(1), { stdio: 'inherit', detached: DETACHED, windowsHide: true });
let finished = false;
let timedOut = false;
let cancelReady = () => {};
let timer;
const finish = (status, cleanupConfirmed = true) => {
  if (finished) return;
  finished = true;
  cancelReady();
  clearTimeout(timer);
  fs.writeFileSync(resultFile, JSON.stringify({ status: status ?? 1, timedOut, cleanupConfirmed }));
};
child.on('error', () => finish(1));
child.on('exit', (status) => { if (!timedOut) finish(status); });
cancelReady = whenReady(process.env.HB_TEST_SETUP_READY_FILE, () => {
  timer = setTimeout(async () => {
    timedOut = true;
    let treeEnded = true;
    if (process.platform === 'win32') {
      const killed = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
      treeEnded = killed.status === 0;
    } else await endTree(child, { graceMs: 0 });
    if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => {
      const deadline = setTimeout(resolve, 5000);
      child.once('exit', () => { clearTimeout(deadline); resolve(); });
    });
    finish(1, treeEnded && (child.exitCode !== null || child.signalCode !== null));
    if (child.exitCode === null && child.signalCode === null) process.exit(1);
  }, Number(milliseconds));
});
