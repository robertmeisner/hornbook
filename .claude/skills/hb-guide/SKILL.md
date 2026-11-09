---
name: hb-guide
description: How to work in a project that uses the dev-harness. Gives this installation's release, components, workflows, checks, hb commands and task roles, how to improve the harness, and the recovery steps when a gate refuses or a run blocks. Load it before starting any work in this project, and again when a command refuses or a run blocks.
---

# Working in a dev-harness project

The map describes this release; `guide.md` is the full user guide.

## This release

- Release: `hornbook-0.12.82`.
- Lock fingerprint: `847993946439c969d2213547af16883c40e289c3d18ef4838eaf6b3d9644ffca`.
- Builder version: `0.8.0`. `release.json` field `builder` holds the builder's fingerprint and revision.

### Components

- `archon`: tool, version 0.13.2, enabled.
- `rtk`: tool, version 1.1.0, enabled.
- `ponytail`: plugin, version 5.3.3, enabled.
- `egm`: plugin, version 0.1.1, enabled.
- `ds`: skills, version d4f1ebe72e83, enabled.
- `shunt`: plugin, version aa252eb21df5, disabled.
- `core`: plugin, version local-002a1814a78a, enabled.
- `read-guard`: plugin, version local-672e9871c072, enabled.
- `policy`: policy, version local-49212eef2086, enabled.
- `backlog`: backlog, version local-55610ec8fb8c, enabled.
- `delivery`: plugin, version local-e9ab2aec281c, enabled.
- `workflows`: workflows, version local-00ab3f4c093c, enabled.

### Workflows

- `harness-adjudicate`: Propose dispositions for one task's open blocker and should findings. A fresh-context node weighs each finding against its evidence and proposes accepted, rejected or deferred with a reason. The proposal is not a decision; the coordinator inspects it with hb run --check and confirms its sha256 with --digest. Message is "<task id> <task|code>", for example "DH-3 code"; hb run --task sets it.
  Gates: `provenance`, `final-gate`. Run: `hb run harness-adjudicate`.
- `harness-groom`: Refine one backlog task. A context-holding drafter writes the task, fresh-context reviewers grill it in parallel, a synthesizer merges the findings, and the cycle repeats until nothing material remains or the limit is hit. Afterwards the coordinator adjudicates and the PO decides with hb task ready. Message is the task id, for example "DH-3".
  Gates: `provenance`, `final-gate`. Run: `hb run harness-groom`.
- `harness-integrate`: Merges a reviewed task branch into the pinned integration target in an isolated worktree, without any model. The run only prepares and gates the candidate; hb run checks it again on the host, updates the target and records the verify receipt.
  Gates: `provenance`, `candidate`, `final-gate`. Run: `hb run harness-integrate`.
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
hb <command> [--project dir]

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
  report [--since <iso>] [--now <iso>] [--json]
                                        the status panel: what needs you, what finished, active runs and claims,
                                        what is ready and the numbers; read only
  clean [--yes] [--json]                list merged run and task branches and finished run worktrees;
                                        --yes removes them; run records and logs are always kept
  tools                                 install pinned tools for the active release
  sync                                  tools plus machine-local entries, for a fresh clone
  component add <id> <kind> (--git owner/repo | --local path) [--path sub]
  component remove|enable|disable <id>
  component set <id> <key> <json>
  deliver <task> --as host:name         run a claimed task through host integration; owner acceptance follows
  run <workflow> [message] [--task ID --as host:name] [--branch b] [--no-worktree] [--detach]
                                        starts in the background and prints its run id (--detach is optional)
  run --cancel <run-id>                cancel a supervised run and confirm its outcome
  run --wait <run-id> --as host:name    wait until the run pauses or ends, then record its receipts
  run --check <run-id> --as host:name   re-check a paused or finished run and record its receipts;
                                        a run still going is reported as running and nothing is recorded
  run harness-adjudicate --task ID [--subject task|code] --as host:name
                                        propose dispositions for open findings; records nothing
  run --check <run-id> --as host:name [--digest sha256]
                                        adjudication: print the proposal; with --digest, confirm it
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
  runs report [--days <n>] [--end <date>] [--json]
                                        report past runs by UTC day and workflow
  guide                                 print the hb-guide skill for the active release
  ui [--port n]                         open Archon's Web UI server
  task <command> ...                    backlog commands; hb task help lists them
  brief [--json] [--no-fetch] [--now <iso>]
                                        the current state and next steps; read only
  version
