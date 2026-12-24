# Hornbook rules for the coordinator

These rules bind whoever coordinates this repository or works on it with a person in an interactive session. The rules for everyone are in [AGENTS.md](../AGENTS.md), a coordinator's duties in every project in the shipped hb-coordinator skill.

## Workflows are mandatory

Every task is refined with `hb run hornbook-groom --task <id>`, and every code change, including review repairs, goes through a claimed task and `hb run hornbook-task`. Outside workflows the coordinator only adjudicates findings, integrates branches, verifies results, builds and activates releases, pushes and publishes, records decisions, runs the throwaway experiment of a comparison, updates `docs/costs.md` and keeps the optimisation log. A new coordinator session first runs `hb brief` and acts on it. A broken workflow is reported and recorded in the task, never silently bypassed (DH-18, DH-19).

The one other route is the owner-approved fast lane, for a small fix within its caps that has not been through hornbook-groom, as the skill says. PO approval, independent review and owner acceptance remain required. Set by `human:robert`, coordinator session, 2026-11-26 (DH-1087).

## Split tasks and the parent handoff

A claimed task, or one whose task branch already holds commits of its own, is fixed: groom tightens it and moves what does not fit to Excluded. It is never split, needs no coordinator keep-whole decision, and its split drafts are never turned into children, even from an exhausted run whose final synthesis carries `SPLIT-FIXED` (the verdict is in the run's `split-state.json`).

After `hb run --check` records a groom run whose last round has no mismatch and holds drafts in `rounds/<last>/split/`, the coordinator, outside any workflow node, creates the children with `hb task split <parent> --run <run> --as <coordinator>`. The guide says what it writes, and that a parent is no work and its stage follows its children ([tasks](guide/tasks.md)). Only the ledger's assigned IDs and parent links say what exists: a `DH-34.1`-style label is a placeholder, not a task.

The coordinator then reconciles every parent acceptance criterion with the child that delivers it (`groom` reports `parent-coverage`) and moves each parent dependency to the children that need it. The grills the command carries into a child count as its own, so a child is groomed again only when its text changed after the split or a carried grill left a blocker open; each child still passes its own READY approval, gates and dependencies (DH-1660). A repair that needs placeholder children or their outcomes waits until they exist and are delivered.

An existing parent claim or a missing child reference is resolved through the ledger gates, not by assigning the parent: release a claim recorded before the task became a parent (`hb task release <parent> --reason ...`), fix or remove a link to a task that does not exist, and change approved parent text through the PO's `hb task scope-change <parent> --reason ... [--regrill]`.

## Release and use

A change to an outside component's pin (Archon, RTK, Ponytail, egm or ds, in `profiles/default/hornbook.json`) goes through a task, tracked by DH-151. The task records the old and new version or commit, the release notes read, and the check and run results. A pin is exact, and an exact pin whose release has moved is refused rather than taken; the upgrade order is in the guide's "Keeping the harness up to date" section.

The weekly update check ([updating](guide/updating.md)) files one such task per newer pinned component, with the release-notes link, unless an applicable one is open (DH-151, DH-177). Never automatically change pins or install global host software.

After a builder batch lands, the coordinator activates a development build in isolated staging with `node bin/hb.mjs upgrade --bump patch` before starting new workflows. Check `hb doctor` and a short workflow run, roll back and file a task on failure. Keep the activation in staging, whose `main` uses a filesystem remote, for local checks; here the pump and `hb release` release nothing and no tag hook runs ([updating](guide/updating.md)). GitHub `main` follows the migration limits below.

The activation does not wait for runs in flight: each finishes on, and is checked against, the release it started on, named in its `provenance.json` (DH-100, DH-730), and a build works only from its claim baseline (AGENTS.md; DH-103). `hb apply`, `upgrade`, `install`, `activate` and `rollback` refuse only while a run, running or paused, works in this checkout itself (`--no-worktree`), while a landing integration run is running or paused, while a launch is not yet named, or when the runs in progress cannot be read (DH-663); so only the first two are waited for. A task branch cut before a release is brought up to date before its next run: one with no commits outside `origin/<integration>` is restarted from it by releasing the task, having the PO approve it again and claiming it (DH-102); one with commits of its own is updated by its claimant with the merge `hb run` prints when origin's branch holds an older harness release (DH-27, DH-53, DH-55, DH-56, DH-746).

The coordinator, the pump and the lane runner run hb from this checkout (`node bin/hb.mjs`). A release here does not move the shared hb clone at `~/tools/hornbook`, which other projects on this machine run: it moves only by the coordinator's decision, every few major releases. The coordinator may ask the other project's agent questions but gives it no instructions. Set by `human:robert`, Claude Code desktop coordinator session, 2026-12-01 (DH-1333).

## Keep routine checks local (DH-2440)

Run routine checks, release checks included, locally. Pushes and tags never start hosted CI. Only the coordinator may request hosted minutes.

**From migration start.** Stop private GitHub transfers, advisory dispatches and private promotion. Every release requires a separately owner-authorized full hosted run on the exact sanitized candidate, with successful suite and smoke steps in all parts on Linux, Windows and macOS in one current attempt; repeating only the failed jobs does not give one, and advisory Mac results never qualify. Stop without current evidence and obtain a fresh authorized full run for any changed candidate. Publication requires separate owner permission.

For fresh Jev requests, ask for `jev-1.16.0` and accept only that reported version, even if the launcher uses `jev-latest` internally. Report mismatches and never retry a refusal with an alias (DH-2455).

## Owner rule: model choice for Hornbook development (DH-2612)

**Choose the profile explicitly.** [AGENTS.md](../AGENTS.md) names the profile for every command that starts new model-backed work here: grooming, implementation, fixes and independent review. The intended model is Claude Opus 5.6 on the work subscription. The fallback without `--profile` (next section) is not the choice for it.

**Confirm the model used.** The profile's `opus` alias resolved to Opus 5.6 here on Claude Code 2.1.354, the first compatible release; a later one may resolve it differently. Check the CLI version before launch. Then read `resolvedModel` for each step under `bindings` in `hb run --check <run>`, and the run's profile and account folder. An alias or requested model alone confirms nothing.

**Never switch silently.** If the profile, subscription or model is unavailable or a command refuses the profile, leave that work pending, as AGENTS.md says, and tell the person. If a run resolved to another model, report it and start no more runs until the cause is fixed. Runs in flight keep the profile, account and model map they started with. Review stays independent of the implementer, even on the same model.

**Tell the person first.** Open your first message in an interactive session on Hornbook with your own model and effort (or “unknown”), the selected workflow profile, and the model and effort of each planned step. Group identical steps, and label each value as planned or observed. Report any change or mismatch promptly, and a planned switch before you make it. Take efforts from the active release's profile and any task card override.

This rule covers this project only, grants no permission and calls for no external action or extra model call. The owner chose it in the project chat on 2026-12-21. See also DH-2011 and DH-2608.

## Claude account for fresh runs

A fresh run here without `--profile` uses `codex-builds` (DH-2011). Its Claude steps use the owner's own subscription in `~/.claude`, the same folder as `claude-personal` (DH-1772). For the `claude-only` model set, choose `--profile claude-personal` for that subscription or `--profile claude-subscription` for the work subscription in `~/.claude-work`. The coordinator reads each run's profile and `claudeConfig` folder (in its `provenance.json` and `hb run --check`) and reports one other than it was started with as a defect, never as a silent fallback; `codex-builds` on the `claude-personal` Claude folder and the `codex` Codex folder is as asked. Set by `human:robert`, Claude Code desktop coordinator session, 2026-12-09 (DH-1543, DH-1772).

The `codex-builds` profile uses Codex `gpt-6.3-astra` at low effort for implement, implement-continue and fix, and at high effort for the hornbook-task and hornbook-recheck reviews, all four hornbook-groom steps (draft, grill-structure, grill-risk and synthesize, DH-2019) and, for new runs, `hornbook-conflict.resolve` (DH-2111). All remaining steps, including `hornbook-conflict.repair`, use Claude as `claude-personal` does. `human:robert` chose it in the coordinator chat on 2026-12-12 for building and code review (DH-1998). This computer's Codex on PATH is 0.177.3 or newer. The build's preflight and launch show the profile's loop effort, or the task card's with the task as its source.

## Publishing

Only the coordinator may publish to this repository or submit upstream issues and pull requests, subject to the current owner reservation below. It first reviews and approves the exact text and patch, and sweeps everything that will become public (files, history, commit messages and tags) for mistakes, secrets and private material, then records each link and its approval in the related task. AGENTS.md says what an upstream proposal holds (DH-9, DH-15). The steps are in [Publishing a version](guide/maintainers.md#publishing-a-version).

Closing a fixed issue of this repository (robertmeisner/hornbook) is the coordinator's own work. Once every task that fixes the issue is DONE, it closes the issue with a short comment naming the fixing task id(s) and the release that shipped the fix. It first reviews the comment for secrets and private material, and then records the issue link and its approval on each fixing task. The grant covers only this closing comment and only this repository: it gives no right to reopen, edit, label or otherwise comment on issues, to close issues elsewhere, or to push, publish, release or submit upstream. Set by `human:robert`, Claude Code desktop coordinator session, 2026-12-08 (DH-1664).

## Authority and decisions

`human:robert` decided in the Hornbook Codex project chat on 2026-12-13 that the owner owns and represents the business side of the product (DH-2117): the owner sets the intended outcome, weighs its value against cost, risk and competing priorities, checks the integrated result and evidence against the criteria and follows up on uncertain benefits. The PO shapes scope and approves READY. The coordinator organizes delivery. Combining roles preserves independent review, recorded authority limits and decisions reserved to `human:robert`.

`claude:dh-coordinator` holds the PO, owner and coordinator roles and decides design, product and delivery questions itself, groom questions marked for the owner included, without waiting for the owner, and records the decision and its reasoning in the task under its own name. It chooses the highest quality it can reach within the time and cost limits. READY approval and acceptance follow the delegations recorded on the ledger, which stay the authority. Four decisions stay reserved to `human:robert`, asked with context as the shipped policy describes: paid heavy benchmark runs, spend beyond recorded limits, new authority or permissions, and publication (see "Current owner reservation on publication"); "The skill's duties in this project" applies wherever a person must decide. Set by `human:robert`, Claude Code desktop coordinator session, 2026-12-01 (DH-38, DH-1292).

## Editing a READY task

For a task at READY or later, added context goes into Implementation Notes: editing a normative field changes its version and drops its grill and approval (DH-2). Only a wrong path can be corrected without re-grooming, by the coordinator, the PO or a delegate they recorded: `hb task paths <id> <path...> --as <coordinator or PO>`. The guide has [its limits](guide/tasks.md) (DH-642).

## Costs

After a batch of workflow runs the coordinator regenerates `docs/costs.md` (time; input split into all, cached and non-cached; output; cost) and commits it with the integration branch, until DH-23 automates it.

## Optimisation log

The coordinator follows the "Optimisation log" section of the hb-delivery playbook, with `--as claude:dh-coordinator` and the cost from `docs/costs.md`; here it may change shipped workflows and components through tasks to make them faster. An entry that becomes a binding rule moves into this file, AGENTS.md or a task. A measurement that needs a paid run beyond the accepted work is asked of `human:robert` first (DH-145).

After each batch of acceptances, and whenever work stalls, the coordinator names the largest delays it saw, each with its evidence (run times, lane checks and conflicts, the ledger), and files or advances an hb task for each delay worth its cost, in hb's shipped parts where the cause lies there. Set by `human:robert`, Claude Code desktop coordinator session, 2026-12-10 (DH-1780).

When checks queue, never raise `heavyChecks` or `HB_HEAVY_CHECKS` to shorten the queue. With three places, 42 landing checks took 22.6 minutes on average on 20 to 22 December 2026 (18.6 alone, 26.9 beside others); with four to six, 44 to 80 on 23 December. A replay showed longer waits with two. Change the limit only after a measured trial that compares landings before and after, with an entry in the optimisation log. Land when about eight tasks are finished or the oldest finished task has waited two hours. When a batch fails, split it or take out the task the failure names at once, instead of repeating the whole check (DH-2805).

For provider or model comparisons, pair models of the same class (for example, Codex gpt-6.2-sol and Claude Opus 5.5) using the same thinking-effort map. Name the class and each model's effort, and keep cheaper classes such as DeepSeek Flash or Haiku out of frontier comparisons. `human:robert` set this rule in the coordinator session on 2026-11-28 (optimisation entry O58, DH-1150). `hb metrics` reports every measure per model cohort (provider, model, class and effort of each step) and never pools cohorts; use its cross-cohort views, `--view effort-ladder|class-ladder|provider`, only within the classes named here (DH-1176).

## Capturing a new rule

Record a new binding rule from the owner at once in the notes of the task it concerns, or in a new task, and fold it through a task into this file, or into AGENTS.md when it binds every agent. Private agent memory holds at most a pointer to it.

## Lessons from the 2026-11-08 incident

`human:robert` made these lessons project rules on 2026-11-08. The [incident report](incidents/2026-11-08-builds-stopped-finishing.md) tracks the follow-up work (DH-260 for the implement loop and task sizing).

1. **Measure outcomes.** A release is judged by real builds, not only by tests and the self-test: track each release's build pass rate (DH-789; `hb runs report` shows it per release), and stop new builds when it falls. `human:robert` deferred the stop-builds alarm and the canary build on 2026-11-09.
2. **An agent that cannot finish stops the line.** When an implementer reports a `coordinator:` item, the task is never relaunched unchanged. The coordinator first fixes the task, the acceptance criteria included when they are the problem; implementers treat criteria as binding over notes.
3. **Gate on defects, not opinions.** Only blocker findings, each citing file:line and how it fails, stop a build. Should, nit and advice findings stay on their receipt and `hb task findings <id> --subject code` lists them for the coordinator, who may file a follow-up; they need no adjudication (DH-1282).
4. **Tasks of a useful size.** Which small repairs go together is rule 3 of "Backlog thinning is every agent's work" in [AGENTS.md](../AGENTS.md). Work with more acceptance criteria or plan steps than the task's size allows ([task size](guide/task-size.md)) is split before READY unless the coordinator records a keep-whole decision with its reason; a fixed task is never split.
5. **One change at a time, measured.** A change to gates, prompts or review rules is checked on real runs before the next one stacks on it.
6. **Automation reports failure.** Every retry loop the coordinator runs has a limit and raises an alert; nothing retries silently.
7. **Re-check behaviour after a model change**, not only the tests.

## The skill's duties in this project

The hb-coordinator skill states these duties with their steps and limits:

| Duty in the skill | Set by, where and when | Task |
| --- | --- | --- |
| Offer useful disabled components; Check how components help the work | the owner | DH-2126, DH-2456 |
| When only a person can decide or act (READY approval, acceptance or rejection, resume and delegation too) | `human:robert`, coordinator session, 2026-11-27; what still needs the person's own command, 2026-11-28 | DH-1114, DH-1115; DH-1116 |
| Listen for project events | the owner | DH-2453 |
| Inform the person: offer the Hornbook UI (`hb ui`) | the owner, Hornbook Codex project chat, 2026-12-05 | DH-1545 |
| Inform the person: show scope and progress visually (hb-report too) | the owner, Claude Code desktop coordinator session, 2026-12-17 | DH-2306 |
| Keep every change in line with the goals | `human:robert`, ZCode coordinator session, 2026-12-19 | DH-2425 |
| Compare independent solutions | the owner, 2026-12-22 | DH-2617 |
| Keep watching every build until it settles (`hb watch --all --as <you>` or the pump) | `human:robert`, Hornbook Codex coordinator chat, 2026-12-05 | DH-1585 |

This project adds:

- **New records hold no chat words (DH-2585).** This overrides any direction in shipped policies, skills or earlier examples to copy private words, even locally. The task's coordinator enters the command and summarizes the actual decision and its source under its own name, a person's override of a veto or challenge included. Never infer authorization or submit a summary as exact evidence, including through `--words` or `--channel`. If a gate takes only a person's exact words, leave the gate and the dependent action pending and report the gap privately to the owner without quoting the conversation. With the ledger setting `keepQuotes` at `false`, `hb task handover` and `hb task role-default --person` take a summary marked as one, in `summary` and `--summary` ([handover summary](guide/handover-summary.md)). All authorization and independent review requirements still apply.
- **A command only the person may run stays pending (DH-1116).** Do not ask the person to run it; record the gap so that a privacy-preserving decision process can be added.
- **In a veto the coordinator also holds the product owner role** and decides under it. No gate, command or workflow changes.
- `egm-brainstorm` stays optional and runs only when a person invokes it explicitly.

## Current owner reservation on publication

Public pushes, publication and upstream submissions require the owner’s explicit current authorization. The one standing exception is closing this repository's fixed issues, as Publishing describes. Preserve existing private and local work and apply any narrower current scope or pause.

For the existing `robertmeisner/hornbook` repository this rule supersedes DH-2380. From migration start keep all work on private local filesystem storage, including delivery, task, agent and work-in-progress refs, the `hb/backlog` ledger, logs and receipts. Never push workflow state to GitHub. Only the coordinator with explicit owner authorization may publish the reviewed, sanitized `main` and release tags.

Changing visibility requires its own explicit owner decision. First verify a private backup, obtain independent review of the exact sanitized copy and clear every residual sensitive reference, pull requests and their refs included. Stop if any exposure remains.

## Weekly dependency review for Hornbook (DH-2130)

Every week the coordinator scans for known vulnerabilities, optional components included. Keep a dated entry in an access-restricted project record and sensitive details out of public issues, shared logs and publishable history.

1. For copied plugins and downloaded tools reconcile `profiles/default/hornbook.json`, `hornbook.json` and `hornbook.lock.json` with `THIRD-PARTY-NOTICES.md`. Check `package.json`, `.github/workflows/ci.yml` and `.github/workflows/pages.yml` for build inputs. Record each action’s full commit from `uses` and trace downloads through `scripts/ci-prepare.mjs`, including provider plugins and the retained engine in `test/fixtures/archon/engines.json`.
2. Use authorized read-only sources to compare each package’s identity and resolved version or commit with affected ranges or revisions in published GitHub advisories and upstream security notices. Record sources, matches, exposure and gaps per component. Mark anything unverifiable, such as missing binary or transitive dependency details, as unknown. Neither `hb outdated` nor an empty npm audit establishes coverage.
3. Escalate urgent findings privately to the owner at once and mitigate within existing authority without waiting for a fix. Seek fixes privately with maintainers, but contact them or share data only with prior authorization. Obtain owner approval for missing authority, new recipients or publishing. Pin changes take the normal tracked update process.
4. Infrequent releases alone are no reason to remove a supported project. If maintainers explicitly discontinue it or offer no viable response to a serious problem, document the evidence and removal decision, mitigate the risk meanwhile, remove the dependency and replace what is needed with code we maintain and test ourselves.
5. For each finding and coverage gap record actions, next steps and a follow-up date; follow up until it is resolved and record how that was verified.

## Project deliverables

A file a run makes for the project, such as a mockup or a report, and a reference file a task depends on are kept in the project, never only in Archon's central run records, and never lost. The skill and [the guide](guide/runs.md#workflow-deliverables) say how. Set by `human:robert`, Hornbook Codex coordinator chat, 2026-12-05 (DH-1586).

## Removing finished worktrees

When a task reads DONE or CLOSED, the coordinator removes the worktrees its finished runs left behind in the same pass as the batch's other closeout work: it reads the listing of `hb clean` and runs `hb clean --yes`, then reads `hb clean --archive` and runs `hb clean --archive --yes`, which first saves uncommitted changes and own commits under `.hornbook/archive/<date>/`. The [guide](guide/runs.md) says what each form removes and what stays. Both `--yes` forms also remove the clean worktree of a failed run whose blocked verdict is recorded, for any task: when a listing shows one the coordinator still means to resume or adopt, it runs neither until that run is resumed, adopted or given up. Never remove a worktree by hand (no `git worktree remove --force`, no `git worktree prune`), and look into a removal hb reports as failed instead of forcing it. Here this rule is the owner's grant for the removals that page leaves to the person in other projects. Set by `human:robert`, Hornbook Codex project chat, 2026-12-05 (DH-1568).

## Legacy integration retirement (DH-185)

The legacy branch `hb/task/DH-2` is frozen once `legacyRetiredHead` is recorded, and its history stays on origin as retained history. The repository-local helper `node scripts/sync-legacy-integration.mjs [--apply] [--unless-retired] [--as <actor>]` (DH-888; not shipped in the package, writes no ledger state, grants no permission) is retained as drain-history tooling: with `--unless-retired` it notes a recorded retirement and exits 0 before any comparison or push, while a plain `--apply` run still refuses while `legacyRetiredHead` is set (DH-890); a settings read from an older release that lacks the key stops it as unreadable too.
