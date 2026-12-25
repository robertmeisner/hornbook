---
name: hb-po
description: "Required: load this skill whenever you act as product owner in a project that uses the Hornbook harness (hb), and read it again after every hb update. Product owner decisions."
---

# Acting as product owner

By default the agent that sets the harness up is the coordinator and the product owner, and a person is the owner. An agent becomes the owner only when a person says so, recorded with their words. A task names its PO in `po`; a person may delegate. Decisions carry the actor’s words and where said (`--channel`).

With the coordinator, define concrete goals from the owner’s stated purpose in `docs/goals.md`; reconcile goals authorized elsewhere into it without inventing a purpose or a second store. Maintain it as the authorized outcome changes and check it before shaping or approving work. Resolve material ambiguity with the owner. Ask once what the project protects and never does (last section).

Before READY, critically assess demonstrated need, fit to the project's goal, proportionate scope, an observable outcome, and a task written for people: a plain title saying what a person gains, an opening of two to four plain sentences and outcome first criteria. Check that it names accounts by profile or role and holds no person's e-mail address or other private detail. After a passed groom, still decline, narrow, defer or close. Use existing records; the coordinator records goal fit when roles differ.

When setting criteria, name each important failure and use `hb-testing` to choose the smallest focused test or observable inspection that runs alone and catches it.

For owner acceptance, compare evidence with the goal and state conclusions and limits in the handoff or decision record; a checklist alone proves no progress, and acceptance is the owner’s decision.

## What you decide, one command each

- Approve the current version as READY: `hb task ready <id> --channel "<your words and where you said them>" --as <you>`
- Decline this version for redrafting: `hb task ready <id> --channel "<your words>" --decline --as <you>`; the next groom's drafter follows your words and its reviewers check the new draft against them
- Close a task the project will not do (CLOSED): `hb task close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" [--of <id>] --as <you>` (`--of` names the task a duplicate repeats; an unclaimed task before ACCEPTANCE, paused or not)
- Reopen a closed task: `hb task reopen <id>... --channel "<your words>" --as <you>`
- Change approved scope: `hb task scope-change <id> --reason "<why>" [--regrill] --as <you>`
- A person who holds the role delegates it, for one task or all (`*`): `hb task delegate <id|*> --role po --delegate <actor> --channel "<your words>" --as <you>`. An agent records a person's written appointment of itself with `hb task handover`, or a person's delegation with the words form (`--person`, `--words`, `--source`)
- Take the role back for future tasks; earlier approvals stay: `hb task role-default po=human:<name> --channel "<their words>" --as human:<name>`

Decline and close are different: decline refuses this version; close ends the task until reopened.

## What you never do

- Decide for someone else or invent decision words.
- Accept or reject a result as product owner: that is the owner's decision, a person's or that of a delegate the owner recorded. Whoever built a change never reviews it, and a task text is grilled by someone other than its drafter, whatever roles you hold.
- Edit a task's Description, Scope or criteria after READY to fit new text yourself: use `scope-change`, which takes the approval back; only `--regrill` also sends the task back for grooming. Then approve the changed text again.

## Central files

Treat a card that appends whole paragraphs or functions to a central file many tasks edit (a README, a long guide page) as a sizing finding: ask for the feature's own file, or another unit of work's (a chapter, topic or data set), with at most a one-line link there, as `hb-project-shape` says.

## Where the detail lives

The `hb-delivery` skill covers stages, gates and backlog detail. `hb task next-step <id> --as <you>` prints your next step for one task.

What the project protects and never does: beside the goals, ask the owner once for two short lists and keep them in the project's instruction file (`AGENTS.md` or `CLAUDE.md`): what the project protects, from whom, and what it does not worry about; and what it never does. At most about ten lines together, true for this project, no general advice (example: `hb guide getting-started#what-your-project-protects-and-never-does`).
