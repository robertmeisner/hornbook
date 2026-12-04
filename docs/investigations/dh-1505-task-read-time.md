# DH-1505: where `hb task status` and `hb task show` spend their time

Reading one task with `hb task status` or `hb task show` takes 4 to 7 seconds on this machine under heavy load. This report splits that time into node start-up, git processes and the work inside the task script. It measures both commands cold and warm, on a small fixture ledger and on this repository's ledger. It ends with one follow-up change for the coordinator to file. No command was changed.

**Answer in short.** On this repository's ledger, a cold `status` took a median of 4.45 s at load 26 to 28. Node start-up was 84 ms of that, and git 64 ms in 5 processes. The other 4.26 s (96%) is work inside the script. A CPU profile shows where that work goes: 53% rebuilds the whole ledger model from the 1,507 task files and 20,357 receipts, and 25% reads the 108.7 MiB ledger snapshot file. A warm read (a result-cache hit) took 0.27 s. On a 5-task fixture ledger the same cold read took 0.22 s. The time grows with the size of the ledger, not with process starts.

## Setup

- **Machine.** This WSL machine: 20 cores, Node v24.22.2. The load was whatever the machine carried, 26 to 33 during the measurements. It was recorded, never controlled.
- **Code.** Commit `15ffe436b` (`Activate hornbook-0.12.359`), the claim baseline of this task, in this task's worktree. The timed script is `components/backlog/task.mjs`. Its script hash is `5152718312f2…`, the same as the active release's `.hornbook/bin/task.mjs`, so `hb task status` runs the same code and uses the same cache folder.
- **Profiler.** `scripts/profile-backlog.mjs` (DH-994) from the same commit. It prints `wallMs`, `loadAverage` (the 1-minute load average just after the run), the git process count and milliseconds by subcommand, and `otherMs`. It counts the git processes that any node program started by the command launches with `spawnSync`.
- **Date.** 2026-12-04. Row times are UTC. `uptime` prints local time (CET, UTC+1).

### The ledgers

| Ledger | Ledger commit | Tasks | Receipts | Also |
|---|---|---|---|---|
| Fixture | `7f7174e9f5dd` | 5 | 11 (5 draft, 2 grill, 2 adjudication, 2 decision) | 5 version snapshots, 17 ledger commits, snapshot file 19 KB |
| This repository | `2709a19c6778` | 1,507 | 20,357 | 3,939 version snapshots, 17,616 ledger commits, snapshot file 108.7 MiB |

The fixture was built the way `test/backlog-helpers.mjs` builds one: `setup(5)`, which inits the ledger and creates and refines DH-1 to DH-5, then `makeReady` for DH-1 and DH-2. The fixture was copied out of the test temporary folder to `/tmp/hb-dh1505-25UW/fixture/p`. Its own copy of the script at `.harness/bin/task.mjs` has the same script hash. The fixture reads target DH-1 (READY), and the real-ledger reads target DH-1505.

Counts are from `git ls-tree -r -z --name-only <ledger commit>`: `.md` files under `tasks/`, files under `receipts/` and files under `versions/`. Commit counts are from `git rev-list --count`.

## Method

**Commands.** Every read was run by the profiler, from this worktree:

```
node scripts/profile-backlog.mjs <folder> -- node <script> status <id> --no-fetch
node scripts/profile-backlog.mjs <folder> -- node <script> show <id> --no-fetch
node scripts/profile-backlog.mjs <folder> -- node -e ""
```

- Fixture: `<folder>` is `/tmp/hb-dh1505-25UW/fixture/p`, `<script>` is `.harness/bin/task.mjs` there, and `<id>` is `DH-1`.
- This repository: `<folder>` is this worktree, `<script>` is `components/backlog/task.mjs`, and `<id>` is `DH-1505`.

The script takes its project from its own location (`HB_PROJECT` overrides it). That is why the fixture runs its own copy.

**States.** The cache lives in `<git common dir>/hb/cache/<script hash>/`. It holds the result store (`result-<key>.json`, DH-1272), the ledger snapshots (`snapshot-<commit>.json`) and `answers.json`.

