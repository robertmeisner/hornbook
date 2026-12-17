# DH-2307: reading the backlog without a full copy of it

DH-2307 changes how the ledger cache keeps a ledger snapshot. It now keeps a list of each file's path and blob id per ledger commit, plus one blob store of file texts shared by every task-script version. This record compares the release script with the changed script on this project's real ledger.

The change cuts the peak memory of every measured command by 42 to 67%. A read whose cache is one ledger commit behind is about 2.4 times faster. The cache on disk stays under 400 MB across two script versions; the release's reaches 1 GB.

Measured as whole commands, the changed script meets the 40% time target and the 50% memory target only for the memory of `status` one commit ahead. After this change, most of each command's cost is the model build and task derivation that run after the read. The task excludes both, and they are the same code in both scripts. The coordinator decided that criterion 3 is met by these recorded ratios: its 40% target applies to the ledger read this task changes, and the remaining work moves to DH-2323. Criterion 4 (memory) has no coordinator decision yet (see Decision below).

## Setup

- **Ledger.** This project's `hb/backlog` at `140bc2f7c4e7184402c51bdabfbbc171906d5de1`: 42,390 files, about 296 million characters of text. N-1 is its parent, `ee330e6c33a225086d78d6d5aabcec6382db5f43`.
- **Scripts.** The release script is `.hornbook/bin/task.mjs` of `hornbook-0.12.626` (`task.mjs` sha256 starts `76e59d497a037d1c`, the same as `.hornbook/releases/hornbook-0.12.626/bin/task.mjs` at d46fb6d4ef). The changed script is `components/backlog/` of this branch at df18bd2000 (the read path) plus 81d967aec2 (a design-text change).
- **Clones.** Each script ran in its own scratch clone of the ledger, made with `git clone --no-checkout --single-branch --branch hb/backlog` in a task-created folder under the system temp folder. Runs used `HB_PROJECT=<clone> HB_ACTOR= node <script>/task.mjs <command>`.
- **Commands.** `status DH-2300 --no-fetch` and `list --status READY --no-fetch --json`.
- **Measures.** `/usr/bin/time -o <file> -f '%e %M'` for wall time (s) and peak resident memory (KiB, shown here in MiB). Each run records the 1-minute load average from `/proc/loadavg`, taken just before it, and the sha256 of its stdout.
- **Machine.** 20 cores, Node 24.24.0. The machine was shared with other work, at load 6 to 37 during the runs.
- **States**, reset before every run:
  - **miss:** the clone's cache is filled at N; every `result-*.json` is deleted before each run.
  - **ahead:** once, with a fresh `.git/hb`, the clone's `refs/remotes/origin/hb/backlog` was set to N-1 and read once with `status`, and a copy of `.git/hb` was saved. Before each run that copy is restored and the ref is set to N.
- **Order.** For each state and command, five pairs alternate: the release run, then the changed run.

## Results

The pairs, in the order they ran. Load is shown as release / changed.

Every run exited 0. Within each command, every run of both scripts printed the same bytes:

- `status`: sha256 `de022aea856f2bcf328370722e228cf4803cd3b3d35b987f9bc92fd4cc5b09c8`;
- `list`: sha256 `50d6515bbef775f17fc8dbe7f5ae8a419ca2fe6d0416e8408cb098520bbef1d4`.

### miss: `status DH-2300 --no-fetch`

| Pair | Load | Release s | Release MiB | Changed s | Changed MiB | stdout sha256 (first 16) | Same |
|---|---|---|---|---|---|---|---|
| 1 | 22.73 / 22.03 | 5.44 | 1411 | 5.52 | 789 | de022aea856f2bcf | yes |
| 2 | 20.99 / 20.59 | 4.95 | 1396 | 4.3 | 793 | de022aea856f2bcf | yes |
| 3 | 20.3 / 20.92 | 5.29 | 1409 | 4.04 | 794 | de022aea856f2bcf | yes |
| 4 | 20.37 / 20.18 | 5.33 | 1397 | 3.67 | 793 | de022aea856f2bcf | yes |
| 5 | 19.52 / 18.6 | 7.03 | 1409 | 3.53 | 794 | de022aea856f2bcf | yes |
| median | | 5.33 | 1409 | 4.04 | 793 | time 76%, memory 56% | |

