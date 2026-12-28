# Managing the backlog

The [delivery stages](coordinator-playbook.md#refine-and-ready) cover taking and closing a task. This reference covers the other half: finding what already exists, writing and editing a task without losing its decisions, splitting one that is too large and keeping the list worth working from. It is project-neutral. The examples use `APP-1`, `human:pat`, `claude:me` and `main` as placeholders; use the project's own task prefix, recorded actors and configured target. The project's Scope, Excluded, explicit restrictions and authority always win over a plan, a path list or a note.

For a release that enables private workflow routing, `workflowRemote` in the primary project manifest names the Git remote for task records, task branches and their integration target. A claim and its branch update use one transaction on that remote. Use the selected route's refs in review and in checkout recovery, and verify the effective private fetch and push destinations before a manual push under existing authority. `hb task landed` checks public reachability on `origin`. Follow the installed release's support and refusal messages before using any managed workflow.

## Find the existing task first

A duplicate splits the evidence and the decisions across two ids, and two open tasks for the same change collide when two builders work on them at once. Before every way of filing a task, `hb task new`, `hb task lesson` without `--task` and `hb task improvement`, look for an open task:

- `hb task list` shows every task and its stage; `hb task list --json` gives the same as data. `hb task show <id>` prints one task's file, its derived stage and its gates.
- `hb brief` gives the next action and the tasks most worth taking; `hb task groom` applies the health rules to every task (see [Backlog health](#backlog-health)).
- Search the ledger's text with `git -C backlog grep -n "<words>" -- tasks`, or with `backlog search` on the scratch board ([scratch board](board.md)).
- If an open task has the same outcome or the same files, add your context to it with `hb task lesson <text> --task <id>` instead of filing another; if the new work depends on it, name it in `dependencies`. A lesson is a dated note, never new scope: a task before READY takes it at its next groom, and work that a READY or later task does not cover goes through the PO's `hb task scope-change <id> --reason ... --regrill`. A declined or paused task is still where its decision is recorded, so do not recreate it.
- A REFINING task that must wait for something the ledger cannot name, such as work in another project or an owner's "not yet", gets a groom hold (`hb task groom-hold <id> --reason "<why>" --as <coordinator or PO>`, cleared with `--clear`) instead of a pause, so automatic grooms skip it and nobody has to resume it.
- A REFINING or READY task the pump must not approve or claim yet, because the PO wants to write guidance or it waits for another task's landing, gets a start hold (`hb task start-hold <id> --reason "<why>" [--until <task>] --as <coordinator or PO>`, cleared with `--clear` or by itself once the `--until` task is DONE or CLOSED) instead of a pause or a new dependency, so its version and approval stay.
- A workflow step that meets such an overlap proposes the merge or closure in its output and writes nothing: the coordinator or the PO writes the backlog.

## Create a task

```bash
hb task new "Exports stay fast for every client" --priority high --as claude:me
```

`new` assigns the id, title, `status: IDEA`, `created_date` and `ordinal`, copies the ledger's configured integration target into `baseline` and `integration`, applies any role defaults and writes the full form: every section from Description to Implementation Notes with a one-line hint and the marker lines to type between. `--description "<text>"` fills Description. `--source-task <id>` copies that task's baseline and integration when the project needs a different pair; a field naming the retired legacy branch is copied as the ledger's integration target. `--po`, `--owner`, `--coordinator` and `--implementer` set those four role fields at creation, for a person creating a task as themselves; without them `new` takes the role defaults the person recorded (`hb task role-default`). An agent leaves them out: it never writes a person's name into a role (the role rule in the hb-delivery skill).

Write the task for the people who read the backlog first, then for the agents who build it, by three rules:

- **Plain title:** the title says in plain words what a person gains, not the code it touches: `Exports stay fast for every client`, not `Rate-limit the export endpoint`.
- **Plain opening:** the Description's first paragraph is two to four plain sentences a newcomer understands, saying what changes, for whom, and what is in and out. Technical detail, file paths and code come after a blank line.
- **Outcome first:** each acceptance criterion states the outcome a person can see, then the check that proves it: `A client over the limit is told when it may retry. Check: ...`.

`hb task save` prints one `note: <id>:` line when the title or the opening holds backticked code, a file path or a function call, and still saves the task. A grill reports a breach of the three rules as a should finding, never a blocker.

**Try it for real.** When a task adds or changes something people or other programs use, write one criterion that tries it once as they would with the project's own data or the real program. Say what to expect. If the build can do this in its own worktree without writing, sending or paying anything, it runs the check and saves the output in `$ARTIFACTS_DIR/task-record.md`. Otherwise start the criterion with `after-landing:` and check it before acceptance. Internal cleanups and tests nobody uses directly need no such check. A missing check is a should finding, never a blocker.

Then set the other fields in the task file:

- **po**, **owner**, **coordinator**, **implementer**: who decides what the task is, who accepts the result, who adjudicates findings and integrates, and who may claim it: an actor id such as `claude:me`, or `pool:agents` for any agent. They come from the role defaults; an agent does not edit them. An empty one is set by the person, in the file, saved as themselves with `hb task save <id> --as human:<name>`. A recorded delegate acts under its own name; `hb task history` and `hb task who` show the delegations the project records. Never invent a delegation or approval words. One actor may hold several roles.
- **baseline:** the revision used for grooming. Use a literal Git branch name or a revision that resolves locally to a commit. A full object ID in the repository's object format must resolve to a local commit or match a branch already known locally. Example: `baseline: main`.
- **integration:** the literal Git branch name on the project's workflow remote (`origin` by default) that receives the finished work. Branch names may contain slashes and may not start with a dash. When work starts, the claim records the exact commit at the fetched integration head as its baseline. Example: `integration: release/next`.
- **environment**: where the acceptance checks run.
- **paths**: the files known to change, for planning and claim overlap; one per entry, a folder only when the task creates it or `parallel.sequences` lists it (numbered files: name the folder, not a number), with a trailing `/`. Paths and the plan guide ownership, not an exhaustive file or method restriction: ordinary authorized work may choose related files and helpers within Scope and Excluded. Before editing a newly identified path, batch it in `hb task path-ownership <id> <path...> --json` and stop for blocked, unavailable or unknown ownership. The answer is a snapshot, not a reservation or permission.
- **permissions**: additional authority beyond ordinary local implementation, committing on the task branch and running checks. Notes and remembered guidance grant no authority; external, sensitive and spending actions need the owner's actual authorization.
- **milestone**: optional Backlog.md field used by the board and reports. Use the project's existing milestone names as its tasks and config show. The harness does not order milestones or require one.
- **priority**: `high`, `medium` or `low`, with `--priority` or by editing and saving. High is work the owner wants now, work blocking delivery or another task, a safety rule, or a response to measured speed or quality loss; medium is planned improvement; low is branding, long-term research or work waiting on upstream. The dispatcher ranks by it; a missing value is reported as `no-priority` and ranks as medium.
- **dependencies**: the ids that must have landed (ACCEPTANCE or DONE) before this task can be claimed. `hb task claim <id> --on <dependency>` starts it earlier, on the reviewed branch (VERIFY) of the one that has not landed, and it lands after that one. They gate the claim; they do not move this task's stage and do not replace a split's `parent_task_id`.

Use the project's configured target rather than assuming `main`. The ledger's `integration` setting and existing tasks show it. A person, the agent owner default or a ledger-wide owner delegate can run `hb task set integration <branch>` for new tasks. An agent adds `--channel`. The command reports which coordinator or PO defaults the branch lists for landing without changing permissions. Claim, next and brief warn about a difference without blocking an approved target.

Before filling an empty role, compare `meta` with `roles.<role>.holder` in `hb task show <id> --json`. A counted handover can supply the holder while the card stays blank or names a predecessor. Grooming needs a current PO. READY and both fast-lane choices need a current PO, coordinator and implementer. Keep the saved PO, owner and handed-over fields unchanged during refinement. Acceptance waits for the owner in force.

If a holder exists and the gate still reports an empty role, check `hb task status <id> --json`, `hb task next-step <id> --as <actor>` and `hb doctor`. Ask the coordinator to check the installed task script for READY and the retained host and workflow for grooming. A missing appointment needs the authorized person's decision.

Readiness and claiming are decided by the supported checks: `hb task ready` refuses an approval that leaves the task short of READY, and `hb task claim` and `hb task next` check the actor, dependencies, paths and parallel limit. Follow the project's own integration step; do not assume a universal mandatory procedure. Refining the text to READY is stage 1 of the [delivery stages](coordinator-playbook.md#refine-and-ready).

Save validates changed nonblank target fields. READY approval and source copy validate both, including source copy with `--no-fetch`. A claim without an active claim validates integration before fetching. Edit and save a draft to correct it. For an approved task, the PO or recorded delegate uses `hb task scope-change <id> --reason "<why>" --regrill --as <actor>`, then edits and saves, re-grooms and obtains READY approval again. To create a task with the ledger defaults after a source refusal, omit `--source-task`.

## Task file format

A task is one Markdown file in `backlog/tasks/`. Front matter sits between the two `---` lines at its top, one `key: value` per line; list fields use `key:` followed by indented `- value` lines. Below it, each section is a `## Heading` whose text sits between a matching pair of marker comments. The parser defines these headings and markers:

| Heading | Marker | Contents |
| --- | --- | --- |
| Description | `SECTION:DESCRIPTION` | text |
| Scope | `SECTION:HB_SCOPE` | text |
| Excluded | `SECTION:HB_EXCLUDED` | text |
| Acceptance Criteria | `AC` | checklist items |
| Definition of Done | `DOD` | checklist items |
| Implementation Plan | `SECTION:PLAN` | text, numbered steps |
| Open Questions | `SECTION:HB_QUESTIONS` | checklist lines, `material:` first when blocking |
| Implementation Notes | `SECTION:NOTES` | text |
| Final Summary | `SECTION:FINAL_SUMMARY` | written by owner acceptance |

Each marker is a comment line: `<!-- SECTION:HB_SCOPE:BEGIN -->` opens and `<!-- SECTION:HB_SCOPE:END -->` closes; the checklist sections use `<!-- AC:BEGIN -->` and `<!-- DOD:BEGIN -->`. A heading with no marker pair, or only one of the two, is not read as that section: `hb task save` prints one `note:` line naming the missing line. A heading inside a complete marker pair is text, even if it has its own markers.

Acceptance Criteria and Definition of Done hold one item per line as `- [ ] #1 text`; the parser reads the mark and the text, the number is a display aid, and an accepted task shows `[x]`. A line that is not a checklist item in those sections is not read back. Open Questions uses the same checklist lines in a text section, and only unchecked lines are open. The one-line hints under each heading in a new task are not read; delete them if you like. Keep text inside the markers; text outside every section reads back as lost and grooming refuses a proposal that would lose it.

### Normative and non-normative parts

These fields and sections are normative: `po`, `owner`, `coordinator`, `implementer`, `dependencies`, `baseline`, `integration`, `environment`, `paths`, `permissions`, and the text of Description, Scope, Excluded, Acceptance Criteria, Definition of Done and Implementation Plan. Any change to them makes a new task version. On a READY or approved task that means the task goes back to REFINING, its grill and task recheck no longer bind the new version, and it needs a new PO decision. The exception is a save that changes only `po`, `owner`, `coordinator` or `implementer`, made by the coordinator, the PO, the owner or a delegate they recorded: it records one new version joined by a `role-change` receipt, so the earlier grill, rechecks, READY approval and claim keep counting and the stage stays; a save that also changes anything else, or a role-only save by anyone else, keeps the rule above. The same holds for a change of only the paths of a groomed task by the coordinator, the PO or a recorded delegate with `hb task paths <id> <path...> --as <actor>`, which records a `path-change` receipt; a hand edit of the paths keeps the rule above. A change to the approved scope is the PO's or recorded delegate's `hb task scope-change`, followed by approval again and, with `--regrill`, by grooming first; notes cannot authorize it. A repair of an approved task follows the delivery stages and gets an independent recheck where step 3 of [Refine and READY](coordinator-playbook.md#refine-and-ready) asks for one.

Everything else is non-normative and can be edited and saved without a new version: `title`, `labels`, `milestone`, `priority`, `parent_task_id`, `ordinal`, `created_date`, `updated_date`, `status`, Open Questions, Implementation Notes and Final Summary. Add context to a READY task in Implementation Notes rather than editing a normative field.

### Safe edits

- Save the file as UTF-8 without a byte-order mark. The parser tolerates a leading BOM when it reads a task, but `hb task save` rewrites the `status` line only when the front matter starts at the first byte; with a BOM that rewrite fails. If your editor adds one, remove it before saving.
- The `status` line is a copy of the stage derived from the receipts. Before a save you may leave it as it is; after the write it shows the derived stage. Do not use it to move a task: only receipts move it, and `hb task status <id>` gives the stage of record and every gate.
- After saving, `hb task show <id>` prints the parsed file and stage, and `hb task show <id> --json` gives the front matter and the sections as read. Compare the fields you changed. No `note:` line from `save` means every heading has its marker pair. Confirm the stage with `hb task status <id>`.

### Complete example

This file parses, reads back whole and round-trips: feeding the parsed front matter and sections back through the same renderer produces it byte for byte. Its content is neutral; replace the ids, actors and branch names with the project's.

```markdown
---
id: APP-1
title: Exports stay fast for every client
status: READY
created_date: '2026-01-05 09:00'
labels:
  - export
  - api
dependencies:
  - APP-3
ordinal: 12
po: 'human:pat'
owner: 'human:pat'
coordinator: 'claude:coord'
implementer: 'pool:agents'
baseline: main
integration: main
environment: local checkout with Node 22
paths:
  - src/export.mjs
  - test/export.test.mjs
permissions: none beyond ordinary local implementation and checks
milestone: M1 First release
priority: medium
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The export endpoint answers every request without a limit, so one client can slow it down for everyone. This task adds a per-key rate limit and a clear error above it, so existing clients keep working. It is one small service change, checked by the project's tests. Authentication, billing and the export format stay as they are.
<!-- SECTION:DESCRIPTION:END -->

## Scope

<!-- SECTION:HB_SCOPE:BEGIN -->
- The export endpoint returns at most 60 requests a minute for each API key.
- A request over the limit gets HTTP 429 with a retry hint.
- The limit comes from configuration and defaults to 60.
<!-- SECTION:HB_SCOPE:END -->

## Excluded

<!-- SECTION:HB_EXCLUDED:BEGIN -->
- Changes to authentication, billing or the export format.
- One limit shared by several keys.
<!-- SECTION:HB_EXCLUDED:END -->

## Acceptance Criteria

<!-- AC:BEGIN -->
- [ ] #1 One client can no longer slow exports down for everyone: a key that sends more than 60 export requests in a minute gets HTTP 429 for the rest of that minute. Check: the limit case in `node --test test/export.test.mjs` fails before the change and passes after.
- [ ] #2 A client over the limit is told when it may retry. Check: the retry-hint case in `node --test test/export.test.mjs` fails before the change and passes after.
- [ ] #3 Clients within the limit see no change. Check: the existing export cases in `node --test test/export.test.mjs` pass before and after.
- [ ] #4 An operator can change the limit, and it is 60 when nobody sets it. Check: the configuration case in `node --test test/export.test.mjs` fails before the change and passes after.
<!-- AC:END -->

## Definition of Done

<!-- DOD:BEGIN -->
- [ ] #1 The project's checks pass.
- [ ] #2 A new test fails when the limit is removed.
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add the limit setting to configuration and read it in the export handler.
2. Count requests per key and return the 429 response above the limit.
3. Add tests for the limit, the retry hint and the default.
4. Run the checks and update the endpoint documentation.
<!-- SECTION:PLAN:END -->

## Open Questions

<!-- SECTION:HB_QUESTIONS:BEGIN -->
- [x] Do keys share a limit? Decided: each API key has its own limit.
<!-- SECTION:HB_QUESTIONS:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-01-06: The default is 60 so existing deployments change nothing.
<!-- SECTION:NOTES:END -->
```

## Size and split

A task's run text, the message `hb run` hands a workflow, has a budget that follows the task's size: 40,000 characters for `small`, 80,000 for `large`, or the project's own `characters` in `taskLimits` (or the older `maxRunChars` for both sizes) in the ledger's `hb.json`. `hb task show <id> --json` reports its `size`, `hb task ready` refuses an approval over the budget, and `hb task groom` lists an unfinished task over it as `over-budget`; above half of the size's number it also notes `long-run-text`, advising a tighter task without blocking, and only the budget refuses. Its size class, S, M, L or XL, comes from run-text characters, acceptance criteria, plan steps and paths; `groom` reports an unfinished small task of class XL as `oversized`, and a large one above the criteria, checks, plan steps or characters of its size.

When a task cannot fit, the groom splits it and leaves the child drafts in its last round under `rounds/<last>/split/`. After `hb run --check` records the settled run, create them with `hb task split <parent> --run <exact run id> --as <the parent's PO or coordinator>`: one ledger write creates one task per draft with the ledger's next ids and ordinals, `parent_task_id`, the draft's sections and fields, and every `<parent>.<k>` placeholder rewritten to the child's real id in the parent, the children and their `dependencies`. Each child carries that round's `draft` and both `grill` receipts bound to the version the reviewers read; when the split fills in handed-over roles, a `role-change` receipt (attestation `roles-only`) recorded by the splitting PO or coordinator joins that version to the child's own, and counts because its recorder holds the parent's role. So the child is REFINING and the PO or a recorded delegate decides `hb task ready`; do not groom it again. Until the children exist, `hb task ready <parent>` refuses, writing nothing, while the task's last groom run left split drafts at its current version, and names `hb task split <parent> --run <run>`; a decline is still recorded, a change to the task text lifts the refusal, and an unreadable run record lets the approval go on. The command refuses, writing nothing, for a run that is not completed, passed and problem-free, artifacts that no longer match `run-record.json.outputs`, a run naming another task or whose last round holds no drafts, a parent that moved from `rounds/<last>/round.json.version` or already has children, and an unauthorized actor. A parent follows its children, is not claimed, and its own dependencies are ignored. A claimed task, or one whose task branch already holds commits of its own, is fixed: it is never split and needs no coordinator keep-whole decision, its split drafts are never turned into children, even from an exhausted run whose final synthesis carries `SPLIT-FIXED`, and the drafter tightens it and moves what does not fit to Excluded instead. Do not invent a second budget or drop criteria the work needs; when a task that is not fixed must stay whole, the coordinator records that decision.

## Grooming and decline

**Decline or close: two different answers.** A decline (`hb task ready <id> --decline --channel "<words>" --as <po>`) refuses this version of the task's text: the task stays open and is drafted again, and the next groom's drafter is given the text of the decline as binding and its reviewers check the new draft against it. A close (`hb task close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" [--of <id>] --as <po>`) says the project will not do the task: its status becomes `CLOSED` with that kind, it leaves `list`, `next` and the brief's counts, and `hb task reopen <id>... --channel "<words>" --as <po>` brings it back at the stage it had. A task with no claim is closed at any stage before ACCEPTANCE, paused or not; a claimed task is released first, and a task at ACCEPTANCE is left to its owner (`hb task accept` or `hb task reject`).

`hb run hornbook-groom --task <id>` drafts the task, has two reviewers grill it in parallel (one combined grill for a small task) for bounded rounds, and settles when nothing material remains. Round 1 of the drafter, both reviewers and the synthesis starts fresh, and later rounds continue their own previous sessions except that a round after a refused draft, and every round after a fresh round, starts its reviewers and synthesis fresh (the drafter still reads the refusal reason), so a refused draft is repaired inside the same run; a reviewer or synthesis step that fails for another reason still ends the run at the next round's continuation, so recovery is a fresh groom run. A finding marked `kind: question` (a decision only the owner, PO or coordinator can make) is saved as a should finding and does not keep a round open; when the run settles, `hb run --check` adds it to the task's Open Questions as a `material:` line, which blocks READY until answered. The coordinator adjudicates the findings and the PO or recorded PO delegate records the READY decision. `hb task groom` is the read-only health pass you can run any time.

A PO or recorded PO delegate records a decline with `hb task ready <id> --decline --channel "<words and where>" --as <actor>`. The decline is recorded even when the task would not otherwise qualify, except on a paused or parent task. It is a decision, not a deletion: keep the task, its decision and its labels so the evidence stays, unless the owner archives it. A declined task is reopened through the supported route, not by editing its status.

An idea nobody will build, or built work that other work has overtaken, leaves the list when its PO or a recorded PO delegate closes it (a task with no claim, at any stage before ACCEPTANCE, paused or not): `hb task close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" --as <po>` (`--of <id>` names the task a duplicate repeats; several ids are one ledger write). The task is then at the stage `CLOSED`: `hb task list`, `hb task next` and the brief's open counts leave it out, `hb task list --closed` shows it, and it takes no claim, approval, groom or run until `hb task reopen <id> --channel "<words>" --as <po>` returns it to the stage it had. Do not recreate a closed task, and never close one by editing its status.

**Ledger compatibility.** For a task that adds or changes a ledger receipt, a field or a record shape, the proposal must state how the previous release, the release in force at the claim baseline, whose task script the project has installed, reads a ledger that holds the new record, and must name an acceptance check in which the claim-baseline task script reads such a ledger without a ledger error. The reviewer checks the statement against that release's reader: the receipt types it knows, the rules it applies to their fields and what it does with a receipt it does not know. A statement the reader contradicts is a blocker; a missing statement or check is a should finding. When the task branch was updated after a newer release landed, check against the release a rollback would restore, or record why the claim-baseline release is the rollback target.

## Backlog health

Keep one authoritative backlog and leave it readable. `hb brief` is the first read of a session; `hb task groom` lists every rule violation with its task, and `hb task list` shows the stages. Repair what groom reports: a missing priority, empty READY sections, a Description opening that is not plain prose for a person with no context, material open questions, no activity for `staleDays`, a BLOCKED task without a next action, a missing dependency or a dependency cycle, a duplicate or missing ordinal, an oversized or over-budget task, overlapping claimed paths, whole-folder paths on an unclaimed task, an approved task whose READY evidence no longer holds, a broken parent link and an acceptance criterion of a parent that names none of its children. Record friction with `hb task lesson "<text>" --task <id> --as <you>` instead of working around it. Pause a task with `hb task pause <id> --reason` rather than leaving it silently stuck, and release a claim you cannot finish with the supported `release`.
