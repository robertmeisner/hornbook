# Optimisation review

This review ranks experiments for a coordinator decision; it does not authorize a harness change. The 2026-11-04 comparison was chat research that was never checked in and is unavailable.

## Where to read this record

The evidence in this review comes from the optimisation log, the improvement and intake tasks and the suggestions and retrospective each run left. `hb ui` shows those three sources in one read-only Improvements view at `/p/<project>/improvements`: the active log entries with their weight and every evidence line, the open improvement and intake tasks, and the latest 50 journal rows' runs that left suggestions or a retrospective. It changes no record and shows every recorded text as escaped data; a source it cannot read is named there. Archived entries and queued, unrecorded suggestions are not shown.

## Initial observations

`node bin/hb.mjs runs report` in this task checkout reported that `.harness/runs.jsonl` is missing and returned no rows for 2026-11-02 through 2026-11-08 UTC. That is not evidence that there were no runs: the shared workspace has 644 `run-record.json` files (`find ~/.archon/workspaces/robertmeisner/hornbook/artifacts/runs -name run-record.json | wc -l`, 2026-11-08). This count is a point-in-time file count, not a count of completed or eligible runs; the workspace was active during the count.

The cost report `docs/costs.md`, omitted from the public copy, describes its own accounting and per-task coverage. For example, its DH-51 row reports 37 runs, 7h 43m, 96.86M total input, 91.37M cached, 5.49M non-cached and 245k output. USD is unreported, not zero. These rounded numbers are not an independent aggregation and must not be interpreted as the cost of an individual step. DH-4's task is READY, so its proposed evaluation is not yet an available implementation.

The optimisation log (`node bin/hb.mjs task optimise list`) records O4's historical estimate of 3–6 full suite runs per task, each 12–50 minutes, and 3,805 of 6,766 recorded run-minutes in implement over approximately 55 harness-task runs. It reports O8's 14 task runs, three first-time passes and eight review-cycle limits. These are coordinator observations, not independently checked counts of unchanged revisions, unique findings, dispositions or defects. In particular, repeat execution alone does not prove waste: a changed tree requires a fresh check. O7 reports 102 seconds on Linux versus 11–40 minutes on Windows for the same 1009 tests, but platform, load and configuration confound a causal comparison.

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

DH-77's controlled Windows comparison in `docs/costs.md` (omitted from the public copy) used ledger tip `2e90bf259be0`, 77 tasks, and medians of three reads (five warm). `list --json` fell from 9,611 ms and 99 Git processes to 4,073 ms and 70 processes cold with `--no-fetch`, or 132 ms and zero processes warm within the fetch window. These are not identical fetch conditions, and one command benchmark is not a workflow-level causal estimate. The same source reports two full suites before (843,886 and 967,913 ms, 149 tests) and after (534,863 and 545,787 ms, 162 tests); changed test counts and the tiny sample limit inference. No token or dollar savings are established by these timings.

Git history identifies releases for DH-69 (`8bf32e2`, 0.12.4, 2026-11-04), DH-77 (`c63ab20c`, 0.12.5, 2026-11-04), DH-70 (`9cd015ba`, 0.12.7, 2026-11-05), DH-66 (`f47e2e00`, 0.12.13, 2026-11-05), DH-71 (`d01bb9cf`, 0.12.14, 2026-11-05), and DH-57 (`81a8be0b`, 0.12.18, 2026-11-05). DH-68 was accepted on 2026-11-05 (`5e60e772`); its precise activation and comparable cohorts remain to be established. These dates are not proof of causal effects: model, platform, test count and concurrency changed too. The older Windows artifacts cited by DH-69's task (`a068dd89`, `bc9c4319`) and DH-71 (`43f9af4d`, `3d1a6bf0`) were not found in the shared Linux artifacts inspected here; their absence here is not proof of deletion.

A traceable review example is DH-70: its ledger history records two distinct groom runs, `737be2ad` and `6d951e42`, followed by three draft rounds in the latter; its receipts record two grill nodes per round. This establishes one regroom and two additional draft rounds in that sequence, not that either was redundant. The code review receipt for `059960ff-be54-4221-b747-3606ec536c09` records an approval and zero findings in round 1 at `f40ae100`; the verify receipt records 181/181 integration tests passing on the same head, followed by acceptance. This is one reviewed task and cannot show a defect escape rate. Other finding severities, dispositions, overlap, design changes and reopened tasks have not yet been counted.

## Receipt inventory and review value

At ledger commit `abc015d2fe6fad1a49dc7b3e58b2ade1f322e3bb`, select JSON receipts with `at` before 2026-11-08 15:00 UTC. There are 5,575 receipts for 279 tasks: 1,425 drafts, 794 grills, 1,321 rechecks, 453 adjudications, 210 code reviews, 286 run receipts, 101 verifies, 168 owner decisions and 817 other receipts. A receipt is the unit, not a unique issue or task; rechecks include both task and code review. Missing earlier receipts and unrecorded findings remain unknown.

Finding occurrences (not deduplicated) are: grills 377 blocker, 1,455 should, 342 nit; rechecks 299 blocker, 416 should, 112 nit, 37 note and 1 could; code reviews 25 blocker, 227 should and 56 nit. Adjudication entries record 278 blocker accepted and 74 rejected, 1,205 should accepted, 419 rejected and one deferred; 32 accepted entries lack severity. Entries refer to a receipt and finding ID, so the same issue repeated by another reviewer or round is not necessarily a separate defect. These are occurrence counts, not unique defects, and cannot be directly divided to estimate acceptance rates. Classifications changed over time and not every finding requires or has a disposition.

In DH-70 groom `6d951e42`, structure r1 S1 identified the missing fallback budget and risk r1 R1 identified the consequence of treating slow checks as material findings. The `20261105T003103184Z` adjudication accepted both and cited changes to the task; subsequent r2 and r3 rechecks are in the ledger. The final code review `059960ff` approved without findings, and integration verify passed 181 tests. These are two related but distinct risks; counting both as identical overlap would hide the second issue. The record demonstrates a change in task wording and a later passing outcome, not that either finding caused the outcome or that no later defect existed. The earlier Windows run artifacts are unavailable on this host, so the precise edits and all subsequent outcomes are not independently traced here.

The optimisations log O2 reports three of four 2026-11-07 repair runs (DH-29, DH-32, DH-152) retained a should finding through rounds 1–3; DH-147 settled in round 2. It attributes the unresolved cases to a design decision, later supplied by the coordinator. This is 3/4 runs with repeated open findings in that selected sample, not three redundant adjudications and not a defect escape rate. Post-integration defects and reopenings require linked defect and acceptance histories; the receipt totals alone cannot establish them.

Node timing can be recovered separately from the shared workspace `logs/<run-id>.jsonl`: sum `execution.timing.durationMs` on `node_complete` events by workflow and node, counting each completed attempt once. All 644 snapshot runs had a log. In minutes, recorded agent nodes are adjudicate propose 175.7 (235 completions); groom draft 339.6 (399), risk grill 341.5 (390), structure grill 270.6 (390), synthesize 108.4 (389); task plan 161.7 (195), design review 112.1 (195), implement 971.8 (137), review 217.0 (266), fix 230.5 (182). Node sums overlap in parallel and do not add to elapsed workflow time. The implement completion count is below the 193 token-reporting records; failed, missing or differently named completions are not zero time. The fields are not a complete accounting of every retry.

To reproduce the receipt counts without writing the ledger, use `git archive abc015d2fe6fad1a49dc7b3e58b2ade1f322e3bb receipts` and stream its JSON members through a tar reader, filter on `at`, then count `type`, each `findings[].severity`, and each `dispositions[]` pair. For node timing, select the run-record files by `startedAt` as above and read each matching log; the separate record and event denominators are essential. These commands read the raw records and do not modify them.

## Repetition and comparison limits

In a later read of the same cutoff the live artifact set contained 645 records, one more than the earlier 644-record snapshot. Grouping by the first `DH-<number>` in provenance task text found 194 groom records for 133 tasks (40 tasks with multiple grooms, 61 runs beyond the first), 239 adjudications for 115 tasks (47 with multiple, 124 beyond the first), and 196 builds for 34 tasks (29 with multiple, 162 beyond the first). These are counts of repeated workflow types, not redundant runs: task versions, subjects, findings and code can change. This backfill demonstrates why the earlier aggregates cannot be exactly reproduced from a live directory without retaining a fixed manifest or snapshot. The two observations must not be combined as if they were one frozen cohort.

In the earlier cohort, 194 available `checks.json` files held 194 entries: 57 marked reused, none missing a tree or key, and no same-run `(tree, key, check name)` group with multiple entries. These files contain the last recorded check state and can overwrite earlier checks; zero matching entries is therefore **not** a count of zero repeated executions. Check logs and Archon events would need pairing by attempt and tree to establish repeats and their causes. The 57 marked reused are positive evidence of reuse, not 57 independently timed savings. Repeated reads and reviewer overlap cannot be reliably counted from these summaries. Neither this sample nor the O2 example establishes how many adjudications were redundant.

The local records begin 2026-11-07 (41) and 2026-11-08 (603) in the original 644-file snapshot, all after the 2026-11-04/05 dependency activations identified above. Thus no same-source before cohort exists here for DH-57, DH-66, DH-68, DH-69, DH-70, DH-71 or DH-77. The DH-77 benchmark is a separate recorded comparison, not a before/after workflow cohort. The historical costs file spans different records, providers and hardware, and does not supply a controlled dependency comparison. The task and step cost and time gaps cannot be filled by assuming the missing older records cost zero.

## Ranked candidates for a coordinator decision

These are hypotheses, not approved changes. DH-4 is READY and its eval is not implemented. Any paid trial requires the owner's prior approval; no trial was run here. All estimates below are upper bounds or unknown, not measured net savings.

1. **Measure and reuse exact check results.** O4 reports 3–6 suite executions per task, and DH-69 already implements reuse on unchanged trees. First instrument check attempts and reuse reasons, then identify same-tree, same-command, same-environment repetitions. If a truly redundant execution can be avoided, the upper bound is one observed suite duration per avoided execution: O7's approximately 102 s Linux example, or O4's historical 12–50 min Windows range; token saving is unknown because test wall time need not consume model tokens. Existing coverage includes DH-69's check-reuse tests and the final gate. Risk: stale results if dependencies, environment, uncommitted files or test selection change. Run deterministic invalidation tests with changed tree, command, environment and failed result; shadow-run both paths on a fixed set of tasks and require zero mismatched outcomes before any use. Instrumentation and shadow checks cost engineering time and extra test compute; a paid model trial is not justified by this estimate alone.
2. **Resolve persistent design choices before another repair.** O2's selected sample has 3/4 repair runs with an open should finding through three rounds. If earlier adjudication avoids one repair, the time saving is at most that actual avoided round; the 182 recorded fix completions total 230.5 minutes, a descriptive mean of 1.27 minutes per completion, not a forecast. The 179 token-reporting fix nodes total 156.197M input tokens, about 873k per node on average, 819k cached and 53k non-cached; selection and model changes make net savings unknown. Existing independent reviews and adjudication remain coverage; cost includes coordinator time and any trial calls. Risk: prematurely dismissing a real defect. Blindly replay a labelled sample of resolved and unresolved findings, measure accepted defects missed, false escalations, time, tokens and later reopens; require no missed blocker and human agreement on material dispositions before proceeding. Obtain approval for any additional paid replay.
3. **Narrow review guidance on demonstrated noise.** The two groom reviewers consumed 230.8M total input tokens over 780 reported nodes in the original snapshot, but that does not measure overlap or waste. Estimated time, token and dollar savings are unknown until findings are matched by underlying issue and tested. Existing coverage is two independent grills, code review and integration checks; removing a reviewer could lose unique findings. Use the published review-rules source's trigger, safe counterexample and unrelated case, plus a blinded sample of actual paired reviewer findings. Record unique actionable defects, severity, accepted dispositions and costs; require no loss of blocker detection and inspect false positives. This is an evaluation proposal, not a recommendation to drop either reviewer; extra model runs require owner approval.

## Checks and outstanding evidence

On a third read the same cutoff returned 646 records (239 adjudicate, 194 groom, 197 task, 16 selftest; 494 passed and 152 blocked), confirming that the live set is still being backfilled. The first cohort's counts remain labelled as a point-in-time observation; a timestamp filter alone cannot reproduce its exact membership. `git diff --check df6a5af658209b9c0adab9347caf939ba8a75dda HEAD` returned no whitespace errors; `test -f docs/costs.md` passed. A targeted scan of this document for common private-key headers, AWS access-key and secret-token patterns returned no matches. This limited pattern scan is not a guarantee that all sensitive material has been found. The only relative local file link is `costs.md`, which exists; the link's `backlog-command-times` heading is present. Public links above were opened through web search and describe the claims attributed to them.

The record inventory, outcome linkage and reproducibility are not complete: an immutable manifest for the original cohort was not captured, earlier Windows artifacts may exist elsewhere, and the per-task cost table has a different source and cutoff. The exact-key receipt-to-finding and post-acceptance audit below cannot identify semantic overlap or prove causality for later defects. These gaps limit the strength of the ranked candidates; no finding should be treated as proof of an actual saving.

## Fixed manifest and per-task accounting

This later snapshot supersedes the moving-cohort counts above for reproducible comparisons. It contains 647 readable run records started before 2026-11-08 15:00 UTC. The manifest lists run ID and SHA-256 of the raw `run-record.json`; obtain each from `artifacts/runs/<ID>/run-record.json` in the workspace. A changed or missing digest invalidates exact reproduction and must be reported, not silently substituted. Run records and logs are retained in place; the manifest does not copy their potentially sensitive contents. An archival source not on this host remains outside coverage.

Each cell below is total/number of records reporting that field; duration is summed run-minutes/reporting runs. USD sums are only reported provider amounts. Task is the first DH identifier in provenance task text; unassigned includes selftests and missing task. These sums include groom, task and adjudication runs and do not infer charges for unreported values. `docs/costs.md` remains an independent, differently scoped per-task source.

