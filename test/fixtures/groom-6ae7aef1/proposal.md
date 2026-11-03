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

1. Stale task branch. `hb run harness-task --task <ID>` (using a worktree, the default) checks origin's `hb/task/<ID>` before any Archon process starts, including Archon's run-list query. It fetches that branch and reads `release` from `.harness/ledger.json` on it. If that names a different release from the project's active release (`.harness/active.json` in the checkout where hb runs), hb refuses: it exits 1 and prints the branch and both release ids, then one fix route:
   - When origin's `<integration>` branch (the task's integration field, `main` if empty; the branch a claim is cut from) holds the active release, the fix is to merge `origin/<integration>` into the task branch and push it, given as commands. If the task branch also has no commits beyond its claim baseline, the message adds the restart route as commands: release the claim, delete origin's task branch, claim again. Releasing and claiming again on its own does not help, because a new claim reuses an existing branch on origin.
   - When `origin/<integration>` does not hold the active release (for example origin `main` here holds dev-harness-0.10.1 while 0.12.0 is active), merging or restarting would not help. The message says the activation of the active release must first be committed and pushed to `<integration>`, and offers neither route.
   hb also refuses before any Archon process, naming the cause, when origin has no `hb/task/<ID>`, when origin cannot be read, or when the branch has no readable ledger with a release.
2. Loop rounds. When `hb_rounds` is expanded, the first node or nodes of every round after round 1 depend on the previous round's check and also on every dependency of the loop node. Under Archon's default trigger rule, a node is skipped when one of its dependencies failed or was skipped. So a failure before the loop now skips every round, not just round 1.

Why checking origin is enough: Archon 0.13.2 (the locked version) fetches the `--base` branch from origin and cuts the run's worktree branch from `origin/<base>`, the remote-tracking ref, not from a local branch of the same name. This was read from the installed Archon binary's worktree code (sync fetch `git fetch origin <base>`, then `git worktree add --no-track <path> -b <run branch> origin/<base>`). A stale local `hb/task/<ID>` therefore does not affect the run, and the check reads the same ref Archon uses.

Evidence, found on 2026-11-03 in DH-20 run ef13e79f: the provenance node failed with "worktree holds dev-harness-0.11.6, workflow expects dev-harness-0.12.0; activation not pushed". `plan` through `verify` and all of round 1 were skipped. Then `review-cycle-check-r1` (trigger_rule all_done) printed "open", so `review-head-r2`, `review-r2`, `save-review-r2` and `fix-r2` ran on Claude. The cause is in `expandRounds` in src/build.mjs: a later round's root node depends only on `<cycle>-check-r<n-1>`.
<!-- SECTION:DESCRIPTION:END -->

## Scope

<!-- SECTION:HB_SCOPE:BEGIN -->
- src/archon.mjs: add an exported `preflightRun` that holds the existing claim check and task message for harness-task runs plus the new task-branch check, and an exported `checkTaskBranch`. `runWorkflow` calls `preflightRun` as its first step, before `archonBin`, `archonJson` or any spawn.
- src/build.mjs: in `expandRounds`, give the root nodes of rounds 2..max the loop node's own dependencies in addition to the previous check. Update the comment that describes the unrolled shape.
- Tests: a new test/run-preflight.test.mjs for the preflight, the branch check and the call order in `runWorkflow`. In test/backlog-builder.test.mjs, update the `hb_rounds` test and add cases, including expansion of the real harness-task and harness-groom workflow sources.
- Docs: README.md and docs/guide.md describe the refusal and its fix routes, and say that a failure before a loop skips every round. Update the docs/capabilities.md row for bounded loops to match.
<!-- SECTION:HB_SCOPE:END -->

## Excluded

