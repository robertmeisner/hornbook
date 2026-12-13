# Changelog

All notable changes to Hornbook are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow the `version` in `package.json`.

Entries are written when a version is published, not by each change.

## Unreleased

## [0.12.471] - 2026-12-13

The first version listed here. It describes what Hornbook offers at this point rather than every change before it.

### Added

- A backlog of small tasks with acceptance criteria, kept on its own branch of the project's Git repository, with every approval, review and acceptance recorded beside the task.
- Workflows that refine a task, build it with an AI coding agent, have a separate agent review it, run the project's own checks and leave the result for a person to accept.
- Builds run in parallel in separate worktrees. Finished tasks usually land together on the integration branch after one run of all the checks. A single task can also land on its own.
- A local web view of the backlog, the runs and the project's documents.
- Run reports of time, tokens and cost per run and per release.
- A check that finds home folder paths, e-mail addresses and listed private words in files before they are shared.
