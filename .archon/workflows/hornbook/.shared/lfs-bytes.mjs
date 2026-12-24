// DH-1560: the Git LFS content materialized in a worktree, counted from the files themselves: regular files the index marks
// filter=lfs that are not pointer text. The LFS and Git object stores are never read, so this is no transfer size.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const POINTER = 'version https://git-lfs.github.com/spec/v1';

// The text of a pointer file, else null. Only a file under 1024 bytes can be one, so only such small files are read.
export function pointerText(file, size) {
  const text = size < 1024 ? fs.readFileSync(file, 'utf8') : '';
  return text.startsWith(POINTER) ? text : null;
}

// { files, bytes }, or null when git cannot list the files.
export function workspaceLfs(cwd) {
  const listed = spawnSync('git', ['ls-files', '-z', '--', ':(attr:filter=lfs)'], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (listed.status !== 0) return null;
  let files = 0, bytes = 0;
  for (const name of listed.stdout.split('\0').filter(Boolean)) {
    const file = path.join(cwd, name);
    let stat;
    try { stat = fs.lstatSync(file); } catch { continue; } // missing: deleted or not checked out
    if (!stat.isFile()) continue;
    if (pointerText(file, stat.size)) continue;
    files++;
    bytes += stat.size;
  }
  return { files, bytes };
}
