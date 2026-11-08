# Optimisation review (in progress)

This document is incomplete and is not a basis for changing the harness. The evidence below is a starting point, not an inventory of all recorded runs. The 2026-11-04 comparison was chat research that was never checked in and is unavailable.

## Initial observations

`node bin/hb.mjs runs report` in this task checkout reported that `.harness/runs.jsonl` is missing and returned no rows for 2026-11-02 through 2026-11-08 UTC. That is not evidence that there were no runs: the shared workspace has 644 `run-record.json` files (`find /home/user/.archon/workspaces/robertmeisner/hornbook/artifacts/runs -name run-record.json | wc -l`, 2026-11-08). This count is a point-in-time file count, not a count of completed or eligible runs; the workspace was active during the count.

The checked-in [cost report](costs.md) describes its own accounting and per-task coverage. For example, its DH-51 row reports 37 runs, 7h 43m, 96.86M total input, 91.37M cached, 5.49M non-cached and 245k output. USD is unreported, not zero. These rounded numbers are not an independent aggregation and must not be interpreted as the cost of an individual step. DH-4's task is READY, so its proposed evaluation is not yet an available implementation.

The optimisation log (`node bin/hb.mjs task optimise list`) records O4's historical estimate of 3–6 full suite runs per task, each 12–50 minutes, and 3,805 of 6,766 recorded run-minutes in implement over approximately 55 harness-task runs. It reports O8's 14 task runs, three first-time passes and eight review-cycle limits. These are coordinator observations, not independently checked counts of unchanged revisions, unique findings, dispositions or defects. In particular, repeat execution alone does not prove waste: a changed tree requires a fresh check. O7 reports 102 seconds on Linux versus 11–40 minutes on Windows for the same 1009 tests, but platform, load and configuration confound a causal comparison.

## Work remaining

Inventory and aggregate the source records through a fixed cutoff, reconcile costs by workflow, step and task, and establish dependency landing cohorts. Trace repeated work and review findings to later outcomes, including dispositions and defects. Examine published outside sources and rank proposals with explicit savings, risks and evaluation designs. Verify references, calculations and sensitive content before treating this report as complete.

## Recorded run snapshot

A first reproducible cohort is the 644 readable `run-record.json` files present in the project workspace, with `startedAt` before 2026-11-08 15:00 UTC. All 644 have start and completion timestamps. The artifact directories, database and ledger are live and may receive records later; this is not a frozen archive and the cohort must be re-created against a snapshot to reproduce exactly. It excludes runs whose artifacts lack a run record, including running runs, and does not establish whether older runs live in another workspace. Ledger currently has 5,575 receipt paths (`git ls-tree -r --name-only hb/backlog receipts/ | wc -l`); this is an unfiltered live count, not a count through the cutoff. Raw records were not changed.

For each run sum `tokens.total` once, not the node rows as well. Duration is completion minus start; summing durations measures run-minutes, not elapsed calendar time because runs overlap. The numerator for each token or USD field includes only non-null values, and the denominator counts non-null runs. Costs are provider-reported partial amounts, not total spend.

| Workflow | Runs | Run-minutes | Input / cached / non-cached / output | Token coverage | USD reported (coverage) |
|---|---:|---:|---|---:|---:|
| adjudicate | 239 | 250 | 42,368,177 / 36,674,176 / 5,694,001 / 576,394 | 235/239 | $13.66 (6/239) |
| groom | 193 | 899 | 363,648,443 / 329,401,216 / 34,247,227 / 3,987,828 | 193/193 | $179.61 (9/193) |
| selftest | 16 | 24 | unknown | 0/16 | unknown (0/16) |
| task | 196 | 2,660 | 689,056,362 / 645,596,160 / 43,460,202 / 3,133,580 | 195/196 | $95.60 (6/196) |

These totals describe records available on this Linux host, not the entire project history. `docs/costs.md` supplies the per-task table, with its own coverage and rounding; its DH-51 figure is an example above. The following node-level sums count reported nodes only, excluding nodes with `includedIn` set, and use thousands of tokens rounded to nearest thousand. Node times cannot be derived from these token rows, and USD is incomplete. This is a different denominator from runs because a run may have several rounds.

