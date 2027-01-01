# Hornbook guide: Holding a task from automatic grooming

`hb task groom-hold` holds an IDEA or REFINING task from automatic grooming by the pump, `hb deliver` and the brief until its coordinator or PO clears the hold.

A task in REFINING sometimes must not be groomed yet: it waits for work in another project's ledger, or the owner said "not yet". A dependency cannot name such a wait, and pausing the task needs a person to resume it when its PO and owner are agents. A groom hold is the light answer: the task stays in REFINING, and only the automatic grooms leave it alone until the hold is cleared.

## The command

```bash
hb task groom-hold <id> --reason "<why it waits>" --as <coordinator or PO>
hb task groom-hold <id> --clear --reason "<why it may go on>" --as <coordinator or PO>
```

- Only the task's coordinator or PO, or a delegate they recorded, may set or clear a hold; anyone else is refused (`<actor> may not hold the groom of <id>`), and a hold from such an actor written to the ledger by other means does not count.
- A hold is recorded only on an IDEA or REFINING task (any other stage is refused: `<id> is <stage>; a groom hold is recorded only on an IDEA or REFINING task`), and never while the task is paused (`<id> is paused`). `hb task record <id> groom-hold` is refused: the hold has its own command.
- The hold is a ledger receipt. It is not bound to the task's version, so a save or a regrill keeps it, and it lasts until `--clear`: a task that leaves REFINING and comes back, for example after a regrill, is held again.

## Holding a fast-lane card while you write it

A new task is an idea, and the first save of its card makes it REFINING, where the pump may start a full groom at once. To write a small fix as a fast-lane card without that groom, hold the idea first:

1. `hb task new "<title>" --as <you>` creates the idea.
2. `hb task groom-hold <id> --reason "writing its fast-lane card" --as <you>` holds it. On an idea the hold is administrative: the task stays IDEA.
3. Save the card. The task becomes REFINING and the same hold stays in force; a held card is still eligible for the fast lane.
4. `hb task fast-lane <id> --attest observable --as <you>` selects the lane (`hb deliver` stops on a held task, so select it by hand), only if no change affects schema, authentication, contracts or safety; the answer asks this too and names the full route.
5. `hb task groom-hold <id> --clear --reason "fast lane selected" --as <you>` clears the hold.

## What it shows

While an IDEA or REFINING task is held, `hb task status <id> --json` carries `groomHold` with its `reason`, `by` (the actor) and `at` (the time); the key is absent when there is no hold. `hb task show <id> --json` carries it under `derived`. Every row of `hb task list --json` carries `groomHold`, `null` when there is none.

After a week `hb brief` asks whether the reason still holds: [checking why a task still waits](waiting-reasons.md).

## What it skips

- `hb pump` starts no groom of a held task. It reads the hold from the list row it already reads each cycle, and again from the fresh status read just before a groom, and says once per pump: `<id> is held from grooming (<reason>); this pump grooms it once hb task groom-hold <id> --clear --reason <why> is recorded`. It grooms the task in the first cycle after the hold is cleared.
- `hb deliver` stops on a held REFINING task with outcome `blocked`, naming the reason and the clear command, before it would select the fast lane automatically or start a groom.
- The brief's refine plan (`plan.refine` in `hb task brief --json`) leaves a held task out.
- The next step (`hb task next-step <id>` and the `next:` lines after a write) names the hold where it would propose to refine the task: `<id> is held from grooming (<reason>); clear it with hb task groom-hold <id> --clear --reason "<why>"`. The start screen (`hb start`) and the brief's next action at the top of `hb brief` offer another task that waits on you first, and name a held one, to its coordinator or PO, only when nothing else does. Open findings are still weighed, and a groomed text still asks its PO for the approval.

## What it leaves alone

- A hand-started `hb run hornbook-groom --task <id>` is not held, and the adjudication of a groom that already passed goes on.
- No record written by hand is blocked: save, fast lane, READY approval and close work as before.
- Pause and resume are unchanged. Pause a task that must stop everything; hold it when only its automatic groom must wait.
- `hb task next` proposes no task that still has to be groomed, so a REFINING hold does not change it.
