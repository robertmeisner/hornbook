// The Bun side of the stand-in Archon (DH-1911). Bun reads no NODE_OPTIONS and takes `workflow` as a script name, so under
// Bun the placed stand-in is a small script, `#!<bun>` and a require of this file, that Bun runs with the stand-in's own
// path as argv[1]. With a shim in NODE_OPTIONS and an Archon call (not an option first), this file loads the shims as
// Node's --require would, after making the process look like the Node stand-in: process.execPath is the stand-in's path
// (so a shim's tools/archon check and its version folder hold) and process.argv is [runtime, <first argument>, ...], so
// argv.slice(2) and basename(argv[1]) read as they do under Node. Otherwise the plain runtime runs the arguments, as a
// Node stand-in without its shim runs plain Node (a stand-in's own `-e` children, fake-archon.cjs's gate).
const [runtime, self, ...rest] = process.argv;
const shims = [...(process.env.NODE_OPTIONS ?? '').matchAll(/(?:--require|--import|-r)(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/g)]
  .map((m) => m[1] ?? m[2] ?? m[3]);
if (!shims.length || /^-/.test(rest[0] ?? '')) {
  // shortcut: a child process stands in for Node's own exec, so its pid is not the stand-in's; no caller needs it to be.
  process.exit(require('child_process').spawnSync(runtime, rest, { stdio: 'inherit', windowsHide: true }).status ?? 1);
}
process.execPath = self;
process.argv.splice(1, process.argv.length - 1, ...rest);
// A shim already loaded in this process ran as plain Bun and did nothing; it runs again here as the stand-in.
for (const shim of shims) {
  delete require.cache[require.resolve(shim)];
  require('module').createRequire(__filename)(shim);
}
