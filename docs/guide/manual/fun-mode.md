# Live

Live shows your work as it happens: what every agent is doing now, what needs you and how tasks move on. One project opens at `/p/<project>/live`, several open All projects at `/live`. A project opened by its address stands there too: its tasks, what is being built and the builds its backlog recorded; `hb ui` cannot watch the computer that works on it. The page only reads: it starts, stops and changes nothing. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## The sentence and what to look at first

### What it shows

One sentence says how many agents are at work, whether something is landing, and how much has failed or waits for a person. When no workflow runs, it says so and how many tasks are ready to be built. With several projects shown, the sentence counts them together and names none; it says how many of them are not fully known. Below it stands what needs a look: failed test files, failed runs, agents that stand still, how many failed runs of the last 24 hours are still open, and what waits for a person. Waiting work says what to do, such as Accept result, and shows a picture, speaker or camera when it left such results. With nothing to look at, this part is left out.

### The rule

The number of tasks ready to be built is the number at the station Ready. Agents that somebody on this computer talks to outside a workflow do not show on this page. A run counts as failed for ten minutes after it ended without passing, unless its task was taken up again. It stays among the open ones for 24 hours, until its task passes later, runs again, is taken again on another computer, is done or is closed; a run somebody cancelled is never one of them. What cannot be read is named here, and nothing is guessed in its place. While a backlog takes long to read, for example right after `hb ui` starts or while the computer is busy, this says that it is still being read; only a reading that failed is called one that cannot be read, until the next one succeeds.

A project that is worked on from another computer is in remote mode, and the sentence says so in place of telling that no workflow runs. A line below says how old the reading of its shared backlog is. Agents at work shows the tasks that another computer builds, or says that no such build is on record, or that builds are not known until the backlog is read. The part Landing stays in its place and says `Switched off in remote mode.`, since `hb ui` cannot watch another computer; the load of this one is left out. The mode begins by itself when the backlog has a record from elsewhere more than a day newer than the last work here, and ends with the next run, landing or change of a task on this computer. With all projects shown, such a project is marked `remote mode` in its row, and the sentence speaks of the mode only when all of them are in it. A project opened by its address is always in this mode. Its part Landing says `Known only on the computer that runs it.`, and Live also counts the finished builds that its backlog recorded.

What waits for a person comes from the project's backlog. A finished or closed task never waits. An open task stands here once for each of these, when a person, or nobody yet, holds the role it waits on:

