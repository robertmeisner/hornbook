---
name: hb-guide
description: How to work in a dev-harness project. Covers task delivery, release, workflows, checks, commands, roles and recovery. Load before work and after a refusal or blocked run.
---

# Working in a dev-harness project

## Working in this project

Load this skill before you start work and after a command refuses or a run blocks. After an update or lost context, `hb start --as <you>` shows your role and next step. After activation, use `hb guide`.

Words: the *ledger* is `hb/backlog`, holding tasks and their *receipts* (step records); a *gate* is a stage prerequisite; a *claim* holds a task for its builder; the *PO* approves READY; the *owner* accepts the result.

Archon engines keep separate homes; see the guide.

| Role | Decides | Who may hold it |
| --- | --- | --- |
| product owner (po) | decides what is built: approves READY, declines a version, changes scope, closes what will not be done | by default the agent that set the harness up; a person can take it back |
| owner | accepts or rejects the integrated result | a person, an agent a person names, or the owner's delegate |
| coordinator | refines tasks, weighs findings, integrates | by default the agent that set the harness up; or an agent or a person the project names |
| implementer | claims and builds | the actors the task names, or pool:agents for any agent |

By default the agent that sets the harness up is the coordinator and the product owner, and a person is the owner. An agent becomes the owner only when a person says so, recorded with their words. One actor may hold several roles: by default one agent coordinates, approves READY and builds, and a person accepts. Whatever the roles, these stay apart: a task text is grilled by someone other than its drafter; a review or recheck by whoever built the change does not count; acceptance is the owner's decision, or a delegate the owner recorded; and a fast-lane diff is attested only by the coordinator or PO after a review by someone who did not build it.

Every write names you with `--as <host>:<name>`, the name the task's `coordinator`, `po`, `owner` or `implementer` field gives your role. Names: a person is human:<name>; an agent is <host>:<name>, its host its own program (claude, codex) and its name given by the person or the project (a pool builder's name by whoever starts it); never pick your own name or role. A person changes any role with one command, as themselves and in their own words: hb task role-default po=<value> coordinator=<value> implementer=<value> --channel "<their words and where>" --as human:<name>; the owner changes hands only by the owner's own command or words, and a person who takes the product owner role back gets every task created after it, while approvals already given stay as they were. An agent never runs a command under a person's name, never invents a person's words and never names an owner the person did not state: it records the roles of the first setup for itself, once the owner a person names, and an agent as owner whenever a person says so, each with that person's words, under its own name. A recorded delegate acts for the person under its own name, with its delegation, never under the person's. While no owner is named, the coordinator asks the person "Under what name do you accept the work?" and records the answer once, with their words, under its own name: `hb task role-default owner=human:<name> --channel "<their words and where>" --as <you>`; `hb start` prints it. Until then everything up to acceptance goes on, and acceptance waits for the owner.

