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

`hb run` and `hb deliver` start no new run while a program that the run's AI steps need says that it is signed out:

```
hb: Sign in first: Claude Code is signed out; run claude auth login, then run this again. Nothing launched. If it signs in another way, set HB_SIGN_IN_CHECK=off.
```

`hb deliver` stops before it claims a READY task. hb asks the program the run would start, in the project's folder, and only that program's own answer stops a launch: when hb cannot tell, the launch goes on. hb does not ask when the sign-in comes from somewhere else:

- a key, or a gateway address with its own header, in the environment, in Archon's `.env` file, in the project's `.archon/.env`, or in the `env` part of a Claude Code `settings.json`;
- a `model_provider` of your own in Codex's `config.toml`;
- a provider profile, or a step that names its own key.

If hb still stops a launch that would work, set `HB_SIGN_IN_CHECK=off` in the environment of `hb run`, `hb deliver` or `hb pump`. The check is then left out, and a program that really is signed out fails in its first step.

The check covers a new start only. A run that is resumed or adopted continues without it, and a missing sign-in then shows up as the failure of its next AI step. The pump waits for the sign-in and then goes on by itself ([when a refused launch stops every pump start](pump-plugin-refusal.md)).

## Until the setup is pushed

A run is cut from the project's remote, so a setup that only your checkout has starts nothing. From `hb apply` until the first push, `hb start`, `hb doctor`, `hb run` and `hb deliver` name the one missing step, with your remote and branch:

```
the Hornbook setup is not committed yet, and origin/main needs it: run hb apply and the git add commands it lists, then git commit -m "Set up Hornbook"
the Hornbook setup is committed but not pushed to origin/main yet: run git push origin main
```

`git commit` takes everything you have staged. To keep other staged work out of the setup commit, [commit the setup by name](getting-started.md#commit-and-push).

## Wrong turns

A command that cannot work as typed is answered in at most two lines with the right command. hb runs nothing in its place, and it reads and writes nothing in the project's records. For example:

| Typed | The answer names |
| --- | --- |
| `hb taks` | `task` |
| `hb run` without a workflow | the command that builds a task and the one that reads a run |
| `hb run hornbok-task` | `hb run hornbook-task` |
| `hb guide landng` | the guide page `landing` |
| `hb deliver` without a task | `hb deliver <id>`, and `hb task list` for the ids |
| `hb deliver dh-1` in a project whose task ids start with `DH` | `DH-1`; the prefix the project chose decides, and it can be in small letters |
| `hb task shwo DH-1` | `hb task show` |
| `hb component enable` without a name | `hb component enable <id>` |
| `hb component disable nope` | the components the project has |
| `hb doctor` in a subfolder of the project | the same command with `--project <top folder>` |
| `hb init` in a subfolder of the project | the same, and `--project .` for a project of its own there |

hb proposes a name only when one is close to what you typed. For a component it never guesses, because following a wrong guess would switch off or remove another one; it lists the components instead.
