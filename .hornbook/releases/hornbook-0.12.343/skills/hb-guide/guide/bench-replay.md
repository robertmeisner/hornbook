# Hornbook guide: Replay benchmark

`hb bench-replay` measures the harness on the project's own accepted tasks instead of public ones. A replay is meant to
rerun an accepted task from the commit it started on and check the result against the tests that task added. This page covers
the first step, choosing the tasks. It calls no model and changes nothing in the project.

## Selecting tasks

```sh
hb bench-replay select [--classes M,L] [--limit <n>] [--seed <text>] --out <file> [--json]
```

A task can be replayed when all of these hold:

- it is DONE and has a landing receipt (`hb task landed`);
- its accepted change contains test files. The accepted change is `git diff --name-only <baseline> <integrated>`:
  the baseline is the task's claim baseline, and the accepted commit is the landing's `integrated` commit, the head
  that was verified and accepted. Commits that reached the integration branch later never count;
- its size class, as `hb task show` reports it, is one of `--classes`.

A test file is a changed file under a `test/`, `tests/` or `__tests__/` folder, or one named `*.test.*`, `*_test.*` or
`test_*`.

- `--classes` takes a comma-separated list of the size classes `S`, `M`, `L` and `XL`. The default is `M,L`, because
  long multi-file tasks are where the harness is expected to help most.
- `--limit <n>` keeps at most `n` tasks. Without `--seed` these are the most recently accepted tasks. With
  `--seed <text>` the choice is a seeded sample, so the same seed on the same ledger picks the same tasks.
- `--out <file>` is where the replay set is written, as JSON. It must be outside every git work tree, as
  `hb bench --work` must be. The command writes nothing else: no ledger entry, ref or project file.
- `--json` prints the replay set. Without it, the command prints one line per task and the path it wrote.

The replay set holds the ledger commit read, the classes, limit and seed used, the number of eligible tasks, and one
entry per task with its `id`, `title`, `baseline`, `accepted` commit, `acceptedAt` time, `tests` (the test files of the
accepted change), `size` class and `kind`. `kind` is `docs` when every changed file is a Markdown file or under `docs/`,
and `code` otherwise. `skipped` lists a landed task whose landing receipt or commits git cannot read, with the reason.

The command reads the ledger that was last fetched and does not fetch it; run `hb task list` first for the newest one.

## Grading

```sh
hb bench-replay validate --set <replay-set.json> [--task <id>] [--json]
hb bench-replay grade --set <replay-set.json> --task <id> --worktree <dir> [--json]
```

Both commands work in scratch copies under the system temporary folder and remove them at the end; they change no
project file, worktree, ref or ledger entry, and call no model. The test and full commands come from the scratch copy's
own `hornbook.json`: `checkTiers.singleTest` runs one held-back test file, and every command of `checkTiers.full` makes up
the full check. A project without `checkTiers.singleTest` is refused, because solved and regressed could not be told
apart. The held-back tests are the instance's `tests` that exist at its accepted commit; when some of them have a test
name (`*.test.*`, `*_test.*` or `test_*`), only those run and the others are copied in as helpers.

**The validity rule.** `validate` marks an instance valid only when all three hold, and otherwise gives the first reason
that fails:

- the held-back tests, copied from the accepted commit onto the baseline commit, do not all pass (`not red at baseline`);
- they all pass at the accepted commit (`not green at accepted`);
- the full check passes at the accepted commit (`full check fails at accepted`).

`--task` validates one instance; `--json` prints each instance's `id`, `valid` and `reason`.

**Grading an attempt.** `grade` copies the attempt's `--worktree` (without `.git`; `node_modules` is linked), copies the
held-back tests in from the accepted commit and prints:

- `solved`: `true` when every held-back test passes on the attempt;
- `regressed`: `true` when the full check, run on the attempt again without those copied files, fails although it passes
  at the baseline commit. It is a yes or no per attempt, not a count of tests.

The attempt's worktree is left exactly as it was. Both arms of a replay are graded by the same rule.