- **Answer groom question:** a question that must be answered before the task can go on. It waits for the task's owner.
- **Approve as Ready:** a task in refinement that misses only the product owner's approval to pass the [gate](glossary.md#gate) into [Ready](glossary.md#ready).
- **Accept result:** a task at [To accept](glossary.md#acceptance), which waits for its owner, or its check after the landing.

A task that waits for its check after the landing says so: `DH-2 waits for its check after landing (#2): walk the export page on staging`. While such a check waits for its time, the task is not on the list; its card on Tasks says until when. What waits for an agent is not here but on the [Tasks board](tasks.md), under With agents. The sign for pictures, sound or video looks at the last 16 runs of the task; it does not promise that the file is still there.

### How to use it

Start with the first item. A click opens the run, the landing or the task it is about. Read there what is asked, then give your answer in the chat with the coordinator, who records it; the page itself changes nothing. `hb report` prints the same list in a terminal. The number of open failures opens the list of exactly these runs, each with its reason, in [Workflows](workflows.md#what-failed-or-was-cancelled).

## Agents at work

### What it shows

One card for each run at work, with a small face. The ring around the face fills as the run goes through its steps. The card gives the task and its title, the present step, the time since the run began, and the model and effort. A run that has written nothing for ten minutes says so, and one that takes longer than usual says by how much, such as `over usual by 29 min`. The title of a claimed task is there from the first look, also while the list of tasks is still being read. In a project whose hb is older, the title comes with that list. With one project shown, a line below tells what runs on its other systems and how old that report is.

A task that another computer builds has a card too, marked `being built on another computer`, with the task, who took it and how long ago. It names no step, model or sign of life, since only the other computer knows them. Below the cards, one line such as `1 task taken on another computer, nothing heard lately` holds the tasks whose holder has written nothing for more than six hours; opened, it names each task, who took it and how long nothing was heard.

### The rule

The runs come from Archon's run list, and from hb's run journal for a run that has just started, stopped or ended. The step comes from the run's own log about two seconds after it is written. A model that no record names is left out. A run counts as standing still for a pause only when the run list says so or the pause is newer than the list. The usual time is that of its workflow, the one [Workflows](workflows.md) shows; a workflow without one, and a run that is paused, says nothing about it.

A build on another computer comes from the shared backlog: the task is taken and in work, not paused, and neither taken nor started in this copy of the project. Another copy on this computer counts as another computer until the same page shows it too. In an installed project the card comes once the task is taken for five minutes, and in a project opened by its address at once. It goes when the backlog holds the end of the build or the task is given back, and a second run after a recorded end shows only when the task is taken again. A failed one then stands at the top for a project opened by its address; for an installed project the page does not tell it.

When the holder of such a task has written no record on it for more than six hours, its card goes into the line below the cards and no number counts it as an agent at work. That says only that nothing was heard, not that the work has ended. The next record of the holder brings the card back. The six hours count up to the last reading of the backlog, so a remote that does not answer sends no card away. When the backlog of a project cannot be read, this part says that builds on another computer are not known, and with several projects it names those projects.

### How to use it

Point at a card to read which step comes next, and click it to open the run's page. The card of a build on another computer opens the task, and so does each task in the line below the cards. When nothing was heard for long, ask who took the task whether the work goes on.

## From idea to done

### What it shows

The stations of a task's life in order: Idea, Refinement, Ready, Build and review, Waiting to land, Landing, To accept and Done. Each has its number of tasks and the tasks themselves; a pulsing dot marks a task an agent is working on. The station fills the more tasks stand there. `+4` says that four more stand there than an hour ago. Done counts what was accepted in the last day.

The arrows between the stations are the ways tasks go. The bold number on each is how many tasks went it in the last hour, the other one how many in the last day. The arrow is wider the more went in the last day; its dots run closer together and faster the more went in the last hour, and there are none when nothing went. Arrows that point back show work that was sent back: a build that did not pass, a task that was given back, or a landing that was given up. An arc passes the stations a task did not need. When every project shown is in remote mode, the arrows into and out of Landing show a dash, as its landings are not known here. When a backlog cannot be read, a dash stands on every way without a recorded move and at Done.

With one project shown, a station where work piles up says `piles up here`, and the reason stands under the stations. There also stand the tasks started and landed on a day of the last three, how long the work from “Ready” to “Waiting to land” takes at that pace, and landing as the bottleneck when it is one.

### The rule

The numbers follow the backlog, which the panel reads again about once a minute while a page is open. A task of the open landing stands at Landing. A step that is recorded in between shows as an event at once, and the task moves with the next reading.

A move is counted when a record says where the task went. Where the name of a step does not say it, the later steps and the present stage of the task decide. Where these do not say it either, no move is counted. A task goes from Ready to Build and review at the time somebody takes it, on whichever computer; a run that starts within five minutes gives the time of its start instead, and a later one is no second move. A task that is given back, or that a change of its scope sends back, goes from Build and review to Refinement, since it needs a new approval first. Finished work that its owner turns down has no such move.

Work piles up at a stage that holds at least three waiting tasks, not paused and not parents, which would take more than a day at the pace tasks left it in the last three days. Only one stage is marked.

### How to use it

Many tasks at one station show where work piles up. Point at a task to read its title, who holds it and what comes next; a delivered task that waits for a check after the landing says that, or until when it waits, and no holder. Click the number of a station to open the board at that stage, or, with all projects shown, to go to [Projects](#projects), which has the tasks of each. Point at an arrow to read what the way means, and click it to list the tasks that went it in the last day; click it again to close the list. On a touch screen, touch the arrow and then **Show the tasks**.

## Projects

### What it shows

With all projects shown, one row for each project: the tasks that wait for a person, the runs, with the builds on other computers, and the open landing, the paused runs, what was finished in the last 24 hours, and the tasks at each open stage with `piles up here` and its reason. The row also says what runs on the project's other systems with the age of that report, and how many failed runs are still open. A connected project that this panel does not list has a row with its report alone.

### The rule

The tasks come from each project's backlog, the runs from Archon's run list, the builds on other computers from the backlog as well, and the open landing from hb's own record of it. What was finished in the last 24 hours counts the tasks whose latest decision by their owner is an acceptance in that time. Two checkouts of one backlog each tell their runs, and the first one tells the tasks and the builds on other computers for both. What cannot be read reads `not known` or says so in words, never 0. A report that is missing or more than three minutes old gives no number. In a replay of the last day this part is one line, since no record keeps how the projects compared then.

### How to use it

Compare the rows to see which project needs you, stands still or piles up work. Click a number for the list behind it, a stage for its column on the Tasks board, or the name to see that project alone in Live.

## The last day

### What it shows

The strip at the foot of the page is the last 24 hours, with now at the right end. A triangle is a [landing](glossary.md#landing), a diamond a new version of hb in the project, and a square a failure: a run that ended without passing, or a landing that was given up. A landing that ended without a task in it has no mark. The bars show how much went on.

### The rule

How much goes on is one number made of the agents at work and the moves of the hour before. It is zero when nothing runs and nothing moves. An earlier time is worked out from the records of the last three days: the runs and the landing at work then, and the station of each task. A run whose end was never recorded is shown until the next run of its task begins, and for a day at most. Details that no record keeps for an earlier time, such as the test files of a landing, are left out.

### How to use it

Press **Play the last day** to see it in about 75 seconds, up to now. **Pause** holds it and **Play on** goes on from there. Or move the handle: with the mouse or a finger, with the arrow keys by ten minutes, with Page Up and Page Down by an hour, and with Home and End to the start of the day and to now. While the page shows an earlier time, that time stands at the top. **Back to now** ends it.

## Finished, day by day

### What it shows

A strip of all days since the first finished task, each with the number of tasks finished on it, and a search. A chosen day lists its tasks with title and time, and under each when its first build began, how long it took, its newest build and a sign for the pictures, sound or video it left. For the last 24 hours it also says how the task ended. Tasks without a recorded time stand under one line of their own with their number.

### The rule

The time of a task is that of its last recorded acceptance decision, in the time zone of your computer. Without one, no day is guessed. The start is that of the first build of the task, and the time taken runs from there to the acceptance. They are read when you open a day, so they follow a moment after its list; what no record says is left out. The search covers the numbers and titles of finished and open tasks, not their text; a task that was closed without being finished is not here.

### How to use it

Click or touch a day, or walk through the days with the arrow keys; Home and End go to the first day and to today, and Escape closes the day. To find one task, type its number, with or without the letters, or a word of its title. Each task opens its page, and the run's link opens its newest build.

## Landing

### What it shows

The tasks of the open [landing](glossary.md#landing), the step the landing is at, the test files done, the time so far and about how long it still takes.

### The rule

The number of test files in all and the time left come from the same check of the last landing. Without one, or when a landing runs no test files, they are left out. A check that is not done after that time says so, and no new time is guessed.

### How to use it

Click it to open the landing's page with every step and check.

## Worlds

### What it shows

**3D worlds** beside the headline lists the plain page and the 3D worlds, each with a small picture, its name and one sentence. A world draws the agents, tasks, stations and landing behind the words of the page, of one project or of all projects together. The button is always there, and over a world it names the one that is shown. The list ends with two texts for your agent, one that adds a world from an address and one that makes a new one from a wish. The commands that add a world from git or switch on the worlds that come with hb are folded under them; `hb guide ui-fun-worlds` tells more. Once one project has switched those on, every project here can be seen in them, alone or together. A world that a project added is only for that project. An added world says where it comes from.

### The rule

A world is told the same facts as the plain page and can change nothing. When it cannot be drawn, breaks or gives no sign for ten seconds, Live comes back with its menu and one sentence says why. With all projects shown, each number begins with its project, and of several landings the world shows the one that needs a look first: a failed one, then the oldest. When there are more open tasks than a world can draw, a sign in it says how many are not drawn; the number of each station still counts them all. The choice is remembered in this browser. A world that could not go on is no longer the remembered choice.

### How to use it

To get another world, press **Copy** beside one of the two texts, paste it to your agent and fill in the marked part. Choose a world, then choose a thing in it to read about it and to open its page. An amber label says what waits for you: for one thing what to do and which task, for several how many. Choose it for a card that lists each of them and leads to its task. In the dark look, First Light also gets dark around it for about four seconds when it opens with something waiting or something new waits, also when you come back to the page after a while. It does so at most once a minute, and never with reduced motion, while a failed landing is open, for ten minutes after a run failed, unless its task was taken up again, or while an agent is stopped. Loading the page again, or coming back from the page of a task, opens the world anew, so it may get dark again. **Everything here** lists the same things for the keyboard, **What the signs mean** explains the world's signs and names the graphics card that draws them, and **Hide the words** folds the page away. The sound button beside it switches on a quiet background and a short sound for each new version, landing, failed test, finished task and need for a person; **Sound waits for a click** means that the browser plays nothing before you press it. It is silent while the tab is hidden. While you play the last day, the short sounds are softer. With reduced motion only the background is heard then. A world fills the window; **Back to Live** at the top leads back to the page with the menu. The choice of project beside it opens another project, or all projects, in the same world.

When a slow graphics card has drawn a world with less detail for more than ten seconds, or no card draws it, a line under the name of the card says so. On Windows it also says how to give the browser a stronger card, if the computer has one: in the Windows settings under System, Display, Graphics, set the browser to High performance, then start the browser again. The stronger card uses more power. A page cannot make this choice for you.

## In the last ten minutes

### What it shows

What has just ended or moved: a run, a landing, a new version or a step of a task. The steps of one task are one line, the newest, and the end of a run less than a minute from it shares that line, which tells the newer of the two. A landing always has a line of its own. A record that says nothing to a person is left out, and so is a landing that held no task. While the page is open, the same events also appear for a few seconds where they happen, always above the strip of the last day.

### The rule

Each event is told from its own record, never because something is no longer there. Where the record does not say how a decision went, the page only says that one was made.

### How to use it

Click an event to open what it is about. With reduced motion switched on in your system, the page changes without moving, and the replay goes in steps of an hour.
