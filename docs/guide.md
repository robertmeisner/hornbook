# Hornbook guide

`hb brief` (also `--json`) shows evidence and guidance for the active release’s hornbook-task implement model and effort, or says it is unavailable. Review the shipped `model-guidance.json` against optimisation log measurements and task notes, recording dates, sample sizes, uncertainty and observations separately from recommendations when updating it. Guidance never changes models, effort, task size or retries automatically.


Applies to builder 0.12.420.

The Hornbook builder repository keeps its brand assets under `docs/assets/`. Its README shows the [logo](assets/logo.png) beside its title and the [how-it-works picture](assets/readme-how-it-works.svg) under its first sentence, then the [hero](assets/hero.png), the [before-and-after picture](assets/readme-before-after.svg) and the [hb ui schematic](assets/readme-hb-ui.svg). The how-it-works, before-and-after and hb ui pictures are each a `<picture>` element that shows a narrow drawing on a window up to 700 px wide, so their text reads on a phone without zoom: the [how-it-works](assets/readme-how-it-works-narrow.svg), [before-and-after](assets/readme-before-after-narrow.svg) and [hb ui](assets/readme-hb-ui-narrow.svg) narrow drawings; the [features page](guide/features.md#how-work-moves) shows the [task-stage diagram](assets/readme-workflow.svg) and [architecture diagram](assets/readme-architecture.svg). `node scripts/readme-graphics.mjs` generates all eight diagrams, the five wide ones and the three narrow ones; the [social preview](assets/social-preview.png) and the [image prompts](assets/prompts.md) stay in the builder repository. These are repository documentation assets; they are not automatically copied into every project that installs the harness. The relative links here resolve in the builder repository.

## Moving from legacy names

In the Hornbook source checkout, Git marks release files under `.hornbook/releases/` as generated and suppresses their diffs.

The project-root moves are `harness.json` → `hornbook.json`, `harness.lock.json` → `hornbook.lock.json` and `.harness/` → `.hornbook/`. From the project root, use a current `hb` and run `hb version` for the notice. Pause admissions and settle runs and launches before moving project state. Check that both ends of a state move are separate from the user store, including through links. Record the active release from `hb doctor` before you move anything. Until you move them, use the existing manifest and state folder for maintenance. Follow the notice for the entries still using legacy names. It gives `git mv` for tracked paths and `mv` for untracked ones after checking that the destination is vacant, including dangling links. Fix or park a conflicting entry as directed before retrying.

Record each move. Run `hb upgrade --bump patch` to activate and reconcile the moved state, or add `--locked` to keep matching pins. Verify with `hb doctor` and save the setup from the selected paths. To restore the starting layout, reverse only the moves you recorded, in reverse order, then run `hb rollback --to <saved-release>` and verify again. Review settings and pins separately. See the [full move and rollback procedure](guide/updating.md#move-an-existing-project-to-the-hornbook-names).

A release that prints “Workflow rename” moves the built-in workflows to `.archon/workflows/hornbook`. Follow the [workflow cutover and rollback steps](guide/updating.md#rename-the-built-in-workflows) before resuming admissions. Use the previous builder’s `hb pump` when running on the restored workflow layout.

The shared user store is separate. Hornbook reads `.dev-harness` in place when it is the only store in the selected parent (`HB_HOME` or the OS home). Before its owner renames it by hand to `.hornbook` in that parent, pause new activity and let all store users finish across projects, including runs, checks and background services. Confirm older releases have stopped using it and the destination is vacant, including dangling links. Compare the destination with each affected project’s current and future state paths, resolving symlinks in the parent paths. If it would overlap either state path, leave the legacy store in place. This can happen when `HB_HOME` is a project root. See [User store](guide/overview.md#user-store).

After the rename, use `git remote -v` in affected checkouts to find local `origin` URLs that still point into the old store. Confirm the corresponding path under the new store holds the same bare repository. For an affected fetch URL, use `git remote set-url origin "<new-bare-path>" '<old-url-regex>'`. For an affected explicit push URL, use `git remote set-url --push origin "<new-bare-path>" '<old-url-regex>'`. Build the selector from the old value stored in `remote.origin.url` or `remote.origin.pushurl`. Anchor it with `^` and `$` and escape regex metacharacters, for example `'^/old/store/remotes/project\.git$'`.

Use `git remote get-url --push --all origin` to confirm every expected push destination is present, including the unchanged ones, and that none points into the old store. Run `git ls-remote origin` to verify the fetch destination and `git ls-remote "<new-bare-path>"` to check the expected refs at each moved push destination without pushing. In each affected project, use the current builder to run `hb sync` and refresh managed Codex RTK hooks, then run `hb doctor`. Update any user-owned hooks that still point to the old store, including absolute RTK paths in Claude settings, and rerun `hb doctor` to check the result. If Codex prompts for approval, approve the refreshed hooks with `/hooks` before resuming work.

## Topics

When setting up a project, `hb init` warns if an existing `origin` could expose the `hb/backlog` ledger or `hb/task/*` branches. Check who can access its push destinations before `hb apply` or ledger setup, including when you run `hb apply` directly. See [Install and initialise](guide/getting-started.md#install-and-initialise). To keep the ledger and task branches off a public `origin`, set up [a private workflow remote](guide/getting-started.md#a-private-workflow-remote) before `hb apply`; then `hb init` names each remote's role instead.

`--profile <id>` on `hb run`, `hb deliver`, `hb pump` and `hb lane recheck` selects an approved provider profile for fresh runs (omitted: the first allowed); give it on each invocation that needs a non-default one. See [provider profiles](guide/models.md#provider-profiles).

For task, integrate, adjudicate, recheck and conflict workflows, use `--task APP-7`. If the flag is missing and a positional message starts with a task ID, both launch and `--preflight` point to that flag. Groom still accepts `hb run hornbook-groom APP-7`. See [launch checks](guide/runs.md#checking-a-runs-requirements-before-starting-it) and [troubleshooting for existing runs](workflows.md#hornbook-task-implement-and-review-a-task).

When an unclaimed task would otherwise be groomed, `hb deliver` can offer the fast lane for confirmation or select it automatically if the project sets `fastLane.auto` to true. A PO-requested regrill takes precedence. See [Fast lane for small changes](guide/overview.md#fast-lane-for-small-changes) for the signs it checks.

Use `hb bench` to compare harness and direct outcomes in resumable batches, with a seeded sample and per-step harness costs. [Benchmark comparison](guide/benchmark.md#the-command)

The guide is this index and the topic files under `guide/`. Each topic file holds whole sections, and each section title below links to its section.

- [`guide/overview.md`](guide/overview.md): what Hornbook is, why it is worth having and how it works.
  - [User store](guide/overview.md#user-store)
  - [Fast lane for small changes](guide/overview.md#fast-lane-for-small-changes)
  - [In one paragraph](guide/overview.md#in-one-paragraph)
  - [Why it is worth having](guide/overview.md#why-it-is-worth-having)
  - [How it works](guide/overview.md#how-it-works)
    - [The pieces](guide/overview.md#the-pieces)
    - [The people on a task](guide/overview.md#the-people-on-a-task)
    - [Where things run](guide/overview.md#where-things-run)
    - [Where work goes: branches and releases](guide/overview.md#where-work-goes-branches-and-releases)
- [`guide/features.md`](guide/features.md): every feature in one place, with the task stages and the architecture.
  - [What you get](guide/features.md#what-you-get)
  - [How work moves](guide/features.md#how-work-moves)
  - [How it fits together](guide/features.md#how-it-fits-together)
- [`guide/getting-started.md`](guide/getting-started.md): install it in a new project or one that already has code.
  - [Getting started](guide/getting-started.md#getting-started)
    - [A clone of hb for one project](guide/getting-started.md#a-clone-of-hb-for-one-project) covers running hb by path and updating it by tag without a global install, the PATH warning it still gets, and the tag-based recovery when it is older than a release's builder.
  - [Adding it to a project that already has code](guide/getting-started.md#adding-it-to-a-project-that-already-has-code)
    - [Prerequisites](guide/getting-started.md#prerequisites)
    - [Before you start](guide/getting-started.md#before-you-start)
    - [A private workflow remote](guide/getting-started.md#a-private-workflow-remote): setup, per-clone configuration, upgrades, the commands that stay refused, publication and landing on a private route
    - [Install and initialise](guide/getting-started.md#install-and-initialise)
    - [Projects that use Git LFS](guide/getting-started.md#projects-that-use-git-lfs)
    - [What hb adds and never touches](guide/getting-started.md#what-hb-adds-and-never-touches)
    - [Checks](guide/getting-started.md#checks)
    - [Commit and push](guide/getting-started.md#commit-and-push)
    - [Reading hb doctor](guide/getting-started.md#reading-hb-doctor)
    - [Your first task](guide/getting-started.md#your-first-task)
    - [Projects with files of their own](guide/getting-started.md#projects-with-files-of-their-own)
      - [Legacy refusal transcripts](guide/getting-started.md#legacy-refusal-transcripts)
    - [Checked on](guide/getting-started.md#checked-on)
- [`guide/local-remote.md`](guide/local-remote.md): where the local remote `hb init --local-remote` makes lives, moving a checkout, re-adopting its bare and which copies share Git LFS data.
  - [Where the local remote lives](guide/local-remote.md#where-the-local-remote-lives)
  - [Moving or renaming a checkout](guide/local-remote.md#moving-or-renaming-a-checkout)
  - [Re-adopting a moved local remote](guide/local-remote.md#re-adopting-a-moved-local-remote)
  - [A bare outside the store](guide/local-remote.md#a-bare-outside-the-store)
  - [Git LFS data: checkouts, worktrees, clones and bares](guide/local-remote.md#git-lfs-data-checkouts-worktrees-clones-and-bares)
- [`guide/checks.md`](guide/checks.md): check tiers, check setup, Git LFS content in run worktrees and projects graded outside the harness.
  - [Check tiers](guide/checks.md#check-tiers)
  - [Check setup](guide/checks.md#check-setup)
  - [Git LFS content in run worktrees](guide/checks.md#git-lfs-content-in-run-worktrees)
    - [Restoring only the LFS files checks need](guide/checks.md#restoring-only-the-lfs-files-checks-need)
  - [Windows long paths in run worktrees](guide/checks.md#windows-long-paths-in-run-worktrees)
  - [Checks judged outside the harness](guide/checks.md#checks-judged-outside-the-harness)
- [`guide/tasks.md`](guide/tasks.md): the fields of a task, its stages from idea to done, closing and splitting.
  - [Everyday use](guide/tasks.md#everyday-use) covers target validation at save, READY approval, source copy and fresh claim. It also covers a person's resume, READY approval, acceptance, rejection or delegation of a role that the task's coordinator records from the chat with `--person`, `--words` and `--source`, and the two limits on it. Use a literal branch name or locally resolvable commit revision for `baseline` and a literal branch on the workflow remote for `integration`, with `origin` as the default. Omit `--source-task` to use ledger defaults when a source field is invalid. Correct an approved card through the [target correction procedure](guide/landing.md#correcting-a-tasks-integration-target).
    - Omit `workflowRemote` to use the default `origin` route. The installed release gate uses local Git evidence before route discovery and refuses when an integration ref's activation exists but its objects are unavailable. The landing route is checked before recording push intent. Local file URLs must round-trip through path parsing unchanged. On older Git, discovering a separate Git directory from a linked worktree requires a verified `core.worktree`. See the endpoint identity, worktree, manifest and retained-host requirements in [Private workflow remote](guide/tasks.md#private-workflow-remote). From DH-1076 a release with the split-routing marker supports the route for setup and everyday work: see [A private workflow remote](guide/getting-started.md#a-private-workflow-remote). `hb run` starts, continues and delivers managed runs on that route: see [Runs on a private workflow remote](guide/runs.md#runs-on-a-private-workflow-remote); `hb deliver`, `hornbook-integrate` and `hb lane` land there: see [Landing on a private workflow remote](guide/landing.md#landing-on-a-private-workflow-remote).
    - [The fields of a task](guide/tasks.md#the-fields-of-a-task)
    - [Handing existing tasks to another agent](guide/tasks.md#handing-existing-tasks-to-another-agent)
    - [A task from idea to done](guide/tasks.md#a-task-from-idea-to-done)
    - [One actor who holds every role](guide/tasks.md#one-actor-who-holds-every-role)
    - [Filing outside events](guide/tasks.md#filing-outside-events): `hb intake github` files labelled open GitHub issues, and `hb task intake` any outside event, as inert IDEA tasks labelled intake, the text quoted as data, once per source and at most 5 per call.
    - [Closing an idea](guide/tasks.md#closing-an-idea)
    - [Answering an owner question](guide/tasks.md#answering-an-owner-question)
    - [Splitting a task](guide/tasks.md#splitting-a-task)
    - [Viewing the backlog on a scratch board](guide/tasks.md#viewing-the-backlog-on-a-scratch-board)
- [`guide/decision-evidence.md`](guide/decision-evidence.md): `hb task evidence` keeps the files a decision cites with the task on the ledger, under `evidence/<id>/<sha256>`: [Keeping a file](guide/decision-evidence.md#keeping-a-file), [Reading it back](guide/decision-evidence.md#reading-it-back) and [Limits and refusals](guide/decision-evidence.md#limits-and-refusals).
- [`guide/landing.md`](guide/landing.md): the acceptance packet and its criterion command results, the integration target, work delivered outside the workflows, protected branches, `hb deliver --batch` and landing on a private workflow remote.
  - [Acceptance packet](guide/landing.md#acceptance-packet): the results of the commands the criteria name, run on the integrated head.
  - [Correcting a task's integration target](guide/landing.md#correcting-a-tasks-integration-target)
  - [Delivered outside the workflows](guide/landing.md#delivered-outside-the-workflows), including exact-range review coverage for earlier code findings.
  - [Recording a later landing](guide/landing.md#recording-a-later-landing)
  - [Landing on a protected branch](guide/landing.md#landing-on-a-protected-branch)
  - [Building and landing a batch with hb deliver --batch](guide/landing.md#building-and-landing-a-batch-with-hb-deliver---batch)
  - [Landing on a private workflow remote](guide/landing.md#landing-on-a-private-workflow-remote)
- [`guide/findings.md`](guide/findings.md): weighing, rechecking, recording coverage and answering review findings.
  - [Interrupted post-fix checks](guide/findings.md#interrupted-post-fix-checks)
  - [Weighing findings](guide/findings.md#weighing-findings)
  - [Rechecking a repaired version](guide/findings.md#rechecking-a-repaired-version)
  - [Answering a finding with a dated note](guide/findings.md#answering-a-finding-with-a-dated-note)
- [`guide/runs.md`](guide/runs.md): which workflow to run, watching a run (`hb watch --all` and its PENDING and RESULT lines) and continuing a stopped one, and the `hb ui` page as a whole; each of its views has its own page, listed next.
  - [Which workflow for which job](guide/runs.md#which-workflow-for-which-job)
  - [Running hb inside a workflow node](guide/runs.md#running-hb-inside-a-workflow-node)
  - [Seeing what is going on](guide/runs.md#seeing-what-is-going-on): the `hb ui` page, with its Light, Dark and Green themes and the Turn off button that stops only the page
  - [Replaying recent runs under a release](guide/runs.md#replaying-recent-runs-under-a-release): `hb replay` re-derives recent runs' verdicts under a release's gates and fingerprints the differences
  - [Measuring what each rule and skill is worth](guide/runs.md#measuring-what-each-rule-and-skill-is-worth): `hb ablate` lists the AGENTS.md sections, hb-* skills and the project's own skills named by `ablate.skills`, writes one variant per item with it absent, and compares one arm's replay cards (`--arm`, default `harness`; cards of different graders are not compared) to propose what to remove or shorten
  - [Comparing local run counts](guide/runs.md#comparing-local-run-counts)
  - [Measuring task flow from ledger history](guide/runs.md#measuring-task-flow-from-ledger-history): lead and cycle time (median milliseconds), time by stage, human decision wait, work in progress and throughput, grouped by UTC day, Monday week or release, with coverage gaps
  - [Comparing token and USD usage](guide/runs.md#comparing-token-and-usd-usage)
  - [Run interruptions and time lost](guide/runs.md#run-interruptions-and-time-lost) counts failures, pauses and stops by outcome and cause, sums the elapsed milliseconds they account for with the number of measured intervals, and names interruptions without a start, end or time.
  - [Delivery quality from recorded builds and reviews](guide/runs.md#delivery-quality-from-recorded-builds-and-reviews): first-pass build rate and median review rounds, rechecks and findings by severity and disposition, owner rejections and returned work, and failed lane checks, with their denominators, event clocks and coverage gaps
  - [Model cohorts and cross-cohort views](guide/runs.md#model-cohorts-and-cross-cohort-views): every `hb metrics` row belongs to the model cohort of its run (provider, model, class and effort per step) and is never pooled across cohorts; `--view effort-ladder|class-ladder|provider` compares cohorts on purpose. Model classes are in [model classes](guide/models.md#model-classes).
  - [Comparing before and after a recorded change](guide/runs.md#comparing-before-and-after-a-recorded-change): `hb metrics --change release:<ID>|optimisation:O<n>|date:<UTC date or timestamp> [--window-days <n>]` pairs the rows of two equal windows either side of a release activation, an optimisation entry's first recorded date or an instant, with sample sizes, coverage and differences only for complete evidence
  - [Profiling a task](guide/runs.md#profiling-a-task): `hb profile <task>` shows one task's stage stays (working, waiting and person-wait time), its runs, each step's wall time, tokens, USD, checks and tool-call time by kind, with missing evidence named as a gap; `--since <date>` gives per-stage medians over tasks first done since then
  - [Tool and harness component use](guide/runs.md#tool-and-harness-component-use) counts tool calls, confirmed failures and elapsed time by tool, workflow step, task and provider/model, and hook firings, skill and plugin loads and uses, with explicit coverage.
  - [Time spent on checks and workflow steps](guide/runs.md#time-spent-on-checks-and-workflow-steps) reports the elapsed time of actual check executions by tier and check, a build's phases and their share of its wall time, test files with their trend, heavy-check slot waits, named-test reruns and each workflow step with its matched tokens and USD, from retained local evidence only, with the gaps counted and never filled in.
  - [Runs on a private workflow remote](guide/runs.md#runs-on-a-private-workflow-remote)
  - [Host snapshots and recovery](guide/runs.md#host-snapshots-and-recovery)
  - [Checking a run's requirements before starting it](guide/runs.md#checking-a-runs-requirements-before-starting-it)
  - [Free disk before a run](guide/runs.md#free-disk-before-a-run)
  - [Protected code rechecks](guide/runs.md#protected-code-rechecks) covers the pinned Archon 0.17.2 and protocol-4 Codex provider, Linux confinement and session keyring requirements, cancellation, uninstall and daily admission when provider token usage is unknown.
  - [Long run messages and the message file](guide/runs.md#long-run-messages-and-the-message-file)
  - [Starting a run in the background, and waiting for it](guide/runs.md#starting-a-run-in-the-background-and-waiting-for-it)
  - [Operator stops](guide/runs.md#operator-stops) and the [cleanup exception](guide/runs.md#seeing-what-is-going-on)
  - [Continuing a stopped task run](guide/runs.md#continuing-a-stopped-task-run)
  - [Workflow deliverables](guide/runs.md#workflow-deliverables): a run's `deliverables.json`, the private `hb-deliverables/` copies, their statuses and the recovery for each.
    - [Protected references](guide/runs.md#protected-references): `hb deliverables protect` and `list`, the copy each `hornbook-task` run gets, and the recovery when the gate refuses one.
- [`guide/ui-overview.md`](guide/ui-overview.md): the Overview of one project or all named projects: Needs you cards, the runs going now and the tasks landed in the last 24 hours.
- [`guide/ui-tasks.md`](guide/ui-tasks.md): the Tasks board of stage columns at `/p/<project>/tasks`, its list layout and a task's stable address `/p/<project>/task/<id>`.
  - [Links](guide/ui-tasks.md#links): the Links layout of parent, dependency and related links, with pan, zoom and path highlighting; a selected path shows its finished tasks as compact cards labelled Done or Closed.
- [`guide/ui-documents.md`](guide/ui-documents.md): the read-only, searchable Documents view of the committed Markdown.
- [`guide/ui-decisions.md`](guide/ui-decisions.md): the read-only Decisions view: what waits for a decision, then each recorded decision in one row.
- [`guide/ui-workflows.md`](guide/ui-workflows.md): the Workflows view of active and recorded runs, and each run's page.
  - [The Workflows view in hb ui](guide/ui-workflows.md#the-workflows-view-in-hb-ui)
  - [The run detail in hb ui](guide/ui-workflows.md#the-run-detail-in-hb-ui)
- [`guide/ui-metrics.md`](guide/ui-metrics.md): the read-only Metrics view of `hb metrics` by model cohort (the previous period beside the current one; cross-cohort comparisons as separate, labelled views), read on demand one report at a time.
- [`guide/ui-setup.md`](guide/ui-setup.md): the read-only Setup view at `/p/<project>/setup` of the release, components, accounts, models, settings and roles, read from local sources only.
- [`guide/ui-improvements.md`](guide/ui-improvements.md): the Improvements view of the optimisation log, suggestions from runs, lessons on tasks and the delivery retrospective's cadence.
- [`guide/ui-pipeline.md`](guide/ui-pipeline.md): the Pipeline view at `/p/<project>/pipeline`: tasks per stage and where work piles up, the open lane's tasks on one track, and the reviewed tasks waiting at VERIFY, ready or in conflict groups.
- [`guide/ui-manual.md`](guide/ui-manual.md): the hb ui manual at `/p/<project>/manual`, shipped with hb: what each part of the page means, a glossary, and the "How this works" links that lead to it.
- [`guide/ui-signs.md`](guide/ui-signs.md): the signs every hb ui view can use to show work happening now (a pulsing dot, counting clocks, an attention highlight and a waiting bar), and how reduced motion stops their animation.
- [`guide/ui-not-found.md`](guide/ui-not-found.md): what a stale link to a missing run, task, decision, workflow, project or page shows: a 404 inside the frame that names what is missing and links back to its view.
- [`guide/monitor.md`](guide/monitor.md): the project event feed, which each chat reads and waits on from its own bookmark with `hb events read` and `hb events wait`, and `hb monitor`, which watches the pump and writes its state changes to that feed.
  - [Event feed](guide/monitor.md#event-feed)
  - [Pump monitor](guide/monitor.md#pump-monitor)
  - [Waiting from a chat](guide/monitor.md#waiting-from-a-chat)
- [`guide/pump-continuous.md`](guide/pump-continuous.md): `hb pump --continuous`, a pump with no cycle limit: how it ends, hands over and is stopped, and what a restart clears.
  - [Hand-over](guide/pump-continuous.md#hand-over)
- [`guide/pump-total.md`](guide/pump-total.md): `hb pump --total N`, one limit on all the workflows the pump starts: what takes a place, held answers, and why `--land` refuses it.
- [`guide/app-worktrees.md`](guide/app-worktrees.md): which linked app worktrees `hb brief` and `hb doctor` name as behind the project's default branch, and the read-only commands that bring each up to date.
- [`guide/run-memory-tmp.md`](guide/run-memory-tmp.md): on Linux a fresh workflow run's temp folder lives in memory under `/dev/shm`: [The folder](guide/run-memory-tmp.md#the-folder), [When a run keeps its usual temp folder](guide/run-memory-tmp.md#when-a-run-keeps-its-usual-temp-folder), [Cleanup](guide/run-memory-tmp.md#cleanup), [Turning it off](guide/run-memory-tmp.md#turning-it-off) and [Risks](guide/run-memory-tmp.md#risks).
- [`guide/groom-hold.md`](guide/groom-hold.md): `hb task groom-hold`, holding a REFINING task from automatic grooming by the pump, `hb deliver` and the brief until its coordinator or PO clears the hold.
  - [The command](guide/groom-hold.md#the-command)
  - [What it shows](guide/groom-hold.md#what-it-shows)
  - [What it skips](guide/groom-hold.md#what-it-skips)
  - [What it leaves alone](guide/groom-hold.md#what-it-leaves-alone)
- [`guide/parallel.md`](guide/parallel.md): several agents at once, unsafe commands and integrating batches.
  - [Several agents at once](guide/parallel.md#several-agents-at-once)
  - [Unsafe commands](guide/parallel.md#unsafe-commands)
  - [Working in parallel](guide/parallel.md#working-in-parallel)
  - [Integrating several tasks in one batch](guide/parallel.md#integrating-several-tasks-in-one-batch) covers solo reruns of failed tests and the owning tests for direct-child process leaks reported in the suite's failure summary, and explains when the lane stays failed.
  - [Keeping the places full](guide/parallel.md#keeping-the-places-full) covers how the pump defers competing builds and grooms, retries eligible tasks, and skips grooms of a selected fast-lane task that waits only for PO approval of a task whose declared dependency is not yet delivered, or of a task held from grooming.
- [`guide/roles.md`](guide/roles.md): guards, the coordinator and the role skills, goals and the optimisation log.
  - [Claude Code guard](guide/roles.md#claude-code-guard)
  - [Instructions planted in content](guide/roles.md#instructions-planted-in-content)
  - [The coordinator's duties](guide/roles.md#the-coordinators-duties). When a coordinating session with you or a new batch of work you delegate starts, the coordinator asks you once in the chat whether you want to see the Hornbook UI (`hb ui`): the offer is optional and does not hold up work already authorized, the coordinator opens the UI or gives its link only if you say yes, and it does not ask again for each task or from a workflow step.
  - [Roles and the skill of each role](guide/roles.md#roles-and-the-skill-of-each-role)
  - [Skills by situation](guide/roles.md#skills-by-situation)
  - [Goals and goal fit](guide/roles.md#goals-and-goal-fit)
    - [Goal questions and reviews](guide/roles.md#goal-questions-and-reviews): `hb task goals show` and `hb task goals review`
  - [The optimisation log](guide/roles.md#the-optimisation-log): the `hb ui` Improvements view shows it read-only as a summary of counts, then one compact row per experiment grouped by decision (a short title, the decision, its before and after numbers and next check) that opens to the full card (its option as the title, then why, measured, decision, next check, and the evidence folded), beside run suggestions and lessons on open improvement tasks
  - [Decisions in the Backlog.md browser](guide/roles.md#decisions-in-the-backlogmd-browser)
- [`guide/optimise-review.md`](guide/optimise-review.md): `hb optimise review --as <you>` measures each due optimisation entry from the run records, settles it as works, fails or unclear, and files an improvement or an hb draft for a new drop.
- [`guide/retro.md`](guide/retro.md): the read-only `hornbook-retro` workflow, started by hand with `hb run hornbook-retro --as <you>`, which writes a delivery retrospective and a list of proposals; `hb pump` also starts it at the `deliveryRetro` cadence in `hornbook.json`.
  - [Running it](guide/retro.md#running-it)
  - [Cadence](guide/retro.md#cadence)
  - [What it reads](guide/retro.md#what-it-reads)
  - [What the counts mean](guide/retro.md#what-the-counts-mean)
  - [The report and the proposals](guide/retro.md#the-report-and-the-proposals)
  - [Filing](guide/retro.md#filing): `hb retro <run-id>` lists the proposals and `--file <n>` files one as an idea task; it never publishes
  - [What it never does](guide/retro.md#what-it-never-does)
- [`guide/maintain.md`](guide/maintain.md): the read-only `hornbook-maintain` workflow, started by hand with `hb run hornbook-maintain --as <you>`, which proposes fixes for what fills the disk and for overdue upkeep, keeps those whose proofs pass and writes `maintenance-report.md`; it changes nothing.
  - [Running it](guide/maintain.md#running-it)
  - [What it reads](guide/maintain.md#what-it-reads)
  - [Proofs and tiers](guide/maintain.md#proofs-and-tiers)
  - [Keeping a folder](guide/maintain.md#keeping-a-folder): an empty `.hb-keep` file keeps a folder and everything below it out of every proposal
  - [The report](guide/maintain.md#the-report)
  - [What it never does](guide/maintain.md#what-it-never-does)
- [`guide/updating.md`](guide/updating.md): shared hb updates and active project releases, project name migration, repair of dangling settings or pin links, rollback, and behaviour probes.
  - [Keeping the harness up to date](guide/updating.md#keeping-the-harness-up-to-date) covers source releases, including the post-push command order and its approval.
  - [A task branch built on an older release](guide/updating.md#keeping-the-harness-up-to-date): `hb run` and `hb deliver` bring it to the active release themselves when the merge is clean; a conflict stops with the files named, and `hb pump`'s failed-start refresh remains the fallback.
  - [Rename the built-in workflows](guide/updating.md#rename-the-built-in-workflows)
  - [Upgrading the Claude guards](guide/updating.md#upgrading-the-claude-guards)
  - [Move an existing project to the Hornbook names](guide/updating.md#move-an-existing-project-to-the-hornbook-names)
  - [Restoring a missing rollback payload](guide/updating.md#restoring-a-missing-rollback-payload)
  - [Behaviour probes](guide/updating.md#behaviour-probes)
- [`guide/rehearse-upgrade.md`](guide/rehearse-upgrade.md): rehearse an upgrade in a scratch clone with its own Archon home and user store.
- [`guide/uninstall.md`](guide/uninstall.md): taking it out again and removing it.
  - [Taking it out again](guide/uninstall.md#taking-it-out-again)
    - [Legacy uninstall transcript](guide/uninstall.md#legacy-uninstall-transcript)
  - [Removing it](guide/uninstall.md#removing-it)
- [`guide/run-records.md`](guide/run-records.md): how much disk the project's run records use, as `hb doctor` shows it.
  - [The run records line](guide/run-records.md#the-run-records-line)
  - [The archon.db lines](guide/run-records.md#the-archondb-lines)
  - [In hb doctor --json](guide/run-records.md#in-hb-doctor---json)
- [`guide/customising.md`](guide/customising.md): your own workflows and skills, guards, Archon projects and domain harnesses.
  - [Making it yours](guide/customising.md#making-it-yours)
    - [Your own version of a workflow skill](guide/customising.md#your-own-version-of-a-workflow-skill)
    - [Delegating named files](guide/customising.md#delegating-named-files) in interactive Claude Code with DeepSeek and a person-recorded allowance. Workflow steps use bounded reads or search.
    - [Guards in workflow steps](guide/customising.md#guards-in-workflow-steps)
    - [Archon projects and probes](guide/customising.md#archon-projects-and-probes)
      - [A checkout that replaces a registered clone](guide/customising.md#a-checkout-that-replaces-a-registered-clone): the `hb doctor` relocation line and how to move a registration without losing its runs
    - [Archon worktree entries in your Git settings](guide/customising.md#archon-worktree-entries-in-your-git-settings)
    - [Building a domain harness](guide/customising.md#building-a-domain-harness)
    - [Checking a domain harness before tagging](guide/customising.md#checking-a-domain-harness-before-tagging), with `hb validate --domain`
      - [Codex hooks from a plugin](guide/customising.md#codex-hooks-from-a-plugin): a plugin's `codexHooks` file merged into `.codex/hooks.json`
    - [Where each setting comes from](guide/customising.md#where-each-setting-comes-from)
    - [Moving a project's own harness into a domain harness](guide/customising.md#moving-a-projects-own-harness-into-a-domain-harness), with `hb extract`
    - [Moving more components into an existing domain harness](guide/customising.md#moving-more-components-into-an-existing-domain-harness), with `hb extract --into`
    - [Licences in a release](guide/customising.md#licences-in-a-release)
- [`guide/media-storage.md`](guide/media-storage.md): storing and restoring large media, and keeping each generated attempt citable.
  - [When to use Git LFS or plain Git](guide/media-storage.md#when-to-use-git-lfs-or-plain-git)
  - [Restoring only the media a check needs](guide/media-storage.md#restoring-only-the-media-a-check-needs)
  - [Keeping evidence citable](guide/media-storage.md#keeping-evidence-citable)
  - [Sparse run worktrees](guide/media-storage.md#sparse-run-worktrees)
  - [Artifact store](guide/media-storage.md#artifact-store): `hb store put`, `get` and `verify` keep a large file once by its SHA-256 for every worktree of the clone
- [`guide/models.md`](guide/models.md): spend limits, choosing the model for each step, Jev mode and learning from runs.
  - [Archon engines and their homes](guide/models.md#engines-and-their-homes): the baseline 0.14.0 keeps the base, and each newer engine, such as the pinned 0.17.2, gets its own provider and run store
  - [Spend limits](guide/models.md#spend-limits), including provider-route holds and when the Claude API and subscription holds are separate
  - [Context compaction in steps](guide/models.md#context-compaction-in-steps): the 20 percent default, choosing your own percentage, and which runs it covers
  - [Choosing the model for each step](guide/models.md#choosing-the-model-for-each-step), including the `codex-sol` set and its requirements
  - [Model classes](guide/models.md#model-classes): the frontier, mid and light classes `hb metrics` uses to group runs, and the `modelClasses` manifest key that overrides them
  - [Lean prompts for the strongest class](guide/models.md#lean-prompts-for-the-strongest-class): the off-by-default `leanPrompts` key that gives a listed step its shorter variant on a frontier-class model
  - [Provider profiles](guide/models.md#provider-profiles): compile several prepared accounts and models into one verified release for run selection (DH-1170); a Pi profile needs only the source key variables it names (DH-1573)
  - [Jev mode](guide/models.md#jev-mode)
  - [Learning from its own runs](guide/models.md#learning-from-its-own-runs)
- [`guide/benchmark.md`](guide/benchmark.md): one command for a limited, repeatable cost and quality comparison.
  - [Heavy benchmark local trial](../benchmarks/heavy/README.md) covers the isolated Claude Code route, workspace trust inside the disposable attempt, offline Harbor verifier staging and release-keyed score cards, including partial results after interruption, an authorization stop or a cleanup failure. It offers two grading methods: the Harbor verifier by default, and an opt-in independent oracle for the pinned Astropy instance that ignores pass claims printed by the candidate. [Grading methods](../benchmarks/heavy/README.md#grading-methods)
  - Preview the pinned Claude subscription release, Archon executable and provider, each arm's launch settings, and the dataset snapshot. Record a credential-free launch proof before any separately authorized live pair. The offline grading handoff checks the snapshot, verifier image and timeout against the saved preview. [Offline Claude subscription qualification](../benchmarks/heavy/README.md#offline-claude-subscription-qualification)
  - [The command](guide/benchmark.md#the-command)
  - [What it refuses](guide/benchmark.md#what-it-refuses)
  - [What it runs](guide/benchmark.md#what-it-runs)
  - [What the report holds](guide/benchmark.md#what-the-report-holds)
  - [Sampling and what it does not prove](guide/benchmark.md#sampling-and-what-it-does-not-prove)
  - [Cost and time](guide/benchmark.md#cost-and-time)
  - [Isolation and what it leaves behind](guide/benchmark.md#isolation-and-what-it-leaves-behind)
- [`guide/bench-replay.md`](guide/bench-replay.md): choosing the project's own accepted tasks for a replay benchmark with `hb bench-replay select`, checking and scoring them with `validate` and `grade`, attempting each with the harness and a plain Claude Code session with `run`, and comparing the two arms with `report`. [Selecting tasks](guide/bench-replay.md#selecting-tasks), [Grading](guide/bench-replay.md#grading), [Running](guide/bench-replay.md#running), [Report](guide/bench-replay.md#report)
- [`guide/maintainers.md`](guide/maintainers.md): for maintainers of this guide, preparing a local review candidate and building a Bun-compiled hb; `hb task docs refresh` fills the Backlog.md browser copy, not the `hb ui` Documents view.
  - [For maintainers of this guide](guide/maintainers.md#for-maintainers-of-this-guide)
    - [Documents in the Backlog.md browser](guide/maintainers.md#documents-in-the-backlogmd-browser)
    - [Trial driver](guide/maintainers.md#trial-driver) covers delivery admission and the launch lock shared with manual runs and the pump.
      - [Recovering from stale source runs](guide/maintainers.md#recovering-from-stale-source-runs). For an ended task build missing launch proof, the run's provenance and Archon's checkout ledger must agree on a different release from the active one, with no conflicting receipt. If only stale attempts remain, delivery prints `hb run hornbook-task --task <id> --as <actor>`.
      - [Delivery lock recovery](guide/maintainers.md#delivery-lock-recovery)
    - [Agent guidance after an update](guide/maintainers.md#agent-guidance-after-an-update)
    - [Yielded commands](guide/maintainers.md#yielded-commands)
  - [Preparing a local review candidate](guide/maintainers.md#preparing-a-local-review-candidate)
  - [Building a Bun-compiled hb](guide/maintainers.md#building-a-bun-compiled-hb)

## Subscription quota

`hb brief` and `hb doctor` read the quota each subscription account exposes locally, with no network call: Codex's `rate_limits` in its session files, and Claude Code's usage-limit report in the config folder the runs use. Each account gets one row with its used percent, remaining share, window and reset in ISO form, or `unknown` when no readable record exists. Both warn at 80% used and more strongly at 95% used or when a limit is reached. A reading expires once its reset time passes and is ignored when older than seven days. `hb pump` starts at most one new run of a workflow whose mapped steps use an account at or above 80% used, and none at or above 95% or at a reached limit, until the reset; it names the account, the reading and the reset once and records the readings as `quota.json` in the project's state folder. `hb pump --profile <id>` reads the quota in that profile's own Claude config folder or Codex home and paces each workflow the profile runs by that profile's accounts (an API-key Claude route paces on no Claude subscription reading); a pump without `--profile` reads the default folders as before. DeepSeek steps and ambient-key model sets such as `work-claude` never pace on a Claude subscription reading.

On a release with provider profiles, `hb brief` and `hb doctor` also show which approved profiles are ready, in text and in a `profiles` key of the JSON (absent on a release without profiles, or with no active release, whose output is unchanged). They first verify the active release and its compiled roster, and when that fails they say `Provider profiles: unavailable (<reason>)` and run no probe. Otherwise they list the allowed profile ids in order, the first being the default, and for each profile's account route (Claude config folder or `work-claude` API key variable, Codex home, keyed or keyless Pi vendor, DeepSeek) one of three states: `ready`, `unavailable` (a confirmed sign-out, an unusable folder or a required key variable that is not set) or `unknown` (a probe that timed out, is missing, fails or prints nothing readable). Each probe is one bounded local read (`claude auth status`, `codex login status`, `pi --version`, five seconds at most) that never signs in, starts an AI run or asks a vendor for a quota; a key variable that is set shows configuration only, and no credential value is printed. Each route also shows the latest valid reset time of the newest complete quota stop (DH-1172) recorded for the same provider and account route, including a run that is still paused and has no verdict line, or `reset unknown`.

## What it does not promise

- **Tamper-evident, not tamper-proof.** Agents can edit files, so the harness detects and reports changes to its records but cannot prevent them. Names such as `--as claude:me` are declared by whoever runs the command.
- **Workflows never approve for you.** Archon cannot tell who clicked a button, so approvals come from you directly.
- **Supported platforms are `win32-x64`, `linux-x64` and `darwin-arm64`, and macOS is untested.** These are the platforms the pinned tools (Archon, RTK and Pi, an optional pinned tool a project turns on with `components.pi.enabled`; see [getting started](guide/getting-started.md#install-and-initialise)) have a download for. Windows and Linux x64 have been tested; `darwin-arm64` has pinned assets but nothing has run on it. On any other platform (`darwin-x64`, `linux-arm64`, `win32-arm64`) `hb init` refuses before it writes `hornbook.json` or adds a remote, giving the list in its error; `hb apply` refuses after the build and before the release is activated (the build has already written `hornbook.lock.json`, `.hornbook/.gitignore` and the build folder); `hb doctor` prints a platform line, warns and gives one next step in place of the `hb tools` steps. On a supported platform, successful `hb init` prints the list on stderr and includes it as `platforms` in its JSON result. Each refusal names this platform, the list and the options: use a machine, VM or container of a supported platform (for example a linux/amd64 container), or ask for the platform to be pinned. The [support matrix](capabilities.md#supported-platforms) has the evidence per platform. One known Windows gap: when an installed workflow’s Claude prompt step declares an active release plugin, the plugin preflight searches the run’s step PATH. It cannot start the npm-installed `claude.cmd` shim and refuses before any model call; the [support matrix](capabilities.md#support-matrix) has the row and the [DH-951 evidence](evidence.md#dh-951-windows-npm-installed-claudecmd-in-the-plugin-preflight) has the probe.
- **Detached runs survive the command, and record their own result.** The supervisor starts in its own session and outside the launching command's process tree, so stopping that command, its shell or a queue does not stop it. When the run ends it records the result through the same verified check `hb run --check` runs, with the actor the launch was given; a launch without an actor keeps the diagnostic and records nothing. An integration run is the exception: its supervisor records nothing, because finishing an integration pushes the candidate, so `hb run --check` or `--wait` stays the coordinator's recording step. A run whose supervisor died is recorded by `hb run --check` or by one `hb pump` cycle; the supervisor writes the verdict line only after the run's receipts, so a recording killed partway leaves the run unrecorded and the same check or pump finishes it once, adding no second line. A run whose supervisor stopped is reported as unsupervised, and nothing cancels it; a supervisor killed with `kill -9`, or by hand on Linux, leaves its Archon process running, because nothing is left to end it. After a machine restart, use `--wait` or `--check` to see what Archon recorded. Interrupting a wait cancels nothing.
- **A provider usage-limit stop is recorded apart from the verdict.** When Archon's typed `quota_exhausted` event ties a run's quota pause or failed pass to an account, the run's journal gets one `quotaStop` row and `run-record.json` one `quotaStops` entry per pause or failed pass, as soon as the pause is seen and again at `--wait` and `--check`. Prose, rate limits and other stops record nothing; an unproven attribution is `complete: false` with `null` fields. See [Provider usage-limit stops](guide/runs.md#provider-usage-limit-stops).
- **A provider refusal is reported as a refusal.** When a failed step's error text holds a known content-policy refusal wording, `hb run --check` and `--wait` print `provider refused content at <step>` first with the provider's text and the ways forward, the record keeps `providerRefusal`, and `hb task next-step` and `hb deliver` stop on it with the retry command. See [Provider refusals](guide/runs.md#provider-refusals).
- **A team that opts in continues a quota-stopped run on another account.** With `providerProfiles.failover: true`, a run that ended failed on a complete typed usage-limit occurrence is held in hb custody (no hb command continues, adopts or settles it, and no checkout, index, branch or task-branch write is made for it), then continued as a fresh run on the first later allowed profile of the same class and effort that uses no exhausted quota pool, after its saved work is delivered through the ordinary checkpoint and task-branch path. The launch holds the project launch reservation that activation also takes, and carries its own admission (`hb run --handoff`, `hb deliver`'s typed admission, or a free `hb pump` slot). Paused and resumable runs keep their recovery. See [Continuing a quota-stopped run on another account](guide/runs.md#continuing-a-quota-stopped-run-on-another-account).
- **Records are written once, under a lock, and a lock is reclaimed only from a dead local holder.** A record lock (`refs/hb/record/<run-id>`) left by a process that is gone is reclaimed by the next call that finds it, and the run is then recorded once. A lock held by a live process, by another machine, or unreadable is never removed; its caller refuses after 60 seconds, records nothing and says so, except that `hb run --wait` waits up to 30 minutes for the run's own supervisor on this machine and then prints the verdict it recorded. Nothing else is locked: an ordinary run records itself through its supervisor when it ends, or through `hb run --check` or one `hb pump` cycle when that supervisor died; an integration run records only through `hb run --check` or `--wait`. A run that none of these reaches is not recorded.
- **Protections vary by tool and launch form.** The large-file read guard runs in Claude Code. An opt-in fresh Codex code recheck on Linux x64 can use the host's filesystem and credential boundary. Ordinary workflow runs and console starts use their usual provider access. [Protected code rechecks](guide/runs.md#protected-code-rechecks), [capability matrix](capabilities.md)
- **The Claude Code guard covers only its listed forms.** An unsafe command outside them runs unchecked.

## Implement prompt size

The offline size check measures the rendered YAML prompt for the `hornbook-task` implement step in Claude and Codex fixtures. It uses the shipped engineering and testing skill bodies, a size stand-in for Ponytail and a fixed policy append. Shortening the two shipped bodies gave each fixture at least 1,000 characters of initial reserve. Later instructions can use that reserve within the 25,000-character cap.

Run `npm test -- test/dh-776-node-policy.test.mjs` in the builder checkout to see the character count for each provider. [Fixture size check](../test/dh-776-node-policy.test.mjs)

## Where to read more

- [README](../README.md): introduction and quickstart; [command reference](readme-reference.md): the longer routes.
- `hb guide` prints the agent guide of the active release, the same text as the generated `hb-guide` skill in `skills/hb-guide/` of that release: a map of the installation, the route for improving the harness, and the recovery steps for a refused gate, a blocked run or a stale branch. The guide files sit outside the release content hash, so `hb guide` prints the copy in the release folder without checking it; a stored release is never rewritten to change its guide, so to restore a changed copy, move its folder out of `releases/` in the project’s active state folder (keep it for review), then run `hb sync`, which rebuilds the release from the project's lock with the builder's current guide. The skill shows each workflow's `description:` verbatim, so `hb build` accepts it only as a one-line plain value, a one-line quoted value, or a literal block with no empty line in it, and names the workflow file when it refuses another form.
- [docs/workflows.md](workflows.md): each workflow step by step, every way it can end and what to do next.
- [docs/capabilities.md](capabilities.md): what works where, and how it was checked.
- [docs/decision-record.md](decision-record.md): why it is built this way.
- [docs/designs/DH-2-backlog.md](designs/DH-2-backlog.md): how the backlog and its gates work in detail.
- [docs/testing.md](testing.md): working on this repository's tests. Its `npm test` runs the files named `*.test.mjs` under `test/`, and `npm test -- <file>...` only the existing `*.test.mjs` files it names, wherever they are; helpers and fixtures may live there too. Each test may run for at most 30 minutes; a test that does not settle by then fails, and its file's other tests still run.
- This repository’s [changed tier](testing.md#the-changed-tier) runs the quick tier (unless it already passed on the tree), changed test files, direct importers of changed source modules and mapped documentation, help and shipped-text readers. It uses a committed diff from the run's last proven whole-suite head, else its last passing changed-tier head, else the newest merged integration commit, else its claim baseline, and falls back to the whole suite when the base or diff is unusable, or when the whole selection is more than two thirds of the suite. The lane check covers dependencies outside the map.
- [Python and Go fixture checks](guide/getting-started.md#python-and-go-fixture-checks) exercise native test commands through installed Hornbook check gates.
- This repository's `npm test -- test/<file>.test.mjs` runs only the files it names, and the whole suite runs its quick source scans first and stops when one fails. A launch is confirmed within 5 minutes and a status read is given 60 seconds, because the machine is busy as a rule; [docs/testing.md](testing.md#time-limits-on-a-busy-machine) gives the rules for time limits.
- The tool itself explains what is missing: run `hb task status <id>`, `hb doctor`, or `hb` with no arguments.
