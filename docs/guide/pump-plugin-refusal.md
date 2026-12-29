# Hornbook guide: When workspace trust or a sign-in stops every pump start

When every run start is refused because the workflow plugins are not ready, or because the AI program is signed out, the pump stops, says once what the person must do, and starts again by itself once the check passes; `hb brief` puts that step first.

This happens when Claude Code's workspace trust has never been accepted in the project's main checkout: the workflow plugins do not load, and every run's launch check refuses with `Workflow plugins are not ready: ...`.

It also happens on a busy machine when `claude plugin list --json` takes longer than its 30 second limit. A refusal whose only problem is that timeout says so: it names `timed out after 30 s`, says the plugin list only timed out and that the same command, or the pump's next cycle, checks again, and gives no trust step, no verdict per plugin and no commit step. A timeout beside a plugin folder missing from the base branch gets the ordinary refusal with its trust and commit advice, and so does a list that is unreadable for any other reason (an exit code other than 0, output that is not a JSON array, Claude not found), since an untrusted folder shows up that way.

**What the pump does.** On the first start refused with that message (a groom, adjudication, build or repair), the pump:

- claims no READY task and starts no run of any workflow while the refusal holds, through the same gate as a missing provider registration;
- prints one `NEEDS COORDINATOR` line that names the refusal text and the step: run `hb trust <main checkout>` and do its Claude Code step there, or commit and push the plugin folders the refusal names; after a list that only timed out, the line says instead that the pump checks again each cycle and resumes by itself, with no `hb trust` or commit step;
- appends one row to the state folder's `runs.jsonl`: `launchBlocked: "workflow-plugins"`, the refusal `text`, the `workflow`, the `task`, the `actor` and the time `at`.

The refused start takes no place under `--total` or `--economy`. A refused build keeps its claim: the pump does not refresh its branch, does not stop claiming for the rest of its life (`claims no further task`), and records no `launchRefused` row.

**A signed-out program.** When a start is refused with `Sign in first: ...` ([sign in first](short-answers.md#sign-in-first)), the pump does the same with its own words. The `NEEDS COORDINATOR` line and the first move of `hb brief` name the sign-in command, such as `claude auth login`, and no trust step; the rows read `launchBlocked: "sign-in"` and `launchResumed: "sign-in"`. The pump goes on by itself once the sign-in check passes.

A stopped build that the pump would [continue by itself](pump-resume-answered.md) waits for the sign-in too. It keeps its one automatic try, and the pump continues it after the sign-in.

**Once per cycle.** While the refusal holds, each cycle begins with one probe of the refused start: `hb run <workflow> --preflight --task <id>`, with the build's claim receipt and the pump's `--profile`. The probe runs the launch's own checks, with the same base branch, Claude config folder and step PATH, and starts nothing; it records no friction row and needs no place. A probe that still meets the same message says nothing. A probe that meets the other message, a missing sign-in after the plugins or the reverse, ends the first stop and starts the second at once: the pump names the new step, and `hb brief` shows that one. Any other answer ends the stop: the pump prints one `launches resume` line, appends a `runs.jsonl` row `launchResumed: "workflow-plugins"` with the `workflow`, `task`, `actor` and time `at` of the refused start, and starts work as usual in that same cycle, the refused build first under its claim receipt, with places and quota pacing as always. A later refusal is said again.

**In hb brief.** While the pump's `launchBlocked` row is newer than every run launch row and every `launchResumed` row in `runs.jsonl`, the first best next move is `accept Claude Code's workspace trust in the main checkout` with `hb trust <main checkout>` as its command. For a refusal whose plugin list only timed out, the first move is `let the pump retry the workflow plugin check` with `hb watch --all --as <you>` instead, and no trust move is shown. The move goes away once a run launches or the pump's probe passes, even when nothing launches after it.

**What is unchanged.** Every other refusal keeps its own line (`the groom of <id> did not start: ...`) and its handling. So does the other workflow plugin message, `Cannot determine the step PATH for the workflow plugin check`. Starts that were already in flight when the first refusal arrived (up to four in one launch turn) finish as before. A refusal of a hand `hb run` or `hb deliver` prints its steps in the person's own terminal and is not shown in the brief.
