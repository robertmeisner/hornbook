# Hornbook guide: hb ui sidebar cues

On a project's page, hb ui's menu shows a small cue beside an entry where something waits or runs, so you see at a glance where to go. A cue shows only when there is something to show; with nothing waiting and nothing running the menu looks as it always does.

- **Tasks**: a small count of the tasks waiting for READY approval or for acceptance, on a person or on an agent. It leads to the Tasks view, which lists them. The hover title and screen-reader text read, for example, `2 tasks wait for approval or acceptance`.
- **Decisions**: a small count of the tasks waiting for a decision, on a person or on an agent: the same tasks the Decisions view lists under Waiting for a decision. It reads, for example, `1 task waits for a decision`.
- **Workflows**: the pulsing dot of the [signs of work happening now](ui-signs.md) while one or more runs of the project are in progress. It leads to the Workflows run list and carries no number, as the top bar already counts the runs. No dot shows when nothing runs, when only paused runs remain or when the run list cannot be read. It reads `Runs in progress`.

Each count is of tasks, so a task with several waiting items counts once. The counts break the top bar's `need you` counter down by view and include agents' waits, so they do not repeat its total.

The cues come from what the page already reads, the project's waiting items and its running count, so they add no read. They update with the page's live update, as the top bar counters do, without a reload and without moving the keyboard focus. They show in the phone menu too, and in Light, Dark and Green.

The All projects Overview (`/overview`) shows no cues: its menu entries open one project, while its top bar counts every project. Overview, Pipeline, Documents, Metrics, Setup, Improvements and the sidebar footer carry no cue.
