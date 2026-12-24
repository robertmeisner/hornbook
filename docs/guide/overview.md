# Hornbook guide: overview

This page says what Hornbook is, why it is worth having and how it works.

## User store

The user store holds shared tools, caches and records, separate from a project’s `.hornbook/` (or legacy `.harness/`) state. Its parent is `HB_HOME` when set, otherwise the OS home. If `.hornbook` exists it is selected, including when both names exist; if only `.dev-harness` exists it is reused, and if neither exists `.hornbook` is selected. Selection never copies, moves or deletes either store; an unusable selected path is not replaced by the other store. Writes and record deletion refuse when the selected or prospectively selected store overlaps project state, including through links. Read-only global commands (`hb version`, `hb projects`, `hb suggestions`, plain help) do not refuse in a home folder that holds no hb project (a settings file or state contents), even when that folder is a Git repository; the session hook's removal of its own orientation mark refuses there only when the folder holds project state. Record deletion checks the store's links by their targets, without following them, and refuses when it cannot read a store folder or resolve a link. Do not create `.hornbook` beside an old store while older-release runs are in flight: older releases use the old store, so locks in different stores are not shared and hosts in the unselected store are not found.

Test scratch does not follow the user store: on Linux it lives in memory at `/dev/shm/hb-test-tmp-<uid>` where that is safe, and otherwise on disk at `~/.dev-harness/test-tmp`, even when the user store is `.hornbook`. `HB_TEST_TMP` chooses another folder, and the backlog fixture cache stays on disk (docs/testing.md, Helpers).

## Fast lane for small changes

A project may enable the optional fast lane with `hb task set fastLane '{"enabled":true}' --as human:<name>`. A person sets it, the owner when it is an agent, or an agent to whom a person has delegated a role (`po`, `owner` or `coordinator`) for the whole ledger with `hb task delegate '*' --role <role> --delegate <actor> --channel "<the person's words>" --as human:<name>`; an agent adds `--channel "<why>"`. No other agent can. It has two caps: one on changed source files and their added plus deleted lines, and one on support files (tests and documentation) and their lines. How high they are depends on the [task size](task-size.md): 3 files and 300 lines of source and 6 files and 600 lines of support for `small`, 20 and 900 and 40 and 1800 for `large`, or the project's own numbers in the setting `taskLimits`. The numbers `maxFiles`, `maxLines`, `maxSupportFiles` and `maxSupportLines` of `fastLane` can only make them stricter; each is a positive integer, never above the number for small tasks, and one left out changes nothing. A changed path is support when it has a folder named `test`, `tests` or `docs` at any depth, a file name containing `.test.`, the file name `README.md`, a file name starting with `CHANGELOG`, or a folder named `changelog.d` or `.changeset`; every other path is source. A diff that changes a harness-managed path (under the root folders `.hornbook/`, `.agents/`, `.claude/` or `.archon/` or the legacy state folder, or the root lock file `hornbook.lock.json` or its legacy name) is refused. A task whose planned paths name such a path is refused the lane at once, with `planned path is harness-managed: <file>`, even when the coordinator or PO chooses it with `--attest observable`; the caps and sensitive names stay for them to judge. A `hornbook-task` build of a task on the lane names these limits to its builder before it starts, in one run-input note (the task's derived `fastLane` holds them as `limits`), with the support classes and what to do when the outcome cannot fit. More test or guide files or lines than the limit are no reason to stop: the builder goes on and names them and the reason in its report, and the coordinator can allow them with a reason. Only when the outcome needs more source files or lines does it stop before the checks, with a `coordinator:` item that names the files it needs. An absent or invalid setting disables the lane. The same authorized setters can add the optional boolean `"auto":true` to `fastLane` to enable selection from the proposal signs. Auto selection defaults to off.

With the lane enabled, `hb task status <id> --json` evaluates an unclaimed, unpaused IDEA or REFINING task with no children linked or expected, no PO-requested regrill, no prior workflow draft or grill receipt, and no route selection that counts for the current version. A card filled in with `hb task new` and `hb task save` can qualify. For tasks evaluated, `fastLaneProposal` gives eligibility, the reasons any signs failed, and whether auto selection is on.

The proposal requires all of these signs.

