# DH-1753: the whole test suite under Bun against Node

This spike timed hb's whole test suite and hb's start-up under Node and under Bun on one machine, to decide which runtime development should use. It ran the suite twice under each runtime, alternating, and timed two hb commands five times each under both. No code, test or packaging was changed.

**Answer in short.** Under Node the suite passed: 575 of 575 files in 1,392 s, then 573 of 575 in 1,017 s (two load-sensitive files failed). Under Bun both runs failed or stopped the same 134 files and were stopped by the 3,600 s cap, because two files hang until their 1,800 s test timeout. The other 573 files had ended by 811 s and 930 s. Every Bun-only failure but seven has a known cause, and almost all are the suite's own Node-specific fakes: stand-in programs and preloads driven through `NODE_OPTIONS`, built-ins patched with `syncBuiltinESMExports`, and tests that start `node --test`. Start-up is faster under Bun: `hb --version` took a median of 298 ms against 494 ms, and `hb task status DH-1753 --no-fetch` 581 ms against 798 ms. DH-122's result (Bun slower, 918 against 756 ms) did not hold. The recommendation is to keep Node for development (see the end).

## Setup

- **Commit.** `0014d3453cee42ca979f10f59975bd31ccc06b1d` (`Activate hornbook-0.12.407`), this task's claim baseline, in this task's worktree. Every run used it unchanged; `git status` was clean before each run.
- **Machine.** This WSL machine, Linux x64, 20 cores (`os.availableParallelism()`). The heavy-check limit is 3, from `~/.dev-harness/machine.json` (`"heavyChecks": 3`), so `testConcurrency` gives `floor(20 / 3) = 6` for both runtimes. The load was whatever the machine carried; it was recorded, never controlled.
- **Node.** v24.22.2, with npm 11.19.1.
- **Bun.** 1.4.2 (`bun test v1.4.2 (744846f84)`), the plain Bun from npm, not the Bun inside the Archon plugin binary (see the task's Description for why). It was obtained as `docs/guide/maintainers.md` "Building a Bun-compiled hb" does: `npm pack @oven/bun-linux-x64@1.4.2` into a new folder `/tmp/hb-dh1753-uIJ7` (the hb- folder below), with `npm_config_cache`, `BUN_INSTALL_CACHE_DIR` and `TMPDIR` inside it. The tarball was 37,119,594 bytes; its sha512 equalled the registry's `dist.integrity` (`sha512-9/E/UXOTpSo3YsV5g+FhtTd/qTpiWoKuxS12cqtuYA1ssu9fRAoPQnipFgGyck3tWO63iUdxBiygq+kELFawng==`), and the extracted `bun --version` printed `1.4.2`. `command -v bun` printed nothing before the spike; Bun was never on PATH.
- **Date.** 2026-12-09 and 2026-12-10. Start times are UTC; `uptime` prints local time (CET, UTC+1).

### The commands

**Node.** A throwaway wrapper in the hb- folder, `node <hb- folder>/node-run.mjs node-<n>`, ran from the worktree:

```
HB_ALLOW_FULL_SUITE=1 HB_TEST_RESULTS=<hb- folder>/runs/node-<n>/node-results.json timeout 5400 npm test
```

`npm test` is `node test/run-suite.mjs`. It takes a heavy-check slot, prints its `# hb-test-concurrency` line, runs the four quick scans and then `node --test --test-timeout=1800000 --test-concurrency=6 --test-reporter=spec ... 'test/**/*.test.mjs'`. The wrapper timed the slot wait from its start to the `# hb-test-concurrency` line, and ended the process group 3,600 s after that line (the cap; neither Node run reached it). Passed and failed file counts come from the `HB_TEST_RESULTS` file.

**Bun.** A throwaway Node driver in the hb- folder, `node <hb- folder>/bun-driver.mjs bun-<n>`, ran from the worktree. It:

1. takes a heavy-check slot with `acquireHeavyCheckSync` from `components/backlog/lib/heavy-checks.mjs` and times the wait;
2. lists `test/**/*.test.mjs` (575 files, the same set `node --test` ran) and runs each file as its own process, `<hb- folder>/bun/bin/bun test --timeout 1800000 ./test/<file>`, started detached so it leads its own process group, at concurrency 6 (`testConcurrency({ cores: 20, active: 1, limit: 3 })` from `test/run-suite.mjs`);
3. gives each process the environment `isolatedEnv(process.env, <new folder under the hb- folder>)` from `test/run-suite.mjs`, plus `HB_HEAVY_ADMITTED=1` and the slot's custody, as `npm test` does;
4. after each file ends, counts the processes left in that file's process group, ends them (SIGTERM, then SIGKILL after a second) and removes the file's folder;
5. stops every running file and starts no more 3,600 s after the slot was taken.

A file passed when its `bun test` process exited 0. The first error line of a failed file is the first line of its output that starts with an error name or `error:`, leaving out Bun's `error: N subtest failed` summary line; with none, it is the first `(fail)` line.

### Differences that remain between the Bun driver's environment and `npm test`'s

- **No leak guard preload.** `npm test` loads `test/process-leaks.mjs` through `NODE_OPTIONS=--import=...` with `HB_TEST_PROCESS_REGISTRY`, and `collectLeaks` ends leftover processes afterwards. Bun does not read `NODE_OPTIONS`, so the driver did not set them; it ended each file's leftover process group instead (counted below).
- **No quick scans first.** `npm test` runs the four quick scans before the suite and stops if one fails; the driver runs them as ordinary files among the others.
- **One isolated folder per file.** `npm test` gives the whole run one isolated home, XDG, hb home and temporary folder; the driver gives each file its own. The test temporary folder (`HB_TEST_TMP`) was `~/.dev-harness/test-tmp` under Node and the hb- folder under Bun, on the same filesystem (`/dev/sdd`).
- **No reporters and no stall dumps.** The driver writes no `HB_TEST_RESULTS` or durations file and sets no `HB_TEST_STALL_DIR`; it reads each file's result from its exit code.
- **No running-suites entry.** The driver does not register in the running-suites folder. With a heavy-check limit set, the concurrency does not depend on that count.
- **`process.execPath` is Bun.** Every test that starts `process.execPath` starts Bun, and every stand-in made by copying `process.execPath` is a copy of Bun. This is the runtime under test, not a difference in setup, but it explains most failures below.

## Suite runs

The runs alternated Node, Bun, Node, Bun. Run time is counted from the moment the slot was taken; the slot wait is apart from it. Every run got its slot at once.

| Run | Started (UTC) | `uptime` load before (1, 5, 15 min) | Slot wait | Run time | Exit code | Files passed | Files failed | Leftover processes ended | Result |
|---|---|---|---|---|---|---|---|---|---|
| Node 1 | 2026-12-09 22:47:42 | 6.97, 11.89, 12.05 | 0.16 s | 1,391.5 s | 0 | 575 | 0 | none reported by `collectLeaks` | finished |
| Bun 1 | 2026-12-09 23:12:31 | 2.82, 10.98, 14.29 | 0.00 s | 3,600.0 s | 1 | 441 | 133 | 1 (`test/deliver-stop.test.mjs`) | **stopped by the cap**; 1 file stopped (`test/run-wait.test.mjs`) |
| Node 2 | 2026-12-10 00:16:34 | 2.66, 1.81, 1.90 | 0.10 s | 1,016.6 s | 1 | 573 | 2 | none reported by `collectLeaks` | finished |
| Bun 2 | 2026-12-10 00:34:29 | 16.71, 16.73, 10.88 | 0.00 s | 3,600.0 s | 1 | 441 | 133 | 3 (`test/ui-restart.test.mjs`) | **stopped by the cap**; 1 file stopped (`test/run-wait.test.mjs`) |

- **Node.** Both runs ran 5,921 tests in 575 files at concurrency 6 (the `# hb-test-concurrency` line said `"value":6`, with 2 running suites in run 1 and 1 in run 2). Run 1 passed 5,907 tests and skipped 14. Run 2 passed 5,905 and failed 2: `test/check-limit.test.mjs` ("arrival order: three waiters take the freed slot in the order they began waiting", `[ 'B', 'C', 'A' ]` against `[ 'A' ]`) and `test/run-detach.test.mjs` ("named run with 0 ms remaining is left supervised and unconfirmed", the timing message). Both passed in run 1.
- **Bun.** Both runs failed the same 133 files and stopped the same one, and the files that reported counts passed 5,105 tests and failed 694 in each run. Two files hang under Bun: in `test/run-wait.test.mjs` "progress lines come while the run goes" and in `test/stale-run-checkpoint.test.mjs` "hb run --wait on a stale run" each wait for a run state the Bun stand-in never reports, until the 1,800 s test timeout. `stale-run-checkpoint` then ended at 1,801 s; `run-wait` has more such tests and was still running at the cap. The other 573 files had all ended 811 s after the slot in run 1 (from the logs' last-write times) and 930 s after it in run 2 (from the driver's recorded start and run time of each file).
- **Wall times are not comparable as they stand.** A Bun run never finished, and 134 of its files failed or were stopped, many early. The 811 to 930 s in which 573 files ended under Bun, against 1,017 to 1,392 s for the whole Node suite, suggests Bun could be faster, but it measures a different amount of work and is not a result. The load also differed between runs (1.81 to 16.73 over five minutes).

## Bun-only failures

All 134 files that failed under Bun in pair 1 (Node 1 and Bun 1) passed under Node in that pair, so all 134 are Bun-only there. In pair 2 (Node 2 and Bun 2) the same 134 files failed or were stopped under Bun; `test/check-limit.test.mjs` and `test/run-detach.test.mjs` failed under Node too, so 132 are Bun-only in pair 2. No file failed only in one Bun run.

The cause is marked from each file's Bun output first, then from its source:

- **runtime (stand-in):** the test builds a stand-in Archon or other tool by copying `process.execPath` and drives it with a `NODE_OPTIONS` `--require`/`--import` shim. Under Bun the copy is Bun, which reads no `NODE_OPTIONS` and takes the first argument as a script (`error: Script not found "workflow"`), so hb reads no run list. 95 files. This also causes the two hangs.
- **runtime (NODE_OPTIONS preload):** a child process gets a fake or a counter through a `NODE_OPTIONS` preload, which Bun does not read. 11 files.
- **runtime (syncBuiltinESMExports):** the test patches a built-in module (`child_process`, `fs`) and calls `syncBuiltinESMExports`, which does not reach the code under test under Bun, so recorded calls are missing (`0 !== 1`). 11 files.
- **runtime (Node-only assertion):** `test/compiled-hb.test.mjs` asserts that "under Node the helper adds nothing"; under Bun the helper adds `BUN_BE_BUN`, as designed. 1 file.
- **runtime (no write error on /dev/full):** `test/dh-787-cli-first-run.test.mjs` expects hb to fail on a stdout write error; under Bun it exited 0. 1 file.
- **runner (node --test):** the test starts `process.execPath --test` or `npm test` and reads `node --test`'s TAP or concurrency output, which Bun's test runner does not give. 6 files.
- **runner (mock API):** the test uses `node:test`'s `mock` API in a way Bun's runner does not support (`The argument 'methodName' must be a method. Received 'tmpdir'`, `mock.module`). 2 files.
- **unknown:** 7 files whose output names no cause this spike could confirm without debugging the test, which it did not do (fixing Bun-only failures is excluded): the three bench files that find no fake `python3` with swebench, `bench-replay-run`, `dh-249-delegation`, `heavy-benchmark` (`Cannot verify the registered Archon project environment`) and `rule-contexts`.

So 119 files fail because of the runtime, 8 because of the runner and 7 for unknown reasons. Paths in the error lines are shortened to `<worktree>` and `<hb- folder>`.

### Every Bun-only file

| # | Test file | Bun status (run 1 / run 2) | Bun-only in pair | First error line (Bun run 1) | Cause |
|---|---|---|---|---|---|
| 1 | `test/activation-holding-list.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly deep-equal: | runtime (stand-in) |
| 2 | `test/archon-engine-listings.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly deep-equal: | runtime (NODE_OPTIONS preload) |
| 3 | `test/archon-gitconfig-detach.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /cannot tell which run this was/. Input: | runtime (stand-in) |
| 4 | `test/archon-projects.test.mjs` | failed / failed | 1, 2 | error: exited 1: error: Script not found "project" | runtime (stand-in) |
| 5 | `test/archon-provider-move.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly deep-equal: | runtime (stand-in) |
| 6 | `test/adjudicate.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: <hb- folder>/adjudicate.test-ZsEmrc/copy-ud8Mp5/home/.dev-harness/tools/archon/test/bun workflow get 11111111-2222-3333-4444-555555555555 --verbose -- | runtime (stand-in) |
| 7 | `test/archon-operator-stop.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: <hb- folder>/archon-operator-stop.test-tphza9/copy-SVVep9/home/.dev-harness/tools/archon/test/bun workflow get 01234567-0000-4000-8000-000000000001 -- | runtime (stand-in) |
| 8 | `test/adjudicate-confirmation.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 9 | `test/backlog-batch-contention.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (syncBuiltinESMExports) |
| 10 | `test/backlog-cache.test.mjs` | failed / failed | 1, 2 | AssertionError: false == true | runtime (syncBuiltinESMExports) |
| 11 | `test/backlog-fetch-window.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (syncBuiltinESMExports) |
| 12 | `test/backlog-fetch-race.test.mjs` | failed / failed | 1, 2 | error: exited 1 before a failed fetch; task.mjs new Mine | runtime (syncBuiltinESMExports) |
| 13 | `test/bench-batch.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: bench needs python3 with the swebench package: run: python3 -m pip install swebench | unknown |
| 14 | `test/bench-cases.test.mjs` | failed / failed | 1, 2 | AssertionError: a sample larger than the dataset | unknown |
| 15 | `test/backlog-write.test.mjs` | failed / failed | 1, 2 | AssertionError: init | runtime (syncBuiltinESMExports) |
| 16 | `test/bench-replay-run.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly deep-equal: | unknown |
| 17 | `test/bench-runner.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: bench needs python3 with the swebench package: run: python3 -m pip install swebench | unknown |
| 18 | `test/check-tier-quick.test.mjs` | failed / failed | 1, 2 | AssertionError: # hb-test-concurrency {"value":null,"runningSuites":1,"cores":20} | runner (node --test) |
| 19 | `test/backlog-workflow-remote.test.mjs` | failed / failed | 1, 2 | TypeError: The argument 'methodName' must be a method. Received 'tmpdir' | runner (mock API) |
| 20 | `test/claude-config-dir.test.mjs` | failed / failed | 1, 2 | AssertionError: the ambient CLAUDE_CONFIG_DIR is removed too | runtime (stand-in) |
| 21 | `test/clean-archive.test.mjs` | failed / failed | 1, 2 | error: Archon did not return every run of this project from its known homes | runtime (stand-in) |
| 22 | `test/check-setup.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (syncBuiltinESMExports) |
| 23 | `test/clean-refused-integration.test.mjs` | failed / failed | 1, 2 | error: Archon did not return every run of this project from its known homes | runtime (stand-in) |
| 24 | `test/clean-progress.test.mjs` | failed / failed | 1, 2 | error: Archon did not return every run of this project from its known homes | runtime (stand-in) |
| 25 | `test/clean-retire.test.mjs` | failed / failed | 1, 2 | error: Archon did not return every run of this project from its known homes | runtime (stand-in) |
| 26 | `test/clean-temp-worktrees.test.mjs` | failed / failed | 1, 2 | error: Archon did not return every run of this project from its known homes | runtime (stand-in) |
| 27 | `test/clean-baseline.test.mjs` | failed / failed | 1, 2 | error: Archon did not return every run of this project from its known homes | runtime (stand-in) |
| 28 | `test/compiled-hb.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly deep-equal: | runtime (Node-only assertion) |
| 29 | `test/deepseek.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /cannot tell which run this was/. Input: | runtime (stand-in) |
| 30 | `test/deliver-check.test.mjs` | failed / failed | 1, 2 | TypeError: null is not an object (evaluating 'result.out.verdict') | runtime (stand-in) |
| 31 | `test/clean.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: this project's release test does not record which hb built it, so hb cannot tell whether it is older than this hb 0.12.407 (9efbaedf04dc); nothing is  | runtime (stand-in) |
| 32 | `test/deliver-stop.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/deliver-stop.test-Bg7Sjx/copy-hEUJtA/home/.dev-harness/tools/archon/test/bun workflow get 00000000-0000-4000-8000-000000000001 --json exited 1: error: | runtime (stand-in) |
| 33 | `test/deliver.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/deliver.test-iml7wQ/copy-4UVJP4/home/.dev-harness/tools/archon/test/bun workflow get 00000000-0000-4000-8000-000000000002 --json exited 1: error: Scri | runtime (stand-in) |
| 34 | `test/dh-1032-task-effort.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 35 | `test/delivery-entry.test.mjs` | failed / failed | 1, 2 | error: Archon is not installed; run: hb tools | runtime (stand-in) |
| 36 | `test/dh-1398-deliver-batch.test.mjs` | failed / failed | 1, 2 | error: cannot establish complete Archon run inventory; nothing launched | runtime (stand-in) |
| 37 | `test/dh-1452-load-awareness.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (stand-in) |
| 38 | `test/dh-1553-retire-scope-fallback.test.mjs` | failed / failed | 1, 2 | error: Archon did not return every run of this project from its known homes | runtime (stand-in) |
| 39 | `test/dh-1585-run-park.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /is running, not paused/. Input: | runtime (NODE_OPTIONS preload) |
| 40 | `test/dh-1591-empty-older-home.test.mjs` | failed / failed | 1, 2 | error: Archon's run list is unreadable | runtime (stand-in) |
| 41 | `test/dh-249-delegation.test.mjs` | failed / failed | 1, 2 | AssertionError: delegate: record an allowance with delegate.mjs approve --spend-usd <N> --provider deepseek | unknown |
| 42 | `test/dh-663-activation-blockers.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: activation refused, nothing written: the runs in progress could not be read (Archon did not answer within 30 seconds, failed, or printed no run list), | runtime (stand-in) |
| 43 | `test/dh-778-step-rtk.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 44 | `test/dh-785-run-estimate.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 45 | `test/dh-787-cli-first-run.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected "actual" to be strictly unequal to: 0 | runtime (no write error on /dev/full) |
| 46 | `test/doctor-evidence.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/doctor-evidence.test-2scbQu/verify-EdhKgE/home/.dev-harness/tools/archon/test/bun workflow get 51e898c4-0000-4000-8000-000000000001 --verbose --json e | runtime (stand-in) |
| 47 | `test/disk-capacity-launch.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /disk: 10\.0 GB free under .*workspaces, below the 15\.0 GB one run needs \(disk\.runGB 15\).*; nothing lau | runtime (stand-in) |
| 48 | `test/check-limit.test.mjs` | failed / failed | 1 | error: timed out waiting for host registration to pause | runtime (stand-in) |
| 49 | `test/fast-lane.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: cannot establish complete Archon run inventory; nothing launched | runtime (stand-in) |
| 50 | `test/gate-fetch-race.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (NODE_OPTIONS preload) |
| 51 | `test/groom-budget.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/groom-budget.test-PPSDTO/hb-groom-budget-BIq6sx/home/.dev-harness/tools/archon/test/bun workflow get over-budget --verbose --json exited 1: error: Scr | runtime (stand-in) |
| 52 | `test/groom-refusal-repaired.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/groom-refusal-repaired.test-DUfrni/hb-repaired-Mr7o6O/home/.dev-harness/tools/archon/test/bun workflow get repaired --verbose --json exited 1: error:  | runtime (stand-in) |
| 53 | `test/groom-exhausted.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/groom-exhausted.test-ho2lN5/hb-exhausted-verify-CQcVu0/home/.dev-harness/tools/archon/test/bun workflow get clean-limit --verbose --json exited 1: err | runtime (stand-in) |
| 54 | `test/groom-rounds.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (stand-in) |
| 55 | `test/groom-baseline.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (syncBuiltinESMExports) |
| 56 | `test/heavy-benchmark.test.mjs` | failed / failed | 1, 2 | error: Cannot verify the registered Archon project environment | unknown |
| 57 | `test/hornbook-text.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: activation refused, nothing written: the runs in progress could not be read (Archon did not answer within 30 seconds, failed, or printed no run list), | runtime (stand-in) |
| 58 | `test/hornbook-workflow-names.test.mjs` | failed / failed | 1, 2 | AssertionError: { | runtime (stand-in) |
| 59 | `test/host.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: this project's release current does not record which hb built it, so hb cannot tell whether it is older than this hb 0.12.407 (9efbaedf04dc); nothing  | runtime (stand-in) |
| 60 | `test/harness.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/harness.test-TFswIc/hb-test-csvZSX/home/.hornbook/tools/archon/test/bun workflow get one --verbose --json exited 1: error: Script not found "workflow" | runtime (stand-in) |
| 61 | `test/integrate-candidates.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (stand-in) |
| 62 | `test/integrate-final-status.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (stand-in) |
| 63 | `test/integrate-ledger-race.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/integrate-ledger-race.test-kTLAh9/hb-integrate-home-BMxLCI/.dev-harness/tools/archon/test/bun workflow runs --limit 1000 --json exited 1: error: Scrip | runtime (stand-in) |
| 64 | `test/integrate-load-sensitive.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/integrate-load-sensitive.test-Sc7ztl/hb-integrate-home-TrZljM/.dev-harness/tools/archon/test/bun workflow runs --limit 1000 --json exited 1: error: Sc | runtime (stand-in) |
| 65 | `test/integrate-ordinary-reuse.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: cannot establish complete Archon run inventory; nothing launched | runtime (stand-in) |
| 66 | `test/integrate-pins.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (stand-in) |
| 67 | `test/integrate-finish.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/integrate-finish.test-Una9bZ/hb-integrate-home-vNOzeb/.dev-harness/tools/archon/test/bun workflow runs --limit 1000 --json exited 1: error: Script not | runtime (stand-in) |
| 68 | `test/integrate-recovery-2.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: <hb- folder>/integrate-recovery-2.test-4DMiBS/hb-integrate-home-mnP2Jv/.dev-harness/tools/archon/test/bun workflow runs --limit 1000 --json exited 1:  | runtime (stand-in) |
| 69 | `test/integrate-recovery.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: <hb- folder>/integrate-recovery.test-K7EsNA/hb-integrate-home-S1jJBJ/.dev-harness/tools/archon/test/bun workflow runs --limit 1000 --json exited 1: er | runtime (stand-in) |
| 70 | `test/integrate-runs.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (stand-in) |
| 71 | `test/integrate-setup-reuse.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: cannot establish complete Archon run inventory; nothing launched | runtime (stand-in) |
| 72 | `test/integrate-target-failure.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (stand-in) |
| 73 | `test/integrate-tier-reuse-quick.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: cannot establish complete Archon run inventory; nothing launched | runtime (stand-in) |
| 74 | `test/integrate-tier-reuse.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: cannot establish complete Archon run inventory; nothing launched | runtime (stand-in) |
| 75 | `test/integrate-workflow-remote.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: cannot establish complete Archon run inventory; nothing launched | runtime (stand-in) |
| 76 | `test/integration-branch.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (syncBuiltinESMExports) |
| 77 | `test/legacy-names.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/legacy-names.test-wMezdG/iso-hb-home/.dev-harness/tools/archon/0.17.2/archon-linux-x64 workflow get legacy-run --verbose --json exited 1: error: Scrip | runtime (stand-in) |
| 78 | `test/lfs-parallel-checkout.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 79 | `test/metrics-cli.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (NODE_OPTIONS preload) |
| 80 | `test/metrics-compare.test.mjs` | failed / failed | 1, 2 | AssertionError: Values have same structure but are not reference-equal: | runtime (NODE_OPTIONS preload) |
| 81 | `test/lfs-runs.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 82 | `test/models-run.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/models-run.test-yLUZSD/models-run-v5BPHr/home/.hornbook/tools/archon/test/bun workflow get run-models --verbose --json exited 1: error: Script not fou | runtime (stand-in) |
| 83 | `test/probe.test.mjs` | failed / failed | 1, 2 | AssertionError: the fixture git calls are recorded: 0 | runtime (syncBuiltinESMExports) |
| 84 | `test/process-leaks.test.mjs` | failed / failed | 1, 2 | AssertionError: # hb-test-concurrency {"value":10,"runningSuites":1,"cores":20} | runner (node --test) |
| 85 | `test/profile-backlog.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly deep-equal: | runtime (NODE_OPTIONS preload) |
| 86 | `test/plugin-prefix.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runner (mock API) |
| 87 | `test/provider-profiles-pi-launch.test.mjs` | failed / failed | 1, 2 | AssertionError: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 88 | `test/provider-profiles-run.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 89 | `test/provider-profiles-build.test.mjs` | failed / failed | 1, 2 | AssertionError: [{"name":"archon validate fixture-bash","ok":false,"detail":"error: Script not found \"validate\""},{"name":"archon validate fixture-flow","ok":false,"det | runtime (stand-in) |
| 90 | `test/provider-profiles-shipped.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 91 | `test/providers.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /cannot tell which run this was/. Input: | runtime (stand-in) |
| 92 | `test/quota-stop.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (NODE_OPTIONS preload) |
| 93 | `test/quota-failover.test.mjs` | failed / failed | 1, 2 | TypeError: null is not an object (evaluating 'settled.out.recorded.delivery') | runtime (stand-in) |
| 94 | `test/private-workflow-project.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: hornbook-integrate has no # hb:about line for the workflow, step provenance, step candidate, step final-gate; the hb-archon skill says how to write on | runtime (stand-in) |
| 95 | `test/retired-branch-targets.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 96 | `test/route-hold.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/route-hold.test-FJnUFu/run-retro-home-8M73VC/.dev-harness/tools/archon/test/bun workflow get 0a1b2c3d-0000-4000-8000-000000000001 --verbose --json exi | runtime (stand-in) |
| 97 | `test/rule-contexts.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly deep-equal: | unknown |
| 98 | `test/run-cli-fallback.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /cannot tell which run this was/. Input: | runtime (stand-in) |
| 99 | `test/recheck.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 100 | `test/run-interrupted.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/run-interrupted.test-cQJiRt/copy-Ls9yEm/home/.dev-harness/tools/archon/test/bun workflow get 00000000-0000-4000-8000-000000000191 --json exited 1: err | runtime (stand-in) |
| 101 | `test/run-message.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 102 | `test/run-network-steps.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly deep-equal: | runtime (syncBuiltinESMExports) |
| 103 | `test/launch-failed-workspace.test.mjs` | failed / failed | 1, 2 | AssertionError: { | runtime (stand-in) |
| 104 | `test/run-preflight.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /cannot tell which run this was/. Input: | runtime (stand-in) |
| 105 | `test/run-release.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/run-release.test-QGTrVX/home/.hornbook/tools/archon/test/bun workflow get run-1 --verbose --json exited 1: error: Script not found "workflow" | runtime (stand-in) |
| 106 | `test/run-resume.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: run 00000000-0000-4000-8000-000000000001 cannot be read: <hb- folder>/run-resume.test-bKp2TZ/run-resume-gXPMkk/home/.dev-harness/tools/archon/test/bun | runtime (stand-in) |
| 107 | `test/run-retire.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /hb run --check cccccccc-3333-4333-8333-333333333333 --as claude:retire/. Input: | runtime (stand-in) |
| 108 | `test/run-retrospective-2.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: <hb- folder>/run-retrospective-2.test-Y8okFW/run-retro-home-lQ3U6M/.dev-harness/tools/archon/test/bun workflow get 0a1b2c3d-0000-4000-8000-00000000000 | runtime (stand-in) |
| 109 | `test/run-retrospective.test.mjs` | failed / failed | 1, 2 | SyntaxError: JSON Parse error: Unexpected EOF | runtime (stand-in) |
| 110 | `test/run-reused-skills.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/run-reused-skills.test-uvshJZ/home/.dev-harness/tools/archon/test/bun workflow get run-1 --verbose --json exited 1: error: Script not found "workflow" | runtime (stand-in) |
| 111 | `test/run-settled-check.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: <hb- folder>/run-settled-check.test-y4eDsG/run-retro-home-RuAuQU/.dev-harness/tools/archon/test/bun workflow get 0a1b2c3d-0000-4000-8000-000000000001  | runtime (stand-in) |
| 112 | `test/run-start-commit.test.mjs` | failed / failed | 1, 2 | error: <hb- folder>/run-start-commit.test-YvCgUX/run-start-jL6Pay/home/.hornbook/tools/archon/test/bun workflow get run-start --verbose --json exited 1: error: Script not | runtime (stand-in) |
| 113 | `test/run-suggestions.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: <hb- folder>/run-suggestions.test-f7DBfq/run-sg-home-yhR1g5/.dev-harness/tools/archon/test/bun workflow get 0a1b2c3d-0000-4000-8000-000000000111 --ver | runtime (stand-in) |
| 114 | `test/run-cancel.test.mjs` | failed / failed | 1, 2 | error: owned run ended before stand-in run: Error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 115 | `test/run-workflow-remote.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: <hb- folder>/run-workflow-remote.test-S9PuPy/hb-backlog-kHeAO2/home/.dev-harness/tools/archon/test/bun workflow get 00000000-0000-4000-8000-0000000000 | runtime (stand-in) |
| 116 | `test/running-suites.test.mjs` | failed / failed | 1, 2 | AssertionError: # hb-test-concurrency {"value":6,"runningSuites":1,"cores":20} | runner (node --test) |
| 117 | `test/pump-monitor.test.mjs` | failed / failed | 1, 2 | AssertionError: [] | runtime (NODE_OPTIONS preload) |
| 118 | `test/spend-limits.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 119 | `test/stall-dump.test.mjs` | failed / failed | 1, 2 | AssertionError: 4 \| import { armStallDump } from "file://<worktree>/test/stall-dump.mjs"; | runner (node --test) |
| 120 | `test/step-cap.test.mjs` | failed / failed | 1, 2 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 121 | `test/suite-files.test.mjs` | failed / failed | 1, 2 | AssertionError: # hb-test-concurrency {"value":10,"runningSuites":1,"cores":20} | runner (node --test) |
| 122 | `test/test-timeout.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /^not ok 1 - never settles$/m. Input: | runner (node --test) |
| 123 | `test/tools-announce.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: fetching rtk 0.48.0: rtk, size unknown, from https://github.com/rtk-ai/rtk/releases/download/v0.48.0/rtk to <hb- folder>/tools-announce.test-fXRNT7/to | runtime (NODE_OPTIONS preload) |
| 124 | `test/run-preflight-readiness.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: cannot establish complete Archon run inventory; nothing launched | runtime (stand-in) |
| 125 | `test/trial-fixture.test.mjs` | failed / failed | 1, 2 | AssertionError: The input did not match the regular expression /10 !== 20/. Input: | runtime (NODE_OPTIONS preload) |
| 126 | `test/trust.test.mjs` | failed / failed | 1, 2 | AssertionError: <hb- folder>/trust.test-UyCeoS/trust-znd7Mp/home changed | runtime (stand-in) |
| 127 | `test/run-detach.test.mjs` | failed / failed | 1 | error: Archon did not answer with this project's run list; nothing launched | runtime (stand-in) |
| 128 | `test/run-record-survives-activation.test.mjs` | failed / failed | 1, 2 | error: timed out waiting for the stand-in run | runtime (stand-in) |
| 129 | `test/uninstall-all-local.test.mjs` | failed / failed | 1, 2 | AssertionError: hb: this project's release test does not record which hb built it, so hb cannot tell whether it is older than this hb 0.12.407 (9efbaedf04dc); nothing is  | runtime (stand-in) |
| 130 | `test/validate.test.mjs` | failed / failed | 1, 2 | AssertionError: [{"name":"install and verify","ok":true,"detail":""},{"name":"archon validate fixture-bash","ok":false,"detail":"error: Script not found \"validate\""},{" | runtime (stand-in) |
| 131 | `test/upgrade-readiness.test.mjs` | failed / failed | 1, 2 | AssertionError: active release: ready-1.1.0 | runtime (NODE_OPTIONS preload) |
| 132 | `test/windows-hidden.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected values to be strictly equal: | runtime (syncBuiltinESMExports) |
| 133 | `test/stale-run-checkpoint.test.mjs` | failed / failed | 1, 2 | AssertionError: Expected "actual" to be strictly unequal to: | runtime (stand-in) |
| 134 | `test/run-wait.test.mjs` | stopped / stopped | 1, 2 | AssertionError: hb: <hb- folder>/run-wait.test-UN5588/run-wait-xoRMWj/home/.dev-harness/tools/archon/0.14.0/bun workflow get abcdef01-2345-4789-abcd-ef0123456789 --verbos | runtime (stand-in) |

## Start-up

Each command ran 5 times under each runtime from the worktree, interleaved (Node first in odd rounds, Bun first in even ones), as `node bin/hb.mjs ...` and `<hb- folder>/bun/bin/bun bin/hb.mjs ...`, timed as the wall time of a `spawnSync` call. The load is the 1-minute load average just before each call. The runs were made on 2026-12-10 between 00:55:49 and 00:56:07 UTC, while Bun run 2 had only its two hanging files left, both idle in a timeout.

| Command | Round | Order | Node (ms) | Bun (ms) | Load before (Node / Bun) |
|---|---|---|---|---|---|
| `hb --version` | 1 | Node first | 561 | 298 | 17.54 / 17.54 |
| `hb --version` | 2 | Bun first | 494 | 302 | 17.54 / 17.54 |
| `hb --version` | 3 | Node first | 480 | 266 | 17.54 / 17.54 |
| `hb --version` | 4 | Bun first | 465 | 302 | 17.54 / 17.54 |
| `hb --version` | 5 | Node first | 551 | 286 | 17.54 / 17.54 |
| `hb task status DH-1753 --no-fetch` | 1 | Node first | 5,481 | 581 | 17.54 / 18.52 |
| `hb task status DH-1753 --no-fetch` | 2 | Bun first | 798 | 539 | 18.52 / 18.52 |
| `hb task status DH-1753 --no-fetch` | 3 | Node first | 790 | 645 | 18.52 / 18.52 |
| `hb task status DH-1753 --no-fetch` | 4 | Bun first | 871 | 586 | 18.52 / 18.52 |
| `hb task status DH-1753 --no-fetch` | 5 | Node first | 736 | 513 | 19.20 / 19.20 |

| Command | Node median | Bun median | Bun against Node |
|---|---|---|---|
| `hb --version` | 494 ms | 298 ms | 40% less |
| `hb task status DH-1753 --no-fetch` | 798 ms | 581 ms | 27% less |

Every call exited 0 and printed the same first line under both runtimes (`hb 0.12.407 revision 0014d3453cee…` and `DH-1753 IMPLEMENTING`). The first `status` call, under Node, was a cold read that filled the ledger cache, which both runtimes share (DH-1505); the median of five is not moved by it.

**DH-122 did not hold.** DH-122 found Bun slower at start-up, 918 ms against 756 ms, with a Bun fetched through npx. Here Bun 1.4.2 was faster in every one of the 10 pairs: by 145 to 285 ms, and by 4,900 ms in the cold first `status` pair.

## Clean-up

After the last run, on 2026-12-10 at 01:41 UTC: `pgrep -f /tmp/hb-dh1753-uIJ7` listed no process apart from the shell running it, and `ps` found none started from the folder. The folder, with Bun, the throwaway scripts and every run's logs, was then deleted (`test -e` exits 1). It was the only hb- folder this spike made; each Bun test file's isolated folder sat inside it and was removed when the file ended. `command -v bun` printed nothing before and after the spike (exit 1).

## Recommendation

**Keep Node for development.**

The reason is the failures, not the speed. Under Bun 134 of the 575 test files (23%) fail in every run, two of them by hanging until their 1,800 s test timeout, so no Bun run finished inside its 3,600 s cap, while both Node runs finished in 1,017 to 1,392 s. Of the 134, 119 fail because the suite's fakes depend on Node itself (stand-ins and preloads through `NODE_OPTIONS`, built-ins patched with `syncBuiltinESMExports`), 8 because they start or mock Node's own test runner, and 7 for causes not yet known. Until those fakes work under both runtimes, the suite cannot judge a change under Bun, and a development runtime without a working suite would lower quality (G2) to gain speed (G1).

The speed gain is real and worth a separate task. Bun started hb 27% to 40% faster (median 298 against 494 ms for `hb --version`, 581 against 798 ms for `hb task status`), which also reverses DH-122. The 573 files that ended under Bun did so within 811 to 930 s, which suggests a faster suite once the failures are gone. A follow-up that makes the stand-ins and preloads runtime-neutral, and then repeats this measurement on a suite that passes under Bun, would show whether the gain holds; until then development stays on Node.

Remeasured after the fakes were fixed: [DH-1914, the suite and start-up under Bun measured again](dh-1825-bun-remeasure.md).