| Task | Runs | Minutes/n | Input/n | Cached/n | Non-cached/n | Output/n | USD/n |
|---|---:|---:|---:|---:|---:|---:|---:|
| DH-3 | 1 | 3.6/1 | 1,035,372/1 | 888,960/1 | 146,412/1 | 7,110/1 | unknown/0 |
| DH-4 | 4 | 11.8/4 | 2,932,897/4 | 2,434,944/4 | 497,953/4 | 23,574/4 | unknown/0 |
| DH-5 | 2 | 4.8/2 | 1,223,706/2 | 1,010,688/2 | 213,018/2 | 9,215/2 | unknown/0 |
| DH-10 | 24 | 90.8/24 | 19,574,324/24 | 16,813,056/24 | 2,761,268/24 | 130,656/24 | unknown/0 |
| DH-11 | 5 | 13.6/5 | 4,262,370/4 | 3,781,376/4 | 480,994/4 | 59,206/4 | 2.23/1 |
| DH-12 | 1 | 4.0/1 | 660,422/1 | 579,712/1 | 80,710/1 | 4,369/1 | unknown/0 |
| DH-13 | 2 | 4.0/2 | 1,079,224/2 | 910,720/2 | 168,504/2 | 7,125/2 | unknown/0 |
| DH-15 | 4 | 11.1/4 | 2,153,451/4 | 1,807,232/4 | 346,219/4 | 17,791/4 | unknown/0 |
| DH-25 | 12 | 74.0/12 | 24,964,307/12 | 23,562,752/12 | 1,401,555/12 | 90,603/12 | unknown/0 |
| DH-28 | 5 | 51.0/5 | 21,481,352/5 | 20,623,872/5 | 857,480/5 | 222,689/5 | 16.47/1 |
| DH-30 | 16 | 196.1/16 | 53,229,149/16 | 50,045,568/16 | 3,183,581/16 | 610,999/16 | 30.38/1 |
| DH-31 | 7 | 68.6/7 | 29,453,509/7 | 28,203,264/7 | 1,250,245/7 | 283,673/7 | 15.94/1 |
| DH-34 | 25 | 97.6/25 | 15,839,635/24 | 13,640,960/24 | 2,198,675/24 | 135,031/24 | 2.52/1 |
| DH-36 | 2 | 4.3/2 | 1,259,805/2 | 1,036,416/2 | 223,389/2 | 10,333/2 | unknown/0 |
| DH-38 | 2 | 5.8/2 | 1,301,509/2 | 1,052,928/2 | 248,581/2 | 11,631/2 | unknown/0 |
| DH-42 | 11 | 51.8/11 | 10,988,906/11 | 9,591,680/11 | 1,397,226/11 | 86,068/11 | unknown/0 |
| DH-48 | 4 | 12.3/4 | 3,330,250/4 | 2,779,392/4 | 550,858/4 | 28,521/4 | unknown/0 |
| DH-49 | 4 | 13.1/4 | 3,367,529/4 | 2,748,672/4 | 618,857/4 | 30,405/4 | unknown/0 |
| DH-51 | 31 | 427.1/31 | 137,702,590/31 | 131,347,328/31 | 6,355,262/31 | 674,474/31 | 35.06/1 |
| DH-52 | 7 | 57.4/7 | 14,565,431/7 | 13,423,488/7 | 1,141,943/7 | 53,566/7 | unknown/0 |
| DH-53 | 4 | 12.3/4 | 3,626,247/4 | 3,100,032/4 | 526,215/4 | 26,607/4 | unknown/0 |
| DH-54 | 2 | 5.5/2 | 1,654,629/2 | 1,388,800/2 | 265,829/2 | 12,794/2 | unknown/0 |
| DH-55 | 13 | 124.1/13 | 35,415,398/13 | 32,429,056/13 | 2,986,342/13 | 112,327/13 | unknown/0 |
| DH-59 | 3 | 7.7/3 | 2,134,271/3 | 1,874,560/3 | 259,711/3 | 30,309/3 | 1.20/1 |
| DH-60 | 1 | 4.8/1 | 1,756,396/1 | 1,466,880/1 | 289,516/1 | 11,817/1 | unknown/0 |
| DH-61 | 1 | 4.4/1 | 1,515,853/1 | 1,239,040/1 | 276,813/1 | 10,679/1 | unknown/0 |
| DH-65 | 2 | 5.7/2 | 1,895,263/2 | 1,663,616/2 | 231,647/2 | 12,531/2 | unknown/0 |
| DH-67 | 4 | 37.0/4 | 9,370,970/4 | 8,563,200/4 | 807,770/4 | 26,073/4 | unknown/0 |
| DH-73 | 3 | 5.4/3 | 1,429,213/3 | 1,208,576/3 | 220,637/3 | 11,035/3 | unknown/0 |
| DH-109 | 1 | 20.8/1 | 13,575,148/1 | 13,162,496/1 | 412,652/1 | 178,051/1 | 13.10/1 |
| DH-110 | 14 | 160.9/14 | 42,480,407/14 | 39,982,720/14 | 2,497,687/14 | 229,837/14 | 12.40/1 |
| DH-111 | 7 | 117.0/7 | 33,595,967/7 | 31,656,576/7 | 1,939,391/7 | 260,829/7 | 14.07/1 |
| DH-113 | 2 | 68.2/2 | 23,238,976/2 | 22,477,056/2 | 761,920/2 | 334,543/2 | 23.01/1 |
| DH-123 | 2 | 5.7/2 | 1,992,998/2 | 1,699,968/2 | 293,030/2 | 13,264/2 | unknown/0 |
| DH-125 | 2 | 4.8/2 | 1,384,147/2 | 1,170,048/2 | 214,099/2 | 10,585/2 | unknown/0 |
| DH-127 | 2 | 4.3/2 | 1,029,515/2 | 843,136/2 | 186,379/2 | 9,849/2 | unknown/0 |
| DH-128 | 2 | 3.6/2 | 1,215,295/2 | 1,036,288/2 | 179,007/2 | 8,244/2 | unknown/0 |
| DH-129 | 2 | 3.3/2 | 1,055,203/2 | 851,712/2 | 203,491/2 | 7,477/2 | unknown/0 |
| DH-132 | 3 | 10.2/3 | 3,239,970/3 | 2,667,392/3 | 572,578/3 | 20,785/3 | unknown/0 |
| DH-135 | 2 | 8.2/2 | 1,884,734/2 | 1,572,480/2 | 312,254/2 | 14,640/2 | unknown/0 |
| DH-137 | 2 | 3.5/2 | 917,822/2 | 772,864/2 | 144,958/2 | 6,839/2 | unknown/0 |
| DH-140 | 2 | 4.6/2 | 1,215,230/2 | 994,560/2 | 220,670/2 | 9,641/2 | unknown/0 |
| DH-142 | 2 | 25.4/2 | 20,192,559/2 | 19,593,088/2 | 599,471/2 | 313,612/2 | 20.35/1 |
| DH-144 | 1 | 2.0/1 | 521,993/1 | 449,664/1 | 72,329/1 | 3,803/1 | unknown/0 |
| DH-146 | 3 | 7.5/3 | 1,427,985/3 | 1,171,456/3 | 256,529/3 | 10,966/3 | unknown/0 |
| DH-148 | 2 | 6.4/2 | 1,064,032/2 | 868,480/2 | 195,552/2 | 11,188/2 | unknown/0 |
| DH-150 | 2 | 4.7/2 | 913,425/2 | 739,328/2 | 174,097/2 | 8,436/2 | unknown/0 |
| DH-153 | 2 | 34.0/2 | 3,584,545/2 | 3,322,240/2 | 262,305/2 | 14,069/2 | unknown/0 |
| DH-161 | 2 | 21.0/2 | 21,083,926/2 | 20,497,792/2 | 586,134/2 | 245,698/2 | 18.93/1 |
| DH-162 | 13 | 130.2/13 | 22,387,699/13 | 20,419,840/13 | 1,967,859/13 | 76,922/13 | unknown/0 |
| DH-164 | 2 | 19.1/2 | 13,810,762/2 | 13,298,304/2 | 512,458/2 | 232,250/2 | 14.70/1 |
| DH-165 | 4 | 28.8/4 | 21,295,033/4 | 20,573,696/4 | 721,337/4 | 296,437/4 | 19.30/1 |
| DH-166 | 1 | 15.7/1 | 1,726,738/1 | 1,560,064/1 | 166,674/1 | 6,932/1 | unknown/0 |
| DH-171 | 2 | 6.5/2 | 1,806,319/2 | 1,514,496/2 | 291,823/2 | 13,239/2 | unknown/0 |
| DH-173 | 4 | 9.7/4 | 3,009,773/4 | 2,502,528/4 | 507,245/4 | 21,345/4 | unknown/0 |
| DH-174 | 4 | 10.5/4 | 3,699,650/4 | 3,363,328/4 | 336,322/4 | 61,064/4 | 2.70/1 |
| DH-176 | 2 | 6.4/2 | 1,186,723/2 | 1,026,176/2 | 160,547/2 | 8,791/2 | unknown/0 |
| DH-181 | 16 | 141.7/16 | 29,555,188/16 | 26,878,976/16 | 2,676,212/16 | 114,253/16 | unknown/0 |
| DH-184 | 2 | 4.7/2 | 980,927/2 | 799,104/2 | 181,823/2 | 8,739/2 | unknown/0 |
| DH-186 | 2 | 4.9/2 | 1,110,129/2 | 927,616/2 | 182,513/2 | 8,406/2 | unknown/0 |
| DH-188 | 2 | 4.4/2 | 886,673/2 | 754,944/2 | 131,729/2 | 7,655/2 | unknown/0 |
| DH-189 | 4 | 9.8/4 | 2,262,813/4 | 1,938,176/4 | 324,637/4 | 16,401/4 | unknown/0 |
| DH-190 | 3 | 15.2/3 | 4,219,737/3 | 3,886,080/3 | 333,657/3 | 18,210/3 | unknown/0 |
| DH-191 | 5 | 35.9/5 | 8,550,805/4 | 7,964,032/4 | 586,773/4 | 58,679/4 | 1.63/1 |
| DH-192 | 10 | 24.7/10 | 9,464,300/9 | 8,520,064/9 | 944,236/9 | 88,535/9 | 3.39/1 |
| DH-193 | 1 | 2.1/1 | 534,206/1 | 466,944/1 | 67,262/1 | 3,827/1 | unknown/0 |
| DH-194 | 17 | 166.7/17 | 47,961,126/17 | 44,933,504/17 | 3,027,622/17 | 153,191/17 | unknown/0 |
| DH-195 | 2 | 19.5/2 | 19,513,505/2 | 18,972,288/2 | 541,217/2 | 216,720/2 | 17.36/1 |
| DH-196 | 2 | 9.3/2 | 3,549,461/1 | 3,350,656/1 | 198,805/1 | 73,768/1 | 4.51/1 |
| DH-198 | 1 | 1.9/1 | 450,616/1 | 394,624/1 | 55,992/1 | 4,274/1 | unknown/0 |
| DH-199 | 1 | 3.0/1 | 489,153/1 | 425,472/1 | 63,681/1 | 4,244/1 | unknown/0 |
| DH-200 | 1 | 2.8/1 | 502,636/1 | 433,024/1 | 69,612/1 | 4,141/1 | unknown/0 |
| DH-201 | 4 | 34.0/4 | 20,277,845/4 | 19,411,456/4 | 866,389/4 | 314,557/4 | 19.63/1 |
| DH-202 | 2 | 4.9/2 | 1,110,289/2 | 939,776/2 | 170,513/2 | 8,223/2 | unknown/0 |
| DH-203 | 1 | 2.2/1 | 604,228/1 | 533,888/1 | 70,340/1 | 4,383/1 | unknown/0 |
| DH-204 | 3 | 8.3/3 | 1,942,927/3 | 1,682,176/3 | 260,751/3 | 15,426/3 | unknown/0 |
| DH-205 | 2 | 5.5/2 | 1,428,490/2 | 1,229,696/2 | 198,794/2 | 10,468/2 | unknown/0 |
| DH-206 | 13 | 157.9/13 | 33,367,850/13 | 31,526,400/13 | 1,841,450/13 | 100,549/13 | unknown/0 |
| DH-207 | 4 | 25.3/4 | 5,028,787/4 | 4,609,664/4 | 419,123/4 | 23,064/4 | unknown/0 |
| DH-208 | 23 | 153.7/23 | 26,128,620/23 | 23,162,496/23 | 2,966,124/23 | 131,196/23 | unknown/0 |
| DH-209 | 1 | 2.8/1 | 489,212/1 | 398,592/1 | 90,620/1 | 4,375/1 | unknown/0 |
| DH-210 | 1 | 2.1/1 | 414,071/1 | 359,296/1 | 54,775/1 | 3,897/1 | unknown/0 |
| DH-211 | 4 | 10.8/4 | 2,241,844/4 | 1,887,744/4 | 354,100/4 | 14,757/4 | unknown/0 |
| DH-212 | 2 | 3.3/2 | 902,220/2 | 770,432/2 | 131,788/2 | 6,421/2 | unknown/0 |
| DH-213 | 9 | 50.6/9 | 16,318,358/9 | 14,932,352/9 | 1,386,006/9 | 63,246/9 | unknown/0 |
| DH-214 | 23 | 194.2/23 | 53,290,577/23 | 49,933,440/23 | 3,357,137/23 | 193,710/23 | unknown/0 |
| DH-215 | 2 | 7.1/2 | 1,520,736/2 | 1,285,376/2 | 235,360/2 | 15,559/2 | unknown/0 |
| DH-216 | 4 | 14.1/4 | 3,233,641/4 | 2,713,728/4 | 519,913/4 | 30,662/4 | unknown/0 |
| DH-217 | 2 | 3.1/2 | 962,387/2 | 782,592/2 | 179,795/2 | 6,089/2 | unknown/0 |
| DH-218 | 11 | 75.0/11 | 12,982,518/11 | 11,696,896/11 | 1,285,622/11 | 54,573/11 | unknown/0 |
| DH-219 | 2 | 4.7/2 | 1,225,987/2 | 1,035,392/2 | 190,595/2 | 11,349/2 | unknown/0 |
| DH-220 | 4 | 9.6/4 | 2,396,729/4 | 2,040,448/4 | 356,281/4 | 19,145/4 | unknown/0 |
| DH-221 | 3 | 8.0/3 | 2,209,628/3 | 1,866,368/3 | 343,260/3 | 16,130/3 | unknown/0 |
| DH-222 | 4 | 8.0/4 | 2,280,104/4 | 1,906,304/4 | 373,800/4 | 19,116/4 | unknown/0 |
| DH-223 | 9 | 37.0/9 | 13,754,331/9 | 12,522,368/9 | 1,231,963/9 | 58,332/9 | unknown/0 |
| DH-224 | 12 | 71.5/12 | 26,572,170/12 | 25,201,024/12 | 1,371,146/12 | 81,738/12 | unknown/0 |
| DH-225 | 1 | 1.7/1 | 496,721/1 | 421,120/1 | 75,601/1 | 4,069/1 | unknown/0 |
| DH-226 | 2 | 4.0/2 | 1,198,715/2 | 1,017,600/2 | 181,115/2 | 8,752/2 | unknown/0 |
| DH-227 | 2 | 3.0/2 | 897,336/2 | 757,376/2 | 139,960/2 | 6,222/2 | unknown/0 |
| DH-228 | 6 | 11.4/6 | 3,630,838/6 | 3,070,208/6 | 560,630/6 | 26,674/6 | unknown/0 |
| DH-229 | 2 | 4.1/2 | 1,509,116/2 | 1,266,176/2 | 242,940/2 | 10,472/2 | unknown/0 |
| DH-230 | 2 | 3.5/2 | 1,114,950/2 | 941,184/2 | 173,766/2 | 9,316/2 | unknown/0 |
| DH-231 | 3 | 5.4/3 | 1,758,046/3 | 1,440,896/3 | 317,150/3 | 13,926/3 | unknown/0 |
| DH-232 | 2 | 3.5/2 | 1,151,619/2 | 984,576/2 | 167,043/2 | 8,195/2 | unknown/0 |
| DH-233 | 2 | 4.5/2 | 1,715,207/2 | 1,428,224/2 | 286,983/2 | 11,360/2 | unknown/0 |
| DH-234 | 2 | 4.3/2 | 1,484,368/2 | 1,236,352/2 | 248,016/2 | 11,352/2 | unknown/0 |
| DH-235 | 1 | 2.1/1 | 701,316/1 | 623,616/1 | 77,700/1 | 5,646/1 | unknown/0 |
| DH-236 | 7 | 37.6/7 | 9,576,450/7 | 8,648,064/7 | 928,386/7 | 44,884/7 | unknown/0 |
| DH-237 | 2 | 3.6/2 | 1,198,374/2 | 1,022,848/2 | 175,526/2 | 8,686/2 | unknown/0 |
| DH-238 | 2 | 4.2/2 | 1,134,836/2 | 980,352/2 | 154,484/2 | 9,384/2 | unknown/0 |
| DH-239 | 2 | 5.0/2 | 875,870/2 | 755,072/2 | 120,798/2 | 8,257/2 | unknown/0 |
| DH-240 | 2 | 4.3/2 | 981,447/2 | 805,248/2 | 176,199/2 | 8,177/2 | unknown/0 |
| DH-241 | 3 | 5.5/3 | 1,267,450/3 | 1,053,696/3 | 213,754/3 | 8,151/3 | unknown/0 |
| DH-242 | 2 | 5.4/2 | 1,100,784/2 | 927,360/2 | 173,424/2 | 8,084/2 | unknown/0 |
| DH-243 | 1 | 2.2/1 | 503,391/1 | 420,992/1 | 82,399/1 | 3,680/1 | unknown/0 |
| DH-244 | 1 | 2.3/1 | 455,381/1 | 383,232/1 | 72,149/1 | 3,225/1 | unknown/0 |
| DH-245 | 6 | 29.7/6 | 9,319,756/6 | 8,515,968/6 | 803,788/6 | 37,325/6 | unknown/0 |
| DH-246 | 3 | 5.8/3 | 1,608,914/3 | 1,383,552/3 | 225,362/3 | 10,578/3 | unknown/0 |
| DH-247 | 1 | 4.1/1 | 618,998/1 | 551,552/1 | 67,446/1 | 4,386/1 | unknown/0 |
| DH-248 | 2 | 4.9/2 | 1,278,289/2 | 1,082,240/2 | 196,049/2 | 12,822/2 | unknown/0 |
| DH-249 | 5 | 32.3/5 | 4,899,584/5 | 4,411,392/5 | 488,192/5 | 33,736/5 | unknown/0 |
| DH-250 | 2 | 4.2/2 | 1,263,461/2 | 1,108,224/2 | 155,237/2 | 10,830/2 | unknown/0 |
| DH-251 | 4 | 9.7/4 | 1,840,178/4 | 1,568,384/4 | 271,794/4 | 12,725/4 | unknown/0 |
| DH-252 | 1 | 2.1/1 | 425,203/1 | 358,016/1 | 67,187/1 | 3,016/1 | unknown/0 |
| DH-253 | 2 | 5.4/2 | 771,181/2 | 649,856/2 | 121,325/2 | 6,255/2 | unknown/0 |
| DH-254 | 2 | 6.5/2 | 1,320,295/2 | 1,100,544/2 | 219,751/2 | 9,361/2 | unknown/0 |
| DH-255 | 3 | 8.0/3 | 2,258,968/3 | 1,948,928/3 | 310,040/3 | 13,824/3 | unknown/0 |
| DH-256 | 2 | 3.9/2 | 831,753/2 | 697,344/2 | 134,409/2 | 6,596/2 | unknown/0 |
| DH-257 | 1 | 1.9/1 | 534,738/1 | 458,368/1 | 76,370/1 | 3,349/1 | unknown/0 |
| DH-258 | 10 | 19.4/10 | 5,514,237/10 | 4,692,352/10 | 821,885/10 | 31,779/10 | unknown/0 |
| DH-259 | 3 | 5.9/3 | 1,269,618/3 | 1,044,992/3 | 224,626/3 | 9,225/3 | unknown/0 |
| DH-260 | 2 | 4.4/2 | 1,020,023/2 | 872,448/2 | 147,575/2 | 8,270/2 | unknown/0 |
| DH-261 | 1 | 2.9/1 | 552,995/1 | 477,056/1 | 75,939/1 | 4,037/1 | unknown/0 |
| DH-262 | 4 | 8.3/4 | 2,022,598/4 | 1,718,400/4 | 304,198/4 | 13,150/4 | unknown/0 |
| DH-263 | 1 | 1.8/1 | 524,271/1 | 462,976/1 | 61,295/1 | 3,359/1 | unknown/0 |
| DH-264 | 2 | 4.0/2 | 1,231,596/2 | 1,070,848/2 | 160,748/2 | 9,190/2 | unknown/0 |
| DH-265 | 2 | 3.3/2 | 1,077,788/2 | 925,568/2 | 152,220/2 | 8,028/2 | unknown/0 |
| DH-266 | 2 | 3.1/2 | 1,052,872/2 | 902,400/2 | 150,472/2 | 6,992/2 | unknown/0 |
| DH-267 | 2 | 4.9/2 | 1,374,170/2 | 1,142,912/2 | 231,258/2 | 11,342/2 | unknown/0 |
| DH-268 | 1 | 1.3/1 | 389,082/1 | 327,040/1 | 62,042/1 | 2,765/1 | unknown/0 |
| DH-269 | 4 | 9.4/4 | 2,065,644/4 | 1,724,672/4 | 340,972/4 | 14,516/4 | unknown/0 |
| DH-270 | 2 | 3.4/2 | 832,474/2 | 682,624/2 | 149,850/2 | 5,599/2 | unknown/0 |
| DH-271 | 2 | 3.0/2 | 711,157/2 | 592,000/2 | 119,157/2 | 5,107/2 | unknown/0 |
| DH-272 | 2 | 3.4/2 | 899,982/2 | 723,328/2 | 176,654/2 | 6,016/2 | unknown/0 |
| DH-273 | 2 | 4.0/2 | 938,006/2 | 779,648/2 | 158,358/2 | 7,362/2 | unknown/0 |
| DH-274 | 2 | 3.6/2 | 930,731/2 | 754,816/2 | 175,915/2 | 5,538/2 | unknown/0 |
| DH-275 | 1 | 2.1/1 | 419,689/1 | 358,144/1 | 61,545/1 | 3,084/1 | unknown/0 |
| unassigned | 16 | 24.1/16 | unknown/0 | unknown/0 | unknown/0 | unknown/0 | unknown/0 |

Manifest (one `run-id sha256` per line):

