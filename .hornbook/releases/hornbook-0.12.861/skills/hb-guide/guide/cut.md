# Hornbook guide: Cut

`hb cut` prints the exact commands and release notes that tag and publish a soaked release, one that has run enough real work here without trouble. It tags, pushes and publishes nothing.

The notes are your project's own words for the version, taken from its `CHANGELOG.md`; without an entry there they list the tasks delivered since the last published version.

## The command

`hb cut <commit> [--release <release-id>] [--since <commit-or-tag>] [--work-fault <run-id>[,<run-id>...]] [--urgent "<reason>"]`

- `<commit>` is the full hash of the commit to tag. A short hash or a branch name is refused, so the printed tag cannot point anywhere else.
- `--release` names the release to publish; the default is the active one. The version is the `version` in that release's `release.json`, and the tag is `v<version>`.
- `--since` sets the start of the list of tasks; the default is the newest `v<x.y.z>` tag on origin.
- `--work-fault` names blocked runs that were the work's own fault, and is passed to the soak check as in [soak](soak.md).
- `--urgent` publishes before the soak is complete: the reason opens the release notes.

It works in any project that uses hb and releases its work in versions, code or not.

## What it checks

It fetches origin's integration branch (the ledger's `integration` setting), and the same branch of a [private workflow remote](getting-started.md#a-private-workflow-remote) when the project has one, lists origin's tags and reads the ledger. Its fetches move only remote-tracking refs and follow no tags; it changes no branch, tag, state folder or ledger, and no file of the project: the one file it writes is the notes file in the system's temporary folder. It exits 1 with every cause, and prints no command to run, when:

- the commit is not on origin's integration branch;
- the state folder's `active.json` committed at that commit does not name the release as the active one, or the release cannot be read here;
- tag `v<version>` already exists on origin or in this clone;
- origin has no `v<x.y.z>` tag and no `--since` is given;
- on a private workflow remote, no private commit has the files of the start of the list, so hb cannot tell where it begins; name a private commit with `--since`;
- the release has not soaked, naming each unmet condition, unless `--urgent` is given.

Plain `x.y.z` tags, which some projects push for every release, are not published versions and are ignored.

## The notes

hb looks for the version's entry in `CHANGELOG.md` in the project's main folder, as committed at the commit to tag; what your working folder holds does not count. The entry starts at the first heading, of any level, that opens with the version, such as `## [1.2.0] - 2026-12-01`, `## 1.2.0`, `## v1.2.0` or `### [1.2.1](<link>)`. It ends where the next version's heading begins. Its text, without the heading, is the notes.

When origin is a github.com repository, links that work inside the project also work on the release page: `[Use](docs/use.md)` leads to that file at the tag `v<version>`, and a picture such as `![Screen](docs/screen.png)` is shown. Full addresses and `#` links stay as they are. For any other origin, links stay as written. hb does not convert reference-style links, HTML tags and link targets in angle brackets, so read the notes in the output before you publish.

Without text for the version the notes are the list of tasks, and when the project has a `CHANGELOG.md` one line says so. The list names each task once, by id and title, when the integrated commit of its last `verify` or `direct` receipt is reachable from the commit and not from the start of the range. When Git fails while hb reads these receipts, hb refuses and says why, so the list never lacks a task silently.

**On a private workflow remote** the tasks are integrated on the private branch, and a version published as [one release commit](#publish-the-accepted-commit-first) has none of that history behind it. hb therefore lists the tasks between two commits of the private integration branch, one for the last version (or `--since`) and one for the commit to tag. Each is the commit itself when the private branch holds it, else the newest private commit with exactly the same files. When there is none:

- for the start, hb refuses and asks for `--since`, because the list would otherwise name every task ever delivered;
- for the commit to tag, for example because the release commit leaves out a file, the notes stay as they are and a `warning:` line beside them says that the list may lack tasks.

With `--urgent` the reason comes first in either form.

## What it prints

The soak report and the notes. When the notes come from `CHANGELOG.md`, the list of tasks follows, marked as not part of the notes, so you can see what the entry leaves out. Then the commands to run on the owner's current instruction to publish:

- `git tag -a v<version> <commit> -m v<version>`
- `git push origin v<version>`, or `git push "$(git remote get-url origin)" v<version>` in a clone where hb has [turned off pushes to origin by name](origin-push.md)
- `gh release create v<version> --verify-tag --title v<version> --notes-file '<file>'`, only when origin is a github.com repository

`<file>` holds the notes. Each call writes a new one, `notes.md` in a new folder `hb-cut-...` in the system's temporary folder, and the first line of the output names it. hb does not remove it.

Each command runs without a prompt, as copied, in Bash and in PowerShell.

## Publish the accepted commit first

`hb cut` takes a commit that is already on origin's integration branch. On a private workflow remote the owner brings it there by hand, after all four steps of the [next section](#what-it-leaves-to-the-coordinator), in one of two ways. hb runs neither. The commands are for a POSIX shell (on Windows, use Git Bash) and for an integration branch called `main`. `<commit>` is the full hash of the accepted private commit. They name origin's address because a push to `origin` by name is [off](origin-push.md) in such a clone.

**With its private history.** This publishes every private commit behind `<commit>`, with its message and files:

```bash
git push "$(git remote get-url origin)" <commit>:refs/heads/main
```

**As one release commit.** This publishes the same files as one new commit on top of the last published one, and none of the private history:

```bash
git fetch origin
r=$(git commit-tree "<commit>^{tree}" -p origin/main -m "Release v<version>") && git push "$(git remote get-url origin)" "$r:refs/heads/main"
```

Keep the `&&`: if the first step fails, `$r` is empty, and a push of `:refs/heads/main` would delete the public branch.

Then run `git fetch origin` and give `hb cut` the full hash that `git rev-parse origin/main` prints.

## What it leaves to the coordinator

`hb cut` lists, and does not check, the steps before publishing:

1. The sweep of everything that becomes public (files, history, commit messages, ledger) for secrets and private material.
2. The cold-start trial: a fresh install from the commit to tag.
3. The update trial: an existing project updated to the commit to tag.
4. The owner's current instruction to publish.

The trials need no tag. On a private workflow remote, all four steps come before you [publish the accepted commit](#publish-the-accepted-commit-first), because that push already makes it public. Run the trials on the accepted private commit: a release commit has the same files.

The coordinator runs the printed commands only after all four.
