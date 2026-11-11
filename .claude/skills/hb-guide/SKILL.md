---
name: hb-guide
description: How to work in a project that uses the dev-harness. Covers a task's route from idea to done, this installation's release, workflows, checks, hb commands and roles, and recovery. Load it before starting work in this project, and again when a command refuses or a run blocks.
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

A command that refuses names the missing gate. Supply it and retry. Never work around it by editing receipts, writing `backlog/` or `.harness/` by hand, or taking another route to the same stage.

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

**Local route.** In a project task, change its components, workflows, skills or `harness.json` policy and record why. `hb upgrade --bump patch` builds, validates and activates; step by step it is `hb build --bump patch`, `hb validate .harness/build/<release-id>`, `hb install .harness/build/<release-id>` and `hb activate <release-id>`. `hb upgrade --locked --bump patch` can report upToDate for a builder-only change; then take the step-by-step route. Activate only with no workflow run in progress, then run `hb doctor` and a short workflow run.

**Upstream route.** Report what happened, builder version, `release.json` fingerprint and revision, release and run id, receipts, root cause and minimal reproduction. The public repository is not published yet; stop at the report. Once public, make a small issue or pull request following its `CONTRIBUTING` file; omit project workarounds. Show the project's owner the exact text and patch before anything is published; publication needs owner authorization. Record temporary workarounds and remove them when the fix is active.

## When something refuses or blocks

These steps follow this release’s claim baseline. A fresh claim without its own commit moves to the integration head; merging it keeps the baseline. A parent's stage is its earliest child's. For a later release, this text says which change it follows.