```text
00f96c32-097d-4edb-aef5-1d4a851d8649 eec3af9275ec8d932105579e85aa24e723c2b8e76e9893c185e242806206e69c
015ed42c-0d28-41a4-9783-0e4d5061cec0 8c7219a9d24a1b655f75263700267a467aad9b995a490b33a2bc3a9680448459
0161e153-86e2-4a85-9471-1c8fd912d1d9 9cdac512cb22eba6d3648e7edf0ae689471a586331f228ec69b3ba9d59724978
02d15d7e-da16-4b7c-9997-f371c7bec2b5 14dfb0b31dc84dc22466db56727129a54d1d84933d7a25699ada8eadc2c89990
02e35943-ecde-41cf-aac3-50b4bbf4e40c 06d86f002ab4508794e4f37f03edeeee3d5e6daa9739582c646139b13dfa0897
04d081d8-1956-432d-9558-05b24f11e492 ebbbdab8604f80bcba160024be7442896cadf9dc646fe1424abf552bf40c4707
0505fb45-a2b8-4774-a31b-0f8a520fb29c 112780336af590eb059fde5805ada252a722429b414970e1f5a54cb6ea4a4f29
061fc455-0046-4ca8-b506-3ef68b0b7d0b 22a634534888a1c306efa6573d25b499d906e4777efbac4cab4feaec795d8b60
0686029c-2f1b-4e77-9183-acc82449585d d0a650266ee494bd69b63f8e59ea7ea4fb4509e14d806d47e2fa4c51f8864926
069a9c76-2e3d-49b2-a99b-87a05a6d7769 d3c005a1742243dcd81eac99ea488cf5bcd568b6fea210efea723e5a31989f71
071e8a02-a396-4493-bc95-d088d2930a93 0941368008fe7514632066cca22c573f517a465d40fd997052c1c65816875149
07339b94-7094-4b96-9664-49c6eac59897 4a5751c8c2ab05f07f4c78247705e395e14bf19b0c721225fd0067d6c368a2d4
0736f74c-88d2-4ae6-acc5-ed067cb54a97 0a7b9e51e4c9a58a6ef257b1c0fcc959bc2742836a690e45daeb4b2177460dd5
073f9f0e-2fe2-47c1-9bb8-93f00bf5d181 57573df803c7aa740318e1dabe3214bb2fbd4e3b52b36c2f6e7f9a9893936821
074bde8e-b0e5-495d-a79b-c0a9bdb47f58 42ed2f0fff7862333cbdf012b7136fd1a7eef4ef22c96d31ab0df9d721b28b36
078786c3-e10e-4404-8152-bacb680d3470 c2d4b10c71957bcfacdd1c4242bee51b51cf2630d816c59fdd511c14ded0fcbc
081898c2-c05f-4bfa-9474-e4866984bba5 66f4f27378db4ea5a4fffb76909fbe63c6fc6969d5727f04ce9644512700729d
09556025-0712-4493-bcb6-ce119aabbb6c d9b13ae487ba48b3be64261abcd5e535be2c568f8983b6d4523b8596567b541a
0a1db509-da82-48d3-8f0c-f811fd53ab45 f7aacc94100359a331f7b854f52e32ca1d433f36dd758af0cf889df4426ad023
0a595edd-6278-4102-8f3d-a1b79e5e7dab 9cdb8c9c8d3cd4ed0ec7da936fac0be476367640dac3b96430d326a63739db79
0a6c6c03-fe3a-4a55-a22c-7710e1b4d1b9 589b75ef774757e20bd218f1b4c0e07f72ae9abbd429fe2b18def73d9842ac63
0a9d6a07-7c25-42f8-a3fc-7de061a96a7f eaa0d65b34696b1a02b6ff8e0f2bff607cc15e131b22db9d18cdfed225801bb4
0a9f71fe-50a6-4080-b259-abb0865c8cf7 bfc8ec9068ef8957f625a8ee7faea36e3a46b4eafb8f702e0d40f50053fa4bc1
0ad140f9-dffe-45fb-84d5-981bc1b4a80f b2f736ee0b55549a3655257d7a4556706927eaab8020af134764f9a2e5d96fdf
0b46dd98-9882-441f-951f-14f3d02f4765 978f05846f497086f56a912747001481d09d06e89fb30cf42463a9f0323f8af2
0c7ac001-fdda-4b6d-ae01-baae756e8c10 4dace393b7251283b71d9f6f25d00b4d907b3c5a65459fbca34f68d5aefeec40
0c84ee12-ff54-45a3-b657-3706b1c8bacc 647c61211e876f9e56aa7ec02ebf9750be0763cec9bca36ae615ccd8b4c8f88e
0ca093cb-ebad-49b8-9109-39689c748d7e aaeeb9b50b5332589874c6b903ae5d9983d7fea67bfdc4ac2c91360146f4b0ad
0caa182f-62db-43f9-910d-8dc05f50b8f7 f0c231c0f023b5bdfec90a711996d00a05b544c410b408cbd287147b07e83349
0d14c5c0-1390-4627-88ea-31ddb63d2829 c6d614e7e9f68e36735a79370a1b0478712adf068631a9c59a85dd69e28e9118
0d4ea9ed-91e9-4af5-99ab-a8bbd955cead 1827d25db2e52a02ca9f21976d3403a18a540c961d79455b36dcfc928e9a922a
0d6ba315-373c-4aa5-aefa-93c055676e34 35e955c265b09a84ca41aacd98529484d90b07260dd9e97271e520a33809070d
0d902f1d-d2d8-4426-9b40-d45a7f06b629 cba2b51456df4ac4bf7847d852aec5ac6fca2ad2144725fc0b39ea618260fe46
0e53e3da-a97a-4f60-b8b4-105ecd804863 3bf6a0c95ec6d5d73eeaece61ddfc2f078e08950fdfd2cf4d09d36f87eb79b64
0ea361cc-1aa9-4cc8-9430-6b8664444e91 2265cb1731431995fc5a4589817ac3492b035c0d38d2eebb3aacd68fb24726ca
0ed2122c-c7bb-43af-8cd4-8d252e1d192f 50da0af9459a8746490b7fd1264b5c91c8d73d34083759ea33703e41f9755da5
0f8867c2-8713-4613-ac7c-c299b5f33401 84445bf84b662a0978256be14877cb44611e2c56341aea481552ad9167424317
107d0d9b-e9cb-4c55-ab04-4480d4809d7b 9fda7f4e9d5b148123f4db354b57d397920e843779a55d8bc31eefb6c2bb8c93
10ffd343-d6ce-44e5-8ede-c48ac6718c81 7518d485329aa2e0b9831dc0af939b5337ad142bbe34b239bea0d684a20e952d
11ee3f41-dc60-42b7-8baf-838fd063811a 3fa59e9eb03b37ac74da13719d9cb3f23ff93093d3f837056b815ae0b6f2f022
122f802f-e369-4b22-ab1c-e9d74fba0ac5 0d647a31b1c24f541517fa375f785f33e8c2dc08dc34820c61a78542880c0969
1359b277-16ce-4f80-b599-27a3abff2c71 01588b55dbda5f246b5ad25052e0820c18ac14550efbd351a6c759ed7816c60b
13c46bc4-d184-4a7b-9e30-8b3671bc455d b308ea374ee4e6e78c50cc360efd7fa714cb604b7955afd260049f0f0813d655
1466d937-e43a-41ac-8b73-50a73f471fdd d7d8dbfef5e273216b13819d143cca1143fcb06084c00e9264dd6bf7dd0761de
146d441a-b7ce-459c-ad6f-2b789bff88e3 9ed53ea396563dcb912e6de48e0c4d14c8d45001af2b7be3555e5581943de492
149910fc-5905-46d1-8ef1-b4c23d68da81 008fd8173a7d77a418dc53b4b4d0973e6ee6de0f65d9279c01ca87120f21ee89
14e212bf-581b-4cac-a224-d74cef224b28 d6dfeada7ae995ac131cc886c214c2a8cb524b9ddc0dc68ec688295bf1f676da
15d63e81-d2b5-4d47-9370-43d089da9723 54a0c0cd27a06fe4f609c1d0fbf068772deac246f38384bd4e178087c5bf864d
162663ea-4f01-45ab-83c9-18758910398e 6e3197478600bfcabc45716ad76e24a2c3d8b6bde96e8da02f30912aca01082a
162f67ef-4bd4-46cf-a950-d036dadd6325 9b6ab9a3a6175ce49858097853aa2981f7c705a4ce1d84fdf767bff4eb76fc4a
1663c3ff-31df-496f-8afa-3b03f09423d8 0448aa1984061cc5ac0e682fff93db9246ab90320417074628927f0b28a8f7a4
166438b3-59b5-4dd0-ac4b-fb2e56ab018c cd59be485d713ef75712d2629045c70dc814fe2d896a190201c8fc97b3538aa8
168d1bab-42e0-4ba6-8b27-613b5245bb65 11fe679d61a07498cf4287b9009fa1121703fd62123245104d36d3e4df730179
169a607b-6c8c-4a92-bed6-19943c411930 44cde5484b8cfc60ece4665119facc12fcf080ac6b6869faf0c1c7adf8e7756f
176429a0-491d-48a4-be93-30e22c7b7144 4d9618a76bee06cf1bf957ecfc3c1f2280c619c4deaaa47acbab81185578953f
17b19297-0ff6-4321-a98c-c07a4de4dfa6 e6337a68894ba41b9aa13c2e03b686d2162ecef0f1bcf4506cf4c307f745014f
17dd07a7-66c1-4635-b1e5-b56cbfc3ff8a 11417ed6416d5fd433e5223a320dd520e82db6d2a7afb16a256d8ac4656c6ecf
17e74202-cd03-4613-99da-1b99e08c0384 d83c3f435e6b451b5e6a1287ad70373f06c5e1a74cf5165b5af31804296f337e
185084bf-aea7-400d-adb0-86bacb3a0b55 616b872f91b1e536fbdfff9e1f6e818cbf8e906a7566e778ef2509ef51c9b1de
1866efd6-b257-4cdd-860b-11df40104631 27613abf1acf152fb3a7852bb21f38d0e47fe1e4ab42e31356df816fa8245f95
18b3f12f-ba3d-4cad-8e5d-fbb97a1938d2 90a3d4279133b271e8817a899ff222640e4900297fdfd7675d4307295784efa3
18e287e3-b84b-43a7-af42-9b50e5d0a2b8 6aea27508b085be35344b1fc069eec30e74ff236e2f8ecd2319aaab023beec2c
197b386c-88d1-46fa-8048-e96d3d15cfe7 84b9e6726d192868e416f159592d724236a5d27a434dc793a1964865e8b8724b
197e6bef-cddf-46f3-a22e-7796d3173425 d2d043824b5a2d0085c1b592c64a816622190c6f95b309bcacf8b4fb7b2589fb
19dfb2b4-c591-4c67-aa07-915156ef548a b8a1c1e5908d2d90f290c0499a3ed42473127473162ece0802b77137fc8346dc
1b4259f3-3dc1-48e3-9d8d-8fe7e2b136ed c9913a1f300fd4fec95f37ce6b30395cf14f0589de48b3b8464d4a1a97c40117
1bf92031-ced3-48b7-9576-62f47f0f3255 6bb0ccb0d30558801fd16c4d4c7c7151720108e8e568f4293f9e7ab6a9d3df72
1cc04eb9-ddec-4cb1-b8fa-bb6e35689335 13d2abaadf16e38d2bac7db6c4db06f182f5e7958f66531a0983aecf7504e68b
1d4eda91-8d15-429a-a34a-7cce89369aef 8360e04cc93c454f485f37c8019e22f581ef7fd6d0f0aba90a88aa43dd3595e7
1d56c15d-7218-4782-8852-c35d022e0286 8c07c3fc4ad1c7bf1b2519e505a998ef326fb0731c94e787a03ed6e196613d73
1d87e748-101e-45ee-910e-ab43aae2c075 b8b4a59f6e1a55cd8de5e5051e4f1b088ac953f9a7b68c1914666729e01f5850
1db39372-2c94-49a5-9619-cac20e50d7c8 28177a5bc709141ddd5e0febe090d1683fd46370fe492a7978501f3fdc549c4d
1e840bdd-3c3d-4b1e-a8a1-247dbcffc9d2 764e300eeed34ddc628571d94667557d4c8964fcafd482b04d52f0488f708403
1e93d6b4-2b91-4c85-9d8e-06252831c8cf 7be59a65da4839d43eabfa25a074f2e17d01fb9a60d151ef462984aee5cf6bee
1ec745fa-cd28-41e6-95a1-a4719cd2ebc3 deced91765db1204a83b55581b31dcb2c2a33ed188678fd1794094562ac5b0c3
1efa6693-a88a-4e7b-ab5c-aa0bb0c5a049 a9fcb467af4130b9a4bc7e589fd4c4c14ad15c85118dfe29975ac966cb930586
1f037a6b-ffec-4fa1-b7a3-ad006427b943 eeb3127718e51ad087545ce0c239999da664035bd15464260a380b7c95dfdb01
1f829d6d-9634-4974-bc43-12e79da7e9b5 50b2ff7f71718aff729b9628fb8e7063dd2155a148fc67c3422504773c905bf1
1fcabc0a-8a26-4fb9-9bd5-f3e36d3c3c99 1e7286ff795f8a957358bed28545d400199fe289e1cd75d4a27915cffcb22d71
205b371c-bc52-4c44-8b25-117755d1d84e c3c037444148b00cdd9204e87d7284217a85f0b4143d2999fc37928b35b3ee74
2084cbe9-5479-4d1e-86a9-f07ceebea0ef a871e7dcb4a1e6abf36142d4b7ff42b9b5313e3dc00239390e1dbbfcad4c8cea
208534e6-4dd0-4d68-ae32-32a744363a92 a8a71c94e5dd5fd88b391027d6e96ae0700de98c1bd3fe2512d4245c66dc2d5c
2128e562-e62a-4438-8608-971c0727d26c 5af3c01c62fa5085bee1e8e578295f42bbdfc4f4bc49991f06541f6b76b28864
21925c41-8e00-42fd-97bf-e286fef2c50d fd5667bd6eea45f4dee8e01c12b2d6e156903d8da219b152cf21fea6b9a0921c
221fba1c-1218-41ed-ba09-b21d452aa386 227a48e892206f4eaac0ed8b90d3c4818c9be8ae7d436a5acabbfffad3b5b085
23480829-2478-4239-8b73-7fddf54aca66 9f29401e8c620e625413232e7092bc6fc65df03fe5eca88ee649da2bfaa45281
236bc61b-65f7-4866-96c5-89f9f419fd0f e1acecc55408d155c35a75ec17dd00e1b12e2298e9fe14d87fb9a9754813bdfd
23874151-5a94-4fe4-bf17-285da2cdf309 6d9fec7b66f41f375db160f27a8bc1b37130ba771190f7e693ea24c64df510d7
23caee41-5e19-4944-bd97-575e028ae536 590fcd79d78159dbd00f2ea652cb05fb8449809c7f6df054fa253f201f044065
23e3db81-b0a9-43e6-9140-9ae0ce2d317b 2b421afdd6852b47e5d14eaf22b3ce8c8b2ad06f3d4b3cb441bd4407b1e451e2
252291de-66ce-435e-a580-fc85edd67286 5f9fb95cd15d840a7cc600b0ce49078cea11f2450296381b82837ec9d5f3f147
25ff053d-d8b0-4bc8-aac2-48231c875e9f c20e20160b8e111d3311655f45dd448139ae6fd1cdf1375e1399a02b2e96af75
265730ca-7f3d-4d08-bd94-32daf97ba9aa 598d8305897bbc121dee99cbd2b1f15d4b1db740f99271facc09f87b144cf63f
269f632a-3487-4950-a17d-1133d373f125 0ce8807e6982c724e169d35d2925a4e007a4ed0e6aa82125e2d26570bf021eb7
26b91f95-50c5-4225-88b9-61658bc105b3 4cd74a54a8d43e26ac86ebb484983943302439852a61f809d355c84900bddf38
26ea821c-9bf9-47b9-8148-669390bc4e1b 484b9d39cc4f5e4af018ae13ba30c9419c54e56b223547b3abe9bdaef034787e
2776665a-7948-458f-89ee-c6869a843117 10a19422a65a632f5285ae3b2c9111a8f7a214c2d1944a2a6e8d94e35d526b41
27833a75-fa66-4ada-9206-be62b6a1b1df c1c21784a27db448fa12c7953e1a93c22942a0c13a89bdecb5f57a70a0f4c608
27e31375-83e9-4190-8515-34e0bc0d5934 23ea1817029e446b55619161e1e01f74acc933738e654a55bb815790cf76923b
2875e59f-b230-4cd3-bc87-9d24d38b97ad 2c9e2d9af2536e5a34382436a667c61fab99adb65db3ce75da4415806824d1fb
2890b796-7323-4a58-8d68-f8ac070e6da9 6618cbef6126815bb5bc3b2f4c5d24af6f772c06cf418c407671b9016e28b588
2893e57b-8840-4cc6-a70e-e06be54490ab b56f1d07cd855b707741602f65476fa0ba071778c3d4f3ff86641c9a8a247d7a
28a906d9-c143-4441-ac3e-39db58704439 8536eb2201b84f34745479dfdc34e4d1fa141812d6d755c93344f63f4e341c90
28fd34af-84d4-47a3-88bd-116fe1cbca53 efea7a8a3878b79e17cc8e599ac5c1d2a3418ffbaf560d47913ac709e4224cbf
291d1fa3-b2ec-48f6-8ee6-75221cd95480 cba35c6c0665599082d7af9aab118dec22215e58d1a9322a2a9d1920b408cc21
291db454-aa34-4eae-9ff9-25020ae7d3c9 b878e31b64b1b21b3f822c2266935a8b3e447a3169e4291c32d6f3c87dcae680
293e59d1-2f50-4c8c-ab65-32ff8c21eb9e 34a4b67adcef1213063d981d1422a110c1bbb118aadc5b45b70753487a43a49e
2a139d8b-6503-4349-915f-9a3f6d14c803 e09624896b90597d23b55fa944c2214d0b808e8e4b1641530a66e46b23a13e47
2a420ac4-aca3-43b4-b39d-fa32908f81d4 e19e0d728d9bff262eb68d41fcd0f65d84088a18d1fc8f735ba7032c104cf0c5
2a6eb410-1539-44bc-8aa6-cc4efa53ea4f 7f1d9d6ac9ebe6a8c134780ffbcac26cbe0b41cbf6a0f8857fe12f3ad1efdade
2ab87c99-f3b3-4c5d-b0eb-fc65691fb5f2 df2f9daf597e08d3bb6b4cdfd53ed9c5c161c9955ddf7c87c4b3245f3067a38e
2ad7819c-29ab-4be2-b5ca-a66bff1d0b03 03ffd694bf810facab73db6a0fdca06efb6f9244a21447144467ac3b4faea8b9
2b523b6d-1eb2-41a0-b4df-a556bdb14b2d 281f5eca0729caca357c4dd95fcfad7d0f6761c149d3eec5947dc1d5a85b8ad0
2b9ab3c1-1aaf-4ed2-87bd-f3d7390406c6 cd5d0a7ad4a85a7dd29d3f1f5f9fa43451709101e8ec9856a1f01d0e8073cd80
2d092802-b74c-4c0d-80fd-bc022de83b1d 4c56c08ac89a82a1522103a985ec3959296bc55ad22665bf8e34e5608d41e4f9
2d0b9489-1560-4ab0-8f3d-4632928ab722 5303ae99a7efc9414fbbd626146c60410c41069f5941933b07550c256ee3477f
2d0d977c-030b-447d-8d86-2ab5048b4d2c 215afd643eada2dae7d1db0984855b029cd782f18228e16a452ebcb1bb80aabd
2da26348-3c60-4d36-b966-dd39b4494d41 81891692564f4156fc002fbb47867e1be1a862e08d5884568f8f149690130c5e
2dd0639a-c883-4fed-98fa-72a8eaa280d8 58655b5399abdead03cc21f797f024ba39e263dbf66f3c64bc4ce56c1e744482
2eac6490-4599-4f67-85f0-4416d32f508f 8127883096aa0f34c8c3a8c2dc89a27bef2a3a656cd64200ff395ef3e2fa2636
2f33ae12-5671-4175-9cca-5df990c32404 12e51a3d695faf5e67777cb32aca837ea58d06a910680c12759db3973609911b
2f9eb21f-94bf-4e53-9b46-7e0ce9e39084 a55eeca5072dfd0f598f85dfdbbb08e90c02b7ed3403f83952661ab13095120e
3044a1c8-61f4-4d1a-8dc6-c615eaa32a29 0fca5b193a7ffa8e43a3da36033f1de2983e360a199ea54f7be1874bc6c1cfaf
30956333-552a-44b3-a897-94eea3fe23f9 d9c14c0267908a4ac56b314b1f9fc545a518be5d725364fc17e3f8df0e0754bc
30e94446-9f35-4edb-b477-481410a5dc04 3772d7f1ac1aa10f458307d7ad6bdff70ed9958439bcedacd61d21b14b12dff8
30fce2fc-bae3-4e45-95c6-ed306458d8d1 115133a3c7b5f7c6e0fc0896b27b453c371b320bc6af82ebbf7e4415ee1d7859
315c2109-6389-4db3-baa0-c23961b55344 ab743f8f5e21e15bf00f373a8eeb5d67c3700f00c9753ddced0762138ad4825b
3206c7e1-998d-4382-a925-496ccc57a8ab 61095c4044b1e80fc1347f91661abfdb00af94f0e76ae669dfde99b13f9a0961
32a90aa0-c933-49c5-80ea-8cf434447531 af8d48d5bb753c1fc0e5e3078a6b150f92e49b5539ee2569506d208e0a24ddbe
336de28f-7b8c-429d-b0dd-3cd563806c9c 27360532df604cf614687a0890fe55e0834dd4904e33858d4a5e738caee81354
33b97f69-2372-46e1-bc19-503c4c49a4a6 7b728dcb4ed706eaf470f721930936acf3e4738f0fa3b7502709a4f5030bfd86
34117625-9a3c-45f9-80eb-e15bef7f7a53 ac6205824b276e53394c7ecf54505e9a73d1b21fb103d78dd45c096dd974ab65
343884c1-ff12-447f-823f-073040cdcba5 d8a25742a360787c38c7dfa93f58a81f8435047870d2c973e00151d9ee667c61
34da8c51-e940-4b8e-bb20-8f23a8c052d9 bb2a0b4e699a56b90f9b484f143d037fddf6ca70f174062ce14d42dcf5375a6e
34fccee7-66d4-4555-be88-61eba06acc3a a59197504da4b0b7fd2f79041f3d69e318383500869e2d11d2ad2f31497e7e6c
352250fe-919d-4ca0-a402-a4ec77d1b729 b5ee353ded40970a09ffa9c903ec0cf4b58b9dc70000fc81e03e824eb85617d3
36d87876-e43d-4139-9449-a30e14509562 e52d5102bf351c2707120c6c53e37cb770692955ce54e15ca30d73f71f50a6d6
36f2b4c2-7bae-4849-9bb4-23e255e2ed7e e63ce758df6503ebe7860c7971d5fd0ee6a8e073ea7fbe5a9dc1be3651a6061e
37843e8f-8afb-455c-8f75-1c1fb94b8241 1c940155ba6c6a1a736c3b61dc151ea1d34f8c54dd141940df1785426eb477da
37c26dea-bfb5-4ede-9e79-4e47418122ba 219b0c9e1be130a8831be08fd7ff186612b0fff02da593b9280ea49eeb514ae3
37f60855-af72-4b4a-a24b-0345cf86bc23 0b984d97e2c3f9217ee60ffdb34ca22cbefbe0ee6bbaaf8ae12df24c20379851
38657b5e-466d-4532-910d-49b33b1656b7 c609f18b9d6ac85edaba1cf063c888041d827958b5dae38c8bf27a10123fbf0e
386d813b-0048-4d47-a214-998e3f1731dd 93a32afe25e75be1e1ea7b7a57f34a39e1ab84db3b3570b2438f131bf54d9026
391e3e9d-0b65-4c4e-9a70-a014d04c692c 9b5f10a62905f10b0cc9d85f1eea3baddc00a68a42c9a4a31cd9eb99bc7d4a9c
397b1ff6-6449-4278-bb11-b5b6993203d0 49df4a271996ab126ecdf0f45e4a3328b7ad3e69405c8747a4c0f26fde4f5706
397ee538-bd25-4ea1-9fc1-84b02a6bd4a0 ddf3dbe4ec2fbec04c50d4092ebe13be52d454618f418589907de0244dd5f93f
39a39b16-c47d-445e-937a-f214b8981750 25118c8846248b685675635f1b73156f218892c0bf13959be3b2678de0ed4173
39a5efb1-eca2-4b02-b743-b16d82515f80 e86a4d619e655db52b14f730f4f08411ea6f4f3c53abe6456fbaf24455fe138e
3a43ff01-b666-423a-a6ff-38b0350e755d 59a9d00da95f14c237e6eff467b3b4ba23a53cbdbd0e7afa1402ad10962c991d
3ac08164-1775-447f-9c03-425ecbddb5b8 17f0f7ecd00cda59b5d84c5ea75df2676564271846d20c67dc026c58a43bcdf5
3b149288-9ce5-4bda-b283-0a8c65abff3f b2d5b5785eb4ee41ca0849148fca7fd74319bc80de4ac50933e232a192d1c157
3cbd129a-ff8d-43ef-8d85-24acf8f050c5 82861ffb5374c1be2adef095e8d951ee73fc7c38b91865ecb43ce0535ec2bb02
3d021ea0-45c1-4f80-9681-120c5a19d161 055d45a30778e06a644c9f398cc05f5286aa80b3e1401fc4d2020323e421df5d
3d1d3771-5034-41fd-9dce-198f870f4bee 882e45d968d7dc08782043f604d64614ce54e650719a68f0dc03a2f597a89d29
3d926198-86e0-4b5d-8dec-c8ee44e58327 a32462d47d6178446a5d59dfe3a7239eec910e8913b0e1dd213a45d7c5625305
3e3a8945-fc41-49fc-a3d2-ed43d7cc8e5a 227a430e7b851859269a34a7e1a8e4a897b90e44a6587cfd3730cd0dd134d19a
3f19bf5b-f78a-4685-8a0c-2a3458aa280a 2fb19bb7525b7a0c394a92608b099f406882ac36e2095f70e8fd647ccebc6494
3f3e7155-c99b-4021-98ad-1744c7a8a881 c96ae93ad5d30639c1aa5862daccf5291183583440a96356a528cbebf3bdc931
3f633ea2-0098-498d-b9ca-29a08240f6ea 11094e1f8dfea7a8444abc033b84a18d9cdd8ebd8392e0285aa1652f0f85b64a
3f6660ee-ae3f-4728-9f69-61290a3932b3 8a25c2bdc3430df455c3616f8e40b4a3c78af9d3876321046a73692102a218b1
3f7fa119-bf94-4418-9507-06fd15c6a7c8 9b393427ffa09a6af45d0d67e629f9124f47ea69920c092f74c98824804cccec
3fceb9ba-8cd0-4186-8948-53be87b86f15 3f0ae9656ce9a26722cd0bdb36a54bfe4191545394337bd9e09f7b98999eff42
3fde9843-7b0c-4665-9360-4141a94f6974 88812d2bf69cb8776fc9a52503408b41eb8b45583ad34ef6d4dfb792e03e00b3
401ef758-d907-456c-9f3a-61affcd138d7 fcb71e96e5b50e7f4d4903b6f3604e5e8c62b9559c5e11d4401401115112a607
41d74144-dfac-47e6-9a30-7abc1f188e21 ddacb0f40aa93fe69a64af4830b44ff662df6a5c7f706206f896dde635894661
4277c76a-1734-4f66-afb7-cbf183172f1c 98ce8b0f958d7b2f54ef2cce1224d6bc0c9d676b9e7e82711626a6f28fd7ae42
428afbd6-b049-4629-ab33-221adfe8fd31 5ed0c74f765e129dba119e23da52e89a56edb3d315c989143359038028d1beb5
42c2aec5-8bc5-43ca-b016-2c45fc592d32 4c3b37a346f8095b7ac862aa472b632b89ba4be64fa2a50438fe0d5e59487437
42c93e8f-dc01-4c41-bd51-1bf2a146f921 29c610c056462d85f3443827ec339ccb36387f3c29c730d74d350ccdbcf07d08
42cad46b-ec4e-4b28-8004-b8929cac9451 ce7b9bf5d7ce8c9e88d3232b1c0d131a3625d08f1cc9f381ba9d6f3fc602a8a9
433d0195-cb85-46c6-9018-7e6d4d10332c 184d8b28fcb04f37290ea0b90946379fc9629085a2473f0e05b48a6e8a1b38e0
4373e574-0d9a-4819-803e-07faeecbd596 1cce9e9d91a52f809aac746755306597b06dabdd7c01cc400c9946f38469e58e
43a02bfc-6828-433f-b7cd-97bfe1124e13 ff52b617a71d4fa1b5dac154073284bbaba15e4774d2fdd00ecfc695322a1dd3
43ddbfc5-3360-4d62-8d03-e36c337d9963 defd1b0f7f2edc697e56627e356de541f985d645e71ddedd95d0094a24f9ddb2
4463f8d5-fb23-4f7f-a99b-b8c1516271e2 b84f99024d8ab7f846b3c5ac5ab868d7d22ef90800125d7002f6b2e79003d85a
44cfe775-7cb7-4020-b6dd-904daf134598 6f03958b1681f59e64bc47f3a5451f1da2fa26b1c2f01d414016a073f63467f2
45ee22b6-0d0c-4581-ab2b-2692b94a70ab b5f8edd72ccab68e734c38bbfb6f4456e1d4e9c864080b158ebad4dcec1cec61
46865535-360e-4bee-a23e-35a929b08b02 8d566ab5991d9a9e357e099a687557cc2fbed9708d9712d05d8f177969552f13
478c3002-4465-4b4f-8762-51383704579f 0c6a3c48b3ba30681cc92639af88a1f7c38876a935a901b710bda90cdd8a250e
47d7eb10-d27d-4947-bc23-d8670a7230fc 6fe40d4fb96fae2e10ddb184c46a4c607527f08399964336817dcff5d2067076
4820b68b-3719-46e2-892e-7813c144d29b 625a4a62febcea89a5b0a94963b5b68cd3d9994dbf7644fd583600735e0dff33
488d1e38-62e1-4454-bf03-670dac2a233a 9eb8e20222d2f90912b6511e7cc3a14dad1585c6f64131dd3ad6a1d3d3fa69cf
497e3b51-0cb1-4c65-aafe-dc69a60f9270 d3e27f47dd230ef414c25d13086cf7ee359db8f9268ce30f9a655229c4529eee
4a0d830b-6dcd-482c-965e-0ce608f9c2bf ffb07a4e5580c90e0da4c0575fe9a63a622e91f2eb7aa9376f7e8b68728508c4
4a8c192d-69f0-4b22-80e7-2e7f4fcb12fa 35537870cce44f5e578882e3a910fc53681ac0e4586b28a4516cea0de4d0dce9
4af9db94-ac7c-4576-94ff-79cfb8f74355 e54d0d4f6d99abbc9efc8cc18cf977acdfe8891c7e7c3deac2e38099d3a4d75a
4b7f1a2d-7adc-4220-8bcf-335c75b4e88e aca4f75a7ad3d2029e928a1ef06b745bafa4f7a09302568ba4d85cbd5f8e4f0f
4c3a0245-0768-4118-90f5-05fa8b89d0d2 b81b1be0a62b02d1499d45c2ab349e4e0f4dff94be33be4edd22896351338ba6
4cb1caca-b1bf-4fbe-8f3f-f525e32683b0 bb34eeae4c7a9599170d7ce6910ae45cad40bfec140bf937f5b25d7909e00b7d
4ccce438-0181-4298-a259-d216c5062eb8 d0c97d2d057f18c785244510986ba24eeee05866635dd8d9ee7d56be258ba996
4d119c86-e14d-40dd-b969-2f5cea50c714 9531da0e006638e4f63631e515cafed0ac22a0d2b99a4438d0391933839aad92
4d3fdbe9-3420-43a8-b7d9-65ae11249028 70e354615e14c9eea59adfcac95866abff04e532e35aeb13ce01a3da5ede456d
4e3fe557-29df-475a-9d87-a034a52804b5 dac8bbb6d16c89ce0e42f427d2912449a3c291242c9fb62b839e3094d38eea8d
4eab2db5-92ba-4a99-9c59-99e8d2274df5 b7ae44c05fff79275742a0097c7ebe8f5d1d9fed0d23f017c4cadce277e07129
4f00ec6f-1e5f-42f4-82bd-f3bf0882001f 1be5539e8d8e667acffc4ccad43133930b3e84de7625f205b99331b85d2ad316
4f2ac822-6293-45d4-b913-0e03ed2e0188 612da55983672943a43f553695a5220fc9b6d5b87ec64f027ddaaaed289e5da7
4fa59edd-507a-4c55-a593-5f3f3080f9ca cbc6a0fb0b2c4e66ec033bdb6b6b89664586d44eea242a6f2241701241987ab1
4fd4c51f-03c3-4916-947e-f7ecf675cd37 c0b4652a939f65acb32b9a13b25839c71545a5759f3d455629fdef48fa5eeccc
5005f1fd-9563-4fbd-9c92-5fa36f0cca52 4849e4f924a78fa448d1ae766229c646f3381d1328613d7163a915c9b918195e
50e90856-4f89-4c41-86c2-065b0d55631f 1c34fd9410a96a05ef62f01c94d6cff2077bca0258999a127cfad2f570b609ba
517b454d-584a-4a57-a9a9-d2912237eb6c 6e8767cdc81d258c21bf53d166f8344c86d63c1eaa990b1fbd775bdded2a7991
51b5e5f9-11ad-433a-95f1-1c2aa1456744 59844911ea139e1edd4735f7353d52de0450907eef7b88f72bfc533654591a27
51d54c2d-7abf-400a-aa52-6d9de9d093ba 94e8998ea9e78cee162f6e383fa99388d0fc8a270f88cb63813bc24bace79435
52baf0e8-595f-42a3-b268-8a81e4cca1bf 165e2e8bd401bfaa39b956b4cd6b82276df498f736a5fd068f49b969d376efc1
52fa74b2-5ec5-412e-a9f2-d3439586838b b77d2fb57d6e392dc0c9952b89f18a5b0bcde2b4890e3f09c560907c67edffa8
531650dd-46bf-4dc9-bbc8-746c08d80956 03a071a46ad6f13e127ad1eb5a39b1ff3891e300c1984aa237fdfa747ff094fd
5333917e-641f-434b-b35c-ada7a1b43885 d91476f7eab0b0c442399ab62caf7c2fd3402505f8c9f5e09cc323edd40f44b7
53a58db2-0ac3-46c1-83c8-622218909551 e8255679402501d216935cda6c4aced55950b377504829796664eecd58638c9e
53ee6bcd-8be4-40e9-b822-c6e588ec8a2e fc7108a293403d9bce003b8f0ba7e130762192a1380deeb6d3637189c99fd7cb
54334f1c-aada-4854-918f-33ac6ea6f18b 4933ec1203fc16842502a585ddd12820c3289366bd94a59ceac2995b5b54d88a
5586ec9e-db75-4600-9523-2295285c401b afc780cf979d0a7f206e2e2dd82c007439688f408bfbcac3f47af6aeb531430a
55e1f5c2-136c-4db3-a989-57883c6deba6 c6f2ed3a64003da35f7a96b3ed3434d0d13a2ebb732cc84f80161b56bc779a86
574d4f32-fe77-437e-b03c-113a93ccc7df 6794791da6b0ae5d60cbd0449b6b2da1aa38d985665986f1056760ac7dcba77d
5798275a-3a49-4e7b-9b7c-6a8200c94a65 53ff5bea025d24ce8b216f29b0b6e1e0bf2bf908b0107466fed93d748765b801
57bcaeac-16fe-4a77-9898-d9a0360d1cc0 85bec49161fc37ae3d42378483707d6857deec80ee9bf6a94585f6488bf01e1a
57de7271-0c8d-448d-bd32-571783201892 1b5a4bea62a752d51121b892d8e98ddce0f8d394d19d0f4441c6cc51f7b6d907
582508ff-8c50-45b0-ad31-409ae2a0a36f 59230d0905ced79842b9a2912bed684e06d658038c11eff7468e45152b4163ad
58352f81-700b-4051-bbfb-b89aadde3efc 5c7ad4630f8765296a7b3f75e183c4333dad29714258209521ce50169a4ff0a8
58557d65-8abb-42f4-b316-3f3637e4cef1 93b7b99cd0607c37b1cf5443ae4b34bce9cc4eb68d2ceaee2bd67d597b848ad2
5864c31c-d1d6-421f-96b2-a92e163e896f 929a8ecddeda33951b3feaa447e4f8b2bce8d6124c3449255f496da52041e7cc
595efac4-5bc8-42b0-a927-0802a078ed89 d2341b3d4ec29e0e13d59dec6d88f3bd932e40e27fa3b0c5cf5d4daa516b3b95
597591a1-eafd-4d45-bf9f-070090046e97 8c54282afa90374b2af3e9b51d47c04cbde546aa6aab7cf7d9e0dc372919a942
599270d3-4d5d-48e2-8657-c3f6454eaa37 96ee95602a761041d0cfdf34e11f6539e80d13124ef99db788edb8075cc51b86
59957ec5-f4b2-4c14-95da-3b3d0339fb79 c48599565ead92ef59ccfc2086adb350fb63bd86f3c6cbbede8293e73f209dd9
5a2f4609-cbfa-46ff-bd9f-e9399844aa49 c5fc2c67d82580e51690298aa7d597359c74f1368ecd7acb6579b7531223d78e
5a77c1da-675c-42fe-9de8-cca4f71dad5f 1c93a4da77df2d0712b9d0dbc20a8e0de1ecf29bd8baaf5798ec583900eb7eec
5ab1e712-2986-4cc4-a810-808458f8f1bc 02296bc3c708dcd030b267f0fa306ce23fb6dc6952f2d589854453274da9fcdd
5abab606-0048-4cae-af1c-1648b13217da 1a6334cb096b0e8dd0612fbb7ce9e31a6d5268ac2e8bc69b06f364a716195e81
5ac034ab-c3e0-47e9-8e26-6d643722f4d6 5a8eca5464e3f26236098235e0abe48bfefb20504b79db6302d0b40b70a79b45
5b48d43d-2d73-459f-9d6a-00642d53dfc1 5050762e03afa93189d0a845435b9e9f9c3e05a784f59c04d990b63f2b85af74
5b94ac8f-a361-4bb9-9b8b-0b03521ef14e 758746ce97735f82566a3f3638bc3e12adbbe1d4d102869114178efbec153288
5bd3aacb-2997-4578-9a37-af14467fc171 2f3e4671a612745d2bc89263683055f8de5708c5dae331f9a3e7359156e686e9
5be864b7-4d31-441f-ae94-4151b9f939af acbf2e68d5aab11e779159615adaffab57eb0d1294e495fe5fe75bbbc8396ef2
5c263caa-231f-4b4f-a403-53ff356d6807 7c9eabd1e71416ab590caac23c96afffb49c8382bcbea00abea11273c628305c
5c2e464d-d24d-4086-9557-736f0ff53c24 a6c9d9441fc8d7a1c9ca4c699dcf2695de1afa1c0d6eb0fa4f59590de8a1c19e
5c353d43-003e-4c4f-a57a-01dbfb5674f6 9111fb1cb689a9573ab3db43a5d32c843e23880cb8b73417c6dcaa8317045a72
5c7953f2-15dc-4b47-b1d1-3dd7f5896231 1f79e5f61626d6c54f7ccd500c044e19177034059e4bb80ce1010d428a975a22
5cc619ef-f107-4383-93b6-c2c6eab618cb afd2a7e3186c0976bd5e0be7f9c302f1fe2208ec69b97ec8a3382debce93ccfc
5d76e848-5513-46ff-9960-529b618d122a c35c4debca7e73506046390100bd14b07c3088f04cdac9e79381754515d028a7
5d873e51-9b59-4685-abca-f83602c100a2 893bb0f3ad2b3289d53eed3f2ed83ccaf8e6b75ad7e804e1b83c5d337d2d77cd
5e516327-9f02-41d8-8c04-8c0c8c3adcbc 8a075b93e509c5bdc37ff91ceda4940d3295bd0ad9b2bbe424d1ec569103e06a
5e9df047-bcd5-4b60-8a52-2b4e078e3d6f 016c2bd086b394bda8f5436139d5289042e32729cec2e233474bdf2734755782
5eb106fc-dcfe-4750-851a-0d0e35b9092d 637313969f222edca0053b0a69f400d7cdeedfc53f6b9291cc51f94ac1b506ec
5ec16187-5874-4e7f-b0a9-0e69fd5edf23 8e987aa1e71495bb7bb64b33943426a8fdbd02b94c3078fde40bbef2a1f02b28
5f854a4f-8bf8-41af-812e-2aba8b61a1aa f7d8bc30594935aff02b1ae23e9dd2ab4dccc96384f395f4f13cd85604bf687d
5fe46581-caed-4d6e-90f0-c9590ec71f75 12e055f7fd8d0c146bc08ff614c573c0693189ca3d60bb383b32acc56a04e571
5fe878a0-e233-4b45-bc18-2e30dff5fc9c 0c83cc22c6c32b58284c88cf7c3a3419a1449810792f4fc74034723f904c5dec
605bebde-5702-436e-b084-75d34ebbcb78 57062876a59b0d36b5fa74096f0f19b0bfc2db4272aa3dfc8f649604375df5b8
60725b73-7076-42eb-a5c2-7f5645de06ef 70925ccf2356c79f9373c53d1d637d394cf3aaa54f5454663af8a8e0402ac4f6
60dbe83c-38b3-42ed-829f-bb4075ee0002 8da24853853f877d7237fafddf26a491f3e297eca7f63906cb86d3d13e0fb9c2
6142ea41-fe6d-487e-a835-2b7c43fa66d3 cff522d44e139e42ab190d76a830ee4e484bdd8215dfaea70064f04595ec1d43
61fca66d-ff66-4f9d-a5ec-30c4c1f1920c 7682ebfdf854fcc93003cdce66f319d53804fed7ba22ad1af9c3ddecaa22abd8
6232aa7b-df7f-4ee7-95ee-38d4213a0207 06d71d0eb5365e8a6e5eb83dad2f92240330c66f5144b75195ec95432c039aea
62aafb70-ce65-40bf-aee5-eef903952f92 c3e86dced54a0aae4be560216e58ff64080058164028dd37816e8c3540397379
630519c0-cc2e-4190-9387-bf0eb4c29972 c1a11652c65271b1692c1414554dd1ddc8d7664eae6f3cbdf45f36de9792c6fc
63239e73-d4bd-4bc3-90f6-7e0ecb9fe72b 967320c8dc66f493985f72d8e7d5fd75d017fdfc3b916696a72a9a0c37f1287d
638727dc-bee1-4e1b-ba5e-20a4c5440535 5b3bf3b29eb228f010b3c4688b891c8db0a1c59a3794fc482d162c87adf5bcda
64004eb0-000a-45d8-88b9-72b317ce1cb0 a3e2db1303b939e8f1d326fe1cf6042998bfe237901c8fc73be5a940d3afdcb6
64af094d-157b-414d-b174-9aeecc848fa6 cbe7852036269cc545a9a093ee33427f04e865e5b0b435c286cc0830df11be87
65491456-49d6-4f1b-a6ee-4157025531b3 9f601997ae71356b21edd31bbb32d0b3f663738f431fa318aec831e8bb8e421d
65be46ac-b937-4e40-9526-4e64989866ca 49d5a948b7280473d0c2751fa0effbe00787c62cdba2fd87873114d597dcc2c6
661c215e-6fc3-4674-820c-a980062ffe59 ec9dc6e552b46f2fa93d237481e2d78baad5a85498e9e28343cf710e9e544d44
6736a7e3-bdd9-4119-bdfc-f0d18c5da6ea 3f9cb4ff4609c1f03b3eefeb296a71892541e90071f0235a29001350de635866
67cd2ab7-7d5c-4d2a-ad7a-4be31262f9e0 a734a5f0ee8824b997cd713c32d4eae1f3993fa73bace91c031681fb12e8f0d4
67f2fe1c-9ac4-4f8d-943e-91992eb0b664 769f522cef10f31602bdd03009acb40dd6f633cafbe67dabfc683b4a15c3ca52
688c1310-3395-475e-a62d-879002f613dc 210e520533069e4690ee79ac8094acd82d4421426edc756f085a971ae649c230
68b86711-55a2-48b5-9a5a-0068d5459e8d 82bd26b75913d2ee050353dddb61aa1b7cdd4659df918eb18e9f82b548eb71cc
6900b8b3-e285-43bd-81f6-cd7e02d45191 6593be8a666c97b6afbee3498a334e093f759d30210ac8dbe8cf281379986881
6966ac89-ca17-4abf-9555-fbadb2a796dc 1b0eac1fc48c2a74471b6dc099620ced574926a0380ee22255bbf38b4a5b3ce2
69f926c5-8c59-4b76-b2d7-ba619b6d1496 cac9ab82c6a16a908fbdaa8391c3641822000e7fd954b92812117168a0cb302a
6a6f83af-b2d9-4643-b996-8e577f1ec765 3b6f53c981ee021ffe781124fae05c0ac1403ffbe72a2c74717f16584221021e
6b15d856-e606-445d-b437-4b3467202648 0c5c11cc1491edf9c2669c3bc680314df7773ab8ed6ba80d6d4f45787786b4bb
6b7085cf-4847-44ce-a58f-a919abb05054 19d3456e1966363c510e4202a5273658eef44b7fa417f79ca32fcf9ce12afb4b
6ba22b80-ddd7-424a-b0af-c50b7d6f5bda d28c55718a670371c52bf1cb9dc3fe4f062ce6620849271f7f973ee26363fd78
6ba8ca58-63ac-446d-b120-f62afcc1a0b8 65bffdf678e942c5ae58d1f24a81ca76b42c2acdc48c7343bf901ccb846c3081
6c904550-ae10-4be7-8060-0e2ea31e206b 2d990af5bd32e03879aeec0d3bcc88099138b41cbdfe60d44f748cdd5992d96d
6cb01a70-95e9-4a00-a4cc-184aff070b91 c955fb6729ff020be0ea8f82b01e897e521da4b1d94766cd26d2cf2516505985
6dfcd442-7807-475b-9b0a-36e4a00bb423 1d63ea875e1a990659728f1efaf5bc290554b58760981621557c9978e5e960e8
6dfe238e-db31-48e6-aefa-2f7a7f629940 eae9484fb1f72d95257bf125679e7e207cb04b6e4d70deabd1746a76cdbb6b9f
6ef8f30f-44d7-48f6-a5a4-8c14dd685179 df0dd380701fccb4530c6e35fe7233182b030271582f77de68556d1e41c864af
6f0b2745-8a1e-411f-b7f6-dfa176376540 f69ed3a833e247aee998358420084a0ca74a499abbbef2bce96c4bf71920061e
6fcc3ff9-c5fa-4516-8733-617294d586a2 8a618b0987cd0d25dddf040d45838cf97600e8d948219f15680b61091cc34dfc
7025febd-58f6-42ab-bbac-9c0aa77a75fa d9dfb1321af36a18aec92b8eccaeae5316126dbca04ad932757b90b76ebf1925
7059305d-6b03-42bf-b2dc-09b46af2175d a3d7689b1cd84dcbd4c294fd700967878803867e48d0250de1229adf90e710fb
7086f25c-8296-43d5-9d78-076f8d04a6b2 942fbe015cddaf6d070ef1fa85e95c283440e434be5aa3277ec2b2d7105e0d1f
70cfabdc-0417-4537-b501-8bfba2628890 36893ffc4c5e2a0c5d658e90d570c5b06ddd44ae923e6e99335dff3dfa9a6d42
718abdde-f0b8-4ad0-82ac-f571b7055854 2499e68d159543d70906b720034598da692d5a4deef5bab17ed8a6cccc201697
722db838-56e8-4a1c-9b3d-622f63ca3f83 037345b3b50fc258bd61651382542eee4a717cbef96d7d38a79bd4279b0e9222
723b2a9c-7cf1-48e8-bc41-e3585faa4b6a 201f2e0374a463ecfe3ae48121aec5fdebca5254934023af9d93269a1fb1de98
727d7981-b4a8-4d8d-b6be-a6f64e1cbd0d 0cd57ff42e7f53b336971923746ac2b43d0514fda509385c3acc6da7b3fce11a
72a0ee27-a42a-4474-a238-6c804d3aa1e4 81ed7ada7755dfc6db8f1d272c1425c85f0f49a7a1523dff9be7d21fddbdec03
72f0b068-ebc8-4f79-8682-01981359d972 d85c443df826f6a3c05081df58d8790f832ad1af93b2926c0eb084ea85cf9fc0
7384618c-76c2-48cd-9b90-29d035026212 297cdc3654d970e613078d4805c4bc19c1e731f6631af4e8e88cacc70d13ca4a
739b1aac-527e-4fa8-a0db-9a75b0378b21 4e1f431d2316db70cb0a753c2a58dc0509c3257a8a6a928d0f514b1106e43a86
73a63591-e116-420e-bff3-aec84fa8b149 3792b9abb51c88547f23c739a3d71b60772bcc9be8c5a458d8dddac31cc32287
73a7bf69-97a8-4901-885a-3339ad0bdb8b 7aac7d5f84e0e781fd4be45ac62d0184945205097279edcc3d49555e8a512a7c
7408238d-3784-4c2e-8d23-b167b1dd40ee 28b262e42e777b2ef7af381bbc8b8be2c21c89a879c84d2daa0720e72271d8f6
7426ac84-7b4c-409f-8c7c-271391e3f478 ca308890296bb351899bab8a7aa3044693f013af0ad91b03d3c0586076eaeaf2
7450f58f-2127-4b06-83c8-3b2b297c4692 234ea309f1b8aed07bb45e043b52fd0ad97a1be40d1c86999778b605c9d303a0
7460c2da-a372-43cc-b1a1-1527d09014b2 5df29c181bd2bd69359780cdcce4a96ca68cf9b8b7d493a3c933cf017c232098
75028469-5d13-490c-ac23-d8fa75aaec6e 34b91427f68c5ac876d3791758b8be1d48f0bfd324d034ee9d16f681ba69518b
7672acf6-c60c-49dd-a45f-e2b73e2d022d b3f157916353bcc318254e60d4c49891b0932f8c0ed774b0e99375790c347901
7682b751-86b1-41b5-b9d9-41485b872d69 66f1c8d548911d6fc5a47225a3c0ebc39b28f9b3d59beeaf15f7f2f6cd1f2258
78148a02-c5b1-44f2-aff7-83a003ae9606 b32cbdb0c96eb6f15057643fe091ed60e2ce0b928f4bb6f445dc115dc496e0c1
792838e2-32ac-44c8-81bd-65a2a1ddceee 006b9d7938b289ead8c1e38844030d7dc47b651d6468a2dcc5fe6b44b148813c
7951c43b-0da4-43b0-9372-546dc970c10d 88c0cd42b7f0cac391874fb3363abbe983038356827679ea9a60d2d3b2c65a36
7b77acd5-620d-4392-98f7-8b3f805d0104 8d1bfd4bcf2f331eb8dae70df56e8e5e206d46bdb0ef747417b79abd9720929e
7cefa467-dc96-4a05-94d2-2065272dc1d3 8e31142b43df6bcf990a66923df24603b7de6f1c1f1a83f7b46a0ebde75d1676
7da7366f-1408-41d8-82c8-be419f516bde 3d2c3ab9c2312ec122276e44435584d68987baac4994fecb30e5ea1038715457
7e2bc1be-bd13-4fb4-831b-a16df5388b98 089e4441d7eaa4aa68a6f1adce11166547eda91b7090a7470644fe3601bc949b
7e4ab9c6-9168-48e3-997c-224e7d5f6a5b 40d14f32148ba4254c05c0cbab1c3476ccf863746e1eafbba1c60bb759a74b2e
7e4e538e-37fe-4d01-b7d8-242fcee90afe 30de5545faa1a455696fe00c9b08b6d3cd41384b29ef094c42aef935502c7c6a
7e6f2ae2-7f1f-48fa-b19c-706d1c20cadc 49d95718c9815ee4087cf59e5f9d8129b159fb1391d1ab4ea05222928b309f6a
7edd98f3-dfd9-4e01-b8a6-116d8040928e a3999a464b3225c7526c441b4ee4ecb431b7c4ca09b66893a4c5be71e10db63b
7f3d80e3-8e61-47a4-aa93-4c7741316600 6f6a918cb43d7c6fb7d2dd036d0be680a1ad8ec142d5260ea940c86a743ba3b2
7f572029-464e-4215-bbbb-3c8449db8563 3af44b3f79e6b50327cc6b6fea07f1892e81f6fc1b9a91790cb97fb3f0f691f7
7fbb8a33-5e76-4940-800d-e11af2808fc4 d43f58f8b46c45e9f3b6ba8af03205fc1ac3411e5331d463fa80373393938b39
7fcd3054-99db-4432-92b8-5632235ff692 2741d24916c3f1514ed135bb2fe48ecf4aaa5a289b152829d3179fa4ba0c2297
80007c9e-d5c9-455b-a2c2-f3d7ee68785f 007d70a373b53dfd0b1cc1ff6e8e1bc19dd3f0009b0e84ad8c4b8a55b19bd433
8012cf61-08ea-4b70-8c4f-27d588b07772 44023844d31131b2827f02d4ed2bd17e02c86ef8c0c48ebd308a1e398902978b
806792ed-7744-4342-9f03-936e6f028dbc 44a41aef79835481af7c97d180dd9a08464d87e3a0ccddaeb693733ea86f5bbb
81301f11-912b-43dd-bfd8-9fdb355be8f5 227d35a9abaa8ae4962463311fc4fb9f77576dbb8d4e03d56d2bf0ee6ca62a48
8179215b-5aed-4a82-9514-6857f268d79e 3948a6193d1bd315ca61e4a37476eb5c95744cfd1b8d514ede1baaa12d0d36f8
8235f9b9-893e-4e95-968c-70f818349f73 f8d4b0dd691550d545fb3c68630bfea776d268657ed95b265d4f6e6afa4391a9
826e1f54-faaa-43b6-ba79-98fd3d44e749 846c39167f1a0adf7a51e2d1fafcffe851dbf7e045a81f679a9e4afa7c90ecff
82ab57db-1f2c-4fa5-978e-75bcc221182d 2b82f0c524ab3755de492164ac2d9a75476828a726a962f597a44cf343b342ba
82c216c3-3570-4b44-8ad5-746e2c469b4e 7fead9ed19ecdcf2975f815bbd03840b161081d377405f82502d22b0065aac26
830759a1-8bba-4b7b-b087-bef9c7fc8fc8 6b1a68a564b3747b2e526d985e894f5bee7fbcbc8d4b907df568e32a082aad2d
83d7b6a0-2e28-4277-99ba-37579c097fc0 2ed38359abaddba82b2d6797a61142867b0579e12a02bc2eaacad448bb25e862
83e5fb9a-a333-47ff-9e25-ee7147a00565 c28573c8acac1b1dffac63383cea7dbc2679891bfcd327512553092a586eaa02
84b49d6e-ede4-4267-ad34-fe298627169f f62c76a04ff653084361a27bedcb23d97c3a3a1201654bdaa9ba6676565bea81
85101f04-369c-4ec7-adb8-2869ab06501b a8d3fa72f05ff880163ab5e77911c35ad79b499a473b2af8464ae2e45540e1be
85177eec-62de-40cc-be51-0b527708b590 51a463f923f698e984a633a3b7a2b147f330a1374b8a4d430cee13c4d323cbc1
8519ae34-42e6-488c-af7a-50723223423b fc850d35b90fbba5a64a334907ea0fecf508044cbfddc80e6cdac9ad6e287db0
85b024ca-b8fb-4e03-9395-17234dd8affa b20b768c4cafe5932c2d0ee0c971acd1a4215c610f079895a45b5d177bfadd98
8637e440-e31e-4324-9bc5-d0c3d2feec21 d977baed4497c71ff86afed08ec87cab885054aa44405d0ba001549fd1c8e5d4
881b04dc-4b1f-4f59-93d3-16a0b8e1d1c0 5572156fd7d80134a52ada689fbd9e1099773e251cd31cc2db3970c7a188396a
88d1b674-2ab1-4c85-b4b0-1a7690bf8ba3 509a817ecd86f3c387780d24ad05cfc57473b7ff4d36f38363590b9495d2f76f
8929736b-1237-4d19-8caf-41b7dd235a4d 7a94806d708dcb1f57d58d9a921463df766a44c2bdde32c71fdd5642800d6d44
8963d461-2fb1-48ce-8a33-c0936c95ca5e 99dead79680957d9f4c681eed1bac414c404005425d9b4a98d14998bdaa25ff1
89d6e928-58ea-4eee-8438-1e81cde7d512 2f134d2aef0e28dd388e592dac1bb87ef6da0b73206a93788e0bfea6110d989e
89d876e7-9aa9-404e-ab62-8b5b7704db7f 0ce6e410ef295d85ed4ddb219af6df4ad03b67826ce87d92f5c1e7db8875140f
89fe4a7d-4802-4a34-8c8f-6fc515d8afb7 0da9b1c53a46400b41071f4ab44d8e9311515fb5e075f33a70897feef3da2bce
8aa5c9ce-401a-4faf-80d9-b6bb2f50dc91 6394dabd31d635036f40c5d0635d74cf405d2896441ff93321c90f10ee28fd40
8bf9bce4-6089-408e-8bc8-72cf280557db 4e4e28a26ce8e32c2f2b6800d37744523aab45b771d08600a2a4fd63923a1741
8c0ef273-8921-4b39-8420-c7b4c1b7ab1f a3d16d2f3d2580ef668ea9c42dcfd16d072e0cab335c1ac9cb1489c05397dcc2
8c5cb254-806e-462e-8fec-df39302d05fd b85fe5b7ce14be4ea69f9baaf257be1d42d2253a42cf7f961281baad6e02263d
8c5fae5a-e94a-4910-aff9-ed6db0cc6414 09017362f42d605f64d211ad6d34e8d04e013cac0ac38640e5213c78e7fc4f2d
8c7b7567-1e94-430b-9687-79cdda8ca16e 73e1ff8c62ce2f9aec1442b5e882fa1d55091fbdd5b3c22e0cb952fd597d93b6
8cc918c2-5677-4af3-aaf3-78ee69730a3b 5a58fa563c56a4d2c1eb1e2f1b63754bb47d3556fb74900a9c92250c6b1a5e78
8ce4f39b-5bb0-4ca0-83bd-d199829f406d 7a27d3417d3a6ae8624ea83489803e9d814d82b54d1c4576fccfd677f1cd9ec0
8d9a0a73-8ef2-42e1-90f1-f50656efb3e7 47510b5133bd3689efb377759433d02ccad2fbf1fc6653d8457eb871a8fa47ca
8e073ac7-ada5-4615-8278-4e6482bdf032 6a9e63aa63c3f2a91cd5d345a31660b09195e42fab9befd5caa3af14ec43d523
8e8190c2-9515-44e4-bb2c-dc5326b5577c 68631046fece954fe19986b2f5b1672a5069e553b583ef0e1bf6c77fdcb149e1
8e853118-5d2d-4359-8bae-7ca5c09fd321 fb2cc9dcb17a62292f96adf7afc570fbf96673bf0e99ab2a5ed41ee490d182eb
8f32910b-4852-412a-bc7c-07caaa1a9790 22660a8178a69f1b4d0f9cbdc2833bbfc626df992c2ee8d2e1e7d12b60e943c9
8f694748-5621-42d0-8596-c907f8c13218 f549e98b4ebc03aeb80919bca1a2fedf0511106d96a9ace05c95addcacbd4613
8f9d84f4-2529-4ac6-8a2c-99ad9a285397 b8bcd40a800c8ee166ee7dbf2b7efc12e455d889e2536d9642b06432823bbc63
9046ee73-70d3-4427-9559-9a5c77ce722d afe621f33228428855befa2cf2b1ff49e2f2366f67f978ce3f92bdc353b35536
907416db-cdf2-4ce9-9b05-435d38d3ea5b 64317a07174e27ba5b384dc730904c8a8eff5d0ad4a28acf45d24047112b3e9c
90f62828-f715-468a-904c-580653b16abe a0164f1d376ecdc1c37f1608bc0003d4224a6ce60a2936ec871865f99c787ced
90fc3d93-1338-47f9-98ee-3974c65a38c7 28e49bba54f1c2c45e26ae1cef3991ef529acb3d8faaa02aebadf8bc9ba48bd5
9167ad63-fa4a-4886-b32c-de5298bbf89f 54dbad7d86a3a8ae3826417f1bc5664264c747caf7f4beb18b6ff4072c59d5db
91710095-53cc-4cc9-8ad5-507c28e142be 4a94454a5c8990fcc6c6a67511ab2b38345c94a2cc6abc85f97415ff3eee1e8b
9179794f-6c53-4865-856b-185d47c624d4 aea98d8073a1b9525a44e45a9e19c0ab7b5e93f37126ae60a62082d30dd404ef
91bb1ab2-4705-424e-a0bc-c1ad561d5296 8bb1f2a551dd1aac4b2da8e1ce0abca14333a1d6e237671b6f127a0fea3cb8de
91cd25e0-c151-4733-92e9-1d21f946e8b5 e465ef069adff8d06714c5182379043222f271e9f12928d8fc3f00483c1919f7
920f09fc-95bf-4cbc-9137-bafecc83ab63 d5b8f2c45debe20f46fe0b0fca9c380666730880e1c600613601f574cd0893ca
9247ef49-f614-409b-bf05-af7f4cbc9bf9 5ce6f2cbdea0b1314a79e45836374dd5e8ea293b891e271d43e692f0fe86e3f1
92b9a4c6-fe56-4c3d-8265-c9aa2d02ffc5 cae2f04d352ba369ea6e746c37fb4a9c62c6481761cacef1770faf9aae87e024
92c61e14-11a2-4a26-bce5-fb8d3caeb029 af28d654679ce68ae6c50176c0b93810f3b7395db796c04e3e82c06f8ae10941
92c933f2-7a12-4267-b492-a1b0c0986abb 322ec8e025e5235757220a34b9f92fefdaca1580261dc0ed0a80299567642959
9347a0ec-1f8d-499e-b825-2567464a1085 d294b8718f3a0dd7925cd327a0013e957feb1d974fe33d8472929e79bb27c2fa
93a78777-0960-462e-b6ba-9be0d6aa16a4 039a5b9bb393f6016e83bd3c9febfc7030200ad9e7abb6a6a6ab7bb20ab2ae35
93c556ec-4654-4122-975f-840a8941af02 81875ab40ba4f4b091b3522494c5cb8668026b63d57807381dcb4368c5d8f3f9
93db709f-0f8a-4b46-8d65-7dac9c2bd1bc 5834b56c34b4787859f822406dd462b6d879c639e9885f792dfea05826847a0d
93f6b5e4-1b33-4cef-8486-84307c70d8db 6afe79a927658d776f39bfa00f292a0f0deefa44a80a123c730994670e294c07
94e7b9cf-1d5a-4301-aef7-db3c54eec0db e2bdb7f2041e407b76cb144a207ee2de4be45c64f5fe4e4a8ee71a51c38ff06b
94f21c33-8dfc-4656-872f-888df8ddcfcc ebb53eb3cf4d9ea526b8e5f3d57143fe243e062699d652d782e4c7bef73daead
956a9136-40b2-4555-b45f-69e0c1f0dddf 6ae38c2181e629ce59508efba8d62a3efc7a2b9c7a52614fd7669fb20f2b29b4
95708403-50b3-49cd-8fd7-e22739d93ff9 ee42503fc56192baa94913fe7f400c28e9fd6e062440efec88bea12c33b4a1b3
95afab8e-dfa8-4b26-b430-00009264dff2 d6877ad23b0582deb0c2ef40bbbe8fcfec8fb9ced8881692cd2d44c5476c55ee
970c20d8-778c-4e94-98a2-b7020f27eec9 fc7ae3f370dc55183c92dd3c9ff6a51095627eadaaadcaea762fe4910b8febc9
971e4e4a-ab68-4720-b141-be927b792c2d 536c0dee07a69ce5539e2d6bf91ed6ca88ea52a35afd8331dbfa9ffe987b6925
972c1707-e5c7-4312-adad-14ac56f26352 4f4b321fb76ae4eb0a65df0e532dd4095f03fa79bc3cb1d6df496536a50744b7
97d0ef83-a4ec-4488-8e5c-1fee2598b914 f8b2695293fa5b1ea3df0089d54ebb44d5563ddd953c3e6de0f0dc41bffef2b3
98e4fcd8-64e1-4857-9bde-bb468aea987c 9b4d4079f049cd19641ae03b8a472454efaad5896ea7bea31aa813165f452fa7
99ede37d-d686-4552-8709-267a51fdb8c3 da7203b12811e60247e98a0b0dc7031257516f0c3992c4c9ad325ec0af6b0e0a
9a488d6a-841d-4f05-b58a-a8642d9ac695 330a827bafd191f1f75ec67df809324104e8838e8d7aa79a2d0701aa7d36f5d2
9a49eeed-b620-42d9-925f-896a26f9dc36 0968f77a9565e8cc82f1c60fa5ec89008bcf5f7bcb11c54d2b048889adac665b
9a78f82c-b633-47c5-b29f-df64c9642745 7f30da2422a67fdb946f668e92b75dcc1e6fc083aad2aceda1821c8b4754940b
9ad285f4-f6c2-4e7d-b767-b33945baa42f 610c19fbf72f0d4103ba2d23937a608e41bd46fd5cb924a768dc4fe4dc9f7581
9aed4f10-73da-455c-ba24-49f7c4350a8a 124058634c5456542150732aaccbb454ccad2673893f8e89359edf4505ce1245
9bcfcb8a-6472-4f02-a36e-ec3251e914c4 373062352634f797cf8a7e5f5a4c7b57123a392355390fc72b5eee728367cd3f
9c10bd70-ac9d-44dc-a173-90da394385ea 9dbfa075d5d12f24c1e50f5ad17d0a5930960ce61c76766c6032582857fc4e16
9c720cfa-caab-4135-8482-388886a9e3e0 241050f437f309235658521ebb3669996f6985818769f95ac60bb9cd1ace6e85
9ca2a41b-c114-4a51-9a0b-000f59f9d910 7f7d5d2c294a9f57480952b30e1817f1e84040e991a8ac302dbc5717ce56db6c
9cb8fc13-60b4-494b-a2b0-a29eac7f4e45 bd619b3cb3543210ab9445a9dc2a3bcab0dbe3633632c2eac49d8c2b96c541ff
9d4567f8-1289-4f44-a440-f7ef3235c89d 5504df8a4969094dc061e2e0f70bf64eb7379c154a238305134c3b02e6d76b69
9d674adc-4beb-4fd9-a610-9758a2657690 625231601520ff82c29ea4ed9164be82fcb971cab180c5996b7d0309ed7551ab
9da434a8-3160-4c55-971b-bb55a0fd4418 93a44e49a115939e09ce7716dfa9494eb191ee9ec2732b2807f9116ffe99a01d
9dac3be0-b492-4f15-96d5-dd8e10bac5fc 0cfd4e8d613ccb566b9b5042ff54fa70c619f2c28626a00f793815e2795debeb
9e4557eb-9de1-4077-9125-51cdd542ff47 469f1b3a537fd5e48c5812c5aabcecb206038af429fb80ee7e290c110f84d25a
9e7927cf-d0b9-4b4e-ba81-bacdb462bbf9 5eb0978bee420eea82d8099c51cfd37afe38a47bdd402072e0088e3078d2e68f
9eae7c24-2e52-49a1-aedb-490dfa110386 2a7ea2cebcfdeddba23530b5320a41dd90a9269c4fea216cdb83397682b9caf3
9ec1df80-9efd-42fd-a48b-2cfb1f27d58d 0d481dab4c344f1127459c8fa82d5c65242e9c0190c0b85e5aad141656773b90
9ecdbe59-ad8e-4675-8ae9-d29c569fccd9 c5239f4acaae443ae8ba4f6fb2fd25c09f8a0759de635df252be45fea69ef1d5
9ed98710-b4cd-46e2-becc-68dc5a5a2d12 4c2e4967ec6e55bc4c841510cb2801b3a92aa8639bb89ab51d1ca8a7a92c40bd
9f42b66f-a214-4345-9797-8fdb3c1ed223 ed572cf5c52060488057ed0aad8927cf0b1c631a25e167598349514b6aeb3e2a
a0939d65-1375-405a-8744-a106cfbf4f4b ed8ebaac42a1fe3fc6d479774504c3f6e6bbd35172f91ab83bed8db1dcc3a2ff
a0fcff0b-5d80-4ba8-8c2d-c45f77360b94 789c7ebb544b19a7806bd9b6ffe25e4e485f74405fc6204ebbb30848af7b0fa4
a16876d4-7be3-4cbe-8b26-988878a26769 44e8b931b70d127d6fda201ab1080a9a12378dd73fbe66e6097cb7338ec41419
a19ab530-887c-4812-aea2-7128709f75d4 f54d78e0b5fd439d7d626c3b3bc2df3371d4c5dc586318255dc974eee70fc335
a23e1706-f438-4b31-88f8-d96e11665c0e 75aad8de0e0164e1dc78237a2461d303e6cdd3cd67d2c069263d3a00c9ceeff8
a30316d3-ff27-4e04-8b2b-645a7e1fe12c dd98347c95204640f4780fbf02245bc0f6fe53cd27b5800334f2497a6ce378a9
a32e57a6-4291-41cd-b63a-2b82805741f6 540d75afef310d5d08409fe903b1b88c25a76fdf40478da2935b5147229ef7b1
a374a5bb-556b-4a53-a036-436285132bfe 1f5868b6192ba7a313329ed7f633f002324bd0d7b33a9fc9689f54869a0375e0
a37efa00-3ce7-4ac1-890e-5677c4df7054 458964acd4d61e82d78e2266ba3e836d2c358f40440f4953313741164cb26d43
a3f775b5-1725-416b-8f4f-a1866cec2930 d2193dbffd5b96df1c171a26673eb68f4acb9224836f73863e3790f35213fa87
a42aaf95-eec7-4529-8d37-7df86eabf375 04937ac2f7903a0049f8da6d200d210a223f7c2e78c2d6007ff3e1628a40ad09
a451f871-c381-4f53-9e57-f051a6757376 97f1f826fa6f4fc46eccac672fa6f2b49360cda51574b9b8bfa8d58159753833
a4bf1d10-a2f8-4fb5-8a98-30d577a52684 bcd1768deec4d62af13d9707f5b47c68b9e27ad85b5e913f20c37e87e3e952a1
a5760195-cd7b-4815-adb8-ed114f39c153 a2402e49e86cd5c9698ee0d16bc921701f989c3df96d2f1bc9fe4e211ff910cc
a6528a14-f218-4e6a-9e73-e68f66ba2e0d 4ea9612b7fa29263ba4443c9eb25e56b897e651b7144bd1069c0fe05c634b657
a66183bb-bf70-4fa5-b75c-1371a77910b7 fd52147517d1ea7cb67421a312936194117b7c5308000a69abc2c9da680bc60d
a696a9e0-af90-4883-82d6-439e8d0aaa45 e002ab521bd17dd34014b8818675ac0a4596836b0c1aa9875675579f2932e452
a6eab8ab-4171-4b5f-9edf-0361c8d5cb76 61c3f4e22693a7825336405bfcc8122f475feaddc97a1783941e09bb5ffe4f42
a71cba80-8236-43a0-b2ce-b36b2e44d37e 06424fa492ec3e4a3fe84c1a64d15784617d44c1f3d59c8c0b0acfb39f4571bc
a79db585-d689-43f3-ba66-5f6ada85a149 af25b2b581e808752c84f3b2dedd4eb040278993a50afbb2660b3e774efa4ee4
a7a8e9bf-e14c-4b75-9237-0a454a49dc43 bbf229fb237f7ab61e12aaa8b2c847f488437430afa782a98500df5389508e62
a81d316c-f544-45e8-88f8-58dffe74415b de39ebd679d3be8e853f1b13d9c469437726a2cd2a319eeca4b1d1abdff6e2f0
a8e9eed3-7b23-45cb-99e5-d45ed9a22bde ab254a4ab9efe752550acf0ff0a5f4c7a5103840d58126a4fdf467fbe0267dd4
a8f9b75d-4e3d-4ffc-86d8-2fc16cf43265 e6aeec19481bb2ecdb00caf5b07490ab66b5faee83ced2d41035b59d2afcb170
a9db64ec-c61a-4dce-97b2-5824c871f2e6 daefb909b8edb062ff2ca3c52d0c847c20bf61970bcaa4f3ab0297f877891c8d
aaa59946-0f08-425b-bd4c-99e35c04edb0 666fccfe7ed70212f21c8199e1f7857b2ba6e05534d79c5a7fde589f20418cf1
aabc95fa-0aab-44d8-8da2-21aba677a936 c6ecf606fdb9568a1e62c9d6b1960e706bf5a8643eb6435f37938b11a67567a4
ab65e31e-d0ed-4c90-a336-077196834aa2 20519377b1268651d9916cf662cbf99044610ef3a744c95a2b8af5b048ba03e6
ab664b3b-c218-45b1-b1c6-c172c7e62ff6 2c310bd969b86fcb347f02a6ad68273f5368490173ba901d6b5e2569f9d8f1de
ab8aa208-f1f2-4c67-b335-cef2a4dbed5a b33ceb78906e9defbf1e6e3bcbdfa4041dae7fb1cab3d387005b5c72366c2649
abdffc0f-5621-4882-9555-98feceed5ec1 137e079e174e6403a624a8d05004d4eee6f24c40cd1779c4a8afb380449b4478
acf49cae-89f8-407d-8d6c-8201617ca00b 8c7eac0f6ee52633f63ad8f7028b3db01395fa8f2c85c78392f27ccb8b2ec83b
ad1e2b85-a649-4054-8f2a-11f23ebb94f5 962abc44eda641fd80ee67d5b5dc93843fef83f3b69266114fbf904fb66622dd
ad379f12-2716-4e6d-acec-adb15bf79534 e6e60e8ce777e3d61fa934149f6de4b22fb07de4dca6b3d1b64f95d74d96e02e
ad6a9014-3997-42d5-9fb2-afa2ae3d1d85 898e359cc118fc0de1c2f3cf1d06a770cf6a04dc75fa533de64f6320f646bc64
ade6659d-3120-40a9-ae5e-1adfc5ce5468 a0389ca7043dd323ec5a1f32e79e5bb2477a0eb528d67bf9ab935d6e78415703
ae243c62-9a7f-4a97-bfe1-25c3f032948c 557d617581bbe3beff0fb3912b25cbb94ee34d01c0f59cc6ecc3e07d563748e5
ae716750-0393-4390-a734-5aee3083dc0f 762ba7e6bbc194db3ee2d1816860e2dd3555d43b3698c7d8d7c98d6d189fc6e9
aefb44af-e1d6-4fa4-8ca7-6788e1932d27 ee3c36bcab3935808bf3a6fc1fe2c3d5f24abf756a6e919925499232747c5820
af5b4ba3-5264-4694-b81c-6a4aa247e3f6 ff4060b3b3d9a60f8be310dbc149ff865b7129a426070b6c64cbf04e31c856f5
b1f861db-902d-483f-a62f-0f51b1ce5fa4 c84e7ad2e7568755e8a9b00ba6982c16f6916410c2ba4a4cfa07192a1613d364
b2663336-add1-4e69-9c49-7b7526037d7a 37e5871723118ce1e2eac033cf61a07a5d6d760ca00d3c3ba3deb1b98a9eb01c
b2af6768-3587-450c-9bcf-6210e27b4f8d 7723ca63e933f4b7c94f3593086621be1e8a9de3f54fa1120c0785ce88c4ef89
b2f65fab-0568-44e6-9f71-5b536f691cbe d8e1dac1296960590e0a0110565784085afc59fd03ca8b4d2ce6dc2a5b278011
b368189d-ef97-4783-94a3-984c15d4b272 72b539e7378a299566ad3eef460298fa3fa258bcfa84049e7b1afba7da7ad06d
b3e9064c-fea0-448c-b9a7-2a93572b8fbc 34ae16462b974520e02bcd24a391af0375babeb4d67f5caeba6fc5fa9db326f3
b3fbb3f9-16cb-4539-8d02-4f5648314821 b33e1cb173490e7dbfc32459082bf03d38ff1f436acef62b1c732b0ee2071567
b497be5a-82da-49fb-993c-bc128b97114b ce24881db2299b6a390bdf5ddf3021fea7525f6215e3d1be3c01b6e549cb39da
b5a7f997-3224-46bf-81a5-7e86fff00175 f4107b211789e74db77b955fa93be5ea2dae2c8b939d48770d70b0a2a86f2de7
b67fb711-fda5-4780-8801-ebca169f3f31 74daad6bd30c15b19f26e2853c2ebae776dec2c2239e3eb82a5a3b4c31bd272e
b69c06f3-fced-46da-bedd-d162492d0870 fd9d741c52193ee67c55e4672f503c444aae5db7830caf4e92bd18f008950d2f
b6a360af-e7f1-4a0d-8e7b-b63893cf53a9 1d443c29ac2aa76dca7b381d600ade9f66772a851fc017b5eea68fe2685498af
b7b5d4db-4ef9-49ad-b813-34d910b925c9 c0bf278f68d8a4e459b3256e2f93bb9a17eaa2ab12a4301521bd32ab0f63ce86
b8c9ad85-773a-46e5-949f-173494c5b369 e8e5d13df235d5a23a4710c917f6ef1249d78d7100eb51c0c443d47f626fe644
b9ecd75e-6a8f-4c2d-9fa3-5b1e70fb07d3 cb960b899535c4f63932fba0324c074731ec41230431b04ddb39be2796d97eb4
b9fdffd9-dd29-47e6-909d-d4bbdb0eb38c 50a2204d7a9375ddfc9051e6421129d160a34c88bdb1294d51c084d736f1289b
ba7fefa9-a423-47a1-a56b-62c193e6e76f 7241071eda813528536d2dc2c01d6ba63b2fdd38fd4cef562cdfdfb0c4247161
bb6b665f-c5f3-477b-a61a-2dd52c9a53a0 9c0dbd87f0a4882d50cb59382ef86b9629669d94cd02928d3089e7fe1d8c4e49
bbae8f94-8779-4f44-b5cc-8aaeb2b5fe30 848d11fe849e615f4dde614394bc9a7235b29afc3ac6027633dbd36ef7e84faa
bc411139-8e1d-4949-baaf-ddcce8e94729 dc185c2dfe560581658769e307d213badb8c57e36e8ffc8fa3a0c75d55ac6429
bc9b4832-9e1a-41f6-8839-46b6cc19571e 7187db3833deaab3498418682a876cff5338d2097b6086d0c0ea0b292a334d15
bca6178a-a6fa-47a6-b764-d0e7984c57a6 160bc0571226b2ac38ef67ebee3570a7fa31432677f0486cb76544a70e9f603e
bce9e8e3-e835-4759-aa1c-3c006b544b6f 60b90a5d860bc7b18f8aa496484687f8d4c4dc8f63e446aef180a7e0bef6c6ac
bd059a87-e706-49f2-87e4-bc3d98b6dd7e 7410a9cfaf58d6a2b80018a5606d41e1bd2ac81366f4c78e9afda10ea8f7cb32
bd5bcb15-ac24-4e8f-a0c5-c368475fcb4f 722ccaf959d0dac73bcd01b322b8f872d09ad4680c278c56cc7c4d031f23bd81
bd95df17-44ef-4ca1-b31e-cdffd9a90468 98e0a0533a3236c370b48c00eb97b9499e465d7af6ee618415d5e59566ea2408
bdb6e996-10b0-4ddf-8025-62a2d832338f 1ef9150552433b669f70ed593aa8d7437c1c2ae8ab20d5724b9e85cdd37eeaf8
bdc7ef5c-7265-472c-a534-83db3cbd0d4f 386542a46dedfa545ea345f6969efdd415899c707bde5eb55bf0bac08a254dd7
bdebf6cf-ff54-4df5-8c7e-15a0103beb8c 05994b71afd0f99dcc8a5366013aecae785ec0050a5d92b0bfa37b16e1efd7cc
be646a24-9879-4454-9da5-669082e75184 54075ef397faa0ee91ccef6b38903baacadbfe235753aac2776642cc601b2b4f
beb99219-a986-4a5c-a3fe-7ff29c11e281 801ce47a7d466df5cef5cfded67a5eb63dd810f2057fad9405882cb5df427cec
bf01f394-b98e-4af3-b6a8-ed743fc2a0bb a993bfb1d109944a2eba7d8d4f0ef7268f4b2b48222f6b9d2b38206850a8eac7
bf348b45-cdf9-4daf-b1e5-4a1c826f9b79 bb3c997ead83d6fefefdd6af5810777a6ead8f11e1286fd340ec8386c39ef4fa
bf77a15a-928d-461b-8fc3-69087f06c5ad b46bfd7de67772b7c9cc69e579eedb3366c544880ecc723c9e87349169dfb24d
bf9ece56-1027-4479-8232-616d32381f4a b733082c60db09b076e3a516398da3057f191c8dc4aa0cac52d6e7528b0c75ea
bfe550bb-8d2b-4e50-8fef-ff34701eaf8f bdd5108e4ec7af4ea1e3a88ac9dd0b8973398d8bfa7c02bf193aa42ba73faa31
c1161c15-646e-423c-8336-91b853352ecb b039d405b2802e16a93b233f74630141c8fb6ec9a13875b9925bdd1e2a7956b6
c15da46b-a077-43c2-bbba-646fd7e247e7 fe3aa417bd3e056123383776cbc98c984ddbbde6c252a3d6dd7e8b9442e2b7de
c172a222-fae2-4cb2-ae3d-71554de4372e f553f312a33c3bf3cd551b656639a9fb6c4b1eaf8f78457f577b083a6ca596a0
c1838f05-5fd1-44d7-8cf3-aa0a5a9b4f44 48c111fd4d524f8bd37746cd217f467d1649da4bb661e40669052c49869667a4
c198a98d-d441-4527-bd7d-429a06421599 9a2db1b333747b762a5239e225eb5428914053223fff636a7c24e9d9dc4bd200
c20562c1-dc4a-45ab-831f-6ad4f85f9a56 9cd8c2a51e68cb62ff8c225c5ed2995776338f767fd76e4bb84acfc331d71690
c30c6650-ba9a-48be-a392-7d15e3f1147b 08422f614f5cc24fcb45e0d24f58329640e4a8558a18e54e416b480411b656a6
c3141c72-d328-40e3-bfd1-ceb673dbb56e 007c3a5264b86171d5128b2c55f3500ed422b9cf5a9b5fee5320bbb069ce1454
c4444986-0971-4fcb-8bd3-e6ed180c8925 e63fc77624abd70ae64e85b1dcdd5a48af9c141f8692a59cbe047fb1dcd4b63c
c54048fa-ffae-4b28-b873-4cf83fab6c91 cc2614b194b02e08266a855a9733f845854c1a1dc1e25e85da26f28e6e441134
c6690553-dfe8-4c28-8aab-a5a2c389ebbf 3cb5173d713127f3e8d64c6af5f5fe27c5b80194312d50a14e08d7f373b54f45
c672c6c3-4a33-48c7-9d80-0a8a194ed683 9d5b565d03326e999da1b3bb2c398ca52319209b1f68776f926a4db0c227265b
c72d0ccc-8003-4800-a73d-7dc2ec51e99c 038496a89713a054eb63c06f2aa435a6aee9083827711127ea4c69caf3e354fa
c7553c90-0bec-4454-9e57-113b89c19bd0 283d8de5b1ea5391017b4774c9af396e15d10d4e4b280964c2df49d20b45e1ce
c7eec9ec-d097-417a-b2ca-9c91c48e4614 0019c114ae1e6bc0f16e12993496d18aa2695f78ca737629cb2d14693ef50853
c80873ab-5007-4dbf-b8d9-9957cdefad5a 3e16ddb4ceba0e13a1a9a2a06b424b5861b39361221564ec6789ade2018363c4
c8293e21-60b1-41a5-9d85-5eed764c3065 4057b24e34c70945100569e615a98fd26eeb446fe7140fdfeeaa66415c3380fe
c844fc32-8f3e-439b-a857-78f38d5ed932 786ef196c2bdc57ada864d9fabc9eaab7e13be5f868049e99b8726217d8ac7a9
c8cbba73-98ef-4fcb-95c6-0da8a816057d ce43e632f0fe546ea0b276a6911325445a628d5a216cb46347c5b9292ea1e2c3
c8d076fa-aa65-4c2a-8efb-f1901dc6d10e 4eb57ba9ef8079ce5e233cf68e4a1d61d2066cba1efa2feb823ebc9279efc40d
c92ccacd-9f0d-46ba-aaeb-ca9790f120ac 29ad22836c29eb0402451fd20a727d8b6227fb5dfc26db0dffd7553864fc2117
ca130fb9-91c7-4f8e-9a20-00c7bfefe871 bb76d72c25e8b896423555ac0ee951053a17bc291f20f23a61c4072225e1f3d3
ca4dd7ab-baf9-4dc7-bb28-b053d334877b 80bab7b381cac933a89206c82ee53d0ad7d9dbf3e3076e5917fb61d5556eb1b9
ca515988-5304-45df-bdc3-1d30dc47b731 27f340f1c18a15161500172c8292a70619ccb3aea4d712351f88721a06a3e436
cabb5360-3541-4e56-ac18-daf24edeb6da c858458c870504fc55ac3ec99db458d239da407e152d251879d6b33ef0a9f97a
cae2856e-d60f-49f4-b60e-e4d976f888dc f07ccb3dfb8aeae7e208bc09f63b2d1904343d89827cd0970318909e1720cde7
caf23e59-f13b-4255-98ee-d3dd9e0934ec 3be09e98824b346b7e1bbfcc46e56c12389b390c297b913e107b671b51218ebc
cb5515c8-193f-4e70-889c-eb5b0ddf83c9 c6a78917adbb527bd820c60575197d2910064fff53960b3d3153cfdba419643f
cc42b30a-c79a-48a4-be28-1bcaaab86829 536c8918d92b70264bff5d19d3ff11148a5928ba63924f037a49c3fe78d45e9d
cc6fd834-65aa-47ca-b818-a55b2351edb4 d7ea09b3b2888bb0976844b3f2f4d3511b37ef01505fee8f1897ae3d108bd0b5
cc97128f-c9c3-4181-b70b-2007a6b7e20b f738ced6a0cbaed72f5346dd7a6db62d2350b48d56914946d9c17d7095c591aa
cc98bd29-d39b-4e3f-a027-f0ad36d5b007 c1362c7400cb051a52dae20b1008a645d8f6d79e8daf5cd28460b337a18ab60d
ccf003d3-3768-4c33-a203-c8eaedeba7c4 add4f9a4f9ed396b7f93e393f15d42606c53ed760a8f4f1c32c320b16b36ec71
ccf5193b-6f6a-4902-942a-6eade6f896d1 22b6a257c55c010d0eead7fa06da14bacaf93e8bf224c81f038fa9edff52aced
cd7fc46c-b5df-48b9-a617-8cb482cb5ca8 1531983ee6d8fd698031df52f48fa785e07c5fb8667f2ce4472e6216582ae2c1
cd804950-0e56-467d-9953-82557dbd1b1e 662f1c5a0d3b111f211ca5f1073270db6d09292732fe5c10cba8f8af5b98ba19
cda05d9e-cb5f-45aa-aa80-07da13c66717 a4cf834673989232440a2c2225a71b9b713b931a442c5b5632b7c3d1f220688c
cda9db46-b670-4b2f-885a-e38caf40db2d 7ad8ae9d68633027a02de836418a9c929a943f7849289b61938a0103c8a5fbc8
cdb0330d-0900-4fef-8391-fb3263c39765 91fdce57ffc14e4604c61ac8e1208a1409e7be91ca9c704540fbd5aac2a51c06
ce69b228-8d4e-4d8d-8cdc-ba2855aa66c2 ed9cf716fbd96f5c717e7414bc8ccea2bc8edfa84e528c4d06c347f5985354bd
cf32ae13-a005-428f-935b-284a0b59077a f084d4627b0f8b20d93b1690bc35068af861d8d5c95e4d619219d57d2389e7df
cf68f12b-4b6c-4874-bb8d-7c574b13f81c 99c4d1efffbb4cfbe26675985a4997264d94be770dd83f27d439dfeba2d6e5b3
cf6931c1-2b04-40f7-896d-80082dd6c049 7de69054ff6d28ed48da6b5b20ceed6fc4f61dca2fd7323dea3920adefe1d7a3
cf88eba4-9c06-4955-aa93-c442db035a07 3143e07d3df740870e911000742d9438021a5e194b10c6add4e9eb483bfced69
cf9292e6-9e48-4123-a9b2-cc2b6fc9aa36 a8377ee82f5908f2cb8c90cf6aab056c4e621531629833a0121dd9c342201b6e
cfa9cca2-c093-4233-aa90-044d80430f0a fbb4efd4d245b312321f1b53f22b64097afca7a99f301acf65abec20a710282c
cfc339c3-1fe0-4f56-b842-0d0d40146bc3 a23c040acac5b1d8d6deccb028b6b42136a85933d8036a0f219219b9c54ada2e
cfc8c631-3df0-4fd7-a67a-264a58770704 c4a0fd6c4b99336789cc5062cd45a3a8f96bbb1ef375029eee5d6868eb4f2f6d
d0253c50-8c54-4c9d-990f-69098f88e382 cf92bcd856b4a6cacdf89e797bd472776e789660709629e66b8eef11692c0249
d02694f4-7f58-4909-8cf2-ca0ad6aa95de 3b04c70f01a4575cac1b729f3c7b6b89251d322aa01afd450de363971f7dad8b
d053e5ba-5c38-478f-b757-4f43c4b93be2 2c8eebf46a4e8908b19ae603fc3fcb6cb9194e74e247d17fd6f296da601c8e18
d0c47e60-932f-4783-bd2e-23a13e3a8171 c465d10477082dc8d05e89c962b46c6635a6699e2f91b5289453064e50612d73
d0d0997a-076e-469d-a7ae-877119f4aa22 b32481c75ecd2d155f701aa278a5be4b530257119855ca0964eba9f95983fd51
d18a8a0f-de7b-4164-9053-d9aa7c6e8643 73c86bd0cec07846c9e5abf8eb7b9bc7001fda4e33b5cc5902e9dd8ca503b9d5
d1cc0e9f-1ae2-42a0-9c21-0ca5ed3e5482 c473bd2caa05f11617a05c2a9986ee9df7ad3f137daa5aa300649a0b15cc2ce0
d1ceb0f0-3ba6-48f2-8f5e-fcb9fbac515b 72cf21d617a977b9c61103dc19dbca2be67943284ef349acd03b713f58d9ff46
d252603b-bc38-4d5f-9402-46ef60abde8e 3550cc2d39e8b29dea20806c261ea79d463cfa1ee87ca18371a9338374b81b53
d48821ca-8a94-4ccf-8292-afabf08b3e08 6ccc6011161a2ae8bca098b6d1c0fa28d9d81b22d7b6b3026dbb12c3a489b20f
d53301a3-9ecf-4c3f-8622-cafb73bf5629 4d46fce46efaac0dff8b1697cb6031102787c72188655395916d18898afa161a
d55f4be0-1896-420e-896e-d9ff827eec35 22d1ae2c4006621f2b07202625296bbe9ede9d634241fee740190448b3149ab1
d57bf2bb-9785-4256-a5ee-55e6cdff1edc 388a7e747b5848da4068985abb8b42a53f06fc2f374b294ef86baff85292f711
d57c16be-a6bb-4aed-b6c4-3483c6dbd670 77fd5e2735c648c0814e92880cd7a42d83417788c48c4feab79048898a762d3d
d5d6131e-537d-41ac-bbcb-1be24aa3e25e 6ca21b61606d0d861ad0c02a00bd3422eef210f5ee10a9c5b1da033968f66abe
d6901ac0-b3bf-48a8-aa2f-7a9c421083c2 3d8fd282cb6d5202a4705c22b42d2b6a2f1b8654bea03fe5ef03a885c1511e80
d691840a-2af5-4c1b-bb72-f83b7dddb0dd 1d6f5a9c5f5654e6a4f2342f67e27e5a185c3461ec0f65a56ac20e65c7270cd1
d7f22f19-7b63-424e-8ac9-1c6788641cf0 3c1516e71aa210fef8bb2ff8be5e8a7636c7c5ecb56a72dd2aaee1c2b090684f
d81d1fcf-7c6c-4e52-b73f-80b1bbccdf50 ca042b07d4f846c63de906e038c9626243361414be84381c40ef5523c116d703
d8c4ed90-cafb-46de-abff-07103a655c08 fae34c2394535d338d35de212525a2ed7123bb813902a086f3d25deeaf88dc14
d8cbec62-0775-4a1c-826f-43990c2a0658 169c49137e7686cccad751ac831d340bd82481c69ad57963a2e8e296ccfa2d4e
d8ccc6f3-dd5c-4a3d-be7e-494947e703b9 5beb0908e403d8567868df011cba09b9a8d4891935881d8eec2fc32fe8fcc9be
d9906221-e7fa-4411-98fc-bf97abe74df0 a1ca2df2222630158ec4f7eb37e9ca2bcb132837883d2953f1fc46c44d9fc446
d9a86831-a76b-48ff-a39e-f60c77877a77 2bfe128a711e41ecd1e37b5cc62b8691553bd0911a8e8f14ab3b71c800c467c5
db2f7e06-965d-4460-9ed9-9805102ab7ef 82ae5f1ea8e0245dcfa6d18c4853a88d52c535c28bc81bb11ab3d3ab45f521bd
dd53a9ed-ab12-4100-b64e-6d2fb03efd36 df824fff9ea74d9a7ce55ce70860fb7597bed5f05707e396a1e82d3e875d2d4f
dd6830dc-133f-49bd-9404-ef1dd5bd2e5d 1518f7a65d639443be6698461569a5570994633a8ab6b6b14ff24b38e4417390
de699167-634f-4e1c-b881-1dfd01e33cb8 a3972fd2e6cbcc0db4cb174324e31fc1ce94783b425e77eb5706915074a461e0
de773be5-b900-40eb-ae70-5ece2ef3809a 5ba9f0a50e30904bb92445415470b6b350d39a884dbc85ef9902c96386cf185e
de84a1ea-72d3-4ecd-85b8-dad0338bc906 96b09c514e5a1776de5d83a00824b6ca864bb52d5287637a76615482d7be5574
df65cec8-913e-4f62-b190-f15f6c512a2e add02bca27bfe606c5bc8269f2329ee6e1b9c815d1c33b85542f0bec85ff4abb
dfe68b5b-bca7-4ab8-a6a2-612f17115cc0 bdf71f2e7a4872fcd892265970b5667dd53d404c8cdc03176cb13d47ba3e4937
e0494b46-6039-4a9e-9bec-8f820bb35364 eeba69b4b8a513ea99b4eff884d7d034eb0e8640958bf913407227f2013e8417
e1027f68-32ad-46c9-8cb4-6c0c0923a1ad 1bebe578a3566a478e51273ad886e94a1a4df4938dca3b5d4989f2ba957dddc4
e11b4e8f-bf46-4f34-b118-d1ab81f8eb1a f000dc4ed5fc6b75406f246e00fa4edf12fb459dcbed56402be2762fbe76d9e3
e1bdf6c3-dd9a-46da-8511-2e2159b555ff 5fa98a62aaa1abe93d46c9c27c8c3881430962265158be748bc5c122393a8d88
e1d6c556-087f-4a90-a109-b4573d67c518 4a2e95bae0d76054d35a05d498266982d279ec971b45e32f5853ebf174c11d2e
e2c21e19-05d7-4642-813c-8dd77826757d 512377552eb03bc1f3c46eaa12452dac89c9f66f42944c0724d03650843beb71
e2f1ac0d-e6e6-43f9-903e-1c886ccb4d1b 9406f5f4a42e16de8c28cf634b2afa364e597712859fd91ce7a1a615dca5d88c
e4434200-5c5f-4105-836c-b24359420dc1 a6abf75cc39d26b4199cfd5fbe90c0f82f3d8cc911c151c6d906c782d1970d66
e4550535-8ee5-43fb-9024-de9bcc12f705 7c4e8362a90b0539f94259e0af620d7cbf4a67df8a26fc5d5cb7c32c932d0076
e5bacf42-0b6d-47c6-9b6d-a28a9ef2071b 0fbb9e002e9f109c537c35d129fa6104bd820d16fda36455224dc4123f16d3b7
e5ddc352-182f-43b8-896c-a6c60e94ac38 d3a9174e02d3d15968634f263849f4f0c8fe7d61a8387d9d793938e1bbdc7d12
e5ea4359-19eb-4d3d-8d8f-bfd54a4f6840 4964dc291c4fe10c0bba8db977ed1b8b99f6e0b459bd2c9d942a52e1cf67de7b
e617e547-bc97-4d97-847b-9d510a104134 800319401c050bbe18175f078c8fe88a6a37e9a0574fefc30cc1bdc11911d0e3
e6c9fa01-d7ff-4079-abfd-2791ae39d3f9 6745b5f9ace246e880eedb48a07da06dbeb0f1d43409cbd2d787c47ff551fc66
e703731f-731a-4e9f-8784-81aa4c742083 9789158f5761e68c2a5a9f626d77752b490b87f0d89231ce55ba79baa0557ce4
e7642f06-e368-4cfd-8c04-58423d45a7c6 47e7a08e8ff6dbfd6b56f2e12aff256092cb3eef23a85c46de0317444db67e64
e7a681bd-25aa-49c0-b3e2-6fb2939d767d 5a5ea835089b62f3bcef00069d3a036c6eceac9ea7bd38c0c70eae3507a4c96d
e84d6860-6270-4c49-a87d-276b1884b2fa 4e13738334d3139d3a78ef838ef3c8c0289cef1238ad1353c73eefab32d9753f
e85e54fa-7a32-4760-8544-41c5e3ae73e7 566d5a2f58b65fa57e0d4f78c86e59217729af0bc751abd3dc041eb83794cd84
e8f7a3a9-0f09-457b-bddb-7b2a970c8240 7d068748c083f858b9590e0bfa74e2a67ca6f1974b6871946c043c7308692b8d
e9c2741e-af2b-4624-9b20-eff293ccbc1b f01a069569018c3401410615db2395cb936dfcf306c3be0f63204e02e573b1f0
ea3c1fb3-a6e8-490a-bc93-b326d353e88d 74e1339a5140e2ab026f38a2110de9c5e7cc786056604177ec776c76b1ac1833
eb51850c-08ec-4733-966f-0fe8ec661fa8 8560ffb2249b6302115a18cce8a04f4f3d492b96b8486d79c555a0c30fb56e09
eb634ce8-e9c5-4210-a112-5bd2c9bea822 cfbbddbe07bb15b738a94c558c6431ba9fd8c9e40931b2aa7cc72e128a0995c8
ec610f2d-38e1-4bbb-ac52-8641b525d33c a91434b85e351038113f085d7e5835ff51a217afb7dfde5baf09486d6a656a06
ecb62a1d-79ea-41f6-a5b0-da6edccfc0f4 009afc85dc90740e24735c6eff25496b4ea48c6e500e43b249aab49c530bc039
ed2dadd4-c4d7-4be8-975f-8294e8c35dc9 69d719c3284c41e310f304df35b4a23b373f8c95355f90547fc70ed6799b2210
ed33910c-2400-4492-bf1e-d04408610309 4189712574109bd2568249e54cb6f891199f623abd637008dfb3b11126c46116
ed7157f0-1235-41bc-859c-aa1835eb78a3 c1af622d9d00db4b765af1069b67412438151d0d65de21a15c9025c1d76b6335
ee15ef8e-b485-4e43-aae3-8629ce8d6f2f 1721a9b0a51cb7e7cb25733fa73366e38f1a3189d8aa2380b52c040f67d7b2d4
ee7afb0f-164f-473c-adfd-32b90782477b 8c0bd0de9747127947eecd107d3c9f746b2f5503962ea8bffe7b95d5d5395019
ef05ec26-cd42-4233-8a25-1ffad708d0c8 f947a90a0d4844e0265a027145735c6b5e516155638c5340f4dd543e88ce39f5
efd60064-0c54-4c1d-9500-fcae141754ce 65329031fab9dd6703c28b09cef3cb7e98b59a4cdf3a8cd45466f67d03d22e11
efe76c38-e367-4519-904d-3073dcc88096 72b1b54bac603a8634c119ff7bfed6b40288c738003e80f7e0d96b429caf19b8
f03da46e-6bc7-4b2c-8ac3-cddcb20d9321 661cdc2d1152be8c32731ba86db285938c5d8de81b19823f23d4444065caae38
f087c1be-8ef5-44ee-a1d2-d6fd885b9d44 6e4138513fd181c69d1dfc8b3140e5e30049287aacc93255c7adff2633d96547
f118fcd8-340c-4de1-8fff-652420b3c404 6b86a7f60f24154f0de7fa38dc160c22b53cd84147af3e5bcdb0b86f837aec41
f1191ed0-8657-406e-95a1-cd195f6b0023 d110afaaa6b85a6b499bdb04c59fbc0f36252c75ba502e60191d16ad36b91569
f11b2919-b646-404f-8728-b1555ca6cb68 8a06e53deb1bbc19a592a917b7255c5882e99e0f746de08ac4ad1e4066ff9aaf
f26c8462-93f3-432a-9b70-acb777cd83cb 928247f82197905e3a0c768a3a810af96e204ec37c646f6b9e64d17fe149fc13
f27b1e48-a0a1-4da1-8723-4aadbdaac4d0 8dde4ff198ccecf6027e9aae5e89efd2d6ff36e1d6616929c18d6762211ac81c
f2a4ab50-7c5a-41c8-be2c-8130704f2588 797efc5df99bf2806da4b0057cffeb08e1f7d823212d1bf526b77f77a1cf78b4
f3068e3e-0e6c-4eea-9f52-60581d5875f2 33034fe94615de0fb1e1c0ef9ade8f1080f3742b869199e908f1524d84a8882f
f35b41c9-ec2a-485b-bb75-2c9292a5fb40 cf4338ab95e5e3ea90ac0906c1b38ba9e1f7c7a18575a405f16a5ce1f6615d57
f371785d-5ffd-4902-a870-b4ee527afdee 7132e31de852c98f223257eee8230db1f669410b7b5e2ee1d4ffa8cce0338726
f388328f-507c-472c-9951-1b5fb75bf1ff ed79c94d9ad5c98ad2f2f6cc064d1f850330a13e9ef4cb3f82e3f9e25aa744a7
f3db61fb-213d-4175-8281-5573750167cb 19eb9b689e89141e9836c9edebdd826c642c7927c25a4c553c8e5d3391a7bdc8
f4471792-5128-46db-bdb8-b6399c4b6aa9 cd342dbf4db400738ccaab4f34a7b1724069a17463c956a52f3ed4f389edac82
f52ab07a-1a86-42b3-81fe-eb7094653329 4cd14a37599ce321a12bb13ccb437511832cb4f4cf894a1cb12f36e82486f302
f6635576-cff7-43ad-b4f8-d8c9e01dcf2c 7e29518a6770ffc2f24ce445895d4d94e785d96d8c0a997611dcb17a7f707c8b
f663be52-445e-46b7-91f1-ef45bbd601fa 17089bad2c33809e1b9578c51729a170165eb6d15d79325867bbd22e9474b1d7
f6e94a4a-5d00-455f-95e1-63d3ad3aed73 7ce30d76db7cf401e7754b8579b751a8a265b6c57f05cd5209db9dbd713fdb82
f74f0d14-8f2f-4418-9231-9da4352baf37 9422cfe1308070372a8e1b44413ab19ab5a107703bcaf168de9daf448cc83736
f75ddba9-1145-4916-b27e-a81ad600c0b3 f264261c354be305539be71a9e904917942a8ee7c7b5078e2531d63ff05d8dee
f761d54e-8851-4f5b-9a61-6941b10edf0e 6bad188c0926ffe786a25dc07660805eab7005473fad0b865f0bdf9119a4f234
f794e095-ef91-4b7f-a198-124fcb816270 69d3585f46c971cd803b3b48d25b8f220fce3c09bcffdd6aa0180190560c3c8d
f7db542e-76b3-49bb-b08b-ca2f8f868e86 1c5b597a73421b801b6076ece331b6489d2d01699c6977a189e36ae902d41ff7
f80cbc8a-9bf1-468b-8077-07e1d1ea4d61 1e9ed4eb8ff857d57ef21aa964938f624c653f3ad4dae25b4e383dc7f3ef8617
f8bf21ec-1b29-4664-8641-6981ea0b99ea 3fdaa1d187a8a2a28b463fe6432b63ab6893212d639061770bca44339c84c75c
f92158f4-d86d-49ed-9292-a36adf320419 6e21c985a0639ddec6a41cd32c924225c1bf99ec536b3a9c266cc3763ff5b4ea
f926bc15-b9b0-4353-bc11-20c686c0a3f1 0b9d411d02bc09395b4f3f61a8819634718f56343f7aa749e16735affe6cdd86
f94c46fa-b5e7-4764-8d9d-ec49fe901dec cce91183d6a7c0c07391a79f31976baebdeaea97a5614f655f97ea37822f7acb
f96ef11b-bad6-4f75-8d67-61e0a77e0c68 9517948ae9f06f17704559a804312e86805ec54620a2b01de1bb3b1008becf7c
f97ae2e8-37af-4f36-9756-c0d24a350198 5ffaf4faecf24a2489a2f42325dcb35d87218f734c5bdaba1633519f7e838214
f989075f-128a-4900-a4a1-2886127b57dc 0c410710fac5fa34427342fa52d4220abbefd06c30fa5bfa7700c114c05e2d9a
fb874f00-d0fd-4dea-84c0-b1a3de5e44c3 2353ee18fdd24a52a79c3d2659a6e14aae984b3fa1d5b19cff15da020948285e
fba5b8f6-d80d-4455-8763-a274293cc5b5 dab3a8a27659bd38f1916b1655f90de4321c0dbffd59bc3146e1c9b580d54dee
fbdf4e5f-6173-43fe-91e8-5a0509161034 5bf71d6ca3eb1c4e986be9d533badd56138094310291cb44fcba34b793dc469e
fc1d1cb3-b72b-4868-bfe7-c24e817d7295 cffae194d8e54dd84f0a5fc22e0b53338a17dc981e3dfbc18fdd5487bf4b622d
fc249730-cab1-4f1c-bc68-d705ba52b88c cfb8d8a9cf0e42859fb5d7995f78300ce4bb92bc6b2ebdaf0306e067fef15703
fc5d6d56-a034-4fcb-b94c-91d89a8748ac ed19047a31a3da629c45663716b0865e3775e8111cc039ded78aac7c8bd965ba
fc8265af-c44c-4d42-88e2-0bad4e38833a 75d78620db66e9d3cf17e312d93d7fdcb2911dea018dfec324cba2147e862f8d
fcc53bb1-2d17-4c2f-a6b6-c78406094d52 695cea53fc7f969e9963ca4f5329fb1253108edf1b0c7ae0fb8caec269db0f9f
fd27f5cf-9663-4253-a423-f9e493ce0be0 1b6d4e440bcc016eafc8d93e0accfd856a839798103d880164b6ebbef3472802
fd698a83-2eb2-4a46-991c-d081508f92f0 b21930abd03df140218974dc5e4a0be8c5847472b4fc77ec84a7f294844e0aa4
fdcf0ec5-2736-458c-bba5-09bf5cb14ed1 c58c62bb8757ef4650a35a75f27a88772a89ac00d38f826bc980de7b293d3444
fe7a16ed-5173-46aa-91f0-e5f4b9fb2cc1 7994636ce8e3fb3ed8f739862e03f83fe4a758893570b1c8d1ec08f85bc54a9f
fe7c190d-4024-4a73-b06e-46e2df0abff6 7fe849c4cf01b5e1669969de0feee5ae82673597f5e1d9211c96d070dece3dea
fea64bb6-24f4-4007-98ca-bb9c5c654801 dc6887ea37565f6ab723a9fd97049f466f740db16c3c142a1b4a0c69fd0ed205
fefc37b4-f28c-4de8-a54b-e964ef469b66 954c19f3e6efad56afc1d8559405a0e04606030011a0ca493f5fc1fc39de9bb0
fefe78b3-6b71-4ae0-812f-07f06dd75eab e0230292b345384f0d03d18fe3c6d36c704ca3aaa60aeef07d7002721e2458c5
ff878fcf-07ff-4507-83e7-e7c1de7c6837 ea0b2a14011751950dfc8c4f9eb16dfd6d8fd0d3a0fc42220d29f57e5c9b774e
```

