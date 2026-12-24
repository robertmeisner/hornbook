# Overview

The Overview is the page's landing view: what waits on a person, a summary of each project, what runs now, what was done in the last 24 hours and, when you ask, quality and cost. It opens at `/p/<project>/overview` for one project, and at `/overview` for all the projects the page was started with. Needs you is the first panel, so the first decision is on the first screen even on a phone. On All projects one table below it summarises the projects, a row each with aligned columns: Waiting on you, Running, Paused and Done, last 24 h, each value a link to the view behind it (Tasks, Workflows, or the Done list on the page); Running shows active runs (running, pending or queued) and a separate count of open landings, Paused the paused ones, and a value that cannot be read, such as the runs when Archon's run list is unavailable, shows missing, never 0. Under the table, a Tasks per stage panel draws each project's stage strip under its name, which links that project's own Overview: its tasks at each open stage, IDEA to ACCEPTANCE, each linking that stage's column on its Tasks board, without the pile-up mark, and missing with the reason when its task list cannot be read. On a project's own page the stage strip counts its tasks at each open stage, IDEA to ACCEPTANCE, in place of the table, marks the in-flight stage where work piles up (a stage piles up only when it holds at least 3 waiting tasks, not paused and not parents, that would take more than a day at the pace tasks left that stage in the last 3 days), and links each stage to its column on the Tasks board, which opens on that column on a phone too. These numbers are drawn in the link colour, and the top bar's need you and activity counts link the Needs you and Running now panels. On a project's own page a line under the heading says whether its pump runs, in economy mode with the agent pool's places or with its builds and grooms, and whether it lands, or that it is stopped or cannot be read, with the reason; All projects has no such line. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md). Its page reads, at a glance: decisions, tasks per stage (on all projects a summary and a stage strip per project), active runs and work done in the last 24 hours.

The picture, speaker and camera beside a title mean the project recorded an image, audio or video result, even if nobody selected it for preview. **Needs you** and **Done** show each kind once across up to 16 runs of that task among the project's latest 100 verdicts. The workflow link in Done still opens the last build.

**Running now** and **Failed attempts** show only that run's results, even when a later retry succeeded. Each list checks its first eight runs per project, including runs without results. These limits also apply on **All projects**. A blank row can mean the record was unavailable or outside those limits. An icon does not guarantee the file is still available.

