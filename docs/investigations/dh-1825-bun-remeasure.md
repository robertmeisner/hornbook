# DH-1914: the whole test suite and hb's start-up under Bun against Node, measured again

This page repeats the [DH-1753](dh-1753-bun-suite.md) measurement now that the suite's fakes work under both runtimes (DH-1910 to DH-1913). It ran the whole suite twice under each runtime, alternating, timed two hb commands five times each under both, and lists every file that still fails only under Bun. No code, test or packaging was changed. It is the work of DH-1914, a child of DH-1825.

**Answer in short.** Under Node both runs passed all 743 test files, in 1,180.8 s and 1,140.0 s. Under Bun both runs finished, with no hang and no file stopped: 731 files passed in each, the same 12 failed in each, and the runs took 612.6 s and 684.3 s, 44% less than Node on average (648.5 s against 1,160.4 s). Over the 731 files that passed in all four runs, Bun took 44% less time per file too, and 726 of those 731 files ran faster under Bun. Every one of the 12 Bun-only failures comes from something that assumes Node: 10 are files added since DH-1753 that use the Node-only fakes DH-1753 named, 1 is a file DH-1753 already listed, and 1 (`test/domain-validate.test.mjs`) shows that `hb validate --domain` itself runs `node --test` through `process.execPath`. Start-up is faster under Bun as well: `hb --version` took a median of 218 ms against 483 ms, and `hb task status DH-1914 --no-fetch` 509 ms against 780 ms. The recommendation is to file the move to Bun as a task, after the 12 files are made runtime-neutral (see the end).

## Setup

- **Commit.** `245555521f6b643c674ed282c7a238be6bec9089` (`Integrate DH-1913 (efd1929b918f)`), this task's claim baseline, in this task's worktree. Every run recorded `git rev-parse HEAD` equal to it and `git status --porcelain` empty before it started.
- **Machine.** This WSL machine, Linux x64, 20 cores. The heavy-check limit is 3 (`~/.dev-harness/machine.json`: `"heavyChecks": 3`), so both runtimes ran 6 files at a time: Node's `# hb-test-concurrency {"value":6,"runningSuites":1,"cores":20}` and Bun's `bun test: 743 file(s), 6 at a time, --timeout 1800000, cap 3600 s per file`. Other projects' and lanes' checks ran beside these runs; the load was recorded, never controlled.
- **Node.** v24.22.2, with npm 11.19.1. Git 2.56.0.
- **Bun.** 1.4.2 (`bun test v1.4.2 (744846f84)`), from `node scripts/fetch-bun.mjs` (DH-1910), which put it in the new folder `/dev/shm/hb-run-1001/run-8UBGHJ/hb-bun-8M2M9e` (the hb-bun- folder below) and checked the 37,119,594-byte tarball's sha512 against the registry's `dist.integrity` (`sha512-9/E/UXOTpSo3YsV5g+FhtTd/qTpiWoKuxS12cqtuYA1ssu9fRAoPQnipFgGyck3tWO63iUdxBiygq+kELFawng==`). `command -v bun` printed nothing (exit 1) before the runs; Bun was never on PATH.
- **Test root.** All four runs set `HB_TEST_TMP=/dev/shm/hb-dh1914-uweAfj`, a new folder in memory made with `mktemp -d` for this task, so every scratch folder the runs made sat in one place that could be checked and removed. Without it both runtimes would use `/dev/shm/hb-test-tmp-1001`, which other checks on this machine share. The folder's name is about as long as that default's; see "Two setup trials" for why the length matters. The backlog fixture cache in it started empty, so Node 1 built it and the other three runs reused it.
- **Date.** 2026-12-11. Start times are UTC; `uptime` prints local time (CET, UTC+1).

### The commands

Both runtimes ran from the worktree through one throwaway driver in the hb-bun- folder, `node <hb-bun- folder>/run.mjs node|bun <label>`. It records the start time, `uptime` and `os.loadavg()`, starts the command as its own process group, and times the slot wait from its start to the line each command prints once it holds its heavy-check slot. Run time counts from that line to the command's exit. It ends the group 3,600 s after the slot (the cap; no run reached it).

