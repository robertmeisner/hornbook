# DH-3103: which tests that stopped a landing should a build run?

Between 24 and 30 December 2026 seven tasks were sent back at the landing by a test that already existed and that no build had run. This page says for each of those eight tests whether a build now runs it or the landing keeps it, why, and what that costs. **Three tests join the list of files a build never leaves out: `dh-51-brief`, `trial-driver` and `doctor-repair-ends`. Two stay with the landing, and three needed nothing more.** Replayed on the 150 tasks landed last, the change adds 8.7 s of test time to a build on average and 60 s at most; 118 of the 150 builds get nothing added. The one figure to watch is `doctor-repair-ends`: it is new, and it will cost more than this replay shows ([below](#the-cost-of-doctor-repair-ends-is-higher-than-the-replay-shows)).

It concerns only the tests of this repository. The rule for the list is in [docs/testing.md](../testing.md#the-changed-tier), in the paragraph on the time budget.

## The decision for each test

Seconds are those of `test/test-seconds.json`, except for `doctor-repair-ends`, which is not in it. "Builds" are the 150 replayed ones.

| Test | Stopped | Decision | Reason | Cost |
|---|---|---|---|---|
| `dh-51-brief` | DH-2979 | A build runs it when chosen: on the list | The time budget left it out. The check that stopped DH-2979 now also stands in the fast `brief-settings` (DH-3018), but the other exact lists of what `hb brief` prints stand only here. | 44.2 s in 26 more builds, 1,149 s together |
| `trial-driver` | DH-2866 | A build runs it when chosen: on the list | The time budget left it out, although a changed `src/build.mjs` has chosen it since DH-2882. The repair of DH-2866 put a case into the test of `src/trial-sandbox.mjs`, but none of the builds that left `trial-driver` out ran that test. | 15.8 s in 4 more builds, 63 s together |
| `doctor-repair-ends` | DH-3085 | A build runs it: a changed `src/wrong-turns.mjs` chooses it, and it is on the list | Nothing chose it, because it reaches that module only by starting `hb`. The two exact faults of DH-3085 now also have cases in `wrong-turns`; this test hears any other answer that hides a damaged release. It is on the list because the next table of times would otherwise let the budget leave it out. | 51 s in 1 more build; more in future, see below |
| `hornbook-workflow-names` | DH-3085 | The landing keeps it | DH-3085 had used up its budget, so the test would need the list, and would then run in every build that chooses it. The fault it found now has a case in `wrong-turns`, which every change to that module runs. | None. On the list: 31.4 s in 27 more builds, 848 s together |
| `check-limit` | DH-2785 | The landing keeps it | Nothing chose it for DH-2785, which changed the workflow gate, a program this test starts by its path. It would take 92 s in every build that changes the gate, against one stop in the week. | None. With a rule for the gate and a place on the list: 92.3 s in 6 more builds, 554 s together. Three changed the gate, and three chose the test for another module and left it out |
| `dh-2294-brief-ended-tasks` | DH-2874 | A build runs it when chosen: on the list since DH-2940 | It stopped a landing after a build had left it out. | Nothing new. It runs in 25 builds, 12.2 s each |
| `ui-page` | DH-2932 | A build runs it when chosen: on the list since DH-2940 | It stopped a landing after a build had left it out. | Nothing new. It runs in 36 builds, 56.9 s each |
| The push guard, then in `backlog-workflow-remote` | DH-2919 | Every build runs it: `test/scan/push-guard.test.mjs` | DH-3018 moved it out of the slow file into the folder that every build runs. | Nothing new. It takes less than the 2 s from which a file is in the table |

`dh-51-brief` can leave the list again when its other exact lists of the brief have moved into the fast `test/brief-settings.test.mjs`, as the settings did.

## What the change costs

The seconds are test time. Test files run side by side, so a build waits less than their sum.

| Test file | Builds it is added to | Seconds together |
|---|---|---|
| `dh-51-brief` | 26 | 1,149.2 |
| `trial-driver` | 4 (DH-3055, DH-3051, DH-2936, DH-2937) | 63.2 |
| `doctor-repair-ends` | 1 (DH-3085) | 51.0 |
| `day-spend-complete` | 1 (DH-2995) | 17.3 |
| `run-message` | 1 (DH-2969) | 22.6 |
| **All** | **32 of 150 builds** | **1,303.3** |

- **Average:** 8.7 s per build over all 150.
- **Most in one build:** 60.0 s, in DH-2937, which gains `dh-51-brief` and `trial-driver`.
- **Taken away:** nothing. No file left the list of any build.
- **The two other files.** DH-2995 and DH-2969 already ran `trial-driver` within the budget. A file on the list no longer counts against the budget, so the next cheapest test that had been left out now fits: `day-spend-complete` in the one and `run-message` in the other. The 15.8 s that became free are less than either takes; the rest is budget that was unspent before.

## The cost of `doctor-repair-ends` is higher than the replay shows

Two things make the 51 s in one build too low as a forecast.

- **It is new.** The test exists since 29 December, so most of the 150 builds could not choose it. With today's file placed into each of the 150 states, 16 builds choose it instead of 4. They run it today as well, because a file without a time in the table always runs. After the next table of times the list is what keeps it running there.
- **It slows down beside others.** Alone it took 51 s at a load of 2 to 3, and 143 s at a load of 14 to 25. In eight landing checks of 29 and 30 December it took 128 to 441 s. In the one whose times were closest to the table (median 0.99 of it) it took 172 s, so the next table will hold about that, and not 51 s.

An estimate from these figures: 16 of 150 builds at 51 to 172 s are 5 to 18 s per build on average. `dh-51-brief` costs 7.7 s on the same count. At 172 s the test costs a single build more than `check-limit`, which stays with the landing for its 92 s. The coordinator decided on 30 December that it joins, with a figure of 36 s. Weigh it again when the next table of times is written; making the file faster would settle it.

## How it was measured

- **Builds.** The last 150 merges "Integrate DH-..." on the first-parent line up to `42b82fbf92`, one per task, landed 25 to 30 December. The base is the merge base of the merge's two parents, the head its second parent.
- **Lists.** For each head, checked out in a scratch copy, `changedSelection(<base>, <copy>, null, true)` of `test/run-suite.mjs` gives what a closing check runs when none has failed before, and what it leaves to the landing. It starts no test. The rules before are those of `42b82fbf92`.
- **Times in the copy.** Every head read today's table of times. A second replay with the table each head held itself added the same files to the same builds.
- **The three stopped builds.** The same call at the head that the landing refused:

| Task | Base and head | Test | Before | After |
|---|---|---|---|---|
| DH-2979 | `7437324fbe8e`, `8be98c417bed` | `dh-51-brief` | chosen, left out | runs |
| DH-2866 | `0e4f36d5fe6a`, `9e14a6a25ca8` | `trial-driver` | chosen, left out | runs |
| DH-3085 | `5a58e3492a7e`, `20ce31fbe88e` | `doctor-repair-ends` | not chosen | runs |

- **Limits.** The replay says which tests would have run, not that each would have failed. It takes one closing check per task and none of the checks before it. A build in which a check has already failed leaves nothing out, so there the list changes nothing.