To reproduce and verify the fixed manifest and per-task table from the repository root, run the following Python (the workspace path is local to this host). `assert` deliberately stops rather than silently changing the cohort if a raw file is missing or has changed:

```sh
python3 - <<'PY'
import collections, datetime, hashlib, json, pathlib, re
text = pathlib.Path('docs/optimisation-review.md').read_text()
pairs = re.findall(r'^([0-9a-f-]{36}) ([0-9a-f]{64})$', text, re.M)
assert len(pairs) == len(set(run for run, _ in pairs)) == 647
root = pathlib.Path('~/.archon/workspaces/robertmeisner/hornbook/artifacts/runs').expanduser()
groups = collections.defaultdict(list)
for run, digest in pairs:
    data = (root / run / 'run-record.json').read_bytes()
    assert hashlib.sha256(data).hexdigest() == digest, run
    record = json.loads(data)
    assert record['startedAt'] < '2026-11-08T15:00:00Z'
    match = re.search(r'DH-\d+', (record.get('provenance') or {}).get('task') or '')
    groups[match.group() if match else 'unassigned'].append(record)
for task, records in sorted(groups.items()):
    times = [(datetime.datetime.fromisoformat(r['completedAt'].replace('Z', '+00:00')) -
              datetime.datetime.fromisoformat(r['startedAt'].replace('Z', '+00:00'))).total_seconds()/60
             for r in records if r.get('startedAt') and r.get('completedAt')]
    totals = [(r.get('tokens') or {}).get('total') or {} for r in records]
    fields = []
    for key in ('input', 'cacheRead', 'nonCached', 'output', 'costUsd'):
        values = [t[key] for t in totals if t.get(key) is not None]
        fields.append((round(sum(values), 2), len(values)))
    print(task, len(records), round(sum(times), 1), len(times), fields)
PY
```

