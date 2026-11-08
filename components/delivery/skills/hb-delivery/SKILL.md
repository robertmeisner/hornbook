---
name: hb-delivery
description: Deliver work in a project that uses the dev-harness backlog. Covers taking a task, refining it to READY, implementing, independent review, verifying the integrated result and owner acceptance, recorded with hb task. Use whenever you start, groom, claim, implement, review or close a backlog task here.
---

# Delivery with the harness backlog

These are the managed-delivery rules: one authoritative backlog, a user-appointed PO and acceptance owner, actual independent review, verified integration, and explicit owner acceptance. They are implemented here with commands that record each step as a receipt on the project's `hb/backlog` branch. Nothing here grants spend, push to code branches, deployment, database or provider authority. The user's current scope and pauses always win.

## Before you start

Run `hb doctor` before work. When it ends with a `Next steps` list, do every step marked `agent` yourself. Each step marked `you` needs the person at the machine: pass it on with about three sentences saying what is missing, why this project needs it and what changes when they act, and never do it for them. When it prints the note that no provider CLI is installed, only the backlog commands, `hb build`, `hb install`, `hb activate` and the project's own checks work; the provider and agent steps in the list enable `hb run`.

## Who you are

Every write names you: `--as <host>:<name>`, for example `--as claude:coordinator` or `--as codex:worker-2`. Add `--session <id>` and `--model <name>` when your host gives you them. When you start a subagent, give it its own `--as`; an inherited name makes its review count as yours, so the gates refuse it.

Run commands as `hb task <command>`, which first checks that the task script matches the project's active release. Where `hb` is not installed, use `node .harness/bin/task.mjs <command>` from the project root. Inside a workflow run, use the backlog for reading only: writes are refused there.

## Start of a session

Run `hb brief` first, before anything else. It prints, read only: the active release and its drift; the runs in progress and those finished but not yet recorded; task branches of unfinished tasks that hold another release; the backlog's stage counts, claims, next action per task, what to claim, run in parallel and refine next, decisions waiting for people and delegations; what changed since the last brief in this checkout; spend from `docs/costs.md`; and where the rules are recorded. Act on it: record the finished runs it lists with `hb run --check <run> --as <you>`, bring the stale task branches of unfinished tasks up to date as the note says, then continue with the backlog. A part that cannot be read says `unavailable: <reason>` and the rest still prints. `hb brief --json` gives the same parts as JSON. A workflow node does not run it.

## The backlog

- `list`, `show <id>`, `status <id>`, `who`, `history`, `groom` read it. Add `--json` for exact output, and `--out <file>` to save it; do not use shell redirection, which some shells re-encode.
- Tasks live in `backlog/tasks/*.md`, a checkout of `hb/backlog`. Edit a task file there, then `save <id>`. Never commit to that folder with git yourself, and never add it to a code branch.
- State is derived from receipts, never from the file's `status` field. `status <id>` lists every gate and what it still needs.
- `new` writes the full form: every section from Description to Implementation Notes, each with a one-line hint under its heading and the marker lines to type the text between. Hint lines are not read. `save` prints one `note:` line for each section whose heading lacks a marker line, or has only one of its two, and names the line it lacks.
- Fields, with one example each. Changing `title` or `labels` does not make a new task version. A change to `po`, `owner`, `coordinator`, `implementer`, `dependencies`, `baseline`, `integration`, `environment`, `paths` or `permissions`, or to the text of a normative section (Description, Scope, Excluded, Acceptance Criteria, Definition of Done, Implementation Plan), makes a new one, and a READY task that changes version goes back to REFINING.
  - **title:** a short name for the work, as a board shows it. Example: `title: Rate-limit the export endpoint`.
  - **labels:** free tags that help people find the task. Example: `labels: [export, api]`.
  - **dependencies:** the ids of tasks that must reach DONE before this task can be claimed. Example: `dependencies: [APP-3]`.
  - **po:** the product owner, whose approval with `hb task ready` makes the task READY. Example: `po: human:pat`.
  - **owner:** the person who accepts the finished work with `hb task accept`. Example: `owner: human:pat`.
  - **coordinator:** the actor that adjudicates review findings, integrates the task branch and verifies the integrated result. Example: `coordinator: claude:coord`.
  - **implementer:** the actor that may claim the task to build it, or a comma-separated list of actors; `pool:any` lets any actor claim it and `pool:agents` any agent. Example: `implementer: codex:worker-1`.
  - **baseline:** the branch or commit the implementation starts from; a branch name is enough. Example: `baseline: main`.
  - **integration:** the branch the finished work lands in. Example: `integration: main`.
  - **environment:** where the acceptance checks run. Example: `environment: local`.
  - **paths:** the exact files the task changes or adds, one per entry; name a folder only when the task creates it, with a trailing `/`. Never a whole top-level folder (`src/`, `test`), the repository root or a `*` pattern: `groom` reports those as `coarse-paths`. Example: `paths: [src/export.mjs, test/export.test.mjs]`.
  - **permissions:** what the implementer may do beyond editing `paths`, committing on the task branch and running the checks, such as network access or spend. Example: `permissions: network access to the staging API for the checks`.
