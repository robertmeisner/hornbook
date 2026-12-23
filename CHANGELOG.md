# Changelog

All notable changes to Hornbook are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow the `version` in `package.json`.

Entries are written when a version is published, not by each change.

## Unreleased

## [0.12.721] - 2026-12-23

What people notice since 0.12.687, the version tagged before this one. Changes between 0.12.471 and 0.12.687 are not listed.

### Before you update

- New runs use version 0.20.2 of Archon, the program that runs the workflows. On a computer that does not have it yet, `hb upgrade` stops with “Archon is not installed” and your project stays on its old version; `hb tools` does not help there. Run `hb build --bump patch` and then `hb apply` instead: `hb apply` downloads it. On your other computers, update hb, pull the change and run `hb sync`. Runs that started on an older Archon finish on it and stay readable.
- If you wrote workflows of your own, check them first. Archon 0.20 does not load a workflow that still uses certain older fields, such as `until:`, `approval:` or `interactive:`. [Its upgrade guide](https://archon.diy/upgrading/0-20/) names the replacements. After `hb apply`, `hb validate` with the folder that `hb build` printed names the workflows that do not load.
- In Codex, hb now sets an option in the project's `.codex/config.toml` so that agents see when to use each skill. It costs about 80 tokens per skill in every session. If Git tracks that file, or if it already has a `[features]` table or `developer_instructions` of your own, hb leaves the option out and `hb apply` prints what to do. [How to turn it off](docs/guide/getting-started.md#projects-with-files-of-their-own).
- If you use the optional Jev service, hb now accepts only answers from `jev-1.16.0`. Check that your launcher offers that version; otherwise hb goes on without Jev and says so.

### Added

- An agent can highlight pictures, sound and video among the files of a run. `hb ui` shows and plays them on the pages of the task and the run, and marks such tasks and runs with small icons in its lists.
- `hb ui` can list the recent runs of your Windows and WSL projects in one place, also from several computers, under names you choose. It reads small report files that you refresh and bring together yourself.
- `hb pump` also starts and watches work in a project that keeps its tasks and branches in a separate private repository. It stops after a set number of rounds, and landing stays a step you do by hand there.
- `hb lane check --detach` keeps the checks before a landing running when the chat or terminal that started them closes. `hb lane status` shows whether they are being prepared, waiting or running.
- `hb events wake` waits until work needs attention, such as a decision or a run that ended, and then says so. It cannot write into a chat by itself.
- You see the models before work starts: `hb start` names the ones planned to build, review and prepare tasks, and the agent tells you these and its own in its first message. With Codex, `hb init` names the ones that build and review, and a newer choice where your Codex offers one.
- Setup in the dashboard shows each ready-made harness from a Git address that a project builds on, with its version, and which skills each part brings.
- `/hb-handover` (in Codex `$hb-handover`) writes the prompt that passes the coordination to a new chat. hb also warns when a handover leaves nobody who may land work.
- After `hb task set keepQuotes false`, a handover to another agent is recorded as a short summary instead of the owner's words. Update hb on every computer that works on the project first.
- A website: <https://robertmeisner.github.io/hornbook/>.

### Changed

- The start screen, the overview and upgrades take less time, also in projects with many finished tasks.
- Before a landing, the test files that its changes touched run side by side, up to four at once, where the project names a command for a single test.
- hb removes the temporary checkout of a background run by itself once the run has succeeded and nothing in it is still needed.
- Every skill says when to use it, and the guide that every agent reads first is shorter. A build now warns when your project's own startup rules do not all fit into the message that Claude Code gets.
- When the best solution is uncertain and costly to undo, a coordinating agent first compares independent proposals.

### Fixed

- On Windows: setup when Git spells a folder differently, long folder names, conflicts on older branches, upgrades while a run is starting, and commands that kept running after their time limit.
- On Macs with Apple silicon: starting and landing builds, time limits of checks, and long temporary paths. macOS stays supported but unverified.
- When the review of a finished build cannot run, `hb deliver` names the command that goes on with the same run, so the work is not built again. A review counts only from the right starting point: hb fills in a missing one and says when a review does not count.
- Finished work goes on to landing while other tasks are being refined, and `hb pump` no longer starts a build again that has just finished.
- A new fault no longer passes because it looks like an earlier chance failure: hb first runs the failing test alone.
- Run history stays visible after a project folder moves, as long as the old place still leads to the new one, and hb says when a list of runs is incomplete.
- hb says why Git could not fetch the backlog, also when Git itself gives no reason.

### Security

- When hb saves the work of a stopped build, the commit message no longer names the folder on your computer. Older commits stay as they are.

## [0.12.471] - 2026-12-13

The first version listed here. It describes what Hornbook offers at this point rather than every change before it.

### Added

- A backlog of small tasks with acceptance criteria, kept on its own branch of the project's Git repository, with every approval, review and acceptance recorded beside the task.
- Workflows that refine a task, build it with an AI coding agent, have a separate agent review it, run the project's own checks and leave the result for a person to accept.
- Builds run in parallel in separate worktrees. Finished tasks usually land together on the integration branch after one run of all the checks. A single task can also land on its own.
- A local web view of the backlog, the runs and the project's documents.
- Run reports of time, tokens and cost per run and per release.
- A check that finds home folder paths, e-mail addresses and listed private words in files before they are shared.
