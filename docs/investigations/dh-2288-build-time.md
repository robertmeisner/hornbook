# DH-2288: why build run time doubled from 12-14 to 12-16

The median build (a `hornbook-task` run) took 441 s on 2026-12-14 and 905 s on 2026-12-16, while builds per day rose from 38 to 51. This report reads the recorded runs to find the step that grew, what inside it took longer, and whether a harness change caused it. It also checks the first hours of 12-17. No code, setting or run was changed.

**Answer in short.** The implement step grew. Its median went from 365 s to 799 s, which is 434 s, or 94%, of the 464 s rise in the median build. Review, verify and the final gate together changed by less than 10 s. Inside implement the model did not slow down. Time per model request, time to the first token and output speed stayed flat, and builds made the same number of requests. What grew was local work on a busier machine. The stop checks went from a median of 94 s to 254 s, running the same test files more slowly. The builder's own test commands went from about 16 s to 27 s each. On 12-15 and 12-16, one build in five also waited up to 29 minutes for a heavy-check slot, a wait that 12-14 never had. The recorded one-minute load at check time went from a median of 5 to 20. No harness change lines up with the rise. On 12-17 the median build was still 762 s, so the rise mostly holds. The records do not show what loaded the machine or held the slots, so the proposed follow-up records it.

## Setup

