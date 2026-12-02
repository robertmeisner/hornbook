> [!NOTE]
> **For AI agents:** read [AGENTS.md](AGENTS.md), the [operating reference](docs/readme-reference.md), the [guide](docs/guide.md) and the [hb-guide skill source](docs/agent-guide.md) before you act. Those documents carry the exact commands and rules; this page is written for people.

<p align="center">
  <img src="docs/assets/logo.png" alt="Hornbook hb monogram inspired by a handled hornbook" width="96">
  <br>
  <img src="docs/assets/hero.png" alt="The Hornbook monogram and wordmark above one brass ribbon that joins six stations in order: groom, build, review, integrate, verify and accept" width="740">
</p>
<p align="center"><em>The full route a task takes, from grooming to the owner's acceptance. “Integrate” means preparing the candidate; it lands only after verification.</em></p>

# Hornbook

[![ci](https://github.com/robertmeisner/hornbook/actions/workflows/ci.yml/badge.svg)](https://github.com/robertmeisner/hornbook/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![tests](https://img.shields.io/badge/tests-npm%20test-brightgreen)](docs/testing.md)
<!-- TODO: a release badge once this repository is public. -->

Hornbook lets a software team hand work to AI coding agents and still trust what lands. It installs one shared, versioned way of working into your project: each change starts as a small task with clear acceptance criteria, an agent builds it, an independent reviewer checks it, your project's own checks decide whether it can land, and a person accepts the result. Every decision is recorded in Git, so anyone can see later what happened and why.

**Who it helps.** Developers and teams who already use Claude Code, Codex or Pi and want their agents to deliver changes they can rely on; product owners who approve what gets built and accept what is delivered without following every command; and maintainers who want spend limits and a record of every run.

**What you get.**

- A backlog in your own repository, on the `hb/backlog` Git branch, with every approval, review and acceptance recorded.
- `hb ui` opens one read-only page for your named projects:
  - land on the Overview (`/p/<project>/overview`, or `/overview` for All projects) with Needs you cards, the runs going now and the tasks landed today
  - open the selected project's backlog and a Needs you section that shows a person only what waits on a person (one plain sentence per waiting task, naming whom it waits on and what is asked; a Waiting on agents section lists the agents' queue apart with its oldest wait; each stage group shows 8 tasks and folds the rest, and the ledger revision sits in a toggle)
  - list every task by stage with why it waits in the Tasks view at `/p/<project>/tasks`, where a task's stable link such as `/p/<project>/task/<id>` opens its detail (description, open questions in full, criteria, open findings and history, the task text shown as formatted Markdown) beside the list
  - see every task as a compact card in a column for its stage on the Board at `/p/<project>/board` (a Needs you column first, then a With agents column, each column showing 8 cards and folding the rest, Done newest-created first)
  - see how tasks connect in the Connections view at `/p/<project>/connections` (each task in its stage column with its condition and run state, and arrows for parent, dependency and related links; open tasks by default, `?show=all` adds done and closed ones, `?focus=<id>` narrows it, and a task's detail links to its own; drag or swipe to pan, the wheel or a pinch to zoom, Fit to restore the view, and click a task to highlight it and its links while the rest fade)
  - a Workflows view with one table of the project's active and recorded runs (task, workflow, round and step, elapsed time, a verdict chip, tokens and cost),
  - for the run you open a one-line summary of what it is for and where it stands (`Build of DH-1308: passed · round 2 · 7 of 10 steps done`)
  - then its step graph first, with a panel of step timing bars beside it and the table below, the graph drawn left to right with one-line step cards (duration, cost and a short sentence on what kind of step it is and why it was skipped or stopped on hover and in its details, bookkeeping script steps hidden behind `Show all steps`; parallel steps in one column, rounds grouped with a result chip, `1 blocker`, `N blockers` or `approved`, once the run has a recorded artifacts folder, a round that did not run folded to one line, loops with each pass, gates with a shield, the step that failed or waits highlighted with its reason)
  - read the project's committed Markdown in a searchable, read-only Documents view at `/p/<project>/docs` (the commit it was read from and each document's stable link sit in a closed toggle under a one-line purpose)
  - see the Improvements view (the optimisation log as one card per experiment in plain words, folded after 8 cards: what we changed, why, the before → after pass rate and median wall time taken from evidence written as `pass rate a% -> b%` and `median wall time a min -> b min`, the decision as keep, drop or still measuring, the next check date and the evidence folded; then Suggestions from runs and Lessons on tasks cards side by side, all read-only data)
  - see the read-only Metrics view of `hb metrics` by model cohort (its stable link and period notes in a closed toggle under a one-line purpose), opening with a dashboard for one cohort (headline tiles, a build-time chart against the previous period with releases marked, the slowest build steps and a frontier model comparison) and a Period selector for the last 7, 14 or 30 days, with the previous period beside the current one and the cross-cohort comparisons as separate, labelled views (it reads its default report in the background from page start, shows a refreshing "being computed" notice until a report is ready, and cuts each table to 5 rows with a link to the whole table)
  - see the read-only Setup view at `/p/<project>/setup` (the active release and its builder, each component's pin beside its doctor state and hooks, provider accounts and keys shown only as present or missing, the step model mapping and settings with their sources, and the roles and delegations, each part linked to its guide section)
  - read the recorded decisions, approvals and answers on a read-only Decisions page (decisions are still made in the chat)
  - open a run's page for its steps with bound and reported models and efforts, its tools and hooks, its searchable log and its artifacts, all read-only and never copied,
  - one link to Archon's console for controls, which starts the console on its first click and ends it when the page stops; a `Backlog board` link beside it starts the Backlog.md board on a scratch copy of the pinned ledger the same way.
  - The backlog refreshes when you restart it and Workflows each time you reload it; a value Hornbook never recorded is named, not filled in. It never changes a task, claim or ledger.
- Ready-made workflows that refine a task, build it, review it, merge a conflicting integration branch into it and land it, with checks between the steps.
- A choice of model for each step, and spend limits per run, per step and per day.
- Workflow steps compact their context at about 200,000 tokens, so `hb run` sets `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=20` for the steps it starts; you can set your own percentage in the environment before `hb run`, and runs started outside `hb run` are not covered. See [context compaction in steps](docs/guide/models.md#context-compaction-in-steps).
- Several prepared provider accounts in one release: an optional `providerProfiles` policy validates and compiles each approved account and model profile into its own verified variant, and a fresh run selects one with `--profile <id>` on `hb run`, `hb deliver` or `hb pump` (the first allowed profile when omitted) and is checked and continued on that account; give the option on each invocation whose fresh runs need a non-default profile. See [provider profiles](docs/guide/models.md).
- `hb metrics` keeps results comparable: every measure is reported per model cohort (the provider, model, class and effort of each AI step the run's release maps) and never pooled across cohorts, and `hb metrics --view effort-ladder|class-ladder|provider --step <workflow>.<step>` sets cohorts side by side on purpose, labelled as a cross-cohort comparison (for example `hb metrics --view effort-ladder --step hornbook-task.review --model claude/claude-opus-5-5`). See [model cohorts](docs/guide/runs.md#model-cohorts-and-cross-cohort-views).
- `hb metrics` compares delivery between periods: run counts, interruptions and time lost, lead and cycle time, time by stage, waits on a person's decision, work in progress and throughput, token and USD usage by task, step and model, the time spent on checks, test files, slot waits, reruns and workflow steps, and the tools and harness components each workflow step used. See [measuring task flow](docs/guide/runs.md#measuring-task-flow-from-ledger-history), [comparing local run counts](docs/guide/runs.md#comparing-local-run-counts) and [time on checks and steps](docs/guide/runs.md#time-spent-on-checks-and-workflow-steps) and [tool and harness component use](docs/guide/runs.md#tool-and-harness-component-use). It also reports delivery quality: first-pass build rate and review rounds, rechecks and review findings by disposition, owner rejections and returned work, and failed lane checks. See [measuring task flow](docs/guide/runs.md#measuring-task-flow-from-ledger-history), [delivery quality](docs/guide/runs.md#delivery-quality-from-recorded-builds-and-reviews) and [comparing local run counts](docs/guide/runs.md#comparing-local-run-counts). With `--change release:<ID>`, `optimisation:O<n>` or `date:<UTC date>` it compares the days before and after a recorded change, as [comparing before and after a recorded change](docs/guide/runs.md#comparing-before-and-after-a-recorded-change) describes. For one task, `hb profile <task>` shows its timeline end to end: each stage stay's working, waiting and person-wait time, each run step's wall time, tokens, USD, checks and tool-call time by kind, with missing evidence named, and `--since <date>` gives per-stage medians over tasks first done since then. See [profiling a task](docs/guide/runs.md#profiling-a-task).
- `hb brief` and `hb doctor` show each subscription account's quota used, remaining share and reset, warn at 80% and 95% used, and `hb pump` paces new runs to last until the reset. See [subscription quota](docs/guide.md#subscription-quota).
- With provider profiles, `hb brief` and `hb doctor` also show which approved profiles are ready (ready, unavailable or unknown, from bounded local checks that never sign in or start a run) and when a route that reached its limit is expected back. `hb runs report` adds a table by recorded profile, and `docs/costs-profiles.md` can hold cost by release and profile. See [provider profiles](docs/guide/models.md).
- `hb brief` and `hb report` show the open integration lane with its stage, each refused landing with its code, and how long each of them and each run waiting to be recorded has waited for the coordinator. See [runs](docs/guide/runs.md).
- `hb watch --as <you>` waits until something new needs the coordinator (an ended run, a decision wait, a lane stage change or a refused landing), prints it as a `NEEDS COORDINATOR:` line and exits, so a host that wakes on a finished background command wakes the coordinator. See [runs](docs/guide/runs.md).
- One command, `hb`, to set it up, run the work and keep the harness up to date.

## How work moves

![Task stages from top to bottom: IDEA, REFINING, READY, IMPLEMENTING, REVIEW, VERIFY, ACCEPTANCE and DONE, with the full route and the fast lane side by side where they differ](docs/assets/readme-workflow.svg)

<p align="center"><em>Every task passes the same eight stages. The full route and the fast lane differ only in REFINING and REVIEW, and both need the product owner's approval into READY.</em></p>

Most tasks take the **full route**: in REFINING an agent drafts the task, two independent reviewers grill the draft (a small task gets one combined grill, a single reviewer that does both reviews), and the product owner approves it into READY. The **fast lane** is for eligible small fixes within the project's limits: the coordinator or product owner records the fast-lane selection in place of the full groom and its grills, and the same product owner approval moves the task to READY. On both routes the claimant builds the change and an independent reviewer checks it; a fast-lane change also needs the coordinator's or product owner's attestation of the reviewed diff before it lands. The coordinator or product owner then verifies and lands the checked change, alone or in a batch checked as one combined candidate, and the owner decides whether to accept it. A bug fix starts with a test that reproduces the bug. When a build needs a decision, it pauses in place: the coordinator records the answer with the product owner's authority, and the same run continues, so a decision never restarts the work.

## How it fits together

![The builder produces a versioned release, the release ships the workflows, and the workflows read task and receipt records from the hb/backlog Git ledger](docs/assets/readme-architecture.svg)

<p align="center"><em>The Hornbook builder makes a versioned release for your project; its workflows read and record tasks and decisions in the project's Git ledger.</em></p>

Archon runs the individual workflow steps; Hornbook supplies the releases, task records and gates around those runs. A project keeps using its active release until its coordinator chooses to upgrade. After a release, `hb run` and `hb deliver` bring a claimed task branch to the active release themselves when the merge is clean; a conflict stops with the conflicting files named, and `hb pump`'s failed-start refresh remains the fallback ([Keeping the harness up to date](docs/guide/updating.md#keeping-the-harness-up-to-date)).

When a subscription reaches its provider usage limit and Archon pauses or fails a run for it, Hornbook records one `quotaStop` entry per occurrence in the host journal and in `run-record.json` (`quotaStops`), from Archon's typed events only and apart from the run verdict ([Provider usage-limit stops](docs/guide/runs.md#provider-usage-limit-stops)). A team that sets `failover: true` in its provider roster can continue a run that failed that way on the next allowed account of the same class: hb holds the stopped run in custody (nothing continues, adopts or settles it), delivers its saved work, and starts a fresh run under the original claim, showing which run picked it up. A paused or resumable run keeps its own recovery ([Continuing a quota-stopped run](docs/guide/runs.md#continuing-a-quota-stopped-run-on-another-account)).

## Quickstart

You need:

- Node.js 22 or newer and Git; on Windows, use Git Bash.
- Supported platforms: `win32-x64` (Windows) and `linux-x64` (Linux), tested, and `darwin-arm64` (macOS), unverified. See the [support matrix](docs/capabilities.md#supported-platforms).
- A coding tool such as Claude Code or Codex, installed, signed in and trusted for your project, or Pi with a provider API key.
- An existing Git project with at least one commit and a test command.
- Approval for model spend: model usage can cost money, so review the default limits before a paid run.

From the parent directory of your project, clone Hornbook locally and use its CLI. Replace the clone URL and actor with your own. This setup does not run an AI workflow.

To keep this project's builder on a specific version and update it by tag, see [A clone of hb for one project](docs/guide/getting-started.md#a-clone-of-hb-for-one-project). Running the clone by path is its own kind of install: `hb doctor` reports it as this project's own clone, still warns about a different `hb` on PATH but gives it no global-install step, and when the clone is older than the release's builder the refusal says to fetch tags in the clone and check out that builder's version tag (or a newer one) there.

```sh
git clone <hornbook-url> hornbook
cd your-project
node ../hornbook/bin/hb.mjs init --local-remote --as codex:builder
# Review checks and modelSet in hornbook.json.
# Check who can access origin's push destinations before applying.
node ../hornbook/bin/hb.mjs apply --as codex:builder
node ../hornbook/bin/hb.mjs start --as codex:builder
node ../hornbook/bin/hb.mjs doctor
```

Before `apply`, review the checks Hornbook found and the model choices (`modelSet`) in `hornbook.json`, and check who can access your Git remote: the backlog ledger and task branches are pushed there. `--local-remote` creates a local remote for trying Hornbook out, so use it only when the project has no remote yet. [Getting started](docs/guide/getting-started.md) covers existing projects, installation choices and accounts.

Then choose a workflow with [which workflow for which job](docs/guide/runs.md#which-workflow-for-which-job), and see what each one does in the [workflow reference](docs/workflows.md).

If Hornbook makes your project delivery faster, give the repo a star: it helps other teams find it.

## Learn more

- [The guide](docs/guide.md) — how to set up, run, review and land work, topic by topic.
- [The operating reference](docs/readme-reference.md#operating-guidance) — exact setup, checks, limits, model, backlog and maintenance instructions.
- [What the harness is and where work goes](docs/guide/overview.md).
- [Capabilities](docs/capabilities.md) — what works, what is blocked, and the support matrix.
- [Token and USD usage](docs/guide/runs.md#comparing-token-and-usd-usage) — the `hb metrics` cost example, with its units, attribution, record gaps and stopped-run lower bounds.
- [Moving a project's own harness into a domain harness](docs/guide/customising.md#moving-a-projects-own-harness-into-a-domain-harness) — `hb extract` and the route that lets other projects reuse what this one added.
- [AGENTS.md](AGENTS.md) — this repository's rules for anyone working here.
