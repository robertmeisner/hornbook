---
name: hb-guide
description: How to work in a dev-harness project. Covers task delivery, release, workflows, checks, commands, roles and recovery. Load before work and after a refusal or blocked run.
---

# Working in a dev-harness project

## Working in this project

Load this skill before you start work and after a command refuses or a run blocks. After an update or lost context, `hb start --as <you>` shows your role and next step. After activation, use `hb guide`.

Words: the *ledger* is `hb/backlog`, holding tasks and their *receipts* (step records); a *gate* is a stage prerequisite; a *claim* holds a task for its builder; the *PO* approves READY; the *owner* accepts the result.

| Role | Decides | Who may hold it |
| --- | --- | --- |
| product owner (po) | decides what is built: approves READY, declines a version, changes scope, closes what will not be done | by default the agent that set the harness up; a person can take it back |
| owner | accepts or rejects the integrated result | a person, an agent a person names, or the owner's delegate |
| coordinator | refines tasks, weighs findings, integrates | by default the agent that set the harness up; or an agent or a person the project names |
| implementer | claims and builds | the actors the task names, or pool:agents for any agent |

By default the agent that sets the harness up is the coordinator and the product owner, and a person is the owner. An agent becomes the owner only when a person says so, recorded with their words. One actor may hold several roles: by default one agent coordinates, approves READY and builds, and a person accepts. Whatever the roles, these stay apart: a task text is grilled by someone other than its drafter; a review or recheck by whoever built the change does not count; acceptance is the owner's decision, or a delegate the owner recorded; and a fast-lane diff is attested only by the coordinator or PO after a review by someone who did not build it.

Every write names you with `--as <host>:<name>`, the name the task's `coordinator`, `po`, `owner` or `implementer` field gives your role. Names: a person is human:<name>; an agent is <host>:<name>, its host its own program (claude, codex) and its name given by the person or the project (a pool builder's name by whoever starts it); never pick your own name or role. A person changes any role with one command, as themselves and in their own words: hb task role-default po=<value> coordinator=<value> implementer=<value> --channel "<their words and where>" --as human:<name>; the owner changes hands only by the owner's own command or words, and a person who takes the product owner role back gets every task created after it, while approvals already given stay as they were. An agent never runs a command under a person's name, never invents a person's words and never names an owner the person did not state: it records the roles of the first setup for itself, once the owner a person names, and an agent as owner whenever a person says so, each with that person's words, under its own name. A recorded delegate acts for the person under its own name, with its delegation, never under the person's. While no owner is named, the coordinator asks the person "Under what name do you accept the work?" and records the answer once, with their words, under its own name: `hb task role-default owner=human:<name> --channel "<their words and where>" --as <you>`; `hb start` prints it. Until then everything up to acceptance goes on, and acceptance waits for the owner.

1. **Look.** A coordinating session or one a person works with starts with `hb brief --as <you>`: the whole state, your role here and your next step; `hb start --as <you>` puts the goal, your roles and your next command on one screen. A bounded step (workflow step, subagent, reviewer) runs neither. `hb task next` proposes work; `hb task show <id>` and `hb task status <id>` give the task, its roles and stage, and what its next gate needs. With no task yet: write the project's goal at the head of `docs/goals.md`, `hb task new "<title>" --as <you>`, `hb task goal-fit <id> yes "<the goals it serves>" --as <you>`, then the groom (step 2).
2. **Refine.** `hb deliver <id> --as <you>` on an unclaimed task runs one `hornbook-groom`, waits, records it, stops at `approval-required`: the groomed sections and the step 3 command (`hb task goal-fit` first if `goalFit` is `required`). Do not simulate a reviewer or start another provider.
3. **Approve.** The PO or a recorded PO delegate runs `hb task ready <id> --channel "<their words and where they said them>" --as <you>`, under its own name.
4. **Build and integrate.** The coordinator or PO, as an allowed implementer, runs `hb deliver <id> --as <actor>`. Admission defaults to auto: it checks capacity below `parallel.max`; an authorized owner can require a typed instruction and capacity decision with `hb task set admission declared --channel "<why>" --as <owner>`. It claims a READY task nobody holds first. The ID is positional; the actor needs integration authority. Each call starts at most one workflow in declared mode (two under auto), on `hb/task/<id>` in its own worktree, and prints the next action. After a stop, rerun without `--admission` to resume; on `admission-required`, rerun with a fresh one. With open findings the call weighs them: read the proposal in `confirmation-required`, then run the `--digest` command shown. Run one delivery at a time. Respect pauses; never retry a coordinator-blocked task unchanged. Any other claimant runs `hb run hornbook-task --task <id> --as <you>`, then `hb run --wait <run-id> --as <you>`.
5. **Accept.** `acceptance-required` returns an evidence packet for a checked remote integration candidate, not owner acceptance or an updated checkout. Run the checks the task's Acceptance Criteria and Definition of Done name on that exact result. The owner or existing authorized delegate then checks its exact revision and evidence and records `hb task accept <id> --expect-version <version> --expect-verify <receipt> --channel "<decision>" --as <you>` under its own name, refused if either moved. Before operator or release work, fetch the target; fast-forward only a clean checkout on the correct branch whose HEAD is its ancestor, and preserve dirty, diverged or differently checked-out work.

