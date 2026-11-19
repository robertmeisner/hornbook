# Hornbook guide: overview

## User store

The user store holds shared tools, caches and records, separate from a project’s `.hornbook/` (or legacy `.harness/`) state. Its parent is `HB_HOME` when set, otherwise the OS home. If `.hornbook` exists it is selected, including when both names exist; if only `.dev-harness` exists it is reused, and if neither exists `.hornbook` is selected. Selection never copies, moves or deletes either store; an unusable selected path is not replaced by the other store. Writes and record deletion refuse when the selected or prospectively selected store overlaps project state, including through links. Read-only global commands (`hb version`, `hb projects`, `hb suggestions`, plain help) do not refuse in a home folder that holds no hb project (a settings file or state contents), even when that folder is a Git repository; the session hook's removal of its own orientation mark refuses there only when the folder holds project state. Record deletion checks the store's links by their targets, without following them, and refuses when it cannot read a store folder or resolve a link. Do not create `.hornbook` beside an old store while older-release runs are in flight: older releases use the old store, so locks in different stores are not shared and hosts in the unselected store are not found.

The independent test scratch default remains `~/.dev-harness/test-tmp`, even when the user store is `.hornbook`.

## Fast lane for small changes

A project may enable the optional fast lane with `hb task set fastLane '{"enabled":true}' --as human:<name>`. A person sets it, the owner when it is an agent, or an agent to whom a person has delegated a role (`po`, `owner` or `coordinator`) for the whole ledger with `hb task delegate '*' --role <role> --delegate <actor> --channel "<the person's words>" --as human:<name>`; an agent adds `--channel "<why>"`. No other agent can. It defaults to at most two changed files and 200 added plus deleted lines; `maxFiles` and `maxLines` can set stricter positive limits. An absent or invalid setting disables the lane.

