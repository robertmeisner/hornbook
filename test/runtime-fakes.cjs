// How a test's fake reaches the code under test under both Node and Bun (DH-1912). CommonJS, so a test's own preload
// file can require it as well as a test import it.
const { syncBuiltinESMExports } = require('node:module');
const { pathToFileURL } = require('node:url');

const BUN = Boolean(process.versions.bun);
// The built-ins tests patch. Read by name with process.getBuiltinModule: this file starts no process, and the windowsHide
// scan in test/windows-hidden.test.mjs refuses a child_process module object handed on whole, as mock.module needs it.
const PATCHED = ['node:child_process', 'node:fs', 'node:os', 'node:crypto'];

// After a test sets a member of a built-in module's object (cp.spawnSync = fake), code that imported that member by name
// sees the change. Node: syncBuiltinESMExports. Bun's does not reach named imports, so under Bun bun:test's mock.module
// gives each module the object's current members, which also updates the bindings of modules already loaded.
exports.syncBuiltins = function syncBuiltins() {
  if (!BUN) return syncBuiltinESMExports();
  const { mock } = require('bun:test');
  for (const name of PATCHED) {
    const object = process.getBuiltinModule(name);
    mock.module(name, () => ({ ...object, default: object }));
  }
};

// The variables that make every Node and Bun process started with `env` load `file` first, kept after what env's
// NODE_OPTIONS and BUN_OPTIONS already hold: Node reads NODE_OPTIONS (--import for an .mjs file), Bun reads BUN_OPTIONS.
// shortcut: BUN_OPTIONS has no quoting, so a path with a space is not preloaded under Bun; quote it if Bun learns to.
exports.preloadEnv = function preloadEnv(file, env = {}) {
  const node = file.endsWith('.mjs') ? `--import=${pathToFileURL(file).href}` : `--require=${JSON.stringify(file)}`;
  return {
    NODE_OPTIONS: [env.NODE_OPTIONS, node].filter(Boolean).join(' '),
    BUN_OPTIONS: [env.BUN_OPTIONS, `--preload=${file}`].filter(Boolean).join(' '),
  };
};

// The arguments before a script that make the started Node or Bun load `file` first: this runtime's own preload flag.
exports.preloadArgs = function preloadArgs(file) {
  if (BUN) return ['--preload', file];
  return file.endsWith('.mjs') ? ['--import', pathToFileURL(file).href] : ['--require', file];
};

// A Node program for a process a NODE_OPTIONS preload must reach, such as a stand-in tool: this Node, or under Bun the
// node on PATH, because Bun reads no NODE_OPTIONS, and a copy of Bun takes its first argument as a script name before any
// preload runs, so it cannot stand in for another tool.
exports.nodeProgram = function nodeProgram() {
  if (!BUN) return process.execPath;
  const node = globalThis.Bun.which('node');
  if (!node) throw new Error('under Bun a process with a NODE_OPTIONS preload is started with Node, and no node is on PATH');
  return node;
};
