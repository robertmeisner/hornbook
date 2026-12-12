# Hornbook guide: hb ui sidebar cues

On a project's page, hb ui's menu follows one rule: a number counts only what waits for you, and a small pulsing dot says that work is going on there now. A cue shows only when there is something to show; with nothing waiting for you and nothing moving the menu looks as it always does.

The menu has four cues:

- **Tasks**: a number, amber like the top bar's `need you` counter, of the tasks waiting for your READY approval or your acceptance. It leads to the Tasks view, which lists them. The hover title and screen-reader text read, for example, `2 tasks wait for your approval or acceptance`.
- **Decisions**: a number, amber, of the tasks waiting for your decision. It reads, for example, `1 task waits for your decision`.
- **Pipeline**: the pulsing dot of the [signs of work happening now](ui-signs.md) while a landing is open. It leads to the Pipeline view, which shows the open lane. It reads, for example, `2 tasks are landing`.
- **Workflows**: the pulsing dot while one or more runs of the project are in progress. It leads to the Workflows run list and carries no number, as the top bar already counts the runs. No dot shows when nothing runs, when only paused runs remain or when the run list cannot be read. It reads `Runs in progress`.

What waits only for agents gives no number: the Tasks and Decisions pages still list it. Each count is of tasks, so a task with several waiting items counts once.

The cues come from what the page already reads: the project's waiting items, its running count and the open landing's state, the one the Pipeline view reads; they start no process and add no ledger read. They update with the page's live update, as the top bar counters do, without a reload and without moving the keyboard focus. They show in the phone menu too, and in Light, Dark and Green.

The All projects Overview (`/overview`) shows no cues: its menu entries open one project, while its top bar counts every project. Overview, Documents, Metrics, Setup, Improvements and the sidebar footer carry no cue.
