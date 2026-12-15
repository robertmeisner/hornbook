# Hornbook guide: When workspace trust stops every pump start

When every run start is refused because the workflow plugins are not ready, the pump stops, says once what the person must do, and starts again by itself once the check passes; `hb brief` puts that step first.

This happens when Claude Code's workspace trust has never been accepted in the project's main checkout: the workflow plugins do not load, and every run's launch check refuses with `Workflow plugins are not ready: ...`.

**What the pump does.** On the first start refused with that message (a groom, adjudication, build or repair), the pump:

- claims no READY task and starts no run of any workflow while the refusal holds, through the same gate as a missing provider registration;
- prints one `NEEDS COORDINATOR` line that names the refusal text and the step: run `hb trust <main checkout>` and do its Claude Code step there, or commit and push the plugin folders the refusal names;
- appends one row to the state folder's `runs.jsonl`: `launchBlocked: "workflow-plugins"`, the refusal `text`, the `workflow`, the `task`, the `actor` and the time `at`.

The refused start takes no place under `--total` or `--economy`. A refused build keeps its claim: the pump does not refresh its branch, does not stop claiming for the rest of its life (`claims no further task`), and records no `launchRefused` row.

**Once per cycle.** While the refusal holds, each cycle begins with one probe of the refused start: `hb run <workflow> --preflight --task <id>`, with the build's claim receipt and the pump's `--profile`. The probe runs the launch's own checks, with the same base branch, Claude config folder and step PATH, and starts nothing; it records no friction row and needs no place. A probe that still meets the same message says nothing. Any other answer ends the stop: the pump prints one `launches resume` line and starts work as usual in that same cycle, the refused build first under its claim receipt, with places and quota pacing as always. A later refusal is said again.

**In hb brief.** While the pump's `launchBlocked` row is newer than every run launch row in `runs.jsonl`, the first best next move is `accept Claude Code's workspace trust in the main checkout` with `hb trust <main checkout>` as its command. The move goes away once a run launches.

**What is unchanged.** Every other refusal keeps its own line (`the groom of <id> did not start: ...`) and its handling. So does the other workflow plugin message, `Cannot determine the step PATH for the workflow plugin check`. Starts that were already in flight when the first refusal arrived (up to four in one launch turn) finish as before. A refusal of a hand `hb run` or `hb deliver` prints its steps in the person's own terminal and is not shown in the brief.
