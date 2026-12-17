# DH-2319: did the slowest test files get slower on 17 December?

On 17 December the lane check before each landing summed more test time after 11:00Z than before it. This page compares the four slowest files side by side on the code from before and after the rise, says whether the tests themselves grew, and names the largest cut in a test file or helper and the product-side change that would save more. **The tests did not grow: on the same machine at the same time, every file was as fast or faster on the newer code, and started the same number of processes. The rise came from load.** The largest test-side cut found saves about 7% of the slowest file's git starts and about 1% of its Node starts; this task makes no cut, and the larger product-side saving is DH-2324.

## Setup

- **Machine.** This WSL machine: 20 cores, Node v24.24.0. Load average (1 min) recorded at the start and end of each repeat, not controlled; other builds ran at the same time.
- **Code.** Old side: `a9cd36671e` (Integrate DH-2293), the candidate of the last lane check before the rise, in a temporary worktree under the system temporary folder (removed afterwards). New side: `e6145137ab` (Activate hornbook-0.12.627), the claim baseline when the measurement ran, in the build's worktree.
- **Claim baseline now.** The task branch later restarted at `9cd6439f0b` (Activate hornbook-0.12.629), its claim baseline now. Between the two, the four files, the test helpers they import and the product code they run are unchanged: `git diff e6145137ab 9cd6439f0b` touches only `hb brief`, the release part of `hb clean` (which these files never call) and the suite runner's clearing of old scratch before the first test starts. So the baseline figures below stand for `9cd6439f0b` too, and were not measured again.
- **Runs.** `node scripts/profile-suite-setup.mjs --files test/run-detach.test.mjs test/run-journal-recovery.test.mjs test/integrate-recovery-2.test.mjs test/check-limit.test.mjs --out <file>`, three times on each side, alternating old, new, old, new, old, new. Every repeat ran all 144 tests of the four files, all passing. The raw runs are `dh-2319-paired.json` in the run's artifacts.
- **Date.** 2026-12-17, 18:17Z to 18:50Z.

## Side by side

Summed top-level test time per repeat, with the load at the start and end of the repeat. The first repeat of each side also builds that side's shared backlog fixture templates, which explains its 120 to 180 extra git starts.

| File | Side | Repeat 1 | Repeat 2 | Repeat 3 | Median | Spread | git (median) |
|---|---|---|---|---|---|---|---|
| `run-detach` | a9cd36671e | 262.3 s (34.1→29.5) | 163.5 s (12.2→10.1) | 145.3 s (7.6→6.6) | **163.5 s** | 117.0 s | 1,654 |
| | baseline | 158.8 s (29.5→12.2) | 153.0 s (10.1→7.6) | 158.6 s (6.6→13.7) | **158.6 s** | 5.8 s | 1,642 |
| `run-journal-recovery` | a9cd36671e | 213.7 s (34.1→29.5) | 113.7 s (12.2→10.1) | 93.1 s (7.6→6.6) | **113.7 s** | 120.6 s | 1,477 |
| | baseline | 113.3 s (29.5→12.2) | 99.9 s (10.1→7.6) | 105.8 s (6.6→13.7) | **105.8 s** | 13.4 s | 1,443 |
| `integrate-recovery-2` | a9cd36671e | 222.5 s (34.1→29.5) | 113.0 s (12.2→10.1) | 93.5 s (7.6→6.6) | **113.0 s** | 128.9 s | 2,393 |
| | baseline | 111.2 s (29.5→12.2) | 96.4 s (10.1→7.6) | 103.2 s (6.6→13.7) | **103.2 s** | 14.8 s | 2,386 |
| `check-limit` | a9cd36671e | 195.7 s (34.1→29.5) | 100.3 s (12.2→10.1) | 92.6 s (7.6→6.6) | **100.3 s** | 103.1 s | 159 |
| | baseline | 103.8 s (29.5→12.2) | 94.1 s (10.1→7.6) | 94.2 s (6.6→13.7) | **94.2 s** | 9.7 s | 159 |