A write prints `next:` commands. See them again with `hb task next-step <id> --as <you>`. An actor holding every role gets one `hb deliver` (see "One actor who holds every role" in `guide.md`). If a command refuses, supply its missing gate and retry. Never work around a gate by editing receipts, `backlog/` or project state, or by taking another route to the same stage.

- Paths and plan guide planning; Scope and explicit restrictions bind. Batch new paths with `hb task path-ownership <id> <path...> --json` and stop on blocked or unknown; this is not a reservation.
- A separate claimant, or a case the driver cannot handle, uses hb-delivery's fallback route for a blocked workflow, under actual actors.
- Receipts are under `receipts/<id>/` on `hb/backlog`, run artifacts under `artifacts/runs/<run-id>/`. Do not edit them; `hb ui` shows nodes.
- Never edit generated paths: `.claude/skills/hb-*`, `.agents/skills/hb-*`, `.archon/workflows/hornbook`, or the active project state folder and lock (normally `.hornbook/` and `hornbook.lock.json`). Change the project's own component source and build a release.
- Work by hand only in an emergency the harness cannot handle (a refusal the task itself must fix, a missing workflow, an outage), after `hb task lesson <text> --task <id> --as <you>` records the block.
- Run `hb doctor` on setup, change or diagnosis; do its agent steps and give its person steps to the person.
- Models: `workflow-models.yaml` beside `hornbook.json` takes precedence over `modelSet`. See "Choosing the model for each step" in `guide.md` for mappings and `pi` vendor entries under `providers`. The `hb doctor` line `models:` names the active source. After editing `checks` or `modelSet`, run `hb build --bump patch` and `hb apply`.
- A PO declines this version of a task with `hb task ready <id> --decline` (it stays open), or closes a task the project will not do with `hb task close <id> --kind <kind> --reason "<one sentence>"` (status CLOSED; `hb task reopen` brings it back).
- Skills: load `hb-guide` first, then the required skill of each role you hold: `hb-po`, `hb-owner`, `hb-implementer`, `hb-coordinator` for the coordinator's duties, `hb-review` when you review a change you did not build. By situation: `hb-delivery` for the stages and the backlog, `hb-testing` for tests, `hb-batch` for several tasks at once; a refusal or a stopped run is the section below.
- `hb-archon` is for people who create or change harness workflows; add it with `hb component enable authoring`, then `hb upgrade`.
## Improving the harness

**Local route.** Change components, workflows, skills or `hornbook.json` policy through a task. Run `hb upgrade --bump patch`. If a locked upgrade reports upToDate for a builder-only change, run `hb build --bump patch`, then `hb validate <candidate>` and `hb install <candidate>`. Use the path printed by the build under the active state folder, for example `.hornbook/build/<release-id>` in a new project. If staged, finish with `hb activate <release-id>`. Activate only with no workflow run in progress, then run `hb doctor` and a short workflow run.

**Upstream route.** Report what happened, builder version, `release.json` fingerprint and revision, release and run id, receipts, root cause and minimal reproduction. The public repository is not published yet; stop at the report. Once public, make a small issue or pull request following its `CONTRIBUTING` file; omit project workarounds. Show the project's owner the exact text and patch before anything is published; publication needs owner authorization. Record temporary workarounds and remove them when the fix is active.

## When something refuses or blocks

These steps follow this release’s claim baseline. A fresh claim without its own commit moves to the integration head; merging it keeps the baseline. A parent's stage is its earliest child's. For a later release, this text says which change it follows.

