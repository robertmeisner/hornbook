import fs from 'node:fs';
import path from 'node:path';
import runtime from './runtime-fakes.cjs';

const windows = process.platform === 'win32';
const git = (process.env.PATH ?? '').split(path.delimiter).find(dir =>
  path.isAbsolute(dir) && fs.existsSync(path.join(dir, windows ? 'git.exe' : 'git')));

// A compiled Linux hb cannot load Node preloads. Give it only the fixture tools and these local utilities.
export function executableBin(bin) {
  fs.symlinkSync(runtime.nodeProgram(), path.join(bin, 'node'));
  fs.symlinkSync(path.join(git, 'git'), path.join(bin, 'git'));
  fs.symlinkSync('/usr/bin/which', path.join(bin, 'which'));
}

// Only tagged calls are redirected. CLI children (including the nested resume probe) load the same dispatch.
export function fixtureEnv(bin, programs, base = process.env) {
  const env = { ...base };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  if (!programs) return { ...env, PATH: bin };
  env.PATH = [bin, git, windows ? path.join(process.env.SystemRoot, 'System32') : '/usr/bin'].filter(Boolean).join(path.delimiter);
  return { ...env, ...runtime.preloadEnv(import.meta.filename, env), HB_FIXTURE_PROGRAMS: JSON.stringify(programs) };
}

const child = process.getBuiltinModule('node:child_process');
const original = child.spawnSync;
child.spawnSync = function (file, args, options) {
  const env = options?.env ?? process.env;
  if (env.HB_FIXTURE_PROGRAMS) {
    const programs = JSON.parse(env.HB_FIXTURE_PROGRAMS);
    const lookup = file === (windows ? 'where' : 'which') && args.length === 1;
    const name = lookup ? args[0] : file;
    if (Object.hasOwn(programs, name)) {
      const script = programs[name];
      if (lookup) {
        return original(runtime.nodeProgram(), ['-e',
          "if (!require('node:fs').existsSync(process.argv[1])) process.exit(1); console.log(process.argv[1])",
          script], { ...options, windowsHide: true });
      }
      if (!fs.existsSync(script)) return original(script, args, { ...options, windowsHide: true });
      return original(runtime.nodeProgram(), [script, ...args], { ...options, windowsHide: true });
    }
  }
  return original(file, args, options);
};
runtime.syncBuiltins();