- **A refused gate.** It names the missing check. Supply it: run it, record its result, or get the requested review, then retry. Do not work around it. Actor: whoever runs the command.
- **A blocked run.** `hb run` exits 1 with `problems` and verdict `blocked`. Repair the cause before you run the workflow again; never relaunch an unchanged coordinator-blocked task. Actor: the run's owner.
- **A failing check your task did not cause.** Record the command, its output and why the cause lies outside your task, report it to the coordinator and stop: do not edit files outside the task's paths, weaken the test or relaunch unchanged. The coordinator repairs it through a task of its own; then bring the task branch up to date and resume. Actor: the implementer, then the coordinator.
- **An untrusted folder.** Trust the folder: accept Claude Code's "trust this folder" prompt, or trust the project and approve Codex hooks with `/hooks`. Symptoms: `claude: not loaded` in `hb doctor`, `<plugin> not loaded` in `hb validate`. Actor: the person at the machine; an agent cannot accept these.
- **A task branch built on an older release.** `hb run` refuses a branch on an older release and prints its route: (a) If it has no commit of its own, release it with `hb task release <id> --reason "stale harness branch" --as <you>`, the PO approves it with `hb task ready <id> --channel "<the PO's words>" --as <po>`, then claim it again with `hb task claim <id> --as <you>`; the claim moves it to the integration head. (b) With commits of its own, `hb task refresh <id> --as <you>` does it in one step, or by hand merge the integration head into the task branch and push; the merge keeps the claim baseline. (c) If integration lacks the active release, commit and push its activation there first, or bring this checkout to its release. Actor: the claimant, and the PO for the second approval.
- **An integration conflict.** Merge the integration branch's head into the task branch. Resolve only the files that conflict, run the checks, and ask for an independent code recheck of the merged head. The task's VERIFY stage then needs the integration recheck. Conflicts affecting another task go to the coordinator. Actor: the claimant, then the coordinator.
- **A clean merge that still fails a check.** If an independent recheck finds a failing check despite no textual conflict, report it to the coordinator and do not merge any further task until it passes. Actor: the coordinator, with an independent recheck.
- **Stopping a run.** `hb run <workflow> ...` runs in the background and prints its id; `hb run --wait <run-id> --as <actor>` waits and records its result. Interrupting the launcher or wait does not cancel it. Verify the run is yours before `hb run --cancel <run-id>` and check its reported outcome; if uncertain, leave it and report. A forced kill such as `kill -9` leaves the run marked running; the next `hb run` prints the abandon command. Actor: the operator.
- **Abandoning a run left without an owner.** `hb run` says the run is marked running but its owner process has gone, and prints `"<archon>" workflow abandon <run-id>`; hb abandons only a run it has just cancelled itself. Check that the run is yours and its owner is really gone, then run the printed command with the pinned Archon binary. Actor: the run's owner.
- **Activating a release while runs are in flight.** Activation neither stops nor refuses a run: each run is checked against the release it started on. Still wait for the runs first, so receipts and releases do not mix. Actor: the coordinator.
- **A task split into children.** A settled groom's drafts (`rounds/<last>/split/`) become tasks with `hb task split <parent> --run <exact run id> --as <you>`: one ledger write, next ids, `parent_task_id: <parent id>`, placeholders mapped to the `real id`, and the round's `draft` and both `grill` receipts, each REFINING pending `hb task ready`. It refuses, writing nothing, for a run not completed, passed, problem-free, artifacts unlike `run-record.json.outputs`, a run that names another task or whose last round holds no drafts, a parent off `rounds/<last>/round.json.version` or already has children, or an actor not its PO, coordinator or a delegate. Never claim the parent; it waits on its children's dependencies, and its own `dependencies` do not move it, so put each dependency on each child that needs it. Actor: the parent's PO or coordinator.
- **A criterion quotes text that later changed.** The PO or recorded PO delegate changes scope with `hb task scope-change <id> --reason "<why>" --as <actor>`, adding `--regrill` to send it back for grilling. Run `hb run harness-groom --task <id> --as <you>` again. Nobody edits a criterion to match new text on their own. Actor: the PO or recorded PO delegate, then the grooming run.
- **Reading a failed run when the shell log is gone.** If `.harness/last-run-<pid>.log` is missing, open the run in `hb ui`. In its artifacts read `run-record.json`, `provenance.json`, and the node logs the nodes wrote there: `checks.json` and each `check-<name>.log`. Archon's run log is `logs/<run-id>.jsonl` in the project's Archon workspace, and `"<archon>" workflow get <run-id> --json` with the pinned Archon binary shows its status. Actor: whoever is diagnosing the run.
- **A request for paid spend or a new data recipient.** Neither this skill nor the harness grants that authority. Ask the person who owns the project, with context: what the spend or recipient is for, how much or who, and what each answer changes. Do not start a paid heavy run, raise a spend limit, or send data to a new service on your own. Actor: the project's owner.

## Updates

At least once a week run `hb outdated` and check Hornbook builder and base updates by the source procedure. Read release notes, the update delta and changelog; use a tracked normal task and checks; activate after active runs drain. Record date and outcome in task Implementation Notes. Recorded spend and publication or new-recipient authority apply; no automatic global host software updates. The update instructions are in `guide.md`.

## This release

- Release: `hornbook-0.12.110`.
- Lock fingerprint: `29ba0c8a2436b3d78a4beae242e9763457368727633114d0aeeaedf549dc919f`.
- Builder version: `0.8.0`. `release.json` field `builder` holds the builder's fingerprint and revision.

### Components

- `archon`: tool, version 0.14.0, enabled.
- `rtk`: tool, version 1.1.0, enabled.
- `ponytail`: plugin, version 5.3.3, enabled.
- `egm`: plugin, version 0.1.1, enabled.
- `ds`: skills, version d4f1ebe72e83, enabled.
- `shunt`: plugin, version aa252eb21df5, disabled.
- `core`: plugin, version local-002a1814a78a, enabled.
- `read-guard`: plugin, version local-672e9871c072, enabled.
- `shell-guard`: plugin, version local-48ccaefb3070, disabled.
- `policy`: policy, version local-608b9b4b0007, enabled.
- `backlog`: backlog, version local-42111edecdb1, enabled.
- `delivery`: plugin, version local-9b96197612e6, enabled.
- `workflows`: workflows, version local-c087037b65cf, enabled.

