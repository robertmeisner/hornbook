# Hornbook guide: The pump's HANDLED line

The pump says when a request it named to the coordinator has been handled; this page says which requests get the line, when it is printed and what a restart forgets.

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

**What gets no line.** Requests that report one event, such as a build that did not start, a run that could not be checked, a refused landing, a role mismatch, a quota or route-hold line, have no `HANDLED:` line. A restarted pump starts with no memory, so it prints no `HANDLED:` line for a request an earlier pump named. `hb watch`, `hb watch --all`, `hb brief` and the pump's status file are unchanged.
