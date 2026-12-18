# DH-2348: the first list after a release reuses delivered-diff answers and file lists

DH-2348 changes what a new task-script version does on its first read when it has no cache folder of its own yet. Before, it worked out every delivered-diff (`d`) answer again with two `git diff` processes each, and read the ledger commit's file list and receipt order again with one `ls-tree` and one `log --reverse`. Now a version folder carries a `read-code` mark, the sha256 of `lib/fast-lane.mjs` and `lib/ledger.mjs`, and a new version takes `d` answers and file lists from the most recently used other folder whose `read-code` equals its own. This record compares the release script with the changed script on this project's real ledger, in that new-version state, as DH-2333's record (docs/investigations/dh-2323-answer-reuse.md) did.

Every run of both scripts printed the same bytes. The changed script starts no `log --reverse`, no `ls-tree` and no `cat-file`, and 24 `diff` processes, as many as a warm run of the same script; the release script starts 572 `diff` and one `log --reverse`. The changed median, 19.35 s, is 49% of the release median, 39.70 s, and about what a warm run of the changed script takes (24.37 s in the profile below).

## Setup

- **Ledger.** This project's `hb/backlog` at `52de738ff1ba9bd9acd75855b178999ccef20869`: 42,836 files.
- **Scripts.** The release arm is `components/backlog/` at the integration head with DH-2333, the claim baseline `c5757ce66a` (`git archive`). The changed arm is `components/backlog/` of this branch at `4ca42486f5`, whose script code equals the change commit `18a8512252`.
- **Clone.** One scratch clone, made with `git clone --shared --no-checkout` of the main checkout in a task-created `hb-` folder under the system temp folder. Its `refs/remotes/origin/hb/backlog` was set to the ledger commit above, `main` was checked out, and automatic gc and maintenance were turned off (`gc.auto 0`, `maintenance.auto false`). Both scripts ran in this clone, each from its own extracted folder: `HB_PROJECT=<clone> HB_ACTOR= HB_SESSION= node <script>/components/backlog/task.mjs list --status READY --json --no-fetch`. `--no-fetch` holds the ledger at the commit above.
- **Measures.** `/usr/bin/time -o <file> -f '%e %M'` records wall time (s) and peak resident memory (KiB, shown here in MiB). For each run, the record keeps the sha256 of its stdout and the 1-minute load average from `/proc/loadavg`, read right after the run.
- **Machine.** 20 cores and Node 24.24.0, shared with other builds and lane checks. The 1-minute load was 16.6 to 24.6 during the runs.
- **State.** Prepared once for both arms:
  - With no `.git/hb/cache` and no blob store, the changed script ran the list once. This cold run took 324.25 s and 1,480 MiB and printed the same bytes as every run below.
  - Its one version folder was renamed to another script hash, 64 `a`, as `test/backlog-cache.test.mjs` does, and a copy of `.git/hb/cache` was saved. That folder held one file list (of the ledger commit above), `answers-code`, `read-code`, one parsed-store file, one printed result and these answers: 23,205 `o`, 23,205 `v`, 3,762 `a`, 1,517 `c`, 1,475 `m`, 2,826 `p`, 160 `q`, 4 `f` and 274 `d`.
  - Both arms started from this same saved copy: the release script reads no `read-code` file, so for it the folder is what its own cold run leaves (DH-2333's `answers-code` equals the release's own mark, since neither `lib/format.mjs`, `lib/ledger.mjs` nor `lib/state.mjs` changed). The release arm is therefore DH-2333's new-version state, and the changed arm is the same state after a release whose two read files are unchanged.
  - Before every run, `.git/hb/cache` was removed and the saved copy restored. The arm then had another version's folder and no folder of its own. The shared blob store `.git/hb/blobs` stayed in place.
- **Order.** Five pairs alternate: the release run, then the changed run.

## Results

Every run exited 0 and printed stdout sha256 `377dbc3b74fda23402f2301045a0aad1a1d851557c9d7d0b1e6dd14827cafea1`.

| Pair | Load after (1 min) | Release s | Release MiB | Changed s | Changed MiB | Same stdout |
|---|---|---|---|---|---|---|
| 1 | 19.56 / 18.13 | 43.22 | 940 | 18.69 | 932 | yes |
| 2 | 17.29 / 16.58 | 39.08 | 961 | 16.14 | 935 | yes |
| 3 | 18.84 / 19.65 | 39.80 | 958 | 23.28 | 934 | yes |
| 4 | 17.40 / 17.16 | 37.21 | 939 | 20.76 | 930 | yes |
| 5 | 18.57 / 18.27 | 39.70 | 956 | 19.35 | 933 | yes |
| median | | 39.70 | 956 | 19.35 | 933 | time 49% |

## Profile

A sixth run of each arm in the same state, and then warm runs of the changed script on the folder its sixth run created, with its printed results removed before each, used `test/count-git.mjs` (`node --import <file URL of test/count-git.mjs>` with `HB_TEST_GIT_LOG`) to log each git process and its time:

| Run | Wall s | Peak MiB | Load (1 min) | git processes | git ms | `diff` | `log --reverse` | `ls-tree` | `cat-file` | `rev-list` |
|---|---|---|---|---|---|---|---|---|---|---|
| release, new version | 39.87 | 960 | 17.43 | 783 | 22,916 | 572 / 10,544 ms | 1 / 6,848 ms | 1 / 141 ms | 1 / 9 ms | 190 / 5,186 ms |
| changed, new version | 23.05 | 933 | 18.55 | 232 | 7,421 | 24 / 282 ms | 0 | 0 | 0 | 190 / 6,971 ms |
| changed, warm (1) | 42.06 | 879 | 23.04 | 232 | 11,952 | 24 / 438 ms | 0 | 0 | 0 | 190 / 11,142 ms |
| changed, warm (2) | 24.37 | 879 | 24.60 | 232 | 6,288 | 24 / 259 ms | 0 | 0 | 0 | 190 / 5,823 ms |

The changed new-version run starts the same 232 git processes as a warm run of its script: 24 `diff`, the same as warm, no `log --reverse`, no `ls-tree` and no `cat-file`. The release run starts 548 more `diff` processes for the `d` answers and the one `ls-tree` and `log --reverse` of the file list and receipt order. The first warm run's 42.06 s came at the run's highest load and lies in `rev-list` time, which both arms share; the second warm run took 24.37 s. The 24 remaining `diff` processes and the 190 `rev-list` processes are the same in every run of both scripts, so this task does not change them. Peak memory is about the same in both arms; the changed new-version run keeps about 54 MiB more than a warm one, which is the parsed store a new folder still builds (DH-2332's scope).

## Clean-up

The scratch clone, both extracted scripts, the saved cache copy, the outputs and the git logs were inside one task-created `hb-` folder under the system temp folder, and that folder was removed with `rm -rf` after these numbers were copied here. No ledger was written, and nothing was pushed.
