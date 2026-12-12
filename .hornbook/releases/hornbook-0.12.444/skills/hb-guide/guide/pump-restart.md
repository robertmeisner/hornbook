# Hornbook guide: A build or groom cut off by a restart

When the computer restarts during a first build or a groom, [`hb pump`](parallel.md#keeping-the-places-full) saves the dead run's work, releases the run and starts the same build or groom again by itself.

It delivers the run's commits to the task branch, keeps its uncommitted edits inside the claimed paths as a checkpoint, abandons the run in Archon, records it as `interrupted` in `.hornbook/runs.jsonl`, and in a later cycle starts one build or groom per released run within its limits, `--total`, quota pacing and route holds. When some work could not be saved, it releases nothing and prints one `NEEDS COORDINATOR:` line naming the commits or files at risk; a review-repair build and a run of any other workflow keep the request line as before.
