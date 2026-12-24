# Hornbook guide: files with a number in their name

In many projects files run or are read in the order of the number in their name: database migrations, decision records, chapters. Name such a folder once, and tasks that each add a file there can be worked on at the same time and land in any order. hb keeps the numbers right.

## Name the folder once

```bash
hb task set parallel.sequences '["migrations/","db/migration/V"]' --as human:<name>
```

Each entry is what stands before the number in the path: a folder with its `/`, and after it the start of the name if every name there has one. The answer repeats each folder and start, so a wrong one shows at once. The same people and roles may set it as `parallel.additive` (see "Backlog settings" in [Working in parallel](parallel.md#working-in-parallel)). The default is an empty list, and then nothing on this page applies.

| Entry | Fits | Does not fit |
| --- | --- | --- |
| `migrations/` | `migrations/0042_add_users.sql`, `migrations/0042_add_users/up.sql` | `migrations/README.md`, `migrations/old/0042_a.sql` |
| `db/migration/V` | `db/migration/V7__orders.sql` | `db/migration/R__views.sql` |
| `book/` | `book/07-the-storm.md` | `book/2026-11-28-notes.md` (a date with dashes), `book/1.2-draft.md` (a version with dots) |

The number is all the digits that follow, so `20261128093000_add_users.sql` works too. A date written another way, such as `2026_11_28_add_users.php`, counts as the number 2026: do not list such a folder.

## Write the folder into the card, not a number

A task that adds the next file names the folder in its `paths`, `migrations/`, and its text says "the next migration" instead of a number. Tasks that name the folder do not wait for each other there. Naming the folder also shares its other files, so a task that changes an existing file there names that file: two tasks that both name it still wait for each other.

## What happens when the tasks land

`hb lane prep` merges the tasks of one call from the lowest new number to the highest. A task started on another task's branch stays after it, and tasks without a numbered file keep their places.

A new file whose number is not higher than the last one already there gets the next number while its task is merged. With `0042` on the integration branch, a task that brings `0041_add_users.sql` lands `0043_add_users.sql`:

```text
new number in migrations/: 0041 became 0043 in 2 files, because 0042 was already there
```

- hb changes the file's name and the lines the task itself added, such as a list of migrations or a link to a chapter. It leaves every other line alone. A number of one to three digits without a leading zero changes only as part of the file's name, because a lone 5 can mean anything.
- Two new files that share a number, such as an `up` and a `down` script, go on sharing one. Several new numbers keep their order.
- A file that belongs to a number already there, such as a later undo script or a picture of a chapter, keeps it.
- When no new number can be given, `hb lane prep` leaves that task out, says why, and goes on with the others.

## What it costs

The merge now differs from what was reviewed, so an independent reviewer reads it before the lane can land: `hb lane recheck` starts that recheck, and its material names the old and the new number. A task whose number was already high enough needs no recheck for this.

A task that lands alone, without a lane, cannot get a new number. The landing refuses before its run starts and names `hb lane prep <task>`, which does the same for one task.

## What hb leaves to people

- Two tasks that add exactly the same file name are a merge conflict, as before.
- A gap or a double number that is already on the integration branch stays, also after a merge by hand.
- When the digits are used up, as after `9999`, the next number has one digit more. Check that your tool still sorts it last.
- hb runs no command of your project after it gives a number. A file with a checksum or a generated list may have to be built again; the lane's checks show it.
