# Glossary

The words the hb ui page and this manual use, in the order a task meets them. Back to the [manual](index.md).

## Stage

A stage is where a task stands on its way from an idea to done. The app calls the stages by plain names, and commands use the name in brackets: Idea (`IDEA`), Refinement (`REFINING`), Ready (`READY`), Build (`IMPLEMENTING`), Review (`REVIEW`), Waiting to land (`VERIFY`), To accept (`ACCEPTANCE`) and Done (`DONE`). A task that will not be done is Closed (`CLOSED`). Live shows building and review as one place, `Build and review`. A task moves to the next stage only when that stage's [gate](#gate) passes.

## Gate

A gate is a check the backlog ledger makes before a task may enter a [stage](#stage), such as a PO approval before [Ready](#ready) or commits after the baseline before Review. A refused command names the gate that is missing, and the fix is to supply it, never to work around it.

## Groom

To groom a task is to turn a rough idea into a clear, testable task card with a description, scope, acceptance criteria and a plan. The groom workflow drafts the card, has it [grilled](#grill) and merges the findings, so the product owner can approve it as [Ready](#ready).

## Grill

A grill is the independent review of a drafted task card during a [groom](#groom). Reviewers question its structure and risks and report findings; a blocker finding must be settled before the task can become [Ready](#ready).

## Ready

Ready (`READY`) is the [stage](#stage) of a task the product owner has approved for building. Only such a task can be [claimed](#claim), and editing its criteria or scope afterwards drops the approval.

## Claim

A claim is a builder's record that it is taking a [Ready](#ready) task: it names the builder, the task branch, the baseline commit and the paths the change will touch. Other builders see those paths as held, so two tasks do not change the same files at once.

## Build

A build is the workflow run that delivers a [claimed](#claim) task: an agent implements the change on the task branch, the project's checks run, and a [review](#review) follows. A build that passes leaves the task in Review.

## Review

A review is an independent check of a built change against its task's acceptance criteria. Only blocker findings, each naming a file, a line and how it fails, stop the change; smaller findings stay recorded as advice.

## Recheck

A recheck is a second look after a finding was repaired: a reviewer checks whether the repair settles the finding. A task recheck follows a [grill](#grill) repair and a code recheck follows a [review](#review) repair. The word also names the look a [landing](#landing) needs when a merge changed the reviewed patch: a reviewer reads what the merge made of it before it lands.

A task text saved by its product owner, or by a delegate they recorded, needs no new recheck while no blocker is open, and neither does one that only a reviewer's own words changed; see [the guide page on tasks](https://github.com/robertmeisner/hornbook/blob/main/docs/guide/tasks.md#a-task-from-idea-to-done).

## Lane

A lane is one place where a task's [build](#build) runs, in its own worktree. The pump keeps a set number of lanes busy, so several tasks are built at once without sharing files.

## Landing

A landing brings one or more finished tasks, each [built](#build) and [reviewed](#review), into the project's integration branch together and checks them once, as one result. A task whose merge changed the reviewed patch needs a [recheck](#recheck) first. The tasks keep the [stage](#stage) Waiting to land until they have landed and the landed result is checked, and then go to [acceptance](#acceptance).

## Acceptance

Acceptance is the last [stage](#stage) before Done, which the app calls To accept: the owner, or the product owner the owner delegated to, checks the delivered result against the acceptance criteria. Accepting it moves the task to Done and rejecting it sends it back with the reason.

## Fast lane

The fast lane is a shorter route for a small fix that has not been [groomed](#groom) yet. The coordinator writes its task card with one to three observable criteria (up to eight when its task size is `large`, or the project's own number), and the product owner approves it as [Ready](#ready) without the full groom; review and [acceptance](#acceptance) stay required.

## Cohort

A cohort is a group of runs that used the same provider, model, model class and thinking effort for each step. Metrics are reported per cohort and never pooled across cohorts, so a comparison never mixes different models by accident.

## Optimisation entry

An optimisation entry is one option in the project's optimisation log, such as a different model or test selection for a step, with the measured evidence for and against it. Its weight says how well the evidence supports it; an entry that becomes a binding rule moves into the project's rules and is archived.