1. **Look.** Start coordinating or interactive sessions with `hb brief --as <you>` for state, roles and next steps. Bounded steps skip it. Use `hb task next`, `hb task show <id>` and `hb task status <id>` for work and gates. For the first task, set the goal in `docs/goals.md`, run `hb task new "<title>" --as <you>` and `hb task goal-fit <id> yes "<reason>" --as <you>`, then refine.
2. **Refine.** For an unclaimed task, run `hb deliver <id> --as <you>`. At `fast-lane-proposed`, inspect the criteria, use the printed confirmation or decline command, then rerun delivery. Confirmation skips `hornbook-groom`. On the full route, delivery runs, waits for and records the groom. At `approval-required`, follow step 3 after any required `hb task goal-fit`. Do not simulate a reviewer or start another provider.
3. **Approve.** The PO or a recorded PO delegate runs `hb task ready <id> --channel "<their words and where they said them>" --as <you>`, under its own name.
4. **Build and integrate.** The coordinator or PO, as an allowed implementer, runs `hb deliver <id> --as <actor>`. Admission defaults to auto: it checks capacity below `parallel.max`; an authorized owner can require a typed instruction and capacity decision with `hb task set admission declared --channel "<why>" --as <owner>`. It claims a READY task nobody holds first. The ID is positional; the actor needs integration authority. Each call starts at most one workflow in declared mode (two under auto), on `hb/task/<id>` in its own worktree, and prints the next action. After a stop, rerun without `--admission` to resume; on `admission-required`, rerun with a fresh one. With open findings the call weighs them: read the proposal in `confirmation-required`, then run the `--digest` command shown. Run one delivery at a time. Respect pauses; never retry a coordinator-blocked task unchanged. Any other claimant runs `hb run hornbook-task --task <id> --as <you>`, then `hb run --wait <run-id> --as <you>`.
5. **Accept.** `acceptance-required` returns an evidence packet for a checked remote integration candidate, not owner acceptance or an updated checkout. Run the checks the task's Acceptance Criteria and Definition of Done name on that exact result: `packet.acceptanceChecks` lists the test files the criteria name with one command each, and its `results` show `pass`, `fail` or `not run` (with the reason) for each criterion's command, which hb ran on the integrated head when it is `node --test <one test/ file>` or the `singleTest` command for one file (at most 5); run only those files, never the whole suite, which the lane already ran. `packet.openChecks` lists the criteria and Definition of Done lines that start with `after-landing:`, the checks only possible after the merge, for the owner to make before accepting. The owner or existing authorized delegate then checks its exact revision and evidence and records `hb task accept <id> --expect-version <version> --expect-verify <receipt> --channel "<decision>" --as <you>` under its own name, refused if either moved. Before operator or release work, fetch the target and fast-forward only a clean checkout on the right branch whose HEAD is its ancestor; preserve any other work.

A write prints `next:` commands; `hb task next-step <id> --as <you>` repeats them. An actor holding every role gets one `hb deliver` (see `guide.md`). If a command refuses, supply its missing gate and retry. Never work around a gate by editing receipts, `backlog/` or project state, or by taking another route to the same stage.

- Paths and plan guide planning; Scope and explicit restrictions bind. Batch new paths with `hb task path-ownership <id> <path...> --json` and stop on blocked or unknown; this is not a reservation.
- A separate claimant, or a case `hb deliver` cannot handle, uses hb-delivery's fallback route, under actual actors.
- Receipts are under `receipts/<id>/` on `hb/backlog`, run artifacts under `artifacts/runs/<run-id>/`. Do not edit them; `hb ui` Workflows shows runs and nodes, and a run's page shows its steps, tools, log and artifacts read-only.
- Never edit generated paths: `.claude/skills/hb-*`, `.agents/skills/hb-*`, `.archon/workflows/hornbook`, or the active project state folder and lock (normally `.hornbook/` and `hornbook.lock.json`).
- Work by hand only in an emergency the harness cannot handle (a refusal the task itself must fix, a missing workflow, an outage), after `hb task lesson <text> --task <id> --as <you>` records the block.
- Run `hb doctor` on setup, change or diagnosis; do its agent steps and give its person steps to the person.
- Models: `workflow-models.yaml` beside `hornbook.json` wins over `modelSet`; `providerProfiles` compiles profiles into variants, selected on fresh `hb run`/`deliver`/`pump` by `--profile`. See `guide.md`. After editing: `hb build --bump patch`, `hb apply`.
- A PO declines this version of a task with `hb task ready <id> --decline` (it stays open), or closes a task the project will not do with `hb task close <id> --kind <kind> --reason "<one sentence>"` (status CLOSED; `hb task reopen` brings it back).
- Skills: load `hb-guide` first, then the required skill of each role you hold: `hb-po`, `hb-owner`, `hb-implementer`, `hb-coordinator` for the coordinator's duties, `hb-review` when you review a change you did not build. By situation: `hb-delivery` for the stages and the backlog, `hb-testing` for tests, `hb-batch` for several tasks at once.
- `hb-archon` is for people who create or change harness workflows; add it with `hb component enable authoring`, then `hb upgrade`.
## Improving the harness

**Local route.** Change components, workflows, skills or `hornbook.json` policy through a task. Run `hb upgrade --bump patch`. If a locked upgrade reports upToDate for a builder-only change, run `hb build --bump patch`, then `hb validate` and `hb install` on the path it prints. If staged, `hb activate <release-id>`; then `hb doctor` and a short workflow run.