```

## Working in this project

Load this skill before you start work and again when a command refuses or a run blocks.

Start a coordinator session with `hb brief`. Run `hb doctor` on setup, change or diagnosis; complete agent steps and give person steps to the person. A missing provider leaves local backlog, build, install, activate and checks available, but blocks provider runs.

1. Find work with `hb task next`; read `hb task show <id>` and `hb task status <id>`; check PO, coordinator, implementer and owner delegations. Before READY, refine and obtain independent native-subagent Grill/recheck under the managed-delivery default; do not simulate a reviewer or start another provider.
2. For the foreground route, the coordinator or PO runs `hb task claim <id> --as <actor>` as an allowed implementer, then runs `hb deliver <id> --as <same-actor>`. The ID is positional. The actor needs integration authority. Serialize deliveries. Paths and plan guide planning; Scope and explicit restrictions bind. Batch new paths with `hb task path-ownership <id> <path...> --json`; stop on blocked or unknown. This is not a reservation. Respect pauses; never retry a coordinator-blocked task unchanged.
3. `acceptance-required` names a checked remote integration candidate, not owner acceptance or an updated checkout. Verify its exact revision and evidence. Before operator or release work, fetch the target and confirm the candidate; fast-forward only a clean checkout on the correct branch whose HEAD is its ancestor. Preserve dirty, diverged or differently checked-out work. Run required operator checks on the exact result; the owner or existing authorized delegate records their explicit accept or reject decision. For separate claimants or unsupported cases, use hb-delivery's advanced manual workflows under the actual actors on `hb/task/<id>` in its worktree.

4. Read, do not edit, receipts under `receipts/<id>/` on `hb/backlog` (seen as `backlog/`) and run artifacts under `artifacts/runs/<run-id>/`. `hb ui` shows nodes.
5. Supply a refusal's missing gate before retrying; Never work around it by editing receipts, writing `backlog/` or `.harness/` by hand, or taking another route to the same stage.
6. Do not edit generated paths: `.claude/skills/hb-*`, `.agents/skills/hb-*`, `.archon/workflows/harness`, `.harness/`, `harness.lock.json`. Change the project's own component source and build a release.
7. Use `hb-delivery` for backlog, `hb-testing` for tests, `hb-archon` for workflows.

## Improving the harness

Use the local route first; use upstream when the fix belongs in the harness for every project.

**Local route.** Through a normal project task, change the project's own components, workflows, skills or `harness.json` policy and record the reasoning. Build with `hb build --bump patch`, check it with `hb validate .harness/build/<release-id>`, and install and activate it with `hb install .harness/build/<release-id>` and `hb activate <release-id>`. `hb upgrade` does the build, validation and activation in one step. `hb upgrade --locked --bump patch` can report upToDate for builder-only changes when pins did not change; use the explicit build, validate and install route if a new builder-bound release is needed. Activate only with no workflow run in progress, then run `hb doctor` and a short workflow run.

**Upstream route.** Cite the builder version from the map and its fingerprint and revision from the `release.json` field `builder`. The public repository is not published yet; stop at the report until it is:
- Report what happened, the refused command or blocked run, release id, run id and receipts, and the fix, its upstream root cause and a minimal reproduction.
- Once public, open a small GitHub issue or pull request following its `CONTRIBUTING` file; omit this project's workarounds.
- Show the project's owner the exact text and patch before anything is published under their account. Publishing is their decision.
- A temporary workaround in the project's components may bridge the gap; mark it temporary in task notes and remove it when a release with the fix is active.

## When something refuses or blocks

These steps follow the claim baseline of the release this guide was built from. A fresh claim of a branch without its own commit moves it to the integration head; merging that head keeps the old claim baseline. A parent's stage is its earliest child's; its own dependencies do not move it. If a later release changes a step, this text keeps the baseline and says which change it follows.

- **An unsafe command.** Try not to run unsafe commands as a rule in harness. Choose the safest call that does the job, so no permission prompt, sandbox refusal or permission judge stops a run or session. An unsafe command can end, delete or rewrite something the agent did not create in this task. End only processes you started, by their PID; if unsure, leave them and report. Add or remove only your worktree; never prune. Push without force or deletion, delete only your branch with `git branch -d`, and add commits instead of rewriting published history. Before restoring a named file, inspect status and staged and unstaged diffs; discard only changes verified as yours in this task. If uncertain, leave it and report. Remove exact files you created, one at a time without recursion. Keep scratch in an `hb-...` folder directly under the system temporary folder; delete recursively only inside it after verifying it was created for this task. If uncertain, leave it and report. Keep caches and run records unless the owner asks. Do not change global or machine settings, shell profiles, user-level agent settings or install software; say what is needed and ask the person. Prefer dedicated read, search and edit tools to shell; use exact paths and PIDs, not patterns. Use one risky step per command: a chain is judged by its riskiest part. Use host wait or background facilities, not sleep chains; check read-only before writes. If refused, use the named safer form without retrying or working around it. Actor: whoever runs the command.
- **A refused gate.** The message names the missing check. Supply it: run it, record its result, or get the requested review, then retry. Do not work around it. Actor: whoever runs the command.
- **A blocked run.** `hb run` exits 1 with `problems` and verdict `blocked`. Inspect the run and repair its cause before you run the workflow again; never relaunch an unchanged coordinator-blocked task. Actor: the run's owner.
- **An untrusted folder.** Trust the folder: accept Claude Code's "trust this folder" prompt, or trust the project and approve Codex hooks with `/hooks`. Symptoms: `claude: not loaded` in `hb doctor`, `<plugin> not loaded` in `hb validate`. Actor: the person at the machine; an agent cannot accept these.
- **A task branch built on an older release.** `hb run` refuses a branch on an older release and prints its route: (a) If it has no commit of its own, release it with `hb task release <id> --reason "stale harness branch" --as <you>`, the PO approves it with `hb task ready <id> --channel "<the PO's words>" --as <po>`, then claim it again with `hb task claim <id> --as <you>`; the claim moves it to the integration head. (b) With commits of its own, merge the integration head into the task branch and push; the merge keeps the claim baseline. (c) If integration lacks the active release, commit and push its activation there first, or bring this checkout to its release. Actor: the claimant, and the PO for the second approval.
- **An integration conflict.** Merge the integration branch's head into the task branch. Resolve only the files that conflict, run the checks, and ask for an independent code recheck of the merged head. The task's VERIFY stage then needs the integration recheck. Conflicts affecting another task go to the coordinator. Actor: the claimant, then the coordinator.
- **A clean merge that still fails a check.** If an independent recheck finds a failing check despite no textual conflict, report its output to the coordinator and do not merge any further task until it passes. Actor: the coordinator, with an independent recheck.
- **Stopping a run.** `hb run <workflow> ...` starts a background run and prints its id; `hb run --wait <run-id> --as <actor>` waits and records its terminal result. Interrupting the launcher or wait does not cancel it. Verify the run is yours before using `hb run --cancel <run-id>` and check its reported outcome; if uncertain, leave it alone and report. A forced kill such as `kill -9` leaves the run marked running; the next `hb run` prints the abandon command. Actor: the operator.
- **Abandoning a run left without an owner.** `hb run` says the run is marked running but its owner process has gone, and prints `"<archon>" workflow abandon <run-id>`. hb abandons only a run it has just cancelled itself; for this run it prints the command and leaves the run alone. Check that the run is yours and that its owner is really gone, then run the printed command with the pinned Archon binary. Actor: the run's owner.
- **Activating a release while runs are in flight.** Activation neither stops nor refuses a run: each run is checked against the release it started on. Still wait for the runs to finish before activating, to avoid mixing receipts and releases. Actor: the coordinator.
- **A task split into children.** A grooming run that splits a task leaves its drafts under `rounds/<n>/split/` in its artifacts. For each draft, the coordinator runs `hb task new "<draft title>" --as <you>`, copies every section and field of the draft into the child except `id` and `status`, adds `parent_task_id: <parent id>` to its front matter, and saves it with `hb task save <child id> --as <you>`. Then it runs `hb run harness-groom --task <child id> --as <you>` on each child. Never claim the parent for implementation. A parent's stage is its earliest child's and its own `dependencies` do not move it, so the parent waits on its children's dependencies: put each dependency on each child that needs it. Actor: the coordinator.
- **A criterion quotes text that later changed.** The PO or recorded PO delegate changes scope with `hb task scope-change <id> --reason "<why>" --as <actor>`, adding `--regrill` to send it back for grilling. Run `hb run harness-groom --task <id> --as <you>` again. Nobody edits a criterion to match new text on their own. Actor: the PO or recorded PO delegate, then the grooming run.
- **Reading a failed run when the shell log is gone.** If `.harness/last-run-<pid>.log` is missing, open the run in `hb ui`. In its artifacts read `run-record.json` (written when the run ends), `provenance.json`, and the node logs the nodes wrote there: `checks.json` and each `check-<name>.log`. Archon's run log is `logs/<run-id>.jsonl` in the project's Archon workspace, and `"<archon>" workflow get <run-id> --json` with the pinned Archon binary shows its status. Actor: whoever is diagnosing the run.
- **A request for paid spend or a new data recipient.** Neither this skill nor the harness grants that authority. Ask the person who owns the project, with context: what the spend or recipient is for, how much or who, and what each answer changes. Do not start a paid heavy run, raise a spend limit, or send data to a new service on your own. Actor: the project's owner.

## Where to read more

- `guide.md`: the full user guide, copied unchanged from the builder's `docs/guide.md` source document; its relative links resolve in the harness source repository, not this project.
- `hb-delivery`: taking, refining, implementing, reviewing, verifying and accepting a task.
- `hb-testing`: writing fast, focused tests.
- `hb-archon`: creating, changing and validating workflows.
- `hb task help` lists every backlog command, and `hb` with no arguments prints the top-level commands.
