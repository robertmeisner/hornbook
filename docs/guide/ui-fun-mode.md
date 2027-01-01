# Hornbook guide: hb ui Live

Live is the first page of `hb ui`, and the view for watching your agents work or for showing somebody what they do. It says in one sentence what is going on and what needs you, and follows the work while it is open.

One project opens at `/p/<project>/live`, also one [opened by its address](ui-remote.md). Several open All projects at `/live`. **Live** stands first in the menu. Choosing another project keeps you on Live. Right after `hb ui` starts, the page comes at once with what is known and names what is still being read, and fills in by itself. A build of a claimed task has its title from the first look, also while the list of tasks is still being read; in a project whose hb is older, the title comes with that list. The page was called Fun mode before; its old addresses `/fun` and `/p/<project>/fun` still work and lead here, as do those of [the former first page](ui-overview.md).

## What it shows

1. The sentence: how many agents work, what is landing, what has failed and what waits for a person. When no workflow runs, it says so and how many tasks are ready to be built. With several projects it gives these numbers for all of them together and names none. When some cannot be read in full, it says how many, such as `2 projects are not fully known`; which ones and why stands under **Not known**, and which are in remote mode in their rows under **Projects**. Agents that somebody on this computer talks to outside a workflow do not show here.
2. What needs a look first: failures, agents that stand still, how many failed runs of the last 24 hours are still open, and what waits for a person. Waiting work says what to do, such as Accept result, or which check after the landing it waits for, and shows a sign when it left pictures, sound or video.
3. The stations of a task, from idea to done, with the tasks at each, and between them how many tasks went each way in the last hour and the last day. A click on a station's number opens its tasks.
4. Each agent at its step, with its task, its time, and its model and effort. One that takes longer than its workflow usually does says by how much. A task that [another computer builds](#what-another-computer-builds) has a card too.
5. With all projects shown, the projects side by side.
6. Every finished task, day by day since the first, and a search.
7. The landing, with its progress and about how long it still takes.
8. What ended or moved in the last ten minutes, one line for each task's steps. The end of a run less than a minute before or after them shares that line; a landing always has its own.
9. The versions of hb in use and how busy the computer is; for one project also whether its pump, which starts builds and landings by itself, runs.
10. At the foot, a strip of the last 24 hours with its landings, new versions and failures.

**Remote mode.** When a project is installed here and the work happens on another computer, Live says so in its first sentence, for example `Remote mode: Shop is worked on from another computer, and 3 tasks are ready to be built.` When every project shown is in this mode, it says `all projects are worked on from another computer`. One line below tells how long ago the shared backlog was read. Landings and the steps of a run are switched off, because `hb ui` cannot watch another computer, and nothing of this one is shown in their place. What is [being built there](#what-another-computer-builds) shows. Nobody sets this mode. A project has it when the newest record of its backlog came from elsewhere and is more than a day newer than the last run or backlog change made here. It ends when somebody starts a run, opens a landing or changes a task on this computer. When `hb ui` cannot tell, it claims no remote mode and says that it knows only the runs of this computer. A project [opened by its address](ui-remote.md) is always in remote mode. Live then also counts the finished builds that its backlog recorded, and says that landings and the steps of a run are known only on the computer that runs them.

Only work moves on the page: tasks on their way, the signs of agents and tests at work, and a replay; the rest stands still, so the background answers only your scrolling and the strip moves on at most once a minute.

The [manual page](manual/fun-mode.md) explains each part.

Point at anything with the mouse, touch it, or reach it with Tab to read what it is and what comes next. A delivered task that waits for a check after the landing says until when, or for which check, and names nobody as its holder. A click opens its page; on a touch screen the first touch explains and the second opens. A click on a way between two stations lists the tasks that went it. A day and a finished task say all they have, so the first touch opens them.

## What another computer builds

When somebody takes a task on another computer, **Agents at work** shows it as a card marked `being built on another computer`, with the task, who took it and how long ago. It stands there for every project you follow, whether it is installed here or [opened by its address](ui-remote.md), and also when Archon's list of runs cannot be read. A click opens the task. The sentence, the counter in the top bar, the row of the project and the 3D worlds count it with the agents of this computer. The mark beside Workflows in the menu keeps to the runs of this computer.

hb reads this from the shared backlog alone, so the card names no step, model or sign of life. It says that a task is taken and in work, also while it is in review and when an agent builds it without a workflow. These limits follow from that:

- **When it comes.** In an installed project a card comes five minutes after the task was taken, since your own work is on record that late. Work that this copy of the project took or started is not shown as somebody else's, on whichever of its worktrees. Another copy of the project on this computer counts as another computer until the same page shows it too. In a project opened by its address the card comes at once, also for a build that runs on your own computer, as nothing of this computer is read for it.
- **When it goes.** The card goes once the backlog holds the end of the build, or when the task is paused, given back or moves on. A second run after a recorded end shows only when the task is taken again.
- **When nothing is heard.** Once the backlog holds no new record of who took the task for more than six hours, the card goes into one line below the cards, such as `2 tasks taken on another computer, nothing heard lately`. Open it to see each task, who took it and how long nothing was heard; a click opens the task. No sentence, counter, row or 3D world counts it as an agent at work, and it still stands at its station. The line does not say that the work has ended, since only the other computer knows that. With the next record of who took the task, such as a sign of life, the card comes back. The six hours count up to the last reading of the backlog: while the remote does not answer, nothing can be heard, so the cards stay as they were and the top bar [says how old the backlog is](silent-remote.md). A project whose hb is older does not tell the last record, so there the time counts from when the task was taken.
- **When it failed.** In a project opened by its address a failed build then stands under **Look here first** until the task is taken again. In an installed project the card only goes; the task's page tells how it stands.
- **When the backlog takes long to read.** The card and its title stand from the first look, and the page says that the backlog is still being read. It says that a backlog cannot be read only once a reading failed, and until one succeeds.
- **When the backlog cannot be read.** Nobody here knows then whether another computer builds. The sentence says so, and with several projects it counts that one among those not fully known. **Agents at work** names the projects whose backlog cannot be read, and under **Not known** each has one line that leads to its Tasks page. For an installed project without a run at work here, its row and the top bar say `runs not known` in place of a zero. For a project opened by its address only the top bar says it, as its row says `remote mode` and gives no number of runs. What waits for a person, the ways between the stations and Done [are not known either](#the-flow-and-the-last-day).
- **An earlier time.** The replay of the last day does not show these cards.

The backlog of an installed project is read again each minute while you look at it, and at once when you come back after a rest, so news from another computer shows within about two minutes. After five minutes without a look the readings rest. When the remote does not answer, the last state stays and the top bar [says how old it is](silent-remote.md).

## Compare your projects

**Projects**, on `/live`, has one row for each project: how many of its tasks wait for a person, its runs and its open landing, its paused runs, and what was finished in the last 24 hours. Below them stand its tasks at each open stage. Each number opens the list behind it, and the name opens that project alone in Live.

- **piles up here** marks the stage where work gathers, with the reason, such as `8 waiting, about 12 days at this pace` or `4 waiting, none moved on in 3 days`. A stage is marked when at least three tasks wait there, paused tasks and parents left out, and they would take more than a day at the pace of the last three days. Only one stage is marked: VERIFY when landing is the bottleneck, else the one with the most days of waiting work. The mark follows a little after the page, since the history behind it is read in the background.
- **Open failures:** a project with failed runs that nothing has settled says how many, and a click lists exactly these in [Workflows](ui-workflows.md#what-failed-in-the-last-24-hours).
- **Other systems:** with the [reports of your other systems](ui-run-sources.md) connected, the row says what runs there and how old the report is. A connected project that this panel does not list has a row of its own. When the list of reports cannot be used, one line says so.
- **Two checkouts of one backlog** each keep their runs, but the tasks and what another computer builds are told once, in the row of the first, also while the task script of the second is refused and its backlog is named as unreadable. The stations, the ways between them, the last ten minutes and the 3D worlds count each task once as well, also when only one of the two knows a run or a landing; the runs and landings of both are counted. Checkouts whose remote addresses are spelled differently, such as SSH and HTTPS, count as two backlogs.
- **What cannot be read** says so and is never shown as 0.

With one project shown, the same facts stand where they belong. Under the stations, a few sentences say how many tasks started and landed on a day of the last three, how long the work from READY to VERIFY takes at that pace, and when landing is [the bottleneck](flow.md). What runs on its other systems stands under the agents.

## The counters in the top bar

The top bar counts what waits for a person, the runs, the open landings and the paused runs, for the selected project or for all projects. The last two show only when there are any. The runs include the builds on other computers, except those of which [nothing was heard](#what-another-computer-builds) for more than six hours. When the backlog of a project cannot be read, the top bar says `need you not known` and, with no run at work here, `runs not known` in place of a zero. With other projects beside it, both numbers count what is known and are marked `partial`; point at the mark to read which project is missing. For a project in remote mode these are all that is known: without one the top bar says `runs off`, or `runs not known` for a project opened by its address, and with several projects the mark `partial` names it. Each counter leads to its part of Live: `N need you` (`1 needs you` when one thing waits) and `N paused` to what needs a look first, `N runs` to the agents, `N landings` to the landing. For example, three runs work on A, B and C, and one landing includes B, C, D and E: the top bar shows `3 runs · 1 landing`. How old the list of runs can be stands under [Workflows](ui-workflows.md#how-fresh-the-list-of-runs-is).

## The flow and the last day

The stations fill as tasks gather there, and `+4` on one says that four more stand there than an hour ago. An arrow between two stations is wider the more tasks went that way in the last day, and its dots run closer together and faster the more went in the last hour. Arrows that point back show work that was sent back. A task goes from Ready to Build when somebody takes it, on whichever computer; the run that follows is no second move. When it is given back, or a change of its scope sends it back, it goes to Refinement, since it needs a new approval before somebody can build it; the arrow from Build leads there, also when the task is closed afterwards. Finished work that its owner turns down has no such move. When a backlog cannot be read, most moves are not known: a way without a recorded move shows a dash in place of 0, and so does Done. The stations show a dash too, at every moment of the last day, while a project beside it that can be read is still counted.

**Play the last day** replays the last 24 hours in about 75 seconds and ends at now, also when your computer's clock is corrected meanwhile. You can also move the handle on the strip with the mouse, with a finger or with the arrow keys. The whole page then shows that earlier time and names it at the top; **Back to now** leads back in one press. The finished tasks by day stay as they are now, and what is known for now only is left out: the comparison of the projects, the pace, the open failures, the pump and what runs on other systems. An agent whose work a new one took over is shown until it was cut off, and the new one from its own start.

With reduced motion switched on in your system, the replay goes in steps of an hour and nothing drifts.

## Find a finished task

The strip under **Finished, day by day** has every day since the first finished task, with the number of tasks finished on it. It opens at today; scroll back for earlier days. Choose a day with the mouse or a touch to list its tasks with title and time, and choose a task to open its page. Under each task stands when its first build began, how long it took from there to its acceptance, a link to its newest build and a sign for pictures, sound or video; for tasks of the last 24 hours also how they ended. What no record says is left out. With the keyboard, the left and right arrow keys open the day before and the day after, Home and End the first day and today, and Escape closes the day.

A task's time is the time of its last recorded acceptance decision, on the day it had where you are. Tasks without one stand together under a line of their own with their number, and on no day.

**Find a task** looks through all finished and open tasks while you type. Give a number, such as `DH-12` or just `12`, or words of the title; capital letters make no difference. Each result opens the task's page, and one line says so when there is none. The search does not look into the text of tasks, and it does not find tasks that were closed without being finished.

## How soon a change shows

An open page asks about once a second, and not at all while its tab is hidden. A run that starts, stops, ends or goes a step on, a finished test file of a landing and a recorded step of a task show about two seconds after hb has them on record. The number of tasks at each station follows the panel's reading of the backlog, about once a minute; a finished task joins its day within 15 seconds after that reading. What moved between the stations and the strip of the last day follow within about ten seconds.

## Watch it as a 3D world

A project can switch on the six worlds that come with hb, with `hb component enable fun-worlds` and then `hb upgrade`, or [add a world of its own or of somebody else](ui-fun-worlds.md). **3D worlds** beside the headline of Live lists the plain page and each world with a small picture, its name and one sentence; an added world also says where it comes from. The list ends with two texts for your agent, each with a **Copy** button: one adds a world from an address, the other makes a new one from a wish. Fill in the marked part after you paste it. These commands are folded under them, under **Type the commands yourself**. The list is there in a project without any world too. Once one project has switched the worlds of hb on, `hb ui` offers them for all its local projects. Over a world the button also names the one that is shown. This browser remembers your choice, so `hb ui` opens in that world the next time. `/p/<project>/live?world=<name>` opens one world directly, `/live?world=<name>` a world of hb for all projects, and `?world=plain` the plain page. A link to a part of Live, such as the counters in the top bar, opens the plain page at that part for this visit; your world stays remembered. `hb component disable fun-worlds` and `hb upgrade` take the worlds of hb away again; added ones stay.

- **What you need:** a browser that can draw 3D, on a computer with a graphics card for smooth movement. Nothing of the worlds that come with hb is copied into your project. An added world is, with up to 1 MB.
- **What you see:** the same facts as on the plain page. The world fills the window, menu and all; **Back to Live** at the top leads back to the page with the menu. Over the world stand the sentence, what needs a look, the last day with its replay, and **Finished work** with the search. Choose a thing in the world to read about it and open its page. When one thing waits for you, its amber label says what to do and names the task, such as `1 for you · Accept: Opening hours on the start page`; on a phone it gives the task's number. When several wait, it says how many. Choose it, and the card lists each of them with what to do and leads to its task. **Everything here** lists agents, stations and the landing for the keyboard and for screen readers. **Hide the words** leaves only the world.
- **Which graphics card draws it:** open **Everything here**, then **What the signs mean**. Under the signs stands the name of the card, such as `Drawn by Intel Iris Xe`. Firefox names only a similar card, so the line then ends with `or similar`; when the browser hides the name or hb does not know it, there is no name. The name stays on your computer.
- **When a world looks coarse:** a slow graphics card gets less detail, so that the picture keeps moving. When that lasts longer than ten seconds, or no graphics card draws at all, one more line there says so. A page cannot choose the card, but on Windows you can. If your computer has a stronger one, open the Windows settings, then **System**, **Display**, **Graphics**, set your browser to **High performance** and start the browser again. The stronger card uses more power, so a laptop's battery empties sooner.
- **One project or all of them:** the choice of project stands beside **3D worlds** at the top. Another project, or **All projects**, opens in the same world. You can also choose another project in the world and press **Go there**.
- **All projects in one picture:** a world of hb shows the tasks at their stations, the agents and the finished work of every project together, also when you play the last day. Each number begins with its project, such as `shop:DH-12`, so two tasks with the same number stay two, and a click opens the page of the right project. Of several landings it shows the one that needs a look first: a failed one, then the oldest; its words say how many others are under way. A project that cannot be read is named over the world, and the others are drawn. When you look at one project and others stand far away beside it, the label of each says why it needs a look, such as `1 agent stopped, 1 for you`. A world tells you that something waits for a person when something waits in one of the projects that did not wait there before, also when it takes the place of another, and not when a project that could not be read is back. First Light may get dark once when a project that could not be read since the page opened is read for the first time and something waits there; a project the page had read before brings no darkness when it is back with the same.
- **More tasks than a world can draw:** a sign in the world says how many open tasks are not drawn, such as `37 open tasks not drawn`. The number of each station still counts all of them.
- **A world that a project added** shows that project only. From there, another project opens as the plain page, with one line that says so, and **All projects** opens as the plain page too. The next visit to that project shows its world again.
- **What a world cannot do:** it runs in a closed frame. It gets the facts of the page and nothing else, cannot reach the panel, your files or the internet, and cannot start, stop or change work.
- **When it cannot go on:** if the browser cannot draw 3D, the graphics stop, or a world has a mistake or gives no sign for ten seconds, Live is back at once with its menu, and one sentence says which world and why. A world made to keep the browser busy without end can still make the page stand still; close the tab then.

The worlds that come with hb:

- **Little winter planet:** the work as a small planet in winter, with robots that build, a train that lands the work and a tree for every finished task.
- **City at night:** ideas come by boat, are built one storey per step and cross a bridge of lamps into the tower of the day, where every finished task is a lit window.
- **The marble run:** every task is a marble that rolls through a music box machine, tended by little gnomes.
- **The glowing reef:** open tasks are jellyfish at their stations, agents are small submarines, a whale carries the landing with one light for each test file, and finished tasks grow as coral on a hill, one head for each day.
- **First Light:** the work is white light that runs through rings of cut gems, your open tasks, into a glass prism, the landing, and leaves it as a galaxy with one star for each finished task; birds of light are the agents. Amber gems in front wait for you. In the dark look, all else gets dark around them for about four seconds when the world opens with something waiting and when something new waits, also when you come back to the page after a while, at most once a minute. The minute counts while the page stays open: when you load it again or come back from the page of a task, the world opens anew and may get dark again. It stays light while a landing that failed is open, for ten minutes after a run failed, unless its task was taken up again, and while an agent is stopped, also in another project of the picture. As soon as somebody takes that task up again, something new that waits can make the world dark again. It also stays light while you have a task or finished work open, and in the replay. A task you choose becomes the largest gem of its pile and is easy to follow from station to station.
- **The living pop-up book:** the work as paper that stands up from an open book. Tasks are boats on a river, agents are animals at their desks, a dragon carries what is landing, and each finished day is a page you can turn to. When a new version is out, a page turns and the dragon flies over it. While you play the last day, the book rests at least two seconds between two such turns, so versions that follow closely share one.

### Hear a world

Sound is off until you switch it on with the sound button beside **Hide the words**; it stays there when the words are hidden. You then hear a quiet background that fits the world, such as water under the reef or wood under the marble run, and one short, soft sound when

- a person is needed,
- a test failed,
- a new version is out,
- a landing begins, and when it has landed,
- a task is finished.

In the pop-up book you also hear a page that turns. Agents that start or stop make no sound.

- **What the button says:** **Sound is off**, **Sound is on**, or **Sound waits for a click**. The last one means that you left sound on, and that your browser plays nothing on a page before you click. Press the button once and the sound begins. On a phone the names of the buttons are shorter, such as **Everything**, **Hide**, **Sound on** and **Sound waits**. A browser that cannot make sound has no such button.
- **Never too much:** at most three short sounds begin within one second. When more happens, the more important ones are heard, in the order of the list above, and the others are left out and never played later. While you play the last day, the short sounds are softer.
- **When it is silent:** while the tab is hidden, when you switch sound off, and when the world is closed or cannot go on. The plain page makes no sound.
- **What it loads and keeps:** the sounds come from `hb ui` on your computer, and only once sound is on. This browser remembers your choice.
- **A world that a project added** has the same short sounds, and a background when it [names one of the six](ui-fun-worlds.md#from-nothing-to-a-shared-world).

With reduced motion switched on in your system, a remembered world does not open by itself: Live opens as the plain page. A world that you choose, or that the address names, still opens, and worlds are told to keep still; First Light then never gets dark around what waits for you. The replay of the last day then goes in steps of an hour, so only the background is heard while it plays. A hidden tab draws nothing. The example world, a start for a world of your own, is not in the list; `/live?world=_template` opens it. [Write your own world](ui-fun-worlds.md) leads from an empty folder to a world others can add.

## What it does not do

- It changes nothing and has no buttons that start or stop work.
- It loads nothing from the internet.
- It adds no second reading of the run list or the backlog: it uses those the other pages keep, and otherwise looks only at what was added to a few files.
- It guesses nothing. A move that the records do not settle is left out. What cannot be read is named on the page, and a number that no record gives is left out.

## The answer behind the page

`/hb-ui/fun/now.json` gives the same state as data, for all projects or with `?project=<project>` for one. A value that is not known is `null`, and `unknown` names in words what could not be read. It holds no log text, no paths and no costs.

`/hb-ui/fun/day.json?project=<project>&tasks=<id>,<id>` gives for up to 500 finished tasks when the first build of each began, its newest build and the workflow of that, how it ended and the kinds of results it left. The page asks for it when a day is opened, and only the run records of these tasks are read.

`/hb-ui/fun/history.json` gives the events of the last three days for each project, with the titles of the tasks they name. With `?since=<time>` it gives only what came after that time. The page asks for all of it once and afterwards only for what is new. A project whose records cannot be read says so in its own `unknown`, and the others are complete.

`/hb-ui/fun/done.json` gives every finished task with its title and, where recorded, its time (`at`). Each answer carries a mark, `since`; ask again with `?since=<mark>` to get only what is new, where a task that was opened again comes as `gone`. After a restart of `hb ui` an old mark gives everything once more.