- **A refused gate.** It names the missing check. Supply it: run it, record its result, or get the requested review, then retry. Do not work around it. Actor: whoever runs the command.
- **A blocked run.** `hb run` exits 1 with `problems` and verdict `blocked`. Repair the cause before you run the workflow again. Actor: the run's owner.
- **A failing check your task did not cause.** Record the command, its output and why the cause lies outside your task, report it to the coordinator and stop: do not edit files outside the task's paths, weaken the test or relaunch unchanged. The coordinator repairs it through a task of its own; then bring the task branch up to date and resume. Actor: the implementer, then the coordinator.
- **An untrusted folder.** Trust the folder: accept Claude Code's "trust this folder" prompt, or trust the project and approve Codex hooks with `/hooks`. Symptoms: `claude: not loaded` in `hb doctor`, `<plugin> not loaded` in `hb validate`. Actor: the person at the machine; an agent cannot accept these.
- **A task branch built on an older release.** `hb run` refuses a branch on an older release and prints its route: (a) If it has no commit of its own, release it with `hb task release <id> --reason "stale harness branch" --as <you>`, the PO approves it with `hb task ready <id> --channel "<the PO's words>" --as <po>`, then claim it again with `hb task claim <id> --as <you>`; the claim moves it to the integration head. (b) With commits of its own, `hb task refresh <id> --as <you>` does it in one step, or by hand merge the integration head into the task branch and push; the merge keeps the claim baseline. (c) If integration lacks the active release, commit and push its activation there first, or bring this checkout to its release. Actor: the claimant, and the PO for the second approval.
- **An integration conflict.** Merge the integration branch's head into the task branch. Resolve only the files that conflict, run the checks, and ask for an independent code recheck of the merged head. The task's VERIFY stage then needs the integration recheck. Conflicts affecting another task go to the coordinator. Actor: the claimant, then the coordinator.
- **A clean merge that still fails a check.** If an independent recheck finds a failing check despite no textual conflict, report it to the coordinator and do not merge any further task until it passes. Actor: the coordinator, with an independent recheck.
- **Stopping a run.** `hb run <workflow> ...` runs in the background and prints its id; `hb run --wait <run-id> --as <actor>` waits and records its result. Interrupting the launcher or wait does not cancel it. Check the run is yours before `hb run --cancel <run-id>` and read its outcome; if unsure, leave it and report. A forced kill leaves a run marked running; the next `hb run` saves its files, prints the abandon command. Actor: the operator.
- **Abandoning a run left without an owner.** `hb run` says the run is marked running but its owner process has gone, and prints `"<archon>" workflow abandon <run-id>`; hb abandons only a run it has just cancelled itself. It first commits files in the claim; abandon deletes the rest (listed): copy them out. Check it is yours; run the printed command. Actor: the run's owner.
- **Activating a release while runs are in flight.** Activation neither stops nor refuses a run: each run is checked against the release it started on. Still wait for the runs first, so receipts and releases do not mix. Actor: the coordinator.
- **A task split into children.** A settled groom's drafts (`rounds/<last>/split/`) become tasks with `hb task split <parent> --run <exact run id> --as <you>`: one ledger write, next ids, `parent_task_id: <parent id>`, placeholders mapped to the `real id`, and the round's `draft` and both `grill` receipts, each REFINING pending `hb task ready`. It refuses, writing nothing, for a run not completed, passed, problem-free, artifacts unlike `run-record.json.outputs`, a run that names another task or whose last round holds no drafts, a parent off `rounds/<last>/round.json.version` or already has children, or an actor not its PO, coordinator or a delegate. Never claim the parent; it waits on its children's dependencies, and its own `dependencies` do not move it, so put each dependency on each child that needs it. Actor: the parent's PO or coordinator.
- **A criterion quotes text that later changed.** The PO or recorded PO delegate changes scope with `hb task scope-change <id> --reason "<why>" --as <actor>`, adding `--regrill` to send it back for grilling. Run `hb run hornbook-groom --task <id> --as <you>` again. Nobody edits a criterion to match new text on their own. Actor: the PO or recorded PO delegate, then the grooming run.
- **Reading a failed run when the shell log is gone.** If the selected state folder lacks `last-run-<pid>.log`, open `hb ui`. In its artifacts read `run-record.json`, `provenance.json`, and the node logs the nodes wrote there: `checks.json` and each `check-<name>.log`. Archon's run log is `logs/<run-id>.jsonl` in the project's Archon workspace, and `"<archon>" workflow get <run-id> --json` with the pinned Archon binary shows its status. Actor: whoever is diagnosing the run.
- **A request for paid spend or a new data recipient.** Neither this skill nor the harness grants that authority. Ask the person who owns the project, with context: what the spend or recipient is for, how much or who, and what each answer changes. Do not start a paid heavy run, raise a spend limit, or send data to a new service on your own. Actor: the project's owner.

