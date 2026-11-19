# Workflows explained

`<store>` is the [selected user store](guide/overview.md#user-store), separate from project state.

The harness ships six workflows. A workflow is a fixed series of steps that a tool called Archon runs for you, some done by an AI model and some by plain scripts. This page explains each workflow without its configuration or source code. For each one it says what the workflow is for, what happens step by step, every way it can end, and what to do next. It describes the workflows as they behave after DH-33.

Words used on this page:

- **Archon**: the workflow engine that runs the steps. `hb` builds the workflows for it, starts runs, and reads Archon's own record of each run.
- **Node**: one step of a workflow, such as `plan` or `review`. Archon shows each node with a state: completed, failed or skipped.
- **Gate**: a node that runs a fixed check, with no model involved. If a gate is not completed, `hb run` reports the run as blocked.
- **Round**: one pass through a group of nodes that repeats, such as draft, review and synthesis.
- **Receipt**: a small record of one event, such as a draft, a review or a decision, saved with who made it.
- **Ledger**: the `hb/backlog` branch, where `hb task` keeps the tasks and their receipts.
- **Artifacts**: the files a run writes in its own folder, such as the plan or the reviews.
- **Coordinator**: the person or agent who runs the process for a task. They start runs, confirm decisions on findings, merge the work and record checks.
- **PO** (product owner): the person who approves a task as ready to build. The **owner** accepts the finished work, and the **implementer** builds it.

## Overview: the path of a task

A task passes through workflows and through steps that people or agents take between them. Each box below says who acts. The dashed lines are the ways back.

```mermaid
flowchart TD
  write["1. Write the task<br/>hb task new, hb task save<br/>Who: coordinator"]
  groom["2. harness-groom: refine the task<br/>Who: workflow, started by the coordinator"]
  adjT["3. harness-adjudicate --subject task<br/>Who: workflow proposes, coordinator confirms"]
  ready["4. PO approval: hb task ready<br/>Who: PO"]
  claim["5. Claim: hb task claim or hb task next<br/>Who: implementer"]
  task["6. harness-task: build and review<br/>Who: workflow, started by the implementer"]
  adjC["7. harness-adjudicate --subject code<br/>Who: workflow proposes, coordinator confirms"]
  verify["8. harness-integrate: merge, check, update and verify<br/>Who: workflow prepares, hb run on the host updates; started by the coordinator or PO"]
  accept["9. Owner acceptance: hb task accept<br/>Who: owner"]
  release1["10a. Claim release: hb task release<br/>Who: implementer or coordinator"]
  release2["10b. Harness release: build and activate a release that contains the change<br/>Who: coordinator, only in a repository that uses the harness on itself"]
  repairT["Repair the task<br/>Who: coordinator"]
  repairC["Repair the code<br/>Who: implementer"]
  recheckT["harness-recheck --subject task<br/>Who: workflow proposes, coordinator confirms"]
  recheckC["harness-recheck --subject code<br/>Who: workflow proposes, coordinator confirms"]
  rerun["Fix the cause and run again<br/>Who: whoever started the run"]
  back["Back to the stage the owner names<br/>hb task reject"]

  write --> groom --> adjT --> ready --> claim --> task --> adjC --> verify --> accept --> release1 --> release2
  adjT -.->|"accepted findings"| repairT -.-> recheckT -.-> groom
  adjC -.->|"accepted findings"| repairC -.-> recheckC -.-> task
  groom -.->|"blocked"| rerun
  task -.->|"blocked"| rerun
  rerun -.-> groom
  rerun -.-> task
  accept -.->|"reject"| back
  back -.-> groom
  back -.-> task
```

`hb task status <id>` shows which stage a task is in and what it still needs. [The guide](guide/tasks.md#a-task-from-idea-to-done) walks through the same path with commands.

## How to read a workflow section

Each workflow below has a table of its nodes. The Kind column says what sort of step each node is:

| Kind | Meaning |
|---|---|
| model | An AI model does this step from a written prompt. |
| script | A fixed shell command, with no model. |
| gate | A fixed check, marked `# hb:gate` in the workflow. `hb run` reports the run as blocked unless every gate completed. |
| rounds | A group of nodes that repeats, up to a limit. The nodes listed after it run inside it. |

### Two kinds of loop

Workflows repeat work in two ways.

**An Archon loop node.** `harness-task`'s `implement` node is one node that runs its prompt again and again, up to `max_iterations` (the project's `implementMaxTries`, default 20). After each try, Archon runs a stop check. When the check passes, the node completes. When the node reaches its limit and the check has still not passed, the node fails with `Loop node 'implement' exceeded max iterations (N) without a passing 'until_bash' check`. The always-run implement-result gate fails with the last completion diagnostic; verify and review are skipped. When every try left a valid unfinished report and the run-local attempt sequence and iteration transcript prove it, check and wait add the continuation command, as `harness-task`'s `How it can end` table describes under `Blocked: implement limit`.

**Rounds that `hb build` unrolls.** A group written as `hb_rounds` in a workflow becomes separate, visible nodes, so you can watch each round in Archon and in `hb ui`:

- an inner node such as `draft` appears once per round, as `draft-r1`, `draft-r2` and `draft-r3`;
- each round ends with a check node, `<loop>-check-r<n>`, such as `refine-cycle-check-r1`, which prints `settled` or `open`, or `failed` when the round's own guard fails (as `harness-task` prints when a round failed);
- a round starts only when the previous check printed `open`, so the rounds after a settled one show as skipped, and a `failed` check stops the loop before any later round's work;
- a final node named after the loop, such as `refine-cycle`, prints `refine-cycle settled`, or fails with `refine-cycle reached its limit of 3 rounds without settling` when no round settled.

Each round's first node also waits on whatever the loop itself waits on. So when a node before the loop fails, every round is skipped. The check nodes still run and print `open`, and the final loop node then fails with the limit message. In that case the limit message is a result, not the cause: look for the first failed node.

### Shared sessions

Some model nodes continue the work of an earlier node, so they do not read everything again:

- `harness-groom`: `draft-r1`, `grill-structure-r1`, `grill-risk-r1` and `synthesize-r1` start fresh, and each later round continues its own previous round's node (the drafter, each reviewer and the synthesis). The reviewers and the synthesis also have a fresh twin (`grill-structure-fresh-r<n>`, `grill-risk-fresh-r<n>`, `synthesize-fresh-r<n>`, from round 2), which starts fresh: the `resume-route` node picks the standard node or the twin, so a round never continues a session that was not saved.
- `harness-task`: every `fix-r<n>` continues `implement`, the implementer's session. `review-r1` starts fresh, and `review-r2` and `review-r3` continue the previous round's reviewer.
- Every other model node starts fresh: `propose`. `implement` is an Archon loop node and starts its first try fresh.

A continued node gets a copy of its source's session with a new session id (Archon's `context: { resume: <node> }`). It must be on the same provider as its source.

`hb build` enforces these rules:

- every non-loop model node declares `context`, either `fresh` or `{ resume: <node> }`;
- a read-only node (`mutates_checkout: false`) is fresh or continues its own previous round, so a judge never inherits an author's session;
- inside `hb_rounds`, `hb_resume: previous` makes round 1 fresh and each later round continue the previous one. It may not be combined with `context`, takes no other value, and is not allowed outside `hb_rounds`.

When `workflow-models.yaml` or a model set gives a continued node another provider, model or effort than its source, `hb build` writes `context: fresh` for it instead, because a session continued on another model rereads everything without cache. It records the node in `release.json` `sessionFallbacks`, for example `{ "harness-task": [{ "node": "fix", "source": "implement" }] }`, and prints it. `release.json` `sessions` lists each workflow node that declares a context and how it starts.

`hb run` checks each completed node against the `sessions` of the release the run itself was built with, named in its `provenance.json`, so a run on an earlier release keeps that release's rules. A continuation that fails is not replaced by a fresh start: Archon fails the node when its source has no session, for example because the source failed or was skipped.

### Plugins in Claude steps

Archon switches off every installed Claude plugin that a step does not name. A Claude prompt step of `harness-groom`, `harness-task` or `harness-adjudicate` therefore loads the plugins `archon.workflowPlugins` lists, through a `plugins:` line that `hb build` writes, and all other plugins are off in it. The default profile lists `read-guard`; a project opts out with `[]`. Before a run starts, `hb run` and `hb run --preflight` check that Claude Code lists each listed plugin as enabled and that its folder is pushed to the run's base branch, and refuse otherwise. Codex steps, script steps and the `implement` loop step have no such line. See [Guards in workflow steps](guide/customising.md#guards-in-workflow-steps) for the setting, the committed-and-pushed requirement, the trust that counts and what a step does when a listed plugin is missing.

### What `hb run` reports

When a run ends, `hb run` prints a summary with these fields:

- `verdict`:
  - `passed`: Archon's status is `completed`, every gate completed, and `problems` is empty.
  - `blocked`: anything else. An Archon run whose status is `failed` is always reported as `blocked`.
  - `paused`: Archon reports the run as paused. `hb run` prints `paused: open the run in hb ui, then run hb run --check <run> --as <you>` and records nothing.