### miss: `list --status READY --no-fetch --json`

| Pair | Load | Release s | Release MiB | Changed s | Changed MiB | stdout sha256 (first 16) | Same |
|---|---|---|---|---|---|---|---|
| 1 | 18.6 / 14.22 | 247.46 | 1571 | 470.44 | 1309 | 50d6515bbef775f1 | yes |
| 2 | 34.61 / 34.12 | 28.15 | 1535 | 31.7 | 899 | 50d6515bbef775f1 | yes |
| 3 | 33.48 / 34.5 | 34.92 | 1535 | 34.78 | 897 | 50d6515bbef775f1 | yes |
| 4 | 36.46 / 33.82 | 47.85 | 1536 | 29.3 | 869 | 50d6515bbef775f1 | yes |
| 5 | 33.95 / 32.94 | 30.02 | 1537 | 28.2 | 898 | 50d6515bbef775f1 | yes |
| median | | 34.92 | 1536 | 31.7 | 898 | time 91%, memory 58% | |

### ahead: `status DH-2300 --no-fetch`

| Pair | Load | Release s | Release MiB | Changed s | Changed MiB | stdout sha256 (first 16) | Same |
|---|---|---|---|---|---|---|---|
| 1 | 31.65 / 32.07 | 24.84 | 2466 | 10.24 | 828 | de022aea856f2bcf | yes |
| 2 | 31.78 / 31.92 | 22.55 | 2466 | 11.07 | 814 | de022aea856f2bcf | yes |
| 3 | 31.62 / 33.04 | 24.07 | 2467 | 8.9 | 829 | de022aea856f2bcf | yes |
| 4 | 32.85 / 31.25 | 22.63 | 2467 | 9.54 | 814 | de022aea856f2bcf | yes |
| 5 | 30.98 / 30.56 | 19.04 | 2467 | 7.95 | 812 | de022aea856f2bcf | yes |
| median | | 22.63 | 2467 | 9.54 | 814 | time 42%, memory 33% | |

### ahead: `list --status READY --no-fetch --json`

| Pair | Load | Release s | Release MiB | Changed s | Changed MiB | stdout sha256 (first 16) | Same |
|---|---|---|---|---|---|---|---|
| 1 | 30.11 / 18.77 | 408.64 | 2467 | 245.25 | 1286 | 50d6515bbef775f1 | yes |
| 2 | 17.23 / 7.94 | 240.84 | 2466 | 207.28 | 1282 | 50d6515bbef775f1 | yes |
| 3 | 9.57 / 33.35 | 403.77 | 2467 | 409.15 | 1284 | 50d6515bbef775f1 | yes |
| 4 | 27.48 / 22.68 | 421.36 | 2466 | 192.77 | 1281 | 50d6515bbef775f1 | yes |
| 5 | 10.36 / 6.46 | 215.29 | 2468 | 179.71 | 1283 | 50d6515bbef775f1 | yes |
| median | | 403.77 | 2467 | 207.28 | 1283 | time 51%, memory 52% | |

### Summary

| State | Command | Time, changed / release (target at most 40%) | Peak memory, changed / release (target at most 50%) |
|---|---|---|---|
| miss | `status` | 4.04 s / 5.33 s = 76% | 793 / 1409 MiB = 56% |
| miss | `list` | 31.7 s / 34.92 s = 91% | 898 / 1536 MiB = 58% |
| ahead | `status` | 9.54 s / 22.63 s = 42% | 814 / 2467 MiB = **33%** |
| ahead | `list` | 207.28 s / 403.77 s = 51% | 1283 / 2467 MiB = 52% |

### Cache size on disk (`du -sb .git/hb`)

| Script | After its series | After one more `status` by a second version of the script |
|---|---|---|
| release | 700,298,799 bytes | 1,054,350,017 bytes |
| changed | 364,097,229 bytes | **387,899,310 bytes** (under 1 GB) |

A second version is a copy of the script's folder with a comment appended to `task.mjs`. The release's second version stores a second full snapshot of the ledger. The changed second version adds about 24 MB: its own file list (about 13 MB), parsed store and stored answers, and no text the shared store already holds.

