// Counts git processes: `node --import <file URL of this file> task.mjs ...` with HB_TEST_GIT_LOG naming a file
// appends one JSON line per git process. Without it, and when node --test loads this file, it does nothing.
import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const log = process.env.HB_TEST_GIT_LOG;
if (log) {
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    const start = performance.now();
    const res = original.call(this, command, args, options);
    if (command === 'git') fs.appendFileSync(log, `${JSON.stringify({ args, status: res.status, ms: Math.round(performance.now() - start) })}\n`);
    return res;
  };
  syncBuiltinESMExports();
}
