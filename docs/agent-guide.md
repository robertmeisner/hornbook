---
name: hb-guide
description: How to work in a project that uses the dev-harness. Gives this installation's release, components, workflows, checks, hb commands and task roles, how to improve the harness, and the recovery steps when a gate refuses or a run blocks. Load it before starting any work in this project, and again when a command refuses or a run blocks.
---

# Working in a dev-harness project

Load this skill before you start work in this project, and again whenever a command refuses or a run blocks. It is generated from the harness release installed here, so the map below describes this installation exactly. `guide.md`, in the same folder, is the full user guide.

## This release

{{map}}

## Working in this project

1. Read the task with `hb task show <id>` for its sections and `hb task status <id>` for its stage and the gate it waits at. Find work with `hb task next`, or take a named task with `hb task claim <id> --as <host>:<name>`. Every write names you with `--as <host>:<name>`.
2. Work only on the task's own branch, `hb/task/<id>`, in its own worktree. Do not commit to the integration branch or to `hb/backlog` by hand.
3. Run the workflow the stage calls for with `hb run <workflow> --task <id> --as <host>:<name>`. A workflow runs its stages in order and stops at each gate; `hb-delivery` lists the stages, from refinement through owner acceptance, and the receipt each one leaves.
4. Receipts are files under `receipts/<id>/` on the `hb/backlog` ledger, which this project sees as `backlog/`. Each run's artifacts are in its folder under `artifacts/runs/<run-id>/` in the project's Archon workspace, and `hb ui` shows every run with its nodes. Read them there; do not edit them.
5. A refused command names the missing gate, such as a check that has not passed or a review that has not been recorded. Supply that gate and run the command again. Never work around a refusal: do not edit receipts, write to `backlog/` or `.harness/` by hand, or reach the same stage by another route.
6. Generated paths are not yours to edit: `.claude/skills/hb-*`, `.agents/skills/hb-*`, `.archon/workflows/harness`, `.harness/`, `harness.lock.json`. Change the component source and build a new release instead.
7. Use the other harness skills when their work applies: `hb-delivery` for backlog work, `hb-testing` when you write or review tests, and `hb-archon` when you create, change or validate workflows. This guide does not repeat them.

## Improving the harness

There are two routes. Use the local route first; use the upstream route when the fix belongs in the harness itself and every project should get it.

**Local route.** Make the change through a normal project task: change a component (its workflows, grooming rules or skills), an override, or the policy in `harness.json`, and record the reasoning in the task. Then build a candidate with `hb build --bump patch`, check it with `hb validate .harness/build/<release-id>`, and install and activate it with `hb install .harness/build/<release-id>` and `hb activate <release-id>`. `hb upgrade` does the build, validation and activation in one step. Activate only when no workflow run is in progress. After activation, run `hb doctor` and a short workflow run to confirm the change works.

**Upstream route.** The builder version is in the map above. The `release.json` field `builder` holds that builder's fingerprint and revision, and the report should cite the builder version and both of those. The public repository is not published yet, so the upstream route ends with the report until it is:
- Write a short report: what happened, the command that refused or the run that blocked, the release id, the run id and its receipts, and the proposed fix with its root cause in the upstream source and a minimal reproduction.
- Once the public repository exists, open a GitHub issue or pull request following its `CONTRIBUTING` file. Keep the proposal small, and do not mention this project's workarounds.
- Show the project's owner the exact text and patch before anything is published under their account. Publishing is their decision.
- While the fix is pending, a local override may bridge the gap. Mark it temporary in the task notes, and remove it once a release with the upstream fix is active.

## When something refuses or blocks

These steps follow the claim baseline: the harness behaviour of the release this guide was built from, with no later change applied. If a later release changes a step, this text keeps the baseline until the guide is rebuilt with that release. Each step names who acts next.

