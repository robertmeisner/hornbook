---
milestone: 'M2 Cheaper and parallel'
priority: high
id: DH-102
title: A new claim starts a stale task branch fresh from the integration head
status: VERIFY
created_date: '2026-11-05 13:53'
labels: []
dependencies: []
ordinal: 100
po: 'human:robert'
owner: 'human:robert'
coordinator: 'claude:dh-coordinator'
implementer: 'pool:agents'
baseline: 'hb/task/DH-2'
integration: 'hb/task/DH-2'
environment: 'dev-harness on Robert''s Windows machine: the implementer''s worktree of hb/task/DH-102 with Node 24 and git, and throwaway bare remotes and clones under `~/.dev-harness/test-tmp`, or under `HB_TEST_TMP` when it is set, for the tests; the coordinator''s main checkout for the release activation check.'
paths: ['components/backlog/task.mjs', 'src/archon.mjs', 'test/backlog-claim-restart.test.mjs', 'test/run-preflight.test.mjs', 'components/delivery/skills/hb-delivery/SKILL.md', 'docs/guide.md', 'docs/workflows.md', 'README.md']
permissions: 'Implementer: local edits in paths, local commits on the task branch, and the project''s checks (`node --test`, `npm test`), which create disposable folders, bare remotes and clones under `~/.dev-harness/test-tmp`, or `HB_TEST_TMP` when set; read-only backlog commands (show, status, list, who, history); local remote push only, to those throwaway remotes and to hb/task/DH-102 on the project origin. No network, no release build or activation, no ledger writes beyond the task''s own claim, no spend, no edits outside the repository and that test temp root. Coordinator (claude:dh-coordinator): after integration, release and activate dev-harness under the self-use rule.'
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A task that was set aside and is picked up again can start from an old copy of the code, cut from an older version of the project's tooling. The tooling then refuses to start the work, and the obvious repair leaves the task's review looking at dozens of unrelated changes, so the work fails. This task makes picking such a task up again start its working copy from the project's current shared code, and makes the refusal explain that route, so neither an agent nor a person has to remember the workaround.

Found on 2026-11-05 with DH-19: its branch dated from release 0.11.6, the coordinator fast-forwarded it, and the first DeepSeek build reviewed against baseline 9ae676a2 and failed. The repair that worked was to release the claim, delete the branch on origin, approve the task again and claim. Robert, 2026-11-05: "will agents working with the harness's know how to do it? will they have a skill?"

Outcome:
1. A claim for a task with no active claim that finds `hb/task/<id>` on origin with every commit already in the task's integration branch moves that branch to the current integration head, records that head as the claim baseline, and prints a `note:` on stderr naming the old head, the new head and the integration branch. The ledger receipt and the branch move are pushed atomically, with a lease on the head just read, so a concurrent move fails the claim instead of being overwritten. A branch with commits of its own is reused as today.
2. `hb run`'s refusal for a task branch on another harness release, when that branch has no commits outside `origin/<integration>`, recommends releasing and claiming again before the merge route. It says a released task needs the PO's approval again before the claim, and that a merge keeps the old baseline, so the review would also cover commits from before the batch. A branch with commits of its own keeps today's merge-only message.
3. Tests cover both claim cases and both messages, with local bare remotes and no network.
4. The hb-delivery skill, docs/guide.md, docs/workflows.md and the README describe the behaviour in one or two sentences each, and the stale-branch bullet in docs/workflows.md is rewritten to the new route.
Excluded: changing how a branch with its own commits is updated; deleting or force-pushing any branch other than the task's own stale branch; moving a branch while a claim is active.
<!-- SECTION:DESCRIPTION:END -->

## Scope

<!-- SECTION:HB_SCOPE:BEGIN -->
- `components/backlog/task.mjs`: the claim plan's test of an existing origin branch, its baseline and ref move, and the stderr note printed by the `claim` and `next` commands.
- `src/archon.mjs`: `checkTaskBranch`'s own-commit test, message order and wording, its call in `preflightRun`, and the `ancestor` helper it uses.
- A new `test/backlog-claim-restart.test.mjs`; update `test/run-preflight.test.mjs`.
- `components/delivery/skills/hb-delivery/SKILL.md`, `docs/guide.md`, `docs/workflows.md` and `README.md`: one or two sentences each, and the stale-branch bullet in docs/workflows.md rewritten in place.
<!-- SECTION:HB_SCOPE:END -->

