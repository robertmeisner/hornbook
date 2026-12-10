// Places the stand-in Archon (this process's Node executable, 126 MB) for a fixture: a hardlink to the one installed copy,
// and where the filesystem refuses that link (DH-1238; a test root in /dev/shm, DH-1726) a hardlink to one copy of the binary
// kept under the test root, so a whole test file costs one copy, not one per stand-in. Only where that link fails too is the
// binary copied for the one stand-in. A hardlink shares the inode, so a test must never write to, chmod or truncate a placed
// stand-in; one that changes bytes makes its own copy.
import fs from 'node:fs';
import path from 'node:path';
import { STAND_INS, standInKey } from './test-root.mjs';

const copyWithMode = (source, dest) => {
  fs.copyFileSync(source, dest);
  fs.chmodSync(dest, fs.statSync(source).mode & 0o7777);
};

// The copy of source under root, made once: it is written under a temporary name and renamed into place, so a process
// running beside this one never links a partial file.
export function sharedCopy(source, root) {
  const dir = path.join(root, STAND_INS);
  const copy = path.join(dir, standInKey(source));
  if (!fs.existsSync(copy)) {
    fs.mkdirSync(dir, { recursive: true });
    const temp = `${copy}.${process.pid}.tmp`;
    copyWithMode(source, temp);
    fs.renameSync(temp, copy);
  }
  return copy;
}

// `source`, `link` and `root` exist so a test reaches the copy fallbacks without writing a second 126 MB file.
export function placeStandIn(dest, { source = process.execPath, link = fs.linkSync, root = process.env.HB_TEST_TMP } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { force: true });
  try {
    link(source, dest);
    return dest;
  } catch {}
  if (root) {
    try {
      link(sharedCopy(source, root), dest);
      return dest;
    } catch {}
  }
  copyWithMode(source, dest);
  return dest;
}
