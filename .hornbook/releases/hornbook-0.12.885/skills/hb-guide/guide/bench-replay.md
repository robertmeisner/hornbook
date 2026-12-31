# Hornbook guide: Replay benchmark

`hb bench-replay` chooses the project's own accepted tasks for a replay benchmark with `select`, checks and scores them with `validate` and `grade`, attempts each with the harness and a plain Claude Code session with `run`, and compares the two arms with `report`.

`hb bench-replay` measures the harness on the project's own accepted tasks instead of public ones. A replay is meant to
rerun an accepted task from the commit it started on and check the result against the tests that task added, or with a
grading command the project declares. This page covers choosing the tasks, grading an attempt, running the arms of the
comparison (the harness and direct arms, or the named arms of an arms file) and reporting on them. Only `run` calls a
model; the other commands call none and change nothing in the project.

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

The attempt's worktree is left exactly as it was. Every arm of a replay is graded by the same rule.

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
hb bench-replay run --set <replay-set.json> --work <dir> [--arms <arms.json>] [--model <provider>/<model>]
  [--effort <level>] [--cross-class] [--batch <k>] [--resume] [--approved <text>] [--json]
```

`run` attempts each instance of the replay set once per arm and writes one card per arm. Without `--arms` there are two
arms, `harness` and `direct`, so each instance is attempted twice; `--arms` names other arms (see **Named arms** below).
Every arm starts from the instance's baseline commit in a fresh repository fetched at that commit, so it holds the
baseline's history and nothing later: the held-back tests are absent or at their baseline content, and the accepted
change cannot be read. Every arm gets the same text, built by one function from the task as the ledger holds it: its
Description, then its Scope, then its numbered Acceptance Criteria.

- The `direct` arm is one headless Claude Code session (`claude` on PATH) in its own repository at the baseline, with the
  text as its prompt, as the direct arm of `hb bench` runs.
- The `harness` arm is a throwaway task delivered through `hb run` (the `hb` on PATH) in its own repository at the baseline,
  as the harness arm of `hb bench` is: groom, READY, claim, build and integrate. The text is the throwaway task's
  Description. Unlike `hb bench`, the throwaway project keeps the project's own checks, so the build's check-and-repair
  loop runs the real tests; the integrated head is graded.

**Named arms.** A project that builds its own harness on Hornbook can compare other sides, such as the base setup
against its own layer, or its harness with and without one of its rules. `--arms <arms.json>` names 2 to 4 arms:

```json
{ "arms": [
  { "name": "base", "kind": "harness", "overlay": "base-overlay" },
  { "name": "derived", "kind": "harness" }
] }
```

- `name` matches `^[a-z][a-z0-9-]{0,30}$`, is unique, does not end in `-head` and is not `cards` or `archon-home`. The
  arm's folders in the instance's work folder are `<name>`, `<name>-head` and `<name>-stream.jsonl`.
- `kind` is `harness` (a throwaway task through `hb run`, as the `harness` arm) or `direct` (one Claude Code session, as
  the `direct` arm). An arm runs on the run's model and effort unless a harness-kind arm names its own setup, below; a
  direct-kind arm always runs on the run's model.
- `overlay` is optional: a folder in the shape `hb ablate plan` writes for a variant. Its `files/` is copied over the
  arm's repository and each path listed in its `variant.json` `removed` is deleted. A relative overlay is read from the
  arms file's folder. A harness-kind arm gets its overlay after the throwaway's `hb init` and `hb apply` and before the
  setup commit; a direct-kind arm gets it as one commit on the baseline.
- An overlay may not change the harness's installed surface: an `hb-*` skill, the state folder, the installed workflows or
  another file the install ledger owns. The ledger is never edited, so when the overlay changed such a file the run stops,
  naming the paths, before that arm's first `hb run`.
- `profile` or `models` is optional on a harness-kind arm, and an arm names at most one of them: its own AI setup.
  `profile` names a provider profile defined in `providerProfiles` of the project's current `hornbook.json`. Its
  definition is copied into the arm's throwaway manifest with `allowed` set to that profile alone, the throwaway is
  trusted in the profile's Claude folder when it names one, and each groom, build and integration launch passes
  `--profile <it>` (`hb run --wait` never does). `models` names a `workflow-models.yaml` file, read from the arms file's
  folder; it replaces the throwaway's shared mapping. The providers the setup names are added to the throwaway's
  `agents`. An arm naming both, an unknown profile, an unreadable or malformed models file, a setup on a direct-kind arm
  or any other key is refused before anything starts. `batch.json` saves the profile's definition and the models file's
  text with the arm, so a `--resume` uses the same setup. Logins and keys stay as `hb run --profile` needs them.
- **The class rule.** Arms are compared on models of one class (the classes `hb metrics` uses, with the project's own
  `modelClasses` first). Before any arm starts, each step's model is compared across the arms, per mapping key: the
  arm's own entry for that key, else its `default`, and the run's model for an arm without a setup. A step whose model
  is the same on every arm is never refused. Where the models differ, their classes must be one known class; otherwise
  the run is refused, naming the step and each arm's model and class. `--cross-class` lets such a run go on, and the
  report then says the comparison is cross-class. A profile's own `modelClass` label is not read.
- Harness-kind arms run before direct-kind arms within an instance, whatever the declared order. A direct-kind arm takes
  its spending cap and release environment from the first harness-kind arm's throwaway, so its cap is the benchmark limit,
  $150; with no harness-kind arm its cap is that same $150 and its environment the run's model mapping.
- The first declared arm is the reference the report compares every other arm with.

An arms file that tries two setups on the project's own finished tasks, both frontier models, against the project's
model:

```json
{ "arms": [
  { "name": "today", "kind": "harness" },
  { "name": "sol", "kind": "harness", "profile": "codex-sol" },
  { "name": "mixed", "kind": "harness", "models": "mixed.yaml" }
] }
```

with `mixed.yaml` beside it:

```yaml
default: claude/opus
hornbook-groom.grill-*: codex/gpt-6.2-sol
```

`hb bench-replay run --set ../replay/replay-set.json --work ../replay/setups --arms ../replay/arms.json --model
claude/opus` then runs `today` on `claude/opus`, `sol` on the `codex-sol` profile and `mixed` with its grill steps on
Codex. Replacing `codex-sol` by a profile of `claude/haiku` is refused, since haiku is light and opus frontier, unless
`--cross-class` is given.

For the base-against-derived example above, `base-overlay/files/` holds the base setup's own files (an `AGENTS.md`
without the derived rules, say) and `base-overlay/variant.json` lists the derived layer's own skills to remove:

```json
{ "item": "base", "kind": "profile", "removed": [".claude/skills/derived-review"] }
```

`hb bench-replay run --set ../replay/replay-set.json --work ../replay/base-vs-derived --arms ../replay/arms.json` then
writes `<task>-base.json` and `<task>-derived.json` per instance, and the report shows `derived minus base`.

**Cards.** Each attempt is graded as `hb bench-replay grade` does and saved as `<work>/cards/<task id>-<arm>.json` with
exactly these fields:

- `task`, `arm` (`harness` or `direct` without `--arms`, else the arm's name), `sizeClass` and `kind` (from the replay set);
- `model` (`<provider>/<model>`) and `effort`, the run's own on every arm, so the arms of one run pair in the report;
- `setup`: `{ "profile": "<id>" }` for an arm on a profile, `{ "models": { "<key>": "<provider>/<model> [effort]" } }`
  for an arm on a models file, or `null` for an arm on the run's model. A card written without it reads as `null`;
- `solved` and `regressed`, from the grader; an arm that stopped before it produced a result is `solved: false` with
  `regressed: null` (unless an outside cause kept it from running, see below), and one the grader could not grade has both `null`, with the reason printed;
- `wallSeconds`, the time the attempt took, without grading; a change of the computer's clock during the attempt does not
  alter it;
- `costUsd`: for a direct-kind arm the session's `total_cost_usd`, for a harness-kind arm the sum of `costUsd` in the run
  records of its runs;
- `reviewRounds`: for a harness-kind arm the number of review steps in those run records, for a direct-kind arm 0;
- `grader`: `"tests"` when the held-back tests graded the attempt, else the declared `bench.grader` object;
- `score`: the declared grader's score, or `null` (always `null` with the tests grader, and when the attempt was not graded).

**Attempts that could not run.** Four outside causes say nothing about an arm, so an attempt they stop gets no card:

- the provider account reached its usage limit;
- the provider account has no credits left;
- the provider sign-in is missing, expired or refused;
- the workflow plugins are not ready.

The call ends there with an error and starts nothing more, because the next attempt would most likely stop the same way.
The error names the task, the arm, the cause, the cost so far where it is known, and the command that goes on. Put the
cause right, then run that command, `hb bench-replay run --work <dir> --resume`: finished cards stay, and the stopped
attempt starts again from its baseline commit, so what it had already spent is spent again.

Every other stop keeps its card with `solved: false`: a failed check, the spend cap, a missing program and any cause hb
does not recognise. hb reads the cause from its own run records and from the last error Claude Code reports, never from
what a session writes, so a session that only talks about a usage limit counts as an attempt.

Options:

- `--model <provider>/<model>` and `--effort <level>` choose the run's model and effort, which every arm without its own
  setup uses. Without them the project's release names them, and the effort defaults to `high`. When the arms include a
  direct-kind arm (as a run without `--arms` does), the provider must be `claude`, as for `hb bench`; harness-kind arms
  alone run on any provider. A refused provider, or no model at all, is refused before anything starts.
- `--cross-class` lets arms whose models for a step are of different classes run, as the class rule above says. It is
  saved in `batch.json`, and the report says the comparison is cross-class.
- `--arms <arms.json>` names the arms, as above. It is checked before anything starts: a malformed file, a bad name, an
  unknown kind or a missing overlay folder is refused. `batch.json` saves the parsed arms with absolute overlay paths.
- `--work <dir>` holds the settings (`batch.json`), the cards, each instance's arm repositories and the direct sessions'
  streams. It must be outside every git work tree. A work folder that already holds a run is refused without `--resume`.
- `--batch <k>` runs at most `k` instances that still lack a card in this call.
- `--resume` continues the run saved in `--work` with its saved settings; a different `--set`, `--model`, `--effort` or
  `--cross-class`, or an `--arms` file whose arms differ from the saved ones, is refused. Arms that have a card are skipped, so a finished
  instance starts nothing; an arm a stopped call left without a card, also one an outside cause kept from running, starts
  again from the beginning, its old folder and session stream kept aside as `<name>.interrupted-<id>`.
- `--json` prints the work folder, the number of instances and the cards; without it the command prints one line per
  card and how many instances are finished.

**The approval rule.** A run of more than 4 attempts (instances times arms) is refused before anything starts unless
`--approved <text>` carries the owner's recorded approval, because paid heavy benchmark runs are the owner's decision.
Without `--arms` that is a replay set of more than 2 instances; with 3 or 4 arms, more than 1 instance. The
text is saved as `approved.txt` in the work folder, and a `--resume` of that run uses it.

**The plan view.** Before deciding on a run, see what it holds and what it may cost:

```sh
hb bench-replay run --plan --set <replay-set.json> [--arms <arms.json>] [--model <provider>/<model>]
  [--effort <level>] [--cross-class] [--json]
