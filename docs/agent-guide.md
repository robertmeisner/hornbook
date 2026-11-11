---
name: hb-guide
description: How to work in a project that uses the dev-harness: this installation's release, components, workflows, checks, hb commands and task roles, improving the harness, and recovery when a gate refuses or a run blocks. Load it before starting work in this project, and again when a command refuses or a run blocks.
---

# Working in a dev-harness project

## Start and updates

Use `hb guide`; the coordinator playbook and update instructions are in `guide.md`.

At least once a week run `hb outdated` and check Hornbook builder and base updates by the source procedure. Read release notes, the update delta and changelog; use a tracked normal task and checks; activate after active runs drain. Record date and outcome in task Implementation Notes. Recorded spend and publication or new-recipient authority apply; no automatic global host software updates.

## This release

{{map}}

## Working in this project

Work uses hb and installed workflows. Work by hand only in an emergency when the harness cannot do it: a named refusal the task itself must fix, a missing workflow, or a provider or tool outage. Before hand work, record the block with `hb task lesson <text> --task <id>`.

Load this skill before you start work and when a command refuses or a run blocks.

Start a coordinator session with `hb brief`. Run `hb doctor` on setup, change or diagnosis; complete agent steps and give person steps to the person. Without a provider, backlog, build, install, activate and checks work locally; provider runs do not.

1. Find work with `hb task next`; read `hb task show <id>` and `hb task status <id>`; check PO, coordinator, implementer and owner delegations. Before READY, refine and obtain an independent native-subagent Grill; use `harness-recheck` for a recheck. Do not simulate a reviewer or start another provider.
2. For the foreground route, the coordinator or PO runs `hb task claim <id> --as <actor>` as an allowed implementer, then runs `hb deliver <id> --as <same-actor>`. The ID is positional; the actor needs integration authority. Serialize deliveries. Rerun after a stop to resume its one recorded attempt. Paths and plan guide planning; Scope and explicit restrictions bind. Batch new paths with `hb task path-ownership <id> <path...> --json`; stop on blocked or unknown. This is not a reservation. Respect pauses; never retry a coordinator-blocked task unchanged.
3. `acceptance-required` returns an evidence packet for a checked remote integration candidate, not owner acceptance or an updated checkout. Verify its exact revision and evidence. Before operator or release work, fetch the target and confirm the candidate; fast-forward only a clean checkout on the correct branch whose HEAD is its ancestor. Preserve dirty, diverged or differently checked-out work. Run required operator checks on the exact result; the owner or existing authorized delegate assesses the returned packet and records a bound `hb task accept` decision with `--expect-version` and `--expect-verify`, refused if either moved. For separate claimants or unsupported cases, use hb-delivery's fallback route for a blocked workflow with hb and the installed workflows, under actual actors on `hb/task/<id>` in its worktree.

4. Read receipts under `receipts/<id>/` on `hb/backlog` and run artifacts under `artifacts/runs/<run-id>/`. Do not edit them; `hb ui` shows nodes.
5. Supply a refusal's missing gate before retrying; Never work around it by editing receipts, writing `backlog/` or `.harness/` by hand, or taking another route to the same stage.
6. Do not edit generated paths: `.claude/skills/hb-*`, `.agents/skills/hb-*`, `.archon/workflows/harness`, `.harness/`, `harness.lock.json`. Change the project's own component source and build a release.
7. Use `hb-delivery` for backlog, `hb-testing` for tests and `hb-archon` for workflows.

## Improving the harness

Use local fixes first; send universal fixes upstream.

**Local route.** In a project task, change its components, workflows, skills or `harness.json` policy and record why. Build with `hb build --bump patch`, check it with `hb validate .harness/build/<release-id>`, and install and activate it with `hb install .harness/build/<release-id>` and `hb activate <release-id>`. `hb upgrade` builds, validates and activates. `hb upgrade --locked --bump patch` can report upToDate for builder-only changes when pins did not change; use the explicit build, validate and install route if a new builder-bound release is needed. Activate only with no workflow run in progress, then run `hb doctor` and a short workflow run.

**Upstream route.** Report what happened, builder version, `release.json` fingerprint and revision, release and run id, receipts, root cause and minimal reproduction. The public repository is not published yet; stop at the report. Once public, make a small issue or pull request following its `CONTRIBUTING` file; omit project workarounds. Show the project's owner the exact text and patch before anything is published; publication needs owner authorization. Record temporary workarounds and remove them when the fix is active.

## When something refuses or blocks

These steps follow this release’s claim baseline. A fresh claim without its own commit moves to the integration head; merging it keeps the baseline. A parent’s stage is its earliest child’s; its own dependencies do not move it. For a later release, this text says which change it follows.

