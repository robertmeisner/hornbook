# DH-2432: the macOS test failures, listed

The first real macOS run of the suite failed 54 tests and cancelled 2. This page lists every failing entry of that run with its likely cause and the child task that owns the fix, so each child of DH-2432 starts from an exact list. It changes no test and no source; the causes are hypotheses read from the log, not proven on a Mac.

## The run

- Hosted CI run [50525652397](https://github.com/robertmeisner/hornbook/actions/runs/50525652397), the `macos-latest` job (job 155900589402), 2026-12-19, main at `f86714f0fb`, release hornbook-0.12.684. The leg runs with `continue-on-error`, so CI stays green; `npm test` ran 77 minutes (`duration_ms 4595996`).
- The log is read with `gh run view 50525652397 --repo robertmeisner/hornbook --job 155900589402 --log` (13509 lines).
- Summary lines (log lines 12158 to 12162): `ℹ tests 8174`, `ℹ pass 8000`, `ℹ fail 54`, `ℹ cancelled 2`, `ℹ skipped 118`.
- The recap after `✖ failing tests:` (log line 12167) holds 55 entries. `test/process-leaks.mjs` is three of them and has one row below, so the table has 53 rows.
- The gap between 54 + 2 = 56 counted by the runner and the 53 rows: the recap lists 55 entries, one fewer than the 56 the runner counts, and the two repeats of `process-leaks.mjs` fold into its one row (55 - 2 = 53). The two cancelled tests are most likely the two whole-file timeouts (`test/build-flow.test.mjs` and `test/gate-stop.test.mjs`, 1800 s each), which the table lists as rows beside the subtests of `gate-stop`.

## Causes and owners

| Cause class | Rows | What it means |
|---|---|---|
| process identity | 19 | The code or the test cannot tell which process is which: it reads Linux-only `/proc` (`/proc/<pid>/stat`, `/proc/self/status`, `scandir '/proc'`), which macOS does not have, so a holder cannot be proven live or gone and a process list comes back unreadable. Includes the line `hb: this hb cannot tell which agent session calls it here`. |
| lock holder | 14 | A delivery or launch lock is reported as held by a live process (`delivery lock held by process ...`), in a scratch project where nothing holds it: the holder check reads `/proc` and cannot show the holder ended. |
| helper or timing | 10 | A test waits for a helper process or a record to appear and gives up (`timed out waiting for ...`), or a read ends too early; the helper is not seen the way it is on Linux. |
| other | 7 | No cause is clear from the log alone. |
| whole-file timeout | 2 | A test file ran past its 1800 s limit after its subtests timed out. |
| file-name encoding | 1 | The test creates a non-UTF-8 file name, which the macOS file system (APFS) refuses. |

Owners: DH-2434 (launch and delivery locks), DH-2435 (check gate, limits and heavy-check slots), DH-2436 (maintenance guard and step boundary), DH-2437 (leak guard and helpers that wait on processes) and DH-2438 (the remaining failures), as set in DH-2432. The owner of each row is the child DH-2432 names for its test file; the `cannot tell which agent session` line shows up in files of more than one child (DH-2434, DH-2437, DH-2438), so those children can share one fix.

## The failing tests

| Test file | Test name | Message | Cause class | Owner |
|---|---|---|---|---|
| `test/activation-launch-wait.test.mjs` | activation waits for a launch to be named and then takes the reservation | `activation refused, nothing written: ... delivery lock held by process 3281 ... for task DH-1` | lock holder | DH-2434 |
| `test/activation-launch-wait.test.mjs` | the wait is announced once, naming the launch | the same `activation refused` error (lock held by process 3281) | lock holder | DH-2434 |
| `test/activation-launch-wait.test.mjs` | a launch held past the bound is refused with the reservation phrase | `The validation function is expected to return "true". Received false`: the refusal text lacks the reservation phrase | lock holder | DH-2434 |
| `test/process-leaks.mjs` | (leak guard, three entries) the leak guard test | `leaked child process from` test/archon-engine-listings.test.mjs (pid 55441, 55442, 55485); the same entry appears for test/dh-1591-empty-older-home.test.mjs (pid 84400, 84401) and test/launch-pid-reuse.test.mjs (pid 6970, 6997): one row for the three | process identity | DH-2437 |
| `test/backlog-workflow-remote.test.mjs` | a non-UTF-8 origin path cannot be mistaken for a distinct local repository | `EILSEQ: illegal byte sequence, symlink` on the test's non-UTF-8 link name | file-name encoding | DH-2438 |
| `test/build-flow.test.mjs` | test/build-flow.test.mjs | `test timed out after 1800000ms`; its subtests are not in the recap | whole-file timeout | DH-2438 |
| `test/check-limit.test.mjs` | a live holder keeps its slot, a reused PID is reclaimed, and an incomplete or unverifiable lock stays in place | `timed out waiting for the helper process to appear` | helper or timing | DH-2435 |
| `test/check-limit.test.mjs` | a gate killed abruptly leaves a slot that is reclaimed only after its check tree stopped | `timed out waiting for the supervisor to be recorded` | helper or timing | DH-2435 |
| `test/check-limit.test.mjs` | SIGTERM ends the running check, releases the slot after its tree stopped, and exits 143 | `timed out waiting for the supervisor to be recorded` | helper or timing | DH-2435 |
| `test/clean-baseline.test.mjs` | hb clean removes the baseline checkouts of ended runs and keeps every one a run may still use | `the gate did not reach its baseline check: heavy checks: waiting for a slot; held by slot 1 (unverifiable: no start time to distinguish PID reuse)` | process identity | DH-2435 |
| `test/clean-baseline.test.mjs` | a baseline checkout that a run started to use after the listing is not removed | the same `unverifiable: no start time to distinguish PID reuse` wait | process identity | DH-2435 |
| `test/deliver-build-lock.test.mjs` | hb deliver waits for another task's launch to give the project lock back, then goes on | `The input was expected to not match /^delivery lock held by process/`: the launch lock is still held | lock holder | DH-2434 |
| `test/deliver-build-lock.test.mjs` | a launch of another task that keeps the project lock past the wait is refused as a launch, not a delivery | `The input did not match /launch/`: the refusal does not name a launch | lock holder | DH-2434 |
| `test/deliver-build-lock.test.mjs` | a refusal by another task's launch says the holder is a launch | `did not match /^delivery lock held by process ... the holder is a launch/` | lock holder | DH-2434 |
| `test/deliver-build-lock.test.mjs` | a launch of the same task still refuses its hb deliver at once | `did not match /wait for that delivery to finish/` | lock holder | DH-2434 |
| `test/deliver-build-lock.test.mjs` | under admission auto, the relock after a build waits for another task's launch and goes on into the integration | `{"outcome":"blocked", ... "reason":"delivery lock held by process 80421 ..."}` where the build goes on | lock holder | DH-2434 |
| `test/dh-1345-session-brief-cache.test.mjs` | a timed-out live read prints the saved summary with its age | `the saved lines, whole and in order`: actual `[]` | other | DH-2437 |
| `test/dh-1345-session-brief-cache.test.mjs` | a successful read saves the summary | `the output the hook printed`: `hb brief: summary unavailable (node:fs:440)` in place of the saved summary | other | DH-2437 |
| `test/dh-1345-session-brief-cache.test.mjs` | a timeout starts one background refresh | `the background refresh saved the summary` after 22.9 s | helper or timing | DH-2437 |
| `test/dh-1585-run-park.test.mjs` | park refuses a run that is not paused or an actor that may not park | `hb: this hb cannot tell which agent session calls it here` before the expected `is running, not paused` text | process identity | DH-2437 |
| `test/dh-1722-cross-run-signal.test.mjs` | DH-1722: the end of one run in a shared engine home sends no SIGTERM to another running run | `ENOENT: no such file or directory, open '.../long.out'` | helper or timing | DH-2437 |
| `test/dh-208-codex-hook-trust.test.mjs` | approval is bound to the hook path, command, and Codex home | `Expected 'project hook (trusted)'`, actual `'project hook (trust state unknown)'` | other | DH-2438 |
| `test/doctor-coverage.test.mjs` | RTK approval, pin and explicit call without rewrite | `Expected 'project hook (trusted)'`, actual `'project hook (trust state unknown)'` | other | DH-2438 |
| `test/gate-machine-snapshot.test.mjs` | a build check records the other holders and test runs at admission; an unlistable process folder records null and nothing else changes | `Expected a holders and suites record`, actual `null`: the process list is unreadable | process identity | DH-2435 |
| `test/gate-rounds.test.mjs` | a failing check setup leaves the deferred fix round retryable | `GATE FAILED: post-fix 1: cannot retry: attempt owner or check tree is live or unknown` | process identity | DH-2435 |
| `test/gate-stop.test.mjs` | a killed gate cannot leave its check group running (orphan) | `timed out waiting for the record in pid.check` | helper or timing | DH-2435 |
| `test/gate-stop.test.mjs` | the gate never signals a historical supervisor group | `timed out waiting for the record in pid.check` | helper or timing | DH-2435 |
| `test/gate-stop.test.mjs` | a gate stopped by its own signal exits with 128 plus the signal number and ends its check | `timed out waiting for the record in pid.check` | helper or timing | DH-2435 |
| `test/gate-stop.test.mjs` | test/gate-stop.test.mjs | `test timed out after 1800000ms`; its three subtests above are listed apart | whole-file timeout | DH-2435 |
| `test/gate-timeout.test.mjs` | d: a check that exits on its own is not ended by the limit, keeps its own status, and does not wait for its output to close | `the recorded grandchild's identity was not still live when the gate returned: {"state":"gone"}` | helper or timing | DH-2435 |
| `test/heavy-benchmark.test.mjs` | streams test output without rereading the writable log and rejects an interrupted test command | `Expected true`, actual `undefined` for the interrupted test command | other | DH-2435 |
| `test/heavy-holders.test.mjs` | a busy process list counts each test run once per tree, by whether it runs under a slot; an unlistable list gives null | `Expected a holders and suites record`, actual `null`: the process list is unreadable | process identity | DH-2435 |
| `test/launch-release.test.mjs` | release switch waits for all three listings and verifies the checkout before spawn | `activation refused ... delivery lock held by process 8232 ... for task DH-2` | lock holder | DH-2434 |
| `test/maintain-guard.test.mjs` | activity and protection: a recent file, a .hb-keep and a live working folder each stop a proposal | `a .hb-keep inside` still reports `idle` and a checkTemp entry | process identity | DH-2436 |
| `test/maintain-guard.test.mjs` | git-safe: an untracked file and a worktree commit on no remote-tracking branch stop a proposal | `The input did not match /worktrees\/x.*precious\.txt/`; the text is `/proc is missing, so no process can be ruled out` | process identity | DH-2436 |
| `test/maintain-guard.test.mjs` | attribution and keep: a folder outside every root is dropped, one that passes all five is kept with each proof | `.../p/build/old kept:` the list holds an entry dropped for `attribution` (`outside the project ...`) where the test expects every proof to pass | process identity | DH-2436 |
| `test/maintain-guard.test.mjs` | tier and check: the kind sets the tier and batch, and check names a kept entry with no apply command | `Expected values to be strictly deep-equal` on the kind, tier and batch list | process identity | DH-2436 |
| `test/maintain-guard.test.mjs` | evidence.json in the shape maintain-evidence writes names the project and the Archon workspace | `reason: idle`, `detail: /proc is missing, so no process can be ruled out` | process identity | DH-2436 |
| `test/maintain-upkeep.test.mjs` | #1 a fresh project with no tasks and no entries gets every upkeep kind as an empty list | `processes: {"unavailable":"ENOENT: no such file or directory, scandir '/proc'"}` | process identity | DH-2436 |
| `test/orientation.test.mjs` | the test seams count only under the test runner | `Expected null`, actual `{ unknown: true }` | other | DH-2437 |
| `test/process-tree.test.mjs` | a process the test did not start is refused with no time and with another process's time | `the two started at different times` | process identity | DH-2435 |
| `test/record-lock-stale.test.mjs` | clearRecordLocks goes on as soon as a younger lock file is gone, without waiting for it to age | `did not return within 10000 ms` | helper or timing | DH-2437 |
| `test/run-detach.test.mjs` | a task launch deferred by the project delivery lock says how long the lock is held and to retry | `hb: this hb cannot tell which agent session calls it here`, then `launch deferred: delivery lock held by process 82790` | process identity | DH-2437 |
| `test/run-message.test.mjs` | #7 --message-file reads UTF-8, strips only a BOM and trailing line breaks, and refuses bad uses | `hb: this hb cannot tell which agent session calls it here` in the expected output | process identity | DH-2437 |
| `test/run-preflight-readiness.test.mjs` | hb run status abc123 is refused with a hint | `did not match /^hb: status is not a workflow of the active release/`: the same `cannot tell which agent session` line comes first | process identity | DH-2438 |
| `test/shipped-pins.test.mjs` | locked upgrade reuses a cached pin and refuses missing or changed pins and component arguments | `Expected true`, actual `false` for the locked upgrade | other | DH-2438 |
| `test/step-boundary-claude.test.mjs` | doctor, preflight and a launch give one reason for a ready setup, a missing key and an invalid executable | `a missing key`: actual `step boundary: unavailable (only Linux x64 is supported)` | process identity | DH-2436 |
| `test/task-launch.test.mjs` | last place admits ten builds and defers two until capacity returns | `hb: this hb cannot tell which agent session calls it here`, then `launch deferred: delivery lock held by process 85390` | lock holder | DH-2434 |
| `test/task-launch.test.mjs` | lower limit counts pending builds in warn mode | the same `cannot tell which agent session` and `launch deferred` lines (process 88680) | lock holder | DH-2434 |
| `test/task-launch.test.mjs` | lower limit counts pending builds in refuse mode | `did not match /task-run limit 1 reached: active count 1/`: the `launch deferred` line (process 92453) comes instead | lock holder | DH-2434 |
| `test/task-launch.test.mjs` | completed abandoned attempts free capacity and previous engines count only toward parallel.max | `did not match /parallel\.max 10 reached/`: the `launch deferred` line (process 99381) comes instead | lock holder | DH-2434 |
| `test/task-launch.test.mjs` | last place stays available when a build is named and confirmed during inventory | `delivery lock held by process 65381 ... for task DH-1` from `deferredLaunch` | lock holder | DH-2434 |
| `test/tools-announce.test.mjs` | AC 5, AC 6: hb tools announces each missing tool on stderr before downloading, leaves JSON on stdout, and is silent about installed ones | `hb: this hb cannot tell which agent session calls it here` is the first stderr line, not in the expected list | process identity | DH-2438 |
