# Overview

The Overview is the page's landing view: what waits on a person, what runs now, what landed today and how the work trends. It opens at `/p/<project>/overview` for one project, and at `/overview` for all the projects the page was started with. A row of figures per project leads it: tasks waiting on you, runs in progress, tasks landed today, and the first-pass build rate and cost per task of the last 7 days, each a link to the view behind it; a figure that cannot be read, such as the runs when Archon's run list is unavailable, shows missing, never 0. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## Needs you

### What it shows

One card per decision that waits on a person: the project, the task's link and one action line, which is Accept result, Answer groom question or Approve READY. With nothing waiting the panel is one line.

### The rule

A card comes from the project's report on the backlog ledger, which the page reads when it starts. A task that has ended (DONE or closed) never waits. An open task gets one card for each of these, when the role it waits on is held by a person or by nobody:

- a material open question, which waits on the task's owner (Answer groom question);
- a task in REFINING whose only missing [gate](glossary.md#gate) into [READY](glossary.md#ready) is the product owner's approval of its current version (Approve READY);
- a task at [ACCEPTANCE](glossary.md#acceptance), which waits on its owner (Accept result).

The same item waiting on an agent is not shown here; the Tasks board lists it under With agents.

### How to use it

Open the task's link to read what is asked, then give your answer in the chat with the coordinator, who records it on the ledger in your words. The page itself changes nothing. `hb report` prints the same list from a project checkout.

## Running now

### What it shows

One row per workflow run that is running now: the task, the workflow, the current step and how long it has run. With nothing running the panel is one line.

### The rule

The rows come from the Archon console's list of active runs, matched with the project's run journal, read when the view opens. A project with no registered codebase runs nothing, and until the console is started from the sidebar the panel says that active runs are not shown. A console that cannot be read is named above the table, and the other projects still show.

### How to use it

Open the task to see its stage and history, or open the Archon console from the sidebar to follow the run step by step. A run that stays on one step much longer than usual is worth a question to the coordinator.

## Landed today

### What it shows

The tasks accepted in the last 24 hours, with their id and title; the badge counts them. The first 8 show and the rest fold behind Show N more.

### The rule

A task counts when it is DONE and its latest owner decision is an acceptance recorded in the 24 hours before the page's report was read. A rejected or older task is not listed.

### How to use it

Open a task to read what was delivered and the decisions in its history. The Metrics view shows how these deliveries add up over weeks.

## Trend, last six weeks

### What it shows

One block per project with two weekly lines over six weeks: Median lead time and First-pass build rate, with their direction from the first week to the last.

### The rule

The figures come from the same `hb metrics` reads as the Metrics view, for the [cohort](glossary.md#cohort) its dashboard opens on, so the lines never mix models. They are read when the Overview is opened, one report at a time, and kept; nothing is read while no one looks. A read that is still running shows a grey placeholder of the block's size, and one that has failed leaves a gap and a note; neither holds the page.

### How to use it

A rising lead time or a falling first-pass rate is a reason to open Metrics and look at the steps behind it. Name the cohort when you raise it with the coordinator.