- READY requires the nine fields `po`, `owner`, `coordinator`, `implementer`, `baseline`, `integration`, `environment`, `permissions` and `paths`, and the six sections Description, Scope, Excluded, Acceptance Criteria, Definition of Done and Implementation Plan with text in them.

## Stages and what moves a task

IDEA, REFINING, READY, IMPLEMENTING, REVIEW, VERIFY, ACCEPTANCE, DONE. PENDING or BLOCKED goes in the task's `condition` and `next` fields, with the responsible actor and next action.

1. **Refine (PO, or the coordinator for the PO).** Fill these in and `save`:
   - Description: open with two to four plain sentences for a person who knows nothing about the work, saying what the task achieves and why. No jargon, paths or code. Then the detailed outcome.
   - Scope, Excluded, Acceptance Criteria, Definition of Done, Implementation Plan.
   - `po`, `owner`, `coordinator`, `implementer` (an actor id or `pool:agents`).
   - `baseline`, `integration`, `environment`, `paths`, `permissions`.
   - Open questions go in Open Questions. Prefix blocking ones with `material:`.
2. **Grill.** At least one actual reviewer who did not draft the version reviews it. That is a native subagent, or a fresh-context Archon workflow node on the project's configured provider; the owner decided that both count. A subagent records `record <id> grill --file findings.json`, with findings as `{id, severity: blocker|should|nit, text}`. `hb run harness-groom --task <id>` runs drafting, Grill and rechecks in bounded rounds, and `hb run --check <run>` records every round. Never write a grill for a version you drafted, and never invent a reviewer.
   - **Size and split.** A task's run text has a budget of 20,000 characters, or `maxRunChars` in the ledger's `hb.json`. `show --json` gives its `size`, `ready` refuses an approval over the budget, and `groom` lists each unfinished task over it as `over-budget`. A task that cannot fit is split. When `hb run --check` has recorded a harness-groom run with no round mismatch and `rounds/<last>/split/` in the run's artifacts holds drafts, then for each draft: create the child with `hb task new <draft title>`, copy every section and field of the draft except id and status into the child's file, add `parent_task_id: <parent id>`, and `save` it. Then run `hb run harness-groom --task <child id>` on each child. Do not claim the parent for implementation.