| Workflow and node | Reported nodes | Input / cached / non-cached / output (thousands) | Reported USD (nodes) |
|---|---:|---|---:|
| adjudicate propose | 235 | 42,368 / 36,674 / 5,694 / 576 | 13.66 (6) |
| groom draft | 387 | 114,100 / 102,025 / 12,075 / 1,045 | 38.83 (9) |
| groom risk grill | 390 | 131,282 / 121,157 / 10,125 / 1,468 | 78.46 (21) |
| groom structure grill | 390 | 99,500 / 90,978 / 8,522 / 1,188 | 56.42 (21) |
| groom synthesize | 389 | 18,766 / 15,241 / 3,525 / 287 | 5.90 (20) |
| task plan | 195 | 56,509 / 49,521 / 6,988 / 530 | 16.17 (6) |
| task design review | 195 | 44,488 / 40,221 / 4,267 / 485 | 22.31 (6) |
| task implement | 193 | 322,162 / 310,817 / 11,345 / 1,099 | 30.89 (4) |
| task review | 263 | 109,701 / 98,360 / 11,341 / 668 | 26.23 (6) |
| task fix | 179 | 156,197 / 146,677 / 9,520 / 350 | unknown (0) |

These counts group `-r1`, `-r2`, etc. under one step. 390 risk and 390 structure observations do not prove that the reviewers duplicated findings; they establish parallel review work, not redundant work. Likewise 263 review nodes over 196 task runs are not 67 unnecessary reviews: missing nodes and changed code matter. Repeated file reads are not identifiable from token totals. Further inspection of logs and receipts is required to establish repeated checks, review overlap, regrooms, adjudications and outcomes.

## Outside sources for further evaluation

