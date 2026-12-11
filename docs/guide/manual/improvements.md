# Improvements

The Improvements view shows how delivery is made faster or cheaper: what the harness tried, measured and suggested. It opens at `/p/<project>/improvements`, with a summary row of its counts first. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

Everything here is recorded text shown as data: the view changes nothing and runs nothing a suggestion names.

## The optimisation log

### What it shows

One row per active [optimisation entry](glossary.md#optimisation-entry), grouped under Overdue for a re-check, Still measuring, Keep, Drop and Other, five per group with the rest folded. A row gives the experiment's short title, wrapped to at most two lines, its next check on the right and, under the title, its latest evidence with up to two before and after numbers. The group heading names the decision, so only a row under Overdue for a re-check or Other shows its decision too, and an evidence line that starts with its own day shows that day once. Opening a row shows its card: Why, Measured, Decision, Next check and the evidence lines.

### The rule

The entries come from the project's optimisation log on the backlog ledger (`hb task optimise list`). The decision is keep for an entry that works, drop for one that fails and still measuring for one that is unclear. An entry's weight halves every half-life since it was last confirmed; once it falls below 0.25, two half-lives after its last confirmation, the entry is flagged and shows Overdue with a re-test or archive mark. Measured shows a pass rate or median wall time only when an evidence line states it as `pass rate a% -> b%` or `median wall time a min -> b min`; nothing is computed.

### How to use it

Start with Overdue for a re-check: each entry there needs a new measurement or archiving, which the coordinator records with `hb task optimise`. Read Still measuring for experiments whose evidence is not clear yet, and Keep and Drop for what has been settled.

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