**Node.**

```
HB_ALLOW_FULL_SUITE=1 HB_TEST_TMP=/dev/shm/hb-dh1914-uweAfj HB_TEST_RESULTS=<hb-bun- folder>/runs/node-<n>/node-results.json \
NODE_OPTIONS="--test-reporter=spec --test-reporter-destination=stdout --test-reporter=<hb-bun- folder>/file-wall.mjs --test-reporter-destination=stdout" \
npm test
```

`npm test` is `node test/run-suite.mjs`. It takes a heavy-check slot, prints `# hb-test-concurrency` (the slot line), runs the quick scans, and then runs `node --test --test-timeout=1800000 --test-concurrency=6 ... 'test/**/*.test.mjs'`. The `NODE_OPTIONS` reporters are added the same way the gate adds its file-times reporter. `file-wall.mjs` is a throwaway reporter that prints one line per test file, giving the file's wall time (the duration of the runner's file-level `test:complete` event, from the start of the file's process to its end) and its top-level pass, fail and skip counts. Files passed and failed come from those lines and the `HB_TEST_RESULTS` file, which agreed. Tests skipped come from the runner's `ℹ skipped` line.

**Bun.**

```
HB_TEST_TMP=/dev/shm/hb-dh1914-uweAfj HB_TEST_BUN=<hb-bun- folder>/runs/bun-<n>/bun-tee.sh npm run test:bun -- <743 files>
```

`npm run test:bun` is `node test/bun-files.mjs` (DH-1910). It takes one heavy-check slot, prints `bun test: 743 file(s), 6 at a time, ...` (the slot line), and runs each file as `bun test --timeout 1800000 ./<file>` in its own process group and isolated folder. It then ends any processes a file leaves behind, and prints one `pass` or `FAIL` line per file with its wall time. The 743 files are `fs.globSync('test/**/*.test.mjs')`, the same set `node --test` ran (743 files in each Node run). `bun-tee.sh` is a three-line wrapper that runs the fetched Bun with the same arguments and copies its output to a log per file, so each file's own pass, skip and fail counts and its first error line could be read. `process.execPath` inside the tests is still the fetched Bun.

A Bun file counts as skipped when every test in it was skipped. The first error line of a failed file is the first line of its Bun output that names the error.

### Differences that remain between the two runs

- **Quick scans.** `npm test` runs the quick scans before the suite, inside its run time, and then again among the other files. `test:bun` runs them once, among the others.
- **Leak guard.** `npm test` loads `test/process-leaks.mjs` through `NODE_OPTIONS`. `test:bun` ends each file's leftover process group instead. It ended none in either Bun run.
- **Reporters.** The Node runs carried four reporters (spec, results, durations and `file-wall.mjs`). The Bun driver reads exit codes and output.
- **One isolated folder per file.** `npm test` gives the whole run one isolated home and temporary folder; `test:bun` gives each file its own.

### Two setup trials, not counted

Two earlier Node starts are left out of the table because the setup broke them, not the code or the runtime:

1. At 20:13 UTC, with the test root inside the hb-bun- folder (`/dev/shm/hb-run-1001/run-8UBGHJ/hb-bun-8M2M9e/test-tmp`), the run ended after 2,016.7 s with exit code 1. Two files failed with `listen EINVAL: invalid argument .../ipc`, because the Unix socket path grew past Linux's 107-byte limit. One of them, `test/claude-config-dir.test.mjs`, then waited until its 1,800 s test timeout.
2. At 20:49 UTC, with a short symlink (`/tmp/hb-dh1914-tt`) pointing at that folder, 257 files failed with `snapshot "..." is not a self-contained copy`, because Git resolves the symlink and the fixture snapshots then lie outside their root. Run time 788.2 s, exit code 1.

