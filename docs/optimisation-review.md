# Optimisation review (in progress)

This document is incomplete and is not a basis for changing the harness. The evidence below is a starting point, not an inventory of all recorded runs. The 2026-11-04 comparison was chat research that was never checked in and is unavailable.

## Initial observations

`node bin/hb.mjs runs report` in this task checkout reported that `.harness/runs.jsonl` is missing and returned no rows for 2026-11-02 through 2026-11-08 UTC. That is not evidence that there were no runs: the shared workspace has 644 `run-record.json` files (`find /home/user/.archon/workspaces/robertmeisner/hornbook/artifacts/runs -name run-record.json | wc -l`, 2026-11-08). This count is a point-in-time file count, not a count of completed or eligible runs; the workspace was active during the count.

The checked-in [cost report](costs.md) describes its own accounting and per-task coverage. For example, its DH-51 row reports 37 runs, 7h 43m, 96.86M total input, 91.37M cached, 5.49M non-cached and 245k output. USD is unreported, not zero. These rounded numbers are not an independent aggregation and must not be interpreted as the cost of an individual step. DH-4's task is READY, so its proposed evaluation is not yet an available implementation.

The optimisation log (`node bin/hb.mjs task optimise list`) records O4's historical estimate of 3–6 full suite runs per task, each 12–50 minutes, and 3,805 of 6,766 recorded run-minutes in implement over approximately 55 harness-task runs. It reports O8's 14 task runs, three first-time passes and eight review-cycle limits. These are coordinator observations, not independently checked counts of unchanged revisions, unique findings, dispositions or defects. In particular, repeat execution alone does not prove waste: a changed tree requires a fresh check. O7 reports 102 seconds on Linux versus 11–40 minutes on Windows for the same 1009 tests, but platform, load and configuration confound a causal comparison.

## Work remaining

Inventory and aggregate the source records through a fixed cutoff, reconcile costs by workflow, step and task, and establish dependency landing cohorts. Trace repeated work and review findings to later outcomes, including dispositions and defects. Examine published outside sources and rank proposals with explicit savings, risks and evaluation designs. Verify references, calculations and sensitive content before treating this report as complete.
