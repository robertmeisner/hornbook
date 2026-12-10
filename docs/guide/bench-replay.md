# Hornbook guide: Replay benchmark

`hb bench-replay` measures the harness on the project's own accepted tasks instead of public ones. A replay is meant to
rerun an accepted task from the commit it started on and check the result against the tests that task added, or with a
grading command the project declares. This page covers choosing the tasks, grading an attempt, running both arms of the
comparison and reporting on them. Only `run` calls a model; the other commands call none and change nothing in the project.

## Selecting tasks

```sh
hb bench-replay select [--source tests|landed] [--classes M,L] [--limit <n>] [--seed <text>] --out <file> [--json]
```

A task can be replayed when all of these hold:

- it is DONE and has a landing receipt (`hb task landed`);
- its accepted change contains test files, unless `--source landed` is given. The accepted change is `git diff --name-only <baseline> <integrated>`:
  the baseline is the task's claim baseline, and the accepted commit is the landing's `integrated` commit, the head
  that was verified and accepted. Commits that reached the integration branch later never count;
- its size class, as `hb task show` reports it, is one of `--classes`.

A test file is a changed file under a `test/`, `tests/` or `__tests__/` folder, or one named `*.test.*`, `*_test.*` or
`test_*`.

- `--source` chooses which landed tasks count. `tests`, the default, keeps only tasks whose accepted change contains
  test files. `landed` keeps every DONE, landed task in the chosen classes, with or without test files, for a project
  whose work is judged by a review or a rubric; the baseline, landing receipt and size class conditions still apply.
  An instance with no test files needs a declared grader (DH-1656) before it can be validated or graded: until then
  `validate` marks it invalid, and `run` attempts it but cannot grade it, so validate the set first.
- `--classes` takes a comma-separated list of the size classes `S`, `M`, `L` and `XL`. The default is `M,L`, because
  long multi-file tasks are where the harness is expected to help most.
- `--limit <n>` keeps at most `n` tasks. Without `--seed` these are the most recently accepted tasks. With
  `--seed <text>` the choice is a seeded sample, so the same seed on the same ledger picks the same tasks.
- `--out <file>` is where the replay set is written, as JSON. It must be outside every git work tree, as
  `hb bench --work` must be. The command writes nothing else: no ledger entry, ref or project file.
- `--json` prints the replay set. Without it, the command prints one line per task and the path it wrote.

The replay set holds the ledger commit read, the `source`, classes, limit and seed used, the number of eligible tasks, and one
entry per task with its `id`, `title`, `baseline`, `accepted` commit, `acceptedAt` time, `tests` (the test files of the
accepted change, empty when `--source landed` kept a task without any), `size` class and `kind`. `kind` is `docs` when every changed file is a Markdown file or under `docs/`,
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

**A grader the project declares.** A project whose work is judged by a rubric or a review record rather than by tests
names its own grading command as `bench.grader` in its `hornbook.json`:

```json
{ "bench": { "grader": { "command": ["node", "tools/grade-review.mjs", "{worktree}", "{task}"], "version": "review-1" } } }
```

`validate`, `grade` and `run` then use that command instead of `checkTiers.singleTest`, and do not read `checkTiers`. The
grader is read from the project's own checkout, so one grader judges every instance of a set. In `command`, `{worktree}`
is replaced by a scratch copy of the tree to grade, `{task}` by the task id and `{set}` by the replay-set path. It runs with
the project as its working folder and the check time limit, and prints one JSON object:

```json
{ "solved": true, "regressed": false, "score": 0.8, "reason": "the review record approves the change" }
```

`solved` is required and must be `true` or `false`; `regressed` (`true`, `false` or `null`), `score` (a number) and
`reason` are optional. An exit other than 0, output that is not such an object, or a missing or non-boolean `solved` is an
error naming the grader command and the cause. The instance's held-back test files are neither needed nor copied in, so an
instance with `tests: []` can be validated and graded.

- `validate` marks an instance valid when the grader says not solved on the baseline commit and solved on the accepted
  commit; otherwise `not red at baseline` or `not green at accepted`. The full check is not run.
- `grade` prints the grader's `solved`, `regressed` (`null` when it gives none), `score` (`null` when it gives none) and
  `grader`, the declared object. Without a declared grader `grade` prints `task`, `solved` and `regressed` as above.

An example grader that reads a review record instead of tests, `tools/grade-review.mjs`:

```js
import fs from 'node:fs';
import path from 'node:path';
const [worktree] = process.argv.slice(2);
const file = path.join(worktree, 'review.json');
const review = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
console.log(JSON.stringify({ solved: review.approved === true, score: review.score, reason: review.summary }));
```

## Running

```sh
hb bench-replay run --set <replay-set.json> --work <dir> [--model <provider>/<model>] [--effort <level>] [--batch <k>]
  [--resume] [--approved <text>] [--json]
```

