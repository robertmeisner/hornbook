// Runs fn while every `git cat-file --batch` answer of this process may hold at most `limit` bytes, as run's own limit
// does for a very large answer: a test needs no large history to reach it.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

export function withAnswerLimit(limit, fn) {
  const original = cp.spawnSync;
  cp.spawnSync = function (command, args, options) {
    const reads = command === 'git' && args[0] === 'cat-file' && args[1] === '--batch';
    return original.call(this, command, args, reads ? { ...options, maxBuffer: Math.min(limit, options.maxBuffer) } : options);
  };
  syncBuiltinESMExports();
  try { return fn(); } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
}
