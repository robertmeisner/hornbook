# Tasks

A project opened by its address has the same layouts, cards and history as a local one, and shows the runs that its backlog recorded. In a checkout, `hb task history <id> --json` lists the receipt paths.

The local Tasks view shows every task of the project and says for each open one what comes next and who does it. Pick a task to read its whole page: what it is for, what the reviews said and when it landed. You look here and decide in the chat; nothing on these pages changes a task.

The view opens on its Links layout at `/p/<project>/tasks`; the board is one click away in its switch, at `/p/<project>/tasks?layout=board`, and each task has the stable address `/p/<project>/task/<id>`. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## Stage columns

### What it shows

Follow the live line on the board, in List or in the task pane to see the model and effort change from building to review. Each parallel AI step has its own label. The link opens the run.

Every task of the project sits in a column for its stage, newest Done first; decisions happen in chat. The Running now heading, chip and List group count distinct tasks. For example, three runs work on A, B and C. One landing includes B, C, D and E. The top bar shows `3 runs · 1 landing`. Running now on Tasks shows `5 tasks` because B and C each count once. On a wide window, scroll sideways for more stages. Every task as a compact card in the column of its stage: first Needs you, Running now and With agents, then Idea, Refinement, Ready, Build, Review, Waiting to land, To accept and Done. Point at a column's name to see the name that commands use for the [stage](glossary.md#stage). A card shows the task's id, its title, how long the task has been in its present stage, and one muted line saying what comes next and who does it, such as `waits on claude:coord to land it`. A paused task's card says since when and as much of the reason as fits. A pause or a handover does not set the time back. A parent shows no time, as its stage follows its children. A Needs you or With agents card leads with the task's title, then whom it waits on and for what on one muted line, without repeating the title. A delivered task whose check comes after the landing names the check instead, such as `waits for its check after landing (#2): walk the export page on staging`. With nothing waiting on you, one muted line, Nothing needs you, stands in for the Needs you column. A task with a run in progress shows one live line on its card, linked to the run: a pulsing dot, building, grooming or the workflow's name, the step and a counting clock; Needs you cards flash a brief highlight. Each column shows 8 cards and folds the rest; Done shows its newest 8 and links to all of them. A chip per stage, with its count, brings its column into view, and on a wide window the column headers stay in view. On a narrow screen one column shows at a time, opening on Needs you, else Running now, else With agents, else Waiting to land. Until the page's first report answers, one loading line stands in for Needs you and With agents and the page reloads itself.