**Extending.** Through a task, add your own skill, plugin, check or token-saving component (`hb component add <id> <kind> --local <path>`, `hb component enable <id>`, `checks`), or build on a domain harness with `extends`, then `hb upgrade`. Never change shipped workflows: add your own and propose changes upstream. A base moves only on purpose: `hb outdated` shows a newer tag, `hb update` re-pins bases, range and unpinned git components and prints the moves, `hb upgrade --locked` takes exactly those reviewed pins; plain `hb upgrade` resolves again and may take a newer tag. `hb rollback` reactivates the previous release; the new pin stays for the next upgrade unless moved back. See "Making it yours" and "Building a domain harness" in `guide.md`.

**Upstream route.** Report what happened, builder version, `release.json` fingerprint and revision, release and run id, receipts, root cause and minimal reproduction. The public repository is not published yet; stop at the report. Once public, make a small issue or pull request following its `CONTRIBUTING` file; omit project workarounds. Show the project's owner the exact text and patch before anything is published; publication needs owner authorization. Record temporary workarounds; remove them once the fix is active.

## When something refuses or blocks

These steps follow this release’s claim baseline. A fresh claim without its own commit moves to the integration head; merging it keeps the baseline. A parent's stage is its earliest child's. For a later release, this text says which change it follows.