## Excluded

<!-- SECTION:HB_EXCLUDED:BEGIN -->
- Updating, rebasing or fast-forwarding a task branch that has commits of its own; its baseline stays the first claim's baseline.
- Deleting a branch on origin, or force-pushing any branch other than the task's own stale branch, and that only with a lease equal to the head just read.
- A claim while a claim is active, including a second claim by the holder: it keeps today's baseline and does not move the branch. The route for a stale branch is release, the PO's approval, then claim again.
- A task branch deleted on origin between the backlog fetch and the claim: the claim fails with the fetch error, and a retry uses the existing absent-branch path.
- `hb run`'s other refusals, and its check when `origin/<integration>` does not hold the active release.
- Building, validating or activating a release, and every generated surface (`.harness/`, `.claude/skills/hb-*`, `.agents/skills/hb-*`, `.archon/workflows/harness`, `harness.lock.json`).
- Network access; the tests use local bare remotes only.
<!-- SECTION:HB_EXCLUDED:END -->

## Acceptance Criteria

<!-- AC:BEGIN -->
- [ ] #1 After a claim is released and the PO approves the task again, `hb task claim <id>` on a task whose origin branch has no commits outside `origin/<integration>` moves `hb/task/<id>` to the current `origin/<integration>` head and records that head as the claim baseline; `hb task status <id> --json` shows `claim.baseline` and `batchBaseline` both equal to that head.
- [ ] #2 That claim prints a `note:` line on stderr naming the branch, the integration branch, the old head and the new head; when the branch is already at the integration head, the note says so and the branch ref is unchanged. `hb task next` that takes such a task prints the same note and makes the same move.
- [ ] #3 A branch with a commit of its own is left at its head, the new claim's baseline is the first claim's baseline, and no restart note is printed.
- [ ] #4 On a task branch made with another harness release whose head has no commits outside `origin/<integration>`, `hb run harness-task --task <id>` prints the release command and then the claim command before any merge command, and says that a released task needs the PO's approval again and that a merge keeps the old claim baseline.
- [ ] #5 That same refusal for a branch with commits of its own prints the merge route only, as before.
- [ ] #6 `node --test test/backlog-claim-restart.test.mjs test/run-preflight.test.mjs` and `npm test` pass, and no test reaches the network.
- [ ] #7 `docs/guide.md`, `docs/workflows.md`, `README.md` and `components/delivery/skills/hb-delivery/SKILL.md` each state the claim restart and the new refusal route, and docs/workflows.md no longer says a claim alone reuses the origin branch.
- [ ] #8 When another process moves `hb/task/<id>` between the claim's fetch and its push, the claim does not overwrite that move: it either retries and keeps the moved branch as a branch with its own commits, or fails with the branch left at the moved head.
<!-- AC:END -->

## Definition of Done

