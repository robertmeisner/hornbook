# Hornbook guide: The pump's HANDLED line

The pump says when a request it named to the coordinator has been handled; this page says which requests get the line, when it is printed, what a restart forgets, and where an open request stays in view until it is dealt with.

[`hb pump`](parallel.md#keeping-the-places-full) prints each `NEEDS COORDINATOR:` line once while its request stays open. For the requests it reads from the ledger's brief in every cycle, it also prints one line when the request is no longer open:

```text
HANDLED: <task> no longer waits for <what>
```

`<what>` names the request:

- `acceptance`: the brief's decisions held an acceptance of the task;
- `READY approval`: they held a PO approval of it;
- `an owner answer`: they held an open question for the owner;
- `its split`: they held a split of the task into its children;
- `the coordinator at <STAGE>`: the brief's next list held a row of the task at that stage (`IMPLEMENTING`, `REVIEW` or `VERIFY`) and the pump named its step.

**When it is printed.** Right after the pump reads the brief in a cycle, each request it named from an earlier brief that this brief no longer lists gets its line, once. A decision stays open while the brief's decisions hold one of the same kind for the task; a next-list request stays open while the next list holds a row for the task at the same stage, whatever build its line named. A cycle that stops before it reads the brief prints no `HANDLED:` line.

**An acceptance that now waits.** When the brief drops a task's acceptance because its after-landing check still waits for a period to pass ([after-landing lines](tasks.md)), the pump prints `<task> waits until <end time> for its after-landing check` once instead of the `HANDLED:` line.

**A request that comes back.** After its `HANDLED:` line the pump forgets the request, so if it comes back later, for example a task rejected at acceptance that reaches acceptance again, its `NEEDS COORDINATOR:` line is printed again.

**What gets no line.** Requests that report one event, such as a build that did not start, a run that could not be checked, a refused landing, a role mismatch, a quota or route-hold line, have no `HANDLED:` line. A restarted pump starts with no memory, so it prints no `HANDLED:` line for a request an earlier pump named. `hb watch` and `hb watch --all` are unchanged.

## Where an open request stays in view

A printed line is easy to miss, so each `NEEDS COORDINATOR:` line about a task also stands in three places as long as it is open, with its command:

- `hb brief`, in the section `open requests of the pump` (`pumpRequests` in `--json`);
- `hb report`, in the With agents block, as `Pump request`;
- the panel's With agents list, on the Tasks board and in its list layout.

This includes a claimed task whose branch stays on the old release after a release, and the line that names the tasks left unstarted when a pump stops at its [private workflow route](pump-private-route.md). A request that a place already shows as a decision, such as an acceptance, stands there once, and so does a run that `hb brief` or `hb report` already lists because its process is gone. The offer of the [fast lane](overview.md#fast-lane-for-small-changes) and a waiting split come from the ledger, so `hb task report`, `hb report` and the panel show them without a pump too.

**When a request closes.** While the pump runs, a request it raises again in every cycle closes with the first full cycle that no longer raises it. One it says only once, such as a failed landing check, closes when the task's stage, version, claim or branch changes, when a decision about the task is recorded, or when a newer run of the task starts. A note, a lesson, a heartbeat, a goal-fit line or a check of a waiting reason closes nothing. A line about several tasks, such as a refused lane, is one entry: each task leaves it by the same rule, and the entry goes with the last one.

Some requests about a run follow the run itself. The request about a run whose process is gone closes when the run goes on under the same id or has ended, also when it was released or cancelled. When the run stops again, the pump asks again; if the pump already tried once to release the run, it does not try a second time. The request about a build whose resume was refused closes when that build runs again or was cancelled. If the build fails again, the pump asks for the task's next step and does not resume it a second time.

The request about a conflict repair whose recording, or the delivery of its merge, was refused three times closes in the first cycle after somebody recorded the run. The same pump then starts what the repair needs, a recheck or a build. While it is still refused, the request stays and nothing starts.

A repaired task that needs a build and whose claim another agent holds is named to that agent; when the claim passes to someone else, the pump names the task again to the new holder.

**What an open request says.** A request raised again shows its current text and its current tasks, and keeps the time it was first named. When only its text or its tasks changed, the pump prints no second line.

**After a restart or a stop.** A restarted pump keeps the open requests until its first full cycle has judged them. While the pump is stopped, `hb report`, `hb brief` and **With agents** on Tasks check the saved requests against the task list. They leave out DONE and CLOSED tasks. For a request said once, they also leave out tasks whose stage, version, claim, branch or last decision has changed. Only the pump checks for a newer run. The count and oldest wait follow the remaining requests. Looking does not change the saved list.

The remaining requests say `the pump has stopped, last seen <time> UTC`. If a task or the ledger cannot be read, the request stays and begins with `present state unknown`.

A restarted pump does not ask again about a failed conflict repair, or a failed recheck after a repair, when a decision about the task was recorded after that run ended. What the run recorded itself is no such decision. When the task's history cannot be read, the pump asks.

**What is not listed.** Lines that concern no task, such as a full disk or a provider that does not answer, and the requests of a pump on another computer. The list is part of the pump's own status file, which every worktree of the project on this computer reads; a pump of an earlier release writes no list, and the places then show what they showed before.