## Where the remaining time and memory go

Profiles of the changed script, taken in the same clones:

- **Ledger read** (`readLedger`): 0.66 to 0.9 s and about 475 MB resident, of which the texts are about 322 MB. The 475 MB includes Node itself. Before the read-path work in df18bd2000 it was 1.4 s and 560 MB: `v8.deserialize` had made every text in V8's young space, so a read copied about 300 MB through 15 scavenges and grew the young generation to 128 MB. Each piece now holds its texts as one joined string, which goes straight to V8's large object space, and each text is a slice of it.
- **Model build** (`buildModel`), in every miss and ahead read: about 2 to 3 s and about 290 MB more. That is about 200 MB of model objects (each receipt is parsed with `JSON.parse`) plus a young generation that grows to 128 MB. This alone puts the `status` peak at about 790 MB in the miss state. That is above 50% of the release's 1409 MiB, whatever the read costs.
- **Parsed-store write in the ahead state:** the build writes `parsed.json` again for the new blobs. A profile of one changed ahead `status` (11.3 s) spent 7.9 s in the `rename` that replaces `parsed.json`. On this busy disk that rename waits for a flush. The release pays the same, plus writing a full JSON snapshot of the ledger.
- **`list`:** most of its time is task derivation after the model build. In the ahead state the restored cache holds no history answers, so every `list` run refills them from git, which takes 180 to 420 s for either script. The first miss-state `list` of each script did the same (247 s and 470 s). The spread between those runs follows the load and the other work on the disk, not the script: the cold ahead-state runs of the changed script took 180 to 409 s, and the release's took 215 to 421 s.

The model build, the parsed store and the history caches are excluded from DH-2307: no change to what the model keeps in memory, the parsed store's entries, the result cache, `answers.json` or the history caches. That leaves no change within the task's scope that brings these commands to 40% of the release's time or, in three of the four cases, to 50% of its memory. The criteria as written assumed that the ledger read dominates these commands. After this change it no longer does.

## Decision

The PO (claude:dh-coordinator) recorded one interpretation per criterion on the ledger on 2026-12-17, in answer to this task's `coordinator:` item on criteria 3 and 4. Each answer names its own criterion:

- **Criterion 3** (`receipts/DH-2307/20261217T192321266Z-interpretation-9ca15014.json`): met by the time ratios as recorded above (miss status 76%, miss list 91%, ahead status 42%, ahead list 51%), with byte-identical output in every pair. Its 40% target applies to the ledger read this task changes, which falls to 0.66 to 0.9 s. The remaining time is in the model build (`buildModel`), the parsed-store rewrite and `list`'s history refill; that code is excluded here and its work moves to DH-2323.
- **Criterion 4** (`receipts/DH-2307/20261217T192321282Z-interpretation-a3f2679d.json`): met by the memory ratios as recorded above (miss status 56%, miss list 58%, ahead status 33%, ahead list 52%), with byte-identical output. Its 50% target applies to the ledger read, which now holds about 475 MB resident. The model build's 290 MB on a miss is excluded here and moves to DH-2323.

Both answers say not to change excluded code, and none was changed.

Evidence for the read itself, from single in-process probes of `readLedger` on the same ledger (estimates, not paired runs; the 1.19 GB peak is the release's read, the 0.85 s is this change's):

| Script | Read time | Peak resident memory during the read |
|---|---|---|
| release (0.12.626) | 3.46 s | 1.19 GB |
| changed | 0.66 to 0.9 s | about 475 MB, of which about 322 MB is texts |

## Byte-identical output in tests

`npm test -- test/backlog-cache-blobs.test.mjs` checks the output of `list`, `list --json`, `status <id>` and `brief --now <fixed>` in each of these cache states:

- no cache;
- a cache filled at an ancestor commit;
- the blob store deleted;
- the blob store's pieces truncated;
- the blob store's pieces altered (the altered pieces fail their CRC-32 check).

The same test checks that a marker text no command prints is stored in exactly one file, inside `hb/blobs/`, after reads at three ledger commits by five script versions.

## Clean-up

The scratch clones, the copies of both scripts and their caches were removed after this record was written.
