# Hornbook guide: Checking why a task still waits

`hb brief` names each paused or held task whose reason nobody has checked for a week, and `hb task still-waits` records that somebody checked it and that it still holds.

A task waits for a written reason: an answer, another task, a date. The reason can end without anybody noticing, and then the task waits for nothing while its old reason is still told to people. hb does not judge whether a reason has ended. It asks for a look once a week.

## The list in the brief

`hb brief` shows the list under `waiting a week or longer`, the longest wait first, and `hb brief --json` carries it as `longWaits` in its `backlog` part. It is absent when no task needs a check. It holds:

- paused tasks (`hb task pause`);
- tasks [held from grooming](groom-hold.md) (`hb task groom-hold`);
- tasks [held from starting](start-hold.md) (`hb task start-hold`).

Each task has one entry, also when it is both paused and held:

```text
waiting a week or longer; check that the reason still holds before you repeat it to a person
  APP-7 Export as a table: held from grooming for 12 days, since 2026-03-02: waits for the new file format
    does it still hold? If so: hb task still-waits APP-7 --reason "<one sentence>" --as <coordinator or PO>
    if not, clear the hold: hb task groom-hold APP-7 --clear --reason "<why it may go on>" --as <coordinator or PO>
```

- **The age** counts from the start of the wait: the first pause since the last resume, or the first hold since the last one was cleared or ended with the task it was to last until. A second pause or hold does not make the wait younger.
- **The reason** is the newest one written. A pause recorded without a reason, which earlier releases allowed, says `no reason is written down`.
- **The week** is seven full days. It counts from the newest of the start of the wait, a newer pause or hold with its reason, and the last recorded check.

## When the reason still holds

```bash
hb task still-waits <id> --reason "<one sentence: what you checked>" --as <coordinator or PO>
```

The task leaves the list for a week and then comes back with its first date. The check is a record in the task's history. It changes nothing else: the stage, the version, the pause or hold with its reason, and the next step stay as they are.

- Only the task's coordinator or PO, or a delegate either recorded, may record a check, also on a paused task. A check by anyone else is refused, and one written to the ledger by other means does not count.
- A task that is neither paused nor held is refused (`<id> is neither paused nor held`), and nothing is written.
- To give a new reason instead, pause or hold the task again with it. That also counts as a check.

## When the reason has ended

- **A hold:** its coordinator or PO clears it with the command the entry names. While the task is also paused, the hold can be cleared only after the resume.
- **A pause:** only a person lifts it. The entry names who may, and the `hb task resume` command that records their decision. Tell them that the reason has ended and ask whether the task goes on; see [resuming a task](tasks.md).

## Beside an earlier release

An hb from before this command does not know the record: it leaves it out, `hb task verify` there names it in a warning, and the task stays paused or held as before.
