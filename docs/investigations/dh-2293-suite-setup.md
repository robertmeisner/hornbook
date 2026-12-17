# DH-2293: which setup processes the test suite starts, and whose they are

A landing waits for the whole test suite, so a process kind that hundreds of test files start again and again slows every landing. This report counts the git and Node processes a sample of the suite starts, estimates each kind's share of the sample's test time, and asks whether a shared test helper can cut one of them. The task's rule was: change a shared helper only for a kind that holds at least 10% of the sample's summed test time and falls by at least 25%. **No kind a shared test helper can cut reaches 10%, so no helper was changed.** The largest repeated setup is git that the product itself starts, mostly to work out the backlog remote again on every ledger git call; a product follow-up is proposed below.

**Answer in short.** The 46-file sample (every 20th suite file) ran 418 tests, all passing, in 485.9 s of summed test time at load 22.6 to 28.8. It started 10,155 git processes and 544 Node processes. At a typical 10 ms each, git is about 102 s, roughly 21% of the test time; every Node script kind is below 8%. **The largest kind a shared test helper can cut is the git the helpers start themselves: 693 starts (7% of the git), about 15 s or 3.1% of the summed test time.** The helpers' Node starts come next at about 8 s (1.6%). No kind a shared helper can cut reaches 10%. Product code under `components/`, `src/` and `bin/`, or its copies in test projects, starts 86% of the git, about 86 s or 18% of the test time; this task may not change it.

## Setup

