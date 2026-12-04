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
- `hb ui` opens one read-only page for your named projects (each view has its own guide page, linked below; the page as a whole: [Seeing what is going on](docs/guide/runs.md#seeing-what-is-going-on)):
  - land on the Overview (`/p/<project>/overview`, or `/overview` for All projects): a figures row per project, Needs you cards, runs now, tasks landed today (8 shown) and each project's six-week Trend ([Overview guide page](docs/guide/ui-overview.md))
  - see every task as a compact card in a column for its stage in the Tasks view at `/p/<project>/tasks`, after a Needs you and a With agents column; Done shows its newest 8, `?done=all` all of them ([Tasks guide page](docs/guide/ui-tasks.md))
  - open a task's detail beside the board (above it at 1100 pixels or less) from a card or its stable link `/p/<project>/task/<id>`, with its card marked on the board; it leads with chips and a facts row and folds long text
  - switch the Tasks view between Board and List (tasks by stage, each with its condition and why it waits); the address (`?task=<id>&layout=list&done=all`) keeps what you see, for a link to share
  - on a phone, open the sidebar with its menu button and see the Tasks board one stage at a time, opening on the selected task's stage (else the first that holds a task); on a wider window the stages scroll sideways in their own box
  - see how tasks connect with the Tasks view's Links switch (`?links=1`): parent, dependency and related links; pan, zoom, a click highlights the whole path and the finished tasks on its path ([Tasks guide page](docs/guide/ui-tasks.md#links))
  - follow runs in the Workflows view: active and recorded runs filtered by task, workflow and verdict, each run's step graph, models, tools, log and artifacts, and every installed workflow drawn ([Workflows guide page](docs/guide/ui-workflows.md))
  - read the project's committed Markdown in a searchable, read-only Documents view at `/p/<project>/docs` ([Documents guide page](docs/guide/ui-documents.md))
  - see the optimisation log in the Improvements view, counts, then rows by decision with before and after numbers that open to the full card, then suggestions, lessons and the retrospective cadence ([Improvements guide page](docs/guide/ui-improvements.md))
  - see the read-only Metrics view of `hb metrics`: five questions for one model cohort, each tile with a six-week trend line and release ticks, a dated build-time chart, tables folded ([Metrics guide page](docs/guide/ui-metrics.md))
  - see the read-only Setup view at `/p/<project>/setup`: the release, component pins with each one's purpose and effect, provider keys as present or missing, step models, settings and roles ([Setup guide page](docs/guide/ui-setup.md))
  - read the project's recorded decisions on a read-only Decisions page; approvals and acceptances stay on each task's page (decisions are still made in the chat) ([Decisions guide page](docs/guide/ui-decisions.md))
  - learn what each part of the page means in the Manual at `/p/<project>/manual`, linked from Help and the sidebar footer: it ships with hb, explains views panel by panel and has a glossary ([Manual guide page](docs/guide/ui-manual.md))
  - one link to Archon's console for controls, started on its first click and ended when the page stops, and a `Backlog board` link that starts the Backlog.md board the same way
  - The backlog follows the ledger within a minute and Workflows each time you reload it; a value Hornbook never recorded is named, not filled in. It never changes a task, claim or ledger.
  - A running page shows a newer-release banner with the restart command when a newer release is active, and open pages reload by themselves after the restart.
- Ready-made workflows that refine a task, build it, review it, merge a conflicting integration branch into it and land it, with checks between the steps.
- A choice of model for each step, and spend limits per run, per step and per day.
- Workflow steps compact their context at about 200,000 tokens, so `hb run` sets `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=20` for the steps it starts; you can set your own percentage in the environment before `hb run`, and runs started outside `hb run` are not covered. See [context compaction in steps](docs/guide/models.md#context-compaction-in-steps).
- Several prepared provider accounts in one release: an optional `providerProfiles` policy validates and compiles each approved account and model profile into its own verified variant, and a fresh run selects one with `--profile <id>` on `hb run`, `hb deliver` or `hb pump` (the first allowed profile when omitted) and is checked and continued on that account; give the option on each invocation whose fresh runs need a non-default profile. See [provider profiles](docs/guide/models.md).
- `hb metrics` keeps results comparable: every measure is reported per model cohort (the provider, model, class and effort of each AI step the run's release maps) and never pooled across cohorts, and `hb metrics --view effort-ladder|class-ladder|provider --step <workflow>.<step>` sets cohorts side by side on purpose, labelled as a cross-cohort comparison (for example `hb metrics --view effort-ladder --step hornbook-task.review --model claude/claude-opus-5-5`). See [model cohorts](docs/guide/runs.md#model-cohorts-and-cross-cohort-views).
- `hb metrics` compares delivery between periods: run counts, interruptions and time lost, lead and cycle time, time by stage, waits on a person's decision, work in progress and throughput, token and USD usage by task, step and model, the time spent on checks, test files, slot waits, reruns and workflow steps, and the tools and harness components each workflow step used. See [measuring task flow](docs/guide/runs.md#measuring-task-flow-from-ledger-history), [comparing local run counts](docs/guide/runs.md#comparing-local-run-counts) and [time on checks and steps](docs/guide/runs.md#time-spent-on-checks-and-workflow-steps) and [tool and harness component use](docs/guide/runs.md#tool-and-harness-component-use). It also reports delivery quality: first-pass build rate and review rounds, rechecks and review findings by disposition, the share of each reviewer step's findings not acted on beside a 0.1 target, owner rejections and returned work, and failed lane checks. See [measuring task flow](docs/guide/runs.md#measuring-task-flow-from-ledger-history), [delivery quality](docs/guide/runs.md#delivery-quality-from-recorded-builds-and-reviews) and [comparing local run counts](docs/guide/runs.md#comparing-local-run-counts). With `--change release:<ID>`, `optimisation:O<n>` or `date:<UTC date>` it compares the days before and after a recorded change, as [comparing before and after a recorded change](docs/guide/runs.md#comparing-before-and-after-a-recorded-change) describes. For one task, `hb profile <task>` shows its timeline end to end: each stage stay's working, waiting and person-wait time, each run step's wall time, tokens, USD, checks and tool-call time by kind, with missing evidence named, and `--since <date>` gives per-stage medians over tasks first done since then. See [profiling a task](docs/guide/runs.md#profiling-a-task). `hb report --flow --per-task` shows every task's minutes in each stage and its person-decision wait in one table, so the slow stage stands out. See [measuring task flow](docs/guide/runs.md#measuring-task-flow-from-ledger-history).
- `hb brief` and `hb doctor` show each subscription account's quota used, remaining share and reset, warn at 80% and 95% used, and `hb pump` paces new runs to last until the reset. See [subscription quota](docs/guide.md#subscription-quota).
- A loaded machine is named: `hb doctor` warns when the 15-minute load average is above the core count while a run is running or paused (counted from the saved run listings), and a failed `hb lane check` line or `hb integrate` check-failed refusal ends with the load the check ran under (`at load 47.3`). See [checks](docs/guide/checks.md).
- With provider profiles, `hb brief` and `hb doctor` also show which approved profiles are ready (ready, unavailable or unknown, from bounded local checks that never sign in or start a run) and when a route that reached its limit is expected back. `hb runs report` adds a table by recorded profile, and `docs/costs-profiles.md` can hold cost by release and profile. See [provider profiles](docs/guide/models.md).
- `hb run hornbook-retro --as <you>` writes a read-only delivery retrospective of the last seven days against the seven before: what was delivered, what was not and why, time and money, and a list of optimisation, task and hb bug proposals for the coordinator to decide; `hb pump` starts it every 72 hours, 10 accepted tasks or 10 landed lanes, set by `deliveryRetro` in `hornbook.json`. `hb retro <run-id>` lists the proposals and `hb retro <run-id> --file <n> --as <you>` files a task or bug proposal as an idea task; it never publishes. See [delivery retrospective](docs/guide/retro.md).
- `hb brief` counts the optimisation log's active entries and those overdue for a re-test or archive (`optimisation: <n> active, <k> overdue for a re-test or archive`), so stale entries show at every session start. See [the optimisation log](docs/guide/roles.md#the-optimisation-log).
- `hb brief` and `hb report` show the open integration lane with its stage, each refused landing with its code, and how long each of them and each run waiting to be recorded has waited for the coordinator. See [runs](docs/guide/runs.md).
- `hb watch --as <you>` waits until something new needs the coordinator (an ended run, a decision wait, a lane stage change or a refused landing), prints it as a `NEEDS COORDINATOR:` line and exits, so a host that wakes on a finished background command wakes the coordinator. `hb watch --all --as <you>` instead waits on every run in flight, prints one `CHANGED:` line per run state change with its next command, and exits when no run is running, pending or paused. See [runs](docs/guide/runs.md).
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