- **An unsafe command.** Choose the safest call; an unsafe command can end, delete or rewrite another’s work. End only processes you started, by their PID; if unsure, leave them and report. Add or remove only your worktree; never prune. Push without force or deletion, delete only your branch with `git branch -d`, and add commits instead of rewriting published history. Before restoring a file, inspect status and staged and unstaged diffs; discard only verified own changes. Remove only exact files you created, without recursion; recursively delete scratch only in a verified task-created `hb-...` folder directly under the system temporary folder. Keep caches and run records unless the owner asks. Do not change global or machine settings, shell profiles, user-level agent settings or install software; say what is needed and ask the person. Prefer read, search and edit tools; use exact paths and PIDs, one risky step per command, host waits instead of sleep chains, and read-only checks before writes. If refused, use the named safer form without retrying or working around it. Actor: whoever runs the command.
- **A refused gate.** It names the missing check. Supply it: run it, record its result, or get the requested review, then retry. Do not work around it. Actor: whoever runs the command.
- **A blocked run.** `hb run` exits 1 with `problems` and verdict `blocked`. Repair the cause before you run the workflow again; never relaunch an unchanged coordinator-blocked task. Actor: the run's owner.
- **An untrusted folder.** Trust the folder: accept Claude Code's "trust this folder" prompt, or trust the project and approve Codex hooks with `/hooks`. Symptoms: `claude: not loaded` in `hb doctor`, `<plugin> not loaded` in `hb validate`. Actor: the person at the machine; an agent cannot accept these.
- **A task branch built on an older release.** `hb run` refuses a branch on an older release and prints its route: (a) If it has no commit of its own, release it with `hb task release <id> --reason "stale harness branch" --as <you>`, the PO approves it with `hb task ready <id> --channel "<the PO's words>" --as <po>`, then claim it again with `hb task claim <id> --as <you>`; the claim moves it to the integration head. (b) With commits of its own, merge the integration head into the task branch and push; the merge keeps the claim baseline. (c) If integration lacks the active release, commit and push its activation there first, or bring this checkout to its release. Actor: the claimant, and the PO for the second approval.
- **An integration conflict.** Merge the integration branch's head into the task branch. Resolve only the files that conflict, run the checks, and ask for an independent code recheck of the merged head. The task's VERIFY stage then needs the integration recheck. Conflicts affecting another task go to the coordinator. Actor: the claimant, then the coordinator.
- **A clean merge that still fails a check.** If an independent recheck finds a failing check despite no textual conflict, report it to the coordinator and do not merge any further task until it passes. Actor: the coordinator, with an independent recheck.
- **Stopping a run.** `hb run <workflow> ...` starts a background run and prints its id; `hb run --wait <run-id> --as <actor>` waits and records its terminal result. Interrupting the launcher or wait does not cancel it. Verify the run is yours before using `hb run --cancel <run-id>` and check its reported outcome; if uncertain, leave it alone and report. A forced kill such as `kill -9` leaves the run marked running; the next `hb run` prints the abandon command. Actor: the operator.
- **Abandoning a run left without an owner.** `hb run` says the run is marked running but its owner process has gone, and prints `"<archon>" workflow abandon <run-id>`. hb abandons only a run it has just cancelled itself; for this run it prints the command and leaves the run alone. Check that the run is yours and its owner is really gone, then run the printed command with the pinned Archon binary. Actor: the run's owner.
- **Activating a release while runs are in flight.** Activation neither stops nor refuses a run: each run is checked against the release it started on. Still wait for the runs to finish before activating to avoid mixing receipts and releases. Actor: the coordinator.
- **A task split into children.** A settled groom's drafts (`rounds/<last>/split/`) become tasks with `hb task split <parent> --run <exact run id> --as <you>`: one ledger write, next ids, `parent_task_id: <parent id>`, placeholders mapped to the `real id`, and the round's `draft` and both `grill` receipts, each REFINING pending `hb task ready`. It refuses, writing nothing, for a run not completed, passed, problem-free, artifacts unlike `run-record.json.outputs`, a run that names another task or whose last round holds no drafts, a parent off `rounds/<last>/round.json.version` or already has children, or an actor not its PO, coordinator or a delegate. Never claim the parent. A parent's stage is its earliest child's; it waits on its children's dependencies, and its own `dependencies` do not move it, so put each dependency on each child that needs it. Actor: the parent's PO or coordinator.
- **A criterion quotes text that later changed.** The PO or recorded PO delegate changes scope with `hb task scope-change <id> --reason "<why>" --as <actor>`, adding `--regrill` to send it back for grilling. Run `hb run harness-groom --task <id> --as <you>` again. Nobody edits a criterion to match new text on their own. Actor: the PO or recorded PO delegate, then the grooming run.
- **Reading a failed run when the shell log is gone.** If `.harness/last-run-<pid>.log` is missing, open the run in `hb ui`. In its artifacts read `run-record.json` (written when the run ends), `provenance.json`, and the node logs the nodes wrote there: `checks.json` and each `check-<name>.log`. Archon's run log is `logs/<run-id>.jsonl` in the project's Archon workspace, and `"<archon>" workflow get <run-id> --json` with the pinned Archon binary shows its status. Actor: whoever is diagnosing the run.
- **A request for paid spend or a new data recipient.** Neither this skill nor the harness grants that authority. Ask the person who owns the project, with context: what the spend or recipient is for, how much or who, and what each answer changes. Do not start a paid heavy run, raise a spend limit, or send data to a new service on your own. Actor: the project's owner.

## Where to read more

- `guide.md`: the full user guide, copied unchanged from the builder's `docs/guide.md` source document; its relative links resolve in the harness source repository, not this project.
- `hb-delivery`: taking, refining, implementing, reviewing, verifying and accepting a task.
- `hb-testing`: writing fast, focused tests.
- `hb-archon`: creating, changing and validating workflows.
- `hb-coordinator`: the coordinator's duties; for coordinating sessions only.
- `hb task help` lists every backlog command, and `hb` with no arguments prints the top-level commands.

Open `hb-delivery` and follow its coordinator playbook link.
