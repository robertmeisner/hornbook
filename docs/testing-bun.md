# Test files under Bun

Node runs this repository's tests. To check whether a test file also passes under Bun, as the tasks that follow DH-1753 do, a maintainer fetches a verified Bun with one command and runs the chosen files under it with another (DH-1910). Both run on Linux x64 only; nothing installs Bun or changes `PATH`, and `npm test` is unchanged.

## Fetch a verified Bun

```sh
node scripts/fetch-bun.mjs
```

The script uses `npm pack` to fetch `@oven/bun-linux-x64@1.4.5` into a new `hb-bun-` folder under the system temporary folder, with npm's and Bun's caches inside it. It checks the tarball's SHA-512 against the registry's `dist.integrity` and verifies that the extracted `bun --version` prints `1.4.5`. Only the Bun executable's path goes to stdout. Other messages, including the folder name, go to stderr. The folder stays until you remove it. On failure the script removes it and exits 1. The same fetch serves `node scripts/build-hb-binary.mjs` ([Building a Bun-compiled hb](guide/maintainers.md#building-a-bun-compiled-hb)), which removes its folder itself.

## Run test files under Bun

```sh
export HB_TEST_BUN=$(node scripts/fetch-bun.mjs)
npm run test:bun -- test/plugin-prefix.test.mjs test/stall-dump.test.mjs
npm run test:bun -- --dh1753 "runner (mock API)"
```

`npm run test:bun` (`node test/bun-files.mjs`) runs each named file as `bun test --timeout 1800000 ./<file>` with the Bun that `HB_TEST_BUN` names. `--dh1753 "<cause>"` adds every file that the [Every Bun-only file](investigations/dh-1753-bun-suite.md#every-bun-only-file) table marks with exactly that cause, for example `"runtime (stand-in)"` or `"runner (node --test)"`, and prints how many it selected; a cause no row has is refused.

- **Isolation.** Each file runs in its own process group with `isolatedEnv` from `test/run-suite.mjs` in a folder of its own under the test root, removed afterwards, as `npm test` isolates its test process.
- **Load.** The whole run takes one heavy-check slot, unless it already runs under one, and runs as many files at once as `npm test` would.
- **Limits.** `--timeout <ms>` sets Bun's per-test limit (default 1,800,000, the Node suite's). A file still running at the per-file cap, `--cap <ms>` (default 3,600,000), is stopped. Processes a file leaves in its group are ended and noted on its line.
- **Report.** One line per file (`pass`, `FAIL`, `stopped`, or `missing` for a file that does not exist), a summary line, then the output of each file that failed or was stopped.
- **Exit.** 0 when every file passed; 1 when a file failed, was stopped or is missing; 2 when the request is refused (no `HB_TEST_BUN`, no files, an unknown cause, or not Linux x64).

## Fakes that reach the code under both runtimes

Bun reads no `NODE_OPTIONS`, ignores Node's `--import` flag, and its `syncBuiltinESMExports` does not reach named imports of a patched built-in. `test/runtime-fakes.cjs` gives a test the form each runtime reads (DH-1912):

- `syncBuiltins()` after a test sets a member of `child_process`, `fs`, `os` or `crypto` (`cp.spawnSync = fake`): Node's `syncBuiltinESMExports`, and under Bun `bun:test`'s `mock.module`, which also updates modules already loaded. A preload file can require it too.
- `preloadEnv(file, env)` for a preload into hb or a gate it starts: `NODE_OPTIONS` (`--require`, or `--import` for an `.mjs` file) and `BUN_OPTIONS` (`--preload`, which takes no quotes, so a path with a space is not preloaded under Bun).
- `preloadArgs(file)` for the arguments before a script: `--import` or `--require` under Node, `--preload` under Bun.
- `nodeProgram()` for a process only a `NODE_OPTIONS` preload reaches, such as a stand-in tool: this Node, or under Bun the `node` on `PATH`, since a copy of Bun takes the tool's first argument as a script name before any preload runs.

The Metrics long-read case runs under Bun. It checks a slow pipe against a complete Node report. The separate [compiled comparison](guide/maintainers.md#building-a-bun-compiled-hb) runs the tests under Node with the executable standing in for direct hb starts. The “a stdout write error” case in `test/dh-787-cli-first-run.test.mjs` still skips under Bun because Bun’s `console.log` raises no stdout `error` event on a write error.

The six files that test Node's own test runner (`node --test`) skip under Bun with that reason, since that runner stays on Node; the checks gate never runs `test:bun`.

## The stand-in Archon under each runtime

Most run, integration and clean-up tests answer for Archon with a stand-in placed under `tools/archon/` by `placeStandIn` (`test/stand-in-binary.mjs`) and a shim named in `NODE_OPTIONS` (DH-1911).

- **Under Node** the stand-in is a hardlink to the running `node` (or one shared copy where the filesystem refuses the link, DH-1238), and Node loads the shim through `NODE_OPTIONS`; the shim acts only when `process.execPath` lies under `tools/archon/`.
- **Under Bun** a copy of Bun would read no `NODE_OPTIONS` and take `workflow` as a script name, so the stand-in is a new two-line script, `#!<bun>` and a require of `test/stand-in-launch.cjs`. That file loads the shims `NODE_OPTIONS` names with `process.execPath` set to the stand-in's path and `process.argv` shaped as under Node, so the same shims work unchanged. With no shim in `NODE_OPTIONS`, or an option first (`-e`), it runs plain Bun, as a Node stand-in without its shim runs plain Node. Fixtures that pin Archon's digest take the stand-in's own bytes from `standInBytes()`.
- **hb's run supervisor.** Under Bun, `test/archon-stand-in.mjs` sets `BUN_OPTIONS` to preload `test/stand-in-supervise.cjs`, which loads the `NODE_OPTIONS` shim into a `--supervise` process only, so the supervisor records itself as it does under Node. Other `NODE_OPTIONS` preloads are left to DH-1912.

The few cases that stay Node-only skip under Bun and name their cause in the skip reason.