The hash check on the manifest returned 647 unique records, zero missing and zero changed. A missing cost field yields `(0, 0)` in the command output: the second value is the coverage, so that is unknown, not a zero-dollar estimate. Raw contents, including logs, were left in place.

The DH-70 trace also shows why later rounds have value: structure r2 raised one new blocker (the testing guide's full-suite instruction conflicted with the workflow's own checks); risk r2 had no findings, and both r3 rechecks had no findings. The changed task text included the exception for a later workflow gate, and the accepted implementation subsequently passed integration checks. One task's sequence cannot establish how often such checks prevent downstream defects. The 2026-11-08 [incident report](incidents/2026-11-08-builds-stopped-finishing.md) documents build failures and post-release operational effects, but does not attribute every failure to a specific missed review finding. `node .harness/bin/task.mjs history` shows owner rejections such as DH-32 and DH-162; rejection is not the same as reopening a previously accepted task. A reliable count of post-acceptance reopenings and defect escapes needs a linked audit, and remains unknown here.

The incident report supplies a separate outcome cohort: over 25 hours it identifies 175 build runs, 62 passed, 113 blocked and nine tasks DONE; roughly 60 of the blocked runs were unchanged relaunches of tasks that could not finish. DH-34, DH-51 and DH-206 were relaunched 11, 10 and 6 times respectively. This is evidence of a recorded cause of repetition, not a count attributable solely to review. Its 252 review findings included 180 should and 44 blocker; rounds had 63, 48 and 45 findings, but the report does not match those occurrences to unique findings or dispositions. It also records nine approved runs lost to final-gate timing failures. Release 0.12.50 moved approximately 45 previously DONE tasks back to earlier stages and was rolled back; that is a post-release regression, not evidence that 45 tasks were individually reopened by their owners. The self-test caught a later broken patch. These outcomes show both cost and protective value of checks, without establishing that an individual review finding prevented a production defect. Cohorts differ from the fixed manifest and must not be added to it.

