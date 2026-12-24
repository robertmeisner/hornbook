# Workflows

A run is one piece of work hb did for you: building a task, preparing it, or landing it. This view lists the runs of this checkout and says of each how it ended, why it stopped if it did, and where its time and cost went. Below them stands every workflow the project can run.

The view opens at `/p/<project>/workflows`, one run at `/p/<project>/workflows/run/<run id>`. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## The run list

### What it shows

Run progress, verdicts and resource use of this checkout. One row per run, the same row the Overview's Running now and a task's Workflow runs draw: Task, Workflow (shown without its leading `hornbook-`, as `task`; hover it for the full name, the run id and the attempt), State (the verdict), Step (the round and step of a run in progress, the step a stopped run stopped at, a dash for a run that passed), When, Elapsed, then Tokens and Cost. When is relative, such as `9 min ago`: the start of a run in progress, the end of a settled one; hover it for which and the exact time, such as `Ended 9 Dec 2026, 04:10 UTC`. Elapsed and every duration read as `45 s`, `9 min 35 s` or `1 h 05 min`. Tokens read short, such as `6.5M`, with the exact count on hover, and Cost reads in dollars and cents, `under $0.01` for a cost too small to show. The verdict is a state sign, an icon and the run's own word, the same on every page: done ✓ (passed, completed), running ◌ (its icon pulses), paused ⏸ (paused, or a step waiting for an answer), failed ✕ (failed, blocked), stopped ■ (interrupted, retired, stopped, cancelled), skipped ⊘ and not yet ○ (pending, queued, or any other name). A run someone cancelled reads Cancelled, never Blocked, Failed or Interrupted. Active runs come first, then the recorded runs, newest first, 25 to a page; the first 8 rows show and the rest fold behind Show N more in the same table; it opens without a reload, opens itself when it holds the run you selected and stays open while the list updates. The line above the table counts the runs in progress too: they are the first rows of page 1, as `Runs 1–25 of 30`. A filter form above the table narrows it by task, workflow and verdict, each sign under the filter of the same name; the task box takes an id in any case or its bare number, such as `1308`. A filter nothing matches shows one line, No runs match these filters, with a link to show all runs. On a phone each row reads as two lines with no header and no sideways scroll: the task first, then the other cells, smaller and muted, joined by " · ", leaving out a cell that holds only a dash; a running run's usual-time bar and its note, such as `over usual by 48 min 42 s`, may move under its time.

### The rule

A settled run's verdict, time, tokens and cost come from the project's run journal (`runs.jsonl` in the state folder) and the run record its row names; an active run's come from the Archon console, for the newest five active runs. A value that was never recorded is a dash; hover it for the reason. A cost of zero is shown as a dash too, since an unmetered step is recorded as zero. Without a console, Archon’s local run list and the selected run’s state can still supply live details.

### How to use it

Click a row outside its links and button to update the details while keeping your place. To jump to the run's panel, click Inspect at the end of the row or use Tab to reach it and press Enter or Space. Your browser's Back then returns to the run you inspected before. Inspect works again on the highlighted run. The highlighted row controls both panels. The task number opens the task and the workflow name opens the full run, even with scripting off.

