import { execFileSync } from 'node:child_process';

export function historicalRevision(cwd, { original }) {
  return execFileSync('git', ['rev-parse', original], { cwd, encoding: 'utf8' }).trim();
}
