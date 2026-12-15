# Hornbook guide: A build tries its change on the newer main

Before review, a build runs the quick tier once more on its change merged with the newest integration branch, so a test that reached main after the claim and fails on the change goes back to the builder instead of failing at landing.

## When it runs

The implement stop check runs the trial once per try, only when the builder reported the work complete and the build's own checks passed (the quick tier, then the changed or full tier). It fetches `origin/<integration>`, writes the merge of the task head and that tip with `git merge-tree --write-tree`, and runs the project's check setup and then the `quick` tier of `checkTiers` in a detached temporary checkout of that merge, under a heavy-check slot. The task branch is never changed: nothing is merged, rebased or cherry-picked into it, no ref names the trial's merge commit and the temporary checkout is removed afterwards. The post-fix checks, the final gate and the lane check run no trial.

## What a failure means

A test file that fails in the trial runs alone (`singleTest`) on the merged tree, and one that fails there too runs alone on a checkout of the fetched tip:

- fails alone on the merged tree and not on the tip: the change's own failure. The stop check adds one `run:` item naming the test files and the log, saying the test is on `origin/<integration>` (read it with `git show origin/<integration>:<file>`) and that the fix goes in the task's own files without merging, rebasing or cherry-picking. The try does not pass, on the fast lane too, and the builder fixes it in the next try.
- fails alone on the tip too: main's own failure. It is listed in `main-trial.json` and not held against the try.
- passes alone on the merged tree: it failed only under load. It is listed and not held against the try.

## When it is skipped

The trial is skipped, with its reason, and the try's outcome is the same as without it, when the project has no `quick` tier, the fetch fails, `origin/<integration>` is already in the task head, the merge conflicts (hornbook-conflict handles that at landing), the temporary checkout cannot be added, the check setup fails there, the quick tier times out or fails without naming its failing test files, or more than 20 test files fail.

## The record

Each trial writes `main-trial.json` in the run's artifacts: `state` (`passed`, `failed` or `skipped`), `reason`, `integration`, the integration `tip`, the `mergedTree`, the change's own `failing` files, `mainsOwn`, `loadOnly`, the quick tier's `log` and time (`quickMs`), and `removeFailed` when a temporary checkout could not be removed (that does not fail the try). The logs are in `main-trial/` beside it. A leftover checkout of a killed run is an `hb-baseline-` folder that `hb clean` lists.

Why: of the 22 owner rejections for a test failing after the merge with main up to 2026-12-13, one failed on a rule main already held at the build's last stop check, which only this trial catches. Six failed on tests or files that reached main later, and 15 on a test in the build's own tree that its checks did not run. [The investigation](../investigations/dh-2170-merge-rejections.md) classifies each one (DH-2170).