```

`--plan` reads the set, the arms, the model and the effort as a run does, then prints the number of tasks and attempts,
each arm's setup (its provider profile, its step models, or the run's model), whether a run would need `--approved`, and
an estimated cost. A harness-kind arm is estimated by what the replayed tasks cost when they were first delivered: the
sum of the USD of the runs the project's run journal and run records attribute to each task, the same join `hb profile`
uses. A task with no recorded cost is named and counted as unknown. A direct-kind arm is estimated at its cap: the
benchmark limit of $150 per attempt, times the tasks. The estimate is no token price or per-model rate.

The plan view works at any size without `--approved`, needs no `--work`, takes no claim, creates no folder and starts no
`hb` or `claude` program, so it spends nothing. `--json` prints the same facts as JSON. A real run's approval rule is
unchanged.

## Report

```sh
hb bench-replay report --work <dir> [--json]
```

`report` reads the cards in `<work>/cards` and writes two files in the work folder: `report.md` for people and
`scorecard.json` for tools such as the rule-ablation command. It changes no card, starts no arm or grader and calls no
model. It compares every arm with the reference arm: the first arm of the `--arms` file saved in `batch.json`, or
`direct` when the run saved no arms, as a run without `--arms` does.

- **Setups.** The report's header names each arm's setup from its cards: `profile <id>`, `models <key> <model>, ...` or
  `the run's model`. A run saved with `--cross-class` adds a `Cross-class` line, since its arms' models for some step are
  of different classes.