- **Cold** means a result-store miss and nothing else. Before each cold read, the result entry the previous cold read of the same command had written was deleted by its exact name. Only entries these reads wrote were deleted. The snapshot of the ledger commit and `answers.json` were kept, as in DH-1273. A cold read therefore loads the stored snapshot and rebuilds the model, but reads no ledger blobs from git.
- **Warm** means the same read again right afterwards: a result-store hit.
- **Snapshot miss** means the first read after one ledger write: the cache holds the snapshot of the parent commit only. The grill asked for this state (finding S1), because a ledger write makes the next read of any task miss both stores. It was measured in an isolated clone, so that deleting a snapshot slowed no other session on this machine. See [The first read after a ledger write](#the-first-read-after-a-ledger-write).

The driver checked the state of every read. It listed the cache folder before and after the read. "miss" means the read wrote a new result entry, and "hit" means it wrote none. "snapshot built" means a new snapshot file appeared. Cold and warm outputs were byte-identical in every pair (same SHA-256 of the printed output).

**Columns.** Wall s, Load (1 min), Git processes and Git ms come from the profiler's JSON for that read. Node start-up ms is the wall time of `node -e ""`, run through the same profiler just before the pair, within the same few seconds. It therefore pays the same counter import that the profiler adds to every node program. Rest ms is the wall time minus git time minus node start-up. It covers loading the script's modules, computing the result key, reading the snapshot, rebuilding the model, deriving the task and printing. Medians are taken per column, so the median parts need not add up to the median wall time.

A sample of the profiler's raw output, for the first cold `status` on this repository's ledger:

```json
{"wallMs":2981,"loadAverage":26.19,"git":{"count":5,"ms":39,"subcommands":{"rev-parse":{"count":4,"ms":22},"worktree":{"count":1,"ms":17}}},"network":{"count":0,"ms":0},"otherMs":2942}
```

## Fixture ledger (5 tasks, 11 receipts)

Snapshot `7f7174e9f5dd` was present for every read. `uptime` before: `08:34:31 up 15 days,  4:55,  1 user,  load average: 28.23, 27.48, 26.38`. `uptime` after: `08:34:38 up 15 days,  4:55,  1 user,  load average: 27.05, 27.25, 26.32`.

| Command | State | Repeat | Time (UTC) | Wall s | Load (1 min) | Git processes | Git ms | Node start-up ms | Rest ms | Result store |
|---|---|---|---|---|---|---|---|---|---|---|
| status | cold | 1 | 07:34:31 | 0.26 | 27.57 | 1 | 5 | 70 | 180 | miss |
| status | cold | 2 | 07:34:31 | 0.22 | 27.57 | 1 | 6 | 74 | 140 | miss |
| status | cold | 3 | 07:34:32 | 0.19 | 27.57 | 1 | 7 | 65 | 117 | miss |
| status | cold | 4 | 07:34:33 | 0.21 | 27.57 | 1 | 7 | 52 | 149 | miss |
| status | cold | 5 | 07:34:34 | 0.29 | 27.57 | 1 | 6 | 57 | 223 | miss |
| status | warm | 1 | 07:34:31 | 0.17 | 27.57 | 1 | 8 | 70 | 95 | hit |
| status | warm | 2 | 07:34:32 | 0.18 | 27.57 | 1 | 7 | 74 | 102 | hit |
| status | warm | 3 | 07:34:32 | 0.21 | 27.57 | 1 | 9 | 65 | 135 | hit |
| status | warm | 4 | 07:34:33 | 0.17 | 27.57 | 1 | 7 | 52 | 110 | hit |
| status | warm | 5 | 07:34:34 | 0.19 | 27.57 | 1 | 6 | 57 | 123 | hit |
| show | cold | 1 | 07:34:34 | 0.24 | 27.57 | 1 | 6 | 86 | 148 | miss |
| show | cold | 2 | 07:34:35 | 0.22 | 27.57 | 1 | 7 | 71 | 141 | miss |
| show | cold | 3 | 07:34:36 | 0.24 | 27.05 | 1 | 5 | 81 | 154 | miss |
| show | cold | 4 | 07:34:37 | 0.24 | 27.05 | 1 | 7 | 72 | 158 | miss |
| show | cold | 5 | 07:34:38 | 0.21 | 27.05 | 1 | 7 | 77 | 124 | miss |
| show | warm | 1 | 07:34:35 | 0.24 | 27.57 | 1 | 6 | 86 | 146 | hit |
| show | warm | 2 | 07:34:36 | 0.17 | 27.05 | 1 | 6 | 71 | 96 | hit |
| show | warm | 3 | 07:34:36 | 0.17 | 27.05 | 1 | 11 | 81 | 80 | hit |
| show | warm | 4 | 07:34:37 | 0.24 | 27.05 | 1 | 9 | 72 | 161 | hit |
| show | warm | 5 | 07:34:38 | 0.23 | 27.05 | 1 | 6 | 77 | 146 | hit |
| **status** | **cold, median** | 5 | | **0.22** | 27.57 | 1 | 6 | 65 | 149 | |
| **status** | **warm, median** | 5 | | **0.18** | 27.57 | 1 | 7 | 65 | 110 | |
| **show** | **cold, median** | 5 | | **0.24** | 27.05 | 1 | 7 | 77 | 148 | |
| **show** | **warm, median** | 5 | | **0.23** | 27.05 | 1 | 6 | 77 | 146 | |

On a small ledger, cold and warm differ by about 40 ms. The one git process is a `rev-parse`.

## This repository's ledger (1,507 tasks, 20,357 receipts)

Every read saw ledger commit `2709a19c6778`, whose snapshot was already in the shared cache folder. No read built a snapshot. `uptime` before: `08:34:45 up 15 days,  4:55,  1 user,  load average: 26.64, 27.16, 26.30`. `uptime` after: `08:35:38 up 15 days,  4:56,  1 user,  load average: 28.46, 27.51, 26.46`.

| Command | State | Repeat | Time (UTC) | Wall s | Load (1 min) | Git processes | Git ms | Node start-up ms | Rest ms | Result store |
|---|---|---|---|---|---|---|---|---|---|---|
| status | cold | 1 | 07:34:45 | 2.98 | 26.19 | 5 | 39 | 63 | 2879 | miss |
| status | cold | 2 | 07:34:48 | 3.57 | 26.01 | 5 | 42 | 64 | 3468 | miss |
| status | cold | 3 | 07:34:53 | 4.59 | 26.81 | 5 | 112 | 90 | 4384 | miss |
| status | cold | 4 | 07:34:59 | 4.45 | 26.75 | 5 | 83 | 109 | 4262 | miss |
| status | cold | 5 | 07:35:04 | 4.50 | 26.69 | 5 | 64 | 84 | 4347 | miss |
| status | warm | 1 | 07:34:48 | 0.25 | 26.19 | 5 | 41 | 63 | 146 | hit |
| status | warm | 2 | 07:34:52 | 0.25 | 26.01 | 5 | 56 | 64 | 127 | hit |
| status | warm | 3 | 07:34:58 | 0.27 | 26.81 | 5 | 51 | 90 | 133 | hit |
| status | warm | 4 | 07:35:03 | 0.30 | 26.75 | 5 | 42 | 109 | 147 | hit |
| status | warm | 5 | 07:35:09 | 0.32 | 26.69 | 5 | 56 | 84 | 184 | hit |
| show | cold | 1 | 07:35:09 | 4.92 | 27.35 | 5 | 107 | 94 | 4717 | miss |
| show | cold | 2 | 07:35:15 | 4.58 | 27.49 | 5 | 73 | 96 | 4415 | miss |
| show | cold | 3 | 07:35:21 | 4.50 | 27.21 | 5 | 88 | 163 | 4251 | miss |
| show | cold | 4 | 07:35:27 | 4.79 | 27.99 | 5 | 89 | 75 | 4622 | miss |
| show | cold | 5 | 07:35:32 | 4.50 | 28.15 | 5 | 91 | 133 | 4273 | miss |
| show | warm | 1 | 07:35:14 | 0.33 | 27.35 | 5 | 92 | 94 | 147 | hit |
| show | warm | 2 | 07:35:20 | 0.34 | 27.49 | 5 | 67 | 96 | 177 | hit |
| show | warm | 3 | 07:35:25 | 0.32 | 27.21 | 5 | 70 | 163 | 91 | hit |
| show | warm | 4 | 07:35:32 | 0.40 | 27.99 | 5 | 75 | 75 | 254 | hit |
| show | warm | 5 | 07:35:37 | 0.45 | 28.15 | 5 | 73 | 133 | 247 | hit |
| **status** | **cold, median** | 5 | | **4.45** | 26.69 | 5 | 64 | 84 | 4262 | |
| **status** | **warm, median** | 5 | | **0.27** | 26.69 | 5 | 51 | 84 | 146 | |
| **show** | **cold, median** | 5 | | **4.58** | 27.49 | 5 | 89 | 96 | 4415 | |
| **show** | **warm, median** | 5 | | **0.34** | 27.49 | 5 | 73 | 96 | 177 | |

Each read starts the same 5 git processes: 4 `rev-parse` and 1 `worktree`, cold or warm alike. In the median cold `status`, node start-up is 84 ms (1.9% of 4.45 s), git is 64 ms (1.4%), and the rest is 4.26 s (95.8%). For `show` the shares are 2.1%, 1.9% and 96.4%. The rest is far more than a third of the wall time, so a cold `status` was profiled. See [CPU profile of a cold `status`](#cpu-profile-of-a-cold-status).

The first cold `status` (2.98 s) was faster than the four after it (3.57 to 4.59 s). The builder did not find the cause. It is within the spread seen at this load.

## The first read after a ledger write

This state was measured in an isolated clone, `git clone --shared --branch main /home/user/dev-harness /tmp/hb-dh1505-25UW/clone`, with `maintenance.auto false` and `gc.auto 0`. The clone has its own git common dir, so it has its own cache folder. The worktree's script was run there with `HB_PROJECT=<clone>`, through the same profiler and with the same `--no-fetch` reads of DH-1505. The clone's `refs/remotes/origin/hb/backlog` was set with `git update-ref`:

1. The ref was set to `2709a19c6778`, the parent of ledger commit `a8d2af147375`, which the shared ledger tip had reached by then. Then one `status` read was run. That read started from an empty cache folder and built the parent's snapshot.
2. The ref was set to `a8d2af147375`, which is one ledger write later (20,358 receipts).
3. For each repeat, `snapshot-a8d2af147375….json` and every `result-*.json` in the clone's cache folder were deleted. Then the driver ran the node baseline, the read (a snapshot miss, which builds the new snapshot from the parent's by `diff-tree` and one `cat-file --batch`), and the same read again (warm).

`uptime` before: `08:37:51 up 15 days,  4:58,  1 user,  load average: 33.39, 29.63, 27.37`. `uptime` after: `08:38:58 up 15 days,  5:00,  1 user,  load average: 31.77, 29.93, 27.63`.

| Command | State | Repeat | Time (UTC) | Wall s | Load (1 min) | Git processes | Git ms | Node start-up ms | Rest ms | Result store |
|---|---|---|---|---|---|---|---|---|---|---|
| status | snapshot-miss | 1 | 07:38:15 | 6.69 | 32.96 | 5 | 55 | 113 | 6522 | miss, snapshot built |
| status | snapshot-miss | 2 | 07:38:23 | 5.94 | 32.64 | 5 | 54 | 106 | 5782 | miss, snapshot built |
| status | snapshot-miss | 3 | 07:38:29 | 5.93 | 32.59 | 5 | 40 | 72 | 5817 | miss, snapshot built |
| status | warm | 1 | 07:38:22 | 0.19 | 32.96 | 1 | 10 | 113 | 65 | hit |
| status | warm | 2 | 07:38:29 | 0.26 | 32.64 | 1 | 8 | 106 | 150 | hit |
| status | warm | 3 | 07:38:35 | 0.20 | 32.59 | 1 | 6 | 72 | 120 | hit |
| show | snapshot-miss | 1 | 07:38:36 | 5.96 | 31.66 | 5 | 46 | 75 | 5838 | miss, snapshot built |
| show | snapshot-miss | 2 | 07:38:43 | 6.79 | 32.18 | 5 | 100 | 75 | 6618 | miss, snapshot built |
| show | snapshot-miss | 3 | 07:38:51 | 6.02 | 31.77 | 5 | 53 | 113 | 5855 | miss, snapshot built |
| show | warm | 1 | 07:38:42 | 0.31 | 31.66 | 1 | 18 | 75 | 217 | hit |
| show | warm | 2 | 07:38:51 | 0.25 | 32.18 | 1 | 7 | 75 | 166 | hit |
| show | warm | 3 | 07:38:57 | 0.26 | 31.77 | 1 | 7 | 113 | 140 | hit |
| **status** | **snapshot-miss, median** | 3 | | **5.94** | 32.64 | 5 | 54 | 106 | 5817 | |
| **status** | **warm, median** | 3 | | **0.20** | 32.64 | 1 | 8 | 106 | 120 | |
| **show** | **snapshot-miss, median** | 3 | | **6.02** | 31.77 | 5 | 53 | 75 | 5855 | |
| **show** | **warm, median** | 3 | | **0.26** | 31.77 | 1 | 7 | 75 | 166 | |

The 5 git processes of a snapshot miss are `rev-parse`, `rev-list`, `diff-tree`, `cat-file` and `log`, taking 40 to 100 ms together. A warm read in the clone starts only 1 git process. The worktree's extra `rev-parse` and `worktree` calls do not occur there.

For comparison, a minute later the clone held both snapshots. The same cold and warm pairs, with result entries deleted as in [Method](#method), gave the following. `uptime` before: `08:39:34 up 15 days,  5:00,  1 user,  load average: 29.37, 29.53, 27.58`. `uptime` after: `08:40:01 up 15 days,  5:01,  1 user,  load average: 29.75, 29.60, 27.67`.

| Command | State | Repeat | Time (UTC) | Wall s | Load (1 min) | Git processes | Git ms | Node start-up ms | Rest ms | Result store |
|---|---|---|---|---|---|---|---|---|---|---|
| status | cold | 1 | 07:39:35 | 4.37 | 29.34 | 1 | 7 | 73 | 4285 | miss |
| status | cold | 2 | 07:39:40 | 3.97 | 29.79 | 1 | 5 | 60 | 3903 | miss |
| status | cold | 3 | 07:39:45 | 3.26 | 29.33 | 1 | 7 | 70 | 3183 | miss |
| status | warm | 1 | 07:39:39 | 0.24 | 29.34 | 1 | 7 | 73 | 163 | hit |
| status | warm | 2 | 07:39:44 | 0.19 | 29.79 | 1 | 7 | 60 | 123 | hit |
| status | warm | 3 | 07:39:48 | 0.20 | 29.33 | 1 | 7 | 70 | 118 | hit |
| show | cold | 1 | 07:39:49 | 3.29 | 29.3 | 1 | 7 | 80 | 3206 | miss |
| show | cold | 2 | 07:39:54 | 2.94 | 30.08 | 1 | 9 | 83 | 2848 | miss |
| show | cold | 3 | 07:39:57 | 3.48 | 29.75 | 1 | 6 | 52 | 3418 | miss |
| show | warm | 1 | 07:39:53 | 0.24 | 29.3 | 1 | 8 | 80 | 153 | hit |
| show | warm | 2 | 07:39:57 | 0.21 | 30.08 | 1 | 7 | 83 | 121 | hit |
| show | warm | 3 | 07:40:01 | 0.22 | 29.75 | 1 | 9 | 52 | 156 | hit |
| **status** | **cold, median** | 3 | | **3.97** | 29.34 | 1 | 7 | 70 | 3903 | |
| **status** | **warm, median** | 3 | | **0.20** | 29.34 | 1 | 7 | 70 | 123 | |
| **show** | **cold, median** | 3 | | **3.29** | 29.75 | 1 | 7 | 80 | 3206 | |
| **show** | **warm, median** | 3 | | **0.22** | 29.75 | 1 | 8 | 80 | 153 | |

The first read after a ledger write took about 2 s more than a cold read with its snapshot present (5.94 s against 3.97 s for `status`). This is an estimate across two minutes and loads of 32.6 and 29.3. Git accounts for less than 0.1 s of the difference. The rest is building the new snapshot in the script and writing its 108.7 MiB file. This is the state a read meets after any ledger write. On this machine that happened about once a minute during the measurements: the ledger has 6 commits between 08:32:13 and 08:36:58 local time.

**A read from an empty cache.** Step 1 above was a single read with no snapshot at all, as happens in a fresh clone or after the cache folder of a release is dropped. It took 23.12 s at load 32.95, with 39 git processes and 13.02 s of git time: 36 `cat-file` (8.83 s), 1 `log` (3.95 s), 1 `ls-tree` (0.23 s) and 1 `rev-parse`. It was measured once, as setup for the state above, not repeated. Here git, not the script, is the larger part. A new release's script hash opens a new cache folder (components/backlog/lib/cache.mjs, `openCache`), so the first read after each activation may meet this case. This may explain part of the 10 to 25 s reported in the consumer project, which this task did not measure (not verified).

## CPU profile of a cold `status`

Taken on this repository's ledger right after the table above. The result entry the last cold `status` had written (`result-f0e5c0eb3438….json`) was deleted. The ledger tip was still `2709a19c6778`, with its snapshot present:

```
node --cpu-prof --cpu-prof-dir /tmp/hb-dh1505-25UW/prof components/backlog/task.mjs status DH-1505 --no-fetch
```

The run took 6.28 s of wall time under the profiler, from load 28.80 before (`08:35:56`) to 29.85 after (`08:36:02`). The profile holds 5,083 ms of samples. The profile itself proves the read was a result miss: a hit returns before `load()`, and this run spent 80% of its samples in it. The read wrote a result entry. Its key differed from the deleted one because one of the refs in the key had moved in the meantime. No snapshot was built.

Time per function, including the functions it calls:

| Function | Profiled ms | Share |
|---|---|---|
| `load` (components/backlog/task.mjs:96), via `built` | 4,081 | 80.3% |
| `buildModel` (components/backlog/lib/state.mjs:144): parse every task file, parse, validate and hash every receipt | 2,719 | 53.5% |
| of which in its own body (receipt `JSON.parse`, path tests, map building) | 1,134 | 22.3% |
| of which `parseTask` (lib/format.mjs:138), 1,507 task files | 561 | 11.0% |
| of which `validateReceipt` (lib/state.mjs:56), 20,357 receipts | 372 | 7.3% |
| of which `taskVersion` (lib/format.mjs:214) | 317 | 6.2% |
| of which `sha256` of each receipt (lib/format.mjs:7) | 257 | 5.1% |
| `readLedger` → cache `snapshot` → `readJson`: read and parse the 108.7 MiB snapshot file | 1,244 | 24.5% |
| of which `readFileSync` | 704 | 13.9% |
| garbage collector | 524 | 10.3% |
| `model.derived` → `deriveTask` for DH-1505 | 169 | 3.3% |
| module loading (`import`, ESM loader) | 136 | 2.7% |

The largest single functions by their own time are `buildModel` (1,134 ms), the snapshot's `JSON.parse` in `readJson` (575 ms), `readFileSync` (547 ms) and the garbage collector (524 ms). The derivation of the one task asked for costs 169 ms. Nearly all the rest is loading the whole ledger so that one task can be derived.

## Conclusion and the follow-up

**Largest share.** The largest share of a cold `status` is the script's own work: 4.26 s of the 4.45 s median (96%) on this repository's ledger, of which rebuilding the whole ledger model in `buildModel` takes 53.5% of the profiled run (2.72 s of 5.08 s). Process starts are not the cause: node start-up (84 ms) and git (64 ms in 5 processes) together are 3.3% of the cold read.

**Proposed follow-up (one change).** Make `buildModel` reuse parsed files across reads. Keep the parsed form of each task file and receipt in the cache folder, keyed by blob id: for a task file its parsed fields and version, for a receipt its parsed object, its `validateReceipt` problems and its hash. A cold read would then parse, validate and hash only the blobs it has not seen. The cache folder is per script hash, so a change to the parsing code starts a new folder. After a ledger write only a few blobs change, so the same store also serves the first read after a write, which is the common case here.

**Expected saving (estimate).** The per-file work in the profile is `parseTask` 561 ms, `taskVersion` 317 ms, `validateReceipt` 372 ms, `sha256` 257 ms and most of `buildModel`'s own 1,134 ms. That is about 2.6 s of the 5.08 s profiled, or about half. Reading the parsed store would cost something, likely comparable to the receipt text it replaces in the snapshot. The estimate is therefore about 1.5 to 2.3 s saved per cold `status` or `show` on this ledger: from about 4.5 s to about 2.2 to 3.0 s at load 26 to 28, and a similar amount on the first read after a ledger write. **Estimate, not measured.** The follow-up should check that the stored form is not slower to read than the parse it replaces, and keep the model the same as now.

Not proposed now, noted for the coordinator: reading the 108.7 MiB snapshot is the second share (1.24 s, 24.5%). An empty cache (23 s, mostly git) is a separate case, which the first read after each release activation may meet.

## Caveats

- The load ranged from 26 to 33 across the four measurement blocks. Compare figures only within one block. The snapshot-miss and clone blocks were taken 2 to 4 minutes after the worktree block.
- The clone's refs are this repository's local branches, not its origin branches, so DH-1505's `status` output there differs from the worktree's. Both are reads of the same ledger.
- Node start-up was taken through the same profiler, so it includes the counter import that the profiler adds to every node program. The script's own module loading (136 ms in the profile) is counted in the rest, not in start-up.
- The profile adds overhead (6.28 s under the profiler against a 4.45 s median without it). Its shares are used, not its absolute times.
- DH-1273 measured a cold `status` at a median of 2.23 s on 2026-12-01 (docs/delivery-time.md) and this report measures 4.45 s. The ledger size at that time was not recorded, so the two are not compared.
- The fixture and real-ledger reads share the machine with the coordinator, the pump and lanes. The real-ledger reads used the shared cache folder. Only result entries that these reads had written were deleted, and no snapshot there was touched.

## Repeating the measurement

The driver below ran each block. It is not part of the repository; it lived in `/tmp/hb-dh1505-25UW/measure.mjs`. The copy here leaves out only its console progress line. Usage: `node measure.mjs <label> <folder> <cache dir> <script> <id> <pairs> <out.jsonl> <repo>`, with `<repo>` this worktree. The blocks were run as follows:

- fixture: `<cache dir>` `<fixture>/.git/hb/cache/5152718312f2…`, `<script>` `<fixture>/.harness/bin/task.mjs`, `DH-1`, 5 pairs;
- this repository: `<cache dir>` `/home/user/dev-harness/.git/hb/cache/5152718312f2…`, `<script>` `components/backlog/task.mjs`, `DH-1505`, 5 pairs;
- clone comparison: as for this repository, with `HB_PROJECT=<clone>` set and the clone as `<folder>`, 3 pairs.

The snapshot-miss block used a variant that follows the three steps in [The first read after a ledger write](#the-first-read-after-a-ledger-write).

<details>
<summary>measure.mjs</summary>

```js
// DH-1505 driver: cold and warm pairs of `status` and `show` through scripts/profile-backlog.mjs, one JSON line per read.
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const [label, folder, cacheDir, script, id, pairs, outFile, repo] = process.argv.slice(2);
const PROFILE = path.join(repo, 'scripts/profile-backlog.mjs');
const names = (re) => new Set((fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : []).filter((f) => re.test(f)));
const RES = /^result-[0-9a-f]{64}\.json$/, SNAP = /^snapshot-[0-9a-f]+\.json$/;
const tip = () => execFileSync('git', ['rev-parse', 'refs/remotes/origin/hb/backlog'], { cwd: folder, encoding: 'utf8' }).trim();
function profile(argv) {
  const r = spawnSync(process.execPath, [PROFILE, folder, '--', ...argv], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr.slice(-2000)}`);
  return { p: JSON.parse(r.stdout), output: createHash('sha256').update(r.stderr).digest('hex').slice(0, 12) };
}
function read(cmd) {
  const [r0, s0, ledger, at] = [names(RES), names(SNAP), tip(), new Date().toISOString()];
  const { p, output } = profile([process.execPath, script, cmd, id, '--no-fetch']);
  const wrote = [...names(RES)].filter((f) => !r0.has(f));
  const built = [...names(SNAP)].filter((f) => !s0.has(f));
  return { at, ledger, state: wrote.length ? 'miss' : 'hit', wrote, snapshotBuilt: built, output, ...p };
}
const out = (row) => fs.appendFileSync(outFile, `${JSON.stringify(row)}\n`);
out({ label, kind: 'uptime-before', uptime: execFileSync('uptime', { encoding: 'utf8' }).trim() });
for (const cmd of ['status', 'show']) {
  let mine = null;
  for (let pair = 1; pair <= Number(pairs); pair++) {
    out({ label, cmd, pair, kind: 'node-baseline', at: new Date().toISOString(), ...profile([process.execPath, '-e', '']).p });
    const deletedBefore = mine;
    if (mine) fs.rmSync(path.join(cacheDir, mine), { force: true });
    const cold = read(cmd);
    mine = cold.wrote[0] ?? mine;
    out({ label, cmd, pair, kind: 'cold', deletedBefore, ...cold });
    out({ label, cmd, pair, kind: 'warm', ...read(cmd) });
  }
}
out({ label, kind: 'uptime-after', uptime: execFileSync('uptime', { encoding: 'utf8' }).trim() });
```

</details>

Before the fixture block, the fixture's own `result-*.json` files were deleted, because one manual read had written one. The first run of the clone comparison was discarded: its `show` reads found a result entry that the snapshot-miss block had left, so they were hits and not cold. The rerun above came after deleting every `result-*.json` in the clone's cache folder.
