# Hornbook guide: Acceptance checks

`hb acceptance <id>` prints the test commands to run before you accept a delivered task: one per test file its Acceptance Criteria name, for the commit its integration verified, without starting a delivery or running the whole suite.

It is the list the acceptance packet of `hb deliver` shows, so a coordinator accepting a task the pump landed never reads the files off the task card.

## The command

`hb acceptance <id> [--json]` reads the task, its last verify receipt the ledger counts (a receipt the ledger ignored is not evidence) and the active release. It names the test files the criteria name and gives each the release's `singleTest` command (for example `npm test -- <file>`), the same rule `hb deliver`'s packet uses (`acceptanceChecks`, see [landing](landing.md#acceptance-packet)): a file named without a folder, such as `daily-check-tools.test.ts`, becomes the one path the integrated commit tracks with that exact name, and a name no tracked file has, or several have, is listed as unresolved with its reason and gets no command.

It takes no lock, so it works while a landing holds the delivery lock; it writes nothing and runs no test. It is a read, so it works in a session that has not run `hb start` yet. Run the printed commands yourself, one at a time.

## What the review answered

Many criteria name no test file, so no command can show whether they hold. The reviewer of a build answers each of them, except those marked `after-landing:` at their start or right after their `Check:`, and says in one short line where it looked or what kept it from seeing it. `hb acceptance` lists these answers before the decision, and `hb deliver`'s packet holds the same list as `reviewAnswers`. The open ones come first:

1. `not met`: the reviewer looked and the criterion does not hold.
2. `cannot tell from here`: the reviewer could not see it, for example because it needs another platform or a person.
3. `no answer`: the reviewer was asked and left this criterion out.
4. `met`: the reviewer looked and the criterion holds.

Each line names the criterion's number, the answer, the place and the commit the reviewer looked at. The list covers every round of the last build, and an answer of a later round replaces an earlier one. No list means that the review was not asked, because it ran on an older release or was recorded by hand, that every criterion names a test file, or that a review receipt could not be read.

The answers are information for you and decide nothing: none of them stops a build, and `met` is the reviewer's word, so look at the place it names when the criterion matters.

## Output

Standard output holds only the commands, one per line, so a script can run them. Standard error holds the integrated commit, each unresolved name with its reason (and, when several files match, every matching path), the [answers of the build review](#what-the-review-answered), also when there is no command to print, and the note that acceptance runs only these files and never the whole suite again.

`--json` prints one object on standard output: `task`, `version`, `stage`, `verify` (the receipt path), `integrated`, `files`, `unresolved`, `commands`, `note` and `reviewAnswers` (the answers of the build review in the order above, each with `criterion`, `answer`, `place` and `commit`; `null` when the review was not asked or could not be read, and an empty list when every criterion names a test file). A refusal prints the same object with `commands: []` and a `reason`; a field it could not read is `null`.

## Exit codes

- `0`: at least one command was printed.
- `1`: there is no command to print, and nothing is printed on standard output: the task has no counted verify receipt, its verify receipt names no integrated commit, the criteria name no test file, the active release configures no `singleTest` command, or no named file resolves at the integrated commit. The reason is on standard error, or in `reason` with `--json`. A script that runs the output under `set -e` therefore stops instead of running the project's whole test command.
- `2`: the usage was wrong, for example no task ID.
