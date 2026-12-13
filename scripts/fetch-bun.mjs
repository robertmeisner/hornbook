// Repository-local fetch of a verified Bun (DH-1910); it is not part of the shipped package.
//   node scripts/fetch-bun.mjs
// Run on Linux x64. It fetches Bun 1.4.5 (npm package @oven/bun-linux-x64) into a new hb-bun- folder under the system
// temporary folder, with npm's and Bun's caches inside it, checks the tarball's sha512 against the registry's
// dist.integrity and the version Bun prints, and prints the Bun binary's path alone on stdout (its other lines go to
// stderr), so HB_TEST_BUN=$(node scripts/fetch-bun.mjs) works. The folder stays until the caller removes it; on failure it
// is removed here. Exit 0 when Bun is ready, 1 otherwise. scripts/build-hb-binary.mjs uses fetchBun too.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUN = '1.4.5';
const PACKAGE = `@oven/bun-linux-x64@${BUN}`;

export function exec(cmd, args, opts) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...opts, windowsHide: true });
  if (r.error || r.status !== 0) throw new Error(`${path.basename(cmd)} ${args.slice(0, 2).join(' ')} failed: ${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)}`);
  return r.stdout;
}

// The verified Bun in a new hb-bun- folder: { dir, bun, env }, env holding the folder's caches and TMPDIR for later Bun
// commands. The caller removes dir; a failure here removes it before it throws.
export function fetchBun({ log = console.log } = {}) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error(`Bun is fetched on Linux x64, not ${process.platform}-${process.arch}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-bun-'));
  try {
    log(`temporary folder: ${dir}`);
    const env = { ...process.env, npm_config_cache: path.join(dir, 'npm-cache'), BUN_INSTALL_CACHE_DIR: path.join(dir, 'bun-cache'), TMPDIR: dir };
    const integrity = JSON.parse(exec('npm', ['view', PACKAGE, 'dist.integrity', '--json'], { env }));
    const [{ filename }] = JSON.parse(exec('npm', ['pack', PACKAGE, '--pack-destination', dir, '--json'], { env, cwd: dir }));
    const tarball = path.join(dir, path.basename(filename));
    const actual = `sha512-${createHash('sha512').update(fs.readFileSync(tarball)).digest('base64')}`;
    if (actual !== integrity) throw new Error(`${PACKAGE}: the tarball's ${actual} is not the registry's ${integrity}`);
    log(`${PACKAGE}: ${fs.statSync(tarball).size} bytes, ${integrity}`);
    fs.mkdirSync(path.join(dir, 'bun'));
    exec('tar', ['-xzf', tarball, '-C', path.join(dir, 'bun'), '--strip-components=1']);
    fs.rmSync(tarball);
    const bun = path.join(dir, 'bun', 'bin', 'bun');
    const version = exec(bun, ['--version'], { env }).trim();
    if (version !== BUN) throw new Error(`bun --version printed ${version}, not ${BUN}`);
    return { dir, bun, env };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { dir, bun } = fetchBun({ log: (line) => console.error(line) });
    console.error(`remove ${dir} when done`);
    console.log(bun);
  } catch (e) {
    console.error(`fetch-bun: ${e.message}`);
    process.exitCode = 1;
  }
}