<!-- DOD:BEGIN -->
- [ ] #1 The commands of AC #6 pass on the task branch and on the exact integrated result, and the commands and results are recorded.
- [ ] #2 An independent review covers the complete change from the batch baseline to the head; material findings are resolved and rechecked against the final head.
- [ ] #3 The owner, or the owner's recorded delegate, receives the exact integrated commit and the evidence and accepts it.
- [ ] #4 The change touches only files in this task's paths; `.harness/`, the skill copies and `.archon/workflows/harness` are unchanged.
- [ ] #5 After the coordinator releases and activates the release in the main checkout, `hb doctor` there prints it as active with `drift none`.
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. `components/backlog/task.mjs`, `claimPlan` (around line 762): only in the arm where there is no active claim and `remoteBranch` is set, fetch both heads into their remote-tracking refs in one call through `lockRetry`: `git fetch -q origin +refs/heads/<branch>:refs/remotes/origin/<branch> +refs/heads/<base>:refs/remotes/origin/<base>`, with `base = t.meta.integration || 'main'`; call `staleRefs(call.project)` after it, as the absent-branch arm does. On failure throw `fetchFailure('<branch> and <base>', res.err)`; this is the same error a first claim on the task gets, not a silent fallback to the old baseline. Read both heads with `git rev-parse`.
2. In that arm compute `contained`: the task head equals the integration head, or `git merge-base --is-ancestor <task> <base>` exits 0 with `allowFail`. Exit 1 means the branch has commits of its own; any other status throws `cannot compare <task12> with origin/<base>: <git text>`. When contained, set `baseline` to the integration head; when the heads differ, set `extraRefs = ['<base sha>:refs/heads/<branch>']` and `leases = ['refs/heads/<branch>:<task>']` (`casWrite` already pushes `--atomic` and passes `--force-with-lease`). The source is the baseline sha just read, which resolves locally; no `+` prefix, because on this git a `+` silently disables the lease, and containment makes the move a fast-forward anyway. Return `restart: { from, to, base }` in the plan in both contained cases. When not contained, keep `priorClaims[0].baseline` as today.
3. `claim` and `next` commands: both call `claimPlan` and capture `shared` for `sharedNotes`; capture the plan's `restart` in the same way and, after a successful `write`, print one `note:` line on stderr in each. When the head moved: `note: hb/task/<id> had no commits of its own; moved it from <old12> to the head of <base>, <new12>; this claim's baseline is <new12>`. When the heads were equal: `note: hb/task/<id> is already at the head of <base>, <sha12>; this claim's baseline is <sha12>`. A dry run and a refused push print nothing, because the note follows a successful `write`.
4. `src/archon.mjs`, `checkTaskBranch` (around line 263): drop the `claimBaseline` option and the `own`/`rev-list` block at lines 285-289. After `main = originRelease(project, integration)`, ask containment: hoist the `ancestor` helper from `deliver` (lines 243-246) to module scope with `project` as its first parameter, update `deliver`'s calls at lines 247 and 251 to pass it, and call `ancestor(project, task.ref, main.ref)`. It keeps returning 0 or 1 and turns any other status into `{ error }`, exactly as `deliver` relies on. 0 means no commits of its own; 1 or an error object keeps today's merge-only message. Update the `preflightRun` call at line 304 to stop passing `claimBaseline`.
5. Build the 0-case message in this order: the existing head line; one sentence that the branch has no commits of its own, so release it and claim again, the new claim moves it to `origin/<integration>` and starts its baseline there, and a released task needs the PO's approval again (`hb task ready <id> --channel "<the PO's words>"`, kept inside that sentence rather than on its own command line, so the printed command list holds no placeholder that could be run with a made-up PO decision) before the claim; the lines `hb task release <id> --reason "stale harness branch" --as <actor>` and `hb task claim <id> --as <actor>`; then `Or merge origin/<integration> into the task branch and push it. A merge keeps the old claim baseline, so the review would also cover commits from before this batch:` followed by today's merge commands and conflict note. The 1-case keeps today's merge commands and conflict note unchanged.
6. `test/run-preflight.test.mjs`: set `RESTART` to the release and claim commands; expect `[...RESTART, ...MERGE]` for the fixture without its own commit; keep `MERGE` alone for `ownCommit`; drop the `baseline` option and the case at line 89 because the claim baseline is no longer read; assert the PO-approval sentence and the old-baseline warning; keep the test that runs the merge commands as printed.
7. New `test/backlog-claim-restart.test.mjs` with `fixtures.claimed()`, `run` and `task` from `test/backlog-helpers.mjs` (local bare remote, no network). (a) Push a commit to main, `release` as `claude:coord`, `ready` as `human:robert`, then `claim` as `codex:w2`: exit 0, `origin/hb/task/DH-1` equals the new main head, `status.claim.baseline` and `status.batchBaseline` equal it, and stderr has one `note:` naming the branch, main, and both heads. (b) With a commit pushed to the task branch before the release: the branch head is unchanged and the new `claim.baseline` is the first claim's baseline, and stderr has no restart note. (c) After (a), release, ready and claim again on the equal head: the branch does not move and the note says it is already at the integration head. (d) The same as (a) with `next` as `codex:w2`: it takes the task, moves the branch and prints the same note. (e) A race: a one-shot `pre-push` hook in the project clone moves the remote task branch to a commit with a commit of its own before the first push runs; the leased push is rejected as stale, the retry sees the branch's own commit and leaves it in place. Assert the remote branch still equals the moved head, and that the claim either succeeds with the old baseline or fails without moving it. Use `run()` to inspect stderr and `task()` for the JSON reads.
8. `components/delivery/skills/hb-delivery/SKILL.md` step 5 gets one sentence on the claim restart and one on the refusal route; `docs/guide.md` (the claim bullets near "Releasing unfinished work", and the `hb run` preflight text near line 153) and the matching `README.md` claim and preflight paragraphs (lines 144 and 168) each get one sentence on the claim restart and one on the refusal offering release-and-claim-again first, the PO's approval it needs, and the old baseline a merge keeps. In `docs/workflows.md`, replace the "Stale task branch." bullet at lines 134-135 with the new route: release, the PO's approval, claim (which moves the branch and starts the baseline at the integration head), then the refusal's merge alternative.
9. Run the AC #6 commands, then record verify with the commands and results.
<!-- SECTION:PLAN:END -->

