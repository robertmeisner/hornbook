# Hornbook guide: clean up successful runs

After a batch, compare the space used by successful and failed runs while keeping failed work for diagnosis. Run the preview from the project checkout. It fetches origin and lists what would go.

```sh
hb clean --completed-worktrees-only
```

Cleanup previews and retirement messages show worktree paths with native separators. On Windows, Git may list a checkout as `work/run` while hb shows `work\run`. Branch names keep their forward slashes.

Both this preview and ordinary `hb clean` show counts and estimated bytes. Add `--json` for `estimates.successful` and `estimates.failed`, each with `count` and `bytes`. Each eligible worktree counts once. File sizes exclude the top-level Git metadata and may differ from the disk space actually freed.

- **Successful** means every run using the checkout completed in Archon and passed in hb, with ordinary completion available.
- **Failed** means Archon reported failure and hb recorded a blocked verdict. An eligible checkout shared with passed runs counts once as failed. A [claimed coordinator stop](runs.md#cleanup-after-a-coordinator-stop) keeps the entire checkout out of both estimates, even after an answer, while recovery is outstanding. The separate JSON list `failed` reports removal errors.
- Missing or conflicting evidence, cancellations, interruptions, repaired refusals, retirements and special integration cleanup fall outside both estimates. The [ordinary safeguards](runs.md) still apply.

<a id="save-a-snapshot-for-overview"></a>

## Save a snapshot for the Setup page

```sh
hb clean --completed-worktrees-only --save-preview
```

This saves the two estimates and capture time locally for this project. The part Worktree space of [Setup](manual/setup.md#worktree-space) shows the last saved figures and their age. Refreshing the page reads that snapshot without running cleanup. Repeat the command to update it. An ordinary preview or removal leaves the saved figures unchanged.

## Confirm removal

```sh
hb clean --completed-worktrees-only --yes
```

This makes a new plan and checks the sharing runs, verdicts and checkout again before removal. Only successful worktrees and their attached local run branches can go. Failed worktrees, standalone and remote branches, workflow copies, message folders, browser folders, logs, records and releases stay. Review any reported failures before trying again.

Keep the narrow option on the confirmation command. Plain `hb clean --yes` has a broader selection and can retire failed work. The narrow option takes no worktree path and cannot be combined with `--archive` or `--records`. Use `--save-preview` only without `--yes`.
