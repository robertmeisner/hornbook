---
name: hb-batch
description: Deliver several backlog tasks at once in a project that uses the Hornbook backlog. Covers choosing a set that can run together, keeping the build and groom places full with hb pump, and landing the tasks at VERIFY as one batch with hb lane. Load it when you coordinate more than one task, before you start a second build, or when two or more tasks wait at VERIFY.
---

# Delivering several tasks at once

For the coordinator of a project (the `coordinator` field of its tasks). One task at a time is in the hb-delivery skill; this is what changes with several. Name yourself with the same `--as` throughout; every builder gets a name of its own.

## The route

1. **Choose a set.** `hb task next --parallel <n> --as <you>` proposes up to `n` READY tasks whose paths do not overlap, in order (most urgent first, a task being as urgent as the most urgent task it unblocks, then most unblocked, then its own priority, then size). It writes nothing and never proposes more than `parallel.max` minus the tasks in flight.
2. **Keep the places full.** `hb pump --as <you>` starts builds of READY tasks and grooms of tasks at REFINING as places free, records the runs that end, and starts the adjudication of a groom that passed. With `failover: true` it also asks, once per pump and only where that workflow has a free place, for the handoff of a run held in quota custody after a usage-limit stop; a held handoff is one `NEEDS COORDINATOR:` line and starts nothing. `--builds N --grooms M` sets the places; `--once` does one cycle. `--profile <id>` starts every fresh run of that pump on one approved provider profile (the first allowed when omitted, as `hb run`); give it on each manual start. Only opted-in automatic login continuation reuses the saved profile and landing choice. Existing runs keep their profiles. Without `--land` it decides nothing: each decision that is yours (confirming an adjudication, READY, a groom's split (`hb task split`), integration, acceptance) is printed once as a line beginning `NEEDS COORDINATOR` (under `pumpConfirm` it sends a repair recheck's blockers to repair if all are accepted); do it. The opt-in `--land` also approves READY for a clean groom that lacks only the PO's approval, when `pumpConfirm` is on and the pump's actor is the PO or a PO delegate; a text with parts no independent reviewer has read it leaves to you, naming them and both ways on (approve it as it is, or `hb task scope-change <id> --reason "<why>" --regrill`), also after an adjudication that rejects every finding. It lands up to `pump.lane` tasks at VERIFY (5 by default) together, highest priority first, through `hb lane` after the suite passes; it waits a short while for a task that is almost ready, and with `pump.landAfterYes` on it lands only tasks whose coordinator said yes with `hb task land-yes <id>@<commit> --as <you>`, and checks reviewed tasks before that yes while nothing else can land; a failed check is dropped and named once with the suspect's repair command. It never accepts. The pump defers contested or unresolved launches, keeps the claim and retries still-eligible work in a later cycle. The pump skips the groom of a task whose selected fast lane waits only for PO approval, until another READY reason appears or it returns to the full route. Without the pump, claim each proposed task under its builder's name (`hb task claim <id> --as <builder>`) and start `hb run hornbook-task --task <id> --as <builder>` for each.
3. **Land together.** Leave this to a pump that runs with `--land`, and on origin start one first when none runs: `hb pump --as <you> --land --continuous --detach` (it lands, has no cycle limit and outlives the chat). Land by hand when a task has to land now or the pump lands nothing. Open a lane when two or more tasks wait at VERIFY, unless one is urgent. Land an urgent task alone instead of holding it for another, because a lane normally runs the whole suite and only a lane of one unchanged task can use its build's checks instead. Here an urgent task blocks delivery or is one the owner asked for now. For tasks of the same integration branch:
   ```sh
   hb lane prep <id> <id>...      # merges in order, lowest file number first, on a temporary worktree
   hb lane check                  # runs the checks once on the batch head
   hb lane land --as <you>        # pushes it, records a verify receipt per task
   ```
   A lane of one task can reuse its build's full pass when the files match the reviewed tree and the evidence still holds under the same release. The lane runs its own checks if the project has an `afterFix` tier or any full check lists variables in `hostCheckOmitEnv`. On reuse, `hb lane check` names the build and `land` verifies its result again.
   `hb lane check --detach` runs in the background. To wait, look at `hb lane status` first, as a watch reports only later news, then run `hb watch --as <you>`. Read the line it prints: it exits 0 for a pass, a failure or other news, and after 30 minutes with `nothing new`; start it again if the check still runs.
   `hb lane status` shows where it stands; `hb lane drop` removes a lane without pushing. The lane accepts no task: `land` ends with each task's acceptance command for its owner, with the real version and receipt.

## Worked example

Two urgent tasks, APP-3 and APP-4, wait at VERIFY on `main` and have to land now. Run `hb lane prep APP-3 APP-4`, then `hb lane check`. It passes, so `hb lane land --as claude:coordinator` pushes and prints, per task, `hb task accept APP-3 --expect-version ... --as <owner>`. Pass those lines to the owner, or run them yourself only under a recorded owner delegation.

## Refusals you will meet

- **`<you> is not the coordinator (...) or PO (...) of <id>`** at land: only the coordinator or PO of every task lands the lane. Drop that task with `hb lane drop` and prep again without it, or have its coordinator land it.
- **`<id>: ... needs an independent recheck`** at land: the merge changed the patch the reviewer saw. A reviewer who did not build it records the recheck it names; `hb lane recheck --as <reviewer>` starts `hb run hornbook-recheck` for every such merge at once, beside `hb lane check`. Then run `hb lane land` again.
- **`the checks have not run on the lane head`** or **`the active release changed`**: run `hb lane check` again.
- **`origin's <branch> is at ... the lane starts at ...`**: another task landed meanwhile. Run `hb lane refresh`, which rebuilds the lane on the new tip when the commits it gained change no file of the lane's tasks, then `hb lane check` and `hb lane land` again; `hb pump --land` does this once by itself. When refresh refuses, naming a commit and the lane file it changes, remove the lane with `hb lane drop` and prep it again.
- **`<id> paths overlap ...`** at claim: take another task from `hb task next --parallel`; never retry the same claim in a loop.
- **A run stops or a build refuses**: the hb-guide skill's "When something refuses or blocks" section has each case.

## Rules that do not bend

- Never more tasks in flight than `parallel.max`; only the owner changes it (a person, or the agent that is the owner, with `--channel`), with `hb task set parallel.max <n>`.
- Build a READY task before you groom another, when one is READY.
- Grooms hold no paths: run them beside the builds.
