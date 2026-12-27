# Hornbook guide: Reviewing the optimisation log

`hb optimise review` measures each due experiment of [the optimisation log](roles.md#the-optimisation-log) from the project's own run records, writes the result on the entry, and turns a newly failed experiment into an action.

**The command.**

```bash
hb optimise review --as claude:coordinator
hb optimise review --as claude:coordinator --json
```

It prints one line per due entry (its id, then the status it settled as and the evidence line it recorded, or `not measured` and the reason), the action lines, any `NEEDS COORDINATOR` lines, and ends with the counts: measured, kept, dropped, still measuring, not measured, improvements filed and hb drafts written. `--json` gives the same as `{ entries, needsCoordinator, counts }`. It writes the backlog, so a workflow step cannot run it.

**Which entries are due.** An active entry is due when its weight in `hb task optimise list` is 0.5 or less, that is, one half-life or more after its last confirmation. An entry whose latest evidence line starts `review ` and ends `(28 days each side)` has been measured on its full windows and is not measured again: its weight decays to the list's `re-test or archive` flag, for the coordinator to archive. A review that could compare nothing does not count as that measurement.

**What it measures.** For each due entry it compares the days before and after the entry's first recorded date, as `hb metrics --change optimisation:O<n> --window-days <n>` does, with windows of the whole days from that date to today, at least 1 and at most 28. It reads two measures, the first-pass build rate and the cycle time, and only their whole-window rows. Each row is one model cohort (and, for tasks, one size class): cohorts are never pooled. A row counts when it has a difference and each side stands on at least 3 builds or tasks.

**When nothing can be compared.** An entry for which no row of either measure counts is `not measured`, and the line gives the reason:

```text
O12 not measured: fewer than 3 builds or tasks on a side
```

This says nothing about whether the option works. The review records no confirmation for it, so its date, weight and status stay as they were, it is not in the measured count, and it stays due, also after its full 28 days. If it can never be measured, archive it with `hb task optimise archive <id> --reason <text>`.

Earlier hb versions recorded such a review as a confirmation, with `first-pass rate n/a; cycle time n/a`. Those lines stay in the log as evidence, but hb counts them as no review: the entry shows the date, weight and status from before them.

**How an entry settles.** Each entry with at least one counted row is measured. A counted first-pass row is better or worse when it moved 10% or more of its before value; a higher rate is better. Cycle time is shown in the evidence line but does not settle an entry, because it moves with how much work is in flight: a slower period would read as a worse option for every entry it spans. The entry settles as:

- `works` (kept) when at least one row is better and none worse;
- `fails` (dropped) when at least one row is worse and none better;
- `unclear` (still measuring) otherwise, also when only cycle time could be compared.

The review records it with one `hb task optimise confirm <id> --status <status> --evidence <line>`. The line reads, for example, `review 2026-12-10: first-pass rate 0.50 -> 0.75; cycle time 30.0h -> 22.5h (14 days each side)`: one `before -> after` per counted row, the cohort named when a measure has several, and `n/a` for a measure with none.

**The action for a new drop.** Only an entry that settles `fails` and was not `fails` before gets an action, so an entry that stays dropped is never filed again.

- **Project action.** One improvement task, `hb task improvement --cause optimisation:<id>`, which files nothing while that cause is already open.
- **hb action.** When the entry's option or effect names something hb ships (the first `hornbook-<name>`, `hb-<name>` or `hb <command>` in it) and the project is not hb's own source checkout, the review writes an issue draft for Hornbook, once, to `upstream/optimisation-<id>.md` in the project's state folder, beside the retrospective's drafts. The draft is built from a template, the thing named and the measures only, and must pass the same public-text check as run suggestions; the command prints one `NEEDS COORDINATOR` line naming the draft, or the check's reasons when none was written. `improvement.file_to` in `hornbook.json` routes it as it routes a harness suggestion: a draft unless it is `project`, and an improvement task too when it is `both` or `project`.

**When the pump runs it.** `hb pump` runs the review itself, as its actor, on its first cycle of each UTC day and on its first cycle after a landing that landed tasks, once that landing and its release have settled; it never runs while a landing is in flight. The pump runs the review as a separate `hb optimise review` process and keeps starting and recording work while it runs, starting no second review until that one ends. When the review ends the pump prints one line, `optimisation review: <n> measured, <k> kept, <d> dropped, <u> still measuring, <m> not measured, <i> improvements filed, <h> hb drafts`, then each `NEEDS COORDINATOR` line of the review. A review that fails prints one `NEEDS COORDINATOR` line with its reason, once per reason, and the pump goes on; it tries again the next day or after the next landing. The pump compares an entry found not measured at most once per UTC day, also after a landing or a restart; later reviews that day only count it as not measured. `hb optimise review` started by hand looks at every due entry each time. When hb updates, the pump stops any running review and the new pump retries unfinished entries on its first cycle.

Nothing is published: a person decides whether a draft becomes an issue.