`run` attempts each instance of the replay set twice, once per arm, and writes one card per arm. Both arms start from the
instance's baseline commit in a fresh repository fetched at that commit, so they hold the baseline's history and nothing
later: the held-back tests are absent or at their baseline content, and the accepted change cannot be read. Both arms get
the same text, built by one function from the task as the ledger holds it: its Description, then its Scope, then its
numbered Acceptance Criteria.

- The `direct` arm is one headless Claude Code session (`claude` on PATH) in its own repository at the baseline, with the
  text as its prompt, as the direct arm of `hb bench` runs.
- The `harness` arm is a throwaway task delivered through `hb run` (the `hb` on PATH) in its own repository at the baseline,
  as the harness arm of `hb bench` is: groom, READY, claim, build and integrate. The text is the throwaway task's
  Description. Unlike `hb bench`, the throwaway project keeps the project's own checks, so the build's check-and-repair
  loop runs the real tests; the integrated head is graded.

Each attempt is graded as `hb bench-replay grade` does and saved as `<work>/cards/<task id>-<arm>.json` with exactly these
fields:

- `task`, `arm` (`harness` or `direct`), `sizeClass` and `kind` (from the replay set);
- `model` (`<provider>/<model>`) and `effort`, the same for both arms;
- `solved` and `regressed`, from the grader; an arm that stopped before it produced a result is `solved: false` with
  `regressed: null`, and one the grader could not grade has both `null`, with the reason printed;
- `wallSeconds`, the time the attempt took, without grading;
- `costUsd`: for the direct arm the session's `total_cost_usd`, for the harness arm the sum of `costUsd` in the run
  records of its runs;
- `reviewRounds`: for the harness arm the number of review steps in those run records, for the direct arm 0;
- `grader`: `"tests"` when the held-back tests graded the attempt, else the declared `bench.grader` object;
- `score`: the declared grader's score, or `null` (always `null` with the tests grader, and when the attempt was not graded).

Options:

- `--model <provider>/<model>` and `--effort <level>` choose the one model and effort both arms use. Without them the
  project's release names them, and the effort defaults to `high`. The provider must be `claude`, as for `hb bench`; any
  other provider, or no model at all, is refused before anything starts.
- `--work <dir>` holds the settings (`batch.json`), the cards, each instance's two repositories and the direct session's
  stream. It must be outside every git work tree. A work folder that already holds a run is refused without `--resume`.
- `--batch <k>` runs at most `k` instances that still lack a card in this call.
- `--resume` continues the run saved in `--work` with its saved settings; a different `--set`, `--model` or `--effort` is
  refused. Arms that have a card are skipped, so a finished instance starts nothing; an arm a stopped call left without a
  card starts again, its old folder kept aside as `<folder>.interrupted-<id>`.
- `--json` prints the work folder, the number of instances and the cards; without it the command prints one line per
  card and how many instances are finished.

**The approval rule.** A replay set of more than 2 instances is refused before anything starts unless
`--approved <text>` carries the owner's recorded approval, because paid heavy benchmark runs are the owner's decision. The
text is saved as `approved.txt` in the work folder, and a `--resume` of that run uses it.

## Report

```sh
hb bench-replay report --work <dir> [--json]
```

`report` reads the cards in `<work>/cards` and writes two files in the work folder: `report.md` for people and
`scorecard.json` for tools such as the rule-ablation command. It changes no card, starts no arm or grader and calls no
model.

- **Cohorts.** Cards of another model, effort or grader are reported in a section of their own and never pooled, so each
  section compares the arms on one model, one effort and one grader. The section heading names all three, and every row
  names the model and effort. A card without a `grader` field, written before cards had one, counts as graded by `tests`.
- **Pairs.** Within a cohort, a task with a card for both arms is a pair. A task with only one arm's card is left out of
  the pairs and listed under its cohort. Every number below is taken over the pairs only.
- **Groups.** Each cohort is reported overall, per size class (S, M, L, XL as present) and per kind of work (`code` or
  `docs`). For each arm a group gives the solve rate, the regression rate (both over the cards graded yes or no), the
  median wall time and the total cost. For the pairs it gives the harness solve rate minus the direct solve rate, with its
  95% bootstrap interval, as `hb bench` computes it; a pair with an ungraded card is excluded from that difference.
- **Evidence.** A group with fewer than 5 compared pairs is labelled `not enough evidence`, whatever its numbers say.
- `--json` prints the work folder, the two file paths and the cohorts. Without it the command prints the report.

`scorecard.json` holds `schema`, `cards` (every card with exactly the card fields above) and `cohorts`, the same groups
`--json` prints.

**What the report does not prove.** The comparison is measured on one project, so it says nothing about how the harness
does on other projects or kinds of work. Its grader is that project's own: its tests, or the command it declares as
`bench.grader`. An arm that the grader calls solved solved the task as that grader sees it, and a gap the grader misses is
invisible to both arms. Samples are small, so a difference whose interval
spans zero, or a group labelled `not enough evidence`, is not a result either way.
