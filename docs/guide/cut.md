# Hornbook guide: Cut

`hb cut` prepares the publication of a version: once a release has soaked (it has run enough real work here without trouble), it checks that, lists the tasks delivered since the last published version and prints the exact commands and release notes that tag and publish it. It tags, pushes and publishes nothing, so the coordinator can read every word first.

## The command

`hb cut <commit> [--release <release-id>] [--since <commit-or-tag>] [--work-fault <run-id>[,<run-id>...]] [--urgent "<reason>"]`

- `<commit>` is the full hash of the commit to tag. A short hash or a branch name is refused, so the printed tag cannot point anywhere else.
- `--release` names the release to publish; the default is the active one. The version is the `version` in that release's `release.json`, and the tag is `v<version>`.
- `--since` sets the start of the notes; the default is the newest `v<x.y.z>` tag on origin.
- `--work-fault` names blocked runs that were the work's own fault, and is passed to the soak check as in [soak](soak.md).
- `--urgent` publishes before the soak is complete: the reason opens the release notes.

It works in any project that uses hb and releases its work in versions, code or not.

## What it checks

It fetches origin's integration branch (the ledger's `integration` setting), lists origin's tags and reads the ledger. Its fetches move only remote-tracking refs and follow no tags; it changes no branch, tag, file, state folder or ledger. It exits 1 with every cause, and prints no command to run, when:

- the commit is not on origin's integration branch;
- the state folder's `active.json` committed at that commit does not name the release as the active one, or the release cannot be read here;
- tag `v<version>` already exists on origin or in this clone;
- origin has no `v<x.y.z>` tag and no `--since` is given;
- the release has not soaked, naming each unmet condition, unless `--urgent` is given.

Plain `x.y.z` tags, which some projects push for every release, are not published versions and are ignored.

## The notes

The notes list each task once, by id and title, when the integrated commit of its last `verify` or `direct` receipt is reachable from the commit and not from the start of the range. With `--urgent` the reason comes first.

## What it prints

The soak report, the notes, then the commands to run on the owner's current instruction to publish:

- `git tag -a v<version> <commit> -m v<version>`
- `git push origin v<version>`
- `gh release create v<version> --verify-tag --title v<version> --notes <the notes>`, only when origin is a github.com repository

Each runs without a prompt.

## What it leaves to the coordinator

`hb cut` lists, and does not check, the steps before publishing:

1. The sweep of everything that becomes public (files, history, commit messages, ledger) for secrets and private material.
2. The cold-start trial: a fresh install from the tag.
3. The update trial: an existing project updated to the tag.
4. The owner's current instruction to publish.

The coordinator runs the printed commands only after all four.
