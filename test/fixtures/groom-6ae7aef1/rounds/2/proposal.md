---
id: DH-33
title: 'Runs refuse stale task branches; loop rounds stop when an earlier step fails'
status: REFINING
created_date: '2026-11-03 16:25'
labels: []
dependencies: []
ordinal: 31
po: 'human:robert'
owner: 'human:robert'
coordinator: 'claude:dh-coordinator'
implementer: 'pool:agents'
baseline: 'hb/task/DH-2'
integration: 'hb/task/DH-2'
environment: 'Local isolated worktree of this repository on the Windows development machine with Node 22 or later and git; disposable git repositories and bare remotes in the OS temp folder for tests; project check npm test'
paths: ['src/archon.mjs', 'src/build.mjs', 'test/backlog-builder.test.mjs', 'test/run-preflight.test.mjs', 'README.md', 'docs/guide.md', 'docs/capabilities.md']
permissions: 'Local edits in paths and the project checks, including tests that create disposable local git repositories and bare remotes in the temp folder. No Archon runs, provider sessions, release build, validation or activation, pushes, deployment, external services or spend.'
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Two problems in the harness's automated runs waste time and paid AI work. If a task's work branch was made with an older harness version, a run starts anyway and only then fails its first safety check. And when an early step fails, the later review rounds still run, with nothing to review. This task makes such runs stop before they start, with a clear explanation of how to fix the branch, and makes review rounds stop when the steps they depend on did not happen.

Outcome:

1. Stale task branch. `hb run harness-task --task <ID>` (using a worktree, the default) first fetches origin's `hb/task/<ID>` and reads `.harness/ledger.json` on it. If that file names a different release from the project's active release (`.harness/active.json` in the checkout where hb runs), or if the branch or the file is missing, hb refuses before Archon starts a run. It exits 1 and prints the branch, both release ids, and the fix: merge `origin/<integration>` (the branch the claim was made from, `main` if the task names none) into the task branch and push it. If the task branch has no commits beyond its claim baseline, the message also gives the restart route: release the claim, delete origin's task branch, claim again. Releasing and claiming again on its own does not help, because a new claim reuses an existing branch on origin.
2. Loop rounds. When `hb_rounds` is expanded, the first node or nodes of every round after round 1 depend on the previous round's check and also on every dependency of the loop node. Under Archon's default trigger rule, a node is skipped when one of its dependencies failed or was skipped. So a failure before the loop now skips every round, not just round 1.

Evidence, found on 2026-11-03 in DH-20 run ef13e79f: the provenance node failed with "worktree holds dev-harness-0.11.6, workflow expects dev-harness-0.12.0". `plan` through `verify` and all of round 1 were skipped. Then `review-cycle-check-r1` (trigger_rule all_done) printed "open", so `review-head-r2`, `review-r2`, `save-review-r2` and `fix-r2` ran on Claude. The cause is in `expandRounds` in src/build.mjs: a later round's root node depends only on `<cycle>-check-r<n-1>`.
<!-- SECTION:DESCRIPTION:END -->

## Scope

<!-- SECTION:HB_SCOPE:BEGIN -->
- src/archon.mjs: add an exported task-branch release check and call it in `runWorkflow` for `harness-task` runs with `--task` that use a worktree. Call it after the claim check and before Archon is spawned.
- src/build.mjs: in `expandRounds`, give the root nodes of rounds 2..max the loop node's own dependencies in addition to the previous check. Update the comment that describes the unrolled shape.
- Tests: a new test/run-preflight.test.mjs for the check. In test/backlog-builder.test.mjs, update the `hb_rounds` test and add cases, including expansion of the real harness-task and harness-groom workflow sources.
- Docs: README.md and docs/guide.md describe the refusal and how to fix it, and say that a failure before a loop skips every round. Update the docs/capabilities.md row for bounded loops to match.
<!-- SECTION:HB_SCOPE:END -->

## Excluded

<!-- SECTION:HB_EXCLUDED:BEGIN -->
- Building, validating or activating a harness release. The round change reaches live runs only at the coordinator's next release build and activation.
- Changes to gate.mjs, the workflow YAML sources, the provenance gate, its drift checks or its messages.
- Checking runs other than `harness-task --task` with a worktree. That excludes `harness-groom`, `harness-selftest`, `--no-worktree` runs and runs without `--task`.
- Automatically merging, rebasing, deleting or recreating task branches. hb only prints the commands.
- Changing claim, release or reclaim behaviour, or the batch baseline or review range after a task branch is merged. A merged activation appears in the review diff.
- Changing the message or exit of the final `<cycle>` limit node when no round ran.
- Retrying or continuing rounds after a failure inside a round. That behaviour stays as it is.
- Editing generated harness paths or the backlog directly.
<!-- SECTION:HB_EXCLUDED:END -->

