# Hornbook guide: Flow in hb brief

`hb brief` has a `flow` section that says how fast work starts and lands, how many tasks wait at VERIFY, roughly how many days the open work will take, and whether landing is the bottleneck.

A coordinator sees at a glance when builds start faster than landing can finish them, without counting receipts by hand. The section only reads: it comes from the backlog ledger's receipts and the tasks' current stages, in the same batch read as the rest of the brief.

**What it counts.** The three 24-hour windows that end at the brief's time (`--now`, else the clock):

- **started**: a task whose first `claim` receipt falls in a window. A task claimed again later does not count again.
- **landed**: a task whose first `verify` or `direct` receipt falls in a window, the moment its work is on the integration branch and it leaves VERIFY. A later verify receipt of the same task does not count again.
- each rate is the 3-day count divided by 3, rounded to a whole number per day.
- **open work**: the tasks now at READY, IMPLEMENTING, REVIEW and VERIFY.

**The line.** For example:

```
flow
  flow (last 3 days): started 50/day, landed 20/day; VERIFY 70; last 24 hours: 20 landed, 50 started, landing is behind; estimate: about 5 days for 100 open tasks at 20/day
  bottleneck: landing (fewer landed than started 2 days running, VERIFY 70); land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds)
```

- When fewer tasks landed than started in the last 24 hours, the warning shows both counts for that period. This can happen even when landings outpace starts over three days.
- The estimate is an estimate: open work divided by the slower of the two rates, rounded up to whole days. An estimate under a day is given in whole hours, rounded up, for example `estimate: about 1 hour for 3 open tasks at 95/day`. When that rate is 0 there is none, and the line says which rate, for example `estimate: none (nothing landed in 3 days)`.
- The `bottleneck: landing` line appears only when fewer landed than started in each of the two newest windows and VERIFY holds more tasks than the landed rate per day. It names the two levers: land more tasks per lane (`pump.lane`) or start fewer builds (`hb pump --builds`).
- A `landing overhead:` line after the pump line appears when each landed task costs clearly more checks than in the week before; see [when landing costs more than before](landing-together.md#when-landing-costs-more-than-before).

**Under `--json`.** The same facts are the `flow` part: `started` and `landed` each with `perDay`, `total` and `windows` (newest first), `stages` (the open stages' counts), `open`, `verify`, `behind`, `bottleneck`, `estimate` (`days`, `hours` when the estimate is under a day, `open`, `perDay` and `rate`, or `none` with the reason) and `oldestVerify`: `{ task, since }` for the task at VERIFY that has waited longest, or `null`. A task's wait starts at its newest `review`, `recheck` or `adjudication` receipt, the approval that moves a built task to VERIFY; paused tasks, parents and tasks without such a receipt are left out. `verifyWaits` lists every such wait in the same form, the longest first.

**When it cannot be read.** A ledger history that cannot be read prints `unavailable: <reason>` under `flow`, and the rest of the brief still prints.

**The pump line.** When the brief reads the pump monitor, a `pump:` line follows the `monitor:` line. It gives the same pump state and reason as the monitor line, and for a pump that is working, idle, quota-held or stalled it adds how that pump was started:

```
pump: working (2 runs in flight: 1a2b 3c4d); builds 14, grooms 6, not landing (started without --land)
pump: idle (no run in flight); builds 14, grooms 6, landing
pump: working (1 run in flight: 1a2b); builds 14, grooms 6, landing; landing waits until 2026-12-01 12:15 UTC for DH-3: DH-1 DH-2 are ready
pump: idle (no run in flight); builds 14, grooms 6, landing; runs lowered at niceness 15, so its landing checks run slowly: stop it and start it again from a session at normal priority (see hb guide pump-detach#a-pump-keeps-the-priority-of-the-session-that-starts-it)
pump: stopped (ended: limit); start it with hb pump --as <you> --land --continuous --detach
```

`landing waits until ...` means that ready tasks wait for one that is almost ready, so they land together; see [landing tasks together](landing-together.md). A stopped pump is followed by the command that starts one: `--land` makes it land finished tasks, `--continuous` lets it run without a cycle limit, and `--detach` keeps it running after the chat ends. `hb start` shows a coordinator of open tasks the same line. On a [private route](pump-private-route.md), where no pump lands, a stopped pump shows only its state, as an unavailable one does everywhere. The settings come from the pump's status file, `monitor/pump-status.json` in the state folder, which records `builds`, `grooms` and `land` as the pump was started (builds from the ledger's `parallel.max` when `--builds` was not given), and `hb monitor status --json` carries them as `settings`. A pump whose recorded `niceness` is above 0 runs lowered, and its line ends with the clause the fourth example shows; see [a pump keeps the priority of the session that starts it](pump-detach.md#a-pump-keeps-the-priority-of-the-session-that-starts-it).

**The pump's warning.** A running pump reads these flow facts at most once an hour, and when they name landing as the bottleneck it prints one line, at most once per 24 hours:

```
NEEDS COORDINATOR: landing is the bottleneck: (fewer landed than started 2 days running, VERIFY 70); land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds)
```

The warning is advice: the pump goes on starting and landing as before. The time of the last warning is kept in the status file as `flowWarnedAt`, so a pump started again on the same checkout, for example after a release, stays quiet until the 24 hours have passed.

## Best next moves

`hb brief` leads with `Best next moves`: at most three ranked moves, each on one numbered line with the action, the numbers it rests on and the exact command to run. It comes right after the `app worktrees behind` warning and the `you` section, before `ui`, `monitor:` and `release`, so a coordinator starts with the action that speeds delivery most. The brief only prints the commands; it runs none.

```
Best next moves
  1. start the pump to land 2 tasks and start 1 build (DH-2 has waited 3h 00m at VERIFY and no pump runs; 1 READY task can be built together now (DH-7); for a task that has to land now: hb lane prep DH-2 DH-3): hb pump --as <you> --land --continuous --detach
  2. record run 1a2b3c4d of DH-9 (3 finished runs wait to be recorded; this hornbook-task run ended completed 5h 00m ago): hb run --check 1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d --as <you>
```

While the pump's workflow plugin refusal is the newest launch outcome in `runs.jsonl`, the move `accept Claude Code's workspace trust in the main checkout` with `hb trust <main checkout>` comes before every kind below; after a refusal whose plugin list only timed out, the first move is `let the pump retry the workflow plugin check` with `hb watch --all --as <you>` and no trust move is shown. A pump's `launchResumed` row, written when its probe passes, or a later run launch drops the move (see [When workspace trust or a sign-in stops every pump start](pump-plugin-refusal.md)).

**The ranking.** The first applicable kinds come first, and the list stops at three:

1. Landing is the bottleneck (the `bottleneck: landing` line above) and no lane is open: `hb lane prep <ids>` with the tasks at VERIFY the pump's lane would take: highest priority first, ledger order within a priority, paused tasks and tasks whose yes [was taken back](landing-together.md#taking-a-yes-back) skipped, up to `pump.lane` in `hornbook.json` (default 5). When landing is not the bottleneck, the same move comes first while no pump lands (it is stopped, or it runs without `--land`), no lane is open and one of these holds: two or more finished tasks wait at VERIFY; one waits and no task is at IMPLEMENTING or REVIEW; or one has waited 2 hours or more. Its reason names the task that has waited longest and its wait, and says that the pump runs without landing and `hb pump --land` lands such tasks itself, for example `land 2 tasks at VERIFY in one lane (DH-2 has waited 3h 00m at VERIFY and the pump is idle without landing; hb pump --land lands such tasks itself): hb lane prep DH-2 DH-3`. A pump that lands, a stalled or held one, or one whose state or settings are unknown gets no such move. A task with a live run, such as an integration under way, does not count as waiting and is in no landing move, the one at a bottleneck included; nor does a landed task whose [clone lacks the history](shallow-clone.md) that confirms it.
   **When no pump runs**, this move is to start one instead, as in the example above: `hb pump --as <you> --land --continuous --detach`. Its reason ends with the `hb lane prep` command for tasks that have to land now. With `pump.landAfterYes` on, the pump needs the coordinator's yes to each reviewed commit before it lands. A task whose yes was taken back stays out of this move. Its entry in the brief names the reason and the command to give a new yes. The pump builds too, so this one move also covers the READY tasks that can be built now, and no separate build move follows. When a hold or a usage limit keeps builds from starting, the reason says until when. On a [private route](pump-private-route.md) no pump lands, so the move stays `hb lane prep`.
2. Finished runs wait to be recorded: `hb run --check <run id> --as <you>`, one move per run, oldest first.
3. A groom left split drafts on a task that waits for its children (the ledger brief's `split` decision, see [Splitting a task](tasks.md#splitting-a-task)): `split <id> into its <n> children` with `hb task split <id> --run <run> --as <you>`, one move per task.
4. The fast lane is offered to a task at REFINING and nobody has answered yet, so the pump skips its groom (the ledger brief's `fast-lane` decision): `answer the fast-lane offer for <id>` with `hb task fast-lane <id> --attest observable --as <you>`, and its reason asks whether a change affects schema, authentication, contracts or safety and names the full route for that case or any doubt, `hb task fast-lane <id> --full --as <you>`; one move per task.
5. A groomed task waits only for PO approval: the command the brief prints as that task's next action (the `you` section's `next` line), else the PO's `hb task ready` line.
6. READY tasks can be built together now: `hb task next --parallel <n>`, where `n` counts the READY tasks the backlog's plan can run at once. While the pump is working or idle with `builds` above 0, it claims and starts those builds itself, so the move reads `let the pump start <n> builds` with `hb watch --all --as <you>`, and the coordinator watches the builds instead of claiming them. A pump that waits after an update to [hand over](pump-continuous.md#hand-over) to the new version is shown as idle too, but starts and lands nothing meanwhile: the move then reads `leave <n> builds waiting until the pump has handed over`, its reason names the condition the pump waits for and until when, and its command is `hb monitor status`.

**Approved work that waits too long.** When a READY task that can be built now was approved 2 hours ago or more and no pump starts builds, the build move leaves place 6 and comes right after a due landing, before the runs to record, the splits, the fast-lane offers and the approvals. It names the task that has waited longest, its wait and why nothing builds it:

- No pump runs and no landing is due: `start the pump for 1 build (DH-7 has waited 3h 00m for a build and no pump runs; 1 READY task can be built together now (DH-7)): hb pump --as <you> --detach`. The same command works on a [private route](pump-private-route.md). Add `--land` or other [pump options](parallel.md) as you need them.
- A pump is stalled or runs without build places, or its state or settings are unknown: the command is `hb task next --parallel <n>`, since only one pump runs per project.
- Builds are held by a provider-route hold in the pump's status, or by a usage limit on an account that builds use (a running pump starts no build then either): the move reads `leave <n> builds waiting until the hold ends`, names the hold and when it ends, and points to the guide section about it instead of a start command. The limit is that of the profile the running pump was started with (`hb pump --profile`), else of the default profile, read in that profile's own account folder. When hb cannot read which accounts a build uses, a limit on any account counts. A hold without an end time is shown as the pump last read it; after you clear it, start the pump again, which reads it afresh.

The wait counts from the approval, or from the release or rejection that sent the task back to READY. Below 2 hours, or while a pump starts builds, the move stays at place 6 as described there.

With no applicable move the section is the one line `Best next moves: none`. The moves come only from parts the brief already reads, and from the usage readings of the profile that builds use.

**Under `--json`.** The same moves are `nextMoves`, a list of `{ action, reason, command }` in the printed order; a part that cannot be ranked gives `{ unavailable: <reason> }` and prints `Best next moves: unavailable: <reason>`.