On a single project, **Worktree space** shows the last saved estimates for successful and failed runs and how old they are. [Save a fresh preview or clean up successful runs](#worktree-space) in the terminal.

On a project or All projects, select **Open failed attempts** near the top to jump to **Failed attempts** under Done. The link counts only **Open** rows from the last 24 hours in this view and disappears when none remain. An earlier failure can remain open even with zero decisions waiting and no active runs. When data is incomplete, the count covers available rows only.

On a phone, the seven stage links wrap into closely spaced rows. Each track and fill stays inside its tile. Select a tile to open that stage on the Tasks board.

## Needs you

### What it shows

One card per decision that waits on a person: the project, the task's link, its title and one action line, which is Accept result, Answer groom question or Approve READY. With nothing waiting the panel is one line, `Nothing needs you.`; when nothing is running either, the page opens with the single line `Nothing needs you and nothing is running.` (or `No decisions waiting and nothing is running.` with open attempts) in its place and draws no Running now panel.

### The rule

A card comes from the project's report on the backlog ledger, which the page reads when it starts. A task that has ended (DONE or closed) never waits. An open task gets one card for each of these, when the role it waits on is held by a person or by nobody:

- a material open question, which waits on the task's owner (Answer groom question);
- a task in REFINING whose only missing [gate](glossary.md#gate) into [READY](glossary.md#ready) is the product owner's approval of its current version (Approve READY);
- a task at [ACCEPTANCE](glossary.md#acceptance), which waits on its owner (Accept result).

The same item waiting on an agent is not shown here; the Tasks board lists it under With agents. On All projects a backlog that two checkouts of one project read (the same first ledger commit and remote) gives its cards once, from the first named checkout.

### How to use it

Open the task's link to read what is asked, then give your answer in the chat with the coordinator, who records it on the ledger in your words. The page itself changes nothing. `hb report` prints the same list from a project checkout.

## Running now

### What it shows

For example, three runs work on A, B and C. One landing includes B, C, D and E. The top bar shows `3 runs · 1 landing`. Running now on Tasks shows `5 tasks` because B and C each count once. The landing count appears only while a landing is open and stays visible if the run list is unavailable.

Read Step to see which model is working and the effort assigned to each active AI step. A planned model comes from the launch profile. Unknown means the run lacks evidence for that value.

One row per workflow run in progress, drawn as the same row as the Workflows list and a task's Workflow runs: the task and its title, the workflow without its leading `hornbook-` (hover it for the full name and the run id), its state sign, the current step, when it started and how long it has run; a paused run is listed too, its state Paused. When reads as relative time, such as `9 min ago`; hover it for the exact time, such as `Started 9 Dec 2026, 04:10 UTC`. Elapsed reads as `45 s`, `9 min 35 s` or `1 h 05 min`. Under each run's row a track shows its steps in order, each with its state sign: done, running (pulsing, the line into it flowing), waiting or not yet; hover a step for its id, or click, tap or press Enter on it for a small bubble with its name, what it does and its state; Escape or a click elsewhere closes it. A faded step's state is not shown here; the run's page shows it. A run with no task shows what its workflow is for in Title. The open lane, if there is one, has its own Landing row: `Landing` linked to [its landing page](workflows.md#the-landing-page), its tasks in lane order, its current step and state, such as `Full check · Checks running`, and how long it has been at that stage. With nothing running and no open lane the panel is one line, `Nothing running.`, while something waits on you; with nothing waiting either, the page's single quiet line under Needs you says both and this panel is not drawn. On a phone each run reads as two lines: the task and its title first, then the other cells, smaller and muted, joined by " · "; a run past its usual time may put its bar and note under its time.

### The rule

The rows come from the Archon console's list of active runs, matched with the project's run journal, read when the view opens. A project with no registered codebase runs nothing, and until the console is started from the sidebar the panel says that active runs are not shown. A console that cannot be read is named above the table, and the other projects still show. A track's step states come from the console's live detail of the newest 5 active runs; for the other runs only the step Archon's run list names has a state and the others are faded, never guessed. The Landing row comes from the lane state the landing page reads; a lane state that cannot be read is named above the table.

### How to use it

Open the task to see its stage and history, or open the Archon console from the sidebar to follow the run step by step. A run that stays on one step much longer than usual is worth a question to the coordinator.

## Done, last 24 hours

### What it shows

The tasks accepted in the last 24 hours, with their id and title; the badge counts them. The first 8 show and the rest fold behind Show N more, in the same table; it opens without a reload and stays open while the page updates. On a phone each row reads as two lines, like Running now.

Under them come the failed attempts of the same 24 hours: each run that ended without success, with its task, title, workflow (linked to its run), the step where it stopped, when it started and the reason in one line; on a phone the row reads as two lines, the reason last. The reason is what actually stopped the run, not a summary such as "gate final-gate is failed": a problem the run put first (a provider refusal or a merge conflict), else who stopped it from outside and why, else the check that failed, else the error of the step that failed, else a later problem or the first coordinator item its implement stop left, else "no reason recorded". A cancelled run's reason ends with "(run cancelled)"; a long reason opens in full on a click. The heading shows the total and the open count, for example `2 failed · 1 open`. A task accepted in the same window appears in both lists if it had a failed attempt.

**Open** rows have a coloured stripe and name the person or agent the task waits on when Needs you or With agents lists them. A quieter row links to the latest retry in the same project with the same known task and workflow. **Passed later** means the retry passed after the failure. **Running now** means it started after the failure and is still running. Select the workflow name for the original run. The short reason keeps the failed check visible. Select a folded reason to read it in full.

### The rule

A task counts when it is DONE and its latest owner decision is an acceptance recorded in the 24 hours before the page's report was read. A rejected or older task is not listed.

A failed attempt is a run of any workflow that ended failed, blocked or interrupted in the 24 hours before the page was read; a passed run or an older one is not listed.

### How to use it

Open a task to read what was delivered and the decisions in its history. The Metrics view shows how these deliveries add up over weeks.

## Worktree space

### What it shows

The panel shows the estimated bytes and number of successful and failed worktrees at the time of the last save.

### The rule

Refreshing Overview reads the saved estimate without scanning the project. Each eligible worktree counts once, even when several runs share it. Every run must have completed in Archon and passed in hb for the worktree to count as successful.

### How to use it

To compare eligible worktrees without changing the saved figures, run `hb clean --completed-worktrees-only` in the project terminal.

- To update the panel, run `hb clean --completed-worktrees-only --save-preview` and refresh Overview.
- To remove successful worktrees and their run branches, review the preview first, then run `hb clean --completed-worktrees-only --yes`. Hornbook rechecks eligibility and keeps failed work available for diagnosis.

Keep `--completed-worktrees-only` on the confirmation command. Plain `hb clean --yes` can also retire failed work. For the counting rules and exclusions, see **Clean up successful runs** in the Hornbook guide (`docs/guide/clean-success.md`).

## Quality and cost

### What it shows

Closed, one line with a link that opens it (`?quality=1`). Open, each project's first-pass build rate and cost per task of the last 7 days, then Trend, last six weeks: one block per project with two weekly lines over six weeks, Median lead time and First-pass build rate, with their direction from the first week to the last. A short tick at the foot of a line marks a week in which a release was activated; the words Release activated under the lines name the mark.

### The rule

The figures come from the same `hb metrics` reads as the Metrics view, for the group of runs its dashboard opens on: the [cohort](glossary.md#cohort) with the most runs, so its lines hold one model setup, or, when no known setup ran, the runs whose model setup is unknown, which can mix models. The trend names the group. The rate and cost are never summed across projects. They are read only when the section is opened, two reports at a time and never two of one project, and kept, also when hb ui is restarted. From ten minutes on, a line under the trend says how old they are and whether a new report is being made; the closed section and a page no one looks at read nothing. Each pending figure and trend shows `Loading…` while the page refreshes automatically. Measured figures, including `0%` and `$0.00`, link to Metrics. Screen readers announce the project, measure, period and value. An unavailable figure says `Cannot read` without a link. A failed weekly read leaves a gap and a note.

### How to use it

A rising lead time or a falling first-pass rate is a reason to open Metrics and look at the steps behind it. Name the cohort when you raise it with the coordinator.
