import fs from 'node:fs';
import path from 'node:path';

// Git for Windows locates its installation relative to git.exe. Keep it in place.
export function noHbPath(dir, { resolver = true, windows = process.platform === 'win32',
  search = (process.env.PATH ?? '').split(path.delimiter) } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const dirs = [dir];
  const names = ['git'];
  if (resolver) names.push(windows ? 'where' : 'which');
  for (const name of names) {
    const exe = windows ? `${name}.exe` : name;
    const found = search.filter(Boolean).map(d => path.resolve(d, exe)).find(f => fs.statSync(f, { throwIfNoEntry: false })?.isFile());
    if (!found) throw new Error(`${name} is not on PATH for this test`);
    if (windows && name === 'git') {
      const bin = path.dirname(found);
      if (fs.realpathSync(dir) === fs.realpathSync(bin)) throw new Error('Git installation cannot be scratch');
      const exposed = fs.readdirSync(bin).find(file => /^(hb|claude|codex|pi|gemini|jev|deepseek|archon|node)(\.|$)/i.test(file));
      if (exposed) throw new Error(`Git directory exposes ${exposed}`);
      dirs.push(bin);
      continue;
    }
    const to = path.join(dir, exe);
    if (fs.existsSync(to)) continue;
    try { fs.symlinkSync(found, to); } catch { fs.copyFileSync(found, to); }
  }
  return dirs.join(windows ? ';' : ':');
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