The fixed-manifest reproducer above was executed successfully and returned 148 task groups. `git diff --check df6a5af658209b9c0adab9347caf939ba8a75dda HEAD` passed before this final documentation addition; the checks must be repeated on the final diff.

## Archon database coverage

A read-only SQLite query of `~/.archon/archon.db`, codebase `da5e5af43b43b588839cf31d8ebd51ea`, selected `remote_agent_workflow_runs` where `datetime(started_at) < datetime('2026-11-08 15:00:00')`. At this later read it returned 704 records: cancelled 23, completed 497, failed 179, running 5. 55 had no `run-record.json` in the project workspace at that moment. The database and artifact directory are live; this is a coverage observation, not the same snapshot as the fixed 647-file manifest. A database status of failed is not necessarily a failed test or a zero-cost run. The missing-record IDs below identify the gap; logs and database events may still exist. Query only the run metadata columns, not messages, credentials or provider configuration.

| Run | Workflow | Status | Start UTC |
|---|---|---|---|
| 049bf7a4-24bf-4089-8bdd-4224c6bec47a | harness-groom | failed | 2026-11-08 13:52:50 |
| 06d4a594-1854-42a0-82ee-53fcd8045bdb | harness-task | running | 2026-11-08 14:06:00 |
| 0d804de4-0bc3-4966-817d-f3d9785f5c2b | harness-groom | failed | 2026-11-08 08:18:56 |
| 1188fdce-bc73-4ac8-a627-399a82535497 | harness-groom | failed | 2026-11-08 10:17:46 |
| 16c9a9c6-03c0-4e0c-8d27-11041544b01b | harness-task | failed | 2026-11-08 12:43:07 |
| 17821b11-c6f9-4fab-bb87-21d2959e6ba2 | harness-task | failed | 2026-11-08 13:49:15 |
| 1ce98cc8-46a2-416c-9521-a2d61d0dd07b | harness-task | failed | 2026-11-08 10:32:28 |
| 1f238ebd-9006-4f43-ad97-84b323dbb9b3 | harness-groom | cancelled | 2026-11-08 11:40:58 |
| 20be7739-cf73-4b7a-a7ce-7065fc8bc387 | harness-task | cancelled | 2026-11-08 11:03:23 |
| 2a5ce2da-00b0-48de-aa0c-ecca0d36d1ea | harness-groom | cancelled | 2026-11-08 11:14:56 |
| 3101ede1-3ed0-4f22-84fc-f1f8a60fe6c1 | harness-task | cancelled | 2026-11-08 11:47:49 |
| 314c8afd-35e2-446e-8222-150f50244410 | harness-task | cancelled | 2026-11-08 08:54:35 |
| 36adf73e-f92f-4635-96b7-405ee74bb453 | harness-groom | failed | 2026-11-08 08:19:22 |
| 3cafa80b-9f43-40bd-9c01-6b7215cd2726 | harness-task | failed | 2026-11-08 07:55:05 |
| 40ebcdf3-9808-4e46-a2b4-658d2bfdb0d5 | harness-task | failed | 2026-11-08 10:55:01 |
| 41e1dba3-197e-44b2-ac44-9a20c7fcf6b1 | harness-task | cancelled | 2026-11-08 11:42:05 |
| 45592a9e-1bed-405e-9791-70443119355e | harness-adjudicate | failed | 2026-11-08 10:18:09 |
| 489fbd50-3c7e-45d0-b7ac-e709c0b817b9 | harness-task | cancelled | 2026-11-08 11:41:09 |
| 4a3b0450-caa2-4f42-a694-867871c94199 | harness-task | failed | 2026-11-08 11:13:37 |
| 4b0f0bf8-eebe-454e-b511-0a8b76b75747 | harness-groom | failed | 2026-11-08 13:53:28 |
| 558ce8cf-3f42-469b-9192-417d32f079fd | harness-groom | running | 2026-11-08 14:11:40 |
| 6181f86a-b495-4a81-b347-474d4a7d2e4b | harness-adjudicate | failed | 2026-11-08 07:28:02 |
| 61f8981c-539e-40ef-b84e-b98205986ce2 | harness-task | failed | 2026-11-08 07:25:39 |
| 66ea42a6-7b37-415b-b4a5-f969f3b482f5 | harness-task | cancelled | 2026-11-08 11:37:40 |
| 6c932bf0-0a83-4b1f-939a-b242cc2ad80b | harness-task | failed | 2026-11-08 13:53:41 |
| 6e403177-b8f7-4d61-9bb4-0d0730de9ae3 | harness-task | failed | 2026-11-08 13:53:09 |
| 6fb86c49-8d53-4c84-bc0e-705ceb203f64 | harness-task | failed | 2026-11-08 12:32:04 |
| 739fcc59-74c1-4797-855d-d3ffb13669a0 | harness-task | failed | 2026-11-08 05:22:46 |
| 7a2a6140-87c7-4f80-a583-b6947dc03d5e | harness-task | cancelled | 2026-11-08 11:11:32 |
| 7d88d232-3904-4812-a3ed-2e6a00848e39 | harness-task | cancelled | 2026-11-08 11:28:35 |
| 7fbe6aff-a1f5-4093-b356-9343232fd327 | harness-task | failed | 2026-11-08 12:38:54 |
| 855b74f6-65f7-4861-8122-ce0dddad52be | harness-groom | running | 2026-11-08 14:12:58 |
| 8ebb6746-42bb-4024-8cdf-3dcd5357d807 | harness-task | cancelled | 2026-11-08 11:10:07 |
| 9713a47d-3681-464d-9a24-0e75a16663c8 | harness-task | cancelled | 2026-11-08 11:23:54 |
| a32781f4-d9c7-4fef-a23d-3f71f1e7687b | harness-task | failed | 2026-11-08 05:13:25 |
| a4698ce9-489f-43bc-be5a-05ed599576fe | harness-groom | cancelled | 2026-11-08 11:13:46 |
| a5b29478-ec74-4f27-a970-d116b2d26813 | harness-task | cancelled | 2026-11-08 12:11:59 |
| aa79fbe7-11e8-4fa9-a165-0161e969ac4e | harness-task | cancelled | 2026-11-08 11:54:39 |
| ab17303a-84e8-45b2-a3d5-e7ed4a57cea6 | harness-selftest | cancelled | 2026-11-08 08:22:33 |
| aec00c24-dbf5-4aa9-87d9-9926f4b83602 | harness-task | failed | 2026-11-08 10:08:23 |
| b3db753a-bc65-46fd-a4a1-1982507005ae | harness-task | failed | 2026-11-08 11:54:56 |
| b5162401-3214-4b31-9b53-a73b8ddd1eb0 | harness-task | running | 2026-11-08 14:04:45 |
| b671d180-390c-4216-af31-f300a056b5d9 | harness-task | failed | 2026-11-08 08:15:53 |
| b6cbc244-9815-4b59-a879-2d53cf3b5a8b | harness-task | cancelled | 2026-11-08 08:09:56 |
| b739d7a7-aa3d-4f3f-856b-aef0e591f45f | harness-groom | cancelled | 2026-11-08 11:40:50 |
| c51b1ccd-c838-417c-bf67-7b0ef7cd62cb | harness-task | failed | 2026-11-08 05:25:20 |
| c9581dde-d353-471d-aedf-84091a9eabf0 | harness-groom | failed | 2026-11-08 13:52:30 |
| d4b0476f-4a8d-4cef-b5b8-d671fbf597b9 | harness-task | running | 2026-11-08 14:04:03 |
| dc8c77da-2f3c-4eb2-82e7-2c38be84f568 | harness-task | cancelled | 2026-11-08 11:10:32 |
| dcb2e056-c00c-409c-bebd-d12e16c9b963 | harness-task | cancelled | 2026-11-08 11:50:47 |
| e51271b8-5e1d-400d-9830-407ca3816a1a | harness-task | failed | 2026-11-08 08:11:11 |
| f18a6c8b-3a0f-4dc7-adfa-ca2cff840ab2 | harness-task | failed | 2026-11-08 08:44:46 |
| f49695f0-933a-4a36-9b24-cec43bad4083 | harness-groom | cancelled | 2026-11-08 11:41:00 |
| f846d49e-52ae-4197-aca5-2dd2712f9bd2 | harness-selftest | cancelled | 2026-11-08 12:22:00 |
| fb9e8ba9-a24e-42e5-8ea7-7a5608092132 | harness-task | failed | 2026-11-08 08:19:51 |

