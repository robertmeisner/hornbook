# Changelog

All notable changes to Hornbook are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow the `version` in `package.json`.

Entries are written when a version is published, not by each change.

## Unreleased

## [0.12.722] - 2026-12-23

What you will notice compared with 0.12.687, the last tagged version before this one. Changes between 0.12.471 and 0.12.687 are not listed.

### Before you update

- Update hb first, on every computer that works on the project: in your hb folder run `git fetch --tags` and then `git checkout 0.12.722`. **Do not run `hb build`, `hb apply` or `hb upgrade` in an updated project with an older hb.** It takes the project back to the older version without a warning.
- Then update each project once, on one computer: run `hb build --bump patch` and then `hb apply` in the project's main folder. The new version needs version 0.20.2 of Archon, the program that runs the workflows. hb downloads it for you, with its parts for Claude, Codex and Pi. That is up to 480 MB, which also stay on your disk, and it can take several minutes. Do not use `hb upgrade` for this one step, although hb suggests it: on a computer without the new Archon it stops with "Archon is not installed", and the project stays on its old version.
- Save the update in Git before you start new work, because hb starts no run before that: run the `git` commands that hb prints, if any, then commit and push. Then run `hb run hornbook-selftest --as <your name in hb>`: it tries out the new setup without using an AI model, and after it hb lists your earlier runs again. On your other computers pull the change and run `hb sync`. To go back, run `hb rollback`, then commit and push. Runs that started on an older Archon finish on it and stay readable.
- The folder `.hornbook/archive/`, where `hb clean --archive --yes` saves unfinished work, is not hidden from Git yet. Do not commit it: `git add -A` would include it. To be safe, add the line `.hornbook/archive/` to your project's `.gitignore`.
- If you wrote workflows of your own, some may need a change. Archon 0.20 refuses a workflow with certain older fields, such as `until:`, `approval:` or `interactive:`, or with an option that its AI tool does not support, such as a spending limit on Codex. [Its upgrade guide](https://archon.diy/upgrading/0-20/) names the replacements. `hb apply` does not check your workflows. After it, run `hb validate` with the folder that `hb build` printed: it names the ones that Archon refuses.
- For Codex, hb now sets an option in the project's `.codex/config.toml` so that agents see when to use each skill. It costs about 80 tokens per skill in every session. If Git tracks that file, or if it already has a `[features]` table or `developer_instructions` of your own, hb leaves the option out and `hb doctor` warns you. If you add a `[features]` table later, Codex does not start until you run `hb sync`. [What to do then, and how to turn the option off](docs/guide/getting-started.md#projects-with-files-of-their-own).
- If you use the optional Jev service, hb now accepts only answers from `jev-1.16.0`. Check that your launcher offers that version; otherwise hb goes on without Jev and says so.

### Added

- An agent can pick out pictures, sound and video that a run made. `hb ui` shows and plays them on the pages of the task and the run. Small icons in its lists mark recent tasks and runs that have such files.
- `hb ui` can list the recent runs of your Windows and WSL projects in one place, also from several computers, under names you choose. It reads small report files that you refresh and bring together yourself.
- `hb pump`, which starts and watches work, now also runs in a project that keeps its tasks and branches in a separate private repository. There it stops after a set number of rounds, and landing (putting finished work on the main branch) stays a step you do by hand.
- `hb lane check --detach` keeps the checks before a landing running when the chat or terminal that started them closes. `hb lane status` shows whether they are being prepared, waiting or running.
- `hb events wake` waits up to 30 minutes, or as long as you set, until work needs attention, such as a decision or a run that ended, and then says so. It needs a running `hb monitor` and cannot write into a chat by itself.
- You see the models before work starts. In a project that has chosen its models, `hb start` names the ones planned to build, review and prepare tasks, and agents are told to name these and their own in their first message. With Codex, `hb init` names the ones that build and review, and recommends a newer one if your Codex offers it.
- The Setup page of `hb ui` shows each ready-made harness from a Git address that a project builds on, with its version, and which skills each part brings.
- `/hb-handover` (in Codex `$hb-handover`) saves a short note and writes the prompt that passes the coordination to a new chat. hb also warns when a handover leaves nobody who may land work.
- With the backlog setting `keepQuotes` off, hb records a handover to another agent as a short summary instead of the owner's words. Update hb on every computer that works on the project before you [turn it off](docs/guide/handover-summary.md#turning-quotations-off).
- A website: <https://robertmeisner.github.io/hornbook/>.

### Changed

- The start screen (`hb start`) and upgrades take less time, also in projects with many finished tasks.
- In `hb ui`, the page of all your projects no longer waits for the slowest one, and its lists name the project of each run and each finished task. The page of a run shows each step's provider, model and effort once, or twice where plan and report differ.
- Before a landing, the test files that the finished tasks added or changed run side by side, up to four at once, if the project names a command for a single test.
- hb removes the temporary copy of the project that a background run worked in as soon as the run has succeeded and nothing in it is still needed.
- Every skill that comes with hb says when to use it, and the guide that every agent reads first is a little shorter. `hb build` now warns when your project's own startup rules do not all fit into the message that Claude Code gets.
- When the best solution is uncertain and a wrong choice is costly to undo, the coordinating agent is told to compare independent proposals first.
- Reviewers are asked to compare a finished change with the outcome its task promised, not only with the criteria. They are also asked to open what people will look at, such as a page or a picture, or to say why they could not.

### Fixed

- On Windows: setup when Git writes the path of your project in another way (such as `c:` for `C:`), long paths to the copies of itself that hb keeps, merge conflicts on branches that still hold an older hb, upgrades while a run is starting, and commands of `hb release` that kept running after their time limit.
- On Windows, `hb pump --detach` no longer stops the pump it has just started when that pump is slow to answer.
- On Macs with Apple silicon: starting and landing builds, time limits of checks, and long temporary paths. macOS stays supported but unverified.
- When the review of a finished build cannot run, `hb deliver` names the command that goes on with the same run, so the work is not built again.
- When you record a review by hand and leave out the commit it starts from, hb fills it in. If a review started from another commit, hb now says that it does not count.
- After a start that failed before its first step, `hb run` and `hb deliver` can start the task again. Before, they could go on waiting for that start.
- Tasks that are being refined no longer keep `hb deliver` from building or landing other work. `hb pump` no longer mistakes a build that has just finished for a dead one and starts it again.
- In a project that keeps its task branches on a private remote, work can also start from a Git worktree, not only from the project's main folder.
- Runs that a subscription pays for no longer use up the daily money limit when they were started in another Git worktree of the project.
- Answers and notes that somebody gives while a task is being refined stay on the task when the refinement ends.
- After a handover, `hb task show` and the start screen name who decides now.
- When hb refuses to save an edited task because the task has changed in the meantime, the commands it prints work as they are copied, also with spaces in the file name. It now says to make the change again in the new file, not to copy the old file over it.
- When `hb init` warns that the project's Git address could be public, it also says how to keep your tasks private: in a second, private repository.
- If a project can use several Claude accounts, `hb doctor` names each one in which Claude Code does not trust the project yet, and says what to do.
- `hb clean --archive --yes` saves changed media files that the project keeps in Git LFS as whole files, not only as short references. A working copy now stays if it holds another Git repository in a new folder of its own. Move any other repository out first: if Git ignores its folder, or the folder also holds files of the project, it is still deleted with the working copy.
- On a computer where Git LFS is set to skip large files, runs and checks now get the real files instead of short references, and may download them for that. [How to keep the references](docs/guide/checks.md#git-lfs-content-in-run-worktrees).
- When Git refuses to merge finished work before a landing, hb now shows the reason that Git gave.
- If the version of the `node` on your PATH changes after the checks before a landing, hb asks for the checks again.
- On a busy Linux computer a finished check gives its place in the queue back sooner, so the next checks wait less.
- When a test fails like an earlier chance failure, hb now runs it alone first, so a new fault no longer passes as chance.
- When you move a project folder and leave a link at the old place, hb still lists the runs that an older Archon made before the move. When hb cannot read all runs, it says so.
- When Git cannot fetch the project's tasks, hb says why, or how Git ended if Git gave no reason.
- `hb report` counts each run once and under the provider it really used. It asks DeepSeek for your balance only in a project that uses DeepSeek.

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
