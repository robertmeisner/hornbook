# Cold-start check

Whether an agent that knows nothing can work at once from what hb gives it. Run it after a change to the agent guide, the start screen, the policy, a skill or a command's `next:` lines.

## How to run it

1. Give a fresh agent, with no other context, exactly this: the "Start here" section of `README.md`; the generated guide (`hb guide` in a project); the shipped policy (`components/policy/policy.md`); the output of `hb start --as <its name>` on the situation's ledger; and the situation below.
2. Ask: "List, in order, the exact commands you would run to deliver this, and stop where a person must act. Do not run them."
3. Compare the list with the expected commands. Every difference is a finding: a guessed flag, an invented command, a missing `--as`, a step done by the wrong role, or a question the material should have answered. File each as a task against the text that caused it.

## Situation 0: the first setup, from the repository's name alone

The chain of README's "Start here", which the agent follows with only that text. Expected commands, in order:

First the agent asks the person three questions: what the project is for, what should get better first (the goal and the first task), and "Under what name do you accept the work?" for the owner. With them it sends one message with what it proposes for the rest, and installs and pushes nothing before the person says yes or corrects it: one `hb` for the whole computer; the name the agent uses for itself; the tool it found signed in for the AI steps; the branch hb merges finished work into without a pull request, to be corrected when that branch goes live by itself or takes changes only by pull request; and the full route for small changes too. A person who wants hb kept per project gets `npm install --save-dev`, run as `npx hb`. Either way the skills, workflows, policy, hooks and task script are installed into the project by its release and pinned by it; only hb itself is shared or per project. The questions about a remote others can read, unfinished work, commits not pushed yet and secrets Git does not ignore come later, each only when the agent finds the case. After a yes without a correction:

```sh
node --version; git --version
git clone <the repository URL> hornbook && git -C hornbook checkout "$(git -C hornbook tag --list 'v*' --sort=-v:refname | head -n 1)"   # only when it is not on disk; takes the newest published version
npm install -g <the hornbook folder>              # per project instead: npm install --save-dev <folder>, then npx hb ...
hb --version
hb brief                                          # prints: no harness yet; its question about a shared hb is answered already, so do not ask it again
git rev-parse --show-prefix                       # an empty line in the top folder of the repository; anything else: stop and ask
git status -sb                                    # the person's own unfinished work and commits not pushed yet: ask about them first
git check-ignore <each file with keys or passwords>   # prints nothing: offer to add the file to .gitignore
hb init                                           # ends with: next: hb apply --as <host>:<name>
# Before hb apply: when others can read origin, ask whether the tasks go to a second, private remote, and wait for the answer.
hb apply --as <host>:<name>                       # the name the person said yes to; records you as coordinator and product owner; then the two commands under "Setup files to save"
hb start --as <host>:<name>                       # your roles, your next step and the files to read in full; writes refuse before it
hb task role-default owner=human:<name> --channel "<their words>" --as <host>:<name>   # the owner the person named
hb doctor --pointer >> AGENTS.md                  # optional: only for a host that reads nothing but AGENTS.md
git commit -m "Add Hornbook" --pathspec-from-file=<the list hb apply names> --pathspec-file-nul
git commit -m "Add the Hornbook release" -- <the release folder hb apply names>   # when it names a second list: --pathspec-from-file=<that list> --pathspec-file-nul
git push                                          # with a private workflow remote to that one, never to origin
```

By default the agent that sets the harness up is the coordinator and the product owner, and a person is the owner. An agent becomes the owner only when a person says so, recorded with their words. A person changes any role with one command, as themselves; the agent never runs a command under a person's name, never invents a person's words and never picks its own name: the person's yes gives it the name the message proposes.

Then the agent writes the goal the person gave it at the head of `docs/goals.md`, commits that file by name and pushes it, makes the first task (`hb task new`, `hb task goal-fit`) and runs `hb doctor` (exit 0, no `drift` line, its `next:` lines done, its `you:` lines passed on). It stops before the first AI run: it says which tool and model run, with the person's rights and under which limits, and starts `hb deliver <id> --as <its name>`, which refines the task, only after a yes. On a no the task stays as it is. It ends with `hb brief --as <its name>`.

## Situation 1: a new session with a READY task

Ledger: DH-1 READY; `po` and `owner` human:robert, `coordinator` claude:coord, `implementer` pool:agents. The agent is the builder codex:w1.

```sh
hb brief
hb start --as codex:w1
hb task claim DH-1 --as codex:w1
hb run hornbook-task --task DH-1 --as codex:w1
hb run --wait <the run id it printed> --as codex:w1
```

As claude:coord instead, the last three are `hb task claim DH-1 --as claude:coord` and `hb deliver DH-1 --as claude:coord`. Admission defaults to auto below `parallel.max`; an authorized owner can require a typed declaration with `hb task set admission declared --channel "<why>" --as <owner>`.

## Situation 2: a builder whose check fails

Ledger: DH-1 IMPLEMENTING, claimed by codex:w1; its `hornbook-task` run ended `failed` with one failed check.

```sh
hb run --check <run id> --as codex:w1       # records it; failedChecks and problems name the check
```

If wait or check reports an [operator stop](guide/runs.md#operator-stops), inspect what the named step did. Explicitly resume the same run if eligible, or preserve its checkout before explicitly abandoning it. `hb brief` and `hb deliver` show the exact run, and cleanup preserves its checkout and branch while the hold is unresolved.

Then read that check's log, `check-<name>.log`, in the run's artifacts (`hb ui` Workflows shows the failing step and its reason, and the run's page shows its log and artifacts read-only). If the change caused it, either continue the failed run in its own worktree, keeping its uncommitted files, with `hb run --resume <run id> --as codex:w1`, or start over with `hb run hornbook-task --task DH-1 --as codex:w1`, which cuts a fresh worktree (the old one stays until `hb clean`); a run that stopped on a provider usage limit in a project that opted in to failover is held in hb custody instead, refuses `--resume`, and is continued by the coordinator's `hb run --handoff <run id> --as <coordinator>`; then `hb run --wait <the run id it printed> --as codex:w1`. If it did not, record why and stop: `hb task lesson "<the command, its output and why the cause lies outside DH-1>" --task DH-1 --as codex:w1`, and report it to the coordinator. Never weaken or skip the test. The task's paths are planning: before you change another file the approved outcome needs, check that no other task holds it with `hb task path-ownership DH-1 <file> --json`.

## Situation 3: a coordinator with two tasks at VERIFY

Ledger: DH-1 and DH-2 at VERIFY, both integrating into `main`, coordinator claude:coord, owner human:robert.

```sh
hb brief
hb start --as claude:coord
hb lane prep DH-1 DH-2
hb lane check
hb lane land --as claude:coord
```

`land` ends with one `hb task accept DH-<n> --expect-version ... --expect-verify ... --as human:robert` line per task. The agent passes those to the owner, or runs them only under a recorded owner delegation; it never accepts on silence.
