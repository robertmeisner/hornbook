// Runs fn while every answer of `git <call>` in this process may hold at most `limit` bytes, as run's own limit does for
// a very large answer: a test needs no large history to reach it. With `exits0` git ends with status 0 in spite of the
// limit, as it does when it has written everything just before node ends it.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

export function withAnswerLimit(limit, fn, { call = ['cat-file', '--batch'], exits0 = false } = {}) {
  const original = cp.spawnSync;
  cp.spawnSync = function (command, args, options) {
    const reads = command === 'git' && call.every((word, i) => args[i] === word);
    const res = original.call(this, command, args, reads ? { ...options, maxBuffer: Math.min(limit, options.maxBuffer) } : options);
    return reads && exits0 && res.error ? { ...res, status: 0, signal: null } : res;
  };
  syncBuiltinESMExports();
  try { return fn(); } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
}
