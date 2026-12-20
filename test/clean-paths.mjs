import path from 'node:path';
import { git } from './backlog-helpers.mjs';

export function registeredPaths(project) {
  return git(project, 'worktree', 'list', '--porcelain').split(/\r?\n/)
    .filter(line => line.startsWith('worktree ')).map(line => path.normalize(line.slice(9)));
}

export const esc = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