### Workflows

- `harness-adjudicate`: Propose dispositions for one task's open findings selected for adjudication. A fresh-context node weighs each finding against its evidence and proposes accepted, rejected or deferred with a reason. The proposal is not a decision; the coordinator inspects it with hb run --check and confirms its sha256 with --digest. Message is "<task id> <task|code>", for example "DH-3 code"; hb run --task sets it.
  Gates: `provenance`, `final-gate`. Run: `hb run harness-adjudicate`.
- `harness-groom`: Draft and review in rounds; adjudicate, then PO decides READY. Message is the task ID, e.g. "DH-3".
  Gates: `provenance`, `baseline-check`, `split-state`, `integrity`, `final-gate`. Run: `hb run harness-groom`.
- `harness-integrate`: Merges a reviewed task branch into the pinned integration target in an isolated worktree, without any model. The run only prepares and gates the candidate; hb run checks it again on the host, updates the target and records the verify receipt.
  Gates: `provenance`, `candidate`, `final-gate`. Run: `hb run harness-integrate`.
- `harness-recheck`: Recheck one task version or one code commit with a fresh, read-only reviewer. The reviewer reads the whole task or change, marks each selected finding it still finds unresolved, and proposes any new blocker or should finding. It records nothing; the coordinator inspects the proposal with hb run --check and confirms its sha256 with --digest, and hb records one recheck receipt. Message is "<task id> <task|code> <version|commit>", for example "DH-3 code <commit>"; hb run sets it.
  Gates: `provenance`, `final-gate`. Run: `hb run harness-recheck`.
- `harness-selftest`: Proves the harness gates without any model. A message containing FAIL fails the required check; a message containing REJECT fails the verdict gate. Either must block every later stage.
  Gates: `provenance`, `required-check`, `verdict-gate`, `final-gate`. Run: `hb run harness-selftest`.
- `harness-task`: Implement the approved task, check, then review, fix and re-review in a bounded loop, final gate. Use for substantive repository changes; not for questions.
  Gates: `provenance`, `verify`, `final-gate`. Run: `hb run harness-task`.

### Project checks

- `test`: `npm test`

### Backlog and task roles

- The task prefix lives in `backlog/config.yml` on the `hb/backlog` ledger. Read it with `git show hb/backlog:config.yml`; in a project with no ledger yet, run `hb task init`. The prefix is not copied here, because it can change without a new release.
- The four roles, each named by a person or agent such as `human:pat` or `claude:coordinator`:
  - `po`: the product owner. Decides what the task is, approves it as READY with `hb task ready`, and changes its scope only with `hb task scope-change`.
  - `owner`: accepts or rejects the finished result with `hb task accept` or `hb task reject`. Often the same person as the PO.
  - `coordinator`: moves the task along: adjudicates review findings, integrates the task branch, verifies the integrated result and records delegations.
  - `implementer`: builds the task: claims it with `hb task claim` or `hb task next`, works on its branch and releases it with `hb task release` when it cannot finish.

### Commands

Every top-level `hb` command, as this release prints its usage:

