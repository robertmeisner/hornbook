# Contributing to Hornbook

Thank you for helping. This page says how to run the checks and how to propose a change. You do not need access to the maintainers' own task list to do either.

## Running the checks

You need Node.js 22 or newer and Git, and Git Bash on Windows. Hornbook has no package dependencies to install. From a checkout of this repository:

```sh
npm test                                   # the whole suite
npm test -- test/community-files.test.mjs  # one test file
```

Name one or more files ending in `.test.mjs` under `test/` to run only those. [Testing](docs/testing.md) explains which files run and how the suite is shaped.

## Proposing a change

1. **Use GitHub Issues for bugs, ideas and typos.** Choose the bug report or feature request form. Say what you saw or what you need, and what would show it is done.
2. **A maintainer turns an accepted proposal into a task.** The maintainers keep their work as tasks in their own list. When they accept your proposal, a maintainer writes it as a task with acceptance criteria and links it from your issue. You never need to edit that list.

Only repository collaborators may open pull requests. If you are a collaborator, keep each pull request to one change, add or update the tests that show it works, and update the page of [the guide](docs/guide.md) that describes the behaviour you changed. Run `npm test` before you ask for review. A maintainer reviews it, may ask for changes, and lands it through the same checks every change passes.

Before you post anything, remove private paths, names and tokens from logs, commands and screenshots.

## Reporting a security problem

Keep security reports private and follow the [security policy](SECURITY.md). Do not disclose a vulnerability in a public issue.

## Licence

By contributing you agree that your contribution is licensed under the project's [MIT licence](LICENSE).