Before the first `hb deliver` (which claims a READY task), the coordinator or PO inspects a task with a description, scope and one to three numbered acceptance criteria, each stating an observable result and how to check it, then records `hb task fast-lane <id> --attest observable --as <coordinator-or-po>`. The implementer cannot select or change the lane. The PO retains READY approval. Use `hb deliver <id> --as <coordinator> --admission "<instruction and capacity decision>"` (or without `--admission` under the ledger setting `admission auto`, see [the trial driver](maintainers.md#trial-driver)) and follow its next command through implementation, independent review and checks. Before integration, `hb task fast-lane-diff <id>` prints the exact diff and attestation command: inspect its contents and attest only if every change is UI, documentation or tests and none affects schema, authentication, contracts or safety. The attestation is bound to that diff. Integration verifies the candidate and owner acceptance remains explicit.

A blocker, failed check, changed revision, excessive or unreadable diff, or uncertain eligibility requires the full route: `hb task fast-lane <id> --full --as <coordinator-or-po>`, then `hb deliver <id> --as <coordinator>` for repair, independent re-review and fresh checks. Should and nit findings go to adjudication. Tasks without a valid selection use the full route.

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
  builder["hb builder<br/>harness.json, release lifecycle"]
  release["release<br/>numbered, never changes"]
  project["your project<br/>the active release, beside your files"]
  subgraph comps ["components/"]
    core["core<br/>session-start hook"]
    readguard["read-guard<br/>hook and reading agent"]
    shellguard["shell-guard<br/>hook"]
    policy["policy<br/>policy.md"]
    backlog["backlog<br/>task.mjs"]
    delivery["delivery<br/>skills"]
    authoring["authoring<br/>optional skills"]
    subgraph wf ["workflows"]
      groom["harness-groom"]
      adjudicate["harness-adjudicate"]
      recheck["harness-recheck"]
      task["harness-task"]
      integrate["harness-integrate"]
      selftest["harness-selftest"]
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
  readguard -->|"stops unbounded reads in"| claude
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
  claude -->|"starts hb run on"| archon
  codex -->|"starts hb run on"| archon
  archon -->|"runs the steps of"| wf
  wf -->|"read tasks and receipts from"| ledger
  integrate -->|"merges checked work into"| integ
  integ -->|"is main unless the task names another"| main
```

- **hb builder:** exists so one tool builds, checks, installs and rolls back a harness from a manifest, `harness.json`.
- **release:** exists so a project always runs a numbered build that cannot change under it.
- **your project:** is where the active release sits beside your own files, so the harness never has to be copied by hand.
- **components/:** are the ingredients the builder assembles, kept as plain directories so each can be changed and checked alone.
- **core:** exists so every Claude Code session starts with the harness's policy already loaded. Claude Code passes on at most 10,000 characters of what a session-start hook prints and saves a longer message to a file, showing the session only a 2,000-character preview, so the hook delivers the policy's core: the rules above the policy's `## Further rules` line (about 4,000 characters), your `policy.append` lines and a closing line that names the rest, which stays in `.claude/skills/hb-core/policy.md`. The backlog summary the hook adds is trimmed, whole lines from the end, to what is left of the 10,000; the rules never are. A core and set of `policy.append` lines over 8,500 bytes never stop the build: the hook delivers the rules above the policy's `## Further rules` line and the closing line whole, then as many whole appended lines as fit in policy order, and one line names `.claude/skills/hb-core/policy.md` with the number of appended lines left out, which stay in that file; `hb doctor` warns with the same count and two remedies: shorten `policy.append`, or move rules into the project's `AGENTS.md`, which `CLAUDE.md` loads. A policy without that line only warns, because its whole text is the core; the warning asks for a base pin whose policy has the line.
- **read-guard:** exists so an agent does not pull a huge file into its context, and can hand the reading to a cheap subagent.
- **shell-guard:** exists so the clearest unsafe shell commands stop before they run and the agent is told the safer call.
- **policy:** exists so every agent works under the same written rules.
- **backlog:** exists so tasks and their receipts are read and written by one script, `hb task`, that enforces the gates.
- **delivery:** exists so agents have the skills that say how to take, build, review and accept a task.
- **authoring:** exists so the `hb-archon` skill reaches only people who create or change harness workflows; it is off by default, and `hb component enable authoring` followed by `hb upgrade` adds it.
- **workflows:** exist so the repeatable stages of a task are fixed sequences that cannot skip a step.
- **harness-groom:** exists to refine a task until its criteria can be built and checked.
- **harness-adjudicate:** exists to weigh review findings so only real defects stop a task.
- **harness-recheck:** exists to confirm that a repaired task or code head fixes what was found.
- **harness-task:** exists to build a claimed task and review it in a loop on its own branch.
- **harness-integrate:** exists to merge checked work into the integration branch and record that it was verified.
- **harness-selftest:** exists to check that the installed release and its workflows still run.
- **Claude Code** and **Codex:** are the hosts where people and agents work, and both get the same policy and skills.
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
| **Manifest** (`harness.json`) | Your project's list of components and settings. It builds on a shared default profile. |
| **Release** | A built, numbered harness that never changes once built. It is named after your project and the version in `harness.json`, for example `my-project-0.1.0`. |
| **Active harness** | The release your project currently uses. Only commands that activate a release change it: `hb apply`, `hb install`, `hb activate`, `hb upgrade` and `hb rollback`. |
| **Policy** | The one set of working rules every agent receives, for example "questions to people carry context", "evidence names the command that was run" and "write in the task's language". |
| **Workflow** | A fixed sequence of steps that Archon runs, for example `harness-task`: implement, review, fix, re-review. |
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

- **Claude Code and Codex:** the harness installs the same skills and policy into both. You use them as usual. Agents follow the hb-delivery skill for delivery and backlog work — finding, creating, editing and splitting tasks, grooming and keeping the backlog healthy, implementing, reviewing and accepting, and showing the backlog on a scratch board, and the hb-testing skill when they write or review tests. The hb-archon skill is for people who create or change harness workflows, so a default release leaves it out: it comes from the optional `authoring` component, which `hb component enable authoring` turns on in `harness.json` and `hb upgrade` then builds and installs. Every build also generates the `hb-guide` skill from the builder's guide, with a map of the installed release and the recovery steps. Agents load it before they work, and `hb guide` prints the same text for people.

  If skill discovery omits `hb-guide`, read the installed `SKILL.md` for the surface you run on: Claude Code uses `.claude/skills/hb-guide/SKILL.md` and Codex uses `.agents/skills/hb-guide/SKILL.md`, which is also where a Pi step finds it. Only your own surface's path applies, and a project that does not configure that surface need not have it. A workflow node that cannot find its guide stops its assignment and reports the missing guide to its coordinator, without starting a workflow or silently skipping it.
- **Archon:** runs each workflow in its own git worktree, a separate checkout on its own branch, so a run never disturbs your working copy. Its web page shows every run: run `hb ui`, then open <http://127.0.0.1:3090>. With `--project <dir>` repeated, the same page carries a tab for each named project alongside Archon, each showing the project's manifest name and active release id and embedding a read-only board of that project's backlog.
- **Your git remote:** shares the backlog and the task branches between people, machines and agents.

### Where work goes: branches and releases

- **`hb/backlog`** holds task definitions, claims, reviews and decisions separately from code. It is never the code's landing branch.
- **A task's baseline** is the branch from which its own `hb/task/<id>` branch starts. The implementer commits there; independent reviewers check the complete change.
- **The task's integration target** is where the coordinator lands the reviewed work, advances the branch by fast-forward and verifies the exact result. It may be `main` itself; a separate integration branch is optional. The authorized owner accepts that verified result.
- **`main`** is the usual default branch. A **release** is a numbered build activated for a project; merging code does not activate it. After activation, new runs use that release, while existing runs keep the one they started with.

After a release, a task branch may still contain the older harness. At IMPLEMENTING or REVIEW, use `hb task refresh <id> --as <claimant-or-authorized-coordinator>` to merge the task's integration target without replacing its work. If the branch has no commits of its own, release and reapprove/reclaim it to start from the current baseline. A claimant may instead merge the updated target into their branch, preserve all commits and rerun review and checks. At VERIFY or later, the work integrates as it is; a merge would require a new review.

The optional ledger setting `legacyIntegration` retires only that branch's own task from new claims. Other tasks may still have it as their approved baseline or integration target. A person, the agent owner default or a ledger-wide owner delegate sets it with `hb task set legacyIntegration <branch> --channel "<why>" --as <owner>`; agents must supply the channel. There must be no unreleased claim on its own task branch. The setting cannot be cleared or changed to restore that task's claim route.

With retirement configured, `hb task set integration <branch>` requires a different branch and equal, present heads on origin for both branches. Each ledger write attempt reads origin afresh, including retries and same-value requests; it never relies on local tracking refs. `hb doctor` also reads origin afresh and warns about divergence, an unfinished transition, missing branches or an unavailable comparison. With no retirement setting, it makes no such remote read and integration keeps its existing behavior.

**This repository's temporary drain:** new work uses baseline and integration `main`. Already approved, claimed or run tasks keep `hb/task/DH-2` as their target and finish there; mismatch warnings do not authorize rewriting them. The coordinator temporarily keeps the two remote heads equal by bounded fast-forward mirroring under existing authority, as recorded in `AGENTS.md`. This is not a permanent branch pair: a later task decides when the retained legacy branch and the mirror can be retired. The routine has a repository-local helper, `node scripts/sync-legacy-integration.mjs [--apply --as <actor>]`, run from the project checkout; it is not part of the shipped package, writes no ledger state and grants no permission. Without `--apply` it reads the ledger settings once, makes one fresh comparison of the `integration` and `legacyIntegration` heads on origin and prints both heads and the plan: equal (exit 0), or which branch would be fast-forwarded to which head, or divergent (exit 1). Plan mode takes no lock and makes no push or ledger write; it may refresh local tracking refs under `refs/remotes/origin/hb/*`, `FETCH_HEAD` and fetched objects. With `--apply --as <actor>` it holds the target lock of both branches and, after the actor's `integration.allow` permission for the lagging branch is confirmed, moves only that branch by an ordinary fast-forward push of the leading head. It makes at most three fresh comparisons, each starting with a fresh read of the two settings, and at most two pushes. It exits 0 only when the two heads are equal at the end. It stops, exits 1 and pushes nothing further on divergent heads, a missing branch, an unreadable origin or ledger, an unset or changed `integration` or `legacyIntegration`, a held lock, a refused or failed push, or heads still unequal after the third comparison. Before a push it also stops for an unauthorized actor, an unfinished integration run or an open lane for either branch; equal heads succeed without those push checks.
