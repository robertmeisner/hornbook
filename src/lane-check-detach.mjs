import { fork } from 'node:child_process';
import { laneCheck, laneCheckRequest } from './lane.mjs';
import { isMain } from './util.mjs';

// Before it answers, the background process reads the integration branch and the backlog from the remote and compares every
// task of the batch, so the limit is as generous as a launch's; a process that exits or reports an error ends the wait at once.
const STARTUP_MS = 300000;

export async function startLaneCheck(project) {
  const { lane, head, generation } = laneCheckRequest(project);
  let child, timer;
  try {
    child = fork(import.meta.filename, [project, lane, head, generation], {
      detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child.unref();
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('lane check startup timed out, outcome unknown')), STARTUP_MS);
      child.once('error', reject);
      child.once('exit', (code, signal) => reject(new Error(`lane check exited before acknowledgement (${signal ?? code})`)));
      child.once('message', result => result.error ? reject(new Error(result.error)) : resolve(result));
    });
  } catch (e) {
    throw new Error(`${e.message}. Check hb lane status before retrying`);
  } finally {
    clearTimeout(timer);
    if (child?.connected) child.disconnect();
  }
}

if (process.send && isMain(import.meta.url)) {
  const [, , project, lane, head, generation] = process.argv;
  // A launcher that times out can disconnect while admission is still running.
  const reply = result => {
    try { process.send(result, () => {}); } catch { /* launcher already gone */ }
  };
  try {
    const started = () => reply({ ok: true, started: true, lane, head, pid: process.pid,
      lines: [`lane check started on ${head} (pid ${process.pid}). Wait for its end with hb watch --as <you>; hb lane status shows where it stands`] });
    const result = laneCheck(project, { lane, head, generation, started });
    if (result.reused) reply(result);
  } catch (e) {
    reply({ error: e.message });
    process.exitCode = 1;
  }
}
