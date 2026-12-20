# Hornbook guide: new warnings in hb doctor

This page says how `hb doctor` tells the warnings that appeared since its last saved check from the ones already known.

`hb doctor` compares warnings with the last record saved by a plain run. It marks each warning missing from that record as new, and says when that earlier check ran and how many of its warnings have gone since. Only the `warn` lines change: the other lines of the report, the `drift` and `info` lines and the next steps it suggests stay as they were.

## The summary line and the (new) mark

One summary line comes before the `warn` lines:

```
warnings since the last check at 2026-12-18T09:30:00.000Z: 1 new, 2 gone
warn  (new) load: the 15-minute load average is 41.2 on 32 cores while 3 runs are running or paused; …
warn  active release rebuilt successfully
```

The time is when the earlier plain run happened. `new` counts the warnings marked `(new)`; `gone` counts the earlier warnings that no longer appear. Their texts are not listed.

When there is nothing to compare with, nothing is marked new and the line says why:

```
warnings since the last check: no earlier record, so none is marked new
warnings since the last check: the earlier record is unreadable, so none is marked new
```

The first is the first run in a project, the second a record that is not valid JSON. A plain run saves a fresh record when it can.

## Comparison by subject

A warning counts as known when a warning about the same thing appeared at the last saved check. The load warning is one warning whatever its load average, each app-worktree warning is known by its worktree's path whatever its detail, and the app-worktree check that could not run is one warning whatever its reason. Every other warning is known by its exact text, so one that holds a number that moves, such as a percentage or a count, still shows as new when the number changed.

A record written before doctor kept these keys is compared by exact text until a plain run saves the keys.

## When the record is written

A plain `hb doctor` saves the time, warnings (even an empty list) and comparison keys in `doctor-warnings.json` in the project's state folder (normally `.hornbook/`). Each save replaces the previous record.

In a Git worktree, doctor saves only when Git confirms that the file is untracked and ignored. Older installations may lack the ignore rule. If Git tracks the file, does not ignore it or cannot confirm its status, doctor skips the write and still compares warnings with the last saved record. Outside a Git repository, no ignore rule is needed.

The record is not written:

- by `hb doctor --json`, because `hb ui` runs it in the background and would use up the marks before a person sees them;
- inside a workflow step (`HB_READONLY` set), so workflow nodes stay read-only;
- in a project with no state folder, where hb is not set up.

When an attempted write fails, the report and the exit code stay as they are and one line says why:

```
warnings record not saved: EACCES: permission denied, open '.hornbook/doctor-warnings.json…'
```

## The warningsSince field

`hb doctor --json` reports the same comparison in `warningsSince`, beside an unchanged `warnings` array and, when a warning is compared by its subject, a `warningKeys` object from its text to its key:

```json
"warningsSince": { "at": "2026-12-18T09:30:00.000Z", "new": ["…"], "gone": 2, "reason": null }
```

`at` is the earlier run's time, `new` the new warnings' texts and `gone` the count of warnings that have gone. With no earlier record `reason` is `none`, with an unreadable one `unreadable`; then `at` is `null`, `new` is empty and `gone` is 0.
