import { execFileSync } from 'node:child_process';

// The Git release from `git --version` as "2.56.0", or null when it cannot be read or recognised.
export function gitVersion() {
  try {
    return execFileSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).match(/\bgit version (\d+(?:\.\d+)+)/)?.[1] ?? null;
  } catch {
    return null;
  }
}