3. **Adjudicate.** The coordinator inspects the evidence, repairs the task, and records a disposition (accepted, rejected or deferred) for every blocker and should finding. Run `hb run harness-adjudicate --task <id> --as <you>`, read the proposal that `hb run --check <run> --as <you>` prints, and confirm it with `--digest <sha256>`. In a project with Jev on, `hb task jev-check <id> --for adjudication` prints Jev's own answer per finding without recording anything, which you may use as a second opinion; the confirmation still records your judgment, not Jev's. `record <id> adjudication` is the manual fallback. Only the coordinator's adjudication, or that of a delegate named by a human coordinator, counts, and a deferred finding keeps blocking. A repaired version needs a `recheck` (subject `task`) from an independent reviewer.
4. **READY (the PO only), after the adjudication.** The PO approves with `ready <id> --channel "<words and where>"`, or says so to the coordinator, who records exactly those words. Workflows never record a PO decision: Archon cannot tell who approved. A later normative edit needs a recheck and a new decision.
5. **Take a task.** `next` gives you the first task you may take, or `claim <id>` takes a named one. A claim is exclusive and pushed atomically. If it is refused, read the reason (who holds it, overlapping paths, not READY) and take another task; do not retry the same claim in a loop. Work only on `hb/task/<id>`. `heartbeat <id>` keeps the lease alive during long work. A claim on a task whose origin branch has no commits of its own moves `hb/task/<id>` to the current `origin/<integration>` head, starts its baseline there and prints a `note:`; a branch with commits of its own keeps the first claim's baseline. If `hb run` refuses a task branch on another harness release, follow its release-and-claim-again route first (a released task needs the PO's approval again) before the merge it also prints, which keeps the old claim baseline.
6. **Work in parallel.** Coordinators must run tasks side by side wherever possible.
   - Before each claim, run `next --parallel <n>`. It writes nothing and proposes up to `n` READY tasks, in this order: the tasks that unblock the most others (not-DONE tasks that depend on them, directly or through a chain), then higher `priority` (`high`, `medium`, `low`; a missing or other value ranks as medium), then the smaller run text, then the id. Each line says why, for example `DH-12 Title (unblocks 2, high, 6.1k)`; `next` claims the first task of the same order that passes the claim checks that can run at once, capped by the backlog's `parallel.max` minus the tasks in flight. Claim the whole proposed set at once, each task under its own `--as` name (for example `codex:worker-1`, `codex:worker-2`), and start each in its own worktree at the same time.
   - A task is *in flight* while it has an active claim and its derived stage is before VERIFY: normally IMPLEMENTING or REVIEW, and also a claimed task sent back to an earlier stage. From VERIFY on it only waits for integration, holds no paths and does not count. Never have more than `parallel.max` tasks in flight; only a person changes it (`set parallel.max <n> --as human:<name>`).
   - If a claim is refused, read the reason and take another task.
   - Grooming and adjudication runs of tasks that are not yet READY hold no paths. Run them beside the builds; do not wait for the builds to finish.
   - Integrate one task at a time, each straight from its reviewed head through the project's integration step. Do not merge task branches into each other, or the integration head into a task branch, in advance.
   - When a task's integration conflicts because an earlier task landed, that task's claimant merges the current integration head into the task branch, under its own `--as` and in its own worktree. It resolves only the conflicting files, reruns the checks, and gets an independent code `recheck` of the new head that covers the conflict resolution (for example `git show --remerge-diff <merge>`). The task then needs the integration recheck the VERIFY gate asks for. A conflict the claimant cannot resolve without changing the other task's behaviour stops there and goes back to the coordinator.
7. **Implement** against the claim baseline in isolation. Run the checks the task promises. Commit to the task branch. Write and change tests by the hb-testing skill. While a run is going, work only from the claim baseline and do not merge, rebase, pull or cherry-pick another branch into the task branch — the coordinator integrates — except step 6's post-run conflict merge and the fix `hb run` prints when origin's task branch holds an older harness release.
   - **Long runs.** A run can outlast the command that starts it (a `harness-task` run can take hours). Start it with `hb run harness-task --task <id> --as <you> --detach`, which prints the run id once Archon has confirmed it, and note that id and the log path. Read its status with `hb run --check <run-id> --as <you>`, which reports `running` and records nothing while it goes, or wait for it with `hb run --wait <run-id> --as <you>`, which prints progress until the run pauses or ends. A detached run is recorded only when a wait or a check reads it, so one nobody reads is not on the backlog. Read the task's status with `hb task status <id>` after the wait or check; a paused run needs a later wait or check after its decision.
