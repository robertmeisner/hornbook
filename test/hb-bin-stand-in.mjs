// Stands a compiled hb in for `node bin/hb.mjs` (DH-982's preload, DH-1112): loaded with --import, a start of
// process.execPath whose first argument is this checkout's bin/hb.mjs (resolved against the start's cwd, compared by real
// path) becomes a start of the binary named by HB_TEST_BIN with the other arguments. The binary carries this checkout's
// files and identity, so a start of any other bin/hb.mjs (a changed copy, an older clone, a release host) runs under Node
// as in npm test (DH-1119). Every other start is untouched. With HB_TEST_BIN_LOG set, each rewritten start and its exit
// status (and, for spawnSync, the first error line of stderr) is appended there as one JSON line, and so is each start of
// another bin/hb.mjs, marked `node: true`.
// Run as a script (npm run test:bin [-- files]) it puts itself on NODE_OPTIONS and runs the suite with those arguments.
// A rewritten start gets a proxy that refuses every connection but to this machine: Bun ignores the Node --require
// fetch fakes some tests use, and the task permits no download outside the build step, so the binary reaches no network.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
const BIN = process.env.HB_TEST_BIN;
const LOG = process.env.HB_TEST_BIN_LOG;

if (path.resolve(process.argv[1] ?? '') === HERE) {
  if (!BIN || !fs.statSync(BIN, { throwIfNoEntry: false })?.isFile()) {
    console.error(`test:bin: HB_TEST_BIN must name the compiled hb (node scripts/build-hb-binary.mjs builds it), not ${BIN ? `"${BIN}"` : 'nothing'}`);
    process.exit(1);
  }
  const env = { ...process.env, HB_TEST_BIN: path.resolve(BIN), NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(HERE).href}`].filter(Boolean).join(' ') };
  const r = cp.spawnSync(process.execPath, [path.join(path.dirname(HERE), 'run-suite.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', env, windowsHide: true });
  process.exit(r.status ?? 1);
}

const log = (o) => LOG && fs.appendFileSync(LOG, JSON.stringify({ in: (process.argv[1] ?? '-e').split(/[\\/]/).pop(), ...o }) + '\n');
const real = (file) => { try { return fs.realpathSync(file); } catch { return null; } };
const OWN = real(path.join(path.dirname(HERE), '..', 'bin', 'hb.mjs'));
const isHb = (file, args, options) => {
  if (file !== process.execPath || !Array.isArray(args) || typeof args[0] !== 'string' || !/(^|\W)bin\Whb\.mjs$/.test(args[0])) return false;
  const cwd = options?.cwd instanceof URL ? fileURLToPath(options.cwd) : (options?.cwd ?? process.cwd());
  if (real(path.resolve(String(cwd), args[0])) === OWN) return true;
  log({ fn: 'start', args: args.slice(0, 3).join(' '), node: true });
  return false;
};
// Logs a rewritten start: a spawnSync's exit status and first error line now, a spawn's exit status when it closes.
const logged = (fn, args, r) => {
  const at = { fn, args: args.slice(0, 3).join(' ') };
  if (fn === 'spawnSync') log({ ...at, status: r.status, signal: r.signal, err: String(r.stderr ?? '').split('\n').find((l) => /ENOENT|Error|hb:/.test(l)) ?? '' });
  else if (fn === 'spawn') r.on('close', (status, signal) => log({ ...at, status, signal }));
  return r;
};
const NO_NETWORK = { HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9', NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1' };
const guarded = (options) => ({ ...options, env: { ...(options?.env ?? process.env), ...NO_NETWORK } });
// Each patch forwards its own parameters, as test/windows-hidden.test.mjs requires, after a rewrite of an hb start.
const rewrite = (file, args, options) => (isHb(file, args, options) ? [BIN, args.slice(1), guarded(options), true] : [file, args, options, false]);
// The arguments the execFile patch hands Node. Only an hb start (args an array) is rewritten, so only there does a callback in
// the options slot move; any other form, such as exec's execFile(file, options, callback), reaches Node as it came.
export function execFileArgs(file, args, options, callback) {
  if (!isHb(file, args, typeof options === 'function' ? undefined : options)) return [file, args, options, callback];
  if (typeof options === 'function') [options, callback] = [undefined, options];
  return [...rewrite(file, args, options).slice(0, 3), callback];
}
if (BIN) {
  const originalSpawn = cp.spawn;
  cp.spawn = function spawn(file, args, options) {
    let hb;
    [file, args, options, hb] = rewrite(file, args, options);
    const r = originalSpawn.call(this, file, args, options);
    return hb ? logged('spawn', args, r) : r;
  };
  const originalSpawnSync = cp.spawnSync;
  cp.spawnSync = function spawnSync(file, args, options) {
    let hb;
    [file, args, options, hb] = rewrite(file, args, options);
    const r = originalSpawnSync.call(this, file, args, options);
    return hb ? logged('spawnSync', args, r) : r;
  };
  const originalExecFile = cp.execFile;
  cp.execFile = function execFile(file, args, options, callback) {
    [file, args, options, callback] = execFileArgs(file, args, options, callback);
    return originalExecFile.call(this, file, args, options, callback);
  };
  const originalExecFileSync = cp.execFileSync;
  cp.execFileSync = function execFileSync(file, args, options) {
    [file, args, options] = rewrite(file, args, options);
    return originalExecFileSync.call(this, file, args, options);
  };
  syncBuiltinESMExports();
}
