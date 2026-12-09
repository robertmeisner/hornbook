---
name: hb-po
description: "Required: load this skill whenever you act as product owner in a project that uses the Hornbook harness (hb), and read it again after every hb update. Product owner decisions."
---

# Acting as product owner

By default the agent that sets the harness up is the coordinator and the product owner, and a person is the owner. An agent becomes the owner only when a person says so, recorded with their words. A task names its PO in `po`; a person may delegate. Decisions carry the actor’s words and where said (`--channel`).

With the coordinator, define concrete goals from the owner’s stated purpose in `docs/goals.md`; reconcile authorized goals from elsewhere into it, without inventing a purpose or duplicating stores. Maintain it as the authorized outcome changes and check it before shaping or approving work. One actor performs both duties; resolve material ambiguity with the owner.

Before READY, critically assess demonstrated need, fit to the project's goal, proportionate scope and an observable outcome. After a passed groom, still decline, narrow, defer or close as appropriate. Use existing records; the coordinator records goal fit when roles differ.

Before READY, also check that the task is written for people, by three rules: a plain title that says in plain words what a person gains; a plain opening, the Description's first paragraph, of two to four plain sentences a newcomer understands, saying what changes, for whom, and what is in and out, with technical detail after it; and outcome first criteria, each stating the outcome a person can see and then the check that proves it. Ask the drafter to fix a task that misses one; a grill reports it as a should finding, never a blocker.

For owner acceptance, compare evidence with the goal and convey conclusions and limits in the handoff or decision record. A checklist alone does not prove progress; acceptance is the owner’s separate decision.

## What you decide, one command each

- Approve the current version as READY: `hb task ready <id> --channel "<your words and where you said them>" --as <you>`
- Decline this version for redrafting: `hb task ready <id> --channel "<your words>" --decline --as <you>`
- Close a task the project will not do (CLOSED): `hb task close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" [--of <id>] --as <you>` (`--of` names the task a duplicate repeats; an unclaimed task at any stage before ACCEPTANCE, paused or not; ACCEPTANCE is left to its owner)
- Reopen a closed task: `hb task reopen <id>... --channel "<your words>" --as <you>`
- Change approved scope: `hb task scope-change <id> --reason "<why>" [--regrill] --as <you>`
- Delegate the role, for one task or all (`*`): `hb task delegate <id|*> --role po --delegate <actor> --channel "<your words>" --as <you>`
- Take the role back for future tasks; earlier approvals stay: `hb task role-default po=human:<name> --channel "<their words>" --as human:<name>`

Decline and close are different: decline refuses this version; close ends the task until reopened.

## What you never do

- Decide for someone else or invent decision words.
- Accept or reject a result as product owner: that is the owner's decision, a person's or that of a delegate the owner recorded. Whoever built a change never reviews it, and a task text is grilled by someone other than its drafter, whatever roles you hold.
- Edit a task's Description, Scope or criteria after READY to fit new text yourself: use `scope-change`, which sends it back for grooming.

## Central files

Treat a card that appends whole paragraphs or functions to a central file many tasks edit (a README, one long guide page, a command table) as a sizing finding: ask for the feature's own file, or another unit of work's (a chapter, topic or data set), with at most a one-line link or registration in the central file, as `hb-project-shape` says.

## Where the detail lives

The `hb-delivery` skill covers stages, gates and backlog detail. `hb task next-step <id> --as <you>` prints your next step for one task.
