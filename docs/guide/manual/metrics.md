# Metrics

The Metrics view shows how fast and how well delivery goes for one model [cohort](glossary.md#cohort), beside the previous period and over six weeks. It opens at `/p/<project>/metrics` on the last seven days; the Period selector offers 7, 14 or 30 days, and `?since=` and `?until=` set any range. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

The page is read-only and computes no measure: every figure is what `hb metrics --json` reports. It only sets a value beside the previous period's to say lower, higher or same, and whether that is better or worse.

## How old the numbers are

### What it shows

The line above the numbers says when they were read, such as `Read 12 min ago · a new report is being made`. It counts from the start of the oldest report on the page. It also names another hb version that made a report, and why the last try for a new one failed. With no report yet, the page says that one is being computed and how much of it is read, or that it waits its turn.

### The rule

The last finished reports are kept, also when hb ui is restarted. Opening the page has a new report made when the last try ended ten minutes ago or more. Two reports are read at a time, never two of one project. The open page then changes its numbers and their age together, without a reload. A report that makes no progress for 15 minutes is stopped, and the next one goes on from what was read.

### How to use it

Read the age before you compare figures with somebody. You can keep reading while a new report is being made: the old numbers stay as they are until the new ones are complete.

## The model cohort

### What it shows

The Cohort line above the tiles says which runs the numbers cover: it names one group of runs and how many of all runs of the period it holds, such as `312 of 645 runs`. The group is named by the work it ran and its models, such as Builds · claude-opus-5-5 high or Grooms · claude-opus-5-5 high: the work is the plural of the workflow's name in the Workflows view, or the workflow's own name, and each distinct model and effort follows once, joined by + when the steps differ. When two cohorts would share a name, each ends in the step that tells it apart, such as · fix claude-opus-5-5 max, or · no repair for a cohort without that step. Hover a name to read every step with its provider, model and effort. Runs whose model setup is not known are the group Model setup unknown, and runs without any model work are No model cohort. The other groups that had runs, and the shown group's key, sit behind a closed Other cohorts toggle. Which cohort did the work? draws one bar per group, with its run count, for the eight busiest and folds the rest; the counts add up to the number of all runs in the Cohort line.

### The rule

A cohort is the provider, model, model class and effort of every step of a run. Figures are reported per cohort and never pooled, so two models are never mixed by accident. The dashboard opens on the known setup with the most runs in the period, unless the address names another group with `?cohort=`. When no known setup ran it opens on Model setup unknown, and on the runs without model work only when nothing else ran. A group without a run count ran nothing in this period and is neither offered nor counted. Runs without a readable record are not counted at all. When nothing ran, the page says so in one line, and so it does when no run was ever recorded on this computer. When runs are recorded but their records cannot be read on this computer, one line says that instead and links Workflows, and the panel that compares models is left out.

A setup is unknown when a run names no release, when its release is no longer kept or its models cannot be read, when the profile it ran with is not recorded or the records conflict, or when a step ran another model or effort than its release sets. The figures of that group are real, but they can mix models.

### How to use it

Read the Cohort line first: when it says 312 of 645 runs, about half of the work is in other groups. Choose a cohort to read its figures; name it when you raise a figure with the coordinator. To compare models on purpose, use the Effort ladder, Class ladder or Provider tabs, which set different setups side by side and say so. Each opens on the step with the most runs in the period, and on its model or class that ran it most; open the fold under the banner to choose another, and read the period as the UTC days it covers.

## The headline tiles

### What it shows

Six tiles stand under the Cohort line and before the Period picker: Median lead time, First-pass build rate, Median review rounds, Cost per task of this cohort, Spend of this cohort and Suite time. In a project with landing records two more follow: Tasks per landing and Check time per landed task. Each shows its name, its figure and its six-week line. Median lead time, First-pass build rate, Cost per task, Spend and the two landing tiles add one line under the figure with the previous figure and better (green), worse (red) or same, such as `was 4 h 42 min · worse`. Hover a tile for its details: its question (Are tasks done sooner? Do more pass first time? Are they cheaper?), the current and previous value with the word lower, higher or same, its sample size and its six-week caption.

### The rule

Each tile reads one figure of the report for the shown cohort: lead time and cost per task from the report's headline, first-pass rate, review rounds and Spend from the cohort's whole-cohort row; Spend is the cohort's own total for the period, never summed across cohorts. Lower is better for every tile but the first-pass rate and Tasks per landing, where higher is better; same is neither. Suite time is the project's own full-suite time and belongs to no cohort. The two landing tiles cover all landings of the project, whatever the cohort: how many tasks one landing carried, and how long the landings' checks ran for each landed task, failed landings included. A value the report leaves empty reads missing and is never shown as zero, and its line names only the previous figure; a previous period with no figure reads `no earlier data` and gives no word.

### How to use it

Read the `was` lines first. A worse word is a reason to look at the step chart and the measure tables for the step behind it. When Tasks per landing falls or Check time per landed task rises, the brief's landing overhead line names the cause; `hb guide landing-together` says what helps. Judge a change by its sample size, in the tile's hover text: a figure from two runs says little.

## Builds that did not pass at first

### What it shows

One closed line under the tiles gives the number of builds of the shown group and period that did not pass at first, with up to three most frequent reasons and their number, such as checks failed (12), and the number of all others, so the numbers add up. Open it to see the builds by reason, each linking to its run.

### The rule

These are the builds the First-pass build rate leaves out. A build that passed after a repair round is one of them, and a build somebody cancelled is named cancelled, as on Workflows. The reasons come from the run records of this checkout and appear a moment after the number. A build without a recorded reason is listed without one, and nothing is guessed; when the report counts builds without a readable record here, the fold says how many cannot be listed. Without any run records the number stands alone.

### How to use it

Start with the most frequent reason and open two or three of its runs. The same cause in several runs is worth a task.

## The six-week trend and release ticks

### What it shows

A line as wide as each tile with a round point for its value in each of the last six weeks; hover a point for its week and value. The tile's hover text gives the line's finding: the change from the first to the last week with a value, as lower, higher or same with its percent of the first value and better or worse, and how many of the six weeks had a value. A short tick at the foot of the line, under its points, marks each week a release was activated in; the words Release activated beside the mark stand once above the tiles, and hovering a tick names the release and day.

### The rule

When you open the page it reads `hb metrics --json` three more times, one after the other, for two-week spans ending tomorrow, and each tile plots the same figure for the shown cohort in each week. A week whose read is pending or failed, or in which the cohort has no value, is a gap in the line, never a zero. With fewer than two weeks with a value the finding gives no direction. While a read is pending the page says so, with a clock counting from the request for it and, once a read of the project is known, how long a read usually takes (`usually about 2 min`). The page does not reload: the part fills in where it stands when its read is done, so a fold you opened stays open.

### How to use it

Look for a change in the line right after a release tick: it points at the release that caused it. A steady line with one bad week is noise; a turn that lasts is worth a task.

## The build-time chart

### What it shows

Median build time per day: the shown cohort's median [build](glossary.md#build) time for each day of the period as a solid line with a dot per day, and the previous period as a dashed line with rings. A dashed marker, named Release activated in the legend, stands on every day of the period that had a release, with the number of releases that day above it where there is room; hovering the marker names the day and its releases, and the fold `N releases on M days` under the chart lists every release by day. Beside it, Median wall time per workflow step draws the longest build steps, with the longest named above them.

### The rule

The days are UTC days: the chart draws every UTC day the period touches, so a seven-day period that starts mid-day draws eight, and the day count, the legend's dates and the axis all use the drawn days. A day with no build of this cohort has no point, and the legend says on how many days the cohort built. When the previous period had no builds of the cohort, it has no line and its legend says so. Every release day of the current period is marked, however many there are; releases of the previous period are not marked. A count is shown only where it has room: it never covers the top axis label or another count, so over 14 or 30 days, and more so on a phone, some days show their marker without a count. Every marker stays, and its hover text and the fold below give every day's count.

### How to use it

Compare the solid line with the dashed one to see whether builds got slower or faster than before, and check the release markers around a change. The step chart answers where the time goes: the longest step is the first place to save time.

## All projects side by side

### What it shows

A table with the first-pass build rate and the cost per task of the last 7 days for every local project, and below it the six-week trend of each. It is one line until you open it, and it is not there when the page was started with only one local project, even beside projects opened by their address. On a phone each project stands above its two numbers, each with its name beside it.

### The rule

Each project shows the group of runs its own Metrics dashboard opens on, always for the last 7 days, whatever period you chose above. Projects are never added up. The reports are read only when you open this part, two at a time, so a number can say `Loading…` for a while. `No builds` means that the project built nothing in these days, and `Cannot read` that its report failed.

### How to use it

Look for a project whose rate falls or whose cost rises, then click its number to open its own Metrics. Compare with care: projects can use other models and have tasks of another size.

## The measure tables

### What it shows

Open **Flow by completion cohort** under Measures to find tasks even when their builds ran earlier. Flow compares the two UTC periods by task size. It shows three separate medians in milliseconds from review to successful landing start, from start to verification and from verification to acceptance. The first wait can include other work or a failed attempt. Read the measured sample alongside eligible and missing counts. A missing or misordered record leaves the task out of all three medians. Unknown counts and missing times give no evidence of a zero wait.

Under Measures, one closed fold holds the measure tables for the shown cohort: each measure with its scope, current and previous value and its source, grouped by kind, five rows each with a link to the whole table. A scope that is a stage reads by its plain name, such as `stage Waiting to land`; point at it to see the name `hb metrics` prints. The periods and the cohorts found in only one period are named above them.

### The rule

The rows are the report's rows, as reported: value, sample size, coverage and the files the report read. Whole-cohort rows come first. A measure that involves no model work sits in a group labelled as not a cohort, and `?cohort=none`, `unknown` or `mixed` shows such a group. Tool-call and component measures are left to `hb metrics`.

### How to use it

Open the fold when a tile or chart raises a question and you need the measure behind it. Copy the table's link to share exactly that table for the same period.