- The active release has no `"checks": "none"` declaration.
- Description and Scope are filled in, with at least one nonempty acceptance criterion and no more than the [task size](task-size.md) allows (three for `small`, eight for `large`, or the project's own number), numbered from `#1` in order.
- No material question is open. The `po`, `coordinator`, `implementer`, `baseline`, `integration`, `environment` and `permissions` fields are filled in.
- At least one path is listed, and all are outside harness-managed paths. The source and support entries fit their respective file caps. Each folder entry counts once.
- No path segment contains `schema`, `migration`, `auth`, `contract`, `security`, `safety`, `secret`, `credential` or `permission`, ignoring case.

When delivery would otherwise launch a groom for an eligible task and auto selection is on, `hb deliver` records `hb task fast-lane <id> --attest signs --as <coordinator-or-po>` as the caller. Delivery then reads the READY gate again and returns `approval-required` when only PO approval is missing. A refusal stops delivery before any groom launch. The coordinator or PO can also run the signs command directly while auto selection is on and the proposal is eligible. With auto selection off, delivery returns `fast-lane-proposed` with no launch. The pump skips the proposed task and prints the confirmation command once in either mode. The coordinator or PO inspects each criterion for an observable result and a way to check it, then confirms with `hb task fast-lane <id> --attest observable --as <coordinator-or-po>`. Choose the full route with `hb task fast-lane <id> --full --as <coordinator-or-po>` and call `hb deliver` again to groom. After confirmation, `hb deliver` returns `approval-required` without a groom when only PO approval is missing. A PO decline of that version still blocks READY and allows grooming to resume. The pump skips the groom while its fresh status read shows the fast lane selected and only PO approval missing. Returning to the full route makes the task eligible for the pump again.

Earlier task scripts can read selections based on signs as observable receipts. They disable the lane while the setting contains the `auto` key, so omit that key from the setting when using the lane on an earlier release.

The coordinator or PO may also select the lane manually before claim, or return a task to the full route even while holding its claim. A manual choice is refused, and nothing is recorded, while a field the task needs before READY approval is empty (description, scope, acceptance criteria, po, coordinator, implementer, baseline, integration, environment, permissions or paths): the refusal names every empty field, with any other problem, in one line. Fill them all, save the task with `hb task save <id>`, then choose once, since filling a field after the choice makes a new task version and drops it. The PO retains READY approval. Use `hb deliver <id> --as <coordinator> --admission "<instruction and capacity decision>"` (or without `--admission` under the ledger setting `admission auto`, see [the trial driver](maintainers.md#trial-driver)) and follow its next command through implementation, independent review and checks. Before integration, `hb task fast-lane-diff <id>` prints the task's own diff, from the merge base of its reviewed head with its integration branch to that head, so files a refresh merged from main are not counted, and the attestation command: inspect its contents and attest only if no change affects schema, authentication, contracts or safety. The attestation is bound to that diff. The `--digest` value is the 64-character value printed after `digest`, not one of the two 40-character commits that open the line; a wrong value is refused and the refusal says whether it was the diff's base or head commit, a value of the wrong length or the digest of another diff. A diff within the source cap but over the support cap is shown with its counts and the overage, and `hb deliver` names the attestation step for it: a support-cap overage can be attested only with a reason, `--reason "<why>"`, which the receipt records, since those files are tests and documentation the independent review already passed; the source cap cannot be passed by an attestation. Until the attestation is recorded, `hb brief`, `hb task next` and the pump's NEEDS COORDINATOR line give the reviewed task the action `attest: inspect the diff and attest it with hb task fast-lane-diff <id>`, and the usual verify line once it is. The attestation's closing line names the step that comes next: while a landing pump (`hb pump --land`) runs for the project, the pump lands the task in its next lane, `hb deliver <id>` is not needed and would hold that lane up, and `hb brief` shows the landing; with no landing pump it says to continue with `hb deliver <id> --as <coordinator>`; when the pump's status file cannot be read it names both steps, each with its condition. Its `--json` output gives the same answer as `next`: `pump`, `deliver` or `unknown`. Integration verifies the candidate and owner acceptance remains explicit.

A failed quick check, and a failed after-fix check that its own change caused (each failing test labelled `regression`, `suite-only` or `known`, at least one `regression`), go to the next implement try in the same build, as on the full route. A blocker on the current commit in the first review gives the builder one repair in the same build. An independent reviewer must approve the repair before deferred checks run. A second blocking review, a failed deferred check, a failed after-fix check that the change did not cause, a check still failing when the tries run out, a changed revision, diff over the source cap, unreadable diff, support-cap overage left unattested, or uncertain eligibility requires the full route: `hb task fast-lane <id> --full --as <coordinator-or-po>` returns the task to REFINING without its claim and READY approval; when it names a paused run of the task, cancel that run first with `hb run --cancel <run-id> --as <coordinator>`, since a paused run puts off every new start of its task and the cancel keeps the run's commits on the task branch; groom it with `hb run hornbook-groom --task <id>`, have the PO approve READY again, then run `hb deliver <id> --as <coordinator>` for repair, independent re-review and fresh checks. When the change did not cause a failed after-fix check, the way on depends on the fault. The stopped build names both ways, and the claimant may run each command; for a claimant who is also the coordinator or PO, `hb deliver <id> --as <claimant>` prints them too, with the line the check complained about. A fault of the computer, such as an outage: fix it and run `hb run --resume <run-id> --as <claimant>`; the same run repeats its checks on the unchanged commit and goes on to the review when they pass. A fault the project had before: repair it on the main branch in a task of its own, then run `hb task refresh <id> --drift --as <claimant>` and `hb run hornbook-task --task <id> --as <claimant>`; that new build starts from the repaired branch, while a resume would check the old commit again. The full route stays the way on for every other end. Should, nit and advice findings need no adjudication: they stay on their receipt and `hb task findings <id> --subject code` lists them. Tasks without a valid selection use the full route.

## In one paragraph

Hornbook gives every project the same well-tested setup for AI coding agents, such as Claude Code and Codex. It installs agreed skills, rules and review workflows next to your own files without overwriting them. It keeps one shared task list that many agents can work on at once. Every change to the setup is a numbered release you can inspect, switch to, and undo.

The default harness includes Hornbook's compact engineering guidance alongside hb-testing and hb-review; it no longer bundles DS skills. On upgrade, obsolete skill files owned by the harness are removed while user-owned and external copies remain.

The repository test runner also fails on detected leaked test processes and names the responsible test file; see [test process cleanup](../testing.md#leaked-test-processes). A timed-out Linux check ends its shell process group before another check starts.

## Why it is worth having

- **The same good setup everywhere.** Without it, each project and each person configures their agents differently, and quality depends on who set things up. With it, one definition is built once and installed everywhere, and an improvement reaches every project with one command.
- **Your files stay yours.** It never overwrites `AGENTS.md`, `CLAUDE.md`, your settings or your own skills. It records exactly which files it added, and removing it deletes only those.
- **Safe to change, easy to undo.** Every setup is a numbered release with pinned versions and checksums. You switch to a new release on purpose and can go back with `hb rollback`.
- **Work that is reviewed before it counts.** Tasks move through clear stages: refined, approved, built, independently reviewed, verified, accepted. The harness checks each stage, so a step cannot be skipped by accident and no agent reviews its own work.
- **Many agents without chaos.** Agents take tasks from one shared task list. Two agents can never take the same task, and you can always see who is doing what.
- **Repeatable workflows you can watch.** Planning, refining and reviewing run as fixed workflows in Archon, an open-source workflow runner that the harness downloads for you. Each step, and each round of a retry loop, is visible in a web page.
- **You stay in charge.** Only the people you name approve tasks and accept results. Agents ask you questions with enough context to answer them without digging.

## How it works

The diagram shows what each part is and what calls, reads or writes what. Boxes are parts; each arrow is labelled with what the part does to the one it points at.

```mermaid
flowchart TD
  builder["hb builder<br/>hornbook.json, release lifecycle"]
  release["release<br/>numbered, never changes"]
  project["your project<br/>the active release, beside your files"]
  subgraph comps ["components/"]
    core["core<br/>session-start hook"]
    readguard["hb-read-guard<br/>hooks and reading agent"]
    shellguard["hb-shell-guard<br/>hook"]
    policy["policy<br/>policy.md"]
    backlog["backlog<br/>task.mjs"]
    delivery["delivery<br/>skills"]
    authoring["authoring<br/>optional skills"]
    funworlds["fun-worlds<br/>3D stage, closed frame,<br/>check, library, handbook"]
    subgraph wf ["workflows"]
      groom["hornbook-groom"]
      adjudicate["hornbook-adjudicate"]
      recheck["hornbook-recheck"]
      task["hornbook-task"]
      conflict["hornbook-conflict"]
      integrate["hornbook-integrate"]
      retro["hornbook-retro"]
      maintain["hornbook-maintain"]
      judge["hornbook-judge"]
      selftest["hornbook-selftest"]
    end
  end
  claude["Claude Code<br/>host"]
  codex["Codex<br/>host"]
  archon["Archon<br/>workflow runner"]
  ledger["hb/backlog<br/>ledger branch"]
  integ["integration branch<br/>landing target"]
  main["main<br/>default branch"]

  builder -->|"reads and builds"| comps
  builder -->|"builds, checks and numbers"| release
  builder -->|"activates or rolls back"| project
  release -->|"is the active harness of"| project
  core -->|"loads the policy into"| claude
  readguard -->|"stops unbounded reads and whole-disk searches in"| claude
  shellguard -->|"stops unsafe commands in"| claude
  policy -->|"is read by"| claude
  policy -->|"is read by"| codex
  delivery -->|"gives skills to"| claude
  delivery -->|"gives skills to"| codex
  authoring -->|"gives hb-archon, when enabled, to"| claude
  authoring -->|"gives hb-archon, when enabled, to"| codex
  claude -->|"calls hb task through"| backlog
  codex -->|"calls hb task through"| backlog
  backlog -->|"reads and writes tasks and receipts on"| ledger
  ledger -->|"holds the work that is to be drawn by"| funworlds
  claude -->|"starts hb run on"| archon
  codex -->|"starts hb run on"| archon
  archon -->|"runs the steps of"| wf
  wf -->|"read tasks and receipts from"| ledger
  integrate -->|"merges checked work into"| integ
  integ -->|"is main unless the task names another"| main
```

- **hb builder:** exists so one tool builds, checks, installs and rolls back a harness from a manifest, `hornbook.json`.
- **release:** exists so a project always runs a numbered build that cannot change under it.
- **your project:** is where the active release sits beside your own files, so the harness never has to be copied by hand.
- **components/:** are the ingredients the builder assembles, kept as plain directories so each can be changed and checked alone.
- **core:** exists so every Claude Code session starts with the harness's policy already loaded. Claude Code passes on at most 10,000 characters of what a session-start hook prints and saves a longer message to a file, showing the session only a 2,000-character preview, so the hook delivers the policy's core: the rules above the policy's `## Further rules` line, your `policy.append` lines and a closing line that names the rest, which stays in `.claude/skills/hb-core/policy.md`. The backlog summary the hook adds is trimmed, whole lines from the end, to what is left of the 10,000; the rules never are. The hook keeps each backlog summary it reads as the saved summary for the project, in the user store (`~/.hornbook/brief/`); when the live read takes longer than its 20 seconds on a busy machine, the hook shows that saved summary with a closing line giving its age in minutes and naming `hb brief`, and starts one background refresh, at most one every 5 minutes, so the next session finds a fresh one. The shipped rules and your `policy.append` lines share 8,500 bytes, and the shipped part grows with releases; `hb build --dry-run`, after `hb update` in a project that builds on another harness, warns before anything is activated when they do not fit. A longer set never stops the build: the hook delivers the rules above the policy's `## Further rules` line and the closing line whole, then as many whole appended lines as fit in policy order, and one line names `.claude/skills/hb-core/policy.md` with the number of appended lines left out, which stay in that file; `hb doctor` warns with the same count and two remedies: shorten `policy.append`, or move rules into the project's `AGENTS.md`, which `CLAUDE.md` loads. A policy without that line only warns, because its whole text is the core; the warning asks for a base pin whose policy has the line.
- **hb-read-guard:** The `read-guard` component installs this Claude plugin to stop unbounded reads of large files and to refuse a `find` of the whole disk, which can hold a step open long after its answer (see [Guards in workflow steps](customising.md#guards-in-workflow-steps)). It judges images by size, not lines: an image over 3.5 MB or 2000 px is shown as a smaller JPEG copy made with ffmpeg, and a video is answered with [hb-frames](customising.md#guards-in-workflow-steps), a command that turns it into a few still frames. The plugin offers a lower-cost reading subagent and ships [hb-delegate](customising.md#delegating-named-files) for interactive Claude Code on Linux and macOS. Delegation requires explicit DeepSeek configuration and a person-recorded allowance. Where the hook runs in a workflow, it offers bounded reads and search.
- **hb-shell-guard:** the optional `shell-guard` component installs this Claude plugin to stop the clearest unsafe shell commands and name the safer call.
- **policy:** exists so every agent works under the same written rules.
- **backlog:** exists so tasks and their receipts are read and written by one script, `hb task`, that enforces the gates.
- **delivery:** exists so agents have the skills that say how to take, build, review and accept a task.
- **authoring:** exists so the `hb-archon` skill reaches only people who create or change harness workflows; it is off by default, and `hb component enable authoring` followed by `hb upgrade` adds it.
- **fun-worlds:** exists so the work of a project can be drawn as a small 3D world: one stage draws every world, and [its handbook](../../components/fun-worlds/WORLD.md) lets anybody write one. A world runs in a closed frame in which it can draw and do nothing else, and a check tells its author in plain words what to change. Nothing shows the worlds yet: no page opens them, and no project gets them.
- **workflows:** exist so the repeatable stages of a task are fixed sequences that cannot skip a step.
- **hornbook-groom:** exists to refine a task until its criteria can be built and checked.
- **hornbook-adjudicate:** exists to weigh review findings so only real defects stop a task.
- **hornbook-recheck:** exists to confirm that a repaired task or code head fixes what was found.
- **hornbook-task:** exists to build a claimed task and review it in a loop on its own branch.
- **hornbook-conflict:** exists to merge the integration branch into a task branch that conflicts with it, with an agent resolving the conflicted files and the `carried` files the other side moved their code into.
- **hornbook-integrate:** exists to merge checked work into the integration branch and record that it was verified.
- **hornbook-retro:** exists to write a read-only delivery retrospective of the last seven days against the seven before, with proposals the coordinator decides on; see [delivery retrospective](retro.md).
- **hornbook-maintain:** exists to find what fills the disk and which upkeep is overdue, and to propose fixes that pass their proofs, which the coordinator applies; see [maintenance](maintain.md).
- **hornbook-judge:** exists to have a fresh AI judge say, for each acceptance criterion of an accepted task that no test checks, whether it was met, partly met or not met, with the evidence it saw; see [workflows explained](../workflows.md#hornbook-judge-judge-the-criteria-no-test-checks).
- **hornbook-selftest:** exists to check that the installed release and its workflows still run.
- **Claude Code** and **Codex:** are the hosts where people and agents work. Both get the same skills; every Claude Code chat and Codex in the terminal get the policy, and a chat in the Codex app gets one sentence of it.
- **Archon:** exists to run each workflow in its own git worktree and keep the run state and limits.
- **hb/backlog:** exists to hold every task and receipt in git, shared with the remote, apart from your code.
- **integration branch:** exists to collect checked work before it reaches main; it is `main` unless the task names another.
- **main:** is the project's default branch, where accepted work ends up.

Mechanism detail for each workflow is in [Workflows explained](../workflows.md).

### The pieces

| Piece | What it is |
|---|---|
| **Builder** (`hb`) | The command-line tool that builds, installs and checks harnesses. |
| **Component** | One ingredient: a skill pack, a plugin, the policy, the workflows, the backlog script, or a tool such as Archon. It is either kept locally or fetched from GitHub at a pinned version. |
| **Manifest** (`hornbook.json`) | Your project's list of components and settings. It builds on a shared default profile. |
| **Release** | A built, numbered harness that never changes once built. It is named after your project and the version in `hornbook.json`, for example `my-project-0.1.0`. |
| **Active harness** | The release your project currently uses. Only commands that activate a release change it: `hb apply`, `hb install`, `hb activate`, `hb upgrade` and `hb rollback`. |
| **Policy** | The one set of working rules every agent receives, for example "questions to people carry context", "evidence names the command that was run" and "write in the task's language". |
| **Workflow** | A fixed sequence of steps that Archon runs, for example `hornbook-task`: implement, review, fix, re-review. |
| **Gate** | A check a workflow or task must pass before it moves on. A failing gate blocks; it is never skipped. |
| **Backlog** | The shared task list. It lives on its own git branch, `hb/backlog`, and appears as the `backlog/` folder in your project. |
| **Receipt** | A small record of one step in a task's life: a review, a decision, a claim, a run. A task's stage is worked out from its receipts. |

### The people on a task

Every task names who does what. These are fields in the task file, filled in with a name such as `human:pat` or `claude:coordinator`.

- **PO (product owner):** the person who decides what the task is and approves it as ready to build.
- **Owner:** the person who accepts or rejects the finished result. Often the same person as the PO.
- **Coordinator:** the person or agent who moves the task along. They record how review findings were handled, merge the work and check it.
- **Implementer:** who may build it. This is a name, or `pool:agents` for any agent.

### Where things run

- **Claude Code and Codex:** the harness installs the same skills into both. Every Claude Code chat gets the policy, and so does Codex in the terminal, when the project is trusted in Codex and hb's lines are in `.codex/config.toml`. A chat in the Codex app starts with instructions of its own, which take the place of the policy: it gets one sentence in its list of skills, that work goes through hb and the installed workflows, and that sentence sends its agent to the `hb-guide` skill. If your project wants to say more there, add lines to its own `AGENTS.md`; [Projects with files of their own](getting-started.md#projects-with-files-of-their-own) explains `hb doctor --pointer`, which prints them. You use both hosts as usual. Agents follow the hb-delivery skill for delivery and backlog work — finding, creating, editing and splitting tasks, grooming and keeping the backlog healthy, implementing, reviewing and accepting, and showing the backlog on a scratch board, and the hb-testing skill when they write or review tests. The hb-archon skill is for people who create or change harness workflows, so a default release leaves it out: it comes from the optional `authoring` component, which `hb component enable authoring` turns on in `hornbook.json` and `hb upgrade` then builds and installs. Every build also generates the `hb-guide` skill from the builder's guide, with a map of the installed release and the recovery steps. Interactive sessions load it before they work, and `hb guide` prints the same text for people. This user guide is installed with it: `hb guide <page>` prints one page, for example `hb guide models`, and `hb guide <page>#<section>` one section of it, for example `hb guide models#spend-limits`. `hb guide guide` prints the index. hb's own messages name the page to read in this form.

  If skill discovery omits `hb-guide`, read the installed `SKILL.md` for the surface you run on: Claude Code uses `.claude/skills/hb-guide/SKILL.md` and Codex uses `.agents/skills/hb-guide/SKILL.md`, which is also where a Pi step finds it. Only your own surface's path applies, and a project that does not configure that surface need not have it. A workflow step does not read the guide first: its prompt holds the rules that bind it, and it opens the guide only when a command refuses or the prompt does not name a command it needs.
- **Archon:** runs each workflow in its own git worktree, a separate checkout on its own branch, so a run never disturbs your working copy. Its console shows every run in depth: run `hb ui`, open the page's Workflows view for the project's active and recent runs and each run's step graph (see [The Workflows view in hb ui](ui-workflows.md#the-workflows-view-in-hb-ui)), and follow the Archon console link for logs, tools and controls, or open <http://127.0.0.1:3090> for the page itself. With `--project <dir>` repeated, the same page serves the native Backlog of each named project behind one switcher, opening on the selected project's backlog and its Needs you section, with each task at a stable address `/p/<project>/task/<id>`; Archon's console stays one link away and is never embedded. The page's tabs are Overview, Board, Backlog, Tasks, Documents, Decisions, Workflows, Metrics, Setup and Improvements; Setup shows, read-only, how the harness is set up for the project (release, components, accounts, models, settings and roles). Each pinned Archon engine has its own home, so an upgrade leaves existing runs and other projects working: the baseline `0.14.0` keeps the effective `ARCHON_HOME`, and the pinned `0.19.0` lives in `<base>/hornbook-engines/0.19.0`. `hb ui` opens the console for the selected engine and `hb ui --legacy-console` opens the old one explicitly. See [Archon engines and their homes](models.md#engines-and-their-homes).
- **Your git remote:** shares the backlog and the task branches between people, machines and agents.

### Where work goes: branches and releases

- **`hb/backlog`** holds task definitions, claims, reviews and decisions separately from code. It is never the code's landing branch. By default it and the task branches are on `origin`; with [a private workflow remote](getting-started.md#a-private-workflow-remote) they, and the integration branch, are on a private remote, and only the owner publishes to the public `origin`, by hand, as [What may reach origin](getting-started.md#a-private-workflow-remote) says.
- **A task's baseline** is the branch from which its own `hb/task/<id>` branch starts. The implementer commits there; independent reviewers check the complete change.
- **The task's integration target** is where the coordinator lands the reviewed work, advances the branch by fast-forward and verifies the exact result. It may be `main` itself; a separate integration branch is optional. The authorized owner accepts that verified result.
- **`main`** is the usual default branch. A **release** is a numbered build activated for a project; merging code does not activate it. After activation, new runs use that release, while existing runs keep the one they started with.

After a release, a task branch may still contain the older harness. A damaged journal or an unnamed task launch [blocks refresh](run-records.md#when-the-journal-blocks-work). At IMPLEMENTING or REVIEW, `hb run` and `hb deliver` bring it to the active release themselves when the merge is clean: before a build, if no run of the task is live and hb's own run records can be read, they run `hb task refresh <id> --as <claimant-or-authorized-coordinator>` once, which merges the task's integration target without replacing its work, and start the run. A conflict stops the run before any Archon process starts and names the conflicting files and the `hb run hornbook-conflict` command that resolves them, leaving the branch where it was; `hb pump` keeps its refresh after a failed start as the fallback. A claimant may still run `hb task refresh` by hand. If the branch has no commits of its own, release and reapprove/reclaim it to start from the current baseline. A claimant may instead merge the updated target into their branch, preserve all commits and rerun the checks. A merge of the integration branch that resolved no conflict and leaves the task's patch as reviewed keeps the review, and a fast-lane task keeps its lane; a merge that resolved a conflict is rechecked and then lands as the reviewed head, and a merge that changes the patch, or any other new commit, needs a new review or recheck ([Updating](updating.md) has the rule). At VERIFY or later, the work integrates as it is. A branch that holds only the integration branch's commits, and so no work of its own, does not reach REVIEW.

The optional ledger setting `legacyIntegration` retires only that branch's own task from new claims. Other tasks may still have it as their approved baseline or integration target. A person, the agent owner default or a ledger-wide owner delegate sets it with `hb task set legacyIntegration <branch> --channel "<why>" --as <owner>`; agents must supply the channel. There must be no unreleased claim on its own task branch. The setting cannot be cleared or changed to restore that task's claim route.

After the drain, the same authority records the branch's frozen final commit once with `hb task set legacyRetiredHead <head> --min-release <release> --channel "<why>" --as <actor>`, using a full lowercase 40- or 64-digit hex head. The setting is write-once: an authorized same-head repeat is a no-op, but a different head is refused. It changes only `hb.json`: it moves no branch ref, claim or receipt, and the legacy branch stays on origin as retained history. `legacyIntegration` marks a drain in progress; `legacyRetiredHead` records that the drain is finished.

Finished work that names the legacy branch keeps its stage and its recorded branch name: the name reads as the `integration` branch's origin-tracking tip while the frozen head is an ancestor of it, and as nothing otherwise, so the existing reachability refusal stands even if the legacy ref still exists. Ledger reads do not refresh `origin/main`, so a clone whose tracking ref is older than the frozen head shows such a task below DONE until `git fetch origin main`.

Recording the frozen head requires distinct, nonempty `integration` and `legacyIntegration` branches and, on every ledger-write attempt, a fresh `git ls-remote --heads origin` that finds both at the supplied head; unreadable or missing origin evidence refuses without a write. A branch setting stored as a hand-written one-entry list is read as the branch it names, so `main` and `["main"]` are one branch; a setting that names no branch or several is refused, and the malformed-setting cure is to make the ledger setting name one branch, then retry. A recorded `legacyIntegration` cannot be changed through `hb task set`, so that write-once refusal is the boundary of a repair, not a route around it.

Every task not at DONE or CLOSED must use neither branch as baseline or integration, and the refusal names every task that does; a task's empty integration resolves to `main` and an empty baseline to the resolved integration, as claim does. Duplicate ids, unreadable task entries and a present non-string `baseline` or `integration` field refuse before any write, and the coordinator resolves the ledger diagnostics first. A shallow ledger history can hide an older incompatible writer, so retirement refuses it; deepen the ledger history with `git fetch --unshallow origin` and retry.

Writer compatibility needs `--min-release` with an `x.y.z` tail at or above the first release carrying the retirement reads, a readable active release at least that high, and a ledger commit at that release or higher. After the oldest such commit, every commit carrying an `Hb-Release` trailer must carry a readable release at least that high; commits without the trailer are not writers, and the refusal names each later incompatible actor and release. To cure it, stop old writers and choose a compatible new minimum whose first qualifying ledger commit comes after the last incompatible write; activate a release at least that high, make a ledger write on it and pass that minimum. Retrying the same minimum cannot remove history.

For the live cutover, under existing authority finish in-flight mirror and landing work, confirm every remaining ledger writer is compatible with the chosen minimum or has finished, and stop if any writer's status is unknown. Keep retirement in the same single project lane as landings, activations and mirroring through the ledger write. In that lane refresh the canonical integration origin-tracking ref and confirm the proposed frozen head is its ancestor; stop if either step fails. The ledger history check cannot prove a silent writer compatible, and the fresh origin-head read is not a branch lock. If a finished legacy task falls below DONE or fails reachability in another clone, refresh that ref there first and investigate if ancestry still fails.

The existing integration-setting guard is unchanged. With retirement configured, `hb task set integration <branch>` requires a different branch and equal, present heads on origin for both branches; each ledger write attempt reads origin afresh, including retries and same-value requests, and never relies on local tracking refs. After `main` advances, repeating `hb task set integration main` is refused when its head differs from the legacy head. Another requested branch is not refused merely because retirement is recorded, but it must differ from the legacy name and have a present origin head equal to the legacy head. `hb doctor` also reads origin afresh and warns about an unfinished transition, missing branches or an unavailable comparison; once the frozen head is recorded, it warns if origin is unreadable or the integration branch is missing, and if the retained legacy branch exists at a different head, but not merely because the integration and legacy heads differ or the legacy branch is absent. With no retirement setting, it makes no such remote read and its warnings are unchanged.

**This repository's temporary drain:** new work uses baseline and integration `main`. Already approved, claimed or run tasks keep `hb/task/DH-2` as their target and finish there; mismatch warnings do not authorize rewriting them. The coordinator temporarily keeps the two remote heads equal by bounded fast-forward mirroring under existing authority. This is not a permanent branch pair: the checked frozen head records the end of the drain, and the legacy branch remains as history rather than being deleted. The drain, the helper and the mirror rule end only when `legacyRetiredHead` is recorded, which the setting allows only after its checks pass; from then on the helper refuses before any comparison or push. The routine has a repository-local helper, `node scripts/sync-legacy-integration.mjs [--apply --as <actor>]`, run from the project checkout; it is not part of the shipped package, writes no ledger state and grants no permission. Without `--apply` it reads the ledger settings once, makes one fresh comparison of the `integration` and `legacyIntegration` heads on origin and prints both heads and the plan: equal (exit 0), or which branch would be fast-forwarded to which head, or divergent (exit 1). Plan mode takes no lock and makes no push or ledger write; it may refresh local tracking refs under `refs/remotes/origin/hb/*`, `FETCH_HEAD` and fetched objects. With `--apply --as <actor>` it holds the target lock of both branches and, after the actor's `integration.allow` permission for the lagging branch is confirmed, moves only that branch by an ordinary fast-forward push of the leading head. It makes at most three fresh comparisons, each starting with a fresh read of the two settings, and at most two pushes. It exits 0 only when the two heads are equal at the end. It stops, exits 1 and pushes nothing further on divergent heads, a missing branch, an unreadable origin or ledger, an unset or changed `integration` or `legacyIntegration`, a recorded `legacyRetiredHead` (a settings read without that key, from an older release, stops it as unreadable too), a held lock, a refused or failed push, or heads still unequal after the third comparison. Before a push it also stops for an unauthorized actor, an unfinished integration run or an open lane for either branch; equal heads succeed without those push checks.
