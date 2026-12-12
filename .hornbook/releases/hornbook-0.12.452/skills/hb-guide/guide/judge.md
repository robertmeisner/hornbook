# Hornbook guide: AI judge

`hb judge calibrate` runs the AI judge on past tasks whose outcome people already recorded and shows how often the judge agrees with them, how often it faults good work and how often it misses flawed work.

Some promises a task makes are checked by no test: a page that explains something, a picture, a plan. An AI judge can read
those, but before anyone relies on it a person needs to know whether it agrees with people. The trial answers that on
the project's own accepted work. It is never a gate: nothing waits for a judge result or is stopped by one, and it
writes nothing on the ledger.

## The judge

The `hornbook-judge` workflow reads one accepted task. Its evidence step takes the acceptance criteria that name no test
file (the rule `hb deliver` uses for its acceptance packet) and the change its owner first accepted: the range, base to
head, of the verify receipt that acceptance names, so work returned after acceptance is judged on what was returned and
not on its repair. `hb task show <id> --json` gives that change as `acceptedChange` (`base`, `head`, `integrated`,
`verify` and `at`), or null when the task has no acceptance. A fresh judge that cannot edit anything answers `met`,
`partly met` or `not met` for each criterion, with the evidence it saw, and the run keeps the answers in `answer.json`
in its artifacts. See [the workflows](../workflows.md) for its steps. One run is started with
`hb run hornbook-judge --task <id> --as <you>`.

## The trial

```
hb judge calibrate --as <you> [--count <n>] [--profile <id>] [--same-model] [--json]
```

It chooses up to `--count` accepted tasks (10 unless given) that have at least one criterion naming no test file and an
outcome people already know:

- **Known flawed**: the task was returned after acceptance (the returns `hb metrics` counts as `quality.returns`) or a
  repair task is linked to it with `hb task fixes`.
- **Known good**: the task was accepted at least 14 days ago and has neither.

At most half of the chosen tasks are known flawed, and the newest acceptances come first. An owner rejection is not a
known outcome: the rejected result was replaced by the one finally accepted.

A task is left out, and named with the reason, when its accepted change cannot be read (for example it reached DONE with
no recorded acceptance that names its change, as a migrated task can) or when the judge's own model built it. An AI that judges its own model's work
tends to favour it, so such a task is judged only with `--same-model`. The builder's model is the model of the
implementing steps of the task's `hornbook-task` runs; a task whose builder's model cannot be told (no build on record,
builds on more than one setup, or a release no longer kept) is judged and marked so.

Each task is judged by one `hb run hornbook-judge` run, one after another, started under `--as` and on `--profile` when
given (otherwise on the release's first allowed profile, as `hb run` chooses).

## How a task counts

A task counts as **judged flawed** when at least one of its criteria is `not met`, and as **judged good** otherwise.
`partly met` answers do not make a task flawed; they are counted and shown apart.

The report gives:

- the **agreement rate**: the share of judged tasks where the judge and people agree;
- the **false alarms**: tasks judged flawed that people know are good;
- the **misses**: tasks judged good that people know are flawed;
- the **partly met** answers, and on how many tasks;
- for each task its answers, the judge's profile and model, and the charged cost of its run.

`hb judge calibrate` prints this and keeps the same report, as JSON, in `judge/calibration-<time>.json` under the
project's state folder (ignored by git); `--json` prints that JSON. A judge run that fails is shown with its reason and
left out of the counts.

## Limits and cost

Before the first judge run the command prints the number of tasks and the estimated cost. The estimate per task is the
mean charged cost of the project's finished `hornbook-judge` runs, else of its `hornbook-recheck` runs, else the
release's run limit (`limits.runUsd`). The command refuses, before any run starts, when today's charged spend plus that
estimate would pass the day limit (`limits.dayUsd`), or when today's spend cannot be read. Each judge run is an ordinary
run and keeps the run and step limits.

Reading the project's run records and ledger history before the choice takes a minute or two on a large project.
