# Hornbook guide: Which release will a new task use?

Read the release line in `hb brief`, the plain `hb start` screen or `hb doctor --all`. For example, suppose you activated release B on `work` and pushed it to `origin/work`. The remote default is `main`, but the backlog ledger names `hb/integration` for new tasks.

```text
work B (committed, pushed on origin/work). Default task (cached) origin/hb/integration A at 61ad3f0123, activation absent, remote default origin/main. Next: ask the coordinator to compare the activation with origin/hb/integration before updating it
```

Plain `hb doctor` prints the line only when somebody has to act on it.

A new task without an override would read **A** at that tip. The coordinator can check the history of `origin/hb/integration` for the activation before deciding whether to bring B there. A launch can still stop because the checkout holds B. Existing tasks can have their own base and runs in progress keep their release.

## What the evidence means

- **Checkout.** The first name is the work branch or detached HEAD. The release comes from the working copy. When the activation has uncommitted changes, any push result refers to the last saved activation.
- **Push.** hb checks the remote tracking branch for the saved activation commit. A local upstream such as `main` provides no push evidence, so hb names it and reports `push unknown`. On a private workflow route hb checks the same work branch on that route and names a different Git upstream separately. Only the owner publishes to public origin by hand.
- **Default task.** hb reads `integration` from the selected workflow remote's cached `hb/backlog` settings. A readable settings object with that field omitted means `main`. The remote's default branch and the branch of the primary checkout can both be different. A project without the backlog component has no such settings, so `hb doctor` compares with the remote's default branch. The checkout check in a [version notice](updating.md) still checks its own branch.
- **Release and history.** At the observed tip, `ledger.json` names the run release and `active.json` records the activation, under `.hornbook/` or the older `.harness/`. Matching names alone cannot prove that a particular commit arrived. A different activation can have the same name, and a later release can replace one already in the history.

## When to check again

In a shallow clone, the oldest visible commit may have inherited the activation. If history ends there, hb can still show the release at the target tip, but activation ancestry stays unknown. `hb brief` and `hb doctor` then name the `git fetch --unshallow` command that brings the rest; run it and check again.

The comparison uses local Git objects and adds no fetch. With `--no-fetch` or after a failed fetch, cached facts can be old. When connected, run `hb brief` again and check the named remote, branch and tip. For a missing tracking ref follow the fetch guidance. On a private route check access to the private remote and run `hb task list` first. Leave public origin alone.

If the workflow route, ledger, tip or release records cannot be verified, resolve the reported gap before deciding on an update. Without a verified workflow route, the checkout check still compares with the integration branch of this computer, the local branch, and leaves out only the remote one: a checkout that lacks a release which your hb made on that branch is refused, and the refusal and `hb doctor` name the merge that brings it in. Doctor can show a local fallback for older installations. It checks workflow plugin folders on the same observed base and labels any fallback. A specific run checks its own base during [preflight](runs.md).

In `hb brief --json` and `hb doctor --json`, read `release.id`, `committed`, `activation`, `upstream` and `pushed` alongside `release.target`. The target gives the remote, branch, tip, release and `containsActivation` when known. A null ancestry result means unknown. Look for `target.unavailable` and `release.next` before relying on the result. `hb start --json` keeps the task script's summary.