<!-- SECTION:HB_EXCLUDED:BEGIN -->
- Building, validating or activating a harness release. The round change reaches live runs only at the coordinator's next release build and activation.
- Changes to gate.mjs, the workflow YAML sources, the provenance gate, its drift checks or its messages. The new check compares release ids only; surface drift stays the provenance gate's job.
- Checking runs other than `harness-task --task` with a worktree. That excludes `harness-groom`, `harness-selftest`, `--no-worktree` runs and runs without `--task`.
- Automatically merging, rebasing, deleting, pushing or recreating branches. hb only prints the commands.
- Changing claim, release or reclaim behaviour, or the batch baseline or review range after a task branch is merged. A merged activation appears in the review diff.
- Changing how Archon is called (`--base hb/task/<ID>` stays as it is).
- Changing the message or exit of the final `<cycle>` limit node when no round ran.
- Retrying or continuing rounds after a failure inside a round. That behaviour stays as it is.
- Editing generated harness paths or the backlog directly.
<!-- SECTION:HB_EXCLUDED:END -->

## Acceptance Criteria

<!-- AC:BEGIN -->
- [ ] #1 When origin's hb/task/<ID> holds a `.harness/ledger.json` whose release differs from the active release, and origin/<integration> holds the active release, `hb run harness-task --task <ID> --as <claimant>` exits 1 before any Archon process starts, including the run-list query. No Archon run or worktree is created. The message names the branch, both release ids, and the commands to merge origin/<integration> into the branch and push it.
- [ ] #2 In that refusal, if the claim baseline is set and the task branch has no commits beyond it, the message also gives the restart route as three pasteable commands: `hb task release <ID> --reason "stale harness branch" --as <claimant>`, `git push origin --delete hb/task/<ID>` and `hb task claim <ID> --as <claimant>`. If the branch has its own commits, or the claim has no baseline, that route is not offered.
- [ ] #3 When the task branch is stale and origin/<integration> is missing, has no readable ledger, or names a release other than the active one, the run refuses before any Archon process. The message names the release origin/<integration> holds (or that it has none) and says the activation must first be committed and pushed to <integration>. It offers neither the merge nor the restart route.
- [ ] #4 The run also refuses before any Archon process, with a message naming the cause, in each of these cases: origin has no hb/task/<ID>; origin cannot be read (the message includes git's error); the branch has no readable `.harness/ledger.json` with a release.
- [ ] #5 The check fetches origin's task branch before reading it, so a branch fixed on origin from another checkout passes without any local update. A stale local hb/task/<ID> does not affect the result. When the releases match, the run proceeds as before with the same message and `--base hb/task/<ID>`.
- [ ] #6 The branch check does not run for `--no-worktree` runs, runs without `--task`, or workflows other than harness-task. The existing claim check still runs for harness-task runs with `--task`, with or without a worktree.
- [ ] #7 `expandRounds` gives every root node of rounds 2..max the dependencies [<cycle>-check-r<n-1>, then each dependency of the loop node]. Round 1, the `when` on later root nodes, non-root nodes and check nodes are unchanged. A loop node without depends_on gives later root nodes only the check.
- [ ] #8 Expanding the source components/workflows/harness-task/harness-task.yaml gives review-head-r2 and review-head-r3 the dependencies [review-cycle-check-r1, verify] and [review-cycle-check-r2, verify]. Expanding harness-groom.yaml gives draft-r2 and draft-r3 [refine-cycle-check-r1, load] and [refine-cycle-check-r2, load]. checkGateRules accepts both expansions with the same gates as before.
- [ ] #9 test/run-preflight.test.mjs covers #1 to #6 with disposable local repositories, a bare origin and a stub task script. For #1 it calls `runWorkflow` itself in a temp project with no installed Archon or release folder, and asserts that the rejection is the stale-branch message, which can only happen if the check precedes every Archon call. For #6 it calls `preflightRun` for each excluded case. test/backlog-builder.test.mjs covers #7 and #8. `npm test` passes.
- [ ] #10 README.md and docs/guide.md explain the stale-branch refusal, its fix routes including the integration-branch case, and that a failure before a loop skips every round. The docs/capabilities.md bounded-loop row says so too.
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
2. src/archon.mjs: add `export function preflightRun(project, workflow, message, { noWorktree, task, actor } = {})` returning `{ message, base }`. Move into it, unchanged, the current base default (`git branch --show-current`), the harness-task claim check and `taskMessage`, and the `${task} ${message}` prefix for other workflows. For harness-task with `--task` and no `--no-worktree`, call `checkTaskBranch(project, task, { integration: show.meta.integration || 'main', claimBaseline: status.claim.baseline, actor })` after the claim check, reusing the `show` result. `runWorkflow` starts with `({ message, base } = preflightRun(...))` and only then calls `archonBin` and `archonJson`; the rest of `runWorkflow` is unchanged. The existing `hb:` handler in bin/hb.mjs prints the error and exits 1.
3. `export function checkTaskBranch(project, id, { integration, claimBaseline, actor })` throws an Error with the user-facing message, or returns when the releases match. With `ref = refs/remotes/origin/hb/task/<ID>` and `active = readActive(project).release`:
   - `git ls-remote --exit-code origin refs/heads/hb/task/<ID>`: exit 2 means "origin has no hb/task/<ID>"; any other failure means "cannot read hb/task/<ID> from origin" plus git's stderr.
   - `git fetch -q origin +refs/heads/hb/task/<ID>:<ref>` (failure: same "cannot read" message with stderr), then `git show <ref>:.harness/ledger.json` and parse `release`. A missing file, bad JSON or no `release` gives "hb/task/<ID> has no readable .harness/ledger.json with a release".
   - If the release equals `active`, return.
   - Read the integration branch the same way: fetch `+refs/heads/<integration>:refs/remotes/origin/<integration>` and read its ledger release. If the fetch fails, the ledger is unreadable or its release differs from `active`, throw the integration message: the task branch's release, the active release, what origin/<integration> holds (or "no readable ledger"), and "commit and push the activation of <active> to <integration> first, then run again". No merge or restart commands.
   - Otherwise throw the merge message with these commands: `git fetch origin`, `git switch hb/task/<ID>`, `git merge --ff-only origin/hb/task/<ID>`, `git merge origin/<integration>`, `git push origin hb/task/<ID>`. If `claimBaseline` is non-empty and `git rev-list --count <claimBaseline>..<ref>` succeeds with 0, add the restart commands from AC #2 with `actor` as the claimant. If the baseline is empty or the count fails, leave the restart route out.
