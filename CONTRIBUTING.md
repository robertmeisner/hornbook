# Contributing to Hornbook

Thank you for helping. This page tells you how to set up, check your change, and send it, whether or not you have access to the maintainers' backlog.

## Setup

You need Node 22 or later and Git. Hornbook has no install step of its own: clone the repository and run the CLI from it.

```sh
git clone <repository url> hornbook
cd hornbook
node bin/hb.mjs --help
```

[docs/guide.md](docs/guide.md) explains what `hb` does and how a project uses it; [docs/testing.md](docs/testing.md) explains this repository's tests.

## Run the checks

```sh
npm test                           # the whole suite
npm run test:quick                 # the quick tier only
npm test -- test/<file>.test.mjs   # one or more test files
```

Run the test files nearest your change while you work and the whole suite once before you send it. A new behaviour comes with a test that fails without your change. Tests use only fixtures, fake tools and a private temporary folder; they do not need the network, a model provider or an account.

`test/public-tree.test.mjs` scans every tracked file. Keep personal paths, real email addresses, real people's ids and secrets out of your change: use neutral placeholders such as `/home/alice`, `alice@example.invalid` and `human:pat`.

## The workflow

The maintainers plan and review work as tasks on a backlog ledger (a separate `hb/backlog` branch managed with `hb task`). You do not need access to it.

1. **Start with an issue** for anything bigger than a typo or a small fix: say what you want to change and why, so a maintainer can agree the outcome before you write code. Use the issue templates.
2. **Fork, branch and change.** Keep one concern per pull request, keep the diff small, and update [docs/guide.md](docs/guide.md) and the [README](README.md) in the same change when people can see the difference (a command, a behaviour, a default). Do not edit the generated folders `.harness/`, `.claude/`, `.agents/` or `.archon/`; change their sources under `components/`, `src/` or `profiles/` instead.
3. **Open a pull request** with the template filled in: what changed, the commands you ran and their results.
4. **Review.** A maintainer reads it and may ask for changes. Accepted changes are recorded on the backlog by a maintainer, who will link the task to your pull request; you do not have to do that yourself.

## Licensing

Hornbook is released under the MIT licence in [LICENSE](LICENSE). By sending a contribution you agree that it is licensed under the same terms, and that you have the right to license it. Components Hornbook installs keep their own licences ([THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)). The names "Hornbook" and "hb" are covered by [TRADEMARKS.md](TRADEMARKS.md).

## Reporting a problem

Bugs and ideas go in the issue templates. A security problem does not: follow [SECURITY.md](SECURITY.md).