Final documentation checks: `git diff --check df6a5af658209b9c0adab9347caf939ba8a75dda` passed; a Python check of all three relative file links found no missing targets, and the `backlog-command-times` anchor was checked against the heading. The 647 manifest hashes all matched at verification. The prose and the generated tables were reviewed for private material; the manifest contains only run identifiers and hashes, and the database gap table contains only workflow metadata. A pattern scan for common private-key, AWS access-key and secret-token formats found zero matches. This is a bounded review, not a guarantee against every possible secret. No raw records were deleted or edited, and no project test suite or paid trial was run for this report-only change.

## Fixed-cohort workflow and step totals

These totals supersede the earlier 644-record tables. Each field is total/reporting records, USD is partial provider-reported cost, and durations are run-minutes/reporting runs. The 647 run-record hashes are fixed above. Step tokens count reported nodes excluding `includedIn`; round suffixes are grouped. Step time is node-completion minutes/count from 647 available logs, which are live and are not included in the record hash. Missing and failed completions make its denominator different from token coverage; concurrent node durations overlap.

| Workflow | Runs | Minutes/n | Input/n | Cached/n | Non-cached/n | Output/n | USD/n |
|---|---:|---:|---:|---:|---:|---:|---:|
| harness-adjudicate | 239 | 249.8/239 | 42368177/235 | 36674176/235 | 5694001/235 | 576394/235 | 13.66/6 |
| harness-groom | 195 | 902.5/195 | 364627094/195 | 330227328/195 | 34399766/195 | 3993047/195 | 179.61/9 |
| harness-selftest | 16 | 24.1/16 | unknown/0 | unknown/0 | unknown/0 | unknown/0 | unknown/0 |
| harness-task | 197 | 2665.3/197 | 690010571/196 | 646447232/196 | 43563339/196 | 3137788/196 | 95.6/6 |

