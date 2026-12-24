# Hornbook guide: the late check of a groom the pump starts

A groom the pump starts checks the task once more at the moment it is launched, so a task approved, paused or held in the seconds before costs no groom.

The pump reads a task's stage again right before each groom ([parallel work](parallel.md), item 4), but starting the groom can still take tens of seconds after that read. A coordinator who approves the task READY, puts it in the fast lane, pauses it or holds it from grooming in those seconds would otherwise get a paid groom that takes the refine place and keeps the task's build waiting until someone cancels it.

## What is checked, and when

The pump starts each groom with `HB_PUMP_GROOM=1` in its environment. When `hb run hornbook-groom --task <id>` sees that marker, it reads the task from a fresh fetch of the ledger before anything else of the launch, and starts the groom only while the task still waits for one:

- its stage is REFINING and it has no condition (it is not paused);
- it is not held from grooming ([groom hold](groom-hold.md));
- it is not a fast-lane task whose READY gate misses only the PO's approval of the current version.

The pump's own re-read before each groom asks the same rule.

## The line

When the task no longer waits, the launch starts no Archon run, records no refusal and exits 0 with one line:

```
<id> no longer waits for a groom: <why>; nothing launched
```

`<why>` is, for example, `it is READY`, `it is REFINING and PAUSED`, `it is held from grooming (<reason>)` or `it is in the fast lane and waits only for its PO's approval`. `hb run hornbook-groom --task <id> --preflight` with the marker set prints the same line.

A program that starts grooms passes `--json` and gets the no-work object with this line as its `message`; it reads `status`, never the line, as [reading what a launch printed](run-no-work.md) says.

The pump treats the answer as a skip: it says `the groom of <id> started nothing: <line>` once per task and reason, asks the coordinator nothing, and decides about the task afresh in a later cycle.

## What it leaves alone

- A groom started by hand (no marker) is not checked by this rule; it is refused only as before (a closed, PO-less or claimed task).
- Which tasks the pump chooses, their order, places and quota.
- Builds, adjudications, rechecks and conflict repairs.
- A groom that has already started: Archon starts the run a few seconds after the check, and a running groom is not stopped.
