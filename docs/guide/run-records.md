# Hornbook guide: run records

This page says how much disk the project's run records use, as `hb doctor` shows it.

Every workflow run leaves files behind: Archon's artifacts and log for the run, a line in the state folder's `runs.jsonl` and, for a launch, a `last-run-*.log` file. Archon also keeps a row for each run in the database of its engine home. These records are kept as evidence, so they grow with every run, until `hb clean --records` archives the old runs of finished tasks (below). `hb doctor` shows how much disk they take, so the growth is seen before the disk is full. It only reads file sizes and `runs.jsonl`: it never opens `archon.db`, starts Archon or changes a record.

## The run records line

```
run records: archon runs 911 folders 600.3 MB; archon logs 920 files 85.1 MB; runs.jsonl 1.4 MB; launch logs 310 files 2.2 MB; oldest run 52 days old
```

- `archon runs`: the `artifacts/runs/<run>` folders, and the bytes of every file in them, summed over every Archon workspace folder linked to this project in every engine home (the legacy base and each versioned home).
- `archon logs`: the `logs/*.jsonl` files of the same workspace folders.
- `runs.jsonl`: the size of the state folder's run log.
- `launch logs`: the `last-run-*.log` files in the state folder.
- `oldest run`: the whole days since the earliest `at` time in `runs.jsonl`; `none` when no line has one.

A part that cannot be read, such as a missing `runs.jsonl` or an artifacts folder hb may not read, shows `unknown`; it never stops `hb doctor`. When the whole measurement fails the line reads `run records unavailable: <reason>`.

## The archon.db lines

```
archon.db ~/.archon 3.0 GB, shared by every project of this home
```

One line per engine home that holds an `archon.db`, with its `-wal` and `-shm` files counted in. Every project that home serves shares the database, so its size is never added to the project's own run records.

## In hb doctor --json

`hb doctor --json` carries the same figures under `records`: `runs` and `logs` and `launchLogs` as `{ "bytes", "count" }`, `runsJsonl` as `{ "bytes" }`, `oldestDays` as a number or `null`, and `databases` as a list of `{ "home", "bytes" }`. A part that could not be read is the string `unknown`; a failed measurement is `{ "unavailable": "<reason>" }`. `hb apply` runs doctor without this measurement, so it pays no walk over the run folders.

## Archiving run records

```
hb clean --records --older-than 30          # lists, writes nothing
hb clean --records --older-than 30 --yes    # archives exactly the listed runs
```

The listing names each run it would archive with its task, workflow, verdict, age in days and size, then a total. A run is listed only when all of these hold:

- its last verdict in `runs.jsonl` is passed, blocked or interrupted, and at least the given number of days old;
- its task, read from the run's launch line (or an older line that names `run`, `workflow` and `task`), is DONE or CLOSED on the freshly fetched backlog;
- it has no unresolved operator stop;
- Archon's run list does not show it running, pending, queued or paused.

Every other run stays, a run with no task included. When Archon's run list or the backlog cannot be read, or the run list is cut short, the command stops before it writes anything.

With `--yes`, each listed run goes into `.hornbook/records-archive/<run-id>.tar.gz`: its Archon artifacts folder (`artifacts/runs/<run-id>`), its Archon log (`logs/<run-id>.jsonl`) and its launch log (`last-run-*.log`), each stored relative to its own folder. hb lists the archive back, appends `{ run, task, workflow, verdict, at, archive, sha256, bytes }` to `.hornbook/records-archive/index.jsonl`, and only then removes the originals. A run whose archive could not be written or read back keeps its files, and the command names it and exits 1. An existing archive is never overwritten: a run that already has `<run-id>.tar.gz` (left with some files after a removal that failed partway) is named and kept, for a person to compare with the archive. `runs.jsonl`, `archon.db` and the workflow sources stay as they are. The state folder's `.gitignore` keeps the archives out of Git, and `hb uninstall` keeps them as records.

To restore a run, unpack its archive into an empty folder with `tar -xzf <run-id>.tar.gz`; move `artifacts/` and `logs/` back into the Archon workspace folder and the `last-run-*.log` file back into `.hornbook/`. Check the archive first against the `sha256` its index line records.

`hb profile`, `hb runs report`, `hb metrics` and `hb ui` read an archived run as a missing record, as they read any run whose files are gone.