4. Tests in test/run-preflight.test.mjs: a helper builds a temp project with a bare origin; `.harness/active.json` in the project names release B; origin `main` holds a ledger naming B; a pushed `hb/task/T-1` holds a ledger naming A. A stub `.harness/bin/task.mjs` in the temp project prints canned `status` and `show` JSON (claim by the test actor, configurable baseline and integration) from a fixture file the test writes. Cases: mismatch with no own commits (merge and restart commands, with `--reason` and `--as`); mismatch with an own commit (no restart); empty claim baseline (no restart); origin `main` naming A or without a ledger (integration message, no merge or restart); matching releases (returns base `hb/task/T-1` and the task message); missing branch; unreachable origin (origin URL set to a missing path; message contains git's error); missing ledger; a fix pushed from a second clone passes without updating the project's local refs by hand, and a stale local `hb/task/T-1` in the project does not change the result; `preflightRun` with `noWorktree`, without `task`, and for `harness-groom` does not refuse on the stale branch, and the harness-task `noWorktree` case still refuses an unclaimed task. For AC #1, `runWorkflow(tmp, 'harness-task', '', { task: 'T-1', actor })` rejects with the stale-branch message; the temp project has no release folder, so reaching `archonBin` would fail with a different error.
5. In test/backlog-builder.test.mjs, update the round-2 regex, add cases for a loop without depends_on and for several root nodes, and expand the two real workflow sources.
6. Update README.md, docs/guide.md and docs/capabilities.md. Run the focused tests, then `npm test`.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Scheduling: DH-20 is IMPLEMENTING with an active claim that includes README.md and docs/guide.md. While that claim holds, a claim of DH-33 is refused for overlapping paths. The coordinator sequences the two. DH-20's branch was the stale one in the evidence run; it has since been restarted from a 0.12.0 baseline, so this task's message is for future cases.

Archon base resolution (checked in round 2 against the installed Archon 0.13.2 binary): the workspace sync runs `git fetch origin <base>` and the new run branch is cut with `git worktree add --no-track <path> -b <branch> origin/<base>`. If a later Archon version changes this, the check must follow the ref Archon uses.
<!-- SECTION:NOTES:END -->