[GitHub Actions dependency caching](https://docs.github.com/en/actions/concepts/workflows-and-actions/dependency-caching) explains caching reusable files and distinguishes caches from artifacts. It does not demonstrate that a test result can safely be reused after inputs change. The local O4 observation motivates inspecting exact revision and environment keys first. [GitHub Copilot review guidance](https://docs.github.com/en/copilot/tutorials/use-copilot-code-review-across-the-pull-request-lifecycle) recommends re-review after substantial changes; the local review-node counts above do not show whether those conditions apply. [OpenAI's 2026 review-rules guidance](https://developers.openai.com/blog/custom-code-review-rules-for-codex) suggests testing a triggering example, a safe counterexample and an unrelated change; it supports a trial design, not a claim that rules reduce local review costs.

## Dependency and review examples

DH-77's controlled Windows comparison in [the cost report](costs.md#backlog-command-times) used ledger tip `2e90bf259be0`, 77 tasks, and medians of three reads (five warm). `list --json` fell from 9,611 ms and 99 Git processes to 4,073 ms and 70 processes cold with `--no-fetch`, or 132 ms and zero processes warm within the fetch window. These are not identical fetch conditions, and one command benchmark is not a workflow-level causal estimate. The same source reports two full suites before (843,886 and 967,913 ms, 149 tests) and after (534,863 and 545,787 ms, 162 tests); changed test counts and the tiny sample limit inference. No token or dollar savings are established by these timings.

Git history identifies releases for DH-69 (`8bf32e2`, 0.12.4, 2026-11-04), DH-77 (`c63ab20c`, 0.12.5, 2026-11-04), DH-70 (`9cd015ba`, 0.12.7, 2026-11-05), DH-66 (`f47e2e00`, 0.12.13, 2026-11-05), DH-71 (`d01bb9cf`, 0.12.14, 2026-11-05), and DH-57 (`81a8be0b`, 0.12.18, 2026-11-05). DH-68 was accepted on 2026-11-05 (`5e60e772`); its precise activation and comparable cohorts remain to be established. These dates are not proof of causal effects: model, platform, test count and concurrency changed too. The older Windows artifacts cited by DH-69's task (`a068dd89`, `bc9c4319`) and DH-71 (`43f9af4d`, `3d1a6bf0`) were not found in the shared Linux artifacts inspected here; their absence here is not proof of deletion.

A traceable review example is DH-70: its ledger history records two distinct groom runs, `737be2ad` and `6d951e42`, followed by three draft rounds in the latter; its receipts record two grill nodes per round. This establishes one regroom and two additional draft rounds in that sequence, not that either was redundant. The code review receipt for `059960ff-be54-4221-b747-3606ec536c09` records an approval and zero findings in round 1 at `f40ae100`; the verify receipt records 181/181 integration tests passing on the same head, followed by acceptance. This is one reviewed task and cannot show a defect escape rate. Other finding severities, dispositions, overlap, design changes and reopened tasks have not yet been counted.

## Receipt inventory and review value

At ledger commit `abc015d2fe6fad1a49dc7b3e58b2ade1f322e3bb`, select JSON receipts with `at` before 2026-11-08 15:00 UTC. There are 5,575 receipts for 279 tasks: 1,425 drafts, 794 grills, 1,321 rechecks, 453 adjudications, 210 code reviews, 286 run receipts, 101 verifies, 168 owner decisions and 817 other receipts. A receipt is the unit, not a unique issue or task; rechecks include both task and code review. Missing earlier receipts and unrecorded findings remain unknown.

Finding occurrences (not deduplicated) are: grills 377 blocker, 1,455 should, 342 nit; rechecks 299 blocker, 416 should, 112 nit, 37 note and 1 could; code reviews 25 blocker, 227 should and 56 nit. Adjudication entries record 278 blocker accepted and 74 rejected, 1,205 should accepted, 419 rejected and one deferred; 32 accepted entries lack severity. Entries refer to a receipt and finding ID, so the same issue repeated by another reviewer or round is not necessarily a separate defect. These are occurrence counts, not unique defects, and cannot be directly divided to estimate acceptance rates. Classifications changed over time and not every finding requires or has a disposition.

In DH-70 groom `6d951e42`, structure r1 S1 identified the missing fallback budget and risk r1 R1 identified the consequence of treating slow checks as material findings. The `20261105T003103184Z` adjudication accepted both and cited changes to the task; subsequent r2 and r3 rechecks are in the ledger. The final code review `059960ff` approved without findings, and integration verify passed 181 tests. These are two related but distinct risks; counting both as identical overlap would hide the second issue. The record demonstrates a change in task wording and a later passing outcome, not that either finding caused the outcome or that no later defect existed. The earlier Windows run artifacts are unavailable on this host, so the precise edits and all subsequent outcomes are not independently traced here.

The optimisations log O2 reports three of four 2026-11-07 repair runs (DH-29, DH-32, DH-152) retained a should finding through rounds 1–3; DH-147 settled in round 2. It attributes the unresolved cases to a design decision, later supplied by the coordinator. This is 3/4 runs with repeated open findings in that selected sample, not three redundant adjudications and not a defect escape rate. Post-integration defects and reopenings require linked defect and acceptance histories; the receipt totals alone cannot establish them.

Node timing can be recovered separately from the shared workspace `logs/<run-id>.jsonl`: sum `execution.timing.durationMs` on `node_complete` events by workflow and node, counting each completed attempt once. All 644 snapshot runs had a log. In minutes, recorded agent nodes are adjudicate propose 175.7 (235 completions); groom draft 339.6 (399), risk grill 341.5 (390), structure grill 270.6 (390), synthesize 108.4 (389); task plan 161.7 (195), design review 112.1 (195), implement 971.8 (137), review 217.0 (266), fix 230.5 (182). Node sums overlap in parallel and do not add to elapsed workflow time. The implement completion count is below the 193 token-reporting records; failed, missing or differently named completions are not zero time. The fields are not a complete accounting of every retry.

To reproduce the receipt counts without writing the ledger, use `git archive abc015d2fe6fad1a49dc7b3e58b2ade1f322e3bb receipts` and stream its JSON members through a tar reader, filter on `at`, then count `type`, each `findings[].severity`, and each `dispositions[]` pair. For node timing, select the run-record files by `startedAt` as above and read each matching log; the separate record and event denominators are essential. These commands read the raw records and do not modify them.
