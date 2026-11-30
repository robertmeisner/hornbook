// A PATH folder holding only git and the command resolver (which, or where on Windows) and no hb, so a test that sets
// it does not depend on an hb this machine has on its PATH.
import fs from 'node:fs';
import path from 'node:path';

export function noHbPath(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['git', process.platform === 'win32' ? 'where' : 'which']) {
    const exe = process.platform === 'win32' ? `${name}.exe` : name;
    const found = (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, exe)).find((f) => fs.existsSync(f));
    if (!found) throw new Error(`${name} is not on PATH for this test`);
    const to = path.join(dir, exe);
    if (fs.existsSync(to)) continue;
    try { fs.symlinkSync(found, to); } catch { fs.copyFileSync(found, to); }
  }
  return dir;
}

// A Node that starts bin/hb.mjs as Node even under `npm run test:bin`: that runner rewrites a start of process.execPath
// with this checkout's bin/hb.mjs into the compiled binary, which is not a clone run by path. A second path to the same
// Node (a link in `dir`) bypasses the rewrite, so the fixture sees a by-path start (DH-1140).
export function nodeByPath(dir, node = process.execPath) {
  if (!process.env.HB_TEST_BIN) return node;
  const link = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node-by-path');
  try {
    if (!fs.existsSync(link)) fs.symlinkSync(node, link);
    return link;
  } catch { return node; }
}
