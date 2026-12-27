# Improvements

What the harness tried, measured and suggested. Here you see which changes to the way of working helped, which failed and which are still open. Nothing on the page changes a record.

- The view: `/p/<project>/improvements`
- Everything here is recorded text shown as data: the view runs nothing a suggestion names.

## The optimisation log

### What it shows

Each active [optimisation entry](glossary.md#optimisation-entry) appears once, under its result. The filters at the top say how many entries each result has:

- **Worked**: the evidence shows that the change helps.
- **Failed**: it made things worse.
- **Unclear**: the evidence does not settle it yet.

Select one to see every entry with that result, or **All** to go back to the short lists. Under **All**, overdue checks come first in each group and always show. Entries with none of the three stand last, under **No result recorded**, only when there are any.

On a row, **Expected** shows the intended benefit, **Tasks** links each known task and shows its stage, and **Result** says how it went. A task can be done while the result is still Unclear.

### The rule

- The result is the status in the optimisation log (`hb task optimise list`): works, fails or unclear.
- The tasks are the IDs named in the option or rule, read at the same ledger revision as the log. Tasks mentioned only in evidence stay linked there.
- An entry's weight halves each half-life after confirmation. Below 0.25 it becomes overdue for a re-test or archiving.
- **Measured** shows the before and after of the newest line that holds one, such as `check time 27 min -> 19 min`. Where that line states only the pass rate or the median wall time, both stand, the other one from an older line.
- Where lines hold numbers but no before and after, Measured is left out. Only an entry without any number says that none are recorded.

### How to use it

Follow a task link to check its progress. Open the row for the full change, latest evidence, measurements, result and next check. Open **Evidence** for the complete history. The coordinator records re-tests and archives entries with `hb task optimise`.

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

When it says Due now, the next pump starts it, or the coordinator runs `hb run hornbook-retro`. List its proposals with `hb retro <run-id>`, file the ones worth doing and record a decision for each of the others. To change it, set `deliveryRetro.everyHours`, `deliveryRetro.everyAccepted`, `deliveryRetro.everyLanded` or `deliveryRetro.off` in the project's `hornbook.json`; start one by hand with `hb run hornbook-retro --as <host>:<name>`.
