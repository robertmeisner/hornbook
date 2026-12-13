// Repository-local build of a Bun-compiled hb (DH-1112); it is not part of the shipped package.
//   node scripts/build-hb-binary.mjs [--target linux-x64 | windows-x64]
// Run on Linux x64 from a checkout. It fetches Bun 1.4.5 (npm package @oven/bun-linux-x64) into a new hb-bun- folder under
// the system temporary folder, with npm's and Bun's caches inside it, checks the tarball's sha512 against the registry's
// dist.integrity and the version Bun prints (fetchBun in scripts/fetch-bun.mjs, shared with the Bun test runner), records
// this checkout's hb identity (computed here with Node) in the binary, and compiles bin/hb.mjs to hb-linux-x64, or
// hb-windows-x64.exe (Bun then downloads its Windows runtime into the same folder), at the checkout root. It
// prints the folder, the binary's path and its size, and removes the folder at the end, also on failure. Exit 0 when the
// binary is built, 1 otherwise. The binary reads hb's other files beside it.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { builderIdentity, builderRoot } from '../src/identity.mjs';
import { evidenceCodeHash } from '../src/metrics.mjs';
import { exec, fetchBun } from './fetch-bun.mjs';

// Bun's --target for each (none: this host's own runtime) and the binary's name.
const TARGETS = { 'linux-x64': [null, 'hb-linux-x64'], 'windows-x64': ['bun-windows-x64', 'hb-windows-x64.exe'] };

let tmp;
try {
  const { values } = parseArgs({ options: { target: { type: 'string', default: 'linux-x64' } } });
  const target = TARGETS[values.target];
  if (!target) throw new Error(`--target must be one of ${Object.keys(TARGETS).join(', ')}`);
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error(`the build runs on Linux x64, not ${process.platform}-${process.arch}`);
  const fetched = fetchBun();
  tmp = fetched.dir;
  const { bun, env } = fetched;
  const out = path.join(builderRoot, target[1]);
  // The identity of the source compiled here; a compiled hb reports it instead of hashing the files beside it.
  const define = `HB_BUILT_IDENTITY=${JSON.stringify(builderIdentity())}`;
  const metrics = `HB_METRICS_HASH=${JSON.stringify(evidenceCodeHash())}`;
  process.stdout.write(exec(bun, ['build', '--compile', ...(target[0] ? [`--target=${target[0]}`] : []), 'bin/hb.mjs', '--outfile', out, '--define', define, '--define', metrics], { env, cwd: builderRoot }));
  console.log(`${out}: ${fs.statSync(out).size} bytes`);
} catch (e) {
  console.error(`build-hb-binary: ${e.message}`);
  process.exitCode = 1;
} finally {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
}
