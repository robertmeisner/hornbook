# Fun mode

Fun mode fills the window with what every agent is doing now. It opens at `/fun` from the foot of the menu and shows all projects together; the names at the top show one alone, and Back to the panel leads back. The page only reads: it starts, stops and changes nothing. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## The sentence and what to look at first

### What it shows

One sentence says how many agents are at work, whether something is landing, and how much has failed or waits for a person. The line under it moves faster the more goes on. Below it stands what needs a look: failed test files, failed runs, agents that stand still, and what waits for a person. With nothing to look at, this part is left out.

### The rule

A run counts as failed for ten minutes after it ended without passing, unless its task was taken up again. What waits for a person is the same list as Needs you on the [Overview](overview.md). What cannot be read is named here, and nothing is guessed in its place.

### How to use it

Start with the first item. A click opens the run, the landing or the task it is about.

## Agents at work

### What it shows

One card for each run at work, with a small face. The ring around the face fills as the run goes through its steps. The card gives the task and its title, the present step, the time since the run began, and the model and effort. A run that has written nothing for ten minutes says so.

### The rule

The runs come from Archon's run list, and from hb's run journal for a run that has just started, stopped or ended. The step comes from the run's own log about two seconds after it is written. A model that no record names is left out.

### How to use it

Point at a card to read which step comes next, and click it to open the run's page.

## The way of a task

### What it shows

The stations of a task's life in order: Idea, Refinement, Ready, Build, Waiting to land, Landing and To accept. Each has its number of tasks and the tasks themselves; a pulsing dot marks a task an agent is working on.

### The rule

The numbers follow the backlog, which the panel reads again about once a minute while a page is open. A task of the open landing stands at Landing. A step that is recorded in between shows as an event at once, and the task moves with the next reading.

### How to use it

Many tasks at one station show where work piles up. Point at a task to read its title and what comes next.

## Finished, day by day

### What it shows

A strip of all days since the first finished task, each with the number of tasks finished on it, and a search. A chosen day lists its tasks with title and time. Tasks without a recorded time stand under one line of their own with their number.

### The rule

The time of a task is that of its last recorded acceptance decision, in the time zone of your computer. Without one, no day is guessed. The search covers the numbers and titles of finished and open tasks, not their text; a task that was closed without being finished is not here.

### How to use it

Click or touch a day, or walk through the days with the arrow keys; Home and End go to the first day and to today, and Escape closes the day. To find one task, type its number, with or without the letters, or a word of its title. Each task opens its page.

## Landing

### What it shows

The tasks of the open [landing](glossary.md#landing), the step the landing is at, the test files done, the time so far and about how long it still takes.

### The rule

The number of test files in all and the time left come from the same check of the last landing. Without one, or when a landing runs no test files, they are left out. A check that is not done after that time says so, and no new time is guessed.

### How to use it

Click it to open the landing's page with every step and check.

## In the last ten minutes

### What it shows

What has just ended or moved: a run, a landing, a new version or a step of a task. While the page is open, the same events also appear for a few seconds at the place where they happen.

### The rule

Each event is told from its own record, never because something is no longer there. Where the record does not say how a decision went, the page only says that one was made.

### How to use it

Click an event to open what it is about. With reduced motion switched on in your system, the page changes without moving.
