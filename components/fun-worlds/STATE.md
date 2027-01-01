# What a world is told

A 3D world shows the work of a project as a small scene in the Live view of `hb ui`. This page lists every fact a world gets. It gets them all from its stage, through one call:

```js
show(state, { work, flows, since, moments, past, fast, instant })
```

You need nothing else, and you never work a fact out yourself. How a world is written is told in [WORLD.md](WORLD.md). [sample.js](sample.js) holds an invented bakery
in exactly this form: nine standing moments and one day.

| Handed to `show` | What it is |
| --- | --- |
| `state` | How things are now: see "The state" |
| `work` | The same as `state.work`: how much goes on |
| `flows` | What went from station to station in the last hour: see "The ways" |
| `since` | `null`, or a moment in milliseconds since 1970: then `flows` counts only from there on, because nobody knows what was before. So few lights do not mean a calm hour |
| `moments` | What happened since the last call: see "The moments" |
| `past` | The same as `state.past`: `true` when an earlier moment is shown |
| `fast` | `true` while a day is played quickly |
| `instant` | `true` for a jump: draw the new state at once and tell no story |

What the records do not hold is `null`. Say then that it is unknown, or say nothing, but never show a guess.

## In a few words

A project has **tasks**. A task is one piece of work with a title. It goes from station to station, from an idea to finished work.
**Agents** are AI helpers. Each works on one task at a time. Several finished tasks are put together and checked as a whole: that is a **landing**.
What is done goes out in a new **version**. Sometimes something waits for the **person** who runs the project.

The ten stations, in their order:

| Station | Its usual name | What happens there |
| --- | --- | --- |
| `idea` | Ideas | Written down, not yet refined |
| `refine` | Refining | An agent writes the task out, others question it |
| `ready` | Ready | Approved, waits for an agent |
| `build` | Building | An agent works on it |
| `review` | Review | Another agent looks at the work; a repair goes back to Building |
| `waiting` | Waiting to land | Finished, waits for the next landing |
| `landing` | Landing | Put together with other tasks and checked as a whole |
| `accept` | To accept | Part of the project, waits for a last yes |
| `done` | Done | Finished and accepted |
| `version` | Versions | What is done goes out in a new version |

## Names of things

Everything that can be pointed at has one name, the same everywhere: in the facts, in what a world answers and in what the page is told.

| Name | What it is |
| --- | --- |
| `task:BK-12` | A task, open or finished |
| `agent:a1` | An agent at work |
| `station:build` | A station |
| `way:build>review` | The way from one station to another |
| `landing` | The landing that is going on |
| `needs` | What waits for the person |
| `version:1.4` | A version |
| `day:2026-03-02` | The work finished on one day; `day:` alone is the work whose day is not known |
| `done` | All finished work together |
| `project:mill` | Another project |
| `extra:owl` | A surprise of your world, which brings its own words |
| `stops:ready` | The agents that stopped at one station. The stage makes this name for the label they share; a world never uses it |

## How to read the tables

The second column says what a fact can be:

- *text* is any text, *number* any number, *yes or no* is `true` or `false`.
- *time* is a text such as `2026-03-02T14:05:00Z`, in universal time.
- Words in `this type` are the only values there are. `…` stands for any ending: `task:…` is the name of any task.
- *station* is one of the ten station words above.
- *list of* is an array, which may be empty. A link leads to the table of that thing.
- *or null*: the fact may be unknown or not there.

### The state

