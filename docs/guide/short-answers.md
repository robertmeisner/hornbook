# Hornbook guide: Short answers and the next step

This page says what hb prints by default, which option prints the rest, and how hb answers a command that cannot work as typed.

## The short form and the long form

| Command | What it prints | For everything |
| --- | --- | --- |
| `hb` | a few commands by purpose | `hb help` or `hb --help` lists every command; `hb help <command>` explains one |
| `hb init` | what it wrote, then the next steps | `hb init --json` |
| `hb doctor` | a verdict, then every warning, every installed file that differs from the release, and the next steps | `hb doctor --all` prints every row, with the reason and the check of each step; `hb doctor --json` holds the same as data |
| `hb deliver <id>` | the result document without its two largest parts, then two plain lines | `hb deliver <id> --json` |

The steps of `hb doctor` and `hb init` start with who does them: `you:` for the person at the machine, `next:` for the agent or whoever ran the command. Both forms of `hb doctor` have the same exit code: 1 when an installed file differs from the release, otherwise 0.

The first line of `hb doctor` says `nothing needs repair` only when none of these is open; otherwise it names each one, and a line below says why or what to do:

- a warning, an installed file or setting that is not as the release has it, a plugin with an error, or a step for a person or an agent;
- a setup that is not saved or not pushed yet, after the first `hb apply` and after every later repair or change of the release, an integration branch that this clone has not fetched yet, or an active release that this branch is not confirmed to hold;
- a check or a remote that is missing before the first `hb apply`;
- a damaged active release: a file in its folder changed or missing against the copy your project saved, a file added there, or a release that `hb run` would refuse ([how to repair it](#a-damaged-release));
- a clone that holds only part of the history, so the release cannot be compared; the `next:` line holds the `git fetch --unshallow` command that brings the rest;
- an hb older than the release or than the base that supplies the workflows, or a checkout behind a newer release;
- something hb could not read: the backlog, the remotes, the integration branch, or, with Archon installed, its project list or today's spend;
- a task whose recorded branch is not the configured one, or a push to origin that is still open.

A newer hb that offers an upgrade is no repair; the `next:` line names it.

Do what the last `next:` line says, then run `hb doctor` again, until the first line says `nothing needs repair`. A project without the backlog component gets there too: hb then compares the release with the remote's default branch. When the backlog changes while `hb doctor` reads it, hb reads it once more before it says that it cannot be read.

### A damaged release

The release folder, such as `.hornbook/releases/shop-1.0.0`, never changes after it was built, and hb reads your project's rules there.

**When the folder is missing or its content check finds missing files**, hb tries the history of your integration branch, then a rebuild. It adds only the missing files and writes over none. `hb doctor` does this, and so does every command that starts, checks or lands work, before it reads a limit or a check. If neither source works and the folder is still there, follow the repair step below. For a missing folder, see [restoring a missing rollback payload](updating.md#restoring-a-missing-rollback-payload).

If only the lock, licence texts or built-in guide are missing, the content check still passes. Run `hb doctor` to compare with the saved copy and follow its repair step. With no saved copy, hb may have no way to detect such a loss.

**When a file was changed or added**, hb leaves the folder alone, and such a command stops. One `next:` line repairs the folder, whether the damage is only there, staged or already committed:

```
release shop-1.0.0 is damaged: files that are not part of it were added: notes.txt
next: move notes.txt out of .hornbook/releases/shop-1.0.0 if you want to keep it, then remove what was added and restore the saved copy of the release: run git restore --source=HEAD --staged --worktree -- .hornbook/releases/shop-1.0.0, then git clean -ffdxq -- .hornbook/releases/shop-1.0.0; then hb doctor again
```

- hb takes the copy that your branch shares with the branch runs start from, or else the oldest undamaged one in the history of your branch. If the damage was committed, the line goes on with the commit that saves the repair and the push.
- `git clean` deletes the added files for good, so move out first what you want to keep.
- If Git has no usable copy, keep all remaining files and any staged edits. Restore the original manifest, lock and component sources, or find a good copy of this release. Move the damaged folder aside before putting that copy in its place or asking `hb doctor` to try a rebuild. Keep the old folder until you have checked the result.

You run these commands yourself, because they undo a change somebody made.

hb never takes a built-in limit, time or check in place of one it cannot read. A command that needs the value stops with `release shop-1.0.0 is not whole` and the name of the missing file. Commands that only show something, such as `hb diff` or `hb ui`, leave the value out and go on.

## How hb deliver ends

Every stop of `hb deliver`, with `--batch` too, ends on stderr with two lines: what happened, and what to do next.

```
hb: APP-1 waits for approval of version 3f0c2a9d81b4
next: read the sections of version 3f0c2a9d81b4; if you approve exactly them: hb task ready APP-1 --channel "<your decision and where you made it>" --as human:pat
```

- The second line holds the first command of the stop. A condition, such as reading the sections first, stands before the command. Later steps are in `nextAction` of the document.
- A stop that no command solves names who must act.
- A finished delivery says that nothing is left to do.
- At acceptance the command is the first one `hb task next-step <id>` gives the same person or agent.
- In a batch, the lines about tasks left out come before the two.
- A refusal before the delivery starts, such as a setup nobody has committed or an id no task has, ends in the same way.
- Two refusals come before all of this and print plain lines without a document: a command that cannot work as typed ([wrong turns](#wrong-turns)), and a session that has to run `hb start` first.

Stdout is always exactly one JSON document. Without `--json` it leaves out the task's full `status` and, at acceptance, `taskDetails`; `hb task status <id>` and `hb task show <id>` print those. The sections to approve, the acceptance packet and the whole `nextAction` are in both forms. A script that reads `status` or `taskDetails` passes `--json`.

## Sign in first

`hb run` and `hb deliver` start no run, and continue no stopped build, while a program that the run's AI steps need says that it is signed out:

```
hb: Sign in first: Claude Code is signed out; run claude auth login, then run this again. Nothing launched. If it signs in another way, set HB_SIGN_IN_CHECK=off.
```

`hb deliver` stops before it claims a READY task. hb asks the program the run would start, in the project's folder, and only that program's own answer stops a launch: when hb cannot tell, the launch goes on. hb does not ask when the sign-in comes from somewhere else:

- a key, or a gateway address with its own header, in the environment, in one of the two `.env` files below, or in the `env` part of your own or the project's Claude Code `settings.json`;
- a cloud switch such as `CLAUDE_CODE_USE_BEDROCK=1` in one of the same places; `0`, `false`, `no` and `off` mean off. `CLAUDE_CODE_USE_FOUNDRY` in the environment does not count, because Archon removes it before a step starts; in the other places it does;
- a `model_provider` of your own in the `config.toml` of your Codex folder, at the top or in the profile that file selects. When hb cannot read that file with certainty and it may name a provider, hb does not ask either;
- a provider profile, or a step that names its own key.

The two `.env` files are:

- **Archon's own:** the `.env` in the folder of the Archon version your project uses, `~/.archon/hornbook-engines/<version>/.env`. When you set `ARCHON_HOME`, that folder takes the place of `~/.archon`. A `.env` directly in `~/.archon` counts only for a project that still uses Archon 0.14.0 ([engines and their homes](models.md#choosing-the-model-for-each-step)).
- **The project's:** `.archon/.env` in your project's folder.

**After an update to a newer Archon** the key in Archon's own `.env` still counts. Each Archon version has a folder of its own, so when `hb upgrade`, `hb apply`, `hb sync` or `hb tools` first sets up the folder of a newer version, hb takes over your `.env` and your `config.yaml` (Archon's own settings) from the folder of the last version your project used on this computer. One line names the files and both folders, and never shows a key or a setting:

```
hb: took over .env and config.yaml from ~/.archon/hornbook-engines/0.20.2 into ~/.archon/hornbook-engines/0.21.2, the new engine's folder, so your key and settings there still count
```

- **Which folder:** the one of the last Archon version your project used on this computer. The project's `active.json` names the versions, also after you pulled an update that someone else made, and hb passes over a version that was never set up on this computer. A version was set up here when its folder holds an AI provider, a `.env` or a `config.yaml`; a folder that Archon made only to read something, such as the list of runs, does not count. When the folder holds neither file, or that version is newer or is 0.14.0, hb copies nothing.
  - **0.14.0** counts only when hb set it up on this computer, because its folder is `~/.archon` itself and can belong to an Archon you use without hb.
  - **Another project's folder counts too:** when another project on this computer set up a version that your project's history names, hb takes the files from there.
  - **When no such version is left,** as in a new project, hb takes the folder of the newest older version that was set up on this computer. It does the same when it reaches an update made by an older hb, because such an update does not name its version.
- hb copies each file as you wrote it and leaves the old one where it is. A linked file is copied too: the copy is a file of its own and no longer follows its source. Only you can read the copy (on Windows, the rights of the folder apply). A file that the new folder already has stays as it is, and a file that holds nothing but comments and the `retention` lines hb writes is not taken over.
- hb does not take over files that lie directly in `~/.archon`, because they can belong to an Archon you use without hb.
- When hb cannot read one of the old files, because of its rights, because it is no ordinary file or because it is larger than 1 MiB, the command stops, names the file and changes nothing in the new folder. Make the file readable, or move it away, and run the same command again.
- This happens once, before the new folder has its first AI provider. After that hb adds nothing to it, because a key can change which account pays.
- **The copy can be made before your project moves:** by `hb upgrade --no-activate`, or by another project on your computer that updates first. If you change or remove a key after that, do the same in the new folder.

**When another key counts after the move,** hb says so. At each move of your project to another Archon version, forward or back, it compares the two `.env` files and the two `config.yaml` files of the new version and of the last one your project used on this computer, and prints one line for each pair that differs, also when one of the two is missing:

```
hb: ~/.archon/hornbook-engines/0.20.2/.env and ~/.archon/hornbook-engines/0.21.2/.env differ (the old one is missing). Your project moved from Archon 0.20.2 to 0.21.2, so the new folder counts from now on; check the new file before the next run
```

- Only the file in the new folder counts from then on, and the key in it decides which account pays. Open both files and correct the new one if it is not what you want. hb changes neither, and the move is done all the same.
- The line never shows a key or a setting. Comments, blank lines and the `retention` lines hb writes make no difference. When hb cannot read one of the files, the line says that it could not compare them.
- On a computer that gets the update by a pull, no move happens, so `hb sync` prints no such line when the new folder was already set up there. Compare the two files yourself on such a computer.

If an update left your files behind, copy them by hand, here from 0.20.2 to 0.21.2:

1. Copy the key, if the new folder has no `.env` yet, and let only yourself read it: `cp ~/.archon/hornbook-engines/0.20.2/.env ~/.archon/hornbook-engines/0.21.2/.env`, then `chmod 600 ~/.archon/hornbook-engines/0.21.2/.env`. On Windows, copy the file in the Explorer.
2. Open both `config.yaml` files and add your own settings to the new one. Do not replace the whole file: its `retention` lines keep Archon from deleting the files of your runs after 14 days.

When several of these places set the same name, the last one counts, in this order: the environment, Archon's own `.env`, the project's `.archon/.env`, your own `settings.json`, the project's `settings.json`. So `CLAUDE_CODE_USE_BEDROCK=0` in the project switches off a `1` of your own.

These do not count, because a run's steps do not sign in with them: `OPENAI_API_KEY` for Codex (`CODEX_API_KEY` does count), anything in `.claude/settings.local.json`, a provider in a Codex profile that is not selected, and a provider in the project's own `.codex/config.toml`.

If hb still stops a launch that would work, set `HB_SIGN_IN_CHECK=off` in the environment of `hb run`, `hb deliver` or `hb pump`. The check is then left out, and a program that really is signed out fails in its first step.

A stopped build gets the same answer when you continue it with `hb run --resume`, `hb run --adopt` or `hb deliver`. Nothing is started or recorded as a try, so after the sign-in you run the same command again and the build goes on. The pump waits for the sign-in and then goes on by itself ([when a refused launch stops every pump start](pump-plugin-refusal.md)).

## Until the setup is pushed

A run is cut from the project's remote, so a setup that only your checkout has starts nothing. From `hb apply` until the first push, `hb start`, `hb doctor`, `hb run` and `hb deliver` name the one missing step, with your remote and branch:

```
the Hornbook setup is not committed yet, and origin/main needs it: run hb apply and the git add commands it lists, then git commit -m "Set up Hornbook"
the Hornbook setup is committed but not pushed to origin/main yet: run git push origin main
```

A clone that holds only another branch cannot tell whether the setup is on `main`. `hb doctor` and `hb start` then ask for the fetch, not for a push:

```
this clone has not fetched origin/main yet, so hb cannot tell whether the Hornbook setup is on it: run git fetch origin 'refs/heads/main:refs/remotes/origin/main'
```

`hb run` and `hb deliver` fetch that branch themselves and start.

Before the first `hb apply` the first line of `hb doctor` says what `hb apply` would refuse for, a missing check or remote, and the last line is the step:

```
hb doctor: no release is active yet; hb apply would refuse: no origin remote; run hb init --local-remote or git remote add origin
```

Later the same can happen to a repair: `hb apply --force`, `hb activate` and a new build with `hb apply` change files that the remote needs too. `hb doctor` then names the files that are still to be added, the commit and the push; with more than ten files it names the hb command that lists them:

```
the Hornbook setup has changes that are not committed yet, and origin/main needs them: run git add -f -- .hornbook/active.json, then git commit -m "Save the Hornbook release", then git push origin main
```

- If somebody else has pushed since, a `git pull` comes before the push.
- On another branch than the one runs start from, the line asks you to bring the commit there first.
- If that branch has got another activation meanwhile, `hb doctor` names no command and sends you to the coordinator, who compares the two ([which release a new task uses](release-target.md)).

`git commit` takes everything you have staged. To keep other staged work out of the setup commit, [commit the setup by name](getting-started.md#commit-and-push).

## Wrong turns

A command that cannot work as typed is answered in at most two lines with the right command. hb runs nothing in its place and records nothing. For example:

| Typed | The answer names |
| --- | --- |
| `hb taks` | `task` |
| `hb run` without a workflow | the command that builds a task and the one that reads a run |
| `hb run hornbok-task` | `hb run hornbook-task` |
| `hb guide landng` | the guide page `landing` |
| `hb deliver` without a task | `hb deliver <id>`, and `hb task list` for the ids |
| `hb deliver dh-1` in a project whose task ids start with `DH` | `DH-1`; the prefix the project chose decides, and it can be in small letters |
| `hb task claim dh-1 --as claude:me --json` | the same command with `DH-1` and every option you typed |
| `hb run hornbook-task --task dh-1 --as claude:me <message>` | the same command with `--task DH-1`; the message is not repeated |
| `hb run hornbook-groom dh-1` or `hb lane prep dh-1` | the same command with `DH-1` |
| `hb run hornbook-task` with neither a task nor a message | the form with `--task <id>`; nothing is started |
| `hb run hornbook-tryout --task DH-1` in a project that takes every shipped workflow and whose release does not have that one yet | `hb upgrade --bump patch`, then the same command again |
| `hb deliver DH-1 DH-2`, in either case | `hb deliver --batch DH-1 DH-2`, which builds both and lands them together |
| `hb deliver DH-1 DH-2 --digest <digest>` | that a digest confirms the weighing of one task, and `hb deliver <id> --digest <digest>` |
| `hb task shwo DH-1 --as claude:me --project shop`, or `hb lane prp DH-1` | `hb task show DH-1 --as claude:me --project shop`, or `hb lane prep DH-1` |
| `hb task override DH-2 --dependency dh-1`, `hb task claim DH-2 --on dh-1` or `hb task lesson "<text>" --task dh-1` | the same command with `DH-1`; nothing is recorded or claimed |
| `hb task claim DH-2 --on DH-9`, where DH-2 does not depend on DH-9 | the tasks DH-2 does depend on, and the command with the right one; nothing is claimed |
| `hb task override DH-2 --dependency DH-9`, the same mistake | the tasks DH-2 does depend on, and no command, because an override lifts a gate; nothing is recorded |
| `hb component enable` without a name | `hb component enable <id>` |
| `hb component disable nope` | the components the project has |
| any command that needs the project, such as `hb doctor`, in a subfolder | `cd <top folder>`, then the same command again |
| `hb init` in a subfolder of the project | the same, and `--project .` for a project of its own there |

A corrected command keeps every word you typed, in its place. Where `hb run` or `hb deliver` also needs to know who runs it and you did not say, `--as <host>:<name>` stands at the end for you to fill in. hb corrects only the task id, never the value of an option that has the same text, such as `--branch dh-1`.

Help works in a subfolder too: `hb task --help` prints the list of commands there. For any other command, hb does not write your command anew in a subfolder. Once you are in the top folder, a file or folder in the command counts from there: `notes.json` in `docs/deep` becomes `docs/deep/notes.json`.

Every `hb task` command that finds no task under the id you typed names the id as the project writes it, when only the letters' case differs.

hb corrects a task id from the backlog this copy of the project has already read; it fetches nothing for that. A fresh clone has it, and on a [private workflow remote](getting-started.md#a-private-workflow-remote) the corrected id appears after the first command that reads the backlog, such as `hb task list`. Only the answer about a task that is no dependency reads the backlog afresh, because dependencies change.

hb proposes a name only when one is close to what you typed. For a component it never guesses, because following a wrong guess would switch off or remove another one; it lists the components instead.