8. **Independent review of the whole batch.** A reviewer who is not an implementer reviews the task's own change, `git diff origin/<integration>...HEAD` (content the integration branch already had at the merge base is not raised or repaired), and reads `git show --remerge-diff <merge>` for each merge the task branch made since the batch baseline shown by `status <id>` (listed by `git rev-list --merges HEAD --not <batch baseline> origin/<integration>`), so a resolution that dropped the task's work is examined for a defect. It records `review` with `base` set to that batch baseline, `head` and findings. Repairs get a code `recheck` for the new head. The coordinator adjudicates material findings. Check new and changed tests against the hb-testing skill.
9. **Verify the integrated result.** Integrate only into the task's `integration` target under the project's rules, rerun the checks on the integrated revision, and record `verify` with `integrated`, `integration`, the compared `range`, `reviewedHead` and `checks`. With several tasks in flight, integrate them one at a time and handle a conflict as step 6 says.
10. **Acceptance (the owner, or the owner's recorded delegate).** `accept <id> --channel "<words>"` or `reject <id> --to <STAGE> --reason … --channel …`. Never infer acceptance from silence, a review or an earlier approval. In a project with Jev on, `hb task jev-check <id> --for acceptance [--image FILE ...]` prints Jev's met or not-met answer per criterion, with the reference it cites, as advice only; the owner still decides.

`pause`, `resume --channel`, `release --reason`, `scope-change --reason [--regrill]`, `delegate` and `override` cover the rest. While a task is paused, anything recorded for it is ignored until a person resumes it: the PO, the owner, or a human the PO delegated. Only the owner may reject, only the PO may change scope, and only the claimant, coordinator or PO may release.

- **Releasing.** A release of a task that was at VERIFY, ACCEPTANCE or DONE by the receipts before it is finished: the task keeps its stage and evidence, and only the claim ends. While the task stays at VERIFY or later, `claim` refuses with "finished work needs no claim". If a new commit on the task branch moves the task back to REVIEW, it can be claimed again with `hb task claim <ID>` and the usual checks; `next` does not offer it. A review, verify and acceptance bring it back to DONE without a claim. A release before VERIFY is unfinished: the task needs a new PO decision (`ready`) before anyone claims it. The command says which one it recorded.
- **No silent steps back.** A write that would move a task to an earlier stage is refused, naming the task and both stages. Only an owner `reject`, a PO `scope-change`, a new task version or an unfinished release reopens a task, and each prints a `note:` on stderr. If you need to redo work on a task past that stage (a late blocker review, a new verify), ask the owner to reject it to the needed stage first. Do not work around the refusal.
- **Preview.** Add `--dry-run` to any write to see the files, receipts, refs and stage changes it would make; `--json` gives `{ dryRun, command, ledger, unchanged, files, receipts, refs, stages }`. Nothing is written to the ledger or pushed. A dry run still fetches from origin unless `--no-fetch` is given, and `claim` or `next` may also fetch the integration branch, so local remote-tracking refs can move or be pruned. A write that would be refused is refused the same way in a dry run, with exit 1 and nothing on stdout, and dry runs are refused wherever writes are (for example under `HB_READONLY`).
- **Checkout note.** If a write prints that `backlog/` stays behind because an unsaved file also changed on the ledger, copy your edit of that file aside, run `git -C backlog checkout -- <file>` and `git -C backlog merge --ff-only refs/remotes/origin/hb/backlog`, then reapply the edit and save.

## Which workflow does each job

Outside a workflow node, do project work with an installed workflow that fits it. Each folder in `.archon/workflows/harness/` is an installed workflow, except `.shared`.

- **Refining a task**, including its Grill, task rechecks and repairs: `hb run harness-groom --task <id>`. Draft and repair the task version within that workflow; the coordinator's own stage 3 repair is the exception below.
- **Writing or changing code, tests or docs**, including review repairs: claim the task with `hb task claim <id>` and run `hb run harness-task --task <id>`.
- **Weighing findings**: `hb run harness-adjudicate --task <id>`, or `record <id> adjudication` as the manual fallback.
- **Integrating**: `harness-integrate` where installed, otherwise stage 9 by hand.
- **Building and activating a release**: `harness-release` where installed, otherwise `hb upgrade`.

When no installed workflow fits the job, do not do the work by hand and do not improvise a workflow inside a node. Create a task with `hb task new`, refine it with harness-groom, get the PO's `ready`, claim it with `hb task claim <id>`, and deliver it with harness-task. Following the hb-delivery stages, integrate the delivered branch as stage 9 says and update the project's checkout, then run `hb upgrade` to build and activate a release that contains the workflow, and only then do the work with it. Name the new task in the Implementation Notes of any task waiting for it. Where `harness-groom or harness-task is missing`, follow the hb-delivery stages by hand until a release installs them. A project that holds the harness source changes `components/workflows/`; projects add their own workflows with `hb component add <id> workflows --local <dir>`. A workflow inherited from `hb:default` cannot be replaced.

Agents in projects using the harness never edit or replace a shipped workflow or component, or remove a shipped workflow. Add domain-specific workflows or components of your own and propose changes to shipped ones upstream as improvement ideas or issues.

The following work needs no workflow: reading, answering questions, reporting status, running the project's checks, taking, claiming, heartbeating and releasing a task (`next`, `claim`, `heartbeat`, `release`), recording decisions (ready, accept, reject, delegate, pause, resume) and pushing under the project's rules; an independent Grill, review or recheck by a native subagent under its own `--as`, which stages 2, 3, 6 and 8 accept; and, as an exception, the coordinator's own repair of a task in stage 3, saved with `hb task save` and followed by an independent `recheck`. This rule addresses agents outside a workflow node: a node never starts a workflow, claim or backlog write because of it. The harness does not check which workflow was chosen.

## Rules that do not bend

- One authoritative backlog: this one. Do not keep a second task list.
- The author of a batch never reviews it. Self-review, role-play and fabricated reviewers never count.
- Bind evidence to exact commits. A check you did not run is not evidence; a failing check is reported with its output.
- Workflow nodes are bounded assignments. A node does its stage once, only reads the backlog, and never starts its own delivery process or review panel.
- If a command refuses, the gate is telling you what is missing. Supply it; do not work around it.
- Record friction instead of working around it. When a command, gate, workflow or rule gets in your way, record it with `hb task lesson "<text>" --task <id> --as <you>`, which adds a dated line to that task's Implementation Notes without changing its version or stage, or without `--task`, which creates an idea labelled `improvement` for the PO to triage. A workflow node does not write the backlog: it reports the friction in its output, and the coordinator files it. After each run, `hb run` also files a problem seen in two runs itself, with `hb task improvement --as hb:retrospective`, and reports it in the summary's `retrospective` field; `improvement` in `harness.json` sets it (`retrospective`: `off`, `blocked-only` by default, or `always`; `file_to`: `project` by default, `upstream` or `both`).
- When you need a person's decision, assume they have no context. In about three plain sentences, say what is being done, why it needs them and what each answer would change. Then ask one question, with your recommendation.

## Optimisation log

At least daily and after each batch of acceptances, the coordinator runs `hb runs report`, compares it with the previous period, records each change worth acting on with evidence, proposes and tests adjustments to model sets and effort per step, test selection, parallelism, workflow steps or a new workflow, and measures each against the report before keeping it.

The coordinator keeps the project's optimisation log on the backlog ledger, with `hb task optimise`. An entry names an option the work can take (a model, the number of builds at once, a test rule, how a failed run is handled), its measured effect, its evidence (task and run ids, numbers) and a status: `works`, `fails` or `unclear`. Its weight halves for each half-life since it was last confirmed (7 days unless the project sets `optimisation.halfLifeDays`), so an old result counts for less until it is measured again.

- After each batch of acceptances, add each option the batch shows (`optimise add`, or `optimise confirm <id>` for an entry that exists), with its evidence from the batch: wall time, suite time, review rounds, pass rate and cost from `docs/costs.md`. Name the coordinator with `--as`.
- Measure one or two unclear entries a day. Re-test or archive every entry that `optimise list` marks `re-test or archive`, which is a weight below 0.25; archive with a reason (`optimise archive <id> --reason`).
- When an entry becomes a binding rule, move the rule into the project's instruction file or a backlog task, and archive the entry with that reason.
- A measurement that needs a paid run beyond the accepted work is asked of the owner first, with its cost.
- Private memory holds pointers to entries, not their evidence.

The log only records. It never changes a rule, workflow or setting by itself.

## Without the script

If `.harness/bin/task.mjs` is unavailable, follow the same stages in plain text in the task and say which receipts are missing. The gates will refuse such work until the receipts exist, which is intended.
