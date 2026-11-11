# Testing this repository

The rules for writing tests are in the [hb-testing skill](../components/delivery/skills/hb-testing/SKILL.md), which ships to every project. This page covers what is specific to this repository: its test helpers, its time budgets, how to measure a file, and how to test logic without starting processes.

## Which files run

In this repository only files named `*.test.mjs` under `test/` are tests: `npm test` runs `node test/run-suite.mjs`, which starts `node --test` on `test/**/*.test.mjs` and nothing else, with the cap in [Several builds at once](#several-builds-at-once) when several test runs are going at once. Helpers and fixtures may live under `test/`, including `test/fixtures/`; they do not run as test files, so a fixture that needs arguments does not fail the suite. A test file must therefore be named `*.test.mjs` and sit under `test/`, or `npm test` skips it.

## Helpers

- **test/test-root.mjs** names the root with `testRoot` and has no side effects. **test/temp-root.mjs** re-exports `testRoot` and gives every test one temporary root. `TEST_TMP` is a folder of its own for the current test-file process, made under the root and removed when the file ends. The root is `HB_TEST_TMP` when that is set and not empty, otherwise `~/.dev-harness/test-tmp`. A relative `HB_TEST_TMP` is resolved against the runner's working folder, and the resolved root is written back to `HB_TEST_TMP`, so a child process started in another folder uses the same root. A runner that may not write to the home folder, such as a sandboxed agent, sets `HB_TEST_TMP` to a folder it may write to. The root sits inside `~/.dev-harness`, so a person can exclude that one folder from antivirus scanning, which makes the git-heavy tests much faster on Windows. The same temp-root sets `ARCHON_HOME` to `archon-home` inside `TEST_TMP`, so an Archon that a test starts registers its projects there and not in the person's own Archon home; the folder goes with `TEST_TMP`. The runner (`test/run-suite.mjs`) gives each test process its own home, XDG and hb folders and an empty global Git config with no system config (`isolatedEnv` in `test/run-suite.mjs`), all under a folder the runner makes in the root and removes at the end, and `HB_TEST_TMP` is set to that root. So no test reads or changes the person's Git settings, including a file that does not import `temp-root.mjs`. `HB_TEST_REAL_HOME` is the account's profile folder, which the tests use where they need the real pinned Archon: `os.homedir()` follows the overridden home, and this does not.
- **test/backlog-helpers.mjs** builds backlog projects with real git:
  - `git(cwd, ...args)` runs git and returns trimmed stdout.
  - `makeProject()` makes a bare remote and a clone `p` with one commit under a fresh folder in `TEST_TMP`, and returns `{ root, remote, project }`.
  - `clone(root, remote, name)` clones the remote, sets a test identity and copies the task script into `.harness/bin`.
  - `task(project, args, { as, env, fail, anyExit })` runs the task script in a child process; it returns parsed JSON for `--json` calls, and stderr when `fail` is set and the command fails as expected.
  - `setup(n)` is `makeProject()` plus `init` and `n` refined tasks `DH-1` to `DH-n`.
  - `snapshot(name, build)` runs `build()` once per name in the test-file process and returns a fresh copy for every call, with the remote URL and backlog worktrees moved into the copy. A copy it cannot make self-contained is refused, not returned, with the Git version (or `Git version unreadable`) and both folders in the error. Git 2.43, the Ubuntu 24.04 default, was observed leaving a copied backlog worktree pointing at the original after `git worktree repair`; Git 2.56 was observed to pass. No other release was measured, so the helper states no minimum.
  - `fixtures` names the common states, each a snapshot built from the one before: `tasks(n)`, `ready()`, `claimed()` and `at(stage)`.
- **Ending started processes.** Each case of `test/process-tree.test.mjs` and `test/gate-stop.test.mjs`, and each case added to `test/run-cancel.test.mjs` and `test/run-detach.test.mjs`, ends what it starts in its own cleanup, with `endTree` from `components/backlog/lib/process-tree.mjs`, before its folder is removed. Where hb's own stop cannot reach a process, such as the Windows descendant of a timed call, the started process writes its pid to a file in the case's folder and the cleanup ends that pid. The timeout regression exercises shell and grandchild cleanup on both platforms. Long-lived fixtures must register owned cleanup before assertions; an exited or reused PID must never be signalled.
- **Process starts** in a test pass `windowsHide: true`, so no console window opens on Windows; `test/windows-hidden.test.mjs` checks every start in the code and fails one that does not.
- **Known limits of that static check:** it reads the syntax of each file and never runs it, so it follows only what the file writes. (1) A getter, setter or method named `windowsHide` is caught when it is written in the options literal after a literal `windowsHide`; a getter defined elsewhere is not followed, but a call whose options come from outside its literal is flagged, so no such call passes. (2) A saved alias of a child_process member is followed only where the file restores the member, or patches it with a function written in place that forwards its three parameters, in order, to the alias; a patch to a function written elsewhere is not followed, and any other use of the alias is reported. (3) A forwarding wrapper is not followed across modules: a call to a helper that passes its caller's options on is not checked at that call, and the start inside the helper is checked in the helper's own file, where its options must be a literal. Beyond these: a module reached other than by `import` or `require` of `child_process`, such as `createRequire(...)('child_process')`, `process.binding` or a global object, is not seen; code that `eval` or `new Function` runs from a string is seen only when the string contains the text `child_process`; and a slash after a `)` or `}` counts as division except after an `if`, `while`, `for` or `with` condition or a block, so a regular expression in another position can hide code from the scan.
- **test/count-git.mjs** counts git processes: run the task script as `node --import <file URL of count-git.mjs> task.mjs ...` with `HB_TEST_GIT_LOG` naming a file, and it appends one JSON line per git process.
- **test/dead-pid.mjs** gives a test a process that has ended. A test that needs a process which has ended uses `DEAD_PID` from `test/dead-pid.mjs`, never the number of a process it has ended, because another program can take a freed pid within seconds. `DEAD_PID` is 2147483647 (2^31 - 1), a number no process holds on Windows or Linux. `installDeadPid()`, called once per file, makes the liveness check that `gone()` in `src/archon.mjs` makes on `DEAD_PID` answer ESRCH; every other call reaches the real `process.kill`.
- **test/fixtures/** holds fixed inputs, golden outputs and launcher scripts: `archon/`, `backlogmd/`, `groom-6ae7aef1/`, `jev/` and `models/`. `hung-test.mjs` is a test file that never settles, run only by `test/test-timeout.test.mjs`.

The helpers assume the `node --test` runner. `process.argv[1]` names the test file, and its name prefixes the `TEST_TMP` folder; without it, for example under `node -e`, the folder is named `eval`.

## Budgets and measuring

Each check should finish in under 240 s, and each test file in under 180 s. These goals are the `testBudget` setting in harness.json: `suiteSeconds` (240, from the default profile) and `fileSeconds` (180, set in this repository's harness.json; the default profile leaves the per-file report off). The gate's `checks` command reports them in the verify output, as `slow check <name>: <s> s, budget <b> s` and `slow test file <path>: <s> s, budget <b> s`, and in checks.json, as `durationMs`, `fileMs`, `slowCheck` and `slowFiles`. The report never fails a check.

Every test may run for at most 40 minutes: `test/run-suite.mjs` passes `--test-timeout=2400000` to every build's `node --test`. A test that has not settled by then fails with `test timed out after 2400000ms`, and the rest of its file still runs. The limit does not end a process that a timed-out test started and left running: that process keeps its file open until it ends (DH-160). A loop that never yields is not stopped by it either, since the timer cannot fire; the check limit below is the backstop for both.

Each check the harness runs has a limit of its own, set by `checkLimitSeconds` in harness.json. Without it the limit is 60 minutes, or 15 times `suiteSeconds` when that is larger. `checkLimitSeconds`, not `testBudget`, fails a check on time: a check that runs past its limit is ended, with its whole process tree on Windows, and is recorded as failed, with `exitCode: null`, `timedOut: true` and `reason: "timed out after <n> s"` in checks.json. Its log keeps the output written before the cut. On Linux the check leads its own process group, so the timeout ends the shell and its descendants before another check starts. Descendants that deliberately leave that group need their own fixture cleanup; Windows tree stopping follows live parent links. `testBudget` only reports. The gate prints the limit it applies as `check limit <n> s` before the checks run, and a timed-out result is never reused.

A file's time in `fileMs` comes from the gate's Node test reporter, `components/workflows/.shared/file-times.mjs`. It adds up the durations of the file's top-level tests, so:

- code that runs at module top level, outside any test or suite, is not counted;
- top-level tests that run at the same time in one file are added up, so the file's time is over-counted;
- `node --test` runs several files at once by default, so a file's time under the full suite can be well above its time when run alone. The 60 s goal is therefore checked on the file run alone, as the harness-task review does for a test file a change adds. When several builds are active, `npm test` runs fewer files at once, so the file's time under it can differ again.

A reused result keeps the slow flags, and the budget, it was recorded under. test-budget.json is not in the checks key, so a changed budget does not make the checks run again.

To measure one file, run it alone and read the `ℹ duration_ms` line at the end:

```
node --test test/snapshot.test.mjs
```

Measured with DH-68, the full suite at ad91471 (167 tests) took 325290 and 414064 ms with the Defender exclusion of `~/.dev-harness` in place, and 423258 and 485842 ms with `HB_TEST_TMP` outside every exclusion. The first run was quiet; the other three ran while another project's tests used the machine. Measured with DH-88 in four quiet runs, the full suite at 67a4808 (219 tests) took 312610 and 318491 ms with the exclusion in place, and 312935 and 324406 ms with `HB_TEST_TMP` outside every exclusion.

## Nested test runs

A test that starts `node --test` in a child process builds the child's environment itself and removes `NODE_TEST_CONTEXT` from it. Otherwise the child believes it reports to a parent runner and prints no reporter output (checked on Node 24.19.0).

A test that starts `node --test`, or the gate, in a child process also sets `NODE_OPTIONS` to the value the test needs, or removes it, instead of passing on its own. Under the gate with `fileSeconds` set, the inherited `NODE_OPTIONS` carries the gate's reporters, so the child would print `# hb-test-file` lines and every reporter twice (checked on Node 24.19.0).

A child test run also takes a folder of its own as `HB_TEST_TMP`, so its runs are counted in their own registry, as [Several builds at once](#several-builds-at-once) explains.

## Several builds at once

Test runs on one computer share its cores. `npm test` runs `test/run-suite.mjs`, which counts the test runs going under the test root and starts `node --test` with `--test-concurrency=max(2, floor(cores / runs))` when more than one is going, where `cores` is `os.availableParallelism()`. Every run's arguments start with `--test` and `--test-timeout=2400000`, then the cap when more than one run is going, then the file pattern. The rule lives in `testConcurrency` in `test/run-suite.mjs`; the gate reads the line the run prints.

- **The count:** each `npm test` run keeps an entry in the `running-suites` folder under the test root (`HB_TEST_TMP`, or `~/.dev-harness/test-tmp`). The entry is held from the start of the run, handed to the test process the run starts, and removed when that process ends. An entry counts while its process exists; a count deletes the entries of processes that have gone. The count covers only runs that use this root on this machine. It does not count tasks or claims, so a build that only plans or writes code counts for nothing.
- **The cap:** taken once, when the run starts, because Node reads `--test-concurrency` once. A run that starts in the same instant as another may not count it, and during the handover a run counts twice for an instant; both lower a cap and never raise it.
- **When the folder cannot be used:** a run that cannot write its entry or list the folder runs with no cap, prints one stderr line that names the folder, and keeps its exit status. A failed removal is ignored. A killed wrapper leaves its test process's entry until that process ends, and a count then removes it.
- **The record line:** before the tests start, the run prints one line, for example `# hb-test-concurrency {"value":10,"runningSuites":2,"cores":20}`: the cap (`null` when the run is alone), the number of runs going, and the cores. The gate records that line for each check as `testConcurrency` in `checks.json` (see [docs/workflows.md](workflows.md)); a check with no valid line records `null`.
- **Removed:** `HB_ACTIVE_BUILDS` is no longer read, by the gate or by `npm test`. It set a count nobody measured, so the record could show a value that was never counted. A project's own test command that read it from the gate now gets no count.
- **Test writers:** a child test run takes its own `HB_TEST_TMP`, so its runs go in their own registry. Tests of the rule call `testConcurrency`, `registerSuite` and `runningSuites` directly, and start a full suite only in the few tests that need one.

## Test logic in the test process

Starting git or Node is the slow part of most tests here: one profiled file started 2,417 git processes, plus one Node process for every task-script call. Test logic by calling it directly. For the backlog, import the exported functions in `components/backlog/lib/*.mjs`, such as `buildModel` in `state.mjs`, and pass them the inputs a test needs. Keep real git repositories, remotes and task-script processes for the few end-to-end tests that need them, such as two agents racing for the same claim or a real push.

## Leaked test processes

`npm test` fails and names the owning test file when its process guard finds a live direct child or an inheriting Node descendant after the file or suite finishes. Direct children are tracked by their actual ChildProcess handles and ended with the shared process-tree helper. Reparented Node descendants inherit a preload and register a local nonce endpoint on an unreferenced worker thread, so it remains responsive if the main event loop is blocked; only the authenticated process stops itself. An unresponsive registered process is reported as not safely stopped.

This catches unfinished fixtures rather than proving arbitrary program containment. Children that erase the preload environment, reparented non-Node descendants and abrupt death of the suite wrapper still require explicit owned fixture cleanup. The guard does not replace finally/test teardown. It opens local loopback endpoints only; no process arguments or environment secrets are logged.
