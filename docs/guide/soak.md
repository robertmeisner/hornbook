# Hornbook guide: Soak

`hb soak` says whether a release has run enough real work, without trouble, to be offered to other projects; this page names the two channels a release moves through and the seven conditions the command checks.

## Two channels

- **Development.** The integration branch. A new release is built and activated here after nearly every batch of accepted work, and only this project runs it.
- **Tagged versions.** A version offered to other projects. A release becomes one only after it has soaked: it has run real work in this project for a while, and `hb soak` reports every condition met.

## The command

`hb soak [<release-id>] [--work-fault <run-id>[,<run-id>...]]` judges the named release, or the active one when none is named, over the window from that release's latest activation in the state folder's `active.json` until now. It reads `active.json`, `runs.jsonl`, each run's `run-record.json` and the ledger's receipts, and changes, tags and publishes nothing. It works in any project that uses hb, code or not, since every such project keeps these records; each project runs it on its own records.

It prints one line per condition, `met` or `not met`, with what it found; then each blocked run it lists; then a last line naming every unmet condition. It exits 0 only when all seven conditions are met and 1 otherwise. A release with no activation in the history, or a `--work-fault` id that is not a listed blocked run, exits 1 naming it.

## The conditions

A run counts when its last `runs.jsonl` verdict line is dated after the activation and names the release or one activated since. A hornbook-selftest probe block, a run blocked as that workflow designs, is neither counted nor listed.

1. **A passed hornbook-groom run** in the window.
2. **A passed hornbook-task run** in the window.
3. **A landed task:** a ledger `verify` or `direct` receipt dated after the activation.
4. **Five finished runs:** passed or blocked, of any workflow.
5. **No blocked run the harness may have caused.** A blocked run whose cause is `harness` or `unclassified`, or whose run record cannot be read, is listed with its workflow, run id and first problem; runs blocked by the task or the provider are not. The condition is met only when the coordinator names every listed run with `--work-fault`, after judging it the work's own failure and recording that judgement in the notes of the task it concerns.
6. **No rollback:** `active.json` holds no `rollback` entry at or after the activation, the activation itself included.
7. **Two hours** since the activation.
