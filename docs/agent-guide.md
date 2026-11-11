---
name: hb-guide
description: How to work in a project that uses the dev-harness. Covers a task's route from idea to done, this installation's release, workflows, checks, hb commands and roles, and recovery when a gate refuses or a run blocks. Load it before starting work in this project, and again when a command refuses or a run blocks.
---

# Working in a dev-harness project

## Working in this project

Load this skill before you start work and when a command refuses or a run blocks.

One task from idea to done; every write names you with `--as <host>:<name>`.

1. **Look.** Start a session with `hb brief`. `hb task next` proposes work; `hb task show <id>` and `hb task status <id>` give the task, its PO, coordinator, implementer and owner, its stage and what the next gate still needs.
2. **Refine.** `hb run harness-groom --task <id> --as <you>` drafts the task and has independent reviewers grill and recheck it; `hb run --wait <run-id> --as <you>` records the result. `hb task status <id>` then names what READY still lacks. Do not simulate a reviewer or start another provider.
3. **Approve.** The PO or a recorded PO delegate runs `hb task ready <id> --channel "<their words>" --as <po>`.
4. **Build and integrate.** The coordinator or PO runs `hb task claim <id> --as <actor>` as an allowed implementer, then `hb deliver <id> --as <same-actor> --admission "<instruction and capacity decision>"`. The ID is positional; the actor needs integration authority. Each call starts at most one workflow, on `hb/task/<id>` in its own worktree, and prints the next action. After a stop, rerun it without `--admission` to resume its one recorded attempt; when it answers `admission-required`, rerun it with a fresh `--admission`. Serialize deliveries. Respect pauses; never retry a coordinator-blocked task unchanged.
5. **Accept.** `acceptance-required` returns an evidence packet for a checked remote integration candidate, not owner acceptance or an updated checkout. Run the required operator checks on that exact result. The owner or existing authorized delegate then checks its exact revision and evidence and records `hb task accept <id> --expect-version <version> --expect-verify <receipt> --channel "<decision>" --as <owner>`, refused if either moved. Before operator or release work, fetch the target; fast-forward only a clean checkout on the correct branch whose HEAD is its ancestor, and preserve dirty, diverged or differently checked-out work.

A command that refuses names the missing gate. Supply it and retry. Never work around it by editing receipts, writing `backlog/` or `.harness/` by hand, or taking another route to the same stage. The cases are listed below.

- Paths and plan guide planning; Scope and explicit restrictions bind. Batch new paths with `hb task path-ownership <id> <path...> --json` and stop on blocked or unknown; this is not a reservation.
- A separate claimant, or a case the driver cannot handle, uses hb-delivery's fallback route for a blocked workflow, under actual actors.
- Receipts are under `receipts/<id>/` on `hb/backlog`, and run artifacts under `artifacts/runs/<run-id>/`. Do not edit them; `hb ui` shows nodes.
- Never edit generated paths: `.claude/skills/hb-*`, `.agents/skills/hb-*`, `.archon/workflows/harness`, `.harness/`, `harness.lock.json`. Change the project's own component source and build a release.
- Work by hand only in an emergency the harness cannot handle (a refusal the task itself must fix, a missing workflow, an outage), after `hb task lesson <text> --task <id>` records the block.
- Run `hb doctor` on setup, change or diagnosis; do its agent steps and give its person steps to the person.
- Models: `modelSet` in `harness.json`, or a `workflow-models.yaml` beside it; see "Choosing the model for each step" in `guide.md`.
- Skills: `hb-delivery` for backlog, `hb-testing` for tests, `hb-archon` for workflows, `hb-coordinator` for the coordinator's duties.

## Improving the harness

Use local fixes first; send universal fixes upstream.

**Local route.** In a project task, change its components, workflows, skills or `harness.json` policy and record why. `hb upgrade --bump patch` builds, validates and activates; step by step it is `hb build --bump patch`, `hb validate .harness/build/<release-id>`, `hb install .harness/build/<release-id>` and `hb activate <release-id>`. `hb upgrade --locked --bump patch` can report upToDate for builder-only changes when pins did not change; use the explicit build, validate and install route if a new builder-bound release is needed. Activate only with no workflow run in progress, then run `hb doctor` and a short workflow run.

**Upstream route.** Report what happened, builder version, `release.json` fingerprint and revision, release and run id, receipts, root cause and minimal reproduction. The public repository is not published yet; stop at the report. Once public, make a small issue or pull request following its `CONTRIBUTING` file; omit project workarounds. Show the project's owner the exact text and patch before anything is published; publication needs owner authorization. Record temporary workarounds and remove them when the fix is active.

## When something refuses or blocks

These steps follow this release’s claim baseline. A fresh claim without its own commit moves to the integration head; merging it keeps the baseline. A parent's stage is its earliest child's; its own dependencies do not move it. For a later release, this text says which change it follows.