- **Cohorts.** Cards of another run model, effort or grader are reported in a section of their own and never pooled, so
  each section compares the arms of one run model, one effort and one grader; an arm's own setup is named above. The section heading names all three, and every row
  names the model and effort. A card without a `grader` field, written before cards had one, counts as graded by `tests`.
- **Pairs.** Within a cohort, a task with a card for both an arm and the reference arm is a pair of that arm; without
  `--arms`, a task with a card for both arms. A task missing any arm's card is listed under its cohort and left out of
  the pairs it lacks. Every number below is taken over the pairs only.
- **Groups.** For each arm other than the reference, in declared order, each cohort is reported overall, per size class
  (S, M, L, XL as present) and per kind of work (`code` or `docs`), headed `<arm> minus <reference>`. For the arm and the
  reference a group gives the solve rate, the regression rate (both over the cards graded yes or no), the median wall
  time and the cost. For the pairs it gives the arm's solve rate minus the reference's (without `--arms`, the
  harness solve rate minus the direct solve rate), with its 95% bootstrap interval, as `hb bench` computes it; a pair
  with an ungraded card is excluded from that difference. Each group names its `arm` and `reference`.
- **Cost.** Each arm shows the total when every card has a cost, including `$0.00` for zero. If some costs are missing,
  it shows the known sum and how many cards lack a cost, such as `$2.00 known, 1 of 2 unknown`. If none has a cost,
  it shows `unknown`. In JSON, `totalCostUsd` is the known sum or `null` when none is known, and `unknownCosts` counts
  the cards without a cost in that arm and group.
- **Evidence.** A group with fewer than 5 compared pairs is labelled `not enough evidence`, whatever its numbers say.
- `--json` prints the work folder, the two file paths and the cohorts. Without it the command prints the report.

`scorecard.json` holds `schema`, `reference`, `arms` (every arm's name, the reference first), `cards` (every card with
exactly the card fields above) and `cohorts`, the same groups `--json` prints.

**What the report does not prove.** The comparison is measured on one project, so it says nothing about how the harness
does on other projects or kinds of work. Its grader is that project's own: its tests, or the command it declares as
`bench.grader`. An arm that the grader calls solved solved the task as that grader sees it, and a gap the grader misses is
invisible to every arm. Samples are small, so a difference whose interval
spans zero, or a group labelled `not enough evidence`, is not a result either way.