## Acceptance Criteria

<!-- AC:BEGIN -->
- [ ] #1 When origin's hb/task/<ID> holds a `.harness/ledger.json` whose release differs from the active release, `hb run harness-task --task <ID> --as <claimant>` exits 1 before Archon is spawned. No Archon run or worktree is created. The message names the branch, both release ids, and the commands to merge origin/<integration> into the branch and push it.
- [ ] #2 In that refusal, if the task branch has no commits beyond its claim baseline, the message also gives the restart route: hb task release, deleting origin's hb/task/<ID>, and hb task claim. If the branch has its own commits, that route is not offered.
- [ ] #3 The run also refuses before Archon is spawned, with a message naming the cause, when origin has no hb/task/<ID> or when that branch has no readable `.harness/ledger.json` with a release.
- [ ] #4 The check fetches origin's task branch before reading it, so a branch fixed on origin from another checkout passes without any local update. When the releases match, the run proceeds as before.
- [ ] #5 The check does not run for `--no-worktree` runs, runs without `--task`, or workflows other than harness-task.
- [ ] #6 `expandRounds` gives every root node of rounds 2..max the dependencies [<cycle>-check-r<n-1>, then each dependency of the loop node]. Round 1, the `when` on later root nodes, non-root nodes and check nodes are unchanged. A loop node without depends_on gives later root nodes only the check.
- [ ] #7 Expanding the source components/workflows/harness-task/harness-task.yaml gives review-head-r2 and review-head-r3 the dependencies [review-cycle-check-r1, verify] and [review-cycle-check-r2, verify]. Expanding harness-groom.yaml gives draft-r2 and draft-r3 [refine-cycle-check-r1, load] and [refine-cycle-check-r2, load]. checkGateRules accepts both expansions with the same gates as before.
- [ ] #8 Tests cover #1 to #7, using disposable local repositories with a bare origin for the check. `npm test` passes.
- [ ] #9 README.md and docs/guide.md explain the stale-branch refusal and its two fixes, and that a failure before a loop skips every round. The docs/capabilities.md bounded-loop row says so too.
<!-- AC:END -->

## Definition of Done

<!-- DOD:BEGIN -->
- [ ] #1 Focused tests (`node --test test/run-preflight.test.mjs test/backlog-builder.test.mjs`) and `npm test` pass on the implementation and on the exact integrated result, with the commands and results recorded.
- [ ] #2 The record states that live workflows get the round change only after the next release build and activation, and does not claim an Archon run was observed.
- [ ] #3 Independent review and the required fixes cover the whole change, and the authorized acceptance owner records acceptance against the exact integrated result.
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. src/build.mjs `expandRounds`: parse `outer` into a list. For a root node in round r > 1, set the dependencies to `[${cycle}-check-r${r-1}, ...outer]` and keep the `when` line. Update the comment above the function.
2. src/archon.mjs: add an exported `checkTaskBranch(project, id, { integration, claimBaseline })` that throws an Error with the user-facing message. It runs `git fetch -q origin +refs/heads/hb/task/<ID>:refs/remotes/origin/hb/task/<ID>`, and a failed fetch means the branch is missing on origin. It then runs `git show refs/remotes/origin/hb/task/<ID>:.harness/ledger.json`, parses `release` and compares it with `readActive(project).release`. On a mismatch it counts `git rev-list --count <claimBaseline>..refs/remotes/origin/hb/task/<ID>` to decide whether to offer the restart route.
3. In `runWorkflow`'s harness-task branch, when the run uses a worktree, call the check after the claim check and before the spawn. Pass `show.meta.integration || 'main'` and `status.claim.baseline`. Reuse the `show` result rather than calling the task script twice. The existing `hb:` error handler in bin/hb.mjs prints the message and exits 1.
4. Tests: test/run-preflight.test.mjs builds a temp project and a bare origin, with `.harness/active.json` naming release B and a pushed hb/task/T-1 whose ledger names A. It covers mismatch with and without own commits, matching releases, a missing branch and a missing ledger. In test/backlog-builder.test.mjs, update the round-2 regex, add cases for a loop without depends_on and for several root nodes, and expand the two real workflow sources.
5. Update README.md, docs/guide.md and docs/capabilities.md. Run the focused tests, then `npm test`.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Scheduling: DH-20's active claim includes README.md and docs/guide.md. Until DH-20 is released or its stage stops blocking overlaps, a claim of DH-33 is refused for overlapping paths. The coordinator sequences the two. DH-20 is also the task whose branch is stale, so this task's refusal message is the fix route for it.
<!-- SECTION:NOTES:END -->