```text
hb <command> [--project dir] [--help]

  init [--local-remote]                 write harness.json for this project
  apply                                 install and configure the complete harness
  build [--bump patch|minor|major]      build a candidate release; activates nothing
  upgrade [component...] [--locked] [--bump patch|minor|major] [--no-activate]
    update pins, build, validate, activate; one step
  update [component...]                 re-resolve remote versions and show the diff
  diff <release-a> <release-b> [--json] compare two releases
  validate <release-dir>                check a candidate in a disposable project
  install <release-dir> [--no-activate] add a release to the project
  activate <release-id> [--force]       make an installed release active
  rollback [--to <release-id>]          return to the previous release
  uninstall                             remove harness-owned content
  doctor [--json]                       report components, drift and blockers
  outdated [--json]                     check pinned components against newest upstream
  report [--since <iso>] [--now <iso>] [--json]
    the status panel: what needs you, what finished, active runs and claims,
    what is ready and the numbers; read only
  clean [--yes] [--json]                list merged run branches and finished run worktrees; --yes removes
    them; task branches and run records and logs are always kept
  tools                                 install pinned tools for the active release
  sync                                  tools plus machine-local entries, for a fresh clone
  component add <id> <kind> (--git owner/repo | --local path) [--path sub]
  component remove|enable|disable <id>
  component set <id> <key> <json>
  host import [--path source] [--check run-id]  retain the recorded local host
  deliver <task> --as host:name [--admission text]  resume or start delivery
  pump --as host:name [--builds N] [--grooms M] [--once] [--cycles K]  keep build and groom places full
  run <workflow> [message] [--task ID --as host:name] [--branch b] [--no-worktree] [--detach]
    starts in the background and prints its run id (--detach is optional)
  run <workflow> --preflight [--task ID --as host:name]
    report requirements, estimate and worktree; starts nothing
  run --cancel <run-id>                cancel a supervised run and confirm its outcome
  run --resume <run-id> --as host:name  continue a failed harness-task run in place through
    Archon's resume, keeping its worktree, uncommitted files, release and claim
  run --adopt <run-id> --as host:name   adopt an ownerless terminal harness-task run into a new
    Archon run on the same worktree; the original run stays as it was
  run --wait <run-id> --as host:name    wait until the run pauses or ends, then record its receipts
  run --check <run-id> --as host:name   re-check a paused or finished run and record its receipts;
    a run still going is reported as running and nothing is recorded; an adopted run
    reports its continuation
  run harness-adjudicate|harness-recheck --task ID [--subject task|code] [--head SHA] --as host:name
    propose dispositions or a recheck; records nothing
  run --check <run-id> --as host:name [--digest sha256]
    adjudication or recheck: print the proposal; with --digest, confirm it
  run --recover-launch <launch-id> --as host:name
    bind an interrupted integration launch to its unique matching run
  run harness-integrate --task ID --as host:name
    merge a VERIFY task in a worktree; the host checks it, updates
    the integration branch and records the verify receipt. Only the
    task's coordinator or PO may launch and finish it
  run --check <run-id> --as host:name [--reconcile | --close]
    integration: finish or retry; --reconcile settles, once, an update
    this clone pushed but the run cannot prove. The candidate is kept
    at refs/hb/integrate/<run>; --close, by the launch actor, ends a run
    that has not pushed, so the task can be launched again. See
    docs/workflows.md for the recovery
  lane prep <task>... | check | land --as host:name | status [--json] | drop
    integrate several VERIFY tasks as one batch: prep merges them in order on a
    temporary worktree (long prose lines word by word), check runs the release's
    checks once on the batch head, land pushes it and records one verify receipt
    per task. Only the coordinator or PO of every task may land; no task is accepted
    and no recheck is recorded: a reviewer records the recheck of a changed merge
  runs report [--days <n>] [--end <date>] [--json]
    report past runs by UTC day and workflow
  guide                                 print the hb-guide skill for the active release
  ui [--port n]                         open Archon's Web UI server
  task <command> ...                    backlog commands; hb task help lists them
  brief [--json] [--no-fetch] [--now <iso>]
    the current state and next steps; read only
  version, --version
```

## Where to read more

- `hb guide` prints this skill; `hb task help` lists every backlog command, and `hb` with no arguments the top-level commands.
- `guide.md`: the full user guide, copied unchanged from the builder's `docs/guide.md` source document; its relative links resolve in the harness source repository, not this project.
- For coordinator delivery and recovery, open `hb-delivery` and follow its coordinator playbook link.
