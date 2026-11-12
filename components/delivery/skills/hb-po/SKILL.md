---
name: hb-po
description: "Required: load this skill whenever you act as product owner in a project that uses the Hornbook harness (hb), and read it again after every hb update. The product owner’s decisions and commands."
---

# Acting as product owner

The product owner decides what is built. A task names its PO in `po`; a person may delegate the role. Decisions carry their words and where they were said (`--channel`): an agent gives its own, never inventing a person’s words.

Before READY, assess demonstrated need, fit to the project's goal, proportionate scope and an observable outcome. Even after a passed groom, decline, narrow, defer or close a proposal as appropriate. Use existing decision and goal-fit records; the coordinator records goal fit when roles differ.

For owner acceptance, compare delivery evidence with the intended goal and convey your conclusion and limitations in the existing handoff or decision record. A completed checklist alone does not prove progress; acceptance is the owner’s separate decision.

## What you decide, one command each

- Approve the current version as READY: `hb task ready <id> --channel "<your words and where you said them>" --as <you>`
- Decline this version of the text, so it is drafted again (the task stays open): `hb task ready <id> --channel "<your words>" --decline --as <you>`
- Close a task the project will not do (status CLOSED with a kind; it leaves list, next and the brief's counts): `hb task close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" [--of <id>] --as <you>` (`--of` names the task a duplicate repeats; only a task before implementation with no claim)
- Bring a closed task back at the stage it had: `hb task reopen <id>... --channel "<your words>" --as <you>`
- Change approved scope: `hb task scope-change <id> --reason "<why>" [--regrill] --as <you>`
- Delegate the role, for one task or all (`*`): `hb task delegate <id|*> --role po --delegate <actor> --channel "<your words>" --as <you>`
- A person takes the product owner role back for the tasks created after it, as themselves (an agent shows the person the line; approvals already given stay): `hb task role-default po=human:<name> --channel "<their words>" --as human:<name>`

Decline and close are different: decline refuses this version of the task's text and the task goes on; close ends the task for good, with a kind and a reason, until it is reopened.

## What you never do

- Approve, decline or close for someone else, or invent the words a decision rests on.
- Accept or reject a result as product owner: that is the owner's decision, a person's or that of a delegate the owner recorded. Whoever built a change never reviews it, and a task text is grilled by someone other than its drafter, whatever roles you hold.
- Edit a task's Description, Scope or criteria after READY to fit new text yourself: use `scope-change`, which sends it back for grooming.

## Where the detail lives

The stages and gates are in the `hb-delivery` skill; its page `backlog.md` covers task fields, delegations, "Grooming and decline" and closing. `hb task next-step <id> --as <you>` prints your next step for one task.