Both were set aside, the symlink and the old root were removed, and the four runs below all used the real short folder `/dev/shm/hb-dh1914-uweAfj`. A test root with a long path or behind a symlink breaks the suite under either runtime. That is a property of the tests, not something Bun-specific.

## Suite runs

The runs alternated Node, Bun, Node, Bun. Run time counts from the moment the slot was taken; the slot wait is apart from it. The slot waits are other checks on the machine holding the heavy-check slots.

| Run | Started (UTC) | `uptime` load before (1, 5, 15 min) | Slot wait | Run time | Exit code | Files passed | Files failed | Files skipped | Tests skipped | Result |
|---|---|---|---|---|---|---|---|---|---|---|
| Node 1 | 2026-12-11 21:04:16 | 32.00, 21.80, 15.84 | 52.09 s | 1,180.8 s | 0 | 743 | 0 | 0 | 17 | finished |
| Bun 1 | 2026-12-11 21:26:16 | 21.33, 19.07, 16.98 | 0.19 s | 612.6 s | 1 | 731 | 12 | 6 | 39 | finished; 12 files failed |
| Node 2 | 2026-12-11 21:37:19 | 10.68, 10.64, 13.27 | 269.37 s | 1,140.0 s | 0 | 743 | 0 | 0 | 17 | finished |
| Bun 2 | 2026-12-11 22:02:13 | 23.36, 19.79, 17.16 | 7.88 s | 684.3 s | 1 | 731 | 12 | 6 | 39 | finished; the same 12 files failed |

- **Node.** Both runs ran 6,841 tests in 743 files: 6,824 passed, 17 skipped, none failed or cancelled.
- **Bun.** Both runs failed the same 12 files and stopped none. No file hung, so the two hangs DH-1753 saw are gone. The 6 skipped files are the files that test Node's own test runner and skip themselves under Bun by design (`test/check-tier-quick.test.mjs`, `test/process-leaks.test.mjs`, `test/running-suites.test.mjs`, `test/stall-dump.test.mjs`, `test/suite-files.test.mjs`, `test/test-timeout.test.mjs`). They account for 6 of Bun's 39 skipped tests. Under Node those 6 files took 82.6 s and 66.7 s of file time.
- **Whole suite.** Bun took 44% less time than Node: a mean of 648.5 s against 1,160.4 s, and 684.3 s for the slower Bun run against 1,140.0 s for the faster Node one. Bun ran slightly less work, since its 12 failing and 6 skipped files stopped early. Under Node those 18 files took 248.6 s and 215.2 s of file time, about 36 to 41 s of wall time at 6 files at a time (an estimate). That is too little to close a gap of about 510 s.

### Files that passed under both runtimes

731 files passed in all four runs. Summed over those files, each file's wall time was:

| Runtime | Run 1 | Run 2 | Mean |
|---|---|---|---|
| Node | 6,873.6 s | 6,635.2 s | 6,754.4 s |
| Bun | 3,550.8 s | 3,979.1 s | 3,765.0 s |