- **A refused gate.** It names the missing check. Supply it: run it, record its result, or get the requested review, then retry. Do not work around it. Actor: whoever runs the command.
- **A blocked run.** `hb run` exits 1 with `problems` and verdict `blocked`. Inspect an [operator stop](guide/runs.md#operator-stops) before resuming or abandoning that run. Otherwise fix the cause and run the workflow again. Actor: the run's owner.
- **A failing check your task did not cause.** Record the command, its output and why the cause lies outside your task, report it to the coordinator and stop: do not edit files outside the task's paths, weaken the test or relaunch unchanged. The coordinator repairs it through a task of its own; then bring the task branch up to date and resume. Actor: the implementer, then the coordinator.
- **An untrusted folder.** Trust the folder: accept Claude Code's "trust this folder" prompt, or trust the project and approve Codex hooks with `/hooks`. Symptoms: `claude: not loaded` in `hb doctor`, `<plugin> not loaded` in `hb validate`. Actor: the person at the machine; an agent cannot accept these.
- **A task branch built on an older release.** `hb run` and `hb deliver` bring it to the active release themselves through `hb task refresh` when the merge is clean, and start the run; a conflict stops before any Archon process starts and names every conflicting file. Otherwise the refusal stands: (a) with no commit of its own, `hb task release <id> --reason "stale harness branch" --as <you>`, `hb task ready <id> --as <po>`, then claim it again with `hb task claim <id> --as <you>`; (b) with commits, `hb task refresh` or merge the integration head and push, and for a merge that conflicts, `hb run hornbook-conflict --task <id> --as <you>`, which takes a branch one release behind and checks it against the integration head it merges; (c) activate the active release on integration first. `hb pump` keeps its failed-start refresh as the fallback. Actor: the claimant, and the PO for the second approval.
- **An integration conflict.** Merge the integration branch's head into the task branch. Resolve only the files that conflict, run the checks, and ask for an independent code recheck of the merged head. The task's VERIFY stage then needs the integration recheck. Actor: the claimant, then the coordinator.
- **A clean merge that still fails a check.** If an independent recheck finds a failing check despite no textual conflict, report it to the coordinator and do not merge any further task until it passes. Actor: the coordinator, with an independent recheck.
- **Stopping a run.** `hb run` prints the run ID. `hb run --wait <run-id> --as <actor>` records the result. Interrupting the launcher or wait does not cancel it. Use `hb run --cancel <run-id>` for your own run and check the result. After a forced kill, `hb run` saves work and prints the abandon command. Actor: the operator.
- **Abandoning a run left without an owner.** `hb run` says the run is marked running but its owner process has gone, with `"<archon>" workflow abandon <run-id>`; hb abandons only a run it has just cancelled. It first delivers the run branch's commits the task branch lacks, naming any undelivered, then commits claim files; abandon deletes the rest (listed): copy them out. Check it is yours and run it. Actor: the run's owner.
- **Activating a release while runs are in flight.** Activation neither stops nor refuses a run: each run is checked against the release it started on. Still wait for the runs first, so receipts and releases do not mix. Actor: the coordinator.
- **A task split into children.** A settled groom's drafts (`rounds/<last>/split/`) become tasks with `hb task split <parent> --run <exact run id> --as <you>`: one ledger write, next ids, `parent_task_id: <parent id>`, placeholders mapped to the `real id`, and the round's `draft` and both `grill` receipts, each REFINING pending `hb task ready`. It refuses, writing nothing, for a run not completed, passed, problem-free, artifacts unlike `run-record.json.outputs`, a run that names another task or whose last round holds no drafts, a parent off `rounds/<last>/round.json.version` or already has children, or an actor not its PO, coordinator or a delegate. Until they exist, `hb task ready <parent>` refuses while its last groom left drafts at its current version and names this command. Never claim the parent; it waits on its children's dependencies, and its own `dependencies` do not move it, so put each dependency on each child that needs it. Actor: the parent's PO or coordinator.
- **A criterion quotes text that later changed.** The PO or recorded PO delegate changes scope with `hb task scope-change <id> --reason "<why>" --as <actor>`, adding `--regrill` to send it back for grilling. Run `hb run hornbook-groom --task <id> --as <you>` again. Actor: the PO or recorded PO delegate, then the grooming run.
- **Reading a failed run when the shell log is gone.** If the selected state folder lacks `last-run-<pid>.log`, open `hb ui`. In its artifacts read `run-record.json`, `provenance.json`, and the node logs the nodes wrote there: `checks.json` and each `check-<name>.log`. Archon's run log is `logs/<run-id>.jsonl` in the project's Archon workspace, and `"<archon>" workflow get <run-id> --json` with the pinned Archon binary shows its status. Actor: whoever is diagnosing the run.
- **A request for paid spend or a new data recipient.** Ask the person who owns the project, with context: what the spend or recipient is for, how much or who, and what each answer changes. Do not start a paid heavy run, raise a spend limit, or send data to a new service on your own. Actor: the project's owner.

## Updates

At least once a week run `hb outdated` and check Hornbook builder and base updates by the source procedure. Read release notes, the update delta and changelog; use a tracked normal task and checks; activate right after it lands, with runs in flight. Record date and outcome in task Implementation Notes. Recorded spend and publication or new-recipient authority apply; no automatic global host software updates. The update instructions are in `guide.md`.

## This release

- Release: `hornbook-0.12.450`.
- Lock fingerprint: `ebd9b668a8057100e5c38b854d3188cb2bb424d6f219765317af06d8d31ce74c`.
- Builder version: `0.12.450`. `release.json` field `builder` holds the builder's fingerprint and revision.

### Components

- `archon`: tool, version 0.18.0, enabled.
- `rtk`: tool, version 1.3.0, enabled.
- `pi`: tool, version 1.9.0, enabled.
- `ponytail`: plugin, version 5.3.3, enabled.
- `egm`: plugin, version 0.2.0, enabled.
- `core`: plugin, version local-3a0edc5e1aca, enabled.
- `read-guard`: plugin, version local-0374d02790ca, enabled.
- `shell-guard`: plugin, version local-017788d081cc, disabled.
- `policy`: policy, version local-9a794c232a37, enabled.
- `backlog`: backlog, version local-49c9630cf5be, enabled.
- `delivery`: plugin, version local-9684c744511c, enabled.
- `workflows`: workflows, version local-0e6f5dcdc78f, enabled.
- `authoring`: skills, version local-cb9bbe394db1, enabled.

### Workflows

- `hornbook-adjudicate`: Propose dispositions for one task's open findings selected for adjudication. A fresh-context node weighs each finding against its evidence and proposes accepted, rejected or deferred with a reason. The proposal is not a decision; the coordinator inspects it with hb run --check and confirms its sha256 with --digest. Message is "<task id> <task|code>", for example "DH-3 code"; hb run --task sets it.
  Gates: `provenance`, `final-gate`. Run: `hb run hornbook-adjudicate`.
- `hornbook-conflict`: Merge the task's integration branch into its claimed task branch when the two conflict. The prepare gate fetches origin/<integration>, starts the merge, lists the files git left conflicted, merges each conflicted Markdown or YAML file word by word as the batch landing does and lists those it fully merged as wordMerged, as carried the files the integration side renamed or copied their lines into, and as taskChanged the files the task branch changed since the merge base; only when a conflicted file is left does one fresh agent resolve the conflict in those files. The finish gate refuses a resolution that leaves conflict markers, changes a file not conflicted, carried nor changed by the task, leaves a merged tree that does not hold the release origin/<integration> holds or fails the project's checks (the afterFix tier, else the quick tier), writes a coordinator hand-off (naming a failed check and the end of its output) and commits nothing; otherwise it commits the two-parent merge. The check gate runs these checks first; when the agent's resolution fails only a check, not timed out, the merge stays in progress and one more fresh agent repairs it from that check's output, then the final gate runs them again and commits a repaired merge that still fails a check, not timed out, for a build; conflict-build.json names both failures, the first as earlier, and the pump starts a hornbook-task build that fixes the check and is reviewed again. hb run publishes the branch as it does a build's. A clean merge, or one whose conflicts the word merge resolved, is committed with no agent call. Message is "<task id>"; hb run sets it.
  Gates: `provenance`, `check`, `final-gate`. Run: `hb run hornbook-conflict`.
- `hornbook-groom`: Draft and review in rounds; adjudicate, then PO decides READY. Message is the task ID, e.g. "DH-3".
  Gates: `provenance`, `baseline-check`, `split-state`, `integrity`, `final-gate`. Run: `hb run hornbook-groom`.
- `hornbook-integrate`: Merges a reviewed task branch into the pinned integration target in an isolated worktree, without any model. The run only prepares and gates the candidate; hb run checks it again on the host, updates the target and records the verify receipt.
  Gates: `provenance`, `candidate`, `final-gate`. Run: `hb run hornbook-integrate`.
- `hornbook-judge`: Judge one accepted task. The evidence step reads the task's acceptance criteria that name no test file and the change that landed for it (claim baseline to the integrated commit of its first landing receipt); one fresh, read-only judge answers met, partly met or not met for each, with the evidence it saw; the final gate refuses an answer that leaves out a criterion, uses another word or gives no evidence. It records no receipt and changes nothing. Message is the task id; hb run sets it.
  Gates: `provenance`, `final-gate`. Run: `hb run hornbook-judge`.
- `hornbook-maintain`: Maintenance review. Reads the disk, leftover folders, old releases, run records, stray processes, idle claims, overdue optimisation entries and overlapping tasks with read-only reads, a fresh-context node proposes a fix for each and source-fix tasks for the top writers, maintain-guard keeps only the proposals whose proofs pass, and maintenance-report.md lists them by tier. It needs no task and no message; it applies nothing and writes nothing outside its artifacts.
  Gates: `provenance`, `final-gate`. Run: `hb run hornbook-maintain`.
- `hornbook-recheck`: Recheck one task version or one code commit with a fresh, read-only reviewer. The reviewer reads the whole task or change, marks each selected finding it still finds unresolved, and proposes any new blocker or should finding. It records nothing; the coordinator inspects the proposal with hb run --check and confirms its sha256 with --digest, and hb records one recheck receipt. Message is "<task id> <task|code> <version|commit>", for example "DH-3 code <commit>"; hb run sets it.
  Gates: `provenance`, `final-gate`. Run: `hb run hornbook-recheck`.
- `hornbook-retro`: Delivery retrospective. Reads the run journal and the ledger through read-only hb commands (hb runs report, hb metrics, hb task list, hb task history) for the last seven UTC days and the seven before, and a fresh-context node writes retro-report.md (Delivered, Not delivered and why, Time and money) and proposals.json (optimisation, task and bug proposals). It needs no task and no message; it writes nothing outside its artifacts.
  Gates: `provenance`, `final-gate`. Run: `hb run hornbook-retro`.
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
- `guide.md`: the full user guide, an index with topic files under `guide/`, copied with LF line endings from the builder's `docs/guide.md` source document; links resolve in the harness source repository.
- For coordinator delivery and recovery, open `hb-delivery` and follow its coordinator playbook link.
