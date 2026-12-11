// The Bun side of the stand-in Archon (DH-1911). Bun reads no NODE_OPTIONS and takes `workflow` as a script name, so under
// Bun the placed stand-in is a small sh launcher that runs `bun <this file> <stand-in path> <archon arguments>`. This file
// loads the shims that NODE_OPTIONS names, as Node's --require would, after making the process look like the Node
// stand-in: process.execPath is the stand-in's own path (so a shim's tools/archon check and its version folder hold) and
// process.argv is [runtime, <first argument>, ...], so argv.slice(2) and basename(argv[1]) read as they do under Node.
const [, , self, ...rest] = process.argv;
const shims = [...(process.env.NODE_OPTIONS ?? '').matchAll(/(?:--require|--import|-r)(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/g)]
  .map((m) => m[1] ?? m[2] ?? m[3]);
// NODE_OPTIONS without a shim: the plain runtime runs the arguments, as Node would.
if (!shims.length) process.exit(require('child_process').spawnSync(process.execPath, rest, { stdio: 'inherit' }).status ?? 1);
process.execPath = self;
process.argv.splice(1, process.argv.length - 1, ...rest);
// A shim already loaded in this process ran as plain Bun and did nothing; it runs again here as the stand-in.
for (const shim of shims) {
  delete require.cache[require.resolve(shim)];
  require(shim);
}