- **Machine.** This WSL machine: 20 cores, Node v24.24.0. The load was whatever the machine carried, recorded and never controlled (see Method).
- **Code.** hb from this task's worktree at commit `531d7228f1` (`Activate hornbook-0.12.611`), run as `node bin/hb.mjs` with `--project` set to the primary checkout, the first line of `git worktree list`.
- **Runs read.** The primary checkout's run journal (`.hornbook/runs.jsonl`), the run records and artifact folders it names, and the Claude transcripts those records name. No new run was started.
- **Cohort.** Every figure below is for the cohort in which implement, fix and review all ran Claude opus at high effort: 37, 42 and 51 builds on 12-14, 12-15 and 12-16, 130 in all (`runs.count` from `hb metrics`). The only other build in these days was one on 12-14 with Sonnet implement, Haiku fix and Opus review. It appears only in the runs report's day medians, which the Outcome quotes, and in no figure here.
- **Account.** All 37 builds on 12-14 used the `claude-subscription` profile (the work subscription). From 12-15 05:00 UTC, builds used `claude-personal` (the owner's own subscription): 34 of 40 on 12-15 and all 50 on 12-16 (run record `profile`, by start day). Both run the same model and effort.
- **Times.** All times are UTC. A day means a UTC calendar day. The per-run figures assign a run to the day it started.

## Method

Every command ran from this task's worktree on 2026-12-17. The one-minute load (`/proc/loadavg`) was read just before each hb read. Raw output and the read-only scripts are kept in the run's artifacts, not in the repository.

| Time (UTC) | 1-min load | Command |
|---|---|---|
| 08:20:21 | 12.38 | `uptime`; `git worktree list` (primary checkout) |
| 08:20:28 | 12.27 | `node bin/hb.mjs runs report --days 3 --end 2026-12-16 --project <primary checkout>` |
| 08:20:41 | 12.68 | `node bin/hb.mjs metrics --since 2026-12-14 --until 2026-12-17 --by day --project <primary checkout>`, then the same with `--json` |
| 08:25:44 | 8.94 | `node bin/hb.mjs metrics --since 2026-12-14 --until 2026-12-17 --by release --project <primary checkout> --json`, then the same without `--json` |
| 08:28:17 | 19.07 | `node bin/hb.mjs metrics --since 2026-12-17 --until 2026-12-17T08:19:42Z --by day --project <primary checkout> --json`, then `node bin/hb.mjs runs report --days 1 --end 2026-12-17 --project <primary checkout>` |

The end of the last window, 2026-12-17T08:19:42Z, is this build's launch in the run journal.

**Git reads** (this worktree's history at `531d7228f1`, plus `origin/main` for 12-17):

- `TZ=UTC git log --first-parent --since=2026-12-14T00:00:00Z --until=2026-12-17T00:00:00Z HEAD` lists the main commits of the window.
- For each commit that is not an activation, `git diff --name-only <c>^1 <c>` keeps the commits that touch `components/workflows/.shared/gate.mjs`, `components/workflows/.shared/heavy-checks.mjs`, `components/workflows/hornbook-task/`, `test/run-suite.mjs`, `hornbook.json`, `profiles/default/hornbook.json`, `src/pump*.mjs`, `src/agent-pool*.mjs` or `package.json`. For those, `git log <c>^1..<c>^2` shows the task's own commits.
- `TZ=UTC git log --first-parent --reverse <c>..HEAD` finds the first `Activate hornbook-*` after each commit, which is that change's first release.
- `git show <c>:hornbook.json` shows the `agentPool` and `pump` settings before the window, after DH-2142, after DH-2252 and at `origin/main`.
- `TZ=UTC git log origin/main --first-parent --since=2026-12-17T00:00:00Z -- <the same paths>` lists the changes in the partial period.

**Plain file reads.** These are Node scripts, kept in the run's artifacts, that read without writing. They take every `hornbook-task` run in the journal with a final verdict after 2026-12-13T12:00Z.

- `extract.mjs` reads from each run's folder: `run-record.json` (start, end, profile, step times, session ids), `agent-pool.jsonl` (when the implement agent took and gave back its place), `timing.jsonl` (each check: phase, tier, duration and heavy-check slot wait), `quick-checks.json` and `checks.json` (`loadAverage`, the one-minute load when the check ended) and `implement-attempts.jsonl`.
- `turns.mjs` reads the Claude transcript of each implement and review-r1 session that the run record names. Every opus session was found. It measures each model request from its `api-request` line to the last answer line of that request (model time) and to the first answer line (time to first token). Tool time runs from a tool call to its result.
- `split.mjs` splits each build's implement time into model time, agent tool time, stop checks and the rest.
- `tooltypes.mjs` sorts agent tool time by command (test runs, `hb`, `git`, other).
- `tierfiles.mjs` compares the per-file test times in `timing.jsonl` for files that ran on every day.
- `slotwait.mjs` sums the heavy-check slot waits.
- `concurrency.mjs` counts this project's runs in progress at once, from every workflow run's start and end.
- `beforeafter.mjs` compares the 10 builds before each candidate release with the 10 after it.

## Which step grew

This is `timing.step.ms` from `hb metrics --since 2026-12-14 --until 2026-12-17 --by day` for the Claude opus high cohort: the median, then the sample count in brackets. The build row is the median wall time of every `hornbook-task` run from `hb runs report --days 3 --end 2026-12-16`.

| Step | 2026-12-14 | 2026-12-15 | 2026-12-16 | Change 12-14 to 12-16 |
|---|---|---|---|---|
| Build (all runs, runs report) | 441.0 s (38) | 690.5 s (44) | 905.0 s (51) | +464.0 s |
| implement | 365.4 s (37) | 575.4 s (42) | 799.4 s (51) | +434.0 s |
| review-r1 | 71.6 s (37) | 73.0 s (40) | 61.4 s (50) | −10.1 s |
| fix-r1 | 95.0 s (2) | 75.2 s (2) | 238.7 s (1) | too few samples |
| verify | 0.179 s (37) | 0.358 s (42) | 0.460 s (51) | +0.3 s |
| final-gate | 0.419 s (37) | 0.931 s (42) | 1.224 s (51) | +0.8 s |

**The implement step accounts for most of the rise: its median grew by 434 s, which is 94% of the 464 s rise in the median build.** Review did not grow. Fix ran in only 5 of 130 builds. Verify and the final gate run no model and almost no work, yet they took 2.6 and 2.9 times as long. That points at the machine, not at the steps.

## Causes

The split of implement per build uses the transcript and timing reads (Method). It covers 37, 40 and 50 builds, by start day. The rest is implement time outside the agent session and the stop checks, which is mainly the wait for a heavy-check slot. Medians do not add up, so the means show how the rise divides.

| Implement, per build | 12-14 median / mean | 12-15 median / mean | 12-16 median / mean | Mean change |
|---|---|---|---|---|
| implement | 365 / 575 s | 575 / 1239 s | 794 / 1004 s | +429 s |
| model time | 146 / 217 s | 167 / 202 s | 146 / 173 s | −44 s |
| agent tool time | 73 / 172 s | 241 / 623 s | 156 / 292 s | +120 s |
| stop checks | 94 / 156 s | 174 / 221 s | 254 / 331 s | +175 s |
| rest (slot wait and other) | 15 / 30 s | 35 / 193 s | 35 / 208 s | +178 s |

**Check time: supported.** The stop checks inside implement grew from a median of 94 s to 174 s and 254 s, 41% of the mean rise. `timing.suite.ms` from `hb metrics` agrees. The quick tier took 21.4 s (45 runs), 45.3 s (46) and 61.2 s (59). The afterFix tier took 73.2 s (43), 111.3 s (44) and 160.8 s (54). The checks did not do more work. The 123 quick-tier files that ran on all three days took 127, 204 and 286 s in total (the sum of each file's median). The quick tier grew by only 5 files, from 123 to 128 per run. The changed tier ran fewer files per run (median 68, 53.5 and 57), yet each file took longer: a median of 2.7, 3.4 and 5.1 s. Check time grew because the same tests ran on a busier machine.

**Review rounds: not supported.** The median number of rounds was 1 on every day (`quality.review_rounds`, 37, 40 and 50 builds). A fix ran in 2, 2 and 1 builds, and a second review in 2, 2 and 1. Review-r1 got faster.

**Provider latency: not supported.** These are the medians per implement session from the transcripts.

| | 12-14 | 12-15 | 12-16 |
|---|---|---|---|
| time per model request | 4.40 s | 4.70 s (claude-personal) and 4.52 s (claude-subscription) | 4.35 s |
| time to first token | 1.82 s | 1.76 s and 1.77 s | 1.82 s |
| output speed | 109 tokens/s | 110 and 107 tokens/s | 112 tokens/s |

Model time per build held at a median of 146, 167 and 146 s. Review-r1, which runs no checks, stayed between 61 and 73 s. The account change on 12-15 does not explain the rise. The first claude-personal builds, between 05:00 and 11:00, took 251 to 635 s in implement, like the subscription builds before them. The rise came in the afternoon, at loads of 18 to 27.

**More work per build: not supported.** This was added after the groom. Builds made a median of 31, 34 and 32 model requests and as many tool calls, and wrote 16.4k, 18.1k and 16.0k output tokens.

**Machine load: supported.** Every measure of local work grew together, and none of the model measures did.

- **Load.** The one-minute load recorded when a check ended had a median of 5.2, 15.9 and 20.2 (upper quartile 8.7, 23.2 and 28.1; 74, 80 and 100 checks).
- **Steps with no model.** Verify took 179, 358 and 460 ms. The final gate took 419, 931 and 1224 ms. Review-cycle took 106, 203 and 284 ms.
- **The builder's own test commands.** The agent ran about 10 test commands per build on every day (9.6, 10.6 and 10.0). The mean time of one command went from 15.7 s to 31.2 s and 26.8 s. These commands run outside the heavy-check slots.
- **Heavy-check slot waits.** These waits are recorded in `timing.jsonl` and not counted in the check's own time. On 12-14 no stop check waited more than 60 s. On 12-15 ten builds waited 82 minutes in all, and on 12-16 ten builds waited 118 minutes, with single waits of up to 1763 s. Almost all were the afterFix check. This is most of the "rest" row. The median of `timing.wait.ms` (1, 2 and 3 ms) hides these waits, because four builds in five did not wait.

What loaded the machine is not in the records this task reads. This project's own load did rise:

- this project's runs started per day: 76, 81 and 104;
- grooms per day: 33, 35 and 50;
- landed builds (`flow.throughput`): 33, 40 and 49;
- this project's runs in progress at once, averaged over each day: 0.48, 0.94 and 1.02.

That is a rise of 34 to 113%, while the load nearly quadrupled. On 12-17, builds overlapped a median of only 0.07 other runs of this project, yet the check load stayed at 17.9. Most of the load therefore comes from outside this project's workflow runs: the pump's lane checks (whole-suite runs, whose median from lane start to verification grew from 640 s to 1172 s), coordinator checks, or other projects on this machine. The run records do not say which, or who held the two heavy-check slots during the waits. The verdict on the source is unknown.

## Harness changes

The window has 225 commits on main from 12-14 to 12-16 UTC. 97 are activations, and each of those touches `hornbook.json` only for the release number. Of the other 128, 43 touch the build's steps, its checks, the pump or the agent pool. Medians by release from `hb metrics --by release` have only 1 to 3 builds each (for implement, for example, 245.9 s on 0.12.503 with 2 builds and 6734.9 s on 0.12.552 with 2), too few to read on their own. So each candidate below compares the implement median of the 10 opus builds on releases before its first release with the 10 on its first release and after. The same groups give the stop-check median and the load median.

| Task | Merged to main (UTC), commit | First release | 10 builds before: implement / checks / load | 10 builds after: implement / checks / load | Verdict |
|---|---|---|---|---|---|
| DH-2142: agents capped per role (`agentPool` total 5: build 2, small-fix 1, review 1, refine 1) | 12-14 10:31 `1dddef3310`, 10:58 `2013090c9f` | 0.12.507, 0.12.508 | 527 s / 75 s / 2.9 (only 5 builds) | 303 s / 92 s / 5.0 | Not a cause: implement fell. |
| DH-2144: the pump's Economy mode starts work by pool places | 12-14 12:06 `204db46653` | 0.12.511 | 617 s / 87 s / 3.4 | 308 s / 92 s / 5.1 | Not a cause. |
| DH-2170: the stop check tries the change merged with the newer main | 12-14 23:35 `75c349e02d` | 0.12.535 | 349 s / 94 s / 6.5 | 335 s / 102 s / 11.5 | Not a cause. No trial check appears in the recorded check phases (only stop-quick, stop-verify and post-fix), and DH-2176 took the trial out 73 minutes later. |
| DH-2175: four more tests in the quick tier, and wider selection for the changed tier | 12-15 00:32 `91f6a4ed0f` | 0.12.537 | 320 s / 91 s / 6.9 | 440 s / 105 s / 11.4 | A small direct effect: 5 more quick files (+4%). The changed tier then ran fewer files per build. Not the cause. |
| DH-2176: builds stop running the merge trial before review | 12-15 00:48 `2d9dd59911` | 0.12.537 | same groups as DH-2175 | same groups as DH-2175 | Not a cause: it removes work. |
| DH-2208: the heavy-check slot marker is written whole | 12-15 17:09 `588049f6d8` | 0.12.556 | 1492 s / 282 s / 23.5 | 1156 s / 210 s / 16.0 | Not a cause. Slot waits began on 0.12.542 (12-15 07:12) and continued on both sides. |
| DH-2209: a wait in the agent pool no longer fails a step | 12-15 17:42 `079c42563c` | 0.12.557 | 927 s / 228 s / 21.4 | 1414 s / 210 s / 15.5 | Not a cause. The rise after it is heavy-check slot waits (716 to 1763 s in 5 of the 10 builds), which are not agent-pool waits, and they began before it. |
| DH-2252: two grooms at once (`agentPool.roles.refine` 1 to 2) | 12-16 15:03 `a570c2f503` | 0.12.590 | 713 s / 242 s / 15.4 | 858 s / 253 s / 23.0 | Not the start of the rise, which came on 12-15. It may add load after 12-16 15:00, but the records cannot separate it. |

The other 34 of those 43 commits change no step, check or pool setting. They change how the pump picks, holds and reports work, how its monitor runs, gate messages, groom rounds, adjudication evidence, the RTK pin and Codex-only settings: DH-2146, DH-2147, DH-2148, DH-2151, DH-2155, DH-2157, DH-2159, DH-2160, DH-2166, DH-2172, DH-2183, DH-2189, DH-2194, DH-2195, DH-2197, DH-2199, DH-2204, DH-2205, DH-2215, DH-2216, DH-2217, DH-2231, DH-2232, DH-2233, DH-2237, DH-2240, DH-2241, DH-2246, DH-2254, DH-2255, DH-2258, DH-2263 and DH-2265 (two commits; Codex only, 12-16 22:28 and 22:55). DH-1990 gives a lone heavy check three fifths of the cores. It landed on 12-12, before the fast day, so it is ruled out too.

## Next period (partial)

This is partial: runs from 2026-12-17 00:00 UTC up to this build's start at 08:19:42 UTC, from `hb metrics --since 2026-12-17 --until 2026-12-17T08:19:42Z --by day` and `hb runs report --days 1 --end 2026-12-17`. All 18 builds were in the Claude opus high cohort. No other cohort ran a build.

| Step | 2026-12-17 (partial) |
|---|---|
| Build (runs report) | 761.5 s (18) |
| implement | 669.3 s (18) |
| review-r1 | 57.7 s (18) |
| fix-r1 | 48.6 s (1) |
| verify | 0.393 s (18) |
| final-gate | 1.303 s (18) |

The quick tier took 47.7 s (23) and the afterFix tier 149.8 s (20). The check load had a median of 17.9, and heavy-check slot waits fell to 2.3 minutes in all.

**The rise mostly holds: the partial median build of 762 s is close to 12-16's 905 s and far above 12-14's 441 s, because the checks still run at a load near 18. Only the slot waits eased. The profile did not change (all 18 builds used claude-personal), and `hornbook.json` on `origin/main` changed no agent-pool, pump or check setting in this time.** The three changes that touched the build in this time (DH-2274, DH-2283 and DH-2285) change prompt text and provenance fields only. The pump's command-line flags, such as Economy mode, are not in the run journal or run records, so this report cannot name a change to them.

## Proposed follow-up

The cause lies partly in hb: builds queue for its two heavy-check slots, and its own suites (stop checks, the builder's test commands, lane checks and groom baselines) load the same machine. But the records cannot say which source to cap. The proposed task makes the source visible first.

**Title:** Show what keeps the machine busy while builds wait and run their checks

**Opening:** Builds took twice as long on 12-16 as on 12-14 because their test checks ran on a busier machine, and about one build in five also waited up to half an hour for a free heavy-check slot. Today a run records how long a check waited and the load when it ended, but not who held the slots or what else was running, so nobody can tell whether lane checks, other builds, grooms or another project caused it. This task records, with each check and each slot wait, the slot holders (by kind of work and project) and the other test suites running on the machine, and shows them per day in `hb metrics`. Choosing which source to cap is left to a later task, once these figures show it.
