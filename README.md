<img src="docs/assets/logo.png" alt="Hornbook hb monogram inspired by a handled hornbook" width="88" align="right">

# Your agent says it's done. Get a second opinion.

“Done” only tells you that the agent has stopped.

With **Hornbook**, one agent builds what you asked for. Another one, which did not build it, looks for faults. Then your project's own checks run. What passes goes into your project. Then you accept it, or send it back for repair.

Hornbook is a free, open-source tool for Claude Code and Codex. It works on code and on writing, in any project you keep in Git.

▶ **[Watch how Hornbook works](https://youtu.be/FYKSKWNPIpE)** (5 minutes) or **[start with one message](#quickstart)**

## How hard can a download button be?

Our demo project makes postcards. We asked for this:

> “Add a Download button to the editor. It saves the card as a square picture for chats, 1080 by 1080 pixels, filled edge to edge.”

Two mistakes were made. One was the agent's. The other was ours. [From the record](docs/site/sources.md#one-task-line-by-line), shortened:

| After | What happened |
|:--|:--|
| 0 min | An agent writes our wish down as a task. |
| 8 min | **Our mistake.** Before anything is built, another agent objects: a card is not square. Filling the square would cut it, and a rule of the project forbids that. |
| 16 min | The builder starts, now with the rule. The whole card fits in the square, and the sky of its picture fills the rest. |
| 32 min | **The agent's mistake.** A reviewer that did not build it stops the change: in a small laptop window, a click on Download seems to do nothing, because the message is off the screen. |
| 1 h 51 min | Repaired, reviewed again, tests passed. The button goes into the project. |
| Then | **Your turn.** Accept it, or send it back. |

Almost two hours for a button, 76 minutes of them for the repair and its review: second opinions take their time. With one agent alone, finding both mistakes would have been your job.

## How a task gets done

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/readme-how-it-works-narrow.svg">
  <img src="docs/assets/readme-how-it-works.svg" alt="How a task gets done in four steps: an idea becomes a small task that another agent checks, an AI agent builds it on its own branch, an independent reviewer and your own checks test it, and once it is in, a person accepts the result or sends it back">
</picture>

Texts work the same way. Say your website is in Git and a client changes its name. [Write the rule down once](docs/guide/customising.md#making-it-yours): “Never use the old name.” The agent that writes gets it, and so does the one that checks.

## Can't I just ask another agent to check?

You can, even automatically, with a review command or a bot. Hornbook adds:

- **Your request is checked too,** before anybody builds the wrong thing.
- **It never forgets the review.** Hornbook merges nothing that is unreviewed or fails your checks.
- **The reasons stay.** Tasks, reviews and decisions are kept in your Git. The next agent finds them there, and so does the colleague who asks why.

## What you do

Say what you want, in the chat you already use. Answer a few questions. At the end, accept the result or send it back.

The agent in your chat, the coordinator, writes the tasks, approves them ([or you do](docs/guide/tasks.md#everyday-use)) and directs the others. Close the chat if you like: a build that has started carries on while the computer is on.

<picture>
  <source media="(max-width: 700px)" srcset="site/img/live-small-dark.webp">
  <img src="site/img/live-dark.webp" alt="The Live page of the Hornbook app. Its headline says that 3 agents are at work and 1 thing waits for a person. Below it stand the finished task that waits for an answer and, under the heading From idea to done, the number of tasks at each place; on a wide window also a card for each agent at work, one of them on the download button">
</picture>

*Hornbook's own page on your computer, filled with example tasks. “1 thing waits for a person”: that is you.*

## The small print, in large print

- **It costs more than one agent alone.** Hornbook is free, the AI work is not: [about 13 dollars](docs/site/sources.md#what-a-task-costs) for a task of ours that is refined first, at list prices. On a subscription, it uses up your allowance first. [A shorter route](docs/guide/overview.md#fast-lane-for-small-changes) for small changes costs about 3, once you switch it on, but there nobody checks your request. For a typo, ask your agent alone: not every comma needs a second opinion.
- **The spending limit may not cover you.** It starts at 10 dollars a run and 25 a day, but by default it does not count work on a subscription, and it never counts work on Codex. [Set a limit in tokens](docs/guide/models.md#spend-limits) for those: the first task alone can use millions.
- **The agents can do what you can do on this computer.** They run commands without asking you. They work in a copy of the project, but it is no sandbox: your other files are within their reach.
- **Finished work goes in before your yes.** What you send back stays in until it is repaired. If your website or app is published from the main branch, [choose another](docs/guide/overview.md#where-work-goes-branches-and-releases) first.
- **It misses things.** The reviewer is an agent too, often the same model, with the same blind spots.
- **It adds several hundred files,** nearly all in four folders of its own, and leaves yours alone. Its rules reach every Claude Code chat in the project, so tell your colleagues first. [Taking it out](docs/guide/uninstall.md#removing-it) keeps old releases and records until you remove those as well.

We build Hornbook with Hornbook: [2,463 finished tasks](docs/site/sources.md#how-the-2463-finished-tasks-were-counted) by 29 December 2026. That proves we use it, not that it suits you. Try one small task, where a mistake costs little.

## Quickstart

You need Windows, Linux or a Mac with Apple silicon, and a project in Git with one check, such as your tests. For texts, a link check is enough. Your agent looks after the rest.

> [!IMPORTANT]
> **Your unfinished work first.** Put uncommitted changes away before you start, for example with `git stash`. If you allow it, the agent pushes the branch Hornbook merges into, with every commit on it that you have not pushed. Check that Git ignores files with passwords. Not sure how? Ask your agent before you paste.

Open Claude Code or Codex in your project's folder and paste:

```text
Set up Hornbook in this project from https://github.com/robertmeisner/hornbook. Clone it next to this project, not inside it, then follow "Start here" in its docs/readme-reference.md. Act as my coordinator: run the commands yourself, explain each step in plain words, ask me only for decisions and for what only I can do, and ask me before the first AI run and before anything costs money.
```

The agent asks you three questions, tells you its plan and installs nothing before you say yes. In [our trial](docs/site/sources.md#what-it-needs), the installation took nine minutes.

<details>
<summary><b>What the agent does next, and what changes in your project</b></summary>

<br>

1. It checks that Node and Git are installed and asks you to install what is missing.
2. It asks the three questions: what the project is for, what should get better first, and under what name you accept the work. In one message it says how it will do the rest: where `hb`, the command of Hornbook, is installed, which tool runs the AI steps and which branch hb merges into without a pull request. You say yes or correct it. If that branch goes live by itself or takes only pull requests, name another one.
3. It installs hb, sets up the project and shows you the checks it found. A project of texts needs one too, and a link check is enough. Your tasks and decisions go to your Git remote, so it asks what to do if others can read it: you can set up [a private one](docs/guide/getting-started.md#a-private-workflow-remote) first. It saves the setup files and, with your permission, helps you get them onto the branch that new tasks will use. A push takes every outgoing commit of the branch along: look at them before you allow it.
4. It asks you for what only you can do, such as signing in or accepting the tool's trust prompt. It asks before the first AI run and before anything costs money, because the message tells it to. hb itself does not ask, so keep that sentence. A new project starts with limits of 10 dollars a run and 25 a day. By default, work on a subscription does not count toward them, and work on Codex never does, because Codex reports no prices.
5. It offers to open the app, `hb ui`. The app shows the work and changes nothing.
6. It writes down your goal and a first task. Then other agents check that task and improve it, before anything is built. This run can use millions of tokens, most of them from the cache. The agent in your chat then approves the task, unless you want to do that yourself, and you decide about the finished work.

On another day, open a new chat in the same folder and ask it to go on as your coordinator.

**Your other chats change too.** After the setup, hb gives its rules to every Claude Code chat in the project, and to Codex in the terminal once you trust the project there. A chat in the Codex app gets one sentence instead: work goes through hb. It sends the agent to hb's guide. Once the setup is pushed, the rules also reach the Claude Code chats of your colleagues; a colleague who clones the project runs `hb sync`.

**You can take it out again.** `hb uninstall` removes the files hb needs to run and leaves yours alone. [What stays](docs/guide/uninstall.md#removing-it)

**Updates need Claude Code.** `hb upgrade` works only with Claude Code installed, even if your agents run on another tool. It need not be signed in for that.

**Where the chat can run.** In Claude Code, or in Codex in its CLI, its IDE extension or the ChatGPT desktop app working on a folder on your computer. A plain web chat, or a Codex cloud task started on chatgpt.com, cannot set hb up. For a project that already uses Hornbook, see [Cloud sessions and containers](docs/guide/cloud-session.md).

Do you have your own fork of Hornbook? Put its address or folder in place of the one in the message.

</details>

<details>
<summary><b>Run the commands yourself instead</b></summary>

<br>

You need:

- Node.js 22 or newer and Git 2.38 or newer; on Windows, use Git Bash.
- One of the supported platforms: `win32-x64` (Windows), `linux-x64` (Linux) or `darwin-arm64` (a Mac with Apple silicon). The whole test suite passes on all three before a version is published. See the [support matrix](docs/capabilities.md#supported-platforms).
- A coding tool such as Claude Code or Codex, installed, signed in and trusted for your project, or Pi with a provider API key.
- A Git project with at least one commit and one check: a command that fails when the work is wrong, such as your tests. For texts, [a link check](docs/guide/checks.md#a-link-check-for-texts) is enough. Set hb up in its top folder, not in a subfolder.
- An idea of what you want to spend. The limits start at [10 dollars a run and 25 a day](docs/guide/models.md#spend-limits), but they are no firm ceiling.

Be on the branch hb should merge into, normally `main`. If that one goes live by itself or takes changes only by pull request, [choose another branch](docs/guide/overview.md#where-work-goes-branches-and-releases) first. Look at its outgoing commits too, because `git push` takes them all along.

Start in the parent folder of your project. Replace `codex:builder` with a name for your coordinator, such as `claude:coordinator`, and `alex` with your own name. The first command takes the newest published version. The block works from top to bottom; one step in it is marked, because you copy it from what hb prints. Only the last command starts AI work.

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

- **npm may not write to its global folder (`EACCES`)?** Leave the `npm install` line out and type `node ../hornbook/bin/hb.mjs` where the block says `hb`.
- **Your project has a Git remote already?** Leave out `--local-remote`. If others can read that remote, set up [a private workflow remote](docs/guide/getting-started.md#a-private-workflow-remote) before `hb apply`.
- **The folder `hornbook` is the program itself.** Do not move or delete it.
- **`hb deliver` stops when it needs a decision** and prints the command for it. The same line then goes on: it has the task built, reviewed, checked and merged, and you accept or send back the result.

After that, see [which workflow for which job](docs/guide/runs.md#which-workflow-for-which-job) and [what each one does](docs/workflows.md).

</details>

## Read on

[![ci](https://github.com/robertmeisner/hornbook/actions/workflows/ci.yml/badge.svg)](https://github.com/robertmeisner/hornbook/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/robertmeisner/hornbook)](https://github.com/robertmeisner/hornbook/releases/latest)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[The guide](docs/guide.md) · [Every feature](docs/guide/features.md) · [What works and what does not](docs/capabilities.md) · [Report a bug or an idea](https://github.com/robertmeisner/hornbook/issues) · [Security](SECURITY.md)

If it catches a mistake of yours, a star helps others find Hornbook.

> [!NOTE]
> **For AI agents:** read [AGENTS.md](AGENTS.md), the [operating reference](docs/readme-reference.md), the [guide](docs/guide.md) and the [hb-guide skill source](docs/agent-guide.md) before you act.