## Open Questions

<!-- SECTION:HB_QUESTIONS:BEGIN -->
<!-- SECTION:HB_QUESTIONS:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
- A claim is planned in `claimPlan` (`components/backlog/task.mjs:762`). Today it reads the origin branch from `model.refs`, which `fetchLedger` fills from `+refs/heads/hb/*:refs/remotes/origin/hb/*` (`components/backlog/lib/ledger.mjs:46`), and takes the baseline from the active claim or from the first claim receipt. A released task keeps its old claim receipt in the history, so a new claim reuses the old baseline; that is the trap.
- `casWrite` (`components/backlog/lib/ledger.mjs:227`) already builds one atomic push when the plan has `extraRefs`, and passes each `leases` entry as `--force-with-lease`. A lease mismatch is retried as contention, so the plan is re-evaluated against the fresh refs.
- Verified on git 2.56.0.windows.1 in a throwaway repo: `git push +<c>:refs/heads/task --force-with-lease=refs/heads/task:<a>` force-updated a branch another clone had moved to `<b>`, while the same push without `+` was rejected `! [rejected] ... (stale info)`, which `isRejection` already retries. So the move must carry no `+` and use the baseline sha as its source; containment makes it a fast-forward, so no force is needed.
- An unfinished release makes `validReceipts` drop the old claim and the PO decision (`components/backlog/lib/state.mjs:156`), so after release, approval and claim the new claim is the first valid one and its baseline becomes `batchBaseline` (`components/backlog/lib/state.mjs:329`). No state change is needed. A second claim while the holder's claim is still active is excluded: `activeClaim` keeps the first claim (`state.mjs:235`), so moving the branch there would not move the review window.
- The current refusal decides "no commits of its own" with `rev-list <claimBaseline>..<branch>` (`src/archon.mjs:285`). After the coordinator fast-forwards the stale branch, that range holds every commit since the old release, so the restart was not offered; containment in `origin/<integration>` is the correct test and is what the description means.
- `origin/hb/task/DH-2` is this project's integration branch: DH-96 to DH-99 all name it as `baseline` and `integration`, and it currently equals `origin/main` at 551574c9. Messages and tests therefore use the task's `integration` field, not a hard-coded `main`.
- Existing tests: `test/run-preflight.test.mjs:76-90` pins the current message order and the `baseline: false` case, and its fixture is built once per process with `snapshot`, so the whole file must be updated together. `test/backlog-claims-takeover.test.mjs:16` stays valid because its branch has its own commit.
- The behaviour was found with DH-19 on 2026-11-05: its branch dated from release 0.11.6 and the review against baseline 9ae676a2 failed. The working workaround was release, delete the branch on origin, approve and claim; with this task the delete is unnecessary, and `docs/workflows.md:134-135` still documents it.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
<!-- SECTION:FINAL_SUMMARY:END -->
