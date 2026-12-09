# Hornbook guide: A pump with no cycle limit

`hb pump --as <coordinator> --continuous` runs the same cycles as [`hb pump`](parallel.md#keeping-the-places-full) with no cycle limit, so one pump can be left running; it takes `--builds`, `--grooms`, `--profile`, `--land` and `--project` as a finite pump does, and it is refused with `--cycles` or `--once` before it takes the project's pump lock. It prints `pump started with no cycle limit` where a finite pump names its cycles.

A continuous pump ends in one of three ways, and its status file (`monitor/pump-status.json`, read by [the pump monitor](monitor.md#pump-monitor)) records `continuous: true` and `limit: null` while it runs. When the active release or the hb code on disk changes, it says so and hands over to `hb pump --continuous` on the current hb with the same `--as`, `--builds`, `--grooms`, `--profile`, `--land` and `--project`, and never with `--cycles`, once that successor can start (see [Hand-over](#hand-over)); its status reads `handoff`, and the new pump writes its own. When something it cannot carry on from fails, such as reading the hb state, its wait between cycles or the ledger's `parallel.max`, it ends with `endedReason: error` and starts no successor. A finite pump that ends this way before its limit also reads `error` now, and one that ran its cycles reads `limit`. A pump that is killed or loses its terminal writes nothing, and the monitor names it `gone without ending`.

To stop a continuous pump, end its process: Ctrl-C in its terminal before it has handed over, or `kill` of its process id, which a second `hb pump`'s refusal names. The pump adds no signal handler, so a stop ends the process at once and no successor starts; nothing starts a pump a person stopped. A cycle's runs keep going without it, as with a finite pump.

The pump remembers some things once per process: after a build fails to start it claims no further task, and a `NEEDS COORDINATOR:` or other alert line is printed only once. A continuous pump keeps that memory for as long as it runs, so after a failed build start it claims nothing more until it restarts; a restart, by hand or by a hand-over, clears the memory, so it claims tasks again and prints each alert again.

## Hand-over

On a release or hb change the pump keeps its lock and starts no cycle until its successor would pass the CLI's own gates. Three conditions must hold:

1. The active release can be read, and the integration branch holds no newer release that this checkout lacks.
2. In hb's own checkout, the active release was built or activated by the hb on disk, so a release that hb activated after a rollback counts. In another project a newer shared hb is left to the successor's ordinary release gate.
3. The agent session that started the chain's first pump, carried from pump to pump, has run `hb start` on the active release with the hb on disk. The pump only reads that session's record; it never marks it.

While one does not hold, the status reads `phase: handoff-waiting` with the unmet condition and the deadline, and the pump checks again every 15 seconds. When all three hold, the pump writes `phase: handoff` with the release and hb its successor must find, releases its lock and starts the successor once. The successor refuses before it takes the lock, with one line naming the expected and the actual value, when the release, the hb or the carried session does not match. If the conditions still fail 60 minutes after the change, the pump writes `phase: ended` with `endedReason: handoff-refused` and the unmet condition while it still holds the lock, prints one `NEEDS COORDINATOR:` line, starts no successor and does not try again.

With `pump.release` on, the pump makes a release after each landing, so a pump started from an agent session waits after each such release until that session runs `hb start`, and ends at the 60-minute deadline without it. A pump started outside any agent session, for example from a person's terminal, has no session to carry and does not wait for one. While a pump waits, [`hb monitor`](monitor.md#pump-monitor) shows it as `stalled` after 10 minutes, since it completes no cycle.
