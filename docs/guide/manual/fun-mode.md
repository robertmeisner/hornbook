# Live

Live shows all work as it happens: what every agent is doing now, what needs you and how tasks move on. It stands right under Overview in the menu and opens at `/p/<project>/live` for one project and at `/live` for all of them; choose another project in the menu and you stay on Live. The page only reads: it starts, stops and changes nothing. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

## The sentence and what to look at first

### What it shows

One sentence says how many agents are at work, whether something is landing, and how much has failed or waits for a person. When no workflow runs, it says so and how many tasks are ready to be built. Below it stands what needs a look: failed test files, failed runs, agents that stand still, and what waits for a person. With nothing to look at, this part is left out.

### The rule

The number of tasks ready to be built is the number at the station Ready. Agents that somebody talks to outside a workflow do not show on this page. A run counts as failed for ten minutes after it ended without passing, unless its task was taken up again. What waits for a person is the same list as Needs you on the [Overview](overview.md). What cannot be read is named here, and nothing is guessed in its place.

### How to use it

Start with the first item. A click opens the run, the landing or the task it is about.

## Agents at work

### What it shows

One card for each run at work, with a small face. The ring around the face fills as the run goes through its steps. The card gives the task and its title, the present step, the time since the run began, and the model and effort. A run that has written nothing for ten minutes says so.

### The rule

The runs come from Archon's run list, and from hb's run journal for a run that has just started, stopped or ended. The step comes from the run's own log about two seconds after it is written. A model that no record names is left out. A run counts as standing still for a pause only when the run list says so or the pause is newer than the list.

### How to use it

Point at a card to read which step comes next, and click it to open the run's page.

## The way of a task

### What it shows

The stations of a task's life in order: Idea, Refinement, Ready, Build, Waiting to land, Landing, To accept and Done. Each has its number of tasks and the tasks themselves; a pulsing dot marks a task an agent is working on. The station fills the more tasks stand there. `+4` says that four more stand there than an hour ago. Done counts what was accepted in the last day.

The arrows between the stations are the ways tasks go. The bold number on each is how many tasks went it in the last hour, the other one how many in the last day. The arrow is wider the more went in the last day; its dots run closer together and faster the more went in the last hour, and there are none when nothing went. Arrows that point back show work that was sent back: a build that did not pass, or a landing that was given up. An arc passes the stations a task did not need.

### The rule

The numbers follow the backlog, which the panel reads again about once a minute while a page is open. A task of the open landing stands at Landing. A step that is recorded in between shows as an event at once, and the task moves with the next reading.

A move is counted when a record says where the task went. Where the name of a step does not say it, the later steps and the present stage of the task decide. Where these do not say it either, no move is counted.

### How to use it

Many tasks at one station show where work piles up. Point at a task to read its title and what comes next. Click the number of a station to open the board at that stage, or, with all projects shown, Tasks per stage on the Overview. Point at an arrow to read what the way means, and click it to list the tasks that went it in the last day; click it again to close the list. On a touch screen, touch the arrow and then **Show the tasks**.

## The last day

### What it shows

The strip at the foot of the page is the last 24 hours, with now at the right end. A triangle is a [landing](glossary.md#landing), a diamond a new version of hb in the project, and a square a failure: a run that ended without passing, or a landing that was given up. A landing that ended without a task in it has no mark. The bars show how much went on.

### The rule

How much goes on is one number made of the agents at work and the moves of the hour before. It is zero when nothing runs and nothing moves. An earlier time is worked out from the records of the last three days: the runs and the landing at work then, and the station of each task. A run whose end was never recorded is shown until the next run of its task begins, and for a day at most. Details that no record keeps for an earlier time, such as the test files of a landing, are left out.

### How to use it

Press **Play the last day** to see it in about 75 seconds, up to now. **Pause** holds it and **Play on** goes on from there. Or move the handle: with the mouse or a finger, with the arrow keys by ten minutes, with Page Up and Page Down by an hour, and with Home and End to the start of the day and to now. While the page shows an earlier time, that time stands at the top. **Back to now** ends it.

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

## Worlds

### What it shows

**3D worlds** beside the headline lists the plain page and the 3D worlds, each with a small picture, its name and one sentence. A world draws the agents, tasks, stations and landing behind the words of the page, of one project or of all projects together. The button is always there, and over a world it names the one that is shown. The list ends with two texts for your agent, one that adds a world from an address and one that makes a new one from a wish. The commands that add a world from git or switch on the worlds that come with hb are folded under them; `hb guide ui-fun-worlds` tells more. Once one project has switched those on, every project here can be seen in them, alone or together. A world that a project added is only for that project. An added world says where it comes from.

### The rule

A world is told the same facts as the plain page and can change nothing. When it cannot be drawn, breaks or gives no sign for ten seconds, Live comes back with its menu and one sentence says why. With all projects shown, each number begins with its project, and of several landings the world shows the one that needs a look first: a failed one, then the oldest. When there are more open tasks than a world can draw, a sign in it says how many are not drawn; the number of each station still counts them all. The choice is remembered in this browser. A world that could not go on is no longer the remembered choice.

### How to use it

To get another world, press **Copy** beside one of the two texts, paste it to your agent and fill in the marked part. Choose a world, then choose a thing in it to read about it and to open its page. **Everything here** lists the same things for the keyboard, **What the signs mean** explains the world's signs, and **Hide the words** folds the page away. The sound button beside it switches on a quiet background and a short sound for each new version, landing, failed test, finished task and need for a person; **Sound waits for a click** means that the browser plays nothing before you press it. It is silent while the tab is hidden. While you play the last day, the short sounds are softer. With reduced motion only the background is heard then. A world fills the window; **Back to Live** at the top leads back to the page with the menu. The choice of project beside it opens another project, or all projects, in the same world.

## In the last ten minutes

### What it shows

What has just ended or moved: a run, a landing, a new version or a step of a task. The steps of one task are one line, the newest, and the end of a run less than a minute from it shares that line, which tells the newer of the two. A landing always has a line of its own. A record that says nothing to a person is left out, and so is a landing that held no task. While the page is open, the same events also appear for a few seconds where they happen, always above the strip of the last day.

### The rule

Each event is told from its own record, never because something is no longer there. Where the record does not say how a decision went, the page only says that one was made.

### How to use it

Click an event to open what it is about. With reduced motion switched on in your system, the page changes without moving, and the replay goes in steps of an hour.