- **A refused gate.** The message names the missing check. Supply it: run the check it names, record its result, or get the review it asks for, then run the command again. Do not work around it. Actor: whoever runs the command.
- **A blocked run.** `hb run` prints the run's `problems` list and verdict `blocked`, and exits 1. Fix the cause each problem names, in the task or the project, then run the workflow again. Actor: the run's owner.
- **An untrusted folder.** Plugins do not load until the folder is trusted. In Claude Code, accept the "trust this folder" prompt. In Codex, trust the project and approve its hooks with `/hooks`. The symptoms are `claude: not loaded` in `hb doctor` and `<plugin> not loaded` from `hb validate`. Actor: the person at the machine; an agent cannot accept these.
- **A task branch built on an older release.** `hb run` refuses a branch built on another release and prints its fix. Follow the route the refusal prints. It usually means: release the task with `hb task release <id> --reason "stale harness branch" --as <you>`; the PO approves it again with `hb task ready <id> --channel "<the PO's words>"`; then claim it again. Actor: the claimant, then the PO.
- **An integration conflict.** Merge the integration branch's head into the task branch. Resolve only the files that conflict, run the checks, and ask for an independent code recheck of the merged head. The VERIFY gate then needs the integration recheck. A conflict that cannot be resolved without changing another task's behaviour goes to the coordinator. Actor: the claimant, then the coordinator.
- **A clean merge that still fails a check.** The merge had no textual conflict, but a check fails on the integrated result. The independent recheck finds it. Stop, report the failing check with its output to the coordinator, and do not merge any further task until it passes. Actor: the coordinator, with an independent recheck.
- **Stopping a run.** Ctrl+C or SIGTERM in the terminal running `hb run` cancels it, and abandons it when Archon still shows it active. `hb ui` cancels a run by its id. A forced kill leaves the run marked running; the next `hb run` prints the abandon command. Actor: the operator.
- **Abandoning a run left without an owner.** `hb run` says the run is marked running but its owner process has gone, and prints `"<archon>" workflow abandon <run-id>`. Check that the run is yours and that its owner is really gone, then run the printed command with the pinned Archon binary that `hb tools` installs. `hb` never abandons a run by itself. Actor: the run's owner.
- **Activating a release while runs are in flight.** Activation neither stops nor refuses a run: each run is checked against the release it started on. Still wait for the runs to finish before activating, so that their receipts and the new release do not get mixed up. Actor: the coordinator.
- **A task split into children.** The grooming run leaves its drafts under `rounds/<n>/split/` in its artifacts. For each draft, create the child with `hb task new "<draft title>" --as <you>`, copies every section and field of the draft into it except `id` and `status`, add `parent_task_id: <parent id>`, and save it with `hb task save <child id> --as <you>`. Then run `hb run harness-groom --task <child id> --as <you>` on each child. Never claim the parent for implementation. A parent's stage comes from its children, and its own `dependencies` are ignored, so the parent waits on its children's dependencies: put each dependency on each child that needs it. Actor: the coordinator.
- **A criterion quotes text that later changed.** Only the PO changes scope: `hb task scope-change <id> --reason "<why>" --as <po>`, adding `--regrill` to send the task back for grilling. Then run `hb run harness-groom --task <id> --as <you>` again. Nobody edits a criterion to match new text on their own. Actor: the PO, then the grooming run.
- **Reading a failed run when the shell log is gone.** The shell log is `.harness/last-run-<pid>.log`, and it may be missing. Read the run from Archon's records instead. In `hb ui`, open the run and read each node's log and output. In the run's artifacts folder, read `run-record.json` (written once the run ends) and `provenance.json`, and the node logs the nodes wrote there: `checks.json` and each `check-<name>.log`. Read Archon's run log `logs/<run-id>.jsonl` in the project's Archon workspace, or run `"<archon>" workflow get <run-id> --json` with the pinned Archon binary. Actor: whoever is diagnosing the run.
- **A request for paid spend or a new data recipient.** Neither this skill nor the harness grants that authority. Ask the person who owns the project, with context: what the spend or recipient is for, how much or who, and what each answer changes. Do not start a paid heavy run, raise a spend limit, or send data to a new service on your own. Actor: the project's owner.

## Where to read more

- `guide.md`, in this folder: the full user guide, copied unchanged from the builder's `docs/guide.md`. It is the source document, and its relative links resolve in the harness source repository, not in this project.
- `hb-delivery`: taking, refining, implementing, reviewing, verifying and accepting a task.
- `hb-testing`: writing fast, focused tests.
- `hb-archon`: creating, changing and validating workflows.
- `hb task help` lists every backlog command, and `hb` with no arguments prints the top-level commands.
