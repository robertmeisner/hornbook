# DH-2333: the first list after a release reuses owner and version answers

DH-2333 (a child of DH-2323) changes what a new task-script version does on its first read when it has no cache folder of its own yet. Before, it worked out again from git who owned each task (`o`) and which version the task had (`v`) at every old ledger commit those answers name. Now it takes those answers from the previous version's folder when that folder's `answers-code` mark equals its own. This record compares the release script with the changed script on this project's real ledger, in that new-version state.

The changed script starts no point read: 141 `cat-file --batch` processes, about 12 s of git time, are gone. Its peak memory falls from about 1,574 MiB to about 948 MiB (60%). Every run of both scripts printed the same bytes. The changed median, 44.89 s, is 63% of the release median, 71.57 s, so the 40% target of criterion 4 is **missed**. What remains is outside this task's scope (see Profile). The 40% target was set from DH-2307's record of 180 to 420 s for a list missing its answers. Once DH-2307 landed, the release itself took 51 to 116 s in this state, because the blob store and the fixed-commit answers are already shared between versions.

## Setup

- **Ledger.** This project's `hb/backlog` at `d53cd42bde7415a79ac3151760111ce1b29eb671`: 42,717 files.
- **Scripts.** The release script is `components/backlog/` at the claim baseline `b4c5b143e4` (`git archive`). The changed script is `components/backlog/` of this branch at `94d2f80961`.
- **Clone.** One scratch clone, made with `git clone --shared --no-checkout` of the main checkout in a task-created `hb-` folder under the system temp folder. Its `refs/remotes/origin/hb/backlog` was set to the ledger commit above, and `main` was checked out. Automatic gc and maintenance were turned off in the clone. Both scripts ran in this clone, each from its own extracted folder: `HB_PROJECT=<clone> HB_ACTOR= HB_SESSION= node <script>/components/backlog/task.mjs list --status READY --json --no-fetch`. `--no-fetch` holds the ledger at the commit above.
- **Measures.** `/usr/bin/time -o <file> -f '%e %M'` records wall time (s) and peak resident memory (KiB, shown here in MiB). For each run, the record keeps the sha256 of its stdout and the 1-, 5- and 15-minute load averages from `/proc/loadavg`, read right after the run.
- **Machine.** 20 cores and Node 24.24.0, shared with other builds and lane checks. Load was 11 to 36 during the runs.
- **States.** Each arm was prepared once:
  - The clone's `.git/hb/cache` was removed, and the arm's script ran the list once. This was a cold run: 549 s for the release and 429 s for the changed script, each printing the same bytes as below.
  - The arm's one version folder was renamed to another script hash, as `test/backlog-cache.test.mjs` does: 64 `a` for the release and 64 `b` for the changed script. A copy of `.git/hb/cache` was then saved.
  - Both saved folders held the same answers: 23,141 `o`, 23,141 `v`, 3,726 `a`, 1,505 `c`, 1,459 `m`, 2,794 `p`, 156 `q`, 4 `f` and 273 `d`. Only the changed script's folder held `answers-code`, which this change writes when it creates a folder.
  - Before every run, `.git/hb/cache` was removed and the arm's saved copy was restored. The arm then had another version's folder and no folder of its own. The shared blob store `.git/hb/blobs`, written alike by both scripts, stayed in place.
- **Order.** Five pairs alternate: the release run, then the changed run.

## Results

Every run exited 0. Every run of both scripts printed the same bytes, with stdout sha256 `2787002b784826479928e142317202792723fd30e042431dffaef5f25d86b756`.

| Pair | Load after (1 min) | Release s | Release MiB | Changed s | Changed MiB | Same stdout |
|---|---|---|---|---|---|---|
| 1 | 27.56 / 25.49 | 85.37 | 1587 | 44.89 | 948 | yes |
| 2 | 23.57 / 30.35 | 67.48 | 1572 | 61.13 | 946 | yes |
| 3 | 36.05 / 31.16 | 115.94 | 1574 | 47.02 | 949 | yes |
| 4 | 24.09 / 19.47 | 71.57 | 1572 | 33.24 | 946 | yes |
| 5 | 13.64 / 11.43 | 50.58 | 1584 | 28.19 | 950 | yes |
| median | | 71.57 | 1574 | 44.89 | 948 | time 63%, memory 60% |

## Profile

A sixth run of each arm in the same state, plus one warm run of the changed script on its own folder with its printed results removed, used `test/count-git.mjs` to log each git process and its time:

| Run | Wall s | Peak MiB | git processes | git ms | `cat-file --batch` | `diff` | `log --reverse` | `rev-list` |
|---|---|---|---|---|---|---|---|---|
| release, new version | 57.91 | 1599 | 920 | 34,237 | 142 / 12,181 ms | 570 / 10,692 ms | 1 / 6,401 ms | 188 / 4,649 ms |
| changed, new version | 41.54 | 932 | 779 | 21,160 | 1 / 12 ms | 570 / 8,187 ms | 1 / 7,591 ms | 188 / 4,962 ms |
| changed, warm | 27.89 | 890 | 230 | 7,853 | 0 | 24 / 309 ms | 0 | 188 / 7,283 ms |

The change removes the point reads: 141 `cat-file --batch` processes, each over `<commit>^{commit}`, `config.yml` and the task file, are gone. Parsing those task texts is also why peak memory fell. The gap between a new version and a warm run lies elsewhere:

- 546 `diff` processes of the delivered-diff (`d`) answers. This task excludes lending them.
- One `log --reverse` of the receipt order, and the file list of the ledger commit. Both are kept per version and belong to the ledger read, which this task excludes (DH-2307).
- The parsed store, `parsed.json` per version, which DH-2332 covers.

## Clean-up

The scratch clone, both extracted scripts, the saved cache copies, the outputs and the profiles were inside one task-created `hb-` folder under the system temp folder, and that folder was removed with `rm -rf` after these numbers were copied here. The scratch worktree used for the failing-test run was removed with `git worktree remove`. No ledger was written, and nothing was pushed.
