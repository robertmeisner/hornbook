# Where delivery time goes (2026-12-01)

Delivering one task takes about 1.5 hours of workflow time from groom to landed, plus the waits for approval and acceptance. The owner's target is half that, about 45 minutes. This report ranks the causes by measured minutes, proposes a fix for each and says whether the fix is worth a task. It also measures what the result cache of DH-1272 saves on `hb task list`, `show` and `status`. Filing the fix tasks is the coordinator's job (DH-1273, Excluded).

## Whose figures these are

- **Coordinator's figures.** Every run figure (wall minutes, p90, max, counts, step breakdowns, waits, costs and the examples) is the coordinator's tally of the run records on 2026-12-01. The coordinator named `hb runs report` as the command. That command reports whole UTC days and a median per workflow, so the 12-hour window and the p90 values are the coordinator's own tally of the same records. Run records are not available in a task worktree, so the builder quotes these figures and could not check them.
- **Builder's figures.** Only the timings in [Timing of the task commands](#timing-of-the-task-commands) were measured by the builder of DH-1273, on this machine on 2026-12-01.

## Ranked causes

Ranked by the median wall minutes of one run of that kind, over the last 12 hours on 2026-12-01 (coordinator's figures). The window total is an estimate (n × median) to show where the most time went in that window.

| Rank | Cause | Median min per run | Spread and count | Window total (estimate) | Source | Proposed fix | Worth a task? |
|---|---|---|---|---|---|---|---|
| 1 | Groom (`hb run hornbook-groom`) | 30 | p90 57, n=10 | about 300 min | Coordinator. A passed groom's steps (last 15 h): grill-structure median 10.3 min and grill-risk 9.6 (parallel), draft 3.5, synthesize 0.5. Extra rounds multiply it: DH-1229 took 3 rounds, about 3 h and $11; DH-1264 took 3 rounds and $7.93 and stopped on one tile's data source, which one PO answer settled. | End the groom after round 1 when every open finding is a detail a builder can settle: record it in Implementation Notes as the builder's decision instead of running another round. O62 already moved the grills to Sonnet on high thinking. | **Yes.** Each extra round costs about another groom (30 min median) and about $2.60 to $3.70 (estimate: total cost over 3 rounds), and both 3-round examples stopped on details. |
| 2 | Build (`hb run hornbook-task`) | 29 | p90 55, max 103, n=32 | about 930 min | Coordinator. The implement step is most of it: median 18.4 min (mean 21.6) of a 28.4 min build; review 2.2, fix 1.8. DH-1241's build made 121 tool calls in 90 min. | Count the whole-suite and test-file runs per implement step from the step transcripts, then cap repeated runs (the closest test file red once and green once; the stop check runs the configured checks). | **Yes.** It is the largest total in the window. Measure the reruns first, then cut them in the same task. |
| 3 | Lane check (landing) | about 10 | 7 to 14, n=6 | about 60 min | Coordinator. The build's verify gate and the lane both run the whole suite. | Run the whole suite once: reuse the verify gate's passing result in the lane when the integration branch has not moved since verify, so the checked tree is the landed tree. | **Yes.** Up to about 10 min per landing, small change. |
| 4 | Code recheck | 2 | median, n=13 | about 26 min | Coordinator. | None. | **No.** 2 minutes a run is not worth a task. |
| 5 | Task commands (`hb task list`, `status`, `show`) | list about 0.18 (11 s); status or show about 0.05 (3 s) | per call; calls per run not counted | not comparable: the calls per run were not counted | Coordinator for 11 s and 3 s; builder for the cache timings below. Steps and the coordinator call these many times a run. | DH-1272's result cache, already integrated: activate a release that holds it. **Assumption:** the cache helps a repeated read at an unchanged ledger and unchanged refs. The first read after a ledger write or a moved ref is a miss and costs the full time. | **No new task.** The fix exists. In the builder's timing a warm `list` takes under 1% of a cold one. Activation is routine coordinator work. |

## Causes without a per-run median

The coordinator's notes name these causes. They have no per-run median, so they are listed apart and not ranked.

| Cause | Measured | Source | Proposed fix | Worth a task? |
|---|---|---|---|---|
| Lane rework from conflicts in shared files (`src/ui.mjs`, `gate.mjs`, README) | review-to-land 11 to 44 min typical, with conflict outliers of 114 to 255 min | Coordinator, ledger waits | Land tasks that touch these files one after another: when a live claim already holds one of them, `hb task next` prefers a task that does not touch it. | **Yes.** The outliers are the largest single waits measured. |
| Waits between steps (approval, claim, acceptance) | claim-to-review 16 to 59 min (median about 38) | Coordinator, ledger waits | O61 already lands within 3 min, accepts one task as enough and makes clean grooms READY automatically. Measure again after O61 before adding more. | **No, not yet.** O61 targets this wait; it has not been measured since. |
| Stale task branches after each release activation | 8 activations that day; DH-1274's build was refused at 10:35 | Coordinator. `hb run hornbook-task --task DH-1274` refused because origin's branch held hornbook-0.12.301. docs/guide/runs.md says `hb run` refreshes a stale branch when the merge is clean and no run is live. `hb task refresh DH-1274` then merged cleanly in one step. | Make `hb run` refresh the branch as documented, and batch activations (one per landed batch, not one per task). | **Yes.** The documented behaviour is not met, and every activation can stop a build. |
| Strictness: advice findings block VERIFY | DH-1276: two advice findings, one of them the reviewer's own verification report, blocked VERIFY until the coordinator adjudicated them | Coordinator | Only blocker findings gate VERIFY (docs/coordinator-rules.md, "Workflows are mandatory"). Advice is recorded but needs no adjudication to reach VERIFY. | **Yes.** It costs a coordinator turn on tasks that have no defect. The minutes per case were not measured. |
| Strictness: size budgets in tests | SKILL.md 20,000 bytes, Help 450 words and implement prompt 25,000 characters were all raised on 2026-12-01 | Coordinator | Give each budget headroom, or make it a warning that the coordinator reviews, so one more feature does not fail a build. | **Yes, small.** Three raises in one day. Each fails a check and causes a rerun, which costs at least a lane check (about 10 min). |
| Strictness: the read guard refused images | owner: "we are too strict" | Coordinator | Fixed in DH-1276. | **No.** Already fixed. |

**Gates to loosen, in order of measured time:** (1) the groom's extra rounds on details a builder can settle, about 30 min and about $2.60 to $3.70 per round (estimate: total cost over 3 rounds); (2) the double whole-suite run in verify and the lane, about 10 min per landing; (3) adjudication of advice before VERIFY, one coordinator turn per task; (4) size budgets that fail a build, at least one rerun each.

## Timing of the task commands

Measured by the builder of DH-1273 on 2026-12-01, in this repository's task worktree at commit f5b5430 (main, with DH-1272 integrated). Node 24, 20 cores.

**Script timed.** The active release here, hornbook-0.12.302, was activated before DH-1272 was integrated. Its `.hornbook/bin/task.mjs` therefore has no result cache. The timed script is the integrated source `components/backlog/task.mjs`, run from the project root as `node components/backlog/task.mjs <command> --no-fetch`. `hb task` passes the same arguments to the active release's copy of this script. Once a release that holds DH-1272 is activated, `hb task` runs this code.

**Method.** There were five pairs for each command: `list`, `show DH-1268` and `status DH-1268`, all with `--no-fetch`. The cold read came first. Before it, the builder deleted the result entries (`result-<key>.json`) from `<git common dir>/hb/cache/<script hash>/`, each file by its exact name. This script's folder did not exist before the first read, so every deleted entry had been written by these reads. The ledger snapshot and the answers cache were kept, so a cold read shows only what the result cache adds. The warm read was the same read again. Every warm output was byte-identical to its cold output. Each cold read wrote one result entry.

`uptime` before: `10:48:42 up 12 days, 12:28, 1 user, load average: 21.82, 13.49, 11.74`
`uptime` after: `10:53:19 up 12 days, 12:32, 1 user, load average: 29.31, 21.86, 15.67`

| Pair | list cold s | list warm s | show cold s | show warm s | status cold s | status warm s |
|---|---|---|---|---|---|---|
| 1 | 116.92 | 27.06 | 1.76 | 0.18 | 1.83 | 0.13 |
| 2 | 22.64 | 0.17 | 2.52 | 0.19 | 2.56 | 0.22 |
| 3 | 24.09 | 0.13 | 1.84 | 0.16 | 1.80 | 0.13 |
| 4 | 29.51 | 0.24 | 2.43 | 0.18 | 2.23 | 0.18 |
| 5 | 19.44 | 0.18 | 2.87 | 0.24 | 2.69 | 0.24 |
| **Median** | **24.09** | **0.18** | **2.43** | **0.18** | **2.23** | **0.18** |
| **Warm as share of cold** | | **0.8%** | | **7.5%** | | **8.2%** |

In the median of the five pairs, a warm `list` takes 0.8% of the cold read, well under the 25% limit. A warm `show` takes 7.5% and a warm `status` 8.2% of their cold reads.

Pair 1's `list` was the first read of this script's cache folder, so it also built the ledger snapshot (117 s). Its warm read was most likely a miss, because a ref moved between the two reads (the key includes every listed ref). The builder did not confirm the cause; the other four pairs hit. A list read at this load took 19 to 29 s, not the 11 s the coordinator measured, because the machine was busier.

For comparison, the builder ran one pair through the active `hb task` (hornbook-0.12.302, no result cache) right afterwards, at load average 24 to 29: `list` 27.4 s then 21.6 s, `show DH-1268` 2.2 s then 2.2 s, `status DH-1268` 2.0 s then 2.2 s. Without the cache, a repeated read is no faster.

Side effect: opening a new script-hash folder makes the cache drop the least recently used of the four folders it already kept (`KEEP_VERSIONS`, components/backlog/lib/cache.mjs). The next read by that release rebuilds its folder.
