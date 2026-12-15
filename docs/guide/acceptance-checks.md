# Hornbook guide: Acceptance checks

`hb acceptance <id>` prints the test commands to run before you accept a delivered task: one command per test file its Acceptance Criteria name, for the commit its integration verified. It is the list the acceptance packet of `hb deliver` shows, without starting a delivery, so a coordinator accepting a task the pump landed never has to read the files off the task card or run the whole suite.

## The command

`hb acceptance <id> [--json]` reads the task, its last verify receipt the ledger counts (a receipt the ledger ignored is not evidence) and the active release. It names the test files the criteria name and gives each the release's `singleTest` command (for example `npm test -- <file>`), the same rule `hb deliver`'s packet uses (`acceptanceChecks`, see [landing](landing.md#acceptance-packet)): a file named without a folder, such as `daily-check-tools.test.ts`, becomes the one path the integrated commit tracks with that exact name, and a name no tracked file has, or several have, is listed as unresolved with its reason and gets no command.

It takes no lock, so it works while a landing holds the delivery lock; it writes nothing and runs no test. It is a read, so it works in a session that has not run `hb start` yet. Run the printed commands yourself, one at a time.

## Output

Standard output holds only the commands, one per line, so a script can run them. Standard error holds the integrated commit, each unresolved name with its reason (and, when several files match, every matching path), and the note that acceptance runs only these files and never the whole suite again.

`--json` prints one object on standard output: `task`, `version`, `stage`, `verify` (the receipt path), `integrated`, `files`, `unresolved`, `commands` and `note`. A refusal prints the same object with `commands: []` and a `reason`; a field it could not read is `null`.

## Exit codes

- `0`: at least one command was printed.
- `1`: there is no command to print, and nothing is printed on standard output: the task has no counted verify receipt, its verify receipt names no integrated commit, the criteria name no test file, the active release configures no `singleTest` command, or no named file resolves at the integrated commit. The reason is on standard error, or in `reason` with `--json`. A script that runs the output under `set -e` therefore stops instead of running the project's whole test command.
- `2`: the usage was wrong, for example no task ID.
