# Hornbook

The default harness includes Hornbook's compact engineering guidance alongside hb-testing and hb-review; it no longer bundles DS skills. On upgrade, obsolete skill files owned by the harness are removed while user-owned and external copies remain.

Hornbook builds and installs a versioned AI coding harness for a software project. It is for people and coding agents who want a shared way to define tasks, run checks, review changes and record decisions. For fast-lane integration, a trusted reviewed full-tier check can be reused when the candidate tree, release and check and execution contracts match. Quick-only or invalid evidence and changed trees run host checks, as do non-fast-lane tasks.

Archon runs the individual workflow steps; Hornbook supplies the project-specific releases, task records and gates around those runs. A review plugin can inspect a change; Hornbook also coordinates the work before and after review. See the [glossary](#glossary).

![Builder produces a release containing workflows that use a backlog](docs/assets/readme-architecture.svg)

## User store

The user store holds shared tools, caches and records, separate from a project’s `.hornbook/` (or legacy `.harness/`) state. Its parent is `HB_HOME` when set, otherwise the OS home. If `.hornbook` exists it is selected, including when both names exist; if only `.dev-harness` exists it is reused, and if neither exists `.hornbook` is selected. Selection never copies, moves or deletes either store; an unusable selected path is not replaced by the other store. Writes and record deletion refuse when the selected or prospectively selected store overlaps project state, including through links. Record deletion checks the store's links by their targets, without following them, and refuses when it cannot read a store folder or resolve a link. Do not create `.hornbook` beside an old store while older-release runs are in flight: older releases use the old store, so locks in different stores are not shared and hosts in the unselected store are not found.

See [the guide](docs/guide.md#user-store).

## Requirements

- Node.js 22 or newer and Git; use Git Bash on Windows. Supported platforms: `win32-x64` (Windows) and `linux-x64` (Linux), tested, and `darwin-arm64` (macOS), unverified. See the [support matrix](docs/capabilities.md#supported-platforms).
- A coding tool such as Codex or Claude Code, installed, signed in and trusted for this project, or Pi, a provider reached with an API key (for example `OPENAI_API_KEY` in your environment, to call OpenAI models directly); the chosen workflow may require a particular provider. Release validation requires Claude Code on PATH.
- Push rights to a Git remote for shared project work. A local remote can be used to try setup.
- Model usage can cost money. Expected spend is unknown until measured for your workload; review the default limits and obtain approval before a paid run.

## Quickstart

From the parent directory of an existing Git project with a test command, clone Hornbook locally and use its CLI. Replace the clone URL and actor with your own. This setup does not run an AI workflow; review the generated checks and model set before applying.

```sh
git clone <hornbook-url> hornbook
cd your-project
node ../hornbook/bin/hb.mjs init --local-remote
# Review checks and modelSet in hornbook.json.
node ../hornbook/bin/hb.mjs apply --as codex:builder
node ../hornbook/bin/hb.mjs start --as codex:builder
node ../hornbook/bin/hb.mjs doctor
```

`hb init` creates `hornbook.json` with $10 per run, $5 per step and $25 per day USD limits; it leaves an existing manifest unchanged. Existing projects retain their configured limits; this repository uses `harness.json` with `runUsd` $50 and `dayTokens` 4,000,000,000, and defaults for other keys. `hb run --preflight` warns when an included AI step has no in-step dollar cap (Claude steps on `deepseek-*` models are excluded): spend limits count provider-reported cost, Codex reports tokens only, and Pi reports cost from its price list or $0 without prices. The limits are not a guaranteed ceiling. See [spend limits](docs/guide.md#spend-limits) and [preflight](docs/guide.md#checking-a-runs-requirements-before-starting-it) for details.

`hb doctor` shows the last recorded Archon and Jev probes, and DeepSeek too unless a nonempty model mapping excludes it. With no mapping, DeepSeek remains visible; its reminder appears when no successful observation is recorded or the last one is over seven days old. Doctor makes no service call. See [Behaviour probes](docs/guide.md#behaviour-probes).

`hb doctor` prints a `models:` line naming the active source (`workflow-models.yaml`, `set:<name>` or the default profile), available model sets and the override file. The stale `modelSet` warning is suppressed only while the active release was built from `workflow-models.yaml` and that file is still present; checks drift still warns.

For OpenAI through Pi, `"modelSet": "terra-sol-api"` selects Terra 6.1 by default and Sol 6.2 for reviews. Use a builder that lists it in `hb doctor`, enable Pi and supply `OPENAI_API_KEY` in the environment; see [model selection](docs/guide.md#choosing-the-model-for-each-step) for switching and [The Pi route](docs/guide.md#the-pi-route) for prerequisites. Pi steps have no per-step USD cap, load no Claude plugins or read guard at session start, and their shell can see `OPENAI_API_KEY`; see [What guards a Pi step](docs/guide.md#what-guards-a-pi-step).

`hb doctor` also prints a `rules by context` block (`contexts` in `hb doctor --json`): for the policy text, the read guard, Ponytail guidance, the shell guard and RTK rewriting, it says whether each is `enforced`, `advisory`, `absent`, `partial` or `unmeasured` in an interactive Claude session, an interactive Codex session, a Claude workflow step and a Codex workflow step.

A project's full check should write per-file results to the supplied `HB_TEST_RESULTS` path, and so should its `singleTest` command, which the harness runs for each failing test alone at the claim baseline to tell a failure the change caused from one that was already there. Missing results, including a whole-suite run stopped by a failing quick scan, are unavailable evidence. Test identities are relative to the checkout: an absolute or `..` identity is never run at the baseline and is `unknown`. A project can also name an optional `afterFix` check tier: after a reviewer's fix, a build then runs it in place of a second whole-suite run, with `HB_FULL_PASS_HEAD` set to the head of the run's last passing whole-suite result, and the final gate accepts its passing result for the final commit and records that the whole suite is owed to the lane check, which still runs it on the integrated head before anything lands. This repository's tier is `npm run test:changed`: the quick tier plus the test files changed since that head. See [check tiers](docs/guide.md#check-tiers) and [the changed tier](docs/testing.md#the-changed-tier).

If creation with `--source-task` finds that source's integration branch missing on origin, restore the exact named local branch under existing push authority or create the new task without `--source-task` to use the ledger defaults. The refusal gives push advice as prose and leaves the source task's DONE state and claim unchanged. See [task branches](docs/guide.md#a-task-from-idea-to-done).

If doctor cannot choose among fetched branches, it names the ledger integration branch and the command to set the local origin default; if the ledger is unavailable, inspect it before choosing a branch.

Use `--local-remote` only if the project has no remote. Follow the setup commands printed by apply to save the release, then configure your real remote and push. For existing projects, installation choices, trust, accounts and next steps, see [Start here](docs/readme-reference.md#start-here) and the [guide](docs/guide.md).

To remove the harness, ordinary `hb uninstall` keeps project run records, and `hb clean` leaves run records and Archon artifacts and logs alone. `hb uninstall --remove-records` also removes the kept records under `.hornbook/` or legacy `.harness/`; it does not separately target an Archon workspace outside the state folder. A successful `hb uninstall --all --yes` removes project-local run records even when the workspace is kept by the workspace-removal step, and can remove an eligible workspace with its artifacts and logs. The records sweep can also delete a workspace nested inside the state folder, including a kept worktree's files. Local symbolic refs under `hb/` are kept. Preview with `hb uninstall --all` and see [Removing it](docs/guide.md#removing-it).

![Tasks move through grooming, implementation, review and acceptance](docs/assets/readme-workflow.svg)

## Glossary

- **Ledger:** the Git branch that stores tasks and their decision records.
- **Gate:** a requirement that must be met before work moves forward.
- **Claim:** a reservation of a task for its implementer.
- **PO:** product owner, who approves what is ready to build.
- **Owner:** the person or authorised delegate who accepts the result.
- **Workflow:** an ordered set of steps run to perform a task.
- **Release:** a versioned build of the harness installed in a project.

When a reader closes a pipe early, hb exits quietly with the command’s existing status. Other stdout write errors are reported in one line and exit nonzero.

## Preparing a local review candidate

In a Linux checkout with Node.js 22 or newer and Git, export one explicit commit into a new directory whose parent already exists:

```sh
node scripts/export-public-candidate.mjs export <commit> ../hornbook-candidate
node scripts/export-public-candidate.mjs verify ../hornbook-candidate <manifest-sha256>
```

Keep the printed `manifestSha256` outside the candidate and use it for verification. The directory contains `tree/` and `manifest.json`; the deterministic manifest records the source commit, paths, Git modes, SHA-256 content hashes and the sole exclusion, `docs/costs.md`. Git metadata and the separate backlog ledger are outside the input; other tracked files remain included.

This is an export for local review. Privacy cleanup, independent review of the exact final candidate and publication authorization remain pending. See the [export and verification details](docs/guide.md#preparing-a-local-review-candidate).

The default profile lists ["read-guard"] in `archon.workflowPlugins`. Only Claude prompt steps load listed plugins; Codex, scripts and the `implement` loop do not. Before any Archon process or model call, `hb run` and `hb run --preflight` list plugins under the run’s Claude config folder from the parent of the common Git directory (the main checkout in an ordinary clone), and separately check each plugin folder for files on `origin/<run base branch>`. The `workflow-plugins` refusal names every failing plugin and the config folder, suggesting trust in the listing folder, committing and pushing the plugin folder, or opting out with `archon.workflowPlugins: []`. With `--no-worktree`, only the pushed-folder check is skipped. In tested separate-git-dir and submodule fixtures the listing folder was not the checkout and lacked the plugin; seeded trust in the common Git directory made the linked-worktree list pass, but not the preflight-folder list. This does not prove what a trust dialog writes or a fix for those layouts. Trust, installation and enablement remain the person’s actions. Ponytail may be listed, but its hooks remain untested in workflow steps. See [Guards in workflow steps](docs/guide.md#guards-in-workflow-steps).

## Backlog

For backlog work, see [where work goes from task branch through integration to an activated release](docs/guide.md#where-work-goes-branches-and-releases), including `main` as the landing target and the temporary legacy drain. In this repository, `node scripts/sync-legacy-integration.mjs` is a repository-local helper, not shipped in the package, for keeping the legacy branch level with `main`. In plan mode it reads the ledger settings once, compares fresh origin heads without locks, and prints an equal plan (exit 0), a fast-forward plan or a divergent plan (exit 1). It makes no push or ledger write, but may refresh local tracking refs under `refs/remotes/origin/hb/*`, `FETCH_HEAD` and fetched objects.

With `--apply --as <actor>`, it locks both targets, rereads settings at each comparison and authorizes the actor for the lagging branch before a fast-forward push. It makes at most three comparisons and two pushes, exiting 0 only when the heads are equal. It exits 1 without further pushes on divergent or missing branches, unreadable origin or ledger, unset or changed settings, a held lock, a refused or failed push, or unequal heads after the third comparison. Before a push it also stops for an unauthorized actor, an unfinished integration or an open lane on either branch; equal heads succeed without those push checks. The helper writes no ledger state and grants no permission. A project whose integration branch takes changes only by pull request declares it in `integration.protected`, and hb refuses a task that integrates there before any paid step and names the pull-request route; see [Landing on a protected branch](docs/guide.md#landing-on-a-protected-branch).

A person who holds every role of a task (product owner, owner, coordinator and implementer) is shown one command, `hb deliver <id> --as <actor>`, by the `next:` lines at an idea, at refining and at a READY task nobody has claimed. The guide's [one actor who holds every role](docs/guide.md#one-actor-who-holds-every-role) shows the role setup, the whole route and where it stops.

## More documentation

The [reference](docs/readme-reference.md) preserves the full earlier README, including [requirements](docs/readme-reference.md#requirements), [setup](docs/readme-reference.md#add-it-to-a-project), [extensions](docs/readme-reference.md#extend-it), [everyday commands](docs/readme-reference.md#everyday-commands), [backlog](docs/readme-reference.md#backlog), [workflows](docs/readme-reference.md#run-workflows), and [shared prerequisites](docs/readme-reference.md#shared-prerequisites). See also the [guide](docs/guide.md), [choosing a workflow](docs/guide.md#which-workflow-for-which-job), [workflow reference](docs/workflows.md), [capabilities](docs/capabilities.md), and [testing guide](docs/testing.md).

Delivery guidance uses a concise `hb-delivery` router: read its direct situation link before acting, including refused gates, blocked runs and stale branches. Its installed playbook retains complete rules and a coverage map; see [workflow routing](docs/guide.md#which-workflow-for-which-job). Authorized [direct delivery](docs/guide.md#delivered-outside-the-workflows) recognizes `approve` verdicts in any letter case without replacing the original review receipt.

After a failed unpublished batch check, `hb lane split <task>...` excludes the named tasks for a later lane; no names keeps the first half, rounded up. A failed one-task lane needs repair and `hb lane check` again, or `hb lane drop` then `hb lane prep <task>` to rebuild it. A dropped lane candidate's accepted finding stays owed to its task: it keeps blocking the task's integration check and acceptance, and `hb deliver` stops at VERIFY naming the repair run, until an independent resolved recheck at a task-branch head that descends from the reviewed head closes it ([Weighing findings](docs/guide.md#weighing-findings)).

Before editing newly identified paths, `hb task path-ownership <id> <path...> --json` checks current in-flight holders. A VERIFY task with a retained claim can query even when a finding is owed, but VERIFY repairs do not reserve paths or appear as holders to each other: coordinate concurrent repairs and stop on blocked or unknown answers. `hb task who` and the Running block of `hb report` omit DONE claims; the claim remains in `hb task status` and history and counts again if the task returns to an earlier stage. `hb doctor` also omits DONE claims from its claim and stale-claim listings. See [working in parallel](docs/guide.md#working-in-parallel).

An accepted code finding stays listed by `hb task recheck-target <id> --subject code` until a later code recheck records coverage for it, and a repair made only in the task record is verified by an independent code recheck at the finding's own head whose coverage names a receipt of the task by path and sha256, recorded after the accepting adjudication, with no commit; a dropped lane candidate's finding is not repaired that way ([Weighing findings](docs/guide.md#weighing-findings)).

Grooming requires the task's PO; an unnamed owner alone does not block it. Missing-PO advice uses the assigned PO's per-task save route without changing future-task defaults; owner onboarding and acceptance authority remain separate. See [task role recovery](docs/guide.md#a-task-from-idea-to-done).

A groom's task input also lists the tasks related to the one it drafts: `hb task show <id> --related` adds a `related` list (each task named in the text or listed in `dependencies`, and each open task whose paths overlap), which the `load` step saves in `task.json`. The drafter makes a dependency that is not yet READY a `material:` question, so such a task now carries it until the PO answers. See [related tasks](docs/guide.md#a-task-from-idea-to-done).

An older-project refusal names local installed guidance to read before updating; `hb guide` can be gated there. After activation use `hb start`, `hb changes`, `hb guide` and the selected role paths, reading selected files in full and following applicable router references.

Missing-integration advice distinguishes restoring an available branch from [correcting the task's target](docs/guide.md#correcting-a-tasks-integration-target). A wrong target needs authorized scope-change, integration edit/save, re-grooming, exact-version READY and a new claim. Scope-change clears the old claim. Claiming again preserves a branch's own commits and original baseline; a contained branch may advance to the corrected integration and use its head as the new baseline. Existing authority and review gates still apply.

An interrupted post-fix node can be retried for the same valid review/fix and clean committed tree. Round-local attempt evidence proves that its prior check tree ended; live or unknown owners and conflicting evidence refuse recovery. Prior partial logs are retained, and only complete fresh checks can pass. See [interrupted post-fix checks](docs/guide.md#interrupted-post-fix-checks).

Checks run directly on a dirty worktree record `key: null` and cannot be reused; task completion and post-fix gates still require a clean tree. The [workflow reference](docs/workflows.md) identifies the setup evidence and nodes for task and self-test runs separately.

Optional `checkSetup` runs before checks in fresh groom, lane and integration worktrees. Setup failure or timeout stops checks and landing; matching intact setup evidence allows reuse without rerunning setup or checks. See [project check setup](docs/guide.md#checks).

`hb apply` and an activated `hb upgrade` print setup-saving commands and list new release-owned files as `setup.untracked`. `hb doctor` warns when HEAD lacks any file the active release owns (every file its ledger names, such as those under `.harness/`, `.archon/`, `.claude/skills/` and `.agents/skills/`); a worktree launch or preflight refuses that incomplete tree. Integration launches and `--no-worktree` remain excluded. See [saving release files](docs/guide.md#adding-it-to-a-project-that-already-has-code).

`hb deliver <id> --as <actor>` on a READY task nobody has claimed, called by its coordinator or PO who is an allowed implementer, claims it with the ordinary `hb task claim` and every check it makes, then builds in the same call under one admission, so the claim is no separate step. A refused claim (an unmet dependency, a blocking path overlap, an actor that is not an allowed implementer) ends the call as blocked with the claim's own text and launches nothing; any other actor claims nothing and gets today's refusal. See [the trial driver](docs/guide.md#trial-driver).

On a task nobody has claimed at IDEA or REFINING, `hb deliver <id> --as <actor>` called by its coordinator or PO does the groom, its wait and its record in one call, and stops where the product owner must approve. It waits for and records a groom that is running or finished but not recorded (never launching one beside it), sends open task findings to the weighing, returns `approval-required` with no launch when only the PO's approval is missing, and otherwise launches one `harness-groom` for a version no recorded groom produced, under one admission, waits and records it. `approval-required` carries the groomed Description, Scope, Excluded and Acceptance Criteria and the exact `hb task ready <id> --channel "<your words and where>" --as <po>` command, naming `hb task goal-fit <id> yes|partly|no "<reason>" --as <coordinator>` first when the ledger's `goalFit` setting is `required` and no goal fit is recorded; delivery approves and claims nothing. A call that waited for or launched a groom ends at its result: `approval-required`, a stop for open findings naming `hb deliver <id> --as <actor>`, or a `blocked` stop naming the cause and one next command (`hb run --check <run-id>` for a groom that failed, was blocked or left the task unsettled, `hb task split <id> --run <run-id> --as <actor>` for child drafts, the READY gate's reasons otherwise). It launches no second groom for a version a recorded groom produced or failed on. The coordinator playbook and [the trial driver](docs/guide.md#trial-driver) have the whole order.

Repeating `hb deliver <id> --as <claimant>` for an authorized, unpaused DONE task returns `complete` and identifies it as already complete; no admission or new delivery work is needed.

`hb deliver <id> --as <actor>` on a task at IMPLEMENTING, REVIEW or VERIFY with open findings, called by the task's coordinator or a delegate it recorded, weighs them itself: it launches `harness-adjudicate` for the subject the stop names (the default automatic capacity check admits that launch below the limit; one typed `--admission` covers it under `declared`), waits, and returns `confirmation-required` with each finding's proposed disposition and reason, the proposal's sha256 and one command, `hb deliver <id> --as <actor> --digest <sha256>`. Nothing is recorded until that command confirms exactly that proposal, through the confirmation `hb run --check <run-id> --digest <sha256>` makes, and the delivery then goes on in the same call. A repeat call reuses an unconfirmed passed proposal only while the task version and adjudication selection (including code findings owed repair evidence) still match; otherwise an eligible subject needs a fresh weighing under the admission rules. A selection change during a wait or launch is never offered for confirmation. If recording a resumed REVIEW source or answered coordinator-stop continuation leaves open code findings, the call launches nothing more and names the next `hb deliver` weighing, with admission guidance; a PO-only claimant is directed to the coordinator's manual weighing. A task at DONE or ACCEPTANCE, or another actor, keeps the stop that names `hb run harness-adjudicate`. See [Weighing findings](docs/guide.md#weighing-findings).

The ledger setting `admission` defaults to `auto` when absent, on existing and new ledgers. To require a typed `--admission` for each new launch, the authorized owner may run `hb task set admission declared --channel "<why>" --as <owner>`; in declared mode a call starts at most one workflow. Under auto, `hb deliver` admits a launch itself while fewer runs are active than `parallel.max` (the recorded admission begins `automatic` and names the run count and the limit), and after a build reaches VERIFY it checks capacity again under the project-wide delivery lock for integration. If admitted and successful, one call may start two workflows and return the acceptance packet; if capacity fills, it stops at VERIFY. In both admission modes the project-wide delivery lock is also held from a new build's admission until Archon has named its run, so the run is counted before any other delivery counts: a second delivery in that window is refused with the lock-held outcome and launches nothing. Runs that `hb run` or `hb pump` starts (grooms among them) are not covered. `hb brief` shows whether admission is defaulted or stored. Invalid settings are reported by `hb task status` and cannot authorize automatic launches; existing runs can still be checked. See [the trial driver](docs/guide.md#trial-driver).

Linux delivery locks use boot/start-tick identity, PID namespace and time namespace separately from the informational timestamp. Proven replacement (a live PID with a different identity, even one owned by another user) or absence can recover through the existing atomic path; a matching live identity is a running delivery, so wait or inspect it with `hb task status`. Uncertain or foreign proof, a lock left before a reboot, WSL shutdown or container restart, and takeover markers are preserved for the coordinator to inspect. A takeover of a task's own lock prints its own `hb: took over the delivery lock of task <id> ...` line. Records carry `identityVersion` 2, so the builds that check the proof (0.12.162, 0.12.163 and later builds that still write version 1) refuse them; a record with `identityVersion` 1, including one from those builds, stays blocked even when its holder's PID is absent, for the coordinator to check like any blocked lock. Legacy/non-Linux ESRCH recovery is weaker: clients older than the proof are not fenced and can still take a live holder over by the legacy rule, which can also take a live holder the reader cannot see under the same host name (a container in another PID namespace sharing the git directory, Windows hb beside WSL with the same computer name); the rule is kept on purpose and the case is not proven for real. See [delivery lock recovery](docs/guide.md#delivery-lock-recovery).

After the PO answers every exact coordinator item with `hb task interpret` (an interpretation or `--done`), `hb task next-step <id> --as <claimant>` offers `hb run --resume <run-id>` and then `--wait`, including for an independent claimant. An authorized coordinator claimant using `hb deliver` continues that same failed run and worktree through the remaining gates and independent review. Unanswered, ambiguous or unavailable evidence blocks continuation; a changed task version names the fresh-run route and keeps the READY, claim and recovery gates. See [continuing a stopped task run](docs/guide.md#continuing-a-stopped-task-run).

When recording a run drops invalid review coverage, `hb run --check` reports each receipt and finding in `recorded.droppedCoverage`; `hb deliver` reports them in `source.recorded.droppedCoverage`, including on resume. These entries do not themselves block recording.

A groom whose first draft the format check refused and a later round repaired passes: Archon still reports the run as failed, but the record says `completed` and `passed`, with `outcome: refusal-repaired` and the refused rounds named in `refusals`; the summary that `hb run --check` and `--wait` print shows `outcome`, `archonStatus` and `refusals` too; a run refused in every round, or in round 3, stays blocked.

For an eligible recorded pass whose worktree is gone, a plain `hb run --check` shows the stored verdict without reverifying or re-recording it, but may note a pending or changed build record on the task. `taskRecord: noted` also covers an unchanged record already noted, without a new line; `failed` reports a failed note and `null` means there is no task or nonblank record. Use `--reverify` to verify again. Older recorded hosts can still print the old, misleading no-writes message. See [checking runs](docs/guide.md#starting-a-run-in-the-background-and-waiting-for-it).

A finished groom can be recorded with `hb run --wait` or `hb run --check` after a newer release is activated. It is checked against its recorded release and baseline. If that release is missing or altered, restore its original local release files and host snapshot, then retry; do not substitute the active release.

For workflow authoring, the `hb-archon` skill is for people who create or change harness workflows and comes from the optional `authoring` component: `hb component enable authoring` only edits `harness.json`, so run `hb upgrade` to build and install it, then follow it and its examples; use the installed `hb-guide` for the release and recovery route.

Backlog Git diagnostics use the C locale so retry classification is independent of the caller's language. If a ledger write exhausts five attempts (exit 75), inspect current state with `hb brief` and rerun the original command after contention clears; the failure is not success and does not call for a larger limit or an automatic retry loop.

A failed detached run's retained log names a structured failure artifact when available, or explicitly says the evidence is unavailable, and gives the command to check and record the run. This diagnostic does not copy provider content or record a verdict. See [detached runs](docs/guide.md#starting-a-run-in-the-background-and-waiting-for-it).
