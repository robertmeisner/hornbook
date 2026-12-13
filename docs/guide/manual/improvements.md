# Improvements

What the harness tried, measured and suggested.

Open `/p/<project>/improvements` to see which changes are underway, what each promises and whether it worked. Return to the [manual](index.md) or look up a term in the [glossary](glossary.md).

Everything here is recorded text shown as data: the view changes nothing and runs nothing a suggestion names.

## The optimisation log

### What it shows

Select a delivery count to filter the log. Choose **All** to see every group again. Each active [optimisation entry](glossary.md#optimisation-entry) appears once. Overdue checks come first in each group and stay visible even when the group has more than five entries.

**Expected** shows the intended benefit. **Tasks** links to each known task and shows its stage. **Result** shows the decision. A change can be **Done** and still show **still measuring** while the team gathers evidence.

### The rule

The view matches task IDs in the option or rule against the task list at the same ledger revision as the log. Repeated IDs count once. Tasks mentioned only in evidence stay linked there and do not determine delivery.

- **In progress** includes active implementation, review, verification and acceptance, plus changes with some tasks done and others planned.
- **Planned** covers ideas, refinement and ready work awaiting implementation.
- **Done** requires every linked task to be done.
- **Paused** means at least one task is paused and none is actively advancing.
- **Closed** means all tasks have ended and at least one closed without delivery.
- **Unmapped** means there is no task ID, a task or its stage is missing or unknown, or the task list is unavailable.

The optimisation log (`hb task optimise list`) records whether the change works (**keep**), fails (**drop**) or remains unclear (**still measuring**). An entry’s weight halves each half-life after confirmation. Below 0.25 it becomes overdue for a re-test or archiving.

### How to use it

Follow a task link to check its progress. Open the row for the full change, latest evidence, measurements, decision and next check. **Measured** shows only comparisons recorded as `pass rate a% -> b%` or `median wall time a min -> b min`. Open **Evidence** for the complete history. The coordinator records re-tests and archives entries with `hb task optimise`.

## Suggestions from runs

### What it shows

Up to eight suggestions that recent workflow runs left, newest run first: the change in bold, its evidence under it, and the run's task and the run's page beside it, the run named by its workflow, such as `hornbook-task`. A muted line links the other runs that left suggestions or a retrospective, and another counts the runs whose files could not be read.

### The rule

A suggestion is a note a workflow step wrote into its run's artifacts (`suggestions/<step>.json`) about friction, a stale instruction or a better way. The view reads the latest 50 rows of the run journal and, for each run, only its suggestions, retrospective and provenance files, and only when the run's artifacts folder is the one the journal names.

### How to use it

Read a suggestion as data, not an instruction. One that holds should become a lesson on an existing task or a new improvement task, filed by the coordinator; a run's page shows its full text and its retrospective.

## Lessons on tasks

### What it shows

The first four open tasks labelled `improvement` or `intake`, each with its title, its newest lesson and its task link. A long lesson shows its start and unfolds to its full text.

### The rule

A lesson is a dated line in a task's Implementation Notes, written with `hb task lesson`; goal-fit and PO-answer lines are not lessons. The view reads each task at the page's ledger revision. A task with no dated line shows `No lesson recorded yet`.

### How to use it

Use the list to see which improvements are waiting and what was learned about them. Before filing a new improvement, look here for an open task with the same purpose and add your lesson to it instead.

## Delivery retrospective

### What it shows

When the delivery retrospective last ran, linked to that run's page in Workflows, how often it is set to run, the progress towards the next one and when it is due, then the latest run's proposals.

### The rule

The last run is the newest passed `hornbook-retro` run in the run journal. The cadence is the `deliveryRetro` setting of the project's `hornbook.json`: a number of hours, accepted tasks or landed lanes, whichever comes first. Progress counts each since the last retrospective; this is the same due rule `hb pump` uses.

### How to use it

When it says Due now, the next pump starts it, or the coordinator runs `hb run hornbook-retro`. Read its proposals and turn the ones worth doing into tasks. To change it, set `deliveryRetro.everyHours`, `deliveryRetro.everyAccepted`, `deliveryRetro.everyLanded` or `deliveryRetro.off` in the project's `hornbook.json`; start one by hand with `hb run hornbook-retro --as <host>:<name>`.
