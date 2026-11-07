# Testing this repository

The rules for writing tests are in the [hb-testing skill](../components/delivery/skills/hb-testing/SKILL.md), which ships to every project. This page covers what is specific to this repository: its test helpers, its time budgets, how to measure a file, and how to test logic without starting processes.

## Which files run

In this repository only files named `*.test.mjs` under `test/` are tests: `npm test` runs `node test/run-suite.mjs`, which starts `node --test` on `test/**/*.test.mjs` and nothing else, with the cap in [Several builds at once](#several-builds-at-once) when several builds are active. Helpers and fixtures may live under `test/`, including `test/fixtures/`; they do not run as test files, so a fixture that needs arguments does not fail the suite. A test file must therefore be named `*.test.mjs` and sit under `test/`, or `npm test` skips it.

## Helpers

- **test/temp-root.mjs** gives every test one temporary root. `TEST_TMP` is a folder of its own for the current test-file process, made under the root and removed when the file ends. The root is `HB_TEST_TMP` when that is set and not empty, otherwise `~/.dev-harness/test-tmp`. A relative `HB_TEST_TMP` is resolved against the runner's working folder, and the resolved root is written back to `HB_TEST_TMP`, so a child process started in another folder uses the same root. A runner that may not write to the home folder, such as a sandboxed agent, sets `HB_TEST_TMP` to a folder it may write to. The root sits inside `~/.dev-harness`, so a person can exclude that one folder from antivirus scanning, which makes the git-heavy tests much faster on Windows. The same temp-root sets `ARCHON_HOME` to `archon-home` inside `TEST_TMP`, so an Archon that a test starts registers its projects there and not in the person's own Archon home; the folder goes with `TEST_TMP`.
- **test/backlog-helpers.mjs** builds backlog projects with real git:
  - `git(cwd, ...args)` runs git and returns trimmed stdout.
  - `makeProject()` makes a bare remote and a clone `p` with one commit under a fresh folder in `TEST_TMP`, and returns `{ root, remote, project }`.
  - `clone(root, remote, name)` clones the remote, sets a test identity and copies the task script into `.harness/bin`.
  - `task(project, args, { as, env, fail, anyExit })` runs the task script in a child process; it returns parsed JSON for `--json` calls, and stderr when `fail` is set and the command fails as expected.
  - `setup(n)` is `makeProject()` plus `init` and `n` refined tasks `DH-1` to `DH-n`.
  - `snapshot(name, build)` runs `build()` once per name in the test-file process and returns a fresh copy for every call, with the remote URL and backlog worktrees moved into the copy.
  - `fixtures` names the common states, each a snapshot built from the one before: `tasks(n)`, `ready()`, `claimed()` and `at(stage)`.
- **Process starts** in a test pass `windowsHide: true`, so no console window opens on Windows; `test/windows-hidden.test.mjs` checks every start in the code and fails one that does not.
- **Known limits of that static check:** it reads the syntax of each file and never runs it, so it follows only what the file writes. (1) A getter, setter or method named `windowsHide` is caught when it is written in the options literal after a literal `windowsHide`; a getter defined elsewhere is not followed, but a call whose options come from outside its literal is flagged, so no such call passes. (2) A saved alias of a child_process member is followed only where the file restores the member, or patches it with a function written in place that forwards its three parameters, in order, to the alias; a patch to a function written elsewhere is not followed, and any other use of the alias is reported. (3) A forwarding wrapper is not followed across modules: a call to a helper that passes its caller's options on is not checked at that call, and the start inside the helper is checked in the helper's own file, where its options must be a literal. Beyond these: a module reached other than by `import` or `require` of `child_process`, such as `createRequire(...)('child_process')`, `process.binding` or a global object, is not seen; code that `eval` or `new Function` runs from a string is seen only when the string contains the text `child_process`; and a slash after a `)` or `}` counts as division except after an `if`, `while`, `for` or `with` condition or a block, so a regular expression in another position can hide code from the scan.
- **test/count-git.mjs** counts git processes: run the task script as `node --import <file URL of count-git.mjs> task.mjs ...` with `HB_TEST_GIT_LOG` naming a file, and it appends one JSON line per git process.
- **test/fixtures/** holds fixed inputs, golden outputs and launcher scripts: `archon/`, `backlogmd/`, `groom-6ae7aef1/`, `jev/` and `models/`.

The helpers assume the `node --test` runner. `process.argv[1]` names the test file, and its name prefixes the `TEST_TMP` folder; without it, for example under `node -e`, the folder is named `eval`.

## Budgets and measuring

Each check should finish in under 240 s, and each test file in under 180 s. These goals are the `testBudget` setting in harness.json: `suiteSeconds` (240, from the default profile) and `fileSeconds` (180, set in this repository's harness.json; the default profile leaves the per-file report off). The gate's `checks` command reports them in the verify output, as `slow check <name>: <s> s, budget <b> s` and `slow test file <path>: <s> s, budget <b> s`, and in checks.json, as `durationMs`, `fileMs`, `slowCheck` and `slowFiles`. The report never fails a check.

A file's time in `fileMs` comes from the gate's Node test reporter, `components/workflows/.shared/file-times.mjs`. It adds up the durations of the file's top-level tests, so:

- code that runs at module top level, outside any test or suite, is not counted;
- top-level tests that run at the same time in one file are added up, so the file's time is over-counted;
- `node --test` runs several files at once by default, so a file's time under the full suite can be well above its time when run alone. The 60 s goal is therefore checked on the file run alone, as the harness-task review does for a test file a change adds. When several builds are active, `npm test` runs fewer files at once, so the file's time under it can differ again.

A reused result keeps the slow flags, and the budget, it was recorded under. test-budget.json is not in the checks key, so a changed budget does not make the checks run again.

To measure one file, run it alone and read the `ℹ duration_ms` line at the end:

```
node --test test/snapshot.test.mjs
```

Measured with DH-68, the full suite at ad91471 (167 tests) took 325290 and 414064 ms with the Defender exclusion of `C:\Users\rober\.dev-harness` in place, and 423258 and 485842 ms with `HB_TEST_TMP` outside every exclusion. The first run was quiet; the other three ran while another project's tests used the machine. Measured with DH-88 in four quiet runs, the full suite at 67a4808 (219 tests) took 312610 and 318491 ms with the exclusion in place, and 312935 and 324406 ms with `HB_TEST_TMP` outside every exclusion.

## Nested test runs

A test that starts `node --test` in a child process builds the child's environment itself and removes `NODE_TEST_CONTEXT` from it. Otherwise the child believes it reports to a parent runner and prints no reporter output (checked on Node 24.19.0).

A test that starts `node --test`, or the gate, in a child process also sets `NODE_OPTIONS` to the value the test needs, or removes it, instead of passing on its own. Under the gate with `fileSeconds` set, the inherited `NODE_OPTIONS` carries the gate's reporters, so the child would print `# hb-test-file` lines and every reporter twice (checked on Node 24.19.0).

It also removes `HB_ACTIVE_BUILDS` from the child's environment unless the test sets it, so the child reads the count from its own checkout, as [Several builds at once](#several-builds-at-once) explains.

## Several builds at once

Several builds on one computer share its cores. `npm test` gives each build's test run its share: `test/run-suite.mjs` starts `node --test` with `--test-concurrency=max(2, floor(cores / active))` when more than one build is active, where `cores` is `os.availableParallelism()` and `active` is the count below. With one active build the arguments are the ones Node has always had. The rule lives in `components/workflows/.shared/test-concurrency.mjs`, which the gate uses too.

- **The count:** the tasks in flight on `origin/hb/backlog` as this checkout holds it. The read fetches nothing and writes no file or ref, so a claim made from this repository's worktrees counts at once, and a claim made from another clone counts after this checkout fetches the ledger. The preflight of `hb run` fetches when its last fetch is over 30 seconds old.
- **The override:** `HB_ACTIVE_BUILDS` set to a positive whole number is the count. Any other non-empty value, such as `0`, `four` or `1.5`, stops `npm test` and the gate before any test runs, and the error names the variable. An empty value counts as unset.
- **The gate:** `checks` reads the count once per run that runs checks, gives it to each check as `HB_ACTIVE_BUILDS`, and records the cap in `checks.json` as `testConcurrency` (see [docs/workflows.md](workflows.md)). A check that does not run `npm test` does not apply the cap.
- **Test writers:** a test that starts a suite or the gate in a child process removes `HB_ACTIVE_BUILDS` from that child's environment unless the test sets it, so the child reads the count from its own checkout. Tests of the rule call `testConcurrency` and `suiteArgs` directly and start no full suite.

## Test logic in the test process

Starting git or Node is the slow part of most tests here: one profiled file started 2,417 git processes, plus one Node process for every task-script call. Test logic by calling it directly. For the backlog, import the exported functions in `components/backlog/lib/*.mjs`, such as `buildModel` in `state.mjs`, and pass them the inputs a test needs. Keep real git repositories, remotes and task-script processes for the few end-to-end tests that need them, such as two agents racing for the same claim or a real push.