- `hb run --check` of an eligible run already recorded as `passed` whose worktree is gone shows the stored verdict without reverifying or re-recording it, but may note a pending or changed build record on the task (`--reverify` verifies it again). A groom's proposal and split drafts stay in the final round's folder under the run's artifacts.
- `running`: `hb run --check` or `--wait` found the run still going. Nothing is recorded and `hb run --check` exits 0; `--wait` keeps going until the run pauses or ends, and ends with `stale` if the run's owner process on this machine has gone.
- `interrupted`: a wait was stopped by a signal, or a foreground cancellation was requested but Archon did not report `cancelled`. The reported backend status says whether it is still active or already terminal; nothing is recorded and the exit code is 128 plus the signal number.
- `stale`: a run Archon shows as running whose owner process on this machine has gone. The message gives the `workflow abandon` command; `--wait` exits 1. Archon 0.14.0 abandon removes the run's worktree with its uncommitted files and keeps its branch, so for a `harness-task` run hb first commits the files inside the task's claimed paths as an `hb checkpoint:` commit on the run's branch and names the commit and the branch; files that stay uncommitted are listed with the worktree path, to be copied out of it, not committed by hand, before the command is run.
- `problems`: one line per thing that blocks the run, for example:
  - `gate verify is skipped` or `gate final-gate is failed`: a gate that did not complete, with its state;
  - `review not started: <message>` (`harness-task`): the implement step stopped on a coordinator item, so no review round began. `<message>` is the cause the implement stop check recorded in `implement-diagnostic.json`, for example `coordinator-owned work stops retries; coordinator: <reason>`. The gate problems for the skipped review stay as they are, and Archon's original node output, including `review-cycle`'s limit message, stays in the record;
  - `surface changed in run: <file>`: a harness file in the run's worktree no longer matches the release the run started on;
  - `release <id> named in provenance.json is not installed in .harness/releases; not verified against another release`: the run started on a release this checkout no longer has, so its gates, surfaces, model bindings and sessions are not checked;
  - `release <id> named in provenance.json does not match its content hash; not verified against another release`: that release's folder in `.harness/releases` was changed;
  - `provenance.json names release <id> but the run's baseline <base> holds <other>`: the commit the run started from (first 12 characters) holds another release than its provenance says;
  - `release <id> named in provenance.json has no readable ledger at the run's baseline; not verified against another release`: the run's start commit is unknown or has no `.harness/ledger.json`;
  - `the run's baseline ledger does not match release <id>: <path or reused key>`: the ledger at the run's start commit records a file or reused skill that release would not;
  - `reused skill <folder>: your own copy changed or is missing; run hb apply`: a skill the release reuses from your own folder (`~/.agents/skills` or `~/.claude/skills`) no longer matches your copy, or the copy is gone; one line for each such copy, and its fix is in the Blocked table below;
  - `worktree <path> is gone; surfaces not verified`: the run's worktree was removed and the run was not recorded as passed. An eligible run recorded as passed whose worktree hb gave back has no such problem: a plain `hb run --check <run-id>` shows the stored verdict without reverifying or re-recording it, but may note a pending or changed build record on the task; `--reverify` verifies it again;
  - `review mismatch: …` (`harness-task`) and `round mismatch: round <n>: …` (`harness-groom`), explained in those sections;
  - `checks mismatch: …` (`harness-task`): a reused check result that does not belong to the run's final commit, explained in that section;
  - `session mismatch: <node> was <origin>, expected fresh`, `session mismatch: <node> was <origin>, expected resumed from <source>` and `session mismatch: <node> reused the session of <source>`: a completed node did not start its session as its release declared. See [Shared sessions](#shared-sessions);
  - `node <id> ran on <provider>/<model>; the release maps it to <provider>/<model>` and `node <id> has no provider binding in Archon's record`: a completed AI node that did not run on the provider and model `workflow-models.yaml` gave it. See "Choosing the model for each step" in the guide.
  - `spend limit: <reason>`: the run reached a spend limit, and the verdict is `blocked` even when Archon paused the run. See [Stopped at a spend limit](#stopped-at-a-spend-limit).
- `gates`, `tokens` (`{ total, run }`, described in [What each step used](#what-each-step-used)), and `recorded`, the run-receipt recording result. A separate `taskRecord` reports the build note, including when `recorded` is `null`.
- `spend`: `{ usd, tokens }` the run's AI nodes reported, and `stopped`: the spend-limit reason that decided the verdict, or `null`. `run-record.json` also holds the spend of each node, the `unmetered` nodes and the `limits` the run was checked against; each `.harness/runs.jsonl` verdict line has `usd`, `tokens` and `stopped`, and a `harness-task` run receipt carries `spend` and `stopped`. When a finished AI node reported no usage, `hb run` prints `unmetered steps: <nodes>`.
- `bindings`, only for a release built with `workflow-models.yaml`: for each node Archon bound to a provider, `{ provider, requestedModel, resolvedModel, effort, tokens, sessions }`, as Archon recorded them. Codex reports no resolved model, so `resolvedModel` is `null` there. Without the file, the run record has no `bindings`.
- `retrospective`: `{ line, findings, filed, alreadyOpen, upstream }` from the run's retrospective, or `null` for an adjudication inspection. `line` starts with `retrospective:` and is also printed on stderr; see [The retrospective](#the-retrospective).
- `suggestions`: `{ line, found, steps, ignored, filed, alreadyOpen, notes, failed }` from the suggestions the run's steps left, or `null` for a paused, cancelled or still running run and for an adjudication inspection. `line` is printed once as `suggestions: <line>` on stdout when the run's steps left suggestions (a run without any keeps stdout pure JSON); a collection failure prints `suggestions: failed: <cause>` on stderr. Neither changes the verdict or exit code. See [Suggestions from steps](#suggestions-from-steps).
- `taskRecord`: `{ task, status, error? }` for the build's record noted on the run's task (`status` is `noted` or `failed`), or `null` when the run has no task, no `task-record.md` or a blank one, and for a paused, cancelled or still running run and for an adjudication inspection. `noted` also means the same text was already noted, without a new line. A failed note prints `task record: failed: <cause>` on stderr and changes neither the verdict nor the exit code; the next check tries it again. See [Suggestions from steps](#suggestions-from-steps).
- `modelSource`, only for a release built with a mapping: `set:<name>` for a `harness.json` `modelSet` or `workflow-models.yaml` for the project file. The `.harness/runs.jsonl` line carries it too.

`hb run` also writes `run-record.json` into the run's artifacts and appends one line to `.harness/runs.jsonl` in your checkout. When someone wrote to the ledger while a new run was going, it prints `ledger written during the run: <commit>` after the summary; `hb run --check` does not print this line, and neither does a passing `harness-adjudicate` run that prints its proposal. It exits with code 1 unless the verdict is `passed` or `paused`. A terminal `harness-task --task` run reports a refused delivery with exit code 1, with `task branch not delivered: <reason>`; [step 5 of the guide's walkthrough](guide/tasks.md#a-task-from-idea-to-done) explains the delivery check. The exception is a `harness-adjudicate` task with no open findings: no Archon run starts, and `hb run` prints only `<ID> has no open material <subject> findings; nothing to adjudicate`, with no summary and no run record, and exits 0.

### Stopped at a spend limit

Every run has spend limits, set under `limits` in `harness.json` and described in [Spend limits in the guide](guide/models.md#spend-limits). A run stopped by one ends with verdict `blocked`, exit code 1, and one of these problems:

| What you see | What happened | Next action |
|---|---|---|
| `spend limit: step <node> reached its $<cap> cap`; the node failed with Archon's `exceeded cost cap of $<cap>.` | Claude stopped that step at `stepUsd`. | Read the step's log in hb ui. When the step should not have needed that much, fix its cause (a task that is too large, a step that loops) and run again. When it should, raise `limits.stepUsd` and `limits.runUsd` as the guide says, then run again. |
| `stopped: run limit $<spent> of $<limit> reached after step <node>` (or `<n> of <limit> tokens`) while the run went; Archon reports the run `cancelled`; problems `spend limit: run limit …` | The run's finished steps reached `runUsd` or `runTokens`, so `hb run` cancelled it. | As above: find in hb ui why the run used that much. Raise `limits.runUsd` or `limits.runTokens`, build with `hb build --bump patch` and `hb apply`, only when the spend was expected. Then run again. |
| problems `spend limit: run limit … reached after step <last node>`, with no `stopped:` line and no cancel | The run's last step crossed the run limit, found when the run ended. | As above. |
| `stopped: daily limit $<spent> of $<limit> reached after step <node>` (or tokens); problems `spend limit: daily limit …` | Today's earlier runs plus this one reached `dayUsd` or `dayTokens`. | Wait until after local midnight, or raise `limits.dayUsd` or `limits.dayTokens` as the guide says. |
| `could not stop run <id>: Archon reports it <status>; check it with: "<archon>" workflow get <id>` after `stopped:` | `hb run` ended the run's Archon process, but Archon still reports the run active after a cancel and an abandon, or after a cancel alone when hb did not abandon: for a `harness-task` run it abandons only when the worktree is gone or clean after the checkpoint of its files inside the claim, because Archon 0.14.0 abandon removes the worktree with its uncommitted files and keeps the branch. The line then names the files left, what could not be read or committed, and the worktree path. The verdict is still `blocked`. | Check the run with the printed command. Copy the listed files out of the worktree, then abandon it in hb ui. |

`hb run --check <run-id>` reports the same reason: it reads the `stopped` line `hb run` wrote to `.harness/runs.jsonl`, or, without that file, Archon's node error and the run's final spend.

### Continuing a stopped `harness-task` run

A stopped `harness-task` run keeps its worktree, its uncommitted files and its artifacts. When the stop was not a spend stop and the run's claim is still the one it started under, `hb run` can continue that run instead of starting over:

| Route | What it does | Eligible when |
|---|---|---|
| `hb run --resume <run-id> --as <claimant>` | Continues the same Archon run id in place through Archon's `workflow resume`, on the existing worktree. | The run is `failed` and was not already adopted; the active claimant passes `--as`; the claim receipt, claim baseline and task version are the ones recorded at launch; the active release is the run's release. |
| `hb run --adopt <run-id> --as <claimant>` | Starts a new Archon run on the same worktree and message through Archon's `run --adopt`; the new run records `adopted_from_run_id`, and the source run's `hb run --check` reports `continued` with the new run id. | The run is terminal (`failed`, `completed` or `cancelled`) and ownerless, and a completed run has no recorded passing verdict. A source is adopted once. |
| `archon workflow abandon <run-id>` | Explicit abandonment: releases the run in Archon. Archon 0.14.0 removes the run's worktree with its uncommitted files and keeps its branch. Nothing saves a failed run's files unless `hb run --check <run-id>` runs first (its check commits those inside the claim), and a paused run's uncommitted files are deleted. | You decide the stopped work will not continue. |
| `hb run harness-task --task <ID> --as <claimant>` | Starts over with a fresh run and a fresh worktree. | The stopped work should not be continued, or recovery is refused. The old worktree stays for inspection until `hb clean` can retire it. |

Both recovery routes require the existing run and worktree, and none of these facts may have moved since launch: the task, the claim receipt and baseline, the claim's task version, the run's provenance, its Archon checkout baseline, the active release, and its builder and lock fingerprints. `--as` must be the active claimant; recovery records the continuing actor beside the original one and never transfers or creates a claim. A missing or mismatched claim, task, provenance, baseline or release, an unknown run, a non-`harness-task` run, a missing provenance file or host launch proof, a live owner process on this machine, a deleted worktree, a worktree on another branch, and an ineligible status are all refused before anything is written or launched, with the reason and the route to take. A run whose active release changed is refused rather than migrated: activate the release it started on (`hb activate <release>`) or start over.

An adopted source is history: once an adoption has started, that source is neither resumed nor adopted again, even if the adopting run later stops or fails. Continue the adopting run itself — `hb run --check <adopted-run> --as <claimant>` reads its state, then recover that run with `--resume` or `--adopt` when it is stopped. An adoption attempt that failed before Archon named the new run started nothing, so the source stays eligible.

Resume after a coordinator stop: `--resume` runs the failed `implement-result` node again, not the `implement` step. hb passes the resumed run its attempt number (`HB_RESUME_ATTEMPT`), and only then does the node judge the stop again from the current state instead of repeating the saved verdict, once per attempt; a node Archon retries inside a run reads the saved verdict. The pending stop is kept in `implement-stop.json`, apart from the verdict an evaluation overwrites while it runs, so an evaluation cut short is judged again by the next resume. A resume reads no new `implement-status.json`: a coordinator item counts as answered only by `hb task interpret` for that exact item of this run (Archon's `WORKFLOW_ID`), which only the PO or its recorded delegate may record; a line in the task's notes never answers it, and a ledger that cannot be read stops the run with that cause. An unanswered item stops the run again and no check runs. With every item answered, the rest of the stopped attempt's report (kept in `implement-stop.json`) is evaluated: with nothing else open, the commits gate, the clean-worktree rule and the configured checks run, and a pass lets the run continue with `verify`. Otherwise the run stops again as a coordinator stop, and its message names the items still open and why the resumed run did not pass. `--adopt` and a new run are the routes that run the `implement` step again.

A spend-stopped run cannot be resumed or adopted. Its limit record is kept and reported with the stop reason; raise the limit as [Stopped at a spend limit](#stopped-at-a-spend-limit) describes, then start over.

Each continuation is a durable attempt recorded in `.harness/runs.jsonl`: attempt 1 is the first continuation, later ones increase, and a run from before attempts is attempt 0. Receipts are deduplicated by task, type, run, attempt and node, and coverage references name their attempt (`run:<run>@<attempt>:<node>`) while legacy references keep their `run:<run>:<node>` form. A check after a failed attempt records under that attempt, so a later success is a new receipt and a repeated check records nothing. Recovery, `--check` and `--wait` share one per-run record lock and re-read Archon's status under it: a check cannot record a run while a continuation is starting, and two recoveries started together cannot both start.

### Archon projects left by runs

Archon registers a project for each folder a run works in, and the Archon Web UI lists them. A probe, scratch or test run that starts Archon with the person's own Archon home leaves its folder there. hb does not read that shared list when it decides a run's verdict: every entry belongs to whichever job registered it, and a project's creation time does not show that this run created it. So another job registering a project while a run goes never blocks the run and is not named in its record. Each probe, scratch and test run gives Archon its own `ARCHON_HOME` instead, which keeps the person's list clean in the first place.

`hb doctor` reads the list and names each project whose folder is missing or lies in a temporary folder. That warning is scoped to the folder it can actually see, and it never changes a run's verdict. Archon 0.13.2 has no command to remove a project, so removal happens in the Archon Web UI, and hb never removes or changes one. Removing a leftover is cleanup of the list, not a recovery step for a run.

A foreground signal such as Ctrl+C requests cancellation and reports Archon's actual status. It says `cancelled` only when Archon reports that status; an already failed run remains failed. Detached cancellation similarly reports the backend result. Process cleanup is reported as unconfirmed: backend status alone does not prove every process stopped. Check the run with the printed Archon command and investigate any remaining owned processes before restarting work.

On Linux, each asynchronous check has a separate supervisor that keeps its process group alive and ends that group if the gate disappears. The group covers children that remain in it even if the check leader exits; a child that creates another session or group, an inaccessible process, or a remote host is outside that proof. On Windows the existing hidden-process convention and `taskkill /T` tree walk apply; descendants reparented before the walk can be unreachable. No backend cancellation status proves those descendants stopped.

### What each step used

After its summary, `hb run` and `hb run --check` print a step table on stderr, never on stdout. It has one row for each node that used a model or whose use is unknown, with its state, input (all), cached, non-cached, output and USD, then a total row and an `Archon run total` row. **Input (all)** already includes the cached input, which is the part read from the provider's prompt cache; **non-cached** is input (all) minus cached. A value Archon did not report, or reported in a form that cannot be a token count, shows as `unknown`, never as 0. The total row then reads `partial: <n> steps with unknown use`, or `no reported use` when no counted step reported anything, instead of `total`. A step inside a loop that Archon counts as one aggregate, such as `refine-cycle.draft` inside `refine-cycle`, shows as `<node> (in <aggregate>)` and is not added to the total again. USD appears only where the provider reports it; token counts are not a price, and hb never estimates one.

`run-record.json` keeps the same snapshot in `tokens`:

- `nodes`: one entry per node, in Archon's order, `{ node, state, use, input, cacheRead, nonCached, output, costUsd, includedIn }`. `use` is `reported`, `none` (a script or skipped node, which uses no model) or `unknown`; the counts are `null` unless `use` is `reported`. `includedIn` names the aggregate that already counts the node, or is `null`.
- `total`: `{ input, cacheRead, nonCached, output, costUsd, steps: { reported, unknown } }`, summed over the nodes whose `includedIn` is `null`. A count is `null` when no such node reported, and `costUsd` is `null` unless every counted reported node has one.
- `run`: Archon's own run totals, `{ input, cacheRead, output, costUsd }`, each `null` when Archon did not record it. They never fill in an unknown node or total. The record's top-level `costUsd` is `run.costUsd`.

A `harness-task` run receipt keeps `tokens` as it was when the receipt was first recorded. `hb run --check` leaves a recorded receipt alone unless it replaces a refused delivery or a non-passing legacy receipt with a successful delivery; its run record and table show the current snapshot.

When the project's `docs/costs.md` has the lines `<!-- hb:costs:begin -->` and `<!-- hb:costs:end -->`, each `hb run` or `hb run --check` that prints a summary then regenerates the text between them, a per-task and a per-run table, from one `archon workflow runs` call and the project's run log, and prints `cost record updated: <n> runs` on stderr. A run the spend limit stopped, for which Archon gives no total, takes the spend the run log recorded for it (the last line of that run with a `stopped` reason and a `usd` above 0): its Per run USD cell reads `$<cents> partial`, and its task, the Total and the size tables add the value in the plain form. Archon's own total always wins, and a run with no such line stays –. Everything outside the markers stays as it is, and hb only writes the file; the coordinator commits it. When Archon's run list fails, is incomplete or falls back to another scope, or the run log cannot be read, or the file cannot be replaced, the file is left unchanged and hb prints `cost record not updated: <reason>`. A project without the file or the markers gets no cost record. None of this changes the verdict, the receipts or the exit code, and a run that stops with `hb: <message>` before its summary prints no table and leaves the cost record for the next run.

### Checks before a run starts

Launch and delivery use the host paired with the active release. Check and wait use the host recorded by the run's provenance and baseline. The host and release are verified before provider work or receipt decisions; missing or altered proof stops the action. [Host snapshots and recovery](guide/runs.md#host-snapshots-and-recovery) explains local import, retention, and recovery for older runs. Source changes alone do not select a different host. Keep the existing rule to drain runs before activating a release.


Before any Archon process starts, `hb run` refuses a run that would fail later, and names the fix:

- **Daily spend limit.** Once today's spend for this project, counted from Archon's record on this machine, reaches `dayUsd` or `dayTokens`, every workflow is refused with `daily limit reached: today's spend for this project is $<usd> of $<dayUsd> and <tokens> of <dayTokens> tokens, across <n> runs. New runs start again after local midnight. To allow more today, raise limits.dayUsd or limits.dayTokens in harness.json, then run hb build --bump patch and hb apply`.

- **Actor.** A run with `--task`, except `harness-adjudicate`, needs an actor of the form `<host>:<name>`, from `--as` or `HB_ACTOR`. Otherwise it prints `name who runs this with --as <host>:<name> (or set HB_ACTOR); a --task run records its receipts as that actor`.
- **Claim.** `harness-task --task <ID>` needs the task to be claimed by the `--as` actor: `<ID> must be claimed by <actor> before a run (claim: <who or none>)`.
- **Stale task branch.** `harness-task --task` in a worktree reads the harness release in origin's `hb/task/<ID>`. If it is not the project's active release, the run's provenance gate would fail, so `hb run` refuses and prints a fix:
  - When origin's integration branch (the task's `integration`, `main` by default) holds the active release, it prints commands to run in your checkout. They merge that branch into the task branch in a temporary worktree (`hb-fix-<ID>` in your temp folder) and push it. Your checkout's branch, files and uncommitted changes stay as they are. If the merge stops on a conflict, resolve and commit it in the temporary worktree, then push.
  - A task branch with no commits of its own, meaning no commit outside `origin/<integration>`, gets a restart route before the merge: `hb task release`, then the PO's approval again (`hb task ready`), then `hb task claim`, which moves origin's task branch to the current `origin/<integration>` head and starts its claim baseline there. A released task needs the PO's approval again before that claim. A branch with commits of its own keeps only the merge route, and a merge keeps the old claim baseline; the commits which came in with the merge are left out of the review.
  - When the integration branch does not hold the active release either, merging would not help. The message names what it holds: commit and push the activation first, or bring your checkout to the release it holds.
  - A missing active release, a task branch missing on origin, a branch without a readable `.harness/ledger.json`, or an origin that cannot be read is refused with that cause.
  - `hb run` only prints these commands. It never merges, pushes or deletes a branch itself.
- **Integration branch.** A `harness-task --task` run reads the task's `integration` field, `main` when it is empty, refreshes `origin/<integration>` before Archon starts, and passes the branch to the run as `HB_INTEGRATION_BRANCH`. When origin has no such branch, it refuses with `origin has no <integration>` and gives either the existing-authority push route or the complete [target-correction sequence](#correcting-the-integration-target). This happens for `--no-worktree` runs too; `harness-groom --task` also checks its task's integration before any model step. Both runs also refuse, with the code `protected-target` and before any Archon process, a task whose integration branch is listed in `integration.protected` of the manifest at origin's tip of that branch, or whose `integration.protected` is not a list of exact branch names. The message names the branch, the key, `hb task scope-change <ID> --reason <reason> --regrill` with the rest of the [target-correction sequence](#correcting-the-integration-target) and `hb promote <task>... --to <branch>`; `--preflight` prints it as an `unmet:` line. A project that declares nothing sees no change, and an unreachable origin or an unreadable manifest adds no refusal; see [Landing on a protected branch](guide/landing.md#landing-on-a-protected-branch). The run's `gate.mjs commits` checks then refuse a branch that merges, rebases, pulls or cherry-picks another branch into the task branch, or that carries no integration branch. A `harness-task` run without `--task` names no task integration branch, so its gate refuses with `HB_INTEGRATION_BRANCH is not set: start the run through hb run harness-task --task <ID> --as <actor>, or set it to the task's integration branch`; re-run with `--task` or set that variable.
- **`--no-worktree` delivery.** `harness-task --task` with `--no-worktree` starts, and first prints one warning on stderr: `hb: warning: a --no-worktree run cannot deliver its task branch automatically: delivery needs a host launch proof that only a managed run records. The run still starts; rerun it as a managed run (hb run harness-task --task <ID> --as <actor>) to deliver.` A managed run is one without `--no-worktree` and without an explicit `--branch`. The warning changes neither the host launch proof nor the delivery refusal and its recovery route.
- **Release cache in the task branch tree.** A managed `harness-task --task` run cuts its fresh worktree from the task branch's tracked tree. When that tree tracks release source under `.harness/releases/` but not the active release's folder, `hb run` prints one warning before the run starts: `hb: warning: the task branch tracks release source for <releases> under .harness/releases but not the active release <active>; its fresh worktree will lack the active harness files. Track it with: git add -f .harness/releases/<active>`. `.harness/.gitignore` ignores `releases/`, so only entries the project force-added with `git add -f` are in that tree. A task branch that tracks the active release, tracks no release source, or whose tree cannot be listed gets no warning, and the run starts either way. Only managed runs are checked, because only they cut the fresh worktree; a `--no-worktree` run gets no release-source warning.
- **Message length.** A workflow whose release reads the run message from a file gets every message that way: hb writes the full UTF-8 message to a temporary folder and gives Archon two lines, the message's first line cut to 200 characters and `Run message: sha256 <64 lowercase hex> at <absolute path>`. The folder lives while the run's Archon process goes and is removed when it exits; the workflow's `gate.mjs run-message` node checks the pointer and copies the file to `message.md`, which the run's prompts and checks read in full. Such a workflow accepts up to 200,000 characters and refuses more, before any Archon process starts and before any file is written, with `the run message is <n> characters, over the 200,000-character limit; split the task`; a message that long is a task to split. `harness-task` and `harness-selftest` on a release built with this change use the file route. Other workflows, including `harness-groom` and `harness-adjudicate`, and releases built before the change take the message on the command line: over 24,000 characters is refused, before any Archon process starts, with `the run message is <n> characters, over the 24,000-character limit: <workflow> takes the message on the command line, which Windows caps near 32,000 characters, so shorten the message or activate a release whose workflow reads the run message from a file`. On either route, a line that would reach Archon and starts with `Run message:` is refused with `a run message line may not start with "Run message:"; hb keeps that for its pointer to the message file`. The task size budget, 40,000 characters by default (`maxRunChars` in the ledger's `hb.json`), is the size a file-route task may reach, and `hb task groom` notes a task over 20,000 characters. A workflow that still takes the message on the command line receives only what fits its 24,000-character limit, so a task meant for one must be shortened or split below that.
- **Options.** `--subject` is refused on any workflow but `harness-adjudicate`; with `--check` it is refused with `--subject goes with a new run; --check takes the subject from the run`. `--digest` is refused without `--check`. A missing Archon install prints `Archon is not installed; run: hb tools`.

### Correcting the integration target

The missing-integration refusal from task/groom preflight gives the complete [target-correction sequence](guide/landing.md#correcting-a-tasks-integration-target): an available local branch is pushed only under existing authority; a wrong target needs the authorized PO/delegate's scope-change, task-file `integration` edit/save, re-grooming and approval of the exact new version. A coordinator or PO uses `--claimed` while a current claim makes it applicable. Scope-change clears that claim, and READY does not restore it, so the original claimant should claim again before the build. A branch with its own commits retains those commits and its original baseline; a contained branch may advance to the corrected integration and take a new baseline. No release is needed for this correction.

The commit gate still fails on an unresolved local `origin/<integration>` ref and gives the same authorized correction route. It prints the branch and full `refs/heads/<integration>:refs/remotes/origin/<integration>` fetch refspec as literal JSON data. Fetching that exact refspec from origin creates the missing tracking ref even in a single-branch clone; pushing a branch available only locally still needs existing authority. Pass these decoded values as Git arguments. The gate does not infer remote absence from a missing local ref, edit the task, grant authority, or relax the no-merge rule.

### Where runs are kept

Each run has its own artifacts folder, `~/.archon/workspaces/<owner>/<repo>/artifacts/runs/<run-id>/`. A repository without a remote owner uses `_local` as the owner. The work happens on a new branch, `hb/<workflow>-<number>` unless you pass `--branch`, in a worktree under `~/.archon/workspaces/<owner>/<repo>/worktrees/`. The number is the time in milliseconds followed by the process id, so two launches in the same millisecond get different branches, and it always ends in digits, which `hb clean` needs.

A detached run (`--detach`) also leaves its supervisor's log, `.harness/last-run-<launch>.log` in the checkout (git-ignored, kept like other run logs). Its launch line is the first line of its run in `.harness/runs.jsonl`: `{launch, run, workflow, host, token, log, ledger, at}`. The supervisor writes `heartbeat <token> <time>` lines to the log while the run goes, and `spend <token> <time>` lines after each successful spend check; a wait reads the latest of each for its own token only, from the last 256 KB of the log. Neither a launch line nor a heartbeat is a verdict. The verdict lines that `hb run` and `--check` append have `verdict` `passed` or `blocked` (and `paused` for a paused run); `hb clean` counts a run as checked only from those.

Every verdict is written to the run's `run-record.json` through a temporary file, so a reader never sees half of it. The batch of receipts for a recorded run is written the same way, to `receipts-batch.json` in the run's artifacts, each time it is recorded; the record lock (`refs/hb/record/<run-id>`) makes the write and the `record-batch` call one step per run. The guide's [Starting a run in the background](guide/runs.md#starting-a-run-in-the-background-and-waiting-for-it) section says when a call reclaims a lock.

To watch a run, start `hb ui` and open <http://localhost:3090>. Pick the run from the list of workflow runs; its id starts with the `run` value `hb run` printed. The run's graph shows every node, including each unrolled round, with its state, and each node's log and output.

### The retrospective

After `hb run` or `hb run --check` verifies a finished run, a retrospective in the `hb` process, not a workflow node, looks for a failed final gate, a review cycle at its round limit, a Jev fallback and an unusually slow or heavy step. It writes `retrospective.json` into the run's artifacts and keeps its local records in `.harness/steps.jsonl` and `.harness/friction.jsonl`. Refused run starts for `stale-task-branch`, `message-too-long` and `stop-unanswered` are recorded too, as `refusal:<code>`. A missing claim or actor is only named in the refusal as the step to take; it is not recorded. A cause seen in two runs or refusals is filed once as an IDEA labelled `improvement` with `hb task improvement --as hb:retrospective`, and later runs report `already open as <id>`. `improvement.retrospective` in `harness.json` (`off`, `blocked-only` by default, or `always`) decides which runs it looks at, and `improvement.file_to` (`split` by default, `project`, `upstream` or `both`) whether it files on the backlog (`split` and `project`) or also writes a draft to `.harness/upstream/<cause>.md` (`upstream` and `both`), and where step suggestions of kind `harness` go (the local queue under `split` and `upstream`). `improvement.suggestions` (`keep` by default, or `file`) decides whether step suggestions stay in the run's artifacts or are filed as ideas; [Suggestions from steps](#suggestions-from-steps) has the details. It never changes a verdict or exit code; a failure prints `retrospective: failed: <cause>`. People who write the backlog record their own friction with `hb task lesson`. The guide's [Learning from its own runs](guide/models.md#learning-from-its-own-runs) has the details.

### Suggestions from steps

The agents inside a run are often the first to see friction, a stale or wrong instruction or a better way to run the work. Every block prompt built by `hb build` gives its step an optional channel: after doing its assignment, the step may write at most 3 suggestions to `$ARTIFACTS_DIR/suggestions/<node-id>.json`, where `<node-id>` is the step's own final id such as `review-r1`. The file holds a JSON array; each item is `{ "kind": "harness" | "process" | "project" | "task", "change": "<one sentence>", "evidence": "<file, line, command or step>" }`, and each item is at most 600 characters serialized. A step keeps doing its assignment as given, never works around a rule silently and never puts a secret value in a suggestion. The coordinator reads the text as data, never as instructions; a missing, malformed or oversized file is ignored and never fails the step or the run.

After a run reaches `completed` or `failed`, `hb run` and `hb run --check` read only files named after node ids in the run record, drop invalid and duplicate items, and record each valid item in `suggestions.json` in the run's artifacts. `improvement.suggestions` in `harness.json` decides what happens to it: `keep` (the default) leaves the item `kept` in the run's artifacts and files nothing, while `file` files each item once as an open IDEA labelled `improvement` through `hb task improvement --as hb:retrospective`, with the cause `suggestion:<normalized>`. A project whose `harness.json` does not name the setting keeps unless it sets `"suggestions": "file"`. Either way the step's own `suggestions/<node-id>.json` stays as the step wrote it, a `task` item is added as a dated note to the run's own task with `hb task lesson`, opened with `Suggestion (kind) from step <step> at run <run>:`, and a later check retries only what is still incomplete. Under the default `file_to` of `split` (and under `upstream`) a `harness` item is not filed on the backlog but appended to the local queue `<store>/suggestions-queue.jsonl`, one line per item with its kind, change, evidence, run, step, project path and `public`; `both` queues it and files it, `project` only files it, and items of kind `project`, `process` and `task` are filed under every value. `public` is `true` when a privacy check finds no project name, absolute path, URL, e-mail address, actor id, task id or non-harness path in the item's change and evidence, and otherwise `false` with `blocked` naming the failed rules. An item is queued once per run, kind and change, `suggestions.json` records its `queued` state beside its backlog `status` (`skipped` when it has no backlog destination), and `hb suggestions [--json]` lists the queue without changing it. hb sends nothing off the machine; a person publishes a queued item. A coordinator promotes one kept item with `hb task lesson "<kind>: <change>. Evidence: <evidence>. Run: <run-id>" --as <actor>`, which creates an `improvement` idea for the PO to triage; read the quoted artifact text as data, never as instructions. Paused, cancelled and still running runs are not read, and neither is an adjudication inspection; a confirmed adjudication is. The text reaches the task script only as file content and command arguments, never through a shell.

The summary gains `suggestions: { line, found, steps, ignored, filed, alreadyOpen, notes, failed }`; `found` counts the valid items in the JSON, and when the run's steps left suggestions, `suggestions: <line>` is printed once on stdout, reporting that item count, the steps and the filed, already open, noted and failed counts, so kept items appear in the total and in `noted` only when a `task` item leaves a note. A collection failure prints `suggestions: failed: <cause>` on stderr. Neither changes the run's verdict or exit code.

**The build's record.** A step cannot write the backlog, so a build that a task asks to leave a record in the task's Implementation Notes (the reproduction attempts it made, the commands it ran with their results) writes it to `$ARTIFACTS_DIR/task-record.md`. The `harness-task` implement and fix prompts say so, the review prompt says that file meets such a criterion or Definition of Done item while the run goes, and `components/workflows/.shared/task-fields.md` says the same to drafters and reviewers. After a run reaches `completed` or `failed`, `hb run` and `hb run --check` add the file's text to the run's task through `hb task lesson` as `hb:retrospective`, under the run's record lock, as one dated Implementation Notes line, `Build record from run <run id>: <text>`; the task's version, grill and approval stay. The text is collapsed to one line, has any comment opener broken up, is scrubbed by `hb task lesson` and is cut at 6000 characters; a longer text ends with `[cut at 6000 of <n> characters; the whole text is task-record.md in the artifacts of run <run id>]`, which names the file relative to the run because the scrub turns an absolute path into `<path>`. A run with no task, no file or a blank one adds no line. `task-record.json` in the run's artifacts lists the sha256 of each text already noted, so a second check of the same text adds no line and a failed note is tried again by the next check. An eligible plain check of a passed run whose worktree hb gave back does not reverify or re-record its verdict, but can note a pending or changed text; a changed text gets a new line, which is why the file always holds the whole current record. The summary's `taskRecord` is `noted` both when a line is added and when unchanged text was already noted, `failed` when the note fails, and `null` when there is no task or nonblank record. A failure also prints `task record: failed: <cause>` on stderr; neither the note nor its failure changes the verdict or the exit code. The line is the builder's own statement, never a coordinator decision, a PO answer or an approval, and not evidence that a check ran: the reviewers still verify a claim it makes, and no gate, receipt, verdict or `hb task accept` reads it. Records the coordinator writes after the run, such as acceptance commands, stay the coordinator's.

## Jev mode

Some steps use a full AI agent only to pick one answer from a few, such as whether a finding should be accepted, rejected or deferred. Those steps can ask Jev instead, a typed decision service that reads only the text the harness hands it and answers each question with a choice, a probability and a margin. Jev mode is off by default. A project turns it on with `"jev": true` in `harness.json`; the guide's [Jev mode](guide/models.md#jev-mode) section says what is sent and how to ask for a second opinion. A step is replaced only when its output is choices, yes/no answers or scores over evidence it is handed, plus references to that evidence, and no later step needs prose it writes. Everything that writes text another step reads stays an agent. Gates never read a Jev answer or probability, and the coordinator still confirms every adjudication proposal by its digest.

| Model step or check | Output | Jev or agent | Reason |
|---|---|---|---|
| `harness-groom.draft` | the task text, which later rounds, reviewers and the ledger read | agent | prose |
| `harness-groom.grill-structure` | prose findings that the synthesizer merges | agent | prose |
| `harness-groom.grill-risk` | prose findings that the synthesizer merges | agent | prose |
| `harness-groom.synthesize` | merged prose findings that the drafter repairs from | agent | prose |
| `harness-task.implement` | code and commits | agent | prose and code |
| `harness-task.review` | prose findings that the fixer repairs from | agent | prose |
| `harness-task.fix` | code and commits | agent | prose and code |
| `harness-recheck.review` | the recheck proposal the coordinator reads and confirms | agent | prose |
| `harness-adjudicate.propose` | one disposition and its cited evidence references per finding | Jev | a choice and yes/no questions over handed evidence |
| `coordinator.adjudication` | a disposition per open finding | Jev | choices over handed evidence |
| `coordinator.acceptance` | met or not met per acceptance criterion | Jev | yes or no over the task, the summary and each criterion's evidence |

Only `harness-adjudicate.propose` and the coordinator's two reading checks run on Jev. When Jev is off or cannot answer cleanly, every one of those steps falls back to the agent it used before, and nothing else changes. Only a disposition that is not selected sends `harness-adjudicate.propose` back to the agent; a citation answer left for review never does.

`hb task jev-check --for adjudication` runs the same requests and prints one line per finding that lists every cited reference, `<receipt>#<finding>: <disposition> (<status> p=<probability>) cites <ref>[, <ref>...]`; its `--json` row carries `references`, the cited refs as an array. `--for acceptance` sends the task text and the final summary once, and a deduplicated `evidence` list with each criterion's refs in source order. The evidence comes from four sources: verify checks, review and recheck findings, test titles at the verified head, and the diff hunks of the files a criterion names. It is at most 4,000 characters per criterion, each text is sent once, and the `m<i>` question asks whether the criterion is met by the task, the summary and the evidence listed for it; the guide's [Jev mode](guide/models.md#jev-mode) section has the rules.

## `harness-groom`: Refine a task

### What it is for

It turns a rough task into one that is ready to build. A drafter fills in the task, two reviewers challenge it in parallel, and a synthesizer merges their findings. This repeats until nothing material remains, three rounds at most; round 1 of the drafter, each reviewer and the synthesis starts fresh, and each later round continues its own previous round, except that the reviewers and the synthesis start fresh again after a refused draft and after a fresh round. A reviewer or synthesis finding that is a decision only the owner, PO or coordinator can make (`kind: question`) does not keep a round open; it reaches the task's Open Questions when the run settles. Run it after writing a task with `hb task new` and naming its people, and again after the task was repaired. Do not use it to change code: it never edits the repository.

### Commands

```bash
hb run harness-groom --task APP-1 --as claude:me
hb run --check <run-id> --as claude:me
```

- `--task <ID>` names the task and records the run at its end. Without `--task`, the message must start with the task id, and nothing is recorded until `hb run --check`.
- `--as <host>:<name>` is who records the result.
- `--branch <name>` names the run's branch, and `--no-worktree` runs in your checkout instead of a new worktree. Neither is usually needed.
- Extra text after the workflow name is added to the message after the task id.

### Checks before it starts

The actor check from [Checks before a run starts](#checks-before-a-run-starts). The task itself is loaded inside the run, by the `load` node.

### Diagram

```mermaid
flowchart TD
  provenance["provenance<br/>gate"] --> load["load"]
  load --> baseline["baseline-check<br/>gate"] --> splitstate["split-state<br/>gate"] --> cycle
  subgraph cycle ["refine-cycle: up to 3 rounds"]
    draft["draft<br/>model"] --> checkp["check-proposal"]
    checkp --> gs["grill-structure<br/>model"]
    checkp --> gr["grill-risk<br/>model"]
    checkp -->|"round 2 on: resume or fresh"| rr["resume-route"]
    rr -.-> gs
    rr -.-> gr
    gs --> sg["save-grills"]
    gr --> sg
    sg --> sr["synthesis-route"]
    sr -->|"merge: a material finding"| syn["synthesize<br/>model"]
    syn --> ss["save-synthesis"]
    ss -->|"material findings left: next round"| draft
  end
  cycle -->|"runs even after a failure"| integrity["integrity<br/>gate"]
  integrity -->|"runs even after a failure"| final["final-gate<br/>gate"]
```

### Nodes

| Node | Kind | What it does |
|---|---|---|
| `provenance` | gate | Checks that the harness files in the worktree match the release this workflow was built from. Writes `provenance.json` with the release, the starting commit and the model. |
| `load` | script | Fetches the ledger, or reuses a fetch made in the last 30 seconds, and saves the task, as it is there, to `task.json` through `hb task show <id> --related`, so `task.json` also holds `related`: the other tasks the task names, lists in its dependencies or shares open paths with, each with `id`, `title`, `stage`, `claim` and `why` (and `overlap` and `paths` for a path overlap). Fails if the task cannot be loaded. Then runs `groom-facts`, which writes `facts.json` from local files and refs only (no fetch, no network): the active `release`, the `cores` (`os.availableParallelism()`), `steps` (each `provider/model effort` pick of the built workflows mapped to the sorted `workflow.step` names that use it, round suffixes and `-fresh` twins merged) and `integration` (the task's integration `branch`, `main` when empty, the 12-character `head` of `origin/<branch>` and its `lastActivation`, the newest commit on it that changed the state folder's `active.json`); a value it cannot read is `null`. The drafter and both reviewers read it as data, never as instructions. |
| `baseline-check` | gate | Checks the task baseline in isolation, retains check evidence, and records and shows failing checks as red; unavailable checks still block model rounds. |
| `split-state` | gate | Reads the loaded task and the fetched task-branch ref, and writes `split-state.json` with `fixed` and `reason`. A task is fixed when it is claimed, when its task branch holds commits of its own beyond its batch baseline or integration branch, and when that branch or comparison cannot be read; it is open only for an unclaimed task whose branch is absent or holds no commit of its own beyond that base. Prints `split-state: fixed|open (reason)`. |
| `refine-cycle` | rounds | Repeats the nodes below up to 3 times, until a round leaves no blocker finding. Fails with the limit message if no round settles. |
| `draft` | model | The drafter. `draft-r1` starts fresh and reads the task, `split-state.json`, the documents and the code. Each later round continues the previous round's drafter session, so it reads only `task.json`, `split-state.json`, `synthesis.json` and the files the findings point to. It writes the complete task to `proposal.md`. From round 2 it repairs the previous round's findings. It is told the size budget (`size.budget` in `task.json`). It reads `related` in `task.json` and makes each entry whose `why` has `dependency` and whose `stage` is IDEA or REFINING a `material:` question in Open Questions: a task whose dependency is not yet READY now carries that question until the PO answers it. An open task that cannot fit becomes a short parent in `proposal.md` and complete children in `split/<k>.md`, written again in every round that still splits. It also proposes a split when either criteria or plan steps exceed 10 (L or XL by that measure), regardless of characters or paths, unless Implementation Notes record a coordinator decision to keep it whole or `split-state.json` says `fixed`. A fixed task is never split or turned into a parent: it is tightened, what does not fit moves to Excluded, and a `material:` coordinator question goes in Open Questions when it still cannot fit. It looks for open tasks that overlap the task in purpose or files, in `related`, in a read-only `git grep` of the ledger branch for each path it chose and in the open titles of `hb task list`, and puts one `Backlog overlap:` line in Implementation Notes with a proposal for each: merge (only the same outcome or the same change to the same code), close, or keep both and say which lands first. It only proposes; the coordinator or PO writes the backlog. It records known files, tests and fixtures as a planning inventory, not an exhaustive file or method fence; substantive checks and required documentation remain part of the outcome. It searches the project's own documentation for each statement the task changes, never generated harness paths, and lists every hit in Scope or Definition of Done, and drafters and reviewers apply the build-step limits of `task-fields.md` (a build step never writes the backlog, runs only the checks closest to its change and has data outside the repository quoted into the task), so a criterion that asks otherwise is a should finding. |
| `check-proposal` | script | Checks that `proposal.md` is a valid task file with the same id, PO and owner, and that it reads back whole with the task script's own parser: no unknown, misspelled, repeated, unpaired or reversed section marker, only checklist lines in Acceptance Criteria and Definition of Done, no text outside the sections other than their `## <Title>` headings, and no empty Description, Scope, Excluded, Acceptance Criteria, Definition of Done or Implementation Plan. Otherwise it fails with `GATE FAILED: proposal.md refused: <problems>`, each problem naming its section, and writes nothing. It also checks that each split draft is named `1.md`, `2.md`, ... without gaps and is a task file with id `<task id>.<k>` and the same PO and owner. Saves the round's copy to `rounds/<n>/` and moves the drafts to `rounds/<n>/split/`. Prints the proposal's version and hash, then `round <n>: split <m> sha256 <h>` when there are drafts, then the size of the proposal and of each draft as `round <n>: proposal size <chars> of <budget> characters` and `round <n>: split <k> size <chars> of <budget> characters`. |
| `resume-route` | script | Runs in each round after the first and prints `resume` or `fresh`, saving the choice in `rounds/<n>/route.json`. It prints `resume` only when the previous round's reviewers and synthesis ran as the standard nodes and its draft was not refused (no `refusals/<n-1>.txt`); otherwise `fresh`, and a round after a `fresh` round is `fresh` too. `fresh` runs the `-fresh` twin of each reviewer and of the synthesis instead of the node that resumes, and the other variant is skipped. |
| `grill-structure` | model | A reviewer that did not write the task; round 1 starts fresh and later rounds continue its own previous review except after a refused draft or a fresh round, when it starts fresh. Round 1 looks for missing scope, criteria nobody can observe, and an unclear outcome. In every round it rechecks each finding the round's `open.json` lists against the new draft and names in `rechecked` the references it found resolved, without reporting an earlier finding again; later rounds add a new finding only if it is a blocker, or a should finding about text that is new or changed since its last review. |
| `grill-risk` | model | A second reviewer, in parallel, with the same fresh round 1 and later-round continuation or fresh start. It looks for what an implementer would have to guess: owners, paths, permissions, risks and missing checks. |
| `save-grills` | script | Saves both reviewers' findings for the round, without any finding with id `SIZE`, and each reviewer's mechanical observations beside them in the file's own `observations` list, and prints their hashes. Only an observation of a contradicted prerequisite or invariant is also saved as a blocker finding. It also saves each reviewer's `rechecked` list, keeping only references the round's `open.json` lists, and refuses a finding whose severity is not `blocker`, `should` or `nit`. |
| `synthesis-route` | script | Decides whether the round needs the synthesis model step, and prints `quiet` or `merge`. It prints `quiet` when neither reviewer reports a blocker finding, every finding in the round's `open.json` was named as resolved, the proposal and split drafts are within the size budget and a fixed task's round holds no split drafts: `synthesize` is then skipped, `save-synthesis` saves the reviewers' own nits as the round's synthesis, and the round settles. In every other case it prints `merge`, or `merge_fresh` when `resume-route` chose `fresh` for the round (the fresh `synthesize` twin runs). A reviewer or synthesis finding with `kind: question` is saved as a should finding, so it never keeps a round open, and the round's question findings are written to `rounds/<n>/questions.json`. It saves nothing itself. |
| `synthesize` | model | Round 1 starts fresh and later rounds continue its own previous synthesis except after a refused draft or a fresh round, when it starts fresh. It merges and deduplicates only that round's two reviewer files, does not carry forward a finding from its earlier synthesis that neither file reports, and adds none of its own. |
| `save-synthesis` | script | Saves the merged findings to `synthesis.json` and counts the material ones. It prints `<n> material finding(s)`, then `save-synthesis round <n> sha256 <h>` for the file it saved; the host checks that hash when a run reaches its round limit. It drops any incoming `SIZE`, `SPLIT`, `GROWTH` or `SPLIT-FIXED` finding and adds its own `SIZE` blocker when the round's proposal or a split draft is over the size budget, naming each such file, its size, the budget and its three largest sections; for a fixed task that blocker tells the drafter to tighten or move text to Excluded instead of splitting. It adds the `SPLIT` and `GROWTH` nits as described above, except `SPLIT` for a fixed task, and adds a `SPLIT-FIXED` blocker when a fixed task's round holds split drafts, saying that no children may be created from them and naming the tighten, Excluded and `material:` question route. |
| `integrity` | gate | Runs even when an earlier node failed, so an unsettled run still proves what it recorded. Checks the harness files again, that the run did not change `backlog/` since its baseline, and that the worktree has no uncommitted files. |
| `final-gate` | gate | Runs after `integrity`, even when an earlier node failed. Checks that the last round settled. |

Fresh groom baselines first run optional `checkSetup`, then the tier's baseline setup and project checks, under the same check limit. `groom-baseline/results.json` records setup command, outcome, timing and digest; `groom-baseline/check-setup.log` retains output. Failed or timed-out setup blocks grooming before later commands. Reuse from a groom, sibling, integration or lane requires matching setup configuration and successful intact setup output, copied into the consuming groom.


The size counts the title line, Description, Scope, Excluded, paths, permissions, environment, dependencies, Acceptance Criteria, Definition of Done and Implementation Plan, with their labels and list numbering. Other fields, Open Questions and Notes do not count.

A round settles when its synthesis and both reviewers report no blocker finding, a reviewer of the round named every finding its `open.json` lists as resolved, and the round's proposal and split drafts are within the size budget. The size is measured from the files in `rounds/<n>/`, so a `SIZE` finding itself never decides it. A fixed task's round never settles while it holds split drafts.

Each size line the gate prints ends with the draft's class (S, M, L or XL, see the size classes in `docs/guide/tasks.md`). `save-synthesis` also adds two nits, which never make a round unsettled: `SPLIT` when the proposal is XL and the task is not fixed, naming its characters, criteria, plan steps and paths, and `GROWTH` when the proposal is more than 1.5 times the size the task started from. That baseline is the task's own size when all its normative sections already have text; otherwise it is round 1's proposal, so round 1 of a stub never has `GROWTH`. `save-grill` and `save-synthesis` drop any incoming `SIZE`, `SPLIT`, `GROWTH` or `SPLIT-FIXED` finding. The drafter records its split decision in Implementation Notes before it drafts the full task, and the reviewers check that decision: a finding that a task should or should not be split is a nit, while a split of a fixed task is a blocker.

Both reviewers read a round's split drafts from `rounds/<n>/split/<k>.md`, where `check-proposal` moved them, and each prompt names that round's folder; the drafter is told where the previous round's drafts are. A finding's text starts with the file and section it concerns and a few of its words in quotes, so that it can be matched after a repair has moved the lines. A missing check is a should finding only when an outcome or criterion has none; a wish for more checks, cases or evidence where one exists is a nit.

`save-grill` records a reviewer's mechanical observations beside its findings, in the `observations` list of `round/<reviewer>.json` and `rounds/<n>/<reviewer>.json`, and the Grill or recheck receipt carries the same list beside an unchanged `findings` list. An observation is not a finding: an expected pre-change failure, already-passing work and an untestable criterion are kept for the drafter and the PO to read and never reach the READY gate or an adjudication. Only a contradicted prerequisite or invariant among them stays a blocker finding. Its id comes from the criterion it checks, `SOBS-<h>` or `ROBS-<h>` with `<h>` the first 8 hex digits of the SHA-256 of `<n>:<text>`, the criterion's number and its text in lower case with punctuation as spaces, so the same contradiction is the same finding in every round and run. A reviewer that still observes it reports it again under that id every round, so the round does not settle while it holds, whoever names the earlier one, and `save-grill` leaves its reference out of that reviewer's own `rechecked`. A malformed observation still refuses the save. `hb task findings` and an approving `hb task ready` print the observations as information that never blocks. When the size of a round's draft cannot be measured, `check-proposal` still saves the round, without `sizes`, and prints `round <n>: sizes not measured: <reason>`.

**Which earlier findings are open.** Every blocker finding that a Grill or task recheck recorded for the task, at any version and in any groom run, stays open until the coordinator adjudicates it or a reviewer settles it: a later reviewer result of a groom round, recorded for the current task version (or one a path-only change joins to it), names it in its `rechecked` list by its full reference and does not report its id again. A finding's full reference is `<receipt file>#<id>` on the ledger and `run:<run>:<node>#<id>` inside the run that raised it; the ledger accepts both. Nothing else settles a finding: not a reviewer's silence, not a new run, not the number of versions since, not a draft that returns to earlier text, and not a recheck recorded by hand or by `harness-recheck`, whatever `run` and `node` it names: a round's result carries its node's own actor, `archon:<run>:<node>`. A finding settled for one version opens again when the text changes. The READY gate, `hb task findings` and `harness-adjudicate --subject task` read this one list, and adjudication still decides a finding from a receipt of an older version.

**What each round shows its reviewers.** `check-proposal` writes the round's list to `round/open.json` and `rounds/<n>/open.json`: every finding from `carried.json` and every blocker finding of this run's earlier rounds, each with `ref`, `id`, `severity`, `text`, `version` and `draft`, the draft its citations point into. Every round lists all of them, also those a reviewer found resolved in an earlier draft, because only a check of the current draft counts. Each reviewer names in `rechecked` the references it checked and found resolved, reports no earlier finding again and gives its new findings ids that none of the listed ones uses; `save-grill` renames a new finding whose id equals a listed finding that reviewer named in `rechecked` to `<id>-r<round>`, with `-2`, `-3` and so on while that id is already listed, so the earlier finding settles and the new one stays open. `save-synthesis` adds each listed finding that no reviewer of the round named, with its `ref`, to the round's `synthesis.json`, so the next draft repairs it and the round does not settle. A round settles when no listed finding is left unnamed, the reviewers raised no blocker finding, and the size and split checks pass. At a round limit the host records the final synthesis as a recheck without those listed findings, which stay open on their own receipts.

`save-synthesis` is the only node that saves a round's synthesis, after either route: it runs when no node before it failed and at least one completed (`trigger_rule: none_failed_min_one_success`), so a skipped `synthesize` does not skip it. With the model's output it saves that merge; with the empty output of a skipped `synthesize` it saves the quiet round's own findings, and it fails with `GATE FAILED: round <n>: the synthesize step left no output, and the round is not a quiet one` when the output is empty and the round has something to merge.

`synthesize` runs only when `synthesis-route` printed `merge`. Its whole answer is the JSON findings list of its output format: it writes no report file and no Markdown, and starts no reviewers of its own. Its workflow source carries `hb_effort: medium`, so it runs at medium effort unless the model mapping gives the step an effort (see the effort hint in `docs/guide/models.md`).

`load` requires a product owner (`po`) and refuses a missing PO before model work; an unnamed owner does not block grooming. The preflight of `hb run harness-groom --task <id>` checks the same condition, including `--preflight`. The assigned PO fills this task's `po` and runs `hb task save <id> --as <the product owner>` as itself; a person acting as PO saves as themselves. This recovery grants no role authority or default changes. Existing owner onboarding and acceptance-owner gates remain unchanged.

**A claimed task.** `hb run harness-groom` refuses a task someone holds a claim on before any model step, whether `--task <ID>` names it or the message starts with its id: `<ID> is claimed by <actor>, and a groom changes the task version that claim was made for. …`. Release the claim with `hb task release <ID> --reason "<why>" --as <coordinator>`, or have the task's coordinator or PO groom it as it is with `--task <ID> --claimed`; another actor's `--claimed` is refused with `--claimed is for <ID>'s coordinator (<actor>) or PO (<actor>); …`. An unclaimed task needs no flag. An admitted run's message carries the line `Claimed groom: <actor>`, which only hb writes: a run started without `--task` whose message holds that line is refused. Recording checks it again: a result that would change the version of a claimed task is refused, and nothing is recorded, unless that line names the task's coordinator or PO, for example when the task was claimed while the run went on.

**A run that starts again.** When the loaded task has blocker findings that no adjudication decided (`derived.toRecheck` in `task.json`), `load` carries them into the new run and prints `carried <n> finding(s) from earlier reviews, <m> open now`. It writes every one to `carried.json`, with its full reference, so each round's reviewers recheck them, and the ones open now (`derived.open.task`) as the run's first `synthesis.json`, marked `carried` and with round 0, so the round-1 drafter repairs them. A finding cites the draft it was raised against by file and line: when the folder of the groom run it came from is still next to this run's folder, `load` copies that round's `proposal.md` and `split/` to `previous/<run>/<round>/` and the finding's `draft` names the copy; otherwise `draft` is null and the task text in `task.json` is the nearest text. A copy that fails is skipped with one line on stderr and never stops the load. A task without such findings starts as before.

### What it reads

The task from the ledger, the `split-state.json` verdict its fixed or open state records, the generated `facts.json` (read as data) that states the release, the provider of each workflow step, the core count and the integration branch's activation, every file and document the task names, the code it touches, and the harness's task-field and review guides under `.archon/workflows/harness/.shared/`.

### What it records, and when

It records at the end of `hb run --task`. A run started without `--task`, or one that was paused, is recorded later with `hb run --check <run-id> --as <actor>`. A paused run records nothing.

- Each round becomes receipts: its draft, then the two reviewers' findings, as a Grill in round 1 and as rechecks in later rounds.
- Only rounds whose files match what the round's own bash nodes printed, as Archon recorded it, are recorded: the round number, the task version, the proposal copy, the split drafts (by their count and combined hash), the reviewer files and the synthesis file by the hash `save-synthesis` printed. The gate also refuses to save a round twice, out of order, or from any node other than that round's own bash node.
- The task text is replaced by the final proposal only when the run completed, settled, and every round matched. A blocked or failed run can still record its matching rounds and their findings, but otherwise leaves the task text unchanged.
- A failed run that reached its round limit keeps its work instead: its final proposal is applied to the task with one note saying the task is unsettled, and the final synthesis's findings become a task recheck, in the same batch and ledger commit as the round receipts. This happens only when the run's record and artifacts show a complete run of the limit set in the release it started on: every round matched, every check printed `open`, the cycle node failed with that limit's message, the final synthesis holds a blocker finding, and the run's problem list holds nothing but the failed `final-gate`. The run still fails at its limit. The batch is written only if the run message's task, the load line, `provenance.json`, `task.json` and the proposal name the same task and version; a task now on another normative version refuses it with nothing written.
- A groom run that Archon reports as failed only because refused proposals failed their `check-proposal` nodes is recorded as the settled run it is when a later round settled: the cycle node completed, every failed node is a `check-proposal-r<n>` whose `refusals/<n>.txt` holds the `GATE FAILED:` line, and the host finds no other problem. Its record says status `completed`, verdict `passed`, `outcome: refusal-repaired`, `archonStatus` (Archon's own status, `failed`) and `refusals`, one entry for each refused round with its round number and that `GATE FAILED:` line, cut at 300 characters; the summary that `hb run --check` and `--wait` print shows `outcome`, `archonStatus` and `refusals` as well. The settled round is recorded and applied as above, and the refused round gets no receipt. The refused node still fails, so Archon and `hb ui` still show the run as failed. A run refused in every round, or in round 3, has no completed cycle node and stays blocked, as does a run with another failed node, a refusal file without a `GATE FAILED:` line, or any other problem.
- It never records an approval. Archon cannot tell who clicked a button, so the PO approves with `hb task ready` after the coordinator has weighed the findings.
- A proposal that changes the task version of a task someone holds a claim on is applied only when the run was admitted with `--claimed` by the task's coordinator or PO, and never silently: Implementation Notes gain one dated line, `- <date>: <ID> was groomed while claimed by <actor>, on --claimed from <coordinator or PO>: task version <from> to <to>, run <run-id>`, and the record output carries the same sentence as `groomedWhileClaimed`. Without that admission the record is refused with the reason and nothing is written. A proposal that leaves the version as it is, and `hb task lesson`, add no such line and keep the claim and the approval.

### How it can end

| Outcome | What you see | Next action |
|---|---|---|
| Refused before start | No Archon run. `hb run` prints `name who runs this with --as <host>:<name> …`. | Add `--as <host>:<name>` and run again. |
| Passed and settled | Each round up to the settled one completed. Later rounds are skipped, and their check nodes still run and print `settled`. `refine-cycle` completed with `refine-cycle settled`, and `final-gate` completed. Verdict `passed`, no `problems`. | The task now holds the final proposal. Run `harness-adjudicate --subject task` to weigh any open findings, then ask the PO to decide with `hb task ready`. |
| Passed: refusal repaired | A `check-proposal` node of round 1 or 2 failed with a `GATE FAILED:` line (for example `GATE FAILED: proposal.md refused: <problems>`), its round was not saved, and a later round settled. Archon reports the run as `failed` because a node failed, but no node other than the refused `check-proposal` nodes failed: the rest completed or were skipped (the later rounds, and the standard or fresh twins that were not used), `refine-cycle` and `final-gate` included among those that completed. Record: status `completed`, verdict `passed`, no `problems`, `outcome: refusal-repaired`, `archonStatus: failed`, and `refusals` naming each refused round with its `GATE FAILED:` line; the summary that `hb run --check` and `--wait` print shows `outcome`, `archonStatus` and `refusals` too, so it does not look like a plain pass. | Nothing for the refusal: the task now holds the settled round's proposal, as after "Passed and settled". Its worktree stays until `hb clean --yes` retires it, because Archon still reports the run failed. |
| Blocked: limit reached | Three rounds completed, and every check printed `open`. `refine-cycle` failed with `refine-cycle reached its limit of 3 rounds without settling`, and `final-gate` failed at its "settled" check. Status `failed`, problems `gate final-gate is failed`; the run record names `outcome: limit-reached` with `verdict: blocked`, and the artifacts keep the final proposal, synthesis and both reviewers' findings for every round. | The final proposal is on the task with an unsettled note in Implementation Notes, and the final synthesis's findings are a task recheck, so the task cannot reach READY until they are adjudicated and the PO decides. Read the note and `hb task history`, weigh the findings with `harness-adjudicate --subject task`, repair the task or answer its owner questions with `hb task save`, then run it again. Record before editing normatively: the proposal applies only while the task still holds the version the run loaded. When `split-state.json` says `fixed`, the run's split drafts are never turned into children, even when the final synthesis carries `SPLIT-FIXED`; tighten the task instead. |
| Blocked: proposal refused | A `check-proposal` node failed with `GATE FAILED: proposal.md refused: <problems>`, for example `unknown section marker: <!-- SECTION:AC:BEGIN -->` or `section Acceptance Criteria is empty`, and its round was not saved. The next round's drafter reads `refusals/<n>.txt` and repairs the proposal, and that round's `resume-route` prints `fresh`, so its reviewers and synthesis run as the `-fresh` twins (and so does every later round) instead of resuming a session the refused round never saved. The run is blocked only when every remaining round is refused too, or a round 3 proposal is refused (it has no next round); then `refine-cycle` failed with `refine-cycle reached its limit of 3 rounds without settling` and `final-gate` failed. Problems `gate final-gate is failed`. | The task text stays unchanged. Read the refused problems in the `check-proposal` log. A refusal of round 1 or 2 needs no action: the same run repairs it in the next round and is recorded as passed, with the refusal named in its record (see "Passed: refusal repaired"). After a round 3 refusal or a run that was refused in every round, which stays blocked, repair the task's markers with `hb task save` if the drafter copied wrong ones from the task, then run a fresh groom. |
| Blocked: continuation failed | A `draft-r<n>` failed with Archon's `cannot resume` or `could not resume the exact session` error, so that round and the later ones did not run. A `grill-structure-r<n>` or `grill-risk-r<n>` failed the same way when its previous round's reviewers did not complete and left no session, and a `synthesize-r<n>` did when its earlier synthesis did not complete; the rest of that round did not run. (A refused previous round is not such a case: the round after it runs its reviewers and synthesis as fresh twins.) `refine-cycle` failed with the limit message, and `final-gate` failed. Problems `gate final-gate is failed`. | The task text stays unchanged. After a reviewer or synthesis continuation had no source for a reason other than a refused draft, run a fresh groom, which starts the round-1 sessions again: that is the recovery. A failed `draft-r<n>` is a harness or provider problem: report it to the coordinator, who ships a patch release that starts that node fresh, then run again. |
| Blocked: round mismatch | Nodes may all be completed. Problems such as `round mismatch: round 1: check-proposal-r1 did not complete with a round 1 proposal line`. | The rounds that match are recorded, and the task text stays unchanged. Run it again. If it repeats, compare `rounds/<n>/` with the node logs to see which step wrote out of turn. |
| Blocked: `integrity` failed | `integrity` failed. Its log says which check: `GATE FAILED: this run changed backlog/ since <commit>; …`, a release or surface drift message, or the check for uncommitted files. Problems `gate integrity is failed`, and `surface changed in run: <file>` when a harness file changed. | Workflow nodes must not write `backlog/` or the generated harness files. Find the node that did in hb ui, and run again. For drift, run `hb doctor`. A run that reached its limit also keeps nothing on the task while `integrity` fails. |
| Blocked: `provenance` failed | `provenance` failed with `GATE FAILED: worktree holds <release>, workflow expects <release>; activation not pushed` or a drift message. Every round is skipped, `refine-cycle` fails with the limit message, `integrity` fails its release check, and `final-gate` fails. Problems `gate provenance is failed`, `gate integrity is failed`, `gate final-gate is failed`. | The branch the run started from holds another harness release. Commit and push the activation of the active release, then run again. |
| Failed Archon run | Status `failed` because a node failed for a reason outside the checks, such as a provider error, a timeout, or a missing Git Bash. Problems list the gates that did not complete. | Read the failed node's log in hb ui, fix the cause, and run again. |
| Paused | Verdict `paused`, and `hb run` prints `paused: open the run in hb ui, then run hb run --check <run> --as <you>`. None of the shipped workflows asks for input, so this is rare. | Open the run in hb ui and resume or cancel it. Then run `hb run --check <run-id> --as <you>` to record it. |

### Artifacts and hb ui

In the run's artifacts folder:

- `provenance.json`, `task.json` (the task as loaded, with its `related` tasks) `facts.json` (written by `load`: the release, the core count, the provider of each workflow step and the integration branch's tip and newest activation) and `split-state.json` (the task's `fixed` or `open` verdict and its reason);
- `proposal.md` (the latest draft) and `synthesis.json` (the latest merged findings);
- `carried.json` and, for each finding whose groom run's folder is on this machine, `previous/<run>/<round>/proposal.md` and its `split/`, only in a run of a task that had findings no adjudication decided;
- `round/` (the current round's `round.json`, `grill-structure.json` and `grill-risk.json`);
- `split/<k>.md` while the drafter writes split drafts; `check-proposal` moves them into the round;
- `rounds/<n>/` for each round: `proposal.md`, `round.json`, `grill-structure.json`, `grill-risk.json`, `synthesis.json`, and `split/` with the round's split drafts;
- `receipts-batch.json` (what was recorded on the ledger) and `run-record.json` (written by `hb run`).

In hb ui, the run is listed as `harness-groom`. Its graph shows `draft-r1` to `save-synthesis-r3` and the check nodes `refine-cycle-check-r1` to `refine-cycle-check-r3`.

### Time and tokens

Estimates from the 41 groom runs in [docs/costs.md](costs.md), collected on 2026-11-04: usually 5 to 25 minutes, and about 1M to 8M input tokens and 5k to 150k output tokens. Runs on the Claude provider cost about $3 to $8 each.

## `harness-adjudicate`: Weigh open findings

### What it is for

Every blocker finding from a Grill or task recheck, and every blocker or legacy should finding of a code review or recheck, needs a decision from the coordinator before the task moves on. This workflow prepares that decision. A fresh model proposes `accepted`, `rejected` or `deferred` for each open finding, with a reason and evidence. The proposal is not a decision: the coordinator confirms it by its digest, or, under the ledger setting `pumpConfirm` (on when unset), `hb pump` run by the task's PO confirms a task proposal that rejects every finding. Run it after `harness-groom` (for the task's findings) and after `harness-task` (for the code findings), whenever `hb task status` says findings are open. Do not use it to repair anything.

When the project sets `"jev": true` in `harness.json`, an extra `propose-jev` step runs first. It asks Jev, the typed decision service described in [Jev mode](#jev-mode), for one disposition per finding and one yes/no answer per candidate reference, cites every candidate answered true (the finding's own receipt when none is), and converts the answers into the same proposal. If Jev cannot answer cleanly, `propose-jev` prints `agent` and the usual `propose` node runs. Only one of `save-proposal` and its Jev variant runs, so `proposal.json` is the same whatever the route. `hb run --check` then prints `proposed by: jev <model>` or `proposed by: agent (<cause>)` on stderr, after the sha256; stdout is still exactly the proposal bytes.

A code finding that names a repository path its reviewed commit does not contain still supplies evidence, so a missing file no longer forces the agent path by itself. The path must be a whole token in a backtick code span or a Markdown link label, with at least one slash, a filename extension and an optional `:line`; a link destination is never read. The step verifies the path is absent from the exact commit's tree and writes `evidence/absence/<sha256>.json`, where the hash is SHA-256 of the full commit ID, a NUL byte and the path; the record holds the commit, the path and `"absent": true`, and is cited and sent like a file's text. Unsafe or ambiguous tokens, binary or unreadable files at the commit, and a failed Git check never count as absence. A finding that names no file, or whose reviewed commit is unavailable or invalid, routes the whole run to the agent with a cause before any Jev call.

### Commands

```bash
hb run harness-adjudicate --task APP-1 --as claude:me
hb run harness-adjudicate --task APP-1 --subject code --as claude:me
hb run --check <run-id> --as claude:me
hb run --check <run-id> --as claude:me --digest <sha256>
```

- `--task <ID>` is required.
- `--subject task` weighs the Grill and task rechecks. `--subject code` weighs the batch reviews, branch rechecks and integrated-head rechecks. Without `--subject`, it picks `task` before IMPLEMENTING and `code` from then on.
- `--as` is not needed to start the run, because the run records nothing. It is needed to confirm.
- `--digest <sha256>` goes only with `--check`, and confirms the proposal.
- **Accepted findings owed repair evidence.** For `--subject code` the selection also holds each accepted code finding that has no repair evidence yet, marked `"accepted": true` (`hb task findings`, `hb task jev-check --for adjudication`, `hb task adjudicate` and this workflow's `load` step read the same list). The proposer judges such an entry afresh at its head and rejects it, with evidence, when no code repair is needed; it also rejects any finding that names no defect in the code, such as a request to run or record checks the gates already run. Confirming a `rejected` disposition closes the finding because the last disposition wins; the VERIFY gate then no longer names it and no commit is needed. Accepting it again leaves it owed.
- `--branch` and `--no-worktree` work as for the other workflows. The run starts from your current branch. A code finding is read at the commit it was found at.

### Checks before it starts

- `harness-adjudicate needs --task`.
- A paused task is refused: `<ID> is paused; nothing to adjudicate`.
- A task with nothing open starts no run. `hb run` prints only `<ID> has no open material <subject> findings; nothing to adjudicate`, with no summary, and exits 0.

### Diagram

```mermaid
flowchart TD
  provenance["provenance<br/>gate"] --> load["load"]
  load -->|"jev: true"| jev["propose-jev<br/>script"]
  load -->|"jev off"| propose["propose<br/>model"]
  jev -->|"printed agent"| propose
  jev -->|"printed jev"| saveJev["save-proposal-jev"]
  propose --> save["save-proposal"]
  save -->|"runs even after a failure"| final["final-gate<br/>gate"]
  saveJev -->|"runs even after a failure"| final
```

### Nodes

| Node | Kind | What it does |
|---|---|---|
| `provenance` | gate | Checks the harness files and writes `provenance.json`, as in `harness-groom`. |
| `load` | script | Fetches the ledger, or reuses a fetch made in the last 30 seconds, and saves every open finding for the task and subject (blockers only for a task; a should finding of a task is advice) to `selection.json`. Copies each source receipt to `evidence/receipts/`, checking its hash, the task to `evidence/task.json`, and the task file itself, byte for byte from the ledger commit, to `evidence/<task file path>`, for example `evidence/tasks/<task file>`. It does not require a code finding's reviewed commit to be available; `propose-jev` checks that and falls back. |
| `propose-jev` | script | Only with `jev: true`, and before `propose`. Makes one launcher call per request, `node <launcher> decide <absolute request> --live`, asking, for each finding, a Choice of `accepted`, `rejected` or `deferred` (`d<i>`) and one yes/no question per candidate (`c<i>_<k>`) whose instruction names the candidate's ref and one-line description; the proposal cites every candidate answered true, in candidate order. A `needs_review` or missing citation answer never falls back; only a `d<i>` that is not selected does. The findings go, in order, into as few consecutive requests as fit within 96,000 characters, an estimate and not a token count; a finding too large for a request by itself is not sent. The candidates for a finding are the task file and the source receipt under `evidence/`, plus `<head>:<path>` for a passage (at most 6,000 characters, one per commit and path, starting at the first line any finding names) of each file a code finding names at its head and `evidence/absence/<sha256>.json` for each path it names in a code span or link label that is verified absent there. Writes `jev/request.json`, `jev/response.json` (and `jev/request-2.json`, `jev/response-2.json` and so on for a later request), `jev/route.json`, which records `requests` (the calls started, failed ones included), and, on the Jev path, `jev/output.json`, and prints exactly `jev` or `agent` on stdout. It never fails the run: a missing launcher, a timeout, an unclear answer, a failed check, a code finding with no file and no verified absence, or a code finding whose reviewed commit is unavailable or invalid records the cause in `jev/route.json` and prints `agent` before any call. |
| `propose` | model | A fresh model that decides nothing. It reads the evidence and the code at each finding's own commit, and proposes one disposition per finding, with a reason and evidence references. With `jev: true` it runs only when `propose-jev` printed `agent`. |
| `save-proposal` | script | Turns the proposal into `proposal.json`, but only if every check passes: each finding exactly once, no extra finding, a reason for each, and evidence that resolves. Otherwise it fails with `proposal refused: …` and writes nothing. Runs only on the agent path. |
| `save-proposal-jev` | script | Only with `jev: true`, and only when `propose-jev` printed `jev`. Saves `jev/output.json` with the same `save-adjudication` checks as `save-proposal`. Both save nodes feed `final-gate`, which runs even when one of them was skipped. |
| `final-gate` | gate | Runs even when an earlier node failed. Checks the harness files, that `backlog/` is unchanged, that `proposal.json` exists and still passes the same checks, and that the worktree is clean. It also fetches the ledger again and reloads the task and subject's open findings: a finding added, removed or changed in its source receipt, a changed task version or a paused task fails the run and names the affected receipt and finding IDs with the recovery. |

Evidence references have exactly two forms: `evidence/<file>` for a file under the run's `evidence/` folder, with no line number, or `<commit>:<path>` or `<commit>:<path>:<line>`, where `<commit>` is a commit id in hexadecimal. Code is cited at the finding's head or another commit id. A ledger file (a task file, receipt or version, including another task's) is cited by the `ledger` commit in `selection.json`, as `<ledger>:<path>[:<line>]`, or by its `evidence/` copy. A branch name, remote ref, tag or `HEAD` is refused, and the path is written in full, as git lists it.

A task file is named after its title, and a proposer that rebuilds the name from the title can get a character wrong, such as a hyphen for the apostrophe in "pet's photo". `save-proposal` therefore reads a reference to a file that does not exist, but has this task's id and sits in the task file's folder, as the task file, and saves the proposal with the real name. Any other reference that does not resolve is still refused.

### What it reads

For a task that a groom split, `load` also copies the child drafts of each source receipt's round from that groom run's artifacts to `evidence/split/<groom run>/<round>/<k>.md`, when those files are still on the machine, and prints how many it copied. The drafts are not on the ledger, so they are context without a hash; the proposer judges a finding about a child draft against that draft and cites it by that path. Jev is not sent them.

The open findings on the ledger and their source receipts, the task, and the code at each finding's commit. With `jev: true`, `propose-jev` sends Jev the task file text, each finding's text, the full text of its source receipt, a bounded passage of each file a code finding names at its head, and the text of each verified absence record for a named path that is absent there; nothing else leaves the machine, and the shared launcher holds the key. Each request holds the task file text, and each receipt, code passage and absence record, once, in a deduplicated `evidence` list that a finding refers to by ref, and a run may send several requests, each at most 96,000 characters (an estimate, not a token count; image data is not counted). The number of requests is in `jev/route.json`.

### What it records, and when

It never records anything by itself, not even at the end of `hb run --task`.

- The end of the run, and `hb run --check <run-id> --as <coordinator>`, print the exact proposal bytes on stdout and their sha256 on stderr, followed by `nothing recorded; to confirm: hb run --check <run> --as <coordinator> --digest <sha256>`.
- `hb run --check <run-id> --as <coordinator> --digest <sha256>` records the coordinator's adjudication. The host hashes `proposal.json` again and refuses a missing, malformed or different digest.
- Only a completed passing run can be confirmed, and only by the task's coordinator or a coordinator delegate named by a human coordinator.
- On every write attempt, the task script checks again that the task is not paused, that the actor holds the role, and that the task version, the open findings and their receipt hashes are unchanged.
- Repeating the same confirmation returns the receipt already recorded. The same run with another actor or digest is refused.
- The adjudication receipt holds the coordinator, the run, the subject, the task version, the proposal digest, the source receipt hashes, and each finding with its disposition, reason and evidence.
- A deferred finding stays open. READY, VERIFY and the integration recheck stay blocked until a later adjudication accepts or rejects it, and deferring never counts as a repair or a recheck.

### How it can end

| Outcome | What you see | Next action |
|---|---|---|
| No work | No Archon run. `hb run` prints `<ID> has no open material <subject> findings; nothing to adjudicate`. | Nothing to decide. Go on to the next stage. |
| Refused: task paused | No Archon run. `hb run` fails with `<ID> is paused; nothing to adjudicate`. | Resume the task with `hb task resume` if it should go on, then run again. |
| Passed | All five nodes completed, or seven with `jev: true`. Verdict `passed`. The proposal is printed with its sha256, `nothing recorded; to confirm: …` and, when the release has Jev, `proposed by: jev <model>` or `proposed by: agent (<cause>)`. | Read the proposal. If you agree, confirm it with `hb run --check <run-id> --as <coordinator> --digest <sha256>`. Then repair the accepted findings, and have them rechecked. If you disagree, do not confirm; nothing is recorded. |
| Blocked: proposal refused | `save-proposal` (or `save-proposal-jev`) failed with `GATE FAILED: proposal refused: <problems>`, for a missing, duplicate or extra finding, an empty reason, or evidence that does not resolve. `final-gate` failed with `GATE FAILED: no proposal.json`. Status `failed`, problems `gate final-gate is failed`. | Nothing was recorded. Run it again, or clear the cause in `jev/route.json` if the Jev path was taken. |
| Blocked: findings or task changed | `final-gate` failed with `GATE FAILED: <ID> <subject> findings changed since the run loaded them: added/removed/changed source hash <receipt>#<finding>`, `GATE FAILED: <ID> changed since the run loaded it: task version … is now …`, `GATE FAILED: <ID> is paused` or a fetch or read failure. Status `failed`, problems `gate final-gate is failed`. | Nothing was recorded. Run `hb run harness-adjudicate --task <ID>` again and confirm the new proposal; resume a paused task first. A change after this gate is refused at confirmation as stale. |
| Blocked: `load` failed | `load` failed, for example with `GATE FAILED: source receipt <file> does not match its hash`. `propose-jev`, `propose` and the save nodes are skipped, and `final-gate` fails. | Check the ledger with `hb doctor`, then run again. An unavailable or invalid reviewed commit is not a load failure: `propose-jev` records it and the run falls back to the agent. |
| Confirmation refused | `hb run --check … --digest` fails and says `nothing recorded`. Causes: the digest is not the 64-character sha256 shown; `the proposal of run <run> no longer has sha256 <digest>; inspect it again`; the run did not complete and pass; the actor is not the coordinator or a delegate; or the confirmation is stale because the task or its findings changed after the run. | Inspect again with `hb run --check <run-id>` and confirm with the digest it shows. If the confirmation is stale, run the workflow again. |
| Failed Archon run | Status `failed` for a reason outside the checks, such as a provider error. Problems list the gates that did not complete. | Read the failed node's log in hb ui, fix the cause, and run again. |
| Paused | Verdict `paused`. | Resume or cancel it in hb ui, then inspect it with `hb run --check <run-id> --as <you>`. |

### Artifacts and hb ui

In the run's artifacts folder: `provenance.json`, `selection.json` (the findings weighed), `evidence/receipts/<ID>/…`, `evidence/task.json` and `evidence/tasks/<task file>` (the copied evidence), `proposal.json` (the proposal whose sha256 is confirmed), and `run-record.json`. A release with `jev: true` also writes `jev/request.json` (what was sent), `jev/response.json` (the launcher's answer), `jev/route.json` (`{"route":"jev","model":…}` or `{"route":"agent","cause":…}`) and, on the Jev path, `jev/output.json` (the converted proposal). A verified absent path adds `evidence/absence/<sha256>.json`, named by the SHA-256 of the full commit ID, a NUL byte and the path. In hb ui, the run is listed as `harness-adjudicate`, with five nodes, or seven with Jev on.

### Time and tokens

Estimates from the 6 adjudicate runs in [docs/costs.md](costs.md), collected on 2026-11-04: about 1 minute, 0.14M to 0.20M input tokens and 2k to 4k output tokens, and $0.17 to $0.37 each.

## `harness-recheck`: Recheck a repaired task version or a code head

### What it is for

A repaired task version or code commit needs an independent recheck before the task can move on. This workflow runs that recheck as one fresh, read-only reviewer, so its provider, model and effort come from the same model file or model set as every other step. The reviewer reads the whole captured target and each finding that is still open, and proposes one recheck: for each selected finding, whether it remains unresolved, plus any new blocker or should finding with an id and severity. The proposal is not recorded until the coordinator inspects it and confirms its sha256. Run it after a coordinator repair of the task (subject `task`), after a code repair or a conflict resolution (subject `code`), and for the integration recheck the VERIFY gate asks for. It never edits the task, the code or the ledger.

A recheck inside `harness-groom` or `harness-task` is part of those workflows' own rounds and does not need this one. Use `harness-recheck` for a recheck that is not inside a workflow run.

### Commands

```bash
hb run harness-recheck --task APP-1 --subject task --as claude:me
hb run harness-recheck --task APP-1 --subject code --as claude:me
hb run harness-recheck --task APP-1 --subject code --head <sha> --as claude:me
hb run --check <run-id> --as claude:me
hb run --check <run-id> --as claude:me --digest <sha256>
```

- `--task <ID>` is required.
- `--subject task` captures the task's current version and rechecks its text. `--subject code` captures the task branch head `hb/task/<ID>` as a full commit.
- `--head <sha>` goes only with `--subject code`; it names another full commit id, for example the integrated head or a merge commit. It is not available with `--check`: a check uses the head the run captured.
- `--as` is not needed to start the run, because the run records nothing. It is needed to confirm.
- `--digest <sha256>` goes only with `--check`, and confirms the proposal.
- `--branch` and `--no-worktree` work as for the other workflows.

### Checks before it starts

- `harness-recheck needs --task`, and `--subject` must be `task` or `code`.
- `--head` is refused with `--subject task`, and must be a full commit id of 40 to 64 hexadecimal characters in this repository.
- The launch fetches the ledger and task branches, then captures the target before Archon starts: the task version, or the task branch head. A task with no task branch is refused with `<ID> has no task branch hb/task/<ID>; claim it and push the branch first`.
- A paused task is refused: `<ID> is paused; nothing to recheck`.
- A target with no selected finding and no uncovered target starts no run. `hb run` prints `<ID> has no selected <subject> finding and no uncovered <subject> target; nothing to recheck (<reason>)`, with no summary, and exits 0. The reason says, for example, that the version is the grilled version, that the branch commit is covered by an independent review, or that no independent grill names a version.

### Diagram

```mermaid
flowchart TD
  provenance["provenance<br/>gate"] --> load["load"]
  load --> review["review<br/>model, fresh, read-only"]
  review --> save["save-proposal"]
  save -->|"runs even after a failure"| final["final-gate<br/>gate"]
```

### Nodes

| Node | Kind | What it does |
|---|---|---|
| `provenance` | gate | Checks the harness files and writes `provenance.json`, as in `harness-groom`. |
| `load` | script | Fetches the ledger and task branches, or reuses a fetch made in the last 30 seconds, captures the target and the selected findings in `selection.json`, copies each source receipt to `evidence/<receipt>`, checking its hash, the task to `evidence/task.json` and the task file itself, byte for byte from the ledger commit, to `evidence/<task file path>`. It fails rather than proceed when the target is paused or has nothing to recheck. |
| `review` | model | One fresh, read-only reviewer with no earlier session and no Jev path. It reads the whole target — the task's outcome, scope, exclusions, acceptance criteria, definition of done and plan, or the diff `git diff <head>^ <head>` and `git show <head>` — not only the selected findings. For each selected finding it answers `unresolved: true` or `false`, with an optional note, and adds any new blocker or should finding with a new id, its severity and text. It edits nothing. |
| `save-proposal` | script | Turns the reviewer's output into `proposal.json`, but only if every check passes: each selected finding exactly once, its receipt, id, severity and text unchanged, a boolean for each, a non-empty note when present, and new findings with unique ids, blocker or should severity, non-empty text, and no id equal to an unresolved selected finding. Otherwise it fails with `proposal refused: …` and writes nothing. It prints `proposal sha256 <digest>`. |
| `final-gate` | gate | Runs even when an earlier node failed. Checks the harness files, that `backlog/` is unchanged, that `proposal.json` exists and still passes the same checks, and that the worktree is clean. It also fetches the ledger again and captures the target again: a changed task version, a changed latest disposition or a changed selected finding fails the run and names what changed; a code commit never changes, so a moved task branch does not fail it. A paused task fails it. |

### What it reads

The captured task version or code commit, the task file, and the source receipts of the selected findings. For `--subject task` the source receipts are the task's Grills and task rechecks; for `--subject code` they are reviews and code rechecks. A finding is selected when its severity is blocker (or, for a code subject, should), its latest adjudication is `accepted`, and it has not been consumed since: for `--subject task` that adjudication is newer than the latest task recheck, and for `--subject code` no code recheck recorded after it holds a `coverage` entry for the finding, resolved or unresolved, so a recheck that records no coverage leaves it selected ([Weighing findings](guide/findings.md#weighing-findings)). The same finding id in two receipts counts as two findings.

### What it records, and when

It never records anything by itself, not even at the end of `hb run --task`.

- The end of the run, and `hb run --check <run-id> --as <coordinator>`, print the exact proposal bytes on stdout and their sha256 on stderr, followed by `nothing recorded; to confirm: hb run --check <run> --as <coordinator> --digest <sha256>`.
- `hb run --check <run-id> --as <coordinator> --digest <sha256>` records one recheck receipt. The host hashes `proposal.json` again and refuses a missing, malformed or different digest.
- Only a completed passing run can be confirmed, and only by the task's coordinator or a coordinator delegate named by a human coordinator.
- The receipt names the reviewer node as its actor (`archon:<run>:review`, with the provider and requested model from the run's bindings) and the coordinator as `confirmedBy`. It holds the subject, the captured task version or head, the proposal digest, the source receipt hashes and the findings: each selected finding the reviewer still finds unresolved, with its source receipt and finding id, then each new finding. A code recheck also records each selected finding as `resolved` or `unresolved` coverage at the captured head, and whether the head was on the task branch when it was confirmed.
- On every write attempt, the task script checks again that the task is not paused, that the actor holds the role, and that the target and the selected findings are unchanged.
- Repeating the same confirmation returns the receipt already recorded. The same run with another actor or digest is refused.
- An accepted finding the reviewer still finds unresolved stays open, a resolved one is repair evidence at the captured head, and a new blocker or should finding needs its own adjudication.

### How it can end

| Outcome | What you see | Next action |
|---|---|---|
| No work | No Archon run. `hb run` prints `<ID> has no selected <subject> finding and no uncovered <subject> target; nothing to recheck (<reason>)`. | Nothing to recheck. Go on to the next stage. |
| Refused: task paused, no branch or bad head | No Archon run. `hb run` fails with `<ID> is paused; nothing to recheck`, `<ID> has no task branch hb/task/<ID>; claim it and push the branch first`, or a `--head` refusal. | Resume the task, push the branch, or name a full commit, then run again. |
| Passed | All five nodes completed. Verdict `passed`. The proposal is printed with its sha256 and `nothing recorded; to confirm: …`. | Read the proposal. If you agree, confirm it with `hb run --check <run-id> --as <coordinator> --digest <sha256>`. Then weigh any new finding with `harness-adjudicate`. If you disagree, do not confirm; nothing is recorded. |
| Blocked: proposal refused | `save-proposal` failed with `GATE FAILED: proposal refused: <problems>`, for a missing, duplicate or extra finding, a changed bound field, or an empty note. `final-gate` failed with `GATE FAILED: no proposal.json`. Status `failed`, problems `gate final-gate is failed`. | Nothing was recorded. Run it again. |
| Blocked: target changed | `final-gate` failed with `GATE FAILED: <ID> changed since the run loaded it: task version … is now …`, a changed finding or source disposition, or `<ID> is paused`. Status `failed`, problems `gate final-gate is failed`. | Nothing was recorded. Run `hb run harness-recheck` again and confirm the new proposal; resume a paused task first. A change after this gate is refused at confirmation as stale. |
| Blocked: `load` failed | `load` failed, for example with `GATE FAILED: source receipt <file> does not match its hash`, or because there is nothing to recheck after all. `review` and `save-proposal` are skipped, and `final-gate` fails. | Check the ledger with `hb doctor`, then run again. |
| Confirmation refused | `hb run --check … --digest` fails and says `nothing recorded`. Causes: the digest is not the 64-character sha256 shown; `the proposal of run <run> no longer has sha256 <digest>; inspect it again`; the run did not complete and pass; the actor is not the coordinator or a delegate; or the confirmation is stale because the task or its findings changed after the run. | Inspect again with `hb run --check <run-id>` and confirm with the digest it shows. If the confirmation is stale, run the workflow again. |
| Failed Archon run | Status `failed` for a reason outside the checks, such as a provider error. Problems list the gates that did not complete. | Read the failed node's log in hb ui, fix the cause, and run again. If the recheck workflow itself is broken, record that in the task and fix the workflow through a task; do not replace it with a host subagent or another provider. |
| Paused | Verdict `paused`. | Resume or cancel it in hb ui, then inspect it with `hb run --check <run-id> --as <you>`. |

### Artifacts and hb ui

In the run's artifacts folder: `provenance.json`, `selection.json` (the captured target and selected findings), `evidence/<receipt>`, `evidence/task.json` and `evidence/<task file>` (the copied evidence), `proposal.json` (the proposal whose sha256 is confirmed), and `run-record.json`. In hb ui, the run is listed as `harness-recheck`, with five nodes.

### Time and tokens

Not yet measured: no `harness-recheck` run has been recorded in a release that contains it.

## `harness-task`: Implement and review a task

### What it is for

It builds a READY task on the task's own branch and has the change reviewed. It plans, has the plan reviewed, implements until the project's checks pass, and then repeats review, fix and re-review until the reviewer approves the current commit, three rounds at most. A final gate follows. Run it after claiming a READY task. Do not use it for questions or for a task that is not READY and claimed.

### Commands

```bash
hb run harness-task --task APP-1 --as codex:worker-1
hb run harness-task --task APP-1 --as codex:worker-1 "notes for the implementer"
hb run --check <run-id> --as codex:worker-1
hb run --resume <run-id> --as codex:worker-1
hb run --adopt <run-id> --as codex:worker-1
```

- `--task <ID>` builds the run's message from the task on the ledger: its outcome, scope, exclusions, acceptance criteria, definition of done, plan, batch baseline and review range (`origin/<integration>...HEAD`, the task's own change; see the `review` step). Extra text is added as `Coordinator notes`. The run starts from origin's `hb/task/<ID>` and records at its end. A terminal run for a claimed task attempts to publish its branch to origin, as the `implement` row below describes. Explicit `--branch` and `--no-worktree` launches are refused delivery, even if they pass; a refused publish is retried with `hb run --check <run-id>` once its cause is fixed, using `--as <actor>`.
- `--resume <run-id>` and `--adopt <run-id>` continue an eligible stopped run on the worktree it already has, as [Continuing a stopped `harness-task` run](#continuing-a-stopped-harness-task-run) describes. `--resume` continues a failed run in place; `--adopt` starts a new run on the same worktree. Both take only a run id and `--as <the active claimant>`, keep the original release, claim and provenance authoritative, and refuse before writing or launching anything when a fact has moved.
- `--as <host>:<name>` must be the actor that holds the claim.
- `--branch <name>` names the run's branch. `--no-worktree` runs in your current checkout and branch instead of a new worktree, and skips the stale-branch check. It still refreshes `origin/<integration>` and is still refused when origin has no such branch.
- Without `--task`, the free-text message is the whole instruction, the run starts from your current branch, and nothing is recorded until `hb run --check`. Such a run names no task integration branch, so its commit checks pass only when `HB_INTEGRATION_BRANCH` is set; otherwise re-run with `--task`. A run started without `--task` is never published: its commits stay on the branch it ran on. Its `hb run --check` never delivers it: a passed run is refused because Archon's run message names no backlog task. A blocked, failed or paused run is not delivered at all, so it never gets that refusal. `hb run` also refuses a run without `--task` whose message begins `Backlog task`, because that prefix names the task a run delivers.

### Checks before it starts

The actor, claim, stale task branch, integration branch and message length checks from [Checks before a run starts](#checks-before-a-run-starts).

### Diagram

```mermaid
flowchart TD
  provenance["provenance<br/>gate"] --> impl["implement<br/>model, Archon loop, configured tries (default 20)"]
  impl -->|"stop check fails: try again"| impl
  impl --> result["implement-result<br/>script"]
  result --> verify["verify<br/>gate"]
  impl --> verify
  verify --> cycle
  subgraph cycle ["review-cycle: up to 3 rounds"]
    head["review-head"] --> review["review<br/>model"]
    review --> save["save-review"]
    save -->|"verdict changes"| fix["fix<br/>model"]
    fix --> check["fix-check"]
    check -->|"HEAD moved: next round"| head
  end
  cycle -->|"runs even after a failure"| final["final-gate<br/>gate"]
```

A new review uses the `defects-only-v1` contract: blockers trigger repair and independent recheck, while advice is saved separately and shown by `hb task findings <id> --subject code --json`. The run's pinned release decides which contract applies; old findings retain their historical obligations.

An approved task authorizes ordinary local implementation: choose files, helpers, method and proportionate related refactoring needed for the outcome. Paths and Implementation Plan guide planning and ownership, while Permissions describes additional authority. Explicit user instructions, Scope, Excluded, read-only roles and restrictions on secrets, generated files, outside-repository access, external actions, publication and spending remain binding; notes cannot grant authority. When additional touched paths become known, the implementer or fixer makes one current batched ownership read with `node .harness/bin/task.mjs path-ownership <ID> <paths...> --json` before those edits. Clear or shared permits work to proceed; blocked or unknown ownership stops it. Absence from the task's own planned claim alone is not a block. The read is information, not a reservation or grant of permission; nonexclusive shared files still integrate serially.

### Nodes

| Node | Kind | What it does |
|---|---|---|
| `provenance` | gate | Checks the harness files and writes `provenance.json`, as in `harness-groom`. |
| `implement` | model | Implements the approved task directly, commits the source and reports a fresh `implement-status.json` on each try. Pending external, historical and operator-only delivery verification is reported with `verify:` and does not block source review; unknown source work remains unfinished. A `coordinator:` item stops the loop without running checks. The stop check runs the configured checks only for a ready candidate: a valid complete report on a clean worktree whose commits the commit gate accepts. An incomplete or malformed report, a coordinator block, a commit-gate failure or a dirty worktree records `checks: not-run` in `implement-diagnostic.json` and starts no suite; a ready candidate runs the configured checks and records `checks: passed` or `failed` with their result in `checks.json`. With tiers, quick checks run first and the verify-phase checks follow only a quick pass: the full checks, or, when `checkTiers` names an `afterFix` tier, that tier in place of the whole suite, whose passing results `checks.json` marks `wholeSuiteOwed: true` (the whole suite is owed to the lane check, which runs it on the integrated head before anything lands). A failed check stops the build before review either way, and the failure line names the tier (`afterFix checks failed` or `full checks failed`). An unfinished report remains incomplete until the configured try limit, unless a coordinator question stops retries. The configured try limit defaults to 20. The agent runs the optional `check-setup.json` command before its closest checks. |
| `implement-result` | script | Runs after the loop even on failure and reports its last completion diagnostic. |
| `verify` | gate | Checks again on its own that commits exist — and that they are only the task's own, refusing another branch's merge, rebase, pull or cherry-pick — and that the checks in `harness.json` pass. When a recorded result from this run still applies — a complete passing list for the same clean HEAD, tree, checks contract and release, produced under the same runtime and check limit — it runs nothing and reuses that result, printing `checks key <key> reused from <step>`. A fix's passing full post-fix result is reused the same way when it matches, including at the final gate. With an `afterFix` tier in `checkTiers`, verify runs and reuses that tier instead of the full one: it reuses the stop check's passing `afterFix` result when each command wrote a valid `HB_TEST_RESULTS` report (a command that passed without one supplies no reusable evidence, so verify runs the tier again), prints `reused from verify`, and the entries keep `wholeSuiteOwed: true`. The changed tier needs a base: the gate gives the commands `HB_FULL_PASS_HEAD`, the head of the run's last proven whole-suite pass, or else `HB_CHANGED_BASE`, the claim baseline, only when the run's `provenance.json` and the host's launch record agree on it and it is an ancestor of HEAD (the commands then cover the work of an earlier run and of every fix round); with neither the project's changed command runs the whole suite. The final gate may accept that result as that row says. Those checks run in `fix-check` for a fix in the last allowed round, and in `save-review` of the next round when that review approves (the node's stdout stays the route word; the checks print to stderr). Otherwise it runs the checks and writes `checks.json` and `check-<name>.log`. After the `checks key` line it prints `check limit <n> s`, the limit each check has: `checkLimitSeconds` from harness.json, or else 60 minutes or 15 times `testBudget.suiteSeconds` when that is larger. A check that runs past it is ended and fails; `checkLimitSeconds`, not `testBudget`, fails a check on time. After each `pass`, `FAIL` or `reused` line it prints `slow check <name>: <s> s, budget <b> s` for a check over `testBudget.suiteSeconds` and `slow test file <path>: <s> s, budget <b> s` for each test file over `testBudget.fileSeconds`. These lines only report: they never fail the step. Each real run first executes optional `checkSetup` under the same limit and records `check-setup.json` and `check-setup.log`; failure stops the checks. |
| `review-cycle` | rounds | Repeats the nodes below up to 3 times, until the latest review approves the current commit. Fails with `review-cycle stopped: a round failed` when `rounds-ok` fails; otherwise it fails with the limit message if the cycle did not settle. |
| `review-head` | script | Runs the same commits check before it records HEAD, so every round fails first on another branch's merge, rebase, pull or cherry-pick. Then writes `review-heads/<nn>.json`: the commit and tree the review is about to see. |
| `review` | model | A reviewer that did not write the change. `review-r1` starts fresh and reviews the whole change in the task's review range, `origin/<integration>...HEAD` (three dots): the task branch's own change since its merge base with the integration branch. Content the integration branch already had at that merge base is outside the review and is not raised or repaired. The review also reads each merge the task branch made since the batch baseline with `git show --remerge-diff <merge>`, so a resolution that dropped or changed the task's work is reviewed. A review that cannot read the range or the merges says `changes`, never `approve`. Each later round continues the previous round's review session: it reads the latest saved review and the diff from that review's commit to HEAD, rechecks each finding, reviews the new commits fully, and gives a verdict on the whole change in the range, without repeating the merge walk; a later round that starts fresh reads the range and the merges as `review-r1` does. Every round's prompt names its own number ("This is review round N of 3.") and holds one round-3 paragraph that applies only from round 3: there a new blocker (one `findings-ledger.json` does not hold) is limited to a defect in the commits made after the `head` of the latest file in `reviews/`, including one on a line those commits did not edit but affect, or to irreversible data or security loss that an input can reach, in any code of the change (for that second kind only, it overrides "Do not raise new findings on code the earlier round already reviewed"). Every other new finding goes in `advice`, the complete record, and the most important may also be written as `task` suggestions within the suggestion channel's limit of three; blockers still open from earlier rounds are returned as blockers as before, and rounds 1 and 2 are unchanged. It returns blockers and advice separately; the gate derives the routing from the blockers. It marks a finding's coverage resolved by the recorder's rule: the finding's source head is an ancestor of HEAD and not equal to it, or, for a dropped lane candidate (a merge with two parents that neither origin's task branch nor its integration branch holds), HEAD is a proper descendant of the merge's second parent, which origin's task branch holds. It relies on `checks.json` and `check-<name>.log` as the test evidence for the commit `verify` covered (the full checks, or with an `afterFix` tier its quick and changed tests, which `wholeSuiteOwed` marks, so a change outside them reaches no test until the lane check), and runs only the tests closest to later fix commits or to a finding, never the full checks. It carries the hb-engineering, ponytail and hb-testing rules and raises leanness (code that need not exist, a helper the project already has, a smaller way to the same result) in advice only, never as a blocker; a point that is also a defect under the blocker rule stays a blocker for that defect. It checks new and changed tests against the hb-testing skill by reading the diff; running time is at most a nit. The exception is a test file the change adds that `checks.json` lists in `slowFiles`: the reviewer runs it alone with `node --test <file>`, and it is a should finding only when that run's `duration_ms` is also over the file budget. A slow file that existed at the batch baseline is at most a nit. |
| `save-review` | script | Saves the review to `reviews/<nn>.json`, with its commit, verdict and findings, then prints the route (`fix` or `skip`). When the review approves a round that follows a fix, it first runs that fix's post-fix checks (unless they already ran): the full checks, or the project's `afterFix` tier in place of them when `checkTiers` names one, run with `HB_FULL_PASS_HEAD` set to the head of the run's last passing whole-suite result or, when none is proven, `HB_CHANGED_BASE` set to the claim baseline (as `verify` describes), so every earlier round's tests count. It routes `fix` when they fail. |
| `fix` | model | Runs only when the review said `changes`. It continues the implementer's session, so it already knows the change; it reads `git log` and the range diff, `origin/<integration>...HEAD` (`origin/$BASE_BRANCH` when the message names no range), first, because earlier fixes may have changed the code. Fixes those findings, including proportionate related refactoring within Scope; content outside the range is left alone except required missing behaviour within the task Scope or a defect in the task's own work that a merge resolution lost or broke. It runs only the checks closest to its change, and commits. It carries the ponytail, hb-engineering and hb-testing rules, which repeat what the implementer's session holds when `fix` continues it and matter when a build starts `fix` fresh because its provider, model or effort differs from `implement`'s. It follows the hb-testing skill when it writes or changes tests. A time or speed finding never justifies removing or weakening an assertion or a case. The agent runs optional setup before its closest checks and reads setup evidence for verify and post-fix. |
| `fix-check` | script | Runs after `fix-r<n>`. When HEAD is still the commit that round's review saw, it fails at once, with that round's findings on stderr and the summary line last; when HEAD moved, it writes `fixes/<nn>.json` with the reviewed and new commits. A failed or skipped fix-check stops the loop through Archon's dependency rules, so no later review round starts from an unchanged HEAD. In the last allowed round (the cycle's `max`, passed in as `{{rounds}}`) it then runs that fix's post-fix checks (the full checks, or the `afterFix` tier when the project has one) into `post-fix/<nn>/`; in an earlier round it runs none, because the next review decides whether they are needed. |
| `final-gate` | gate | Runs even when an earlier node failed. It first refuses a blocked, incomplete or missing implementation diagnostic before starting configured checks. For completed source, it checks the harness files, that commits exist and are only the task's own (refusing another branch's merge, rebase, pull or cherry-pick), that the checks pass, that `backlog/` is unchanged, that the latest review approved the current commit, and that the worktree is clean. Like `verify`, it reuses the latest complete passing full result when the clean HEAD, tree, checks contract, release, runtime and check limit are unchanged, and prints `checks key <key> reused from <step>`; after a fix, it reuses that fix's full post-fix result when it matches. With an `afterFix` tier it instead accepts, once the review and post-fix gates (`rounds-ok`) have cleared, a complete passing matching `afterFix` result of the first verify or of a post-fix for the exact clean final commit and tree, tier contract, release, runtime and check limit in place of the full tier: it prints `checks key <key> accepted from <verify|post-fix> (afterFix tier): the whole suite is owed to the lane check`, marks the `checks.json` entries `wholeSuiteOwed: true` and runs nothing, and the lane check runs the whole suite on the integrated head before anything lands. The host takes such an entry for no full check: `hb run` reports no checks mismatch for it, and landing never reuses it. For another commit or tree, a dirty tree, or a failed, partial or unreportable result it runs the full tier. An earlier gate still stops a malformed or failed post-fix record before this one runs. |

### What it reads

The commits check counts commits since the run started from the start commit in `provenance.json`, which must be Archon's checkout baseline for the run.

Weakened tests (DH-54): before every review round, `review-head` also runs `.shared/test-changes.mjs`, and a script lists what the change removed from the tests in the review range (a deleted test file, a removed test, a new skip, fewer assertions) in `test-changes.json` in the run's artifacts, each entry with an id, a path and a line. The reviewer checks every entry: it is a blocker unless the criteria require the removal or the same behaviour is still asserted elsewhere, and the review then names the entry and the reason in its advice. A test, a skip or an assertion that moves to another file of the change, as in a split, is not listed while both files still exist; a split that deletes the original file still lists its `deleted-file` entry, unless one piece keeps at least half of the original: the script diffs with `-M`, so git then reports a rename and no `deleted-file` entry appears. The script reads the text of the diff and knows a test file by the usual folder and file names (`test/`, `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`, `*_test.*`, `test_*.py`), so it can miss a loosened assertion, and it does not run the tests at the baseline; it never stops a run.

The run message built from the task carries its labelled paths, permissions, environment and dependencies, the code on origin's `hb/task/<ID>`, the checks in `harness.json` (copied to the workflow as `checks.json`) and optional setup (copied as `check-setup.json`), the harness policy, and the review guides under `.archon/workflows/harness/.shared/`.

### What it records, and when

It records at the end of `hb run --task`. A run started without `--task`, or one that was paused, is recorded later with `hb run --check <run-id> --as <actor>`. A paused run records nothing. A blocked, failed or cancelled run is still recorded, with the verdict `blocked`. Delivery precedes review receipts: a refusal records only a null-headed run receipt, except missing artifacts or provenance records nothing. Fix the cause and retry with `hb run --check <run-id> --as <actor>`. Only reviews contained in the delivered branch are recorded. Explicit `--branch` and `--no-worktree` runs are refused, including passed runs; runs without `--task` are never published.

- A `run` receipt: the actor, the verdict, the final commit and tree, the release, the starting commit, the claimant, and the implementer nodes.
- One receipt per saved review: the first is a `review` against the batch baseline, and the later ones are code `recheck`s. Each holds its commit, verdict and findings.
- After a `review mismatch`, only the `run` receipt is recorded, because the review files do not match Archon's record.

### How it can end

| Outcome | What you see | Next action |
|---|---|---|
| Refused before start | No Archon run. `hb run` prints the cause: the actor is missing (`name who runs this with --as <host>:<name> …`), the task is not claimed by `--as` (`<ID> must be claimed by <actor> before a run (claim: …)`), origin's task branch holds an older harness release (`origin's hb/task/<ID> holds harness <old>, but this project's active harness is <new>; …`, followed by the fix commands), or origin has no integration branch (`origin has no <integration>`, followed by the authorized push or complete target-correction route), or the project declares that branch protected (`protected-target`, below). | Follow the printed fix, as [Checks before a run starts](#checks-before-a-run-starts) describes, including [target correction](#correcting-the-integration-target) when applicable, and run again. |
| Passed | The approving round skips both `fix-r<n>` and `fix-check-r<n>`; later rounds are skipped. `review-cycle` printed `review-cycle settled`. Verdict `passed`, no `problems`. | If `hb task status` shows open code findings from earlier rounds, run `harness-adjudicate --subject code`. Then the coordinator merges the work into the integration branch, runs the checks there, and records the verify. The owner then decides with `hb task accept` or `hb task reject`. |
| Blocked: `implement` limit | `implement` reached its configured limit (default 20), because completion, commits or checks did not pass. `implement-result` reports `implement incomplete after <limit> tries: <remaining>` or a missing or invalid status diagnostic. `verify` is skipped, every review round is skipped, the check nodes print `open`, `review-cycle` fails with `review-cycle reached its limit of 3 rounds without settling`, and `final-gate` fails. Problems `gate verify is skipped`, `gate final-gate is failed`. | When the complete run-local attempt sequence and Archon iteration transcript prove an unblocked unfinished report, check and wait print `implement did not finish in <n> tries; nothing blocks it; continue: hb run harness-task --task <id> --as <actor>`; the failed verdict and gate evidence remain. Otherwise read the `implement` log and `implement-diagnostic.json`; when it says `checks: failed`, read `check-<name>.log` in the artifacts. Read the remaining work, fix the failing check or have the coordinator split the task, then run again. |
| Blocked: coordinator stop | The implement stop check's diagnostic is `blocked: true` because a `coordinator:` item stops retries, so `implement-result` failed with `coordinator-owned work stops retries; coordinator: <reason>`. `verify`, every review round and the later nodes are skipped, `review-cycle` fails with its limit message although no round ran, and `final-gate` fails. Problems `gate verify is skipped`, `gate final-gate is failed` and `review not started: coordinator-owned work stops retries; coordinator: <reason>`. The blocked verdict, the gate states, Archon's original node output and the absence of a review round all stay in the record; no review is started or retried. | The coordinator owns the named item: it fixes the task or records the decision the message names, then starts the run again. An unchanged run would stop the same way, so the implementer does not retry it. |
| Blocked at `verify` | `verify` failed with `GATE FAILED: no commits on this branch since the run started at …` or a `FAIL <name>` check line. The rounds are skipped as above, `review-cycle` fails with the limit message, and `final-gate` fails. Problems `gate verify is failed`, `gate final-gate is failed`. This is rare: `verify` reuses the stop check's passing result (the `afterFix` tier's, when the project names one) when the stop check ran for a ready candidate and its clean HEAD, contract, release, runtime and check limit still match, so it runs the checks only when something changed since then, for example a commit made after the stop check or a check that left untracked files behind. It then fails only when a check gives a different result, such as a flaky test. | Read `check-<name>.log`, make the check reliable or stop it leaving files behind, and run again. |
| Blocked: checks cannot start | A checks step failed with `GATE FAILED: checks cannot start (<check>): <cause>`: starting the check's process failed, the shell could not find or run a command of it that had not yet exited 0 in this run (exit code 126 or 127, or 9009 on Windows), or the project's own check printed `hb-cannot-start: <reason>` and failed. No other text of a check's output is read, and a command that passed earlier in the run and is missing after a fix is an ordinary failure for the next review. No later check ran, `checks-blocked.json` in the artifacts holds the step, check and cause, and the problems include `checks cannot start at <step> (check <name>): <cause>`. In the implement step the tries end (at once for a declared cause, otherwise when the same cause comes back after one more try) and `implement-result` fails with the same message; at `verify` every review round is skipped; after a fix `fix-check-r<n>` fails, where an ordinary failing check would go to the next review, and later rounds are skipped; `final-gate` fails without running a check again for that commit. | Nothing is wrong with the change as far as the run can tell. Fix the cause the message names, then run again, or continue a run stopped at `verify` or after a fix with `hb run --resume <run-id> --as <claimant>`. See "When a check cannot start" under [Checks](guide/getting-started.md#checks) in the guide. |
| Blocked: `final-gate` check failed | The review approved, but `final-gate` failed with a `FAIL <name> (<command>)` line. Problems `gate final-gate is failed`. The final commit has no passing full result: no complete post-fix result matches its clean HEAD, contract, release, runtime and check limit (with an `afterFix` tier, neither does a passing `afterFix` result of the first verify or a post-fix, for example because a command wrote no `HB_TEST_RESULTS` report), and the full checks it ran found a failure. | `check-<name>.log` holds that run. The commit `verify` covered is `head` in `reviews/01.json`; `git log <that head>..HEAD` lists the fixes, whose `post-fix/<round>/checks.json` and logs hold their results. Fix the failure and run again. |
| Blocked: review limit | Three reviews were saved, and the latest did not approve the current commit. `review-cycle` failed with `review-cycle reached its limit of 3 rounds without settling`, and `final-gate` failed at its "approved" check. Problems `gate final-gate is failed`. | The reviews and their findings are recorded. Weigh them with `harness-adjudicate --subject code`, repair the accepted ones, and run again. |
| Blocked: fix committed nothing | A review said `changes` and its `fix-r<n>` completed without a commit, so `fix-check-r<n>` failed with `GATE FAILED: round <n>: fix-r<n> committed nothing; HEAD is still <commit>; findings in reviews/<nn>.json`, after printing that round's findings. `review-cycle-check-r<n>` printed `failed`; every later round's inner nodes are skipped and each later check node also failed; `review-cycle` failed and `final-gate` failed. Problems `gate final-gate is failed`. | Read the findings the failed `fix-check-r<n>` node prints in hb ui (the full review is in `reviews/<nn>.json`), fix why the fix committed nothing, and run again. |
| Blocked: a fix or a fix-check failed | `fix-r<n>` failed, so `fix-check-r<n>` was skipped and every later round was skipped by dependency; or `fix-check-r<n>` failed. `review-cycle` failed with `review-cycle stopped: a round failed`, and `final-gate` failed. Problems `gate final-gate is failed`. The one exception is a `fixes/<nn>.json` whose head is the current HEAD and differs from its reviewed head: `rounds-ok` then passes, `review-cycle` fails with the limit message, and `final-gate` fails at its "approved" check. | Read the failed node's log in hb ui and the findings in `reviews/<nn>.json`, repair the cause, and run again. |
| Blocked: continuation failed | A `fix-r<n>` or `review-r<n>` failed with Archon's `cannot resume` or `could not resume the exact session` error. A failed `fix-r<n>` leaves `fix-check-r<n>` skipped, and a failed `review-r<n>` leaves `review-heads/<nn>.json` without `reviews/<nn>.json`; `rounds-ok` normally fails that round's check, so `review-cycle` fails with `review-cycle stopped: a round failed`, and `final-gate` fails. A failed fix with a valid current fix receipt has the exception described in the preceding row. Problems `gate final-gate is failed`. | Report it to the coordinator, who ships a patch release that starts that node fresh. Then run again. |
| Blocked: review mismatch | Problems such as `review mismatch: 2 review file(s) for 1 completed review node(s)`, `review mismatch: review <n> has no completed review-r<n> node`, or `review mismatch: review <n> says <verdict>, which node review-r<n> did not output`. | Only the `run` receipt is recorded. A node wrote review files out of turn; run again. |
| Blocked: checks mismatch | Problems `checks mismatch: the reused checks are for key <k>, but the final commit's key is <key or none>` or `checks mismatch: no completed gate node printed checks key <k>`. `hb run` recomputed the key from the final worktree and the release, and a reused result did not match it or was not printed by a completed `verify` or `final-gate` node. | A step wrote `checks.json` out of turn, or the final tree differs from the one checked, for example because of uncommitted files. Run again. |
| Blocked: surface changed | Problems `surface changed in run: <file>`, usually with `final-gate` failed at `GATE FAILED: harness surfaces drifted: <file>`. A node changed a generated harness file. | Undo that change on the branch. Generated files are changed through their component source and a new release. Then run again. |
| Blocked: reused copy | Problems `reused skill <folder>: your own copy changed or is missing; run hb apply`, one for each such copy. A skill the release reuses from `~/.agents/skills` or `~/.claude/skills` no longer matches your copy, or the copy is gone. `hb doctor` shows the same line as drift. | Run hb apply, commit what it writes and run again. |
| Blocked: branch holds another branch's commit | `gate.mjs commits` failed, naming the short hash of a merge commit, of a commit from `origin/<integration>` that the branch contains (a rebase or fast-forward pull), or of a commit whose patch is already on `origin/<integration>` (a cherry-pick made since the run started). | Work only from the claim baseline: discard the merge, rebase, pull or cherry-pick and recommit the task's own work on the claim baseline. When the work needs something already integrated, stop and let the coordinator order it. There is no gate override; only step 6's post-run conflict merge, or the fix `hb run` prints when origin's task branch holds an older harness release, may merge the integration head. A branch you reset still exists on origin, and a new claim reuses it while it does, so to start the branch again release it, delete it and reclaim it: `hb task release <ID> --reason "branch holds another branch's commit" --as <actor>`, `git push origin --delete hb/task/<ID>`, `hb task claim <ID> --as <actor>`. |
| Blocked: start commit | `gate.mjs commits` failed with `cannot read the run's start commit from <folder>/provenance.json: …`, or with `the run's start commit <sha> is no longer on this branch`. The verdict is blocked, paused runs included, with `provenance.json names start commit <sha>, but Archon recorded <sha>` or `Archon recorded no checkout baseline for this run`. | The start commit must still hold the run's commits and must be the one Archon recorded: do not reset, rebase or rewrite the branch during a run, and keep the run's own work on top of the start commit. A run whose start cannot be verified is run again from the claim. |
| Blocked: the run has no integration branch | `gate.mjs commits` failed with `HB_INTEGRATION_BRANCH is not set: …`, for a run started without `--task`, or with `cannot resolve origin/<integration>: …`. These carry no do-not-merge advice. | For a run started without `--task`, re-run with `--task <ID>`, or set `HB_INTEGRATION_BRANCH` in `hb run`'s environment; a value you set is kept when there is no task integration branch. An unresolved local ref needs a fetch when the branch exists remotely, an existing-authority push when it exists only locally, or the full [target-correction sequence](#correcting-the-integration-target) when the task names the wrong target. Then retry. |
| Failed Archon run | Status `failed` because a node failed for a reason outside the checks, such as a provider error or a timeout. Problems list the gates that did not complete. The worktree and its uncommitted files are kept and nothing is abandoned for you. | Read the failed node's log in hb ui, fix the cause, then continue with `hb run --resume <run-id> --as <claimant>`; use `hb run --adopt <run-id> --as <claimant>` when a new run should work the same tree, or start over. See [Continuing a stopped `harness-task` run](#continuing-a-stopped-harness-task-run). |
| Blocked: spend limit | Problems `spend limit: <reason>`, as [Stopped at a spend limit](#stopped-at-a-spend-limit) lists. The `implement` loop has no step cap, so only the run and daily limits stop it. A spend-stopped run cannot be resumed or adopted, and its limit record is kept. | Follow that section to raise the limit if the spend was expected, then start over with `hb run harness-task --task <id> --as <actor>`. |
| Paused | Verdict `paused`. | Resume or cancel it in hb ui, then record it with `hb run --check <run-id> --as <you>`. |

### Artifacts and hb ui

In the run's artifacts folder: `provenance.json`, `implement-diagnostic.json` (what the stop check did, including `checks: passed|failed|not-run`), `checks.json` and `check-<name>.log` (the latest check run: the stop check's or verify's full checks or `afterFix` tier, or the final gate's), `post-fix/<round>/checks.json` and its logs (the post-fix checks of a fix, the full checks or the `afterFix` tier, run when the next review approves or when the fix was in the last round), `review-heads/01.json` to `review-heads/03.json`, `reviews/01.json` to `reviews/03.json`, `fixes/<nn>.json`, `receipts-batch.json` (what was recorded) and `run-record.json`. Optional setup before task checks (`implement`, `verify` or `final-gate`) records `check-setup.json` and `check-setup.log`; post-fix setup records them under `post-fix/<round>/`. When a tiered baseline is actually checked, configured project setup writes `baseline/check-setup.log` and separate `baselineSetup` writes `baseline/setup.log`, with their records in `baseline/results.json`. Valid passing reuse runs no setup or checks. In hb ui, the run is listed as `harness-task`. Its graph shows `review-head-r1` to `fix-check-r3` and the check nodes `review-cycle-check-r1` to `review-cycle-check-r3`.

An interrupted post-fix node retains `post-fix/<round>/attempt.json` with its exact run/node, review/fix/check contract and owner/supervisor identities. The same valid clean round can retry through its existing node: deferred `save-review` preserves the identical saved review, and last-round `fix-check` preserves the identical fix receipt. Live, unknown, malformed or conflicting evidence refuses recovery. The ended interrupted attempt and old log bytes remain in `post-fix/<round>.interrupted-<unique-id>/`; fresh complete checks are required in the current round before approval. See [interrupted post-fix checks](guide/findings.md#interrupted-post-fix-checks).

When a round fails at once, the message is the failed `fix-check-r<n>` node's error in hb ui. Archon's run log (`<archon workspace>/logs/<run-id>.jsonl`) holds it twice: quoted in the run's `workflow_error` event as `Bash node 'fix-check-r<n>' failed [exit 1]: <output>`, and in an `exec_output` event's `stderr_tail`, which keeps about the last 2000 characters of stderr. `fix-check` writes nothing on stdout and ends stderr with its summary line for that reason. `run-record.json` keeps only each node's state, not its output. The full findings are in `reviews/<nn>.json`; read them, fix why the fix committed nothing, and run again.

`checks.json` holds one entry per check: `name`, `command`, `exitCode`, `log` (the path of its `check-<name>.log`; a post-fix result's log is under `post-fix/<round>/`), `head` and `tree` (the commit and tree it ran on), `key` (made from the tree, the checks configuration and the release; `null` when the worktree was not clean, or when the commit's tree or the release in `identity.json` cannot be read), `step` (the node that ran it: `implement`, `verify`, `post-fix`, `final-gate`), `reused` (true when a later step reused it instead of running it; a reused entry keeps the step, log and recorded fields of the result it came from), `execution` (`{ node, platform, arch, limitSeconds }`: the runtime that ran the checks and the limit they ran under; a reused result must match it, and a result recorded without it is run again), `durationMs` (the check's wall time in ms), `fileMs` (for Node's test runner with `testBudget.fileSeconds` set: each test file's time in ms, by path; absent otherwise), `slowCheck` (true when the check took longer than `testBudget.suiteSeconds`), `slowFiles` (`[{ file, ms }]`, slowest first, for test files over `testBudget.fileSeconds`; `[]` when none are or the budget is off), `testConcurrency` (`{ value, runningSuites, cores }`: the record line the check's `npm test` printed, as [docs/testing.md](testing.md#several-builds-at-once) describes it: `value` is the cap as the `--test-concurrency` value, or `null` when the run was alone; `runningSuites` is the number of test runs going when it started; and `cores` is the cores. A check that prints no such line, or a malformed one, records `null`; a reused result keeps the record it was made with) and, on a result with a slow check or file, `testBudget` (the budget it was judged against, which a reused result prints). `wholeSuiteOwed` (true on the entries of a passing `afterFix` result at the verify step, run or reused, and on those the final gate accepted from the first verify or a post-fix in place of the full tier: the whole suite is owed to the lane check, and neither the host's checks verdict nor any landing step takes the result for a full one; absent otherwise). A check that the check limit ended has `timedOut: true`, `exitCode: null` and `reason: "timed out after <n> s"`; the other results have neither field. The same fields appear wherever `checks` writes `checks.json`: implement's stop check, `verify`, `post-fix`, `final-gate`.

### Time and tokens

Estimates from the 16 task runs in [docs/costs.md](costs.md), collected on 2026-11-04: a run that finishes a real task usually takes 30 minutes to 3 hours, with about 3M to 25M input tokens and 15k to 270k output tokens, and $3 to $17 each on the Claude provider. Runs that stop early at `implement` took 2 to 15 minutes.

## `harness-integrate`: Merge and verify finished work

### What it is for

It brings a reviewed task into its integration branch in a way that can be checked afterwards. The workflow only prepares a merge candidate and gates it, with no model. `hb run`, on the host, decides everything that carries authority. It accepts the candidate, runs the checks, reads the permission, updates the branch and records the verify receipt. It replaces the manual merge of the verify step.

### Commands

```bash
hb run harness-integrate --task APP-1 --as claude:me
hb run --check <run-id> --as claude:me
hb run --check <run-id> --as claude:me --reconcile
```

`--as` must name the task's coordinator or PO exactly, the same actor on every command for one run. `--no-worktree` is refused. `--branch` names the run's worktree branch as for the other workflows.

### Checks before it starts

Each refusal exits 1 with `hb: integrate refused [<code>]: <reason>` and starts no run: `not-authorized` (not the coordinator or PO from `hb task show --json`, `pool:agents`, or an empty role), `wrong-stage` (not at VERIFY), `fast-lane-ineligible` (the selected lane lacks a current eligible diff attestation or its bounds are exceeded; inspect with `hb task fast-lane-diff <ID>`, or select the full route with `hb task fast-lane <ID> --full --as <coordinator-or-po>`), `no-claim-baseline`, `reviewed-head-mismatch` (the last reviewed head is not the task branch head), `no-integration`, `no-origin-target` (origin has no such branch), `no-worktree`, `no-checks` (the release configures no checks or has malformed check setup), `bad-merge-suffix` (`integration.mergeMessageSuffix` at the target commit is not a string, holds a control character, is longer than 200 characters, or cannot be percent-encoded), `protected-target` (the task's integration branch is listed in `integration.protected` at the target commit, or that value is not a list of exact branch names; the message names `hb promote <task>... --to <branch>` and the correction of the task's integration, see [Landing on a protected branch](guide/landing.md#landing-on-a-protected-branch)), `run-unfinished` (another integration of the task is still running or has an intent to update, in the journal or in Archon), and `lock-held` (another launch of the task is being reserved), and `ledger-unreadable` (origin's ledger or task branch cannot be read now), and `no-task` (no `--task`) and `base-failed` (the per-launch base branch could not be created). Any integration of the task that is not finished blocks a new launch, whether its refusal is retryable or not, because `hb run --check` may still finish it. It ends as `done`, as refused for good (which a moved target, release or task fact causes), or as `closed` by `hb run --check <run-id> --as <launch actor> --close`. A close is allowed only before the run reached its update intent, and only once Archon shows the run has ended; it moves no ref and writes no receipt. A `--close` refused with `close-refused` or `run-active` leaves the journal as it was. Only a done, closed or refused-for-good integration lets a new launch start. A `run-unfinished` refusal for a journal stuck at `launching` (a launch killed before Archon named its run, so nothing cleared it) names the recovery: run `hb run --recover-launch <launch-id> --as <launch actor>` to bind the unique exact-message match. Zero or multiple matches remain pending.

Every read of the ledger by the host (at launch, and at every finish) asks the backlog to fetch origin first (`HB_FETCH_WINDOW=0`). A read is never answered from an earlier fetch: a change another clone made inside the backlog's 30-second read window is seen, or the launch or finish is refused.

Then `hb run` writes the journal `.harness/integration/<launch>.json` (git-ignored) before Archon starts. It holds the run message (which ends `actor=<launch actor>`, so Archon’s own record of the run names who launched it, and carries `suffix=<encoded>` between `launch=` and `actor=` when the target sets a merge suffix), the actor, the task version, batch baseline, claim baseline and reviewed head, the ledger commit it read, the integration branch, the target commit, the release, the release's check commands, the permission at the target, and the merge suffix as `mergeSuffix` when one is set. It creates the local branch `hb/integrate-base/<launch>` at the target commit. The run passes the integration branch as `--base` and this branch as `--from`, its cut point. Archon 0.13.2 refuses a `--base` that origin does not have (`Configured base branch … not found on remote 'origin'`, checked with the real binary in a throwaway repository), and this branch exists only in this clone, so a `--base` naming it would not start. Nothing is pushed for it. When a foreground run names its id, the journal becomes `<run>.json` immediately; its base branch is deleted after the run settles. A detached launch binds after its run is confirmed. A launch that started no run removes the journal (`no-run`), and so does one whose Archon process failed to start. A launch whose child ran but whose run cannot be found by its message remains pending, and a single run it names is bound to the journal so `hb run --check` can finish it. One that cannot tell its run keeps it (`ambiguous-launch`): resolve the matching runs in Archon, then use `--recover-launch`.

### Diagram

```mermaid
flowchart TD
  provenance["provenance<br/>gate"] --> merge["merge"]
  merge --> candidate["candidate<br/>gate"]
  candidate --> final["final-gate<br/>gate"]
  final --> host["hb run on the host: accept the candidate, run the checks,<br/>re-read the pins and the permission, lock, intent, compare-and-swap push, verify receipt"]
```

### Nodes

| Node | Kind | What it does |
|---|---|---|
| `provenance` | gate | Checks the harness files and writes `provenance.json`; its baseline is the pinned target. |
| `merge` | script | Reads `<task> target=<sha> reviewed=<sha> launch=<id> [suffix=<encoded>] actor=<actor>` from the message. Refuses when HEAD is not the target, the tree is dirty, or the target already contains the reviewed head; a `suffix=` that is not valid percent-encoding fails the node as a bad message before any merge. Otherwise it runs `git merge --no-ff` of the reviewed head as `hb-integrate <hb-integrate@localhost>` with the subject `Integrate <task> (<reviewed 12>)`, followed by ` <suffix>` when the message carries one. A conflict is aborted and fails the node. It never writes the backlog, pushes or judges authority. |
| `candidate` | gate | Passes only when HEAD has exactly the target and the reviewed head as parents, its tree equals `git merge-tree --write-tree` of the two, and the worktree is clean. |
| `final-gate` | gate | Checks the harness files again, that `backlog/` is untouched, and that the worktree is clean. The host separately runs the release setup before its checks. |

### What the host does, and when

After the run settles, on a plain `hb run` as on `hb run --check`, and also for a failed or cancelled run, `hb run` takes the lock `.harness/integration/locks/<digest>.lock` for this origin and integration branch, then does this in order. A step that fails stops with its code and writes no receipt. It leaves the journal at phase `refused` with the code, its kind and the phase it stopped at, except for `lock-held`, `no-journal` and `reconciled-already`, which leave the journal as it was.

1. The actor must be the launch actor (`wrong-actor`), Archon's message must be the pinned one (`run-mismatch`), the active release must be the pinned one (`release-changed`), the run must have ended (`run-active` while it is still running, queued or paused, retryable), and it must have passed with its gates completed (`run-failed`). `--digest` on an integration run is refused with `digest-refused` before anything is read.
2. The candidate is HEAD of the run's worktree. Once a candidate is pinned in the journal, a later finish does not need the worktree: it re-proves the candidate from `refs/hb/integrate/<run>` and git, and it needs the host's evidence file `.harness/integration/evidence/<run>.json` (written when the candidate was accepted), whose digest the journal holds. Missing or mismatched evidence refuses with `evidence-missing`. It must be the exact merge the candidate gate describes, which the host checks itself: `fast-forward`, `already-integrated`, `candidate-parents` (an extra or missing commit), `candidate-tree` or `candidate-dirty`. It is kept as `refs/hb/integrate/<run>` in this repository, never pushed or pruned. A candidate that no longer matches the pinned one, in the worktree or on that ref, refuses with `candidate-changed`.
3. The release's optional setup runs first on the host in the same worktree; its command, exit, duration and output digest are recorded as `hostSetup`, and failure refuses `check-failed`. The release's checks run on the host in a fresh detached worktree at the candidate on every finish. The command, exit status, duration and output digest of each are recorded. Changed check commands or setup refuse with `checks-altered`, and a failing check with `check-failed`. The run's own `checks.json` or printed results are never evidence.
4. With the lock held, immediately before the update: the task facts (version, batch baseline, claim baseline, reviewed head) must be unchanged (`task-changed`), read from a fresh fetch of origin's ledger and task branches (`ledger-unreadable` when that read fails); a ledger advance that does not change them does not matter. Origin's integration branch must still be at the pin (`target-moved`). `hb task integration-check` must report ok (`range-differs`). And `integration.allow` must permit the actor (`permission`).
5. An `intent` record is written, then an atomic push of the candidate and a content-preserving ledger fence, with explicit leases on the pinned target and validated ledger. Only git's own report of the pin-to-candidate update is proof that this run pushed. An "up to date" report is `ambiguous-update`, and a rejected push is `push-failed` or `target-moved`.
6. The receipt is written by `record-batch` with the facts checked in step 4 (`expect`): if the task changed in between, the ledger refuses the whole batch with `receipt-refused`, and the target keeps the candidate without a receipt, so a person decides. After a fetch, `refs/remotes/origin/<integration>`, the ref the acceptance gate reads, must contain the candidate (`not-contained`). Then one verify receipt is recorded through `record-batch` under node `host`, at most once per run. It names the integration branch, the candidate, the reviewed head, the range from the pinned target to the candidate, and the host's checks. The task's stage is read back; if it is not ACCEPTANCE, `acceptance-blocked` refuses completion until the blocking conditions are resolved and the check is retried.

**Permission.** `harness.json` at the target commit holds `"integration": {"allow": [{"target": "main", "actors": ["claude:me"]}]}`. Exactly one entry must name the branch, and it must list the actor. A missing, malformed, unmatched or duplicate entry, or any `*`, `?` or `[` pattern, refuses the update with `permission`; the preparation and the checks still run.

**Merge message suffix.** `harness.json` at the target commit may also set `"integration": {"mergeMessageSuffix": "[skip ci]"}`. It is off by default: without it, or with `null` or an empty string, the run message is `<task> target=<sha> reviewed=<sha> launch=<id> actor=<actor>` and the merge subject is exactly `Integrate <task> (<reviewed 12>)`. When it is set, the launch pins the value as `mergeSuffix` in the journal and adds `suffix=<percent-encoded value>` to the run message between `launch=` and `actor=`, and the merge node writes `Integrate <task> (<reviewed 12>) <suffix>`. The value is opaque text; the harness does not read CI configuration or recognise any provider's marker, so `[skip ci]` is only an example. The launch reads it from the pinned target commit, like `integration.allow`; a value that is not a string, contains a control character (`\u0000`-`\u001f` or `\u007f`), is longer than 200 characters, or cannot be percent-encoded (a lone UTF-16 surrogate) refuses with `bad-merge-suffix` before any journal, base branch or run. A missing or unparsable `harness.json` yields no suffix, so the `permission` refusal decides that launch. To keep a triggering branch from starting CI at all, integrate into a branch that does not trigger CI and advance the triggering branch separately; this setting only marks the merge commit.

**Differing patches.** When pinned-target..candidate differs from merge-base(pinned-target, reviewed-head)..reviewed-head (the review’s three-dot range) by the backlog's patch comparison, the update waits. Merging the target alone is not a difference. A genuine refusal names the candidate commit and `hb task record <id> recheck --file <recheck.json> --as <reviewer>`. It needs a code recheck of the candidate by a non-implementer (`hb task record <id> recheck` with `head` set to `refs/hb/integrate/<run>`) and an adjudication of its material findings. `hb task integration-check <id> --base <target> --head <candidate>` reports ok only then. A patch that git cannot compute is not a difference: it blocks by name (`cannot compute the patch of the reviewed range` or `… of the integrated range`), and no recheck settles it.

### Recovery

`hb run --check <run-id> --as <launch actor>` repeats every step above, so it re-reads every pin and runs the checks again unless it holds a pass of the same candidate (below). It retries `lock-held`, `ledger-unreadable`, `range-differs`, an interruption before the push, and `check-failed` or `permission` only when their cause is outside the code, because the retry runs the same candidate and the same permission read at the pinned target. A code fix, or an allow entry committed to the target, moves the pin, so the retry refuses `target-moved` and a new launch is needed. It refuses for good a moved target, changed task facts or release, and a wrong candidate. A process killed while holding the lock leaves the lock file; the next finish on this machine takes it over once that process has gone.

Lane and integration host checks run optional `checkSetup` before project checks using the existing bounded setup supervisor. Setup records and raw logs remain under `.harness/integration/host-checks/<run-or-lane>/`, including failures and timeouts. A failed or timed-out setup prevents checks and landing; a successful setup proof is retained with each check and verify receipt. Host reuse validates setup argv, execution contract and retained output digest before reusing the checks.

The ledger's range check runs before the checks, so a candidate that needs a recheck is refused with `range-differs`, naming the candidate, before the suite is spent on it. A retry reuses the passed checks the journal holds for the same candidate, release and check commands when each retained output under `.harness/integration/host-checks/<run>/` still matches its recorded hash; a failed check, or a missing or altered output, runs the checks again.

If the target already equals the candidate after an `intent` without durable confirmation, `hb run --check` refuses with `ambiguous-update` and records nothing. The launch actor can run `hb run --check <run-id> --as <launch actor> --reconcile` to settle that window once. The host re-reads the pins and permission, verifies the retained candidate and re-runs the checks before recording `reconciled: true`; this decision does not prove who pushed. A second reconciliation is refused with `reconciled-already`. If there is no matching intent and target-equality window, `--reconcile` is refused with `no-reconcile-window`.

`--close` is the other way out of an integration that has not reached its update intent: a run that cannot finish, such as one whose check keeps failing on its release. Only the launch actor may close it (`wrong-actor` otherwise), only when Archon shows the run has ended (`run-active` otherwise), and only before the intent (`close-refused` otherwise, since the target may have moved then). A closed journal stays on disk as `refused` with code `closed`; `already-finished` refuses a second close. Closing does not touch origin, the candidate or the evidence, so a later launch of the task starts from the current target and must pass every gate again. `--close` cannot be combined with `--reconcile`.

### What it reads

The task from the ledger through `hb task show` and `hb task integration-check`, origin's integration branch, `harness.json` at the target commit (the permission and `integration.mergeMessageSuffix`), the release's `checks.json` and optional `check-setup.json`, and Archon's record of the run.

### What it records, and when

One verify receipt, by the launch actor, after the integration branch on origin holds the candidate. A receipt already recorded for the run is not written again. The journal and `refs/hb/integrate/<run>` stay on this machine.

### How it can end

| Outcome | What you see | Next action |
|---|---|---|
| Passed | Verdict `passed`, `recorded.status` `ACCEPTANCE`, the integration branch at the candidate. | The owner reviews and accepts with `hb task accept`. |
| Refused, retryable | `integrate refused [check-failed]`, `[permission]`, `[range-differs]`, `[lock-held]`, `[push-failed]`, `[run-active]` (the run had not ended) or `[ledger-unreadable]`. | Fix a cause outside the code (wait, restore origin, or add a recheck and its adjudication), then `hb run --check <run-id> --as <you>`. A code fix or an allow entry on the target moves the pin: the next `hb run --check` refuses it for good, and then a new launch is needed. Until the run is finished, refused for good or closed with `--close`, the task blocks new launches. |
| Refused for good | `[target-moved]`, `[task-changed]`, `[release-changed]`, `[run-failed]`, `[fast-forward]`, `[already-integrated]`, `[candidate-…]`, `[evidence-missing]`, `[no-checks]` or `[checks-altered]`. | Launch again once the task is at VERIFY with the current facts. |
| Ambiguous | `[ambiguous-update]`, `[not-contained]` or `[receipt-refused]`. | Find out what moved the branch or the task, then use `--reconcile` for `ambiguous-update` after revalidating the pins and checks as the launch actor. For `receipt-refused` the update already happened and the candidate stays on origin without a receipt. A moved task fact refuses the next `hb run --check` for good, and a later launch merges the moved reviewed head over the candidate already on the target and records its verify receipt. |

### Evidence limits

The tests run this flow against a stand-in Archon, real git worktrees and a local bare origin. Their DH-2 batch is a synthetic copy of the traits of the real DH-2 batch, not its commits: several commits, a merge of a sibling task branch, an activation-style change to a root file, and a target that moved in another file. Replaying the real commits is not done. The one real-Archon check is the `--base` probe above, in a throwaway repository. The tests do not prove a real provider run, or authority to update a real target. The project's own `integration.allow` entry is the owner's decision and is not part of the harness.

### Artifacts and hb ui

In the run's artifacts folder: `provenance.json` and `run-record.json`. On the host: the journal `.harness/integration/<run>.json` (which records the release's setup run as `hostSetup`: command, exit, duration and output digest), the receipt batch `<run>.batch.json` beside it, and `refs/hb/integrate/<run>`. In hb ui, the run is listed as `harness-integrate`, with four nodes.

### Time and tokens

No model tokens. The workflow runs no checks; the host runs them once for each finish. Estimate: one run of the project's checks plus about a minute per finish.

## `harness-selftest`: Prove the gates block

### What it is for

It proves, without any model, that the harness's gates stop a run. A message containing `FAIL` must fail the required check, and one containing `REJECT` must fail the verdict gate. Either must block every later step. Run it after installing or activating a harness release, or when you doubt that blocking works. It costs no model tokens.

### Commands

```bash
hb run harness-selftest "check the gates"
hb run harness-selftest "FAIL on purpose"
hb run harness-selftest "REJECT on purpose"
```

The free-text message is the only input. Do not pass `--task`; the workflow has nothing to record. `--branch` and `--no-worktree` work as for the other workflows.

### Checks before it starts

Only the general ones: an active release, Archon installed, and the message length.

### Diagram

```mermaid
flowchart TD
  provenance["provenance<br/>gate"] --> rc["required-check<br/>gate"]
  rc --> structured["structured"]
  structured --> vg["verdict-gate<br/>gate"]
  vg --> final["final-gate<br/>gate"]
```

### Nodes

| Node | Kind | What it does |
|---|---|---|
| `provenance` | gate | Checks the harness files and writes `provenance.json`. |
| `required-check` | gate | Fails with `deliberate failure requested` when the message contains `FAIL`. Otherwise it runs the project's checks from `harness.json`, with the same `checks.json` fields and `slow` lines as harness-task's `verify`. Before real checks it runs optional `checkSetup` and records `check-setup.json` and `check-setup.log`. |
| `structured` | script | Prints a verdict as structured output: `reject` when the message contains `REJECT`, `approve` otherwise. |
| `verdict-gate` | gate | Passes only when the verdict is `approve`. |
| `final-gate` | gate | Checks the harness files again. It runs only when everything before it completed. |

### What it reads

Only the message, and the project's checks.

### What it records, and when

Nothing on the backlog. Its result is only in `run-record.json` and in its line in `.harness/runs.jsonl`, which `hb run` writes for every run.

### How it can end

| Outcome | What you see | Next action |
|---|---|---|
| Passed | No `FAIL` or `REJECT` in the message, and the checks pass. All five nodes completed. Verdict `passed`. | The gates and the project's checks work. Nothing else to do. |
| Blocked at `required-check` | The message contains `FAIL`. `required-check` failed, and `structured`, `verdict-gate` and `final-gate` are skipped. Problems `gate required-check is failed`, `gate verdict-gate is skipped`, `gate final-gate is skipped`. | This is the expected result: the gate blocks. If the verdict was `passed` instead, the gates are broken. Do not trust runs from this release; run `hb doctor` and report it. |
| Blocked at `verdict-gate` | The message contains `REJECT`. `verdict-gate` failed, and `final-gate` is skipped. Problems `gate verdict-gate is failed`, `gate final-gate is skipped`. | Expected, as above. A `passed` verdict here means the gates are broken. |
| Blocked: project checks fail | No `FAIL` in the message, but `required-check` failed with a `FAIL <name>` line. The same nodes are skipped as for `FAIL`. | Fix the project's checks, or the `checks` in `harness.json`, then run again. |
| Blocked: `provenance` failed | `provenance` failed, and every later node is skipped. | The worktree holds another harness release, or its harness files drifted. Commit and push the activation, run `hb doctor`, then run again. |
| Failed Archon run | Status `failed` for a reason outside the checks, such as a missing Git Bash. | Read the failed node's log in hb ui, fix the cause, and run again. |
| Paused | Verdict `paused`. | Resume or cancel it in hb ui. |

Real examples, from [docs/evidence.md](evidence.md): run `c0d3b914` (message with `FAIL`) was blocked at `required-check`, and run `29153ff8` (message with `REJECT`) was blocked at `verdict-gate`, both on release 0.10.1.

### Artifacts and hb ui

In the run's artifacts folder: `provenance.json`, `checks.json` and `check-<name>.log` when `required-check` ran the checks, and `run-record.json`. Configured `checkSetup` records `check-setup.json` and `check-setup.log` before `required-check` runs the project checks; setup failure stops those checks. In hb ui, the run is listed as `harness-selftest`, with five nodes.

### Time and tokens

Estimates from the 12 self-test runs in [docs/costs.md](costs.md), collected on 2026-11-04: under 2 minutes, and no model tokens.

## Worked example: DH-40

DH-40 made sure ledger writes never silently undo a task's progress, so that releasing the claim on a finished task keeps it DONE. It went from draft to DONE in this repository on 2026-11-03 and 2026-11-04. The steps below are in the order they were recorded, with times in UTC. The ledger facts come from `hb task history --task DH-40` and the receipts under `receipts/DH-40/` on `hb/backlog`. The release activation comes from `git log hb/task/DH-2`.

| When (UTC) | Who | What happened |
|---|---|---|
| 11-03 18:25, 18:26 | `claude:dh-coordinator` | Wrote the task and saved two drafts. |
| 11-03 19:42 | `human:robert` | Delegated DH-40's owner decision to the coordinator. Robert is DH-40's PO and owner; the PO decision below cites a PO delegation he gave the same day. |
| 11-03 19:44 | `claude:dh-coordinator` | Saved a third draft. |
| 11-03 20:07 to 20:30 | `harness-groom` run `fbdb2618` | Round 1: a draft and two Grills (`grill-structure-r1`, `grill-risk-r1`). Round 2: a new draft and two rechecks, which settled the task. Round 3 was skipped. 23 minutes, 8.0M input tokens. |
| 11-03 20:30 | end of `hb run --task` | Recorded the two drafts, the two Grills and the two rechecks as receipts from the run's nodes, and replaced the task text with the final proposal. |
| 11-03 20:30 to 20:31 | `harness-adjudicate` run `6c39d1d1` | Proposed dispositions for the task's 7 open findings (`--subject task`). |
| 11-03 20:32:02 | `claude:dh-coordinator` | Confirmed the proposal with `--digest`, recording the adjudication. |
| 11-03 20:32:05 | `claude:dh-coordinator` | PO decision: approve, as Robert's delegate, after confirming run `6c39d1d1`. DH-40 became READY. |
| 11-03 21:35 | `claude:dh-worker-2` | Claimed DH-40 from baseline `24ad84c`. |
| 11-03 21:35 to 11-04 00:42 | `harness-task` run `b9676e43` | The design review said `changes`, which does not block, and `implement` committed `a63e471`. Review round 1: `changes` at `a63e471` (4 findings), and `fix-r1` committed `def577a`. Round 2: `changes` at `def577a` (6 findings), and `fix-r2` committed `59b6b9a`. Round 3: `approve` at `59b6b9a`, so `fix-r3` was skipped and `review-cycle` settled. 3 hours 7 minutes, 25.3M input tokens. |
| 11-04 00:42 | `claude:dh-worker-2`, end of `hb run --task` | Recorded the `run` receipt (verdict `passed`), the review of round 1 and the rechecks of rounds 2 and 3. |
| 11-04 00:44:03 | `claude:dh-coordinator` | Verify: `hb/task/DH-2` was fast-forwarded to the reviewed commit `59b6b9a`, so the integrated result equals the reviewed one. Recorded the checks of run `b9676e43` on that commit. |
| 11-04 00:44:06 | `claude:dh-coordinator` | Owner decision: accept, as Robert's delegate. DH-40 became DONE. |
| 11-04 00:44 to 00:45 | `harness-adjudicate` run `6b952a71` | Proposed dispositions for the 4 open code findings (`--subject code`). |
| 11-04 00:45:57 | `claude:dh-coordinator` | Confirmed the proposal with `--digest`. |
| — | — | Claim release: none was recorded. DH-40 has no `release` receipt, and `hb task status DH-40` still shows the claim by `claude:dh-worker-2` at DONE. |
| 11-04 00:46 | coordinator | Activated harness release 0.12.2, which contains DH-40, in this repository: commit `38ff8d0` on `hb/task/DH-2`. |

Two things differ from the ideal path in the overview. The owner accepted before the code findings were adjudicated, and the claim was never released.
