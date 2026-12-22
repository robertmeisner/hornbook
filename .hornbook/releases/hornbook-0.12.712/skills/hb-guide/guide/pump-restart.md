# Hornbook guide: A build or groom cut off by a restart

When the computer restarts during a first build or a groom, [`hb pump`](parallel.md#keeping-the-places-full) saves the dead run's work, releases the run and starts the same build or groom again by itself.

It delivers the run's commits to the task branch, keeps its uncommitted edits inside the claimed paths as a checkpoint, abandons the run in Archon, records it as `interrupted` in `.hornbook/runs.jsonl`, and in a later cycle starts one build or groom per released run within its limits, `--total`, quota pacing and route holds. When some work could not be saved, it releases nothing and prints one `NEEDS COORDINATOR:` line naming the commits or files at risk; a review-repair build and a run of any other workflow keep the request line as before.

A run whose record lock is still held, because the process that ended it is still recording it, is neither released nor named until the lock is free or the pump has seen it held for 30 minutes; see [when a finished run is still being recorded](pump-recording-wait.md).

A landing cut off by a restart is prepared again too: when the check of a lane the pump prepared itself died with the restart before anything was pushed, `hb pump --land` drops that lane once and prepares a new one from the tasks at VERIFY. A lane a person prepared, or one that already pushed something, stays as it is, with the pump's line that it never touches it.
