# Hornbook guide: Move selected tasks to a new integration branch

Use `hb task retarget` to preview selected tasks and move eligible ones in one ledger commit. Active work stays on its branch. The [default for new tasks](tasks.md#everyday-use), roles, landing permissions and code branches stay unchanged.

## Preview a phase

Run `hb task list --json` and copy the full `ledger` value into the command in place of `REV`. Name every task in this phase. Wildcards are refused. Parents, children and dependents never join the selection automatically.

```sh
hb task retarget APP-3 APP-4 --from main --to release/next --expect-ledger REV --as claude:coord --json
```

Omit `--json` for one line per task. Check the version, stored baseline and integration, effective target, proposed fields and next stage. Dependencies and path conflicts help you plan the order of work. They do not prevent a move or waive later claim checks.

Preview and confirmation check for launch reservations and pending attempts shared by the repository, then read the run journals in the primary checkout and its linked worktrees. A groom that is still starting or paused keeps its task on the current branch.

- **Move** applies to an idle leaf at IDEA, REFINING or READY whose stored and effective integration both match `main`. A baseline of `main` moves too. A separate starting point stays exactly as recorded. Leave a task out if it should still land on the old branch.
- **Skip** explains an existing destination, another source, a retired target, a parent, a hold, a pause, a claim (even an expired lease), unfinished task branch commits, an unfinished run or launch, or a later or closed stage. A task with expected children or split drafts from a completed groom at its current version counts as a parent even before its first child exists. Keep work on hold until its original reason is resolved.
- **Blocker** on any proposed move stops the whole write. Check the destination head on the workflow remote, including a [private route](tasks.md#private-workflow-remote). Its manifest must be valid JSON without a byte order mark. The branch must permit landing and any `integration.mergeMessageSuffix` must pass the landing checks. [The landing list](landing-gap.md) must name a coordinator or product owner (PO) in force on **each** moving task. Recorded delegates count. Pools do not.

## Confirm the reviewed list

Give the PO the preview, including its task order, branch names, full ledger revision and `digest`. Replace `REV` and `DIGEST` with those exact values. The person or agent confirming needs PO authority on every proposed move, directly or through recorded delegation. The digest identifies the plan and grants no permission.

```sh
hb task retarget APP-3 APP-4 --from main --to release/next --expect-ledger REV --as human:pat --confirm DIGEST --reason "Phase one"
```

Add `--dry-run` to the confirmation command to check the write without committing. Keep the reason even for a dry run. If it begins with two dashes, use `--reason=--text`.

A changed selection, ledger revision, destination tip or launch can invalidate the preview. If hb cannot read the ledger settings, it stops because it cannot check retired targets. Resolve the cause of any refusal and start again with a fresh list and preview. No moves means no commit. The command starts no workflows.

## Check the result and continue

Read `hb task list --json` again. Repeat the preview with the new revision. Moved tasks now show as already targeted. Check each with `hb task status APP-3` and `hb task history --task APP-3`, substituting its ID.

An idea stays at IDEA until selected for refinement. A REFINING or READY task receives a scope change requesting a new groom and a draft of the new version. It needs fresh independent review and PO approval before READY. Returning to a version previously selected for the fast lane restores the full review route. A parent's or dependent's displayed stage can follow the change without a new target or receipt. Preview the next phase separately.

On installations without this command, follow the [single-task correction procedure](landing.md#correcting-a-tasks-integration-target). For an approved task the PO or delegate records a scope change with `--regrill`, edits and saves the task, then obtains fresh review and READY approval. Preserve any distinct baseline.
