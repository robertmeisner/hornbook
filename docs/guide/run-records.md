# Hornbook guide: run records

This page says how much disk the project's run records use, as `hb doctor` shows it.

Every workflow run leaves files behind: Archon's artifacts and log for the run, a line in the state folder's `runs.jsonl` and, for a launch, a `last-run-*.log` file. Archon also keeps a row for each run in the database of its engine home. These records are kept as evidence, so they grow with every run. `hb doctor` shows how much disk they take, so the growth is seen before the disk is full. It only reads file sizes and `runs.jsonl`: it never opens `archon.db`, starts Archon or changes a record.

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
