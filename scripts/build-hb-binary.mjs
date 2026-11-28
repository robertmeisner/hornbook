// Repository-local build of a Bun-compiled hb (DH-1112); it is not part of the shipped package.
//   node scripts/build-hb-binary.mjs [--target linux-x64 | windows-x64]
// Run on Linux x64 from a checkout. It fetches Bun 1.4.2 (npm package @oven/bun-linux-x64) into a new hb-bun- folder under
// the system temporary folder, with npm's and Bun's caches inside it, checks the tarball's sha512 against the registry's
// dist.integrity and the version Bun prints, records this checkout's hb identity (computed here with Node) in the binary,
// and compiles bin/hb.mjs to hb-linux-x64, or hb-windows-x64.exe (Bun then downloads its Windows runtime into the same
// folder), at the checkout root. It prints the folder, the binary's path and its size, and removes the folder at the end,
// also on failure. Exit 0 when the binary is built, 1 otherwise. The binary reads hb's other files beside it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { builderIdentity, builderRoot } from '../src/identity.mjs';

const BUN = '1.4.2';
const PACKAGE = `@oven/bun-linux-x64@${BUN}`;
// Bun's --target for each (none: this host's own runtime) and the binary's name.
const TARGETS = { 'linux-x64': [null, 'hb-linux-x64'], 'windows-x64': ['bun-windows-x64', 'hb-windows-x64.exe'] };

function exec(cmd, args, opts) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...opts, windowsHide: true });
  if (r.error || r.status !== 0) throw new Error(`${path.basename(cmd)} ${args.slice(0, 2).join(' ')} failed: ${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)}`);
  return r.stdout;
}

let tmp;
try {
  const { values } = parseArgs({ options: { target: { type: 'string', default: 'linux-x64' } } });
  const target = TARGETS[values.target];
  if (!target) throw new Error(`--target must be one of ${Object.keys(TARGETS).join(', ')}`);
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error(`the build runs on Linux x64, not ${process.platform}-${process.arch}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-bun-'));
  console.log(`temporary folder: ${tmp}`);
  const env = { ...process.env, npm_config_cache: path.join(tmp, 'npm-cache'), BUN_INSTALL_CACHE_DIR: path.join(tmp, 'bun-cache'), TMPDIR: tmp };
  const integrity = JSON.parse(exec('npm', ['view', PACKAGE, 'dist.integrity', '--json'], { env }));
  const [{ filename }] = JSON.parse(exec('npm', ['pack', PACKAGE, '--pack-destination', tmp, '--json'], { env, cwd: tmp }));
  const tarball = path.join(tmp, path.basename(filename));
  const actual = `sha512-${createHash('sha512').update(fs.readFileSync(tarball)).digest('base64')}`;
  if (actual !== integrity) throw new Error(`${PACKAGE}: the tarball's ${actual} is not the registry's ${integrity}`);
  console.log(`${PACKAGE}: ${fs.statSync(tarball).size} bytes, ${integrity}`);
  fs.mkdirSync(path.join(tmp, 'bun'));
  exec('tar', ['-xzf', tarball, '-C', path.join(tmp, 'bun'), '--strip-components=1']);
  const bun = path.join(tmp, 'bun', 'bin', 'bun');
  const version = exec(bun, ['--version'], { env }).trim();
  if (version !== BUN) throw new Error(`bun --version printed ${version}, not ${BUN}`);
  const out = path.join(builderRoot, target[1]);
  // The identity of the source compiled here; a compiled hb reports it instead of hashing the files beside it.
  const define = `HB_BUILT_IDENTITY=${JSON.stringify(builderIdentity())}`;
  process.stdout.write(exec(bun, ['build', '--compile', ...(target[0] ? [`--target=${target[0]}`] : []), 'bin/hb.mjs', '--outfile', out, '--define', define], { env, cwd: builderRoot }));
  console.log(`${out}: ${fs.statSync(out).size} bytes`);
} catch (e) {
  console.error(`build-hb-binary: ${e.message}`);
  process.exitCode = 1;
} finally {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
}
