// DH-2993: removes a test's own folder. The program a test started can hold the folder for a moment after it ended, on
// Windows above all, so a held folder is tried again. What happens to a folder that is still held is the caller's choice:
// - tidying up, when a case, a hook or a file ends (the default): it never throws, because an error thrown in a finally
//   block would replace the assertion that failed;
// - a step, `{ step: true }`, whose result the next step needs: it throws the error (DH-2996).
// test/temp-root.mjs imports this file, so it imports no helper.
import fs from 'node:fs';

const HELD = ['EPERM', 'EBUSY', 'ENOTEMPTY'];
const TRIES = 30, PAUSE_MS = 100; // about three seconds in all

// True for a folder that Windows still holds: one line names it, and the test keeps its own result (DH-2918).
export function leftOnWindows(folder, error) {
  if (process.platform !== 'win32' || !HELD.includes(error.code)) return false;
  process.stderr.write(`cannot remove the temporary folder ${folder}: ${error.code}\n`);
  return true;
}

let failed = false;
const failFile = () => { if (failed) process.exitCode ||= 1; };
process.on('exit', failFile); // a case can reset process.exitCode after the failure

export function removeFolder(folder, { step = false } = {}) {
  for (let tries = 1; ; tries++) {
    try { return fs.rmSync(folder, { recursive: true, force: true }); } catch (error) {
      if (HELD.includes(error.code) && tries < TRIES) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS);
        continue;
      }
      if (step) throw error;
      if (leftOnWindows(folder, error)) return;
      process.stderr.write(`${error.stack}\n`);
      failed = true;
      return failFile(); // at once too: an exit handler that calls this can run after the listener above
    }
  }
}