Node starts per file were the same on both sides (1 for the first three files, 194 for `check-limit`). The first three files set their own `NODE_OPTIONS` for their children, so the profiler sees only their test-file process; it lists the rest (405 per repeat) as uncounted.

## Verdict

**The tests did not grow: each file's baseline median is lower than at `a9cd36671e` and within the noise between repeats, so no commit lies behind a growth.**

- `run-detach`: no growth; the baseline median is 4.9 s lower, within the 117 s spread between repeats.
- `run-journal-recovery`: no growth; 7.9 s lower, within the 120.6 s spread.
- `integrate-recovery-2`: no growth; 9.8 s lower, within the 128.9 s spread.
- `check-limit`: no growth; 6.1 s lower, within the 103.1 s spread.

None of the four files, nor any test helper they import, changed between `a9cd36671e` and the baseline (`git diff a9cd36671e e6145137ab` over them is empty); only `test/run-suite.mjs` changed, in its quick-tier list and the kind of its heavy-check slot. Process counts are equal within a few starts, and `run-journal-recovery` starts about 34 fewer git processes on the newer code. So the 15 to 30 s rise per file seen in the lane checks after 11:00Z is load, not test or setup growth: one run at load 34 took up to twice as long as the same run at load 8.

## Largest test-side cut

The largest test-side cut was sought in the measured file with the largest summed test time: `test/run-detach.test.mjs` (median 158.6 s). Its git starts were counted per test in scratch copies of the file (`dh-2319-starters.json` in the run's artifacts), with these starters in one full run of 1,645 git starts:

| Who starts the git process | git |
|---|---|
| `hb run` processes the tests launch (the product under test) | 646 |
| the test file's own process | 642 |
| detached supervisors (`src/detach.mjs --supervise`) | 146 |
| `hb run --check` and session launches (`bin/hb.mjs`) | 85 |
| `hb deliver` | 52 |
| task script processes started by hb | 69 |
| the gate | 3 |

Most of the test file's own 642 are product code it calls in-process (`launchDetached`, about 11 per launch). The repeated setup a test change can remove is smaller:

- Building the delivery project with DH-1 READY and claimed once and copying it (the shared `snapshot()` helper) instead of rebuilding it in each of the two cases that need it: about 60 git starts.
- Not running `cleanup` both at a case's end and at the next case's start: about 50 git starts.

Together that is about 110 of about 1,640 git starts, roughly 7%: an estimate from the per-test counts. Of Node starts it saves the five task-script processes one build of that project starts (four in `makeReady`, one claim), about 5 of the file's 406 (1 counted plus 405 uncounted), roughly 1%; the second `cleanup` starts no Node process. This task makes no cut (it is out of its scope). In `integrate-recovery-2` and `run-journal-recovery` the picture is the same: their test processes start 883 of 2,437 and 353 of 1,601 git, and hb's own processes (`hb run`, `hb recover` and the task script under them) start the rest.

## Also seen once

In one of three full runs of `run-detach`, the case `interrupted journal distinguishes outside SIGTERM` took 57.6 s instead of about 2 s and started 1,104 git processes. Its cleanup (`clearRecordLocks` in `test/run-detach-helpers.mjs`) polls every 50 ms, with five git starts per poll, while a killed process's git lock file on the run's record ref is younger than the 60 s after which it may be removed. It did not happen again in two further runs.

## Follow-up proposals for the coordinator

1. **Product reads, not tests: now DH-2324.** Each `hb run` launch in these tests reads the release state from the committed tree again and again: `git show HEAD:{.hornbook,.harness}/{active,ledger}.json`, four starts per read, read up to 18 times by one launch. Memoising those reads within one process, as DH-2300 did for remote settings, would cut a few hundred of `run-detach`'s 1,640 git starts. That is product code under `src/`, which this task excludes; DH-2324 now carries this proposal. The backlog-read cost itself stays with DH-2307.
2. **The 7% test cut** above, if a smaller cut is worth a task of its own.
3. **The 50 ms lock poll.** `clearRecordLocks` could wait for the lock file's 60 s age once it sees one, instead of polling at 50 ms; it saves processes, not time, and only in the rare case above.
