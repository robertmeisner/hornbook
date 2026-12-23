// Counts git processes: `node --import <file URL of this file> task.mjs ...` (Bun: `--preload <this file>`) with HB_TEST_GIT_LOG naming a file
// appends one JSON line per git process ({ args, status, ms, pid, cwd }: pid is the process that started git, cwd its
// folder, DH-2324). Without it, and when node --test loads this file, it does nothing.
import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltins } from './runtime-fakes.cjs';

const log = process.env.HB_TEST_GIT_LOG;
// HB_TEST_GIT_HOLD names a git command: once one fails, this process waits until the file HB_TEST_GIT_RELEASE exists, so
// a test acts on the failure before the program retries (DH-224). The 60 s limit only turns a missing release into a run.
const hold = process.env.HB_TEST_GIT_HOLD;
const release = process.env.HB_TEST_GIT_RELEASE;
const waitForRelease = () => {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  for (const end = performance.now() + 60000; !fs.existsSync(release) && performance.now() < end;) Atomics.wait(cell, 0, 0, 10);
};
// HB_TEST_GIT_FAIL_ONCE names a git command and HB_TEST_GIT_FAIL_ERR its stderr: the first such git process is not run
// and answers exit 128 with that stderr, as a lost connection does (DH-1495). HB_TEST_GIT_FAIL_RESULT, JSON, replaces
// fields of that answer, such as the signal that ended git or the error of a start that failed (DH-2638).
let failOnce = process.env.HB_TEST_GIT_FAIL_ONCE;
const failErr = process.env.HB_TEST_GIT_FAIL_ERR ?? '';
const failResult = JSON.parse(process.env.HB_TEST_GIT_FAIL_RESULT ?? '{}');
if (log) {
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    const start = performance.now();
    const fake = command === 'git' && failOnce && args[0] === failOnce;
    if (fake) failOnce = undefined;
    const text = (t) => (options?.encoding && options.encoding !== 'buffer' ? t : Buffer.from(t));
    const res = fake ? { pid: 0, status: 128, signal: null, stdout: text(''), stderr: text(`${failErr}\n`), output: [null, text(''), text(`${failErr}\n`)], ...failResult }
      : original.call(this, command, args, options);
    if (command === 'git') fs.appendFileSync(log, `${JSON.stringify({ args, status: res.status, ms: Math.round(performance.now() - start), pid: process.pid, cwd: options?.cwd ?? process.cwd() })}\n`);
    if (command === 'git' && hold && args[0] === hold && res.status !== 0) waitForRelease();
    return res;
  };
  syncBuiltins();
}
