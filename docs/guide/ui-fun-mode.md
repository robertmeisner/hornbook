# Hornbook guide: hb ui Fun mode

Fun mode is a page for watching your agents work, or for showing somebody what they do. Choose **Fun mode** at the foot of the menu on any page. It fills the window, says in one sentence what is going on, and follows the work while it is open.

It shows every project together. Choose a project at the top to see it alone; its address is `/fun?project=<project>`, and `/p/<project>/fun` leads there. **Back to the panel** takes you back.

## What it shows

1. The sentence: how many agents work, what is landing, what has failed and what waits for a person.
2. What needs a look first: failures, agents that stand still, and what waits for a person.
3. Each agent at its step, with its task, its time, and its model and effort.
4. The stations of a task, from idea to acceptance, with the tasks at each. A click on a station's number opens its tasks.
5. The landing, with its progress and about how long it still takes.
6. What ended or moved in the last ten minutes, one line for each task's steps.

The [manual page](manual/fun-mode.md) explains each part.

Point at anything with the mouse, touch it, or reach it with Tab to read what it is and what comes next. A click opens its page; on a touch screen the first touch explains and the second opens.

## How soon a change shows

An open page asks about once a second, and not at all while its tab is hidden. A run that starts, stops, ends or goes a step on, a finished test file of a landing and a recorded step of a task show about two seconds after hb has them on record. The number of tasks at each station follows the panel's reading of the backlog, about once a minute.

## What it does not do

- It changes nothing and has no buttons that start or stop work.
- It loads nothing from the internet.
- It adds no second reading of the run list or the backlog: it uses those the other pages keep, and otherwise looks only at what was added to a few files.
- It guesses nothing. What cannot be read is named on the page, and a number that no record gives is left out.

## The answer behind the page

`/hb-ui/fun/now.json` gives the same state as data, for all projects or with `?project=<project>` for one. A value that is not known is `null`, and `unknown` names in words what could not be read. It holds no log text, no paths and no costs.