Bun took 44% less (0.557 of Node's time). File by file, Bun's mean over its two runs divided by Node's mean over its two runs has a median of 0.531, with 0.359 at the 10th percentile and 0.739 at the 90th. 726 of the 731 files were faster under Bun. The 5 that were not were `test/genuine-historical-recovery.test.mjs` (76.0 s under Node, 104.7 s under Bun), `test/package-licence.test.mjs` (7.5 s, 8.2 s), and three files that take under a second under both (`test/heavy-workers.test.mjs`, `test/npm-test-script.test.mjs`, `test/policy-planted-instructions.test.mjs`).

The ten slowest files under Node, with their mean times:

| Test file | Node | Bun |
|---|---|---|
| `test/run-detach.test.mjs` | 172.6 s | 122.7 s |
| `test/check-limit.test.mjs` | 150.2 s | 101.7 s |
| `test/dh-1386-fast-reads.test.mjs` | 136.5 s | 133.0 s |
| `test/run-retrospective-2.test.mjs` | 95.3 s | 25.9 s |
| `test/recheck.test.mjs` | 89.8 s | 42.1 s |
| `test/run-suggestions.test.mjs` | 89.8 s | 24.4 s |
| `test/integrate-recovery-2.test.mjs` | 89.6 s | 47.2 s |
| `test/run-wait.test.mjs` | 87.7 s | 35.4 s |
| `test/adjudicate.test.mjs` | 82.6 s | 27.2 s |
| `test/run-settled-check.test.mjs` | 80.9 s | 23.0 s |

The files that wait on fixed timers (`run-detach`, `check-limit`, `dh-1386-fast-reads`) gain the least. The files that start hb again and again, many of them, gain the most: Bun starts a process in less time (see Start-up).

## Bun-only failures

The 12 files below failed under Bun in both runs and passed under Node in both. No file failed in only one Bun run, and no file failed under Node, so all 12 are Bun-only in both pairs. 10 of them were added after DH-1753's baseline (`0014d3453cee`, 575 files); `test/integrate-workflow.test.mjs` passed under Bun in DH-1753, and `test/run-resume.test.mjs` is in DH-1753's table with the same cause. The cause names follow DH-1753's. "Confirmed" means the error and the test's source show the cause; "likely" means the source points to it, but the test was not debugged, since fixing the files is outside this task.

| # | Test file | Bun status (run 1 / run 2) | First error line (Bun run 1) | Cause |
|---|---|---|---|---|
| 1 | `test/adjudicate-recorded.test.mjs` | failed / failed | AssertionError: hb: release test tools cannot be verified from its pinned lock (archon executable for linux-x64 does not match the pinned asset bytes; ... | runtime (stand-in), likely: the stand-in Archon is a copy of `process.execPath` pinned by its bytes and driven by a `NODE_OPTIONS` `--require` shim |
| 2 | `test/bench-replay-arms.test.mjs` | failed / failed | AssertionError: Expected values to be strictly deep-equal: (`[ 'DH-1', 'base', false ]` against `[ 'DH-1', 'base', true ]`) | runtime (no `node` on PATH), likely: its stand-ins start with `#!/usr/bin/env node`, and the PATH it builds is the stand-in folder, `dirname(process.execPath)`, `/usr/bin` and `/bin`, which under Bun holds no `node` |
| 3 | `test/bench-replay-grader.test.mjs` | failed / failed | AssertionError: hb: bench.grader node grader.mjs {worktree} {task} {set} failed: Executable not found in $PATH: "node" | runtime (no `node` on PATH), confirmed: the same PATH, and the fixture's grader command is `node grader.mjs` |
| 4 | `test/clean-retire-task-read.test.mjs` | failed / failed | AssertionError: the cold task read is counted | runtime (NODE_OPTIONS preload), confirmed: it counts Git calls through `NODE_OPTIONS` `--require`/`--import` (`count-git.mjs`), which Bun does not read |
| 5 | `test/deliver-one-json.test.mjs` | failed / failed | AssertionError: (`actual: false, expected: true` at line 90, the preload's line missing from stderr) | runtime (NODE_OPTIONS preload), confirmed: the chatty step is preloaded into hb through `NODE_OPTIONS` `--import` |
| 6 | `test/domain-validate.test.mjs` | failed / failed | AssertionError: { "domain": ..., "ok": false, ... "domain tests" ... error: Cannot use test outside of the test runner. Run "bun test" to run tests. | runner (node --test) in hb, confirmed: `src/domain-validate.mjs:22` runs the domain's tests as `process.execPath --test <files>`, which under Bun is not a test runner |
| 7 | `test/flow-history-cache.test.mjs` | failed / failed | AssertionError: the fixture makes the replay ask git | runtime (syncBuiltinESMExports), confirmed: it patches `child_process.spawnSync` and calls `syncBuiltinESMExports`, which does not reach the code under test under Bun |
| 8 | `test/flow-history-reuse.test.mjs` | failed / failed | AssertionError: a fresh replay reads the log and the blobs | runtime (syncBuiltinESMExports), confirmed: as 7 |
| 9 | `test/integrate-workflow.test.mjs` | failed / failed | AssertionError: Expected values to be strictly equal: (`null !== 1`, in "a merge whose output passes the buffer names the spawn error") | unknown, likely runtime (spawnSync maxBuffer): when Git's output passes the buffer, the gate under Bun ends with no exit code instead of exiting 1 with `ENOBUFS` |
| 10 | `test/lane-land-ledger-moves.test.mjs` | failed / failed | AssertionError: Expected values to be strictly equal: (`0 !== 6`) | runtime (syncBuiltinESMExports), confirmed: as 7 |
| 11 | `test/lane-land-one-fetch.test.mjs` | failed / failed | ENOENT: no such file or directory, open '<test root>/lane-land-one-fetch.test-VB6Ymk/copy-blkrGH/git.log' | runtime (NODE_OPTIONS preload), confirmed: the Git counter goes in through `NODE_OPTIONS` `--import`, so it never writes its log |
| 12 | `test/run-resume.test.mjs` | failed / failed | error: timed out waiting for the resumed attempt to be recorded by its supervisor | runtime (stand-in), confirmed: the stand-in Archon is a copy of `process.execPath` driven by a `NODE_OPTIONS` `--require` shim (as in DH-1753) |

By cause: stand-in 2, NODE_OPTIONS preload 3, syncBuiltinESMExports 3, no `node` on PATH 2, `node --test` in hb 1, unknown 1. Only number 6 is in hb's own code; the other 11 are in the tests' fakes or fixtures.

### Proposed follow-ups

Fixing these files is outside this task. The follow-ups this page proposes:

1. Make the 11 test files runtime-neutral, in the way DH-1911 to DH-1913 did for DH-1753's files: stand-ins and counters that do not need `NODE_OPTIONS`, spies that do not need `syncBuiltinESMExports`, and a PATH that holds a `node` (or a stand-in) whatever `process.execPath` is.
2. Decide what `hb validate --domain` runs the domain tests with when hb itself runs under Bun (`src/domain-validate.mjs:22`). This is the only product code this measurement found that assumes Node.
3. Look into number 9: does Bun's `spawnSync` report a passed `maxBuffer` the way Node does (`ENOBUFS`)?
4. Keep new tests from bringing Node-only fakes back. All 10 new failures were added between 2026-12-08 and 2026-12-11. One way would be for a lane or changed-tier check to run `npm run test:bun` on the changed test files.

## Start-up

Each command ran 5 times under each runtime from the worktree, interleaved (Node first in odd rounds, Bun first in even ones), as `node bin/hb.mjs ...` and `<hb-bun- folder>/bun/bin/bun bin/hb.mjs ...`, timed as the wall time of a `spawnSync` call. The load is the 1-minute load average just before each call. The calls ran on 2026-12-11 between 22:14:37 and 22:14:49 UTC, after the last suite run had ended. Other checks on the machine were still running (`uptime` load 13.49, 11.83, 13.64 just before).

| Command | Round | Order | Node (ms) | Bun (ms) | Load before (Node / Bun) |
|---|---|---|---|---|---|
| `hb --version` | 1 | Node first | 483 | 218 | 13.49 / 13.49 |
| `hb --version` | 2 | Bun first | 363 | 188 | 13.49 / 13.49 |
| `hb --version` | 3 | Node first | 402 | 216 | 13.49 / 13.49 |
| `hb --version` | 4 | Bun first | 503 | 274 | 13.49 / 13.49 |
| `hb --version` | 5 | Node first | 552 | 295 | 13.49 / 13.49 |
| `hb task status DH-1914 --no-fetch` | 1 | Node first | 2,984 | 509 | 13.49 / 13.53 |
| `hb task status DH-1914 --no-fetch` | 2 | Bun first | 731 | 489 | 13.53 / 13.53 |
| `hb task status DH-1914 --no-fetch` | 3 | Node first | 755 | 511 | 13.53 / 13.41 |
| `hb task status DH-1914 --no-fetch` | 4 | Bun first | 798 | 544 | 13.41 / 13.41 |
| `hb task status DH-1914 --no-fetch` | 5 | Node first | 780 | 430 | 13.41 / 13.41 |

| Command | Node median | Bun median | Bun against Node | DH-1753 (Node / Bun) |
|---|---|---|---|---|
| `hb --version` | 483 ms | 218 ms | 55% less | 494 / 298 ms |
| `hb task status DH-1914 --no-fetch` | 780 ms | 509 ms | 35% less | 798 / 581 ms (`hb task status DH-1753`) |

Every call exited 0 and printed the same first line under both runtimes (`hb 0.12.431 revision 245555521f6b643c674ed282c7a238be6bec9089` and `DH-1914 IMPLEMENTING`). The first `status` call, under Node, was a cold read that filled the ledger cache, which both runtimes share (DH-1505). The median of five is not moved by it. Bun was faster in all 10 pairs: by 175 to 265 ms for `--version`, and by 242 to 350 ms for `status` after the cold first pair (2,475 ms). The Node medians are within 20 ms of DH-1753's, while Bun's are 72 to 80 ms lower than there.

## Clean-up

After the start-up timings, on 2026-12-11 between 22:17:42 and 22:17:53 UTC:

- `pgrep -af '[h]b-bun-8M2M9e'` and `pgrep -af '[h]b-dh1914-uweAfj'` listed no process (exit 1). No process started from either folder was left.
- `ls -A /dev/shm/hb-dh1914-uweAfj` listed only the suite's reusable caches (`backlog-fixtures`, `running-suites`, `stand-ins`) and no test's own scratch folder: each had been removed when its file ended.
- `rm -r /dev/shm/hb-run-1001/run-8UBGHJ/hb-bun-8M2M9e /dev/shm/hb-dh1914-uweAfj` (exit 0) removed the hb-bun- folder (Bun, the throwaway scripts and every run's logs) and the test root.
- `test -e /dev/shm/hb-run-1001/run-8UBGHJ/hb-bun-8M2M9e; echo $?`, `test -e /dev/shm/hb-dh1914-uweAfj; echo $?`, `test -e /tmp/hb-dh1914-tt; echo $?` and `test -e /tmp/hb-probe-ev; echo $?` each printed `1`. `ls -d /dev/shm/hb-run-1001/run-8UBGHJ/hb-bun-* /dev/shm/hb-dh1914-*` found nothing. These were all the folders this task made: the hb-bun- folder, the test root, the symlink from the second setup trial (removed then), and a probe folder that held one throwaway reporter (removed before the runs).
- `command -v bun` printed nothing (exit 1) after the runs, as before them.

## Recommendation

**File the move to Bun as a task, and fix the 12 Bun-only files first.**

The measured gain is large and holds in both runs. Under Bun the whole suite took 44% less time than under Node: a mean of 648.5 s against 1,160.4 s, about 8.5 minutes saved on every whole-suite run on this machine. The 731 files that passed under both took 44% less file time, and 726 of them ran faster. hb started 35% to 55% faster (medians 218 against 483 ms, and 509 against 780 ms). This serves G1 (Speed): every lane check, verify step and whole-suite gate would finish sooner, and every hb command would start sooner.

The move must not cost G2 (Quality that holds). Bun still fails 12 files (1.6%), and one of them shows that `hb validate --domain` itself assumes `node --test`. A development runtime under which part of the suite cannot judge a change would lower quality, so the 12 files come first (follow-ups 1 to 3). A guard against new Node-only fakes also comes before the move (follow-up 4), since all 10 new failures were added between 2026-12-08 and 2026-12-11. The task should also cover what `npm test` gives that `test:bun` does not yet: the leak guard, the results and durations files the gate reads, and stall dumps. With those in place, a repeat of this measurement on a suite that passes under both runtimes would decide the move itself.