Filter by task to see every run of it, also a build hb started again after a stop: every [build](glossary.md#build), [groom](glossary.md#groom) or [landing](glossary.md#landing) run of one task, and open a run for its steps. A [landing](glossary.md#landing) is a row of this list too: the open lane heads it as one `Landing` row with its tasks and current step, each closed lane is a recorded row with its outcome, and Inspect on a landing row opens [its landing page](#the-landing-page). A Blocked or Failed verdict is where to look first: the Step column says at which step, and the run's page says why in one sentence. A Cancelled run needs nothing by itself; its page links the newer run of the task when there is one. Controls such as resume or cancel stay in Archon.

## The run panel

### What it shows

The panel beside the run list on the Workflows page, for the selected active run or recorded attempt and headed by its task (a run's own page has none; its header card holds its facts): its workflow, current step, elapsed time (as `9 min 35 s`), verdict (as its state sign) and task, then Step timings, one bar per step that ran, its width proportional to the step's duration, each step with its state's icon and its bar in its state's colour. The skipped steps fold into one `N skipped` line, and the steps that never ran into one `N not reached` line.

### The rule

The newest active run on this filtered page starts selected. If none is active, choose a row first. The list and both panels refresh every 15 seconds while visible. Your choice stays even inside Show more. If the row disappears, the newest visible active run takes its place or the panels clear. The facts come from the same row as the run list. The bars come from the step graph's steps: each step's recorded duration, the longest step drawing the full width. A step with no recorded duration shows a dash.

### How to use it

Read the longest bar first: that step is where the run spent its time. Compare it with the same step in other runs of the workflow before asking the coordinator to change its model, effort or checks.

## The step graph

### What it shows

Below the list and panel, the graph follows your choice. On a phone the panel follows the rows and the steps appear as a list. Missing details are marked unavailable. In Flow each column is one dependency level. In Time each step starts when the steps it waited for end; the note under a timed chart gives the run's wall time. The chart shows the run in lanes. Each lane is one role, such as Prepare, Implementer or Reviewer; each step is one bar in its lane with its state's sign icon and colour (a step waiting for an answer takes the paused sign, never running's), its name, a shield for a [gate](glossary.md#gate), an AI step’s known model and effort in Flow, `pass N of M` for a loop, its state in words (`done`, `running now`, `waiting`, `failed`, `stopped` or `not yet`) and its duration. Follow the solid lines to see which branches the run took. A lighter dashed line marks a path with a pending or skipped step. Each round that ran is a shaded band labelled `Round N`, with its result as a state sign such as `✕ 1 blocker` or `✓ approved`. The bracket above the chart names the cycle and its limit. Look for `round N running` to find the active round or `settled in round N` to see where the cycle finished; `stopped in round N` means the run ended before the review settled. A chart that is wider than its box fades out at the side where it goes on. A run's bookkeeping steps, the quiet script steps that are no gate, and its skipped steps of any kind keep their place in the flow as small, muted boxes in their own lane: a box's sign shows its state, and hovering it gives the step's name, its state in words and, for a skipped step, why it was skipped. The Time view leaves them out. A step the workflow's definition marks as a gate is drawn as a gate, with its shield, from the run's first second, so the graph keeps one shape while the run goes on and after it ends. Lane names stay at the chart's left edge while a wide chart scrolls sideways, and the bars pass beneath them. Each kind of step looks the same here and on the workflow's own page: a script step is a shaded box, an AI step has an accent edge, a step that waits for a person has an amber edge, the waiting colour, and a gate carries its shield; a run’s page adds the step’s state sign and colour. The workflow page shows the standard plan.

### The rule

The graph combines the workflow, run record and live Archon reports, even without a console. Read Step for the model and effort beside each active AI step. Flow and Time keep those pairs above the scrolling chart. Completed labels sit on Flow bars and outside Time bars. Phone items and step cards keep the same labels. A resolved model may differ from the requested name. Planned means verified at launch, assigned names the effort setting, and reported marks a separate step report. Missing values read unknown, even when the standard workflow suggests a default. A step with no recorded or live state is pending. A round that was not needed draws no bar and is one line under the chart. The Flow switch places each bar in the column of its dependency level, each column as wide as its widest step needs; a run's Flow is one chart, however long the run, and scrolls sideways inside its box when it is wider. Time is a chart of its own, with Flow's lanes in the same order and colours (a lane Time draws no step in is left out), that sizes each bar by its duration on one scale, or by the width its name needs, starts it where the bars it waited for end and scrolls sideways when the bars need more room; a step that has not started is drawn as waiting after the steps it waits for; it is offered only when the run recorded its step durations, and otherwise one `Time unavailable` line says how many finished steps recorded none. A step that took over half the run is drawn shorter, with a `≈` break mark and its real duration as its label, but still at least twice as long as the longest other step and never longer than it ran; while it is the only step with a time it is not shortened and takes at most half the chart's box. In both Flow and Time, the cycle heading says `round N running` while a step in that round is running. When the cycle finishes, it says `settled in round N`, and `stopped in round N` when it was cut off. Skipped rounds do not change that number. Lines follow separate paths through the gaps between bars. Solid lines connect steps the run reached. A path through a pending or skipped step stays dashed even when Time hides that step. The step whose card is open is outlined in both Flow and Time. On a narrow screen the chart becomes an ordered list, one item per Flow column, holding every step a run's Flow chart draws, its gates included and its bookkeeping steps as small items; a run's `Time unavailable` line stays above it.

### How to use it

Hover a bar for its duration, cost and kind of step, and the reason when it was skipped, failed or waits. On a run's page a click on a bar opens that step's card in a panel pinned to the side of the window (to its bottom on a phone), without reloading or moving the page: its description, its state in words, runner, times, cost and tokens, and the steps it waited for and led to. `Close` puts it away; the address names the step, so it can be shared. A highlighted bar is the step that failed, stopped or waits for an answer; start there.

## A run's page

### What it shows

One run: its workflow as the title, its state as the title's sign, then one header card that shows each fact once. The card opens with one line saying what the run was for, its task as a link (such as `Build of DH-1308 · round 2`; a run in progress adds its steps done, such as `5 of 8 steps done`), then its start date, time taken and cost in plain words, and for a run that stopped, `Why it stopped` in one plain sentence, with the `Full message` folded below it, and `What next`. A cancelled run says who cancelled it, or that this was not recorded, and links the newer run of its task. A settled build says what the reviewer decided, with the findings folded, and how many files changed, with the first five names. A paused run says since when it is paused and what it waits for. For a settled run, Where the time went follows in the card: the model time, the time its parallel steps saved, and each lane's share of the step time. For a stopped run it also shows how long no step was recorded, and which step was at work when the run stopped. A run in progress leaves it out, since its step times are partial, and shows `Now and next` as the card's lower part: the step it is on with its elapsed time against that step's usual time and its round (such as `review-r2 · 6m 00s of usual 10m 00s · round 2 of 3`), or `no step has started yet`, `between steps` or `every step has run`, the step’s health and the next two steps. The header compares the whole run with its usual time separately. `Last movement` shows how long ago a step started or ended or Archon wrote to this run’s log, whichever happened most recently. If the log is unavailable, the page uses step times alone. Between steps, the line reads `Last step ended` when that is the latest event. With no time available it reads `Unknown`. The workflow's description, with its usual time and cost, is folded under `About this workflow`, and the run id, stable link and Archon's lifecycle status under a toggle; the step graph follows. Each tool call in the step detail is one line that opens to its full text.

### The rule

The state is Hornbook's recorded verdict; else `Finishing` when Archon still lists the run but every step it read has ended; else Archon's status. A finishing run counts as in progress. A run stopped when its verdict is neither passed, completed, no work nor continued, and it is not in progress. A run is cancelled when the records name who cancelled it, or when it ended as cancelled before anything failed; a run hb stopped itself, or whose merge hb refused, is not. `Why it stopped` comes from the run's own records and says what fits the stop: the review's round and its first blocking finding; the failed check and its first failing test; the limit hb stopped the run at; the question that waits for an answer; that the AI provider, hb itself or someone outside stopped it; else the step that failed and its message. When hb refused the merge of a landing run, hb's own reason stands there, and the run reads as Blocked although its steps passed. The Overview says the same sentence. The reviewer's decision and findings come from the run's newest review. The changed files are read from the project's Git for the commits the run recorded; when Git lacks them or does not answer within two seconds, one line says they cannot be shown. `What next` is the first suggested `hb` command in those records. The round is the one of the last review or repair that ran, so a run stopped before its first review names none. The steps done are the completed steps of all its steps; a settled run does not show them. In `Now and next` the step's usual time is the median of every duration the workflow's newest 9 passed runs recorded for that step, each round one value, from at least 3 values. The health word is `paused` for a paused run, `slow` past the usual time, else `on track`, and none without a usual time or a step start; hb reads no sign of work inside a step, so no word says a step has gone quiet. The commands are `hb run --wait` and `hb run --cancel` for every run in progress, and `hb run --answer` only for a build paused at its decision wait. The model time adds up the AI steps' durations, and the time saved is how far the step durations added up exceed the run's time; a lane that took no time is left out of Where the time went. In a stopped run the time without a recorded step counts in the shares too, and steps that ran side by side count once there.

### How to use it

For a stopped run, read `Why it stopped` first, open `Full message` when you need every detail, then run the command under `What next`. Read `What to do` in `Now and next`. A run can be over its usual time and still need nothing from you. Only a decision needs the coordinator’s answer. At a provider limit, wait. Archon retries automatically from the time shown in UTC. If the time is missing or invalid, the card says it is unknown. If the steps cannot be read and no wait is known, the coordinator checks the run log. Hornbook cannot see work inside a step. Open `Commands` to read each command’s purpose before copying it. Use your hb name to wait until the run pauses or finishes and record a result only when it finishes. A pause ends the wait without recording a result. Once the run resumes, wait or check again. Cancellation needs no name. Only a build waiting for a decision offers to resume with recorded answers under the coordinator’s hb name. Run the copied command in a terminal. Then the graph, and for a settled run Where the time went, show where the time went. The run id and the stable link sit in a toggle for sharing. The Workflows breadcrumb leads back to the list.

## A run's steps

### What it shows

Under the graph, Steps lists each model step with its provider, model, effort and instruction, its tool calls, failed calls and tool time, then the run's totals. Each step unfolds to its tools, its calls and the hooks, skills and plugins it used, with the artifacts it wrote. Log holds the run's entries in time order, with a search, also while the run is at work; before the engine has made the run's folder, one line says so. Artifacts lists the run's files with their size, time and step: reviews first, then checks, then transcripts and summaries, then the rest, the engine's own files last.

### The rule

Featured results opens selected images and plays audio or video from the main checkout's preserved files. These results remain available after temporary artifacts are cleaned up.

Steps, Log and Artifacts use the run's own recorded sources including the artifacts folder the run journal names, the run's Archon log and the Claude sessions its run record names. Provider, model and effort are what the run record says the step was started with; the exact model in brackets is the one Archon recorded for the requested name, shown when the two differ. Instruction says which text of its rules the step got: `short` is the shorter version a project can turn on for its strongest models, `full` is the normal one, and a dash means the run record does not say. `differs` marks two recorded values that disagree. A source that cannot be read is named, never counted as zero.

### How to use it

Use it to find out why a step was slow or failed: open the step, look at its failed calls and its longest tools, and search the log for the message. Click a step's name in the log to read only that step's lines, `All steps` to see the others again and `Go to the end` for the newest entry. A model that differs from the bound one is worth a note to the coordinator.

## The landing page

### What it shows

One landing at `/p/<project>/workflows/landing/<lane id>`: the branch it lands on (`Lands on main`), its steps in order, Merge, Full check and Land, then Release where the pump releases after each landing, and its tasks. The lane id stands in the breadcrumb. For an open lane the current step is marked and shows its state; below the steps, the clocks show elapsed time and `What to do` names the next action. For a closed lane the step it ended on shows its outcome (Landed, Landed in part or Dropped) and, where the pump releases, the Release step the release activated after it; below the steps, `Closed` gives when it closed. When the checks failed, `Failed test` below the steps names the test file and the task it points to, says when that link is uncertain or that no single change can be named, and stays on the page once the lane is closed that way. Each task links to its page and says how it joined: merged cleanly, its patch differs from the reviewed one with whether its recheck is recorded and how many findings it left open, already on the integration branch, or left out with the files that conflicted. A task left out of a landing goes into a list of its own below the others and does not land with them; once its conflict is resolved, it lands in a later landing.

During **Full check**, follow Preparing checks, Waiting for a shared slot and Checks running. Setup, Queue and Execution show only known durations. Queue stops counting when the slot opens. A retry replaces the earlier timeline. Execution, while checks run, is the time the checks have taken so far. The page does not show the usual time of a check: the nearest guide is the shared time beside Integrate under [Available workflows](#available-workflows), which covers a whole landing. If the phase is unknown, Attempt age tells you how long ago the attempt started. After a result, In this step counts from the stage change.

A pass gives no approval. The page checks local pump status against the live lock. A pump started with `--land` may land work during its own cycle. A later cycle can leave an existing lane untouched. If the pump stopped, started without landing enabled or cannot be verified, the coordinator checks approval and uses `hb lane land --as <coordinator>`. The page takes no action.

### The rule

The steps follow the lane's recorded stage: a lane no task joined yet is at Merge; waiting for checks, and checks running, passed, failed or stopped, are Full check; pushed, partly recorded and recorded are Land. Release shows only where the pump releases after landing (`pump.release` in `hornbook.json`): it is pending until a release is activated after the landing, then names that release. In the Workflows filters Landed counts as passed, Landed in part as blocked and Dropped as failed. The landing page and its rows use local evidence; only a task whose patch differs reads its history and code findings for the recheck status.

### How to use it

Open it from a landing row's Inspect, from the Overview's Landing row or from a Running now card on the Tasks board. Read the current step and `What to do` first: the coordinator acts on it, so a step that waits long is worth asking about. A task whose patch differs needs its recheck before the lane lands.

## Available workflows

### What it shows

Every workflow installed in the project, shipped with hb or the project's own: its name, with `This project` beside a project's own workflow, the first sentence of its description, its number of steps and its usual time and cost. On a phone each workflow reads as a card with its step count and usual time and cost labelled. A name opens the workflow's own page, which shows its whole description and how it works as one column of step cards across the page's width, each kind of step drawn with the same look as on a run's page: a shaded box for a script step, an accent edge with the model and effort for an AI step, an amber edge, the waiting colour, for a step that waits for a person, and a shield for a gate.

### The rule

In Available workflows, Integrate shows its usual single-task time and cost alongside a shared time. The shared figure is the median from lane start to recording across the newest nine landed lanes with at least two recorded tasks. Each lane counts once, excluding tasks given up or outside the landed part. Fewer than three usable durations show “not measured yet”. The run clock still uses the single-task time.

The rows come from the definitions under `.archon/workflows/`: the active Hornbook pack's are Shipped and any other folder's are Project. The description is the file's top `# hb:about` line, else `no description`; the usual time and cost come from the run journal. A file that cannot be read keeps its row and names the problem.

### How to use it

Open a workflow to see its plan before you start it: which steps run in which order, who does each (an AI model with its effort, or an automatic check), which run only in some cases and which repeat. Workflows are started with `hb run` and changed in their files; the page only reads.

## Reading any workflow's graph and describing your steps

The step graph reads every workflow the same way, shipped or written by a project, so a workflow you write is drawn as clearly as the shipped ones when its steps say what they do.

### Reading the graph

Read a graph left to right and lane by lane. A lane is one role; the steps in it are that role's work. In Flow, each column holds the steps that can run once the columns before it are done, so steps in one column ran side by side; in Time, a bar's position and length follow its start and duration on one scale, so gaps and long bars show where the run waited. A step’s `depends_on` list names its direct dependencies. Each line traces a dependency path. When Flow or Time hides steps along that path, the line connects the nearest visible steps on either side. In Flow and Time, follow the separate lines through the gaps between bars. Colours help you trace each branch where paths split or rejoin. A solid line connects steps the run reached. A lighter dashed line means a step on that path is pending or skipped, even if the chart hides it.

Each shaded band marks one round. Its chip shows the review result. The bracket names the cycle and its limit. For example, if a step is running in the second round, the heading says `round 2 running`. If the cycle ends there and skips round 3, it says `settled in round 2`. A shield marks a gate, a step that stops the run when it fails. A workflow's own page shows its plan instead, read from top to bottom: one card per step in the order the steps run, an arrow to the next, and steps that can run at once side by side. Each card gives the step's name, its lane, who does it (an AI step with its model and effort, or an automatic check, drawn dashed) and its `# hb:about` text, and says `only in some cases` for a step that runs only under a condition, which shows on hover. A step that repeats in rounds is one card, and the repeating steps are framed under their cycle with its limit, such as `review-cycle · repeats up to 3 times`; a cycle inside another is a frame inside its frame. A plan has no Time view, since nothing ran.

### Describing your steps

A workflow author describes the workflow and each step with comment lines that Archon ignores. Put `# hb:about <text>` at the top of the file to say what the workflow is for and when it is started. Under each step's `- id:` line, put `# hb:about <text>` to say what the step does and why, and `# hb:lane <name>` to name the role whose lane it is drawn in; a step without a lane is drawn in Steps. A step's markers go directly under its `- id:` line, with only comment lines between, indented like the step's keys; a step with `hb_rounds` requires that indent, and other steps' markers are read at any indent. Lanes appear in the order their first step appears in the file. The step's card and the workflow's page show its about text; a step without one shows its id and `no description`. Open each text with one plain sentence that says what the workflow or step does and why, for a person who has not read the file, naming no file, command, flag, step id or task id; the technical detail follows it. `hb build` warns about each part without a `# hb:about` line, and sums up the workflows of a pinned git base, which the project cannot edit, in one line per base that names the base, its pinned version and those workflows; it refuses an empty marker or two under one step.

### Checking your description

Open the workflow from Available workflows after `hb build`: every step should have a sentence, every card its lane, and the cards should run in the order you meant. A step in the wrong lane or a missing line is fixed in the workflow file, never on the page.

## Runs on all systems

### What it shows

The runs of every project and system whose reports are connected to this page (`HB_UI_SOURCES`), at `/combined-runs`: Workflows under All projects opens it. **Running now** comes first, then **Earlier runs**, newest first, 25 on a page. Each row gives the task, project, workflow, state, time and system; a column that would repeat one value is left out.

### The rule

A run is under Running now only while a report no more than three minutes old says it is running, pending, queued or paused; the top bar counts the same runs. In an older or missing report the same run reads `Last seen running` and stands under Earlier runs. `No result` means a run started but no result was recorded; `Not started` means its start failed. A run opens when its project on this page holds it; otherwise only its task opens, when the project is shown here under the same name.

### How to use it

Look at Running now to see what is busy. To find one task, open **Find a task or filter the runs** and type its number, or choose a state, project, system or machine. When a line names an old or missing report, check on that system that the job that writes it still runs. A line about damaged entries needs action only when the project's own Workflows view has a note about them.
