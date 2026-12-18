# DH-2332: status without parsing known receipts, and an add-only parsed store

DH-2332 changes two things in the model build. First, a receipt the parsed store already knows is parsed only when its task's receipt list is read. Second, the parsed store only ever gains new files: it no longer replaces `parsed.json`. This record compares the release script with the changed script on this project's real ledger.

`status` takes 50% of the release's time when the result cache misses and 44% when the ledger is one commit ahead of the cache. Every pair printed the same bytes. Peak memory falls to about 81% of the release's, because the receipts of other tasks are never parsed.

## Probe: where the model build's time goes (plan step 1)

In-process probes on a scratch clone at ledger commit `0c245d4bf16c`, with 34,804 receipts holding 237,390,739 characters. These are single probes on a shared machine at load 21 to 24, so they are estimates, not paired runs.

| Measure | Time |
|---|---|
| `buildModel` with a warm parsed store, release | 2.37 to 3.08 s |
| `buildModel` without a store, release | 4.02 to 4.53 s |
| `JSON.parse` of every receipt text, alone | 1.94 s |
| Loading the release's parsed store (4.3 MB) | 0.09 s |

The receipts' `JSON.parse` is about two thirds of a warm build. Two ways to avoid it were timed:

| Approach | Measure | Result |
|---|---|---|
| Keep each receipt's parsed form in the store | Load a store of every parsed receipt: 155,475,467 characters of JSON or 145,407,376 bytes of `node:v8` | 2.00 s (`JSON.parse`) or 1.18 s (`v8.deserialize`), no faster than parsing the receipts |
| Parse a task's receipts only when its list is read (chosen) | Warm build, then reading the lists of `DH-2300` and `*`, as `status DH-2300` does; 5 builds per series, two series per script | release median 2.50 s and 2.43 s; changed median 0.71 s and 0.43 s |

The chosen approach cuts the warm build by about 70 to 80%, well past the 25% bar of plan step 1. Keeping parsed forms would have made the store as large as the receipts for no gain, the same result DH-1513 found for task files.

## Setup

- **Ledger.** This project's `hb/backlog` at `652f4b02685af5e37c6f715af0dad0917bf15ce8` (N): 42,769 files, of which 34,804 are receipts. N-1 is its parent, `24c27a916d8214b14078c1200e03f74c226063d0`. N adds one receipt and changes one task file, so in the ahead state the build computes new parsed-store entries and saves them.
- **Scripts.** The release script is `.hornbook/releases/hornbook-0.12.635/bin` (`task.mjs` sha256 starts `0b8b9b835abf1ec3`). That release holds DH-2307. Its `lib` folder is identical to `components/backlog/lib` at the claim baseline. The changed script is `components/backlog/` of this branch at `b97f5318c6`, whose code is commit `5b1c8eb623`.
- **Clones.** Each script ran in its own scratch clone of the ledger, made with `git clone --no-checkout --single-branch --branch hb/backlog` in a task-created `hb-` folder under the system temp folder. Runs used `HB_PROJECT=<clone> HB_ACTOR= node <script>/task.mjs status DH-2300 --no-fetch`.
- **Measures.** `/usr/bin/time -o <file> -f '%e %M'` for wall time (s) and peak resident memory (KiB, shown in MiB). Each run records the 1-minute load average from `/proc/loadavg`, taken just before it, and the sha256 of its stdout.
- **Machine.** 20 cores, Node 24.24.0. The machine was shared with other work, at load 13.6 to 16.1 during the runs below.
- **States**, reset before every run, as in DH-2307's record:
  - **miss:** the clone's cache is filled at N by one `status`. Every `result-*.json` is deleted before each run.
  - **ahead:** once, with a fresh `.git/hb`, the clone's `refs/remotes/origin/hb/backlog` was set to N-1 and read once with `status`, and a copy of `.git/hb` was saved. Before each run that copy is restored and the ref is set to N.
- **Order.** For each state, five pairs alternate: the release run, then the changed run.

## Results

