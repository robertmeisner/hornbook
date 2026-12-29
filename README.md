<img src="docs/assets/logo.png" alt="Hornbook hb monogram inspired by a handled hornbook" width="96" align="right">

# Hornbook

[![ci](https://github.com/robertmeisner/hornbook/actions/workflows/ci.yml/badge.svg)](https://github.com/robertmeisner/hornbook/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![tests](https://img.shields.io/badge/tests-npm%20test-brightgreen)](docs/testing.md)
[![release](https://img.shields.io/github/v/release/robertmeisner/hornbook)](https://github.com/robertmeisner/hornbook/releases/latest)

Hornbook lets a team hand work to AI coding agents and require independent review and project checks before changes land. The example below shows a human owner accepting the result.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/readme-how-it-works-narrow.svg">
  <img src="docs/assets/readme-how-it-works.svg" alt="Example with a human owner: an idea becomes a small task with acceptance criteria, an AI agent builds it, an independent reviewer and your own checks test it, and a person accepts the result">
</picture>

## Why a team uses it

- **Work you can trust.** A reviewer that did not build the change checks it, and your project's own checks decide whether it lands. source: `components/workflows/hornbook-task/hornbook-task.yaml`, 2026-12-04
- **You choose who decides.** By default the setup agent is the product owner (PO) and approves tasks as READY. A human owner accepts or rejects the integrated result. Either decision can be delegated. source: `components/backlog/lib/state.mjs`, 2026-12-04
- **Everything stays in your own Git.** Every task, approval, review and acceptance is recorded on the `hb/backlog` branch of your repository. source: `components/backlog/lib/ledger.mjs`, 2026-12-04
- **Used on itself.** By 2026-12-04, Hornbook had 1,003 of its own tasks accepted and closed as DONE. source: `hb task list --all`, 2026-12-04

> [!NOTE]
> **For AI agents:** read [AGENTS.md](AGENTS.md), the [operating reference](docs/readme-reference.md), the [guide](docs/guide.md) and the [hb-guide skill source](docs/agent-guide.md) before you act. Those documents carry the exact commands and rules; this page is written for people.

<p align="center">
  <img src="docs/assets/hero.png" alt="The Hornbook monogram and wordmark above a magenta, violet and cyan light trail linking six stations in order: groom, build, review, integrate, verify and accept" width="740">
</p>
<p align="center"><em>The full route a task takes, from grooming to the owner's acceptance. “Integrate” means preparing the candidate; it lands only after verification.</em></p>

To keep both decisions with people, set the [PO and owner roles](docs/guide/tasks.md) to people before creating tasks and delegate neither decision. See the [task stages](docs/guide/features.md#how-work-moves) for the full route.

In a full clone, run `git log main --reverse --grep=DH-2419 --format=%s` to follow how `hb doctor` flags new warnings, from the failing test through implementation and documentation to integration.

## Keeping open source safe

[Our policy](docs/coordinator-rules.md#weekly-dependency-review-for-hornbook-dh-2130) requires the coordinator to check dependencies, including optional components, for known vulnerabilities every week. We work privately with maintainers on fixes. When a project is abandoned, we remove the dependency and replace the parts we still need with code we maintain and test ourselves. See our [security policy](SECURITY.md).

## Before and after

This example shows a team that reserves both decisions for people.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/readme-before-after-narrow.svg">
  <img src="docs/assets/readme-before-after.svg" alt="Example with a human PO and owner: with a coding agent alone you describe a change in a chat, read the diff yourself and keep only the chat; through Hornbook a person approves the task before the build, an independent reviewer and project checks assess the change, a person accepts it and Git records the decisions">
</picture>

## See the work in hb ui

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/readme-hb-ui-narrow.svg">
  <img src="docs/assets/readme-hb-ui.svg" alt="A drawn schematic of the hb ui Tasks view: a sidebar of views, a top bar with the Board, List and Links switch, and task cards in a column for each stage">
</picture>

`hb ui` opens one read-only page for your projects: what needs you, what agents are doing, every task by stage, runs, costs and decisions.

## What you get

- A backlog on the `hb/backlog` branch of your repository, with every approval, review and acceptance recorded ([tasks](docs/guide/tasks.md)).
- Ready-made workflows that groom, build, review and land a task, with checks between the steps ([which workflow](docs/guide/runs.md#which-workflow-for-which-job)).
- `hb ui`, a read-only page with a view for tasks, runs, documents, decisions, metrics and setup ([hb ui](docs/guide/runs.md#seeing-what-is-going-on)).
- A choice of model for each step, and spend limits per run, per step and per day ([models](docs/guide/models.md)).
- `hb metrics` and `hb profile`: time, tokens, cost and delivery quality per task, step and model ([measuring](docs/guide/measuring.md#measuring-task-flow-from-ledger-history)).
- `hb brief` and `hb watch` show what waits on a person, and `hb doctor` checks the setup ([runs](docs/guide/runs.md)).
- `hb run hornbook-retro` writes a delivery retrospective with proposals for the coordinator to decide ([retrospective](docs/guide/retro.md)).
- One command, `hb`, to set it up, run the work and keep the harness up to date; every feature is on the [features page](docs/guide/features.md).

## Quickstart

The simplest start is one prompt in a coding chat that can run commands in your project folder: Claude Code, or Codex in its CLI, its IDE extension or the ChatGPT desktop app working on a folder on your computer. A plain web chat, or a Codex cloud task started on chatgpt.com, cannot do it. What a cloud session can do in a project that already uses Hornbook is on the page [Cloud sessions and containers](docs/guide/cloud-session.md). Open the chat in your project and paste:

```text
Set up Hornbook in this project from https://github.com/robertmeisner/hornbook. Clone it next to this project, not inside it, then follow "Start here" in its docs/readme-reference.md. Act as my coordinator: run the commands yourself, explain each step in plain words, ask me only for decisions and for what only I can do, and ask me before the first AI run and before anything costs money.
```

To use a copy of your own, put its address or folder in place of the one above. What the agent does next:

- It checks that Node and Git are installed and asks you to install what is missing.
- Before it installs anything, it asks you three questions: what the project is for, what should get better first, and under what name you accept the work. In one message it says how it will do the rest, such as where hb is installed, which tool runs the AI steps and which branch hb merges into without a pull request. You say yes or correct it.
- It installs hb, sets up the project, shows you the checks it found (a project of texts needs one too, and a link check is enough) and asks you what to do if others can read your Git remote. It saves the setup files and helps you get them onto the branch new tasks will use, with your permission.
- It asks you only for what only you can do, such as signing in or accepting the tool's trust prompt. The message tells it to ask you before the first AI run and before anything costs money; hb itself does not ask.
- It offers to open the Hornbook UI, so you can watch the work.
- It records the goal and refines a first task. Unless you change roles or delegate, the agent approves READY before the build and you decide whether to accept the integrated result.

Know four things before you start, whether an agent sets hb up or you do it yourself:

- **Your own unfinished work.** A push includes every outgoing commit on the branch. Review them before authorizing it. Put your own unfinished changes away first, for example with `git stash`, or commit them on another branch, and check that Git ignores files with passwords.
- **The agents are not fenced in.** The agents in a workflow have your rights and run commands without asking you. Their own copy of the project keeps the work apart, but it is not a sandbox: an agent can reach your other files too. After the setup, hb also gives its rules to every Claude Code chat in the project, and to Codex in the terminal once you trust the project there. A chat in the Codex app gets one sentence instead: work goes through hb. It sends the agent to hb's guide.
- **The dollar limits are not a firm ceiling.** A new project starts with 10 dollars a run and 25 a day, but by default work on a subscription does not count toward them, and work on Codex never does, because Codex reports no prices.
- **`hb upgrade` needs Claude Code installed**, even if your agents run on another tool. It need not be signed in for that.

To run hb yourself instead, you need:

- Node.js 22 or newer and Git 2.38 or newer; on Windows, use Git Bash.
- Supported platforms: `win32-x64` (Windows) and `linux-x64` (Linux), tested. macOS (`darwin-arm64`) is supported but unverified: advisory in Mac-only checks and required in full CI ([failure list](docs/investigations/dh-2432-macos-failures.md)). See the [support matrix](docs/capabilities.md#supported-platforms).
- A coding tool such as Claude Code or Codex, installed, signed in and trusted for your project, or Pi with a provider API key.
- An existing Git project with at least one commit and a check: a command that fails when the work is wrong, such as your tests. For a project of texts [a link check](docs/guide/checks.md#a-link-check-for-texts) is enough. Set hb up in its top folder, not in a subfolder.
- Approval for model spend: model usage can cost money, so review the default limits before a paid run.

From the parent directory of your project, clone Hornbook and use its CLI. Replace `codex:builder` with a name for your coordinator, such as `claude:coordinator`, and `alex` with your own name. The first command takes the newest published version. Only the last command starts AI work; the block works from top to bottom, and one step in it is marked, because you copy it from what hb prints.

```sh
git clone https://github.com/robertmeisner/hornbook hornbook \
  && git -C hornbook checkout "$(git -C hornbook tag --list 'v*' --sort=-v:refname | head -n 1)"
cd your-project
npm install -g ../hornbook
hb init --local-remote --as codex:builder
# Look at checks and modelSet in hornbook.json, and at who can read your Git remote: the next line sends the task list there.
hb apply --as codex:builder
# COPY THIS STEP: run the two `git add` commands that hb apply printed under "Setup files to save".
# The two commits below take only the files those commands name, so other files you had staged stay out.
git commit -m "Add Hornbook" --pathspec-from-file="$(git rev-parse --git-path hb-setup-paths)" --pathspec-file-nul
# When the second `git add` names a file with a list, type this in place of the next line:
#   git commit -m "Add the Hornbook release" --pathspec-from-file="$(git rev-parse --git-path hb-setup-paths-forced)" --pathspec-file-nul
git commit -m "Add the Hornbook release" -- .hornbook/releases
git push origin HEAD
hb start --as codex:builder
hb doctor
hb task role-default owner=human:alex --channel "I accept the finished work" --as codex:builder
hb task init --prefix APP --as codex:builder
hb task new "Say in one line what should get better first" --as codex:builder
hb task goal-fit APP-1 yes "Say why this helps the project" --as codex:builder
# The next line starts AI work, which can cost money: agents refine the task.
hb deliver APP-1 --as codex:builder
```

If npm may not write to its global folder (`EACCES`), leave the `npm install` line out and type `node ../hornbook/bin/hb.mjs` where the block says `hb`.

`hb deliver` stops when it needs a decision and prints the command for it. The same line then goes on: it has the task built, reviewed, checked and merged, and you accept or send back the result.

Leave out `--local-remote` when the project has a Git remote already. If others can read that remote, set up [a private workflow remote](docs/guide/getting-started.md#a-private-workflow-remote) before `hb apply`. The folder `hornbook` is the program itself, so do not move or delete it.

Be on the branch hb should merge into, normally `main`. If that one goes live by itself or takes changes only by pull request, [choose another branch](docs/guide/overview.md#where-work-goes-branches-and-releases) first.

Then choose a workflow with [which workflow for which job](docs/guide/runs.md#which-workflow-for-which-job), and see what each one does in the [workflow reference](docs/workflows.md).

If Hornbook makes your project delivery faster, give the repo a star: it helps other teams find it.

## Learn more

- [The guide](docs/guide.md) — how to set up, run, review and land work, topic by topic.
- [The operating reference](docs/readme-reference.md#operating-guidance) — exact setup, checks, limits, model, backlog and maintenance instructions.
- [What the harness is and where work goes](docs/guide/overview.md).
- [Features](docs/guide/features.md) — every feature in detail, with the task stages and the architecture.
- [Capabilities](docs/capabilities.md) — what works, what is blocked, and the support matrix.
- [Token and USD usage](docs/guide/measuring.md#comparing-token-and-usd-usage) — the `hb metrics` cost example, with its units, attribution, record gaps and stopped-run lower bounds.
- [Moving a project's own harness into a domain harness](docs/guide/customising.md#moving-a-projects-own-harness-into-a-domain-harness) — `hb extract` and the route that lets other projects reuse what this one added.
- [AGENTS.md](AGENTS.md) — this repository's rules for anyone working here.
