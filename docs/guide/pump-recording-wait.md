# Hornbook guide: When a finished run is still being recorded

When a build or groom ends, the process that started it records the result while it holds the run's record lock. [`hb pump`](parallel.md#keeping-the-places-full) waits for that recording to finish instead of calling the run blocked, counting a wasted check or releasing it as cut off by a restart.

On a busy machine the recording can take a minute or more. Before, a pump that looked at the run in that window could print `not recorded ... its check failed (run ... is being recorded by process ...)`, count that check toward the three that end in a `NEEDS COORDINATOR:` line, or, for a run Archon still showed as running, print `released run ...` and say it starts the groom or build again.

**What the pump does.** Before it checks a run that ended, and after a check that failed without an answer, the pump reads who holds the run's record lock (`refs/hb/record/<run>`). A lock held by a live process, by a process on another machine or by a holder it cannot read counts as held; a lock whose holder on this machine has gone counts as free, as it does for the recording itself. While the lock is held, the pump:

- does not check the run, and a check that failed on the lock counts no try;
- does not release a run shown as running whose process is gone, and names it in no `NEEDS COORDINATOR:` line;
- does not ask the coordinator to run a task's build again because its last build ended (the `NEEDS COORDINATOR: <task> is <stage> and its last build <run> ended ...` line), nor retry that build;
- prints once per run `run <id> of <task> is still being recorded by process <pid> on <host>; this pump checks it again next cycle`, which is not a `NEEDS COORDINATOR:` line;
- looks at the run again in its next cycle, and checks it as usual in the first cycle after the lock is free.

**A run that finishes while the pump is about to release it.** The pump takes the run's record lock before it releases a stale run, and reads the run again under it. A run Archon then shows as finished, because it ended by itself just after the pump's first look, is left alone: nothing is saved, abandoned or recorded as `interrupted`, and the pump prints one plain line (`run <id> of <task> ended while this pump looked at it, so it was not released; ...`), not `released run ...` and not a `NEEDS COORDINATOR:` line. The run is checked like any ended run in the next cycle. A run still shown as running with its process gone is released as before.

**The 30-minute bound.** Once this pump has seen a run's lock held for 30 minutes, counted from the first cycle that saw it held, the run gets the usual handling again: it is checked, and a failed check counts toward the three tries, or it is released or named as a stale run. So a recording that hangs is still escalated. A pump started later counts its 30 minutes afresh.

**What hb brief shows.** While a run Archon shows as running has lost its process but a live process holds its record lock, `hb brief` lists it under "runs in progress" as `<run> <workflow> <task> running recording: being recorded by process <pid> on <host>`, or `being recorded by another process` when it cannot read the holder, and offers no command; `hb brief --json` gives the row `recording: { host, pid }` (both null for an unreadable holder) in place of `stale`, `why` and `next`. It reads the lock as the pump does, with no time bound. When the lock is free, its holder on this machine has gone or the read fails, the row stays `stale: its process is gone` with `hb run --wait <run> --as <you>`. `hb watch --all`, `hb report` and `hb run --check` do not read the lock yet.

**What is unchanged.** The record lock itself, its waits and how a run is recorded stay as they were. A check whose recording the ledger refused, and every other check error, keeps counting toward the three tries.
