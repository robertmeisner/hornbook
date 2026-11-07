// DH-169: the number a test gives for a process that has ended. It is never a real pid: another program can take a freed pid
// within seconds. installDeadPid() makes the liveness check that gone() in src/archon.mjs makes on it answer ESRCH.
// shortcut: the caller is recognised by its stack line, so a rename or move of gone() stops the simulation (the tests then
// use the real OS answer, which is ESRCH on Windows too), upgrade: if gone() takes its check as an injected function.
export const DEAD_PID = 2147483647;
const CALLER = /^\s+at gone \(.*[\\/]src[\\/]archon\.mjs:\d+:\d+\)/;

export function installDeadPid() {
  if (DEAD_PID === process.pid) throw new Error('DEAD_PID is this process: pick another number');
  const real = process.kill;
  process.kill = function kill(...args) {
    // Line 0 is the message, line 1 this function, line 2 its caller.
    if (args[0] === DEAD_PID && CALLER.test(new Error().stack.split('\n')[2] ?? '')) {
      throw Object.assign(new Error(`kill ESRCH ${DEAD_PID} (simulated: no process has this pid)`), { code: 'ESRCH', simulated: true });
    }
    return real.apply(this, args);
  };
  return () => { process.kill = real; };
}
