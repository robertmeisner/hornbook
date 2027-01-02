# Your agent says it's done. Get a second opinion.

<img src="docs/assets/logo.png" alt="Hornbook hb monogram inspired by a handled hornbook" width="56" align="right">

With **Hornbook**, one agent builds your change in Git. Another one, which did not build it, looks for mistakes. By default, the first review happens before anyone writes code.

**Claude Code** · **Codex** · [MIT](LICENSE) · [★ Star Hornbook](https://github.com/robertmeisner/hornbook)

▶ **[Watch the demo](https://youtu.be/FYKSKWNPIpE)** (5 minutes) or **[try it now](#quickstart)**

<a href="https://youtu.be/FYKSKWNPIpE">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-postcard.png">
    <img src="docs/assets/readme-postcard.gif" alt="Watch the five-minute demo. A square crop cuts off the lighthouse. Extending the sky instead keeps the whole postcard in the square.">
  </picture>
</a>

## One button. Two mistakes. The first was ours.

We gave our agent one job in a postcard editor.

> “Add a Download button to the editor. It saves the card as a square picture for chats, 1080 by 1080 pixels, filled edge to edge.”

**We forgot our own rule.** The whole card has to stay visible. A reviewer caught the conflict before the build.

**The builder missed something too.** The download worked. On a laptop, it looked like nothing had happened.

| Elapsed | [From the demo project’s task history](docs/site/sources.md#one-task-line-by-line) |
|:--|:--|
| 0 min | The coordinator turns our message into a task. |
| 8 min | **Task review.** Filling the square would crop the postcard. A project rule forbids that. |
| 16 min | The builder keeps the whole card and extends the sky to fill the square. |
| 32 min | **Code review.** The confirmation is below the visible edge of a laptop window. The reviewer blocks the merge. |
| 1 h 51 min | The fix passes review. `npm test` passes on the merged result. The change lands on `main`. |
| Then | **Your turn.** Accept the result or send it back for repair. |

The repair and second review took 76 minutes. We’d skip that for a typo. We use Hornbook when a mistake could pass the tests and still trip up a user.

## How a task gets done

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/readme-how-it-works-narrow.svg">
  <img src="docs/assets/readme-how-it-works.svg" alt="An agent checks the task, another builds on a branch, a reviewer and your checks test the result, and you decide after the merge.">
</picture>

- **Before the build**, a reviewer checks the request against [your project rules](docs/guide/customising.md#making-it-yours). This works for writing too. Change a client’s name once in the rules and both writer and reviewer get the memo.
- **Before the merge**, Hornbook requires an independent review and passing checks. A blocking finding stops the change.
- **After the chat closes**, the task, review and decisions stay in Git. The next agent can find out why a square postcard needs more sky.

## What you do

Describe the change in your usual coding chat. The agent there coordinates the work and [you choose who approves tasks](docs/guide/tasks.md#everyday-use). Once a build starts, you can close the chat and leave your computer running.

<picture>
  <source media="(max-width: 700px)" srcset="site/img/live-small-dark.webp">
  <img src="site/img/live-dark.webp" alt="The Live dashboard shows three agents working, one task waiting for a person and the progress of the other tasks.">
</picture>

*The local dashboard (`hb ui`) with example tasks. Three agents are working. One decision needs you.*

### What happens when a change lands?

In [one of six optional 3D worlds](docs/guide/ui-fun-mode.md#watch-it-as-a-3d-world), a whale carries the change. Each light is a test file. When the change lands, the whale jumps.

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-reef.png">
    <img src="docs/assets/readme-reef.gif" alt="A whale lit by test progress breaches the surface and splashes back into the glowing reef in Hornbook’s 3D view.">
  </picture>
</p>

## The small print, in large print

We build Hornbook with Hornbook. We had [2,463 finished tasks](docs/site/sources.md#how-the-2463-finished-tasks-were-counted) by 29 December 2026. Here’s a [December 2026 sample](docs/site/sources.md#what-a-task-costs) at AI list prices.

| Route | Tasks sampled | Median per task |
|:--|--:|--:|
| Review the request, then build and review the change | 149 | $12.73 |
| [Optional fast lane](docs/guide/overview.md#fast-lane-for-small-changes) for small changes, skipping request review | 287 | $3.08 |

Hornbook is free and open source. The extra AI work uses your subscription allowance or costs money. The fast lane also handles smaller tasks, so the gap includes more than the cost of review.

- **Budget.** The limits start at 10 dollars per run and 25 per day. They skip subscription work by default and never count Codex. [Set token limits](docs/guide/models.md#spend-limits). Even one task can use millions of tokens.
- **Access.** Agents run commands without asking. Their working copy is no sandbox. They can reach other files on your computer.
- **Deployment.** Changes merge **before you accept**. Work you send back stays in the project until repaired. If `main` deploys automatically, [choose another branch](docs/guide/overview.md#where-work-goes-branches-and-releases) first.
- **Blind spots.** The reviewer is often the same model as the builder. Both can miss the same bug.
- **Your team.** Setup adds several hundred files, mostly in four folders. Its rules reach every Claude Code chat in the project. Tell teammates first. [Uninstalling](docs/guide/uninstall.md#removing-it) leaves past releases and records until you remove them.

## Quickstart

Start with a low-risk project on Windows, Linux or an Apple silicon Mac. You need a Git repository and one check that can fail, such as a test suite or a link checker.

> [!IMPORTANT]
> **Save your work first.** Stash local edits or commit them on a separate branch. Check that Git ignores secrets and that no commit contains them. If you approve a push, it sends **every outgoing commit** on the integration branch. Tasks and decisions go to your Git remote. [Use a private remote](docs/guide/getting-started.md#a-private-workflow-remote) if needed.

Open Claude Code or Codex in your local project folder. Copy this message into the chat.

```text
Set up Hornbook in this project from https://github.com/robertmeisner/hornbook. Clone it next to this project, not inside it, then follow "Start here" in its docs/readme-reference.md. Act as my coordinator: run the commands yourself, explain each step in plain words, ask me only for decisions and for what only I can do, and ask me before the first AI run and before anything costs money.
```

The agent asks three questions and waits for your approval before installing. Setup took [nine minutes in our trial](docs/site/sources.md#what-it-needs).

**Pick a first task you can check yourself.** In the postcard editor, we'd ask for this.

> When I click Download, show me that the download started without making me scroll. Try it in a laptop window 695 pixels tall.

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

[The guide](docs/guide.md) · [Every feature](docs/guide/features.md) · [Supported platforms and limits](docs/capabilities.md) · [Report a bug or an idea](https://github.com/robertmeisner/hornbook/issues) · [Security](SECURITY.md)

[Latest release](https://github.com/robertmeisner/hornbook/releases/latest) · [MIT license](LICENSE) · [Test runs](https://github.com/robertmeisner/hornbook/actions/workflows/ci.yml)

> [!NOTE]
> **For AI agents:** read [AGENTS.md](AGENTS.md), the [operating reference](docs/readme-reference.md), the [guide](docs/guide.md) and the [hb-guide skill source](docs/agent-guide.md) before you act.
