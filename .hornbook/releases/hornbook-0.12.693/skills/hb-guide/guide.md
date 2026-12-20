# Hornbook guide

`hb brief` (also `--json`) shows evidence and guidance for the active release’s hornbook-task implement model and effort, or says it is unavailable. Review the shipped `model-guidance.json` against optimisation log measurements and task notes, recording dates, sample sizes, uncertainty and observations separately from recommendations when updating it. Guidance never changes models, effort, task size or retries automatically.


Applies to builder 0.12.693.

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

The guide is this index and the topic pages under `guide/`. This list is generated from the pages when a release is built: each entry gives a page's opening summary and links every section heading on it, so a change updates its own page and never edits this list by hand.

- [`guide/overview.md`](guide/overview.md): This page says what Hornbook is, why it is worth having and how it works.
  - [User store](guide/overview.md#user-store)
  - [Fast lane for small changes](guide/overview.md#fast-lane-for-small-changes)
  - [In one paragraph](guide/overview.md#in-one-paragraph)
  - [Why it is worth having](guide/overview.md#why-it-is-worth-having)
  - [How it works](guide/overview.md#how-it-works)
    - [The pieces](guide/overview.md#the-pieces)
    - [The people on a task](guide/overview.md#the-people-on-a-task)
    - [Where things run](guide/overview.md#where-things-run)
    - [Where work goes: branches and releases](guide/overview.md#where-work-goes-branches-and-releases)
- [`guide/features.md`](guide/features.md): This page lists every feature in one place, with the task stages and the architecture.
  - [What you get](guide/features.md#what-you-get)
  - [How work moves](guide/features.md#how-work-moves)
  - [How it fits together](guide/features.md#how-it-fits-together)
- [`guide/getting-started.md`](guide/getting-started.md): This page shows how to install Hornbook in a new project or in one that already has code.
  - [Getting started](guide/getting-started.md#getting-started)
    - [A clone of hb for one project](guide/getting-started.md#a-clone-of-hb-for-one-project)
  - [Adding it to a project that already has code](guide/getting-started.md#adding-it-to-a-project-that-already-has-code)
    - [Prerequisites](guide/getting-started.md#prerequisites)
    - [Before you start](guide/getting-started.md#before-you-start)
    - [Install and initialise](guide/getting-started.md#install-and-initialise)
    - [Projects that use Git LFS](guide/getting-started.md#projects-that-use-git-lfs)
    - [What hb adds and never touches](guide/getting-started.md#what-hb-adds-and-never-touches)
    - [Checks](guide/getting-started.md#checks)
    - [Python and Go fixture checks](guide/getting-started.md#python-and-go-fixture-checks)
    - [Commit and push](guide/getting-started.md#commit-and-push)
    - [A private workflow remote](guide/getting-started.md#a-private-workflow-remote)
    - [Reading hb doctor](guide/getting-started.md#reading-hb-doctor)
    - [Workflow coverage](guide/getting-started.md#workflow-coverage)
    - [Your first task](guide/getting-started.md#your-first-task)
    - [Projects with files of their own](guide/getting-started.md#projects-with-files-of-their-own)
      - [Legacy refusal transcripts](guide/getting-started.md#legacy-refusal-transcripts)
    - [Checked on](guide/getting-started.md#checked-on)
- [`guide/local-remote.md`](guide/local-remote.md): This page says where the local remote that `hb init --local-remote` makes lives, how to move a checkout and re-adopt its bare, and which copies share Git LFS data.
  - [Where the local remote lives](guide/local-remote.md#where-the-local-remote-lives)
  - [Moving or renaming a checkout](guide/local-remote.md#moving-or-renaming-a-checkout)
  - [Re-adopting a moved local remote](guide/local-remote.md#re-adopting-a-moved-local-remote)
  - [A bare outside the store](guide/local-remote.md#a-bare-outside-the-store)
  - [Git LFS data: checkouts, worktrees, clones and bares](guide/local-remote.md#git-lfs-data-checkouts-worktrees-clones-and-bares)
- [`guide/checks.md`](guide/checks.md): This page covers check tiers, check setup, Git LFS content in run worktrees, projects graded outside the harness and the searches the read guard refuses.
  - [Check tiers](guide/checks.md#check-tiers)
  - [Check setup](guide/checks.md#check-setup)
  - [Git LFS content in run worktrees](guide/checks.md#git-lfs-content-in-run-worktrees)
    - [Restoring only the LFS files checks need](guide/checks.md#restoring-only-the-lfs-files-checks-need)
  - [Windows long paths in run worktrees](guide/checks.md#windows-long-paths-in-run-worktrees)
  - [Checks judged outside the harness](guide/checks.md#checks-judged-outside-the-harness)
  - [Searches the read guard refuses](guide/checks.md#searches-the-read-guard-refuses)
- [`guide/tasks.md`](guide/tasks.md): This page covers the fields of a task, its stages from idea to done, and closing and splitting tasks.
  - [Everyday use](guide/tasks.md#everyday-use)
    - [Private workflow remote](guide/tasks.md#private-workflow-remote)
    - [The fields of a task](guide/tasks.md#the-fields-of-a-task)
    - [Handing existing tasks to another agent](guide/tasks.md#handing-existing-tasks-to-another-agent)
    - [A task from idea to done](guide/tasks.md#a-task-from-idea-to-done)
    - [One actor who holds every role](guide/tasks.md#one-actor-who-holds-every-role)
    - [Filing outside events](guide/tasks.md#filing-outside-events)
    - [Closing an idea](guide/tasks.md#closing-an-idea)
    - [Answering an owner question](guide/tasks.md#answering-an-owner-question)
    - [Linking a repair to the work it fixes](guide/tasks.md#linking-a-repair-to-the-work-it-fixes)
    - [Splitting a task](guide/tasks.md#splitting-a-task)
    - [Viewing the backlog on a scratch board](guide/tasks.md#viewing-the-backlog-on-a-scratch-board)
- [`guide/decision-evidence.md`](guide/decision-evidence.md): `hb task evidence` keeps the files a decision cites with the task on the ledger, under `evidence/<id>/<sha256>`.
  - [Keeping a file](guide/decision-evidence.md#keeping-a-file)
  - [Reading it back](guide/decision-evidence.md#reading-it-back)
  - [Limits and refusals](guide/decision-evidence.md#limits-and-refusals)
- [`guide/landing.md`](guide/landing.md): This page covers the acceptance packet and its criterion command results, the integration target, work delivered outside the workflows, protected branches, `hb deliver --batch`, landing privacy and landing on a private workflow remote.
  - [Acceptance packet](guide/landing.md#acceptance-packet)
  - [Correcting a task's integration target](guide/landing.md#correcting-a-tasks-integration-target)
  - [A finished task on an older release that conflicts](guide/landing.md#a-finished-task-on-an-older-release-that-conflicts)
  - [Delivered outside the workflows](guide/landing.md#delivered-outside-the-workflows)
  - [Recording a later landing](guide/landing.md#recording-a-later-landing)
  - [Landing on a protected branch](guide/landing.md#landing-on-a-protected-branch)
  - [Building and landing a batch with hb deliver --batch](guide/landing.md#building-and-landing-a-batch-with-hb-deliver---batch)
  - [Landing privacy](guide/landing.md#landing-privacy)
  - [Landing on a private workflow remote](guide/landing.md#landing-on-a-private-workflow-remote)
- [`guide/findings.md`](guide/findings.md): This page covers weighing, rechecking, recording coverage and answering review findings.
  - [Interrupted post-fix checks](guide/findings.md#interrupted-post-fix-checks)
  - [Weighing findings](guide/findings.md#weighing-findings)
  - [Rechecking a repaired version](guide/findings.md#rechecking-a-repaired-version)
  - [Answering a finding with a dated note](guide/findings.md#answering-a-finding-with-a-dated-note)
- [`guide/runs.md`](guide/runs.md): This page says which workflow to run, how to watch a run (`hb watch --all` and its PENDING and RESULT lines) and continue a stopped one, and describes the `hb ui` page as a whole; each of its views has its own page.
  - [Which workflow for which job](guide/runs.md#which-workflow-for-which-job)
  - [Running hb inside a workflow node](guide/runs.md#running-hb-inside-a-workflow-node)
  - [Seeing what is going on](guide/runs.md#seeing-what-is-going-on)
  - [Runs on a private workflow remote](guide/runs.md#runs-on-a-private-workflow-remote)
  - [Host snapshots and recovery](guide/runs.md#host-snapshots-and-recovery)
  - [Checking a run's requirements before starting it](guide/runs.md#checking-a-runs-requirements-before-starting-it)
  - [Free disk before a run](guide/runs.md#free-disk-before-a-run)
  - [Protected code rechecks](guide/runs.md#protected-code-rechecks)
  - [Long run messages and the message file](guide/runs.md#long-run-messages-and-the-message-file)
  - [Starting a run in the background, and waiting for it](guide/runs.md#starting-a-run-in-the-background-and-waiting-for-it)
  - [Provider usage-limit stops](guide/runs.md#provider-usage-limit-stops)
  - [Provider refusals](guide/runs.md#provider-refusals)
  - [Provider credits stops](guide/runs.md#provider-credits-stops)
  - [Continuing a quota-stopped run on another account](guide/runs.md#continuing-a-quota-stopped-run-on-another-account)
  - [Operator stops](guide/runs.md#operator-stops)
  - [Continuing a stopped task run](guide/runs.md#continuing-a-stopped-task-run)
  - [Workflow deliverables](guide/runs.md#workflow-deliverables)
    - [Protected references](guide/runs.md#protected-references)
- [`guide/ui-overview.md`](guide/ui-overview.md): This page describes the Overview of one project or all named projects: Needs you cards, the runs going now and the tasks landed in the last 24 hours.
  - [Failed attempts](guide/ui-overview.md#failed-attempts)
- [`guide/ui-tasks.md`](guide/ui-tasks.md): This page describes the Tasks view at `/p/<project>/tasks`, which opens on the Links layout, its board of stage columns at `/p/<project>/tasks?layout=board`, its list layout and a task's stable address `/p/<project>/task/<id>`.
  - [Links](guide/ui-tasks.md#links)
- [`guide/ui-documents.md`](guide/ui-documents.md): This page describes the read-only, searchable Documents view of the committed Markdown.
- [`guide/ui-decisions.md`](guide/ui-decisions.md): This page describes the read-only Decisions view: what waits for a decision, then each recorded decision in one row.
- [`guide/ui-workflows.md`](guide/ui-workflows.md): This page describes the Workflows view of active and recorded runs, and each run's page.
  - [The Workflows view in hb ui](guide/ui-workflows.md#the-workflows-view-in-hb-ui)
  - [The run detail in hb ui](guide/ui-workflows.md#the-run-detail-in-hb-ui)
- [`guide/ui-metrics.md`](guide/ui-metrics.md): This page describes the read-only Metrics view of `hb metrics` by model cohort (the previous period beside the current one; cross-cohort comparisons as separate, labelled views), read on demand one report at a time.
- [`guide/ui-setup.md`](guide/ui-setup.md): This page describes the read-only Setup view at `/p/<project>/setup` of the release, components, accounts, models, settings and roles, read from local sources only.
- [`guide/ui-improvements.md`](guide/ui-improvements.md): This page describes the Improvements view of the optimisation log, suggestions from runs, lessons on tasks and the delivery retrospective's cadence.
  - [The optimisation log](guide/ui-improvements.md#the-optimisation-log)
- [`guide/ui-manual.md`](guide/ui-manual.md): This page describes the hb ui manual at `/p/<project>/manual`, shipped with hb: what each part of the page means, a glossary, and the quiet "?" links, named "How this works", that lead to it.
- [`guide/ui-signs.md`](guide/ui-signs.md): Every hb ui view can use the same few signs to show that something is moving right now, so a sign always means the same thing. The page frame carries them; each view adopts them in its own change.
- [`guide/ui-not-found.md`](guide/ui-not-found.md): A stale link to a missing run, task, decision, workflow, project or page shows a 404 inside the hb ui frame that names what is missing and links back to its view.
- [`guide/monitor.md`](guide/monitor.md): Several chats can work on one project. Each one needs to learn what happened while it was closed, without taking those updates away from the other chats. The project event feed keeps what happened, and every chat reads it from a bookmark of its own.
  - [Event feed](guide/monitor.md#event-feed)
  - [Pump monitor](guide/monitor.md#pump-monitor)
  - [Waiting from a chat](guide/monitor.md#waiting-from-a-chat)
  - [Optional foreground wake](guide/monitor.md#optional-foreground-wake)
    - [Optional host delivery](guide/monitor.md#optional-host-delivery)
- [`guide/pump-continuous.md`](guide/pump-continuous.md): `hb pump --continuous` is a pump with no cycle limit; this page says how it ends, hands over and is stopped, and what a restart clears.
  - [Hand-over](guide/pump-continuous.md#hand-over)
- [`guide/pump-total.md`](guide/pump-total.md): `hb pump --total N` sets one limit on all the workflows the pump starts; this page says what takes a place, how answers are held and why `--land` refuses it.
- [`guide/app-worktrees.md`](guide/app-worktrees.md): This page says which linked app worktrees `hb brief` and `hb doctor` name as behind the project's default branch, and when they suggest an update.
- [`guide/flow.md`](guide/flow.md): `hb brief` has a `flow` section that says how fast work starts and lands, how many tasks wait at VERIFY, roughly how many days the open work will take, and whether landing is the bottleneck.
  - [Best next moves](guide/flow.md#best-next-moves)
- [`guide/run-memory-tmp.md`](guide/run-memory-tmp.md): Builds and checks write many temporary files. With many runs at once on one machine those writes can make the disk the bottleneck. So on Linux, hb gives every fresh workflow run a temp folder in memory, and the run's steps and checks write their temporary files there instead of on disk.
  - [The folder](guide/run-memory-tmp.md#the-folder)
  - [When a run keeps its usual temp folder](guide/run-memory-tmp.md#when-a-run-keeps-its-usual-temp-folder)
  - [Cleanup](guide/run-memory-tmp.md#cleanup)
  - [Turning it off](guide/run-memory-tmp.md#turning-it-off)
  - [Risks](guide/run-memory-tmp.md#risks)
- [`guide/groom-hold.md`](guide/groom-hold.md): `hb task groom-hold` holds an IDEA or REFINING task from automatic grooming by the pump, `hb deliver` and the brief until its coordinator or PO clears the hold.
  - [The command](guide/groom-hold.md#the-command)
  - [Holding a fast-lane card while you write it](guide/groom-hold.md#holding-a-fast-lane-card-while-you-write-it)
  - [What it shows](guide/groom-hold.md#what-it-shows)
  - [What it skips](guide/groom-hold.md#what-it-skips)
  - [What it leaves alone](guide/groom-hold.md#what-it-leaves-alone)
- [`guide/parallel.md`](guide/parallel.md): This page covers several agents at once, unsafe commands and integrating batches.
  - [Several agents at once](guide/parallel.md#several-agents-at-once)
  - [Unsafe commands](guide/parallel.md#unsafe-commands)
  - [Working in parallel](guide/parallel.md#working-in-parallel)
  - [Integrating several tasks in one batch](guide/parallel.md#integrating-several-tasks-in-one-batch)
  - [Keeping the places full](guide/parallel.md#keeping-the-places-full)
- [`guide/project-shape.md`](guide/project-shape.md): Several agents work on a project at once only when their tasks change different files. The shipped `hb-project-shape` skill gives the rules for that; `hb shape` shows which of this project's own files break them, from evidence hb already keeps. It only reads: it changes no file and files no task.
  - [Finding the files that keep agents apart](guide/project-shape.md#finding-the-files-that-keep-agents-apart)
- [`guide/roles.md`](guide/roles.md): This page covers guards, the coordinator and the role skills, goals and the optimisation log.
  - [Claude Code guard](guide/roles.md#claude-code-guard)
  - [Instructions planted in content](guide/roles.md#instructions-planted-in-content)
  - [The coordinator's duties](guide/roles.md#the-coordinators-duties)
  - [Checking component use](guide/roles.md#checking-component-use)
  - [Roles and the skill of each role](guide/roles.md#roles-and-the-skill-of-each-role)
  - [Skills by situation](guide/roles.md#skills-by-situation)
  - [Goals and goal fit](guide/roles.md#goals-and-goal-fit)
    - [Goal questions and reviews](guide/roles.md#goal-questions-and-reviews)
  - [The optimisation log](guide/roles.md#the-optimisation-log)
  - [Decisions in the Backlog.md browser](guide/roles.md#decisions-in-the-backlogmd-browser)
- [`guide/optimise-review.md`](guide/optimise-review.md): `hb optimise review` measures each due experiment of [the optimisation log](guide/roles.md#the-optimisation-log) from the project's own run records, writes the result on the entry, and turns a newly failed experiment into an action.
- [`guide/retro.md`](guide/retro.md): The read-only `hornbook-retro` workflow, started by hand with `hb run hornbook-retro --as <you>`, writes a delivery retrospective and a list of proposals; `hb pump` also starts it at the `deliveryRetro` cadence in `hornbook.json`.
  - [Running it](guide/retro.md#running-it)
  - [Cadence](guide/retro.md#cadence)
  - [What it reads](guide/retro.md#what-it-reads)
  - [What the counts mean](guide/retro.md#what-the-counts-mean)
  - [The report and the proposals](guide/retro.md#the-report-and-the-proposals)
  - [Filing](guide/retro.md#filing)
  - [What it never does](guide/retro.md#what-it-never-does)
- [`guide/maintain.md`](guide/maintain.md): The read-only `hornbook-maintain` workflow, started by hand with `hb run hornbook-maintain --as <you>`, proposes fixes for what fills the disk and for overdue upkeep, keeps those whose proofs pass and writes `maintenance-report.md`; it changes nothing.
  - [Running it](guide/maintain.md#running-it)
  - [What it reads](guide/maintain.md#what-it-reads)
  - [Proofs and tiers](guide/maintain.md#proofs-and-tiers)
  - [Keeping a folder](guide/maintain.md#keeping-a-folder)
  - [The report](guide/maintain.md#the-report)
  - [What it never does](guide/maintain.md#what-it-never-does)
- [`guide/updating.md`](guide/updating.md): This page covers shared hb updates and active project releases, project name migration, repair of dangling settings or pin links, rollback, and behaviour probes.
  - [Keeping the harness up to date](guide/updating.md#keeping-the-harness-up-to-date)
  - [Rename the built-in workflows](guide/updating.md#rename-the-built-in-workflows)
  - [Upgrading the Claude guards](guide/updating.md#upgrading-the-claude-guards)
  - [Move an existing project to the Hornbook names](guide/updating.md#move-an-existing-project-to-the-hornbook-names)
  - [Restoring a missing rollback payload](guide/updating.md#restoring-a-missing-rollback-payload)
  - [Behaviour probes](guide/updating.md#behaviour-probes)
- [`guide/rehearse-upgrade.md`](guide/rehearse-upgrade.md): To try an upgrade before doing it for real, run it in a throwaway clone of your project with its own Archon home and its own user store. Your operating checkout, your `~/.archon` and your user store are never written, and the whole rehearsal is removed at the end.
- [`guide/uninstall.md`](guide/uninstall.md): This page says how to take Hornbook out of a project again and how to remove it.
  - [Taking it out again](guide/uninstall.md#taking-it-out-again)
    - [Legacy uninstall transcript](guide/uninstall.md#legacy-uninstall-transcript)
  - [Removing it](guide/uninstall.md#removing-it)
- [`guide/run-records.md`](guide/run-records.md): This page says how much disk the project's run records use, as `hb doctor` shows it.
  - [The run records line](guide/run-records.md#the-run-records-line)
  - [The archon.db lines](guide/run-records.md#the-archondb-lines)
  - [In hb doctor --json](guide/run-records.md#in-hb-doctor---json)
  - [Archiving run records](guide/run-records.md#archiving-run-records)
  - [Workflow copies of finished runs](guide/run-records.md#workflow-copies-of-finished-runs)
  - [Old engine folders and programs](guide/run-records.md#old-engine-folders-and-programs)
  - [When the journal blocks work](guide/run-records.md#when-the-journal-blocks-work)
    - [Review a gap without changing history](guide/run-records.md#review-a-gap-without-changing-history)
  - [Inspect the last journal line](guide/run-records.md#inspect-the-last-journal-line)
  - [When a run's release or baseline cannot be found](guide/run-records.md#when-a-runs-release-or-baseline-cannot-be-found)
- [`guide/customising.md`](guide/customising.md): This page covers your own workflows and skills, guards, Archon projects and domain harnesses.
  - [Making it yours](guide/customising.md#making-it-yours)
    - [Your own version of a workflow skill](guide/customising.md#your-own-version-of-a-workflow-skill)
    - [Delegating named files](guide/customising.md#delegating-named-files)
    - [Guards in workflow steps](guide/customising.md#guards-in-workflow-steps)
    - [Archon projects and probes](guide/customising.md#archon-projects-and-probes)
      - [A checkout that replaces a registered clone](guide/customising.md#a-checkout-that-replaces-a-registered-clone)
    - [Archon worktree entries in your Git settings](guide/customising.md#archon-worktree-entries-in-your-git-settings)
    - [Building a domain harness](guide/customising.md#building-a-domain-harness)
    - [Checking a domain harness before tagging](guide/customising.md#checking-a-domain-harness-before-tagging)
      - [Codex hooks from a plugin](guide/customising.md#codex-hooks-from-a-plugin)
    - [Where each setting comes from](guide/customising.md#where-each-setting-comes-from)
    - [Moving a project's own harness into a domain harness](guide/customising.md#moving-a-projects-own-harness-into-a-domain-harness)
    - [Moving more components into an existing domain harness](guide/customising.md#moving-more-components-into-an-existing-domain-harness)
    - [Licences in a release](guide/customising.md#licences-in-a-release)
- [`guide/media-storage.md`](guide/media-storage.md): Work such as video production, audio or image generation produces large files and many attempts at each one. This page says how to store and restore such media with what hb offers today, and how to keep each attempt citable as evidence.
  - [When to use Git LFS or plain Git](guide/media-storage.md#when-to-use-git-lfs-or-plain-git)
  - [Restoring only the media a check needs](guide/media-storage.md#restoring-only-the-media-a-check-needs)
  - [Keeping evidence citable](guide/media-storage.md#keeping-evidence-citable)
  - [Sparse run worktrees](guide/media-storage.md#sparse-run-worktrees)
  - [Artifact store](guide/media-storage.md#artifact-store)
  - [Pruning the store](guide/media-storage.md#pruning-the-store)
- [`guide/models.md`](guide/models.md): This page covers spend limits, choosing the model for each step, Jev mode and learning from runs.
  - [Spend limits](guide/models.md#spend-limits)
  - [Context compaction in steps](guide/models.md#context-compaction-in-steps)
  - [Model classes](guide/models.md#model-classes)
  - [Lean prompts for the strongest class](guide/models.md#lean-prompts-for-the-strongest-class)
  - [Choosing the model for each step](guide/models.md#choosing-the-model-for-each-step)
  - [Jev mode](guide/models.md#jev-mode)
  - [Learning from its own runs](guide/models.md#learning-from-its-own-runs)
    - [The build's record](guide/models.md#the-builds-record)
- [`guide/benchmark.md`](guide/benchmark.md): `hb bench` is one command for a limited, repeatable cost and quality comparison: it compares harness and direct outcomes in resumable batches, with a seeded sample and per-step harness costs.
  - [The command](guide/benchmark.md#the-command)
  - [What it refuses](guide/benchmark.md#what-it-refuses)
  - [What it runs](guide/benchmark.md#what-it-runs)
  - [What the report holds](guide/benchmark.md#what-the-report-holds)
  - [Sampling and what it does not prove](guide/benchmark.md#sampling-and-what-it-does-not-prove)
  - [Cost and time](guide/benchmark.md#cost-and-time)
  - [Isolation and what it leaves behind](guide/benchmark.md#isolation-and-what-it-leaves-behind)
- [`guide/bench-replay.md`](guide/bench-replay.md): `hb bench-replay` chooses the project's own accepted tasks for a replay benchmark with `select`, checks and scores them with `validate` and `grade`, attempts each with the harness and a plain Claude Code session with `run`, and compares the two arms with `report`.
  - [Selecting tasks](guide/bench-replay.md#selecting-tasks)
  - [Grading](guide/bench-replay.md#grading)
  - [Running](guide/bench-replay.md#running)
  - [Report](guide/bench-replay.md#report)
- [`guide/maintainers.md`](guide/maintainers.md): This page is for maintainers of this guide: preparing a local review candidate and building a Bun-compiled hb; `hb task docs refresh` fills the Backlog.md browser copy, not the `hb ui` Documents view.
  - [For maintainers of this guide](guide/maintainers.md#for-maintainers-of-this-guide)
    - [Documents in the Backlog.md browser](guide/maintainers.md#documents-in-the-backlogmd-browser)
    - [Trial driver](guide/maintainers.md#trial-driver)
      - [Recovering from stale source runs](guide/maintainers.md#recovering-from-stale-source-runs)
      - [Delivery lock recovery](guide/maintainers.md#delivery-lock-recovery)
    - [Agent guidance after an update](guide/maintainers.md#agent-guidance-after-an-update)
    - [Yielded commands](guide/maintainers.md#yielded-commands)
  - [Preparing a local review candidate](guide/maintainers.md#preparing-a-local-review-candidate)
    - [Scanning for private material](guide/maintainers.md#scanning-for-private-material)
    - [Making a public copy of main's history](guide/maintainers.md#making-a-public-copy-of-mains-history)
  - [Building a Bun-compiled hb](guide/maintainers.md#building-a-bun-compiled-hb)
    - [Check compiled command dispatch](guide/maintainers.md#check-compiled-command-dispatch)
  - [Contributing and reporting](guide/maintainers.md#contributing-and-reporting)
- [`guide/pump-handled.md`](guide/pump-handled.md): The pump says when a request it named to the coordinator has been handled; this page says which requests get the line, when it is printed and what a restart forgets.
- [`guide/pump-ready-waits.md`](guide/pump-ready-waits.md): `hb pump` names each READY task it leaves unbuilt because a task it depends on is unfinished, so a wait that cannot end is seen and you can decide the order.
  - [The plain line](guide/pump-ready-waits.md#the-plain-line)
  - [The line that asks you to decide](guide/pump-ready-waits.md#the-line-that-asks-you-to-decide)
  - [When nothing is said](guide/pump-ready-waits.md#when-nothing-is-said)
- [`guide/pump-recheck-repair.md`](guide/pump-recheck-repair.md): When the recheck of a repaired task finds a new blocking defect, `hb pump` takes that defect to its repair build without waiting for you. This page says what the pump does, the setting and role it needs, and what still waits for the coordinator.
- [`guide/ui-look.md`](guide/ui-look.md): hb ui's Light and Dark themes have the Chromatic Motion look: soft drifting colour, glass panels and a graded photo behind each view's title. This page says how it looks and moves, where its photos come from, and what stays still.
  - [The look](guide/ui-look.md#the-look)
  - [How busy the computer is](guide/ui-look.md#how-busy-the-computer-is)
  - [How it moves](guide/ui-look.md#how-it-moves)
  - [The photos](guide/ui-look.md#the-photos)
  - [Green](guide/ui-look.md#green)
  - [Readable colours in every theme](guide/ui-look.md#readable-colours-in-every-theme)
- [`guide/ui-sidebar.md`](guide/ui-sidebar.md): In a project's menu, a pulsing dot beside a number shows how much work is in progress. Amber numbers show how many tasks need your attention. Hover over a cue to see what it counts. Screen readers announce the same description.
  - [Fold the menu](guide/ui-sidebar.md#fold-the-menu)
  - [Project name and logo](guide/ui-sidebar.md#project-name-and-logo)
- [`guide/ui-inspect.md`](guide/ui-inspect.md): `hb ui inspect` draws a page of a running hb ui at desktop and phone width in every theme, saves a screenshot of each and lists what is cut off, scrolls sideways, overlaps, is covered or breaks a word.
  - [The command](guide/ui-inspect.md#the-command)
  - [Shots and themes](guide/ui-inspect.md#shots-and-themes)
  - [Rules](guide/ui-inspect.md#rules)
  - [Exit codes](guide/ui-inspect.md#exit-codes)
  - [The browser](guide/ui-inspect.md#the-browser)
- [`guide/soak.md`](guide/soak.md): `hb soak` says whether a release has run enough real work, without trouble, to be offered to other projects; this page names the two channels a release moves through and the seven conditions the command checks.
  - [Two channels](guide/soak.md#two-channels)
  - [The command](guide/soak.md#the-command)
  - [The conditions](guide/soak.md#the-conditions)
- [`guide/cut.md`](guide/cut.md): `hb cut` prints the exact commands and release notes that tag and publish a soaked release, one that has run enough real work here without trouble, listing the tasks delivered since the last published version. It tags, pushes and publishes nothing.
  - [The command](guide/cut.md#the-command)
  - [What it checks](guide/cut.md#what-it-checks)
  - [The notes](guide/cut.md#the-notes)
  - [What it prints](guide/cut.md#what-it-prints)
  - [What it leaves to the coordinator](guide/cut.md#what-it-leaves-to-the-coordinator)
- [`guide/pump-restart.md`](guide/pump-restart.md): When the computer restarts during a first build or a groom, [`hb pump`](guide/parallel.md#keeping-the-places-full) saves the dead run's work, releases the run and starts the same build or groom again by itself.
- [`guide/judge.md`](guide/judge.md): `hb judge calibrate` runs the AI judge on past tasks whose outcome people already recorded and shows how often the judge agrees with them, how often it faults good work and how often it misses flawed work.
  - [The judge](guide/judge.md#the-judge)
  - [The trial](guide/judge.md#the-trial)
  - [How a task counts](guide/judge.md#how-a-task-counts)
  - [Limits and cost](guide/judge.md#limits-and-cost)
- [`guide/startup.md`](guide/startup.md): Startup is off by default. A person can let a project's [continuous pump](guide/pump-continuous.md) resume at the first start of their Linux user manager after a reboot. Linked checkouts share the primary project's entry. Add `--project <folder>` to select another project.
  - [What comes back](guide/startup.md#what-comes-back)
  - [Linux and WSL](guide/startup.md#linux-and-wsl)
- [`guide/protected-claude-review.md`](guide/protected-claude-review.md): This page shows how to run a protected code recheck (`--require-step-boundary`) when the review step is Claude, with a dedicated Anthropic key the reviewer cannot read.
  - [What you need](guide/protected-claude-review.md#what-you-need)
  - [Setup](guide/protected-claude-review.md#setup)
  - [The trust boundary](guide/protected-claude-review.md#the-trust-boundary)
  - [When the key fails](guide/protected-claude-review.md#when-the-key-fails)
  - [Limits](guide/protected-claude-review.md#limits)
  - [Recovery](guide/protected-claude-review.md#recovery)
- [`guide/agent-pool.md`](guide/agent-pool.md): The `agentPool` setting caps how many Claude Code and Codex agents of one project work at once, in all, and by role; this page says how places are taken, queued, reclaimed and recorded.
  - [The setting](guide/agent-pool.md#the-setting)
  - [Roles](guide/agent-pool.md#roles)
  - [What is not pooled](guide/agent-pool.md#what-is-not-pooled)
  - [Where places live](guide/agent-pool.md#where-places-live)
  - [Waiting and reclaiming](guide/agent-pool.md#waiting-and-reclaiming)
  - [The record of each place](guide/agent-pool.md#the-record-of-each-place)
  - [Seeing the waits and what fresh starts cost](guide/agent-pool.md#seeing-the-waits-and-what-fresh-starts-cost)
  - [Claude Code named only in Archon's files](guide/agent-pool.md#claude-code-named-only-in-archons-files)
- [`guide/start-hold.md`](guide/start-hold.md): `hb task start-hold` holds a refined or approved task back from the pump's automatic READY approval and from the automatic choice of the next task to claim, until its coordinator or PO clears the hold or a named other task is finished.
  - [The command](guide/start-hold.md#the-command)
  - [What it shows](guide/start-hold.md#what-it-shows)
  - [What it skips](guide/start-hold.md#what-it-skips)
  - [The advice wait](guide/start-hold.md#the-advice-wait)
  - [What it leaves alone](guide/start-hold.md#what-it-leaves-alone)
- [`guide/pump-economy.md`](guide/pump-economy.md): `hb pump --economy` starts builds, small fixes and grooms by the free places of the project's agent pool instead of fixed build and groom limits; this page says when to use it, how it counts places, what it refuses and how it works with `--land`.
- [`guide/build-split.md`](guide/build-split.md): A role handover or a new role default can leave a task with no actor able to build it. `hb task handover` and `hb task role-default` warn about it at once, and `hb brief` says which ready tasks no one starts and why.
  - [What a build split is](guide/build-split.md#what-a-build-split-is)
  - [The warning lines](guide/build-split.md#the-warning-lines)
  - [What the brief shows](guide/build-split.md#what-the-brief-shows)
  - [The way out](guide/build-split.md#the-way-out)
- [`guide/pump-journal-wait.md`](guide/pump-journal-wait.md): `hb pump` takes no READY task while the project's run journal cannot be read, so a damaged journal leaves no task claimed without a build.
  - [The line](guide/pump-journal-wait.md#the-line)
  - [What to do](guide/pump-journal-wait.md#what-to-do)
  - [What the wait leaves alone](guide/pump-journal-wait.md#what-the-wait-leaves-alone)
  - [Launches wait for provider registration](guide/pump-journal-wait.md#launches-wait-for-provider-registration)
- [`guide/brief-issues.md`](guide/brief-issues.md): `hb brief` has an `issues` section that lists the open issues of the project's GitHub repository that no task covers yet, so an issue someone opens reaches the coordinator at the next brief without anyone passing it on.
- [`guide/redact.md`](guide/redact.md): `hb task redact` removes text that should never have reached the backlog, such as a password, a token or a private address, from every commit of the ledger branch. Each listed string becomes a placeholder, the tasks read exactly as before, and the rewritten ledger replaces the old one on the remote.
  - [The command](guide/redact.md#the-command)
  - [When it refuses](guide/redact.md#when-it-refuses)
  - [After a redaction](guide/redact.md#after-a-redaction)
- [`guide/pump-plugin-refusal.md`](guide/pump-plugin-refusal.md): When every run start is refused because the workflow plugins are not ready, the pump stops, says once what the person must do, and starts again by itself once the check passes; `hb brief` puts that step first.
- [`guide/pump-inventory-retry.md`](guide/pump-inventory-retry.md): When a build the pump claimed from READY is refused once because Archon's run list could not be read, the pump keeps the claim and starts that build again in its next cycle; only a second such refusal of the same start stops its claiming.
- [`guide/acceptance-checks.md`](guide/acceptance-checks.md): `hb acceptance <id>` prints the test commands to run before you accept a delivered task: one per test file its Acceptance Criteria name, for the commit its integration verified, without starting a delivery or running the whole suite.
  - [The command](guide/acceptance-checks.md#the-command)
  - [Output](guide/acceptance-checks.md#output)
  - [Exit codes](guide/acceptance-checks.md#exit-codes)
- [`guide/pump-recording-wait.md`](guide/pump-recording-wait.md): When a build or groom ends, the process that started it records the result while it holds the run's record lock. [`hb pump`](guide/parallel.md#keeping-the-places-full) waits for that recording to finish instead of calling the run blocked, counting a wasted check or releasing it as cut off by a restart.
- [`guide/pump-groom-late-check.md`](guide/pump-groom-late-check.md): A groom the pump starts checks the task once more at the moment it is launched, so a task approved, paused or held in the seconds before costs no groom.
  - [What is checked, and when](guide/pump-groom-late-check.md#what-is-checked-and-when)
  - [The line](guide/pump-groom-late-check.md#the-line)
  - [What it leaves alone](guide/pump-groom-late-check.md#what-it-leaves-alone)
- [`guide/run-no-work.md`](guide/run-no-work.md): A program that starts runs with `hb run <workflow>` passes `--json` and reads `status` to tell a started run from a launch that started nothing, without matching hb's sentences.
  - [The three outcomes](guide/run-no-work.md#the-three-outcomes)
  - [What a program matches](guide/run-no-work.md#what-a-program-matches)
  - [What stays as it is](guide/run-no-work.md#what-stays-as-it-is)
- [`guide/pump-start-result.md`](guide/pump-start-result.md): The pump starts each run with `hb run <workflow> --json` and reads the reply as one of three results, so a program built on the pump tells a run that started nothing from a reply nobody could read without matching hb's sentences.
  - [The three results](guide/pump-start-result.md#the-three-results)
  - [What a program matches](guide/pump-start-result.md#what-a-program-matches)
  - [What the pump does with each](guide/pump-start-result.md#what-the-pump-does-with-each)
- [`guide/groom-declines.md`](guide/groom-declines.md): When a product owner declines a groomed version of a task, the next groom's drafter is given the decline words as a binding instruction, and the groom's reviewers check the new draft against them.
  - [Which declines count](guide/groom-declines.md#which-declines-count)
  - [What the groom does with them](guide/groom-declines.md#what-the-groom-does-with-them)
  - [What it leaves alone](guide/groom-declines.md#what-it-leaves-alone)
- [`guide/agent-pool-continue.md`](guide/agent-pool-continue.md): With `agentPool.continue`, a pooled Codex agent can pick up another run's recent, short conversation of the same workflow step, so the earlier text is read at the provider's cached price instead of the full price a fresh start pays.
  - [The setting](guide/agent-pool-continue.md#the-setting)
  - [How a conversation is carried](guide/agent-pool-continue.md#how-a-conversation-is-carried)
  - [What the wrapper changes](guide/agent-pool-continue.md#what-the-wrapper-changes)
  - [The record of each place](guide/agent-pool-continue.md#the-record-of-each-place)
  - [Providers in this project's profiles](guide/agent-pool-continue.md#providers-in-this-projects-profiles)
  - [Seeing whether carrying pays](guide/agent-pool-continue.md#seeing-whether-carrying-pays)
- [`guide/pump-detach.md`](guide/pump-detach.md): `hb pump --detach` starts the pump so that it keeps running after the chat or terminal that started it ends; this page says how to start it, where its output goes, how to see its state and how to stop it.
  - [A pump keeps the priority of the session that starts it](guide/pump-detach.md#a-pump-keeps-the-priority-of-the-session-that-starts-it)
  - [A pump restarted from systemd keeps the person's PATH and keys](guide/pump-detach.md#a-pump-restarted-from-systemd-keeps-the-persons-path-and-keys)
- [`guide/live-sessions.md`](guide/live-sessions.md): `hb start --as <actor>` and `hb brief --as <actor>` tell a chat when another live agent chat on the same project already acts as the same actor, so the person can choose which chat goes on before either writes anything.
  - [What is shown](guide/live-sessions.md#what-is-shown)
  - [Where it comes from](guide/live-sessions.md#where-it-comes-from)
  - [What is left out](guide/live-sessions.md#what-is-left-out)
  - [Handing over](guide/live-sessions.md#handing-over)
- [`guide/pump-resume-answered.md`](guide/pump-resume-answered.md): When a build of a task stopped to ask the coordinator something and failed, and the PO has since recorded an answer for every item it asked, [`hb pump`](guide/parallel.md#keeping-the-places-full) continues that build by itself, as the same run, once, as it does for a build that paused to ask.
- [`guide/replay.md`](guide/replay.md): `hb replay` checks, without calling any model or service, whether a release would judge this project's recent runs the way they were judged; this page gives its options and what it compares.
- [`guide/jev-advice.md`](guide/jev-advice.md): With Jev mode on, a `hornbook-task` builder can ask Jev whether each acceptance criterion is met, and a reviewer can ask whether a blocker it is about to report is real; this page says what is asked, what is sent, where each request is recorded and how `hb metrics` counts it.
- [`guide/test-coverage.md`](guide/test-coverage.md): Once a UTC day one landing check also measures how much of each hb module the tests ran, and `hb brief` shows the totals and the least covered modules in a `test coverage` section, so a person sees where tests are missing without running anything.
- [`guide/landing-privacy.md`](guide/landing-privacy.md): A landing can stop work that would publish a private e-mail address, a home-folder path or the machine's name. This page says how a project turns the check on, what it stops and what to do next.
- [`guide/operational-workflows.md`](guide/operational-workflows.md): A procedure the coordinator keeps repeating by hand, such as a staging release, can become a workflow of the project's own: hb runs it step by step, records each run and shows it in hb ui. This page builds one bash-only example.
  - [When a procedure is worth a workflow](guide/operational-workflows.md#when-a-procedure-is-worth-a-workflow)
  - [A worked example: a staging release](guide/operational-workflows.md#a-worked-example-a-staging-release)
  - [Machine paths and secrets stay out of the repository](guide/operational-workflows.md#machine-paths-and-secrets-stay-out-of-the-repository)
  - [Installing it](guide/operational-workflows.md#installing-it)
  - [Running it and what hb records](guide/operational-workflows.md#running-it-and-what-hb-records)
  - [What hb ui shows](guide/operational-workflows.md#what-hb-ui-shows)
  - [With the pump and hb lane](guide/operational-workflows.md#with-the-pump-and-hb-lane)
  - [The full workflow format](guide/operational-workflows.md#the-full-workflow-format)
- [`guide/measuring.md`](guide/measuring.md): This page covers measuring delivery: what each rule and skill is worth, run counts, model cohorts, token and USD usage, task flow, run interruptions, delivery quality, before-and-after comparisons, check and step time, component use and profiling a task.
  - [Measuring what each rule and skill is worth](guide/measuring.md#measuring-what-each-rule-and-skill-is-worth)
  - [Comparing local run counts](guide/measuring.md#comparing-local-run-counts)
  - [Model cohorts and cross-cohort views](guide/measuring.md#model-cohorts-and-cross-cohort-views)
  - [Comparing token and USD usage](guide/measuring.md#comparing-token-and-usd-usage)
  - [Measuring task flow from ledger history](guide/measuring.md#measuring-task-flow-from-ledger-history)
  - [Run interruptions and time lost](guide/measuring.md#run-interruptions-and-time-lost)
  - [Delivery quality from recorded builds and reviews](guide/measuring.md#delivery-quality-from-recorded-builds-and-reviews)
  - [Comparing before and after a recorded change](guide/measuring.md#comparing-before-and-after-a-recorded-change)
  - [Time spent on checks and workflow steps](guide/measuring.md#time-spent-on-checks-and-workflow-steps)
  - [Tool and harness component use](guide/measuring.md#tool-and-harness-component-use)
  - [Profiling a task](guide/measuring.md#profiling-a-task)
- [`guide/doctor-new-warnings.md`](guide/doctor-new-warnings.md): This page says how `hb doctor` tells the warnings that appeared since its last check from the ones already known.
  - [The summary line and the (new) mark](guide/doctor-new-warnings.md#the-summary-line-and-the-new-mark)
  - [Comparison by subject](guide/doctor-new-warnings.md#comparison-by-subject)
  - [When the record is written](guide/doctor-new-warnings.md#when-the-record-is-written)
  - [The warningsSince field](guide/doctor-new-warnings.md#the-warningssince-field)

## Subscription quota

`hb brief` and `hb doctor` read the quota each subscription account exposes locally, with no network call: Codex's `rate_limits` in its session files, and Claude Code's usage-limit report in the config folder the runs use. Each account gets one row with its used percent, remaining share, window, reset and the time the reading was seen (`, seen <time>`), both in ISO form, or `unknown` when no readable record exists. A Claude usage-limit report stops counting once a later normal Claude reply (an assistant line that is no API error) appears in the same config folder: the account then reads `unknown`, so a person who signed in again is not held until the old reset. Both warn at 80% used and more strongly at 95% used or when a limit is reached. A reading expires once its reset time passes and is ignored when older than seven days. `hb pump` starts at most one new run of a workflow whose mapped steps use an account at or above 80% used, and none at or above 95% or at a reached limit, until the reset; it names the account, the reading and the reset once and records the readings as `quota.json` in the project's state folder. `hb pump --profile <id>` reads the quota in that profile's own Claude config folder or Codex home and paces each workflow the profile runs by that profile's accounts (an API-key Claude route paces on no Claude subscription reading); a pump without `--profile` reads the default folders as before. DeepSeek steps and ambient-key model sets such as `work-claude` never pace on a Claude subscription reading.

On a release with provider profiles, `hb brief` and `hb doctor` also show which approved profiles are ready, in text and in a `profiles` key of the JSON (absent on a release without profiles, or with no active release, whose output is unchanged). They first verify the active release and its compiled roster, and when that fails they say `Provider profiles: unavailable (<reason>)` and run no probe. Otherwise they list the allowed profile ids in order, the first being the default, and for each profile's account route (Claude config folder or `work-claude` API key variable, Codex home, keyed or keyless Pi vendor, DeepSeek) one of three states: `ready`, `unavailable` (a confirmed sign-out, an unusable folder or a required key variable that is not set) or `unknown` (a probe that timed out, is missing, fails or prints nothing readable). Each probe is one bounded local read (`claude auth status`, `codex login status`, `pi --version`, five seconds at most) that never signs in, starts an AI run or asks a vendor for a quota; a key variable that is set shows configuration only, and no credential value is printed. Each route also shows the latest valid reset time of the newest complete quota stop (DH-1172) recorded for the same provider and account route, including a run that is still paused and has no verdict line, or `reset unknown`.

## What it does not promise

- **Tamper-evident, not tamper-proof.** Agents can edit files, so the harness detects and reports changes to its records but cannot prevent them. Names such as `--as claude:me` are declared by whoever runs the command.
- **Workflows never approve for you.** Archon cannot tell who clicked a button, so approvals come from you directly.
- **Supported platforms are `win32-x64`, `linux-x64` and `darwin-arm64`, and macOS (`darwin-arm64`) is supported but unverified: reported by hosted CI, not gating, known failures listed.** These are the platforms the pinned tools (Archon, RTK and Pi, an optional pinned tool a project turns on with `components.pi.enabled`; see [getting started](guide/getting-started.md#install-and-initialise)) have a download for. Windows and Linux x64 have been tested; on `darwin-arm64` the suite has run once, on the hosted macOS runner, with 54 failed and 2 cancelled tests listed in the [macOS failure list](investigations/dh-2432-macos-failures.md). On any other platform (`darwin-x64`, `linux-arm64`, `win32-arm64`) `hb init` refuses before it writes `hornbook.json` or adds a remote, giving the list in its error; `hb apply` refuses after the build and before the release is activated (the build has already written `hornbook.lock.json`, `.hornbook/.gitignore` and the build folder); `hb doctor` prints a platform line, warns and gives one next step in place of the `hb tools` steps. On a supported platform, successful `hb init` prints the list on stderr and includes it as `platforms` in its JSON result. Each refusal names this platform, the list and the options: use a machine, VM or container of a supported platform (for example a linux/amd64 container), or ask for the platform to be pinned. The [support matrix](capabilities.md#supported-platforms) has the evidence per platform. One known Windows gap: when an installed workflow’s Claude prompt step declares an active release plugin, the plugin preflight searches the run’s step PATH. It cannot start the npm-installed `claude.cmd` shim and refuses before any model call; the [support matrix](capabilities.md#support-matrix) has the row and the [DH-951 evidence](evidence.md#dh-951-windows-npm-installed-claudecmd-in-the-plugin-preflight) has the probe.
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