A reviewed task under Waiting to land, which waits for a [landing](glossary.md#landing), says on its card whether it can land. `ready to land` means no landing has left it out. `in conflict` means a landing left it out over a conflict, in the open lane or in a lane closed in the last 24 hours; the card says how long ago (hover for the exact UTC time) and names the files, the first two shown and the rest behind a fold. `not merged` means hb refused its last merge because a check failed or could not start; the card names the check and how long ago that was, and the words lead to the run. A task that is already a step of the open lane, and a parent task, carry none of these marks.

### The rule

The backlog ledger decides a task's stage: a task enters a stage only when that stage's [gate](glossary.md#gate) passes. It reaches Refinement when it is shaped into a card, [Ready](glossary.md#ready) when its [grill](glossary.md#grill) has no open blocker and the product owner has approved its current version, Build when a builder claims it, Review when its branch holds commits after the baseline, Waiting to land when the [review](glossary.md#review) finds no blocker, To accept when it has [landed](glossary.md#landing) and the landed result is checked, and Done when the owner accepts it. Needs you holds the items that wait on a person (a material question, a PO approval or an acceptance), and With agents the same kinds of item waiting on an agent, the choice between the short and the full route of a small task, a split into child tasks that waits to be made, and the open requests of the pump, each with its command. A task at To accept whose check has to wait for a time after the landing is in neither: its card in the column To accept says until when, such as `waits until 2 Jan 2027, 03:15 UTC for its check after landing (#2)`, and once that time has passed it joins one of them and names the check to make, such as `waits for its check after landing (#2): after seven days compare the numbers of the two weeks`. A pump request that a card already shows as a decision is not repeated, and one from a pump that has stopped says when it was last seen.

### How to use it

Read the board left to right to see where work piles up, and start with Needs you; the stage chips take you to a column in one click. Click a card's title or id to open its page in a compact panel floating over the board's right edge; on a wide window the board keeps its full width and scrolls each column clear of the panel, and Close or Esc puts the panel away, on Links as on the board. With the keyboard, the focus goes to the heading of the task you open and back to its card when you close it. The Board, List and Links switch above shows the same tasks as a list or as a map of their links; with no task chosen, the list opens the first task waiting on you, else on an agent. To jump to a task, type its id or a few words of its title in Find beside the switch and press Enter: an id opens the task, and words list the tasks that hold them all. Use Previous and Next to see 20 matches at a time. On Board and List, select an id to open the task below the results. Close or browser Back returns to the same results. The address keeps the search and page when you switch layouts, for example `?layout=list&find=release&page=2`. `hb task list` prints the same tasks from a project checkout.

## A task's page

### What it shows

One task in full: its id and its whole title, never cut, its stage and condition, the run going on now when the task has one (the same live line as its board card: what is happening, the step and a clock from the run's start, linked to the run's page), one line on what comes next and who does it (a decision keeps its question; a paused task says since when and gives the whole reason; a finished one says what the review decided, when it landed and when it was accepted, with a link to its History), a row of facts (priority, owner, parent, children, the tasks it depends on and the open tasks it blocks, and who [claimed](glossary.md#claim) it when the line does not say so), the Copy link and Links actions and Close on Board or on List with a search, and the sections below. A parent lists each of its children as a link with its stage, and one line under the facts says that its stage follows its children: it shows the earliest stage among them. The pictures and files its runs made come after the criteria and the notes. Workflow runs, at the end of the page, lists every run that worked on the task, from the run journal and from the History's receipts, each run once and newest first, as a table of the same row the Workflows list draws: Task, Workflow (without its leading `hornbook-`; hover it for the full name and the run id), State, Step, When (as `9 min ago`; hover it for the exact time, such as `Ended 9 Dec 2026, 04:10 UTC`) and Elapsed (as `9 min 35 s`); on a phone each run reads as two lines, the task first and the other cells muted under it. A section with nothing in it is named on one muted line instead.

### The rule

Everything on the page is the task as the ledger holds it at the page's revision. A task newer than that revision says so and reloads itself while the page reads the newer one. The page shows the task as soon as the task itself is read: when its history or code findings take longer than a second, each part still loading (History, or the code-review advice once the history has answered) shows a waiting place: a sliding bar, a clock of how long the read has run and a countdown to the page's next look. The page reloads itself every 5 seconds until they answer, and then shows no waiting place and no reload. The page only reads; the task changes only through `hb task` commands.

### How to use it

Copy link copies the task's full stable address to the clipboard and then reads Copied (Copy failed if the browser refuses), without leaving the page; in a browser with no clipboard, or in the Links layout, it opens that address. On Board and List, Close or browser Back brings the same range of matches back into view. Without a search, Close on Board takes the pane away and keeps the board where it was; on Links it goes back to the diagram without the task, and Esc does the same outside a text field. On a wide window the pane fits the window, so its last lines can be reached by scrolling inside it. Links opens the diagram with the task among the tasks it depends on and those that depend on it. The copied address opens the task as wide to read as beside the List, with its card in the diagram next to it. `hb task show <id>` prints the same task in full from a project checkout.

## Description

### What it shows

What the task achieves and why, for a person with no context. The first paragraph shows and the rest folds behind Show full description.

### The rule

The Description is part of the approved card. Once a task is Ready, changing it makes a new version of the card and drops its grill and approval, so the task goes back through the [groom](glossary.md#groom) gates; added context goes to the Implementation notes instead.

### How to use it

Read it first to know what the task is for. If it is unclear or wrong, say so to the coordinator, who changes the card and has it approved again.

## Open questions

### What it shows

The questions the task still asks, as a checklist: open ones in full, answered ones folded to their first line with an answered mark.

### The rule

A question marked material waits on a decision by the task's owner, and while it is open the task cannot become Ready; it also puts the task under Needs you. Other questions are notes for the builder and stop nothing.

### How to use it

Answer a material question in the chat with the coordinator, who records your answer on the task in your words. An answered question stays on the page, folded, as the record of what was decided.

## Acceptance criteria

### What it shows

The numbered criteria the delivered change must meet, each with its checked or open mark. A met criterion keeps its tick and reads as plainly as an open one. The first five show; the rest fold behind Show N more criteria (Show 1 more criterion for one). A criterion longer than 200 characters shows its first sentence, or else its first 120 characters, never stopping inside a code span, and folds the full text behind Show all, so five folded criteria fit one phone screen; an opened one reads Show less.

### The rule

The criteria are part of the approved card, so changing them makes a new version and drops the approval. The review checks the change against them, and [acceptance](glossary.md#acceptance) checks the delivered result against them.

### How to use it

Read them to know what done means for this task. When you accept or reject a result, say which criterion it meets or misses.

## Open findings

### What it shows

The findings that still hold the task back, each with its severity, the receipt it came from and its text. The first three show; the rest fold behind Show N more findings. A finding longer than 200 characters shows its first sentence, or else its first 200 characters, and folds the full text behind Show all; an opened one reads Show less.

### The rule

A finding is open until it is settled: repaired and confirmed by a [recheck](glossary.md#recheck), or decided by the coordinator. Only blocker findings stop a gate; a task finding from a grill keeps the task from Ready, and a code finding from a review keeps it in Review.

### How to use it

An open finding says why a task is not moving. The coordinator repairs or decides it; `hb task findings <id>` lists the findings from a project checkout.

## Review advice

### What it shows

The should and nit findings of the task's grills and its code reviews, which are advice and stop nothing. Code-review advice shows under its own heading. Each list shows its first three items; the rest fold behind Show N more advice items. Each item starts with its own words, followed by a short muted source: the kind of review, the item's id and the day, such as grill S1 · 28 Nov; hovering the source shows the full receipt path. An item longer than 200 characters shows its first sentence, or else its first 200 characters, and folds the full text behind Show all; an opened one reads Show less. A grill's should finding leaves this list once a later groom round's reviewer, shown it for recheck, names it resolved; it never keeps a round open and never enters the round-0 `synthesis.json`.

### The rule

Only a blocker finding stops a build; smaller findings stay recorded on their receipt as advice and never block the approval as Ready, the review or the acceptance.

### How to use it

Read it for improvements worth a follow-up. The coordinator may file a follow-up task for advice that is worth the work.

## History

### What it shows

The task's records over time as a timeline grouped by the stage each record moved it to, with the time since each. A review says whether it approved the work or asked for changes, and a workflow run's records are one line that links the run, as `Build passed`, `Build blocked` and `Build cancelled` do. Whether a build was cancelled comes from the run journal of this computer; a build run on another computer is named as its record says. Every record is told in words. Decisions, returns, pauses and the landing are marked, and a rejection, a return or a pause says why. Equal records that follow each other are one entry with their number. All receipts opens the full list.

### The rule

Every write to the task leaves a receipt on the ledger: the groom's drafts and grills, the PO's approval as Ready, the claim, each run, the review, the verify after [landing](glossary.md#landing) and the owner's decision, with a pause, a resume or a scope change where they happen. A record that does not move the task, such as a recheck or a later arrival on another branch, stays in the stage before it. When a record holds no verdict or reason, the page says so or leaves it out and never guesses one.

### How to use it

Read it to see how the task got where it is and who decided what. `hb task history <id>` prints the same receipts from a project checkout.
