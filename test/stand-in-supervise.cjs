// Preloaded through BUN_OPTIONS into every Bun process a stand-in test starts (DH-1911; archon-stand-in.mjs sets it). Bun
// reads no NODE_OPTIONS, so hb's run supervisor, which src/detach.mjs starts with the stand-in shim in NODE_OPTIONS, would
// never load it; this loads the shims NODE_OPTIONS names into that one process, as Node's --require does. Every other
// process is left alone: NODE_OPTIONS preloads that are not the stand-in are DH-1912's.
if (process.argv.includes('--supervise')) {
  for (const m of (process.env.NODE_OPTIONS ?? '').matchAll(/(?:--require|--import|-r)(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/g)) require('module').createRequire(__filename)(m[1] ?? m[2] ?? m[3]);
}
