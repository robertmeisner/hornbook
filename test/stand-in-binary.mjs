// Places the stand-in Archon (this process's Node executable, 126 MB) for a fixture: a hardlink to the one installed copy,
// and a real copy with the same permission bits only where the filesystem refuses a link (DH-1238). A hardlink shares the
// inode, so a test must never write to, chmod or truncate a placed stand-in; one that changes bytes makes its own copy.
import fs from 'node:fs';
import path from 'node:path';

// `source` and `link` exist so a test reaches the copy fallback without writing a second 126 MB file.
export function placeStandIn(dest, { source = process.execPath, link = fs.linkSync } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { force: true });
  try {
    link(source, dest);
  } catch {
    fs.copyFileSync(source, dest);
    fs.chmodSync(dest, fs.statSync(source).mode & 0o7777);
  }
  return dest;
}