Every run exited 0. Every run of both scripts printed the same bytes, sha256 `de022aea856f2bcf328370722e228cf4803cd3b3d35b987f9bc92fd4cc5b09c8`. That is also the output DH-2307's record shows for this command.

### miss: `status DH-2300 --no-fetch`

| Pair | Load | Release s | Release MiB | Changed s | Changed MiB | stdout sha256 (first 16) | Same |
|---|---|---|---|---|---|---|---|
| 1 | 14.15 / 14.78 | 5.2 | 800 | 2.32 | 651 | de022aea856f2bcf | yes |
| 2 | 14.78 / 15.68 | 4.57 | 801 | 2.17 | 649 | de022aea856f2bcf | yes |
| 3 | 15.68 / 16.10 | 4.33 | 801 | 1.8 | 653 | de022aea856f2bcf | yes |
| 4 | 15.85 / 15.85 | 3.7 | 801 | 1.93 | 650 | de022aea856f2bcf | yes |
| 5 | 15.79 / 15.40 | 3.78 | 797 | 4.48 | 653 | de022aea856f2bcf | yes |
| median | | 4.33 | 801 | 2.17 | 651 | time 50%, memory 81% | |

### ahead: `status DH-2300 --no-fetch`

| Pair | Load | Release s | Release MiB | Changed s | Changed MiB | stdout sha256 (first 16) | Same |
|---|---|---|---|---|---|---|---|
| 1 | 13.58 / 14.33 | 7.44 | 822 | 2.15 | 672 | de022aea856f2bcf | yes |
| 2 | 14.71 / 14.97 | 4.27 | 815 | 1.99 | 678 | de022aea856f2bcf | yes |
| 3 | 14.97 / 14.89 | 4.34 | 826 | 1.87 | 669 | de022aea856f2bcf | yes |
| 4 | 14.90 / 14.90 | 3.55 | 818 | 1.81 | 675 | de022aea856f2bcf | yes |
| 5 | 14.35 / 13.92 | 3.73 | 824 | 1.72 | 672 | de022aea856f2bcf | yes |
| median | | 4.27 | 822 | 1.87 | 672 | time 44%, memory 82% | |

### Summary

| State | Median time, changed / release | Target | Met | Median peak memory, changed / release (recorded, not targeted) |
|---|---|---|---|---|
| miss | 2.17 s / 4.33 s = 50% | at most 80% | yes | 651 / 801 MiB = 81% |
| ahead | 1.87 s / 4.27 s = 44% | at most 50% | yes | 672 / 822 MiB = 82% |

In the ahead state, each changed run wrote one new 287-byte added file next to the 5.5 MB store file of N-1, and replaced none. Each release run replaced the 4.5 MB `parsed.json`. The release's ahead runs took 3.6 to 7.4 s here. DH-2307's took 8 to 11 s at load 31 to 33, when the rename that replaces `parsed.json` took 7.9 s of one 11.3 s run. That rename's cost follows the disk's other work, which was lighter during these runs.

### Earlier series at `0c245d4bf16c`

Before choosing N, the same pairs ran at the ledger commit `0c245d4bf16c7ed3e6b3925dba6786b90a08b794`, the child of N, at load 18.7 to 32.3. Its only change from N is `optimisation.jsonl`, so its ahead state saved no store entry. Every pair printed the same sha256 as above.

| State | Median time, changed / release | Median peak memory, changed / release |
|---|---|---|
| miss | 2.5 s / 4.84 s = 52% | 651 / 801 MiB = 81% |
| ahead, no new receipt | 1.64 s / 3.39 s = 48% | 676 / 803 MiB = 84% |

## Byte-identical models in tests

`npm test -- test/backlog-parsed-store.test.mjs` checks that a build with a warm store is deep-equal to a build without a store once every list is read. The same file checks that the build runs `JSON.parse` on no receipt text whose blob the store holds, and that reading one task's list parses that task's receipts alone.

## Clean-up

The scratch folder, holding both clones, the copies of both scripts, the saved ahead-state caches and the probe scripts, was removed with one `rm -rf` of the task-created `hb-` folder after this record was written.
