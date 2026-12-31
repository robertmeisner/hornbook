# Hornbook guide: builds wait while the run journal is damaged

`hb pump` takes no READY task while the project's run journal cannot be read, so a damaged journal leaves no task claimed without a build.

Every build launch refuses while a line of `.hornbook/runs.jsonl` (legacy `.harness/runs.jsonl`) is damaged and not yet reviewed, and `hb deliver` stops before it claims. In each cycle, before it reads the READY proposals, the pump runs the same journal read `hb deliver` runs. While it refuses, the pump claims and starts no new build, and grooms go on as they do under a quota stop.

## The line

```
NEEDS COORDINATOR: builds wait for the run journal recovery: <refusal>; this pump claims and starts no new build until the journal reads again, and grooms go on
```

`<refusal>` is the journal read's own refusal, for example `Damaged .hornbook/runs.jsonl line 2 (12 bytes). ...`: the path, the line number and the byte count, never the damaged text. The pump says the line once per refusal; damage elsewhere in the journal, or a restarted pump, says it again.

## What to do

Review the damage as [When the journal blocks work](run-records.md#when-the-journal-blocks-work) describes. Once the journal reads again, the next cycle claims READY tasks as before; the pump needs no restart.

## What the wait leaves alone

- Builds of tasks already claimed (a deferred retry, idle-claim recovery or a repair build) start or fail as before; they claim nothing new.
- Grooms, adjudications, rechecks and conflict repairs start as before.

## Launches wait for provider registration

The pump also takes no READY task while the active release runs on a provider the Archon home has not registered (DH-2166). Grooms, adjudications and the pump's other runs wait too, because `hb run` refuses every launch on the same gap (DH-2172); runs already in flight are still watched and recorded. While a provider is missing, the pump says once:

```
NEEDS COORDINATOR: launches wait for provider registration: <gap>; this pump claims and starts no new run until the providers are registered
```

`<gap>` names the Archon home and each missing provider and ends with what to run: `hb tools`, which registers them. Once they are registered, the next cycle claims READY tasks and starts runs as before; the pump needs no restart.
