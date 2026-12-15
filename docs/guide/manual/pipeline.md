# Pipeline

The Pipeline view draws where the project's tasks stand and how they move toward landing, in one picture. It opens at `/p/<project>/pipeline`. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

Pipeline reads the task list, lane state files and review records. Decisions are made in chat.

## Stages

### What it shows

See where the tasks stand, what the open lane holds and which reviewed tasks wait to land. The stage strip, the same as on the project's Overview: one tile per open [stage](glossary.md#stage) from IDEA to ACCEPTANCE with its task count; done and closed tasks are left out. The stages where work is in flight, REFINING to ACCEPTANCE, each carry a bar scaled to the largest of their counts, and the stage where work waits longest says `piles up here` with its reason, such as `8 waiting, about 12 days at this pace`. Each tile is a link to that stage's column on the Tasks board.

### The rule

The counts come from the task list at the page's ledger revision, the same list the Tasks view shows. A stage piles up only when it holds at least 3 waiting tasks, not paused and not parents, and they would take more than a day at the pace tasks left that stage in the last 3 days (approved, claimed, built, reviewed, landed or accepted). A full stage that keeps moving is not marked. Of several, VERIFY is marked when the Overview's flow line names landing the bottleneck; otherwise the one with the most days of waiting work, then the most waiting tasks, then the later stage, since it is closer to landing. When no stage piles up, or the ledger history cannot be read, no tile is marked.

### How to use it

Look at the stage that piles up first: work waiting there holds up what comes after it. Click a tile for the tasks behind its count: the Tasks board opens on that stage's column, on a phone too.

## Open lane

### What it shows

The open lane is the batch of reviewed tasks `hb lane` merges and checks together before it lands them in one push. Each task in the lane is a node on one track, in lane order, labelled `merged cleanly` when its merged patch is the one that was reviewed, or `patch differs` with the recheck status when it changed. Each task the lane left out is drawn beside the track with the files it conflicted on and when. Under the track, **Landing** shows the current state and how long it has lasted. The clock counts up. Hover over it to see when the state began in UTC. With no open lane the panel says so in one line.

### The rule

The lane state comes from `integration/lane/current.json` in the project’s state folder. For each differing patch, Pipeline checks the backlog for a recorded code review of that exact merge commit. A proposal alone or a review of another commit leaves the label at `land needs its recheck`. A match shows `recheck recorded` and the number of open findings, if any. If Pipeline cannot read the review records, it shows `recheck status unknown`.

### How to use it

While you see `Checks running`, there’s nothing to do. Otherwise, **What to do** explains the coordinator’s next step and shows the command below it. If the status is unknown, check the backlog before requesting another review. Resolve open findings before landing. A task left out goes to its claimant to resolve the conflict.

## Waiting at VERIFY

### What it shows

The reviewed tasks at VERIFY that are not steps of the open lane. A parent task is not listed: its stage follows its children, and only they land. Each task reads as its id link and its title. `Ready for the next lane` lists those with no recorded conflict. The others form conflict groups: each group lists once the files its tasks conflict on, then its tasks. The task to repair first is marked `repair first`, the only mark in the warning colour; under each task a muted line gives its priority and how long ago a lane left it out, such as `high · left out 2h ago`, and hovering the age shows the exact time in UTC. With no task waiting the panel says so in one line.

### The rule

A recorded conflict is one in the open lane's state, or one a closed lane recorded whose own time is within the last 24 hours; the newest per task counts. Tasks join one group when their conflicting files share a file. The task to repair first is the one with the highest priority, then the lowest id number. A conflict is evidence from a lane attempt, not a live merge test: a task repaired since then stays in its group until a lane takes it or the 24 hours pass, and a task never put in a lane counts as ready.

### How to use it

Repair the marked task of each group first: once it lands, the others in its group often merge cleanly. Put the ready tasks in the next lane.
