# Hornbook guide: Holding a task back from the pump's approval and claim

`hb task start-hold` holds a refined or approved task back from the pump's automatic READY approval and from the automatic choice of the next task to claim, until its coordinator or PO clears the hold or a named other task is finished.

Under `hb pump --land` and the ledger setting `pumpConfirm`, a clean groom whose text an independent reviewer has read is approved READY within seconds and claimed and built soon after. Sometimes that is too soon: the PO wants to write guidance first, or the task reads records another task is still changing. A pause is meant for work that waits on an owner decision and needs a resume, and a new dependency changes the task's version and drops its grill and approval. A start hold is the light answer: the task keeps its stage, its version and its approval, and only the automatic steps after the groom leave it alone. It is the counterpart of the [groom hold](groom-hold.md), which stops only the automatic groom of a REFINING task.

## The command

```bash
hb task start-hold <id> --reason "<why it waits>" [--until <task>] --as <coordinator or PO>
hb task start-hold <id> --clear --reason "<why it may go on>" --as <coordinator or PO>
```

- Only the task's coordinator or PO, or a delegate either recorded, may set or clear a hold; anyone else is refused (`<actor> may not hold the start of <id>`), and a hold from such an actor written to the ledger by other means does not count.
- A hold is set only on a REFINING or READY task (`<id> is <stage>; a start hold is recorded only on a REFINING or READY task`), and neither set nor cleared while the task is paused (`<id> is paused`). `--clear` is accepted at any other stage, so a hold can always be lifted. `hb task record <id> start-hold` is refused: the hold has its own command.
- `--until <task>` names an existing task other than the held one (`--until names no task <task>`, `<id> cannot be held until itself`). The hold then lifts by itself once that task is DONE or CLOSED, with no `--clear`.
- The hold is a ledger receipt. It is not bound to the task's version, so a save or a regrill keeps it, and it lasts until `--clear` or its `--until` task is finished. It acts only while the task is REFINING or READY: a claimed task ignores it, and after `hb task release` it acts again.

## What it shows

While a REFINING or READY task is held, `hb task status <id> --json` carries `startHold` with its `reason`, `until` (the named task, or `null`), `by` (the actor) and `at` (the time); the key is absent when there is no hold. `hb task show <id> --json` carries it under `derived`, and every row of `hb task list --json` carries `startHold`, `null` when there is none.

`hb brief` shows one line per held task under `held` (`<id> is held: <reason> (until <task> is DONE); clear with hb task start-hold <id> --clear ...`), and `hb brief --json` lists them in `held`, each with `task`, `reason`, `until`, `by` and `at`. Both are absent when nothing is held.

After a week `hb brief` asks whether the reason still holds: [checking why a task still waits](waiting-reasons.md).

## What it skips

- `hb task next` and `hb task next --parallel <n>` propose no held READY task. `--parallel` names it in `skipped` as `<id> is held: <reason>`, followed by ` (until <task> is DONE)` when `until` is set. The brief's claim plan (`plan.claim` and `plan.parallel`) leaves it out.
- `hb pump --land` records no READY for a held REFINING task: its `NEEDS COORDINATOR: approve READY ...` line ends with `(not approved by the pump: it is held: <reason>)`. The pump's own READY write passes `hb task ready <id> ... --unless-held`, which refuses an approval, writing nothing, while the ledger the write is built on holds a start hold (`<id> is held: <reason>[ (until <task> is DONE)]; nothing recorded`); the write re-reads the ledger when it retries, so a hold recorded at any time before that write lands stops it, and the line reads the same. A hold recorded after the READY write has landed leaves the task READY; the pump still does not claim it. A held task's task adjudication that rejects every finding is not confirmed by the pump either, and stays with the coordinator. When the hold lands after the pump has confirmed such an adjudication but before its READY write, the confirmation stays recorded and READY is refused: the line says `the adjudication is confirmed, but READY was refused: ...`.
- The pump claims no held READY task and says once per hold: `<id> is READY and held (<reason>); this pump builds it once hb task start-hold <id> --clear --reason <why> is recorded`, or `once <task> is DONE` when `until` is set. It claims the task in the first cycle after the hold lifts.
- The next step (`hb task next-step <id>` and the `next:` lines after a write) and the brief's list of next actions (`next`) name the hold of an approved, unclaimed task in place of the claim: `<id> is held: <reason>; clear with hb task start-hold <id> --clear --reason "<why>"`. The start screen (`hb start`) and the brief's next action at the top of `hb brief` offer another task that waits on you first, and name a held one, to its coordinator or PO, only when nothing else does.

## The advice wait

Under `--land`, a groom that left advice findings (the `advice` list of `hb task status <id> --json` is not empty) is approved no earlier than 3 minutes after its newest grill or task recheck at the current version, the `groomedAt` time of the same status, measured on the pump's own clock. Until then the approve line ends with `its groom left <n> advice finding(s); the pump approves it from <UTC time> unless it is held`. The PO uses the time to write guidance in the task's Implementation Notes, which keeps the version, or to hold the task: a hold recorded during the wait stops the approval. A groom with no advice findings is approved at once, unless its text has parts no independent reviewer has read: the pump never approves those by itself, with or without advice ([READY for a clean groom](parallel.md#keeping-the-places-full)). The wait is fixed; the PO can still approve READY by hand sooner.

## What it leaves alone

- No record written by hand is held: `hb task claim`, `hb task ready` without `--unless-held`, `hb deliver <id>` and a hand-started `hb run` work as before.
- What `pumpConfirm` approves, apart from the hold and the advice wait, is unchanged: a clean groom, or an adjudication that rejects every finding, and in both cases only a text without parts no independent reviewer has read.
- The groom hold, pause and resume, dependencies and `hb task override` are unchanged. The "cannot move" check of the pump's [dependency waits](pump-ready-waits.md) still counts only a groom hold or a pause.