| Fact | What it can be | What it means |
| --- | --- | --- |
| `at` | time | The moment that is shown |
| `time` | number | The same moment in milliseconds since 1970 |
| `past` | yes or no | `true` when an earlier moment is shown. Some facts are not recorded for the past, see "The past" |
| `project` | [the project](#the-project) | Whose work this is |
| `work` | number | How much goes on: 0 is nothing, 1 is a very full hour, 1.5 the most |
| `sentence` | text | What goes on, in one breath |
| `alarms` | list of [an alarm](#an-alarm) | What must be seen first, the worst first. Empty when all is well |
| `trouble` | yes or no, or null | Whether something failed or stopped in one of the projects of the picture: an agent that stands still, a landing that failed, only while it is open, or, with no alarm of its own, a run that ended failed in the last ten minutes, unless its task was taken up again. `null` in the past |
| `tasks` | list of [a task](#a-task) | Every open task, never a finished one |
| `agents` | list of [an agent](#an-agent) | Every agent, also one that stopped |
| `landing` | [the landing](#the-landing), or null | The landing that is going on |
| `stations` | list of [a station](#a-station) | All ten, in their order |
| `done` | [the finished work in numbers](#the-finished-work-in-numbers) | How much is finished |
| `computer` | [the computer](#the-computer), or null | How busy the computer is |
| `testPlaces` | [the places for tests](#the-places-for-tests), or null | How many checks run side by side |
| `others` | list of [another project](#another-project) | The other projects of the same person |

### The project

| Fact | What it can be | What it means |
| --- | --- | --- |
| `key` | text | Its short name. Another key is another project. Empty: [several projects at once](#several-projects-at-once) |
| `name` | text | Its name for people |
| `release` | text, or null | The version that is out now |
| `needsYou` | number, or null | How many things wait for the person |

### An alarm

| Fact | What it can be | What it means |
| --- | --- | --- |
| `kind` | `failed`, `stopped`, `needs` | A test failed in the landing, an agent stopped with an error, or something waits for the person |
| `target` | `landing`, `agent:…`, `needs` | The thing it is about |
| `words` | text | One sentence |
| `task` | text, or null | The number of the task that waits for the person. `null` for a failed test and a stopped agent, and so are the next two |
| `title` | text, or null | What that task is about, when it is known |
| `action` | `Accept`, `Answer`, `Approve`, `Check`, `Look at`, or null | What the person can do: accept a result, answer a question, approve a task, check something after a landing, or look at it |

Each thing that waits has an alarm of its own.

### A task

| Fact | What it can be | What it means |
| --- | --- | --- |
| `id` | `task:…` | Its name |
| `key` | text | Its number, as people say it |
| `title` | text | What it is about |
| `station` | station | Where it stands |
| `stage` | `IDEA`, `REFINING`, `READY`, `IMPLEMENTING`, `REVIEW`, `VERIFY`, `ACCEPTANCE`, or null | The word of the records for it. `station` says more, so use that |
| `priority` | `high`, `medium`, `low`, or null | How urgent it is |
| `holder` | text, or null | Who has taken it |
| `agent` | `agent:…`, or null | The agent that works on it now |
| `since` | time, or null | When it came to its station |
| `stopped` | yes or no | `true` when its agent stopped with an error |

### An agent

| Fact | What it can be | What it means |
| --- | --- | --- |
| `id` | `agent:…` | Its name |
| `run` | text | The same without `agent:` |
| `task` | text, or null | The number of its task. A few agents have none |
| `title` | text | The title of the task, or what the agent does |
| `workflow` | `task`, `groom`, `conflict`, `recheck`, `selftest` | It works on a task, writes one out, merges work that collided, looks a second time, or tests the tools themselves |
| `kind` | `draft`, `question`, `settle`, `build`, `review`, `repair`, `check`, `merge` | What it does right now. The first three belong to Refining |
| `station` | station | Where its task stands. An agent without a task stands at `version` |
| `steps` | list of text | All steps of its work, in order |
| `step` | number, or null | Which of them it is at, counted from 0 |
| `stepName` | text, or null | The name of that step |
| `round` | number | 2 for a second review or repair, 0 when the step has no number |
| `minutes` | number, or null | How long it has been at work |
| `stepMinutes` | number, or null | How long it has been at this step |
| `quietMinutes` | number, or null | How long ago it gave the last sign of life |
| `life` | number, or null | The same as a brightness: 1 is just now, 0.1 is half an hour or more |
| `model` | text, or null | Which AI model it uses |
| `effort` | text, or null | How hard that model thinks |
| `stopped` | text, or null | Why it stopped with an error. `null`: it works |
| `doing` | text | What it does, in two or three words. In a workflow of the project's own: the name of its step, or `at work` when no step is known |
| `words` | text | One sentence about it |

### The landing

| Fact | What it can be | What it means |
| --- | --- | --- |
| `id` | `landing` | Its name |
| `key` | text | Another key is another landing |
| `tasks` | list of text | The numbers of the tasks in it |
| `steps` | list of text | Its steps, in order |
| `step` | number, or null | Which of them it is at, counted from 0 |
| `stepName` | text, or null | The name of that step |
| `tests` | [the tests of a landing](#the-tests-of-a-landing), or null | How far the check is |
| `share` | number, or null | The share of tests that passed, 0 to 1 |
| `minutes` | number | How long it has been going on |
| `minutesLeft` | number, or null | About how long it will still take |
| `failed` | list of text | The tests that failed. Not empty: the landing failed |
| `words` | text | One sentence about it |

### The tests of a landing

| Fact | What it can be | What it means |
| --- | --- | --- |
| `done` | number | How many test files passed |
| `total` | number | How many there are |
| `failed` | list of text | Those that failed |

### A station

| Fact | What it can be | What it means |
| --- | --- | --- |
| `id` | `station:…` | Its name |
| `key` | station | Its word |
| `name` | text | Its name for people |
| `about` | text | What happens there |
| `count` | number, or null | How many tasks stand there. For `done` all finished work; for `version` it is `null` |
| `tasks` | list of text | The numbers of the open tasks that stand there |
| `agents` | list of `agent:…` | The agents that work there |
| `known` | yes or no | `false` when nothing is recorded about it for this moment: then show no number |

### The finished work in numbers

| Fact | What it can be | What it means |
| --- | --- | --- |
| `count` | number | How many tasks are finished |
| `listed` | number | How many of them are in the list of finished work: its first `listed` ones are done at this moment. `count` can be higher |
| `today` | number, or null | How many were finished on this day |

### The computer

| Fact | What it can be | What it means |
| --- | --- | --- |
| `load` | number | How many things it does at once |
| `cores` | number | How many it can do at once without queueing |

### The places for tests

| Fact | What it can be | What it means |
| --- | --- | --- |
| `taken` | number | How many large checks run |
| `total` | number | How many may run side by side |
| `waiting` | number | How many wait for a place |

### Another project

| Fact | What it can be | What it means |
| --- | --- | --- |
| `key` | text | Its short name |
| `name` | text | Its name for people |
| `release` | text, or null | Its version |
| `needsYou` | number, or null | How many things wait for the person there |
| `agents` | number | How many agents work there |
| `stopped` | number | How many stopped with an error |
| `landing` | yes or no | Is a landing going on? |
| `failed` | number | How many checks failed in it: its test files, or 1 when it failed without naming one |
| `open` | number | How many tasks are open |
| `done` | number, or null | How many are finished |

## The ways

`flows` says what went from one station to another in the last hour, the strongest way first. A way that nobody took is not in the list.

### A way

| Fact | What it can be | What it means |
| --- | --- | --- |
| `id` | `way:…` | Its name, for example `way:ready>build` |
| `from` | station | Where it begins |
| `to` | station | Where it ends |
| `back` | yes or no | `true` for a way to an earlier station: a repair, a landing that was given up, a task sent back |
| `count` | number | How many tasks took it |
| `strength` | number | The same as a width or a brightness: 0 to 1.5, and 1 is 25 tasks in the hour |
| `tasks` | list of text | Their numbers |
| `last` | time | When the last one took it |

The usual ways forward are `idea>refine`, `refine>ready`, `idea>ready`, `ready>build`, `build>review`, `review>waiting`, `build>waiting`, `waiting>landing`,
`landing>accept`, `accept>done` and `done>version`. The usual ways back are `review>build`, `landing>waiting` and `build>ready`. Others can happen, so a world must bear a
way it did not expect.

## The moments

`moments` says what happened since the last `show`, in order. The state that comes with it is already the new one. When the list is empty and `instant` is `true`, the page
jumped to another time or project: draw the new state at once and tell no story.

### A moment

Every moment has these facts:

| Fact | What it can be | What it means |
| --- | --- | --- |
| `kind` | `new`, `move`, `done`, `closed`, `agent-start`, `agent-end`, `agent-step`, `agent-stop`, `landing`, `landed`, `dropped`, `tests`, `test-failed`, `landing-step`, `release`, `needs` | What happened |
| `target` | `task:…`, `agent:…`, `landing`, `version:…`, `needs` | The thing it happened to |
| `place` | `station:…`, or null | Where |
| `tone` | `plain`, `good`, `warn`, `bad` | How to feel about it |
| `words` | text | One sentence |
| `at` | time | When |
| `time` | number | The same in milliseconds since 1970 |
| `nth` | number | Which one it is of the moments of this kind at this place within about a second, counted from 1. The stage adds it, so it is not in the sample |

### More facts of each kind

Each kind adds what is named here, and nothing else.

| Kind | More facts | What happened |
| --- | --- | --- |
| `new` | `task`: text; `to`: station | A task is new |
| `move` | `task`: text; `from`: station; `to`: station; `back`: yes or no | A task went to another station |
| `done` | `task`: text; `from`: station; `to`: station; `back`: yes or no | A task was accepted. It is finished work now |
| `closed` | `task`: text; `from`: station | A task is gone without being done |
| `agent-start` | `agent`: `agent:…`; `task`: text, or null | An agent begins |
| `agent-end` | `agent`: `agent:…`; `task`: text, or null | An agent is through |
| `agent-step` | `agent`: `agent:…`; `task`: text, or null; `step`: number, or null | An agent is at its next step |
| `agent-stop` | `agent`: `agent:…`; `task`: text, or null | An agent stopped with an error |
| `landing` | `tasks`: list of text | A landing begins |
| `landed` | `tasks`: list of text | A landing is through |
| `dropped` | `tasks`: list of text | A landing was given up |
| `tests` | `count`: number; `done`: number; `total`: number | More test files passed |
| `test-failed` | `files`: list of text | A test failed |
| `landing-step` | `step`: number | The landing is at its next step |
| `release` | `version`: text; `tasks`: list of text | A new version is out, with these tasks where they are known |
| `needs` | `count`: number | Something waits for the person that did not wait before. `count` is how many do now |

## Several projects at once

A person with several projects can look at all of them together. A world is then told one joined picture in the same form, so you draw it like that of one project. The sample has it as the moment `several`. This is different:

- `state.project` has an empty `key` and the name “All projects”. Its `release` is `null` when the projects do not all use the same version, and its `needsYou` is the sum.
- Every number of a task begins with the key of its project: `mill:BK-12`. Two projects may both have a BK-12, and these are two tasks. The names of tasks, agents and finished work
  follow: `task:mill:BK-12`, `agent:mill:a1`, `finished.get('mill:BK-12')`. Take a number as a whole. Only the first `:` of a name parts the kind of thing from the rest.
- `landing` is one landing, also when several go on: a failed one before a running one, and then the oldest. Its `words` say how many others there are. The tasks of those stand at the
  station `landing` too, but not in `landing.tasks`.
- `others` is empty, because every project is in the picture already.
- What cannot be read of one project is missing, and the page names it. The other projects are told all the same.
- There may be several hundred open tasks and some thousand finished ones.

## The past

The page can show an earlier moment, and play a whole day quickly (`fast`). For the past some facts are not recorded:

- The project's `needsYou` is `null`, and a landing's `tests`, `share`, `step` and `minutesLeft` are `null`.
- `alarms` is empty and `trouble` is `null`: the page says only of now what must be seen first. An agent that stood still then has its `stopped`.
- An agent's `steps` are empty; `step`, `stepName`, `stepMinutes`, `quietMinutes` and `life` are `null`.
- Reviews happen inside a build and are not recorded: the station `review` has `known: false`, and tasks go from `build` straight to `waiting`.
- An agent that stopped may stand at another place than its task, because the task has moved on. So show a stopped agent at the agent, never at its task.

## What hb cannot fill

A world must do without these facts in the Live view of `hb ui`, because no record holds them. The sample has them, so you can see what they look like.

- `computer` and `testPlaces` are `null`. The panel knows how busy the computer is only as a share, and not how many checks wait for a place.
- `done` of another project is `null`, and so is the `priority` of work that was finished before one looked.
- A task's `since` is `null` in Review and after a repair, and an agent's `round` is 0: hb does not count its reviews.
- A `release` names no tasks, so nothing goes the way `done>version`. `since` beside `flows` is always `null`: the last hour is on record as a whole.
- A landing without a recorded beginning is `null` as a whole; its tasks stand at Landing all the same.

## The finished work

The list of finished work is long, so it is not part of the state. A world gets it once, as `finished`, when it is made. The list grows when a task is finished while one watches.

| | What it is |
| --- | --- |
| `finished.list` | All finished tasks in the order in which they were done. Those without a known day come first |
| `finished.days` | The days on which something was finished, the oldest first |
| `finished.get('BK-12')` | One finished task by its number, or `undefined` |
| `finished.countAt(time)` | How many were finished at a moment in milliseconds |
| `finished.add(task)` | For the page only: one more finished task. Answers it, or `null` when it is in the list already |

The page makes it once with `finishedWork(tasks)` of `stage/finished.js`. Each of these `tasks` is `{ id, title, priority, at }`: its number, its title, how urgent it was, and
the time when it was finished, or `null`.

### A finished task

| Fact | What it can be | What it means |
| --- | --- | --- |
| `id` | `task:…` | Its name |
| `key` | text | Its number |
| `title` | text | What it was about |
| `priority` | `high`, `medium`, `low`, or null | How urgent it was |
| `at` | time, or null | When it was finished |
| `time` | number, or null | The same in milliseconds since 1970 |
| `day` | text, or null | The day where the reader is, such as `2026-03-02` |
| `n` | number | Its place in the list, counted from 1 |

### A day of finished work

| Fact | What it can be | What it means |
| --- | --- | --- |
| `id` | `day:…` | Its name |
| `day` | text, or null | The day, such as `2026-03-02` |
| `name` | text | Its name for people |
| `from` | number | Where the day begins in `finished.list`, counted from 0 |
| `count` | number | How many tasks were finished on it |
| `items` | list of [a finished task](#a-finished-task) | These tasks |
