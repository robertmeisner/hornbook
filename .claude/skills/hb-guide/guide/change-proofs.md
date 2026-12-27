# Hornbook guide: Proving a change in less time

A build shows that its change works, and the refinement before it shows that the task's checks can work. This page says how the agents get the same proof with less waiting. No check is dropped, and the review and the check before landing stay as they are.

The rules on tests and faults are for work that has automated tests. A text or data project is inspected as before.

## When a task asks for a time

A shared, busy machine cannot show a time reliably, so a time is never a pass mark.

1. **A count comes first.** Where the number of programs started, test runs or requests shows the promise, the task asks for that count.
2. **A time only when nothing else shows it.** When time is what the task promises and no count shows it, the build measures once before and once after the change, and notes the machine's load each time.
3. **Three pairs only when the first is unclear.** The first pair is unclear when the faster side takes more than two thirds of the slower side's time. The build then goes on to three pairs and compares their medians.

For example, 60 seconds before and 30 after is clear, and one pair is enough. 60 before and 50 after is unclear, so the build measures three pairs.

The build writes the times to a file of the run, and the coordinator reads them.

## Trying faults side by side

To show that a test catches a fault, a builder puts a small fault into the code and watches the test fail. When several such faults do not depend on each other, the builder tries them at the same time:

- Each fault has a copy of the project of its own and runs only the tests that cover it.
- As many run at once as the machine has places for ([small places](checks.md#small-places)); the others wait their turn.
- The tests must pass in the copy before the fault goes in, and then fail because of the fault. A copy that is not set up properly proves nothing.
- The builder waits for all of them before it goes on, commits no fault and removes the copies.

All other checks of a build still run one command at a time.

### Faults on the old code

A fault is tried on the code from before the change only when the task claims that the old tests missed it. The test that reproduces a defect is something else: it must still fail on the unchanged code.

## What a refinement leaves to the build

While a task is refined, its writer and its reviewers run a test only to settle a fact the text depends on: whether a check can fail at all, for example, or the one starting count a target is set from. Times, repeats and tables of faults that a criterion asks for are left to the build. See [trying the change while a task is refined](groom-trial.md).
