// A stand-in for `git` as a shell script, for tests of a git that breaks off or refuses. POSIX only: skip such a test on
// Windows. `body` runs first and may exit, print or end itself; every call it lets pass goes to the real git ("$REAL").
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';

// Returns the PATH that finds the stand-in before the real git.
export function gitStandIn(body) {
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
  const bin = fs.mkdtempSync(path.join(TEST_TMP, 'hb-fake-git-'));
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nREAL=${JSON.stringify(real)}\n${body}\nexec "$REAL" "$@"\n`, { mode: 0o755 });
  return `${bin}${path.delimiter}${process.env.PATH}`;
}
