# Hornbook guide: READY tasks that wait on a dependency

`hb pump` names each READY task it leaves unbuilt because a task it depends on is unfinished, so a wait that cannot end is seen and you can decide the order.

A READY task is built only once every declared dependency has landed (ACCEPTANCE or DONE) or is overridden; a dependency the owner sends back before ACCEPTANCE makes it wait again. `hb task next --parallel` passes such a task over and lists why in its `skipped` entries (`<id>: dependency <dep> is <stage>`). When the pump reads that proposal to start builds, it says each wait once, and goes on claiming and building the other READY tasks as before. It never overrides a dependency, clears a hold or resumes a task itself.

## The plain line

```
<id> is READY and waits (<list>); this pump builds it once each dependency has landed (ACCEPTANCE or DONE) or is overridden with hb task override <id> --dependency <dep> --reason <why>
```

`<list>` holds one `dependency <dep> is <stage>` item per unfinished dependency, separated by commas. The line appears once per task and list; when the list changes (a dependency moves on, or another is added), the new wait is said once more. It also appears when a dependency's status cannot be read.

## The line that asks you to decide

```
NEEDS COORDINATOR: <id> is READY and waits on <dep>, which cannot move: <dep> is held from grooming (<reason>); decide the order: override the dependency with hb task override <id> --dependency <dep> --reason <why>, or clear the hold or resume <dep>
NEEDS COORDINATOR: <id> is READY and waits on <dep>, which cannot move: <dep> is paused; decide the order: override the dependency with hb task override <id> --dependency <dep> --reason <why>, or clear the hold or resume <dep>
```

For each new wait the pump reads the status of every dependency in it once. A dependency with a [groom hold](groom-hold.md) or a PAUSED condition will not move on its own, so the pump says one such line per dependency that cannot move, in place of the plain line. Override the dependency, or clear the hold (`hb task groom-hold <dep> --clear`) or resume the dependency, whichever order you want.

## When nothing is said

- No line is said in a cycle that reads no proposal: no free build place, a held build route or a quota stop. The wait is said at the next read.
- A hold or pause put on a dependency after its wait was said does not change the wait, so it is not said again; the next change of the list is.
- Only the dependency's own groom hold or pause counts as cannot move. A longer chain of waits, or the free text of a hold, is not read.
