# Hornbook guide: When no one can land a change (a landing gap)

Check who can land work before the team spends time building and reviewing it. When you choose a branch, hb checks the defaults for new tasks. After a handover and in the brief, hb checks who holds the roles on open tasks.

## When you choose a branch

After `hb task set integration <branch>` succeeds, even if the value is unchanged, hb compares the recorded coordinator and product owner (PO) defaults with the branch's `integration.allow` list. This works before the first task targets that branch. The usual confirmation or `--json` result stays on stdout. Look on stderr for one of three results.

- **A match** names each listed default role and actor. For example, `note: As last fetched, origin/team lists default coordinator claude:new in hornbook.json (integration.allow).`
- **A warning** names the defaults that missed the list, who is listed and [how to correct the manifest](#the-way-out).
- **Unknown** means hb lacks the evidence to compare them. Check missing defaults with `hb task who`. If hb cannot read the branch or its objects, verify the branch on the workflow remote, fetch it and repeat the setting command.

The comparison uses the branch as last fetched from the workflow remote, including a [private route](tasks.md#private-workflow-remote). It adds no fetch. A warning or an unknown result leaves the selection in effect. Existing tasks, roles and permissions stay the same. A match describes the allow list only. Branch protection and all landing checks still apply.

## What a landing gap is

Each project lists who may land on each integration branch in `integration.allow` of its manifest, `hornbook.json` (or `harness.json` in an older project), and the list that counts is the one committed on that branch. A branch has a landing gap when no coordinator or PO of the open tasks that go to it is on that list. Recorded delegates count as coordinators and POs. Finished, closed and parent tasks do not.

Nobody may land when the manifest is missing or unreadable, when the list is malformed or holds a pattern such as `claude:*`, or when the branch has no entry or more than one. This is the rule the landing itself uses.

## The warning lines

A successful handover stays recorded and exits 0 even if it leaves a gap. The warning grants no permission, and `hb brief` repeats it while the gap remains.

After a successful `hb task handover`, each branch with a gap gets one line on stderr:

```text
warning: main: no coordinator or PO of its open tasks (claude:new) may land there; as last fetched from origin, codex:old may; to let one of them land, an agent on that list lands a reviewed change of integration.allow in hornbook.json there, or the project's owner commits it when nobody on the list is available
```

When nobody may land, the line says so and names only the owner's way out.

hb looks at every open task of the project, not only the ones handed over. It reads the branch as this checkout last fetched it. Each fetch of the backlog also brings the branches its tasks name, so a gap on a branch made on another computer is named at once. The warning itself fetches nothing: a change made since then shows after the next fetch. In a project with a [private workflow remote](tasks.md#private-workflow-remote) it reads that remote's branch and never the public origin's list.

A branch of which this checkout has no copy claims no gap. Most often origin does not have that branch. It gets a note instead:

```text
note: release/1: who may land there is unknown, because this checkout has no copy of it from origin; hb brings one with the backlog once origin has the branch
```

Push the branch, or correct the name on the task. hb asks origin for a missing branch again after ten minutes; to see the answer at once, run `git fetch` and read `hb brief` again. A branch hb can tell no longer exists is left out.

With `--json` the output carries `landingGap`, a list of `{ branch, leads, landers, manifest, remote }`, and `landingUnknown`, a list of `{ branch, remote }`. Both are empty when there is nothing to say.

## What the brief shows

`hb task brief`, whose backlog part `hb brief` prints, adds a `landing gaps` section with the same lines. `--short` prints one `landing gaps: <n> — ...` line, and `--json` carries `landingGap` and `landingUnknown` when they are not empty. The section goes away once the fetched branch names one of the coordinators or POs, or once no open task goes to the branch.

## The way out

- **An agent on the list is available.** It lands a reviewed change that adds the coordinator or PO to the branch's entry in `integration.allow`, through the ordinary route for a change. The best moment is before the old coordinator leaves.
- **Nobody on the list is available, or the list is empty.** The project's owner commits that change to the branch.

A handover grants no landing permission by itself, and an agent that is not on the list never adds itself. Handing coordinator or PO to an agent already on the list closes the gap too (see [tasks](tasks.md)).
