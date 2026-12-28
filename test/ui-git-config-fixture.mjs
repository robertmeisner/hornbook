import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';

// Git for Windows rejects Node's null device as a config file. Give Unix Git a file it rejects too.
export function rejectedGitConfig(t) {
  const file = path.join(TEST_TMP, 'invalid.gitconfig');
  fs.writeFileSync(file, '[broken\n');
  if (process.platform !== 'win32') {
    const original = Object.getOwnPropertyDescriptor(os, 'devNull');
    t.after(() => {
      Object.defineProperty(os, 'devNull', original);
      syncBuiltinESMExports();
    });
    Object.defineProperty(os, 'devNull', { value: file });
    syncBuiltinESMExports();
  }
  return file;
}
