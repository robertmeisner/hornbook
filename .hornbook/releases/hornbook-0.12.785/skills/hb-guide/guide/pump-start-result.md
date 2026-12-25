# Hornbook guide: what a pump start returns

The pump starts each run with `hb run <workflow> --json` and reads the reply as one of three results, so a program built on the pump tells a run that started nothing from a reply nobody could read without matching hb's sentences.

A host monitor or wrapper that calls the pump's start (its project io's `start`, which runs `pumpStartResult` on hb's reply) gets the same three results the pump itself acts on. The preflight probe, `hb run --preflight`, has no JSON form and keeps its own reading.

## The three results

For a launch that exits 0 and closes its output pipes before the deadline:

1. **A run started:** `{ run: "<run-id>" }`. hb printed one JSON object whose `run` is a string. For a task build the result also has `effort`, the thinking level and its source as the launch printed them, for people to read.
2. **Nothing started, because there is no work:** `{ noWork: "<hb's sentence>", status: "no-work" }`. hb printed the no-work object of [reading what a launch printed](run-no-work.md); `noWork` carries its `message`, so older readers of `noWork` keep working.
3. **A reply the pump cannot read:** `{ error: "hb run printed output the pump cannot read: <first line>", unreadable: true }`, with the first line cut at 200 characters. It has no `noWork`: a run may have started.

A launch that exits non-zero is a refusal or a deferral, read as before: an `error` with the reason hb gave, and `deferred`, `olderHb`, `claimChanged` or `launchBlocked` where they apply.

**A definite no-start:** when hb refused a fresh launch before any run began (for example `stop-unanswered`, a task whose last run stopped on a coordinator item nobody has answered), it prints one more stderr line after its `hb: ` line, `not started: <code>`, and the result carries `notStarted: "<code>"` beside `error`. `notStarted` is a refusal code, like `deferred` a proof that nothing started. Other non-zero launches, including one that fails after its supervisor started, print no such line and have no `notStarted`.

## When the start times out

The ten-minute deadline runs until the child closes, including time spent waiting for open output pipes. Once the timer fires, even a zero exit during cleanup counts as a failure. The pump still collects both output streams.

If the JSON reply names a run, the pump returns an error with `possibleRun` and `unreadable: true`. The printed ID is a recovery clue. It does not confirm success, so the result has no `run` field. The pump reports the ID immediately, even on a retry, and skips refresh and a second start in that cycle. For a deferred build, the journal retains the ID so a restarted pump can ask for inspection instead of repeating the launch. [Inspect the run](runs.md) with `hb run --check <run-id> --as <actor>` before starting again.

## What a program matches

- Match `status === "no-work"` and the presence of `run`; never the `noWork` sentence, which is written for people and may change.
- Treat `notStarted` or `deferred` as a definite no-start: a program may start the task again at once and never has to wait for a run to appear first. `notStarted` is only a refusal, so starting again is useful once its cause (the `error` sentence) is fixed.
- Treat `unreadable: true` as a possible start: check the project's runs before starting the same task again.

## What the pump does with each

- A started run takes its place and is watched as before.
- A no-start is a skip: for a groom the pump says `the groom of <id> started nothing: <sentence>` once ([the late check](pump-groom-late-check.md)) and decides about the task afresh in a later cycle.
- An unreadable reply holds the place, is neither refreshed nor started again in the same cycle, and gets one `NEEDS COORDINATOR: the <what> of <id> did not start: hb run printed output the pump cannot read: ...` line.