- **A refused gate.** It names the missing check. Supply it: run it, record its result, or get the requested review, then retry. Do not work around it. Actor: whoever runs the command.
- **A blocked run.** `hb run` exits 1 with `problems` and verdict `blocked`. Repair the cause before you run the workflow again; never relaunch an unchanged coordinator-blocked task. Actor: the run's owner.
- **A failing check your task did not cause.** Record the command, its output and the evidence that the cause lies outside your task, report it to the coordinator and stop: do not edit files outside the task's paths, weaken the test or relaunch unchanged. The coordinator repairs it through a task of its own; then bring the task branch up to date and resume. Actor: the implementer, then the coordinator.
- **An untrusted folder.** Trust the folder: accept Claude Code's "trust this folder" prompt, or trust the project and approve Codex hooks with `/hooks`. Symptoms: `claude: not loaded` in `hb doctor`, `<plugin> not loaded` in `hb validate`. Actor: the person at the machine; an agent cannot accept these.
- **A task branch built on an older release.** `hb run` refuses a branch on an older release and prints its route: (a) If it has no commit of its own, release it with `hb task release <id> --reason "stale harness branch" --as <you>`, the PO approves it with `hb task ready <id> --channel "<the PO's words>" --as <po>`, then claim it again with `hb task claim <id> --as <you>`; the claim moves it to the integration head. (b) With commits of its own, `hb task refresh <id> --as <you>` does it in one step, or by hand merge the integration head into the task branch and push; the merge keeps the claim baseline. (c) If integration lacks the active release, commit and push its activation there first, or bring this checkout to its release. Actor: the claimant, and the PO for the second approval.
- **An integration conflict.** Merge the integration branch's head into the task branch. Resolve only the files that conflict, run the checks, and ask for an independent code recheck of the merged head. The task's VERIFY stage then needs the integration recheck. Conflicts affecting another task go to the coordinator. Actor: the claimant, then the coordinator.
- **A clean merge that still fails a check.** If an independent recheck finds a failing check despite no textual conflict, report it to the coordinator and do not merge any further task until it passes. Actor: the coordinator, with an independent recheck.
- **Stopping a run.** `hb run <workflow> ...` runs in the background and prints its id; `hb run --wait <run-id> --as <actor>` waits and records its result. Interrupting the launcher or wait does not cancel it. Verify the run is yours before `hb run --cancel <run-id>` and check its reported outcome; if uncertain, leave it and report. A forced kill such as `kill -9` leaves the run marked running; the next `hb run` prints the abandon command. Actor: the operator.
- **Abandoning a run left without an owner.** `hb run` says the run is marked running but its owner process has gone, and prints `"<archon>" workflow abandon <run-id>`; hb abandons only a run it has just cancelled itself. Check that the run is yours and its owner is really gone, then run the printed command with the pinned Archon binary. Actor: the run's owner.
- **Activating a release while runs are in flight.** Activation neither stops nor refuses a run: each run is checked against the release it started on. Still wait for the runs to finish before activating to avoid mixing receipts and releases. Actor: the coordinator.
- **A task split into children.** A settled groom's drafts (`rounds/<last>/split/`) become tasks with `hb task split <parent> --run <exact run id> --as <you>`: one ledger write, next ids, `parent_task_id: <parent id>`, placeholders mapped to the `real id`, and the round's `draft` and both `grill` receipts, each REFINING pending `hb task ready`. It refuses, writing nothing, for a run not completed, passed, problem-free, artifacts unlike `run-record.json.outputs`, a run that names another task or whose last round holds no drafts, a parent off `rounds/<last>/round.json.version` or already has children, or an actor not its PO, coordinator or a delegate. Never claim the parent. A parent's stage is its earliest child's; it waits on its children's dependencies, and its own `dependencies` do not move it, so put each dependency on each child that needs it. Actor: the parent's PO or coordinator.
- **A criterion quotes text that later changed.** The PO or recorded PO delegate changes scope with `hb task scope-change <id> --reason "<why>" --as <actor>`, adding `--regrill` to send it back for grilling. Run `hb run harness-groom --task <id> --as <you>` again. Nobody edits a criterion to match new text on their own. Actor: the PO or recorded PO delegate, then the grooming run.
- **Reading a failed run when the shell log is gone.** If `.harness/last-run-<pid>.log` is missing, open the run in `hb ui`. In its artifacts read `run-record.json` (written when the run ends), `provenance.json`, and the node logs the nodes wrote there: `checks.json` and each `check-<name>.log`. Archon's run log is `logs/<run-id>.jsonl` in the project's Archon workspace, and `"<archon>" workflow get <run-id> --json` with the pinned Archon binary shows its status. Actor: whoever is diagnosing the run.
- **A request for paid spend or a new data recipient.** Neither this skill nor the harness grants that authority. Ask the person who owns the project, with context: what the spend or recipient is for, how much or who, and what each answer changes. Do not start a paid heavy run, raise a spend limit, or send data to a new service on your own. Actor: the project's owner.

## Updates

At least once a week run `hb outdated` and check Hornbook builder and base updates by the source procedure. Read release notes, the update delta and changelog; use a tracked normal task and checks; activate after active runs drain. Record date and outcome in task Implementation Notes. Recorded spend and publication or new-recipient authority apply; no automatic global host software updates. The update instructions are in `guide.md`.

## This release

{{map}}

## Where to read more

- `hb guide` prints this skill; `hb task help` lists every backlog command, and `hb` with no arguments the top-level commands.
- `guide.md`: the full user guide, copied unchanged from the builder's `docs/guide.md` source document; its relative links resolve in the harness source repository, not this project.
- For coordinator delivery and recovery, open `hb-delivery` and follow its coordinator playbook link.
