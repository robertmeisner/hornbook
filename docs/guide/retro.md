# Hornbook guide: Delivery retrospective

The read-only `hornbook-retro` workflow, started by hand with `hb run hornbook-retro --as <you>`, writes a delivery retrospective and a list of proposals; `hb pump` also starts it at the `deliveryRetro` cadence in `hornbook.json`.

The `hornbook-retro` workflow looks back over the delivery of the last seven UTC days, today included, against the seven days before them. It writes a short report and a list of proposals for the coordinator, who decides what to do with each. Every proposal waits until that decision is recorded, and hb names the reports that still wait. The workflow only reads: it changes no file, task or remote, and it never contacts GitHub or publishes anything. [Workflows explained](../workflows.md#hornbook-retro-write-a-delivery-retrospective) shows its steps.

## Running it

`hb pump` starts it by itself at the pace the project sets (see [Cadence](#cadence)). Start it by hand at any other time, for example after a batch of acceptances:

```bash
hb run hornbook-retro --as claude:me
hb run --check <run-id> --as claude:me
```

It needs no `--task` and no message. A passed run leaves three files in its artifacts folder: `evidence.json`, `retro-report.md` and `proposals.json`.

## Cadence

`hb pump` starts one `hb run hornbook-retro --as <its actor>`, with no task, at the first of these thresholds reached since the last retrospective that passed. Set them under `deliveryRetro` in the project's `hornbook.json`:

| Key | Meaning | Default |
|---|---|---|
| `deliveryRetro.everyHours` | hours since the last retrospective | 72 |
| `deliveryRetro.everyAccepted` | tasks that reached DONE since then | 10 |
| `deliveryRetro.everyLanded` | lanes landed and `hornbook-integrate` runs passed since then | 10 |
| `deliveryRetro.off` | `true` switches the cadence off | `false` |

Each threshold is a positive integer, or `null` to leave it out; a key you leave out keeps its default. For example `"deliveryRetro": { "everyHours": 168, "everyLanded": null }` runs it weekly or after 10 accepted tasks, and `"deliveryRetro": { "off": true }` stops the pump from starting it. Any other key or value is refused with a message naming the key, by `hb build` and by the pump, which then starts no retrospective and says so once.

The last retrospective is read from the run journal (`.hornbook/runs.jsonl`): the newest passed `hornbook-retro` verdict. With none, the period starts at the journal's first recorded run. The pump reads the setting from `hornbook.json` when it looks, at most every 15 minutes, so a change applies without a new release. It takes no build or groom place, starts none while one runs, records the run's verdict when it ends as it does for builds, and starts one run per period: a run that fails is not started again by that pump, and its `recorded` line shows it to you.

When twice one of these thresholds has passed and no retrospective is running, for example because the project has no pump, `hb brief` says in one line that the delivery report is overdue, with the date of the last one and the command that writes it.

## Which reports still wait

A proposal waits until it is filed or decided (see [Deciding each proposal](#deciding-each-proposal)). `hb brief` and `hb start` show one line for each report of the last seven times 24 hours in which a proposal waits:

```text
delivery report <run-id> of 2026-12-26: 2 of 3 proposals wait for a decision; list them with hb retro <run-id>
```

The line goes away once each proposal is filed or decided, or when the report is older than that. A report whose proposals or decisions cannot be read is named too, with the reason, because how many wait is then unknown. `hb brief --json` carries the same list as `retroWaiting`: `{ run, at, waiting, total }` for each report, or `{ run, at, reason }` for an unreadable one.

`hb pump` prints the line once per report as a `NEEDS COORDINATOR` line, not in every cycle and not again after a restart. It looks at most every 15 minutes. Waiting reports are named also when `deliveryRetro.off` is `true`, since that setting only stops new reports.

## What it reads

The `evidence` step runs four read-only commands on the project's main checkout, where the run journal (`.hornbook/runs.jsonl`) is kept, and writes what they say into `evidence.json`:

- `hb runs report --days 7 --end <date> --json`, once for each period: runs, passes and cost per workflow and day, and the conflict repairs started on each release (`conflictsByRelease`).
- `hb metrics --since <start> --until <end> --json`: the ledger and journal measures of the period and of the one before it, and the release activations of both periods with their times (`releases`).
- `hb task list --json`: the tasks paused or in progress today.
- `hb task history --json`: the owner's rejections in both periods, and when and why each task paused today was paused.

A command that fails is named in the file's `sources` with its error, and the counts it would give stay empty (`null`); the step still passes, and the report says what could not be read.

## What the counts mean

`evidence.json` holds the same counts for `current` and `previous`, and its `definitions` repeat them:

| Count | Meaning | Source |
|---|---|---|
| `tasks.accepted` | tasks first done in the period | `hb metrics` `flow.throughput` |
| `tasks.rejected` | different tasks the owner rejected; `rejectedTasks` lists every owner rejection recorded in the period as `{ task, at, reason, returnTo }`, with the stage it sent the task back to. A task sent back twice counts once and stands in the list twice, so the list is often longer than the count. In rare cases the list also holds an unauthorized rejection, which the count leaves out | `quality.owner_rejections`; `hb task history` |
| `tasks.paused`, `tasks.stalled` | run pauses, each counted once at the time the run began to wait, not paused tasks (those are `now.pausedTasks`, each with its reason), and runs stopped before they ended. An older pause without a known time is left out, and `coverage.paused` is then not `complete` | `reliability.incidents` |
| `runs.total`, `runs.passed`, `runs.failed`, `runs.probeBlocks`, `runs.fastLaneStops` | runs started in the period and how they ended; `runs.probeBlocks` counts self-test runs blocked as designed (also on the hornbook-selftest line of `runs.byWorkflow`) and `runs.fastLaneStops` fast-lane task runs stopped as designed, after which the task goes on by the full route; neither are failures, so `runs.failed` is total − passed − probeBlocks − fastLaneStops. They are the whole period only when `coverage.runs` is `complete` | `hb runs report` (Selftest probe blocks, the Fast-lane stops of the day rows) |
| `runs.unreachable` | runs that failed because the provider or the Git host could not be reached, counted when they failed. A failure from before hb kept this cause counts only while its run record still shows it | `reliability.causes` |
| `runs.buildsFromReceipts` | `hornbook-task` builds of the period known only from their receipts on the ledger, because this computer holds no readable record of them; receipts name no other runs. `null` when the receipts could not be read. Beside runs that are readable here, the run counts, the interruptions, the time lost and the cost cover only the readable part, and `coverage` calls them `partial`. When the builds are all that is known of a period, its runs, failures, repeated runs and conflict repairs are `null`, and so are the pauses, stops and time lost that the journal would give as 0: unknown, not zero | `hb runs report` `receipts.builds` |
| `runs.repeated` | runs beyond a task's first in the period, any workflow, counting each run with a known task, with or without a recorded cost: `runs.repeatedRunsCovered` of them. `runs.repeatedRunsLeftOut` is how many runs that leaves out: the other runs of `hb runs report` and the builds known only from receipts, or `null` when that is unknown. `runs.mostRuns` lists the tasks with the most. Where `hb metrics` cannot tell the number of all runs, because run records could not be read, only the runs with a recorded cost count; the numbers are then a part, and `coverage.runs` is `partial` | `hb metrics` `task.usd` |
| `needsCoordinator` | `decisionWaitMs`: time tasks waited on a decision while a person alone holds the role that makes it, so 0 where agents hold PO and owner, paused tasks included; `coordinatorStops`: runs the coordinator stopped, by a coordinator item or by cancelling them, only a part of them when `coverage.coordinatorStops` is `partial` | `flow.human_decision_wait`, `reliability.causes` |
| `rechecks` | recheck receipts recorded | `quality.recheck_receipts` |
| `conflictRepairs` | `hornbook-conflict` runs, all of them only when `coverage.runs` is `complete` | `hb runs report` |
| `releases`, `conflictRepairsOnOtherReleases` | `releases` lists each release activation in the period as `{ release, at, conflictRepairs }`, where `conflictRepairs` counts the period's `hornbook-conflict` runs that started on that release; a release activated again in the period counts them on its first entry only. `conflictRepairsOnOtherReleases` counts the period's conflict repairs on releases not activated in the period, `(unrecorded)` included, so the two add up to `conflictRepairs`. The report compares a change in conflict repairs with the activations before it names a cause. `releases` and `conflictRepairsOnOtherReleases` are `null` when `hb metrics` was not read, and the conflict counts are `null` when the runs report was not read or the period's runs are unknown (`runs.buildsFromReceipts`); when `coverage.runs` is `partial` there may be more repairs than they show | `hb metrics` `releases`; `hb runs report` `conflictsByRelease` |
| `time.timeLostMs` | time lost to interruptions in the period: the run time of each failed or stopped attempt, from its start to its failure or stop, and each pause until its answer or the next start. The hours in which the computer slept while hb watched the run are left out; hb measures them only on Linux and WSL, and elsewhere they are still in it. A pause without a known time and runs not readable here are left out, and `coverage.timeLostMs` is then not `complete` | `reliability.timeLost` |
| `cost.usd` | the cost of the period's runs with a recorded cost: `cost.runsCovered` of them. `cost.runsLeftOut` is how many runs it leaves out: the other runs of `hb runs report`, which have no recorded cost, and the builds known only from receipts, or `null` when that is unknown; no price is estimated for them | `hb metrics` `task.usd`; `hb runs report` |
| `coverage` | `runs` stands for the run counts: totals, failures, repeats and conflict repairs. It is `partial` when builds are known only from receipts, when the receipts could not be read and nobody knows whether builds are missing, or when `hb metrics` cannot tell the number of all runs (see `runs.repeated`), and `unavailable` when the period's runs are unknown. Receipts name only `hornbook-task` builds, so other runs recorded on another computer stay unnoticed. The other names stand for the `hb metrics` counts of the period: `complete`, `partial` or `unavailable` from its rows' `sourceCoverage`: `unavailable` when it has no row or no row holds a value, `complete` when every row is complete, and `partial` otherwise, so an empty cohort row beside rows that hold the value leaves the count partial. The pauses, stops, `unreachable`, time lost and `usd` come from the same local records as the runs, so they are `partial` too when builds are known only from receipts. A `partial` count is a part of the period, not the whole, and an `unavailable` one is unknown, not zero | `hb metrics` `sourceCoverage`; `hb runs report` `receipts` |

`hb metrics` gives one row per model cohort; the counts add the rows up. `now.pausedTasks` lists today's paused tasks as `{ task, reason, since }`, from each one's latest pause and without tasks that are DONE or CLOSED, and `now.stalledNow` the tasks at IMPLEMENTING, REVIEW or VERIFY with no run in the period, leaving out parents, whose stage follows their children. When `hb task list` cannot be read `now.pausedTasks` is `null`; when only `hb task history` cannot be read each period's `rejectedTasks` is `null` and each paused task's `reason` and `since` are `null`.

## The report and the proposals

`retro-report.md` has three sections: Delivered, Not delivered and why, and Time and money, each against the previous period. `proposals.json` is a list; each item has a `kind`:

- `optimisation`: `option`, the change and the measure it should move, and `evidence`.
- `task`: `title` and `description`, for work the coordinator may file.
- `bug`: a defect in hb itself, with `title`, `rootCause` (the file and line in hb's source), `reproduction` (the smallest steps that show it), `evidence` and `release`.

The final gate refuses a run whose report lacks one of the three sections or whose proposal lacks a field its kind needs, and names the missing part, for example `retro: proposals.json item 2 (bug) has no reproduction`.

## Deciding each proposal

Deciding is the coordinator's own step, after a `hornbook-retro` run has passed its check. `hb retro <run-id>` lists the run's proposals, numbered from 1, with each one's kind and title (an optimisation's option stands for its title), and whether it waits or how it was decided; it only reads. Decide each one in one of three ways:

```bash
hb retro <run-id> --file 1 --as claude:me
hb retro <run-id> --decide 2 --covered-by APP-7 --reason "the same change" --as claude:me
hb retro <run-id> --decide 3 --not-wanted --reason "too small to matter" --as claude:me
```

- **Filed:** `--file` writes the proposal to the backlog (see [Filing](#filing)).
- **Covered by a task:** `--covered-by` names a task that already brings what the proposal asks for. For an `optimisation` proposal it also takes the active entry of [the optimisation log](roles.md#the-optimisation-log) that you wrote for it, for example `--covered-by O12`.
- **Not wanted:** `--not-wanted` says that nothing follows.

The last two need one short `--reason`. The list then shows `[filed as APP-9]`, `[covered by APP-7: the same change]` or `[not wanted: too small to matter]`, and `[waits for a decision]` for the rest. A later decision replaces an earlier one. An unknown proposal number, task or entry, a missing reason and a missing `--as` are refused, and nothing is written.

The decisions are kept in `proposal-decisions.json` beside the run's `proposals.json`, on this computer only: nothing goes to Git, the ledger or GitHub. A proposal filed with an older hb has no decision there, so it waits: run its `--file` command again, which records the task it was filed as and writes no second one.

## Filing

`hb retro <run-id> --file <n> --as <you>` files one proposal on the backlog:

- a `task` proposal becomes an idea task with the proposal's title and description;
- a `bug` proposal becomes an idea task labelled `hb-bug` holding the title, root cause, reproduction, evidence and hb release;
- an `optimisation` proposal is refused: the coordinator records it in the optimisation log with `hb task optimise`, then decides it with `--covered-by` and that entry.

Each filed task gets one dated line in its Implementation Notes, `Filed by hb retro from run <run-id>, proposal <n>.`, and filing the same proposal again is refused, naming that task. hb finds the task by this line, so it is found whatever its title is now, and also when it is done or closed; keep the line as it is. When the backlog cannot be searched, the command says why and files nothing. When the task was written but the decision beside the report could not be recorded, the message names the task, and running the same command again records it. A workflow step can neither file nor decide: `--file` and `--decide` refuse while `HB_READONLY` is set. The run must be in the project's run journal as a passed `hornbook-retro` run.

`hb retro` never publishes. A bug in hb reaches hb's GitHub repository only when a person approves it in the chat: the coordinator offers the bug, files the issue by hand on approval and records the link and the person's words in the task, as the hb-coordinator skill says. Without approval the idea task stays; in the hb repository itself a bug stays a task.

## What it never does

The workflow writes no task, receipt or note on the ledger, files nothing upstream and pushes nothing; deciding and filing a proposal are the coordinator's own steps, with `hb retro` (see [Deciding each proposal](#deciding-each-proposal)). It does not replay tasks or start other runs.