## Updates

At least once a week run `hb outdated` and check Hornbook builder and base updates by the source procedure. Read release notes, the update delta and changelog; use a tracked normal task and checks; activate after active runs drain. Record date and outcome in task Implementation Notes. Recorded spend and publication or new-recipient authority apply; no automatic global host software updates. The update instructions are in `guide.md`.

## This release

- Release: `hornbook-0.12.237`.
- Lock fingerprint: `070d11ff380328aaa653317af8b35a6c4f5f106d040b0a2913b166532efae5a9`.
- Builder version: `0.12.237`. `release.json` field `builder` holds the builder's fingerprint and revision.

### Components

- `archon`: tool, version 0.14.0, enabled.
- `rtk`: tool, version 1.2.0, enabled.
- `ponytail`: plugin, version 5.3.3, enabled.
- `egm`: plugin, version 0.1.1, enabled.
- `shunt`: plugin, version aa252eb21df5, disabled.
- `core`: plugin, version local-721381cc7509, enabled.
- `read-guard`: plugin, version local-93a49219f933, enabled.
- `shell-guard`: plugin, version local-017788d081cc, disabled.
- `policy`: policy, version local-abf3147ff260, enabled.
- `backlog`: backlog, version local-305754b84304, enabled.
- `delivery`: plugin, version local-a1ff03ae1a95, enabled.
- `workflows`: workflows, version local-ae99c89f6309, enabled.
- `authoring`: skills, version local-d95368ba3dd5, enabled.

### Workflows

- `hornbook-adjudicate`: Propose dispositions for one task's open findings selected for adjudication. A fresh-context node weighs each finding against its evidence and proposes accepted, rejected or deferred with a reason. The proposal is not a decision; the coordinator inspects it with hb run --check and confirms its sha256 with --digest. Message is "<task id> <task|code>", for example "DH-3 code"; hb run --task sets it.
  Gates: `provenance`, `final-gate`. Run: `hb run hornbook-adjudicate`.
- `hornbook-groom`: Draft and review in rounds; adjudicate, then PO decides READY. Message is the task ID, e.g. "DH-3".
  Gates: `provenance`, `baseline-check`, `split-state`, `integrity`, `final-gate`. Run: `hb run hornbook-groom`.
- `hornbook-integrate`: Merges a reviewed task branch into the pinned integration target in an isolated worktree, without any model. The run only prepares and gates the candidate; hb run checks it again on the host, updates the target and records the verify receipt.
  Gates: `provenance`, `candidate`, `final-gate`. Run: `hb run hornbook-integrate`.
- `hornbook-recheck`: Recheck one task version or one code commit with a fresh, read-only reviewer. The reviewer reads the whole task or change, marks each selected finding it still finds unresolved, and proposes any new blocker or should finding. It records nothing; the coordinator inspects the proposal with hb run --check and confirms its sha256 with --digest, and hb records one recheck receipt. Message is "<task id> <task|code> <version|commit>", for example "DH-3 code <commit>"; hb run sets it.
  Gates: `provenance`, `final-gate`. Run: `hb run hornbook-recheck`.
- `hornbook-selftest`: Proves the harness gates without any model. A message containing FAIL fails the required check; a message containing REJECT fails the verdict gate. Either must block every later stage.
  Gates: `provenance`, `required-check`, `verdict-gate`, `final-gate`. Run: `hb run hornbook-selftest`.
- `hornbook-task`: Implement the approved task, check, then review, fix and re-review in a bounded loop, final gate. Use for substantive repository changes; not for questions.
  Gates: `provenance`, `verify`, `final-gate`. Run: `hb run hornbook-task`.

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

`hb` with no arguments lists every command. `hb help <command>` prints one command's usage and an example, `hb help task <command>` one backlog command's, and `hb task help` every backlog command.

## Where to read more

- `hb guide` prints this skill; `hb task help` lists every backlog command, and `hb` with no arguments the top-level commands.
- `guide.md`: the full user guide, an index with topic files under `guide/`, copied unchanged from the builder's `docs/guide.md` source document; its links resolve in the harness source repository.
- For coordinator delivery and recovery, open `hb-delivery` and follow its coordinator playbook link.
