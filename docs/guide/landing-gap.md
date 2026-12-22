# Hornbook guide: When no one can land a change (a landing gap)

A role handover can give a project's tasks to an agent that may not land changes on the branch those tasks go to. The work is then built, checked and reviewed, and only the landing refuses it. `hb task handover` warns about this at once, and `hb brief` repeats the warning until it is solved.

The warning changes nothing else. The handover is recorded and exits 0, who may land stays as it was, and the check at landing is the same.

## What a landing gap is

Each project lists who may land on each integration branch in `integration.allow` of its manifest, `hornbook.json` (or `harness.json` in an older project), and the list that counts is the one committed on that branch. A branch has a landing gap when no coordinator or PO of the open tasks that go to it is on that list. Recorded delegates count as coordinators and POs. Finished, closed and parent tasks do not.

Nobody may land when the manifest is missing or unreadable, when the list is malformed or holds a pattern such as `claude:*`, or when the branch has no entry or more than one. This is the rule the landing itself uses.

## The warning lines

After a successful `hb task handover`, each branch with a gap gets one line on stderr:

```text
warning: main: no coordinator or PO of its open tasks (claude:new) may land there; as last fetched from origin, codex:old may; to let one of them land, an agent on that list lands a reviewed change of integration.allow in hornbook.json there, or the project's owner commits it when nobody on the list is available
```

When nobody may land, the line says so and names only the owner's way out.

hb looks at every open task of the project, not only the ones handed over. It reads the branch as this checkout last fetched it and fetches nothing for the warning, so a change made since then shows after the next fetch. In a project with a [private workflow remote](tasks.md#private-workflow-remote) it reads that remote's branch and never the public origin's list.

A branch this checkout has not fetched claims no gap. It gets a note instead:

```text
note: release/1: who may land there is unknown, because this checkout has not fetched it from origin
```

Fetch the branch with `git fetch` and read `hb brief` again. A branch hb can tell no longer exists is left out.

With `--json` the output carries `landingGap`, a list of `{ branch, leads, landers, manifest, remote }`, and `landingUnknown`, a list of `{ branch, remote }`. Both are empty when there is nothing to say.

## What the brief shows

`hb task brief`, whose backlog part `hb brief` prints, adds a `landing gaps` section with the same lines. `--short` prints one `landing gaps: <n> — ...` line, and `--json` carries `landingGap` and `landingUnknown` when they are not empty. The section goes away once the fetched branch names one of the coordinators or POs, or once no open task goes to the branch.

## The way out

- **An agent on the list is available.** It lands a reviewed change that adds the new coordinator to the branch's entry in `integration.allow`, through the ordinary route for a change. The best moment is before the old coordinator leaves.
- **Nobody on the list is available, or the list is empty.** The project's owner commits that change to the branch.

A handover grants no landing permission by itself, and an agent that is not on the list never adds itself. Handing coordinator or PO to an agent already on the list closes the gap too (see [tasks](tasks.md)).
