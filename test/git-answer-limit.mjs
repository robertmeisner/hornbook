// Runs fn while every answer of `git <call>` in this process may hold at most `limit` bytes, as run's own limit does for
// a very large answer: a test needs no large history to reach it. A larger answer is cut off the way spawnSync does it.
// With `exits0` git ends with status 0 all the same, as it does when it has written everything just before node ends it.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

export function withAnswerLimit(limit, fn, { call = ['cat-file', '--batch'], exits0 = false } = {}) {
  const original = cp.spawnSync;
  cp.spawnSync = function (command, args, options) {
    const res = original.call(this, command, args, options);
    if (command !== 'git' || !call.every((word, i) => args[i] === word) || Buffer.byteLength(res.stdout) <= limit) return res;
    const cut = Buffer.from(res.stdout).subarray(0, limit);
    const error = Object.assign(new Error('spawnSync git ENOBUFS'), { code: 'ENOBUFS', syscall: 'spawnSync git' });
    return { ...res, error, status: exits0 ? 0 : null, signal: exits0 ? null : 'SIGTERM', stdout: typeof res.stdout === 'string' ? cut.toString() : cut };
  };
  syncBuiltinESMExports();
  try { return fn(); } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
}