| Workflow / step | Reported nodes | Minutes/completions | Input/n | Cached/n | Non-cached/n | Output/n | USD/n |
|---|---:|---:|---:|---:|---:|---:|---:|
| harness-adjudicate / propose | 235 | 175.7/235 | 42368177/235 | 36674176/235 | 5694001/235 | 576394/235 | 13.66/6 |
| harness-groom / draft-rN | 389 | 340.8/401 | 114442826/389 | 102317824/389 | 12125002/389 | 1046691/389 | 38.83/9 |
| harness-groom / grill-risk-rN | 392 | 342.7/392 | 131589625/392 | 121418112/392 | 10171513/392 | 1469077/392 | 78.46/21 |
| harness-groom / grill-structure-rN | 392 | 271.3/392 | 99714248/392 | 91162112/392 | 8552136/392 | 1189420/392 | 56.42/21 |
| harness-groom / synthesize-rN | 391 | 109.1/391 | 18880395/391 | 15329280/391 | 3551115/391 | 287859/391 | 5.9/20 |
| harness-task / design-review | 196 | 112.3/196 | 44550483/196 | 40270080/196 | 4280403/196 | 485773/196 | 22.31/6 |
| harness-task / fix-rN | 179 | 230.5/182 | 156196922/179 | 146677120/179 | 9519802/179 | 350348/179 | unknown/0 |
| harness-task / implement | 194 | 975.3/138 | 322539467/194 | 311163776/194 | 11375691/194 | 1100201/194 | 30.89/4 |
| harness-task / plan | 196 | 162.4/196 | 56699859/196 | 49686144/196 | 7013715/196 | 531993/196 | 16.17/6 |
| harness-task / review-rN | 264 | 217.7/267 | 110023840/264 | 98650112/264 | 11373728/264 | 669473/264 | 26.23/6 |

Calculation: read the 647 manifest files with the hash checks in the reproducer above. Group run `tokens.total` by workflow; for steps group `tokens.nodes` where `use == "reported"` and `includedIn` is empty, normalize `-r<digits>` to `-rN`, and sum each non-null field while counting its coverage. For time, read each matching `logs/<run-id>.jsonl`, select `type == "node_complete"`, group `execution.node.id` the same way, and sum `execution.timing.durationMs`. Use the `startedAt` and `completedAt` difference once per run for workflow minutes. The independently rerunnable task-table script above checks membership and raw hashes before calculation.

## Finding-to-disposition and post-acceptance audit

At fixed ledger commit `abc015d2fe6fad1a49dc7b3e58b2ade1f322e3bb`, the cutoff receipt inventory contains 3,347 finding occurrences identified by `(receipt path, finding id)` and 2,009 disposition entries. All 2,009 entries resolve to an existing finding; 2,007 distinct finding references have at least one disposition, and 1,340 occurrences have none. Two references have two dispositions: DH-245 review `20261108T095910601Z-review-aef53ae0.json` F1 was accepted and then rejected; DH-44 recheck `20261105T213554597Z-recheck-31a6dac2.json` F2 was deferred and then accepted. These are two changed decisions, not four unique findings. Raw occurrence counts include nits, repeated findings and rechecks, so the 1,340 are not necessarily unadjudicated material defects. This exact-key linkage cannot identify the same substantive issue raised under different IDs; semantic reviewer overlap remains unknown.

There are 111 acceptance and 57 rejection owner-decision receipts, covering 93 distinct tasks with at least one acceptance. After each task's first acceptance, this fixed ledger contains 21 further owner decisions, nine rechecks, seven adjudications, seven verifies, four runs, four reviews, four delegations, three releases and zero claims. These are receipt counts, not a count of reopened tasks or defects: a later acceptance or recheck can be a verification or change in gate state. The release regression affecting approximately 45 DONE tasks, documented above, demonstrates why a simple claim or owner-decision count misses a post-integration defect. The ledger does not encode a reliable causal link from each later defect to a particular review finding; an exhaustive defect escape rate cannot be inferred from these receipts. DH-70's round-by-round trace and the incident's release regression are the traceable examples, rather than an assumption that missing links mean no defects.

Reproduce the audit by streaming `git archive abc015d2fe6fad1a49dc7b3e58b2ade1f322e3bb receipts` through a tar reader, parsing JSON files with `at` before the cutoff, indexing each `findings[]` by its archive path and `id`, and joining every `dispositions[]` on `(receipt, finding)`. Count distinct joined keys separately from entries. For the post-acceptance count, group owner decisions with `outcome == "accept"` by task, find the earliest `at`, then count later receipts of each type for that task. This snapshot is independent of the live Archon database and does not require fetching or modifying the ledger.

Final recheck after the fixed-cohort and ledger audit: the manifest/per-task reproducer exited 0 with 148 groups; all three relative file targets existed; the sensitive-pattern scan found no matches; and `git diff --check df6a5af658209b9c0adab9347caf939ba8a75dda HEAD` passed. No raw records were modified and no tests or paid trials were run for this documentation-only review.
