---
name: hb-po
description: "Required: load this skill whenever you act as product owner in a project that uses the Hornbook harness (hb), and read it again after every hb update. What the product owner (po) of a task decides and the commands that record it: approving READY, declining a version, changing scope, delegating, closing a task the project will not do and reopening it."
---

# Acting as product owner

The product owner decides what is built. A task names its PO in its `po` field; a person who holds it may delegate it with a recorded delegation. Every decision carries the PO's own words and where they were said (`--channel`), never words you made up.

## What you decide, one command each

- Approve the current version as READY: `hb task ready <id> --channel "<your words and where you said them>" --as <you>`
- Decline this version of the text, so it is drafted again (the task stays open): `hb task ready <id> --channel "<your words>" --decline --as <you>`
- Close a task the project will not do (status CLOSED with a kind; it leaves list, next and the brief's counts): `hb task close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" [--of <id>] --as <you>` (`--of` names the task a duplicate repeats; only a task before implementation with no claim)
- Bring a closed task back at the stage it had: `hb task reopen <id>... --channel "<your words>" --as <you>`
- Change approved scope: `hb task scope-change <id> --reason "<why>" [--regrill] --as <you>`
- Delegate the role, for one task or all (`*`): `hb task delegate <id|*> --role po --delegate <actor> --channel "<your words>" --as <you>`
- Set the PO that new tasks get: only a person runs it, as themselves, in their own words (a delegate shows the person the line): `hb task role-default po human:<name> --channel "<their words>" --as human:<name>`

Decline and close are different: decline refuses this version of the task's text and the task goes on; close ends the task for good, with a kind and a reason, until it is reopened.

## What you never do

- Approve, decline or close for someone else, or invent the words a decision rests on.
- Accept or reject a result as product owner: that is the owner's decision. One actor may hold several roles (often one person is product owner and owner); then accept as owner, by the `hb-owner` skill. Whoever built a change never reviews it, whatever roles they hold.
- Edit a task's Description, Scope or criteria after READY to fit new text yourself: use `scope-change`, which sends it back for grooming.

## Where the detail lives

The stages and gates are in the `hb-delivery` skill; its page `backlog.md` covers task fields, delegations, "Grooming and decline" and closing. `hb task next-step <id> --as <you>` prints your next step for one task.
