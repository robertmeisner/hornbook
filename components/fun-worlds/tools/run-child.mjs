// run-child.mjs: starts a program for the check and waits for it. A world that hangs must not go on when nobody waits for it any more, so the program ends
// with the check, also when the check itself is ended from outside, and at its limit of time.
import { spawn } from 'node:child_process';

const TAIL = 1 << 20;                                               // of a program that never stops talking only the end counts
/** options: as for spawn; timeout: milliseconds; input: what it reads. Answers { code, stdout, stderr, late }; late: it was ended at the limit. */
export function runChild(file, args, { input = '', ...options } = {}) {
  return new Promise((ok) => {
    const child = spawn(file, args, { ...options, killSignal: 'SIGKILL', windowsHide: true }), told = { stdout: '', stderr: '' };
    const ends = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => [signal, () => { child.kill('SIGKILL'); process.kill(process.pid, signal); }]);
    for (const [signal, end] of ends) process.once(signal, end);     // once: the second time it ends the check, as if nobody had listened
    const done = (code) => { for (const [signal, end] of ends) process.off(signal, end); ok({ code, ...told, late: child.killed }); };
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (text) => { told[name] = (told[name] + text).slice(-TAIL); });
    child.on('error', (error) => { told.stderr += error; done(null); }).on('close', done);
    child.stdin.on('error', () => {}).end(input);                    // it may end before it has read all
  });
}