- **Machine.** This WSL machine: 20 cores, Node v24.24.0, git 2.56.0. Load average (1 min) recorded, not controlled; other builds ran at the same time.
- **Code.** Claim baseline `ecaccbe30c34` (`Activate hornbook-0.12.613`), plus this task's script.
- **Sample.** `node scripts/profile-suite-setup.mjs` chose every 20th file of the sorted list of `test/**/*.test.mjs`: 46 files, run through `test/run-suite.mjs` in four batches of at most 12 (no `HB_ALLOW_FULL_SUITE`). The list is `sample.files` in the run's `setup-before.json`. No sample file failed, so none was dropped.
- **Counting.** git by a shim first on `PATH` that writes the test file and the git subcommand with shell built-ins and `exec`s the real git by absolute path; Node by a `NODE_OPTIONS` preload that writes the script each Node process runs. Both write only when `HB_TEST_SETUP_LOG` is set. Starts the counter cannot see are listed under `uncounted` (see [What is not counted](#what-is-not-counted)).
- **Date.** 2026-12-17.

Command:

```sh
node scripts/profile-suite-setup.mjs --out setup-before.json
```

| Batch | Files | Wall | Load at start → end | Exit |
|---|---|---|---|---|
| 1 | 12 | 71.9 s | 22.55 → 28.76 | 0 |
| 2 | 12 | 131.7 s | 28.76 → 26.72 | 0 |
| 3 | 12 | 14.0 s | 26.72 → 26.99 | 0 |
| 4 | 10 | 47.6 s | 26.99 → 25.70 | 0 |

## Counts per kind

Totals over the sample: 418 tests, 418 pass, 0 fail, 485,933 ms summed test time (the durations of top-level tests).

| git subcommand | Starts | | Node script | Starts |
|---|---|---|---|---|
| `rev-parse` | 3,285 | | `components/backlog/task.mjs` (copies in test projects) | 140 |
| `remote` | 1,162 | | `components/workflows/.shared/gate.mjs` | 134 |
| `config` | 795 | | `bin/hb.mjs` | 68 |
| `cat-file` | 598 | | `src/ui-reader-worker.mjs` | 58 |
| `for-each-ref` | 397 | | the sample's own test files | 46 |
| `show` | 357 | | `node -e` | 40 |
| `fetch` | 340 | | others | 58 |
| `status` | 315 | | | |
| others | 2,906 | | | |
| **all git** | **10,155** | | **all Node** | **544** |

Eight Node starts are the runner itself (four `node --test`, four `test/run-suite.mjs`) and belong to no test file.

The heaviest files of the sample:

| File | Tests | Summed test time | git | Node |
|---|---|---|---|---|
| `genuine-historical-recovery.test.mjs` | 3 | 123 s | 941 | 29 |
| `backlog-workflow-remote.test.mjs` | 40 | 68 s | 3,377 | 17 |
| `source-release.test.mjs` | 15 | 46 s | 710 | 13 |
| `ui-workflows.test.mjs` | 66 | 30 s | 1,273 | 115 |
| `groom-siblings.test.mjs` | 10 | 25 s | 299 | 105 |

## Typical process time per kind

Median of three starts, measured by a scratch driver on this machine, with the load before each kind:

| Kind | Median | Load |
|---|---|---|
| `git config` (write) | 5 ms | 26.7 |
| `git rev-parse HEAD` | 10 ms | 26.7 |
| `git commit` | 13 ms | 26.7 |
| `git clone` (local bare) | 61 ms | 26.7 |
| `git push` (local bare, with a commit) | 135 ms | 26.7 |
| `node -e 0` | 46 ms | 15.5 |
| `node components/backlog/task.mjs --help` | 139 ms | 15.5 |
| `node bin/hb.mjs --help` | 103 ms | 15.5 |
| `node components/workflows/.shared/gate.mjs` (no step) | 111 ms | 15.5 |
| importing `src/ui-reader-worker.mjs` | 39 ms | 15.5 |

The Node kinds ran in an isolated home, as the suite does. At load 26.7 in the real home `node -e 0` took 89 ms and `task.mjs --help` 263 ms; those are used as the upper bound below.

## Share of the sample's test time

Count times typical time, over 485.9 s. Test files run in parallel, so these are shares of the summed test time, not of wall time.

| Kind | Starts | Typical | Estimated time | Share |
|---|---|---|---|---|
| git, all subcommands | 10,155 | 10 ms (most are `rev-parse`, `remote`, `config`) | about 102 s | about 21% |
| `task.mjs` | 140 | 139–263 ms | 19–37 s | 4–7.6% |
| `gate.mjs` | 134 | 111 ms | 15 s | about 3% |
| `bin/hb.mjs` | 68 | 103 ms | 7 s | about 1.4% |
| `ui-reader-worker.mjs` | 58 | 39 ms | 2 s | about 0.5% |

Only git as a whole is above 10%. Whether a shared helper can cut it depends on who starts it.

## Who starts the git and Node processes

A scratch preload (not committed) wrote, for every git or Node start in every process of the sample, the first stack frame outside Node's own code and the wrappers that forward a call (the product's `git` wrapper in `components/backlog/lib/ledger.mjs` and the suite's leak check). The sample ran again through `test/run-suite.mjs` with it.

The second run passed the same 418 tests with 0 failures. It traced 9,959 git starts (the shim counted 10,155: the tracer sees only starts from Node, not from shell scripts) and 478 Node starts:

| Started from | git | Share | Node | Share |
|---|---|---|---|---|
| Product code under `components/`, `src/`, `bin/` | 6,917 | 69.5% | 278 | 58.2% |
| Copies of the product in test projects (`.harness/bin`, release fixtures) | about 1,640 | about 16.5% | 7 | 1.5% |
| The test files themselves | 706 | 7.1% | 123 | 25.7% |
| Shared test helpers | 693 | 7.0% | 66 | 13.8% |
| The runner (`test/run-suite.mjs`) | 0 | 0% | 4 | 0.8% |

Of the helpers' git, `test/backlog-helpers.mjs` started 633, `test/ledger-history-fixture.mjs` 36, `test/groom-baseline-fixture.mjs` 19 and `test/run-retrospective-helpers.mjs` 4. By subcommand the helpers ran `rev-parse` 139, `config` 120, `remote` 74, `push` 64, `init` 44, `update-ref` 33, `for-each-ref` 31, `commit` 24, `worktree` 23 and fewer of the rest. At each subcommand's typical time above (push 135 ms with its commit, clone 61 ms, config 5 ms, 10 ms for the rest) that is about 15 s, 3.1% of the 485.9 s; the 64 pushes are more than half of it. The helpers' 66 Node starts (`gate.mjs` 38 from the groom baseline fixture, `task.mjs` 26 and `hb.mjs` 2 from `run()` in `test/backlog-helpers.mjs`) are about 8 s at the isolated-home times (1.6%), 17 s at the real-home ones (3.6%). Even the test files' own git added to the helpers' stays under 10%.

### What the product's git is

A deeper trace of four of the heaviest files (5,815 git starts) found the largest single source in working out the backlog remote, which the product does again for every ledger git call that talks to the remote, inside one process:

| Call site | What it runs | Starts |
|---|---|---|
| `configured()` in `components/backlog/lib/remotes.mjs` | `git remote get-url --all` (fetch and push) | 730 |
| `workflowConfig` in `components/backlog/lib/remotes.mjs` | `git rev-parse --show-toplevel --absolute-git-dir` | about 435 |
| `endpoint` in `components/backlog/lib/remotes.mjs` | `git rev-parse --git-common-dir` per URL | 372 |
| `configured()` | `git config --get-regexp` | 369 |

Together about 1,900 of those 5,815 starts (a third) answer the same questions again in the same process, with nothing changed in between.

## The decision

No kind a shared test helper can cut holds 10% of the sample's summed test time. The largest, the helpers' own git, is about 3.1% (693 starts, about 15 s), and cutting all of it would not move the git total by 25%. Product code starts 86% of the git, about 18% of the test time. Every Node script kind is below 8%, and the Node processes the helpers start (`run()` with the `cli`, `groom` or `viaProgram` options, the groom baseline fixture) are deliberate end-to-end checks of a real `hb` or task-script process. So, by the task's stop rule, the build delivers the profiler and this report and changes no helper.

Simpler options considered and set aside:

- **Fewer `git config` calls in `clone()` of `test/backlog-helpers.mjs`** (one clone plus five config calls). Writing the identity and settings into the clone's config file at once, or passing them with `-c` to the clone, saves at most five starts per clone, about 25 ms. The helpers' `config` calls are a small part of the 795, so this would be far below 10%.
- **Caching more fixtures.** `test/backlog-helpers.mjs` already copies shared templates (`fixtures`, `sharedSnapshot`), so a project's `init`, refine and claim are built once per day and copied after that. What is left in the test files is the git that the code under test starts.

## Before and after

No helper changed, so the second profile is the same code on the same 46 files, run once more at the task head:

```sh
node scripts/profile-suite-setup.mjs --files-from setup-before.json --out setup-after.json
```

| | Before | After |
|---|---|---|
| Tests, pass, fail | 418, 418, 0 | 418, 418, 0 |
| Summed test time | 485.9 s | 376.7 s |
| Load at start → end | 22.55 → 25.70 | 11.62 → 15.49 |
| git starts | 10,155 | 11,701 |
| Node starts | 544 | 543 |

The test totals are equal and nothing failed. The git count rose by 1,546 (15%) with no code change: `config` +788, `rev-parse` +171, `fetch` +81, `push` +78, `symbolic-ref` +72, `merge` +63 and `fast-import` +61. Most of it is in files that build shared backlog fixture templates, such as `backlog-landed.test.mjs` (568 → 1,052, with an `init` only after) and `lane-upgrade-mark.test.mjs` (63 → 258). The likely cause, not traced, is that the after run built templates the before run copied from an earlier run, since a template is reused only while it is younger than two hours. So a count on this sample moves by about 15% with the template cache alone, and a fix aimed at a 25% cut must be measured with the cache in the same state both times. Even if all 1,546 extra starts were the helpers' own, their git would be about 2,240 starts, roughly 30 s or 6% to 8% of the summed test time: still under 10%.

## Proposed follow-up

A product task: **reuse the backlog remote answer within one command.** In `components/backlog/lib/remotes.mjs`, remember `configured()`, `endpoint` and `workflowConfig` per repository folder for the life of one process, and forget them when the command itself changes the remote configuration. Measured with this profiler on the same sample (`--files-from setup-before.json`), it would remove up to about a third of the git starts in the git-heavy files, more than the 25% the rule asks, and every hb command a person runs would start fewer git processes too. A second, smaller follow-up is hb start-up time (`task.mjs` and `gate.mjs` at 100–260 ms each, 4–10% together).

## What is not counted

The profiler's `uncounted` list names starts it could not see. In this sample:

- 85 Node processes started with their own `NODE_OPTIONS` that leaves out the counter (tests of option handling), and their children;
- a few starts of `which`, `claude`, `codex`, `node` and `git` with an environment that drops `PATH` or the log variable (7 or fewer each), whose git children are not counted;
- git started by absolute path, which skips the shim: `src/archon.mjs` and `src/step-boundary.mjs` do this, so their git is missing from the counts. This is listed in every report as `git by absolute path`.

Processes other than git and Node (sh, the stand-in Archon) are not counted.

## Why the hb-testing skill does not change

The shipped hb-testing skill already tells every project to build costly fixtures once per file and copy or clone them cheaply, and to start no more processes than the checks need. This task found no helper practice beyond that: the helpers already share their fixtures, and the repeated starts left come from the code under test, which is a product matter. The profiler itself is specific to this repository's runner (`test/run-suite.mjs`) and its reporter. So the skill stays as it is.
